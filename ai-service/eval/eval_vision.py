"""Real-photo pantry-vision evaluation (AICook fridge dataset).

Ground truth: AICook (Karel Cornelis, Roboflow Universe
``karel-cornelis-q2qqg/aicook-lcv4d`` v1, 516 real fridge photos,
30 ingredient classes, MIT licence -- verified on the project page
Dec 26, 2026). Roboflow's export API requires an account API key
even for public MIT datasets (verified Dec 26, 2026: unauthenticated
``api.roboflow.com/.../1/coco`` -> 401 "This method requires your
API key"), so images are NOT committed here. The owner downloads
once with a free Roboflow key:

    set ROBOFLOW_API_KEY=...            (PowerShell: $env:ROBOFLOW_API_KEY="...")
    python eval/eval_vision.py --download-aicook

which fetches the COCO export into ``eval/datasets/aicook/``
(gitignored; MIT licence + citation kept in ``AICOOK_LICENSE.md``
written next to it). Any local COCO or YOLO export directory also
works via ``--dataset-dir``.

Scoring: a deterministic sample of 30 images (seed 42) goes through
the same ``app.vision.parse_image`` logic as ``POST /pantry/vision``.
Per-image set precision/recall/F1 [share of named items actually
labelled / share of labelled items named / their harmonic mean],
plus micro (pooled) and macro (per-image mean) aggregates. Two
precision views are reported side by side, in the per-case rows,
the aggregate (micro + macro) and the Markdown report: strict
(every named item counts) and vocabulary-filtered (only names
mapping to the 30 AICook classes count -- Gemini may correctly
name visible items outside the 30-class ground truth, which strict
precision unfairly penalises; recall is identical either way).
Raw tp/fp/fn counts [correctly named / named but not labelled /
labelled but missed] are recorded alongside the rates so either
precision view can be recomputed from the published numbers.

Publishing per-image results: each run also writes
``reports/{stem}_per_image_anonymized.json`` -- one row per image
with only a truncated SHA-256 hash of the image id (no filename,
no item names) plus tp/fp/fn counts, sorted by hash. That file is
the one safe to publish or commit; the full
``{stem}_results.json`` keeps filenames and item lists and stays
local. Note the hash is pseudonymous, not anonymous against
someone holding the dataset: they could hash the known filenames
and match rows back to images, so publish counts only, as here.

DEFAULT IS MOCK: the mock provider returns the ground-truth labels,
validating loading/sampling/scoring only -- NOT a model result.
Live needs ``--live --confirm-quota`` + ``GEMINI_API_KEY``, is paced
5 s between calls (12/min, under the 15/min free-tier cap),
checkpointed per image, and capped at 30 calls by default.
``--limit N`` (alias ``--sample N``) raises the sample up to a hard
cap of 120 calls, and ``--stratified`` draws it proportionally from
label-count strata (1-2 / 3-5 / 6+ labelled items, seed 42) so
sparse and dense photos are both represented; the sampling method
and strata counts are recorded in the results.

Run from ai-service:
``python eval/eval_vision.py``                       (mock)
``python eval/eval_vision.py --live --confirm-quota`` (owner only)
"""

from __future__ import annotations

import argparse
import base64
import hashlib
import json
import os
import random
import re
import statistics
import sys
import time
import urllib.error
import urllib.request
import zipfile
from pathlib import Path
from typing import Any, Callable

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

HERE = Path(__file__).resolve().parent
REPORTS = HERE / "reports"
DEFAULT_DATASET = HERE / "datasets" / "aicook"
# Default live run stays 30 calls; --limit/--sample may raise it to
# the hard cap for a larger (optionally stratified) sample. The cap
# is a quota guard, not a quality claim: 120 calls at 5 s pacing is
# ~10 minutes and must still be an explicit owner decision.
HARD_CAP = 120
DEFAULT_SAMPLE = 30
# Checkpoint row schema. v1 (implicit, no field in the file) rows
# predate the raw tp/fp/fn counts; v2 rows carry them. The version
# is part of the checkpoint fingerprint so a future schema change
# cannot silently resume incompatible rows -- known older versions
# are migrated (see _migrate_row), unknown ones are ignored.
CHECKPOINT_SCHEMA_VERSION = 2
AICOOK_WORKSPACE = "karel-cornelis-q2qqg"
AICOOK_PROJECT = "aicook-lcv4d"
AICOOK_VERSION = 1  # v1 = 516 original photos, no augmentation

# AICook class names (30): project page + arXiv:2304.02016 ingredient
# list (apple, banana, beef, blueberries, bread, butter, carrot,
# cheese, chicken, chicken breast, chocolate, corn, eggs, flour,
# goat cheese, green beans, ground beef, ham, heavy cream, lime,
# milk, mushrooms, onion, potato, shrimp, spinach, strawberries,
# sugar, sweet potato, tomato). Canonical forms below; normalize()
# folds label/prediction variants onto them.
AICOOK_CLASSES = [
    "apple", "banana", "beef", "blueberries", "bread", "butter",
    "carrot", "cheese", "chicken", "chicken_breast", "chocolate",
    "corn", "eggs", "flour", "goat_cheese", "green_beans",
    "ground_beef", "ham", "heavy_cream", "lime", "milk", "mushroom",
    "onion", "potato", "shrimp", "spinach", "strawberries", "sugar",
    "sweet_potato", "tomato",
]

# Gemini names -> AICook class. Only unambiguous folds; anything else
# stays unmatched (strict FP, dropped in vocabulary-filtered view).
SYNONYMS = {
    "egg": "eggs", "blueberry": "blueberries", "tomatoes": "tomato",
    "potatoes": "potato", "carrots": "carrot", "onions": "onion",
    "apples": "apple", "bananas": "banana", "limes": "lime",
    "mushrooms": "mushroom", "strawberry": "strawberries",
    "chicken breast": "chicken_breast", "chicken breasts": "chicken_breast",
    "goat cheese": "goat_cheese", "green bean": "green_beans",
    "ground beef": "ground_beef", "minced beef": "ground_beef",
    "heavy cream": "heavy_cream", "sweet potatoes": "sweet_potato",
    "sweet corn": "corn", "corn cob": "corn", "prawn": "shrimp",
    "prawns": "shrimp", "shrimps": "shrimp",
    "loaf of bread": "bread", "sliced bread": "bread",
    "milk carton": "milk", "bottle of milk": "milk",
    "block of cheese": "cheese", "cheese block": "cheese",
}


def normalize(name: str) -> str:
    """Fold a predicted/label name to an AICook class name if known."""
    n = re.sub(r"[^a-z ]", " ", name.strip().lower().replace("_", " "))
    n = re.sub(r"\s+", " ", n).strip()
    if n in SYNONYMS:
        return SYNONYMS[n]
    underscored = n.replace(" ", "_")
    if underscored in AICOOK_CLASSES:
        return underscored
    if n.endswith("s") and n[:-1] in AICOOK_CLASSES:
        return n[:-1]
    return underscored


# --- dataset loading ------------------------------------------------------

def load_coco(dataset_dir: Path) -> list[dict[str, Any]]:
    """COCO export: _annotations.coco.json in root or split subdirs."""
    cases: list[dict[str, Any]] = []
    for ann_file in sorted(dataset_dir.rglob("_annotations.coco.json")):
        data = json.loads(ann_file.read_text(encoding="utf-8"))
        cats = {c["id"]: c["name"] for c in data.get("categories", [])}
        labels: dict[int, set[str]] = {}
        for ann in data.get("annotations", []):
            name = cats.get(ann["category_id"], "")
            if name:
                labels.setdefault(ann["image_id"], set()).add(normalize(name))
        for img in data.get("images", []):
            path = ann_file.parent / img["file_name"]
            expected = sorted(labels.get(img["id"], set()))
            if expected and path.exists():
                cases.append({"id": img["file_name"], "path": str(path),
                              "expected_items": expected})
    return cases


def load_yolo(dataset_dir: Path) -> list[dict[str, Any]]:
    """YOLO export: data.yaml class names + images/ + labels/ splits."""
    yaml_file = dataset_dir / "data.yaml"
    if not yaml_file.exists():
        return []
    text = yaml_file.read_text(encoding="utf-8")
    m = re.search(r"names:\s*\[(.*?)\]", text, re.DOTALL)
    if m:
        names = [s.strip().strip("'\"") for s in m.group(1).split(",") if s.strip()]
    else:  # block list under `names:`
        names = []
        in_names = False
        for line in text.splitlines():
            if re.match(r"^names:\s*$", line):
                in_names = True
                continue
            if in_names:
                item = re.match(r"^\s*-\s*(.+)$", line)
                if item:
                    names.append(item.group(1).strip().strip("'\""))
                elif line.strip() and not line.startswith(" "):
                    break
    cases: list[dict[str, Any]] = []
    for label_file in sorted(dataset_dir.rglob("labels/*.txt")):
        expected = set()
        for line in label_file.read_text(encoding="utf-8").splitlines():
            parts = line.split()
            if parts and parts[0].isdigit() and int(parts[0]) < len(names):
                expected.add(normalize(names[int(parts[0])]))
        if not expected:
            continue
        images_dir = label_file.parent.parent / "images"
        for ext in (".jpg", ".jpeg", ".png", ".webp"):
            path = images_dir / (label_file.stem + ext)
            if path.exists():
                cases.append({"id": path.name, "path": str(path),
                              "expected_items": sorted(expected)})
                break
    return cases


def load_dataset(dataset_dir: Path) -> list[dict[str, Any]]:
    cases = load_coco(dataset_dir) or load_yolo(dataset_dir)
    # De-duplicate by file name (splits can repeat augmented copies).
    seen: dict[str, dict[str, Any]] = {}
    for case in cases:
        seen.setdefault(case["id"], case)
    return sorted(seen.values(), key=lambda c: c["id"])


def sample_cases(cases: list[dict[str, Any]], n: int = 30,
                 seed: int = 42) -> list[dict[str, Any]]:
    """Deterministic sample: same 30 images every run (comparable)."""
    if len(cases) <= n:
        return list(cases)
    return sorted(random.Random(seed).sample(cases, n), key=lambda c: c["id"])


def label_count_stratum(case: dict[str, Any]) -> str:
    """Stratum by labelled-item count: sparse / medium / dense photos.

    Recall on a 2-item photo and a 12-item photo are different
    difficulties; a plain random sample can over-represent whichever
    density dominates the dataset, so larger runs can stratify.
    """
    n = len(case.get("expected_items", []))
    if n <= 2:
        return "1-2 labels"
    if n <= 5:
        return "3-5 labels"
    return "6+ labels"


def stratified_sample_cases(cases: list[dict[str, Any]], n: int = 30,
                            seed: int = 42) -> list[dict[str, Any]]:
    """Deterministic proportional stratified sample by label count.

    Each stratum contributes in proportion to its share of the
    dataset (largest-remainder allocation, at least one per non-empty
    stratum when n allows), sampled with a per-stratum seeded RNG so
    the same dataset + n + seed always picks the same images.
    """
    if n <= 0:
        return []
    if len(cases) <= n:
        return sorted(cases, key=lambda c: c["id"])
    strata: dict[str, list[dict[str, Any]]] = {}
    for case in cases:
        strata.setdefault(label_count_stratum(case), []).append(case)
    total = len(cases)
    quotas: dict[str, float] = {
        name: n * len(group) / total for name, group in strata.items()}
    allocation = {name: min(len(strata[name]), int(q))
                  for name, q in quotas.items()}
    # Largest-remainder top-up until n is reached (respecting sizes).
    remainder_order = sorted(
        strata, key=lambda name: quotas[name] - int(quotas[name]),
        reverse=True)
    while sum(allocation.values()) < n:
        progressed = False
        for name in remainder_order:
            if sum(allocation.values()) >= n:
                break
            if allocation[name] < len(strata[name]):
                allocation[name] += 1
                progressed = True
        if not progressed:  # pragma: no cover - n <= total guard above
            break
    picked: list[dict[str, Any]] = []
    for name in sorted(strata):
        group = sorted(strata[name], key=lambda c: c["id"])
        rng = random.Random(f"{seed}:{name}")
        picked.extend(rng.sample(group, allocation[name]))
    return sorted(picked, key=lambda c: c["id"])


def resolve_sample_size(sample: int | None, limit: int | None) -> int:
    """Effective sample size: --limit wins over --sample, capped.

    Both default to 30 live calls; either may raise the run up to
    HARD_CAP. Values above the cap are clamped, never honoured.
    """
    requested = limit if limit is not None else (
        sample if sample is not None else DEFAULT_SAMPLE)
    return max(0, min(requested, HARD_CAP))


def sampling_summary(cases_all: list[dict[str, Any]],
                     sampled: list[dict[str, Any]],
                     stratified: bool) -> dict[str, Any]:
    """Provenance for the report: how the sample was drawn."""
    def strata_counts(rows: list[dict[str, Any]]) -> dict[str, int]:
        counts: dict[str, int] = {}
        for row in rows:
            key = label_count_stratum(row)
            counts[key] = counts.get(key, 0) + 1
        return dict(sorted(counts.items()))

    return {
        "method": ("stratified by label count (1-2 / 3-5 / 6+ labels), "
                   "proportional, seed 42" if stratified else
                   "uniform random, seed 42"),
        "dataset_images": len(cases_all),
        "sampled_images": len(sampled),
        "hard_cap": HARD_CAP,
        "dataset_strata": strata_counts(cases_all),
        "sample_strata": strata_counts(sampled),
    }


# --- download (owner key required) ----------------------------------------

def download_aicook(dest: Path, api_key: str | None,
                    opener: Callable[..., Any] = urllib.request.urlopen,
                    sleep: Callable[[float], None] = time.sleep) -> Path:
    """Fetch the AICook v1 COCO export via Roboflow's export API.

    Raises RuntimeError with the exact blocker when no key is given:
    Roboflow requires an account API key even for public MIT data.
    """
    if not api_key:
        raise RuntimeError(
            "AICook download blocked: Roboflow's export API requires a "
            "free account API key even for this public MIT-licensed "
            "dataset (unauthenticated request returns 401 'This method "
            "requires your API key'). Create a free account at "
            "roboflow.com, copy your API key, set ROBOFLOW_API_KEY, and "
            "re-run with --download-aicook. The key is only sent to "
            "api.roboflow.com and is never written to disk.")
    url = (f"https://api.roboflow.com/{AICOOK_WORKSPACE}/{AICOOK_PROJECT}/"
           f"{AICOOK_VERSION}/coco?api_key={api_key}")
    link = None
    for _ in range(30):  # export generates on demand; poll until ready
        req = urllib.request.Request(url, headers={"User-Agent": "MealMate-eval/1.0"})
        with opener(req, timeout=30) as resp:
            payload = json.loads(resp.read().decode("utf-8"))
        link = (payload.get("export") or {}).get("link")
        if link:
            break
        sleep(5)
    if not link:
        raise RuntimeError("Roboflow export did not become ready after 30 polls.")
    dest.mkdir(parents=True, exist_ok=True)
    zip_path = dest / "aicook-v1-coco.zip"
    req = urllib.request.Request(link, headers={"User-Agent": "MealMate-eval/1.0"})
    with opener(req, timeout=120) as resp, open(zip_path, "wb") as fh:
        fh.write(resp.read())
    with zipfile.ZipFile(zip_path) as zf:
        zf.extractall(dest)
    zip_path.unlink()
    (dest / "AICOOK_LICENSE.md").write_text(
        "# AICook dataset\n\n516 real fridge photos, 30 ingredient classes, "
        "by Karel Cornelis (Erasmus Brussels postgraduate applied AI "
        "groupwork, 2021).\nLicence: MIT (per Roboflow Universe project "
        "page).\nSource: https://universe.roboflow.com/"
        "karel-cornelis-q2qqg/aicook-lcv4d\nImages are gitignored and "
        "used only for local evaluation; cite the dataset if results "
        "are published.\n", encoding="utf-8")
    return dest


# --- scoring --------------------------------------------------------------

def score_case(case: dict[str, Any], predicted: list[str]) -> dict[str, Any]:
    expected = {normalize(i) for i in case["expected_items"]}
    named = {normalize(p) for p in predicted if p.strip()}
    vocab = set(AICOOK_CLASSES)
    named_vocab = named & vocab
    tp = len(expected & named)
    row: dict[str, Any] = {
        "id": case["id"],
        "expected_items": sorted(expected),
        "predicted_items": sorted(named),
        "missed_items": sorted(expected - named),
        "extra_items": sorted(named - expected),
        "extra_outside_vocabulary": sorted(named - expected - vocab),
        "true_positives": tp,
        # Raw counts behind both precision views + recall, so the
        # anonymized per-image file and any republication can be
        # checked without the item lists.
        "false_positives_strict": len(named - expected),
        "false_positives_vocab": len(named_vocab - expected),
        "false_negatives": len(expected - named),
        "recall": round(tp / len(expected), 4) if expected else 0.0,
        "precision_strict": round(tp / len(named), 4) if named else 0.0,
        "precision_vocab": (round(tp / len(named_vocab), 4)
                            if named_vocab else 0.0),
    }
    for key in ("precision_strict", "precision_vocab"):
        p, r = row[key], row["recall"]
        row["f1_" + key.split("_", 1)[1]] = (
            round(2 * p * r / (p + r), 4) if p + r else 0.0)
    return row


def _migrate_row(row: dict[str, Any]) -> dict[str, Any]:
    """Upgrade a checkpoint row from an older schema in place-free form.

    v1 rows have no raw counts (``false_positives_strict`` etc.),
    which crashed the anonymized per-image export on resume. They
    do carry the expected/predicted item lists, so the counts are
    recomputed exactly by re-scoring -- no model call is re-spent.
    Rows without item lists keep whatever they have and get safe
    defaults for the missing count/rate fields instead of KeyError.
    """
    expected = row.get("expected_items")
    predicted = row.get("predicted_items")
    if isinstance(expected, list) and isinstance(predicted, list):
        return score_case(
            {"id": row.get("id", ""), "expected_items": expected},
            [str(p) for p in predicted])
    migrated = dict(row)
    tp = int(migrated.get("true_positives") or 0)
    expected_count = int(migrated.get("expected_count")
                         or tp + int(migrated.get("false_negatives") or 0))
    predicted_count = int(
        migrated.get("predicted_count")
        or tp + int(migrated.get("false_positives_strict") or 0))
    migrated.setdefault("true_positives", tp)
    migrated.setdefault("false_positives_strict",
                        max(predicted_count - tp, 0))
    migrated.setdefault("false_positives_vocab",
                        migrated["false_positives_strict"])
    migrated.setdefault("false_negatives", max(expected_count - tp, 0))
    for key in ("expected_items", "predicted_items", "missed_items",
                "extra_items", "extra_outside_vocabulary"):
        migrated.setdefault(key, [])
    for key in ("recall", "precision_strict", "precision_vocab",
                "f1_strict", "f1_vocab"):
        migrated.setdefault(key, 0.0)
    return migrated


def aggregate(rows: list[dict[str, Any]]) -> dict[str, Any]:
    if not rows:
        return {}
    rows = [_migrate_row(r) for r in rows]
    tp = sum(r["true_positives"] for r in rows)
    named = sum(len(r["predicted_items"]) for r in rows)
    named_vocab = named - sum(len(r["extra_outside_vocabulary"]) for r in rows)
    expected = sum(len(r["expected_items"]) for r in rows)

    def prf(p_num: int, p_den: int) -> dict[str, float]:
        p = p_num / p_den if p_den else 0.0
        r = tp / expected if expected else 0.0
        return {"precision": round(p, 4), "recall": round(r, 4),
                "f1": round(2 * p * r / (p + r), 4) if p + r else 0.0}

    return {
        "images": len(rows),
        # Pooled counts: strict fp counts every unlabelled name,
        # vocab fp only unlabelled names inside the 30 classes.
        "counts": {
            "true_positives": tp,
            "false_positives_strict": named - tp,
            "false_positives_vocab": named_vocab - tp,
            "false_negatives": expected - tp,
        },
        "micro_strict": prf(tp, named),
        "micro_vocab": prf(tp, named_vocab),
        "macro_precision_strict": round(
            statistics.fmean(r["precision_strict"] for r in rows), 4),
        "macro_precision_vocab": round(
            statistics.fmean(r["precision_vocab"] for r in rows), 4),
        "macro_recall": round(statistics.fmean(r["recall"] for r in rows), 4),
        "macro_f1_strict": round(
            statistics.fmean(r["f1_strict"] for r in rows), 4),
        "macro_f1_vocab": round(
            statistics.fmean(r["f1_vocab"] for r in rows), 4),
    }


def anonymized_per_image(rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Publishable per-image rows: hashed id + tp/fp/fn counts only.

    No filename and no item names, so the file can be committed or
    shared without redistributing dataset identifiers. Rows are
    sorted by hash so their order does not mirror the sample order.
    The hash is pseudonymous: anyone holding the dataset could hash
    its filenames and match rows back, which is why only counts --
    never predictions -- are published this way.
    """
    # Migrate first: rows resumed from a v1 checkpoint lack the raw
    # counts and used to crash here with KeyError.
    anonymized = [{
        "image_id_hash": hashlib.sha256(
            str(row.get("id", "")).encode("utf-8")).hexdigest()[:16],
        "true_positives": row["true_positives"],
        "false_positives_strict": row["false_positives_strict"],
        "false_positives_vocab": row["false_positives_vocab"],
        "false_negatives": row["false_negatives"],
        "expected_count": len(row["expected_items"]),
        "predicted_count": len(row["predicted_items"]),
    } for row in (_migrate_row(r) for r in rows)]
    return sorted(anonymized, key=lambda r: r["image_id_hash"])


# --- providers ------------------------------------------------------------

def mock_provider(case: dict[str, Any]) -> list[str]:
    """Ground-truth echo: validates harness/scoring, NOT a model."""
    return list(case["expected_items"])


def live_provider(case: dict[str, Any]) -> list[str]:  # pragma: no cover
    """Same logic as POST /pantry/vision (app.vision.parse_image)."""
    from app import vision
    data = Path(case["path"]).read_bytes()
    items = vision.parse_image(base64.b64encode(data).decode())
    if items is None:
        raise RuntimeError("vision unavailable (no key / API error)")
    return [i.ingredient for i in items]


def is_quota_error(exc: BaseException) -> bool:
    name, msg = type(exc).__name__.lower(), str(exc).lower()
    return "quota" in name or "resourceexhausted" in name or "429" in msg


def _fingerprint(cases: list[dict[str, Any]],
                 version: int = CHECKPOINT_SCHEMA_VERSION) -> str:
    pairs = [(c["id"], c["expected_items"]) for c in cases]
    if version == 1:  # legacy formula, pre-schema-version checkpoints
        return hashlib.sha256(json.dumps(pairs).encode()).hexdigest()
    return hashlib.sha256(json.dumps(
        {"schema_version": version, "cases": pairs}).encode()).hexdigest()


def _write_checkpoint(checkpoint_path: Path, mode: str,
                      cases: list[dict[str, Any]],
                      rows: list[dict[str, Any]],
                      latencies: list[float]) -> None:
    checkpoint_path.parent.mkdir(parents=True, exist_ok=True)
    tmp = checkpoint_path.with_suffix(".json.tmp")
    tmp.write_text(json.dumps({
        "mode": mode,
        "schema_version": CHECKPOINT_SCHEMA_VERSION,
        "fingerprint": _fingerprint(cases),
        "per_case": rows, "latencies_ms": latencies,
    }, indent=2) + "\n", encoding="utf-8")
    tmp.replace(checkpoint_path)


def run(provider: Callable[[dict[str, Any]], list[str]],
        cases: list[dict[str, Any]], mode: str, delay_seconds: float = 0.0,
        checkpoint_path: Path | None = None,
        quota_retry_seconds: float = 35.0,
        sleep: Callable[[float], None] = time.sleep,
        progress: bool = False,
        sampling: dict[str, Any] | None = None) -> dict[str, Any]:
    rows: list[dict[str, Any]] = []
    latencies: list[float] = []
    if checkpoint_path and checkpoint_path.exists():
        try:
            saved = json.loads(checkpoint_path.read_text(encoding="utf-8"))
            # v1 checkpoints have no schema_version field. Accept the
            # current version, or v1 with its legacy fingerprint and
            # migrate its rows; anything else (unknown future schema,
            # different sample) is ignored rather than resumed.
            version = saved.get("schema_version", 1)
            if saved.get("mode") == mode and version in (
                    1, CHECKPOINT_SCHEMA_VERSION) and \
                    saved.get("fingerprint") == _fingerprint(cases, version):
                ids = {c["id"] for c in cases}
                rows = [_migrate_row(r) for r in saved.get("per_case", [])
                        if isinstance(r, dict) and r.get("id") in ids]
                latencies = [float(x) for x in
                             saved.get("latencies_ms", [])[:len(rows)]]
                if version != CHECKPOINT_SCHEMA_VERSION and rows:
                    # Persist the migration so the file on disk is v2
                    # even if every case resumes and no new call (and
                    # therefore no checkpoint write) happens.
                    _write_checkpoint(checkpoint_path, mode, cases,
                                      rows, latencies)
        except (OSError, ValueError, TypeError, AttributeError):
            rows, latencies = [], []
    done = {r["id"] for r in rows}
    resumed, calls = len(rows), 0
    for index, case in enumerate(cases, 1):
        if case["id"] in done:
            continue
        if calls and delay_seconds > 0:
            sleep(delay_seconds)
        start = time.perf_counter()
        try:
            predicted = provider(case)
        except Exception as exc:
            if not is_quota_error(exc):
                raise
            sleep(quota_retry_seconds)
            start = time.perf_counter()
            predicted = provider(case)  # 2nd failure propagates, ckpt kept
        calls += 1
        latencies.append((time.perf_counter() - start) * 1000)
        rows.append(score_case(case, predicted))
        if checkpoint_path:
            _write_checkpoint(checkpoint_path, mode, cases,
                              rows, latencies)
        if progress:
            print(f"[{index}/{len(cases)}] {case['id']}", flush=True)
    order = {c["id"]: i for i, c in enumerate(cases)}
    rows.sort(key=lambda r: order[r["id"]])
    return {
        "mode": mode,
        "status": ("mock_harness_validation" if mode == "mock"
                   else "measured_live"),
        "note": ("Mock provider echoes ground-truth labels; validates "
                 "loading/sampling/scoring only, NOT a model result."
                 if mode == "mock" else
                 "Live Gemini vision via app.vision.parse_image "
                 "(same logic as POST /pantry/vision)."),
        "dataset": "AICook v1 (516 real fridge photos, 30 classes, MIT)",
        "sample_seed": 42,
        "sampling": sampling or {
            "method": "uniform random, seed 42",
            "sampled_images": len(cases), "hard_cap": HARD_CAP},
        "resumed_cases": resumed,
        "median_latency_ms": (round(statistics.median(latencies), 2)
                              if latencies else 0.0),
        "aggregate": aggregate(rows),
        "per_case": rows,
    }


def build_report(results: dict[str, Any]) -> str:
    """Markdown summary; strict precision always beside vocab.

    Strict counts every named item; vocabulary-filtered ignores
    names outside AICook's 30 labelled classes (which may still be
    correct). Reporting only the vocab view would flatter precision,
    so both micro and macro views and the raw counts are printed.
    """
    agg = results["aggregate"]
    counts = agg.get("counts", {})
    lines = [
        "# Pantry-vision evaluation (real fridge photos)", "",
        f"Mode: **{results['mode']}** — {results['note']}", "",
        f"Dataset: {results['dataset']}; sample {agg.get('images', 0)} "
        f"images ({results['sampling']['method']}; sample strata "
        f"{results['sampling'].get('sample_strata', {})}).", "",
        f"- Counts: tp {counts.get('true_positives')} [named and "
        f"labelled], fp strict {counts.get('false_positives_strict')} "
        f"[named but not labelled], fp vocab "
        f"{counts.get('false_positives_vocab')} [named, not labelled, "
        f"inside the 30 classes], fn {counts.get('false_negatives')} "
        "[labelled but missed]",
        f"- Micro precision (strict) {agg['micro_strict']['precision']} "
        "[share of all named items that are labelled], recall "
        f"{agg['micro_strict']['recall']} [share of labelled items "
        f"named], F1 {agg['micro_strict']['f1']}",
        f"- Micro precision (30-class vocabulary only) "
        f"{agg['micro_vocab']['precision']}, F1 {agg['micro_vocab']['f1']} "
        "[ignores correctly named items outside the 30 labelled classes]",
        f"- Macro precision strict {agg['macro_precision_strict']} / "
        f"vocabulary {agg['macro_precision_vocab']} [per-image means], "
        f"macro recall {agg['macro_recall']}, macro F1 strict "
        f"{agg['macro_f1_strict']} / vocabulary {agg['macro_f1_vocab']}",
        f"- Median latency {results['median_latency_ms']} ms"
        + (" [mock echo, not a model]" if results["mode"] == "mock" else ""),
        "- Per-image tp/fp/fn counts (hashed image ids, no filenames) "
        "are in the matching `*_per_image_anonymized.json`; that file "
        "is the publishable one.",
        "", "Limits: one fridge, fixed camera, 30 classes (AICook); "
        "ground truth has no items outside those classes, so strict "
        "precision understates correctness. Live run (owner): "
        "`python eval/eval_vision.py --live --confirm-quota` "
        f"(default 30 calls, hard cap {HARD_CAP}, 5 s pacing).",
    ]
    return "\n".join(lines) + "\n"


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--dataset-dir", type=Path, default=DEFAULT_DATASET)
    ap.add_argument("--download-aicook", action="store_true",
                    help="download AICook v1 COCO export "
                         "(needs ROBOFLOW_API_KEY, free account)")
    ap.add_argument("--live", action="store_true")
    ap.add_argument("--confirm-quota", action="store_true")
    ap.add_argument("--sample", type=int, default=None,
                    help=f"images to score (default {DEFAULT_SAMPLE}, "
                         f"hard cap {HARD_CAP})")
    ap.add_argument("--limit", type=int, default=None,
                    help="alias for --sample; wins when both are given "
                         f"(hard cap {HARD_CAP})")
    ap.add_argument("--stratified", action="store_true",
                    help="stratify the sample by labelled-item count "
                         "(1-2 / 3-5 / 6+ labels, proportional, seed 42) "
                         "instead of uniform random")
    ap.add_argument("--delay-seconds", type=float, default=None)
    ap.add_argument("--fresh", action="store_true")
    args = ap.parse_args()

    if args.download_aicook:
        try:
            dest = download_aicook(args.dataset_dir,
                                   os.environ.get("ROBOFLOW_API_KEY"))
        except RuntimeError as exc:
            print(str(exc))
            return 2
        print(f"AICook downloaded to {dest}")

    cases_all = load_dataset(args.dataset_dir) \
        if args.dataset_dir.exists() else []
    if not cases_all:
        print(f"No labelled images found in {args.dataset_dir}. "
              "Download first: set ROBOFLOW_API_KEY (free Roboflow "
              "account) and run with --download-aicook. No calls made.")
        return 2
    n = resolve_sample_size(args.sample, args.limit)
    cases = (stratified_sample_cases(cases_all, n) if args.stratified
             else sample_cases(cases_all, n))
    sampling = sampling_summary(cases_all, cases, args.stratified)
    print(f"Dataset: {len(cases_all)} labelled images; "
          f"sample: {len(cases)} ({sampling['method']}; "
          f"strata {sampling['sample_strata']}).")

    if args.live:
        if not args.confirm_quota:
            print("Refusing live run without --confirm-quota.")
            return 2
        if not os.environ.get("GEMINI_API_KEY"):
            print("Refusing live run: GEMINI_API_KEY not set. No calls made.")
            return 2
        checkpoint = REPORTS / "vision_eval_live_checkpoint.json"
        if args.fresh and checkpoint.exists():
            checkpoint.unlink()
        delay = 5.0 if args.delay_seconds is None else max(0.0, args.delay_seconds)
        results = run(live_provider, cases, "live", delay_seconds=delay,
                      checkpoint_path=checkpoint, progress=True,
                      sampling=sampling)
        stem = "vision_eval_live"
    else:
        results = run(mock_provider, cases, "mock", sampling=sampling)
        stem = "vision_eval"
    REPORTS.mkdir(parents=True, exist_ok=True)
    (REPORTS / f"{stem}_results.json").write_text(
        json.dumps(results, indent=2) + "\n", encoding="utf-8")
    # Publishable companion: hashed ids + counts only, no filenames
    # or item names (see anonymized_per_image).
    (REPORTS / f"{stem}_per_image_anonymized.json").write_text(
        json.dumps({
            "mode": results["mode"],
            "status": results["status"],
            "dataset": results["dataset"],
            "sampling": results["sampling"],
            "aggregate": results["aggregate"],
            "note": ("Per-image rows carry a truncated SHA-256 hash "
                     "of the image id plus tp/fp/fn counts only -- "
                     "no filenames, no item names. Pseudonymous: a "
                     "dataset holder could hash known filenames and "
                     "match rows back to images."),
            "per_image": anonymized_per_image(results["per_case"]),
        }, indent=2) + "\n", encoding="utf-8")
    agg = results["aggregate"]
    (REPORTS / f"{stem}_report.md").write_text(
        build_report(results), encoding="utf-8")
    print(f"mode={results['mode']} images={agg.get('images', 0)} "
          f"micro_vocab={agg.get('micro_vocab')} -> reports/{stem}_report.md")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

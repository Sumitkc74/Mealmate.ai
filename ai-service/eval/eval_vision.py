"""Real-photo pantry-vision evaluation (image-level ingredient classification).

This is NOT object detection: annotations and predictions are
collapsed to a set of ingredient names per image, so three apples
and one tomato are two labels. It measures ingredient discovery
only -- not quantity estimation, individual-object detection, or
complete refrigerator inventory accuracy.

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
mapping to *that dataset's own* classes count -- Gemini may
correctly name visible items outside the labelled vocabulary,
which strict precision unfairly penalises; recall is identical
either way). The vocabulary is loaded from the dataset's COCO
categories / YOLO names, never assumed to be AICook's 30 classes:
sharing AICook's vocabulary across datasets (the pre-Dec 28, 2026
bug) excluded valid dataset-specific classes from the vocabulary
denominator and distorted cross-dataset comparisons.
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
checkpointed per image (one checkpoint file per dataset, so a
``--fresh`` run on one dataset cannot overwrite another dataset's
saved predictions), and capped at 30 calls by default.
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
import subprocess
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
# predate the raw tp/fp/fn counts; v2 rows carry them; v3 rows are
# scored against the dataset's own vocabulary (v1/v2 used AICook's
# 30 classes for every dataset) and the fingerprint includes that
# vocabulary. The version is part of the checkpoint fingerprint so
# a future schema change cannot silently resume incompatible rows
# -- known older versions are migrated (see _migrate_row), unknown
# ones are ignored.
CHECKPOINT_SCHEMA_VERSION = 3
TASK_TYPE = "image_level_ingredient_classification"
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

# Gemini names -> canonical class. Only unambiguous folds, and a
# fold is applied only when its target is in the dataset's own
# vocabulary (see normalize): "prawn" folds to "shrimp" for a
# dataset that labels shrimp, never for one that labels prawn.
# Anything else stays unmatched (strict FP, dropped in the
# vocabulary-filtered view).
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


def canonical_name(name: str) -> str:
    """Dataset-independent canonical form: lower, underscores, no punct."""
    n = re.sub(r"[^a-z ]", " ", str(name).strip().lower().replace("_", " "))
    return re.sub(r"\s+", "_", n.strip())


def _vocabulary_set(vocabulary: Any) -> set[str]:
    return {canonical_name(v) for v in (vocabulary or []) if str(v).strip()}


def normalize(name: str, vocabulary: Any = None) -> str:
    """Fold a predicted/label name onto a class of *this* dataset.

    ``vocabulary`` is the dataset's own class list; when omitted it
    defaults to AICook's 30 classes (back-compat for AICook rows and
    unit tests). A synonym/plural fold is applied only if the target
    is in that vocabulary, so a dataset labelling ``egg`` keeps
    ``egg`` (it is not folded to AICook's ``eggs``) and a dataset
    labelling ``tofu`` -- absent from AICook -- scores it as a
    vocabulary class. Names mapping to no class return their
    canonical form (strict FP, outside the vocabulary view).
    """
    vocab = _vocabulary_set(
        AICOOK_CLASSES if vocabulary is None else vocabulary)
    n = re.sub(r"[^a-z ]", " ", str(name).strip().lower().replace("_", " "))
    n = re.sub(r"\s+", " ", n).strip()
    underscored = n.replace(" ", "_")
    if underscored in vocab:
        return underscored
    target = SYNONYMS.get(n)
    if target is not None and target in vocab:
        return target
    # Plural/singular variants of a vocabulary class only.
    for candidate in (underscored[:-1] if underscored.endswith("s") else None,
                      underscored + "s",
                      underscored[:-2] if underscored.endswith("es") else None):
        if candidate and candidate in vocab:
            return candidate
    return underscored


# --- dataset loading ------------------------------------------------------

def load_coco(dataset_dir: Path) -> list[dict[str, Any]]:
    """COCO export: _annotations.coco.json in root or split subdirs."""
    cases: list[dict[str, Any]] = []
    for ann_file in sorted(dataset_dir.rglob("_annotations.coco.json")):
        data = json.loads(ann_file.read_text(encoding="utf-8"))
        cats = {c["id"]: c["name"] for c in data.get("categories", [])}
        # This dataset's own vocabulary, from its COCO categories.
        vocabulary = sorted({canonical_name(n) for n in cats.values() if n})
        labels: dict[int, set[str]] = {}
        for ann in data.get("annotations", []):
            name = cats.get(ann["category_id"], "")
            if name:
                labels.setdefault(ann["image_id"], set()).add(
                    normalize(name, vocabulary))
        for img in data.get("images", []):
            path = ann_file.parent / img["file_name"]
            expected = sorted(labels.get(img["id"], set()))
            if expected and path.exists():
                cases.append({"id": img["file_name"], "path": str(path),
                              "expected_items": expected,
                              "vocabulary": vocabulary})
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
    vocabulary = sorted({canonical_name(n) for n in names if n})
    cases: list[dict[str, Any]] = []
    for label_file in sorted(dataset_dir.rglob("labels/*.txt")):
        expected = set()
        for line in label_file.read_text(encoding="utf-8").splitlines():
            parts = line.split()
            if parts and parts[0].isdigit() and int(parts[0]) < len(names):
                expected.add(normalize(names[int(parts[0])], vocabulary))
        if not expected:
            continue
        images_dir = label_file.parent.parent / "images"
        for ext in (".jpg", ".jpeg", ".png", ".webp"):
            path = images_dir / (label_file.stem + ext)
            if path.exists():
                cases.append({"id": path.name, "path": str(path),
                              "expected_items": sorted(expected),
                              "vocabulary": vocabulary})
                break
    return cases


def dataset_vocabulary(cases: list[dict[str, Any]]) -> list[str]:
    """Union of the vocabularies carried by loaded cases (sorted)."""
    vocab: set[str] = set()
    for case in cases:
        vocab |= _vocabulary_set(case.get("vocabulary"))
    return sorted(vocab)


def load_dataset(dataset_dir: Path) -> list[dict[str, Any]]:
    cases = load_coco(dataset_dir) or load_yolo(dataset_dir)
    # De-duplicate by file name (splits can repeat augmented copies).
    seen: dict[str, dict[str, Any]] = {}
    for case in cases:
        seen.setdefault(case["id"], case)
    deduped = sorted(seen.values(), key=lambda c: c["id"])
    # Splits can declare slightly different category lists; score
    # every case against the union so denominators are consistent.
    vocabulary = dataset_vocabulary(deduped)
    if vocabulary:
        for case in deduped:
            case["vocabulary"] = vocabulary
    return deduped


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

def score_case(case: dict[str, Any], predicted: list[Any],
               vocabulary: Any = None) -> dict[str, Any]:
    """Score one image as a set of ingredient names (classification).

    The vocabulary is the dataset's own (``vocabulary`` argument,
    else ``case["vocabulary"]``, else AICook's 30 for legacy AICook
    rows). Vocabulary precision's numerator is true positives
    *inside* that vocabulary, so it can never exceed 1.0 even if a
    legacy expected item sits outside it.
    """
    vocab = _vocabulary_set(
        vocabulary if vocabulary is not None
        else case.get("vocabulary") or AICOOK_CLASSES)
    expected = {normalize(i, vocab) for i in case["expected_items"]}
    confidences: dict[str, float] = {}
    named: set[str] = set()
    for entry in predicted:
        if isinstance(entry, dict):
            raw_name = entry.get("ingredient", "")
            raw_confidence = entry.get("confidence")
        else:
            raw_name, raw_confidence = entry, None
        if not str(raw_name).strip():
            continue
        name = normalize(str(raw_name), vocab)
        named.add(name)
        try:
            confidence = float(raw_confidence)  # type: ignore[arg-type]
        except (TypeError, ValueError):
            continue
        if confidence == confidence:
            confidences[name] = max(
                confidences.get(name, 0.0), min(1.0, max(0.0, confidence)))
    named_vocab = named & vocab
    tp = len(expected & named)
    tp_vocab = len(expected & named_vocab)
    row: dict[str, Any] = {
        "id": case["id"],
        "vocabulary": sorted(vocab),
        "vocabulary_size": len(vocab),
        "expected_items": sorted(expected),
        "predicted_items": sorted(named),
        # Model-reported, uncalibrated; kept so calibration against
        # strict correctness can be measured on live runs.
        "predicted_confidences": confidences,
        "missed_items": sorted(expected - named),
        "extra_items": sorted(named - expected),
        "extra_outside_vocabulary": sorted(named - expected - vocab),
        "true_positives": tp,
        "true_positives_vocab": tp_vocab,
        "named_count": len(named),
        "named_vocab_count": len(named_vocab),
        # Raw counts behind both precision views + recall, so the
        # anonymized per-image file and any republication can be
        # checked without the item lists.
        "false_positives_strict": len(named - expected),
        "false_positives_vocab": len(named_vocab - expected),
        "false_negatives": len(expected - named),
        "recall": round(tp / len(expected), 4) if expected else 0.0,
        "precision_strict": round(tp / len(named), 4) if named else 0.0,
        # 0.0 with named_vocab_count 0 means "undefined denominator"
        # (nothing named inside the vocabulary); aggregate() excludes
        # such rows from macro vocabulary precision.
        "precision_vocab": (round(tp_vocab / len(named_vocab), 4)
                            if named_vocab else 0.0),
    }
    for key in ("precision_strict", "precision_vocab"):
        p, r = row[key], row["recall"]
        row["f1_" + key.split("_", 1)[1]] = (
            round(2 * p * r / (p + r), 4) if p + r else 0.0)
    return row


def _migrate_row(row: dict[str, Any],
                 vocabulary: Any = None) -> dict[str, Any]:
    """Upgrade a checkpoint row from an older schema in place-free form.

    v1 rows have no raw counts (``false_positives_strict`` etc.),
    which crashed the anonymized per-image export on resume. They
    do carry the expected/predicted item lists, so the counts are
    recomputed exactly by re-scoring -- no model call is re-spent.
    v1/v2 rows were also scored against AICook's vocabulary for
    every dataset; re-scoring them with the current dataset's
    ``vocabulary`` repairs the vocabulary counts from the stored
    item lists (names already folded onto AICook classes, e.g.
    prawn->shrimp, cannot always be unfolded -- see report note).
    Rows without item lists keep whatever they have and get safe
    defaults for the missing count/rate fields instead of KeyError.
    """
    expected = row.get("expected_items")
    predicted = row.get("predicted_items")
    if isinstance(expected, list) and isinstance(predicted, list):
        saved_confidences = row.get("predicted_confidences") or {}
        return score_case(
            {"id": row.get("id", ""), "expected_items": expected},
            [{"ingredient": str(p),
              "confidence": saved_confidences.get(str(p))}
             if isinstance(saved_confidences, dict) else str(p)
             for p in predicted],
            vocabulary=vocabulary if vocabulary is not None
            else row.get("vocabulary"))
    migrated = dict(row)
    tp = int(migrated.get("true_positives") or 0)
    expected_count = int(migrated.get("expected_count")
                         or tp + int(migrated.get("false_negatives") or 0))
    predicted_count = int(
        migrated.get("predicted_count")
        or tp + int(migrated.get("false_positives_strict") or 0))
    migrated.setdefault("true_positives", tp)
    migrated.setdefault("true_positives_vocab", tp)
    migrated.setdefault("named_count", predicted_count)
    migrated.setdefault("named_vocab_count", predicted_count)
    migrated.setdefault("vocabulary", sorted(_vocabulary_set(
        vocabulary if vocabulary is not None
        else migrated.get("vocabulary") or AICOOK_CLASSES)))
    migrated.setdefault("vocabulary_size", len(migrated["vocabulary"]))
    migrated.setdefault("false_positives_strict",
                        max(predicted_count - tp, 0))
    migrated.setdefault("false_positives_vocab",
                        migrated["false_positives_strict"])
    migrated.setdefault("false_negatives", max(expected_count - tp, 0))
    for key in ("expected_items", "predicted_items", "missed_items",
                "extra_items", "extra_outside_vocabulary"):
        migrated.setdefault(key, [])
    migrated.setdefault("predicted_confidences", {})
    for key in ("recall", "precision_strict", "precision_vocab",
                "f1_strict", "f1_vocab"):
        migrated.setdefault(key, 0.0)
    return migrated


def _bootstrap_ci(rows: list[dict[str, Any]], resamples: int = 1000,
                  seed: int = 42) -> dict[str, Any]:
    """Per-image bootstrap 95% CIs for micro precision/recall/F1.

    Images (not items) are resampled, because items in one fridge
    photo are correlated; a per-item Wilson interval would pretend
    they are independent and come out too narrow. Deterministic
    (seed 42) so the same rows always give the same interval.
    """
    if not rows:
        return {}
    rng = random.Random(seed)
    keys = ("micro_strict_precision", "micro_vocab_precision",
            "micro_recall", "micro_strict_f1", "micro_vocab_f1")
    samples: dict[str, list[float]] = {k: [] for k in keys}
    n = len(rows)
    for _ in range(resamples):
        tp = tpv = fp_s = fp_v = fn = 0
        for _ in range(n):
            r = rows[rng.randrange(n)]
            tp += r["true_positives"]
            tpv += r.get("true_positives_vocab", r["true_positives"])
            fp_s += r["false_positives_strict"]
            fp_v += r["false_positives_vocab"]
            fn += r["false_negatives"]
        p_s = tp / (tp + fp_s) if tp + fp_s else 0.0
        p_v = tpv / (tpv + fp_v) if tpv + fp_v else 0.0
        rec = tp / (tp + fn) if tp + fn else 0.0
        samples["micro_strict_precision"].append(p_s)
        samples["micro_vocab_precision"].append(p_v)
        samples["micro_recall"].append(rec)
        samples["micro_strict_f1"].append(
            2 * p_s * rec / (p_s + rec) if p_s + rec else 0.0)
        samples["micro_vocab_f1"].append(
            2 * p_v * rec / (p_v + rec) if p_v + rec else 0.0)
    out: dict[str, Any] = {
        "method": "per-image bootstrap, 1000 resamples, seed 42",
        "level": 0.95}
    for key, values in samples.items():
        values.sort()
        out[key] = [round(values[int(0.025 * (len(values) - 1))], 4),
                    round(values[int(0.975 * (len(values) - 1))], 4)]
    return out


def _confidence_calibration(rows: list[dict[str, Any]]) -> dict[str, Any]:
    """Correctness by model-reported confidence bin (strict labels).

    Confidence is uncalibrated; this measures whether higher values
    are actually more often labelled, without presenting the raw
    score as a probability.
    """
    bins = [(0.0, 0.3), (0.3, 0.6), (0.6, 0.8), (0.8, 1.01)]
    out: dict[str, Any] = {"scored_predictions": 0, "bins": {}}
    for low, high in bins:
        label = f"{low:.1f}-{min(high, 1.0):.1f}"
        total = correct = 0
        for row in rows:
            expected = set(row.get("expected_items") or [])
            for name, confidence in (
                    row.get("predicted_confidences") or {}).items():
                if low <= float(confidence) < high:
                    total += 1
                    correct += name in expected
        out["scored_predictions"] += total
        out["bins"][label] = {
            "predictions": total, "labelled": correct,
            "labelled_share": round(correct / total, 4) if total else None,
        }
    return out


def aggregate(rows: list[dict[str, Any]],
              vocabulary: Any = None) -> dict[str, Any]:
    if not rows:
        return {}
    rows = [_migrate_row(r, vocabulary) for r in rows]
    tp = sum(r["true_positives"] for r in rows)
    tp_vocab = sum(r.get("true_positives_vocab", r["true_positives"])
                   for r in rows)
    fp_strict = sum(r["false_positives_strict"] for r in rows)
    fp_vocab = sum(r["false_positives_vocab"] for r in rows)
    fn = sum(r["false_negatives"] for r in rows)
    named, named_vocab, expected = tp + fp_strict, tp_vocab + fp_vocab, tp + fn
    vocab_rows = [r for r in rows if r.get("named_vocab_count", 1)]

    def prf(p_num: int, p_den: int) -> dict[str, float]:
        p = p_num / p_den if p_den else 0.0
        r = tp / expected if expected else 0.0
        return {"precision": round(p, 4), "recall": round(r, 4),
                "f1": round(2 * p * r / (p + r), 4) if p + r else 0.0}

    return {
        "images": len(rows),
        "task_type": TASK_TYPE,
        "vocabulary_size": len(_vocabulary_set(
            vocabulary if vocabulary is not None
            else rows[0].get("vocabulary") or AICOOK_CLASSES)),
        # Pooled counts: strict fp counts every unlabelled name,
        # vocab fp only unlabelled names inside this dataset's classes.
        "counts": {
            "true_positives": tp,
            "true_positives_vocab": tp_vocab,
            "false_positives_strict": fp_strict,
            "false_positives_vocab": fp_vocab,
            "false_negatives": fn,
        },
        "micro_strict": prf(tp, named),
        "micro_vocab": prf(tp_vocab, named_vocab),
        "macro_precision_strict": round(
            statistics.fmean(r["precision_strict"] for r in rows), 4),
        # Rows naming nothing inside the vocabulary have an undefined
        # vocabulary precision and are excluded, not scored 0.
        "macro_precision_vocab": round(
            statistics.fmean(r["precision_vocab"] for r in vocab_rows), 4)
        if vocab_rows else 0.0,
        "macro_vocab_images": len(vocab_rows),
        "macro_recall": round(statistics.fmean(r["recall"] for r in rows), 4),
        "macro_f1_strict": round(
            statistics.fmean(r["f1_strict"] for r in rows), 4),
        "macro_f1_vocab": round(
            statistics.fmean(r["f1_vocab"] for r in vocab_rows), 4)
        if vocab_rows else 0.0,
        "confidence_intervals_95": _bootstrap_ci(rows),
        "confidence_calibration": _confidence_calibration(rows),
    }


def anonymized_per_image(rows: list[dict[str, Any]],
                         vocabulary: Any = None) -> list[dict[str, Any]]:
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
    } for row in (_migrate_row(r, vocabulary) for r in rows)]
    return sorted(anonymized, key=lambda r: r["image_id_hash"])


# --- providers ------------------------------------------------------------

def mock_provider(case: dict[str, Any]) -> list[str]:
    """Ground-truth echo: validates harness/scoring, NOT a model."""
    return list(case["expected_items"])


def live_provider(case: dict[str, Any]) -> list[dict[str, Any]]:  # pragma: no cover
    """Same logic as POST /pantry/vision, with cache bypassed.

    Every benchmark image must be a real inference; a cache hit
    would report another configuration's prediction and fake the
    latency. Confidence rides along for calibration scoring.
    """
    from app import vision
    data = Path(case["path"]).read_bytes()
    items = vision.parse_image(
        base64.b64encode(data).decode(), use_cache=False)
    if items is None:
        raise RuntimeError("vision unavailable (no key / API error)")
    return [{"ingredient": i.ingredient, "confidence": i.confidence}
            for i in items]


def is_quota_error(exc: BaseException) -> bool:
    name, msg = type(exc).__name__.lower(), str(exc).lower()
    return "quota" in name or "resourceexhausted" in name or "429" in msg


def _fingerprint(cases: list[dict[str, Any]],
                 version: int = CHECKPOINT_SCHEMA_VERSION) -> str:
    pairs = [(c["id"], c["expected_items"]) for c in cases]
    if version == 1:  # legacy formula, pre-schema-version checkpoints
        return hashlib.sha256(json.dumps(pairs).encode()).hexdigest()
    if version == 2:  # v2: schema + cases, no vocabulary
        return hashlib.sha256(json.dumps(
            {"schema_version": version, "cases": pairs}).encode()).hexdigest()
    # v3+: the dataset vocabulary is part of the identity, so rows
    # scored against another dataset's classes cannot resume here.
    return hashlib.sha256(json.dumps(
        {"schema_version": version, "cases": pairs,
         "vocabulary": dataset_vocabulary(cases)}).encode()).hexdigest()


def checkpoint_path_for(dataset_dir: Path,
                        dataset_name: str | None = None,
                        reports_dir: Path = REPORTS) -> Path:
    """Per-dataset live checkpoint path.

    Dec 28, 2026: every dataset shared
    ``vision_eval_live_checkpoint.json``, so each ``--fresh`` run
    overwrote the previous dataset's saved predictions and the
    Fridge detection merged / fridge-object runs could no longer be
    re-scored after the vocabulary-scorer fix. AICook keeps the
    legacy filename so an interrupted AICook run still resumes;
    every other dataset gets its own slug-named file, and
    ``--fresh`` deletes only that dataset's checkpoint.
    """
    label = dataset_name or Path(dataset_dir).name
    slug = re.sub(r"[^a-z0-9]+", "-", label.lower()).strip("-")
    if slug in ("", "aicook") or Path(dataset_dir) == DEFAULT_DATASET:
        return reports_dir / "vision_eval_live_checkpoint.json"
    return reports_dir / f"vision_eval_live_{slug}_checkpoint.json"


def _prompt_sha256() -> str | None:
    """Hash of the live vision prompt, or None if app deps absent."""
    try:
        from app.vision import VISION_SYSTEM_PROMPT
    except Exception:  # pragma: no cover - app deps absent in eval-only env
        return None
    return hashlib.sha256(
        VISION_SYSTEM_PROMPT.encode("utf-8")).hexdigest()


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
        # Prompt identity: rows predicted under a different prompt
        # must never resume into a prompt A/B measurement.
        "prompt_sha256": _prompt_sha256(),
        "per_case": rows, "latencies_ms": latencies,
    }, indent=2) + "\n", encoding="utf-8")
    tmp.replace(checkpoint_path)


def reproducibility_metadata(mode: str,
                             vocabulary: list[str]) -> dict[str, Any]:
    """Provenance recorded with every run (no secrets, no quota use).

    Prompt hash and model name identify what was measured; the git
    commit identifies the scorer. Anything unavailable locally is
    recorded as such rather than guessed.
    """
    prompt_hash = _prompt_sha256()
    commit = None
    try:
        commit = subprocess.check_output(
            ["git", "rev-parse", "HEAD"], cwd=ROOT.parent,
            text=True, timeout=5).strip() or None
    except Exception:
        commit = None
    return {
        "task_type": TASK_TYPE,
        "task_note": ("Image-level ingredient classification (set of "
                      "names per image); not object detection, "
                      "quantity estimation, or inventory accuracy."),
        "model": (os.environ.get("GEMINI_VISION_MODEL")
                  or os.environ.get("GEMINI_MODEL")
                  or "gemini-3.5-flash-lite (default)") if mode == "live"
                 else "mock (ground-truth echo)",
        "prompt_sha256": prompt_hash,
        "eval_code_commit": commit,
        "checkpoint_schema_version": CHECKPOINT_SCHEMA_VERSION,
        "sample_seed": 42,
        "vocabulary": vocabulary,
        "vocabulary_size": len(vocabulary),
        "vocabulary_source": ("dataset COCO categories / YOLO names"
                              if vocabulary else
                              "AICook 30 classes (legacy default)"),
        "normalization": ("lowercase, underscores; synonym/plural "
                          "folds applied only when the target class "
                          "is in this dataset's vocabulary"),
        "confidence_intervals": ("per-image bootstrap 95% CI in "
                                 "aggregate.confidence_intervals_95"),
        "inference_cache": ("bypassed on live runs; every image is "
                            "a real inference" if mode == "live"
                            else "not applicable (mock)"),
    }


def run(provider: Callable[[dict[str, Any]], list[Any]],
        cases: list[dict[str, Any]], mode: str, delay_seconds: float = 0.0,
        checkpoint_path: Path | None = None,
        quota_retry_seconds: float = 35.0,
        sleep: Callable[[float], None] = time.sleep,
        progress: bool = False,
        sampling: dict[str, Any] | None = None,
        dataset_name: str | None = None,
        dataset_provenance: str | None = None) -> dict[str, Any]:
    vocabulary = dataset_vocabulary(cases) or list(AICOOK_CLASSES)
    rows: list[dict[str, Any]] = []
    latencies: list[float] = []
    if checkpoint_path and checkpoint_path.exists():
        try:
            saved = json.loads(checkpoint_path.read_text(encoding="utf-8"))
            # v1 checkpoints have no schema_version field. Accept the
            # current version, or v1/v2 with their legacy fingerprints
            # and migrate/re-score their rows against this dataset's
            # vocabulary; anything else (unknown future schema,
            # different sample) is ignored rather than resumed.
            version = saved.get("schema_version", 1)
            # A checkpoint recorded under a different prompt holds
            # predictions from that prompt; resuming it would mix two
            # prompts in one measurement, so ignore it (the caller
            # re-runs fresh). Legacy checkpoints predate the field
            # and are still accepted for scorer re-scoring -- a live
            # prompt A/B must pass --fresh against those.
            saved_prompt = saved.get("prompt_sha256")
            prompt_matches = saved_prompt is None or \
                saved_prompt == _prompt_sha256()
            if prompt_matches and saved.get("mode") == mode and version in (
                    1, 2, CHECKPOINT_SCHEMA_VERSION) and \
                    saved.get("fingerprint") == _fingerprint(cases, version):
                ids = {c["id"] for c in cases}
                rows = [_migrate_row(r, vocabulary)
                        for r in saved.get("per_case", [])
                        if isinstance(r, dict) and r.get("id") in ids]
                latencies = [float(x) for x in
                             saved.get("latencies_ms", [])[:len(rows)]]
                if version != CHECKPOINT_SCHEMA_VERSION and rows:
                    # Persist the migration so the file on disk is the
                    # current schema even if every case resumes and no
                    # new call (and therefore no checkpoint write)
                    # happens.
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
        rows.append(score_case(case, predicted, vocabulary=vocabulary))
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
        "dataset": dataset_name or (
            "AICook v1 (516 real fridge photos, 30 classes, MIT)"
            if vocabulary == sorted(AICOOK_CLASSES) else
            f"local dataset ({len(vocabulary)} classes)"),
        "dataset_provenance": dataset_provenance or (
            "Roboflow Universe karel-cornelis-q2qqg/aicook-lcv4d v1, MIT"
            if vocabulary == sorted(AICOOK_CLASSES) else
            "not supplied (--dataset-provenance); do not claim "
            "multi-kitchen coverage without it"),
        "task_type": TASK_TYPE,
        "reproducibility": reproducibility_metadata(mode, vocabulary),
        "sample_seed": 42,
        "sampling": sampling or {
            "method": "uniform random, seed 42",
            "sampled_images": len(cases), "hard_cap": HARD_CAP},
        "planned_images": len(cases),
        "completed_images": len(rows),
        "failed_or_incomplete_images": len(cases) - len(rows),
        "resumed_cases": resumed,
        "median_latency_ms": (round(statistics.median(latencies), 2)
                              if latencies else 0.0),
        "aggregate": aggregate(rows, vocabulary),
        "per_case": rows,
    }


def build_report(results: dict[str, Any]) -> str:
    """Markdown summary; strict precision always beside vocab.

    Strict counts every named item; vocabulary-filtered ignores
    names outside this dataset's labelled classes (which may still
    be correct). Reporting only the vocab view would flatter
    precision, so both micro and macro views and the raw counts
    are printed. This is image-level ingredient classification
    (a set of names per image), not object detection.
    """
    agg = results["aggregate"]
    counts = agg.get("counts", {})
    vocab_size = agg.get("vocabulary_size", 30)
    repro = results.get("reproducibility", {})
    ci = agg.get("confidence_intervals_95", {})
    lines = [
        "# Pantry-vision evaluation (real fridge photos)", "",
        "Task: image-level ingredient classification [set of named "
        "ingredients per image] — not object detection, quantity "
        "estimation, or complete inventory accuracy.", "",
        f"Mode: **{results['mode']}** — {results['note']}", "",
        f"Dataset: {results['dataset']}; provenance: "
        f"{results.get('dataset_provenance', 'not recorded')}; "
        f"vocabulary {vocab_size} classes (this dataset's own); "
        f"sample {agg.get('images', 0)} images "
        f"({results['sampling']['method']}; sample strata "
        f"{results['sampling'].get('sample_strata', {})}); "
        f"planned {results.get('planned_images', agg.get('images', 0))}, "
        f"failed/incomplete "
        f"{results.get('failed_or_incomplete_images', 0)}.", "",
        f"- Reproducibility: model {repro.get('model', 'not recorded')}, "
        f"prompt sha256 {repro.get('prompt_sha256')}, eval code commit "
        f"{repro.get('eval_code_commit')}, seed "
        f"{repro.get('sample_seed', 42)}, normalization: "
        f"{repro.get('normalization', 'not recorded')}",
        f"- Counts: tp {counts.get('true_positives')} [named and "
        f"labelled], fp strict {counts.get('false_positives_strict')} "
        f"[named but not labelled], fp vocab "
        f"{counts.get('false_positives_vocab')} [named, not labelled, "
        f"inside this dataset's {vocab_size} classes], fn "
        f"{counts.get('false_negatives')} [labelled but missed]",
        f"- Micro precision (strict) {agg['micro_strict']['precision']} "
        "[share of all named items that are labelled], recall "
        f"{agg['micro_strict']['recall']} [share of labelled items "
        f"named], F1 {agg['micro_strict']['f1']}",
        f"- Micro precision ({vocab_size}-class vocabulary only) "
        f"{agg['micro_vocab']['precision']}, F1 {agg['micro_vocab']['f1']} "
        "[ignores correctly named items outside this dataset's "
        "labelled classes]",
        f"- 95% CIs [per-image bootstrap]: strict precision "
        f"{ci.get('micro_strict_precision')}, vocabulary precision "
        f"{ci.get('micro_vocab_precision')}, recall "
        f"{ci.get('micro_recall')}",
        f"- Macro precision strict {agg['macro_precision_strict']} / "
        f"vocabulary {agg['macro_precision_vocab']} [per-image means], "
        f"macro recall {agg['macro_recall']}, macro F1 strict "
        f"{agg['macro_f1_strict']} / vocabulary {agg['macro_f1_vocab']}",
        f"- Confidence calibration [labelled share by model-reported "
        f"confidence bin; uncalibrated, not a probability]: "
        f"{agg.get('confidence_calibration', {})}",
        f"- Median latency {results['median_latency_ms']} ms"
        + (" [mock echo, not a model]" if results["mode"] == "mock" else ""),
        "- Per-image tp/fp/fn counts (hashed image ids, no filenames) "
        "are in the matching `*_per_image_anonymized.json`; that file "
        "is the publishable one. Full per-image predictions/expected "
        "labels stay in the local `*_results.json`.",
        "", "Limits: ground truth has no items outside this dataset's "
        "classes, so strict precision understates correctness; "
        "provenance above bounds any multi-kitchen claim. Live run "
        "(owner): `python eval/eval_vision.py --live --confirm-quota` "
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
    ap.add_argument("--dataset-name", default=None,
                    help="dataset name/version recorded in the report "
                         "(default: inferred; AICook for the default dir)")
    ap.add_argument("--dataset-provenance", default=None,
                    help="source/licence/multi-kitchen provenance "
                         "recorded in the report")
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
        checkpoint = checkpoint_path_for(args.dataset_dir,
                                         args.dataset_name)
        if args.fresh and checkpoint.exists():
            checkpoint.unlink()
        delay = 5.0 if args.delay_seconds is None else max(0.0, args.delay_seconds)
        results = run(live_provider, cases, "live", delay_seconds=delay,
                      checkpoint_path=checkpoint, progress=True,
                      sampling=sampling,
                      dataset_name=args.dataset_name,
                      dataset_provenance=args.dataset_provenance)
        stem = "vision_eval_live"
    else:
        results = run(mock_provider, cases, "mock", sampling=sampling,
                      dataset_name=args.dataset_name,
                      dataset_provenance=args.dataset_provenance)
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
            "dataset_provenance": results.get("dataset_provenance"),
            "task_type": results.get("task_type", TASK_TYPE),
            "reproducibility": results.get("reproducibility"),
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

"""Frozen held-out split + hash manifest for the eval datasets.

Why: ranking parameters and scorer thresholds were historically
selected on the same cases used to report them, so those deltas are
regression signals, not unbiased estimates. From Dec 27, 2026 the
labeled cases are split once, deterministically, into dev (~75%) and
held-out (~25%):

    held_out(section, case_id) =
        int(sha256(f"{section}:{case_id}")) % 4 == 0

Rules (see docs/EVALUATION_METHODOLOGY.md):
- Tune parameters/thresholds on dev cases only.
- Report held-out numbers once per change, after the change is
  chosen; never iterate against them.
- Adding new cases is fine (they land in dev or held-out by the same
  rule), but editing/relabeling a held-out case, or changing the
  rule, is a new freeze and must be recorded as one.
- Honest caveat: the freeze cannot retroactively un-tune parameters
  chosen before it (the Dec 24 search weights saw all 75 queries).
  It only disciplines changes from Dec 27, 2026 onward; the similar-
  recipe boosts added that day were selected on dev cases only.

``python eval/freeze_heldout.py`` rewrites
``datasets/heldout_split.json`` and ``datasets/heldout_manifest.json``
(sha256 of every dataset file + the split itself).
``python eval/freeze_heldout.py --check`` verifies both files match
the current datasets and exits non-zero on drift (a dataset edit
that was not re-frozen, or a hand-edited split).
"""

from __future__ import annotations

import hashlib
import json
import sys
from pathlib import Path
from typing import Any

HERE = Path(__file__).resolve().parent
DATASETS = HERE / "datasets"
SPLIT_PATH = DATASETS / "heldout_split.json"
MANIFEST_PATH = DATASETS / "heldout_manifest.json"
FROZEN_ON = "2026-12-27"
RULE = "held_out iff int(sha256(f'{section}:{case_id}'), 16) % 4 == 0"
# Dataset files whose bytes the manifest pins. The split/manifest
# themselves are excluded (the manifest records the split's hash).
PINNED_FILES = (
    "ai_eval_dataset.json",
    "corpus_expanded.json",
    "corpus_live99.json",
    "expanded_eval_cases.json",
    "live99_cases.json",
    "verifier_cases.json",
)


def is_held_out(section: str, case_id: str) -> bool:
    digest = hashlib.sha256(f"{section}:{case_id}".encode()).hexdigest()
    return int(digest, 16) % 4 == 0


def _sections() -> dict[str, list[str]]:
    """Section name -> case ids, for every labeled dataset present."""
    sections: dict[str, list[str]] = {}
    ai_eval = json.loads((DATASETS / "ai_eval_dataset.json").read_text(encoding="utf-8"))
    for name in ("search_queries", "recommendation_cases", "similar_cases",
                 "dietary_cases", "ingredient_match_cases"):
        sections[name] = [case["id"] for case in ai_eval[name]]
    expanded = json.loads(
        (DATASETS / "expanded_eval_cases.json").read_text(encoding="utf-8"))["cases"]
    for case in expanded:
        sections.setdefault(f"expanded:{case['kind']}", []).append(case["id"])
    verifier_path = DATASETS / "verifier_cases.json"
    if verifier_path.exists():
        verifier = json.loads(verifier_path.read_text(encoding="utf-8"))["cases"]
        for case in verifier:
            sections.setdefault(f"verifier:{case['category']}", []).append(case["id"])
    return sections


def build_split() -> dict[str, Any]:
    sections: dict[str, Any] = {}
    total_dev = total_held = 0
    for name, ids in sorted(_sections().items()):
        held = [i for i in ids if is_held_out(name, i)]
        dev = [i for i in ids if not is_held_out(name, i)]
        sections[name] = {"dev": dev, "held_out": held,
                          "dev_count": len(dev), "held_out_count": len(held)}
        total_dev += len(dev)
        total_held += len(held)
    return {
        "frozen_on": FROZEN_ON,
        "rule": RULE,
        "policy": (
            "Tune on dev only; report held-out once per change after it is "
            "chosen; never iterate against held-out. Relabeling a held-out "
            "case or changing the rule is a new freeze. Parameters chosen "
            "before 2026-12-27 (e.g. Dec 24 search weights) saw all cases, "
            "so held-out is not pristine for them."
        ),
        "totals": {"dev": total_dev, "held_out": total_held},
        "sections": sections,
    }


def _sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def build_manifest(split_bytes: bytes) -> dict[str, Any]:
    files = {}
    for name in PINNED_FILES:
        path = DATASETS / name
        if path.exists():
            files[name] = {"sha256": _sha256(path), "bytes": path.stat().st_size}
    return {
        "frozen_on": FROZEN_ON,
        "rule": RULE,
        "files": files,
        "heldout_split_sha256": hashlib.sha256(split_bytes).hexdigest(),
    }


def _dump(data: dict[str, Any]) -> bytes:
    return (json.dumps(data, indent=2, sort_keys=True) + "\n").encode("utf-8")


def main(argv: list[str]) -> int:
    split_bytes = _dump(build_split())
    manifest_bytes = _dump(build_manifest(split_bytes))
    if "--check" in argv:
        problems = []
        for path, expected in ((SPLIT_PATH, split_bytes),
                               (MANIFEST_PATH, manifest_bytes)):
            if not path.exists():
                problems.append(f"{path.name} missing")
            elif path.read_bytes() != expected:
                problems.append(f"{path.name} drifted from current datasets")
        if problems:
            print("held-out freeze check FAILED:", "; ".join(problems))
            return 1
        print("held-out freeze check OK")
        return 0
    SPLIT_PATH.write_bytes(split_bytes)
    MANIFEST_PATH.write_bytes(manifest_bytes)
    split = json.loads(split_bytes)
    print(f"froze split: dev={split['totals']['dev']} "
          f"held_out={split['totals']['held_out']}")
    for name, s in split["sections"].items():
        print(f"  {name}: dev {s['dev_count']} / held-out {s['held_out_count']}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))

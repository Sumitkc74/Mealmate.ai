"""Region/crop vision experiment harness (mock by default, no quota).

Motivation: fridge-object recall 0.3831 [share of labelled items
named] vs AICook 0.7357, and two prompt revisions failed to lift it
without losing strict precision. Prompting alone looks exhausted, so
the next measured lever is image preprocessing: run the same vision
prompt on the full image plus overlapping crops (quadrants), then
merge/dedupe. Smaller regions may make small/back-row items legible;
the cost is more calls per image (full + 4 quadrants = 5x quota and
latency), which this harness accounts explicitly.

DEFAULT IS MOCK: the mock provider echoes ground truth split across
regions, validating crop planning, merging and call accounting only.
It is NOT a model result and cannot show a recall gain. A live run
needs ``--live --confirm-quota`` plus GEMINI_API_KEY and Pillow
(crop encoding); it is owner-run and capped by ``--limit`` images
(each image spends 1 + n_crops calls). Decision rule for adopting:
fridge-object recall must rise on the same stratified 120 sample
without a material strict-precision fall, same rule that reverted
the Dec 29 prompt; otherwise keep single-image inference.

Run from ai-service:
``python eval/eval_vision_regions.py``                 (mock)
``python eval/eval_vision_regions.py --live --confirm-quota --limit 120``
"""

from __future__ import annotations

import argparse
import base64
import io
import json
import sys
from pathlib import Path
from typing import Any, Callable

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(Path(__file__).resolve().parent))

import eval_vision as ev  # noqa: E402

# Overlapping quadrants: each crop is 60% x 60%, so centre items
# appear in multiple crops and merge-dedupe is exercised.
CROP_BOXES: list[tuple[str, tuple[float, float, float, float]]] = [
    ("top-left", (0.0, 0.0, 0.6, 0.6)),
    ("top-right", (0.4, 0.0, 1.0, 0.6)),
    ("bottom-left", (0.0, 0.4, 0.6, 1.0)),
    ("bottom-right", (0.4, 0.4, 1.0, 1.0)),
]


def crop_plan(include_full: bool = True) -> list[str]:
    return (["full"] if include_full else []) + [n for n, _ in CROP_BOXES]


def merge_predictions(
        per_region: list[list[dict[str, Any]]]) -> list[dict[str, Any]]:
    """Dedupe by canonical name, keeping the highest confidence."""
    best: dict[str, dict[str, Any]] = {}
    for items in per_region:
        for item in items:
            name = ev.canonical_name(str(item.get("ingredient", "")))
            if not name:
                continue
            # Dedupe key folds simple plurals (egg/eggs across crops);
            # scoring still applies the dataset vocabulary folds.
            key = name[:-1] if name.endswith("s") and len(name) > 3 else name
            conf = item.get("confidence")
            cur = best.get(key)
            if cur is None or (conf or 0) > (cur.get("confidence") or 0):
                best[key] = {"ingredient": name, "confidence": conf}
    return [best[k] for k in sorted(best)]


def mock_region_provider(case: dict[str, Any],
                         region: str) -> list[dict[str, Any]]:
    """Ground-truth echo split by region: plumbing validation only."""
    items = list(case["expected_items"])
    if region == "full":
        return [{"ingredient": i, "confidence": 0.9} for i in items]
    idx = [n for n, _ in CROP_BOXES].index(region)
    return [{"ingredient": i, "confidence": 0.8}
            for j, i in enumerate(items) if j % len(CROP_BOXES) == idx]


def live_region_provider(case: dict[str, Any],
                         region: str) -> list[dict[str, Any]]:  # pragma: no cover
    """Crop with Pillow, then the production parse_image path."""
    from app import vision
    data = Path(case["path"]).read_bytes()
    if region != "full":
        try:
            from PIL import Image
        except ImportError as exc:
            raise RuntimeError(
                "live region run needs Pillow for crop encoding") from exc
        box = dict(CROP_BOXES)[region]
        img = Image.open(io.BytesIO(data)).convert("RGB")
        w, h = img.size
        crop = img.crop((int(box[0] * w), int(box[1] * h),
                         int(box[2] * w), int(box[3] * h)))
        buf = io.BytesIO()
        crop.save(buf, format="JPEG", quality=90)
        data = buf.getvalue()
    items = vision.parse_image(
        base64.b64encode(data).decode(), use_cache=False)
    if items is None:
        raise RuntimeError("vision unavailable (no key / API error)")
    return [{"ingredient": i.ingredient, "confidence": i.confidence}
            for i in items]


def run(cases: list[dict[str, Any]],
        provider: Callable[[dict[str, Any], str], list[dict[str, Any]]],
        include_full: bool = True) -> dict[str, Any]:
    regions = crop_plan(include_full)
    rows, calls = [], 0
    for case in cases:
        per_region = [provider(case, r) for r in regions]
        calls += len(regions)
        merged = merge_predictions(per_region)
        rows.append(ev.score_case(case, merged))
    agg = ev.aggregate(rows)
    return {"mode": "mock" if provider is mock_region_provider else "live",
            "images": len(cases), "regions": regions,
            "calls_per_image": len(regions), "total_calls": calls,
            "aggregate": agg}


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--dataset-dir", type=Path, default=ev.DEFAULT_DATASET)
    ap.add_argument("--limit", type=int, default=120)
    ap.add_argument("--live", action="store_true")
    ap.add_argument("--confirm-quota", action="store_true")
    ap.add_argument("--no-full", action="store_true",
                    help="crops only, no full-image call")
    args = ap.parse_args()
    if args.live and not args.confirm_quota:
        print("live run spends 5 calls/image; pass --confirm-quota")
        return 2
    cases = ev.stratified_sample_cases(
        ev.load_dataset(args.dataset_dir), args.limit)
    provider = live_region_provider if args.live else mock_region_provider
    result = run(cases, provider, include_full=not args.no_full)
    print(json.dumps({k: v for k, v in result.items()
                      if k != "aggregate"}, indent=2))
    agg = result["aggregate"]
    print("strict precision/recall:",
          agg["micro_strict"]["precision"], agg["micro_strict"]["recall"])
    if result["mode"] == "mock":
        print("MOCK plumbing validation only -- not a model result.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

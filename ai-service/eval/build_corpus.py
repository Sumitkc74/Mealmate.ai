"""Build the expanded evaluation corpus.

Merges the bundled recommender corpus (``data/recipes.json``, 64 recipes)
with the seeded library recipes in ``server/src/scripts/libraryRecipes*.json``
(10 + 30 + 30 = 70 recipes at the time of writing), deduplicating by
recipe id/slug and by normalized title, and writes
``eval/datasets/corpus_expanded.json`` in the same format the recommender
loads (``recipe_id`` / ``title`` / ``ingredients`` / ``tags`` / ``cuisine``,
plus ``prep_time`` / ``cook_time`` when known).

Note on counts: the live library is reported as 100 recipes, but the seed
files in the repo contain 70 library recipes and none of them duplicates a
bundled-corpus title/id, so the honest merged corpus is 64 + 70 = 134
recipes. The remaining live recipes are not in these files, so they cannot
be included without inventing them; nothing is dropped to force a round
number either.

Run from the ai-service directory: ``python eval/build_corpus.py``
(``--check`` verifies the committed corpus matches a fresh rebuild).
"""

from __future__ import annotations

import argparse
import json
import re
import sys
import unicodedata
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent.parent
BUNDLED_PATH = ROOT / "data" / "recipes.json"
LIBRARY_GLOB = ROOT.parent / "server" / "src" / "scripts" / "libraryRecipes*.json"
OUTPUT_PATH = Path(__file__).resolve().parent / "datasets" / "corpus_expanded.json"


def _norm_title(title: str) -> str:
    ascii_title = unicodedata.normalize("NFKD", title).encode("ascii", "ignore").decode()
    return re.sub(r"[^a-z0-9 ]+", " ", ascii_title.lower()).strip()


def _library_recipe(raw: dict[str, Any]) -> dict[str, Any]:
    ingredients = [
        str(i["name"]) if isinstance(i, dict) else str(i)
        for i in raw.get("ingredients", [])
    ]
    return {
        "recipe_id": str(raw["slug"]),
        "title": str(raw["title"]),
        "ingredients": ingredients,
        "tags": [str(t) for t in raw.get("tags", [])],
        "cuisine": raw.get("cuisine"),
        "prep_time": raw.get("prepTime"),
        "cook_time": raw.get("cookTime"),
    }


def build_corpus() -> tuple[list[dict[str, Any]], dict[str, int]]:
    """Return (merged corpus, counts) with id/title deduplication."""
    bundled = json.loads(BUNDLED_PATH.read_text(encoding="utf-8"))
    library: list[dict[str, Any]] = []
    for path in sorted(LIBRARY_GLOB.parent.glob(LIBRARY_GLOB.name)):
        library.extend(_library_recipe(r) for r in json.loads(path.read_text(encoding="utf-8")))

    merged: list[dict[str, Any]] = []
    seen_ids: set[str] = set()
    seen_titles: set[str] = set()
    skipped = 0
    for recipe in [*bundled, *library]:
        rid = str(recipe["recipe_id"])
        title_key = _norm_title(str(recipe["title"]))
        if rid in seen_ids or title_key in seen_titles:
            skipped += 1
            continue
        seen_ids.add(rid)
        seen_titles.add(title_key)
        merged.append(recipe)
    counts = {
        "bundled": len(bundled),
        "library": len(library),
        "duplicates_skipped": skipped,
        "merged": len(merged),
    }
    return merged, counts


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true",
                        help="fail if the committed corpus differs from a rebuild")
    args = parser.parse_args()
    corpus, counts = build_corpus()
    rendered = json.dumps(corpus, indent=2, ensure_ascii=False) + "\n"
    if args.check:
        current = OUTPUT_PATH.read_text(encoding="utf-8") if OUTPUT_PATH.exists() else ""
        if current != rendered:
            print(f"STALE: {OUTPUT_PATH} differs from a fresh rebuild {counts}")
            return 1
        print(f"OK: {OUTPUT_PATH.name} matches rebuild {counts}")
        return 0
    OUTPUT_PATH.write_text(rendered, encoding="utf-8")
    print(f"Wrote {OUTPUT_PATH} {counts}")
    return 0


if __name__ == "__main__":
    sys.exit(main())

"""Duplicate / near-duplicate scan over the library seed recipes.

Compares every pair in ``server/src/scripts/libraryRecipes*.json`` (the
seeded library; 70 recipes in the repo) and, with ``--expanded``, every pair
in the merged evaluation corpus (bundled 64 + library 70 = 134), using:

- title similarity: Jaccard over stemmed title tokens, ignoring a leading
  cuisine/demonym word (so "Lebanese Tabbouleh" vs "Tabbouleh Salad" still
  surfaces);
- ingredient similarity: Jaccard over canonical ingredient head tokens
  (preparation words after a comma and common descriptors dropped).

A pair is reported when title Jaccard >= 0.34, ingredient Jaccard >= 0.45,
or the combined score (0.5*title + 0.5*ingredient) >= 0.40. These are
review flags, not proof of duplication: regional variants of one dish
(pierogi/vareniki, two shakshukas) are expected and are not deleted.
Only an exact id/title duplicate would be a clear seed-file fix.

Writes ``eval/reports/duplicate_recipes.md`` and ``.json``.
Run from ai-service: ``python eval/duplicate_recipes.py [--expanded]``
"""

from __future__ import annotations

import argparse
import itertools
import json
import re
import sys
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from app._text import normalize, stemmed_tokens  # noqa: E402

REPORTS_DIR = Path(__file__).resolve().parent / "reports"

# Words that describe preparation/size rather than the food itself.
_DESCRIPTORS = {
    "fresh", "dried", "ground", "finely", "chopped", "minced", "grated",
    "sliced", "diced", "canned", "cooked", "raw", "warm", "large", "medium",
    "small", "ripe", "frozen", "optional", "or", "and", "with", "for",
    "flat", "leaf", "bone", "in", "whole", "smooth", "firm", "soft",
    "low", "moisture", "precooked", "fermented", "smoked", "roasted",
    "toasted", "peeled", "drained", "rinsed", "divided", "plus", "more",
}
# Leading demonym/cuisine words dropped from titles before comparing, so a
# regional prefix does not hide that two titles name the same dish.
_TITLE_PREFIXES = {
    "ethiopian", "peruvian", "filipino", "brazilian", "turkish",
    "vietnamese", "spanish", "polish", "nigerian", "georgian", "moroccan",
    "egyptian", "senegalese", "ghanaian", "south", "african", "lebanese",
    "iranian", "uzbek", "nepali", "sri", "lankan", "burmese", "cambodian",
    "indonesian", "malaysian", "singapore", "chinese", "japanese",
    "korean", "taiwanese", "hungarian", "swedish", "finnish", "greek",
    "thai", "cuban", "jamaican", "argentine", "colombian", "portuguese",
    "mexican", "indian", "french", "italian", "levantine", "israeli",
    "ukrainian", "russian", "kenyan", "german", "irish", "chilean",
    "trinidadian", "bhutanese", "classic", "hearty", "crispy", "spicy",
    "vegetarian", "vegan", "baked", "roasted", "grilled",
}


def title_tokens(title: str) -> set[str]:
    tokens = stemmed_tokens(title)
    while tokens and tokens[0] in _TITLE_PREFIXES:
        tokens = tokens[1:]
    return set(tokens)


def ingredient_tokens(ingredients: list[str]) -> set[str]:
    tokens: set[str] = set()
    for name in ingredients:
        head = name.split(",")[0]  # drop ", finely chopped" etc.
        head = re.sub(r"\(.*?\)", " ", head)
        for tok in stemmed_tokens(head):
            if tok not in _DESCRIPTORS and len(tok) > 2:
                tokens.add(tok)
    return tokens


def _jaccard(a: set[str], b: set[str]) -> float:
    return len(a & b) / len(a | b) if a and b else 0.0


def load_library() -> list[dict[str, Any]]:
    recipes: list[dict[str, Any]] = []
    scripts = ROOT.parent / "server" / "src" / "scripts"
    for path in sorted(scripts.glob("libraryRecipes*.json")):
        for raw in json.loads(path.read_text(encoding="utf-8")):
            recipes.append({
                "recipe_id": raw["slug"],
                "title": raw["title"],
                "ingredients": [i["name"] if isinstance(i, dict) else i
                                for i in raw.get("ingredients", [])],
                "source": path.name,
            })
    return recipes


def load_expanded() -> list[dict[str, Any]]:
    path = Path(__file__).resolve().parent / "datasets" / "corpus_expanded.json"
    return [{**r, "source": "corpus_expanded.json"}
            for r in json.loads(path.read_text(encoding="utf-8"))]


def find_pairs(recipes: list[dict[str, Any]]) -> list[dict[str, Any]]:
    prepared = [(r, title_tokens(r["title"]), ingredient_tokens(r["ingredients"]))
                for r in recipes]
    pairs = []
    for (ra, ta, ia), (rb, tb, ib) in itertools.combinations(prepared, 2):
        title_sim = _jaccard(ta, tb)
        ing_sim = _jaccard(ia, ib)
        combined = 0.5 * title_sim + 0.5 * ing_sim
        exact = normalize(ra["title"]) == normalize(rb["title"]) or \
            ra["recipe_id"] == rb["recipe_id"]
        if exact or title_sim >= 0.34 or ing_sim >= 0.45 or combined >= 0.40:
            pairs.append({
                "a": ra["recipe_id"], "a_title": ra["title"],
                "b": rb["recipe_id"], "b_title": rb["title"],
                "title_jaccard": round(title_sim, 3),
                "ingredient_jaccard": round(ing_sim, 3),
                "combined": round(combined, 3),
                "exact_duplicate": exact,
                "shared_ingredient_tokens": sorted(ia & ib),
            })
    return sorted(pairs, key=lambda p: -p["combined"])


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--expanded", action="store_true",
                        help="scan the merged 134-recipe eval corpus instead of the library seeds")
    args = parser.parse_args()
    recipes = load_expanded() if args.expanded else load_library()
    pairs = find_pairs(recipes)
    scope = "expanded eval corpus" if args.expanded else "library seed files"
    lines = [
        "# Duplicate / near-duplicate recipe scan",
        "",
        f"- Scope: {scope}, {len(recipes)} recipes, "
        f"{len(recipes) * (len(recipes) - 1) // 2} pairs compared.",
        "- Similarity: Jaccard (shared / union) over stemmed title tokens "
        "(leading cuisine word dropped) and over ingredient head tokens.",
        "- Flagged when title >= 0.34, ingredient >= 0.45, or combined >= 0.40. "
        "A flag means \"review\", not \"delete\": regional variants of one dish "
        "are legitimate library entries.",
        f"- Exact id/title duplicates: {sum(p['exact_duplicate'] for p in pairs)}.",
        "",
        "| A | B | Title | Ingredients | Combined |",
        "| --- | --- | ---: | ---: | ---: |",
    ]
    for p in pairs:
        lines.append(f"| {p['a_title']} (`{p['a']}`) | {p['b_title']} (`{p['b']}`) "
                     f"| {p['title_jaccard']:.3f} | {p['ingredient_jaccard']:.3f} "
                     f"| {p['combined']:.3f} |")
    REPORTS_DIR.mkdir(parents=True, exist_ok=True)
    suffix = "_expanded" if args.expanded else ""
    (REPORTS_DIR / f"duplicate_recipes{suffix}.md").write_text(
        "\n".join(lines) + "\n", encoding="utf-8")
    (REPORTS_DIR / f"duplicate_recipes{suffix}.json").write_text(
        json.dumps({"scope": scope, "recipes": len(recipes), "pairs": pairs},
                   indent=2) + "\n", encoding="utf-8")
    print(f"{scope}: {len(recipes)} recipes, {len(pairs)} flagged pairs, "
          f"{sum(p['exact_duplicate'] for p in pairs)} exact duplicates")
    for p in pairs:
        print(f"  {p['combined']:.3f} title={p['title_jaccard']:.3f} "
              f"ing={p['ingredient_jaccard']:.3f}  {p['a']} ~ {p['b']}")
    return 0


if __name__ == "__main__":
    sys.exit(main())

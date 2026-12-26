"""Coverage expansion: common ingredients that used to fall back to
the generic pantry factor now match a specific, anchored estimate."""

import json
from pathlib import Path

from app.sustainability import _lookup_ingredient, compute_footprint

NEW_NAMES = [
    "arugula", "swiss chard", "collard greens", "watercress", "fennel",
    "artichoke", "okra", "tomatillos", "poblano", "jalapeno", "serrano",
    "habanero", "pepperoncini", "passata", "pinto beans", "navy beans",
    "canned beans", "hummus", "guacamole", "nutritional yeast",
    "buttermilk", "kefir", "creme fraiche", "mascarpone", "cottage cheese",
    "goat cheese", "brie", "camembert", "gouda", "provolone",
    "monterey jack", "colby", "muenster", "havarti", "fontina", "asiago",
    "pecorino romano", "manchego", "jarlsberg", "edam", "gorgonzola",
    "roquefort", "stilton", "cotija", "half and half", "custard",
    "sorbet", "gelato", "margarine", "shortening", "gelatin", "agar agar",
    "agave nectar", "worcestershire sauce", "tamari", "oyster sauce",
    "sambal", "doubanjiang", "white miso", "satay sauce", "teriyaki sauce",
    "ponzu", "horseradish", "wasabi", "fennel seeds", "nigella seeds",
    "ajwain", "amchur", "chaat masala", "zaatar", "harissa",
    "shichimi togarashi", "furikake", "wakame", "kombu", "matcha",
    "espresso", "cocoa nibs", "bone broth", "clam juice", "sumac",
    "chipotle powder", "ancho powder", "kasuri methi", "asafoetida",
    "kala namak", "msg", "sourdough starter", "wonton wrappers",
    "dumpling wrappers", "spring roll wrappers", "panko", "matzo meal",
    "grits", "farro", "barley", "freekeh", "millet", "sorghum", "teff",
    "amaranth", "buckwheat", "oatmeal", "semolina", "tapioca starch",
    "arrowroot", "xanthan gum", "psyllium husk", "ground flaxseed",
    "hemp seeds", "poppy seeds",
]


def test_expanded_ingredients_match_specific_factors() -> None:
    fp = compute_footprint("coverage", NEW_NAMES)
    assert fp.matched_ingredient_count == len(NEW_NAMES)


def test_expanded_entries_carry_estimate_basis() -> None:
    meta = json.loads(
        (Path(__file__).parent.parent / "data" / "ingredient_metadata.json")
        .read_text(encoding="utf-8")
    )
    assert len(meta["ingredients"]) >= 423
    for name in NEW_NAMES:
        entry = meta["ingredients"][name]
        assert entry["estimate_basis"], name
        assert entry["category"] in meta["categories"], name
        assert entry["co2_kg_per_kg"] >= 0, name
        assert entry["cost_usd_per_kg"] > 0, name


def test_specific_entry_beats_generic_token_match() -> None:
    # "nutritional yeast" previously matched plain "yeast"; "goat
    # cheese" matched generic "cheese". Specific entries now win.
    assert _lookup_ingredient("nutritional yeast")[0] == "pantry"
    assert _lookup_ingredient("goat cheese")[0] == "dairy"
    assert _lookup_ingredient("brie")[0] == "dairy"
    assert _lookup_ingredient("barley")[0] == "grain"

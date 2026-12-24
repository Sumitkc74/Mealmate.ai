"""Canonical ingredient registry: stable ids + aliases for ingredient names.

One place that answers "are these two names the same food?" for the
recommender's pantry matching and the sustainability lookup, instead of
each module keeping its own alias table. An ingredient's id is the slug
of its canonical name (``green-onion``); known aliases (``scallion``,
``spring onion``) resolve to that id. Names with no registry entry get
an id from their own normalised, stemmed form, so unknown ingredients
still compare consistently (``Tomatoes`` and ``tomato`` share an id)
without ever collapsing two different foods: ``tofu`` and ``fish`` are
different ids, and no alias crosses food groups.

The registry is seeded from ``data/ingredient_metadata.json`` (the
sustainability table) plus the hand-curated alias map below. Mirror:
``server/src/utils/ingredientRegistry.ts`` — keep the alias map in sync.
"""

from __future__ import annotations

import json
import re
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path

from ._text import normalize, stemmed_tokens

_METADATA_PATH = Path(__file__).resolve().parent.parent / "data" / "ingredient_metadata.json"

#: Alias (normalised) -> canonical name. Same-food names only: a
#: related-but-different food (pasta vs noodle, coriander seed vs
#: cilantro leaf) is deliberately NOT an alias.
INGREDIENT_ALIASES: dict[str, str] = {
    "scallion": "green onion",
    "spring onion": "green onion",
    "coriander leaf": "cilantro",
    "coriander leaves": "cilantro",
    "garlic clove": "garlic",
    "all purpose flour": "flour",
    "plain flour": "flour",
    "aubergine": "eggplant",
    "courgette": "zucchini",
    "garbanzo bean": "chickpea",
    "garbanzo beans": "chickpea",
    "prawn": "shrimp",
    "prawns": "shrimp",
    "capsicum": "bell pepper",
    "rocket": "arugula",
    "icing sugar": "powdered sugar",
    "caster sugar": "sugar",
    "double cream": "heavy cream",
    "single cream": "cream",
    "soured cream": "sour cream",
    "yoghurt": "yogurt",
    "minced beef": "ground beef",
    "beef mince": "ground beef",
    "chicken stock": "chicken broth",
    "vegetable stock": "vegetable broth",
    "beef stock": "beef broth",
    "cornflour": "cornstarch",
    "bicarbonate of soda": "baking soda",
    "spring onions": "green onion",
    "scallions": "green onion",
}

_DESCRIPTOR_WORDS = {
    "fresh", "dried", "chopped", "diced", "minced", "sliced", "cooked",
    "raw", "boneless", "skinless", "large", "medium", "small", "ripe",
    "organic", "finely", "roughly", "thinly", "extra", "virgin",
}


@dataclass(frozen=True)
class IngredientEntry:
    """One canonical ingredient: stable id, display name, aliases."""

    id: str
    name: str
    aliases: tuple[str, ...] = ()
    category: str | None = None


def _slug(name: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")


def canonical_name(name: str) -> str:
    """Canonical form of an ingredient name: descriptors dropped,
    words stemmed, known aliases folded to the canonical name."""
    tokens = [t for t in stemmed_tokens(name) if t not in _DESCRIPTOR_WORDS]
    joined = " ".join(tokens)
    if not joined:
        return normalize(name)
    alias = INGREDIENT_ALIASES.get(joined) or INGREDIENT_ALIASES.get(normalize(name))
    if alias:
        return alias
    return joined


def canonical_ingredient_id(name: str) -> str:
    """Stable id for an ingredient name (``Scallions`` -> ``green-onion``)."""
    return _slug(canonical_name(name))


@lru_cache(maxsize=1)
def registry() -> dict[str, IngredientEntry]:
    """All known ingredients by id, seeded from the sustainability
    metadata table plus every alias target."""
    entries: dict[str, IngredientEntry] = {}
    try:
        with _METADATA_PATH.open("r", encoding="utf-8") as f:
            meta = json.load(f)
        for raw_name, value in (meta.get("ingredients") or {}).items():
            name = canonical_name(str(raw_name))
            entry_id = _slug(name)
            category = value.get("category") if isinstance(value, dict) else None
            entries.setdefault(
                entry_id,
                IngredientEntry(id=entry_id, name=name, category=category),
            )
    except (OSError, ValueError):
        pass  # registry still works from the alias map alone
    aliases_by_id: dict[str, list[str]] = {}
    for alias, target in INGREDIENT_ALIASES.items():
        aliases_by_id.setdefault(_slug(target), []).append(alias)
        entries.setdefault(_slug(target), IngredientEntry(id=_slug(target), name=target))
    for entry_id, aliases in aliases_by_id.items():
        entry = entries[entry_id]
        entries[entry_id] = IngredientEntry(
            id=entry.id,
            name=entry.name,
            aliases=tuple(sorted(aliases)),
            category=entry.category,
        )
    return entries


def resolve_ingredient(name: str) -> IngredientEntry:
    """Registry entry for a name, or a derived entry for unknown foods."""
    entry_id = canonical_ingredient_id(name)
    known = registry().get(entry_id)
    if known is not None:
        return known
    return IngredientEntry(id=entry_id, name=canonical_name(name))


def same_ingredient(a: str, b: str) -> bool:
    """True when two names are the same canonical ingredient."""
    id_a, id_b = canonical_ingredient_id(a), canonical_ingredient_id(b)
    return bool(id_a) and id_a == id_b

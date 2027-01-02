"""Weekly meal-plan generator (multi-objective).

Two strategies:

1. **Heuristic** (default, always available) — uses the trained TF-IDF
   recommender to score recipes against the user's pantry / preferences /
   allergies, then assembles a 7-day plan that:
     - matches each meal slot to recipes tagged for that slot
       (breakfast / lunch / dinner) when possible,
     - prefers recipes that maximise a user-tunable **multi-objective utility**
       (similarity to the user's pantry / preferences, sustainability,
        cost, pantry utilisation, weekly variety),
     - de-duplicates so no recipe repeats more than ``max_repeats`` times,
     - falls back to general recommendations when no slot-tagged options remain.

2. **LLM (Google Gemini)** (opt-in) — when ``GEMINI_API_KEY`` is set, the
   ``generate_with_llm`` function delegates to Gemini with a structured JSON
   prompt, then validates the response back into our schema. If the call fails
   for any reason, we transparently fall back to the heuristic — so the feature
   is always available.

The heuristic is fully deterministic given the same inputs (no RNG); the LLM
strategy is non-deterministic by nature but constrained by the schema.

Multi-objective utility
-----------------------
We score every (recipe, slot) candidate with a weighted sum of normalised
sub-scores in ``[0, 1]``::

    U = w_sim * similarity
      + w_eco * eco_score
      + w_cost * cost_score
      + w_pantry * pantry_utilisation
      + w_variety * variety_score

Each sub-score is min-max normalised across the candidate pool so the
weights themselves are directly interpretable. Presets are exposed via the
``PlannerObjective`` enum (``balanced`` / ``eco`` / ``budget`` / ``pantry``)
and the caller can override individual weights via ``MealPlanRequest.weights``.
"""

from __future__ import annotations

import json
import re
from datetime import date, timedelta
from collections import Counter
from typing import Any, Mapping

from . import gemini
from ._text import Recipe, allergen_term_matches, normalize, normalize_list
from .dietary import violates_dietary
from .knowledge_graph import get_knowledge_graph
from .recommender import RecommenderService
from .schemas import (
    MealPlanDay,
    MealPlanResponse,
    MealPlanSlot,
    PlannerObjective,
    SustainabilitySummary,
)
from .sustainability import (
    RecipeFootprint,
    compute_recipe_footprint,
    summarize_week,
)

DAYS = ("monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday")
MAX_DURATION_DAYS = 7


def _day_sequence(duration_days: int, start_date: str | None) -> list[tuple[str, str | None]]:
    """(weekday name, ISO date) for each generated day, max one week."""
    count = max(1, min(MAX_DURATION_DAYS, int(duration_days)))
    start = None
    if start_date:
        try:
            start = date.fromisoformat(start_date)
        except ValueError:
            start = None
    out = []
    for i in range(count):
        if start is not None:
            d = start + timedelta(days=i)
            out.append((DAYS[d.weekday()], d.isoformat()))
        else:
            out.append((DAYS[i], None))
    return out
SLOTS: tuple[str, ...] = ("breakfast", "lunch", "dinner")
# Optional extras, opt-in only: snacks fill the snacks box; drinks
# have no box and land in dinner. Neither is added by default.
OPTIONAL_SLOTS: tuple[str, ...] = ("drinks", "snacks")
LIGHT_TAGS = ("snack", "snacks", "drink", "drinks", "dessert")
HEAVY_TAGS = ("main", "main-course", "meal", "lunch", "dinner")


def _tags(recipe: Recipe) -> tuple[str, ...]:
    return tuple(t.lower() for t in recipe.tags)


def _is_drink(recipe: Recipe) -> bool:
    return "drink" in _tags(recipe)


def _is_snack(recipe: Recipe) -> bool:
    return any(t in _tags(recipe) for t in ("snack", "snacks"))


def _is_heavy(recipe: Recipe) -> bool:
    tags = _tags(recipe)
    if any(t in tags for t in LIGHT_TAGS):
        return False
    return any(t in tags for t in HEAVY_TAGS)
ALL_SLOTS: tuple[str, ...] = SLOTS + OPTIONAL_SLOTS
MAX_PER_SLOT = 6


# ---------------------------------------------------------------------------
# Objective presets — directly interpretable weights for the multi-objective
# utility used by ``_score_candidate``. Each preset sums to ~1.0 for
# comparability across runs.
# ---------------------------------------------------------------------------
OBJECTIVE_PRESETS: dict[PlannerObjective, dict[str, float]] = {
    "balanced": {"similarity": 0.40, "eco": 0.20, "cost": 0.15, "pantry": 0.15, "variety": 0.10},
    "eco":      {"similarity": 0.20, "eco": 0.55, "cost": 0.05, "pantry": 0.10, "variety": 0.10},
    "budget":   {"similarity": 0.20, "eco": 0.05, "cost": 0.55, "pantry": 0.10, "variety": 0.10},
    "pantry":   {"similarity": 0.30, "eco": 0.10, "cost": 0.10, "pantry": 0.40, "variety": 0.10},
}


def resolve_weights(
    objective: PlannerObjective,
    override: Mapping[str, float] | None,
) -> dict[str, float]:
    """Merge the preset with any user override and normalise to sum to 1.0."""
    base = dict(OBJECTIVE_PRESETS.get(objective, OBJECTIVE_PRESETS["balanced"]))
    if override:
        for k, v in override.items():
            if k in base and v is not None and v >= 0:
                base[k] = float(v)
    total = sum(base.values())
    if total <= 0:
        return dict(OBJECTIVE_PRESETS["balanced"])
    return {k: round(v / total, 4) for k, v in base.items()}


def _has_tag(recipe: Recipe, slot: str) -> bool:
    slot_norm = slot.lower()
    return any(t.lower() == slot_norm for t in recipe.tags)


# Plant-based milks are NOT dairy milk: a saved "dairy" (or "milk")
# allergy must not block a recipe whose only "milk" is a plant milk
# ("coconut milk", "almond milk", ...). The "milk" term still matches
# real milk, and a saved "soy" allergy still catches "soy milk"
# because the "soy" term itself matches. Keep this list and rule
# identical in planner.py, recommender.py, recipe_gen.py, rag.py,
# server/src/utils/allergens.ts and client/src/lib/allergens.ts.
# Do not change the 12-group allergen hierarchy.
PLANT_MILK_QUALIFIERS: tuple[str, ...] = (
    "almond", "cashew", "coconut", "flax", "hazelnut", "hemp",
    "macadamia", "oat", "pea", "pecan", "pistachio", "rice",
    "soy", "sunflower", "walnut",
)
_PLANT_MILK_RE = re.compile(
    r"\b(?:" + "|".join(PLANT_MILK_QUALIFIERS) + r")[-\s]+milks?\b"
)


def _strip_plant_milks(text: str) -> str:
    """Remove plant-milk phrases from ``text`` so a bare "milk" match only
    sees real (dairy) milk. A recipe with both plant milk and real milk
    still matches, because only the plant-milk phrase is removed."""
    return _PLANT_MILK_RE.sub(" ", text)


def _term_matches_ingredient(term: str, ingredient: str) -> bool:
    """Whole-word allergen match (see app._text.allergen_term_matches):
    "egg" does not match "eggplant", "pea" does not match "peanut",
    a bare "milk" never matches a plant milk, and "butter" never
    matches peanut butter."""
    return allergen_term_matches(term, ingredient)


def _violates_allergy(recipe: Recipe, allergies: list[str]) -> bool:
    if not allergies:
        return False
    # Expand group terms (e.g. "dairy") to their concrete members
    # (milk, butter, cheese, yogurt, cream, ...) before matching, so a
    # saved group allergy blocks recipes containing a member ingredient.
    # expand_allergens() also keeps the original term, so a saved "milk"
    # still catches milk. Used by both the heuristic pool filter and the
    # LLM-path validation below.
    expanded = get_knowledge_graph().expand_allergens(allergies)
    norm = [a for a in (a.lower().strip() for a in expanded) if a]
    # Title too, mirroring the dietary screen and recipe_gen: a dish
    # named for an allergen ("Peanut Noodles") must not slip through
    # just because its ingredient list omits the word.
    for ing in (recipe.title, *recipe.ingredients):
        ing_l = ing.lower()
        if any(_term_matches_ingredient(a, ing_l) for a in norm):
            return True
    return False


def _pantry_utilisation(recipe: Recipe, pantry_norm: set[str]) -> float:
    if not pantry_norm or not recipe.ingredients:
        return 0.0
    ings = {normalize(i) for i in recipe.ingredients}
    overlap = len(pantry_norm & ings)
    return overlap / max(1, len(ings))


def _build_pool_with_scores(
    rec: RecommenderService,
    pantry: list[str],
    prefs: list[str],
    allergies: list[str],
) -> tuple[list[Recipe], dict[str, float]]:
    """Rank the entire corpus by relevance to the user; drop allergens."""
    similarity: dict[str, float] = {}
    if pantry or prefs:
        ranked = rec.recommend(
            ingredients=pantry or ["water"],
            dietary_preferences=prefs,
            top_k=rec.recipe_count,
            allergies=allergies,
            strategy="hybrid",
        )
        for hit in ranked:
            similarity[hit.recipe_id] = float(hit.score)

    pool: list[Recipe] = []
    seen: set[str] = set()
    for r in rec.recipes:
        if _violates_allergy(r, allergies):
            continue
        # Hard diets exclude from the pool too, not just ranking.
        if violates_dietary([r.title, *r.ingredients], prefs):
            continue
        if r.recipe_id in seen:
            continue
        pool.append(r)
        seen.add(r.recipe_id)
        similarity.setdefault(r.recipe_id, 0.0)
    return pool, similarity


def _normalise_dict(values: dict[str, float], *, invert: bool = False) -> dict[str, float]:
    """Min-max normalise into [0,1]. If ``invert``, smaller raw values get higher score."""
    if not values:
        return {}
    vs = list(values.values())
    lo, hi = min(vs), max(vs)
    if hi - lo < 1e-9:
        return {k: 0.5 for k in values}
    out: dict[str, float] = {}
    for k, v in values.items():
        n = (v - lo) / (hi - lo)
        out[k] = 1.0 - n if invert else n
    return out


def generate_heuristic(
    rec: RecommenderService,
    pantry: list[str],
    prefs: list[str],
    allergies: list[str],
    *,
    objective: PlannerObjective = "balanced",
    weights_override: Mapping[str, float] | None = None,
    max_repeats: int = 2,
    include_snacks: bool = False,
    include_drinks: bool = False,
    duration_days: int = 7,
    start_date: str | None = None,
) -> MealPlanResponse:
    """Build a 1-7 day × 3-meal plan via multi-objective utility maximisation."""
    pool, similarity = _build_pool_with_scores(rec, pantry, prefs, allergies)
    if not pool:
        weights = resolve_weights(objective, weights_override)
        return MealPlanResponse(
            strategy="heuristic",
            objective=objective,
            weights=weights,
            days=[],
            sustainability=SustainabilitySummary(co2_kg=0.0, cost_usd=0.0, eco_score=0.0, meals=0),
        )

    weights = resolve_weights(objective, weights_override)
    pantry_norm = {normalize(p) for p in pantry}

    # Precompute sustainability + pantry signals for every candidate.
    footprints: dict[str, RecipeFootprint] = {
        r.recipe_id: compute_recipe_footprint(r) for r in pool
    }
    cost_raw = {rid: f.cost_usd for rid, f in footprints.items()}
    co2_raw = {rid: f.co2_kg for rid, f in footprints.items()}
    pantry_raw = {r.recipe_id: _pantry_utilisation(r, pantry_norm) for r in pool}

    # Lower is better for CO2 and cost, so invert before adding.
    eco_norm = _normalise_dict(co2_raw, invert=True)
    cost_norm = _normalise_dict(cost_raw, invert=True)
    sim_norm = _normalise_dict(similarity)
    pantry_norm_score = _normalise_dict(pantry_raw)

    used: Counter[str] = Counter()
    chosen_footprints: list[RecipeFootprint] = []

    def utility(r: Recipe) -> float:
        variety = 1.0 - min(used[r.recipe_id], max_repeats) / max(1, max_repeats)
        return (
            weights["similarity"] * sim_norm.get(r.recipe_id, 0.0)
            + weights["eco"] * eco_norm.get(r.recipe_id, 0.0)
            + weights["cost"] * cost_norm.get(r.recipe_id, 0.0)
            + weights["pantry"] * pantry_norm_score.get(r.recipe_id, 0.0)
            + weights["variety"] * variety
        )

    def eligible(r: Recipe, kind: str) -> bool:
        if kind == "drink":
            return _is_drink(r)
        if kind == "snack":
            # Light only: snack/dessert tagged, never a full meal.
            return not _is_drink(r) and not _is_heavy(r) and (
                _is_snack(r) or "dessert" in _tags(r)
            )
        return not _is_drink(r) and not _is_snack(r)

    def pick(slot: str, kind: str = "meal") -> Recipe | None:
        candidates: list[Recipe] = []
        for require_tag in (True, False):
            for r in pool:
                if used[r.recipe_id] >= max_repeats:
                    continue
                if not eligible(r, kind):
                    continue
                if require_tag and kind == "meal" and not _has_tag(r, slot):
                    continue
                candidates.append(r)
            if candidates:
                break
        if not candidates:
            return None
        candidates.sort(key=lambda x: (-utility(x), used[x.recipe_id], x.recipe_id))
        choice = candidates[0]
        used[choice.recipe_id] += 1
        return choice

    days: list[MealPlanDay] = []
    for day, day_date in _day_sequence(duration_days, start_date):
        slots: list[MealPlanSlot] = []
        day_co2 = 0.0
        day_cost = 0.0
        for slot in SLOTS:
            r = pick(slot)
            if r is None:
                continue
            fp = footprints[r.recipe_id]
            chosen_footprints.append(fp)
            day_co2 += fp.co2_kg
            day_cost += fp.cost_usd
            slots.append(
                MealPlanSlot(
                    slot=slot,
                    recipe_id=r.recipe_id,
                    title=r.title,
                    tags=list(r.tags),
                    co2_kg=round(fp.co2_kg, 3),
                    cost_usd=round(fp.cost_usd, 2),
                    eco_score=round(fp.eco_score, 3),
                )
            )
        extras: list[tuple[str, str]] = []
        if include_drinks:
            extras.append(("dinner", "drink"))
        if include_snacks:
            extras.append(("snacks", "snack"))
        for slot, kind in extras:
            r = pick(slot, kind)
            if r is None:
                continue
            fp = footprints[r.recipe_id]
            chosen_footprints.append(fp)
            day_co2 += fp.co2_kg
            day_cost += fp.cost_usd
            slots.append(
                MealPlanSlot(
                    slot=slot,
                    recipe_id=r.recipe_id,
                    title=r.title,
                    tags=list(r.tags),
                    co2_kg=round(fp.co2_kg, 3),
                    cost_usd=round(fp.cost_usd, 2),
                    eco_score=round(fp.eco_score, 3),
                )
            )
        days.append(
            MealPlanDay(
                day=day,
                date=day_date,
                meals=slots,
                co2_kg=round(day_co2, 3),
                cost_usd=round(day_cost, 2),
            )
        )
    summary_dict = summarize_week(chosen_footprints)
    summary = SustainabilitySummary(
        co2_kg=summary_dict["co2_kg"],
        cost_usd=summary_dict["cost_usd"],
        eco_score=summary_dict["eco_score"],
        meals=int(summary_dict["meals"]),
    )
    return MealPlanResponse(
        strategy="heuristic",
        objective=objective,
        weights=weights,
        days=days,
        sustainability=summary,
    )


# ---------------------------------------------------------------------------
# Gemini LLM strategy
# ---------------------------------------------------------------------------


def generate_with_llm(
    rec: RecommenderService,
    pantry: list[str],
    prefs: list[str],
    allergies: list[str],
    *,
    objective: PlannerObjective = "balanced",
    weights_override: Mapping[str, float] | None = None,
    include_snacks: bool = False,
    include_drinks: bool = False,
    duration_days: int = 7,
    start_date: str | None = None,
) -> MealPlanResponse | None:
    """Generate a weekly plan via Gemini.

    Returns ``None`` when the API key is missing, the SDK is not installed,
    the call fails, or the response is too sparse — callers should then fall
    back to the heuristic strategy. Sustainability metrics are computed
    post-hoc from the model's recipe choices.
    """
    if not gemini.is_available():
        return None

    weights = resolve_weights(objective, weights_override)

    catalogue = [
        {"recipe_id": r.recipe_id, "title": r.title, "tags": list(r.tags)}
        for r in rec.recipes
        if not _violates_allergy(r, allergies)
        and not violates_dietary([r.title, *r.ingredients], prefs)
    ]

    sequence = _day_sequence(duration_days, start_date)
    day_list = ", ".join(name for name, _ in sequence)
    system = (
        "You are MealMate's meal-planning assistant. Build a balanced "
        f"{len(sequence)}-day meal plan for these days in order: {day_list}. "
        "Breakfast, lunch and dinner each day. "
        + (
            "Also add one light snack per day in the snacks slot; never a full meal. "
            if include_snacks
            else "Do not add snacks. "
        )
        + (
            "Also add one drink recipe per day, placed in the dinner slot. "
            if include_drinks
            else "Do not add drink recipes. "
        )
        + "Choose ONLY recipe_id values from the provided catalogue. Every recipe_id MUST "
        "appear verbatim in catalogue; do NOT invent recipe_ids or dishes. "
        + f"STRICTLY EXCLUDE any recipe containing allergens ({', '.join(allergies) or 'none'}) "
        + f"or violating dietary preferences ({', '.join(prefs) or 'none'}). "
        + "Vary cuisines across the week and avoid repeating any recipe more than "
        "twice. The user's objective preset is '" + str(objective) + "': prefer "
        "low-emission recipes when 'eco', cheap recipes when 'budget', and "
        "recipes that use the user's pantry items when 'pantry'. "
        "Respond with strict JSON only (no markdown fences, no prose): "
        '{"days": [{"day": "monday", "meals": [{"slot": "breakfast", "recipe_id": "<id>"}, ...]}, ...]}'
    )
    user_payload = {
        "pantry": pantry,
        "dietary_preferences": prefs,
        "allergies": allergies,
        "objective": objective,
        "weights": weights,
        "catalogue": catalogue,
    }
    user = json.dumps(user_payload)

    by_id = {r.recipe_id: r for r in rec.recipes}
    catalogue_ids = {c["recipe_id"] for c in catalogue}

    data: Any = None
    correction = ""
    for _attempt in range(2):
        prompt_user = user if not correction else f"{user}\n\nCORRECTION REQUIRED: {correction}"
        try:
            text = gemini.generate_text(
                system=system, user=prompt_user, temperature=0.4, json_mode=True
            )
        except (gemini.GeminiQuotaError, gemini.GeminiModelError):
            # Quota/model failure: fall back to the heuristic plan instead
            # of surfacing a 500 — the plan feature stays available.
            return None
        if not text:
            correction = "Empty response. Return valid JSON matching the required schema."
            continue
        parsed: Any = gemini.parse_json(text)
        if not isinstance(parsed, dict) or not isinstance(parsed.get("days"), list):
            correction = (
                "Response was not valid JSON with a 'days' array. "
                "Return strict JSON only: {\"days\": [{\"day\": ..., \"meals\": [{\"slot\": ..., \"recipe_id\": ...}]}]}."
            )
            continue

        # Validate returned recipe_ids against catalogue, allergies, and dietary prefs.
        bad_ids: list[str] = []
        for d in parsed.get("days", []) or []:
            for m in (d.get("meals", []) or []) if isinstance(d, dict) else []:
                rid = str(m.get("recipe_id", ""))
                recipe = by_id.get(rid)
                if (
                    rid not in catalogue_ids
                    or not recipe
                    or _violates_allergy(recipe, allergies)
                    or violates_dietary([recipe.title, *recipe.ingredients], prefs)
                ):
                    bad_ids.append(rid or "<empty>")
        if bad_ids and _attempt == 0:
            correction = (
                f"These recipe_ids are invalid or violate allergies/dietary preferences: {bad_ids[:8]}. "
                "Use ONLY recipe_ids from the provided catalogue."
            )
            continue
        data = parsed
        break

    if not isinstance(data, dict):
        return None
    days: list[MealPlanDay] = []
    returned = data.get("days", []) or []
    chosen_footprints: list[RecipeFootprint] = []
    for idx, d in enumerate(returned[: len(sequence)]):
        slots: list[MealPlanSlot] = []
        day_co2 = 0.0
        day_cost = 0.0
        per_slot: Counter[str] = Counter()
        for m in d.get("meals", []) or []:
            rid = str(m.get("recipe_id", ""))
            recipe = by_id.get(rid)
            raw_slot = str(m.get("slot", "")).lower()
            slot = {"snack": "snacks", "drink": "dinner", "drinks": "dinner"}.get(
                raw_slot, raw_slot
            )
            if (
                not recipe
                or slot not in ALL_SLOTS
                or per_slot[slot] >= MAX_PER_SLOT
                or _violates_allergy(recipe, allergies)
                or violates_dietary([recipe.title, *recipe.ingredients], prefs)
                or (_is_drink(recipe) and not include_drinks)
                or (_is_snack(recipe) and not include_snacks)
                or (slot == "snacks" and (_is_heavy(recipe) or _is_drink(recipe)))
            ):
                continue
            if _is_drink(recipe):
                slot = "dinner"
            elif _is_snack(recipe):
                slot = "snacks"
            per_slot[slot] += 1
            fp = compute_recipe_footprint(recipe)
            chosen_footprints.append(fp)
            day_co2 += fp.co2_kg
            day_cost += fp.cost_usd
            slots.append(
                MealPlanSlot(
                    slot=slot,
                    recipe_id=recipe.recipe_id,
                    title=recipe.title,
                    tags=list(recipe.tags),
                    co2_kg=round(fp.co2_kg, 3),
                    cost_usd=round(fp.cost_usd, 2),
                    eco_score=round(fp.eco_score, 3),
                )
            )
        if slots:
            days.append(
                MealPlanDay(
                    day=sequence[idx][0],
                    date=sequence[idx][1],
                    meals=slots,
                    co2_kg=round(day_co2, 3),
                    cost_usd=round(day_cost, 2),
                )
            )

    if len(days) < min(5, len(sequence)):
        return None
    summary_dict = summarize_week(chosen_footprints)
    return MealPlanResponse(
        strategy="llm",
        objective=objective,
        weights=weights,
        days=days,
        sustainability=SustainabilitySummary(
            co2_kg=summary_dict["co2_kg"],
            cost_usd=summary_dict["cost_usd"],
            eco_score=summary_dict["eco_score"],
            meals=int(summary_dict["meals"]),
        ),
    )


def generate_plan(
    rec: RecommenderService,
    pantry: list[str],
    prefs: list[str],
    allergies: list[str],
    use_llm: bool = False,
    *,
    objective: PlannerObjective = "balanced",
    weights_override: Mapping[str, float] | None = None,
    include_snacks: bool = False,
    include_drinks: bool = False,
    duration_days: int = 7,
    start_date: str | None = None,
) -> MealPlanResponse:
    """Public entry point used by the FastAPI route."""
    if use_llm:
        plan = generate_with_llm(
            rec, pantry, prefs, allergies,
            objective=objective,
            weights_override=weights_override,
            include_snacks=include_snacks,
            include_drinks=include_drinks,
            duration_days=duration_days,
            start_date=start_date,
        )
        if plan is not None:
            return plan
    return generate_heuristic(
        rec, pantry, prefs, allergies,
        objective=objective,
        weights_override=weights_override,
        include_snacks=include_snacks,
        include_drinks=include_drinks,
        duration_days=duration_days,
        start_date=start_date,
    )

"""Content-based recipe recommender — TF-IDF, LSA, collaborative and hybrid.

Strategy
--------
1. Build a corpus document per recipe by joining title, ingredients, tags and cuisine.
2. Fit a TF-IDF vectorizer (1-2 grams) over the corpus once at startup.
3. Fit a Truncated-SVD LSA embedding on top of the TF-IDF matrix.
4. Fit an item-item collaborative similarity table from each recipe's tag/cuisine
   profile (and any recorded user-recipe interactions).
5. At inference, build a query document from the user's pantry/preferences and rank
   recipes by one of four strategies:

      - ``tfidf``  — lexical cosine over the raw TF-IDF matrix (baseline).
      - ``lsa``    — semantic cosine in the dense LSA space.
      - ``collab`` — item-item collaborative similarity to the user's liked recipes.
      - ``hybrid`` — explainable weighted sum of the three signals.

   Allergy filtering is always a hard constraint; hard diets (vegan,
   vegetarian, pescatarian, gluten-free, dairy-free) are hard too,
   other dietary preferences are a soft boost (see app.dietary).

This is fully deterministic given the same inputs, CPU-only, trains in milliseconds,
and ships with a bundled JSON dataset so the service runs out of the box without MongoDB.
"""

from __future__ import annotations

import json
import re
import threading
from pathlib import Path

import numpy as np
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.metrics.pairwise import cosine_similarity

from ._text import (
    Recipe,
    allergen_term_matches,
    doc_text,
    expand_search_query,
    ingredient_names_match,
    normalize,
    normalize_list,
    query_text,
    stemmed_tokens,
)
from .collab import CollabFilter
from .dietary import (
    has_required_ingredients,
    parse_search_intent_detailed,
    required_ingredient_groups,
    violates_dietary,
    within_max_total_minutes,
)
from .embeddings import LsaEmbedder
from .knowledge_graph import get_knowledge_graph
from .metrics import record_recommender_call
from .rwlock import ReadWriteLock
from .schemas import RecommendedRecipe, SignalContribution, Strategy

# Backwards-compatibility re-exports — older modules import these names from
# ``recommender`` and the rename happened in the same release.
_normalize = normalize
_normalize_list = normalize_list
_doc_text = doc_text
_query_text = query_text


# ---------------------------------------------------------------------------
# Hybrid blending weights. Tunable from env / paper appendix.
# Each weight is the contribution of one signal to the final hybrid score.
# (Calibrated on the bundled 64-recipe corpus to keep the three signals on
#  comparable [0,1] ranges; see eval/run_eval.py.)
# ---------------------------------------------------------------------------
HYBRID_WEIGHTS: dict[str, float] = {
    "tfidf": 0.45,
    "lsa": 0.40,
    "collab": 0.15,
}

# Semantic search blends the two text signals, exact-word TF-IDF ahead of
# meaning-level LSA. Unlike recommend()
# it uses the *raw* cosines (LSA clipped at 0), not per-query min-max
# normalisation: min-max would stretch even an unrelated query's best
# match to 1.0, so no absolute threshold could tell "no good match"
# apart from "good match". Raw cosines keep scores comparable across
# queries, which is what SEARCH_MIN_SCORE relies on.
SEARCH_WEIGHTS: dict[str, float] = {
    "tfidf": 0.65,
    "lsa": 0.35,
}
# Exact query terms in a recipe's title / tags / cuisine are strong intent
# signals that bag-of-words cosine dilutes (a "bean stew" query should not
# rank a noodle dish above every bean stew because their ingredient lists
# share onion/garlic). Each distinct stemmed query term found there adds a
# small fixed boost. Calibrated 2026-12-24 on the expanded 134-recipe eval
# corpus (eval/run_ai_eval.py): search P@5 0.3569 -> 0.3846, hit@5
# 0.9077 -> 0.9692, with gains on both odd/even case halves and on the
# original-50 and new-15 query subsets; neighbouring weights/boosts form a
# plateau (P@5 0.375-0.385), so these round values are not a sharp peak.
SEARCH_TITLE_TERM_BOOST: float = 0.05
SEARCH_TAG_TERM_BOOST: float = 0.02
SEARCH_CUISINE_TERM_BOOST: float = 0.02
# Below this blended score a recipe is not a believable match for the
# query, so search returns fewer (or no) results instead of padding the
# list with unrelated recipes. Calibrated on the bundled corpus: real
# matches score ~0.12+, while the unrelated tail sits at ~0.05-0.07
# (the LSA signal has a small positive floor for any in-vocabulary
# query) and a query with no vocabulary overlap scores exactly 0.
SEARCH_MIN_SCORE: float = 0.07

# Production search ranking (search(), the POST /search path) is
# reciprocal-rank fusion (RRF) of the keyword ranking and the
# semantic ranking (search_semantic()), k=60 -- the exact fusion
# eval/baseline_compare.py measured as the best of the four rankers
# on the 75 labelled queries / 134-recipe corpus (hybrid P@5
# [share of top-5 labelled relevant] 0.4000 vs semantic 0.3787 vs
# keyword 0.3600; MRR [mean reciprocal rank of first relevant]
# 0.9036 vs 0.8446). Until Dec 27, 2026 that hybrid existed only in
# the eval script and production served the semantic ranking alone;
# search() now deploys it. Each arm contributes its top-`top_k`
# list (the eval used top-10 lists for a top-10 result), and both
# arms run over the same hard-filtered set (allergies, hard diets,
# named ingredients, time cap), so fusion can never surface a
# recipe a hard filter excluded. The eval's keyword arm was an
# unfiltered stand-in; for queries with no hard constraints the two
# keyword lists are identical.
SEARCH_RRF_K: int = 60

# Similar-recipe (strategy="tfidf", the product default) structured
# boosts on top of the TF-IDF cosine. doc_text double-weights
# ingredients and mentions title/tags/cuisine once, so curated
# dish-type signals are diluted by shared staples (onion/garlic/oil).
# Adding tag-set Jaccard, title-token Jaccard and a same-cuisine
# boost re-weights those curated fields without changing the index.
# First selected Dec 27, 2026 on the 32 dev similar cases only
# (eval/freeze_heldout.py split; neighbouring weights form a
# plateau, both dev halves gain): tag 0.10 / cuisine 0.05 took dev
# P@5 [share of top-5 labeled relevant] 0.3750 -> 0.4437, hit@5
# 0.8438 -> 0.9688. Held-out 10 cases, reported once after
# choosing: P@5 0.4400 -> 0.4000 and hit@5 1.0 -> 0.9 (down), MRR
# 0.6567 -> 0.7417 and recall@10 0.6525 -> 0.6975 (up) -- a
# small-sample wash on precision, not a proven held-out gain.
# Re-tuned Dec 27, 2026, again on dev only (grid over tag/cuisine/
# ingredient/title weights; ingredient Jaccard did not help, title
# tokens did): tag 0.15 / cuisine 0.05 / title 0.20 is the plateau
# centre, not the grid peak (tag 0.20 scored dev P@5 0.4688 but
# tag 0.25 fell to 0.4375). Dev: P@5 0.4437 -> 0.4625, hit@5
# 0.9688 -> 1.0000, MRR [mean reciprocal rank of first relevant,
# top 10] 0.8240 -> 0.8172, recall@10 0.6501 -> 0.6725; both dev
# halves gain on P@5 (0.4500 -> 0.4625 and 0.4375 -> 0.4625).
# Held-out for this change is reported once in
# ai-service/eval/README.md after choosing; it was not iterated
# against.
SIMILAR_TAG_JACCARD_WEIGHT: float = 0.15
SIMILAR_CUISINE_MATCH_BOOST: float = 0.05
SIMILAR_TITLE_JACCARD_WEIGHT: float = 0.20


# Plant-based milks are NOT dairy milk: a saved "dairy" (or "milk")
# allergy must not block a recipe whose only "milk" is a plant milk
# ("coconut milk", "almond milk", ...). The "milk" term still matches
# real milk, and a saved "soy" allergy still catches "soy milk"
# because the "soy" term itself matches. Keep this list and rule
# identical in planner.py, recommender.py, recipe_gen.py, rag.py,
# server/src/utils/allergens.ts and client/src/lib/allergens.ts.
# Do not change the 12-group allergen hierarchy.
PLANT_MILK_QUALIFIERS: tuple[str, ...] = (
    "almond",
    "cashew",
    "coconut",
    "flax",
    "hazelnut",
    "hemp",
    "macadamia",
    "oat",
    "pea",
    "pecan",
    "pistachio",
    "rice",
    "soy",
    "sunflower",
    "walnut",
)
_PLANT_MILK_RE = re.compile(r"\b(?:" + "|".join(PLANT_MILK_QUALIFIERS) + r")[-\s]+milks?\b")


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


def _safe_min_max(arr: np.ndarray) -> np.ndarray:
    """Per-query min-max normalisation so signals fall on a comparable [0,1] scale."""
    if arr.size == 0:
        return arr
    lo = float(arr.min())
    hi = float(arr.max())
    if hi - lo < 1e-9:
        return np.zeros_like(arr)
    return (arr - lo) / (hi - lo)


def _passes_search_filters(
    recipe: Recipe,
    *,
    norm_allergies: set[str],
    dietary_preferences: list[str],
    required_groups: list[tuple[str, ...]],
    max_total_minutes: int | None,
    time_exclusive: bool,
    allowed_recipe_ids: set[str] | None,
) -> bool:
    """Hard filters shared by both search arms (semantic + keyword),
    applied before any ranking: caller-allowed ids, allergies, hard
    diets, ingredients named in the query, and the query's time cap
    (exclusive for "under N minutes")."""
    if allowed_recipe_ids is not None and recipe.recipe_id not in allowed_recipe_ids:
        return False
    if norm_allergies and any(
        _term_matches_ingredient(allerg, _normalize(ing))
        for allerg in norm_allergies
        for ing in recipe.ingredients
    ):
        return False
    if violates_dietary([recipe.title, *recipe.ingredients], dietary_preferences):
        return False
    if not has_required_ingredients(
        [recipe.title, *recipe.ingredients, *recipe.tags], required_groups
    ):
        return False
    return within_max_total_minutes(
        recipe.prep_time, recipe.cook_time, recipe.tags, max_total_minutes, time_exclusive
    )


class RecommenderService:
    """Trains and serves a multi-strategy recipe recommender."""

    def __init__(self, data_path: Path | None = None) -> None:
        self._data_path = (
            data_path or Path(__file__).resolve().parent.parent / "data" / "recipes.json"
        )
        self._loaded = False
        self._recipes: list[Recipe] = []
        self._vectorizer: TfidfVectorizer | None = None
        self._matrix = None
        self._lsa = LsaEmbedder()
        self._collab = CollabFilter()
        self._tfidf_cache: dict[str, np.ndarray] = {}
        self._lsa_cache: dict[str, np.ndarray] = {}
        # Index mutations (fit/upsert/sync) vs concurrent reads
        # (recommend/similar) run in FastAPI's threadpool and must not
        # tear index state. Cache dicts get their own lock because
        # readers mutate them.
        self._lock = ReadWriteLock()
        self._cache_lock = threading.Lock()

    # ----- lifecycle -----

    def load(self) -> None:
        with self._lock.write():
            recipes = self._read_dataset(self._data_path)
            self.fit(recipes)

    def fit(self, recipes: list[Recipe]) -> None:
        with self._lock.write():
            if not recipes:
                raise ValueError("Cannot train recommender on empty recipe set")
            self._recipes = recipes
            self._tfidf_cache.clear()
            self._lsa_cache.clear()
            docs = [doc_text(r) for r in recipes]
            self._vectorizer = TfidfVectorizer(
                ngram_range=(1, 2),
                min_df=1,
                sublinear_tf=True,
                stop_words="english",
            )
            self._matrix = self._vectorizer.fit_transform(docs)
            # Side-by-side dense embeddings (LSA) and collab tag-profile model.
            self._lsa.fit(docs)
            self._collab.fit(recipes)
            self._loaded = True

    def sync_db_recipes(self, db_recipes: list[Recipe]) -> int:
        """Replace the corpus with the actual database recipes from MongoDB and re-fit indexes.

        An empty set clears the corpus: deleting the last recipe must
        stop it being recommended, not leave the old corpus in place.
        """
        with self._lock.write():
            if (
                db_recipes
                and len(db_recipes) == len(self._recipes)
                and {r.recipe_id: r for r in db_recipes} == {r.recipe_id: r for r in self._recipes}
            ):
                # Identical set: indexes already describe it. Re-fitting
                # TF-IDF/LSA/collab on every request was the dominant
                # live search/recommend latency (see docs/LATENCY.md).
                return len(db_recipes)
            if not db_recipes:
                self._recipes = []
                self._vectorizer = None
                self._matrix = None
                self._lsa = LsaEmbedder()
                self._collab = CollabFilter()
                self._tfidf_cache.clear()
                self._lsa_cache.clear()
                self._loaded = False
                return 0
            self.fit(db_recipes)
            return len(db_recipes)

    def upsert_recipes(self, new_recipes: list[Recipe]) -> int:
        """Merge additional recipes into the corpus and re-fit indexes."""
        with self._lock.write():
            if not new_recipes:
                return 0
            recipe_map = {r.recipe_id: r for r in self._recipes}
            if self._loaded and all(recipe_map.get(r.recipe_id) == r for r in new_recipes):
                # Every incoming recipe is already indexed verbatim (the
                # server sends the full visible library on each search /
                # recommend call): no re-fit needed. Any new or edited
                # recipe falls through to the merge + re-fit below.
                return 0
            added = 0
            for r in new_recipes:
                if r.recipe_id not in recipe_map:
                    added += 1
                recipe_map[r.recipe_id] = r
            # Re-fit on updates too, not only additions: an edited recipe's
            # old ingredients/tags must not stay in the index.
            if new_recipes:
                self.fit(list(recipe_map.values()))
            return added

    @property
    def is_loaded(self) -> bool:
        with self._lock.read():
            return self._loaded

    @property
    def recipe_count(self) -> int:
        with self._lock.read():
            return len(self._recipes)

    @property
    def recipes(self) -> list[Recipe]:
        """Read-only view of the loaded recipe corpus (used by the planner)."""
        with self._lock.read():
            return list(self._recipes)

    @property
    def collab(self) -> CollabFilter:
        return self._collab

    def get_recipe(self, recipe_id: str) -> Recipe | None:
        with self._lock.read():
            norm = _normalize(recipe_id)
            for r in self._recipes:
                if _normalize(r.recipe_id) == norm:
                    return r
            return None

    # ----- inference -----

    def _signal_tfidf(self, query: str) -> np.ndarray:
        assert self._vectorizer is not None and self._matrix is not None
        if not query.strip():
            return np.zeros(len(self._recipes))
        with self._cache_lock:
            if query in self._tfidf_cache:
                return self._tfidf_cache[query]
        query_vec = self._vectorizer.transform([query])
        sims = cosine_similarity(query_vec, self._matrix)[0]
        with self._cache_lock:
            if len(self._tfidf_cache) >= 500:
                self._tfidf_cache.clear()
            self._tfidf_cache[query] = sims
        return sims

    def _signal_lsa(self, query: str) -> np.ndarray:
        if not query.strip() or not self._lsa.is_fitted:
            return np.zeros(len(self._recipes))
        with self._cache_lock:
            if query in self._lsa_cache:
                return self._lsa_cache[query]
        sims = self._lsa.similarity(query)
        with self._cache_lock:
            if len(self._lsa_cache) >= 500:
                self._lsa_cache.clear()
            self._lsa_cache[query] = sims
        return sims

    def _signal_collab(self, liked: list[str]) -> np.ndarray:
        if not liked or not self._collab.is_fitted:
            return np.zeros(len(self._recipes))
        return self._collab.score_query(liked)

    def recommend(
        self,
        ingredients: list[str],
        dietary_preferences: list[str],
        top_k: int,
        allergies: list[str] | None = None,
        strategy: Strategy = "hybrid",
        liked_recipe_ids: list[str] | None = None,
        allowed_recipe_ids: set[str] | None = None,
        excluded_recipe_ids: set[str] | None = None,
    ) -> list[RecommendedRecipe]:
        with self._lock.read():
            if not self._loaded or self._vectorizer is None or self._matrix is None:
                raise RuntimeError("Recommender is not loaded. Call load() first.")

            query = _query_text(ingredients, dietary_preferences)
            record_recommender_call(strategy)

            # Compute the three raw signals up-front; even when only one strategy
            # is requested we report the others for explainability.
            tfidf_raw = self._signal_tfidf(query)
            lsa_raw = self._signal_lsa(query)
            collab_raw = self._signal_collab(liked_recipe_ids or [])

            # Per-query normalisation so signals are comparable. This is critical
            # for the hybrid weighted sum to be meaningful.
            tfidf_n = _safe_min_max(tfidf_raw)
            lsa_n = _safe_min_max(lsa_raw)
            collab_n = _safe_min_max(collab_raw)

            if strategy == "tfidf":
                base = tfidf_n
            elif strategy == "lsa":
                base = lsa_n
            elif strategy == "collab":
                base = collab_n
            else:  # hybrid
                w = HYBRID_WEIGHTS
                base = w["tfidf"] * tfidf_n + w["lsa"] * lsa_n + w["collab"] * collab_n

            if not query.strip() and strategy != "collab":
                return []
            if strategy == "collab" and not (liked_recipe_ids or []):
                return []

            norm_pantry = set(_normalize_list(ingredients))
            norm_prefs = set(_normalize_list(dietary_preferences))
            # Expand group terms (e.g. "dairy") to their concrete members
            # (milk, butter, cheese, ...) so a saved group allergy filters
            # recipes containing a member ingredient; the original term is
            # kept too, so a saved "milk" still catches milk.
            norm_allergies = set(
                _normalize_list(get_knowledge_graph().expand_allergens(allergies or []))
            )

            scored: list[tuple[float, Recipe, list[str], list[str], int, list[str]]] = []
            for idx, base_score in enumerate(base):
                recipe = self._recipes[idx]
                if allowed_recipe_ids is not None and recipe.recipe_id not in allowed_recipe_ids:
                    continue
                if excluded_recipe_ids is not None and recipe.recipe_id in excluded_recipe_ids:
                    continue

                ing_set = {_normalize(i) for i in recipe.ingredients}
                tag_set = {_normalize(t) for t in recipe.tags}

                # Hard filter: drop any recipe containing an allergen (whole-word).
                # A bare "milk" term never matches a plant milk (see
                # _term_matches_ingredient); a saved "soy" allergy still
                # catches "soy milk" via the "soy" term itself.
                if norm_allergies and any(
                    _term_matches_ingredient(allerg, ing)
                    for allerg in norm_allergies
                    for ing in ing_set
                ):
                    continue
                # Hard diets exclude, exactly like allergies; only the
                # remaining preferences act as the soft boost below.
                if violates_dietary([recipe.title, *recipe.ingredients], dietary_preferences):
                    continue

                # Pantry availability uses the same canonical
                # whole-word matching as everywhere else (scallion ==
                # green onion; tofu is not fish; egg is not eggplant),
                # not exact-string intersection.
                matched_pantry = sorted(
                    ing
                    for ing in ing_set
                    if any(ingredient_names_match(pantry_item, ing) for pantry_item in ingredients)
                )
                matched_prefs = sorted(norm_prefs & tag_set)

                boost = 0.05 * len(matched_prefs)
                if norm_prefs and not matched_prefs:
                    boost -= 0.05

                score = float(base_score) + boost
                if score <= 0:
                    continue
                missing = sorted(ing_set - set(matched_pantry))
                scored.append((score, recipe, matched_pantry, matched_prefs, idx, missing))

            scored.sort(key=lambda t: (-t[0], t[1].recipe_id))
            top = scored[:top_k]

            results: list[RecommendedRecipe] = []
            for score, recipe, matched_pantry, matched_prefs, idx, missing in top:
                signals = self._build_signals(strategy, idx, tfidf_n, lsa_n, collab_n)
                total_ings = len(matched_pantry) + len(missing)
                availability = (
                    len(matched_pantry) / total_ings if total_ings and ingredients else None
                )
                reason_parts: list[str] = []
                if matched_pantry:
                    shown = ", ".join(matched_pantry[:3])
                    more = "…" if len(matched_pantry) > 3 else ""
                    reason_parts.append(
                        f"Uses {len(matched_pantry)} of {total_ings} ingredients "
                        f"from your pantry ({shown}{more})"
                    )
                    if missing:
                        need = ", ".join(missing[:3])
                        need_more = f" +{len(missing) - 3} more" if len(missing) > 3 else ""
                        reason_parts.append(f"still need {need}{need_more}")
                elif ingredients:
                    reason_parts.append("none of its ingredients are in your pantry yet")
                if matched_prefs:
                    reason_parts.append(f"matches {', '.join(matched_prefs)}")
                if strategy == "collab":
                    reason_parts.append("liked by people with similar taste")
                elif not matched_pantry and not matched_prefs:
                    reason_parts.append("similar to recipes you may like")
                reason = "; ".join(reason_parts) if reason_parts else "Similar to your preferences"

                results.append(
                    RecommendedRecipe(
                        recipe_id=recipe.recipe_id,
                        title=recipe.title,
                        score=round(score, 4),
                        relevance_score=round(min(max(score, 0.0), 1.0), 4),
                        availability_score=(
                            round(availability, 4) if availability is not None else None
                        ),
                        matched_ingredients=matched_pantry,
                        missing_ingredients=missing,
                        reason=reason,
                        signals=signals,
                    )
                )
            return results

    def search_semantic(
        self,
        query: str,
        top_k: int = 10,
        allergies: list[str] | None = None,
        allowed_recipe_ids: set[str] | None = None,
        dietary_preferences: list[str] | None = None,
    ) -> list[RecommendedRecipe]:
        """Free-text semantic search over the recipe corpus.

        This is the semantic arm of production search; ``search()``
        fuses it with the keyword ranking by reciprocal-rank fusion
        and is what POST /search serves. Kept public so
        eval/baseline_compare.py can still measure the semantic arm
        on its own against keyword / TF-IDF / hybrid.

        The query is scored against every recipe document (title,
        ingredients, tags, cuisine) with a TF-IDF-leaning blend of the raw
        TF-IDF cosine (exact-word match) and the raw LSA cosine clipped
        at 0 (meaning-level match, so related wording can surface a
        recipe even without shared words), plus a small fixed boost per
        query term matched exactly in the title, tags or cuisine
        (SEARCH_*_TERM_BOOST). See SEARCH_WEIGHTS for why
        raw cosines are used here instead of recommend()'s min-max
        normalisation.

        Allergies are a hard filter, exactly as in recommend(): group
        terms are expanded (e.g. "dairy" -> milk, butter, cheese, ...)
        and a bare "milk" never matches a plant milk. Results scoring
        at or below SEARCH_MIN_SCORE are dropped, so an unrelated query
        returns few or no recipes rather than the least-bad matches.
        An empty (or punctuation-only) query returns [].
        """
        cleaned = _normalize(query)
        if not cleaned or top_k <= 0:
            return []
        # Constraints named in the query are hard filters before
        # ranking: "quick meatless dinner" excludes beef/chicken/fish
        # and anything over 30 minutes total.
        intent_prefs, max_total_minutes, time_exclusive = parse_search_intent_detailed(query)
        dietary_preferences = [*(dietary_preferences or []), *intent_prefs]
        # An ingredient named in the query ("chicken dinner in under
        # 20 minutes") is mandatory: a quick salmon/tofu dinner is not
        # a match. Returning nothing here lets the client offer
        # chicken alternatives with the time limit relaxed/labelled,
        # instead of ranking non-chicken ahead of chicken.
        required_groups = required_ingredient_groups(query)
        with self._lock.read():
            if not self._loaded or self._vectorizer is None or self._matrix is None:
                raise RuntimeError("Recommender is not loaded. Call load() first.")

            record_recommender_call("search")
            # Stem + synonym expansion ("pastas" -> pasta/noodle,
            # "warm comforting" -> soup/stew/comfort): exact terms are
            # repeated so they dominate the related terms.
            expanded = expand_search_query(cleaned)
            tfidf_raw = self._signal_tfidf(expanded)
            lsa_raw = np.clip(self._signal_lsa(expanded), 0.0, None)
            blended = SEARCH_WEIGHTS["tfidf"] * tfidf_raw + SEARCH_WEIGHTS["lsa"] * lsa_raw

            norm_allergies = set(
                _normalize_list(get_knowledge_graph().expand_allergens(allergies or []))
            )
            query_terms = set(stemmed_tokens(cleaned))

            scored: list[tuple[float, Recipe, list[str], int]] = []
            for idx, base_score in enumerate(blended):
                recipe = self._recipes[idx]
                score = float(base_score)
                score += SEARCH_TITLE_TERM_BOOST * len(
                    query_terms & set(stemmed_tokens(recipe.title))
                )
                score += SEARCH_TAG_TERM_BOOST * len(
                    query_terms & set(stemmed_tokens(" ".join(recipe.tags)))
                )
                if recipe.cuisine:
                    score += SEARCH_CUISINE_TERM_BOOST * len(
                        query_terms & set(stemmed_tokens(recipe.cuisine))
                    )
                if score <= SEARCH_MIN_SCORE:
                    continue
                if not _passes_search_filters(
                    recipe,
                    norm_allergies=norm_allergies,
                    dietary_preferences=dietary_preferences,
                    required_groups=required_groups,
                    max_total_minutes=max_total_minutes,
                    time_exclusive=time_exclusive,
                    allowed_recipe_ids=allowed_recipe_ids,
                ):
                    continue
                ing_set = {_normalize(i) for i in recipe.ingredients}

                matched = sorted(ing for ing in ing_set if query_terms & set(stemmed_tokens(ing)))
                scored.append((score, recipe, matched, idx))

            scored.sort(key=lambda t: (-t[0], t[1].recipe_id))

            results: list[RecommendedRecipe] = []
            for score, recipe, matched, idx in scored[:top_k]:
                reason_parts = ["Matches your search"]
                if required_groups:
                    reason_parts.append("has " + ", ".join(group[0] for group in required_groups))
                if max_total_minutes is not None:
                    reason_parts.append(
                        f"under your {max_total_minutes}-minute limit"
                        if time_exclusive
                        else f"fits your {max_total_minutes}-minute limit"
                    )
                if matched:
                    shown = ", ".join(matched[:3])
                    more = "…" if len(matched) > 3 else ""
                    reason_parts.append(f"uses {shown}{more}")
                reason = "; ".join(reason_parts)
                results.append(
                    RecommendedRecipe(
                        recipe_id=recipe.recipe_id,
                        title=recipe.title,
                        score=round(score, 4),
                        relevance_score=round(min(max(score, 0.0), 1.0), 4),
                        matched_ingredients=matched,
                        reason=reason,
                        signals=[
                            SignalContribution(
                                name="tfidf",
                                score=round(float(tfidf_raw[idx]), 4),
                                weight=SEARCH_WEIGHTS["tfidf"],
                            ),
                            SignalContribution(
                                name="lsa",
                                score=round(float(lsa_raw[idx]), 4),
                                weight=SEARCH_WEIGHTS["lsa"],
                            ),
                        ],
                    )
                )
            return results

    def _keyword_search_ids(
        self,
        query: str,
        top_k: int,
        *,
        allergies: list[str] | None,
        allowed_recipe_ids: set[str] | None,
        dietary_preferences: list[str] | None,
    ) -> list[str]:
        """Keyword arm of production search, exactly as measured in
        eval/baseline_compare.py: token overlap over title (x3),
        tags (x2), cuisine (x2) and ingredients (x1), score > 0,
        ties by recipe_id. Unlike the eval stand-in it runs over
        the same hard-filtered set as the semantic arm, so an
        allergen / hard-diet / named-ingredient / time-cap
        violation can never enter the fusion."""
        intent_prefs, max_total_minutes, time_exclusive = parse_search_intent_detailed(query)
        prefs = [*(dietary_preferences or []), *intent_prefs]
        required_groups = required_ingredient_groups(query)
        norm_allergies = set(
            _normalize_list(get_knowledge_graph().expand_allergens(allergies or []))
        )
        query_tokens = set(re.findall(r"[a-z0-9]+", query.lower()))

        def tokens(text: str) -> set[str]:
            return set(re.findall(r"[a-z0-9]+", text.lower()))

        scored: list[tuple[int, str]] = []
        for recipe in self.recipes:
            if not _passes_search_filters(
                recipe,
                norm_allergies=norm_allergies,
                dietary_preferences=prefs,
                required_groups=required_groups,
                max_total_minutes=max_total_minutes,
                time_exclusive=time_exclusive,
                allowed_recipe_ids=allowed_recipe_ids,
            ):
                continue
            score = (
                3 * len(query_tokens & tokens(recipe.title))
                + 2 * len(query_tokens & tokens(" ".join(recipe.tags)))
                + 2 * len(query_tokens & tokens(recipe.cuisine or ""))
                + len(query_tokens & tokens(" ".join(recipe.ingredients)))
            )
            if score > 0:
                scored.append((-score, recipe.recipe_id))
        return [rid for _neg, rid in sorted(scored)[:top_k]]

    def search(
        self,
        query: str,
        top_k: int = 10,
        allergies: list[str] | None = None,
        allowed_recipe_ids: set[str] | None = None,
        dietary_preferences: list[str] | None = None,
    ) -> list[RecommendedRecipe]:
        """Production free-text search: hybrid reciprocal-rank fusion
        (k=SEARCH_RRF_K) of the keyword ranking and the semantic
        ranking, each arm contributing its top-``top_k`` list over
        the same hard-filtered set. This is the ranking
        eval/baseline_compare.py measured best (see SEARCH_RRF_K);
        POST /search serves this method, not the semantic arm
        alone. ``score`` is the RRF score (sum of 1/(k+rank) over
        the arms that listed the recipe); ``signals`` carries each
        arm's contribution (0 when that arm did not list it), and
        ``relevance_score`` is the RRF score as a share of the
        maximum (rank 1 in both arms)."""
        if not _normalize(query) or top_k <= 0:
            return []
        semantic = self.search_semantic(
            query,
            top_k=top_k,
            allergies=allergies,
            allowed_recipe_ids=allowed_recipe_ids,
            dietary_preferences=dietary_preferences,
        )
        keyword_ids = self._keyword_search_ids(
            query,
            top_k,
            allergies=allergies,
            allowed_recipe_ids=allowed_recipe_ids,
            dietary_preferences=dietary_preferences,
        )
        semantic_ids = [r.recipe_id for r in semantic]
        contributions: dict[str, dict[str, float]] = {}
        for arm, ids in (("keyword", keyword_ids), ("semantic", semantic_ids)):
            for rank, rid in enumerate(ids, 1):
                contributions.setdefault(rid, {"keyword": 0.0, "semantic": 0.0})[arm] = (
                    1.0 / (SEARCH_RRF_K + rank)
                )
        fused = sorted(
            contributions.items(),
            key=lambda kv: (-(kv[1]["keyword"] + kv[1]["semantic"]), kv[0]),
        )[:top_k]
        by_id = {r.recipe_id: r for r in semantic}
        recipes_by_id = {r.recipe_id: r for r in self.recipes}
        _prefs, max_total_minutes, time_exclusive = parse_search_intent_detailed(query)
        required_groups = required_ingredient_groups(query)
        query_terms = set(stemmed_tokens(_normalize(query)))
        max_rrf = 2.0 / (SEARCH_RRF_K + 1)
        results: list[RecommendedRecipe] = []
        for rid, arms in fused:
            rrf_score = arms["keyword"] + arms["semantic"]
            signals = [
                SignalContribution(name="keyword", score=round(arms["keyword"], 6), weight=1.0),
                SignalContribution(name="semantic", score=round(arms["semantic"], 6), weight=1.0),
            ]
            base = by_id.get(rid)
            if base is not None:
                results.append(
                    base.model_copy(
                        update={
                            "score": round(rrf_score, 6),
                            "relevance_score": round(min(rrf_score / max_rrf, 1.0), 4),
                            "signals": signals,
                        }
                    )
                )
                continue
            # Keyword-only hit: the semantic arm scored it at/below
            # its threshold, but an exact word match is exactly
            # what the hybrid is meant to rescue.
            recipe = recipes_by_id[rid]
            matched = sorted(
                ing
                for ing in {_normalize(i) for i in recipe.ingredients}
                if query_terms & set(stemmed_tokens(ing))
            )
            reason_parts = ["Matches your search"]
            if required_groups:
                reason_parts.append("has " + ", ".join(group[0] for group in required_groups))
            if max_total_minutes is not None:
                reason_parts.append(
                    f"under your {max_total_minutes}-minute limit"
                    if time_exclusive
                    else f"fits your {max_total_minutes}-minute limit"
                )
            if matched:
                shown = ", ".join(matched[:3])
                more = "…" if len(matched) > 3 else ""
                reason_parts.append(f"uses {shown}{more}")
            results.append(
                RecommendedRecipe(
                    recipe_id=recipe.recipe_id,
                    title=recipe.title,
                    score=round(rrf_score, 6),
                    relevance_score=round(min(rrf_score / max_rrf, 1.0), 4),
                    matched_ingredients=matched,
                    reason="; ".join(reason_parts),
                    signals=signals,
                )
            )
        return results

    def _build_signals(
        self,
        strategy: Strategy,
        idx: int,
        tfidf_n: np.ndarray,
        lsa_n: np.ndarray,
        collab_n: np.ndarray,
    ) -> list[SignalContribution]:
        if strategy == "tfidf":
            return [
                SignalContribution(name="tfidf", score=round(float(tfidf_n[idx]), 4), weight=1.0)
            ]
        if strategy == "lsa":
            return [SignalContribution(name="lsa", score=round(float(lsa_n[idx]), 4), weight=1.0)]
        if strategy == "collab":
            return [
                SignalContribution(name="collab", score=round(float(collab_n[idx]), 4), weight=1.0)
            ]
        # hybrid
        w = HYBRID_WEIGHTS
        return [
            SignalContribution(
                name="tfidf", score=round(float(tfidf_n[idx]), 4), weight=w["tfidf"]
            ),
            SignalContribution(name="lsa", score=round(float(lsa_n[idx]), 4), weight=w["lsa"]),
            SignalContribution(
                name="collab", score=round(float(collab_n[idx]), 4), weight=w["collab"]
            ),
        ]

    def similar(
        self,
        recipe_id: str,
        top_k: int = 5,
        strategy: Strategy = "tfidf",
        allergies: list[str] | None = None,
        dietary_preferences: list[str] | None = None,
    ) -> list[RecommendedRecipe]:
        with self._lock.read():
            """Return the top-k most similar recipes to the given recipe id.

            Uses cosine similarity in the requested vector space; the recipe's own
            vector is the query. Result excludes the input recipe itself.
            """
            if not self._loaded or self._vectorizer is None or self._matrix is None:
                raise RuntimeError("Recommender is not loaded. Call load() first.")

            norm_target = _normalize(recipe_id)
            target_idx: int | None = None
            for i, r in enumerate(self._recipes):
                if _normalize(r.recipe_id) == norm_target:
                    target_idx = i
                    break
            if target_idx is None:
                return []

            if strategy == "lsa" and self._lsa.is_fitted:
                target_vec = self._lsa.matrix[target_idx]
                sims = self._lsa.matrix @ target_vec
            elif strategy == "collab" and self._collab.is_fitted:
                sims = self._collab.similarity_to(self._recipes[target_idx].recipe_id)
            elif strategy == "hybrid":
                # Average of TF-IDF and LSA (collab needs liked-set, not directly usable here)
                tfidf_sims = cosine_similarity(self._matrix[target_idx], self._matrix)[0]
                lsa_sims = (
                    self._lsa.matrix @ self._lsa.matrix[target_idx]
                    if self._lsa.is_fitted
                    else np.zeros_like(tfidf_sims)
                )
                sims = 0.5 * tfidf_sims + 0.5 * lsa_sims
            else:
                sims = cosine_similarity(self._matrix[target_idx], self._matrix)[0]
                # Structured-field boosts (see SIMILAR_* constants):
                # curated tags/cuisine are diluted in the TF-IDF
                # document by double-weighted ingredients.
                target_recipe = self._recipes[target_idx]
                target_tags = {_normalize(t) for t in target_recipe.tags}
                target_title_tokens = set(stemmed_tokens(target_recipe.title))
                target_cuisine = (
                    _normalize(target_recipe.cuisine) if target_recipe.cuisine else ""
                )
                boosts = np.zeros(len(self._recipes))
                for i, recipe in enumerate(self._recipes):
                    tags = {_normalize(t) for t in recipe.tags}
                    union = target_tags | tags
                    if union:
                        boosts[i] += SIMILAR_TAG_JACCARD_WEIGHT * (
                            len(target_tags & tags) / len(union)
                        )
                    title_tokens = set(stemmed_tokens(recipe.title))
                    title_union = target_title_tokens | title_tokens
                    if title_union:
                        boosts[i] += SIMILAR_TITLE_JACCARD_WEIGHT * (
                            len(target_title_tokens & title_tokens) / len(title_union)
                        )
                    if target_cuisine and recipe.cuisine and (
                        _normalize(recipe.cuisine) == target_cuisine
                    ):
                        boosts[i] += SIMILAR_CUISINE_MATCH_BOOST
                sims = sims + boosts

            norm_allergies = set(
                _normalize_list(get_knowledge_graph().expand_allergens(allergies or []))
            )

            def _allowed(recipe: Recipe) -> bool:
                if norm_allergies and any(
                    _term_matches_ingredient(allerg, ing)
                    for allerg in norm_allergies
                    for ing in recipe.ingredients
                ):
                    return False
                return not violates_dietary(
                    [recipe.title, *recipe.ingredients], dietary_preferences
                )

            scored = [
                (float(sims[i]), self._recipes[i])
                for i in range(len(self._recipes))
                if i != target_idx and float(sims[i]) > 0 and _allowed(self._recipes[i])
            ]
            scored.sort(key=lambda t: (-t[0], t[1].recipe_id))
            top = scored[:top_k]

            target = self._recipes[target_idx]
            target_tag_set = {_normalize(t) for t in target.tags}
            target_ing_set = {_normalize(i) for i in target.ingredients}

            out: list[RecommendedRecipe] = []
            for score, r in top:
                shared_tags = sorted({_normalize(t) for t in r.tags} & target_tag_set)
                shared_ings = sorted({_normalize(i) for i in r.ingredients} & target_ing_set)
                reason_parts: list[str] = []
                if shared_tags:
                    reason_parts.append(f"also tagged {', '.join(shared_tags[:3])}")
                if shared_ings:
                    reason_parts.append(
                        f"shares {len(shared_ings)} ingredient{'s' if len(shared_ings) != 1 else '' }"
                    )
                reason = "; ".join(reason_parts) if reason_parts else "Similar flavours"
                out.append(
                    RecommendedRecipe(
                        recipe_id=r.recipe_id,
                        title=r.title,
                        score=round(score, 4),
                        relevance_score=round(min(max(score, 0.0), 1.0), 4),
                        matched_ingredients=shared_ings,
                        missing_ingredients=sorted(
                            {_normalize(i) for i in r.ingredients} - target_ing_set
                        ),
                        reason=reason,
                    )
                )
            return out

    # ----- dataset -----

    @staticmethod
    def _read_dataset(path: Path) -> list[Recipe]:
        if not path.exists():
            raise FileNotFoundError(f"Recipe dataset not found at {path}")
        with path.open("r", encoding="utf-8") as f:
            raw = json.load(f)
        recipes: list[Recipe] = []
        for r in raw:
            recipes.append(
                Recipe(
                    recipe_id=str(r["recipe_id"]),
                    title=str(r["title"]),
                    ingredients=tuple(r.get("ingredients", [])),
                    tags=tuple(r.get("tags", [])),
                    cuisine=r.get("cuisine"),
                    prep_time=r.get("prep_time") or r.get("prepTime"),
                    cook_time=r.get("cook_time") or r.get("cookTime"),
                )
            )
        return recipes


# ----- module-level singleton -----

_service = RecommenderService()
_service_lock = threading.Lock()


def get_recommender() -> RecommenderService:
    if not _service.is_loaded:
        with _service_lock:
            if not _service.is_loaded:
                _service.load()
    return _service


def reset_recommender_for_tests() -> None:
    """Test helper to force a fresh load of the recommender."""
    global _service
    with _service_lock:
        _service = RecommenderService()

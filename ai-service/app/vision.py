"""Vision-based pantry capture.

Accepts an image (bytes or base64) of a fridge / pantry / countertop and
returns a structured list of recognised ingredients. The Gemini multimodal
model handles the OCR + visual recognition; we then post-process the response
into the same ``ParsedPantryItem`` schema that the text-based pantry parser
emits, so downstream UI is unchanged.

When ``GEMINI_API_KEY`` is unset (or the SDK is unavailable), the function
returns ``None`` so the route can respond with a graceful 503 rather than a
500. The route layer surfaces a friendly "vision unavailable" message.
"""

from __future__ import annotations

import base64
import binascii
import hashlib
import re
from typing import Any

from . import gemini
from .cache import get_cache, make_key
from .metrics import record_llm_call, record_llm_tokens
from .schemas import ParsedPantryItem


_ALLOWED_MIME = {"image/jpeg", "image/png", "image/webp", "image/heic"}
_MAX_BYTES = 6 * 1024 * 1024  # 6 MB to fit Gemini inline limits

# Recall-oriented scan with a precision guard. Dec 27, 2026 AICook
# 120-image stratified live run (vocabulary-filtered micro):
# precision 0.9517 / recall 0.7102 / F1 0.8134; strict precision
# 0.7461. A later category-checklist revision was measured fresh on
# the same sample and was worse on every metric (recall 0.6834,
# strict precision 0.6962, vocabulary precision 0.9425), so it was
# reverted Dec 27, 2026 and this shelf-by-shelf prompt restored.
# Do not re-add the checklist without a fresh measured gain.
# Dec 28, 2026 canonical-name addition: fridge-object recall
# 0.3618->0.3637, strict precision 0.4869->0.5013 (tiny, within
# noise). Dec 29, 2026 corrected-vocabulary runs with that prompt:
# AICook recall 0.7357 / strict precision 0.8101, fridge-object
# recall 0.3831 / strict precision 0.5563 (prompt, scorer and
# resume confounded on AICook; no prompt gain proven).
# Dec 29, 2026 recall revision below (region accounting, distinct
# foods listed separately, packaged-form-plus-label-fragment, and
# confidence-is-not-a-filter) is UNMEASURED: mock-validated only,
# no quota spent. It deliberately avoids the reverted category
# checklist. Do not claim a gain until fresh live runs on the same
# stratified samples beat the Dec 29 figures above; revert if
# recall does not rise or strict precision falls materially.
VISION_SYSTEM_PROMPT = (
    "You are MealMate's vision pantry assistant. Identify every food item "
    "visible in the user's photo.\n"
    "Scan systematically so nothing is missed: work shelf by shelf from "
    "top to bottom, and within each shelf from left to right; then scan "
    "the door compartments, drawers/crispers, and any countertop area. "
    "On each shelf, check the front row and the items behind it, and the "
    "edges and corners of the photo. Before answering, do a second pass "
    "over each shelf looking only for items you have not listed yet, "
    "especially small items (eggs, limes, jars, packets) and items "
    "partly hidden behind or between larger ones. Treat each shelf, "
    "door compartment, drawer, and countertop area as a region to "
    "account for: before answering, check every region again and "
    "re-examine any region you listed nothing from, plus the gaps "
    "between and behind front items.\n"
    "List each distinct food separately, even when similar foods sit "
    "together or share one bag, bowl, or crisper (for example "
    "different fruits or vegetables together); grouping is only for "
    "multiple of exactly the same food.\n"
    "Include partially visible items when enough is visible to identify "
    "them specifically (a recognisable shape, colour pattern, or readable "
    "label fragment); give those a lower confidence. For packaged "
    "food, use any readable label words plus container form together "
    "to name the food type, not the brand: a recognisable carton, "
    "bottle, jar, can, or packet form with a supporting label "
    "fragment or visible contents is enough, with lower confidence "
    "when partly obscured. Confidence is not a filter: include a "
    "specific identification you judge more likely than the "
    "alternatives even at low confidence (about 0.3-0.5), and omit "
    "only when several foods are about equally likely or no specific "
    "food is recognisable. Precision guard: "
    "only name an item you can actually identify in the photo. Do not "
    "guess an item from packaging colour alone when several "
    "foods could match, do not list items that are merely likely to be "
    "in a fridge, and omit anything you cannot identify specifically "
    "rather than naming a generic guess. If a label is unreadable, name "
    "the visible food itself only when the food is recognisable.\n"
    "Use simple canonical ingredient names: name the food itself in "
    "its plainest common form (for example 'egg', 'milk', 'cheese', "
    "'tomato'), dropping brand names, packaging/container words, "
    "colours, and descriptive adjectives unless they distinguish a "
    "different food (for example 'coconut milk' or 'goat cheese'). "
    "Do not merge distinct foods into one generic name.\n"
    "For each item, output a JSON object with: ingredient (lowercase "
    "common name), quantity (string like '2' or '0.5' or null), unit "
    "(string like 'lb', 'g', 'cup', 'item' or null), and confidence "
    "(0-1). Only give a quantity when the count or amount is visible; "
    "otherwise use null. Group multiple of the same item into one entry. "
    "Ignore non-food items, packaging branding and background clutter. "
    "Respond with a JSON array (not wrapped in an object)."
)


def _decode(image_b64: str) -> tuple[bytes, str] | None:
    """Return ``(raw_bytes, mime)`` from a base64 string, or ``None`` on bad input."""
    s = image_b64.strip()
    mime = "image/jpeg"
    m = re.match(r"^data:(image/[a-zA-Z+0-9.-]+);base64,(.*)$", s, re.DOTALL)
    if m:
        mime = m.group(1).lower()
        s = m.group(2)
    if mime not in _ALLOWED_MIME:
        return None
    try:
        data = base64.b64decode(s, validate=True)
    except (binascii.Error, ValueError):
        return None
    if not data or len(data) > _MAX_BYTES:
        return None
    return data, mime


def _vision_model_name() -> str:
    import os

    return os.environ.get("GEMINI_VISION_MODEL") or gemini._model_name()


def _call_gemini_vision_uncached(
    data: bytes, mime: str, hint: str | None
) -> list[dict[str, Any]] | None:
    try:
        import google.generativeai as genai  # type: ignore[import-not-found]
    except ImportError:
        record_llm_call("vision_pantry", "sdk_missing")
        return None

    if not gemini.is_available():
        record_llm_call("vision_pantry", "no_key")
        return None

    try:
        genai.configure(api_key=__import__("os").environ["GEMINI_API_KEY"])
    except Exception:  # pragma: no cover - defensive
        record_llm_call("vision_pantry", "configure_failed")
        gemini.note_generation_result(
            False, operation="vision_pantry", error_kind="configure_failed")
        return None

    system = VISION_SYSTEM_PROMPT
    user_prompt: list[Any] = [
        {"mime_type": mime, "data": data},
        system,
    ]
    # Prompt size in characters for token estimation; the image bytes
    # are not text and are deliberately not counted.
    prompt_chars = len(system)
    if hint:
        hint_text = f"Additional context from the user: {hint[:500]}"
        user_prompt.append(hint_text)
        prompt_chars += len(hint_text)
    try:
        model = genai.GenerativeModel(model_name=_vision_model_name())
        resp = model.generate_content(
            user_prompt,
            generation_config={
                "temperature": 0.2,
                "response_mime_type": "application/json",
            },
        )
    except Exception:
        record_llm_call("vision_pantry", "api_error")
        gemini.note_generation_result(
            False, operation="vision_pantry", error_kind="api_error")
        record_llm_tokens("vision_pantry", prompt_chars=prompt_chars)
        return None

    text = getattr(resp, "text", None)
    if not text:
        try:
            text = resp.candidates[0].content.parts[0].text  # type: ignore[index]
        except Exception:
            record_llm_call("vision_pantry", "empty_response")
            gemini.note_generation_result(
                False, operation="vision_pantry", error_kind="empty_response")
            record_llm_tokens("vision_pantry", prompt_chars=prompt_chars)
            return None

    data_obj = gemini.parse_json(text)
    if isinstance(data_obj, dict):
        # Some models wrap arrays in an object.
        for key in ("items", "ingredients", "results"):
            if key in data_obj and isinstance(data_obj[key], list):
                data_obj = data_obj[key]
                break
    if not isinstance(data_obj, list):
        record_llm_call("vision_pantry", "bad_shape")
        gemini.note_generation_result(
            False, operation="vision_pantry", error_kind="bad_shape")
        record_llm_tokens(
            "vision_pantry", prompt_chars=prompt_chars, output_chars=len(text or "")
        )
        return None
    record_llm_call("vision_pantry", "ok")
    gemini.note_generation_result(True, operation="vision_pantry")
    record_llm_tokens(
        "vision_pantry", prompt_chars=prompt_chars, output_chars=len(text or "")
    )
    return data_obj  # type: ignore[return-value]


UNCERTAIN_CONFIDENCE_THRESHOLD = 0.6


def vision_prompt_sha256() -> str:
    return hashlib.sha256(VISION_SYSTEM_PROMPT.encode("utf-8")).hexdigest()


def _call_gemini_vision(
    image_b64: str, hint: str | None, *, use_cache: bool = True
) -> list[dict[str, Any]] | None:
    decoded = _decode(image_b64)
    if decoded is None:
        return None
    data, mime = decoded

    # The raw image bytes are far too big to JSON-serialise into a cache key,
    # so we fingerprint them with SHA-256 and use that as the cache discriminator.
    fingerprint = hashlib.sha256(data).hexdigest()
    cache = get_cache("vision_pantry")
    # Model + prompt are part of identity: a prompt/model A/B in one
    # process must never reuse the other configuration's prediction.
    key = make_key(
        "vision", fingerprint, mime, hint,
        _vision_model_name(), vision_prompt_sha256(),
    )
    if use_cache:
        cached = cache.get(key)
        if cached is not None:
            return cached  # type: ignore[no-any-return]

    result = _call_gemini_vision_uncached(data, mime, hint)
    if result is not None and use_cache:
        cache.set(key, result)
    return result


def _confidence(value: Any) -> float | None:
    try:
        confidence = float(value)
    except (TypeError, ValueError):
        return None
    if confidence != confidence:  # NaN
        return None
    return min(1.0, max(0.0, confidence))


def parse_image(
    image_b64: str, hint: str | None = None, *, use_cache: bool = True
) -> list[ParsedPantryItem] | None:
    """Return parsed pantry items, or ``None`` when vision is unavailable / failed.

    Benchmarks pass ``use_cache=False`` so every measured image is a
    real inference, never a cache hit.
    """
    raw = _call_gemini_vision(image_b64, hint, use_cache=use_cache)
    if raw is None:
        return None

    items: list[ParsedPantryItem] = []
    seen: set[str] = set()
    for entry in raw:
        if not isinstance(entry, dict):
            continue
        name = str(entry.get("ingredient", "")).strip().lower()
        if not name or name in seen:
            continue
        seen.add(name)
        qty_raw = entry.get("quantity")
        unit_raw = entry.get("unit")
        quantity = str(qty_raw).strip() if qty_raw not in (None, "", "null") else None
        unit = str(unit_raw).strip() if unit_raw not in (None, "", "null") else None
        confidence = _confidence(entry.get("confidence"))
        items.append(ParsedPantryItem(
            ingredient=name, quantity=quantity, unit=unit,
            confidence=confidence,
            # Missing confidence is also a review signal: the prompt
            # asks for one on every item.
            uncertain=confidence is None
            or confidence < UNCERTAIN_CONFIDENCE_THRESHOLD,
        ))
    return items

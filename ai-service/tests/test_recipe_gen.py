"""Tests for the LLM recipe generator's allergy enforcement."""

from app.recipe_gen import _violates_allergy
from app.schemas import GeneratedIngredient, GeneratedRecipe


def _recipe(*ingredient_names: str) -> GeneratedRecipe:
    return GeneratedRecipe(
        title="Test Dish",
        ingredients=[GeneratedIngredient(name=n) for n in ingredient_names],
        instructions=["Mix and cook."],
        prep_time=10,
        cook_time=10,
        servings=2,
    )


def test_dairy_allergy_blocks_generated_recipe_with_milk_and_butter():
    recipe = _recipe("flour", "milk", "egg", "butter", "sugar")
    # Group allergy expands to its members: dairy must catch milk/butter.
    bad = _violates_allergy(recipe, ["dairy"])
    assert bad is not None
    assert bad in {"milk", "butter", "dairy"}


def test_member_allergy_still_catches_member_ingredient():
    recipe = _recipe("flour", "milk", "egg", "butter", "sugar")
    assert _violates_allergy(recipe, ["milk"]) is not None
    assert _violates_allergy(recipe, ["butter"]) is not None


def test_safe_recipe_passes_dairy_allergy():
    recipe = _recipe("rice", "tomato", "garlic", "olive oil")
    assert _violates_allergy(recipe, ["dairy"]) is None
    assert _violates_allergy(recipe, ["milk"]) is None


def test_no_allergies_passes_any_recipe():
    recipe = _recipe("flour", "milk", "egg", "butter", "sugar")
    assert _violates_allergy(recipe, []) is None


def test_dairy_allergy_does_not_block_plant_milk_recipe():
    # Thai Green Curry's only "milk" is coconut milk: not dairy.
    recipe = _recipe(
        "chicken breast", "green curry paste", "coconut milk",
        "bamboo shoots", "basil", "fish sauce", "rice",
    )
    assert _violates_allergy(recipe, ["dairy"]) is None
    assert _violates_allergy(recipe, ["milk"]) is None
    # Other plant milks are not dairy either.
    assert _violates_allergy(_recipe("oat milk", "banana"), ["dairy"]) is None
    assert _violates_allergy(_recipe("almond milk", "banana"), ["dairy"]) is None
    # ... but a recipe with plant milk AND real milk is still blocked.
    assert _violates_allergy(_recipe("coconut milk", "milk", "rice"), ["dairy"]) is not None


def test_soy_allergy_still_blocks_soy_milk():
    recipe = _recipe("soy milk", "sugar")
    assert _violates_allergy(recipe, ["soy"]) is not None
    # Soy milk is not dairy, so a dairy allergy must not block it.
    assert _violates_allergy(recipe, ["dairy"]) is None


def test_generate_quota_failure_returns_unavailable(monkeypatch):
    from app import recipe_gen
    from app.gemini import GeminiQuotaError
    from app.schemas import GenerateRecipeRequest

    def raise_quota(**kwargs):
        raise GeminiQuotaError("429 quota", model="m", retry_after=60)

    monkeypatch.setattr(recipe_gen.gemini, "is_available", lambda: True)
    monkeypatch.setattr(recipe_gen.gemini, "generate_text", raise_quota)
    result = recipe_gen.generate(GenerateRecipeRequest(query="tomato pasta"))
    assert result.success is False
    assert result.strategy == "unavailable"
    assert result.recipe is None


def _commons_page(index, title, *, mime="image/jpeg", width=1600, height=1200):
    return {
        "index": index,
        "title": title,
        "imageinfo": [{
            "mime": mime,
            "width": width,
            "height": height,
            "thumburl": "https://thumb.wikimedia.org/wikipedia/commons/thumb/x/y/Kwati_2.jpg/1280px-Kwati_2.jpg?download=1",
            "url": "https://upload.wikimedia.org/wikipedia/commons/x/y/Kwati_2.jpg",
        }],
    }


def test_commons_picker_skips_raw_ingredients_and_returns_stable_upload_url():
    from app.recipe_gen import _commons_image_from_pages

    pages = {
        "1": _commons_page(1, "File:Kwati beans raw.jpg"),
        "2": _commons_page(2, "File:Kwati 2.jpg"),
    }
    assert _commons_image_from_pages("Kwati Mixed Bean Soup", pages) == (
        "https://upload.wikimedia.org/wikipedia/commons/thumb/x/y/Kwati_2.jpg/1280px-Kwati_2.jpg"
    )


def test_commons_picker_rejects_unrelated_small_and_non_photo_results():
    from app.recipe_gen import _commons_image_from_pages

    pages = {
        "1": _commons_page(1, "File:Map of Kwati region.jpg"),
        "2": _commons_page(2, "File:Kwati tiny.jpg", width=320, height=240),
        "3": _commons_page(3, "File:Kwati diagram.svg", mime="image/svg+xml"),
        "4": _commons_page(4, "File:Unrelated soup.jpg"),
    }
    assert _commons_image_from_pages("Kwati Mixed Bean Soup", pages) is None


def test_fetch_commons_image_searches_file_namespace_and_caches(monkeypatch):
    from app import recipe_gen
    from app.cache import get_cache

    cache = get_cache("wiki_images")
    cache.clear()
    seen = {}

    class FakeResponse:
        status_code = 200

        def json(self):
            return {"query": {"pages": {"1": _commons_page(1, "File:Kwati 2.jpg")}}}

    class FakeClient:
        def __init__(self, **kwargs):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

        def get(self, url):
            seen["url"] = url
            return FakeResponse()

    monkeypatch.setattr(recipe_gen.httpx, "Client", FakeClient)
    url = recipe_gen._fetch_commons_image("Kwati Mixed Bean Soup")
    assert url and url.startswith("https://upload.wikimedia.org/")
    assert "commons.wikimedia.org" in seen["url"]
    assert "gsrnamespace=6" in seen["url"]
    assert "gsrsearch=intitle%3Akwati" in seen["url"]


def test_commons_credit_parses_and_sanitizes_extmetadata():
    from app.recipe_gen import _commons_image_with_credit_from_pages

    page = _commons_page(1, "File:Kwati 2.jpg")
    page["imageinfo"][0]["descriptionurl"] = "https://commons.wikimedia.org/wiki/File:Kwati_2.jpg"
    page["imageinfo"][0]["extmetadata"] = {
        "Artist": {"value": '<a href="https://example.com">Jane &amp; Co</a>'},
        "LicenseShortName": {"value": "CC BY 4.0"},
        "LicenseUrl": {"value": "https://creativecommons.org/licenses/by/4.0/"},
    }
    found = _commons_image_with_credit_from_pages("Kwati Mixed Bean Soup", {"1": page})
    assert found is not None
    url, credit = found
    assert url.startswith("https://upload.wikimedia.org/")
    assert credit.creator == "Jane & Co"
    assert credit.license == "CC BY 4.0"
    assert credit.license_url == "https://creativecommons.org/licenses/by/4.0/"
    assert credit.source_url == "https://commons.wikimedia.org/wiki/File:Kwati_2.jpg"


def test_fetch_commons_image_requests_extmetadata(monkeypatch):
    from app import recipe_gen
    from app.cache import get_cache

    get_cache("wiki_images").clear()
    seen = {}
    page = _commons_page(1, "File:Kwati 2.jpg")
    page["imageinfo"][0]["extmetadata"] = {
        "Artist": {"value": "Jane"},
        "LicenseShortName": {"value": "CC0"},
    }

    class FakeResponse:
        status_code = 200
        def json(self):
            return {"query": {"pages": {"1": page}}}

    class FakeClient:
        def __init__(self, **kwargs): pass
        def __enter__(self): return self
        def __exit__(self, *args): return False
        def get(self, url):
            seen["url"] = url
            return FakeResponse()

    monkeypatch.setattr(recipe_gen.httpx, "Client", FakeClient)
    found = recipe_gen._fetch_commons_image_with_credit("Kwati Mixed Bean Soup")
    assert found and found[1].creator == "Jane" and found[1].license == "CC0"
    assert "extmetadata" in seen["url"]

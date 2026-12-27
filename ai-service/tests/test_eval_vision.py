"""Vision eval harness tests (mock only, no quota, no dataset download)."""

import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "eval"))

import eval_vision as ev  # noqa: E402


def _coco_dataset(tmp_path: Path, n: int = 35) -> Path:
    split = tmp_path / "train"
    split.mkdir(parents=True)
    images, annotations = [], []
    for i in range(n):
        name = f"fridge-{i:03d}.jpg"
        (split / name).write_bytes(b"\xff\xd8\xff")  # existence only
        images.append({"id": i, "file_name": name})
        for cat in (1, 2):
            annotations.append({"image_id": i, "category_id": cat})
    (split / "_annotations.coco.json").write_text(json.dumps({
        "images": images, "annotations": annotations,
        "categories": [{"id": 1, "name": "eggs"},
                       {"id": 2, "name": "chicken_breast"}],
    }), encoding="utf-8")
    return tmp_path


def test_normalize_synonyms_and_classes():
    assert ev.normalize("Egg") == "eggs"
    assert ev.normalize("chicken breast") == "chicken_breast"
    assert ev.normalize("Tomatoes") == "tomato"
    assert ev.normalize("mushrooms") == "mushroom"
    assert ev.normalize("goat cheese") == "goat_cheese"
    assert len(ev.AICOOK_CLASSES) == 30


def test_load_and_deterministic_sample(tmp_path):
    cases = ev.load_dataset(_coco_dataset(tmp_path))
    assert len(cases) == 35
    assert cases[0]["expected_items"] == ["chicken_breast", "eggs"]
    a = [c["id"] for c in ev.sample_cases(cases, 30)]
    b = [c["id"] for c in ev.sample_cases(cases, 30)]
    assert a == b and len(a) == 30


def test_score_strict_vs_vocab_precision():
    case = {"id": "x.jpg", "expected_items": ["eggs", "milk"]}
    row = ev.score_case(case, ["egg", "cheese", "ketchup bottle"])
    assert row["recall"] == 0.5
    assert row["precision_strict"] == round(1 / 3, 4)
    # ketchup is outside the 30-class vocabulary: vocab precision
    # only counts egg (hit) + cheese (in-vocab miss).
    assert row["precision_vocab"] == 0.5
    assert row["extra_outside_vocabulary"] == ["ketchup_bottle"]
    assert row["missed_items"] == ["milk"]


def test_mock_run_is_perfect_and_labelled(tmp_path):
    cases = ev.sample_cases(ev.load_dataset(_coco_dataset(tmp_path)), 30)
    results = ev.run(ev.mock_provider, cases, "mock")
    assert results["status"] == "mock_harness_validation"
    assert results["aggregate"]["micro_vocab"]["f1"] == 1.0
    assert results["aggregate"]["images"] == 30


def test_download_without_key_reports_blocker(tmp_path):
    try:
        ev.download_aicook(tmp_path, None)
    except RuntimeError as exc:
        assert "401" in str(exc) and "ROBOFLOW_API_KEY" in str(exc)
    else:  # pragma: no cover
        raise AssertionError("expected RuntimeError without API key")

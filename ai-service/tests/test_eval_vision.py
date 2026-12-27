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


def _stratified_cases():
    cases = []
    for i in range(20):  # sparse
        cases.append({"id": f"sparse-{i:02d}.jpg", "path": "x",
                      "expected_items": ["eggs"]})
    for i in range(20):  # medium
        cases.append({"id": f"medium-{i:02d}.jpg", "path": "x",
                      "expected_items": ["eggs", "milk", "cheese", "ham"]})
    for i in range(20):  # dense
        cases.append({"id": f"dense-{i:02d}.jpg", "path": "x",
                      "expected_items": ["eggs", "milk", "cheese", "ham",
                                         "apple", "banana", "carrot",
                                         "tomato"]})
    return cases


def test_stratified_sample_is_proportional_and_deterministic():
    cases = _stratified_cases()
    picked = ev.stratified_sample_cases(cases, 30)
    assert len(picked) == 30
    summary = ev.sampling_summary(cases, picked, stratified=True)
    # Equal strata -> equal shares of the sample.
    assert summary["sample_strata"] == {
        "1-2 labels": 10, "3-5 labels": 10, "6+ labels": 10}
    assert summary["dataset_strata"] == {
        "1-2 labels": 20, "3-5 labels": 20, "6+ labels": 20}
    again = ev.stratified_sample_cases(cases, 30)
    assert [c["id"] for c in picked] == [c["id"] for c in again]
    # Larger-than-default sample up to the hard cap.
    assert len(ev.stratified_sample_cases(cases, 60)) == 60
    assert ev.stratified_sample_cases(cases, 0) == []


def test_resolve_sample_size_limit_wins_and_caps():
    assert ev.resolve_sample_size(None, None) == 30
    assert ev.resolve_sample_size(45, None) == 45
    assert ev.resolve_sample_size(45, 90) == 90
    assert ev.resolve_sample_size(None, 10_000) == ev.HARD_CAP == 120


def test_mock_run_records_sampling_provenance():
    cases = _stratified_cases()
    picked = ev.stratified_sample_cases(cases, 30)
    results = ev.run(ev.mock_provider, picked, "mock",
                     sampling=ev.sampling_summary(cases, picked, True))
    assert results["aggregate"]["images"] == 30
    assert "stratified" in results["sampling"]["method"]
    assert results["sampling"]["hard_cap"] == 120


def test_vision_prompt_systematic_scan_with_precision_guard():
    from app.vision import VISION_SYSTEM_PROMPT

    prompt = VISION_SYSTEM_PROMPT.lower()
    # Recall: systematic scan + partially visible items.
    assert "shelf by shelf" in prompt
    assert "left to right" in prompt
    assert "door compartments" in prompt
    assert "partially visible" in prompt
    assert "second pass" in prompt
    # Precision guard: no guessing from packaging/context.
    assert "do not guess" in prompt
    assert "merely likely" in prompt
    assert "omit anything you cannot identify" in prompt

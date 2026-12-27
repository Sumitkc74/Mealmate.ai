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
    # Raw counts behind both precision views.
    assert row["true_positives"] == 1
    assert row["false_positives_strict"] == 2  # cheese + ketchup
    assert row["false_positives_vocab"] == 1  # cheese only
    assert row["false_negatives"] == 1  # milk


def test_aggregate_and_report_carry_strict_beside_vocab():
    rows = [
        ev.score_case({"id": "a.jpg", "expected_items": ["eggs", "milk"]},
                      ["egg", "cheese", "ketchup bottle"]),
        ev.score_case({"id": "b.jpg", "expected_items": ["apple"]},
                      ["apple", "banana"]),
    ]
    agg = ev.aggregate(rows)
    assert agg["counts"] == {
        "true_positives": 2, "false_positives_strict": 3,
        "false_positives_vocab": 2, "false_negatives": 1}
    # Strict precision is lower: the out-of-vocabulary name counts.
    assert agg["micro_strict"]["precision"] == round(2 / 5, 4)
    assert agg["micro_vocab"]["precision"] == round(2 / 4, 4)
    assert agg["micro_strict"]["recall"] == agg["micro_vocab"]["recall"]
    assert agg["macro_precision_strict"] < agg["macro_precision_vocab"]
    assert "macro_f1_strict" in agg and "macro_f1_vocab" in agg
    results = ev.run(
        lambda case: {"a.jpg": ["egg", "cheese", "ketchup bottle"],
                      "b.jpg": ["apple", "banana"]}[case["id"]],
        [{"id": "a.jpg", "expected_items": ["eggs", "milk"]},
         {"id": "b.jpg", "expected_items": ["apple"]}], "mock")
    report = ev.build_report(results)
    assert "Micro precision (strict) 0.4" in report
    assert "Micro precision (30-class vocabulary only) 0.5" in report
    assert "fp strict 3" in report and "fp vocab 2" in report
    assert "macro F1 strict" in report


def test_anonymized_per_image_has_hash_and_counts_only():
    rows = [
        ev.score_case({"id": "fridge-secret-001.jpg",
                       "expected_items": ["eggs", "milk"]},
                      ["egg", "cheese", "ketchup bottle"]),
        ev.score_case({"id": "fridge-secret-002.jpg",
                       "expected_items": ["apple"]}, ["apple"]),
    ]
    anon = ev.anonymized_per_image(rows)
    assert len(anon) == 2
    blob = json.dumps(anon)
    # No filename, no item names anywhere in the publishable rows.
    assert "fridge-secret" not in blob and ".jpg" not in blob
    for name in ("eggs", "milk", "cheese", "ketchup", "apple"):
        assert name not in blob
    for row in anon:
        assert set(row) == {
            "image_id_hash", "true_positives", "false_positives_strict",
            "false_positives_vocab", "false_negatives",
            "expected_count", "predicted_count"}
        assert len(row["image_id_hash"]) == 16
        int(row["image_id_hash"], 16)  # hex
    # Counts still reconcile with the full rows, order is by hash.
    assert sum(r["true_positives"] for r in anon) == 2
    assert sum(r["false_negatives"] for r in anon) == 1
    assert [r["image_id_hash"] for r in anon] == sorted(
        r["image_id_hash"] for r in anon)
    # Deterministic: same id hashes the same way every run.
    assert ev.anonymized_per_image(rows) == anon


def _legacy_row():
    """A v1 checkpoint row: item lists present, raw counts absent."""
    row = ev.score_case({"id": "a.jpg", "expected_items": ["eggs", "milk"]},
                        ["egg", "cheese", "ketchup bottle"])
    for key in ("true_positives", "false_positives_strict",
                "false_positives_vocab", "false_negatives"):
        del row[key]
    return row


def test_anonymized_and_aggregate_migrate_legacy_rows():
    # Regression: resuming a v1 checkpoint crashed the anonymized
    # export with KeyError: 'false_positives_strict'.
    anon = ev.anonymized_per_image([_legacy_row()])
    assert anon[0]["true_positives"] == 1
    assert anon[0]["false_positives_strict"] == 2  # cheese + ketchup
    assert anon[0]["false_positives_vocab"] == 1
    assert anon[0]["false_negatives"] == 1
    agg = ev.aggregate([_legacy_row()])
    assert agg["counts"]["false_positives_strict"] == 2


def test_legacy_checkpoint_resumes_without_calls_and_upgrades(tmp_path):
    cases = [{"id": "a.jpg", "expected_items": ["eggs", "milk"]}]
    checkpoint = tmp_path / "vision_eval_live_checkpoint.json"
    checkpoint.write_text(json.dumps({
        "mode": "live",  # no schema_version: v1 checkpoint
        "fingerprint": ev._fingerprint(cases, version=1),
        "per_case": [_legacy_row()], "latencies_ms": [123.0],
    }), encoding="utf-8")

    def provider(case):  # pragma: no cover - must not be called
        raise AssertionError("resumed case re-spent a model call")

    results = ev.run(provider, cases, "live", checkpoint_path=checkpoint)
    assert results["resumed_cases"] == 1
    assert results["per_case"][0]["false_positives_strict"] == 2
    assert ev.anonymized_per_image(results["per_case"])[0][
        "false_positives_strict"] == 2
    # The checkpoint on disk is upgraded to the current schema even
    # though no new case triggered a write.
    saved = json.loads(checkpoint.read_text(encoding="utf-8"))
    assert saved["schema_version"] == ev.CHECKPOINT_SCHEMA_VERSION == 2
    assert saved["fingerprint"] == ev._fingerprint(cases)
    assert saved["fingerprint"] != ev._fingerprint(cases, version=1)
    assert saved["per_case"][0]["false_positives_strict"] == 2


def test_unknown_checkpoint_schema_is_not_resumed(tmp_path):
    cases = [{"id": "a.jpg", "expected_items": ["eggs"]}]
    checkpoint = tmp_path / "ckpt.json"
    checkpoint.write_text(json.dumps({
        "mode": "live", "schema_version": 99,
        "fingerprint": ev._fingerprint(cases, version=99),
        "per_case": [_legacy_row()], "latencies_ms": [1.0],
    }), encoding="utf-8")
    results = ev.run(lambda case: ["egg"], cases, "live",
                     checkpoint_path=checkpoint)
    assert results["resumed_cases"] == 0
    assert results["aggregate"]["images"] == 1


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
    # Dec 27 recall revision (unverified until a live rerun):
    # category checklist, no merging similar items, no early stop.
    assert "category checklist" in prompt
    assert "not a shopping list" in prompt
    assert "separate entries" in prompt
    assert "do not stop at a short list" in prompt
    assert "readable labels" in prompt

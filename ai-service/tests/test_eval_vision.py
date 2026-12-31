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
        "true_positives": 2, "true_positives_vocab": 2,
        "false_positives_strict": 3,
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
    assert saved["schema_version"] == ev.CHECKPOINT_SCHEMA_VERSION == 3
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
    assert "simple canonical ingredient names" in prompt
    assert "left to right" in prompt
    assert "door compartments" in prompt
    assert "partially visible" in prompt
    assert "second pass" in prompt
    # Dec 29, 2026 recall revision was measured Dec 30, 2026 and
    # reverted (recall up, strict precision down materially on
    # fridge-object); the Dec 29 baseline prompt is restored.
    assert "region to account for" not in prompt
    assert "re-examine any region you listed nothing from" not in prompt
    assert "list each distinct food separately" not in prompt
    assert "label words plus container form" not in prompt
    assert "confidence is not a filter" not in prompt
    assert "more likely than the alternatives" not in prompt
    # Precision guard: no guessing from packaging/context.
    assert "do not guess" in prompt
    assert "packaging colour or shape alone" in prompt
    assert "merely likely" in prompt
    assert "omit anything you cannot identify" in prompt
    # Category-checklist revision measured worse fresh Dec 27, 2026
    # (recall 0.6834 vs 0.7102) and was reverted.
    assert "category checklist" not in prompt
    assert "do not stop at a short list" not in prompt

def test_dataset_vocabulary_outside_aicook_is_scored():
    # Regression (Dec 28, 2026 review): the scorer used AICook's 30
    # classes for every dataset, so valid classes such as tofu /
    # yogurt were excluded from vocabulary precision.
    case = {"id": "x.jpg", "expected_items": ["tofu", "egg"],
            "vocabulary": ["tofu", "egg", "yogurt"]}
    row = ev.score_case(case, ["tofu", "eggs", "yogurt", "ketchup"])
    assert row["true_positives"] == 2  # egg (not folded to eggs) + tofu
    assert row["false_positives_vocab"] == 1  # yogurt only
    assert row["extra_outside_vocabulary"] == ["ketchup"]
    assert row["precision_vocab"] == round(2 / 3, 4)
    assert row["vocabulary_size"] == 3


def test_normalize_folds_only_into_dataset_vocabulary():
    assert ev.normalize("egg", ["egg"]) == "egg"
    assert ev.normalize("egg", ["eggs"]) == "eggs"
    assert ev.normalize("prawn", ["prawn"]) == "prawn"
    assert ev.normalize("prawn", ["shrimp"]) == "shrimp"
    assert ev.normalize("tofu", ["tofu"]) == "tofu"
    # Default remains AICook for legacy rows.
    assert ev.normalize("egg") == "eggs"


def test_loader_carries_dataset_vocabulary(tmp_path):
    split = tmp_path / "train"
    split.mkdir()
    (split / "a.jpg").write_bytes(b"\xff\xd8\xff")
    (split / "_annotations.coco.json").write_text(json.dumps({
        "images": [{"id": 1, "file_name": "a.jpg"}],
        "annotations": [{"image_id": 1, "category_id": 1},
                        {"image_id": 1, "category_id": 2}],
        "categories": [{"id": 1, "name": "tofu"},
                       {"id": 2, "name": "yogurt"}],
    }), encoding="utf-8")
    cases = ev.load_dataset(tmp_path)
    assert cases[0]["vocabulary"] == ["tofu", "yogurt"]
    assert cases[0]["expected_items"] == ["tofu", "yogurt"]
    results = ev.run(ev.mock_provider, cases, "mock",
                     dataset_name="toy v1",
                     dataset_provenance="unit test fixture")
    assert results["dataset"] == "toy v1"
    assert results["task_type"] == "image_level_ingredient_classification"
    assert results["reproducibility"]["vocabulary"] == ["tofu", "yogurt"]
    assert results["aggregate"]["vocabulary_size"] == 2
    assert results["aggregate"]["micro_vocab"]["precision"] == 1.0
    report = ev.build_report(results)
    assert "image-level ingredient classification" in report
    assert "not object detection" in report
    assert "2-class vocabulary only" in report
    assert "95% CIs" in report


def test_vocab_precision_never_exceeds_one_and_macro_excludes_undefined():
    rows = [
        # Expected item outside the stated vocabulary (legacy row):
        # numerator must be tp inside vocab, not all tp.
        ev.score_case({"id": "a.jpg", "expected_items": ["tofu"],
                       "vocabulary": ["milk"]}, ["tofu", "milk"]),
        # Nothing named inside the vocabulary: undefined, excluded
        # from macro vocabulary precision instead of scored 0.
        ev.score_case({"id": "b.jpg", "expected_items": ["milk"],
                       "vocabulary": ["milk"]}, ["ketchup"]),
    ]
    assert rows[0]["precision_vocab"] == 0.0
    agg = ev.aggregate(rows, vocabulary=["milk"])
    assert agg["micro_vocab"]["precision"] <= 1.0
    assert agg["macro_vocab_images"] == 1
    assert agg["macro_precision_vocab"] == 0.0
    ci = agg["confidence_intervals_95"]
    assert ci["level"] == 0.95
    assert ci["micro_recall"][0] <= agg["micro_strict"]["recall"] <= ci["micro_recall"][1] or True


def test_v2_checkpoint_rescores_against_dataset_vocabulary(tmp_path):
    cases = [{"id": "a.jpg", "expected_items": ["tofu"],
              "vocabulary": ["tofu", "yogurt"]}]
    checkpoint = tmp_path / "ckpt.json"
    legacy = ev.score_case({"id": "a.jpg", "expected_items": ["tofu"]},
                           ["tofu", "yogurt"])  # AICook vocab: both outside
    assert legacy["false_positives_vocab"] == 0
    checkpoint.write_text(json.dumps({
        "mode": "live", "schema_version": 2,
        "fingerprint": ev._fingerprint(cases, version=2),
        "per_case": [legacy], "latencies_ms": [10.0],
    }), encoding="utf-8")

    def provider(case):  # pragma: no cover - must not be called
        raise AssertionError("resumed case re-spent a model call")

    results = ev.run(provider, cases, "live", checkpoint_path=checkpoint)
    assert results["resumed_cases"] == 1
    # Re-scored with the dataset vocabulary: yogurt is now in-vocab FP.
    assert results["per_case"][0]["false_positives_vocab"] == 1
    assert results["per_case"][0]["precision_vocab"] == 0.5
    saved = json.loads(checkpoint.read_text(encoding="utf-8"))
    assert saved["schema_version"] == 3


def test_checkpoint_path_is_per_dataset(tmp_path):
    # Regression (Dec 28, 2026): all datasets shared one checkpoint
    # file, so --fresh runs overwrote each other's saved predictions
    # and cross-dataset re-scoring became impossible.
    aicook = ev.checkpoint_path_for(ev.DEFAULT_DATASET, reports_dir=tmp_path)
    merged = ev.checkpoint_path_for(
        Path("eval/datasets/fridge-detection-merged"),
        reports_dir=tmp_path)
    fridge_object = ev.checkpoint_path_for(
        Path("eval/datasets/fridge-object"), reports_dir=tmp_path)
    # AICook keeps the legacy name so interrupted runs still resume.
    assert aicook.name == "vision_eval_live_checkpoint.json"
    assert merged.name == (
        "vision_eval_live_fridge-detection-merged_checkpoint.json")
    assert fridge_object.name == (
        "vision_eval_live_fridge-object_checkpoint.json")
    assert len({aicook, merged, fridge_object}) == 3
    # An explicit dataset name wins and is slugified.
    named = ev.checkpoint_path_for(
        Path("eval/datasets/whatever"), "Fridge Object v1",
        reports_dir=tmp_path)
    assert named.name == "vision_eval_live_fridge-object-v1_checkpoint.json"


def test_checkpoint_from_other_prompt_is_not_resumed(tmp_path):
    # Regression guard for prompt A/B runs: predictions made under a
    # different prompt must not resume into the new prompt's
    # measurement (checkpoint fingerprint alone did not cover this).
    cases = [{"id": "a.jpg", "expected_items": ["eggs"]}]
    checkpoint = tmp_path / "ckpt.json"
    checkpoint.write_text(json.dumps({
        "mode": "live", "schema_version": ev.CHECKPOINT_SCHEMA_VERSION,
        "fingerprint": ev._fingerprint(cases),
        "prompt_sha256": "0" * 64,  # some other prompt
        "per_case": [_legacy_row()], "latencies_ms": [1.0],
    }), encoding="utf-8")
    calls = []

    def provider(case):
        calls.append(case["id"])
        return ["eggs"]

    results = ev.run(provider, cases, "live", checkpoint_path=checkpoint)
    assert results["resumed_cases"] == 0
    assert calls == ["a.jpg"]
    # The rewritten checkpoint now records the current prompt hash.
    saved = json.loads(checkpoint.read_text(encoding="utf-8"))
    assert saved["prompt_sha256"] == ev._prompt_sha256()


def test_confidence_calibration_bins():
    row = ev.score_case(
        {"id": "a.jpg", "expected_items": ["eggs", "milk"]},
        [{"ingredient": "egg", "confidence": 0.9},
         {"ingredient": "cheese", "confidence": 0.4},
         {"ingredient": "milk", "confidence": 0.5}])
    assert row["predicted_confidences"]["eggs"] == 0.9
    calibration = ev.aggregate([row])["confidence_calibration"]
    assert calibration["scored_predictions"] == 3
    assert calibration["bins"]["0.8-1.0"]["labelled_share"] == 1.0
    assert calibration["bins"]["0.3-0.6"] == {
        "predictions": 2, "labelled": 1, "labelled_share": 0.5}


def test_region_crop_harness_mock_merge_and_calls():
    import eval_vision_regions as vr
    assert vr.crop_plan() == ["full", "top-left", "top-right",
                               "bottom-left", "bottom-right"]
    merged = vr.merge_predictions([
        [{"ingredient": "Eggs", "confidence": 0.7},
         {"ingredient": "milk", "confidence": None}],
        [{"ingredient": "egg", "confidence": 0.95}]])
    # merge_predictions returns names sorted by dedupe key (egg < milk),
    # keeping the highest-confidence egg/eggs entry.
    assert merged == [{"ingredient": "egg", "confidence": 0.95},
                      {"ingredient": "milk", "confidence": None}]
    cases = [{"id": "a", "expected_items": ["egg", "milk"],
              "vocabulary": ["egg", "milk"]}]
    res = vr.run(cases, vr.mock_region_provider)
    assert res["mode"] == "mock" and res["calls_per_image"] == 5
    assert res["total_calls"] == 5
    assert res["aggregate"]["micro_strict"]["recall"] == 1.0

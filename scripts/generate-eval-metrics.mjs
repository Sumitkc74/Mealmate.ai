#!/usr/bin/env node
/**
 * Generate client/src/data/evalMetrics.generated.json from the
 * checked-in evaluation report artifacts in ai-service/eval/reports/.
 *
 *   node scripts/generate-eval-metrics.mjs
 *   node scripts/generate-eval-metrics.mjs --reports-dir <dir> --out <file>
 *   node scripts/generate-eval-metrics.mjs --check
 *
 * The Evaluation page imports the generated JSON, so its numbers can
 * never drift from the report files by hand-editing. This script
 * never runs an evaluation and never invents a number: every field
 * it copies is required, type-checked and range-checked, and any
 * missing file or field fails the run with a plain message naming
 * the artifact and field. Re-run it after a new measured run lands
 * new report JSON; do not edit the generated file by hand.
 *
 * --check rebuilds the metrics from the source reports in memory
 * and compares them field by field with the generated file on disk
 * (--out, default client/src/data/evalMetrics.generated.json),
 * writing nothing. It exits 1 and names every differing field when
 * the generated file is stale or hand-edited, so CI (via the client
 * test suite) fails instead of shipping drifted numbers.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

function parseArgs(argv) {
  const args = {
    reportsDir: join(root, 'ai-service', 'eval', 'reports'),
    out: join(root, 'client', 'src', 'data', 'evalMetrics.generated.json'),
    check: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--reports-dir' && argv[i + 1]) args.reportsDir = argv[++i];
    else if (argv[i] === '--out' && argv[i + 1]) args.out = argv[++i];
    else if (argv[i] === '--check') args.check = true;
    else throw new Error(`Unknown argument: ${argv[i]}`);
  }
  return args;
}

const errors = [];

function fail(file, field, problem) {
  errors.push(`${file}: ${field} ${problem}`);
}

/** Read one required report artifact; record an error instead of guessing. */
function readReport(reportsDir, file) {
  const path = join(reportsDir, file);
  if (!existsSync(path)) {
    fail(file, '(file)', 'is missing — run the evaluation that produces it first');
    return null;
  }
  try {
    return JSON.parse(readFileSync(path, 'utf-8'));
  } catch (err) {
    fail(file, '(file)', `is not valid JSON (${err.message})`);
    return null;
  }
}

function get(obj, path) {
  return path.split('.').reduce((acc, key) => (acc == null ? undefined : acc[key]), obj);
}

/** Required finite number, optionally within [min, max]. */
function num(file, obj, path, { min = null, max = null, integer = false } = {}) {
  const value = get(obj, path);
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    fail(file, path, 'is missing or not a number');
    return null;
  }
  if (integer && !Number.isInteger(value)) fail(file, path, `must be a whole number, got ${value}`);
  if (min !== null && value < min) fail(file, path, `must be at least ${min}, got ${value}`);
  if (max !== null && value > max) fail(file, path, `must be at most ${max}, got ${value}`);
  return value;
}

/** Required rate in [0, 1] (precision, recall, hit rate, ...). */
const rate = (file, obj, path) => num(file, obj, path, { min: 0, max: 1 });
const count = (file, obj, path) => num(file, obj, path, { min: 0, integer: true });

function str(file, obj, path) {
  const value = get(obj, path);
  if (typeof value !== 'string' || value.trim() === '') {
    fail(file, path, 'is missing or not a non-empty string');
    return null;
  }
  return value;
}

function bool(file, obj, path) {
  const value = get(obj, path);
  if (typeof value !== 'boolean') {
    fail(file, path, 'is missing or not a boolean');
    return null;
  }
  return value;
}

/**
 * Version binding for one checked-in dataset/corpus file: its
 * repo-relative path plus the sha256 of its current bytes.
 * check-eval-gates.mjs recomputes the hash, so editing a dataset
 * (or hand-editing the recorded hash) fails the gates until the
 * affected evaluation is re-run and this file regenerated. The
 * dataset each report was scored on is the DATASET/CORPUS constant
 * in its eval script under ai-service/eval/ (run_ai_eval.py,
 * baseline_compare.py, eval_expanded.py, eval_variability.py,
 * eval_gemini_verifier.py, eval_gemini.py).
 */
function datasetBinding(repoRelativePath) {
  const path = join(root, repoRelativePath);
  if (!existsSync(path)) {
    fail(repoRelativePath, '(file)', 'is missing — cannot bind the benchmark to it');
    return { path: repoRelativePath, sha256: null };
  }
  return {
    path: repoRelativePath,
    sha256: createHash('sha256').update(readFileSync(path)).digest('hex'),
  };
}

function taskMetrics(file, report, task) {
  const base = `tasks.${task}`;
  if (!get(report, base) || typeof get(report, base) !== 'object') {
    fail(file, base, 'is missing');
    return null;
  }
  return {
    cases: count(file, report, `${base}.cases`),
    precisionAt5: rate(file, report, `${base}.precision_at_5`),
    precisionAt5CeilingNormalized: rate(
      file,
      report,
      `${base}.precision_at_5_ceiling_normalized`
    ),
    recallAt10: rate(file, report, `${base}.recall_at_10`),
    mrr: rate(file, report, `${base}.mrr`),
    hitAt5: rate(file, report, `${base}.hit_at_5`),
    medianLatencyMs: num(file, report, `${base}.median_latency_ms`, { min: 0 }),
  };
}

function rankerMetrics(file, report, base, prefix) {
  if (!get(report, base) || typeof get(report, base) !== 'object') {
    fail(file, base, 'is missing');
    return null;
  }
  return {
    precisionAt5: rate(file, report, `${base}.${prefix}`),
    hitAt5: rate(file, report, `${base}.hit_at_5`),
    mrr: rate(file, report, `${base}.mrr`),
    recallAt10: rate(file, report, `${base}.recall_at_10`),
  };
}

function build(reportsDir) {
  // --- Search / recommend / similar + safety (one measured run) ---
  const aiFile = 'ai_eval_results.json';
  const ai = readReport(reportsDir, aiFile);
  const tasks = ai
    ? {
        search: taskMetrics(aiFile, ai, 'search'),
        recommend: taskMetrics(aiFile, ai, 'recommend'),
        similar: taskMetrics(aiFile, ai, 'similar'),
      }
    : null;
  const safety = ai
    ? {
        dietaryCases: count(aiFile, ai, 'safety.dietary_cases'),
        allergenResultsChecked: count(aiFile, ai, 'safety.allergen_results_checked'),
        allergenViolations: count(aiFile, ai, 'safety.allergen_violations'),
        dietaryTagChecks: count(aiFile, ai, 'safety.dietary_tag_checks'),
        dietaryTagViolations: count(aiFile, ai, 'safety.dietary_tag_violations'),
      }
    : null;
  if (safety && safety.allergenViolations > safety.allergenResultsChecked) {
    fail(aiFile, 'safety.allergen_violations', 'cannot exceed allergen_results_checked');
  }
  if (safety && safety.dietaryTagViolations > safety.dietaryTagChecks) {
    fail(aiFile, 'safety.dietary_tag_violations', 'cannot exceed dietary_tag_checks');
  }
  const corpusSize = ai ? count(aiFile, ai, 'corpus_size') : null;

  // --- Ranker comparison (keyword vs semantic vs hybrid) ---
  const baselineFile = 'baseline_compare_results.json';
  const baseline = readReport(reportsDir, baselineFile);
  const rankers = baseline
    ? {
        queries: count(baselineFile, baseline, 'queries'),
        corpusRecipes: count(baselineFile, baseline, 'corpus_recipes'),
        keyword: rankerMetrics(baselineFile, baseline, 'rankers.keyword', 'p_at_5'),
        semantic: rankerMetrics(baselineFile, baseline, 'rankers.semantic', 'p_at_5'),
        hybridRrf: rankerMetrics(baselineFile, baseline, 'rankers.hybrid_rrf', 'p_at_5'),
      }
    : null;

  // --- Expanded live Gemini check ---
  const expandedFile = 'expanded_eval_live_results.json';
  const expandedRaw = readReport(reportsDir, expandedFile);
  let expanded = null;
  if (expandedRaw) {
    const kinds = ['chat_grounding', 'meal_plan', 'pantry_photo', 'recipe_generation'];
    const byKind = {};
    for (const kind of kinds) {
      byKind[kind] = {
        cases: count(expandedFile, expandedRaw, `by_kind.${kind}.cases`),
        passed: count(expandedFile, expandedRaw, `by_kind.${kind}.passed`),
      };
      if (byKind[kind].passed > byKind[kind].cases) {
        fail(expandedFile, `by_kind.${kind}.passed`, 'cannot exceed its cases');
      }
    }
    expanded = {
      runDate: str(expandedFile, expandedRaw, 'run_date'),
      cases: count(expandedFile, expandedRaw, 'cases'),
      passed: count(expandedFile, expandedRaw, 'passed'),
      medianLatencyMs: num(expandedFile, expandedRaw, 'median_latency_ms', { min: 0 }),
      byKind,
    };
    if (expanded.passed > expanded.cases) {
      fail(expandedFile, 'passed', 'cannot exceed cases');
    }
    const kindCases = kinds.reduce((sum, k) => sum + (byKind[k].cases ?? 0), 0);
    if (expanded.cases !== null && kindCases !== expanded.cases) {
      fail(expandedFile, 'by_kind', `case counts sum to ${kindCases}, not cases=${expanded.cases}`);
    }
  }

  // --- Pantry photo scanning on real photos ---
  const visionFile = 'vision_eval_live_results.json';
  const visionRaw = readReport(reportsDir, visionFile);
  const visionDataset = (base) =>
    get(visionRaw, base)
      ? {
          date: str(visionFile, visionRaw, `${base}.date`),
          images: count(visionFile, visionRaw, `${base}.images`),
          strictPrecision: rate(visionFile, visionRaw, `${base}.micro_strict.precision`),
          recall: rate(visionFile, visionRaw, `${base}.micro_strict.recall`),
          strictF1: rate(visionFile, visionRaw, `${base}.micro_strict.f1`),
          // Dec 29, 2026 fresh runs use each dataset's own vocabulary,
          // so vocabulary figures are valid and copied.
          vocabPrecision: rate(visionFile, visionRaw, `${base}.micro_vocab.precision`),
          vocabF1: rate(visionFile, visionRaw, `${base}.micro_vocab.f1`),
          classes: count(visionFile, visionRaw, `${base}.classes`),
          scorerBug: get(visionRaw, `${base}.scorer_bug`) === true,
        }
      : null;
  const vision = visionRaw
    ? {
        date: str(visionFile, visionRaw, 'date'),
        model: str(visionFile, visionRaw, 'model'),
        promptSha256: str(visionFile, visionRaw, 'prompt_sha256'),
        promptSourceSha256: str(visionFile, visionRaw, 'prompt_source_sha256'),
        scorerVersion: str(visionFile, visionRaw, 'scorer_version'),
        datasetManifest: visionRaw.dataset_manifest ?? null,
        images: count(visionFile, visionRaw, 'images'),
        strictPrecision: rate(visionFile, visionRaw, 'micro_strict.precision'),
        strictRecall: rate(visionFile, visionRaw, 'micro_strict.recall'),
        strictF1: rate(visionFile, visionRaw, 'micro_strict.f1'),
        counts: {
          truePositives: count(visionFile, visionRaw, 'counts.true_positives'),
          falsePositivesStrict: count(visionFile, visionRaw, 'counts.false_positives_strict'),
          falsePositivesVocab: count(visionFile, visionRaw, 'counts.false_positives_vocab'),
          falseNegatives: count(visionFile, visionRaw, 'counts.false_negatives'),
        },
        precision: rate(visionFile, visionRaw, 'micro_vocab.precision'),
        recall: rate(visionFile, visionRaw, 'micro_vocab.recall'),
        f1: rate(visionFile, visionRaw, 'micro_vocab.f1'),
        previous: {
          precision: rate(visionFile, visionRaw, 'previous_30_image_run.precision'),
          recall: rate(visionFile, visionRaw, 'previous_30_image_run.recall'),
          f1: rate(visionFile, visionRaw, 'previous_30_image_run.f1'),
        },
        classes: count(visionFile, visionRaw, 'classes'),
        // Latest comparable evidence: Dec 29, 2026 corrected-vocabulary
        // fresh runs on all three datasets (canonical prompt).
        fridgeMerged: visionDataset('fridge_detection_merged_run'),
        fridgeObject: visionDataset('fridge_object_run'),
        // Dec 30, 2026 recall-prompt A/B: measured and reverted, so
        // headline figures above stay the Dec 29 baseline prompt's.
        recallPromptAb: visionRaw.recall_prompt_ab_dec30
          ? {
              date: str(visionFile, visionRaw, 'recall_prompt_ab_dec30.date'),
              decision: str(visionFile, visionRaw, 'recall_prompt_ab_dec30.decision'),
              fridgeObjectStrictPrecision: rate(visionFile, visionRaw, 'recall_prompt_ab_dec30.fridge_object.micro_strict.precision'),
              fridgeObjectRecall: rate(visionFile, visionRaw, 'recall_prompt_ab_dec30.fridge_object.micro_strict.recall'),
              aicookStrictPrecision: rate(visionFile, visionRaw, 'recall_prompt_ab_dec30.aicook.micro_strict.precision'),
              aicookRecall: rate(visionFile, visionRaw, 'recall_prompt_ab_dec30.aicook.micro_strict.recall'),
            }
          : null,
        canonicalFridgeObject: visionRaw.canonical_name_prompt_rerun
          ? {
              date: str(visionFile, visionRaw, 'canonical_name_prompt_rerun.date'),
              images: count(
                visionFile,
                visionRaw,
                'canonical_name_prompt_rerun.fridge_object.images'
              ),
              strictPrecision: rate(
                visionFile,
                visionRaw,
                'canonical_name_prompt_rerun.fridge_object.micro_strict.precision'
              ),
              recall: rate(
                visionFile,
                visionRaw,
                'canonical_name_prompt_rerun.fridge_object.micro_strict.recall'
              ),
              strictF1: rate(
                visionFile,
                visionRaw,
                'canonical_name_prompt_rerun.fridge_object.micro_strict.f1'
              ),
              vocabPrecision: rate(visionFile, visionRaw, 'canonical_name_prompt_rerun.fridge_object.micro_vocab.precision'),
              scorerBug:
                get(
                  visionRaw,
                  'canonical_name_prompt_rerun.fridge_object.scorer_bug'
                ) === true,
              aicookCompleted: count(
                visionFile,
                visionRaw,
                'canonical_name_prompt_rerun.aicook.completed'
              ),
              aicookPlanned: count(
                visionFile,
                visionRaw,
                'canonical_name_prompt_rerun.aicook.planned'
              ),
            }
          : null,
      }
    : null;
  if (vision && vision.precision !== null && vision.recall !== null && vision.f1 !== null) {
    const harmonic =
      vision.precision + vision.recall === 0
        ? 0
        : (2 * vision.precision * vision.recall) / (vision.precision + vision.recall);
    if (Math.abs(harmonic - vision.f1) > 0.01) {
      fail(visionFile, 'micro_vocab.f1', `does not match precision/recall (expected about ${harmonic.toFixed(4)})`);
    }
  }

  // --- Human rating check ---
  const humanFile = 'human_eval_results.json';
  const humanRaw = readReport(reportsDir, humanFile);
  const human = humanRaw
    ? {
        date: str(humanFile, humanRaw, 'date'),
        ratedRows: count(humanFile, humanRaw, 'rated_rows'),
        cases: count(humanFile, humanRaw, 'cases'),
        raters: count(humanFile, humanRaw, 'raters'),
        agreementCount: count(humanFile, humanRaw, 'agreement_count'),
        agreement: rate(humanFile, humanRaw, 'agreement'),
        cohenKappa: num(humanFile, humanRaw, 'cohen_kappa', { min: -1, max: 1 }),
        humanPrecisionAt5: rate(humanFile, humanRaw, 'human_precision_at_5'),
      }
    : null;
  if (human && human.agreementCount > human.ratedRows) {
    fail(humanFile, 'agreement_count', 'cannot exceed rated_rows');
  }

  // --- Independent human rating (Dec 30, 2026, Binish Kunwar) ---
  const independentHumanFile = 'independent_human_eval_results.json';
  const independentHumanRaw = readReport(reportsDir, independentHumanFile);
  const independentHuman = independentHumanRaw
    ? {
        evaluator: str(independentHumanFile, independentHumanRaw, 'evaluator'),
        date: str(independentHumanFile, independentHumanRaw, 'date'),
        ratedRows: count(independentHumanFile, independentHumanRaw, 'rated_rows'),
        totalRows: count(independentHumanFile, independentHumanRaw, 'total_rows'),
        queries: count(independentHumanFile, independentHumanRaw, 'queries'),
        agreementCount: count(independentHumanFile, independentHumanRaw, 'agreement_count'),
        agreement: rate(independentHumanFile, independentHumanRaw, 'agreement_with_expected_labels'),
        cohenKappa: num(independentHumanFile, independentHumanRaw, 'cohen_kappa_vs_expected', { min: -1, max: 1 }),
        precisionAt5: rate(independentHumanFile, independentHumanRaw, 'independent_precision_at_5'),
        authorOverlapRows: count(independentHumanFile, independentHumanRaw, 'author_overlap_rows'),
        authorOverlapAgreementCount: count(independentHumanFile, independentHumanRaw, 'author_overlap_agreement_count'),
        agreementWithAuthor: rate(independentHumanFile, independentHumanRaw, 'agreement_with_author_on_overlap'),
        cohenKappaVsAuthor: num(independentHumanFile, independentHumanRaw, 'cohen_kappa_vs_author_on_overlap', { min: -1, max: 1 }),
      }
    : null;
  if (
    independentHuman &&
    (independentHuman.agreementCount > independentHuman.ratedRows ||
      independentHuman.authorOverlapAgreementCount > independentHuman.authorOverlapRows)
  ) {
    fail(independentHumanFile, 'agreement_count', 'cannot exceed rated rows');
  }

  // --- Small Gemini grounding check ---
  const geminiFile = 'gemini_eval_results.json';
  const geminiRaw = readReport(reportsDir, geminiFile);
  const gemini = geminiRaw
    ? {
        runDate: str(geminiFile, geminiRaw, 'run_date'),
        model: str(geminiFile, geminiRaw, 'model_env'),
        callsMade: count(geminiFile, geminiRaw, 'calls_made'),
        meanGroundedness: rate(geminiFile, geminiRaw, 'metrics.mean_groundedness'),
        hallucinatedDishNames: count(geminiFile, geminiRaw, 'metrics.hallucinated_dish_names'),
        unsafeRecommendations: count(geminiFile, geminiRaw, 'metrics.unsafe_recommendations'),
        medianLatencyMs: num(geminiFile, geminiRaw, 'metrics.median_latency_ms', { min: 0 }),
      }
    : null;

  // --- Latest live verifier + repeated-run variability ---
  // Only the nested live_run summaries are copied; the top level of
  // those files is a mock harness validation and must never surface
  // on the dashboard as a model result.
  const verifierFile = 'gemini_verifier_eval_results.json';
  const verifierRaw = readReport(reportsDir, verifierFile);
  const verifier = verifierRaw?.live_run
    ? {
        runDate: str(verifierFile, verifierRaw, 'live_run.run_date'),
        cases: count(verifierFile, verifierRaw, 'live_run.cases_evaluated'),
        casesTotal: count(verifierFile, verifierRaw, 'live_run.cases_total'),
        geminiCalls: count(verifierFile, verifierRaw, 'live_run.gemini_calls'),
        tp: count(verifierFile, verifierRaw, 'live_run.flag_overall.tp'),
        fp: count(verifierFile, verifierRaw, 'live_run.flag_overall.fp'),
        fn: count(verifierFile, verifierRaw, 'live_run.flag_overall.fn'),
        precision: rate(verifierFile, verifierRaw, 'live_run.flag_overall.precision'),
        recall: rate(verifierFile, verifierRaw, 'live_run.flag_overall.recall'),
      }
    : null;
  const variabilityFile = 'variability_eval_results.json';
  const variabilityRaw = readReport(reportsDir, variabilityFile);
  const variability = variabilityRaw?.live_run
    ? {
        runDate: str(variabilityFile, variabilityRaw, 'live_run.run_date'),
        repeats: count(variabilityFile, variabilityRaw, 'live_run.repeats_completed'),
        casesPerRepeat: count(
          variabilityFile,
          variabilityRaw,
          'live_run.cases_per_repeat'
        ),
        calls: count(variabilityFile, variabilityRaw, 'live_run.calls_made'),
        passedPerRepeat: get(variabilityRaw, 'live_run.passed_per_repeat'),
        meanPassRate: rate(variabilityFile, variabilityRaw, 'live_run.pass_rate_mean'),
        stdev: num(variabilityFile, variabilityRaw, 'live_run.pass_rate_stdev', {
          min: 0,
        }),
        flippingCases: count(
          variabilityFile,
          variabilityRaw,
          'live_run.flipping_cases'
        ),
        unanimousFail: get(variabilityRaw, 'live_run.unanimous_fail'),
      }
    : null;
  if (
    variability &&
    (!Array.isArray(variability.passedPerRepeat) ||
      !Array.isArray(variability.unanimousFail))
  ) {
    fail(variabilityFile, 'live_run', 'passed_per_repeat/unanimous_fail must be arrays');
  }

  // --- Version bindings (model/config/dataset/scorer provenance) ---
  // Copied from the source reports where they record it; dataset
  // hashes are computed from the checked-in dataset files above.
  // Fields a report does not record (e.g. the expanded run's model)
  // are left out rather than invented — the gate pins what exists.
  const aiDataset = datasetBinding('ai-service/eval/datasets/ai_eval_dataset.json');
  const corpus = datasetBinding('ai-service/eval/datasets/corpus_expanded.json');
  const expandedDataset = datasetBinding('ai-service/eval/datasets/expanded_eval_cases.json');
  const verifierDataset = datasetBinding('ai-service/eval/datasets/verifier_cases.json');
  const bindings = {
    search: {
      dataset: ai ? str(aiFile, ai, 'dataset') : null,
      datasetFile: aiDataset,
      corpusFile: corpus,
    },
    rankers: {
      datasetFile: aiDataset,
      corpusFile: corpus,
      statistics: baseline
        ? {
            seed: count(baselineFile, baseline, 'statistics.seed'),
            bootstrapResamples: count(baselineFile, baseline, 'statistics.bootstrap_resamples'),
            permutations: count(baselineFile, baseline, 'statistics.permutations'),
          }
        : null,
    },
    expanded: expandedRaw
      ? {
          mode: str(expandedFile, expandedRaw, 'mode'),
          status: str(expandedFile, expandedRaw, 'status'),
          commit: str(expandedFile, expandedRaw, 'commit'),
          datasetFile: expandedDataset,
        }
      : null,
    vision: visionRaw
      ? {
          dataset: str(visionFile, visionRaw, 'dataset'),
          fridgeMergedDataset: str(visionFile, visionRaw, 'fridge_detection_merged_run.dataset'),
          fridgeObjectDataset: str(visionFile, visionRaw, 'fridge_object_run.dataset'),
        }
      : null,
    independentHuman: independentHumanRaw
      ? {
          independentOfAuthor: bool(independentHumanFile, independentHumanRaw, 'independent_of_author'),
          blind: bool(independentHumanFile, independentHumanRaw, 'blind'),
          complete: bool(independentHumanFile, independentHumanRaw, 'complete'),
          coverage: rate(independentHumanFile, independentHumanRaw, 'coverage'),
          raters: count(independentHumanFile, independentHumanRaw, 'raters'),
          ratedCsv: str(independentHumanFile, independentHumanRaw, 'rated_csv'),
        }
      : null,
    gemini: geminiRaw
      ? {
          status: str(geminiFile, geminiRaw, 'status'),
          temperature: num(geminiFile, geminiRaw, 'temperature', { min: 0 }),
          maxCallsCap: count(geminiFile, geminiRaw, 'max_calls_cap'),
          corpusFile: corpus,
        }
      : null,
    verifier: verifierRaw?.live_run
      ? {
          mode: str(verifierFile, verifierRaw, 'live_run.mode'),
          commit: str(verifierFile, verifierRaw, 'live_run.commit'),
          command: str(verifierFile, verifierRaw, 'live_run.command'),
          aiUnavailableCases: count(verifierFile, verifierRaw, 'live_run.ai_unavailable_cases'),
          datasetFile: verifierDataset,
        }
      : null,
    variability: variabilityRaw?.live_run
      ? {
          mode: str(variabilityFile, variabilityRaw, 'live_run.mode'),
          status: str(variabilityFile, variabilityRaw, 'live_run.status'),
          commit: str(variabilityFile, variabilityRaw, 'live_run.commit'),
          command: str(variabilityFile, variabilityRaw, 'live_run.command'),
          repeatsRequested: count(variabilityFile, variabilityRaw, 'live_run.repeats_requested'),
          datasetFile: expandedDataset,
        }
      : null,
  };

  return {
    generatedBy: 'scripts/generate-eval-metrics.mjs',
    sourceReports: [
      'ai-service/eval/reports/ai_eval_results.json',
      'ai-service/eval/reports/baseline_compare_results.json',
      'ai-service/eval/reports/expanded_eval_live_results.json',
      'ai-service/eval/reports/vision_eval_live_results.json',
      'ai-service/eval/reports/human_eval_results.json',
      'ai-service/eval/reports/independent_human_eval_results.json',
      'ai-service/eval/reports/gemini_eval_results.json',
      'ai-service/eval/reports/gemini_verifier_eval_results.json',
      'ai-service/eval/reports/variability_eval_results.json',
    ],
    corpusSize,
    tasks,
    safety,
    rankers,
    expanded,
    vision,
    human,
    independentHuman,
    gemini,
    verifier,
    variability,
    bindings,
  };
}

/** Leaf-by-leaf differences between the rebuilt metrics and the file. */
function diffPaths(expected, actual, path, diffs) {
  if (Object.is(expected, actual)) return;
  const bothObjects =
    expected !== null && actual !== null &&
    typeof expected === 'object' && typeof actual === 'object';
  if (!bothObjects) {
    diffs.push(
      `${path}: generated file has ${JSON.stringify(actual)}, ` +
        `source reports give ${JSON.stringify(expected)}`
    );
    return;
  }
  const keys = new Set([...Object.keys(expected), ...Object.keys(actual)]);
  for (const key of keys) {
    diffPaths(expected[key], actual[key], path ? `${path}.${key}` : key, diffs);
  }
}

function main() {
  const { reportsDir, out, check } = parseArgs(process.argv.slice(2));
  const data = build(reportsDir);
  if (errors.length > 0) {
    console.error('Eval metrics NOT generated — report artifacts are incomplete:');
    for (const error of errors) console.error(`  - ${error}`);
    process.exit(1);
  }
  if (check) {
    if (!existsSync(out)) {
      console.error(
        `Eval metrics check FAILED — ${out} is missing. ` +
          'Run: node scripts/generate-eval-metrics.mjs'
      );
      process.exit(1);
    }
    let onDisk;
    try {
      onDisk = JSON.parse(readFileSync(out, 'utf-8'));
    } catch (err) {
      console.error(`Eval metrics check FAILED — ${out} is not valid JSON (${err.message}).`);
      process.exit(1);
    }
    const diffs = [];
    diffPaths(data, onDisk, '', diffs);
    if (diffs.length > 0) {
      console.error(
        'Eval metrics check FAILED — the generated file does not match ' +
          'the source reports (stale or hand-edited):'
      );
      for (const diff of diffs) console.error(`  - ${diff}`);
      console.error('Run: node scripts/generate-eval-metrics.mjs');
      process.exit(1);
    }
    console.log(
      `Eval metrics check passed — ${out} matches all ` +
        `${data.sourceReports.length} source report artifacts.`
    );
    return;
  }
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, `${JSON.stringify(data, null, 2)}\n`);
  console.log(`Wrote ${out} from ${data.sourceReports.length} report artifacts.`);
}

main();

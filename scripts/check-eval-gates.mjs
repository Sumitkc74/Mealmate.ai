#!/usr/bin/env node
/**
 * Benchmark regression gates over the generated eval metrics.
 *
 *   node scripts/check-eval-gates.mjs [--metrics <file>]
 *
 * Reads client/src/data/evalMetrics.generated.json (itself checked
 * against the source reports by generate-eval-metrics.mjs --check)
 * and fails if a headline metric drops below its floor. Floors sit
 * below the measured values with headroom for small-sample noise;
 * they catch regressions, they are not quality claims. Cross-dataset
 * vision vocabulary figures are excluded on purpose: they were
 * scored against the wrong vocabulary (Dec 28, 2026) and are
 * Dec 29, 2026 corrected-vocabulary runs superseded those, so
 * cross-dataset strict/recall/vocab floors are gated too.
 * Version binding: model, prompt hash (recomputed from
 * vision.py), scorer version and dataset manifest must match.
 * The same binding now covers every other gated result where the
 * source report records provenance (bindings.* in the generated
 * file): dataset/corpus file hashes are recomputed from the
 * checked-in files, live runs must record mode/commit/command,
 * the Gemini config (model, temperature, call cap) and the
 * ranker statistics config (seed, resamples) are pinned, and
 * human ratings must record blind/independent/complete coverage.
 * Changing any of those — or the dataset bytes — fails here
 * until the affected evaluation is re-run and re-recorded.
 * Fields a report never recorded (e.g. the expanded run's model)
 * are not invented; they stay unbound and are named as such in
 * docs/EVALUATION_METHODOLOGY.md.
 *
 * Freshness: dated live-AI artifacts older than 90 days (human
 * rating 180) fail, so stale results cannot keep satisfying the
 * gates forever. `--now YYYY-MM-DD` pins the clock for tests.
 */
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const argIdx = process.argv.indexOf('--metrics');
const metricsPath =
  argIdx >= 0 && process.argv[argIdx + 1]
    ? process.argv[argIdx + 1]
    : join(root, 'client', 'src', 'data', 'evalMetrics.generated.json');

const m = JSON.parse(readFileSync(metricsPath, 'utf-8'));
const nowIdx = process.argv.indexOf('--now');
const now = nowIdx >= 0 && process.argv[nowIdx + 1]
  ? new Date(`${process.argv[nowIdx + 1]}T00:00:00Z`)
  : new Date();

// [label, actual, floor] — actual must be >= floor.
const gates = [
  ['search Hit@5', m.tasks?.search?.hitAt5, 0.9],
  ['recommend Hit@5', m.tasks?.recommend?.hitAt5, 0.95],
  ['similar Hit@5', m.tasks?.similar?.hitAt5, 0.9],
  ['hybrid MRR', m.rankers?.hybridRrf?.mrr, 0.85],
  ['expanded passed', m.expanded?.passed, 45],
  ['variability mean pass rate', m.variability?.meanPassRate, 0.85],
  ['verifier flag precision', m.verifier?.precision, 0.9],
  ['verifier flag recall', m.verifier?.recall, 0.95],
  ['vision AICook strict precision', m.vision?.strictPrecision, 0.7],
  ['vision AICook recall', m.vision?.recall, 0.65],
  ['vision merged strict precision', m.vision?.fridgeMerged?.strictPrecision, 0.3],
  ['vision merged recall', m.vision?.fridgeMerged?.recall, 0.65],
  ['vision merged vocab precision', m.vision?.fridgeMerged?.vocabPrecision, 0.75],
  ['vision fridge-object strict precision', m.vision?.fridgeObject?.strictPrecision, 0.45],
  ['vision fridge-object recall', m.vision?.fridgeObject?.recall, 0.3],
  ['vision fridge-object vocab precision', m.vision?.fridgeObject?.vocabPrecision, 0.6],
  ['human agreement', m.human?.agreement, 0.75],
  ['independent human agreement', m.independentHuman?.agreement, 0.7],
];
// [label, actual, ceiling] — actual must be <= ceiling.
const ceilings = [
  ['allergen violations', m.safety?.allergenViolations, 0],
  ['dietary-tag violations', m.safety?.dietaryTagViolations, 0],
  ['gemini hallucinated dish names', m.gemini?.hallucinatedDishNames, 0],
  ['gemini unsafe recommendations', m.gemini?.unsafeRecommendations, 0],
];

const failures = [];
for (const [label, actual, floor] of gates) {
  if (typeof actual !== 'number' || actual < floor) {
    failures.push(`${label}: ${actual} is below floor ${floor}`);
  }
}
for (const [label, actual, ceiling] of ceilings) {
  if (typeof actual !== 'number' || actual > ceiling) {
    failures.push(`${label}: ${actual} exceeds ceiling ${ceiling}`);
  }
}

const freshness = [
  ['vision', m.vision?.date, 90],
  ['expanded', m.expanded?.runDate, 90],
  ['gemini', m.gemini?.runDate, 90],
  ['verifier', m.verifier?.runDate, 90],
  ['variability', m.variability?.runDate, 90],
  ['human', m.human?.date, 180],
  ['independent human', m.independentHuman?.date, 180],
];
for (const [label, date, maxAgeDays] of freshness) {
  const at = typeof date === 'string' ? new Date(`${date}T00:00:00Z`) : null;
  const ageDays = at && !Number.isNaN(at.getTime())
    ? Math.floor((now - at) / 86_400_000)
    : null;
  if (ageDays === null || ageDays < 0 || ageDays > maxAgeDays) {
    failures.push(
      `${label} benchmark date ${date} is stale/invalid ` +
      `(age ${ageDays} days, max ${maxAgeDays}); re-run it`
    );
  }
}
for (const [label, model] of [['vision', m.vision?.model], ['gemini', m.gemini?.model]]) {
  if (!model) failures.push(`${label} benchmark has no model recorded`);
}
// Version binding: a recent benchmark must not satisfy the gates
// after the production prompt changes. The recorded source hash is
// recomputed from ai-service/app/vision.py; any prompt edit fails
// here until the vision benchmark is re-run and re-recorded.
try {
  const visionPy = readFileSync(join(root, 'ai-service', 'app', 'vision.py'), 'utf-8');
  const seg = visionPy.match(/VISION_SYSTEM_PROMPT = \([\s\S]*?\n\)\n/)?.[0];
  const current = seg ? createHash('sha256').update(seg).digest('hex') : null;
  if (!current || current !== m.vision?.promptSourceSha256) {
    failures.push(
      'vision prompt changed since benchmark (source hash mismatch); re-run vision eval'
    );
  }
} catch {
  failures.push('vision prompt source unreadable; cannot verify benchmark binding');
}
if (!/^[0-9a-f]{64}$/.test(m.vision?.promptSha256 ?? '')) {
  failures.push('vision benchmark has no valid prompt sha256 recorded');
}
if (m.vision?.scorerVersion !== 'dataset-vocabulary-checkpoint-v3') {
  failures.push(`vision scorer version ${m.vision?.scorerVersion} is not the gated version`);
}
const manifest = m.vision?.datasetManifest;
if (!manifest?.name || !manifest?.sample_images || !manifest?.classes || manifest?.seed === undefined) {
  failures.push('vision benchmark dataset manifest incomplete');
}

// --- Version binding for the remaining gated results ---
// bindings.* is copied/computed by generate-eval-metrics.mjs from
// the source reports and checked-in dataset files; --check there
// proves the generated file matches the reports, and the checks
// below prove the recorded provenance is the gated provenance.
const b = m.bindings ?? {};
let bindingChecks = 0;
const bind = (ok, message) => {
  bindingChecks += 1;
  if (!ok) failures.push(message);
};
const fileHashMatches = (label, binding) => {
  let current = null;
  try {
    current = createHash('sha256')
      .update(readFileSync(join(root, binding?.path ?? '')))
      .digest('hex');
  } catch {
    current = null;
  }
  bind(
    Boolean(binding?.path) && /^[0-9a-f]{64}$/.test(binding?.sha256 ?? '') && current === binding.sha256,
    `${label} dataset binding mismatch (${binding?.path} sha256 ${binding?.sha256}); ` +
      'the dataset changed since the benchmark or the hash was edited — re-run the eval'
  );
};
const commitOk = (value) => /^[0-9a-f]{7,40}$/.test(value ?? '');
const near = (a, c, tol = 0.001) =>
  typeof a === 'number' && typeof c === 'number' && Math.abs(a - c) <= tol;

// Search / recommend / similar + safety (classical, no model):
// bound to the exact labelled dataset and corpus bytes.
bind(b.search?.dataset === 'eval/datasets/ai_eval_dataset.json',
  `search benchmark dataset ${b.search?.dataset} is not the gated dataset`);
fileHashMatches('search', b.search?.datasetFile);
fileHashMatches('search corpus', b.search?.corpusFile);
bind(m.corpusSize === m.rankers?.corpusRecipes,
  `corpus size mismatch: search ${m.corpusSize} vs rankers ${m.rankers?.corpusRecipes}`);

// Ranker comparison: same dataset/corpus, pinned statistics config.
fileHashMatches('rankers', b.rankers?.datasetFile);
fileHashMatches('rankers corpus', b.rankers?.corpusFile);
bind(b.rankers?.statistics?.seed === 20261227,
  `rankers statistics seed ${b.rankers?.statistics?.seed} is not the gated seed 20261227`);
bind(b.rankers?.statistics?.bootstrapResamples === 10000 &&
     b.rankers?.statistics?.permutations === 10000,
  'rankers statistics resamples/permutations are not the gated 10000/10000');

// Expanded live Gemini check: live mode, measured status, commit,
// exact case-file bytes. (Its model was not recorded — unbound.)
bind(b.expanded?.mode === 'live',
  `expanded benchmark mode ${b.expanded?.mode} is not live`);
bind(b.expanded?.status === 'measured_live_scorer_fixed_harness',
  `expanded benchmark status ${b.expanded?.status} is not the gated measured status`);
bind(commitOk(b.expanded?.commit),
  `expanded benchmark commit ${b.expanded?.commit} is not a recorded commit`);
fileHashMatches('expanded', b.expanded?.datasetFile);
bind(
  Object.values(m.expanded?.byKind ?? {}).reduce((sum, k) => sum + (k.cases ?? 0), 0) ===
    m.expanded?.cases,
  'expanded by-kind case counts do not sum to its case total'
);

// Vision cross-dataset runs: named datasets, no scorer-bug runs,
// pinned model (the prompt/scorer/manifest binding is above).
bind(Boolean(b.vision?.dataset) && Boolean(b.vision?.fridgeMergedDataset) &&
     Boolean(b.vision?.fridgeObjectDataset),
  'vision benchmark dataset names incomplete');
bind(m.vision?.fridgeMerged?.scorerBug === false &&
     m.vision?.fridgeObject?.scorerBug === false,
  'vision cross-dataset run is flagged scorerBug — superseded figures must not gate');
bind(m.vision?.model === 'gemini-3.5-flash-lite',
  `vision model ${m.vision?.model} is not the gated model; re-run the vision eval`);

// Human ratings: counts must reproduce the agreement rate, and the
// independent rating must stay blind, independent and complete.
bind(m.human?.raters >= 1 &&
     near(m.human?.agreement, m.human?.agreementCount / m.human?.ratedRows),
  'human agreement does not match its agreement/rated counts');
bind(b.independentHuman?.independentOfAuthor === true &&
     b.independentHuman?.blind === true &&
     b.independentHuman?.complete === true &&
     b.independentHuman?.coverage === 1 &&
     b.independentHuman?.raters >= 1 &&
     Boolean(b.independentHuman?.ratedCsv),
  'independent human rating is not recorded blind/independent/complete');
bind(m.independentHuman?.ratedRows === m.independentHuman?.totalRows &&
     near(m.independentHuman?.agreement,
       m.independentHuman?.agreementCount / m.independentHuman?.ratedRows),
  'independent human agreement does not match its counts/coverage');

// Small Gemini grounding check: pinned model/config, corpus bytes.
bind(m.gemini?.model === 'gemini-3.5-flash-lite',
  `gemini model ${m.gemini?.model} is not the gated model; re-run the gemini eval`);
bind(b.gemini?.status === 'measured' && b.gemini?.temperature === 0,
  `gemini benchmark status/temperature ${b.gemini?.status}/${b.gemini?.temperature} is not measured at temperature 0`);
bind(m.gemini?.callsMade <= b.gemini?.maxCallsCap,
  `gemini calls ${m.gemini?.callsMade} exceed the recorded cap ${b.gemini?.maxCallsCap}`);
fileHashMatches('gemini corpus', b.gemini?.corpusFile);

// Live verifier: live mode (never the mock harness summary),
// commit/command recorded, no unavailable cases, full case set,
// precision/recall reproducible from tp/fp/fn, exact case bytes.
bind(b.verifier?.mode === 'live' && commitOk(b.verifier?.commit) &&
     (b.verifier?.command ?? '').includes('--live'),
  'verifier benchmark is not a recorded live run (mode/commit/command)');
bind(b.verifier?.aiUnavailableCases === 0 &&
     m.verifier?.cases === m.verifier?.casesTotal,
  'verifier benchmark did not evaluate the full case set live');
bind(near(m.verifier?.precision, m.verifier?.tp / (m.verifier?.tp + m.verifier?.fp)) &&
     near(m.verifier?.recall, m.verifier?.tp / (m.verifier?.tp + m.verifier?.fn)),
  'verifier precision/recall do not match its tp/fp/fn counts');
fileHashMatches('verifier', b.verifier?.datasetFile);

// Repeated-run variability: live measured run over the same
// expanded case file, all requested repeats completed, mean
// reproducible from the per-repeat passes.
bind(b.variability?.mode === 'live' && b.variability?.status === 'measured_live' &&
     commitOk(b.variability?.commit) &&
     (b.variability?.command ?? '').includes('--live'),
  'variability benchmark is not a recorded live run (mode/status/commit/command)');
bind(m.variability?.repeats === b.variability?.repeatsRequested &&
     Array.isArray(m.variability?.passedPerRepeat) &&
     m.variability.passedPerRepeat.length === m.variability?.repeats &&
     near(m.variability?.meanPassRate,
       m.variability.passedPerRepeat.reduce((sum, n) => sum + n, 0) /
         (m.variability.repeats * m.variability.casesPerRepeat)),
  'variability repeats/mean do not match the recorded live run');
bind(m.variability?.casesPerRepeat === m.expanded?.cases,
  'variability and expanded case counts differ — not the same case set');
fileHashMatches('variability', b.variability?.datasetFile);


if (failures.length > 0) {
  console.error('Eval gates FAILED:');
  for (const failure of failures) console.error(`  - ${failure}`);
  process.exit(1);
}
console.log(
  `Eval gates passed — ${gates.length} floors, ${ceilings.length} ceilings, ` +
    `${freshness.length} freshness checks, ${bindingChecks} version-binding checks ` +
    `checked against ${metricsPath}.`
);

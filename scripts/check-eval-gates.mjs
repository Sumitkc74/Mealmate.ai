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

if (failures.length > 0) {
  console.error('Eval gates FAILED:');
  for (const failure of failures) console.error(`  - ${failure}`);
  process.exit(1);
}
console.log(
  `Eval gates passed — ${gates.length} floors, ${ceilings.length} ceilings, ` +
    `${freshness.length} freshness checks ` +
    `checked against ${metricsPath}.`
);

#!/usr/bin/env node
/**
 * Regenerate docs/METRICS.md from artifacts that already exist:
 * coverage summaries (when a coverage run has produced them), the
 * checked-in AI eval result JSONs, and test-file counts. It never
 * runs tests, calls a model, or invents a number: a missing
 * artifact is reported as missing with the command that produces it.
 *
 *   node scripts/metrics-summary.mjs            # write docs/METRICS.md
 *   node scripts/metrics-summary.mjs --stdout   # print instead
 */
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

function readJson(rel) {
  const path = join(root, rel);
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, 'utf-8'));
  } catch {
    return null;
  }
}

function countFiles(relDir, pattern) {
  const dir = join(root, relDir);
  if (!existsSync(dir)) return 0;
  return readdirSync(dir).filter((name) => pattern.test(name)).length;
}

function coverageRow(label, rel, command) {
  const summary = readJson(rel);
  const total = summary?.total;
  if (!total) {
    return `| ${label} | not measured in this checkout | run \`${command}\` |`;
  }
  const pct = (key) =>
    typeof total[key]?.pct === 'number' ? `${total[key].pct}%` : '—';
  return (
    `| ${label} | lines ${pct('lines')}, statements ${pct('statements')}, ` +
    `functions ${pct('functions')}, branches ${pct('branches')} | \`${rel}\` |`
  );
}

function evalSection(title, rel, keys) {
  const data = readJson(rel);
  if (!data) return `### ${title}\n\nNo artifact at \`${rel}\`.\n`;
  const rows = keys
    .filter((key) => data[key] !== undefined)
    .map((key) => `| ${key} | ${data[key]} |`)
    .join('\n');
  const date = data.run_date ?? data.date ?? 'undated';
  return `### ${title} (${date})\n\nSource: \`${rel}\`.\n\n| Metric | Value |\n| --- | --- |\n${rows}\n`;
}

const today = new Date().toISOString().slice(0, 10);
const clientTests = countFiles('client/src/__tests__', /\.test\.tsx?$/);
const serverTests = countFiles('server/src/__tests__', /\.test\.ts$/);
const aiTests = countFiles('ai-service/tests', /^test_.*\.py$/);

const seedCounts = ['libraryRecipes.json', 'libraryRecipes2.json', 'libraryRecipes3.json'].map(
  (name) => {
    const data = readJson(`server/src/scripts/${name}`);
    return Array.isArray(data) ? data.length : 0;
  }
);
const seedTotal = seedCounts.reduce((a, b) => a + b, 0);

const out = `# MealMate metrics summary

Generated ${today} by \`node scripts/metrics-summary.mjs\` from
checked-in artifacts only. Numbers below are copied from those
artifacts, not re-measured; a row that says "not measured" means the
artifact is absent in this checkout, with the command that makes it.
The dated coverage snapshot quoted in the README/About page stays
the human-verified figure until a fresh coverage run replaces it.

## Test files present

| Layer | Test files |
| --- | --- |
| Client (Vitest) | ${clientTests} |
| Server (Jest) | ${serverTests} |
| AI service (pytest) | ${aiTests} |

## Coverage artifacts

| Layer | Coverage | Source |
| --- | --- | --- |
${coverageRow('Client', 'client/coverage/coverage-summary.json', 'cd client && npm run test:coverage')}
${coverageRow('Server', 'server/coverage/coverage-summary.json', 'cd server && npm run test:coverage')}
${coverageRow('AI service', 'ai-service/coverage.json', 'cd ai-service && pytest --cov=app --cov-branch --cov-report=json')}

## Seed library

Curated seed recipes in \`server/src/scripts/libraryRecipes*.json\`:
${seedTotal} total (${seedCounts.join(' + ')}), validated by
\`server/src/__tests__/seedLibraryRecipes.test.ts\` (dietary tags vs
ingredients, nutrition plausibility, duplicates, image credits).
The live library additionally holds older recipes that predate the
seed files, so the live count is higher than the seed count.

## AI evaluation artifacts

${evalSection('RAG eval', 'ai-service/eval/reports/rag_eval_results.json', [
  'benchmark_scenarios_count',
  'mean_context_precision',
  'mean_allergen_safety',
  'mean_groundedness',
  'scenarios_with_hallucinated_titles',
  'p50_latency_ms',
  'p95_latency_ms',
])}
${evalSection('Gemini eval', 'ai-service/eval/reports/gemini_eval_results.json', [
  'status',
  'model_env',
  'calls_made',
  'max_calls_cap',
])}
${evalSection('Human eval (single rater)', 'ai-service/eval/reports/human_eval_results.json', [
  'cases',
  'rated_rows',
  'raters',
  'agreement',
  'cohen_kappa',
  'human_precision_at_5',
])}
${evalSection('Independent human eval (Binish Kunwar)', 'ai-service/eval/reports/independent_human_eval_results.json', [
  'queries',
  'rated_rows',
  'agreement_with_expected_labels',
  'cohen_kappa_vs_expected',
  'independent_precision_at_5',
  'author_overlap_rows',
  'agreement_with_author_on_overlap',
  'cohen_kappa_vs_author_on_overlap',
])}
${evalSection('Live-library eval corpus', 'ai-service/eval/reports/live99_eval_results.json', [
  'corpus_recipes',
  'cuisines',
  'recipes_labeled_relevant_somewhere',
])}
`;

if (process.argv.includes('--stdout')) {
  process.stdout.write(out);
} else {
  writeFileSync(join(root, 'docs/METRICS.md'), out);
  console.log('wrote docs/METRICS.md');
}

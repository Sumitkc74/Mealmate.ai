import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * The Evaluation page numbers come from
 * client/src/data/evalMetrics.generated.json, generated from the
 * checked-in report artifacts in ai-service/eval/reports/ by
 * scripts/generate-eval-metrics.mjs. These tests run that script's
 * --check mode so CI fails if the generated file ever drifts from
 * the source reports (stale after a new eval run, or hand-edited)
 * instead of silently shipping wrong numbers.
 */
const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const script = join(repoRoot, 'scripts', 'generate-eval-metrics.mjs');
const generatedFile = join(
  repoRoot,
  'client',
  'src',
  'data',
  'evalMetrics.generated.json'
);

function runCheck(extraArgs: string[] = []) {
  return spawnSync(process.execPath, [script, '--check', ...extraArgs], {
    cwd: repoRoot,
    encoding: 'utf-8',
  });
}

describe('generated eval metrics vs source reports', () => {
  it('matches every source report artifact (--check passes)', () => {
    const result = runCheck();
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('Eval metrics check passed');
  });

  it('fails and names the field when the generated file is hand-edited', () => {
    const dir = mkdtempSync(join(tmpdir(), 'eval-metrics-'));
    const tampered = join(dir, 'evalMetrics.generated.json');
    const data = JSON.parse(readFileSync(generatedFile, 'utf-8')) as {
      tasks: { search: { precisionAt5: number } };
    };
    data.tasks.search.precisionAt5 = 0.9999;
    writeFileSync(tampered, `${JSON.stringify(data, null, 2)}\n`);

    const result = runCheck(['--out', tampered]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('tasks.search.precisionAt5');
    expect(result.stderr).toContain('0.9999');
  });

  it('passes the benchmark regression gates', () => {
    const result = spawnSync(
      process.execPath,
      [join(repoRoot, 'scripts', 'check-eval-gates.mjs')],
      { cwd: repoRoot, encoding: 'utf-8' }
    );
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('Eval gates passed');
  });

  it('fails when a dated benchmark artifact is stale', () => {
    const result = spawnSync(
      process.execPath,
      [join(repoRoot, 'scripts', 'check-eval-gates.mjs'), '--now', '2027-06-01'],
      { cwd: repoRoot, encoding: 'utf-8' }
    );
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('vision benchmark date');
    expect(result.stderr).toContain('stale');
  });

  it('fails when the generated file is missing', () => {
    const result = runCheck(['--out', join(tmpdir(), 'no-such-eval-metrics.json')]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('is missing');
  });

  // Item 19, other direction: tampering a *source report* (not the
  // generated file) must also fail --check, naming the field whose
  // generated value no longer matches the report.
  it('fails when a source report is tampered with', () => {
    const dir = mkdtempSync(join(tmpdir(), 'eval-reports-'));
    const data = JSON.parse(readFileSync(generatedFile, 'utf-8')) as {
      sourceReports: string[];
    };
    for (const report of data.sourceReports) {
      copyFileSync(join(repoRoot, report), join(dir, report.split('/').pop()!));
    }
    const visionPath = join(dir, 'vision_eval_live_results.json');
    const vision = JSON.parse(readFileSync(visionPath, 'utf-8')) as {
      micro_strict: { precision: number };
    };
    vision.micro_strict.precision = 0.9999;
    writeFileSync(visionPath, JSON.stringify(vision));

    const result = runCheck(['--reports-dir', dir]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('vision.strictPrecision');
  });

  // Item 11 tamper tests: every version-binding field, when edited
  // in the generated file, must fail the gates with a named reason.
  // --now is pinned inside the freshness window so only the binding
  // under test can fail.
  interface TamperData {
    bindings: {
      search: { datasetFile: { sha256: string }; corpusFile: { sha256: string } };
      rankers: { statistics: { seed: number } };
      expanded: { mode: string; commit: string; datasetFile: { sha256: string } };
      independentHuman: { blind: boolean };
      gemini: { temperature: number };
      verifier: { mode: string; aiUnavailableCases: number; datasetFile: { sha256: string } };
      variability: { status: string; repeatsRequested: number };
    };
    vision: { model: string; scorerVersion: string; fridgeObject: { scorerBug: boolean } };
    gemini: { model: string };
    human: { agreementCount: number };
  }
  it.each([
    ['search dataset hash', (d: TamperData) => { d.bindings.search.datasetFile.sha256 = '0'.repeat(64); }, 'search dataset binding mismatch'],
    ['search corpus hash', (d: TamperData) => { d.bindings.search.corpusFile.sha256 = '0'.repeat(64); }, 'search corpus dataset binding mismatch'],
    ['rankers statistics seed', (d: TamperData) => { d.bindings.rankers.statistics.seed = 1; }, 'rankers statistics seed'],
    ['expanded mode', (d: TamperData) => { d.bindings.expanded.mode = 'mock'; }, 'expanded benchmark mode'],
    ['expanded commit', (d: TamperData) => { d.bindings.expanded.commit = 'not-a-commit'; }, 'expanded benchmark commit'],
    ['expanded dataset hash', (d: TamperData) => { d.bindings.expanded.datasetFile.sha256 = '0'.repeat(64); }, 'expanded dataset binding mismatch'],
    ['vision model', (d: TamperData) => { d.vision.model = 'some-other-model'; }, 'vision model'],
    ['vision scorer version', (d: TamperData) => { d.vision.scorerVersion = 'v0'; }, 'vision scorer version'],
    ['vision scorer-bug flag', (d: TamperData) => { d.vision.fridgeObject.scorerBug = true; }, 'scorerBug'],
    ['independent blind flag', (d: TamperData) => { d.bindings.independentHuman.blind = false; }, 'blind/independent/complete'],
    ['gemini model', (d: TamperData) => { d.gemini.model = 'some-other-model'; }, 'gemini model'],
    ['gemini temperature', (d: TamperData) => { d.bindings.gemini.temperature = 1; }, 'temperature'],
    ['verifier mode', (d: TamperData) => { d.bindings.verifier.mode = 'mock'; }, 'verifier benchmark is not a recorded live run'],
    ['verifier unavailable cases', (d: TamperData) => { d.bindings.verifier.aiUnavailableCases = 3; }, 'did not evaluate the full case set'],
    ['verifier dataset hash', (d: TamperData) => { d.bindings.verifier.datasetFile.sha256 = '0'.repeat(64); }, 'verifier dataset binding mismatch'],
    ['variability status', (d: TamperData) => { d.bindings.variability.status = 'mock_harness_validation'; }, 'variability benchmark is not a recorded live run'],
    ['variability repeats', (d: TamperData) => { d.bindings.variability.repeatsRequested = 5; }, 'variability repeats/mean'],
    ['human agreement counts', (d: TamperData) => { d.human.agreementCount = 1; }, 'human agreement does not match'],
  ])('eval gates fail when %s is tampered with', (_label, mutate, expected) => {
    const dir = mkdtempSync(join(tmpdir(), 'eval-gates-'));
    const tampered = join(dir, 'evalMetrics.generated.json');
    const data = JSON.parse(readFileSync(generatedFile, 'utf-8')) as TamperData;
    (mutate as (d: TamperData) => void)(data);
    writeFileSync(tampered, `${JSON.stringify(data, null, 2)}\n`);

    const result = spawnSync(
      process.execPath,
      [
        join(repoRoot, 'scripts', 'check-eval-gates.mjs'),
        '--metrics', tampered,
        '--now', '2027-01-01',
      ],
      { cwd: repoRoot, encoding: 'utf-8' }
    );
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(expected);
  });

  it('eval gates pass untampered at the pinned date', () => {
    const result = spawnSync(
      process.execPath,
      [join(repoRoot, 'scripts', 'check-eval-gates.mjs'), '--now', '2027-01-01'],
      { cwd: repoRoot, encoding: 'utf-8' }
    );
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('version-binding checks');
  });
});

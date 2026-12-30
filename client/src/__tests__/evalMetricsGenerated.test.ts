import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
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
});

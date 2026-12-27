#!/usr/bin/env node
/**
 * One coverage table for all three layers, from artifacts the existing
 * coverage commands already produce. It never runs tests and never
 * invents a number: a missing artifact is reported as "not measured"
 * with the exact command that produces it.
 *
 *   node scripts/coverage-summary.mjs              # markdown to stdout
 *   node scripts/coverage-summary.mjs --json       # machine-readable
 *   node scripts/coverage-summary.mjs --out coverage-summary.md
 *   node scripts/coverage-summary.mjs --strict     # exit 1 if any layer missing
 *   node scripts/coverage-summary.mjs --self-test  # parser checks, no files
 *
 * Artifacts read (first match per layer):
 *   client     client/coverage/coverage-summary.json (json-summary)
 *              or client/coverage/lcov.info (default Vitest reporter)
 *   server     server/coverage/coverage-summary.json
 *              or server/coverage/lcov.info (default Jest reporter)
 *   ai-service ai-service/coverage.json (pytest-cov --cov-report=json)
 *
 * Produce them with:
 *   cd client && npm run test:coverage
 *   cd server && npm run test:coverage
 *   cd ai-service && python -m pytest tests --cov=app --cov-branch --cov-report=json:coverage.json
 *
 * Client lcov totals exclude test files, the test setup, and lint
 * config, matching the dated snapshot method in docs/COVERAGE.md:
 * the configured Vitest reporter counts test files in its total,
 * which would flatter the result.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

const LAYERS = [
  {
    name: 'Client (Vitest)',
    command: 'cd client && npm run test:coverage',
    jsonSummary: 'client/coverage/coverage-summary.json',
    lcov: 'client/coverage/lcov.info',
    exclude: /(^|\/)(__tests__|test)\/|\.test\.tsx?$|\.eslintrc/,
  },
  {
    name: 'Server (Jest)',
    command: 'cd server && npm run test:coverage',
    jsonSummary: 'server/coverage/coverage-summary.json',
    lcov: 'server/coverage/lcov.info',
    exclude: /(^|\/)__tests__\/|\.test\.ts$/,
  },
  {
    name: 'AI service (pytest-cov)',
    command:
      'cd ai-service && python -m pytest tests --cov=app --cov-branch --cov-report=json:coverage.json',
    coverageJson: 'ai-service/coverage.json',
  },
];

function pct(hit, found) {
  if (!found) return null;
  return Math.round((hit / found) * 10000) / 100;
}

/** Parse lcov text into per-metric totals, skipping excluded files. */
export function parseLcov(text, exclude) {
  const totals = {
    lines: { hit: 0, found: 0 },
    functions: { hit: 0, found: 0 },
    branches: { hit: 0, found: 0 },
  };
  let skip = false;
  for (const line of text.split('\n')) {
    if (line.startsWith('SF:')) {
      skip = Boolean(exclude?.test(line.slice(3).replace(/\\/g, '/')));
    } else if (skip) {
      continue;
    } else if (line.startsWith('LF:')) totals.lines.found += Number(line.slice(3)) || 0;
    else if (line.startsWith('LH:')) totals.lines.hit += Number(line.slice(3)) || 0;
    else if (line.startsWith('FNF:')) totals.functions.found += Number(line.slice(4)) || 0;
    else if (line.startsWith('FNH:')) totals.functions.hit += Number(line.slice(4)) || 0;
    else if (line.startsWith('BRF:')) totals.branches.found += Number(line.slice(4)) || 0;
    else if (line.startsWith('BRH:')) totals.branches.hit += Number(line.slice(4)) || 0;
  }
  return {
    lines: pct(totals.lines.hit, totals.lines.found),
    statements: null, // lcov has no separate statement count
    functions: pct(totals.functions.hit, totals.functions.found),
    branches: pct(totals.branches.hit, totals.branches.found),
  };
}

function fromJsonSummary(data) {
  const total = data?.total;
  if (!total) return null;
  const get = (key) => (typeof total[key]?.pct === 'number' ? total[key].pct : null);
  return {
    lines: get('lines'),
    statements: get('statements'),
    functions: get('functions'),
    branches: get('branches'),
  };
}

function fromCoveragePy(data) {
  const t = data?.totals;
  if (!t) return null;
  const round = (v) => (typeof v === 'number' ? Math.round(v * 100) / 100 : null);
  return {
    lines: round(t.percent_covered),
    statements: round(t.percent_covered),
    functions: null, // pytest-cov does not report function coverage
    branches:
      typeof t.covered_branches === 'number' && t.num_branches
        ? pct(t.covered_branches, t.num_branches)
        : null,
  };
}

function readLayer(layer) {
  const candidates = [
    layer.jsonSummary && [layer.jsonSummary, fromJsonSummary],
    layer.coverageJson && [layer.coverageJson, fromCoveragePy],
  ].filter(Boolean);
  for (const [rel, parse] of candidates) {
    const path = join(root, rel);
    if (!existsSync(path)) continue;
    try {
      const metrics = parse(JSON.parse(readFileSync(path, 'utf-8')));
      if (metrics) return { ...layer, source: rel, metrics };
    } catch {
      // Unreadable artifact: fall through to lcov / not measured.
    }
  }
  if (layer.lcov && existsSync(join(root, layer.lcov))) {
    const metrics = parseLcov(readFileSync(join(root, layer.lcov), 'utf-8'), layer.exclude);
    return { ...layer, source: layer.lcov, metrics };
  }
  return { ...layer, source: null, metrics: null };
}

export function summarize(layers = LAYERS) {
  return layers.map(readLayer);
}

function fmt(value) {
  return value === null || value === undefined ? '—' : `${value.toFixed(2)}%`;
}

export function toMarkdown(rows) {
  const lines = [
    '| Layer | Lines | Statements | Functions | Branches | Source |',
    '|---|---:|---:|---:|---:|---|',
  ];
  for (const row of rows) {
    if (!row.metrics) {
      lines.push(`| ${row.name} | not measured | | | | run \`${row.command}\` |`);
    } else {
      const m = row.metrics;
      lines.push(
        `| ${row.name} | ${fmt(m.lines)} | ${fmt(m.statements)} | ${fmt(m.functions)} | ${fmt(m.branches)} | \`${row.source}\` |`
      );
    }
  }
  return lines.join('\n') + '\n';
}

function selfTest() {
  const lcov = [
    'SF:src/app.ts', 'LF:10', 'LH:8', 'FNF:4', 'FNH:3', 'BRF:6', 'BRH:3', 'end_of_record',
    'SF:src/__tests__/app.test.ts', 'LF:100', 'LH:100', 'FNF:10', 'FNH:10', 'BRF:10', 'BRH:10',
    'end_of_record',
  ].join('\n');
  const m = parseLcov(lcov, /__tests__/);
  const checks = [
    ['lcov lines exclude tests', m.lines === 80],
    ['lcov functions', m.functions === 75],
    ['lcov branches', m.branches === 50],
    ['lcov statements unknown', m.statements === null],
    ['json-summary', fromJsonSummary({ total: { lines: { pct: 1 } } }).lines === 1],
    [
      'coverage.py branches',
      fromCoveragePy({
        totals: { percent_covered: 81.111, covered_branches: 68, num_branches: 100 },
      }).branches === 68,
    ],
    ['missing layer row', toMarkdown([{ name: 'X', command: 'make x', metrics: null }]).includes('not measured')],
  ];
  let failed = 0;
  for (const [name, ok] of checks) {
    console.log(`${ok ? 'ok' : 'FAIL'} - ${name}`);
    if (!ok) failed += 1;
  }
  return failed === 0;
}

function main(argv) {
  if (argv.includes('--self-test')) {
    process.exit(selfTest() ? 0 : 1);
  }
  const rows = summarize();
  const outIdx = argv.indexOf('--out');
  const body = argv.includes('--json')
    ? JSON.stringify(
        rows.map(({ name, source, command, metrics }) => ({ name, source, command, metrics })),
        null,
        2
      ) + '\n'
    : toMarkdown(rows);
  if (outIdx >= 0 && argv[outIdx + 1]) writeFileSync(argv[outIdx + 1], body);
  else process.stdout.write(body);
  if (argv.includes('--strict') && rows.some((r) => !r.metrics)) process.exit(1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2));
}

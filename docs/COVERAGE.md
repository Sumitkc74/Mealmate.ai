# MealMate test coverage

## Latest measured snapshot (Dec 26, 2026)

Re-measured in full locally on Dec 26, 2026 — client 96 test files /
810 tests passed, server 60 suites / 853 tests passed, AI service
449 tests passed. Same figures as the README Testing section and the
About page; they are a dated snapshot and drift as code changes.

| Layer | Lines | Statements | Functions | Branches | Exact command |
|---|---:|---:|---:|---:|---|
| Client | 85.90% | 85.90% | 76.98% | 80.54% | `cd client && npm run test:coverage -- --minWorkers=1 --maxWorkers=1` |
| Server | 84.86% | 81.88% | 85.34% | 69.31% | `cd server && npm run test:coverage -- --runInBand` |
| AI service | 81.11% | 81.11% | — (pytest-cov does not report function coverage) | 68.09% | `cd ai-service && pytest --cov=app --cov-branch` |

Method notes (so the numbers can be reproduced, not just quoted):
server figures are Jest's "All files" totals (`collectCoverageFrom:
src/**/*.ts`, excluding `src/server.ts` and declaration files; test
files not counted). Client figures are derived from the v8 run's
`coverage/lcov.info` excluding test files (`src/__tests__/`,
`*.test.*`), the test setup, and `.eslintrc.cjs`, because the
configured reporter counts test files in its "All files" total
(80.25% lines in the same run), which would flatter the result.
AI-service figures are coverage.py totals over `app/` (29 files,
4,409 statements, 1,360 branches; combined statement+branch 78.04%);
live Gemini/Azure/vision paths that need real provider keys are
largely unexercised (mocked or skipped), which pulls the total down.

Earlier snapshot, for the record: Dec 25, 2026 the AI service alone
measured 465 passed, 73% combined line+branch (weakest modules then:
`azure_search.py` 26%, `dietary.py` 36%, `vision.py` 38%,
`gemini.py` 47%, `llm_provider.py` 51%, `recommender.py` 54%,
`recipe_gen.py` 59%); server/client were not re-measured that day (a
full server coverage run was stopped after ~8 minutes on the shared
development VM). Do not quote pre-Dec 26 server/client figures as
current.

## Coverage summary script

`scripts/coverage-summary.mjs` tabulates whatever coverage artifacts
exist in the checkout — it never runs tests and never invents a
number; a missing artifact reads "not measured" with the command
that produces it:

```bash
cd client && npm run test:coverage        # writes client/coverage/lcov.info
cd server && npm run test:coverage        # writes server/coverage/lcov.info
cd ai-service && python -m pytest tests --cov=app --cov-branch --cov-report=json:coverage.json
node scripts/coverage-summary.mjs         # markdown table (also --json, --out FILE)
node scripts/coverage-summary.mjs --strict  # exit 1 if any layer is missing
node scripts/coverage-summary.mjs --self-test
```

It reads `coverage-summary.json` (json-summary) when present and
falls back to `lcov.info` for client/server — the reporters already
configured in `client/vitest.config.ts` and Jest's defaults — plus
`ai-service/coverage.json` from pytest-cov. Client lcov totals
exclude test files/setup/lint config, matching the snapshot method
above; lcov has no separate statement count, so that column shows
"—" from lcov alone.

Browser E2E (Playwright, guest pantry → recipe → planner → grocery
against the local dev server with a mocked API) is documented in
`client/e2e/README.md`; run it with `cd client && npm run test:e2e`.
It is not part of the coverage percentages above.

## CI automation (owner adds the workflow file)

Coverage is not uploaded by CI yet: `.github/workflows/ci.yml` runs
the suites without coverage reporters and uploads only AI eval
reports. The workflow below adds per-layer coverage jobs, the
Playwright E2E job, and a summary job that posts the combined table
to the run summary and uploads it as an artifact. It is a separate
file, so the existing CI is untouched.

To add it: on GitHub, **Add file → Create new file**, name it
`.github/workflows/coverage.yml`, paste the YAML exactly, and commit
to `main`. (Workflow files cannot be written by the automated push
tool used for the rest of this repo — it returns 403 — so this one
file is a manual paste.) No secrets or variables are needed; the E2E
job runs against the local dev server with a mocked API.

```yaml
name: Coverage & E2E

on:
  push:
    branches: [main]
  pull_request:
    branches: [main]
  workflow_dispatch:

permissions:
  contents: read

concurrency:
  group: coverage-${{ github.ref }}
  cancel-in-progress: true

jobs:
  client-coverage:
    name: Client coverage
    runs-on: ubuntu-latest
    defaults:
      run:
        working-directory: client
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: '20'
          cache: npm
          cache-dependency-path: client/package-lock.json
      - run: npm ci
      - run: npm run test:coverage
      - uses: actions/upload-artifact@v4
        if: always()
        with:
          name: coverage-client
          path: client/coverage/lcov.info
          if-no-files-found: warn

  server-coverage:
    name: Server coverage
    runs-on: ubuntu-latest
    defaults:
      run:
        working-directory: server
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: '20'
          cache: npm
          cache-dependency-path: server/package-lock.json
      - run: npm ci
      - run: npm run test:coverage -- --runInBand
      - uses: actions/upload-artifact@v4
        if: always()
        with:
          name: coverage-server
          path: server/coverage/lcov.info
          if-no-files-found: warn

  ai-coverage:
    name: AI service coverage
    runs-on: ubuntu-latest
    defaults:
      run:
        working-directory: ai-service
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-python@v5
        with:
          python-version: '3.12'
          cache: pip
          cache-dependency-path: ai-service/requirements*.txt
      - name: Install dependencies
        run: pip install -r requirements.txt -r requirements-dev.txt
      - name: Run tests with coverage
        run: python -m pytest tests --cov=app --cov-branch --cov-report=json:coverage.json --cov-report=term
      - uses: actions/upload-artifact@v4
        if: always()
        with:
          name: coverage-ai
          path: ai-service/coverage.json
          if-no-files-found: warn

  e2e:
    name: Browser E2E (Playwright, mocked API)
    runs-on: ubuntu-latest
    defaults:
      run:
        working-directory: client
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: '20'
          cache: npm
          cache-dependency-path: client/package-lock.json
      - run: npm ci
      - run: npx playwright install --with-deps chromium
      - run: npm run test:e2e
      - uses: actions/upload-artifact@v4
        if: failure()
        with:
          name: playwright-results
          path: |
            client/test-results/
            client/playwright-report/
          if-no-files-found: ignore

  summary:
    name: Coverage summary
    runs-on: ubuntu-latest
    needs: [client-coverage, server-coverage, ai-coverage]
    if: always()
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: '20'
      - uses: actions/download-artifact@v4
        with:
          name: coverage-client
          path: client/coverage
      - uses: actions/download-artifact@v4
        with:
          name: coverage-server
          path: server/coverage
      - uses: actions/download-artifact@v4
        with:
          name: coverage-ai
          path: ai-service
      - name: Build coverage table
        run: |
          node scripts/coverage-summary.mjs --strict --out coverage-summary.md || FAILED=1
          {
            echo '## Test coverage'
            echo
            cat coverage-summary.md
          } >> "$GITHUB_STEP_SUMMARY"
          exit "${FAILED:-0}"
      - uses: actions/upload-artifact@v4
        if: always()
        with:
          name: coverage-summary
          path: coverage-summary.md
          if-no-files-found: warn
```

Notes on the snippet: `--strict` makes the summary job fail if a
layer's artifact is missing, so a silently broken coverage run
cannot look like a green table. The percentages are reported, not
gated — there is no threshold check, because a hard gate on a dated
snapshot would fail unrelated changes; add one deliberately (e.g.
parse `--json` output) if that is ever wanted. Coverage artifacts
are build outputs and stay gitignored (`coverage/`), so nothing here
commits numbers back to the repo.

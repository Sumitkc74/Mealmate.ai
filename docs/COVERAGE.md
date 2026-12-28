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

## CI automation

Coverage runs in CI via `.github/workflows/coverage.yml`
("Coverage & E2E", badge at the top of the README) on every push
and pull request to `main`, plus manual `workflow_dispatch`. It is
a separate workflow from `.github/workflows/ci.yml`, so the main
CI pipeline is untouched. No secrets or variables are needed; the
E2E job runs against the local dev server with a mocked API.

Jobs:

| Job | What it runs | Artifact |
|---|---|---|
| Client coverage | `cd client && npm ci && npm run test:coverage` (Vitest + v8) | `coverage-client` (`client/coverage/lcov.info`) |
| Server coverage | `cd server && npm ci && npm run test:coverage -- --runInBand` (Jest) | `coverage-server` (`server/coverage/lcov.info`) |
| AI service coverage | `pip install -r requirements.txt -r requirements-dev.txt`, then `python -m pytest tests --cov=app --cov-branch --cov-report=json:coverage.json` | `coverage-ai` (`ai-service/coverage.json`) |
| Browser E2E | Playwright Chromium, `cd client && npm run test:e2e` (mocked API) | `playwright-results` on failure only |
| Coverage summary | Downloads the three coverage artifacts and runs `node scripts/coverage-summary.mjs --strict` | Table in the run summary + `coverage-summary` artifact |

Notes: `--strict` makes the summary job fail if a layer's artifact
is missing, so a silently broken coverage run cannot look like a
green table. The percentages are reported per run, not gated —
there is no threshold check, because a hard gate on a dated
snapshot would fail unrelated changes; add one deliberately (e.g.
parse `--json` output) if that is ever wanted. Coverage artifacts
are build outputs and stay gitignored (`coverage/`), so CI numbers
are not committed back to the repo: the snapshot table at the top
of this file remains a dated local measurement, and the workflow
badge/run summary is the current per-run source.

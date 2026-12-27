# Browser E2E tests (Playwright)

Real-browser tests for the guest journey — pantry → recipe → planner →
grocery — plus smoke checks for recipe search, the empty planner, and
the empty grocery index (`guest-flow.spec.ts`, `smoke.spec.ts`).

No live site, no backend, no credentials: the suite starts the local
Vite dev server and answers every `/api/**` request by route
interception (`fixtures.ts`). `/auth/me` returns 401, so the app runs
in guest mode with pantry/planner/grocery data in localStorage, and
the recipe library is two fixed fixture recipes. An unmocked API call
fails loudly with a 404 naming the endpoint instead of escaping to the
network.

## Run

From `client/`:

```bash
npm ci
npx playwright install chromium   # one-time browser download
npm run test:e2e                  # headless
npm run test:e2e:headed           # watch it run
npx playwright test e2e/guest-flow.spec.ts   # single spec
```

The dev server is started for you on `http://127.0.0.1:5173`
(`playwright.config.ts`); if one is already running there locally it
is reused. To test an already-running local preview instead, set
`E2E_BASE_URL=http://127.0.0.1:4173` — the managed server is then
skipped. Never point this at production: the fixtures assume the
mocked API, and guest data would be written to that origin's
localStorage.

Failures keep a screenshot and trace under `client/test-results/`
(gitignored); open a trace with
`npx playwright show-trace test-results/<test>/trace.zip`.

## Adding a test

Import `test`/`expect` from `./fixtures` so the mock API and
first-visit-overlay seeding are installed. If a page needs a new API
call, add its fixture response in `fixtures.ts` — do not weaken the
catch-all 404. Prefer role/label locators (`getByRole`, `getByLabel`)
over CSS selectors, matching the accessible names the pages already
expose.

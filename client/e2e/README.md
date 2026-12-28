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

## Authenticated gap (known, deliberate)

This browser suite is **guest-only**: `/auth/me` is mocked to 401 and
every `/api/**` call is fixture-answered, so no test here proves a
signed-in user can drive the real client against the real server.
Wiring Playwright to the real backend was not done because the
server test harness runs against in-memory MongoDB inside Jest
(`server/src/test/db.ts`); there is no standalone seeded
server+database fixture for a browser to point at, and pointing the
suite at production or a shared database would write test accounts
and data into it.

What covers the authenticated half today, at the HTTP layer through
the real Express app and in-memory MongoDB:
`server/src/__tests__/workflowE2E.test.ts` — register → pantry →
suggestions → planner → grocery → check-off; cookie-session
register/login, wrong-password rejection, logout revoking the
session server-side (replayed cookie gets 401), re-login; and
ownership isolation (a second user gets 404 on reading, mutating,
deleting, generating from, or listing the first user's plan and
grocery list). Run it from `server/`:
`npx jest src/__tests__/workflowE2E.test.ts --runInBand`.

Still uncovered until a seeded local stack exists: browser cookie
handling, CORS/proxy wiring between the Vite client and the server,
and the signed-in UI journey (sign-in form, guest-data migration on
sign-in, account pages) in a real browser. Do not read the guest
Playwright pass plus the server workflow pass as an authenticated
browser E2E — they meet at the API contract, not in one process.

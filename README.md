# 🥗 MealMate

> **CS628 Masters Project — Team T03**
> Sumit K C · Thao Bui · Vishal Krishna Kumar
> Instructor: Prof. Sivakumar Visweswaran · City University of Seattle

AI-powered meal planning, pantry tracking, smart grocery list generation, and nutrition analytics — built as a 3-tier full-stack application.

[![CI & MLOps Pipeline](https://github.com/Sumitkc74/Mealmate.ai/actions/workflows/ci.yml/badge.svg)](https://github.com/Sumitkc74/Mealmate.ai/actions/workflows/ci.yml)
[![Coverage & E2E](https://github.com/Sumitkc74/Mealmate.ai/actions/workflows/coverage.yml/badge.svg)](https://github.com/Sumitkc74/Mealmate.ai/actions/workflows/coverage.yml)

**Live demo:** <https://mealmate-ai.sumitkc74.com.np/> (fallback: <https://mealmate-ai-three.vercel.app/>) · About / how it is built: <https://mealmate-ai.sumitkc74.com.np/about> · API health: <https://mealmate-server-utnx.onrender.com/api/health>
(Free-tier hosting — first load after idle can take ~30–60 s while Render wakes. The badges above reflect the latest CI and coverage runs on `main`.)

## Screenshots

![Home](docs/screenshots/home.png)
![Recipes](docs/screenshots/recipes.png)
![Planner](docs/screenshots/planner.png)
![Pantry](docs/screenshots/pantry.png)
![Grocery](docs/screenshots/grocery.png)

---

## ▶️ Recruiter demo path (about five minutes)

No account is needed for the first five steps; guest data stays in the browser and moves to the account on sign-in.

1. **Recipes** — <https://mealmate-ai.sumitkc74.com.np/recipes> — try "Search by meaning" with a description instead of a name (local TF-IDF + LSA index, no LLM call, works for guests).
2. **Pantry** — <https://mealmate-ai.sumitkc74.com.np/pantry> — add a few ingredients; recipe cards show what you can cook now and what is missing.
3. **Planner** — <https://mealmate-ai.sumitkc74.com.np/planner> — drag recipes into the rolling next-seven-days view or use the fill controls; set portions per meal.
4. **Grocery** — <https://mealmate-ai.sumitkc74.com.np/grocery> — the list is generated from the plan and marks what is already in the pantry.
5. **Nutrition** — <https://mealmate-ai.sumitkc74.com.np/nutrition> — weekly totals/averages from planned meals, with incomplete-data warnings.
6. **Sign in for AI** — cooking assistant, AI week fill, recipe verification, and pantry photo scanning. Guest recipes/plans/pantry migrate to the account instead of being lost.
7. **How it is built** — <https://mealmate-ai.sumitkc74.com.np/about> — architecture diagram, design decisions, measured AI evaluation with limitations, and the team.

---

## ✨ Features

### Core (all original, fully tested)
- **Guest mode** — guests can try every non-AI feature (recipes, pantry, planner, grocery, favorites) with data kept locally in the browser. AI chat / generate / verify / RAG / vision / nutrition-estimate require sign-in; guests instead get a limited functional demo — fixed questions answered live in the browser by a local TF-IDF recommender over real recipes (using their local pantry where it fits), clearly labelled demo + live-local, capped at 10 answers per browser per day, with no Gemini quota used. On sign-in, guest data migrates to the account and the local copy clears (live-verified 6 Dec 2026).
- **Auth** — JWT in an httpOnly cookie, role-aware routes, password policy 8–128 chars with a letter + number, login lockout (default 5 attempts / 15 min, admin-configurable), password reset by email (Resend).
- **Recipes** — search, faceted filters (cuisine / tag / difficulty / max prep time), pagination, slug detail pages. **Recipes must have an image** — create/import/AI-save all reject imageless recipes. **Delete is admin-only**; regular users suggest edits, which an admin applies or discards from the Recipe Suggestions queue (stale suggestions are blocked). Spreadsheet import requires an HTTPS Image URL per row.
- **Favorites** — heart toggle on recipe cards/detail, a visible **Favorites** filter on the Recipes page; guest favorites are local and merge on sign-in.
- **Pantry** — ingredient editor with quantities/expiry, dietary preferences, allergies.
- **Meal planner** — weekly grid (all 7 days fit on desktop, sideways scroll on mobile), recipe sidebar equal-height with the planner cards, **Fill my week** / **Use this plan** control groups, always-visible Sustainability panel, allergy warn-and-confirm on manual adds, Mark-as-cooked popup (nothing removed from pantry unless ticked).
- **Smart grocery lists** — one list per meal plan (regenerating reuses/folds duplicates, never creates a second list). Ingredients stay **separate per recipe** — shared items show the recipe in brackets, e.g. `chicken (Thukpa)` / `chicken (Momo)`. **Portions**: a recipe planned N times shows `×N portions` with scaled quantities and a Total / 1-portion toggle; adding a duplicate prompts to add another portion. In-pantry lines are quantity/expiry-aware and excluded from left-to-buy. Group by Recipe (default) / store section / none, Select all / Deselect all, add-to-pantry transfer, PDF export follows the portion toggle.
- **Nutrition dashboard** — Recharts visualisations, average per planned day, incomplete-data warnings.
- **Admin** — users (list/search/detail, role change, force sign-out, unlock, password-reset email), deletion requests + settings, recipe review queue, recipe suggestions, operations, link health, backup download. The last admin can never be deleted/demoted/scheduled away (guarded transactionally).
- **Account deletion** — self-delete with a grace period (default 30 days); signing in alone does **not** cancel it — recovery is the explicit **Recover my account** action. Community recipes survive deletion (reassigned to a community owner) unless the user chose recipe deletion.
- **Guided tour** — navbar walkthrough for new users plus a one-time "This page" card per page; replayable via footer "How it works".
- **Animated UI** — framer-motion page transitions, staggered card entrance for similar recipes, animated AI status banners and assistant typing indicator, springy floating action button.
- **Production polish** — global error boundary, helmet + rate-limit + CORS on the API, Zod validation on every endpoint, structured pino logs, central error handler, optimistic React Query mutations, accessible UI primitives.

### Advanced AI / ML (paper-grade additions)
- **Hybrid recommender** — weighted blend of three classical signals: TF-IDF (lexical), LSA via TruncatedSVD (latent semantic), and item-item collaborative co-occurrence. Each result carries a `signals` array with per-strategy contributions for explainability. Strategy is user-selectable from the UI dropdown.
- **Multi-objective meal planner** — four optimisation presets (`balanced`, `eco`, `budget`, `pantry`) with overridable weights summing to 1.0. Heuristic and LLM paths both return per-meal, per-day and weekly sustainability summaries (CO₂ kg, USD cost, normalised eco-score).
- **Sustainability scoring** — ingredient-level CO₂ × cost database (categorised: produce, dairy, meat, seafood, grain, oil, spice, sweetener) seeded from Poore & Nemecek (2018) order-of-magnitude figures. Spoon/cup amounts convert through an ingredient density table (1 tbsp flour ≈ 8 g, sugar ≈ 13 g, oil ≈ 14 g), and the panel shows what share of ingredients matched sustainability data plus the known-quantity vs assumed-amount split. Surfaced via a dedicated panel on the planner + a per-recipe `/footprint` endpoint.
- **Pantry vision** — fridge / shelf photo upload → Gemini Vision → structured pantry items. SHA-256 fingerprint cache to dedupe identical images. Graceful structured `available: false` payload when the LLM is not configured.
- **Observability** — Prometheus `/metrics` endpoints on both the AI service and Node API (request counters, latency histograms, LLM call counters, cache hit/miss). Correlation-ID middleware threads `X-Correlation-ID` through logs and downstream calls. OpenAPI 3.0.3 spec + Swagger UI at `/api/docs`.
- **Realtime collaboration** — Socket.IO gateway at `/api/realtime` with JWT auth and per-meal-plan rooms. The planner page auto-refreshes whenever another browser tab / device edits the same plan.
- **Offline + PWA** — `vite-plugin-pwa` installs a service worker with stale-while-revalidate caching of read-only recipe and capabilities endpoints; web manifest enables installable home-screen icon.
- **PDF export** — client-side jsPDF generators for the weekly meal plan (with sustainability summary + per-day CO₂ / cost) and the categorised grocery list.
- **TTL-LRU LLM cache** — thread-safe cache for every Gemini call (chat, planner, smart paste, vision), wired to Prometheus hit/miss counters.
- **Evaluation harness** — leave-one-out pantry-completion proxy in `ai-service/eval/run_eval.py` that scores TF-IDF / LSA / collab / hybrid on Recall@5/10, MRR, NDCG@10 and median latency, writing `eval_results.json` + `eval_report.md`.

### Recipe & assistant features (kept and extended)
- **AI recommendations** — the *Suggested for you* panel now exposes the strategy dropdown and per-card signal breakdowns.
- **Similar recipes (nearest-neighbour)** — every recipe detail page renders a *You might also like* panel; strategy is configurable on the same query.
- **AI “Generate my week” planner** — one-click, auto-fills the entire 7-day × 3-meal plan from your pantry + dietary preferences + allergies + chosen objective. Deterministic heuristic by default; optional Gemini-backed strategy with graceful heuristic fallback.
- **Gemini cooking assistant** — floating chat widget available everywhere once you log in. Multi-turn, profile-aware (knows your pantry, preferences and allergies), with auto-generated follow-up suggestion chips. Falls back to a deterministic heuristic reply when Gemini is unavailable.
- **Smart pantry paste** — paste freeform text (“half a red onion, 200 g chicken breast, leftover rice…”) and the AI service extracts structured ingredient/quantity/unit triples. Gemini path when configured, regex/keyword fallback otherwise — always works offline.

### AI fallbacks & quota
Chat, planner, recommendations, substitutes and vision degrade to local/heuristic paths when Gemini is unavailable or unconfigured. Recipe generation and gatekeeper verification depend on Gemini and fail gracefully rather than inventing results. AI endpoints are rate-limited per account (30 requests / 15 min, IP fallback for guests, admins exempt). Production model: `models/gemini-3.5-flash-lite`.

### Backup & restore
`GET /api/admin/backup` exports the whole database as JSON (`formatVersion: 1`); `POST /api/admin/restore` restores it transactionally (gzip supported for large files). Restore is hardened: deleted accounts stay deleted via **account tombstones** (written in the same transaction as every deletion and carried in the backup), a restored account never revives an old password or a revoked session (live password hash preserved; `tokenVersion` bumped), roles never roll back (an existing account keeps its live role, so a demoted admin stays demoted; an account restored with no live copy lands as a plain user with a warning in the restore report, and admin must be re-granted manually — by the admin who ran the restore, or by editing `role` in Atlas), and a restore that would leave zero admins is refused. A weekly age-encrypted backup is taken off-server.

### Legal, Privacy & Compliance (GDPR / CCPA / COPPA)
- **Data Subject Rights & Portability** — dedicated self-service portal at `/privacy/manage` with single-click GDPR Art. 15 / 20 / CCPA machine-readable JSON data export (`GET /api/auth/me/export`) and GDPR Art. 17 cascading erasure (`DELETE /api/auth/me`) wiping user profiles, meal plans, grocery lists, and recipes.
- **Sensitive Dietary Consent** — explicit opt-in checkboxes for processing health-adjacent dietary preferences and allergen profiles under GDPR Art. 9(2)(a).
- **Age Restriction Enforcement** — mandatory COPPA (13+) and EEA GDPR (16+) age gating on account registration.
- **Cookie & Storage Consent Banner** — GDPR / ePrivacy Directive compliant cookie consent dialog with fine-grained category controls (Necessary, Analytics, Preferences, Marketing) and persistent preference re-opening.
- **Medical & Dietetic Disclaimers** — non-medical advice warning banners across Recipe Details, Nutrition Dashboard, and AI Assistant clarifying that meal suggestions do not constitute licensed medical or dietitian care.
- **Open Source License Catalog** — transparent third-party attribution portal at `/attributions` documenting all MIT, Apache 2.0, and BSD-3 dependencies.
- **FTC Claim Substantiation** — documented offline benchmark citations (`NDCG@10`) for homepage recommendation claims.
- **Audit Documentation** — comprehensive regulatory evaluation matrix in [`docs/LEGAL_COMPLIANCE_AUDIT.md`](docs/LEGAL_COMPLIANCE_AUDIT.md).
- **Data Quality & Trade-offs** — seed-library audit and guards in [`docs/DATA_QUALITY.md`](docs/DATA_QUALITY.md), plain-English architecture trade-offs in [`docs/ARCHITECTURE_TRADEOFFS.md`](docs/ARCHITECTURE_TRADEOFFS.md), generated metrics summary in [`docs/METRICS.md`](docs/METRICS.md) (`node scripts/metrics-summary.mjs`).

---

## 🏗️ Architecture

| Layer | Tech | Folder |
|---|---|---|
| Frontend | React 18 · Vite 5 · TypeScript · Tailwind · TanStack Query · Zustand · React DnD · Recharts · framer-motion | [`client/`](client) |
| Backend API | Node.js 20 · Express 4 · TypeScript · Mongoose · Zod · pino · JWT | [`server/`](server) |
| AI / ML Service | Python 3.12 · FastAPI · scikit-learn (TF-IDF + cosine) · Google Gemini SDK (optional) | [`ai-service/`](ai-service) |
| Database | MongoDB 7 **replica set** (transactions required for deletion/transfer/restore; server refuses standalone Mongo at startup) — embedded dev replica set via [`server/scripts/dev-mongo.mjs`](server/scripts/dev-mongo.mjs) | local: `.mongo-data/` · docker: `mongo` + `mongo-init` · live: Atlas free M0 |
| Orchestration | Docker Compose (optional) | [`docker-compose.yml`](docker-compose.yml) |
| CI | GitHub Actions (lint, typecheck, tests, docker build) | [`.github/workflows/ci.yml`](.github/workflows/ci.yml) |

```
┌────────────┐   /api/*     ┌────────────┐   /recommend   ┌────────────┐
│  React SPA │ ───────────► │  Express   │ ─────────────► │  FastAPI   │
│  (nginx)   │              │  + Mongo   │                │  + sklearn │
└────────────┘              └────────────┘                └────────────┘
```

### Architecture decisions and why

| Decision | Why | Trade-off accepted |
|---|---|---|
| Separate Python AI service behind the Express API | scikit-learn/Gemini work stays out of the Node process; the browser never talks to the AI service or database directly, so auth, validation, and rate limits live in one place | One more service to deploy and wake on free-tier hosting; the API must degrade gracefully when it is down (and does — see Performance & reliability) |
| Classical ML (TF-IDF + LSA + collaborative) for search/recommend/similar, Gemini only for generation/chat/vision | Ranking is fast, deterministic, measurable offline, works for guests, and costs no LLM quota; the LLM is reserved for tasks that need language generation | Lexical/semantic ranking quality is bounded by the corpus; collaborative signal is cold-start until real interactions accumulate |
| Guest-first with localStorage, migrate-on-sign-in | People can evaluate the whole non-AI app before creating an account; migration is item-by-item and only removes local items that actually moved, so a partial failure loses nothing | Two data paths (local + server) must stay behaviourally identical, which doubles some test surface |
| Rolling 7-day planner UI over Monday-week storage | "Next seven days from today" matches how people plan; Monday weeks keep stored plans, grocery generation, and exports simple and stable | One screen can span two stored plans, so every read (grocery, export, progress) must resolve days from the owning week |
| MongoDB replica set required (server refuses standalone) | Account deletion, guest migration, backup/restore, and the last-admin guard need multi-document transactions | Local dev needs the embedded replica-set script instead of a plain `mongod` |
| Insert-only recipe seeding | Re-running the seed adds new starter recipes without overwriting corrections/edits made in the live app | Renaming a seeded recipe in the app can let the seed re-add the original under its old slug/title |
| Read-only requests exempt from the global rate limit | Many visitors share hosting-proxy IPs and one page load makes several reads; a shared limit once blocked ordinary browsing | Writes, auth, and AI keep stricter per-account/IP limits, which is where abuse actually costs quota |
| Scheduled deletions claimed atomically before running | A cancellation after the claim cannot half-stop a deletion, two workers cannot double-delete, and an expired claim lets a later run finish a crashed job | Deletion is eventually-consistent by design: the grace period plus claim expiry means removal is not instantaneous |

---

## 🚀 Quick start

Pick one of two paths. Both produce the same app at <http://localhost:3000>.

| Path | Best for | Prereqs |
|---|---|---|
| **A. Local dev (no Docker)** ← *what we use day-to-day* | hot-reload coding, demos, low overhead | Node ≥ 20 · Python ≥ 3.12 · npm · git |
| **B. Docker Compose** | one-shot bring-up with no toolchain on the host | Docker 24+ · Compose v2 |

---

## 🅰️ Local dev — no Docker (recommended)

This is the path actively maintained for the team and how the app is being run today. **You do *not* need to install MongoDB** — [`server/scripts/dev-mongo.mjs`](server/scripts/dev-mongo.mjs) spins up an embedded persistent MongoDB on `127.0.0.1:27017` via `mongodb-memory-server` and writes its files to `server/.mongo-data/` (gitignored).

### Prerequisites

- Node.js **≥ 20** (verified on 20 and 24)
- Python **≥ 3.12** (verified on 3.12 and 3.14)
- npm ≥ 10, git
- *(optional)* a [Google AI Studio](https://aistudio.google.com/app/apikey) key to unlock the Gemini-powered features

> On Python 3.14, pass `--only-binary=:all:` to pip so it grabs prebuilt scikit-learn / numpy wheels instead of trying to compile from source.

### 1. Clone the repo

```bash
git clone https://github.com/Sumitkc74/Mealmate.ai.git
cd Mealmate.ai
```

### 2. Install dependencies (once)

```bash
# Backend API
cd server     && npm install && cd ..

# Frontend
cd client     && npm install && cd ..
```

Then create the Python virtualenv for the AI service:

**Windows (PowerShell)**
```powershell
cd ai-service
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt -r requirements-dev.txt
cd ..
```

**macOS / Linux**
```bash
cd ai-service
python -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt -r requirements-dev.txt
cd ..
```

### 3. Create the three `.env` files

Each package ships an `.env.example` with safe development defaults. Copy them — the real `.env` files are gitignored.

**Windows (PowerShell)**
```powershell
Copy-Item .\server\.env.example     .\server\.env
Copy-Item .\client\.env.example     .\client\.env
Copy-Item .\ai-service\.env.example .\ai-service\.env
```

**macOS / Linux**
```bash
cp server/.env.example     server/.env
cp client/.env.example     client/.env
cp ai-service/.env.example ai-service/.env
```

The defaults already work out of the box:

- `server/.env` — `MONGO_URI=mongodb://127.0.0.1:27017/mealmate`, dev `JWT_SECRET`, `AI_SERVICE_URL=http://localhost:8000`. **Replace `JWT_SECRET` with a fresh 48+ char random string before any deployment.**
- `client/.env` — points Vite at the local API and AI service.
- `ai-service/.env` — leaves `GEMINI_API_KEY=` empty. Paste your Google AI Studio key here to enable the cooking assistant, smart pantry paste, vision pantry capture, and the LLM-backed week planner. The default model is **`models/gemini-3.5-flash-lite`** (override via `GEMINI_MODEL`). Without a key, chat/planner/recommendations/substitutes/vision degrade to local paths; recipe generation and verification report unavailable.

### 4. Start the four services (four terminals)

Keep each terminal open — they stream logs while you develop.

| # | Folder | Command | Listens on |
|---|---|---|---|
| 1 | `server/`     | `node scripts/dev-mongo.mjs`                                       | `mongodb://127.0.0.1:27017` |
| 2 | `ai-service/` | `python -m uvicorn app.main:app --host 127.0.0.1 --port 8000`      | <http://localhost:8000>     |
| 3 | `server/`     | `npm run dev`                                                      | <http://localhost:5000>     |
| 4 | `client/`     | `npm run dev`                                                      | <http://localhost:3000>     |

**Windows (PowerShell) — copy-paste, one block per terminal**

```powershell
# Terminal 1 — embedded MongoDB (data persists to server\.mongo-data\)
cd path\to\mealmate\server
node .\scripts\dev-mongo.mjs
```

```powershell
# Terminal 2 — FastAPI AI / ML service
cd path\to\mealmate\ai-service
.\.venv\Scripts\Activate.ps1
python -m uvicorn app.main:app --host 127.0.0.1 --port 8000
```

```powershell
# Terminal 3 — Express API (wait until terminals 1 + 2 are up)
cd path\to\mealmate\server
npm run dev
```

```powershell
# Terminal 4 — Vite React client
cd path\to\mealmate\client
npm run dev
```

**macOS / Linux** — identical, with `source .venv/bin/activate` instead of `.\.venv\Scripts\Activate.ps1` and forward-slash paths.

When everything is healthy you should see:

```
[dev-mongo] running at mongodb://127.0.0.1:27017/
INFO:     Uvicorn running on http://127.0.0.1:8000
INFO: ✅ MongoDB connected: 127.0.0.1/mealmate
INFO: 🚀 MealMate server listening on http://localhost:5000 [development]
VITE v5.4.21  ready  ➜  Local: http://localhost:3000/
```

### 5. Seed the recipe collection (one-time)

Open a fifth, short-lived terminal:

```bash
cd server
npm run seed
# → Seed complete. (Insert-only: existing recipes are skipped, so live edits are never overwritten.)
```

### 6. Open the app

| URL | What |
|---|---|
| **<http://localhost:3000>**        | React client (Vite, proxies `/api/*` → `:5000`) |
| <http://localhost:5000/api/health> | Express health check |
| <http://localhost:5000/api/docs>   | OpenAPI 3.0.3 / Swagger UI |
| <http://localhost:5000/metrics>    | Prometheus metrics (server) |
| <http://localhost:8000/health>     | AI service health check |
| <http://localhost:8000/metrics>    | Prometheus metrics (AI service) |

Register a new account, drop a few recipes into the planner, and the AI panels (recommendations, week planner, assistant) will light up. With no Gemini key set, the heuristic fallbacks kick in automatically.

### 7. Stopping & resetting

- `Ctrl+C` in each terminal stops that service.
- Delete `server/.mongo-data/` to wipe users / recipes / meal plans and start fresh.
- Or set `MONGO_EPHEMERAL=1` before `node scripts/dev-mongo.mjs` for an in-memory-only DB (no persistence).

---

## 🅱️ Alternative — Docker Compose

Prerequisites: Docker 24+ and Docker Compose v2.

```bash
git clone https://github.com/Sumitkc74/Mealmate.ai.git
cd Mealmate.ai

# Optional: override secrets via a root .env
echo "JWT_SECRET=$(openssl rand -base64 48)" > .env

docker compose up --build
```

| URL | What |
|---|---|
| <http://localhost:8080>            | React client (nginx, proxies `/api/*` to the server) |
| <http://localhost:8080/api/health> | Server health |
| (internal) `ai-service:8000`       | AI microservice — internal-only by default |

Seed inside the running stack and tear it down when finished:

```bash
docker compose exec server npm run seed
docker compose down -v   # -v also wipes the Mongo volume
```

---

## 🧪 Testing

| Layer | Command | Stack |
|---|---|---|
| Server | `cd mealmate/server && npm test` | Jest + Supertest + `mongodb-memory-server` |
| Client | `cd mealmate/client && npm test` | Vitest + React Testing Library + jsdom |
| AI service | `cd mealmate/ai-service && pytest -q` | pytest + FastAPI TestClient |
| Browser E2E | `cd mealmate/client && npm run test:e2e` | Playwright (Chromium) against the local dev server with the API mocked by route interception — guest pantry → recipe → planner → grocery, no live site or credentials; see [`client/e2e/README.md`](client/e2e/README.md) |

**CI status:** the badges at the top of this README show the latest `main` runs of [`.github/workflows/ci.yml`](.github/workflows/ci.yml) (server typecheck/lint/tests/build, client typecheck/lint/tests/build, AI pytest + RAG/recommender/labeled-AI evaluations with report artifacts, then Docker image builds) and [`.github/workflows/coverage.yml`](.github/workflows/coverage.yml) (per-layer coverage + Playwright E2E, below). Test counts move as features land, so they are not frozen here — run the commands above for current totals, and treat the badges (not a number in this file) as the pass/fail source of truth.

**Coverage:** measured per layer in CI by [`.github/workflows/coverage.yml`](.github/workflows/coverage.yml) on every push/pull request to `main` (plus manual dispatch): separate client (Vitest + v8), server (Jest) and AI-service (pytest-cov) coverage jobs upload their coverage artifacts, a Playwright E2E job runs the mocked-API guest flow, and a summary job tabulates the three layers with `node scripts/coverage-summary.mjs --strict` into the run summary and a `coverage-summary` artifact — `--strict` fails the summary if any layer's artifact is missing, so a silently broken coverage run cannot look like a green table. Percentages are reported per run, not gated by a threshold and not committed back to the repo, so the table below is the last full local measurement, kept as a dated snapshot (see [`docs/COVERAGE.md`](docs/COVERAGE.md) for method and reproduction). Re-measured in full on **Dec 26, 2026** for the client (96 test files, 810 tests passed) and server (60 suites, 853 tests passed) and the AI service (449 tests passed):

| Layer | Lines | Statements | Functions | Branches | Exact command |
|---|---:|---:|---:|---:|---|
| Client | 85.90% | 85.90% | 76.98% | 80.54% | `cd client && npm run test:coverage -- --minWorkers=1 --maxWorkers=1` (Vitest + v8 coverage) |
| Server | 84.86% | 81.88% | 85.34% | 69.31% (about 69 of every 100 decision paths were taken) | `cd server && npm run test:coverage -- --runInBand` (Jest coverage) |
| AI service | 81.11% (about 81 of every 100 statements were run by tests) | 81.11% | — (pytest-cov does not report function coverage) | 68.09% (about 68 of every 100 decision paths were taken) | `cd ai-service && pytest --cov=app --cov-branch` (pytest-cov, in `requirements-dev.txt`) |

These are a dated snapshot and will drift as code changes; rerun the commands for current figures. The server figures are Jest's reported "All files" totals (`collectCoverageFrom: src/**/*.ts`, excluding `src/server.ts` and declaration files; test files are not counted). The client figures are derived from the v8 run's `coverage/lcov.info` excluding test files (`src/__tests__/`, `*.test.*`), the test setup, and `.eslintrc.cjs`, because the configured client reporter counts test files in its "All files" total (80.25% lines/statements, 78.3% functions, 83.8% branches in the same run, including build/vendor files), which would flatter the result. The AI-service figures are coverage.py totals over `app/` (29 files, 4,409 statements, 1,360 branches; combined statement+branch coverage 78.04%); test files are not counted, and live Gemini/Azure/vision paths that need real provider keys are largely unexercised (mocked or skipped), which pulls the total down. The same figures are shown on the About page.

The server suite covers auth, recipes CRUD + search/filter, meal plans (with realtime broadcasts), grocery aggregation, nutrition rollups, and the AI proxy routes (recommend / similar / plan-week / chat / pantry-parse / pantry-vision / footprint / interactions / capabilities) with the Python service mocked at the `aiClient` boundary. The AI suite covers TF-IDF + LSA + collab training, hybrid recommendation ranking, similar-recipe lookup, both heuristic and LLM-fallback paths of the week-planner (across all four objectives), sustainability scoring, TTL-LRU cache invariants, the cooking-assistant chat (Gemini mocked), the smart pantry parser, the pantry-vision graceful-degradation path, and the capabilities probe.

### 📊 Recommender evaluation

`ai-service/eval/run_eval.py` runs a leave-one-out pantry-completion proxy across 64 seed recipes (seed = 42, 30 % of ingredients masked per query, top-k = 10):

| Strategy | Recall@5 | Recall@10 | MRR | NDCG@10 | Median latency |
|----------|---------:|----------:|------:|--------:|---------------:|
| TF-IDF   | **1.00** | **1.00**  | 0.915 | 0.937   | 1.54 ms |
| LSA      | **1.00** | **1.00**  | 0.908 | 0.931   | 1.57 ms |
| Collab   | 0.11     | 0.25      | 0.057 | 0.101   | 1.65 ms |
| Hybrid   | **1.00** | **1.00**  | 0.915 | 0.937   | 1.73 ms |

On the bundled seed corpus the lexical signal saturates Recall, so TF-IDF and the hybrid are tied; the LSA signal trails by < 1 NDCG point. The collaborative-filtering channel is cold-start by construction (no real user interactions in the seed data) — it earns its keep once `POST /interactions/record` is fed from production telemetry. Methodology and rerun instructions are in [`ai-service/eval/README.md`](ai-service/eval/README.md).

### 🔎 Semantic search + labeled AI evaluation

"Search by meaning" on the Recipes page ranks the library with the same TF-IDF + LSA index (no LLM call, guests included, keyword fallback if the AI service is down). `ai-service/eval/run_ai_eval.py` scores search, hybrid recommendation, and similar-recipe lookup against a labeled dataset (`ai-service/eval/datasets/ai_eval_dataset.json`: 75 search queries, 42 recommendation cases, 42 similar cases and 18 dietary/allergen cases over the 134-recipe expanded corpus — bundled 64 + 70 library seed recipes; labels written from corpus contents, so defensible-but-unlabeled recipes count against precision). The new cases are harder and the corpus is larger than the earlier 50/30/30 run over 64 recipes, so these numbers are not comparable with the old ones — a lower number here does not mean the ranking got worse. Measured locally (in-process after one warm-up call per task; rankings are deterministic, latency varies by machine and is recorded in the report rather than quoted here):

| Task | Cases | Precision@5 | Precision@5 ceiling-normalized | Recall@10 | MRR | Hit@5 |
|---|---:|---:|---:|---:|---:|---:|
| Semantic search | 75 | 0.3787 | 0.6593 | 0.7285 | 0.8446 | 0.9467 |
| Recommend (hybrid) | 42 | 0.4333 | 0.7008 | 0.7878 | 0.9484 | 1.0000 |
| Similar (TF-IDF) | 42 | 0.4524 | 0.5814 | 0.5566 | 0.8091 | 0.9762 |

How to read these: Hit@5 (how often a labeled right answer appears in the first five results) is the headline reliability number; MRR (mean reciprocal rank, rewarding a higher first right answer; 1.00 = first every time); Precision@5 (share of the first five slots labeled right — held down because each case labels only a few right answers); Precision@5 ceiling-normalized (raw precision@5 as a share of the highest score those labels allow; 1.00 would mean the top five held every labeled right answer they could hold); Recall@10 (share of all labeled right answers found in the first ten; for similar, computed over a top-5 list). Safety in the same run: allergen violations 0/272 returned results across the 18 dietary cases (hard filter, expected 0), dietary-tag violations 0/90, and ingredient-matching false-positive/false-negative rates 0.0000 over 56 labeled pairs. Limitations: small, clean 134-recipe corpus (absolute numbers do not transfer to production), one author labeler, and no real user interaction data — treat the numbers as a regression signal between changes, not an absolute quality claim. Full methodology, per-case detail, and limitations are in `ai-service/eval/reports/ai_eval_report.md`; CI reruns the evaluation on every push and uploads the reports.

Human rating check (Dec 24, 2026, single rater — the project author, expected labels hidden while rating; report in `ai-service/eval/reports/human_eval_results.md`): agreement 0.820 (human judgment matched expected labels on 191 of 233 rated search results), Cohen's kappa 0.64 (agreement well above chance; 0 = chance, 1 = perfect), human precision@5 0.48 (about 48% of shown results per query judged relevant, vs 0.44 by expected labels), 42 disagreements (29 human-accepted but unlabeled, 13 labeled but human-rejected). Limitation: one rater who built the system, so not independent validation and no inter-rater agreement is available.

Retrieval grounding is measured separately by `ai-service/eval/eval_rag.py` (8 hand-written pantry scenarios, including vegan and vegetarian requests; report in `ai-service/eval/reports/rag_eval_report.md`). Dec 24, 2026 run: mean context precision 1.00 (every retrieved recipe shared at least one pantry ingredient — a weak relevance bar), allergen safety 1.00 (no retrieved recipe contained a scenario allergen, using the product's whole-word allergen semantics, so coconut milk is not dairy), groundedness 1.00 with 0 hallucinated dish names (corpus dishes named in the suggestion that retrieval never supplied) and a retrieved recipe named in all 8 scenarios. Limits, plainly: that run had no LLM key configured, so the local fallback suggestion text was measured, not Gemini. Gemini-generated responses were measured separately by `ai-service/eval/eval_gemini.py` (8 fixed scenarios, run by the project owner locally on Dec 24, 2026 with the key in a local `.env`; model `gemini-3.5-flash-lite`, 8 calls, temperature 0; report in `ai-service/eval/reports/gemini_eval_report.md`): mean groundedness 1.0 (share of named corpus dishes that retrieval actually supplied), 0 hallucinated dish names, a retrieved dish named in 8/8 scenarios, 0 unsafe (allergen) recommendations, median latency 1810.2 ms. Invented ingredients, quantities or nutrition claims in prose are not measured by either run, and 8 scenarios over a 64-recipe corpus are a regression signal only, not a hallucination rate.

### ⚡ Performance & reliability

- **Measured AI latency** is recorded per run in `ai-service/eval/reports/ai_eval_report.md` (in-process median/p95 per task). It varies by machine and excludes HTTP, auth, and database time, so it is **not** a live page-speed claim; live speed also depends on free-tier wake-up (~30–60 s after idle) and the visitor's connection, so no live latency figure is quoted.
- **Degraded, not down:** `GET /api/health` is a deep check (MongoDB + AI service, 2 s timeouts, 10 s cache). Mongo down → `503 down`; AI down → `200 degraded` with `success: true`, and the core app (recipes/pantry/planner/grocery/nutrition) keeps working without AI.
- **AI fallbacks:** chat, planner, recommendations, substitutes, and vision degrade to local/heuristic paths when Gemini is unavailable or unconfigured; recipe generation and verification fail gracefully rather than inventing results. Search-by-meaning has a keyword fallback if the AI service is down.
- **Rate limits that do not punish browsing:** read-only requests are exempt from the global limit (shared hosting-proxy IPs); writes/auth keep their limits and AI endpoints are limited per account (30 requests / 15 min, IP fallback for guests, admins exempt).
- **Observability:** Prometheus `/metrics` on both services (request counters, latency histograms, LLM call counters, cache hit/miss); the admin operations page summarizes server traffic plus AI availability (timed health probe + recent health-check history), AI request/LLM failure counts and slowest AI endpoints from the AI service's metrics, behind admin auth. Correlation IDs (`X-Correlation-ID`) through logs and downstream calls, structured pino logs, OpenAPI/Swagger at `/api/docs`.
- **Client caching:** installable PWA with stale-while-revalidate caching of read-only recipe/capabilities endpoints; route-level code splitting with skeleton fallbacks.
- **Data safety:** weekly age-encrypted off-server backup; restore is transactional and hardened (tombstones, no password/session revival, roles never roll back, zero-admin restores refused — see Backup & restore).
- **AI evaluation limitations (transparency):** the labeled evaluation covers only search/recommend/similar over a small, clean 134-recipe corpus with one author labeler and no real user interaction data. Gemini also has a Dec 26, 2026 expanded live run (48 synthetic, author-written cases, scorer-fixed harness at 9bcc139; report in `ai-service/eval/reports/expanded_eval_live_report.md`): 47/48 passed (cases passing every check for their category), median latency 1108.78 ms (typical call time) — chat grounding 12/12, meal plan 12/12 (complete day/slot coverage, no term violations), pantry-photo 12/12 with precision/recall 1.0 (every listed item expected / every expected item found; synthetic text descriptions, not real photos, so not a vision score), recipe generation 11/12 (only gen-05 failed — a scorer bug flagging "* 100g tofu, crumbled" though tofu was allowed, fixed Dec 27, 2026; all-or-nothing against a strict 20-ingredient allowed list, so not a safety rate). Gemini verifier live Dec 27, 2026: full 60/60 cases, 44 Gemini calls, tp=23 fp=1 (alg-05) fn=0, flag precision 0.9583 / recall 1.0 (share of flags that should flag / share of should-flag cases flagged); repeated-run variability live: 2x48 cases (96 calls), 43/48 each repeat, mean pass rate 0.8958 (average share passing per repeat), stdev 0.0 (spread across repeats), flipping 0, unanimous fails plan-04, plan-10, gen-03, gen-05, gen-09. Author-labelled, regression/stability signals only. Earlier same-day runs passed 33/48 twice because the scorer flagged allowed ingredients with prep descriptors and safe compounds (peanut butter, plant milks) and the meal-plan prompt gave only a bare dietary label; the jump mainly reflects fixing those measurement bugs, not a proven model improvement. One synthetic run is a regression signal only. Real-photo vision (image-level ingredient classification — a set of names per image, not object detection, quantity estimation, or complete inventory accuracy) was measured separately on Dec 27, 2026 (120-image stratified sample, seed 42, strata all '6+ labels' so every sampled photo was dense; of AICook v1 — 516 real fridge photos, 30 ingredient classes, MIT licence, Karel Cornelis, Roboflow Universe `karel-cornelis-q2qqg/aicook-lcv4d`, images not committed; model `gemini-3.5-flash-lite`; report in `ai-service/eval/reports/vision_eval_live_report.md`): strict precision 0.7461 (share of all named items that were actually labelled), vocabulary precision 0.9517 (share of named items within the 30-class vocabulary that were actually labelled), recall 0.7102 (share of labelled items named — about 29% missed), strict F1 0.7277 / vocabulary F1 0.8134 (combined precision/recall scores); counts tp=1005 (correctly named), fp strict=342 / fp vocab=51 (named but not labelled, all items / only the 30 classes), fn=410 (labelled but missed). Micro_vocab filters named items to the 30 labelled classes, so correctly named items outside that vocabulary do not count against vocab precision — 291 of the 342 strict false positives were outside the 30 classes and may have been correctly named but unlabelled. Strict figures were re-scored Dec 27, 2026 from the resumed checkpoint of the same run (no new Gemini calls), so they describe the same predictions, not a new model run. Limits: one fridge, fixed camera, 120 images, one run — a regression signal, not general fridge performance. An earlier 30-image run scored nearly identically (0.9569/0.7093/0.8147), so the larger sample confirms the estimate rather than showing improvement. A category-checklist prompt revision measured fresh Dec 27, 2026 was worse (recall 0.6834, strict precision 0.6962) and was reverted; figures above are the restored prompt's. A second-dataset check Dec 28, 2026 (Fridge detection merged v1, 120 stratified images, 0 SHA-256 duplicates vs AICook, provenance/multi-kitchen unproven) scored recall 0.6783 (share of labelled items named), vocabulary precision invalid/withdrawn (scored against AICook's vocabulary by mistake, Dec 28, 2026 correction) and strict precision 0.3049 (provisional) (share of all named items labelled) — but its labels are sparse (6.7 labelled items/image vs AICook's 11.8, model naming 14.9/image, 1,004 of 1,240 strict false positives outside its ~20 classes), so strict precision there mostly measures label completeness; no comparable vocabulary figure exists and re-scoring is impossible (all datasets shared one checkpoint file, each `--fresh` run overwrote the previous predictions, and no per-case rows survive — corrected figures need fresh live runs; checkpoints are now per-dataset). A third, densely labelled dataset Dec 28, 2026 (fridge-object v1, 7,358 images, 76,800 annotations, 10.44 annotations/image, CC BY 4.0, 120 stratified images, 0 SHA-256 duplicates vs AICook and the merged set, provenance/multi-kitchen unproven) scored strict precision 0.4869 (share of all named items labelled), vocabulary precision invalid/withdrawn (same scorer bug) and recall 0.3618 (provisional) (share of labelled items named — about 64% missed, 658 of 1,031), counts tp=373, fp strict=393 / fp vocab=78, fn=658. Dense labels remove the sparse-label excuse: recall there is genuinely far worse than AICook's 0.7102 (or that dataset's label granularity/definitions differ in ways one summary cannot separate), the model naming only 6.4 items/image against 11.2 on AICook — so vision recall is dataset-dependent and no generalization claim is made. A canonical-name prompt re-run Dec 28, 2026 improved fridge-object only slightly (recall 0.3637, strict precision 0.5013, both provisional; vocabulary figure withdrawn) and its AICook re-run stopped incomplete at 103/120, so no headline comparison yet. the Evaluation page is generated from the checked-in report artifacts including the latest verifier/variability/cross-dataset results, and all AI answers can be wrong. Sustainability figures are rough published-average (Poore & Nemecek 2018) estimates; nutrition values are estimates, not medical advice.

---

## 👥 Team & contributions

MealMate is a CS628 (Software Architecture) masters project (Team T03) at City University of Seattle, built by **Sumit K C**, **Thao Bui**, and **Vishal Krishna Kumar** (instructor: Prof. Sivakumar Visweswaran).

Sumit's contribution: the RAG service, API connections, React pantry interface, and assistant integration. Apart from that, the work was built and reviewed as shared team work across four areas — the website and guest experience; the server, data, and realtime updates; the AI service (recommendations, assistant, planner, verification, vision, fallbacks); and testing, CI, hosting, and documentation. Those shared areas are not attributed to individual members. The same structure is shown on the live [About page](https://mealmate-ai.sumitkc74.com.np/about).

---

## AI-assisted development

I used AI-assisted development tools to help draft and expand parts of MealMate.ai, including many tests and documentation. I reviewed the changes against the intended behavior, verified the test results, and remain responsible for what is included in this repository.

---

## 📂 Project layout

```
mealmate/
├── client/              React + Vite SPA
│   ├── src/components/  UI primitives, layout, recipes, error boundary
│   ├── src/hooks/       useAuth, useRecipes, useRecommendations, …
│   ├── src/pages/       Routed pages
│   └── Dockerfile       Multi-stage Vite → nginx
├── server/              Node + Express API
│   ├── src/models/      Mongoose schemas (User, Recipe, MealPlan, GroceryList)
│   ├── src/controllers/ Auth, recipes, meal-plans, grocery, nutrition
│   ├── src/routes/      Express routers + Zod validation
│   ├── src/services/    aiClient (axios → ai-service)
│   ├── src/scripts/     seedRecipes.ts
│   └── Dockerfile       Multi-stage Node build
├── ai-service/          FastAPI + scikit-learn + Gemini
│   ├── app/             main, recommender, planner, chat, pantry_parser, gemini, schemas, config
│   ├── data/recipes.json  bundled training set (64 recipes, multi-cuisine)
│   └── Dockerfile       Python 3.12-slim
├── docker-compose.yml   Mongo + ai-service + server + client
└── .github/workflows/   CI: lint, typecheck, test, docker build
```

---

## 🌐 Live deployment (free tier)

| Piece | Host | Notes |
|---|---|---|
| Client | Vercel | auto-deploys on push to `main` |
| Server + AI service | Render free tier | Auto-deploy on commit (`render.yaml`); spins down when idle, so background timers pause overnight and catch up on wake |
| Database | MongoDB Atlas free M0 | replica set; server disk is cache only, never persistent storage |
| Email | Resend | password-reset / deletion mail (Render free tier blocks outbound SMTP) |

`GET /api/health` is a **deep health check**: it pings MongoDB and the AI service (2 s timeouts, 10 s cache). Mongo down → `503 down`; AI down → `200 degraded` with `success: true` (core app works without AI). Kubernetes manifests under `k8s/base/` are checked in but **not deployed**; server/AI are pinned to 1 replica (single-process RAG coordinator/timers, per-replica in-memory index).

## 🔐 Security notes

- Passwords are hashed with `bcryptjs` (cost 10); policy 8–128 chars, letter + number; login lockout with decaying attempt window.
- JWT in an httpOnly cookie, HS256, 7-day expiry; `tokenVersion` revokes sessions on password reset / force sign-out / restore.
- API: `helmet`, CORS allow-list, `express-rate-limit` (AI limiter keyed per account), body-size limits, admin routes role-gated.
- Validation: every request body / params / query is validated with Zod before the controller runs.
- Concurrency: admin-invariant guard transactions, atomic favorites, version-checked grocery regeneration, account-scoped offline queue, serialized RAG refresh with retry-on-failed.
- `.env` files are gitignored; secrets live only in the Render/Vercel dashboards.

---

## 📜 License

Academic project — CS628 Spring 2026, City University of Seattle.

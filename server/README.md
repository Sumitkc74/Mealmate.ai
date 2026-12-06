# MealMate Server

Node.js + Express + TypeScript + MongoDB backend.

## Scripts

```bash
npm install         # install deps
npm run dev         # start dev server with tsx watch (http://localhost:5000)
npm run build       # compile TS -> dist/
npm start           # run compiled server
npm run lint        # ESLint
npm run typecheck   # TS check
npm test            # Jest + Supertest
npm run test:coverage
```

## Stack

- **Express 4** + **TypeScript** (strict)
- **Mongoose 8** for MongoDB
- **JWT** auth + **bcryptjs** password hashing
- **Zod** for env + request validation
- **Pino** structured logging + **morgan** access logs
- **Helmet**, **CORS**, **compression**, **express-rate-limit**
- **Jest** + **Supertest** + **mongodb-memory-server** for tests
- Centralized error handler & async wrapper

## Env

Copy `.env.example` → `.env` and fill in values.

## Health Check

`GET /api/health` → deep check `{ success, status, checks: { mongo, ai } }` (Mongo down → 503; AI down → 200 `degraded`).

## Current state (6 Dec 2026)

537 Jest tests (41 suites). Requires MongoDB **replica set** (transactions; standalone refused at startup). Guest AI gating, admin-only recipe delete + suggestion queue, one grocery list per plan with portions, account-deletion grace + explicit recovery, backup/restore with account tombstones and credential preservation, per-account AI rate limit (30/15 min). Live on Render free tier (Manual Deploy).

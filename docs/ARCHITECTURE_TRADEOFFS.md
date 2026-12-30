# Architecture trade-offs (plain-English summary)

Why MealMate is built the way it is, and what each choice costs.
Detail lives in `SYSTEM_DESIGN.md`, `docs/adr/`, `AUTH_SYNC.md`,
`BACKUP_RECOVERY.md`, and `REGIONAL_PRICING.md`; this page is the
portfolio-readable summary. Current topology: Vercel client, Render
server + AI service (free tier, spin down when idle), MongoDB Atlas
M0.

## Guest-first, local data, migrate on sign-in

Guests use every non-AI feature with data only in their browser;
signing in merges it into the account once. This makes the demo
usable with no account and no server cost per guest. Cost: two data
paths (local store + API) and a merge step that must never lose or
double-upload items — covered by the migration/recovery tests in
`AUTH_SYNC.md`. AI stays sign-in-gated (plus a capped, labelled
guest demo) because model calls cost quota.

## Estimates are labelled, never dressed as measurements

Sustainability CO₂, grocery reference prices, and currency
conversion all show their source and date, and say "estimate" or
"built-in approximate rate" when that is what they are. Cost: more
UI text and more plumbing (source/date fields end to end). Benefit:
every number on screen can be defended — see `DATA_QUALITY.md`
and `REGIONAL_PRICING.md`.

## TF-IDF/LSA retrieval first, hosted LLM second

Recipe search and recommendations run on a local TF-IDF + LSA index
with hard allergen/dietary filtering; the hosted LLM only writes
prose around retrieved, screened results. This is fast, free, and
cannot invent a recipe that bypasses the allergy screen. Cost:
weaker semantic matching than embeddings (ADR 0001/0002), and the
index lives in the AI service's memory, so it is rebuilt on restart
and the service is single-replica.

## Realtime by cache invalidation, offline by queue

Other sessions of the same account get socket events that invalidate
React Query caches; the server stays the source of truth. Offline
grocery edits queue locally, account-scoped, and replay on
reconnect; permanent rejections drop, transient failures retry.
Cost: no conflict resolution beyond last-write-wins per edit, and
only grocery edits queue offline. Benefit: no CRDT complexity for a
single-user-per-account app.

## Insert-only seeding, wholesale restore

Library seed scripts never overwrite a recipe already in the
database, so in-app edits survive a re-seed — but seed-data fixes
then need a manual admin edit to reach live copies (see
`DATA_QUALITY.md`). Backup restore replaces data wholesale with
tombstones so deleted accounts/recipes never revive; there is no
point-in-time or per-user restore. Both favour "never silently
undo a human's change" over convenience.

## Free-tier hosting, persistent caps

Everything runs on free tiers, so services sleep when idle and the
client wakes them on load. Abuse caps (guest generative demo
30/day global, 3/day per IP; AI cost limiter 30/15 min per
account; global write limiter; auth limiter 20/15 min) are
Mongo-backed counters, so restarts and extra instances share
counts and a restart cannot reset the brute-force count. The
guest demo fails closed if Mongo is unreachable; the rate
limiters fall back to in-process counting while Mongo is briefly
down rather than failing every request, so that window is a
guardrail, not a hard guarantee. Guest-demo
single concurrency remains per process.

## What would change first at real scale

1. Persistent job store and distributed concurrency for the
   guest demo (caps/rate limits are already Mongo-backed).
2. Embedding-based retrieval behind the same allergen screen,
   measured against the current TF-IDF eval before switching.
3. Point-in-time backups and a staging environment that mirrors
   production data shape for restore drills.

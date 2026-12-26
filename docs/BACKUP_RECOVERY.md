# Backup and recovery

Verified against the code on 2026-12-23 (admin routes, `backupAuth`,
`backupLimits`, restore service). This is the operator runbook; the
weekly encrypted download itself runs outside the app.

## What is backed up

- `GET /api/admin/backup` exports the full database as one JSON file
  (`mealmate-backup-YYYY-MM-DD.json`), including the account/recipe
  tombstone collections, so a restore never revives a deleted account,
  an old password, or a deleted recipe.
- Response headers report the plain and gzipped sizes, and the export
  warns when it has outgrown the in-app restore limit
  (`server/src/utils/backupLimits.ts`).
- The unattended weekly job downloads this file and stores it
  age-encrypted. The app itself keeps no backup copies.

## Who can download / restore

- Download: an admin session, or the `X-Backup-Token` shared secret
  (`BACKUP_TOKEN` env var, at least 32 characters; constant-time
  compare; token auth is off when the env var is unset/short).
- Restore: `POST /api/admin/restore`, admin session only — the backup
  token cannot restore. The body is the backup JSON, plain or gzipped
  for exports over the plain limit; the service validates before
  writing, and scheduled deletions are paused during a restore.

## Restore drill (do this before you need it)

1. Take a fresh backup download and note its size headers.
2. Restore it into a scratch/staging database — never rehearse on
   production. Confirm the restore response reports the expected
   collection counts.
3. Sign in as admin, open Operations, and check the background jobs
   show recent runs; open Recipes and confirm the library count.
4. Confirm a previously deleted test account cannot sign in
   (tombstone check) and a scheduled deletion held by the restore is
   only released explicitly from the admin deletion-requests page.
5. Record the drill date and backup file used.

## Recovery from a real loss

1. Provision MongoDB, set the server env vars (including a fresh
   `BACKUP_TOKEN`), and deploy server + AI service.
2. Sign in as admin and restore the newest encrypted backup
   (decrypt locally first; never upload the age key).
3. Run the checks in step 3–4 of the drill, then release any held
   deletion requests deliberately, one by one.
4. Trigger the AI recipe search update from Operations so search and
   recommendations rebuild from the restored recipes.

## Limits

- A backup is only as fresh as the last successful weekly download;
  anything created after it is lost in a full-database loss.
- Restore replaces data wholesale; there is no point-in-time or
  per-user restore in the app.

## Automated validation (local, in-memory only)

Restore behaviour is covered without touching a live database by
`server/src/__tests__/restore.test.ts` and
`server/src/__tests__/restoreRoundTrip.test.ts` (in-memory Mongo):
export → restore round trip, tombstones preventing deleted
accounts/recipes and old passwords from reviving, scheduled
deletions held during restore, oversized/gzipped payload handling,
and validation-before-write so a malformed backup writes nothing.
Guest migration, offline queue recovery, and realtime invalidation
have the equivalent matrix in `AUTH_SYNC.md`. Still manual/human:
the staging restore drill above, a real second-device session, and
real network loss mid-request.

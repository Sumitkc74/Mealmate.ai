# Guest data, sign-in migration, and offline sync

How MealMate keeps data consistent across the three states a visitor
can be in: guest (no account), signed in online, and signed in offline.
The behaviour below is demonstrated end to end by
`client/src/__tests__/authSyncDemo.test.ts` (real guest store,
migration and offline queue; only the HTTP boundary is mocked), with
focused unit coverage in `guestMigration.test.ts`,
`useGuestMigration.test.tsx` and `offlineSync.test.tsx`.

## Guest mode

Guests use the non-AI features (pantry, planner, grocery, adding
recipes) with data kept only in the browser's local storage
(`client/src/stores/guestStore.ts`). Nothing is sent to the server.
AI features stay visible with a sign-in note; they are never hidden.

## Guest -> sign-in migration

On sign-in, `migrateGuestData` (`client/src/lib/guestMigration.ts`,
triggered once per account by `useGuestMigrationOnSignIn`) uploads the
guest data and then clears the guest store:

- Recipes are posted first; the plan's slots are remapped from guest
  recipe ids to the new server ids before the plan is posted, so a
  plan never references a recipe that failed to upload.
- The pantry is merged, not overwritten: same-name quantities are
  summed (account 2 pcs + guest 3 pcs = 5 pcs).
- Allergies and dietary preferences merge as a union; grocery lists
  are regenerated from the migrated plan.
- Anything that fails is kept in the guest store for the next sign-in
  to retry, and already-migrated items are not uploaded twice (kept
  server ids are reused). If the session check itself fails, nothing
  is touched.

## Offline queue and recovery (signed in)

Grocery edits made while offline are queued in local storage
(`client/src/lib/offlineSync.ts`), stamped with the account id:

- On reconnect (or on mount while online, or on sign-in) the queue
  replays each edit as its normal PATCH and removes it only after the
  server accepts it.
- A retryable failure (network error, 5xx, 401/403) keeps the edit
  queued for the next attempt; only permanent rejections
  (400/404/409) drop it, so a stale edit cannot retry forever.
- Edits made during a replay are not lost: a merge into an entry
  being flushed mints a new entry id, and concurrent flushes share
  one pass so nothing is sent twice.
- The queue is account-scoped: a different account signing in on the
  same browser neither flushes nor deletes the first account's queued
  edits; they sync when that account returns. Cached grocery lists
  are likewise keyed per account.

## Authenticated sync

Signed-in state is server-backed (httpOnly session cookie; `useMe`
restores the session on load). Meal-plan and grocery changes also
propagate in realtime to other open sessions of the same account
(`useMealPlanRealtime`, `useGroceryRealtime`, cross-tab sync), and
React Query caches are invalidated after migration so the UI shows
the merged account data, not the pre-migration snapshot.

## Recovery validation

Beyond the narrative test above, recovery is covered by
`client/src/__tests__/authSyncRecovery.test.ts`:

- A queued offline edit survives a reload (storage is the only
  carry-over) and replays exactly once.
- Corrupted queue storage (invalid JSON, non-array shape) reads as
  an empty queue instead of crashing replay; malformed entries are
  dropped while well-formed entries in the same queue still replay
  (`getOfflineGroceryQueue` validates every entry).
- A queued edit overlays a refetched server list in the UI until
  it syncs, and never overlays another account's view.
- A corrupted cached grocery list is evicted, never served.

Guest migration failure/retry, account-scoped replay, 401/403
retention, and permanent-rejection dropping are covered in
`guestMigration.test.ts`, `useGuestMigration.test.tsx`,
`offlineSync.test.tsx`, and `authSyncDemo.test.ts`. Not covered by
automated tests: a real second device/browser session and real
network loss mid-PATCH — those need a manual check on the deployed
app with a disposable account.

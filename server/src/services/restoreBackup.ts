import mongoose, { Types } from 'mongoose';
import { AppError } from '../utils/AppError';
import { DeletionRequest } from '../models/DeletionRequest';
import { User } from '../models/User';
import { slugifyRecipeTitle, COMMUNITY_OWNER_ID } from '../models/Recipe';
import {
  bumpAdminInvariantGuard,
  pauseDeletionWorker,
  resumeDeletionWorker,
} from './accountDeletion';

/** The only backup format this restore understands. */
export const BACKUP_FORMAT_VERSION = 1;

/**
 * Password value written for an account restored with no live copy:
 * not a bcrypt hash, so no candidate password ever matches it
 * (bcrypt.compare returns false). The owner sets a real password
 * through the forgot-password flow; see the restore header.
 */
export const RESTORE_RESET_REQUIRED_PASSWORD = '!password-reset-required-after-restore!';

/**
 * Collections with exactly one row per `key` (enforced by a unique
 * index): one row per background job, one settings row, one link-check
 * report. These are matched on `key` during a restore, not `_id`
 * (see the import loop).
 */
/**
 * The only collections a restore may write. The backup export dumps
 * the whole database, but a restore file is attacker-shaped input
 * once it leaves the server (a tampered "backup" handed to an admin):
 * without an allowlist it could write arbitrary collections (e.g.
 * plant documents in a collection a future feature trusts, or bloat
 * the database). Unknown collections are rejected outright in
 * validateBackupFile — nothing is imported. `adminguards` is the
 * admin-invariant guard row the export legitimately contains.
 * Keep in sync with src/models/* plus that guard collection.
 */
export const RESTORABLE_COLLECTIONS = new Set([
  'users',
  'recipes',
  'mealplans',
  'grocerylists',
  'recipesuggestions',
  'deletionrequests',
  'accounttombstones',
  'recipetombstones',
  'usernotices',
  'deletionsettings',
  'loginsecuritysettings',
  'linkcheckreports',
  'opsrunreports',
  'reverifyrunreports',
  'serviceavailabilities',
  'adminguards',
  'abuseunblocks', // legacy collection in older backups
]);

/**
 * Transient collections with no restore value: rate-limit / AI usage
 * counters are short-lived fixed-window buckets (hashed IPs, TTL
 * expiry). The backup export excludes them; a backup taken while
 * they were still exported restores fine — the section is dropped
 * here, never imported, so stale caps are not resurrected.
 */
export const TRANSIENT_COLLECTIONS = new Set(['aiusagecounters']);

const SINGLETON_COLLECTIONS = new Set([
  'opsrunreports',
  'reverifyrunreports',
  'deletionsettings',
  'loginsecuritysettings',
  'linkcheckreports',
]);

/** What a restore did, in the shape the admin endpoint returns. */
export interface RestoreReport {
  /** Documents landed per collection — verified against the live DB, not
   * just attempted. A collection only appears here once its documents
   * were counted back. */
  imported: Record<string, number>;
  /** Per-collection verification: what the backup asked for, what the
   * live DB holds afterwards, and the bulkWrite counts behind it. */
  verified: Record<
    string,
    { expected: number; landed: number; upserted: number; modified: number }
  >;
  /** Scheduled requests reconciled against the restored users. */
  reconciled: {
    completed: number;
    keptScheduled: number;
    /** Legacy requests (from before the public flow was removed) cancelled. */
    cancelledLegacy: number;
    /**
     * Live deletion decisions the restore deliberately did not
     * overwrite: a request whose status was already `cancelled`,
     * `deleting`, or `completed` keeps its whole live document, even
     * when the backup holds it as `scheduled`. A restore never re-arms
     * a deletion the owner already cancelled, and never un-claims or
     * re-opens one already in flight or finished.
     */
    preservedCancellations: number;
    /**
     * Imported `scheduled` / `deleting` requests held for an admin to
     * release: the sweep skips them until then, so a restore into an
     * empty database cannot delete an account on a decision made
     * after the backup was taken.
     */
    heldForReview: number;
    /** Deletion tombstones applied (live + backup + completed
     * deletion requests) before any user data was imported. */
    tombstonesApplied: number;
    /** Backed-up documents suppressed because their owner is
     * tombstoned (the deleted account and its data stay gone). */
    suppressedTombstoned: number;
  };
  /** Things deliberately not done (see the restore notes). */
  skipped: string[];
}

/**
 * Restore a backup file produced by GET /api/admin/backup. The export is
 * plain JSON, so ObjectIds and Dates arrive as strings — they are revived
 * here before import, or the restored documents would not match anything:
 * a user whose _id is a string can sign in (login looks the email up) but
 * every later authenticated request fails, because `protect` looks the
 * token's subject up by ObjectId.
 *
 * The import REPLACES by _id (replaceOne + upsert), so a restored
 * document equals the backup document exactly: a field the backup does
 * not have does not survive on the live copy. Re-running a restore is
 * still safe — a document already present is replaced with the exported
 * copy, and a document missing from the file is left alone. Nothing is
 * ever deleted from the live DB by a restore.
 *
 * The five singleton collections (one row per `key`, enforced by a
 * unique index) are the exception: they are matched on `key`, not
 * `_id`. A running server writes its own rows within seconds of
 * booting, so a restore over a booted database would otherwise try to
 * insert a second row with the same key and abort the whole restore
 * with a duplicate-key conflict. A backup row replaces the live row
 * for its key, keeping the live `_id`; a key with no live row falls
 * back to the normal _id upsert. Verification counts the effective
 * ids, so key-matched rows verify under their live _id.
 *
 * The whole import + reconcile runs in ONE transaction, so a failure
 * halfway (e.g. a duplicate-key conflict with live data) rolls the
 * database back to its pre-restore state instead of leaving a
 * half-restored one. Transactions need a replica set — this endpoint
 * does not fall back to a non-transactional import.
 *
 * After the import, every collection is verified: each restored _id
 * must be present in the live DB. A mismatch fails the restore loudly
 * (the transaction aborts) instead of returning a success report for
 * a partial restore.
 *
 * The deletion worker is paused for the whole restore (import +
 * reconcile) and resumed in a finally block, so a failed restore never
 * leaves it paused.
 *
 * Scheduled deletions are reconciled before the worker resumes: a
 * restored `scheduled` request whose account no longer exists is marked
 * `completed` (the account is already gone); the rest stay scheduled.
 * Requests left over from the removed public deletion-request flow
 * (pending-confirmation / pending-approval / rejected / flagged) can
 * never proceed — there is no public flow anymore — so they are
 * cancelled outright and counted, not left live.
 *
 * A restore never overwrites a deletion decision made after the backup
 * was taken: for `deletionrequests`, a live request whose status differs
 * from the backup's keeps its WHOLE live document — the replace is
 * skipped for that row, so nothing the live record holds (notably the
 * sweep's `claimedAt`) is lost to an older backup copy. Without this,
 * restoring a backup that holds a request as `scheduled` would re-arm
 * a deletion the owner already cancelled, and replacing a live
 * `deleting` request with a pre-claim backup would drop its claim and
 * strand it (the sweep's stale-claim reclaim needs `claimedAt`).
 * Preserved decisions are counted in the report.
 *
 * Every imported `scheduled` or `deleting` request is held for an
 * admin to release before the worker resumes: the guard above only
 * protects decisions the target database already holds, so a restore
 * into an empty database would otherwise re-arm a deletion cancelled
 * after the backup was taken. Held requests are invisible to the
 * sweep (both its due-claim and its stale-claim reclaim) until an
 * admin releases them; the owner can still cancel a held `scheduled`
 * request, and the admin can cancel or release it.
 *
 * Restored users never keep a tokenVersion any existing JWT could
 * match: each restored user is written with
 * `max(live, backup) + 1` (backup + 1 when there is no live copy),
 * read inside the transaction. Without this, restoring an older
 * backup would roll tokenVersion back and revive a still-unexpired
 * JWT that a password reset or forced sign-out had revoked. Every
 * restored account must sign in again after a restore.
 *
 * Restores are serialized in-process (a queue) and inside the
 * transaction the shared admin guard is bumped first, so a restore
 * serializes against demotions, admin deletes, promotions, and
 * deletion scheduling: none of them can interleave with the import
 * and leave zero admins. As a backstop the post-restore admin count
 * is recounted in the same transaction — a restore that would remove
 * the last admin (e.g. a tombstone purge deleting the sole admin;
 * the import itself can no longer demote anyone — see roles below)
 * aborts with a conflict and imports nothing. (A backup with no
 * admin restored into a database with no admin is allowed: disaster
 * recovery of an admin-less backup must not be blocked.)
 *
 * Restored recipes get `normalizedTitle` recomputed from the title
 * (the native-driver import bypasses the model hook that maintains
 * it, and a partial unique index enforces it). Duplicate titles —
 * within the backup, or against a live recipe the backup does not
 * replace — are suffixed (`Title (2)`, slug/normalizedTitle to
 * match) instead of landing as duplicates that would abort the
 * restore on the index or be folded away at next boot.
 *
 * Live transient user state survives: password-reset tokens and
 * login-lockout fields are not in the backup (the export strips
 * them), so replacing the user document would silently clear a live
 * lockout and kill an outstanding reset link. For a user with a live
 * copy those fields are carried over from the live document; for a
 * user with no live copy any transient fields in the file are
 * dropped, never revived from an old backup.
 *
 * Deleted accounts stay deleted. Every account deletion writes a
 * tombstone (`accounttombstones`, _id = the user id) in the deletion
 * transaction, and tombstones are part of the backup export. Before
 * importing any user data, a restore merges tombstones from three
 * sources — live tombstones, tombstones in the backup, and completed
 * deletion requests (live or backed up, for deletions that predate
 * tombstones) — writes the merged set back, purges any live data
 * owned by a tombstoned id, and suppresses backed-up documents owned
 * by one (the user, meal plans, grocery lists, recipes, suggestions).
 * So restoring a backup taken before an account was deleted cannot
 * resurrect it, and a clean-database recovery that imports a newer
 * backup's tombstones first keeps the account gone even if an older
 * backup is restored afterwards. Deletion requests themselves are
 * kept as records; a tombstoned account's scheduled/in-progress
 * request reconciles to `completed`, never held or re-armed.
 *
 * Credentials never roll back. Restoring over an existing account
 * preserves the LIVE password hash (and reset-required flag): a
 * password changed after the backup was taken stays changed, and the
 * old password stays rejected. An account with no live copy
 * (clean-database recovery) is restored with an unusable password
 * and `passwordResetRequired: true` — the backup-era password may
 * have been changed or compromised since, so it must not work; the
 * owner sets a new one through the forgot-password flow, which
 * clears the flag. (This is also why the export may keep carrying
 * hashes: a restore never installs them as working credentials for
 * an account the target database does not already hold, and never
 * overwrites a live one.)
 *
 * Roles never roll back either. Restoring over an existing account
 * preserves the LIVE role: an admin demoted after the backup was
 * taken stays demoted, and a user promoted after it stays promoted
 * — the backup's role is ignored for any account the target
 * database already holds. An account with no live copy (clean
 * recovery) is restored as a plain `user` whatever the backup
 * says, with a warning in the report: a backup must never be a
 * way to mint an admin, so admin is re-granted manually after
 * recovery (by the admin who ran the restore — the endpoint needs
 * an admin session, so a seeded/promoted admin already exists in
 * the target database and is untouched by the import — or by
 * editing `role` in Atlas directly). The zero-admin guard below
 * still aborts a restore that would remove the last live admin
 * (e.g. via a tombstone purge); a target with no admin at all is
 * allowed, as before, since blocking it would block recovery.
 */
let restoreQueue: Promise<unknown> = Promise.resolve();

/**
 * Public entry: restores run one at a time. Two concurrent restores
 * would otherwise fight over the deletion-worker pause (refcounted,
 * but still) and write-conflict each other's transactions; queueing
 * makes the second simply run after the first, against its result.
 */
export function restoreBackup(body: unknown): Promise<RestoreReport> {
  const run = restoreQueue.then(() => restoreBackupSerialized(body));
  restoreQueue = run.catch(() => undefined);
  return run;
}

async function restoreBackupSerialized(body: unknown): Promise<RestoreReport> {
  const { collections } = validateBackupFile(body);

  // Pause AND wait for any deletion already in flight: the import
  // must not start while the sweep is mid-delete. The pause is
  // refcounted, so a concurrent restore's resume cannot unpause this.
  await pauseDeletionWorker();
  let session: mongoose.ClientSession | undefined;
  try {
    session = await mongoose.startSession();
    let report!: RestoreReport;
    // withTransaction retries transient write conflicts (e.g. an
    // admin-guard bump racing a demotion): the whole import is
    // idempotent under rollback, and the report is rebuilt per attempt.
    await session.withTransaction(async () => {
      report = {
        imported: {},
        verified: {},
        reconciled: {
          completed: 0,
          keptScheduled: 0,
          cancelledLegacy: 0,
          preservedCancellations: 0,
          heldForReview: 0,
          tombstonesApplied: 0,
          suppressedTombstoned: 0,
        },
        skipped: [],
      };
      const db = mongoose.connection.db;
      if (!db) throw new Error('Database is not connected');
      // Serialize against every admin-removing/adding path (demote,
      // delete, promote, schedule deletion) for the whole import.
      await bumpAdminInvariantGuard(session as mongoose.ClientSession);
      const adminsBefore = await User.countDocuments({ role: 'admin' }).session(
        session as mongoose.ClientSession
      );

      // Deletion tombstones first, before any user data (see header):
      // merge live tombstones, backup tombstones, and completed
      // deletion requests from both sides (legacy deletions that
      // predate tombstones, incl. admin deletes with no request —
      // those only ever had the tombstone). Actual tombstones win over
      // derived ones for the recipe choice.
      interface Tombstone {
        _id: Types.ObjectId;
        user: Types.ObjectId;
        deleteRecipes: boolean;
        deletedAt: Date;
        createdAt?: Date;
        updatedAt?: Date;
      }
      const tombstones = new Map<string, Tombstone>();
      const addTombstone = (raw: Record<string, unknown>, derived: boolean): void => {
        const idValue = raw.user ?? raw._id;
        if (!(idValue instanceof Types.ObjectId)) return;
        const key = String(idValue);
        if (derived && tombstones.has(key)) return;
        const deletedAt =
          raw.deletedAt instanceof Date
            ? raw.deletedAt
            : raw.updatedAt instanceof Date
              ? raw.updatedAt
              : new Date();
        tombstones.set(key, {
          _id: idValue,
          user: idValue,
          deleteRecipes: Boolean(raw.deleteRecipes),
          deletedAt,
          ...(raw.createdAt instanceof Date ? { createdAt: raw.createdAt } : {}),
          ...(raw.updatedAt instanceof Date ? { updatedAt: raw.updatedAt } : {}),
        });
      };
      for (const doc of collections.deletionrequests ?? []) {
        const revived = reviveDocument(doc);
        if (String(revived.status ?? '') === 'completed') {
          addTombstone(revived, true);
        }
      }
      const liveCompleted = await db
        .collection('deletionrequests')
        .find({ status: 'completed' }, { session })
        .toArray();
      for (const doc of liveCompleted) {
        addTombstone(doc as Record<string, unknown>, true);
      }
      for (const doc of collections.accounttombstones ?? []) {
        addTombstone(reviveDocument(doc), false);
      }
      const liveTombstones = await db
        .collection('accounttombstones')
        .find({}, { session })
        .toArray();
      for (const doc of liveTombstones) {
        addTombstone(doc as Record<string, unknown>, false);
      }
      const tombstoneIds = [...tombstones.values()].map((t) => t._id);
      if (tombstoneIds.length > 0) {
        // Write the merged set back first, so tombstones from the
        // backup (clean-database recovery) and derived ones persist
        // even if this backup holds no tombstone collection.
        await db.collection('accounttombstones').bulkWrite(
          [...tombstones.values()].map((t) => ({
            replaceOne: {
              filter: { _id: t._id },
              replacement: t as unknown as Record<string, unknown>,
              upsert: true,
            },
          })),
          { ordered: false, session }
        );
        // Purge live data owned by tombstoned ids: the account is
        // deleted, so a live copy (e.g. resurrected by an older
        // restore, or present when a newer backup's tombstone lands)
        // goes, with recipes treated as the deletion treated them.
        const deleteRecipeIds = [...tombstones.values()]
          .filter((t) => t.deleteRecipes)
          .map((t) => t._id);
        const keepRecipeIds = [...tombstones.values()]
          .filter((t) => !t.deleteRecipes)
          .map((t) => t._id);
        await db.collection('mealplans').deleteMany({ user: { $in: tombstoneIds } }, { session });
        await db
          .collection('grocerylists')
          .deleteMany({ user: { $in: tombstoneIds } }, { session });
        await db
          .collection('recipesuggestions')
          .deleteMany({ suggestedBy: { $in: tombstoneIds } }, { session });
        if (deleteRecipeIds.length > 0) {
          const doomedRecipes = await db
            .collection('recipes')
            .find({ createdBy: { $in: deleteRecipeIds } }, { projection: { _id: 1 }, session })
            .toArray();
          if (doomedRecipes.length > 0) {
            await db
              .collection('recipesuggestions')
              .deleteMany(
                { targetRecipeId: { $in: doomedRecipes.map((r) => r._id) } },
                { session }
              );
          }
          await db
            .collection('recipes')
            .deleteMany({ createdBy: { $in: deleteRecipeIds } }, { session });
        }
        if (keepRecipeIds.length > 0) {
          await db
            .collection('recipes')
            .updateMany(
              { createdBy: { $in: keepRecipeIds } },
              { $set: { createdBy: COMMUNITY_OWNER_ID } },
              { session }
            );
        }
        await db.collection('users').deleteMany({ _id: { $in: tombstoneIds } }, { session });
      }
      report.reconciled.tombstonesApplied = tombstones.size;

      // Recipe tombstones: merge backup + live; a hard-deleted recipe
      // never resurrects from an older backup.
      const recipeTombstones = new Map<string, Record<string, unknown>>();
      for (const doc of collections.recipetombstones ?? []) {
        const revived = reviveDocument(doc);
        if (revived._id instanceof Types.ObjectId) {
          recipeTombstones.set(String(revived._id), revived);
        }
      }
      const liveRecipeTombstones = await db
        .collection('recipetombstones')
        .find({}, { session })
        .toArray();
      for (const doc of liveRecipeTombstones) {
        recipeTombstones.set(String(doc._id), doc as Record<string, unknown>);
      }
      const recipeTombstoneIds = [...recipeTombstones.values()].map(
        (t) => t._id as Types.ObjectId
      );
      if (recipeTombstoneIds.length > 0) {
        await db.collection('recipetombstones').bulkWrite(
          [...recipeTombstones.values()].map((t) => ({
            replaceOne: {
              filter: { _id: t._id as Types.ObjectId },
              replacement: t,
              upsert: true,
            },
          })),
          { ordered: false, session }
        );
        await db
          .collection('recipes')
          .deleteMany({ _id: { $in: recipeTombstoneIds } }, { session });
      }

      // Import every (allowlisted — see validateBackupFile) collection,
      // replacing by _id. The system.* skip below is defence in depth;
      // validation already rejects anything off the allowlist.
      const restoredRequests: Array<{
        _id: Types.ObjectId;
        status: string;
        user: Types.ObjectId;
        deleteRecipes: boolean;
        /** Live whole document kept (status differed from the backup). */
        preserved: boolean;
      }> = [];
      for (const [name, docs] of Object.entries(collections)) {
        if (name.startsWith('system.')) {
          report.skipped.push(`system collection '${name}' skipped`);
          continue;
        }
        const revived = docs.map((doc) => reviveDocument(doc));
        let withIds = revived.filter((doc) => doc._id !== undefined);
        const skippedNoId = revived.length - withIds.length;
        if (skippedNoId > 0) {
          report.skipped.push(`${skippedNoId} document(s) without _id skipped in '${name}'`);
        }
        // Tombstone suppression (see header): documents owned by a
        // deleted account never land. Deletion requests are records,
        // not user data — they import and reconcile to completed.
        // The tombstone collection itself imports as the merged set
        // applied above, not just the backup's copy.
        if (name === 'accounttombstones') {
          withIds = [...tombstones.values()] as unknown as Record<string, unknown>[];
        } else if (name === 'recipetombstones') {
          withIds = [...recipeTombstones.values()];
        } else if (name === 'recipes' && recipeTombstones.size > 0) {
          const before = withIds.length;
          withIds = withIds.filter((doc) => !recipeTombstones.has(String(doc._id)));
          report.reconciled.suppressedTombstoned += before - withIds.length;
          if (tombstones.size > 0) {
            const before2 = withIds.length;
            withIds = withIds.filter((doc) => {
              const owner = doc.createdBy;
              return !(owner instanceof Types.ObjectId && tombstones.has(String(owner)));
            });
            report.reconciled.suppressedTombstoned += before2 - withIds.length;
          }
        } else if (name !== 'deletionrequests' && tombstones.size > 0) {
          const ownerOf = (doc: Record<string, unknown>): unknown =>
            name === 'users' ? doc._id : (doc.user ?? doc.createdBy ?? doc.suggestedBy);
          const before = withIds.length;
          withIds = withIds.filter((doc) => {
            const owner = ownerOf(doc);
            return !(owner instanceof Types.ObjectId && tombstones.has(String(owner)));
          });
          report.reconciled.suppressedTombstoned += before - withIds.length;
        }
        let upserted = 0;
        let modified = 0;
        let ids = withIds.map((doc) => doc._id as Types.ObjectId);
        // The documents the replace actually writes. For deletion
        // requests this narrows below: a live decision that differs
        // from the backup is kept whole and never replaced.
        let replaceDocs = withIds;
        // A live deletion decision the backup contradicts, by _id: the
        // live status wins, and the whole live document is kept.
        const preservedStatus = new Map<string, string>();
        // A restore never overwrites a deletion decision made after the
        // backup was taken. Read the live documents first (same session,
        // before the replace, so the read sees the pre-restore state):
        // when the live status differs from the backup's, the live
        // document is kept ENTIRELY — the replace is skipped for that
        // row, so no live field (notably the sweep's `claimedAt`) is
        // lost to an older backup copy. A live `cancelled` stays
        // cancelled, a live `deleting` or `completed` stays put, with
        // every field intact. The skipped rows still verify (they are
        // present, live) and still count as preserved, but they count
        // as neither upserted nor modified by the backup.
        if (name === 'deletionrequests' && withIds.length > 0) {
          const live = await db
            .collection(name)
            .find({ _id: { $in: ids } }, { session })
            .toArray();
          const liveById = new Map(live.map((doc) => [String(doc._id), doc]));
          replaceDocs = [];
          for (const doc of withIds) {
            const liveDoc = liveById.get(String(doc._id));
            const current = liveDoc === undefined ? undefined : String(liveDoc.status ?? '');
            if (current !== undefined && current !== String(doc.status ?? '')) {
              preservedStatus.set(String(doc._id), current);
              report.reconciled.preservedCancellations += 1;
              continue;
            }
            replaceDocs.push(doc);
          }
        }
        // Singleton collections (one row per `key`, enforced by a unique
        // index) are matched on `key`, not `_id`. A running server writes
        // its own rows within seconds of booting, so a restore over a
        // booted database would otherwise try to insert a second row
        // with the same key and abort the whole restore with a
        // duplicate-key conflict. A backup row replaces the live row for
        // its key, keeping the live `_id`; a key with no live row falls
        // back to the normal _id upsert, as does a row with no `key`
        // field. The guard mutates the docs before the replace, so the
        // verification below counts the effective ids.
        // Session revocation survives a restore: a restored user is
        // written with tokenVersion max(live, backup) + 1, so no JWT
        // issued before the restore — including one a password reset
        // or forced sign-out already revoked, and one from the backup
        // era for a user with no live copy — can match afterwards.
        // The live versions are read in the same session, before the
        // replace, so the read sees the pre-restore state.
        if (name === 'users' && withIds.length > 0) {
          const TRANSIENT_USER_FIELDS = [
            'passwordResetToken',
            'passwordResetExpires',
            'passwordResetTokens',
            'failedLoginAttempts',
            'failedLoginAttemptTimes',
            'lockUntil',
            'loginLockEpoch',
          ] as const;
          const live = await db
            .collection(name)
            .find(
              { _id: { $in: ids } },
              {
                projection: {
                  _id: 1,
                  role: 1,
                  password: 1,
                  passwordResetRequired: 1,
                  tokenVersion: 1,
                  profileVersion: 1,
                  passwordResetToken: 1,
                  passwordResetExpires: 1,
                  passwordResetTokens: 1,
                  failedLoginAttempts: 1,
                  failedLoginAttemptTimes: 1,
                  lockUntil: 1,
                  loginLockEpoch: 1,
                },
                session,
              }
            )
            .toArray();
          const liveById = new Map(live.map((doc) => [String(doc._id), doc]));
          for (const doc of withIds) {
            const liveDoc = liveById.get(String(doc._id));
            const backupVersion = typeof doc.tokenVersion === 'number' ? doc.tokenVersion : 0;
            const liveVersion =
              typeof liveDoc?.tokenVersion === 'number' ? liveDoc.tokenVersion : undefined;
            doc.tokenVersion = Math.max(liveVersion ?? backupVersion, backupVersion) + 1;
            // Same for the profile version: a pre-restore snapshot must
            // not match the restored profile's version by coincidence.
            const backupProfileVersion =
              typeof doc.profileVersion === 'number' ? doc.profileVersion : 0;
            const liveProfileVersion =
              typeof liveDoc?.profileVersion === 'number' ? liveDoc.profileVersion : undefined;
            doc.profileVersion =
              Math.max(liveProfileVersion ?? backupProfileVersion, backupProfileVersion) + 1;
            // Preserve live transient state (reset tokens, lockout):
            // the backup strips it, so a plain replace would clear a
            // live lockout and kill an outstanding reset link. With no
            // live copy, drop any transient fields in the file instead
            // of reviving them from an old backup.
            for (const field of TRANSIENT_USER_FIELDS) {
              if (liveDoc && liveDoc[field] !== undefined) {
                doc[field] = liveDoc[field];
              } else {
                delete doc[field];
              }
            }
            // Credentials never roll back (see header): over a live
            // account the live hash wins, so a password changed after
            // the backup stays changed. With no live copy the backup
            // hash is replaced with an unusable value and the account
            // must reset via forgot-password before it can sign in.
            if (liveDoc) {
              doc.password = liveDoc.password;
              doc.passwordResetRequired = liveDoc.passwordResetRequired ?? false;
              // Roles never roll back (see header): the live role
              // wins, so a demotion (or promotion) made after the
              // backup was taken survives the restore.
              doc.role = liveDoc.role === 'admin' ? 'admin' : 'user';
            } else {
              doc.password = RESTORE_RESET_REQUIRED_PASSWORD;
              doc.passwordResetRequired = true;
              report.skipped.push(
                `Account '${String(doc.email ?? doc._id)}' was restored, but it was not in MealMate already, so they must reset their password before signing in`
              );
              // Clean recovery never mints an admin from a backup
              // file (see header): restore as a plain user and warn,
              // so admin is re-granted explicitly after recovery.
              if (doc.role !== 'user') {
                report.skipped.push(
                  `Account '${String(doc.email ?? doc._id)}' was restored as a regular user, not '${String(doc.role ?? 'missing')}', until an admin gives that role back`
                );
              }
              doc.role = 'user';
            }
          }
        }
        if (name === 'recipes' && withIds.length > 0) {
          // normalizedTitle maintenance (see header): recompute from
          // title, suffix duplicates against live recipes that are not
          // being replaced and against earlier docs in this backup.
          const backupIds = new Set(ids.map((id) => String(id)));
          const liveRecipes = await db
            .collection(name)
            .find(
              {},
              {
                projection: { _id: 1, title: 1, slug: 1, normalizedTitle: 1 },
                session,
              }
            )
            .toArray();
          const takenNormalized = new Set<string>();
          const takenSlugs = new Set<string>();
          for (const live of liveRecipes) {
            if (backupIds.has(String(live._id))) continue;
            const normalized =
              typeof live.normalizedTitle === 'string' && live.normalizedTitle
                ? live.normalizedTitle
                : slugifyRecipeTitle(String(live.title ?? ''));
            if (normalized) takenNormalized.add(normalized);
            if (typeof live.slug === 'string' && live.slug) {
              takenSlugs.add(live.slug);
            }
          }
          let suffixed = 0;
          for (const doc of withIds) {
            const title = String(doc.title ?? '');
            const bare = slugifyRecipeTitle(title);
            if (!bare) {
              delete doc.normalizedTitle;
              continue;
            }
            let normalized = bare;
            let slug = typeof doc.slug === 'string' && doc.slug ? doc.slug : bare;
            if (takenNormalized.has(normalized) || takenSlugs.has(slug)) {
              let n = 2;
              while (takenNormalized.has(`${bare}-${n}`) || takenSlugs.has(`${slug}-${n}`)) {
                n += 1;
              }
              doc.title = `${title} (${n})`;
              normalized = `${bare}-${n}`;
              slug = `${slug}-${n}`;
              suffixed += 1;
            }
            doc.normalizedTitle = normalized;
            doc.slug = slug;
            takenNormalized.add(normalized);
            takenSlugs.add(slug);
          }
          if (suffixed > 0) {
            report.skipped.push(
              `${suffixed} duplicate-title recipe(s) restored with a suffixed title/slug: normalizedTitle is unique`
            );
          }
        }
        if (SINGLETON_COLLECTIONS.has(name) && withIds.length > 0) {
          const keys = withIds
            .map((doc) => (typeof doc.key === 'string' ? doc.key : undefined))
            .filter((key): key is string => key !== undefined);
          if (keys.length > 0) {
            const live = await db
              .collection(name)
              .find({ key: { $in: keys } }, { projection: { _id: 1, key: 1 }, session })
              .toArray();
            const liveIdByKey = new Map(
              live.map((doc) => [String(doc.key), doc._id as Types.ObjectId])
            );
            for (const doc of withIds) {
              if (typeof doc.key !== 'string') continue;
              const liveId = liveIdByKey.get(doc.key);
              if (liveId !== undefined) {
                doc._id = liveId;
              }
            }
            ids = withIds.map((doc) => doc._id as Types.ObjectId);
          }
        }
        if (replaceDocs.length > 0) {
          try {
            const result = await db.collection(name).bulkWrite(
              replaceDocs.map((doc) => ({
                replaceOne: {
                  filter: { _id: doc._id as Types.ObjectId },
                  replacement: doc as Record<string, unknown>,
                  upsert: true,
                },
              })),
              { ordered: false, session }
            );
            upserted = result.upsertedCount;
            modified = result.modifiedCount;
          } catch (err) {
            throw importError(name, err);
          }
        }
        // Verify against the live DB inside the transaction: every
        // restored _id must be present, or the restore fails loudly.
        const landed =
          ids.length > 0
            ? await db.collection(name).countDocuments({ _id: { $in: ids } }, { session })
            : 0;
        if (landed !== withIds.length) {
          throw new AppError(
            `The restore did not finish checking the '${name}' section (expected ${withIds.length} item(s), found ${landed}). Nothing was restored.`,
            500
          );
        }
        report.imported[name] = landed;
        report.verified[name] = {
          expected: withIds.length,
          landed,
          upserted,
          modified,
        };
        if (name === 'deletionrequests') {
          for (const doc of withIds) {
            restoredRequests.push({
              _id: doc._id as Types.ObjectId,
              // A preserved row keeps its live status; every other row
              // carries the backup's (possibly reconciled) status.
              status: preservedStatus.get(String(doc._id)) ?? String(doc.status ?? ''),
              user: doc.user as Types.ObjectId,
              deleteRecipes: Boolean(doc.deleteRecipes),
              preserved: preservedStatus.has(String(doc._id)),
            });
          }
        }
      }

      // Reconcile scheduled deletions against the restored users BEFORE
      // the worker resumes: a request whose account is gone is done.
      // Legacy requests from the removed public flow can never proceed,
      // so they are cancelled outright instead of being left live.
      // Reads use the session so they see the restored users.
      const LEGACY_STATUSES = ['pending-confirmation', 'pending-approval', 'rejected', 'flagged'];
      for (const req of restoredRequests) {
        if (LEGACY_STATUSES.includes(req.status)) {
          await DeletionRequest.updateOne(
            { _id: req._id },
            { $set: { status: 'cancelled' } },
            { session }
          );
          req.status = 'cancelled';
          report.reconciled.cancelledLegacy += 1;
          continue;
        }
        // A tombstoned account is already deleted: its request is
        // completed, never held or re-armed.
        if (
          (req.status === 'scheduled' || req.status === 'deleting') &&
          tombstones.has(String(req.user))
        ) {
          await DeletionRequest.updateOne(
            { _id: req._id },
            {
              $set: { status: 'completed' },
              $unset: { claimedAt: '', heldForReview: '' },
            },
            { session }
          );
          req.status = 'completed';
          report.reconciled.completed += 1;
          continue;
        }
        if (req.status !== 'scheduled') continue;
        const exists = await User.exists({ _id: req.user }).session(session ?? null);
        if (!exists) {
          await DeletionRequest.updateOne(
            { _id: req._id },
            { $set: { status: 'completed' } },
            { session }
          );
          req.status = 'completed';
          report.reconciled.completed += 1;
        } else {
          report.reconciled.keptScheduled += 1;
        }
      }
      // Hold every imported `scheduled` / `deleting` request for an
      // admin to release before the worker resumes. The guard above
      // only protects decisions the target database already holds; a
      // restore into an empty database would otherwise re-arm a
      // deletion cancelled after the backup was taken, and the sweep
      // would delete the account within minutes. Held requests are
      // invisible to the sweep until released; the owner can still
      // cancel a held `scheduled` request, and the admin can cancel or
      // release it. Legacy requests are already cancelled above, and
      // completed ones are done, so only live work is held.
      const heldRequests = restoredRequests.filter(
        (req) => req.status === 'scheduled' || req.status === 'deleting'
      );
      const heldIds = heldRequests.map((req) => req._id);
      if (heldIds.length > 0) {
        await db
          .collection('deletionrequests')
          .updateMany({ _id: { $in: heldIds } }, { $set: { heldForReview: true } }, { session });
        // An imported request can carry a historical claimedAt from the
        // source database; no worker here owns that claim, and leaving
        // it would block the admin cancel path (held + unclaimed only),
        // leaving release as the only action. Clear it on imported
        // rows — the sweep skips held requests, and after a release it
        // claims fresh. Preserved live rows keep their claimedAt: a
        // real local worker may own it.
        const importedHeldIds = heldRequests.filter((req) => !req.preserved).map((req) => req._id);
        if (importedHeldIds.length > 0) {
          await db
            .collection('deletionrequests')
            .updateMany(
              { _id: { $in: importedHeldIds } },
              { $unset: { claimedAt: '' } },
              { session }
            );
        }
        report.reconciled.heldForReview = heldIds.length;
      }
      const deletingCount = restoredRequests.filter((req) => req.status === 'deleting').length;
      if (deletingCount > 0) {
        report.skipped.push(
          `${deletingCount} deletion(s) that had already started are paused for admin review and will not continue until an admin releases them`
        );
      }
      if (report.reconciled.cancelledLegacy > 0) {
        report.skipped.push(
          `${report.reconciled.cancelledLegacy} old deletion request(s) were cancelled because that way of asking for deletion no longer exists`
        );
      }
      if (report.reconciled.preservedCancellations > 0) {
        report.skipped.push(
          `${report.reconciled.preservedCancellations} deletion request(s) kept their current status, because a restore never undoes a decision made after the backup was taken`
        );
      }
      if (report.reconciled.suppressedTombstoned > 0) {
        report.skipped.push(
          `${report.reconciled.suppressedTombstoned} item(s) were not restored because they belonged to a deleted account, which stays deleted`
        );
      }
      if (report.reconciled.heldForReview > 0) {
        report.skipped.push(
          `${report.reconciled.heldForReview} scheduled deletion(s) are paused for admin review and will not continue until an admin releases them`
        );
      }

      // Post-restore admin invariant, recounted inside the transaction:
      // if an admin existed before and none would remain, abort the
      // whole restore rather than lock every admin out.
      if (adminsBefore > 0) {
        const adminsAfter = await User.countDocuments({
          role: 'admin',
        }).session(session as mongoose.ClientSession);
        if (adminsAfter === 0) {
          throw AppError.conflict(
            'That restore would leave MealMate with no admin account, so it was stopped. Nothing was restored.'
          );
        }
      }
    });
    return report;
  } finally {
    if (session) await session.endSession();
    resumeDeletionWorker();
  }
}

/**
 * Name the collection an import failure belongs to. A duplicate key
 * means the backup conflicts with live data (e.g. a user with the same
 * email but a different _id) — a conflict, not a server fault.
 */
function importError(collection: string, err: unknown): AppError {
  const message = err instanceof Error ? err.message : String(err);
  const code = (err as { code?: unknown } | null)?.code;
  if (message.includes('E11000') || code === 11000) {
    return AppError.conflict(
      `The restore stopped at the '${collection}' section: something in the backup clashes with what is already in MealMate. Nothing was restored.`
    );
  }
  // Do not echo the raw database error to the admin UI.
  void message;
  return new AppError(
    `The restore could not finish the '${collection}' section. Nothing was restored.`,
    500
  );
}

/**
 * The shape a backup file must have before anything is imported. Every
 * failure names the problem, and nothing is imported on any failure.
 */
function validateBackupFile(body: unknown): {
  collections: Record<string, Record<string, unknown>[]>;
  counts: Record<string, number>;
} {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw AppError.badRequest('That file is not a MealMate backup. Nothing was restored.');
  }
  const record = body as Record<string, unknown>;
  if (record.formatVersion !== BACKUP_FORMAT_VERSION) {
    throw AppError.badRequest(
      `That backup is from a version MealMate cannot restore here (backup version ${JSON.stringify(record.formatVersion ?? 'missing')}; this app restores version ${BACKUP_FORMAT_VERSION}). Nothing was restored.`
    );
  }
  const collections = record.collections;
  if (typeof collections !== 'object' || collections === null || Array.isArray(collections)) {
    throw AppError.badRequest('That backup file is incomplete: it has no sections to restore. Nothing was restored.');
  }
  const counts = record.counts;
  if (typeof counts !== 'object' || counts === null || Array.isArray(counts)) {
    throw AppError.badRequest('That backup file is incomplete: its section counts are missing. Nothing was restored.');
  }
  const typedCollections = collections as Record<string, unknown>;
  const typedCounts = counts as Record<string, unknown>;
  if (!Array.isArray(typedCollections.users)) {
    throw AppError.badRequest('That backup file is incomplete: it has no users section. Nothing was restored.');
  }
  for (const [name, docs] of Object.entries(typedCollections)) {
    if (TRANSIENT_COLLECTIONS.has(name)) continue;
    if (!RESTORABLE_COLLECTIONS.has(name)) {
      throw AppError.badRequest(
        `That backup file has a section MealMate does not recognise ('${name}'). Nothing was restored.`
      );
    }
    if (!Array.isArray(docs)) {
      throw AppError.badRequest(`That backup file is damaged: the '${name}' section is not a list. Nothing was restored.`);
    }
    for (let i = 0; i < docs.length; i += 1) {
      const doc = docs[i];
      if (typeof doc !== 'object' || doc === null || Array.isArray(doc)) {
        throw AppError.badRequest(
          `That backup file is damaged: item ${i + 1} in the '${name}' section cannot be read. Nothing was restored.`
        );
      }
    }
    const listed = typedCounts[name];
    if (listed !== docs.length) {
      throw AppError.badRequest(
        `That backup file does not add up: the '${name}' section should have ${JSON.stringify(listed ?? 'missing')} item(s) but has ${docs.length}. Nothing was restored.`
      );
    }
  }
  for (const [name, listed] of Object.entries(typedCounts)) {
    if (TRANSIENT_COLLECTIONS.has(name)) continue;
    if (!(name in typedCollections)) {
      throw AppError.badRequest(
        `That backup file does not add up: it counts ${JSON.stringify(listed)} item(s) in a '${name}' section that is not in the file. Nothing was restored.`
      );
    }
  }
  const restorableCollections = { ...typedCollections };
  const restorableCounts = { ...typedCounts };
  for (const name of TRANSIENT_COLLECTIONS) {
    delete restorableCollections[name];
    delete restorableCounts[name];
  }
  return {
    collections: restorableCollections as Record<string, Record<string, unknown>[]>,
    counts: restorableCounts as Record<string, number>,
  };
}

const OBJECT_ID_HEX = /^[0-9a-fA-F]{24}$/;
const ISO_DATE_PREFIX = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/;

/** Reference fields, by their key — the export stores them as strings. */
const OBJECT_ID_KEYS = new Set([
  '_id',
  'user',
  'createdBy',
  'suggestedBy',
  'requesterId',
  'targetRecipeId',
  // Meal-plan slot boxes: array items inherit the key, and a legacy
  // backup's single breakfast/lunch/dinner id revives the same way
  // (the MealPlan schema wraps it into an array on read).
  'breakfast',
  'lunch',
  'dinner',
  'drinks',
  'snacks',
  // Grocery lists: the meal plan a list was generated from, and the
  // recipe a line item's source points at. Both are ObjectIds in the
  // models — without these the restore lands them as strings, and
  // every later lookup by ObjectId misses.
  'mealPlan',
  'recipe',
  // Users' saved favorites: an array of recipe ObjectIds (array items
  // inherit this key during revival).
  'favoriteRecipes',
]);

/**
 * Revive a JSON-parsed document back to MongoDB types: 24-hex strings in
 * reference fields become ObjectIds, ISO strings in date fields become
 * Dates. Applied recursively, so meal-plan day entries (days[].dinner,
 * legacy single or array) and drinks/snacks lists revive too.
 * Anything else is left exactly as exported.
 */
function reviveDocument(doc: Record<string, unknown>): Record<string, unknown> {
  return reviveValue(doc, '') as Record<string, unknown>;
}

function reviveValue(value: unknown, key: string): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => reviveValue(item, key));
  }
  if (typeof value === 'object' && value !== null) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = reviveValue(v, k);
    }
    return out;
  }
  if (typeof value === 'string') {
    if ((OBJECT_ID_KEYS.has(key) || key.endsWith('Id')) && OBJECT_ID_HEX.test(value)) {
      return new Types.ObjectId(value);
    }
    if (
      (key.endsWith('At') ||
        key.endsWith('Expires') ||
        key.endsWith('Until') ||
        key.endsWith('Date')) &&
      ISO_DATE_PREFIX.test(value) &&
      !Number.isNaN(Date.parse(value))
    ) {
      return new Date(value);
    }
  }
  return value;
}

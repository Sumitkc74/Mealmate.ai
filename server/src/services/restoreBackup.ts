import mongoose, { Types } from 'mongoose';
import { AppError } from '../utils/AppError';
import { DeletionRequest } from '../models/DeletionRequest';
import { User } from '../models/User';
import {
  pauseDeletionWorker,
  resumeDeletionWorker,
} from './accountDeletion';

/** The only backup format this restore understands. */
export const BACKUP_FORMAT_VERSION = 1;

/**
 * Collections with exactly one row per `key` (enforced by a unique
 * index): one row per background job, one settings row, one link-check
 * report. These are matched on `key` during a restore, not `_id`
 * (see the import loop).
 */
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
 */
export async function restoreBackup(body: unknown): Promise<RestoreReport> {
  const { collections } = validateBackupFile(body);

  pauseDeletionWorker();
  let session: mongoose.ClientSession | undefined;
  try {
    session = await mongoose.startSession();
    session.startTransaction();
    const report: RestoreReport = {
      imported: {},
      verified: {},
      reconciled: {
        completed: 0,
        keptScheduled: 0,
        cancelledLegacy: 0,
        preservedCancellations: 0,
        heldForReview: 0,
      },
      skipped: [],
    };
    const db = mongoose.connection.db;
    if (!db) throw new Error('Database is not connected');

    // Import every collection, replacing by _id. System collections are
    // database internals, never app data.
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
      const withIds = revived.filter((doc) => doc._id !== undefined);
      const skippedNoId = revived.length - withIds.length;
      if (skippedNoId > 0) {
        report.skipped.push(
          `${skippedNoId} document(s) without _id skipped in '${name}'`
        );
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
        const liveById = new Map(
          live.map((doc) => [String(doc._id), doc])
        );
        replaceDocs = [];
        for (const doc of withIds) {
          const liveDoc = liveById.get(String(doc._id));
          const current =
            liveDoc === undefined ? undefined : String(liveDoc.status ?? '');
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
        const live = await db
          .collection(name)
          .find(
            { _id: { $in: ids } },
            { projection: { _id: 1, tokenVersion: 1 }, session }
          )
          .toArray();
        const liveVersionById = new Map(
          live.map((doc) => [
            String(doc._id),
            typeof doc.tokenVersion === 'number' ? doc.tokenVersion : 0,
          ])
        );
        for (const doc of withIds) {
          const backupVersion =
            typeof doc.tokenVersion === 'number' ? doc.tokenVersion : 0;
          const liveVersion = liveVersionById.get(String(doc._id));
          doc.tokenVersion =
            Math.max(liveVersion ?? backupVersion, backupVersion) + 1;
        }
      }
      if (SINGLETON_COLLECTIONS.has(name) && withIds.length > 0) {
        const keys = withIds
          .map((doc) => (typeof doc.key === 'string' ? doc.key : undefined))
          .filter((key): key is string => key !== undefined);
        if (keys.length > 0) {
          const live = await db
            .collection(name)
            .find(
              { key: { $in: keys } },
              { projection: { _id: 1, key: 1 }, session }
            )
            .toArray();
          const liveIdByKey = new Map(
            live.map((doc) => [
              String(doc.key),
              doc._id as Types.ObjectId,
            ])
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
          ? await db
              .collection(name)
              .countDocuments({ _id: { $in: ids } }, { session })
          : 0;
      if (landed !== withIds.length) {
        throw new AppError(
          `Restore verification failed for collection '${name}': expected ${withIds.length} document(s) but found ${landed} in the database. Nothing was restored.`,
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
            status:
              preservedStatus.get(String(doc._id)) ?? String(doc.status ?? ''),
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
    const LEGACY_STATUSES = [
      'pending-confirmation',
      'pending-approval',
      'rejected',
      'flagged',
    ];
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
      if (req.status !== 'scheduled') continue;
      const exists = await User.exists({ _id: req.user }).session(session);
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
        .updateMany(
          { _id: { $in: heldIds } },
          { $set: { heldForReview: true } },
          { session }
        );
      // An imported request can carry a historical claimedAt from the
      // source database; no worker here owns that claim, and leaving
      // it would block the admin cancel path (held + unclaimed only),
      // leaving release as the only action. Clear it on imported
      // rows — the sweep skips held requests, and after a release it
      // claims fresh. Preserved live rows keep their claimedAt: a
      // real local worker may own it.
      const importedHeldIds = heldRequests
        .filter((req) => !req.preserved)
        .map((req) => req._id);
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
    const deletingCount = restoredRequests.filter(
      (req) => req.status === 'deleting'
    ).length;
    if (deletingCount > 0) {
      report.skipped.push(
        `${deletingCount} 'deleting' request(s) held for admin review: the sweep will not reclaim them until released`
      );
    }
    if (report.reconciled.cancelledLegacy > 0) {
      report.skipped.push(
        `${report.reconciled.cancelledLegacy} legacy deletion request(s) cancelled: the public deletion-request flow no longer exists`
      );
    }
    if (report.reconciled.preservedCancellations > 0) {
      report.skipped.push(
        `${report.reconciled.preservedCancellations} deletion request(s) kept their live status: a restore never overwrites a cancellation (or in-flight / completed) decision made after the backup was taken`
      );
    }
    if (report.reconciled.heldForReview > 0) {
      report.skipped.push(
        `${report.reconciled.heldForReview} scheduled/in-progress deletion request(s) held for admin review: the sweep will not process them until released`
      );
    }

    await session.commitTransaction();
    return report;
  } catch (err) {
    // The transaction rolls everything back; a failed restore never
    // leaves a half-restored database behind. The abort itself can
    // throw when the server already aborted the transaction — that
    // changes nothing about the outcome, so it is swallowed.
    if (session) await session.abortTransaction().catch(() => undefined);
    throw err;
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
      `Restore failed for collection '${collection}': a document in the backup conflicts with a document already in the database (duplicate key). Nothing was restored.`
    );
  }
  return new AppError(
    `Restore failed for collection '${collection}': ${message}. Nothing was restored.`,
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
    throw AppError.badRequest('Invalid backup file: expected a backup object.');
  }
  const record = body as Record<string, unknown>;
  if (record.formatVersion !== BACKUP_FORMAT_VERSION) {
    throw AppError.badRequest(
      `Unsupported backup format version: expected ${BACKUP_FORMAT_VERSION}, got ${JSON.stringify(record.formatVersion ?? 'missing')}.`
    );
  }
  const collections = record.collections;
  if (
    typeof collections !== 'object' ||
    collections === null ||
    Array.isArray(collections)
  ) {
    throw AppError.badRequest('Invalid backup file: missing collections.');
  }
  const counts = record.counts;
  if (typeof counts !== 'object' || counts === null || Array.isArray(counts)) {
    throw AppError.badRequest('Invalid backup file: missing counts.');
  }
  const typedCollections = collections as Record<string, unknown>;
  const typedCounts = counts as Record<string, unknown>;
  if (!Array.isArray(typedCollections.users)) {
    throw AppError.badRequest('Invalid backup file: no users collection.');
  }
  for (const [name, docs] of Object.entries(typedCollections)) {
    if (!Array.isArray(docs)) {
      throw AppError.badRequest(
        `Invalid backup file: '${name}' is not a list of documents.`
      );
    }
    for (let i = 0; i < docs.length; i += 1) {
      const doc = docs[i];
      if (typeof doc !== 'object' || doc === null || Array.isArray(doc)) {
        throw AppError.badRequest(
          `Invalid backup file: document ${i} in '${name}' is not an object.`
        );
      }
    }
    const listed = typedCounts[name];
    if (listed !== docs.length) {
      throw AppError.badRequest(
        `Backup counts do not match: '${name}' lists ${JSON.stringify(listed ?? 'missing')} rows but contains ${docs.length}.`
      );
    }
  }
  for (const [name, listed] of Object.entries(typedCounts)) {
    if (!(name in typedCollections)) {
      throw AppError.badRequest(
        `Backup counts do not match: '${name}' lists ${JSON.stringify(listed)} rows but the file has no such collection.`
      );
    }
  }
  return {
    collections: typedCollections as Record<string, Record<string, unknown>[]>,
    counts: typedCounts as Record<string, number>,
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
  'breakfast',
  'lunch',
  'dinner',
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
 * Dates. Applied recursively, so meal-plan day entries (days[].dinner)
 * and snack lists revive too. Anything else is left exactly as exported.
 */
function reviveDocument(doc: Record<string, unknown>): Record<string, unknown> {
  return reviveValue(doc, '') as Record<string, unknown>;
}

function reviveValue(value: unknown, key: string): unknown {
  if (Array.isArray(value)) {
    return value.map((item) =>
      reviveValue(item, key === 'snacks' ? '_id' : key)
    );
  }
  if (typeof value === 'object' && value !== null) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = reviveValue(v, k);
    }
    return out;
  }
  if (typeof value === 'string') {
    if (
      (OBJECT_ID_KEYS.has(key) || key.endsWith('Id')) &&
      OBJECT_ID_HEX.test(value)
    ) {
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

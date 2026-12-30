import type { Request, Response } from 'express';
import mongoose from 'mongoose';
import { promisify } from 'node:util';
import { gzip } from 'node:zlib';
import { asyncHandler } from '../utils/asyncHandler';
import { RESTORE_LIMIT_BYTES } from '../utils/backupLimits';
import { TRANSIENT_COLLECTIONS } from '../services/restoreBackup';

/**
 * Full-database backup download (owner-only, see `backupAuth`).
 *
 * Dumps every collection in the database as JSON so the data can be
 * restored if the free Atlas cluster is ever lost: Atlas M0 has no
 * backups of its own, and it pauses after 30 days with zero connections.
 *
 * The export is the whole database, not a list of collections: the
 * collections are enumerated at export time, so a collection added later
 * is included without a code change. System collections (`system.*`)
 * and transient rate-limit counters (TRANSIENT_COLLECTIONS) are the
 * only exclusions — database internals / short-lived buckets with no
 * restore value, not app data.
 *
 * The native driver is used (not the Mongoose models) so `select: false`
 * fields that are durable state survive, including the password hash.
 * A restore never installs that hash as a working credential for an
 * account the target does not already hold, and never overwrites a
 * live hash (see restoreBackup): restored-over accounts keep their
 * current password, clean-database accounts must reset. Deletion
 * tombstones (`accounttombstones`) are exported like every other
 * collection — and guaranteed present, even when empty — so a
 * restore can keep deleted accounts deleted. Only the transient user fields with no restore
 * value are stripped — the password-reset token hash/expiry and the
 * failed-login / lockout counters, which are single-use or transient by
 * design.
 */
const TRANSIENT_USER_FIELDS = [
  'passwordResetToken',
  'passwordResetExpires',
  'passwordResetTokens',
  'failedLoginAttempts',
  'failedLoginAttemptTimes',
  'lockUntil',
  'loginLockEpoch',
] as const;

export const downloadBackup = asyncHandler(async (_req: Request, res: Response) => {
  const db = mongoose.connection.db;
  if (!db) throw new Error('Database is not connected');

  // Consistent snapshot: on a replica set (production Atlas) every
  // collection is read inside one snapshot-readConcern transaction, so
  // the export is a single point in time — a user created mid-export
  // cannot appear without their recipes, or vice versa. A standalone
  // mongod cannot snapshot; there the export falls back to plain
  // sequential reads (documented, and reported in the
  // X-Backup-Snapshot header so the operator can tell which they got).
  // listCollections cannot run inside a transaction, so the names
  // are enumerated first; the documents are then read in the
  // snapshot transaction. A collection created between the two is
  // missed by this export and caught by the next.
  const names = (await db.listCollections({}).toArray())
    .map((c) => c.name)
    .filter((name) => !name.startsWith('system.') && !TRANSIENT_COLLECTIONS.has(name))
    .sort();
  const readAll = async (
    session?: mongoose.ClientSession
  ): Promise<{
    collections: Record<string, Record<string, unknown>[]>;
    counts: Record<string, number>;
  }> => {
    const collections: Record<string, Record<string, unknown>[]> = {};
    const counts: Record<string, number> = {};
    for (const name of names) {
      const docs = (await db
        .collection(name)
        .find({}, { session })
        .toArray()) as Record<string, unknown>[];
      if (name === 'users') {
        for (const doc of docs) {
          for (const field of TRANSIENT_USER_FIELDS) delete doc[field];
        }
      }
      collections[name] = docs;
      counts[name] = docs.length;
    }
    // Tombstones ride every backup, even before the first deletion
    // creates the collection: their absence in a file must mean
    // "none recorded", never "not exported".
    for (const name of ['accounttombstones', 'recipetombstones', 'usernotices']) {
      if (!(name in collections)) {
        collections[name] = [];
        counts[name] = 0;
      }
    }
    return { collections, counts };
  };

  let snapshot = false;
  try {
    const hello = await db.admin().command({ hello: 1 });
    snapshot = Boolean(hello.setName) || hello.msg === 'isdbgrid';
  } catch {
    snapshot = false;
  }
  let collections: Record<string, Record<string, unknown>[]>;
  let counts: Record<string, number>;
  if (snapshot) {
    const session = await mongoose.startSession();
    try {
      let result:
        | Awaited<ReturnType<typeof readAll>>
        | undefined;
      await session.withTransaction(
        async () => {
          result = await readAll(session);
        },
        {
          readConcern: { level: 'snapshot' },
          readPreference: 'primary',
        }
      );
      ({ collections, counts } = result as Awaited<ReturnType<typeof readAll>>);
    } finally {
      await session.endSession();
    }
  } else {
    ({ collections, counts } = await readAll());
  }

  const date = new Date().toISOString().slice(0, 10);
  const body = JSON.stringify({
    success: true,
    // Export format version: a restore must refuse a file whose shape it
    // does not understand, instead of importing it blindly.
    formatVersion: 1,
    exportedAt: new Date().toISOString(),
    counts,
    collections,
  });
  // Size headers so a backup that has outgrown the restore limit is
  // visible at export time, not discovered during a disaster
  // recovery. The download itself stays plain JSON (the weekly
  // backup script depends on that); the gzip size is reported
  // because a gzipped copy is the recovery path for an export over
  // the plain limit, so the warning only fires when even the
  // gzipped backup would exceed the compressed cap.
  const sizeBytes = Buffer.byteLength(body, 'utf8');
  const gzipSizeBytes = (await promisify(gzip)(body)).byteLength;
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Content-Disposition', `attachment; filename="mealmate-backup-${date}.json"`);
  res.setHeader('X-Backup-Size-Bytes', String(sizeBytes));
  res.setHeader('X-Backup-Gzip-Size-Bytes', String(gzipSizeBytes));
  res.setHeader('X-Backup-Restore-Limit-Bytes', String(RESTORE_LIMIT_BYTES));
  res.setHeader(
    'X-Backup-Snapshot',
    snapshot ? 'snapshot' : 'unavailable-standalone'
  );
  if (Math.min(sizeBytes, gzipSizeBytes) > RESTORE_LIMIT_BYTES) {
    res.setHeader(
      'X-Backup-Warning',
      'This backup is too large to restore in the app.'
    );
  }
  res.send(body);
});

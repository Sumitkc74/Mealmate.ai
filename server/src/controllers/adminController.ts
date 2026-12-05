import type { Request, Response } from 'express';
import mongoose from 'mongoose';
import { promisify } from 'node:util';
import { gzip } from 'node:zlib';
import { asyncHandler } from '../utils/asyncHandler';
import { RESTORE_LIMIT_BYTES } from '../utils/backupLimits';

/**
 * Full-database backup download (owner-only, see `backupAuth`).
 *
 * Dumps every collection in the database as JSON so the data can be
 * restored if the free Atlas cluster is ever lost: Atlas M0 has no
 * backups of its own, and it pauses after 30 days with zero connections.
 *
 * The export is the whole database, not a list of collections: the
 * collections are enumerated at export time, so a collection added later
 * is included without a code change. System collections (`system.*`) are
 * the only exclusion — they are database internals, not app data.
 *
 * The native driver is used (not the Mongoose models) so `select: false`
 * fields that are durable state survive: the password hash (logins keep
 * working after a restore). Only the transient user fields with no restore
 * value are stripped — the password-reset token hash/expiry and the
 * failed-login / lockout counters, which are single-use or transient by
 * design.
 */
const TRANSIENT_USER_FIELDS = [
  'passwordResetToken',
  'passwordResetExpires',
  'failedLoginAttempts',
  'failedLoginAttemptTimes',
  'lockUntil',
] as const;

export const downloadBackup = asyncHandler(async (_req: Request, res: Response) => {
  const db = mongoose.connection.db;
  if (!db) throw new Error('Database is not connected');
  const names = (await db.listCollections().toArray())
    .map((c) => c.name)
    .filter((name) => !name.startsWith('system.'))
    .sort();

  const collections: Record<string, Record<string, unknown>[]> = {};
  const counts: Record<string, number> = {};
  for (const name of names) {
    const docs = (await db
      .collection(name)
      .find()
      .toArray()) as Record<string, unknown>[];
    if (name === 'users') {
      for (const doc of docs) {
        for (const field of TRANSIENT_USER_FIELDS) delete doc[field];
      }
    }
    collections[name] = docs;
    counts[name] = docs.length;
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
  if (Math.min(sizeBytes, gzipSizeBytes) > RESTORE_LIMIT_BYTES) {
    res.setHeader(
      'X-Backup-Warning',
      'This backup exceeds the restore limit even gzipped and cannot be restored through the API.'
    );
  }
  res.send(body);
});

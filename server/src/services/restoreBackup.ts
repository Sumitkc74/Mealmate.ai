import mongoose, { Types } from 'mongoose';
import { createHash, randomBytes } from 'node:crypto';
import { AppError } from '../utils/AppError';
import { logger } from '../config/logger';
import { DeletionRequest } from '../models/DeletionRequest';
import { User } from '../models/User';
import { buildDeletionReviewDetails } from '../controllers/authController';
import {
  pauseDeletionWorker,
  resumeDeletionWorker,
  countAbuseFlags,
  countRequestsByContact,
} from './accountDeletion';
import { DAY_MS, getDeletionSettings } from './deletionSettings';
import {
  frontendBaseUrl,
  ownerInbox,
  sendDeletionConfirmEmail,
  sendDeletionReviewEmail,
} from './mailer';

/** The only backup format this restore understands. */
export const BACKUP_FORMAT_VERSION = 1;

/** One failed reissue email — the restore itself still succeeds. */
export interface RestoreMailFailure {
  requestId: string;
  kind: 'confirmation' | 'review';
  error: string;
}

/** What a restore did, in the shape the admin endpoint returns. */
export interface RestoreReport {
  /** Documents upserted per collection. */
  imported: Record<string, number>;
  /** Scheduled requests reconciled against the restored users. */
  reconciled: { completed: number; keptScheduled: number };
  /** Links reissued (fresh token + email sent) per kind. */
  reissued: { confirmation: number; review: number };
  /** Things deliberately not done (see the restore notes). */
  skipped: string[];
  /** Reissue emails that failed — logged, listed, never fatal. */
  mailFailures: RestoreMailFailure[];
}

/**
 * Restore a backup file produced by GET /api/admin/backup. The export is
 * plain JSON, so ObjectIds and Dates arrive as strings — they are revived
 * here before import, or the restored documents would not match anything:
 * a user whose _id is a string can sign in (login looks the email up) but
 * every later authenticated request fails, because `protect` looks the
 * token's subject up by ObjectId.
 *
 * The import is an upsert by _id, so re-running a restore is safe: a
 * document already present is overwritten with the exported copy, and a
 * document missing from the file is left alone. The deletion worker is
 * paused for the whole restore (import + reconcile) and resumed in a
 * finally block, so a failed restore never leaves it paused.
 *
 * Scheduled deletions are reconciled before the worker resumes: a
 * restored `scheduled` request whose account no longer exists is marked
 * `completed` (the account is already gone); the rest stay scheduled.
 * Outstanding confirmation and review links are reissued with fresh
 * tokens (the old raw tokens were never stored, so they cannot be
 * re-sent) — contact-verification and report tokens are NOT reissued:
 * re-verifying a contact the restore cannot reach, and re-notifying a
 * victim about a request that may already be decided, are both out of
 * scope for a restore.
 */
export async function restoreBackup(body: unknown): Promise<RestoreReport> {
  const { collections } = validateBackupFile(body);

  pauseDeletionWorker();
  try {
    const report: RestoreReport = {
      imported: {},
      reconciled: { completed: 0, keptScheduled: 0 },
      reissued: { confirmation: 0, review: 0 },
      skipped: [],
      mailFailures: [],
    };
    const db = mongoose.connection.db;
    if (!db) throw new Error('Database is not connected');

    // Import every collection, upserting by _id. System collections are
    // database internals, never app data.
    const restoredRequests: Array<{
      _id: Types.ObjectId;
      status: string;
      user: Types.ObjectId;
      contactEmail: string;
      claimedName: string;
      claimedRecipe?: string;
      deleteRecipes: boolean;
      requesterId?: Types.ObjectId;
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
      if (withIds.length > 0) {
        await db.collection(name).bulkWrite(
          withIds.map((doc) => {
            const { _id, ...rest } = doc as Record<string, unknown> & {
              _id: Types.ObjectId;
            };
            return {
              updateOne: {
                filter: { _id },
                update: { $set: rest },
                upsert: true,
              },
            };
          }),
          { ordered: false }
        );
      }
      report.imported[name] = withIds.length;
      if (name === 'deletionrequests') {
        for (const doc of withIds) {
          restoredRequests.push({
            _id: doc._id as Types.ObjectId,
            status: String(doc.status ?? ''),
            user: doc.user as Types.ObjectId,
            contactEmail: String(doc.contactEmail ?? ''),
            claimedName: String(doc.claimedName ?? ''),
            claimedRecipe: doc.claimedRecipe as string | undefined,
            deleteRecipes: Boolean(doc.deleteRecipes),
            requesterId: doc.requesterId as Types.ObjectId | undefined,
          });
        }
      }
    }

    // Reconcile scheduled deletions against the restored users BEFORE
    // the worker resumes: a request whose account is gone is done.
    for (const req of restoredRequests) {
      if (req.status !== 'scheduled') continue;
      const exists = await User.exists({ _id: req.user });
      if (!exists) {
        await DeletionRequest.updateOne(
          { _id: req._id },
          { $set: { status: 'completed' } }
        );
        report.reconciled.completed += 1;
      } else {
        report.reconciled.keptScheduled += 1;
      }
    }
    const deletingCount = restoredRequests.filter(
      (req) => req.status === 'deleting'
    ).length;
    if (deletingCount > 0) {
      report.skipped.push(
        `${deletingCount} 'deleting' request(s) left for the sweep's stale-claim reclaim`
      );
    }

    // Reissue outstanding links with fresh tokens. The raw tokens were
    // never stored, so the old links cannot be re-sent — each gets a new
    // 32-byte token with a fresh expiry from the live settings.
    const settings = await getDeletionSettings();
    for (const req of restoredRequests) {
      if (req.status !== 'pending-confirmation' && req.status !== 'pending-approval') {
        continue;
      }
      const user = await User.findById(req.user);
      if (!user) {
        report.skipped.push(
          `${req.status} request ${String(req._id)} skipped: account not found`
        );
        continue;
      }
      const token = randomBytes(32).toString('hex');
      const tokenHash = createHash('sha256').update(token).digest('hex');
      const expires = new Date(Date.now() + settings.tokenTtlDays * DAY_MS);
      try {
        if (req.status === 'pending-confirmation') {
          await DeletionRequest.updateOne(
            { _id: req._id },
            {
              $set: {
                confirmTokenHash: tokenHash,
                confirmTokenExpires: expires,
              },
            }
          );
          const confirmUrl = `${frontendBaseUrl()}/confirm-deletion?token=${token}`;
          await sendDeletionConfirmEmail(user.email, confirmUrl, settings);
          report.reissued.confirmation += 1;
        } else {
          await DeletionRequest.updateOne(
            { _id: req._id },
            {
              $set: {
                approveTokenHash: tokenHash,
                approveTokenExpires: expires,
              },
            }
          );
          const approveUrl = `${frontendBaseUrl()}/approve-deletion?token=${token}`;
          const details = await buildDeletionReviewDetails(user, {
            claimedName: req.claimedName,
            claimedRecipe: req.claimedRecipe,
            contactEmail: req.contactEmail,
            deleteRecipes: req.deleteRecipes,
            requesterId: req.requesterId ? String(req.requesterId) : undefined,
          });
          await sendDeletionReviewEmail(
            ownerInbox(),
            {
              ...details,
              contactEmailVerified: false,
              priorFlags: await countAbuseFlags(req.contactEmail),
              priorRequests: await countRequestsByContact(
                req.contactEmail,
                String(req._id)
              ),
            },
            approveUrl,
            settings
          );
          report.reissued.review += 1;
        }
      } catch (err) {
        // A failed reissue email must not fail the restore: the request
        // is restored and the token is fresh, so the admin can re-send
        // the review (or the requester can submit again) afterwards.
        const message = err instanceof Error ? err.message : String(err);
        logger.error(
          { err, requestId: String(req._id) },
          'Restore link reissue email failed'
        );
        report.mailFailures.push({
          requestId: String(req._id),
          kind: req.status === 'pending-confirmation' ? 'confirmation' : 'review',
          error: message,
        });
      }
    }

    report.skipped.push(
      'contact-verification tokens not reissued',
      'report tokens not reissued'
    );
    return report;
  } finally {
    resumeDeletionWorker();
  }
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

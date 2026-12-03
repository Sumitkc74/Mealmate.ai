import { api } from '@/lib/api';

/**
 * Parse the filename out of a Content-Disposition header, if present.
 * The server sends `attachment; filename="mealmate-backup-YYYY-MM-DD.json"`.
 */
export function filenameFromContentDisposition(
  header: string | undefined | null
): string | null {
  if (!header) return null;
  const quoted = /filename="([^"]+)"/.exec(header);
  if (quoted) return quoted[1] ?? null;
  const bare = /filename=([^;\s]+)/.exec(header);
  return bare?.[1] ?? null;
}

/** Fallback filename when the server sends no Content-Disposition. */
export function fallbackBackupFilename(): string {
  return `mealmate-backup-${new Date().toISOString().slice(0, 10)}.json`;
}

/**
 * Download the full-database backup as a file, using the admin session
 * (the shared axios instance sends the cookie — no token is involved).
 *
 * The JSON goes straight to a file download: it is never rendered or
 * stored in the app, because it contains password hashes. Same
 * Blob + temporary-link approach as the recipe-import template
 * downloads.
 */
/** Restore cap mirrored from the server's shared backupLimits constant. */
export const BACKUP_RESTORE_LIMIT_BYTES = 50 * 1024 * 1024;

export interface BackupDownloadResult {
  filename: string;
  sizeBytes: number;
  /** Gzipped size reported by the server, when it sends the header. */
  gzipSizeBytes?: number;
  /**
   * True when the backup is too large to restore through the API
   * even gzipped. A plain export over the limit whose gzip fits is
   * restorable via the gzip restore path, so it does not warn.
   */
  exceedsRestoreLimit: boolean;
}

function headerSizeBytes(value: unknown): number | undefined {
  const parsed = typeof value === 'string' ? Number(value) : NaN;
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;
}

export async function downloadBackupFile(): Promise<BackupDownloadResult> {
  const res = await api.get('/admin/backup', { responseType: 'blob' });
  const filename =
    filenameFromContentDisposition(res.headers?.['content-disposition']) ??
    fallbackBackupFilename();
  const blob =
    res.data instanceof Blob
      ? res.data
      : new Blob([res.data], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
  const gzipSizeBytes = headerSizeBytes(
    res.headers?.['x-backup-gzip-size-bytes']
  );
  return {
    filename,
    sizeBytes: blob.size,
    gzipSizeBytes,
    exceedsRestoreLimit:
      Math.min(blob.size, gzipSizeBytes ?? blob.size) >
      BACKUP_RESTORE_LIMIT_BYTES,
  };
}

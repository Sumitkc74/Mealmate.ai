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
  /** True when the file is too large to restore through the API. */
  exceedsRestoreLimit: boolean;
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
  return {
    filename,
    sizeBytes: blob.size,
    exceedsRestoreLimit: blob.size > BACKUP_RESTORE_LIMIT_BYTES,
  };
}

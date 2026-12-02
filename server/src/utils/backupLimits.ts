/**
 * The largest backup the restore endpoint accepts. Export and restore
 * share this constant so the export size warning can never drift from
 * the restore cap: a backup larger than this cannot be restored
 * through the API.
 *
 * 50 MiB is a deliberate tradeoff: the restore route is admin-only, so
 * the memory cost of parsing a body this size is bounded to an
 * authenticated admin action, while the previous 10 MiB cap could be
 * outgrown by an ordinary export with no warning.
 */
export const RESTORE_LIMIT_BYTES = 50 * 1024 * 1024;

/** Express body-parser limit string matching RESTORE_LIMIT_BYTES. */
export const RESTORE_LIMIT_LABEL = '50mb';

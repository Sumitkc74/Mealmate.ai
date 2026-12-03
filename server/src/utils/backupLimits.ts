/**
 * Backup restore size limits and the recovery path for large exports.
 *
 * Plain JSON restore bodies are capped at 50 MiB. An export larger
 * than that can still be restored by gzipping the JSON file and
 * posting it to POST /api/admin/restore with either
 * `Content-Encoding: gzip` or `Content-Type: application/gzip`:
 * the compressed body must fit the same 50 MiB cap, and the
 * decompressed JSON must fit the 500 MiB cap below. Export and
 * restore share these constants so the export size warning can
 * never drift from what restore actually accepts.
 *
 * 50 MiB compressed is a deliberate tradeoff: the restore route is
 * admin-only and the parser runs after rate limiting and admin
 * auth, so the memory cost is bounded to an authenticated admin
 * action, while the previous 10 MiB cap could be outgrown by an
 * ordinary export with no warning. The 500 MiB decompressed cap is
 * a zip-bomb guard, not a promise that every host has the RAM to
 * parse a backup that large.
 */
export const RESTORE_LIMIT_BYTES = 50 * 1024 * 1024;

/** Express body-parser limit string matching RESTORE_LIMIT_BYTES. */
export const RESTORE_LIMIT_LABEL = '50mb';

/** Largest JSON a gzipped restore body may decompress to. */
export const RESTORE_DECOMPRESSED_LIMIT_BYTES = 500 * 1024 * 1024;

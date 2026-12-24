import { json, type NextFunction, type Request, type Response } from 'express';
import { gunzip } from 'node:zlib';
import { AppError } from '../utils/AppError';
import {
  RESTORE_DECOMPRESSED_LIMIT_BYTES,
  RESTORE_LIMIT_BYTES,
  RESTORE_LIMIT_LABEL,
} from '../utils/backupLimits';

const plainJsonParser = json({ limit: RESTORE_LIMIT_LABEL });

function isGzipRestore(req: Request): boolean {
  const encoding = req.headers['content-encoding'];
  if (
    typeof encoding === 'string' &&
    encoding
      .toLowerCase()
      .split(',')
      .map((token) => token.trim())
      .some((token) => token === 'gzip' || token === 'x-gzip')
  ) {
    return true;
  }
  const contentType = req.headers['content-type']?.toLowerCase().split(';')[0]?.trim();
  return contentType === 'application/gzip' || contentType === 'application/x-gzip';
}

/**
 * Parse a restore body after the route's rate-limit/auth checks.
 *
 * Plain JSON keeps the existing body-parser behavior. Gzip bodies
 * (Content-Encoding: gzip, or an application/gzip content type) are
 * read with the same 50 MiB compressed cap, then decompressed with
 * a hard 500 MiB output cap so a zip bomb cannot expand without
 * bound. This middleware must stay behind protect/requireRole in
 * adminRoutes: unauthenticated bodies are rejected before any
 * decompression or parsing happens here.
 */
export function restoreBodyParser(req: Request, res: Response, next: NextFunction): void {
  if (!isGzipRestore(req)) {
    plainJsonParser(req, res, next);
    return;
  }

  const chunks: Buffer[] = [];
  let compressedBytes = 0;
  let settled = false;

  const fail = (err: Error) => {
    if (settled) return;
    settled = true;
    next(err);
  };

  req.on('data', (chunk: Buffer | string) => {
    if (settled) return;
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    compressedBytes += buffer.byteLength;
    if (compressedBytes > RESTORE_LIMIT_BYTES) {
      chunks.length = 0;
      fail(new AppError('That backup file is too large to restore here. Please try a smaller one.', 413));
      return;
    }
    chunks.push(buffer);
  });

  req.on('error', () => {
    fail(AppError.badRequest('We could not read that backup file. Please try again.'));
  });

  req.on('end', () => {
    if (settled) return;
    gunzip(
      Buffer.concat(chunks, compressedBytes),
      { maxOutputLength: RESTORE_DECOMPRESSED_LIMIT_BYTES },
      (err, decompressed) => {
        if (settled) return;
        if (err) {
          const code = (err as NodeJS.ErrnoException).code;
          if (code === 'ERR_BUFFER_TOO_LARGE') {
            fail(new AppError('That backup file is too large to restore here. Please try a smaller one.', 413));
          } else {
            fail(AppError.badRequest('That backup file could not be opened. Please choose the backup file you downloaded and try again.'));
          }
          return;
        }
        try {
          req.body = JSON.parse(decompressed.toString('utf8')) as unknown;
        } catch {
          fail(AppError.badRequest('That backup file could not be opened. Please choose the backup file you downloaded and try again.'));
          return;
        }
        settled = true;
        next();
      }
    );
  });
}

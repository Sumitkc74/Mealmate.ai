import type { Request, Response, NextFunction } from 'express';
import { ZodError } from 'zod';
import mongoose from 'mongoose';
import { AppError } from '../utils/AppError';
import { env } from '../config/env';
import { logger } from '../config/logger';

export function notFoundHandler(_req: Request, _res: Response, next: NextFunction) {
  // Do not echo the requested URL back: it lets an attacker confirm which
  // paths exist and reflects arbitrary input in the response.
  next(AppError.notFound('We could not find what you were looking for.'));
}

// eslint-disable-next-line @typescript-eslint/no-unused-vars
export function errorHandler(err: unknown, req: Request, res: Response, _next: NextFunction) {
  let statusCode = 500;
  let message = 'Something went wrong on our side. Please try again in a moment.';
  let details: unknown;

  if (err instanceof AppError) {
    statusCode = err.statusCode;
    message = err.message;
    details = err.details;
  } else if (
    err instanceof Error &&
    (err as { type?: unknown }).type === 'entity.too.large'
  ) {
    // body-parser's limit error (e.g. a backup over the restore
    // route's 10mb): answer the real 413, not a generic 500 — the
    // caller can only fix this by sending less.
    statusCode = 413;
    message = 'That file is too large. Please try a smaller one.';
  } else if (err instanceof ZodError) {
    statusCode = 400;
    // Show the first plain-English reason (e.g. the password or consent
    // rule) instead of a bare "Validation error" the user cannot act on.
    // Zod's own default wording ("Required", "String must contain at
    // least 8 character(s)", "Invalid enum value...") is technical, so
    // those fall back to a plain check-what-you-entered line; the full
    // field details still ride along in `details`.
    const first = err.issues[0]?.message ?? '';
    message =
      first &&
      !/^(Required|Invalid (email|url|date|enum value|type|input)|String must contain|Number must be|Array must contain|Expected |Unrecognized key)/i.test(
        first
      )
        ? first
        : 'Please check what you entered and try again.';
    details = err.flatten();
  } else if (err instanceof mongoose.Error.ValidationError) {
    statusCode = 400;
    message = 'Please check what you entered and try again.';
    details = Object.fromEntries(
      Object.entries(err.errors).map(([k, v]) => [k, (v as { message: string }).message])
    );
  } else if (err instanceof mongoose.Error.CastError) {
    statusCode = 400;
    // Do not echo the offending value: it reflects user input in the response.
    message = 'We could not find what you were looking for.';
  } else if (err instanceof Error) {
    message =
      env.NODE_ENV === 'production'
        ? 'Something went wrong on our side. Please try again in a moment.'
        : err.message;
  }

  if (statusCode >= 500) {
    logger.error({ err, path: req.originalUrl, method: req.method }, 'Unhandled error');
    // Operational AppErrors carry a deliberate user-facing message (e.g. the
    // 503 "Password reset is not available right now"). Keep it. Only
    // unexpected errors get the generic message in production.
    if (!(err instanceof AppError) && env.NODE_ENV === 'production') {
      message = 'Something went wrong on our side. Please try again in a moment.';
    }
  } else {
    logger.warn({ err: (err as Error)?.message, path: req.originalUrl }, 'Request error');
  }

  res.status(statusCode).json({
    success: false,
    message,
    ...(details !== undefined ? { details } : {}),
    ...(env.NODE_ENV !== 'production' && err instanceof Error ? { stack: err.stack } : {}),
  });
}

/**
 * Application-wide HTTP error class.
 * Throw inside controllers/services; the global error handler converts to a JSON response.
 */
export class AppError extends Error {
  public readonly statusCode: number;
  public readonly isOperational: boolean;
  public readonly details?: unknown;

  constructor(message: string, statusCode = 500, details?: unknown) {
    super(message);
    this.statusCode = statusCode;
    this.isOperational = true;
    this.details = details;
    Object.setPrototypeOf(this, AppError.prototype);
    Error.captureStackTrace?.(this, this.constructor);
  }

  static badRequest(message = 'Please check what you entered and try again.', details?: unknown) {
    return new AppError(message, 400, details);
  }
  static unauthorized(message = 'Please sign in to continue.') {
    return new AppError(message, 401);
  }
  static forbidden(message = 'You do not have permission to do that.') {
    return new AppError(message, 403);
  }
  static notFound(message = 'We could not find what you were looking for.') {
    return new AppError(message, 404);
  }
  static conflict(message = 'That changed while you were working. Please reload and try again.', details?: unknown) {
    return new AppError(message, 409, details);
  }
  static badGateway(message = 'Something went wrong on our side. Please try again in a moment.') {
    return new AppError(message, 502);
  }
}

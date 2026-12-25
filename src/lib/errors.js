export class AppError extends Error {
  constructor(status, code, message, extra = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

export const badRequest = (message, extra) => new AppError(400, 'invalid_input', message, extra);
export const unauthorized = (message = 'Please log in.') => new AppError(401, 'unauthenticated', message);
export const forbidden = (message = 'Your account cannot do this.') => new AppError(403, 'forbidden', message);
export const notFound = (message = 'Not found.') => new AppError(404, 'not_found', message);
export const conflict = (code, message, extra) => new AppError(409, code, message, extra);
export const tooMany = (message, retryAfterMs) =>
  new AppError(429, 'rate_limited', message, { retryAfterSeconds: Math.max(1, Math.ceil(retryAfterMs / 1000)) });

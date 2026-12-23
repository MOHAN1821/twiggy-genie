/** Typed application error. `code` is stable and machine-readable (used by MCP clients and the UI). */
export class AppError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly status = 400,
    public readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'AppError';
  }
}

export const Errors = {
  unauthorized: (msg = 'Authentication required') => new AppError('UNAUTHORIZED', msg, 401),
  forbidden: (msg = 'Forbidden') => new AppError('FORBIDDEN', msg, 403),
  notFound: (what: string) => new AppError('NOT_FOUND', `${what} not found`, 404),
  validation: (msg: string, details?: Record<string, unknown>) => new AppError('VALIDATION_ERROR', msg, 400, details),
  conflict: (code: string, msg: string, details?: Record<string, unknown>) => new AppError(code, msg, 409, details),
  unprocessable: (code: string, msg: string, details?: Record<string, unknown>) => new AppError(code, msg, 422, details),
};

/** express-rate-limit handler that answers in the API's normal error shape (the UI shows the message). */
export const rateLimitMessage =
  (message: string) =>
  (_req: unknown, res: { status: (n: number) => { json: (b: unknown) => void } }) =>
    res.status(429).json({ ok: false, error: { code: 'RATE_LIMITED', message } });

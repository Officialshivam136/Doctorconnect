export class AppError extends Error {
  constructor(
    public readonly code: string,
    public readonly status: number,
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
  }
}
export const badRequest = (m: string, d?: unknown) => new AppError("BAD_REQUEST", 400, m, d);
export const unauthorized = (m = "Authentication required") => new AppError("UNAUTHENTICATED", 401, m);
export const forbidden = (m = "You do not have permission to perform this action", code = "FORBIDDEN") =>
  new AppError(code, 403, m);
export const notFound = (m = "Resource not found") => new AppError("NOT_FOUND", 404, m);
export const conflict = (m: string, code = "CONFLICT") => new AppError(code, 409, m);
export const tooMany = (m = "Too many requests, please try again later") => new AppError("RATE_LIMITED", 429, m);

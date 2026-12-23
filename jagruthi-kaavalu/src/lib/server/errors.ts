export class AppError extends Error {
  /** retryAfter: seconds, sent as a Retry-After header for RATE_LIMITED. */
  constructor(public code: string, public status = 400, message?: string, public retryAfter?: number) {
    super(message ?? code);
  }
}

const STATUS: Record<string, number> = {
  NOT_AUTHENTICATED: 401, FORBIDDEN: 403, RATE_LIMITED: 429, HOUSEHOLD_FULL: 409, DUPLICATE_INVITATION: 409,
  ALREADY_MEMBER: 409, ALREADY_IN_HOUSEHOLD: 409, INVITATION_NOT_FOUND: 404, INVITATION_NOT_PENDING: 409,
  INVITATION_EXPIRED: 410, INVITATION_EMAIL_MISMATCH: 403, EMAIL_NOT_VERIFIED: 403, MEMBER_NOT_FOUND: 404,
  TRANSFER_REQUIRED: 409, ADMIN_CANNOT_REMOVE_SELF: 409, DEVICE_ALREADY_PAIRED: 409, HOUSEHOLD_HAS_DEVICE: 409,
  SIMULATION_ISOLATION: 403, INVALID_COMMAND_TRANSITION: 409, NOT_IN_HOUSEHOLD: 404,
  HOUSEHOLD_ARCHIVED: 409, TRANSFER_PENDING: 409, TRANSFER_NOT_PENDING: 409, TRANSFER_EXPIRED: 410, HOUSEHOLD_MISMATCH: 409,
  VALIDATION_FAILED: 422, REAUTH_REQUIRED: 401, AUDIT_IMMUTABLE: 403, PAYLOAD_TOO_LARGE: 413,
  INCIDENT_NOT_ACTIVE: 409, PUSH_ENDPOINT_NOT_ALLOWED: 422,
};

/** Maps a Postgres exception raised by public.raise_app() to an AppError. */
export function fromDbError(e: unknown): AppError | null {
  const err = e as { code?: string; message?: string };
  if (err?.code === "P0001" && err.message && /^[A-Z_]+$/.test(err.message)) {
    return new AppError(err.message, STATUS[err.message] ?? 400);
  }
  if (err?.code === "23505") return new AppError("CONFLICT", 409);
  if (err?.code === "22P02") return new AppError("NOT_FOUND", 404);   // malformed id in a URL: no 500, no detail
  if (err?.code === "42501") return new AppError("FORBIDDEN", 403);
  return null;
}

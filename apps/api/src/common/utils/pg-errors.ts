/** Postgres SQLSTATE for a unique-constraint violation. */
export const PG_UNIQUE_VIOLATION = '23505';

/**
 * SQLSTATEs Postgres raises when a *value* cannot be stored or parsed: too long, out of range,
 * not a date, a NUL byte, not a uuid. The request carried it, so it is the client's error.
 */
const PG_BAD_VALUE = new Set(['22001', '22003', '22007', '22008', '22021', '22P02', '22P05']);

export function isBadValueError(err: unknown): boolean {
  return typeof err === 'object' && err !== null && PG_BAD_VALUE.has(String((err as { code?: unknown }).code));
}

export function isUniqueViolation(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: string }).code === PG_UNIQUE_VIOLATION;
}

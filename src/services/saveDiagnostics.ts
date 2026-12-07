// Member 3 (Yonghee) — DEVELOPMENT-ONLY reference-save diagnostics.
// Exposes the ACTUAL failure behind the generic "reference could not be
// saved" message: error code, sanitised message, failing operation and
// payload shape (counts only — never raw landmarks, health data, tokens or
// personal identifiers).
//
// Logging is gated on import.meta.env.DEV: production builds contain NO
// logging statements after tree-shaking, and even in dev nothing sensitive
// is printed.

/** One sanitised diagnostic entry. */
export interface SaveDiagnostic {
  operation: string;
  code: string | null;
  /** Error message with any long values truncated (no payload data). */
  message: string;
  /** Shape summary: field names, types and counts — never values. */
  shape: Record<string, string | boolean | null>;
  at: string; // ISO time
}

function summariseShape(value: unknown, depth = 0): Record<string, string | boolean | null> {
  const shape: Record<string, string | boolean | null> = {};
  if (value === null || value === undefined) return shape;
  if (typeof value !== 'object') return { type: typeof value };
  if (depth > 1) return { type: 'object' };
  const obj = value as Record<string, unknown>;
  for (const key of Object.keys(obj)) {
    const v = obj[key];
    if (Array.isArray(v)) {
      shape[key] = `list[${v.length}]`;
    } else if (v !== null && typeof v === 'object') {
      if ('toMillis' in (v as object)) {
        shape[key] = 'sentinel:serverTimestamp';
      } else {
        const nested = summariseShape(v, depth + 1);
        shape[key] = `map{${Object.keys(nested).join(',')}}`;
      }
    } else if (typeof v === 'boolean') {
      shape[key] = v;
    } else if (typeof v === 'number') {
      // Numeric VALUES can be health-related measurements (angles, scores):
      // never logged. Only the TYPE is reported.
      shape[key] = 'number';
    } else if (typeof v === 'string') {
      shape[key] = `string[${v.length}]`;
    } else {
      shape[key] = typeof v;
    }
  }
  return shape;
}

/** Extract a Firebase error code without exposing message content. */
function errorCode(err: unknown): string | null {
  if (err instanceof Error && 'code' in err) {
    const code = (err as { code?: unknown }).code;
    return typeof code === 'string' ? code : null;
  }
  return null;
}

/** Truncated message — FirebaseError messages are safe but long. */
function sanitisedMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  return raw.length > 200 ? `${raw.slice(0, 200)}…` : raw;
}

/**
 * Log a reference-save failure with full sanitised context. Dev-only.
 * Safe: no landmarks, no health values, no tokens, no identifiers — field
 * names, counts, types and the error code/message only.
 */
export function logSaveFailure(operation: string, err: unknown, payload?: unknown): void {
  if (!import.meta.env.DEV) return;
  const diagnostic: SaveDiagnostic = {
    operation,
    code: errorCode(err),
    message: sanitisedMessage(err),
    shape: payload !== undefined ? summariseShape(payload) : {},
    at: new Date().toISOString(),
  };
  // Structured, greppable console entry.
  console.error(`[reference-save] FAILED ${operation}`, diagnostic);
}

/** Log which branch of the bundle save is being attempted. Dev-only.
 * The detail values are caller-supplied and must be COUNTS/branch flags
 * only — never measurement values (the call sites enforce this). */
export function logSaveAttempt(
  operation: string,
  detail: Record<string, string | number | boolean | null>,
): void {
  if (!import.meta.env.DEV) return;
  console.info(`[reference-save] attempt ${operation}`, detail);
}

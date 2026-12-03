/**
 * Angle measurement freshness (Member 1).
 *
 * Tracking loss already nulls the angle in the observation and clears
 * the smoother, so a STALE VALUE IS NEVER MEASURED. This helper guards
 * the DISPLAY side: a measurement older than a short window must not be
 * presented as the current angle (e.g. the UI's state retains the last
 * non-null value while frames with angle: null arrive).
 */

import { AngleMeasurement } from './types';

/** A measurement older than this is not "current" (ms). */
export const MEASUREMENT_FRESHNESS_MS = 500;

/**
 * A measurement is fresh when it exists and its timestamp is within
 * the freshness window of `nowMs`. Null measurements are never fresh.
 *
 * CLOCK CONTRACT: observation timestamps originate from
 * `performance.now()` in MovementLoop (milliseconds since page load).
 * Callers MUST pass a `nowMs` from the SAME clock —
 * `performance.now()`, never `Date.now()` (different epoch and
 * origin: mixing them makes every measurement look either instantly
 * stale or far in the future). Both are milliseconds; the units agree,
 * the epochs do not.
 */
export function isMeasurementFresh(
  measurement: AngleMeasurement | null,
  nowMs: number,
  windowMs = MEASUREMENT_FRESHNESS_MS,
): boolean {
  if (measurement === null) return false;
  const age = nowMs - measurement.timestamp;
  return Number.isFinite(age) && age >= 0 && age <= windowMs;
}

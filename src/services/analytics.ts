// Member 3 (Yonghee) — Recovery analytics.
// Pure functions over the Firestore history records: no Firebase calls, no
// React, so they are unit-testable and usable by Abigail's dashboard and the
// shareable summary alike.
//
// Safety: displays observed movement trends only — never recovery percentages
// or treatment-effectiveness claims. Baseline, prescribed target and measured
// angles stay separate values throughout.
import type { Timestamp } from 'firebase/firestore';
import type { SessionSummaryRecord } from './records';
import type { PainDiaryEntry } from './records';

export type WithServerTime<T> = T & { serverTimestamp: Timestamp | null };

/** One daily data point for a trend chart. */
export interface DailyAnglePoint {
  day: string; // YYYY-MM-DD (device-local date of the session)
  maxMeasuredAngleDeg: number; // best reach that day; null-angle sessions excluded
  /**
   * Target snapshot from that day's best session, null when no target was
   * advised. The legacy numeric 0 sentinel ("no target") maps to null so
   * charts never show a prescribed 0-degree target. Automatically generated
   * historical values are never presented as confirmed targets: the
   * assessed snapshot (assessedTargetDeg) is preferred when present.
   */
  prescribedTargetDeg: number | null;
}

export interface DailyPainPoint {
  day: string; // YYYY-MM-DD
  painBefore: number; // last reported pre-exercise pain that day
}

export interface ConsistencyStats {
  totalSessions: number;
  activeDays: number; // distinct days with at least one completed session
  currentStreakDays: number; // consecutive days ending today or yesterday
  firstSessionDay: string | null;
  lastSessionDay: string | null;
}

export interface AngleTrendStats {
  firstDay: DailyAnglePoint | null;
  latestDay: DailyAnglePoint | null;
  /** Latest day's angle minus first day's angle (observed change, degrees). */
  observedChangeDeg: number | null;
}

function dayOf(ms: number): string {
  const d = new Date(ms);
  const mm = `${d.getMonth() + 1}`.padStart(2, '0');
  const dd = `${d.getDate()}`.padStart(2, '0');
  return `${d.getFullYear()}-${mm}-${dd}`;
}

/**
 * COMPATIBILITY HEURISTIC (not definitive validation): epoch-ms timestamps
 * for modern patient records must postdate 2001-09-09 (the earliest value a
 * 32-bit signed time_t can represent, a convenient pre-modern-era cutoff).
 * The movement engine's monotonic clock (performance.now()-derived
 * startedAt/endedAt) yields small page-relative numbers that fail this
 * check and are therefore not treated as event times; their history falls
 * back to the CONFIRMED server timestamp, else unknown. Yi Tong will
 * implement the proper epoch timestamp contract in the engine separately.
 */
export const PLAUSIBLE_EPOCH_MS = 100_000_000_000; // 2001-09-09T01:46:40Z

function isPlausibleEpochMs(ms: number): boolean {
  return Number.isFinite(ms) && ms >= PLAUSIBLE_EPOCH_MS;
}

/**
 * Sorts newest-first with UNKNOWN-timestamp entries LAST regardless of
 * chronological direction (unknown entries carry timestamp 0 + the
 * timestampUnknown flag — the sentinel never reaches date formatting).
 * Shared by the Firebase and mock adapters; dependency-free and unit-tested
 * directly.
 */
export function sortUnknownLast<T extends { timestamp: number; timestampUnknown?: boolean }>(
  entries: T[],
): T[] {
  return [...entries].sort((a, b) => {
    const aUnknown = a.timestampUnknown === true;
    const bUnknown = b.timestampUnknown === true;
    if (aUnknown !== bUnknown) return aUnknown ? 1 : -1;
    return b.timestamp - a.timestamp;
  });
}

/**
 * The timestamp policy used everywhere patient history is ordered
 * (docs/backend-reliability.md):
 * - EVENT time (the record's own reliable original timestamp) is the
 *   patient-history time: sessions use startedAt, diary entries use the
 *   check-in clientTimestamp.
 * - The CONFIRMED server timestamp is the legacy fallback where the event
 *   time is unavailable.
 * - A PENDING server timestamp (null locally) is never confused with a
 *   confirmed one; `pendingServerAck` tracks it separately.
 * - Unknown (neither available) is explicit: ms === null — never
 *   Date.now(), so records never appear as newly recorded entries.
 */
export interface ResolvedEventTime {
  ms: number | null;
  source: 'event' | 'server' | 'unknown';
  /** True when the server has not yet acknowledged (timestamp pending). */
  pendingServerAck: boolean;
}

export function resolveEventTime(event: {
  startedAt?: number;
  clientTimestamp?: number;
  serverTimestamp: Timestamp | null;
}): ResolvedEventTime {
  const pendingServerAck = event.serverTimestamp === null;
  const eventMs = event.startedAt ?? event.clientTimestamp;
  if (
    eventMs !== undefined &&
    Number.isFinite(eventMs) &&
    isPlausibleEpochMs(eventMs)
  ) {
    return { ms: eventMs, source: 'event', pendingServerAck };
  }
  const serverMs = event.serverTimestamp?.toMillis();
  if (serverMs !== undefined && Number.isFinite(serverMs)) {
    return { ms: serverMs, source: 'server', pendingServerAck };
  }
  return { ms: null, source: 'unknown', pendingServerAck };
}

function serverMs(
  entry:
    | { serverTimestamp: Timestamp | null; startedAt?: number; timestamp?: never }
    | { serverTimestamp: Timestamp | null; startedAt?: never; timestamp?: number },
): number {
  // Unified with resolveEventTime: EVENT time first (session startedAt /
  // diary clientTimestamp), CONFIRMED server timestamp as the fallback.
  // Relative-clock event times (pre-heuristic values from the movement
  // engine's performance.now() clock) are rejected inside resolveEventTime
  // and fall back to the server timestamp. No Date.now() fallback: a record
  // with no valid timestamp is invalid, not silently dated to today.
  const resolved = resolveEventTime({
    startedAt: entry.startedAt,
    clientTimestamp: entry.timestamp,
    serverTimestamp: entry.serverTimestamp,
  });
  return resolved.ms === null ? Number.NaN : resolved.ms;
}

/**
 * Grouping key for a record's timestamp. Returns null for invalid timestamps
 * (NaN epoch ms, or no serverTimestamp and no real client-side fallback), so
 * callers can skip them instead of silently pooling corrupt records under a
 * "NaN-NaN-NaN" day.
 */
function dayKeyOf(
  entry:
    | { serverTimestamp: Timestamp | null; startedAt?: number; timestamp?: never }
    | { serverTimestamp: Timestamp | null; startedAt?: never; timestamp?: number },
): string | null {
  const ms = serverMs(entry);
  if (!Number.isFinite(ms)) return null;
  const day = dayOf(ms);
  return day.includes('NaN') ? null : day;
}

// ---------------------------------------------------------------------------
// Angle trend — one point per active day (the day's best valid reach).
// ---------------------------------------------------------------------------

export interface TrendFilter {
  /** Restrict to one exercise's history (prevents mixing incompatible
   * measurements). Undefined = legacy/unknown identity. */
  exerciseId?: string;
  /** Restrict to one shoulder side. */
  shoulderSide?: 'left' | 'right';
}

/**
 * Effective target snapshot for a session: the independent assessment's
 * snapshot when present; otherwise the legacy reference value ONLY when it
 * is a real (> 0) physiotherapist-entered number. The legacy 0 sentinel and
 * missing assessments both yield null — never a "prescribed 0° target", and
 * automatically generated values are never presented as confirmed.
 */
function effectiveTargetDeg(
  s: WithServerTime<SessionSummaryRecord>,
): number | null {
  if (s.assessedTargetDeg !== undefined) return s.assessedTargetDeg;
  // Legacy: only a positive value is a real human-entered target.
  return s.prescribedTargetDeg > 0 ? s.prescribedTargetDeg : null;
}

export function buildDailyAngleTrend(
  sessions: WithServerTime<SessionSummaryRecord>[],
  filter: TrendFilter = {},
): DailyAnglePoint[] {
  const bestByDay = new Map<string, DailyAnglePoint>();
  for (const s of sessions) {
    // Exercise identity isolation: sessions of OTHER exercises are excluded;
    // legacy sessions (no exerciseId) only join when no filter is set, so
    // unknown historical identities stay separate unless explicitly mixed.
    if (filter.exerciseId !== undefined && s.exerciseId !== filter.exerciseId) continue;
    if (filter.shoulderSide !== undefined && s.shoulderSide !== filter.shoulderSide) continue;
    if (s.maxMeasuredAngleDeg === null) continue; // never invent values
    const day = dayKeyOf(s);
    if (day === null) continue; // invalid timestamp — never corrupt the trend
    const existing = bestByDay.get(day);
    if (!existing || s.maxMeasuredAngleDeg > existing.maxMeasuredAngleDeg) {
      bestByDay.set(day, {
        day,
        maxMeasuredAngleDeg: s.maxMeasuredAngleDeg,
        prescribedTargetDeg: effectiveTargetDeg(s),
      });
    }
  }
  return [...bestByDay.values()].sort((a, b) => a.day.localeCompare(b.day));
}

export function summariseAngleTrend(
  trend: DailyAnglePoint[],
): AngleTrendStats {
  if (trend.length === 0) {
    return { firstDay: null, latestDay: null, observedChangeDeg: null };
  }
  const first = trend[0];
  const last = trend[trend.length - 1];
  if (!first || !last) {
    return { firstDay: null, latestDay: null, observedChangeDeg: null };
  }
  const firstDay: DailyAnglePoint = first;
  const latestDay: DailyAnglePoint = last;
  return {
    firstDay,
    latestDay,
    observedChangeDeg:
      latestDay.day === firstDay.day
        ? null // one day of data — no trend yet
        : latestDay.maxMeasuredAngleDeg - firstDay.maxMeasuredAngleDeg,
  };
}

// ---------------------------------------------------------------------------
// Consistency — sessions per day, current streak.
// ---------------------------------------------------------------------------

export function summariseConsistency(
  sessions: WithServerTime<SessionSummaryRecord>[],
  today: Date = new Date(),
): ConsistencyStats {
  const days = new Set<string>();
  for (const s of sessions) {
    const day = dayKeyOf(s);
    if (day === null) continue;
    days.add(day);
  }
  const sortedDays = [...days].sort();

  // Streak counts backwards from today (or yesterday, so a morning-before-
  // exercise check doesn't show a broken streak). `today` is injectable so
  // tests are deterministic regardless of the real clock.
  let currentStreakDays = 0;
  for (let i = 0; ; i++) {
    const d = new Date(today);
    d.setDate(d.getDate() - i);
    if (days.has(dayOf(d.getTime()))) {
      currentStreakDays++;
    } else if (i === 0) {
      // Today missing is fine — the streak can still anchor on yesterday.
      continue;
    } else {
      break; // neither today (nor yesterday as of i=1) has a session
    }
    if (i > 3650) break; // safety bound
  }

  return {
    totalSessions: sessions.length,
    activeDays: days.size,
    currentStreakDays,
    firstSessionDay: sortedDays[0] ?? null,
    lastSessionDay: sortedDays[sortedDays.length - 1] ?? null,
  };
}

// ---------------------------------------------------------------------------
// Pain trend — last reported pre-exercise pain per day.
// ---------------------------------------------------------------------------

export function buildDailyPainTrend(
  entries: WithServerTime<PainDiaryEntry>[],
): DailyPainPoint[] {
  // Keep the latest reported painBefore per day, regardless of input order.
  const lastByDay = new Map<string, { day: string; painBefore: number; ms: number }>();
  for (const e of entries) {
    if (e.painBefore === null) continue;
    const ms = serverMs(e);
    const day = dayKeyOf(e);
    if (day === null) continue; // invalid timestamp — never corrupt the trend
    const existing = lastByDay.get(day);
    if (!existing || ms > existing.ms) {
      lastByDay.set(day, { day, painBefore: e.painBefore, ms });
    }
  }
  return [...lastByDay.values()]
    .map(({ day, painBefore }) => ({ day, painBefore }))
    .sort((a, b) => a.day.localeCompare(b.day));
}

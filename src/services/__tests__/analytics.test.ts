// Member 3 (Yonghee) — unit tests for the analytics functions.
// Synthetic data only; no Firebase. serverTimestamp is faked with plain
// epoch-ms values cast through a minimal stub of Firestore's Timestamp.
import { describe, it, expect } from 'vitest';
import {
  buildDailyAngleTrend,
  summariseAngleTrend,
  summariseConsistency,
  buildDailyPainTrend,
} from '../analytics';
import type { SessionSummaryRecord, PainDiaryEntry } from '../records';
import type { WithServerTime } from '../analytics';

// Minimal stand-in for firebase/firestore Timestamp in test data.
function ts(ms: number): { toMillis(): number } {
  return { toMillis: () => ms };
}

function session(
  overrides: Partial<SessionSummaryRecord> & { serverMs: number },
): WithServerTime<SessionSummaryRecord> {
  const { serverMs, ...rest } = overrides;
  return {
    sessionId: 's',
    shoulderSide: 'right',
    maxMeasuredAngleDeg: 90,
    baselineAngle: 70,
    prescribedTargetDeg: 120,
    pauseCount: 0,
    wasStoppedEarly: false,
    startedAt: serverMs,
    endedAt: serverMs + 60_000,
    durationSec: 60,
    validFrameRatio: 0.9,
    serverTimestamp: ts(serverMs),
    ...rest,
  } as WithServerTime<SessionSummaryRecord>;
}

function diary(
  overrides: Partial<PainDiaryEntry> & { serverMs: number },
): WithServerTime<PainDiaryEntry> {
  const { serverMs, ...rest } = overrides;
  return {
    painBefore: 5,
    painAfter: null,
    activities: {},
    stopConditionReported: false,
    serverTimestamp: ts(serverMs),
    ...rest,
  } as WithServerTime<PainDiaryEntry>;
}

// Fixed "today" anchor: 2026-12-02 local. Build day ms at a fixed local time
// (10:00) so day-of computations are unambiguous.
function dayMs(dayOffsetFromDec2: number, hour = 10): number {
  return Date.parse(`2026-12-${2 + dayOffsetFromDec2}T${`${hour}`.padStart(2, '0')}:00:00`);
}

describe('buildDailyAngleTrend', () => {
  it('returns [] for empty input', () => {
    expect(buildDailyAngleTrend([])).toEqual([]);
  });

  it('excludes sessions with null angles (tracking never succeeded)', () => {
    const trend = buildDailyAngleTrend([
      session({ serverMs: dayMs(0), maxMeasuredAngleDeg: null }),
      session({ serverMs: dayMs(1), maxMeasuredAngleDeg: 95 }),
    ]);
    expect(trend).toHaveLength(1);
    const first = trend[0];
    expect(first).toBeDefined();
    expect(first?.day).toBe('2026-12-03');
    expect(first?.maxMeasuredAngleDeg).toBe(95);
  });

  it('keeps the best (max) angle per day from multiple sessions', () => {
    const trend = buildDailyAngleTrend([
      session({ serverMs: dayMs(0, 9), maxMeasuredAngleDeg: 80 }),
      session({ serverMs: dayMs(0, 18), maxMeasuredAngleDeg: 92 }),
      session({ serverMs: dayMs(0, 12), maxMeasuredAngleDeg: 85 }),
    ]);
    expect(trend).toHaveLength(1);
    const best = trend[0];
    expect(best).toBeDefined();
    expect(best?.maxMeasuredAngleDeg).toBe(92);
    // target snapshot comes from the best session
    expect(best?.prescribedTargetDeg).toBe(120);
  });

  it('sorts multiple days chronologically regardless of input order', () => {
    const trend = buildDailyAngleTrend([
      session({ serverMs: dayMs(2), maxMeasuredAngleDeg: 100 }),
      session({ serverMs: dayMs(0), maxMeasuredAngleDeg: 82 }),
      session({ serverMs: dayMs(1), maxMeasuredAngleDeg: 90 }),
    ]);
    expect(trend.map((p) => p.day)).toEqual(['2026-12-02', '2026-12-03', '2026-12-04']);
    expect(trend.map((p) => p.maxMeasuredAngleDeg)).toEqual([82, 90, 100]);
  });

  it('keeps each day target snapshot tied to that day', () => {
    const trend = buildDailyAngleTrend([
      session({ serverMs: dayMs(0), maxMeasuredAngleDeg: 82, prescribedTargetDeg: 110 }),
      session({ serverMs: dayMs(1), maxMeasuredAngleDeg: 90, prescribedTargetDeg: 130 }),
    ]);
    const first = trend[0];
    const second = trend[1];
    expect(first).toBeDefined();
    expect(second).toBeDefined();
    expect(first?.prescribedTargetDeg).toBe(110);
    expect(second?.prescribedTargetDeg).toBe(130);
  });
});

describe('summariseAngleTrend', () => {
  it('returns nulls for an empty trend', () => {
    expect(summariseAngleTrend([])).toEqual({
      firstDay: null,
      latestDay: null,
      observedChangeDeg: null,
    });
  });

  it('reports no change for single-day data (no trend yet)', () => {
    const stats = summariseAngleTrend(
      buildDailyAngleTrend([session({ serverMs: dayMs(0), maxMeasuredAngleDeg: 85 })]),
    );
    expect(stats.firstDay).not.toBeNull();
    expect(stats.latestDay).not.toBeNull();
    expect(stats.observedChangeDeg).toBeNull();
  });

  it('computes observed change across multiple days', () => {
    const trend = buildDailyAngleTrend([
      session({ serverMs: dayMs(0), maxMeasuredAngleDeg: 80 }),
      session({ serverMs: dayMs(3), maxMeasuredAngleDeg: 95 }),
    ]);
    const stats = summariseAngleTrend(trend);
    expect(stats.observedChangeDeg).toBe(15);
  });
});

describe('summariseConsistency', () => {
  it('reports zeros/nulls for no sessions', () => {
    expect(summariseConsistency([])).toEqual({
      totalSessions: 0,
      activeDays: 0,
      currentStreakDays: 0,
      firstSessionDay: null,
      lastSessionDay: null,
    });
  });

  it('counts sessions and distinct active days independently', () => {
    const stats = summariseConsistency([
      session({ serverMs: dayMs(0, 9) }),
      session({ serverMs: dayMs(0, 19) }),
      session({ serverMs: dayMs(1) }),
    ]);
    expect(stats.totalSessions).toBe(3);
    expect(stats.activeDays).toBe(2);
  });

  it('streak includes today when a session happened today', () => {
    const todayMs = dayMs(0);
    const stats = summariseConsistency([
      session({ serverMs: todayMs }),
      session({ serverMs: dayMs(-1) }),
      session({ serverMs: dayMs(-2) }),
    ]);
    expect(stats.currentStreakDays).toBe(3);
  });

  it('streak survives when today has no session yet (yesterday anchored)', () => {
    const stats = summariseConsistency([
      session({ serverMs: dayMs(-1) }),
      session({ serverMs: dayMs(-2) }),
    ]);
    expect(stats.currentStreakDays).toBe(2);
  });

  it('streak breaks across a missed day', () => {
    const stats = summariseConsistency([
      session({ serverMs: dayMs(0) }),
      session({ serverMs: dayMs(-1) }),
      session({ serverMs: dayMs(-3) }), // day -2 missed
      session({ serverMs: dayMs(-4) }),
    ]);
    expect(stats.currentStreakDays).toBe(2);
  });

  it('streak is 0 when the last session was two days ago', () => {
    const stats = summariseConsistency([session({ serverMs: dayMs(-2) })]);
    expect(stats.currentStreakDays).toBe(0);
  });

  it('tracks first and last session days across unordered input', () => {
    const stats = summariseConsistency([
      session({ serverMs: dayMs(2) }),
      session({ serverMs: dayMs(-5) }),
      session({ serverMs: dayMs(0) }),
    ]);
    expect(stats.firstSessionDay).toBe('2026-11-27');
    expect(stats.lastSessionDay).toBe('2026-12-04');
  });
});

describe('buildDailyPainTrend', () => {
  it('returns [] for empty input', () => {
    expect(buildDailyPainTrend([])).toEqual([]);
  });

  it('excludes entries with null painBefore', () => {
    const trend = buildDailyPainTrend([
      diary({ serverMs: dayMs(0), painBefore: null, painAfter: 4 }),
    ]);
    expect(trend).toEqual([]);
  });

  it('keeps the LAST reported painBefore per day regardless of input order', () => {
    const trend = buildDailyPainTrend([
      diary({ serverMs: dayMs(0, 8), painBefore: 6 }), // earlier entry, listed first
      diary({ serverMs: dayMs(0, 20), painBefore: 4 }), // later entry
      diary({ serverMs: dayMs(1), painBefore: 3 }),
    ]);
    const day0 = trend.find((p) => p.day === '2026-12-02');
    expect(day0?.painBefore).toBe(4);
    expect(trend.map((p) => p.day)).toEqual(['2026-12-02', '2026-12-03']);
  });

  it('handles reverse-chronological (newest-first) Firestore order', () => {
    const trend = buildDailyPainTrend([
      diary({ serverMs: dayMs(1), painBefore: 3 }),
      diary({ serverMs: dayMs(0, 20), painBefore: 4 }),
      diary({ serverMs: dayMs(0, 8), painBefore: 6 }),
    ]);
    expect(trend.find((p) => p.day === '2026-12-02')?.painBefore).toBe(4);
  });
});

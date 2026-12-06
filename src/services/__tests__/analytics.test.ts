// Member 3 (Yonghee) — unit tests for the analytics functions.
// Synthetic data only; no Firebase. serverTimestamp is faked with plain
// epoch-ms values cast through a minimal stub of Firestore's Timestamp.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  buildDailyAngleTrend,
  summariseAngleTrend,
  summariseConsistency,
  buildDailyPainTrend,
} from '../analytics';
import type { SessionSummaryRecord, PainDiaryEntry } from '../records';
import type { WithServerTime } from '../analytics';

// Deterministic test clock: fixtures are anchored around 2026-12-02, so the
// streak tests freeze the system clock on that date regardless of when the
// suite runs. beforeEach/afterEach cleanup restores the real clock.
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(dayMs(0));
});

afterEach(() => {
  vi.useRealTimers();
});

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
// (10:00) via real date arithmetic so negative offsets and month boundaries
// stay valid (the previous string-template version produced invalid dates
// like "2026-12--3" for offsets < -2, poisoning every test with NaN keys).
function dayMs(dayOffsetFromDec2: number, hour = 10): number {
  const d = new Date(2026, 11, 2, hour, 0, 0, 0); // month is 0-indexed: 11 = December
  d.setDate(d.getDate() + dayOffsetFromDec2);
  const ms = d.getTime();
  if (Number.isNaN(ms)) {
    throw new Error(`dayMs produced an invalid date for offset ${dayOffsetFromDec2}`);
  }
  return ms;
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

describe('invalid timestamp handling (regression)', () => {
  // Regression for the "NaN-NaN-NaN" failure: a record with an invalid epoch
  // ms must be skipped, never pooled under a corrupt day key that would
  // poison sorting, streaks and chart points.
  const NaN_MS = Number.NaN;
  const corruptSession = (ms: number) => session({ serverMs: ms, sessionId: 'corrupt' });
  const corruptDiary = (ms: number) => diary({ serverMs: ms, painBefore: 7 });

  it('angle trend skips sessions with NaN timestamps', () => {
    const trend = buildDailyAngleTrend([
      corruptSession(NaN_MS),
      session({ serverMs: dayMs(0), maxMeasuredAngleDeg: 88 }),
    ]);
    expect(trend).toHaveLength(1);
    expect(trend[0]?.day).toBe('2026-12-02');
  });

  it('angle trend with ONLY corrupt sessions yields an empty trend (no NaN days)', () => {
    expect(buildDailyAngleTrend([corruptSession(NaN_MS)])).toEqual([]);
  });

  it('consistency ignores corrupt timestamps instead of adding NaN days', () => {
    const stats = summariseConsistency([
      corruptSession(NaN_MS),
      session({ serverMs: dayMs(0) }),
    ]);
    expect(stats.activeDays).toBe(1);
    expect(stats.totalSessions).toBe(2); // total counts records; days stay clean
    expect(stats.currentStreakDays).toBe(1);
  });

  it('consistency with only corrupt timestamps reports zero days', () => {
    const stats = summariseConsistency([corruptSession(NaN_MS)]);
    expect(stats.activeDays).toBe(0);
    expect(stats.firstSessionDay).toBeNull();
    expect(stats.lastSessionDay).toBeNull();
  });

  it('pain trend skips diary entries with NaN timestamps', () => {
    const trend = buildDailyPainTrend([
      corruptDiary(NaN_MS),
      diary({ serverMs: dayMs(0), painBefore: 3 }),
    ]);
    expect(trend).toHaveLength(1);
    expect(trend[0]?.painBefore).toBe(3);
  });

  it('pain trend with only corrupt entries yields an empty trend', () => {
    expect(buildDailyPainTrend([corruptDiary(NaN_MS)])).toEqual([]);
  });

  it('session with no serverTimestamp and no startedAt is skipped, never dated to today', () => {
    const entry: WithServerTime<SessionSummaryRecord> = {
      ...session({ serverMs: NaN_MS }),
      serverTimestamp: null,
      startedAt: Number.NaN,
    };
    // Must be empty even though "today" (frozen clock) is a valid date —
    // records without a valid timestamp are invalid, not current.
    expect(buildDailyAngleTrend([entry])).toEqual([]);
    expect(summariseConsistency([entry])).toMatchObject({
      activeDays: 0,
      firstSessionDay: null,
      lastSessionDay: null,
    });
  });

  it('diary entry with no serverTimestamp is skipped, never dated to today', () => {
    // PainDiaryEntry carries NO client timestamp field (verified against
    // records.ts) — a diary write without serverTimestamp has no time at all.
    const entry: WithServerTime<PainDiaryEntry> = {
      painBefore: 4,
      painAfter: null,
      activities: {},
      stopConditionReported: false,
      serverTimestamp: null,
    };
    expect(buildDailyPainTrend([entry])).toEqual([]);
  });

  it('legitimate startedAt fallback applies for sessions when serverTimestamp is null', () => {
    const entry: WithServerTime<SessionSummaryRecord> = {
      ...session({ serverMs: dayMs(0), maxMeasuredAngleDeg: 84 }),
      serverTimestamp: null,
      // startedAt is a real SessionSummaryRecord field, written by the
      // SessionAggregator at session start — a legitimate write-time fallback.
      startedAt: dayMs(0),
    };
    const trend = buildDailyAngleTrend([entry]);
    expect(trend).toHaveLength(1);
    expect(trend[0]?.maxMeasuredAngleDeg).toBe(84);
  });
});

describe('calendar month boundaries', () => {
  // dayMs(-5) crosses from December into November — the fixture helper must
  // produce real dates, and grouping must bucket them on the correct side.
  it('negative offsets crossing the month boundary produce valid November days', () => {
    const trend = buildDailyAngleTrend([
      session({ serverMs: dayMs(-5), maxMeasuredAngleDeg: 75 }), // 2026-11-27
      session({ serverMs: dayMs(0), maxMeasuredAngleDeg: 85 }), // 2026-12-02
    ]);
    expect(trend.map((p) => p.day)).toEqual(['2026-11-27', '2026-12-02']);
    expect(summariseAngleTrend(trend).observedChangeDeg).toBe(10);
  });

  it('streak spanning a month boundary counts continuously', () => {
    const stats = summariseConsistency([
      session({ serverMs: dayMs(0) }),
      session({ serverMs: dayMs(-1) }), // 2026-12-01
      session({ serverMs: dayMs(-2) }), // 2026-11-30
      session({ serverMs: dayMs(-3) }), // 2026-11-29
    ]);
    expect(stats.currentStreakDays).toBe(4);
    expect(stats.firstSessionDay).toBe('2026-11-29');
  });
});

describe('assessment-aware target mapping (legacy compat)', () => {
  function sessionWith(
    overrides: Partial<WithServerTime<SessionSummaryRecord>> & { serverMs: number },
  ): WithServerTime<SessionSummaryRecord> {
    const { serverMs, ...rest } = overrides;
    return {
      sessionId: 's',
      shoulderSide: 'right',
      maxMeasuredAngleDeg: 90,
      baselineAngle: 70,
      prescribedTargetDeg: 0,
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

  it('legacy 0-sentinel sessions yield a NULL target, never 0°', () => {
    const trend = buildDailyAngleTrend([
      sessionWith({ serverMs: dayMs(0), prescribedTargetDeg: 0 }),
    ]);
    expect(trend[0]?.prescribedTargetDeg).toBeNull();
  });

  it('legacy POSITIVE targets pass through as HISTORICAL reference values — never labelled as confirmed prescriptions', () => {
    // A positive legacy value is shown (it was human-entered at reference
    // time), but this is the reference record, distinct from a confirmed
    // assessment snapshot: sessions WITH assessedTargetDeg override it.
    const legacyOnly = buildDailyAngleTrend([
      sessionWith({ serverMs: dayMs(0), prescribedTargetDeg: 110 }),
    ]);
    expect(legacyOnly[0]?.prescribedTargetDeg).toBe(110);

    // An assessment snapshot (even null) TAKES PRECEDENCE over the legacy
    // value — an explicitly-null assessment is never substituted.
    const withNullAssessment = buildDailyAngleTrend([
      sessionWith({ serverMs: dayMs(0), prescribedTargetDeg: 110, assessedTargetDeg: null }),
    ]);
    expect(withNullAssessment[0]?.prescribedTargetDeg).toBeNull();
  });

  it('sessions of a DIFFERENT exercise are excluded by the filter', () => {
    const sessions = [
      sessionWith({ serverMs: dayMs(0), exerciseId: 'shoulder-movement' }),
      sessionWith({ serverMs: dayMs(1), exerciseId: 'pendulum-swing' }),
    ];
    const filtered = buildDailyAngleTrend(sessions, { exerciseId: 'shoulder-movement' });
    expect(filtered).toHaveLength(1);
    // Without a filter, both join (legacy mixing allowed only when no identity is asserted).
    expect(buildDailyAngleTrend(sessions)).toHaveLength(2);
  });
});

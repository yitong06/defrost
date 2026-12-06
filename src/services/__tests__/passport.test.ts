// Member 3 (Yonghee) — unit tests for the Recovery Passport summary builder.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { buildPassportSummary, PASSPORT_DISCLAIMER } from '../passport';
import type { SessionSummaryRecord, PainDiaryEntry } from '../records';
import type { WithServerTime } from '../analytics';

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

function dayMs(dayOffsetFromDec2: number, hour = 10): number {
  const d = new Date(2026, 11, 2, hour, 0, 0, 0);
  d.setDate(d.getDate() + dayOffsetFromDec2);
  return d.getTime();
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(dayMs(0));
});

afterEach(() => {
  vi.useRealTimers();
});

describe('buildPassportSummary', () => {
  it('returns null-safe defaults for a brand-new patient (no data)', () => {
    const summary = buildPassportSummary([], []);
    expect(summary.shoulderSide).toBe('not recorded');
    expect(summary.baselineAngleDeg).toBeNull();
    expect(summary.prescribedTargetDeg).toBeNull();
    expect(summary.latestMaxAngleDeg).toBeNull();
    expect(summary.observedChangeDeg).toBeNull();
    expect(summary.totalSessions).toBe(0);
    expect(summary.activeDays).toBe(0);
    expect(summary.currentStreakDays).toBe(0);
    expect(summary.firstSessionDay).toBeNull();
    expect(summary.lastSessionDay).toBeNull();
    expect(summary.latestPainBefore).toBeNull();
    expect(summary.lastStopConditionReported).toBe(false);
  });

  it('keeps baseline, target and latest measured angle as separate values', () => {
    const summary = buildPassportSummary(
      [
        session({ serverMs: dayMs(0), maxMeasuredAngleDeg: 95, baselineAngle: 70, prescribedTargetDeg: 120 }),
      ],
      [],
    );
    expect(summary.baselineAngleDeg).toBe(70);
    expect(summary.prescribedTargetDeg).toBe(120);
    expect(summary.latestMaxAngleDeg).toBe(95);
    // single day → no trend claim
    expect(summary.observedChangeDeg).toBeNull();
  });

  it('reports observed change across multiple days without claiming improvement', () => {
    const summary = buildPassportSummary(
      [
        session({ serverMs: dayMs(0), maxMeasuredAngleDeg: 80 }),
        session({ serverMs: dayMs(2), maxMeasuredAngleDeg: 92 }),
      ],
      [],
    );
    expect(summary.observedChangeDeg).toBe(12);
    expect(summary.latestMaxAngleDeg).toBe(92);
    expect(summary.firstSessionDay).toBe('2026-12-02');
    expect(summary.lastSessionDay).toBe('2026-12-04');
  });

  it('takes baseline and target from the most recent session snapshot', () => {
    const summary = buildPassportSummary(
      [
        session({ serverMs: dayMs(0), baselineAngle: 70, prescribedTargetDeg: 110 }),
        session({ serverMs: dayMs(1), baselineAngle: 75, prescribedTargetDeg: 130 }),
      ],
      [],
    );
    // newest-first input: sessions[0] is the newest document
    expect(summary.baselineAngleDeg).toBe(70);
    expect(summary.prescribedTargetDeg).toBe(110);
  });

  it('uses the most recent diary entry with a pain score for pain and stop condition', () => {
    const summary = buildPassportSummary(
      [session({ serverMs: dayMs(0) })],
      [
        diary({ serverMs: dayMs(1), painBefore: 3, stopConditionReported: true }), // newest
        diary({ serverMs: dayMs(0), painBefore: 6, stopConditionReported: false }),
      ],
    );
    expect(summary.latestPainBefore).toBe(3);
    expect(summary.lastStopConditionReported).toBe(true);
  });

  it('skips diary entries without a pain score when finding the latest', () => {
    const summary = buildPassportSummary(
      [session({ serverMs: dayMs(0) })],
      [
        diary({ serverMs: dayMs(1), painBefore: null, painAfter: 2, stopConditionReported: false }),
        diary({ serverMs: dayMs(0), painBefore: 6, stopConditionReported: true }),
      ],
    );
    expect(summary.latestPainBefore).toBe(6);
    expect(summary.lastStopConditionReported).toBe(true);
  });

  it('reports no stop condition when the diary is empty', () => {
    const summary = buildPassportSummary([session({ serverMs: dayMs(0) })], []);
    expect(summary.latestPainBefore).toBeNull();
    expect(summary.lastStopConditionReported).toBe(false);
  });

  it('carries consistency stats from the analytics layer', () => {
    const summary = buildPassportSummary(
      [
        session({ serverMs: dayMs(0, 9) }),
        session({ serverMs: dayMs(0, 19) }),
        session({ serverMs: dayMs(-1) }),
      ],
      [],
    );
    expect(summary.totalSessions).toBe(3);
    expect(summary.activeDays).toBe(2);
    expect(summary.currentStreakDays).toBe(2);
  });

  it('includes the generation date and disclaimer text', () => {
    const summary = buildPassportSummary([], []);
    expect(summary.generatedAt).toBe('2026-12-02');
    expect(PASSPORT_DISCLAIMER).toContain('estimates only');
    expect(PASSPORT_DISCLAIMER).toContain('physiotherapist');
  });
});

describe('angle value source labelling', () => {
  it('assessment snapshots are labelled as confirmed assessments', () => {
    const sessions = [
      session({ serverMs: dayMs(0), assessedBaselineDeg: 70, assessedTargetDeg: 110 }),
    ];
    const summary = buildPassportSummary(sessions, []);
    expect(summary.angleValueSource).toBe('assessment');
    expect(summary.baselineAngleDeg).toBe(70);
    expect(summary.prescribedTargetDeg).toBe(110);
  });

  it('legacy positive values are labelled as HISTORICAL reference values, never confirmed prescriptions', () => {
    const sessions = [
      session({ serverMs: dayMs(0), baselineAngle: 65, prescribedTargetDeg: 100 }),
    ];
    const summary = buildPassportSummary(sessions, []);
    expect(summary.angleValueSource).toBe('legacy-reference');
    expect(summary.prescribedTargetDeg).toBe(100); // shown as historical
    expect(summary.baselineAngleDeg).toBe(65);
  });

  it('unavailable values carry no source', () => {
    const sessions = [
      session({ serverMs: dayMs(0), baselineAngle: 0, prescribedTargetDeg: 0 }),
    ];
    const summary = buildPassportSummary(sessions, []);
    expect(summary.angleValueSource).toBeNull();
    expect(summary.baselineAngleDeg).toBeNull();
    expect(summary.prescribedTargetDeg).toBeNull();
  });
});

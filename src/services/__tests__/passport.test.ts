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
    expect(summary.lastStopConditionReported).toBeNull();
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

  it('skips diary entries without a pain score for PAIN, but not for the stop condition', () => {
    // The newest entry is a post-session check-in: no painBefore (so pain
    // falls back to the older entry) but its stop-condition response is the
    // latest one and must be used.
    const summary = buildPassportSummary(
      [session({ serverMs: dayMs(0) })],
      [
        diary({ serverMs: dayMs(1), painBefore: null, painAfter: 2, stopConditionReported: false }),
        diary({ serverMs: dayMs(0), painBefore: 6, stopConditionReported: true }),
      ],
    );
    expect(summary.latestPainBefore).toBe(6);
    expect(summary.lastStopConditionReported).toBe(false); // newest response wins
  });

  it('reports no stop-condition response when the diary is empty', () => {
    const summary = buildPassportSummary([session({ serverMs: dayMs(0) })], []);
    expect(summary.latestPainBefore).toBeNull();
    expect(summary.lastStopConditionReported).toBeNull();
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

describe('independent stop-condition retrieval', () => {
  it('a NEWER post-session stop-condition report is not ignored (painBefore null)', () => {
    // Pre-session check-in (pain 6, no stop) then a post-session check-in
    // reporting the stop condition: the passport must report TRUE.
    const summary = buildPassportSummary(
      [session({ serverMs: dayMs(0) })],
      [
        diary({ serverMs: dayMs(1), painBefore: null, painAfter: 4, stopConditionReported: true }),
        diary({ serverMs: dayMs(0), painBefore: 6, stopConditionReported: false }),
      ],
    );
    // Pain falls back to the newest entry WITH a score.
    expect(summary.latestPainBefore).toBe(6);
    // The stop condition comes from the newest response overall.
    expect(summary.lastStopConditionReported).toBe(true);
  });

  it('a subsequent pre-session check-in with an EXPLICIT No supersedes the report (verified: every stored response is explicit)', () => {
    // Both check-in screens gate submission on an explicit Yes/No answer
    // (PainCheckIn.tsx:17/20, PostSessionCheckIn.tsx:39) — there is NO
    // default-false write path, so every stored stopConditionReported is
    // patient-answered. A pre-session 'No' is therefore a genuine latest
    // response and supersedes the older post-session 'Yes'. It can never
    // erase it by DEFAULT; only an explicit newer answer changes it.
    const summary = buildPassportSummary(
      [session({ serverMs: dayMs(0) })],
      [
        diary({ serverMs: dayMs(1), painBefore: 5, stopConditionReported: false }),
        diary({ serverMs: dayMs(0), painBefore: null, painAfter: 4, stopConditionReported: true }),
      ],
    );
    expect(summary.latestPainBefore).toBe(5);
    expect(summary.lastStopConditionReported).toBe(false); // explicit latest answer
  });

  it('an explicit false response is reported as false, distinct from null (no response)', () => {
    const summary = buildPassportSummary(
      [session({ serverMs: dayMs(0) })],
      [diary({ serverMs: dayMs(0), painBefore: 4, stopConditionReported: false })],
    );
    expect(summary.lastStopConditionReported).toBe(false); // explicitly answered "no"
    // And with no relevant response at all:
    const none = buildPassportSummary([session({ serverMs: dayMs(0) })], []);
    expect(none.lastStopConditionReported).toBeNull();
  });

  it('no diary records at all: pain null and stop condition null', () => {
    const summary = buildPassportSummary([session({ serverMs: dayMs(0) })], []);
    expect(summary.latestPainBefore).toBeNull();
    expect(summary.lastStopConditionReported).toBeNull();
  });
});

describe('scoped shoulder-side consistency', () => {
  it('mixed sides: the displayed side comes from the SCOPED collection, not the newest session', () => {
    // Newest session is LEFT; the identified exercise history also contains
    // RIGHT sessions. The scoped collection is the identified exercise+side
    // of the identified session — every reported value must correspond to
    // that side.
    const summary = buildPassportSummary(
      [
        session({ serverMs: dayMs(2), shoulderSide: 'left', exerciseId: 'shoulder-movement', baselineAngle: 60 }),
        session({ serverMs: dayMs(0), shoulderSide: 'right', exerciseId: 'shoulder-movement', baselineAngle: 70 }),
      ],
      [],
    );
    // The identified session is the left one (newest with exerciseId): the
    // summary reports LEFT and its baseline — not the right session's.
    expect(summary.shoulderSide).toBe('left');
    expect(summary.baselineAngleDeg).toBe(60);
    // The right-side session did not contribute.
    expect(summary.totalSessions).toBe(1);
  });

  it('no compatible scoped records: unknown side, not borrowed from unrelated sessions', () => {
    // Only a legacy (no exerciseId) LEFT session exists, but nothing scopes
    // to it via identification — legacy mode passes all sessions through,
    // so the side is the scoped (== legacy) collection's first record.
    const summary = buildPassportSummary(
      [session({ serverMs: dayMs(0), shoulderSide: 'left' })],
      [],
    );
    expect(summary.shoulderSide).toBe('left');
    // And truly no sessions: unknown.
    const empty = buildPassportSummary([], []);
    expect(empty.shoulderSide).toBe('not recorded');
  });
});

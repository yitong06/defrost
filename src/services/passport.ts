// Member 3 (Yonghee) — Recovery Passport summary builder.
// Pure function over the Firestore history: produces the concise, patient-safe
// summary the patient shows their physiotherapist at the next appointment.
//
// Safety principles (proposal §6):
// - Displays observed movement trends only — no recovery percentages, no
//   treatment-effectiveness claims.
// - Baseline, prescribed target and measured angles stay separate values.
// - No personal identifiers; the physiotherapist knows who the patient is.
import type { SessionSummaryRecord, PainDiaryEntry } from './records';
import type { WithServerTime } from './analytics';
import {
  buildDailyAngleTrend,
  summariseAngleTrend,
  summariseConsistency,
} from './analytics';

export interface PassportSummary {
  generatedAt: string; // ISO date of generation (device-local)
  shoulderSide: string;
  exerciseId: string | null; // exercise identity of the summarised history
  baselineAngleDeg: number | null; // initial recorded ability
  prescribedTargetDeg: number | null; // human-entered, professional instruction
  /**
   * Where the reported baseline/target came from: 'assessment' (confirmed,
   * independent) or 'legacy-reference' (a HISTORICAL reference-record value —
   * never to be labelled or presented as a confirmed physiotherapist-
   * prescribed target). null alongside null values.
   */
  angleValueSource: 'assessment' | 'legacy-reference' | null;
  latestMaxAngleDeg: number | null; // best reach on the most recent active day
  observedChangeDeg: number | null; // latest active day vs first active day
  totalSessions: number;
  activeDays: number;
  currentStreakDays: number;
  firstSessionDay: string | null;
  lastSessionDay: string | null;
  latestPainBefore: number | null; // last reported pre-exercise pain
  /**
   * The LATEST reported stop condition, retrieved INDEPENDENTLY of the pain
   * score: post-session check-ins (painBefore null) still carry a response,
   * and a routine pre-session check-in must not erase a previously reported
   * post-session stop condition. null = no relevant response recorded yet
   * (distinct from false = explicitly answered "no").
   */
  lastStopConditionReported: boolean | null;
}

export function buildPassportSummary(
  sessions: WithServerTime<SessionSummaryRecord>[],
  diary: WithServerTime<PainDiaryEntry>[],
): PassportSummary {
  // Exercise AND shoulder-side isolation: unknown historical identities
  // stay separate (legacy sessions have no exerciseId; new sessions carry
  // one). When the newest session identifies its exercise, ONLY that
  // exercise's history is summarised, further scoped to the identified
  // session's shoulder side — incompatible measurements (e.g. pendulum
  // swing alongside shoulder abduction, or left alongside right) are never
  // combined. Otherwise legacy values pass through unchanged.
  const identified = sessions.find((s) => s.exerciseId !== undefined);
  const scoped = identified?.exerciseId !== undefined
    ? sessions.filter(
        (s) =>
          s.exerciseId === identified.exerciseId &&
          s.shoulderSide === identified.shoulderSide,
      )
    : sessions;
  const trend = buildDailyAngleTrend(scoped, identified?.exerciseId !== undefined
    ? { exerciseId: identified.exerciseId, shoulderSide: identified.shoulderSide }
    : undefined);
  const angleStats = summariseAngleTrend(trend);
  const consistency = summariseConsistency(scoped);

  // Diary entries arrive newest-first (serverTimestamp desc). The two facts
  // are retrieved INDEPENDENTLY: the pain score from the newest entry that
  // HAS one; the stop condition from the newest entry that carries a
  // stop-condition response at all (pre- AND post-session entries alike) —
  // a newer post-session report (painBefore null) must not be ignored, and
  // a routine pre-session check-in must not erase a previous post-session
  // stop condition.
  const latestWithPain = diary.find((e) => e.painBefore !== null) ?? null;
  const latestStopCondition = diary.find((e) => e.stopConditionReported !== undefined) ?? null;

  // Effective baseline: the independent assessment snapshot when present;
  // the legacy reference value only as a *reference record*, never
  // re-labelled as a confirmed assessment. The 0 sentinel maps to null
  // (unavailable), not "0 degrees".
  const effectiveBaseline = (s: WithServerTime<SessionSummaryRecord> | undefined): number | null => {
    if (!s) return null;
    if (s.assessedBaselineDeg !== undefined) return s.assessedBaselineDeg;
    return s.baselineAngle > 0 ? s.baselineAngle : null;
  };
  const effectiveTarget = (s: WithServerTime<SessionSummaryRecord> | undefined): number | null => {
    if (!s) return null;
    if (s.assessedTargetDeg !== undefined) return s.assessedTargetDeg;
    return s.prescribedTargetDeg > 0 ? s.prescribedTargetDeg : null;
  };

  return {
    generatedAt: new Date().toISOString().slice(0, 10),
    // From the SAME scoped collection as the baseline/target/measurements —
    // never borrowed from an unrelated session; unknown when no compatible
    // records exist.
    shoulderSide: scoped[0]?.shoulderSide ?? 'not recorded',
    exerciseId: identified?.exerciseId ?? null,
    baselineAngleDeg: effectiveBaseline(scoped[0]),
    prescribedTargetDeg: effectiveTarget(scoped[0]),
    angleValueSource:
      scoped[0]?.assessedBaselineDeg !== undefined ||
      scoped[0]?.assessedTargetDeg !== undefined
        ? 'assessment'
        : scoped[0] !== undefined &&
            (scoped[0].baselineAngle > 0 || scoped[0].prescribedTargetDeg > 0)
          ? 'legacy-reference'
          : null,
    latestMaxAngleDeg: angleStats.latestDay?.maxMeasuredAngleDeg ?? null,
    observedChangeDeg: angleStats.observedChangeDeg,
    totalSessions: consistency.totalSessions,
    activeDays: consistency.activeDays,
    currentStreakDays: consistency.currentStreakDays,
    firstSessionDay: consistency.firstSessionDay,
    lastSessionDay: consistency.lastSessionDay,
    latestPainBefore: latestWithPain?.painBefore ?? null,
    // null = no stop-condition response recorded; false = explicitly "no".
    lastStopConditionReported: latestStopCondition?.stopConditionReported ?? null,
  };
}

export const PASSPORT_DISCLAIMER =
  'Movement measurements are estimates only. This summary shows observed ' +
  'trends, not clinical outcomes. Exercise prescriptions, targets and ' +
  'treatment decisions remain with the physiotherapist.';

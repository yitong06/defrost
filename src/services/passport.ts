// Member 3 (Yonghee) — Recovery Passport summary builder.
// Pure function over the Firestore history: produces the concise, patient-safe
// summary the patient shows their physiotherapist at the next appointment.
//
// Safety principles (proposal §6):
// - Displays observed movement trends only — no recovery percentages, no
//   treatment-effectiveness claims.
// - Baseline, prescribed target and measured angles stay separate values.
// - No personal identifiers; the physiotherapist knows who the patient is.
import type { Timestamp } from 'firebase/firestore';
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
  baselineAngleDeg: number | null; // initial recorded ability
  prescribedTargetDeg: number | null; // human-entered, professional instruction
  latestMaxAngleDeg: number | null; // best reach on the most recent active day
  observedChangeDeg: number | null; // latest active day vs first active day
  totalSessions: number;
  activeDays: number;
  currentStreakDays: number;
  firstSessionDay: string | null;
  lastSessionDay: string | null;
  latestPainBefore: number | null; // last reported pre-exercise pain
  lastStopConditionReported: boolean; // from the most recent diary entry
}

export function buildPassportSummary(
  sessions: WithServerTime<SessionSummaryRecord>[],
  diary: WithServerTime<PainDiaryEntry>[],
): PassportSummary {
  const trend = buildDailyAngleTrend(sessions);
  const angleStats = summariseAngleTrend(trend);
  const consistency = summariseConsistency(sessions);

  // Diary entries arrive newest-first (serverTimestamp desc).
  const latestDiary = diary.find((e) => e.painBefore !== null) ?? null;

  return {
    generatedAt: new Date().toISOString().slice(0, 10),
    shoulderSide: sessions[0]?.shoulderSide ?? 'not recorded',
    baselineAngleDeg: sessions[0]?.baselineAngle ?? null,
    prescribedTargetDeg: sessions[0]?.prescribedTargetDeg ?? null,
    latestMaxAngleDeg: angleStats.latestDay?.maxMeasuredAngleDeg ?? null,
    observedChangeDeg: angleStats.observedChangeDeg,
    totalSessions: consistency.totalSessions,
    activeDays: consistency.activeDays,
    currentStreakDays: consistency.currentStreakDays,
    firstSessionDay: consistency.firstSessionDay,
    lastSessionDay: consistency.lastSessionDay,
    latestPainBefore: latestDiary?.painBefore ?? null,
    lastStopConditionReported: latestDiary?.stopConditionReported ?? false,
  };
}

export const PASSPORT_DISCLAIMER =
  'Movement measurements are estimates only. This summary shows observed ' +
  'trends, not clinical outcomes. Exercise prescriptions, targets and ' +
  'treatment decisions remain with the physiotherapist.';

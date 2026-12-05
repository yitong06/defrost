export interface PainEntry {
  timestamp: number;
  /** Pre-exercise self-report; null on a post-session check-in. */
  painBefore: number | null;
  /** Post-exercise self-report; absent/null on a pre-session check-in. */
  painAfter?: number | null;
  stopConditionReported: boolean;
}

/**
 * One completed exercise session, as the UI consumes it — maps to the
 * backend's SessionSummaryRecord (docs/backend-integration.md). Timestamps
 * are epoch ms (server write time preferred, startedAt fallback).
 */
export interface SessionSummaryEntry {
  sessionId: string;
  timestamp: number;
  shoulderSide: 'left' | 'right';
  /** Best valid reach this session; null if tracking never succeeded. */
  maxMeasuredAngleDeg: number | null;
  baselineAngle: number;
  prescribedTargetDeg: number;
  pauseCount: number;
  wasStoppedEarly: boolean;
  startedAt: number;
  endedAt: number;
  durationSec: number;
  validFrameRatio: number | null;
}

import type { ReferencePoseRecord } from '../movement/types';

export interface DataApi {
  savePainEntry(entry: PainEntry): Promise<void>;
  listPainEntries(): Promise<PainEntry[]>;
  /** Store the single active reference pose (replaces any previous one). */
  saveReferencePose(reference: ReferencePoseRecord): Promise<void>;
  /** The patient's current active reference pose, or null when none saved. */
  getActiveReference(): Promise<ReferencePoseRecord | null>;
  /** Remove the active reference pose (owner privacy). */
  deleteReferencePose(): Promise<void>;
  /** Persist one completed session's summary (empty sessions are skipped
   * by the caller). Timestamps are epoch ms. */
  saveSessionSummary(summary: SessionSummaryEntry): Promise<void>;
  /** Newest-first completed session summaries. */
  listSessionSummaries(): Promise<SessionSummaryEntry[]>;
}

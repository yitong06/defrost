export interface PainEntry {
  timestamp: number;
  /** Pre-exercise self-report; null on a post-session check-in. */
  painBefore: number | null;
  /** Post-exercise self-report; absent/null on a pre-session check-in. */
  painAfter?: number | null;
  stopConditionReported: boolean;
  /**
   * Daily-life activity check-ins (post-session): which activities were
   * manageable. Optional so pre-session check-ins stay unchanged.
   */
  activities?: Record<string, boolean>;
  /**
   * Stable record id for one LOGICAL check-in: supplied by the screen on a
   * manual retry so the same entryId (and clientTimestamp, and identical
   * payload) is retained — a retried check-in lands on the same document
   * instead of duplicating. Omitted on first attempts.
   */
  entryId?: string;
}

/**
 * One completed exercise session, as the UI consumes it — maps to the
 * backend's SessionSummaryRecord (docs/backend-integration.md). Timestamps
 * are epoch ms (server write time preferred, startedAt fallback).
 */
export interface SessionSummaryEntry {
  sessionId: string;
  /**
   * EVENT time (session start / check-in capture) with the confirmed
   * server timestamp as legacy fallback. `timestampUnknown` is true when
   * neither exists (legacy edge) — sort last, render "time unknown",
   * never "just now".
   */
  timestamp: number;
  timestampUnknown?: boolean;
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
  /**
   * Exercise identity (new sessions): prevents mixing incompatible
   * measurements across exercises. Absent on legacy records — treat as
   * unknown, never as a specific exercise.
   */
  exerciseId?: string;
  /**
   * Baseline snapshot from the INDEPENDENT assessment at session time.
   * null = not established (distinguished from the legacy zero sentinel in
   * baselineAngle, which stays for movement-engine compatibility).
   */
  assessedBaselineDeg?: number | null;
  /** Target snapshot from the independent assessment; null = none advised. */
  assessedTargetDeg?: number | null;
}

import type { ReferencePoseRecord } from '../movement/types';
import type { SaveOutcome } from '../services/writeQueue';

export interface DataApi {
  savePainEntry(entry: PainEntry): Promise<SaveOutcome>;
  listPainEntries(): Promise<PainEntry[]>;
  /** Store the single active reference pose (replaces any previous one). */
  saveReferencePose(reference: ReferencePoseRecord): Promise<void>;
  /** The patient's current active reference pose, or null when none saved. */
  getActiveReference(): Promise<ReferencePoseRecord | null>;
  /** Remove the active reference pose (owner privacy). */
  deleteReferencePose(): Promise<void>;
  /** Persist one completed session's summary (empty sessions are skipped
   * by the caller). Timestamps are epoch ms. */
  saveSessionSummary(summary: SessionSummaryEntry): Promise<SaveOutcome>;
  /** Newest-first completed session summaries. */
  listSessionSummaries(): Promise<SessionSummaryEntry[]>;
  /** The patient's assessment for one exercise+side, or null when none. */
  getAssessment(exerciseId: string, shoulderSide: 'left' | 'right'): Promise<import('../services/assessment').PatientAssessment | null>;
  /**
   * Establish the baseline ONCE from a confirmed, valid measurement
   * (idempotent; concurrent initialisation is transaction-safe).
   */
  establishBaseline(
    exerciseId: string,
    shoulderSide: 'left' | 'right',
    measuredAngleDeg: number,
  ): Promise<import('../services/assessment').PatientAssessment>;
  /** Set or clear (null) the human-entered prescribed target. */
  setPrescribedTarget(
    exerciseId: string,
    shoulderSide: 'left' | 'right',
    targetDeg: number | null,
  ): Promise<import('../services/assessment').PatientAssessment>;
  /** Delete one assessment (owner privacy). */
  deleteAssessment(exerciseId: string, shoulderSide: 'left' | 'right'): Promise<void>;
  /**
   * Atomically save the static reference and (optionally) the animated
   * sequence; static-only (sequence: null) removes the obsolete sequence
   * in the same batch. Validation failure preserves both previous
   * documents — never a silent downgrade.
   */
  saveReferenceBundle(bundle: import('../services/referencePersistence').ReferenceBundle): Promise<void>;
  /** Atomically delete BOTH reference documents (assessments untouched). */
  deleteReferenceBundle(): Promise<void>;
  /**
   * Subscribe to the FINAL outcomes of save operations (including ones
   * whose save call already returned 'pending' — transient failures and
   * unresolved offline SDK writes). Identity-safe: notifications are only
   * delivered while the subscribing session's identity is current.
   * Returns an unsubscribe function.
   */
  subscribeToSaveOutcomes(listener: (outcome: import('../services/writeQueue').SaveOutcome) => void): () => void;
}

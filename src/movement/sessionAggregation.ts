/**
 * Session-level aggregation (Member 1).
 *
 * Produces the session summary Member 3's backend contract expects
 * (SessionSummaryRecord in docs/backend-integration.md): instead of
 * persisting every camera frame, ONE summary document is written when the
 * session ends. This module aggregates the movement observations locally,
 * inside the movement engine's domain.
 *
 * Safety properties:
 * - Only valid measurements (non-null angles) contribute to maxMeasuredAngleDeg.
 * - A session with no valid measurements reports null — values are never
 *   invented.
 * - Paused/stopped periods emit no observations at all, so they cannot
 *   contaminate the summary.
 * - The prescribed target is snapshotted at session start and never
 *   modified by performance data.
 */

import { MovementObservation } from './types';

/**
 * Aggregated per-session summary (maps 1:1 to the backend contract).
 *
 * CLOCK CONTRACT (dual-domain, explicitly separated):
 * - `startedAtMonotonicMs` / `endedAtMonotonicMs` / `durationSec` come from
 *   the OBSERVATION timestamps (performance.now-derived page-relative
 *   monotonic clock) — correct for durations, NEVER for wall-clock history.
 * - `startedAtEpochMs` / `endedAtEpochMs` are EPOCH wall-clock times
 *   (Date.now-derived) captured at the session's true start and end —
 *   correct for patient history, calendar dates and ordering, NEVER for
 *   durations.
 * Durations are always computed within the monotonic domain; history is
 * always persisted from the epoch domain. Values are never mixed or
 * converted between domains.
 */
export interface SessionSummary {
  sessionId: string;
  shoulderSide: 'left' | 'right';
  /** Best valid reach this session; null if tracking never succeeded. */
  maxMeasuredAngleDeg: number | null;
  /** Prescribed target snapshot taken at session start. */
  prescribedTargetDeg: number;
  /** How many times the session transitioned running→paused. */
  pauseCount: number;
  /** Stop pressed before the planned end (caller decides semantics). */
  wasStoppedEarly: boolean;
  /**
   * Epoch (wall-clock) session start, ms — for patient history and ordering.
   * Null when no epoch start was captured (legacy callers).
   */
  startedAtEpochMs: number | null;
  /** Epoch (wall-clock) session end, ms — null when not yet ended/legacy. */
  endedAtEpochMs: number | null;
  /**
   * Monotonic (page-relative) session start, ms — same clock domain as the
   * observation timestamps; used for duration maths only.
   */
  startedAtMonotonicMs: number;
  /** Monotonic (page-relative) session end, ms. */
  endedAtMonotonicMs: number;
  /**
   * Total seconds from start to end, INCLUDING paused time. Computed in the
   * monotonic domain; immune to system clock changes.
   */
  durationSec: number;
  /** Frames with valid tracking / total processed frames (quality signal). */
  validFrameRatio: number | null;
}

/**
 * Aggregates movement observations into a session summary.
 *
 * Usage: `record(observation)` for every observation the engine emits
 * (the engine already suppresses observations while paused/stopped),
 * then `summarise()` when the session ends. Reset between sessions by
 * constructing a new aggregator or calling `reset()`.
 */
export class SessionAggregator {
  private sessionId: string | null = null;
  private shoulderSide: 'left' | 'right' | null = null;
  private maxAngle: number | null = null;
  private prescribedTargetDeg = 0;
  private pauseCount = 0;
  private startedAt: number | null = null;
  private endedAt: number | null = null;
  /** Epoch wall-clock start, captured at the first observation. */
  private startedAtEpoch: number | null = null;
  private processedFrames = 0;
  private validFrames = 0;

  /**
   * Record one observation. The pause count is read from the observation
   * itself (the engine's state machine counts running→paused transitions
   * and stamps the cumulative count on every running observation —
   * observations are suppressed while paused, so the count can only
   * travel this way). The latest observed value wins, so a session that
   * ends while paused still reports its final count correctly.
   */
  record(observation: MovementObservation): void {
    // Start-of-session snapshot: the MONOTONIC observation timestamp for
    // duration maths, and the EPOCH wall clock (Date.now) for persisted
    // history — captured once, from independent domains.
    if (this.startedAt === null) {
      this.startedAt = observation.timestamp;
      this.startedAtEpoch = Date.now();
      this.sessionId = observation.sessionId;
      this.prescribedTargetDeg = observation.targetAtSession;
    }
    // Only the FIRST observation carries a reliably-known side in this
    // design; the aggregator reads it once.
    if (this.shoulderSide === null) {
      this.shoulderSide = 'left'; // replaced below from options via bind()
    }

    // Engine-reported cumulative pause count (authoritative).
    if (observation.pauseCount !== undefined) {
      this.pauseCount = observation.pauseCount;
    }
    this.processedFrames++;
    if (observation.angle !== null && observation.angle.valueDeg !== null) {
      this.validFrames++;
      if (this.maxAngle === null || observation.angle.valueDeg > this.maxAngle) {
        this.maxAngle = observation.angle.valueDeg;
      }
    }
    this.endedAt = observation.timestamp;
  }

  /**
   * Mark the session as stopped early (pain/stop condition). Call when
   * the user presses stop before the planned session end.
   */
  markStoppedEarly(): void {
    this.stoppedEarly = true;
  }

  private stoppedEarly = false;

  /**
   * Produce the summary. Returns null when no observations were recorded
   * (never started / never had a running frame) — the caller should not
   * persist an empty session.
   */
  /**
   * Build the summary.
   *
   * @param endTimestamp OPTIONAL monotonic end (same clock as the
   *   observations) — used when the caller has a fresher monotonic reading.
   *   NEVER pass Date.now() here: epoch values must go through the epoch
   *   domain, not this parameter.
   * @param endEpochMs OPTIONAL epoch end override (wall clock).
   */
  summarise(endTimestamp?: number, endEpochMs?: number): SessionSummary | null {
    if (this.startedAt === null || this.sessionId === null) return null;
    const ended = endTimestamp ?? this.endedAt ?? this.startedAt;
    const endedEpoch = endEpochMs ?? Date.now();
    return {
      sessionId: this.sessionId,
      shoulderSide: this.shoulderSide ?? 'left',
      maxMeasuredAngleDeg: this.maxAngle,
      prescribedTargetDeg: this.prescribedTargetDeg,
      pauseCount: this.pauseCount,
      wasStoppedEarly: this.stoppedEarly,
      startedAtEpochMs: this.startedAtEpoch,
      endedAtEpochMs: endedEpoch,
      startedAtMonotonicMs: this.startedAt,
      endedAtMonotonicMs: ended,
      // Duration is computed ENTIRELY in the monotonic domain: immune to
      // system clock changes and never mixed with epoch values.
      durationSec: Math.max(0, Math.round((ended - this.startedAt) / 1000)),
      validFrameRatio:
        this.processedFrames > 0 ? this.validFrames / this.processedFrames : null,
    };
  }

  /** Reset all state for a fresh session. */
  reset(): void {
    this.sessionId = null;
    this.shoulderSide = null;
    this.maxAngle = null;
    this.prescribedTargetDeg = 0;
    this.pauseCount = 0;
    this.startedAt = null;
    this.startedAtEpoch = null;
    this.endedAt = null;
    this.processedFrames = 0;
    this.validFrames = 0;
    this.stoppedEarly = false;
  }

  /** Attach the shoulder side explicitly (from engine options). */
  bindShoulderSide(side: 'left' | 'right'): void {
    this.shoulderSide = side;
  }
}

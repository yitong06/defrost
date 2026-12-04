/**
 * Animated movement reference recording (Member 1 — Follow Yourself 2.0).
 *
 * Records a short movement sequence (one abduction cycle) as
 * timestamped landmark snapshots for the animated ghost. The recorded
 * data is the patient's own observed movement — the playback engine
 * reproduces it; nothing is AI-generated or predicted.
 *
 * Safety properties:
 * - Frames are DEEP-COPIED snapshots: later camera observations cannot
 *   mutate a recorded sequence.
 * - Unreliable landmarks (below the visibility threshold) are never
 *   recorded as frames — gaps are preserved as gaps, never
 *   reconstructed. The quality report discloses them.
 * - Failed, cancelled or low-quality recordings produce NO sequence;
 *   the caller's previous reference is untouched.
 * - Approval is never inherited: a new sequence starts unapproved.
 * - No footage/photos/audio — landmark numbers only.
 */

import { checkLandmarkVisibility } from './landmarkVisibility';
import { computeShoulderAngle, extractLandmarkTriple } from './shoulderAngle';
import {
  DEFAULT_TRACKING_CONFIG,
  Landmark,
  MovementReferenceSequence,
  MovementSequenceFrame,
  ReportedApproval,
  ShoulderSide,
  TrackingConfig,
} from './types';

export type RecordingStatus =
  | 'idle'
  | 'recording'
  | 'completed'
  | 'cancelled'
  | 'failed';

export interface SequenceRecorderConfig {
  /**
   * Maximum recording duration (ms). Recording auto-completes (stopped,
   * not failed) at the limit. Default 15000.
   *
   * ENGINEERING PARAMETER.
   */
  maxDurationMs: number;
  /**
   * Minimum elapsed time between accepted frames (ms) — the sampling
   * rate limiter. Frames arriving faster are skipped (the playback
   * interpolates between samples anyway). Default 50 (≈20 Hz).
   *
   * ENGINEERING PARAMETER — 20 Hz keeps the sequence small while
   * reproducing smooth slow rehabilitation movement.
   */
  minFrameIntervalMs: number;
  /**
   * Maximum accepted frames (size guard). Default 300 (20 Hz × 15 s).
   */
  maxFrames: number;
  /**
   * Minimum valid frames for a USABLE recording. Default 20.
   * ENGINEERING PARAMETER.
   */
  minValidFrames: number;
  /**
   * Minimum valid-frame ratio across all processed observations.
   * Default 0.6 (recording tolerates brief tracking hiccups).
   * ENGINEERING PARAMETER.
   */
  minValidRatio: number;
  /**
   * Maximum gap (ms) between consecutive recorded frames that still
   * counts as temporally continuous. Longer gaps are preserved as
   * breaks (the playback never interpolates across them) and reported
   * in the quality summary. Default 500.
   */
  maxContinuousGapMs: number;
  tracking?: Partial<TrackingConfig>;
}

export const DEFAULT_SEQUENCE_RECORDER_CONFIG: SequenceRecorderConfig = {
  maxDurationMs: 15000,
  minFrameIntervalMs: 50,
  maxFrames: 300,
  minValidFrames: 20,
  minValidRatio: 0.6,
  maxContinuousGapMs: 500,
};

export interface SequenceQuality {
  /** Frames actually recorded (valid landmarks only). */
  validFrames: number;
  /** Observations offered but rejected (unreliable/invalid/skipped). */
  rejectedObservations: number;
  /** valid / (valid + rejected) across processed observations. */
  validRatio: number | null;
  /** Total sequence duration (ms). */
  durationMs: number;
  /** Number of temporal gaps exceeding maxContinuousGapMs. */
  excessiveGaps: number;
  /** Longest gap between consecutive recorded frames (ms). */
  longestGapMs: number | null;
  /** True when all technical usability criteria pass. */
  usable: boolean;
  /** Human-readable reason when not usable. */
  rejectionReason: string | null;
}

export interface SequenceRecordingResult {
  status: RecordingStatus;
  /** The recorded sequence; null unless status === 'completed'. */
  sequence: MovementReferenceSequence | null;
  quality: SequenceQuality;
}

/**
 * One recording attempt. Feed observations from the camera loop; the
 * recorder samples at the configured rate, validates every frame and
 * produces a quality-checked sequence on finish(). Callers poll
 * checkTimeout() (same monotonic clock) so a recording with ZERO
 * arriving observations still times out.
 */
export class MovementSequenceRecorder {
  private readonly config: SequenceRecorderConfig;
  private readonly options: {
    patientId: string;
    exerciseId: string;
    shoulderSide: ShoulderSide;
    baselineAngle: number;
    prescribedTargetDeg: number;
  };
  private status: RecordingStatus = 'idle';
  private frames: MovementSequenceFrame[] = [];
  private rejected = 0;
  private recordingStartedAt: number | null = null;
  private firstFrameTimestamp: number | null = null;
  private lastFrameTimestamp: number | null = null;
  private firstDimensions: { w: number; h: number } | null = null;
  private maxAngle: number | null = null;
  private finishedResult: SequenceRecordingResult | null = null;
  private timedOut = false;

  constructor(
    options: {
      patientId: string;
      exerciseId: string;
      shoulderSide: ShoulderSide;
      baselineAngle: number;
      prescribedTargetDeg: number;
    },
    config: Partial<SequenceRecorderConfig> = {},
  ) {
    this.options = options;
    this.config = { ...DEFAULT_SEQUENCE_RECORDER_CONFIG, ...config };
  }

  get recordingStatus(): RecordingStatus {
    return this.status;
  }

  get elapsedMs(): number {
    if (this.recordingStartedAt === null) return 0;
    return Math.max(0, this.lastTimestamp - this.recordingStartedAt);
  }

  private lastTimestamp = 0;

  /**
   * Explicitly start recording: the duration limit counts from NOW on
   * the caller's monotonic clock.
   */
  start(now: number): void {
    if (this.status !== 'idle') return;
    this.status = 'recording';
    this.recordingStartedAt = now;
    this.lastTimestamp = now;
  }

  /**
   * Poll-based timeout: fires even when no observations arrive at all.
   * A timed-out recording FAILS (never auto-completes with whatever
   * partial data exists — partial movement is not a reference).
   */
  checkTimeout(now: number): boolean {
    if (this.status !== 'recording' || this.timedOut) return this.timedOut;
    if (this.recordingStartedAt !== null) {
      if (now - this.recordingStartedAt > this.config.maxDurationMs) {
        this.timedOut = true;
      }
    }
    return this.timedOut;
  }

  get hasTimedOut(): boolean {
    return this.timedOut;
  }

  /**
   * Offer one camera observation. Duplicate/regressed timestamps,
   * frames before start() and frames after completion are ignored.
   */
  feed(landmarks: Landmark[] | null, timestamp: number): void {
    if (this.status !== 'recording' || this.timedOut) return;
    // Frame-count limit: once reached, further frames are ignored (the
    // recording is full — the caller finish()es normally).
    if (this.frames.length >= this.config.maxFrames) return;
    if (!Number.isFinite(timestamp)) return;
    if (timestamp <= this.lastTimestamp) return; // duplicate/stale
    this.lastTimestamp = timestamp;

    // Duration limit: auto-stop (treated as an explicit stop).
    if (
      this.recordingStartedAt !== null &&
      timestamp - this.recordingStartedAt > this.config.maxDurationMs
    ) {
      // The caller will finish() — mark the natural stop.
      return;
    }

    // Sampling limiter: skip frames closer than the interval.
    if (this.firstFrameTimestamp !== null && this.lastFrameTimestamp !== null) {
      const sinceLast = timestamp - this.lastFrameTimestamp;
      if (sinceLast < this.config.minFrameIntervalMs) {
        return; // not counted as rejected: just not sampled
      }
    }

    // Dimension consistency: a mid-recording change rejects the frame.
    if (
      this.firstDimensions !== null &&
      (this.currentDimensions.w !== this.firstDimensions.w ||
        this.currentDimensions.h !== this.firstDimensions.h)
    ) {
      this.rejected++;
      return;
    }

    // Frame validation: visibility gate + computable angle.
    const visibility = checkLandmarkVisibility(
      landmarks,
      this.options.shoulderSide,
      { ...DEFAULT_TRACKING_CONFIG, ...this.config.tracking },
    );
    if (!visibility.quality.visibleLandmarks) {
      this.rejected++;
      return;
    }
    const triple = extractLandmarkTriple(
      landmarks ?? [],
      this.options.shoulderSide,
    );
    const angle =
      triple === null
        ? null
        : computeShoulderAngle(
            triple,
            this.currentDimensions.w,
            this.currentDimensions.h,
          );
    if (angle === null) {
      this.rejected++;
      return;
    }

    // Immutable snapshot: deep-copy the landmarks.
    const snapshot = (landmarks ?? []).map((l) => ({
      x: l.x,
      y: l.y,
      z: l.z,
      visibility: l.visibility,
    }));

    const elapsed =
      this.firstFrameTimestamp === null
        ? 0
        : timestamp - this.firstFrameTimestamp;
    if (this.firstFrameTimestamp === null) {
      this.firstFrameTimestamp = timestamp;
      this.firstDimensions = { ...this.currentDimensions };
    }
    this.lastFrameTimestamp = timestamp;
    this.maxAngle = this.maxAngle === null ? angle : Math.max(this.maxAngle, angle);

    this.frames.push({ elapsedMs: elapsed, landmarks: snapshot, angleDeg: angle });
  }

  private currentDimensions: { w: number; h: number } = { w: 0, h: 0 };

  /** The caller sets the camera dimensions per frame (before feed). */
  setDimensions(width: number, height: number): void {
    this.currentDimensions = { w: width, h: height };
  }

  /** Cancel: discard everything; the previous reference stays. */
  cancel(): SequenceRecordingResult {
    if (this.finishedResult) return this.finishedResult;
    this.status = 'cancelled';
    this.finishedResult = {
      status: 'cancelled',
      sequence: null,
      quality: this.computeQuality('cancelled'),
    };
    return this.finishedResult;
  }

  /**
   * Stop and evaluate. A usable recording produces the sequence;
   * unusable data fails cleanly — the caller keeps its previous
   * reference either way.
   */
  finish(now?: number): SequenceRecordingResult {
    if (this.finishedResult) return this.finishedResult;
    if (this.status === 'idle' || this.frames.length === 0 || this.timedOut) {
      this.status = this.timedOut ? 'failed' : this.status === 'cancelled' ? 'cancelled' : 'failed';
      if (this.status !== 'cancelled') this.status = 'failed';
      const quality = this.computeQuality('failed');
      this.finishedResult = { status: this.status, sequence: null, quality };
      return this.finishedResult;
    }

    const quality = this.computeQuality('completed');
    if (!quality.usable) {
      this.status = 'failed';
      this.finishedResult = { status: 'failed', sequence: null, quality };
      return this.finishedResult;
    }

    this.status = 'completed';
    const sequence: MovementReferenceSequence = {
      version: 1,
      patientId: this.options.patientId,
      exerciseId: this.options.exerciseId,
      shoulderSide: this.options.shoulderSide,
      recordedAt: this.firstFrameTimestamp ?? now ?? 0,
      videoWidth: this.firstDimensions?.w ?? this.currentDimensions.w,
      videoHeight: this.firstDimensions?.h ?? this.currentDimensions.h,
      durationMs: this.frames[this.frames.length - 1]!.elapsedMs,
      frames: this.frames,
      maxAngleDeg: this.maxAngle ?? 0,
      baselineAngle: this.options.baselineAngle,
      prescribedTargetDeg: this.options.prescribedTargetDeg,
      // New sequences start UNAPPROVED — approval is never inherited.
      reportedApproval: { approved: false },
    };
    this.finishedResult = {
      status: 'completed',
      sequence,
      quality,
    };
    return this.finishedResult;
  }

  private computeQuality(overall: RecordingStatus): SequenceQuality {
    const frames = this.frames;
    let excessiveGaps = 0;
    let longestGap: number | null = null;
    for (let i = 1; i < frames.length; i++) {
      const gap = frames[i]!.elapsedMs - frames[i - 1]!.elapsedMs;
      longestGap = longestGap === null ? gap : Math.max(longestGap, gap);
      if (gap > this.config.maxContinuousGapMs) excessiveGaps++;
    }
    const validFrames = frames.length;
    const totalProcessed = validFrames + this.rejected;
    const validRatio =
      totalProcessed > 0 ? validFrames / totalProcessed : null;
    const durationMs =
      frames.length > 0 ? frames[frames.length - 1]!.elapsedMs : 0;

    const reasons: string[] = [];
    if (overall === 'cancelled') reasons.push('recording cancelled');
    if (this.timedOut) reasons.push('recording timed out');
    if (validFrames < this.config.minValidFrames) {
      reasons.push(`insufficient valid frames (${validFrames})`);
    }
    if (validRatio !== null && validRatio < this.config.minValidRatio) {
      reasons.push(`low valid ratio (${validRatio.toFixed(2)})`);
    }
    if (durationMs < 1000) reasons.push('recording too short');

    return {
      validFrames,
      rejectedObservations: this.rejected,
      validRatio,
      durationMs,
      excessiveGaps,
      longestGapMs: longestGap,
      usable: overall === 'completed' && reasons.length === 0,
      rejectionReason: reasons.length > 0 ? reasons.join('; ') : null,
    };
  }
}

/** Apply patient-reported approval (returns a new sequence; input unchanged). */
export function withSequenceApproval(
  sequence: MovementReferenceSequence,
  approval: ReportedApproval,
): MovementReferenceSequence {
  return {
    ...sequence,
    reportedApproval: {
      approved: approval.approved,
      ...(approval.note !== undefined ? { note: approval.note } : {}),
    },
  };
}

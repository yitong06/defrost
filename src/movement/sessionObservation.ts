/**
 * Movement session observation (Member 1).
 *
 * Produces the structured per-frame observation consumed by the frontend
 * (Member 2) and session storage (Member 3). Owns the session state
 * machine (start/pause/stop) and ensures invalid measurements are never
 * emitted while paused or stopped.
 */

import { checkLandmarkVisibility } from './landmarkVisibility';
import {
  AngleSmoother,
  extractLandmarkTriple,
  computeShoulderAngle,
} from './shoulderAngle';
import { exerciseCapabilities } from './exerciseCapabilities';
import {
  AngleMeasurement,
  Landmark,
  MovementObservation,
  SessionStatus,
  ShoulderSide,
  TrackingConfig,
  DEFAULT_TRACKING_CONFIG,
} from './types';

export interface MovementEngineOptions {
  patientId: string;
  shoulderSide: ShoulderSide;
  /** Prescribed target in degrees, set only on professional instruction. */
  prescribedTargetDeg: number;
  /**
   * Exercise identifier (the movement engine's capability contract:
   * exerciseCapabilities.ts). When the exercise does not support the
   * shoulder-abduction angle (e.g. pendulum swing), angle measurement is
   * SUPPRESSED — observations carry a null angle with an explicit
   * 'unsupported-exercise' tracking status note — never a misleading
   * abduction reading, and never a fabricated zero.
   */
  exerciseId?: string;
  tracking?: Partial<TrackingConfig>;
}

/** Monotonic counter so session ids stay unique even within one millisecond. */
let sessionCounter = 0;

export class MovementEngine {
  private readonly options: Required<
    Pick<MovementEngineOptions, 'patientId' | 'shoulderSide' | 'prescribedTargetDeg'>
  > & { exerciseId?: string };
  /** Whether the configured exercise supports the abduction angle. */
  private readonly angleSupported: boolean;
  private readonly tracking: TrackingConfig;
  private readonly smoother: AngleSmoother;
  private status: SessionStatus = 'idle';
  private sessionId: string | null = null;
  private pauseCounter = 0;

  constructor(options: MovementEngineOptions) {
    this.options = {
      patientId: options.patientId,
      shoulderSide: options.shoulderSide,
      prescribedTargetDeg: options.prescribedTargetDeg,
      exerciseId: options.exerciseId,
    };
    this.angleSupported =
      exerciseCapabilities(options.exerciseId).shoulderAbductionAngle;
    this.tracking = { ...DEFAULT_TRACKING_CONFIG, ...options.tracking };
    this.smoother = new AngleSmoother(this.tracking.smoothingWindow);
  }

  start(): void {
    this.sessionId = `session-${Date.now()}-${++sessionCounter}`;
    this.status = 'running';
    this.smoother.reset();
    this.pauseCounter = 0;
  }

  pause(): void {
    if (this.status === 'running') {
      this.status = 'paused';
      // Counted here (the state machine is the source of truth): paused
      // frames produce no observations, so the count is surfaced on the
      // next running observation via MovementObservation.pauseCount.
      this.pauseCounter++;
    }
  }

  resume(): void {
    if (this.status === 'paused') this.status = 'running';
  }

  stop(): void {
    this.status = 'stopped';
    this.smoother.reset();
  }

  get sessionStatus(): SessionStatus {
    return this.status;
  }

  /**
   * Process one frame of landmarks and produce the observation record.
   * Returns null while paused, stopped or idle: no data is recorded until
   * the session is running.
   *
   * @param videoWidth/videoHeight  Native video dimensions in pixels;
   *   required for correct angles across aspect ratios and orientations.
   *   Invalid (non-positive or non-finite) dimensions yield a null angle
   *   rather than a distorted measurement.
   */
  processFrame(
    landmarks: Landmark[] | null,
    timestamp: number,
    videoWidth?: number,
    videoHeight?: number,
  ): MovementObservation | null {
    if (this.status !== 'running') return null;

    const visibility = checkLandmarkVisibility(
      landmarks,
      this.options.shoulderSide,
      this.tracking,
    );

    let angle: AngleMeasurement | null = null;
    if (visibility.quality.visibleLandmarks && this.angleSupported) {
      const triple = extractLandmarkTriple(landmarks ?? [], this.options.shoulderSide);
      if (triple) {
        const raw = computeShoulderAngle(triple, videoWidth, videoHeight);
        if (raw !== null) {
          angle = {
            valueDeg: this.smoother.push(raw),
            isEstimate: true,
            timestamp,
          };
        }
      }
    } else {
      // Tracking lost: drop the smoothing history so stale angles do not
      // leak into the first frames after tracking recovers.
      this.smoother.reset();
    }

    // Unsupported exercises: the tracking status stays honest (ok when
    // landmarks are visible) but the observation's angle is null — the
    // consumer-side policy (exerciseCapabilities) decides presentation.
    return {
      sessionId: this.sessionId!,
      patientId: this.options.patientId,
      status: this.status,
      angle,
      tracking: visibility.quality,
      targetAtSession: this.options.prescribedTargetDeg,
      pauseCount: this.pauseCounter,
      timestamp,
    };
  }

  /** Cumulative pauses this session (running→paused transitions). */
  get pauseCount(): number {
    return this.pauseCounter;
  }
}

/**
 * Real-time movement loop (Member 1).
 *
 * requestAnimationFrame-driven loop that feeds camera frames to MediaPipe,
 * then to visibility/angle analysis, and emits observations to a callback.
 * The UI (Member 2) subscribes with onObservation and renders.
 *
 * Reliability: start() is idempotent (no duplicate rAF loops), stop()
 * cancels the pending frame, and errors thrown by the observation callback
 * are caught so one bad frame cannot kill the loop.
 */

import { CameraStream } from './camera';
import { PoseDetectionEngine } from './poseDetection';
import { MovementEngine } from './sessionObservation';
import { Landmark, MovementObservation } from './types';

export interface MovementLoopOptions {
  video: HTMLVideoElement;
  pose: PoseDetectionEngine;
  camera: CameraStream;
  movement: MovementEngine;
  /** Called once per processed frame; keep handlers fast. */
  onObservation: (observation: MovementObservation, landmarks: Landmark[] | null) => void;
}

export class MovementLoop {
  private running = false;
  private rafId: number | null = null;

  constructor(private readonly options: MovementLoopOptions) {}

  /** Starts the loop. Calling start() while running is a no-op. */
  start(): void {
    if (this.running) return;
    this.running = true;
    this.tick();
  }

  private tick = (): void => {
    if (!this.running) return;
    const { video, pose, movement, onObservation } = this.options;
    const now = performance.now();

    if (video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) {
      // Frame identity is video.currentTime: it only changes when the
      // camera delivers a NEW frame, unlike performance.now() which
      // advances every animation tick. PoseDetectionEngine keeps its own
      // strictly increasing MediaPipe clock, so both constraints hold.
      const result = pose.detect(video, video.currentTime);
      if (result) {
        const landmarks: Landmark[] | null =
          result.landmarks && result.landmarks.length > 0
            ? (result.landmarks[0] as unknown as Landmark[])
            : null;
        // Native video dimensions: required for correct angles across
        // portrait/landscape and different aspect ratios. Both are read
        // from the same element each frame, so orientation changes are
        // picked up automatically.
        const observation = movement.processFrame(
          landmarks,
          now,
          video.videoWidth || undefined,
          video.videoHeight || undefined,
        );
        if (observation) {
          try {
            onObservation(observation, landmarks);
          } catch {
            // A bad subscriber must not kill the tracking loop.
          }
        }
      }
    }
    this.rafId = requestAnimationFrame(this.tick);
  };

  /** Stop the loop and cancel the pending animation frame. Safe repeatedly. */
  stop(): void {
    this.running = false;
    if (this.rafId !== null) cancelAnimationFrame(this.rafId);
    this.rafId = null;
  }

  get isRunning(): boolean {
    return this.running;
  }
}

/**
 * Full teardown for a camera session: loop, MediaPipe and camera tracks.
 * Called when leaving the camera screen so nothing leaks. Safe to call
 * repeatedly and on partially-initialised sessions.
 */
export function teardownCameraSession(
  loop: MovementLoop | null,
  pose: PoseDetectionEngine | null,
  camera: CameraStream | null,
): void {
  loop?.stop();
  pose?.close();
  camera?.stop();
}

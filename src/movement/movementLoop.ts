/**
 * Real-time movement loop (Member 1).
 *
 * requestAnimationFrame-driven loop that feeds camera frames to MediaPipe,
 * then to visibility/angle analysis, and emits observations to a callback.
 * The UI (Member 2) subscribes with onObservation and renders.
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
      const result = pose.detect(video, now);
      if (result) {
        const landmarks: Landmark[] | null =
          result.landmarks && result.landmarks.length > 0
            ? (result.landmarks[0] as unknown as Landmark[])
            : null;
        const observation = movement.processFrame(landmarks, now);
        if (observation) onObservation(observation, landmarks);
      }
    }
    this.rafId = requestAnimationFrame(this.tick);
  };

  /** Stop the loop and cancel the pending animation frame. */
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
 * Called when leaving the camera screen so nothing leaks.
 */
export function teardownCameraSession(
  loop: MovementLoop,
  pose: PoseDetectionEngine,
  camera: CameraStream,
): void {
  loop.stop();
  pose.close();
  camera.stop();
}

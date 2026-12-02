import { describe, expect, it } from 'vitest';

import { MovementEngine } from '../sessionObservation';
import { POSE_LANDMARKS } from '../types';
import { armDownPose, armHorizontalPose } from './helpers';

describe('MovementEngine with video dimensions', () => {
  const baseOptions = {
    patientId: 'test-patient',
    shoulderSide: 'left' as const,
    prescribedTargetDeg: 45,
  };

  it('passes dimensions through so portrait angles stay correct', () => {
    // True 45° pose on a 720×1280 portrait frame (same construction as the
    // scaling tests): the engine must report ~45°, not the ~63° that
    // normalised-space math would produce.
    const engine = new MovementEngine(baseOptions);
    engine.start();
    const W = 720;
    const H = 1280;
    const dx = 0.2 * (H / W);
    const dy = 0.2;
    const pose = armDownPose('left').map((l) => ({ ...l }));
    pose[POSE_LANDMARKS.leftShoulder] = { x: 0.5, y: 0.3, z: 0, visibility: 1 };
    pose[POSE_LANDMARKS.leftElbow] = { x: 0.5 + dx, y: 0.3 + dy, z: 0, visibility: 1 };
    pose[POSE_LANDMARKS.leftHip] = { x: 0.5, y: 0.3 + 2 * dy, z: 0, visibility: 1 };

    const obs = engine.processFrame(pose, 1000, W, H);
    expect(obs!.angle).not.toBeNull();
    expect(obs!.angle!.valueDeg).toBeCloseTo(45, 1);
  });

  it('emits a null angle when dimensions are invalid, not a distorted one', () => {
    const engine = new MovementEngine(baseOptions);
    engine.start();
    const obs = engine.processFrame(armHorizontalPose('left', 'left'), 1000, 0, 720);
    expect(obs).not.toBeNull();
    expect(obs!.angle).toBeNull();
    expect(obs!.tracking.status).toBe('ok'); // visibility is fine; math is not
  });

  it('resumes cleanly after tracking loss (smoother reset verified)', () => {
    const engine = new MovementEngine(baseOptions);
    engine.start();
    // Prime with ~90° frames.
    for (let t = 1000; t < 1500; t += 100) {
      engine.processFrame(armHorizontalPose('left', 'left'), t, 720, 1280);
    }
    // Long tracking loss.
    for (let t = 1500; t < 1900; t += 100) {
      const obs = engine.processFrame(null, t, 720, 1280);
      expect(obs!.angle).toBeNull();
      expect(obs!.tracking.status).toBe('no-person');
    }
    // Recovery with arm down: first recovered frame must be near 0°, not
    // dragged toward the pre-loss ~90° history.
    const recovered = engine.processFrame(armDownPose('left'), 2000, 720, 1280);
    expect(recovered!.tracking.status).toBe('ok');
    expect(recovered!.angle!.valueDeg).toBeLessThan(30);
  });

  it('monitoring continues across repeated pause/resume cycles', () => {
    const engine = new MovementEngine(baseOptions);
    engine.start();
    for (let cycle = 0; cycle < 3; cycle++) {
      engine.pause();
      expect(engine.processFrame(armDownPose('left'), 1000 + cycle, 720, 1280)).toBeNull();
      engine.resume();
      expect(
        engine.processFrame(armDownPose('left'), 1100 + cycle, 720, 1280),
      ).not.toBeNull();
    }
    engine.stop();
    expect(engine.processFrame(armDownPose('left'), 2000, 720, 1280)).toBeNull();
    // Restart after stop yields a fresh, working session.
    engine.start();
    expect(engine.processFrame(armDownPose('left'), 3000, 720, 1280)).not.toBeNull();
  });
});

describe('session-level sampling guidance (backend contract)', () => {
  it('processFrame can be sampled by the caller without engine changes', () => {
    // Documents the intended integration: Yonghee samples observations at
    // a fixed interval rather than persisting every frame.
    const engine = new MovementEngine({
      patientId: 'test-patient',
      shoulderSide: 'left',
      prescribedTargetDeg: 45,
    });
    engine.start();
    let persisted = 0;
    const SAMPLE_MS = 500;
    let lastPersisted = -Infinity;
    for (let t = 1000; t < 11000; t += 33) { // ~30fps camera
      const obs = engine.processFrame(armHorizontalPose('left', 'left'), t, 720, 1280);
      if (obs && obs.angle && t - lastPersisted >= SAMPLE_MS) {
        persisted++;
        lastPersisted = t;
      }
    }
    // 10 s of frames at 30 fps, persisting at most one observation per
    // 500 ms window: timestamps run 1000..10968, so 19 samples fit
    // (1000, 1500, ... 10000 — the final partial window holds none).
    expect(persisted).toBe(19);
  });

  it('visibility loss mid-session is visible to the sampler', () => {
    const engine = new MovementEngine({
      patientId: 'test-patient',
      shoulderSide: 'left',
      prescribedTargetDeg: 45,
    });
    engine.start();
    const events: string[] = [];
    for (let t = 1000; t < 2000; t += 100) {
      const pose = t < 1400 ? armDownPose('left') : null;
      const obs = engine.processFrame(pose, t, 720, 1280);
      if (obs) events.push(obs.tracking.status);
    }
    expect(events).toContain('ok');
    expect(events).toContain('no-person');
  });
});

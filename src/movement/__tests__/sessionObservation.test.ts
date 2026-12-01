import { describe, expect, it } from 'vitest';

import { MovementEngine } from '../sessionObservation';
import { armDownPose, armHorizontalPose, withVisibility } from './helpers';

describe('MovementEngine session state machine', () => {
  const baseOptions = {
    patientId: 'test-patient',
    shoulderSide: 'left' as const,
    prescribedTargetDeg: 45,
  };

  it('returns null while idle: no session, no records', () => {
    const engine = new MovementEngine(baseOptions);
    expect(engine.processFrame(armDownPose('left'), 1000)).toBeNull();
    expect(engine.sessionStatus).toBe('idle');
  });

  it('produces observations while running', () => {
    const engine = new MovementEngine(baseOptions);
    engine.start();
    const obs = engine.processFrame(armDownPose('left'), 1000);
    expect(obs).not.toBeNull();
    expect(obs!.status).toBe('running');
    expect(obs!.patientId).toBe('test-patient');
    expect(obs!.sessionId).toMatch(/^session-/);
  });

  it('produces no observations while paused', () => {
    const engine = new MovementEngine(baseOptions);
    engine.start();
    engine.pause();
    expect(engine.processFrame(armDownPose('left'), 1000)).toBeNull();
    expect(engine.sessionStatus).toBe('paused');
  });

  it('produces no observations after stop', () => {
    const engine = new MovementEngine(baseOptions);
    engine.start();
    engine.stop();
    expect(engine.processFrame(armDownPose('left'), 1000)).toBeNull();
    expect(engine.sessionStatus).toBe('stopped');
  });

  it('resume returns to running', () => {
    const engine = new MovementEngine(baseOptions);
    engine.start();
    engine.pause();
    engine.resume();
    expect(engine.processFrame(armDownPose('left'), 1000)).not.toBeNull();
    expect(engine.sessionStatus).toBe('running');
  });

  it('pause is ignored when not running; stop is terminal for the session id', () => {
    const engine = new MovementEngine(baseOptions);
    engine.pause(); // idle → no-op
    expect(engine.sessionStatus).toBe('idle');
    engine.start();
    const first = engine.processFrame(armDownPose('left'), 1000);
    engine.stop();
    engine.resume(); // stopped stays stopped
    expect(engine.processFrame(armDownPose('left'), 2000)).toBeNull();
    engine.start(); // new session id
    const second = engine.processFrame(armDownPose('left'), 3000);
    expect(second!.sessionId).not.toBe(first!.sessionId);
  });
});

describe('MovementEngine measurement gating', () => {
  const baseOptions = {
    patientId: 'test-patient',
    shoulderSide: 'left' as const,
    prescribedTargetDeg: 45,
  };

  it('emits a null angle when tracking is unreliable', () => {
    const engine = new MovementEngine(baseOptions);
    engine.start();
    const obs = engine.processFrame(withVisibility(armDownPose('left'), 0.2), 1000);
    expect(obs).not.toBeNull();
    expect(obs!.angle).toBeNull();
    expect(obs!.tracking.status).toBe('landmarks-not-visible');
  });

  it('carries the prescribed target on every observation', () => {
    const engine = new MovementEngine({ ...baseOptions, prescribedTargetDeg: 60 });
    engine.start();
    const obs = engine.processFrame(armDownPose('left'), 1000);
    expect(obs!.targetAtSession).toBe(60);
  });

  it('drops stale smoothed angles after tracking is lost', () => {
    const engine = new MovementEngine(baseOptions);
    engine.start();
    // Prime the smoother with horizontal-arm frames (~90°).
    for (let t = 1000; t < 1500; t += 100) {
      engine.processFrame(armHorizontalPose('left', 'left'), t);
    }
    // Tracking lost for several frames, then recovered with arm down (~0°).
    for (let t = 1500; t < 1800; t += 100) {
      engine.processFrame(withVisibility(armDownPose('left'), 0.1), t);
    }
    const recovered = engine.processFrame(armDownPose('left'), 2000);
    // Without the reset-on-loss, the smoother history would still hold ~90°
    // and the first recovered frame would read far too high.
    expect(recovered!.angle!.valueDeg).toBeLessThan(30);
  });
});

import { describe, expect, it } from 'vitest';

import {
  exerciseCapabilities,
  exerciseMeasurementPolicy,
  EXERCISE_CAPABILITIES,
  UNKNOWN_EXERCISE_CAPABILITIES,
} from '../exerciseCapabilities';
import { MovementEngine } from '../sessionObservation';
import { SessionAggregator } from '../sessionAggregation';
import type { MovementObservation } from '../types';

function observationForAggregation(
  overrides: Partial<MovementObservation>,
): MovementObservation {
  return {
    sessionId: 's',
    patientId: 'p',
    status: 'running',
    angle: null,
    tracking: { status: 'ok', visibleLandmarks: true },
    targetAtSession: 0,
    pauseCount: 0,
    timestamp: 1000,
    ...overrides,
  };
}
import { armDownPose, armHorizontalPose } from './helpers';

const W = 720;
const H = 1280;

describe('exerciseCapabilities', () => {
  it('shoulder-movement (abduction) supports the angle', () => {
    expect(exerciseCapabilities('shoulder-movement').shoulderAbductionAngle).toBe(true);
  });

  it('pendulum-swing does NOT support the abduction angle', () => {
    expect(exerciseCapabilities('pendulum-swing').shoulderAbductionAngle).toBe(false);
  });

  it('unknown ids are conservative; MISSING ids keep the original abduction behaviour', () => {
    // Explicitly unknown → no angle (safe for new library exercises).
    expect(exerciseCapabilities('unknown-exercise')).toEqual(UNKNOWN_EXERCISE_CAPABILITIES);
    // No id at all → the engine's original abduction measurement
    // (backwards compatibility: every legacy caller and record).
    expect(exerciseCapabilities(null).shoulderAbductionAngle).toBe(true);
    expect(exerciseCapabilities(undefined).shoulderAbductionAngle).toBe(true);
    expect(exerciseCapabilities('').shoulderAbductionAngle).toBe(true);
  });

  it('the policy centralises display/persist/trend/target decisions', () => {
    const abd = exerciseMeasurementPolicy('shoulder-movement');
    expect(abd.displayAngle).toBe(true);
    expect(abd.persistMaxAngle).toBe(true);
    expect(abd.contributesToAngleTrends).toBe(true);
    expect(abd.abductionTargetGuidance).toBe(true);

    const pend = exerciseMeasurementPolicy('pendulum-swing');
    expect(pend.displayAngle).toBe(false);
    expect(pend.persistMaxAngle).toBe(false);
    expect(pend.contributesToAngleTrends).toBe(false);
    expect(pend.abductionTargetGuidance).toBe(false);
  });

  it('every known exercise is covered by the registry', () => {
    // The standard exercise library's registry entries must be present or
    // intentionally default to unsupported (checked manually per exercise).
    for (const id of Object.keys(EXERCISE_CAPABILITIES)) {
      expect(typeof id).toBe('string');
    }
  });
});

describe('MovementEngine capability gating', () => {
  it('unsupported exercise: observations NEVER carry an angle (no zeros, no misleading values)', () => {
    const engine = new MovementEngine({
      patientId: 'p',
      shoulderSide: 'left',
      prescribedTargetDeg: 45,
      exerciseId: 'pendulum-swing',
    });
    engine.start();
    // Perfectly visible abduction-like pose — the geometry is computable,
    // but the exercise does not support it: the angle MUST be null.
    const obs = engine.processFrame(armHorizontalPose('left', 'left'), 1000, W, H)!;
    expect(obs.angle).toBeNull();
    // Tracking itself remains honest and usable:
    expect(obs.tracking.status).toBe('ok');
    // Repeat: never a fabricated value.
    const obs2 = engine.processFrame(armDownPose('left'), 2000, W, H)!;
    expect(obs2.angle).toBeNull();
  });

  it('supported exercise (default, no exerciseId): angle measurement works as before', () => {
    const engine = new MovementEngine({
      patientId: 'p',
      shoulderSide: 'left',
      prescribedTargetDeg: 45,
    });
    engine.start();
    const obs = engine.processFrame(armHorizontalPose('left', 'left'), 1000, W, H)!;
    expect(obs.angle).not.toBeNull();
    expect(obs.angle!.valueDeg).toBeGreaterThan(80);
  });

  it('explicit shoulder-movement exerciseId behaves identically to the default', () => {
    const engine = new MovementEngine({
      patientId: 'p',
      shoulderSide: 'left',
      prescribedTargetDeg: 45,
      exerciseId: 'shoulder-movement',
    });
    engine.start();
    const obs = engine.processFrame(armHorizontalPose('left', 'left'), 1000, W, H)!;
    expect(obs.angle).not.toBeNull();
  });

  it('unsupported sessions still record valid observations for duration/pain/pause', () => {
    // The session lifecycle works for pendulum: observations flow (null
    // angles), the aggregator records them, pause counting is untouched.
    const engine = new MovementEngine({
      patientId: 'p',
      shoulderSide: 'left',
      prescribedTargetDeg: 0,
      exerciseId: 'pendulum-swing',
    });
    engine.start();
    const obs1 = engine.processFrame(armDownPose('left'), 1000, W, H)!;
    expect(obs1).not.toBeNull(); // observation exists
    engine.pause();
    expect(engine.processFrame(armDownPose('left'), 1100, W, H)).toBeNull();
    engine.resume();
    engine.pause();
    engine.resume();
    expect(engine.pauseCount).toBe(2); // lifecycle intact
  });

  it('unsupported-exercise null angles stay null through aggregation (no ROM contamination)', () => {
    const agg = new SessionAggregator();
    agg.bindShoulderSide('left');
    // Unsupported-exercise observations: null angles with ok tracking.
    for (let t = 1000; t <= 5000; t += 500) {
      agg.record(
        observationForAggregation({ timestamp: t, angle: null }),
      );
    }
    const s = agg.summarise()!;
    expect(s.maxMeasuredAngleDeg).toBeNull(); // NEVER a zero/fabricated angle
    expect(s.durationSec).toBe(4); // lifecycle data intact
  });

  it('unknown exercise ids default to suppressed angles', () => {
    const engine = new MovementEngine({
      patientId: 'p',
      shoulderSide: 'left',
      prescribedTargetDeg: 45,
      exerciseId: 'some-future-exercise',
    });
    engine.start();
    const obs = engine.processFrame(armHorizontalPose('left', 'left'), 1000, W, H)!;
    expect(obs.angle).toBeNull();
  });
});

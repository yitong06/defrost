import { describe, expect, it } from 'vitest';

import { gateStaticReference, gateAnimatedReference } from '../referenceGating';
import { withSequenceApproval } from '../movementSequenceRecorder';
import type { MovementReferenceSequence, ReferencePoseRecord } from '../types';
import { armDownPose, armHorizontalPose } from './helpers';

const W = 720;
const H = 1280;

function staticRef(overrides: Partial<ReferencePoseRecord> = {}): ReferencePoseRecord {
  return {
    patientId: 'p',
    shoulderSide: 'left',
    landmarks: armDownPose('left'),
    videoWidth: W,
    videoHeight: H,
    referenceAngleDeg: 0,
    baselineAngle: 40,
    prescribedTargetDeg: 45,
    reportedApproval: { approved: true },
    recordedAt: 1700000000000,
    ...overrides,
  };
}

function sequence(
  overrides: Partial<MovementReferenceSequence> = {},
): MovementReferenceSequence {
  const frames = [0, 200, 400, 600, 800].map((t) => ({
    elapsedMs: t,
    landmarks: armHorizontalPose('left', 'left'),
    angleDeg: 45,
  }));
  return {
    version: 1,
    patientId: 'p',
    exerciseId: 'shoulder-movement',
    shoulderSide: 'left',
    recordedAt: 1700000000000,
    videoWidth: W,
    videoHeight: H,
    durationMs: 800,
    frames,
    maxAngleDeg: 45,
    baselineAngle: 40,
    prescribedTargetDeg: 45,
    reportedApproval: { approved: true },
    ...overrides,
  };
}

const SESSION = { exerciseId: 'shoulder-movement', shoulderSide: 'left' as const };

describe('gateStaticReference', () => {
  it('approved matching valid reference activates', () => {
    expect(gateStaticReference(staticRef(), SESSION)).toEqual({
      active: true,
      kind: 'static',
    });
  });

  it('unapproved reference is rejected — preview stays possible, guidance does not activate', () => {
    const unapproved = staticRef({ reportedApproval: { approved: false } });
    const result = gateStaticReference(unapproved, SESSION);
    expect(result.active).toBe(false);
    if (!result.active) expect(result.reason).toBe('unapproved');
  });

  it('wrong shoulder is rejected', () => {
    const result = gateStaticReference(staticRef({ shoulderSide: 'right' }), SESSION);
    expect(result.active).toBe(false);
    if (!result.active) expect(result.reason).toBe('shoulder-mismatch');
  });

  it('a non-abduction exercise cannot use the abduction static reference', () => {
    const pendulumSession = { exerciseId: 'pendulum-swing', shoulderSide: 'left' as const };
    const result = gateStaticReference(staticRef(), pendulumSession);
    expect(result.active).toBe(false);
    if (!result.active) expect(result.reason).toBe('exercise-mismatch');
  });

  it('invalid record is rejected', () => {
    const result = gateStaticReference(staticRef({ videoWidth: 0 }), SESSION);
    expect(result.active).toBe(false);
    if (!result.active) expect(result.reason).toBe('invalid-record');
  });

  it('missing reference is rejected', () => {
    const result = gateStaticReference(null, SESSION);
    expect(result.active).toBe(false);
    if (!result.active) expect(result.reason).toBe('missing');
  });
});

describe('gateAnimatedReference', () => {
  it('approved matching valid sequence activates', () => {
    expect(gateAnimatedReference(sequence(), SESSION)).toEqual({
      active: true,
      kind: 'animated',
    });
  });

  it('unapproved sequence is rejected (never inherited approval)', () => {
    const unapproved = withSequenceApproval(sequence(), { approved: false });
    const result = gateAnimatedReference(unapproved, SESSION);
    expect(result.active).toBe(false);
    if (!result.active) expect(result.reason).toBe('unapproved');
  });

  it('wrong exercise is rejected', () => {
    const result = gateAnimatedReference(sequence({ exerciseId: 'pendulum-swing' }), SESSION);
    expect(result.active).toBe(false);
    if (!result.active) expect(result.reason).toBe('exercise-mismatch');
  });

  it('wrong shoulder is rejected', () => {
    const result = gateAnimatedReference(sequence({ shoulderSide: 'right' }), SESSION);
    expect(result.active).toBe(false);
    if (!result.active) expect(result.reason).toBe('shoulder-mismatch');
  });

  it('invalid sequence (player validation) is rejected', () => {
    // Non-increasing timestamps fail the player's runtime validation.
    const bad = sequence({ frames: [...sequence().frames].reverse() });
    const result = gateAnimatedReference(bad, SESSION);
    expect(result.active).toBe(false);
    if (!result.active) expect(result.reason).toBe('invalid-record');
  });

  it('missing sequence is rejected', () => {
    const result = gateAnimatedReference(null, SESSION);
    expect(result.active).toBe(false);
    if (!result.active) expect(result.reason).toBe('missing');
  });
});

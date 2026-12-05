import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  readActiveExerciseChoice,
  writeActiveExerciseChoice,
  validateStandardSequence,
  type StandardExerciseMeta,
} from '../standardExercises';
import type { MovementReferenceSequence } from '../../movement/types';

// Node test environment has no localStorage: provide a minimal stub the
// same way auth.test.ts does.
const localStorageStore = new Map<string, string>();
vi.stubGlobal('localStorage', {
  getItem: (key: string) => localStorageStore.get(key) ?? null,
  setItem: (key: string, value: string) => void localStorageStore.set(key, value),
  removeItem: (key: string) => void localStorageStore.delete(key),
});

function makeMeta(overrides: Partial<StandardExerciseMeta> = {}): StandardExerciseMeta {
  return {
    exerciseId: 'pendulum-swing',
    name: 'Pendulum swing',
    description: 'Gentle swing.',
    videoPath: '/exercises/pendulum-swing.mp4',
    landmarksPath: '/exercises/pendulum-swing-landmarks.json',
    shoulderSide: 'right',
    ...overrides,
  };
}

function makeSequence(
  overrides: Partial<MovementReferenceSequence> = {},
): MovementReferenceSequence {
  const frame = (elapsedMs: number, angleDeg: number) => ({
    elapsedMs,
    landmarks: Array.from({ length: 33 }, (_, i) => ({ x: 0.5, y: 0.5, z: 0, visibility: 1, index: i })),
    angleDeg,
  });
  const frames = Array.from({ length: 20 }, (_, i) => frame(i * 10, 40 + i));
  return {
    version: 1,
    patientId: 'standard',
    exerciseId: 'pendulum-swing',
    shoulderSide: 'right',
    recordedAt: Date.now(),
    videoWidth: 640,
    videoHeight: 480,
    durationMs: 190,
    frames,
    maxAngleDeg: 59,
    baselineAngle: 40,
    prescribedTargetDeg: 0,
    reportedApproval: { approved: true },
    ...overrides,
  };
}

describe('active exercise choice persistence', () => {
  afterEach(() => {
    writeActiveExerciseChoice(null);
  });

  it('round-trips a standard choice', () => {
    const choice = { kind: 'standard' as const, exerciseId: 'x', name: 'X' };
    writeActiveExerciseChoice(choice);
    expect(readActiveExerciseChoice()).toEqual(choice);
  });

  it('round-trips a personal choice', () => {
    writeActiveExerciseChoice({ kind: 'personal' });
    expect(readActiveExerciseChoice()).toEqual({ kind: 'personal' });
  });

  it('returns null when nothing stored', () => {
    expect(readActiveExerciseChoice()).toBeNull();
  });

  it('returns null on corrupt JSON', () => {
    localStorage.setItem('defrost-active-exercise', '{not json');
    expect(readActiveExerciseChoice()).toBeNull();
  });

  it('returns null on an unknown kind', () => {
    localStorage.setItem(
      'defrost-active-exercise',
      JSON.stringify({ kind: 'mystery' }),
    );
    expect(readActiveExerciseChoice()).toBeNull();
  });
});

describe('validateStandardSequence', () => {
  const meta = makeMeta();

  it('accepts a well-formed standard sequence', () => {
    expect(validateStandardSequence(makeSequence(), meta)).toBe(true);
  });

  it('rejects a sequence with the wrong patientId', () => {
    expect(
      validateStandardSequence(makeSequence({ patientId: 'someone' }), meta),
    ).toBe(false);
  });

  it('rejects a sequence with a mismatched exerciseId', () => {
    expect(
      validateStandardSequence(makeSequence({ exerciseId: 'other' }), meta),
    ).toBe(false);
  });

  it('rejects a sequence with too few frames', () => {
    const seq = makeSequence();
    seq.frames = seq.frames.slice(0, 10);
    expect(validateStandardSequence(seq, meta)).toBe(false);
  });

  it('rejects a non-finite baseline', () => {
    const seq = makeSequence();
    (seq as unknown as { baselineAngle: number }).baselineAngle = Number.NaN;
    expect(validateStandardSequence(seq, meta)).toBe(false);
  });
});

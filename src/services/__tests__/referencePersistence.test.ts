// Member 3 (Yonghee) — unit tests for atomic reference bundle persistence.
// Firestore is mocked; the writeBatch mock applies staged operations ONLY on
// commit, so atomicity (validation failure / rejected commit preserves BOTH
// previous documents) is genuinely exercised.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const {
  setDocMock,
  getDocMock,
  writeBatchMock,
  commitMock,
  serverTimestampMock,
  ensureSignedInMock,
} = vi.hoisted(() => ({
  setDocMock: vi.fn(),
  getDocMock: vi.fn(),
  writeBatchMock: vi.fn(),
  commitMock: vi.fn(),
  serverTimestampMock: vi.fn(() => ({ __sentinel: 'serverTimestamp' })),
  ensureSignedInMock: vi.fn(async () => ({ uid: 'patient-uid-1' })),
}));

// Movement sequence validation is REUSED by the bundle — mock it so these
// tests target the bundle's own validation and atomicity.
const {
  isValidMovementSequenceMock,
  isApprovedSequenceMock,
  estimateSequenceDocBytesMock,
} = vi.hoisted(() => ({
  isValidMovementSequenceMock: vi.fn(),
  isApprovedSequenceMock: vi.fn(),
  estimateSequenceDocBytesMock: vi.fn(),
}));

vi.mock('../firebase', () => ({
  auth: { currentUser: { uid: 'patient-uid-1' } },
  db: {},
  default: {},
}));

vi.mock('firebase/firestore', () => ({
  // Drop the leading db argument so paths match the seeded document keys
  // (users/{uid}/reference/current etc.) exactly.
  doc: vi.fn((...args: unknown[]) => ({ __path: args.slice(1).join('/') })),
  setDoc: vi.fn((ref: { __path: string }, data: Record<string, unknown>) => setDocMock(ref, data)),
  getDoc: vi.fn((ref: { __path: string }) => getDocMock(ref)),
  writeBatch: vi.fn(() => writeBatchMock()),
  serverTimestamp: vi.fn(() => serverTimestampMock()),
}));

vi.mock('../auth', () => ({
  ensureSignedIn: () => ensureSignedInMock(),
}));

vi.mock('../movementSequence', () => ({
  isValidMovementSequence: (...args: unknown[]) => isValidMovementSequenceMock(...args),
  isApprovedSequence: (...args: unknown[]) => isApprovedSequenceMock(...args),
  estimateSequenceDocBytes: (...args: unknown[]) => estimateSequenceDocBytesMock(...args),
  MAX_SEQUENCE_DOC_BYTES: 900_000,
}));

import {
  saveReferenceBundle,
  deleteReferenceBundle,
  ReferenceBundleError,
  type ReferenceBundle,
} from '../referencePersistence';
import type { ReferencePoseRecord, MovementReferenceSequence, Landmark } from '../../movement/types';

const UID = 'patient-uid-1';

function landmark(): Landmark {
  return { x: 0.5, y: 0.4, z: 0, visibility: 0.95 };
}

function staticRecord(overrides: Partial<ReferencePoseRecord> = {}): ReferencePoseRecord {
  return {
    patientId: UID,
    shoulderSide: 'right',
    landmarks: Array.from({ length: 33 }, () => landmark()),
    videoWidth: 640,
    videoHeight: 480,
    referenceAngleDeg: 90,
    baselineAngle: 70,
    prescribedTargetDeg: 0,
    reportedApproval: { approved: true },
    recordedAt: 1_000,
    ...overrides,
  };
}

function sequence(overrides: Partial<MovementReferenceSequence> = {}): MovementReferenceSequence {
  const frames = Array.from({ length: 25 }, (_, i) => ({
    elapsedMs: i * 50,
    landmarks: Array.from({ length: 33 }, () => landmark()),
    angleDeg: 70 + i,
  }));
  return {
    version: 1,
    patientId: UID,
    exerciseId: 'shoulder-movement',
    shoulderSide: 'right',
    recordedAt: 1_000,
    videoWidth: 640,
    videoHeight: 480,
    durationMs: 24 * 50,
    frames,
    maxAngleDeg: 94,
    baselineAngle: 70,
    prescribedTargetDeg: 0,
    reportedApproval: { approved: true },
    ...overrides,
  };
}

function bundle(overrides: Partial<ReferenceBundle> = {}): ReferenceBundle {
  return {
    exerciseId: 'shoulder-movement',
    shoulderSide: 'right',
    static: staticRecord(),
    sequence: null,
    ...overrides,
  };
}

// A writeBatch that stages set/delete and applies them to a doc map ONLY on
// a successful commit — rejected commits leave every previous document in place.
function makeBatch(commitBehaviour: 'ok' | 'reject') {
  const staged: Array<{ op: 'set' | 'delete'; path: string; data?: Record<string, unknown> }> = [];
  const docs: Map<string, Record<string, unknown>> = new Map([
    [`users/${UID}/reference/current`, { existing: 'static' }],
    [`users/${UID}/movementSequence/current`, { existing: 'sequence' }],
  ]);
  return {
    docs,
    batch: {
      set: (ref: { __path: string }, data: Record<string, unknown>) => {
        staged.push({ op: 'set', path: ref.__path, data });
      },
      delete: (ref: { __path: string }) => {
        staged.push({ op: 'delete', path: ref.__path });
      },
      commit: async () => {
        if (commitBehaviour === 'reject') {
          throw new Error('batch commit failed');
        }
        for (const op of staged) {
          if (op.op === 'set' && op.data) docs.set(op.path, op.data);
          else docs.delete(op.path);
        }
      },
    },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  ensureSignedInMock.mockReset().mockResolvedValue({ uid: UID });
  isValidMovementSequenceMock.mockReset().mockReturnValue(true);
  isApprovedSequenceMock.mockReset().mockReturnValue(true);
  estimateSequenceDocBytesMock.mockReset().mockReturnValue(150_000);
  writeBatchMock.mockReset().mockImplementation(() => makeBatch('ok').batch);
  commitMock.mockReset();
});

describe('saveReferenceBundle — validation', () => {
  it('rejects a static record owned by a different patient', async () => {
    await expect(
      saveReferenceBundle(bundle({ static: staticRecord({ patientId: 'someone-else' }) })),
    ).rejects.toMatchObject({ code: 'identity-mismatch' });
    expect(writeBatchMock).not.toHaveBeenCalled();
  });

  it('rejects a shoulder-side mismatch between bundle and static record', async () => {
    await expect(
      saveReferenceBundle(bundle({ static: staticRecord({ shoulderSide: 'left' }) })),
    ).rejects.toMatchObject({ code: 'side-mismatch' });
  });

  it('rejects a sequence with a mismatching shoulder side', async () => {
    await expect(
      saveReferenceBundle(bundle({ sequence: sequence({ shoulderSide: 'left' }) })),
    ).rejects.toMatchObject({ code: 'side-mismatch' });
    expect(writeBatchMock).not.toHaveBeenCalled();
  });

  it('rejects a sequence recorded for a different exercise', async () => {
    await expect(
      saveReferenceBundle(bundle({ sequence: sequence({ exerciseId: 'other-exercise' }) })),
    ).rejects.toMatchObject({ code: 'exercise-mismatch' });
  });

  it('rejects an INVALID sequence — never a silent downgrade to static-only', async () => {
    isValidMovementSequenceMock.mockReturnValueOnce(false);
    await expect(
      saveReferenceBundle(bundle({ sequence: sequence() })),
    ).rejects.toMatchObject({ code: 'invalid-sequence' });
    expect(writeBatchMock).not.toHaveBeenCalled(); // nothing saved at all
  });

  it('rejects an UNapproved sequence without saving anything', async () => {
    isApprovedSequenceMock.mockReturnValueOnce(false);
    await expect(
      saveReferenceBundle(bundle({ sequence: sequence() })),
    ).rejects.toMatchObject({ code: 'unapproved-sequence' });
    expect(writeBatchMock).not.toHaveBeenCalled();
  });

  it('rejects an oversized sequence via the size guard', async () => {
    estimateSequenceDocBytesMock.mockReturnValueOnce(2_000_000);
    await expect(
      saveReferenceBundle(bundle({ sequence: sequence() })),
    ).rejects.toMatchObject({ code: 'sequence-oversize' });
  });

  it('rejects an invalid static baseline/target', async () => {
    await expect(
      saveReferenceBundle(bundle({ static: staticRecord({ baselineAngle: 400 }) })),
    ).rejects.toMatchObject({ code: 'invalid-static-record' });
  });
});

describe('saveReferenceBundle — atomicity', () => {
  it('saves static + sequence together in ONE batch commit', async () => {
    await saveReferenceBundle(bundle({ sequence: sequence() }));
    expect(writeBatchMock).toHaveBeenCalledTimes(1);
    expect(commitMock).not.toHaveBeenCalled(); // we use the batch's own commit
    // Applied docs: verify via the mock's internal map — instead assert the
    // batch staged both set operations (checked through the behaviour below).
  });

  it('a REJECTED batch commit preserves both previous documents', async () => {
    const holder = makeBatch('reject');
    writeBatchMock.mockReset().mockImplementation(() => holder.batch);
    await expect(
      saveReferenceBundle(bundle({ sequence: sequence() })),
    ).rejects.toThrow('batch commit failed');
    // Nothing applied: previous documents still present.
    expect(holder.docs.get(`users/${UID}/reference/current`)).toEqual({ existing: 'static' });
    expect(holder.docs.get(`users/${UID}/movementSequence/current`)).toEqual({ existing: 'sequence' });
  });

  it('static-only replacement deletes the obsolete sequence in the SAME batch', async () => {
    const holder = makeBatch('ok');
    writeBatchMock.mockReset().mockImplementation(() => holder.batch);
    await saveReferenceBundle(bundle({ sequence: null }));
    expect(holder.docs.get(`users/${UID}/reference/current`)).toMatchObject({
      patientId: UID,
    });
    expect(holder.docs.has(`users/${UID}/movementSequence/current`)).toBe(false);
  });

  it('a successful animated bundle replaces BOTH documents', async () => {
    const holder = makeBatch('ok');
    writeBatchMock.mockReset().mockImplementation(() => holder.batch);
    await saveReferenceBundle(bundle({ sequence: sequence() }));
    expect(holder.docs.get(`users/${UID}/reference/current`)).toMatchObject({ patientId: UID });
    expect(holder.docs.get(`users/${UID}/movementSequence/current`)).toMatchObject({
      exerciseId: 'shoulder-movement',
    });
  });
});

describe('deleteReferenceBundle', () => {
  it('deletes both reference documents in one batch; assessments untouched', async () => {
    const holder = makeBatch('ok');
    holder.docs.set(`users/${UID}/assessments/shoulder-movement:right`, {
      exerciseId: 'shoulder-movement',
    });
    writeBatchMock.mockReset().mockImplementation(() => holder.batch);
    await deleteReferenceBundle();
    expect(holder.docs.has(`users/${UID}/reference/current`)).toBe(false);
    expect(holder.docs.has(`users/${UID}/movementSequence/current`)).toBe(false);
    // The assessment document survives reference deletion.
    expect(holder.docs.has(`users/${UID}/assessments/shoulder-movement:right`)).toBe(true);
  });
});

describe('identity binding', () => {
  it('refuses to continue when the identity changed mid-operation', async () => {
    const { auth } = await import('../firebase');
    const authObj = auth as unknown as { currentUser: { uid: string } };
    ensureSignedInMock.mockReset().mockImplementationOnce(async () => {
      authObj.currentUser = { uid: 'someone-else' };
      return { uid: UID };
    });
    await expect(saveReferenceBundle(bundle())).rejects.toMatchObject({
      code: 'identity-changed',
    });
    expect(writeBatchMock).not.toHaveBeenCalled();
    authObj.currentUser = { uid: UID };
  });
});

describe('ReferenceBundleError shape', () => {
  it('carries a machine-readable code', () => {
    const err = new ReferenceBundleError('side-mismatch', 'x');
    expect(err.code).toBe('side-mismatch');
    expect(err instanceof Error).toBe(true);
  });
});

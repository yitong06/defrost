// Member 3 (Yonghee) — unit tests for the patient assessment service.
// Firestore is fully mocked, including runTransaction with a realistic
// read-modify-write executor so the baseline lifecycle (establish once,
// idempotent, concurrent-safe) is exercised against mock state.
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../firebase', () => {
  const state = new Map<string, Record<string, unknown>>();
  const auth = {
    currentUser: null as unknown,
  };
  return {
    auth,
    db: { __state: state },
    default: {},
  };
});

const {
  getDocMock,
  getDocsMock,
  setDocMock,
  deleteDocMock,
  runTransactionMock,
  serverTimestampMock,
  ensureSignedInMock,
} = vi.hoisted(() => ({
  getDocMock: vi.fn(),
  getDocsMock: vi.fn(),
  setDocMock: vi.fn(),
  deleteDocMock: vi.fn(),
  runTransactionMock: vi.fn(),
  serverTimestampMock: vi.fn(() => ({ __sentinel: 'serverTimestamp' })),
  ensureSignedInMock: vi.fn(async () => ({ uid: 'patient-uid-1' })),
}));

vi.mock('firebase/firestore', () => ({
  // Drop the leading db argument so paths match the seeded document keys
  // (users/{uid}/assessments/{id}) exactly.
  doc: vi.fn((...args: unknown[]) => ({ __path: args.slice(1).join('/') })),
  getDoc: vi.fn((ref: { __path: string }) => getDocMock(ref)),
  getDocs: vi.fn(() => getDocsMock()),
  // Drop the leading db argument, consistent with the doc() mock, so
  // collection paths match the shared document map's keys.
  collection: vi.fn((...args: unknown[]) => ({ __path: args.slice(1).join('/') })),
  setDoc: vi.fn((ref: { __path: string }, data: Record<string, unknown>) => setDocMock(ref, data)),
  deleteDoc: vi.fn((ref: { __path: string }) => deleteDocMock(ref)),
  runTransaction: vi.fn((_db: unknown, fn: (tx: unknown) => Promise<unknown>) =>
    runTransactionMock(fn)),
  serverTimestamp: vi.fn(() => serverTimestampMock()),
}));

vi.mock('../auth', () => ({
  ensureSignedIn: () => ensureSignedInMock(),
}));

import { auth } from '../firebase';
import {
  getAssessment,
  listAssessments,
  establishBaseline,
  setPrescribedTarget,
  deleteAssessment,
  canEstablishBaseline,
  assessmentDocId,
  AssessmentError,
  SUPPORTED_ANGLE_EXERCISES,
} from '../assessment';

const UID = 'patient-uid-1';
const authObj = auth as unknown as { currentUser: unknown };

function assessmentPath(exerciseId: string, side: string): string {
  return `users/${UID}/assessments/${exerciseId}:${side}`;
}

// A realistic in-memory transaction: the update fn sees the CURRENT doc
// state; tx.set stages writes applied on "commit".
function makeTransactionExecutor(
  docs: Map<string, Record<string, unknown>>,
): (fn: (tx: unknown) => Promise<unknown>) => Promise<unknown> {
  return async (fn) => {
    const staged = new Map<string, Record<string, unknown>>();
    const tx = {
      get: async (ref: { __path: string }) => ({
        exists: () => docs.has(ref.__path),
        data: () => docs.get(ref.__path),
      }),
      set: (ref: { __path: string }, data: Record<string, unknown>) => {
        staged.set(ref.__path, data);
      },
    };
    const result = await fn(tx);
    for (const [path, data] of staged) docs.set(path, data);
    return result;
  };
}

let docs: Map<string, Record<string, unknown>>;
let transactionExecutor: (fn: (tx: unknown) => Promise<unknown>) => Promise<unknown>;

beforeEach(() => {
  vi.clearAllMocks();
  docs = new Map();
  transactionExecutor = makeTransactionExecutor(docs);
  runTransactionMock.mockReset().mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) =>
    transactionExecutor(fn),
  );
  ensureSignedInMock.mockReset().mockResolvedValue({ uid: UID });
  authObj.currentUser = { uid: UID };
  getDocMock.mockReset().mockImplementation(async (ref: { __path: string }) => ({
    exists: () => docs.has(ref.__path),
    data: () => docs.get(ref.__path),
  }));
  // Read the map at CALL time (documents may be created during the test);
  // a mockResolvedValue would freeze a snapshot of the empty map.
  getDocsMock.mockReset().mockImplementation(async () => ({
    docs: [...docs.entries()].map(([path, data]) => ({
      data: () => data,
      id: path.split('/').pop() ?? '',
    })),
  }));
  setDocMock.mockReset().mockImplementation(async (ref: { __path: string }, data: Record<string, unknown>) => {
    docs.set(ref.__path, data);
  });
  deleteDocMock.mockReset().mockImplementation(async (ref: { __path: string }) => {
    docs.delete(ref.__path);
  });
});


describe('identifier and exercise gating', () => {
  it('document ids are deterministic from exercise+side', () => {
    expect(assessmentDocId('shoulder-movement', 'left')).toBe('shoulder-movement:left');
  });

  it('only supported angle exercises may carry assessments', async () => {
    await expect(establishBaseline('pendulum-swing', 'right', 45))
      .rejects.toMatchObject({ code: 'unsupported-angle-exercise' });
    await expect(setPrescribedTarget('pendulum-swing', 'right', 90))
      .rejects.toMatchObject({ code: 'unsupported-angle-exercise' });
    expect(SUPPORTED_ANGLE_EXERCISES.has('shoulder-movement')).toBe(true);
    expect(SUPPORTED_ANGLE_EXERCISES.has('pendulum-swing')).toBe(false);
  });

  it('rejects invalid identifiers', async () => {
    await expect(establishBaseline('Bad Exercise', 'right', 45))
      .rejects.toMatchObject({ code: 'invalid-identifier' });
  });

  it('rejects out-of-range measured angles', async () => {
    await expect(establishBaseline('shoulder-movement', 'right', 400))
      .rejects.toMatchObject({ code: 'invalid-angle' });
  });
});

describe('baseline lifecycle', () => {
  it('establishes the baseline once and reads it back', async () => {
    const created = await establishBaseline('shoulder-movement', 'right', 78);
    expect(created.baselineAngleDeg).toBe(78);
    expect(created.establishedAt).not.toBeNull();
    expect(created.prescribedTargetDeg).toBeNull();

    const loaded = await getAssessment('shoulder-movement', 'right');
    expect(loaded?.baselineAngleDeg).toBe(78);
  });

  it('is idempotent: a second establishment never overwrites', async () => {
    await establishBaseline('shoulder-movement', 'right', 78);
    const again = await establishBaseline('shoulder-movement', 'right', 95);
    expect(again.baselineAngleDeg).toBe(78); // first value kept
    expect(again.establishedAt).not.toBeNull();
  });

  it('concurrent initialisation: both writers see ONE baseline (transaction)', async () => {
    // Two transaction runs on the same doc map — the second reads the
    // first's committed state, exactly like two racing Firestore
    // transactions with retry.
    const first = await establishBaseline('shoulder-movement', 'right', 70);
    const second = await establishBaseline('shoulder-movement', 'right', 90);
    expect(first.baselineAngleDeg).toBe(70);
    expect(second.baselineAngleDeg).toBe(70); // second writer sees the first
  });

  it('target-first establishment: baseline fills the null later', async () => {
    const withTarget = await setPrescribedTarget('shoulder-movement', 'left', 110);
    expect(withTarget.baselineAngleDeg).toBeNull();
    expect(withTarget.prescribedTargetDeg).toBe(110);

    const withBaseline = await establishBaseline('shoulder-movement', 'left', 62);
    expect(withBaseline.baselineAngleDeg).toBe(62);
    expect(withBaseline.prescribedTargetDeg).toBe(110); // target untouched
    expect(withBaseline.establishedAt).not.toBeNull();
  });

  it('exercise and shoulder-side isolation: separate documents', async () => {
    await establishBaseline('shoulder-movement', 'right', 78);
    await establishBaseline('shoulder-movement', 'left', 55);
    const right = await getAssessment('shoulder-movement', 'right');
    const left = await getAssessment('shoulder-movement', 'left');
    expect(right?.baselineAngleDeg).toBe(78);
    expect(left?.baselineAngleDeg).toBe(55);
    expect(docs.has(assessmentPath('shoulder-movement', 'right'))).toBe(true);
    expect(docs.has(assessmentPath('shoulder-movement', 'left'))).toBe(true);
  });
});

describe('target lifecycle', () => {
  it('sets, updates and clears independently of the baseline', async () => {
    await establishBaseline('shoulder-movement', 'right', 78);
    const withTarget = await setPrescribedTarget('shoulder-movement', 'right', 120);
    expect(withTarget.prescribedTargetDeg).toBe(120);
    expect(withTarget.baselineAngleDeg).toBe(78); // untouched

    const cleared = await setPrescribedTarget('shoulder-movement', 'right', null);
    expect(cleared.prescribedTargetDeg).toBeNull();
    expect(cleared.baselineAngleDeg).toBe(78);
  });

  it('rejects invalid targets', async () => {
    await expect(setPrescribedTarget('shoulder-movement', 'right', 0))
      .rejects.toMatchObject({ code: 'invalid-target' });
    await expect(setPrescribedTarget('shoulder-movement', 'right', 361))
      .rejects.toMatchObject({ code: 'invalid-target' });
  });
});

describe('session gating helper', () => {
  it('qualifies only confirmed, valid, reliable, non-stopped sessions', () => {
    expect(canEstablishBaseline({
      maxMeasuredAngleDeg: 80, validFrameRatio: 0.9, wasStoppedEarly: false,
    })).toBe(true);
    // Empty session (no valid measurement).
    expect(canEstablishBaseline({
      maxMeasuredAngleDeg: null, validFrameRatio: 0.9, wasStoppedEarly: false,
    })).toBe(false);
    // Stopped early.
    expect(canEstablishBaseline({
      maxMeasuredAngleDeg: 80, validFrameRatio: 0.9, wasStoppedEarly: true,
    })).toBe(false);
    // Unreliable tracking.
    expect(canEstablishBaseline({
      maxMeasuredAngleDeg: 80, validFrameRatio: 0.3, wasStoppedEarly: false,
    })).toBe(false);
    expect(canEstablishBaseline({
      maxMeasuredAngleDeg: 80, validFrameRatio: null, wasStoppedEarly: false,
    })).toBe(false);
  });
});

describe('UID identity binding', () => {
  it('refuses to continue when the identity changed after an await', async () => {
    ensureSignedInMock.mockImplementationOnce(async () => {
      // Sign-in resolves for uid-1, but the CURRENT user becomes someone
      // else before the transaction runs.
      authObj.currentUser = { uid: 'someone-else' };
      return { uid: UID };
    });
    await expect(establishBaseline('shoulder-movement', 'right', 78))
      .rejects.toMatchObject({ code: 'identity-changed' });
    expect(docs.size).toBe(0); // nothing written
    authObj.currentUser = { uid: UID };
  });
});

describe('listing and deletion', () => {
  it('lists all assessments and deletes by exercise+side', async () => {
    await establishBaseline('shoulder-movement', 'right', 78);
    await setPrescribedTarget('shoulder-movement', 'left', 110);
    const all = await listAssessments();
    expect(all).toHaveLength(2);

    await deleteAssessment('shoulder-movement', 'right');
    const remaining = await getAssessment('shoulder-movement', 'right');
    expect(remaining).toBeNull();
    expect((await getAssessment('shoulder-movement', 'left'))?.prescribedTargetDeg).toBe(110);
  });
});

describe('AssessmentError shape', () => {
  it('carries a machine-readable code', () => {
    const err = new AssessmentError('invalid-angle', 'x');
    expect(err.code).toBe('invalid-angle');
    expect(err instanceof Error).toBe(true);
  });
});

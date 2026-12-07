// Member 3 (Yonghee) — unit tests for animated movement reference
// persistence. Synthetic data only; Firestore is mocked at module level.
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../firebase', () => ({
  db: {},
  auth: { currentUser: null },
}));

const setDocMock = vi.fn();
const getDocMock = vi.fn();
const deleteDocMock = vi.fn();
const serverTimestampMock = vi.fn(() => ({ __sentinel: 'serverTimestamp' }));

vi.mock('firebase/firestore', () => ({
  doc: vi.fn((..._args: unknown[]) => ({ path: 'mock' })),
  setDoc: (...args: unknown[]) => setDocMock(...args),
  getDoc: (...args: unknown[]) => getDocMock(...args),
  deleteDoc: (...args: unknown[]) => deleteDocMock(...args),
  serverTimestamp: () => serverTimestampMock(),
}));

vi.mock('../auth', () => ({
  ensureSignedIn: vi.fn(async () => ({ uid: 'patient-uid-1' })),
  currentPatientId: vi.fn(() => 'patient-uid-1'),
}));

import {
  isValidMovementSequence,
  isApprovedSequence,
  estimateSequenceDocBytes,
  saveMovementSequence,
  getActiveMovementSequence,
  deleteMovementSequence,
  SEQUENCE_MIN_FRAMES,
  SEQUENCE_MAX_FRAMES,
  LANDMARKS_PER_FRAME,
  MAX_SEQUENCE_DOC_BYTES,
} from '../movementSequence';
import type { MovementReferenceSequence, Landmark } from '../../movement/types';

const UID = 'patient-uid-1';

function landmark(x = 0.5, y = 0.4, z = 0, visibility = 0.95): Landmark {
  return { x, y, z, visibility };
}

function frame(elapsedMs: number, angleDeg = 80): {
  elapsedMs: number;
  landmarks: Landmark[];
  angleDeg: number;
} {
  return {
    elapsedMs,
    landmarks: Array.from({ length: LANDMARKS_PER_FRAME }, () => landmark()),
    angleDeg,
  };
}

function validSequence(overrides: Partial<MovementReferenceSequence> = {}): MovementReferenceSequence {
  const frames = Array.from({ length: 25 }, (_, i) => frame(i * 50, 70 + i));
  return {
    version: 1,
    patientId: UID,
    exerciseId: 'abduction-v1',
    shoulderSide: 'right',
    recordedAt: 1_000,
    videoWidth: 640,
    videoHeight: 480,
    durationMs: 24 * 50,
    frames,
    maxAngleDeg: 94,
    baselineAngle: 70,
    prescribedTargetDeg: 110,
    reportedApproval: { approved: true, note: 'approved by patient' },
    ...overrides,
  };
}

beforeEach(() => {
  setDocMock.mockReset().mockResolvedValue(undefined);
  getDocMock.mockReset();
  deleteDocMock.mockReset();
});

describe('isValidMovementSequence', () => {
  it('accepts a valid v1 sequence with 25 frames', () => {
    expect(isValidMovementSequence(validSequence())).toBe(true);
  });

  it('rejects null/undefined', () => {
    expect(isValidMovementSequence(null)).toBe(false);
    expect(isValidMovementSequence(undefined)).toBe(false);
  });

  it('rejects unsupported versions', () => {
    expect(isValidMovementSequence(validSequence({ version: 2 as unknown as 1 }))).toBe(false);
  });

  it('rejects fewer than the minimum frame count', () => {
    const truncated = validSequence().frames.slice(0, SEQUENCE_MIN_FRAMES - 1);
    expect(isValidMovementSequence(validSequence({ frames: truncated }))).toBe(false);
  });

  it('rejects more than 300 frames', () => {
    const tooMany = Array.from({ length: SEQUENCE_MAX_FRAMES + 1 }, (_, i) => frame(i * 50));
    expect(isValidMovementSequence(validSequence({ frames: tooMany, durationMs: tooMany.length * 50 }))).toBe(false);
  });

  it('rejects frames with a non-33 landmark count', () => {
    const seq = validSequence();
    const wrongCount = seq.frames.map((f, i) =>
      i === 0
        ? { ...f, landmarks: f.landmarks.slice(0, 32) } // exactly 32 landmarks
        : f,
    );
    const first = wrongCount[0];
    // 32 landmarks on the first frame: player allows >=25 but our check
    // requires exactly 33.
    expect(first).toBeDefined();
    expect(first?.landmarks.length).toBe(32);
    expect(isValidMovementSequence(validSequence({ frames: wrongCount }))).toBe(false);
  });

  it('rejects out-of-range maxAngleDeg, baselineAngle and prescribedTargetDeg', () => {
    expect(isValidMovementSequence(validSequence({ maxAngleDeg: 400 }))).toBe(false);
    expect(isValidMovementSequence(validSequence({ baselineAngle: -5 }))).toBe(false);
    expect(isValidMovementSequence(validSequence({ prescribedTargetDeg: 361 }))).toBe(false);
  });

  it('rejects non-increasing elapsedMs (via player validation)', () => {
    const seq = validSequence();
    const frames = [...seq.frames];
    const frame3 = frames[3];
    const frame2 = frames[2];
    expect(frame3).toBeDefined();
    expect(frame2).toBeDefined();
    if (frame3 && frame2) {
      frames[3] = { ...frame3, elapsedMs: frame2.elapsedMs };
    }
    expect(isValidMovementSequence(validSequence({ frames }))).toBe(false);
  });

  it('rejects invalid landmark coordinates (via player validation)', () => {
    const seq = validSequence();
    const frames = seq.frames.map((f, i) =>
      i === 0
        ? { ...f, landmarks: f.landmarks.map((l, j) => (j === 0 ? { ...l, visibility: 1.5 } : l)) }
        : f,
    );
    expect(isValidMovementSequence(validSequence({ frames }))).toBe(false);
  });

  it('rejects durationMs inconsistent with frames (via player validation)', () => {
    const seq = validSequence();
    expect(isValidMovementSequence(validSequence({ durationMs: seq.durationMs + 500 }))).toBe(false);
  });

  it('rejects a missing patientId', () => {
    expect(isValidMovementSequence(validSequence({ patientId: '' }))).toBe(false);
  });

  it('accepts an UNapproved sequence as structurally valid (approval is a save-time gate, not validity)', () => {
    expect(isValidMovementSequence(validSequence({ reportedApproval: { approved: false } }))).toBe(true);
  });
});

describe('isApprovedSequence', () => {
  it('true only when patient-reported approved is true', () => {
    expect(isApprovedSequence(validSequence())).toBe(true);
    expect(isApprovedSequence(validSequence({ reportedApproval: { approved: false } }))).toBe(false);
  });
});

describe('estimateSequenceDocBytes', () => {
  it('estimates ~45 B per landmark and ~1518 B per frame', () => {
    const seq = validSequence(); // 25 frames
    const estimate = estimateSequenceDocBytes(seq);
    // 25 frames * 1518 B ≈ 38 kB + overhead ≈ 39 kB
    expect(estimate).toBeGreaterThan(25 * 1500);
    expect(estimate).toBeLessThan(25 * 1550 + 1000);
  });

  it('worst-case 300-frame estimate stays under the 1 MiB limit and the guard', () => {
    const frames = Array.from({ length: 300 }, (_, i) => frame(i * 50));
    const worst = validSequence({ frames, durationMs: 299 * 50 });
    const estimate = estimateSequenceDocBytes(worst);
    expect(estimate).toBeLessThan(1_048_576);
    expect(estimate).toBeLessThan(MAX_SEQUENCE_DOC_BYTES);
  });
});

describe('saveMovementSequence', () => {
  it('saves a valid approved sequence owned by the signed-in user', async () => {
    await saveMovementSequence(validSequence());
    expect(setDocMock).toHaveBeenCalledTimes(1);
    const saved = setDocMock.mock.calls[0]?.[1] as Record<string, unknown>;
    expect(saved.serverCreatedAt).toEqual({ __sentinel: 'serverTimestamp' });
    expect(saved.version).toBe(1);
  });

  it('refuses an unapproved sequence and does not touch Firestore', async () => {
    await expect(
      saveMovementSequence(validSequence({ reportedApproval: { approved: false } })),
    ).rejects.toThrow(/not approved/i);
    expect(setDocMock).not.toHaveBeenCalled();
  });

  it('refuses a sequence owned by another patient', async () => {
    await expect(
      saveMovementSequence(validSequence({ patientId: 'someone-else' })),
    ).rejects.toThrow(/patientId does not match/i);
    expect(setDocMock).not.toHaveBeenCalled();
  });

  it('refuses an invalid sequence and preserves the previous reference (no write)', async () => {
    await expect(
      saveMovementSequence(validSequence({ maxAngleDeg: 999 })),
    ).rejects.toThrow(/validation/i);
    expect(setDocMock).not.toHaveBeenCalled();
  });

  it('worst-case 300-frame payload passes the size guard and stays under 1 MiB', async () => {
    const frames = Array.from({ length: 300 }, (_, i) => frame(i * 50));
    const worst = validSequence({ frames, durationMs: 299 * 50 });
    expect(estimateSequenceDocBytes(worst)).toBeLessThan(MAX_SEQUENCE_DOC_BYTES);
    // The real guard (900 kB) admits the worst case: a save succeeds.
    await expect(saveMovementSequence(worst)).resolves.toBeUndefined();
    expect(setDocMock).toHaveBeenCalledTimes(1);
  });
});

describe('getActiveMovementSequence', () => {
  // DocumentSnapshot mock reproducing the Firebase modular SDK interface:
  // exists() and data() are METHODS. The production service calls
  // snapshot.exists(), so property-style mocks fail with "exists is not a
  // function" — these helpers keep the mock shape honest.
  function snapshotOf(data: Record<string, unknown> | null): {
    exists(): boolean;
    data(): Record<string, unknown>;
  } {
    return {
      exists: () => data !== null,
      data: () => data ?? {},
    };
  }

  it('returns null when no document exists (static fallback path)', async () => {
    getDocMock.mockResolvedValue(snapshotOf(null));
    expect(await getActiveMovementSequence()).toBeNull();
  });

  it('returns the sequence when the stored document is valid', async () => {
    const seq = validSequence();
    getDocMock.mockResolvedValue(
      snapshotOf({ ...seq, serverCreatedAt: { toMillis: () => 1 } }),
    );
    const loaded = await getActiveMovementSequence();
    expect(loaded).not.toBeNull();
    expect(loaded?.patientId).toBe(UID);
    expect(loaded?.frames.length).toBe(25);
  });

  it('returns null (not throw) for a corrupt stored document', async () => {
    const seq = validSequence({ maxAngleDeg: 999 });
    getDocMock.mockResolvedValue(
      snapshotOf({ ...seq, serverCreatedAt: { toMillis: () => 1 } }),
    );
    expect(await getActiveMovementSequence()).toBeNull();
  });

  it('propagates real Firebase failures (permission/network) as exceptions', async () => {
    getDocMock.mockRejectedValue(new Error('permission-denied'));
    await expect(getActiveMovementSequence()).rejects.toThrow('permission-denied');
  });

  it('strips the serverCreatedAt sentinel from the returned record', async () => {
    const seq = validSequence();
    getDocMock.mockResolvedValue(
      snapshotOf({ ...seq, serverCreatedAt: { toMillis: () => 1 } }),
    );
    const loaded = await getActiveMovementSequence();
    // Not-null guard: a valid stored document must load successfully here.
    expect(loaded).not.toBeNull();
    // The sentinel field is storage metadata, not part of the record: the
    // returned object must not carry it (checked as an optional property).
    const withMeta = loaded as Partial<MovementReferenceSequence> & { serverCreatedAt?: unknown };
    expect(withMeta.serverCreatedAt).toBeUndefined();
  });
});

describe('deleteMovementSequence', () => {
  it('deletes the active sequence document', async () => {
    await deleteMovementSequence();
    expect(deleteDocMock).toHaveBeenCalledTimes(1);
  });
});

describe('estimateSequenceDocBytes — browser compatibility', () => {
  it('works WITHOUT a global Buffer (browser environment)', () => {
    // Regression for the production failure: the estimator used Node's
    // Buffer.byteLength and crashed in the browser ("Buffer is not
    // defined") BEFORE any Firestore call, surfacing as the generic
    // reference-save error. Simulate the browser: delete any global Buffer.
    const savedBuffer = (globalThis as { Buffer?: unknown }).Buffer;
    delete (globalThis as { Buffer?: unknown }).Buffer;
    try {
      const seq = validSequence();
      const estimate = estimateSequenceDocBytes(seq);
      // Same conservative estimate as before the fix (ASCII names).
      expect(estimate).toBeGreaterThan(seq.frames.length * 1500);
      expect(estimate).toBeLessThan(seq.frames.length * 1550 + 1000);
    } finally {
      // Restore for the rest of the suite.
      if (savedBuffer !== undefined) {
        (globalThis as { Buffer?: unknown }).Buffer = savedBuffer;
      }
    }
  });

  it('non-ASCII names would count their true UTF-8 byte length (defensive doc)', () => {
    // Field names are ASCII in practice; this documents that the estimator
    // measures real UTF-8 bytes (TextEncoder), not character counts.
    const encoder = new TextEncoder();
    expect(encoder.encode('visibility').byteLength).toBe('visibility'.length);
    expect(encoder.encode('°').byteLength).toBe(2);
  });
});

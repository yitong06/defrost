import { describe, expect, it } from 'vitest';

import {
  captureReference,
  parseReference,
  reRecordReference,
  serialiseReference,
  validateReference,
  withApproval,
} from '../referenceRecording';
import { ReferencePoseRecord } from '../types';
import {
  armDownPose,
  armHorizontalPose,
  makeLandmark,
  withVisibility,
} from './helpers';

const CAPTURE_OPTIONS = {
  patientId: 'test-patient',
  shoulderSide: 'left' as const,
  baselineAngle: 40,
  prescribedTargetDeg: 45,
};

const W = 720;
const H = 1280;

function makeReference(overrides: Partial<ReferencePoseRecord> = {}): ReferencePoseRecord {
  return {
    patientId: 'test-patient',
    shoulderSide: 'left',
    landmarks: armDownPose('left'),
    videoWidth: W,
    videoHeight: H,
    referenceAngleDeg: 0,
    baselineAngle: 40,
    prescribedTargetDeg: 45,
    reportedApproval: { approved: true, note: 'approved by physio on 2 Dec' },
    recordedAt: 1700000000000,
    ...overrides,
  };
}

describe('captureReference — success path', () => {
  it('captures a valid reference with all required fields', () => {
    const result = captureReference(
      armHorizontalPose('left', 'left'),
      1700000000000,
      W,
      H,
      CAPTURE_OPTIONS,
    );
    expect(result.ok).toBe(true);
    expect(result.reason).toBeNull();
    expect(result.tracking.status).toBe('ok');
    expect(result.reference).not.toBeNull();
    const ref = result.reference!;
    expect(ref.patientId).toBe('test-patient');
    expect(ref.shoulderSide).toBe('left');
    expect(ref.videoWidth).toBe(W);
    expect(ref.videoHeight).toBe(H);
    expect(ref.referenceAngleDeg).toBeCloseTo(90, 1);
    expect(ref.baselineAngle).toBe(40);
    expect(ref.prescribedTargetDeg).toBe(45);
    expect(ref.recordedAt).toBe(1700000000000);
    expect(ref.reportedApproval.approved).toBe(false); // approval applied separately
    expect(ref.landmarks).toHaveLength(33);
  });

  it('snapshots the landmarks: later mutation cannot alter the reference', () => {
    const pose = armHorizontalPose('left', 'left');
    const result = captureReference(pose, 1000, W, H, CAPTURE_OPTIONS);
    const ref = result.reference!;
    // Mutate the live pose after capture.
    pose[11] = makeLandmark(0.99, 0.99);
    expect(ref.landmarks[11]!.x).not.toBe(0.99);
  });

  it('the recorded angle is aspect-correct on a portrait frame', () => {
    // True 45° pose on 720×1280 (same construction as the scaling tests).
    const dx = 0.2 * (H / W);
    const pose = armDownPose('left');
    pose[13] = { x: 0.5 + dx, y: 0.3 + 0.2, z: 0, visibility: 1 };
    const result = captureReference(pose, 1000, W, H, CAPTURE_OPTIONS);
    expect(result.ok).toBe(true);
    expect(result.reference!.referenceAngleDeg).toBeCloseTo(45, 1);
  });
});

describe('captureReference — rejections', () => {
  it('rejects when no person is detected', () => {
    const result = captureReference(null, 1000, W, H, CAPTURE_OPTIONS);
    expect(result.ok).toBe(false);
    expect(result.reference).toBeNull();
    expect(result.reason).toBe('no-person');
    expect(result.tracking.status).toBe('no-person');
  });

  it('rejects when landmark visibility is low', () => {
    const pose = withVisibility(armDownPose('left'), 0.2);
    const result = captureReference(pose, 1000, W, H, CAPTURE_OPTIONS);
    expect(result.ok).toBe(false);
    expect(result.reason).toBe('landmarks-not-visible');
  });

  it('rejects when required landmarks are missing (short array)', () => {
    const result = captureReference(
      [makeLandmark(0.5, 0.5)] as never,
      1000,
      W,
      H,
      CAPTURE_OPTIONS,
    );
    // Non-empty but incomplete: the gate reports invisible required
    // landmarks, and the triple extraction cannot find the triple either —
    // either way the capture is rejected.
    expect(result.ok).toBe(false);
    expect(result.reason).toBe('landmarks-not-visible');
  });

  it('rejects invalid video dimensions', () => {
    const invalidDimensions: Array<[number, number]> = [
      [0, 720],
      [720, 0],
      [-720, 1280],
      [Number.NaN, 1280],
    ];
    for (const [w, h] of invalidDimensions) {
      const result = captureReference(
        armDownPose('left'),
        1000,
        w,
        h,
        CAPTURE_OPTIONS,
      );
      expect(result.ok).toBe(false);
      expect(result.reason).toBe('invalid-dimensions');
    }
  });

  it('rejects a degenerate pose whose angle cannot be computed', () => {
    // Elbow exactly on the shoulder → zero-length vector → null angle.
    const pose = armDownPose('left');
    pose[13] = makeLandmark(pose[11]!.x, pose[11]!.y);
    const result = captureReference(pose, 1000, W, H, CAPTURE_OPTIONS);
    expect(result.ok).toBe(false);
    expect(result.reason).toBe('invalid-angle');
  });
});

describe('reRecordReference — preservation on failure', () => {
  it('returns a new valid reference on success', () => {
    const result = reRecordReference(
      armHorizontalPose('left', 'left'),
      1700009999999,
      W,
      H,
      CAPTURE_OPTIONS,
    );
    expect(result.ok).toBe(true);
    expect(result.reference!.recordedAt).toBe(1700009999999);
    expect(result.reference!.referenceAngleDeg).toBeCloseTo(90, 1);
  });

  it('a failed re-record leaves the existing reference in place', () => {
    const existing = makeReference();
    // Tracking lost during the re-record attempt: ok=false and the caller
    // keeps `existing` untouched.
    const result = reRecordReference(
      null,
      1700009999999,
      W,
      H,
      CAPTURE_OPTIONS,
    );
    expect(result.ok).toBe(false);
    expect(result.reference).toBeNull();
    // The caller keeps `existing`: verify it is still valid and unchanged.
    expect(validateReference(existing)).toBe(true);
    expect(existing.referenceAngleDeg).toBe(0);
    expect(existing.landmarks).toHaveLength(33);
  });

  it('the existing reference object is never mutated by a re-record', () => {
    const existing = makeReference();
    const before = JSON.stringify(existing);
    reRecordReference(armDownPose('left'), 2000, W, H, CAPTURE_OPTIONS);
    reRecordReference(null, 3000, W, H, CAPTURE_OPTIONS);
    expect(JSON.stringify(existing)).toBe(before);
  });
});

describe('withApproval', () => {
  it('returns a new record with approval applied; input unchanged', () => {
    const captured = captureReference(
      armDownPose('left'),
      1000,
      W,
      H,
      CAPTURE_OPTIONS,
    ).reference!;
    expect(captured.reportedApproval.approved).toBe(false);
    const approved = withApproval(captured, {
      approved: true,
      note: 'approved 2 Dec',
    });
    expect(approved.reportedApproval.approved).toBe(true);
    expect(approved.reportedApproval.note).toBe('approved 2 Dec');
    // Input not mutated.
    expect(captured.reportedApproval.approved).toBe(false);
  });
});

describe('validateReference / serialisation round-trip', () => {
  it('validates a complete reference', () => {
    expect(validateReference(makeReference())).toBe(true);
  });

  it('rejects null, short landmarks, invalid dimensions and NaN angles', () => {
    expect(validateReference(null)).toBe(false);
    expect(
      validateReference(makeReference({ landmarks: armDownPose('left').slice(0, 10) })),
    ).toBe(false);
    expect(validateReference(makeReference({ videoWidth: 0 }))).toBe(false);
    expect(
      validateReference(makeReference({ referenceAngleDeg: Number.NaN })),
    ).toBe(false);
    expect(validateReference(makeReference({ baselineAngle: Number.NaN }))).toBe(false);
    expect(
      validateReference(makeReference({ prescribedTargetDeg: Number.NaN })),
    ).toBe(false);
    expect(
      validateReference(
        makeReference({
          landmarks: armDownPose('left').map((l, i) =>
            i === 13 ? { ...l, x: Number.NaN } : l,
          ),
        }),
      ),
    ).toBe(false);
  });

  it('regression (L-1): invalid shoulderSide values are rejected', () => {
    expect(
      validateReference(makeReference({ shoulderSide: 'up' as never })),
    ).toBe(false);
    expect(
      validateReference(makeReference({ shoulderSide: undefined as never })),
    ).toBe(false);
    expect(validateReference(makeReference({ shoulderSide: 'left' }))).toBe(true);
    expect(validateReference(makeReference({ shoulderSide: 'right' }))).toBe(true);
  });

  it('regression (L-1): parseReference rejects a corrupted shoulderSide', () => {
    const json = JSON.stringify({ ...makeReference(), shoulderSide: 'sideways' });
    expect(parseReference(json)).toBeNull();
  });

  it('serialises to JSON and parses back losslessly', () => {
    const ref = makeReference();
    const json = serialiseReference(ref);
    const parsed = parseReference(json);
    expect(parsed).not.toBeNull();
    expect(parsed!.referenceAngleDeg).toBe(ref.referenceAngleDeg);
    expect(parsed!.landmarks.length).toBe(33);
    expect(parsed!.reportedApproval.note).toBe(ref.reportedApproval.note);
  });

  it('parseReference rejects corrupted JSON and invalid payloads', () => {
    expect(parseReference('not json at all')).toBeNull();
    expect(parseReference('{}')).toBeNull();
    expect(parseReference('null')).toBeNull();
    expect(
      parseReference(JSON.stringify({ shoulderSide: 'left' })),
    ).toBeNull();
  });
});

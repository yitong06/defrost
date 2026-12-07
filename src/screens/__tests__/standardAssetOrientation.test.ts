// Member 1 (Yi Tong) — asset-evidence regression for the standard
// exercise demo mirroring decision. Requirement: the anatomical shoulder
// of each standard asset must be established from the ACTUAL asset, not
// guessed from screen coordinates, and the display-mirroring logic must
// stay consistent with that evidence and with the reference gates.
//
// These tests read the shipped registry and landmark JSON directly, so a
// future standard clip recorded on the LEFT shoulder (or a changed
// registry entry) fails loudly here instead of silently mis-mirroring.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { gateAnimatedReference } from '../../movement/referenceGating';
import type { MovementReferenceSequence, ShoulderSide } from '../../movement/types';
import { DEFAULT_DEMO_VIDEO, shouldMirrorDemoVideo } from '../CameraScreen';

const REGISTRY = JSON.parse(
  readFileSync('public/exercises/index.json', 'utf8'),
) as Array<{ exerciseId: string; videoPath: string; landmarksPath: string; shoulderSide: ShoulderSide }>;

const LANDMARKS: MovementReferenceSequence = JSON.parse(
  readFileSync('public/exercises/pendulum-swing-landmarks.json', 'utf8'),
);

/** Movement amplitude of one wrist across the sequence (x + y spread). */
function wristTravel(wristIndex: number): number {
  const xs = LANDMARKS.frames.map((f) => f.landmarks[wristIndex]!.x);
  const ys = LANDMARKS.frames.map((f) => f.landmarks[wristIndex]!.y);
  const spread = (v: number[]) => Math.max(...v) - Math.min(...v);
  return spread(xs) + spread(ys);
}

// MediaPipe landmark indices: 15 = left wrist, 16 = right wrist.
const LEFT_WRIST = 15;
const RIGHT_WRIST = 16;

describe('standard asset shoulder orientation — evidence from the shipped asset', () => {
  it('the registry declares exactly the exercises with shipped landmark assets', () => {
    expect(REGISTRY.length).toBeGreaterThanOrEqual(1);
    expect(REGISTRY[0]!.exerciseId).toBe('pendulum-swing');
  });

  it('the shipped sequence metadata agrees with the registry entry', () => {
    const entry = REGISTRY.find((e) => e.exerciseId === LANDMARKS.exerciseId);
    expect(entry).toBeDefined();
    expect(LANDMARKS.shoulderSide).toBe(entry!.shoulderSide);
    // Approval shipped with the asset: the standard reference gates
    // (approval-true by construction) rely on it.
    expect(LANDMARKS.reportedApproval.approved).toBe(true);
  });

  it('the MOVING arm confirms the declared anatomical shoulder (not a guess)', () => {
    // The declared side must be the side whose wrist/elbow actually
    // carries the swing in the landmark data. Movement amplitude is
    // measured from the frames themselves; a re-recorded clip with the
    // subject working the other arm (without updating the metadata)
    // fails here.
    const leftTravel = wristTravel(LEFT_WRIST);
    const rightTravel = wristTravel(RIGHT_WRIST);
    const dominant: ShoulderSide = rightTravel > leftTravel ? 'right' : 'left';
    expect(dominant).toBe(LANDMARKS.shoulderSide);
    // And the swing must be unambiguous, not near-equal noise.
    expect(Math.abs(rightTravel - leftTravel)).toBeGreaterThan(0.02);
  });

  it('the facing direction is consistent (subject faces the camera)', () => {
    // With the subject facing the camera, their RIGHT shoulder appears at
    // SMALLER image x than the left. If a future clip is recorded from
    // behind, the display-mirroring rationale changes and this test flags
    // it for review rather than silently flipping.
    const first = LANDMARKS.frames[0]!.landmarks;
    const rightShoulderX = first[12]!.x;
    const leftShoulderX = first[11]!.x;
    if (LANDMARKS.shoulderSide === 'right') {
      expect(rightShoulderX).toBeLessThan(leftShoulderX);
    } else {
      expect(rightShoulderX).toBeGreaterThan(leftShoulderX);
    }
  });
});

describe('mirroring decision — consistency with the asset and the gates', () => {
  it('mirrors exactly when the session works the shoulder opposite the asset', () => {
    const assetSide = LANDMARKS.shoulderSide;
    expect(shouldMirrorDemoVideo(assetSide)).toBe(false);
    expect(shouldMirrorDemoVideo(assetSide === 'right' ? 'left' : 'right')).toBe(true);
  });

  it('the standard demo path points at the registry video (no drift)', () => {
    const entry = REGISTRY.find((e) => e.exerciseId === LANDMARKS.exerciseId);
    expect(DEFAULT_DEMO_VIDEO).toBe(entry!.videoPath);
  });

  it('video orientation and the gated animated reference agree for BOTH session sides', () => {
    // The standard sequence is the session ghost via gateAnimatedReference.
    // For the MATCHING side the gate activates AND the video stays
    // unmirrored (original orientation). For the OPPOSITE side the gate
    // rejects (shoulder-mismatch) — there is no ghost and no angle card,
    // so only the mirrored demo video represents the exercise. The
    // invariant under test: video orientation, standard reference and
    // selected anatomical shoulder never disagree.
    for (const sessionSide of ['left', 'right'] as const) {
      const gate = gateAnimatedReference(LANDMARKS, {
        exerciseId: LANDMARKS.exerciseId,
        shoulderSide: sessionSide,
      });
      const mirrored = shouldMirrorDemoVideo(sessionSide);
      if (sessionSide === LANDMARKS.shoulderSide) {
        expect(gate.active).toBe(true);
        expect(mirrored).toBe(false);
      } else {
        expect(gate.active).toBe(false);
        if (!gate.active) expect(gate.reason).toBe('shoulder-mismatch');
        expect(mirrored).toBe(true);
      }
    }
  });

  it('mirroring never leaks into landmark data (display-only contract)', () => {
    // The decision function must not mutate or depend on any sequence
    // data: calling it must leave the shipped asset unchanged.
    const before = JSON.stringify(LANDMARKS.frames[0]!.landmarks[16]);
    shouldMirrorDemoVideo('left');
    shouldMirrorDemoVideo('right');
    expect(JSON.stringify(LANDMARKS.frames[0]!.landmarks[16])).toBe(before);
  });
});

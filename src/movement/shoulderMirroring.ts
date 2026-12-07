/**
 * Standard exercise shoulder mirroring (display-space only).
 *
 * A standard exercise clip demonstrates ONE anatomical shoulder (verified
 * from its precomputed landmark sequence — see the registry). When the
 * patient practises on the opposite shoulder, the demonstration video is
 * CSS-mirrored and the ghost overlay must follow so the moving arm
 * appears on the patient's working side.
 *
 * The flip is a DISPLAY mirror in landmark coordinate space: every
 * landmark's x is reflected (x → 1 - x), exactly what a horizontal video
 * mirror does to the underlying pixel grid. Landmark IDENTITY is never
 * touched — no left/right index swapping — because mirroring an image
 * does not relabel anatomy: the sequence's right-arm landmarks remain the
 * right arm; they simply render on the other side of the mirrored frame.
 *
 * Applies ONLY to standard exercise sequences (synthetic, re-fetchable).
 * Personal references are never mirrored anywhere — they keep their
 * recorded side.
 */

import type { Landmark, MovementReferenceSequence } from './types';

/** Reflect a landmark list horizontally (normalised x → 1 - x). */
export function mirrorLandmarks(landmarks: Landmark[]): Landmark[] {
  return landmarks.map((l) => ({ ...l, x: 1 - l.x }));
}

/**
 * A view of a standard sequence mirrored for the opposite practice
 * shoulder. Pure in-memory transformation of a re-fetchable standard
 * asset: the stored JSON is never modified, and the angle math is
 * untouched (the shoulder triple is extracted by identity, and a
 * horizontal mirror preserves the arm's elevation angle).
 */
export function mirrorStandardSequence(
  sequence: MovementReferenceSequence,
  practiceSide: 'left' | 'right',
): MovementReferenceSequence {
  return {
    ...sequence,
    shoulderSide: practiceSide,
    frames: sequence.frames.map((frame) => ({
      ...frame,
      landmarks: mirrorLandmarks(frame.landmarks),
    })),
  };
}

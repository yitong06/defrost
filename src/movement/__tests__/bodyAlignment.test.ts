import { describe, expect, it } from 'vitest';

import {
  computeTorsoGeometry,
  torsoInclinationDeg,
  shoulderElevationFraction,
  shoulderLineInclinationDeg,
  compareReferenceAlignment,
  AlignmentObservationFilter,
  BodyAlignmentAnalyzer,
  DEFAULT_ALIGNMENT_CONFIG,
} from '../bodyAlignment';
import { POSE_LANDMARKS, ReferencePoseRecord, Landmark } from '../types';
import { makeLandmark } from './helpers';

const W = 720;
const H = 1280;

/** Upright torso: shoulders level, hips level, torso vertical. */
function uprightPose(): Landmark[] {
  const pose = new Array(33).fill(null).map(() => makeLandmark(0.5, 0.5, 0));
  pose[POSE_LANDMARKS.leftShoulder] = makeLandmark(0.55, 0.3);
  pose[POSE_LANDMARKS.rightShoulder] = makeLandmark(0.45, 0.3);
  pose[POSE_LANDMARKS.leftHip] = makeLandmark(0.55, 0.7);
  pose[POSE_LANDMARKS.rightHip] = makeLandmark(0.45, 0.7);
  return pose;
}

function makeReference(landmarks: Landmark[]): ReferencePoseRecord {
  return {
    patientId: 'p',
    shoulderSide: 'left',
    landmarks,
    videoWidth: W,
    videoHeight: H,
    referenceAngleDeg: 45,
    baselineAngle: 40,
    prescribedTargetDeg: 45,
    reportedApproval: { approved: true },
    recordedAt: 1,
  };
}

describe('computeTorsoGeometry', () => {
  it('computes aspect-correct midpoints and lengths for an upright torso', () => {
    const g = computeTorsoGeometry(uprightPose(), W, H)!;
    expect(g).not.toBeNull();
    // Midpoints: x = 0.5*720 = 360; shoulders y = 0.3*1280 = 384;
    // hips y = 0.7*1280 = 896.
    expect(g.midShoulder.x).toBeCloseTo(360, 5);
    expect(g.midShoulder.y).toBeCloseTo(384, 5);
    expect(g.midHip.y).toBeCloseTo(896, 5);
    // Torso length: 512 px.
    expect(g.torsoLengthPx).toBeCloseTo(512, 0);
    // Shoulder width: 0.1 * 720 = 72 px.
    expect(g.shoulderWidthPx).toBeCloseTo(72, 0);
  });

  it('returns null for missing landmarks or short arrays', () => {
    expect(computeTorsoGeometry(null, W, H)).toBeNull();
    expect(computeTorsoGeometry(uprightPose().slice(0, 10), W, H)).toBeNull();
  });

  it('returns null for low-visibility landmarks', () => {
    const pose = uprightPose();
    pose[POSE_LANDMARKS.leftShoulder]!.visibility = 0.1;
    expect(computeTorsoGeometry(pose, W, H)).toBeNull();
  });

  it('returns null for invalid dimensions', () => {
    expect(computeTorsoGeometry(uprightPose(), 0, H)).toBeNull();
    expect(computeTorsoGeometry(uprightPose(), Number.NaN, H)).toBeNull();
  });

  it('returns null for degenerate geometry (coincident points)', () => {
    const pose = uprightPose();
    // Shoulders and hips all at the same point → zero torso length.
    pose[POSE_LANDMARKS.leftShoulder] = makeLandmark(0.5, 0.3);
    pose[POSE_LANDMARKS.rightShoulder] = makeLandmark(0.5, 0.3);
    pose[POSE_LANDMARKS.leftHip] = makeLandmark(0.5, 0.3);
    pose[POSE_LANDMARKS.rightHip] = makeLandmark(0.5, 0.3);
    expect(computeTorsoGeometry(pose, W, H)).toBeNull();
  });
});

describe('torsoInclinationDeg', () => {
  it('upright torso → ~0° inclination', () => {
    const g = computeTorsoGeometry(uprightPose(), W, H)!;
    expect(torsoInclinationDeg(g)).toBeCloseTo(0, 5);
  });

  it('leaning left and right produce the same magnitude (direction not reported)', () => {
    const leanLeft = uprightPose();
    // Shift shoulders right by 100 px (0.139 normalised) → torso leans.
    leanLeft[POSE_LANDMARKS.leftShoulder] = makeLandmark(0.55 + 100 / W, 0.3);
    leanLeft[POSE_LANDMARKS.rightShoulder] = makeLandmark(0.45 + 100 / W, 0.3);
    const leanRight = uprightPose();
    leanRight[POSE_LANDMARKS.leftShoulder] = makeLandmark(0.55 - 100 / W, 0.3);
    leanRight[POSE_LANDMARKS.rightShoulder] = makeLandmark(0.45 - 100 / W, 0.3);
    const left = torsoInclinationDeg(computeTorsoGeometry(leanLeft, W, H)!);
    const right = torsoInclinationDeg(computeTorsoGeometry(leanRight, W, H)!);
    expect(left).toBeCloseTo(11, 0); // atan2(100, 512) ≈ 11°
    expect(right).toBeCloseTo(left, 5); // mirroring-symmetric magnitude
  });

  it('aspect-ratio correction: the same physical lean in landscape is detected', () => {
    // 100 px lean on portrait 720×1280 vs landscape 1280×720: the
    // normalised offset differs (0.139 vs 0.078) but pixel-space geometry
    // is the same when expressed consistently.
    const poseP = uprightPose();
    poseP[POSE_LANDMARKS.leftShoulder] = makeLandmark(0.55 + 100 / W, 0.3);
    poseP[POSE_LANDMARKS.rightShoulder] = makeLandmark(0.45 + 100 / W, 0.3);
    const poseL = uprightPose();
    // Landscape pose with the SAME lean-to-torso ratio: torso length in
    // this landscape construction is 288 px, so the lean must be
    // 100 * 288/512 px for the same inclination.
    const leanL = 100 * (288 / 512);
    const setL = (idx: number, px: number, py: number) => {
      poseL[idx] = makeLandmark(px / 1280, py / 720);
    };
    setL(POSE_LANDMARKS.leftShoulder, 360 + 36 + leanL, 216);
    setL(POSE_LANDMARKS.rightShoulder, 360 - 36 + leanL, 216);
    setL(POSE_LANDMARKS.leftHip, 360 + 36, 504);
    setL(POSE_LANDMARKS.rightHip, 360 - 36, 504);
    const inclP = torsoInclinationDeg(computeTorsoGeometry(poseP, W, H)!);
    const inclL = torsoInclinationDeg(computeTorsoGeometry(poseL, 1280, 720)!);
    expect(inclL).toBeCloseTo(inclP, 1); // same physical lean-to-torso ratio
  });
});

describe('shoulderElevationFraction', () => {
  it('level shoulders → ~0', () => {
    expect(shoulderElevationFraction(uprightPose(), W, H)).toBeCloseTo(0, 5);
  });

  it('left shoulder higher → positive fraction normalised by shoulder width', () => {
    const pose = uprightPose();
    // Left shoulder 36 px higher (0.028 normalised y) — width 72 px → 0.5.
    pose[POSE_LANDMARKS.leftShoulder] = makeLandmark(0.55, 0.3 - 36 / H);
    expect(shoulderElevationFraction(pose, W, H)).toBeCloseTo(0.5, 2);
  });

  it('right shoulder higher → negative fraction', () => {
    const pose = uprightPose();
    pose[POSE_LANDMARKS.rightShoulder] = makeLandmark(0.45, 0.3 - 36 / H);
    expect(shoulderElevationFraction(pose, W, H)).toBeCloseTo(-0.5, 2);
  });

  it('fraction is normalised by shoulder width (scale relationship pinned)', () => {
    // Same shape twice the size → same fraction (normalised by width).
    const small = uprightPose();
    const big = uprightPose();
    const scale = (l: Landmark) => ({ ...l, x: 0.5 + (l.x - 0.5) * 2, y: 0.3 + (l.y - 0.3) * 2 });
    big[POSE_LANDMARKS.leftShoulder] = scale(small[POSE_LANDMARKS.leftShoulder]!);
    big[POSE_LANDMARKS.rightShoulder] = scale(small[POSE_LANDMARKS.rightShoulder]!);
    big[POSE_LANDMARKS.leftShoulder]!.y -= 36 / H; // same absolute offset
    const fSmall = (() => {
      const p = uprightPose();
      p[POSE_LANDMARKS.leftShoulder]!.y -= 36 / H;
      return shoulderElevationFraction(p, W, H);
    })();
    const fBig = shoulderElevationFraction(big, W, H);
    // Width doubles, offset constant → fraction halves: the FRACTION is
    // the scale-invariant measure (offset alone would not be).
    expect(fBig).toBeCloseTo(fSmall! / 2, 2);
    expect(fBig).not.toBeNull();
  });

  it('null for missing or invisible shoulders', () => {
    expect(shoulderElevationFraction(null, W, H)).toBeNull();
    const pose = uprightPose();
    pose[POSE_LANDMARKS.rightShoulder]!.visibility = 0.1;
    expect(shoulderElevationFraction(pose, W, H)).toBeNull();
  });
});

describe('shoulderLineInclinationDeg', () => {
  it('level shoulders → 0°', () => {
    expect(shoulderLineInclinationDeg(uprightPose(), W, H)).toBeCloseTo(0, 5);
  });

  it('one shoulder higher → inclination from horizontal', () => {
    const pose = uprightPose();
    // Left 36 px up, width 72 px → atan(36/72) = 26.57°.
    pose[POSE_LANDMARKS.leftShoulder] = makeLandmark(0.55, 0.3 - 36 / H);
    expect(shoulderLineInclinationDeg(pose, W, H)).toBeCloseTo(26.57, 1);
  });
});

describe('compareReferenceAlignment (personalised, phase-guarded)', () => {
  it('returns null differences when the current angle is unavailable', () => {
    const result = compareReferenceAlignment({
      currentLandmarks: uprightPose(),
      reference: makeReference(uprightPose()),
      currentAngleDeg: null,
      videoWidth: W,
      videoHeight: H,
    });
    expect(result.inclinationDifferenceDeg).toBeNull();
    expect(result.elevationDifferenceFraction).toBeNull();
  });

  it('phase guard: a different movement phase returns null, not a false difference', () => {
    // Reference at 45°, current angle 80°: NOT comparable.
    const result = compareReferenceAlignment({
      currentLandmarks: uprightPose(),
      reference: makeReference(uprightPose()),
      currentAngleDeg: 80,
      videoWidth: W,
      videoHeight: H,
    });
    expect(result.inclinationDifferenceDeg).toBeNull();
    expect(result.elevationDifferenceFraction).toBeNull();
  });

  it('comparable phase: same alignment → ~zero differences', () => {
    const result = compareReferenceAlignment({
      currentLandmarks: uprightPose(),
      reference: makeReference(uprightPose()),
      currentAngleDeg: 45,
      videoWidth: W,
      videoHeight: H,
    });
    expect(result.inclinationDifferenceDeg).toBeCloseTo(0, 5);
    expect(result.elevationDifferenceFraction).toBeCloseTo(0, 5);
  });

  it('comparable phase with a real shoulder difference reports it', () => {
    const current = uprightPose();
    // Left shoulder 30 px higher (0.417 of the 72 px width).
    current[POSE_LANDMARKS.leftShoulder] = makeLandmark(0.55, 0.3 - 30 / H);
    const result = compareReferenceAlignment({
      currentLandmarks: current,
      reference: makeReference(uprightPose()),
      currentAngleDeg: 45,
      videoWidth: W,
      videoHeight: H,
    });
    expect(result.elevationDifferenceFraction).not.toBeNull();
    expect(Math.abs(result.elevationDifferenceFraction!)).toBeGreaterThan(0.3);
  });
});

describe('AlignmentObservationFilter (persistence)', () => {
  it('an observation must persist before publication; unavailable publishes immediately', () => {
    const f = new AlignmentObservationFilter(500);
    // Aligned must persist 500 ms…
    expect(f.update('aligned', 1000)).toBe('unavailable');
    expect(f.update('aligned', 1400)).toBe('unavailable');
    expect(f.update('aligned', 1500)).toBe('aligned');
    // …but unavailable is honest IMMEDIATELY.
    expect(f.update('unavailable', 1600)).toBe('unavailable');
  });

  it('single-frame differences do not publish', () => {
    const f = new AlignmentObservationFilter(500);
    f.update('aligned', 1000);
    f.update('aligned', 1500);
    expect(f.update('torso-inclined', 1600)).toBe('aligned'); // 1 frame
    expect(f.update('aligned', 1700)).toBe('aligned');
  });
});

describe('regression (review checkpoint): persistence requires continuity', () => {
  it('a camera freeze cannot qualify an observation via elapsed time alone', () => {
    // The reported hole: candidate 'torso-inclined' seen for ONE frame,
    // then a 5 s freeze (no observations), then ONE more 'torso-inclined'
    // frame. Wall-clock time spans the persistence window, but the
    // observations are NOT continuous — the interruption must reset the
    // candidate.
    const f = new AlignmentObservationFilter(500);
    expect(f.update('aligned', 1000)).toBe('unavailable');
    expect(f.update('aligned', 1500)).toBe('aligned');
    // One inclined frame, then a freeze (modelled by an 'unavailable'
    // observation — the pipeline emits exactly this on tracking loss)…
    expect(f.update('torso-inclined', 1600)).toBe('aligned');
    expect(f.update('unavailable', 1700)).toBe('unavailable'); // freeze
    // …5 s later one more inclined frame: must NOT publish immediately.
    expect(f.update('torso-inclined', 6700)).toBe('unavailable');
    // Sustained post-freeze observations DO qualify in the normal way.
    expect(f.update('torso-inclined', 6800)).toBe('unavailable');
    expect(f.update('torso-inclined', 6900)).toBe('unavailable');
    expect(f.update('torso-inclined', 7300)).toBe('torso-inclined');
  });

  it('unavailable interrupts the candidate immediately (honesty)', () => {
    const f = new AlignmentObservationFilter(500);
    f.update('aligned', 1000);
    f.update('aligned', 1500);
    expect(f.update('unavailable', 1600)).toBe('unavailable');
    expect(f.current).toBe('unavailable');
  });

  it('regression (final checkpoint): complete freeze with NO observations cannot satisfy persistence', () => {
    // The confirmed hole: a complete camera freeze emits NOTHING (no
    // update() calls, no 'unavailable' observation). A pre-freeze
    // candidate plus one post-freeze frame of the SAME id must NOT
    // publish from elapsed wall-clock time alone — the gap resets the
    // candidate's persistence window.
    const f = new AlignmentObservationFilter(500);
    expect(f.update('aligned', 1000)).toBe('unavailable');
    expect(f.update('aligned', 1500)).toBe('aligned'); // qualified
    // One inclined frame (candidate starts)…
    f.update('torso-inclined', 1600);
    // COMPLETE freeze: no update() calls for 10 seconds.
    // One post-freeze inclined frame: the 10 s gap must reset the
    // candidate window, so this single frame cannot publish.
    expect(f.update('torso-inclined', 11600)).toBe('aligned');
    // Sustained post-freeze observations qualify normally.
    expect(f.update('torso-inclined', 11700)).toBe('aligned');
    expect(f.update('torso-inclined', 11800)).toBe('aligned');
    expect(f.update('torso-inclined', 12200)).toBe('torso-inclined');
  });

  it('a gap within the tolerance preserves the candidate window', () => {
    const f = new AlignmentObservationFilter(500);
    expect(f.update('aligned', 1000)).toBe('unavailable');
    expect(f.update('aligned', 1500)).toBe('aligned');
    // 600 ms between updates (within the 1000 ms gap tolerance):
    // continuity is preserved; persistence accumulates normally.
    f.update('torso-inclined', 2100);
    expect(f.update('torso-inclined', 2200)).toBe('aligned');
    expect(f.update('torso-inclined', 2700)).toBe('torso-inclined'); // 600+600=1200ms window
  });

  it('stale (backwards) timestamps do not corrupt the gap tracking', () => {
    const f = new AlignmentObservationFilter(500);
    f.update('aligned', 1000);
    f.update('aligned', 1500);
    // A backwards timestamp: not a gap; ignored for continuity purposes.
    f.update('aligned', 1200);
    expect(f.current).toBe('aligned');
  });

  it('the analyzer pipeline reports unavailable during a camera freeze (no landmarks)', () => {
    const a = new BodyAlignmentAnalyzer();
    let now = 1000;
    // Real frames, then a freeze: the loop emits nothing; when it resumes
    // with missing landmarks the observation is immediately unavailable.
    a.analyse({ landmarks: uprightPose(), videoWidth: W, videoHeight: H, currentAngleDeg: 45, now });
    const r = a.analyse({ landmarks: null, videoWidth: W, videoHeight: H, currentAngleDeg: null, now: now + 6000 });
    expect(r.id).toBe('unavailable');
    expect(r.available).toBe(false);
  });
});

describe('BodyAlignmentAnalyzer (pipeline)', () => {
  it('upright torso with no reference reports aligned after persistence', () => {
    const a = new BodyAlignmentAnalyzer();
    let now = 1000;
    let last = a.analyse({ landmarks: uprightPose(), videoWidth: W, videoHeight: H, currentAngleDeg: 45, now });
    for (let i = 0; i < 6; i++) {
      last = a.analyse({ landmarks: uprightPose(), videoWidth: W, videoHeight: H, currentAngleDeg: 45, now: (now += 100) });
    }
    expect(last.id).toBe('aligned');
    expect(last.available).toBe(true);
    expect(last.torsoInclinationDeg).toBeCloseTo(0, 5);
  });

  it('missing landmarks → unavailable immediately with null metrics', () => {
    const a = new BodyAlignmentAnalyzer();
    const r = a.analyse({ landmarks: null, videoWidth: W, videoHeight: H, currentAngleDeg: 45, now: 1000 });
    expect(r.id).toBe('unavailable');
    expect(r.available).toBe(false);
    expect(r.torsoInclinationDeg).toBeNull();
  });

  it('observable torso lean is reported only after persistence', () => {
    const a = new BodyAlignmentAnalyzer();
    const leaning = uprightPose();
    leaning[POSE_LANDMARKS.leftShoulder] = makeLandmark(0.55 + 200 / W, 0.3);
    leaning[POSE_LANDMARKS.rightShoulder] = makeLandmark(0.45 + 200 / W, 0.3);
    let now = 1000;
    let last = a.analyse({ landmarks: leaning, videoWidth: W, videoHeight: H, currentAngleDeg: 45, now });
    expect(last.id).toBe('unavailable'); // not yet persisted
    for (let i = 0; i < 6; i++) {
      last = a.analyse({ landmarks: leaning, videoWidth: W, videoHeight: H, currentAngleDeg: 45, now: (now += 100) });
    }
    expect(last.id).toBe('torso-inclined');
    expect(last.torsoInclinationDeg!).toBeGreaterThan(10);
  });

  it('reference difference is reported at a comparable phase but not at another', () => {
    const reference = makeReference(uprightPose());
    const a = new BodyAlignmentAnalyzer({}, reference);
    const current = uprightPose();
    // Left shoulder higher by 10 px: fraction 10/72 ≈ 0.14 — below the
    // ABSOLUTE threshold (0.18) but above the reference threshold (0.12),
    // so the reference comparison branch is exercised.
    current[POSE_LANDMARKS.leftShoulder] = makeLandmark(0.55, 0.3 - 10 / H);
    let now = 1000;
    let last = a.analyse({ landmarks: current, videoWidth: W, videoHeight: H, currentAngleDeg: 45, now });
    for (let i = 0; i < 6; i++) {
      last = a.analyse({ landmarks: current, videoWidth: W, videoHeight: H, currentAngleDeg: 45, now: (now += 100) });
    }
    expect(last.id).toBe('reference-shoulder-difference');
    // Same body, DIFFERENT movement phase → phase guard suppresses the
    // reference comparison (no false "difference" label).
    const a2 = new BodyAlignmentAnalyzer({}, reference);
    let last2 = a2.analyse({ landmarks: current, videoWidth: W, videoHeight: H, currentAngleDeg: 85, now: 1000 });
    for (let i = 0; i < 6; i++) {
      last2 = a2.analyse({ landmarks: current, videoWidth: W, videoHeight: H, currentAngleDeg: 85, now: (now += 100) });
    }
    expect(last2.id).not.toBe('reference-shoulder-difference');
  });
});

describe('configuration sanity', () => {
  it('defaults are experimental but conservative', () => {
    expect(DEFAULT_ALIGNMENT_CONFIG.torsoInclinationThresholdDeg).toBeGreaterThanOrEqual(8);
    expect(DEFAULT_ALIGNMENT_CONFIG.shoulderElevationThresholdFraction).toBeGreaterThanOrEqual(0.1);
    expect(DEFAULT_ALIGNMENT_CONFIG.persistenceMs).toBeGreaterThanOrEqual(300);
  });
});

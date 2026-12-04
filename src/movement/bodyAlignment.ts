/**
 * Experimental body alignment analysis (Member 1, Phase 2 — isolated).
 *
 * Observable alignment differences from MediaPipe landmarks, using
 * aspect-ratio-correct pixel-space geometry and normalisation by torso
 * dimensions (never absolute pixel distances). Neutral observations
 * only — this module NEVER classifies movement as medically correct or
 * incorrect and never prescribes corrections.
 *
 * All thresholds are EXPERIMENTAL ENGINEERING PARAMETERS requiring
 * real-world validation; natural individual asymmetry is expected and
 * the personalised reference comparison is phase-guarded (comparisons
 * only run at comparable movement positions).
 */

import {
  Landmark,
  landmarkVisibilityScore,
  POSE_LANDMARKS,
  ReferencePoseRecord,
  ShoulderSide,
} from './types';

export interface AlignmentPoint {
  x: number;
  y: number;
}

/** Torso geometry in aspect-correct pixel space. */
export interface TorsoGeometry {
  /** Midpoint of both shoulders (px). */
  midShoulder: AlignmentPoint;
  /** Midpoint of both hips (px). */
  midHip: AlignmentPoint;
  /** Torso length (px): mid-shoulder to mid-hip. */
  torsoLengthPx: number;
  /** Shoulder width (px). */
  shoulderWidthPx: number;
}

export interface AlignmentConfig {
  /**
   * Torso inclination threshold (deg from vertical, NORMALISED by aspect
   * correction): beyond this an observable inclination is reported.
   * EXPERIMENTAL — natural standing sway is typically a few degrees.
   */
  torsoInclinationThresholdDeg: number;
  /**
   * Shoulder elevation difference threshold, as a FRACTION of shoulder
   * width (dimensionless, scale-invariant): one shoulder higher than
   * the other by more than this fraction reports an observable
   * difference. EXPERIMENTAL — accounts for natural asymmetry.
   */
  shoulderElevationThresholdFraction: number;
  /**
   * Reference-relative shoulder-line inclination difference threshold
   * (deg): current minus reference inclination beyond this reports an
   * observable difference. EXPERIMENTAL.
   */
  referenceInclinationThresholdDeg: number;
  /**
   * Reference-relative elevation-difference change threshold (fraction
   * of shoulder width). EXPERIMENTAL.
   */
  referenceElevationThresholdFraction: number;
  /**
   * Time-based persistence (ms): an observation must hold this long
   * before being reported (prevents single-frame feedback).
   */
  persistenceMs: number;
  /** Landmark visibility gate for all alignment inputs. */
  visibilityThreshold: number;
}

export const DEFAULT_ALIGNMENT_CONFIG: AlignmentConfig = {
  torsoInclinationThresholdDeg: 10,
  shoulderElevationThresholdFraction: 0.18,
  referenceInclinationThresholdDeg: 6,
  referenceElevationThresholdFraction: 0.12,
  persistenceMs: 500,
  visibilityThreshold: 0.5,
};

export type AlignmentObservationId =
  | 'aligned'
  | 'torso-inclined'
  | 'shoulder-elevation-difference'
  | 'reference-shoulder-difference'
  | 'unavailable';

export interface AlignmentObservation {
  id: AlignmentObservationId;
  /** Neutral, patient-safe message. */
  message: string;
  /** Torso inclination from vertical (deg), aspect-correct, or null. */
  torsoInclinationDeg: number | null;
  /**
   * Signed shoulder elevation difference as a fraction of shoulder
   * width (positive = LEFT shoulder higher). Null when unavailable.
   */
  shoulderElevationFraction: number | null;
  /** True when the observation is available (landmarks reliable). */
  available: boolean;
}

const MESSAGES: Record<AlignmentObservationId, string> = {
  aligned: 'Body alignment is within the expected range.',
  'torso-inclined': 'Observable torso inclination has changed.',
  'shoulder-elevation-difference':
    'Observable shoulder alignment difference detected.',
  'reference-shoulder-difference':
    'Shoulder alignment differs from your saved reference.',
  unavailable: 'Body alignment cannot currently be assessed.',
};

/**
 * Compute aspect-correct torso geometry from landmarks. Returns null
 * when any required landmark is below the visibility threshold.
 */
export function computeTorsoGeometry(
  landmarks: Landmark[] | null,
  videoWidth: number,
  videoHeight: number,
  visibilityThreshold = 0.5,
): TorsoGeometry | null {
  if (!landmarks || landmarks.length < 25) return null;
  if (
    !Number.isFinite(videoWidth) ||
    videoWidth <= 0 ||
    !Number.isFinite(videoHeight) ||
    videoHeight <= 0
  ) {
    return null;
  }
  const ls = landmarks[POSE_LANDMARKS.leftShoulder];
  const rs = landmarks[POSE_LANDMARKS.rightShoulder];
  const lh = landmarks[POSE_LANDMARKS.leftHip];
  const rh = landmarks[POSE_LANDMARKS.rightHip];
  if (
    landmarkVisibilityScore(ls) < visibilityThreshold ||
    landmarkVisibilityScore(rs) < visibilityThreshold ||
    landmarkVisibilityScore(lh) < visibilityThreshold ||
    landmarkVisibilityScore(rh) < visibilityThreshold
  ) {
    return null;
  }

  // Aspect-correct pixel space.
  const p = (l: Landmark) => ({ x: l.x * videoWidth, y: l.y * videoHeight });
  const lsP = p(ls!);
  const rsP = p(rs!);
  const lhP = p(lh!);
  const rhP = p(rh!);

  const midShoulder = {
    x: (lsP.x + rsP.x) / 2,
    y: (lsP.y + rsP.y) / 2,
  };
  const midHip = { x: (lhP.x + rhP.x) / 2, y: (lhP.y + rhP.y) / 2 };
  const torsoLengthPx = Math.hypot(
    midShoulder.x - midHip.x,
    midShoulder.y - midHip.y,
  );
  const shoulderWidthPx = Math.hypot(lsP.x - rsP.x, lsP.y - rsP.y);
  if (torsoLengthPx < 1e-6 || shoulderWidthPx < 1e-6) return null; // degenerate

  return { midShoulder, midHip, torsoLengthPx, shoulderWidthPx };
}

/**
 * Torso inclination from vertical (deg), aspect-correct. Mirroring does
 * NOT change the inclination magnitude (reflection preserves the angle
 * to the vertical axis) — only its left/right direction, which we do
 * not report, so mirroring needs no special handling here.
 */
export function torsoInclinationDeg(geometry: TorsoGeometry): number {
  const dx = geometry.midShoulder.x - geometry.midHip.x;
  const dy = geometry.midShoulder.y - geometry.midHip.y;
  // Angle from vertical (the y axis): atan2(|dx|, |dy|).
  return (Math.atan2(Math.abs(dx), Math.abs(dy)) * 180) / Math.PI;
}

/**
 * Signed shoulder elevation difference as a fraction of shoulder width
 * (positive = left shoulder higher in IMAGE space; the caller handles
 * display mirroring). Normalised by shoulder width → scale-invariant.
 */
export function shoulderElevationFraction(
  landmarks: Landmark[] | null,
  videoWidth: number,
  videoHeight: number,
  visibilityThreshold = 0.5,
): number | null {
  if (!landmarks || landmarks.length < 15) return null;
  const ls = landmarks[POSE_LANDMARKS.leftShoulder];
  const rs = landmarks[POSE_LANDMARKS.rightShoulder];
  if (
    landmarkVisibilityScore(ls) < visibilityThreshold ||
    landmarkVisibilityScore(rs) < visibilityThreshold
  ) {
    return null;
  }
  const shoulderWidth = Math.abs(rs!.x - ls!.x) * videoWidth;
  if (shoulderWidth < 1e-6) return null;
  // Left higher (smaller y) → positive.
  return ((rs!.y - ls!.y) * videoHeight) / shoulderWidth;
}

/** Shoulder-line inclination (deg from horizontal), aspect-correct. */
export function shoulderLineInclinationDeg(
  landmarks: Landmark[] | null,
  videoWidth: number,
  videoHeight: number,
  visibilityThreshold = 0.5,
): number | null {
  if (!landmarks || landmarks.length < 15) return null;
  const ls = landmarks[POSE_LANDMARKS.leftShoulder];
  const rs = landmarks[POSE_LANDMARKS.rightShoulder];
  if (
    landmarkVisibilityScore(ls) < visibilityThreshold ||
    landmarkVisibilityScore(rs) < visibilityThreshold
  ) {
    return null;
  }
  const dx = (rs!.x - ls!.x) * videoWidth;
  const dy = (rs!.y - ls!.y) * videoHeight;
  if (Math.hypot(dx, dy) < 1e-6) return null;
  return (Math.atan2(Math.abs(dy), Math.abs(dx)) * 180) / Math.PI;
}

/**
 * Personalised alignment comparison: current alignment vs the saved
 * reference's alignment. PHASE-GUARDED: the caller supplies the current
 * movement angle and the reference's recorded angle — comparison only
 * runs when they are within `maxPhaseAngleDifferenceDeg` (comparable
 * movement phase), otherwise null (fundamentally different positions
 * must not be labelled as differences).
 */
export function compareReferenceAlignment(options: {
  currentLandmarks: Landmark[] | null;
  reference: ReferencePoseRecord;
  currentAngleDeg: number | null;
  videoWidth: number;
  videoHeight: number;
  maxPhaseAngleDifferenceDeg?: number;
  visibilityThreshold?: number;
}): {
  inclinationDifferenceDeg: number | null;
  elevationDifferenceFraction: number | null;
} {
  const {
    currentLandmarks,
    reference,
    currentAngleDeg,
    videoWidth,
    videoHeight,
  } = options;
  const maxPhaseDiff = options.maxPhaseAngleDifferenceDeg ?? 12;
  const threshold = options.visibilityThreshold ?? 0.5;

  // Phase guard: only comparable movement positions are compared.
  if (currentAngleDeg === null) return { inclinationDifferenceDeg: null, elevationDifferenceFraction: null };
  if (Math.abs(currentAngleDeg - reference.referenceAngleDeg) > maxPhaseDiff) {
    return { inclinationDifferenceDeg: null, elevationDifferenceFraction: null };
  }

  const currentIncl = shoulderLineInclinationDeg(
    currentLandmarks,
    videoWidth,
    videoHeight,
    threshold,
  );
  const referenceIncl = shoulderLineInclinationDeg(
    reference.landmarks,
    reference.videoWidth,
    reference.videoHeight,
    threshold,
  );
  const currentElev = shoulderElevationFraction(
    currentLandmarks,
    videoWidth,
    videoHeight,
    threshold,
  );
  const referenceElev = shoulderElevationFraction(
    reference.landmarks,
    reference.videoWidth,
    reference.videoHeight,
    threshold,
  );

  return {
    inclinationDifferenceDeg:
      currentIncl !== null && referenceIncl !== null
        ? currentIncl - referenceIncl
        : null,
    elevationDifferenceFraction:
      currentElev !== null && referenceElev !== null
        ? currentElev - referenceElev
        : null,
  };
}

/**
 * Time-persistence filter for alignment observations: an observation id
 * must persist for `persistenceMs` before it is published; returns to
 * 'unavailable' immediately when measurement is lost (safety over
 * continuity for UNAVAILABLE data; continuity only for MESSAGE STABILITY).
 */
/**
 * Default maximum tolerated gap (ms) between consecutive update() calls.
 * Mirrors the engine's other observation-gap tolerances (repetition
 * recogniser, stable-peak estimator): beyond it, the caller's stream was
 * interrupted (camera freeze / tracking loss with no observations at
 * all) and continuity is broken.
 */
export const DEFAULT_ALIGNMENT_MAX_GAP_MS = 1000;

export class AlignmentObservationFilter {
  private candidateId: AlignmentObservationId = 'unavailable';
  private candidateStart = 0;
  private publishedId: AlignmentObservationId = 'unavailable';
  private lastUpdateTimestamp: number | null = null;
  private readonly persistenceMs: number;
  private readonly maxGapMs: number;

  /**
   * @param persistenceMs observation persistence requirement.
   * @param maxGapMs maximum tolerated gap between consecutive update()
   *   calls (default 1000). A LARGER gap — e.g. a complete camera freeze
   *   where NO observations arrive, not even 'unavailable' — breaks
   *   continuity and resets the candidate, so elapsed time alone can
   *   never satisfy the persistence duration.
   */
  constructor(persistenceMs: number, maxGapMs = DEFAULT_ALIGNMENT_MAX_GAP_MS) {
    this.persistenceMs = Math.max(0, persistenceMs);
    this.maxGapMs = Math.max(0, maxGapMs);
  }

  update(id: AlignmentObservationId, now: number): AlignmentObservationId {
    // COMPLETE-FREEZE protection: when no update() calls occurred for
    // longer than maxGapMs (a camera freeze emits nothing at all), the
    // observation stream was interrupted — reset the candidate start so
    // a long timestamp gap cannot satisfy persistence by itself.
    if (
      this.lastUpdateTimestamp !== null &&
      now - this.lastUpdateTimestamp > this.maxGapMs
    ) {
      this.candidateStart = now;
      if (this.candidateId === 'unavailable') {
        // Keep unavailable published (it was already honest).
      } else {
        // The pre-freeze candidate no longer has continuous evidence:
        // restart its persistence window from this observation.
      }
    }
    this.lastUpdateTimestamp = now;
    // An 'unavailable' observation is an INTERRUPTION: it resets the
    // candidate's start time immediately, so a prolonged camera freeze
    // cannot let mere elapsed wall-clock time qualify a later
    // observation. Persistence requires CONTINUOUS valid observations.
    if (id === 'unavailable' && this.candidateId !== 'unavailable') {
      this.candidateId = 'unavailable';
      this.candidateStart = now;
    }
    if (id !== this.candidateId) {
      this.candidateId = id;
      this.candidateStart = now;
    }
    // Unavailable is published IMMEDIATELY (honesty about lost data);
    // meaningful observations need persistence.
    if (
      id === 'unavailable' ||
      now - this.candidateStart >= this.persistenceMs
    ) {
      if (this.candidateId !== this.publishedId) {
        this.publishedId = this.candidateId;
      }
    }
    return this.publishedId;
  }

  get current(): AlignmentObservationId {
    return this.publishedId;
  }
}

/**
 * Full per-frame alignment analysis pipeline (geometry → observation →
 * persistence). Convenience wrapper for the diagnostics page.
 */
export class BodyAlignmentAnalyzer {
  private readonly config: AlignmentConfig;
  private readonly filter: AlignmentObservationFilter;
  private readonly reference: ReferencePoseRecord | null;

  constructor(
    config: Partial<AlignmentConfig> = {},
    reference: ReferencePoseRecord | null = null,
  ) {
    this.config = { ...DEFAULT_ALIGNMENT_CONFIG, ...config };
    this.filter = new AlignmentObservationFilter(this.config.persistenceMs);
    this.reference = reference;
  }

  analyse(options: {
    landmarks: Landmark[] | null;
    videoWidth: number;
    videoHeight: number;
    currentAngleDeg: number | null;
    now: number;
    side?: ShoulderSide;
  }): AlignmentObservation {
    const geometry = computeTorsoGeometry(
      options.landmarks,
      options.videoWidth,
      options.videoHeight,
      this.config.visibilityThreshold,
    );
    const inclination = geometry === null ? null : torsoInclinationDeg(geometry);
    const elevation = shoulderElevationFraction(
      options.landmarks,
      options.videoWidth,
      options.videoHeight,
      this.config.visibilityThreshold,
    );

    if (geometry === null || inclination === null || elevation === null) {
      const id = this.filter.update('unavailable', options.now);
      return { id, message: MESSAGES[id], torsoInclinationDeg: null, shoulderElevationFraction: null, available: false };
    }

    let id: AlignmentObservationId;
    if (inclination > this.config.torsoInclinationThresholdDeg) {
      id = 'torso-inclined';
    } else if (
      Math.abs(elevation) > this.config.shoulderElevationThresholdFraction
    ) {
      id = 'shoulder-elevation-difference';
    } else if (
      this.reference &&
      options.currentAngleDeg !== null &&
      Math.abs(options.currentAngleDeg - this.reference.referenceAngleDeg) <= 12
    ) {
      // Phase-guarded reference comparison.
      const diff = compareReferenceAlignment({
        currentLandmarks: options.landmarks,
        reference: this.reference,
        currentAngleDeg: options.currentAngleDeg,
        videoWidth: options.videoWidth,
        videoHeight: options.videoHeight,
        maxPhaseAngleDifferenceDeg: 12,
        visibilityThreshold: this.config.visibilityThreshold,
      });
      if (
        (diff.inclinationDifferenceDeg !== null &&
          Math.abs(diff.inclinationDifferenceDeg) >
            this.config.referenceInclinationThresholdDeg) ||
        (diff.elevationDifferenceFraction !== null &&
          Math.abs(diff.elevationDifferenceFraction) >
            this.config.referenceElevationThresholdFraction)
      ) {
        id = 'reference-shoulder-difference';
      } else {
        id = 'aligned';
      }
    } else {
      id = 'aligned';
    }

    const published = this.filter.update(id, options.now);
    return {
      id: published,
      message: MESSAGES[published],
      torsoInclinationDeg: inclination,
      shoulderElevationFraction: elevation,
      available: true,
    };
  }
}

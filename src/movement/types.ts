/**
 * Shared types and constants for the DeFrost movement engine.
 * Framework-independent: no React or Firebase imports.
 */

// Body landmarks -----------------------------------------------------------

export interface Landmark {
  /** Normalised image coordinate [0,1]. */
  x: number;
  y: number;
  z: number;
  /** Visibility/confidence score [0,1]. */
  visibility: number;
}

export type ShoulderSide = 'left' | 'right';

/** MediaPipe Pose Landmarker indices used by DeFrost. */
export const POSE_LANDMARKS = {
  leftShoulder: 11,
  rightShoulder: 12,
  leftElbow: 13,
  rightElbow: 14,
  leftWrist: 15,
  rightWrist: 16,
  leftHip: 23,
  rightHip: 24,
} as const;

/** Landmarks required for a reliable shoulder angle on the given side. */
export function requiredLandmarksFor(side: ShoulderSide): number[] {
  return side === 'left'
    ? [POSE_LANDMARKS.leftShoulder, POSE_LANDMARKS.leftElbow, POSE_LANDMARKS.leftHip]
    : [POSE_LANDMARKS.rightShoulder, POSE_LANDMARKS.rightElbow, POSE_LANDMARKS.rightHip];
}

// Tracking quality ---------------------------------------------------------

export type TrackingStatus =
  | 'ok'
  | 'no-person'
  | 'landmarks-not-visible'
  | 'camera-error'
  | 'paused'
  | 'stopped';

export interface TrackingQuality {
  status: TrackingStatus;
  /** All required landmarks at or above the visibility threshold. */
  visibleLandmarks: boolean;
  /** Patient-facing wording; final strings agreed with Member 2. */
  userMessage?: string;
}

// Angle measurement --------------------------------------------------------

export interface AngleMeasurement {
  /** Estimated shoulder angle in degrees, or null when tracking insufficient. */
  valueDeg: number | null;
  /** Always labelled an estimate — never presented as clinically validated. */
  isEstimate: true;
  timestamp: number;
}

// Reference pose (contract with Member 3) -------------------------------

/**
 * Patient-reported professional approval of a reference pose.
 * Reported by the patient; the application never claims to have
 * independently verified physiotherapist approval.
 */
export interface ReportedApproval {
  approved: boolean;
  note?: string;
}

/**
 * A recorded, personalised static reference pose ("Follow Yourself").
 * The stored form is serialisable (plain numbers/strings/booleans only)
 * so it maps directly to Yonghee's `ReferencePoseRecord` Firestore shape.
 *
 * Landmarks are stored RAW (MediaPipe normalised coordinates) together with
 * the video dimensions at capture time; torso-relative normalisation is
 * computed on load by ghostOverlay.ts, never stored. Raw camera footage
 * is never recorded.
 */
export interface ReferencePoseRecord {
  patientId: string;
  shoulderSide: ShoulderSide;
  landmarks: Landmark[];
  /** Video dimensions at capture time, for aspect-correct scaling. */
  videoWidth: number;
  videoHeight: number;
  /** Estimated angle of the recorded reference pose (degrees). */
  referenceAngleDeg: number;
  /** Initial recorded movement ability (degrees). */
  baselineAngle: number;
  /** Human-entered target per professional instruction (degrees). */
  prescribedTargetDeg: number;
  reportedApproval: ReportedApproval;
  /** Epoch ms when the reference was captured. */
  recordedAt: number;
}

// Animated movement reference sequence (Follow Yourself 2.0) ----------------

/**
 * One recorded frame of a movement reference sequence: elapsed ms from
 * the recording start plus the landmark snapshot (deep-copied at
 * capture, immutable afterwards). Frames store the same normalised
 * landmark convention as ReferencePoseRecord — raw MediaPipe
 * coordinates, normalised to the ORIGINAL capture dimensions.
 */
export interface MovementSequenceFrame {
  /** Elapsed ms from the sequence's first recorded frame. */
  elapsedMs: number;
  /** Immutable snapshot of the 33 landmarks. */
  landmarks: Landmark[];
  /**
   * Estimated shoulder angle (deg) computed from these landmarks at
   * capture time — a recorded observation, never modified afterwards.
   */
  angleDeg: number;
}

/**
 * A recorded, personalised MOVEMENT sequence (the animated "Follow
 * Yourself" reference). Versioned and INDEPENDENT of the existing
 * static ReferencePoseRecord: the static record remains the fallback
 * and requires no migration.
 *
 * Landmark sequences are potentially sensitive movement data: stores
 * only landmark numbers (never footage/photos/audio); persistence
 * access controls are Yonghee's responsibility (proposed contract in
 * docs/animated-ghost.md).
 */
export interface MovementReferenceSequence {
  /** Contract version — starts at 1; older versions stay readable. */
  version: 1;
  patientId: string;
  /** Identifies the exercise the sequence demonstrates. */
  exerciseId: string;
  shoulderSide: ShoulderSide;
  /** Epoch ms when the sequence was captured. */
  recordedAt: number;
  /** Original camera dimensions (aspect-correct rendering). */
  videoWidth: number;
  videoHeight: number;
  /** Total sequence duration (ms): last frame elapsed − first. */
  durationMs: number;
  /** Timestamped landmark frames in elapsed order. */
  frames: MovementSequenceFrame[];
  /** Max absolute angle observed across frames (a recorded fact). */
  maxAngleDeg: number;
  /** Initial recorded movement ability (deg). */
  baselineAngle: number;
  /** Human-entered target per professional instruction (deg). */
  prescribedTargetDeg: number;
  /** Patient-reported professional approval — never inherited. */
  reportedApproval: ReportedApproval;
}

// Session observation (contract with Member 3) ------------------------------

export type SessionStatus = 'idle' | 'running' | 'paused' | 'stopped';

export interface MovementObservation {
  sessionId: string;
  patientId: string;
  status: SessionStatus;
  angle: AngleMeasurement | null;
  tracking: TrackingQuality;
  targetAtSession: number;
  /**
   * Cumulative running→paused transitions since the session started,
   * counted by the engine's state machine (observations are suppressed
   * while paused, so the count travels on running observations).
   */
  pauseCount: number;
  timestamp: number;
}

/** Configuration thresholds; keep values configurable, not magic numbers. */
export interface TrackingConfig {
  /** Minimum visibility score [0,1] for a landmark to count as visible. */
  visibilityThreshold: number;
  /** Number of consecutive frames over which to smooth the angle. */
  smoothingWindow: number;
  /**
   * MediaPipe pose-presence confidence [0,1]: how certain the model must
   * be that a person is in frame at all. Separate from landmark
   * visibility — a person can be detected while individual landmarks
   * (an arm at the frame edge) remain unreliable.
   */
  minPosePresenceConfidence: number;
  /**
   * MediaPipe tracking confidence [0,1]: how certain the model must be
   * that the tracked landmarks still match the same person between
   * frames. Low values cause landmark "identity drift" that reads as
   * jittery or jumping angles.
   */
  minTrackingConfidence: number;
}

export const DEFAULT_TRACKING_CONFIG: TrackingConfig = {
  visibilityThreshold: 0.5,
  smoothingWindow: 5,
  // Note: these three values match the MediaPipe Pose Landmarker
  // defaults. Setting them explicitly does NOT by itself change model
  // behaviour — it decouples them from the (semantically different)
  // visibilityThreshold and makes each independently tunable for future
  // real-camera testing. Whether the reported inconsistent detection is
  // resolved remains UNCONFIRMED until manual camera testing is done.
  minPosePresenceConfidence: 0.5,
  minTrackingConfidence: 0.5,
};

/**
 * Normalised visibility score for a landmark. Missing, undefined or
 * non-finite values are unreliable and treated as 0 by every consumer
 * (visibility gate, renderer, engine) so handling stays consistent.
 */
export function landmarkVisibilityScore(landmark: Landmark | undefined): number {
  if (!landmark) return 0;
  const v = landmark.visibility;
  if (v === undefined || v === null || !Number.isFinite(v)) return 0;
  return v;
}

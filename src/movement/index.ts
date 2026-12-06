export type {
  Landmark,
  ShoulderSide,
  TrackingStatus,
  TrackingQuality,
  AngleMeasurement,
  SessionStatus,
  MovementObservation,
  TrackingConfig,
  ReferencePoseRecord,
  ReportedApproval,
} from './types';
export {
  DEFAULT_TRACKING_CONFIG,
  POSE_LANDMARKS,
  requiredLandmarksFor,
  landmarkVisibilityScore,
} from './types';
export { CameraStream, openCamera, CameraError } from './camera';
export { PoseDetectionEngine, DEFAULT_POSE_CONFIG } from './poseDetection';
export type { PoseDetectionConfig } from './poseDetection';
export {
  extractLandmarkTriple,
  computeShoulderAngle,
  AngleSmoother,
  measureShoulderAngle,
} from './shoulderAngle';
export { checkLandmarkVisibility, isTrackingUsable } from './landmarkVisibility';
export { drawSkeleton, toCanvasPoint } from './skeletonRenderer';
export type { SkeletonRenderOptions } from './skeletonRenderer';
export { MovementEngine } from './sessionObservation';
export type { MovementEngineOptions } from './sessionObservation';
export { MovementLoop, teardownCameraSession } from './movementLoop';
export {
  captureReference,
  reRecordReference,
  withApproval,
  validateReference,
  serialiseReference,
  parseReference,
} from './referenceRecording';
export type {
  ReferenceCaptureResult,
  ReferenceCaptureOptions,
  ReferenceRejectionReason,
} from './referenceRecording';
export {
  normaliseSkeleton,
  alignToLive,
  computeGhostPoints,
  drawGhostSkeleton,
  DEFAULT_GHOST_OPTIONS,
  GHOST_BONES,
} from './ghostOverlay';
export type {
  NormalisedSkeleton,
  GhostRenderOptions,
} from './ghostOverlay';
export { buildMovementComparison } from './movementComparison';
export type { MovementComparison } from './movementComparison';
export { SessionAggregator } from './sessionAggregation';
export type { SessionSummary } from './sessionAggregation';
export {
  diagnoseFrame,
  guidanceById,
  GuidanceStabiliser,
  PositioningGuide,
  BOUNDARY_MARGIN,
} from './positioningGuidance';
export type {
  PositioningGuidance,
  PositioningGuidanceId,
} from './positioningGuidance';
export {
  OneEuroFilter,
  LandmarkSmoother,
  DEFAULT_ONE_EURO_CONFIG,
} from './oneEuroFilter';
export type { OneEuroFilterConfig } from './oneEuroFilter';
export {
  MovementSequenceRecorder,
  DEFAULT_SEQUENCE_RECORDER_CONFIG,
  withSequenceApproval,
} from './movementSequenceRecorder';
export type {
  SequenceRecorderConfig,
  SequenceQuality,
  SequenceRecordingResult,
  RecordingStatus,
} from './movementSequenceRecorder';
export {
  GhostSequencePlayer,
  DEFAULT_MAX_INTERPOLATION_GAP_MS,
} from './ghostSequencePlayer';
export type {
  GhostPlaybackState,
  InterpolatedFrame,
} from './ghostSequencePlayer';
export { computeAnimatedGhostPoints } from './animatedGhost';
export type {
  MovementReferenceSequence,
  MovementSequenceFrame,
} from './types';
export {
  exerciseCapabilities,
  exerciseMeasurementPolicy,
  EXERCISE_CAPABILITIES,
  UNKNOWN_EXERCISE_CAPABILITIES,
  DEFAULT_EXERCISE_CAPABILITIES,
} from './exerciseCapabilities';
export type {
  ExerciseMeasurementCapabilities,
  ExerciseMeasurementPolicy,
} from './exerciseCapabilities';
export {
  gateStaticReference,
  gateAnimatedReference,
} from './referenceGating';
export type { ReferenceGateResult } from './referenceGating';
export { isMeasurementFresh, MEASUREMENT_FRESHNESS_MS } from './measurementFreshness';
export {
  DiagnosticsRecorder,
  samplesToCsv,
  reportToJson,
} from './diagnosticsMetrics';
export type {
  DiagnosticsSample,
  DiagnosticsContext,
  DiagnosticsReport,
} from './diagnosticsMetrics';
export {
  POSE_MODEL_VARIANTS,
  poseConfigForVariant,
} from './poseDetection';
export type {
  PoseModelVariant,
  PoseModelDescriptor,
} from './poseDetection';
export { RepetitionRecognizer, DEFAULT_REPETITION_CONFIG } from './repetitionRecognition';
export type {
  RepetitionPhase,
  RepetitionConfig,
  RepetitionResult,
  RepetitionObservation,
} from './repetitionRecognition';
export { StablePeakEstimator, DEFAULT_STABLE_PEAK_CONFIG } from './stablePeakEstimator';
export type { StablePeakConfig, StablePeakState } from './stablePeakEstimator';
export {
  computeTorsoGeometry,
  torsoInclinationDeg,
  shoulderElevationFraction,
  shoulderLineInclinationDeg,
  compareReferenceAlignment,
  AlignmentObservationFilter,
  BodyAlignmentAnalyzer,
  DEFAULT_ALIGNMENT_CONFIG,
} from './bodyAlignment';
export type {
  AlignmentPoint,
  TorsoGeometry,
  AlignmentConfig,
  AlignmentObservation,
  AlignmentObservationId,
} from './bodyAlignment';
export {
  computeShoulderAngle3d,
  observeBodyOrientation,
  compareAngles2d3d,
} from './pose3d';
export type {
  WorldLandmark,
  Angle3dResult,
  OrientationObservation,
  AngleComparison2d3d,
} from './pose3d';
export { StableReferenceCapture } from './stableReferenceCapture';
export type {
  CaptureWindowFrame,
  StableCaptureConfig,
  StableCaptureProgress,
  StableCaptureResult,
  StableCaptureRejection,
} from './stableReferenceCapture';
export { DEFAULT_STABLE_CAPTURE_CONFIG } from './stableReferenceCapture';
export {
  VoiceGuide,
  VoicePromptScheduler,
  VOICE_PROMPTS,
  VOICE_EVENT_PROMPTS,
  VOICE_COOLDOWN_MS,
} from './voiceGuidance';
export type { VoiceEventId } from './voiceGuidance';

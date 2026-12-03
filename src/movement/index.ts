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
export { StableReferenceCapture } from './stableReferenceCapture';
export type {
  CaptureWindowFrame,
  StableCaptureConfig,
  StableCaptureProgress,
  StableCaptureResult,
  StableCaptureRejection,
} from './stableReferenceCapture';
export { DEFAULT_STABLE_CAPTURE_CONFIG } from './stableReferenceCapture';

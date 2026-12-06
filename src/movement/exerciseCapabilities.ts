/**
 * Exercise measurement capability contract (Member 1, P0-2).
 *
 * The movement engine's angle estimation measures STANDING SHOULDER
 * ABDUCTION geometry (shoulder→elbow vs shoulder→hip angle). The standard
 * exercise library now includes other exercises (e.g. pendulum swing) for
 * which that measurement is NOT meaningful: presenting an abduction angle
 * for a pendulum session would be misleading, and such sessions must not
 * feed abduction ROM trends or baselines.
 *
 * This module declares, per exercise, which measurement capabilities the
 * engine genuinely supports. It is a DATA contract — no new measurement
 * algorithms. Unknown exercises default to the conservative set (tracking,
 * duration, pain monitoring; NO abduction measurements).
 */

/**
 * Measurement capabilities the movement engine can honestly produce for an
 * exercise. All exercises support tracking/session/pause/pain by design;
 * abduction-specific capabilities are declared explicitly.
 */
export interface ExerciseMeasurementCapabilities {
  /** True when the shoulder-abduction angle estimate is meaningful. */
  shoulderAbductionAngle: boolean;
}

/** Capabilities of every KNOWN exercise. */
export const EXERCISE_CAPABILITIES: Record<string, ExerciseMeasurementCapabilities> = {
  // The engine's original, fully supported exercise.
  'shoulder-movement': { shoulderAbductionAngle: true },
  // Standard library: pendulum swing — live tracking only; the abduction
  // angle geometry does not describe this movement.
  'pendulum-swing': { shoulderAbductionAngle: false },
};

/**
 * Default for UNKNOWN exercise ids: conservative — live tracking, session
 * duration, pain monitoring and pause/stop all work (they are exercise
 * independent), but no abduction measurements are claimed.
 */
export const UNKNOWN_EXERCISE_CAPABILITIES: ExerciseMeasurementCapabilities = {
  shoulderAbductionAngle: false,
};

/**
 * Default for callers that provide NO exercise id: the engine's ORIGINAL
 * behaviour (the abduction angle), preserving full backwards compatibility
 * — every existing engine use, test and record predates the exercise
 * library and measures abduction.
 */
export const DEFAULT_EXERCISE_CAPABILITIES: ExerciseMeasurementCapabilities = {
  shoulderAbductionAngle: true,
};

/**
 * Query the capabilities of an exercise id (never throws).
 * - Missing/empty id → the original abduction-measurement behaviour.
 * - Unknown id (explicitly given) → conservative (no angle).
 */
export function exerciseCapabilities(exerciseId: string | null | undefined): ExerciseMeasurementCapabilities {
  if (exerciseId === null || exerciseId === undefined || exerciseId === '') {
    return DEFAULT_EXERCISE_CAPABILITIES;
  }
  return (
    EXERCISE_CAPABILITIES[exerciseId] ?? UNKNOWN_EXERCISE_CAPABILITIES
  );
}

/**
 * Session-level measurement policy derived from the capabilities: which
 * abduction-derived values may be DISPLAYED, PERSISTED or COMPARED for the
 * exercise. Centralised so the frontend and backend use one definition.
 */
export interface ExerciseMeasurementPolicy {
  /** The capability source. */
  capabilities: ExerciseMeasurementCapabilities;
  /** May the live angle be displayed during the session? */
  displayAngle: boolean;
  /** May the session summary carry a maxMeasuredAngleDeg value? */
  persistMaxAngle: boolean;
  /** May the session contribute to abduction ROM trends? */
  contributesToAngleTrends: boolean;
  /** May baseline/target comparison and target guidance be shown? */
  abductionTargetGuidance: boolean;
}

export function exerciseMeasurementPolicy(
  exerciseId: string | null | undefined,
): ExerciseMeasurementPolicy {
  const capabilities = exerciseCapabilities(exerciseId);
  const angle = capabilities.shoulderAbductionAngle;
  return {
    capabilities,
    displayAngle: angle,
    persistMaxAngle: angle,
    contributesToAngleTrends: angle,
    abductionTargetGuidance: angle,
  };
}

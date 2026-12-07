/**
 * Standard exercise registry (sample exercise library).
 *
 * The registry lives at /exercises/index.json next to each exercise's
 * video and precomputed landmark sequence. Standard exercises give the
 * patient a day-one experience without a physio video: the landmark JSON
 * IS the animated ghost (same MovementReferenceSequence shape as a
 * recorded personal sequence), so no backend storage is involved.
 *
 * Selection is LOCAL state (localStorage per patient device) — choosing
 * an exercise never writes to Firestore and never requires sign-in.
 */

import type { MovementReferenceSequence, ShoulderSide } from '../movement/types';
import { GhostSequencePlayer } from '../movement/ghostSequencePlayer';

export interface StandardExerciseMeta {
  exerciseId: string;
  name: string;
  description: string;
  videoPath: string;
  landmarksPath: string;
  shoulderSide: ShoulderSide;
}

/** The in-memory active exercise derived from a registry pick. */
export interface StandardExercise extends StandardExerciseMeta {
  /** Precomputed ghost sequence; patientId is synthetic ('standard'). */
  sequence: MovementReferenceSequence;
}

/**
 * The patient's exercise source: a standard pick or their own upload.
 * A standard pick carries the patient-chosen practice side (independent of
 * the side demonstrated in the clip): device-local only, never persisted
 * to Firestore. Older persisted choices without a side remain valid — the
 * clip's own side is used then.
 */
export type ActiveExercise =
  | {
      kind: 'standard';
      exerciseId: string;
      name: string;
      shoulderSide?: 'left' | 'right';
    }
  | { kind: 'personal' };

export const ACTIVE_EXERCISE_STORAGE_KEY = 'defrost-active-exercise';

/** Synthetic patientId on standard sequences — never a real uid. */
export const STANDARD_PATIENT_ID = 'standard';

export const STANDARD_EXERCISES_INDEX = '/exercises/index.json';

/**
 * Validate one registry entry. Malformed entries are skipped (never crash
 * the library page); a registry that yields nothing shows "coming soon".
 */
function isMetaValid(entry: unknown): entry is StandardExerciseMeta {
  if (typeof entry !== 'object' || entry === null) return false;
  const e = entry as Record<string, unknown>;
  return (
    typeof e.exerciseId === 'string' &&
    e.exerciseId.length > 0 &&
    typeof e.name === 'string' &&
    e.name.length > 0 &&
    typeof e.description === 'string' &&
    typeof e.videoPath === 'string' &&
    typeof e.landmarksPath === 'string' &&
    (e.shoulderSide === 'left' || e.shoulderSide === 'right')
  );
}

/**
 * Load the registry. Returns [] on fetch failure or an empty/invalid
 * registry — the Exercises page renders its empty state either way.
 */
export async function loadStandardExerciseRegistry(): Promise<StandardExerciseMeta[]> {
  try {
    const response = await fetch(STANDARD_EXERCISES_INDEX);
    if (!response.ok) return [];
    const data: unknown = await response.json();
    if (!Array.isArray(data)) return [];
    return data.filter(isMetaValid);
  } catch {
    return [];
  }
}

/**
 * Validate the precomputed landmark sequence for a standard exercise.
 * Reuses the same validation as recorded personal sequences (player
 * loadability + frame floor); the synthetic patientId must match.
 */
export function validateStandardSequence(
  seq: MovementReferenceSequence,
  meta: StandardExerciseMeta,
): boolean {
  const player = new GhostSequencePlayer(seq, { loop: false });
  const playerLoaded = player.isLoaded;
  player.stop();
  return (
    playerLoaded &&
    seq.patientId === STANDARD_PATIENT_ID &&
    seq.exerciseId === meta.exerciseId &&
    seq.shoulderSide === meta.shoulderSide &&
    seq.frames.length >= 20 &&
    typeof seq.baselineAngle === 'number' &&
    Number.isFinite(seq.baselineAngle) &&
    typeof seq.prescribedTargetDeg === 'number' &&
    Number.isFinite(seq.prescribedTargetDeg)
  );
}

/**
 * Fetch + validate the landmark sequence for a standard exercise.
 * Returns null when missing/corrupt — the page falls back to
 * "clip coming soon" rather than a broken ghost.
 */
export async function loadStandardExercise(
  meta: StandardExerciseMeta,
): Promise<StandardExercise | null> {
  try {
    const response = await fetch(meta.landmarksPath);
    if (!response.ok) return null;
    const seq = (await response.json()) as MovementReferenceSequence;
    if (!validateStandardSequence(seq, meta)) return null;
    return { ...meta, sequence: seq };
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Active-exercise persistence (device-local, like the mock DataApi).
// Only the CHOICE is stored — videos/sequences are re-fetched on load.
// ---------------------------------------------------------------------------

export function readActiveExerciseChoice(): ActiveExercise | null {
  try {
    const json = localStorage.getItem(ACTIVE_EXERCISE_STORAGE_KEY);
    if (!json) return null;
    const parsed: unknown = JSON.parse(json);
    if (typeof parsed !== 'object' || parsed === null) return null;
    const kind = (parsed as { kind?: unknown }).kind;
    if (kind === 'personal') return { kind: 'personal' };
    if (
      kind === 'standard' &&
      typeof (parsed as { exerciseId?: unknown }).exerciseId === 'string' &&
      typeof (parsed as { name?: unknown }).name === 'string'
    ) {
      const side = (parsed as { shoulderSide?: unknown }).shoulderSide;
      return {
        kind: 'standard',
        exerciseId: (parsed as { exerciseId: string }).exerciseId,
        name: (parsed as { name: string }).name,
        ...(side === 'left' || side === 'right' ? { shoulderSide: side } : {}),
      };
    }
    return null;
  } catch {
    return null;
  }
}

export function writeActiveExerciseChoice(choice: ActiveExercise | null): void {
  try {
    if (choice === null) {
      localStorage.removeItem(ACTIVE_EXERCISE_STORAGE_KEY);
    } else {
      localStorage.setItem(ACTIVE_EXERCISE_STORAGE_KEY, JSON.stringify(choice));
    }
  } catch {
    // Storage unavailable (private mode): selection stays session-only.
  }
}

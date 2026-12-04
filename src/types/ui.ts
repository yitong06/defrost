export interface PainEntry {
  timestamp: number;
  painBefore: number;
  stopConditionReported: boolean;
}

import type { ReferencePoseRecord } from '../movement/types';

export interface DataApi {
  savePainEntry(entry: PainEntry): Promise<void>;
  listPainEntries(): Promise<PainEntry[]>;
  /** Store the single active reference pose (replaces any previous one). */
  saveReferencePose(reference: ReferencePoseRecord): Promise<void>;
  /** The patient's current active reference pose, or null when none saved. */
  getActiveReference(): Promise<ReferencePoseRecord | null>;
  /** Remove the active reference pose (owner privacy). */
  deleteReferencePose(): Promise<void>;
}

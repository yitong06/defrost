export interface PainEntry {
  timestamp: number;
  painBefore: number;
  stopConditionReported: boolean;
}

export interface DataApi {
  savePainEntry(entry: PainEntry): Promise<void>;
  listPainEntries(): Promise<PainEntry[]>;
}

import type { ReferencePoseRecord } from '../movement/types';

/**
 * Storage contract for the patient's personalised reference pose.
 * Implemented locally (localStorage mock) now; the backend
 * implementation replaces it in the context provider without any
 * screen changes.
 */
export interface ReferenceApi {
  saveReference(record: ReferencePoseRecord): Promise<void>;
  loadReference(): Promise<ReferencePoseRecord | null>;
}

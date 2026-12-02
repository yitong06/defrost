import { parseReference, serialiseReference } from '../movement/referenceRecording';
import type { ReferencePoseRecord } from '../movement/types';
import type { ReferenceApi } from '../types/ui';

const STORAGE_KEY = 'defrost-reference-pose';

export function createMockReferenceApi(): ReferenceApi {
  return {
    async saveReference(record: ReferencePoseRecord): Promise<void> {
      window.localStorage.setItem(STORAGE_KEY, serialiseReference(record));
    },
    async loadReference(): Promise<ReferencePoseRecord | null> {
      const json = window.localStorage.getItem(STORAGE_KEY);
      if (!json) return null;
      return parseReference(json);
    },
  };
}

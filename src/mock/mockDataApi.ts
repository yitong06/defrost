import { parseReference, serialiseReference } from '../movement/referenceRecording';
import type { DataApi, PainEntry } from '../types/ui';
import type { ReferencePoseRecord } from '../movement/types';

const sampleEntries: PainEntry[] = [
  { timestamp: Date.parse('2026-11-30T09:15:00'), painBefore: 6, stopConditionReported: false },
  { timestamp: Date.parse('2026-12-01T10:02:00'), painBefore: 5, stopConditionReported: false },
  { timestamp: Date.parse('2026-12-02T08:40:00'), painBefore: 7, stopConditionReported: true },
];

const REFERENCE_STORAGE_KEY = 'defrost-active-reference-pose';

export function createMockDataApi(): DataApi {
  const entries: PainEntry[] = [...sampleEntries];
  return {
    async savePainEntry(entry: PainEntry): Promise<void> {
      entries.push(entry);
    },
    async listPainEntries(): Promise<PainEntry[]> {
      return [...entries].sort((a, b) => b.timestamp - a.timestamp);
    },
    async saveReferencePose(reference: ReferencePoseRecord): Promise<void> {
      // Mock-only local persistence so the reference survives a page
      // refresh; the backend implementation replaces this.
      window.localStorage.setItem(REFERENCE_STORAGE_KEY, serialiseReference(reference));
    },
    async getActiveReference(): Promise<ReferencePoseRecord | null> {
      const json = window.localStorage.getItem(REFERENCE_STORAGE_KEY);
      if (!json) return null;
      return parseReference(json);
    },

    async deleteReferencePose(): Promise<void> {
      window.localStorage.removeItem(REFERENCE_STORAGE_KEY);
    },
  };
}

import type { DataApi, PainEntry } from '../types/ui';

const sampleEntries: PainEntry[] = [
  { timestamp: Date.parse('2026-11-30T09:15:00'), painBefore: 6, stopConditionReported: false },
  { timestamp: Date.parse('2026-12-01T10:02:00'), painBefore: 5, stopConditionReported: false },
  { timestamp: Date.parse('2026-12-02T08:40:00'), painBefore: 7, stopConditionReported: true },
];

export function createMockDataApi(): DataApi {
  const entries: PainEntry[] = [...sampleEntries];
  return {
    async savePainEntry(entry: PainEntry): Promise<void> {
      entries.push(entry);
    },
    async listPainEntries(): Promise<PainEntry[]> {
      return [...entries].sort((a, b) => b.timestamp - a.timestamp);
    },
  };
}

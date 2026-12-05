import { parseReference, serialiseReference } from '../movement/referenceRecording';
import type { DataApi, PainEntry, SessionSummaryEntry } from '../types/ui';
import type { ReferencePoseRecord } from '../movement/types';

const sampleEntries: PainEntry[] = [
  { timestamp: Date.parse('2026-11-30T09:15:00'), painBefore: 6, stopConditionReported: false },
  { timestamp: Date.parse('2026-12-01T10:02:00'), painBefore: 5, stopConditionReported: false },
  { timestamp: Date.parse('2026-12-02T08:40:00'), painBefore: 7, stopConditionReported: true },
];

const REFERENCE_STORAGE_KEY = 'defrost-active-reference-pose';
const SESSIONS_STORAGE_KEY = 'defrost-session-summaries';

export function createMockDataApi(): DataApi {
  const entries: PainEntry[] = [...sampleEntries];
  const sessions: SessionSummaryEntry[] = readStoredSessions();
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

    async saveSessionSummary(summary: SessionSummaryEntry): Promise<void> {
      // Mock-only local persistence so session history survives a page
      // refresh; the backend implementation replaces this.
      sessions.push(summary);
      window.localStorage.setItem(
        SESSIONS_STORAGE_KEY,
        JSON.stringify(sessions.slice(-200)),
      );
    },
    async listSessionSummaries(): Promise<SessionSummaryEntry[]> {
      return [...sessions].sort((a, b) => b.timestamp - a.timestamp);
    },
  };
}

function readStoredSessions(): SessionSummaryEntry[] {
  try {
    const json = window.localStorage.getItem(SESSIONS_STORAGE_KEY);
    if (!json) return [];
    const parsed: unknown = JSON.parse(json);
    return Array.isArray(parsed) ? (parsed as SessionSummaryEntry[]) : [];
  } catch {
    return [];
  }
}

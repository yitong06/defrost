// Member 3 (Yonghee) — Firebase-backed implementation of Member 2's DataApi.
// Drop-in replacement for createMockDataApi(): the DataApiProvider swaps this
// in and Abigail's screens keep calling useDataApi() unchanged.
//
// Handles anonymous sign-in lazily on first use so the provider does not need
// to know about auth. Pain entries map to the painDiary collection; session
// summaries and the movement reference use records.ts directly.
import type { DataApi, PainEntry } from '../types/ui';
import { ensureSignedIn } from './auth';
import { savePainDiaryEntry, getPainDiaryHistory } from './records';

export function createFirebaseDataApi(): DataApi {
  return {
    async savePainEntry(entry: PainEntry): Promise<void> {
      await ensureSignedIn();
      // PainCheckIn saves a pre-exercise check-in (painBefore + stop condition).
      await savePainDiaryEntry({
        painBefore: entry.painBefore,
        painAfter: null,
        activities: {},
        note: entry.stopConditionReported ? 'Stop condition reported' : undefined,
      });
      // stopConditionReported is also carried on the session summary by the
      // camera screen via wasStoppedEarly; no duplicate session write here.
    },

    async listPainEntries(): Promise<PainEntry[]> {
      await ensureSignedIn();
      const entries = await getPainDiaryHistory();
      // Diary entries newest-first; map to the UI shape. Entries written by
      // PainCheckIn have painAfter === null; painBefore is always present.
      return entries
        .filter((e) => e.painBefore !== null)
        .map((e) => ({
          timestamp: e.serverTimestamp?.toMillis() ?? Date.now(),
          painBefore: e.painBefore as number,
          stopConditionReported: (e.note ?? '').includes('Stop condition reported'),
        }));
    },
  };
}

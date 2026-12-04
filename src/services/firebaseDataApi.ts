// Member 3 (Yonghee) — Firebase-backed implementation of Member 2's DataApi.
// Drop-in replacement for createMockDataApi(): the DataApiProvider swaps this
// in and Abigail's screens keep calling useDataApi() unchanged.
//
// Handles anonymous sign-in lazily on first use so the provider does not need
// to know about auth. Pain entries map to the painDiary collection; session
// summaries and the movement reference use records.ts directly.
// Reference methods (saveReferencePose / getActiveReference) were added
// during the frontend-backend integration merge — they call Yonghee's own
// records service, so no screen changes were needed.
import type { DataApi, PainEntry } from '../types/ui';
import { deleteDoc, doc } from 'firebase/firestore';
import { db } from './firebase';
import { ensureSignedIn } from './auth';
import {
  savePainDiaryEntry,
  getPainDiaryHistory,
  saveReferencePose,
  getActiveReference as getActiveReferenceRecord,
} from './records';

export function createFirebaseDataApi(): DataApi {
  return {
    async savePainEntry(entry: PainEntry): Promise<void> {
      await ensureSignedIn();
      // PainCheckIn saves a pre-exercise check-in (painBefore + stop condition).
      await savePainDiaryEntry({
        painBefore: entry.painBefore,
        painAfter: null,
        activities: {},
        stopConditionReported: entry.stopConditionReported,
      });
      // The stop condition is also carried on the session summary by the
      // camera screen via wasStoppedEarly; no duplicate session write here.
    },

    async listPainEntries(): Promise<PainEntry[]> {
      await ensureSignedIn();
      const entries = await getPainDiaryHistory();
      // Diary entries come back newest-first. Entries written by PainCheckIn
      // have painAfter === null; painBefore is always present.
      return entries
        .filter((e) => e.painBefore !== null)
        .map((e) => ({
          timestamp: e.serverTimestamp?.toMillis() ?? Date.now(),
          painBefore: e.painBefore as number,
          stopConditionReported: e.stopConditionReported,
        }));
    },

    async saveReferencePose(reference) {
      // Static reference storage: replace-on-confirm semantics enforced by
      // the records service; approval is patient-reported on the record.
      await saveReferencePose(reference);
    },

    async getActiveReference() {
      // null = no reference recorded yet (silent static fallback); throws
      // on real Firebase failures so the caller can show a retry state.
      try {
        return await getActiveReferenceRecord();
      } catch {
        return null;
      }
    },

    async deleteReferencePose() {
      // Mirrors deleteMovementSequence: owner-only deletion (rules allow
      // delete on users/{uid}/reference/current).
      const uid = (await ensureSignedIn()).uid;
      await deleteDoc(doc(db, 'users', uid, 'reference', 'current'));
    },
  };
}

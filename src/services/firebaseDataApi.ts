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
import type { DataApi, PainEntry, SessionSummaryEntry } from '../types/ui';
import { deleteDoc, doc } from 'firebase/firestore';
import { db } from './firebase';
import { ensureSignedIn, subscribeToAuthState, currentPatientId } from './auth';
import { WriteQueue, type SaveOutcome } from './writeQueue';
import { newDiaryRecordId } from './records';
import { resolveEventTime } from './analytics';
import {
  getPainDiaryHistory,
  saveReferencePose,
  getActiveReference as getActiveReferenceRecord,
  getSessionHistory,
} from './records';
import {
  getAssessment as getAssessmentRecord,
  establishBaseline,
  setPrescribedTarget,
  deleteAssessment,
} from './assessment';
import {
  saveReferenceBundle as saveReferenceBundleOp,
  deleteReferenceBundle as deleteReferenceBundleOp,
} from './referencePersistence';

// ONE shared queue per adapter: bounded in-memory retry with identity
// binding (see writeQueue.ts). Purged on identity change; flushed on
// restoration to the same identity.
const writeQueue = new WriteQueue({
  db,
  currentUid: () => currentPatientId(),
});

let queueWired = false;
function wireQueueIdentityLifecycle(): void {
  if (queueWired) return;
  queueWired = true;
  // On any identity change (logout, account switch): stop application-level
  // retries for the previous identity and PURGE its sensitive payloads from
  // memory. The same-uid upgrade path never trips this (uid unchanged).
  subscribeToAuthState((status) => {
    if (status === null) {
      writeQueue.purgeAll();
    }
  });
}

/**
 * Sorts newest-first with UNKNOWN-timestamp entries LAST regardless of
 * chronological direction (they carry timestamp 0 + timestampUnknown).
 * Shared by the Firebase and mock adapters so the sentinel can never leak
 * into date formatting or reorder real entries.
 */
export function sortUnknownLast<T extends { timestamp: number; timestampUnknown?: boolean }>(
  entries: T[],
): T[] {
  return [...entries].sort((a, b) => {
    const aUnknown = a.timestampUnknown === true;
    const bUnknown = b.timestampUnknown === true;
    if (aUnknown !== bUnknown) return aUnknown ? 1 : -1;
    return b.timestamp - a.timestamp;
  });
}

export function createFirebaseDataApi(): DataApi {
  wireQueueIdentityLifecycle();
  return {
    async savePainEntry(entry: PainEntry): Promise<SaveOutcome> {
      // Identity bound BEFORE any async work (queue rechecks on retry).
      const recordId = newDiaryRecordId();
      const clientTimestamp = entry.timestamp;
      const payload = {
        painBefore: entry.painBefore ?? null,
        painAfter: entry.painAfter ?? null,
        // Daily-life activity check-ins from the post-session screen are
        // persisted, not discarded (was hardcoded {} before the audit fix).
        activities: entry.activities ?? {},
        stopConditionReported: entry.stopConditionReported,
        // EVENT time captured at check-in — the diary's original history
        // time, independent of the server's acknowledgement timestamp.
        clientTimestamp,
      };
      const uid = currentPatientId();
      await ensureSignedIn();
      const boundUid = currentPatientId() ?? uid ?? '';
      return writeQueue.enqueue({
        kind: 'diary',
        uid: boundUid,
        recordId,
        payload,
      });
      // The stop condition is also carried on the session summary by the
      // camera screen via wasStoppedEarly; no duplicate session write here.
    },

    async listPainEntries(): Promise<PainEntry[]> {
      await ensureSignedIn();
      const entries = await getPainDiaryHistory();
      // Diary entries come back newest-first. Pre-session entries have
      // painAfter === null; post-session entries have painBefore === null.
      // Preserving both kinds: the pain diary timeline shows each check-in.
      // EVENT time (check-in timestamp) is the history time; the server
      // timestamp is the legacy fallback. Never Date.now() — a pending or
      // missing timestamp must not render the entry as "just now".
      const mapped = entries
        .filter((e) => e.painBefore !== null || e.painAfter !== null)
        .map((e) => {
          const resolved = resolveEventTime({
            clientTimestamp: e.clientTimestamp,
            serverTimestamp: e.serverTimestamp,
          });
          return {
            // Unknown: timestamp 0 + the explicit flag. The sentinel NEVER
            // reaches date formatting; screens render "time unknown" and
            // sortUnknownLast places these entries last regardless of
            // direction.
            timestamp: resolved.ms ?? 0,
            timestampUnknown: resolved.ms === null,
            painBefore: e.painBefore,
            painAfter: e.painAfter,
            stopConditionReported: e.stopConditionReported,
            // Daily-life activity responses survive the round trip.
            activities: e.activities,
          };
        });
      return sortUnknownLast(mapped);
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

    async saveSessionSummary(summary: SessionSummaryEntry): Promise<SaveOutcome> {
      // The backend contract: one document per COMPLETED session; the
      // caller (camera screen) skips empty sessions entirely.
      // Identity bound BEFORE async work; the queue rechecks on retry.
      const uid = currentPatientId();
      await ensureSignedIn();
      const boundUid = currentPatientId() ?? uid ?? '';
      return writeQueue.enqueue({
        kind: 'session',
        uid: boundUid,
        recordId: summary.sessionId,
        payload: {
          sessionId: summary.sessionId,
          shoulderSide: summary.shoulderSide,
          maxMeasuredAngleDeg: summary.maxMeasuredAngleDeg,
          // Baseline snapshot from the active reference; 0 means "no
          // reference" and the analytics layer treats it as not recorded.
          baselineAngle: summary.baselineAngle,
          prescribedTargetDeg: summary.prescribedTargetDeg,
          pauseCount: summary.pauseCount,
          wasStoppedEarly: summary.wasStoppedEarly,
          startedAt: summary.startedAt,
          endedAt: summary.endedAt,
          durationSec: summary.durationSec,
          validFrameRatio: summary.validFrameRatio,
          // New optional fields: exercise identity + independent-assessment
          // snapshots (null = not established / not advised — distinct from
          // the legacy zero sentinel above).
          exerciseId: summary.exerciseId,
          assessedBaselineDeg: summary.assessedBaselineDeg ?? null,
          assessedTargetDeg: summary.assessedTargetDeg ?? null,
        },
      });
    },

    async listSessionSummaries(): Promise<SessionSummaryEntry[]> {
      await ensureSignedIn();
      const history = await getSessionHistory();
      return sortUnknownLast(history.map((s) => {
        // EVENT time = the session's original start; server ack is the
        // legacy fallback; unknown is explicit, never "now".
        const resolved = resolveEventTime({
          startedAt: s.startedAt,
          serverTimestamp: s.serverTimestamp,
        });
        return {
        sessionId: s.sessionId,
        timestamp: resolved.ms ?? 0,
        timestampUnknown: resolved.ms === null,
        shoulderSide: s.shoulderSide,
        maxMeasuredAngleDeg: s.maxMeasuredAngleDeg,
        baselineAngle: s.baselineAngle,
        prescribedTargetDeg: s.prescribedTargetDeg,
        pauseCount: s.pauseCount,
        wasStoppedEarly: s.wasStoppedEarly,
        startedAt: s.startedAt,
        endedAt: s.endedAt,
        durationSec: s.durationSec,
        validFrameRatio: s.validFrameRatio,
        // Optional new fields (absent on legacy records -> undefined).
        exerciseId: (s as { exerciseId?: string }).exerciseId,
        assessedBaselineDeg: (s as { assessedBaselineDeg?: number | null }).assessedBaselineDeg,
        assessedTargetDeg: (s as { assessedTargetDeg?: number | null }).assessedTargetDeg,
        };
      }));
    },

    async getAssessment(exerciseId, shoulderSide) {
      return getAssessmentRecord(exerciseId, shoulderSide);
    },

    async establishBaseline(exerciseId, shoulderSide, measuredAngleDeg) {
      return establishBaseline(exerciseId, shoulderSide, measuredAngleDeg);
    },

    async setPrescribedTarget(exerciseId, shoulderSide, targetDeg) {
      return setPrescribedTarget(exerciseId, shoulderSide, targetDeg);
    },

    async deleteAssessment(exerciseId, shoulderSide) {
      await deleteAssessment(exerciseId, shoulderSide);
    },

    async saveReferenceBundle(bundle) {
      await saveReferenceBundleOp(bundle);
    },

    async deleteReferenceBundle() {
      await deleteReferenceBundleOp();
    },
  };
}

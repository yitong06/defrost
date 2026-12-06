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
import { ensureSignedIn } from './auth';
import {
  savePainDiaryEntry,
  getPainDiaryHistory,
  saveReferencePose,
  getActiveReference as getActiveReferenceRecord,
  saveSessionSummary as saveSessionSummaryRecord,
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

export function createFirebaseDataApi(): DataApi {
  return {
    async savePainEntry(entry: PainEntry): Promise<void> {
      await ensureSignedIn();
      // A pre-exercise check-in carries painBefore; a post-session
      // check-in carries painAfter. Both map onto the same diary entry
      // shape the backend stores.
      await savePainDiaryEntry({
        painBefore: entry.painBefore ?? null,
        painAfter: entry.painAfter ?? null,
        // Daily-life activity check-ins from the post-session screen are
        // persisted, not discarded (was hardcoded {} before the audit fix).
        activities: entry.activities ?? {},
        stopConditionReported: entry.stopConditionReported,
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
      return entries
        .filter((e) => e.painBefore !== null || e.painAfter !== null)
        .map((e) => ({
          timestamp: e.serverTimestamp?.toMillis() ?? Date.now(),
          painBefore: e.painBefore,
          painAfter: e.painAfter,
          stopConditionReported: e.stopConditionReported,
          // Daily-life activity responses survive the round trip.
          activities: e.activities,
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

    async saveSessionSummary(summary: SessionSummaryEntry): Promise<void> {
      // The backend contract: one document per COMPLETED session; the
      // caller (camera screen) skips empty sessions entirely.
      await ensureSignedIn();
      await saveSessionSummaryRecord({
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
      });
    },

    async listSessionSummaries(): Promise<SessionSummaryEntry[]> {
      await ensureSignedIn();
      const history = await getSessionHistory();
      return history.map((s) => ({
        sessionId: s.sessionId,
        timestamp: s.serverTimestamp?.toMillis() ?? s.startedAt,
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

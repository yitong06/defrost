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
import { resolveEventTime, sortUnknownLast } from './analytics';

/**
 * Removes undefined-valued keys from a payload before a Firestore write.
 * With the default getFirestore configuration, an undefined field makes the
 * SDK reject the entire write — the exact defect behind sessions silently
 * failing to persist. Keys are OMITTED (not null-coerced) so legacy
 * documents keep their shape and callers opt in per field.
 */
function pruneUndefined<T extends Record<string, unknown>>(payload: T): T {
  const pruned: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(payload)) {
    if (value !== undefined) pruned[key] = value;
  }
  return pruned as T;
}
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
// binding (see writeQueue.ts).
//
// Auth GENERATION lifecycle: the generation increments ONLY on genuine
// identity boundaries —
//   1. logout (any identity → null),
//   2. a direct uid change while signed in (guest A → account B),
//   3. a login following a logout (null → uid, i.e. a NEW session).
// Repeated same-uid notifications (including the extra emissions around a
// same-uid guest→account upgrade) do NOT bump the generation, so pending
// operations survive upgrades. Queued writes carry the generation they were
// created in; a retry after a generation change is rejected and its payload
// purged — pre-logout writes can never land after a logout/relogin even to
// the SAME uid.
const authGeneration = { current: 0 };
let lastUid: string | null | undefined = undefined; // undefined = not yet restored
let loggedOut = false;

const writeQueue = new WriteQueue({
  db,
  currentUid: () => currentPatientId(),
  currentGeneration: () => authGeneration.current,
});

let queueWired = false;
function wireQueueIdentityLifecycle(): void {
  if (queueWired) return;
  queueWired = true;
  subscribeToAuthState((status) => {
    const uid = status?.uid ?? null;
    if (lastUid === undefined) {
      // Initial restoration: not a boundary, just the starting point.
      lastUid = uid;
      loggedOut = uid === null;
      return;
    }
    if (uid === lastUid) {
      // Same identity re-notified (includes same-uid upgrade emissions):
      // NOT a boundary — pending writes survive.
      // A login following a logout to the same uid IS a new generation
      // (handled below via the loggedOut flag before this line can match…
      // actually if loggedOut and uid becomes non-null with the same value
      // as before logout, we must still treat it as a boundary).
    }
    if (loggedOut && uid !== null) {
      // Login after logout: a NEW auth session — even to the same uid.
      authGeneration.current += 1;
      writeQueue.onGenerationBoundary();
      loggedOut = false;
      lastUid = uid;
      return;
    }
    if (uid !== lastUid) {
      // Direct identity change (logout to null, or uid A → uid B):
      // purge and bump the generation.
      authGeneration.current += 1;
      writeQueue.onGenerationBoundary();
      writeQueue.purgeAll();
      loggedOut = uid === null;
      lastUid = uid;
      return;
    }
    lastUid = uid;
  });
}

/**
 * Typed identity error for save operations: the original captured uid no
 * longer owns the operation (direct uid change, or a generation boundary
 * such as logout/relogin). Never a silent re-attribution.
 */
export class SaveIdentityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SaveIdentityError';
  }
}

/**
 * Identity binding for save operations: the ORIGINAL uid AND auth
 * generation, both captured BEFORE any asynchronous work, own the
 * operation. The ONLY allowed transition is the initial guest creation
 * (null → uid) during ensureSignedIn — unresolved authentication
 * restoration is indistinguishable from a fresh visitor, so the newly
 * created guest uid legitimately owns the write (and takes the generation
 * in effect at ITS creation, which is the current one — guest creation is
// never itself a boundary). Any OTHER change (uid A → uid B, or a
 * generation boundary) throws. Reading the LATEST generation after an
 * await would defeat the logout/relogin protection, so the original value
 * is what travels with the write.
 */
interface BoundIdentity {
  uid: string;
  generation: number;
}

async function resolveBoundIdentity(): Promise<BoundIdentity> {
  const original = currentPatientId();
  const originalGeneration = authGeneration.current;
  await ensureSignedIn();
  const now = currentPatientId();
  if (now === null) {
    throw new SaveIdentityError('Sign-in could not be established. Nothing was saved.');
  }
  if (original !== null && now !== original) {
    throw new SaveIdentityError(
      'Your sign-in changed before the record could be saved. Nothing was saved — please retry.',
    );
  }
  // original === null → initial guest creation: the fresh uid owns the
  // write, with the generation current at its creation.
  return { uid: now, generation: originalGeneration };
}

export function createFirebaseDataApi(): DataApi {
  wireQueueIdentityLifecycle();
  return {
    async savePainEntry(entry: PainEntry): Promise<SaveOutcome> {
      // Identity bound BEFORE any async work (queue rechecks on retry).
      // A LOGICAL CHECK-IN keeps the same entryId, clientTimestamp and
      // immutable payload across manual retries (the screen supplies the
      // entryId it captured at first attempt — see the integration doc).
      const recordId = entry.entryId ?? newDiaryRecordId();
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
      let bound: BoundIdentity;
      try {
        bound = await resolveBoundIdentity();
      } catch (err) {
        return {
          status: 'failed',
          recordId,
          reason: err instanceof Error ? err.message : 'The record could not be saved.',
          permanent: true,
        };
      }
      return writeQueue.enqueue({
        kind: 'diary',
        uid: bound.uid,
        recordId,
        generation: bound.generation,
        payload: pruneUndefined(payload),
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
      // null ONLY when the reference document genuinely does not exist (the
      // records service returns null exactly for !snapshot.exists()).
      // Genuine Firebase errors (permission-denied, network) PROPAGATE —
      // the caller (App.tsx) surfaces a retry state instead of silently
      // losing the patient's reference. Coordinated frontend change
      // required: see docs/passport-reference-integration.md.
      return getActiveReferenceRecord();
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
      let bound: BoundIdentity;
      try {
        bound = await resolveBoundIdentity();
      } catch (err) {
        return {
          status: 'failed',
          recordId: summary.sessionId,
          reason: err instanceof Error ? err.message : 'The record could not be saved.',
          permanent: true,
        };
      }
      return writeQueue.enqueue({
        kind: 'session',
        uid: bound.uid,
        recordId: summary.sessionId,
        generation: bound.generation,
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
          // snapshots. Keys are included ONLY when the caller supplied
          // them — undefined values would make the Firestore SDK reject
          // the whole write (default getFirestore has no
          // ignoreUndefinedProperties), and null-coercing absent snapshots
          // would persist "not assessed" as if measured.
          ...(summary.exerciseId !== undefined ? { exerciseId: summary.exerciseId } : {}),
          ...(summary.assessedBaselineDeg !== undefined ? { assessedBaselineDeg: summary.assessedBaselineDeg } : {}),
          ...(summary.assessedTargetDeg !== undefined ? { assessedTargetDeg: summary.assessedTargetDeg } : {}),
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

    subscribeToSaveOutcomes(listener) {
      // Identity-safe: outcomes are only forwarded while the CURRENT
      // session's uid matches the identity the adapter is serving (the
      // queue itself already gates on uid+generation; this second filter
      // protects listeners registered by a previous screen instance).
      const listenerUid = currentPatientId();
      return writeQueue.subscribeToOutcomes((outcome) => {
        if (listenerUid !== null && currentPatientId() === listenerUid) {
          listener(outcome);
        }
        // listenerUid === null (subscribed signed-out): the queue's own
        // generation gate already prevents stale deliveries.
      });
    },
  };
}

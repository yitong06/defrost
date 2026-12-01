// Member 3 (Yonghee) — Firestore data layer.
// Persists the movement reference and per-session summaries plus pain/activity
// diary entries. Every record is scoped to the signed-in patient's uid and
// written to subcollections under users/{uid}, so security rules are simple.
//
// Shapes follow docs/movement-engine.md (Member 1's contract):
// - baselineAngle, prescribedTargetDeg and measured angles stay separate fields.
// - prescribedTargetDeg is HUMAN-ENTERED (from professional instruction, keyed
//   in by the patient) — never derived from performance data by this module.
// - Movement observations are aggregated locally by Member 1's engine during a
//   session; only ONE summary document is written when the session ends.
import {
  collection,
  doc,
  addDoc,
  setDoc,
  getDoc,
  getDocs,
  query,
  orderBy,
  limit,
  serverTimestamp,
  Timestamp,
} from 'firebase/firestore';
import { db, auth } from './firebase';

// Reuse Member 1's types when the shared structure lands; these local mirrors
// keep the module compilable standalone and match the documented contract.
import type { Landmark, ShoulderSide } from '../movement/types';

export interface ReferencePoseRecord {
  shoulderSide: ShoulderSide;
  landmarks: Landmark[]; // torso-relative, normalised — no images
  baselineAngle: number; // patient's initial recorded ability
  prescribedTargetDeg: number; // HUMAN-ENTERED on professional instruction
  reportedApproval: { approved: boolean; note?: string };
  recordedAt: number; // epoch ms (from the engine contract)
}

/** Aggregated once per session — computed locally by the movement engine. */
export interface SessionSummaryRecord {
  sessionId: string;
  shoulderSide: ShoulderSide;
  maxMeasuredAngleDeg: number | null; // best reach this session
  baselineAngle: number; // snapshot at session time
  prescribedTargetDeg: number; // snapshot of the human-entered target
  pauseCount: number; // how often tracking paused
  wasStoppedEarly: boolean; // stop condition / concerning pain reported
  startedAt: number; // epoch ms
  endedAt: number; // epoch ms
  durationSec: number;
}

export interface PainDiaryEntry {
  painBefore: number | null; // 0–10 self-report
  painAfter: number | null;
  activities: Record<string, boolean>; // e.g. { combingHair: true, dressing: false }
  note?: string;
}

function requireUid(): string {
  const uid = auth.currentUser?.uid;
  if (!uid) throw new Error('Not signed in — call ensureSignedIn() first.');
  return uid;
}

// ---------------------------------------------------------------------------
// Reference pose — ONE active reference per patient, simple overwrite.
// stored at users/{uid}/reference/current. Historical session documents keep
// their own baseline/target snapshots, so no archive is needed for the MVP.
// ---------------------------------------------------------------------------

/** Creates or replaces the patient's active reference. Called only after the
 * patient confirms (re-)recording. prescribedTargetDeg must come from
 * professional instruction entered by a human — this module never derives it. */
export async function saveReferencePose(
  pose: ReferencePoseRecord,
): Promise<void> {
  const uid = requireUid();
  await setDoc(doc(db, 'users', uid, 'reference', 'current'), {
    ...pose,
    serverCreatedAt: serverTimestamp(),
  });
}

/** Loads the patient's active reference, or null if none recorded yet. */
export async function getActiveReference(): Promise<ReferencePoseRecord | null> {
  const uid = requireUid();
  const snapshot = await getDoc(doc(db, 'users', uid, 'reference', 'current'));
  return snapshot.exists() ? (snapshot.data() as ReferencePoseRecord) : null;
}

// ---------------------------------------------------------------------------
// Session summaries — ONE document per completed session, timestamped.
// ---------------------------------------------------------------------------

export async function saveSessionSummary(
  summary: SessionSummaryRecord,
): Promise<string> {
  const uid = requireUid();
  const ref = await addDoc(collection(db, 'users', uid, 'sessions'), {
    ...summary,
    serverTimestamp: serverTimestamp(),
  });
  return ref.id;
}

/** Newest-first session summaries, up to maxCount — dashboard and passport. */
export async function getSessionHistory(
  maxCount = 100,
): Promise<(SessionSummaryRecord & { serverTimestamp: Timestamp | null })[]> {
  const uid = requireUid();
  const snapshot = await getDocs(
    query(
      collection(db, 'users', uid, 'sessions'),
      orderBy('serverTimestamp', 'desc'),
      limit(maxCount),
    ),
  );
  return snapshot.docs.map(
    (d) => d.data() as SessionSummaryRecord & { serverTimestamp: Timestamp | null },
  );
}

// ---------------------------------------------------------------------------
// Pain diary + daily-life activity check-ins — one entry per diary save.
// ---------------------------------------------------------------------------

export async function savePainDiaryEntry(entry: PainDiaryEntry): Promise<string> {
  const uid = requireUid();
  const ref = await addDoc(collection(db, 'users', uid, 'painDiary'), {
    ...entry,
    serverTimestamp: serverTimestamp(),
  });
  return ref.id;
}

export async function getPainDiaryHistory(
  maxCount = 100,
): Promise<(PainDiaryEntry & { serverTimestamp: Timestamp | null })[]> {
  const uid = requireUid();
  const snapshot = await getDocs(
    query(
      collection(db, 'users', uid, 'painDiary'),
      orderBy('serverTimestamp', 'desc'),
      limit(maxCount),
    ),
  );
  return snapshot.docs.map(
    (d) => d.data() as PainDiaryEntry & { serverTimestamp: Timestamp | null },
  );
}

// Member 3 (Yonghee) — Firestore data layer.
// Persists movement references, session observations and pain/activity diary
// entries. Every record is scoped to the signed-in patient's uid and written
// to subcollections under users/{uid}, so security rules are simple.
//
// Shapes follow docs/movement-engine.md (Member 1's contract):
// - ReferencePose and MovementObservation fields are kept as-is.
// - baselineAngle, prescribedTargetDeg and measured angles stay separate fields.
// - prescribedTargetDeg is NEVER changed by this module — only stored/loaded.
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
  prescribedTargetDeg: number; // set only on professional instruction
  reportedApproval: { approved: boolean; note?: string };
  recordedAt: number; // epoch ms (from the engine contract)
}

export interface MovementObservationRecord {
  sessionId: string;
  status: 'idle' | 'running' | 'paused' | 'stopped';
  angleDeg: number | null; // measured current angle, null when tracking lost
  baselineAngle: number;
  prescribedTargetDeg: number; // snapshot of the target used this session
  visibilityScore: number; // tracking quality [0,1]
  timestamp: number; // epoch ms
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

function userDoc(uid: string) {
  return doc(db, 'users', uid);
}

// ---------------------------------------------------------------------------
// Reference pose — ONE active reference per patient, replaceable.
// stored at users/{uid}/reference/current; the replaced copy is archived so
// the old reference is kept until (and after) it is replaced.
// ---------------------------------------------------------------------------

/** Creates the patient's active reference the first time. */
export async function createReferencePose(
  pose: ReferencePoseRecord,
): Promise<void> {
  const uid = requireUid();
  await setDoc(doc(userDoc(uid), 'reference', 'current'), {
    ...pose,
    serverCreatedAt: serverTimestamp(),
  });
}

/**
 * Replaces the active reference: archives the old one (with endTimestamp)
 * and writes the new one. Called only after the patient confirms re-recording.
 * prescribedTargetDeg on the NEW reference comes from the new recording —
 * this module never modifies or derives it.
 */
export async function replaceReferencePose(
  pose: ReferencePoseRecord,
): Promise<void> {
  const uid = requireUid();
  const currentRef = doc(userDoc(uid), 'reference', 'current');
  const snapshot = await getDoc(currentRef);
  if (snapshot.exists()) {
    await setDoc(
      doc(userDoc(uid), 'referenceArchive', snapshot.data().recordedAt.toString()),
      { ...snapshot.data(), endTimestamp: Date.now() },
    );
  }
  await setDoc(currentRef, {
    ...pose,
    serverCreatedAt: serverTimestamp(),
  });
}

/** Loads the patient's active reference, or null if none recorded yet. */
export async function getActiveReference(): Promise<ReferencePoseRecord | null> {
  const uid = requireUid();
  const snapshot = await getDoc(doc(userDoc(uid), 'reference', 'current'));
  return snapshot.exists() ? (snapshot.data() as ReferencePoseRecord) : null;
}

// ---------------------------------------------------------------------------
// Session observations — one document per session tick, timestamped.
// History is queryable by server timestamp for trends.
// ---------------------------------------------------------------------------

export async function saveSessionObservation(
  observation: MovementObservationRecord,
): Promise<string> {
  const uid = requireUid();
  const ref = await addDoc(collection(userDoc(uid), 'sessions'), {
    ...observation,
    serverTimestamp: serverTimestamp(),
  });
  return ref.id;
}

/** Newest-first observations, up to maxCount — for the dashboard and passport. */
export async function getSessionHistory(
  maxCount = 200,
): Promise<(MovementObservationRecord & { serverTimestamp: Timestamp | null })[]> {
  const uid = requireUid();
  const snapshot = await getDocs(
    query(
      collection(userDoc(uid), 'sessions'),
      orderBy('serverTimestamp', 'desc'),
      limit(maxCount),
    ),
  );
  return snapshot.docs.map((d) => d.data() as MovementObservationRecord & { serverTimestamp: Timestamp | null });
}

// ---------------------------------------------------------------------------
// Pain diary + daily-life activity check-ins — one entry per diary save.
// ---------------------------------------------------------------------------

export async function savePainDiaryEntry(entry: PainDiaryEntry): Promise<string> {
  const uid = requireUid();
  const ref = await addDoc(collection(userDoc(uid), 'painDiary'), {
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
      collection(userDoc(uid), 'painDiary'),
      orderBy('serverTimestamp', 'desc'),
      limit(maxCount),
    ),
  );
  return snapshot.docs.map((d) => d.data() as PainDiaryEntry & { serverTimestamp: Timestamp | null });
}

// Member 3 (Yonghee) — Firestore data layer.
// Persists the movement reference and per-session summaries plus pain/activity
// diary entries. Every record is scoped to the signed-in patient's uid and
// written to subcollections under users/{uid}, so security rules are simple.
//
// Shapes come from src/movement/types.ts (Member 1's shared contract) and
// src/types/ui.ts (Member 2's DataApi contract).
// - baselineAngle, prescribedTargetDeg and measured angles stay separate fields.
// - prescribedTargetDeg is HUMAN-ENTERED (professional instruction, keyed in by
//   the patient) — never derived from performance data by this module.
// - Landmarks are stored RAW (MediaPipe normalised coordinates) together with
//   the capture-time video dimensions; torso-relative normalisation is computed
//   at render time by ghostOverlay.ts, never pre-applied before storage.
// - Session observations are aggregated locally by Member 1's SessionAggregator;
//   only ONE summary is written when the session ends, and empty sessions
//   (summarise() === null) are never persisted.
import {
  collection,
  doc,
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
import type { ReferencePoseRecord } from '../movement/types';

/** Aggregated once per session by SessionAggregator.summarise(), plus the
 * baseline snapshot the caller adds from the active reference. */
export interface SessionSummaryRecord {
  sessionId: string;
  shoulderSide: 'left' | 'right';
  maxMeasuredAngleDeg: number | null; // best valid reach; null if tracking never succeeded
  baselineAngle: number; // snapshot at session time (from the active reference)
  prescribedTargetDeg: number; // snapshot of the human-entered target
  pauseCount: number; // running→paused transitions (engine's authoritative count)
  wasStoppedEarly: boolean; // stop condition / concerning pain reported
  startedAt: number; // epoch ms
  endedAt: number; // epoch ms
  durationSec: number;
  validFrameRatio: number | null; // valid frames / processed frames (quality signal)
  /**
   * Optional exercise identity (new sessions) — prevents mixing
   * incompatible measurements; absent on legacy records.
   */
  exerciseId?: string;
  /**
   * Independent-assessment snapshots at session time. null = not
   * established / not advised (distinct from the legacy zero sentinel in
   * baselineAngle/prescribedTargetDeg, kept for engine compatibility).
   */
  assessedBaselineDeg?: number | null;
  assessedTargetDeg?: number | null;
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
// Pass null-safe data only: do not call for empty sessions (no valid frames).
// ---------------------------------------------------------------------------

/**
 * Saves one session summary under a STABLE document id (the session's own
 * sessionId) so retries are idempotent — a repeated write lands on the same
 * document instead of duplicating the record. Returns the record id.
 */
export async function saveSessionSummary(
  summary: SessionSummaryRecord,
): Promise<string> {
  const uid = requireUid();
  await setDoc(doc(db, 'users', uid, 'sessions', summary.sessionId), {
    ...summary,
    serverTimestamp: serverTimestamp(),
  });
  return summary.sessionId;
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

/**
 * Saves one diary entry under a record id generated ONCE at capture time
 * (uuid) so retries are idempotent. The caller supplies the id via
 * entry.clientTimestamp's companion (see newDiaryRecordId); entries without
 * one fall back to a fresh uuid (non-retryable legacy path).
 */
export async function savePainDiaryEntry(
  entry: PainDiaryEntry,
  recordId?: string,
): Promise<string> {
  const uid = requireUid();
  const id = recordId ?? newDiaryRecordId();
  await setDoc(doc(db, 'users', uid, 'painDiary', id), {
    ...entry,
    serverTimestamp: serverTimestamp(),
  });
  return id;
}

/** Capture-time diary record id (uuid) — generated once, retained across
 * retries so a retried write lands on the same document. */
export function newDiaryRecordId(): string {
  const cryptoApi = globalThis.crypto;
  if (cryptoApi && typeof cryptoApi.randomUUID === 'function') {
    return cryptoApi.randomUUID();
  }
  // Fallback for environments without crypto.randomUUID (older browsers):
  // time + random suffix, still unique per capture.
  return `diary-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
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

export interface PainDiaryEntry {
  painBefore: number | null; // 0–10 self-report
  painAfter: number | null;
  activities: Record<string, boolean>; // e.g. { combingHair: true, dressing: false }
  /** Stop condition / concerning pain reported at check-in time. */
  stopConditionReported: boolean;
  note?: string;
  /**
   * EVENT time (epoch ms) captured at check-in — the diary's original
   * patient history time, distinct from the server's acknowledgement
   * timestamp. Required on new entries; legacy documents lack it.
   */
  clientTimestamp?: number;
}

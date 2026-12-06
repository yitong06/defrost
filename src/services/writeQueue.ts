// Member 3 (Yonghee) — bounded IN-MEMORY write recovery.
// Retries transiently-failed patient-record writes (session summaries, pain
// diary entries) with strict identity binding. Deliberately NOT persistent:
// nothing survives a refresh or browser close (no localStorage, no
// persistent IndexedDB — health data stays out of unprotected storage).
//
// Failure model:
// - TRANSIENT (Firestore 'unavailable' / 'network-request-failed' /
//   'deadline-exceeded'): retried up to MAX_ATTEMPTS with backoff.
// - PERMANENT (permission-denied, validation, and everything else):
//   never retried; surfaced to the caller.
// - AMBIGUOUS (an error after the SDK may have accepted the write, e.g. an
//   app-level timeout while the promise stays unresolved): resolved by
//   checking whether the stable-ID document already exists on the server
//   with an IDENTICAL payload (server-generated fields excluded). Identical
//   → treated as saved; conflicting → surfaced as a conflict, never
//   overwritten (session/diary rules are create-only for a reason).
//
// Identity lifecycle: every queued write binds to the UID that created it.
// Retries recheck the CURRENT uid; a guest→account upgrade (uid unchanged)
// keeps pending writes, while logout/account switching STOPS retries and
// purges the previous identity's payloads from memory — no cross-account
// replay, no cross-account failure details.
import { doc, setDoc, getDocFromServer, serverTimestamp, type Firestore } from 'firebase/firestore';
import type { SessionSummaryRecord, PainDiaryEntry } from './records';

export type SaveOutcome =
  | { status: 'saved'; recordId: string }
  | { status: 'pending'; recordId: string; attempts: number }
  | { status: 'failed'; recordId: string; reason: string; permanent: boolean };

export type QueuedKind = 'session' | 'diary';

export interface QueuedWrite {
  kind: QueuedKind;
  uid: string;
  /** Stable document ID (session sessionId / diary capture-time uuid). */
  recordId: string;
  payload: SessionSummaryRecord | PainDiaryEntry;
  attempts: number;
  lastErrorCode?: string;
  /** Auth generation the write was created in (identity invalidation). */
  generation: number;
}

const MAX_ATTEMPTS = 3;
const RETRY_DELAYS_MS = [500, 2000]; // backoff between attempts


// Server-timestamp sentinel for every queued write (rules require it).
const SERVER_TIMESTAMP_SENTINEL = serverTimestamp();

/** Server-generated fields excluded from ambiguous-commit comparison. */
const SERVER_FIELDS = new Set(['serverTimestamp']);

function storedComparableOf(stored: Record<string, unknown>): Record<string, unknown> {
  return payloadWithoutServerFields(stored);
}

/**
 * Structural deep equality for ambiguous-commit comparison:
 * - object keys are order-independent; nested objects/arrays compared
 *   recursively (an equal activities map is NOT a conflict);
 * - Firestore Timestamps normalise to millis and compare with numbers;
 * - undefined and absent are equivalent; conflicts remain exact failures.
 */
function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === null || b === null || a === undefined || b === undefined) {
    return a === b; // null/undefined only equal to themselves
  }
  const aMillis = timestampMillis(a);
  const bMillis = timestampMillis(b);
  if (aMillis !== undefined && bMillis !== undefined) {
    return aMillis === bMillis;
  }
  if (typeof a !== typeof b) return false;
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    return a.every((item, i) => deepEqual(item, b[i]));
  }
  if (typeof a === 'object' && typeof b === 'object') {
    const aObj = a as Record<string, unknown>;
    const bObj = b as Record<string, unknown>;
    const aKeys = Object.keys(aObj).filter((k) => aObj[k] !== undefined);
    const bKeys = Object.keys(bObj).filter((k) => bObj[k] !== undefined);
    if (aKeys.length !== bKeys.length) return false;
    return aKeys.every((k) => k in bObj && deepEqual(aObj[k], bObj[k]));
  }
  return false;
}

/** Firestore-Timestamp-like millis, or undefined when not timestamp-like. */
function timestampMillis(v: unknown): number | undefined {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (v !== null && typeof v === 'object' && 'toMillis' in (v as object)) {
    const ms = (v as { toMillis?: () => number }).toMillis?.();
    return typeof ms === 'number' && Number.isFinite(ms) ? ms : undefined;
  }
  return undefined;
}

function isTransientFirestoreCode(code: string | undefined): boolean {
  return (
    code === 'unavailable' ||
    code === 'network-request-failed' ||
    code === 'deadline-exceeded'
  );
}

function firestoreCode(err: unknown): string | undefined {
  return err instanceof Error && 'code' in err
    ? String((err as { code?: unknown }).code)
    : undefined;
}

function payloadWithoutServerFields(
  payload: Record<string, unknown>,
): Record<string, unknown> {
  const copy: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(payload)) {
    if (!SERVER_FIELDS.has(key)) copy[key] = value;
  }
  return copy;
}

/** Shape of the store handed to the queue (db + identity provider). */
export interface WriteQueueDeps {
  db: Firestore;
  /** Current signed-in uid at check time (null when signed out). */
  currentUid: () => string | null;
  /**
   * Current auth GENERATION (increments only on genuine identity
   * boundaries: logout, direct uid change, login-after-logout). Queued
   * writes created in an older generation are invalidated on retry even
   * when the uid matches (logout/relogin to the same uid).
   */
  currentGeneration?: () => number;
}

export class WriteQueue {
  private readonly queue = new Map<string, QueuedWrite>();
  private readonly inflight = new Set<string>(); // SDK-accepted, unresolved
  private flushing = false;
  private readonly deps: WriteQueueDeps;
  // Outcome listeners: the enqueue() return value is ONE-TIME — a write
  // that resolves as 'pending' later transitions to saved/failed in a
  // background retry, and the frontend must hear the FINAL outcome.
  private readonly listeners = new Set<(outcome: SaveOutcome) => void>();

  constructor(deps: WriteQueueDeps) {
    this.deps = deps;
  }

  /**
   * Subscribe to every write's FINAL outcome (saved / failed) — including
   * writes whose enqueue() already returned 'pending'. Returns an
   * unsubscribe function. Listeners never receive payload contents, only
   * outcomes (no cross-account exposure: see notify()).
   */
  subscribeToOutcomes(listener: (outcome: SaveOutcome) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** Notify listeners of a terminal outcome. Listener errors are contained. */
  private notify(outcome: SaveOutcome): void {
    for (const listener of [...this.listeners]) {
      try {
        listener(outcome);
      } catch {
        // A broken listener must not break the write lifecycle.
      }
    }
  }

  /** Collection path segment for the write kind. */
  private collectionOf(kind: QueuedKind): string {
    return kind === 'session' ? 'sessions' : 'painDiary';
  }

  private docRef(write: QueuedWrite) {
    return doc(this.deps.db, 'users', write.uid, this.collectionOf(write.kind), write.recordId);
  }

  /**
   * Enqueue and attempt a write. Returns the terminal outcome when it
   * resolves; a still-pending write resolves with status 'pending' (the
   * caller surfaces it; flush() continues retrying in the background).
   */
  async enqueue(write: Omit<QueuedWrite, 'attempts'>): Promise<SaveOutcome> {
    if (this.queue.has(write.recordId) || this.inflight.has(write.recordId)) {
      // Already awaiting resolution — never submit a duplicate.
      return { status: 'pending', recordId: write.recordId, attempts: 0 };
    }
    const entry: QueuedWrite = { ...write, attempts: 0 };
    this.queue.set(write.recordId, entry);
    return this.attempt(entry);
  }

  /** True when the write's identity is still valid (uid AND generation). */
  private identityStillValid(entry: QueuedWrite): boolean {
    if (this.deps.currentUid() !== entry.uid) return false;
    const generation = this.deps.currentGeneration?.() ?? entry.generation;
    return generation === entry.generation;
  }

  private async attempt(entry: QueuedWrite): Promise<SaveOutcome> {
    entry.attempts += 1;

    // Identity recheck BEFORE each submission: the operation belongs to its
    // ORIGINAL uid AND generation; a changed identity (direct uid switch or
    // a generation boundary such as logout/relogin) stops retries and never
    // re-introduces the payload.
    if (!this.identityStillValid(entry)) {
      this.queue.delete(entry.recordId);
      const outcome: SaveOutcome = {
        status: 'failed',
        recordId: entry.recordId,
        reason: 'Your sign-in changed before the record could be saved.',
        permanent: true,
      };
      this.notify(outcome);
      return outcome;
    }

    try {
      this.inflight.add(entry.recordId);
      await setDoc(this.docRef(entry), {
        ...entry.payload,
        serverTimestamp: SERVER_TIMESTAMP_SENTINEL,
      });
      this.inflight.delete(entry.recordId);
      // The write may have resolved AFTER a logout/purge: the identity the
      // queue is now serving decides whether this outcome is publishable.
      // A stale-identity success is discarded silently (the write belonged
      // to the previous account; purged payloads stay purged and no
      // previous-account detail reaches the new session's listeners).
      if (!this.identityStillValid(entry)) {
        this.queue.delete(entry.recordId);
        return { status: 'failed', recordId: entry.recordId, reason:
          'Your sign-in changed before the record could be saved.', permanent: true };
      }
      this.queue.delete(entry.recordId);
      const outcome: SaveOutcome = { status: 'saved', recordId: entry.recordId };
      this.notify(outcome);
      return outcome;
    } catch (err) {
      this.inflight.delete(entry.recordId);
      const code = firestoreCode(err);

      if (isTransientFirestoreCode(code) && entry.attempts < MAX_ATTEMPTS) {
        // Bounded retry with backoff; stays pending meanwhile.
        const delay = RETRY_DELAYS_MS[Math.min(entry.attempts - 1, RETRY_DELAYS_MS.length - 1)] ?? 2000;
        setTimeout(() => {
          void this.flush();
        }, delay);
        return { status: 'pending', recordId: entry.recordId, attempts: entry.attempts };
      }

      // Permanent OR ambiguous: resolve by checking the server document.
      const resolution = await this.resolveAmbiguous(entry);
      // Same post-await identity gate (uid AND generation): a resolution
      // for a previous identity/generation is NEVER notified.
      if (!this.identityStillValid(entry)) {
        this.queue.delete(entry.recordId);
        return { status: 'failed', recordId: entry.recordId, reason:
          'Your sign-in changed before the record could be saved.', permanent: true };
      }
      if (resolution.status !== 'pending') {
        // Terminal resolution (saved / permanently failed): the entry is
        // done. An UNCONFIRMED pending resolution keeps the entry queued
        // (resolveAmbiguous already restored it) so a later flush can
        // server-verify it — never resubmitting an SDK-accepted write.
        this.queue.delete(entry.recordId);
        this.notify(resolution);
      }
      return resolution;
    }
  }

  /**
   * Ambiguous-commit resolution: an error does not prove the write failed
   * (the SDK may have accepted it, or the promise may still be unresolved
   * offline). Read the stable-ID document from the server:
   * - exists with an IDENTICAL payload (server fields excluded) → SAVED;
   * - exists with a CONFLICTING payload → failed as a conflict (never
   *   overwritten — history is immutable);
   * - does not exist → the error stands (permanent) or bounded-retry
   *   continues for transient codes.
   */
  private async resolveAmbiguous(entry: QueuedWrite): Promise<SaveOutcome> {
    // Server-confirmed read ONLY: a cached document is not confirmation.
    try {
      const snap = await getDocFromServer(this.docRef(entry));
      if (!snap.exists()) {
        return {
          status: 'failed',
          recordId: entry.recordId,
          reason: 'The record could not be saved.',
          permanent: true,
        };
      }
      const stored = snap.data() as Record<string, unknown>;
      const original = payloadWithoutServerFields(
        entry.payload as unknown as Record<string, unknown>,
      );
      const identical = deepEqual(original, storedComparableOf(stored));
      if (identical) {
        return { status: 'saved', recordId: entry.recordId };
      }
      return {
        status: 'failed',
        recordId: entry.recordId,
        reason: 'A different record with this identifier already exists.',
        permanent: true,
      };
    } catch {
      // The server could not be reached to CONFIRM either way: honest
      // unconfirmed state — retained as pending (the queue keeps the entry
      // for a later flush), never reported as saved or permanently failed.
      this.queue.set(entry.recordId, entry);
      return {
        status: 'pending',
        recordId: entry.recordId,
        attempts: entry.attempts,
      };
    }
  }

  /**
   * Flush all pending writes for the CURRENT identity. Single-flight: a
   * concurrent flush call returns immediately. Retries stop permanently for
   * writes whose uid no longer matches; those payloads are PURGED from
   * memory (never replayed against another account).
   */
  async flush(): Promise<void> {
    if (this.flushing) return;
    this.flushing = true;
    try {
      for (const [recordId, entry] of [...this.queue.entries()]) {
        if (this.inflight.has(recordId)) continue; // awaiting ack: NEVER resubmit
        if (!this.identityStillValid(entry)) {
          // Previous identity or generation (logout/relogin): stop retrying
          // AND purge the payload.
          this.queue.delete(recordId);
          continue;
        }
        if (entry.attempts >= MAX_ATTEMPTS) {
          this.queue.delete(recordId); // bounded: give up quietly (already surfaced)
          continue;
        }
        await this.attempt(entry);
      }
    } finally {
      this.flushing = false;
    }
  }

  /** Pending writes for the current identity (UI surfacing). */
  pendingFor(uid: string): QueuedWrite[] {
    return [...this.queue.values()].filter((w) => w.uid === uid && !this.inflight.has(w.recordId));
  }

  /** Purge EVERYTHING on logout (sensitive payloads leave memory). */
  purgeAll(): void {
    this.queue.clear();
    this.inflight.clear();
  }

  /**
   * A genuine identity boundary occurred (logout, direct uid change, or
   * login-after-logout): queued writes from earlier generations are
   * dropped from the retry set, so a stale write is never retried even if
   // the uid happens to match again after a logout/relogin cycle.
   */
  onGenerationBoundary(): void {
    const current = this.deps.currentGeneration?.() ?? 0;
    for (const [recordId, entry] of [...this.queue.entries()]) {
      if (entry.generation !== current) {
        this.queue.delete(recordId);
      }
    }
  }
}


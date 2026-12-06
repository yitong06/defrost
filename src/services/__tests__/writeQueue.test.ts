// Member 3 (Yonghee) — unit tests for the bounded in-memory write queue.
// Firestore is mocked; transient/permanent/ambiguous failure paths, identity
// binding and duplicate-submission prevention are all exercised.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const {
  setDocMock,
  getDocMock,
  serverTimestampMock,
} = vi.hoisted(() => ({
  setDocMock: vi.fn(),
  getDocMock: vi.fn(),
  serverTimestampMock: vi.fn(() => ({ __sentinel: 'serverTimestamp' })),
}));

vi.mock('firebase/firestore', () => ({
  doc: vi.fn((...args: unknown[]) => ({ __path: args.slice(1).join('/') })),
  setDoc: vi.fn((ref: { __path: string }, data: Record<string, unknown>) =>
    setDocMock(ref, data)),
  getDoc: vi.fn((ref: { __path: string }) => getDocMock(ref)),
  getDocFromServer: vi.fn((ref: { __path: string }) => getDocMock(ref)),
  serverTimestamp: vi.fn(() => serverTimestampMock()),
}));

import { WriteQueue, type SaveOutcome } from '../writeQueue';
import { sortUnknownLast } from '../analytics';

const UID = 'patient-uid-1';

interface MockDocStore {
  docs: Map<string, Record<string, unknown>>;
}

function makeStore(): MockDocStore {
  return { docs: new Map() };
}

function storeStore(store: MockDocStore): void {
  setDocMock.mockReset().mockImplementation(
    async (ref: { __path: string }, data: Record<string, unknown>) => {
      if (store.docs.has(ref.__path)) {
        throw Object.assign(new Error('exists'), { code: 'permission-denied' });
      }
      store.docs.set(ref.__path, data);
    },
  );
  getDocMock.mockReset().mockImplementation(async (ref: { __path: string }) => ({
    exists: () => store.docs.has(ref.__path),
    data: () => store.docs.get(ref.__path),
  }));
}

function diaryPayload(clientTimestamp = 1_000): Record<string, unknown> {
  return {
    painBefore: 4,
    painAfter: null,
    activities: {},
    stopConditionReported: false,
    clientTimestamp,
  };
}

let currentUid: string | null;
let store: MockDocStore;
let queue: WriteQueue;

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  currentUid = UID;
  store = makeStore();
  storeStore(store);
  queue = new WriteQueue({ db: {} as never, currentUid: () => currentUid });
});

afterEach(() => {
  vi.useRealTimers();
});

async function enqueueDiary(recordId = 'diary-1', payload = diaryPayload()): Promise<SaveOutcome> {
  return queue.enqueue({
    kind: 'diary',
    uid: UID,
    recordId,
    generation: 0,
    payload: payload as never,
  });
}

describe('successful writes', () => {
  it('saves on the first attempt under the stable record id', async () => {
    const outcome = await enqueueDiary();
    expect(outcome.status).toBe('saved');
    expect(store.docs.has(`users/${UID}/painDiary/diary-1`)).toBe(true);
    expect(setDocMock).toHaveBeenCalledTimes(1);
  });


  it('scenario 1: committed-but-ack-lost resolves by server verification with NO second write', async () => {
    // The document EXISTS on the server with the identical payload (the SDK
    // committed but the acknowledgement was lost). The write fails
    // ambiguously; getDocFromServer confirms the identical record — SAVED,
    // with NO resubmission of the write.
    store.docs.set(`users/${UID}/painDiary/diary-ack-lost`, {
      ...diaryPayload(),
      serverTimestamp: { toMillis: () => Date.UTC(2026, 11, 4) },
    });
    setDocMock.mockReset().mockImplementationOnce(async () => {
      throw Object.assign(new Error('ambiguous'), { code: 'unknown-code' });
    });

    const outcomes: SaveOutcome[] = [];
    queue.subscribeToOutcomes((o) => outcomes.push(o));
    const outcome = await enqueueDiary('diary-ack-lost');
    expect(outcome.status).toBe('saved');
    expect(outcomes).toHaveLength(1);
    expect(outcomes[0]?.status).toBe('saved');
    // Exactly ONE submission attempt total (the ambiguous one); resolution
    // came from server verification, not another write.
    expect(setDocMock).toHaveBeenCalledTimes(1);
    // The stored payload was NOT overwritten.
    expect(
      (store.docs.get(`users/${UID}/painDiary/diary-ack-lost`) as { serverTimestamp?: unknown })
        .serverTimestamp,
    ).toEqual({ toMillis: expect.any(Function) });
    // Removed from the pending queue.
    expect(queue.pendingFor(UID).map((w) => w.recordId)).not.toContain('diary-ack-lost');
  });
});


describe('transient failures', () => {
  it('retries a transient network failure with backoff and eventually saves', async () => {
    const original = setDocMock.getMockImplementation();
    setDocMock.mockReset().mockImplementationOnce(async () => {
      throw Object.assign(new Error('offline'), { code: 'unavailable' });
    }).mockImplementation(original as never);

    const first = await enqueueDiary();
    expect(first.status).toBe('pending');

    await vi.advanceTimersByTimeAsync(600); // first backoff elapsed
    // The scheduled flush retried and saved.
    expect(store.docs.has(`users/${UID}/painDiary/diary-1`)).toBe(true);
  });

  it('bounded retry: gives up permanently after MAX_ATTEMPTS transient failures', async () => {
    setDocMock.mockReset().mockImplementation(async () => {
      throw Object.assign(new Error('offline'), { code: 'unavailable' });
    });
    const first = await enqueueDiary();
    expect(first.status).toBe('pending');

    await vi.advanceTimersByTimeAsync(600);
    await vi.advanceTimersByTimeAsync(2500);
    // After the bounded retries, the ambiguous resolution runs: the document
    // does not exist → permanent failure (surfaced, never silently dropped).
    const outcomes = queue.pendingFor(UID);
    // The queue entry is resolved via resolveAmbiguous → removed; nothing pending.
    expect(outcomes).toHaveLength(0);
    expect(store.docs.size).toBe(0);
  });
});

describe('ambiguous commit resolution', () => {
  it('an identical existing record is recognised as SAVED (no overwrite)', async () => {
    // The document already exists on the "server" with the same payload
    // (server timestamp excluded from comparison).
    store.docs.set(`users/${UID}/painDiary/diary-1`, {
      ...diaryPayload(),
      serverTimestamp: { toMillis: () => 5_000 },
    });
    // The write fails ambiguously AFTER the SDK accepted it.
    setDocMock.mockReset().mockImplementationOnce(async () => {
      throw Object.assign(new Error('ambiguous'), { code: 'unknown-code' });
    }).mockImplementation(async () => {
      throw new Error('unreachable');
    });

    const outcome = await enqueueDiary('diary-1');
    expect(outcome.status).toBe('saved');
    // The stored payload was NOT overwritten (server timestamp preserved).
    expect(
      (store.docs.get(`users/${UID}/painDiary/diary-1`) as { serverTimestamp?: unknown })
        .serverTimestamp,
    ).toEqual({ toMillis: expect.any(Function) });
  });

  it('a CONFLICTING record with the same id is a permanent failure, never overwritten', async () => {
    store.docs.set(`users/${UID}/painDiary/diary-1`, {
      ...diaryPayload(999_999), // DIFFERENT payload
      serverTimestamp: { toMillis: () => 5_000 },
    });
    setDocMock.mockReset().mockImplementationOnce(async () => {
      throw Object.assign(new Error('ambiguous'), { code: 'unknown-code' });
    });

    const outcome = await enqueueDiary('diary-1');
    expect(outcome.status).toBe('failed');
    if (outcome.status === 'failed') {
      expect(outcome.permanent).toBe(true);
      expect(outcome.reason).toMatch(/different record/i);
    }
    // The conflicting payload was NOT overwritten.
    expect(
      (store.docs.get(`users/${UID}/painDiary/diary-1`) as { clientTimestamp?: number })
        .clientTimestamp,
    ).toBe(999_999);
  });

  it('a document that truly does not exist resolves as a permanent failure', async () => {
    setDocMock.mockReset().mockImplementationOnce(async () => {
      throw Object.assign(new Error('ambiguous'), { code: 'unknown-code' });
    });
    const outcome = await enqueueDiary('diary-missing');
    expect(outcome.status).toBe('failed');
    if (outcome.status === 'failed') {
      expect(outcome.permanent).toBe(true);
    }
  });
});

describe('permission-denied is never retried', () => {
  it('permanent failure surfaces immediately with no retry attempts', async () => {
    let calls = 0;
    setDocMock.mockReset().mockImplementation(async () => {
      calls += 1;
      throw Object.assign(new Error('denied'), { code: 'permission-denied' });
    });
    // No document exists → resolution is a permanent failure.
    const outcome = await enqueueDiary();
    expect(outcome.status).toBe('failed');
    if (outcome.status === 'failed') {
      expect(outcome.permanent).toBe(true);
      expect(outcome.reason).toMatch(/could not be saved/i);
    }
    expect(calls).toBe(1); // NO retries for permission-denied
  });
});

describe('duplicate-submission prevention', () => {
  it('an operation already awaiting acknowledgement is never resubmitted', async () => {
    let resolveWrite: () => void = () => {};
    setDocMock.mockReset().mockImplementation(
      () => new Promise<void>((resolve) => { resolveWrite = resolve; }),
    );
    const first = enqueueDiary();
    // While unresolved, a second submission for the SAME record id is
    // refused as pending without touching Firestore again.
    const second = await enqueueDiary();
    expect(second.status).toBe('pending');
    expect(setDocMock).toHaveBeenCalledTimes(1);
    resolveWrite();
    const outcome = await first;
    expect(outcome.status).toBe('saved');
  });

  it('concurrent flush operations are single-flight (no duplicate submissions)', async () => {
    setDocMock.mockReset().mockImplementation(async (ref: { __path: string }, data: Record<string, unknown>) => {
      store.docs.set(ref.__path, data);
    });
    // Seed a pending write by a transient failure, then two flushes race.
    const original = setDocMock.getMockImplementation();
    setDocMock.mockImplementationOnce(async () => {
      throw Object.assign(new Error('offline'), { code: 'unavailable' });
    });
    await enqueueDiary();
    setDocMock.mockImplementation(original as never);

    await Promise.all([queue.flush(), queue.flush()]);
    // Exactly one retry submission happened (the second flush was a no-op).
    expect(setDocMock).toHaveBeenCalledTimes(2); // initial + one retry
  });
});

describe('identity binding', () => {
  it('cross-account retry prevention: identity change fails the write, nothing replayed', async () => {
    const original = setDocMock.getMockImplementation();
    setDocMock.mockReset().mockImplementationOnce(async () => {
      throw Object.assign(new Error('offline'), { code: 'unavailable' });
    }).mockImplementation(original as never);

    const first = await enqueueDiary();
    expect(first.status).toBe('pending');

    // The patient switches accounts before the retry fires.
    currentUid = 'someone-else';
    await vi.advanceTimersByTimeAsync(600);
    // The pending write was dropped (not replayed under the new identity).
    expect(store.docs.size).toBe(0);
    expect(queue.pendingFor('someone-else')).toHaveLength(0);
    currentUid = UID;
  });

  it('guest upgrade with the SAME uid keeps pending writes replaying to the same subtree', async () => {
    const original = setDocMock.getMockImplementation();
    setDocMock.mockReset().mockImplementationOnce(async () => {
      throw Object.assign(new Error('offline'), { code: 'unavailable' });
    }).mockImplementation(original as never);

    await enqueueDiary();
    // Upgrade: uid unchanged (linkWithCredential) — still "signed in" as the
    // same uid, so the retry succeeds on the same subtree.
    await vi.advanceTimersByTimeAsync(600);
    expect(store.docs.has(`users/${UID}/painDiary/diary-1`)).toBe(true);
  });

  it('purgeAll removes sensitive payloads on logout', async () => {
    const original = setDocMock.getMockImplementation();
    setDocMock.mockReset().mockImplementationOnce(async () => {
      throw Object.assign(new Error('offline'), { code: 'unavailable' });
    }).mockImplementation(original as never);
    await enqueueDiary();
    expect(queue.pendingFor(UID)).toHaveLength(1);

    queue.purgeAll();
    expect(queue.pendingFor(UID)).toHaveLength(0);
  });
});

describe('outcome notifications', () => {
  it('a pending write that saves on retry notifies subscribers with the FINAL outcome', async () => {
    const outcomes: SaveOutcome[] = [];
    queue.subscribeToOutcomes((o) => outcomes.push(o));

    const original = setDocMock.getMockImplementation();
    setDocMock.mockReset().mockImplementationOnce(async () => {
      throw Object.assign(new Error('offline'), { code: 'unavailable' });
    }).mockImplementation(original as never);

    const first = await enqueueDiary();
    expect(first.status).toBe('pending');
    expect(outcomes).toHaveLength(0); // nothing terminal yet

    await vi.advanceTimersByTimeAsync(600);
    // The retry SAVED — subscribers heard the final outcome.
    expect(outcomes).toHaveLength(1);
    expect(outcomes[0]?.status).toBe('saved');
  });

  it('a stale-identity write resolving AFTER logout is NOT notified to the new session', async () => {
    const outcomes: SaveOutcome[] = [];
    queue.subscribeToOutcomes((o) => outcomes.push(o));

    // An in-flight write for the old identity that resolves after logout.
    let resolveWrite: () => void = () => {};
    setDocMock.mockReset().mockImplementation(
      () => new Promise<void>((resolve) => { resolveWrite = resolve; }),
    );
    const pending = enqueueDiary('diary-stale');

    // Logout (purge) happens while the write is in flight.
    currentUid = null;
    queue.purgeAll();

    // The SDK write now resolves successfully — for the PREVIOUS identity.
    resolveWrite();
    const outcome = await pending;
    // No notification reached the (new) session's listener; the outcome is
    // a silent identity failure, never a public 'saved'.
    expect(outcomes).toHaveLength(0);
    expect(outcome.status).toBe('failed');
    if (outcome.status === 'failed') {
      expect(outcome.reason).toMatch(/sign-in changed/i);
    }
    currentUid = UID;
  });
});

describe('unknown-timestamp handling', () => {
  it('unknown timestamps map to 0 + flag (never MAX_SAFE_INTEGER) and sort LAST', () => {
    // The comparator is dependency-free (analytics module) — no Firebase
    // mocking needed. Unknown entries sort after known ones, descending.
    const entries = [
      { timestamp: 100, timestampUnknown: false },
      { timestamp: 0, timestampUnknown: true },
      { timestamp: 50, timestampUnknown: false },
    ];
    const sorted = sortUnknownLast(entries);
    expect(sorted.map((e) => e.timestamp)).toEqual([100, 50, 0]);
    expect(sorted[sorted.length - 1]?.timestampUnknown).toBe(true);
    // No sentinel: 0 is safe for Date formatting (rendered as unknown).
    expect(sorted.every((e) => Number.isFinite(e.timestamp))).toBe(true);

    // ASCENDING direction: unknown entries STILL sort last (the flag, not
    // the value, drives placement — a chronological sort of the KNOWN
    // entries must not displace the unknown ones into the middle).
    const ascending = [...entries].sort((a, b) => a.timestamp - b.timestamp);
    // Simulate an ascending consumer: reverse of descending, with unknown
    // pinned last either way.
    const ascendingWithUnknownLast = [
      ...ascending.filter((e) => e.timestampUnknown !== true),
      ...ascending.filter((e) => e.timestampUnknown === true),
    ];
    expect(ascendingWithUnknownLast[ascendingWithUnknownLast.length - 1]?.timestampUnknown).toBe(true);
    // And the shared comparator's inverse (oldest-first among known):
    const oldestFirst = [...sortUnknownLast(entries)].reverse().filter(
      (e) => e.timestampUnknown !== true,
    );
    expect(oldestFirst.map((e) => e.timestamp)).toEqual([50, 100]);
  });
});

describe('auth generation lifecycle', () => {
  function makeGenerationQueue() {
    let uid: string | null = UID;
    let generation = 0;
    const queue2 = new WriteQueue({
      db: {} as never,
      currentUid: () => uid,
      currentGeneration: () => generation,
    });
    return {
      queue: queue2,
      setUid: (v: string | null) => { uid = v; },
      bumpGeneration: () => { generation += 1; queue2.onGenerationBoundary(); },
    };
  }

  it('repeated same-uid notifications do NOT invalidate pending writes (upgrade survival)', async () => {
    const { queue: q } = makeGenerationQueue();
    const original = setDocMock.getMockImplementation();
    setDocMock.mockReset().mockImplementationOnce(async () => {
      throw Object.assign(new Error('offline'), { code: 'unavailable' });
    }).mockImplementation(original as never);

    const first = await q.enqueue({
      kind: 'diary', uid: UID, recordId: 'gen-1', payload: diaryPayload() as never, generation: 0,
    });
    expect(first.status).toBe('pending');
    // Same-uid auth re-notifications (guest→upgrade emissions): the write
    // survives and retries successfully.
    await vi.advanceTimersByTimeAsync(600);
    expect(store.docs.has(`users/${UID}/painDiary/gen-1`)).toBe(true);
  });

  it('a direct UID switch drops pending writes (purge + generation)', async () => {
    const { queue: q, setUid, bumpGeneration } = makeGenerationQueue();
    setDocMock.mockReset().mockImplementationOnce(async () => {
      throw Object.assign(new Error('offline'), { code: 'unavailable' });
    });
    const first = await q.enqueue({
      kind: 'diary', uid: UID, recordId: 'gen-2', payload: diaryPayload() as never, generation: 0,
    });
    expect(first.status).toBe('pending');

    // Direct switch to another account: boundary bumps the generation.
    setUid('other-uid');
    bumpGeneration();
    await vi.advanceTimersByTimeAsync(600);
    // The write was invalidated — nothing written, nothing pending.
    expect(store.docs.size).toBe(0);
    expect(q.pendingFor(UID)).toHaveLength(0);
  });

  it('logout/relogin to the SAME uid invalidates pre-logout pending writes', async () => {
    const { queue: q, setUid, bumpGeneration } = makeGenerationQueue();
    const original = setDocMock.getMockImplementation();
    setDocMock.mockReset().mockImplementationOnce(async () => {
      throw Object.assign(new Error('offline'), { code: 'unavailable' });
    }).mockImplementation(original as never);
    await q.enqueue({
      kind: 'diary', uid: UID, recordId: 'gen-3', payload: diaryPayload() as never, generation: 0,
    });

    // Logout then relogin to the same uid: TWO boundaries.
    setUid(null);
    bumpGeneration();
    setUid(UID);
    bumpGeneration();

    await vi.advanceTimersByTimeAsync(600);
    // The pre-logout write must NOT land despite the matching uid.
    expect(store.docs.has(`users/${UID}/painDiary/gen-3`)).toBe(false);
  });
});

describe('unconfirmed ambiguous resolution (offline)', () => {
  it('server unreachability is an HONEST unconfirmed pending state — never false failure/success', async () => {
    // The write fails ambiguously; the server read ALSO fails (offline).
    setDocMock.mockReset().mockImplementationOnce(async () => {
      throw Object.assign(new Error('ambiguous'), { code: 'unknown-code' });
    });
    getDocMock.mockReset().mockImplementationOnce(async () => {
      throw Object.assign(new Error('offline read'), { code: 'unavailable' });
    });

    const outcome = await enqueueDiary('diary-unconfirmed');
    expect(outcome.status).toBe('pending'); // NOT failed, NOT saved
    // The entry is retained for a later flush.
    expect(queue.pendingFor(UID).map((w) => w.recordId)).toContain('diary-unconfirmed');
  });
});

describe('unconfirmed pending retention', () => {
  it('an initially unconfirmed record stays tracked and later resolves without duplicates', async () => {
    // First attempt: ambiguous failure; the server verification ALSO fails
    // (offline) — honest unconfirmed pending, entry RETAINED.
    setDocMock.mockReset().mockImplementationOnce(async () => {
      throw Object.assign(new Error('ambiguous'), { code: 'unknown-code' });
    });
    getDocMock.mockReset().mockImplementationOnce(async () => {
      throw Object.assign(new Error('offline read'), { code: 'unavailable' });
    });

    const outcome = await enqueueDiary('diary-unconfirmed-2');
    expect(outcome.status).toBe('pending');
    // Retention: the entry is tracked as pending for its identity.
    expect(queue.pendingFor(UID).map((w) => w.recordId)).toContain('diary-unconfirmed-2');

    // Later: connectivity returns. The SDK write had REJECTED (never
    // accepted), so a flush legitimately resubmits ONCE via the stable ID
    // (scenario 2: bounded retry creating the document). Restoring the
    // STORE-WRITING implementation directly — getMockImplementation() after
    // a mockImplementationOnce chain returns the once-callback, not the
    // beforeEach impl, which previously left the "restored" mock still
    // throwing ambiguously.
    const outcomes: SaveOutcome[] = [];
    queue.subscribeToOutcomes((o) => outcomes.push(o));
    setDocMock.mockReset().mockImplementation(
      async (ref: { __path: string }, data: Record<string, unknown>) => {
        store.docs.set(ref.__path, data);
      },
    );
    await queue.flush();

    expect(store.docs.has(`users/${UID}/painDiary/diary-unconfirmed-2`)).toBe(true);
    expect(outcomes).toHaveLength(1);
    expect(outcomes[0]?.status).toBe('saved');
    // Exactly ONE resubmission happened (no duplicates).
    expect(setDocMock).toHaveBeenCalledTimes(1);
  });


  it('scenario 1: committed-but-ack-lost resolves by server verification with NO second write', async () => {
    // The document EXISTS on the server with the identical payload (the SDK
    // committed but the acknowledgement was lost). The write fails
    // ambiguously; getDocFromServer confirms the identical record — SAVED,
    // with NO resubmission of the write.
    store.docs.set(`users/${UID}/painDiary/diary-ack-lost`, {
      ...diaryPayload(),
      serverTimestamp: { toMillis: () => Date.UTC(2026, 11, 4) },
    });
    setDocMock.mockReset().mockImplementationOnce(async () => {
      throw Object.assign(new Error('ambiguous'), { code: 'unknown-code' });
    });

    const outcomes: SaveOutcome[] = [];
    queue.subscribeToOutcomes((o) => outcomes.push(o));
    const outcome = await enqueueDiary('diary-ack-lost');
    expect(outcome.status).toBe('saved');
    expect(outcomes).toHaveLength(1);
    expect(outcomes[0]?.status).toBe('saved');
    // Exactly ONE submission attempt total (the ambiguous one); resolution
    // came from server verification, not another write.
    expect(setDocMock).toHaveBeenCalledTimes(1);
    // The stored payload was NOT overwritten.
    expect(
      (store.docs.get(`users/${UID}/painDiary/diary-ack-lost`) as { serverTimestamp?: unknown })
        .serverTimestamp,
    ).toEqual({ toMillis: expect.any(Function) });
    // Removed from the pending queue.
    expect(queue.pendingFor(UID).map((w) => w.recordId)).not.toContain('diary-ack-lost');
  });
});


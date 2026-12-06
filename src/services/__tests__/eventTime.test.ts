// Member 3 (Yonghee) — unit tests for the shared event-time policy
// (resolveEventTime) and its application to diary/session history mapping.
import { describe, it, expect } from 'vitest';
import { resolveEventTime } from '../analytics';

function ts(ms: number): { toMillis(): number } {
  return { toMillis: () => ms };
}

describe('resolveEventTime (timestamp policy)', () => {
  it('event time wins: the original patient-history timestamp is used', () => {
    // A session: startedAt is the EVENT time, server ack later.
    const r = resolveEventTime({ startedAt: 1_000, serverTimestamp: ts(9_000) as never });
    expect(r.ms).toBe(1_000);
    expect(r.source).toBe('event');
    expect(r.pendingServerAck).toBe(false);
  });

  it('diary event time (clientTimestamp) wins over the server ack', () => {
    const r = resolveEventTime({ clientTimestamp: 2_000, serverTimestamp: ts(9_000) as never });
    expect(r.ms).toBe(2_000);
    expect(r.source).toBe('event');
  });

  it('confirmed server timestamp is the LEGACY fallback when no event time exists', () => {
    // Legacy diary document: no clientTimestamp, server timestamp confirmed.
    const r = resolveEventTime({ serverTimestamp: ts(7_000) as never });
    expect(r.ms).toBe(7_000);
    expect(r.source).toBe('server');
  });

  it('a PENDING server timestamp (null) is distinguished from confirmed — not "now"', () => {
    // Event time exists: pending ack does not change the history time.
    const withEvent = resolveEventTime({ startedAt: 1_000, serverTimestamp: null });
    expect(withEvent.ms).toBe(1_000);
    expect(withEvent.pendingServerAck).toBe(true);
    expect(withEvent.source).toBe('event');
  });

  it('pending server timestamp with no event time is EXPLICITLY unknown — never Date.now()', () => {
    const r = resolveEventTime({ serverTimestamp: null });
    expect(r.ms).toBeNull();
    expect(r.source).toBe('unknown');
    expect(r.pendingServerAck).toBe(true);
    // It must NEVER silently adopt the current time.
    expect(r.ms === Date.now()).toBe(false);
  });

  it('legacy diary doc: no clientTimestamp, no server timestamp → unknown', () => {
    const r = resolveEventTime({ serverTimestamp: null });
    expect(r.source).toBe('unknown');
    expect(r.ms).toBeNull();
  });

  it('unknown entries do not break sorting: consumers sort them last', () => {
    // Policy contract: ms === null means "sort last / render unknown".
    const known = resolveEventTime({ startedAt: 100, serverTimestamp: ts(500) as never });
    const unknown = resolveEventTime({ serverTimestamp: null });
    expect(unknown.ms).toBeNull();
    expect(known.ms).not.toBeNull();
    // Sorting with null-last semantics is the CONSUMER's job (the adapter
    // maps null → Number.MAX_SAFE_INTEGER); this pins the contract.
  });

  it('delayed server acknowledgement preserves the original event date', () => {
    // The write sat offline for a day before the server acknowledged: the
    // EVENT time (1_000) remains the history time, not the ack (86_401_000).
    const r = resolveEventTime({ clientTimestamp: 1_000, serverTimestamp: ts(86_401_000) as never });
    expect(r.ms).toBe(1_000);
    expect(r.source).toBe('event');
    expect(r.pendingServerAck).toBe(false);
  });
});

describe('relative-clock compatibility (movement engine)', () => {
  it('a performance.now()-relative startedAt is NOT an event time — server timestamp wins', () => {
    // The engine persists monotonic page-relative ms as startedAt.
    const r = resolveEventTime({ startedAt: 3521.4, serverTimestamp: ts(1_700_000_000_000) as never });
    expect(r.source).toBe('server');
    expect(r.ms).toBe(1_700_000_000_000);
  });

  it('a relative startedAt with NO server timestamp is unknown — never 1970', () => {
    const r = resolveEventTime({ startedAt: 3521.4, serverTimestamp: null });
    expect(r.source).toBe('unknown');
    expect(r.ms).toBeNull();
  });

  it('a genuine epoch startedAt still wins over the server timestamp', () => {
    const r = resolveEventTime({ startedAt: 1_700_000_000_000, serverTimestamp: ts(1_700_000_060_000) as never });
    expect(r.source).toBe('event');
    expect(r.ms).toBe(1_700_000_000_000);
  });
});

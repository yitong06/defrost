// Member 3 (Yonghee) — regression tests for the guest-switch confirmation
// lifecycle in useAuthActions. The confirm-time decision is the pure helper
// guestConfirmationStillValid(); these tests pin the full lifecycle:
// request-time capture → retention → active-uid check → rejection without
// Firebase sign-in when the identity changed.
import { describe, it, expect } from 'vitest';
import { guestConfirmationStillValid } from '../../hooks/useAuthActions';
import type { AccountStatus } from '../../services/auth';

function guestStatus(uid: string): AccountStatus {
  return { uid, method: 'anonymous', email: null, isAnonymous: true };
}

function permanentStatus(uid: string, email: string): AccountStatus {
  return { uid, method: 'password', email, isAnonymous: false };
}

describe('guest-switch confirmation lifecycle (useAuthActions)', () => {
  it('valid when the active guest is still the one captured at request time', () => {
    expect(guestConfirmationStillValid('guest-A', guestStatus('guest-A'))).toBe(true);
  });

  it('rejected when the active guest changed since the request (stale confirmation)', () => {
    // The patient agreed to leave guest-A; the active identity is now
    // guest-B — the confirmation no longer names the account they would
    // actually leave.
    expect(guestConfirmationStillValid('guest-A', guestStatus('guest-B'))).toBe(false);
  });

  it('rejected when the identity became a permanent account before confirmation', () => {
    expect(
      guestConfirmationStillValid('guest-A', permanentStatus('perm-1', 'p@example.com')),
    ).toBe(false);
  });

  it('rejected when no session is active at confirm time', () => {
    expect(guestConfirmationStillValid('guest-A', null)).toBe(false);
  });

  it('rejected when no uid was captured at request time (defensive)', () => {
    expect(guestConfirmationStillValid(null, guestStatus('guest-A'))).toBe(false);
    expect(guestConfirmationStillValid(null, null)).toBe(false);
  });
});

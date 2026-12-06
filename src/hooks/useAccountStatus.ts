import { useEffect, useState } from 'react';
import {
  getAccountStatus,
  subscribeToAuthState,
  waitForAuthRestoration,
  type AccountStatus,
} from '../services/auth';

/**
 * Distinguishes the four auth states the UI must not conflate
 * (docs/account-auth-integration.md):
 *
 * - `loading: true`  — initial restoration not yet complete; the header must
 *                      NOT offer account operations yet (offering them here
 *                      is what let a stale "Sign in" → register flow replace
 *                      a live guest identity).
 * - `loading: false, status: null` — restoration completed and nobody is
 *                      signed in (including after an intentional sign-out).
 * - `loading: false, status: {isAnonymous: true}}` — a REAL anonymous guest
 *                      account is active (the only state where "Keep my
 *                      progress" may be offered).
 * - `loading: false, status: {isAnonymous: false}}` — a permanent account
 *                      is active.
 *
 * Re-renders come from the subscription (including the auth-state Firebase
 * emits on provider LINKING, even with an unchanged uid), never stale state.
 */
export interface AccountState {
  loading: boolean;
  status: AccountStatus | null;
}

export function useAccountStatus(): AccountState {
  // `loading` starts true: the synchronous read may be stale (null while the
  // persisted session is still restoring). Until waitForAuthRestoration()
  // resolves, the identity is UNKNOWN — not signed out.
  const [state, setState] = useState<AccountState>(() => ({
    loading: true,
    status: getAccountStatus(),
  }));

  useEffect(() => {
    let cancelled = false;
    void waitForAuthRestoration().then(() => {
      if (!cancelled) {
        // Restoration complete: whatever getAccountStatus() reports now is
        // authoritative (restored permanent, restored guest, or truly out).
        setState({ loading: false, status: getAccountStatus() });
      }
    });
    // Live updates after restoration (sign-in, upgrade linking — Firebase
    // emits on provider link even with an unchanged uid).
    const unsubscribe = subscribeToAuthState((next) => {
      if (!cancelled) {
        setState({ loading: false, status: next });
      }
    });
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, []);

  return state;
}

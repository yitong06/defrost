import { useEffect, useState } from 'react';
import {
  getAccountStatus,
  subscribeToAuthState,
  waitForAuthRestoration,
  type AccountStatus,
} from '../services/auth';

/**
 * Auth state for the UI (docs/account-auth-integration.md):
 * - waitForAuthRestoration() before first paint avoids a guest/permanent
 *   flash on reload.
 * - Re-renders come from the subscription, never stale state.
 */
export function useAccountStatus(): AccountStatus | null {
  const [status, setStatus] = useState<AccountStatus | null>(() => getAccountStatus());

  useEffect(() => {
    let cancelled = false;
    void waitForAuthRestoration().then(() => {
      if (!cancelled) setStatus(getAccountStatus());
    });
    const unsubscribe = subscribeToAuthState((next) => {
      if (!cancelled) setStatus(next);
    });
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, []);

  return status;
}

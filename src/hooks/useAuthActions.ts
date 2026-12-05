import { useCallback, useState } from 'react';
import {
  AuthError,
  getAccountStatus,
  registerAccount,
  resumeGuestAccess,
  sendPasswordReset,
  signInToAccount,
  signOutPatient,
  upgradeGuestAccount,
  waitForAuthRestoration,
} from '../services/auth';

/**
 * Shared auth action state for the header account menu and the account
 * panel. Wraps the auth service calls with patient-friendly error text,
 * busy state and the guest progress-loss confirmation required by
 * docs/account-auth-integration.md (confirmation captured from the
 * CURRENT guest uid at confirm time).
 */
export interface AuthActions {
  busy: boolean;
  error: string | null;
  /** Pending guest-progress-loss confirmation (sign-in over a guest). */
  confirmDiscardGuest: boolean;
  signIn: (email: string, password: string) => Promise<boolean>;
  /** Re-run the sign-in after the patient confirmed discarding guest data. */
  confirmSignInDiscardingGuest: (email: string, password: string) => Promise<boolean>;
  register: (email: string, password: string) => Promise<boolean>;
  upgradeGuest: (email: string, password: string) => Promise<boolean>;
  signOut: () => Promise<void>;
  resumeGuest: () => Promise<boolean>;
  resetPassword: (email: string) => Promise<void>;
  dismissGuestConfirmation: () => void;
  clearError: () => void;
}

export function useAuthActions(): AuthActions {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmDiscardGuest, setConfirmDiscardGuest] = useState(false);

  const run = useCallback(async <T,>(action: () => Promise<T>): Promise<T> => {
    setBusy(true);
    setError(null);
    try {
      return await action();
    } catch (err) {
      // AuthError messages are already patient-friendly.
      setError(
        err instanceof Error ? err.message : 'Something went wrong. Please try again.',
      );
      throw err;
    } finally {
      setBusy(false);
    }
  }, []);

  const signIn = useCallback(
    async (email: string, password: string): Promise<boolean> => {
      // Returns TRUE only when the patient is actually signed in at the
      // end. The guest-progress-loss path is NOT a success: nobody signed
      // in, and the modal must stay open pending the confirmation.
      let confirmationPending = false;
      try {
        await run(async () => {
          try {
            await signInToAccount(email.trim(), password);
          } catch (err) {
            if (
              err instanceof AuthError &&
              err.code === 'guest-switch-confirmation-required'
            ) {
              // Ask now; the confirmation must be tied to the CURRENT
              // guest uid at the moment the patient confirms.
              setConfirmDiscardGuest(true);
              confirmationPending = true;
              return;
            }
            throw err;
          }
        });
        return !confirmationPending;
      } catch {
        return false;
      }
    },
    [run],
  );

  const confirmSignInDiscardingGuest = useCallback(
    async (email: string, password: string): Promise<boolean> => {
      // Returns TRUE only when the sign-in actually happened.
      let signedIn = false;
      try {
        await run(async () => {
          const current = getAccountStatus();
          if (!current?.isAnonymous) {
            setError('Your guest session changed. Please try again.');
            setConfirmDiscardGuest(false);
            return;
          }
          // The confirmation is captured from the CURRENT guest uid at
          // confirm time — the identity the patient actually agreed to
          // leave. A stale uid from an earlier guest is rejected by the
          // service.
          await signInToAccount(email.trim(), password, {
            confirmDiscardGuest: { guestUid: current.uid },
          });
          setConfirmDiscardGuest(false);
          signedIn = true;
        });
        return signedIn;
      } catch {
        return false;
      }
    },
    [run],
  );

  const register = useCallback(
    async (email: string, password: string): Promise<boolean> => {
      // Returns TRUE only when an account was actually created.
      let created = false;
      try {
        await run(async () => {
          const current = getAccountStatus();
          if (current?.isAnonymous) {
            setError(
              'You are using DeFrost as a guest. Use "Keep my progress" to keep your records.',
            );
            return;
          }
          await registerAccount(email.trim(), password);
          created = true;
        });
        return created;
      } catch {
        return false;
      }
    },
    [run],
  );

  const upgradeGuest = useCallback(
    async (email: string, password: string): Promise<boolean> => {
      try {
        // Never attempt an upgrade while the initial auth state is still
        // restoring: the guest identity the patient SAW may not be in
        // auth.currentUser yet, and a check now would either fail with
        // guest-session-required or act on a different identity.
        await run(async () => {
          await waitForAuthRestoration();
          await upgradeGuestAccount(email.trim(), password);
        });
        return true;
      } catch {
        return false;
      }
    },
    [run],
  );

  const signOut = useCallback(async (): Promise<void> => {
    await run(() => signOutPatient());
  }, [run]);

  const resumeGuest = useCallback(async (): Promise<boolean> => {
    try {
      await run(() => resumeGuestAccess());
      return true;
    } catch {
      return false;
    }
  }, [run]);

  const resetPassword = useCallback(
    async (email: string): Promise<void> => {
      await run(() => sendPasswordReset(email.trim()));
    },
    [run],
  );

  const dismissGuestConfirmation = useCallback((): void => {
    setConfirmDiscardGuest(false);
  }, []);

  const clearError = useCallback((): void => {
    setError(null);
  }, []);

  return {
    busy,
    error,
    confirmDiscardGuest,
    signIn,
    confirmSignInDiscardingGuest,
    register,
    upgradeGuest,
    signOut,
    resumeGuest,
    resetPassword,
    dismissGuestConfirmation,
    clearError,
  };
}

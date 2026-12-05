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
      try {
        await run(async () => {
          const current = getAccountStatus();
          try {
            await signInToAccount(email.trim(), password);
          } catch (err) {
            if (
              err instanceof AuthError &&
              err.code === 'guest-switch-confirmation-required' &&
              current?.isAnonymous
            ) {
              // Ask now; the confirmation must be tied to the CURRENT
              // guest uid at the moment the patient confirms.
              setConfirmDiscardGuest(true);
              return;
            }
            throw err;
          }
        });
        return true;
      } catch {
        return false;
      }
    },
    [run],
  );

  const confirmSignInDiscardingGuest = useCallback(
    async (email: string, password: string): Promise<boolean> => {
      try {
        await run(async () => {
          const current = getAccountStatus();
          if (!current?.isAnonymous) {
            setError('Your guest session changed. Please try again.');
            setConfirmDiscardGuest(false);
            return;
          }
          await signInToAccount(email.trim(), password, {
            confirmDiscardGuest: { guestUid: current.uid },
          });
          setConfirmDiscardGuest(false);
        });
        return true;
      } catch {
        return false;
      }
    },
    [run],
  );

  const register = useCallback(
    async (email: string, password: string): Promise<boolean> => {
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
        });
        return true;
      } catch {
        return false;
      }
    },
    [run],
  );

  const upgradeGuest = useCallback(
    async (email: string, password: string): Promise<boolean> => {
      try {
        await run(() => upgradeGuestAccount(email.trim(), password));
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

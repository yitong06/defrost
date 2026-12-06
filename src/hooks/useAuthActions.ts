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
 * docs/account-auth-integration.md.
 *
 * Guest-switch confirmation lifecycle: the ORIGINAL guest uid is captured
 * when the confirmation is REQUESTED and retained until the patient
 * confirms or dismisses. At confirm time the ACTIVE uid is checked against
 * the captured one — if the identity changed in between, the operation is
 * rejected locally (Firebase sign-in is never called) so the patient can
 * never accidentally leave the WRONG guest account.
 */
/**
 * Confirm-time decision for the guest-switch lifecycle (pure, testable):
 * the patient's confirmation is valid ONLY when the guest uid captured at
 * REQUEST time still names the ACTIVE anonymous guest. Any change — a
 * different guest, a permanent account, or no session — invalidates it.
 */
export function guestConfirmationStillValid(
  capturedGuestUid: string | null,
  activeStatus: ReturnType<typeof getAccountStatus>,
): boolean {
  return (
    capturedGuestUid !== null &&
    activeStatus !== null &&
    activeStatus.isAnonymous &&
    activeStatus.uid === capturedGuestUid
  );
}

export interface AuthActions {
  busy: boolean;
  error: string | null;
  /** Pending guest-progress-loss confirmation (sign-in over a guest). */
  confirmDiscardGuest: boolean;
  /**
   * The guest uid captured when the confirmation was requested (the
   * identity the patient agreed to leave). Null when no confirmation is
   * pending. Retained until confirmation or dismissal.
   */
  confirmDiscardGuestUid: string | null;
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
  const [confirmDiscardGuestUid, setConfirmDiscardGuestUid] = useState<string | null>(null);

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
              // Ask now, capturing the ORIGINAL guest uid at REQUEST time —
              // the identity the patient is being asked to leave. It is
              // retained until confirm/dismiss and verified at confirm time.
              const requesting = getAccountStatus();
              setConfirmDiscardGuest(true);
              setConfirmDiscardGuestUid(requesting?.isAnonymous ? requesting.uid : null);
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
          // The confirmation is bound to the guest uid captured at REQUEST
          // time. If the active identity has changed since (or no guest is
          // active), reject locally WITHOUT calling Firebase sign-in: the
          // patient's agreement no longer names the account they would
          // actually leave.
          if (!guestConfirmationStillValid(confirmDiscardGuestUid, current)) {
            setError('Your guest session changed. Please try again.');
            setConfirmDiscardGuest(false);
            setConfirmDiscardGuestUid(null);
            return;
          }
          // guestConfirmationStillValid above rejected the stale case; the
          // only remaining way to reach here with a null captured uid is a
          // mid-flight state change, so narrow explicitly — no non-null
          // assertion, and the local constant proves the narrowing.
          if (confirmDiscardGuestUid === null) {
            setError('Your guest session changed. Please try again.');
            setConfirmDiscardGuest(false);
            return;
          }
          const capturedGuestUid: string = confirmDiscardGuestUid;
          await signInToAccount(email.trim(), password, {
            confirmDiscardGuest: { guestUid: capturedGuestUid },
          });
          setConfirmDiscardGuest(false);
          setConfirmDiscardGuestUid(null);
          signedIn = true;
        });
        return signedIn;
      } catch {
        return false;
      }
    },
    [run, confirmDiscardGuestUid],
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
    setConfirmDiscardGuestUid(null);
  }, []);

  const clearError = useCallback((): void => {
    setError(null);
  }, []);

  return {
    busy,
    error,
    confirmDiscardGuest,
    confirmDiscardGuestUid,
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

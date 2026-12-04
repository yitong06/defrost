import { useState } from 'react';
import { LogOut, Mail, ShieldAlert, User } from 'lucide-react';
import { Button } from './Button';
import { Card } from './Card';
import {
  AuthError,
  getAccountStatus,
  registerAccount,
  resumeGuestAccess,
  sendPasswordReset,
  signInToAccount,
  signOutPatient,
  upgradeGuestAccount,
  type AccountStatus,
} from '../services/auth';

/**
 * Guest-first account panel (docs/account-auth-integration.md).
 *
 * - A guest sees a gentle "Keep my progress" upgrade form — no forced
 *   registration, nothing blocks the app.
 * - A permanent account sees their email + sign-out (with the guest-loss
 *   warning discipline from the doc).
 * - Login while a guest session is active requires the progress-loss
 *   confirmation, captured from the CURRENT status per the service rules.
 * - `disabled` blocks account switching while a session or recording is
 *   running (concurrency rule 1 in the integration doc).
 *
 * The live status comes in as a prop (parent uses useAccountStatus) so
 * the panel re-renders from the subscription, never stale state.
 */

type Mode = 'view' | 'sign-in' | 'reset-sent';

interface AccountPanelProps {
  status: AccountStatus | null;
  /** True while a session/recording runs: account switching is blocked. */
  disabled?: boolean;
  disabledReason?: string;
}

export function AccountPanel({ status, disabled = false, disabledReason }: AccountPanelProps) {
  const [mode, setMode] = useState<Mode>('view');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [signup, setSignup] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (mode === 'reset-sent') {
    return (
      <Card>
        <h2 className="text-2xl font-semibold text-slate-800">Check your email</h2>
        <p className="mt-2 text-lg text-slate-700">
          If that email is registered, a password reset link is on its way. Follow the
          link, then sign in here.
        </p>
        <Button
          onClick={() => setMode('view')}
          className="mt-4 bg-sky-700 text-white hover:bg-sky-800"
        >
          Back
        </Button>
      </Card>
    );
  }

  if (mode === 'sign-in') {
    return (
      <Card>
        <h2 className="text-2xl font-semibold text-slate-800">
          {signup ? 'Create an account' : 'Sign in'}
        </h2>
        <p className="mt-2 text-base text-slate-600">
          {signup
            ? 'Keep your progress across devices with an email and password.'
            : 'Welcome back. Sign in to continue where you left off.'}
        </p>
        <form
          className="mt-4 flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            void handleSignInOrRegister();
          }}
        >
          <label className="flex flex-col gap-1">
            <span className="text-base text-slate-700">Email</span>
            <input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              autoComplete="email"
              className="min-h-[48px] rounded-xl border border-slate-300 px-4 text-lg focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-600"
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-base text-slate-700">Password</span>
            <input
              type="password"
              required
              minLength={signup ? 6 : 1}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete={signup ? 'new-password' : 'current-password'}
              className="min-h-[48px] rounded-xl border border-slate-300 px-4 text-lg focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-600"
            />
          </label>
          {error && <p className="text-base text-rose-700">{error}</p>}
          <Button
            type="submit"
            disabled={busy || disabled}
            className="bg-sky-700 text-white hover:bg-sky-800 disabled:cursor-not-allowed disabled:opacity-40"
          >
            {busy ? 'Please wait…' : signup ? 'Create account' : 'Sign in'}
          </Button>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Button
              type="button"
              onClick={() => {
                setSignup((v) => !v);
                setError(null);
              }}
              className="bg-white text-slate-800 ring-1 ring-slate-300 hover:bg-slate-100"
            >
              {signup ? 'I already have an account' : 'Create an account'}
            </Button>
            <Button
              type="button"
              onClick={() => void handleReset()}
              disabled={busy}
              className="text-slate-600 underline hover:bg-slate-100"
            >
              Forgot password?
            </Button>
          </div>
          <Button
            type="button"
            onClick={() => {
              setMode('view');
              setConfirmDiscard(false);
              setError(null);
            }}
            className="bg-white text-slate-800 ring-1 ring-slate-300 hover:bg-slate-100"
          >
            Cancel
          </Button>
        </form>
        {confirmDiscard && (
          <div className="mt-4 rounded-xl border-l-4 border-amber-400 bg-amber-50 p-4">
            <div className="flex items-start gap-3">
              <ShieldAlert className="mt-1 h-6 w-6 shrink-0 text-amber-600" aria-hidden />
              <div>
                <p className="text-lg font-medium text-slate-800">Leave your guest progress?</p>
                <p className="mt-1 text-base text-slate-700">
                  Progress recorded as a guest will not be available after you switch
                  accounts. You can keep it instead by upgrading this guest account.
                </p>
                <div className="mt-3 flex flex-wrap gap-3">
                  <Button
                    onClick={() => {
                      setConfirmDiscard(false);
                      setMode('view');
                      setSignup(false);
                      setEmail('');
                      setPassword('');
                      setError(null);
                    }}
                    className="bg-sky-700 text-white hover:bg-sky-800"
                  >
                    Keep my progress
                  </Button>
                  <Button
                    onClick={() => void handleConfirmDiscard()}
                    disabled={busy}
                    className="bg-rose-600 text-white hover:bg-rose-700"
                  >
                    Sign in anyway
                  </Button>
                </div>
              </div>
            </div>
          </div>
        )}
      </Card>
    );
  }

  return (
    <Card>
      {notice && <p className="mb-3 text-base text-emerald-700">{notice}</p>}
      {error && <p className="mb-3 text-base text-rose-700">{error}</p>}
      <AccountStatusView status={status} />
      {disabled && disabledReason ? (
        <p className="mt-3 text-base text-amber-700">{disabledReason}</p>
      ) : null}
      {status === null && (
        <div className="mt-4 flex flex-wrap gap-3">
          <Button
            onClick={() => beginSignIn(false)}
            disabled={disabled}
            className="bg-sky-700 text-white hover:bg-sky-800 disabled:cursor-not-allowed disabled:opacity-40"
          >
            Sign in
          </Button>
          <Button
            onClick={() => void handleResumeGuest()}
            disabled={busy}
            className="bg-white text-slate-800 ring-1 ring-slate-300 hover:bg-slate-100"
          >
            Continue as guest
          </Button>
        </div>
      )}
      {status?.isAnonymous && (
        <form
          className="mt-4 flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            void handleUpgrade();
          }}
        >
          <p className="text-base text-slate-600">
            Keep your progress across devices — set up a free account. Everything you
            have recorded so far stays.
          </p>
          <label className="flex flex-col gap-1">
            <span className="text-base text-slate-700">Email</span>
            <input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              autoComplete="email"
              className="min-h-[48px] rounded-xl border border-slate-300 px-4 text-lg focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-600"
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-base text-slate-700">Password</span>
            <input
              type="password"
              required
              minLength={6}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="new-password"
              className="min-h-[48px] rounded-xl border border-slate-300 px-4 text-lg focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-600"
            />
          </label>
          <Button
            type="submit"
            disabled={busy || disabled}
            className="bg-sky-700 text-white hover:bg-sky-800 disabled:cursor-not-allowed disabled:opacity-40"
          >
            {busy ? 'Please wait…' : 'Keep my progress'}
          </Button>
        </form>
      )}
      {status && !status.isAnonymous && (
        <Button
          onClick={() => void handleSignOut()}
          disabled={busy || disabled}
          className="mt-4 inline-flex items-center gap-2 bg-white text-slate-800 ring-1 ring-slate-300 hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-40"
        >
          <LogOut className="h-5 w-5" aria-hidden />
          Sign out
        </Button>
      )}
    </Card>
  );

  function beginSignIn(asSignup: boolean): void {
    setSignup(asSignup);
    setError(null);
    setMode('sign-in');
  }

  function handleSignInOrRegister(): Promise<void> {
    return run(async () => {
      const current = getAccountStatus();
      if (signup) {
        // Registration while a guest session is active is rejected by the
        // service; the doc routes this to the UPGRADE flow instead.
        if (current?.isAnonymous) {
          setError(
            'You are using DeFrost as a guest. Use "Keep my progress" to keep your records.',
          );
          return;
        }
        await registerAccount(email.trim(), password);
      } else {
        try {
          await signInToAccount(email.trim(), password);
        } catch (err) {
          if (
            err instanceof AuthError &&
            err.code === 'guest-switch-confirmation-required' &&
            current?.isAnonymous
          ) {
            // Ask now; the confirmation must be tied to the CURRENT guest
            // uid at the moment the patient confirms.
            setConfirmDiscard(true);
            return;
          }
          throw err;
        }
      }
      setMode('view');
      setNotice('Signed in. Your progress is kept.');
      resetForm();
    });
  }

  function handleConfirmDiscard(): Promise<void> {
    return run(async () => {
      const current = getAccountStatus();
      if (!current?.isAnonymous) {
        setConfirmDiscard(false);
        setError('Your guest session changed. Please try again.');
        return;
      }
      await signInToAccount(email.trim(), password, {
        confirmDiscardGuest: { guestUid: current.uid },
      });
      setConfirmDiscard(false);
      setMode('view');
      setNotice('Signed in.');
      resetForm();
    });
  }

  function handleUpgrade(): Promise<void> {
    return run(async () => {
      await upgradeGuestAccount(email.trim(), password);
      setNotice('Your account is set up and your progress is kept.');
      resetForm();
    });
  }

  function handleSignOut(): Promise<void> {
    return run(async () => {
      await signOutPatient();
      setNotice(null);
      setError(null);
    });
  }

  function handleResumeGuest(): Promise<void> {
    return run(async () => {
      await resumeGuestAccess();
      setNotice('Continuing as guest.');
    });
  }

  function handleReset(): Promise<void> {
    return run(async () => {
      await sendPasswordReset(email.trim());
      setMode('reset-sent');
    });
  }

  function resetForm(): void {
    setEmail('');
    setPassword('');
    setSignup(false);
    setConfirmDiscard(false);
    setError(null);
  }

  async function run(action: () => Promise<void>): Promise<void> {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (err) {
      // AuthError messages are already patient-friendly.
      setError(err instanceof Error ? err.message : 'Something went wrong. Please try again.');
    } finally {
      setBusy(false);
    }
  }
}

export function AccountStatusView({ status }: { status: AccountStatus | null }) {
  if (status === null) {
    return (
      <div className="flex items-center gap-3">
        <User className="h-6 w-6 text-slate-500" aria-hidden />
        <div>
          <p className="text-lg font-medium text-slate-800">Signed out</p>
          <p className="text-base text-slate-500">Sign in or continue as guest.</p>
        </div>
      </div>
    );
  }
  if (status.isAnonymous) {
    return (
      <div className="flex items-center gap-3">
        <User className="h-6 w-6 text-slate-500" aria-hidden />
        <div>
          <p className="text-lg font-medium text-slate-800">Guest</p>
          <p className="text-base text-slate-500">Your progress is kept on this device only.</p>
        </div>
      </div>
    );
  }
  return (
    <div className="flex items-center gap-3">
      <Mail className="h-6 w-6 text-emerald-600" aria-hidden />
      <div>
        <p className="text-lg font-medium text-slate-800">Account</p>
        <p className="text-base text-slate-500">{status.email}</p>
      </div>
    </div>
  );
}

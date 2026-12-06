import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, LogOut, Mail, User } from 'lucide-react';
import { Button } from './Button';
import { getAccountStatus, type AccountStatus } from '../services/auth';
import { useAuthActions } from '../hooks/useAuthActions';

/**
 * Header account area (MedBridge-style):
 * - Guest: a "Sign in" button beside a compact guest chip. Sign in opens a
 *   small email/password modal (with create-account + forgot-password
 *   paths); the guest progress-loss confirmation applies per the auth doc.
 * - Signed in: an avatar button showing the profile name; a dropdown with
 *   profile settings (email, sign-out).
 * - `disabled` blocks account switching while a session or recording runs
 *   (concurrency rule 1 in docs/account-auth-integration.md).
 */
interface AccountMenuProps {
  status: AccountStatus | null;
  /** True while the initial auth state is still restoring: no account
   * operations are offered yet (the identity is unknown, not signed out). */
  loading?: boolean;
  disabled?: boolean;
}

export function AccountMenu({ status, loading = false, disabled = false }: AccountMenuProps) {
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);

  const actions = useAuthActions();

  // Close the dropdown on outside click / Escape.
  useEffect(() => {
    if (!dropdownOpen) return;
    function onPointerDown(e: PointerEvent) {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setDropdownOpen(false);
      }
    }
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') setDropdownOpen(false);
    }
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [dropdownOpen]);

  if (loading) {
    // Initial auth restoration still in flight: the identity is UNKNOWN.
    // Offering sign-in/register here would let a stale flow create a new
    // account and silently replace a live guest identity — so render a
    // neutral placeholder until restoration settles.
    return (
      <div className="flex shrink-0 items-center">
        <span
          aria-label="Checking account status"
          className="flex min-h-[44px] items-center rounded-full bg-slate-100 px-4 text-base text-slate-400"
        >
          …
        </span>
      </div>
    );
  }

  if (status === null) {
    // Signed out: the doc-mandated two actions — Sign in and Continue as
    // guest (a FRESH guest identity; the previous guest's records are not
    // recoverable from here).
    return (
      <div ref={rootRef} className="flex shrink-0 items-center gap-2">
        <Button
          onClick={() => setModalOpen(true)}
          disabled={disabled}
          className="rounded-full bg-sky-700 px-5 py-2 text-base text-white hover:bg-sky-800 disabled:cursor-not-allowed disabled:opacity-40"
        >
          Sign in
        </Button>
        <Button
          onClick={() => void actions.resumeGuest()}
          disabled={actions.busy || disabled}
          className="hidden rounded-full bg-white px-4 py-2 text-base text-slate-800 ring-1 ring-slate-300 hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-40 md:inline-flex"
        >
          Continue as guest
        </Button>
        {modalOpen && (
          <SignInModal
            onClose={() => {
              setModalOpen(false);
              actions.clearError();
            }}
            actions={actions}
          />
        )}
      </div>
    );
  }

  // The rendered `status` can lag the live SDK identity by a render; before
  // offering the uid-preserving upgrade, verify a REAL anonymous account is
  // signed in RIGHT NOW (requirement: only offer "Keep my progress" when a
  // real anonymous account exists).
  const liveStatus = getAccountStatus();
  const liveAnonymous = liveStatus?.isAnonymous === true;

  if (status.isAnonymous) {
    return (
      <div ref={rootRef} className="flex shrink-0 items-center gap-2">
        <Button
          onClick={() => setModalOpen(true)}
          disabled={disabled}
          className="rounded-full bg-sky-700 px-5 py-2 text-base text-white hover:bg-sky-800 disabled:cursor-not-allowed disabled:opacity-40"
        >
          Sign in
        </Button>
        <button
          type="button"
          onClick={() => setDropdownOpen((v) => !v)}
          aria-haspopup="menu"
          aria-expanded={dropdownOpen}
          aria-label="Guest account menu"
          className="flex min-h-[44px] items-center gap-2 rounded-full bg-slate-100 px-3 py-1.5 text-base text-slate-700 transition-colors hover:bg-slate-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-600"
        >
          <User className="h-6 w-6 text-slate-500" aria-hidden />
          <span className="hidden font-medium md:inline">Guest</span>
          <ChevronDown
            className={`h-4 w-4 text-slate-500 transition-transform ${dropdownOpen ? 'rotate-180' : ''}`}
            aria-hidden
          />
        </button>
        {dropdownOpen && (
          <GuestDropdown
            onUpgrade={
              liveAnonymous
                ? () => {
                    setDropdownOpen(false);
                    setModalOpen(true);
                  }
                : () => {
                    // No live guest: the identity changed under us. Close
                    // the menu; the header re-renders from the subscription.
                    setDropdownOpen(false);
                  }
            }
          />
        )}
        {modalOpen && (
          <SignInModal
            onClose={() => {
              setModalOpen(false);
              actions.clearError();
            }}
            actions={actions}
            guest={liveAnonymous}
          />
        )}
      </div>
    );
  }

  // Signed in: avatar button with profile dropdown.
  const profileName = profileNameFromEmail(status.email);
  return (
    <div ref={rootRef} className="relative shrink-0">
      <button
        type="button"
        onClick={() => setDropdownOpen((v) => !v)}
        aria-haspopup="menu"
        aria-expanded={dropdownOpen}
        aria-label="Account menu"
        className="flex min-h-[44px] items-center gap-2 rounded-full bg-sky-100 px-2 py-1.5 transition-colors hover:bg-sky-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-600"
      >
        <span className="flex h-8 w-8 items-center justify-center rounded-full bg-sky-700 text-base font-semibold text-white">
          {profileName.initial}
        </span>
        <span className="hidden max-w-[160px] truncate text-base font-medium text-sky-900 md:inline">
          {profileName.name}
        </span>
        <ChevronDown
          className={`h-4 w-4 text-sky-700 transition-transform ${dropdownOpen ? 'rotate-180' : ''}`}
          aria-hidden
        />
      </button>
      {dropdownOpen && (
        <div
          role="menu"
          className="absolute right-0 top-full z-30 mt-2 w-64 overflow-hidden rounded-2xl bg-white py-2 shadow-lg ring-1 ring-slate-200"
        >
          <div className="flex items-center gap-3 px-4 py-2">
            <Mail className="h-5 w-5 shrink-0 text-emerald-600" aria-hidden />
            <div className="min-w-0">
              <p className="truncate text-base font-medium text-slate-800">
                {profileName.name}
              </p>
              <p className="truncate text-sm text-slate-500">{status.email}</p>
            </div>
          </div>
          <div className="my-1 border-t border-slate-100" />
          <button
            type="button"
            role="menuitem"
            onClick={() => void handleSignOut()}
            disabled={actions.busy || disabled}
            className="flex w-full items-center gap-3 px-4 py-2 text-left text-base text-slate-700 transition-colors hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-40 focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sky-600"
          >
            <LogOut className="h-5 w-5 text-slate-500" aria-hidden />
            Sign out
          </button>
        </div>
      )}
    </div>
  );

  async function handleSignOut(): Promise<void> {
    setDropdownOpen(false);
    await actions.signOut();
  }
}

function GuestDropdown({ onUpgrade }: { onUpgrade: () => void }) {
  return (
    <div
      role="menu"
      className="absolute right-0 top-full z-30 mt-2 w-64 overflow-hidden rounded-2xl bg-white py-2 shadow-lg ring-1 ring-slate-200"
    >
      <div className="px-4 py-2">
        <p className="text-base font-medium text-slate-800">Guest</p>
        <p className="mt-0.5 text-sm text-slate-500">
          Your progress is kept on this device only.
        </p>
      </div>
      <div className="my-1 border-t border-slate-100" />
      <button
        type="button"
        role="menuitem"
        onClick={onUpgrade}
        className="flex w-full items-center gap-3 px-4 py-2 text-left text-base text-slate-700 transition-colors hover:bg-slate-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sky-600"
      >
        <Mail className="h-5 w-5 text-slate-500" aria-hidden />
        Keep my progress
      </button>
    </div>
  );
}

/**
 * Email/password sign-in modal. Covers sign-in, create-account, forgot
 * password and (when opened from a guest session) the upgrade path, plus
 * the guest progress-loss confirmation dialog.
 */
function SignInModal({
  onClose,
  actions,
  guest = false,
}: {
  onClose: () => void;
  actions: ReturnType<typeof useAuthActions>;
  guest?: boolean;
}) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [signup, setSignup] = useState(false);
  const [reset, setReset] = useState(false);
  const [resetSent, setResetSent] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  // Guest modal default is the uid-preserving upgrade ("Keep my progress"),
  // but a RETURNING patient (existing account, fresh guest session on this
  // device) must be able to reach the plain sign-in form without signing
  // out first — signing out is exactly the step they fear.
  const [signInInstead, setSignInInstead] = useState(false);

  const mode: 'sign-in' | 'upgrade' =
    guest && !signInInstead ? 'upgrade' : 'sign-in';

  async function handleSubmit(): Promise<void> {
    if (actions.busy) return;
    if (mode === 'upgrade') {
      // From a guest session the primary action is the uid-preserving
      // upgrade ("Keep my progress"); signing in over a guest triggers the
      // progress-loss confirmation through the auth service.
      const ok = await actions.upgradeGuest(email, password);
      if (ok) {
        setNotice('Your account is set up and your progress is kept.');
        setTimeout(onClose, 1200);
      }
      return;
    }
    if (signup) {
      const ok = await actions.register(email, password);
      if (ok) {
        setNotice('Account created. You are signed in.');
        setTimeout(onClose, 1200);
      }
      return;
    }
    const ok = await actions.signIn(email, password);
    if (ok && !actions.confirmDiscardGuest) {
      setNotice('Signed in. Your progress is kept.');
      setTimeout(onClose, 1200);
    }
  }

  // Portaled to document.body: the header uses backdrop-filter, which
  // turns it into the containing block for fixed-position children —
  // rendered inline, this modal would position against the 68px header
  // and be cut in half. The portal keeps it centered in the viewport.
  return createPortal(
    <div
      className="fixed inset-0 z-40 flex items-center justify-center overflow-y-auto bg-slate-900/50 p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Sign in"
    >
      <div className="w-full max-w-md rounded-2xl bg-white p-6 shadow-xl ring-1 ring-slate-200">
        {resetSent ? (
          <div>
            <h2 className="text-2xl font-semibold text-slate-800">Check your email</h2>
            <p className="mt-2 text-base text-slate-700">
              If that email is registered, a password reset link is on its way.
            </p>
            <Button
              onClick={onClose}
              className="mt-5 w-full bg-sky-700 text-white hover:bg-sky-800"
            >
              Close
            </Button>
          </div>
        ) : reset ? (
          <form
            className="flex flex-col gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              void actions
                .resetPassword(email)
                .then(() => setResetSent(true))
                .catch(() => undefined);
            }}
          >
            <h2 className="text-2xl font-semibold text-slate-800">Reset your password</h2>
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
            {actions.error && <p className="text-base text-rose-700">{actions.error}</p>}
            <Button
              type="submit"
              disabled={actions.busy}
              className="bg-sky-700 text-white hover:bg-sky-800 disabled:opacity-40"
            >
              {actions.busy ? 'Please wait…' : 'Send reset link'}
            </Button>
            <Button
              type="button"
              onClick={() => setReset(false)}
              className="bg-white text-slate-800 ring-1 ring-slate-300 hover:bg-slate-100"
            >
              Back
            </Button>
          </form>
        ) : (
          <form
            className="flex flex-col gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              void handleSubmit();
            }}
          >
            <h2 className="text-2xl font-semibold text-slate-800">
              {mode === 'upgrade' ? 'Keep my progress' : signup ? 'Create an account' : 'Sign in'}
            </h2>
            <p className="text-base text-slate-600">
              {mode === 'upgrade'
                ? 'Keep your progress across devices — everything you have recorded stays.'
                : signup
                  ? 'Keep your progress across devices with an email and password.'
                  : 'Welcome back. Sign in to continue where you left off.'}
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
                minLength={signup || mode === 'upgrade' ? 6 : 1}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete={signup || mode === 'upgrade' ? 'new-password' : 'current-password'}
                className="min-h-[48px] rounded-xl border border-slate-300 px-4 text-lg focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-600"
              />
            </label>
            {actions.error && <p className="text-base text-rose-700">{actions.error}</p>}
            {notice && <p className="text-base text-emerald-700">{notice}</p>}
            <Button
              type="submit"
              disabled={actions.busy}
              className="bg-sky-700 text-white hover:bg-sky-800 disabled:cursor-not-allowed disabled:opacity-40"
            >
              {actions.busy
                ? 'Please wait…'
                : mode === 'upgrade'
                  ? 'Keep my progress'
                  : signup
                    ? 'Create account'
                    : 'Sign in'}
            </Button>
            {mode === 'sign-in' && (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => setSignup((v) => !v)}
                  className="rounded-lg px-2 py-1 text-base text-sky-700 hover:bg-sky-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-600"
                >
                  {signup ? 'I already have an account' : 'Create an account'}
                </button>
                <button
                  type="button"
                  onClick={() => setReset(true)}
                  disabled={actions.busy}
                  className="rounded-lg px-2 py-1 text-base text-slate-600 hover:bg-slate-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-600"
                >
                  Forgot password?
                </button>
              </div>
            )}
            {mode === 'upgrade' && (
              <button
                type="button"
                onClick={() => {
                  setSignInInstead(true);
                  actions.clearError();
                }}
                className="min-h-[44px] rounded-lg px-2 py-1 text-base text-sky-700 hover:bg-sky-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-600"
              >
                I already have an account — sign in instead
              </button>
            )}
            {mode === 'upgrade' && (
              <p className="text-sm text-slate-500">
                Signing in to another account will leave this guest's progress behind —
                upgrading keeps it.
              </p>
            )}
            <Button
              type="button"
              onClick={onClose}
              className="bg-white text-slate-800 ring-1 ring-slate-300 hover:bg-slate-100"
            >
              Cancel
            </Button>
          </form>
        )}

        {actions.confirmDiscardGuest && (
          <div className="mt-4 rounded-xl border-l-4 border-amber-400 bg-amber-50 p-4">
            <p className="text-lg font-medium text-slate-800">Leave your guest progress?</p>
            <p className="mt-1 text-base text-slate-700">
              Progress recorded as a guest will not be available after you sign in to
              another account. You can keep it instead by upgrading this guest account.
            </p>
            <div className="mt-3 flex flex-wrap gap-3">
              <Button
                onClick={() => {
                  actions.dismissGuestConfirmation();
                  onClose();
                }}
                className="bg-sky-700 text-white hover:bg-sky-800"
              >
                Keep my progress
              </Button>
              <Button
                onClick={() =>
                  void actions.confirmSignInDiscardingGuest(email, password).then((ok) => {
                    if (ok) onClose();
                  })
                }
                disabled={actions.busy}
                className="bg-rose-600 text-white hover:bg-rose-700"
              >
                Sign in anyway
              </Button>
            </div>
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
}

/** "jane.doe@example.com" → { name: 'Jane Doe', initial: 'J' }. */
export function profileNameFromEmail(email: string | null): {
  name: string;
  initial: string;
} {
  if (!email) return { name: 'Account', initial: '?' };
  const local = email.split('@')[0] ?? '';
  const parts = local.split(/[._-]+/).filter(Boolean);
  const name =
    parts.length > 0
      ? parts
          .slice(0, 2)
          .map((p) => p.charAt(0).toUpperCase() + p.slice(1))
          .join(' ')
      : 'Account';
  const initial = (parts[0] ?? 'A').charAt(0).toUpperCase();
  return { name, initial };
}

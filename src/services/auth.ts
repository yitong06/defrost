// Member 3 (Yonghee) — Authentication: anonymous guest + permanent accounts.
// The patient opens the app and is silently signed in anonymously; the
// resulting uid is used as patientId on every Firestore record. Guests can
// upgrade to a permanent email/password account WITHOUT changing uid, so all
// existing records (references, sessions, diary, sequences) remain
// accessible.
//
// Safety properties:
// - Firebase's INITIAL auth-state restoration (auth.authStateReady()) is
//   awaited before any automatic anonymous sign-in — a returning permanent
//   user is never duplicated by a race.
// - Single-flight: concurrent callers share ONE pending operation; an
//   explicit auth operation never shares its result with an unrelated
//   request (each call validates the identity it resolves).
// - Failed operations ALWAYS release the operation guard and preserve the
//   previous identity — no deletion, merging or overwriting of data.
// - Intentional sign-out is respected: ensureSignedIn() will NOT silently
//   create a new anonymous guest afterwards. Guest access is resumed only
//   through the explicit resumeGuestAccess().
// - Switching away from a guest account requires an explicit confirmation
//   tied to the CURRENT guest uid, so a stale confirmation can never
//   authorise switching away from a different guest.
// - Passwords exist only as arguments to Firebase SDK calls: never logged,
//   never written to Firestore, never stored in custom browser storage.
import {
  signInAnonymously,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  signOut,
  sendPasswordResetEmail,
  onAuthStateChanged,
  EmailAuthProvider,
  linkWithCredential,
  type User,
  type Unsubscribe,
} from 'firebase/auth';
import { auth } from './firebase';

// ---------------------------------------------------------------------------
// Types & errors
// ---------------------------------------------------------------------------

export type AuthMethod = 'anonymous' | 'password';

export interface AccountStatus {
  uid: string;
  method: AuthMethod;
  email: string | null;
  /** True until the identity is upgraded/signed-in permanently. */
  isAnonymous: boolean;
}

export type AuthErrorCode =
  | 'email-already-in-use'
  | 'credential-already-in-use'
  | 'invalid-email'
  | 'wrong-password'
  | 'user-not-found'
  | 'weak-password'
  | 'too-many-requests'
  | 'network-request-failed'
  | 'operation-in-progress'
  | 'guest-switch-confirmation-required'
  | 'guest-session-required'
  | 'register-while-guest'
  | 'signed-out'
  | 'unknown';

/** Typed, user-friendly authentication error. `code` is machine-readable
 * for the UI; `message` is safe to display to the patient. */
export class AuthError extends Error {
  readonly code: AuthErrorCode;

  constructor(code: AuthErrorCode, message: string) {
    super(message);
    this.name = 'AuthError';
    this.code = code;
  }
}

function friendlyFromFirebaseCode(raw: string | undefined): AuthError {
  switch (raw) {
    case 'auth/email-already-in-use':
      return new AuthError('email-already-in-use',
        'This email address is already registered. Try signing in instead, or use a different email.');
    case 'auth/credential-already-in-use':
      return new AuthError('credential-already-in-use',
        'These account details are already in use by another account.');
    case 'auth/invalid-email':
      return new AuthError('invalid-email',
        'That email address does not look valid. Please check it and try again.');
    case 'auth/wrong-password':
      return new AuthError('wrong-password',
        'The email or password is incorrect. Please try again.');
    case 'auth/user-not-found':
      return new AuthError('user-not-found',
        'No account found for this email. Please check the address, or create a new account.');
    case 'auth/weak-password':
      return new AuthError('weak-password',
        'That password is too weak. Please choose a stronger one (at least 6 characters).');
    case 'auth/too-many-requests':
      return new AuthError('too-many-requests',
        'Too many attempts. Please wait a little while before trying again.');
    case 'auth/network-request-failed':
      return new AuthError('network-request-failed',
        'A network problem occurred. Please check your connection and try again.');
    default:
      return new AuthError('unknown',
        'Something went wrong with the account operation. Please try again.');
  }
}

function isAuthError(err: unknown): err is { code?: string } {
  return err instanceof Error && 'code' in err;
}

function toAuthError(err: unknown): AuthError {
  return isAuthError(err) ? friendlyFromFirebaseCode(err.code) : new AuthError('unknown',
    'Something went wrong with the account operation. Please try again.');
}

// ---------------------------------------------------------------------------
// Auth-state restoration & status
// ---------------------------------------------------------------------------

// Intentional-logout preference, persisted so a page reload does NOT
// auto-recreate a guest for a patient who deliberately signed out. The flag
// stores ONLY the boolean preference — never credentials, passwords or
// authentication tokens. Unavailable storage (private mode, blocked) is
// tolerated gracefully: the in-memory flag still applies for this session.
const LOGOUT_PREFERENCE_KEY = 'defrost.signedOutIntentionally';

function readLogoutPreference(): boolean {
  try {
    return globalThis.localStorage?.getItem(LOGOUT_PREFERENCE_KEY) === 'true';
  } catch {
    return false; // storage unavailable — behave as an initial visitor
  }
}

function writeLogoutPreference(value: boolean): void {
  try {
    if (value) {
      globalThis.localStorage?.setItem(LOGOUT_PREFERENCE_KEY, 'true');
    } else {
      globalThis.localStorage?.removeItem(LOGOUT_PREFERENCE_KEY);
    }
  } catch {
    // Storage unavailable — in-memory flag alone governs this session.
  }
}

/** A guest signed out intentionally — ensureSignedIn must NOT auto-recreate. */
let signedOutIntentionally = readLogoutPreference();

function setSignedOutIntentionally(value: boolean): void {
  signedOutIntentionally = value;
  writeLogoutPreference(value);
}

/**
 * Waits for Firebase's INITIAL auth-state restoration (the persisted session
 * from a previous visit, or confirmed signed-out state) using the SDK's
 * native auth.authStateReady(). Must complete before any automatic anonymous
 * sign-in so a returning user is never duplicated.
 */
export function waitForAuthRestoration(): Promise<void> {
  return auth.authStateReady();
}

function statusOf(user: User | null): AccountStatus | null {
  if (!user) return null;
  const method: AuthMethod = user.isAnonymous
    ? 'anonymous'
    : user.providerData.some((p) => p.providerId === 'password')
      ? 'password'
      : 'password'; // upgraded accounts always carry the password provider
  return {
    uid: user.uid,
    method,
    email: user.isAnonymous ? null : user.email,
    isAnonymous: user.isAnonymous,
  };
}

/** Current authentication status, or null when signed out. */
export function getAccountStatus(): AccountStatus | null {
  return statusOf(auth.currentUser);
}

/** Current patient uid, or null if not signed in. */
export function currentPatientId(): string | null {
  return auth.currentUser?.uid ?? null;
}

// Subscribers beyond Firebase's own listener: identity-changing operations
// notify them EXPLICITLY after completion (a same-UID provider link may not
// re-emit onAuthStateChanged in every SDK version — the UI must refresh
// immediately regardless).
const authStateListeners: Array<(status: AccountStatus | null) => void> = [];

function notifyAuthState(): void {
  const status = statusOf(auth.currentUser);
  for (const listener of authStateListeners) {
    listener(status);
  }
}

/**
 * Subscribe to authentication state changes (wraps onAuthStateChanged).
 * Returns an unsubscribe function. Emits the CURRENT status immediately.
 */
export function subscribeToAuthState(
  onChange: (status: AccountStatus | null) => void,
): Unsubscribe {
  const unsubscribe = onAuthStateChanged(auth, (user) => onChange(statusOf(user)));
  authStateListeners.push(onChange);
  return () => {
    const idx = authStateListeners.indexOf(onChange);
    if (idx >= 0) authStateListeners.splice(idx, 1);
    unsubscribe();
  };
}

// ---------------------------------------------------------------------------
// Single-flight operation guard
// ---------------------------------------------------------------------------

let pendingOperation: Promise<User> | null = null;

/** Runs an exclusive auth operation. Concurrent unrelated calls receive a
 * typed 'operation-in-progress' error rather than sharing another call's
 * result. The guard is ALWAYS released, including on failure. */
function withAuthGuard(op: () => Promise<User>): Promise<User> {
  if (pendingOperation !== null) {
    return Promise.reject(new AuthError('operation-in-progress',
      'Another account operation is still in progress. Please wait for it to finish.'));
  }
  pendingOperation = op().finally(() => {
    pendingOperation = null;
  });
  return pendingOperation;
}

// ---------------------------------------------------------------------------
// Guest sign-in
// ---------------------------------------------------------------------------

// Single-flight guest sign-in promise (legacy shape preserved).
let pendingGuestSignIn: Promise<User> | null = null;

/** Test seam: reset module-level auth state between tests. Reads the CURRENT
 * storage preference (as a fresh page load would). Exposed for tests only. */
export function __resetAuthModuleStateForTests(): void {
  signedOutIntentionally = readLogoutPreference();
  pendingGuestSignIn = null;
  pendingOperation = null;
  authStateListeners.length = 0;
}

/**
 * Resolves once a user is signed in. Creates an anonymous guest ONLY during
 * initial onboarding — never after an intentional sign-out (call
 * resumeGuestAccess() to deliberately resume guest access after logout).
 * Existing consumers keep this contract unchanged.
 */
export function ensureSignedIn(): Promise<User> {
  const current = auth.currentUser;
  if (current) {
    return Promise.resolve(current);
  }
  if (signedOutIntentionally) {
    return Promise.reject(new AuthError('signed-out',
      'You are signed out. Sign in to your account, or choose "Continue as guest" to resume guest access.'));
  }
  pendingGuestSignIn ??= (async () => {
    // NEVER create a guest before the initial auth state is restored,
    // otherwise a returning permanent user gets duplicated.
    await waitForAuthRestoration();
    if (auth.currentUser) return auth.currentUser; // restored while waiting
    if (signedOutIntentionally) {
      throw new AuthError('signed-out',
        'You are signed out. Sign in to your account, or choose "Continue as guest" to resume guest access.');
    }
    return signInAnonymously(auth).then((cred) => cred.user);
  })().finally(() => {
    pendingGuestSignIn = null; // release; failures may retry
  });
  return pendingGuestSignIn;
}

/**
 * EXPLICIT guest resume after an intentional sign-out (frontend "Continue as
 * guest" action). Creates a FRESH anonymous identity — the previous guest
 * identity lives in the browser that was signed out of and is not restored.
 */
export function resumeGuestAccess(): Promise<User> {
  return withAuthGuard(async () => {
    setSignedOutIntentionally(false);
    if (auth.currentUser) return auth.currentUser;
    const cred = await signInAnonymously(auth);
    notifyAuthState();
    return cred.user;
  });
}

// ---------------------------------------------------------------------------
// Permanent accounts
// ---------------------------------------------------------------------------

/**
 * Registers a BRAND-NEW permanent account and signs in to it. Must be called
 * while signed OUT; a guest session must use upgradeGuestAccount() instead
 * (registering mid-guest would strand the guest's records under its uid).
 */
export function registerAccount(email: string, password: string): Promise<User> {
  if (auth.currentUser?.isAnonymous) {
    return Promise.reject(new AuthError('register-while-guest',
      'You are currently using a guest account. Use "Upgrade my account" to keep your existing progress.'));
  }
  return withAuthGuard(async () => {
    try {
      const cred = await createUserWithEmailAndPassword(auth, email, password);
      setSignedOutIntentionally(false);
      notifyAuthState();
      return cred.user;
    } catch (err) {
      if (err instanceof AuthError) throw err; // already typed
      throw toAuthError(err); // friendly mapping, consistent with sign-in
    }
  });
}

/**
 * Upgrades the CURRENT anonymous guest to a permanent email/password account
 * using EmailAuthProvider + linkWithCredential. The UID stays UNCHANGED, so
 * every existing record (references, sessions, diary, movement sequences)
 * remains accessible. On ANY failure the guest identity is untouched.
 */
export function upgradeGuestAccount(email: string, password: string): Promise<User> {
  return withAuthGuard(async () => {
    const guest = auth.currentUser;
    if (!guest || !guest.isAnonymous) {
      throw new AuthError('guest-session-required',
        'Account upgrading needs an active guest session. Please continue as a guest first.');
    }
    const credential = EmailAuthProvider.credential(email, password);
    try {
      const cred = await linkWithCredential(guest, credential);
      notifyAuthState(); // immediate UI refresh even if the SDK emits nothing
      return cred.user; // SAME uid, no longer anonymous
    } catch (err) {
      // Firebase itself leaves the guest identity intact on link failure —
      // we rethrow as a typed, patient-friendly error.
      throw toAuthError(err);
    }
  });
}

/** Options for signing in to an existing permanent account. */
export interface SignInOptions {
  /**
   * REQUIRED to switch away from an active guest session, and must name the
   * CURRENT guest uid — a stale confirmation (from a previous guest) is
   * rejected. Progress recorded under the guest uid will NOT be accessible
   * after the switch; the guest must upgrade instead to keep it.
   */
  confirmDiscardGuest?: { guestUid: string };
}

/**
 * Signs in to an EXISTING permanent account. If an anonymous guest session
 * is active, this throws 'guest-switch-confirmation-required' (carrying the
 * guest uid) unless options.confirmDiscardGuest matches the CURRENT guest
 * uid exactly.
 */
export function signInToAccount(
  email: string,
  password: string,
  options: SignInOptions = {},
): Promise<User> {
  return withAuthGuard(async () => {
    const current = auth.currentUser;
    if (current?.isAnonymous) {
      const confirmUid = options.confirmDiscardGuest?.guestUid;
      if (confirmUid === undefined || confirmUid !== current.uid) {
        throw new AuthError('guest-switch-confirmation-required',
          'Signing in will leave your guest progress behind. Confirm the switch to continue, ' +
          'or upgrade your guest account instead to keep your progress.');
      }
    }
    setSignedOutIntentionally(false);
    try {
      const cred = await signInWithEmailAndPassword(auth, email, password);
      // Guard against an identity race: if the resolved user is not the
      // requested account (e.g. another operation replaced it), the result
      // is not shared with this caller.
      // Compare case-insensitively: Firebase preserves the email's casing
      // as registered, so a patient typing MixedCase@Example.com must not be
      // rejected as an identity mismatch after a successful sign-in.
      if (
        (cred.user.email ?? '').toLowerCase() !== email.trim().toLowerCase()
      ) {
        throw new AuthError('unknown',
          'Sign-in could not be completed. Please try again.');
      }
      notifyAuthState();
      return cred.user;
    } catch (err) {
      throw toAuthError(err);
    }
  });
}

/**
 * Intentional sign-out. Clears the local session; the patient's records stay
 * safely in Firestore under their uid. Afterwards ensureSignedIn() will NOT
 * create a new guest automatically — the frontend offers "sign in" or
 * "Continue as guest" (resumeGuestAccess()).
 */
export async function signOutPatient(): Promise<void> {
  await signOut(auth);
  setSignedOutIntentionally(true);
  notifyAuthState();
}

/**
 * Sends a password-reset email. Works for any email address; no account
 * information is disclosed beyond Firebase's standard behaviour.
 */
export function sendPasswordReset(email: string): Promise<void> {
  return sendPasswordResetEmail(auth, email).then(() => undefined, (err: unknown) => {
    throw toAuthError(err);
  });
}

// Member 3 (Yonghee) — unit tests for account authentication. Firebase Auth
// is fully mocked; no emulator or production Firebase is touched.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// Mock firebase/app -> firebase.ts singletons stay controllable. Mocks are
// declared with vi.hoisted so both the vi.mock factories and the tests below
// share ONE typed mock instance (no unsafe casts of the real Auth types).
const {
  authStateReadyMock,
  onAuthStateChangedMock,
} = vi.hoisted(() => {
  const listeners: Array<(user: unknown) => void> = [];
  // Explicit implementation signatures keep the mocks' inferred types
  // compatible with every usage below (restoration promises, factories).
  const authStateReadyMock = vi.fn(
    (): Promise<void> => Promise.resolve(undefined),
  );
  const onAuthStateChangedMock = vi.fn(
    (_auth: unknown, cb: (user: unknown) => void): (() => void) => {
      listeners.push(cb);
      return () => {
        const idx = listeners.indexOf(cb);
        if (idx >= 0) listeners.splice(idx, 1);
      };
    },
  );
  return { authStateReadyMock, onAuthStateChangedMock };
});

const currentUserHolder: { current: unknown } = { current: null };

vi.mock('../firebase', () => ({
  auth: {
    get currentUser() {
      return currentUserHolder.current;
    },
    set currentUser(user: unknown) {
      currentUserHolder.current = user;
    },
    authStateReady: () => authStateReadyMock(),
    onAuthStateChanged: (callback: (user: unknown) => void) =>
      onAuthStateChangedMock(undefined, callback),
  },
  db: {},
  default: {},
}));

const signInAnonymouslyMock = vi.fn();
const signInWithEmailAndPasswordMock = vi.fn();
const createUserWithEmailAndPasswordMock = vi.fn();
const signOutMock = vi.fn();
const sendPasswordResetEmailMock = vi.fn();
const linkWithCredentialMock = vi.fn();
// Explicit email/password parameters: the bare vi.fn() would infer a
// zero-argument signature and reject the (email, password) call.
const credentialMock = vi.fn((email: string, password: string) => ({
  __credential: true,
  email,
  password,
}));

vi.mock('firebase/auth', () => ({
  signInAnonymously: (...a: unknown[]) => signInAnonymouslyMock(...a),
  signInWithEmailAndPassword: (...a: unknown[]) => signInWithEmailAndPasswordMock(...a),
  createUserWithEmailAndPassword: (...a: unknown[]) => createUserWithEmailAndPasswordMock(...a),
  signOut: (...a: unknown[]) => signOutMock(...a),
  sendPasswordResetEmail: (...a: unknown[]) => sendPasswordResetEmailMock(...a),
  linkWithCredential: (...a: unknown[]) => linkWithCredentialMock(...a),
  onAuthStateChanged: onAuthStateChangedMock,
  EmailAuthProvider: { credential: (email: string, password: string) => credentialMock(email, password) },
}));

import {
  ensureSignedIn,
  resumeGuestAccess,
  registerAccount,
  upgradeGuestAccount,
  signInToAccount,
  signOutPatient,
  sendPasswordReset,
  getAccountStatus,
  currentPatientId,
  subscribeToAuthState,
  waitForAuthRestoration,
} from '../auth';

interface MockUser {
  uid: string;
  isAnonymous: boolean;
  email: string | null;
  providerData: { providerId: string }[];
}

function guestUser(uid = 'guest-uid-1'): MockUser {
  return { uid, isAnonymous: true, email: null, providerData: [] };
}

function permanentUser(uid = 'perm-uid-1', email = 'patient@example.com'): MockUser {
  return { uid, isAnonymous: false, email, providerData: [{ providerId: 'password' }] };
}

// The service reads auth.currentUser via the mocked module object.
function setCurrentUser(user: MockUser | null): void {
  currentUserHolder.current = user;
}

beforeEach(() => {
  vi.clearAllMocks();
  setCurrentUser(null);
  signInAnonymouslyMock.mockReset().mockResolvedValue({ user: guestUser() });
  signInWithEmailAndPasswordMock.mockReset();
  createUserWithEmailAndPasswordMock.mockReset().mockResolvedValue({ user: permanentUser('new-uid') });
  signOutMock.mockReset().mockResolvedValue(undefined);
  sendPasswordResetEmailMock.mockReset().mockResolvedValue(undefined);
  linkWithCredentialMock.mockReset();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('existing anonymous authentication', () => {
  it('creates an anonymous guest when nobody is signed in', async () => {
    const user = (await ensureSignedIn()) as unknown as MockUser;
    expect(user.isAnonymous).toBe(true);
    expect(signInAnonymouslyMock).toHaveBeenCalledTimes(1);
  });

  it('returns the already-signed-in user without a new sign-in', async () => {
    setCurrentUser(permanentUser());
    const user = (await ensureSignedIn()) as unknown as MockUser;
    expect(user.uid).toBe('perm-uid-1');
    expect(signInAnonymouslyMock).not.toHaveBeenCalled();
  });
});

describe('auth-state restoration', () => {
  it('waits for initial restoration before creating a guest', async () => {
    const ready = authStateReadyMock;
    let resolveReady: () => void = () => {};
    ready.mockReset().mockReturnValue(new Promise<void>((res) => { resolveReady = res; }));
    const pending = ensureSignedIn();
    expect(signInAnonymouslyMock).not.toHaveBeenCalled(); // waiting
    resolveReady();
    await pending;
    expect(signInAnonymouslyMock).toHaveBeenCalledTimes(1);
  });

  it('restores an existing identity instead of creating a guest', async () => {
    const ready = authStateReadyMock;
    let resolveReady: () => void = () => {};
    ready.mockReset().mockReturnValue(new Promise<void>((res) => { resolveReady = res; }));
    const pending = ensureSignedIn();
    // The restored session appears while we are waiting.
    setCurrentUser(permanentUser());
    resolveReady();
    const user = (await pending) as unknown as MockUser;
    expect(user.uid).toBe('perm-uid-1');
    expect(signInAnonymouslyMock).not.toHaveBeenCalled();
  });

  it('signing in to a permanent account does not create an unnecessary anonymous identity', async () => {
    signInWithEmailAndPasswordMock.mockResolvedValue({ user: permanentUser() });
    const user = (await signInToAccount('patient@example.com', 'pw12345')) as unknown as MockUser;
    expect(user.uid).toBe('perm-uid-1');
    expect(signInAnonymouslyMock).not.toHaveBeenCalled();
  });
});

describe('intentional sign-out semantics', () => {
  it('ensureSignedIn() refuses to auto-create a guest after logout', async () => {
    signInWithEmailAndPasswordMock.mockResolvedValue({ user: permanentUser() });
    await signInToAccount('patient@example.com', 'pw12345');
    await signOutPatient();
    expect(signOutMock).toHaveBeenCalledTimes(1);
    setCurrentUser(null);

    await expect(ensureSignedIn()).rejects.toThrow(/signed out/i);
    expect(signInAnonymouslyMock).not.toHaveBeenCalled();
  });

  it('resumeGuestAccess() explicitly resumes guest access after logout', async () => {
    await signOutPatient();
    setCurrentUser(null);
    signInAnonymouslyMock.mockResolvedValue({ user: guestUser('fresh-guest') });

    const user = (await resumeGuestAccess()) as unknown as MockUser;
    expect(user.uid).toBe('fresh-guest');
    expect(user.isAnonymous).toBe(true);
    // And ensureSignedIn now works again for existing consumers.
    setCurrentUser(guestUser('fresh-guest'));
    await expect(ensureSignedIn()).resolves.toBeTruthy();
  });
});

describe('concurrency & the operation guard', () => {
  it('concurrent ensureSignedIn() calls share one guest sign-in (single-flight)', async () => {
    let resolveSignIn: (v: { user: MockUser }) => void = () => {};
    signInAnonymouslyMock.mockReset().mockReturnValue(
      new Promise<{ user: MockUser }>((res) => { resolveSignIn = res; }),
    );
    const p1 = ensureSignedIn();
    const p2 = ensureSignedIn();
    resolveSignIn({ user: guestUser('shared') });
    const [u1, u2] = await Promise.all([p1, p2]);
    expect((u1 as MockUser).uid).toBe('shared');
    expect((u2 as MockUser).uid).toBe('shared');
    expect(signInAnonymouslyMock).toHaveBeenCalledTimes(1);
  });

  it('overlapping explicit operations: the second receives a typed error, not a shared result', async () => {
    let resolveFirst: (v: { user: MockUser }) => void = () => {};
    signInWithEmailAndPasswordMock.mockReturnValueOnce(
      new Promise<{ user: MockUser }>((res) => { resolveFirst = res; }),
    );
    const first = signInToAccount('a@example.com', 'pw12345');
    await expect(signInToAccount('b@example.com', 'pw12345')).rejects
      .toMatchObject({ code: 'operation-in-progress' });
    resolveFirst({ user: permanentUser('perm-uid-1', 'a@example.com') });
    const user = (await first) as unknown as MockUser;
    expect(user.email).toBe('a@example.com');
  });

  it('a FAILED operation releases the guard for the next attempt', async () => {
    const firebaseErr = Object.assign(new Error('busy'), { code: 'auth/network-request-failed' });
    signInWithEmailAndPasswordMock.mockRejectedValueOnce(firebaseErr);
    await expect(signInToAccount('a@example.com', 'pw12345')).rejects
      .toMatchObject({ code: 'network-request-failed' });
    // Guard released: a new attempt goes through (and succeeds). The mock's
    // user email MUST match the requested email — the production service
    // verifies the resolved identity is the requested account.
    signInWithEmailAndPasswordMock.mockResolvedValueOnce(
      { user: permanentUser('perm-uid-1', 'a@example.com') },
    );
    await expect(signInToAccount('a@example.com', 'pw12345')).resolves.toBeTruthy();
  });

  it('a failed operation preserves the previous identity (guest untouched)', async () => {
    const guest = guestUser('guest-keep');
    setCurrentUser(guest);
    const firebaseErr = Object.assign(new Error('in use'), { code: 'auth/email-already-in-use' });
    linkWithCredentialMock.mockRejectedValueOnce(firebaseErr);

    await expect(upgradeGuestAccount('taken@example.com', 'pw12345')).rejects
      .toMatchObject({ code: 'email-already-in-use' });
    expect(currentPatientId()).toBe('guest-keep'); // identity preserved
    expect(getAccountStatus()?.isAnonymous).toBe(true);
  });
});

describe('guest account upgrading', () => {
  it('links the credential to the guest and preserves the uid', async () => {
    const guest = guestUser('guest-keep');
    setCurrentUser(guest);
    const upgraded = { ...guest, isAnonymous: false, email: 'patient@example.com', providerData: [{ providerId: 'password' }] };
    linkWithCredentialMock.mockResolvedValueOnce({ user: upgraded });

    const user = (await upgradeGuestAccount('patient@example.com', 'pw12345')) as unknown as MockUser;
    expect(user.uid).toBe('guest-keep'); // UID UNCHANGED
    expect(user.isAnonymous).toBe(false);
    // The credential is built from the exact email/password the patient
    // entered (EmailAuthProvider.credential), and linked to the GUEST user.
    expect(credentialMock).toHaveBeenCalledWith('patient@example.com', 'pw12345');
    expect(linkWithCredentialMock).toHaveBeenCalledWith(guest, {
      __credential: true,
      email: 'patient@example.com',
      password: 'pw12345',
    });
  });

  it('maps auth/credential-already-in-use to a typed error without data changes', async () => {
    setCurrentUser(guestUser('guest-2'));
    linkWithCredentialMock.mockRejectedValueOnce(
      Object.assign(new Error('cred'), { code: 'auth/credential-already-in-use' }),
    );
    await expect(upgradeGuestAccount('x@example.com', 'pw12345')).rejects
      .toMatchObject({ code: 'credential-already-in-use' });
  });

  it('requires an active guest session', async () => {
    setCurrentUser(null);
    await expect(upgradeGuestAccount('x@example.com', 'pw12345')).rejects
      .toMatchObject({ code: 'guest-session-required' });
    setCurrentUser(permanentUser());
    await expect(upgradeGuestAccount('x@example.com', 'pw12345')).rejects
      .toMatchObject({ code: 'guest-session-required' });
  });
});

describe('registerAccount', () => {
  it('registers while signed out', async () => {
    const user = (await registerAccount('new@example.com', 'pw12345')) as unknown as MockUser;
    expect(user.uid).toBe('new-uid');
  });

  it('refuses registration during a guest session (progress would be stranded)', async () => {
    setCurrentUser(guestUser());
    await expect(registerAccount('new@example.com', 'pw12345')).rejects
      .toMatchObject({ code: 'register-while-guest' });
    expect(createUserWithEmailAndPasswordMock).not.toHaveBeenCalled();
  });
});

describe('signing in over a guest session', () => {
  it('requires an explicit confirmation naming the CURRENT guest uid', async () => {
    setCurrentUser(guestUser('guest-A'));
    await expect(signInToAccount('patient@example.com', 'pw12345')).rejects
      .toMatchObject({ code: 'guest-switch-confirmation-required' });
    expect(signInWithEmailAndPasswordMock).not.toHaveBeenCalled();
  });

  it('rejects a STALE confirmation naming a different guest uid', async () => {
    setCurrentUser(guestUser('guest-A'));
    await expect(
      signInToAccount('patient@example.com', 'pw12345', { confirmDiscardGuest: { guestUid: 'guest-STALE' } }),
    ).rejects.toMatchObject({ code: 'guest-switch-confirmation-required' });
    expect(signInWithEmailAndPasswordMock).not.toHaveBeenCalled();
  });

  it('proceeds when the confirmation matches the current guest uid', async () => {
    setCurrentUser(guestUser('guest-A'));
    signInWithEmailAndPasswordMock.mockResolvedValueOnce({ user: permanentUser('perm-uid-9') });
    const user = (await signInToAccount('patient@example.com', 'pw12345', {
      confirmDiscardGuest: { guestUid: 'guest-A' },
    })) as unknown as MockUser;
    expect(user.uid).toBe('perm-uid-9');
  });
});

describe('password reset & status', () => {
  it('sends a reset email and maps failures to friendly errors', async () => {
    await sendPasswordReset('patient@example.com');
    expect(sendPasswordResetEmailMock).toHaveBeenCalledWith(expect.anything(), 'patient@example.com');

    sendPasswordResetEmailMock.mockRejectedValueOnce(
      Object.assign(new Error('bad'), { code: 'auth/invalid-email' }),
    );
    await expect(sendPasswordReset('not-an-email')).rejects.toMatchObject({ code: 'invalid-email' });
  });

  it('getAccountStatus reports guest and permanent identities correctly', () => {
    expect(getAccountStatus()).toBeNull();
    setCurrentUser(guestUser('g1'));
    expect(getAccountStatus()).toMatchObject({ uid: 'g1', method: 'anonymous', isAnonymous: true, email: null });
    setCurrentUser(permanentUser('p1'));
    expect(getAccountStatus()).toMatchObject({ uid: 'p1', method: 'password', isAnonymous: false, email: 'patient@example.com' });
  });

  it('subscribeToAuthState forwards onAuthStateChanged emissions', () => {
    onAuthStateChangedMock.mockClear();
    const unsub = subscribeToAuthState(() => undefined);
    expect(onAuthStateChangedMock).toHaveBeenCalledTimes(1);
    expect(typeof unsub).toBe('function');
    unsub();
  });

  it('waitForAuthRestoration delegates to auth.authStateReady()', async () => {
    const ready = authStateReadyMock;
    ready.mockClear();
    await waitForAuthRestoration();
    expect(ready).toHaveBeenCalled();
  });
});

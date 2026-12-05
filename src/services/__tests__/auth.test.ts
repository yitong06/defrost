// Member 3 (Yonghee) — unit tests for account authentication. Firebase Auth
// is fully mocked; no emulator or production Firebase is touched.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// Node test environment has no localStorage: provide a minimal stub the
// service's logout-preference persistence can use (production code falls
// back to in-memory when storage is unavailable; the stub lets tests verify
// the persistent behaviour deterministically).
//
// The backing Map is declared SEPARATELY and referenced directly by the
// stub's methods — `this` inside an object literal passed to vi.stubGlobal
// is inferred as {} by TypeScript, so this.store would not compile. The
// Map lives at module scope so vi.hoisted/vi.mock factories and every test
// share one storage instance.
const localStorageStore = new Map<string, string>();

vi.stubGlobal('localStorage', {
  getItem(key: string): string | null {
    return localStorageStore.get(key) ?? null;
  },
  setItem(key: string, value: string): void {
    localStorageStore.set(key, value);
  },
  removeItem(key: string): void {
    localStorageStore.delete(key);
  },
  clear(): void {
    localStorageStore.clear();
  },
});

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
  __resetAuthModuleStateForTests,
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
  localStorage.clear();
  __resetAuthModuleStateForTests();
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

describe('persistent intentional logout', () => {
  it('logout preference survives a simulated reload (module state re-read)', async () => {
    signInWithEmailAndPasswordMock.mockResolvedValue({ user: permanentUser() });
    await signInToAccount('patient@example.com', 'pw12345');
    await signOutPatient();
    setCurrentUser(null);

    // Simulated reload: only module state re-initialises from storage.
    __resetAuthModuleStateForTests();
    await expect(ensureSignedIn()).rejects.toMatchObject({ code: 'signed-out' });
    expect(signInAnonymouslyMock).not.toHaveBeenCalled();
  });

  it('successful login clears the logout preference', async () => {
    await signOutPatient();
    __resetAuthModuleStateForTests();

    signInWithEmailAndPasswordMock.mockResolvedValue(
      { user: permanentUser('perm-uid-1', 'patient@example.com') },
    );
    await signInToAccount('patient@example.com', 'pw12345');

    // Reload after login: no guest auto-creation because a user IS restored
    // (currentUser present) and the preference is cleared.
    __resetAuthModuleStateForTests();
    setCurrentUser(permanentUser('perm-uid-1', 'patient@example.com'));
    await expect(ensureSignedIn()).resolves.toBeTruthy();
    expect(signInAnonymouslyMock).not.toHaveBeenCalled();
    expect(localStorage.getItem('defrost.signedOutIntentionally')).toBeNull();
  });

  it('registration clears the logout preference', async () => {
    await signOutPatient();
    expect(localStorage.getItem('defrost.signedOutIntentionally')).toBe('true');
    await registerAccount('new@example.com', 'pw12345');
    expect(localStorage.getItem('defrost.signedOutIntentionally')).toBeNull();
  });

  it('explicit resumeGuestAccess clears the logout preference', async () => {
    await signOutPatient();
    setCurrentUser(null);
    signInAnonymouslyMock.mockResolvedValue({ user: guestUser('fresh') });

    await resumeGuestAccess();
    expect(localStorage.getItem('defrost.signedOutIntentionally')).toBeNull();
    // And a simulated reload no longer blocks guest onboarding.
    __resetAuthModuleStateForTests();
    setCurrentUser(guestUser('fresh'));
    await expect(ensureSignedIn()).resolves.toBeTruthy();
  });

  it('initial visitors (no preference) still receive automatic guest access', async () => {
    // No logout ever happened in this test; storage is empty.
    __resetAuthModuleStateForTests();
    const user = (await ensureSignedIn()) as unknown as MockUser;
    expect(user.isAnonymous).toBe(true);
    expect(signInAnonymouslyMock).toHaveBeenCalledTimes(1);
  });

  it('unavailable browser storage is tolerated gracefully', async () => {
    // Simulate storage becoming unavailable (throws on access).
    const original = globalThis.localStorage;
    vi.stubGlobal('localStorage', {
      get getItem(): () => null {
        throw new Error('storage blocked');
      },
    });
    try {
      __resetAuthModuleStateForTests(); // must not throw
      await signOutPatient(); // preference write fails silently
      setCurrentUser(null);
      // In-memory flag still applies within the session.
      await expect(ensureSignedIn()).rejects.toMatchObject({ code: 'signed-out' });
    } finally {
      vi.stubGlobal('localStorage', original);
    }
  });
});

describe('email normalisation on sign-in', () => {
  it('accepts a valid login whose email casing differs from the registered one', async () => {
    signInWithEmailAndPasswordMock.mockResolvedValue(
      { user: permanentUser('perm-uid-1', 'Patient@Example.com') },
    );
    const user = (await signInToAccount('patient@example.com', 'pw12345')) as unknown as MockUser;
    expect(user.uid).toBe('perm-uid-1');
  });

  it('still rejects a genuine identity mismatch', async () => {
    signInWithEmailAndPasswordMock.mockResolvedValue(
      { user: permanentUser('perm-uid-1', 'other@example.com') },
    );
    await expect(signInToAccount('patient@example.com', 'pw12345')).rejects
      .toMatchObject({ code: 'unknown' });
  });
});

describe('auth-state subscribers after account linking', () => {
  it('subscribers receive the updated status after upgrade WITHOUT relying on an SDK emission', async () => {
    // The upgrade notifies subscribers EXPLICITLY (a same-UID provider link
    // may not re-emit onAuthStateChanged in every SDK version) — the UI
    // refreshes immediately regardless. Set the upgraded user AFTER the
    // link mock resolves, as the SDK would.
    const guest = guestUser('guest-keep');
    setCurrentUser(guest);
    const upgraded = { ...guest, isAnonymous: false, email: 'patient@example.com', providerData: [{ providerId: 'password' }] };
    linkWithCredentialMock.mockImplementationOnce(async () => {
      // The SDK updates currentUser as part of the successful link.
      setCurrentUser(upgraded);
      return { user: upgraded };
    });

    const emissions: Array<{ uid: string; isAnonymous: boolean; email: string | null }> = [];
    const unsub = subscribeToAuthState((status) => {
      if (status) emissions.push({ uid: status.uid, isAnonymous: status.isAnonymous, email: status.email });
    });
    try {
      await upgradeGuestAccount('patient@example.com', 'pw12345');
      // NO manual SDK-listener invocation here: the explicit notify must
      // have delivered the upgraded status on its own.
      const last = emissions[emissions.length - 1];
      expect(last).toMatchObject({ uid: 'guest-keep', isAnonymous: false, email: 'patient@example.com' });
    } finally {
      unsub();
    }
  });

  it('sign-out also notifies subscribers explicitly', async () => {
    setCurrentUser(permanentUser('perm-uid-1'));
    const emissions: Array<string | null> = [];
    const unsub = subscribeToAuthState((status) => {
      emissions.push(status?.uid ?? null);
    });
    try {
      await signOutPatient();
      setCurrentUser(null); // the SDK clears the session on sign-out
      // The notification fires from the service, not the SDK listener:
      expect(emissions).toContain('perm-uid-1'); // immediate status at notify time
    } finally {
      unsub();
    }
  });
});

describe('upgrade identity guard (integration regression)', () => {
  it('upgrade is refused when the current identity is a PERMANENT user, not a guest', async () => {
    // The preview bug class: the header showed "Guest" from a stale render
    // while the live SDK identity had already changed to a permanent user —
    // the upgrade must refuse rather than act on the wrong identity.
    setCurrentUser(permanentUser('perm-uid-1'));
    await expect(upgradeGuestAccount('x@example.com', 'pw12345')).rejects
      .toMatchObject({ code: 'guest-session-required' });
    expect(linkWithCredentialMock).not.toHaveBeenCalled();
  });

  it('upgrade is refused when nobody is signed in (identity still restoring)', async () => {
    setCurrentUser(null);
    await expect(upgradeGuestAccount('x@example.com', 'pw12345')).rejects
      .toMatchObject({ code: 'guest-session-required' });
    expect(linkWithCredentialMock).not.toHaveBeenCalled();
  });

  it('upgrade succeeds only for a live anonymous identity, preserving the uid', async () => {
    const guest = guestUser('guest-live');
    setCurrentUser(guest);
    const upgraded = { ...guest, isAnonymous: false, email: 'patient@example.com', providerData: [{ providerId: 'password' }] };
    linkWithCredentialMock.mockResolvedValueOnce({ user: upgraded });
    const user = (await upgradeGuestAccount('patient@example.com', 'pw12345')) as unknown as MockUser;
    expect(user.uid).toBe('guest-live');
    expect(user.isAnonymous).toBe(false);
  });

  it('a failed upgrade leaves the guest identity untouched (no replacement)', async () => {
    const guest = guestUser('guest-keep-2');
    setCurrentUser(guest);
    linkWithCredentialMock.mockRejectedValueOnce(
      Object.assign(new Error('in use'), { code: 'auth/email-already-in-use' }),
    );
    await expect(upgradeGuestAccount('taken@example.com', 'pw12345')).rejects
      .toMatchObject({ code: 'email-already-in-use' });
    expect(currentPatientId()).toBe('guest-keep-2');
    expect(getAccountStatus()?.isAnonymous).toBe(true);
  });

  it('failed registration does not sign anyone in or change the current identity', async () => {
    setCurrentUser(null);
    createUserWithEmailAndPasswordMock.mockRejectedValueOnce(
      Object.assign(new Error('in use'), { code: 'auth/email-already-in-use' }),
    );
    await expect(registerAccount('taken@example.com', 'pw12345')).rejects
      .toMatchObject({ code: 'email-already-in-use' });
    expect(currentPatientId()).toBeNull();
  });
});

describe('guest-switch confirmation binding (integration regression)', () => {
  it('a stale confirmation is rejected when the active guest changed since the request', async () => {
    // The deterministic confirmation LIFECYCLE: the patient requests
    // sign-in while guest A is active (no confirmation yet → the request is
    // rejected and the UI asks); the identity then swaps to guest B; the
    // patient confirms with the ORIGINAL guest A uid — the service must
    // reject because the guest they agreed to leave is no longer active,
    // and Firebase sign-in is never invoked.
    setCurrentUser(guestUser('guest-A'));
    // 1) Request without confirmation — refused, asks for confirmation.
    await expect(
      signInToAccount('patient@example.com', 'pw12345'),
    ).rejects.toMatchObject({ code: 'guest-switch-confirmation-required' });
    expect(signInWithEmailAndPasswordMock).not.toHaveBeenCalled();

    // 2) The active identity changes before the patient confirms.
    setCurrentUser(guestUser('guest-B'));

    // 3) The confirmation names the ORIGINAL guest (A) — stale, rejected.
    await expect(
      signInToAccount('patient@example.com', 'pw12345', {
        confirmDiscardGuest: { guestUid: 'guest-A' },
      }),
    ).rejects.toMatchObject({ code: 'guest-switch-confirmation-required' });
    expect(signInWithEmailAndPasswordMock).not.toHaveBeenCalled();

    // 4) A confirmation naming the CURRENT guest (B) is the only one that
    //    proceeds — and it does so immediately (no further opportunity to
    //    swap identities before the Firebase call).
    signInWithEmailAndPasswordMock.mockResolvedValueOnce(
      { user: permanentUser('perm-uid-1', 'patient@example.com') },
    );
    const user = (await signInToAccount('patient@example.com', 'pw12345', {
      confirmDiscardGuest: { guestUid: 'guest-B' },
    })) as unknown as MockUser;
    expect(user.uid).toBe('perm-uid-1');
  });

  it('a guest-switch confirmation for a DIFFERENT uid than the active guest is rejected', async () => {
    setCurrentUser(guestUser('guest-B'));
    await expect(
      signInToAccount('patient@example.com', 'pw12345', {
        confirmDiscardGuest: { guestUid: 'guest-DIFFERENT' },
      }),
    ).rejects.toMatchObject({ code: 'guest-switch-confirmation-required' });
    expect(signInWithEmailAndPasswordMock).not.toHaveBeenCalled();
  });
});

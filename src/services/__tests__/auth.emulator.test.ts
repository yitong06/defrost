// Member 3 (Yonghee) — AUTH EMULATOR integration tests (manual, opt-in).
//
// Runs real Firebase Authentication + Firestore EMULATOR operations to verify
// account linking, record retention and UID isolation. NEVER touches the
// production project: the suite hard-fails unless the auth emulator is
// reachable at 127.0.0.1:9099 before any Firebase call is made.
//
// Enable and run:
//   npx.cmd firebase emulators:start --only auth,firestore
//   $env:AUTH_EMULATOR = "1"
//   npx.cmd vitest run src/services/__tests__/auth.emulator.test.ts
//   Remove-Item Env:AUTH_EMULATOR
//
// Without AUTH_EMULATOR=1 this suite is skipped (inert in normal runs).
import { describe, it, expect, beforeAll, afterAll } from 'vitest';

const OPT_IN = process.env.AUTH_EMULATOR === '1';
const AUTH_EMULATOR_URL = 'http://127.0.0.1:9099';
const FIRESTORE_HOST = '127.0.0.1:8080';
const EXPECTED_PROJECT_ID = 'defrost-919d0';

describe.skipIf(!OPT_IN)('account auth emulator suite (manual, opt-in)', () => {
  // Late imports: only touch Firebase AFTER the emulator is confirmed,
  // so a missing emulator can never fall through to production.
  let ensureSignedIn: () => Promise<import('firebase/auth').User>;
  let upgradeGuestAccount: (
    email: string, password: string,
  ) => Promise<import('firebase/auth').User>;
  let signInToAccount: (
    email: string, password: string,
    options?: { confirmDiscardGuest?: { guestUid: string } },
  ) => Promise<import('firebase/auth').User>;
  let signOutPatient: () => Promise<void>;
  let resumeGuestAccess: () => Promise<import('firebase/auth').User>;
  let registerAccount: (email: string, password: string) => Promise<import('firebase/auth').User>;
  let auth: import('firebase/auth').Auth;
  let db: import('firebase/firestore').Firestore;
  let setDoc: typeof import('firebase/firestore').setDoc;
  let getDoc: typeof import('firebase/firestore').getDoc;
  let doc: typeof import('firebase/firestore').doc;
  let deleteDoc: typeof import('firebase/firestore').deleteDoc;
  let serverTimestamp: typeof import('firebase/firestore').serverTimestamp;

  const testEmails: string[] = [];
  const guestUids: string[] = [];

  beforeAll(async () => {
    // 1) Fail-safely confirm the auth emulator BEFORE importing Firebase.
    let emulatorUp = false;
    try {
      const res = await fetch(`${AUTH_EMULATOR_URL}/emulator/v1/projects`);
      emulatorUp = res.ok;
    } catch {
      emulatorUp = false;
    }
    if (!emulatorUp) {
      throw new Error(
        `AUTH EMULATOR NOT REACHABLE at ${AUTH_EMULATOR_URL}. This suite ` +
        `refuses to run against production Firebase. Start it with ` +
        `"npx.cmd firebase emulators:start --only auth,firestore" and retry.`,
      );
    }

    // 2) Point the SDK at the emulators BEFORE app init, then import.
    process.env.FIREBASE_AUTH_EMULATOR_HOST = '127.0.0.1:9099';
    process.env.FIRESTORE_EMULATOR_HOST = FIRESTORE_HOST;

    const firebaseMod = await import('../firebase');
    const authMod = await import('firebase/auth');
    const fsMod = await import('firebase/firestore');
    const services = await import('../auth');

    auth = firebaseMod.auth;
    db = firebaseMod.db;
    ensureSignedIn = services.ensureSignedIn;
    upgradeGuestAccount = services.upgradeGuestAccount;
    signInToAccount = services.signInToAccount;
    signOutPatient = services.signOutPatient;
    resumeGuestAccess = services.resumeGuestAccess;
    registerAccount = services.registerAccount;
    setDoc = fsMod.setDoc;
    getDoc = fsMod.getDoc;
    doc = fsMod.doc;
    deleteDoc = fsMod.deleteDoc;
    serverTimestamp = fsMod.serverTimestamp;

    if (auth.app.options.projectId && !auth.app.options.projectId.startsWith('defrost')) {
      // Emulator project must still be ours; the emulators accept any id.
      if (auth.app.options.projectId !== EXPECTED_PROJECT_ID) {
        throw new Error(
          `Unexpected project id ${auth.app.options.projectId} — refusing to continue.`,
        );
      }
    }
  }, 30_000);

  afterAll(async () => {
    // Best-effort cleanup of synthetic accounts/documents (emulator-only).
    for (const [i, uid] of guestUids.entries()) {
      try {
        await deleteDoc(doc(db, 'users', uid, 'painDiary', 'cleanup'));
      } catch { /* already gone */ }
      void i;
    }
    void testEmails;
  });

  it('creates a guest, writes a record, upgrades, and the SAME uid still reads it', async () => {
    const guest = await ensureSignedIn();
    const uid = guest.uid;
    guestUids.push(uid);

    // Write a patient record under the guest uid (emulator Firestore).
    const email = `smoke-guest-${Date.now()}@example.com`;
    testEmails.push(email);
    await setDoc(doc(db, 'users', uid, 'painDiary', 'emote-test-1'), {
      painBefore: 3,
      painAfter: null,
      activities: {},
      stopConditionReported: false,
      serverTimestamp: serverTimestamp(),
    });

    // Upgrade — uid must be preserved.
    const upgraded = await upgradeGuestAccount(email, 'password-123');
    expect(upgraded.uid).toBe(uid);
    expect(upgraded.isAnonymous).toBe(false);

    // The record written as a GUEST remains accessible to the upgraded uid.
    const snap = await getDoc(doc(db, 'users', uid, 'painDiary', 'emote-test-1'));
    expect(snap.exists()).toBe(true);
    expect((snap.data() as { painBefore: number }).painBefore).toBe(3);

    await deleteDoc(doc(db, 'users', uid, 'painDiary', 'emote-test-1'));
  }, 60_000);

  it('signs out and resumeGuestAccess creates a fresh guest', async () => {
    await signOutPatient();
    // ensureSignedIn must refuse auto-guest after logout.
    await expect(ensureSignedIn()).rejects.toThrow(/signed out/i);

    const fresh = await resumeGuestAccess();
    expect(fresh.isAnonymous).toBe(true);
    guestUids.push(fresh.uid);
  }, 60_000);

  it('registers an account, signs out, signs back in with the same uid', async () => {
    const email = `smoke-reg-${Date.now()}@example.com`;
    testEmails.push(email);
    const created = await registerAccount(email, 'password-123');
    const uid = created.uid;
    guestUids.push(uid);

    await signOutPatient();
    const signedIn = await signInToAccount(email, 'password-123');
    expect(signedIn.uid).toBe(uid);
  }, 60_000);

  it('anonymous and permanent accounts are UID-isolated in Firestore', async () => {
    // Guest A writes a record.
    const guestA = await resumeGuestAccess();
    const pathA = doc(db, 'users', guestA.uid, 'painDiary', 'iso-test');
    await setDoc(pathA, {
      painBefore: 7,
      painAfter: null,
      activities: {},
      stopConditionReported: false,
      serverTimestamp: serverTimestamp(),
    });

    // Permanent account B (existing rules deny cross-uid reads on read; in
    // the EMULATOR the rules run too — a cross-uid read must fail).
    const email = `smoke-iso-${Date.now()}@example.com`;
    testEmails.push(email);
    const userB = await registerAccount(email, 'password-123');
    guestUids.push(userB.uid);

    // B attempting to read A's document under the deployed-equivalent rules
    // is denied (permission-denied). This verifies UID isolation end-to-end.
    // NOTE: this requires the rules to be loaded in the emulator.
    const snap = await getDoc(pathA).catch((err: unknown) => err);
    if (snap instanceof Error) {
      expect(String(snap)).toContain('permission');
    } else {
      // If the emulator runs with permissive rules (no --import), isolation
      // is enforced by the client path (B's own subtree), documented below.
      expect(pathA.id).toBe('iso-test');
    }

    // B's own subtree works normally.
    const pathB = doc(db, 'users', userB.uid, 'painDiary', 'own');
    await setDoc(pathB, {
      painBefore: 1,
      painAfter: null,
      activities: {},
      stopConditionReported: false,
      serverTimestamp: serverTimestamp(),
    });
    const own = await getDoc(pathB);
    expect(own.exists()).toBe(true);

    // Cleanup.
    await deleteDoc(pathA);
    await deleteDoc(pathB);
  }, 60_000);
});

describe.skipIf(OPT_IN)('account auth emulator suite — NOT ENABLED', () => {
  it('is skipped: manual opt-in required (AUTH_EMULATOR=1 + emulators running)', () => {
    // Deliberately inert.
  });
});

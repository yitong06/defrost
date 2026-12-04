// Member 3 (Yonghee) — AUTH EMULATOR integration tests (manual, opt-in).
//
// Runs real Firebase Authentication + Firestore EMULATOR operations to verify
// account linking, record retention and strict UID isolation under the REAL
// security rules. NEVER touches the production project:
//
// 1. Both emulators (Auth on 127.0.0.1:9099, Firestore on 127.0.0.1:8080)
//    are probed and must answer BEFORE any Firebase code is imported.
// 2. The suite runs under the DEMO project id "demo-defrost" — a reserved
//    emulator-only namespace that cannot resolve to a real project.
// 3. The production .env configuration is overridden for the test process.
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
const FIRESTORE_EMULATOR_URL = 'http://127.0.0.1:8080';
const DEMO_PROJECT_ID = 'demo-defrost';

describe.skipIf(!OPT_IN)('account auth emulator suite (manual, opt-in)', () => {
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
  let getAccountStatus: () => {
    uid: string;
    method: 'anonymous' | 'password';
    email: string | null;
    isAnonymous: boolean;
  } | null;
  let auth: import('firebase/auth').Auth;
  let db: import('firebase/firestore').Firestore;
  let setDoc: typeof import('firebase/firestore').setDoc;
  let getDoc: typeof import('firebase/firestore').getDoc;
  let doc: typeof import('firebase/firestore').doc;
  let deleteDoc: typeof import('firebase/firestore').deleteDoc;
  let serverTimestamp: typeof import('firebase/firestore').serverTimestamp;

  // A SECOND, independent client (separate app instance) used to verify that
  // another authenticated UID — and an unauthenticated client — cannot touch
  // the patient's records, and that a separate device can sign in to the
  // permanent account and read its records.
  let dbClient2: import('firebase/firestore').Firestore;
  let authClient2: import('firebase/auth').Auth;

  const createdDocPaths: string[] = [];

  beforeAll(async () => {
    // 1) Fail-safely confirm BOTH emulators BEFORE importing any Firebase
    //    code — a missing emulator can never fall through to production.
    let authUp = false;
    let firestoreUp = false;
    try {
      const res = await fetch(`${AUTH_EMULATOR_URL}/emulator/v1/projects`);
      authUp = res.ok;
    } catch {
      authUp = false;
    }
    try {
      const res = await fetch(`${FIRESTORE_EMULATOR_URL}/v1/projects`);
      firestoreUp = res.ok;
    } catch {
      firestoreUp = false;
    }
    if (!authUp || !firestoreUp) {
      throw new Error(
        `EMULATORS NOT REACHABLE (auth: ${authUp}, firestore: ${firestoreUp}). ` +
        `This suite refuses to run against production Firebase. Start both with ` +
        `"npx.cmd firebase emulators:start --only auth,firestore" and retry.`,
      );
    }

    // 2) Point the SDK at the emulators BEFORE app init; run under the DEMO
    //    project namespace so no real project can be addressed. The VITE_
    //    entries override .env for this process in the Vitest environment.
    process.env.FIREBASE_AUTH_EMULATOR_HOST = '127.0.0.1:9099';
    process.env.FIRESTORE_EMULATOR_HOST = '127.0.0.1:8080';
    process.env.VITE_FIREBASE_API_KEY = 'demo-api-key';
    process.env.VITE_FIREBASE_AUTH_DOMAIN = `${DEMO_PROJECT_ID}.firebaseapp.com`;
    process.env.VITE_FIREBASE_PROJECT_ID = DEMO_PROJECT_ID;
    process.env.VITE_FIREBASE_STORAGE_BUCKET = `${DEMO_PROJECT_ID}.firebasestorage.app`;
    process.env.VITE_FIREBASE_MESSAGING_SENDER_ID = '0';
    process.env.VITE_FIREBASE_APP_ID = 'demo-app-id';

    const { initializeApp } = await import('firebase/app');
    const authMod = await import('firebase/auth');
    const fsMod = await import('firebase/firestore');
    const services = await import('../auth');

    // The firebase.ts singleton reads import.meta.env (Vite supplies it);
    // in the Vitest environment import.meta.env mirrors the VITE_ env
    // entries, so its initializeApp lands on the demo project.
    const firebaseMod = await import('../firebase');
    auth = firebaseMod.auth;
    db = firebaseMod.db;
    if (auth.app.options.projectId !== DEMO_PROJECT_ID) {
      throw new Error(
        `Expected demo project id ${DEMO_PROJECT_ID} but got ` +
        `${auth.app.options.projectId} — refusing to continue.`,
      );
    }

    // Second independent client for cross-UID/unauthenticated checks.
    const app2 = initializeApp(
      {
        apiKey: 'demo-api-key',
        authDomain: `${DEMO_PROJECT_ID}.firebaseapp.com`,
        projectId: DEMO_PROJECT_ID,
        storageBucket: `${DEMO_PROJECT_ID}.firebasestorage.app`,
        messagingSenderId: '0',
        appId: 'demo-app-id',
      },
      'client-2',
    );
    authClient2 = authMod.getAuth(app2);
    authMod.connectAuthEmulator(authClient2, AUTH_EMULATOR_URL, { disableWarnings: true });
    dbClient2 = fsMod.getFirestore(app2);
    fsMod.connectFirestoreEmulator(dbClient2, '127.0.0.1', 8080);

    ensureSignedIn = services.ensureSignedIn;
    upgradeGuestAccount = services.upgradeGuestAccount;
    signInToAccount = services.signInToAccount;
    signOutPatient = services.signOutPatient;
    resumeGuestAccess = services.resumeGuestAccess;
    getAccountStatus = services.getAccountStatus;
    setDoc = fsMod.setDoc;
    getDoc = fsMod.getDoc;
    doc = fsMod.doc;
    deleteDoc = fsMod.deleteDoc;
    serverTimestamp = fsMod.serverTimestamp;
  }, 30_000);

  afterAll(async () => {
    // Best-effort cleanup of synthetic documents (emulator-only).
    for (const path of createdDocPaths) {
      const parts = path.split('/'); // users/{uid}/{coll}/{docId}
      const [a, b, c, d] = parts;
      if (a === undefined || b === undefined || c === undefined || d === undefined) continue;
      try {
        await deleteDoc(doc(db, a, b, c, d));
      } catch {
        // already gone
      }
    }
  });

  function diaryEntry(painBefore: number) {
    return {
      painBefore,
      painAfter: null,
      activities: {},
      stopConditionReported: false,
      serverTimestamp: serverTimestamp(),
    };
  }

  it('guest records remain accessible after upgrading (SAME uid), via login, and from a second client; strict isolation holds', async () => {
    // 1) Fresh guest + a record under its uid.
    const guest = await ensureSignedIn();
    const uid = guest.uid;
    await setDoc(doc(db, 'users', uid, 'painDiary', 'link-test'), diaryEntry(3));
    createdDocPaths.push(`users/${uid}/painDiary/link-test`);

    // 2) Upgrade — uid preserved.
    const email = `smoke-guest-${Date.now()}@example.com`;
    const upgraded = await upgradeGuestAccount(email, 'password-123');
    expect(upgraded.uid).toBe(uid);
    expect(getAccountStatus()).toMatchObject({ uid, isAnonymous: false, email });

    // 3) The record written as a GUEST remains readable by the upgraded uid.
    const snap = await getDoc(doc(db, 'users', uid, 'painDiary', 'link-test'));
    expect(snap.exists()).toBe(true);
    expect((snap.data() as { painBefore: number }).painBefore).toBe(3);

    // 4) Sign out and back in — access restored with the same uid.
    await signOutPatient();
    const signedIn = await signInToAccount(email, 'password-123');
    expect(signedIn.uid).toBe(uid);
    const snap2 = await getDoc(doc(db, 'users', uid, 'painDiary', 'link-test'));
    expect(snap2.exists()).toBe(true);

    // 5) A SEPARATE client (another "device") signs into the same permanent
    //    account and retrieves the same records.
    const authMod = await import('firebase/auth');
    const cred = await authMod.signInWithEmailAndPassword(authClient2, email, 'password-123');
    expect(cred.user.uid).toBe(uid);
    const snap3 = await getDoc(doc(dbClient2, 'users', uid, 'painDiary', 'link-test'));
    expect(snap3.exists()).toBe(true);
    expect((snap3.data() as { painBefore: number }).painBefore).toBe(3);

    // 6) STRICT isolation — another authenticated UID CANNOT read or write
    //    the patient's records (the real security rules enforce this; no
    //    permissive fallback is tolerated).
    const attackerCred = await authMod.createUserWithEmailAndPassword(
      authClient2,
      `attacker-${Date.now()}@example.com`,
      'attacker-pass',
    );
    const attackerUid = attackerCred.user.uid;
    const victimDoc = doc(dbClient2, 'users', uid, 'painDiary', 'link-test');
    await expect(getDoc(victimDoc)).rejects.toThrow();
    await expect(
      setDoc(doc(dbClient2, 'users', uid, 'painDiary', 'attacker-write'), diaryEntry(9)),
    ).rejects.toThrow();
    const attackerSelfDoc = doc(dbClient2, 'users', attackerUid, 'painDiary', 'self');
    await setDoc(attackerSelfDoc, diaryEntry(1)); // own subtree: allowed
    createdDocPaths.push(`users/${attackerUid}/painDiary/self`);
    await expect(getDoc(attackerSelfDoc)).resolves.toBeTruthy();

    // 7) UNAUTHENTICATED access is denied.
    await authMod.signOut(authClient2);
    await expect(getDoc(victimDoc)).rejects.toThrow();

    // Cleanup.
    await deleteDoc(doc(db, 'users', uid, 'painDiary', 'link-test'));
    await deleteDoc(doc(dbClient2, 'users', attackerUid, 'painDiary', 'self'));
  }, 120_000);

  it('signs out and resumeGuestAccess creates a fresh guest', async () => {
    await signOutPatient();
    // ensureSignedIn must refuse auto-guest after logout (session flag).
    await expect(ensureSignedIn()).rejects.toThrow(/signed out/i);

    const fresh = await resumeGuestAccess();
    expect(fresh.isAnonymous).toBe(true);
  }, 60_000);
});

describe.skipIf(OPT_IN)('account auth emulator suite — NOT ENABLED', () => {
  it('is skipped: manual opt-in required (AUTH_EMULATOR=1 + both emulators running)', () => {
    // Deliberately inert.
  });
});

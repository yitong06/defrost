// Member 3 (Yonghee) — Anonymous authentication.
// The patient opens the app and is silently signed in anonymously; the resulting
// uid is used as patientId on every Firestore record. No login UI required.
// Email/password linking can be added later without changing this contract.
import { signInAnonymously, User } from 'firebase/auth';
import { auth } from './firebase';

// Single-flight sign-in: concurrent callers share one promise instead of each
// firing their own signInAnonymously and racing on onAuthStateChanged.
let pendingSignIn: Promise<User> | null = null;

/** Resolves once the user is signed in (anonymous). Rejects on failure. */
export function ensureSignedIn(): Promise<User> {
  // Already signed in (session persists across reloads) — resolve directly.
  const current = auth.currentUser;
  if (current) {
    return Promise.resolve(current);
  }
  pendingSignIn ??= signInAnonymously(auth)
    .then((cred) => cred.user)
    .finally(() => {
      pendingSignIn = null; // allow a retry after a failure
    });
  return pendingSignIn;
}

/** Current patient uid, or null if not yet signed in. */
export function currentPatientId(): string | null {
  return auth.currentUser?.uid ?? null;
}

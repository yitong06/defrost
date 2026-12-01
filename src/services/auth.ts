// Member 3 (Yonghee) — Anonymous authentication.
// The patient opens the app and is silently signed in anonymously; the resulting
// uid is used as patientId on every Firestore record. No login UI required.
// Email/password linking can be added later without changing this contract.
import { signInAnonymously, onAuthStateChanged, User } from 'firebase/auth';
import { auth } from './firebase';

/** Resolves once the user is signed in (anonymous). Rejects on failure. */
export function ensureSignedIn(): Promise<User> {
  return new Promise((resolve, reject) => {
    // Check for an already-signed-in session first (persists across reloads).
    const current = auth.currentUser;
    if (current) {
      resolve(current);
      return;
    }
    const unsubscribe = onAuthStateChanged(auth, (user) => {
      if (user) {
        unsubscribe();
        resolve(user);
      }
    });
    signInAnonymously(auth)
      .then((cred) => {
        unsubscribe();
        resolve(cred.user);
      })
      .catch((err) => {
        unsubscribe();
        reject(err);
      });
  });
}

/** Current patient uid, or null if not yet signed in. */
export function currentPatientId(): string | null {
  return auth.currentUser?.uid ?? null;
}

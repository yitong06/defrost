# Account Authentication Integration (Member 3 → Member 2)

For **Abigail**. Permanent patient accounts (email/password) now exist
alongside anonymous guest access. Everything lives in `src/services/auth.ts`;
import nothing else for authentication.

## Available functions (TypeScript signatures)

```ts
// Existing contract — UNCHANGED for all current consumers.
ensureSignedIn(): Promise<User>
currentPatientId(): string | null

// New — permanent accounts.
type AuthMethod = 'anonymous' | 'password';

interface AccountStatus {
  uid: string;
  method: AuthMethod;
  email: string | null;
  isAnonymous: boolean;
}

interface SignInOptions {
  confirmDiscardGuest?: { guestUid: string }; // REQUIRED to leave a guest session
}

getAccountStatus(): AccountStatus | null
waitForAuthRestoration(): Promise<void>
subscribeToAuthState(onChange: (status: AccountStatus | null) => void): () => void
registerAccount(email: string, password: string): Promise<User>
upgradeGuestAccount(email: string, password: string): Promise<User>
signInToAccount(email: string, password: string, options?: SignInOptions): Promise<User>
signOutPatient(): Promise<void>
resumeGuestAccess(): Promise<User>
sendPasswordReset(email: string): Promise<void>

class AuthError extends Error {
  readonly code: AuthErrorCode; // machine-readable, for switch statements
}
```

Every promise rejects with an `AuthError` whose `message` is already
patient-friendly — you can display it directly. `code` is for routing.

## Authentication states

`useAccountStatus()` (v2) returns `{ loading, status }` — check `loading`
FIRST: while initial auth restoration is in flight the identity is UNKNOWN
and the header renders a neutral placeholder offering NO account operations
(offering sign-in/register during loading is what could silently replace a
live guest identity with a brand-new permanent account).

| State | `loading` | `getAccountStatus()` | How the patient got here |
|---|---|---|
| Loading | `true` | (unknown) | Page load before restoration |
| Guest (onboarding) | `false` | `{ uid, method: 'anonymous', isAnonymous: true, email: null }` | Opened the app; auto-created |
| Guest restored | same shape, SAME uid | Returning in the same browser |
| Upgraded | `{ uid, method: 'password', isAnonymous: false, email }` | Guest ran the upgrade flow — **uid unchanged, all records kept** |
| Signed-in permanent | same shape | Login, or returning browser session |
| Signed out | `null` | Explicit logout — see below |

## Recommended flows

### Guest onboarding (default — unchanged)

Do nothing. First data access triggers `ensureSignedIn()` exactly as today.
Recommended: surface a gentle "Keep my progress" prompt on the home screen
after the guest completes their first session — it opens the upgrade flow.

### Registration (patient is SIGNED OUT)

```ts
await registerAccount(email, password); // signs in immediately
```
If a guest session is active this rejects with `register-while-guest` —
offer the UPGRADE flow instead (below).

### Account upgrading (the primary "keep my progress" path)

```ts
// Guest is signed in (isAnonymous: true).
try {
  await upgradeGuestAccount(email, password);
  // Success: SAME uid — references, sessions, diary, sequences all intact.
  // subscribeToAuthState subscribers DO receive an updated status
  // (isAnonymous flips to false, email appears) — Firebase emits the
  // auth-state change on provider linking even though the uid is unchanged.
  // Re-render account UI from the subscription, not from stale state.
} catch (err) {
  // AuthError; the guest identity and ALL its data are untouched.
}
```

### Login while a guest session is active (the progress-loss warning)

**Sign-out of a guest account deserves the same warning**: after guest
logout the records are not reachable from a new guest identity either —
recommend offering the UPGRADE flow before the patient logs a guest out
(the service keeps the guest identity in Firebase Auth, but a fresh guest
sign-in gets a new uid).

`signInToAccount` REJECTS with `guest-switch-confirmation-required` while a
guest is signed in. Your warning dialog should explain that progress recorded
under the guest uid will NOT be available after switching, and offer
**"Upgrade instead"** as the preferred action. If the patient explicitly
confirms, re-call with the CURRENT guest uid:

```ts
const status = getAccountStatus();
if (status?.isAnonymous) {
  const confirmed = await showGuestProgressLossDialog(status.uid); // your UI
  if (!confirmed) return;
  await signInToAccount(email, password, { confirmDiscardGuest: { guestUid: status.uid } });
}
```
The confirmation must be captured from the CURRENT `getAccountStatus()` —
a stale uid from an earlier guest is rejected by the service.

### Sign-out behaviour (expected frontend behaviour after logout)

`signOutPatient()` clears the local session and records a **persistent
logout preference** (a single boolean in browser localStorage — never
credentials, passwords or tokens). After it:

- `getAccountStatus()` returns `null`; `currentPatientId()` returns `null`.
- **`ensureSignedIn()` will NOT auto-create a new guest** — and this holds
  **across page refreshes**: a patient who deliberately signed out stays
  signed out after reloading. Existing data flows (DataApi, Share with
  physio, sequence save) surface the `signed-out` error until the patient
  signs in or resumes guest access.
- The preference is cleared automatically by successful login,
  registration, or "Continue as guest" (`resumeGuestAccess()` — creates a
  FRESH anonymous identity; it does not recover the previous guest's
  records).
- Initial visitors (no logout ever recorded) still get automatic guest
  access on first open.
- If browser storage is unavailable (private mode, blocked), the behaviour
  degrades gracefully to session-only logout.
- Show a logged-out screen with exactly two actions: **Sign in** and
  **Continue as guest**.

## Concurrency & session-safety rules for the frontend

1. **Block account switching during activity**: do not allow login, logout,
   registration or upgrade while an exercise session is running, a reference
   recording is in progress, or patient-data writes are pending. The service
   rejects overlapping auth operations with `operation-in-progress`, but the
   UI should prevent the situation (disable account controls on the camera
   and recording screens).
2. **On identity change, clear patient-specific UI state**: subscribe with
   `subscribeToAuthState` and, on a uid change, reset all cached records,
   dashboard state, diary lists and the loaded movement reference, then
   re-fetch for the new uid — otherwise the UI can display (or save!)
   another identity's information.
3. `waitForAuthRestoration()` before first paint of auth-dependent UI avoids
   a guest/permanent flash on reload.

### React hook example

```tsx
function useAccountStatus(): AccountStatus | null {
  const [status, setStatus] = useState<AccountStatus | null>(() => getAccountStatus());
  useEffect(() => subscribeToAuthState(setStatus), []);
  return status;
}
```

## Error codes → UI routing

| `AuthError.code` | Suggested UI |
|---|---|
| `email-already-in-use` | "This email is registered — sign in instead?" → login flow |
| `wrong-password` / `user-not-found` | show message (already friendly) |
| `weak-password` | show message |
| `invalid-email` | inline field error |
| `too-many-requests` | show message + retry later |
| `network-request-failed` | show message + retry |
| `operation-in-progress` | disable submit until settle (should be rare) |
| `guest-switch-confirmation-required` | progress-loss dialog (flow above) |
| `guest-session-required` | route to guest onboarding first |
| `register-while-guest` | route to upgrade flow |
| `signed-out` | logged-out screen (sign in / continue as guest) |
| `unknown` | generic retry message |

## Privacy notes (honest, for your copy)

- Anonymous records **may remain in Firebase** after a patient loses access
  to their browser identity (cleared storage, signed out and switched
  accounts, abandoned device). **They are not harmless**: they are
  potentially sensitive rehabilitation data the patient can no longer reach.
  This phase implements **no automatic deletion and no account migration** —
  that is a deliberate future decision for the team.
- Passwords are handled exclusively by Firebase Authentication: never
  logged, never written to Firestore, never kept in custom browser storage.

## Verification

The emulator suite (`auth.emulator.test.ts`) and unit suite (`auth.test.ts`)
cover the service. The frontend wiring (dialogs, account controls during
sessions, identity-change state clearing) is integrated; systematic
on-device verification of every dialog path remains part of the pending
integrated usability testing.

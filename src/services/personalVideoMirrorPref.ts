/**
 * Personal reference video mirroring preference (device-local).
 *
 * A purely DISPLAY preference: when the patient's uploaded reference video
 * shows the movement on the opposite side to what they find natural to
 * follow, they may mirror its playback horizontally. The choice never
 * touches the uploaded file, the saved landmark data, the movement
 * tracking, the shoulder measurements or the ghost alignment — those key
 * off the recorded landmark identity, which a display flip does not alter.
 *
 * Persisted next to the other device-local choices (localStorage), NOT to
 * Firestore: it is a viewing preference of this device, like playback
 * volume, not clinical data.
 */

const MIRROR_PREF_STORAGE_KEY = 'defrost-personal-video-mirrored';

export function readPersonalVideoMirrorPref(): boolean {
  try {
    return localStorage.getItem(MIRROR_PREF_STORAGE_KEY) === 'true';
  } catch {
    return false; // storage unavailable: unmirrored default, session-only
  }
}

export function writePersonalVideoMirrorPref(mirrored: boolean): void {
  try {
    if (mirrored) localStorage.setItem(MIRROR_PREF_STORAGE_KEY, 'true');
    else localStorage.removeItem(MIRROR_PREF_STORAGE_KEY);
  } catch {
    // Storage unavailable (private mode): preference stays session-only.
  }
}

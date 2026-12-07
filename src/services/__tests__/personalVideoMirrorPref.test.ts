// Regression tests for the personal reference video mirror preference.
//
// The preference is a DISPLAY-only, device-local viewing choice: it flips
// the personal video's playback orientation (CSS scaleX(-1)) in the
// reference review preview and the exercise session. It never touches the
// uploaded file, the saved landmark data, the movement tracking, the
// shoulder measurements or the ghost alignment — and it is never sent to
// Firestore.
import { describe, expect, it, vi } from 'vitest';
import {
  readPersonalVideoMirrorPref,
  writePersonalVideoMirrorPref,
} from '../personalVideoMirrorPref';

// Node test environment has no localStorage: minimal stub, the same way
// services/__tests__/standardExercises.test.ts does.
const localStorageStore = new Map<string, string>();
vi.stubGlobal('localStorage', {
  getItem: (key: string) => localStorageStore.get(key) ?? null,
  setItem: (key: string, value: string) => void localStorageStore.set(key, value),
  removeItem: (key: string) => void localStorageStore.delete(key),
});

describe('personal video mirror preference (device-local, display-only)', () => {
  it('defaults to unmirrored when nothing is stored', () => {
    expect(readPersonalVideoMirrorPref()).toBe(false);
  });

  it('round-trips the mirrored preference', () => {
    writePersonalVideoMirrorPref(true);
    expect(readPersonalVideoMirrorPref()).toBe(true);
  });

  it('returns to unmirrored when the preference is cleared', () => {
    writePersonalVideoMirrorPref(true);
    writePersonalVideoMirrorPref(false);
    expect(readPersonalVideoMirrorPref()).toBe(false);
  });

  it('stores the preference under the documented key only (never Firestore)', () => {
    writePersonalVideoMirrorPref(true);
    expect([...localStorageStore.keys()]).toEqual(['defrost-personal-video-mirrored']);
  });

  it('treats corrupted values as unmirrored instead of crashing', () => {
    localStorageStore.set('defrost-personal-video-mirrored', 'yes');
    expect(readPersonalVideoMirrorPref()).toBe(false);
  });
});

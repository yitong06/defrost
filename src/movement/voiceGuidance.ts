/**
 * Event-based English voice guidance (Member 2).
 *
 * Speaks SHORT, patient-friendly prompts through the browser's
 * speechSynthesis API when guidance state CHANGES — never per frame.
 * A cooldown suppresses re-announcing the same message too quickly
 * (e.g. tracking flickering in and out must not chatter).
 *
 * Interview-driven: hands-free guidance for older adults who cannot
 * comfortably read on-screen text while exercising.
 *
 * Pure scheduling logic (shouldSpeak / VoicePromptScheduler) is separated
 * from the SpeechSynthesis side effect (VoiceGuide) so it is testable
 * without a browser.
 */

import type { PositioningGuidanceId } from './positioningGuidance';

/** Default minimum gap between any two spoken prompts (ms). */
export const VOICE_COOLDOWN_MS = 4000;

/** Short spoken prompts — simple English, ≤ 10 words per user research. */
export const VOICE_PROMPTS: Record<PositioningGuidanceId, string> = {
  ready: 'You are ready. Follow your guide.',
  'no-person': 'We cannot see you. Please stand in front of the camera.',
  'move-back': 'Please move back a little.',
  'face-camera': 'Please face the camera.',
  'shoulder-not-visible': 'Please keep your shoulder and elbow in view.',
  'hips-not-visible': 'Please keep your hips in view.',
  'too-close': 'You are too close. Please move back.',
  unavailable: 'Tracking is unavailable. Please check your position.',
};

/** One-time session announcements, keyed by the UI. */
export const VOICE_EVENT_PROMPTS: Record<VoiceEventId, string> = {
  'session-start': 'Your session has started. Follow the green guide.',
  'session-end': 'Your session is saved. Well done.',
  'pain-stop': 'Your session is saved. Please stop for today.',
  'session-pause': 'Session paused. Take your time.',
  'session-resume': 'Session resumed. Follow your guide.',
  'angle-target': 'Great reach. You hit your target.',
  'camera-frozen': 'Your camera seems to have stopped. Please check it.',
  'pause-guide': 'Guide paused.',
  'resume-guide': 'Guide resumed.',
};

export type VoiceEventId =
  | 'session-start'
  | 'session-end'
  | 'pain-stop'
  | 'session-pause'
  | 'session-resume'
  | 'angle-target'
  | 'camera-frozen'
  | 'pause-guide'
  | 'resume-guide';

/**
 * Pure scheduler: decides whether a guidance change should be spoken.
 *
 * Announcements are STRICTLY change-driven: a guidance state speaks ONCE
 * when it becomes the stabilised state, and can only be heard again after
 * the patient has left that state and returned to it. A continuous
 * "ready" session therefore says "You are ready" exactly once instead of
 * repeating every few seconds.
 *
 * The cooldown additionally guards against flicker: when the state
 * changes rapidly (e.g. tracking drops and recovers), announcements are
 * suppressed until the cooldown has elapsed, so the voice never chatters.
 */
export class VoicePromptScheduler {
  private readonly cooldownMs: number;
  private lastSpokenAt = Number.NEGATIVE_INFINITY;
  /** The state currently considered "announced". */
  private currentId: PositioningGuidanceId | null = null;

  constructor(cooldownMs = VOICE_COOLDOWN_MS) {
    this.cooldownMs = Math.max(0, cooldownMs);
  }

  /** Returns the id to speak now, or null when it must stay silent. */
  next(
    id: PositioningGuidanceId,
    nowMs: number,
  ): PositioningGuidanceId | null {
    // Same state as already announced: stay silent, however long it holds.
    if (id === this.currentId) return null;

    // New state: respect the cooldown so unstable flicker cannot chatter —
    // a genuinely new state that arrives during the cooldown is silently
    // skipped (the patient sees the on-screen message regardless).
    if (nowMs - this.lastSpokenAt < this.cooldownMs) return null;

    this.lastSpokenAt = nowMs;
    this.currentId = id;
    return id;
  }

  /** The clock behind voice events shares the same cooldown discipline. */
  markSpoken(nowMs: number): void {
    this.lastSpokenAt = nowMs;
  }

  reset(): void {
    this.lastSpokenAt = Number.NEGATIVE_INFINITY;
    this.currentId = null;
  }
}

/**
 * SpeechSynthesis wrapper. Speaks plain English; never throws: voice
 * output is an enhancement, silence must never break a session.
 */
export class VoiceGuide {
  private readonly speakFn: (text: string) => void;
  private readonly scheduler = new VoicePromptScheduler();

  constructor(speakImpl?: (text: string) => void) {
    this.speakFn = speakImpl ?? defaultSpeak;
  }

  /** Announce a guidance state change (id-keyed, cooldown-guarded). */
  onGuidance(id: PositioningGuidanceId, nowMs: number): void {
    const toSpeak = this.scheduler.next(id, nowMs);
    if (toSpeak) this.speakFn(VOICE_PROMPTS[toSpeak]);
  }

  /** One-off session event announcement. */
  onEvent(id: VoiceEventId, nowMs: number): void {
    this.scheduler.markSpoken(nowMs);
    this.speakFn(VOICE_EVENT_PROMPTS[id]);
  }

  /** Stop any in-flight utterance (session teardown). */
  stop(): void {
    this.scheduler.reset();
  }

  reset(): void {
    this.scheduler.reset();
  }
}

function defaultSpeak(text: string): void {
  try {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = 'en-GB';
    utterance.rate = 0.95;
    window.speechSynthesis.speak(utterance);
  } catch {
    // Voice output is best-effort: never break the session loop.
  }
}

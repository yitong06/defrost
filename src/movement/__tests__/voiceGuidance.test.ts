import { describe, expect, it } from 'vitest';
import {
  VoicePromptScheduler,
  VOICE_PROMPTS,
  VOICE_EVENT_PROMPTS,
} from '../voiceGuidance';

describe('VoicePromptScheduler', () => {
  it('speaks a new guidance id immediately when no cooldown is active', () => {
    const scheduler = new VoicePromptScheduler(4000);
    expect(scheduler.next('move-back', 1000)).toBe('move-back');
  });

  it('never repeats the SAME state, however long it holds', () => {
    const scheduler = new VoicePromptScheduler(4000);
    scheduler.next('ready', 1000);
    // Continuous "ready" tracking must not re-announce after the cooldown.
    expect(scheduler.next('ready', 2000)).toBeNull();
    expect(scheduler.next('ready', 6000)).toBeNull();
    expect(scheduler.next('ready', 60000)).toBeNull();
  });

  it('re-announces only after leaving the state and returning', () => {
    const scheduler = new VoicePromptScheduler(4000);
    scheduler.next('ready', 1000); // announced
    expect(scheduler.next('move-back', 6000)).toBe('move-back'); // left
    expect(scheduler.next('ready', 15000)).toBe('ready'); // returned, spoke again
  });

  it('suppresses a new id while the cooldown is running (anti-chatter)', () => {
    const scheduler = new VoicePromptScheduler(4000);
    scheduler.next('move-back', 1000);
    expect(scheduler.next('face-camera', 2000)).toBeNull();
    // Still silent inside the cooldown even after another change…
    expect(scheduler.next('ready', 3000)).toBeNull();
    // …but the NEXT state after the cooldown speaks.
    expect(scheduler.next('face-camera', 6000)).toBe('face-camera');
  });

  it('reset clears the announced state', () => {
    const scheduler = new VoicePromptScheduler(4000);
    scheduler.next('ready', 1000);
    scheduler.reset();
    expect(scheduler.next('ready', 1500)).toBe('ready');
  });

  it('every guidance id and event id has a prompt', () => {
    for (const prompt of Object.values(VOICE_PROMPTS)) {
      expect(prompt.length).toBeGreaterThan(0);
    }
    for (const prompt of Object.values(VOICE_EVENT_PROMPTS)) {
      expect(prompt.length).toBeGreaterThan(0);
    }
  });
});

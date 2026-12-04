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

  it('suppresses the same id repeated within the cooldown', () => {
    const scheduler = new VoicePromptScheduler(4000);
    scheduler.next('move-back', 1000);
    expect(scheduler.next('move-back', 2000)).toBeNull();
    expect(scheduler.next('move-back', 4000)).toBeNull();
  });

  it('suppresses a DIFFERENT id while the cooldown is running (anti-chatter)', () => {
    const scheduler = new VoicePromptScheduler(4000);
    scheduler.next('move-back', 1000);
    expect(scheduler.next('face-camera', 2000)).toBeNull();
  });

  it('speaks again once the cooldown has elapsed', () => {
    const scheduler = new VoicePromptScheduler(4000);
    scheduler.next('move-back', 1000);
    expect(scheduler.next('move-back', 1000 + 4000)).toBe('move-back');
    expect(scheduler.next('face-camera', 1000 + 4000 + 1)).toBeNull();
    expect(scheduler.next('face-camera', 1000 + 8000 + 1)).toBe('face-camera');
  });

  it('reset clears the spoken history', () => {
    const scheduler = new VoicePromptScheduler(4000);
    scheduler.next('move-back', 1000);
    scheduler.reset();
    expect(scheduler.next('move-back', 1500)).toBe('move-back');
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

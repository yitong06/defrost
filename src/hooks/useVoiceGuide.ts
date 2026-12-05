import { useEffect, useRef } from 'react';
import { VoiceGuide } from '../movement/voiceGuidance';
import type { VoiceEventId } from '../movement/voiceGuidance';
import type { PositioningGuidanceId } from '../movement/positioningGuidance';

/**
 * Owns one VoiceGuide per mount and keeps the enabled flag in a ref so
 * per-frame callbacks (created once per session) always see the CURRENT
 * toggle state. The camera screen mounts this for the session duration.
 */
export function useVoiceGuide(enabled: boolean): {
  speakGuidance: (id: PositioningGuidanceId) => void;
  speakEvent: (id: VoiceEventId) => void;
  stop: () => void;
} {
  const guideRef = useRef<VoiceGuide | null>(null);
  if (guideRef.current === null) guideRef.current = new VoiceGuide();
  const guide = guideRef.current;
  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;

  useEffect(() => {
    if (!enabled) guide.stop();
    return () => guide.stop();
  }, [enabled, guide]);

  return {
    speakGuidance: (id: PositioningGuidanceId) => {
      if (enabledRef.current) guide.onGuidance(id, performance.now());
    },
    speakEvent: (id: VoiceEventId) => {
      if (enabledRef.current) guide.onEvent(id, performance.now());
    },
    stop: () => guide.stop(),
  };
}

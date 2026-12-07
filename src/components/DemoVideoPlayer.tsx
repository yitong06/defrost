import { useRef, useState } from 'react';
import { Play, RotateCcw, Volume2, VolumeX } from 'lucide-react';

/**
 * Standard exercise demonstration video (interview-driven addition).
 * Small, top-left corner player inside the camera screen: it REMINDS the
 * patient how to perform the exercise — it complements (never replaces)
 * the personalised ghost guide.
 *
 * `mirrored` flips the clip horizontally when the patient works the
 * shoulder OPPOSITE to the one demonstrated in the recording, so the
 * moving arm appears on the patient's working side. The underlying clip
 * and its landmarks are never modified — display-only CSS mirroring.
 *
 * If the clip is missing (onError), the player hides itself: a broken
 * video element must never distract from the live session.
 */
export function DemoVideoPlayer({ src, mirrored = false }: { src: string; mirrored?: boolean }) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [muted, setMuted] = useState(true);
  const [playing, setPlaying] = useState(false);
  const [failed, setFailed] = useState(false);

  if (failed) return null;

  function togglePlay() {
    const video = videoRef.current;
    if (!video) return;
    if (video.paused) {
      void video.play();
      setPlaying(true);
    } else {
      video.pause();
      setPlaying(false);
    }
  }

  function restart() {
    const video = videoRef.current;
    if (!video) return;
    video.currentTime = 0;
    void video.play();
    setPlaying(true);
  }

  function toggleMute() {
    const video = videoRef.current;
    if (!video) return;
    video.muted = !video.muted;
    setMuted(video.muted);
  }

  return (
    <div className="w-[240px] overflow-hidden rounded-xl bg-slate-800 shadow-md ring-1 ring-white/20">
      <video
        ref={videoRef}
        src={src}
        playsInline
        loop
        muted={muted}
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onError={() => setFailed(true)}
        className="aspect-video w-full object-contain"
        style={mirrored ? { transform: 'scaleX(-1)' } : undefined}
      />
      <div className="flex items-center justify-between gap-2 bg-slate-900/80 px-3 py-2">
        <p className="text-sm font-medium text-slate-200">How to do it</p>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={togglePlay}
            aria-label={playing ? 'Pause demonstration' : 'Play demonstration'}
            className="rounded-lg p-2 text-slate-200 hover:bg-white/10 focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
          >
            {playing ? (
              <svg viewBox="0 0 24 24" className="h-4 w-4" fill="currentColor" aria-hidden>
                <rect x="6" y="5" width="4" height="14" rx="1" />
                <rect x="14" y="5" width="4" height="14" rx="1" />
              </svg>
            ) : (
              <Play className="h-4 w-4" aria-hidden />
            )}
          </button>
          <button
            type="button"
            onClick={restart}
            aria-label="Restart demonstration"
            className="rounded-lg p-2 text-slate-200 hover:bg-white/10 focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
          >
            <RotateCcw className="h-4 w-4" aria-hidden />
          </button>
          <button
            type="button"
            onClick={toggleMute}
            aria-label={muted ? 'Unmute demonstration' : 'Mute demonstration'}
            className="rounded-lg p-2 text-slate-200 hover:bg-white/10 focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
          >
            {muted ? <VolumeX className="h-4 w-4" aria-hidden /> : <Volume2 className="h-4 w-4" aria-hidden />}
          </button>
        </div>
      </div>
    </div>
  );
}

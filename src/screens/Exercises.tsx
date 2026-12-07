import { useEffect, useState } from 'react';
import { Play, Video, UserRound } from 'lucide-react';
import { Button } from '../components/Button';
import { Card } from '../components/Card';
import {
  loadStandardExerciseRegistry,
  loadStandardExercise,
  type StandardExercise,
  type StandardExerciseMeta,
  type ActiveExercise,
} from '../services/standardExercises';
import { shouldMirrorDemoVideo } from './CameraScreen';

/**
 * Standard exercise library (the "pick an exercise to begin" page).
 * One card per registry entry; picking one loads its precomputed ghost
 * sequence locally and makes it the ACTIVE exercise. Works signed-out —
 * sign-in only happens when a session is saved, as everywhere else.
 *
 * Each card carries a left/right practice-side toggle: the patient may
 * practise the movement on either shoulder regardless of the side shown
 * in the demonstration clip. Choosing the opposite side previews (and
 * plays) the demo mirrored and flips the ghost in the session.
 */
interface ExercisesProps {
  /** The patient's current exercise source (standard pick / own video). */
  activeExercise: ActiveExercise | null;
  /** The fully loaded standard exercise (sequence ready), if any. */
  standardExercise: StandardExercise | null;
  onChooseStandard: (exercise: StandardExercise, shoulderSide: 'left' | 'right') => void;
  onUsePersonal: () => void;
  onStartSession: () => void;
}

export function Exercises({
  activeExercise,
  standardExercise,
  onChooseStandard,
  onUsePersonal,
  onStartSession,
}: ExercisesProps) {
  const [entries, setEntries] = useState<StandardExerciseMeta[] | null>(null);
  const [loadingId, setLoadingId] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  // Per-card practice-side choice, tracked by exerciseId. Defaults to the
  // side demonstrated in the clip (registry meta).
  type SideChoice = Record<string, "left" | "right">;
  const [sides, setSides] = useState<SideChoice>({});

  useEffect(() => {
    let cancelled = false;
    void loadStandardExerciseRegistry().then((result) => {
      if (!cancelled) setEntries(result);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const activeStandard = activeExercise?.kind === 'standard' ? activeExercise : null;
  const activePersonal = activeExercise?.kind === 'personal' ? activeExercise : null;

  async function handleChoose(meta: StandardExerciseMeta) {
    setLoadingId(meta.exerciseId);
    setLoadError(null);
    const exercise = await loadStandardExercise(meta);
    setLoadingId(null);
    if (!exercise) {
      setLoadError(
        'This exercise clip is not available yet. Please check back soon, or use your own video from My reference.',
      );
      return;
    }
    onChooseStandard(exercise, sides[meta.exerciseId] ?? meta.shoulderSide);
  }

  return (
    <div>
      <h1 className="text-3xl font-bold text-slate-800 sm:text-4xl">Exercises</h1>
      <p className="mt-3 text-xl text-slate-600">
        Pick a guided exercise — or use the movement your physiotherapist recorded for
        you.
      </p>

      {/* Active exercise summary. */}
      <Card className="mt-6">
        {activePersonal ? (
          <div className="flex flex-col items-start gap-4 sm:flex-row sm:items-center">
            <UserRound className="h-8 w-8 shrink-0 text-sky-700" aria-hidden />
            <div className="min-w-0 flex-1">
              <p className="text-lg font-medium text-slate-800">
                Current: your own exercise video
              </p>
              <p className="text-base text-slate-500">
                Your personalised ghost guide is active.
              </p>
            </div>
            <div className="flex w-full flex-col gap-3 sm:w-auto sm:flex-row">
              <Button onClick={onStartSession} className="bg-sky-700 text-white hover:bg-sky-800">
                Start session
              </Button>
              <Button
                onClick={onUsePersonal}
                className="bg-white text-slate-800 ring-1 ring-slate-300 hover:bg-slate-100"
              >
                Manage in My reference
              </Button>
            </div>
          </div>
        ) : activeStandard ? (
          <div className="flex flex-col items-start gap-4 sm:flex-row sm:items-center">
            <Play className="h-8 w-8 shrink-0 text-sky-700" aria-hidden />
            <div className="min-w-0 flex-1">
              <p className="text-lg font-medium text-slate-800">
                Current: {activeStandard.name} (standard exercise)
              </p>
              <p className="text-base text-slate-500">
                {standardExercise
                  ? 'The guided ghost for this exercise is ready.'
                  : 'Loading the guided movement…'}
              </p>
            </div>
            <div className="flex w-full flex-col gap-3 sm:w-auto sm:flex-row">
              {standardExercise && (
                <Button onClick={onStartSession} className="bg-sky-700 text-white hover:bg-sky-800">
                  Start session
                </Button>
              )}
              <Button
                onClick={onUsePersonal}
                className="bg-white text-slate-800 ring-1 ring-slate-300 hover:bg-slate-100"
              >
                Use my own video instead
              </Button>
            </div>
          </div>
        ) : (
          <p className="text-lg text-slate-700">
            No exercise chosen yet — pick one below to begin.
          </p>
        )}
      </Card>

      {loadError && (
        <Card className="mt-4 border-l-4 border-amber-400">
          <p className="text-lg text-slate-700">{loadError}</p>
        </Card>
      )}

      <h2 className="mt-10 text-2xl font-semibold text-slate-800">Standard exercises</h2>
      {entries === null ? (
        <p className="mt-4 text-lg text-slate-500">Loading…</p>
      ) : entries.length === 0 ? (
        <Card className="mt-4">
          <p className="text-xl text-slate-600">No standard exercises yet</p>
          <p className="mt-2 text-lg text-slate-500">
            Use your own video from My reference for now.
          </p>
          <Button
            onClick={onUsePersonal}
            className="mt-4 bg-sky-700 text-white hover:bg-sky-800"
          >
            Go to My reference
          </Button>
        </Card>
      ) : (
        <div className="mt-4 grid grid-cols-1 gap-6 sm:grid-cols-2 xl:grid-cols-3">
          {entries.map((meta) => {
            const isSelected = activeStandard?.exerciseId === meta.exerciseId;
            const side = sides[meta.exerciseId] ?? meta.shoulderSide;
            const previewMirrored = shouldMirrorDemoVideo(side);
            return (
              <div
                key={meta.exerciseId}
                className={`flex flex-col overflow-hidden rounded-2xl bg-white text-left shadow-sm ring-1 transition-shadow hover:shadow-md ${
                  isSelected ? 'ring-2 ring-sky-600' : 'ring-slate-200'
                }`}
              >
                {/* Thumbnail: the clip itself, muted + preload-metadata so
                    first paint shows a frame without playing audio. Mirrored
                    when the practice side is opposite the clip's side, so the
                    preview matches the orientation the session will use. */}
                <video
                  src={meta.videoPath}
                  muted
                  playsInline
                  preload="metadata"
                  className="aspect-video w-full bg-slate-900 object-contain"
                  style={previewMirrored ? { transform: 'scaleX(-1)' } : undefined}
                />
                <div className="flex flex-1 flex-col p-6">
                  <span className="w-fit rounded-full bg-slate-100 px-3 py-1 text-sm font-medium text-slate-600">
                    Standard exercise
                  </span>
                  <h3 className="mt-3 text-2xl font-semibold text-slate-800">{meta.name}</h3>
                  <p className="mt-2 flex-1 text-lg text-slate-600">{meta.description}</p>
                  {/* Practice-side toggle: independent of the demonstrated
                      side. The clip (and session ghost) mirror for the
                      opposite shoulder. */}
                  <div className="mt-4 flex items-center gap-3" role="group" aria-label={`Practice shoulder for ${meta.name}`}>
                    <span className="text-base text-slate-600">Practice on:</span>
                    <div className="flex rounded-xl ring-1 ring-slate-300">
                      {(['left', 'right'] as const).map((option) => (
                        <button
                          key={option}
                          type="button"
                          onClick={() => setSides((prev) => ({ ...prev, [meta.exerciseId]: option }))}
                          aria-pressed={side === option}
                          className={`min-h-[44px] px-4 text-base font-semibold capitalize focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 ${
                            side === option
                              ? 'bg-sky-700 text-white'
                              : 'bg-white text-slate-700 hover:bg-slate-100'
                          } ${option === 'left' ? 'rounded-l-xl' : 'rounded-r-xl'}`}
                        >
                          {option} shoulder
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="mt-4 flex flex-wrap gap-3">
                    <Button
                      onClick={() => void handleChoose(meta)}
                      disabled={loadingId === meta.exerciseId}
                      className={`flex-1 ${
                        isSelected
                          ? 'bg-emerald-600 text-white'
                          : 'bg-sky-700 text-white hover:bg-sky-800'
                      } disabled:cursor-not-allowed disabled:opacity-40`}
                    >
                      <span className="inline-flex items-center gap-2">
                        <Video className="h-5 w-5" aria-hidden />
                        {loadingId === meta.exerciseId
                          ? 'Loading…'
                          : isSelected
                            ? 'Selected'
                            : 'Use this exercise'}
                      </span>
                    </Button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      <Card className="mt-10">
        <p className="text-lg text-slate-700">
          Have a video from your physiotherapist? A personal reference gives you a ghost
          guide of your own approved movement.
        </p>
        <Button
          onClick={onUsePersonal}
          className="mt-3 bg-white text-slate-800 ring-1 ring-slate-300 hover:bg-slate-100"
        >
          Upload my own video
        </Button>
      </Card>
    </div>
  );
}

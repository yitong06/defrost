import { useState } from 'react';
import { Button } from '../components/Button';
import { Card } from '../components/Card';
import { useDataApi } from '../DataApiContext';

/**
 * Post-session check-in: pain-after + daily-activity difficulty, plus the
 * terminal pain-stop path. Saved together with the session summary so the
 * diary and passport reflect the whole session.
 */
interface PostSessionCheckInProps {
  /** Session summary just persisted (for the recap line); null when the
   * session was empty (nothing tracked) or saving failed. */
  lastSummary: {
    maxMeasuredAngleDeg: number | null;
    durationSec: number;
    prescribedTargetDeg: number;
  } | null;
  /** Outcome of the session-summary save (backend-reliability contract):
   * saved / pending (auto-retrying) / failed. Drives the banner. */
  saveOutcome: 'saved' | 'pending' | 'failed' | null;
  onDone: () => void;
  onStopCondition: () => void;
}

const ACTIVITIES: { key: string; label: string }[] = [
  { key: 'reachingOverhead', label: 'Reaching overhead' },
  { key: 'dressing', label: 'Getting dressed' },
  { key: 'combingHair', label: 'Combing your hair' },
  { key: 'washingBack', label: 'Washing your back' },
];

export function PostSessionCheckIn({ lastSummary, saveOutcome, onDone, onStopCondition }: PostSessionCheckInProps) {
  const dataApi = useDataApi();
  const [painAfter, setPainAfter] = useState(3);
  const [difficulty, setDifficulty] = useState<boolean | null>(null);
  const [activities, setActivities] = useState<Record<string, boolean>>({});
  const [stopCondition, setStopCondition] = useState<boolean | null>(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  // Diary entry outcome: pending (auto-retrying) must be shown honestly.
  const [diaryOutcome, setDiaryOutcome] = useState<'saved' | 'pending' | 'failed' | null>(
    null,
  );

  const canSubmit = difficulty !== null && stopCondition !== null && !saving;

  function handleSubmit() {
    if (!canSubmit) return;
    setSaving(true);
    // SaveOutcome contract: 'pending' means the queue is retrying with
    // backoff (the entry WILL land unless it terminally fails); only a
    // permanent failure is reported as such. Never claim success that
    // didn't happen (backend-reliability doc §1).
    void dataApi
      .savePainEntry({
        timestamp: Date.now(),
        painBefore: null,
        painAfter,
        stopConditionReported: stopCondition,
        // Daily-life activity responses are persisted with the entry
        // (previously collected in the UI but discarded by the adapter).
        activities,
      })
      .then((outcome) => {
        setDiaryOutcome(outcome.status);
      })
      .catch(() => {
        // Defensive: the outcome contract means rejections are rare, but
        // never fabricate success either.
        setDiaryOutcome('failed');
      })
      .finally(() => {
        setSaved(true);
        setSaving(false);
        if (stopCondition) {
          onStopCondition();
        }
      });
  }

  if (saved && !stopCondition) {
    return (
      <div>
        <h1 className="text-4xl font-bold text-slate-800">Session saved</h1>
        <Card className="mt-8">
          <p className="text-xl leading-relaxed text-slate-700">
            Well done. Your session and check-in are recorded. You can review them any
            time in My progress.
          </p>
          {diaryOutcome === 'pending' && (
            <p className="mt-3 text-base text-sky-700">
              Your check-in is still being sent — the connection is slow, so we are
              retrying automatically.
            </p>
          )}
          {diaryOutcome === 'failed' && (
            <p className="mt-3 text-base text-amber-700">
              Your check-in could not be saved. Please check your connection and try
              again from the pain diary.
            </p>
          )}
        </Card>
        <Button onClick={onDone} className="mt-8 bg-sky-700 text-white hover:bg-sky-800">
          Back to Home
        </Button>
      </div>
    );
  }

  return (
    <div>
      <h1 className="text-4xl font-bold text-slate-800">Session summary</h1>
      {saveOutcome && saveOutcome !== 'saved' && (
        <Card
          className={`mt-6 border-l-4 ${
            saveOutcome === 'pending' ? 'border-sky-400' : 'border-amber-400'
          }`}
        >
          {saveOutcome === 'pending' ? (
            <p className="text-lg text-sky-700">
              Saving your session — the connection is slow, so we are retrying
              automatically. You can continue below.
            </p>
          ) : (
            <p className="text-lg text-amber-700">
              Your session record could not be saved. Please check your connection — the
              check-in below still works, and completing it may help identify the problem.
            </p>
          )}
        </Card>
      )}
      {lastSummary ? (
        <Card className="mt-6">
          <p className="text-lg text-slate-700">
            Today you exercised for {Math.max(1, Math.round(lastSummary.durationSec / 60))}{' '}
            minute{lastSummary.durationSec >= 60 ? 's' : ''} with a best reach of{' '}
            <span className="font-semibold text-sky-700">
              {lastSummary.maxMeasuredAngleDeg === null
                ? '—'
                : `${Math.round(lastSummary.maxMeasuredAngleDeg)}°`}
            </span>
            {lastSummary.prescribedTargetDeg > 0 ? (
              <> against a target of {Math.round(lastSummary.prescribedTargetDeg)}°</>
            ) : null}
            .
          </p>
        </Card>
      ) : (
        <Card className="mt-6">
          <p className="text-lg text-slate-700">
            Your session ended early, so no movement was recorded — that is completely
            fine.
          </p>
        </Card>
      )}
      <Card className="mt-6">
        <p className="text-xl font-medium text-slate-800">
          How much pain are you feeling right now, after exercising?
        </p>
        <div className="mt-4 text-center">
          <span className="text-6xl font-bold text-sky-700">{painAfter}</span>
          <span className="ml-2 text-2xl text-slate-500">/ 10</span>
        </div>
        <input
          type="range"
          min={0}
          max={10}
          step={1}
          value={painAfter}
          onChange={(e) => setPainAfter(Number(e.target.value))}
          aria-label="Pain score from 0 to 10 after exercising"
          className="mt-6 w-full accent-sky-700"
        />
        <div className="mt-2 flex justify-between text-base text-slate-500">
          <span>0 — no pain</span>
          <span>10 — worst pain</span>
        </div>
      </Card>
      <Card className="mt-6">
        <p className="text-xl font-medium text-slate-800">
          Did any daily activity feel harder than usual today?
        </p>
        <div className="mt-4 flex gap-4">
          <Button
            onClick={() => setDifficulty(true)}
            aria-pressed={difficulty === true}
            className={`flex-1 ${
              difficulty === true
                ? 'bg-amber-600 text-white'
                : 'bg-white text-slate-800 ring-1 ring-slate-300 hover:bg-slate-100'
            }`}
          >
            Yes, harder
          </Button>
          <Button
            onClick={() => setDifficulty(false)}
            aria-pressed={difficulty === false}
            className={`flex-1 ${
              difficulty === false
                ? 'bg-emerald-600 text-white'
                : 'bg-white text-slate-800 ring-1 ring-slate-300 hover:bg-slate-100'
            }`}
          >
            No, same as usual
          </Button>
        </div>
        {difficulty === true && (
          <div className="mt-5">
            <p className="text-base text-slate-600">Which ones? Tick all that apply.</p>
            <div className="mt-3 flex flex-col gap-2">
              {ACTIVITIES.map(({ key, label }) => (
                <label key={key} className="flex min-h-[44px] items-center gap-3 text-lg text-slate-700">
                  <input
                    type="checkbox"
                    checked={activities[key] === true}
                    onChange={(e) =>
                      setActivities((prev) => ({ ...prev, [key]: e.target.checked }))
                    }
                    className="h-5 w-5 accent-sky-700"
                  />
                  {label}
                </label>
              ))}
            </div>
          </div>
        )}
      </Card>
      <Card className="mt-6">
        <p className="text-xl font-medium text-slate-800">
          Any sharp pain, numbness or a stop condition right now?
        </p>
        <div className="mt-4 flex gap-4">
          <Button
            onClick={() => setStopCondition(true)}
            aria-pressed={stopCondition === true}
            className={`flex-1 ${
              stopCondition === true
                ? 'bg-rose-600 text-white'
                : 'bg-white text-slate-800 ring-1 ring-slate-300 hover:bg-slate-100'
            }`}
          >
            Yes
          </Button>
          <Button
            onClick={() => setStopCondition(false)}
            aria-pressed={stopCondition === false}
            className={`flex-1 ${
              stopCondition === false
                ? 'bg-emerald-600 text-white'
                : 'bg-white text-slate-800 ring-1 ring-slate-300 hover:bg-slate-100'
            }`}
          >
            No
          </Button>
        </div>
      </Card>
      <div className="mt-8 flex flex-col gap-4 sm:flex-row">
        <Button
          onClick={handleSubmit}
          disabled={!canSubmit}
          className="flex-1 bg-sky-700 text-white hover:bg-sky-800 disabled:cursor-not-allowed disabled:opacity-40"
        >
          {saving ? 'Saving…' : 'Save check-in'}
        </Button>
        <Button
          onClick={onDone}
          className="bg-white text-slate-800 ring-1 ring-slate-300 hover:bg-slate-100"
        >
          Skip — back to Home
        </Button>
      </div>
    </div>
  );
}

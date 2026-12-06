import { useState } from 'react';
import { Button } from '../components/Button';
import { Card } from '../components/Card';
import { useDataApi } from '../DataApiContext';

interface PainCheckInProps {
  onBack: () => void;
  onStopCondition: () => void;
  onContinue: () => void;
}

export function PainCheckIn({ onBack, onStopCondition, onContinue }: PainCheckInProps) {
  const dataApi = useDataApi();
  const [pain, setPain] = useState(5);
  const [stopCondition, setStopCondition] = useState<boolean | null>(null);

  const canContinue = stopCondition !== null;

  function handleContinue() {
    if (stopCondition === null) return;
    void dataApi.savePainEntry({
      timestamp: Date.now(),
      painBefore: pain,
      stopConditionReported: stopCondition,
    });
    if (stopCondition) {
      onStopCondition();
    } else {
      onContinue();
    }
  }

  return (
    <div>
      <h1 className="text-4xl font-bold text-slate-800">Pain check-in</h1>
      <p className="mt-3 text-xl text-slate-600">
        How much pain are you feeling right now, before exercising?
      </p>
      <Card className="mt-8">
        <div className="text-center">
          <span className="text-8xl font-bold text-sky-700">{pain}</span>
          <span className="ml-2 text-2xl text-slate-500">/ 10</span>
        </div>
        <input
          type="range"
          min={0}
          max={10}
          step={1}
          value={pain}
          onChange={(e) => setPain(Number(e.target.value))}
          aria-label="Pain score from 0 to 10"
          className="mt-8 w-full accent-sky-700"
        />
        <div className="mt-2 flex justify-between text-base text-slate-500">
          <span>0 — no pain</span>
          <span>10 — worst pain</span>
        </div>
      </Card>
      <Card className="mt-6">
        <p className="text-xl font-medium text-slate-800">
          Any sharp pain, numbness or a stop condition from your physio?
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
            Yes, I have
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
            No, I don't
          </Button>
        </div>
      </Card>
      <div className="mt-8 flex flex-col gap-4 sm:flex-row">
        <Button
          onClick={onBack}
          className="bg-white text-slate-800 ring-1 ring-slate-300 hover:bg-slate-100"
        >
          Back
        </Button>
        <Button
          onClick={handleContinue}
          disabled={!canContinue}
          className="flex-1 bg-sky-700 text-white hover:bg-sky-800 disabled:cursor-not-allowed disabled:opacity-40"
        >
          Continue
        </Button>
      </div>
    </div>
  );
}

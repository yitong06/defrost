// Member 3 (Yonghee) — Share with physio screen (Recovery Passport lite).
// Loads the patient's session and diary history, builds the passport summary
// and renders it for the physiotherapist appointment. Data fetching uses the
// service layer directly (the DataApi mock interface only covers pain entries
// so far); the screen itself stays presentational.
import { useEffect, useState } from 'react';
import { Button } from '../components/Button';
import { Card } from '../components/Card';
import { ensureSignedIn } from '../services/auth';
import { getSessionHistory, getPainDiaryHistory } from '../services/records';
import {
  buildPassportSummary,
  PASSPORT_DISCLAIMER,
  type PassportSummary,
} from '../services/passport';

interface ShareWithPhysioProps {
  onBack: () => void;
}

function StatRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between border-b border-slate-100 py-3 last:border-0">
      <span className="text-lg text-slate-500">{label}</span>
      <span className="text-xl font-semibold text-slate-800">{value}</span>
    </div>
  );
}

export function ShareWithPhysio({ onBack }: ShareWithPhysioProps) {
  const [summary, setSummary] = useState<PassportSummary | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    // Sign in FIRST — a fresh visitor has no persisted session, and the
    // Firestore queries require an authenticated uid.
    void ensureSignedIn()
      .then(() => Promise.all([getSessionHistory(), getPainDiaryHistory()]))
      .then(([sessions, diary]) => {
        if (!cancelled) setSummary(buildPassportSummary(sessions, diary));
      })
      .catch((err: unknown) => {
        if (import.meta.env.DEV) {
          // Dev-only: log the failure class without any patient data.
          console.error('[ShareWithPhysio] load failed:', err);
        }
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  if (failed) {
    return (
      <div>
        <h1 className="text-4xl font-bold text-slate-800">Share with physio</h1>
        <Card className="mt-8">
          <p className="text-lg text-slate-600">
            The summary could not be loaded. Please check your connection and try
            again.
          </p>
        </Card>
        <Button
          onClick={onBack}
          className="mt-8 bg-white text-slate-800 ring-1 ring-slate-300 hover:bg-slate-100"
        >
          Back
        </Button>
      </div>
    );
  }

  return (
    <div>
      <h1 className="text-4xl font-bold text-slate-800">Share with physio</h1>
      <p className="mt-2 text-lg text-slate-500">
        A summary of your rehabilitation records for your next appointment.
      </p>
      {summary === null ? (
        <Card className="mt-8">
          <p className="text-lg text-slate-500">Loading summary…</p>
        </Card>
      ) : (
        <>
          <Card className="mt-6">
            <StatRow label="Summary generated" value={summary.generatedAt} />
            <StatRow label="Shoulder side" value={summary.shoulderSide} />
            <StatRow
              label="Baseline angle (first recording)"
              value={
                summary.baselineAngleDeg === null
                  ? '—'
                  : `≈ ${summary.baselineAngleDeg}°`
              }
            />
            <StatRow
              label="Prescribed target (from professional)"
              value={
                summary.prescribedTargetDeg === null
                  ? '—'
                  : `${summary.prescribedTargetDeg}°`
              }
            />
            <StatRow
              label="Latest best reach (estimated)"
              value={
                summary.latestMaxAngleDeg === null
                  ? '—'
                  : `≈ ${summary.latestMaxAngleDeg}°`
              }
            />
            <StatRow
              label="Observed change across recorded days"
              value={
                summary.observedChangeDeg === null
                  ? 'Not enough days recorded yet'
                  : `${summary.observedChangeDeg > 0 ? '+' : ''}${summary.observedChangeDeg}°`
              }
            />
          </Card>
          <Card className="mt-4">
            <StatRow label="Total completed sessions" value={`${summary.totalSessions}`} />
            <StatRow label="Days with exercises" value={`${summary.activeDays}`} />
            <StatRow label="Current consecutive days" value={`${summary.currentStreakDays}`} />
            <StatRow
              label="First recorded day"
              value={summary.firstSessionDay ?? '—'}
            />
            <StatRow label="Most recent exercise day" value={summary.lastSessionDay ?? '—'} />
            <StatRow
              label="Last reported pain before exercise"
              value={
                summary.latestPainBefore === null
                  ? '—'
                  : `${summary.latestPainBefore} / 10`
              }
            />
            <StatRow
              label="Latest reported stop condition"
              value={
                summary.lastStopConditionReported === null
                  ? 'Not recorded'
                  : summary.lastStopConditionReported
                    ? 'Yes'
                    : 'No'
              }
            />
          </Card>
          <Card className="mt-4 bg-slate-50">
            <p className="text-sm text-slate-500">{PASSPORT_DISCLAIMER}</p>
          </Card>
        </>
      )}
      <Button
        onClick={onBack}
        className="mt-8 bg-white text-slate-800 ring-1 ring-slate-300 hover:bg-slate-100"
      >
        Back
      </Button>
    </div>
  );
}

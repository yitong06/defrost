import { useEffect, useState } from 'react';
import { useDataApi } from '../DataApiContext';
import { Card } from '../components/Card';
import type { SessionSummaryEntry } from '../types/ui';

/**
 * Session history ("My progress"). One row per COMPLETED session, newest
 * first, straight from the session summaries the camera screen persists.
 * Displays observed values only: best reach, target snapshot, duration,
 * pauses and stop-early flags — no recovery percentages.
 */
export function MyProgress() {
  const dataApi = useDataApi();
  const [sessions, setSessions] = useState<SessionSummaryEntry[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void dataApi
      .listSessionSummaries()
      .then((result) => {
        if (!cancelled) setSessions(result);
      })
      .catch(() => {
        if (!cancelled) {
          setSessions([]);
          setLoadError('Your session history could not be loaded. Please try again.');
        }
      });
    return () => {
      cancelled = true;
    };
  }, [dataApi]);

  return (
    <div>
      <h1 className="text-4xl font-bold text-slate-800">My progress</h1>
      <p className="mt-3 text-xl text-slate-600">
        Your recorded sessions — newest first.
      </p>
      {sessions === null ? (
        <p className="mt-8 text-lg text-slate-500">Loading…</p>
      ) : loadError ? (
        <Card className="mt-8 border-l-4 border-amber-400">
          <p className="text-lg text-slate-700">{loadError}</p>
        </Card>
      ) : sessions.length === 0 ? (
        <Card className="mt-8">
          <p className="text-xl text-slate-600">No sessions yet</p>
          <p className="mt-2 text-lg text-slate-500">
            Complete your first guided session and it will appear here.
          </p>
        </Card>
      ) : (
        <>
          {/* Phones: compact session cards (a 6-column table cannot fit). */}
          <div className="mt-8 flex flex-col gap-4 sm:hidden">
            {sessions.map((s) => (
              <div
                key={s.sessionId}
                className="rounded-2xl bg-white p-5 shadow-sm ring-1 ring-slate-200"
              >
                <div className="flex items-baseline justify-between gap-3">
                  <p className="text-base text-slate-500">{formatDate(s.timestamp)}</p>
                  <p className="text-2xl font-semibold text-sky-700">
                    {formatAngle(s.maxMeasuredAngleDeg)}
                  </p>
                </div>
                <p className="mt-1 text-lg text-slate-800">
                  Best reach
                  {s.prescribedTargetDeg > 0
                    ? ` · target ${formatAngle(s.prescribedTargetDeg)}`
                    : ''}
                </p>
                <p className="mt-1 text-base text-slate-500">
                  {formatDuration(s.durationSec)} · {s.pauseCount} pause
                  {s.pauseCount === 1 ? '' : 's'} ·{' '}
                  {s.wasStoppedEarly ? 'stopped early' : 'completed'}
                </p>
              </div>
            ))}
          </div>
          {/* sm and up: the full table. */}
          <div className="mt-8 hidden overflow-hidden rounded-2xl bg-white shadow-sm ring-1 ring-slate-200 sm:block">
            <table className="w-full text-left text-lg">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-base uppercase tracking-wide text-slate-500">
                  <th className="px-6 py-4 font-semibold">Date</th>
                  <th className="px-6 py-4 font-semibold">Best reach</th>
                  <th className="px-6 py-4 font-semibold">Target</th>
                  <th className="px-6 py-4 font-semibold">Duration</th>
                  <th className="px-6 py-4 font-semibold">Pauses</th>
                  <th className="px-6 py-4 font-semibold">Stopped early</th>
                </tr>
              </thead>
              <tbody>
                {sessions.map((s) => (
                  <tr key={s.sessionId} className="border-b border-slate-100 last:border-0">
                    <td className="px-6 py-4 text-slate-800">{formatDate(s.timestamp)}</td>
                    <td className="px-6 py-4 font-semibold text-sky-700">{formatAngle(s.maxMeasuredAngleDeg)}</td>
                    <td className="px-6 py-4 text-slate-800">
                      {s.prescribedTargetDeg > 0 ? formatAngle(s.prescribedTargetDeg) : '—'}
                    </td>
                    <td className="px-6 py-4 text-slate-800">{formatDuration(s.durationSec)}</td>
                    <td className="px-6 py-4 text-slate-800">{s.pauseCount}</td>
                    <td className="px-6 py-4 text-slate-800">{s.wasStoppedEarly ? 'Yes' : 'No'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}

function formatDate(timestamp: number): string {
  return new Date(timestamp).toLocaleString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatAngle(value: number | null): string {
  return value === null || !Number.isFinite(value) ? '—' : `${Math.round(value)}°`;
}

function formatDuration(durationSec: number): string {
  if (durationSec < 60) return `${durationSec}s`;
  return `${Math.floor(durationSec / 60)}m ${durationSec % 60}s`;
}

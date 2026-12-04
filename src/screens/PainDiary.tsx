import { useEffect, useState } from 'react';
import type { PainEntry } from '../types/ui';
import { useDataApi } from '../DataApiContext';

function formatDateTime(timestamp: number): string {
  return new Date(timestamp).toLocaleString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function PainDiary() {
  const dataApi = useDataApi();
  const [entries, setEntries] = useState<PainEntry[] | null>(null);

  useEffect(() => {
    let cancelled = false;
    void dataApi.listPainEntries().then((result) => {
      if (!cancelled) setEntries(result);
    });
    return () => {
      cancelled = true;
    };
  }, [dataApi]);

  return (
    <div>
      <h1 className="text-4xl font-bold text-slate-800">Pain diary</h1>
      <p className="mt-3 text-xl text-slate-600">
        The pain notes you have recorded. Pain scores are your own reports.
      </p>
      {entries === null ? (
        <p className="mt-8 text-lg text-slate-500">Loading…</p>
      ) : entries.length === 0 ? (
        <div className="mt-8 rounded-2xl bg-white p-8 text-center shadow-sm ring-1 ring-slate-200">
          <p className="text-xl text-slate-600">No entries yet</p>
          <p className="mt-2 text-lg text-slate-500">
            Your pain notes will appear here after your first session check-in.
          </p>
        </div>
      ) : (
        <div className="mt-8 overflow-hidden rounded-2xl bg-white shadow-sm ring-1 ring-slate-200">
          <table className="w-full text-left text-lg">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 text-base uppercase tracking-wide text-slate-500">
                <th className="px-6 py-4 font-semibold">Date &amp; time</th>
                <th className="px-6 py-4 font-semibold">Check-in</th>
                <th className="px-6 py-4 font-semibold">Pain score</th>
                <th className="px-6 py-4 font-semibold">Stop condition reported</th>
              </tr>
            </thead>
            <tbody>
              {entries.map((entry) => (
                <tr key={entry.timestamp} className="border-b border-slate-100 last:border-0">
                  <td className="px-6 py-4 text-slate-800">{formatDateTime(entry.timestamp)}</td>
                  <td className="px-6 py-4 text-slate-800">
                    {entry.painBefore !== null ? 'Before exercise' : 'After exercise'}
                  </td>
                  <td className="px-6 py-4 font-semibold text-sky-700">
                    {(entry.painBefore ?? entry.painAfter ?? '—')} / 10
                  </td>
                  <td className="px-6 py-4 text-slate-800">
                    {entry.stopConditionReported ? 'Yes' : 'No'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

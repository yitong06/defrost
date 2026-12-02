import { Button } from '../components/Button';

interface ComingSoonProps {
  title: string;
  onBack: () => void;
}

export function ComingSoon({ title, onBack }: ComingSoonProps) {
  return (
    <div>
      <h1 className="text-4xl font-bold text-slate-800">{title}</h1>
      <div className="mt-8 rounded-2xl bg-white p-8 shadow-sm ring-1 ring-slate-200">
        <p className="text-xl text-slate-600">Coming soon</p>
        <p className="mt-2 text-lg text-slate-500">
          This part of DeFrost is not available yet.
        </p>
      </div>
      <Button
        onClick={onBack}
        className="mt-8 bg-white text-slate-800 ring-1 ring-slate-300 hover:bg-slate-100"
      >
        Back
      </Button>
    </div>
  );
}

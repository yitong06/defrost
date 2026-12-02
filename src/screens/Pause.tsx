import { Button } from '../components/Button';
import { Card } from '../components/Card';

interface PauseProps {
  onBackToHome: () => void;
}

export function Pause({ onBackToHome }: PauseProps) {
  return (
    <div>
      <h1 className="text-4xl font-bold text-slate-800">Please stop for today</h1>
      <Card className="mt-8 border-l-4 border-rose-400">
        <p className="text-xl leading-relaxed text-slate-700">
          You reported a sharp pain, numbness or a stop condition. Please stop exercising
          today and do not continue with this session.
        </p>
        <p className="mt-4 text-xl leading-relaxed text-slate-700">
          Contact your physiotherapist or healthcare professional for advice before your
          next session.
        </p>
      </Card>
      <Button
        onClick={onBackToHome}
        className="mt-8 bg-sky-700 text-white hover:bg-sky-800"
      >
        Back to Home
      </Button>
    </div>
  );
}

import { Button } from '../components/Button';
import { Card } from '../components/Card';

interface CameraPlaceholderProps {
  onBack: () => void;
}

export function CameraPlaceholder({ onBack }: CameraPlaceholderProps) {
  return (
    <div>
      <h1 className="text-4xl font-bold text-slate-800">Session</h1>
      <Card className="mt-8">
        <p className="text-xl text-slate-600">Camera screen coming next</p>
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

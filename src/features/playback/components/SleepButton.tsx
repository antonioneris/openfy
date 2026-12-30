import { useState } from 'react';
import { Moon } from 'lucide-react';
import { Sheet } from '../../../components/ui/Sheet';
import { useMediaLibrary } from '../../../context/MediaLibraryContext';

export function SleepButton({ className }: { className: string }) {
  const { sleep, currentTrack } = useMediaLibrary();
  const [open, setOpen] = useState(false);
  const seconds = sleep.remaining;
  const time = seconds === null ? '' : `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
  const label = sleep.timer === 'end' ? 'Fim da música' : time;

  return (
    <>
      <button className={className} onClick={() => setOpen(true)} disabled={!currentTrack}
        aria-label={`Timer para dormir${label ? ' · ' + label : ''}`} title="Timer para dormir"
        aria-pressed={sleep.timer !== null}>
        <Moon size={18} />
        {sleep.timer !== null && <span className="sleep-time">{time || 'Fim'}</span>}
      </button>
      {open && (
        <Sheet title="Timer para dormir" onClose={() => setOpen(false)}>
          {sleep.timer !== null && (
            <>
              <p>{sleep.timer === 'end' ? 'Fim da música' : 'Tempo restante'} {time}</p>
              <button onClick={() => { sleep.start(null); setOpen(false); }}>Cancelar timer</button>
            </>
          )}
          {[5, 10, 15, 30, 45, 60].map(minutes => (
            <button key={minutes} onClick={() => {
              sleep.start(Date.now() + minutes * 60_000);
              setOpen(false);
            }}>{minutes === 60 ? '1 hora' : minutes + ' minutos'}</button>
          ))}
          <button onClick={() => { sleep.start('end'); setOpen(false); }}>Fim da música</button>
        </Sheet>
      )}
    </>
  );
}

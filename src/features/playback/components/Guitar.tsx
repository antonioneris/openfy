import { useState } from 'react';
import { Guitar, Minus, Plus, Repeat2, X } from 'lucide-react';
import { Sheet } from '../../../components/ui/Sheet';
import { useMediaLibrary } from '../../../context/MediaLibraryContext';
import { MAX_PITCH, MIN_LOOP } from '../../../services/online/nativePlugin';
import { formatPitch, formatTenths } from '../guitar';
import styles from '../styles/Guitar.module.css';

/** The guitar mode's own controls. Nothing outside the phones, or while it is off. */
export function GuitarControls() {
  const { guitar, currentTrack } = useMediaLibrary();
  if (!guitar?.on) return null;
  const { loop, pitch } = guitar;
  const end = loop?.b ?? null;
  const move = (a: number, b: number | null) => guitar.setLoop({ a: Math.max(0, a), b });

  return (
    <div className={styles.guitar} role="group" aria-label="Modo guitarrista">
      <div className={styles.row}>
        <button className={styles.loop} disabled={!currentTrack} aria-pressed={end !== null} data-waiting={!!loop && end === null}
          onClick={guitar.mark}>
          <Repeat2 size={18} />
          {!loop ? 'Marcar A' : end === null ? 'Marcar B' : 'Desligar A-B'}
        </button>
        <div className={styles.stepper}>
          <button aria-label="Baixar meio tom" disabled={pitch <= -MAX_PITCH} onClick={() => guitar.setPitch(pitch - 1)}><Minus size={18} /></button>
          <button className={styles.value} aria-label={`Tom ${formatPitch(pitch)}. Voltar ao original`} aria-pressed={pitch !== 0}
            onClick={() => guitar.setPitch(0)}>
            <small>Tom</small><b>{formatPitch(pitch)}</b>
          </button>
          <button aria-label="Subir meio tom" disabled={pitch >= MAX_PITCH} onClick={() => guitar.setPitch(pitch + 1)}><Plus size={18} /></button>
        </div>
      </div>
      {loop && (
        <div className={styles.row}>
          <div className={styles.stepper}>
            <button aria-label="Adiantar o ponto A" disabled={loop.a <= 0} onClick={() => move(loop.a - 0.1, end)}><Minus size={16} /></button>
            <span aria-label={'Ponto A ' + formatTenths(loop.a)}><small>A</small><b>{formatTenths(loop.a)}</b></span>
            <button aria-label="Atrasar o ponto A" disabled={end !== null && loop.a + 0.1 + MIN_LOOP > end}
              onClick={() => move(loop.a + 0.1, end)}><Plus size={16} /></button>
          </div>
          {end === null ? (
            <button className={styles.cancel} aria-label="Apagar o ponto A" onClick={() => guitar.setLoop(null)}><X size={16} />Cancelar</button>
          ) : (
            <div className={styles.stepper}>
              <button aria-label="Adiantar o ponto B" disabled={end - 0.1 - MIN_LOOP < loop.a} onClick={() => move(loop.a, end - 0.1)}><Minus size={16} /></button>
              <span aria-label={'Ponto B ' + formatTenths(end)}><small>B</small><b>{formatTenths(end)}</b></span>
              <button aria-label="Atrasar o ponto B" onClick={() => move(loop.a, end + 0.1)}><Plus size={16} /></button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** The same controls behind a button, where the player is a bar. */
export function GuitarButton({ className }: { className: string }) {
  const { guitar, currentTrack } = useMediaLibrary();
  const [open, setOpen] = useState(false);
  if (!guitar?.on) return null;
  return (
    <>
      <button className={className} aria-label="Modo guitarrista" title="Modo guitarrista" disabled={!currentTrack}
        aria-pressed={guitar.pitch !== 0 || !!guitar.loop} onClick={() => setOpen(true)}><Guitar size={18} /></button>
      {open && <Sheet title="Modo guitarrista" onClose={() => setOpen(false)}><GuitarControls /></Sheet>}
    </>
  );
}

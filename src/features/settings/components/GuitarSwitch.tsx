import { Guitar } from 'lucide-react';
import { useMediaLibrary } from '../../../context/MediaLibraryContext';
import styles from '../styles/SettingsView.module.css';

/** Only the native players of the phones can repeat a part and change the key. */
export function GuitarSwitch() {
  const { guitar } = useMediaLibrary();
  if (!guitar) return null;
  return (
    <section className={styles.settingsSection} aria-labelledby="guitar-title">
      <h2 id="guitar-title" className={styles.settingsSectionTitle}>
        <Guitar size={20} />
        <span>Modo guitarrista</span>
      </h2>
      <p className={styles.settingsSectionDesc}>
        Repita um trecho da música, do ponto A ao ponto B, e mude o tom sem mudar a velocidade.
        Para tocar em Ré uma música em Si, suba 3 semitons. Os controles aparecem no player.
      </p>
      <button className={styles.autoplay} role="switch" aria-label="Ativar modo guitarrista"
        aria-checked={guitar.on} onClick={() => guitar.setOn(!guitar.on)}>
        Ativar modo guitarrista
        <span>{guitar.on ? 'Ativado' : 'Desativado'}</span>
      </button>
    </section>
  );
}

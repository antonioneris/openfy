import { useEffect, useState } from 'react';
import { OpenFyOnline } from '../../../services/online/nativePlugin';
import styles from '../styles/SettingsView.module.css';

/** iPhone: the lock screen and CarPlay have no button for this, so it is a setting. */
export function VerseSwitch() {
  const [on, setOn] = useState<boolean | null>(null);

  useEffect(() => {
    let active = true;
    OpenFyOnline.getPlayerState().then(state => { if (active) setOn(!!state.verse); }).catch(console.error);
    return () => { active = false; };
  }, []);

  const toggle = () => {
    const verse = !on;
    setOn(verse);
    OpenFyOnline.setPlayerOptions({ verse }).catch(error => {
      console.error('Erro ao mudar a letra na tela bloqueada:', error);
      setOn(!verse);
    });
  };

  return (
    <button className={styles.autoplay} role="switch" aria-label="Letra na tela bloqueada e no carro"
      aria-checked={!!on} disabled={on === null} onClick={toggle}>
      Letra na tela bloqueada e no carro
      <span>{on ? 'Ativado' : 'Desativado'}</span>
    </button>
  );
}

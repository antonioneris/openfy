import { useEffect, useState } from 'react';
import { Download } from 'lucide-react';
import { OpenFyOnline } from '../../../services/online/nativePlugin';
import styles from '../styles/SettingsView.module.css';

const OPTIONS = [1, 2, 4, 5, 8];

/** How many songs the phone app downloads at once. */
export function DownloadLimit() {
  const [limit, setLimit] = useState<number | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let active = true;
    OpenFyOnline.getDownloadLimit().then(result => { if (active) setLimit(result.limit); }).catch(console.error);
    return () => { active = false; };
  }, []);

  const choose = async (value: number) => {
    setFailed(false);
    try {
      setLimit((await OpenFyOnline.setDownloadLimit({ limit: value })).limit);
    } catch (error) {
      console.error('Erro ao mudar os downloads simultâneos:', error);
      setFailed(true);
    }
  };

  return (
    <section className={styles.settingsSection} aria-labelledby="downloads-title">
      <h2 id="downloads-title" className={styles.settingsSectionTitle}>
        <Download size={20} />
        <span>Downloads</span>
      </h2>
      <p className={styles.settingsSectionDesc}>Quantas músicas baixar ao mesmo tempo.</p>
      <div className={styles.equalizerPresets} role="group" aria-label="Downloads simultâneos">
        {OPTIONS.map(value => (
          <button key={value} type="button" style={{ minWidth: 48, minHeight: 44 }}
            className={`${styles.equalizerPreset} ${limit === value ? styles.active : ''}`}
            aria-pressed={limit === value} onClick={() => void choose(value)}>
            {value}
          </button>
        ))}
      </div>
      <p className={styles.settingsSectionDesc} style={{ marginTop: 12 }}>
        Com 8, o serviço pode pedir uma pausa em listas grandes. O OpenFy espera e continua sozinho.
      </p>
      {failed && <p role="alert" className={styles.settingsSectionDesc}>Não foi possível salvar. Tente de novo.</p>}
    </section>
  );
}

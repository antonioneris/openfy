import React, { useRef, useState, useEffect } from 'react';
import { isAndroid, isElectron, isIos, isPhone } from '../../../services/platformService';
import { hasNativePlugin } from '../../../services/online/android';
import { useMediaLibrary } from '../../../context/MediaLibraryContext';
import { 
  ArrowLeft, Folder, Trash2, FolderPlus, FolderUp, 
  Music, Disc, User, HardDrive, Download, Tv, Wifi,
  Info, Mail, Linkedin, Github, ExternalLink, Keyboard, Activity, SlidersHorizontal, Car, Puzzle
} from 'lucide-react';
import { appVersion, platformName, releaseNotes } from '../../../appInfo';
import { groupAlbums } from '../../../utils/albums';
import { canImportFolder } from '../../../utils/folderImport';
import { OpenFyOnline, type MusicFolder } from '../../../services/online/nativePlugin';
import { folderChanged } from '../../../services/online/useAndroidLibrary';
import { DownloadLimit } from './DownloadLimit';
import { GuitarSwitch } from './GuitarSwitch';
import { VerseSwitch } from './VerseSwitch';
import styles from '../styles/SettingsView.module.css';
import { getPerformanceMetrics } from '../../../services/performanceMetrics';
import { useOnlineServices } from '../../../services/online';
import { PluginsTab } from '../../plugins/PluginsTab';
import { EQUALIZER_BANDS, EQUALIZER_PRESETS } from '../../../context/MediaLibraryContext';

type SettingsTab = 'library' | 'playback' | 'integrations' | 'plugins' | 'app';

const SETTINGS_TABS: Array<{ id: SettingsTab; label: string; icon: React.ElementType }> = [
  { id: 'library', label: 'Biblioteca', icon: HardDrive },
  { id: 'playback', label: 'Reprodução', icon: SlidersHorizontal },
  { id: 'integrations', label: 'Integrações', icon: Download },
  { id: 'plugins', label: 'Plugins', icon: Puzzle },
  { id: 'app', label: 'Aplicativo', icon: Info },
];

export const SettingsView: React.FC = () => {
  const { 
    tracks, 
    folders, 
    playlists,
    setView, viewParams,
    scanLocalFolder, missingFolders, pickSongs,
    importLocalFiles, 
    deleteFolder,
    showConfirm,
    libraryStatus,
    reauthorizeLibraryFolder,
    cancelLibraryScan,
    autoplay,
    toggleAutoplay,
    equalizerPreset,
    equalizerGains,
    setEqualizerPreset,
    setEqualizerGain
  } = useMediaLibrary();

  const fileInputRef = useRef<HTMLInputElement>(null);
  const [localIp, setLocalIp] = useState('localhost');
  const [performanceMetrics, setPerformanceMetrics] = useState(getPerformanceMetrics);
  // Other screens open a tab by its name.
  const requested = SETTINGS_TABS.find(tab => tab.id === viewParams.id)?.id;
  const [activeTab, setActiveTab] = useState<SettingsTab>(requested ?? 'library');
  const canDownload = useOnlineServices().capabilities.download.single;

  // Adjusted while rendering: a new request arrives while the screen is already open.
  const [seenParams, setSeenParams] = useState(viewParams);
  if (seenParams !== viewParams) {
    setSeenParams(viewParams);
    if (requested) setActiveTab(requested);
  }
  const [musicFolder, setMusicFolder] = useState<MusicFolder | null>(null);

  useEffect(() => {
    if (!isPhone() || !canImportFolder()) return;
    const refresh = () => {
      void OpenFyOnline.getMusicFolder().then(({ folder }) => setMusicFolder(folder)).catch(console.error);
    };
    refresh();
    window.addEventListener(folderChanged, refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.removeEventListener(folderChanged, refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, []);

  useEffect(() => {
    if (window.electronAPI?.getLocalIp) {
      window.electronAPI.getLocalIp().then(setLocalIp);
    }
  }, []);

  useEffect(() => {
    const refreshMetrics = () => setPerformanceMetrics(getPerformanceMetrics());
    window.addEventListener('openfy-performance-metric', refreshMetrics);
    return () => window.removeEventListener('openfy-performance-metric', refreshMetrics);
  }, []);

  // Compute stats
  const uniqueAlbums = groupAlbums(tracks).length;
  const uniqueArtists = new Set(tracks.map(t => t.artist.toLowerCase())).size;

  const handleRemoveFolder = async (folderName: string) => {
    const confirmed = await showConfirm(
      'Remover Pasta',
      `Tem certeza que deseja remover a pasta "${folderName}" da sua biblioteca? Todas as músicas dessa pasta serão removidas.`
    );
    if (confirmed) {
      await deleteFolder(folderName);
    }
  };

  const handleImportFiles = () => {
    // The context handles the Android picker.
    if (isPhone()) {
      void scanLocalFolder();
      return;
    }
    if (fileInputRef.current) {
      fileInputRef.current.click();
    }
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files.length > 0) {
      const shouldPersist = await showConfirm(
        'Salvar Músicas Offline',
        'Deseja salvar estes arquivos de áudio (.mp3, .m4a) no armazenamento do navegador?\n\nSe sim, eles carregarão automaticamente na próxima vez.'
      );
      importLocalFiles(e.target.files, shouldPersist);
    }
  };

  const openDeveloperLink = (url: string) => {
    if (window.electronAPI?.openExternal) {
      void window.electronAPI.openExternal(url);
      return;
    }
    window.open(url, '_blank', 'noopener,noreferrer');
  };

  return (
    <div className={styles.settingsContainer}>
      {/* Header */}
      <div className={styles.settingsHeader}>
        <button className={styles.settingsBackBtn} onClick={() => setView('home')} aria-label="Voltar para o início" title="Voltar">
          <ArrowLeft size={24} />
        </button>
        <h1 className={styles.settingsTitle}>Configurações</h1>
      </div>

      <div className={styles.settingsTabs} role="tablist" aria-label="Categorias de configurações">
        {SETTINGS_TABS.map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            id={`settings-tab-${id}`}
            type="button"
            role="tab"
            aria-selected={activeTab === id}
            aria-controls={`settings-panel-${id}`}
            className={`${styles.settingsTab} ${activeTab === id ? styles.active : ''}`}
            onClick={() => setActiveTab(id)}
          >
            <Icon size={17} aria-hidden="true" />
            <span>{label}</span>
          </button>
        ))}
      </div>

      <div
        id={`settings-panel-${activeTab}`}
        role="tabpanel"
        aria-labelledby={`settings-tab-${activeTab}`}
        className={styles.settingsTabPanel}
      >

      {/* Folders Section */}
      {activeTab === 'library' && <div className={styles.settingsSection}>
        <h2 className={styles.settingsSectionTitle}>
          <HardDrive size={20} />
          <span>{isPhone() ? 'Músicas da Biblioteca' : 'Pastas da Biblioteca'}</span>
        </h2>
        {libraryStatus.phase === 'permission-required' && (
          <button className={styles.settingsActionBtn} onClick={() => void reauthorizeLibraryFolder()}>
            <FolderPlus size={18} />
            <span>Reautorizar {libraryStatus.folder}</span>
          </button>
        )}
        {(libraryStatus.phase === 'refreshing' || libraryStatus.phase === 'scanning') && (
          <div role="status" aria-live="polite" className={styles.settingsScanStatus}>
            <div>
              <strong>Atualizando biblioteca</strong>
              <span>
                {libraryStatus.total
                  ? `${libraryStatus.processed || 0} de ${libraryStatus.total} arquivos processados`
                  : 'Localizando arquivos de áudio…'}
              </span>
            </div>
            <button type="button" onClick={cancelLibraryScan}>Cancelar</button>
          </div>
        )}
        <p className={styles.settingsSectionDesc}>
          {isPhone()
            ? 'O app guarda uma cópia das músicas importadas para ouvir offline.'
            : 'Suas músicas são carregadas desta pasta, e os downloads são salvos nela. Ao trocar, a biblioteca passa a mostrar só as músicas da nova pasta.'}
        </p>

        {isPhone() && canImportFolder() && (
          <div style={{ display: 'grid', gap: '8px', justifyItems: 'start', marginBottom: '16px' }}>
            <h3>Pasta de músicas</h3>
            <p className={styles.settingsSectionDesc} style={{ overflowWrap: 'anywhere' }}>
              {musicFolder ? musicFolder.name : 'Nenhuma pasta escolhida'}
              {musicFolder && !musicFolder.available && ' (sem acesso, escolha de novo)'}
            </p>
            <p className={styles.settingsSectionDesc}>
              Os downloads e a cópia de segurança ficam na pasta escolhida. Sem acesso à pasta, os downloads ficam no app.
            </p>
            <button type="button" className={styles.settingsActionBtn} style={{ minHeight: 44 }}
              disabled={libraryStatus.phase === 'selecting' || libraryStatus.phase === 'scanning'}
              onClick={() => void scanLocalFolder(!!musicFolder)}>
              {musicFolder ? 'Trocar pasta' : 'Escolher pasta'}
            </button>
          </div>
        )}

        {folders.length === 0 ? (
          <div className={styles.settingsEmptyFolders}>
            <FolderPlus size={40} className={styles.settingsEmptyIcon} />
            <p>{isPhone() ? 'Nenhuma música importada ainda' : 'Nenhuma pasta adicionada ainda'}</p>
            <p className={styles.settingsEmptyHint}>
              {isPhone() ? 'Importe músicas para começar a ouvir' : 'Adicione uma pasta para começar a ouvir suas músicas'}
            </p>
          </div>
        ) : (
          <div className={styles.settingsFolderList}>
            {folders.map((folder) => {
              const folderTracks = tracks.filter(t => t.filePath.startsWith(folder + '/'));
              return (
                <div key={folder} className={styles.settingsFolderItem}>
                  <div className={styles.settingsFolderInfo}>
                    <div className={styles.settingsFolderIcon}>
                      <Folder size={20} />
                    </div>
                    <div className={styles.settingsFolderDetails}>
                      <div className={styles.settingsFolderName}>{folder}</div>
                      <div className={styles.settingsFolderMeta}>
                        {folderTracks.length} {folderTracks.length === 1 ? 'música' : 'músicas'}
                        {missingFolders.includes(folder) && <strong> · Pasta não encontrada</strong>}
                      </div>
                    </div>
                  </div>
                  <button 
                    className={styles.settingsFolderDelete}
                    onClick={() => handleRemoveFolder(folder)}
                    aria-label={`Remover pasta ${folder}`}
                    title="Remover pasta"
                  >
                    <Trash2 size={16} />
                  </button>
                </div>
              );
            })}
          </div>
        )}

        {/* Add folder actions */}
        <div className={styles.settingsFolderActions}>
          {!isPhone() && (isElectron() || (window as any).showDirectoryPicker) && (
            <button className={styles.settingsActionBtn} onClick={() => void scanLocalFolder(folders.length > 0)} disabled={libraryStatus.phase === 'selecting'}>
              <FolderPlus size={18} />
              <span>{libraryStatus.phase === 'selecting' ? 'Selecionando pasta...' : folders.length ? 'Trocar pasta' : 'Adicionar pasta'}</span>
            </button>
          )}
          {!isPhone() && folders.length > 0 && (isElectron() || (window as any).showDirectoryPicker) && (
            <button className={`${styles.settingsActionBtn} ${styles.secondary}`} onClick={() => void scanLocalFolder()} disabled={libraryStatus.phase === 'selecting'}>
              <FolderPlus size={18} />
              <span>Adicionar outra pasta</span>
            </button>
          )}
          {!canImportFolder() && !isElectron() && (
            <button className={`${styles.settingsActionBtn} ${styles.secondary}`} onClick={handleImportFiles} style={isPhone() ? { minHeight: 44 } : undefined}>
              <FolderUp size={18} />
              <span>{isPhone() ? 'Importar músicas' : 'Importar Pasta (Celular)'}</span>
            </button>
          )}
          {canImportFolder() && (
            <button className={`${styles.settingsActionBtn} ${styles.secondary}`} onClick={pickSongs} style={{ minHeight: '44px' }}>
              <Music size={18} />
              <span>Escolher músicas</span>
            </button>
          )}
        </div>

        <input
          type="file"
          ref={fileInputRef}
          style={{ display: 'none' }}
          onChange={handleFileChange}
          multiple
          // @ts-ignore
          webkitdirectory="true"
          directory="true"
        />
      </div>}

      {activeTab === 'library' && isPhone() && hasNativePlugin() && canDownload && <DownloadLimit />}

      {activeTab === 'playback' && isIos() && hasNativePlugin() && <VerseSwitch />}

      {activeTab === 'playback' && (
        <button className={styles.autoplay} role="switch" aria-label="Tocar sugestões ao fim da fila"
          aria-checked={autoplay} onClick={toggleAutoplay}>
          Tocar sugestões ao fim da fila
          <span>{autoplay ? 'Ativado' : 'Desativado'}</span>
        </button>
      )}

      {activeTab === 'playback' && <section className={styles.settingsSection} aria-labelledby="equalizer-title">
        <h2 id="equalizer-title" className={styles.settingsSectionTitle}>
          <SlidersHorizontal size={20} />
          <span>Equalizador</span>
        </h2>
        <p className={styles.settingsSectionDesc}>
          Ajuste o som do player. As alterações são aplicadas imediatamente e ficam salvas neste dispositivo.
        </p>
        <div className={styles.equalizerPresets} role="group" aria-label="Presets do equalizador">
          {Object.entries(EQUALIZER_PRESETS).map(([id, preset]) => (
            <button
              key={id}
              type="button"
              className={`${styles.equalizerPreset} ${equalizerPreset === id ? styles.active : ''}`}
              aria-pressed={equalizerPreset === id}
              onClick={() => void setEqualizerPreset(id)}
            >
              {preset.label}
            </button>
          ))}
          {equalizerPreset === 'custom' && <span className={styles.equalizerCustom}>Personalizado</span>}
        </div>
        <div className={styles.equalizerBands}>
          {EQUALIZER_BANDS.map((frequency, index) => (
            <label key={frequency} className={styles.equalizerBand}>
              <output>{equalizerGains[index] > 0 ? '+' : ''}{equalizerGains[index].toFixed(0)} dB</output>
              <input
                type="range"
                min={-12}
                max={12}
                step={1}
                value={equalizerGains[index]}
                onChange={(event) => void setEqualizerGain(index, Number(event.target.value))}
                aria-label={`${frequency >= 1000 ? `${frequency / 1000} kHz` : `${frequency} Hz`}: ${equalizerGains[index]} decibéis`}
              />
              <span>{frequency >= 1000 ? `${frequency / 1000}k` : frequency}</span>
            </label>
          ))}
        </div>
        <p className={styles.equalizerHint}>O equalizador é aplicado à reprodução local. Transmissões para outros dispositivos usam o player do dispositivo.</p>
      </section>}

      {activeTab === 'library' && window.electronAPI?.isElectron && canDownload && (
        <div className={styles.settingsSection}>
          <h2 className={styles.settingsSectionTitle}>
            <Download size={20} />
            <span>Downloads</span>
          </h2>
          <p className={styles.settingsSectionDesc}>
            As músicas baixadas são salvas na sua pasta de biblioteca principal, organizadas por artista e álbum:
          </p>
          <input
            type="text"
            readOnly
            aria-label="Pasta dos downloads"
            value={folders[0] || 'Nenhuma pasta de biblioteca configurada.'}
            style={{
              width: '100%',
              background: '#181818',
              border: '1px solid #3e3e3e',
              borderRadius: '4px',
              padding: '10px 14px',
              color: folders[0] ? '#ffffff' : 'var(--text-subdued)',
              fontSize: '14px',
              cursor: 'default'
            }}
          />
        </div>
      )}

      {activeTab === 'plugins' && <PluginsTab />}

      {activeTab === 'integrations' && !window.electronAPI?.isElectron && (
        <div className={styles.settingsSection}>
          <p className={styles.settingsSectionDesc} role="note">
            A transmissão para TV está disponível apenas na versão desktop.
          </p>
        </div>
      )}

      {activeTab === 'integrations' && <GuitarSwitch />}

      {activeTab === 'integrations' && isAndroid() && hasNativePlugin() && (
        <section className={styles.settingsSection} aria-labelledby="android-auto-title">
          <h2 id="android-auto-title" className={styles.settingsSectionTitle}>
            <Car size={20} />
            <span>Android Auto</span>
          </h2>
          <p className={styles.settingsSectionDesc}>
            Ouça sua biblioteca na tela do carro. Como o OpenFy é instalado fora da Play Store, libere uma vez:
          </p>
          <ol className={styles.settingsSectionDesc} style={{ paddingLeft: 20, margin: 0 }}>
            <li>No telefone, abra as configurações do Android Auto.</li>
            <li>Toque 10 vezes em "Versão" para liberar as configurações de desenvolvedor.</li>
            <li>No menu de três pontos, abra "Configurações do desenvolvedor" e marque "Fontes desconhecidas".</li>
            <li>Reconecte o telefone ao carro.</li>
            <li>Em "Personalizar tela de apps", marque o OpenFy.</li>
          </ol>
          <p className={styles.settingsSectionDesc}>
            No player do carro, o botão de letra mostra o verso cantado no lugar do nome do artista, nas músicas com letra sincronizada.
            Com o modo guitarrista ativado, aparecem também os botões de A-B e de tom.
          </p>
        </section>
      )}

      {/* Transmitir Section */}
      {activeTab === 'integrations' && window.electronAPI?.isElectron && (
        <div className={styles.settingsSection}>
          <h2 className={styles.settingsSectionTitle}>
            <Tv size={20} />
            <span>Transmitir para TV / Dispositivo</span>
          </h2>
          <p className={styles.settingsSectionDesc}>
            Transmita as letras de música e a tela cheia do player em tempo real para qualquer Smart TV, Chromecast, Apple TV ou celular na mesma rede Wi-Fi.
          </p>

          <div style={{
            background: 'rgba(29, 185, 84, 0.1)',
            border: '1px solid rgba(29, 185, 84, 0.3)',
            borderRadius: '6px',
            padding: '16px',
            marginTop: '16px',
            display: 'flex',
            flexDirection: 'column',
            gap: '12px'
          }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', color: 'var(--spotify-green)', fontWeight: 'bold' }}>
              <Wifi size={18} />
              <span>Link de Transmissão Ativo</span>
            </div>
            <div style={{
              background: '#121212',
              padding: '10px 14px',
              borderRadius: '4px',
              fontFamily: 'monospace',
              fontSize: '15px',
              color: '#ffffff',
              border: '1px solid #282828',
              userSelect: 'all',
              wordBreak: 'break-all',
              textAlign: 'center'
            }}>
              http://{localIp}:8083/cast
            </div>
            <p style={{ margin: 0, fontSize: '13px', color: 'var(--text-subdued)', lineHeight: '1.4' }}>
              💡 Acesse este endereço de qualquer navegador web (em uma Smart TV, console de videogame, celular ou tablet) conectado à mesma rede Wi-Fi para iniciar o espelhamento em tempo real.
            </p>
          </div>

          <div style={{ marginTop: '16px', fontSize: '13px', color: 'var(--text-subdued)', lineHeight: '1.6' }}>
            <strong style={{ color: '#ffffff', display: 'block', marginBottom: '6px' }}>Instruções de Conexão:</strong>
            <ul style={{ paddingLeft: '20px', margin: 0, display: 'flex', flexDirection: 'column', gap: '6px' }}>
              <li><strong>Google Cast / Chromecast:</strong> Abra o link no Google Chrome de um computador ou celular, clique no menu de opções (três pontos) do Chrome e selecione <strong>Transmitir...</strong> para o seu dispositivo.</li>
              <li><strong>Apple AirPlay / Apple TV:</strong> Abra o link no navegador Safari do seu iPhone, iPad ou Mac, clique no ícone de compartilhamento/AirPlay e selecione a sua TV ou Apple TV.</li>
              <li><strong>Smart TVs (LG webOS, Samsung Tizen, Fire TV, Roku, Xbox):</strong> Abra o aplicativo de Navegador de Internet nativo da sua TV, digite o link acima e coloque em tela cheia. O player sincroniza na hora!</li>
            </ul>
          </div>
        </div>
      )}

      {/* Library Statistics */}
      {activeTab === 'app' && <div className={styles.settingsSection}>
        <h2 className={styles.settingsSectionTitle}>
          <Activity size={20} />
          <span>Desempenho desta instalação</span>
        </h2>
        <p className={styles.settingsSectionDesc}>Medições locais usadas para diagnosticar carregamento, indexação e início do áudio.</p>
        <div className={styles.metricsGrid}>
          {[
            ['time-to-first-content', 'Primeiro conteúdo'],
            ['library-indexation', 'Última indexação'],
            ['time-to-first-audio', 'Primeiro áudio'],
          ].map(([name, label]) => {
            const metric = [...performanceMetrics].reverse().find(item => item.name === name);
            return (
              <div key={name}>
                <span>{label}</span>
                <strong>{metric ? `${metric.durationMs} ms` : 'Ainda não medido'}</strong>
              </div>
            );
          })}
        </div>
      </div>}

      {/* Library Statistics */}
      {activeTab === 'playback' && <div className={styles.settingsSection}>
        <h2 className={styles.settingsSectionTitle}>
          <Keyboard size={20} />
          <span>Atalhos do teclado</span>
        </h2>
        <p className={styles.settingsSectionDesc}>Funcionam quando o foco não está em um campo de texto ou botão.</p>
        <dl className={styles.shortcutsGrid}>
          <div><dt><kbd>Espaço</kbd></dt><dd>Tocar ou pausar</dd></div>
          <div><dt><kbd>←</kbd> <kbd>→</kbd></dt><dd>Voltar ou avançar 5 segundos</dd></div>
          <div><dt><kbd>↑</kbd> <kbd>↓</kbd></dt><dd>Aumentar ou diminuir o volume</dd></div>
          <div><dt><kbd>M</kbd></dt><dd>Ativar ou silenciar o som</dd></div>
          <div><dt><kbd>Q</kbd></dt><dd>Abrir ou fechar a fila</dd></div>
          <div><dt><kbd>L</kbd></dt><dd>Abrir ou fechar as letras</dd></div>
        </dl>
      </div>}

      {/* Library Statistics */}
      {activeTab === 'library' && <div className={styles.settingsSection}>
        <h2 className={styles.settingsSectionTitle}>
          <Music size={20} />
          <span>Estatísticas da Biblioteca</span>
        </h2>
        <div className={styles.settingsStatsGrid}>
          <div className={styles.settingsStatCard}>
            <div className={styles.settingsStatIcon}>
              <Music size={24} />
            </div>
            <div className={styles.settingsStatValue}>{tracks.length}</div>
            <div className={styles.settingsStatLabel}>Músicas</div>
          </div>
          <div className={styles.settingsStatCard}>
            <div className={styles.settingsStatIcon}>
              <Disc size={24} />
            </div>
            <div className={styles.settingsStatValue}>{uniqueAlbums}</div>
            <div className={styles.settingsStatLabel}>Álbuns</div>
          </div>
          <div className={styles.settingsStatCard}>
            <div className={styles.settingsStatIcon}>
              <User size={24} />
            </div>
            <div className={styles.settingsStatValue}>{uniqueArtists}</div>
            <div className={styles.settingsStatLabel}>Artistas</div>
          </div>
          <div className={styles.settingsStatCard}>
            <div className={styles.settingsStatIcon}>
              <Folder size={24} />
            </div>
            <div className={styles.settingsStatValue}>{folders.length}</div>
            <div className={styles.settingsStatLabel}>Pastas</div>
          </div>
          <div className={styles.settingsStatCard}>
            <div className={styles.settingsStatIcon}>
              <Music size={24} />
            </div>
            <div className={styles.settingsStatValue}>{playlists.length}</div>
            <div className={styles.settingsStatLabel}>Playlists</div>
          </div>
        </div>
      </div>}

      {/* About */}
      {activeTab === 'app' && <div className={`${styles.settingsSection} ${styles.aboutSection}`}>
        <h2 className={styles.settingsSectionTitle}>
          <Info size={20} />
          <span>Sobre</span>
        </h2>
        <div className={styles.aboutHeader}>
          {/* Relative: the desktop app opens from a file, where "/" is the disk. */}
          <img className={styles.aboutLogo} src="./favicon.svg" alt="" />
          <div>
            <h3 className={styles.aboutAppName}>OpenFy</h3>
            <p className={styles.aboutTagline}>Seu player de música local.</p>
            <p className={styles.aboutTagline}><strong>Versão {appVersion}</strong> · {platformName()}</p>
          </div>
        </div>
        {releaseNotes.length > 0 && (
          <div className={styles.releaseNotes}>
            <h3>Novidades desta versão</h3>
            <ul>{releaseNotes.map(note => <li key={note}>{note}</li>)}</ul>
          </div>
        )}
        <div className={styles.aboutLinks}>
          <button type="button" className={`${styles.settingsActionBtn} ${styles.secondary}`} onClick={() => openDeveloperLink('https://github.com/antonioneris/openfy/releases')}>
            <span>Todas as versões</span>
            <ExternalLink size={14} />
          </button>
          <button type="button" className={`${styles.settingsActionBtn} ${styles.secondary}`} onClick={() => openDeveloperLink('https://github.com/antonioneris/openfy/issues')}>
            <span>Relatar um problema</span>
            <ExternalLink size={14} />
          </button>
        </div>
        <p className={styles.aboutTagline}>
          Código aberto sob licença MIT.
        </p>
        <div className={styles.developerCard}>
          <span className={styles.developerLabel}>Desenvolvido por</span>
          <strong className={styles.developerName}>Antonio Neris</strong>
          <div className={styles.developerLinks}>
            <div className={styles.developerContact}>
              <Mail size={17} />
              <span>antonioneris@gmail.com</span>
            </div>
            <button type="button" onClick={() => openDeveloperLink('https://www.linkedin.com/in/antonio-neris/')}>
              <Linkedin size={17} />
              <span>LinkedIn</span>
              <ExternalLink size={14} />
            </button>
            <button type="button" onClick={() => openDeveloperLink('https://github.com/antonioneris')}>
              <Github size={17} />
              <span>GitHub</span>
              <ExternalLink size={14} />
            </button>
          </div>
        </div>
      </div>}
      </div>
    </div>
  );
};

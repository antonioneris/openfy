/**
 * Keeps the native copy of the library, the one Android Auto shows, up to date,
 * and brings into the library what was changed in the car.
 */
import type { Playlist, Track } from '../../shared/types';
import { getAppSetting, getYouTubeIdFromTrack, saveCarFavorites } from '../../utils/libraryEngine';
import { appDownloads } from './appDownloads';
import { OpenFyOnline, type CarLibrary, type CarTrack } from './nativePlugin';
import type { LibraryAccess } from './saveDownload';
import { thumbnail } from './useMediaControls';

const SAVE_DELAY = 2000;
const MAX_LYRICS = 60_000;
const LYRICS_BATCH = 40;
/** Only lyrics with times can follow the song in the car. */
const synced = (text: string | undefined): text is string =>
  !!text && text.length <= MAX_LYRICS && /\[\d{1,2}:\d{1,2}/.test(text);

async function sha1(text: string) {
  const hash = await crypto.subtle.digest('SHA-1', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
}

const positive = (value: number | undefined) => (value && Number.isFinite(value) && value > 0 ? value : 0);

/**
 * `keys` caches the hash of each cover, so thousands are not hashed again.
 * `covers` gives the image behind each coverKey of the result, `lyrics` the text of each lyricsKey.
 */
export async function buildCarLibrary(tracks: Track[], playlists: Playlist[], autoplay: boolean, keys: Map<string, string>) {
  const covers = new Map<string, string>();
  const lyrics = new Map<string, string>();
  const sent: CarTrack[] = [];
  for (const track of tracks) {
    if (!track.audioFile) continue;
    let coverKey = '';
    if (track.coverArt) {
      coverKey = keys.get(track.coverArt) ?? await sha1(track.coverArt);
      keys.set(track.coverArt, coverKey);
      covers.set(coverKey, track.coverArt);
    }
    let lyricsKey = '';
    if (synced(track.lrcContent)) {
      lyricsKey = keys.get(track.lrcContent) ?? await sha1(track.lrcContent);
      keys.set(track.lrcContent, lyricsKey);
      lyrics.set(lyricsKey, track.lrcContent);
    }
    const videoId = getYouTubeIdFromTrack(track);
    sent.push({
      trackId: track.id, audioFile: track.audioFile, ...(videoId && { videoId }),
      title: track.title, artist: track.artist, album: track.album,
      ...(track.albumArtist && { albumArtist: track.albumArtist }),
      duration: positive(track.duration),
      ...(track.trackNumber !== undefined && { trackNumber: track.trackNumber }),
      favorite: !!track.isFavorite, playCount: positive(track.playCount), lastPlayed: positive(track.lastPlayed),
      coverKey, ...(lyricsKey && { lyricsKey }),
    });
  }
  const ids = new Set(sent.map(track => track.trackId));
  const library: CarLibrary = {
    tracks: sent,
    playlists: playlists.map(({ id, name, trackIds }) => ({ id, name, trackIds: trackIds.filter(track => ids.has(track)) })),
    autoplay,
  };
  return { library, covers, lyrics };
}

export function createCarSync(access: () => { library: LibraryAccess; autoplay: boolean }) {
  const keys = new Map<string, string>();
  /** Covers the native side asked for, by coverKey. */
  const waiting = new Map<string, string>();
  const failed = new Set<string>();
  let chain = Promise.resolve();
  let sent = '';
  let timer = 0;
  let queued = false;
  let sendingCovers = false;
  let stopped = false;

  /** One at a time: a save never runs between applying a change and confirming it. */
  function run(task: () => Promise<void>) {
    chain = chain.then(() => (stopped ? undefined : task()))
      .catch(error => console.error('Erro ao atualizar a biblioteca do carro:', error));
  }

  async function sendCovers() {
    if (sendingCovers) return;
    sendingCovers = true;
    for (const [coverKey, source] of waiting) {
      if (stopped || document.hidden) break;
      try {
        const cover = await thumbnail(source);
        if (!cover) throw new Error('Capa grande demais');
        await OpenFyOnline.saveCarCover({ coverKey, cover });
      } catch (error) {
        failed.add(coverKey);
        console.warn('Capa não enviada ao carro:', error);
      }
      waiting.delete(coverKey);
      // Lets the screen breathe between covers.
      await new Promise(resolve => setTimeout(resolve));
    }
    sendingCovers = false;
  }

  /** Reads the library when its turn comes, so the latest one wins. */
  function save() {
    window.clearTimeout(timer);
    timer = 0;
    if (queued) return;
    queued = true;
    run(async () => {
      queued = false;
      const current = access();
      const { library, covers, lyrics } = await buildCarLibrary(
        current.library.getTracks(), current.library.getPlaylists(), current.autoplay, keys);
      const json = JSON.stringify(library);
      if (json === sent) return;
      const { missingCovers, missingLyrics } = await OpenFyOnline.saveCarLibrary({ library });
      sent = json;
      waiting.clear();
      for (const key of missingCovers) {
        const source = covers.get(key);
        if (source && !failed.has(key)) waiting.set(key, source);
      }
      void sendCovers();
      const texts = missingLyrics.flatMap(lyricsKey => {
        const text = lyrics.get(lyricsKey);
        return text ? [{ lyricsKey, text }] : [];
      });
      for (let i = 0; i < texts.length && !stopped; i += LYRICS_BATCH) {
        await OpenFyOnline.saveCarLyrics({ lyrics: texts.slice(i, i + LYRICS_BATCH) });
      }
    });
  }

  function schedule() {
    if (stopped) return;
    if (document.hidden) save();
    else timer ||= window.setTimeout(save, SAVE_DELAY);
  }

  function applyChanges() {
    run(async () => {
      const { changes } = await OpenFyOnline.listLibraryChanges();
      if (!changes.length) return;
      const { library } = access();
      const ids = () => new Set(library.getTracks().map(track => track.id));
      let known = ids();
      // A song downloaded in the car may still be on its way into the library.
      if (changes.some(change => !known.has(change.trackId))) {
        await appDownloads.settled();
        known = ids();
      }
      const applied = new Set(await getAppSetting<string[]>('car.appliedChanges', []));
      const favorites = new Map<string, boolean>();
      for (const change of [...changes].sort((a, b) => a.at - b.at)) {
        if (change.type === 'favorite' && known.has(change.trackId) && !applied.has(change.entryId)) {
          favorites.set(change.trackId, change.favorite);
        }
      }
      const entryIds = changes.map(change => change.entryId);
      const saved = await saveCarFavorites(favorites, entryIds);
      // Shown even if the write failed: the database in memory already has them.
      if (favorites.size) {
        library.commit(library.getTracks().map(track => favorites.has(track.id)
          ? { ...track, isFavorite: favorites.get(track.id) } : track), library.getFolders());
      }
      if (!saved) return;
      // The native copy drops the change once confirmed, so send the library again.
      sent = '';
      schedule();
      await OpenFyOnline.acknowledgeLibraryChanges({ entryIds });
    });
  }

  return {
    schedule,
    applyChanges,
    /** The page is going away or to the background: send what is waiting. */
    flush() {
      if (timer) save();
    },
    resume() {
      applyChanges();
      void sendCovers();
    },
    stop() {
      stopped = true;
      window.clearTimeout(timer);
    },
  };
}

/**
 * Import of individually picked audio files (no folder), which is what the
 * Android picker returns. Unlike a folder scan, it only adds to the library.
 */
import * as mm from 'music-metadata-browser';
import {
  blobToDataURL,
  createScanCancelledError,
  extractEmbeddedLyrics,
  loadTrackOfflineBlob,
  removeTrackOfflineBlob,
  saveTrackOfflineBlob,
  withOperationTimeout,
  LOOSE_IMPORT_FOLDER,
} from './libraryEngine';
import type { ScanProgressCallback } from './libraryEngine';
import type { Track } from '../shared/types';
import { audioHash, type createAudioCopies } from '../features/playback/audioCopies';
import { OpenFyOnline } from '../services/online/nativePlugin';

const AUDIO_TYPES: Record<string, string> = {
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  ogg: 'audio/ogg',
  oga: 'audio/ogg',
  opus: 'audio/ogg',
  flac: 'audio/flac',
  wav: 'audio/wav',
};

const extensionOf = (name: string) => (name.includes('.') ? name.slice(name.lastIndexOf('.') + 1).toLowerCase() : '');
const baseName = (name: string) => (extensionOf(name) in AUDIO_TYPES ? name.slice(0, name.lastIndexOf('.')) : name);

function readBytes(blob: Blob): Promise<ArrayBuffer> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.onerror = () => reject(reader.error);
    reader.readAsArrayBuffer(blob);
  });
}

function readText(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error);
    reader.readAsText(blob);
  });
}

function sameBytes(a: ArrayBuffer, b: ArrayBuffer): boolean {
  if (a.byteLength !== b.byteLength) return false;
  const left = new Uint8Array(a);
  const right = new Uint8Array(b);
  return left.every((byte, index) => byte === right[index]);
}

/** Android content providers may hand over names without an extension, so sniff the header too. */
function audioType(file: File, bytes: ArrayBuffer): string | null {
  const byExtension = AUDIO_TYPES[extensionOf(file.name)];
  if (byExtension) return file.type.startsWith('audio/') ? file.type : byExtension;
  if (file.type.startsWith('audio/')) return file.type;
  const header = String.fromCharCode(...new Uint8Array(bytes.slice(0, 12)));
  if (header.startsWith('ID3')) return AUDIO_TYPES.mp3;
  if (header.startsWith('OggS')) return AUDIO_TYPES.ogg;
  if (header.startsWith('fLaC')) return AUDIO_TYPES.flac;
  if (header.startsWith('RIFF') && header.endsWith('WAVE')) return AUDIO_TYPES.wav;
  if (header.slice(4, 11) === 'ftypM4A') return AUDIO_TYPES.m4a;
  return null;
}

async function readTrack(file: File, audio: Blob, id: string): Promise<Track> {
  const track: Track = {
    id,
    title: baseName(file.name),
    artist: 'Artista Desconhecido',
    album: 'Álbum Desconhecido',
    duration: 0,
    fileName: file.name,
    filePath: id,
    lastModified: file.lastModified,
    hasLrcFile: false,
    playCount: 0,
    lastPlayed: 0,
    isFavorite: false,
  };

  try {
    const metadata = await withOperationTimeout(mm.parseBlob(audio), 10000, 'METADATA_TIMEOUT');
    const picture = metadata.common.picture?.[0];
    const embeddedLyrics = extractEmbeddedLyrics(metadata);
    return {
      ...track,
      title: metadata.common.title || track.title,
      artist: metadata.common.artist || track.artist,
      album: metadata.common.album || track.album,
      duration: metadata.format.duration || 0,
      trackNumber: metadata.common.track.no || undefined,
      year: metadata.common.year || undefined,
      genre: metadata.common.genre?.[0] || undefined,
      coverArt: picture
        ? await blobToDataURL(new Blob([new Uint8Array(picture.data)], { type: picture.format }))
        : undefined,
      embeddedLyrics,
      lrcContent: embeddedLyrics,
    };
  } catch (err) {
    console.error('Erro ao ler metadados do arquivo:', err);
    return track;
  }
}

/**
 * Whether a picked file is the audio a track without stored audio came from,
 * judging by the saved data, since there are no bytes to compare. The name
 * already matches. The date alone is not enough, and may change between picks.
 */
function isSameSong(saved: Track, picked: Track): boolean {
  const sameDate = saved.lastModified === picked.lastModified;
  const sameTags = saved.title.toLowerCase() === picked.title.toLowerCase()
    && saved.artist.toLowerCase() === picked.artist.toLowerCase();
  if (saved.duration > 0 && picked.duration > 0) {
    return Math.abs(saved.duration - picked.duration) < 0.5 && (sameDate || sameTags);
  }
  return sameDate && sameTags;
}

/** A file of a picked folder, read only when its turn comes. */
export interface LooseSource {
  name: string;
  /** Path inside the picked folder, '/' separated; '' for its root. */
  folder: string;
  load: () => Promise<File>;
  restore?: { id: string; favorite: boolean; playCount: number; lastPlayed: number };
}

const toSource = (file: File | LooseSource): LooseSource => (
  file instanceof File ? { name: file.name, folder: '', load: async () => file } : file
);
const relativeName = ({ folder, name }: LooseSource) => (folder ? `${folder}/${name}` : name);

/** The folder of a library path below the imports folder; '' for its root. */
const folderOf = (filePath: string) => filePath.slice(LOOSE_IMPORT_FOLDER.length + 1, filePath.lastIndexOf('/'));

export interface LooseImportResult {
  /** The whole library after the import. */
  tracks: Track[];
  imported: number;
  restoredIds: Map<string, string>;
  /** Ids created by this import whose audio was stored; remove them if the library save fails. */
  newBlobIds: string[];
  /** Lyrics files with no selected song of the same name. */
  unmatchedLyrics: string[];
  /** Files that are neither audio nor lyrics. */
  ignored: string[];
  /** Audio files that could not be read or stored. */
  failed: string[];
  outOfSpace: boolean;
}

export async function importLooseFiles(
  files: Array<File | LooseSource>,
  currentTracks: Track[],
  options: {
    persist: boolean;
    onProgress?: ScanProgressCallback;
    shouldCancel?: () => boolean;
    copies?: ReturnType<typeof createAudioCopies>;
  },
): Promise<LooseImportResult> {
  const { persist, onProgress, shouldCancel, copies } = options;
  // Lyrics belong to the song of the same name in the same folder.
  const lyrics = new Map<string, LooseSource>();
  const candidates: LooseSource[] = [];
  for (const source of files.map(toSource)) {
    if (extensionOf(source.name) === 'lrc') lyrics.set(relativeName(source).slice(0, -4).toLowerCase(), source);
    else candidates.push(source);
  }
  const lyricsKey = (source: LooseSource) => relativeName({ ...source, name: baseName(source.name) }).toLowerCase();

  const library = new Map(currentTracks.map(track => [track.id, track]));
  const usedPaths = new Set(currentTracks.flatMap(track => [track.id.toLowerCase(), track.filePath.toLowerCase()]));
  const result: LooseImportResult = {
    tracks: [], imported: 0, restoredIds: new Map(), newBlobIds: [], unmatchedLyrics: [], ignored: [], failed: [], outOfSpace: false,
  };

  const freePath = (name: string) => {
    const extension = extensionOf(name.slice(name.lastIndexOf('/') + 1)) ? name.slice(name.lastIndexOf('.')) : '';
    const stem = name.slice(0, name.length - extension.length);
    let path = `${LOOSE_IMPORT_FOLDER}/${name}`;
    for (let copy = 2; usedPaths.has(path.toLowerCase()); copy++) {
      path = `${LOOSE_IMPORT_FOLDER}/${stem} (${copy})${extension}`;
    }
    usedPaths.add(path.toLowerCase());
    return path;
  };

  // Finds the library entry this file belongs to: the same audio already there,
  // or an entry for the same song whose audio was never stored.
  // Songs of two different subfolders are two songs, however alike.
  const findExisting = async (file: File, folder: string, bytes: ArrayBuffer, read: () => Promise<Track>, hash?: string) => {
    let missing: Track | undefined;
    for (const track of library.values()) {
      if (!track.filePath.startsWith(`${LOOSE_IMPORT_FOLDER}/`)) continue;
      if (track.fileName.toLowerCase() !== file.name.toLowerCase()) continue;
      const otherFolder = folderOf(track.filePath);
      if (folder && otherFolder && folder.toLowerCase() !== otherFolder.toLowerCase()) continue;
      if (hash && track.audioFile && track.audioHash) {
        if (track.audioHash !== hash) continue;
        const stored = await OpenFyOnline.getAudioFile({ audioFile: track.audioFile })
          .then(file => file.sizeBytes === bytes.byteLength, error => {
            if (error.code !== 'NOT_FOUND') throw error;
            return false;
          });
        return { track, stored };
      }
      const stored = await loadTrackOfflineBlob(track.id);
      const audio = stored ?? track.fileBlob;
      if (!audio) {
        if (isSameSong(track, await read()) && (!missing || track.lastModified === file.lastModified)) missing = track;
      } else if (audio.size === file.size && sameBytes(await readBytes(audio), bytes)) {
        return { track, stored: !!stored };
      }
    }
    return missing ? { track: missing, stored: false } : null;
  };

  for (let index = 0; index < candidates.length; index++) {
    if (shouldCancel?.()) {
      await Promise.all(result.newBlobIds.map(removeTrackOfflineBlob));
      throw createScanCancelledError();
    }
    const source = candidates[index];
    try {
      const file = await source.load();
      const bytes = await readBytes(file);
      const type = audioType(file, bytes);
      if (!type) {
        result.ignored.push(relativeName(source));
        continue;
      }
      // A copy of the bytes, so the stored audio does not depend on the picker's temporary access.
      const audio = new Blob([bytes], { type });
      let parsed: Promise<Track> | undefined;
      const read = () => (parsed ??= readTrack(file, audio, ''));
      const hash = copies && await audioHash(bytes);
      const existing = await findExisting(file, source.folder, bytes, read, hash);
      let track: Track;
      if (existing && (existing.stored || existing.track.lastModified === file.lastModified)) {
        track = { ...existing.track };
      } else if (existing) {
        const fresh = await read();
        track = {
          ...fresh,
          id: existing.track.id,
          filePath: existing.track.filePath,
          playCount: existing.track.playCount,
          lastPlayed: existing.track.lastPlayed,
          isFavorite: existing.track.isFavorite,
          lrcContent: existing.track.lrcContent || fresh.lrcContent,
          hasLrcFile: existing.track.hasLrcFile,
        };
      } else {
        const path = freePath(relativeName(source));
        track = { ...await read(), id: path, filePath: path };
        if (source.restore) {
          track.isFavorite = source.restore.favorite;
          track.playCount = source.restore.playCount;
          track.lastPlayed = source.restore.lastPlayed;
        }
      }

      const lrc = lyrics.get(lyricsKey(source));
      if (lrc) {
        // A lyrics file that cannot be read does not cost the song.
        try {
          track.lrcContent = await readText(await lrc.load());
          track.hasLrcFile = true;
        } catch (err) {
          console.error('Erro ao ler a letra:', err);
          result.failed.push(relativeName(lrc));
        }
      }

      if (persist && !existing?.stored) {
        const copy = copies && hash && await copies.importAudio(track, audio, hash);
        if (copy) {
          Object.assign(track, copy);
        } else {
          delete track.audioFile;
          delete track.audioHash;
          await saveTrackOfflineBlob(track.id, audio);
          if (!existing) result.newBlobIds.push(track.id);
        }
      }
      // Stored audio is read back on playback; only unsaved imports stay in memory.
      if (persist || existing?.stored) delete track.fileBlob;
      else track.fileBlob = new File([audio], file.name, { type, lastModified: file.lastModified });
      if (source.restore) result.restoredIds.set(source.restore.id, track.id);
      library.set(track.id, track);
      result.imported++;
    } catch (err) {
      console.error('Erro ao importar arquivo:', err);
      result.failed.push(relativeName(source));
      if (err instanceof Error || err instanceof DOMException) {
        result.outOfSpace ||= err.name === 'QuotaExceededError';
      }
    } finally {
      onProgress?.(index + 1, candidates.length);
    }
  }

  const songNames = new Set(candidates
    .filter(source => !result.ignored.includes(relativeName(source)))
    .map(lyricsKey));
  result.unmatchedLyrics = Array.from(lyrics)
    .filter(([name]) => !songNames.has(name))
    .map(([, source]) => relativeName(source));
  result.tracks = Array.from(library.values());
  return result;
}

/**
 * Applies what an import changed, relative to the library it started from, on
 * top of the library as it is now: songs downloaded or removed meanwhile stay so.
 */
export function mergeImportedTracks(before: Track[], imported: Track[], current: Track[]): Track[] {
  const original = new Set(before);
  const changed = new Map(imported.filter(track => !original.has(track)).map(track => [track.id, track]));
  const merged = current.map(track => {
    const update = changed.get(track.id);
    changed.delete(track.id);
    if (!update) return track;
    if (track.audioHash && !update.audioFile && before.find(t => t.id === track.id)?.audioFile === undefined) {
      return { ...update, audioFile: track.audioFile, audioHash: track.audioHash };
    }
    return update;
  });
  return [...merged, ...changed.values()];
}

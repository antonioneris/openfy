import { electronServices } from '../electron';
import { getOnlineServices } from '../index';
import { errorDetails, errorMessage, toFailure } from '../errors';
import { loadCover, saveDownloadedTrack, type LibraryAccess } from '../saveDownload';
import { mergeImportedTracks } from '../../../utils/looseImport';
import type { Track } from '../../../shared/types';

const setElectron = (api: unknown) =>
  Object.defineProperty(window, 'electronAPI', { configurable: true, value: api });

afterEach(() => setElectron(undefined));

describe('Electron services', () => {
  it('passes arguments through to whatever window.electronAPI is at call time', async () => {
    const first = jest.fn();
    const second = jest.fn().mockResolvedValue({ status: 'success' });
    setElectron({ isElectron: true, downloadSong: first });
    const download = electronServices.downloadToFolder!;
    setElectron({ isElectron: true, downloadSong: second });
    const options = { id: 'x', title: 't', artist: 'a', album: 'b', coverUrl: '', duration: 1, downloadDir: '/d' };

    await expect(download(options)).resolves.toEqual({ status: 'success' });
    expect(second).toHaveBeenCalledWith(options);
    expect(first).not.toHaveBeenCalled();
  });

  it('offers no method the preload does not have', () => {
    setElectron({ isElectron: true });
    expect(getOnlineServices()).toBe(electronServices);
    expect(electronServices.search).toBeUndefined();
    expect(electronServices.resolveSpotifyUrl).toBeUndefined();
  });

  it('has no online feature without the bridge or the plugin, whatever the user agent', () => {
    jest.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Android');
    const { capabilities, app } = getOnlineServices();
    expect(capabilities.search.songs).toBe(false);
    expect(capabilities.download).toMatchObject({ single: false, collection: false });
    expect(capabilities.spotify || capabilities.cast).toBe(false);
    expect(app).toBeUndefined();
  });
});

describe('errors', () => {
  it('has a Portuguese message and the facts of a failure', () => {
    const failure = toFailure({ code: 'EXTRACTOR_OUTDATED', data: { httpStatus: 403, bytes: 0, totalBytes: 10, itag: 140, attempts: 2 } });
    expect(errorMessage(failure)).toMatch(/desatualizado/);
    expect(errorDetails(failure)).toEqual(['código: EXTRACTOR_OUTDATED', 'HTTP: 403', 'bytes: 0', 'total: 10', 'itag: 140', 'tentativas: 2']);
  });

  it('treats an unknown code as UNKNOWN', () => {
    expect(toFailure(new Error('boom')).code).toBe('UNKNOWN');
    expect(toFailure({ code: 'constructor' }).code).toBe('UNKNOWN');
  });
});

const track = (id: string, extra: Partial<Track> = {}): Track => ({
  id, title: id, artist: 'a', album: 'b', duration: 1, fileName: id, filePath: id, lastModified: 1, hasLrcFile: false, ...extra,
});

describe('mergeImportedTracks', () => {
  it('keeps a song downloaded during the import and does not restore a removed one', () => {
    const [kept, removed, updated] = [track('kept'), track('removed'), track('updated')];
    const before = [kept, removed, updated];
    const imported = [kept, removed, { ...updated, title: 'new tags' }, track('added')];
    const current = [kept, updated, track('downloaded')];

    expect(mergeImportedTracks(before, imported, current).map(t => [t.id, t.title])).toEqual([
      ['kept', 'kept'], ['updated', 'new tags'], ['downloaded', 'downloaded'], ['added', 'added'],
    ]);
  });
});

describe('saveDownloadedTrack', () => {
  const request = { videoId: 'abcdefghijk', title: 'Song', artist: 'Artist', album: 'Singles', coverUrl: '', duration: 60, allowWebm: false };
  const result = {
    audioFile: 'abcdefghijk.m4a', uri: 'file:///x', mimeType: 'audio/mp4', sizeBytes: 5, itag: 140, duration: 61,
    coverUri: null, lyrics: { synced: '[00:01.00]verso', plain: 'verso' },
  };
  const job = { request, result, state: 'done' as const, bytes: 5, totalBytes: 5, error: null };

  const library = (initial: Track[], saves = true) => {
    const state = { tracks: initial, folders: ['Importado'] };
    const access: LibraryAccess = {
      getTracks: () => state.tracks,
      getFolders: () => state.folders,
      commit: (tracks, folders) => { state.tracks = tracks; state.folders = folders; },
      save: jest.fn().mockResolvedValue(saves),
    };
    return { state, access };
  };

  it('adds the track with its metadata and synced lyrics, only once', async () => {
    const { state, access } = library([track('one')]);
    await saveDownloadedTrack(access, job);
    const first = state.tracks;
    await saveDownloadedTrack(access, job);
    expect(state.tracks).toEqual(first);
    expect(state.folders).toEqual(['Importado', 'Baixadas']);
    expect(state.tracks[1]).toMatchObject({
      id: 'Baixadas/[abcdefghijk].m4a', title: 'Song', artist: 'Artist', album: 'Singles', duration: 61,
      videoId: 'abcdefghijk', audioFile: 'abcdefghijk.m4a', lrcContent: '[00:01.00]verso', hasLrcFile: true,
    });
  });

  it('keeps id, favourite and play count when the file is downloaded again', async () => {
    const old = track('Baixadas/[abcdefghijk].webm', { videoId: 'abcdefghijk', audioFile: 'old.webm', isFavorite: true, playCount: 3 });
    const { state, access } = library([old]);
    await saveDownloadedTrack(access, job);
    expect(state.tracks).toHaveLength(1);
    expect(state.tracks[0]).toMatchObject({ id: old.id, isFavorite: true, playCount: 3, audioFile: result.audioFile });
  });

  it('undoes the change when the library cannot be saved', async () => {
    const before = [track('one')];
    const { state, access } = library(before, false);
    await expect(saveDownloadedTrack(access, job)).rejects.toEqual({ code: 'SAVE_FAILED' });
    expect(state.tracks).toEqual(before);
    expect(state.folders).toEqual(['Importado']);
  });
});

describe('loadCover', () => {
  const original = global.fetch;
  afterEach(() => { global.fetch = original; });
  const respond = (value: unknown) => { global.fetch = jest.fn().mockImplementation(async () => value) as typeof fetch; };

  it('stores an image as a data URL and keeps the remote URL when it cannot be read', async () => {
    respond({ ok: true, blob: async () => new Blob(['x'], { type: 'image/jpeg' }) });
    await expect(loadCover('https://i.ytimg.com/a.jpg')).resolves.toMatch(/^data:image\/jpeg;base64,/);
    respond({ ok: false });
    await expect(loadCover('https://i.ytimg.com/a.jpg')).resolves.toBe('https://i.ytimg.com/a.jpg');
    global.fetch = jest.fn().mockRejectedValue(new Error('CORS')) as typeof fetch;
    await expect(loadCover('https://i.ytimg.com/a.jpg')).resolves.toBe('https://i.ytimg.com/a.jpg');
    await expect(loadCover('')).resolves.toBeUndefined();
  });
});

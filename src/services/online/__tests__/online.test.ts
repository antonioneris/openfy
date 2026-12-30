import { electronServices } from '../electron';
import { getOnlineServices } from '../index';
import { errorDetails, errorMessage, toFailure } from '../errors';
import { loadCover, saveDownloads, type LibraryAccess } from '../saveDownload';
import { mergeImportedTracks } from '../../../utils/looseImport';
import type { Playlist, Track } from '../../../shared/types';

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

describe('saveDownloads', () => {
  const request = { videoId: 'abcdefghijk', title: 'Song', artist: 'Artist', album: 'Singles', coverUrl: '', duration: 60, allowWebm: false };
  const result = {
    audioFile: 'abcdefghijk.m4a', uri: 'file:///x', mimeType: 'audio/mp4', sizeBytes: 5, itag: 140, duration: 61,
    coverUri: null, lyrics: { synced: '[00:01.00]verso', plain: 'verso' },
  };
  const job = { request, result, state: 'done' as const, attempts: 0, retryAt: null, bytes: 5, totalBytes: 5, error: null };
  const list = {
    collectionId: 'PLlist', type: 'PLAYLIST' as const, name: 'Online name', artist: 'me', coverUrl: '',
    videoIds: ['otherothero', 'abcdefghijk', 'missingmiss'],
  };
  const other = track('Baixadas/[otherothero].m4a', { videoId: 'otherothero', audioFile: 'otherothero.m4a' });

  const library = (initial: Track[], saves = true, lists: Playlist[] = []) => {
    const state = { tracks: initial, folders: ['Importado'], playlists: lists };
    const access: LibraryAccess = {
      getTracks: () => state.tracks,
      getFolders: () => state.folders,
      getPlaylists: () => state.playlists,
      commit: (tracks, folders) => { state.tracks = tracks; state.folders = folders; },
      commitPlaylists: playlists => { state.playlists = playlists; },
      save: jest.fn().mockResolvedValue(saves),
    };
    return { state, access };
  };

  it('adds tracks with metadata and lyrics and builds the playlist in order, only once', async () => {
    const { state, access } = library([other]);
    await saveDownloads(access, [job], [list]);
    const first = { ...state };
    await saveDownloads(access, [job], [list]);
    expect(state.folders).toEqual(['Importado', 'Baixadas']);
    expect(state.tracks).toEqual(first.tracks);
    expect(state.playlists).toBe(first.playlists);
    expect(state.tracks[1]).toMatchObject({
      id: 'Baixadas/[abcdefghijk].m4a', title: 'Song', artist: 'Artist', album: 'Singles', duration: 61,
      videoId: 'abcdefghijk', audioFile: 'abcdefghijk.m4a', lrcContent: '[00:01.00]verso', hasLrcFile: true,
    });
    expect(state.playlists).toMatchObject([{
      name: 'Online name', ytPlaylistId: 'PLlist', trackIds: [other.id, 'Baixadas/[abcdefghijk].m4a'],
    }]);
  });

  it('keeps the name and the songs the user added to an existing playlist', async () => {
    const mine = track('Importado/mine.mp3');
    const { state, access } = library([other, mine], true, [
      { id: 'p1', name: 'My name', ytPlaylistId: 'PLlist', trackIds: [mine.id, other.id] },
    ]);
    await saveDownloads(access, [job], [list]);
    expect(state.playlists).toEqual([
      { id: 'p1', name: 'My name', ytPlaylistId: 'PLlist', trackIds: [other.id, 'Baixadas/[abcdefghijk].m4a', mine.id] },
    ]);
  });

  it('moves a song downloaded alone into its album when the album is downloaded', async () => {
    const alone = track('Baixadas/[otherothero].m4a', { videoId: 'otherothero', audioFile: 'otherothero.m4a', album: 'Singles' });
    const { state, access } = library([alone]);
    await saveDownloads(access, [{ ...job, request: { ...request, artist: 'Guest', album: 'Disc', albumArtist: 'Band' } }],
      [{ ...list, type: 'ALBUM', name: 'Disc', artist: 'Band' }]);
    expect(state.tracks).toMatchObject([
      { album: 'Disc', albumArtist: 'Band', trackNumber: 1 },
      { artist: 'Guest', album: 'Disc', albumArtist: 'Band', trackNumber: 2 },
    ]);
  });

  it('numbers the tracks of an album and creates no playlist', async () => {
    const { state, access } = library([]);
    await saveDownloads(access, [{ ...job, request: { ...request, album: 'Disc' } }],
      [{ ...list, type: 'ALBUM', name: 'Disc' }]);
    expect(state.tracks[0]).toMatchObject({ album: 'Disc', trackNumber: 2 });
    expect(state.playlists).toEqual([]);
  });

  it('keeps id, favourite and play count when the file is downloaded again', async () => {
    const old = track('Baixadas/[abcdefghijk].webm', { videoId: 'abcdefghijk', audioFile: 'old.webm', isFavorite: true, playCount: 3 });
    const { state, access } = library([old]);
    await saveDownloads(access, [job], []);
    expect(state.tracks).toHaveLength(1);
    expect(state.tracks[0]).toMatchObject({ id: old.id, isFavorite: true, playCount: 3, audioFile: result.audioFile });
  });

  it('undoes tracks and playlists when the library cannot be saved', async () => {
    const before = [other];
    const { state, access } = library(before, false);
    await expect(saveDownloads(access, [job], [list])).rejects.toEqual({ code: 'SAVE_FAILED' });
    expect(state.tracks).toEqual(before);
    expect(state.folders).toEqual(['Importado']);
    expect(state.playlists).toEqual([]);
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

import { getOnlineServices } from '../index';
import { errorDetails, errorMessage, pluginChanged, toFailure } from '../errors';
import { applyPlugins, resetPluginStore } from '../../../plugins/store';
import type { PluginCapability, PluginInfo } from '../../../plugins/types';
import { loadCover, saveDownloads, type LibraryAccess } from '../saveDownload';
import { mergeImportedTracks } from '../../../utils/looseImport';
import type { Playlist, Track } from '../../../shared/types';

const setElectron = (api: unknown) =>
  Object.defineProperty(window, 'electronAPI', { configurable: true, value: api });

afterEach(() => setElectron(undefined));

const manifest = (capabilities: PluginCapability[]): PluginInfo => ({
  id: 'fonte', name: 'Fonte de teste', version: '1.0.0', apiVersion: 1, author: 'a', description: '', homepage: '',
  updateUrl: '', capabilities, hosts: ['example.com'], settings: [], enabled: true, values: {}, filled: [],
});

/** The desktop bridge with one plugin on. */
const idle = { listPlugins: () => new Promise(() => undefined), onChanged: () => undefined };
const desktop = (capabilities: PluginCapability[], extra: Record<string, unknown> = {}) => {
  const call = jest.fn(async (kind: string) => ({
    value: kind === 'artist' ? { artistId: 'x', name: 'Grupo', thumbnails: [], songs: [], albums: [] }
      : kind === 'link' ? { link: { kind: 'collection', id: 'PL1' } } : {},
  }));
  setElectron({ isElectron: true, plugins: { ...idle, call }, ...extra });
  applyPlugins({ plugins: [manifest(capabilities)] });
  return call;
};

describe('online services follow the plugin that is on', () => {
  afterEach(() => resetPluginStore());

  it('offers nothing without a plugin', () => {
    setElectron({ isElectron: true });
    const { capabilities, search, getCollection, downloadToFolder } = getOnlineServices();
    expect(capabilities.search.songs).toBe(false);
    expect(capabilities.download).toMatchObject({ single: false, collection: false, target: 'library-folder' });
    expect(capabilities.cast).toBe(true);
    expect(search ?? getCollection ?? downloadToFolder).toBeUndefined();
  });

  it('asks the plugin with the arguments of the contract', async () => {
    const call = desktop(['search', 'suggest', 'artist', 'collection', 'link', 'audio']);
    const services = getOnlineServices();
    await services.search!('q');
    await services.autocomplete!('q');
    await services.getCollection!('PL1');
    await expect(services.getArtist!('x')).resolves.toMatchObject({ artist: { artistId: 'x', name: 'Grupo' } });
    await expect(services.resolveLink!('https://example.com')).resolves.toEqual({ kind: 'collection', id: 'PL1' });
    expect(call.mock.calls).toEqual([
      ['search', { query: 'q' }], ['suggest', { query: 'q' }], ['collection', { id: 'PL1' }],
      ['artist', { id: 'x' }], ['link', { url: 'https://example.com' }],
    ]);
  });

  it('has only what the manifest declares, and downloads lists only with audio', () => {
    desktop(['search', 'collection'], { downloadSong: jest.fn() });
    const { capabilities, autocomplete, resolveLink, downloadToFolder } = getOnlineServices();
    expect(capabilities.search).toMatchObject({ songs: true, autocomplete: false });
    expect(capabilities.download).toMatchObject({ single: false, collection: false });
    expect(autocomplete ?? resolveLink ?? downloadToFolder).toBeUndefined();
  });

  it('keeps the same object until the plugin changes', () => {
    desktop(['audio', 'collection'], { downloadSong: jest.fn() });
    const services = getOnlineServices();
    expect(getOnlineServices()).toBe(services);
    expect(services.capabilities.download).toMatchObject({ single: true, collection: true });
    applyPlugins({ plugins: [] });
    expect(getOnlineServices()).not.toBe(services);
  });

  it('turns a desktop error into a thrown one', async () => {
    setElectron({ isElectron: true, plugins: { ...idle, call: async () => ({ error: { code: 'OFFLINE', message: 'x' } }) } });
    applyPlugins({ plugins: [manifest(['search'])] });
    await expect(getOnlineServices().search!('q')).rejects.toMatchObject({ code: 'OFFLINE' });
  });

  it('has no online feature without the bridge or the native plugin, whatever the user agent', () => {
    jest.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Android');
    const { capabilities, app } = getOnlineServices();
    expect(capabilities.search.songs).toBe(false);
    expect(capabilities.download).toMatchObject({ single: false, collection: false });
    expect(capabilities.cast).toBe(false);
    expect(app).toBeUndefined();
  });
});

describe('errors', () => {
  it('has a Portuguese message and the facts of a failure', () => {
    const failure = toFailure({ code: 'EXTRACTOR_OUTDATED', data: { httpStatus: 403, bytes: 0, totalBytes: 10, itag: 140, attempts: 2 } });
    expect(errorMessage(failure)).toMatch(/versão nova do plugin/);
    expect(errorDetails(failure)).toEqual(['código: EXTRACTOR_OUTDATED', 'HTTP: 403', 'bytes: 0', 'total: 10', 'itag: 140', 'tentativas: 2']);
  });

  it('reads the code a desktop download keeps only in its message', () => {
    expect(toFailure(new Error("Error invoking remote method 'x': Error: [NO_PLUGIN] sem plugin")).code).toBe('NO_PLUGIN');
    expect(toFailure(new Error('[NADA] x')).code).toBe('UNKNOWN');
  });

  it('tells a swapped plugin apart from a failure', () => {
    expect(pluginChanged(new Error("Error invoking remote method 'download-song': Error: [NO_PLUGIN] plugin changed"))).toBe(true);
    expect(pluginChanged({ code: 'NO_PLUGIN', data: { detail: 'plugin changed' } })).toBe(true);
    expect(pluginChanged({ code: 'NO_PLUGIN' })).toBe(false);
    expect(pluginChanged(new Error('plugin changed'))).toBe(false);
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

import { act, renderHook } from '@testing-library/react';
import { useMediaControls } from '../useMediaControls';
import { useAndroidLibrary } from '../useAndroidLibrary';
import type { Track } from '../../../shared/types';
import type { LibraryAccess } from '../saveDownload';
import { OpenFyOnline } from '../nativePlugin';
import { getOnlineServices } from '../index';

jest.mock('../../../services/platformService', () => ({ isAndroid: () => true, isPhone: () => true }));
jest.mock('../android', () => ({ hasNativePlugin: () => true }));
jest.mock('../index', () => {
  const app = { setSaveHandler: jest.fn() };
  return { getOnlineServices: () => ({ app }) };
});
jest.mock('../nativePlugin', () => ({
  OpenFyOnline: {
    getMusicFolder: jest.fn(), readBackup: jest.fn(), writeBackup: jest.fn(), moveDownloads: jest.fn(),
    addListener: jest.fn(async () => ({ remove: jest.fn() })), setTrackCover: jest.fn(async () => undefined),
    stopPlayback: jest.fn(async () => undefined),
  },
}));

const track: Track = {
  id: 'a', filePath: 'Baixadas/a.m4a', fileName: 'a.m4a', audioFile: 'video000001.m4a',
  videoId: 'video000001', title: 'Faixa', artist: 'Grupo', album: 'Disco', duration: 30,
  lastModified: 1, hasLrcFile: false,
};

beforeEach(() => {
  localStorage.clear();
  jest.clearAllMocks();
  jest.useFakeTimers();
});

afterEach(() => { jest.useRealTimers(); });

it('sends covers once for the current and next tracks and leaves playback running', async () => {
  const props = {
    audio: { current: null }, track, nextTrack: { ...track, id: 'b' },
    view: 'home' as const, goBack: jest.fn(), previous: jest.fn(), next: jest.fn(), seek: jest.fn(),
  };
  const { rerender, unmount } = renderHook(() => useMediaControls({ ...props }));
  await act(async () => { rerender(); });
  expect(OpenFyOnline.setTrackCover).toHaveBeenCalledTimes(2);
  expect(OpenFyOnline.setTrackCover).toHaveBeenCalledWith({ trackId: 'a', cover: '' });
  expect(OpenFyOnline.setTrackCover).toHaveBeenCalledWith({ trackId: 'b', cover: '' });
  unmount();
  expect(OpenFyOnline.stopPlayback).not.toHaveBeenCalled();
});

it('skips the active file, debounces changes and flushes once on pagehide', async () => {
  const other = { ...track, id: 'b', videoId: 'video000002', audioFile: 'video000002.m4a' };
  const tracks = [track, other, { ...track, id: 'c', videoId: undefined, audioFile: 'local.mp3' }];
  const library: LibraryAccess = {
    getTracks: () => tracks, getFolders: () => ['Baixadas'], getPlaylists: () => [],
    commit: jest.fn(), commitPlaylists: jest.fn(), save: jest.fn(),
  };
  jest.mocked(OpenFyOnline.getMusicFolder).mockResolvedValue({ folder: { name: 'Músicas', available: true } });
  jest.mocked(OpenFyOnline.readBackup).mockResolvedValue({ backup: null, revision: '' });
  jest.mocked(OpenFyOnline.writeBackup).mockResolvedValue({ revision: '1' });
  renderHook(() => useAndroidLibrary(true, tracks, [], track, library, jest.fn(), jest.fn()));
  await act(async () => { await jest.advanceTimersByTimeAsync(9000); });
  expect(OpenFyOnline.moveDownloads).toHaveBeenCalledWith({
    items: [{ audioFile: other.audioFile, title: track.title, artist: track.artist, album: track.album }],
  });
  expect(OpenFyOnline.writeBackup).not.toHaveBeenCalled();
  window.dispatchEvent(new Event('pagehide'));
  await act(async () => { await jest.advanceTimersByTimeAsync(10000); });
  expect(OpenFyOnline.writeBackup).toHaveBeenCalledTimes(1);
});

it('asks only once when two downloads start together', async () => {
  const library: LibraryAccess = {
    getTracks: () => [], getFolders: () => [], getPlaylists: () => [],
    commit: jest.fn(), commitPlaylists: jest.fn(), save: jest.fn(),
  };
  jest.mocked(OpenFyOnline.getMusicFolder).mockResolvedValue({ folder: null });
  const confirm = jest.fn(async () => false);
  const choose = jest.fn();
  renderHook(() => useAndroidLibrary(true, [], [], null, library, confirm, choose));
  const prepare = jest.mocked(getOnlineServices().app!.setSaveHandler).mock.calls[0][1]!;
  await Promise.all([prepare(), prepare()]);
  expect(confirm).toHaveBeenCalledTimes(1);
  expect(choose).not.toHaveBeenCalled();
});

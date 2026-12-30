import { act, renderHook } from '@testing-library/react';
import { useMediaControls } from '../useMediaControls';
import { useAndroidLibrary } from '../useAndroidLibrary';
import type { Track } from '../../../shared/types';
import type { LibraryAccess } from '../saveDownload';
import { OpenFyOnline } from '../nativePlugin';
import { getOnlineServices } from '../index';

jest.mock('../android', () => ({ hasNativePlugin: () => true }));
jest.mock('../index', () => {
  const app = { setSaveHandler: jest.fn() };
  return { getOnlineServices: () => ({ app }) };
});
jest.mock('../nativePlugin', () => ({
  OpenFyOnline: {
    getMusicFolder: jest.fn(), readBackup: jest.fn(), writeBackup: jest.fn(), moveDownloads: jest.fn(),
    addListener: jest.fn(async () => ({ remove: jest.fn() })), updatePlayback: jest.fn(async () => undefined),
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

it('sends playback changes and seeks without a timer for position', () => {
  const audio = new Audio();
  const props = {
    audio: { current: audio }, track, playing: true, duration: 30, hasNext: true, hasPrevious: false,
    view: 'home' as const, goBack: jest.fn(), previous: jest.fn(), next: jest.fn(), seek: jest.fn(),
  };
  const { rerender } = renderHook(() => useMediaControls({ ...props }));
  const send = jest.mocked(OpenFyOnline.updatePlayback);
  send.mockClear();
  audio.currentTime = 3;
  audio.dispatchEvent(new Event('timeupdate'));
  rerender();
  expect(send).not.toHaveBeenCalled();
  audio.dispatchEvent(new Event('seeked'));
  expect(send).toHaveBeenCalledWith(expect.objectContaining({ position: 3, playing: true }));
});

it('skips the active file, debounces changes and flushes once on pagehide', async () => {
  const other = { ...track, id: 'b', videoId: 'video000002', audioFile: 'video000002.m4a' };
  const tracks = [track, other];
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

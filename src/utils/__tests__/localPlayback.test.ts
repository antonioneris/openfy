import { act, renderHook } from '@testing-library/react';
import type { Track } from '../../shared/types';
import { shuffledQueue, restartShuffle, shuffleRemaining, restoreOrder } from '../../features/queue/shuffle';
import { useSleepTimer } from '../../features/playback/useSleepTimer';
import { monthKey, recordListening, summarizeMonth, type History } from '../../features/home/monthly';
import { recentSearches, libraryGenres, matchesTrack } from '../../features/search/localSearch';
import { filterPlaylist, playlistRows, removeAddition } from '../../features/playlists/playlistOrder';
import { buildRadio, playlistSuggestions } from '../recommendations';

function track(id: string, artist = 'Grupo A', genre = 'Rock'): Track {
  return {
    id, title: 'Faixa ' + id, artist, genre, album: 'Disco', duration: 90,
    fileName: id + '.mp3', filePath: id + '.mp3', lastModified: 0, hasLrcFile: false,
  };
}

const tracks = [track('1'), track('2'), track('3', 'Grupo B', 'Jazz'), track('4', 'Grupo B')];

describe('local playback', () => {
  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  it('shuffles each occurrence once, preserving the current song and existing history', () => {
    jest.spyOn(Math, 'random').mockReturnValue(0);
    const fresh = shuffledQueue(tracks, 2, true);
    expect(fresh[0]).toBe(tracks[2]);
    expect(new Set(fresh)).toEqual(new Set(tracks));
    const mixed = shuffledQueue(tracks, 1, false);
    expect(mixed.slice(0, 2)).toEqual(tracks.slice(0, 2));
    expect(mixed.slice(2)).toEqual([tracks[3], tracks[2]]);
    expect(restartShuffle(fresh)[0]).not.toBe(fresh.at(-1));
    expect(tracks.map(item => item.id)).toEqual(['1', '2', '3', '4']);
  });

  it('includes unplayed tracks before the starting position when shuffle is enabled midway', () => {
    const mixed = shuffleRemaining(tracks, 2, 1);
    expect(mixed.slice(0, 2)).toEqual([tracks[1], tracks[2]]);
    expect(new Set(mixed)).toEqual(new Set(tracks));
    expect(restoreOrder(mixed, 1, tracks)).toEqual([tracks[1], tracks[2], tracks[0], tracks[3]]);
  });

  it('fades, cancels and expires using wall time after a background interruption', () => {
    jest.useFakeTimers({ now: 1000 });
    const audio = new Audio();
    const pause = jest.spyOn(audio, 'pause').mockImplementation(() => {});
    const { result } = renderHook(() => useSleepTimer({ current: audio }, 0.8));
    act(() => result.current.start(6000));
    act(() => jest.advanceTimersByTime(2500));
    expect(audio.volume).toBeCloseTo(0.4);
    act(() => result.current.start(null));
    expect(audio.volume).toBe(0.8);
    act(() => result.current.start(12000));
    act(() => {
      jest.setSystemTime(15000);
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(pause).toHaveBeenCalledTimes(1);
    expect(result.current.timer).toBeNull();
    expect(audio.volume).toBe(0.8);
  });

  it('stops at the end of the song before repeat or autoplay', () => {
    const audio = new Audio();
    const pause = jest.spyOn(audio, 'pause').mockImplementation(() => {});
    const { result } = renderHook(() => useSleepTimer({ current: audio }, 0.6));
    act(() => result.current.start('end'));
    act(() => { expect(result.current.onEnded()).toBe(true); });
    expect(result.current.onEnded()).toBe(false);
    expect(pause).toHaveBeenCalledTimes(1);
    expect(audio.volume).toBe(0.6);
  });

  it('aggregates plays and listening time, retaining only the latest twelve months', () => {
    let history: History = {};
    for (let i = 0; i < 13; i++) {
      history = recordListening(history, monthKey(new Date(2025, i, 1)), { id: '1', plays: 1, seconds: 30 });
    }
    expect(Object.keys(history)).toHaveLength(12);
    expect(history['2025-01']).toBeUndefined();
    history = recordListening(history, '2026-01', { id: '1', plays: 1, seconds: 30 });
    history = recordListening(history, '2026-01', { id: '2', plays: 3, seconds: 90 });
    history = recordListening(history, '2026-01', { id: '2', plays: 0, seconds: 30 });
    const summary = summarizeMonth(history['2026-01'], tracks);
    expect(summary).toMatchObject({ plays: 5, minutes: 3, artist: 'Grupo A', genre: 'Rock' });
    expect(summary.top.map(item => item.track.id)).toEqual(['2', '1']);
  });

  it('keeps the ten most recent distinct searches and groups local genres', () => {
    const searches = Array.from({ length: 10 }, (_, i) => String(i));
    expect(recentSearches(searches, ' Rock ')).toEqual(['Rock', ...searches.slice(0, 9)]);
    expect(recentSearches(['Rock', 'Jazz'], 'rock')).toEqual(['rock', 'Jazz']);
    expect(libraryGenres([...tracks, track('5', 'Grupo C', 'rock, Samba')])).toEqual(['Jazz', 'rock', 'Samba']);
    expect(matchesTrack(tracks[0], 'ROCK')).toBe(true);
  });

  it('orders newly added copies separately from older entries without timestamps', () => {
    const rows = playlistRows(['1', 'missing', '2', '1'], tracks, [{ id: '1', addedAt: 100 }]);
    expect(filterPlaylist(rows, '', 'recent').map(row => row.index)).toEqual([3, 0, 2]);
    expect(filterPlaylist(rows, 'faixa 1', 'own').map(row => row.index)).toEqual([0, 3]);
    expect(filterPlaylist(rows, '', 'title').map(row => row.index)).toEqual([0, 3, 2]);
    const dates = [{ id: '1', addedAt: 100 }];
    expect(removeAddition(dates, ['1', '2', '1'], 0)).toEqual(dates);
    expect(removeAddition(dates, ['1', '2', '1'], 2)).toEqual([]);
  });

  it('builds offline radio and suggests related songs outside the playlist', () => {
    const radio = buildRadio(tracks, tracks[0]);
    expect(radio.map(item => item.id)).toEqual(['1', '2', '4', '3']);
    expect(buildRadio(tracks, tracks[0], true)[0].id).toBe('2');
    expect(playlistSuggestions(tracks, [tracks[0]]).map(item => item.id)).toEqual(['2', '4', '3']);
  });
});

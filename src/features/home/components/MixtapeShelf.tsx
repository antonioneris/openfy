import { useMemo, useState } from 'react';
import { Play } from 'lucide-react';
import type { Track } from '../../../shared/types';
import { Cover, HomeShelf } from './HomeShelf';
import styles from '../styles/HomeView.module.css';

interface Mix {
  name: string;
  description: string;
  ids: string[];
}

function sample(tracks: Track[], count = 20) {
  return tracks.map(track => ({ track, order: Math.random() }))
    .sort((a, b) => a.order - b.order)
    .slice(0, count).map(({ track }) => track.id);
}

function makeMixes(tracks: Track[]): Mix[] {
  const popular = [...tracks].sort((a, b) => (b.playCount || 0) - (a.playCount || 0)).slice(0, 15);
  const favorites = tracks.filter(track => track.isFavorite);
  const unheard = tracks.filter(track => !track.playCount);
  const mixes = [
    {
      name: 'Minha Supermix',
      description: 'Favoritas e mais ouvidas',
      ids: [...new Set([...favorites, ...popular])].slice(0, 30).map(track => track.id),
    },
    { name: 'Mix Descobertas', description: 'Músicas que você ouviu pouco', ids: sample(unheard.length ? unheard : tracks) },
  ];
  const add = (name: string, description: string, matches: Track[]) => {
    if (matches.length >= 3) mixes.push({ name, description, ids: sample(matches) });
  };
  add('Mix Energético', 'Para ganhar energia', tracks.filter(track =>
    /rock|metal|pop|dance|electronic|grunge|industrial|punk|alternative/i.test(track.genre || '')));
  add('Mix Relax', 'Para relaxar ou se concentrar', tracks.filter(track =>
    /acoustic|jazz|classical|folk|blues|chill|ambient|soft|indie|soul/i.test(track.genre || '')));

  const genres = new Map<string, Track[]>();
  const decades = new Map<number, Track[]>();
  for (const track of tracks) {
    for (const part of (track.genre || '').split(',')) {
      const genre = part.trim();
      if (!genre) continue;
      if (!genres.has(genre)) genres.set(genre, []);
      genres.get(genre)!.push(track);
    }
    if (track.year && track.year > 1900) {
      const decade = Math.floor(track.year / 10) * 10;
      if (!decades.has(decade)) decades.set(decade, []);
      decades.get(decade)!.push(track);
    }
  }
  const top = [...genres].sort((a, b) => b[1].length - a[1].length)[0];
  if (top) add(`Mix de ${top[0]}`, 'Seu gênero favorito', top[1]);
  for (const [year, group] of [...decades].sort(([a], [b]) => a - b)) {
    add(`Mix Anos ${String(year).slice(-2)}`, `Músicas da década de ${year}`, group);
  }
  for (let number = 1; mixes.length < 6; number++) {
    mixes.push({ name: `Minha Mix 0${number}`, description: 'Uma seleção da sua biblioteca', ids: sample(tracks, 15) });
  }
  return mixes.slice(0, 6);
}

function getMixes(tracks: Track[], refresh: boolean) {
  const key = 'openfy.home.mixes';
  try {
    const saved = JSON.parse(localStorage.getItem(key) || 'null');
    const ids = new Set(tracks.map(track => track.id));
    if (!refresh && saved && Date.now() - saved.time < 86400000 && Array.isArray(saved.mixes)
      && saved.mixes.length >= 2 && saved.mixes.every((mix: Mix) => Array.isArray(mix.ids)
        && mix.ids.some(id => ids.has(id)))) {
      return saved.mixes as Mix[];
    }
  } catch {
    // Storage may be unavailable.
  }
  const mixes = makeMixes(tracks);
  try {
    localStorage.setItem(key, JSON.stringify({ time: Date.now(), mixes }));
  } catch {
    // The mixes are still available for this visit.
  }
  return mixes;
}

export function MixtapeShelf({ tracks, refresh, playTrack }: {
  tracks: Track[];
  refresh: number;
  playTrack: (track: Track, queue: Track[]) => void;
}) {
  const [mixes] = useState(() => getMixes(tracks, refresh > 0));
  const byId = useMemo(() => new Map(tracks.map(track => [track.id, track])), [tracks]);
  return (
    <HomeShelf title="Mixtapes criadas para você" reason="Seleções da sua biblioteca" action={null}>
      {mixes.map(mix => {
        const songs = mix.ids.map(id => byId.get(id)).filter((track): track is Track => !!track);
        if (!songs.length) return null;
        const covers = [...new Set(songs.map(track => track.coverArt).filter(Boolean))];
        return (
          <button key={mix.name} className={styles.song} title={`Tocar ${mix.name}`}
            onClick={() => playTrack(songs[0], songs)}>
            <span className={styles.cardImgContainer}>
              {covers.length >= 4 ? (
                <span className={styles.mixtapeCoverGrid}>
                  {covers.slice(0, 4).map(cover => (
                    <img key={cover} src={cover} className={styles.mixtapeCoverGridItem} alt="" />
                  ))}
                </span>
              ) : <Cover kind="playlist" src={covers[0]} />}
              <span className={styles.cardPlayBtn}><Play size={20} fill="currentColor" /></span>
            </span>
            <strong>{mix.name}</strong>
            <span>{mix.description}</span>
          </button>
        );
      })}
    </HomeShelf>
  );
}

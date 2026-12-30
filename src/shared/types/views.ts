export type ActiveView = 'home' | 'search' | 'lyrics' | 'album' | 'artist' | 'liked' | 'month' | 'playlist' | 'fullscreen' | 'settings' | 'queue' | 'library' | 'downloads';

export interface ViewParams {
  id?: string;
  name?: string;
  artist?: string;
  coverUrl?: string;
  source?: 'local' | 'youtube' | 'spotify';
  tracks?: any[];
  year?: number;
}

import React from 'react';
import { useMediaLibrary } from '../../context/MediaLibraryContext';
import { MonthView } from '../../features/home/components/MonthView';
import { HomeView } from '../../features/home/components/HomeView';
import { AlbumView } from '../../features/albums/components/AlbumView';
import { ArtistView } from '../../features/artists/components/ArtistView';
import { SearchView } from '../../features/search/components/SearchView';
import { LyricsView } from '../../features/lyrics/components/LyricsView';
import { PlaylistView } from '../../features/playlists/components/PlaylistView';
import { FullscreenView } from '../../features/fullscreen/components/FullscreenView';
import { SettingsView } from '../../features/settings/components/SettingsView';
import { QueueView } from '../../features/queue/components/QueueView';
import { LibraryView } from '../../features/library/components/LibraryView';
import { DownloadsView } from '../../features/downloads/components/DownloadsView';
import { CollectionView } from '../../features/downloads/components/CollectionView';
import { getOnlineServices } from '../../services/online';
import { ActivityBar } from '../../features/downloads/components/ActivityBar';

export const MainContent: React.FC = () => {
  const { currentView, viewParams } = useMediaLibrary();

  if (currentView === 'fullscreen') {
    return <FullscreenView />;
  }

  const renderActiveView = () => {
    // The phone app opens online albums and playlists from its own plugin.
    if ((currentView === 'album' || currentView === 'playlist') && viewParams.source === 'youtube'
      && getOnlineServices().getCollection) {
      return <CollectionView key={viewParams.id} />;
    }
    switch (currentView) {
      case 'month':
        return <MonthView />;
      case 'liked':
      case 'home':
        return <HomeView />;
      case 'album':
        return <AlbumView />;
      case 'artist':
        return <ArtistView />;
      case 'search':
        return <SearchView />;
      case 'lyrics':
        return <LyricsView />;
      case 'playlist':
        return <PlaylistView key={viewParams.id} />;
      case 'settings':
        return <SettingsView />;
      case 'queue':
        return <QueueView />;
      case 'library':
        return <LibraryView />;
      case 'downloads':
        return <DownloadsView />;
      default:
        return <HomeView />;
    }
  };

  return (
    <main className="main-view" data-view={currentView}>
      {/* Dynamic gradient background */}
      {currentView !== 'lyrics' && <div className="main-header-gradient" />}
      
      <ActivityBar />

      {/* Content wrapper */}
      <div className="main-content-inner" style={{ flexGrow: 1, display: 'flex', flexDirection: 'column' }}>
        {renderActiveView()}
      </div>


    </main>
  );
};

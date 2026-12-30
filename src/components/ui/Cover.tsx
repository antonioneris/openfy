import { useState } from 'react';
import { Disc, ListMusic, Music, User } from 'lucide-react';

const icons = { track: Music, album: Disc, playlist: ListMusic, artist: User };

export function Cover({ src, kind = 'track', className = '', alt = '', onClick }: {
  src?: string;
  kind?: keyof typeof icons;
  className?: string;
  alt?: string;
  onClick?: () => void;
}) {
  const [failed, setFailed] = useState<string>();
  const Icon = icons[kind];
  if (src && failed !== src) {
    return <img className={className} src={src} alt={alt} onClick={onClick} onError={() => setFailed(src)} />;
  }
  return (
    <span className={className} onClick={onClick} aria-hidden="true"
      style={{ display: 'grid', placeItems: 'center', background: '#282828', color: '#999' }}>
      <Icon width="40%" height="40%" strokeWidth={1.5} />
    </span>
  );
}

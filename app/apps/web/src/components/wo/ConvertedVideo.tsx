/* A phone clip (.3gp) that plays: converted when it is opened, see
 * lib/videoConvert.ts. `onDemand` waits for a click (a conversation may hold
 * several). When it cannot be converted, the file itself is still one click
 * away. */

import { useEffect, useState } from 'react';
import { playableVideoUrl } from '../../lib/videoConvert';
import { Icon } from '../Icon';

export function ConvertedVideo({
  url,
  name,
  className,
  onDemand = false,
}: {
  url: string;
  name: string;
  className?: string;
  onDemand?: boolean;
}) {
  const [asked, setAsked] = useState(!onDemand);
  const [src, setSrc] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!asked) return;
    let live = true;
    playableVideoUrl(url).then(
      (u) => live && setSrc(u),
      () => live && setFailed(true),
    );
    return () => {
      live = false;
    };
  }, [asked, url]);

  if (src) return <video className={className} src={src} controls autoPlay={onDemand} preload="metadata" aria-label={name} />;
  if (failed) {
    return (
      <span className="cvid-note" role="alert">
        This video could not be played here.
        <a href={url} target="_blank" rel="noreferrer">
          Download {name}
        </a>
      </span>
    );
  }
  if (!asked) {
    return (
      <button type="button" className="btn btn-sm" onClick={() => setAsked(true)} title={name}>
        <Icon name="clip" size={12} /> Play video
      </button>
    );
  }
  return (
    <span className="cvid-note" role="status">
      Preparing the video…
    </span>
  );
}

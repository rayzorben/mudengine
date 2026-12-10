/**
 * A living portrait's idle loop (todo 20261209-1200-01), played muted and
 * looping over the picture it was made from, which is its poster.
 * `.gv-portrait-loop` lays it on the picture's box and holds it still where
 * motion is unwelcome. The viewer and the Self card's drawing both play it.
 */
import { memo, type CSSProperties } from 'react';

function PortraitLoop({
  src,
  poster,
  className,
  style
}: {
  src: string;
  poster: string;
  /** Drawn as the picture under it is, where that one has a look of its own. */
  className?: string;
  /** Placed as the picture under it is, where that one moves. */
  style?: CSSProperties;
}) {
  return (
    <video
      aria-hidden="true"
      autoPlay
      className={className === undefined ? 'gv-portrait-loop' : `${className} gv-portrait-loop`}
      disablePictureInPicture
      loop
      muted
      playsInline
      poster={poster}
      src={src}
      style={style}
    />
  );
}

export default memo(PortraitLoop);

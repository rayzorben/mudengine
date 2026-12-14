/**
 * A living portrait's idle loop (todo 20261209-1200-01), played muted and
 * looping over the picture it was made from, which is its poster.
 * `.gv-portrait-loop` lays it on the picture's box and holds it still where
 * motion is unwelcome. The viewer and the Self card's drawing both play it.
 *
 * The character's own swing or cast (`action`, todo 20261212-0111-01) plays
 * its clip once in a second video over the loop, the still its poster: each
 * clip starts and ends in the loop's pose, so it cuts in at any frame, and the
 * loop starts again from its first when the clip ends. An action while a clip
 * plays is let go, and one already in the view when this mounts is old. Where
 * motion is unwelcome the loop is hidden, and no clip plays.
 */
import { memo, useEffect, useRef, useState, type CSSProperties } from 'react';

import type { PortraitLiving } from '@shared/portrait';
import { viewOf } from '../../lib/dom';
import { motionReduced } from '../../lib/motion';

function PortraitLoop({
  loop,
  living,
  poster,
  className,
  style
}: {
  /** The idle loop. */
  loop: string;
  /** Its attack and cast clips, and the newest action. */
  living: PortraitLiving;
  poster: string;
  /** Drawn as the picture under it is, where that one has a look of its own. */
  className?: string;
  /** Placed as the picture under it is, where that one moves. */
  style?: CSSProperties;
}) {
  const { action } = living;
  const idle = useRef<HTMLVideoElement>(null);
  // Read when an action comes; a clip made later plays at the next action.
  const clips = useRef(living);
  clips.current = living;
  const told = useRef(action?.n ?? 0);
  const [clip, setClip] = useState<string | null>(null);
  const playing = useRef(false);
  playing.current = clip !== null;

  useEffect(() => {
    if (action === null || action.n <= told.current) return;
    told.current = action.n;
    const src = clips.current[action.kind];
    const node = idle.current;
    if (src === null || playing.current || (node !== null && motionReduced(viewOf(node)))) return;
    node?.pause();
    setClip(src);
  }, [action]);

  // A new loop is another portrait's: a clip of the one before is not finished over it.
  useEffect(() => setClip(null), [loop]);

  const resume = (): void => {
    setClip(null);
    const video = idle.current;
    if (video === null) return;
    video.currentTime = 0;
    void video.play().catch(() => undefined);
  };
  const named = className === undefined ? 'gv-portrait-loop' : `${className} gv-portrait-loop`;
  return (
    <>
      <video
        aria-hidden="true"
        autoPlay
        className={named}
        disablePictureInPicture
        loop
        muted
        playsInline
        poster={poster}
        ref={idle}
        src={loop}
        style={style}
      />
      {clip !== null && (
        <video
          aria-hidden="true"
          autoPlay
          className={named}
          data-clip=""
          disablePictureInPicture
          muted
          onEnded={resume}
          onError={resume}
          playsInline
          poster={poster}
          src={clip}
          style={style}
        />
      )}
    </>
  );
}

export default memo(PortraitLoop);

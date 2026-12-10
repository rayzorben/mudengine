/**
 * The room's idle loop on the arena (todo 20261209-1800-01): a muted, looping
 * video made in the canvas's own document, so it plays on the clock of the
 * window the arena is drawn in (`GameWindow` has its own). Hidden beside the
 * canvas, since a video not on the page may never present a frame. The canvas
 * is redrawn once per frame it shows; under reduced motion it is not played and
 * the still stays. Until the loop plays, and as soon as the room changes, the
 * still is drawn.
 */
import { useEffect, type MutableRefObject, type RefObject } from 'react';

import { documentOf, viewOf } from '../lib/dom';
import { motionReduced } from '../lib/motion';

/** Plays `loop` beside `canvas`; `playing` holds the video while it plays, else null. */
export function useRoomLoop(
  canvas: RefObject<HTMLCanvasElement | null>,
  playing: MutableRefObject<HTMLVideoElement | null>,
  loop: string | null,
  redraw: () => void
): void {
  useEffect(() => {
    const node = canvas.current;
    if (loop === null || node === null || motionReduced(viewOf(node))) return;
    const video = documentOf(node).createElement('video');
    video.className = 'gv-room-loop';
    video.muted = true;
    video.loop = true;
    video.playsInline = true;
    video.setAttribute('aria-hidden', 'true');
    video.src = loop;
    node.after(video);
    let live = true;
    let handle: number | null = null;
    const shown = (): void => {
      redraw();
      handle = video.requestVideoFrameCallback(shown);
    };
    video.play().then(
      () => {
        if (!live) return;
        playing.current = video;
        handle = video.requestVideoFrameCallback(shown);
      },
      (error: unknown) =>
        console.warn(`room loop: it did not play, the still stays: ${String(error)}`)
    );
    return () => {
      live = false;
      // The still is drawn again first, then the decoder let go.
      if (playing.current === video) playing.current = null;
      if (handle !== null) video.cancelVideoFrameCallback(handle);
      redraw();
      video.pause();
      video.removeAttribute('src');
      video.load();
      video.remove();
    };
  }, [canvas, playing, loop, redraw]);
}

/**
 * The room's idle loop on the arena (todo 20261209-1800-01): made in the
 * canvas's own document, drawn in the still's place once it plays, redrawn per
 * frame, held still under reduced motion, and let go when the room changes.
 */
import { createElement, type MutableRefObject } from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it } from 'vitest';

import { useRoomLoop } from '../useRoomLoop';
import { mount, type Mount } from './mount';

/** The parts of a video the hook touches, answering as Chromium does. */
class FakeVideo {
  className = '';
  muted = false;
  loop = false;
  playsInline = false;
  src = '';
  paused = true;
  removed = false;
  frame: (() => void) | null = null;
  setAttribute(): void {}
  removeAttribute(name: string): void {
    if (name === 'src') this.src = '';
  }
  load(): void {}
  remove(): void {
    this.removed = true;
  }
  pause(): void {
    this.paused = true;
  }
  play(): Promise<void> {
    this.paused = false;
    return Promise.resolve();
  }
  requestVideoFrameCallback(shown: () => void): number {
    this.frame = shown;
    return 1;
  }
  cancelVideoFrameCallback(): void {
    this.frame = null;
  }
}

function canvasIn(reduced: boolean) {
  const made: FakeVideo[] = [];
  const placed: FakeVideo[] = [];
  const view = { matchMedia: () => ({ matches: reduced }) };
  const doc = {
    defaultView: view,
    createElement: () => {
      const video = new FakeVideo();
      made.push(video);
      return video;
    }
  };
  const canvas = { ownerDocument: doc, after: (video: FakeVideo) => placed.push(video) };
  return { canvas: { current: canvas as unknown as HTMLCanvasElement }, made, placed };
}

function Probe(props: {
  canvas: { current: HTMLCanvasElement | null };
  playing: MutableRefObject<HTMLVideoElement | null>;
  loop: string | null;
  redraw: () => void;
}): null {
  useRoomLoop(props.canvas, props.playing, props.loop, props.redraw);
  return null;
}

describe('the room’s idle loop on the arena', () => {
  let probe: Mount;
  afterEach(() => probe.unmount());

  it('plays in the canvas’s document, is drawn once it plays, and redraws per frame', async () => {
    probe = mount();
    const { canvas, made, placed } = canvasIn(false);
    const playing: MutableRefObject<HTMLVideoElement | null> = { current: null };
    let redraws = 0;
    const redraw = (): void => void redraws++;
    probe.render(
      createElement(Probe, { canvas, playing, loop: 'data:video/mp4;base64,AA', redraw })
    );
    await act(async () => {});
    const video = made[0]!;
    expect(placed).toEqual([video]);
    expect([video.muted, video.loop, video.paused]).toEqual([true, true, false]);
    expect(playing.current).toBe(video);
    const before = redraws;
    video.frame!();
    expect(redraws).toBe(before + 1);

    // Another room: the still is drawn again and the video let go.
    probe.render(createElement(Probe, { canvas, playing, loop: null, redraw }));
    expect(playing.current).toBeNull();
    expect([video.paused, video.src, video.removed, video.frame]).toEqual([true, '', true, null]);
    expect(redraws).toBe(before + 2);
  });

  it('plays nothing when the window asks for reduced motion', async () => {
    probe = mount();
    const { canvas, made } = canvasIn(true);
    const playing: MutableRefObject<HTMLVideoElement | null> = { current: null };
    probe.render(
      createElement(Probe, { canvas, playing, loop: 'data:video/mp4;base64,AA', redraw: () => {} })
    );
    await act(async () => {});
    expect(made).toEqual([]);
    expect(playing.current).toBeNull();
  });
});

/**
 * The drawn portrait in the viewer's fixed box, zoomed and panned
 * (`usePortraitZoom`) and leaning after the pointer (`usePortraitLean`). The
 * depth is three layers: a blurred copy behind that slides against the lean,
 * the picture with a shadow cast from its lifted side, and a glare where the
 * light hits. A living portrait's idle loop (todo 20261209-1200-01) plays
 * over the picture, its first frame the picture itself, so the zoom still
 * measures the picture beneath and the loop moves with it.
 */
import type { CSSProperties, PointerEvent, RefObject } from 'react';

import type { PortraitLiving } from '@shared/portrait';

import { usePortraitLean } from '../../hooks/usePortraitLean';
import type { PortraitZoomGestures } from '../../hooks/usePortraitZoom';
import PortraitLoop from './PortraitLoop';

export default function PortraitStage({
  src,
  living,
  name,
  zoom,
  stage,
  picture
}: {
  src: string;
  /** The idle loop, null until it is made, and the clips played over it. */
  living: PortraitLiving;
  name: string;
  zoom: PortraitZoomGestures;
  stage(node: HTMLDivElement | null): void;
  picture: RefObject<HTMLImageElement>;
}) {
  const lean = usePortraitLean();
  const { view } = zoom;
  const { loop } = living;
  const placed: CSSProperties = {
    transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})`
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>): void => {
    zoom.onPointerMove(event);
    lean.onPointerMove(event);
  };
  return (
    <div
      className="gv-portrait-stage"
      data-zoomed={view.scale > 1 ? 'true' : undefined}
      onDoubleClick={zoom.onDoubleClick}
      onPointerCancel={zoom.onPointerUp}
      onPointerDown={zoom.onPointerDown}
      onPointerLeave={lean.onPointerLeave}
      onPointerMove={onPointerMove}
      onPointerUp={zoom.onPointerUp}
      ref={stage}
    >
      <img alt="" aria-hidden="true" className="gv-portrait-depth" draggable={false} src={src} />
      <div className="gv-portrait-lean">
        <img
          alt={name}
          className="gv-portrait-picture"
          draggable={false}
          ref={picture}
          src={src}
          style={placed}
        />
        {loop !== null && (
          <PortraitLoop
            className="gv-portrait-picture"
            living={living}
            loop={loop}
            poster={src}
            style={placed}
          />
        )}
        <span aria-hidden="true" className="gv-portrait-glare" />
      </div>
    </div>
  );
}

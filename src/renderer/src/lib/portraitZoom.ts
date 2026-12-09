/**
 * The drawn portrait's zoom and pan inside its fixed box (Ray, 2026-12-08:
 * zoom in to just the face, the box keeping its size). Pure, so
 * `usePortraitZoom` and the tests share it; the numbers are the caller's
 * (`tuning().portrait*`). Points are pixels from the box's centre; the pan is
 * where the picture's centre sits from there.
 */

export interface PortraitView {
  /** 1 is the whole picture fitted to the box. */
  readonly scale: number;
  readonly x: number;
  readonly y: number;
}

export interface Size {
  readonly width: number;
  readonly height: number;
}

export interface Offset {
  readonly x: number;
  readonly y: number;
}

/** The whole picture, fitted and centred. */
export const WHOLE: PortraitView = { scale: 1, x: 0, y: 0 };

/** The picture's size drawn whole in the box (`object-fit: contain`). */
export function fitted(natural: Size, box: Size): Size {
  if (natural.width <= 0 || natural.height <= 0) return box;
  const ratio = Math.min(box.width / natural.width, box.height / natural.height);
  return { width: natural.width * ratio, height: natural.height * ratio };
}

/**
 * The view with its pan kept so the picture never leaves a gap it could
 * cover: on an axis where the zoomed picture is wider than the box its edge
 * stays at or past the box's edge, and where it is narrower it stays centred.
 */
export function within(view: PortraitView, box: Size, picture: Size): PortraitView {
  const reachX = Math.max(0, (picture.width * view.scale - box.width) / 2);
  const reachY = Math.max(0, (picture.height * view.scale - box.height) / 2);
  const x = Math.max(-reachX, Math.min(reachX, view.x));
  const y = Math.max(-reachY, Math.min(reachY, view.y));
  if (x === view.x && y === view.y) return view;
  return { scale: view.scale, x, y };
}

/**
 * The view after zooming by `factor` about `at`, no closer than `most`: the
 * part of the face under the pointer stays under it. The same view back, by
 * reference, at a bound.
 */
export function zoomedAt(
  view: PortraitView,
  at: Offset,
  factor: number,
  most: number,
  box: Size,
  picture: Size
): PortraitView {
  const scale = Math.max(1, Math.min(most, view.scale * factor));
  if (!Number.isFinite(scale) || scale === view.scale) return view;
  const keep = scale / view.scale;
  return within(
    { scale, x: at.x - keep * (at.x - view.x), y: at.y - keep * (at.y - view.y) },
    box,
    picture
  );
}

/** The factor one step asks for: `by` 1 is in, -1 out. */
export const stepZoom = (by: 1 | -1, stepPercent: number): number =>
  Math.pow(1 + Math.max(0, stepPercent) / 100, by);

/** A double click: whole goes to `closeUp` about the pointer, anything closer goes back to whole. */
export function toggledAt(
  view: PortraitView,
  at: Offset,
  closeUp: number,
  box: Size,
  picture: Size
): PortraitView {
  if (view.scale > 1) return WHOLE;
  return zoomedAt(view, at, closeUp, closeUp, box, picture);
}

/** The view after a drag of `(dx, dy)` from `start`, stated from the start so a long drag cannot drift. */
export const dragged = (
  start: PortraitView,
  dx: number,
  dy: number,
  box: Size,
  picture: Size
): PortraitView => within({ scale: start.scale, x: start.x + dx, y: start.y + dy }, box, picture);

export const isWhole = (view: PortraitView): boolean => view.scale === 1;

export const canZoom = (view: PortraitView, by: 1 | -1, most: number): boolean =>
  by === 1 ? view.scale < most : view.scale > 1;

/** The view as a percentage for the bar, rounded to a whole number. */
export const percentOf = (view: PortraitView): number => Math.round(view.scale * 100);

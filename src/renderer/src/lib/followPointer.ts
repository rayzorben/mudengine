/**
 * One press followed to its release, in the window it was pressed in, for a
 * game view piece or its console being moved (`HudPiece`, `useConsoleGrab`).
 * The pointer goes on reporting past the window's edge while its button is
 * held, so a release out there is read from the release itself.
 */
import { isElement, viewOf } from './dom';

/** What a press acts on instead of moving what it is in. */
const CONTROLS =
  'button, input, select, textarea, a, label, canvas, [role="button"], [role="slider"], [contenteditable]';

/** Whether a press here takes hold of the piece: the main button, on no control. */
export function takesHold(event: { button: number; target: EventTarget | null }): boolean {
  return event.button === 0 && isElement(event.target) && event.target.closest(CONTROLS) === null;
}

export interface Followed {
  /** The pointer is past the slop: it moved this far from where it was pressed. */
  moved(dx: number, dy: number): void;
  /** Released after moving past the slop. */
  dropped(dx: number, dy: number, release: PointerEvent): void;
  /** Released within the slop: a press, not a drag. */
  pressed?(): void;
  /** The browser took the pointer away mid-drag: nothing is dropped. */
  cancelled?(): void;
}

/**
 * Follows the press from `start` until its release or cancel. Returns what
 * stops following, for an owner that goes first. A drag's release swallows
 * the click that follows it, so nothing under the pointer is pressed too.
 */
export function followPointer(
  start: { clientX: number; clientY: number; target: EventTarget | null },
  slop: number,
  ends: Followed
): () => void {
  const view = viewOf(isElement(start.target) ? start.target : null);
  let live = false;
  const offset = (event: PointerEvent): [number, number] => [
    event.clientX - start.clientX,
    event.clientY - start.clientY
  ];
  const move = (event: PointerEvent): void => {
    const [dx, dy] = offset(event);
    if (!live && Math.abs(dx) <= slop && Math.abs(dy) <= slop) return;
    live = true;
    ends.moved(dx, dy);
  };
  const stop = (): void => {
    view.removeEventListener('pointermove', move);
    view.removeEventListener('pointerup', up);
    view.removeEventListener('pointercancel', cancel);
  };
  const cancel = (): void => {
    stop();
    ends.cancelled?.();
  };
  const up = (event: PointerEvent): void => {
    stop();
    if (!live) {
      ends.pressed?.();
      return;
    }
    const swallow = (click: MouseEvent): void => {
      click.stopPropagation();
      click.preventDefault();
    };
    view.addEventListener('click', swallow, { capture: true, once: true });
    // The click comes in the same task as the release, if at all.
    view.setTimeout(() => view.removeEventListener('click', swallow, { capture: true }));
    const [dx, dy] = offset(event);
    ends.dropped(dx, dy, event);
  };
  view.addEventListener('pointermove', move);
  view.addEventListener('pointerup', up);
  view.addEventListener('pointercancel', cancel);
  return stop;
}

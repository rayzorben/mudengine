/**
 * A field's sentence over the window, for as long as it is drawn: above the
 * field, where the field's own list opens below. Over the window because the
 * panel the field sits in scrolls and would cut it off. A scroll that moves
 * the field leaves the sentence behind, so its owner is told to put it away.
 */
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';

import { useOverlayRoot } from '../hooks/useOverlayRoot';
import { viewOf } from '../lib/dom';
import { sizeOf, viewportNow } from '../lib/measure';
import { bubblePosition } from '../lib/menu';
import { scrollMovesAnchor } from '../lib/popover';

export default function FieldBubble({
  anchor,
  children,
  onLeft
}: {
  anchor: RefObject<HTMLElement>;
  children: string;
  /** The field has moved from under it. */
  onLeft(): void;
}): React.JSX.Element {
  const [at, setAt] = useState({ top: 0, left: 0 });
  const bubble = useRef<HTMLSpanElement>(null);
  const root = useOverlayRoot();

  useLayoutEffect(() => {
    if (anchor.current === null || bubble.current === null) return;
    setAt(
      bubblePosition(
        anchor.current.getBoundingClientRect(),
        sizeOf(bubble.current),
        viewportNow(root)
      )
    );
  }, [anchor, root]);

  useEffect(() => {
    const view = viewOf(root);
    const scrolled = (event: Event): void => {
      if (scrollMovesAnchor(event.target, anchor.current)) onLeft();
    };
    view.addEventListener('scroll', scrolled, true);
    return () => view.removeEventListener('scroll', scrolled, true);
  }, [anchor, onLeft, root]);

  return createPortal(
    <span aria-hidden="true" className="hint-bubble mob-rule-bubble" ref={bubble} style={at}>
      {children}
    </span>,
    root
  );
}

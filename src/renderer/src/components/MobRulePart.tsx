/**
 * One field of a monster rule's tile, with the sentence that says what it
 * does: shown while the field is pointed at or holds the caret, in place of a
 * mark to press beside every field. The words are always in the page too, so a
 * field's `aria-describedby` has something to point at.
 */
import { useCallback, useRef, useState, type ReactNode } from 'react';

import FieldBubble from './FieldBubble';

export default function MobRulePart({
  part,
  hintId,
  hint,
  children
}: {
  /** Which field of its tile this is, for the stylesheet. */
  part: string;
  hintId: string;
  hint: string;
  children: ReactNode;
}): React.JSX.Element {
  const [pointed, setPointed] = useState(false);
  const [focused, setFocused] = useState(false);
  const wrap = useRef<HTMLSpanElement>(null);
  const close = useCallback(() => {
    setPointed(false);
    setFocused(false);
  }, []);
  return (
    <span
      className="mob-rule-part"
      data-part={part}
      onBlur={() => setFocused(false)}
      onFocus={() => setFocused(true)}
      onMouseEnter={() => setPointed(true)}
      onMouseLeave={() => setPointed(false)}
      ref={wrap}
    >
      {children}
      <span hidden id={hintId}>
        {hint}
      </span>
      {(pointed || focused) && (
        <FieldBubble anchor={wrap} onLeft={close}>
          {hint}
        </FieldBubble>
      )}
    </span>
  );
}

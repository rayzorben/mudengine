import { useEffect, useRef, type ReactNode } from 'react';

import { keepFocus } from '../lib/focus';

export interface AskPromptProps {
  /** What is being asked; a new one takes the caret again. */
  question: object;
  /** Names the dialog and its heading's id. */
  id: string;
  title: ReactNode;
  className?: string;
  /** The safe answer's label. */
  stay: string;
  onStay(): void;
  /** What the question is about. */
  children: ReactNode;
  /** The other answers' buttons, after the safe one. */
  actions: ReactNode;
}

/**
 * A question that opens over the window before a character does something.
 * The safe answer has the caret and is what Escape means: a key pressed to
 * make a dialog go away must not agree to it.
 */
export default function AskPrompt({
  question,
  id,
  title,
  className,
  stay,
  onStay,
  children,
  actions
}: AskPromptProps): React.JSX.Element {
  const safe = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    // After paint, so the surface exists to take it.
    const frame = window.requestAnimationFrame(() => safe.current?.focus());
    return () => window.cancelAnimationFrame(frame);
  }, [question]);

  return (
    <div className="palette-scrim ask-scrim" role="presentation">
      <div
        aria-labelledby={`${id}-title`}
        aria-modal="true"
        className={`surface reset-prompt${className === undefined ? '' : ` ${className}`}`}
        onKeyDown={(event) => {
          if (event.key !== 'Escape') return;
          event.preventDefault();
          onStay();
        }}
        role="dialog"
      >
        <h2 id={`${id}-title`}>{title}</h2>
        {children}
        <div className="reset-actions">
          <button
            className="quiet"
            onClick={onStay}
            onMouseDown={keepFocus}
            ref={safe}
            type="button"
          >
            {stay}
          </button>
          {actions}
        </div>
      </div>
    </div>
  );
}

import { useEffect, useId, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

import Icon from './Icon';
import { t } from '../lib/i18n';

export interface HuntDialogProps {
  title: string;
  /** Wide for a table beside a table: the gear sets. */
  wide?: boolean;
  onClose(): void;
  children: ReactNode;
}

/**
 * The shell of each of the hunting planner's dialogs: over the whole window,
 * the heading and the close glyph kept in place while the body scrolls.
 * Escape and a press on the scrim close it. It takes the caret, since every
 * one of them is typed into, and whoever opened it hands the caret back in
 * `onClose`. `data-owns-keys` keeps a bare Escape from the window's own keys,
 * and `data-panel-child` keeps a press here from putting away the slide-out
 * that opened it.
 */
export default function HuntDialog({ title, wide, onClose, children }: HuntDialogProps) {
  const id = useId();
  const close = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const frame = window.requestAnimationFrame(() => close.current?.focus());
    return () => window.cancelAnimationFrame(frame);
  }, []);
  return createPortal(
    <div
      className="palette-scrim hunt-scrim"
      data-panel-child
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      role="presentation"
    >
      <div
        aria-labelledby={id}
        aria-modal="true"
        className="surface hunt-dialog"
        data-owns-keys
        data-wide={wide === true ? 'true' : undefined}
        onKeyDown={(event) => {
          if (event.key !== 'Escape') return;
          event.preventDefault();
          event.stopPropagation();
          onClose();
        }}
        role="dialog"
      >
        <header className="hunt-dialog-head">
          <h2 id={id}>{title}</h2>
          <button
            aria-label={t('cards.chrome.close')}
            className="card-action card-close"
            onClick={onClose}
            ref={close}
            title={t('cards.chrome.close')}
            type="button"
          >
            <Icon name="close" />
          </button>
        </header>
        <div className="hunt-dialog-body">{children}</div>
      </div>
    </div>,
    document.body
  );
}

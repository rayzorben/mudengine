import { useEffect, useRef, useState } from 'react';

import { keepFocus } from '../lib/focus';
import { t } from '../lib/i18n';
import type { SaneOffer } from '@shared/saneDefaults';

export interface SaneDefaultsDialogProps {
  /** What the sane defaults would change for the character, or why there is nothing to show. */
  offer: SaneOffer;
  /** Why the last write was refused, if it was. */
  error: string | null;
  /** Writes the settings at these paths into the character's file. */
  onAdopt(paths: string[]): void;
  onClose(): void;
}

/** A setting's value as the options file would spell it, with the two that read as nothing named. */
function valueWord(value: unknown): string {
  if (typeof value === 'boolean') return value ? t('saneDefaults.on') : t('saneDefaults.off');
  if (Array.isArray(value)) return value.length > 0 ? value.join(', ') : t('saneDefaults.none');
  if (value === '' || value === undefined || value === null) return t('saneDefaults.blank');
  return String(value);
}

/** Why there is nothing to show, in words. */
function whyNot(why: Exclude<SaneOffer, { known: true }>['why']): string {
  switch (why) {
    case 'tree':
      return t('saneDefaults.noTree');
    case 'file':
      return t('saneDefaults.noFile');
    case 'sheet':
      return t('saneDefaults.noSheet');
    default: {
      const never: never = why;
      return never;
    }
  }
}

/**
 * Each setting the sane defaults would change, the value now beside the one
 * proposed, with a tick to keep it. Nothing is written until the player
 * presses the button, and Escape and Cancel write nothing.
 */
export default function SaneDefaultsDialog({
  offer,
  error,
  onAdopt,
  onClose
}: SaneDefaultsDialogProps): React.JSX.Element {
  const changes = offer.known ? offer.changes : [];
  const [left, setLeft] = useState<ReadonlySet<string>>(new Set());
  const cancel = useRef<HTMLButtonElement>(null);
  const kept = changes.map((change) => change.path).filter((path) => !left.has(path));

  useEffect(() => {
    // After paint, so the surface exists to take it. The button that writes nothing.
    const id = window.requestAnimationFrame(() => cancel.current?.focus());
    return () => window.cancelAnimationFrame(id);
  }, []);

  const toggle = (path: string): void =>
    setLeft((current) => {
      const next = new Set(current);
      if (!next.delete(path)) next.add(path);
      return next;
    });

  return (
    <div className="palette-scrim" role="presentation">
      <div
        aria-labelledby="sane-defaults-title"
        aria-modal="true"
        className="surface reset-prompt sane-defaults"
        onKeyDown={(event) => {
          if (event.key !== 'Escape') return;
          event.preventDefault();
          event.stopPropagation();
          onClose();
        }}
        role="dialog"
      >
        <h2 id="sane-defaults-title">
          {offer.known
            ? t('saneDefaults.title', {
                level: offer.level,
                race: offer.race,
                className: offer.className
              })
            : t('saneDefaults.titleUnknown')}
        </h2>
        {!offer.known ? (
          <p className="settings-warn">{whyNot(offer.why)}</p>
        ) : changes.length === 0 ? (
          <p className="settings-note">{t('saneDefaults.nothing')}</p>
        ) : (
          <>
            <p className="settings-note">{t('saneDefaults.note')}</p>
            <dl className="readout reset-diff sane-defaults-list">
              <dt className="group reset-head">{t('saneDefaults.setting')}</dt>
              <dd className="group reset-head">{t('saneDefaults.now')}</dd>
              <dd className="group reset-head">{t('saneDefaults.proposed')}</dd>
              {changes.map((change) => (
                <SaneRow
                  key={change.path}
                  kept={!left.has(change.path)}
                  now={valueWord(change.now)}
                  onToggle={() => toggle(change.path)}
                  path={change.path}
                  proposed={valueWord(change.proposed)}
                />
              ))}
            </dl>
          </>
        )}
        {error !== null && <p className="settings-warn">{error}</p>}
        <div className="reset-actions">
          <button
            className="quiet"
            onClick={onClose}
            onMouseDown={keepFocus}
            ref={cancel}
            type="button"
          >
            {t('saneDefaults.cancel')}
          </button>
          {kept.length > 0 && (
            <button
              className="primary"
              onClick={() => onAdopt(kept)}
              onMouseDown={keepFocus}
              type="button"
            >
              {t('saneDefaults.adopt')}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

/** One setting: its tick and path, the value now, the value proposed. */
function SaneRow({
  path,
  now,
  proposed,
  kept,
  onToggle
}: {
  path: string;
  now: string;
  proposed: string;
  kept: boolean;
  onToggle(): void;
}): React.JSX.Element {
  return (
    <>
      <dt>
        <label className="sane-defaults-pick">
          <input checked={kept} onChange={onToggle} type="checkbox" />
          <code>{path}</code>
        </label>
      </dt>
      <dd className={kept ? 'inert' : undefined}>{now}</dd>
      <dd className={kept ? undefined : 'inert'}>{proposed}</dd>
    </>
  );
}

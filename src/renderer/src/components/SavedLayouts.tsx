import { useMemo, useState, type FormEvent } from 'react';

import { errorMessage } from '@shared/values';

import Icon from './Icon';
import type { Closing } from './LayoutTile';
import type {
  LayoutFileOutcome,
  LayoutFilesApi,
  NamedLayout,
  NamedLayoutsApi
} from '../lib/cardLayouts';
import { LAYOUT_NAME_MAX, thumbnailOf } from '../lib/cardLayouts';
import { keepFocus } from '../lib/focus';
import { t } from '../lib/i18n';

export interface SavedLayoutsProps {
  named: NamedLayoutsApi;
  files: LayoutFilesApi;
  act: Closing;
}

/** What the last file action said, for the line at the foot of the section. */
type Said = { tone: 'ok' | 'error'; text: string } | null;

function said(outcome: LayoutFileOutcome | null): Said {
  if (outcome === null) return null;
  switch (outcome.kind) {
    case 'saved':
      return { tone: 'ok', text: t('cards.layouts.savedFile', { file: outcome.file }) };
    case 'loaded':
      return { tone: 'ok', text: t('cards.layouts.loaded', { layoutName: outcome.name }) };
    case 'refused':
      return { tone: 'error', text: outcome.error };
    default: {
      const never: never = outcome;
      return never;
    }
  }
}

/** A saved layout's rail drawn small, each placed card a box where it stands. */
function Thumbnail({ entry }: { entry: NamedLayout }) {
  const { cards } = useMemo(() => thumbnailOf(entry.layout), [entry.layout]);
  return (
    <span aria-hidden="true" className="layout-thumb">
      {cards.map(({ id, x, y, w, h }) => (
        <i
          data-card={id}
          key={id}
          style={{
            left: `${x * 100}%`,
            top: `${y * 100}%`,
            width: `${w * 100}%`,
            height: `${h * 100}%`
          }}
        />
      ))}
    </span>
  );
}

/**
 * The saved card layouts in the Layout panel: each drawn small, put back
 * with one click, saved to a file or deleted. Under them, a name and Save for
 * where the cards are now, and the layout to and from a file.
 */
export default function SavedLayouts({ named, files, act }: SavedLayoutsProps) {
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [line, setLine] = useState<Said>(null);

  const run = (work: () => Promise<LayoutFileOutcome | null>): void => {
    setBusy(true);
    setLine(null);
    work()
      .then((outcome) => setLine(said(outcome)))
      .catch((error: unknown) => setLine({ tone: 'error', text: errorMessage(error) }))
      .finally(() => setBusy(false));
  };

  const submit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    named.save(typed);
    setTyped('');
  };

  return (
    <section className="layout-section" data-section="saved">
      <h3>{t('cards.layouts.menuLabel')}</h3>
      {named.layouts.length === 0 && <p className="hint">{t('cards.layouts.none')}</p>}
      {named.layouts.length > 0 && (
        <div className="layout-saved">
          {named.layouts.map((entry) => {
            const shown = entry.name === named.shown;
            return (
              <div className="layout-saved-tile" data-layout={entry.name} key={entry.name}>
                <button
                  aria-pressed={shown}
                  className="layout-tile"
                  data-state={shown ? 'on' : 'off'}
                  onClick={act(() => named.apply(entry.name))}
                  onMouseDown={keepFocus}
                  title={
                    shown
                      ? t('cards.layouts.shownTooltip', { layoutName: entry.name })
                      : t('cards.layouts.applyTooltip', { layoutName: entry.name })
                  }
                  type="button"
                >
                  <Thumbnail entry={entry} />
                  <span className="layout-tile-label">{entry.name}</span>
                </button>
                <span className="layout-saved-acts">
                  <button
                    aria-label={t('cards.layouts.fileTooltip', { layoutName: entry.name })}
                    data-action="layout-file"
                    disabled={busy}
                    onClick={() => run(() => files.save(entry))}
                    onMouseDown={keepFocus}
                    title={t('cards.layouts.fileTooltip', { layoutName: entry.name })}
                    type="button"
                  >
                    <Icon name="download" />
                  </button>
                  <button
                    aria-label={t('cards.layouts.removeTooltip', { layoutName: entry.name })}
                    data-action="layout-remove"
                    onClick={() => named.remove(entry.name)}
                    onMouseDown={keepFocus}
                    title={t('cards.layouts.removeTooltip', { layoutName: entry.name })}
                    type="button"
                  >
                    <Icon name="trash" />
                  </button>
                </span>
              </div>
            );
          })}
        </div>
      )}

      <form className="layouts-save" onSubmit={submit}>
        <input
          aria-label={t('cards.layouts.nameLabel')}
          maxLength={LAYOUT_NAME_MAX}
          onChange={(event) => setTyped(event.currentTarget.value)}
          placeholder={t('cards.layouts.namePlaceholder')}
          spellCheck={false}
          type="text"
          value={typed}
        />
        <button
          className="quiet"
          data-action="layout-save"
          disabled={typed.trim().length === 0}
          title={t('cards.layouts.saveTooltip')}
          type="submit"
        >
          {t('cards.layouts.save')}
        </button>
      </form>

      <div className="layout-row">
        <button
          className="layout-action"
          data-action="layout-save-file"
          disabled={busy}
          onClick={() => run(() => files.saveShown(typed || (named.shown ?? '')))}
          onMouseDown={keepFocus}
          title={t('cards.layouts.saveFileTooltip')}
          type="button"
        >
          <Icon name="download" />
          <span>{t('cards.layouts.saveFile')}</span>
        </button>
        <button
          className="layout-action"
          data-action="layout-load-file"
          disabled={busy}
          onClick={() => run(files.load)}
          onMouseDown={keepFocus}
          title={t('cards.layouts.loadFileTooltip')}
          type="button"
        >
          <Icon name="folder" />
          <span>{t('cards.layouts.loadFile')}</span>
        </button>
      </div>

      {line !== null && (
        <p className="layouts-said" data-tone={line.tone} role="status">
          {line.text}
        </p>
      )}
    </section>
  );
}

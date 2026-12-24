/**
 * The command palette (Ray, 2026-12-24): the sections down the left with one
 * section's commands beside them, and a field that searches everything. A list
 * (themes aside, each run of commands differing only in a name) is one row
 * that opens its choices. It is the one dialog the caret goes to by a chord,
 * and it hands the caret back on the way out.
 * See `mudengine-ui` › `parts/input.md`, *A command nobody can find*.
 */
import { Fragment, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';

import ClearField from './ClearField';
import Icon from './Icon';
import PaletteRowItem from './PaletteRowItem';
import { useListNavigation } from '../hooks/useListNavigation';
import { usePaletteSearch } from '../hooks/usePaletteSearch';
import { keepFocus } from '../lib/focus';
import { t } from '../lib/i18n';
import {
  PALETTE_SECTIONS,
  type Command,
  type Found,
  type PaletteList
} from '../lib/paletteCommand';
import {
  foundRows,
  isCommand,
  listRows,
  LISTS,
  opensList,
  pageRows,
  PAGES,
  rowId,
  type PaletteBlock,
  type PalettePage,
  type PaletteRow
} from '../lib/paletteRows';

export interface CommandPaletteProps {
  open: boolean;
  commands: Command[];
  /** The pinned ids: `internal.yaml`'s and whatever was pinned or unpinned since (`usePinnedCommands`). */
  pinned: ReadonlySet<string>;
  /** Pin an unpinned command, or unpin a pinned one. */
  onTogglePin(id: string): void;
  /** What else the query reaches: rooms, monsters, items and spells, each block under its heading. */
  find?(query: string): Promise<Found[]>;
  /**
   * @param movesFocus Whether what closed the palette is taking focus itself.
   *   When false the parent returns it to the terminal.
   */
  onClose(movesFocus?: boolean): void;
}

export default function CommandPalette({
  open,
  commands,
  pinned,
  onTogglePin,
  onClose,
  find
}: CommandPaletteProps): React.JSX.Element | null {
  const [query, setQuery] = useState('');
  const [asked, setAsked] = useState<PalettePage>('pinned');
  const [list, setList] = useState<PaletteList | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const { found, failed, settled } = usePaletteSearch(open, query, find);

  useEffect(() => {
    if (!open) return;
    setQuery('');
    setAsked('pinned');
    setList(null);
    // Focus after paint so the opening transition does not eat the caret.
    const id = window.requestAnimationFrame(() => inputRef.current?.focus());
    return () => window.cancelAnimationFrame(id);
  }, [open]);

  const browsing = query.trim().length === 0;
  const pages = useMemo<PalettePage[]>(
    () => [
      // Nothing pinned, nothing to open on.
      ...(commands.some((command) => pinned.has(command.id)) ? (['pinned'] as const) : []),
      ...PALETTE_SECTIONS
    ],
    [commands, pinned]
  );
  const page = pages.includes(asked) ? asked : PALETTE_SECTIONS[0];

  const blocks = useMemo<PaletteBlock[]>(() => {
    if (!browsing) return foundRows(commands, pinned, query, found, settled);
    const rows = list === null ? pageRows(commands, page, pinned) : listRows(commands, list);
    return [{ key: list ?? page, label: null, rows }];
  }, [browsing, commands, pinned, query, found, settled, list, page]);

  /** The rows in the order Enter and the arrows walk them. */
  const rows = useMemo(() => blocks.flatMap((block) => block.rows), [blocks]);
  const order = useMemo(() => new Map(rows.map((row, index) => [row.id, index])), [rows]);

  const show = (next: PalettePage, opened: PaletteList | null = null): void => {
    setQuery('');
    setAsked(next);
    setList(opened);
  };

  const choose = (row: PaletteRow): void => {
    if (opensList(row)) {
      show(row.section, row.opens);
      return;
    }
    // The last query's room, still listed while this one is asked: choosing it would walk there.
    if (!isCommand(row) && !settled) return;
    onClose(row.movesFocus ?? false);
    row.run();
  };

  const nav = useListNavigation({
    items: rows,
    onChoose: choose,
    // Out of a list first, then out of the palette.
    onCancel: () => (browsing && list !== null ? setList(null) : onClose()),
    // Not the row count, the default: two queries can match as many rows in another order.
    resetOn: `${open}:${page}:${list}:${query}`,
    // A row pinned above the highlight leaves it on its row.
    keyOf: rowId
  });

  /** The caret stays in the field, so the sections and the pin have keys of their own there. */
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'p') {
      event.preventDefault();
      if (nav.active && isCommand(nav.active)) onTogglePin(nav.active.id);
      return;
    }
    const step = browsing ? sectionStep(event) : 0;
    if (step !== 0) {
      event.preventDefault();
      show(pages[(pages.indexOf(page) + step + pages.length) % pages.length] ?? page);
      return;
    }
    nav.onKeyDown(event);
  };

  if (!open) return null;

  return (
    <div className="palette-scrim" onMouseDown={() => onClose()} role="presentation">
      <div
        aria-label={t('palette.dialogLabel')}
        aria-modal="true"
        className="surface palette command-palette"
        onMouseDown={(event) => event.stopPropagation()}
        role="dialog"
      >
        <ClearField label={t('palette.filterLabel')} onClear={() => setQuery('')} query={query}>
          <input
            aria-label={t('palette.filterLabel')}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={onKeyDown}
            placeholder={t('palette.filterPlaceholder')}
            ref={inputRef}
            value={query}
          />
        </ClearField>
        <div className="palette-panes">
          {browsing && (
            <nav aria-label={t('palette.sectionsLabel')} className="palette-sections">
              {pages.map((entry) => (
                <button
                  aria-current={entry === page ? 'true' : undefined}
                  data-section={entry}
                  key={entry}
                  onClick={() => show(entry)}
                  onMouseDown={keepFocus}
                  tabIndex={-1}
                  title={PAGES[entry].label}
                  type="button"
                >
                  <span className="palette-badge">
                    <Icon name={PAGES[entry].icon} />
                  </span>
                  <span className="palette-section-name">{PAGES[entry].label}</span>
                </button>
              ))}
            </nav>
          )}
          <div className="palette-page">
            {browsing && list !== null && (
              <div className="palette-crumb">
                <button
                  onClick={() => setList(null)}
                  onMouseDown={keepFocus}
                  tabIndex={-1}
                  type="button"
                >
                  <Icon name="previous" />
                  {t('palette.back')}
                </button>
                <b>{LISTS[list].label}</b>
              </div>
            )}
            {failed !== null && (
              <div className="empty" role="status">
                {t('palette.findFailed', { reason: failed })}
              </div>
            )}
            {rows.length === 0
              ? settled && failed === null && <div className="empty">{t('palette.noMatches')}</div>
              : null}
            <ul ref={nav.listRef} role="listbox">
              {blocks.map((block) => (
                <Fragment key={block.key}>
                  {block.label !== null && (
                    <li
                      aria-hidden="true"
                      className="palette-group-label"
                      // The block's key, so a harness reads it without its English.
                      data-group={block.key}
                      role="presentation"
                    >
                      {block.label}
                    </li>
                  )}
                  {block.rows.map((row) => {
                    const index = order.get(row.id) ?? -1;
                    return (
                      <PaletteRowItem
                        active={nav.isActive(index)}
                        hover={nav.hover(index)}
                        key={row.id}
                        onChoose={choose}
                        onTogglePin={onTogglePin}
                        pinned={pinned.has(row.id)}
                        query={browsing ? '' : query}
                        row={row}
                      />
                    );
                  })}
                </Fragment>
              ))}
            </ul>
          </div>
        </div>
      </div>
    </div>
  );
}

/** Which way a key moves down the sections: Tab and the side arrows, which have no text to move in. */
function sectionStep(event: KeyboardEvent): number {
  if (event.ctrlKey || event.metaKey || event.altKey) return 0;
  switch (event.key) {
    case 'Tab':
      return event.shiftKey ? -1 : 1;
    case 'ArrowRight':
      return 1;
    case 'ArrowLeft':
      return -1;
    default:
      return 0;
  }
}

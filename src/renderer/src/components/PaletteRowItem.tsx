import type { MouseEventHandler } from 'react';

import Icon from './Icon';
import StepsAwayPill from './StepsAway';
import { keepFocus } from '../lib/focus';
import { t } from '../lib/i18n';
import { markTyped } from '../lib/paletteMatch';
import { isCommand, opensList, PAGES, type PaletteRow } from '../lib/paletteRows';
import { chord } from '../lib/platform';

const PIN_CHORD = chord('P');

export interface PaletteRowItemProps {
  row: PaletteRow;
  active: boolean;
  pinned: boolean;
  /** What is typed: its letters are marked, and the row says its section. Empty while browsing. */
  query: string;
  hover: { onMouseMove?: MouseEventHandler; onMouseEnter?: MouseEventHandler };
  onChoose(row: PaletteRow): void;
  onTogglePin(id: string): void;
}

/** One row of the command palette: what it is called, what it does, and its key or value. */
export default function PaletteRowItem({
  row,
  active,
  pinned,
  query,
  hover,
  onChoose,
  onTogglePin
}: PaletteRowItemProps): React.JSX.Element {
  const command = isCommand(row) ? row : null;
  const list = opensList(row) ? row : null;
  const item = list === null && 'run' in row ? row : null;
  const filed = command ?? list;
  const current = command?.choice?.current === true && query === '';
  return (
    <li
      aria-selected={active}
      data-active={active ? 'true' : 'false'}
      // The command's id, so a harness is not keyed on its English.
      data-command={row.id}
      data-current={current ? 'true' : undefined}
      data-section={filed?.section}
      onClick={() => onChoose(row)}
      {...hover}
      role="option"
    >
      <span className="palette-badge">
        <Icon name={row.icon} />
      </span>
      <span className="palette-words">
        <span className="palette-label">
          {markTyped(row.label, query).map((part, index) =>
            part.typed ? <mark key={index}>{part.text}</mark> : part.text
          )}
        </span>
        {filed?.detail !== undefined && <span className="palette-detail">{filed.detail}</span>}
      </span>
      {current && <Icon name="check" />}
      {item?.hint !== undefined && <span className="hint">{item.hint}</span>}
      {item?.steps !== undefined && <StepsAwayPill steps={item.steps} />}
      {query !== '' && filed !== null && (
        <span className="palette-tag">{PAGES[filed.section].label}</span>
      )}
      {list !== null && (
        <span className="hint palette-opens">
          {list.value}
          <Icon name="chevronRight" />
        </span>
      )}
      {command !== null && (
        <button
          aria-hidden="true"
          className="palette-pin"
          data-pinned={pinned ? 'true' : 'false'}
          onClick={(event) => {
            // The row underneath runs the command.
            event.stopPropagation();
            onTogglePin(command.id);
          }}
          onMouseDown={keepFocus}
          tabIndex={-1}
          title={
            pinned
              ? t('palette.pin.unpinTitle', { chord: PIN_CHORD })
              : t('palette.pin.pinTitle', { chord: PIN_CHORD })
          }
          type="button"
        >
          {/* Struck through where a press would unpin: the button has no label to say it. */}
          <Icon name={pinned ? 'unpin' : 'pin'} />
        </button>
      )}
    </li>
  );
}

import { memo } from 'react';

import { keepFocus } from '../lib/focus';
import type { HuntActs } from '../lib/huntPanels';
import { loopFor, REAL_SHARE, roomsOf, type LoopRow, type SpotRow } from '../lib/huntRows';
import { t } from '../lib/i18n';
import { isLairGroup } from '@shared/huntData';

export interface HuntSpotActionsProps {
  row: SpotRow;
  /** Every loop priced, to find the one that covers a lair. */
  loops: readonly LoopRow[];
  /** Null on a pinned float, which acts for nobody. */
  acts: HuntActs | null;
  /** A saved character is rated, so nothing here is for the character on the tab. */
  other: boolean;
  /** The tab's character's name, for the line that says why the buttons are off. */
  self: string;
}

/**
 * What can be done with the selected spot, as the panel's own last row so it
 * is drawn at every height. A loop is a loop on the shelf and is started by
 * its name. A lair starts the loop that covers it where one can be run as
 * worn; with none it is walked to and offered to the loop builder over its
 * rooms; a monster's one room, or a room seen refilling, is walked to. The
 * buttons are off, with the reason beside them, while a saved character is
 * rated or the card is a pinned float.
 */
function HuntSpotActions({ row, loops, acts, other, self }: HuntSpotActionsProps) {
  const off = other || acts === null;
  const loop = row.kind === 'loop' ? row : loopFor(row.lair, loops);
  const lair = row.kind === 'loop' ? row.lairs[0] : row.lair;
  const rooms = lair === undefined ? [] : roomsOf(lair);
  const [first] = rooms;
  const mob =
    row.kind === 'lair'
      ? (row.a.rows.find((one) => one.share > REAL_SHARE)?.mob.name ?? row.lair.name)
      : '';
  const reason = other
    ? t('cards.hunting.actions.offOther', { self })
    : acts === null
      ? t('cards.hunting.actions.offPinned')
      : null;
  return (
    <div className="loop-controls hunt-actions">
      {loop !== null && (
        <button
          className="primary"
          data-action="hunt-start"
          disabled={off}
          onClick={() => acts?.startLoop(loop.loop.name)}
          onMouseDown={keepFocus}
          type="button"
        >
          {row.kind === 'loop'
            ? t('cards.hunting.actions.startLoop')
            : t('cards.hunting.actions.startItsLoop')}
        </button>
      )}
      <button
        className={loop === null ? 'primary' : 'quiet'}
        data-action="hunt-walk"
        disabled={off || first === undefined}
        onClick={() => first !== undefined && acts?.walkTo(first.map, first.room)}
        onMouseDown={keepFocus}
        type="button"
      >
        {t('cards.hunting.walkThere')}
      </button>
      {row.kind === 'lair' && isLairGroup(row.lair) && (
        <button
          className="quiet"
          data-action="hunt-create"
          // The builder draws a way between two places at least, so one room has nothing for it to draw.
          disabled={off || rooms.length < 2}
          onClick={() =>
            acts?.createLoop(
              rooms.map((room) => room.id),
              t('cards.hunting.loopName', { area: row.lair.name, mob })
            )
          }
          onMouseDown={keepFocus}
          title={rooms.length < 2 ? t('cards.hunting.oneRoomNoLoop') : undefined}
          type="button"
        >
          {t('cards.hunting.createLoop')}
        </button>
      )}
      {reason !== null && <span className="hunt-actions-off">{reason}</span>}
    </div>
  );
}

export default memo(HuntSpotActions);

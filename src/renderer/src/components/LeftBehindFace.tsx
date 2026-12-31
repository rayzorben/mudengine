/**
 * The Inventory card's Left Behind face (Ray, 2026-12-27): what is not in the
 * inventory any more, and what in it is another player's. What is carried for
 * others first, a block a player, then the death piles and the hidden items, a
 * block a room with its date, each block and each item with a button that takes it off
 * the client's list. Nothing here is sent to the server.
 */
import { useEffect } from 'react';

import EntityName, { RoomName, type Inspect } from './EntityName';
import Icon from './Icon';
import type { LeftBehindDesk } from '../hooks/useLeftBehind';
import { shortDay } from '../lib/clock';
import { keepFocus } from '../lib/focus';
import { t } from '../lib/i18n';
import {
  blockName,
  deathBlocks,
  heldBlocks,
  heldName,
  hiddenBlocks,
  type DeathBlock,
  type HeldBlock,
  type LeftBlock,
  type LeftItem
} from '../lib/leftBehind';
import { countedLabel } from '@shared/items';
import type { LeftBehind } from '@shared/leftBehind';

const when = (at: number): string => new Date(at).toLocaleString();

interface Openers {
  inspect: Inspect | undefined;
  /** Opens the route panel at a room. Null on a pinned float, which cannot. */
  goToRoom: ((room: string) => void) | null;
  /** Null where nothing can be removed. */
  desk: LeftBehindDesk | null;
}

export interface LeftBehindFaceProps extends Openers {
  left: LeftBehind;
}

function RemoveButton({
  icon,
  label,
  run
}: {
  icon: 'close' | 'trash';
  label: string;
  run(): void;
}): React.JSX.Element {
  return (
    <button
      aria-label={label}
      className="left-remove"
      onClick={run}
      onMouseDown={keepFocus}
      title={label}
      type="button"
    >
      <Icon name={icon} />
    </button>
  );
}

function ItemChip({
  item,
  block,
  inspect,
  desk
}: Pick<Openers, 'inspect' | 'desk'> & {
  item: LeftItem;
  block: Pick<LeftBlock, 'key'>;
}): React.JSX.Element {
  const label = countedLabel(item);
  return (
    <li>
      <EntityName inspect={item.coin ? null : inspect} name={item.name}>
        {label}
      </EntityName>
      {desk && (
        <RemoveButton
          icon="close"
          label={t('cards.leftBehind.removeItem', { item: label })}
          run={() => desk.remove(block.key, item.name, label)}
        />
      )}
    </li>
  );
}

/** One room: its name, when, the items, and for a death what is back. */
function RoomBlock({
  block,
  death,
  inspect,
  goToRoom,
  desk
}: Openers & { block: LeftBlock; death?: DeathBlock }): React.JSX.Element {
  const name = blockName(block);
  const day = { day: shortDay(block.at) };
  const hover =
    death === undefined
      ? t('cards.leftBehind.hiddenTooltip', { when: when(block.at) })
      : death.acquiredAt === null
        ? t('cards.leftBehind.diedTooltip', { died: when(block.at) })
        : t('cards.leftBehind.diedTooltipAcquired', {
            died: when(block.at),
            acquired: when(death.acquiredAt)
          });
  return (
    <section
      className="left-room"
      data-left={death ? 'death' : block.address === null ? 'unplaced' : 'hidden'}
    >
      <header>
        <RoomName className="left-name" open={goToRoom} room={block.address}>
          {name}
        </RoomName>
        <span className="left-when" title={hover}>
          {death ? t('cards.leftBehind.died', day) : t('cards.leftBehind.hid', day)}
        </span>
        {desk && (
          <RemoveButton
            icon="trash"
            label={t('cards.leftBehind.removeRoom', { room: name })}
            run={() => desk.remove(block.key, null, name)}
          />
        )}
      </header>
      {block.address === null && (
        <p className="left-unplaced" title={t('cards.leftBehind.unsureTooltip')}>
          <Icon name="help" /> {t('cards.leftBehind.unsure')}
        </p>
      )}
      <ul className="left-items">
        {block.items.map((item) => (
          <ItemChip block={block} desk={desk} inspect={inspect} item={item} key={item.name} />
        ))}
      </ul>
      {death && death.back.length > 0 && (
        <p className="left-back">
          <Icon name="check" />{' '}
          {t('cards.leftBehind.pickedUp', { itemList: death.back.join(', ') })}
        </p>
      )}
    </section>
  );
}

/** One player's things: how much of what they had is here, what is missing, and what gives it back. */
function HeldFor({
  block,
  inspect,
  desk
}: Pick<Openers, 'inspect' | 'desk'> & { block: HeldBlock }): React.JSX.Element {
  const name = heldName(block);
  const { got, had, given, missing } = block;
  return (
    <section className="left-room" data-left="held">
      <header>
        <span className="left-name">{name}</span>
        {had > 0 && (
          <span
            className={missing.length === 0 ? 'chip on' : 'chip warn'}
            title={t('cards.leftBehind.heldFigureTooltip', { got, had })}
          >
            {missing.length === 0
              ? t('cards.leftBehind.heldAll', { had })
              : t('cards.leftBehind.heldSome', { got, had })}
          </span>
        )}
        <span
          className="left-when"
          title={t('cards.leftBehind.heldTooltip', { when: when(block.at) })}
        >
          {shortDay(block.at)}
        </span>
        {desk && (
          <RemoveButton
            icon="trash"
            label={t('cards.leftBehind.removeHeld', { player: name })}
            run={() => desk.remove(block.key, null, name)}
          />
        )}
      </header>
      <ul className="left-items">
        {block.items.map((item) => (
          <ItemChip block={block} desk={desk} inspect={inspect} item={item} key={item.name} />
        ))}
      </ul>
      {missing.length > 0 && (
        <p className="left-unplaced">
          <Icon name="alertTriangle" />{' '}
          {t('cards.leftBehind.heldMissing', { itemList: missing.join(', ') })}
        </p>
      )}
      {given.length > 0 && (
        <p className="left-back">
          <Icon name="check" /> {t('cards.leftBehind.heldGiven', { itemList: given.join(', ') })}
        </p>
      )}
      <p className="left-back" title={t('cards.leftBehind.heldHintTooltip')}>
        <Icon name="undo" />
        <code>
          {t('cards.leftBehind.heldHint', {
            player: block.player?.toLowerCase() ?? t('cards.leftBehind.heldSomeone')
          })}
        </code>
      </p>
    </section>
  );
}

export default function LeftBehindFace({
  left,
  ...openers
}: LeftBehindFaceProps): React.JSX.Element {
  const held = heldBlocks(left.heldLoot);
  const deaths = deathBlocks(left.deathPiles);
  const hidden = hiddenBlocks(left.stash);
  const { desk, inspect } = openers;
  const last = desk?.last ?? null;
  const settle = desk?.settle;
  useEffect(() => () => settle?.(), [settle]);

  return (
    <>
      <div className="scroller left-behind">
        {held.length > 0 && (
          <>
            <h3 className="left-head" data-left="held">
              <Icon name="bag" /> {t('cards.leftBehind.held')}
            </h3>
            <div className="left-rooms">
              {held.map((block) => (
                <HeldFor block={block} desk={desk} inspect={inspect} key={block.key} />
              ))}
            </div>
          </>
        )}
        {deaths.length > 0 && (
          <>
            <h3 className="left-head" data-left="death">
              <Icon name="gravestone" /> {t('cards.leftBehind.deathPile')}
            </h3>
            <div className="left-rooms">
              {deaths.map((death) => (
                <RoomBlock block={death} death={death} key={death.key} {...openers} />
              ))}
            </div>
          </>
        )}
        {hidden.length > 0 && (
          <>
            <h3 className="left-head">
              <Icon name="eyeOff" /> {t('cards.leftBehind.hidden')}
              <span className="chip off">
                {hidden.length === 1
                  ? t('cards.leftBehind.rooms.one')
                  : t('cards.leftBehind.rooms.many', { count: hidden.length })}
              </span>
            </h3>
            <div className="left-rooms" data-columns="fit">
              {hidden.map((block) => (
                <RoomBlock block={block} key={block.key} {...openers} />
              ))}
            </div>
          </>
        )}
        {held.length + deaths.length + hidden.length === 0 && (
          <div className="empty">{t('cards.leftBehind.none')}</div>
        )}
      </div>
      {desk && last !== null && last.kind !== 'undone' && (
        <footer className="sell-bar" role="status">
          <span className="gear-bar-words">
            {last.kind === 'removed'
              ? t('cards.leftBehind.removed', { what: last.what })
              : last.why}
          </span>
          <span className="gear-bar-spacer" />
          {last.kind === 'removed' && (
            <button
              data-action="left-undo"
              onClick={() => desk.undo(last.key, last.item)}
              onMouseDown={keepFocus}
              type="button"
            >
              <Icon name="undo" /> {t('cards.leftBehind.undo')}
            </button>
          )}
        </footer>
      )}
    </>
  );
}

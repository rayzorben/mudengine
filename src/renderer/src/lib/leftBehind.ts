/**
 * The Inventory card's Left Behind face as rows: a block for each death's pile
 * and each room something was hidden in, newest first. Pure; `LeftBehindFace`
 * draws it.
 */
import { owed, pileRoom, type DeathPiles } from '@shared/deathPile';
import { countedLabel } from '@shared/items';
import { pileKey, type LeftBehind } from '@shared/leftBehind';
import { stashRooms, type Stash } from '@shared/stash';
import { roomAddress, type RoomId } from '@shared/world';
import { t } from './i18n';

export interface LeftItem {
  name: string;
  count: number;
  /** A purse entry, which has no card to open. */
  coin: boolean;
}

export interface LeftBlock {
  /** What main takes the block off by (`stashKey`, `pileKey`). */
  key: string;
  /** The room's realm numbers, or null where the client could not place it. */
  address: RoomId | null;
  /** The room as printed, or null where none was read. */
  name: string | null;
  /** When the character died there, or last hid something. */
  at: number;
  items: LeftItem[];
}

export interface DeathBlock extends LeftBlock {
  /** What has been picked up again, counted. */
  back: string[];
  /** When the pick-up at the pile was over, or null before one. */
  acquiredAt: number | null;
}

/** The face's asks of main, addressed at one character: the refusal, or null once done. */
export interface LeftBehindActions {
  /** One item off a block, or the whole block at null. */
  remove(key: string, item: string | null): Promise<string | null>;
  /** The last removal put back, where it was this one. */
  undo(key: string, item: string | null): Promise<string | null>;
}

/** Whether there is anything for the face to say. */
export function leftAnything({ stash, deathPiles }: LeftBehind): boolean {
  return stash.length > 0 || deathPiles.length > 0;
}

export function deathBlocks(piles: DeathPiles): DeathBlock[] {
  return piles
    .map((pile) => ({
      key: pileKey(pile.at),
      address: pileRoom(pile),
      name: pile.name,
      at: pile.at,
      items: owed(pile).map(({ name, left, coin }) => ({
        name,
        count: left,
        coin: coin !== undefined
      })),
      back: pile.items
        .filter((item) => item.left < item.count)
        .map((item) => countedLabel({ name: item.name, count: item.count - item.left })),
      acquiredAt: pile.acquiredAt
    }))
    .sort((a, b) => b.at - a.at);
}

export function hiddenBlocks(stash: Stash): LeftBlock[] {
  return stashRooms(stash).map(({ key, map, room, name, items, at }) => ({
    key,
    address: roomAddress({ map, number: room }),
    name,
    at,
    items: items.map((item) => ({ ...item, coin: false }))
  }));
}

/** The room as the block's heading prints it. */
export function blockName({ name, address }: Pick<LeftBlock, 'name' | 'address'>): string {
  return name ?? address ?? t('players.sighting.unplacedRoom');
}

/** One room a line, for pasting. */
export function leftCopyText({ stash, deathPiles }: LeftBehind): string {
  const line = (label: string, block: LeftBlock): string =>
    t('cards.leftBehind.copyLine', {
      label,
      room: blockName(block),
      items: block.items.map(countedLabel).join(', ')
    });
  return [
    ...deathBlocks(deathPiles).map((block) => line(t('cards.leftBehind.deathPile'), block)),
    ...hiddenBlocks(stash).map((block) => line(t('cards.leftBehind.hidden'), block))
  ].join('\n');
}

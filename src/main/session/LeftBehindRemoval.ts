/**
 * The Left Behind face's remove buttons and their undo (Ray, 2026-12-27): a
 * hidden item or a death pile's is taken off the client's list, where only a
 * pick-up in that room did it. Nothing goes to the server. The last removal is
 * held until the next one or a reset, so it can be put back.
 */
import { t } from '../app/i18n';
import type { SessionModule } from '../automation/Module';
import { listedEntries } from '../automation/PileUpkeep';
import { whoseLoot } from './returnAnswers';
import type { CharacterTracker } from '../parse/CharacterTracker';
import type { NoticeSink } from '../../shared/decisionSettings';
import { owed } from '../../shared/deathPile';
import { withoutLeft, withReturned, type LeftBehind } from '../../shared/leftBehind';

export interface LeftBehindParts {
  readonly tracker: Pick<CharacterTracker, 'current' | 'amendLeftBehind'>;
  /** The character pushed to the windows again, after a write here moved it. */
  readonly publish: () => void;
  readonly notice: NoticeSink;
}

/** What was taken off, or put back, in words for the record. */
function sentence(put: 'off' | 'back', { stash, deathPiles, heldLoot }: LeftBehind): string {
  const [loot] = heldLoot;
  if (loot !== undefined) {
    const held = loot.items.filter((entry) => entry.held > 0);
    const said = {
      items: listedEntries(held.map(({ name, held: left }) => ({ name, left }))),
      player: whoseLoot(loot.player)
    };
    return put === 'off'
      ? t('session.leftBehind.removedHeld', said)
      : t('session.leftBehind.returnedHeld', said);
  }
  const [entry] = stash;
  const [pile] = deathPiles;
  const items = [
    ...stash.map(({ item, count }) => ({ name: item, left: count })),
    ...deathPiles.flatMap(owed)
  ];
  const said = {
    items: listedEntries(items),
    room: entry?.name ?? pile?.name ?? t('players.sighting.unplacedRoom')
  };
  return put === 'off'
    ? t('session.leftBehind.removed', said)
    : t('session.leftBehind.returned', said);
}

export class LeftBehindRemoval implements SessionModule {
  private last: { key: string; item: string | null; removed: LeftBehind } | null = null;

  constructor(private readonly parts: LeftBehindParts) {}

  /** The record is about to be another character's or realm's, and this is not theirs. */
  reset(): void {
    this.last = null;
  }

  /** `item` off the block `key`, or the whole block at null; why not, where it is not listed. */
  remove(key: string, item: string | null): string | null {
    const removal = withoutLeft(this.parts.tracker.current, key, item);
    if (removal === null) return this.refused(t('session.leftBehind.notListed'));
    this.parts.notice(sentence('off', removal.removed), 'left-behind');
    this.last = { key, item, removed: removal.removed };
    this.write(removal.left);
    return null;
  }

  /**
   * The last removal put back, where it was this one; why not, where another
   * window has taken something else off since.
   */
  undo(key: string, item: string | null): string | null {
    const { last } = this;
    if (last === null || last.key !== key || last.item !== item)
      return this.refused(t('session.leftBehind.nothingToUndo'));
    this.parts.notice(sentence('back', last.removed), 'left-behind');
    this.last = null;
    this.write(withReturned(this.parts.tracker.current, last.removed));
    return null;
  }

  private write(next: LeftBehind): void {
    if (this.parts.tracker.amendLeftBehind(() => next)) this.parts.publish();
  }

  /** The window says it; this is its record. */
  private refused(why: string): string {
    this.parts.notice(why, 'left-behind');
    return why;
  }
}

/**
 * The Left Behind face's remove buttons and their undo (Ray, 2026-12-27): a
 * hidden item or a death pile's is taken off the client's list, where only a
 * pick-up in that room did it. Nothing goes to the server. The last removal is
 * held until the next one or a reset, so it can be put back.
 */
import { t } from '../app/i18n';
import type { SessionModule } from '../automation/Module';
import { listedEntries } from '../automation/PileUpkeep';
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

/** What was taken off, in words for the record. */
function named({ stash, deathPiles }: LeftBehind): { items: string; room: string } {
  const [entry] = stash;
  const [pile] = deathPiles;
  const items = [
    ...stash.map(({ item, count }) => ({ name: item, left: count })),
    ...deathPiles.flatMap(owed)
  ];
  return {
    items: listedEntries(items),
    room: entry?.name ?? pile?.name ?? t('players.sighting.unplacedRoom')
  };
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
    this.parts.notice(t('session.leftBehind.removed', named(removal.removed)), 'left-behind');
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
    this.parts.notice(t('session.leftBehind.returned', named(last.removed)), 'left-behind');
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

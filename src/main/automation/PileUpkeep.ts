/**
 * Keeping the death piles' lists (the user, 2026-12-01): sweeps the rooms a
 * new list's pile can have spilled into, once, and forgets a list
 * `deathPile.forgetHours` after its pick-up, saying what it still lacked.
 * Bookkeeping under no switch, as `GearLockWatch` is: it sends nothing to the
 * realm, and the tracker writes what it decides. The pick-up is `DeathPile`.
 */
import type { SessionModule } from './Module';
import { t } from '../app/i18n';
import { tuning } from '../app/tuning';
import type { CharacterState } from '../../shared/character';
import type { NoticeSink } from '../../shared/decisionSettings';
import { forgettable, owed, pileRoom, type PileItem } from '../../shared/deathPile';
import { countedLabel } from '../../shared/items';
import { HOUR_MS } from '../../shared/values';
import type { RoomId } from '../../shared/world';

export interface UpkeepWrites {
  /** The rooms this death's pile can have spilled into. */
  reach(death: number, rooms: readonly RoomId[]): void;
  /** This death's list is forgotten. */
  forget(death: number): void;
}

export interface UpkeepEvents {
  notice?: NoticeSink;
}

/** A list's entries as the notices spell them: `2 torch, rope, 55 gold crowns`. */
export function listedEntries(items: readonly Pick<PileItem, 'name' | 'left'>[]): string {
  return items.map((item) => countedLabel({ name: item.name, count: item.left })).join(', ');
}

export class PileUpkeep implements SessionModule {
  constructor(
    /** The rooms within `moves` of `from`, or null with no realm data: asked again later. */
    private readonly roomsWithin: (
      from: RoomId,
      moves: number
    ) => ReadonlyMap<RoomId, number> | null,
    private readonly writes: UpkeepWrites,
    private readonly events: UpkeepEvents = {},
    private readonly now: () => number = () => Date.now()
  ) {}

  /** Nothing is held between states: each list says what it needs. */
  reset(): void {}

  /** Whether anything was written, so the caller reads the state again. */
  onCharacter(state: CharacterState): boolean {
    const { spillMoves, forgetHours } = tuning().deathPile;
    let wrote = false;
    for (const pile of state.deathPiles) {
      // 0 hours never forgets.
      if (forgetHours > 0 && forgettable(pile, this.now(), forgetHours * HOUR_MS)) {
        const room = pile.name ?? pileRoom(pile);
        this.events.notice?.(
          t('automation.deathPile.forgotten', {
            room,
            hours: forgetHours,
            items: listedEntries(owed(pile))
          }),
          'death-pile-take'
        );
        this.writes.forget(pile.at);
        wrote = true;
      } else if (pile.reach === null) {
        const swept = this.roomsWithin(pileRoom(pile), spillMoves);
        if (swept === null) continue;
        this.writes.reach(pile.at, [...swept.keys()]);
        wrote = true;
      }
    }
    return wrote;
  }
}

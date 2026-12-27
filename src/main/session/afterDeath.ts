/**
 * What the session keeps for a character after a death, composed in one call
 * as `gearRecoveryTrip` is: the hold on the saved gear (`GearLockWatch`), the
 * death piles' lists (`PileUpkeep`) and their pick-up (`DeathPile`). Each reads
 * the state on every change, ahead of the travel, and asks the tracker to write what it decides;
 * the character is published again when it did. Out of `SessionManager`'s
 * constructor whole (2026-12-01).
 */
import type { CommandQueue } from '../automation/CommandQueue';
import { DeathPile } from '../automation/DeathPile';
import { GearLockWatch } from '../automation/GearLockWatch';
import type { SessionModule } from '../automation/Module';
import { PileUpkeep } from '../automation/PileUpkeep';
import type { CharacterTracker } from '../parse/CharacterTracker';
import type { Block } from '../../shared/blocks';
import type { CharacterState } from '../../shared/character';
import type { AutomationConfig } from '../../shared/config';
import type { NoticeSink } from '../../shared/decisionSettings';
import { withAcquired, withoutPile, withReach, type DeathPiles } from '../../shared/deathPile';
import { collectPlanner, type CollectParts } from './collectPlanner';
import type { Vocabulary } from './Vocabulary';

export interface AfterDeathParts extends CollectParts {
  tracker: Pick<CharacterTracker, 'current' | 'amendGearLocks' | 'amendLeftBehind'>;
  vocabulary: Pick<Vocabulary, 'family'>;
  /** The character pushed to the windows again, after a write here moved it. */
  publish(): void;
}

export class AfterDeath implements SessionModule {
  constructor(
    private readonly gearLocks: GearLockWatch,
    private readonly upkeep: PileUpkeep,
    private readonly pile: DeathPile,
    private readonly current: () => CharacterState
  ) {}

  configure(automation: AutomationConfig): void {
    this.gearLocks.configure(automation.movement);
    this.pile.configure(automation.movement, automation.enabled);
  }

  reset(): void {
    this.gearLocks.reset();
    this.upkeep.reset();
    this.pile.reset();
  }

  onBlock(block: Block): void {
    this.pile.onBlock(block);
  }

  /** The player typed a command, a key's or an alias's included. */
  onTyped(): void {
    this.gearLocks.onTyped(this.current());
  }

  onCharacter(state: CharacterState): void {
    this.gearLocks.onCharacter(state);
    // The lists first: the pick-up reads the reach the upkeep has just had written.
    this.pile.onCharacter(this.upkeep.onCharacter(state) ? this.current() : state);
  }
}

export function afterDeath(
  automation: AutomationConfig,
  queue: CommandQueue,
  events: { notice?: NoticeSink },
  parts: AfterDeathParts
): AfterDeath {
  /** A write through the tracker, published when it moved the state. */
  const written = (moved: boolean): boolean => {
    if (moved) parts.publish();
    return moved;
  };
  const amend = (change: (piles: DeathPiles) => DeathPiles): void =>
    void written(
      parts.tracker.amendLeftBehind(({ stash, deathPiles }) => ({
        stash,
        deathPiles: change(deathPiles)
      }))
    );
  const current = (): CharacterState => parts.tracker.current;
  const planner = collectPlanner(parts);
  const gearLocks = new GearLockWatch(
    automation.movement,
    (change, at) => written(parts.tracker.amendGearLocks(change, at)),
    events
  );
  const pile = new DeathPile(
    automation.movement,
    automation.enabled,
    queue,
    {
      here: planner.here,
      fighting: planner.fighting,
      // The gear recovery's pick-up, and a `get` the loot still has queued for this floor.
      busy: () => parts.busy() || parts.modules().loot.taking(),
      family: () => parts.vocabulary.family,
      coinWord: (coin) => parts.modules().vocabulary.coins.word(coin)
    },
    { acquired: (death, at) => amend((piles) => withAcquired(piles, death, at)) },
    current,
    events
  );
  const upkeep = new PileUpkeep(
    (from, moves) => parts.modules().errands.tripReach()?.within(from, moves) ?? null,
    {
      reach: (death, rooms) => amend((piles) => withReach(piles, death, rooms)),
      forget: (death) => amend((piles) => withoutPile(piles, death))
    },
    events
  );
  return new AfterDeath(gearLocks, upkeep, pile, current);
}

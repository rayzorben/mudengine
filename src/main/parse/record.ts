/**
 * What the tracker hands the character's record (`Belongings`) and reads back
 * from it: the spellbook, the stash, the corpses, the death piles and the
 * lives. Written down from the one place a new state is committed, as the
 * gear is, so no case that moves one of them can forget to. Out of
 * `CharacterTracker` whole as the death piles came (2026-12-01).
 */
import type { BelongingsSink } from '../../shared/belongings';
import { carriedNames, type CharacterState } from '../../shared/character';
import { tuning } from '../app/tuning';
import { corpsesAfterTaking, withCorpsesLeft } from '../../shared/corpses';
import { withPackListed, withPileTaken, type Carried } from '../../shared/deathPile';
import type { LeftBehindChange } from '../../shared/leftBehind';
import { placeOf, withTaken } from '../../shared/stash';
import { HOUR_MS } from '../../shared/values';
import { roomAddress } from '../../shared/world';
import { flagsEnded } from './personalSpawns';

type Kept = Pick<CharacterState, 'stash' | 'corpses' | 'deathPiles' | 'heldLoot'>;

/** What a new socket's state keeps of the old one's as it is: each replaces, never mutates. */
export function carriedOver(s: CharacterState): Kept & Pick<CharacterState, 'spawns'> {
  const { stash, corpses, deathPiles, heldLoot, spawns } = s;
  // A boss flag runs on with the character away, so the Bosses card still counts it.
  return { stash, corpses, deathPiles, heldLoot, spawns };
}

/** The same four as the record holds them, read at `reset()`. */
export function recalledPlaces(belongings: BelongingsSink): Kept {
  return {
    stash: belongings.recallStash(),
    corpses: belongings.recallCorpses(),
    deathPiles: belongings.recallDeathPiles(),
    heldLoot: belongings.recallHeldLoot()
  };
}

/** The state with its hidden items, death piles or what it holds for others changed by `change`, written down; the same state where it is none. */
export function withLeftBehind(
  state: CharacterState,
  change: LeftBehindChange,
  belongings: BelongingsSink
): CharacterState {
  const { stash, deathPiles, heldLoot } = change(state);
  if (stash === state.stash && deathPiles === state.deathPiles && heldLoot === state.heldLoot)
    return state;
  if (stash !== state.stash) belongings.rememberStash(stash);
  if (deathPiles !== state.deathPiles) belongings.rememberDeathPiles(deathPiles);
  if (heldLoot !== state.heldLoot) belongings.rememberHeldLoot(heldLoot);
  return { ...state, stash, deathPiles, heldLoot };
}

/** What the inventory holds as a death pile lists it: each name a copy, keys included, and the purse. */
export function carried(inventory: CharacterState['inventory']): Carried {
  return {
    names: carriedNames(inventory),
    coins: inventory.coins
  };
}

/**
 * `You took`: the count off the stash of the room stood in and off a death
 * pile in reach, and the corpse there gone when it held the item.
 */
export function pickedUp<S extends CharacterState>(s: S, item: string, count: number): S {
  const stash = withTaken(s.stash, placeOf(s.room), item, count);
  const deathPiles = withPileTaken(s.deathPiles, roomAddress(s.room), item, count);
  const corpses = corpsesAfterTaking(s.corpses, s.room, item);
  return stash === s.stash && deathPiles === s.deathPiles && corpses === s.corpses
    ? s
    : { ...s, stash, deathPiles, corpses };
}

/**
 * The state as committed at `at` after `before`, with each corpse's hours
 * started on the first move after its death and a corpse whose hours ran out
 * gone, a first inventory listing since a death taken off its pile, a boss
 * flag that has ended gone, and each of the record's facts that moved handed
 * to it.
 */
export function keepRecord(
  committed: CharacterState,
  before: CharacterState,
  belongings: BelongingsSink,
  at: number,
  world: Parameters<typeof flagsEnded>[3]
): CharacterState {
  let state = withCorpsesLeft(committed, at, tuning().corpse.hours * HOUR_MS);
  state = flagsEnded(state, before, at, world);
  const { inventory } = state;
  if (inventory.listedAt !== null && inventory.listedAt !== before.inventory.listedAt) {
    const deathPiles = withPackListed(state.deathPiles, carried(inventory), inventory.listedAt);
    if (deathPiles !== state.deathPiles) state = { ...state, deathPiles };
  }
  if (state.spellbook !== before.spellbook && state.spellbook !== null)
    belongings.rememberSpellbook(state.spellbook);
  if (state.stash !== before.stash) belongings.rememberStash(state.stash);
  if (state.corpses !== before.corpses) belongings.rememberCorpses(state.corpses);
  if (state.deathPiles !== before.deathPiles) belongings.rememberDeathPiles(state.deathPiles);
  const lives = state.progress.lives;
  if (lives !== null && lives !== before.progress.lives) belongings.rememberLives(lives);
  return state;
}

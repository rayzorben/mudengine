import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CommandQueue } from '../CommandQueue';
import { DeathPile, type PilePlanner } from '../DeathPile';
import { t } from '../../app/i18n';
import { tuning } from '../../app/tuning';
import type { Block } from '../../../shared/blocks';
import { EMPTY_CHARACTER, type CharacterState, type Coins } from '../../../shared/character';
import { DEFAULT_CONFIG, type AutomationConfig, type MovementConfig } from '../../../shared/config';
import {
  withAcquired,
  withDeath,
  withPileCoins,
  withPileTaken,
  withReach,
  type DeathPiles
} from '../../../shared/deathPile';
import { wireItem } from '../../../shared/entities';
import { roomAddress, type RoomId } from '../../../shared/world';

/* The user, 2026-12-01: back at the death pile, everything on the list is taken and crossed off. */

const automation: AutomationConfig = {
  ...DEFAULT_CONFIG.automation,
  pacing: { window: 8, minGapMs: 0, ackTimeoutMs: 1000 }
};
const movement = (over: Partial<MovementConfig> = {}): MovementConfig => ({
  ...DEFAULT_CONFIG.automation.movement,
  ...over
});

const DIED_AT = 1_000_000;
const STABLE = { map: 8, number: 915, name: 'Ancient Stronghold, Stable' };
const PROMPT = { type: 'status-line' } as Block;
const NO_COINS: Coins = { runic: 0, platinum: 0, gold: 0, silver: 0, copper: 0 };
/** The stable and the two rooms a full floor spills into. */
const REACH = ['8/915', '8/916', '8/917'] as RoomId[];

let sent: string[];
let notices: string[];
let queue: CommandQueue;
/** The state as the tracker would hold it: the writes and the pick-ups land here. */
let state: CharacterState;
let fighting: boolean;
let busy: boolean;

/** Died in the stable carrying two torches, a rope, a helm and `coins`, its reach swept. */
function died(coins: Partial<Coins> = {}, at = DIED_AT): DeathPiles {
  const names = ['torch', 'torch', 'rope', 'padded helm'];
  const piles = withDeath([], STABLE, { names, coins: { ...NO_COINS, ...coins } }, at);
  return withReach(piles, at, REACH);
}

/** Standing in `number` on map 8 with `floor` lying there. */
function standing(number: number, floor: Array<[string, number?]>, piles = died()): CharacterState {
  const base = structuredClone(EMPTY_CHARACTER);
  return {
    ...base,
    phase: 'in-game',
    room: {
      ...base.room,
      map: 8,
      number,
      name: `Room ${number}`,
      items: floor.map(([name, count]) => ({
        ...wireItem(name),
        ...(count === undefined ? {} : { count })
      }))
    },
    deathPiles: piles
  };
}

const amend = (change: (piles: DeathPiles) => DeathPiles): void => {
  state = { ...state, deathPiles: change(state.deathPiles) };
};

const make = (config = movement(), over: Partial<PilePlanner> = {}, enabled = true): DeathPile =>
  new DeathPile(
    config,
    enabled,
    queue,
    {
      here: () => roomAddress(state.room),
      fighting: () => fighting,
      busy: () => busy,
      family: () => 'majormud',
      coinWord: (coin) => coin,
      ...over
    },
    { acquired: (death, at) => amend((piles) => withAcquired(piles, death, at)) },
    () => state,
    { notice: (message) => notices.push(message) }
  );

const drain = (): void => void vi.advanceTimersByTime(500);
/** `You took`, as the tracker reads it, and the state change that follows. */
const took = (pile: DeathPile, item: string, count = 1): void => {
  state = {
    ...state,
    deathPiles: withPileTaken(state.deathPiles, roomAddress(state.room), item, count),
    room: { ...state.room, items: state.room.items.filter((floor) => floor.name !== item) }
  };
  pile.onCharacter(state);
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(DIED_AT + 60_000);
  sent = [];
  notices = [];
  fighting = false;
  busy = false;
  queue = new CommandQueue(automation, { send: (command) => sent.push(command) });
});

afterEach(() => {
  queue.dispose();
  vi.useRealTimers();
});

describe('taking the pile', () => {
  it('takes each listed item the floor holds, a copy a `get` on MajorMUD', () => {
    state = standing(915, [['torch', 2], ['rope'], ['newbie manual']]);
    make().onCharacter(state);
    drain();
    expect(sent).toEqual(['get torch', 'get torch', 'get rope']);
    expect(notices).toEqual([t('automation.deathPile.taking', { items: '2 torch, rope' })]);
  });

  it('asks for the count in one `get` where the server reads one', () => {
    state = standing(915, [['torch', 5]]);
    make(movement(), { family: () => 'greatermud' }).onCharacter(state);
    drain();
    // Two were carried: the other three torches are somebody else's.
    expect(sent).toEqual(['get 2 torch']);
  });

  it('takes the purse back: the lot where it is all the floor holds, else by the count', () => {
    state = standing(915, [], died({ gold: 55, copper: 4 }));
    state = {
      ...state,
      room: { ...state.room, cash: { ...NO_COINS, gold: 55, copper: 20, totalCopper: 0 } }
    } as CharacterState;
    const pile = make();
    pile.onCharacter(state);
    drain();
    expect(sent).toEqual(['get gold', 'get 4 copper']);

    // `You picked up 55 gold crowns`, as the tracker reads it.
    amend((piles) => withPileCoins(piles, '8/915' as RoomId, 'gold', 55));
    amend((piles) => withPileCoins(piles, '8/915' as RoomId, 'copper', 4));
    pile.onCharacter(state);
    expect(notices.at(-1)).toBe(
      t('automation.deathPile.missing', {
        room: STABLE.name,
        items: '2 torch, rope, padded helm',
        hours: tuning().deathPile.forgetHours
      })
    );
  });

  it('takes in a room the pile spilled into, and nothing further off', () => {
    state = standing(917, [['padded helm']]);
    const pile = make();
    pile.onCharacter(state);
    drain();
    expect(sent).toEqual(['get padded helm']);

    state = standing(2000, [['rope']], state.deathPiles);
    pile.onCharacter(state);
    drain();
    expect(sent).toEqual(['get padded helm']);
  });

  it('asks once a visit, however often the room is read', () => {
    state = standing(915, [['rope']]);
    const pile = make();
    pile.onCharacter(state);
    pile.onCharacter({ ...state });
    drain();
    expect(sent).toEqual(['get rope']);
  });

  it('waits out a fight and another pick-up on this floor', () => {
    state = standing(915, [['rope']]);
    const pile = make();
    fighting = true;
    pile.onCharacter(state);
    pile.onBlock(PROMPT);
    drain();
    expect(sent).toEqual([]);
    // And says nothing is missing while the rope still lies there.
    expect(notices).toEqual([]);
    fighting = false;
    busy = true;
    pile.onCharacter(state);
    drain();
    expect(sent).toEqual([]);
    busy = false;
    pile.onCharacter(state);
    drain();
    expect(sent).toEqual(['get rope']);
  });

  it('sends nothing switched off, and keeps the list', () => {
    state = standing(915, [['rope']]);
    make(movement({ takeDeathPile: false })).onCharacter(state);
    make(movement(), {}, false).onCharacter(state);
    drain();
    expect(sent).toEqual([]);
    expect(state.deathPiles).toHaveLength(1);
  });

  /*
   * Rayzor, 2026-12-01: `You have been killed!`, then a heal and a prompt
   * before the temple's room. The state still stands in the room died in.
   */
  it('does nothing in the room died in until the character has left it and come back', () => {
    state = standing(915, [['rope']], []);
    const pile = make();
    pile.onCharacter(state);
    // The death, a second later, in the room already stood in.
    vi.advanceTimersByTime(1000);
    state = { ...state, deathPiles: died({}, Date.now()) };
    pile.onCharacter(state);
    pile.onBlock(PROMPT);
    drain();
    expect(sent).toEqual([]);
    expect(notices).toEqual([]);
    expect(state.deathPiles[0]!.acquiredAt).toBeNull();

    // The temple, and back.
    vi.advanceTimersByTime(1000);
    state = standing(1, [], state.deathPiles);
    pile.onCharacter(state);
    state = standing(915, [['rope']], state.deathPiles);
    pile.onCharacter(state);
    drain();
    expect(sent).toEqual(['get rope']);
  });
});

describe('what is still missing', () => {
  const missing = (items: string): string =>
    t('automation.deathPile.missing', {
      room: STABLE.name,
      items,
      hours: tuning().deathPile.forgetHours
    });

  it('says it once the room has given what it had, and stamps the pick-up', () => {
    state = standing(915, [['torch', 2], ['rope']]);
    const pile = make();
    pile.onCharacter(state);
    drain();
    took(pile, 'torch', 2);
    expect(notices).toHaveLength(1);
    took(pile, 'rope');
    expect(notices[1]).toBe(missing('padded helm'));
    expect(state.deathPiles[0]!.acquiredAt).toBe(Date.now());
  });

  it('says the shorter list after the next room, and that everything is back after the last', () => {
    state = standing(915, [['torch', 2], ['rope']]);
    const pile = make();
    pile.onCharacter(state);
    took(pile, 'torch', 2);
    took(pile, 'rope');
    const stamped = state.deathPiles[0]!.acquiredAt;

    vi.advanceTimersByTime(30_000);
    state = standing(916, [['padded helm']], state.deathPiles);
    pile.onCharacter(state);
    took(pile, 'padded helm');
    expect(state.deathPiles).toEqual([]);
    expect(notices.at(-1)).toBe(t('automation.deathPile.allBack', { room: STABLE.name }));
    // The forgetting counts from the first pick-up.
    expect(stamped).toBe(DIED_AT + 60_000);
  });

  it('gives a refused `get` until `collectMs`, then says what did not come', () => {
    state = standing(915, [['rope']]);
    const pile = make();
    pile.onCharacter(state);
    drain();
    pile.onBlock(PROMPT);
    expect(notices).toHaveLength(1);
    vi.advanceTimersByTime(tuning().deathPile.collectMs);
    pile.onBlock(PROMPT);
    expect(notices[1]).toBe(missing('2 torch, rope, padded helm'));
  });

  it('says the whole list at a pile somebody has been through, once its floor is listed', () => {
    state = standing(915, []);
    const pile = make();
    pile.onCharacter(state);
    // The floor is not listed until the prompt that closes the room.
    expect(notices).toEqual([]);
    pile.onBlock(PROMPT);
    expect(notices).toEqual([missing('2 torch, rope, padded helm')]);
    expect(state.deathPiles[0]!.acquiredAt).not.toBeNull();
    pile.onBlock(PROMPT);
    expect(notices).toHaveLength(1);
  });

  it('says what a room left gave when the character walks on mid pick-up', () => {
    state = standing(915, [['rope']]);
    const pile = make();
    pile.onCharacter(state);
    state = standing(916, [], state.deathPiles);
    pile.onCharacter(state);
    expect(notices[1]).toBe(missing('2 torch, rope, padded helm'));
  });
});

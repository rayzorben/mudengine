import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { t } from '../../app/i18n';
import { tuning } from '../../app/tuning';
import { CommandQueue } from '../CommandQueue';
import { HouseSort, type HouseSortPlanner } from '../HouseSort';
import type { SafetyDecision } from '../../../shared/automation';
import { domainOf, type Block, type BlockType } from '../../../shared/blocks';
import { EMPTY_CHARACTER, type CharacterState } from '../../../shared/character';
import { DEFAULT_CONFIG, type AutomationConfig } from '../../../shared/config';
import { wireItem } from '../../../shared/entities';
import type { HouseSortPlan, SortCategory, SortPlace } from '../../../shared/houseSort';
import type { RoomId, Route } from '../../../shared/world';

const automation: AutomationConfig = {
  ...DEFAULT_CONFIG.automation,
  pacing: { window: 8, minGapMs: 0, ackTimeoutMs: 1000 }
};

/** A corridor: 1/1, the room past the door (spare), 1/2 for keys, 1/3 for plate. */
const PLAN: HouseSortPlan = {
  rooms: ['1/1', '1/2', '1/3'],
  layout: {
    pins: [
      { room: '1/2', category: 'keys', holds: ['keys'] },
      { room: '1/3', category: 'plate', holds: ['plate'] }
    ],
    spare: ['1/1']
  }
};

/** What each item is by its realm row; anything else has no one row. */
const KINDS: Record<string, SortCategory> = { 'adamantite key': 'keys', 'aegis shield': 'plate' };

const placeOf = (item: { name: string }): SortPlace => {
  const category = KINDS[item.name];
  return category === undefined
    ? { kind: 'unknown' }
    : { kind: 'home', category, rule: category === 'keys' ? 'key' : 'armour' };
};

let seq = 0;
function block(type: BlockType): Block {
  seq += 1;
  return {
    seq,
    at: Date.now(),
    type,
    domain: domainOf(type),
    groups: {},
    text: '',
    terminator: 'newline',
    confidence: 0.8
  };
}

/** The character carrying `pack`, the room it stands in holding `floor`. */
function standing(floor: readonly string[], pack: readonly string[]): CharacterState {
  const base = structuredClone(EMPTY_CHARACTER);
  return {
    ...base,
    phase: 'in-game',
    room: { ...base.room, items: floor.map((name) => wireItem(name)) },
    inventory: { ...base.inventory, listedAt: 1, items: pack.map((name) => wireItem(name)) }
  };
}

let sent: string[];
let notices: string[];
let decisions: SafetyDecision[];
let queue: CommandQueue;
let here: RoomId;
let walks: RoomId[];
let current: CharacterState;

const route = (to: RoomId): Route =>
  ({ steps: [{ from: here, to }], cost: 1, blocked: false }) as unknown as Route;

const planner = (over: Partial<HouseSortPlanner> = {}): HouseSortPlanner => ({
  here: () => here,
  pace: () => 'walking',
  routeTo: route,
  walk: (way) => {
    walks.push(way.steps.at(-1)!.to as RoomId);
    return null;
  },
  current: () => current,
  switchedOnFor: (start) => start(),
  plan: () => PLAN,
  placeOf: (item) => placeOf(item),
  nameOf: (room) => `room ${room}`,
  fighting: () => false,
  fightsBack: () => true,
  moveInFlight: () => false,
  walking: () => false,
  looping: () => false,
  busy: () => false,
  escaping: () => false,
  ...over
});

beforeEach(() => {
  vi.useFakeTimers();
  sent = [];
  notices = [];
  decisions = [];
  here = '1/1';
  walks = [];
  current = standing([], []);
  queue = new CommandQueue(automation, { send: (command) => sent.push(command) });
});

afterEach(() => {
  queue.dispose();
  vi.useRealTimers();
});

const make = (over: Partial<HouseSortPlanner> = {}): HouseSort =>
  new HouseSort(true, queue, planner(over), {
    notice: (message) => notices.push(message),
    decided: (d) => decisions.push(d)
  });

const drain = (): void => void vi.advanceTimersByTime(500);
const see = (sort: HouseSort, state: CharacterState): void => {
  current = state;
  sort.onCharacter(state);
  drain();
};
/** The search's answer, then the room as it stands. */
const searchedHere = (sort: HouseSort, state: CharacterState): void => {
  sort.onBlock(block('user-search-failed'));
  see(sort, state);
};
const arrive = (sort: HouseSort, room: RoomId): void => {
  here = room;
  sort.onWalkEnded(true, null);
  drain();
};

describe('sorting the ganghouse', () => {
  it('searches each room, carries each item to its room, and ends on a lap that moves nothing', () => {
    current = standing(['adamantite key', 'aegis shield'], []);
    const sort = make();
    expect(sort.start(current)).toBeNull();
    drain();
    expect(sent).toEqual(['search']);

    searchedHere(sort, current);
    expect(sent.slice(1)).toEqual(['get adamantite key']);
    see(sort, standing(['aegis shield'], ['adamantite key']));
    expect(sent.at(-1)).toBe('get aegis shield');
    see(sort, standing([], ['adamantite key', 'aegis shield']));
    expect(walks).toEqual(['1/2']);

    arrive(sort, '1/2');
    searchedHere(sort, current);
    expect(sent.at(-1)).toBe('drop adamantite key');
    see(sort, standing(['adamantite key'], ['aegis shield']));
    expect(walks).toEqual(['1/2', '1/3']);

    arrive(sort, '1/3');
    searchedHere(sort, current);
    expect(sent.at(-1)).toBe('drop aegis shield');
    see(sort, standing(['aegis shield'], []));
    expect(notices).toContain(t('automation.houseSort.lap', { lap: 2, carried: 0 }));

    // The second lap finds everything in its room and ends the sort.
    for (const [room, floor] of [
      ['1/1', []],
      ['1/2', ['adamantite key']],
      ['1/3', ['aegis shield']]
    ] as const) {
      arrive(sort, room);
      searchedHere(sort, standing(floor, []));
    }
    expect(sort.busy).toBe(false);
    expect(notices.at(-1)).toBe(t('automation.houseSort.done', { moved: 4, laps: 2 }));
    expect(decisions.at(-1)).toMatchObject({ action: 'sort the ganghouse', acted: true });
    expect(sent.filter((command) => command.startsWith('drop'))).toHaveLength(2);
  });

  it('leaves an item no one realm row names, and says so once', () => {
    current = standing(['moldy key'], []);
    const sort = make();
    sort.start(current);
    drain();
    searchedHere(sort, current);
    expect(sent).toEqual(['search']);
    expect(notices).toContain(t('automation.houseSort.unknown', { item: 'moldy key' }));
    expect(walks).toEqual(['1/2']);
  });

  it('never drops what the character carried in', () => {
    here = '1/2';
    current = standing([], ['adamantite key']);
    const sort = make();
    sort.start(current);
    drain();
    expect(walks).toEqual(['1/1']);
    arrive(sort, '1/1');
    searchedHere(sort, current);
    arrive(sort, '1/2');
    searchedHere(sort, current);
    expect(sent.filter((command) => command.startsWith('drop'))).toEqual([]);
  });

  it('refuses outside a ganghouse, said and traced', () => {
    const why = t('automation.houseSort.refusalNotInHouse');
    const sort = make({ plan: () => why });
    expect(sort.start(current)).toBe(why);
    expect(notices).toEqual([t('automation.houseSort.refused', { why })]);
    expect(decisions.at(-1)).toMatchObject({ acted: false });
    expect(sent).toEqual([]);
  });

  /* Festus, 2026-12-06: `You cannot carry that much!` to each of nineteen talismans, five seconds apiece. */
  it('ends a room’s take at the first get the pack does not confirm', () => {
    current = standing(['adamantite key', 'aegis shield'], []);
    const sort = make();
    sort.start(current);
    drain();
    searchedHere(sort, current);
    expect(sent.at(-1)).toBe('get adamantite key');
    vi.advanceTimersByTime(tuning().houseSort.confirmMs);
    see(sort, current);
    expect(sent).not.toContain('get aegis shield');
    expect(notices).toContain(
      t('automation.houseSort.notTaken', {
        items: 'adamantite key, aegis shield',
        place: 'room 1/1'
      })
    );
    expect(walks).toEqual(['1/2']);
  });

  /* The server states the load only in a listing: 3793 stood through 8,000 picked up. */
  it('counts what it has picked up since the listing against the free weight', () => {
    const heavy = (state: CharacterState): CharacterState => ({
      ...state,
      room: {
        ...state.room,
        items: state.room.items.map((each) => ({ ...each, encumbrance: 60 }))
      },
      inventory: { ...state.inventory, encumbrance: 0, encumbranceMax: 100 }
    });
    current = heavy(standing(['adamantite key', 'aegis shield'], []));
    const sort = make();
    sort.start(current);
    drain();
    searchedHere(sort, current);
    // One fits; the listing's figure stays 0 while the key is in the pack.
    expect(sent.slice(1)).toEqual(['get adamantite key']);
    see(sort, heavy(standing(['aegis shield'], ['adamantite key'])));
    arrive(sort, '1/2');
    searchedHere(sort, heavy(standing([], ['adamantite key'])));
    see(sort, heavy(standing(['adamantite key'], [])));
    arrive(sort, '1/3');
    searchedHere(sort, heavy(standing([], [])));
    // Lap two: the key was dropped, so the shield fits.
    arrive(sort, '1/1');
    searchedHere(sort, heavy(standing(['aegis shield'], [])));
    expect(sent.at(-1)).toBe('get aegis shield');
  });

  it('shows where it stands on the card, and a stop says what is still carried', () => {
    const changed = vi.fn();
    current = standing(['adamantite key'], []);
    const sort = new HouseSort(true, queue, planner(), {
      notice: (message) => notices.push(message),
      changed
    });
    expect(sort.view).toMatchObject({ on: false, status: 'off' });
    sort.start(current);
    drain();
    expect(sort.view).toMatchObject({ on: true, status: 'searching', lap: 1 });
    searchedHere(sort, current);
    expect(sort.view.status).toBe('taking');
    see(sort, standing([], ['adamantite key']));
    expect(sort.view).toMatchObject({ status: 'walking', moved: 1, carried: 1 });
    sort.stop('stopped by the player.');
    expect(notices.at(-1)).toBe(
      t('automation.houseSort.endedStoppedCarrying', {
        why: 'stopped by the player.',
        items: 'adamantite key'
      })
    );
    expect(sort.view.on).toBe(false);
    expect(changed).toHaveBeenCalled();
  });
});

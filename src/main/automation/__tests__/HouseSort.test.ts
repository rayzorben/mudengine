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
import type { ReportItem } from '../../../shared/houseReport';
import type { HouseSortPlan, SortCategory, SortPlace } from '../../../shared/houseSort';
import type { RoomId, Route } from '../../../shared/world';

const automation: AutomationConfig = {
  ...DEFAULT_CONFIG.automation,
  pacing: { window: 8, minGapMs: 0, ackTimeoutMs: 1000 }
};

/** A corridor: 1/1, the room past the door (spare), 1/2 for keys, 1/3 for plate. */
const PLAN: HouseSortPlan = {
  house: 5,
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

/** `state` with a search having turned up `hidden` in the room. */
function found(state: CharacterState, hidden: readonly string[]): CharacterState {
  return { ...state, room: { ...state.room, hidden: hidden.map((name) => wireItem(name)) } };
}

let sent: string[];
let notices: string[];
let decisions: SafetyDecision[];
let queue: CommandQueue;
let here: RoomId;
let walks: RoomId[];
let current: CharacterState;
/** What each item weighs by its realm row; unlisted, the realm states none. */
let weights: Record<string, number>;
/** A room a bare Enter asked for is still to print. */
let rereadOwed: boolean;
/** The character's record of what an ended sort left in the pack. */
let kept: string[];
/** The house's report as the sort wrote it: the houses begun, and each room's floor as left. */
let begun: number[];
let reported: Array<{ room: RoomId; items: readonly ReportItem[] }>;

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
  weightOf: (item) => weights[item.name] ?? null,
  rereadOwed: () => rereadOwed,
  leftovers: { recall: () => kept, keep: (names) => void (kept = [...names]) },
  report: {
    begin: (plan) => void begun.push(plan.house),
    seen: (room, items) => void reported.push({ room, items })
  },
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
  weights = {};
  rereadOwed = false;
  kept = [];
  begun = [];
  reported = [];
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
/** Each of the room's searches answered, then the room as it stands. */
const searchedHere = (sort: HouseSort, state: CharacterState): void => {
  for (let search = 0; search < tuning().houseSort.searches; search += 1) {
    sort.onBlock(block('user-search-failed'));
    see(sort, state);
  }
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
    expect(sent.slice(2)).toEqual(['get adamantite key']);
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
    expect(sent).toEqual(['search', 'search']);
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
  it('ends a room’s take at the first get the pack does not confirm, with no line arriving', () => {
    current = standing(['adamantite key', 'aegis shield'], []);
    const sort = make();
    sort.start(current);
    drain();
    searchedHere(sort, current);
    expect(sent.at(-1)).toBe('get adamantite key');
    // Nothing is read off the wire: the sort's own clock ends the wait (he had to press Enter).
    vi.advanceTimersByTime(tuning().houseSort.confirmMs + tuning().houseSort.pollMs);
    expect(sent).not.toContain('get aegis shield');
    expect(notices).toContain(
      t('automation.houseSort.notTaken', {
        items: 'adamantite key, aegis shield',
        place: 'room 1/1'
      })
    );
    expect(walks).toEqual(['1/2']);
  });

  it('ends the take the moment the server refuses the get in words', () => {
    current = standing(['adamantite key', 'aegis shield'], []);
    const sort = make();
    sort.start(current);
    drain();
    searchedHere(sort, current);
    expect(sent.at(-1)).toBe('get adamantite key');
    sort.onBlock(block('command-refused'));
    expect(sent).not.toContain('get aegis shield');
    expect(walks).toEqual(['1/2']);
  });

  /* 20:23:11: the search went out ahead of the room the walker's Enter was owed, and its answer was read as that room's floor. */
  it('holds the search while a room a bare Enter asked for is still to print', () => {
    rereadOwed = true;
    const sort = make();
    sort.start(current);
    drain();
    expect(sent).toEqual([]);
    rereadOwed = false;
    see(sort, current);
    expect(sent).toEqual(['search']);
  });

  it('searches anyway once the owed room has not printed for as long as a search is waited', () => {
    rereadOwed = true;
    const sort = make();
    sort.start(current);
    drain();
    expect(sent).toEqual([]);
    expect(notices).toContain(t('automation.houseSort.waitingForRoom', { place: 'room 1/1' }));
    vi.advanceTimersByTime(tuning().houseSort.searchMs + tuning().houseSort.pollMs);
    expect(sent).toEqual(['search']);
    expect(sort.busy).toBe(true);
  });

  it('drops nothing on a death or a walk away, and keeps what it holds for the next sort', () => {
    current = standing(['adamantite key'], []);
    const sort = make();
    sort.start(current);
    drain();
    searchedHere(sort, current);
    see(sort, standing([], ['adamantite key']));
    sent = [];
    sort.abandon('the character died.');
    drain();
    expect(sort.busy).toBe(false);
    expect(sent).toEqual([]);
    expect(kept).toEqual(['adamantite key']);
  });

  it('keeps the record of the last sort whole while no listing has read the pack', () => {
    kept = ['adamantite key'];
    const unread = standing([], []);
    current = { ...unread, inventory: { ...unread.inventory, listedAt: null } };
    const sort = make();
    sort.start(current);
    drain();
    expect(sent).toEqual(['search']);
    searchedHere(sort, current);
    expect(kept).toEqual(['adamantite key']);
  });

  /* The server states the load only in a listing: 3793 stood through 8,000 picked up. */
  it('fills the pack to nine tenths of its limit by the realm’s weights, counting what it picked up', () => {
    weights = { 'adamantite key': 45, 'aegis shield': 45 };
    const heavy = (state: CharacterState): CharacterState => ({
      ...state,
      inventory: { ...state.inventory, encumbrance: 0, encumbranceMax: 100 }
    });
    current = heavy(standing(['adamantite key', 'aegis shield'], []));
    const sort = make();
    sort.start(current);
    drain();
    searchedHere(sort, current);
    // Both would fit under 100; a lap stops short of 90, so one goes, and the listing's 0 still stands.
    expect(sent.slice(2)).toEqual(['get adamantite key']);
    expect(notices).toContain(t('automation.houseSort.tooHeavy', { count: 1, place: 'room 1/1' }));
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

  /* The user, 2026-12-06: "i should never retain ganghouse items even if the sort failed". */
  it('drops everything it holds where it stands when stopped, then ends', () => {
    current = standing(['adamantite key'], []);
    const sort = make();
    sort.start(current);
    drain();
    searchedHere(sort, current);
    see(sort, standing([], ['adamantite key']));
    expect(kept).toEqual(['adamantite key']);
    sort.stop('you asked it to.');
    drain();
    expect(sent.at(-1)).toBe('drop adamantite key');
    expect(sort.view).toMatchObject({ on: true, status: 'dumping' });
    see(sort, standing(['adamantite key'], []));
    expect(sort.busy).toBe(false);
    expect(kept).toEqual([]);
    expect(notices.at(-1)).toBe(
      t('automation.houseSort.endedStopped', { why: 'you asked it to.' })
    );
  });

  it('keeps what a lost link left in the pack, and the next sort puts it down first', () => {
    current = standing(['adamantite key'], []);
    const first = make();
    first.start(current);
    drain();
    searchedHere(first, current);
    see(first, standing([], ['adamantite key']));
    first.onCharacter({ ...current, phase: 'unknown' });
    expect(first.busy).toBe(false);
    expect(kept).toEqual(['adamantite key']);
    expect(notices.at(-1)).toBe(
      t('automation.houseSort.stillCarrying', { items: 'adamantite key' })
    );

    sent = [];
    current = standing([], ['adamantite key']);
    const second = make();
    second.start(current);
    drain();
    expect(sent).toEqual(['drop adamantite key']);
    see(second, standing(['adamantite key'], []));
    expect(kept).toEqual([]);
    expect(sent.at(-1)).toBe('search');
  });

  /* The user, 2026-12-06: after each sort, a report of the layout and every room's items. */
  it('reports each room’s floor as it leaves it: what belongs elsewhere, what nothing names', () => {
    // The shield is too heavy to take, so it stays in the wrong room and is reported there.
    weights = { 'aegis shield': 500 };
    const state = standing(['aegis shield', 'moldy key', 'adamantite key'], []);
    current = { ...state, inventory: { ...state.inventory, encumbrance: 0, encumbranceMax: 100 } };
    const sort = make();
    sort.start(current);
    drain();
    expect(begun).toEqual([5]);
    searchedHere(sort, current);
    const taken = standing(['aegis shield', 'moldy key'], ['adamantite key']);
    see(sort, { ...taken, inventory: { ...taken.inventory, encumbrance: 0, encumbranceMax: 100 } });
    expect(reported).toEqual([
      {
        room: '1/1',
        items: [
          { name: 'aegis shield', count: 1, hidden: false, belongs: '1/3', unknown: false },
          { name: 'moldy key', count: 1, hidden: false, belongs: null, unknown: true }
        ]
      }
    ]);
  });

  /* Festus, 2026-12-12 03:29: glowing vine, bubbling blue potion and the keys stayed hidden in their own rooms. */
  it('picks up what a search turned up in its own room and drops it there in the open', () => {
    const sort = make();
    sort.start(current);
    drain();
    searchedHere(sort, current);
    arrive(sort, '1/2');
    searchedHere(sort, found(standing([], []), ['adamantite key']));
    expect(sent.at(-1)).toBe('get adamantite key');
    see(sort, standing([], ['adamantite key']));
    expect(sent.at(-1)).toBe('drop adamantite key');
    expect(sort.view.status).toBe('dropping');
    see(sort, standing(['adamantite key'], []));
    expect(walks).toEqual(['1/2', '1/3']);
    expect(reported.at(-1)).toEqual({
      room: '1/2',
      items: [{ name: 'adamantite key', count: 1, hidden: false, belongs: null, unknown: false }]
    });
    expect(notices).toContain(
      t('automation.houseSort.dropped', { items: 'adamantite key', place: 'room 1/2' })
    );
  });

  it('carries what a search turned up in the wrong room to its room', () => {
    const sort = make();
    sort.start(current);
    drain();
    searchedHere(sort, found(standing(['adamantite key'], []), ['adamantite key', 'moldy key']));
    // Both copies of the key, open and found; the name no row answers to is uncovered here.
    expect(sent.slice(2)).toEqual(['get adamantite key']);
    see(sort, found(standing([], ['adamantite key']), ['adamantite key', 'moldy key']));
    see(sort, found(standing([], ['adamantite key', 'adamantite key']), ['moldy key']));
    expect(sent.at(-1)).toBe('get moldy key');
    see(sort, standing([], ['adamantite key', 'adamantite key', 'moldy key']));
    expect(sent.at(-1)).toBe('drop moldy key');
    see(sort, standing(['moldy key'], ['adamantite key', 'adamantite key']));
    expect(walks).toEqual(['1/2']);
    expect(sort.view.carried).toBe(2);
  });

  /* A `get` takes the open copies of a name first, so fewer than all would move only those. */
  it('takes every copy of a name its room also lists in the open, or none of them', () => {
    weights = { 'adamantite key': 50 };
    const sort = make();
    sort.start(current);
    drain();
    searchedHere(sort, current);
    arrive(sort, '1/2');
    const light = (state: CharacterState): CharacterState => ({
      ...state,
      inventory: { ...state.inventory, encumbrance: 0, encumbranceMax: 100 }
    });
    // One fits under 90 and two do not, so neither is asked for.
    searchedHere(sort, light(found(standing(['adamantite key'], []), ['adamantite key'])));
    expect(sent.filter((command) => command.startsWith('get'))).toEqual([]);
    expect(notices).toContain(t('automation.houseSort.tooHeavy', { count: 1, place: 'room 1/2' }));
    expect(walks).toEqual(['1/2', '1/3']);
  });

  it('shows where it stands on the card', () => {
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
    expect(changed).toHaveBeenCalled();
  });
});

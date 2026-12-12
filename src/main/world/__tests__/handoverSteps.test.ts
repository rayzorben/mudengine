import { describe, expect, it } from 'vitest';

import type { Gate } from '../../../shared/gates';
import type { Quest, QuestStep } from '../../../shared/quests';
import type { ItemHandover } from '../../../shared/world';
import { handoverSteps } from '../navigation/handoverSteps';
import { asksShut, handsOver, wantedFirst, type ItemSource } from '../navigation/sources';
import { WorldGraph } from '../WorldGraph';

const AT_ELEVEN: Gate = {
  kind: 'ability',
  id: 134,
  atLeast: 11,
  atMost: 11,
  name: 'DaoLordQuest'
};
const step = (extra: Partial<QuestStep>): QuestStep => ({
  block: 1,
  say: [],
  needs: [],
  takes: [],
  gives: [],
  ...extra
});
const quest = (steps: QuestStep[]): Quest => ({ id: 134, name: 'DaoLordQuest', steps }) as Quest;
const BAND = 1180;
const orfeo: ItemHandover = {
  kind: 'asked',
  who: 'Orfeo Talespinner',
  room: '6/126',
  say: ['dao', 'dao lord']
};

describe('the quest steps behind a handover', () => {
  const steps = handoverSteps(() => [
    quest([
      step({ who: 'nekojin elder', room: '12/59', say: ['traders'] }),
      step({
        who: 'Orfeo Talespinner',
        room: '6/126',
        say: ['dao', 'pharaoh'],
        needs: [AT_ELEVEN],
        gives: [{ kind: 'item', id: BAND }]
      }),
      step({
        room: '1/163',
        say: ['pledge good'],
        needs: [],
        gives: [{ kind: 'item', id: 642 }],
        ways: [
          {
            needs: [{ kind: 'class', id: 3, is: true }],
            takes: [],
            gives: [{ kind: 'item', id: 643 }]
          }
        ]
      }),
      step({ kill: 'Dao Lord', room: '12/2251', gives: [{ kind: 'item', id: 99 }] })
    ])
  ]);

  it('gives the gates of the step that hands the item over there', () => {
    expect(steps(BAND, orfeo)).toEqual([[AT_ELEVEN]]);
  });

  it('gives none for another item, room, owner or word', () => {
    expect(steps(7, orfeo)).toEqual([]);
    expect(steps(BAND, { ...orfeo, room: '6/127' })).toEqual([]);
    expect(steps(BAND, { ...orfeo, who: 'smith' })).toEqual([]);
    expect(steps(BAND, { ...orfeo, say: ['wristband'] })).toEqual([]);
  });

  it("reads a room's own phrase, and a class's way with its gates added", () => {
    const pledge: ItemHandover = { kind: 'said', room: '1/163', say: ['pledge good'] };
    expect(steps(642, pledge)).toEqual([[]]);
    expect(steps(643, pledge)).toEqual([[{ kind: 'class', id: 3, is: true }]]);
  });

  it('leaves a death out: no words reach it', () => {
    expect(steps(99, { kind: 'killed', who: 'Dao Lord', room: '12/2251' })).toEqual([]);
  });
});

describe('whether an ask hands the item over to this character', () => {
  const ask: ItemSource = { kind: 'ask', room: '6/126', say: 'ask Orfeo dao', gates: [AT_ELEVEN] };
  const at = (rank: number) => ({ counters: { sums: { 134: rank }, complete: true } });
  const BAND_ITEM = { id: BAND, name: 'sunstone wristband' };
  const NAMES = { itemName: (item: number) => (item === 811 ? 'opal brooch' : undefined) };

  it('is shut while nobody has read the rank, and short of it or past it', () => {
    expect(handsOver(ask, {})).toBe(false);
    expect(handsOver(ask, { counters: null })).toBe(false);
    expect(handsOver(ask, at(1))).toBe(false);
    expect(handsOver(ask, at(12))).toBe(false);
    expect(asksShut([ask], at(1), BAND_ITEM, NAMES)).toEqual({ kind: 'unearned', item: BAND_ITEM });
  });

  it('is open at the rank, and for an ask no step stands behind', () => {
    expect(handsOver(ask, at(11))).toBe(true);
    expect(asksShut([ask], at(11), BAND_ITEM, NAMES)).toBeNull();
    expect(handsOver({ kind: 'ask', room: '1/2', say: 'ask smith key' }, {})).toBe(true);
  });

  it('is open on a roll, which can be tried again', () => {
    const rolled: ItemSource = {
      kind: 'ask',
      room: '1/2',
      say: 'search shelf',
      gates: [{ kind: 'roll', stat: 'intellect', value: 30 }]
    };
    expect(handsOver(rolled, { stats: { intellect: 60 } })).toBe(true);
  });

  /*
   * Festus, 2026-12-11: `ask sleazy shopkeeper brooch` takes the opal brooch
   * for the glowing key, and he was sent to ask without one.
   */
  it('is shut for an item the words take, which is named as what to fetch first', () => {
    const brooch: ItemSource = {
      kind: 'ask',
      room: '8/486',
      say: 'ask sleazy shopkeeper brooch',
      gates: [{ kind: 'carry', item: 811 }],
      takes: [811]
    };
    const without = { keys: [] as number[], packKnown: true };
    expect(handsOver(brooch, without)).toBe(false);
    expect(wantedFirst(brooch, without)).toEqual([811]);
    // A pack nobody has listed is taken to lack it.
    expect(wantedFirst(brooch, {})).toEqual([811]);
    const key = { id: 808, name: 'glowing key' };
    expect(asksShut([brooch], without, key, NAMES)).toEqual({
      kind: 'wants',
      item: key,
      wants: [{ id: 811, name: 'opal brooch' }]
    });
    expect(handsOver(brooch, { keys: [811], packKnown: true })).toBe(true);
    // A rank short as well is nothing a fetch mends.
    const ranked: ItemSource = { ...brooch, gates: [...brooch.gates!, AT_ELEVEN] };
    expect(wantedFirst(ranked, without)).toBeNull();
    expect(asksShut([ranked], without, key, NAMES)).toEqual({ kind: 'unearned', item: key });
    // Of two asks, the one a fetch mends is the one said.
    expect(asksShut([ranked, brooch], without, key, NAMES)).toMatchObject({ kind: 'wants' });
  });

  it('says nothing is unearned of an item no words give', () => {
    expect(asksShut([{ kind: 'buy', room: '1/1' }], {}, BAND_ITEM, NAMES)).toBeNull();
  });
});

/*
 * 2026-12-10, Yang on OmniverseBBS at rank 1 of the Dao Lord quest, the
 * sunstone wristband left on the corpse: every walk across the Scorching
 * Desert first went 82 steps to Orfeo Talespinner to `ask dao`, which hands
 * the wristband over at rank 11 only.
 */
describe('the sunstone wristband on the shipped MajorMUD world', () => {
  const world = WorldGraph.load('resources/world/majormud.jsonl.gz');
  const walker = { keys: [] as number[], packKnown: true };

  it('carries the Dao Lord rank on the ask', () => {
    expect(world.itemSources(BAND)).toEqual([
      { kind: 'ask', room: '6/126', say: 'ask Orfeo Talespinner dao', gates: [AT_ELEVEN] }
    ]);
  });

  it('is asked for nowhere by a character whose rank is unread or short', () => {
    expect(world.itemAsks(BAND, '6/1249', walker)).toEqual([]);
    const early = { ...walker, counters: { sums: { 134: 1 }, complete: true } };
    expect(world.itemAsks(BAND, '6/1249', early)).toEqual([]);
  });

  it('is asked of Orfeo Talespinner at rank 11', () => {
    const ready = { ...walker, counters: { sums: { 134: 11 }, complete: true } };
    expect(world.itemAsks(BAND, '6/1249', ready)).toMatchObject([
      { room: '6/126', roomName: 'Common Room', say: 'ask Orfeo Talespinner dao' }
    ]);
  });

  /* Positive control for the filter: an ask no quest step stands behind is still offered. */
  it('still offers an ask no step stands behind', () => {
    const fork = world.itemIdNamed('titanium fork')!;
    expect(world.itemSources(fork)).toContainEqual({
      kind: 'ask',
      room: '6/644',
      say: 'ask gnome inventor forks'
    });
    expect(world.itemAsks(fork, '6/645', walker)).toMatchObject([{ room: '6/644' }]);
  });
});

describe("the sleazy shopkeeper's glowing key on the shipped Paradigm world", () => {
  const world = WorldGraph.load('resources/world/paradigm.jsonl.gz');
  const KEY = 808;
  const BROOCH = 811;

  it('carries the opal brooch the words take', () => {
    expect(world.itemSources(KEY)).toEqual([
      {
        kind: 'ask',
        room: '8/486',
        say: 'ask sleazy shopkeeper brooch',
        gates: [{ kind: 'carry', item: BROOCH }],
        takes: [BROOCH]
      }
    ]);
  });

  it('is asked for only by a character carrying the brooch', () => {
    expect(world.itemAsks(KEY, '8/481', { keys: [], packKnown: true })).toEqual([]);
    expect(world.itemAsks(KEY, '8/481', { keys: [BROOCH], packKnown: true })).toMatchObject([
      { room: '8/486', say: 'ask sleazy shopkeeper brooch' }
    ]);
  });
});

/**
 * WorldGraph: the items a step wants and the order it fetches them in.
 * Helpers and hooks: `WorldGraph.harness.ts`.
 */
import { describe, expect, it } from 'vitest';
import { WorldGraph } from '../WorldGraph';
import type { Traveller } from '../WorldGraph';
import type { Route, RouteBlock } from '../../../shared/world';
import { itemsWanted, needsAlong } from '../../../shared/world';
import { tuning } from '../../app/tuning';
import type { PlanItem, QuestStep } from '../../../shared/quests';
import { WINS, makeWorld } from './WorldGraph.harness';

describe('itemsWanted', () => {
  const route = (over: Partial<Route>): Route => ({
    steps: [],
    cost: 0,
    blocked: false,
    ...over
  });
  const door: RouteBlock = {
    kind: 'door',
    at: '1/1',
    to: '1/2',
    name: 'Massive Doors',
    pickDifficulty: 81,
    picklocks: 0,
    strength: null,
    keyId: 593,
    itemName: 'black serpent key'
  };
  const raft = {
    id: 5,
    spell: 'drowning',
    rooms: 4,
    share: 0.2,
    unread: false,
    summons: false,
    relocates: false,
    needs: [{ id: 41, name: 'log raft' }],
    needsSpell: []
  };

  it('names what a plan crossing a keyed door wants, with no alternative to hang it on', () => {
    // The reported case: the only way to the bank is through the lock, so
    // there is no `carrying` route and the plan itself is the errand.
    expect(itemsWanted(route({ walls: [door] }))).toEqual([{ id: 593, name: 'black serpent key' }]);
  });

  it('puts the door the walker stops at before the spell it merely walks past', () => {
    expect(itemsWanted(route({ walls: [door], hazards: [raft] }))[0]?.name).toBe(
      'black serpent key'
    );
  });

  /*
   * Every one, not the first (todo 804): a way through three keyed doors
   * fetched the first key and walked into the second.
   */
  it('lists everything the way wants, each once, doors before spells', () => {
    const gate: RouteBlock = { ...door, at: '1/5', to: '1/6', keyId: 170, itemName: 'iron key' };
    expect(itemsWanted(route({ walls: [door, gate, door], hazards: [raft] }))).toEqual([
      { id: 593, name: 'black serpent key' },
      { id: 170, name: 'iron key' },
      { id: 41, name: 'log raft' }
    ]);
    expect(itemsWanted(route({}))).toEqual([]);
  });

  /*
   * A room spell's `needs` are alternatives — any one stops it (on review):
   * the river's raft, skiff, canoe and punt. One per spell, not all four.
   */
  it('asks for one of the things that stop a spell, not every one', () => {
    const river = { ...raft, needs: [...raft.needs, { id: 42, name: 'wooden skiff' }] };
    expect(itemsWanted(route({ hazards: [river] }))).toEqual([{ id: 41, name: 'log raft' }]);
  });

  it('asks for a keyed way’s keys only where its own steps reach the door', () => {
    const keyed = route({
      steps: [
        { from: '1/1', to: '1/2', requirement: null },
        { from: '1/2', to: '1/3', requirement: { kind: 'key', raw: 'Key: 593', keyId: 593 } }
      ] as unknown as Route['steps'],
      needs: [{ id: 593, name: 'black serpent key' }]
    });
    expect(needsAlong(keyed)).toEqual([{ id: 593, name: 'black serpent key' }]);
    expect(needsAlong({ ...keyed, steps: keyed.steps.slice(0, 1) })).toEqual([]);
  });

  /* Festus, 2026-12-11: the opal brooch is on no step, and the glowing key is given for it. */
  it('asks for what a key is given for, ahead of the key', () => {
    const keyed = route({
      steps: [
        { from: '8/1', to: '8/2', requirement: null },
        { from: '8/2', to: '8/3', requirement: { kind: 'key', raw: 'Key: 808', keyId: 808 } }
      ] as unknown as Route['steps'],
      needs: [
        { id: 811, name: 'opal brooch' },
        { id: 808, name: 'glowing key' },
        { id: 7, name: 'something for another way' }
      ],
      fetches: [
        {
          item: { id: 811, name: 'opal brooch' },
          roomName: 'Barracks',
          after: 0,
          how: 'kill',
          monster: 'captain of the guard'
        },
        {
          item: { id: 808, name: 'glowing key' },
          roomName: 'Musty Store',
          after: 0,
          how: 'ask',
          wants: [811]
        }
      ]
    });
    expect(needsAlong(keyed)).toEqual([
      { id: 811, name: 'opal brooch' },
      { id: 808, name: 'glowing key' }
    ]);
    expect(itemsWanted(keyed).map((item) => item.id)).toEqual([811, 808]);
    expect(needsAlong({ ...keyed, steps: keyed.steps.slice(0, 1) })).toEqual([]);
  });

  it('reads a hazard when nothing walls the way', () => {
    expect(itemsWanted(route({ hazards: [raft] }))).toEqual([{ id: 41, name: 'log raft' }]);
  });

  it('asks for nothing on account of what a cheaper way needed', () => {
    // `blocks` on a walkable plan is another route's errand, and that route is
    // offered as `carrying` where there is one.
    expect(itemsWanted(route({ blocks: [door] }))).toEqual([]);
  });
});

/*
 * A lever that wants an item — Paradigm's `hold up talisman` north out of
 * 2/687, `lift up talisman (Item: 815)` in the realm's own cell. The server
 * refuses the phrase without the item in the pack, so for a listed pack
 * lacking it the passage is a wall, and the refusal names the item; with it,
 * the passage costs what a lever costs; unlisted, it is an unevaluated gate
 * like a keyed door nobody has looked in the pack for (todo 13).
 */
/**
 * The order a step's several items are best fetched in — todo 01.
 *
 * The corridor is seven rooms, the asker is at one end, and the two things the
 * step wants sit either side of where the character is standing. Chosen so
 * that **nearest-first is wrong**: the near shop is one move away and taking
 * it first costs eleven moves in all, while walking past it to the far one
 * costs nine. A greedy solver passes every other assertion here and fails this
 * one, which is why the fixture is not symmetric.
 */
describe('the order a step fetches its items in', () => {
  /** `count` rooms on map 1, linked east and west, so a walk can turn round. */
  function street(count: number): Array<Record<string, unknown>> {
    return Array.from({ length: count }, (_, i) => ({
      m: 1,
      r: i + 1,
      n: `Room ${i + 1}`,
      x: {
        ...(i + 1 < count ? { e: { m: 1, r: i + 2 } } : {}),
        ...(i > 0 ? { w: { m: 1, r: i } } : {})
      }
    }));
  }

  /** The street, with a shop in room 3 and another in room 7. */
  function errandWorld(step: Record<string, unknown>): WorldGraph {
    const rooms = street(7).map((room) =>
      room['r'] === 3 ? { ...room, s: 1 } : room['r'] === 7 ? { ...room, s: 2 } : room
    );
    return makeWorld(
      rooms,
      {
        items: [
          { id: 10, n: 'near thing' },
          { id: 11, n: 'far thing' },
          { id: 12, n: 'thing from nowhere' }
        ],
        shops: [
          { id: 1, n: 'Near Shop', items: [10], t: 0 },
          { id: 2, n: 'Far Shop', items: [11], t: 0 }
        ],
        quests: [{ id: 131, name: 'ErrandQuest', steps: [step] }]
      },
      25
    );
  }

  const both = {
    block: 1,
    say: [],
    needs: [
      { kind: 'carry', item: 10, name: 'near thing' },
      { kind: 'carry', item: 11, name: 'far thing' }
    ],
    takes: [],
    gives: [],
    who: 'Morukai',
    room: '1/1'
  };

  const stepOf = (graph: WorldGraph): QuestStep => graph.quests()[0]!.steps[0]!;

  /*
   * One step of a plan: what it gathers and how, where it happens, whether
   * the way there from the step before exists. Priced from the room handed
   * in, never from anywhere it guesses.
   */
  describe('a plan step', () => {
    const asker = {
      block: 1,
      say: ['box'],
      needs: [],
      takes: [{ id: 10, name: 'near thing' }],
      gives: [],
      who: 'Morukai',
      room: '1/7'
    };

    it('gathers the key the way to the step wants, where the navigation engine gets it', () => {
      const step = { ...asker, takes: [] };
      const locked = makeWorld(
        street(7).map((room) =>
          room['r'] === 3
            ? { ...room, s: 1 }
            : room['r'] === 6
              ? { ...room, x: { w: { m: 1, r: 5 }, e: { m: 1, r: 7, i: 'Key: 10', k: 10 } } }
              : room
        ),
        {
          items: [{ id: 10, n: 'near thing' }],
          shops: [{ id: 1, n: 'Near Shop', items: [10], t: 0 }],
          quests: [{ id: 131, name: 'ErrandQuest', steps: [step] }]
        },
        25
      );
      const quest = locked.quests()[0]!;
      const traveller: Traveller = { keys: [], packKnown: true };
      const planned = locked.planStep(quest, stepOf(locked), '1/1', [], traveller, WINS);
      expect(planned.reachable).toBe(true);
      expect(planned.items).toEqual([
        {
          id: 10,
          name: 'near thing',
          held: false,
          hand: false,
          source: { how: 'buy', shops: ['Near Shop'], at: { room: '1/3', place: 'Room 3' } }
        }
      ]);
    });

    it('buys a stocked item at the counter least off the road, and prices the way there', () => {
      const graph = errandWorld(asker);
      const quest = graph.quests()[0]!;
      const planned = graph.planStep(quest, stepOf(graph), '1/1', null, {}, WINS);
      expect(planned.act).toEqual({ verb: 'ask', who: 'Morukai', say: 'box' });
      expect(planned.at).toEqual({ room: '1/7', place: 'Room 7' });
      expect(planned.reachable).toBe(true);
      expect(planned.moves).toBe(6);
      expect(planned.items).toHaveLength(1);
      expect(planned.items[0]?.source).toMatchObject({
        how: 'buy',
        shops: ['Near Shop'],
        at: { room: '1/3' },
        detour: 0
      });
      expect(planned.items[0]?.held).toBeNull();
      expect(planned.snags).toEqual([]);
    });

    it('says an item is carried, and asks for nothing else about it', () => {
      const graph = errandWorld(asker);
      const planned = graph.planStep(graph.quests()[0]!, stepOf(graph), '1/1', [10], {}, WINS);
      expect(planned.items[0]?.held).toBe(true);
      expect(planned.items[0]?.source).toEqual({ how: 'carried' });
    });

    it('says how many a party needs, and where more come from while the pack is short of one each', () => {
      const graph = errandWorld(asker);
      const quest = graph.quests()[0]!;
      const row = (carried: number) =>
        graph.planStep(
          quest,
          stepOf(graph),
          '1/1',
          [10],
          {},
          WINS,
          [],
          {},
          {
            size: 3,
            carried: () => carried
          }
        ).items[0];
      expect(row(1)).toMatchObject({ held: true, copies: 3, source: { how: 'buy' } });
      expect(row(3)).toMatchObject({ held: true, copies: 3, source: { how: 'carried' } });
    });

    it('asks for no more copies than the realm keeps, and none of what has no source', () => {
      const world = (item: object): PlanItem | undefined => {
        const graph = makeWorld(
          street(7),
          {
            items: [item],
            shops: [{ id: 1, n: 'Near Shop', items: [10], t: 0 }],
            quests: [{ id: 131, name: 'ErrandQuest', steps: [asker] }]
          },
          25
        );
        return graph.planStep(
          graph.quests()[0]!,
          stepOf(graph),
          '1/1',
          [],
          {},
          WINS,
          [],
          {},
          {
            size: 3,
            carried: () => 0
          }
        ).items[0];
      };
      expect(world({ id: 10, n: 'near thing' })?.copies).toBe(3);
      expect(world({ id: 10, n: 'near thing', lim: 1 })?.copies).toBeUndefined();
    });

    it('names an item the realm places nowhere as a snag, never a guess', () => {
      const graph = errandWorld({ ...asker, takes: [{ id: 12, name: 'thing from nowhere' }] });
      const planned = graph.planStep(graph.quests()[0]!, stepOf(graph), '1/1', null, {}, WINS);
      expect(planned.items[0]?.source).toEqual({ how: 'unplaced' });
      expect(planned.snags).toEqual([{ kind: 'unplaced', item: 'thing from nowhere' }]);
    });

    it('leaves the way unpriced for a character nobody has placed', () => {
      const graph = errandWorld(asker);
      const planned = graph.planStep(graph.quests()[0]!, stepOf(graph), null, null, {}, WINS);
      expect(planned.reachable).toBeNull();
      expect(planned.moves).toBeUndefined();
      // The counter is still named: the plan says how, only not how far.
      expect(planned.items[0]?.source).toMatchObject({ how: 'buy' });
    });

    it('reports a room the router cannot reach as unreachable, with its reason', () => {
      // An island: a room the realm holds and nothing leads to.
      const graph = makeWorld(
        [...street(3), { m: 1, r: 9, n: 'Island', x: {} }],
        {
          quests: [{ id: 131, name: 'IslandQuest', steps: [{ ...asker, room: '1/9', takes: [] }] }]
        },
        25
      );
      const planned = graph.planStep(graph.quests()[0]!, stepOf(graph), '1/1', null, {}, WINS);
      expect(planned.reachable).toBe(false);
      expect(planned.snags[0]).toMatchObject({ kind: 'unreachable' });
    });

    it('leaves a room the realm no longer holds unpriced, since the router cannot say', () => {
      const graph = errandWorld({ ...asker, room: '9/9', takes: [] });
      const planned = graph.planStep(graph.quests()[0]!, stepOf(graph), '1/1', null, {}, WINS);
      expect(planned.reachable).toBeNull();
      expect(planned.at).toEqual({ room: '9/9' });
    });

    /*
     * The desert in miniature (2026-09-21): two rooms on the only way cast a
     * spell that can move the character, stopped by a wristband nobody sells
     * and by the spell a waterskin casts; a third room casts a spell that
     * only summons. The plan buys the waterskin at the counter on the way,
     * says the desert is safe with it, and says nothing about the summons.
     */
    function desertWorld(): WorldGraph {
      const rooms = street(7).map((room) =>
        room['r'] === 3
          ? { ...room, s: 1 }
          : room['r'] === 4 || room['r'] === 5
            ? { ...room, sp: 683 }
            : room['r'] === 6
              ? { ...room, sp: 915 }
              : room
      );
      return makeWorld(
        rooms,
        {
          items: [
            { id: 283, n: 'waterskin', ab: [[43, 711]], type: 5, uses: 3 },
            { id: 1180, n: 'sunstone wristband' }
          ],
          shops: [{ id: 1, n: 'General Store', items: [283], t: 0 }],
          spells: [
            {
              id: 683,
              n: 'desert spell',
              hz: { r: { tp: [[null, null, [1180], [711]]] }, tp: 1 }
            },
            { id: 711, n: 'waterskin', dur: 600 },
            { id: 915, n: 'darkwood forest spell', hz: { sm: 1 } }
          ],
          quests: [{ id: 134, name: 'DesertQuest', steps: [{ ...asker, takes: [] }] }]
        },
        43
      );
    }

    /**
     * The session's own arithmetic, in miniature: every room spell prices as
     * a discouragement, summons included (`Errands.roomHazard`), so
     * `RouteHazard.share` is non-null for the summons and the plan has to
     * read the spell's facts to drop it, never the share.
     */
    const priced = (graph: WorldGraph): Traveller => ({
      packKnown: true,
      keys: [],
      hazard: (room) => (graph.hazardOf(room) === null ? null : 0.02)
    });

    it('says a room can move the character only where nothing in the pack stops it', () => {
      const graph = desertWorld();
      const kinds = (keys: number[]) =>
        graph
          .route('1/1', '1/7', { ...priced(graph), keys })
          .steps.flatMap((step) => step.hazardKind ?? []);
      expect(kinds([])).toContain('moves');
      expect(kinds([1180])).toEqual(kinds([]).filter((kind) => kind !== 'moves'));
    });

    it('buys what stops a spell on the way, and says the way is safe with it', () => {
      const graph = desertWorld();
      const planned = graph.planStep(
        graph.quests()[0]!,
        stepOf(graph),
        '1/1',
        [],
        priced(graph),
        WINS
      );
      expect(planned.reachable).toBe(true);
      expect(planned.items).toEqual([
        {
          id: 283,
          name: 'waterskin',
          held: false,
          hand: false,
          // The counter is on the way, so it costs the leg nothing.
          source: {
            how: 'buy',
            shops: ['General Store'],
            at: { room: '1/3', place: 'Room 3' },
            detour: 0
          },
          count: tuning().world.hazardSupplyCount,
          stops: 'desert spell'
        }
      ]);
      // The summons is scenery; the desert is named once, settled.
      expect(planned.snags).toEqual([
        {
          kind: 'hazard',
          spell: 'desert spell',
          rooms: 2,
          unread: false,
          moves: true,
          needs: ['sunstone wristband'],
          safeWith: 'waterskin'
        }
      ]);
    });

    /*
     * The reported run (2026-09-21): the plan bought the waterskin for the
     * leg and listed it after the step's own head, so the run hunted the
     * saracen raider across the desert first, unwatered. Here the asker
     * stands *before* the desert and only the hunt crosses it: the skin is
     * still bought, listed first, and the hunt starts at the ring's nearest
     * stop rather than the monster's first placement in the realm's order.
     */
    it("buys the way's supplies before the step's own items, and for the hunt's way too", () => {
      const rooms = street(8).map((room) =>
        room['r'] === 2
          ? { ...room, s: 1 }
          : room['r'] === 4 || room['r'] === 5
            ? { ...room, sp: 683 }
            : room['r'] === 7
              ? { ...room, lair: '(Max 2): 569,' }
              : room['r'] === 8
                ? { ...room, lair: '(Max 2): 569,' }
                : room
      );
      const graph = makeWorld(
        rooms,
        {
          items: [
            { id: 283, n: 'waterskin', ab: [[43, 711]], type: 5, uses: 3 },
            { id: 1152, n: 'saracen head' }
          ],
          shops: [{ id: 1, n: 'General Store', items: [283], t: 0 }],
          spells: [
            {
              id: 683,
              n: 'desert spell',
              hz: { r: { tp: [[null, null, [1180], [711]]] }, tp: 1 }
            },
            { id: 711, n: 'waterskin', dur: 600 }
          ],
          mobs: [{ n: 'saracen raider', hp: 250, i: [569], d: 'h', drops: ['saracen head'] }],
          quests: [
            {
              id: 134,
              name: 'HeadQuest',
              steps: [{ ...asker, room: '1/3', takes: [{ id: 1152, name: 'saracen head' }] }]
            }
          ]
        },
        43
      );
      const planned = graph.planStep(
        graph.quests()[0]!,
        stepOf(graph),
        '1/1',
        [],
        priced(graph),
        WINS
      );
      expect(planned.reachable).toBe(true);
      expect(planned.items.map((item) => item.name)).toEqual(['waterskin', 'saracen head']);
      expect(planned.items[0]).toMatchObject({
        source: { how: 'buy', at: { room: '1/2' }, detour: 0 },
        stops: 'desert spell'
      });
      expect(planned.items[1]?.source).toEqual({
        how: 'kill',
        mob: 'saracen raider',
        at: { room: '1/7', place: 'Room 7' }
      });
      // The desert is the hunt's, not the leg's, and it is named settled.
      expect(planned.snags).toEqual([
        expect.objectContaining({ kind: 'hazard', spell: 'desert spell', safeWith: 'waterskin' })
      ]);
      // Out to the lair (six), back to the asker from there (four), the
      // counter on the way: the step is every way it walks.
      expect(planned.moves).toBe(10);
    });

    /*
     * The hunt is the errand's lap, planned on the lap's traveller — the
     * shortest way, hazards unpriced — so the plan reads it on that traveller
     * (review, 2026-09-21). Read on the plan's own, which prices the desert,
     * the A* took the clean road round, met nothing and bought nothing, and
     * the run then walked the short way through the desert unwatered. Two
     * lairs: one four rooms off through the desert, one five off by the
     * clean road; the lap picks the near one, the plan must say so.
     */
    it("reads the hunt on the lap's traveller, not the plan's", () => {
      // 1 -e- 2 -e- 3 -e- 4 -e- 5(lair)      desert at 3 and 4
      // 1 -s- 6 -e- 7 -e- 8 -e- 9 -e- 10(lair)  the clean road, one longer
      const room = (r: number, n: string, x: Record<string, unknown>, more = {}) => ({
        m: 1,
        r,
        n,
        x,
        ...more
      });
      const e = (r: number) => ({ e: { m: 1, r } });
      const w = (r: number) => ({ w: { m: 1, r } });
      const rooms = [
        room(1, 'Start', { ...e(2), s: { m: 1, r: 6 } }, { s: 1 }),
        room(2, 'Road', { ...e(3), ...w(1) }),
        room(3, 'Desert', { ...e(4), ...w(2) }, { sp: 683 }),
        room(4, 'Desert', { ...e(5), ...w(3) }, { sp: 683 }),
        room(5, 'Near Lair', { ...w(4) }, { lair: '(Max 2): 569,' }),
        room(6, 'Clean Road', { ...e(7), n: { m: 1, r: 1 } }),
        room(7, 'Clean Road', { ...e(8), ...w(6) }),
        room(8, 'Clean Road', { ...e(9), ...w(7) }),
        room(9, 'Clean Road', { ...e(10), ...w(8) }),
        room(10, 'Far Lair', { ...w(9) }, { lair: '(Max 2): 569,' })
      ];
      const graph = makeWorld(
        rooms,
        {
          items: [
            { id: 283, n: 'waterskin', ab: [[43, 711]], type: 5, uses: 3 },
            { id: 1152, n: 'saracen head' }
          ],
          shops: [{ id: 1, n: 'General Store', items: [283], t: 0 }],
          spells: [
            {
              id: 683,
              n: 'desert spell',
              hz: { r: { tp: [[null, null, [1180], [711]]] }, tp: 1 }
            },
            { id: 711, n: 'waterskin', dur: 600 }
          ],
          mobs: [{ n: 'saracen raider', hp: 250, i: [569], d: 'h', drops: ['saracen head'] }],
          quests: [
            {
              id: 134,
              name: 'HeadQuest',
              steps: [{ ...asker, room: '1/1', takes: [{ id: 1152, name: 'saracen head' }] }]
            }
          ]
        },
        43
      );
      // The plan's traveller prices the desert dearly; the lap's prices nothing.
      const plan: Traveller = {
        packKnown: true,
        keys: [],
        hazard: (room) => (graph.hazardOf(room) === null ? null : 0.9)
      };
      const lap: Traveller = { packKnown: true, keys: [] };
      const step = stepOf(graph);
      const read = graph.planStep(graph.quests()[0]!, step, '1/1', [], plan, WINS, [], lap);
      expect(read.items.map((item) => item.name)).toEqual(['waterskin', 'saracen head']);
      expect(read.items[1]?.source).toMatchObject({ how: 'kill', at: { room: '1/5' } });
      expect(read.snags).toEqual([
        expect.objectContaining({ kind: 'hazard', spell: 'desert spell', safeWith: 'waterskin' })
      ]);
      // Read on the plan's own traveller, the clean road wins and nothing is bought.
      const misread = graph.planStep(graph.quests()[0]!, step, '1/1', [], plan, WINS);
      expect(misread.items.map((item) => item.name)).toEqual(['saracen head']);
      expect(misread.items[0]?.source).toMatchObject({ at: { room: '1/10' } });
    });

    /*
     * Soul's DaoLordQuest step 2 (2026-11-30): every saracen room is behind
     * the fortress gate (251 picklocks or strength) or down from a desert
     * room whose spell teleports, which the session prices as a wall. The
     * waterskin's spell stops it, so the plan buys the skin and walks the
     * back way rather than saying there is no way there.
     */
    const walled = (graph: WorldGraph): Traveller => ({
      packKnown: true,
      keys: [],
      pickSkill: 0,
      strength: 148,
      hazard: (room) => (graph.hazardOf(room)?.relocates === true ? 1 : null)
    });
    // The back way is 99 rooms through the desert room 1/4 to the hall 1/100;
    // the gate is two, 1/1 south to 1/101 and its door east into the hall.
    const backWay = (stands: string): WorldGraph => {
      const gate = { m: 1, r: 101, n: 'Fortress Gates', x: { n: { m: 1, r: 1 } } };
      const door = { e: { m: 1, r: 100, i: 'Door [251 picklocks/strength]' } };
      const rooms = [...street(100), { ...gate, x: { ...gate.x, ...door } }].map((room) =>
        room['r'] === 1
          ? { ...room, x: { ...(room['x'] as object), s: { m: 1, r: 101 } } }
          : room['r'] === 2
            ? { ...room, s: 1 }
            : room['r'] === 4
              ? { ...room, sp: 683 }
              : room['r'] === 100
                ? { ...room, n: 'Entrance Hall', lair: '(Max 6): 569,' }
                : room
      );
      return makeWorld(
        rooms,
        {
          items: [
            { id: 283, n: 'waterskin', ab: [[43, 711]], type: 5, uses: 3 },
            { id: 1152, n: 'saracen head' }
          ],
          shops: [{ id: 1, n: 'General Store', items: [283], t: 0 }],
          spells: [
            {
              id: 683,
              n: 'desert spell 2',
              hz: { r: { tp: [[null, null, [1180], [711]]] }, tp: 1 }
            },
            { id: 711, n: 'waterskin', dur: 600 }
          ],
          mobs: [{ n: 'saracen raider', hp: 250, i: [569], d: 'h', drops: ['saracen head'] }],
          quests: [
            {
              id: 134,
              name: 'HeadQuest',
              steps: [{ ...asker, room: stands, takes: [{ id: 1152, name: 'saracen head' }] }]
            }
          ]
        },
        43
      );
    };

    it('buys the stopper that opens the only way to a hunt a room spell walls', () => {
      const graph = backWay('1/1');
      const planned = graph.planStep(
        graph.quests()[0]!,
        stepOf(graph),
        '1/1',
        [],
        walled(graph),
        WINS
      );
      expect(planned.reachable).toBe(true);
      expect(planned.items.map((item) => item.name)).toEqual(['waterskin', 'saracen head']);
      expect(planned.items[1]?.source).toMatchObject({ how: 'kill', at: { room: '1/100' } });
      expect(planned.snags).toEqual([
        expect.objectContaining({ kind: 'hazard', spell: 'desert spell 2', safeWith: 'waterskin' })
      ]);
    });

    it('keeps a party its copies on a hunt only a bought stopper opens', () => {
      const graph = backWay('1/1');
      const head = (carrying: number[]) =>
        graph.planStep(
          graph.quests()[0]!,
          stepOf(graph),
          '1/1',
          carrying,
          walled(graph),
          WINS,
          [],
          walled(graph),
          { size: 2, carried: () => carrying.length }
        ).items[1];
      const hunted = { copies: 2, source: { how: 'kill', at: { room: '1/100' } } };
      expect(head([])).toMatchObject({ held: false, ...hunted });
      // The leader's own in the pack, and one more to get.
      expect(head([1152])).toMatchObject({ held: true, ...hunted });
    });

    /*
     * With the skins bought the walk refused again, wanting the sunstone
     * wristband for the desert's damage (2026-11-30): a ward the pack casts,
     * while `Wards` uses it, settles the spell on the route as well.
     */
    it('lists no stopper for a spell a carried ward stops while Wards is on', () => {
      const graph = makeWorld(
        street(3).map((room) => (room['r'] === 2 ? { ...room, sp: 683 } : room)),
        {
          items: [
            { id: 283, n: 'waterskin', ab: [[43, 711]], type: 5, uses: 3 },
            { id: 1180, n: 'sunstone wristband' }
          ],
          spells: [
            { id: 683, n: 'desert spell', hz: { d: 13, r: { d: [[null, null, [1180], [711]]] } } },
            { id: 711, n: 'waterskin', dur: 600 }
          ]
        },
        43
      );
      const carrying = { packKnown: true, keys: [283] };
      expect(graph.route('1/1', '1/3', { ...carrying, usesWards: true }).hazards).toBeUndefined();
      expect(graph.route('1/1', '1/3', carrying).hazards).toEqual([
        expect.objectContaining({
          spell: 'desert spell',
          needs: [{ id: 1180, name: 'sunstone wristband' }]
        })
      ]);
    });

    it('buys the stopper that opens the only way to the step itself', () => {
      const graph = backWay('1/100');
      const planned = graph.planStep(
        graph.quests()[0]!,
        stepOf(graph),
        '1/1',
        [1152],
        walled(graph),
        WINS
      );
      expect(planned.reachable).toBe(true);
      expect(planned.items.map((item) => item.name)).toEqual(['waterskin', 'saracen head']);
      expect(planned.snags).toEqual([
        expect.objectContaining({ kind: 'hazard', spell: 'desert spell 2', safeWith: 'waterskin' })
      ]);
    });

    it('buys nothing twice: a later leg reads the supply an earlier one fetched', () => {
      const graph = desertWorld();
      const planned = graph.planStep(
        graph.quests()[0]!,
        stepOf(graph),
        '1/1',
        [],
        priced(graph),
        WINS,
        [283]
      );
      expect(planned.items).toEqual([]);
      expect(planned.snags[0]).toMatchObject({ kind: 'hazard', safeWith: 'waterskin' });
    });

    /*
     * Two spells the same raft stops are one raft: the river and the ocean
     * name the identical four boats, and a coastal leg bought one per spell
     * (review, 2026-09-21).
     */
    it('buys one stopper for two spells it stops', () => {
      const graph = makeWorld(
        street(7).map((room) =>
          room['r'] === 3
            ? { ...room, s: 1 }
            : room['r'] === 4
              ? { ...room, sp: 753 }
              : room['r'] === 5
                ? { ...room, sp: 5249 }
                : room
        ),
        {
          items: [{ id: 690, n: 'log raft' }],
          shops: [{ id: 1, n: 'Boathouse', items: [690], t: 0 }],
          spells: [
            { id: 753, n: 'river damage', hz: { d: 15, r: { d: [[null, null, [690]]] } } },
            { id: 5249, n: 'Ocean', hz: { d: 20, r: { d: [[null, null, [690]]] } } }
          ],
          quests: [{ id: 134, name: 'CoastQuest', steps: [{ ...asker, takes: [] }] }]
        },
        43
      );
      const planned = graph.planStep(
        graph.quests()[0]!,
        stepOf(graph),
        '1/1',
        [],
        priced(graph),
        WINS
      );
      expect(planned.items.map((item) => item.name)).toEqual(['log raft']);
      expect(planned.snags.map((snag) => snag.kind === 'hazard' && snag.safeWith)).toEqual([
        'log raft',
        'log raft'
      ]);
    });

    /*
     * A counter the route passes *beyond* the desert prices at no detour and
     * is no use in it: the supply is bought on the way to the first room
     * casting the spell. The spur off room 2 costs two moves; the counter at
     * room 6 costs nothing to the leg's end and four to the desert.
     */
    it('buys the stopper before the first room that casts the spell', () => {
      const graph = makeWorld(
        [
          ...street(7).map((room) =>
            room['r'] === 2
              ? { ...room, x: { ...(room['x'] as object), n: { m: 1, r: 8 } } }
              : room['r'] === 4
                ? { ...room, sp: 753 }
                : room['r'] === 6
                  ? { ...room, s: 1 }
                  : room
          ),
          { m: 1, r: 8, n: 'Spur', s: 2, x: { s: { m: 1, r: 2 } } }
        ],
        {
          items: [{ id: 690, n: 'log raft' }],
          shops: [
            { id: 1, n: 'Far Boathouse', items: [690], t: 0 },
            { id: 2, n: 'Near Boathouse', items: [690], t: 0 }
          ],
          spells: [{ id: 753, n: 'river damage', hz: { d: 15, r: { d: [[null, null, [690]]] } } }],
          quests: [{ id: 134, name: 'RiverQuest', steps: [{ ...asker, takes: [] }] }]
        },
        43
      );
      const planned = graph.planStep(
        graph.quests()[0]!,
        stepOf(graph),
        '1/1',
        [],
        priced(graph),
        WINS
      );
      expect(planned.items[0]?.source).toMatchObject({
        how: 'buy',
        at: { room: '1/8' },
        detour: 2
      });
      expect(planned.moves).toBe(8);
    });

    /*
     * And a spell with a figure is named whether or not the character's
     * health is known: the share is the session's *unknown* as well as its
     * *nothing*, and the plan reads the spell's own facts (review, 2026-09-21).
     */
    it('names a spell with a figure when nothing prices the room', () => {
      const graph = desertWorld();
      const planned = graph.planStep(
        graph.quests()[0]!,
        stepOf(graph),
        '1/1',
        [],
        {
          packKnown: true,
          keys: []
        },
        WINS
      );
      expect(planned.snags.map((snag) => snag.kind)).toEqual(['hazard']);
    });

    it('reads a waterskin already in the pack as what makes the desert safe', () => {
      const graph = desertWorld();
      const planned = graph.planStep(
        graph.quests()[0]!,
        stepOf(graph),
        '1/1',
        [283],
        {
          packKnown: true,
          keys: [283]
        },
        WINS
      );
      expect(planned.items).toEqual([]);
      expect(planned.snags[0]).toMatchObject({ kind: 'hazard', safeWith: 'waterskin' });
    });

    it('names the spell nothing sold stops, with what it would have taken', () => {
      const graph = makeWorld(
        street(7).map((room) => (room['r'] === 4 ? { ...room, sp: 683 } : room)),
        {
          items: [{ id: 1180, n: 'sunstone wristband' }],
          spells: [
            { id: 683, n: 'desert spell', hz: { r: { tp: [[null, null, [1180]]] }, tp: 1 } }
          ],
          quests: [{ id: 134, name: 'DesertQuest', steps: [{ ...asker, takes: [] }] }]
        },
        43
      );
      const planned = graph.planStep(
        graph.quests()[0]!,
        stepOf(graph),
        '1/1',
        [],
        {
          packKnown: true,
          keys: []
        },
        WINS
      );
      expect(planned.items).toEqual([]);
      expect(planned.snags).toEqual([
        {
          kind: 'hazard',
          spell: 'desert spell',
          rooms: 1,
          unread: false,
          moves: true,
          needs: ['sunstone wristband']
        }
      ]);
    });

    /*
     * The dive at the Bountiful Oasis (format 43): `dive pool` puts *holding
     * breath* on the character, which ends in *drowning*; two rooms down the
     * way up casts *exit muddy water*, which ends in a spell that kills both.
     * Nothing carried stops it, so the plan says how far and how long.
     */
    it('names a timed passage the way in puts on the character, to the exit that lifts it', () => {
      const graph = makeWorld(
        [
          { m: 1, r: 1, n: 'Pool', x: {}, cmd: [{ say: ['dive pool'], to: '1/2', casts: 512 }] },
          { m: 1, r: 2, n: 'Passage', x: { d: { m: 1, r: 3 } } },
          { m: 1, r: 3, n: 'Passage', x: { u: { m: 1, r: 4, i: 'Cast: pre-681, post-0' } } },
          { m: 1, r: 4, n: 'Shore', x: {} }
        ],
        {
          spells: [
            { id: 512, n: 'holding breath', dur: 25, ab: [[151, 513]] },
            {
              id: 513,
              n: 'drowning',
              dur: 5,
              ab: [
                [1, 0],
                [151, 514]
              ],
              pw: [5, 20]
            },
            { id: 514, n: 'drowned to death', ab: [[1, 0]], pw: [9999, 9999] },
            { id: 681, n: 'exit muddy water', ab: [[151, 682]] },
            {
              id: 682,
              n: 'stop mud drown',
              ab: [
                [153, 512],
                [153, 513]
              ]
            }
          ],
          quests: [{ id: 134, name: 'DiveQuest', steps: [{ ...asker, room: '1/4', takes: [] }] }]
        },
        43
      );
      const planned = graph.planStep(graph.quests()[0]!, stepOf(graph), '1/1', [], {}, WINS);
      expect(planned.reachable).toBe(true);
      expect(planned.snags).toEqual([
        {
          kind: 'corridor',
          spell: 'holding breath',
          rooms: 2,
          ends: true,
          ticks: 25,
          then: 'drowning'
        }
      ]);
    });

    it('says a leg that ends inside the passage does not reach the way out', () => {
      const graph = makeWorld(
        [
          { m: 1, r: 1, n: 'Pool', x: {}, cmd: [{ say: ['dive pool'], to: '1/2', casts: 512 }] },
          { m: 1, r: 2, n: 'Passage', x: { d: { m: 1, r: 3 } } },
          // The way out is past the step, so the leg ends under the spell.
          { m: 1, r: 3, n: 'Passage', x: { u: { m: 1, r: 4, i: 'Cast: pre-681, post-0' } } },
          { m: 1, r: 4, n: 'Shore', x: {} }
        ],
        {
          spells: [
            { id: 512, n: 'holding breath', dur: 25, ab: [[151, 513]] },
            {
              id: 513,
              n: 'drowning',
              dur: 5,
              ab: [
                [1, 0],
                [151, 514]
              ],
              pw: [5, 20]
            },
            { id: 681, n: 'stop drowning', ab: [[153, 512]] }
          ],
          quests: [{ id: 134, name: 'DiveQuest', steps: [{ ...asker, room: '1/3', takes: [] }] }]
        },
        43
      );
      const planned = graph.planStep(graph.quests()[0]!, stepOf(graph), '1/1', [], {}, WINS);
      expect(planned.snags[0]).toMatchObject({ kind: 'corridor', rooms: 2, ends: false });
    });
  });

  it('walks past the near thing to the far one, because the whole walk is shorter', () => {
    const graph = errandWorld(both);
    const errand = graph.errand(stepOf(graph), '1/4', {});
    expect(errand?.legs.map((leg) => leg.item?.name ?? leg.place)).toEqual([
      'far thing',
      'near thing',
      'Room 1'
    ]);
    // Three there, four back past where it started, two to the asker. The
    // nearest-first walk is eleven, which is what makes this worth solving.
    expect(errand?.legs.map((leg) => leg.moves)).toEqual([3, 4, 2]);
    expect(errand?.moves).toBe(9);
  });

  it('says which room it was solved from, because it is true only from there', () => {
    const graph = errandWorld(both);
    const errand = graph.errand(stepOf(graph), '1/4', {});
    expect(errand?.from).toBe('1/4');
    expect(errand?.fromPlace).toBe('Room 4');
    expect(errand?.block).toBe(1);
  });

  it('ends at the step’s own room, as a leg with no item on it', () => {
    const graph = errandWorld(both);
    const errand = graph.errand(stepOf(graph), '1/4', {});
    const last = errand?.legs.at(-1);
    expect(last?.item).toBeUndefined();
    expect(last?.room).toBe('1/1');
  });

  it('leaves a thing the realm places nowhere out of the walk and says so', () => {
    const graph = errandWorld({
      ...both,
      needs: [...both.needs, { kind: 'carry', item: 12, name: 'thing from nowhere' }]
    });
    const errand = graph.errand(stepOf(graph), '1/4', {});
    expect(errand?.left).toEqual([{ id: 12, name: 'thing from nowhere', why: 'unplaced' }]);
    // And it is not silently given a position: the walk is the two that have one.
    expect(errand?.legs.filter((leg) => leg.item !== undefined)).toHaveLength(2);
  });

  it('answers nothing at all for a step with one thing to fetch', () => {
    // One place to go is a list and not a walk, and the card draws it as it
    // always did rather than being handed an order of one.
    const graph = errandWorld({ ...both, needs: [both.needs[0]!] });
    expect(graph.errand(stepOf(graph), '1/4', {})).toBeNull();
  });

  it('refuses rather than ordering what it cannot get to', () => {
    /*
     * The shops are on an island the corridor never joins, which is a real
     * thing in the shipped realm — Paradigm's Conquest2 wants two giant
     * chieftains' hands from a map nothing reaches. A refusal names why; an
     * order of the reachable half presented as the walk would not.
     */
    const graph = makeWorld(
      [
        { m: 1, r: 1, n: 'Room 1', x: {} },
        { m: 2, r: 3, n: 'Island Shop', s: 1, x: {} },
        { m: 2, r: 7, n: 'Other Island', s: 2, x: {} }
      ],
      {
        items: [
          { id: 10, n: 'near thing' },
          { id: 11, n: 'far thing' }
        ],
        shops: [
          { id: 1, n: 'Near Shop', items: [10], t: 0 },
          { id: 2, n: 'Far Shop', items: [11], t: 0 }
        ],
        quests: [{ id: 131, name: 'ErrandQuest', steps: [both] }]
      },
      25
    );
    const errand = graph.errand(stepOf(graph), '1/1', {});
    expect(errand?.legs).toEqual([]);
    expect(errand?.refusal).not.toBeUndefined();
    expect(errand?.left.map((item) => item.why)).toEqual(['unreachable', 'unreachable']);
  });

  it('does not walk to a room the realm no longer holds', () => {
    const graph = errandWorld({ ...both, room: '9/9999' });
    const errand = graph.errand(stepOf(graph), '1/4', {});
    /*
     * The pickups are still ordered and the walk simply does not close on a
     * room that is not there, which is what an absent last leg says. And the
     * order **changes** with the way home gone, which is the point: five moves
     * near-then-far beats seven the other way round, and it was the two back
     * to the asker that made walking past the near shop worth it.
     */
    expect(errand?.legs.map((leg) => leg.item?.name)).toEqual(['near thing', 'far thing']);
    expect(errand?.legs.at(-1)?.item).not.toBeUndefined();
    expect(errand?.moves).toBe(5);
  });
});

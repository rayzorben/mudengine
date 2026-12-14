/**
 * WorldGraph: routes, edge costs, doors, levers, keys and teleports.
 * Helpers and hooks: `WorldGraph.harness.ts`.
 */
import { describe, expect, it } from 'vitest';
import { WorldGraph, edgeBlock, edgePenalty, edgeWall } from '../WorldGraph';
import type { RouteOptions, Traveller } from '../WorldGraph';
import { leg } from '../navigation/plan';
import { planRealmOf } from '../navigation/realm';
import type { Requirement, Route, RouteBlock, WorldRoom } from '../../../shared/world';
import {
  REQUIREMENT_KINDS,
  ROUTE_BLOCK_KINDS,
  blockItem,
  describeBlock,
  itemsWanted
} from '../../../shared/world';
import { roomId } from '../../../shared/world';
import { tuning } from '../../app/tuning';
import { t } from '../../app/i18n';
import { WINS, corridor, makeWorld } from './WorldGraph.harness';

describe('edgePenalty', () => {
  it('charges nothing for a Text exit, which is a command not an obstacle', () => {
    expect(edgePenalty({ kind: 'text', raw: 'Text: go path' }, {})).toBe(0);
  });

  it('charges nothing for a door the walker opens', () => {
    expect(edgePenalty({ kind: 'door', raw: 'Door' }, {})).toBe(0);
  });

  /*
   * The ability gates are the one guard on a room script the client holds a
   * matching fact for — `abil` states the counters outright — so a portal this
   * character fails is not a way through at all. Priced as merely discouraged
   * it was still walked when it was the only way: `9/1291 go portal`
   * (`checkability 133 5`) put a rank-4 character in the Caves of Chaos rather
   * than in `9/1424`, two maps from where the plan believed it was.
   */
  /* A spell trap whose script keeps the character on course is still a trap. */
  it('charges a scripted trap its hurt when the script keeps the character there', () => {
    const trap: Requirement = {
      kind: 'spell',
      raw: 'Spell Trap: 1',
      spellId: 1,
      spellEffect: 'script',
      damage: 16,
      script: [{ gates: [{ kind: 'level', min: 20 }], moves: true }]
    };
    expect(edgePenalty(trap, { level: 10 })).toBe(36);
    expect(edgePenalty(trap, { level: 25 })).toBe(tuning().world.wallCost);
  });

  describe('a room script gated on a quest counter', () => {
    const gated: Requirement = {
      kind: 'text',
      raw: 'go portal',
      commands: ['go portal'],
      gates: [{ kind: 'ability', id: 133, atLeast: 5 }]
    };

    it('refuses the way through when the counters say this character fails it', () => {
      expect(edgePenalty(gated, { counters: { sums: { 133: 4 }, complete: true } })).toBeNull();
    });

    it('discourages it exactly as before while nobody has read a listing', () => {
      expect(edgePenalty(gated, {})).toBe(60);
      expect(edgePenalty(gated, { counters: null })).toBe(60);
    });

    /*
     * A complete listing enumerates, so an id it does not name is zero — which
     * is a *failing* gate here, not an unknown one. An incomplete listing
     * settles nothing about an id it is silent on.
     */
    it('reads an absent id as zero on a complete listing, and as nothing on a short one', () => {
      expect(edgePenalty(gated, { counters: { sums: {}, complete: true } })).toBeNull();
      expect(edgePenalty(gated, { counters: { sums: {}, complete: false } })).toBe(60);
    });

    /* Every step of a script is read, so one whose gates all pass costs nothing. */
    it('costs nothing once the counters say this character passes', () => {
      expect(edgePenalty(gated, { counters: { sums: { 133: 5 }, complete: true } })).toBe(0);
    });

    /* `failability` is its own comparison: held at all is the refusal. */
    it('refuses a failability gate the character has a rank of', () => {
      const never: Requirement = { ...gated, gates: [{ kind: 'ability', id: 127, absent: true }] };
      expect(edgePenalty(never, { counters: { sums: { 127: 1 }, complete: true } })).toBeNull();
      expect(edgePenalty(never, { counters: { sums: { 127: 0 }, complete: true } })).toBe(0);
    });
  });

  /*
   * todo 102, 2026-09-21: the same gate in the realm's other spelling, which
   * the exit table writes in the direction column itself and which carried no
   * `unread` — so the refusal above, guarded on `unread`, never saw it. Live,
   * routing Bank of Godfrey to Bone-Strewn Hillside planned 286 steps through
   * `2/9458` and the realm answered *You realize that you need more
   * information for the task at hand!* at step 104.
   */
  describe('an exit gated on a quest counter', () => {
    const gate = {
      kind: 'ability' as const,
      raw: 'Ability: 204 w/value 1 to 999',
      abilityId: 204,
      abilities: [{ id: 204, atLeast: 1, atMost: 999 }]
    };

    it('refuses the step when the counters say this character fails it', () => {
      expect(edgePenalty(gate, { counters: { sums: { 204: 0 }, complete: true } })).toBeNull();
      // A complete listing enumerates, so an id it does not name is zero.
      expect(edgePenalty(gate, { counters: { sums: {}, complete: true } })).toBeNull();
    });

    it('discourages it exactly as before while nobody has read a listing', () => {
      expect(edgePenalty(gate, {})).toBe(60);
      expect(edgePenalty(gate, { counters: null })).toBe(60);
      expect(edgePenalty(gate, { counters: { sums: {}, complete: false } })).toBe(60);
    });

    /*
     * Nothing is added to a gate that passes, unlike the script above it: an
     * `AbilityExit` is the gate and nothing else, so an answered one is a
     * plain corridor.
     */
    it('charges nothing for a gate the counters answer', () => {
      expect(edgePenalty(gate, { counters: { sums: { 204: 3 }, complete: true } })).toBe(0);
    });

    /* `Ability: 0 w/value 0 to 0` is the realm's empty slot: a plain exit. */
    it('charges nothing where the realm left the slot empty', () => {
      const empty = { kind: 'ability' as const, raw: 'Ability: 0 w/value 0 to 0' };
      expect(edgePenalty(empty, { counters: { sums: {}, complete: true } })).toBe(0);
    });

    /*
     * A pruned edge nothing can explain reports *the two rooms are not joined
     * in the data*, which is untrue and unactionable at once.
     */
    it('names the counter it wants, and never before a listing has landed', () => {
      expect(edgeBlock(gate, { counters: { sums: {}, complete: true } })).toEqual({
        kind: 'ability',
        requirement: gate
      });
      expect(edgeBlock(gate, {})).toBeNull();
      expect(edgeBlock(gate, { counters: { sums: { 204: 3 }, complete: true } })).toBeNull();
    });
  });

  /*
   * And only once somebody has looked. `Traveller.keys` went unset from the
   * day it was written until todo 00 (2026-09-06), so this pruned every keyed
   * door in the realm on an answer nobody had asked for — the question and the
   * silence looked identical. `packKnown` is the difference.
   */
  it('prunes a keyed door when the listed pack has no key and it cannot be picked', () => {
    const req = { kind: 'key' as const, raw: 'Key: 1124', keyId: 1124 };
    expect(edgePenalty(req, { keys: [], packKnown: true })).toBeNull();
  });

  it('only discourages the same door while nobody has listed the pack', () => {
    const req = { kind: 'key' as const, raw: 'Key: 1124', keyId: 1124 };
    expect(edgePenalty(req, {})).toBe(60);
    expect(edgeBlock(req, {})).toBeNull();
  });

  /*
   * `iron key` on the ring is three rows, one of them the troll's that Marble
   * Passage asks for (2026-12-13): the door is tried until the
   * server says that ring's key is not this one.
   */
  it('tries a keyed door whose key a shared name on the ring may be', () => {
    const req = { kind: 'key' as const, raw: 'Key: 338', keyId: 338 };
    const ring = { keys: [], maybeKeys: [338, 1532, 1945], packKnown: true };
    expect(edgePenalty(req, ring)).toBe(60);
    expect(edgeBlock(req, ring)).toBeNull();
    expect(edgeBlock(req, { ...ring, maybeKeys: [1532, 1945] })).toEqual({
      kind: 'key',
      requirement: req
    });
  });

  it('allows a keyed door when the key is carried', () => {
    const req = { kind: 'key' as const, raw: 'Key: 1124', keyId: 1124 };
    expect(edgePenalty(req, { keys: [1124] })).toBe(0);
  });

  it('allows a keyed door the character can pick, at no price', () => {
    const req = {
      kind: 'key' as const,
      raw: 'Key: 1124 [or 301 picklocks/strength]',
      keyId: 1124,
      pickDifficulty: 301
    };
    // At or above the minimum it opens, so it costs nothing past the step.
    // Below it: a wall, and still a number, since when there is no other way
    // it is the way.
    expect(edgePenalty(req, { pickSkill: 400 })).toBe(0);
    expect(edgePenalty(req, { pickSkill: 200 })!).toBeGreaterThan(100_000);
    expect(edgePenalty(req, { pickSkill: 2000 })).toBe(0);
    expect(edgePenalty(req, { pickSkill: 10 })!).toBeGreaterThan(100_000);
  });

  it('prunes a level-gated exit outside the range', () => {
    const req = { kind: 'level' as const, raw: 'Level: 10 to 999', minLevel: 10, maxLevel: 999 };
    expect(edgePenalty(req, { level: 4 })).toBeNull();
    expect(edgePenalty(req, { level: 20 })).toBe(0);
  });

  it('does not prune a level gate for an unknown level, but discourages it', () => {
    // Refusing to route because we have not seen a stat sheet yet would make
    // the feature useless in exactly the situation it is most wanted.
    const req = { kind: 'level' as const, raw: 'Level: 10 to 999', minLevel: 10, maxLevel: 999 };
    expect(edgePenalty(req, { level: null })).toBeGreaterThan(0);
  });

  /* A gate whose price the realm did not record: all that can be said without
     a number is whether the character has anything at all. */
  it('prunes a priceless toll only when the traveller is known to be broke', () => {
    const req = { kind: 'toll' as const, raw: 'Toll' };
    expect(edgePenalty(req, { wealth: 0 })).toBeNull();
    expect(edgePenalty(req, { wealth: 500 })).toBeGreaterThan(0);
    expect(edgePenalty(req, {})).toBeGreaterThan(0);
  });

  /*
   * The reported failure, as an assertion.
   *
   * `Toll: 5` is 5 *gold* — 500 copper — and a character holding 499 cannot
   * pass. Routing one through anyway is what walked a penniless character into
   * the Town Gates over and over, and the refusal it produced went unread.
   */
  it('prunes a priced toll the purse cannot cover', () => {
    const req = { kind: 'toll' as const, raw: 'Toll: 5', tollCopper: 500 };
    expect(edgePenalty(req, { wealth: 0 })).toBeNull();
    expect(edgePenalty(req, { wealth: 499 })).toBeNull();
    expect(edgePenalty(req, { wealth: 500 })).toBeGreaterThan(0);
    expect(edgeBlock(req, { wealth: 0 })?.kind).toBe('toll');
    expect(edgeBlock(req, { wealth: 499 })?.kind).toBe('toll');
    expect(edgeBlock(req, { wealth: 500 })).toBeNull();
  });

  /*
   * Unknown never blocks. Nobody having listed the purse is not the same as an
   * empty one, and refusing to route on it would strand every character whose
   * inventory has not arrived yet — the reassuring answer is only dangerous
   * when it permits harm, and this one merely permits a walk.
   */
  it('does not block a priced toll on a purse nobody has stated', () => {
    const req = { kind: 'toll' as const, raw: 'Toll: 5', tollCopper: 500 };
    expect(edgeBlock(req, {})).toBeNull();
    expect(edgeBlock(req, { wealth: null })).toBeNull();
    expect(edgePenalty(req, {})).toBeGreaterThan(0);
  });

  /*
   * A toll the cash carried pays costs nothing past the step (the user,
   * 2026-11-03); one only the bank pays, or a purse nobody has read, keeps
   * its price, since the walk stops for the cash.
   */
  it('costs nothing for a toll the purse pays', () => {
    const req = { kind: 'toll' as const, raw: 'Toll: 5', tollCopper: 500 };
    expect(edgePenalty(req, { wealth: 16_700, purse: 16_700 })).toBe(0);
    expect(edgePenalty(req, { wealth: 500, purse: 500 })).toBe(0);
    expect(edgePenalty(req, { wealth: 40_000, purse: 499 })).toBeGreaterThan(0);
    expect(edgePenalty(req, { wealth: 40_000 })).toBeGreaterThan(0);
    expect(edgePenalty(req, { wealth: 400, purse: 400 })).toBeNull();
    // Over the fare share a walk nobody is asked about does not pay it, purse or not.
    expect(edgePenalty(req, { wealth: 1000, purse: 1000, fareCeiling: 100 })).toBeNull();
  });

  /* `Toll: 0` is a gate that charges nothing, which anybody can pass. */
  it('lets anybody through a toll that charges nothing', () => {
    const req = { kind: 'toll' as const, raw: 'Toll: 0', tollCopper: 0 };
    expect(edgeBlock(req, { wealth: 0 })).toBeNull();
    expect(edgePenalty(req, { wealth: 0 })).toBeGreaterThan(0);
  });

  it('prefers a searchable hidden exit over one needing unknown actions', () => {
    const searchable = { kind: 'hidden' as const, raw: 'Hidden/Searchable', searchable: true };
    const opaque = { kind: 'hidden' as const, raw: 'Hidden/Needs 2 Actions', searchable: false };
    expect(edgePenalty(searchable, {})!).toBeLessThan(edgePenalty(opaque, {})!);
  });

  /*
   * The other kind of hidden exit, once the levers are read — todo 01.
   *
   * A passage this room can open costs the commands, exactly as a searchable
   * one costs the search: `Levers.pullLevers` sends them, so the route is
   * priced through it rather than around it. 150 of the shipped realm's gated
   * exits are that shape.
   */
  it('prices a hidden exit this room can open like a search', () => {
    const here = {
      kind: 'hidden' as const,
      raw: 'Hidden/Needs 1 Actions, any order',
      searchable: false,
      actionsNeeded: 1,
      actions: [{ say: ['pull lever'] }]
    };
    const opaque = { kind: 'hidden' as const, raw: 'Hidden/Needs 2 Actions', searchable: false };
    expect(edgePenalty(here, {})!).toBeLessThan(edgePenalty(opaque, {})!);
    expect(edgePenalty(here, {})!).toBeGreaterThanOrEqual(25);
  });

  /* A lever two rooms away is a detour this planner does not plan, so nothing
     about the price changes — only what the client can now *say* about it. */
  it('leaves a hidden exit whose lever is elsewhere priced as it was', () => {
    const away = {
      kind: 'hidden' as const,
      raw: 'Hidden/Needs 1 Actions, any order',
      searchable: false,
      actionsNeeded: 1,
      actions: [{ say: ['pull lever'], at: { map: 1, room: 1339 } }]
    };
    const opaque = { kind: 'hidden' as const, raw: 'Hidden/Needs 1 Actions', searchable: false };
    expect(edgePenalty(away, {})).toBe(edgePenalty(opaque, {}));
  });

  it('scales a trap with its damage', () => {
    const light = { kind: 'trap' as const, raw: 'Trap, 5 damage', damage: 5 };
    const heavy = { kind: 'trap' as const, raw: 'Trap, 90 damage', damage: 90 };
    expect(edgePenalty(heavy, {})!).toBeGreaterThan(edgePenalty(light, {})!);
  });

  /* Todo 53: a character whose Traps beat 50 disarms first, and a failed
     disarm costs the damage, so the way costs the failures it expects. */
  it('prices a trap at the failed disarms for a character who disarms', () => {
    const trap = { kind: 'trap' as const, raw: 'Trap, 400 damage', damage: 400 };
    expect(edgePenalty(trap, { trapSkill: 75 })).toBe(20 + 133);
    expect(edgePenalty(trap, { trapSkill: 40 })).toBe(edgePenalty(trap, {}));
    expect(edgePenalty(trap, { trapSkill: null })).toBe(20 + 400);
  });

  /* Todo 86: leading, the party walks it too, so a lower Traps is worth the disarm, its cost shared. */
  it('prices a trap at the failed disarms for a party that walks it behind the hand', () => {
    const trap = { kind: 'trap' as const, raw: 'Trap, 400 damage', damage: 400 };
    expect(edgePenalty(trap, { trapSkill: 40, trapWalkers: 3 })).toBe(20 + 200);
    expect(edgePenalty(trap, { trapSkill: 40, trapWalkers: 1 })).toBe(20 + 400);
  });

  it('never returns a negative penalty', () => {
    // The original A* charged -500 for a door, which makes the search prefer
    // doors and breaks admissibility. That is not reproduced.
    const kinds = ['door', 'key', 'level', 'toll', 'text', 'item', 'trap', 'hidden', 'unknown'];
    for (const kind of kinds) {
      const penalty = edgePenalty({ kind: kind as never, raw: kind }, { keys: [], level: 10 });
      if (penalty !== null) expect(penalty, kind).toBeGreaterThanOrEqual(0);
    }
  });
});

describe('routing', () => {
  it('walks a corridor', () => {
    const graph = makeWorld(corridor(5));
    const route = graph.route('1/1', '1/5');
    expect(route.blocked).toBe(false);
    expect(route.steps).toHaveLength(4);
    expect(route.steps.map((s) => s.command)).toEqual(['e', 'e', 'e', 'e']);
    expect(route.steps.at(-1)?.name).toBe('Room 5');
  });

  it('returns an empty route for start === goal', () => {
    const graph = makeWorld(corridor(3));
    expect(graph.route('1/1', '1/1')).toMatchObject({ blocked: false, steps: [] });
  });

  it('reports an unknown start or destination rather than hanging', () => {
    const graph = makeWorld(corridor(3));
    expect(graph.route('9/9', '1/1').blocked).toBe(true);
    expect(graph.route('1/1', '9/9').reason).toBe(
      t('cards.route.reasons.unknownDestinationRoom', { roomId: '9/9' })
    );
  });

  it('reports no route when none exists', () => {
    const graph = makeWorld([
      { m: 1, r: 1, n: 'A', x: {} },
      { m: 1, r: 2, n: 'B', x: {} }
    ]);
    expect(graph.route('1/1', '1/2')).toMatchObject({ blocked: true });
  });

  // A door the walker opens is no detour's worth (`gradedCost`).
  it('takes a door the walker opens over a longer clear path', () => {
    const graph = makeWorld([
      { m: 1, r: 1, n: 'Start', x: { e: { m: 1, r: 2, i: 'Door' }, n: { m: 1, r: 10 } } },
      { m: 1, r: 2, n: 'Goal', x: {} },
      { m: 1, r: 10, n: 'Long A', x: { e: { m: 1, r: 11 } } },
      { m: 1, r: 11, n: 'Long B', x: { e: { m: 1, r: 12 } } },
      { m: 1, r: 12, n: 'Long C', x: { s: { m: 1, r: 2 } } }
    ]);
    const route = graph.route('1/1', '1/2');
    expect(route.steps).toHaveLength(1);
    expect(route.steps[0]?.direction).toBe('e');
  });

  it('takes the door when the detour is long enough', () => {
    const graph = makeWorld([
      { m: 1, r: 1, n: 'Start', x: { e: { m: 1, r: 2, i: 'Door' } } },
      { m: 1, r: 2, n: 'Goal', x: {} }
    ]);
    const route = graph.route('1/1', '1/2');
    expect(route.steps).toHaveLength(1);
    expect(route.steps[0]?.requirement?.kind).toBe('door');
  });

  it('emits the Text command instead of the direction', () => {
    // A route that emits `w` at one of these does not work.
    const graph = makeWorld([
      {
        m: 11,
        r: 1,
        n: 'Portal Room',
        x: { w: { m: 11, r: 35, i: 'Text: go crimson, enter crimson' } }
      },
      { m: 11, r: 35, n: 'Crimson Hall', x: {} }
    ]);
    const route = graph.route('11/1', '11/35');
    expect(route.steps[0]?.command).toBe('go crimson');
    expect(route.steps[0]?.direction).toBe('w');
  });

  /**
   * A locked door beside a long way round. The detour is six rooms, the only
   * option without the key.
   */
  const lockedDoorWorld = [
    { m: 1, r: 1, n: 'Start', x: { e: { m: 1, r: 2, i: 'Key: 99' }, n: { m: 1, r: 10 } } },
    { m: 1, r: 2, n: 'Goal', x: {} },
    { m: 1, r: 10, n: 'D1', x: { e: { m: 1, r: 11 } } },
    { m: 1, r: 11, n: 'D2', x: { e: { m: 1, r: 12 } } },
    { m: 1, r: 12, n: 'D3', x: { e: { m: 1, r: 13 } } },
    { m: 1, r: 13, n: 'D4', x: { e: { m: 1, r: 14 } } },
    { m: 1, r: 14, n: 'D5', x: { s: { m: 1, r: 2 } } }
  ];

  it('routes around an exit the character cannot pass', () => {
    const route = makeWorld(lockedDoorWorld).route('1/1', '1/2', { keys: [] });
    expect(route.blocked).toBe(false);
    expect(route.steps.map((s) => s.direction)).toEqual(['n', 'e', 'e', 'e', 'e', 's']);
  });

  it('goes straight through when the character holds the key', () => {
    const route = makeWorld(lockedDoorWorld).route('1/1', '1/2', { keys: [99] });
    expect(route.steps).toHaveLength(1);
    expect(route.steps[0]?.requirement?.kind).toBe('key');
  });

  it('takes a door it holds the key to over a short clear path', () => {
    // A held key opens it, so the door is one step like any other.
    const graph = makeWorld([
      { m: 1, r: 1, n: 'Start', x: { e: { m: 1, r: 2, i: 'Key: 99' }, n: { m: 1, r: 10 } } },
      { m: 1, r: 2, n: 'Goal', x: {} },
      { m: 1, r: 10, n: 'Detour', x: { e: { m: 1, r: 2 } } }
    ]);
    expect(graph.route('1/1', '1/2', { keys: [99] }).steps).toHaveLength(1);
  });

  it('ignores an exit pointing outside the dataset', () => {
    // A hole in the realm data is not a route; following it would produce a
    // step that cannot be walked.
    const graph = makeWorld([
      { m: 1, r: 1, n: 'Start', x: { e: { m: 99, r: 99 }, n: { m: 1, r: 2 } } },
      { m: 1, r: 2, n: 'Goal', x: {} }
    ]);
    expect(graph.route('1/1', '1/2').steps.map((s) => s.direction)).toEqual(['n']);
  });

  it('carries the requirement onto the step so the UI can explain it', () => {
    const graph = makeWorld([
      { m: 1, r: 1, n: 'Start', x: { e: { m: 1, r: 2, i: 'Trap, 30 damage' } } },
      { m: 1, r: 2, n: 'Goal', x: {} }
    ]);
    expect(graph.route('1/1', '1/2').steps[0]?.requirement).toMatchObject({
      kind: 'trap',
      damage: 30
    });
  });

  /*
   * A route the player saved is followed wherever it can be: its steps cost a
   * fraction of an ordinary one, so the long way round a saved route beats a
   * shortcut the player did not draw.
   */
  it('prefers the corridors of a saved route over a shorter way', () => {
    // 1 — 2 directly, or 1 — 3 — 4 — 2 the long way round.
    const graph = makeWorld([
      { m: 1, r: 1, n: 'A', x: { e: { m: 1, r: 2 }, s: { m: 1, r: 3 } } },
      { m: 1, r: 2, n: 'B', x: { w: { m: 1, r: 1 }, s: { m: 1, r: 4 } } },
      { m: 1, r: 3, n: 'C', x: { n: { m: 1, r: 1 }, e: { m: 1, r: 4 } } },
      { m: 1, r: 4, n: 'D', x: { n: { m: 1, r: 2 }, w: { m: 1, r: 3 } } }
    ]);
    expect(graph.route('1/1', '1/2').steps.map((s) => s.to)).toEqual(['1/2']);
    const preferred = new Set(['1/1|1/3', '1/3|1/4', '1/4|1/2']);
    expect(graph.route('1/1', '1/2', { preferred }).steps.map((s) => s.to)).toEqual([
      '1/3',
      '1/4',
      '1/2'
    ]);
    // And the preference is a discount, never a free pass through a refusal.
    const refused = new Set(['1/3|e']);
    expect(graph.route('1/1', '1/2', { preferred, refused }).steps.map((s) => s.to)).toEqual([
      '1/2'
    ]);
  });

  it('terminates on a cycle', () => {
    const graph = makeWorld([
      { m: 1, r: 1, n: 'A', x: { e: { m: 1, r: 2 } } },
      { m: 1, r: 2, n: 'B', x: { w: { m: 1, r: 1 } } }
    ]);
    expect(graph.route('1/1', '1/999').blocked).toBe(true);
  });
});

describe('a cast exit that moves you', () => {
  /*
   * The whole of the asylum, four rooms wide, so the arithmetic is asserted
   * against a figure worked out by hand rather than against a file.
   *
   * `1/1` and `1/2` both step east through a spell that rolls 10–12. `1/10` is
   * the goal; the other two walk back to `1/2`, which is another door. So
   *
   *   V(10) = 0, V(11) = V(12) = 1 walk + 1 draw + E,
   *   E = (0 + 2 + E + 2 + E) / 3  ⟹  E = 4
   *
   * and the way there from `1/1` is one step and four expected moves after it.
   */
  const maze = (spell: Record<string, unknown>): WorldGraph =>
    makeWorld(
      [
        { m: 1, r: 1, n: 'Doorway', x: { e: { m: 1, r: 10, i: 'Cast: pre-0, post-900' } } },
        { m: 1, r: 2, n: 'Landing', x: { e: { m: 1, r: 10, i: 'Cast: pre-0, post-900' } } },
        { m: 1, r: 10, n: 'Cell', x: {} },
        { m: 1, r: 11, n: 'Cell', x: { w: { m: 1, r: 2 } } },
        { m: 1, r: 12, n: 'Cell', x: { w: { m: 1, r: 2 } } }
      ],
      { spells: [spell] },
      3
    );

  it('plans to the draw and prices what follows it', () => {
    const graph = maze({ id: 900, n: 'muddle', ab: [[140, 0]], pw: [10, 12] });
    const exit = graph.get(1, 1)!.exits[0]!;
    expect(exit.requirement?.spellEffect).toBe('scatters');
    // No `TeleportMap`, so the map is the one the exit table names — which is
    // what the server uses, since it moves the character before it casts.
    expect(exit.requirement?.landing).toEqual({
      spell: 900,
      name: 'muddle',
      map: 1,
      low: 10,
      high: 12
    });

    const route = graph.route(roomId(1, 1), roomId(1, 10), {});
    expect(route.blocked).toBe(false);
    expect(route.steps).toHaveLength(1);
    expect(route.steps[0]!.scatter).toMatchObject({ rooms: 3 });
    expect(route.steps[0]!.scatter!.moves).toBeCloseTo(4, 2);
    expect(route.cost).toBeCloseTo(5, 2);
  });

  /*
   * A roll with one outcome is not a gamble, it is an address — and the exit
   * table's own room is not it. The plan walks to where the spell puts you.
   */
  it('walks a one-room teleport to the room the spell names', () => {
    const graph = maze({ id: 900, n: 'recall', ab: [[140, 0]], pw: [11, 11] });
    const exit = graph.get(1, 1)!.exits[0]!;
    expect(exit.requirement?.spellEffect).toBe('teleports');
    const route = graph.route(roomId(1, 1), roomId(1, 11), {});
    expect(route.blocked).toBe(false);
    expect(route.steps).toHaveLength(1);
    expect(route.steps[0]!.to).toBe(roomId(1, 11));
    expect(route.steps[0]!.scatter).toBeUndefined();
    // And the room the table named is not reached by it: 1/10 has no way in.
    expect(graph.route(roomId(1, 1), roomId(1, 10), {}).blocked).toBe(true);
  });

  /*
   * A stated modifier is the room, and only a zero one is a roll
   * (`Spell.cs`: `if (tempTeleportRoomID == 0) tempTeleportRoomID = inMainValue`).
   * The power range beside it is then a magnitude and says nothing about where.
   */
  it('reads a stated room as the room, whatever the power says', () => {
    const graph = maze({
      id: 900,
      n: 'summons',
      ab: [
        [140, 11],
        [141, 1]
      ],
      pw: [1, 60]
    });
    expect(graph.get(1, 1)!.exits[0]!.requirement?.landing).toMatchObject({ low: 11, high: 11 });
    expect(graph.get(1, 1)!.exits[0]!.requirement?.spellEffect).toBe('teleports');
  });

  /*
   * A draw nothing can reach the goal through is refused, not priced. Here
   * `1/3` is a room the maze never touches, so no sequence of walks and lucky
   * rolls ends there — and the iteration that prices a draw climbs from zero,
   * so left ungated it would have returned a large number instead of nothing.
   */
  it('refuses a draw that cannot reach the goal', () => {
    const graph = makeWorld(
      [
        { m: 1, r: 1, n: 'Doorway', x: { e: { m: 1, r: 10, i: 'Cast: pre-0, post-900' } } },
        { m: 1, r: 10, n: 'Cell', x: { w: { m: 1, r: 1 } } },
        { m: 1, r: 11, n: 'Cell', x: { w: { m: 1, r: 1 } } },
        { m: 1, r: 3, n: 'Elsewhere', x: {} }
      ],
      { spells: [{ id: 900, n: 'muddle', ab: [[140, 0]], pw: [10, 11] }] },
      3
    );
    const route = graph.route(roomId(1, 1), roomId(1, 3), {});
    expect(route.blocked).toBe(true);
    expect(route.steps).toHaveLength(0);
  });

  /*
   * And a roll this reader cannot turn into a room is unread rather than
   * harmless — a zero modifier with no power range is a draw between room
   * zero and room zero, and room zero is not a room.
   */
  it('calls a teleport it cannot place a script, not a corridor', () => {
    const graph = maze({ id: 900, n: 'nowhere', ab: [[140, 0]] });
    const requirement = graph.get(1, 1)!.exits[0]!.requirement;
    expect(requirement?.spellEffect).toBe('script');
    expect(requirement?.landing).toBeUndefined();
  });
});

/*
 * The console asks about a room on its *name* line, which is before
 * `Obvious exits:` has completed the room and settled which of the thirteen
 * Town Gates this is. So the answer has to be refused whenever the rooms
 * sharing a name disagree — a button that sends a command the room does not
 * take is not a button that does nothing, it is one that says the text out
 * loud to everybody standing there.
 */
/*
 * A lever is filed by the exit it opens and not by the room it is pulled in,
 * because that is the direction every question about it is asked from: a walk
 * refused at a gate asks *is there anything anywhere that opens this*, and the
 * room it is standing in is the one place the answer is not.
 */
describe('the levers that open an exit', () => {
  const world = (): WorldGraph =>
    makeWorld([
      { m: 1, r: 1, n: 'Inner Gate', x: { e: { m: 1, r: 2, i: 'Door' }, w: { m: 1, r: 9 } } },
      { m: 1, r: 2, n: 'Courtyard', x: { w: { m: 1, r: 1 } } },
      {
        m: 1,
        r: 9,
        n: 'Guardroom',
        x: { e: { m: 1, r: 1 } },
        cmd: [{ say: ['pull lever', 'move lever'], opens: { room: '1/1', direction: 'e' } }]
      }
    ]);

  it('answers with the room the lever is pulled in and what to type', () => {
    expect(world().leversFor('1/1', 'e')).toEqual([
      { at: '1/9', roomName: 'Guardroom', say: 'pull lever' }
    ]);
  });

  /* The realm's own spelling first; the rest are synonyms for one lever, and
     the client sends one command — `Requirement.commands` is read the same way. */
  it('keeps only the realm’s own spelling', () => {
    expect(world().leversFor('1/1', 'e')[0]!.say).toBe('pull lever');
  });

  it('answers nothing for the other direction, and for a room with no lever', () => {
    expect(world().leversFor('1/1', 'w')).toEqual([]);
    expect(world().leversFor('1/9', 'e')).toEqual([]);
  });

  // Crumbling Ruin, Entrance 9/1012's `clear rubble` rolls strength; the Guardroom's lever does not.
  it('marks a lever the realm rolls for', () => {
    const graph = makeWorld([
      {
        m: 9,
        r: 1012,
        n: 'Crumbling Ruin, Entrance',
        x: { n: { m: 9, r: 1013, i: 'Hidden/Needs 1 Actions, any order' } },
        cmd: [
          {
            say: ['clear rubble', 'move rubble'],
            gates: [{ kind: 'roll', stat: 'strength', value: 0 }],
            opens: { room: '9/1012', direction: 'n' }
          }
        ]
      },
      { m: 9, r: 1013, n: 'Crumbling Ruin', x: {} }
    ]);
    expect(graph.leversFor('9/1012', 'n')).toEqual([
      { at: '9/1012', roomName: 'Crumbling Ruin, Entrance', say: 'clear rubble', chance: true }
    ]);
    expect(world().leversFor('1/1', 'e')[0]!.chance).toBeUndefined();
  });

  /*
   * And a door the realm names a word for is not a wall — format 38.
   *
   * `buildRealm` writes `Requirement.actions` only for an exit that *states*
   * `Needs N Actions`, and a `Door` never does, so the only place the two ends
   * meet is the lever index. 28 of Paradigm's exits and 27 of stock's are
   * priced past any character's reach and open to anybody who says `use
   * crowbar`, `sit throne` or `ask shadow guard morukai` standing in front of
   * them; every one was a wall until the price asked the index.
   */
  describe('a barrier a word opens', () => {
    const barred = (leverRoom: string): WorldGraph =>
      makeWorld([
        {
          m: 1,
          r: 1,
          n: 'Pathway',
          x: { w: { m: 1, r: 2, i: 'Door [1000 picklocks/strength]' }, e: { m: 1, r: 9 } },
          ...(leverRoom === '1/1'
            ? { cmd: [{ say: ['lift portcullis'], opens: { room: '1/1', direction: 'w' } }] }
            : {})
        },
        { m: 1, r: 2, n: 'Beyond', x: {} },
        {
          m: 1,
          r: 9,
          n: 'Guardroom',
          x: { w: { m: 1, r: 1 } },
          ...(leverRoom === '1/9'
            ? { cmd: [{ say: ['lift portcullis'], opens: { room: '1/1', direction: 'w' } }] }
            : {})
        }
      ]);

    it('prices it as the lever it is, and names no wall on the plan', () => {
      const route = barred('1/1').route('1/1', '1/2', { packKnown: true });
      expect(route.blocked).toBe(false);
      expect(route.cost).toBeLessThan(tuning().world.wallCost);
      expect(route.walls ?? []).toEqual([]);
      expect(route.blocks ?? []).toEqual([]);
    });

    /*
     * And a hidden exit whose lever wants an item the listed pack lacks is
     * **pruned**, not walled — no phrase said in this room fixes that, so the
     * price is read off the stated figure and never off the wall `openGates`
     * puts in a pruned edge's place. Getting that backwards would have made
     * every gate held open by the explain-a-refusal search look cheap.
     */
    it('does not let a lever cheapen an edge that is pruned, not walled', () => {
      const graph = makeWorld([
        {
          m: 1,
          r: 1,
          n: 'Passage',
          x: {
            w: {
              m: 1,
              r: 2,
              i: 'Hidden/Needs 1 Actions, any order',
              a: [{ say: ['lift talisman'], item: 815 }]
            }
          },
          cmd: [{ say: ['lift talisman'], opens: { room: '1/1', direction: 'w' } }]
        },
        { m: 1, r: 2, n: 'Beyond', x: {} }
      ]);
      // The realm states the lever's item on the exit and the pack is listed
      // without it, so `edgePenalty` prunes — and the lever, which is right
      // here, does not undo that.
      const pack = { packKnown: true, keys: [] };
      expect(graph.leversFor('1/1', 'w')).toHaveLength(1);
      expect(edgePenalty(graph.get(1, 1)!.exits[0]!.requirement, pack)).toBeNull();
      const route = graph.route('1/1', '1/2', pack);
      expect(route.blocked).toBe(true);
      // And the refusal still names the talisman, rather than the gates-open
      // search finding the same edge cheap and reporting something else.
      expect(route.blocks).toEqual([
        { kind: 'carry', at: '1/1', to: '1/2', name: 'Beyond', itemId: 815 }
      ]);
    });

    /*
     * The positive control for the case above, and it has to be built rather
     * than found: a **class** gate is pruned for a reason no phrase touches,
     * and the lever beside it wants nothing carried — so this is the one shape
     * where reading the wall `openGates` substitutes for a refusal, instead of
     * the price the realm states, changes an answer anybody can see.
     *
     * Both ways to the goal are shut, so the search runs with the gates held
     * open and `blocksAlong` names the cheaper one. Priced off `walled`, the
     * class gate costs the lever's thirty, its five-room corridor still comes
     * in under a wall, and the refusal reads *you are the wrong class* about a
     * door the character could have forced.
     */
    it('does not let a lever cheapen a class gate when the gates are held open', () => {
      const corridor = (from: number, to: number): Record<string, unknown> => ({
        m: 1,
        r: from,
        n: `Corridor ${from}`,
        x: { e: { m: 1, r: to } }
      });
      const graph = makeWorld([
        {
          m: 1,
          r: 1,
          n: 'Fork',
          x: {
            w: { m: 1, r: 10, i: 'Class: 3 OK, 0 NO' },
            e: { m: 1, r: 20, i: 'Item: 191' }
          },
          cmd: [{ say: ['pull lever'], opens: { room: '1/1', direction: 'w' } }]
        },
        corridor(10, 11),
        corridor(11, 12),
        corridor(12, 13),
        corridor(13, 14),
        corridor(14, 99),
        { m: 1, r: 20, n: 'Beyond the Rope', x: { e: { m: 1, r: 99 } } },
        { m: 1, r: 99, n: 'Goal', x: {} }
      ]);
      // A class the west exit turns away, and a listed pack with no rope for
      // the east one: both ways are pruned, so the gates are held open and
      // the cheaper of the two is what the refusal names.
      const route = graph.route('1/1', '1/99', { classId: 7, packKnown: true, keys: [] });
      expect(route.blocked).toBe(true);
      // The rope, one step away — not the class gate five rooms away, which
      // the lever has no bearing on at all.
      expect(route.blocks?.map((block) => block.kind)).toEqual(['carry']);
    });

    /*
     * And the pack decides, as it does for a hidden exit's levers: `use
     * crowbar` opens the warehouse door at 1/1104 and the server answers *You
     * don't have crowbar to use!* without one. 92 of Paradigm's 314 levers and
     * 91 of stock's 296 name an item. The three answers are the three states
     * the pack can be in, and the **price and the plan read them together** —
     * split in two, a door a listed pack could not open was charged the wall
     * by one and reported as no wall by the other.
     */
    it('lets the pack decide, when the word needs something carried', () => {
      const withItem = (): WorldGraph =>
        makeWorld([
          {
            m: 1,
            r: 1,
            n: 'Warehouse Door',
            x: { w: { m: 1, r: 2, i: 'Door [1000 picklocks/strength]' } },
            cmd: [{ say: ['use crowbar'], opens: { room: '1/1', direction: 'w', item: 570 } }]
          },
          { m: 1, r: 2, n: 'Warehouse', x: {} }
        ]);
      const wall = tuning().world.wallCost;

      const carried = withItem().route('1/1', '1/2', { packKnown: true, keys: [570] });
      expect(carried.cost).toBeLessThan(wall);
      expect(carried.walls ?? []).toEqual([]);

      // Listed and lacking it is the wall again — priced and reported as one.
      const lacking = withItem().route('1/1', '1/2', { packKnown: true, keys: [] });
      expect(lacking.cost).toBeGreaterThan(wall);
      expect(lacking.walls?.length).toBe(1);

      // Nobody has looked is not *not carried*: discouraged, never walled.
      const unlisted = withItem().route('1/1', '1/2', {});
      expect(unlisted.cost).toBeLessThan(wall);
      expect(unlisted.cost).toBeGreaterThan(carried.cost);
      expect(unlisted.walls ?? []).toEqual([]);
    });

    /*
     * And the plan's **headline** knows what the chip on its own row knows.
     *
     * A lever whose item the listed pack lacks is still a wall, so the block
     * is raised — and `describeBlock` composed *needs 1000 picklocks; your
     * picklocks are not known yet* from the four skill fields alone, while the
     * chip beside it said *"use crowbar" here*. Two errands for one door.
     */
    it('names the word on the block, not only on the chip', () => {
      const graph = makeWorld([
        {
          m: 1,
          r: 1,
          n: 'Warehouse Door',
          x: { w: { m: 1, r: 2, i: 'Door [1000 picklocks/strength]' } },
          cmd: [{ say: ['use crowbar'], opens: { room: '1/1', direction: 'w', item: 570 } }]
        },
        { m: 1, r: 2, n: 'Warehouse', x: {} }
      ]);
      const route = graph.route('1/1', '1/2', { packKnown: true, keys: [] });
      const wall = route.walls?.[0];
      expect(wall?.kind).toBe('door');
      expect(wall).toMatchObject({ opensBySaying: 'use crowbar' });
      expect(describeBlock(wall!)).toContain('use crowbar');
    });

    /*
     * A lever somewhere else prices the walk to it and back (todo 837), which
     * `Levers.fetchLever` makes when the server refuses the step; it was a
     * wall, and kept the Fungus Forest from Black House.
     */
    it('is priced as the walk to the word said somewhere else and back', () => {
      const here = barred('1/1').route('1/1', '1/2', { packKnown: true });
      const elsewhere = barred('1/9').route('1/1', '1/2', { packKnown: true });
      expect(elsewhere.blocked).toBe(false);
      expect(elsewhere.walls ?? []).toEqual([]);
      expect(elsewhere.cost).toBeGreaterThan(here.cost);
      expect(elsewhere.cost).toBeLessThan(tuning().world.wallCost);
      // And the step names the room the word is said in.
      expect(elsewhere.steps[0]?.obstacle?.label).toBe(
        t('map.obstacle.leverSayThere', { phrase: 'lift portcullis', roomName: 'Guardroom' })
      );
    });

    /*
     * Levers with no count are alternatives, as `Levers.fetchLever` walks them:
     * one room is visited, the cheapest there and back. 1/8 is a pit with no
     * way out, so a lever there opens nothing for this character.
     */
    const levered = (leverRooms: readonly string[]): WorldGraph => {
      const lever = (room: string): object =>
        leverRooms.includes(room)
          ? { cmd: [{ say: ['lift portcullis'], opens: { room: '1/1', direction: 'w' } }] }
          : {};
      return makeWorld([
        {
          m: 1,
          r: 1,
          n: 'Pathway',
          x: {
            w: { m: 1, r: 2, i: 'Door [1000 picklocks/strength]' },
            e: { m: 1, r: 9 },
            n: { m: 1, r: 8 },
            s: { m: 1, r: 7 }
          }
        },
        { m: 1, r: 2, n: 'Beyond', x: {} },
        { m: 1, r: 7, n: 'Barracks', x: { n: { m: 1, r: 1 } }, ...lever('1/7') },
        { m: 1, r: 8, n: 'Pit', x: {}, ...lever('1/8') },
        { m: 1, r: 9, n: 'Guardroom', x: { w: { m: 1, r: 1 } }, ...lever('1/9') }
      ]);
    };

    it('leaves it a wall when the only lever room has no way back', () => {
      const route = levered(['1/8']).route('1/1', '1/2', { packKnown: true });
      expect(route.walls?.length).toBe(1);
    });

    it('takes another lever room when one is kept out of or has no way back', () => {
      const graph = levered(['1/7', '1/8', '1/9']);
      const route = graph.route('1/1', '1/2', { packKnown: true, avoid: new Set(['1/9']) });
      expect(route.blocked).toBe(false);
      expect(route.walls ?? []).toEqual([]);
    });
  });

  /* A room-script command that moves you is a portal, not a lever, and the two
     are told apart by `opens` — the field that exists for exactly that. */
  it('does not read a teleport as a lever', () => {
    const graph = makeWorld([
      { m: 1, r: 1, n: 'Pool', x: {}, cmd: [{ say: ['dive pool'], to: '1/2' }] },
      { m: 1, r: 2, n: 'Cavern', x: {} }
    ]);
    expect(graph.leversFor('1/2', 'n')).toEqual([]);
  });

  /* Several levers for one exit come back in the order the rooms were read, so
     `specific order` is honoured by whoever sends them. */
  it('keeps every lever an exit needs', () => {
    const graph = makeWorld([
      { m: 1, r: 1, n: 'Gate', x: { n: { m: 1, r: 2, i: 'Hidden/Needs 2 Actions' } } },
      { m: 1, r: 2, n: 'Beyond', x: {} },
      {
        m: 1,
        r: 3,
        n: 'West Room',
        cmd: [{ say: ['pull red'], opens: { room: '1/1', direction: 'n' } }],
        x: {}
      },
      {
        m: 1,
        r: 4,
        n: 'East Room',
        cmd: [{ say: ['pull blue'], opens: { room: '1/1', direction: 'n' } }],
        x: {}
      }
    ]);
    expect(graph.leversFor('1/1', 'n').map((lever) => lever.at)).toEqual(['1/3', '1/4']);
  });
});

describe('what a door costs to force', () => {
  /*
   * Both numbers, because that is what `parseInstruction` produces for this
   * raw string: `[N picklocks/strength]` records the same figure for each
   * channel. A fixture that set only `pickDifficulty` while its own `raw`
   * offered strength was crediting a warrior's strength against a lock the
   * realm had never said strength opened.
   */
  const door = (difficulty: number): Requirement => ({
    kind: 'door',
    raw: `Door [${difficulty} picklocks/strength]`,
    pickDifficulty: difficulty,
    bashDifficulty: difficulty
  });

  /** `Key: 2126 [or 157 picklocks]` — 89 exits in the shipped realm. */
  const pickOnly = (difficulty: number): Requirement => ({
    kind: 'door',
    raw: `Door [${difficulty} picklocks]`,
    pickDifficulty: difficulty
  });

  it('costs nothing when the realm asks nothing of the character', () => {
    expect(edgePenalty(door(0), {})).toBe(0);
  });

  it('is priced as a wall below the minimum, and worse the further below', () => {
    const weak = edgePenalty(door(1000), { strength: 30 })!;
    const nearly = edgePenalty(door(1000), { strength: 900 })!;
    expect(weak).toBeGreaterThan(100_000);
    expect(nearly).toBeGreaterThan(100_000);
    expect(weak).toBeGreaterThan(nearly);
    // And still a number: when there is no other way, it is the way.
    expect(edgePenalty(door(3000), { strength: 30 })).not.toBeNull();
    /*
     * The grade stays on the door's own scale. It was `wall × (1 − ratio)` on
     * top of the wall, so the gap between two doors the character could not
     * force was worth tens of thousands of plain steps, and the router walked
     * them: a strength-90 character went three maps round to prefer a 100
     * door over a 251 one.
     */
    const { wallCost, wallTiebreak } = tuning().world;
    expect(weak - nearly).toBeLessThanOrEqual(wallTiebreak);
    expect(weak).toBeLessThanOrEqual(wallCost + wallTiebreak * 2);
  });

  // A door the character can bash or pick costs nothing past its step (`gradedCost`).
  it('costs nothing from the minimum up', () => {
    expect(edgePenalty(door(30), { strength: 30 })).toBe(0);
    expect(edgePenalty(door(30), { strength: 150 })).toBe(0);
    expect(edgePenalty(door(30), { strength: 29 })!).toBeGreaterThan(100_000);
  });

  it('takes whichever of picklocks and strength is the better, and knows nothing means neither', () => {
    expect(edgePenalty(door(30), { pickSkill: 40, strength: 5 })).toBe(0);
    expect(edgePenalty(door(30), {})!).toBeGreaterThan(100_000);
  });

  it('does not credit strength against a lock the realm says only picklocks open', () => {
    // The same character, the same number, and the only difference is whether
    // the instruction offered `/strength` at all.
    expect(edgePenalty(door(30), { strength: 200 })).toBe(0);
    expect(edgePenalty(pickOnly(30), { strength: 200 })!).toBeGreaterThan(100_000);
    expect(edgePenalty(pickOnly(30), { pickSkill: 200 })).toBe(0);
  });

  it('costs nothing when the realm records no number at all', () => {
    // `Door`, 1,015 of them in the shipped realm: the walker opens them.
    expect(edgePenalty({ kind: 'door', raw: 'Door' }, {})).toBe(0);
  });

  /*
   * The walker picks only under *Auto-Pick Locks* and bashes only under
   * *Auto-Bash Doors*, so a skill it will not spend is no way through: a
   * route planned on it walks up to the lock and stops. Absent is both.
   */
  it('credits only the skills the walker is allowed to use', () => {
    const bashOnly = { pick: false, bash: true, search: true, levers: true, disarm: true };
    const pickOnlyForcing = { pick: true, bash: false, search: true, levers: true, disarm: true };
    expect(edgePenalty(door(30), { strength: 150, forcing: pickOnlyForcing })!).toBeGreaterThan(
      100_000
    );
    expect(edgePenalty(door(30), { strength: 150, forcing: bashOnly })).toBe(0);
    expect(edgePenalty(door(30), { pickSkill: 150, forcing: bashOnly })!).toBeGreaterThan(100_000);
    expect(edgePenalty(door(30), { pickSkill: 150, forcing: pickOnlyForcing })).toBe(0);
    // A lock a picklock may open, picking switched off: a wall, and the key
    // still opens it.
    const keyed: Requirement = {
      kind: 'key',
      raw: 'Key: 7 [or 30 picklocks]',
      keyId: 7,
      pickDifficulty: 30
    };
    expect(edgePenalty(keyed, { pickSkill: 150, forcing: bashOnly })!).toBeGreaterThan(100_000);
    expect(edgePenalty(keyed, { pickSkill: 150, keys: [7], forcing: bashOnly })).toBe(0);
  });

  // Search Hidden Exits and Pull Levers off (todo 118): the walk stops there, so a wall.
  it('walls a hidden way whose search or levers are switched off', () => {
    const all = { pick: true, bash: true, search: true, levers: true, disarm: true };
    const searched: Requirement = { kind: 'hidden', raw: 'Hidden/Searchable', searchable: true };
    const levered: Requirement = {
      kind: 'hidden',
      raw: 'Hidden/Needs 1 Actions',
      actions: [{ say: ['pull lever'] }]
    };
    const wall = tuning().world.wallCost;
    expect(edgePenalty(searched, { perception: 50, forcing: all })!).toBeLessThan(wall);
    expect(edgePenalty(searched, { perception: 50, forcing: { ...all, search: false } })).toBe(
      wall
    );
    expect(edgePenalty(levered, { forcing: all })!).toBeLessThan(wall);
    expect(edgePenalty(levered, { forcing: { ...all, levers: false } })).toBe(wall);
  });

  it('names the switch that walls a hidden exit on the route', () => {
    const graph = makeWorld([
      { m: 1, r: 1, n: 'Start', x: { e: { m: 1, r: 2, i: 'Hidden/Searchable' } } },
      { m: 1, r: 2, n: 'Vault', x: { w: { m: 1, r: 1 } } }
    ]);
    const all = { pick: true, bash: true, search: true, levers: true, disarm: true };
    // Positive control: on, the search is a price and nothing is named.
    const on = graph.route('1/1', '1/2', { perception: 50, forcing: all });
    expect(on.walls ?? []).toEqual([]);
    const off = graph.route('1/1', '1/2', { perception: 50, forcing: { ...all, search: false } });
    expect(off.walls?.[0]).toMatchObject({ kind: 'switchedOff', barrier: 'search' });
  });

  it('says which skill is switched off rather than that it is lacking', () => {
    const graph = makeWorld([
      { m: 1, r: 1, n: 'Start', x: { e: { m: 1, r: 2, i: 'Door [30 picklocks/strength]' } } },
      { m: 1, r: 2, n: 'Vault', x: { w: { m: 1, r: 1 } } }
    ]);
    const route = graph.route('1/1', '1/2', {
      strength: 150,
      pickSkill: 0,
      forcing: { pick: true, bash: false, search: true, levers: true, disarm: true }
    });
    expect(route.walls?.[0]).toMatchObject({ kind: 'door', switchedOff: ['strength'] });
    expect(describeBlock(route.walls![0]!)).toContain('bashing doors is switched off');
  });

  /* The party's figure prices the door; the block says this character's own (2026-11-05). */
  it("says this character's own figures where the party's priced the door", () => {
    const graph = makeWorld([
      { m: 1, r: 1, n: 'Start', x: { e: { m: 1, r: 2, i: 'Door [80 picklocks/strength]' } } },
      { m: 1, r: 2, n: 'Vault', x: { w: { m: 1, r: 1 } } }
    ]);
    const route = graph.route('1/1', '1/2', {
      strength: 60,
      pickSkill: 50,
      own: { picklocks: 0, strength: 43 },
      forcing: { pick: true, bash: true, search: true, levers: true, disarm: true }
    });
    expect(route.walls?.[0]).toMatchObject({ kind: 'door', picklocks: 0, strength: 43 });
    expect(describeBlock(route.walls![0]!)).toContain('you have 0 picklocks and 43 strength');
  });
});

describe('an edge the live server refused', () => {
  it('is priced as a wall, not preferred while any other way exists', () => {
    const graph = makeWorld([
      { m: 1, r: 1, n: 'A', x: { e: { m: 1, r: 2 }, s: { m: 1, r: 3 } } },
      { m: 1, r: 2, n: 'B', x: { w: { m: 1, r: 1 } } },
      { m: 1, r: 3, n: 'C', x: { n: { m: 1, r: 1 }, e: { m: 1, r: 4 } } },
      { m: 1, r: 4, n: 'D', x: { w: { m: 1, r: 3 }, n: { m: 1, r: 2 } } }
    ]);
    // Directly east is one step; the server refused it live, so the route
    // goes round — and still arrives, because a wall is a price, not a hole.
    const route = graph.route('1/1', '1/2', { refused: new Set(['1/1|e']) });
    expect(route.blocked).toBe(false);
    expect(route.steps.map((step) => step.command)).toEqual(['s', 'e', 'n']);
  });
});

describe('naming what blocked a route', () => {
  /*
   * Two rooms with one way between them, shut. The realm has no other path, so
   * the route is refused -- and the refusal used to be one line of free text
   * that named nothing.
   */
  const gated = (instruction: string): Array<Record<string, unknown>> => [
    // `i` is the exit's raw instruction, which is what the realm file carries
    // and `parseInstruction` reads -- not a pre-parsed requirement object.
    { m: 1, r: 1, n: 'Start', x: { e: { m: 1, r: 2, i: instruction } } },
    { m: 1, r: 2, n: 'Vault', x: { w: { m: 1, r: 1 } } }
  ];

  it('names the lock, and the key, on a way it cannot open', () => {
    const graph = makeWorld(gated('Key: 1124'));
    const route = graph.route(roomId(1, 1), roomId(1, 2), { keys: [], packKnown: true });
    expect(route.blocked).toBe(true);
    expect(route.blocks).toEqual([
      { kind: 'key', at: '1/1', to: '1/2', name: 'Vault', keyId: 1124 }
    ]);
    // The number, because this fixture's realm has no item table to name it
    // from — see the shipped-realm test for the sentence a real one produces.
    expect(route.reason).toContain('1124');
    expect(route.reason).toContain('Vault');
  });

  // Todo 62: a door this session's walk opened is a plain corridor inside its
  // close timer, so the same pack crosses with no key and nothing is named.
  it('crosses a key door the walk opened with no key and names nothing', () => {
    const graph = makeWorld(gated('Key: 1124'));
    const traveller = { keys: [], packKnown: true };
    // Positive control: the same door, not opened, is still refused.
    expect(graph.route(roomId(1, 1), roomId(1, 2), traveller).blocked).toBe(true);
    const route = graph.route(roomId(1, 1), roomId(1, 2), {
      ...traveller,
      opened: new Set(['1/1|e'])
    });
    expect(route.blocked).toBe(false);
    expect(route.blocks ?? []).toEqual([]);
    expect(route.steps.map((step) => step.command)).toEqual(['e']);
  });

  it('names the level it wanted and the level the character is', () => {
    const graph = makeWorld(gated('Level: 12 to 999'));
    const route = graph.route(roomId(1, 1), roomId(1, 2), { level: 9 });
    expect(route.blocks).toEqual([
      // No `maxLevel`: `999` is how the realm writes no ceiling.
      { kind: 'level', at: '1/1', to: '1/2', name: 'Vault', level: 9, minLevel: 12 }
    ]);
    // The number that was not met is the whole of what somebody can act on.
    expect(route.reason).toContain('12');
    expect(route.reason).toContain('9');
  });

  it('names a toll it cannot pay', () => {
    const graph = makeWorld(gated('Toll'));
    const route = graph.route(roomId(1, 1), roomId(1, 2), { wealth: 0 });
    // No price on the block: `Toll` with no number is a gate the realm did not
    // price, and inventing one would be worse than saying nothing.
    expect(route.blocks).toEqual([
      { kind: 'toll', at: '1/1', to: '1/2', name: 'Vault', purseCopper: 0 }
    ]);
  });

  /*
   * The reported failure, said in words somebody can act on.
   *
   * *"you have nothing to pay it with"* was the only thing this could say while
   * the price went unread, and it is wrong for a character holding money that
   * is merely not enough. The number that was not met is the whole of what
   * anybody can do something about — the rule the level gate above follows.
   */
  it('states what a priced toll costs and what the purse holds', () => {
    const graph = makeWorld(gated('Toll: 5'));
    const route = graph.route(roomId(1, 1), roomId(1, 2), { wealth: 200 });
    expect(route.blocks).toEqual([
      { kind: 'toll', at: '1/1', to: '1/2', name: 'Vault', tollCopper: 500, purseCopper: 200 }
    ]);
    // Whole gold where it divides evenly, which is how the realm prices tolls
    // and how the server says it on the wire (`5 gold crowns`).
    expect(route.reason).toContain('5 gold');
    expect(route.reason).toContain('2 gold');
  });

  /* A purse that is not a whole number of gold keeps its own unit rather than
     being rounded into a coin nobody is holding. */
  it('states an odd purse in the coin it is actually in', () => {
    const graph = makeWorld(gated('Toll: 5'));
    const route = graph.route(roomId(1, 1), roomId(1, 2), { wealth: 237 });
    expect(route.reason).toContain('237 copper');
  });

  /*
   * Every condition, not the first. Clearing one and being refused again by a
   * condition that was there all along is the failure `HangUp`'s accumulated
   * `reasons[]` already exists to prevent.
   */
  it('accumulates, so clearing one gate does not surprise you with the next', () => {
    const graph = makeWorld([
      {
        m: 1,
        r: 1,
        n: 'Start',
        x: { e: { m: 1, r: 2, i: 'Level: 12 to 999' } }
      },
      {
        m: 1,
        r: 2,
        n: 'Middle',
        x: { e: { m: 1, r: 3, i: 'Key: 7' }, w: { m: 1, r: 1 } }
      },
      { m: 1, r: 3, n: 'End', x: { w: { m: 1, r: 2 } } }
    ]);
    const route = graph.route(roomId(1, 1), roomId(1, 3), {
      level: 9,
      keys: [],
      packKnown: true
    });
    expect(route.blocks?.map((block) => block.kind)).toEqual(['level', 'key']);
    // In walking order, so the first one met is the first one read.
    expect(
      route.blocks?.map((block) => (block.kind === 'unreachable' ? null : block.name))
    ).toEqual(['Middle', 'End']);
  });

  it('says so plainly when the two rooms are not joined at all', () => {
    const graph = makeWorld([
      { m: 1, r: 1, n: 'Start', x: {} },
      { m: 1, r: 2, n: 'Island', x: {} }
    ]);
    const route = graph.route(roomId(1, 1), roomId(1, 2));
    expect(route.blocks).toEqual([{ kind: 'unreachable' }]);
  });

  it('reports nothing when there is a way round', () => {
    // The gate is real, and irrelevant: a route that exists is not a refusal,
    // and naming a door nobody has to open would be noise.
    const graph = makeWorld([
      {
        m: 1,
        r: 1,
        n: 'Start',
        x: { e: { m: 1, r: 2, i: 'Key: 7' }, s: { m: 1, r: 3 } }
      },
      { m: 1, r: 2, n: 'Vault', x: {} },
      { m: 1, r: 3, n: 'Long way', x: { e: { m: 1, r: 2 } } }
    ]);
    const route = graph.route(roomId(1, 1), roomId(1, 2), { keys: [] });
    expect(route.blocked).toBe(false);
    expect(route.blocks).toBeUndefined();
  });

  /*
   * `edgeBlock` is a second reading of the same decisions `edgePenalty` makes,
   * kept separate because one runs in the A* hot loop and the other only along
   * a found path. Separate readings drift, so they are asserted against each
   * other: a pruned edge with no block would refuse in silence, and a block on
   * a priced edge would name a gate the character can walk through.
   *
   * **Driven off `REQUIREMENT_KINDS`, not off a list here.** The list here is
   * what let the class gate ship pruning with nothing to say about it: it was
   * added to `edgePenalty` in todo 03 and to neither this file nor
   * `edgeBlock`, so a route stopped by a class gate reported that the two
   * rooms were not joined in the data. Every kind now has to appear, and the
   * assertion below fails the build for one that does not.
   */
  /*
   * `Class: 0 OK, 3 NO` bars one class and admits the rest. It cost an unread
   * condition's price for everybody else until the gates were judged in one
   * place (2026-10-02); a gate that is read and passes costs nothing.
   */
  it('lets a class gate that names only the class it bars through for free', () => {
    const barsThree: Requirement = { kind: 'class', raw: 'Class: 0 OK, 3 NO', classNo: 3 };
    expect(edgePenalty(barsThree, { classId: 5 })).toBe(0);
    expect(edgePenalty(barsThree, { classId: 3 })).toBeNull();
    expect(edgePenalty(barsThree, {})).toBeGreaterThan(0);
  });

  it('agrees with edgePenalty about what is impassable', () => {
    const requirements: Requirement[] = [
      { kind: 'key', raw: 'Key: 1', keyId: 1 },
      { kind: 'key', raw: 'Key: 1 [or 30]', keyId: 1, pickDifficulty: 30 },
      { kind: 'level', raw: 'L', minLevel: 12 },
      { kind: 'level', raw: 'L', maxLevel: 3 },
      { kind: 'level', raw: 'L', minLevel: 1, maxLevel: 999 },
      { kind: 'toll', raw: 'Toll' },
      { kind: 'door', raw: 'Door' },
      { kind: 'trap', raw: 'Trap', damage: 5 },
      { kind: 'hidden', raw: 'Hidden', searchable: true },
      { kind: 'text', raw: 'Text: go path' },
      { kind: 'room-spell', raw: 'Spell: 1375', waits: { in: ['17/3247'], ticks: 1 } },
      {
        kind: 'room-spell',
        raw: 'Spell: 1375',
        waits: { in: ['17/3247'], ticks: 1 },
        gates: [{ kind: 'class', id: 1, is: true }]
      },
      { kind: 'class', raw: 'Class: 3 OK, 0 NO', classOk: 3 },
      { kind: 'class', raw: 'Class: 0 OK, 3 NO', classNo: 3 },
      { kind: 'race', raw: 'Race: 13 OK, 0 NO', raceOk: 13 },
      { kind: 'race', raw: 'Race: 0 OK, 13 NO', raceNo: 13 },
      {
        kind: 'alignment',
        raw: 'Alignment: Saint to Seedy',
        minAlignment: 'Saint',
        maxAlignment: 'Seedy'
      },
      { kind: 'alignment', raw: 'Alignment: ??? to ???' },
      { kind: 'ability', raw: 'Ability: 152 w/value 1 to 1', abilityId: 152 },
      { kind: 'ability', raw: 'Ability: 0 w/value 0 to 0' },
      { kind: 'cast', raw: 'Cast: pre-0, post-1257', castPost: 1257, spellEffect: 'scatters' },
      { kind: 'cast', raw: 'Cast: pre-0, post-702', castPost: 702, spellEffect: 'script' },
      { kind: 'cast', raw: 'Cast: pre-0, post-310', castPost: 310, spellEffect: 'plain' },
      { kind: 'cast', raw: 'Cast: pre-0, post-0' },
      { kind: 'spell', raw: 'Spell Trap: 905', spellId: 905, spellEffect: 'plain', damage: 16 },
      { kind: 'spell', raw: 'Spell Trap: 1', spellId: 1, spellEffect: 'scatters' },
      { kind: 'item', raw: 'Item: 191', keyId: 191 },
      { kind: 'item', raw: 'Item: 0' },
      // A lever that wants an item is the one hidden shape that can be a
      // wall — todo 13 — so both halves are asked about it, with the item
      // among the keys one traveller carries and absent from the other's.
      {
        kind: 'hidden',
        raw: 'Hidden/Needs 1 Actions, any order',
        actionsNeeded: 1,
        actions: [{ say: ['hold up talisman'], item: 191 }]
      },
      {
        kind: 'hidden',
        raw: 'Hidden/Needs 2 Actions, any order',
        actionsNeeded: 2,
        actions: [
          { say: ['pull lever'] },
          { say: ['raise idol'], item: 3544, at: { map: 1, room: 9 } }
        ]
      },
      { kind: 'timed', raw: 'Timed: 0*5 minutes' },
      { kind: 'unknown', raw: '?' }
    ];
    // Every kind the union names has to be exercised, or the agreement below
    // is an agreement about the kinds somebody remembered.
    expect(new Set(requirements.map((entry) => entry.kind))).toEqual(new Set(REQUIREMENT_KINDS));

    const travellers: Traveller[] = [
      {},
      // A pack nobody has listed, and the same pack listed and empty: the two
      // the `packKnown` flag exists to tell apart, and the pair that would
      // silently agree if it were dropped.
      { level: 9, wealth: 0, keys: [] },
      { level: 9, wealth: 0, keys: [], packKnown: true },
      { level: 40, wealth: 500, keys: [1, 191], packKnown: true },
      { level: null, wealth: null, keys: [] },
      { classId: 3, raceId: 13, alignment: 'Good' },
      { classId: 6, raceId: 2, alignment: 'FIEND' },
      { classId: null, raceId: null, alignment: null }
    ];
    for (const requirement of requirements) {
      for (const traveller of travellers) {
        const pruned = edgePenalty(requirement, traveller) === null;
        const blocked = edgeBlock(requirement, traveller) !== null;
        expect(blocked, `${requirement.raw} / ${JSON.stringify(traveller)}`).toBe(pruned);
      }
    }
  });

  /*
   * The third reading, and the one the plan's head is drawn from: a door
   * priced as a wall rather than pruned. Asserted against the price itself,
   * so a change to the grading cannot leave a walked wall unnamed.
   */
  it('edgeWall names exactly the doors edgePenalty prices as a wall', () => {
    const requirements: Requirement[] = [
      { kind: 'door', raw: 'Door' },
      {
        kind: 'door',
        raw: 'Door [301 picklocks/strength]',
        pickDifficulty: 301,
        bashDifficulty: 301
      },
      { kind: 'door', raw: 'Door [any picklocks/strength]', pickDifficulty: 0, bashDifficulty: 0 },
      { kind: 'key', raw: 'Key: 1', keyId: 1 },
      { kind: 'key', raw: 'Key: 1 [or 81 picklocks]', keyId: 1, pickDifficulty: 81 },
      { kind: 'level', raw: 'Level: 10 to 999', minLevel: 10, maxLevel: 999 }
    ];
    const travellers: Traveller[] = [
      {},
      { pickSkill: 0, strength: 50 },
      { pickSkill: 400 },
      { strength: 2000 },
      { keys: [1], packKnown: true },
      { keys: [], packKnown: true },
      { level: 4 }
    ];
    for (const requirement of requirements) {
      for (const traveller of travellers) {
        const priced = edgePenalty(requirement, traveller);
        const walled =
          priced !== null &&
          priced >= 100_000 &&
          (requirement.kind === 'door' || requirement.kind === 'key');
        expect(
          edgeWall(requirement, traveller) !== null,
          `${requirement.raw} / ${JSON.stringify(traveller)}`
        ).toBe(walled);
      }
    }
  });
});

describe('describeBlock', () => {
  /*
   * The union and the runtime list that renders it move together. A kind added
   * to `RouteBlock` and not described here is a route that refuses in silence,
   * which is exactly the failure this pair of halves exists to catch.
   */
  const sample: Record<(typeof ROUTE_BLOCK_KINDS)[number], RouteBlock> = {
    key: { kind: 'key', at: '1/1', to: '1/2', name: 'Vault', keyId: 3 },
    usedUp: { kind: 'usedUp', at: '1/1', to: '1/2', name: 'token of Silvermere' },
    level: { kind: 'level', at: '1/1', to: '1/2', name: 'Vault', level: 9, minLevel: 12 },
    toll: { kind: 'toll', at: '1/1', to: '1/2', name: 'Bridge' },
    carry: {
      kind: 'carry',
      at: '1/1',
      to: '1/2',
      name: 'Cliff Edge',
      itemId: 191,
      itemName: 'rope and grapple'
    },
    born: {
      kind: 'born',
      at: '1/1',
      to: '1/2',
      name: 'Crypt, Shadowed Hall',
      condition: 'class',
      mine: 'Paladin',
      admits: 'Warlock'
    },
    door: {
      kind: 'door',
      at: '1/1',
      to: '1/2',
      name: 'Massive Doors',
      pickDifficulty: 81,
      picklocks: 0,
      strength: 50,
      keyId: 593,
      itemName: 'black serpent key'
    },
    quest: {
      kind: 'quest',
      at: '2/9458',
      to: '2/9459',
      name: "Dragon's Teeth Pass",
      abilityId: 204,
      counterName: 'GuildmasterQuest',
      held: 0,
      atLeast: 1,
      atMost: 999
    },
    keptOut: {
      kind: 'keptOut',
      at: '3/731',
      to: '8/978',
      name: 'Negative Power Plane',
      word: 'Negative Power Plane'
    },
    switchedOff: {
      kind: 'switchedOff',
      at: '1/1368',
      to: '1/1369',
      name: 'Hall',
      barrier: 'search'
    },
    hit: {
      kind: 'hit',
      at: '1/1',
      to: '1/2',
      name: 'Pit',
      command: 'go hole',
      spellName: 'fall',
      most: 15
    },
    unreachable: { kind: 'unreachable' }
  };

  for (const kind of ROUTE_BLOCK_KINDS) {
    it(`says something about a ${kind} block`, () => {
      expect(describeBlock(sample[kind]).length).toBeGreaterThan(0);
    });
  }

  it('says every channel a door yields to, and only the skills the realm named', () => {
    // `[or 81 picklocks]` says nothing about strength, so neither does this.
    const keyed = describeBlock(sample.door);
    expect(keyed).toContain('black serpent key or 81 picklocks');
    expect(keyed).toContain('you have 0 picklocks');
    expect(keyed).not.toContain('strength');
    const both = describeBlock({
      kind: 'door',
      at: '1/1',
      to: '1/2',
      name: 'Vault',
      pickDifficulty: 1000,
      bashDifficulty: 1000,
      picklocks: null,
      strength: 40
    });
    expect(both).toContain('needs 1000 picklocks or 1000 strength');
    expect(both).toContain('you have 40 strength, your picklocks is not known yet');
  });

  it('says the lock is shut when the realm does not name a key', () => {
    expect(describeBlock({ kind: 'key', at: '1/1', to: '1/2', name: 'Vault' })).toContain('locked');
  });

  it('does not claim a level the character has not been told yet', () => {
    // Unknown is never the reassuring answer, and it is never a number either.
    const said = describeBlock({
      kind: 'level',
      at: '1/1',
      to: '1/2',
      name: 'Vault',
      level: null,
      minLevel: 12
    });
    expect(said).toContain('not known');
  });

  /*
   * The other half of the union: which kinds name an errand. A kind added to
   * `RouteBlock` and not read here is a door the panel offers nothing about,
   * which is the failure todo 07's tick was built to end.
   */
  it('names the item a block wants, and only where it states both halves', () => {
    expect(blockItem(sample.door)).toEqual({ id: 593, name: 'black serpent key' });
    expect(blockItem(sample.carry)).toEqual({ id: 191, name: 'rope and grapple' });
    // A key by number alone is not an errand: the pack is counted by name.
    expect(blockItem(sample.key)).toBeNull();
    for (const kind of ['level', 'toll', 'born', 'unreachable'] as const) {
      expect(blockItem(sample[kind]), kind).toBeNull();
    }
  });
});

/*
 * A locked door and the long way round (todo 805). The router walls or prunes
 * a door the character holds no key for, and a wall loses to any way round
 * however long — so the key that opens it has to be weighed, fetch and all.
 */
describe('a way only a key opens', () => {
  const lacking: Traveller = { keys: [], packKnown: true, level: 9 };
  /** The walk the route panel reads, as the navigation engine plans it. */
  const read = (graph: WorldGraph, options: RouteOptions = { alternatives: true }): Route =>
    leg(planRealmOf(graph), WINS, '1/1', '1/3', lacking, options);
  /**
   * Start → Hall → Vault through a door `Key: 1124`, or thirty rooms round;
   * the key is sold `shopAt` rooms north of the start. `gate` puts a second
   * condition on the Hall's way into the vault; `round` false drops the way
   * round, so the door is the only way.
   */
  const vault = (shopAt: number | null, opts: { gate?: string; round?: boolean } = {}) => {
    const round = opts.round ?? true;
    const rooms: Array<Record<string, unknown>> = [
      {
        m: 1,
        r: 1,
        n: 'Start',
        x: {
          e: { m: 1, r: 2, i: 'Key: 1124' },
          ...(round ? { s: { m: 1, r: 100 } } : {}),
          ...(shopAt === null ? {} : { n: { m: 1, r: 200 } })
        }
      },
      {
        m: 1,
        r: 2,
        n: 'Hall',
        x: { w: { m: 1, r: 1 }, e: { m: 1, r: 3, ...(opts.gate ? { i: opts.gate } : {}) } }
      },
      { m: 1, r: 3, n: 'Vault', x: { w: { m: 1, r: 2 } } }
    ];
    if (round) {
      for (let i = 0; i < 30; i += 1) {
        rooms.push({
          m: 1,
          r: 100 + i,
          n: 'Long Way',
          x: {
            n: { m: 1, r: i === 0 ? 1 : 100 + i - 1 },
            s: i === 29 ? { m: 1, r: 3 } : { m: 1, r: 100 + i + 1 }
          }
        });
      }
    }
    for (let i = 0; i < (shopAt ?? 0); i += 1) {
      rooms.push({
        m: 1,
        r: 200 + i,
        n: 'Lane',
        x: {
          s: { m: 1, r: i === 0 ? 1 : 200 + i - 1 },
          ...(i < shopAt! - 1 ? { n: { m: 1, r: 200 + i + 1 } } : {})
        },
        ...(i === shopAt! - 1 ? { s: 1 } : {})
      });
    }
    return makeWorld(rooms, {
      items: [{ id: 1124, n: 'angular key' }],
      shops: [{ id: 1, n: 'Locksmith', items: [1124], markup: 0 }]
    });
  };

  it('offers the way through the door when the key is near enough to fetch', () => {
    const route = read(vault(1));
    expect(route.steps).toHaveLength(31);
    // The planned walk whole: out to the locksmith, back, and through the door.
    expect(route.unlocks?.steps.map((step) => step.command)).toEqual(['n', 's', 'e', 'e']);
    expect(route.unlocks?.needs).toEqual([{ id: 1124, name: 'angular key' }]);
    // What pressing it collects, and that a prefix short of the door wants nothing.
    expect(itemsWanted(route.unlocks!)).toEqual([{ id: 1124, name: 'angular key' }]);
    expect(itemsWanted({ ...route.unlocks!, steps: [] })).toEqual([]);
    // Only for a reader: a loop's leg does not go on errands.
    expect(read(vault(1), {}).unlocks).toBeUndefined();
  });

  it('prices the fetch, so a key further off than the way round is not offered', () => {
    expect(read(vault(20)).unlocks).toBeUndefined();
  });

  it('offers nothing for a key nobody can fetch', () => {
    expect(read(vault(null)).unlocks).toBeUndefined();
  });

  it('carries the way the key opens beside a refusal', () => {
    const route = read(vault(1, { round: false }));
    expect(route.blocked).toBe(true);
    expect(route.unlocks?.blocked).toBe(false);
    expect(route.unlocks?.steps.map((step) => step.command)).toEqual(['n', 's', 'e', 'e']);
    expect(itemsWanted(route.unlocks!)).toEqual([{ id: 1124, name: 'angular key' }]);
  });

  it('offers nothing where the key would not be enough', () => {
    const route = read(vault(1, { round: false, gate: 'Level: 20 to 999' }));
    expect(route.blocked).toBe(true);
    expect(route.unlocks).toBeUndefined();
  });
});

/*
 * The ways and places a player keeps out of (todo 806): a word a way's script
 * phrase says, or a room's name does. Walked unwatched, they prune; planned
 * for a reader, the way through and the way round are offered side by side.
 */
describe('ways and places kept out of', () => {
  const vortex = { words: ['vortex'] };
  /**
   * From the Mossy Tunnel, `go vortex` reaches the goal in two moves through
   * the Black Wasteland; the way round is thirteen. `round` false drops it.
   */
  const tunnel = (round = true): WorldGraph => {
    const rooms: Array<Record<string, unknown>> = [
      {
        m: 1,
        r: 1,
        n: 'Mossy Tunnel',
        x: round ? { s: { m: 1, r: 100 } } : {},
        cmd: [{ say: ['go vortex', 'enter vortex'], to: '3/1' }]
      },
      { m: 3, r: 1, n: 'Black Wasteland', x: { e: { m: 1, r: 2 } } },
      { m: 1, r: 2, n: 'Goal', x: {} }
    ];
    if (round) {
      for (let i = 0; i < 12; i += 1) {
        rooms.push({
          m: 1,
          r: 100 + i,
          n: 'Long Way',
          x: {
            n: { m: 1, r: i === 0 ? 1 : 100 + i - 1 },
            s: i === 11 ? { m: 1, r: 2 } : { m: 1, r: 100 + i + 1 }
          }
        });
      }
    }
    return makeWorld(rooms);
  };

  it('plans round a way kept out of, for a walk nobody is watching', () => {
    const route = tunnel().route('1/1', '1/2', { keepOut: vortex });
    expect(route.blocked).toBe(false);
    expect(route.steps).toHaveLength(13);
    expect(route.steps.some((step) => step.command === 'go vortex')).toBe(false);
    // Without the list, the vortex is two moves.
    expect(tunnel().route('1/1', '1/2').steps).toHaveLength(2);
  });

  it('offers the way through beside the way round, for a reader', () => {
    const route = tunnel().route('1/1', '1/2', { keepOut: vortex }, { alternatives: true });
    expect(route.steps.map((step) => step.command)).toEqual(['go vortex', 'e']);
    expect(route.steps[0]!.keptOut).toBe('vortex');
    expect(route.keptOut?.words).toEqual(['vortex']);
    expect(route.keptOut?.round.steps).toHaveLength(13);
  });

  /*
   * The way through is priced past its moves (lairs, hazards), so it can cross
   * the vortex where the way round is no longer: no choice is asked then.
   */
  it('walks round without asking where the way round is no more moves', () => {
    const graph = makeWorld([
      {
        m: 1,
        r: 1,
        n: 'Mossy Tunnel',
        x: { s: { m: 1, r: 4 } },
        cmd: [{ say: ['go vortex'], to: '3/1' }]
      },
      { m: 3, r: 1, n: 'Black Wasteland', x: { e: { m: 1, r: 2 } } },
      { m: 1, r: 4, n: 'Scalding Pool', x: { e: { m: 1, r: 2 } } },
      { m: 1, r: 2, n: 'Goal', x: {} }
    ]);
    const hazard = (room: WorldRoom): number | null =>
      room.name === 'Scalding Pool' ? 0.05 : null;
    // Unlisted, the price takes the vortex over the pool at the same moves.
    expect(graph.route('1/1', '1/2', { hazard }).steps[0]?.command).toBe('go vortex');
    const route = graph.route('1/1', '1/2', { keepOut: vortex, hazard }, { alternatives: true });
    expect(route.keptOut).toBeUndefined();
    expect(route.steps.map((step) => step.to)).toEqual(['1/4', '1/2']);
  });

  it('still asks where the way round crosses a door the character cannot force', () => {
    const graph = makeWorld([
      {
        m: 1,
        r: 1,
        n: 'Mossy Tunnel',
        x: { s: { m: 1, r: 4, i: 'Door [1000 picklocks/strength]' } },
        cmd: [{ say: ['go vortex'], to: '3/1' }]
      },
      { m: 3, r: 1, n: 'Black Wasteland', x: { e: { m: 1, r: 2 } } },
      { m: 1, r: 4, n: 'Warehouse', x: { e: { m: 1, r: 2 } } },
      { m: 1, r: 2, n: 'Goal', x: {} }
    ]);
    const route = graph.route(
      '1/1',
      '1/2',
      { keepOut: vortex, packKnown: true, keys: [] },
      { alternatives: true }
    );
    expect(route.steps[0]?.command).toBe('go vortex');
    expect(route.keptOut?.round.walls?.length).toBe(1);
  });

  it('walks through where the player chose to, and still says so on the step', () => {
    const route = tunnel().route('1/1', '1/2', {
      keepOut: { words: ['vortex'], allowed: ['vortex'] }
    });
    expect(route.steps).toHaveLength(2);
    expect(route.keptOut).toBeUndefined();
    expect(route.steps[0]!.keptOut).toBe('vortex');
  });

  it('refuses out loud where there is no way round, naming the word once', () => {
    const refused = tunnel(false).route('1/1', '1/2', { keepOut: vortex });
    expect(refused.blocked).toBe(true);
    expect(refused.blocks?.filter((block) => block.kind === 'keptOut')).toEqual([
      { kind: 'keptOut', at: '1/1', to: '3/1', name: 'Black Wasteland', word: 'vortex' }
    ]);
    // And the reader is shown the only way, with no way round beside it.
    const read = tunnel(false).route('1/1', '1/2', { keepOut: vortex }, { alternatives: true });
    expect(read.blocked).toBe(false);
    expect(read.keptOut?.round.blocked).toBe(true);
  });

  it('lets a walk that starts or ends inside a place cross it', () => {
    const plane = makeWorld([
      { m: 1, r: 1, n: 'Portal Cave', x: { e: { m: 8, r: 1 } } },
      { m: 8, r: 1, n: 'Negative Power Plane', x: { e: { m: 8, r: 2 } } },
      { m: 8, r: 2, n: 'Negative Power Plane', x: { e: { m: 1, r: 2 } } },
      { m: 1, r: 2, n: 'Far Side', x: {} }
    ]);
    const keepOut = { words: ['Negative Power Plane'] };
    expect(plane.route('1/1', '8/2', { keepOut }).blocked).toBe(false);
    expect(plane.route('8/1', '1/2', { keepOut }).blocked).toBe(false);
    expect(plane.route('1/1', '1/2', { keepOut }).blocked).toBe(true);
  });

  /*
   * The way through's alternatives are offered without the two cards, so none
   * of them may cross what the player keeps out of (on review): the way round
   * a deadly lair on the plan went through the vortex.
   */
  it('keeps the alternatives out of it', () => {
    // Through a room whose spell hurts is two steps; round it by the vortex,
    // twenty-one; round it the long way, thirty.
    const chain = (map: number, from: number, count: number, name: string, end: string) =>
      Array.from({ length: count }, (_, i) => ({
        m: map,
        r: from + i,
        n: name,
        x: {
          e:
            i === count - 1
              ? { m: Number(end.split('/')[0]), r: Number(end.split('/')[1]) }
              : { m: map, r: from + i + 1 }
        }
      }));
    const graph = makeWorld([
      {
        m: 1,
        r: 1,
        n: 'Mossy Tunnel',
        x: { e: { m: 1, r: 2 }, s: { m: 1, r: 100 } },
        cmd: [{ say: ['go vortex'], to: '3/1' }]
      },
      ...chain(3, 1, 20, 'Black Wasteland', '1/3'),
      { m: 1, r: 2, n: 'Scalding Pool', x: { e: { m: 1, r: 3 } } },
      { m: 1, r: 3, n: 'Goal', x: {} },
      ...chain(1, 100, 29, 'Long Way', '1/3')
    ]);
    const hazard = (room: WorldRoom): number | null =>
      room.name === 'Scalding Pool' ? 0.05 : null;
    const plain = graph.route('1/1', '1/3', { hazard }, { alternatives: true });
    expect(plain.steps.map((step) => step.to)).toEqual(['1/2', '1/3']);
    // Without the list, the way round the pool is the vortex.
    expect(plain.otherWay?.steps[0]?.command).toBe('go vortex');
    const kept = graph.route('1/1', '1/3', { keepOut: vortex, hazard }, { alternatives: true });
    // The plan crosses nothing kept out of, and its way round keeps out too.
    expect(kept.steps.map((step) => step.to)).toEqual(['1/2', '1/3']);
    expect(kept.keptOut).toBeUndefined();
    expect(kept.otherWay?.steps).toHaveLength(30);
    for (const other of [kept.otherWay, kept.another, kept.carrying, kept.viaItem]) {
      expect(other?.steps.some((step) => step.command === 'go vortex') ?? false).toBe(false);
    }
  });

  it('says a lair it could not weigh is not weighed', () => {
    const graph = makeWorld([
      { m: 1, r: 1, n: 'A', x: { e: { m: 1, r: 2 } } },
      { m: 1, r: 2, n: 'Den', x: {}, lair: '(Max 1): 7,[1-1-1-1]' }
    ]);
    const step = graph.route('1/1', '1/2', { danger: () => null }).steps[0]!;
    expect(step.lairUnweighed).toBe(true);
    expect(step.danger).toBeUndefined();
  });

  it('keeps the neighbourhood out of it too', () => {
    expect(tunnel().withinSteps('1/1', 3, { keepOut: vortex }).has('3/1')).toBe(false);
    expect(tunnel().withinSteps('1/1', 3, {}).has('3/1')).toBe(true);
  });
});

/*
 * Room-script teleports — `dive pool`, `go vortex` — given to the router. Only
 * the tranche whose conditions it can genuinely evaluate is linked: a
 * destination in the dataset and guards that are nothing but a level gate.
 * Everything else stays a fact the Room card states, because a route through a
 * condition the client cannot read is how a character is walked somewhere it
 * cannot get back from (mme.md §6).
 */
describe('routing through room-script teleports', () => {
  /** Two islands joined only by the script on Pool Edge. */
  const portalWorld = (cmd: Record<string, unknown>): WorldGraph =>
    makeWorld([
      { m: 1, r: 1, n: 'Shore', x: { e: { m: 1, r: 2 } } },
      { m: 1, r: 2, n: 'Pool Edge', x: { w: { m: 1, r: 1 } }, cmd: [cmd] },
      { m: 2, r: 1, n: 'Far Cavern', x: {} }
    ]);

  /*
   * A way a room script walls is named by the gate that shut it, with its
   * figures: the route block reads them as it reads an exit table's.
   */
  it('names the gate that walls a scripted way, with its figures', () => {
    const blocksFor = (gates: unknown[], traveller: Traveller) =>
      portalWorld({ say: ['go vortex'], to: '2/1', gates }).route('1/1', '2/1', traveller).blocks;
    expect(blocksFor([{ kind: 'level', min: 20 }], { level: 10 })).toContainEqual(
      expect.objectContaining({ kind: 'level', minLevel: 20 })
    );
    expect(blocksFor([{ kind: 'copper', copper: 10000 }], { wealth: 50 })).toContainEqual(
      expect.objectContaining({ kind: 'toll', tollCopper: 10000, purseCopper: 50 })
    );
    expect(
      blocksFor([{ kind: 'ability', id: 133, atLeast: 5 }], {
        counters: { sums: { 133: 4 }, complete: true }
      })
    ).toContainEqual(expect.objectContaining({ kind: 'quest', abilityId: 133, atLeast: 5 }));
    expect(blocksFor([{ kind: 'carry', item: 7 }], { keys: [], packKnown: true })).toContainEqual(
      expect.objectContaining({ kind: 'carry', itemId: 7 })
    );
  });

  it('routes across a teleport no exit records, sending the phrase', () => {
    const graph = portalWorld({ say: ['dive pool', 'enter pool'], to: '2/1' });
    const route = graph.route('1/1', '2/1');
    expect(route.blocked).toBe(false);
    const last = route.steps.at(-1)!;
    expect(last.command).toBe('dive pool');
    expect(last.direction).toBe('portal');
    expect(last.to).toBe('2/1');
  });

  it('prefers a plain corridor over a portal that saves nothing', () => {
    const graph = makeWorld([
      { m: 1, r: 1, n: 'A', x: { e: { m: 1, r: 2 } }, cmd: [{ say: ['go rift'], to: '1/3' }] },
      { m: 1, r: 2, n: 'B', x: { e: { m: 1, r: 3 }, w: { m: 1, r: 1 } } },
      { m: 1, r: 3, n: 'C', x: {} }
    ]);
    const route = graph.route('1/1', '1/3');
    expect(route.blocked).toBe(false);
    expect(route.steps.map((step) => step.command)).toEqual(['e', 'e']);
  });

  it('reads a level gate exactly as an exit level gate, and explains a refusal', () => {
    const gated = { say: ['go vortex'], to: '2/1', gates: [{ kind: 'level', min: 20 }] };
    expect(portalWorld(gated).route('1/1', '2/1', { level: 25 }).blocked).toBe(false);
    const refused = portalWorld(gated).route('1/1', '2/1', { level: 10 });
    expect(refused.blocked).toBe(true);
    expect(refused.blocks?.some((block) => block.kind === 'level')).toBe(true);
  });

  /*
   * todo 102. The realm's own rooms, because this is the route that went
   * wrong: `2/9458 sw` wants `GuildmasterQuest` and the plan walked into it.
   * A refusal a person can act on is the whole of the fix — the counter's own
   * name, the window and the number the character holds.
   */
  it('refuses an exit the counters fail, and names the counter it wants', () => {
    const pass = makeWorld([
      {
        m: 2,
        r: 9458,
        n: "Dragon's Teeth Pass",
        x: { sw: { m: 2, r: 9459, i: 'Ability: 204 w/value 1 to 999' } }
      },
      { m: 2, r: 9459, n: "Dragon's Teeth Pass", x: { ne: { m: 2, r: 9458 } } }
    ]);

    const refused = pass.route('2/9458', '2/9459', {
      counters: { sums: {}, complete: true }
    });
    expect(refused.blocked).toBe(true);
    const block = refused.blocks?.find((one) => one.kind === 'quest');
    expect(block).toEqual({
      kind: 'quest',
      at: '2/9458',
      to: '2/9459',
      name: "Dragon's Teeth Pass",
      abilityId: 204,
      counterName: 'GuildmasterQuest',
      held: 0,
      atLeast: 1,
      atMost: 999
    });
    expect(describeBlock(block!)).toContain('GuildmasterQuest 1–999');
    expect(describeBlock(block!)).toContain('yours is 0');

    // And the same exit is a plain corridor for a character who has it.
    const open = pass.route('2/9458', '2/9459', {
      counters: { sums: { 204: 1 }, complete: true }
    });
    expect(open.blocked).toBe(false);
    expect(open.steps.map((step) => step.direction)).toEqual(['sw']);

    // Before any listing, nobody has said: discouraged, never pruned.
    expect(pass.route('2/9458', '2/9459').blocked).toBe(false);
  });

  /*
   * Format 38. Dropping the edge stranded 19,108 of Paradigm's 57,511 rooms
   * and 3,277 of stock's 26,694 — whole regions whose only way in is a script
   * — so a condition nothing can evaluate is a *price* here, as it is
   * everywhere else in this router, and the realm's own words ride along for
   * the person reading the chip.
   */
  it('prices a script whose conditions it cannot read, and never prunes it', () => {
    const graph = portalWorld({ say: ['go vortex'], to: '2/1', gates: [{ kind: 'empty-room' }] });
    const route = graph.route('1/1', '2/1');
    expect(route.blocked).toBe(false);
    const portal = route.steps.at(-1)!;
    expect(portal.command).toBe('go vortex');
    expect(portal.requirement?.gates).toEqual([{ kind: 'empty-room' }]);
    // Discouraged, not free: an ordinary two-step walk would cost 2.
    expect(route.cost).toBeGreaterThan(60);
  });

  /*
   * And the two halves are priced together, because one script states both:
   * a level gate that lets this character through does not make `nomonsters`
   * free, and a level gate that refuses is a refusal whatever else it says.
   */
  it('adds the unreadable price to the gate it can read, and still refuses on it', () => {
    const both = {
      say: ['go vortex'],
      to: '2/1',
      gates: [{ kind: 'level', min: 20 }, { kind: 'empty-room' }]
    };
    const passed = portalWorld(both).route('1/1', '2/1', { level: 25 });
    expect(passed.blocked).toBe(false);
    expect(passed.cost).toBeGreaterThan(60);
    expect(portalWorld(both).route('1/1', '2/1', { level: 10 }).blocked).toBe(true);
  });

  /*
   * And a gate the *counters* answer is read rather than priced. The realm
   * writes the landing per branch — `9/1291` goes to `9/1424` on `checkability
   * 133 5` and names no room on the two branches below it — so a character the
   * gate refuses is put somewhere the plan never named. Live 2026-09-15: rank
   * 4, the Caves of Chaos, two maps away.
   */
  it('refuses a scripted way through whose quest counter this character fails', () => {
    const quest = {
      say: ['go portal'],
      to: '2/1',
      gates: [{ kind: 'ability', id: 133, atLeast: 5 }]
    };
    const walked = portalWorld(quest).route('1/1', '2/1', {
      counters: { sums: { 133: 5 }, complete: true }
    });
    expect(walked.blocked).toBe(false);
    // The gate is still on the step for the chip to state.
    expect(walked.steps.at(-1)!.requirement?.gates).toEqual([
      { kind: 'ability', id: 133, atLeast: 5 }
    ]);

    const refused = portalWorld(quest).route('1/1', '2/1', {
      counters: { sums: { 133: 4 }, complete: true }
    });
    expect(refused.blocked).toBe(true);
    // And nobody having read a listing is neither: priced as it always was.
    expect(portalWorld(quest).route('1/1', '2/1').blocked).toBe(false);
  });

  it('ignores a teleport pointing outside the dataset', () => {
    const graph = portalWorld({ say: ['go rift'], to: '9/999' });
    expect(graph.route('1/1', '9/999').blocked).toBe(true);
  });

  it('avoids a portal the server refused this session', () => {
    const graph = portalWorld({ say: ['dive pool'], to: '2/1' });
    const route = graph.route('1/1', '2/1', { refused: new Set(['1/2|portal']) });
    // The wall is a price, not a prune: with no other way at all the portal
    // is still the route, priced so anything else would have won.
    expect(route.blocked).toBe(false);
    expect(route.cost).toBeGreaterThan(100_000);
  });
});

/*
 * The entity builders — the join between what the wire saw and what the realm
 * knows, made in main so the renderer never has to ask.
 *
 * The cases that matter are the *absences*: a realm that has never heard of
 * something must still produce a whole entity, because a derivative realm is
 * ordinary and a client that degraded to nothing there would be worse than one
 * that never looked anything up.
 */
/*
 * A way in that puts a timed spell on the character (todo 104): `dive pool`
 * casts *holding breath*, which ends in *drowning*, and the way up at either
 * end casts the spell that kills both. The passage is priced by the rooms
 * under the spell to its furthest way out against the ticks it lasts, the
 * rooms are known, and a passage with no way out inside the ticks is a wall.
 * The spell rows are the shape of gmud.zip's 512–514: `drowning` states
 * `DamageNoMR 0` and takes its power's 5–20.
 */
describe('a way in that puts a timed spell on you', () => {
  // `back` is the way up out of the first room, as the oasis pool has.
  const dive = (ticks: number, power?: [number, number], back = true): WorldGraph =>
    makeWorld(
      [
        { m: 1, r: 1, n: 'Pool', x: {}, cmd: [{ say: ['dive pool'], to: '1/2', casts: 512 }] },
        {
          m: 1,
          r: 2,
          n: 'Passage',
          x: {
            e: { m: 1, r: 3 },
            ...(back ? { u: { m: 1, r: 1, i: 'Cast: pre-681, post-0' } } : {})
          }
        },
        { m: 1, r: 3, n: 'Passage', x: { e: { m: 1, r: 4 }, w: { m: 1, r: 2 } } },
        {
          m: 1,
          r: 4,
          n: 'Passage',
          x: { u: { m: 1, r: 5, i: 'Cast: pre-681, post-0' }, w: { m: 1, r: 3 } }
        },
        { m: 1, r: 5, n: 'Shore', x: {} }
      ],
      {
        spells: [
          { id: 512, n: 'holding breath', dur: ticks, ab: [[151, 513]] },
          {
            id: 513,
            n: 'drowning',
            dur: 5,
            ab: [
              [1, 0],
              [151, 514]
            ],
            ...(power === undefined ? {} : { pw: power })
          },
          { id: 514, n: 'drowned to death', ab: [[1, 0]] },
          {
            id: 681,
            n: 'stop drowning',
            ab: [
              [153, 512],
              [153, 513]
            ]
          }
        ]
      },
      43
    );

  it('resolves the passage on the way in, and knows which rooms are under it', () => {
    const graph = dive(25, [5, 20]);
    const portal = graph.portalsFrom(roomId(1, 1))[0];
    expect(portal?.requirement.corridor).toEqual({
      spell: 512,
      name: 'holding breath',
      rooms: 3,
      ends: true,
      ticks: 25,
      then: 'drowning'
    });
    expect(graph.spellOver(roomId(1, 2))?.spell).toBe(512);
    expect(graph.spellOver(roomId(1, 4))?.spell).toBe(512);
    expect(graph.spellOver(roomId(1, 1))).toBeNull();
    expect(graph.spellOver(roomId(1, 5))).toBeNull();
  });

  it('prices the rooms under the spell and names the passage on the route', () => {
    const graph = dive(25, [5, 20]);
    const portal = graph.portalsFrom(roomId(1, 1))[0];
    const route = graph.route(roomId(1, 1), roomId(1, 5), {});
    expect(route.blocked).toBe(false);
    expect(route.steps.map((step) => step.command)).toEqual(['dive pool', 'e', 'e', 'u']);
    // The way in costs the three rooms under the spell on top of the step;
    // the way out is a cast exit priced by its own rule.
    expect(edgePenalty(portal!.requirement, {})).toBe(3);
    expect(route.cost).toBeGreaterThanOrEqual(7);
    expect(route.hazards).toContainEqual(
      expect.objectContaining({
        spell: 'holding breath',
        rooms: 3,
        share: null,
        corridor: { ends: true, ticks: 25, then: 'drowning' }
      })
    );
  });

  it('walls a passage whose way out is further than the spell lasts', () => {
    const graph = dive(2, [5, 20], false);
    const portal = graph.portalsFrom(roomId(1, 1))[0];
    expect(portal?.requirement.corridor?.ends).toBe(false);
    expect(graph.route(roomId(1, 1), roomId(1, 5), {}).blocked).toBe(true);
  });

  it('is no passage where the damage column is 0 and the spell has no power', () => {
    const graph = dive(25);
    expect(graph.portalsFrom(roomId(1, 1))[0]?.requirement.corridor).toBeUndefined();
    expect(graph.spellOver(roomId(1, 2))).toBeNull();
    // And the route names none: it reads the passage record, not the chain.
    const route = graph.route(roomId(1, 1), roomId(1, 5), {});
    expect(route.blocked).toBe(false);
    expect(route.hazards ?? []).toEqual([]);
  });

  // gmud.zip's `fall` (335) and `fire portal` (834): damage and no duration.
  it('is no passage where the spell lands once', () => {
    const graph = makeWorld(
      [
        { m: 1, r: 1, n: 'Ledge', x: {}, cmd: [{ say: ['go hole'], to: '1/2', casts: 335 }] },
        { m: 1, r: 2, n: 'Pit', x: { e: { m: 1, r: 3 } } },
        { m: 1, r: 3, n: 'Cave', x: {} }
      ],
      { spells: [{ id: 335, n: 'fall', ab: [[1, 0]], pw: [5, 15] }] },
      43
    );
    expect(graph.portalsFrom(roomId(1, 1))[0]?.requirement.corridor).toBeUndefined();
    expect(graph.spellOver(roomId(1, 2))).toBeNull();
  });
});

/*
 * A room command whose own spell lands once (gmud.zip's `fall`, 335: `Damage
 * 0` at 5–15, no duration). `go hole` is one move and a portal's price
 * against five round by the dry way. The fall is priced on the share of
 * health it takes, and a character it can kill at its most, or whose health
 * nobody has read, finds it a wall.
 */
describe('a room command whose spell lands once', () => {
  const ledge = (dry = true): WorldGraph =>
    makeWorld(
      [
        {
          m: 1,
          r: 1,
          n: 'Ledge',
          x: dry ? { e: { m: 1, r: 3 } } : {},
          cmd: [{ say: ['go hole'], to: '1/2', casts: 335 }]
        },
        { m: 1, r: 2, n: 'Pit', x: {} },
        { m: 1, r: 3, n: 'Path', x: { e: { m: 1, r: 4 } } },
        { m: 1, r: 4, n: 'Path', x: { e: { m: 1, r: 5 } } },
        { m: 1, r: 5, n: 'Path', x: { e: { m: 1, r: 6 } } },
        { m: 1, r: 6, n: 'Slope', x: { d: { m: 1, r: 2 } } }
      ],
      { spells: [{ id: 335, n: 'fall', ab: [[1, 0]], pw: [5, 15] }] },
      43
    );
  const health = (hp: number): Traveller => ({ shareOfHealth: (points) => points / hp });
  const commands = (graph: WorldGraph, traveller: Traveller): string[] =>
    graph.route(roomId(1, 1), roomId(1, 2), traveller).steps.map((step) => step.command);

  it('reads the hit off the spell, its mean and its most', () => {
    expect(ledge().portalsFrom(roomId(1, 1))[0]?.requirement.hit).toEqual({
      name: 'fall',
      mean: 10,
      most: 15
    });
  });

  it('takes the dry way at a like cost, and the fall where it costs little', () => {
    expect(commands(ledge(), health(100))).toEqual(['e', 'e', 'e', 'e', 'd']);
    expect(commands(ledge(), health(5000))).toEqual(['go hole']);
  });

  it('walls the fall for a character its most can kill, or whose health is unread', () => {
    const portal = ledge().portalsFrom(roomId(1, 1))[0]!;
    const wall = tuning().world.wallCost;
    expect(edgePenalty(portal.requirement, health(15))).toBe(wall);
    expect(edgePenalty(portal.requirement, {})).toBe(wall);
    expect(edgePenalty(portal.requirement, { shareOfHealth: () => null })).toBe(wall);
    expect(edgePenalty(portal.requirement, health(16))).toBeLessThan(wall);
    // With no dry way it is still the way, said as one the character dies on.
    const route = ledge(false).route(roomId(1, 1), roomId(1, 2), health(15));
    expect(route.blocked).toBe(false);
    expect(route.steps[0]).toMatchObject({ command: 'go hole', deadly: true });
    expect(ledge(false).route(roomId(1, 1), roomId(1, 2), health(100)).steps[0]?.deadly).toBe(
      undefined
    );
  });

  it('names the fall and its most as a wall when the route crosses it for a bar unread', () => {
    const unread = ledge(false).route(roomId(1, 1), roomId(1, 2), {});
    expect(unread.blocked).toBe(false);
    expect(unread.walls).toEqual([
      {
        kind: 'hit',
        at: '1/1',
        to: '1/2',
        name: 'Pit',
        command: 'go hole',
        spellName: 'fall',
        most: 15
      }
    ]);
    expect(describeBlock(unread.walls![0]!)).toBe(
      'Pit is reached by "go hole", which casts fall for up to 15 damage, and your health is not known yet'
    );
    // And a walk refused for it says so, naming the fall.
    const walk = leg(planRealmOf(ledge(false)), WINS, '1/1', '1/2', {});
    expect(walk.blocked).toBe(true);
    expect(walk.reason).toContain('fall for up to 15 damage');
  });

  it('names no wall for a bar that has been read, deadly or not', () => {
    // Positive control: the same way names the wall while the bar is unread.
    expect(ledge(false).route(roomId(1, 1), roomId(1, 2), {}).walls).toHaveLength(1);
    expect(ledge(false).route(roomId(1, 1), roomId(1, 2), health(15)).walls).toBeUndefined();
    expect(ledge(false).route(roomId(1, 1), roomId(1, 2), health(100)).walls).toBeUndefined();
  });
});

describe('a lever that needs an item', () => {
  const passage = (): Array<Record<string, unknown>> => [
    {
      m: 1,
      r: 1,
      n: 'Dragon’s Teeth Hills',
      x: {
        n: {
          m: 1,
          r: 2,
          i: 'Hidden/Needs 1 Actions, any order',
          a: [{ say: ['hold up talisman', 'hold up amber talisman'], item: 815 }]
        }
      }
    },
    { m: 1, r: 2, n: 'Secret Passage', x: { s: { m: 1, r: 1 } } }
  ];

  it('is a wall for a listed pack without the item, and says which item', () => {
    const graph = makeWorld(passage());
    const route = graph.route(roomId(1, 1), roomId(1, 2), { packKnown: true, keys: [] });
    expect(route.blocked).toBe(true);
    expect(route.blocks).toEqual([
      { kind: 'carry', at: '1/1', to: '1/2', name: 'Secret Passage', itemId: 815 }
    ]);
    expect(route.reason).toContain('815');
    expect(route.reason).toContain('Secret Passage');
  });

  it('costs a lever with the item carried, and an unevaluated gate while the pack is unlisted', () => {
    const graph = makeWorld(passage());
    const carrying = graph.route(roomId(1, 1), roomId(1, 2), { packKnown: true, keys: [815] });
    expect(carrying.blocked).toBe(false);
    expect(carrying.cost).toBe(1 + 25 + 5);
    expect(carrying.steps[0]?.requirement?.actions?.[0]?.item).toBe(815);

    const unlisted = graph.route(roomId(1, 1), roomId(1, 2), { keys: [] });
    expect(unlisted.blocked).toBe(false);
    expect(unlisted.cost).toBe(1 + 60);
  });

  it('drops a lever list naming an item that is not one, keeping the exit expensive', () => {
    const graph = makeWorld([
      {
        m: 1,
        r: 1,
        n: 'Here',
        x: {
          n: {
            m: 1,
            r: 2,
            i: 'Hidden/Needs 1 Actions, any order',
            a: [{ say: ['pull lever'], item: -5 }]
          }
        }
      },
      { m: 1, r: 2, n: 'There', x: {} }
    ]);
    const route = graph.route(roomId(1, 1), roomId(1, 2), { packKnown: true, keys: [] });
    // No levers read, so the exit is priced as one whose levers are elsewhere.
    expect(route.blocked).toBe(false);
    expect(route.cost).toBe(1 + 200);
    expect(route.steps[0]?.requirement?.actions).toBeUndefined();
  });
});

describe('a walkable route that crosses a wall names what the shorter way needs', () => {
  const world = (): Array<Record<string, unknown>> => [
    { m: 1, r: 1, n: 'Gate', x: { n: { m: 1, r: 2, i: 'Key: 1124' }, e: { m: 1, r: 3 } } },
    {
      m: 1,
      r: 3,
      n: 'Yard',
      x: { w: { m: 1, r: 1 }, n: { m: 1, r: 4, i: 'Door [999 picklocks/strength]' } }
    },
    { m: 1, r: 4, n: 'Hall', x: { s: { m: 1, r: 3 }, w: { m: 1, r: 2 } } },
    { m: 1, r: 2, n: 'Vault', x: { s: { m: 1, r: 1 }, e: { m: 1, r: 4 } } }
  ];

  it('carries the key the direct way wanted, beside the walk through the wall', () => {
    const route = makeWorld(world()).route(roomId(1, 1), roomId(1, 2), {
      packKnown: true,
      keys: [],
      strength: 10,
      pickSkill: 0
    });
    expect(route.blocked).toBe(false);
    expect(route.steps.map((step) => step.name)).toEqual(['Yard', 'Hall', 'Vault']);
    expect(route.cost).toBeGreaterThanOrEqual(100_000);
    expect(route.blocks).toEqual([
      { kind: 'key', at: '1/1', to: '1/2', name: 'Vault', keyId: 1124 }
    ]);
  });

  it('says nothing about a way that crosses no wall', () => {
    const route = makeWorld(world()).route(roomId(1, 1), roomId(1, 2), {
      packKnown: true,
      keys: [1124]
    });
    expect(route.steps.map((step) => step.name)).toEqual(['Vault']);
    expect(route.blocks).toBeUndefined();
  });
});

/*
 * An item that lands somewhere is a way in: the Catacombs have no corridor in,
 * and the potion of levitation is how the router reaches them.
 */
describe('an item that teleports is an edge the router may walk', () => {
  /*
   * A sealed room with one way in — an item — and a corridor of ten rooms
   * beside it that goes somewhere else. The shape of both shipped realms'
   * potion of levitation, at a size a failure can be read off.
   */
  const sealed = (uses: number): WorldGraph =>
    makeWorld(
      [
        { m: 1, r: 1, n: 'Doorstep', x: { e: { m: 1, r: 2 } } },
        ...Array.from({ length: 9 }, (_, i) => ({
          m: 1,
          r: i + 2,
          n: `Corridor ${i + 1}`,
          x: i + 2 < 10 ? { e: { m: 1, r: i + 3 } } : {}
        })),
        { m: 2, r: 1, n: 'Sealed Cave', x: {} }
      ],
      { items: [{ id: 7, n: 'potion of levitation', type: 0, lands: '2/1', uses }] },
      40
    );

  it('walks the only way in, and says on the step what it spends', () => {
    const route = sealed(1).route(roomId(1, 1), roomId(2, 1), {
      keys: [7],
      packKnown: true
    });
    expect(route.blocked).toBe(false);
    expect(route.steps).toHaveLength(1);
    const step = route.steps[0]!;
    expect(step.command).toBe('use potion of levitation');
    // A teleport, so no compass reasoning applies — the portal's own word.
    expect(step.direction).toBe('portal');
    expect(step.invoke).toEqual({
      id: 7,
      name: 'potion of levitation',
      command: 'use potion of levitation',
      uses: 1,
      // Where it is used: the room the character is standing in. A teleport's
      // row has no row above it to take its origin from, so the plan has to
      // say so or it reads as beginning somewhere the reader is not.
      at: { room: roomId(1, 1), name: 'Doorstep' }
    });
  });

  it('refuses it for a listed pack that does not hold it, and names it', () => {
    // The server refuses outright, and the whole point of `packKnown` is that
    // a listed pack is an answer rather than a silence. **And the refusal says
    // which item**: *the realm data joins no path* about a room the realm does
    // have a way into is the sentence this whole change began as a report of,
    // so the explanation search looks through the pack as well.
    const route = sealed(1).route(roomId(1, 1), roomId(2, 1), { keys: [], packKnown: true });
    expect(route.blocked).toBe(true);
    expect(route.blocks).toEqual([
      expect.objectContaining({ kind: 'carry', itemId: 7, itemName: 'potion of levitation' })
    ]);
    expect(route.reason).toContain('potion of levitation');
  });

  it('offers it to a pack nobody has listed rather than pruning it', () => {
    const route = sealed(1).route(roomId(1, 1), roomId(2, 1), {});
    expect(route.blocked).toBe(false);
    expect(route.steps[0]?.invoke?.id).toBe(7);
  });

  it("reads the realm's `-1` as *for ever* rather than as a count", () => {
    const route = sealed(-1).route(roomId(1, 1), roomId(2, 1), { keys: [7], packKnown: true });
    expect(route.steps[0]?.invoke?.uses).toBeNull();
  });

  /*
   * The other kind of landing, which is why this is two behaviours and not
   * one: a token that lands somewhere the character could have walked to.
   */
  const shortcut = (): WorldGraph =>
    makeWorld(
      [
        ...Array.from({ length: 60 }, (_, i) => ({
          m: 1,
          r: i + 1,
          n: `Road ${i + 1}`,
          x: i + 1 < 60 ? { e: { m: 1, r: i + 2 } } : {}
        }))
      ],
      { items: [{ id: 8, n: 'token of Kingsport', type: 0, lands: '1/60', uses: 5 }] },
      40
    );

  it('does not spend a charge on a way the character can simply walk', () => {
    const route = shortcut().route(roomId(1, 1), roomId(1, 60), {
      keys: [8],
      packKnown: true
    });
    expect(route.steps).toHaveLength(59);
    expect(route.steps.some((step) => step.invoke !== undefined)).toBe(false);
  });

  it('offers it instead, with what it spends, when the reader asked for alternatives', () => {
    const route = shortcut().route(
      roomId(1, 1),
      roomId(1, 60),
      { keys: [8], packKnown: true },
      { alternatives: true }
    );
    expect(route.viaItem?.steps).toHaveLength(1);
    expect(route.viaItem?.steps[0]?.invoke?.name).toBe('token of Kingsport');
    expect(route.viaItem?.steps[0]?.invoke?.uses).toBe(5);
  });

  it('offers no way using a token the wire said has no uses left', () => {
    // The offer with uses unread is the test above; `Uses remaining: 0` takes it away.
    const route = shortcut().route(
      roomId(1, 1),
      roomId(1, 60),
      { keys: [8], packKnown: true, usedUp: [8] },
      { alternatives: true }
    );
    expect(route.blocked).toBe(false);
    expect(route.steps).toHaveLength(59);
    expect(route.viaItem).toBeUndefined();
  });

  it('refuses the only way in by naming the item with no uses left', () => {
    // Walked with a use left (`walks the only way in`, above); the same pack, the item spent.
    const route = sealed(5).route(roomId(1, 1), roomId(2, 1), {
      keys: [7],
      packKnown: true,
      usedUp: [7]
    });
    expect(route.blocked).toBe(true);
    expect(route.blocks).toEqual([
      expect.objectContaining({ kind: 'usedUp', name: 'potion of levitation' })
    ]);
    expect(route.reason).toBe('potion of levitation has no uses left');
  });

  it('offers nothing to a walk that is not worth a charge', () => {
    // Four rooms apart, which is both under `alternativeMinSteps` and cheaper
    // than the charge: the same rule `carrying` applies, and for the same
    // reason.
    const route = shortcut().route(
      roomId(1, 56),
      roomId(1, 60),
      { keys: [8], packKnown: true },
      { alternatives: true }
    );
    expect(route.viaItem).toBeUndefined();
  });

  it('offers nothing where the plan is itself the item', () => {
    // `route` already is the way in; an alternative to it would be the same
    // route listed twice.
    const route = sealed(1).route(
      roomId(1, 1),
      roomId(2, 1),
      { keys: [7], packKnown: true },
      { alternatives: true }
    );
    expect(route.viaItem).toBeUndefined();
  });

  /*
   * And who may use it, which the pack cannot answer (2026-09-21): the token
   * of Silvermere sat in a level-21 pack, the walk out of the Sandbar wanted
   * a rope and grapple the pack lacked, so the last resort planned `use token
   * of Silvermere` and the server said *You are not experienced enough to
   * make that trip!*. The item row states level 25.
   */
  const grownInto = (gate: Record<string, unknown>): WorldGraph =>
    makeWorld(
      [
        ...Array.from({ length: 60 }, (_, i) => ({
          m: 1,
          r: i + 1,
          n: `Road ${i + 1}`,
          x: i + 1 < 60 ? { e: { m: 1, r: i + 2 } } : {}
        })),
        { m: 2, r: 1, n: 'Sealed Cave', x: {} }
      ],
      {
        items: [
          { id: 8, n: 'token of Kingsport', type: 0, lands: '1/60', uses: 5, ...gate },
          { id: 7, n: 'potion of levitation', type: 0, lands: '2/1', uses: 1, ...gate }
        ]
      },
      40
    );

  it('does not offer a token the character has not grown into', () => {
    const graph = grownInto({ lvl: 25 });
    const young = graph.route(
      roomId(1, 1),
      roomId(1, 60),
      { keys: [8], packKnown: true, level: 21 },
      { alternatives: true }
    );
    expect(young.viaItem).toBeUndefined();
    const grown = graph.route(
      roomId(1, 1),
      roomId(1, 60),
      { keys: [8], packKnown: true, level: 25 },
      { alternatives: true }
    );
    expect(grown.viaItem?.steps[0]?.invoke?.name).toBe('token of Kingsport');
  });

  it('refuses the only way in on the level, and names the item rather than the room', () => {
    const route = grownInto({ lvl: 25 }).route(roomId(1, 1), roomId(2, 1), {
      keys: [7],
      packKnown: true,
      level: 21
    });
    expect(route.blocked).toBe(true);
    expect(route.blocks).toEqual([
      expect.objectContaining({
        kind: 'level',
        name: 'potion of levitation',
        minLevel: 25,
        level: 21
      })
    ]);
    expect(route.reason).toBe('potion of levitation needs level 25, at level 21');
  });

  it('never refuses on a level nobody has read', () => {
    // `equipBlock`'s rule, and the card's: unknown greys nothing out.
    const route = grownInto({ lvl: 25 }).route(roomId(1, 1), roomId(2, 1), {
      keys: [7],
      packKnown: true
    });
    expect(route.blocked).toBe(false);
    expect(route.steps[0]?.invoke?.id).toBe(7);
  });

  it("refuses an item the character's class may not use, by the allow-list", () => {
    const graph = grownInto({ cls: [3, 4] });
    const wrong = graph.route(roomId(1, 1), roomId(2, 1), {
      keys: [7],
      packKnown: true,
      classId: 5
    });
    expect(wrong.blocked).toBe(true);
    expect(wrong.blocks).toEqual([
      expect.objectContaining({ kind: 'born', condition: 'class', name: 'Sealed Cave' })
    ]);
    const right = graph.route(roomId(1, 1), roomId(2, 1), {
      keys: [7],
      packKnown: true,
      classId: 4
    });
    expect(right.blocked).toBe(false);
  });

  it("names the walk's wall and the token's level together, on the shipped realm", () => {
    /*
     * The report this was written for: *going from 16 273 to 1 297 is trying
     * to use token of silvermere but it is level 25 restricted*. The Sandbar's
     * only way out on foot is `16/111 u`, which wants a rope and grapple; the
     * one search with the gates open explained the cheaper opened way, the
     * token, and said nothing about the rope — the half a person can fetch.
     */
    const graph = WorldGraph.load('resources/world/paradigm.jsonl.gz');
    const token = graph.itemIdNamed('token of Silvermere')!;
    const route = graph.route(
      roomId(16, 273),
      roomId(1, 297),
      { keys: [token], packKnown: true, level: 21 },
      { alternatives: true }
    );
    expect(route.blocked).toBe(true);
    // Since format 73 the cheaper walk is down the Sandbar's dig, which wants
    // the king crab claw, and out by `ask Seher'Sahham home`.
    expect(route.blocks).toEqual([
      expect.objectContaining({ kind: 'carry', itemName: 'king crab claw' }),
      expect.objectContaining({
        kind: 'level',
        name: 'token of Silvermere',
        minLevel: 25,
        level: 21
      })
    ]);
    // With the rope, the walk is the plan and the token is not offered.
    const rope = graph.itemIdNamed('rope and grapple')!;
    const walked = graph.route(
      roomId(16, 273),
      roomId(1, 297),
      { keys: [token, rope], packKnown: true, level: 21 },
      { alternatives: true }
    );
    expect(walked.blocked).toBe(false);
    expect(walked.steps.some((step) => step.invoke !== undefined)).toBe(false);
    expect(walked.viaItem).toBeUndefined();
    // And at 25 it is: the walk, and beside it the token for twenty steps.
    const grown = graph.route(
      roomId(16, 273),
      roomId(1, 297),
      { keys: [token, rope], packKnown: true, level: 25 },
      { alternatives: true }
    );
    expect(grown.steps.some((step) => step.invoke !== undefined)).toBe(false);
    expect(grown.viaItem?.steps[0]?.invoke?.name).toBe('token of Silvermere');
    expect(grown.viaItem!.steps.length).toBeLessThan(grown.steps.length - 100);
  });

  /*
   * And the shipped realm, end to end: the report this was written for —
   * *there is no route from 6, 644 to 9, 1431 but I have the titanium fork and
   * the levitation potion*. No exit or portal in either database enters the
   * 173 rooms behind the potion, so before this the answer was *the realm data
   * joins no path* about a cave the same client had just named three items for.
   */
  it('walks to the room the potion works in, and uses it there', () => {
    /*
     * The report this was written for, twice over. First *there is no route
     * from 6,644 to 9,1431 but I have the fork and the potion*, and then —
     * once the landing was an edge — *it is planning it from a spot I am not
     * in, where is the route TO that first step*. Both come out of the same
     * mistake: `TBInfo 1421` opens `roomitem 993`, a guard that fails the
     * whole block unless the room holds the `waterfall`, so reading only its
     * `teleport` step recorded a conditional effect as an unconditional one.
     * Used in the Alchemist's Hut the server answered with nothing at all.
     */
    const graph = WorldGraph.load('resources/world/paradigm.jsonl.gz');
    const carried = ['potion of levitation', 'titanium fork', 'magical quartz rod'].map((name) =>
      graph.itemIdNamed(name)!
    );
    const route = graph.route(roomId(6, 645), roomId(9, 1431), {
      keys: carried,
      packKnown: true,
      level: 30
    });
    expect(route.blocked).toBe(false);
    const used = route.steps.filter((step) => step.invoke !== undefined);
    expect(used).toHaveLength(1);
    // Used in 3/1, the pool under the waterfall — never in the room the walk
    // started in, and the one room MegaMUD's own 4,501 path files use it in.
    expect(used[0]?.invoke?.name).toBe('potion of levitation');
    expect(used[0]?.from).toBe(roomId(3, 1));
    expect(used[0]?.to).toBe(roomId(9, 1009));
    // And it is walked to rather than assumed.
    expect(route.steps.indexOf(used[0]!)).toBeGreaterThan(0);
    expect(route.steps.at(-1)?.to).toBe(roomId(9, 1431));
  });

  it('reads the realm as saying where it may be used, and where it may not', () => {
    const graph = WorldGraph.load('resources/world/paradigm.jsonl.gz');
    // `roomitem 993` -> the waterfall -> Room 3/1.
    expect(graph.item(graph.itemIdNamed('potion of levitation')!)?.usableIn).toEqual(['3/1']);
    // A recall token's guards are `nomonsters` and `failroomitem`: conditions
    // on the moment, not on the place, so it stays usable anywhere.
    expect(graph.item(graph.itemIdNamed('token of Kingsport')!)?.usableIn).toBeUndefined();
  });

  it("reads a token's fare off its price step, and none where the chain charges nothing", () => {
    const graph = WorldGraph.load('resources/world/paradigm.jsonl.gz');
    // `price 200000 4146` and `price 300000 4147`, ahead of each teleport.
    expect(graph.item(graph.itemIdNamed('token of Silvermere')!)?.fare).toBe(200_000);
    expect(graph.item(graph.itemIdNamed('token of Khazarad')!)?.fare).toBe(300_000);
    expect(graph.item(graph.itemIdNamed('potion of levitation')!)?.fare).toBeUndefined();
  });
});

/*
 * The third alternative, asked for by name and over again: *other ways of
 * getting there if it differs by more than a few rooms* (2026-09-21).
 */
describe('a way that is materially different from the plan', () => {
  /**
   * Two roads from the gate to the square: the high road, twenty rooms east,
   * and the low road, one south, `detour` rooms east and one north. Or, with
   * `bypass`, the low road replaced by a two-room corner cut round the fifth
   * room of the high road.
   */
  const roads = (detour: number, bypass = false): WorldGraph => {
    const rooms: Array<Record<string, unknown>> = [];
    for (let i = 1; i <= 21; i++) {
      const x: Record<string, unknown> = {};
      if (i < 21) x['e'] = { m: 1, r: i + 1 };
      if (i === 1 && !bypass) x['s'] = { m: 1, r: 31 };
      if (i === 5 && bypass) x['s'] = { m: 1, r: 31 };
      rooms.push({ m: 1, r: i, n: i === 1 ? 'Gate' : i === 21 ? 'Square' : `High Road ${i}`, x });
    }
    if (bypass) {
      rooms.push({ m: 1, r: 31, n: 'Alley 1', x: { e: { m: 1, r: 32 } } });
      rooms.push({ m: 1, r: 32, n: 'Alley 2', x: { n: { m: 1, r: 7 } } });
    } else {
      for (let i = 0; i < detour; i++) {
        rooms.push({
          m: 1,
          r: 31 + i,
          n: `Low Road ${i + 1}`,
          x: i + 1 < detour ? { e: { m: 1, r: 32 + i } } : { n: { m: 1, r: 21 } }
        });
      }
    }
    return makeWorld(rooms);
  };

  it('offers the low road beside the high road, priced honestly', () => {
    const route = roads(20).route(roomId(1, 1), roomId(1, 21), {}, { alternatives: true });
    expect(route.steps).toHaveLength(20);
    expect(route.another?.steps).toHaveLength(21);
    // The search paid the penalty to find it; the reader is told what walking
    // it costs.
    expect(route.another?.cost).toBe(21);
    const onPlan = new Set(route.steps.map((step) => step.to));
    expect(route.another!.steps.filter((step) => !onPlan.has(step.to))).toHaveLength(20);
    // An alternative is read, never used to plan a third.
    expect(route.another?.another).toBeUndefined();
    // The read the panel opens on is the same way with none of the others beside it.
    const first = roads(20).route(
      roomId(1, 1),
      roomId(1, 21),
      {},
      { alternatives: true, first: true }
    );
    expect(first.steps).toEqual(route.steps);
    expect(first.direct).toEqual(route.direct);
    expect(first.another).toBeUndefined();
  });

  it('does not offer a corner cut', () => {
    const route = roads(20, true).route(roomId(1, 1), roomId(1, 21), {}, { alternatives: true });
    expect(route.steps).toHaveLength(20);
    expect(route.another).toBeUndefined();
  });

  it('does not offer a tour', () => {
    // Thirty-six steps against twenty: past `anotherWayLonger`.
    const route = roads(35).route(roomId(1, 1), roomId(1, 21), {}, { alternatives: true });
    expect(route.another).toBeUndefined();
  });

  it('is not searched for on a route nobody reads', () => {
    const route = roads(20).route(roomId(1, 1), roomId(1, 21), {});
    expect(route.another).toBeUndefined();
  });

  it('is not searched for on a short plan', () => {
    const route = roads(20).route(roomId(1, 1), roomId(1, 5), {}, { alternatives: true });
    expect(route.another).toBeUndefined();
  });
});

/*
 * Todo 73: a room run out of for health is kept out of. Soul ran from a mad
 * wizard, rested next door, and walked back into him twice. Todo 19: only by
 * a trip, and only where a way round is survivable (the user, 2026-10-03).
 */
describe('a room the character ran out of', () => {
  /** East through the tunnel is two steps; round by the lanes is three. */
  const square = (): WorldGraph =>
    makeWorld([
      { m: 1, r: 1, n: 'Square', x: { e: { m: 1, r: 2 }, n: { m: 1, r: 4 } } },
      { m: 1, r: 2, n: 'Narrow Stone Tunnel', x: { w: { m: 1, r: 1 }, e: { m: 1, r: 3 } } },
      { m: 1, r: 3, n: 'Far Hall', x: { w: { m: 1, r: 2 }, n: { m: 1, r: 5 } } },
      { m: 1, r: 4, n: 'North Lane', x: { s: { m: 1, r: 1 }, e: { m: 1, r: 5 } } },
      { m: 1, r: 5, n: 'Upper Lane', x: { w: { m: 1, r: 4 }, s: { m: 1, r: 3 } } }
    ]);
  const ranFrom: Traveller = { level: 5, packKnown: true, keys: [], shunned: new Set(['1/2']) };
  const commands = (route: Route): string[] => route.steps.map((step) => step.command);

  it('is gone round where a way round exists, and the route names it', () => {
    // Positive control: without the run, the tunnel is the way.
    expect(commands(square().route(roomId(1, 1), roomId(1, 3), {}))).toEqual(['e', 'e']);
    const round = square().route(roomId(1, 1), roomId(1, 3), ranFrom);
    expect(commands(round)).toEqual(['n', 'e', 's']);
    expect(round.ranFrom).toEqual({
      round: true,
      rooms: [{ id: '1/2', name: 'Narrow Stone Tunnel' }]
    });
  });

  it('is walked through where the only way round is not survivable, and the route says so', () => {
    const deadly: Traveller = {
      ...ranFrom,
      danger: (room) => (room.name === 'North Lane' ? 1.4 : null)
    };
    const through = square().route(roomId(1, 1), roomId(1, 3), deadly);
    expect(through.blocked).toBe(false);
    expect(commands(through)).toEqual(['e', 'e']);
    expect(through.ranFrom?.round).toBe(false);
  });

  it('is walked through where there is no way round at all', () => {
    const through = makeWorld(corridor(4)).route(roomId(1, 1), roomId(1, 4), {
      ...ranFrom,
      shunned: new Set(['1/3'])
    });
    expect(through.blocked).toBe(false);
    expect(through.steps).toHaveLength(3);
    expect(through.ranFrom).toEqual({ round: false, rooms: [{ id: '1/3', name: 'Room 3' }] });
  });

  it('lets the character walk out of it, and into it', () => {
    const out = square().route(roomId(1, 2), roomId(1, 3), ranFrom);
    expect(commands(out)).toEqual(['e']);
    expect(out.ranFrom).toBeUndefined();
    const into = square().route(roomId(1, 1), roomId(1, 2), ranFrom);
    expect(commands(into)).toEqual(['e']);
    expect(into.ranFrom).toBeUndefined();
  });

  it('keeps nothing out of the sweep the hunting survey makes', () => {
    const reach = makeWorld(corridor(4)).withinSteps(roomId(1, 1), 10, {
      ...ranFrom,
      shunned: new Set(['1/2'])
    });
    expect([...reach.keys()]).toEqual(['1/1', '1/2', '1/3', '1/4']);
  });
});

import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

import type { NavigationOracle } from '../../../shared/navigation';
import { itemsWanted, type FightOdds, type Route, type RouteStep } from '../../../shared/world';
import { t } from '../../app/i18n';
import { tuning } from '../../app/tuning';
import { boughtOffer, leg, plan, type PlanRealm } from '../navigation/plan';
import type { ItemSource } from '../navigation/sources';
import type { Traveller } from '../Router';
import { planRealmOf } from '../navigation/realm';
import { WorldGraph } from '../WorldGraph';

const step = (from: string, to: string, key?: number): RouteStep =>
  ({
    from,
    to,
    direction: 'n',
    command: 'n',
    name: to,
    requirement: key === undefined ? null : { kind: 'key', raw: `Key: ${key}`, keyId: key }
  }) as RouteStep;
const way = (from: string, to: string): Route => ({
  steps: [step(from, to)],
  cost: 5,
  blocked: false
});
/* The router's refusal at a keyed door: the door, and the key it names. */
const shut: Route = {
  steps: [],
  cost: 0,
  blocked: true,
  reason: 'locked',
  blocks: [{ kind: 'key', at: 'hall', to: 'goal', name: 'goal', keyId: 1, itemName: 'bone key' }]
};
const KEYS: Record<number, string> = { 1: 'bone key', 2: 'iron key' };

/*
 * A door at the goal wants keys 1 and 2. Key 1 is sold in the open; key 2 is
 * dropped by a monster in a room behind key 1's door.
 */
const realm: PlanRealm = {
  asking: (run) => run(),
  route: (from, to, traveller: Traveller) => {
    const keys = traveller.keys ?? [];
    if (to === 'goal') {
      if (!keys.includes(1) || !keys.includes(2)) return shut;
      return { steps: [step(from, 'hall', 2), step('hall', to, 1)], cost: 10, blocked: false };
    }
    if (to === 'cave' && !keys.includes(1)) return shut;
    return way(from, to);
  },
  // One way joins any two rooms here, so it is the fewest moves as well.
  fewest(from, to, traveller, under = Infinity) {
    const route = realm.route(from, to, traveller);
    return !route.blocked && route.steps.length > 0 && route.steps.length < under
      ? { ...route, fewest: true }
      : null;
  },
  sweep(from, rooms, traveller) {
    const reached = new Map<string, { cost: number }>();
    for (const room of rooms) {
      const route = this.route(from, room, traveller);
      if (!route.blocked) reached.set(room, { cost: route.cost });
    }
    return reached;
  },
  sources: (item): ItemSource[] =>
    item === 1
      ? [{ kind: 'buy', room: 'shop' }]
      : item === 2
        ? [{ kind: 'kill', monster: 'troll', room: 'cave' }]
        : [],
  standing: () => [],
  roomName: (room) => room,
  keysNamed: () => [1, 2],
  itemName: (item) => KEYS[item],
  stopperPlace: () => null,
  stopperCounters: () => new Map()
};
const odds = (fight: FightOdds, purse: boolean | null = true): NavigationOracle => ({
  fight: () => fight,
  affords: () => purse
});
const nobody: Traveller = { keys: [], packKnown: true };
const WON: FightOdds = { kind: 'win', survives: 0.99 };

describe('a plan made whole before the first step', () => {
  it("fetches a key behind another key's door after the first", () => {
    const made = plan(realm, odds(WON), 'here', 'goal', nobody);
    expect(made.kind).toBe('plan');
    const acts = made.kind === 'plan' ? made.steps.filter((s) => s.kind !== 'walk') : [];
    expect(acts).toEqual([
      { kind: 'buy', item: { id: 1, name: 'bone key' }, room: 'shop' },
      {
        kind: 'kill',
        item: { id: 2, name: 'iron key' },
        monster: 'troll',
        room: 'cave',
        roomName: 'cave',
        odds: WON
      }
    ]);
  });

  /*
   * Yang, 2026-12-10: the sunstone wristband is asked of Orfeo Talespinner at
   * rank 11 of the Dao Lord quest, and a character at rank 1 was sent to ask.
   */
  it('refuses a key words give only at a quest rank the character is not at', () => {
    const rank = { kind: 'ability', id: 134, atLeast: 11, atMost: 11 } as const;
    const asked: PlanRealm = {
      ...realm,
      sources: (item): ItemSource[] =>
        item === 1
          ? [{ kind: 'ask', room: 'inn', say: 'ask bard dao', gates: [rank] }]
          : realm.sources(item).slice()
    };
    const unread = plan(asked, odds(WON), 'here', 'goal', nobody);
    expect(unread.kind === 'refused' && unread.refusals).toContainEqual({
      kind: 'unearned',
      item: { id: 1, name: 'bone key' }
    });
    const ready = { ...nobody, counters: { sums: { 134: 11 }, complete: true } };
    const made = plan(asked, odds(WON), 'here', 'goal', ready);
    const acts = made.kind === 'plan' ? made.steps.filter((s) => s.kind !== 'walk') : [];
    expect(acts[0]).toEqual({
      kind: 'ask',
      item: { id: 1, name: 'bone key' },
      room: 'inn',
      say: 'ask bard dao'
    });
  });

  /*
   * Festus, 2026-12-11: the sleazy shopkeeper takes the opal brooch for the
   * glowing key, and the plan sent him to ask without one.
   */
  describe('a key that words give in exchange for another item', () => {
    const NAMES: Record<number, string> = { ...KEYS, 3: 'opal brooch' };
    const brooch = { kind: 'carry', item: 3 } as const;
    const exchanged = (broochFrom: ItemSource[]): PlanRealm => ({
      ...realm,
      itemName: (item) => NAMES[item],
      sources: (item): ItemSource[] =>
        item === 1
          ? [{ kind: 'ask', room: 'store', say: 'ask keeper brooch', gates: [brooch], takes: [3] }]
          : item === 3
            ? broochFrom
            : realm.sources(item).slice()
    });
    const acts = (made: ReturnType<typeof plan>) =>
      made.kind === 'plan' ? made.steps.filter((s) => s.kind !== 'walk') : [];

    it('fetches that item first, then says the words', () => {
      const dropped = exchanged([{ kind: 'kill', monster: 'captain', room: 'barracks' }]);
      const made = plan(dropped, odds(WON), 'here', 'goal', nobody);
      expect(acts(made).slice(0, 2)).toEqual([
        {
          kind: 'kill',
          item: { id: 3, name: 'opal brooch' },
          monster: 'captain',
          room: 'barracks',
          roomName: 'barracks',
          odds: WON
        },
        {
          kind: 'ask',
          item: { id: 1, name: 'bone key' },
          room: 'store',
          say: 'ask keeper brooch',
          wants: [{ id: 3, name: 'opal brooch' }]
        }
      ]);
      const route = leg(dropped, odds(WON), 'here', 'goal', nobody);
      const names = ['opal brooch', 'bone key', 'iron key'];
      expect(route.unlocks?.needs?.map((item) => item.name)).toEqual(names);
      // The brooch is on no step of the way, and is still collected first.
      expect(itemsWanted(route.unlocks!).map((item) => item.name)).toEqual(names);
    });

    it('says the words at once where the item is carried', () => {
      const dropped = exchanged([{ kind: 'kill', monster: 'captain', room: 'barracks' }]);
      const made = plan(dropped, odds(WON), 'here', 'goal', { keys: [3], packKnown: true });
      expect(acts(made)[0]).toMatchObject({ kind: 'ask', say: 'ask keeper brooch' });
    });

    it('refuses naming the item where nothing gives it', () => {
      const made = plan(exchanged([]), odds(WON), 'here', 'goal', nobody);
      expect(made.kind === 'refused' && made.refusals).toEqual(
        expect.arrayContaining([
          {
            kind: 'wants',
            item: { id: 1, name: 'bone key' },
            wants: [{ id: 3, name: 'opal brooch' }]
          },
          { kind: 'no-source', item: { id: 3, name: 'opal brooch' } }
        ])
      );
    });
  });

  /*
   * Todo 62: the way to the goal crosses key 1's door, which the walk opened,
   * then key 2's. Only key 2 is fetched; key 1's door stands open.
   */
  it('fetches no key for a door the walk opened', () => {
    const twoDoors: Route = {
      steps: [step('here', 'hall', 1), { ...step('hall', 'goal', 2), direction: 'e' }],
      cost: 10,
      blocked: false
    };
    const keyTwo: Route = {
      ...shut,
      blocks: [{ kind: 'key', at: 'hall', to: 'goal', name: 'goal', keyId: 2 }]
    };
    const opened: PlanRealm = {
      ...realm,
      route: (from, to, traveller: Traveller) => {
        if (to !== 'goal') return way(from, to);
        const keys = traveller.keys ?? [];
        const first = keys.includes(1) || traveller.opened?.has('here|n') === true;
        return first && keys.includes(2) ? twoDoors : first ? keyTwo : shut;
      },
      sources: (item): ItemSource[] => [{ kind: 'buy', room: `shop${item}` }]
    };
    const bought = (traveller: Traveller): string[] => {
      const made = plan(opened, odds(WON), 'here', 'goal', traveller);
      return made.kind === 'plan'
        ? made.steps.flatMap((s) => (s.kind === 'buy' ? [s.item.name] : []))
        : [made.kind];
    };
    // Positive control: shut, both keys are bought.
    expect(bought(nobody).sort()).toEqual(['bone key', 'iron key']);
    expect(bought({ ...nobody, opened: new Set(['here|n']) })).toEqual(['iron key']);
  });

  /*
   * The user, 2026-11-05: Rayzor, 43 strength, was sent for the rusty iron
   * key at Slum Street's `Key: 569 [or 41 picklocks/strength]` on the way to
   * Massive Doors' `Key: 593 [or 81 picklocks]`. Only the second is fetched.
   */
  it('fetches no key for a lock the party can bash', () => {
    const bashable = {
      kind: 'key',
      raw: 'Key: 1 [or 41 picklocks/strength]',
      keyId: 1,
      pickDifficulty: 41,
      bashDifficulty: 41
    } as const;
    const twoDoors: Route = {
      steps: [
        { ...step('here', 'hall'), requirement: bashable },
        { ...step('hall', 'goal', 2), direction: 'e' }
      ],
      cost: 10,
      blocked: false
    };
    const forced: PlanRealm = {
      ...realm,
      route: (from, to, traveller: Traveller) => {
        if (to !== 'goal') return way(from, to);
        const keys = traveller.keys ?? [];
        const first = keys.includes(1) || (traveller.strength ?? 0) >= 41;
        return first && keys.includes(2) ? twoDoors : shut;
      },
      sources: (item): ItemSource[] => [{ kind: 'buy', room: `shop${item}` }]
    };
    const bought = (traveller: Traveller): string[] => {
      const made = plan(forced, odds(WON), 'here', 'goal', traveller);
      return made.kind === 'plan'
        ? made.steps.flatMap((s) => (s.kind === 'buy' ? [s.item.name] : []))
        : [made.kind];
    };
    // Positive control: too weak to bash it, both keys are bought.
    expect(bought({ ...nobody, strength: 30 }).sort()).toEqual(['bone key', 'iron key']);
    expect(bought({ ...nobody, strength: 43 })).toEqual(['iron key']);
    // Bashing switched off and no member to send: the key again.
    const off = { pick: false, bash: false, search: true, levers: true, disarm: true };
    expect(bought({ ...nobody, strength: 43, forcing: off }).sort()).toEqual([
      'bone key',
      'iron key'
    ]);
  });

  /*
   * Survival never refuses a plan (the user, 2026-10-03): a fight the
   * character would lose, or one not worked out yet, is planned with its odds
   * on the step, and whether to go is the player's.
   */
  it('plans a fight it would lose, carrying the odds, and names the purse it cannot pay', () => {
    const lose: FightOdds = { kind: 'lose', survives: 0.4 };
    const made = plan(realm, odds(lose), 'here', 'goal', nobody);
    expect(made.kind === 'plan' && made.steps).toContainEqual(
      expect.objectContaining({ kind: 'kill', monster: 'troll', odds: lose })
    );
    const poor = plan(realm, odds(WON, false), 'here', 'goal', nobody);
    expect(poor.kind === 'refused' && poor.refusals).toContainEqual({
      kind: 'purse',
      item: { id: 1, name: 'bone key' }
    });
  });

  it('plans a fight the simulator has not finished, marked unread', () => {
    const made = plan(realm, odds({ kind: 'unread' }), 'here', 'goal', nobody);
    expect(made.kind === 'plan' && made.steps).toContainEqual(
      expect.objectContaining({ kind: 'kill', odds: { kind: 'unread' } })
    );
  });

  /*
   * The odds add to a source's price, up to `survivalCost` (todo 22, the
   * user 2026-10-03): a losing fight close by gives way to a winnable one a
   * little further, and not to one a long way round.
   */
  const ogreOrTroll = (far: number): PlanRealm => ({
    ...realm,
    sources: (item): readonly ItemSource[] =>
      item === 2
        ? [
            { kind: 'kill', monster: 'ogre', room: 'cave' },
            { kind: 'kill', monster: 'troll', room: 'far' }
          ]
        : realm.sources(item),
    sweep: (_from, rooms) =>
      new Map([...rooms].map((room) => [room, { cost: room === 'far' ? far : 5 }]))
  });
  const ogreLoses: NavigationOracle = {
    fight: (monster) => (monster === 'ogre' ? { kind: 'lose', survives: 0.2 } : WON),
    affords: () => true
  };
  const killed = (made: ReturnType<typeof plan>): string | undefined =>
    made.kind === 'plan'
      ? made.steps.flatMap((each) => (each.kind === 'kill' ? [each.monster] : []))[0]
      : undefined;

  it('takes a winnable source a little further over a nearer losing one', () => {
    expect(killed(plan(ogreOrTroll(50), ogreLoses, 'here', 'goal', nobody))).toBe('troll');
  });

  it('takes the losing source where the winnable one is further than the odds cost', () => {
    const { survivalCost } = tuning().world;
    const far = 5 + survivalCost + 10;
    expect(killed(plan(ogreOrTroll(far), ogreLoses, 'here', 'goal', nobody))).toBe('ogre');
  });

  /*
   * A room the dropper's group only wanders into is where it turns up one
   * pass in ten at best, so the plan goes to a lair however much nearer the
   * wanderers' room is, and to the wanderers' room where no lair is reached.
   */
  const lairOrRoad = (lairReached: boolean): PlanRealm => ({
    ...realm,
    sources: (item): readonly ItemSource[] =>
      item === 2
        ? [
            { kind: 'kill', monster: 'troll', room: 'road', wander: true },
            { kind: 'kill', monster: 'troll', room: 'far' }
          ]
        : realm.sources(item),
    sweep: (_from, rooms) =>
      new Map(
        [...rooms]
          .filter((room) => lairReached || room !== 'far')
          .map((room) => [room, { cost: room === 'far' ? 500 : 5 }])
      )
  });
  const killedIn = (made: ReturnType<typeof plan>): string | undefined =>
    made.kind === 'plan'
      ? made.steps.flatMap((each) => (each.kind === 'kill' ? [each.room] : []))[0]
      : undefined;

  it('goes to a lair before a nearer room the dropper only wanders into', () => {
    expect(killedIn(plan(lairOrRoad(true), odds(WON), 'here', 'goal', nobody))).toBe('far');
  });

  it('goes to the room the dropper wanders into where no lair is reached', () => {
    expect(killedIn(plan(lairOrRoad(false), odds(WON), 'here', 'goal', nobody))).toBe('road');
  });

  /* The rule is between one item's sources: the cheapest item still comes first. */
  it('fetches a nearer item had only from wanderers before a farther one from a lair', () => {
    const twoKeys: PlanRealm = {
      ...lairOrRoad(true),
      sources: (item): readonly ItemSource[] =>
        item === 1
          ? [{ kind: 'kill', monster: 'ogre', room: 'road', wander: true }]
          : [{ kind: 'kill', monster: 'troll', room: 'far' }]
    };
    const made = plan(twoKeys, odds(WON), 'here', 'goal', nobody);
    expect(
      made.kind === 'plan' &&
        made.steps.flatMap((each) => (each.kind === 'kill' ? [each.room] : []))
    ).toEqual(['road', 'far']);
  });
});

/* Todo 20261021-1200-01: the Silver River without a raft. */
describe('a way through a room spell an item stops', () => {
  const RAFT = { id: 690, name: 'log raft' };
  /** The engine's pick, pinned to the counter least off the way. */
  const PLANNED = { ...RAFT, at: 'launch' };
  const river = (keys: readonly number[]): Route => ({
    steps: [step('here', 'water')],
    cost: 5,
    blocked: false,
    hazards: [
      {
        id: 753,
        spell: 'river damage',
        rooms: 1,
        share: 0.12,
        damage: 15,
        unread: false,
        summons: false,
        relocates: false,
        needs: keys.includes(690) ? [] : [RAFT],
        needsSpell: []
      }
    ]
  });
  const wet: PlanRealm = {
    ...realm,
    route: (from, to, traveller: Traveller) =>
      to === 'water' ? river(traveller.keys ?? []) : way(from, to),
    sources: (item): ItemSource[] => (item === 690 ? [{ kind: 'buy', room: 'launch' }] : []),
    keysNamed: () => [],
    itemName: (item) => (item === 690 ? 'log raft' : undefined),
    stopperPlace: (spell) =>
      spell === 753
        ? { item: { ...RAFT, spent: false }, room: 'launch', shop: 'Boat Launch', detour: 0 }
        : null
  };

  it('buys the raft at the launch before the walk, and the walk then wants nothing', () => {
    const made = plan(wet, odds(WON), 'here', 'water', nobody);
    expect(made.kind).toBe('plan');
    const acts = made.kind === 'plan' ? made.steps.filter((s) => s.kind !== 'walk') : [];
    expect(acts).toEqual([{ kind: 'buy', item: PLANNED, room: 'launch' }]);
    const last = made.kind === 'plan' ? made.steps.at(-1) : undefined;
    expect(last?.kind === 'walk' && last.route.hazards?.[0]?.needs).toEqual([]);
  });

  it('refuses the leg naming the spell and the raft, offering the way with it bought', () => {
    const walked = leg(wet, odds(WON), 'here', 'water', nobody);
    expect(walked.blocked).toBe(true);
    expect(walked.reason).toBe(
      t('navigation.needsStopper', { spell: 'river damage', items: 'log raft' })
    );
    expect(walked.unlocks?.needs).toEqual([PLANNED]);
    expect(walked.unlocks?.hazards?.[0]?.needs).toEqual([RAFT]);
    // Where the plan buys it: at the launch, after the walk there.
    expect(walked.unlocks?.fetches).toEqual([
      { item: RAFT, how: 'buy', roomName: 'launch', after: way('here', 'launch').steps.length }
    ]);
  });

  it('carries the counter beside each stopper for a reader, and fetches the one planned', () => {
    const counter = { shop: 'Boat Launch', roomName: 'launch', moves: 3 };
    const sold: PlanRealm = { ...wet, stopperCounters: () => new Map([[690, counter]]) };
    const read = leg(sold, odds(WON), 'here', 'water', nobody, { alternatives: true });
    expect(read.unlocks?.hazards?.[0]?.needs).toEqual([{ ...RAFT, counter }]);
    // The read the panel opens on leaves them to the next.
    const opening = leg(sold, odds(WON), 'here', 'water', nobody, {
      alternatives: true,
      first: true
    });
    expect(opening.unlocks?.hazards?.[0]?.needs).toEqual([RAFT]);
    // A leg nobody reads asks for no counters.
    const unread = leg(sold, odds(WON), 'here', 'water', nobody);
    expect(unread.unlocks?.hazards?.[0]?.needs).toEqual([RAFT]);
    // Of a spell's stoppers, the one the plan fetches is the one wanted.
    const SKIFF = { id: 691, name: 'wooden skiff' };
    const either: Route = {
      ...river([]),
      needs: [RAFT],
      hazards: river([]).hazards!.map((hazard) => ({ ...hazard, needs: [SKIFF, RAFT] }))
    };
    expect(itemsWanted(either)).toEqual([RAFT]);
    expect(itemsWanted({ ...either, needs: [] })).toEqual([SKIFF]);
    // Carrying one, the walk is the router's own route.
    expect(leg(wet, odds(WON), 'here', 'water', { keys: [690], packKnown: true }).blocked).toBe(
      false
    );
  });

  /* The bridge jump on the way to the necromancer (Rayzor, 2026-12-27): the potion is for a step past the landing. */
  it('wants everything a way through a random landing needs, its later steps not being listed', () => {
    const POTION = { id: 992, name: 'potion of levitation' };
    const landing = { spell: 923, name: 'bridge jump', map: 1, low: 2590, high: 2594 };
    const jump = { ...step('bridge', 'goal'), scatter: { landing, rooms: 5, moves: 70 } };
    const jumped: Route = { steps: [jump], cost: 1, blocked: false, needs: [POTION] };
    expect(itemsWanted(jumped)).toEqual([POTION]);
    // Short of the jump, as a Walk here prefix is, nothing is wanted.
    expect(itemsWanted({ ...jumped, steps: [step('here', 'bridge')] })).toEqual([]);
  });

  /* Todo 20261105-1440-01: Rayzor's refusal named neither the river room nor what walled the dry way. */
  it('names the first river room and how many more, and keeps the way round for the trace', () => {
    const dry = way('here', 'water');
    const named: PlanRealm = {
      ...wet,
      route: (from, to, traveller: Traveller) => {
        if (to !== 'water') return way(from, to);
        const wetWay = river(traveller.keys ?? []);
        const hazard = {
          ...wetWay.hazards![0]!,
          rooms: 31,
          first: { room: '1/2343', name: 'The Silver River' }
        };
        return { ...wetWay, hazards: [hazard], withoutStopper: dry };
      }
    };
    const walked = leg(named, odds(WON), 'here', 'water', nobody);
    expect(walked.reason).toBe(
      t('navigation.needsStopperAt.many', {
        spell: 'river damage',
        room: 'The Silver River',
        address: '1/2343',
        count: 30,
        items: 'log raft'
      })
    );
    expect(walked.withoutStopper).toBe(dry);
  });

  it('refuses for the purse where the raft cannot be paid for, and a counter across the water', () => {
    const made = plan(wet, odds(WON, false), 'here', 'water', nobody);
    expect(made).toEqual({ kind: 'refused', refusals: [{ kind: 'purse', item: PLANNED }] });
    const beyond: PlanRealm = {
      ...wet,
      route: (from, to, traveller: Traveller) =>
        to === 'water' || to === 'docks' ? river(traveller.keys ?? []) : way(from, to),
      sources: (): ItemSource[] => [{ kind: 'buy', room: 'docks' }],
      stopperPlace: () => ({
        item: { ...RAFT, spent: false },
        room: 'docks',
        shop: 'Albion Docks',
        detour: 0
      })
    };
    expect(plan(beyond, odds(WON), 'here', 'water', nobody)).toEqual({
      kind: 'refused',
      refusals: [{ kind: 'out-of-reach', item: { ...RAFT, at: 'docks' } }]
    });
  });

  /*
   * Ray, 2026-11-27: Soul, at the Shadow Fist Temple with no picklocks, was
   * refused the Bank of Godfrey because the raft is sold past the Silver
   * River, and the dark monks' key to Rhudaur's Massive Doors was never offered.
   */
  it('goes round through a door whose key it fetches, where the raft is out of reach', () => {
    const DOOR = { id: 1, name: 'bone key' };
    const round: PlanRealm = {
      ...wet,
      route: (from, to, traveller: Traveller) => {
        if (to === 'docks') return river(traveller.keys ?? []);
        if (to !== 'water') return way(from, to);
        // The river, and the door the search passed on the way to it.
        if (!(traveller.keys ?? []).includes(1)) {
          return { ...river(traveller.keys ?? []), keysAhead: true };
        }
        return { steps: [step(from, 'door', 1), step('door', to)], cost: 8, blocked: false };
      },
      sources: (item): ItemSource[] =>
        item === 690
          ? [{ kind: 'buy', room: 'docks' }]
          : item === 1
            ? [{ kind: 'kill', monster: 'dark monk', room: 'cave' }]
            : [],
      keysNamed: () => [1],
      itemName: (item) => (item === 690 ? 'log raft' : item === 1 ? 'bone key' : undefined),
      stopperPlace: () => ({
        item: { ...RAFT, spent: false },
        room: 'docks',
        shop: 'Albion Docks',
        detour: 0
      })
    };
    const made = plan(round, odds(WON), 'here', 'water', nobody);
    expect(made.kind).toBe('plan');
    const acts = made.kind === 'plan' ? made.steps.filter((s) => s.kind !== 'walk') : [];
    expect(acts).toMatchObject([{ kind: 'kill', item: DOOR, room: 'cave' }]);
    const walked = leg(round, odds(WON), 'here', 'water', nobody);
    expect(walked.unlocks?.needs).toEqual([DOOR]);
    // The way round crosses no river, so the offer wants no raft.
    expect(itemsWanted(walked.unlocks!)).toEqual([DOOR]);
    expect(walked.reason).toBe(
      [
        t('navigation.crossesSpell', { spell: 'river damage', items: 'log raft' }),
        t('navigation.roundTheSpell', { keys: 'bone key' })
      ].join('; ')
    );
    // And where the search toward the river met no door: the way round may be the dearer one,
    // off the way the search walked, so it is planned whatever the search passed.
    const unseen: PlanRealm = {
      ...round,
      route: (from, to, traveller, options) => {
        const found = { ...round.route(from, to, traveller, options) };
        delete found.keysAhead;
        return found;
      }
    };
    const blind = plan(unseen, odds(WON), 'here', 'water', nobody);
    expect(blind.kind === 'plan' && blind.steps.filter((s) => s.kind !== 'walk')).toMatchObject([
      { kind: 'kill', item: DOOR, room: 'cave' }
    ]);
    // With the raft still on sale somewhere reachable, the raft is fetched as before.
    const reachable = { ...round, stopperPlace: wet.stopperPlace, sources: wet.sources };
    const rafted = plan(reachable, odds(WON), 'here', 'water', nobody);
    expect(rafted.kind === 'plan' && rafted.steps.filter((s) => s.kind !== 'walk')).toEqual([
      { kind: 'buy', item: PLANNED, room: 'launch' }
    ]);
  });

  /*
   * 2026-12-27: from the White Marble Corridor the router preferred the
   * Bridge's jump into the Silver River to a walk round it to the Fortress, and the
   * leg was refused for a raft nobody sells this side of the water.
   */
  it('walks the way that enters no river room, where the raft is out of reach', () => {
    const dry: Route = {
      steps: [step('here', 'bank'), step('bank', 'water')],
      cost: 9,
      blocked: false
    };
    const walled: Array<readonly number[]> = [];
    const parched: PlanRealm = {
      ...wet,
      route: (from, to, traveller: Traveller, options) => {
        if (to === 'docks') return river(traveller.keys ?? []);
        if (to !== 'water') return way(from, to);
        if (options?.dryOf !== undefined) {
          walled.push(options.dryOf.map(({ id }) => id));
          return dry;
        }
        return river(traveller.keys ?? []);
      },
      sources: (): ItemSource[] => [{ kind: 'buy', room: 'docks' }],
      stopperPlace: () => ({
        item: { ...RAFT, spent: false },
        room: 'docks',
        shop: 'Albion Docks',
        detour: 0
      })
    };
    const walked = leg(parched, odds(WON), 'here', 'water', nobody);
    expect(walked.blocked).toBe(false);
    expect(walked.steps).toBe(dry.steps);
    // The river's spell walled, and the walk says why.
    expect(walled[0]).toEqual([753]);
    expect(walked.roundSpell).toBe(
      [
        t('navigation.crossesSpell', { spell: 'river damage', items: 'log raft' }),
        t('navigation.walksRoundSpell')
      ].join('; ')
    );
    const made = plan(parched, odds(WON), 'here', 'water', nobody);
    expect(made.kind === 'plan' && made.steps.map((each) => each.kind)).toEqual(['walk']);
    // A raft on sale still buys the shorter way through the water.
    const sold = { ...parched, stopperPlace: wet.stopperPlace, sources: wet.sources };
    expect(leg(sold, odds(WON), 'here', 'water', nobody).unlocks?.needs).toEqual([PLANNED]);
  });
});

describe('a walk with what is held now', () => {
  it("is the router's own route where nothing is fetched", () => {
    const asked: Array<boolean | undefined> = [];
    const direct = way('here', 'shop');
    const watched: PlanRealm = {
      ...realm,
      route: (from, to, traveller, options) => {
        asked.push(options?.alternatives);
        return to === 'shop' ? direct : realm.route(from, to, traveller, options);
      }
    };
    expect(leg(watched, odds(WON), 'here', 'shop', nobody, { alternatives: true })).toBe(direct);
    // One search: the planned walk is the direct route, not asked twice.
    expect(asked).toEqual([true]);
  });

  it('marks a way past a keyed door as weighed for a reader, and for nobody else', () => {
    const direct: Route = { ...way('here', 'shop'), keysAhead: true };
    const keyed: PlanRealm = {
      ...realm,
      route: (from, to, traveller, options) =>
        to === 'shop' ? direct : realm.route(from, to, traveller, options),
      keysNamed: () => []
    };
    const read = leg(keyed, odds(WON), 'here', 'shop', nobody, { alternatives: true });
    // No key the realm names opens a shorter way: weighed, and nothing offered.
    expect(read).toEqual({ ...direct, keysWeighed: true });
    // The read the panel opens on weighs none: the next one does.
    expect(leg(keyed, odds(WON), 'here', 'shop', nobody, { alternatives: true, first: true })).toBe(
      direct
    );
    expect(leg(keyed, odds(WON), 'here', 'shop', nobody)).toBe(direct);
  });

  /*
   * The user, 2026-12-10: the most direct way is shown first even where it
   * wants an item, when the item can be had. The vault is six moves round or
   * one through the bone key's door, and the key is sold at the shop.
   */
  describe('the most direct way through a door whose key can be had', () => {
    const round: Route = {
      steps: ['a', 'b', 'c', 'd', 'e', 'vault'].map((to, i, all) =>
        step(i === 0 ? 'here' : all[i - 1]!, to)
      ),
      cost: 6,
      blocked: false,
      keysAhead: true
    };
    const through = (from: string): Route => ({
      steps: [step(from, 'vault', 1)],
      cost: 900,
      blocked: false,
      fewest: true
    });
    const vaulted = (sources: ItemSource[]): PlanRealm => ({
      ...realm,
      route: (from, to, traveller, options) =>
        to === 'vault' && from === 'here' ? round : realm.route(from, to, traveller, options),
      fewest: (from, to, traveller, under = Infinity) =>
        to === 'vault' && (traveller.keys ?? []).includes(1) && under > 1
          ? through(from)
          : to === 'vault'
            ? null
            : realm.fewest(from, to, traveller, under),
      sources: () => sources,
      keysNamed: () => [1]
    });
    const sold = vaulted([{ kind: 'buy', room: 'shop' }]);

    it('is carried beside the way round, its key fetched first', () => {
      const read = leg(sold, odds(WON), 'here', 'vault', nobody, { alternatives: true });
      // Positive control: the plan itself still walks round.
      expect(read.steps).toHaveLength(6);
      expect(read.direct).toMatchObject({
        fewest: true,
        blocked: false,
        needs: [{ id: 1, name: 'bone key' }],
        fetches: [{ item: { id: 1, name: 'bone key' }, roomName: 'shop', after: 1, how: 'buy' }]
      });
      // To the shop, then through the door: the walk on is the fewest moves, not the priced way.
      expect(read.direct?.steps.map((each) => each.to)).toEqual(['shop', 'vault']);
    });

    /*
     * Ray, 2026-12-14: a most direct way of 292 steps beside a plan of 157.
     * The walk on from the key was the shorter, the walk to fetch it was not.
     */
    it('is not offered where the walk to fetch the key makes it the longer way', () => {
      const far: PlanRealm = {
        ...sold,
        route: (from, to, traveller, options) =>
          to === 'shop'
            ? {
                steps: ['f1', 'f2', 'f3', 'f4', 'f5', 'shop'].map((each, i, all) =>
                  step(i === 0 ? from : all[i - 1]!, each)
                ),
                cost: 6,
                blocked: false
              }
            : sold.route(from, to, traveller, options)
      };
      const reader = { alternatives: true };
      // Positive control: with the shop next door, the way through the door is offered.
      expect(leg(sold, odds(WON), 'here', 'vault', nobody, reader).direct).toBeDefined();
      const read = leg(far, odds(WON), 'here', 'vault', nobody, reader);
      expect(read.steps).toHaveLength(6);
      expect(read.direct).toBeUndefined();
    });

    it('is not looked for on a walk nobody reads', () => {
      expect(leg(sold, odds(WON), 'here', 'vault', nobody).direct).toBeUndefined();
    });

    it('is not offered where the key cannot be had, or cannot be paid for', () => {
      const reader = { alternatives: true };
      // Positive control: the same realm offers it once the key has a source.
      expect(leg(sold, odds(WON), 'here', 'vault', nobody, reader).direct).toBeDefined();
      expect(leg(vaulted([]), odds(WON), 'here', 'vault', nobody, reader).direct).toBeUndefined();
      expect(leg(sold, odds(WON, false), 'here', 'vault', nobody, reader).direct).toBeUndefined();
    });

    // Mutant: `directOffer` giving up at the first key nobody gives.
    it('goes by the door whose key is sold where a shorter door has a key nobody gives', () => {
      const twoDoors: PlanRealm = {
        ...sold,
        keysNamed: () => [1, 2],
        sources: (item) => (item === 1 ? [{ kind: 'buy', room: 'shop' }] : []),
        fewest: (from, to, traveller, under) =>
          to === 'vault' && (traveller.keys ?? []).includes(2)
            ? { steps: [step(from, 'vault', 2)], cost: 900, blocked: false, fewest: true }
            : sold.fewest(from, to, traveller, under)
      };
      const read = leg(twoDoors, odds(WON), 'here', 'vault', nobody, { alternatives: true });
      expect(read.direct?.needs).toEqual([{ id: 1, name: 'bone key' }]);
    });

    it('rides on a plan refused for keys nobody gives', () => {
      const walled: PlanRealm = {
        ...sold,
        route: (from, to, traveller, options) =>
          to === 'vault' && from === 'here' ? shut : sold.route(from, to, traveller, options),
        keysNamed: () => [1, 2],
        sources: (item) => (item === 1 ? [{ kind: 'buy', room: 'shop' }] : [])
      };
      const read = leg(walled, odds(WON), 'here', 'vault', nobody, { alternatives: true });
      expect(read.blocked).toBe(true);
      expect(read.direct?.needs).toEqual([{ id: 1, name: 'bone key' }]);
      // Nobody reads a walk's refusal, so nothing is looked for beside it.
      expect(leg(walled, odds(WON), 'here', 'vault', nobody).direct).toBeUndefined();
    });

    it('is not offered to a character holding the key, whose own way the router found', () => {
      const holder: Traveller = { keys: [1], packKnown: true };
      const read = leg(sold, odds(WON), 'here', 'vault', holder, { alternatives: true });
      expect(read.steps).toHaveLength(6);
      expect(read.direct).toBeUndefined();
    });
  });

  it('is refused where keys come first, carrying the planned way, its keys and its fights', () => {
    const walked = leg(realm, odds(WON), 'here', 'goal', nobody);
    expect(walked).toMatchObject({ blocked: true, steps: [], reason: 'locked' });
    expect(walked.unlocks?.needs).toEqual([
      { id: 1, name: 'bone key' },
      { id: 2, name: 'iron key' }
    ]);
    expect(walked.unlocks?.fights).toEqual([
      { monsters: ['troll'], roomName: 'cave', item: 'iron key', odds: WON }
    ]);
  });

  it('carries a losing fight on the keyed way rather than refusing it', () => {
    const lose: FightOdds = { kind: 'lose', survives: 0.4 };
    const walked = leg(realm, odds(lose), 'here', 'goal', nobody);
    expect(walked.unlocks?.fights?.[0]?.odds).toEqual(lose);
  });

  it('walks into a room that wants emptying, won or lost, carrying the fight there', () => {
    const emptied: Route = {
      steps: [
        {
          ...step('pit', 'tunnel'),
          requirement: { kind: 'text', raw: 'go tunnel', gates: [{ kind: 'empty-room' }] }
        } as RouteStep
      ],
      cost: 5,
      blocked: false
    };
    const pit: PlanRealm = { ...realm, route: () => emptied, standing: () => ['hydra'] };
    const lose: FightOdds = { kind: 'lose', survives: 0.1 };
    for (const fight of [WON, lose]) {
      const walked = leg(pit, odds(fight), 'pit', 'tunnel', nobody);
      expect(walked).toMatchObject({ blocked: false, steps: emptied.steps });
      expect(walked.fights).toEqual([
        { monsters: ['hydra'], roomName: 'pit', item: null, odds: fight }
      ]);
    }
  });
});

/* The cases that sent soul the wrong way, on the realm that ships (2026-10-02). */
const file = path.resolve('resources/world/paradigm.jsonl.gz');
const graph = fs.existsSync(file) ? WorldGraph.load(file) : null;

describe.skipIf(graph === null)('the trainers soul was sent to, on the shipped realm', () => {
  const world = (): PlanRealm => planRealmOf(graph!);
  const soul = (): Traveller => ({
    level: 10,
    classId: graph!.classNamed('Mystic')?.id ?? null,
    raceId: graph!.raceId('Nekojin'),
    wealth: 5395,
    packKnown: true,
    keys: []
  });
  const losesTo = (beaten: readonly string[]): NavigationOracle => ({
    fight: (monster) => (beaten.includes(monster) ? { kind: 'lose', survives: 0.3 } : WON),
    affords: () => true
  });

  /* The Super Mystic Trainer: the iron and bone keys, and no ogre behind a one-way wall. */
  /*
   * The reported failure (2026-10-03): a naked level 10 Soul was told no
   * trainer is reached, because every key's dropper was a fight below 95%.
   * The plan is made whatever the odds, and carries them.
   */
  it('plans the Super Mystic Trainer when every fight on the way would be lost', () => {
    const naked: NavigationOracle = {
      fight: () => ({ kind: 'lose', survives: 0.4 }),
      affords: () => true
    };
    const made = plan(world(), naked, '1/520', '1/2240', soul());
    expect(made.kind).toBe('plan');
    const kills = made.kind === 'plan' ? made.steps.filter((s) => s.kind === 'kill') : [];
    expect(kills.length).toBeGreaterThan(0);
    expect(kills.every((s) => s.kind === 'kill' && s.odds.kind === 'lose')).toBe(true);
  });

  it("gets the Super Mystic Trainer's keys on the way, with no ogre", () => {
    const made = plan(world(), losesTo(['ogre']), '1/834', '1/2240', soul());
    expect(made.kind).toBe('plan');
    const kills =
      made.kind === 'plan' ? made.steps.flatMap((s) => (s.kind === 'kill' ? [s.monster] : [])) : [];
    expect(kills).not.toContain('ogre');
    expect(made.kind === 'plan' && made.steps.at(-1)).toMatchObject({ kind: 'walk' });
  });

  /*
   * The Amethyst Cave (todo 02, 2026-09-15): the potion of levitation is the
   * only way into the Catacombs, the fork opens their doors, and the rod is
   * Morukai's, inside them. He hands it over at rank 6 of the Phoenix quest
   * (block 1452), so the plan is for a character there, and at that rank
   * `9/1291 go portal` reaches him before the fork is fetched.
   */
  const PHOENIX_QUEST = 133;
  const able = (): Traveller => ({
    ...soul(),
    level: 40,
    strength: 60,
    pickSkill: 60,
    wealth: 1e7
  });
  it('gets the three things the Amethyst Cave wants, the rod from Morukai', () => {
    const atSix = { sums: { [PHOENIX_QUEST]: 6 }, complete: true };
    const made = plan(world(), losesTo([]), '1/834', '9/1431', { ...able(), counters: atSix });
    const fetched =
      made.kind === 'plan'
        ? made.steps.flatMap((s) => (s.kind === 'ask' ? [s.item.name] : []))
        : [];
    expect([...fetched].sort()).toEqual([
      'magical quartz rod',
      'potion of levitation',
      'titanium fork'
    ]);
    expect(fetched[0]).toBe('magical quartz rod');
  });

  it('refuses the rod for a character whose Phoenix quest rank nobody has read', () => {
    const made = plan(world(), losesTo([]), '1/834', '9/1431', able());
    expect(made.kind === 'refused' && made.refusals).toContainEqual(
      expect.objectContaining({ kind: 'unearned', item: expect.objectContaining({ id: 996 }) })
    );
  });

  // Mutant: `itemsDemanded` blind to a room command's `carry` gate, so the dig is refused.
  it('fetches a shovel before digging into Musty Grottos', () => {
    const made = plan(world(), losesTo([]), '1/834', '1/9462', { ...soul(), level: 20 });
    expect(made.kind).toBe('plan');
    const fetched =
      made.kind === 'plan'
        ? made.steps.flatMap((s) => (s.kind === 'kill' ? [s.item.name] : []))
        : [];
    expect(fetched).toEqual(['shovel']);
    expect(made.kind === 'plan' && made.steps.at(-1)).toMatchObject({ kind: 'walk' });
  });

  /* The Hydra Trainer wants the manscorpion king's key and the hydra dead. */
  it('plans the Hydra Trainer through the manscorpion king, with the odds, and the hydra', () => {
    const lost = plan(world(), losesTo(['manscorpion king']), '1/834', '12/2249', soul());
    expect(lost.kind === 'plan' && lost.steps).toContainEqual(
      expect.objectContaining({
        kind: 'kill',
        monster: 'manscorpion king',
        odds: { kind: 'lose', survives: 0.3 }
      })
    );
    const made = plan(world(), losesTo([]), '1/834', '12/2249', soul());
    expect(made.kind === 'plan' && made.steps).toContainEqual(
      expect.objectContaining({ kind: 'clear', monsters: ['hydra'] })
    );
  });
});

/*
 * Festus, 2026-12-11, in the dark-elf city: the Tower Antechamber's door
 * (8/531 west) wants the glowing key, which the sleazy shopkeeper in the
 * Musty Store (8/486) gives for the opal brooch the captain of the guard
 * drops in the Officer's Quarters (8/530). He was sent to ask three times
 * with no brooch.
 */
describe.skipIf(graph === null)("the archmage's tower from the Musty Store", () => {
  const festus: Traveller = { level: 70, strength: 100, packKnown: true, keys: [] };
  const won: NavigationOracle = { fight: () => WON, affords: () => true };

  it('kills the captain of the guard for the brooch before asking for the key', () => {
    const route = leg(planRealmOf(graph!), won, '8/486', '8/532', festus);
    expect(route.unlocks?.fetches).toMatchObject([
      {
        item: { id: 811, name: 'opal brooch' },
        roomName: "Officer's Quarters",
        how: 'kill',
        monster: 'captain of the guard'
      },
      { item: { id: 808, name: 'glowing key' }, roomName: 'Musty Store', how: 'ask', wants: [811] }
    ]);
    expect(itemsWanted(route.unlocks!).map((item) => item.name)).toEqual([
      'opal brooch',
      'glowing key'
    ]);
  });

  it('asks at once where the brooch is carried', () => {
    const route = leg(planRealmOf(graph!), won, '8/486', '8/532', { ...festus, keys: [811] });
    expect(route.unlocks?.fetches?.map((fetch) => fetch.item.name)).toEqual(['glowing key']);
  });
});

/*
 * Bank of Khazarad to Gulgulthra (todo 02): the mine pass is sold at the
 * Miner's Guild (6/1567), whose east exit it opens. Without it the way goes
 * round by the vortex and the crack, 511 moves; with it, 343.
 */
describe.skipIf(graph === null)('a key bought on the way, on the shipped realm', () => {
  const world = (): PlanRealm => planRealmOf(graph!);
  const dwarf = (keys: number[]): Traveller => ({
    level: 20,
    classId: graph!.classNamed('Warrior')?.id ?? null,
    raceId: graph!.raceId('Dwarf'),
    wealth: 100_000,
    packKnown: true,
    keys
  });
  const paying = (affords: boolean | null): NavigationOracle => ({
    fight: () => WON,
    affords: () => affords
  });

  /** The offer against the way round, as the walk about to start holds it. */
  const offered = (oracle: NavigationOracle, traveller: Traveller) =>
    boughtOffer(
      world(),
      oracle,
      '6/1334',
      '6/3108',
      traveller,
      world().route('6/1334', '6/3108', traveller)
    );

  it('buys the mine pass at the guild and walks through its door', () => {
    const offer = offered(paying(true), dwarf([]));
    expect(offer).not.toBeNull();
    const buys = offer!.plan.steps.filter((s) => s.kind === 'buy');
    expect(buys).toEqual([
      expect.objectContaining({
        kind: 'buy',
        room: '6/1567',
        item: expect.objectContaining({ id: 942 })
      })
    ]);
    expect(offer!.way.steps.some((s) => s.from === '6/1567' && s.to === '6/1568')).toBe(true);
    const round = world().route('6/1334', '6/3108', dwarf([]));
    expect(offer!.way.steps.length).toBeLessThan(round.steps.length);
  });

  /* A press of Walk asked the keyed way again, a search of the realm (2026-12-07). */
  it('asks nothing again of a way weighed for the reader who pressed Walk', () => {
    const traveller = dwarf([]);
    const round = world().route('6/1334', '6/3108', traveller);
    const weighed: Route = { ...round, keysWeighed: true };
    // Weighed with no way through that beat it: the walk takes what the reader was shown.
    expect(boughtOffer(world(), paying(true), '6/1334', '6/3108', traveller, weighed)).toBeNull();
    // Weighed with one that did: the plan that buys its keys is made.
    const { way } = offered(paying(true), traveller)!;
    const shown: Route = { ...weighed, unlocks: way };
    expect(boughtOffer(world(), paying(true), '6/1334', '6/3108', traveller, shown)).not.toBeNull();
  });

  /* The user, 2026-12-10: the way through the door is the most direct, so it is the one shown. */
  it('carries the way through the pass door as the most direct way, the pass bought first', () => {
    const reader = { alternatives: true };
    const read = leg(world(), paying(true), '6/1334', '6/3108', dwarf([]), reader);
    // Positive control: the priced way goes round by the crack, refused until a harness is
    // collected, 513 moves with that fetch.
    expect(read.blocked).toBe(true);
    expect(read.unlocks?.needs).toEqual([expect.objectContaining({ id: 930 })]);
    expect(read.direct?.fewest).toBe(true);
    expect(read.direct?.needs).toEqual([{ id: 942, name: 'mine pass' }]);
    expect(read.direct?.steps.some((s) => s.from === '6/1567' && s.to === '6/1568')).toBe(true);
    expect(read.direct!.steps.length).toBeLessThan(read.unlocks!.steps.length);
    // Carrying the pass, the plan is that way and nothing is fetched.
    const held = leg(world(), paying(true), '6/1334', '6/3108', dwarf([942]), reader);
    expect(held.blocked).toBe(false);
    expect((held.direct ?? held).needs).toBeUndefined();
    expect((held.direct ?? held).steps.length).toBeLessThanOrEqual(read.direct!.steps.length);
  });

  it('offers nothing to a character carrying the pass, or one who cannot pay', () => {
    expect(offered(paying(true), dwarf([942]))).toBeNull();
    expect(offered(paying(false), dwarf([]))).toBeNull();
  });
});

const stockFile = path.resolve('resources/world/majormud.jsonl.gz');
const stock = fs.existsSync(stockFile) ? WorldGraph.load(stockFile) : null;

/* Ray, 2026-11-27: Soul (level 29 Paladin, 310 hit points, no picklocks) by the dread mystic. */
describe.skipIf(stock === null)('the Bank of Godfrey from the Shadow Fist Temple', () => {
  it('kills a dark monk for the black serpent key, where the raft is sold past the river', () => {
    const world = stock!;
    const soul: Traveller = {
      level: 29,
      strength: 143,
      own: { picklocks: 0, strength: 143 },
      keys: [],
      packKnown: true,
      hazard: (room) => {
        const damage = world.hazardOf(room, { level: 29 })?.damage;
        return damage === undefined ? null : damage / 310;
      }
    };
    const made = plan(planRealmOf(world), odds(WON), '9/930', '1/297', soul);
    expect(made.kind).toBe('plan');
    const acts = made.kind === 'plan' ? made.steps.filter((s) => s.kind !== 'walk') : [];
    expect(acts).toMatchObject([{ kind: 'kill', item: { id: 593, name: 'black serpent key' } }]);
  });
});

/*
 * Soul and Yang, 2026-12-28 and 29, both with 0 picklocks: `Key: 475 [or any
 * picklocks]` read as a door they could pick, so the way to Thrag fetched the
 * werewolf's key alone and stood at the first door (`The door is locked.`).
 */
describe('the way to Thrag and the guardian golem', () => {
  const file = path.resolve('resources/world/paradigm.jsonl.gz');
  const world = WorldGraph.load(file);
  const killed = (to: string, pickSkill: number): unknown[] => {
    const yang: Traveller = {
      level: 60,
      strength: 115,
      pickSkill,
      own: { picklocks: pickSkill, strength: 115 },
      keys: [],
      packKnown: true
    };
    const made = plan(planRealmOf(world), odds(WON), '1/2189', to, yang);
    return made.kind === 'plan'
      ? made.steps.flatMap((s) => (s.kind === 'kill' ? [s.item?.name] : []))
      : [made];
  };

  it("fetches the slave-master's key and the werewolf's with no picklocks", () => {
    const keys = ['green metal key', 'large iron key'];
    expect(killed('1/1810', 0).sort()).toEqual(keys);
    expect(killed('1/1797', 0).sort()).toEqual(keys);
  });

  it("fetches the werewolf's alone for a character that picks locks", () => {
    expect(killed('1/1810', 1)).toEqual(['large iron key']);
  });
});

/*
 * Ray, 2026-12-01: Yang (level 24 Mystic) in the Mystical Chambers at
 * PhoenixQuest rank 7, holding the rod. The golden egg is the necromancer's
 * in the Amethyst Cave, and the plan said the hunt had no way there.
 */
describe.skipIf(stock === null)("the golden egg from Morukai's chambers", () => {
  const world = stock!;
  const quest = world.quests().find((each) => each.name === 'PhoenixQuest')!;
  const step = quest.steps.find((each) => each.to === 8)!;
  const ids = (names: readonly string[]): number[] => names.map((name) => world.itemIdNamed(name)!);
  const yang = (keys: number[]): Traveller => ({
    level: 24,
    strength: 90,
    pickSkill: 0,
    keys,
    packKnown: true,
    counters: { sums: { [quest.id]: 7 }, complete: false }
  });
  const planned = (pack: number[]): ReturnType<WorldGraph['planStep']> =>
    world.planStep(quest, step, '9/1425', pack, yang(pack), odds(WON), [], yang(pack));

  // Mutant: the hunt's way read as a walk with what is held, so its keys refuse it.
  it('asks the gnomes for the potion and the fork before the hunt', () => {
    const made = planned(ids(['magical quartz rod']));
    expect(made.items.map((item) => [item.name, item.source])).toEqual([
      [
        'potion of levitation',
        {
          how: 'said',
          say: 'ask gnome alchemist potion',
          at: { room: '6/645', place: "Alchemist's Hut" }
        }
      ],
      [
        'titanium fork',
        {
          how: 'said',
          say: 'ask gnome inventor forks',
          at: { room: '6/644', place: 'Cluttered Workshop' }
        }
      ],
      [
        'golden egg',
        { how: 'kill', mob: 'necromancer', at: { room: '9/1431', place: 'Amethyst Cave' } }
      ]
    ]);
    expect(made.snags).toEqual([]);
    // Out to both gnomes, in to the cave, and back to Morukai holding the fork.
    expect(made.reachable).toBe(true);
    expect(made.moves).toBeGreaterThan(400);
  });

  it('lists the egg alone for a pack that holds both', () => {
    const made = planned(ids(['magical quartz rod', 'potion of levitation', 'titanium fork']));
    expect(made.items.map((item) => item.name)).toEqual(['golden egg']);
    expect(made.snags).toEqual([]);
  });
});

/*
 * Festus on the hosted client, 2026-12-11: a leg across the Albion asked the
 * raft counters three times over, a pair of sweeps of the realm each, 3.5 s of
 * a 6.4 s plan.
 */
describe.skipIf(graph === null)('the counters a leg across the river asks', () => {
  const rich = (): Traveller => ({ level: 61, strength: 200, wealth: 273_490_100 });
  const counting = () => {
    const asked: Traveller[] = [];
    const counted: WorldGraph = Object.create(graph!);
    counted.stockingPlaces = (items, from, to, traveller, taking) => {
      asked.push(traveller!);
      return graph!.stockingPlaces(items, from, to, traveller, taking);
    };
    return { asked, realm: planRealmOf(counted) };
  };

  it('asks once for one traveller, the refusal and the hazards read off the same answer', () => {
    const { asked, realm } = counting();
    const read = leg(realm, odds(WON), '14/1091', '14/2476', rich(), { alternatives: true });
    // Positive control: the way is the river's, refused until a raft is collected.
    expect(read.blocked).toBe(true);
    expect(read.reason).toContain('log raft');
    expect(asked).toHaveLength(1);
  });

  it('asks again for another traveller', () => {
    const { asked, realm } = counting();
    const steps = [step('14/1091', '14/2373')];
    const [first, second] = [rich(), rich()];
    const spell = graph!.byId('14/2373')!.spell!;
    expect(realm.stopperPlace(spell, '14/1091', steps, first)).not.toBeNull();
    realm.stopperCounters(spell, '14/1091', steps, first);
    expect(asked).toEqual([first]);
    realm.stopperPlace(spell, '14/1091', steps, second);
    expect(asked).toEqual([first, second]);
  });
});

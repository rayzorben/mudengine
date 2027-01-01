import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { WorldGraph } from '../WorldGraph';
import { leg } from '../navigation/plan';
import { planRealmOf } from '../navigation/realm';
import { cutAtLanding } from '../../../shared/randomLanding';
import { stopShort, stoppedBefore } from '../../../shared/stopShort';
import {
  crossedBriefly,
  hurtsUnstopped,
  hurtsWithout,
  roomsEntered,
  stopperHeld,
  stoppersAlong,
  type StopperRealm
} from '../navigation/stoppers';
import type { RouteOptions, Traveller } from '../Router';
import type { NavigationOracle } from '../../../shared/navigation';
import type { SpellHazard } from '../../../shared/world';

/* The Silver River's spell on gmud: 15 a tick, stopped by four boats. */
const RIVER: SpellHazard = { damage: 15, avoidedBy: [690, 691, 1181, 3609] };
/* The desert's: 13 a tick, stopped by the sunstone wristband or the waterskin's spell 711. */
const DESERT: SpellHazard = {
  damage: 13,
  reach: { damage: [{ fails: [1180], wards: [711] }] }
};
const RIVER_SPELL = 753;
const NAMES: Record<number, string> = {
  283: 'waterskin',
  690: 'log raft',
  691: 'wooden skiff',
  1180: 'sunstone wristband',
  1181: 'silverbark canoe'
};

const realm: StopperRealm = {
  roomSpell: (room) =>
    room.startsWith('river')
      ? { id: 753, name: 'river damage', hazard: RIVER }
      : room === 'pool'
        ? { id: 711, name: 'drowning', hazard: { damage: 5 } }
        : room === 'desert'
          ? { id: 683, name: 'desert spell', hazard: DESERT }
          : null,
  itemName: (item) => NAMES[item],
  itemsCasting: (spell) => (spell === 711 ? [{ id: 283 }] : []),
  sold: (item) => item === 283 || item === 690
};

describe('a spell with no figure', () => {
  /* The desert as Paradigm's export has it, its damage block left out; the Large Tomb's as the realm has it. */
  const hazards: Record<string, SpellHazard> = {
    heat: { unread: true, avoidedBySpell: [711] },
    tomb: { unread: true, avoidedBy: [339] }
  };
  const bare: StopperRealm = {
    ...realm,
    itemName: (item) => ({ ...NAMES, 339: 'golden battleaxe' })[item],
    roomSpell: (room) => {
      const hazard = hazards[room];
      return hazard === undefined ? null : { id: room.length, name: room, hazard };
    }
  };

  it('is asked of a party where a counter sells what stops it, and never otherwise', () => {
    expect(stoppersAlong(['heat'], bare)).toEqual([]);
    expect(stoppersAlong(['heat'], bare, true)).toEqual([
      {
        spell: 4,
        name: 'heat',
        items: [],
        ownItems: [{ id: 283, name: 'waterskin' }],
        optional: true
      }
    ]);
    expect(stoppersAlong(['tomb'], bare, true)).toEqual([]);
  });

  it('leaves a spell with a figure as it was', () => {
    expect(stoppersAlong(['river1', 'desert'], realm, true)).toEqual(
      stoppersAlong(['river1', 'desert'], realm)
    );
  });
});

/*
 * Soul with Use Wards off on the shipped realms (2026-12-27): the waterskin
 * bought for the desert was not counted, so each leg wanted another.
 */
describe('a ward item carried with Use Wards off', () => {
  const shipped = path.resolve('resources/world/paradigm.jsonl.gz');
  it.skipIf(!fs.existsSync(shipped))(
    'settles what the desert wants, and is not bought twice',
    () => {
      const world = WorldGraph.load(shipped);
      const desert = (keys: number[]) =>
        world
          .route('1/834', '12/1047', { level: 20, packKnown: true, keys })
          .hazards?.find(({ spell }) => spell === 'desert spell');
      expect(desert([])).toMatchObject({ damage: 13 });
      expect(hurtsWithout(desert([])!)).toBe(true);
      expect(desert([283])).toMatchObject({ damage: 13, wardHeld: true });
      expect(hurtsWithout(desert([283])!)).toBe(false);
    }
  );
});

/*
 * The Bridge's `jump west` lands in one of five Silver River rooms, and the
 * step's `to` is the goal beyond them: no raft was asked for, and the river
 * killed Cretin (2026-12-24).
 */
describe('a draw into rooms of one spell', () => {
  const landing = { spell: 923, name: 'bridge jump', map: 1, low: 2590, high: 2592 };
  const jump = { to: '3/797', scatter: { landing, rooms: 3, moves: 40 } };

  it('goes through the rooms it lands in, and names none where one is clear of the spell', () => {
    const river = (room: string) => (room.startsWith('1/259') ? 753 : undefined);
    const rooms = ['1/2590', '1/2591', '1/2592'];
    expect(roomsEntered([{ to: '1/178' }, jump], river)).toEqual(['1/178', ...rooms]);
    const clear = (room: string) => (room === '1/2591' ? undefined : river(room));
    expect(roomsEntered([{ to: '1/178' }, jump], clear)).toEqual(['1/178']);
  });

  const shipped = path.resolve('resources/world/paradigm.jsonl.gz');
  it.skipIf(!fs.existsSync(shipped))('wants a raft before the Bridge on the shipped realm', () => {
    const world = WorldGraph.load(shipped);
    const way = (keys: number[]) =>
      world.route('1/140', '3/797', { level: 39, packKnown: true, keys });
    const raft = world.itemIdNamed('log raft')!;
    const bare = way([]);
    // The control: this is the way that jumps.
    expect(bare.steps.at(-1)?.command).toBe('jump west');
    const hazard = bare.hazards?.find(({ spell }) => spell === 'river damage');
    expect(hazard).toMatchObject({ rooms: 5, first: { room: '1/2590' } });
    expect(hazard?.needs.map(({ id }) => id)).toContain(raft);
    expect(way([raft]).hazards ?? []).toEqual([]);
  });

  /*
   * Rayzor at level 24 in the White Marble Corridor (6/866): the jump's mark
   * came from a solve for nobody, who opens no door, and the walk on from the
   * river crosses a picklock-16 door (7/1262). Unmarked, `jump west` read as a
   * portal into the Fortress's 15/335 and eight other areas, with no river
   * room entered and no raft asked for (2026-12-26).
   */
  const stock = path.resolve('resources/world/majormud.jsonl.gz');
  let loaded: WorldGraph | null = null;
  const stockWorld = (): WorldGraph => (loaded ??= WorldGraph.load(stock));
  const rayzor = {
    level: 24,
    strength: 60,
    pickSkill: 60,
    own: { picklocks: 60, strength: 60 },
    wealth: 300_000,
    keys: [191, 283],
    packKnown: true
  };
  const oracle: NavigationOracle = {
    fight: () => ({ kind: 'win', survives: 1 }),
    affords: () => true
  };
  it.skipIf(!fs.existsSync(stock))(
    'marks the jump for a character who opens the doors past it',
    () => {
      const world = stockWorld();
      const route = world.route('6/866', '15/335', rayzor);
      const jump = route.steps.at(-1);
      // The control: the way that jumps.
      expect(jump).toMatchObject({ from: '1/180', command: 'jump west' });
      expect(jump?.scatter).toMatchObject({
        landing: { spell: 923, low: 2590, high: 2594 },
        rooms: 5
      });
      expect(route.hazards?.find(({ spell }) => spell === 'silver river')).toMatchObject({
        first: { room: '1/2590' }
      });
      const walked = leg(planRealmOf(world), oracle, '6/866', '15/335', rayzor);
      expect(walked.steps.at(-1)?.command).not.toBe('jump west');
    }
  );

  /*
   * The panel drew the jump straight into the room asked for, 29 steps from
   * the Halls of the Dead, with the river and 152 moves left to a line at the
   * foot (Rayzor on MajorBBS, 2026-12-31).
   */
  it.skipIf(!fs.existsSync(stock))('draws the way on from the river, and walks to the jump', () => {
    const world = stockWorld();
    const mage: Traveller = {
      ...rayzor,
      level: 25,
      pickSkill: 0,
      own: { picklocks: 0, strength: 60 },
      keys: [world.itemIdNamed('log raft')!],
      shareOfHealth: (points) => points / 195,
      // Lairs and rooms that wound, enough for the river to be the cheaper way.
      danger: (room) => (room.lair === undefined ? null : 0.3),
      hazard: (room) => (room.spell !== RIVER_SPELL && world.hazardOf(room)?.damage ? 0.5 : null)
    };
    const asked = (options: RouteOptions) =>
      leg(planRealmOf(world), oracle, '1/2189', '15/1051', mage, options);
    const walked = asked({});
    const jump = walked.steps.at(-1)!;
    // The control: this is the way that jumps, its last step going to the room asked for.
    expect(walked.steps).toHaveLength(29);
    expect(jump).toMatchObject({ command: 'jump west', to: '15/1051' });

    const read = asked({ alternatives: true, first: true, drawOn: true });
    const at = walked.steps.length - 1;
    expect(read.steps[at]).toMatchObject({ command: 'jump west', to: '1/2592' });
    expect(read.steps[at]?.name).toContain('Silver River');
    // Every step leaves the room the one before it reached, to the room asked for.
    for (const [index, step] of read.steps.entries())
      if (index > 0) expect(step.from).toBe(read.steps[index - 1]!.to);
    expect(read.steps.at(-1)?.to).toBe('15/1051');
    expect(read.steps.length - at).toBeGreaterThan(jump.scatter!.moves);
    // And a walk shorter than all of that is the most direct way, not hidden behind the 29.
    expect(read.direct?.steps.length).toBeGreaterThan(walked.steps.length);
    expect(read.direct?.steps.length).toBeLessThan(at + jump.scatter!.moves);

    // Pressed, it is the walk to the jump, whole or stopping before the room.
    expect(cutAtLanding(read).steps).toEqual(walked.steps);
    expect(cutAtLanding(stoppedBefore(read)).steps).toEqual(walked.steps);
    // Asked not to enter a room the jump can land in, the walk stops before the jump.
    const river = { ...read.steps[at]!.scatter!, aim: { room: '1/2594', name: 'River' } };
    const into = { ...read, steps: [...read.steps] };
    into.steps[at] = { ...read.steps[at]!, scatter: river };
    expect(cutAtLanding(stopShort(into, '1/2594')).steps).toEqual(walked.steps.slice(0, -1));
    // *Walk here* on a room past the landing goes there.
    const past = read.steps[at + 10]!;
    const short = cutAtLanding({ ...read, steps: read.steps.slice(0, at + 11) });
    expect(short.steps).toHaveLength(at + 1);
    expect(short.steps.at(-1)).toMatchObject({ to: past.to, scatter: { moves: 10 } });
  });

  /*
   * And no raft is sold this side of the river, so the leg was refused for it,
   * though a walk of 124 steps (253 against the jump's 237) enters no river
   * room. The plan walks that instead, and says why (2026-12-27).
   */
  it.skipIf(!fs.existsSync(stock))('walks the way round the river where no raft can be had', () => {
    const world = stockWorld();
    const walked = leg(planRealmOf(world), oracle, '6/866', '15/335', rayzor);
    expect(walked.blocked).toBe(false);
    expect(walked.steps).toHaveLength(124);
    const river = world
      .route('6/866', '15/335', rayzor)
      .hazards?.find(({ spell }) => spell === 'silver river');
    const spellOf = (room: string) => world.byId(room)?.spell;
    expect(
      roomsEntered(walked.steps, spellOf).filter((room) => spellOf(room) === river?.id)
    ).toEqual([]);
    expect(walked.roundSpell).toContain('silver river');
  });
});

/*
 * Rayzor and Yang on MajorBBS bought a raft at the Boat Launch for the one
 * Silver River room between the Pier and the Blue House (2027-01-01).
 */
describe('a river crossed in a few rooms', () => {
  const stock = path.resolve('resources/world/majormud.jsonl.gz');
  it.skipIf(!fs.existsSync(stock))('wants no raft from the Pier to the Blue House', () => {
    const world = WorldGraph.load(stock);
    const walked = (to: string, health: number | null, fullHealth?: number | null) =>
      leg(
        planRealmOf(world),
        { fight: () => ({ kind: 'win', survives: 1 }), affords: () => true },
        '1/1813',
        to,
        {
          level: 30,
          keys: [],
          packKnown: true,
          ...(fullHealth === undefined ? {} : { fullHealth }),
          shareOfHealth: (points) => (health === null ? null : points / health)
        }
      );
    const across = walked('15/947', 200);
    expect(across.blocked).toBe(false);
    expect(across.steps.map(({ to }) => to)).toContain('1/2342');
    expect(across.hazards).toMatchObject([{ spell: 'silver river', rooms: 1, needs: [] }]);
    // Bought as before where the river could take most of the health, where
    // that is unread, and where the walk stops in the river.
    const others = [walked('15/947', 20), walked('15/947', null), walked('1/2342', 200)];
    // A lap's legs price no hit, so the maximum is read: 20 wants the raft, 200 does not.
    expect(walked('15/947', 1e9, 200).blocked).toBe(false);
    for (const other of [...others, walked('15/947', 1e9, 20), walked('15/947', 1e9, null)]) {
      expect(other.blocked).toBe(true);
      expect(other.reason).toContain('log raft');
    }
  });

  it('is at most three rooms, none stopped in, of a spell that only hurts', () => {
    const spellOf = (room: string) => (room.startsWith('river') ? RIVER_SPELL : undefined);
    const brief = (rooms: string[], stays = ['bank'], hazard: SpellHazard = RIVER) =>
      crossedBriefly({ id: RIVER_SPELL, hazard }, rooms, stays, spellOf, (points) => points / 200);
    const three = ['river1', 'river2', 'river3', 'bank'];
    expect(brief(three)).toBe(true);
    expect(brief(['river0', ...three])).toBe(false);
    expect(brief(three, ['bank', 'river2'])).toBe(false);
    // A lap with two such legs, a stop between them.
    expect(brief([...three, ...three])).toBe(true);
    expect(brief(three, ['bank'], { ...RIVER, relocates: true })).toBe(false);
  });
});

describe('what a way wants carried against its rooms’ spells', () => {
  it('folds the rooms of one spell, names only the items the realm names, and skips a spell nothing stops', () => {
    const way = stoppersAlong(['dock', 'river1', 'river2', 'pool', 'river3'], realm);
    expect(way).toEqual([
      {
        spell: 753,
        name: 'river damage',
        items: [
          { id: 690, name: 'log raft' },
          { id: 691, name: 'wooden skiff' },
          { id: 1181, name: 'silverbark canoe' }
        ]
      }
    ]);
  });

  /*
   * Soul bought two waterskins for the saracen fortress and the walk then
   * refused: nothing sold the sunstone wristband (2026-11-30). The item whose
   * use casts the ward is a stopper too, and holding it settles the spell.
   */
  it('counts the item whose use casts the ward as this character’s own, never a member’s', () => {
    const [desert] = stoppersAlong(['desert'], realm);
    expect(desert?.items).toEqual([{ id: 1180, name: 'sunstone wristband' }]);
    expect(desert?.ownItems).toEqual([{ id: 283, name: 'waterskin' }]);
    expect(stopperHeld(desert!, [283])).toBe(true);
    const unwarded = stoppersAlong(['desert'], { ...realm, itemsCasting: () => [] });
    expect(unwarded[0]).toEqual({
      spell: 683,
      name: 'desert spell',
      items: [{ id: 1180, name: 'sunstone wristband' }],
      optional: true
    });
    expect(stopperHeld(unwarded[0]!, [283])).toBe(false);
  });

  it('is held by any one of them, and never by an unlisted pack', () => {
    const [river] = stoppersAlong(['river1'], realm);
    expect(stopperHeld(river!, [1181])).toBe(true);
    expect(stopperHeld(river!, [5])).toBe(false);
    expect(stopperHeld(river!, null)).toBe(false);
  });

  it('hurts without a stopper or a stated ward, and not with one', () => {
    expect(hurtsUnstopped(RIVER, [], [])).toBe(true);
    expect(hurtsUnstopped(RIVER, null, [])).toBe(true);
    expect(hurtsUnstopped(RIVER, [690], [])).toBe(false);
    expect(hurtsUnstopped({ avoidedBySpell: [3], damage: 15 }, [], [3])).toBe(false);
    // Only a stated figure: a chain the reader could not follow keeps its price.
    expect(hurtsUnstopped({ unread: true, avoidedBy: [1180] }, [], [])).toBe(false);
    expect(hurtsUnstopped({ summons: true }, [], [])).toBe(false);
  });
});

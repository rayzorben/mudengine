import { describe, expect, it } from 'vitest';

import { t } from '../../app/i18n';
import { EMPTY_CHARACTER, type CharacterState } from '../../../shared/character';
import { killShare } from '../../../shared/company';
import { DEFAULT_CONFIG } from '../../../shared/config';
import type { MobEntity } from '../../../shared/entities';
import type { HuntData, HuntLair } from '../../../shared/huntData';
import type { GatedGround, MeasuredRate } from '../../../shared/hunting';
import type { HuntLairReason } from '../../../shared/huntLair';
import type { HuntLoopResult, HuntPricedLair } from '../../../shared/huntLoop';
import { lairKey, loopKey } from '../../../shared/huntSpots';
import type { Loop } from '../../../shared/loops';
import type { MobRule } from '../../../shared/mobRules';
import type { RoomId, WorldRoom } from '../../../shared/world';
import type { HuntRating } from '../huntRater';
import { beneath, HuntSurvey, paidOver, type SurveyParts, type SurveyWorld } from '../huntSurvey';

/** A line of rooms on map 1, room `n` being `n` steps from room 0. */
const ROOMS = 12;
const id = (n: number): RoomId => `1/${n}`;
const room = (n: number): WorldRoom =>
  ({ map: 1, room: n, name: `Room ${n}`, exits: {} }) as WorldRoom;

const MONSTERS = [
  { n: 1, name: 'kobold' },
  { n: 2, name: 'orc' },
  { n: 3, name: 'priest' },
  { n: 4, name: 'lashworm' },
  { n: 5, name: 'gravedigger' }
];

const lair = (g: string, rooms: number[], mobs: number[], over: Partial<HuntLair> = {}): HuntLair =>
  ({ g, name: g, mobs, n: rooms.length, delay: 3, rs: rooms.map(id), ...over }) as HuntLair;

/** A lair as the simulator priced it: `exp` an hour at 60 lairs an hour, a 40 s fight and a 10 s rest. */
function priced(
  place: HuntLair,
  exp: number,
  over: { reason?: HuntLairReason; supply?: number } = {}
): HuntPricedLair {
  const rows = place.mobs.map((n) => ({
    mob: MONSTERS.find((monster) => monster.n === n)!,
    exp: 100,
    share: 1 / place.mobs.length,
    rtk: 3,
    dmg: { avg: 12 }
  }));
  const shape = { lair: place, rows, numMobs: 2, reason: over.reason ?? '', expPerHour: exp };
  const paced = {
    ...shape,
    lairsPerHour: 60,
    supply: over.supply ?? Number.POSITIVE_INFINITY,
    rtk: 3,
    cycle: 50,
    attackSecs: 40,
    restPerLair: 6,
    medPerLair: 4
  };
  return (exp > 0 || over.reason === 'deadly' ? paced : shape) as unknown as HuntPricedLair;
}

const KOBOLDS = lair('1-3-6', [3, 4, 5, 6], [1]);
const ORCS = lair('1-8-9', [8, 9], [2]);
const PRIESTS = lair('1-10-10', [10], [3]);
const BOSS = lair('npc-1-7', [7], [5], { via: 'resident', delay: 120 });
const ARENA = lair('seen-1-2', [2], [4], { via: 'seen', delay: 1 });

interface Fixture {
  /** What stands behind a level gate, as `GatedGrounds.around` would answer. */
  shut?: GatedGround[];
  lairs: HuntPricedLair[];
  loops?: HuntLoopResult[];
  laps?: Array<{ loop: Loop; rooms: number[] }>;
  rating?: HuntRating;
  state?: Partial<CharacterState>;
  rates?: Map<string, MeasuredRate>;
  rules?: MobRule[];
  speed?: number;
  scale?: number;
  share?: number;
  rated?: string[];
  unrated?: string[];
  afterTraining?: number[];
  killExp?: Record<string, number>;
}

function survey(fixture: Fixture): { survey: HuntSurvey; state: CharacterState } {
  const data = {
    monsters: MONSTERS,
    items: [],
    classes: [],
    races: [],
    lairs: fixture.lairs.map((r) => r.lair),
    loops: []
  };
  const rating: HuntRating = fixture.rating ?? {
    kind: 'rated',
    data: data as unknown as HuntData,
    evaluated: { lairs: fixture.lairs, loops: fixture.loops ?? [] },
    laps: (fixture.laps ?? []).map(({ loop, rooms }) => ({
      name: loop.name,
      file: '',
      lap: { rooms: rooms.map(id), steps: rooms.length },
      loop
    })),
    rated: fixture.rated ?? ['Festus'],
    unrated: fixture.unrated ?? []
  };
  const mob = (name: string): MobEntity =>
    ({
      name,
      // A priest costs evil points to attack.
      costly: name === 'priest' ? 'always' : 'never',
      coins: { runic: 0, platinum: 0, gold: 0, silver: 0, copper: name === 'kobold' ? 19 : 0 }
    }) as unknown as MobEntity;
  const namesIn = (at: WorldRoom): MobEntity[] =>
    fixture.lairs
      .filter((r) => r.lair.rs.includes(id(at.room)))
      .flatMap((r) => r.rows.map((row) => mob(row.mob.name)));
  const world: SurveyWorld = {
    size: ROOMS,
    byId: (at: RoomId) => {
      const n = Number(at.split('/')[1]);
      return n >= 0 && n < ROOMS ? room(n) : undefined;
    },
    lairEntities: namesIn,
    residentEntities: namesIn,
    buildMobEntity: (name: string) => mob(name)
  } as unknown as SurveyWorld;
  const base = structuredClone(EMPTY_CHARACTER);
  const state: CharacterState = {
    ...base,
    name: 'Festus',
    room: { ...base.room, map: 1, number: 0, name: 'Room 0' },
    progress: { ...base.progress, level: 30 },
    vitals: { ...base.vitals, hp: 300, hpMax: 300 },
    ...fixture.state
  };
  const parts: SurveyParts = {
    world,
    rater: { rated: () => rating },
    kills: { killExpFor: (name) => fixture.killExp?.[name] ?? null },
    config: () => ({
      hunting: DEFAULT_CONFIG.automation.hunting,
      combat: { ...DEFAULT_CONFIG.automation.combat, mobRules: fixture.rules ?? [] }
    }),
    family: () => 'greatermud',
    speed: () => fixture.speed ?? 1,
    rates: () => fixture.rates ?? new Map(),
    // As `Errands` answers it: every joined member is paid (`killShare`).
    pay: (as) => ({
      scale: fixture.scale ?? 1,
      monsters: 0,
      share: fixture.share ?? killShare(as)
    }),
    within: (from, steps) => {
      const at = Number(from.split('/')[1]);
      const reach = new Map<RoomId, number>();
      for (let n = 0; n < ROOMS; n += 1)
        if (Math.abs(n - at) <= steps) reach.set(id(n), Math.abs(n - at));
      return reach;
    },
    afterTraining: () =>
      fixture.afterTraining === undefined
        ? null
        : new Map(fixture.afterTraining.map((n) => [id(n), n])),
    shut: () => fixture.shut ?? [],
    player: () => ({ armourClass: 40, damageResist: 5, magicRes: 20, family: 'greatermud' })
  };
  return { survey: new HuntSurvey(parts), state };
}

const ask = (fixture: Fixture, over: Parameters<HuntSurvey['grounds']>[2] | object = {}) => {
  const made = survey(fixture);
  return made.survey.grounds(null, null, { as: made.state, ...over });
};

describe('the survey over what the simulator rated', () => {
  it('lists each rated place at the simulator’s figure, the best first, with a ring to walk', () => {
    const advice = ask({ lairs: [priced(ORCS, 20_000), priced(KOBOLDS, 50_000)] });
    expect(advice.refusal).toBeNull();
    expect(advice.pending).toBe(false);
    expect(advice.spots.map((spot) => [spot.key, spot.estimate.expPerHour])).toEqual([
      [lairKey(KOBOLDS.g), 50_000],
      [lairKey(ORCS.g), 20_000]
    ]);
    const [kobolds] = advice.spots;
    // With no refill bounding the hour, every room in reach is walked, nearest first.
    expect(kobolds?.walk.map((stop) => stop.id)).toEqual([id(3), id(4), id(5), id(6)]);
    expect(kobolds?.mobs).toEqual([{ name: 'kobold', experience: 100, perRound: 12 }]);
    expect(kobolds?.estimate).toMatchObject({
      roundsPerKill: 3,
      cycleSeconds: 60,
      combatSeconds: 40,
      restSeconds: 10,
      waitSeconds: 10,
      // Two kobolds a room carrying 10 copper each on the mean, sixty rooms an hour.
      copperPerHour: 1200
    });
    // GreaterMUD takes thirty seconds off a delay of three minutes.
    expect(kobolds?.respawnSeconds).toBe(150);
    expect(kobolds?.walk[0]?.respawnSeconds).toBe(150);
  });

  it('sizes the ring to the rooms the simulator’s hour clears', () => {
    // Four rooms refill 120 lairs an hour between them, and the hour clears 60: two rooms.
    const advice = ask({ lairs: [priced(KOBOLDS, 50_000, { supply: 120 })] });
    expect(advice.spots[0]?.walk.map((stop) => stop.id)).toEqual([id(3), id(4)]);
    expect(advice.spots[0]?.roomCount).toBe(4);
  });

  it('offers a room’s own monster and a room timed refilling as one room each', () => {
    const advice = ask({ lairs: [priced(BOSS, 9_000), priced(ARENA, 4_000)] });
    expect(advice.spots.map((spot) => [spot.key, spot.via, spot.walk.length])).toEqual([
      [lairKey(BOSS.g), 'resident', 1],
      [lairKey(ARENA.g), 'seen', 1]
    ]);
  });

  it('lays the realm’s speed and pay over the simulator’s hour', () => {
    const advice = ask({ lairs: [priced(KOBOLDS, 50_000)], speed: 5, scale: 2 });
    expect(advice.spots[0]?.estimate).toMatchObject({
      expPerHour: 500_000,
      cycleSeconds: 12,
      combatSeconds: 8
    });
    expect(advice.assumptions.constants.speed).toBe(5);
    // A monster a solo kill has priced is taken at that figure over the scale.
    const learned = ask({ lairs: [priced(KOBOLDS, 50_000)], scale: 2, killExp: { kobold: 150 } });
    expect(learned.spots[0]?.estimate.expPerHour).toBe(75_000);
  });

  it('runs a rated shelf loop as its spot, its lap’s lair rooms from the nearest', () => {
    const kobolds = priced(KOBOLDS, 50_000);
    const loop: Loop = { name: 'Warren', stops: [{ room: 'Room 6 1/6' }, { room: 'Room 3 1/3' }] };
    const lap = {
      loop: { name: 'Warren', file: '', steps: 8, groups: { [KOBOLDS.g]: 4 } },
      blocked: null,
      parts: [{ r: kobolds, lair: KOBOLDS, n: 4, refill: 150, classes: [] }],
      expPerHour: 80_000,
      lap: 240,
      walk: 0.1,
      attack: 0.7,
      rest: 0.15,
      mana: 0.05,
      expPerLap: 5_333,
      lairsPerLap: 4,
      hpLost: 0,
      deathsPerHour: 0
    } as unknown as HuntLoopResult;
    const advice = ask({
      lairs: [kobolds],
      loops: [lap],
      laps: [{ loop, rooms: [6, 5, 4, 3, 2, 3, 4, 5] }]
    });
    expect(advice.spots.map((spot) => spot.key)).toEqual([loopKey('Warren'), lairKey(KOBOLDS.g)]);
    const [warren] = advice.spots;
    expect(warren?.loop).toBe(loop);
    expect(warren?.via).toBe('loop');
    // The lap's order, started at the lair room nearest the character.
    expect(warren?.walk.map((stop) => stop.id)).toEqual([id(3), id(6), id(5), id(4)]);
    expect(warren?.estimate).toMatchObject({
      expPerHour: 80_000,
      cycleSeconds: 60,
      combatSeconds: 42,
      restSeconds: 12
    });
  });

  it('leaves out a loop with no planned lap, and one that walks a place out of reach', () => {
    const kobolds = priced(KOBOLDS, 50_000);
    const lap = (name: string, g: string): HuntLoopResult =>
      ({
        loop: { name, file: '', steps: 8, groups: { [g]: 2 } },
        blocked: null,
        parts: [],
        expPerHour: 0
      }) as unknown as HuntLoopResult;
    const loop: Loop = { name: 'Far', stops: [] };
    const advice = ask({
      lairs: [kobolds],
      loops: [lap('Unplanned', KOBOLDS.g), lap('Far', '9-1-2')],
      laps: [{ loop, rooms: [3] }]
    });
    // The control: the place itself is listed.
    expect(advice.spots.map((spot) => spot.key)).toEqual([lairKey(KOBOLDS.g)]);
  });

  /* Both loops fight the same place, which is in reach; one lap goes between its rooms by a room that is not. */
  it('leaves out a loop whose lap crosses a room the character cannot walk to', () => {
    const kobolds = priced(KOBOLDS, 50_000);
    const lap = (name: string): HuntLoopResult =>
      ({
        loop: { name, file: '', steps: 8, groups: { [KOBOLDS.g]: 4 } },
        blocked: null,
        parts: [{ r: kobolds, lair: KOBOLDS, n: 4, refill: 150, classes: [] }],
        expPerHour: 80_000,
        lap: 240,
        walk: 0.1,
        attack: 0.7,
        rest: 0.15,
        mana: 0.05,
        lairsPerLap: 4
      }) as unknown as HuntLoopResult;
    const loop = (name: string): Loop => ({ name, stops: [{ room: 'Room 6 1/6' }] });
    const advice = ask({
      lairs: [kobolds],
      loops: [lap('Round'), lap('Through')],
      laps: [
        { loop: loop('Round'), rooms: [6, 5, 4, 3, 4, 5] },
        // Room 20 is on no way the character has.
        { loop: loop('Through'), rooms: [6, 5, 4, 3, 20, 5] }
      ]
    });
    expect(advice.spots.map((spot) => spot.key)).toEqual([loopKey('Round'), lairKey(KOBOLDS.g)]);
  });
});

describe('what the survey leaves out', () => {
  it('counts a deadly place, a dangerous one, an evil one, one left alone and one training shuts', () => {
    const rules = [{ mob: 'lashworm', treat: 'escape' }] as MobRule[];
    const advice = ask({
      lairs: [
        priced(KOBOLDS, 50_000),
        priced(ORCS, 0, { reason: 'deadly' }),
        priced(BOSS, 0, { reason: 'too dangerous' }),
        priced(PRIESTS, 30_000),
        priced(ARENA, 4_000),
        priced(lair('1-11-11', [11], [1]), 7_000)
      ],
      rules,
      // The level ready shuts everything past room 10.
      afterTraining: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]
    });
    // The control: the plain place is listed, and only it.
    expect(advice.spots.map((spot) => spot.key)).toEqual([lairKey(KOBOLDS.g)]);
    expect(advice.excluded).toMatchObject({
      unsurvivable: 1,
      dangerous: 1,
      evil: 1,
      leftAlone: 1,
      gated: 1,
      unsimulated: 0
    });
  });

  it('keeps a place training would shut where it is asked to, and marks it', () => {
    const far = lair('1-11-11', [11], [1]);
    const advice = ask({ lairs: [priced(far, 7_000)], afterTraining: [0, 1, 2] }, { gated: true });
    expect(advice.spots[0]).toMatchObject({ key: lairKey(far.g), closesWithTraining: true });
    expect(advice.excluded.gated).toBe(0);
  });

  it('lists the grounds behind a level gate unless the ask leaves them out', () => {
    const shut: GatedGround[] = [
      { key: 'resident:9', mobs: ['lich'], experience: 9_000, roomCount: 1, steps: 40, level: 30 }
    ];
    const fixture = { lairs: [priced(ORCS, 20_000)], shut };
    const listed = ask(fixture);
    expect(listed.gated).toEqual(shut);
    const without = ask(fixture, { gatedGrounds: false });
    expect(without.gated).toEqual([]);
    // Everything else is the same answer.
    expect({ ...without, gated: shut }).toEqual(listed);
  });

  it('lists a place the character cannot hurt with no rate', () => {
    const advice = ask({ lairs: [priced(KOBOLDS, 0, { reason: 'immune' }), priced(ORCS, 20_000)] });
    expect(advice.spots.map((spot) => [spot.key, spot.estimate.expPerHour])).toEqual([
      [lairKey(ORCS.g), 20_000],
      [lairKey(KOBOLDS.g), null]
    ]);
  });

  it('answers pending with no spots and no refusal while the simulator rates', () => {
    const advice = ask({ lairs: [], rating: { kind: 'pending' } });
    expect(advice).toMatchObject({ pending: true, refusal: null, spots: [] });
    expect(advice.excluded.unsimulated).toBe(1);
  });

  it('says why where no rating can be made', () => {
    expect(ask({ lairs: [], rating: { kind: 'none', why: 'old-world' } }).refusal).toBe(
      t('session.hunt.unrated.oldWorld')
    );
    expect(ask({ lairs: [], rating: { kind: 'none', why: 'sheet-unread' } }).refusal).toBe(
      t('session.hunt.unrated.sheetUnread')
    );
    expect(ask({ lairs: [], rating: { kind: 'none', why: 'failed' } }).refusal).toBe(
      t('session.hunt.unrated.failed')
    );
  });
});

describe('what play taught, laid over the rating', () => {
  it('ranks a hunted place on what it paid and paces the rest by the gap', () => {
    const rate: MeasuredRate = { perHour: 40_000, minutes: 30, level: 30, at: Date.now() };
    const advice = ask({
      lairs: [priced(KOBOLDS, 50_000), priced(ORCS, 20_000)],
      rates: new Map([[lairKey(ORCS.g), rate]])
    });
    const orcs = advice.spots.find((spot) => spot.key === lairKey(ORCS.g));
    const kobolds = advice.spots.find((spot) => spot.key === lairKey(KOBOLDS.g));
    expect(orcs?.estimate).toMatchObject({ measured: { perHour: 40_000 }, modelPerHour: 20_000 });
    // Twice the simulator's figure where it was hunted, so twice elsewhere.
    expect(advice.pace).toBe(2);
    expect(kobolds?.estimate).toMatchObject({
      expPerHour: 100_000,
      modelPerHour: 50_000,
      scaledBy: 'pace'
    });
    expect(advice.spots[0]?.key).toBe(lairKey(KOBOLDS.g));
  });

  /*
   * The simulator reports one rated member's part of what the rated earn
   * together, and the server pays each kill out among every member there.
   * With P the rated party's exp an hour, R rated and S paid, the simulator
   * says P / R and this character earns P / S.
   */
  describe('this character’s exp an hour in a party', () => {
    const base = structuredClone(EMPTY_CHARACTER);
    const member = (name: string) => ({ ...base.party.members[0], name, invited: false });
    /** The kobolds at `figure` from the simulator, for a party of these joined members. */
    const mine = (figure: number, rated: string[], joined: string[], here: string[] = joined) => {
      const made = survey({
        lairs: [priced(KOBOLDS, figure)],
        rated: ['Festus', ...rated],
        unrated: joined.filter((name) => !rated.includes(name)),
        state: {
          party: { ...base.party, members: joined.map(member) },
          room: {
            ...base.room,
            map: 1,
            number: 0,
            name: 'Room 0',
            occupants: here.map((name) => ({ kind: 'player', name }))
          }
        } as Partial<CharacterState>
      });
      const advice = made.survey.grounds(null, null, { as: made.state });
      return advice.spots[0]?.estimate.expPerHour;
    };

    it('is the simulator’s figure alone', () => {
      // P = 30,000, R = 1, S = 1.
      expect(mine(30_000, [], [])).toBe(30_000);
    });

    it('is the simulator’s figure where every member is rated', () => {
      // Festus and Soul earn P = 60,000 together; the simulator says 60,000 / 2, and two are paid.
      expect(mine(30_000, ['Soul'], ['Soul'])).toBe(30_000);
    });

    it('is cut by a member with no saved character, who is paid and deals nothing', () => {
      // Festus alone earns P = 30,000 (R = 1); Yang is paid too (S = 2): 30,000 / 2.
      expect(mine(30_000, [], ['Yang'])).toBe(15_000);
      // Festus and Soul earn P = 60,000 (R = 2); three are paid: 60,000 / 3.
      expect(mine(30_000, ['Soul'], ['Soul', 'Yang'])).toBe(20_000);
    });

    it('counts a joined member standing elsewhere as it will fight at the spot', () => {
      // Soul has joined and is a room behind: it follows the leader to the spot, fights there and is paid there.
      expect(mine(30_000, ['Soul'], ['Soul'], [])).toBe(30_000);
    });

    it('never pays this character more than its part of what the rated earn', () => {
      // A rating made for two while one is paid: not 60,000.
      const made = survey({
        lairs: [priced(KOBOLDS, 30_000)],
        rated: ['Festus', 'Soul'],
        share: 1
      });
      const advice = made.survey.grounds(null, null, { as: made.state });
      expect(advice.spots[0]?.estimate.expPerHour).toBe(30_000);
    });
  });

  it('gives a party member with no saved character its share and none of the damage', () => {
    const base = structuredClone(EMPTY_CHARACTER);
    const member = (name: string) => ({ ...base.party.members[0], name, invited: false });
    const advice = ask({
      // Rated for Festus and Soul together: each of the two rated takes 30,000.
      lairs: [priced(KOBOLDS, 30_000)],
      share: 3,
      rated: ['Festus', 'Soul'],
      unrated: ['Yang'],
      state: {
        party: { ...base.party, members: [member('Soul'), member('Yang')] }
      } as Partial<CharacterState>
    });
    // The whole party's 60,000 split three ways.
    expect(advice.spots[0]?.estimate.expPerHour).toBe(20_000);
    expect(advice.assumptions.party).toEqual({ rated: ['Soul'], unrated: ['Yang'] });
    expect(advice.spots[0]?.mobs[0]?.experience).toBe(33);
  });
});

describe('the figures the survey shares', () => {
  it('weighs what the realm pays by each monster’s part of the exp', () => {
    const kills = { killExpFor: (name: string) => (name === 'orc' ? 300 : null) };
    const rows = [
      { name: 'orc', exp: 100, weight: 0.5 },
      { name: 'kobold', exp: 100, weight: 0.5 }
    ];
    // The orc at its learned 300, the kobold at twice the database: 250 over 100.
    expect(paidOver(rows, kills, 2)).toBe(2.5);
    expect(paidOver([], kills, 2)).toBe(2);
  });

  it('calls a room beneath a character only where every blow on bare skin is priced', () => {
    const naked = new Map<string, number | null>([
      ['rat', 1],
      ['bear', null]
    ]);
    const rat = [{ name: 'rat', rtk: 2 }];
    expect(beneath(rat, naked, 2, 300, 0.05)).toBe(true);
    expect(beneath(rat, naked, 2, 60, 0.05)).toBe(false);
    expect(beneath(rat, naked, 2, null, 0.05)).toBe(false);
    expect(beneath([...rat, { name: 'bear', rtk: 2 }], naked, 2, 300, 0.05)).toBe(false);
  });
});

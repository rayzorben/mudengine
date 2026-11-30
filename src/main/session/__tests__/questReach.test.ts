import { describe, expect, it } from 'vitest';

import { QuestReach, reachAll, reachLegs, stepRooms } from '../questReach';
import {
  openingLevel,
  type LegWithin,
  type PlanReach,
  type ReachBase
} from '../../world/reachLegs';
import type { SafetyDecision } from '../../../shared/automation';
import { EMPTY_CHARACTER, type CharacterState } from '../../../shared/character';
import { DEFAULT_INTERNAL } from '../../../shared/internal';
import { t } from '../../app/i18n';
import type { Quest, QuestStep } from '../../../shared/quests';
import type { Route, RoomId } from '../../../shared/world';

const step = (part: Partial<QuestStep>): QuestStep => ({
  block: 1,
  say: [],
  needs: [],
  takes: [],
  gives: [],
  ...part
});

/**
 * A realm of level walls: each room opens at the level named, and a second
 * wall may stand behind the first, as MerchantCaptain's crate lies past a 40
 * and a 60 on the ways a level 13 character tries first. Planned as the route
 * worker plans a batch (`planReachLegs`): `openingLevel` over each room.
 */
function walls(open: Record<string, number[]>): { plan: PlanReach; asked: number } {
  const router = {
    asked: 0,
    plan: (base: ReachBase, rooms: readonly RoomId[]) =>
      Promise.resolve(
        rooms.map((room) => openingLevel(legWithin, base.from, room, base.traveller, 3, 1000))
      )
  };
  const legWithin: LegWithin = (_from, to, traveller) => {
    router.asked += 1;
    const next = (open[to] ?? []).find((level) => level > (traveller.level ?? 0));
    if (next === undefined) return { steps: [], cost: 1, blocked: false };
    return {
      steps: [],
      cost: 0,
      blocked: true,
      blocks: [
        { kind: 'level', at: '1/1', to, name: to, level: traveller.level ?? null, minLevel: next }
      ]
    } as Route;
  };
  return router;
}

/** Every room answered `opening`, and the rooms and bases it was asked for. */
function answering(opening: 'spent' | null) {
  const asked: RoomId[] = [];
  const bases: ReachBase[] = [];
  const plan: PlanReach = (base, rooms) => {
    asked.push(...rooms);
    bases.push(base);
    return Promise.resolve(rooms.map(() => opening));
  };
  return { plan, asked, bases };
}

const pace = (superseded = false) => ({
  superseded: () => superseded,
  spent: () => undefined
});

const base = (level: number): ReachBase => ({
  from: '1/1' as RoomId,
  traveller: { level },
  health: null,
  purse: { charm: null, wealth: null, banks: [] }
});

const run = (router: { plan: PlanReach }, quest: Quest, level: number) =>
  reachAll(
    router.plan,
    reachLegs(
      quest,
      quest.steps.map((each) => ({ rank: each.to ?? 0, acts: [each] }))
    ),
    base(level),
    pace()
  );

describe('the level the way to a quest step opens at', () => {
  // DaoLordQuest rank 11: the Dao Lord's plane is a portal gated on level 20.
  const dao: Quest = {
    id: 134,
    name: 'DaoLordQuest',
    steps: [step({ block: 2688, from: 10, to: 11, kill: 'Dao Lord', room: '12/2251' })]
  };

  it('says the portal’s level for a level 13 character', async () => {
    expect(await run(walls({ '12/2251': [20] }), dao, 13)).toEqual({
      134: { rank: 11, level: 20 }
    });
  });

  it('says nothing once the character is past it', async () => {
    expect(await run(walls({ '12/2251': [20] }), dao, 20)).toEqual({});
  });

  it('climbs a second wall behind the first, and stops at the tries', async () => {
    const crate: Quest = {
      id: 211,
      name: 'MerchantCaptain',
      steps: [
        step({
          block: 5455,
          from: 1,
          to: 2,
          takes: [{ id: 3730 }],
          sources: [{ id: 3730, from: [{ k: 'said', room: '14/6256' } as never] }]
        })
      ]
    };
    expect(await run(walls({ '14/6256': [40, 60] }), crate, 13)).toEqual({
      211: { rank: 2, level: 60 }
    });
    const router = walls({ '14/6256': [40, 60, 70, 80] });
    expect(await run(router, crate, 13)).toEqual({ 211: { rank: 2, level: 70 } });
    expect(router.asked).toBe(3);
  });

  it('never waits on a rank one of whose alternatives it could not route', async () => {
    const two: Quest = {
      id: 9,
      name: 'Two',
      steps: [step({ block: 1, to: 1, room: '2/2' }), step({ block: 2, to: 1, who: 'nobody' })]
    };
    const legs = reachLegs(two, [{ rank: 1, acts: two.steps }]);
    expect(await reachAll(walls({ '2/2': [50] }).plan, legs, base(1), pace())).toEqual({});
  });

  it('answers nothing for an ask a later one replaced', async () => {
    const legs = reachLegs(dao, [{ rank: 11, acts: dao.steps }]);
    expect(await reachAll(walls({}).plan, legs, base(1), pace(true))).toBeNull();
  });
});

describe('the rooms a step wants', () => {
  it('takes the step’s room and where a script hands over what it takes', () => {
    const found = stepRooms(
      step({
        room: '14/310',
        takes: [{ id: 3731 }],
        sources: [
          { id: 3731, from: [{ k: 'asked', room: '14/759' } as never] },
          { id: 999, from: [{ k: 'asked', room: '1/1' } as never] }
        ]
      })
    );
    expect(found).toEqual(['14/310', '14/759']);
  });
});

describe('the quest book’s ask', () => {
  const dao: Quest = {
    id: 134,
    name: 'DaoLordQuest',
    steps: [step({ block: 2688, to: 1, kill: 'Dao Lord', room: '12/2251' })]
  };
  const at = (room: { map: number | null; number: number | null }): CharacterState => ({
    ...EMPTY_CHARACTER,
    room: { ...EMPTY_CHARACTER.room, ...room },
    progress: { ...EMPTY_CHARACTER.progress, level: 13 }
  });
  const realm = { quests: () => [dao] };
  const portal = walls({ '12/2251': [20] }).plan;
  const reach = (state: CharacterState, world = true) =>
    new QuestReach({
      world: () => (world ? realm : undefined),
      health: () => null,
      state: () => state,
      watched: () => ({}),
      traveller: (now) => ({ level: now.progress.level }),
      decided: () => undefined,
      reachKey: () => ''
    });

  it('answers the portal’s level from where the character stands', async () => {
    expect(await reach(at({ map: 12, number: 2250 })).ask({}, portal)).toEqual({
      134: { rank: 1, level: 20 }
    });
  });

  it('answers unknown with no realm or nowhere placed', async () => {
    expect(await reach(at({ map: 12, number: 2250 }), false).ask({}, portal)).toBeNull();
    expect(await reach(at({ map: null, number: null })).ask({}, portal)).toBeNull();
  });

  it('answers a superseded ask with the later one’s walls, never with none', async () => {
    const one = reach(at({ map: 12, number: 2250 }));
    const first = one.ask({}, portal);
    const second = one.ask({}, portal);
    // Positive control: the later ask lands with the wall.
    expect(await second).toEqual({ 134: { rank: 1, level: 20 } });
    expect(await first).toEqual({ 134: { rank: 1, level: 20 } });
  });

  it('stops a run whose realm is put down under it', async () => {
    let held: { quests(): Quest[] } | undefined = realm;
    const { plan, asked } = answering(null);
    const gone = new QuestReach({
      world: () => held,
      health: () => null,
      state: () => at({ map: 12, number: 2250 }),
      watched: () => ({}),
      traveller: (now) => ({ level: now.progress.level }),
      decided: () => undefined,
      // Moved by each run, so the second ask routes rather than answering from the first.
      reachKey: () => `${asked.length}`
    });
    // Positive control: the same ask routes the portal while the realm stands.
    expect(await gone.ask({}, plan)).toEqual({});
    expect(asked).toEqual(['12/2251']);
    const running = gone.ask({}, plan);
    held = undefined;
    expect(await running).toBeNull();
    expect(asked).toEqual(['12/2251']);
  });

  /*
   * The level being tried is the traveller's, and the lair and spell prices
   * are the character's of now: they also made a leg through the scatter
   * mazes hold the host's socket thread for a minute (2026-10-29 UTC).
   */
  it('routes without the risk of the character as they stand', async () => {
    const { plan, bases } = answering(null);
    const priced = new QuestReach({
      world: () => realm,
      health: () => 40,
      state: () => at({ map: 12, number: 2250 }),
      watched: () => ({}),
      traveller: (now) => ({
        level: now.progress.level,
        keys: [7],
        danger: () => 0.5,
        runDeath: () => 0.1,
        lairDamage: () => 30,
        hazard: () => 0.2
      }),
      decided: () => undefined,
      reachKey: () => ''
    });
    expect(await priced.ask({}, plan)).toEqual({});
    expect(bases.map(({ traveller, health }) => ({ traveller, health }))).toEqual([
      { traveller: { level: 13, keys: [7] }, health: 40 }
    ]);
  });

  /*
   * A leg past its time on the thread is given up and recorded (2026-10-29 UTC:
   * a minute a leg was a dead link for every character on the process). The
   * card asks again on every counter read, so the same quests are recorded once.
   */
  it('leaves a rank unknown, on record once, where its way took too long to plan', async () => {
    const recorded: SafetyDecision[] = [];
    let key = 'busy thread';
    const slow = new QuestReach({
      world: () => realm,
      health: () => null,
      state: () => at({ map: 12, number: 2250 }),
      watched: () => ({}),
      traveller: (now) => ({ level: now.progress.level }),
      decided: (decision) => recorded.push(decision),
      reachKey: () => key
    });
    // Positive control: the same realm answers the portal's level when routed.
    expect(await reach(at({ map: 12, number: 2250 })).ask({}, portal)).toEqual({
      134: { rank: 1, level: 20 }
    });
    const gaveUp = {
      action: 'quest level',
      acted: false,
      refused: t('automation.quests.reachSpent', {
        quests: 'DaoLordQuest',
        seconds: DEFAULT_INTERNAL.tuning.world.questReachLegMs / 1000
      })
    };
    expect(await slow.ask({}, answering('spent').plan)).toEqual({});
    expect(recorded).toMatchObject([gaveUp]);
    expect(await slow.ask({}, answering('spent').plan)).toEqual({});
    expect(recorded).toHaveLength(1);
    // Routed, then given up again: that is a second record.
    expect(await slow.ask({}, portal)).toEqual({ 134: { rank: 1, level: 20 } });
    key = 'busy again';
    expect(await slow.ask({}, answering('spent').plan)).toEqual({});
    expect(recorded).toMatchObject([gaveUp, gaveUp]);
  });

  it('answers again from what it worked out while nothing it reads has changed', async () => {
    const router = walls({ '12/2251': [20] });
    let key = 'gold for no tolls';
    const kept = new QuestReach({
      world: () => realm,
      health: () => null,
      state: () => at({ map: 12, number: 2250 }),
      watched: () => ({}),
      traveller: (now) => ({ level: now.progress.level }),
      decided: () => undefined,
      reachKey: () => key
    });
    expect(await kept.ask({}, router.plan)).toEqual({ 134: { rank: 1, level: 20 } });
    const routed = router.asked;
    expect(routed).toBeGreaterThan(0);
    expect(await kept.ask({}, router.plan)).toEqual({ 134: { rank: 1, level: 20 } });
    expect(router.asked).toBe(routed);
    key = 'gold for one toll';
    expect(await kept.ask({}, router.plan)).toEqual({ 134: { rank: 1, level: 20 } });
    expect(router.asked).toBeGreaterThan(routed);
  });
});

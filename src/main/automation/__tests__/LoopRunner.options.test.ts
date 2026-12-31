/**
 * LoopRunner: a stop's own options (issue 11) — Stop Before Entering, Rest Up
 * Here, Don't Rest Here, Don't Attack Here, the loop's avoided rooms, and the
 * arrival hand-off. Helpers and hooks: `LoopRunner.harness.ts`.
 */
import { describe, expect, it, vi } from 'vitest';
import { t } from '../../app/i18n';
import { LoopRunner } from '../LoopRunner';
import type { CharacterState } from '../../../shared/character';
import { DEFAULT_CONFIG } from '../../../shared/config';
import type { Loop, LoopStop } from '../../../shared/loops';
import type { RoomId, Route } from '../../../shared/world';
import { planner, reachNext, state, useLoopRunnerHarness } from './LoopRunner.harness';
import { asUnderway } from '../../../shared/underway';

useLoopRunnerHarness();

const loop2: Loop = { name: 'Two', stops: [{ room: 'Arena' }, { room: 'Road' }] };

const twoSteps = (name: string): Route => ({
  steps: [
    {
      from: '1/1',
      to: '1/2',
      direction: 'n',
      command: 'n',
      name: 'Hall',
      requirement: null,
      dark: false
    },
    { from: '1/2', to: '1/10', direction: 'e', command: 'e', name, requirement: null, dark: false }
  ],
  cost: 2,
  blocked: false
});

const hurt = state({ vitals: { ...state().vitals, hp: 10, hpMax: 100 } });
const whole = state({ vitals: { ...state().vitals, hp: 100, hpMax: 100 } });

describe('a stop that says stop before entering', () => {
  const sandbar: Loop = {
    name: 'Sandbar',
    stops: [{ room: 'Arena', stopBefore: true }, { room: 'Road' }]
  };

  it('walks to the room before it, stops there, and walks in on Resume', () => {
    const routes: Route[] = [];
    const { planner: p } = planner({
      routeTo: (stop) => twoSteps(stop.name),
      walk: (r) => {
        routes.push(r);
        return null;
      }
    });
    const runner = new LoopRunner(p, {});
    runner.start(sandbar, state());
    expect(routes.at(-1)?.steps.map((step) => step.to)).toEqual(['1/2']);
    runner.onWalkEnded(true, null, state());
    expect(runner.progress.status).toBe('stopped');
    runner.resume(state(), 'player');
    expect(routes.at(-1)?.steps.map((step) => step.to)).toEqual(['1/2', '1/10']);
  });

  it('takes a command that lands at random, which is no step into the room', () => {
    const routes: Route[] = [];
    const landing = { spell: 923, name: 'bridge jump', map: 1, low: 2590, high: 2594 };
    const { planner: p } = planner({
      routeTo: (stop) => {
        const way = twoSteps(stop.name);
        const [first, last] = way.steps;
        return { ...way, steps: [first!, { ...last!, scatter: { landing, rooms: 5, moves: 73 } }] };
      },
      walk: (r) => {
        routes.push(r);
        return null;
      }
    });
    const runner = new LoopRunner(p, {});
    runner.start(sandbar, state());
    expect(routes.at(-1)).toMatchObject({ stopsBefore: '1/10' });
    expect(routes.at(-1)?.steps.map((step) => step.to)).toEqual(['1/2', '1/10']);
  });

  it('stops at once when it already stands one step away', () => {
    const { planner: p, walked } = planner();
    const runner = new LoopRunner(p, {});
    runner.start(sandbar, state());
    expect(walked).toEqual([]);
    expect(runner.progress.status).toBe('stopped');
  });
});

describe('a stop that says rest up here', () => {
  const camp: Loop = { name: 'Camp', stops: [{ room: 'Arena', rest: 'full' }, { room: 'Road' }] };

  it('holds the dwell and asks for a rest to full where no Rest To line is set', () => {
    const { planner: p, walked } = planner();
    const runner = new LoopRunner(p, {});
    runner.configure({ ...DEFAULT_CONFIG.automation.health, restTo: 0 });
    runner.start(camp, state());
    runner.onWalkEnded(true, null, hurt);
    expect(runner.restUpWait()).toEqual({ name: 'Arena', wait: { health: 1, mana: 1 } });
    vi.advanceTimersByTime(60_000);
    runner.onCharacter(hurt);
    expect(walked).toEqual(['Arena']);
    runner.onCharacter(whole);
    expect(runner.restUpWait()).toBeNull();
    vi.advanceTimersByTime(3_000);
    runner.onCharacter(whole);
    expect(walked).toEqual(['Arena', 'Road']);
  });

  const vitals = (hp: number, mana: number): CharacterState =>
    state({ vitals: { ...state().vitals, hp, hpMax: 100, mana, manaMax: 100 } });

  /* The user, 2026-12-24: the rest goes to Rest To HP % and Rest To Mana %, not to full. */
  it('walks on once health and mana are both at their lines', () => {
    const { planner: p, walked } = planner();
    const runner = new LoopRunner(p, {});
    const { health } = DEFAULT_CONFIG.automation;
    runner.configure({ ...health, restBelow: 0.3, restTo: 0.9, restToMana: 0.77 });
    runner.start(camp, state());
    runner.onWalkEnded(true, null, vitals(50, 50));
    expect(runner.restUpWait()).toEqual({ name: 'Arena', wait: { health: 0.9, mana: 0.77 } });
    vi.advanceTimersByTime(60_000);
    // Positive control: one vital at its line and the other short still holds the lap.
    runner.onCharacter(vitals(90, 76));
    runner.onCharacter(vitals(89, 77));
    expect(walked).toEqual(['Arena']);
    runner.onCharacter(vitals(90, 77));
    expect(runner.restUpWait()).toBeNull();
    vi.advanceTimersByTime(3_000);
    runner.onCharacter(vitals(90, 77));
    expect(walked).toEqual(['Arena', 'Road']);
  });
});

describe("a stop's rooms the lap treats apart", () => {
  const options: Loop = {
    name: 'Options',
    stops: [{ room: 'Arena', rest: 'never', attack: false }, { room: 'Road' }],
    avoid: ['Road']
  };

  it('never rests or opens a fight in its room, and routes round its avoided rooms', () => {
    let here: RoomId = '1/10';
    const avoided: ReadonlySet<RoomId>[] = [];
    const { planner: p } = planner({
      hereNow: () => here,
      routeTo: (stop, _kind, round) => {
        avoided.push(round);
        return twoSteps(stop.name);
      }
    });
    const runner = new LoopRunner(p, {});
    runner.start(options, state());
    expect(runner.restRefusedHere()).toBe('Arena');
    expect(runner.noAttackHere()).toBe('Arena');
    expect([...(avoided[0] ?? [])]).toEqual(['1/11']);
    here = '1/11';
    expect(runner.restRefusedHere()).toBeNull();
  });

  /* Soul's snake temple (2026-12-18): move-only while the running lap is in it, said once going in. */
  it('walks straight through a pass-through room while the lap runs, and says so once', () => {
    const said: string[] = [];
    const { planner: p } = planner();
    const runner = new LoopRunner(p, { notice: (text) => said.push(text) });
    const temple = (number: number): CharacterState =>
      state({ room: { ...state().room, map: 1, number, name: 'Temple' } });
    runner.start({ ...options, avoid: [], passThrough: ['Road'] }, state());
    expect(runner.runsThrough(temple(10))).toBe(false);
    expect(runner.runsThrough(temple(11))).toBe(true);
    runner.onCharacter(temple(11));
    runner.onCharacter(temple(11));
    expect(said.filter((text) => text.includes('Temple'))).toHaveLength(1);
    runner.stop('stopped');
    expect(runner.runsThrough(temple(11))).toBe(false);
  });

  it('walks past a room on a leg whose monsters all pay under the line, and fights at the stop', () => {
    const said: string[] = [];
    const spider = [{ name: 'forest spider', exp: 90, rounds: 2 }];
    const { planner: p } = planner({ passing: { figures: () => spider, roundSeconds: () => 5 } });
    const runner = new LoopRunner(p, { notice: (text) => said.push(text) });
    const room = (number: number, name: string): CharacterState =>
      state({ room: { ...state().room, map: 1, number, name } });
    runner.start({ ...options, avoid: [], passBelow: 420_000 }, state());
    // Positive control: the leg to the first stop is under way, so the wood between is passed.
    expect(runner.runsThrough(room(12, 'Wood'))).toBe(true);
    runner.onCharacter(room(12, 'Wood'));
    expect(said.filter((text) => text.includes('forest spider'))).toHaveLength(1);
    expect(runner.runsThrough(room(10, 'Arena'))).toBe(false);
    runner.onWalkEnded(true, null, room(10, 'Arena'));
    expect(runner.runsThrough(room(12, 'Wood'))).toBe(false);
  });

  /* Soul in the Dark Chamber (2026-12-20): two dark assassins under the line,
     and the throne room's portal runs only in an empty room. Walking past
     them stood him there from 19:45 to 02:28. */
  it('fights in a room whose way on wants it empty, cheap or run', () => {
    const assassins = [{ name: 'thin dark assassin', exp: 400, rounds: null }];
    let clears = true;
    const { planner: p } = planner({
      passing: { figures: () => assassins, roundSeconds: () => 5, clearsRoom: () => clears }
    });
    const said: string[] = [];
    const runner = new LoopRunner(p, { notice: (text) => said.push(text) });
    const chamber = state({ room: { ...state().room, map: 1, number: 12, name: 'Dark Chamber' } });
    runner.start({ ...options, avoid: [], passBelow: 420_000 }, state());
    expect(runner.runsThrough(chamber)).toBe(false);
    runner.onCharacter(chamber);
    runner.onCharacter({ ...chamber });
    expect(said.filter((text) => text.includes('works only with no monster'))).toHaveLength(1);
    clears = false;
    // Positive control: the same room on a plain step is passed.
    expect(runner.runsThrough({ ...chamber })).toBe(true);
    clears = true;
    runner.start(
      { ...options, avoid: [], runToBosses: true, stops: [{ room: 'Arena', every: 60 }] },
      state()
    );
    expect(runner.runsThrough({ ...chamber })).toBe(false);
  });

  /* Soul's way out to his bosses (2026-12-20): goblins and wild dogs fought
     all the way to the torturer. Run to a stop with a clock and back from it;
     the ring's own legs are walked, fighting what is there. */
  it('runs the legs into and out of a stop with a clock, and walks the ring between', () => {
    const said: string[] = [];
    const { planner: p, walked } = planner({
      roomOf: (stop) =>
        ({ Arena: '1/10', Road: '1/11', Lair: '1/12' })[stop.name as 'Arena'] ?? null
    });
    const runner = new LoopRunner(p, { notice: (text) => said.push(text) });
    const hall = state({ room: { ...state().room, map: 1, number: 2, name: 'Hall' } });
    runner.start(
      {
        name: 'Bosses',
        stops: [{ room: 'Arena' }, { room: 'Road' }, { room: 'Lair', every: 3600 }],
        runToBosses: true
      },
      state()
    );
    expect(runner.runsThrough(hall)).toBe(false);
    reachNext(runner);
    expect(walked.at(-1)).toBe('Road');
    expect(runner.runsThrough(hall)).toBe(false);
    reachNext(runner);
    expect(walked.at(-1)).toBe('Lair');
    expect(runner.runsThrough(hall)).toBe(true);
    runner.onCharacter(hall);
    runner.onCharacter(state({ ...hall, room: { ...hall.room, number: 3 } }));
    expect(said.filter((text) => text.startsWith('Running to Lair'))).toHaveLength(1);
    expect(runner.runsThrough(state({ ...hall, room: { ...hall.room, number: 12 } }))).toBe(false);
    reachNext(runner);
    expect(walked.at(-1)).toBe('Arena');
    expect(runner.runsThrough(hall)).toBe(true);
  });

  const bossRing: Loop = {
    name: 'Bosses',
    stops: [{ room: 'Arena' }, { room: 'Road' }, { room: 'Lair', every: 3600 }],
    runToBosses: true
  };
  const bossRooms = (stop: { name: string }): RoomId | null =>
    ({ Arena: '1/10', Road: '1/11', Lair: '1/12' })[stop.name as 'Arena'] ?? null;

  /* Soul, 2026-12-28: said at each monster met on a run, after *nothing is fought*. */
  it('blames auto-combat for a fight walked out of only where the lap is not running', () => {
    const said: string[] = [];
    const { planner: p, walked } = planner({ roomOf: bossRooms });
    const runner = new LoopRunner(p, { notice: (text) => said.push(text), willFight: () => false });
    const swinging = state({
      inCombat: true,
      room: { ...state().room, map: 1, number: 2, name: 'Hall' }
    });
    const words = t('automation.loops.walkingOutOfFight');
    runner.start(bossRing, state());
    reachNext(runner);
    reachNext(runner);
    expect(walked.at(-1)).toBe('Lair');
    runner.onCharacter(swinging);
    expect(said.some((text) => text.startsWith('Running to Lair'))).toBe(true);
    expect(said).not.toContain(words);
    // The control: the same fight at the boss, where the run is over.
    runner.onCharacter({ ...swinging, room: { ...swinging.room, number: 12 } });
    expect(said).toContain(words);
  });

  it('runs the leg out of a boss when play is pressed standing at it', () => {
    let atLair = true;
    const { planner: p, walked } = planner({
      roomOf: bossRooms,
      hereNow: () => (atLair ? '1/12' : '1/2'),
      here: (stop) => atLair && stop.name === 'Lair'
    });
    const runner = new LoopRunner(p, {});
    runner.start(bossRing, state());
    atLair = false;
    expect(walked.at(-1)).toBe('Arena');
    expect(runner.runsThrough(state({ room: { ...state().room, map: 1, number: 2 } }))).toBe(true);
  });

  it('keeps the stop a run leg left from over a relaunch, and says the run once a leg', () => {
    const said: string[] = [];
    const first = new LoopRunner(planner({ roomOf: bossRooms }).planner, {});
    first.start(bossRing, state());
    reachNext(first);
    reachNext(first);
    reachNext(first);
    expect(first.place?.leftFrom).toBe(2);
    const carried = asUnderway(JSON.parse(JSON.stringify({ lap: first.place }))).lap!;
    expect(carried.leftFrom).toBe(2);
    const next = new LoopRunner(planner({ roomOf: bossRooms }).planner, {
      notice: (text) => said.push(text)
    });
    next.carry(carried);
    next.noteOnline();
    next.onCharacter(state());
    const hall = state({ room: { ...state().room, map: 1, number: 2, name: 'Hall' } });
    expect(next.runsThrough(hall)).toBe(true);
    next.onCharacter(hall);
    next.onCharacter(state({ room: { ...state().room, map: 0, number: 0, name: null } }));
    next.onCharacter(state({ ...hall, room: { ...hall.room, number: 3 } }));
    expect(said.filter((text) => text.startsWith('Running to'))).toHaveLength(1);
  });

  /* Run to Loop (Ray, 2026-12-30): out of the fight it is pressed in, past what
     is met on the way, over a relaunch, and the loop's own rooms are fought in. */
  it('runs the way to the loop and fights from its first room', () => {
    let at: RoomId = '1/2';
    const legs: boolean[][] = [];
    const over = {
      hereNow: () => at,
      onLeg: () => at === '1/5',
      walk: (_route: Route, _kind: string, whileFighting: boolean, offRounds: boolean) => {
        legs.push([whileFighting, offRounds]);
        return null;
      }
    };
    const loop: Loop = { name: 'Ring', stops: [{ room: 'Arena' }, { room: 'Road' }] };
    const inRoom = (number: number): CharacterState => {
      at = `1/${number}`;
      return state({ inCombat: true, room: { ...state().room, map: 1, number, name: 'Hall' } });
    };
    const first = new LoopRunner(planner(over).planner, { willFight: () => true });
    // The control: walked, the fight is waited out.
    first.start(loop, inRoom(2));
    expect(legs).toEqual([]);
    first.start(loop, inRoom(2), first.reserveRun(), true);
    expect(legs).toEqual([[true, true]]);
    expect(first.runsThrough(inRoom(3))).toBe(true);

    const carried = asUnderway(JSON.parse(JSON.stringify({ lap: first.place }))).lap!;
    const next = new LoopRunner(planner(over).planner, { willFight: () => true });
    next.carry(carried);
    next.noteOnline();
    next.onCharacter(inRoom(3));
    expect(legs).toHaveLength(2);
    expect(next.runsThrough(inRoom(4))).toBe(true);
    const reached = inRoom(5);
    next.onCharacter(reached);
    expect(next.runsThrough(reached)).toBe(false);
    expect(next.place?.runsIn).toBeUndefined();
  });

  it('on a run to the loop, rests when nothing swings and runs on when something does', () => {
    const { planner: p, walked } = planner({ hereNow: () => '1/2' });
    const runner = new LoopRunner(p, { willFight: () => true });
    runner.configure({ ...DEFAULT_CONFIG.automation.health, restBelow: 0.5, restTo: 0.8 });
    const hurt = (inCombat: boolean): CharacterState =>
      state({ inCombat, vitals: { ...state().vitals, hp: 30, hpMax: 100 } });
    // Pressed in a fight under the floor, it leaves.
    runner.start(bossRing, hurt(true), runner.reserveRun(), true);
    expect(walked).toHaveLength(1);
    runner.onCharacter(hurt(false));
    expect(runner.progress.hold).toBe('health');
    runner.onWalkEnded(false, 'held', hurt(false));
    expect(walked).toHaveLength(1);
    runner.onCharacter(hurt(true));
    expect(walked).toHaveLength(2);
  });

  it('on a run to the loop, wins the fight in a room it can leave only when empty', () => {
    const empty: Route = {
      steps: [
        {
          from: '1/2',
          to: '1/3',
          direction: 'portal',
          command: 'go portal',
          name: 'Portal',
          requirement: { kind: 'text', raw: 'go portal', gates: [{ kind: 'empty-room' }] },
          dark: false
        }
      ],
      cost: 1,
      blocked: false
    };
    const { planner: p, walked } = planner({ hereNow: () => '1/2', routeTo: () => empty });
    const runner = new LoopRunner(p, { willFight: () => true });
    runner.start(bossRing, state({ inCombat: true }), runner.reserveRun(), true);
    runner.onCharacter(state({ inCombat: true }));
    expect(walked).toEqual([]);
    runner.onCharacter(state());
    expect(walked).toEqual(['Portal']);
  });

  /* Soul back from a reconnect (2026-12-20): the throne room's locked door was
     planned before the st asked on entry answered, and the stop was skipped. */
  describe('a leg blocked only by what has not been read yet', () => {
    const door = (picklocks: number | null): Route => ({
      steps: [],
      cost: 0,
      blocked: true,
      reason: 'locked',
      blocks: [
        {
          kind: 'door',
          at: '1/1',
          to: '1/10',
          name: 'Darkened Tunnels',
          pickDifficulty: 1000,
          bashDifficulty: 1000,
          picklocks,
          strength: null
        }
      ]
    });

    it('is planned again once the sheet has had time to answer', () => {
      const said: string[] = [];
      let read = false;
      const { planner: p, walked } = planner({
        routeTo: (stop) => (read ? twoSteps(stop.name) : door(null)),
        walk: (r) => {
          if (r.blocked) return r.reason ?? 'blocked';
          walked.push(r.steps.at(-1)!.name);
          return null;
        }
      });
      const runner = new LoopRunner(p, { notice: (text) => said.push(text) });
      runner.start(loop2, state());
      runner.onCharacter(state());
      expect(walked).toEqual([]);
      expect(runner.progress.hold).toBe('unread');
      expect(said.filter((text) => text.startsWith('Waiting to read your character'))).toHaveLength(
        1
      );
      read = true;
      vi.advanceTimersByTime(2_600);
      expect(walked).toEqual(['Arena']);
      expect(said.some((text) => text.startsWith('Skipping'))).toBe(false);
    });

    it('is skipped as before once the wait is spent', () => {
      const said: string[] = [];
      const { planner: p } = planner({
        routeTo: () => door(null),
        walk: (r) => r.reason ?? null
      });
      const runner = new LoopRunner(p, { notice: (text) => said.push(text) });
      runner.start(loop2, state());
      vi.advanceTimersByTime(10 * 2_600);
      expect(said.some((text) => text.startsWith('Skipping Arena'))).toBe(true);
    });
  });

  it('says where each boss clock was read from the fight log', async () => {
    const said: string[] = [];
    const killed = Date.UTC(2026, 11, 18, 14, 2);
    const { planner: p } = planner({ killedAt: () => Promise.resolve(new Map([[0, killed]])) });
    const runner = new LoopRunner(p, { notice: (text) => said.push(text) });
    runner.start(
      { name: 'Bosses', stops: [{ room: 'Arena', every: 3600 }, { room: 'Road' }] },
      state()
    );
    await vi.waitFor(() => expect(said.some((text) => text.includes('Arena'))).toBe(true));
  });

  it('reads the boss clocks for a lap carried over from the last launch', async () => {
    const said: string[] = [];
    const killed = Date.UTC(2026, 11, 18, 14, 2);
    const bosses = { name: 'Bosses', stops: [{ room: 'Arena', every: 3600 }, { room: 'Road' }] };
    const first = new LoopRunner(planner().planner, {});
    first.start(bosses, state());
    const { planner: p } = planner({ killedAt: () => Promise.resolve(new Map([[0, killed]])) });
    const next = new LoopRunner(p, { notice: (text) => said.push(text) });
    next.carry(first.place!);
    await vi.waitFor(() =>
      expect(said.some((text) => text.includes('Arena') && text.includes(':'))).toBe(true)
    );
  });

  it('says once a visit that it walks on hurt from a room it never rests in', () => {
    const said: string[] = [];
    const { planner: p } = planner({ hereNow: () => '1/10' });
    const runner = new LoopRunner(p, { notice: (text) => said.push(text) });
    runner.start(options, state());
    runner.onWalkEnded(true, null, hurt);
    runner.onCharacter(hurt);
    runner.onCharacter(hurt);
    expect(said.filter((text) => text.includes('Arena') && text.includes('rest'))).toHaveLength(1);
  });

  it("tells the lap's stop to put down what it started when the lap stops", () => {
    let stopped = 0;
    const { planner: p } = planner();
    const runner = new LoopRunner(p, { stopped: () => void (stopped += 1) });
    runner.start(options, state());
    runner.stop('player');
    expect(stopped).toBe(1);
  });

  it('hands each arrival over, options and all', () => {
    const arrived: LoopStop[] = [];
    const { planner: p } = planner();
    const runner = new LoopRunner(p, { arrivedAt: (stop) => arrived.push(stop) });
    runner.start(
      { ...options, stops: [{ room: 'Arena', stash: true }, { room: 'Road' }] },
      state()
    );
    runner.onWalkEnded(true, null, state());
    expect(arrived).toEqual([{ room: 'Arena', stash: true }]);
  });
});

/*
 * Soul's black diamond loop went shopping for swamp boots only the boss loop
 * needs (2026-12-21): a loop's own supplies are laid while it runs and leave
 * when it stops; the positive control is a loop with none, which lays nothing.
 */
describe("a loop's own supplies", () => {
  const boots = {
    name: 'swamp boots',
    min: 1,
    max: 1,
    shop: '',
    at: null,
    buy: true,
    doneOnFound: false
  };
  const own = { supplies: { enabled: true, items: [], cashBuffer: 0, dearerSteps: 0 } };

  it('lays them while the loop runs and takes them off when it stops', () => {
    const { planner: p } = planner();
    const changed = vi.fn();
    const said: string[] = [];
    const runner = new LoopRunner(p, { suppliesChanged: changed, notice: (x) => said.push(x) });
    expect(runner.laidOver(own)).toBe(own);
    runner.start({ ...loop2, supplies: [boots] }, state());
    expect(changed).toHaveBeenCalledTimes(1);
    expect(runner.laidOver(own).supplies.items).toEqual([boots]);
    runner.stop('player');
    expect(changed).toHaveBeenCalledTimes(2);
    expect(runner.laidOver(own)).toBe(own);
    // Both changes reach the record, with the rows they lay and lift.
    expect(said.filter((x) => x.includes('swamp boots 1-1'))).toHaveLength(2);
  });

  it('asks for nothing on a loop that lists none', () => {
    const { planner: p } = planner();
    const changed = vi.fn();
    const runner = new LoopRunner(p, { suppliesChanged: changed });
    runner.laidOver(own);
    runner.start(loop2, state());
    runner.stop('player');
    expect(changed).not.toHaveBeenCalled();
  });
});

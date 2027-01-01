/**
 * LoopRunner: starting a loop, going round, the card's controls, errands and stops.
 * Helpers and hooks: `LoopRunner.harness.ts`.
 */
import { describe, expect, it, vi } from 'vitest';
import { t } from '../../app/i18n';
import { LoopRunner, type LoopPlanner, type LoopProgress, type LegNeeds } from '../LoopRunner';
import { EMPTY_CHARACTER, type CharacterState } from '../../../shared/character';
import { DEFAULT_CONFIG } from '../../../shared/config';
import type { Loop } from '../../../shared/loops';
import { noticeLog } from './noticeLog';
import type { Route } from '../../../shared/world';
import type { RefusedLeg } from '../../../shared/refusedLeg';
import { loop, planner, reachNext, route, state, useLoopRunnerHarness } from './LoopRunner.harness';

useLoopRunnerHarness();

describe('starting a loop', () => {
  it('walks to the first stop and says what it is doing', () => {
    const { planner: p, walked } = planner();
    const { notices, kinds, notice } = noticeLog();
    const runner = new LoopRunner(p, { notice });
    expect(runner.start(loop, state())).toBeNull();
    expect(walked).toEqual(['Arena']);
    expect(runner.progress).toMatchObject({ status: 'running', name: 'Arena', stop: 1, stops: 2 });
    expect(notices[0]).toBe(t('automation.loops.started', { loopName: 'Arena', stopCount: 2 }));
    expect(kinds[0]).toBe('loop-advance');
  });

  /* 2026-12-31: Yang looped past the shop with no brass lamp, set to keep at least 2. */
  it('goes shopping before its first leg and every later one, and walks on after', () => {
    const { planner: p, walked } = planner();
    let short = true;
    const runner: LoopRunner = new LoopRunner(p, {
      shopsFirst: () => {
        if (short) runner.noteErrand();
        return short;
      }
    });
    runner.start(loop, state());
    expect(walked).toEqual([]);
    expect(runner.progress.hold).toBe('errand');
    short = false;
    runner.noteErrandOver();
    runner.onCharacter(state());
    expect(walked).toEqual(['Arena']);
    short = true;
    reachNext(runner);
    expect(walked).toEqual(['Arena']);
    expect(runner.progress.hold).toBe('errand');
  });

  /* A start may be held (`Travel.startLoop`); the run reserved for it is its lap's, whatever started meanwhile. */
  it('numbers each lap, a reserved number being the lap its start begins', () => {
    const { planner: p } = planner();
    const runner = new LoopRunner(p, {});
    expect(runner.lapRun).toBe(0);
    const held = runner.reserveRun();
    // Another start of the same loop before the held one goes is another run.
    runner.start(loop, state());
    expect(runner.lapRun).not.toBe(held);
    expect(runner.lapRun).toBeGreaterThan(0);
    runner.start(loop, state(), held);
    expect(runner.lapRun).toBe(held);
  });

  /* 2026-10-06: an order for the same spot priced again at the realm's speed. */
  it('takes another loop’s clocks in place where it walks the same rooms, and nothing else', () => {
    const { planner: p, walked } = planner();
    const runner = new LoopRunner(p, {});
    runner.start(loop, state());
    const timed: Loop = {
      ...loop,
      name: 'Other',
      stops: loop.stops.map((stop) => ({ ...stop, every: 12 }))
    };
    expect(runner.retime(timed)).toBe(true);
    expect(walked).toEqual(['Arena']);
    expect(runner.progress).toMatchObject({ status: 'running', name: 'Arena', stop: 1, stops: 2 });
    // The same rooms listed from the other end: the lap keeps its own order.
    const listed: Loop = {
      ...loop,
      stops: [
        { room: 'Road', every: 30 },
        { room: 'Arena', every: 40 }
      ]
    };
    expect(runner.retime(listed)).toBe(true);
    expect(runner.progress).toMatchObject({ status: 'running', stop: 1, stops: 2 });
    expect(runner.place?.loop.stops).toEqual([
      { room: 'Arena', every: 40 },
      { room: 'Road', every: 30 }
    ]);
    expect(runner.retime({ ...loop, stops: [{ room: 'Arena' }] })).toBe(false);
    expect(runner.retime({ ...loop, bounce: true })).toBe(false);
    expect(new LoopRunner(p, {}).retime(loop)).toBe(false);
  });

  /* 2026-10-23: Festus walked out to the Webbed Lair by distance, through the Graveyard. */
  it('plans the way out to the loop as a join, and the lap by distance', () => {
    let at = '1/1';
    const kinds: string[] = [];
    const { planner: p } = planner({
      hereNow: () => at,
      onLeg: () => false,
      routeTo: (stop, kind) => {
        kinds.push(`route ${kind}`);
        return route(stop.name);
      },
      walk: (_route, kind) => {
        kinds.push(`walk ${kind}`);
        return null;
      }
    });
    const runner = new LoopRunner(p, {});
    expect(runner.legKind(loop, 0)).toBe('join');
    runner.start(loop, state());
    expect(kinds).toEqual(['route join', 'walk join']);
    at = '1/10';
    reachNext(runner);
    expect(kinds.slice(2)).toEqual(['route lap', 'walk lap']);
  });

  it('plans a leg by distance from a room on the lap between two stops', () => {
    const asked: Array<[string, string]> = [];
    const { planner: p } = planner({
      onLeg: (from, to) => {
        asked.push([from, to]);
        return from === '1/11';
      }
    });
    expect(new LoopRunner(p, {}).legKind(loop, 0)).toBe('lap');
    expect(asked).toEqual([['1/11', '1/10']]);
  });

  it('asks the legs into a stop from the stops beside it, round a ring and not past a bounce’s end', () => {
    const asked: string[] = [];
    const rooms: Record<string, string> = { Arena: '1/10', Road: '1/11', Gate: '1/12' };
    const { planner: p } = planner({
      roomOf: (stop) => rooms[stop.name] ?? null,
      onLeg: (from, to) => {
        asked.push(`${from}>${to}`);
        return false;
      }
    });
    const ring: Loop = {
      name: 'Ring',
      stops: [{ room: 'Arena' }, { room: 'Road' }, { room: 'Gate' }]
    };
    const runner = new LoopRunner(p, {});
    expect(runner.legKind(ring, 0)).toBe('join');
    expect(asked).toEqual(['1/12>1/10', '1/11>1/10']);
    asked.length = 0;
    expect(runner.legKind({ ...ring, bounce: true }, 0)).toBe('join');
    expect(asked).toEqual(['1/11>1/10']);
  });

  it('starts from the stop it is already standing in', () => {
    const { planner: p, walked } = planner({ here: (stop) => stop.name === 'Road' });
    const runner = new LoopRunner(p, {});
    runner.start(loop, state());
    // Standing in Road: the next place to be is Arena, not a walk back to it.
    expect(walked).toEqual(['Arena']);
  });

  it('joins at the stop stood in, else the first, without walking', () => {
    const { planner: p, walked } = planner({ here: (stop) => stop.name === 'Road' });
    const runner = new LoopRunner(p, {});
    expect(runner.joining(loop)).toEqual({ stop: 1, standing: true });
    const off = new LoopRunner(planner({ here: () => false }).planner, {});
    expect(off.joining(loop)).toEqual({ stop: 0, standing: false });
    // Asked, not started: the route panel shows the way before anything moves.
    expect(walked).toEqual([]);
    expect(runner.progress.status).toBe('idle');
  });

  it('refuses outside the realm', () => {
    const { planner: p } = planner();
    expect(new LoopRunner(p, {}).start(loop, state({ phase: 'unknown' }))).toBe(
      t('automation.loops.refusalNotInRealm')
    );
  });

  /* Captured live 2026-09-01: a loop started with combat running planned its
     first leg immediately and the walker stepped out of the fight, leaving
     the room's coins to be asked for from the wrong room. The fight is the
     point: nothing is planned until it is over. */
  it('started mid-fight, it clears the room before walking', () => {
    const { planner: p, walked } = planner();
    const runner = new LoopRunner(p, {});
    expect(runner.start(loop, state({ inCombat: true }))).toBeNull();
    expect(walked).toEqual([]);
    // Started and held, and the card says which hold it is.
    expect(runner.progress).toMatchObject({ status: 'running', hold: 'fight' });
    // Another round of the same fight moves nothing.
    runner.onCharacter(state({ inCombat: true }));
    expect(walked).toEqual([]);
    // *Combat Off*: now the leg goes out.
    runner.onCharacter(state());
    expect(walked).toEqual(['Arena']);
  });

  /*
   * A `rest` this client asked for, and the leg that used to undo it.
   *
   * The lap is *running* in the tick a fight ends and it has a hold — a fight
   * holds the lap, and a held lap is exactly when resting is right, so
   * `mayRest` passes honestly. Then the hold lifts and the lap advances into
   * the rest it just authorised: seven rests, seven broken by the client's own
   * next command, one to a hundred milliseconds later (todo 14).
   *
   * The absence alone would pass on a lap that never walks at all, so the
   * positive control is the second half: the beat expires, the window has
   * closed, and the leg goes out.
   */
  it('waits a beat for a rest to land rather than stepping into it', () => {
    let resting = true;
    const { planner: p, walked } = planner({ restInFlight: () => resting });
    const runner = new LoopRunner(p, {});
    expect(runner.start(loop, state())).toBeNull();

    // Nothing walked, and the card says why rather than reading `running`.
    expect(walked).toEqual([]);
    expect(runner.progress).toMatchObject({ status: 'running', hold: 'resting' });

    // Still in flight a beat later: still nothing.
    vi.advanceTimersByTime(1_600);
    expect(walked).toEqual([]);

    // The window closed -- `(Resting)` arrived, or the deadline expired -- and
    // the lap walks on by itself, without anything having to nudge it.
    resting = false;
    vi.advanceTimersByTime(1_600);
    expect(walked).toEqual(['Arena']);
    expect(runner.progress.hold).toBeNull();
  });

  /*
   * The hold is read, never latched.
   *
   * A flag would have to be cleared on every path that ends the wait, and there
   * are five — the timer, `onCharacter` planning the leg the moment the rest
   * lands, `stop`, `resume` and `reset` — four of which call
   * `clearTimer` and so kill the very callback that would have cleared it.
   * Found in review; without the derived reading a lap drawn `resting` stayed
   * that way for the session, and the tab read `recovering` beside it.
   */
  it('stops saying it is resting the moment the rest lands, however the wait ended', () => {
    let resting = true;
    const { planner: p, walked } = planner({ restInFlight: () => resting });
    const runner = new LoopRunner(p, {});
    runner.start(loop, state());
    expect(runner.progress.hold).toBe('resting');

    // The rest landed and `onCharacter` planned the leg without the timer ever
    // firing, which is the ordinary case.
    resting = false;
    runner.onCharacter(state());
    expect(walked).toEqual(['Arena']);
    expect(runner.progress.hold).toBeNull();
  });

  it('and after a stop and a play, which clear the timer out from under it', () => {
    let resting = true;
    const { planner: p } = planner({ restInFlight: () => resting });
    const runner = new LoopRunner(p, {});
    runner.start(loop, state());
    expect(runner.progress.hold).toBe('resting');

    runner.stop('asked');
    resting = false;
    vi.advanceTimersByTime(3_000);
    expect(runner.resume(state(), 'player')).toBeNull();
    expect(runner.progress.hold).toBeNull();
  });

  /* 2026-11-26, Cretin in Darkwood Forest: combat off, five orcs swinging, the lap waited for a fight nothing fought. */
  it('walks on through a fight auto-combat will not fight', () => {
    const { planner: p, walked } = planner();
    const runner = new LoopRunner(p, { willFight: () => false });
    expect(runner.start(loop, state())).toBeNull();
    walked.length = 0;
    runner.onWalkEnded(false, t('automation.walk.reasonCombat'), state({ inCombat: true }));
    runner.onCharacter(state({ inCombat: true }));
    expect(walked).toEqual(['Arena']);
    expect(runner.progress.hold).toBeNull();
  });

  it('waits out a fight auto-combat will fight', () => {
    const { planner: p, walked } = planner();
    const runner = new LoopRunner(p, { willFight: () => true });
    expect(runner.start(loop, state())).toBeNull();
    walked.length = 0;
    runner.onCharacter(state({ inCombat: true }));
    expect(walked).toEqual([]);
    expect(runner.progress.hold).toBe('fight');
  });

  /* 2026-12-28, Soul on OCI: a heal's `*Combat Off*` with the boss stop's wait
     run out, and the lap left the huge obsidian golem before `aa` was answered. */
  describe('a heal in the middle of the fight', () => {
    interface Healed {
      willFight: () => boolean;
      now: () => number;
      onTheGround: () => boolean;
    }
    /** At the first stop with its dwell run out, held only by the fight. */
    const healed = (
      signs: { swung: boolean },
      { willFight = () => true, now, onTheGround = () => false }: Partial<Healed> = {}
    ) => {
      const { planner: p, walked } = planner({ onTheGround });
      const said: string[] = [];
      const runner = new LoopRunner(
        p,
        {
          notice: (text) => said.push(text),
          willFight,
          signs: { monsterSwung: () => signs.swung, quarry: () => false }
        },
        now
      );
      runner.start(loop, state());
      runner.onWalkEnded(true, null, state());
      runner.onCharacter(state({ inCombat: true }));
      vi.advanceTimersByTime(60_000);
      walked.length = 0;
      runner.onCharacter(state());
      return { runner, walked, said };
    };
    const notResumed = t('automation.loops.fightNotResumed');

    it('stays while the monster that swung is still here, and leaves once it is dead', () => {
      const signs = { swung: true };
      const { runner, walked, said } = healed(signs);
      expect(walked).toEqual([]);
      expect(runner.progress.hold).toBe('fight');
      runner.onCharacter(state({ inCombat: true }));
      signs.swung = false;
      runner.onCharacter(state());
      expect(walked).toEqual(['Road']);
      expect(said).not.toContain(notResumed);
    });

    it('leaves by itself when nothing takes the fight up again, and says so', () => {
      const { runner, walked, said } = healed({ swung: true });
      vi.advanceTimersByTime(11_000);
      expect(walked).toEqual([]);
      vi.advanceTimersByTime(2_000);
      expect(walked).toEqual(['Road']);
      expect(runner.progress.hold).toBeNull();
      expect(said).toContain(notResumed);
    });

    /* A Node timer may fire before the clock has moved on by its whole delay. */
    it('leaves when the timer fires ahead of the clock', () => {
      const { walked } = healed({ swung: true }, { now: () => Date.now() - (Date.now() % 60_000) });
      vi.advanceTimersByTime(13_000);
      expect(walked).toEqual(['Road']);
    });

    it('keeps the stop while the character is on the ground', () => {
      let down = false;
      const { runner, walked, said } = healed({ swung: true }, { onTheGround: () => down });
      down = true;
      vi.advanceTimersByTime(13_000);
      expect(said).toContain(notResumed);
      down = false;
      // Up again, and the monster goes on: the lap is still at its stop.
      runner.onCharacter(state({ inCombat: true }));
      expect(runner.progress.hold).toBe('fight');
      expect(walked).toEqual([]);
      expect(runner.place?.index).toBe(0);
    });

    it('plans nothing when the lap was stopped meanwhile', () => {
      const { runner, walked } = healed({ swung: true });
      expect(runner.progress.hold).toBe('fight');
      runner.stop('asked');
      vi.advanceTimersByTime(20_000);
      expect(walked).toEqual([]);
    });

    it('does not wait where auto-combat has stood down', () => {
      let fights = true;
      const { runner, walked } = healed({ swung: true }, { willFight: () => fights });
      expect(walked).toEqual([]);
      fights = false;
      runner.onCharacter(state());
      expect(walked).toEqual(['Road']);
    });
  });

  /* The fighting guard reads the loop's own flag, and the walker reads the
     tracker; if they ever disagree, the walker's combat refusal is a fight to
     wait out — the distinction `onWalkEnded` already draws — never a stop to
     give up on. */
  it('waits out a walker combat refusal instead of skipping the stop', () => {
    const walked: string[] = [];
    let fighting = true;
    const p: LoopPlanner = {
      routeTo: (stop) => route(stop.name),
      walk: (r) => {
        if (fighting) return t('automation.walk.refusalInCombat');
        walked.push(r.steps.at(-1)!.name);
        return null;
      },
      standStill: () => {},
      here: () => false,
      moveInFlight: () => false,
      restInFlight: () => false,
      walking: () => false,
      roomOf: () => null,
      hereNow: () => '1/1',
      onLeg: () => true,
      onTheGround: () => false
    };
    const runner = new LoopRunner(p, {});
    // The loop believed no fight was on; the walker knew better.
    expect(runner.start(loop, state())).toBeNull();
    expect(walked).toEqual([]);
    // Still pointed at the same stop — nothing was counted against it.
    expect(runner.progress).toMatchObject({ status: 'running', stop: 1, hold: 'fight' });
    fighting = false;
    runner.onCharacter(state());
    expect(walked).toEqual(['Arena']);
  });
});

/*
 * The user, 2026-10-08: auto-combat turned off on the way out is turned on
 * when the lap reaches the loop, and turned off partway round it is turned on
 * at the first stop reached once the lap comes round.
 */
describe('when the lap wants auto-combat on', () => {
  function counted(p: LoopPlanner) {
    let wanted = 0;
    const runner = new LoopRunner(p, { wantsCombat: () => (wanted += 1) });
    return { runner, wanted: () => wanted };
  }

  it('is not while walking out to the loop', () => {
    const { runner, wanted } = counted(planner().planner);
    runner.start(loop, state());
    expect(runner.progress.startedAt).not.toBeNull();
    expect(wanted()).toBe(0);
  });

  it('is the first stop reached', () => {
    const { runner, wanted } = counted(planner().planner);
    runner.start(loop, state());
    runner.onWalkEnded(true, null, state());
    expect(runner.progress.reached).toBe(true);
    expect(wanted()).toBe(1);
  });

  it('is at once when the character was already standing on the loop', () => {
    const { runner, wanted } = counted(planner({ here: (stop) => stop.name === 'Road' }).planner);
    runner.start(loop, state());
    expect(wanted()).toBe(1);
  });

  it('is again each time the lap comes round to its first stop, and only then', () => {
    const { runner, wanted } = counted(planner().planner);
    runner.start(loop, state());
    reachNext(runner);
    expect(wanted()).toBe(1);
    // Road, the second stop: nothing.
    reachNext(runner);
    expect(runner.progress.stop).toBe(1);
    expect(wanted()).toBe(1);
    // Round to the Arena again.
    runner.onWalkEnded(true, null, state());
    expect(runner.progress.stop).toBe(1);
    expect(wanted()).toBe(2);
  });

  /* 2026-10-08: Soul's hunt restarted with archers shooting and combat off; the lap waited for a fight nothing fought. */
  it('is at once when the lap starts into a fight, before waiting it out', () => {
    const { runner, wanted } = counted(planner().planner);
    expect(runner.start(loop, state({ inCombat: true }))).toBeNull();
    expect(runner.progress.hold).toBe('fight');
    expect(wanted()).toBe(1);
  });

  it('is at once when play on a stopped lap lands in a fight', () => {
    const { runner, wanted } = counted(planner().planner);
    runner.start(loop, state());
    runner.stop('asked');
    expect(runner.resume(state({ inCombat: true }), 'player')).toBeNull();
    expect(wanted()).toBe(1);
  });

  it('is at the first stop reached after play on a stopped lap', () => {
    const { runner, wanted } = counted(planner().planner);
    runner.start(loop, state());
    runner.onWalkEnded(true, null, state());
    runner.stop('asked');
    runner.resume(state(), 'player');
    expect(wanted()).toBe(1);
    runner.onWalkEnded(true, null, state());
    expect(wanted()).toBe(2);
  });
});

/*
 * todo 01, 2026-09-06, and todo 02, 2026-09-30: *"statistics should be reset
 * right when the loop starts ... literally the first room of the loop, reset
 * statistics. every time."* `lapBegun` is that moment; the Combat Stats card
 * re-bases on it, so everything here is about when it fires.
 */
describe('when the lap actually begins', () => {
  function counted(p: LoopPlanner) {
    const at: string[] = [];
    const runner = new LoopRunner(p, { lapBegun: (stopName) => at.push(stopName) });
    return { runner, begun: () => at.length, at };
  }

  it('is not the button: a run walking out to the loop has not begun one', () => {
    const { runner, begun } = counted(planner().planner);
    runner.start(loop, state());
    // Started and walking out from town; those steps are not the lap.
    expect(runner.progress.startedAt).not.toBeNull();
    expect(runner.progress.reached).toBe(false);
    expect(begun()).toBe(0);
  });

  it('is the first stop reached', () => {
    const { runner, begun, at } = counted(planner().planner);
    runner.start(loop, state());
    runner.onWalkEnded(true, null, state());
    expect(runner.progress.reached).toBe(true);
    expect(begun()).toBe(1);
    // Named, so the notice can say where the statistics started again.
    expect(at).toEqual(['Arena']);
  });

  it('is at once when the character was already standing on the loop', () => {
    const { runner, begun } = counted(planner({ here: (stop) => stop.name === 'Road' }).planner);
    runner.start(loop, state());
    // `advance`'s `here` branch steps past the stop under its feet and never
    // reaches `arrive`, the common case after walking out by hand.
    expect(begun()).toBe(1);
  });

  /* The user, 2026-12-05: Cretin fought three Firepits monsters on the loop's legs before stop 1 reset the card. */
  it('is the first room of a leg reached on the way out, fight and all', () => {
    let here = '1/1';
    const { runner, begun, at } = counted(
      planner({
        hereNow: () => here,
        // The leg from Road (1/11) round to Arena (1/10) runs through 1/5.
        onLeg: (from, to) => from === '1/11' && to === '1/10' && here === '1/5'
      }).planner
    );
    runner.start(loop, state());
    runner.onCharacter(state({ room: { ...state().room, name: 'Outer Road' } }));
    expect(begun()).toBe(0);
    here = '1/5';
    runner.onCharacter(
      state({ room: { ...state().room, name: 'Fork in the Road' }, inCombat: true })
    );
    expect(at).toEqual(['Fork in the Road']);
    expect(runner.progress.reached).toBe(true);
    // Arriving at the stop afterwards is the same lap.
    runner.onCharacter(state());
    runner.onWalkEnded(true, null, state());
    expect(begun()).toBe(1);
  });

  it('asks about a room off the loop once, however many status lines arrive in it', () => {
    let asked = 0;
    const { runner, begun } = counted(
      planner({
        onLeg: () => {
          asked += 1;
          return false;
        }
      }).planner
    );
    runner.start(loop, state());
    const once = asked;
    expect(once).toBeGreaterThan(0);
    runner.onCharacter(state());
    runner.onCharacter(state());
    expect(asked).toBe(once);
    expect(begun()).toBe(0);
  });

  it('is at once when Start is pressed on a leg between two stops', () => {
    const { runner, begun } = counted(planner({ onLeg: (from) => from === '1/10' }).planner);
    runner.start(loop, state());
    expect(begun()).toBe(1);
  });

  it('does not fire again for every later stop or lap', () => {
    const { runner, begun } = counted(planner().planner);
    runner.start(loop, state());
    reachNext(runner);
    reachNext(runner);
    expect(runner.progress.laps).toBe(1);
    expect(begun()).toBe(1);
  });

  it('fires again when play is pressed on a stopped lap, at the first stop reached', () => {
    const { runner, begun } = counted(planner().planner);
    runner.start(loop, state());
    runner.onWalkEnded(true, null, state());
    runner.stop('asked');
    expect(begun()).toBe(1);
    runner.resume(state(), 'player');
    // Walking to the next stop: not yet.
    expect(begun()).toBe(1);
    runner.onWalkEnded(true, null, state());
    expect(begun()).toBe(2);
  });

  /* Rayzor, 2026-10-28: thirty resets in ninety minutes under Manage Party Health. */
  it('does not fire again when the party wait walks the lap on', () => {
    const { runner, begun } = counted(planner().planner);
    runner.start(loop, state());
    runner.onWalkEnded(true, null, state());
    runner.stop('Brakkle asked the party to wait');
    runner.resume(state(), 'party');
    runner.onWalkEnded(true, null, state());
    expect(runner.progress.status).toBe('running');
    expect(begun()).toBe(1);
  });

  it('fires again for every Start', () => {
    const { runner, begun } = counted(planner().planner);
    runner.start(loop, state());
    runner.onWalkEnded(true, null, state());
    runner.stop('done');
    runner.start(loop, state());
    expect(begun()).toBe(1);
    runner.onWalkEnded(true, null, state());
    expect(begun()).toBe(2);
  });

  it('does not fire for a lap carried over from the last launch', () => {
    const { runner, begun } = counted(planner().planner);
    runner.start(loop, state());
    runner.onWalkEnded(true, null, state());
    const place = runner.place!;
    const { runner: next, begun: nextBegun } = counted(planner().planner);
    next.carry(place);
    next.noteOnline();
    next.onWalkEnded(true, null, state());
    expect(place.lapBegunAt).not.toBeNull();
    expect(nextBegun()).toBe(0);
    expect(begun()).toBe(1);
  });

  it('goes with the loop when the runner is reset', () => {
    const { runner, begun } = counted(planner().planner);
    runner.start(loop, state());
    runner.onWalkEnded(true, null, state());
    runner.reset();
    expect(runner.place).toBeNull();
    runner.start(loop, state());
    runner.onWalkEnded(true, null, state());
    expect(begun()).toBe(2);
  });
});

describe('going round', () => {
  it('dwells at each stop, then heads for the next, and counts a lap', () => {
    const { planner: p, walked } = planner();
    const runner = new LoopRunner(p, {});
    runner.start(loop, state());
    runner.onWalkEnded(true, null, state());
    // Standing in the lair is the point of visiting it: nothing moves until
    // the dwell lapses, so a monster at home has a character to swing at.
    expect(walked).toEqual(['Arena']);
    vi.advanceTimersByTime(2_100);
    expect(walked).toEqual(['Arena', 'Road']);
    reachNext(runner);
    expect(walked).toEqual(['Arena', 'Road', 'Arena']);
    expect(runner.progress.laps).toBe(1);
  });

  /*
   * OCI, 24 to 31 Dec 2026: 105,708 stops that listed no monster were stood in
   * for the whole 2 s, 65 hours (Yang at Lagoon, Reef, 12-30 22:10:12 to :14).
   */
  it('leaves a stop whose room read empty without waiting out the dwell', () => {
    const { planner: p, walked } = planner();
    const runner = new LoopRunner(p, {});
    const arena = { ...EMPTY_CHARACTER.room, map: 1, number: 10 };
    const road = { ...EMPTY_CHARACTER.room, map: 1, number: 11 };
    runner.start(loop, state());
    // The control: the room is placed by a guess, as a dark one is, so nothing was read.
    runner.onWalkEnded(true, null, state({ room: { ...arena, resolvedBy: 'dead-reckoning' } }));
    vi.advanceTimersByTime(1_900);
    expect(walked).toEqual(['Arena']);
    vi.advanceTimersByTime(200);
    expect(walked).toEqual(['Arena', 'Road']);
    // The next stop's room printed, with no `Also here:`.
    runner.onWalkEnded(true, null, state({ room: { ...road, resolvedBy: 'movement' } }));
    vi.advanceTimersByTime(100);
    expect(walked).toEqual(['Arena', 'Road', 'Arena']);
  });

  /* A closed tab: the dwell's clock goes with the session, and no leg is planned after. */
  it('walks nowhere once disposed mid-dwell', () => {
    const { planner: p, walked } = planner();
    const runner = new LoopRunner(p, {});
    runner.start(loop, state());
    runner.onWalkEnded(true, null, state());
    runner.dispose();
    vi.advanceTimersByTime(2_100);
    expect(walked).toEqual(['Arena']);
  });

  it('holds the dwell open while a fight runs', () => {
    const { planner: p, walked } = planner();
    const runner = new LoopRunner(p, {});
    runner.start(loop, state());
    runner.onWalkEnded(true, null, state());
    runner.onCharacter(state({ inCombat: true }));
    vi.advanceTimersByTime(10_000);
    // The dwell lapsed mid-fight; nothing moved.
    expect(walked).toEqual(['Arena']);
    // The fight ends and the loop moves on.
    runner.onCharacter(state());
    expect(walked).toEqual(['Arena', 'Road']);
  });

  it('waits out a fight and plans again from where it ended up', () => {
    const { planner: p, walked } = planner();
    const runner = new LoopRunner(p, {});
    runner.start(loop, state());
    runner.onWalkEnded(false, t('automation.walk.reasonCombat'), state({ inCombat: true }));
    expect(walked).toEqual(['Arena']);
    runner.onCharacter(state({ inCombat: true }));
    expect(walked).toEqual(['Arena']);
    // The fight is over: plan again, for the same stop it never reached.
    runner.onCharacter(state());
    expect(walked).toEqual(['Arena', 'Arena']);
    expect(runner.progress.status).toBe('running');
  });

  /*
   * The reason half of that gate, pinned on its own. It used to be a substring
   * match on `combat`, and rewording the walker's reason broke it silently:
   * the flag carried the branch, so the test above went on passing with both
   * halves handed in together. A leg that ends *after* `*Combat Off*` has only
   * the reason, and booking it as a failure skips the lair the loop came for.
   */
  it('waits out a fight reported after the flag has cleared', () => {
    const { planner: p, walked } = planner();
    const runner = new LoopRunner(p, {});
    runner.start(loop, state());
    runner.onWalkEnded(false, t('automation.walk.reasonCombat'), state({ inCombat: false }));

    expect(runner.progress.status).toBe('running');
    // Waiting, not failed: the same stop is planned again, never skipped.
    runner.onCharacter(state());
    expect(walked).toEqual(['Arena', 'Arena']);
  });

  it('lingers longer where a stop asks for it', () => {
    let clock = 1_000_000;
    const { planner: p, walked } = planner();
    const runner = new LoopRunner(p, {}, () => clock);
    runner.start({ name: 'L', stops: [{ room: 'Arena', linger: 30 }, { room: 'Road' }] }, state());
    runner.onWalkEnded(true, null, state());
    expect(walked).toEqual(['Arena']);
    clock += 10_000;
    vi.advanceTimersByTime(10_000);
    runner.onCharacter(state());
    expect(walked).toEqual(['Arena']);
    clock += 30_000;
    vi.advanceTimersByTime(30_000);
    expect(walked).toEqual(['Arena', 'Road']);
  });
});

describe('when it cannot get there', () => {
  it('skips a stop whose walk the game refused, and keeps the loop', () => {
    const { notices, kinds, notice } = noticeLog();
    const { planner: p, walked } = planner();
    const runner = new LoopRunner(p, { notice });
    runner.start(loop, state());
    expect(walked).toEqual(['Arena']);
    // The walk to Arena failed outright — a refused exit, not a fight.
    runner.onWalkEnded(false, 'the game refused s', state());
    // The loop moves on to Road rather than replanning the same failure.
    expect(walked).toEqual(['Arena', 'Road']);
    expect(runner.progress.status).toBe('running');
    const skipping = t('automation.loops.skippingStop', {
      stopName: 'Arena',
      why: 'the game refused s'
    });
    expect(notices).toContain(skipping);
    expect(kinds[notices.indexOf(skipping)]).toBe('loop-fail');
  });

  it('tries the next stop, and gives up after three failures in a row', () => {
    const notices: string[] = [];
    const { planner: p, walked } = planner({ routeTo: () => 'no route' });
    const runner = new LoopRunner(p, { notice: (m) => notices.push(m) });
    runner.start(loop, state());
    expect(walked).toEqual([]);
    expect(runner.progress.status).toBe('stopped');
    expect(notices.at(-1)).toContain('no route');
  });

  /*
   * Todo 20261105-1440-01: Rayzor's loop refused three stops in one tick from
   * the Dark Cavern, and only the last refusal was said.
   */
  it('says each stop it skipped, then gives up naming the room it planned from', () => {
    const { notices, kinds, notice } = noticeLog();
    const refusals: RefusedLeg[] = [];
    const refusedTo = (stop: string): Route => ({
      steps: [],
      cost: 0,
      blocked: true,
      reason: `no way to ${stop}`
    });
    const { planner: p } = planner({
      routeTo: (stop) => refusedTo(stop.name),
      walk: (r) => r.reason ?? null,
      hereNow: () => '1/1514'
    });
    const three: Loop = { name: 'L', stops: [{ room: 'A' }, { room: 'B' }, { room: 'C' }] };
    const runner = new LoopRunner(p, { notice, legRefused: (leg) => refusals.push(leg) });
    runner.start(three, state());
    // Positive control: every leg was refused, and each refusal was kept.
    expect(refusals.map((leg) => [leg.from, leg.stop, leg.reason])).toEqual([
      ['1/1514', 'A', 'no way to A'],
      ['1/1514', 'B', 'no way to B'],
      ['1/1514', 'C', 'no way to C']
    ]);
    expect(notices.slice(1)).toEqual([
      t('automation.loops.skippingStop', { stopName: 'A', why: 'no way to A' }),
      t('automation.loops.skippingStop', { stopName: 'B', why: 'no way to B' }),
      t('automation.loops.stopped', {
        reason: t('automation.loops.giveUpFrom', {
          stopName: 'C',
          from: '1/1514',
          why: 'no way to C'
        })
      })
    ]);
    expect(kinds.slice(1)).toEqual(['loop-fail', 'loop-fail', 'loop-fail']);
    expect(runner.progress.status).toBe('stopped');
  });

  /*
   * Todo 20261105-1440-02: the stop on failed legs is an event `LoopRetry`
   * hears after it is said, and whether anything will try again is published
   * with the lap.
   */
  it('says it gave up after the stop is said, and publishes whether anything tries again', () => {
    const order: string[] = [];
    const published: boolean[] = [];
    let final = false;
    const { planner: p } = planner({
      routeTo: () => 'no way there',
      hereNow: () => '1/1514'
    });
    const runner = new LoopRunner(p, {
      notice: (message) => void order.push(message),
      gaveUp: (reason) => {
        order.push(`gave up: ${reason}`);
        final = true;
      },
      givenUp: () => final,
      progress: (progress) => void published.push(progress.gaveUp)
    });
    runner.start({ name: 'L', stops: [{ room: 'A' }] }, state());
    // One stop, three failed legs in a row: skipped twice, then the stop.
    const reason = t('automation.loops.giveUpFrom', {
      stopName: 'A',
      from: '1/1514',
      why: 'no way there'
    });
    expect(order.slice(-2)).toEqual([
      t('automation.loops.stopped', { reason }),
      `gave up: ${reason}`
    ]);
    // The stop itself published before the event answered; the publish after it carries the answer.
    expect(published.slice(-2)).toEqual([false, true]);
    expect(runner.progress.gaveUp).toBe(true);
    // A lap walked on again has not given up, whatever the event's owner still holds.
    runner.resume(state({ inCombat: true }), 'player');
    expect(runner.progress).toMatchObject({ status: 'running', gaveUp: false });
  });

  it('says where each leg the walker took was planned from, and nothing for a refused one', () => {
    let at: string | null = '1/1';
    const planned: Array<string | null> = [];
    const { planner: p } = planner({ hereNow: () => at });
    const runner = new LoopRunner(p, { legPlanned: (from) => void planned.push(from) });
    runner.start(loop, state());
    expect(planned).toEqual(['1/1']);
    at = '1/10';
    reachNext(runner);
    expect(planned).toEqual(['1/1', '1/10']);
    const refusing = new LoopRunner(planner({ walk: () => 'a door is shut' }).planner, {
      legPlanned: (from) => void planned.push(from)
    });
    refusing.start(loop, state());
    // Positive control: the lap ran out of legs and stopped, having planned none.
    expect(refusing.progress.status).toBe('stopped');
    expect(planned).toHaveLength(2);
  });

  /*
   * The reported failure, at the level it is decided.
   *
   * A loop walked a penniless character into a 5-gold toll gate over and over,
   * because `wealth` was never handed to the router and the toll's price was
   * never read — so the route came back *unblocked* and there was nothing to
   * stop. With both fixed the route is blocked, `Walker.start` refuses it, and
   * the loop stops naming the number the player can act on rather than
   * grinding against a gate.
   */
  it('stops and names the gate when a stop is behind one it cannot pay', () => {
    const notices: string[] = [];
    const { planner: p, walked } = planner({
      walk: () => 'Town Gates charges a toll of 5 gold, and you have nothing'
    });
    const runner = new LoopRunner(p, { notice: (m) => notices.push(m) });
    runner.start(loop, state());
    expect(walked).toEqual([]);
    expect(runner.progress.status).toBe('stopped');
    expect(runner.progress.reason).toContain('5 gold');
  });

  it('stops when the character leaves the realm', () => {
    const { planner: p } = planner();
    const runner = new LoopRunner(p, {});
    runner.start(loop, state());
    runner.onCharacter(state({ phase: 'unknown' }));
    expect(runner.progress).toMatchObject({
      status: 'stopped',
      reason: t('automation.loops.reasonLeftRealm')
    });
  });

  it('yields to the player', () => {
    const { planner: p } = planner();
    const runner = new LoopRunner(p, {});
    runner.start(loop, state());
    runner.notePlayerMoved();
    // The dictionary, not the words: the copy is the user's to reword.
    expect(runner.progress).toMatchObject({
      status: 'stopped',
      reason: t('automation.walk.reasonPlayerTookOver')
    });
  });
});

/**
 * The places the lap still owes, which is what the map marks for a loop.
 *
 * Deliberately the *stops* and not the rooms between them: a leg is planned
 * when it is walked, so a line drawn ahead over the whole lap would be a route
 * the runner is under no obligation to take. The leg being walked draws itself
 * through `WalkProgress.path`.
 */
describe('the stops a lap still owes', () => {
  const abc: Loop = { name: 'ABC', stops: [{ room: 'A' }, { room: 'B' }, { room: 'C' }] };
  const rooms = (over: Partial<LoopPlanner> = {}) =>
    planner({
      roomOf: (stop) => ({ A: '1/1', B: '1/2', C: '1/3' })[stop.name] ?? null,
      ...over
    });

  it('lists the stop being walked to first, then the rest of the lap', () => {
    const runner = new LoopRunner(rooms().planner, {});
    runner.start(abc, state());
    expect(runner.progress.remainingStops).toEqual(['1/1', '1/2', '1/3']);
  });

  /* Todo 1523: every stop the card lists opens its room, and one nobody placed stays a name. */
  it('names every stop with the room it was placed at, and none where it was not', () => {
    const runner = new LoopRunner(
      rooms({ roomOf: (stop) => (stop.name === 'B' ? null : '1/1') }).planner,
      {}
    );
    runner.start(abc, state());
    expect(runner.progress.everyStop).toEqual([
      { name: 'A', room: { map: 1, room: 1 } },
      { name: 'B', room: null },
      { name: 'C', room: { map: 1, room: 1 } }
    ]);
  });

  it('drops a stop as the lap reaches it', () => {
    const runner = new LoopRunner(rooms().planner, {});
    runner.start(abc, state());
    reachNext(runner);
    expect(runner.progress.remainingStops).toEqual(['1/2', '1/3']);
  });

  /* A lap is the list run through once, however it is walked — the same
     sentence the lap counter uses. Marking a stop twice on one map would say
     nothing about which visit is owed. */
  it('stops at the end of the lap rather than running on round the next', () => {
    const runner = new LoopRunner(rooms().planner, {});
    runner.start(abc, state());
    reachNext(runner);
    reachNext(runner);
    expect(runner.progress.remainingStops).toEqual(['1/3']);
  });

  /* A bounce loop walked back down the list owes the stops *before* it. */
  it('reads a reversed bounce loop back down its own list', () => {
    const runner = new LoopRunner(rooms().planner, {});
    runner.start({ ...abc, bounce: true }, state());
    reachNext(runner);
    expect(runner.progress.remainingStops).toEqual(['1/2', '1/3']);
    runner.reverse();
    expect(runner.progress.remainingStops).toEqual(['1/2', '1/1']);
  });

  /*
   * A name the realm cannot settle — thirteen rooms are called Town Gates —
   * has no room to mark, and guessing one would put a ring on a place the lap
   * is not going. The rest of the lap is still drawn.
   */
  it('leaves out a stop the realm could not place, and keeps the ones it could', () => {
    const runner = new LoopRunner(
      rooms({ roomOf: (stop) => (stop.name === 'B' ? null : { A: '1/1', C: '1/3' }[stop.name]!) })
        .planner,
      {}
    );
    runner.start(abc, state());
    expect(runner.progress.remainingStops).toEqual(['1/1', '1/3']);
  });

  /*
   * A stopped lap owes nothing. Its name and its reason survive — the card
   * still says why it ended — but a map that went on marking its stops would
   * be drawing a lap nothing is walking.
   */
  it('owes nothing once the lap has been forgotten, and everything again on the next one', () => {
    const runner = new LoopRunner(rooms().planner, {});
    runner.start(abc, state());
    expect(runner.progress.remainingStops).not.toEqual([]);
    runner.reset();
    expect(runner.progress.remainingStops).toEqual([]);
    runner.start(abc, state());
    expect(runner.progress.remainingStops).toEqual(['1/1', '1/2', '1/3']);
  });

  /*
   * A stopped lap is not drawn, and it has not forgotten anything.
   *
   * These are two questions and they have different answers, which is why they
   * are two accessors: the map must not ring a lap the client is not walking
   * — a picture of a plan nobody is following is worse than none — while the
   * lap itself keeps its place for the play that picks it back up, and
   * `heading` is what `SessionManager.startMoving` measures the wander from.
   */
  it('stops being drawn while the lap is stopped, without forgetting its place', () => {
    const runner = new LoopRunner(rooms().planner, {});
    runner.start(abc, state());
    runner.stop('asked');
    expect(runner.progress.remainingStops).toEqual([]);
    expect(runner.heading).toBe('1/1');
    expect(runner.progress).toMatchObject({ status: 'stopped', stop: 1, stops: 3 });
  });
});

/*
 * The card's controls. Stop keeps the loop and its place — a stop is a pause
 * that may or may not be permanent; resume plans afresh from wherever the
 * character is; skip gives up on a stop; reverse is only a thing a bounce loop
 * can do. The leg being walked is the caller's to end — the runner never
 * touches the walker — so nothing here asserts on the walker.
 */
describe('the loop card’s controls', () => {
  const bounce: Loop = {
    name: 'Bounce',
    stops: [{ room: 'A' }, { room: 'B' }, { room: 'C' }],
    bounce: true
  };

  it('stops where it is, decides nothing while stopped, and walks on from here on resume', () => {
    const { planner: p, walked } = planner();
    const runner = new LoopRunner(p, {});
    runner.start(loop, state());
    runner.stop('asked');
    expect(runner.progress.status).toBe('stopped');
    expect(runner.progress.name).toBe('Arena');
    // A fight ending or a room arriving while stopped moves nothing.
    runner.onWalkEnded(true, null, state());
    runner.onCharacter(state());
    vi.advanceTimersByTime(10_000);
    expect(walked).toEqual(['Arena']);
    expect(runner.resume(state(), 'player')).toBeNull();
    expect(runner.progress.status).toBe('running');
    // Planned again from where the character is, not from the pause.
    expect(walked).toEqual(['Arena', 'Arena']);
  });

  /* Resume had the same hole a mid-fight start did: it read the fight into
     `fighting` and then planned anyway. Resumed mid-fight, the loop holds and
     walks on when the fight ends. */
  it('resumed mid-fight, it waits for the fight before walking', () => {
    const { planner: p, walked } = planner();
    const runner = new LoopRunner(p, {});
    runner.start(loop, state());
    runner.stop('asked');
    expect(runner.resume(state({ inCombat: true }), 'player')).toBeNull();
    expect(runner.progress).toMatchObject({ status: 'running', hold: 'fight' });
    expect(walked).toEqual(['Arena']);
    runner.onCharacter(state());
    expect(walked).toEqual(['Arena', 'Arena']);
  });

  it('refuses to resume a lap that is running', () => {
    const { planner: p } = planner();
    const runner = new LoopRunner(p, {});
    runner.start(loop, state());
    expect(runner.resume(state(), 'player')).toBe(t('automation.loops.refusalNotStopped'));
  });

  /* Stopping twice is idempotent, and the first reason is the one that stands:
     the second call is a control pressed again, not a new thing going wrong. */
  it('keeps the first reason when stopped twice', () => {
    const { planner: p } = planner();
    const runner = new LoopRunner(p, {});
    runner.start(loop, state());
    runner.stop('asked');
    runner.stop('asked again');
    expect(runner.progress).toMatchObject({ status: 'stopped', reason: 'asked' });
  });

  it('reverses a bounce loop and refuses a plain one', () => {
    const { planner: p } = planner();
    const runner = new LoopRunner(p, {});
    runner.start(bounce, state());
    expect(runner.progress.bounce).toBe(true);
    expect(runner.progress.forward).toBe(true);
    expect(runner.reverse()).toBeNull();
    expect(runner.progress.forward).toBe(false);

    const plain = new LoopRunner(planner().planner, {});
    plain.start(loop, state());
    expect(plain.reverse()).toBe(t('automation.loops.refusalNotBounce'));
  });

  it('refuses every control while nothing is looping', () => {
    const runner = new LoopRunner(planner().planner, {});
    expect(runner.reverse()).toBe(t('automation.loops.refusalNotLooping'));
    expect(runner.resume(state(), 'player')).toBe(t('automation.loops.refusalNotStopped'));
  });

  /*
   * The dwell's end is deliberately *not* published. It was `Leaving in 2s` on
   * the card, beside a chip already saying `running`, `fighting` or `resting` —
   * the same fact twice, the second time in the words that explain it. What is
   * published is the hold, which is what the chip draws.
   */
  it('reports the stop by name and what it is holding for', () => {
    const { planner: p } = planner();
    const runner = new LoopRunner(p, {}, () => 1_000_000);
    const fighting = state({ inCombat: true });
    runner.start(loop, state());
    expect(runner.progress.stopName).toBe('Arena');
    expect(runner.progress.startedAt).toBe(1_000_000);
    runner.onWalkEnded(true, null, state());
    runner.onCharacter(fighting);
    expect(runner.progress.hold).toBe('fight');
    runner.onCharacter(state());
    expect(runner.progress.hold).toBeNull();
  });

  it('claims experience made only from a number it had at the start', () => {
    const { planner: p } = planner();
    const runner = new LoopRunner(p, {});
    runner.start(loop, state());
    expect(runner.progress.expAtStart).toBeNull();
    const known = state({ progress: { ...structuredClone(EMPTY_CHARACTER).progress, exp: 4_200 } });
    const second = new LoopRunner(planner().planner, {});
    second.start(loop, known);
    expect(second.progress.expAtStart).toBe(4_200);
  });

  // Todo 127: the hunt's expectation rides on the run it started, and not on the next.
  it('shows what the hunt expected of the run until the next start', () => {
    const { planner: p } = planner();
    const runner = new LoopRunner(p, {}, () => 1_000_000);
    const expected = {
      perHour: 12_000,
      from: 'formula' as const,
      mob: 'orc',
      roundsPerKill: 2,
      perRound: 5
    };
    runner.expect(expected);
    expect(runner.progress.expected).toBeNull();
    runner.start(loop, state());
    runner.expect(expected);
    expect(runner.progress.expected).toEqual(expected);
    runner.start(loop, state());
    expect(runner.progress.expected).toBeNull();
  });
});

describe('an errand', () => {
  /* The pack ran short and `Supplies` is walking the character to a shop:
     the lap is held, not ended, and it plans on from the shop afterwards. */
  it('holds the lap, books nothing against the stop, and walks on from wherever it ends', () => {
    const { planner: p, walked } = planner();
    const notices: string[] = [];
    const runner = new LoopRunner(p, { notice: (m) => notices.push(m) });
    runner.start(loop, state());
    expect(walked).toEqual(['Arena']);

    runner.noteErrand();
    expect(runner.progress).toMatchObject({ status: 'running', hold: 'errand' });
    // The errand's walk supersedes the leg; what ends here is neither an
    // arrival nor a failure.
    runner.onWalkEnded(false, 'superseded', state());
    runner.onCharacter(state());
    expect(walked).toEqual(['Arena']);
    expect(runner.progress.status).toBe('running');

    runner.noteErrandOver();
    expect(runner.progress.hold).toBeNull();
    runner.onCharacter(state());
    expect(walked).toEqual(['Arena', 'Arena']);
    expect(notices).toContain(t('automation.loops.heldForErrand'));
  });

  /* Reported 2026-09-03 as "why does it keep doing rm", and measured in
     `logs/2026-09-03_22-46-50_festus.mudcap.jsonl`: five `rm`s, exactly
     `maxLocates`, 5.0s apart to the millisecond, all inside a 31-step walk to
     a General Store. The errand began while the lap was dwelling at a stop —
     which is the only time it *can* begin, since `Supplies.consider` refuses
     while anything else has the character — and the dwell timer was the one
     way into `advance` that never asked whether the errand had it. The dwell
     lapsed, `step` consumed a stop the lap never visited, and `advance` then
     read the errand's own moves as its own swallowed one, once per two
     `locateWaitMs` until the budget ran out. On a realm without the word, each
     of those is the client saying "rm" out loud in the room. */
  it('takes the character out of a dwell without spending a stop or an rm', () => {
    let located = 0;
    // The wire is quiet until the errand's own route starts stepping — which
    // is the whole point: `Supplies` will not begin one otherwise.
    let shopping = false;
    const { planner: p, walked } = planner({ moveInFlight: () => shopping });
    const runner = new LoopRunner(p, { locate: () => (located += 1) });
    runner.start(loop, state());
    // Arrived at the first stop: the dwell is armed and the lap is standing
    // still, which is the state `Supplies` starts an errand from.
    runner.onWalkEnded(true, null, state());
    expect(walked).toEqual(['Arena']);
    runner.noteErrand();
    shopping = true;

    // The dwell lapses mid-errand, and long after it the errand's route is
    // still stepping — `moveInFlight` answers the wire, not this loop.
    vi.advanceTimersByTime(60_000);
    expect(located).toBe(0);
    expect(walked).toEqual(['Arena']);
    expect(runner.progress).toMatchObject({ status: 'running', hold: 'errand', stop: 1 });

    // Back from the shop, and the lap goes on to the *next* stop: the dwell it
    // sat out was served, exactly as an escape's hold serves it.
    shopping = false;
    runner.noteErrandOver();
    runner.onCharacter(state());
    expect(walked).toEqual(['Arena', 'Road']);
    expect(located).toBe(0);
  });

  it('is nothing to a loop that is not running', () => {
    const { planner: p } = planner();
    const runner = new LoopRunner(p, {});
    runner.noteErrand();
    expect(runner.progress.hold).toBeNull();
    runner.noteErrandOver();
    expect(runner.progress.status).toBe('idle');
  });

  it('is outranked by the player resuming the lap', () => {
    const { planner: p, walked } = planner();
    const runner = new LoopRunner(p, {});
    runner.start(loop, state());
    runner.noteErrand();
    runner.stop('asked');
    runner.resume(state(), 'player');
    expect(runner.progress.hold).toBeNull();
    expect(walked).toEqual(['Arena', 'Arena']);
  });
});

/*
 * MegaMUD's `MinExpRate`: a lap that has stopped working looks exactly like one
 * that is working for as long as nobody is watching. Judged after the grace,
 * from an anchor that moves on start, resume and coming back online, so the
 * walk out of town and an hour offline are not the measurement.
 */
describe('the experience floor', () => {
  const walkWith = (minExpPerHour: number) => ({
    ...DEFAULT_CONFIG.automation.walk,
    minExpPerHour
  });
  const earned = (exp: number) => state({ progress: { ...EMPTY_CHARACTER.progress, exp } });
  const GRACE = DEFAULT_CONFIG.automation.walk.expRateGraceMinutes * 60_000;

  it('stops the lap out loud once the rate has fallen under the floor, after the grace', () => {
    let clock = 1_000_000;
    const { planner: p } = planner();
    const { notices, kinds, notice } = noticeLog();
    const runner = new LoopRunner(p, { notice }, () => clock);
    runner.configure(
      DEFAULT_CONFIG.automation.health,
      DEFAULT_CONFIG.automation.movement,
      walkWith(1000)
    );
    runner.start(loop, earned(5000));
    // Under the floor but inside the grace: the walk out of town is not the measurement.
    clock += GRACE / 2;
    runner.onCharacter(earned(5050));
    expect(runner.progress.status).toBe('running');
    // Past the grace at 50 experience in the time: far under 1000 an hour.
    clock += GRACE;
    runner.onCharacter(earned(5050));
    expect(runner.progress.status).toBe('stopped');
    expect(runner.progress.reason).toContain('1000');
    expect(notices.some((line) => line.includes('1000'))).toBe(true);
    expect(kinds.at(-1)).toBe('loop-rate-floor');
  });

  it('leaves a lap alone with no floor, or while the rate holds', () => {
    let clock = 1_000_000;
    const { planner: p } = planner();
    const off = new LoopRunner(p, {}, () => clock);
    off.configure(
      DEFAULT_CONFIG.automation.health,
      DEFAULT_CONFIG.automation.movement,
      walkWith(0)
    );
    off.start(loop, earned(5000));
    clock += GRACE * 2;
    off.onCharacter(earned(5000));
    expect(off.progress.status).toBe('running');

    const earning = new LoopRunner(planner().planner, {}, () => clock);
    earning.configure(
      DEFAULT_CONFIG.automation.health,
      DEFAULT_CONFIG.automation.movement,
      walkWith(1000)
    );
    earning.start(loop, earned(5000));
    clock += GRACE * 2;
    // Two grace periods at 30 minutes each is an hour: 5,000 made is 5,000 an hour.
    earning.onCharacter(earned(10_000));
    expect(earning.progress.status).toBe('running');
  });

  /* Unread is never low. */
  it('judges nothing while the experience figure has never been read', () => {
    let clock = 1_000_000;
    const runner = new LoopRunner(planner().planner, {}, () => clock);
    runner.configure(
      DEFAULT_CONFIG.automation.health,
      DEFAULT_CONFIG.automation.movement,
      walkWith(1000)
    );
    runner.start(loop, state());
    clock += GRACE * 2;
    runner.onCharacter(state());
    expect(runner.progress.status).toBe('running');
  });

  /* Soul, themajorbbs, 2026-11-28: the first prompt back in the realm said
     Exp=40,979,316 and `exp` a line later 45,379,316, a quest reward the
     prompt never counts. Measured from the prompt, the card read 6.7M an hour. */
  it('measures from the first checked figure, never a prompt `exp` has not checked', () => {
    let clock = 1_000_000;
    const published: LoopProgress[] = [];
    const runner = new LoopRunner(
      planner().planner,
      { progress: (progress) => void published.push(progress) },
      () => clock
    );
    const read = (exp: number, expBehind: number | null) =>
      state({
        progress: { ...EMPTY_CHARACTER.progress, exp },
        statline: { ...EMPTY_CHARACTER.statline, exp: exp - (expBehind ?? 0), expBehind }
      });
    runner.start(loop, read(45_000_000, 4_400_000));
    runner.noteOffline();
    runner.noteOnline();
    runner.onCharacter(read(40_979_316, null));
    // The card is told the old anchor is gone, not left measuring from it.
    expect(published.at(-1)?.rateFrom).toBeNull();
    runner.onCharacter(read(45_379_316, 4_400_000));
    expect(published.at(-1)?.rateFrom).toEqual({ at: clock, exp: 45_379_316 });

    const fresh = new LoopRunner(planner().planner, {}, () => clock);
    fresh.start(loop, read(40_979_316, null));
    expect(fresh.progress).toMatchObject({ expAtStart: null, rateFrom: null });
    clock += 1_000;
    fresh.onCharacter(read(45_379_316, 4_400_000));
    expect(fresh.progress).toMatchObject({
      expAtStart: 45_379_316,
      rateFrom: { at: clock, exp: 45_379_316 }
    });
  });
});

/*
 * A lair on a slower clock than the ring around it is standing on only some of
 * the laps, and the Hunting card prices it that way — `1,2,3,1,2,1,2,3` rather
 * than room 3 every lap. The runner walked the detour every lap regardless, so
 * the rate the card promised was not the rate the lap earned (todo 15).
 *
 * `dueStop` is the decision and `loops.test.ts` holds it whole; these are the
 * runner's own half: when a stop counts as cleared, and that a lap with no
 * clocks anywhere walks exactly as it always did.
 */
describe('a stop that states its own clock', () => {
  const clocked: Loop = {
    name: 'Ring',
    stops: [
      { room: 'Arena', every: 30 },
      { room: 'Road', every: 600 }
    ]
  };
  /** A room holding one monster the realm placed. */
  const withMonster = (): CharacterState => {
    const base = state();
    return {
      ...base,
      room: {
        ...base.room,
        occupants: [
          {
            name: 'giant rat',
            kind: 'mob',
            disposition: null,
            uncertain: false,
            costly: 'never',
            charmed: false,
            petrified: false,
            hidden: false,
            free: false
          }
        ]
      }
    };
  };

  /** Walks the lap round once: arrive, clear the room, dwell out. */
  const lap = (runner: LoopRunner, clear: boolean): void => {
    runner.onWalkEnded(true, null, state());
    if (clear) {
      runner.onCharacter(withMonster());
      runner.onCharacter(state());
    }
    vi.advanceTimersByTime(2_100);
  };

  it('walks the slow stop on the first lap and skips it on the next', () => {
    const { planner: p, walked } = planner();
    const runner = new LoopRunner(p, {});
    runner.start(clocked, state());
    expect(walked).toEqual(['Arena']);

    // Arena cleared, so its clock starts; Road has never been cleared, and a
    // stop with no elapsed time is walked rather than guessed at.
    lap(runner, true);
    expect(walked).toEqual(['Arena', 'Road']);

    // Road cleared too. Neither clock has come round, so the soonest is taken
    // — Arena at 30 seconds, not Road's ten minutes.
    lap(runner, true);
    expect(walked).toEqual(['Arena', 'Road', 'Arena']);

    // And again: the slow stop stays skipped for as long as its clock runs.
    lap(runner, true);
    expect(walked).toEqual(['Arena', 'Road', 'Arena', 'Arena']);
  });

  /*
   * A lap that found the room empty resets nothing: the clock was wrong, or
   * somebody else took the kill, and writing *now* into it would sit the
   * character out of a lair that is standing.
   */
  it('does not start the clock on a visit that found the room empty', () => {
    const { planner: p, walked } = planner();
    const runner = new LoopRunner(p, {});
    runner.start(clocked, state());
    lap(runner, true); // Arena cleared
    lap(runner, false); // Road entered and empty
    // Road was never cleared, so it is still due and is walked again rather
    // than waiting out ten minutes for a room the client has never emptied.
    expect(walked).toEqual(['Arena', 'Road', 'Road']);
  });

  /*
   * Picking by refill (`byRefill`, Yang's lobsters, 2026-12-20): a room found
   * empty once its clock is up is looked at again in `refillRecheckSeconds`,
   * and the lap walks on to another room meanwhile, saying so; the positive
   * control is the same lap without `byRefill`, which walks the empty room
   * again at once.
   */
  it('walks on from a refill loop room found empty and looks at it again soon', () => {
    const reef = (byRefill: boolean): Loop => ({
      name: 'Reef',
      ...(byRefill ? { byRefill: true } : {}),
      stops: [
        { room: 'Arena', every: 150 },
        { room: 'Road', every: 150 }
      ]
    });
    const said: string[] = [];
    const { planner: p, walked } = planner();
    const runner = new LoopRunner(p, { notice: (text) => said.push(text) });
    runner.start(reef(true), state());
    lap(runner, true); // Arena cleared
    lap(runner, false); // Road due (never cleared) and empty: looked at again soon
    // Road is looked at again soon, but the lap stands in it, so it walks on to Arena.
    expect(walked).toEqual(['Arena', 'Road', 'Arena']);
    expect(said.some((text) => text.includes('Road'))).toBe(true);

    const { planner: q, walked: plain } = planner();
    const control = new LoopRunner(q, {});
    control.start(reef(false), state());
    lap(control, true);
    lap(control, false);
    expect(plain).toEqual(['Arena', 'Road', 'Road']);
  });

  /*
   * Except a boss's clock: hours, so a lair found empty (somebody else's
   * kill) is looked at again after `emptyRecheckSeconds`, not every lap.
   */
  it('looks again at an empty boss after the recheck, not every lap', () => {
    const { planner: p, walked } = planner();
    const runner = new LoopRunner(p, {});
    const boss: Loop = {
      name: 'Ring and boss',
      stops: [
        { room: 'Arena', every: 30 },
        { room: 'Throne', every: 28_800 }
      ]
    };
    runner.start(boss, state());
    lap(runner, true); // Arena cleared
    lap(runner, false); // Throne entered and empty
    expect(walked).toEqual(['Arena', 'Throne', 'Arena']);
    // Arena's clock comes round and the throne stays skipped meanwhile.
    vi.advanceTimersByTime(30_000);
    lap(runner, true);
    expect(walked.at(-1)).toBe('Arena');
    // Past the recheck the throne is due again.
    vi.advanceTimersByTime(600_000);
    lap(runner, true);
    expect(walked.at(-1)).toBe('Throne');
  });

  /*
   * A boss loop (`arriveAfter`, Soul's lobsters and bosses, 2026-12-18): the
   * boss's clock comes from the fight log's last kill, so a lap started after a
   * restart stays on the ring rather than walking out to a boss killed an hour
   * ago; the positive control is the same lap with no kill on record.
   */
  it('seeds a boss loop clock from the last kill and stays on the ring meanwhile', async () => {
    const boss: Loop = {
      name: 'Ring and boss',
      arriveAfter: 120,
      stops: [{ room: 'Arena' }, { room: 'Road' }, { room: 'Throne', every: 10_800 }]
    };
    const run = async (killed: boolean): Promise<string[]> => {
      const { planner: p, walked } = planner({
        killedAt: async () => new Map(killed ? [[2, Date.now() - 3_600_000]] : [])
      });
      const runner = new LoopRunner(p, {});
      runner.start(boss, state());
      await Promise.resolve();
      await Promise.resolve();
      lap(runner, true);
      lap(runner, true);
      // Leaving the throne reads its kill again before the next stop is picked.
      for (let i = 0; i < 10; i++) await Promise.resolve();
      return walked;
    };
    // No kill on record: the boss is due now and comes before the ring.
    expect(await run(false)).toEqual(['Arena', 'Throne', 'Arena']);
    expect(await run(true)).toEqual(['Arena', 'Road', 'Arena']);
  });

  /*
   * Soul at the Sandbar (2026-12-21): the king crab killed at 04:01 and the
   * room left with giant crabs in it, so the visit started no clock and the
   * next lap walked back at 04:18. Leaving a clocked stop reads its kill again.
   */
  it('starts a boss clock from the kill when its room is left with its lair in it', async () => {
    const boss: Loop = {
      name: 'Ring and boss',
      arriveAfter: 120,
      stops: [{ room: 'Arena' }, { room: 'Road' }, { room: 'Throne', every: 10_800 }]
    };
    const flush = async (): Promise<void> => {
      for (let i = 0; i < 10; i++) await Promise.resolve();
    };
    const kills = new Map<number, number>();
    const { planner: p, walked } = planner({ killedAt: async () => new Map(kills) });
    const runner = new LoopRunner(p, {});
    runner.start(boss, state());
    await flush();
    lap(runner, true); // Arena
    expect(walked.at(-1)).toBe('Throne');
    // The boss dies; its lair stays, so the room is never left empty.
    runner.onWalkEnded(true, null, state());
    runner.onCharacter(withMonster());
    kills.set(2, Date.now());
    vi.advanceTimersByTime(120_000);
    await flush();
    expect(walked.at(-1)).toBe('Arena');
    lap(runner, true);
    // Positive control: without the kill read again, Throne is walked again here.
    expect(walked.slice(-2)).toEqual(['Arena', 'Road']);
  });

  /*
   * Rayzor's necromancer (2026-12-27): the leg needs a potion of levitation and
   * a raft each trip, and was skipped for the ring.
   */
  describe('a leg to a stop with a clock that needs something fetched', () => {
    const boss: Loop = {
      name: 'Ring and boss',
      arriveAfter: 60,
      stops: [{ room: 'Arena' }, { room: 'Road' }, { room: 'Throne', every: 7_200 }]
    };
    const rooms: Record<string, string> = { Arena: '1/10', Road: '1/11', Throne: '1/12' };
    const begin = (needs: () => LegNeeds) => {
      const asked: string[] = [];
      const { planner: p, walked } = planner({ roomOf: (stop) => rooms[stop.name] ?? null });
      const runner = new LoopRunner(p, {
        legNeeds: (_leg, to) => {
          asked.push(to);
          const answer = needs();
          if (answer.kind === 'held') runner.noteErrand();
          return answer;
        }
      });
      runner.start(boss, state());
      lap(runner, true);
      return { runner, walked, asked };
    };

    it('holds the lap, and walks to the stop once the trip gives it back', () => {
      let answer: LegNeeds = { kind: 'held' };
      const { runner, walked, asked } = begin(() => answer);
      expect(walked).toEqual(['Arena']);
      expect(asked).toEqual(['1/12']);
      expect(runner.progress.hold).toBe('errand');
      // The trip's own walk ending is no arrival of the lap's.
      runner.onWalkEnded(true, null, state());
      expect(walked).toEqual(['Arena']);
      answer = { kind: 'go' };
      runner.noteErrandOver();
      runner.onCharacter(state());
      expect(walked).toEqual(['Arena', 'Throne']);
    });

    it('goes back to the ring when it is refused, and asks nothing for the ring itself', () => {
      const { runner, walked, asked } = begin(() => ({ kind: 'refused', why: 'no potion' }));
      expect(walked).toEqual(['Arena', 'Arena']);
      lap(runner, true);
      expect(walked).toEqual(['Arena', 'Arena', 'Road']);
      expect(asked).toEqual(['1/12']);
    });
  });

  /*
   * The positive control for both: a loop with no clocks stated anywhere walks
   * the list as written, which is what every loop written by hand does.
   */
  it('walks a loop with no clocks exactly as it did before', () => {
    const { planner: p, walked } = planner();
    const runner = new LoopRunner(p, {});
    runner.start(loop, state());
    lap(runner, true);
    lap(runner, true);
    lap(runner, true);
    expect(walked).toEqual(['Arena', 'Road', 'Arena', 'Road']);
  });

  /*
   * The cave bear's Small Cavern on two minutes, the lair on the way, and the
   * Newhaven Arena, where a new monster walks in as the last one dies and the
   * fight never ends (rayzor_cleric, 2026-12-11: eight minutes, no step sent).
   */
  describe('with a stop the lap stays at', () => {
    const bear: Loop = {
      name: 'Bear',
      stops: [{ room: 'Cavern', every: 120 }, { room: 'Entrance' }, { room: 'Arena', stay: true }]
    };
    /** A planner that also records whether each leg was started through a fight. */
    const through = () => {
      const legs: Array<[string, boolean]> = [];
      // Where the client places the character: the Arena, as `planner` names its room.
      const at: { room: string | null } = { room: '1/10' };
      const { planner: p } = planner({
        walk: (r, _kind, whileFighting) => {
          legs.push([r.steps.at(-1)!.name, whileFighting]);
          return null;
        },
        hereNow: () => at.room
      });
      return { p, legs, at };
    };
    /** Kills the bear, clears the Entrance and reaches the Arena. */
    const toTheArena = (runner: LoopRunner): void => {
      lap(runner, true);
      lap(runner, true);
      runner.onWalkEnded(true, null, state());
    };

    it('leaves the bear’s room as soon as it is cleared, and stays in the Arena past the dwell', () => {
      const { p, legs } = through();
      const runner = new LoopRunner(p, {});
      runner.start(bear, state());
      toTheArena(runner);
      expect(legs.map(([name]) => name)).toEqual(['Cavern', 'Entrance', 'Arena']);
      // The control: the stay is on, and the two seconds any other stop dwells have gone.
      vi.advanceTimersByTime(10_000);
      expect(runner.progress.wait).toMatchObject({ kind: 'stay', stop: 'Cavern' });
      expect(legs).toHaveLength(3);
    });

    it('walks out of the fight for the bear when its clock comes round, and says so', () => {
      const { p, legs } = through();
      const notices: string[] = [];
      const runner = new LoopRunner(p, { notice: (m) => notices.push(m) });
      runner.start(bear, state());
      toTheArena(runner);
      runner.onCharacter(state({ inCombat: true }));
      expect(runner.progress.hold).toBe('fight');
      vi.advanceTimersByTime(121_000);
      // Straight to the Cavern, past the Entrance, with the leg started through the fight.
      expect(legs.at(-1)).toEqual(['Cavern', true]);
      expect(runner.progress.wait).toBeNull();
      expect(notices).toContain(
        t('automation.loops.leavingStay', { room: 'Arena', stop: 'Cavern' })
      );
      // And not as a fight auto-combat will not fight, which is another reason.
      runner.onCharacter(state({ inCombat: true }));
      expect(notices).not.toContain(t('automation.loops.walkingOutOfFight'));
    });

    it('leaves the Arena’s fight for the bear while the client cannot place the character', () => {
      const { p, legs, at } = through();
      const runner = new LoopRunner(p, {});
      runner.start(bear, state());
      toTheArena(runner);
      at.room = null;
      runner.onCharacter(state({ inCombat: true }));
      vi.advanceTimersByTime(121_000);
      expect(legs.at(-1)).toEqual(['Cavern', true]);
    });

    /* The stay's clock lifts the fight hold in the stay's room and nowhere else. */
    it('is still held by a fight in another room when the clock comes round', () => {
      const { p, legs, at } = through();
      const runner = new LoopRunner(p, {});
      runner.start(bear, state());
      toTheArena(runner);
      // Carried one room off, and fighting there.
      at.room = '1/2';
      const fighting = state({ inCombat: true });
      runner.onCharacter(fighting);
      vi.advanceTimersByTime(121_000);
      runner.onCharacter(fighting);
      // The control: the clock has come round, and the wait is still the stay's.
      expect(runner.progress.wait?.until).toBeLessThanOrEqual(Date.now());
      expect(legs).toHaveLength(3);
      runner.onCharacter(state());
      expect(legs.at(-1)).toEqual(['Cavern', false]);
    });

    it('says at the start that a stay no clock would end is walked on from', () => {
      const { p } = through();
      const notices: string[] = [];
      const runner = new LoopRunner(p, { notice: (m) => notices.push(m) });
      runner.start(
        { name: 'No clock', stops: [{ room: 'Road' }, { room: 'Arena', stay: true }] },
        state()
      );
      expect(notices).toContain(t('automation.loops.stayIgnored', { room: 'Arena' }));
      runner.onWalkEnded(true, null, state());
      expect(runner.progress.wait).toBeNull();
    });

    it('is held by a fight again once it is out of the Arena', () => {
      const { p, legs, at } = through();
      const runner = new LoopRunner(p, {});
      runner.start(bear, state());
      toTheArena(runner);
      runner.onCharacter(state({ inCombat: true }));
      vi.advanceTimersByTime(121_000);
      expect(legs.at(-1)).toEqual(['Cavern', true]);
      // The Entrance has refilled and stops the leg there.
      at.room = '1/2';
      const fighting = state({ inCombat: true });
      runner.onWalkEnded(false, t('automation.walk.reasonCombat'), fighting);
      runner.onCharacter(fighting);
      expect(legs).toHaveLength(4);
      runner.onCharacter(state());
      expect(legs.at(-1)).toEqual(['Cavern', false]);
    });

    it('waits a minute in the bear’s room when it is not back, then looks again from the Arena', () => {
      const { p, legs } = through();
      const runner = new LoopRunner(p, {});
      runner.start(bear, state());
      runner.onWalkEnded(true, null, state());
      vi.advanceTimersByTime(10_000);
      expect(runner.progress.wait).toMatchObject({ kind: 'regen', stop: 'Cavern' });
      expect(legs).toHaveLength(1);
      vi.advanceTimersByTime(51_000);
      expect(legs.at(-1)?.[0]).toBe('Entrance');
      lap(runner, false);
      runner.onWalkEnded(true, null, state());
      // Thirty seconds from leaving the empty room, less the Entrance's dwell.
      const wait = runner.progress.wait;
      expect(wait?.kind).toBe('stay');
      expect((wait?.until ?? 0) - Date.now()).toBeGreaterThan(20_000);
      expect((wait?.until ?? 0) - Date.now()).toBeLessThanOrEqual(30_000);
      vi.advanceTimersByTime(30_100);
      expect(legs.at(-1)?.[0]).toBe('Cavern');
    });

    it('drops the wait when the lap is stopped', () => {
      const { p } = through();
      const runner = new LoopRunner(p, {});
      runner.start(bear, state());
      toTheArena(runner);
      expect(runner.progress.wait?.kind).toBe('stay');
      runner.stop('stopped by the player');
      expect(runner.progress.wait).toBeNull();
    });
  });
});

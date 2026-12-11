import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { t } from '../../app/i18n';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

import { LoopRunner, type LoopPlanner, type LoopProgress } from '../LoopRunner';
import { EMPTY_CHARACTER, type CharacterState } from '../../../shared/character';
import { DEFAULT_CONFIG } from '../../../shared/config';
import { DEFAULT_INTERNAL } from '../../../shared/internal';
import type { Loop } from '../../../shared/loops';
import { noticeLog } from './noticeLog';
import type { Route } from '../../../shared/world';
import type { RefusedLeg } from '../../../shared/refusedLeg';

const loop: Loop = { name: 'Arena', stops: [{ room: 'Arena' }, { room: 'Road' }] };

const route = (name: string): Route => ({
  steps: [
    { from: '1/1', to: '1/2', direction: 'n', command: 'n', name, requirement: null, dark: false }
  ],
  cost: 1,
  blocked: false
});

function state(over: Partial<CharacterState> = {}): CharacterState {
  return { ...structuredClone(EMPTY_CHARACTER), phase: 'in-game', ...over };
}

/** A planner that records what was asked for and answers as told. */
function planner(over: Partial<LoopPlanner> = {}) {
  const walked: string[] = [];
  const base: LoopPlanner = {
    routeTo: (stop) => route(stop.name),
    walk: (r) => {
      walked.push(r.steps.at(-1)!.name);
      return null;
    },
    here: () => false,
    moveInFlight: () => false,
    restInFlight: () => false,
    walking: () => false,
    // The stops of the fixture loop, so what the map would mark is testable
    // without a realm behind it.
    roomOf: (stop) => (stop.name === 'Arena' ? '1/10' : stop.name === 'Road' ? '1/11' : null),
    hereNow: () => '1/1',
    onLeg: () => false,
    onTheGround: () => false,
    ...over
  };
  return { planner: base, walked };
}

/** Reach the stop being walked to and wait out its dwell, so the lap heads for the next. */
function reachNext(runner: LoopRunner): void {
  runner.onWalkEnded(true, null, state());
  vi.advanceTimersByTime(2_100);
}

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

describe('losing its place', () => {
  it('asks where it is and tries again, rather than dying of a missing fact', () => {
    let located = 0;
    let lost = true;
    const { planner: p, walked } = planner({
      routeTo: (stop) => (lost ? t('session.loop.unknownRoom') : route(stop.name))
    });
    const runner = new LoopRunner(p, { locate: () => (located += 1) });
    runner.start(loop, state());
    expect(located).toBe(1);
    expect(walked).toEqual([]);
    expect(runner.progress.status).toBe('running');
    // The rm answered and the room resolved; the retry plans and walks.
    lost = false;
    vi.advanceTimersByTime(2_600);
    expect(walked).toEqual(['Arena']);
  });

  /*
   * Todo 759, `logs/2026-09-16_09-47-24_festus.mudcap.jsonl` t=13378496: a
   * move answered 56s late landed unplaced, followed by eight status lines in
   * one read. The ask armed `waiting`, every status line is a state change,
   * so each re-planned from the same unplaced room and asked again: five
   * `rm`s in 3ms, exactly `maxLocates`, before the first could be answered.
   */
  it('asks once and waits for the answer, however many lines arrive before it', () => {
    let located = 0;
    let at: string | null = null;
    const { planner: p, walked } = planner({
      routeTo: (stop) => (at === null ? t('session.loop.unknownRoom') : route(stop.name)),
      hereNow: () => at
    });
    const runner = new LoopRunner(p, { locate: () => (located += 1) });
    runner.start(loop, state());
    expect(located).toBe(1);
    for (let line = 0; line < 7; line += 1) runner.onCharacter(state());
    expect(located).toBe(1);
    expect(walked).toEqual([]);
    // Positive control: the answer places the character, and that line plans
    // the leg at once rather than waiting out the backstop.
    at = '1/1';
    runner.onCharacter(state());
    expect(walked).toEqual(['Arena']);
    // And the backstop is put down with the ask, or it plans the leg twice.
    vi.advanceTimersByTime(2_600);
    expect(walked).toEqual(['Arena']);
    expect(located).toBe(1);
  });

  /*
   * Todo 762: a lap started where the client cannot place the character runs
   * and asks, so the press reports it started. It used to hand back *I cannot
   * tell which room you are in* as a refusal over a lap that went on retrying.
   */
  it('reports a lap started unplaced as started, since it runs and asks', () => {
    let located = 0;
    const { planner: p } = planner({ routeTo: () => t('session.loop.unknownRoom') });
    const runner = new LoopRunner(p, { locate: () => (located += 1) });
    expect(runner.start(loop, state())).toBeNull();
    expect(located).toBe(1);
    expect(runner.progress.status).toBe('running');
    // And a resume from an unplaced room says the same thing.
    runner.stop('paused');
    expect(runner.resume(state(), 'player')).toBeNull();
    expect(located).toBe(2);
    expect(runner.progress.status).toBe('running');
  });

  /*
   * Todo 764: each ask is a wait of `locateWaitMs` for a room block to place
   * the character. On a realm with no locate word the ask is a step
   * (`PlacingStep`, 2026-11-11, tested there); here the ask is a stub. One
   * wait per ask, the whole budget, then the lap stops and says why. The
   * test above is the control: a room placing it mid-wait plans at once.
   */
  it('waits locateWaitMs per ask where the realm has no word, then stops out loud', () => {
    const { locateWaitMs: wait, maxLocates } = DEFAULT_INTERNAL.tuning.loop;
    let asks = 0;
    const { planner: p, walked } = planner({
      routeTo: () => t('session.loop.unknownRoom'),
      hereNow: () => null
    });
    const runner = new LoopRunner(p, { locate: () => void (asks += 1) });
    expect(runner.start(loop, state())).toBeNull();
    for (let ask = 1; ask <= maxLocates; ask += 1) {
      expect(asks).toBe(ask);
      vi.advanceTimersByTime(wait - 1);
      expect(asks).toBe(ask);
      expect(runner.progress.status).toBe('running');
      vi.advanceTimersByTime(1);
    }
    expect(asks).toBe(maxLocates);
    expect(walked).toEqual([]);
    expect(runner.progress.status).toBe('stopped');
    expect(runner.progress.reason).toContain(t('session.loop.unknownRoom'));
  });

  it('gives up after enough unanswered asks', () => {
    let located = 0;
    const { planner: p } = planner({
      routeTo: () => t('session.loop.unknownRoom')
    });
    const runner = new LoopRunner(p, { locate: () => (located += 1) });
    runner.start(loop, state());
    for (let i = 0; i < 12; i += 1) vi.advanceTimersByTime(2_600);
    expect(located).toBe(5);
    expect(runner.progress.status).toBe('stopped');
  });
});

/*
 * A character lying mortally wounded is handed no state, so nothing reaches
 * `onCharacter` to hold the lap, and its own clocks went on: the dwell lapsed
 * and walked a step the server refuses (`MoveCommand`) (todo 760).
 */
describe('on the ground', () => {
  it('lets the dwell lapse without leaving, and walks on once up', () => {
    let down = false;
    const { planner: p, walked } = planner({ onTheGround: () => down });
    const runner = new LoopRunner(p, {});
    runner.start(loop, state());
    runner.onWalkEnded(true, null, state());
    expect(walked).toEqual(['Arena']);
    down = true;
    vi.advanceTimersByTime(120_000);
    expect(walked).toEqual(['Arena']);
    expect(runner.progress.stop).toBe(1);
    // Positive control: up, and the next line takes the lap to the next stop.
    down = false;
    runner.onCharacter(state());
    expect(walked).toEqual(['Arena', 'Road']);
  });

  it('plans nothing on the locate retry either', () => {
    let down = false;
    let at: string | null = null;
    const { planner: p, walked } = planner({
      routeTo: (stop) => (at === null ? t('session.loop.unknownRoom') : route(stop.name)),
      hereNow: () => at,
      onTheGround: () => down
    });
    const runner = new LoopRunner(p, { locate: () => undefined });
    runner.start(loop, state());
    down = true;
    at = '1/1';
    vi.advanceTimersByTime(2_600);
    expect(walked).toEqual([]);
    down = false;
    runner.onCharacter(state());
    expect(walked).toEqual(['Arena']);
  });
});

describe('losing its place mid-walk', () => {
  it('asks where it is instead of counting a failure against the stop', () => {
    let located = 0;
    const { planner: p, walked } = planner();
    const runner = new LoopRunner(p, { locate: () => (located += 1) });
    runner.start(loop, state());
    expect(walked).toEqual(['Arena']);
    // The walk died of a lost location — the stop itself was never at fault.
    runner.onWalkEnded(false, t('automation.walk.reasonAmbiguous'), state());
    expect(located).toBe(1);
    expect(runner.progress.status).toBe('running');
    // The rm answered; the same stop is planned again.
    vi.advanceTimersByTime(2_600);
    expect(walked).toEqual(['Arena', 'Arena']);
  });

  /*
   * Todo 767: a step nothing answered is probed (`Claims`' stale probe, 3s),
   * `Location:` places the character by the realm's own coordinates, and the
   * walk still ends *nothing came back* at its 8s deadline. The ask here read
   * the walker's sentence, never the room, so a second `rm` went out to repeat
   * coordinates the realm had just stated. Planned again from them instead.
   */
  it('asks nothing when the realm has already stated the room', () => {
    const room = (resolvedBy: 'coordinates' | 'movement'): CharacterState =>
      state({
        room: { ...structuredClone(EMPTY_CHARACTER).room, map: 1, number: 1, resolvedBy }
      });
    const lost = t('automation.walk.reasonTimeout', { command: 'n' });
    let located = 0;
    const { planner: p, walked } = planner();
    const runner = new LoopRunner(p, { locate: () => (located += 1) });
    runner.start(loop, state());
    runner.onWalkEnded(false, lost, room('coordinates'));
    expect(located).toBe(0);
    expect(walked).toEqual(['Arena', 'Arena']);
    expect(runner.progress.status).toBe('running');
    // The positive control: a room only inferred, and the same ending asks.
    runner.onWalkEnded(false, lost, room('movement'));
    expect(located).toBe(1);
    expect(walked).toEqual(['Arena', 'Arena']);
  });

  /*
   * Stated before the step, and the step's probe not yet answered: the room is
   * still `coordinates`, but the claim is owed, so the lap waits it out rather
   * than planning from the room the step may have left (review, todo 767).
   */
  it('waits out a step still owed even where the room was stated before it', () => {
    let owed = true;
    let located = 0;
    const { planner: p, walked } = planner({ moveInFlight: () => owed });
    const runner = new LoopRunner(p, { locate: () => (located += 1) });
    owed = false;
    runner.start(loop, state());
    owed = true;
    const stated = state({
      room: {
        ...structuredClone(EMPTY_CHARACTER).room,
        map: 1,
        number: 1,
        resolvedBy: 'coordinates'
      }
    });
    runner.onWalkEnded(false, t('automation.walk.reasonTimeout', { command: 'n' }), stated);
    vi.advanceTimersByTime(DEFAULT_INTERNAL.tuning.loop.locateWaitMs * 3);
    expect(walked).toEqual(['Arena']);
    expect(located).toBe(0);
    // The claim settles, and the next beat plans from where it left the character.
    owed = false;
    vi.advanceTimersByTime(DEFAULT_INTERNAL.tuning.loop.locateWaitMs);
    expect(walked).toEqual(['Arena', 'Arena']);
    expect(located).toBe(0);
  });
});

/*
 * Running away is a hold, not an ending.
 *
 * The lap must not walk on at once — the room it ran out of is one room away,
 * and an escape's `e` answered by the loop's `w` two seconds later
 * is the measured death spiral (`logs/2026-09-02_09-58-25_festus...`). But it
 * must walk on eventually: a lap ends when the player stops it, when the
 * character dies, or when its stops fail wholesale, and automation working is
 * none of the three.
 */
describe('holding after an escape', () => {
  const at = (hp: number): CharacterState =>
    state({ vitals: { ...structuredClone(EMPTY_CHARACTER).vitals, hp, hpMax: 100 } });

  it('stands still for the settle and then walks the lap on', () => {
    const { planner: p, walked } = planner();
    const runner = new LoopRunner(p, {});
    runner.start(loop, at(100));
    runner.onWalkEnded(true, null, at(100));
    runner.noteEscaped();
    expect(runner.progress).toMatchObject({ status: 'running', hold: 'retreated', stop: 1 });
    // The dwell lapsing is not the hold lifting.
    vi.advanceTimersByTime(5_000);
    runner.onCharacter(at(100));
    expect(walked).toEqual(['Arena']);
    // Past the settle, and healthy: the lap picks up where it left off.
    vi.advanceTimersByTime(4_000);
    runner.onCharacter(at(100));
    expect(runner.progress.hold).toBeNull();
    expect(walked).toEqual(['Arena', 'Road']);
  });

  /* A player's attack is over when the server stops counting it (todo 78):
     the lap waits out the window, and a later blow moves its end on. */
  it('waits out the PvP window after a run from a player', () => {
    const { planner: p, walked } = planner();
    const runner = new LoopRunner(p, {});
    runner.start(loop, at(100));
    runner.onWalkEnded(true, null, at(100));
    runner.noteEscaped(Date.now() + 60_000);
    vi.advanceTimersByTime(30_000);
    // A second blow inside the window: its end moves on by its own figure.
    runner.notePvpWindow(Date.now() + 60_000);
    vi.advanceTimersByTime(45_000);
    runner.onCharacter(at(100));
    // Past the settle and the first window, still inside the second.
    expect(runner.progress.hold).toBe('retreated');
    expect(walked).toEqual(['Arena']);
    vi.advanceTimersByTime(16_000);
    runner.onCharacter(at(100));
    expect(runner.progress.hold).toBeNull();
    expect(walked).toEqual(['Arena', 'Road']);
  });

  /* Run away *and* hurt is the ordinary case, and the health ceiling outlives
     the settle: walking on at 40% is walking back into what the escape was for. */
  it('waits for the health as well as the clock', () => {
    const { planner: p, walked } = planner();
    const runner = new LoopRunner(p, {});
    runner.start(loop, at(100));
    runner.onWalkEnded(true, null, at(40));
    runner.noteEscaped();
    vi.advanceTimersByTime(30_000);
    runner.onCharacter(at(40));
    expect(walked).toEqual(['Arena']);
    runner.onCharacter(at(80));
    expect(walked).toEqual(['Arena', 'Road']);
  });

  /*
   * Rayzor, 2026-11-12: the run went under 35% mana at full health, the lap
   * walked on at health alone, and the first cast of the next fight ran
   * again, six times in a minute. With `restToMana` over the floor the lap
   * waits for it; under it, for the floor and the margin.
   */
  it('waits for mana after a run for mana', () => {
    const { planner: p, walked } = planner();
    const notices: string[] = [];
    const runner = new LoopRunner(p, { notice: (m) => notices.push(m) });
    const drained = (mana: number): CharacterState =>
      state({ vitals: { ...EMPTY_CHARACTER.vitals, hp: 100, hpMax: 100, mana, manaMax: 100 } });
    runner.configure({ ...DEFAULT_CONFIG.automation.health, restBelowMana: 0, restToMana: 0.55 });
    runner.start(loop, drained(100));
    runner.onWalkEnded(true, null, drained(30));
    runner.noteEscaped(0, 0.35);
    vi.advanceTimersByTime(30_000);
    runner.onCharacter(drained(40));
    runner.onCharacter(drained(50));
    expect(runner.progress.hold).toBe('retreated');
    expect(walked).toEqual(['Arena']);
    const said = t('automation.loops.heldForManaAfterEscape', { percent: '40%', target: '55%' });
    expect(notices.filter((m) => m === said)).toHaveLength(1);
    runner.onCharacter(drained(55));
    expect(walked).toEqual(['Arena', 'Road']);
  });

  /*
   * `fleeGoto.resume`: a teleport lands with no mana floor in the run, and the
   * lap waits for mana to the rest limit all the same, then walks on.
   */
  it('waits for mana to the rest limit after a teleport when asked to', () => {
    const { planner: p, walked } = planner();
    const runner = new LoopRunner(p, {});
    const drained = (mana: number): CharacterState =>
      state({ vitals: { ...EMPTY_CHARACTER.vitals, hp: 100, hpMax: 100, mana, manaMax: 100 } });
    runner.configure({ ...DEFAULT_CONFIG.automation.health, restBelowMana: 0.2, restToMana: 0.8 });
    runner.start(loop, drained(100));
    runner.onWalkEnded(true, null, drained(10));
    runner.noteEscaped(0, 0, true);
    vi.advanceTimersByTime(30_000);
    runner.onCharacter(drained(50));
    expect(runner.progress.hold).toBe('retreated');
    expect(walked).toEqual(['Arena']);
    runner.onCharacter(drained(80));
    expect(walked).toEqual(['Arena', 'Road']);
  });

  /* The control: where nothing runs for mana, the same mana walks on at health alone. */
  it('does not wait for mana where nothing runs for mana', () => {
    const { planner: p, walked } = planner();
    const runner = new LoopRunner(p, {});
    const drained = state({
      vitals: { ...EMPTY_CHARACTER.vitals, hp: 100, hpMax: 100, mana: 30, manaMax: 100 }
    });
    runner.start(loop, drained);
    runner.onWalkEnded(true, null, drained);
    runner.noteEscaped();
    vi.advanceTimersByTime(30_000);
    runner.onCharacter(drained);
    expect(walked).toEqual(['Arena', 'Road']);
  });

  /* A `safe-haven` escape walks the character home while the loop is held. That
     walk is not the lap's: it is neither an arrival at the stop nor the stop
     failing, and nothing of the loop's own may be planned across it. */
  it('leaves the retreat walk alone, and does not plan across it', () => {
    let retreating = true;
    const { planner: p, walked } = planner({ walking: () => retreating });
    const runner = new LoopRunner(p, {});
    runner.start(loop, at(100));
    runner.onWalkEnded(true, null, at(100));
    runner.noteEscaped();
    // The retreat arrives somewhere the lap never chose.
    runner.onWalkEnded(true, null, at(100));
    expect(runner.progress).toMatchObject({ hold: 'retreated', stop: 1, laps: 0 });
    vi.advanceTimersByTime(30_000);
    runner.onCharacter(at(100));
    expect(walked).toEqual(['Arena']);
    retreating = false;
    runner.onCharacter(at(100));
    expect(walked).toEqual(['Arena', 'Road']);
  });

  /* The player asking for the lap back outranks the beat it is taking — and
     `resume` plans afresh for the stop it is pointed at, as it always has. */
  it('lets go when the player resumes a stopped loop', () => {
    const { planner: p, walked } = planner();
    const runner = new LoopRunner(p, {});
    runner.start(loop, at(100));
    runner.onWalkEnded(true, null, at(100));
    runner.noteEscaped();
    runner.stop('asked');
    expect(runner.resume(at(100), 'player')).toBeNull();
    expect(runner.progress.hold).toBeNull();
    expect(walked).toEqual(['Arena', 'Arena']);
  });
});

describe('holding while hurt', () => {
  const hurt = (hp: number): CharacterState =>
    state({ vitals: { ...structuredClone(EMPTY_CHARACTER).vitals, hp, hpMax: 100 } });

  it('stands still under the floor and resumes only once mended', () => {
    const { planner: p, walked } = planner();
    const runner = new LoopRunner(p, {});
    runner.start(loop, hurt(100));
    runner.onWalkEnded(true, null, hurt(30));
    runner.onCharacter(hurt(30));
    vi.advanceTimersByTime(10_000);
    // The dwell lapsed but the character is at 30%: nothing moves.
    expect(walked).toEqual(['Arena']);
    // Half-mended is not mended; hysteresis holds.
    runner.onCharacter(hurt(50));
    vi.advanceTimersByTime(5_000);
    expect(walked).toEqual(['Arena']);
    runner.onCharacter(hurt(75));
    expect(walked).toEqual(['Arena', 'Road']);
  });

  /*
   * Rayzor, OCI 2026-12-09: health fell under the floor mid-leg and came back
   * on the line a step landed; a second leg was planned over the one still
   * walking, and each step went twice.
   */
  it('plans no second leg over the one still walking when a hold taken mid-leg lets go', () => {
    let walking = true;
    const { planner: p, walked } = planner({ walking: () => walking });
    const runner = new LoopRunner(p, {});
    runner.start(loop, hurt(100));
    expect(walked).toEqual(['Arena']);
    runner.onCharacter(hurt(30));
    expect(runner.progress.hold).toBe('health');
    runner.onCharacter(hurt(90));
    expect(runner.progress.hold).toBeNull();
    expect(walked).toEqual(['Arena']);
    // The leg arrives, and the lap goes on from there as it always did.
    walking = false;
    runner.onWalkEnded(true, null, hurt(90));
    vi.advanceTimersByTime(2_100);
    expect(walked).toEqual(['Arena', 'Road']);
  });

  /*
   * festus, 2026-10-03 (todo 20): a heal's `*Combat Off*` left three monsters
   * in the room with no fight on the books, and the hold said it was resting.
   * Nothing rests beside a monster; an occupant nobody placed counts as one.
   */
  it('does not say it is resting with something else in the room', () => {
    const { planner: p } = planner();
    const notices: string[] = [];
    const runner = new LoopRunner(p, { notice: (m) => notices.push(m) });
    runner.start(loop, hurt(100));
    runner.onWalkEnded(true, null, hurt(30));
    const beside = hurt(30);
    runner.onCharacter({
      ...beside,
      room: {
        ...beside.room,
        occupants: [
          {
            name: 'big stitched zombie',
            kind: 'unknown',
            disposition: null,
            uncertain: true,
            costly: 'never',
            charmed: false,
            petrified: false,
            hidden: false,
            free: false
          }
        ]
      }
    });
    expect(notices.at(-1)).toBe(t('automation.loops.tooHurtBeside'));
    expect(notices).not.toContain(t('automation.loops.tooHurt'));
  });

  it('says it is resting in a room with nothing else in it (the control)', () => {
    const { planner: p } = planner();
    const { notices, kinds, notice } = noticeLog();
    const runner = new LoopRunner(p, { notice });
    runner.start(loop, hurt(100));
    runner.onWalkEnded(true, null, hurt(30));
    runner.onCharacter(hurt(30));
    expect(notices.at(-1)).toBe(t('automation.loops.tooHurt'));
    expect(kinds.at(-1)).toBe('loop-vitals-hold');
  });

  /*
   * The floors are the character's, not the client's: a caster pausing at 60%
   * and walking on at 90% is the configuration this exists for, and the pair
   * still behaves as a pair.
   */
  it('holds and resumes at the floors it was configured with', () => {
    const { planner: p, walked } = planner();
    const runner = new LoopRunner(p, {});
    runner.configure({
      ...DEFAULT_CONFIG.automation.health,
      restBelow: 0.6,
      restTo: 0.9
    });
    runner.start(loop, hurt(100));
    runner.onWalkEnded(true, null, hurt(55));
    runner.onCharacter(hurt(55));
    vi.advanceTimersByTime(10_000);
    // 55% would have marched under the old fixed 35%; this character pauses.
    expect(walked).toEqual(['Arena']);
    runner.onCharacter(hurt(75));
    vi.advanceTimersByTime(5_000);
    // 75% would have resumed at the old fixed 70%; this character waits for 90.
    expect(walked).toEqual(['Arena']);
    runner.onCharacter(hurt(90));
    expect(walked).toEqual(['Arena', 'Road']);
  });

  /*
   * `restTo: 0` means the single sit-down to `Recovery`, and it is what
   * `statedTheRestCeiling` has written into every existing file that states a
   * health block -- so for a lap it is the *common* case rather than a corner
   * of one. Read literally it is a zero-width band: resume at exactly the
   * health it paused at, and the next hit puts it straight back. So an
   * uncapped rest resumes a margin above the floor.
   */
  it('resumes a margin above the floor when no ceiling is set', () => {
    const { planner: p, walked } = planner();
    const runner = new LoopRunner(p, {});
    runner.configure({ ...DEFAULT_CONFIG.automation.health, restBelow: 0.6, restTo: 0 });
    runner.start(loop, hurt(100));
    runner.onWalkEnded(true, null, hurt(55));
    runner.onCharacter(hurt(55));
    vi.advanceTimersByTime(10_000);
    expect(walked).toEqual(['Arena']);
    /*
     * The floor itself is *not* enough. This is the regression: touching 60
     * would have resumed the march at the very figure it paused at, and the
     * next blow would have paused it again.
     */
    runner.onCharacter(hurt(60));
    vi.advanceTimersByTime(5_000);
    expect(walked).toEqual(['Arena']);
    runner.onCharacter(hurt(65));
    vi.advanceTimersByTime(5_000);
    expect(walked).toEqual(['Arena']);
    // 0.6 + the 0.1 margin.
    runner.onCharacter(hurt(70));
    expect(walked).toEqual(['Arena', 'Road']);
  });

  /* A floor high enough that the margin would overshoot must still let the lap
     go again, or a character configured to rest at 95% never walks. */
  it('never asks for more than full health', () => {
    const { planner: p, walked } = planner();
    const runner = new LoopRunner(p, {});
    runner.configure({ ...DEFAULT_CONFIG.automation.health, restBelow: 0.95, restTo: 0 });
    runner.start(loop, hurt(100));
    runner.onWalkEnded(true, null, hurt(50));
    runner.onCharacter(hurt(50));
    vi.advanceTimersByTime(10_000);
    expect(walked).toEqual(['Arena']);
    runner.onCharacter(hurt(100));
    expect(walked).toEqual(['Arena', 'Road']);
  });

  /* Todo 148: Auto-Rest off walks the lap on hurt; the test above is the positive control. */
  it('never pauses with Auto-Rest off', () => {
    const { planner: p, walked } = planner();
    const runner = new LoopRunner(p, {});
    runner.configure({ ...DEFAULT_CONFIG.automation.health, restBelow: 0.6, autoRest: false });
    runner.start(loop, hurt(100));
    runner.onWalkEnded(true, null, hurt(55));
    runner.onCharacter(hurt(55));
    vi.advanceTimersByTime(2_100);
    expect(walked).toEqual(['Arena', 'Road']);
  });

  it('never pauses when told 0', () => {
    const { planner: p, walked } = planner();
    const runner = new LoopRunner(p, {});
    runner.configure({ ...DEFAULT_CONFIG.automation.health, restBelow: 0, restTo: 0 });
    runner.start(loop, hurt(100));
    runner.onWalkEnded(true, null, hurt(5));
    runner.onCharacter(hurt(5));
    vi.advanceTimersByTime(2_100);
    expect(walked).toEqual(['Arena', 'Road']);
  });

  it('an unknown maximum holds nothing', () => {
    const { planner: p, walked } = planner();
    const runner = new LoopRunner(p, {});
    runner.start(loop, state());
    reachNext(runner);
    expect(walked).toEqual(['Arena', 'Road']);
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

/*
 * `*Combat Off*` arrives before the room the last step reached, which is
 * exactly when a loop wants to plan the next leg. Measured 2026-08-30: it
 * planned from the room the character had left, sent that room's exit a second
 * time, and the refusal earned by the duplicate was booked against the step
 * behind it — two false edges and a dead loop in ninety seconds.
 */
describe('a move still on the wire', () => {
  it('waits rather than planning from the room being left', () => {
    let inFlight = true;
    const { planner: p, walked } = planner({ moveInFlight: () => inFlight });
    const runner = new LoopRunner(p, {});
    runner.start(loop, state());

    expect(walked).toEqual([]);
    expect(runner.progress.status).toBe('running');

    // The room lands, which is a state change, and the leg is planned from it.
    inFlight = false;
    runner.onCharacter(state());
    expect(walked).toEqual(['Arena']);
  });

  it('does not count the wait as a failure against the stop', () => {
    let inFlight = true;
    const { planner: p, walked } = planner({ moveInFlight: () => inFlight });
    const runner = new LoopRunner(p, {});
    runner.start(loop, state());
    // Three waits — `MAX_FAILURES` — and the loop is still running, because
    // waiting for a fact that is arriving is not a stop that could not be
    // reached.
    for (let tick = 0; tick < 3; tick += 1) runner.onCharacter(state());
    expect(runner.progress.status).toBe('running');

    inFlight = false;
    runner.onCharacter(state());
    expect(walked).toEqual(['Arena']);
  });

  /*
   * Todo 764: the move's own claim asks (`Claims`' stale probe), and the
   * backstop asking as well sent a second `rm` for one silence. The lap waits
   * the claim out, however long, and plans once it is settled.
   */
  it('leaves a move nothing answers to its own probe, and plans once it is settled', () => {
    let inFlight = true;
    const located: number[] = [];
    const { planner: p, walked } = planner({ moveInFlight: () => inFlight });
    const runner = new LoopRunner(p, { locate: () => located.push(1) });
    runner.start(loop, state());

    vi.advanceTimersByTime(30_000);
    expect(located).toHaveLength(0);
    expect(walked).toEqual([]);
    expect(runner.progress.status).toBe('running');
    // Positive control: the claim written off on a quiet wire, and the next
    // backstop plans the leg with no line to wake it.
    inFlight = false;
    vi.advanceTimersByTime(2_600);
    expect(walked).toEqual(['Arena']);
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
 * The character stands wherever the socket went, with whatever was in the
 * room; a router rebooting is none of the three things that end a lap. Before
 * this the leg the socket ended was booked as a failed stop and the next dial
 * reset the loop to nothing, so a character dialled back in stood in a lair
 * all night with the lap gone from the card.
 */
describe('losing the connection', () => {
  it('holds the lap, books nothing against the stop, and walks on from here when the character is back', () => {
    const { planner: p, walked } = planner();
    const notices: string[] = [];
    const runner = new LoopRunner(p, { notice: (m) => notices.push(m) });
    runner.start(loop, state());
    expect(walked).toEqual(['Arena']);

    runner.noteOffline();
    expect(runner.progress).toMatchObject({ status: 'running', hold: 'offline', stop: 1 });
    expect(runner.carried).toBe(true);
    expect(notices).toContain(t('automation.loops.heldOffline'));
    // The walker is stopped after the hold is taken: the leg the socket ended
    // is not a failed stop, so the lap is still pointed at Arena.
    runner.onWalkEnded(
      false,
      t('session.walk.stoppedConnectionClosed'),
      state({ phase: 'unknown' })
    );
    expect(runner.progress).toMatchObject({ status: 'running', stop: 1, hold: 'offline' });
    // Neither the closed socket nor the next connection's login screens are
    // the character leaving the realm.
    runner.onCharacter(state({ phase: 'unknown' }));
    expect(runner.progress.status).toBe('running');
    expect(walked).toEqual(['Arena']);

    runner.noteOnline();
    expect(runner.carried).toBe(false);
    runner.onCharacter(state());
    expect(walked).toEqual(['Arena', 'Arena']);
    expect(runner.progress).toMatchObject({ status: 'running', hold: null, stop: 1 });
    expect(notices).toContain(t('automation.loops.walkingOnAfterReconnect'));
  });

  it('a dwell the loss interrupted goes on to the next stop when the character is back', () => {
    const { planner: p, walked } = planner();
    const runner = new LoopRunner(p, {});
    runner.start(loop, state());
    runner.onWalkEnded(true, null, state());
    runner.noteOffline();
    // The dwell lapses while offline, and nothing is planned into a closed socket.
    vi.advanceTimersByTime(5_000);
    expect(walked).toEqual(['Arena']);
    runner.noteOnline();
    runner.onCharacter(state());
    // The stop was reached before the loss, so the lap goes on to Road rather
    // than walking back into the one it was standing in.
    expect(walked).toEqual(['Arena', 'Road']);
  });

  /* `noteOffline` puts the dwell's timer down, and an empty lair at night
     changes nothing for minutes — so the timer has to come back with the
     character, for whatever is left of the dwell. */
  it('gives an interrupted dwell its timer back for what is left of it', () => {
    const { planner: p, walked } = planner();
    const runner = new LoopRunner(p, {});
    runner.start(loop, state());
    runner.onWalkEnded(true, null, state());
    runner.noteOffline();
    vi.advanceTimersByTime(500);
    runner.noteOnline();
    runner.onCharacter(state());
    // 1.5s of the 2s dwell remain, and the stream says nothing more.
    expect(walked).toEqual(['Arena']);
    vi.advanceTimersByTime(1_600);
    expect(walked).toEqual(['Arena', 'Road']);
  });

  it('a stopped lap keeps its place across it, and resumes by hand from here', () => {
    const { planner: p, walked } = planner();
    const runner = new LoopRunner(p, {});
    runner.start(loop, state());
    runner.stop('asked');
    runner.noteOffline();
    expect(runner.carried).toBe(true);
    // A stopped loop is not waiting for anything, so it reports no hold.
    expect(runner.progress).toMatchObject({ status: 'stopped', hold: null });
    expect(runner.resume(state({ phase: 'unknown' }), 'player')).toBe(
      t('automation.loops.refusalNotInRealm')
    );
    runner.noteOnline();
    expect(runner.carried).toBe(false);
    expect(runner.progress.status).toBe('stopped');
    expect(runner.resume(state(), 'player')).toBeNull();
    expect(walked).toEqual(['Arena', 'Arena']);
  });

  /* Back in the realm but not yet placed: the card offers Resume, and a leg
     planned from an unknown room would spend the locate budget on a question
     the entry probe has already asked. */
  it('resumed before the character is placed, it waits to be', () => {
    const { planner: p, walked } = planner();
    const runner = new LoopRunner(p, {});
    runner.start(loop, state());
    runner.stop('asked');
    runner.noteOffline();
    expect(runner.resume(state(), 'player')).toBeNull();
    expect(runner.progress).toMatchObject({ status: 'running', hold: 'offline' });
    expect(walked).toEqual(['Arena']);
    runner.noteOnline();
    runner.onCharacter(state());
    expect(walked).toEqual(['Arena', 'Arena']);
  });

  /* `Supplies.abandon` releases the loop after the socket has gone; the loop
     must not announce walking on from a shop it never reached. */
  it('lets an errand the loss ended go, silently', () => {
    const { planner: p } = planner();
    const notices: string[] = [];
    const runner = new LoopRunner(p, { notice: (m) => notices.push(m) });
    runner.start(loop, state());
    runner.noteErrand();
    expect(runner.progress.hold).toBe('errand');
    runner.noteOffline();
    expect(runner.progress.hold).toBe('offline');
    runner.noteErrandOver();
    expect(notices).not.toContain(t('automation.loops.walkingOnAfterErrand'));
    expect(runner.progress.hold).toBe('offline');
  });

  /* Before the loss the player's route had superseded the leg and the lap sat
     dormant under it; the pick-up hands the route back to the walker first,
     and waking the lap here would plan a leg straight over it. */
  it('stays dormant under a route that has the character, and wakes when it ends', () => {
    let walking = false;
    const { planner: p, walked } = planner({ walking: () => walking });
    const runner = new LoopRunner(p, {});
    runner.start(loop, state());
    expect(walked).toEqual(['Arena']);
    runner.noteOffline();
    walking = true;
    runner.noteOnline();
    runner.onCharacter(state());
    expect(walked).toEqual(['Arena']);
    expect(runner.progress).toMatchObject({ status: 'running', hold: null });
    // The route arrives; the lap books it as before and goes on from there.
    walking = false;
    reachNext(runner);
    expect(walked).toEqual(['Arena', 'Road']);
  });

  it('does not claim to walk on while the health floor still holds it', () => {
    const { planner: p, walked } = planner();
    const notices: string[] = [];
    const runner = new LoopRunner(p, { notice: (m) => notices.push(m) });
    runner.configure({ ...DEFAULT_CONFIG.automation.health, restBelow: 0.5, restTo: 0.8 });
    runner.start(loop, state());
    const hurt = state({ vitals: { ...EMPTY_CHARACTER.vitals, hp: 20, hpMax: 100 } });
    runner.onCharacter(hurt);
    expect(runner.progress.hold).toBe('health');
    runner.noteOffline();
    runner.noteOnline();
    runner.onCharacter(hurt);
    expect(notices).not.toContain(t('automation.loops.walkingOnAfterReconnect'));
    expect(runner.progress.hold).toBe('health');
    expect(walked).toEqual(['Arena']);
    // Mended is the line that says it walks on, as it always was.
    runner.onCharacter(state({ vitals: { ...EMPTY_CHARACTER.vitals, hp: 90, hpMax: 100 } }));
    expect(notices).toContain(t('automation.loops.mended'));
    expect(walked).toEqual(['Arena', 'Arena']);
  });

  /* The beat's clock is a pre-outage timestamp, so it would let go on the
     first line back with a second, contradictory line about the retreat. */
  it('ends the beat after an escape with the socket', () => {
    const { planner: p, walked } = planner();
    const notices: string[] = [];
    const runner = new LoopRunner(p, { notice: (m) => notices.push(m) });
    runner.start(loop, state());
    runner.noteEscaped();
    expect(runner.progress.hold).toBe('retreated');
    runner.noteOffline();
    runner.noteOnline();
    runner.onCharacter(state());
    expect(notices).not.toContain(t('automation.loops.walkingOnAfterEscape'));
    expect(walked).toEqual(['Arena', 'Arena']);
  });

  it('is put down by the player, offline or not', () => {
    const { planner: p } = planner();
    const runner = new LoopRunner(p, {});
    runner.start(loop, state());
    runner.noteOffline();
    runner.stop(t('session.walk.stoppedByPlayer'));
    expect(runner.carried).toBe(false);
    expect(runner.progress.status).toBe('stopped');
  });

  it('is nothing to a loop that is not running', () => {
    const { planner: p } = planner();
    const runner = new LoopRunner(p, {});
    runner.noteOffline();
    expect(runner.carried).toBe(false);
    expect(runner.progress.status).toBe('idle');
  });

  /*
   * The party's wait lives in the process and walks on when the party is
   * back. Rayzor's lap, stopped for Yang at a reconnect, was carried stopped
   * through a restart and stood six hours after Yang had rejoined.
   */
  it('carries a lap the party stopped as running, to a relaunch and over a lost link', () => {
    const { planner: p, walked } = planner();
    const runner = new LoopRunner(p, {});
    runner.start(loop, state());
    runner.stop('Waiting for Yang to rejoin the party', 'party-wait');
    expect(runner.place).toMatchObject({ running: true, reason: null });

    const next = new LoopRunner(planner().planner, {});
    next.carry(runner.place!);
    expect(next.progress).toMatchObject({ status: 'running', hold: 'offline' });

    runner.noteOffline();
    expect(runner.progress).toMatchObject({ status: 'running', hold: 'offline' });
    runner.noteOnline();
    runner.onCharacter(state());
    expect(walked).toEqual(['Arena', 'Arena']);
  });

  it('keeps a lap stopped once the party’s wait lets go of it without walking on', () => {
    const { planner: p } = planner();
    const runner = new LoopRunner(p, {});
    runner.start(loop, state());
    runner.stop('Waiting for Yang to rejoin the party', 'party-wait');
    runner.release();
    expect(runner.place).toMatchObject({
      running: false,
      reason: 'Waiting for Yang to rejoin the party'
    });
    runner.noteOffline();
    expect(runner.progress.status).toBe('stopped');
  });

  it('keeps a lap stopped when another stop lands over the party’s', () => {
    const { planner: p } = planner();
    const runner = new LoopRunner(p, {});
    runner.start(loop, state());
    runner.stop('Waiting for Yang to rejoin the party', 'party-wait');
    runner.stop(t('session.loop.stoppedLeftRealm'));
    expect(runner.place).toMatchObject({ running: false });
  });

  it('keeps a lap stopped when a death restates the party’s stop', () => {
    const { planner: p } = planner();
    const runner = new LoopRunner(p, {});
    runner.start(loop, state());
    runner.stop('Waiting for Yang to rejoin the party', 'party-wait');
    runner.restate(t('session.loop.stoppedDied'));
    expect(runner.place).toMatchObject({ running: false, reason: t('session.loop.stoppedDied') });
  });
});

/*
 * Conditions as waits between legs — the loop's half of the gate the walker
 * holds within a leg, reading the one predicate (`afflictionHolding`). The chip
 * and the tab say which condition, because a lap standing still blind that
 * read `running` would be the card saying the opposite of what is happening.
 */
describe('waiting out a condition between legs', () => {
  it('holds the lap while blind, says which, and lets go when sight returns', () => {
    const { planner: p, walked } = planner();
    const notices: string[] = [];
    const runner = new LoopRunner(p, { notice: (m) => notices.push(m) });
    runner.configure(DEFAULT_CONFIG.automation.health, DEFAULT_CONFIG.automation.movement);
    runner.start(loop, state());
    const legs = walked.length;
    runner.onCharacter(state({ afflictions: { ...EMPTY_CHARACTER.afflictions, blind: 'yes' } }));
    expect(runner.progress).toMatchObject({ status: 'running', hold: 'blind' });
    expect(notices).toContain(t('automation.loops.afflicted'));
    vi.advanceTimersByTime(5_000);
    expect(walked.length).toBe(legs);
    runner.onCharacter(state());
    expect(runner.progress.hold).toBeNull();
    expect(notices).toContain(t('automation.loops.afflictionOver'));
  });

  /*
   * The lap's half of `tuning.walk.heldFallbackMs`, and why it needs one of
   * its own: the walker's probe is the step it re-sends, and a lap held
   * *between* legs is walking nothing to probe with. So the release here is a
   * release into the next leg — silent, because the condition has not passed
   * and the leg is how the lap finds out.
   */
  it('plans the next leg again once a hold nothing ends has stood long enough', () => {
    let clock = 1_000_000;
    const { planner: p, walked } = planner();
    const notices: string[] = [];
    const runner = new LoopRunner(p, { notice: (m) => notices.push(m) }, () => clock);
    runner.configure(DEFAULT_CONFIG.automation.health, DEFAULT_CONFIG.automation.movement);
    runner.start(loop, state());
    const legs = walked.length;
    const held = state({ afflictions: { ...EMPTY_CHARACTER.afflictions, held: 'yes' } });
    runner.onCharacter(held);
    expect(runner.progress.hold).toBe('held');
    runner.onCharacter(held);
    expect(walked.length).toBe(legs);

    clock += DEFAULT_INTERNAL.tuning.walk.heldFallbackMs;
    runner.onCharacter(held);
    expect(runner.progress.hold).toBeNull();
    expect(walked.length).toBeGreaterThan(legs);
    expect(notices).not.toContain(t('automation.loops.afflictionOver'));
  });

  /*
   * And the same bound for poison and blindness (todo 23).
   *
   * The argument never turned on which condition it was: a stated affliction
   * whose *ending* the client cannot read holds the lap for ever. Measured —
   * a poisoned character stood at full health in a cave for two and a half
   * minutes, because the poison's wear-off was being read as a spell buff
   * ending. The pattern is fixed; this is what makes the next unread ending a
   * pause rather than a deadlock.
   */
  it.each(['poisoned', 'blind', 'confused'] as const)(
    'plans the next leg again once a %s hold has stood long enough',
    (condition) => {
      let clock = 1_000_000;
      const { planner: p, walked } = planner();
      const runner = new LoopRunner(p, {}, () => clock);
      runner.configure(DEFAULT_CONFIG.automation.health, DEFAULT_CONFIG.automation.movement);
      runner.start(loop, state());
      const legs = walked.length;
      const stuck = state({
        afflictions: { ...EMPTY_CHARACTER.afflictions, [condition]: 'yes' }
      });
      runner.onCharacter(stuck);
      expect(runner.progress.hold).toBe(condition);
      runner.onCharacter(stuck);
      expect(walked.length).toBe(legs);

      clock += DEFAULT_INTERNAL.tuning.walk.heldFallbackMs;
      runner.onCharacter(stuck);
      expect(runner.progress.hold).toBeNull();
      expect(walked.length).toBeGreaterThan(legs);
    }
  );

  /* Confusion, MegaMUD's `IgnoreConfusion` (todo 809): the same wait, said the same way. */
  it('holds the lap while confused, says so, and lets go when it clears', () => {
    const { planner: p, walked } = planner();
    const notices: string[] = [];
    const runner = new LoopRunner(p, { notice: (m) => notices.push(m) });
    runner.configure(DEFAULT_CONFIG.automation.health, DEFAULT_CONFIG.automation.movement);
    runner.start(loop, state());
    const legs = walked.length;
    runner.onCharacter(state({ afflictions: { ...EMPTY_CHARACTER.afflictions, confused: 'yes' } }));
    expect(runner.progress).toMatchObject({ status: 'running', hold: 'confused' });
    expect(notices).toContain(t('automation.loops.afflicted'));
    vi.advanceTimersByTime(5_000);
    expect(walked.length).toBe(legs);
    runner.onCharacter(state({ afflictions: { ...EMPTY_CHARACTER.afflictions, confused: 'no' } }));
    expect(runner.progress.hold).toBeNull();
    expect(notices).toContain(t('automation.loops.afflictionOver'));
  });

  it('walks on confused when the movement block says so', () => {
    const { planner: p } = planner();
    const runner = new LoopRunner(p, {});
    runner.configure(DEFAULT_CONFIG.automation.health, {
      ...DEFAULT_CONFIG.automation.movement,
      walkWhileConfused: true
    });
    runner.start(loop, state());
    runner.onCharacter(state({ afflictions: { ...EMPTY_CHARACTER.afflictions, confused: 'yes' } }));
    expect(runner.progress.hold).toBeNull();
  });

  it('walks on blind when the movement block says so', () => {
    const { planner: p } = planner();
    const runner = new LoopRunner(p, {});
    runner.configure(DEFAULT_CONFIG.automation.health, {
      ...DEFAULT_CONFIG.automation.movement,
      walkWhileBlind: true
    });
    runner.start(loop, state());
    runner.onCharacter(state({ afflictions: { ...EMPTY_CHARACTER.afflictions, blind: 'yes' } }));
    expect(runner.progress.hold).toBeNull();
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
 * Measured live 2026-09-13 (Vaelor, 74 HP, `restBelow: 0.6`, the Sewer circuit):
 * a fight ended at 27 HP, `Recovery` asked for a rest, *You are now resting*
 * came back, and 157 ms later the lap sent the next step. Twice in one run.
 * This pins that the runner itself holds a granted rest under the floor. It
 * did: the culprit was a session whose runner was never `configure`d and so
 * held at the default 0.35 while `Recovery` rested at the profile's 0.6
 * (todo 106) — the runner is the one module built without its config.
 */
describe('a rest that landed, and the lap that stepped into it', () => {
  const hurt = (over: Partial<CharacterState> = {}): CharacterState =>
    state({
      vitals: { ...structuredClone(EMPTY_CHARACTER).vitals, hp: 27, hpMax: 74 },
      ...over
    });

  it('does not step out of a granted rest while under the floor', () => {
    let resting = false;
    const { planner: p, walked } = planner({ restInFlight: () => resting });
    const runner = new LoopRunner(p, {});
    runner.configure({ ...DEFAULT_CONFIG.automation.health, restBelow: 0.6, restTo: 0 });
    // Started mid-fight at full health: held for the fight.
    expect(runner.start(loop, state({ inCombat: true }))).toBeNull();
    expect(walked).toEqual([]);
    // The fight ends at 27/74 with the rest already asked for.
    resting = true;
    runner.onCharacter(hurt());
    expect(walked).toEqual([]);
    // `(Resting)` arrives: the ask window closes and the health is still 36%.
    resting = false;
    runner.onCharacter(hurt({ vitals: { ...hurt().vitals, resting: true } }));
    vi.advanceTimersByTime(5_000);
    expect(walked).toEqual([]);
    expect(runner.progress.hold).toBe('health');
    // Mended: the leg goes out — the positive control.
    runner.onCharacter(state({ vitals: { ...hurt().vitals, hp: 70, resting: false } }));
    expect(walked).toEqual(['Arena']);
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
});

/* Todo 825: a lap waits for mana as it waits for health, from `restBelowMana` to `restToMana`. */
describe('holding for mana', () => {
  const vitals = (mana: number, manaMax: number | null) =>
    state({ vitals: { ...EMPTY_CHARACTER.vitals, hp: 100, hpMax: 100, mana, manaMax } });

  it('waits under the floor and walks on at the line', () => {
    const { planner: p, walked } = planner();
    const notices: string[] = [];
    const runner = new LoopRunner(p, { notice: (m) => notices.push(m) });
    runner.configure({ ...DEFAULT_CONFIG.automation.health, restBelowMana: 0.3, restToMana: 0.8 });
    runner.start(loop, state());
    expect(walked).toEqual(['Arena']);
    runner.onCharacter(vitals(20, 100));
    expect(runner.progress.hold).toBe('mana');
    // Over the floor and under the line: still waiting.
    runner.onCharacter(vitals(50, 100));
    expect(runner.progress.hold).toBe('mana');
    expect(walked).toEqual(['Arena']);
    runner.onCharacter(vitals(80, 100));
    expect(notices).toContain(t('automation.loops.manaBack'));
    expect(runner.progress.hold).toBeNull();
    expect(walked).toEqual(['Arena', 'Arena']);
  });

  it('lets the dwell lapse without leaving while drained', () => {
    const { planner: p, walked } = planner();
    const runner = new LoopRunner(p, {});
    runner.configure({ ...DEFAULT_CONFIG.automation.health, restBelowMana: 0.3, restToMana: 0.8 });
    runner.start(loop, vitals(100, 100));
    runner.onWalkEnded(true, null, vitals(20, 100));
    runner.onCharacter(vitals(20, 100));
    expect(runner.progress.hold).toBe('mana');
    vi.advanceTimersByTime(10_000);
    // The dwell lapsed, and the lap is still waiting for mana.
    expect(walked).toEqual(['Arena']);
    runner.onCharacter(vitals(80, 100));
    expect(walked).toEqual(['Arena', 'Road']);
  });

  it('never waits on a mana figure with no maximum', () => {
    const { planner: p } = planner();
    const runner = new LoopRunner(p, {});
    runner.configure({ ...DEFAULT_CONFIG.automation.health, restBelowMana: 0.3, restToMana: 0.8 });
    runner.start(loop, state());
    // The positive control: the same figure with its maximum holds.
    runner.onCharacter(vitals(20, 100));
    expect(runner.progress.hold).toBe('mana');
    runner.onCharacter(vitals(20, null));
    expect(runner.progress.hold).toBeNull();
  });
});

/* 2026-10-09: festus pressed Loop resting at 165/320 under `restBelow` 0.85, and the first leg went. */
describe('starting or playing hurt', () => {
  const hp = (value: number) =>
    state({ vitals: { ...EMPTY_CHARACTER.vitals, hp: value, hpMax: 100 } });

  it('rests before the first leg of a lap started under the floor', () => {
    const { planner: p, walked } = planner();
    const runner = new LoopRunner(p, {});
    runner.configure({ ...DEFAULT_CONFIG.automation.health, restBelow: 0.85, restTo: 0.85 });
    expect(runner.start(loop, hp(50))).toBeNull();
    expect(runner.progress).toMatchObject({ status: 'running', hold: 'health' });
    expect(walked).toEqual([]);
    runner.onCharacter(hp(90));
    expect(walked).toEqual(['Arena']);
  });

  it('rests before walking on when played under the floor', () => {
    const { planner: p, walked } = planner();
    const runner = new LoopRunner(p, {});
    runner.configure({ ...DEFAULT_CONFIG.automation.health, restBelow: 0.85, restTo: 0.85 });
    runner.start(loop, hp(100));
    expect(walked).toEqual(['Arena']);
    runner.stop(t('session.walk.stoppedByPlayer'));
    expect(runner.resume(hp(50), 'player')).toBeNull();
    expect(runner.progress.hold).toBe('health');
    expect(walked).toEqual(['Arena']);
    runner.onCharacter(hp(90));
    expect(walked).toEqual(['Arena', 'Arena']);
  });

  it('still wants auto-combat when started hurt in a fight', () => {
    const { planner: p, walked } = planner();
    let wanted = 0;
    const runner = new LoopRunner(p, { wantsCombat: () => (wanted += 1) });
    runner.configure({ ...DEFAULT_CONFIG.automation.health, restBelow: 0.85, restTo: 0.85 });
    runner.start(
      loop,
      state({ inCombat: true, vitals: { ...EMPTY_CHARACTER.vitals, hp: 50, hpMax: 100 } })
    );
    expect(wanted).toBe(1);
    expect(walked).toEqual([]);
  });
});

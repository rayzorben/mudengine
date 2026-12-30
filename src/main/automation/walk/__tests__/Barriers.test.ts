import { describe, expect, it, vi } from 'vitest';

import { Barriers } from '../Barriers';
import { WalkClock } from '../clock';
import { t } from '../../../app/i18n';
import type { CharacterState } from '../../../../shared/character';
import { DEFAULT_INTERNAL } from '../../../../shared/internal';
import type { WalkHold } from '../../../../shared/walk';
import {
  CONFIG,
  ROUTE,
  at,
  configWith,
  moves,
  printing,
  settle,
  routeOf,
  stepOf,
  wire,
  useRigs
} from './walking';

/*
 * The barrier ladder left `Walker` in todo 740. `Walker` still decides when
 * it is asked — the search after the fight, the shut door after the light —
 * and when what it remembers is let go. Each test is red under the mutation
 * named beside it (recorded in the todo's write-up).
 */

const TUNING = DEFAULT_INTERNAL.tuning;

const walkerOn = useRigs();

/** A door the realm records 41 picklocks or strength for, then a plain step. */
const GATED = routeOf(
  stepOf(1, 2, 'e', {
    requirement: {
      kind: 'door',
      raw: 'Door [41 picklocks/strength]',
      pickDifficulty: 41,
      bashDifficulty: 41
    }
  }),
  stepOf(2, 3, 'e')
);

/** Standing in 1/1 with a stat sheet read. */
const skilled = (strength: number, picklocks: number): CharacterState => {
  const state = at(1, 1);
  return { ...state, progress: { ...state.progress, strength, picklocks } };
};

const PICKING = configWith({
  movement: { openDoors: true, openTries: 1, pickLocks: true, pickTries: 1 }
});
const PICKING_TWICE = configWith({
  movement: { openDoors: true, openTries: 1, pickLocks: true, pickTries: 2 }
});
const BASHING = configWith({
  movement: { openDoors: true, openTries: 1, bashDoors: true, bashTries: 2 }
});
const BASHING_ONCE = configWith({
  movement: { openDoors: true, openTries: 1, bashDoors: true, bashTries: 1 }
});
const RAND_PICK = {
  who: 'Rand',
  job: t('automation.walk.handJobPick'),
  direction: 'east'
};
const RAND_BASH = { ...RAND_PICK, job: t('automation.walk.handJobBash') };

/**
 * Leading Rand at GATED's locked door, `own` this character's sheet and
 * `sheet` the figures Rand's client answered: started, told the door is
 * locked, and the ladder run once. `asked` is each `askHand`, `withdrawn`
 * each ask withdrawn. `listed` false leaves Rand out of the room's list, as a
 * member sneaking behind is; `list` then puts him in it.
 */
function askingRand(
  own: CharacterState,
  sheet: { strength?: number; picklocks?: number },
  config: ReturnType<typeof configWith>,
  listed = true
) {
  const room = printing(1, [['e', 'closed door']]).room;
  let shut: CharacterState = {
    ...own,
    name: 'Rayzor',
    room: { ...room, occupants: listed ? [{ name: 'Rand' } as never] : [] },
    party: {
      following: null,
      members: [
        {
          name: 'Rand',
          sheet: { strength: 10, level: 9, traps: null, picklocks: null, ...sheet }
        } as never
      ],
      engaged: {},
      threatened: {}
    }
  };
  const asked: string[] = [];
  const withdrawn: string[] = [];
  const rig = walkerOn(
    {
      stateNow: () => shut,
      askHand: (name, job, direction) => {
        asked.push(`${name} ${job} ${direction}`);
        return { withdraw: () => void withdrawn.push(name) };
      }
    },
    config
  );
  rig.walker.onCharacter(shut);
  rig.walker.start(GATED, shut);
  vi.advanceTimersByTime(50);
  rig.walker.onBlock(wire('open-failed', { barrier: 'door', reason: 'locked' }));
  vi.advanceTimersByTime(200);
  const list = (): void => {
    shut = { ...shut, room: { ...room, occupants: [{ name: 'Rand' } as never] } };
    rig.walker.onCharacter(shut);
  };
  return { ...rig, asked, withdrawn, list };
}

describe('when Walker asks the ladder', () => {
  // Mutant: the search asked before the fight.
  it('answers a fight before searching for an exit the room has not printed', () => {
    const hidden = routeOf(
      stepOf(1, 2, 'e', {
        requirement: { kind: 'hidden', raw: 'Hidden/Searchable', searchable: true }
      })
    );
    const fighting = printing(1, [['n', null]], { inCombat: true });
    const { walker, sent } = walkerOn({ willFight: () => true, stateNow: () => fighting });
    walker.start(hidden, fighting);
    expect(sent).toEqual([]);
    expect(walker.progress.hold).toBe('fight');

    // Positive control: out of the fight, the same room is searched.
    const calm = printing(1, [['n', null]]);
    const other = walkerOn({ stateNow: () => calm });
    other.walker.start(hidden, calm);
    expect(other.sent).toEqual(['search e']);
    expect(other.decisionOf('search e')).toBe('hidden-search');
  });

  // Auto-Search Hidden Exits off (todo 118): the room the control above searches, unsearched.
  it('sends no search with Auto-Search Hidden Exits off, and stops at the refusal', () => {
    const hidden = routeOf(
      stepOf(1, 2, 'e', {
        requirement: { kind: 'hidden', raw: 'Hidden/Searchable', searchable: true }
      })
    );
    const calm = printing(1, [['n', null]]);
    const off = configWith({ movement: { searchHidden: false } });
    const { walker, sent, notices, kindOf } = walkerOn({ stateNow: () => calm }, off);
    walker.start(hidden, calm);
    expect(sent).toEqual(['e']);
    walker.onBlock(wire('direction-failed'));
    vi.advanceTimersByTime(200);
    expect(moves(sent)).toEqual(['e']);
    const switchedOff = t('automation.walk.searchSwitchedOff', { stepName: 'Room 2' });
    expect(notices).toContain(switchedOff);
    expect(kindOf(switchedOff)).toBe('hidden-search');
  });

  // Mutant: the shut door opened before the light is asked for.
  it('readies the light before it opens the door the room says is shut', () => {
    const shut = printing(1, [['e', 'closed door']]);
    const { walker, sent } = walkerOn(
      (queue) => ({
        stateNow: () => shut,
        beforeStep: () => {
          queue.enqueue({ command: 'light torch', priority: 'movement', reason: 'the dark' });
        }
      }),
      configWith({ movement: { openDoors: true, openTries: 1 } })
    );
    walker.start(ROUTE, shut);
    vi.advanceTimersByTime(50);
    expect(sent).toEqual(['light torch', 'open e']);
  });

  // Mutant: the skills kept only while walking.
  it('grades a door against a sheet read before the walk began', () => {
    const { walker, sent, decisionOf } = walkerOn(
      {},
      configWith({ movement: { bashDoors: true, bashTries: 1 } })
    );
    walker.onCharacter(skilled(60, 0));
    walker.start(GATED, at(1, 1));
    walker.onBlock(wire('direction-failed', { barrier: 'door' }));
    vi.advanceTimersByTime(200);
    expect(moves(sent)).toEqual(['e', 'bas e']);
    expect(decisionOf('bas e')).toBe('door-bash');
  });

  // Mutant: configure not handed on to the ladder.
  it('opens doors once the configuration says to', () => {
    const { walker, sent, decisionOf } = walkerOn();
    walker.configure(configWith({ movement: { openDoors: true, openTries: 1 } }));
    walker.start(ROUTE, at(1, 1));
    walker.onBlock(wire('direction-failed', { barrier: 'door' }));
    vi.advanceTimersByTime(200);
    expect(moves(sent)).toEqual(['e', 'open e']);
    expect(decisionOf('open e')).toBe('door-open');
    expect(decisionOf('e')).toBeUndefined();
  });
});

describe('what the ladder remembers, let go', () => {
  // Mutants: the landing does not pass the door; passing it keeps the lock.
  it('asks the next door to open after one it was told was locked', () => {
    const { walker, sent } = walkerOn(
      {},
      configWith({ movement: { openDoors: true, openTries: 3 } })
    );
    walker.start(ROUTE, at(1, 1));
    walker.onBlock(wire('direction-failed', { barrier: 'door' }));
    vi.advanceTimersByTime(200);
    walker.onBlock(wire('open-failed', { barrier: 'door', reason: 'locked' }));
    // A round at the door, the step again, and this time it lands.
    vi.advanceTimersByTime(TUNING.walk.barrierRetryMs + 200);
    walker.onCharacter(at(1, 2));
    settle();
    walker.onBlock(wire('direction-failed', { barrier: 'door' }));
    vi.advanceTimersByTime(200);
    expect(moves(sent)).toEqual(['e', 'open e', 'e', 'e', 'open e']);
  });

  // Mutants: the landing does not pass the door; passing it keeps the rounds.
  it('stands at the next door for rounds of its own, and says so again', () => {
    const { walker, notices, kindOf } = walkerOn();
    const holding = t('automation.walk.barrierHolding', {
      barrier: 'door',
      detail: t('automation.walk.barrierNotAllowed')
    });
    walker.start(ROUTE, at(1, 1));
    walker.onBlock(wire('direction-failed', { barrier: 'door' }));
    expect(notices.filter((line) => line === holding)).toHaveLength(1);
    expect(kindOf(holding)).toBe('door-stop');
    vi.advanceTimersByTime(TUNING.walk.barrierRetryMs + 200);
    walker.onCharacter(at(1, 2));
    settle();
    walker.onBlock(wire('direction-failed', { barrier: 'door' }));
    expect(notices.filter((line) => line === holding)).toHaveLength(2);
  });

  /*
   * Todo 74, the capture's shape: the room prints the door closed, so the lap
   * opened it first. Heard locked once, the next lap bashes in the step's place.
   */
  it('bashes a door the room calls shut that this session heard was locked', () => {
    const shut = { ...skilled(60, 0), room: printing(1, [['e', 'closed door']]).room };
    const { walker, sent } = walkerOn(
      { stateNow: () => shut },
      configWith({ movement: { openDoors: true, openTries: 1, bashDoors: true, bashTries: 1 } })
    );
    walker.onCharacter(shut);
    walker.start(GATED, shut);
    vi.advanceTimersByTime(50);
    walker.onBlock(wire('open-failed', { barrier: 'door', reason: 'locked' }));
    vi.advanceTimersByTime(200);
    walker.stop('asked to');
    settle();
    sent.length = 0;

    walker.start(GATED, shut);
    vi.advanceTimersByTime(50);
    expect(moves(sent)[0]).toBe('bas e');
    expect(moves(sent)).not.toContain('open e');
  });

  it('asks a remembered door to open again once nothing can force it', () => {
    const shut = { ...skilled(0, 0), room: printing(1, [['e', 'closed door']]).room };
    const { walker, sent } = walkerOn(
      { stateNow: () => shut },
      configWith({ movement: { openDoors: true, openTries: 1, bashDoors: true, bashTries: 1 } })
    );
    walker.onCharacter(shut);
    walker.start(GATED, shut);
    vi.advanceTimersByTime(50);
    walker.onBlock(wire('open-failed', { barrier: 'door', reason: 'locked' }));
    vi.advanceTimersByTime(200);
    walker.stop('asked to');
    settle();
    sent.length = 0;

    walker.start(GATED, shut);
    vi.advanceTimersByTime(50);
    expect(moves(sent)[0]).toBe('open e');
  });

  /* Todo 86: leading, the member with the better Picklocks is sent `@pick`, and the leader opens. */
  it('sends a member who picks better at a locked door, and opens on their {ok}', () => {
    const { walker, sent, asked, notices } = askingRand(skilled(0, 0), { picklocks: 90 }, PICKING);
    expect(asked).toEqual(['Rand pick e']);
    expect(moves(sent)).not.toContain('pi e');
    sent.length = 0;
    walker.handAnswered('Rand', 'held');
    vi.advanceTimersByTime(200);
    expect(moves(sent).slice(0, 2)).toEqual(['open e', 'e']);
    expect(notices).toContain(t('automation.walk.handHeld', RAND_PICK));
  });

  /*
   * The user, 2026-11-05: Auto-Pick Locks is this character's own tries.
   * Rayzor, 0 picklocks and the switch off, still sends Brakkle to pick.
   */
  it('sends a member who picks with its own Auto-Pick Locks off, never picking itself', () => {
    const { asked, sent } = askingRand(skilled(0, 0), { picklocks: 90 }, BASHING);
    expect(asked).toEqual(['Rand pick e']);
    expect(moves(sent)).not.toContain('pi e');
  });

  /* Todo 133: a stopped walk withdraws the member, so a later {ok} is no answer to it. */
  it('withdraws the member when the walk stops, and reads no later {ok} as the pick', () => {
    const { walker, sent, asked, withdrawn, notices } = askingRand(
      skilled(0, 0),
      { picklocks: 90 },
      PICKING
    );
    expect(asked).toEqual(['Rand pick e']);
    walker.stop('asked to');
    expect(withdrawn).toEqual(['Rand']);
    sent.length = 0;
    walker.handAnswered('Rand', 'held');
    vi.advanceTimersByTime(200);
    // The positive control is the test above: the same answer, walking, is said and opens.
    expect(notices).not.toContain(t('automation.walk.handHeld', RAND_PICK));
    expect(moves(sent)).toEqual([]);
  });

  /* Todo 133: the member helps; this character does not stand waiting on them. */
  it('bashes on its own tries while a member who bashes better is asked', () => {
    const { walker, sent, asked, withdrawn, notices } = askingRand(
      skilled(60, 0),
      { strength: 120 },
      BASHING
    );
    expect(asked).toEqual(['Rand bash e']);
    expect(moves(sent)).toEqual(['open e', 'bas e']);
    // Rand's {failed} while this character's bash is out moves nothing.
    walker.handAnswered('Rand', 'failed');
    vi.advanceTimersByTime(200);
    expect(moves(sent)).toEqual(['open e', 'bas e']);
    // This character's own failure still runs the ladder: its second try.
    walker.onBlock(wire('bash-failed'));
    vi.advanceTimersByTime(200);
    expect(moves(sent)).toEqual(['open e', 'bas e', 'bas e']);
    expect(withdrawn).toEqual(['Rand']);
    expect(notices).toContain(t('automation.walk.handFailed', RAND_BASH));
  });

  it('walks on when its own bash opens the door, and withdraws the member', () => {
    const { walker, sent, withdrawn, notices } = askingRand(
      skilled(60, 0),
      { strength: 120 },
      BASHING
    );
    expect(withdrawn).toEqual([]);
    walker.onBlock(wire('door-changed', { barrier: 'door', state: 'open' }));
    vi.advanceTimersByTime(200);
    expect(moves(sent)).toEqual(['open e', 'bas e', 'e']);
    expect(withdrawn).toEqual(['Rand']);
    walker.handAnswered('Rand', 'held');
    expect(notices).not.toContain(t('automation.walk.handHeld', RAND_BASH));
  });

  /* Todo 133: the server tells only the picker whether the lock gave (`Door.cs:151`). */
  it('opens the door to see when a member took the @do pick while its own pick was out', () => {
    const { walker, sent } = askingRand(skilled(0, 60), { picklocks: 90 }, PICKING_TWICE);
    expect(moves(sent)).toEqual(['open e', 'pi e']);
    walker.handAnswered('Rand', 'tried');
    expect(moves(sent)).toEqual(['open e', 'pi e']);
    walker.onBlock(wire('skill-failed'));
    vi.advanceTimersByTime(200);
    expect(moves(sent).slice(2, 4)).toEqual(['open e', 'e']);
  });

  // The positive control for the test above: with no `@do` taken, a failed pick picks again.
  it('picks again on its own failed pick when no member took the @do', () => {
    const { walker, sent } = askingRand(skilled(0, 60), { picklocks: 90 }, PICKING_TWICE);
    walker.onBlock(wire('skill-failed'));
    vi.advanceTimersByTime(200);
    expect(moves(sent)).toEqual(['open e', 'pi e', 'pi e']);
  });

  /*
   * Rayzor and Brakkle on Paradigm, 2026-12-20: Brakkle sneaks behind, so the
   * room Rayzor reaches does not list him, and the ladder bashed ten times
   * before anybody looked. Mutant: `best` ranks only the members listed here.
   */
  it('looks at the room again for a member it does not list, then sends him', () => {
    const { walker, sent, asked, notices, list } = askingRand(
      skilled(60, 0),
      { picklocks: 90 },
      BASHING,
      false
    );
    expect(sent).toEqual(['open e', '']);
    expect(asked).toEqual([]);
    expect(notices).toContain(t('automation.walk.memberLook', { who: 'Rand' }));
    list();
    vi.advanceTimersByTime(TUNING.walk.nudgeAfterMs + 200);
    walker.onBlock(wire('direction-failed', { barrier: 'door' }));
    vi.advanceTimersByTime(200);
    expect(asked).toEqual(['Rand pick e']);
    expect(moves(sent)).toEqual(['open e', 'e', 'bas e']);
  });

  // Mutant: any unlisted member who could pick is looked for. The test above is the positive control.
  it('picks itself without a look when it picks better than the member it does not list', () => {
    const { sent, asked } = askingRand(skilled(0, 95), { picklocks: 40 }, PICKING, false);
    expect(sent).toEqual(['open e', 'pi e']);
    expect(asked).toEqual([]);
  });

  // Mutant: the look is not kept per way, so every round sends another Enter.
  it('forces the door itself when the look does not find the member, looking once', () => {
    const { walker, sent, asked } = askingRand(skilled(60, 0), { picklocks: 90 }, BASHING, false);
    vi.advanceTimersByTime(TUNING.walk.nudgeAfterMs + 200);
    walker.onBlock(wire('direction-failed', { barrier: 'door' }));
    vi.advanceTimersByTime(200);
    expect(sent).toEqual(['open e', '', 'e', 'bas e']);
    expect(asked).toEqual([]);
  });

  it('waits on the member once its own bash tries are spent', () => {
    const { walker, sent } = askingRand(skilled(60, 0), { strength: 120 }, BASHING_ONCE);
    walker.onBlock(wire('bash-failed'));
    vi.advanceTimersByTime(200);
    expect(moves(sent)).toEqual(['open e', 'bas e']);
    walker.handAnswered('Rand', 'held');
    vi.advanceTimersByTime(200);
    expect(moves(sent)).toEqual(['open e', 'bas e', 'e']);
  });

  // Mutant: a new connection keeps the last one's locks.
  it('asks a door to open again on a new connection', () => {
    const { walker, sent } = walkerOn(
      {},
      configWith({ movement: { openDoors: true, openTries: 3 } })
    );
    walker.start(ROUTE, at(1, 1));
    walker.onBlock(wire('direction-failed', { barrier: 'door' }));
    vi.advanceTimersByTime(200);
    walker.onBlock(wire('open-failed', { barrier: 'door', reason: 'locked' }));
    walker.stop('asked to');
    walker.reset();
    settle();

    walker.start(ROUTE, at(1, 1));
    walker.onBlock(wire('direction-failed', { barrier: 'door' }));
    vi.advanceTimersByTime(200);
    expect(moves(sent)).toEqual(['e', 'open e', 'e', 'open e']);
  });

  // Mutant: a lever detour keeps the ladder's attempt in flight.
  it('forgets the attempt in flight when a lever takes the walk elsewhere', () => {
    const asked: string[] = [];
    let quarry = false;
    const gated = routeOf(
      stepOf(1, 2, 'e', {
        requirement: { kind: 'door', raw: 'Door [301 picklocks/strength]', pickDifficulty: 301 }
      })
    );
    const { walker, sent } = walkerOn(
      {
        leversFor: () => [{ at: '1/9', roomName: 'Guardroom', say: 'pull lever' }],
        stateNow: () => at(1, 1),
        replan: (to) => {
          asked.push(to);
          return routeOf(stepOf(1, 9, 'w'));
        },
        holdAt: () => quarry
      },
      configWith({ movement: { openDoors: true, openTries: 1 } })
    );
    walker.start(gated, at(1, 1));
    walker.onBlock(wire('direction-failed', { barrier: 'gate' }));
    expect(moves(sent)).toEqual(['e', 'open e']);
    // `No exit` while the `open` is out: the lever errand, held on the way.
    quarry = true;
    walker.onBlock(wire('direction-failed'));
    expect(asked).toEqual(['1/9']);
    // The gate's answer to the `open` is nothing to the walk to the lever.
    walker.onBlock(wire('open-failed', { barrier: 'gate', reason: 'locked' }));
    expect(asked).toEqual(['1/9']);
  });

  // Mutants: the walker's reset leaves the ladder; the ladder's reset keeps the sheet.
  it('forgets the stat sheet on a new connection', () => {
    const { walker, sent } = walkerOn(
      {},
      configWith({ movement: { bashDoors: true, bashTries: 1 } })
    );
    walker.onCharacter(skilled(60, 0));
    // Positive control: graded against the sheet, the door is bashed.
    walker.start(GATED, at(1, 1));
    walker.onBlock(wire('direction-failed', { barrier: 'door' }));
    vi.advanceTimersByTime(200);
    expect(moves(sent)).toEqual(['e', 'bas e']);

    walker.reset();
    settle();
    walker.start(GATED, at(1, 1));
    walker.onBlock(wire('direction-failed', { barrier: 'door' }));
    vi.advanceTimersByTime(200);
    expect(moves(sent)).toEqual(['e', 'bas e', 'e']);
  });
});

describe('Barriers, put down', () => {
  /** The ladder alone, at a door east, recording what it asked of the walk. */
  const ladder = (
    config = CONFIG
  ): {
    barriers: Barriers;
    dispatched: string[];
    notices: string[];
    clock: WalkClock;
    dropped: () => number;
  } => {
    let drops = 0;
    const dispatched: string[] = [];
    const notices: string[] = [];
    const clock = new WalkClock();
    let slot: WalkHold = null;
    const barriers = new Barriers(
      config,
      { enqueue: () => true },
      { notice: (message) => notices.push(message) },
      {
        walking: () => true,
        quiet: () => false,
        step: () => ROUTE.steps[0],
        publish: () => {},
        stop: () => {},
        stepAgain: () => {},
        retry: () => {},
        dispatch: (_step, command) => {
          dispatched.push(command);
        },
        onWire: () => true,
        nudgeAfter: () => TUNING.walk.nudgeAfterMs,
        reprint: () => {},
        lookFirst: () => false,
        askWhere: () => false
      },
      clock,
      {
        get current() {
          return slot;
        },
        take: (hold) => {
          slot = hold;
        }
      },
      {
        pullLevers: () => false,
        fetchLever: () => false,
        blameable: () => true,
        forgetPulls: () => {}
      },
      {
        best: () => null,
        ask: () => false,
        asking: () => false,
        waitingAt: () => false,
        forget: () => {},
        drop: () => void (drops += 1)
      },
      { ask: () => false, forget: () => {} }
    );
    return { barriers, dispatched, notices, clock, dropped: () => drops };
  };

  // Todo 133: a door behind the character withdraws the member asked at it.
  it('drops the member asked at the door once it is passed', () => {
    const { barriers, dropped } = ladder();
    expect(dropped()).toBe(0);
    barriers.passed();
    expect(dropped()).toBe(1);
  });

  // Mutant: reset keeps the rounds.
  it('gives the next door its rounds again', () => {
    const { barriers, notices, clock } = ladder();
    barriers.onRefusedStep(wire('direction-failed', { barrier: 'door' }), true);
    expect(notices).toHaveLength(1);
    barriers.reset();
    barriers.onRefusedStep(wire('direction-failed', { barrier: 'door' }), true);
    expect(notices).toHaveLength(2);
    clock.dispose();
  });

  // Mutant: reset keeps the lock.
  it('asks the next door to open, the lock forgotten', () => {
    const { barriers, dispatched, clock } = ladder(
      configWith({ movement: { openDoors: true, openTries: 3 } })
    );
    barriers.onRefusedStep(wire('direction-failed', { barrier: 'door' }), true);
    barriers.onOpenRefused(wire('open-failed', { barrier: 'door', reason: 'locked' }));
    barriers.reset();
    barriers.onRefusedStep(wire('direction-failed', { barrier: 'door' }), true);
    expect(dispatched).toEqual(['open e', 'open e']);
    clock.dispose();
  });
});

describe('the ways the walk opens, told to the session (todo 62)', () => {
  const hidden = routeOf(
    stepOf(1, 2, 'e', {
      requirement: { kind: 'hidden', raw: 'Hidden/Searchable', searchable: true }
    })
  );

  // Mutant: the find not told.
  it('tells the session the hidden exit its search found, and nothing for a miss', () => {
    const unfound = printing(1, [['n', null]]);
    const opened = vi.fn();
    const { walker, sent } = walkerOn({ stateNow: () => unfound, opened });
    walker.start(hidden, unfound);
    expect(sent).toEqual(['search e']);
    // Positive control first: the misses were read (every
    // `searchRecheckEvery`th one asks for the room again), and opened nothing.
    const { searchRecheckEvery, searchRetryMs } = DEFAULT_INTERNAL.tuning.walk;
    for (let miss = 0; miss < searchRecheckEvery; miss += 1) {
      walker.onBlock(wire('user-search-failed', { direction: 'east' }));
      vi.advanceTimersByTime(searchRetryMs + 50);
    }
    expect(sent).toContain('');
    expect(opened).not.toHaveBeenCalled();
    walker.onBlock(wire('user-search-succeeded', { direction: 'east' }));
    expect(opened).toHaveBeenCalledWith('1/1', 'e', 'hidden', expect.any(Number));
  });

  // Mutants: the bash not told; a plain open told as starting the timer.
  it('tells the session the door it bashed open, and not one it only opened', () => {
    const bashed = vi.fn();
    const bash = walkerOn(
      { opened: bashed },
      configWith({ movement: { bashDoors: true, bashTries: 1 } })
    );
    bash.walker.onCharacter(skilled(60, 0));
    bash.walker.start(GATED, at(1, 1));
    bash.walker.onBlock(wire('direction-failed', { barrier: 'door' }));
    vi.advanceTimersByTime(200);
    expect(moves(bash.sent)).toEqual(['e', 'bas e']);
    bash.walker.onBlock(wire('door-changed', { barrier: 'door', state: 'open' }));
    expect(bashed).toHaveBeenCalledWith('1/1', 'e', 'door', expect.any(Number));

    const shut = printing(1, [['e', 'closed door']]);
    const plain = vi.fn();
    const open = walkerOn(
      { stateNow: () => shut, opened: plain },
      configWith({ movement: { openDoors: true, openTries: 1 } })
    );
    open.walker.start(ROUTE, shut);
    vi.advanceTimersByTime(50);
    expect(open.sent).toEqual(['open e']);
    open.walker.onBlock(wire('door-changed', { barrier: 'door', state: 'open' }));
    // Positive control: the answer was read, since the step went out behind it.
    vi.advanceTimersByTime(200);
    expect(moves(open.sent)).toContain('e');
    expect(plain).not.toHaveBeenCalled();
  });
});

/*
 * The Great Pyramid's door floor (Paradigm 12/2002, Festus, 2026-12-11): the
 * room's own spell opens its locked doors and prints nothing when one opens.
 */
describe("a door the room's own spell opens (format 92)", () => {
  const FLOOR = routeOf(
    stepOf(1, 2, 'e', {
      requirement: {
        kind: 'door',
        raw: 'Door [1000 picklocks/strength]',
        pickDifficulty: 1000,
        bashDifficulty: 1000,
        spellOpens: { chance: 0.335 }
      }
    }),
    stepOf(2, 3, 'e')
  );
  const OPENING = configWith({ movement: { openDoors: true, openTries: 1 } });
  /** One round at the locked door: the step refused, then the wait. */
  const round = (walker: ReturnType<typeof walkerOn>['walker']): void => {
    walker.onBlock(wire('direction-failed', { barrier: 'door' }));
    vi.advanceTimersByTime(TUNING.walk.barrierRetryMs + 200);
  };

  // Mutant: the rounds are counted against `barrierRetries` at this door too.
  it('tries the door every round past the rounds another door gets, and walks on when it opens', () => {
    const { walker, sent, notices } = walkerOn({}, OPENING);
    walker.start(FLOOR, at(1, 1));
    walker.onBlock(wire('direction-failed', { barrier: 'door' }));
    vi.advanceTimersByTime(200);
    walker.onBlock(wire('open-failed', { barrier: 'door', reason: 'locked' }));
    vi.advanceTimersByTime(TUNING.walk.barrierRetryMs + 200);
    for (let rounds = 0; rounds < TUNING.walk.barrierRetries + 3; rounds += 1) round(walker);
    expect(walker.progress).toMatchObject({ status: 'walking' });
    // The lock is asked once and the step is the test of every round after.
    expect(moves(sent).filter((command) => command === 'open e')).toHaveLength(1);
    expect(moves(sent).filter((command) => command === 'e').length).toBeGreaterThan(
      TUNING.walk.barrierRetries + 3
    );
    expect(notices).toContain(t('automation.walk.barrierOpensItself', { barrier: 'door' }));
    walker.onCharacter(at(1, 2));
    settle();
    expect(walker.progress).toMatchObject({ status: 'walking', done: 1 });
  });

  // Positive control for the test above: the same door without the mark stops.
  it('still gives up on a locked door nothing opens', () => {
    const { walker } = walkerOn({}, OPENING);
    walker.start(GATED, at(1, 1));
    walker.onBlock(wire('direction-failed', { barrier: 'door' }));
    vi.advanceTimersByTime(200);
    walker.onBlock(wire('open-failed', { barrier: 'door', reason: 'locked' }));
    vi.advanceTimersByTime(TUNING.walk.barrierRetryMs + 200);
    for (let rounds = 0; rounds < TUNING.walk.barrierRetries + 3; rounds += 1) round(walker);
    expect(walker.progress.status).toBe('stopped');
  });
});

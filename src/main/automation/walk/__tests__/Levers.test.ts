import { describe, expect, it, vi } from 'vitest';

import { Levers, type LeversWalk } from '../Levers';
import { t } from '../../../app/i18n';
import { DEFAULT_INTERNAL } from '../../../../shared/internal';
import { DEFAULT_CONFIG } from '../../../../shared/config';
import type { CharacterState } from '../../../../shared/character';
import type { RemoteLever, Requirement } from '../../../../shared/world';
import { ROUTE, at, moves, printing, settle, routeOf, stepOf, wire, useRigs } from './walking';

/*
 * The lever errand left `Walker` in todo 740. What it remembers — the pulls
 * spent at a step, the gates it has made the errand for, whether it has said
 * a lever is out of reach — is let go by the walk's own events, and each test
 * here is red under the mutation named beside it (recorded in the todo's
 * write-up).
 */

const TUNING = DEFAULT_INTERNAL.tuning;
const MOVE = DEFAULT_CONFIG.automation.movement;

const walkerOn = useRigs();

/** A gate no character here can force, as the realm records the Inner Gate. */
const GATE: Requirement = {
  kind: 'door',
  raw: 'Door [301 picklocks/strength]',
  pickDifficulty: 301
};

/** A hidden exit whose one lever is in its own room. */
const LEVERED: Requirement = {
  kind: 'hidden',
  raw: 'Hidden/Needs 1 Actions, any order',
  searchable: false,
  actionsNeeded: 1,
  actions: [{ say: ['pull lever'] }]
};

/** The lever that opens the gate, one room west. */
const LEVER: RemoteLever = { at: '1/9', roomName: 'Guardroom', say: 'pull lever' };

describe('the order the ladder asks the lever rungs in', () => {
  /*
   * Mutant: the errand asked before the levers in this room. They pull the
   * same room's levers in two orders — `Requirement.actions`, the realm's own
   * lever numbering, and `leversFor`, the order the rooms were read — which
   * differ at two exits of each shipped realm (measured 2026-09-24): `6/2361`
   * south, `Needs 2 Actions, specific order`, whose index reads the panel
   * before the button, and `17/2235` west, whose first phrase differs.
   */
  it('pulls this room’s levers in the realm’s stated order, not the index’s', () => {
    const ordered: Requirement = {
      kind: 'hidden',
      raw: 'Hidden/Needs 2 Actions, specific order',
      searchable: false,
      actionsNeeded: 2,
      actionsOrdered: true,
      actions: [{ say: ['push button'] }, { say: ['slide open panel'] }]
    };
    const { walker, sent, decisionOf } = walkerOn({
      leversFor: () => [
        { at: '1/1', roomName: 'Room 1', say: 'slide open panel' },
        { at: '1/1', roomName: 'Room 1', say: 'push button' }
      ],
      stateNow: () => at(1, 1)
    });
    walker.start(routeOf(stepOf(1, 2, 's', { requirement: ordered })), at(1, 1));
    walker.onBlock(wire('direction-failed'));
    settle();
    expect(moves(sent)).toEqual(['s', 'push button', 'slide open panel', 's']);
    expect(decisionOf('push button')).toBe('lever-pull');
  });
});

describe('what the errand remembers, let go', () => {
  // Mutants: the landing does not re-arm the notice; `landed` keeps it spent.
  it('says a lever is out of reach once a step, and again at the next', () => {
    let here = 1;
    const { walker, notices } = walkerOn({
      leversFor: (from) => [{ ...LEVER, say: `pull lever in ${from}` }],
      stateNow: () => at(1, here),
      replan: () => 'no way there'
    });
    walker.start(
      routeOf(stepOf(1, 2, 'e', { requirement: GATE }), stepOf(2, 3, 'e', { requirement: GATE })),
      at(1, 1)
    );
    walker.onBlock(wire('direction-failed', { barrier: 'gate' }));
    expect(notices.filter((line) => line.includes('pull lever in 1/1'))).toHaveLength(1);
    // A round at the gate, the step again, and this time it lands.
    vi.advanceTimersByTime(TUNING.walk.barrierRetryMs + 200);
    here = 2;
    walker.onCharacter(at(1, 2));
    settle();
    walker.onBlock(wire('direction-failed', { barrier: 'gate' }));
    expect(notices.filter((line) => line.includes('pull lever in 1/2'))).toHaveLength(1);
  });

  // Mutants: a new walk keeps the gates the last one made the errand for.
  it('asks after the lever again on a new walk', () => {
    const asked: string[] = [];
    const gated = routeOf(stepOf(1, 2, 'e', { requirement: GATE }));
    const { walker } = walkerOn({
      leversFor: () => [LEVER],
      stateNow: () => at(1, 1),
      replan: (to) => {
        asked.push(to);
        return 'no way there';
      }
    });
    walker.start(gated, at(1, 1));
    walker.onBlock(wire('direction-failed', { barrier: 'gate' }));
    expect(asked).toEqual(['1/9']);
    walker.stop('asked to');
    settle();

    walker.start(gated, at(1, 1));
    walker.onBlock(wire('direction-failed', { barrier: 'gate' }));
    expect(asked).toEqual(['1/9', '1/9']);
  });

  // Mutant: forgetting the barrier keeps the pulls.
  it('gives the next step pulls of its own', () => {
    const { walker, sent } = walkerOn();
    walker.start(
      routeOf(
        stepOf(1, 2, 'e', { requirement: LEVERED }),
        stepOf(2, 3, 'e', { requirement: LEVERED })
      ),
      at(1, 1)
    );
    // Refused until the first step's pulls are spent, and then it lands.
    for (let pull = 0; pull < MOVE.leverTries; pull += 1) {
      walker.onBlock(wire('direction-failed'));
      settle();
    }
    walker.onCharacter(at(1, 2));
    settle();
    walker.onBlock(wire('direction-failed'));
    settle();

    expect(moves(sent).filter((command) => command === 'pull lever')).toHaveLength(
      MOVE.leverTries + 1
    );
    expect(walker.progress.status).toBe('walking');
  });
});

/*
 * A way whose lever is in another room, before trying it (todo
 * 20261221-1838-01): the room that does not list it is not stepped into, the
 * engine's turn sends the walk to the lever first, and the pulled way is
 * noted as opened before the way on is planned.
 */
describe('a lever pulled before its way', () => {
  /** A hidden exit opened only by a lever in another room. */
  const REMOTE: Requirement = {
    kind: 'hidden',
    raw: 'Hidden/Needs 1 Actions, any order',
    searchable: false,
    actionsNeeded: 1
  };

  // Mutant: the free look sends the step into a way the room does not list.
  it('goes for the lever when the room does not list the way', () => {
    const asked: string[] = [];
    const { walker, sent } = walkerOn({
      leversFor: () => [LEVER],
      stateNow: () => printing(1, [['n', null]]),
      replan: (to) => {
        asked.push(to);
        return routeOf(stepOf(1, 9, 'n'));
      }
    });
    walker.start(routeOf(stepOf(1, 2, 's', { requirement: REMOTE })), printing(1, [['n', null]]));
    settle();
    expect(asked).toEqual(['1/9']);
    expect(moves(sent)).toEqual(['n']);
  });

  // The positive control: a listed way is open, and walked.
  it('walks a way the room lists', () => {
    const asked: string[] = [];
    const listed = printing(1, [['s', null]]);
    const { walker, sent } = walkerOn({
      leversFor: () => [LEVER],
      stateNow: () => listed,
      replan: (to) => {
        asked.push(to);
        return 'no way there';
      }
    });
    walker.start(routeOf(stepOf(1, 2, 's', { requirement: REMOTE })), listed);
    settle();
    expect(moves(sent)).toContain('s');
    expect(asked).toEqual([]);
  });

  // Mutants: the turn is never asked for; it is made at the wrong step; the pull is not noted.
  it('turns off for the lever at the step the engine chose, and notes the way opened', () => {
    let here = 1;
    const asked: string[] = [];
    const turnsAsked: number[] = [];
    const opened: string[] = [];
    const { walker, sent, notices } = walkerOn({
      leversFor: () => [{ ...LEVER, at: '1/9' }],
      stateNow: () => at(1, here),
      leverTurns: (steps) => {
        turnsAsked.push(steps.length);
        return [{ at: 1, door: 2 }];
      },
      opened: (from, direction, kind) => opened.push(`${from}|${direction}|${kind}`),
      replan: (to) => {
        asked.push(to);
        return to === '1/9' ? routeOf(stepOf(2, 9, 'w')) : routeOf(stepOf(9, 2, 'e'));
      }
    });
    walker.start(
      routeOf(
        stepOf(1, 2, 'e'),
        stepOf(2, 3, 'e'),
        stepOf(3, 4, 's', { requirement: REMOTE, name: 'Vault' })
      ),
      at(1, 1)
    );
    settle();
    expect(moves(sent)).toEqual(['e']);
    expect(asked).toEqual([]);
    here = 2;
    walker.onCharacter(at(1, 2));
    settle();
    expect(asked).toEqual(['1/9']);
    expect(notices.some((line) => line.includes('Pulling it first'))).toBe(true);
    expect(moves(sent)).toEqual(['e', 'w']);
    expect(opened).toEqual([]);
    here = 9;
    walker.onCharacter(at(1, 9));
    settle();
    expect(opened).toEqual(['1/3|s|hidden']);
    expect(moves(sent)).toContain('pull lever');
    // Asked once for the route it was planned for, and again for the errand's own.
    expect(turnsAsked[0]).toBe(3);
  });
});

/*
 * themajorbbs, 2026-12-27: Rayzor led Yang to the Grand Stair gate, 7/150
 * southeast, whose lever is in the Guard Room 7/152. A stop for Yang's rest
 * three steps short of the lever made the Guard Room the destination, and the
 * next walk, planned standing in it, said there was no route to the lever.
 */
describe('the gate at the Grand Stair', () => {
  /** 1/1 -n-> 1/2 -e(gate)-> 1/3, the lever in 1/9. */
  const TO_COURTYARD = routeOf(
    stepOf(1, 2, 'n'),
    stepOf(2, 3, 'e', { requirement: GATE, name: 'Courtyard' })
  );
  const refuse = (walker: ReturnType<typeof walkerOn>['walker']): void => {
    walker.onBlock(wire('direction-failed', { barrier: 'gate' }));
    settle();
  };

  // Mutant: a way to the lever of no steps read as no way there.
  it('pulls the lever it is standing beside before it leaves for the gate', () => {
    const { walker, sent, notices } = walkerOn({
      leversFor: () => [{ ...LEVER, at: '1/1' }],
      stateNow: () => at(1, 1),
      leverTurns: (steps) => (steps[0]?.from === '1/1' ? [{ at: 0, door: 1 }] : []),
      replan: (to) => (to === '1/1' ? routeOf() : TO_COURTYARD)
    });
    walker.start(TO_COURTYARD, at(1, 1));
    settle();
    expect(moves(sent)).toEqual(['pull lever', 'n']);
    expect(notices).toContain(
      t('automation.walk.leverHere', { phrase: 'pull lever', stepName: 'Courtyard' })
    );
  });

  // Mutant: a lever out of reach ahead of the gate spends the gate's errands.
  it('goes for the lever from the gate though it had no way there before', () => {
    let here = 1;
    const { walker, sent } = walkerOn({
      leversFor: () => [LEVER],
      stateNow: () => at(1, here),
      leverTurns: (steps) => (steps[0]?.from === '1/1' ? [{ at: 0, door: 1 }] : []),
      replan: () => (here === 1 ? 'no way there' : routeOf(stepOf(2, 9, 'w')))
    });
    walker.start(TO_COURTYARD, at(1, 1));
    here = 2;
    walker.onCharacter(at(1, 2));
    settle();
    refuse(walker);
    expect(moves(sent)).toEqual(['n', 'e', 'w']);
  });

  // Mutant: the plan's end, the lever's room, read as where the walk was going.
  it('still owes the journey when it stops on the way to the lever', () => {
    const { walker } = walkerOn({
      leversFor: () => [LEVER],
      stateNow: () => at(1, 1),
      replan: () => routeOf(stepOf(1, 9, 'w', { name: 'Guardroom' }))
    });
    const bound = { to: '1/2', name: 'Courtyard' };
    walker.start(routeOf(stepOf(1, 2, 'e', { requirement: GATE, name: 'Courtyard' })), at(1, 1));
    refuse(walker);
    // Positive control: on the way to the lever.
    expect(walker.remaining.at(-1)?.to).toBe('1/9');
    expect(walker.journey).toEqual(bound);
    walker.stop('Yang is resting');
    expect(walker.unfinished).toEqual({ ...bound, left: 1, from: '1/1' });
    expect(walker.progress.destination).toBe('Courtyard');
  });

  // Mutant: with every step walked, the stop is put in the destination.
  it('says it stopped in the lever’s room when there is no way on from there', () => {
    let here = 1;
    const { walker } = walkerOn({
      leversFor: () => [LEVER],
      stateNow: () => at(1, here),
      replan: (to) => (to === '1/9' ? routeOf(stepOf(1, 9, 'w')) : 'no way on')
    });
    walker.start(routeOf(stepOf(1, 2, 'e', { requirement: GATE, name: 'Courtyard' })), at(1, 1));
    refuse(walker);
    here = 9;
    walker.onCharacter(at(1, 9));
    expect(walker.progress.reason).toBe('no way on');
    expect(walker.unfinished).toEqual({ to: '1/2', name: 'Courtyard', left: 0, from: '1/9' });
  });
});

/*
 * Paradigm, 2026-12-27: Rayzor at Entrance Hall 12/2099, whose winch rolls
 * strength and opens `Door [251 picklocks/strength]` west. `You heave mightily
 * on the winch, but it does not budge.` twice, and the walk stood there
 * sending `w`. The realm data names a plain door's lever on the lever alone,
 * so these pulls are `fetchLever`'s and not `pullLevers`'.
 */
describe('a lever the realm rolls for, at a door', () => {
  const WINCH: RemoteLever = { at: '1/1', roomName: 'Hall', say: 'pull winch', chance: true };
  const WEST = routeOf(stepOf(1, 2, 'w', { requirement: GATE, name: 'Fortress Gates' }));
  const ROUNDS = MOVE.leverTries * 5;
  type Walk = ReturnType<typeof walkerOn>;

  /** The gate refusing `rounds` times over. */
  const refused = ({ walker }: Walk, rounds: number): void => {
    for (let round = 0; round < rounds; round += 1) {
      walker.onBlock(wire('direction-failed', { barrier: 'gate' }));
      settle();
    }
  };
  const count = ({ sent }: Walk, command: string): number =>
    sent.filter((each) => each === command).length;

  // Mutants: the pulls bounded at `leverTries`; the notice said at every pull.
  it('pulls it until the way opens, said once', () => {
    const walk = walkerOn({ leversFor: () => [WINCH], stateNow: () => at(1, 1) });
    walk.walker.start(WEST, at(1, 1));
    refused(walk, ROUNDS);
    expect(count(walk, 'pull winch')).toBe(ROUNDS);
    expect(walk.notices.filter((line) => line.includes('some of the time'))).toHaveLength(1);
    expect(walk.walker.progress.status).toBe('walking');
    walk.walker.onCharacter(at(1, 2));
    expect(walk.ends).toEqual([[true, null]]);
  });

  // The control: one that always works, and leaves the gate shut, is not pulled for ever.
  it('still counts a lever that is not rolled for', () => {
    const { chance: _chance, ...sure } = WINCH;
    const walk = walkerOn({ leversFor: () => [sure], stateNow: () => at(1, 1) });
    walk.walker.start(WEST, at(1, 1));
    refused(walk, ROUNDS);
    expect(count(walk, 'pull winch')).toBe(MOVE.leverTries);
  });

  // 1/1104's crowbar. Mutants: the item not asked about; an unread pack or a shared name read as none.
  it('counts one said with an item a listed pack lacks', () => {
    const pulls = (pack: Partial<CharacterState['inventory']>): number => {
      const state = at(1, 1);
      state.inventory = { ...state.inventory, ...pack };
      const walk = walkerOn({
        leversFor: () => [{ ...WINCH, say: 'use crowbar', item: 570 }],
        stateNow: () => state
      });
      walk.walker.start(WEST, at(1, 1));
      refused(walk, ROUNDS);
      return count(walk, 'use crowbar');
    };
    expect(pulls({ listedAt: 1 })).toBe(MOVE.leverTries);
    expect(pulls({ listedAt: 1, rows: [570] })).toBe(ROUNDS);
    expect(pulls({ listedAt: 1, maybeRows: [570] })).toBe(ROUNDS);
    expect(pulls({ listedAt: null })).toBe(ROUNDS);
  });

  // 12/2118's winch opens 12/2122 east. Mutants: the trips bounded; no way there tried for ever;
  // the notice said again on each trip, whose steps land.
  it('goes back for one in another room until the way opens, while there is a way to it', () => {
    let reachable = true;
    const asked: string[] = [];
    const notices: string[] = [];
    const levers = new Levers(
      { enqueue: () => true },
      {
        notice: (message) => notices.push(message),
        leversFor: () => [{ ...WINCH, at: '1/9' }],
        stateNow: () => at(1, 1),
        replan: (to) => {
          asked.push(to);
          return reachable ? routeOf(stepOf(1, 9, 'e')) : 'no way there';
        }
      },
      {
        quiet: () => true,
        stop: () => {},
        stepAgain: () => {},
        kind: () => 'walk',
        destination: () => WEST.steps[0],
        plan: () => null,
        movement: () => MOVE,
        detour: () => {}
      }
    );
    const gate = WEST.steps[0]!;
    for (let trip = 0; trip < ROUNDS; trip += 1) {
      expect(levers.fetchLever(gate)).toBe(true);
      levers.landed();
      expect(levers.finishErrand(at(1, 9))).toBe(true);
    }
    expect(notices.filter((line) => line.includes('some of the time'))).toHaveLength(1);
    reachable = false;
    asked.length = 0;
    expect(levers.fetchLever(gate)).toBe(false);
    expect(levers.fetchLever(gate)).toBe(false);
    expect(asked).toEqual(['1/9']);
  });
});

describe('Levers, put down', () => {
  /** *Pull Levers* as the walk reads it, switched per test. */
  let moving = MOVE;
  /** A walk that records what the errand asked of it. */
  const walkOf = (): LeversWalk & { detours: number } => {
    const walk = {
      detours: 0,
      quiet: () => true,
      stop: () => {},
      stepAgain: () => {},
      kind: () => 'walk' as const,
      destination: () => ROUTE.steps.at(-1),
      plan: () => null,
      movement: () => moving,
      detour: (_route: unknown, _state: unknown, ahead?: () => void) => {
        ahead?.();
        walk.detours += 1;
      }
    };
    return walk;
  };

  // Mutant: reset keeps the gates it made the errand for.
  it('asks after a lever again once put down', () => {
    const asked: string[] = [];
    const levers = new Levers(
      { enqueue: () => true },
      {
        leversFor: () => [LEVER],
        stateNow: () => at(1, 1),
        replan: (to) => {
          asked.push(to);
          return 'no way there';
        }
      },
      walkOf()
    );
    const gate = stepOf(1, 2, 'e', { requirement: GATE });
    levers.fetchLever(gate);
    levers.fetchLever(gate);
    // Positive control: once a walk.
    expect(asked).toEqual(['1/9']);
    levers.reset();
    levers.fetchLever(gate);
    expect(asked).toEqual(['1/9', '1/9']);
  });

  // Mutant: reset keeps the pulls.
  it('gives the pulls back once put down', () => {
    const levers = new Levers({ enqueue: () => true }, {}, walkOf());
    const step = stepOf(1, 2, 'e', { requirement: LEVERED });
    for (let pull = 0; pull < MOVE.leverTries; pull += 1) {
      expect(levers.pullLevers(step)).toBe(true);
    }
    expect(levers.pullLevers(step)).toBe(false);
    levers.reset();
    expect(levers.pullLevers(step)).toBe(true);
  });

  /*
   * Yang at Crumbling Ruin, Entrance 9/1012 (OCI, 2026-12-07): `clear rubble`
   * rolls strength, failed three times, the walk gave up at `leverTries` and
   * wrote the way off, and the fourth, typed by hand, cleared it.
   * Mutants: the chance lever bounded at `leverTries`; blamed once past it;
   * the notice held back on a loop's quiet leg.
   */
  it('pulls a lever the realm rolls for until the way opens, said once', () => {
    const notices: string[] = [];
    const walk = walkOf();
    const rubble: Requirement = { ...LEVERED, actions: [{ say: ['clear rubble'] }] };
    const levers = new Levers(
      { enqueue: () => true },
      {
        notice: (m) => notices.push(m),
        leversFor: () => [{ at: '1/1', roomName: 'Ruin', say: 'clear rubble', chance: true }]
      },
      walk
    );
    const step = stepOf(1, 2, 'n', { requirement: rubble });
    for (let pull = 0; pull < MOVE.leverTries * 5; pull += 1) {
      expect(levers.pullLevers(step)).toBe(true);
      expect(levers.blameable(step)).toBe(false);
    }
    expect(notices.filter((line) => line.includes('clear rubble'))).toHaveLength(1);
  });

  // Pull Levers off (todo 118): the same lever the test above pulls, and none goes.
  it('pulls nothing with Pull Levers off, and says so once', () => {
    const notices: string[] = [];
    const walk = { ...walkOf(), quiet: () => false };
    const levers = new Levers({ enqueue: () => true }, { notice: (m) => notices.push(m) }, walk);
    const step = stepOf(1, 2, 'e', { requirement: LEVERED });
    moving = { ...MOVE, pullLevers: false };
    try {
      expect(levers.pullLevers(step)).toBe(false);
      expect(levers.pullLevers(step)).toBe(false);
      expect(notices).toHaveLength(1);
      moving = MOVE;
      expect(levers.pullLevers(step)).toBe(true);
    } finally {
      moving = MOVE;
    }
  });

  // Mutant: drop keeps the errand.
  it('drops the errand in hand when the walk stops', () => {
    /** An errand made for the gate: the walk sent west to the Guardroom. */
    const onAnErrand = (): Levers => {
      const walk = walkOf();
      const levers = new Levers(
        { enqueue: () => true },
        {
          leversFor: () => [LEVER],
          stateNow: () => at(1, 1),
          replan: (to) => routeOf(to === '1/9' ? stepOf(1, 9, 'w') : stepOf(9, 3, 'e'))
        },
        walk
      );
      expect(levers.fetchLever(stepOf(1, 2, 'e', { requirement: GATE }))).toBe(true);
      expect(walk.detours).toBe(1);
      return levers;
    };
    // Positive control: kept, the Guardroom's arrival is the errand's.
    expect(onAnErrand().finishErrand(at(1, 9))).toBe(true);

    const dropped = onAnErrand();
    dropped.drop();
    expect(dropped.finishErrand(at(1, 9))).toBe(false);
  });

  /*
   * themajorbbs, 2026-12-10: Rayzor reached the lever room 6/889 as a fight
   * began, the loop ended the leg, and the stop cancelled `pull lever` unsent.
   * The errand had counted the room as done, so the next leg walked back to
   * the shut alcove at 6/878 and was refused there on every retry.
   */
  describe('a walk that stops around the lever', () => {
    /** An errand for the gate, with what it queued and where it replanned to. */
    const errandFor = () => {
      const walk = walkOf();
      const queued: Array<{ command: string; onSent?: () => void }> = [];
      const replanned: string[] = [];
      const said: string[] = [];
      const levers = new Levers(
        { enqueue: (intent) => queued.push(intent) > 0 },
        {
          notice: (message) => said.push(message),
          leversFor: () => [LEVER],
          stateNow: () => at(1, 1),
          replan: (to) => {
            replanned.push(to);
            return routeOf(to === '1/9' ? stepOf(1, 9, 'w') : stepOf(9, 3, 'e'));
          }
        },
        walk
      );
      const gate = stepOf(1, 2, 'e', { requirement: GATE });
      expect(levers.fetchLever(gate)).toBe(true);
      return { levers, queued, replanned, said, gate, journey: walk.destination()!.to };
    };

    // Mutant: drop forgets the lever that never went.
    it('goes back for a lever the stop took out of the queue', () => {
      const { levers, queued, replanned, said, journey } = errandFor();
      expect(levers.finishErrand(at(1, 9))).toBe(true);
      expect(queued.map((intent) => intent.command)).toEqual(['pull lever']);
      levers.drop();
      // Said on a loop's quiet leg too: it is why the next walk goes back.
      expect(said).toEqual([t('automation.walk.leverOwed', { phrase: 'pull lever' })]);
      expect(levers.begin(journey)).toBe(true);
      replanned.length = 0;
      expect(levers.resume(at(1, 2))).toBe(true);
      expect(replanned).toEqual(['1/9']);
    });

    it('keeps no errand for a lever that was sent', () => {
      const { levers, queued, journey } = errandFor();
      expect(levers.finishErrand(at(1, 9))).toBe(true);
      queued[0]!.onSent?.();
      levers.drop();
      expect(levers.begin(journey)).toBe(false);
    });

    // Mutant: the stack filled with the one gate, and kept for the next walk.
    it('does not send for a lever from the way to that lever', () => {
      moving = { ...MOVE, leverTries: 10 };
      try {
        const { levers, replanned, gate, journey } = errandFor();
        // The gate again with its lever still to pull: it stands on its own lever's way.
        expect(levers.fetchLever(gate)).toBe(false);
        expect(replanned).toEqual(['1/9']);
        levers.drop();
        expect(levers.begin(journey)).toBe(false);
      } finally {
        moving = MOVE;
      }
    });

    // Mutant: the refusal after the errand is carried into the next walk.
    it('starts the next walk afresh once the gate refuses after its errand', () => {
      // Positive control: stopped on the way to the lever, the errand is taken back.
      const kept = errandFor();
      kept.levers.drop();
      expect(kept.levers.begin(kept.journey)).toBe(true);

      const { levers, queued, said, gate, journey } = errandFor();
      // Sent for again up to `leverTries`, each pulled before the next refusal.
      for (let tries = 1; tries < MOVE.leverTries; tries += 1) {
        levers.finishErrand(at(1, 9));
        queued.at(-1)!.onSent?.();
        expect(levers.fetchLever(gate)).toBe(true);
      }
      levers.finishErrand(at(1, 9));
      queued.at(-1)!.onSent?.();
      expect(queued).toHaveLength(MOVE.leverTries);
      expect(levers.fetchLever(gate)).toBe(false);
      levers.drop();
      expect(said).toEqual([t('automation.walk.leverAfresh')]);
      expect(levers.begin(journey)).toBe(false);
      expect(levers.fetchLever(gate)).toBe(true);
    });
  });
});

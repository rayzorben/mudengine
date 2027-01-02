/**
 * Walker: doors, locked barriers, hidden exits, levers, gates, portals and dark rooms on the way.
 * Helpers and hooks: `Walker.harness.ts`.
 */
import { describe, expect, it, vi } from 'vitest';
import { gateWords } from '../../../shared/gateWords';
import { t } from '../../app/i18n';
import { tuning } from '../../app/tuning';
import { Walker } from '../Walker';
import { CONFIG as config, ROUTE, at, moves, routeOf, stepOf } from '../walk/__tests__/walking';
import { EMPTY_CHARACTER, type CharacterState } from '../../../shared/character';
import type { AutomationConfig } from '../../../shared/config';
import type { Brief } from '../../../shared/pills';
import type { Direction, RemoteLever, Route, RouteStep } from '../../../shared/world';
import { wireExit } from '../../../shared/entities';
import {
  NUDGE,
  TUNING,
  block,
  notices,
  queue,
  sent,
  setWalker,
  useWalkerHarness,
  walker
} from './Walker.harness';

useWalkerHarness();

/*
 * `automation.movement`: what a route is allowed to do on the way.
 *
 * The door case is the interesting one, because it is the exception to the
 * comment that used to sit in `onBlock` — *"a shut door is shut until something
 * opens it"*, which is true and is also the description of a command.
 */
describe('a door in the way', () => {
  const withMovement = (over: Partial<AutomationConfig['movement']>): Walker =>
    new Walker({ ...config, movement: { ...config.movement, ...over } }, queue, {
      notice: (m) => notices.push(m)
    });

  /*
   * A route whose first step is through a door the realm says wants item 177.
   * `edgePenalty` only plans one of these once a listing has landed and the
   * pack holds the key, so this is the ordinary shape of a keyed step rather
   * than a corner.
   */
  const KEYED: Route = {
    ...ROUTE,
    steps: [{ ...ROUTE.steps[0]!, requirement: { kind: 'key', raw: 'Key: 177', keyId: 177 } }]
  };

  /*
   * Reported 2026-09-06: two bone keys in the pack, a hundred and forty-three
   * on the floor, and the walk bashed the locked door six times without ever
   * trying the key. The rung goes above pick and bash and answers to neither
   * switch — see `Barriers.force`.
   */
  it('uses the key it is carrying rather than bashing the door', () => {
    const walk = new Walker(
      { ...config, movement: { ...config.movement, bashDoors: true } },
      queue,
      {
        notice: (m) => notices.push(m),
        keyToUse: (id) => (id === 177 ? 'bone key' : null)
      }
    );
    walk.start(KEYED, at(1, 1));
    walk.onBlock(block('direction-failed', { barrier: 'door' }));
    vi.advanceTimersByTime(200);
    expect(sent).toEqual(['e', 'use bone key e']);

    /*
     * Unlocked is not open. The key earns the same sentence a successful pick
     * does — `You successfully unlocked the door.`, `Door.TryUnlock` and the
     * pick path share it — so it lands in the machinery that was already
     * there: an `open` first, unconditionally, and then the step again.
     */
    walk.onBlock(block('door-changed', { barrier: 'door', state2: 'unlocked' }));
    vi.advanceTimersByTime(200);
    expect(sent).toEqual(['e', 'use bone key e', 'open e', 'e']);
    walk.dispose();
  });

  /* A key the pack does not hold is not typed: the rung yields to the ones
     under it rather than sending `use  e`. */
  it('bashes when the key is not in the pack', () => {
    const walk = new Walker(
      { ...config, movement: { ...config.movement, bashDoors: true } },
      queue,
      {
        notice: (m) => notices.push(m),
        keyToUse: () => null
      }
    );
    walk.start(KEYED, at(1, 1));
    walk.onBlock(block('direction-failed', { barrier: 'door' }));
    vi.advanceTimersByTime(200);
    expect(sent).toEqual(['e', 'bas e']);
    walk.dispose();
  });

  /*
   * A key that does not match the door answers `Your command had no effect.`
   * — the commonest line in the game after the status line, which is why it
   * moves the ladder on only while this walk has a `use` of its own in flight.
   */
  it('falls through to the next rung when the key does not fit', () => {
    const walk = new Walker(
      { ...config, movement: { ...config.movement, bashDoors: true } },
      queue,
      {
        notice: (m) => notices.push(m),
        keyToUse: () => 'bone key'
      }
    );
    walk.start(KEYED, at(1, 1));
    walk.onBlock(block('direction-failed', { barrier: 'door' }));
    vi.advanceTimersByTime(200);
    expect(sent).toEqual(['e', 'use bone key e']);

    walk.onBlock(block('command-no-effect'));
    vi.advanceTimersByTime(200);
    expect(sent).toEqual(['e', 'use bone key e', 'bas e']);
    walk.dispose();
  });

  /* And it is spent once per run of the ladder: a key that did not work will
     not work on being sent again in the same breath. */
  it('does not send the key twice in one run of the ladder', () => {
    const walk = new Walker(
      { ...config, movement: { ...config.movement, bashDoors: false } },
      queue,
      {
        notice: (m) => notices.push(m),
        keyToUse: () => 'bone key'
      }
    );
    walk.start(KEYED, at(1, 1));
    walk.onBlock(block('direction-failed', { barrier: 'door' }));
    vi.advanceTimersByTime(200);
    walk.onBlock(block('command-no-effect'));
    vi.advanceTimersByTime(200);
    expect(sent.filter((c) => c.startsWith('use'))).toEqual(['use bone key e']);
    walk.dispose();
  });

  /*
   * The step is no longer queued behind the `open`: the two answers that
   * decide the next rung come back first (`Barriers.sendOpen`). It goes out on
   * the door opening — or, as here, on the deadline that stands in for a
   * success sentence this client did not read.
   */
  it('opens it and takes the step again', () => {
    const open = withMovement({ openDoors: true, openTries: 1 });
    open.start(ROUTE, at(1, 1));
    open.onBlock(block('direction-failed', { barrier: 'door' }));
    vi.advanceTimersByTime(200);
    expect(sent).toEqual(['e', 'open e']);

    open.onBlock(block('door-changed', { barrier: 'door', state: 'open' }));
    vi.advanceTimersByTime(200);

    expect(open.progress.status).toBe('walking');
    expect(sent).toEqual(['e', 'open e', 'e']);
    open.dispose();
  });

  /*
   * `The <…> is now open.` is read out of the server's source and only ever
   * captured with `door` in it, so a realm that phrases it some third way
   * would leave the walk waiting on a sentence nothing matches. The deadline
   * sends the step anyway — the behaviour this had before `open` waited for
   * an answer at all, one round trip later.
   */
  it('takes the step anyway when nothing answers the open', () => {
    const open = withMovement({ openDoors: true, openTries: 1 });
    open.start(ROUTE, at(1, 1));
    open.onBlock(block('direction-failed', { barrier: 'door' }));
    vi.advanceTimersByTime(200);
    expect(sent).toEqual(['e', 'open e']);

    vi.advanceTimersByTime(TUNING.walk.nudgeAfterMs + 50);
    expect(moves(sent)).toEqual(['e', 'open e', 'e']);
    open.dispose();
  });

  /*
   * The two `direction-failed` shapes are not one fact. `There is no exit in
   * that direction!` says the realm data was wrong, and no amount of opening
   * helps — which is why the pattern captures the barrier rather than the
   * walker matching on the sentence.
   */
  it('does not try to open a wall', () => {
    const open = withMovement({ openDoors: true, openTries: 1 });
    open.start(ROUTE, at(1, 1));
    open.onBlock(block('direction-failed'));

    expect(open.progress.status).toBe('stopped');
    expect(sent).toEqual(['e']);
    open.dispose();
  });

  /*
   * A locked gate answers the same way every time, so the budget runs out —
   * and with nothing else turned on the walk **holds** rather than ending. It
   * is a shut door, not a broken route: see `Barriers.holdAtBarrier`.
   */
  it('holds after the tries it was given, and says so once', () => {
    const open = withMovement({ openDoors: true, openTries: 1 });
    open.start(ROUTE, at(1, 1));
    open.onBlock(block('direction-failed', { barrier: 'gate' }));
    vi.advanceTimersByTime(200);
    open.onBlock(block('open-failed', { barrier: 'gate', reason: 'locked' }));

    expect(open.progress).toMatchObject({ status: 'walking', hold: 'barrier' });
    expect(sent).toEqual(['e', 'open e']);
    expect(notices.at(-1)).toBe(
      t('automation.walk.barrierHolding', {
        barrier: 'gate',
        detail: t('automation.walk.barrierNotAllowed')
      })
    );

    // And the whole ladder again on its own clock, with no second line about
    // the same shut gate.
    const said = notices.length;
    vi.advanceTimersByTime(TUNING.walk.barrierRetryMs + 50);
    expect(moves(sent)).toEqual(['e', 'open e', 'e']);
    open.onBlock(block('direction-failed', { barrier: 'gate' }));
    vi.advanceTimersByTime(200);
    expect(notices.length).toBe(said);
    open.dispose();
  });

  /*
   * **And the lock is remembered between rounds.** It was not: `forgetBarrier`
   * cleared it on every retry, so the round that follows sent `open` at a gate
   * the server had already called locked — twelve rounds of `e`, `open e`,
   * twenty-four commands to be told twice over what the first two said. The
   * whole exchange was reported off the wire as todo 01 (`Inner Gate`, a gate
   * wanting 301 picklocks, a character with none).
   *
   * The ladder still runs again — a bash or a pick may roll better, and
   * somebody else may walk through — so what this asserts is the *shape* of a
   * round: the direction, and nothing spent on the rung the server has already
   * answered.
   */
  it('never opens again at a gate the server has called locked', () => {
    const open = withMovement({ openDoors: true, openTries: 3 });
    open.start(ROUTE, at(1, 1));
    open.onBlock(block('direction-failed', { barrier: 'gate' }));
    vi.advanceTimersByTime(200);
    open.onBlock(block('open-failed', { barrier: 'gate', reason: 'locked' }));
    expect(moves(sent)).toEqual(['e', 'open e']);

    for (let round = 0; round < 3; round += 1) {
      vi.advanceTimersByTime(TUNING.walk.barrierRetryMs + 50);
      open.onBlock(block('direction-failed', { barrier: 'gate' }));
      vi.advanceTimersByTime(200);
    }
    // Three more rounds, three more directions, and not one more `open`.
    expect(moves(sent)).toEqual(['e', 'open e', 'e', 'e', 'e']);
    expect(open.progress).toMatchObject({ status: 'walking', hold: 'barrier' });
    open.dispose();
  });

  /*
   * `That is not a door or a gate!` is the other `open-failed` shape and says
   * nothing about a lock — the realm data was wrong about the barrier — so the
   * budget is left alone and the next round asks again.
   */
  it('opens again after a refusal that was not about a lock', () => {
    const open = withMovement({ openDoors: true, openTries: 3 });
    open.start(ROUTE, at(1, 1));
    open.onBlock(block('direction-failed', { barrier: 'gate' }));
    vi.advanceTimersByTime(200);
    open.onBlock(block('open-failed', { barrier: 'gate' }));
    vi.advanceTimersByTime(TUNING.walk.barrierRetryMs + 50);
    open.onBlock(block('direction-failed', { barrier: 'gate' }));
    vi.advanceTimersByTime(200);
    expect(moves(sent)).toEqual(['e', 'open e', 'e', 'open e']);
    open.dispose();
  });

  /* And the rounds are bounded, or an unattended character stands there all
     evening at a door nothing in this client is working on. */
  it('gives up on the door once the rounds are spent', () => {
    const open = withMovement({ openDoors: true, openTries: 1 });
    open.start(ROUTE, at(1, 1));
    for (let round = 0; round <= TUNING.walk.barrierRetries; round += 1) {
      open.onBlock(block('direction-failed', { barrier: 'gate' }));
      vi.advanceTimersByTime(200);
      open.onBlock(block('open-failed', { barrier: 'gate', reason: 'locked' }));
      vi.advanceTimersByTime(TUNING.walk.barrierRetryMs + 50);
    }

    expect(open.progress.status).toBe('stopped');
    expect(open.progress.reason).toBe(
      t('automation.walk.reasonBarrier', {
        barrier: 'gate',
        command: 'e',
        detail: t('automation.walk.barrierNotAllowed')
      })
    );
    open.dispose();
  });

  it('holds at a door when it was not asked to open one', () => {
    walker.start(ROUTE, at(1, 1));
    walker.onBlock(block('direction-failed', { barrier: 'door' }));

    expect(walker.progress).toMatchObject({ status: 'walking', hold: 'barrier' });
    expect(sent).toEqual(['e']);
  });

  /*
   * Per step, not per route: a corridor with a door at each end is two ordinary
   * steps, and a budget spent on the first must not refuse the second.
   */
  it('gives each step its own budget', () => {
    const open = withMovement({ openDoors: true, openTries: 1 });
    open.start(ROUTE, at(1, 1));
    open.onBlock(block('direction-failed', { barrier: 'door' }));
    vi.advanceTimersByTime(200);
    open.onBlock(block('door-changed', { barrier: 'door', state: 'open' }));
    vi.advanceTimersByTime(200);
    open.onCharacter(at(1, 2, { room: { ...EMPTY_CHARACTER.room, map: 1, number: 2 } }));
    vi.advanceTimersByTime(200);
    // The second step's own door, and its own `open`.
    open.onBlock(block('direction-failed', { barrier: 'door' }));
    // Past the pacing window's own timeout: five commands with no prompt to
    // acknowledge them is more credit than the queue holds, which is the
    // queue's job and not this one's.
    vi.advanceTimersByTime(3000);

    expect(sent).toEqual(['e', 'open e', 'e', 'e', 'open e', 'e']);
    open.dispose();
  });
});

/*
 * The room has already said the door is shut.
 *
 * todo 01, reported off the wire: `Obvious exits: north, closed door south`,
 * and the client sent `s` to be told `The door is closed!`. The step was a
 * command spent on a fact the room block already carried — the same argument
 * `mustSearchFirst` makes about a hidden exit the room has not printed.
 */
describe('a door the room has already said is shut', () => {
  const withMovement = (over: Partial<AutomationConfig['movement']>, state: CharacterState) =>
    new Walker({ ...config, movement: { ...config.movement, ...over } }, queue, {
      notice: (m) => notices.push(m),
      stateNow: () => state
    });

  /** Standing in 1/1 with the room's `Obvious exits:` line as given. */
  const printing = (...exits: Array<[string, string | null]>): CharacterState =>
    at(1, 1, {
      room: {
        ...structuredClone(EMPTY_CHARACTER.room),
        map: 1,
        number: 1,
        exits: exits.map(([direction, note]) => wireExit(direction, note))
      }
    });

  it('opens it instead of spending the step to be refused', () => {
    const shut = printing(['n', null], ['e', 'closed door']);
    const walk = withMovement({ openDoors: true, openTries: 1 }, shut);
    walk.start(ROUTE, shut);
    vi.advanceTimersByTime(50);

    expect(sent).toEqual(['open e']);
    walk.dispose();
  });

  /* And the step goes out on the door opening, exactly as the reactive rung
     leaves it — one command shorter. */
  it('takes the step once the door answers', () => {
    const shut = printing(['e', 'closed gate']);
    const walk = withMovement({ openDoors: true, openTries: 1 }, shut);
    walk.start(ROUTE, shut);
    vi.advanceTimersByTime(50);
    expect(sent).toEqual(['open e']);

    walk.onBlock(block('door-changed', { barrier: 'gate', state: 'open' }));
    vi.advanceTimersByTime(200);

    expect(sent).toEqual(['open e', 'e']);
    expect(walk.progress.status).toBe('walking');
    walk.dispose();
  });

  /* A door the room says is open is not opened again: `open` at one answers
     `The door is already open.` and buys nothing. */
  it('walks straight through a door the room says is open', () => {
    const ajar = printing(['e', 'open door']);
    const walk = withMovement({ openDoors: true, openTries: 1 }, ajar);
    walk.start(ROUTE, ajar);
    vi.advanceTimersByTime(50);

    expect(sent).toEqual(['e']);
    walk.dispose();
  });

  /* A room whose exits were never read proves nothing — a blinding room prints
     no list at all, and the refusal is answered the way it always was. */
  it('does not read an empty exit list as a shut door', () => {
    const dark = printing();
    const walk = withMovement({ openDoors: true, openTries: 1 }, dark);
    walk.start(ROUTE, dark);
    vi.advanceTimersByTime(50);

    expect(sent).toEqual(['e']);
    walk.dispose();
  });

  /* The switch is the switch. With `openDoors` off nothing is sent at the
     door, pre-emptively or otherwise. */
  it('sends the step when it was not asked to open doors', () => {
    const shut = printing(['e', 'closed door']);
    const walk = withMovement({ openDoors: false }, shut);
    walk.start(ROUTE, shut);
    vi.advanceTimersByTime(50);

    expect(sent).toEqual(['e']);
    walk.dispose();
  });

  /*
   * And a door the server has called locked is not opened again on the barrier
   * round's retry: the room block still says `closed door`, because it does not
   * reprint, and `open` at a lock answers the same word every time. The step
   * falls through so `onRefusedStep` reaches the forcing rungs as before.
   */
  it('does not open a door it has been told is locked', () => {
    const shut = printing(['e', 'closed door']);
    const walk = withMovement({ openDoors: true, openTries: 1 }, shut);
    walk.start(ROUTE, shut);
    vi.advanceTimersByTime(50);
    expect(sent).toEqual(['open e']);

    walk.onBlock(block('open-failed', { barrier: 'door', reason: 'locked' }));
    vi.advanceTimersByTime(TUNING.walk.barrierRetryMs + 50);

    expect(moves(sent)).toEqual(['open e', 'e']);
    walk.dispose();
  });
});

/*
 * Forcing what `open` cannot get past.
 *
 * The whole ladder, in the order the sewers under Newhaven walked it: shut,
 * open, locked, and then either a lock-pick or a shoulder. The transcript that
 * produced this feature ran `w`, `open w` three times and stopped — three
 * commands spent to be told the same word three times.
 */
describe('a locked barrier in the way', () => {
  /** The same route, with a door on the first step the realm records a number for. */
  const gated = (requirement: Route['steps'][number]['requirement']): Route => ({
    ...ROUTE,
    steps: [{ ...ROUTE.steps[0]!, requirement }, ROUTE.steps[1]!]
  });

  const door = (over: Record<string, unknown> = {}) =>
    ({ kind: 'door', raw: 'Door [41 picklocks/strength]', ...over }) as NonNullable<
      Route['steps'][number]['requirement']
    >;

  const forcing = (over: Partial<AutomationConfig['movement']>): Walker =>
    new Walker({ ...config, movement: { ...config.movement, ...over } }, queue, {
      notice: (m) => notices.push(m),
      // Standing: these walks are nudged, which only a character up may be (todo 764).
      onTheGround: () => false
    });

  /** The character standing at 1/1 with a stat sheet the walker has seen. */
  const skilled = (strength: number | null, picklocks: number | null): CharacterState => {
    const state = at(1, 1);
    return {
      ...state,
      progress: { ...state.progress, strength, picklocks }
    };
  };

  it('stops opening the moment the server says the door is locked', () => {
    const walk = forcing({ openDoors: true, openTries: 3 });
    walk.start(gated(door({ pickDifficulty: 41, bashDifficulty: 41 })), skilled(60, 0));
    walk.onCharacter(skilled(60, 0));
    walk.onBlock(block('direction-failed', { barrier: 'door' }));
    vi.advanceTimersByTime(200);
    // `The door is locked.` — opening is spent, whatever the budget said, and
    // the move that used to be queued behind the `open` is never sent.
    walk.onBlock(block('open-failed', { barrier: 'door', reason: 'locked' }));
    vi.advanceTimersByTime(200);

    // One `open`, not three, and no second `e`. What it did not send is the
    // point of the whole change.
    expect(sent).toEqual(['e', 'open e']);
    expect(walk.progress).toMatchObject({ status: 'walking', hold: 'barrier' });
    walk.dispose();
  });

  it('bashes a locked door when strength is within reach of the realm’s number', () => {
    const walk = forcing({ openDoors: true, openTries: 1, bashDoors: true, bashTries: 2 });
    walk.start(gated(door({ pickDifficulty: 41, bashDifficulty: 41 })), skilled(35, 0));
    // 35 against 41 is inside the ten-point margin.
    walk.onCharacter(skilled(35, 0));
    walk.onBlock(block('direction-failed', { barrier: 'door' }));
    vi.advanceTimersByTime(200);
    walk.onBlock(block('open-failed', { barrier: 'door', reason: 'locked' }));
    vi.advanceTimersByTime(200);

    // Straight from the locked answer to the bash: no move spent on a door
    // the client has just been told is locked.
    expect(sent).toEqual(['e', 'open e', 'bas e']);

    // `Your attempts to bash through fail!` — one more, and no more than that.
    walk.onBlock(block('bash-failed'));
    // Past the pacing window's own timeout: four commands with no prompt to
    // acknowledge them is more credit than the queue holds, which is the
    // queue's business and not this one's.
    vi.advanceTimersByTime(3000);
    expect(sent).toEqual(['e', 'open e', 'bas e', 'bas e', NUDGE]);

    /*
     * `You bashed the door open.` The barrier is open and the character has
     * not moved (`captures/005`), so the direction goes out again — and
     * nothing is opened, because a bashed door is open already.
     */
    walk.onBlock(block('door-changed', { barrier: 'door', state: 'open' }));
    vi.advanceTimersByTime(3000);
    expect(sent).toEqual(['e', 'open e', 'bas e', 'bas e', NUDGE, 'e', NUDGE]);
    expect(walk.progress.status).toBe('walking');
    walk.dispose();
  });

  it('picks before bashing, and opens the door the pick unlocked', () => {
    const walk = forcing({
      openDoors: true,
      openTries: 1,
      bashDoors: true,
      bashTries: 2,
      pickLocks: true,
      pickTries: 2
    });
    walk.start(gated(door({ pickDifficulty: 41, bashDifficulty: 41 })), skilled(200, 30));
    walk.onCharacter(skilled(200, 30));
    walk.onBlock(block('direction-failed', { barrier: 'door' }));
    vi.advanceTimersByTime(200);
    walk.onBlock(block('open-failed', { barrier: 'door', reason: 'locked' }));
    vi.advanceTimersByTime(200);

    // Strength is well past the number and picklocks only just inside it, and
    // the pick still goes first: it is the attempt that costs no health.
    expect(sent).toEqual(['e', 'open e', 'pi e']);

    // `Your skill fails you this time.` — the same sentence a failed disarm
    // gets, read as a pick only because the walker asked the question.
    walk.onBlock(block('skill-failed'));
    vi.advanceTimersByTime(3000);
    expect(sent).toEqual(['e', 'open e', 'pi e', 'pi e', NUDGE]);

    /*
     * `You successfully unlocked the door.` — unlocked and still shut, so an
     * `open` goes first. That `open` is a rung like any other now, so the step
     * follows its answer rather than being queued blind behind it.
     */
    walk.onBlock(block('door-changed', { barrier2: 'door', state2: 'unlocked' }));
    vi.advanceTimersByTime(3000);
    expect(moves(sent)).toEqual(['e', 'open e', 'pi e', 'pi e', 'open e', 'e']);
    walk.dispose();
  });

  /*
   * The pick budget runs out and the bash budget has not, so the ladder moves
   * across rather than stopping — the two are rungs, not alternatives.
   */
  it('falls through from picking to bashing when the picks run out', () => {
    const walk = forcing({ bashDoors: true, bashTries: 1, pickLocks: true, pickTries: 1 });
    walk.start(gated(door({ pickDifficulty: 41, bashDifficulty: 41 })), skilled(200, 200));
    walk.onCharacter(skilled(200, 200));
    walk.onBlock(block('direction-failed', { barrier: 'door' }));
    vi.advanceTimersByTime(200);
    walk.onBlock(block('skill-failed'));
    vi.advanceTimersByTime(200);
    walk.onBlock(block('bash-failed'));
    vi.advanceTimersByTime(200);

    expect(sent).toEqual(['e', 'pi e', 'bas e']);
    // Every rung spent, so it waits at the door rather than ending the
    // journey — and it says which door and what it wanted, rather than `the
    // game refused e`.
    expect(walk.progress).toMatchObject({ status: 'walking', hold: 'barrier' });
    // The failed rung names no barrier of its own, so the dictionary's word stands in.
    expect(notices.at(-1)).toBe(
      t('automation.walk.barrierHolding', {
        barrier: t('automation.walk.fallbackBarrier'),
        detail: t('automation.walk.barrierHeld')
      })
    );
    walk.dispose();
  });

  it('does not bash a lock the realm says only picklocks open', () => {
    const walk = forcing({ bashDoors: true, bashTries: 3 });
    // `Key: 2126 [or 157 picklocks]`: no strength number at all.
    walk.start(
      gated(door({ raw: 'Key: 2126 [or 157 picklocks]', pickDifficulty: 157 })),
      skilled(400, 0)
    );
    walk.onCharacter(skilled(400, 0));
    walk.onBlock(block('direction-failed', { barrier: 'door' }));

    expect(sent).toEqual(['e']);
    expect(walk.progress).toMatchObject({ status: 'walking', hold: 'barrier' });
    walk.dispose();
  });

  it('refuses when the character is not close enough, and says the numbers', () => {
    const walk = forcing({ bashDoors: true, bashTries: 3, pickLocks: true, pickTries: 3 });
    walk.start(gated(door({ pickDifficulty: 1000, bashDifficulty: 1000 })), skilled(30, 10));
    walk.onCharacter(skilled(30, 10));
    walk.onBlock(block('direction-failed', { barrier: 'door' }));

    expect(sent).toEqual(['e']);
    expect(walk.progress).toMatchObject({ status: 'walking', hold: 'barrier' });
    expect(notices.at(-1)).toBe(
      t('automation.walk.barrierHolding', {
        barrier: 'door',
        detail: t('automation.walk.barrierTooHard', { wanted: 1000, picklocks: 10, strength: 30 })
      })
    );
    walk.dispose();
  });

  /*
   * An unknown skill never meets a stated number — the same direction every
   * threshold in this client takes, and here the cheap one: the sheet is one
   * `st` away.
   */
  it('does not force on a stat sheet nobody has read', () => {
    const walk = forcing({ bashDoors: true, bashTries: 3, pickLocks: true, pickTries: 3 });
    walk.start(gated(door({ pickDifficulty: 20, bashDifficulty: 20 })), at(1, 1));
    walk.onBlock(block('direction-failed', { barrier: 'door' }));

    expect(sent).toEqual(['e']);
    expect(walk.progress).toMatchObject({ status: 'walking', hold: 'barrier' });
    walk.dispose();
  });

  /*
   * A bash is the one rung paid for in hit points — `You take 1 damage for
   * bashing the gate!` — and the ladder now repeats, so without this a
   * character can knock itself out at a door with nothing else in the room
   * threatening it. `restBelow` is the figure that already says this character
   * does not travel below this.
   */
  it('will not spend a bash while the character is under the travel floor', () => {
    const hurt = (fraction: number): CharacterState => {
      const state = skilled(400, 0);
      return { ...state, vitals: { ...state.vitals, hp: fraction * 100, hpMax: 100 } };
    };
    const walk = new Walker(
      { ...config, movement: { ...config.movement, bashDoors: true, bashTries: 3 } },
      queue,
      {
        notice: (m) => notices.push(m),
        stateNow: () => hurt(0.2)
      }
    );
    // A loop's leg: `holdWhenHurt` off, because `LoopRunner` holds the lap
    // between legs. That is the walk this gate exists for — within a leg
    // nothing else is watching the health.
    walk.start(gated(door({ bashDifficulty: 41 })), hurt(0.2), { holdWhenHurt: false });
    walk.onCharacter(hurt(0.2));
    walk.onBlock(block('direction-failed', { barrier: 'door' }));
    vi.advanceTimersByTime(200);

    // Nothing bashed, and it waits at the door instead of ending the journey:
    // the health is what the wait is for.
    expect(sent).toEqual(['e']);
    expect(walk.progress).toMatchObject({ status: 'walking', hold: 'barrier' });
    walk.dispose();
  });

  it('bashes once the health is back', () => {
    let fraction = 0.2;
    const state = (): CharacterState => {
      const base = skilled(400, 0);
      return { ...base, vitals: { ...base.vitals, hp: fraction * 100, hpMax: 100 } };
    };
    const walk = new Walker(
      { ...config, movement: { ...config.movement, bashDoors: true, bashTries: 3 } },
      queue,
      {
        notice: (m) => notices.push(m),
        stateNow: () => state()
      }
    );
    walk.start(gated(door({ bashDifficulty: 41 })), state(), { holdWhenHurt: false });
    walk.onCharacter(state());
    walk.onBlock(block('direction-failed', { barrier: 'door' }));
    vi.advanceTimersByTime(200);
    expect(sent).toEqual(['e']);

    fraction = 0.9;
    vi.advanceTimersByTime(TUNING.walk.barrierRetryMs + 50);
    walk.onBlock(block('direction-failed', { barrier: 'door' }));
    vi.advanceTimersByTime(200);

    expect(moves(sent)).toEqual(['e', 'e', 'bas e']);
    walk.dispose();
  });

  /*
   * `Door` with no bracket, 1,015 of them in the shipped realm. The router
   * prices these as ordinary and routes through them, so refusing to force one
   * would make the plan a promise the walk breaks.
   */
  it('forces a barrier the realm records no number for', () => {
    const walk = forcing({ bashDoors: true, bashTries: 1 });
    walk.start(gated({ kind: 'door', raw: 'Door' }), at(1, 1));
    walk.onBlock(block('direction-failed', { barrier: 'door' }));
    vi.advanceTimersByTime(200);

    expect(sent).toEqual(['e', 'bas e']);
    walk.dispose();
  });

  it('leaves a wall alone however much forcing is turned on', () => {
    const walk = forcing({ bashDoors: true, bashTries: 3, pickLocks: true, pickTries: 3 });
    walk.start(gated(door({ pickDifficulty: 0, bashDifficulty: 0 })), skilled(200, 200));
    // `There is no exit in that direction!` — no barrier captured.
    walk.onBlock(block('direction-failed'));

    expect(sent).toEqual(['e']);
    expect(walk.progress.status).toBe('stopped');
    walk.dispose();
  });

  /*
   * A hand-typed `bas` at a door the player is dealing with themselves must
   * not be read as an answer to a question the walker never asked.
   */
  it('ignores a bash it did not send', () => {
    const walk = forcing({ bashDoors: true, bashTries: 3 });
    walk.start(gated(door({ pickDifficulty: 41, bashDifficulty: 41 })), skilled(200, 0));
    walk.onCharacter(skilled(200, 0));
    walk.onBlock(block('bash-failed'));
    walk.onBlock(block('door-changed', { state: 'open' }));
    vi.advanceTimersByTime(200);

    expect(sent).toEqual(['e']);
    expect(walk.progress.status).toBe('walking');
    walk.dispose();
  });
});

describe('an exit the realm data promised and the server refused', () => {
  it('names the edge, and only for the no-exit shape', () => {
    const refused: string[] = [];
    setWalker(
      new Walker(config, queue, {
        refused: (from, direction) => refused.push(`${from}|${direction}`)
      })
    );
    walker.start(ROUTE, at(1, 1));
    vi.advanceTimersByTime(50);
    walker.onBlock(block('direction-failed'));
    expect(refused).toEqual(['1/1|e']);
    expect(walker.progress.status).toBe('stopped');
  });

  /*
   * 2026-10-02: a toll the purse did not cover banned the gate for the session.
   * A toll the realm data records is priced against the purse, so it is left
   * out; one it does not record is still written down.
   */
  it('says nothing for a recorded toll the purse did not cover, and names the toll in the stop', () => {
    const refused: string[] = [];
    const reasons: string[] = [];
    setWalker(
      new Walker(config, queue, {
        refused: (from, direction) => refused.push(`${from}|${direction}`),
        ended: (_arrived, reason) => void reasons.push(reason ?? '')
      })
    );
    const gate = routeOf(
      stepOf(1, 2, 'e', {
        name: 'Toll Gate',
        requirement: { kind: 'toll', tollCopper: 500, raw: 'Toll: 5' }
      })
    );
    walker.start(gate, at(1, 1));
    vi.advanceTimersByTime(50);
    walker.onBlock(block('direction-failed', { toll: '5 gold crowns' }));
    expect(refused).toEqual([]);
    expect(walker.progress.status).toBe('stopped');
    expect(reasons.at(-1)).toBe(
      t('automation.walk.reasonToll', { command: 'e', toll: '5 gold crowns' })
    );

    setWalker(
      new Walker(config, queue, {
        refused: (from, direction) => refused.push(`${from}|${direction}`)
      })
    );
    walker.start(ROUTE, at(1, 1));
    vi.advanceTimersByTime(50);
    walker.onBlock(block('direction-failed', { toll: '5 gold crowns' }));
    expect(refused).toEqual(['1/1|e']);
  });

  it('says nothing for a closed door, which open can still answer', () => {
    const refused: string[] = [];
    setWalker(
      new Walker({ ...config, movement: { ...config.movement, openDoors: false } }, queue, {
        refused: (from, direction) => refused.push(`${from}|${direction}`)
      })
    );
    walker.start(ROUTE, at(1, 1));
    vi.advanceTimersByTime(50);
    walker.onBlock(block('direction-failed', { barrier: 'door' }));
    expect(refused).toEqual([]);
  });

  /*
   * The failure this was written for, off the wire on 2026-08-30: a fight
   * ended while a loop's `ne` was unanswered, the loop replanned from the room
   * it had left and sent `ne` again, and the refusal that earned was booked
   * against the `se` that had gone out behind it. `1/1|e` is a corridor the
   * character had just walked, struck out of every route for the session.
   */
  it('blames nothing when a second move is unanswered', () => {
    const refused: string[] = [];
    // Nothing outstanding when the leg is planned, and two moves out by the
    // time the refusal lands: the step's own, and one this route never sent.
    let pending = 0;
    setWalker(
      new Walker(config, queue, {
        refused: (from, direction) => refused.push(`${from}|${direction}`),
        pendingMoves: () => pending
      })
    );
    walker.start(ROUTE, at(1, 1));
    vi.advanceTimersByTime(50);
    pending = 2;
    walker.onBlock(block('direction-failed'));

    expect(refused).toEqual([]);
    // The walk still stops, and as *lost* rather than as a refused route —
    // which is what makes a loop ask `rm` and keep the stop.
    expect(walker.progress.status).toBe('stopped');
    expect(walker.progress.reason).toBe(t('automation.walk.reasonAmbiguous'));
  });

  it('blames the edge when the refusal is the only move outstanding', () => {
    const refused: string[] = [];
    let pending = 0;
    setWalker(
      new Walker(config, queue, {
        refused: (from, direction) => refused.push(`${from}|${direction}`),
        pendingMoves: () => pending
      })
    );
    walker.start(ROUTE, at(1, 1));
    vi.advanceTimersByTime(50);
    pending = 1;
    walker.onBlock(block('direction-failed'));

    expect(refused).toEqual(['1/1|e']);
  });
});

/*
 * `Hidden/Searchable` — 249 of them in the shipped realm, and `edgePenalty`
 * prices a route through one *including* the search. Before this the walk sent
 * a bare direction, was told `There is no exit in that direction!` as the realm
 * data said it would be, and then struck the exit out of every route.
 */
describe('a hidden exit in the way', () => {
  const hidden: Route = {
    ...ROUTE,
    steps: [
      {
        ...ROUTE.steps[0]!,
        requirement: { kind: 'hidden', raw: 'Hidden/Searchable', searchable: true }
      }
    ]
  };

  it('searches for it, holds, and sends the step again', () => {
    walker.start(hidden, at(1, 1));
    vi.advanceTimersByTime(50);
    walker.onBlock(block('direction-failed'));
    expect(walker.progress.hold).toBe('searching');

    vi.advanceTimersByTime(TUNING.walk.searchRetryMs + 50);
    expect(sent).toEqual(['e', 'search e', 'e']);
    expect(walker.progress.status).toBe('walking');
  });

  /*
   * And it says so again on a slow clock. The barrier's hold says its line
   * once because it lasts a round and then ends the walk; this one has no
   * ceiling, so said once the reason a character is standing in a corridor at
   * 3am is a line eight hours up the scrollback.
   */
  it('repeats why it is standing still, on a slow clock', () => {
    const held = printing(['n', null]);
    const walk = new Walker(config, queue, {
      notice: (message) => notices.push(message),
      stateNow: () => held
    });
    walk.start(hidden, held);
    vi.advanceTimersByTime(TUNING.walk.searchRetryMs * 4);
    // Four searches, one line: it is not one per round.
    expect(
      notices.filter(
        (line) => line === t('automation.walk.searchHolding', { stepName: 'Second Room' })
      )
    ).toHaveLength(1);

    vi.advanceTimersByTime(TUNING.walk.searchSayEveryMs);
    expect(
      notices.filter(
        (line) => line === t('automation.walk.searchHolding', { stepName: 'Second Room' })
      ).length
    ).toBeGreaterThan(1);
    walk.dispose();
  });

  it('ends the search message with the walk', () => {
    const held = printing(['n', null]);
    const briefs: Brief[] = [];
    const walk = new Walker(config, queue, {
      notice: (_message, _decision, brief) => {
        if (brief) briefs.push(brief);
      },
      stateNow: () => held
    });
    walk.start(hidden, held);
    vi.advanceTimersByTime(TUNING.walk.searchRetryMs);
    expect(briefs.map((brief) => brief.end(held))).toEqual(['up']);
    walk.stop('stopped');
    expect(briefs.map((brief) => brief.end(held))).toEqual(['over']);
    walk.dispose();
  });

  it('does not blame the edge while it is searching', () => {
    const refused: string[] = [];
    let pending = 0;
    setWalker(
      new Walker(config, queue, {
        refused: (from, direction) => refused.push(`${from}|${direction}`),
        pendingMoves: () => pending
      })
    );
    walker.start(hidden, at(1, 1));
    vi.advanceTimersByTime(50);
    pending = 1;
    walker.onBlock(block('direction-failed'));

    expect(refused).toEqual([]);
  });

  /*
   * And it **keeps** searching — todo 04, reported 2026-09-06.
   *
   * It used to give up after `searchTries` and strike the edge out, which is
   * the reported transcript exactly: two searches at Outer Keep 1/1368, the
   * route stopped, the corridor blacklisted, and a hand-typed `sea s` a moment
   * later answering `You found an exit to the south!`. The realm's own data
   * says a search reveals this one, so a client that stops asking has decided
   * the realm is wrong on two rolls of a skill check.
   */
  it('goes on searching rather than giving up and blaming the corridor', () => {
    const refused: string[] = [];
    let pending = 0;
    setWalker(
      new Walker(config, queue, {
        refused: (from, direction) => refused.push(`${from}|${direction}`),
        pendingMoves: () => pending
      })
    );
    walker.start(hidden, at(1, 1));
    for (let attempt = 0; attempt < 5; attempt += 1) {
      vi.advanceTimersByTime(50);
      pending = 1;
      walker.onBlock(block('direction-failed'));
      pending = 0;
      vi.advanceTimersByTime(TUNING.walk.searchRetryMs + 50);
    }

    expect(sent.filter((command) => command === 'search e').length).toBeGreaterThan(2);
    // Never written down: the refusal is the step the realm data described,
    // and a corridor struck out is one no route can use for the session.
    expect(refused).toEqual([]);
    // And the walk is still alive, which is the whole of what was asked for.
    expect(walker.progress.status).toBe('walking');
  });

  /*
   * *"Do not try the direction first unless it is available."* A found exit
   * joins the room's own `Obvious exits:` line — `secret passage south`, read
   * as `s` — so the room answers *is it open yet* and the step is not spent on
   * a wall the client already knows about.
   */
  /** Standing in 1/1 with the room's `Obvious exits:` line as given. */
  const printing = (...exits: Array<[string, string | null]>): CharacterState =>
    at(1, 1, {
      room: {
        ...structuredClone(EMPTY_CHARACTER.room),
        map: 1,
        number: 1,
        exits: exits.map(([direction, note]) => wireExit(direction, note))
      }
    });

  it('searches before the step when the room has not printed the exit', () => {
    const unfound = printing(['n', null]);
    const walk = new Walker(config, queue, { stateNow: () => unfound });
    walk.start(hidden, unfound);
    vi.advanceTimersByTime(50);

    expect(sent).toEqual(['search e']);
    expect(walk.progress.hold).toBe('searching');
    walk.dispose();
  });

  /* And once it is printed, the step goes out with no search at all — which is
     what keeps a lap from paying for the same exit every time round. */
  it('sends the step straight away once the room prints the exit', () => {
    const found = printing(['e', 'secret passage']);
    const walk = new Walker(config, queue, { stateNow: () => found });
    walk.start(hidden, found);
    vi.advanceTimersByTime(50);

    expect(sent).toEqual(['e']);
    walk.dispose();
  });

  /* A room the server would not describe prints no list, and an empty one is
     not a claim that the exit is missing. */
  it('does not read a dark room’s empty exit list as the exit being absent', () => {
    const dark = printing();
    const walk = new Walker(config, queue, { stateNow: () => dark });
    walk.start(hidden, dark);
    vi.advanceTimersByTime(50);

    expect(sent).toEqual(['e']);
    walk.dispose();
  });

  /*
   * ------------------------------------------------ the room is asked again
   *
   * todo 03, reported off the wire: eleven `search s` at `Outer Keep,
   * Intersection`, seven of them answered `You found an exit to the south!`,
   * and not one step taken. The exit was found on the **first** one — and the
   * server does not reprint the room when it finds you an exit, so the
   * `Obvious exits: north, east, west` on screen never gained a south and
   * `mustSearchFirst` went on holding against a line the server had already
   * superseded.
   */
  it('asks the server to reprint the room when the search succeeds', () => {
    const unfound = printing(['n', null]);
    const walk = new Walker(config, queue, { stateNow: () => unfound });
    walk.start(hidden, unfound);
    vi.advanceTimersByTime(50);
    expect(sent).toEqual(['search e']);

    walk.onBlock(block('user-search-succeeded', { direction: 'east' }));
    // A bare Enter, never `l`: a look announces itself to everybody in the room.
    expect(sent).toEqual(['search e', NUDGE]);
    walk.dispose();
  });

  /*
   * And the reprint gets a beat of its own rather than what is left of the
   * search's. A search is answered in about a round, so the remainder would
   * often be too short and the re-ask would send another search at a room whose
   * answer was still on the wire — which is the loop this exists to end.
   */
  it('measures the next beat from the reprint, not from the search', () => {
    const unfound = printing(['n', null]);
    const walk = new Walker(config, queue, { stateNow: () => unfound });
    walk.start(hidden, unfound);
    vi.advanceTimersByTime(TUNING.walk.searchRetryMs - 200);
    walk.onBlock(block('user-search-succeeded', { direction: 'east' }));
    // The search's own beat would have expired here, and nothing happens: the
    // reprint took the clock with it.
    vi.advanceTimersByTime(300);
    expect(sent).toEqual(['search e', NUDGE]);
    // And at the end of the reprint's own beat the **step** goes out, because
    // the server has said it found the exit. See `found`.
    vi.advanceTimersByTime(TUNING.walk.searchRetryMs);
    expect(sent).toEqual(['search e', NUDGE, 'e']);
    walk.dispose();
  });

  /*
   * **The server's own word is what ends the searching**, not the room's exit
   * list — which the client cannot always read. `You found an exit downwards!`
   * (`captures/005:187`) is the corpus's only successful search: it says
   * neither `down` nor `d`, and the exit it reveals prints as `open trap door
   * below`, a shape `parseExit` had no word for. Without this the walk searched
   * every 1.5s for ever, said so once every five minutes, and wrote nothing
   * down — the search rung has no ceiling (todo 04) and blames no edge.
   */
  it('stops searching on the server’s word, whatever the room lists', () => {
    const down: Route = {
      ...ROUTE,
      steps: [
        {
          ...ROUTE.steps[0]!,
          direction: 'd',
          command: 'd',
          requirement: { kind: 'hidden', raw: 'Hidden/Searchable', searchable: true }
        }
      ]
    };
    // The room lists the trapdoor the way the corpus shows it, which is a
    // direction the exit list alone would never match against `d`… except that
    // `parseExit` reads `below` now, so the fixture states the harder case: a
    // room that has not printed it at all.
    const unfound = printing(['n', null]);
    const walk = new Walker(config, queue, { stateNow: () => unfound });
    walk.start(down, unfound);
    vi.advanceTimersByTime(50);
    expect(sent).toEqual(['search d']);

    walk.onBlock(block('user-search-succeeded', { direction: 'downwards' }));
    vi.advanceTimersByTime(TUNING.walk.searchRetryMs + 50);
    expect(sent).toEqual(['search d', NUDGE, 'd']);
    walk.dispose();
  });

  /*
   * And once that reprint lands with the exit in it, the step goes out — which
   * is the whole of what was stuck. Belt and braces beside `found`: this is the
   * path a lap takes on its *second* time round, where nothing searched at all
   * because the room printed the exit from the start.
   */
  it('takes the step once the reprinted room carries the exit', () => {
    let room = printing(['n', null]);
    const walk = new Walker(config, queue, { stateNow: () => room });
    walk.start(hidden, room);
    vi.advanceTimersByTime(50);
    walk.onBlock(block('user-search-succeeded', { direction: 'east' }));
    room = printing(['n', null], ['e', 'secret passage']);
    vi.advanceTimersByTime(TUNING.walk.searchRetryMs + 50);

    expect(sent).toEqual(['search e', NUDGE, 'e']);
    expect(walk.progress.hold).toBe(null);
    walk.dispose();
  });

  /*
   * A failure asks too, every `searchRecheckEvery`th time — the other half of
   * what was asked for. A success can be missed two ways: the sentence arriving
   * in a burst while the walk was not holding, and somebody else opening the
   * way. The room is the only thing that settles either.
   */
  it('asks for a reprint every few failed searches, and not on the ones between', () => {
    const unfound = printing(['n', null]);
    const walk = new Walker(config, queue, { stateNow: () => unfound });
    walk.start(hidden, unfound);
    const every = TUNING.walk.searchRecheckEvery;
    // The first search goes out with the walk; the cadence is counted over the
    // *answers*, which is what the setting says.
    for (let answered = 1; answered <= every; answered += 1) {
      walk.onBlock(block('user-search-failed', { direction: 'east' }));
      expect(sent.filter((command) => command === NUDGE).length).toBe(answered === every ? 1 : 0);
      vi.advanceTimersByTime(TUNING.walk.searchRetryMs + 50);
    }
    walk.dispose();
  });

  /*
   * A search the *player* typed in some other direction is not this step's
   * news, and the server names the direction it searched.
   */
  it('ignores a search answered about another direction', () => {
    const unfound = printing(['n', null]);
    const walk = new Walker(config, queue, { stateNow: () => unfound });
    walk.start(hidden, unfound);
    vi.advanceTimersByTime(50);
    walk.onBlock(block('user-search-succeeded', { direction: 'south' }));

    expect(sent).toEqual(['search e']);
    walk.dispose();
  });

  /*
   * `Your search revealed nothing.` names no direction at all, and the walk is
   * holding on a search of its own — so it counts as this step's, which is the
   * behaviour before the direction was captured.
   */
  it('counts a directionless failure as this step’s', () => {
    const unfound = printing(['n', null]);
    const walk = new Walker(config, queue, { stateNow: () => unfound });
    walk.start(hidden, unfound);
    for (let answered = 0; answered < TUNING.walk.searchRecheckEvery; answered += 1) {
      walk.onBlock(block('user-search-failed'));
      vi.advanceTimersByTime(TUNING.walk.searchRetryMs + 50);
    }
    expect(sent.filter((command) => command === NUDGE).length).toBe(1);
    walk.dispose();
  });

  /* And a search answered while the walk is not searching is nobody's news. */
  it('does nothing with a search answer when it is not holding for one', () => {
    walker.start(ROUTE, at(1, 1));
    walker.onBlock(block('user-search-succeeded', { direction: 'east' }));
    expect(sent).toEqual(['e']);
  });

  /* A hidden exit the data says no search reveals has nothing to try. */
  it('does not search one the realm says is not searchable', () => {
    const sealed: Route = {
      ...ROUTE,
      steps: [
        {
          ...ROUTE.steps[0]!,
          requirement: { kind: 'hidden', raw: 'Hidden/Needs 2 Actions', searchable: false }
        }
      ]
    };
    walker.start(sealed, at(1, 1));
    vi.advanceTimersByTime(50);
    walker.onBlock(block('direction-failed'));

    expect(sent).toEqual(['e']);
    expect(walker.progress.status).toBe('stopped');
  });
});

/*
 * The other kind of hidden exit — todo 01, reported 2026-09-06.
 *
 * The realm said a concealed passage led south out of Small Chamber 10/4 and
 * said, in the room's own `W` column, that `pull lever` opened it. The
 * converter had dropped every one of those columns since it was written, so the
 * walk sent `s`, was told `There is no exit in that direction!` exactly as the
 * data said it would be, and struck a real corridor out of every route for the
 * session. Format 23 reads them; this is the rung that acts on them, and it is
 * `searchFor`'s in every respect that matters.
 */
describe('a hidden exit a lever opens', () => {
  const levered = (
    actions: Array<{ say: string[]; at?: { map: number; room: number } }>
  ): Route => ({
    ...ROUTE,
    steps: [
      {
        ...ROUTE.steps[0]!,
        requirement: {
          kind: 'hidden',
          raw: 'Hidden/Needs 1 Actions, any order',
          searchable: false,
          actionsNeeded: actions.length,
          actions
        }
      }
    ]
  });

  /** Standing in 1/1 with the room's `Obvious exits:` line as given. */
  const printing = (...exits: Array<[string, string | null]>): CharacterState =>
    at(1, 1, {
      room: {
        ...structuredClone(EMPTY_CHARACTER.room),
        map: 1,
        number: 1,
        exits: exits.map(([direction, note]) => wireExit(direction, note))
      }
    });

  it('pulls the lever before the step when the room has not printed the exit', () => {
    const unrevealed = printing(['n', null]);
    walker.start(levered([{ say: ['pull lever', 'move lever'] }]), unrevealed);
    vi.advanceTimersByTime(50);

    // The lever is pulled first, and the step queued behind it: no initial 'e' into the wall.
    expect(sent).toEqual(['pull lever', 'e']);
    expect(walker.progress.status).toBe('walking');
  });

  it('pulls several in order before the step when the exit is not printed', () => {
    const unrevealed = printing(['n', null]);
    walker.start(levered([{ say: ['twist knot'] }, { say: ['push knot'] }]), unrevealed);
    vi.advanceTimersByTime(50);

    expect(sent).toEqual(['twist knot', 'push knot', 'e']);
  });

  it('sends the step straight away without pulling the lever when the exit is already printed', () => {
    const revealed = printing(['n', null], ['e', 'secret passage']);
    walker.start(levered([{ say: ['pull lever'] }]), revealed);
    vi.advanceTimersByTime(50);

    expect(sent).toEqual(['e']);
  });

  it('pulls the lever reactively when the room exit list was empty', () => {
    walker.start(levered([{ say: ['pull lever', 'move lever'] }]), at(1, 1));
    vi.advanceTimersByTime(50);
    walker.onBlock(block('direction-failed'));
    vi.advanceTimersByTime(200);

    // The realm's own spelling, not a synonym: it lists its own first.
    expect(sent).toEqual(['e', 'pull lever', 'e']);
    expect(walker.progress.status).toBe('walking');
  });

  /* `specific order` wants them in the realm's `Action#n` order, which is what
     `Requirement.actions` is sorted in; `any order` does not care, so one
     order serves both. */
  it('pulls several in the realm’s own order', () => {
    walker.start(levered([{ say: ['twist knot'] }, { say: ['push knot'] }]), at(1, 1));
    vi.advanceTimersByTime(50);
    walker.onBlock(block('direction-failed'));
    vi.advanceTimersByTime(200);

    expect(sent).toEqual(['e', 'twist knot', 'push knot', 'e']);
  });

  it('does not blame the edge while the levers are unspent', () => {
    const refused: string[] = [];
    let pending = 0;
    setWalker(
      new Walker(config, queue, {
        refused: (from, direction) => refused.push(`${from}|${direction}`),
        pendingMoves: () => pending
      })
    );
    walker.start(levered([{ say: ['pull lever'] }]), at(1, 1));
    vi.advanceTimersByTime(50);
    pending = 1;
    walker.onBlock(block('direction-failed'));

    expect(refused).toEqual([]);
  });

  /*
   * A lever two rooms away is a detour this planner does not plan — so nothing
   * is sent, and the edge is **never** blamed: the client has not done its part
   * and has no way to, so the refusal says nothing about the corridor. Writing
   * it down is what took a real way out of every route for the session.
   */
  it('sends nothing for a lever in another room, and blames the edge', () => {
    const refused: string[] = [];
    let pending = 0;
    setWalker(
      new Walker(config, queue, {
        refused: (from, direction) => refused.push(`${from}|${direction}`),
        pendingMoves: () => pending
      })
    );
    walker.start(levered([{ say: ['pull lever'], at: { map: 1, room: 1339 } }]), at(1, 1));
    for (let attempt = 0; attempt < 3; attempt += 1) {
      vi.advanceTimersByTime(50);
      pending = 1;
      walker.onBlock(block('direction-failed'));
    }

    expect(sent).toEqual(['e']);
    // Blamed: the levers are two rooms away and this planner does not detour,
    // so the leg would be replanned into the same refusal for ever.
    expect(refused).toEqual(['1/1|e']);
    expect(walker.progress.status).toBe('stopped');
  });

  /*
   * But `Hidden/Passable` — 1,000 of the shipped realm's 1,469 hidden exits —
   * **is** blamed, as it always was. That is the realm saying the exit works,
   * so a refusal there is precisely the realm-file-versus-live-server
   * disagreement `refusedEdges` records. An earlier cut of this exempted every
   * hidden exit and would have left a lap replanning the identical refused leg
   * until the loop gave up.
   */
  it('still blames a hidden exit the realm says simply works', () => {
    const refused: string[] = [];
    let pending = 0;
    setWalker(
      new Walker(config, queue, {
        refused: (from, direction) => refused.push(`${from}|${direction}`),
        pendingMoves: () => pending
      })
    );
    const passable: Route = {
      ...ROUTE,
      steps: [
        {
          ...ROUTE.steps[0]!,
          requirement: { kind: 'hidden', raw: 'Hidden/Passable', searchable: false }
        }
      ]
    };
    walker.start(passable, at(1, 1));
    vi.advanceTimersByTime(50);
    pending = 1;
    walker.onBlock(block('direction-failed'));

    expect(sent).toEqual(['e']);
    expect(refused).toEqual(['1/1|e']);
  });

  /*
   * And one the realm names no reachable lever for **is** blamed, on the same
   * rule: a refusal is not news only while the client still has something to
   * try, and here it has nothing. A route through it is a leg that fails
   * again, which is what `refusedEdges` exists to stop being replanned.
   */
  it('blames an exit whose levers it cannot reach', () => {
    const refused: string[] = [];
    let pending = 0;
    setWalker(
      new Walker(config, queue, {
        refused: (from, direction) => refused.push(`${from}|${direction}`),
        pendingMoves: () => pending
      })
    );
    const sealed: Route = {
      ...ROUTE,
      steps: [
        {
          ...ROUTE.steps[0]!,
          requirement: { kind: 'hidden', raw: 'Hidden/Needs 2 Actions', searchable: false }
        }
      ]
    };
    walker.start(sealed, at(1, 1));
    vi.advanceTimersByTime(50);
    pending = 1;
    walker.onBlock(block('direction-failed'));

    expect(refused).toEqual(['1/1|e']);
  });

  /* Bounded, exactly as the searches are: one exit is worth so many rounds. */
  it('stops pulling once the budget is spent', () => {
    let pending = 0;
    setWalker(new Walker(config, queue, { pendingMoves: () => pending }));
    walker.start(levered([{ say: ['pull lever'] }]), at(1, 1));
    for (let attempt = 0; attempt < 3; attempt += 1) {
      // Each refusal answers an `e` on the wire: the prompts free the window for it.
      queue.notePrompt();
      queue.notePrompt();
      vi.advanceTimersByTime(50);
      pending = 1;
      walker.onBlock(block('direction-failed'));
    }

    expect(sent).toEqual(['e', 'pull lever', 'e', 'pull lever', 'e']);
    expect(walker.progress.status).toBe('stopped');
  });
});

/*
 * A dark room is not silence. `Walker` used to sit out the step deadline and
 * report `nothing came back after d`, which blames the server for something
 * that never happened — plenty came back, and it said the room was dark.
 */
describe('a room the server would not describe', () => {
  it('stops with the darkness rather than waiting out the deadline', () => {
    walker.start(ROUTE, at(1, 1));
    vi.advanceTimersByTime(50);
    walker.onCharacter(
      at(null, null, { room: { ...structuredClone(EMPTY_CHARACTER.room), light: 'pitch black' } })
    );
    expect(walker.progress.status).toBe('stopped');
    expect(walker.progress.reason).toBe(
      t('automation.walk.reasonDarkUnresolved', { lightLevel: 'pitch black' })
    );
    expect(notices).not.toContain(
      t('automation.walk.stopped', { reason: t('automation.walk.reasonTimeout', { command: 'e' }) })
    );
  });

  /*
   * And it waits where a light is coming, which is the ordinary case: a
   * blinding room prints no block at all, `AutoLight` lights a torch and looks
   * again, and the walker is asked one statement *before* it on the same state
   * (`SessionManager.onCharacter`). Live 2026-09-15, the walk ended 1ms before
   * `light torch` went out and 145ms before the room came back readable.
   */
  it('waits for a light that is coming, and walks on once the room can be read', () => {
    const walk = new Walker(config, queue, {
      notice: (m) => notices.push(m),
      lightComing: () => true
    });
    walk.start(ROUTE, at(1, 1));
    vi.advanceTimersByTime(50);
    walk.onCharacter(
      at(null, null, { room: { ...structuredClone(EMPTY_CHARACTER.room), light: 'very dark' } })
    );

    expect(walk.progress.status).toBe('walking');
    expect(walk.progress.hold).toBe('dark');
    expect(notices).toContain(t('automation.walk.holdingDark'));

    // The torch is lit, the look comes back, and the room is the step's answer.
    walk.onCharacter(at(1, 2));
    vi.advanceTimersByTime(50);
    expect(moves(sent)).toEqual(['e', 'e']);
    expect(walk.progress.hold).toBeNull();
    walk.dispose();
  });

  /* Bounded: past the window the room is dark for a reason no light fixes. */
  it('gives up with the darkness once the window is spent', () => {
    const walk = new Walker(config, queue, {
      notice: (m) => notices.push(m),
      lightComing: () => true
    });
    walk.start(ROUTE, at(1, 1));
    vi.advanceTimersByTime(50);
    walk.onCharacter(
      at(null, null, { room: { ...structuredClone(EMPTY_CHARACTER.room), light: 'very dark' } })
    );
    vi.advanceTimersByTime(TUNING.walk.lightWaitMs + 50);

    expect(walk.progress.status).toBe('stopped');
    expect(walk.progress.reason).toBe(
      t('automation.walk.reasonDarkUnresolved', { lightLevel: 'very dark' })
    );
    walk.dispose();
  });

  it('keeps walking when dead reckoning did place the character', () => {
    walker.start(ROUTE, at(1, 1));
    vi.advanceTimersByTime(50);
    walker.onCharacter(
      at(1, 2, {
        room: {
          ...structuredClone(EMPTY_CHARACTER.room),
          map: 1,
          number: 2,
          light: 'pitch black',
          resolvedBy: 'dead-reckoning',
          confidence: 0.75
        }
      })
    );
    vi.advanceTimersByTime(50);
    expect(sent).toEqual(['e', 'e']);
  });
});

/*
 * A room script names its landing per branch — `9/1291`'s `go portal` goes to
 * `9/1424` on `checkability 133 5` and names no room at all on the two
 * branches below it — and the router takes the landing it has with the guard
 * it cannot evaluate on `Requirement.unread`. So a step whose condition failed
 * puts the character somewhere the plan never named, which is the one outcome
 * the plan already admitted it could not predict.
 *
 * Live 2026-09-15: a character at rank 4 stepped into the portal, landed in
 * the Caves of Chaos two maps away, and the journey ended *That is not where
 * the route says you should be*.
 */
describe('a gate the router could not read', () => {
  const GATED: Route = {
    ...ROUTE,
    steps: [
      {
        ...ROUTE.steps[0]!,
        direction: 'portal',
        command: 'go portal',
        requirement: {
          kind: 'text',
          raw: 'go portal',
          commands: ['go portal'],
          gates: [{ kind: 'ability', id: 133, atLeast: 5 }]
        }
      },
      ROUTE.steps[1]!
    ]
  };

  /*
   * And the count is the *journey's*, across the redraw (todo 03). Reported
   * as: a ninety-five step walk to the Bank of Khazard said `2/15` after the
   * first monster, because a redrawn plan starts its own index at zero.
   */
  it('keeps counting the journey when the plan is drawn again', () => {
    const walk = new Walker(config, queue, {
      notice: (m) => notices.push(m),
      replan: () => ({
        cost: 1,
        blocked: false,
        steps: [{ ...ROUTE.steps[1]!, from: '9/1322', to: '1/3' }]
      })
    });
    walk.start(GATED, at(1, 1));
    vi.advanceTimersByTime(50);
    expect(walk.progress).toMatchObject({ done: 0, total: 2 });
    /*
     * The draw puts the character somewhere the plan never named, so the way
     * on is redrawn as one step. Nothing was *confirmed* — the landing is not
     * a room the plan holds — so the journey is still `0` walked, and the
     * total is what is left rather than having shrunk to a plan of its own.
     */
    walk.onCharacter(at(9, 1322));
    vi.advanceTimersByTime(50);
    expect(walk.progress).toMatchObject({ done: 0, total: 1 });
    walk.dispose();
  });

  /*
   * And the case it was reported from: steps walked *before* the redraw.
   *
   * The gate is the third step here, so two ordinary ones land first. Before
   * todo 03 the redraw published `0 of 1` about a journey three steps long
   * with two of them behind it — the leg's arithmetic, not the journey's.
   */
  it('counts the steps walked before the plan was drawn again', () => {
    const LATER: Route = {
      ...ROUTE,
      steps: [
        ROUTE.steps[0]!,
        { ...ROUTE.steps[1]!, to: '1/3' },
        {
          ...GATED.steps[0]!,
          from: '1/3',
          to: '1/4'
        }
      ]
    };
    const walk = new Walker(config, queue, {
      notice: (m) => notices.push(m),
      replan: () => ({
        cost: 1,
        blocked: false,
        steps: [{ ...ROUTE.steps[1]!, from: '9/1322', to: '1/4' }]
      })
    });
    walk.start(LATER, at(1, 1));
    walk.onCharacter(at(1, 2));
    walk.onCharacter(at(1, 3));
    expect(walk.progress).toMatchObject({ done: 2, total: 3 });
    vi.advanceTimersByTime(50);
    // The draw lands off the plan; the way on is one step, and the two
    // already walked are still part of this journey.
    walk.onCharacter(at(9, 1322));
    vi.advanceTimersByTime(50);
    expect(walk.progress).toMatchObject({ done: 2, total: 3 });
    walk.dispose();
  });

  it('plans again from where the gate actually put the character', () => {
    const asked: string[] = [];
    const walk = new Walker(config, queue, {
      notice: (m) => notices.push(m),
      replan: (to) => {
        asked.push(to);
        return {
          cost: 1,
          blocked: false,
          steps: [{ ...ROUTE.steps[1]!, from: '9/1322', to: '1/3' }]
        };
      }
    });
    walk.start(GATED, at(1, 1));
    vi.advanceTimersByTime(50);
    // Not `1/2`, which is where the branch the plan read would have landed.
    walk.onCharacter(at(9, 1322));
    vi.advanceTimersByTime(50);

    expect(asked).toEqual(['1/3']);
    expect(walk.progress.status).toBe('walking');
    expect(moves(sent)).toEqual(['go portal', 'e']);
    expect(notices.join(' ')).toContain(gateWords({ kind: 'ability', id: 133, atLeast: 5 }, t));
    walk.dispose();
  });

  /* A step with every condition read is still the plan going wrong. */
  it('stops on the wrong room where nothing on the step was unreadable', () => {
    const asked: string[] = [];
    const walk = new Walker(config, queue, {
      notice: (m) => notices.push(m),
      replan: (to) => {
        asked.push(to);
        return ROUTE;
      }
    });
    walk.start(ROUTE, at(1, 1));
    vi.advanceTimersByTime(50);
    walk.onCharacter(at(9, 1322));

    expect(asked).toEqual([]);
    expect(walk.progress.status).toBe('stopped');
    walk.dispose();
  });
});

/*
 * The warning is only worth anything *before* the step: afterwards it is an
 * explanation for why nothing can be seen. Both halves are already known — the
 * realm names the room being walked into, and the listing counts the charges.
 *
 * And only the half the realm does not state itself. `The room is pitch black -
 * you can't see anything` arrives with every dark room, so a client line saying
 * the same thing per step was six duplicates down a six-room corridor.
 */
describe('one step from a dark room', () => {
  const DARK_AHEAD: Route = {
    ...ROUTE,
    steps: [ROUTE.steps[0]!, { ...ROUTE.steps[1]!, dark: true }]
  };

  /** Two dark steps in a row, which is what a dark corridor actually is. */
  const DARK_TWICE: Route = {
    ...ROUTE,
    steps: [
      { ...ROUTE.steps[0]!, dark: true },
      { ...ROUTE.steps[1]!, dark: true }
    ]
  };

  it('says so when the light is spent', () => {
    setWalker(
      new Walker(config, queue, {
        notice: (m) => notices.push(m),
        lightSource: () => ({ state: 'spent', name: 'glowing pearl' })
      })
    );
    walker.start(DARK_AHEAD, at(1, 1));
    vi.advanceTimersByTime(50);
    walker.onCharacter(at(1, 2));
    expect(notices).toContain(
      t('automation.walk.darkLightSpent', { stepName: 'Third Room', lightName: 'glowing pearl' })
    );
  });

  /* A fact about the pack, not about the step — so it is said once, however
     many dark rooms the route runs through. */
  it('says it once for one light, not once per dark step', () => {
    setWalker(
      new Walker(config, queue, {
        notice: (m) => notices.push(m),
        lightSource: () => ({ state: 'spent', name: 'glowing pearl' })
      })
    );
    walker.start(DARK_TWICE, at(1, 1));
    vi.advanceTimersByTime(50);
    walker.onCharacter(at(1, 2));
    vi.advanceTimersByTime(50);
    walker.onCharacter(at(1, 3));
    expect(
      notices.filter(
        (m) =>
          m ===
          t('automation.walk.darkLightSpent', {
            stepName: 'Third Room',
            lightName: 'glowing pearl'
          })
      )
    ).toHaveLength(1);
  });

  /* The realm says this one itself, on arrival, in every capture that walks
     into a dark room. A second copy in the client's own words is spam. */
  it('says nothing when there is no light at all', () => {
    setWalker(
      new Walker(config, queue, {
        notice: (m) => notices.push(m),
        lightSource: () => ({ state: 'none', name: null })
      })
    );
    walker.start(DARK_AHEAD, at(1, 1));
    vi.advanceTimersByTime(50);
    walker.onCharacter(at(1, 2));
    expect(notices).toEqual([
      t('automation.walk.startedRunning.many', { stepCount: 2, destination: 'Third Room' })
    ]);
  });

  /* And says nothing when there is one, or when nobody can answer. */
  it('is quiet when something usable is carried', () => {
    setWalker(
      new Walker(config, queue, {
        notice: (m) => notices.push(m),
        lightSource: () => ({ state: 'carried', name: 'torch' })
      })
    );
    walker.start(DARK_AHEAD, at(1, 1));
    vi.advanceTimersByTime(50);
    walker.onCharacter(at(1, 2));
    expect(notices).toEqual([
      t('automation.walk.startedRunning.many', { stepCount: 2, destination: 'Third Room' })
    ]);
  });

  it('is quiet when the next step is not into the dark', () => {
    setWalker(
      new Walker(config, queue, {
        notice: (m) => notices.push(m),
        lightSource: () => ({ state: 'spent', name: 'glowing pearl' })
      })
    );
    walker.start(ROUTE, at(1, 1));
    vi.advanceTimersByTime(50);
    walker.onCharacter(at(1, 2));
    expect(notices).toEqual([
      t('automation.walk.startedRunning.many', { stepCount: 2, destination: 'Third Room' })
    ]);
  });
});

/*
 * The way back moved out of here entirely.
 *
 * `Walker.retreatFrom` used to answer it off `recent`, and could not: the step
 * that matters is the one taken as a fight begins, and a fight beginning is
 * what calls `stop()` before the room arrives, so the newest entry pointed at
 * the room the character had left. It is `CharacterTracker.wayBackFrom` now,
 * fed by every confirmed move whoever caused it — see `CharacterTracker.*.test.ts`.
 */

/*
 * A portal step — a room-script teleport on a route. The command is the
 * script's phrase, and the `stepping` hint carries `'portal'` and the
 * destination so the tracker resolves the arrival by coordinates rather than
 * by an exit that does not exist.
 */
describe('a portal step', () => {
  const PORTAL: Route = {
    cost: 4,
    blocked: false,
    steps: [
      {
        from: '1/1',
        to: '2/1',
        direction: 'portal',
        command: 'dive pool',
        name: 'Far Cavern',
        requirement: { kind: 'text', raw: 'dive pool', commands: ['dive pool'] },
        dark: false
      }
    ]
  };

  it('sends the phrase and hints the teleport, then confirms the arrival', () => {
    const hinted: Array<{ command: string; direction: string; to: string }> = [];
    setWalker(
      new Walker(config, queue, {
        notice: (m) => notices.push(m),
        stepping: (command, direction, to) => hinted.push({ command, direction, to })
      })
    );
    expect(walker.start(PORTAL, at(1, 1))).toBeNull();
    expect(sent).toEqual(['dive pool']);
    expect(hinted).toEqual([{ command: 'dive pool', direction: 'portal', to: '2/1' }]);
    walker.onCharacter(at(2, 1));
    expect(walker.progress.status).toBe('arrived');
  });
});

/*
 * ------------------------------------------------------------------ levers
 *
 * todo 01, reported off the wire: `Inner Gate`, `Obvious exits: closed gate
 * north`, a gate the realm records as `Door [301 picklocks/strength]` and a
 * character with 0 picklocks and 86 strength — and the Guardroom one room west
 * holding the lever that raises it. The client alternated `n` and `open n`
 * until its budget ran out and never mentioned the lever; the player walked
 * west and typed `pull lever` themselves.
 *
 * The route here is the reported one, shortened: 1/1 -e-> 1/2 through a gate,
 * with the lever in 1/9.
 */
describe('a way something else opens', () => {
  const GATED: Route = {
    cost: 1,
    blocked: false,
    steps: [
      {
        from: '1/1',
        to: '1/2',
        direction: 'e',
        command: 'e',
        name: 'Courtyard',
        requirement: { kind: 'door', raw: 'Door [301 picklocks/strength]', pickDifficulty: 301 },
        dark: false
      }
    ]
  };

  /** 1/1 -w-> 1/9, the one step to the room the lever is pulled in. */
  const TO_LEVER: Route = {
    cost: 1,
    blocked: false,
    steps: [
      {
        from: '1/1',
        to: '1/9',
        direction: 'w',
        command: 'w',
        name: 'Guardroom',
        requirement: null,
        dark: false
      }
    ]
  };

  /** 1/9 -e-> 1/1 -e-> 1/2, the way back and on through the gate. */
  const BACK: Route = {
    cost: 2,
    blocked: false,
    steps: [
      {
        from: '1/9',
        to: '1/1',
        direction: 'e',
        command: 'e',
        name: 'Inner Gate',
        requirement: null,
        dark: false
      },
      { ...GATED.steps[0]! }
    ]
  };

  const LEVER: RemoteLever = { at: '1/9', roomName: 'Guardroom', say: 'pull lever' };

  /**
   * A walker wired the way `SessionManager` wires one, with the two answers
   * only the world can give: what opens this exit, and a route to it.
   */
  const withLevers = (
    levers: readonly RemoteLever[],
    plans: Record<string, Route | string> = {},
    willFight?: () => boolean
  ): {
    walk: Walker;
    /** Every room a route was asked for, and every edge written off. */
    asked: string[];
    /** How the walk ended, if it did — the fact a loop books a leg on. */
    ends: Array<[boolean, string | null]>;
    /** Puts the character in a room, as a confirmed step would. */
    arrive(room: number): void;
  } => {
    const asked: string[] = [];
    const ends: Array<[boolean, string | null]> = [];
    let here = 1;
    const walk = new Walker(
      { ...config, movement: { ...config.movement, openDoors: true, openTries: 1 } },
      queue,
      {
        notice: (m) => notices.push(m),
        leversFor: () => levers,
        stateNow: () => at(1, here),
        replan: (to) => {
          asked.push(to);
          return plans[to] ?? 'no route';
        },
        // A leg between two rooms the character is in neither of, for checking
        // an all-or-nothing run before any of it is walked.
        routeBetween: (from, to) => {
          asked.push(`${from}->${to}`);
          return plans[`${from}->${to}`] ?? 'no route';
        },
        refused: (from, direction, why) => asked.push(`refused:${from}|${direction}:${why}`),
        ended: (arrived, reason) => ends.push([arrived, reason]),
        ...(willFight === undefined ? {} : { willFight })
      }
    );
    return {
      walk,
      asked,
      ends,
      arrive: (room) => {
        here = room;
        walk.onCharacter(at(1, room));
      }
    };
  };

  /*
   * The whole errand, end to end. The gate refuses, `open` says it is locked,
   * the character cannot force it — and instead of standing there running the
   * ladder for a minute, the walk goes west, pulls the lever and comes back
   * through the gate.
   */
  it('goes and pulls the lever, then plans on to where it was going', () => {
    const { walk, asked, arrive } = withLevers([LEVER], { '1/9': TO_LEVER, '1/2': BACK });
    walk.start(GATED, at(1, 1));
    walk.onBlock(block('direction-failed', { barrier: 'gate' }));
    vi.advanceTimersByTime(200);
    walk.onBlock(block('open-failed', { barrier: 'gate', reason: 'locked' }));
    vi.advanceTimersByTime(200);

    // The ladder, then the detour — and no barrier hold, because the walk is
    // no longer standing at the gate.
    expect(moves(sent)).toEqual(['e', 'open e', 'w']);
    expect(asked).toEqual(['1/9']);
    expect(walk.progress).toMatchObject({ status: 'walking', hold: null });
    expect(notices).toContain(
      t('automation.walk.leverFetching', {
        phrase: LEVER.say,
        roomName: LEVER.roomName,
        stepName: 'Courtyard'
      })
    );

    // Arriving at the Guardroom is the middle of the journey: the lever goes
    // out, the way back is planned, and the walk carries on.
    arrive(9);
    // Past the queue's own acknowledgement window: four commands are already
    // out and unanswered, and this fixture feeds the queue no status lines.
    vi.advanceTimersByTime(config.pacing.ackTimeoutMs + 200);
    expect(moves(sent)).toEqual(['e', 'open e', 'w', 'pull lever', 'e']);
    expect(asked).toEqual(['1/9', '1/2']);
    expect(walk.progress.status).toBe('walking');
    walk.dispose();
  });

  /*
   * 2026-10-07, Soul in the labyrinth: three levers in the Dead End, queued
   * before the way back was drawn, and the redraw dropped the two not yet
   * sent. Only `turn sun right` went, and the passage stayed shut.
   */
  it('pulls every lever in the room before the way back, not only the one already sent', () => {
    const three = ['turn sun right', 'push moon', 'push star'].map((say) => ({ ...LEVER, say }));
    const { walk, arrive } = withLevers(three, { '1/9': TO_LEVER, '1/2': BACK });
    walk.start(GATED, at(1, 1));
    walk.onBlock(block('direction-failed', { barrier: 'gate' }));
    vi.advanceTimersByTime(200);
    walk.onBlock(block('open-failed', { barrier: 'gate', reason: 'locked' }));
    vi.advanceTimersByTime(200);
    arrive(9);
    vi.advanceTimersByTime(config.pacing.ackTimeoutMs * 3 + 200);
    expect(moves(sent)).toEqual([
      'e',
      'open e',
      'w',
      'turn sun right',
      'push moon',
      'push star',
      'e'
    ]);
    walk.dispose();
  });

  /* And a fight in the lever room holds the step out, never the levers: a lever moves nobody. */
  it('pulls every lever in the room when a fight holds the step back', () => {
    const three = ['turn sun right', 'push moon', 'push star'].map((say) => ({ ...LEVER, say }));
    const { walk, arrive } = withLevers(three, { '1/9': TO_LEVER, '1/2': BACK }, () => true);
    walk.start(GATED, at(1, 1));
    walk.onBlock(block('direction-failed', { barrier: 'gate' }));
    vi.advanceTimersByTime(200);
    walk.onBlock(block('open-failed', { barrier: 'gate', reason: 'locked' }));
    vi.advanceTimersByTime(200);
    // The levers are queued on arriving, and the queue's window is shut; then something attacks.
    arrive(9);
    walk.onCharacter(at(1, 9, { inCombat: true }));
    expect(walk.progress.hold).toBe('fight');
    vi.advanceTimersByTime(config.pacing.ackTimeoutMs * 3 + 200);
    // What the hold's own re-ask sends later is its business; the levers all go first.
    expect(moves(sent).slice(0, 6)).toEqual([
      'e',
      'open e',
      'w',
      'turn sun right',
      'push moon',
      'push star'
    ]);
    walk.dispose();
  });

  /*
   * And the arrival at the lever is **not** an arrival: `ended` is what a loop
   * books a leg on, and a lap that advanced to its next stop here would leave
   * the gate shut and the stop behind it never reached.
   */
  it('does not report the lever room as the journey ending', () => {
    const { walk, ends, arrive } = withLevers([LEVER], { '1/9': TO_LEVER, '1/2': BACK });
    walk.start(GATED, at(1, 1));
    walk.onBlock(block('direction-failed', { barrier: 'gate' }));
    vi.advanceTimersByTime(200);
    walk.onBlock(block('open-failed', { barrier: 'gate', reason: 'locked' }));
    vi.advanceTimersByTime(200);
    arrive(9);
    vi.advanceTimersByTime(config.pacing.ackTimeoutMs + 200);

    expect(ends).toEqual([]);
    walk.dispose();
  });

  /*
   * A gate shuts again on its own clock, so one still shut after its lever is
   * sent for again (Ray, 2026-12-27), and `leverTries` is the bound: a lever
   * that does not open the gate would otherwise be walked to for ever.
   */
  it('goes back for the lever while the gate refuses, up to the lever tries', () => {
    const { walk, asked, arrive } = withLevers([LEVER], { '1/9': TO_LEVER, '1/2': BACK });
    const refused = (): void => {
      walk.onBlock(block('direction-failed', { barrier: 'gate' }));
      vi.advanceTimersByTime(200);
      walk.onBlock(block('open-failed', { barrier: 'gate', reason: 'locked' }));
      vi.advanceTimersByTime(200);
    };
    walk.start(GATED, at(1, 1));
    // One refusal more than the tries: the last sends for nothing.
    for (let tries = 0; tries < config.movement.leverTries; tries += 1) {
      refused();
      expect(asked.filter((entry) => entry === '1/9')).toHaveLength(tries + 1);
      arrive(9);
      vi.advanceTimersByTime(config.pacing.ackTimeoutMs + 200);
      arrive(1);
      vi.advanceTimersByTime(config.pacing.ackTimeoutMs + 200);
    }
    refused();
    expect(sent.filter((command) => command === 'pull lever')).toHaveLength(
      config.movement.leverTries
    );
    expect(asked.filter((entry) => entry === '1/9')).toHaveLength(config.movement.leverTries);
    walk.dispose();
  });

  /*
   * The levers are in the room the character is already standing in — 21 of
   * the shipped realm's exits, whose own instruction says `Door` and never
   * mentions an action, so nothing reading the requirement could find them.
   * Pulled where they stand, and the step again behind them.
   */
  it('pulls a lever that is in this very room without walking anywhere', () => {
    const here: RemoteLever = { at: '1/1', roomName: 'Inner Gate', say: 'pull lever' };
    const { walk, asked } = withLevers([here]);
    walk.start(GATED, at(1, 1));
    walk.onBlock(block('direction-failed', { barrier: 'gate' }));
    vi.advanceTimersByTime(200);
    walk.onBlock(block('open-failed', { barrier: 'gate', reason: 'locked' }));
    vi.advanceTimersByTime(200);

    expect(moves(sent)).toEqual(['e', 'open e', 'pull lever', 'e']);
    expect(asked).toEqual([]);
    walk.dispose();
  });

  /*
   * A set the realm states a count for but names no ordered levers on: with no
   * `Requirement.actions` there is nothing to walk in the realm's own order,
   * and `specific order` is six of the eleven such exits. Refused, said once,
   * and the walk holds at the gate as it always did. (In the shipped realm this
   * cannot happen — `actions` is written by the same test that makes a set a
   * set — which is what makes it worth a case here rather than in the data.)
   */
  it('refuses a set of levers the realm states no order for, out loud and once', () => {
    const both: Route = {
      ...GATED,
      steps: [
        {
          ...GATED.steps[0]!,
          requirement: {
            kind: 'hidden',
            raw: 'Hidden/Needs 2 Actions, specific order',
            actionsNeeded: 2
          }
        }
      ]
    };
    const { walk, asked } = withLevers([LEVER, { ...LEVER, at: '1/8', roomName: 'Cellar' }]);
    walk.start(both, at(1, 1));
    walk.onBlock(block('direction-failed', { barrier: 'gate' }));
    vi.advanceTimersByTime(200);
    walk.onBlock(block('open-failed', { barrier: 'gate', reason: 'locked' }));
    vi.advanceTimersByTime(200);

    expect(asked).toEqual([]);
    expect(walk.progress).toMatchObject({ status: 'walking', hold: 'barrier' });
    expect(
      notices.filter(
        (line) =>
          line === t('automation.walk.leversScattered', { stepName: 'Courtyard', roomCount: 2 })
      ).length
    ).toBe(1);
    vi.advanceTimersByTime(TUNING.walk.barrierRetryMs + 50);
    walk.onBlock(block('direction-failed', { barrier: 'gate' }));
    vi.advanceTimersByTime(200);
    expect(
      notices.filter(
        (line) =>
          line === t('automation.walk.leversScattered', { stepName: 'Courtyard', roomCount: 2 })
      ).length
    ).toBe(1);
    walk.dispose();
  });

  /*
   * The reported gate itself: `1/1331` north out of Inner Gate states **no**
   * action count, and a Guardroom on each side holds a lever. The realm not
   * having said *how many* is what makes them alternatives rather than a set,
   * and the wire settled it — the player walked into one of them, typed
   * `pull lever`, and the gate came up.
   *
   * The cheaper room wins. Both are one step here, and the router's own cost is
   * what decides, so a gatehouse whose other lever is across the map is not
   * where the walk goes.
   */
  it('takes the nearer of two levers when the realm names no count', () => {
    const far: Route = {
      cost: 9,
      blocked: false,
      steps: [
        {
          from: '1/1',
          to: '1/8',
          direction: 'n',
          command: 'n',
          name: 'Far Guardroom',
          requirement: null,
          dark: false
        }
      ]
    };
    const { walk, asked } = withLevers(
      [{ ...LEVER, at: '1/8', roomName: 'Far Guardroom' }, LEVER],
      { '1/8': far, '1/9': TO_LEVER, '1/2': BACK }
    );
    walk.start(GATED, at(1, 1));
    walk.onBlock(block('direction-failed', { barrier: 'gate' }));
    vi.advanceTimersByTime(200);
    walk.onBlock(block('open-failed', { barrier: 'gate', reason: 'locked' }));
    vi.advanceTimersByTime(200);

    // Both asked about, the cheaper walked.
    expect(asked).toEqual(['1/8', '1/9']);
    expect(moves(sent)).toEqual(['e', 'open e', 'w']);
    walk.dispose();
  });

  /*
   * And an alternative in the room the character is already standing in beats
   * walking anywhere at all — 2 of the shipped realm's exits put one lever on
   * each side of the door and say `Needs 1 Actions`.
   */
  it('pulls the alternative that is here rather than walking to the other', () => {
    const { walk, asked } = withLevers([
      { ...LEVER, at: '1/8', roomName: 'Far Guardroom' },
      { at: '1/1', roomName: 'Inner Gate', say: 'pull lever' }
    ]);
    walk.start(GATED, at(1, 1));
    walk.onBlock(block('direction-failed', { barrier: 'gate' }));
    vi.advanceTimersByTime(200);
    walk.onBlock(block('open-failed', { barrier: 'gate', reason: 'locked' }));
    vi.advanceTimersByTime(200);

    expect(asked).toEqual([]);
    expect(moves(sent)).toEqual(['e', 'open e', 'pull lever', 'e']);
    walk.dispose();
  });

  /*
   * The realm names the lever and there is no way to it. Said out loud, because
   * a walk that then stands at the gate until its rounds run out is otherwise
   * indistinguishable from one that never knew.
   */
  it('says so when the lever is named and cannot be reached', () => {
    const { walk } = withLevers([LEVER]);
    walk.start(GATED, at(1, 1));
    walk.onBlock(block('direction-failed', { barrier: 'gate' }));
    vi.advanceTimersByTime(200);
    walk.onBlock(block('open-failed', { barrier: 'gate', reason: 'locked' }));
    vi.advanceTimersByTime(200);

    expect(notices).toContain(
      t('automation.walk.leverUnreachable', {
        phrase: LEVER.say,
        roomName: LEVER.roomName,
        reason: 'no route'
      })
    );
    expect(walk.progress).toMatchObject({ status: 'walking', hold: 'barrier' });
    walk.dispose();
  });

  /*
   * **A lever behind a lever** (todo 807). The Treetops chain five of them: the
   * walk met a second gate on its way to the first lever, could not start
   * another errand, and lapped the same rooms until its rounds ran out. A gate
   * met on an errand's way is pushed onto it, and the invariant the old single
   * slot protected holds: no lever room's arrival is the journey's, and the
   * inner errand's arrival is never read as the outer one's.
   */
  it('fetches a lever that is itself behind a lever, and arrives only at the end', () => {
    const step = (from: string, to: string, direction: Direction, name: string): RouteStep => ({
      from,
      to,
      direction,
      command: direction,
      name,
      requirement: null,
      dark: false
    });
    const route = (...steps: RouteStep[]): Route => ({ cost: steps.length, blocked: false, steps });
    // 1/1 -e-> 1/2 is the gate; its lever is in the Guardroom, 1/1 -w-> 1/9 —
    // and that way is shut too, by a chain in the Cellar, 1/1 -s-> 1/7.
    const plans: Record<string, Route> = {
      '1/1>1/9': route(step('1/1', '1/9', 'w', 'Guardroom')),
      '1/1>1/7': route(step('1/1', '1/7', 's', 'Cellar')),
      '1/7>1/9': route(step('1/7', '1/1', 'n', 'Inner Gate'), step('1/1', '1/9', 'w', 'Guardroom')),
      '1/9>1/2': BACK
    };
    const levers: Record<string, RemoteLever[]> = {
      e: [LEVER],
      w: [{ at: '1/7', roomName: 'Cellar', say: 'pull chain' }]
    };
    const ends: Array<[boolean, string | null]> = [];
    let here = 1;
    const walk = new Walker(
      { ...config, movement: { ...config.movement, openDoors: true, openTries: 1 } },
      queue,
      {
        notice: (m) => notices.push(m),
        leversFor: (_from, direction) => levers[direction] ?? [],
        stateNow: () => at(1, here),
        replan: (to) => plans[`1/${here}>${to}`] ?? 'no route',
        ended: (arrived, reason) => ends.push([arrived, reason])
      }
    );
    const arrive = (room: number): void => {
      here = room;
      walk.onCharacter(at(1, room));
      vi.advanceTimersByTime(config.pacing.ackTimeoutMs + 200);
    };
    const locked = (): void => {
      walk.onBlock(block('direction-failed', { barrier: 'gate' }));
      vi.advanceTimersByTime(200);
      walk.onBlock(block('open-failed', { barrier: 'gate', reason: 'locked' }));
      vi.advanceTimersByTime(config.pacing.ackTimeoutMs + 200);
    };

    walk.start(GATED, at(1, 1));
    locked();
    expect(moves(sent)).toEqual(['e', 'open e', 'w']);
    // The way to the Guardroom is shut as well: fetch the chain first.
    locked();
    expect(moves(sent).slice(-2)).toEqual(['open w', 's']);

    // The Cellar is the inner errand's room: its chain, and back towards the
    // Guardroom — not the outer lever, and not an arrival.
    arrive(7);
    expect(moves(sent).slice(-2)).toEqual(['pull chain', 'n']);
    expect(moves(sent)).not.toContain('pull lever');
    arrive(1);
    arrive(9);
    // The Guardroom is the outer errand's: its lever, then the way on.
    expect(moves(sent).slice(-2)).toEqual(['pull lever', 'e']);
    expect(ends).toEqual([]);
    arrive(1);
    arrive(2);
    expect(ends).toEqual([[true, null]]);
    walk.dispose();
  });

  /*
   * `There is no exit in that direction!` is the other way this exit answers —
   * a remote-action exit is the fourth of that sentence's four causes — and the
   * edge must **not** be written off while the client still has the lever to
   * try. Blaming it is what took a real corridor out of every route for a
   * session in the report this rung was written for.
   */
  it('does not blame the edge while a lever it has not pulled is named', () => {
    const { walk, asked } = withLevers([LEVER], { '1/9': TO_LEVER, '1/2': BACK });
    walk.start(GATED, at(1, 1));
    walk.onBlock(block('direction-failed'));
    vi.advanceTimersByTime(200);

    expect(asked).toEqual(['1/9']);
    expect(asked.some((entry) => entry.startsWith('refused:'))).toBe(false);
    walk.dispose();
  });

  /*
   * ------------------------------------------------------ a round of levers
   *
   * todo 04, and the reporter guessed right that it was todo 01's: `Crypt,
   * Stone Hallway` 1/1056 leaves north through `Hidden/Needs 2 Actions, any
   * order` with one lever in 1/1038 and another in 1/1044. Todo 01 taught the
   * client to fetch **one** lever and refused this shape; the report is that
   * refusal, one room further on — the walk stopped and the console said the
   * realm data had promised an exit that did not exist, about an exit that
   * does, with both its levers in the file.
   */
  describe('levers the realm spreads over several rooms', () => {
    /** The reported exit: two levers, two rooms, the realm's own order. */
    const SET: Route = {
      ...GATED,
      steps: [
        {
          ...GATED.steps[0]!,
          requirement: {
            kind: 'hidden',
            raw: 'Hidden/Needs 2 Actions, any order',
            actionsNeeded: 2,
            actions: [
              { say: ['pull lever'], at: { map: 1, room: 8 } },
              { say: ['pull lever'], at: { map: 1, room: 9 } }
            ]
          }
        }
      ]
    };

    const step = (from: string, to: string, direction: string, name: string): Route => ({
      cost: 1,
      blocked: false,
      steps: [
        {
          from,
          to,
          direction: direction as Route['steps'][number]['direction'],
          command: direction,
          name,
          requirement: null,
          dark: false
        }
      ]
    });

    const WALKABLE = {
      '1/8': step('1/1', '1/8', 'n', 'First Lever'),
      '1/9': step('1/8', '1/9', 'e', 'Second Lever'),
      '1/8->1/9': step('1/8', '1/9', 'e', 'Second Lever'),
      '1/9->1/1': step('1/9', 's', 's', 'Inner Gate'),
      '1/2': step('1/9', '1/2', 'e', 'Courtyard')
    };

    const LEVERS: RemoteLever[] = [
      { at: '1/8', roomName: 'First Lever', say: 'pull lever' },
      { at: '1/9', roomName: 'Second Lever', say: 'pull lever' }
    ];

    /*
     * The whole round: to the first lever, pull, on to the second, pull, then
     * the journey the errand interrupted.
     */
    it('walks the rooms in the realm’s own order and pulls each lever', () => {
      const { walk, asked, arrive } = withLevers(LEVERS, WALKABLE);
      walk.start(SET, at(1, 1));
      walk.onBlock(block('direction-failed'));
      vi.advanceTimersByTime(200);

      // Checked whole before the first lever: leg one from here, the rest
      // between rooms the character is not in yet, and the way back to the gate.
      expect(asked).toEqual(['1/8', '1/8->1/9', '1/9->1/1']);
      expect(moves(sent)).toEqual(['e', 'n']);

      arrive(8);
      vi.advanceTimersByTime(config.pacing.ackTimeoutMs + 200);
      expect(moves(sent)).toEqual(['e', 'n', 'pull lever', 'e']);

      arrive(9);
      vi.advanceTimersByTime(config.pacing.ackTimeoutMs + 200);
      expect(moves(sent)).toEqual(['e', 'n', 'pull lever', 'e', 'pull lever', 'e']);
      expect(walk.progress.status).toBe('walking');
      walk.dispose();
    });

    /*
     * 2026-10-01: a fight ends a loop's leg and the loop plans the same stop
     * again. The errand went with the leg, so every new leg walked back to the
     * shut gate (1/1056, 37 refusals in eight minutes) and no lever was pulled.
     */
    it('takes the errand back for a walk to the same journey after a fight ends the leg', () => {
      const { walk, arrive } = withLevers(LEVERS, WALKABLE);
      walk.start(SET, at(1, 1));
      walk.onBlock(block('direction-failed'));
      vi.advanceTimersByTime(200);
      expect(moves(sent)).toEqual(['e', 'n']);
      walk.stop('combat', true);

      walk.start(SET, at(1, 1));
      vi.advanceTimersByTime(200);
      // On to the first lever room, not the gate again.
      expect(moves(sent)).toEqual(['e', 'n', 'n']);
      arrive(8);
      vi.advanceTimersByTime(config.pacing.ackTimeoutMs + 200);
      expect(moves(sent)).toEqual(['e', 'n', 'n', 'pull lever', 'e']);
      walk.dispose();
    });

    /*
     * themajorbbs, 2026-12-10: the fight began as Rayzor reached the lever
     * room, the loop ended the leg with `pull lever` still queued, and the
     * next leg walked back to the shut gate with the lever never pulled.
     */
    it('pulls the lever on the next leg when a fight ended the leg as it arrived there', () => {
      const { walk, arrive } = withLevers(LEVERS, WALKABLE);
      walk.start(SET, at(1, 1));
      walk.onBlock(block('direction-failed'));
      vi.advanceTimersByTime(200);
      // The queue is out of credit, as it was behind the attack: held, as a typed line holds it.
      queue.noteTyping(true);
      arrive(8);
      walk.stop('combat', true);
      queue.noteTyping(false);
      vi.advanceTimersByTime(config.pacing.ackTimeoutMs + 200);
      // Positive control: the stop took the lever out of the queue.
      expect(moves(sent)).toEqual(['e', 'n']);

      walk.start(SET, at(1, 1));
      vi.advanceTimersByTime(200);
      // Back to the first lever room, which the errand still owes its pull.
      expect(moves(sent)).toEqual(['e', 'n', 'n']);
      arrive(8);
      vi.advanceTimersByTime(config.pacing.ackTimeoutMs + 200);
      expect(moves(sent)).toEqual(['e', 'n', 'n', 'pull lever', 'e']);
      walk.dispose();
    });

    it('says so, and lets the gate send for its levers again, when the way back to them is gone', () => {
      const ways: Record<string, Route | string> = { ...WALKABLE };
      const { walk } = withLevers(LEVERS, ways);
      walk.start(SET, at(1, 1));
      walk.onBlock(block('direction-failed'));
      vi.advanceTimersByTime(200);
      walk.stop('combat', true);
      delete ways['1/8'];

      walk.start(SET, at(1, 1));
      vi.advanceTimersByTime(200);
      expect(notices).toContain(t('automation.walk.leverResumeRefused', { reason: 'no route' }));
      // The gate again, as a fresh walk would take it.
      expect(moves(sent)).toEqual(['e', 'n', 'e']);
      walk.dispose();
    });

    it('does not take back an errand kept too long', () => {
      const { walk } = withLevers(LEVERS, WALKABLE);
      walk.start(SET, at(1, 1));
      walk.onBlock(block('direction-failed'));
      vi.advanceTimersByTime(200);
      walk.stop('combat', true);
      vi.advanceTimersByTime(tuning().walk.leverResumeMs + 1);

      walk.start(SET, at(1, 1));
      vi.advanceTimersByTime(200);
      expect(moves(sent)).toEqual(['e', 'n', 'e']);
      walk.dispose();
    });

    it('drops the errand for a walk anywhere else', () => {
      const { walk } = withLevers(LEVERS, WALKABLE);
      walk.start(SET, at(1, 1));
      walk.onBlock(block('direction-failed'));
      vi.advanceTimersByTime(200);
      walk.stop('combat', true);

      walk.start(WALKABLE['1/8'], at(1, 1));
      vi.advanceTimersByTime(200);
      walk.stop('combat', true);
      walk.start(SET, at(1, 1));
      vi.advanceTimersByTime(200);
      // The gate first again: the errand was dropped by the walk to somewhere else.
      expect(moves(sent)).toEqual(['e', 'n', 'n', 'e']);
      walk.dispose();
    });

    /* And none of it is an arrival: a loop reads `ended` to book its leg. */
    it('reports no ending while the round is being walked', () => {
      const { walk, ends, arrive } = withLevers(LEVERS, WALKABLE);
      walk.start(SET, at(1, 1));
      walk.onBlock(block('direction-failed'));
      vi.advanceTimersByTime(200);
      arrive(8);
      vi.advanceTimersByTime(config.pacing.ackTimeoutMs + 200);
      arrive(9);
      vi.advanceTimersByTime(config.pacing.ackTimeoutMs + 200);

      expect(ends).toEqual([]);
      walk.dispose();
    });

    /*
     * All or nothing: a leg that cannot be walked means the round buys nothing,
     * and the levers that *are* reachable would be commands spent on a passage
     * that stays shut — `buildRealm`'s own reason for refusing a half-matched
     * list. Nothing is sent, and it is said once.
     */
    it('refuses the whole round when one leg cannot be walked', () => {
      const { walk, asked } = withLevers(LEVERS, {
        '1/8': WALKABLE['1/8'],
        '1/9->1/1': WALKABLE['1/9->1/1']
        // and no route from the first lever to the second
      });
      walk.start(SET, at(1, 1));
      walk.onBlock(block('direction-failed'));
      vi.advanceTimersByTime(200);

      expect(moves(sent)).toEqual(['e']);
      expect(walk.progress.status).toBe('stopped');
      expect(
        notices.filter(
          (line) =>
            line ===
            t('automation.walk.leverRunRefused', {
              stepName: 'Courtyard',
              roomCount: 2,
              reason: 'no route'
            })
        ).length
      ).toBe(1);
      // And the corridor is written down as **shut**, not as one the realm data
      // invented: the exit is real and the way is closed.
      expect(asked).toContain('refused:1/1|e:shut');
      walk.dispose();
    });

    /* And the way back to the gate is part of the check, or the levers buy a
       room the character cannot leave for the exit they opened. */
    it('refuses when the last lever’s room cannot get back to the gate', () => {
      const { walk } = withLevers(LEVERS, {
        '1/8': WALKABLE['1/8'],
        '1/8->1/9': WALKABLE['1/8->1/9']
      });
      walk.start(SET, at(1, 1));
      walk.onBlock(block('direction-failed'));
      vi.advanceTimersByTime(200);

      expect(moves(sent)).toEqual(['e']);
      expect(
        notices.filter(
          (line) =>
            line ===
            t('automation.walk.leverRunRefused', {
              stepName: 'Courtyard',
              roomCount: 2,
              reason: 'no route'
            })
        ).length
      ).toBe(1);
      walk.dispose();
    });

    /*
     * Two levers in one room are one visit. The realm's order between them is
     * the order they are queued in, which is what `specific order` wants.
     */
    it('pulls two levers in one room on one visit', () => {
      const pair: Route = {
        ...SET,
        steps: [
          {
            ...SET.steps[0]!,
            requirement: {
              kind: 'hidden',
              raw: 'Hidden/Needs 2 Actions, specific order',
              actionsNeeded: 2,
              actions: [
                { say: ['pull red'], at: { map: 1, room: 8 } },
                { say: ['pull blue'], at: { map: 1, room: 8 } }
              ]
            }
          }
        ]
      };
      const { walk, arrive } = withLevers(
        [
          { at: '1/8', roomName: 'Lever Room', say: 'pull red' },
          { at: '1/8', roomName: 'Lever Room', say: 'pull blue' }
        ],
        { '1/8': WALKABLE['1/8'], '1/8->1/1': WALKABLE['1/9->1/1'], '1/2': WALKABLE['1/2'] }
      );
      walk.start(pair, at(1, 1));
      walk.onBlock(block('direction-failed'));
      vi.advanceTimersByTime(200);
      arrive(8);
      vi.advanceTimersByTime(config.pacing.ackTimeoutMs + 200);

      expect(moves(sent)).toEqual(['e', 'n', 'pull red', 'pull blue', 'e']);
      walk.dispose();
    });
  });
});

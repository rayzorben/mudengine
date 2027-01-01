/**
 * Walker: sneaking, quarry, followers, hurt, fights, conditions, traps and draws on the way.
 * Helpers and hooks: `Walker.harness.ts`.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CommandQueue } from '../CommandQueue';
import { t } from '../../app/i18n';
import { tuning } from '../../app/tuning';
import { Walker } from '../Walker';
import type { WalkerEvents } from '../walk/ports';
import type { WalkKind } from '../../../shared/walk';
import {
  CONFIG as config,
  ROUTE,
  at,
  moves,
  routeOf,
  stepOf,
  turn
} from '../walk/__tests__/walking';
import {
  EMPTY_CHARACTER,
  NO_AFFLICTIONS,
  type Afflictions,
  type CharacterState
} from '../../../shared/character';
import type { AutomationConfig, MovementConfig } from '../../../shared/config';
import type { Route, RouteStep } from '../../../shared/world';
import { stoppedBefore } from '../../../shared/stopShort';
import { DEFAULT_INTERNAL } from '../../../shared/internal';
import {
  TUNING,
  block,
  decisionOf,
  notices,
  queue,
  sent,
  setSent,
  setWalker,
  sneaking,
  useWalkerHarness,
  walker
} from './Walker.harness';

useWalkerHarness();

/** A monster on the room's `Also here:` line, which the game refuses `sn` beside. */
const giantRat: CharacterState['room']['occupants'][number] = {
  name: 'giant rat',
  kind: 'mob',
  disposition: 'hostile',
  uncertain: false,
  costly: 'never',
  hidden: false,
  free: false,
  charmed: false,
  petrified: false
};

describe('sneaking before a route', () => {
  it('sneaks first when asked to', () => {
    const walk = sneaking();
    walk.start(ROUTE, at(1, 1));
    vi.advanceTimersByTime(200);
    expect(sent).toEqual(['sn']);
    expect(decisionOf('sn')).toBe('walk-sneak');
    walk.onBlock(block('user-sneak-initiate'));
    vi.advanceTimersByTime(200);
    expect(sent).toEqual(['sn', 'e']);
    walk.dispose();
  });

  /*
   * Cretin, 2026-12-19: `sn`, then a buff's `armr` 7 ms behind it while the
   * step waited on the answer, then the step, seen. The tracker reads the
   * cast's send as `seen`, so the taken `sn` is asked again.
   */
  it('sneaks again when a cast went out behind the sn', () => {
    let world: CharacterState = { ...at(1, 1), stealth: 'unknown' };
    const walk = sneaking(() => world);
    walk.start(ROUTE, world);
    vi.advanceTimersByTime(200);
    expect(sent).toEqual(['sn']);
    world = { ...world, stealth: 'seen' };
    walk.onBlock(block('user-sneak-initiate'));
    vi.advanceTimersByTime(200);
    expect(sent).toEqual(['sn', 'sn']);
    expect(decisionOf('sn')).toBe('walk-sneak');
    // Broken again behind the second: asked once a step, so the step goes.
    walk.onBlock(block('user-sneak-initiate'));
    vi.advanceTimersByTime(200);
    expect(sent).toEqual(['sn', 'sn', 'e']);
    walk.dispose();
  });

  /*
   * Yang, 2026-12-14: the walk sent `sn`, a rest's step back sent `sw`, and
   * that step's `There is no exit in that direction!` stopped the walk as
   * "the game refused u" with `u` never sent.
   */
  it("leaves a refusal alone while its own step is unsent, and reads the step's", () => {
    const walk = sneaking(() => at(1, 1));
    walk.start(ROUTE, at(1, 1));
    vi.advanceTimersByTime(200);
    expect(sent).toEqual(['sn']);
    walk.onBlock(block('direction-failed'));
    expect(walk.progress.status).toBe('walking');
    expect(notices.at(-1)).toBe(t('automation.walk.refusalUnsent', { command: 'e' }));
    walk.onBlock(block('user-sneak-initiate'));
    vi.advanceTimersByTime(200);
    expect(sent).toEqual(['sn', 'e']);
    // Positive control: once `e` is on the wire, the same sentence is its answer.
    walk.onBlock(block('direction-failed'));
    expect(walk.progress.status).toBe('stopped');
    walk.dispose();
  });

  /*
   * Reported 2026-10-07: `sn`, `You don't think you're sneaking.`, and the
   * loop stepped east into a goblin in plain sight. A refusal asks again and
   * the step waits for an attempt the server did not refuse.
   */
  it('asks again after a refused sneak, and steps only once one is not refused', () => {
    const walk = sneaking(() => at(1, 1));
    walk.start(ROUTE, at(1, 1));
    vi.advanceTimersByTime(200);
    expect(sent).toEqual(['sn']);
    walk.onBlock(block('user-sneak-failed'));
    vi.advanceTimersByTime(200);
    expect(sent).toEqual(['sn', 'sn']);
    walk.onBlock(block('user-sneak-initiate'));
    vi.advanceTimersByTime(200);
    expect(sent).toEqual(['sn', 'sn', 'e']);
    walk.dispose();
  });

  /* The stat screen's hold drops what is queued, the `sn` included. */
  it('says so when the queue drops the sneak before it is sent', () => {
    const walk = sneaking(() => at(1, 1));
    // A half-typed line, so the `sn` waits in the queue.
    queue.noteTyping(true);
    walk.start(ROUTE, at(1, 1));
    expect(sent).not.toContain('sn');
    queue.hold('train stats');
    vi.advanceTimersByTime(tuning().walk.sneakAnswerMs);
    turn();
    expect(sent).not.toContain('sn');
    expect(notices).toContain(t('automation.walk.sneakUnanswered'));
    // The step itself is refused by the same hold, and the walk stops on it.
    expect(walk.progress.status).toBe('stopped');
    walk.dispose();
  });

  it('steps without an answer once the wait for one has gone, and says so', () => {
    const walk = sneaking();
    walk.start(ROUTE, at(1, 1));
    vi.advanceTimersByTime(tuning().walk.sneakAnswerMs - 1);
    expect(sent).toEqual(['sn']);
    vi.advanceTimersByTime(1);
    turn();
    expect(sent).toEqual(['sn', 'e']);
    expect(notices).toContain(t('automation.walk.sneakUnanswered'));
    walk.dispose();
  });

  /*
   * `unknown` is not `sneaking` — nobody has said — so it still asks. Only a
   * character the server has actually confirmed is hidden is left alone.
   */
  it('does not ask again for a character the server says is already sneaking', () => {
    const walk = sneaking();
    walk.start(ROUTE, at(1, 1, { stealth: 'sneaking' }));
    vi.advanceTimersByTime(200);
    expect(sent).toEqual(['e']);
    walk.dispose();
  });

  it('does not sneak when it was not asked to', () => {
    walker.start(ROUTE, at(1, 1));
    vi.advanceTimersByTime(200);
    expect(sent).toEqual(['e']);
  });

  /*
   * `SneakCommand.cs` rolls the sheet's Stealth figure against 1–100, so a
   * sheet that says `Stealth: 0` never passes — and a Mage rerolled from a
   * Ninja kept `movement.sneak` and spent one refused `sn` on every step of
   * every lap (todo 104). Said once; an unread figure still asks.
   */
  it('never asks a sheet that says Stealth 0 to sneak, and says so once', () => {
    const walk = sneaking();
    const base = at(1, 1);
    const noSkill = { ...base, progress: { ...base.progress, stealthSkill: 0 } };
    walk.start(ROUTE, noSkill);
    vi.advanceTimersByTime(200);
    expect(sent).toEqual(['e']);
    expect(notices.filter((line) => line === t('automation.walk.sneakNoSkill'))).toHaveLength(1);
    // The next step asks nothing and says nothing more.
    walk.onCharacter({ ...noSkill, room: { ...noSkill.room, number: 2 } });
    vi.advanceTimersByTime(200);
    expect(notices.filter((line) => line === t('automation.walk.sneakNoSkill'))).toHaveLength(1);
    walk.dispose();
  });

  /*
   * Auto-Sneak on Move turned on again, by the toolbar or a granted player's
   * `@auto-sneak on` (todo 85): what stops the sneak is said again at the
   * next step, so the switch does not look as if it did nothing.
   */
  it('says again why it is not sneaking when the switch is turned back on', () => {
    const base = at(1, 1);
    const noSkill = { ...base, progress: { ...base.progress, stealthSkill: 0 } };
    let current: CharacterState = noSkill;
    const walk = sneaking(() => current);
    const inRoom = (n: number): CharacterState => ({
      ...noSkill,
      room: { ...noSkill.room, number: n }
    });
    const said = (): number =>
      notices.filter((line) => line === t('automation.walk.sneakNoSkill')).length;
    const three = routeOf(stepOf(1, 2, 'e'), stepOf(2, 3, 'e'), stepOf(3, 4, 'e'));
    walk.start(three, noSkill);
    vi.advanceTimersByTime(200);
    expect(said()).toBe(1);
    walk.configure({ ...config, movement: { ...config.movement, sneak: false } });
    current = inRoom(2);
    walk.onCharacter(current);
    vi.advanceTimersByTime(200);
    // The second step went (the positive control) and said nothing with the switch off.
    expect(moves(sent)).toEqual(['e', 'e']);
    expect(said()).toBe(1);
    walk.configure({ ...config, movement: { ...config.movement, sneak: true } });
    current = inRoom(3);
    walk.onCharacter(current);
    vi.advanceTimersByTime(200);
    expect(moves(sent)).toEqual(['e', 'e', 'e']);
    expect(said()).toBe(2);
    walk.dispose();
  });

  /*
   * The user, 2026-12-06: "it should keep trying to sneak". The walk used to
   * stop asking after four refusals in a row, until the next level.
   */
  it('asks again after every refusal, steps at the attempt, and asks at the next step', () => {
    const base = at(1, 1);
    const walk = sneaking(() => base);
    walk.start(ROUTE, base);
    vi.advanceTimersByTime(200);
    const refusals = 12;
    for (let i = 0; i < refusals; i += 1) {
      // Each refusal comes with its prompt, which is the queue's credit.
      queue.notePrompt();
      walk.onBlock(block('user-sneak-failed'));
      vi.advanceTimersByTime(200);
    }
    // One `sn` per refusal and one more, still unanswered: the step has not gone.
    const asked = Array<string>(refusals + 1).fill('sn');
    expect(sent).toEqual(asked);
    queue.notePrompt();
    walk.onBlock(block('user-sneak-initiate'));
    vi.advanceTimersByTime(200);
    expect(sent).toEqual([...asked, 'e']);
    queue.notePrompt();
    walk.onCharacter({ ...base, room: { ...base.room, number: 2 } });
    vi.advanceTimersByTime(200);
    expect(sent.slice(asked.length + 1)).toContain('sn');
    walk.dispose();
  });

  // The user, 2026-12-12: a log raft in the pack, give up after 3 tries (`SneakGiveUp`).
  it('steps unsneaked on a refusal once sneaking is given up, and asks nothing at the next step', () => {
    const base = at(1, 1);
    let givenUp = false;
    const walk = sneaking(() => base, { sneakGivenUp: () => givenUp });
    walk.start(ROUTE, base);
    vi.advanceTimersByTime(200);
    queue.notePrompt();
    walk.onBlock(block('user-sneak-failed'));
    vi.advanceTimersByTime(200);
    // Positive control: a refusal before the give-up asks again.
    expect(sent).toEqual(['sn', 'sn']);
    givenUp = true;
    queue.notePrompt();
    walk.onBlock(block('user-sneak-failed'));
    vi.advanceTimersByTime(200);
    expect(sent).toEqual(['sn', 'sn', 'e']);
    queue.notePrompt();
    walk.onCharacter({ ...base, room: { ...base.room, number: 2 } });
    vi.advanceTimersByTime(200);
    expect(sent.slice(3)).not.toContain('sn');
    expect(sent.slice(3)).toContain('e');
    walk.dispose();
  });

  /*
   * The user, 2026-12-11: "you dont fail sneak, then move a room and try
   * again. you try again unless there is a mob in there." Yang stepped south
   * out of an orc lieutenant's room, was told `You may not sneak right now!`
   * in two empty rooms running, and walked on unsneaked each time
   * (`2026-12-11_16-02-26_yang`, 23:28:18 UTC).
   */
  describe('You may not sneak right now', () => {
    /** One refusal with its prompt, then the beat before the next ask. */
    const refuse = (walk: Walker): void => {
      queue.notePrompt();
      walk.onBlock(block('user-cant-sneak'));
      vi.advanceTimersByTime(TUNING.walk.sneakAgainMs);
      turn();
    };

    it('asks again in a room with no monster, and steps once sn is not refused', () => {
      const walk = sneaking(() => at(1, 1));
      walk.start(ROUTE, at(1, 1));
      vi.advanceTimersByTime(200);
      expect(sent).toEqual(['sn']);
      queue.notePrompt();
      walk.onBlock(block('user-cant-sneak'));
      // The step has not gone, and the next ask waits out the beat.
      vi.advanceTimersByTime(TUNING.walk.sneakAgainMs - 1);
      expect(sent).toEqual(['sn']);
      vi.advanceTimersByTime(1);
      turn();
      expect(sent).toEqual(['sn', 'sn']);
      refuse(walk);
      expect(sent).toEqual(['sn', 'sn', 'sn']);
      queue.notePrompt();
      walk.onBlock(block('user-sneak-initiate'));
      vi.advanceTimersByTime(200);
      expect(sent).toEqual(['sn', 'sn', 'sn', 'e']);
      // Said at the first refusal only.
      expect(
        notices.filter((line) => line === t('automation.walk.sneakRefusedAgain'))
      ).toHaveLength(1);
      walk.dispose();
    });

    it('steps at once when a monster is here by then', () => {
      let current = at(1, 1);
      const walk = sneaking(() => current);
      walk.start(ROUTE, current);
      vi.advanceTimersByTime(200);
      expect(sent).toEqual(['sn']);
      current = at(1, 1, { room: { ...current.room, occupants: [giantRat] } });
      queue.notePrompt();
      walk.onBlock(block('user-cant-sneak'));
      vi.advanceTimersByTime(200);
      expect(sent).toEqual(['sn', 'e']);
      expect(notices).not.toContain(t('automation.walk.sneakRefusedAgain'));
      walk.dispose();
    });

    it('steps unsneaked, said, once refused for the whole bound with no monster listed', () => {
      const walk = sneaking(() => at(1, 1));
      walk.start(ROUTE, at(1, 1));
      vi.advanceTimersByTime(200);
      const { sneakAgainMs, sneakRefusedMs } = TUNING.walk;
      const asks = sneakRefusedMs / sneakAgainMs;
      for (let i = 0; i < asks; i += 1) refuse(walk);
      // Positive control: every refusal so far asked again, and the step waited.
      expect(sent).toEqual(Array<string>(asks + 1).fill('sn'));
      refuse(walk);
      expect(sent).toEqual([...Array<string>(asks + 1).fill('sn'), 'e']);
      expect(notices).toContain(
        t('automation.walk.sneakRefusedSpent', { seconds: sneakRefusedMs / 1000 })
      );
      walk.dispose();
    });
  });

  /*
   * Todo 120: the room's search goes out from `beforeStep` on an idle queue and
   * breaks the stealth the walk had, so the `sn` is asked after it, not skipped.
   */
  it('sneaks again after a search sent ahead of the step', () => {
    let current: CharacterState = { ...at(1, 1), stealth: 'sneaking' };
    const walk = new Walker({ ...config, movement: { ...config.movement, sneak: true } }, queue, {
      notice: (m) => notices.push(m),
      stateNow: () => current,
      beforeStep: () => {
        queue.enqueue({ command: 'search', priority: 'movement', reason: 'search' });
        // What the tracker does at the send (`StealthReceipt.sent`).
        current = { ...current, stealth: 'seen' };
      }
    });
    walk.start(ROUTE, current);
    vi.advanceTimersByTime(200);
    expect(sent).toEqual(['search', 'sn']);
    // And at the `sn`'s send (`StealthReceipt.sent`: `attempted`).
    current = { ...current, stealth: 'unknown' };
    queue.notePrompt();
    walk.onBlock(block('user-sneak-initiate'));
    vi.advanceTimersByTime(200);
    expect(sent).toEqual(['search', 'sn', 'e']);
    walk.dispose();
  });

  // The same with the search still waiting on a busy window: the queue decides.
  it('asks for the sn behind a search still queued in the step band, not behind a probe', () => {
    const asked = (band: 'movement' | 'probe'): boolean => {
      const busy = new CommandQueue(
        { ...config, pacing: { ...config.pacing, window: 0 } },
        { send: (command) => sent.push(command) }
      );
      const current: CharacterState = { ...at(1, 1), stealth: 'sneaking' };
      const walk = new Walker({ ...config, movement: { ...config.movement, sneak: true } }, busy, {
        stateNow: () => current,
        beforeStep: () => busy.enqueue({ command: 'search', priority: band, reason: 'search' })
      });
      walk.start(ROUTE, current);
      const sn = busy.queued((intent) => intent.command === 'sn');
      walk.dispose();
      busy.dispose();
      return sn;
    };
    expect(asked('movement')).toBe(true);
    expect(asked('probe')).toBe(false);
    expect(sent).toEqual([]);
  });

  /*
   * A reconnect is not the switch turned on: the Stealth 0 notice stays said
   * once for the session (todo 85 review).
   */
  it('does not say again why it is not sneaking after a reconnect', () => {
    const base = at(1, 1);
    const noSkill = { ...base, progress: { ...base.progress, stealthSkill: 0 } };
    const walk = sneaking(() => noSkill);
    const said = (): number =>
      notices.filter((line) => line === t('automation.walk.sneakNoSkill')).length;
    walk.start(ROUTE, noSkill);
    vi.advanceTimersByTime(200);
    expect(said()).toBe(1);
    walk.reset();
    walk.start(ROUTE, noSkill);
    vi.advanceTimersByTime(200);
    // The step went after the reconnect (the positive control), with nothing said.
    expect(moves(sent)).toEqual(['e', 'e']);
    expect(said()).toBe(1);
    walk.dispose();
  });

  it('still asks while the sheet has not said', () => {
    const walk = sneaking();
    const base = at(1, 1);
    walk.start(ROUTE, { ...base, progress: { ...base.progress, stealthSkill: null } });
    vi.advanceTimersByTime(200);
    expect(sent).toEqual(['sn']);
    walk.onBlock(block('user-sneak-initiate'));
    vi.advanceTimersByTime(200);
    expect(sent).toEqual(['sn', 'e']);
    walk.dispose();
  });

  /*
   * `SneakCommand` does everything it does inside `if (CurrentTarget == null
   * && Room.Mobs.Count == 0)`; the `else` is one line refusing. So an `sn`
   * sent from a room with a monster in it is a command spent to be refused —
   * out of the budget the fight in that room is about to be fought with — and
   * it breaks the character's rest on the way past, because `SneakCommand`
   * clears `Resting` before it gets as far as saying no.
   */
  it('does not spend a sneak the server would refuse', () => {
    const walk = sneaking();
    walk.start(
      ROUTE,
      at(1, 1, {
        room: {
          ...structuredClone(EMPTY_CHARACTER.room),
          map: 1,
          number: 1,
          occupants: [giantRat]
        }
      })
    );
    vi.advanceTimersByTime(200);
    expect(sent).toEqual(['e']);
    walk.dispose();
  });

  /*
   * A person in the room is no bar to it, and that is the server's rule rather
   * than a kindness: `Room.Mobs` holds monsters only.
   */
  /*
   * The door work the walk does itself breaks stealth (`Door.cs` calls
   * `BreakStealth()` beside every sentence that moves a barrier), and the
   * retry behind the door is not a *fresh* send — so before 2026-09-11 the
   * ask never happened and the character stepped through in plain sight.
   * Reported with the transcript in todo 01.
   */
  it('sneaks again behind a door it just opened', () => {
    let now = at(1, 1, { stealth: 'sneaking' });
    const walk = new Walker(
      {
        ...config,
        movement: { ...config.movement, sneak: true, openDoors: true, openTries: 1 }
      },
      queue,
      { notice: (m) => notices.push(m), stateNow: () => now }
    );
    walk.start(ROUTE, now);
    vi.advanceTimersByTime(200);
    // Already sneaking, so the first step costs no `sn`.
    expect(sent).toEqual(['e']);

    // `The door is closed!`, and then the `open` that answers it.
    walk.onBlock(block('direction-failed', { barrier: 'door' }));
    vi.advanceTimersByTime(200);
    expect(sent).toEqual(['e', 'open e']);

    // `The door is now open.` — and the tracker has said what opening it did.
    now = at(1, 1, { stealth: 'seen' });
    walk.onBlock(block('door-changed', { barrier: 'door', state: 'open' }));
    vi.advanceTimersByTime(200);
    expect(sent).toEqual(['e', 'open e', 'sn']);
    // The tracker at the `sn`'s send (`StealthReceipt.sent`).
    now = at(1, 1, { stealth: 'unknown' });
    walk.onBlock(block('user-sneak-initiate'));
    vi.advanceTimersByTime(200);
    expect(sent).toEqual(['e', 'open e', 'sn', 'e']);
    walk.dispose();
  });

  /*
   * Yang, 2026-11-21 (`2026-11-20_16-05-02_yang.mudcap.jsonl`, t=28832816 and
   * t=29394008): a door opened (bashed, there), the `sn` behind it waiting in
   * the queue, and the door's deadline left running under the wait for that
   * `sn`. It fired rooms later and the walk stopped with *nothing came back
   * after se* for a step the server had answered.
   */
  it('leaves no deadline of the door behind to stop a step rooms later', () => {
    // The shipped gap between two commands, which is what holds the `sn` back.
    const gapMs = 350;
    const paced = new CommandQueue(
      { ...config, pacing: { ...config.pacing, minGapMs: gapMs } },
      { send: (command) => sent.push(command) }
    );
    let now = at(1, 1, { stealth: 'sneaking' });
    const walk = new Walker(
      {
        ...config,
        movement: { ...config.movement, sneak: true, openDoors: true, openTries: 1 }
      },
      paced,
      // Standing, as the session says, so a deadline left behind sends its Enter.
      { notice: (m) => notices.push(m), stateNow: () => now, onTheGround: () => false }
    );
    const rooms = 8;
    const far = routeOf(...Array.from({ length: rooms - 1 }, (_, i) => stepOf(i + 1, i + 2, 'e')));
    walk.start(far, now);
    vi.advanceTimersByTime(gapMs);
    walk.onBlock(block('direction-failed', { barrier: 'door' }));
    expect(sent).toEqual(['e', 'open e']);

    // The door opens inside the gap behind `open e`, so the `sn` waits in the queue.
    now = at(1, 1, { stealth: 'seen' });
    paced.notePrompt();
    walk.onBlock(block('door-changed', { barrier: 'door', state: 'open' }));
    expect(sent).toEqual(['e', 'open e']);
    vi.advanceTimersByTime(gapMs);
    expect(sent).toEqual(['e', 'open e', 'sn']);
    now = at(1, 1, { stealth: 'unknown' });
    paced.notePrompt();
    walk.onBlock(block('user-sneak-initiate'));

    // Every step answered inside the nudge's deadline, sneaking all the way.
    const answerMs = TUNING.walk.nudgeAfterMs - 100;
    for (let room = 2; room <= rooms; room += 1) {
      vi.advanceTimersByTime(answerMs);
      now = at(1, room, { stealth: 'sneaking' });
      paced.notePrompt();
      walk.onCharacter(now);
    }
    vi.advanceTimersByTime(config.walk.stepTimeoutMs * 2);
    expect(sent).toEqual(['e', 'open e', 'sn', ...Array<string>(rooms - 1).fill('e')]);
    expect(walk.progress.status).toBe('arrived');
    walk.dispose();
    paced.dispose();
  });

  it('still sneaks with only a player in the room', () => {
    const walk = sneaking();
    walk.start(
      ROUTE,
      at(1, 1, {
        room: {
          ...structuredClone(EMPTY_CHARACTER.room),
          map: 1,
          number: 1,
          occupants: [
            {
              name: 'Soul',
              kind: 'player',
              disposition: null,
              uncertain: false,
              costly: 'never',
              hidden: false,
              free: false,
              charmed: false,
              petrified: false
            }
          ]
        }
      })
    );
    vi.advanceTimersByTime(200);
    expect(sent).toEqual(['sn']);
    walk.onBlock(block('user-sneak-initiate'));
    vi.advanceTimersByTime(200);
    expect(sent).toEqual(['sn', 'e']);
    walk.dispose();
  });
});

describe('holding a step where there is quarry', () => {
  it('waits a beat in a room worth stopping in, then walks on when nothing bites', () => {
    // Where the monster is, rather than a blanket yes: the beat is asked about
    // the room the character is standing in, and the start room is one of them.
    let quarryRoom: number | null = 2;
    setWalker(
      new Walker(config, queue, {
        holdAt: (state) => state.room.number === quarryRoom
      })
    );
    walker.start(ROUTE, at(1, 1));
    vi.advanceTimersByTime(50);
    expect(sent).toEqual(['e']);
    // The first step confirms into a room with a monster in it: held.
    walker.onCharacter(at(1, 2));
    vi.advanceTimersByTime(50);
    expect(sent).toEqual(['e']);
    // Nothing engaged it after all; the patience lapses and the walk resumes.
    quarryRoom = null;
    vi.advanceTimersByTime(1_600);
    expect(sent).toEqual(['e', 'e']);
  });

  /*
   * The first step of a *fresh route* is the one that was never held, and it is
   * the step a loop takes every time it plans again after a fight: `Walker`
   * stops when combat starts, the loop waits it out and plans from where the
   * character is standing — a room that may still hold the monster's friend.
   *
   * Captured 2026-09-01. `Also here: big thug, thug.`; the big one was killed,
   * and off the one status line after the loot auto-combat queued `a thug`
   * (combat band) while the loop queued `e` (movement band). Both were on the
   * wire inside the 350ms gap, so the character engaged the second thug and
   * walked out of the fight — `*Combat Engaged*` arrives too late for
   * `cancelQueued` to recall a move already sent.
   */
  it('does not step out of the room a fresh route was planned in while it holds a quarry', () => {
    setWalker(
      new Walker(config, queue, {
        holdAt: (state) => state.room.number === 1,
        willFight: () => true
      })
    );
    walker.start(ROUTE, at(1, 1));
    vi.advanceTimersByTime(50);
    expect(sent).toEqual([]);

    // Auto-combat opened on it, which is what the beat was waiting for.
    walker.onCharacter(at(1, 1, { inCombat: true }));
    expect(walker.progress.hold).toBe('fight');
    vi.advanceTimersByTime(10_000);
    expect(sent).toEqual([]);
  });

  /*
   * `holds` is otherwise only cleared by a confirmed step, and combat stops a
   * leg mid-hold — so without a reset at `start` the loop's *next* leg would
   * inherit a spent budget and step out of the room unheld, which is the bug
   * above with one more fight in front of it.
   */
  it('gives each walk its own patience', () => {
    let asked = 0;
    setWalker(
      new Walker(config, queue, {
        holdAt: () => {
          asked += 1;
          return true;
        }
      })
    );
    walker.start(ROUTE, at(1, 1));
    vi.advanceTimersByTime(50);
    // Three beats and then the bound: the step goes out with the budget spent.
    vi.advanceTimersByTime(1_600);
    vi.advanceTimersByTime(1_600);
    vi.advanceTimersByTime(1_600);
    expect(asked).toBe(3);
    expect(sent).toEqual(['e']);

    walker.stop('a fight');
    asked = 0;
    walker.start(ROUTE, at(1, 1));
    vi.advanceTimersByTime(50);
    expect(asked).toBe(1);
    expect(sent).toEqual(['e']);
  });

  /*
   * The bound is only a bound if the beat is **re-asked**, and for a while it
   * was not: the timer went straight to `sendCurrent`, so a step held exactly
   * once whatever the answer had become and `MAX_HOLDS` was unreachable. This
   * test passed anyway — it advanced past three beats and found the step sent,
   * which is just as true of one beat. Counting the asks is the positive
   * control it was missing.
   */
  it('cannot be pinned forever by a monster nothing will engage', () => {
    let asked = 0;
    setWalker(
      new Walker(config, queue, {
        holdAt: (state) => {
          // The start room is empty, so the count is the beats at the step
          // being tested rather than one walk's worth of both rooms.
          if (state.room.number === 1) return false;
          asked += 1;
          return true;
        }
      })
    );
    walker.start(ROUTE, at(1, 1));
    vi.advanceTimersByTime(50);
    walker.onCharacter(at(1, 2));
    expect(asked).toBe(1);

    // Two more beats, each one re-asking, and then the patience is spent.
    vi.advanceTimersByTime(1_600);
    expect(asked).toBe(2);
    vi.advanceTimersByTime(1_600);
    expect(asked).toBe(3);
    expect(sent).toEqual(['e']);

    // The fourth beat is the bound: nothing is asked, and the walk goes on.
    vi.advanceTimersByTime(1_600);
    expect(asked).toBe(3);
    expect(sent).toEqual(['e', 'e']);
  });

  /*
   * And it stops asking the moment the answer changes, rather than serving out
   * the full three: the room emptied, so there is nothing to stop for.
   */
  it('walks on as soon as the quarry is gone, without spending the rest of the patience', () => {
    let quarryRoom: number | null = 2;
    setWalker(
      new Walker(config, queue, {
        holdAt: (state) => state.room.number === quarryRoom
      })
    );
    walker.start(ROUTE, at(1, 1));
    vi.advanceTimersByTime(50);
    walker.onCharacter(at(1, 2));
    expect(sent).toEqual(['e']);

    quarryRoom = null;
    vi.advanceTimersByTime(1_600);
    expect(sent).toEqual(['e', 'e']);
  });

  /*
   * The beat is re-asked a second and a half later, by which time the state it
   * began with is stale — the monster may be dead. `stateNow` is what the
   * question is asked about.
   */
  it('asks the second beat about the character as it is now', () => {
    const seen: Array<number | null> = [];
    const now = at(1, 2, { inCombat: false });
    setWalker(
      new Walker(config, queue, {
        holdAt: (state) => {
          seen.push(state.room.number);
          // Room 1 is the start room and is empty, so the first step goes out.
          return state.room.number !== 1;
        },
        stateNow: () => at(1, 9)
      })
    );
    walker.start(ROUTE, at(1, 1));
    vi.advanceTimersByTime(50);
    walker.onCharacter(now);
    vi.advanceTimersByTime(1_600);
    expect(seen).toEqual([1, 2, 9]);
  });

  it('a fight starting during the hold takes the walk over, and the quarry beat dies with it', () => {
    setWalker(
      new Walker(config, queue, {
        holdAt: (state) => state.room.number !== 1,
        willFight: () => true
      })
    );
    walker.start(ROUTE, at(1, 1));
    vi.advanceTimersByTime(50);
    walker.onCharacter(at(1, 2));
    walker.onCharacter(at(1, 2, { inCombat: true }));
    expect(walker.progress.hold).toBe('fight');
    vi.advanceTimersByTime(10_000);
    /*
     * The held step was never sent into the fight, and the fight hold's own
     * re-ask does not send it either: `holdAt` still says this room is worth
     * stopping in, so the step waits on the beat it was already waiting on.
     */
    expect(sent).toEqual(['e']);
  });
});

/*
 * The room the character walks *into* is described before whatever followed it
 * in has arrived, so a walk that decides on the room block alone steps out of
 * a room it has not finished being told about — see `Walker.settleForFollowers`
 * for the capture and the server's own `Exits.cs:165`.
 */
describe('stepping out of a room something may have followed into', () => {
  /** A monster on the room's `Also here:` line. */
  const mob = (name: string) => ({
    name,
    kind: 'mob' as const,
    disposition: 'hostile' as const,
    uncertain: false,
    costly: 'never' as const,
    hidden: false,
    free: false,
    charmed: false,
    petrified: false
  });

  /** A room holding those occupants. */
  const holding = (map: number, number: number, ...names: string[]) =>
    at(map, number, {
      room: {
        ...structuredClone(EMPTY_CHARACTER.room),
        map,
        number,
        occupants: names.map(mob)
      }
    });

  /*
   * Auto-combat as it was on the walk this was reported from: standing down in
   * the corridor the character is walking out of — it is the room *ahead* that
   * has to be re-read, and a `holdAt` that answered yes in the start room would
   * assert the ordinary quarry beat instead of this.
   */
  function walking(world: () => CharacterState, combatOn = true): Walker {
    return new Walker(config, queue, {
      stateNow: world,
      combatOn: () => combatOn,
      holdAt: (state) => state.room.number === 2 && state.room.occupants.length > 0
    });
  }

  /*
   * The reported failure, in the shape the capture has it
   * (`2026-09-23_09-33-51_festus.mudcap.jsonl`, t=1678757): saracens in the
   * room the step is leaving, a room block for the room ahead with nothing on
   * it, and the arrival sentences in the same read one statement later. The
   * step must not be on the wire before they are on the list.
   */
  it('does not step out before the followers are on the list', () => {
    let world = at(1, 1);
    setWalker(walking(() => world));
    walker.start(ROUTE, world);
    vi.advanceTimersByTime(50);
    expect(sent).toEqual(['e']);

    // `A tall saracen leader charges in from the east!`, with `e` in flight.
    world = holding(1, 1, 'tall saracen leader', 'angry saracen raider');
    walker.onCharacter(world);

    // The room ahead, as the server described it: empty, and about to not be.
    world = at(1, 2);
    walker.onCharacter(world);
    vi.advanceTimersByTime(50);
    expect(sent).toEqual(['e']);

    /*
     * The rest of the same read. The step out is now the ordinary quarry beat's
     * to hold — bounded by `walk.maxHolds` like every other, which is what the
     * beat's own test asserts; what this one asserts is that the decision was
     * taken against the room the arrival sentences left rather than the room
     * block that preceded them.
     */
    world = holding(1, 2, 'tall saracen leader', 'angry saracen raider');
    walker.onCharacter(world);
    vi.advanceTimersByTime(TUNING.walk.holdMs);
    expect(sent).toEqual(['e']);
    expect(walker.progress.done).toBe(1);
  });

  /*
   * `SneakCommand.cs` refuses `sn` while `Room.Mobs` holds anything,
   * so a follower that walked in behind the room block costs no `sn`: the
   * step goes seen. The second test is the positive control, the same arrival
   * with nothing following, where the `sn` is asked. Where it holds, the
   * sneak is what ends a chase: `Mob.CheckFollow` reads the mover's live
   * `Sneaking` on every spell tick.
   */
  it('spends no sneak in a room a follower walked into', () => {
    let world: CharacterState = { ...holding(1, 1, 'tall saracen leader'), stealth: 'seen' };
    setWalker(sneaking(() => world, { combatOn: () => true }));
    walker.start(ROUTE, world);
    vi.advanceTimersByTime(50);
    expect(sent).toEqual(['e']);

    world = { ...at(1, 2), stealth: 'seen' };
    walker.onCharacter(world);
    // `A tall saracen leader moves into the room from the west.`, the same read.
    world = { ...holding(1, 2, 'tall saracen leader'), stealth: 'seen' };
    walker.onCharacter(world);
    vi.advanceTimersByTime(TUNING.walk.followSettleMs + 10);
    expect(sent).toEqual(['e', 'e']);
  });

  it('asks for the sneak where nothing followed', () => {
    let world: CharacterState = { ...holding(1, 1, 'tall saracen leader'), stealth: 'seen' };
    setWalker(sneaking(() => world, { combatOn: () => true }));
    walker.start(ROUTE, world);
    vi.advanceTimersByTime(50);
    expect(sent).toEqual(['e']);

    world = { ...at(1, 2), stealth: 'seen' };
    walker.onCharacter(world);
    vi.advanceTimersByTime(TUNING.walk.followSettleMs + 10);
    expect(sent).toEqual(['e', 'sn']);
    world = { ...world, stealth: 'unknown' };
    walker.onBlock(block('user-sneak-initiate'));
    vi.advanceTimersByTime(50);
    expect(sent).toEqual(['e', 'sn', 'e']);
  });

  /*
   * The positive control on the cost: nothing can follow out of an empty room,
   * so an ordinary corridor pays nothing at all for the settle above.
   */
  it('steps straight out of a room it left empty', () => {
    let world = at(1, 1);
    setWalker(walking(() => world));
    walker.start(ROUTE, world);
    vi.advanceTimersByTime(50);
    expect(sent).toEqual(['e']);

    world = at(1, 2);
    walker.onCharacter(world);
    expect(sent).toEqual(['e', 'e']);
  });

  /*
   * And the bound: a monster that did not follow costs the walk the window and
   * no more. Outside `maxHolds`, which bounds a beat waiting for a quarry to be
   * engaged rather than one waiting for the server's sentence to finish.
   */
  it('walks on when the window passes and nothing followed', () => {
    let world = at(1, 1);
    setWalker(walking(() => world));
    walker.start(ROUTE, world);
    vi.advanceTimersByTime(50);
    expect(sent).toEqual(['e']);

    world = holding(1, 1, 'tall saracen leader');
    walker.onCharacter(world);
    world = at(1, 2);
    walker.onCharacter(world);

    vi.advanceTimersByTime(TUNING.walk.followSettleMs - 10);
    expect(sent).toEqual(['e']);
    vi.advanceTimersByTime(20);
    expect(sent).toEqual(['e', 'e']);
  });

  /*
   * And not inside a passage the realm casts a timed spell over (todo 104),
   * where `holdBeforeSending` has already returned early for every other hold.
   * Nothing in there will fight what followed, the spell is the deadline, and
   * a third of a second a room is held breath bought for no decision.
   */
  it('takes no settle under a timed spell', () => {
    let world = at(1, 1);
    setWalker(
      new Walker(config, queue, {
        stateNow: () => world,
        moveOnly: () => true,
        holdAt: (state) => state.room.number === 2 && state.room.occupants.length > 0
      })
    );
    walker.start(ROUTE, world);
    vi.advanceTimersByTime(50);
    expect(sent).toEqual(['e']);

    world = holding(1, 1, 'tall saracen leader');
    walker.onCharacter(world);
    world = at(1, 2);
    walker.onCharacter(world);
    expect(sent).toEqual(['e', 'e']);
  });

  /*
   * Nor on a run with auto-combat off (Cretin's Run it through the Black
   * Wasteland, 2026-12-19): nothing fights what followed, and the settle gave
   * the hordelings 320 ms a room to swing. The test above with combat on is
   * the positive control.
   */
  it('takes no settle on a run with auto-combat off', () => {
    let world = at(1, 1);
    setWalker(walking(() => world, false));
    walker.start(ROUTE, world);
    vi.advanceTimersByTime(50);
    expect(sent).toEqual(['e']);

    world = holding(1, 1, 'tall saracen leader');
    walker.onCharacter(world);
    world = at(1, 2);
    walker.onCharacter(world);
    expect(sent).toEqual(['e', 'e']);
  });

  /*
   * Monsters after the character in the room behind are about to be listed
   * here (`MonstersFollowing`), so the step goes without the `sn` the game
   * would refuse. The sneak test above with nothing following is the control.
   */
  it('spends no sneak while monsters are following in', () => {
    let world: CharacterState = { ...at(1, 1), stealth: 'seen' };
    setWalker(sneaking(() => world, { monstersFollowing: (state) => state.room.number === 2 }));
    walker.start(ROUTE, world);
    vi.advanceTimersByTime(50);
    expect(sent).toEqual(['sn']);
    world = { ...world, stealth: 'unknown' };
    walker.onBlock(block('user-sneak-initiate'));
    vi.advanceTimersByTime(50);
    expect(sent).toEqual(['sn', 'e']);

    world = { ...at(1, 2), stealth: 'seen' };
    walker.onCharacter(world);
    expect(sent).toEqual(['sn', 'e', 'e']);
  });
});

describe('walking while hurt', () => {
  /** A character at a stated fraction of full health, standing in 1/1. */
  const hurt = (fraction: number): CharacterState => {
    const state = at(1, 1);
    state.vitals = { ...state.vitals, hp: Math.round(fraction * 100), hpMax: 100 };
    return state;
  };

  /**
   * A walker whose thresholds are stated rather than inherited, and whose
   * `stateNow` the caller can move.
   *
   * The provider is not decoration: the hold re-asks on a timer and reads the
   * character through `stateNow`, exactly as `SessionManager` supplies it,
   * because the state captured when a hold began is stale by the time the beat
   * expires. A fixture without it would test the walker holding for ever.
   */
  const walkerAt = (
    restBelow: number,
    restTo = 0
  ): { walk: Walker; heal: (fraction: number) => void } => {
    let current = hurt(1);
    const walk = new Walker({ ...config, health: { ...config.health, restBelow, restTo } }, queue, {
      notice: (m) => notices.push(m),
      stateNow: () => current
    });
    return {
      walk,
      heal: (fraction) => {
        current = hurt(fraction);
      }
    };
  };

  it('holds the first step instead of marching a hurt character off', async () => {
    const { walk } = walkerAt(0.5);
    expect(walk.start(ROUTE, hurt(0.3))).toBeNull();
    await vi.advanceTimersByTimeAsync(50);
    expect(sent).toEqual([]);
    expect(walk.progress.hold).toBe('health');
    walk.dispose();
  });

  /* Todo 148: Auto-Rest off walks a hurt character on; the hold above is the positive control. */
  it('walks on hurt with Auto-Rest off, and lets a held walk go when it is turned off', async () => {
    const health = { ...config.health, restBelow: 0.5, autoRest: false };
    const off = new Walker({ ...config, health }, queue, {
      notice: (m) => notices.push(m),
      stateNow: () => hurt(0.3)
    });
    expect(off.start(ROUTE, hurt(0.3))).toBeNull();
    await vi.advanceTimersByTimeAsync(50);
    expect(sent).toEqual(['e']);
    expect(off.progress.hold).toBeNull();
    off.dispose();
    sent.length = 0;
    const { walk } = walkerAt(0.5);
    expect(walk.start(ROUTE, hurt(0.3))).toBeNull();
    await vi.advanceTimersByTimeAsync(50);
    expect(walk.progress.hold).toBe('health');
    expect(sent).toEqual([]);
    walk.configure({ ...config, health: { ...config.health, restBelow: 0.5, autoRest: false } });
    await vi.advanceTimersByTimeAsync(tuning().walk.holdMs + 50);
    expect(walk.progress.hold).toBeNull();
    expect(sent).toEqual(['e']);
    walk.dispose();
  });

  /*
   * Under a timed spell the way in cast (todo 104), standing still is
   * drowning: the health hold waits at the mouth and never inside, so the
   * same hurt character is walked on.
   */
  it('moves on under a timed spell rather than holding for health', async () => {
    const walk = new Walker({ ...config, health: { ...config.health, restBelow: 0.5 } }, queue, {
      notice: (m) => notices.push(m),
      stateNow: () => hurt(0.3),
      moveOnly: () => true
    });
    expect(walk.start(ROUTE, hurt(0.3))).toBeNull();
    await vi.advanceTimersByTimeAsync(50);
    expect(sent).toEqual(['e']);
    expect(walk.progress.hold).toBeNull();
    walk.dispose();
  });

  /*
   * festus, 2026-10-03: `RestAway` stepped s out of a lair to rest while the
   * route stood for health, and the route read the room as its own step gone
   * wrong and stopped. Nothing of the route's was on the wire.
   */
  it('plans on from a room another mover took it to while it stood', () => {
    const asked: string[] = [];
    const walk = new Walker({ ...config, health: { ...config.health, restBelow: 0.5 } }, queue, {
      notice: (m) => notices.push(m),
      stateNow: () => hurt(0.3),
      replan: (to) => {
        asked.push(to);
        return ROUTE;
      }
    });
    walk.start(ROUTE, hurt(0.3));
    expect(walk.progress.hold).toBe('health');
    const moved = hurt(0.3);
    moved.room = { ...moved.room, map: 9, number: 9, name: 'Elsewhere' };
    walk.onCharacter(moved);
    expect(asked).toEqual([ROUTE.steps.at(-1)?.to]);
    expect(walk.progress.status).toBe('walking');
    expect(sent).toEqual([]);
    walk.dispose();
  });

  /* The whole point: it is a hold, not a refusal, so the walk is still on. */
  it('is still walking while it waits, not stopped', () => {
    const { walk } = walkerAt(0.5);
    walk.start(ROUTE, hurt(0.3));
    expect(walk.progress.status).toBe('walking');
    expect(walk.progress.reason).toBeNull();
    walk.dispose();
  });

  /* Published, not printed; the hold is the positive control for the silence. */
  it('states the hold on the card and prints nothing', () => {
    const { walk } = walkerAt(0.5);
    walk.start(ROUTE, hurt(0.3));
    expect(walk.progress.hold).toBe('health');
    expect(notices).toEqual([
      t('automation.walk.startedRunning.many', { stepCount: 2, destination: 'Third Room' })
    ]);
    walk.dispose();
  });

  /*
   * The positive control for every silence above: the same route, the same
   * walker, a character above the floor. Without this the four assertions
   * that nothing was sent would pass just as well if `start` had refused.
   */
  it('walks normally above the floor', async () => {
    const { walk } = walkerAt(0.5);
    expect(walk.start(ROUTE, hurt(0.9))).toBeNull();
    await vi.advanceTimersByTimeAsync(50);
    expect(sent).toEqual(['e']);
    expect(walk.progress.hold).toBeNull();
    walk.dispose();
  });

  it('does not hold at all when the threshold is off', async () => {
    const { walk } = walkerAt(0);
    walk.start(ROUTE, hurt(0.01));
    await vi.advanceTimersByTimeAsync(50);
    expect(sent).toEqual(['e']);
    walk.dispose();
  });

  /*
   * Unknown is not low — the rule every threshold in this client follows. A
   * walk pinned for want of a stat sheet is a character that never arrives.
   */
  it('does not hold on a health figure with no maximum behind it', async () => {
    const { walk } = walkerAt(0.5);
    const state = at(1, 1);
    state.vitals = { ...state.vitals, hp: 3, hpMax: null };
    walk.start(ROUTE, state);
    await vi.advanceTimersByTimeAsync(50);
    expect(sent).toEqual(['e']);
    walk.dispose();
  });

  /*
   * Hysteresis, not a threshold. `restTo` is the ceiling; healing one point
   * past the floor must not send the character off again to be knocked back
   * under it on the next blow.
   */
  it('waits for the ceiling rather than the floor once it is holding', async () => {
    const { walk, heal } = walkerAt(0.5, 0.8);
    walk.start(ROUTE, hurt(0.3));
    await vi.advanceTimersByTimeAsync(50);
    expect(sent).toEqual([]);

    // Past the floor and short of the ceiling: the band the pair exists for.
    heal(0.6);
    await vi.advanceTimersByTimeAsync(2000);
    expect(sent).toEqual([]);
    expect(walk.progress.hold).toBe('health');
    walk.dispose();
  });

  it('walks on once health is back to the ceiling, and prints nothing', async () => {
    const { walk, heal } = walkerAt(0.5, 0.8);
    walk.start(ROUTE, hurt(0.3));
    await vi.advanceTimersByTimeAsync(50);
    expect(sent).toEqual([]);

    heal(0.85);
    await vi.advanceTimersByTimeAsync(2000);
    expect(sent).toEqual(['e']);
    expect(walk.progress.hold).toBeNull();
    expect(notices).toEqual([
      t('automation.walk.startedRunning.many', { stepCount: 2, destination: 'Third Room' })
    ]);
    walk.dispose();
  });

  /*
   * The contract `SessionManager.mayRest` reads. It is a getter of its own and
   * not `progress.hold` because the gate is asked on every status line and the
   * progress object is built for the card; asserting it here is what keeps the
   * two from drifting into disagreement about when a character may sit down.
   */
  it('reports the hold to whoever decides about resting, and only while walking', async () => {
    const { walk, heal } = walkerAt(0.5, 0.8);
    walk.start(ROUTE, hurt(0.3));
    await vi.advanceTimersByTimeAsync(50);
    expect(walk.holding).toBe('health');

    heal(0.85);
    await vi.advanceTimersByTimeAsync(2000);
    expect(walk.holding).toBeNull();

    walk.stop('done');
    expect(walk.holding).toBeNull();
    walk.dispose();
  });

  /*
   * The one walk that must never wait to be better: a `safe-haven` retreat
   * exists *because* the character is hurt, and holding it leaves a bleeding
   * character in the open beside the lair it just ran from. Found by this change
   * breaking `SessionManager`'s own safe-haven test, which is the sort of
   * thing a fixture earns its keep for.
   */
  /*
   * A loop's leg is held by `LoopRunner`, off the same two thresholds and with
   * its own `health` hold to report it. Holding it here as well is two halves
   * of one gate in two files — caught by `npm run smoke`, whose fixture runs a
   * lap at 98/400 and whose first step stopped reaching the wire.
   */
  it('never holds a loop leg, which the loop itself decides', async () => {
    const { walk } = walkerAt(0.5);
    expect(walk.start(ROUTE, hurt(0.2), { quiet: true, holdWhenHurt: false })).toBeNull();
    await vi.advanceTimersByTimeAsync(50);
    expect(sent).toEqual(['e']);
    expect(walk.progress.hold).toBeNull();
    walk.dispose();
  });

  it('never holds a retreat, which is the walk being hurt is the reason for', async () => {
    const { walk } = walkerAt(0.5);
    expect(walk.start(ROUTE, hurt(0.1), { holdWhenHurt: false })).toBeNull();
    await vi.advanceTimersByTimeAsync(50);
    expect(sent).toEqual(['e']);
    expect(walk.progress.hold).toBeNull();
    walk.dispose();
  });

  /* Todo 825: a route waits for mana as for health, from `restBelowMana` to `restToMana`. */
  it('holds for mana under the floor, and walks on at the line', async () => {
    const drained = (fraction: number | null): CharacterState => {
      const state = at(1, 1);
      return {
        ...state,
        vitals: {
          ...state.vitals,
          hp: 100,
          hpMax: 100,
          mana: fraction === null ? 20 : fraction * 100,
          manaMax: fraction === null ? null : 100
        }
      };
    };
    let current = drained(0.2);
    const health = { ...config.health, restBelow: 0, restBelowMana: 0.3, restToMana: 0.8 };
    const walk = new Walker({ ...config, health }, queue, {
      notice: (m) => notices.push(m),
      stateNow: () => current
    });
    expect(walk.start(ROUTE, current)).toBeNull();
    await vi.advanceTimersByTimeAsync(50);
    expect(sent).toEqual([]);
    expect(walk.progress.hold).toBe('mana');
    current = drained(0.5);
    await vi.advanceTimersByTimeAsync(TUNING.walk.holdMs + 50);
    expect(sent).toEqual([]);
    current = drained(null);
    await vi.advanceTimersByTimeAsync(TUNING.walk.holdMs + 50);
    expect(sent).toEqual(['e']);
    walk.dispose();
  });

  /*
   * A monster row's wait (Rayzor's lap walked past the gravedigger at 20/111
   * mana, 2026-10-23): a lap's leg, which leaves health to the loop, stands
   * beside it in its own hold, and the floors' line never takes the hold over.
   */
  it('stands a leg beside a monster waiting on mana, and walks on once nothing waits', async () => {
    const waiting = { name: 'gravedigger', wait: { health: 0, mana: 0.5 } };
    let wait: typeof waiting | null = waiting;
    const base = at(1, 1);
    const current: CharacterState = {
      ...base,
      vitals: { ...base.vitals, hp: 100, hpMax: 100, mana: 40, manaMax: 100 }
    };
    const health = { ...config.health, restBelowMana: 0.3, restToMana: 0.9 };
    const walk = new Walker({ ...config, health }, queue, {
      notice: (m) => notices.push(m),
      stateNow: () => current,
      waitingOn: () => wait
    });
    expect(walk.start(ROUTE, current, { holdWhenHurt: false })).toBeNull();
    await vi.advanceTimersByTimeAsync(50);
    expect(sent).toEqual([]);
    expect(walk.progress.hold).toBe('waiting');
    expect(notices).toContain(
      t('automation.walk.waitMana', { target: 'gravedigger', percent: 50 })
    );
    await vi.advanceTimersByTimeAsync(TUNING.walk.holdMs * 4);
    expect(sent).toEqual([]);
    // Met at 50, under the 90 the floors rest to: nothing holds the step.
    wait = null;
    await vi.advanceTimersByTimeAsync(TUNING.walk.holdMs + 50);
    expect(sent).toEqual(['e']);
    expect(walk.progress.hold).toBeNull();
    walk.dispose();
  });
});

/*
 * The reported failure, in full: `Walking 21 steps to Bank of Godfrey`, two
 * steps walked, a nasty giant rat wandered in, the client killed it — and then
 * sent nothing at all for 140 seconds, until the player pressed Enter by hand
 * (`logs/2026-09-02_16-54-23_festus.mudcap.jsonl`). A journey across a realm
 * whose corridors are full of wandering monsters cannot end at the first one.
 */
describe('a fight on the way', () => {
  /**
   * A walker that can plan again, with `stateNow` the caller can move.
   *
   * Both are what `SessionManager` supplies and both are load-bearing here:
   * the hold re-asks on a timer against the state as it is *then*, and a
   * character that moved during the fight is replanned from where it actually
   * stands rather than from where the route was drawn.
   */
  const walkerThatCanPlan = (
    start: CharacterState,
    replan?: (to: string, kind: WalkKind) => Route | string
  ): { walk: Walker; move: (state: CharacterState) => void } => {
    let current = start;
    const walk = new Walker(config, queue, {
      notice: (m) => notices.push(m),
      stateNow: () => current,
      // Auto-combat is fighting: the one fight a route waits out.
      willFight: () => true,
      ...(replan ? { replan } : {})
    });
    return { walk, move: (state) => (current = state) };
  };

  const fighting = (map: number, room: number): CharacterState => at(map, room, { inCombat: true });

  /*
   * Auto-combat turned off while the hold is running — todo 03, reported
   * 2026-09-06 as *"turning auto combat off during attack should continue even
   * if attacking"*.
   *
   * A fight hold waits for one of three endings and the client owns two:
   * auto-combat kills the monster, or the retreat walks out. Switching one off
   * mid-hold withdraws the reason for waiting, and on this realm walking on is
   * itself how a fight is broken — there is no `flee`.
   */
  describe('the reason for waiting withdrawn', () => {
    /** A configuration that will finish the fight it is holding for, with auto-combat on. */
    const fights: AutomationConfig = config;
    let on: boolean;
    beforeEach(() => {
      on = true;
    });

    /**
     * A walker on a given configuration, holding a fight that stays running.
     *
     * `stateNow` matters here rather than being ceremony: the hold re-asks on
     * a timer against the state as it is *then*, and a state that stopped
     * fighting would release the hold for the ordinary reason and prove
     * nothing about the one under test.
     */
    const holding = async (started: AutomationConfig): Promise<Walker> => {
      const walk = new Walker(started, queue, {
        notice: (message) => notices.push(message),
        stateNow: () => fighting(1, 1),
        combatOn: () => on
      });
      walk.start(ROUTE, at(1, 1));
      await vi.advanceTimersByTimeAsync(50);
      walk.onCharacter(fighting(1, 1));
      expect(walk.progress.hold).toBe('fight');
      notices.length = 0;
      return walk;
    };

    it('walks on when the switch that would end the fight is turned off', async () => {
      const walk = await holding(fights);

      sent.length = 0;
      on = false;
      walk.configure(fights);
      await vi.advanceTimersByTimeAsync(TUNING.walk.holdMs + 50);

      /*
       * The hold is **let go and the step goes out**, which is the assertion
       * that matters: `status` is `walking` for a held walk too, so asserting
       * it alone could not tell the fix from the bug — the first cut said the
       * line and then re-took the hold with its two-minute clock reset.
       */
      expect(walk.progress.hold).toBeNull();
      expect(sent).toContain('e');
      walk.dispose();
    });

    /* The retreat ends a fight by walking out too, later and hurt: no reason to stand first. */
    it('walks on though the retreat is on', async () => {
      const both: AutomationConfig = {
        ...fights,
        safety: { ...fights.safety, retreat: { ...fights.safety.retreat, enabled: true } }
      };
      const walk = await holding(both);

      sent.length = 0;
      on = false;
      walk.configure(both);
      await vi.advanceTimersByTimeAsync(TUNING.walk.holdMs + 50);

      expect(walk.progress.hold).toBeNull();
      expect(sent).toContain('e');
      walk.dispose();
    });

    /*
     * Never past the escape's own move (2026-09-23, on review): walking through
     * while the escape is in flight is two moves from a room being left.
     */
    it('holds instead of walking through while an escape is in flight', async () => {
      let escaping = true;
      const walk = new Walker(config, queue, {
        notice: (message) => notices.push(message),
        stateNow: () => fighting(1, 1),
        escaping: () => escaping
      });
      walk.start(ROUTE, at(1, 1));
      await vi.advanceTimersByTimeAsync(50);
      walk.onCharacter(fighting(1, 1));
      expect(walk.progress.hold).toBe('fight');
      // The escape settles and nothing is fighting it: walked through then.
      escaping = false;
      await vi.advanceTimersByTimeAsync(TUNING.walk.holdMs + 50);
      expect(walk.progress.hold).toBeNull();
      walk.dispose();
    });

    it('takes the fight hold the moment the escape goes', async () => {
      const walk = new Walker(config, queue, {
        notice: (message) => notices.push(message),
        stateNow: () => fighting(1, 1)
      });
      walk.start(ROUTE, at(1, 1));
      await vi.advanceTimersByTimeAsync(50);
      walk.noteEscaped();
      expect(walk.progress.hold).toBe('fight');
      walk.dispose();
    });

    /*
     * And a fight nothing is fighting from its start is walked through too
     * (2026-09-23): holding there was two minutes in the blows and then the
     * route stopped anyway. Walking on keeps the route, which is what the
     * sewer report that asked for the hold wanted.
     */
    it('walks on through a fight nothing fights, from its start', async () => {
      const walk = new Walker(config, queue, {
        notice: (message) => notices.push(message),
        stateNow: () => fighting(1, 1)
      });
      walk.start(ROUTE, at(1, 1));
      await vi.advanceTimersByTimeAsync(50);
      sent.length = 0;
      notices.length = 0;
      walk.onCharacter(fighting(1, 1));
      await vi.advanceTimersByTimeAsync(TUNING.walk.holdMs + 50);
      // No hold: the step already on the wire is still what it waits for.
      expect(walk.progress.hold).toBeNull();
      expect(walk.walking).toBe(true);
      // The player set the switches and sees the fight: nothing is said.
      expect(notices).toEqual([]);
      walk.dispose();
    });

    /*
     * Nor does the health hold stand the walk in one (todo 00, 2026-09-27):
     * festus stepped in at 58% under `restBelow: 0.7` with five saracens
     * behind it and auto-combat off, and stood in their blows until the
     * retreat pulled it back. Resting heals nothing while something swings.
     */
    describe('too hurt to travel', () => {
      const hurtConfig: AutomationConfig = {
        ...config,
        health: { ...config.health, restBelow: 0.7 }
      };
      const hurtAt = (room: number, inCombat: boolean): CharacterState =>
        at(1, room, { inCombat, vitals: { ...EMPTY_CHARACTER.vitals, hp: 58, hpMax: 100 } });

      it('steps on from a room where a fight nothing fights is running', async () => {
        let now = at(1, 1);
        const walk = new Walker(hurtConfig, queue, { stateNow: () => now });
        walk.start(ROUTE, now);
        await vi.advanceTimersByTimeAsync(50);
        expect(moves(sent)).toEqual(['e']);
        sent.length = 0;

        now = hurtAt(2, true);
        walk.onCharacter(now);
        await vi.advanceTimersByTimeAsync(50);

        expect(walk.progress.hold).toBeNull();
        expect(moves(sent)).toEqual(['e']);
        walk.dispose();
      });

      it('steps the moment that fight starts, not on the next beat', async () => {
        let now = hurtAt(1, false);
        const walk = new Walker(hurtConfig, queue, { stateNow: () => now });
        walk.start(ROUTE, now);
        await vi.advanceTimersByTimeAsync(50);
        // Nothing swinging yet: the health hold stands, as it should.
        expect(walk.progress.hold).toBe('health');
        expect(moves(sent)).toEqual([]);

        now = hurtAt(1, true);
        walk.onCharacter(now);
        await vi.advanceTimersByTimeAsync(50);

        expect(walk.progress.hold).toBeNull();
        expect(moves(sent)).toEqual(['e']);
        walk.dispose();
      });

      // The positive control: a fight auto-combat is fighting is waited out.
      it('still stands still where auto-combat will fight', async () => {
        let now = hurtAt(1, false);
        const walk = new Walker(hurtConfig, queue, {
          stateNow: () => now,
          willFight: () => true
        });
        walk.start(ROUTE, now);
        await vi.advanceTimersByTimeAsync(50);
        expect(walk.progress.hold).toBe('health');

        now = hurtAt(1, true);
        walk.onCharacter(now);
        await vi.advanceTimersByTimeAsync(TUNING.walk.holdMs + 50);

        expect(walk.progress.hold).not.toBeNull();
        expect(moves(sent)).toEqual([]);
        walk.dispose();
      });

      /*
       * Nor before it bites (2026-10-03): festus ran to Frozen Cavern with
       * auto-combat off, stood for health in each room among grey wolves the
       * realm files as hostile, and stepped only once each had swung.
       */
      const among = (room: number, disposition: 'hostile' | 'passive'): CharacterState => {
        const hurt = hurtAt(room, false);
        const wolf = {
          name: 'grey wolf',
          kind: 'mob' as const,
          disposition,
          uncertain: false,
          costly: 'never' as const,
          hidden: false,
          free: false,
          charmed: false,
          petrified: false
        };
        return { ...hurt, room: { ...hurt.room, occupants: [wolf] } };
      };

      it('steps on from a room a monster that attacks on sight is standing in', async () => {
        const now = among(1, 'hostile');
        const walk = new Walker(hurtConfig, queue, { stateNow: () => now });
        walk.start(ROUTE, now);
        await vi.advanceTimersByTimeAsync(50);

        expect(walk.progress.hold).toBeNull();
        expect(moves(sent)).toEqual(['e']);
        walk.dispose();
      });

      it('steps the moment one walks in', async () => {
        let now = hurtAt(1, false);
        const walk = new Walker(hurtConfig, queue, { stateNow: () => now });
        walk.start(ROUTE, now);
        await vi.advanceTimersByTimeAsync(50);
        expect(walk.progress.hold).toBe('health');

        now = among(1, 'hostile');
        walk.onCharacter(now);
        await vi.advanceTimersByTimeAsync(50);

        expect(walk.progress.hold).toBeNull();
        expect(moves(sent)).toEqual(['e']);
        walk.dispose();
      });

      // The positive control: a monster that does not attack first is rested beside.
      it('still stands still beside one that does not attack first', async () => {
        let now = hurtAt(1, false);
        const walk = new Walker(hurtConfig, queue, { stateNow: () => now });
        walk.start(ROUTE, now);
        await vi.advanceTimersByTimeAsync(50);
        expect(walk.progress.hold).toBe('health');

        now = among(1, 'passive');
        walk.onCharacter(now);
        await vi.advanceTimersByTimeAsync(TUNING.walk.holdMs + 50);

        expect(walk.progress.hold).toBe('health');
        expect(moves(sent)).toEqual([]);
        walk.dispose();
      });

      // And where auto-combat will fight it, the hold stands for that fight.
      it('still stands still where auto-combat will fight the one that walked in', async () => {
        let now = hurtAt(1, false);
        const walk = new Walker(hurtConfig, queue, {
          stateNow: () => now,
          willFight: () => true
        });
        walk.start(ROUTE, now);
        await vi.advanceTimersByTimeAsync(50);

        now = among(1, 'hostile');
        walk.onCharacter(now);
        await vi.advanceTimersByTimeAsync(TUNING.walk.holdMs + 50);

        expect(walk.progress.hold).toBe('health');
        expect(moves(sent)).toEqual([]);
        walk.dispose();
      });
    });
  });

  it('holds the route rather than ending it, and says nothing about it', async () => {
    const { walk } = walkerThatCanPlan(at(1, 1));
    walk.start(ROUTE, at(1, 1));
    await vi.advanceTimersByTimeAsync(50);
    notices.length = 0;

    walk.onCharacter(fighting(1, 1));

    expect(walk.progress.status).toBe('walking');
    expect(walk.progress.hold).toBe('fight');
    expect(walk.progress.reason).toBeNull();
    expect(walk.progress.destination).toBe('Third Room');
    /*
     * Silent on purpose. The server has already printed `*Combat Engaged*` in
     * the room; a line per wandering monster on a twenty-one step journey is
     * the chrome talking over it, which is what `Walk stopped: a fight
     * started` was reported as.
     */
    expect(notices).toEqual([]);
    walk.dispose();
  });

  /* `mayRest` reads this: a held walk must let `Recovery` sit the character
     down, and a marching one must not. */
  it('reports the hold, so resting is allowed while it waits', () => {
    const { walk } = walkerThatCanPlan(at(1, 1));
    walk.start(ROUTE, at(1, 1));
    walk.onCharacter(fighting(1, 1));
    expect(walk.holding).toBe('fight');
    walk.dispose();
  });

  /* Nothing moved, so the route it was walking is still the route from here —
     no plan needed, and the step that was interrupted goes out again. */
  it('sends the held step again when the fight ends where it started', async () => {
    const { walk, move } = walkerThatCanPlan(at(1, 1));
    walk.start(ROUTE, at(1, 1));
    await vi.advanceTimersByTimeAsync(50);
    expect(sent).toEqual(['e']);

    walk.onCharacter(fighting(1, 1));
    sent.length = 0;
    move(at(1, 1));
    walk.onCharacter(at(1, 1));
    await vi.advanceTimersByTimeAsync(50);

    expect(moves(sent)).toEqual(['e']);
    expect(walk.progress.hold).toBeNull();
    walk.dispose();
  });

  /*
   * The character was chased, ran, or killed the thing in the doorway. **It
   * replans; it never resumes** — the steps ahead were drawn from a room it is
   * no longer in, and sending them from here sends directions from somewhere
   * it is not.
   */
  it('plans again from wherever the fight actually left the character', async () => {
    const asked: string[] = [];
    const detour: Route = {
      cost: 1,
      blocked: false,
      steps: [
        {
          from: '1/9',
          to: '1/3',
          direction: 'n',
          command: 'n',
          name: 'Third Room',
          requirement: null,
          dark: false
        }
      ]
    };
    const { walk, move } = walkerThatCanPlan(at(1, 1), (to) => {
      asked.push(to);
      return detour;
    });
    walk.start(ROUTE, at(1, 1));
    await vi.advanceTimersByTimeAsync(50);

    walk.onCharacter(fighting(1, 1));
    sent.length = 0;
    // It ran, and the fight ended a room away from anything the route knew.
    move(at(1, 9));
    walk.onCharacter(at(1, 9));
    await vi.advanceTimersByTimeAsync(50);

    // Asked for a route to where the player said to go, not to the next step.
    expect(asked).toEqual(['1/3']);
    expect(moves(sent)).toEqual(['n']);
    expect(walk.progress.total).toBe(1);
    expect(walk.progress.destination).toBe('Third Room');
    walk.dispose();
  });

  /* A lap's leg is planned by distance alone, and re-planned the same way; a trip's round a room run from. */
  it('hands the walk’s own kind to the re-plan', async () => {
    const asked: WalkKind[] = [];
    for (const kind of ['lap', 'trip', 'walk'] as const) {
      const { walk, move } = walkerThatCanPlan(at(1, 1), (_to, flag) => {
        asked.push(flag);
        return 'nowhere to go';
      });
      walk.start(ROUTE, at(1, 1), { kind });
      await vi.advanceTimersByTimeAsync(50);
      walk.onCharacter(fighting(1, 1));
      move(at(1, 9));
      walk.onCharacter(at(1, 9));
      await vi.advanceTimersByTimeAsync(50);
      walk.dispose();
    }
    expect(asked).toEqual(['lap', 'trip', 'walk']);
  });

  /* Chased into the destination, or the last step's answer arrived among the
     combat lines. The journey is over, and it ended the way it was asked for. */
  it('arrives when the fight ends in the room the route was heading for', async () => {
    const { walk, move } = walkerThatCanPlan(at(1, 1), () => ({
      cost: 0,
      blocked: false,
      steps: []
    }));
    walk.start(ROUTE, at(1, 1));
    await vi.advanceTimersByTimeAsync(50);
    notices.length = 0;

    walk.onCharacter(fighting(1, 1));
    move(at(1, 3));
    walk.onCharacter(at(1, 3));

    expect(walk.progress.status).toBe('arrived');
    expect(notices).toContain(t('automation.walk.arrived', { stepName: 'Third Room' }));
    walk.dispose();
  });

  /*
   * The duplicate-move bug in `start` wearing a different hat: the room on the
   * books is the one being left, so a plan made from it would begin with the
   * move already on the wire, sent a second time. Measured 2026-08-30 — it
   * cost a loop two real corridors and then its life.
   */
  it('will not plan across a move the server has not answered', async () => {
    let inFlight = 0;
    const asked: string[] = [];
    let current = at(1, 1);
    const walk = new Walker(config, queue, {
      willFight: () => true,
      notice: (m) => notices.push(m),
      stateNow: () => current,
      pendingMoves: () => inFlight,
      replan: (to) => {
        asked.push(to);
        return ROUTE;
      }
    });
    walk.start(ROUTE, at(1, 1));
    await vi.advanceTimersByTimeAsync(50);

    walk.onCharacter(fighting(1, 1));
    sent.length = 0;
    // The step the fight interrupted is still on the wire, so the room on the
    // books is the one being left.
    inFlight = 1;
    current = at(1, 2);
    walk.onCharacter(at(1, 2));
    await vi.advanceTimersByTimeAsync(1_600);

    expect(asked).toEqual([]);
    expect(moves(sent)).toEqual([]);
    expect(walk.progress.hold).toBe('fight');
    walk.dispose();
  });

  /*
   * And it is bounded. A route reporting `1/2` that will never move again is
   * the lie stopping exists to avoid, so the wait for a position gets the same
   * patience a step does and then gives up saying so.
   */
  it('gives up after the step timeout when it never learns where it is', async () => {
    let inFlight = 0;
    let current = at(1, 1);
    const walk = new Walker(config, queue, {
      willFight: () => true,
      notice: (m) => notices.push(m),
      stateNow: () => current,
      pendingMoves: () => inFlight
    });
    walk.start(ROUTE, at(1, 1));
    await vi.advanceTimersByTimeAsync(50);

    walk.onCharacter(fighting(1, 1));
    // And the server never answers it — the one move stays on the books.
    inFlight = 1;
    current = at(1, 1);
    walk.onCharacter(at(1, 1));
    await vi.advanceTimersByTimeAsync(config.walk.stepTimeoutMs + 2_000);

    expect(walk.progress.status).toBe('stopped');
    /*
     * Named as what it is. `the client could not place the character` would
     * send whoever reads this an hour later to look at room resolution, when
     * the client knows exactly where it is and is waiting on a command the
     * server never answered.
     */
    expect(walk.progress.reason).toBe(t('automation.walk.reasonMoveUnanswered', { command: 'e' }));
    walk.dispose();
  });

  /*
   * A fight the client is still in has no clock on it — it ends when the
   * monster dies, when the character runs, or when the character does — so the
   * patience above must not start ticking until it is over. Otherwise a long
   * fight would abandon the route it was fought in the middle of.
   */
  it('does not spend that patience while the fight is still running', async () => {
    const { walk, move } = walkerThatCanPlan(at(1, 1));
    walk.start(ROUTE, at(1, 1));
    await vi.advanceTimersByTimeAsync(50);

    walk.onCharacter(fighting(1, 1));
    move(fighting(1, 1));
    await vi.advanceTimersByTimeAsync(config.walk.stepTimeoutMs * 3);
    expect(walk.progress.status).toBe('walking');

    sent.length = 0;
    move(at(1, 1));
    walk.onCharacter(at(1, 1));
    await vi.advanceTimersByTimeAsync(50);
    expect(moves(sent)).toEqual(['e']);
    walk.dispose();
  });

  /*
   * Something recorded as swinging is a fight whether or not the flag is up —
   * `CharacterTracker` files an attacker a round before `*Combat Engaged*` on
   * a monster that opened, and a step sent in that round walks the character
   * out of a fight `cancelQueued` cannot recall it from.
   */
  it('holds for a blow that has landed before the flag says so', () => {
    const { walk } = walkerThatCanPlan(at(1, 1));
    walk.start(ROUTE, at(1, 1));
    const swung = at(1, 1);
    swung.combat = { ...swung.combat, attackers: ['nasty giant rat'] };
    walk.onCharacter(swung);
    expect(walk.progress.hold).toBe('fight');
    walk.dispose();
  });

  /*
   * Found by review and reproduced: `onBlock`'s only guard was `status !==
   * 'walking'`, and a held walk *is* walking — so the door and hidden-exit
   * ladders answered a refusal that arrived mid-fight by putting `search e`
   * and `e` on the wire inside the round, which is the one thing the hold
   * exists to prevent and `cancelQueued` cannot recall.
   */
  it('runs no rung of the door ladder while it is holding for a fight', async () => {
    let current = at(1, 1);
    const walk = new Walker(
      { ...config, movement: { ...config.movement, openDoors: true, openTries: 1 } },
      queue,
      { willFight: () => true, notice: (m) => notices.push(m), stateNow: () => current }
    );
    walk.start(ROUTE, at(1, 1));
    await vi.advanceTimersByTimeAsync(50);
    expect(sent).toEqual(['e']);

    // A wanderer opens on the character before the step's answer lands.
    current = fighting(1, 1);
    walk.onCharacter(current);
    sent.length = 0;

    // And the door's refusal arrives in the middle of the round.
    walk.onBlock(block('direction-failed', { barrier: 'door' }));
    await vi.advanceTimersByTimeAsync(10_000);

    // `open e` and `e` again would both be movement commands inside the round.
    expect(sent).toEqual([]);
    expect(walk.progress.hold).toBe('fight');
    walk.dispose();
  });

  /* A death is the exception, and it is ahead of that guard: everything the
     walk would do next goes out from a temple it did not choose. */
  it('still ends on the death sentence while held', () => {
    const { walk } = walkerThatCanPlan(at(1, 1));
    walk.start(ROUTE, at(1, 1));
    walk.onCharacter(fighting(1, 1));
    walk.onBlock(block('user-dies'));
    expect(walk.progress.status).toBe('stopped');
    expect(walk.progress.reason).toBe(t('automation.walk.reasonDied'));
    walk.dispose();
  });

  /*
   * The bound, and why there is one at all: `automation.combat` and
   * `automation.safety.retreat` are both off by default, so on a stock
   * configuration nothing here kills the monster and nothing runs. Without it
   * an unattended character is beaten where it stands and the console — which
   * used to print `Walk stopped: a fight started` — says nothing at all.
   */
  it('gives up on a fight nothing in this client is ending', async () => {
    const { walk, move } = walkerThatCanPlan(at(1, 1));
    walk.start(ROUTE, at(1, 1));
    await vi.advanceTimersByTimeAsync(50);

    walk.onCharacter(fighting(1, 1));
    move(fighting(1, 1));
    await vi.advanceTimersByTimeAsync(TUNING.walk.fightHoldMs + 2_000);

    expect(walk.progress.status).toBe('stopped');
    expect(walk.progress.reason).toBe(t('automation.walk.reasonFightUnending'));
    expect(notices).toContain(
      t('automation.walk.stopped', { reason: t('automation.walk.reasonFightUnending') })
    );
    walk.dispose();
  });

  /*
   * `LoopRunner.noteEscaped`'s measurement, applied to the other walk that can
   * now outlive a fight: an escape leaves the character one room from what it
   * ran from, and the shortest path onward begins with the reverse of the move
   * that got away. The health hold catches a health-triggered escape; this is
   * the floor under `whenOutnumbered` and the PvP reaction, which fire at any
   * health.
   */
  it('does not walk straight back into the room it just ran from', async () => {
    const { walk, move } = walkerThatCanPlan(at(1, 1), () => ROUTE);
    walk.start(ROUTE, at(1, 1));
    await vi.advanceTimersByTimeAsync(50);

    walk.onCharacter(fighting(1, 1));
    walk.noteEscaped();
    sent.length = 0;
    move(at(1, 1));
    walk.onCharacter(at(1, 1));

    await vi.advanceTimersByTimeAsync(TUNING.loop.escapeSettleMs - 1_000);
    expect(moves(sent)).toEqual([]);
    expect(walk.progress.hold).toBe('fight');

    await vi.advanceTimersByTimeAsync(3_000);
    expect(moves(sent)).toEqual(['e']);
    walk.dispose();
  });

  /* A fight breaks stealth, and `start`'s `sn` is only sent once. */
  it('sneaks again before walking on, for a character configured to', async () => {
    let current = at(1, 1);
    const walk = new Walker({ ...config, movement: { ...config.movement, sneak: true } }, queue, {
      willFight: () => true,
      notice: (m) => notices.push(m),
      stateNow: () => current
    });
    walk.start(ROUTE, at(1, 1));
    await vi.advanceTimersByTimeAsync(50);
    walk.onBlock(block('user-sneak-initiate'));
    await vi.advanceTimersByTimeAsync(50);
    expect(sent).toEqual(['sn', 'e']);

    walk.onCharacter(fighting(1, 1));
    sent.length = 0;
    current = at(1, 1);
    walk.onCharacter(at(1, 1));
    await vi.advanceTimersByTimeAsync(50);
    walk.onBlock(block('user-sneak-initiate'));
    await vi.advanceTimersByTimeAsync(50);

    expect(sent).toEqual(['sn', 'e']);
    walk.dispose();
  });

  /*
   * A fight that starts while the `sn` is out holds the step even once the
   * `sn` is answered, and the fight's end asks for a fresh one: the fight
   * broke whatever the answer said.
   */
  it('holds the step for a fight that starts before the sneak is answered', async () => {
    let current = at(1, 1);
    const walk = new Walker({ ...config, movement: { ...config.movement, sneak: true } }, queue, {
      willFight: () => true,
      notice: (m) => notices.push(m),
      stateNow: () => current
    });
    walk.start(ROUTE, current);
    await vi.advanceTimersByTimeAsync(50);
    expect(sent).toEqual(['sn']);

    current = fighting(1, 1);
    walk.onCharacter(current);
    walk.onBlock(block('user-sneak-initiate'));
    await vi.advanceTimersByTimeAsync(50);
    expect(sent).toEqual(['sn']);

    current = at(1, 1);
    walk.onCharacter(current);
    await vi.advanceTimersByTimeAsync(50);
    expect(sent).toEqual(['sn', 'sn']);
    walk.onBlock(block('user-sneak-initiate'));
    await vi.advanceTimersByTimeAsync(50);
    expect(sent).toEqual(['sn', 'sn', 'e']);
    walk.dispose();
  });

  /* The player's journey has been dropped, and only the thing that replaced
     it would otherwise reach the console. */
  it('says so when something else takes the walker off a held route', async () => {
    const { walk } = walkerThatCanPlan(at(1, 1));
    walk.start(ROUTE, at(1, 1));
    await vi.advanceTimersByTimeAsync(50);
    walk.onCharacter(fighting(1, 1));
    notices.length = 0;

    // A `safe-haven` retreat, which is the caller this can happen from.
    walk.start(ROUTE, at(1, 1), { holdWhenHurt: false, resumeAfterFight: false });

    expect(notices).toContain(t('automation.walk.superseded', { destination: 'Third Room' }));
    walk.dispose();
  });

  /*
   * The fight left the character under the floor it may travel at, so the
   * health hold takes over from the fight hold rather than the route marching
   * off at whatever the fight left it on. Two holds, one after the other,
   * handed over in `carryOn`.
   */
  it('hands over to the health hold when the fight left it too hurt to travel', async () => {
    const hurt = at(1, 1);
    hurt.vitals = { ...hurt.vitals, hp: 20, hpMax: 100 };
    let current: CharacterState = at(1, 1);
    const walk = new Walker(
      { ...config, health: { ...config.health, restBelow: 0.5, restTo: 0 } },
      queue,
      { willFight: () => true, notice: (m) => notices.push(m), stateNow: () => current }
    );
    walk.start(ROUTE, at(1, 1));
    await vi.advanceTimersByTimeAsync(50);

    walk.onCharacter({ ...hurt, inCombat: true });
    sent.length = 0;
    current = hurt;
    walk.onCharacter(hurt);
    await vi.advanceTimersByTimeAsync(50);

    expect(walk.progress.hold).toBe('health');
    expect(moves(sent)).toEqual([]);
    walk.dispose();
  });
});

/*
 * Conditions as waits — MegaMUD's `IgnoreBlind` / `IgnorePoison` defaults,
 * which wait the condition out before the script goes on. A blind character
 * cannot read the room it walks into; a held one is refused the step outright.
 * On the health hold's own terms: a hold, not an ending, re-asked on the beat.
 */
describe('waiting out a condition', () => {
  const afflicted = (over: Partial<Afflictions>): CharacterState => {
    const state = at(1, 1);
    state.afflictions = { ...NO_AFFLICTIONS, ...over };
    return state;
  };
  const walkerWith = (movement: Partial<MovementConfig>, events: Partial<WalkerEvents> = {}) => {
    let current = at(1, 1);
    const walk = new Walker({ ...config, movement: { ...config.movement, ...movement } }, queue, {
      notice: (m) => notices.push(m),
      stateNow: () => current,
      ...events
    });
    return {
      walk,
      become: (state: CharacterState) => {
        current = state;
      }
    };
  };

  it('holds the step while blind, and walks on when sight returns', async () => {
    const { walk, become } = walkerWith({});
    expect(walk.start(ROUTE, afflicted({ blind: 'yes' }))).toBeNull();
    await vi.advanceTimersByTimeAsync(50);
    expect(sent).toEqual([]);
    expect(walk.progress.status).toBe('walking');
    expect(walk.progress.hold).toBe('blind');
    expect(notices).toContain(t('automation.walk.holdingBlind'));
    become(afflicted({ blind: 'no' }));
    await vi.advanceTimersByTimeAsync(DEFAULT_INTERNAL.tuning.walk.holdMs + 600);
    expect(walk.progress.hold).toBeNull();
    expect(sent).toHaveLength(1);
    expect(notices).toContain(t('automation.walk.afflictionResumed'));
    walk.dispose();
  });

  it('walks on blind when told to', async () => {
    const { walk } = walkerWith({ walkWhileBlind: true });
    expect(walk.start(ROUTE, afflicted({ blind: 'yes' }))).toBeNull();
    await vi.advanceTimersByTimeAsync(600);
    expect(sent).toHaveLength(1);
    expect(walk.progress.hold).toBeNull();
    walk.dispose();
  });

  /*
   * Confusion, MegaMUD's `IgnoreConfusion` (todo 809): each command a confused
   * character sends may be thrown away before the server reads it, so a step
   * is a gamble the walk would spend and send again.
   */
  it('holds the step while confused, says so, and walks on when it clears', async () => {
    const { walk, become } = walkerWith({});
    expect(walk.start(ROUTE, afflicted({ confused: 'yes' }))).toBeNull();
    await vi.advanceTimersByTimeAsync(50);
    expect(sent).toEqual([]);
    expect(walk.progress.status).toBe('walking');
    expect(walk.progress.hold).toBe('confused');
    expect(notices).toContain(t('automation.walk.holdingConfused'));
    become(afflicted({ confused: 'no' }));
    await vi.advanceTimersByTimeAsync(DEFAULT_INTERNAL.tuning.walk.holdMs + 600);
    expect(walk.progress.hold).toBeNull();
    expect(sent).toHaveLength(1);
    expect(notices).toContain(t('automation.walk.afflictionResumed'));
    walk.dispose();
  });

  it('walks on confused when told to', async () => {
    const { walk } = walkerWith({ walkWhileConfused: true });
    expect(walk.start(ROUTE, afflicted({ confused: 'yes' }))).toBeNull();
    await vi.advanceTimersByTimeAsync(600);
    expect(sent).toHaveLength(1);
    expect(walk.progress.hold).toBeNull();
    walk.dispose();
  });

  /* No switch for paralysis: a step while held is a command spent to be refused. */
  it('always waits while held, whatever the switches say', async () => {
    const { walk } = walkerWith({
      walkWhileBlind: true,
      walkWhilePoisoned: true,
      walkWhileConfused: true
    });
    expect(walk.start(ROUTE, afflicted({ held: 'yes' }))).toBeNull();
    await vi.advanceTimersByTimeAsync(600);
    expect(sent).toEqual([]);
    expect(walk.progress.hold).toBe('held');
    walk.dispose();
  });

  /*
   * Fear (todo 66): each spell tick may shove the character through a random
   * exit, so the route waits it out, follows the shove as a room nothing of
   * the route's answered, and plans on from there once the fear wears off.
   */
  it('waits while afraid, follows a shove, and plans on from it when the fear ends', async () => {
    const asked: string[] = [];
    const { walk, become } = walkerWith(
      { walkWhileBlind: true, walkWhilePoisoned: true, walkWhileConfused: true },
      {
        replan: (to) => {
          asked.push(to);
          return ROUTE;
        }
      }
    );
    become(afflicted({ afraid: 'yes' }));
    expect(walk.start(ROUTE, afflicted({ afraid: 'yes' }))).toBeNull();
    await vi.advanceTimersByTimeAsync(600);
    expect(sent).toEqual([]);
    expect(walk.progress.hold).toBe('afraid');
    expect(notices).toContain(t('automation.walk.holdingAfraid'));

    const shoved = afflicted({ afraid: 'yes' });
    shoved.room = { ...shoved.room, map: 9, number: 9, name: 'Elsewhere' };
    become(shoved);
    walk.onCharacter(shoved);
    expect(asked).toEqual([ROUTE.steps.at(-1)?.to]);
    expect(walk.progress.status).toBe('walking');
    expect(sent).toEqual([]);

    const calm = afflicted({ afraid: 'no' });
    calm.room = shoved.room;
    become(calm);
    await vi.advanceTimersByTimeAsync(DEFAULT_INTERNAL.tuning.walk.holdMs + 600);
    expect(walk.progress.hold).toBeNull();
    expect(sent).toHaveLength(1);
    walk.dispose();
  });

  /*
   * Reported live 2026-09-11: `ne`, answered with `You are flat on your back!`
   * and nothing else, and eight seconds later *Walk stopped: nothing came back
   * after ne*. The client knew exactly where the character was standing the
   * whole time — the server had refused the step, not lost it — so there was
   * nothing to replan and nobody to ask.
   *
   * The realm names most of these holds and `CharacterTracker` sets the flag
   * for those (the two tests above are that path). This is the other half: a
   * spell whose row this realm does not mark, or does not carry at all. All
   * the walk has then is the *sequence* — a step, an onset, silence — and
   * `CheckForHoldPerson` is the only thing on the server that writes it.
   */
  it('holds a step an onset answered, instead of giving up on the journey', async () => {
    const { walk } = walkerWith({});
    expect(walk.start(ROUTE, afflicted({}))).toBeNull();
    await vi.advanceTimersByTimeAsync(50);
    expect(moves(sent)).toEqual(['e']);

    walk.onBlock(block('spell-onset', { spells: 'knockdown' }));
    // Past the nudge and the whole step deadline, which used to stop the walk.
    await vi.advanceTimersByTimeAsync(TUNING.walk.nudgeAfterMs + config.walk.stepTimeoutMs + 100);
    expect(walk.progress.status).toBe('walking');
    expect(walk.progress.hold).toBe('held');
    expect(walk.progress.reason).toBeNull();
    // And nothing more went out for it: a hold is a wait, not a retry loop.
    expect(moves(sent)).toEqual(['e']);
    walk.dispose();
  });

  /*
   * Soul, OCI 2026-12-27: engulfed on the step out of 7/287. Where the realm
   * says the onset holds, the character's flag says when it ends, and the
   * refused step goes again then rather than when the sequence's window runs out.
   */
  it('sends the refused step again the moment a hold the realm names ends', async () => {
    const { walk } = walkerWith({}, { spellsHold: () => true });
    expect(walk.start(ROUTE, afflicted({}))).toBeNull();
    await vi.advanceTimersByTimeAsync(50);
    expect(moves(sent)).toEqual(['e']);

    walk.onBlock(block('spell-onset', { spells: 'engulfs' }));
    walk.onCharacter(afflicted({ held: 'yes' }));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(moves(sent)).toEqual(['e']);

    walk.onCharacter(afflicted({ held: 'no' }));
    await vi.advanceTimersByTimeAsync(50);
    expect(moves(sent)).toEqual(['e', 'e']);
    expect(notices).toContain(t('automation.walk.stepAgainFreed', { command: 'e' }));
    // Once for the one ending: the step out is a new attempt.
    walk.onCharacter(afflicted({ held: 'no' }));
    await vi.advanceTimersByTimeAsync(50);
    expect(moves(sent)).toEqual(['e', 'e']);
    walk.dispose();
  });

  /*
   * Soul, MajorBBS 2027-01-01 05:37:12: a small undead priest's hold person
   * swallowed the `n` of a run on the Great Pyramid's first floor. The server's
   * `Your legs are paralyzed!` is no spell's onset, so Yang's cure sent nothing
   * and the walk stopped eight seconds later.
   */
  it('sends the step again when `Your legs are paralyzed!` swallowed it and a cure ends it', async () => {
    const { walk } = walkerWith({}, { willFight: () => false });
    expect(walk.start(ROUTE, afflicted({}))).toBeNull();
    await vi.advanceTimersByTimeAsync(50);
    expect(moves(sent)).toEqual(['e']);

    walk.onBlock(block('user-held', {}));
    walk.onCharacter({ ...afflicted({ held: 'yes' }), inCombat: true });
    // `You can't seem to move anywhere!` answering the same step changes no state.
    walk.onBlock(block('user-held', {}));
    await vi.advanceTimersByTimeAsync(2_000);
    expect(moves(sent)).toEqual(['e']);

    walk.onCharacter({ ...afflicted({ held: 'no' }), inCombat: true });
    await vi.advanceTimersByTimeAsync(50);
    expect(moves(sent)).toEqual(['e', 'e']);
    expect(walk.progress.status).toBe('walking');
    walk.dispose();
  });

  it('goes on at once after a fight waited out while paralyzed, once cured', async () => {
    const { walk, become } = walkerWith({}, { willFight: () => true });
    expect(walk.start(ROUTE, afflicted({}))).toBeNull();
    await vi.advanceTimersByTimeAsync(50);

    walk.onBlock(block('user-held', {}));
    const fighting = { ...afflicted({ held: 'yes' }), inCombat: true };
    become(fighting);
    walk.onCharacter(fighting);
    expect(walk.progress.hold).toBe('fight');

    const over = afflicted({ held: 'no' });
    become(over);
    walk.onCharacter(over);
    await vi.advanceTimersByTimeAsync(50);
    expect(walk.progress.hold).toBeNull();
    expect(moves(sent)).toEqual(['e', 'e']);
    walk.dispose();
  });

  // `You feel unlucky!` is five spells and one of them holds: never held, nothing ended.
  it('leaves the step alone where an onset was read and no hold ever was', async () => {
    const { walk } = walkerWith({}, { spellsHold: () => true });
    expect(walk.start(ROUTE, afflicted({ held: 'no' }))).toBeNull();
    await vi.advanceTimersByTimeAsync(50);
    walk.onBlock(block('spell-onset', { spells: 'wrathful curse' }));
    walk.onCharacter(afflicted({ held: 'no' }));
    await vi.advanceTimersByTimeAsync(50);
    expect(moves(sent)).toEqual(['e']);
    walk.dispose();
  });

  it('reads a landing that ends the hold as the step answered, never sent again', async () => {
    const { walk } = walkerWith({}, { spellsHold: () => true });
    expect(walk.start(ROUTE, afflicted({}))).toBeNull();
    await vi.advanceTimersByTimeAsync(50);
    walk.onBlock(block('spell-onset', { spells: 'engulfs' }));
    walk.onCharacter(afflicted({ held: 'yes' }));
    const landed = at(1, 2);
    landed.afflictions = { ...NO_AFFLICTIONS, held: 'no' };
    walk.onCharacter(landed);
    await vi.advanceTimersByTimeAsync(50);
    expect(moves(sent)).toEqual(['e', 'e']);
    expect(walk.progress.done).toBe(1);
    expect(notices).not.toContain(t('automation.walk.stepAgainFreed', { command: 'e' }));
    walk.dispose();
  });

  /*
   * The third word of that sequence is *silence*, and a room is its opposite.
   * Live 2026-09-12: the client's own `c prev` landed `You feel safe from
   * evil!` seven milliseconds behind a step, the step's room arrived 1.7s
   * later, and the onset — armed by the sentence, cleared by no answer — was
   * read as the *next* step went out: *Held fast* for half a minute, for a
   * spell whose row holds nothing.
   */
  it('lets an onset go once the step it followed lands', async () => {
    const { walk } = walkerWith({});
    expect(walk.start(ROUTE, afflicted({}))).toBeNull();
    await vi.advanceTimersByTimeAsync(50);
    expect(moves(sent)).toEqual(['e']);

    walk.onBlock(block('spell-onset', { spells: 'holy aura|protection from evil' }));
    // The room answers the step: the sequence was step, onset, *room*.
    walk.onCharacter(at(1, 2));
    await vi.advanceTimersByTimeAsync(50);
    expect(walk.progress.hold).toBeNull();
    expect(notices).not.toContain(t('automation.walk.holdingHeld'));
    expect(moves(sent)).toEqual(['e', 'e']);

    // And what the onset armed went with the landing: the second step's
    // silence is the server's, stopped as such, not a hold inherited from it.
    await vi.advanceTimersByTimeAsync(TUNING.walk.nudgeAfterMs + config.walk.stepTimeoutMs + 100);
    expect(walk.progress.status).toBe('stopped');
    expect(walk.progress.hold).toBeNull();
    expect(walk.progress.reason).toBe(t('automation.walk.reasonTimeout', { command: 'e' }));
    walk.dispose();
  });

  /*
   * And where the realm *can* say, it is asked, and a `false` is a blessing
   * landing rather than a refusal: the sentence stays the tracker's to judge
   * (`heldByOnset`), and a step that then goes silent is stopped as silence,
   * loudly, as it was before the hold existed. The two knockdown tests above
   * are the `null` case — a realm with nothing to say — and stand.
   */
  it('does not read an onset the realm calls harmless as a refusal', async () => {
    const asked: string[][] = [];
    const { walk } = walkerWith(
      {},
      {
        spellsHold: (spells) => {
          asked.push([...spells]);
          return false;
        }
      }
    );
    expect(walk.start(ROUTE, afflicted({}))).toBeNull();
    await vi.advanceTimersByTimeAsync(50);
    walk.onBlock(block('spell-onset', { spells: 'holy aura|protection from evil' }));
    expect(asked).toEqual([['holy aura', 'protection from evil']]);

    await vi.advanceTimersByTimeAsync(TUNING.walk.nudgeAfterMs + config.walk.stepTimeoutMs + 100);
    expect(walk.progress.status).toBe('stopped');
    expect(walk.progress.hold).toBeNull();
    expect(walk.progress.reason).toBe(t('automation.walk.reasonTimeout', { command: 'e' }));
    walk.dispose();
  });

  /*
   * The bound, and it asks rather than gives up — `tuning.walk.heldFallbackMs`.
   * A realm may ship a hold whose wear-off no table here pairs, and a flag
   * with no ending would stand the route still for the evening. One step
   * settles it: the server walks the character or refuses it again.
   */
  it('spends one step to find out whether a hold it cannot read is over', async () => {
    const { walk } = walkerWith({});
    expect(walk.start(ROUTE, afflicted({}))).toBeNull();
    await vi.advanceTimersByTimeAsync(50);
    walk.onBlock(block('spell-onset', { spells: 'knockdown' }));
    await vi.advanceTimersByTimeAsync(TUNING.walk.nudgeAfterMs + config.walk.stepTimeoutMs + 100);
    expect(walk.progress.hold).toBe('held');

    await vi.advanceTimersByTimeAsync(TUNING.walk.heldFallbackMs + TUNING.walk.holdMs);
    expect(moves(sent)).toEqual(['e', 'e']);
    expect(walk.progress.hold).toBeNull();
    walk.dispose();
  });

  /*
   * The same bound on the stated flag, which is the case a cure never comes
   * for. Silent both ways: the condition has not passed, and saying it had
   * would be a claim nothing on the wire has made.
   */
  it('asks again on a stated hold nothing ever ends, without saying it passed', async () => {
    const { walk, become } = walkerWith({});
    // The beat re-asks against `stateNow`, so the flag has to still be up
    // there: this is the hold nothing ever ends, not one that quietly does.
    become(afflicted({ held: 'yes' }));
    expect(walk.start(ROUTE, afflicted({ held: 'yes' }))).toBeNull();
    await vi.advanceTimersByTimeAsync(600);
    expect(sent).toEqual([]);
    expect(walk.progress.hold).toBe('held');

    await vi.advanceTimersByTimeAsync(TUNING.walk.heldFallbackMs + TUNING.walk.holdMs);
    expect(moves(sent)).toEqual(['e']);
    expect(notices).not.toContain(t('automation.walk.afflictionResumed'));
    walk.dispose();
  });

  /*
   * A run waiting a condition out fights (`CombatWhileHeld`), and the walk
   * waits that fight out. The step that asks again is owed from the moment the
   * window ran out: the fight's beats must not each start the window again, or
   * a poison whose wear-off went unread holds the run for as long as monsters
   * keep coming.
   */
  it('sends the step that asks again as soon as a fight met at the end of the window is over', async () => {
    const { walk, become } = walkerWith({}, { willFight: () => true });
    become(afflicted({ poisoned: 'yes' }));
    expect(walk.start(ROUTE, afflicted({ poisoned: 'yes' }))).toBeNull();
    await vi.advanceTimersByTimeAsync(TUNING.walk.heldFallbackMs - TUNING.walk.holdMs);
    expect(walk.progress.hold).toBe('poisoned');

    become({ ...afflicted({ poisoned: 'yes' }), inCombat: true });
    await vi.advanceTimersByTimeAsync(3 * TUNING.walk.holdMs);
    // Positive control: the window ran out and the fight has the walk now.
    expect(walk.progress.hold).toBe('fight');
    expect(sent).toEqual([]);

    become(afflicted({ poisoned: 'yes' }));
    walk.onCharacter(afflicted({ poisoned: 'yes' }));
    // Well inside a fresh window, which a window started again would still be holding in.
    await vi.advanceTimersByTimeAsync(TUNING.walk.heldFallbackMs / 3);
    expect(moves(sent)).toEqual(['e']);
    walk.dispose();
  });

  /* Unknown is not yes: nobody having said the character is blind is not a reason to stand still. */
  it('does not hold on a condition nobody has stated', async () => {
    const { walk } = walkerWith({});
    expect(walk.start(ROUTE, afflicted({}))).toBeNull();
    await vi.advanceTimersByTimeAsync(600);
    expect(sent).toHaveLength(1);
    walk.dispose();
  });
});

/*
 * Resting before a trap (todo 01, 2026-09-10). A trap is the one gate on a
 * route that is walked into and taken, and the walk was taking it at whatever
 * health it happened to have: `restBelow` stops a walk at a share of the bar,
 * and a 36-damage trap does not care what the bar is. The floor slides with
 * the trap — its damage plus the share of maximum `restBeforeTraps` keeps after
 * it, or the share the router priced the lair beyond at, whichever is more —
 * and `Recovery` reads the figure off `restingFor` and sits the character down
 * to it.
 */
describe('resting before a trap', () => {
  const trapped = (over: Partial<RouteStep> = {}): Route => ({
    cost: 2,
    blocked: false,
    steps: [
      {
        ...ROUTE.steps[0]!,
        requirement: { kind: 'trap', raw: 'Trap, 36 damage', damage: 36 },
        ...over
      },
      ROUTE.steps[1]!
    ]
  });

  /** A 165-point character standing in 1/1 at `hp`. */
  const withHp = (hp: number | null, hpMax: number | null = 165): CharacterState => {
    const state = at(1, 1);
    state.vitals = { ...state.vitals, hp, hpMax };
    return state;
  };

  const walkerKeeping = (share: number): { walk: Walker; heal: (hp: number) => void } => {
    let current = withHp(165);
    const walk = new Walker(
      { ...config, health: { ...config.health, restBelow: 0, restBeforeTraps: share } },
      queue,
      { notice: (m) => notices.push(m), stateNow: () => current }
    );
    return {
      walk,
      heal: (hp) => {
        current = withHp(hp);
      }
    };
  };

  it('holds the step at 100 of 165 before a 36-damage trap, wanting 110', async () => {
    const { walk } = walkerKeeping(0.45);
    expect(walk.start(trapped(), withHp(100))).toBeNull();
    await vi.advanceTimersByTimeAsync(50);
    expect(sent).toEqual([]);
    expect(walk.progress.hold).toBe('trap');
    // 36 + 0.45 × 165 = 110.25, rounded up: the figure `Recovery` rests to.
    expect(walk.restingFor).toBe(111);
    expect(notices).toContain(
      t('automation.walk.trapHolding', {
        stepName: 'Second Room',
        damage: 36,
        needed: 111,
        hp: 100
      })
    );
    walk.dispose();
  });

  it('walks on once health reaches the figure, and says so', async () => {
    const { walk, heal } = walkerKeeping(0.45);
    walk.start(trapped(), withHp(100));
    heal(111);
    await vi.advanceTimersByTimeAsync(DEFAULT_INTERNAL.tuning.walk.holdMs + 50);
    expect(sent).toEqual(['e']);
    expect(walk.progress.hold).toBeNull();
    expect(walk.restingFor).toBeNull();
    expect(notices).toContain(t('automation.walk.trapResumed', { stepName: 'Second Room' }));
    walk.dispose();
  });

  it('walks straight through at the figure', async () => {
    const { walk } = walkerKeeping(0.45);
    walk.start(trapped(), withHp(111));
    await vi.advanceTimersByTimeAsync(50);
    expect(sent).toEqual(['e']);
    walk.dispose();
  });

  /* A trap into a lair is a fight fought on what the trap left: the lair's
     own share is kept where it is the larger. */
  it('keeps the lair’s share beyond the trap where that is more', async () => {
    const { walk } = walkerKeeping(0.45);
    walk.start(trapped({ danger: 0.6, lairDamage: 99 }), withHp(120));
    await vi.advanceTimersByTimeAsync(50);
    // 36 + 99: the lair's figure in points, never its share of a bar read at
    // planning time.
    expect(walk.restingFor).toBe(135);
    walk.dispose();
  });

  it('caps the figure at the maximum for a trap the bar cannot cover', async () => {
    const { walk } = walkerKeeping(0.45);
    walk.start(
      trapped({ requirement: { kind: 'trap', raw: 'Trap, 400 damage', damage: 400 } }),
      withHp(160)
    );
    await vi.advanceTimersByTimeAsync(50);
    expect(walk.restingFor).toBe(165);
    walk.dispose();
  });

  it('does not hold at all when the share is 0', async () => {
    const { walk } = walkerKeeping(0);
    walk.start(trapped(), withHp(10));
    await vi.advanceTimersByTimeAsync(50);
    expect(sent).toEqual(['e']);
    walk.dispose();
  });

  /* Unknown is not low: a trap the realm gives no figure for, and a bar nobody
     has read, both hold nothing rather than holding for ever. */
  it('does not hold on a trap with no stated damage, nor without a maximum', async () => {
    const { walk } = walkerKeeping(0.45);
    walk.start(trapped({ requirement: { kind: 'trap', raw: 'Trap' } }), withHp(10));
    await vi.advanceTimersByTimeAsync(50);
    expect(sent).toEqual(['e']);
    walk.stop('done', true);
    setSent([]);
    walk.start(trapped(), withHp(10, null));
    await vi.advanceTimersByTimeAsync(50);
    expect(sent).toEqual(['e']);
    walk.dispose();
  });

  it('does not hold a step with no trap on it', async () => {
    const { walk } = walkerKeeping(0.45);
    walk.start(ROUTE, withHp(10));
    await vi.advanceTimersByTimeAsync(50);
    expect(sent).toEqual(['e']);
    walk.dispose();
  });
});

describe('a step that hands the character to a draw', () => {
  const LANDING = { spell: 596, name: 'asylum', map: 9, low: 10, high: 12 };

  /**
   * One step west that scatters, with the destination it is expected to reach.
   *
   * The requirement is what makes it two room blocks rather than one — see
   * `movesTwice` — so it is on the step exactly as the router puts it there.
   */
  const drawn = (moves: number): Route => ({
    cost: 1 + moves,
    blocked: false,
    steps: [
      {
        from: '1/1',
        to: '9/99',
        direction: 'w',
        command: 'w',
        requirement: {
          kind: 'cast',
          raw: 'Cast: pre-0, post-596',
          castPost: 596,
          spellEffect: 'scatters',
          landing: LANDING
        },
        name: "Old Man's Cell",
        dark: false,
        scatter: { landing: LANDING, rooms: 3, moves }
      }
    ]
  });

  /*
   * **The first block is the room the exit table names, and acting on it is
   * the bug.** `CastExit.TryMoveThroughExit` describes that room and then
   * casts, so the character is in it for no time at all; the walk has to wait
   * for the second block, which is where the spell actually put them.
   */
  it('waits out the first of the two blocks a cast exit prints', async () => {
    const asked: string[] = [];
    let inFlight = 0;
    let where = at(1, 1);
    const walk = new Walker(config, queue, {
      notice: (m) => notices.push(m),
      stateNow: () => where,
      pendingMoves: () => inFlight,
      replan: (to) => {
        asked.push(to);
        return { steps: [], cost: 0, blocked: true, reason: 'no' };
      }
    });
    walk.start(drawn(4), at(1, 1));
    await vi.advanceTimersByTimeAsync(50);
    expect(moves(sent)).toEqual(['w']);

    // The table's room, with the teleport's own block still on the wire.
    inFlight = 1;
    where = at(9, 10);
    walk.onCharacter(at(9, 10));
    await vi.advanceTimersByTimeAsync(50);
    expect(asked).toEqual([]);
    expect(walk.progress.status).toBe('walking');
    walk.dispose();
  });

  /*
   * The realm put the character somewhere the plan never named, which on a
   * scatter step is the step *working*. The wrong-room guard would read it as
   * the route desynchronising and stop the journey; instead the way on is
   * planned from where the character actually is, which is the only thing the
   * client can do after a draw and exactly what a player does.
   */
  it('plans again from wherever it landed instead of stopping', async () => {
    const asked: string[] = [];
    const onward: Route = {
      cost: 1,
      blocked: false,
      steps: [
        {
          from: '9/11',
          to: '9/99',
          direction: 'n',
          command: 'n',
          name: "Old Man's Cell",
          requirement: null,
          dark: false
        }
      ]
    };
    let inFlight = 0;
    const walk = new Walker(config, queue, {
      notice: (m) => notices.push(m),
      stateNow: () => at(9, 11),
      pendingMoves: () => inFlight,
      replan: (to) => {
        asked.push(to);
        return onward;
      }
    });
    walk.start(drawn(4), at(1, 1));
    await vi.advanceTimersByTimeAsync(50);

    inFlight = 1;
    walk.onCharacter(at(9, 10));
    await vi.advanceTimersByTimeAsync(10);
    // Not 9/10, which is the only room the plan could ever have named.
    inFlight = 0;
    walk.onCharacter(at(9, 11));
    await vi.advanceTimersByTimeAsync(50);

    expect(asked).toEqual(['9/99']);
    expect(walk.progress.status).toBe('walking');
    expect(moves(sent)).toEqual(['w', 'n']);
    expect(notices).toContain(
      t('automation.walk.scattered', { spellName: LANDING.name, roomName: '9/11' })
    );
    walk.dispose();
  });

  /*
   * And one time in three the draw lands on the room the walk was for, which
   * is an arrival and not a replan — `RouteStep.to` on a scatter step is the
   * destination, so the ordinary path already handles it.
   */
  it('arrives when the draw lands on the destination', async () => {
    let planned = 0;
    let inFlight = 0;
    const walk = new Walker(config, queue, {
      notice: (m) => notices.push(m),
      stateNow: () => at(9, 99),
      pendingMoves: () => inFlight,
      replan: () => {
        planned += 1;
        return 'should not be asked';
      }
    });
    walk.start(drawn(4), at(1, 1));
    await vi.advanceTimersByTimeAsync(50);
    inFlight = 1;
    walk.onCharacter(at(9, 10));
    await vi.advanceTimersByTimeAsync(10);
    inFlight = 0;
    walk.onCharacter(at(9, 99));
    await vi.advanceTimersByTimeAsync(50);

    expect(planned).toBe(0);
    expect(walk.progress.status).toBe('arrived');
    walk.dispose();
  });

  /*
   * *Stop before entering* past a draw: the Necromancer's way is `jump west`
   * off the Bridge, so the way planned from the landing is the one cut (Rayzor
   * on OCI, 2026-12-28). A reconnect is owed the destination and the room too.
   */
  it('takes the draw, then stops in the room before the destination', async () => {
    let inFlight = 0;
    let here = at(1, 1);
    const walk = new Walker(config, queue, {
      notice: (m) => notices.push(m),
      stateNow: () => here,
      pendingMoves: () => inFlight,
      replan: () => ({
        cost: 2,
        blocked: false,
        steps: [stepOf(11, 98, 'n'), stepOf(98, 99, 'n')].map((step) => ({
          ...step,
          from: step.from.replace('1/', '9/') as RouteStep['from'],
          to: step.to.replace('1/', '9/') as RouteStep['to']
        }))
      })
    });
    walk.start(stoppedBefore(drawn(4)), at(1, 1));
    await vi.advanceTimersByTimeAsync(50);
    expect(moves(sent)).toEqual(['w']);
    expect(walk.journey).toMatchObject({ to: '9/99', stopsBefore: '9/99' });

    inFlight = 1;
    walk.onCharacter(at(9, 10));
    await vi.advanceTimersByTimeAsync(10);
    inFlight = 0;
    here = at(9, 11);
    walk.onCharacter(here);
    await vi.advanceTimersByTimeAsync(50);
    expect(moves(sent)).toEqual(['w', 'n']);
    // Bound for the room before from here on, which Play and the arrival's alert read.
    expect(walk.journey).toMatchObject({ to: '9/98', stopsBefore: '9/99' });

    here = at(9, 98);
    walk.onCharacter(here);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(walk.progress).toMatchObject({ status: 'arrived', stoppedShort: true });
    expect(moves(sent)).toEqual(['w', 'n']);
    walk.dispose();
  });

  /*
   * **Asking is only half of it; the client has to wait for the answer.**
   *
   * Measured on the wire 2026-09-14: the walk asked, said so, and the very
   * next status line fell through to *I can no longer tell which room you are
   * in* and stopped the journey — before `rm` had been answered. No signature
   * among the asylum's twenty-four landings is held by one room, so this is
   * every arrival there, not a corner.
   */
  it('waits for the rm it asked for rather than stopping on the next line', async () => {
    let asks = 0;
    let inFlight = 0;
    let where = at(null, null);
    const walk = new Walker(config, queue, {
      notice: (m) => notices.push(m),
      stateNow: () => where,
      pendingMoves: () => inFlight,
      locate: () => {
        asks += 1;
        return true;
      },
      replan: () => ({
        steps: [
          {
            from: '9/11',
            to: '9/99',
            direction: 'n',
            command: 'n',
            name: "Old Man's Cell",
            requirement: null,
            dark: false
          }
        ],
        cost: 1,
        blocked: false
      })
    });
    walk.start(drawn(4), at(1, 1));
    await vi.advanceTimersByTimeAsync(50);

    // The landing: named, but four of the draw's rooms share its signature.
    const lost = at(null, null, {
      room: { ...structuredClone(EMPTY_CHARACTER.room), ambiguous: 4 }
    });
    walk.onCharacter(lost);
    await vi.advanceTimersByTimeAsync(10);
    expect(asks).toBe(1);
    expect(walk.progress.status).toBe('walking');

    // A second status line before the answer used to stop the walk here.
    walk.onCharacter(lost);
    await vi.advanceTimersByTimeAsync(10);
    expect(asks).toBe(1);
    expect(walk.progress.status).toBe('walking');

    // And the answer arrives, so the journey carries on.
    where = at(9, 11);
    walk.onCharacter(at(9, 11));
    await vi.advanceTimersByTimeAsync(50);
    expect(walk.progress.status).toBe('walking');
    expect(moves(sent)).toEqual(['w', 'n']);
    walk.dispose();
  });

  /*
   * Stock MajorMUD has no `rm`, so the ask is a step that tells the rooms
   * apart (`PlacingStep`), and the room that step reaches can still be one of
   * several. Soul, 2026-11-27: the walk stopped in the Caves of Chaos and the
   * quest run asked twenty times without moving.
   */
  it('asks again from each room it steps into still unplaced, and waits past the deadline', async () => {
    let asks = 0;
    let where = at(null, null);
    const walk = new Walker(config, queue, {
      notice: (m) => notices.push(m),
      stateNow: () => where,
      pendingMoves: () => 0,
      locate: () => {
        asks += 1;
        return true;
      },
      replan: () => 'should not be asked'
    });
    walk.start(drawn(4), at(1, 1));
    await vi.advanceTimersByTimeAsync(50);
    const lost = (arrival: number): CharacterState =>
      at(null, null, {
        room: { ...structuredClone(EMPTY_CHARACTER.room), ambiguous: 2, arrival }
      });

    where = lost(1);
    walk.onCharacter(where);
    walk.onCharacter(where);
    expect(asks).toBe(1);
    // Most of the step's deadline goes by before the step's room comes back.
    await vi.advanceTimersByTimeAsync(config.walk.stepTimeoutMs - 500);
    where = lost(2);
    walk.onCharacter(where);
    expect(asks).toBe(2);
    await vi.advanceTimersByTimeAsync(config.walk.stepTimeoutMs);
    expect(walk.progress.status).toBe('walking');
    // The control: with no ask for a whole deadline, the walk gives up.
    await vi.advanceTimersByTimeAsync(config.walk.stepTimeoutMs * 2);
    expect(walk.progress.status).not.toBe('walking');
    walk.dispose();
  });

  /*
   * A draw that lands somewhere the destination cannot be reached from ends
   * the walk with the router's own reason. The realm can do this — the way out
   * of the Warped Asylum is one room of a hundred and eight — and a walk that
   * kept stepping would be sending directions from a room it has no plan for.
   */
  it('stops with the router\u2019s reason when the landing leads nowhere', async () => {
    let inFlight = 0;
    const walk = new Walker(config, queue, {
      notice: (m) => notices.push(m),
      stateNow: () => at(9, 12),
      pendingMoves: () => inFlight,
      replan: () => ({ steps: [], cost: 0, blocked: true, reason: 'No way there at all' })
    });
    walk.start(drawn(4), at(1, 1));
    await vi.advanceTimersByTimeAsync(50);
    inFlight = 1;
    walk.onCharacter(at(9, 10));
    await vi.advanceTimersByTimeAsync(10);
    inFlight = 0;
    walk.onCharacter(at(9, 12));
    await vi.advanceTimersByTimeAsync(50);

    expect(walk.progress.status).toBe('stopped');
    expect(walk.progress.reason).toBe('No way there at all');
    walk.dispose();
  });
});

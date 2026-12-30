import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { BlockType } from '../../../shared/blocks';
import { DEFAULT_INTERNAL } from '../../../shared/internal';

import { Expectations, lookTarget, type CommandContext } from '../expectations';

/*
 * The cluster lifted out of `CharacterTracker` on 2026-08-29. The tracker's
 * own tests feed the wire and pin what a room does with the queue; these ask
 * the memory directly — what a command leaves behind, and what consumes it.
 */
/*
 * A room with nothing in it: the look queue then keeps the player's own text,
 * which is what these cases are about. The tests that care about resolution
 * pass their own occupant.
 */
const inGame: CommandContext = {
  inGame: true,
  atMenu: false,
  casts: false,
  typedExit: () => null,
  occupantNamed: () => null
};
/** Not in the realm and nothing said which — a fresh socket, or a reconnect. */
const unknownPhase: CommandContext = {
  inGame: false,
  atMenu: false,
  casts: false,
  typedExit: () => null,
  occupantNamed: () => null
};
/** Standing at a menu, which the wire said: a menu answers with a menu. */
const atMenu: CommandContext = {
  inGame: false,
  atMenu: true,
  casts: false,
  typedExit: () => null,
  occupantNamed: () => null
};

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('the queue of moves', () => {
  it('holds moves and peeks in the order sent, and a room takes one', () => {
    const memory = new Expectations();
    memory.observeCommand('n', inGame);
    memory.observeCommand('look e', inGame);
    memory.observeCommand('sw', inGame);
    expect(memory.count).toBe(3);
    expect(memory.moves).toBe(2);
    expect(memory.head()).toMatchObject({ kind: 'move', direction: 'n', command: 'n' });
    expect(memory.shift()).toMatchObject({ kind: 'move', direction: 'n', command: 'n' });
    expect(memory.shift()).toMatchObject({ kind: 'peek', command: 'look e' });
    expect(memory.shift()).toMatchObject({ kind: 'move', direction: 'sw', command: 'sw' });
    expect(memory.shift()).toBeNull();
  });

  it('stops pretending past twelve unanswered directions', () => {
    const memory = new Expectations();
    for (let i = 0; i < 20; i += 1) memory.observeCommand('n', inGame);
    expect(memory.count).toBe(12);
  });

  it("takes the walker's hint for the exact command, once", () => {
    const memory = new Expectations();
    memory.hintMove('go manhole', 'd');
    memory.observeCommand('st', inGame);
    // An unrelated command does not eat the hint: it may be the step behind a
    // half-typed line.
    expect(memory.count).toBe(0);
    memory.observeCommand('Go Manhole', inGame);
    expect(memory.head()).toMatchObject({ kind: 'move', direction: 'd', command: 'go manhole' });
    memory.shift();
    memory.observeCommand('go manhole', inGame);
    expect(memory.count).toBe(0);
  });

  it('a typed direction supersedes a hint', () => {
    const memory = new Expectations();
    memory.hintMove('go manhole', 'd');
    memory.observeCommand('n', inGame);
    memory.shift();
    memory.observeCommand('go manhole', inGame);
    expect(memory.count).toBe(0);
  });

  it('asks the tracker whether a typed word is a way out, and queues the answer', () => {
    const memory = new Expectations();
    memory.observeCommand('portal', {
      inGame: true,
      atMenu: false,
      casts: false,
      typedExit: () => 'u',
      occupantNamed: () => null
    });
    expect(memory.head()).toMatchObject({ kind: 'move', direction: 'u', command: 'portal' });
  });

  it('a refused command takes back the move it queued, and only that one', () => {
    const memory = new Expectations();
    memory.hintMove('go manhole', 'd');
    memory.observeCommand('go manhole', inGame);
    memory.observeCommand('w', inGame);
    expect(memory.moves).toBe(2);

    // A refusal naming something else queued nothing and must take nothing.
    expect(memory.refused('exits')).toBe(false);
    expect(memory.moves).toBe(2);

    expect(memory.refused('go manhole')).toBe(true);
    expect(memory.head()).toMatchObject({ kind: 'move', direction: 'w', command: 'w' });
    expect(memory.moves).toBe(1);
  });

  it('a refusal answers the head, so a command sent twice loses only the second', () => {
    const memory = new Expectations();
    memory.hintMove('go manhole', 'd');
    memory.observeCommand('go manhole', inGame);
    memory.hintMove('go manhole', 'd');
    memory.observeCommand('go manhole', inGame);
    // The first was run and answered by a room; the second was said out loud.
    memory.shift();
    expect(memory.refused('go manhole')).toBe(true);
    expect(memory.count).toBe(0);
  });

  it('a refused look takes back its peek, and never a move', () => {
    const memory = new Expectations();
    memory.observeCommand('l s', inGame);
    memory.observeCommand('n', inGame);
    expect(memory.count).toBe(2);

    // `There are no exits to the south!` answers the look; the step behind it
    // is still waiting on its room.
    expect(memory.shiftPeekRefused()).toBe(true);
    expect(memory.head()).toMatchObject({ kind: 'move', direction: 'n' });

    // The same sentence from `lock n` queued nothing, and takes nothing.
    expect(memory.shiftPeekRefused()).toBe(false);
    expect(memory.moves).toBe(1);
  });

  it('a refused look skips a re-read whose room never came', () => {
    // A bare Enter cannot be refused, so one still queued ahead of the look is
    // one the server never answered — `shiftRefused`'s own reading.
    const memory = new Expectations();
    memory.noteReread(true);
    memory.observeCommand('l s', inGame);
    expect(memory.shiftPeekRefused()).toBe(true);
    expect(memory.count).toBe(0);
  });

  /*
   * `Exits.Move` calls `CheckForHoldPerson()` and returns before anybody
   * moves, printing the holding spell's own sentence — so a held step is
   * answered and no room is coming. But that sentence is printed when the
   * effect *lands* as well, where it refuses nothing at all, which is why
   * this takes a move and never whatever happens to be at the head.
   */
  it('a hold takes the step it refused, and only a step', () => {
    const memory = new Expectations();
    memory.observeCommand('ne', inGame);
    expect(memory.shiftHeldMove()).toBe(true);
    expect(memory.moves).toBe(0);

    // The effect landing mid-fight, with a look waiting on its own answer.
    const landing = new Expectations();
    landing.observeCommand('l s', inGame);
    expect(landing.shiftHeldMove()).toBe(false);
    expect(landing.count).toBe(1);
  });

  it('a hold skips a re-read whose room never came, as a refusal does', () => {
    const memory = new Expectations();
    memory.noteReread(true);
    memory.observeCommand('ne', inGame);
    expect(memory.shiftHeldMove()).toBe(true);
    expect(memory.count).toBe(0);
  });

  it('a refused command is never learned as a way through the realm', () => {
    const memory = new Expectations();
    memory.observeCommand('jump cliff', inGame);
    expect(memory.refused('jump cliff')).toBe(false);
    expect(memory.takeUnmodelled(true)).toBeNull();
  });
});

describe('the command that might be a text exit', () => {
  it('is remembered only in the realm, and answered only by a room nothing else was waiting for', () => {
    const memory = new Expectations();
    memory.observeCommand('enter manhole', atMenu);
    expect(memory.takeUnmodelled(true)).toBeNull();
    memory.observeCommand('enter manhole', inGame);
    expect(memory.takeUnmodelled(true)).toBe('enter manhole');
    // One slot, one room: taken means gone.
    expect(memory.takeUnmodelled(true)).toBeNull();
  });

  it('is not the answer when a direction is still queued ahead of it', () => {
    const memory = new Expectations();
    memory.observeCommand('enter manhole', inGame);
    memory.observeCommand('n', inGame);
    // The direction superseded it outright.
    expect(memory.takeUnmodelled(true)).toBeNull();
    const again = new Expectations();
    again.observeCommand('n', inGame);
    again.observeCommand('enter manhole', inGame);
    expect(again.count).toBe(1);
    // The room answers the direction, not the text.
    expect(again.takeUnmodelled(true)).toBeNull();
  });

  it('is never a command the table models', () => {
    const memory = new Expectations();
    memory.observeCommand('l', inGame);
    expect(memory.takeUnmodelled(true)).toBeNull();
    memory.observeCommand('sys go 5 1', inGame);
    expect(memory.takeUnmodelled(true)).toBeNull();
  });

  // `vlwa` is in no command table and the server casts it (`Player.cs:1853`).
  it("is never a spell's own word", () => {
    const memory = new Expectations();
    memory.observeCommand('vlwa', { ...inGame, casts: true });
    expect(memory.takeUnmodelled(true)).toBeNull();
    expect(memory.mayBeMoving).toBe(false);
    memory.observeCommand('vlwa', inGame);
    expect(memory.takeUnmodelled(true)).toBe('vlwa');
  });

  /*
   * OCI `2026-12-10_21-50-23_festus.mudcap.jsonl`, t=1227370: a word sent
   * aboard the Swiftwind, its echo 12 ms later, and the boat's landing 24 s
   * after that. A text exit's room follows its echo within half a second.
   */
  it('is not answered by a room that arrives long after its echo', () => {
    const { textExitMs } = DEFAULT_INTERNAL.tuning.parse;
    const memory = new Expectations();
    memory.observeCommand('pull rope', inGame);
    vi.advanceTimersByTime(textExitMs + 1);
    expect(memory.mayBeMoving).toBe(false);
    expect(memory.takeUnmodelled(true)).toBeNull();
    // Kept for the session to say, once.
    expect(memory.takeLateWords()).toEqual([{ command: 'pull rope', afterMs: textExitMs + 1 }]);
    expect(memory.takeLateWords()).toEqual([]);

    // The clock runs from the echo: a send the realm was slow to reach still counts.
    memory.observeCommand('pull rope', inGame);
    vi.advanceTimersByTime(textExitMs);
    memory.heard({ type: 'command-echo', text: 'pull rope' });
    vi.advanceTimersByTime(textExitMs);
    expect(memory.takeUnmodelled(true)).toBe('pull rope');
    expect(memory.takeLateWords()).toEqual([]);

    // A late room another command answers is not this word's, so nothing is said.
    memory.observeCommand('pull rope', inGame);
    vi.advanceTimersByTime(textExitMs + 1);
    expect(memory.takeUnmodelled(false)).toBeNull();
    expect(memory.takeLateWords()).toEqual([]);

    memory.observeCommand('pull rope', inGame);
    memory.heard({ type: 'command-echo', text: 'pull rope' });
    vi.advanceTimersByTime(textExitMs + 1);
    expect(memory.takeUnmodelled(true)).toBeNull();
  });
});

describe('a teleport', () => {
  it('queues behind the step sent before it and remembers where it said it was going, once', () => {
    const memory = new Expectations();
    memory.observeCommand('n', inGame);
    // Reported as not a step: no walk is desynchronised by it.
    expect(memory.observeCommand('sys go 5 1', inGame)).toBe(false);
    expect(memory.count).toBe(2);
    expect(memory.head()).toMatchObject({ kind: 'move', direction: 'n' });
    expect(memory.portalOwed).toBe(true);
    expect(memory.takeTeleport()).toEqual({ map: 5, number: 1 });
    expect(memory.takeTeleport()).toBeNull();
  });

  /*
   * Jeroboam's `s` behind a `sys go sil` (`2026-12-30_09-16-05_jeroboam.mudcap.jsonl`,
   * t=51909 to 52262): the go had landed on its bare prompt, so the refusal is the step's.
   */
  it('keeps a go that landed when the step behind it is refused', () => {
    for (const asked of [false, true]) {
      const memory = new Expectations();
      memory.observeCommand('sys go sil', inGame);
      memory.heard({ type: 'command-echo', text: 'sys go sil' });
      memory.heard({ type: 'status-line', text: '[HP=53/MA=2]:' });
      expect(memory.landedUnseen).toBe('moved');
      memory.observeCommand('s', inGame);
      // Whether or not the Enter for its room has gone out.
      if (asked) memory.noteReread(true);
      expect(memory.shiftRefused()).toMatchObject({ direction: 's' });
      expect(memory.count).toBe(1);
      expect(memory.landedUnseen).toBe(asked ? null : 'moved');
      // A refusal with only the landed go left answers nothing here.
      expect(memory.shiftRefused()).toBeNull();
      expect(memory.shiftHeldMove()).toBe(false);
      expect(memory.count).toBe(1);
    }
  });

  // A town by name states no coordinates and is queued the same way.
  it('queues a go to a town by name', () => {
    const memory = new Expectations();
    memory.observeCommand('sys go newh', inGame);
    expect(memory.head()).toMatchObject({ kind: 'move', direction: null, command: 'sys go newh' });
    expect(memory.promised).toBeNull();
  });

  // A menu answers with a menu, never a room.
  it('queues nothing for a go typed at a menu', () => {
    const memory = new Expectations();
    memory.observeCommand('sys go newh', { ...inGame, atMenu: true });
    expect(memory.count).toBe(0);
  });

  // What another `sys` command does is not modelled: it queues nothing and trusts nothing before it.
  it('empties the queue on any other sys command', () => {
    const memory = new Expectations();
    memory.observeCommand('n', inGame);
    memory.observeCommand('sys who', inGame);
    expect(memory.count).toBe(0);
  });
});

describe('looks', () => {
  it('binds a wound sentence to the look that asked, in order, and a move clears them', () => {
    const memory = new Expectations();
    memory.observeCommand('look orc rogue', inGame);
    memory.observeCommand('l kobold', inGame);
    expect(memory.shiftLook()).toBe('orc rogue');
    memory.observeCommand('n', inGame);
    expect(memory.shiftLook()).toBeUndefined();
  });

  it('a peek leaves the looks standing; only a move clears them', () => {
    const memory = new Expectations();
    memory.observeCommand('look orc rogue', inGame);
    memory.observeCommand('look n', inGame);
    expect(memory.shiftLook()).toBe('orc rogue');
  });

  it('a look at a direction is a peek, not a look at something', () => {
    expect(lookTarget('look n')).toBeNull();
    expect(lookTarget('look')).toBeNull();
    expect(lookTarget('look The orc rogue')).toBe('orc rogue');
  });
});

describe('what the last command named', () => {
  it('is the argument, keyed like a monster, and nothing for a bare verb', () => {
    const memory = new Expectations();
    memory.observeCommand('a giant rat', inGame);
    expect(memory.aimed).toBe('giant rat');
    memory.observeCommand('l', inGame);
    expect(memory.aimed).toBeNull();
  });
});

describe('leaving the realm', () => {
  it('a menu prompt is the exit only when asked for, and takes the queue with it', () => {
    const memory = new Expectations();
    memory.observeCommand('n', inGame);
    expect(memory.leftForMenu()).toBe(false);
    memory.observeCommand('look orc', inGame);
    memory.askedToLeave();
    expect(memory.leftForMenu()).toBe(true);
    expect(memory.count).toBe(0);
    expect(memory.shiftLook()).toBeUndefined();
    expect(memory.leftForMenu()).toBe(false);
  });

  it('break cancels the exit', () => {
    const memory = new Expectations();
    memory.askedToLeave();
    memory.observeCommand('break', inGame);
    expect(memory.leftForMenu()).toBe(false);
  });

  it('forgetting clears every slot', () => {
    const memory = new Expectations();
    memory.hintMove('go manhole', 'd');
    memory.observeCommand('look orc', inGame);
    memory.observeCommand('enter manhole', inGame);
    memory.observeCommand('n', inGame);
    memory.askedToLeave();
    memory.forget();
    expect(memory.count).toBe(0);
    expect(memory.shiftLook()).toBeUndefined();
    expect(memory.takeUnmodelled(true)).toBeNull();
    expect(memory.aimed).toBeNull();
    expect(memory.leftForMenu()).toBe(false);
    memory.observeCommand('go manhole', inGame);
    expect(memory.count).toBe(0);
  });
});

/**
 * Giving up on a claim nothing answered.
 *
 * The bound lives here, on the claim, rather than in one of the six things
 * that read `pendingMoves` — the escape, `Walker.start`, `LoopRunner.advance`,
 * the walk home and auto-combat. Until 2026-09-03 only auto-combat had a clock,
 * so a sentence this parser cannot read answering a move let *it* recover after
 * eight seconds and left the character unable to run away, walk a route or run
 * a loop for the rest of the session, silently.
 */
describe('a claim nothing ever answers', () => {
  const life = DEFAULT_INTERNAL.tuning.parse.staleMoveMs;

  it('is given up on once it is past its life, and names the command', () => {
    const memory = new Expectations();
    const at = Date.now();
    memory.observeCommand('n', inGame);
    expect(memory.moves).toBe(1);

    expect(memory.expire(at + life - 1)).toEqual([]);
    expect(memory.moves).toBe(1);
    expect(memory.expire(at + life)).toEqual([{ command: 'n', moved: true }]);
    expect(memory.moves).toBe(0);
  });

  /*
   * **Pruned from the front while stale, never dropped wholesale.** The queue
   * is in the order the commands were sent, so a stale head says nothing about
   * a move queued behind it a moment ago — whose room may be in the next
   * packet. Dropping that one too would turn one lost step into two.
   */
  it('says a re-read written off was not answered, and one a room took was', () => {
    const memory = new Expectations();
    memory.noteReread(true);
    const lost = memory.lastReread;
    memory.expire(Date.now() + life);
    expect([lost?.owed(), lost?.answered()]).toEqual([false, false]);
    memory.noteReread(true);
    memory.shift();
    expect([memory.lastReread?.owed(), memory.lastReread?.answered()]).toEqual([false, true]);
  });

  it('keeps a claim behind it that is still young', async () => {
    const memory = new Expectations();
    const at = Date.now();
    memory.observeCommand('n', inGame);
    await vi.advanceTimersByTimeAsync(life - 1);
    memory.observeCommand('e', inGame);

    expect(memory.expire(at + life)).toEqual([{ command: 'n', moved: true }]);
    expect(memory.moves).toBe(1);
    expect(memory.head()).toMatchObject({ kind: 'move', direction: 'e' });
  });

  /* A move nobody typed — a party follow, a drag — has no command to name. */
  it('reports an empty command for a move nobody typed', () => {
    const memory = new Expectations();
    const at = Date.now();
    memory.pushMove('n');
    expect(memory.expire(at + life)).toEqual([{ command: '', moved: true }]);
  });

  /*
   * A peek and a re-read expire the same way and are marked as **not** moves:
   * `pendingMoves` counts moves alone, so neither held the escape, the walker
   * or a loop, and the notice must not claim it did.
   */
  it('gives up on a peek and a re-read the same way, and says they held nothing', () => {
    const memory = new Expectations();
    const at = Date.now();
    memory.observeCommand('look e', inGame);
    memory.noteReread(true);
    expect(memory.expire(at + life)).toEqual([
      { command: 'look e', moved: false },
      { command: '', moved: false }
    ]);
    expect(memory.count).toBe(0);
  });

  it('does nothing at all with an empty queue', () => {
    expect(new Expectations().expire(Date.now())).toEqual([]);
  });

  /*
   * MajorBBS at login, busy: each command echoed as it arrives and again when
   * it runs (`2026-12-23_02-15-04_rayzormajor.mudcap.jsonl`, `pro` sent at
   * t=9378 and run at 17589, `e` sent at 10618 and run at 18599).
   */
  it('starts its clock again while the server runs what was sent before it', () => {
    const memory = new Expectations();
    memory.observeCommand('pro', inGame);
    vi.advanceTimersByTime(1000);
    memory.observeCommand('e', inGame);
    vi.advanceTimersByTime(life - 1);
    memory.heard({ type: 'command-echo', text: 'pro' });
    memory.heard({ type: 'unknown', text: 'pro' });
    vi.advanceTimersByTime(life - 1);
    expect(memory.expire(Date.now())).toEqual([]);
    // Its own echo does not, nor a later command's, though the same was sent before it.
    memory.observeCommand('pro', inGame);
    memory.heard({ type: 'command-echo', text: 'e' });
    memory.heard({ type: 'command-echo', text: 'pro' });
    vi.advanceTimersByTime(1);
    expect(memory.expire(Date.now())).toEqual([{ command: 'e', moved: true }]);
  });

  it('is marked landed where it is a teleport that ran and no Enter asked for its room', () => {
    const memory = new Expectations();
    memory.observeCommand('sys go sil', inGame);
    memory.heard({ type: 'command-echo', text: 'sys go sil' });
    memory.heard({ type: 'status-line', text: '[HP=34]:' });
    vi.advanceTimersByTime(life);
    expect(memory.expire(Date.now())).toEqual([
      { command: 'sys go sil', moved: true, landed: true }
    ]);
  });
});

/**
 * Nothing is queued at a **menu**, which is `noteReread`'s rule applied to the
 * other two kinds: a menu answers what it is sent with a menu, never a room.
 *
 * Concrete, and it costs every character on the realm this client ships
 * pointed at: Paradigm's way in is `[E] . Enter the Realm`, so every login
 * script sends `E` — a direction word. Measured in
 * `2026-09-02_23-03-32_festus`: that `E` queued a move nothing answered for 49
 * seconds, and `pendingMoves` stands auto-combat down, refuses `Walker.start`
 * and holds a loop's next leg for every millisecond of it.
 */
describe('a direction word sent at a menu', () => {
  it('queues nothing, because a menu answers with a menu', () => {
    const memory = new Expectations();
    memory.observeCommand('E', atMenu);
    expect(memory.count).toBe(0);
    expect(memory.moves).toBe(0);
  });

  it('queues nothing for a look at a menu either', () => {
    const memory = new Expectations();
    memory.observeCommand('l', atMenu);
    memory.observeCommand('look n', atMenu);
    expect(memory.count).toBe(0);
  });

  /*
   * **And the guard is the menu, not merely "not in the realm."** `inGame` is
   * false until the first status line, which includes a fresh socket and a
   * reconnect — where a typed direction is a real move and dropping its claim
   * would resolve the room that answers it against nothing.
   */
  it('still queues one before the wire has said where the character is', () => {
    const memory = new Expectations();
    memory.observeCommand('n', unknownPhase);
    expect(memory.moves).toBe(1);
  });

  it('queues one in the realm, which is the whole point of the queue', () => {
    const memory = new Expectations();
    memory.observeCommand('n', inGame);
    expect(memory.moves).toBe(1);
  });
});

/*
 * A step unanswered is probed, and an ordered answer settles it (todo 10,
 * 2026-09-17). The server answers in the order it was asked: `rm`'s answer
 * arriving with a step still unanswered proves the step produced nothing,
 * and a probe still unanswered proves the server is slow.
 */
describe('a step unanswered is probed, and an ordered answer settles it', () => {
  const probe = DEFAULT_INTERNAL.tuning.parse.staleProbeMs;
  const life = DEFAULT_INTERNAL.tuning.parse.staleMoveMs;
  const most = DEFAULT_INTERNAL.tuning.parse.staleMoveMaxMs;
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(1_700_000_000_000);
  });
  afterEach(() => vi.useRealTimers());

  it('names the head once it is past the probe clock, once, and then waits the longer life', () => {
    const memory = new Expectations();
    const at = Date.now();
    memory.observeCommand('n', inGame);
    expect(memory.staleProbe(at + probe - 1)).toBeNull();
    expect(memory.staleProbe(at + probe)).toMatchObject({ command: 'n' });
    // Once: a second probe only spends from the budget.
    expect(memory.staleProbe(at + probe + 1)).toBeNull();
    // Probed, the flat clock no longer drops it; the ceiling does.
    expect(memory.expire(at + life)).toEqual([]);
    expect(memory.moves).toBe(1);
    expect(memory.expire(at + most)).toEqual([{ command: 'n', moved: true }]);
    expect(memory.moves).toBe(0);
  });

  /*
   * The probe clock is the realm's own slowest move plus the walk's margin,
   * floored at the flat clock (todo 20261020-2037-01). The server's move delay
   * is 1,100 ms plus up to 2,000 by the pack's weight (`MoveCommand.cs`):
   * measured on paramud, a Medium step answers in 1,649 ms and a Heavy one
   * in 3,026 ms, so the flat clock named every Heavy step and spent an `rm`.
   */
  it('probes a slow realm later: the slowest recent move plus the margin', () => {
    const margin = DEFAULT_INTERNAL.tuning.walk.nudgeAfterMs;
    const memory = new Expectations();
    memory.observeCommand('w', inGame);
    vi.advanceTimersByTime(3030);
    expect(memory.shift()).toMatchObject({ kind: 'move', direction: 'w' });
    const at = Date.now();
    memory.observeCommand('w', inGame);
    // Positive control: the flat clock would have named it here.
    expect(memory.staleProbe(at + probe)).toBeNull();
    expect(memory.staleProbe(at + 3030 + margin - 1)).toBeNull();
    expect(memory.staleProbe(at + 3030 + margin)).toEqual({ command: 'w', afterMs: 3030 + margin });
  });

  it('keeps the flat clock as the floor on a quick realm, and the write-off as the ceiling', () => {
    const quick = new Expectations();
    quick.observeCommand('e', inGame);
    vi.advanceTimersByTime(200);
    quick.shift();
    let at = Date.now();
    quick.observeCommand('e', inGame);
    expect(quick.staleProbe(at + probe - 1)).toBeNull();
    expect(quick.staleProbe(at + probe)).toEqual({ command: 'e', afterMs: probe });

    const lagged = new Expectations();
    lagged.observeCommand('n', inGame);
    vi.advanceTimersByTime(life + 5000);
    lagged.shift();
    at = Date.now();
    lagged.observeCommand('n', inGame);
    expect(lagged.staleProbe(at + life - 1)).toBeNull();
    expect(lagged.staleProbe(at + life)).toEqual({ command: 'n', afterMs: life });
    // Named on the same tick the flat write-off would have dropped it, so the
    // probe wins and the claim lives to the ceiling.
    expect(lagged.expire(at + life)).toEqual([]);
  });

  it('measures a move from when the server reached it, not from the send', () => {
    // Two steps typed at once answer a movement round apart: each is the
    // round, and the second is not the wait behind the first as well.
    const memory = new Expectations();
    memory.observeCommand('e', inGame);
    memory.observeCommand('e', inGame);
    vi.advanceTimersByTime(1600);
    memory.shift();
    vi.advanceTimersByTime(1600);
    memory.shift();
    const at = Date.now();
    memory.observeCommand('n', inGame);
    // Measured from the send the second step would read 3,200 and push the
    // clock to 4,200; measured from the server reaching it, the floor stands.
    expect(memory.staleProbe(at + probe - 1)).toBeNull();
    expect(memory.staleProbe(at + probe)).toEqual({ command: 'n', afterMs: probe });
  });

  it('a refusal is not a move time, and a new session forgets the measurement', () => {
    const memory = new Expectations();
    memory.observeCommand('w', inGame);
    vi.advanceTimersByTime(3030);
    memory.shift();
    memory.observeCommand('s', inGame);
    vi.advanceTimersByTime(5000);
    // `There is no exit in that direction!`: answered at once by the server,
    // late only because it queued; it must not raise the clock.
    memory.shiftRefused();
    let at = Date.now();
    memory.observeCommand('w', inGame);
    expect(memory.staleProbe(at + 4030)).toEqual({ command: 'w', afterMs: 4030 });
    memory.forget();
    at = Date.now();
    memory.observeCommand('w', inGame);
    expect(memory.staleProbe(at + probe)).toEqual({ command: 'w', afterMs: probe });
  });

  it('drops every claim older than the locate its answer proves was processed', () => {
    const memory = new Expectations();
    memory.observeCommand('n', inGame);
    memory.observeCommand('rm', inGame);
    vi.advanceTimersByTime(1);
    memory.observeCommand('e', inGame);
    expect(memory.answeredInOrder()).toEqual([{ command: 'n', moved: true }]);
    expect(memory.moves).toBe(1);
    expect(memory.head()).toMatchObject({ kind: 'move', direction: 'e' });
    // Answered once: the same answer cannot settle anything twice.
    expect(memory.answeredInOrder()).toEqual([]);
  });

  /*
   * `2026-09-18_16-04-09_festus`, t=25649214: `e e e n` typed in 1.3s, each
   * room a movement round (~1.6s) after the last. The server had not reached
   * the later steps, yet timed from the send they were probed as unanswered.
   */
  it('times a queued claim from the answer ahead of it, not from its send', () => {
    const memory = new Expectations();
    const at = Date.now();
    const answerAt = (ms: number): void => {
      vi.setSystemTime(at + ms);
      expect(memory.staleProbe(at + ms - 1)).toBeNull();
      memory.shift();
    };
    memory.observeCommand('e', inGame);
    vi.setSystemTime(at + 225);
    memory.observeCommand('e', inGame);
    vi.setSystemTime(at + 471);
    memory.observeCommand('e', inGame);
    vi.setSystemTime(at + 1339);
    memory.observeCommand('n', inGame);

    answerAt(1663);
    answerAt(3272);
    answerAt(4835);
    // Positive control: the last step, a probe clock after the server reached it.
    expect(memory.staleProbe(at + 4835 + probe - 1)).toBeNull();
    expect(memory.staleProbe(at + 4835 + probe)).toMatchObject({ command: 'n' });
  });

  it('does not count a write-off as the server reaching the claim behind it', () => {
    const memory = new Expectations();
    const at = Date.now();
    memory.observeCommand('n', inGame);
    memory.observeCommand('e', inGame);
    expect(memory.expire(at + life)).toEqual([
      { command: 'n', moved: true },
      { command: 'e', moved: true }
    ]);
  });

  /*
   * The user's transcript, 2026-09-18: `n` and `w` sent, a gossip typed over
   * them, and both probed as unanswered mid-line — the server backlogs every
   * byte while its `CurrentCommand` is non-empty (`TGSSocket.Send`), and the
   * room came the moment the line was committed.
   */
  it('holds every claim clock while the player has a half-typed line', () => {
    const memory = new Expectations();
    const at = Date.now();
    memory.observeCommand('n', inGame);
    vi.setSystemTime(at + 500);
    memory.noteTyping(true);
    vi.setSystemTime(at + 10_000);
    memory.noteTyping(true);
    expect(memory.staleProbe(at + 10_000)).toBeNull();
    expect(memory.expire(at + 10_000)).toEqual([]);
    expect(memory.moves).toBe(1);

    vi.setSystemTime(at + 12_000);
    memory.noteTyping(false);
    // Positive control: the clock starts again at the commit.
    expect(memory.staleProbe(at + 12_000 + probe - 1)).toBeNull();
    expect(memory.staleProbe(at + 12_000 + probe)).toMatchObject({ command: 'n' });
  });

  it('writes an abandoned line off on the queue’s clock, and times the claim from there', () => {
    const memory = new Expectations();
    const at = Date.now();
    const abandoned = DEFAULT_INTERNAL.tuning.queue.abandonedLineMs;
    memory.observeCommand('n', inGame);
    memory.noteTyping(true);
    expect(memory.staleProbe(at + abandoned - 1)).toBeNull();
    expect(memory.staleProbe(at + abandoned + probe - 1)).toBeNull();
    expect(memory.staleProbe(at + abandoned + probe)).toMatchObject({ command: 'n' });
  });

  it('settles nothing when no locate went out', () => {
    const memory = new Expectations();
    memory.observeCommand('n', inGame);
    expect(memory.answeredInOrder()).toEqual([]);
    expect(memory.moves).toBe(1);
  });
});

/*
 * Todo 767: the claim a bare Enter filed, asked after by whoever sent it. The
 * floor read after a kill closes on it, where counting rooms let one already
 * on the wire answer for it.
 */
describe('the claim a bare Enter filed', () => {
  it('is owed until a room takes it, and a room taking the one ahead leaves it owed', () => {
    const memory = new Expectations();
    memory.noteReread(true);
    const ahead = memory.lastReread!;
    memory.noteReread(true);
    const mine = memory.lastReread!;
    memory.shift();
    expect(ahead.owed()).toBe(false);
    expect(mine.owed()).toBe(true);
    memory.shift();
    expect(mine.owed()).toBe(false);
  });

  it('is closed by a refusal that proves its room is not coming', () => {
    const memory = new Expectations();
    memory.noteReread(true);
    const read = memory.lastReread!;
    memory.observeCommand('e', inGame);
    expect(read.owed()).toBe(true);
    memory.shiftRefused();
    expect(read.owed()).toBe(false);
  });

  it('is none outside the realm, where a menu answers the Enter', () => {
    const memory = new Expectations();
    memory.noteReread(true);
    expect(memory.lastReread).not.toBeNull();
    memory.noteReread(false);
    expect(memory.lastReread).toBeNull();
    expect(memory.count).toBe(1);
  });
});

/*
 * Todo 768: the refusals that say a typed `sys go` moved nobody disarm its
 * coordinates and take its claim, and a portal's are its own room's.
 * Todo 769: a player's `Your command had no effect.` too, paired by the echo.
 */
describe('a sys go the realm refused', () => {
  const heard = (memory: Expectations, type: BlockType, text: string): void =>
    memory.heard({ type, text });
  const NO_EFFECT = 'Your command had no effect.';

  it('disarms its coordinates on the realm’s refusal, and on its words said out loud', () => {
    const memory = new Expectations();
    memory.observeCommand('sys go 2 5', inGame);
    expect(memory.promised).toEqual({ map: 2, number: 5 });
    expect(memory.count).toBe(1);
    heard(memory, 'sys-refused', 'Incorrect syntax');
    expect(memory.promised).toBeNull();
    expect(memory.count).toBe(0);

    memory.observeCommand('sys go 2 5', inGame);
    memory.refused('st');
    expect(memory.promised).toEqual({ map: 2, number: 5 });
    expect(memory.count).toBe(1);
    memory.refused('sys go 2 5');
    expect(memory.promised).toBeNull();
    expect(memory.count).toBe(0);
  });

  it('leaves a portal’s coordinates to its own room', () => {
    const memory = new Expectations();
    memory.hintTeleport('dive pit', 2, 5);
    memory.observeCommand('dive pit', inGame);
    heard(memory, 'sys-refused', 'Incorrect syntax');
    heard(memory, 'command-no-effect', NO_EFFECT);
    expect(memory.promised).toEqual({ map: 2, number: 5 });
  });

  it('disarms them on no effect echoed against the go, or with nothing echoed since', () => {
    const memory = new Expectations();
    memory.observeCommand('sys go 1 297', inGame);
    heard(memory, 'status-line', '[HP=34]:sys go 1 297');
    heard(memory, 'status-line', '[HP=34]:');
    heard(memory, 'command-no-effect', NO_EFFECT);
    expect(memory.promised).toBeNull();

    memory.observeCommand('sys go 1 297', inGame);
    heard(memory, 'command-no-effect', NO_EFFECT);
    expect(memory.promised).toBeNull();
  });

  /* Stock MajorMUD, an attack still on: OCI `logs/2026-11-25_00-18-38_yang.log:13216`. */
  it('disarms them on the autocombat refusal echoed against the go, and not against another', () => {
    const IN_AUTOCOMBAT = 'You may not be in autocombat when you do that.';
    const memory = new Expectations();
    heard(memory, 'status-line', '[HP=34]:pu wyvern');
    memory.observeCommand('sys go 1 297', inGame);
    heard(memory, 'autocombat-refused', IN_AUTOCOMBAT);
    expect(memory.promised).toEqual({ map: 1, number: 297 });
    heard(memory, 'status-line', '[HP=34]:sys go 1 297');
    heard(memory, 'autocombat-refused', IN_AUTOCOMBAT);
    expect(memory.promised).toBeNull();
  });

  it('leaves them to no effect echoed against another command', () => {
    const memory = new Expectations();
    heard(memory, 'status-line', '[HP=34]:aa rat');
    memory.observeCommand('sys go 1 297', inGame);
    heard(memory, 'command-no-effect', NO_EFFECT);
    expect(memory.promised).toEqual({ map: 1, number: 297 });
    // Positive control: its own echo, then the same sentence, is the go's.
    heard(memory, 'status-line', '[HP=34]:sys go 1 297');
    heard(memory, 'command-no-effect', NO_EFFECT);
    expect(memory.promised).toBeNull();
  });

  it('forgets the echo with everything else', () => {
    const memory = new Expectations();
    heard(memory, 'status-line', '[HP=34]:aa rat');
    memory.forget();
    memory.observeCommand('sys go 1 297', inGame);
    heard(memory, 'command-no-effect', NO_EFFECT);
    expect(memory.promised).toBeNull();
  });
});

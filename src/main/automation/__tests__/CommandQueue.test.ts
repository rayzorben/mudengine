import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CommandQueue, type Intent } from '../CommandQueue';
import { t } from '../../app/i18n';
import { tuning } from '../../app/tuning';
import { MASKED_COMMAND } from '../../../shared/automation';
import { DEFAULT_CONFIG } from '../../../shared/config';
import type { AutomationConfig } from '../../../shared/config';

const base: AutomationConfig = {
  ...DEFAULT_CONFIG.automation,
  pacing: { window: 2, minGapMs: 100, ackTimeoutMs: 1000 }
};

let sent: string[];
let notices: string[];
let queue: CommandQueue;

function make(overrides: Partial<AutomationConfig> = {}): CommandQueue {
  sent = [];
  notices = [];
  return new CommandQueue(
    { ...base, ...overrides },
    { send: (command) => sent.push(command), notice: (message) => notices.push(message) }
  );
}

beforeEach(() => {
  vi.useFakeTimers();
  queue = make();
});

afterEach(() => {
  queue.dispose();
  vi.useRealTimers();
});

describe('pacing', () => {
  it('sends the first command immediately', () => {
    queue.enqueue({ command: 'exp', priority: 'probe' });
    expect(sent).toEqual(['exp']);
  });

  it('spaces sends by the minimum gap', () => {
    queue.enqueue({ command: 'a', priority: 'probe' });
    queue.enqueue({ command: 'b', priority: 'probe' });
    expect(sent).toEqual(['a']);

    vi.advanceTimersByTime(100);
    expect(sent).toEqual(['a', 'b']);
  });

  it('stops at the window and waits for acknowledgement', () => {
    // The measured reason this exists: the server accepts about twenty
    // commands in flight and silently discards the rest, with no complaint and
    // no disconnect. Exceeding the window loses commands undetectably.
    for (const command of ['a', 'b', 'c', 'd']) {
      queue.enqueue({ command, priority: 'probe' });
    }
    vi.advanceTimersByTime(1000);
    expect(sent).toEqual(['a', 'b']);
  });

  it('releases another send when a prompt comes back', () => {
    for (const command of ['a', 'b', 'c']) queue.enqueue({ command, priority: 'probe' });
    vi.advanceTimersByTime(500);
    expect(sent).toHaveLength(2);

    queue.notePrompt();
    vi.advanceTimersByTime(200);
    expect(sent).toEqual(['a', 'b', 'c']);
  });

  it('reclaims credit when a command never produces a prompt', () => {
    // Not everything answers with a status line. Without this the window would
    // close permanently the first time one went unanswered.
    for (const command of ['a', 'b', 'c']) queue.enqueue({ command, priority: 'probe' });
    vi.advanceTimersByTime(500);
    expect(sent).toHaveLength(2);

    vi.advanceTimersByTime(1200);
    expect(sent).toEqual(['a', 'b', 'c']);
  });
});

describe('a socket read in progress', () => {
  const waiting = new Set<() => void>();
  let reading = true;

  beforeEach(() => {
    waiting.clear();
    reading = true;
    queue.dispose();
    sent = [];
    queue = new CommandQueue(base, {
      send: (command) => sent.push(command),
      afterRead: (then) => {
        if (reading) waiting.add(then);
        return reading;
      }
    });
  });

  function readThrough(): void {
    reading = false;
    const then = [...waiting];
    waiting.clear();
    for (const each of then) each();
  }

  it('sends nothing, the emergency included, until the read is through', () => {
    queue.enqueue({ command: 'ne', priority: 'movement' });
    queue.enqueue({ command: 'flee', priority: 'emergency' });
    expect(sent).toEqual([]);
    // The step is taken back on a later line of the same read.
    queue.cancel((intent) => intent.command === 'ne');

    expect(waiting.size).toBe(1);
    readThrough();
    expect(sent).toEqual(['flee']);
  });

  // Festus following Meatwad into the Flame Pit: the room, then the party's eight
  // attack lines in one read; the attack waited 44 ms for them (OCI, 2026-12-14).
  it('sends what opens a fight at once, the set ahead of the attack', () => {
    queue.enqueue({ command: 'wear witchblade', priority: 'combat', opensFight: true });
    queue.enqueue({ command: 'a demoness irikani', priority: 'combat', opensFight: true });
    queue.enqueue({ command: 'search', priority: 'probe' });
    expect(sent).toEqual(['wear witchblade', 'a demoness irikani']);

    readThrough();
    expect(sent).toEqual(['wear witchblade', 'a demoness irikani']);
  });

  it('holds a step behind the attack to the read end, where it can be taken back', () => {
    queue.enqueue({ command: 'a demoness irikani', priority: 'combat', opensFight: true });
    queue.enqueue({ command: 'w', priority: 'movement' });
    expect(sent).toEqual(['a demoness irikani']);
    queue.cancel((intent) => intent.command === 'w');

    readThrough();
    queue.notePrompt();
    vi.advanceTimersByTime(1000);
    expect(sent).toEqual(['a demoness irikani']);
  });

  it('lets a waiting wear go when an attack is about to open behind it', () => {
    queue.enqueue({ command: 'wear witchblade', priority: 'combat', coalesceKey: 'gear' });
    expect(sent).toEqual([]);
    const joined = queue.offer({
      command: 'wear witchblade',
      priority: 'combat',
      coalesceKey: 'gear',
      opensFight: true
    });
    expect(joined).toBe('joined');
    queue.enqueue({ command: 'a demoness irikani', priority: 'combat', opensFight: true });
    expect(sent).toEqual(['wear witchblade', 'a demoness irikani']);
  });

  it('sends no attack past an escape held for the read', () => {
    queue.enqueue({ command: 'n', priority: 'emergency' });
    queue.enqueue({ command: 'a demoness irikani', priority: 'combat', opensFight: true });
    expect(sent).toEqual([]);

    readThrough();
    expect(sent).toEqual(['n', 'a demoness irikani']);
  });

  it('credits a send in the read with no prompt from the same read', () => {
    queue.enqueue({ command: 'a demoness irikani', priority: 'combat', opensFight: true });
    queue.enqueue({ command: 'a ice wraith', priority: 'combat', opensFight: true });
    expect(sent).toEqual(['a demoness irikani', 'a ice wraith']);
    queue.enqueue({ command: 'a fire imp', priority: 'combat', opensFight: true });
    // The party's prompts behind the attack, written before the server had it.
    queue.notePrompt();
    queue.notePrompt();
    expect(sent).toHaveLength(2);

    readThrough();
    queue.notePrompt();
    expect(sent).toEqual(['a demoness irikani', 'a ice wraith', 'a fire imp']);
  });
});

describe('priority', () => {
  it('sends the highest priority first', () => {
    queue.enqueue({ command: 'idle', priority: 'idle' });
    queue.enqueue({ command: 'n', priority: 'emergency' });
    queue.enqueue({ command: 'attack', priority: 'combat' });

    // The first goes immediately; ordering shows on the ones that queue. The
    // third waits on an acknowledgement, because the window is two.
    vi.advanceTimersByTime(300);
    expect(sent).toEqual(['idle', 'n']);

    queue.notePrompt();
    vi.advanceTimersByTime(200);
    expect(sent).toEqual(['idle', 'n', 'attack']);
  });

  it('keeps insertion order within a priority band', () => {
    for (const command of ['a', 'b', 'c']) queue.enqueue({ command, priority: 'probe' });
    vi.advanceTimersByTime(200);
    queue.notePrompt();
    vi.advanceTimersByTime(200);
    expect(sent).toEqual(['a', 'b', 'c']);
  });
});

describe('coalescing', () => {
  it('collapses repeated requests for the same intent', () => {
    // One `st` is as good as two.
    queue.enqueue({ command: 'x', priority: 'probe' });
    expect(queue.enqueue({ command: 'st', priority: 'probe', coalesceKey: 'probe:st' })).toBe(true);
    expect(queue.enqueue({ command: 'st', priority: 'probe', coalesceKey: 'probe:st' })).toBe(
      false
    );

    vi.advanceTimersByTime(500);
    expect(sent.filter((c) => c === 'st')).toHaveLength(1);
  });

  /* 2026-11-06: four `party` behind a levitation, each offered after the last had gone. */
  it('joins a listing on the wire until a prompt answers it, where the intent shares its answer', () => {
    const par = { command: 'party', priority: 'probe', coalesceKey: 'probe:party' } as const;
    expect(queue.offer({ ...par, sharesAnswerSince: 0 })).toBe('queued');
    expect(sent).toEqual(['party']);
    expect(queue.offer({ ...par, sharesAnswerSince: 0 })).toBe('joined');
    // Positive control: without the flag the same ask goes out again.
    expect(queue.offer(par)).toBe('queued');
    vi.advanceTimersByTime(100);
    expect(sent).toEqual(['party', 'party']);
    queue.notePrompt();
    queue.notePrompt();
    expect(queue.offer({ ...par, sharesAnswerSince: 0 })).toBe('queued');
    expect(sent).toEqual(['party', 'party', 'party']);
  });

  it('joins only a send made from the moment the asker names', () => {
    const par = { command: 'party', priority: 'probe', coalesceKey: 'probe:party' } as const;
    queue.offer({ ...par, sharesAnswerSince: 0 });
    vi.advanceTimersByTime(100);
    // A listing asked for after a move is not answered by one sent before it.
    expect(queue.offer({ ...par, sharesAnswerSince: Date.now() })).toBe('queued');
    expect(sent).toEqual(['party', 'party']);
    expect(queue.offer({ ...par, sharesAnswerSince: Date.now() })).toBe('joined');
  });

  it('does not collapse two identical commands with no coalesce key', () => {
    // The bug a text-matching de-duplicator causes: a second `n` is a different
    // move, and swallowing it strands a walk. Coalescing is by intent only.
    queue.enqueue({ command: 'n', priority: 'user' });
    queue.enqueue({ command: 'n', priority: 'user' });
    vi.advanceTimersByTime(300);
    expect(sent).toEqual(['n', 'n']);
  });

  it('raises a coalesced intent to the higher priority', () => {
    queue.enqueue({ command: 'x', priority: 'probe' });
    queue.enqueue({ command: 'look', priority: 'idle', coalesceKey: 'look' });
    queue.enqueue({ command: 'look', priority: 'combat', coalesceKey: 'look' });
    queue.enqueue({ command: 'other', priority: 'probe' });

    vi.advanceTimersByTime(200);
    expect(sent[1]).toBe('look');
  });
});

/* Todo 833: a proposal folded into one already waiting is told when it goes. */
describe('a joined proposal', () => {
  it('tells the latest proposal of the same command, once, for one send', () => {
    const heard: string[] = [];
    queue.noteTyping(true);
    for (const n of [1, 2, 3]) {
      queue.offer({
        command: 'search',
        priority: 'probe',
        coalesceKey: 'search',
        onSent: () => heard.push(`proposal ${n}`)
      });
    }
    queue.noteTyping(false);
    vi.advanceTimersByTime(500);
    expect(sent).toEqual(['search']);
    // One send, one callback: a budget counted in onSent is spent once.
    expect(heard).toEqual(['proposal 3']);
  });

  it('tells a joiner nothing when its command is not the one that went', () => {
    const heard: string[] = [];
    queue.noteTyping(true);
    queue.enqueue({
      command: 'c blast orc',
      priority: 'combat',
      coalesceKey: 'round-attack',
      onSent: () => heard.push('cast')
    });
    queue.offer({
      command: 'aa orc',
      priority: 'combat',
      coalesceKey: 'round-attack',
      onSent: () => heard.push('melee')
    });
    queue.noteTyping(false);
    vi.advanceTimersByTime(500);
    expect(sent).toEqual(['c blast orc']);
    expect(heard).toEqual(['cast']);
  });

  it('does not join, nor hear the send, when it had already expired', () => {
    const heard: string[] = [];
    queue.noteTyping(true);
    queue.enqueue({
      command: 'st',
      priority: 'probe',
      coalesceKey: 'probe:st',
      onSent: () => heard.push('first')
    });
    expect(
      queue.offer({
        command: 'st',
        priority: 'probe',
        coalesceKey: 'probe:st',
        expiresAt: Date.now() - 1,
        onSent: () => heard.push('late')
      })
    ).toBe('expired');
    queue.noteTyping(false);
    vi.advanceTimersByTime(500);
    expect(heard).toEqual(['first']);
  });
});

/*
 * `queued` holds a walk on a `get` (`AutoLoot.floorInFlight`), so it reads
 * expiry as the drain does: a lapsed take would hold the step for nothing, and
 * one the typing hold keeps alive must keep holding it, or the step goes
 * first at the Enter.
 */
describe('what is still queued', () => {
  const isTake = (intent: Intent): boolean => intent.coalesceKey === 'loot:take:spade';

  const take = (): Intent => ({
    command: 'get spade',
    priority: 'probe',
    coalesceKey: 'loot:take:spade',
    expiresAt: Date.now() + 500
  });

  it('leaves out an intent past its expiry', () => {
    // The window full, so the take waits for credit that never comes.
    for (const command of ['a', 'b']) queue.enqueue({ command, priority: 'probe' });
    vi.advanceTimersByTime(100);
    queue.enqueue(take());
    expect(queue.queued(isTake)).toBe(true);
    vi.advanceTimersByTime(500);
    expect(queue.queued(isTake)).toBe(false);
    expect(sent).toEqual(['a', 'b']);
  });

  it('keeps one past its expiry behind a half-typed line, which sends it at the Enter', () => {
    queue.noteTyping(true);
    queue.enqueue(take());
    vi.advanceTimersByTime(2000);
    expect(queue.queued(isTake)).toBe(true);
    queue.noteTyping(false);
    vi.advanceTimersByTime(100);
    expect(sent).toEqual(['get spade']);
    expect(queue.queued(isTake)).toBe(false);
  });
});

describe('cancellation', () => {
  it('drops queued intents that are no longer wanted', () => {
    // The reason a client-side queue exists: a sent command cannot be recalled,
    // so anything still queued is the only part of a plan still revisable.
    queue.enqueue({ command: 'a', priority: 'probe' });
    queue.enqueue({ command: 'walk-1', priority: 'idle' });
    queue.enqueue({ command: 'walk-2', priority: 'idle' });

    expect(queue.cancel((intent) => intent.priority === 'idle')).toBe(2);
    vi.advanceTimersByTime(1000);
    expect(sent).toEqual(['a']);
  });

  it('drops an intent that expired before it could be sent', () => {
    queue.enqueue({ command: 'a', priority: 'probe' });
    queue.enqueue({ command: 'stale', priority: 'idle', expiresAt: Date.now() + 50 });
    vi.advanceTimersByTime(400);
    expect(sent).toEqual(['a']);
  });

  it('refuses an intent that is already expired', () => {
    expect(queue.enqueue({ command: 'x', priority: 'idle', expiresAt: Date.now() - 1 })).toBe(
      false
    );
  });
});

describe('deferring to the player', () => {
  it('holds everything while a half-typed line is on the wire', () => {
    // The server buffers our bytes into the same input line as the player's
    // in-flight keystrokes: anything sent mid-line becomes `lpu thin kobold
    // thief`, which this server says out loud in the room. Captured live.
    queue.noteTyping(true);
    queue.enqueue({ command: 'idle', priority: 'idle' });
    expect(sent).toEqual([]);

    // However long they think mid-word — a timed grace released here, which
    // is exactly the corruption above.
    vi.advanceTimersByTime(5_000);
    expect(sent).toEqual([]);
  });

  it('sends the moment the line is committed', () => {
    queue.noteTyping(true);
    queue.enqueue({ command: 'attack', priority: 'combat' });
    expect(sent).toEqual([]);

    // Enter: the command comes immediately after, not a grace period later.
    queue.noteTyping(false);
    expect(sent).toEqual(['attack']);
  });

  it('writes an abandoned line off rather than staying silent for ever', () => {
    // Two characters typed and walked away must not silence the keep-alive
    // and recovery for the whole evening.
    queue.noteTyping(true);
    queue.enqueue({ command: 'idle', priority: 'idle' });
    expect(sent).toEqual([]);

    vi.advanceTimersByTime(21_000);
    expect(sent).toEqual(['idle']);
  });

  it('lets an emergency through, committing the half-typed line first', () => {
    // An escape glued onto a half-typed `l` is `ln`, said out loud — the
    // escape never runs. So the player's line is committed first and the
    // move goes out clean behind it. The documented exception to the hold.
    const cleared: string[] = [];
    const q = new CommandQueue(base, {
      send: (command) => sent.push(command),
      clearTypedLine: () => {
        cleared.push('cleared');
        q.noteTyping(false);
      }
    });
    sent = [];
    q.noteTyping(true);
    q.enqueue({ command: 'n', priority: 'emergency' });
    expect(cleared).toEqual(['cleared']);
    expect(sent).toEqual(['n']);
    q.dispose();
  });

  /*
   * An escape put back after `You fumble in confusion!` waits out the server's
   * second. While it waits it is not an emergency that can go now, so it opens
   * the hold for nothing else: an attack glued onto the player's half-typed
   * line is the corruption the hold exists to stop.
   */
  it('lets nothing else through the hold while a fumbled emergency waits', () => {
    const cleared: string[] = [];
    const q = new CommandQueue(base, {
      send: (command) => sent.push(command),
      clearTypedLine: () => {
        cleared.push('cleared');
        q.noteTyping(false);
      }
    });
    sent = [];
    q.enqueue({ command: 'n', priority: 'emergency' });
    q.notePrompt();
    expect(q.resendLast('n')).toBe(true);
    q.noteTyping(true);
    q.enqueue({ command: 'aa orc', priority: 'combat' });
    vi.advanceTimersByTime(500);
    expect(sent).toEqual(['n']);
    expect(cleared).toEqual([]);

    // Due once the server's second is served, and the escape goes first.
    vi.advanceTimersByTime(600);
    expect(cleared).toEqual(['cleared']);
    expect(sent.slice(0, 2)).toEqual(['n', 'n']);
    q.dispose();
  });

  it('holds even what the player asked for behind their own half-typed line', () => {
    // A login answer sent through a half-typed username corrupts both.
    queue.noteTyping(true);
    queue.enqueue({ command: 'guest', priority: 'user' });
    expect(sent).toEqual([]);
    queue.noteTyping(false);
    expect(sent).toEqual(['guest']);
  });
});

describe('a re-proposed intent', () => {
  it('keeps the later expiry when coalesced', () => {
    // A standing intent must not die of old age while the player's typing
    // holds the queue: the re-proposal says it still holds.
    queue.noteTyping(true);
    queue.enqueue({
      command: 'pu rat',
      priority: 'combat',
      coalesceKey: 'attack:rat',
      expiresAt: Date.now() + 1_000
    });
    vi.advanceTimersByTime(900);
    queue.enqueue({
      command: 'pu rat',
      priority: 'combat',
      coalesceKey: 'attack:rat',
      expiresAt: Date.now() + 1_000
    });
    vi.advanceTimersByTime(500);
    queue.noteTyping(false);
    expect(sent).toEqual(['pu rat']);
  });
});

/*
 * A word this realm does not have. An unrecognised command on this server
 * family is *said out loud in the room*, so sending one is not a wasted
 * command — it is a broadcast, and a probe on a clock is one per ask for the
 * evening.
 */
describe('a command the realm has no word for', () => {
  const withAnswer = (unavailable: (command: string) => boolean): CommandQueue => {
    sent = [];
    return new CommandQueue(base, { send: (command) => sent.push(command), unavailable });
  };

  it('is refused before it reaches the wire, and says it was', () => {
    const asked: string[] = [];
    const q = withAnswer((command) => {
      asked.push(command);
      return command === 'rm';
    });
    expect(q.enqueue({ command: 'rm', priority: 'probe' })).toBe(false);
    expect(q.enqueue({ command: 'st', priority: 'probe' })).toBe(true);
    expect(sent).toEqual(['st']);
    expect(asked).toEqual(['rm', 'st']);
    q.dispose();
  });

  /*
   * The player may be finding out, and they outrank automation everywhere else
   * in this class too. Nothing typed is ever held back on the client's opinion
   * of what the realm knows.
   */
  it('never refuses the person at the keyboard', () => {
    const q = withAnswer(() => true);
    expect(q.enqueue({ command: 'rm', priority: 'user' })).toBe(true);
    expect(sent).toEqual(['rm']);
    q.dispose();
  });

  /* No answerer at all is "the realm has every word", the behaviour before. */
  it('sends everything when nobody is answering', () => {
    queue.enqueue({ command: 'rm', priority: 'probe' });
    expect(sent).toEqual(['rm']);
  });
});

describe('the master switch', () => {
  it('drops automation when disabled but still passes the player through', () => {
    const off = make({ enabled: false });
    expect(off.enqueue({ command: 'st', priority: 'probe' })).toBe(false);
    expect(off.enqueue({ command: 'n', priority: 'user' })).toBe(true);
    expect(sent).toEqual(['n']);
    off.dispose();
  });

  /* The keep-alive serves the connection, not the character — see `keepsLink`. */
  it('passes the keep-alive, in its own band, and nothing else of automation’s', () => {
    const off = make({ enabled: false });
    expect(off.enqueue({ command: '', priority: 'idle', keepsLink: true })).toBe(true);
    expect(off.enqueue({ command: 'l', priority: 'idle' })).toBe(false);
    expect(sent).toEqual(['']);
    off.dispose();
  });
});

/*
 * 2026-09-18: a keep-alive every 45 seconds for seven hours into a socket
 * that had closed, each one filed as sent and reported unanswered.
 */
describe('a closed socket', () => {
  it('takes nothing and sends nothing until one is open again', () => {
    let open = true;
    sent = [];
    const gated = new CommandQueue(base, {
      send: (command) => sent.push(command),
      connected: () => open
    });
    expect(gated.enqueue({ command: 'st', priority: 'probe' })).toBe(true);
    open = false;
    expect(gated.enqueue({ command: '', priority: 'idle' })).toBe(false);
    expect(gated.enqueue({ command: 'n', priority: 'user' })).toBe(false);
    gated.notePrompt();
    vi.advanceTimersByTime(5000);
    expect(sent).toEqual(['st']);
    open = true;
    expect(gated.enqueue({ command: 'i', priority: 'probe' })).toBe(true);
    expect(sent).toEqual(['st', 'i']);
    gated.dispose();
  });

  it('sends nothing already queued once the socket has gone', () => {
    let open = true;
    sent = [];
    const gated = new CommandQueue(base, {
      send: (command) => sent.push(command),
      connected: () => open
    });
    // The window is two: the third waits for a prompt's credit.
    for (const command of ['a', 'b', 'c']) gated.enqueue({ command, priority: 'probe' });
    vi.advanceTimersByTime(100);
    expect(sent).toEqual(['a', 'b']);
    open = false;
    gated.notePrompt();
    vi.advanceTimersByTime(5000);
    expect(sent).toEqual(['a', 'b']);
    gated.dispose();
  });
});

/*
 * Rayzor on Paradigm, 2026-11-10: a walk back for Brakkle sent `sn` behind the
 * username, the server read it as the password, and the password went out at
 * the next username prompt.
 */
describe('a character not in the realm', () => {
  it('takes the login answer and the typed line, and nothing automated until a status line', () => {
    let inRealm = false;
    sent = [];
    const gated = new CommandQueue(base, {
      send: (command) => sent.push(command),
      inRealm: () => inRealm
    });
    // Positive control: the gate is open to the login's own band.
    expect(gated.offer({ command: 'rayzor', priority: 'user' })).toBe('queued');
    expect(gated.offer({ command: 'sn', priority: 'movement' })).toBe('not-in-realm');
    expect(gated.offer({ command: '', priority: 'idle', keepsLink: true })).toBe('not-in-realm');
    gated.notePrompt();
    vi.advanceTimersByTime(5000);
    expect(sent).toEqual(['rayzor']);
    inRealm = true;
    expect(gated.offer({ command: 'sn', priority: 'movement' })).toBe('queued');
    gated.notePrompt();
    vi.advanceTimersByTime(5000);
    expect(sent).toEqual(['rayzor', 'sn']);
    gated.dispose();
  });
});

describe('snapshot', () => {
  it('reports depth and what is waiting, for the decision trace', () => {
    queue.enqueue({ command: 'a', priority: 'probe', reason: 'entering the realm' });
    queue.enqueue({ command: 'b', priority: 'idle', reason: 'idle' });
    queue.enqueue({ command: 'c', priority: 'idle' });

    const snapshot = queue.snapshot;
    expect(snapshot.inFlight).toBe(1);
    expect(snapshot.depth).toBe(2);
    expect(snapshot.pending.map((p) => p.command)).toContain('b');
    expect(snapshot.pending.find((p) => p.command === 'b')?.reason).toBe('idle');
  });

  /*
   * The trace is drawn, not only written down.
   *
   * This snapshot is what the Automation card and the status rail show, and
   * `SessionManager` republishes it on every block — so a login answer waiting
   * out the typing hold or the pacing gap put the filled password on screen in
   * full until it drained. `reportable` never sees a pending intent.
   */
  it('masks a command carrying a credential while it waits', () => {
    queue.enqueue({ command: 'first', priority: 'probe' });
    queue.enqueue({ command: 'login vaelor hunter2', priority: 'user', secret: true });

    const pending = queue.snapshot.pending;
    expect(pending.map((intent) => intent.command)).not.toContain('login vaelor hunter2');
    expect(pending.at(-1)?.command).toMatch(/^•+$/);
    // Fixed width, so the length of what it hides is not recorded either.
    expect(pending.at(-1)?.command).toBe(MASKED_COMMAND);
  });
});

describe('the gap and what it is for', () => {
  it('does not pause before a command when nothing is outstanding', () => {
    /*
     * The gap stops commands stacking up on a server that is still working.
     * With nothing in flight the server is idle and waiting, so there is
     * nothing to stack and the pause is pure latency — which is what made the
     * login, a strict request/response exchange, slower than it needed to be.
     */
    queue.enqueue({ command: 'a', priority: 'probe' });
    expect(sent).toEqual(['a']);

    queue.notePrompt();
    queue.enqueue({ command: 'b', priority: 'probe' });
    expect(sent).toEqual(['a', 'b']);
  });

  it('still paces a burst, where commands would stack', () => {
    // Two enqueued at once: the second has something outstanding ahead of it.
    queue.enqueue({ command: 'a', priority: 'probe' });
    queue.enqueue({ command: 'b', priority: 'probe' });
    expect(sent).toEqual(['a']);

    vi.advanceTimersByTime(100);
    expect(sent).toEqual(['a', 'b']);
  });

  /*
   * Cretin on OCI, 2026-12-12 06:00:54 UTC: `msto` went 29 ms behind `flas`,
   * on the next prompt, and the bats' round began in between.
   */
  it("sends a fight's command behind one in flight without the gap", () => {
    queue.enqueue({ command: 'wear crimson earrings', priority: 'combat' });
    queue.enqueue({ command: 'flas', priority: 'combat' });
    expect(sent).toEqual(['wear crimson earrings', 'flas']);
  });

  it('sends an escape behind one in flight without the gap', () => {
    queue.enqueue({ command: 'st', priority: 'probe' });
    queue.enqueue({ command: 'n', priority: 'emergency' });
    expect(sent).toEqual(['st', 'n']);
  });

  it('asks the second of two whether it is still wanted behind the first', () => {
    let wanted = true;
    queue.enqueue({
      command: 'flas',
      priority: 'combat',
      onSent: () => {
        wanted = false;
      }
    });
    queue.enqueue({ command: 'heal', priority: 'combat', stillWanted: () => wanted });
    queue.enqueue({ command: 'msto', priority: 'combat' });
    // The typing hold kept all three; released, they go in one pass, and the heal is dropped in it.
    expect(sent).toEqual(['flas', 'msto']);
  });

  it("still holds a fight's command at the window", () => {
    for (const command of ['a', 'b', 'c']) queue.enqueue({ command, priority: 'combat' });
    expect(sent).toEqual(['a', 'b']);
    queue.notePrompt();
    expect(sent).toEqual(['a', 'b', 'c']);
  });

  it("sends what goes right behind a command in that command's write, past the window", () => {
    queue.enqueue({ command: 'wear crimson earrings', priority: 'combat' });
    queue.enqueue({
      command: 'flas',
      priority: 'combat',
      onSent: () => queue.enqueue({ command: 'msto', priority: 'combat', rightBehind: true })
    });
    // The window is two: the wear and the precast fill it, and the room spell goes with them.
    expect(sent).toEqual(['wear crimson earrings', 'flas', 'msto']);
    // A probe behind them waits for the window as before.
    queue.enqueue({ command: 'st', priority: 'probe' });
    vi.advanceTimersByTime(500);
    expect(sent).toHaveLength(3);
  });

  it('holds what goes right behind a command while the player is typing', () => {
    queue.noteTyping(true);
    queue.enqueue({ command: 'msto', priority: 'combat', rightBehind: true });
    expect(sent).toEqual([]);
    queue.noteTyping(false);
    expect(sent).toEqual(['msto']);
  });
});

/*
 * A command the server threw away — todo 02, reported 2026-09-06.
 *
 * `You fumble in confusion!` is `ActionFigure.CheckConfusion` discarding
 * whatever was sent at the top of `Player.HandleCommand`. Nothing acted on it,
 * so the decision that produced it still holds; the reported transcript shows
 * a loop's `e` fumbled, nothing re-sent, and the walk waiting out its
 * eight-second deadline and giving up.
 */
describe('putting back a command the realm threw away', () => {
  it('sends it again, after the delay the server imposes', () => {
    queue.enqueue({ command: 'e', priority: 'movement' });
    expect(sent).toEqual(['e']);

    expect(queue.resendLast('e')).toBe(true);
    // Not on the status line that follows the fumble: the character is inside
    // the server's own 1,000ms wait.
    vi.advanceTimersByTime(500);
    expect(sent).toEqual(['e']);

    vi.advanceTimersByTime(600);
    expect(sent).toEqual(['e', 'e']);
  });

  /* A talk-box line's command is the player's, and a lost one breaks the path. */
  it('puts back one of a talk-box line’s commands, still the player’s', () => {
    queue.enqueue({ command: 's', priority: 'user', typed: true });
    expect(sent).toEqual(['s']);
    expect(queue.resendLast('s')).toBe(true);
    expect(queue.snapshot.pending).toEqual([
      expect.objectContaining({ command: 's', priority: 'user', typed: true })
    ]);
  });

  /*
   * The echo is the server's own statement of which command it is answering.
   * A mismatch means the fumbled one was not what this queue sent — the player
   * typed it — and replaying automation's last command instead would send a
   * move nobody asked for.
   */
  it('refuses when the fumbled command is not the one it sent', () => {
    queue.enqueue({ command: 'e', priority: 'movement' });
    expect(queue.resendLast('bank')).toBe(false);
    expect(queue.resendLast(null)).toBe(false);
    vi.advanceTimersByTime(2000);
    expect(sent).toEqual(['e']);
  });

  it('has nothing to put back before anything has been sent', () => {
    expect(queue.resendLast('e')).toBe(false);
  });

  /* Once per send: a second fumble re-arms it from the resend, so confusion
     eating four in a row is four resends and never a loop over one intent. */
  it('puts one command back once', () => {
    queue.enqueue({ command: 'e', priority: 'movement' });
    expect(queue.resendLast('e')).toBe(true);
    expect(queue.resendLast('e')).toBe(false);
    vi.advanceTimersByTime(2000);
    expect(sent).toEqual(['e', 'e']);
    // And the resend is itself resendable, which is what makes a run of
    // fumbles recoverable rather than one.
    expect(queue.resendLast('e')).toBe(true);
    vi.advanceTimersByTime(2000);
    expect(sent).toEqual(['e', 'e', 'e']);
  });

  /*
   * A stun throws away every command until it wears off (2026-12-09, Festus:
   * `aa small fachan brute` sent four times into one stun, each answered
   * `You are stunned!`). Held until the wear-off, then the server's second.
   */
  it('holds a command a stun threw away until the stun wears off', () => {
    const attack: Intent = { command: 'aa brute', priority: 'combat', coalesceKey: 'attack' };
    queue.enqueue(attack);
    expect(queue.resendLast('aa brute', true)).toBe(true);
    vi.advanceTimersByTime(5000);
    expect(sent).toEqual(['aa brute']);
    // A second proposal joins the one held rather than going out into the stun.
    expect(queue.offer(attack)).toBe('joined');

    expect(queue.stunEnded()).toEqual(['aa brute']);
    vi.advanceTimersByTime(1);
    expect(sent).toEqual(['aa brute', 'aa brute']);
    // Released once: a second wear-off has nothing left to send.
    expect(queue.stunEnded()).toEqual([]);
  });

  it('sends a stunned command at the ceiling when no wear-off is read', () => {
    queue.enqueue({ command: 'aa brute', priority: 'combat' });
    expect(queue.resendLast('aa brute', true)).toBe(true);
    vi.advanceTimersByTime(tuning().queue.stunHoldMs - 100);
    expect(sent).toEqual(['aa brute']);
    vi.advanceTimersByTime(200);
    expect(sent).toEqual(['aa brute', 'aa brute']);
    expect(notices).toContain(t('automation.queue.stunUnread', { command: 'aa brute' }));
  });

  it('masks a login answer a stun held', () => {
    queue.enqueue({ command: 'hunter2', priority: 'combat', secret: true });
    expect(queue.resendLast('hunter2', true)).toBe(true);
    expect(queue.stunEnded()).toEqual([MASKED_COMMAND]);
  });

  /* The wear-off can come inside the server's second after the last fumble. */
  it('keeps the server’s second after the fumble when the stun ends at once', () => {
    queue.enqueue({ command: 'aa brute', priority: 'combat' });
    expect(queue.resendLast('aa brute', true)).toBe(true);
    expect(queue.stunEnded()).toEqual(['aa brute']);
    vi.advanceTimersByTime(500);
    expect(sent).toEqual(['aa brute']);
    vi.advanceTimersByTime(600);
    expect(sent).toEqual(['aa brute', 'aa brute']);
  });

  /*
   * Festus, 2026-12-10: a `grze` held for a stun was dropped while it waited,
   * the round's cast being spent, and nothing went at the wear-off. A held
   * command is asked whether it is still wanted when it is due to go.
   */
  it('asks a stunned command whether it is still wanted only once it is due', () => {
    let wanted = true;
    queue.enqueue({ command: 'grze', priority: 'combat', stillWanted: () => wanted });
    wanted = false;
    expect(queue.resendLast('grze', true)).toBe(true);
    vi.advanceTimersByTime(3000);
    wanted = true;
    expect(queue.stunEnded()).toEqual(['grze']);
    vi.advanceTimersByTime(1);
    expect(sent).toEqual(['grze', 'grze']);

    // Unwanted when it comes due, it is dropped as any other is.
    wanted = false;
    expect(queue.resendLast('grze', true)).toBe(true);
    vi.advanceTimersByTime(3000);
    expect(queue.stunEnded()).toEqual(['grze']);
    vi.advanceTimersByTime(1);
    expect(queue.snapshot.pending).toEqual([]);
    expect(sent).toEqual(['grze', 'grze']);
  });

  /* Todo 58: what the send spent is given back once, and spent again by the resend. */
  it('tells the proposer its send was thrown away, then that the resend went', () => {
    const calls: string[] = [];
    queue.enqueue({
      command: 'mend',
      priority: 'combat',
      onSent: () => calls.push('sent'),
      onFumbled: () => calls.push('fumbled')
    });
    expect(queue.resendLast('mend')).toBe(true);
    expect(queue.resendLast('mend')).toBe(false);
    vi.advanceTimersByTime(2000);
    expect(sent).toEqual(['mend', 'mend']);
    expect(calls).toEqual(['sent', 'fumbled', 'sent']);
  });

  /*
   * An escape must never queue behind a walk step serving out a confusion
   * delay: `drain` skips what is not due rather than waiting on it.
   */
  it('does not hold up anything else while it waits', () => {
    queue.enqueue({ command: 'e', priority: 'movement' });
    queue.notePrompt();
    expect(queue.resendLast('e')).toBe(true);

    queue.enqueue({ command: 'w', priority: 'emergency' });
    expect(sent).toEqual(['e', 'w']);
  });

  /*
   * It goes back at the head of its own band — it was decided before
   * everything now queued and keeps its `seq`, which is what says so — but
   * **only among what is due**. An intent that can go now is not held for a
   * second because this one is serving out the server's delay: that is the
   * same refusal that keeps an escape from queueing behind it, and holding the
   * whole queue on an intent nobody is waiting for is worse than reordering
   * two steps of one walk.
   */
  it('lets what is due go while it waits, rather than stalling the queue', () => {
    queue.enqueue({ command: 'e', priority: 'movement' });
    queue.notePrompt();
    expect(queue.resendLast('e')).toBe(true);
    queue.enqueue({ command: 'n', priority: 'movement' });
    queue.enqueue({ command: 's', priority: 'movement' });

    // Both of those are due and the resend is not, so both go first and the
    // resend follows when the server is listening again.
    vi.advanceTimersByTime(2000);
    expect(sent).toEqual(['e', 'n', 's', 'e']);
  });

  /*
   * And **among what is due it keeps its place**, which is the half "at the
   * head" is about: it was decided before everything now queued, so its
   * original `seq` sorts it first. Shown with the queue held by the player's
   * typing, which is what lets the delay run out while nothing drains.
   */
  it('keeps its place among intents that are equally due', () => {
    queue.enqueue({ command: 'e', priority: 'movement' });
    queue.notePrompt();
    expect(queue.resendLast('e')).toBe(true);
    queue.noteTyping(true);
    vi.advanceTimersByTime(2000);
    queue.enqueue({ command: 'n', priority: 'movement' });
    expect(sent).toEqual(['e']);

    queue.noteTyping(false);
    vi.advanceTimersByTime(200);
    expect(sent).toEqual(['e', 'e', 'n']);
  });

  /*
   * Its deadline moves with it. An expiry measured against a send that never
   * ran would drop a command that was never given its chance.
   */
  it('carries its expiry past the delay rather than dying inside it', () => {
    queue.enqueue({ command: 'e', priority: 'movement', expiresAt: Date.now() + 200 });
    expect(queue.resendLast('e')).toBe(true);
    vi.advanceTimersByTime(2000);
    expect(sent).toEqual(['e', 'e']);
  });

  /*
   * What it remembers is bounded by the acknowledgement timeout **on the way
   * in**, not by the fumble that reads it back.
   *
   * The first cut trimmed only inside `resendLast`, which fires while a
   * character is confused and approximately never otherwise — so the list grew
   * one entry per automated command for the life of the session, each holding
   * the `onSent` closure a walk step captures. Roughly 29,000 of them over an
   * unattended night, with every leg walked reachable through them.
   */
  it('forgets a command old enough to have been answered', () => {
    queue.enqueue({ command: 'a', priority: 'probe' });
    vi.advanceTimersByTime(base.pacing.ackTimeoutMs + 200);
    queue.notePrompt();
    queue.enqueue({ command: 'b', priority: 'probe' });

    // `a` is older than the window the server answers in, so a fumble naming
    // it is answering something else entirely.
    expect(queue.resendLast('a')).toBe(false);
    expect(queue.resendLast('b')).toBe(true);
  });

  /* A socket that closed took the fight, the room and the reason with it. */
  it('forgets what it sent when the queue is cleared', () => {
    queue.enqueue({ command: 'e', priority: 'movement' });
    queue.clear();
    expect(queue.resendLast('e')).toBe(false);
  });
});

describe('a screen that is not the command prompt', () => {
  it('empties the queue and refuses everything, the player included', () => {
    queue.enqueue({ command: 'a', priority: 'probe' });
    queue.enqueue({ command: 'b', priority: 'probe' });
    expect(sent).toEqual(['a']);

    expect(queue.hold('the stat screen is up')).toBe(true);
    expect(queue.snapshot.depth).toBe(0);
    expect(queue.holding).toBe('the stat screen is up');

    // Not the escape hatch typing has: a field screen has no command line for
    // an emergency to be sent clean to, and the player's own toolbar press is
    // a command for the realm too.
    queue.enqueue({ command: 'n', priority: 'emergency' });
    queue.enqueue({ command: 'i', priority: 'user' });
    vi.advanceTimersByTime(10_000);
    expect(sent).toEqual(['a']);
  });

  it('is idempotent, so two independent arms announce once', () => {
    expect(queue.hold('you asked to train stats')).toBe(true);
    expect(queue.hold('the stat screen is up')).toBe(false);
    // The first reason stands: it is the one already said out loud.
    expect(queue.holding).toBe('you asked to train stats');
  });

  it('sends again once a prompt says there is a command line', () => {
    queue.hold('the stat screen is up');
    expect(queue.release()).toBe(true);
    expect(queue.release()).toBe(false);

    queue.enqueue({ command: 'rm', priority: 'probe' });
    expect(sent).toEqual(['rm']);
  });

  it('does not outlive the session it was holding for', () => {
    queue.hold('the stat screen is up');
    // What the socket closing, a reconnection and leaving the realm all call.
    queue.clear();
    expect(queue.holding).toBe(null);
    queue.enqueue({ command: 'rm', priority: 'probe' });
    expect(sent).toEqual(['rm']);
  });

  it('reads as standing down while it is up', () => {
    expect(queue.snapshot.suppressed).toBe(false);
    queue.hold('the stat screen is up');
    expect(queue.snapshot.suppressed).toBe(true);
    queue.release();
    expect(queue.snapshot.suppressed).toBe(false);
  });
});

// MajorMUD throws away every line that reaches it before a `top`'s prompt
// (themajorbbs, 2026-11-27): Soul's walk lost its step twice.
describe('a command that swallows what is sent behind it', () => {
  it('sends nothing behind the player’s top until the prompts for the step and the top are both in', () => {
    queue.enqueue({ command: 's', priority: 'movement' });
    queue.notePlayerLine('top');
    queue.enqueue({ command: 'w', priority: 'movement' });

    // The room for `s` comes back first.
    queue.notePrompt();
    vi.advanceTimersByTime(1000);
    expect(sent).toEqual(['s']);

    queue.notePrompt();
    vi.advanceTimersByTime(100);
    expect(sent).toEqual(['s', 'w']);
  });

  it('holds behind its own top as well, keeping what is queued', () => {
    queue.enqueue({ command: 'to 100', priority: 'probe' });
    queue.enqueue({ command: 'i', priority: 'probe' });
    vi.advanceTimersByTime(900);
    expect(sent).toEqual(['to 100']);
    expect(queue.snapshot.depth).toBe(1);

    queue.notePrompt();
    vi.advanceTimersByTime(100);
    expect(sent).toEqual(['to 100', 'i']);
  });

  it('counts a talk-box top once, though it reaches the player’s path too', () => {
    sent = [];
    const q: CommandQueue = new CommandQueue(base, {
      send: (command) => {
        sent.push(command);
        q.notePlayerLine(command);
      }
    });
    q.enqueue({ command: 'top', priority: 'user', typed: true });
    q.enqueue({ command: 'w', priority: 'movement' });
    q.notePrompt();
    vi.advanceTimersByTime(100);
    expect(sent).toEqual(['top', 'w']);
    q.dispose();
  });

  it('lets go after typeAheadHoldMs when the prompt never comes', () => {
    queue.notePlayerLine('top 20');
    queue.enqueue({ command: 'w', priority: 'movement' });
    vi.advanceTimersByTime(4900);
    expect(sent).toEqual([]);
    vi.advanceTimersByTime(200);
    expect(sent).toEqual(['w']);
  });

  it('ignores every other line the player sends, and is lifted by clear', () => {
    queue.notePlayerLine('gossip top');
    queue.enqueue({ command: 'w', priority: 'movement' });
    expect(sent).toEqual(['w']);

    queue.notePlayerLine('top');
    queue.clear();
    queue.enqueue({ command: 'n', priority: 'movement' });
    expect(sent).toEqual(['w', 'n']);
  });
});

// A macro step worked out at its turn (todo 83).
describe('an intent resolved at the send', () => {
  it('asks at the send, sends the first and keeps the rest ahead of later intents', () => {
    let floor = ['torch'];
    queue.enqueue({ command: 'n', priority: 'user' });
    queue.enqueue({
      command: 'get all',
      priority: 'user',
      resolve: () => floor.map((item) => `get ${item}`)
    });
    queue.enqueue({ command: 'equip all', priority: 'user' });
    // Positive control: the floor read is the one at the send, not at the proposal.
    floor = ['sword', 'shield'];
    vi.advanceTimersByTime(100);
    queue.notePrompt();
    vi.advanceTimersByTime(100);
    queue.notePrompt();
    vi.advanceTimersByTime(100);
    queue.notePrompt();
    vi.advanceTimersByTime(100);
    expect(sent).toEqual(['n', 'get sword', 'get shield', 'equip all']);
  });

  it('drops one that stands for nothing now, and sends what follows', () => {
    queue.enqueue({ command: 'a {mob}', priority: 'user', resolve: () => [] });
    queue.enqueue({ command: 'grin', priority: 'user' });
    vi.advanceTimersByTime(100);
    expect(sent).toEqual(['grin']);
    expect(queue.snapshot.depth).toBe(0);
  });
});

describe('what the queue reports refusing', () => {
  it('hands the intent and the reason to the session, once per refusal, and nothing for a taken one', () => {
    const refused: string[] = [];
    const q = new CommandQueue(
      { ...base, enabled: false },
      {
        send: (command) => sent.push(command),
        refused: (intent, why) => refused.push(`${intent.command} ${why}`)
      }
    );
    sent = [];
    expect(q.offer({ command: 'n', priority: 'movement' })).toBe('switched-off');
    expect(q.offer({ command: 'st', priority: 'user' })).toBe('queued');
    expect(refused).toEqual(['n switched-off']);
  });
});

describe('a server that reads one line at a time (MajorMUD)', () => {
  let recorded: Array<string | undefined>;
  let mud: CommandQueue;

  const echo = (text: string): void =>
    mud.noteBlock({ type: 'command-echo', text, terminator: 'newline' });
  const enterRead = (): void => mud.noteBlock({ type: 'unknown', text: '', terminator: 'newline' });

  function majormud(readsInTurn = true): void {
    sent = [];
    recorded = [];
    mud = new CommandQueue(base, {
      send: (command) => sent.push(command),
      notice: (_message, decision) => recorded.push(decision),
      readsInTurn: () => readsInTurn
    });
  }

  beforeEach(() => majormud());
  afterEach(() => mud.dispose());

  it('sends nothing behind a line it has not read, so a typed line is read next', () => {
    mud.enqueue({ command: 'sn', priority: 'movement' });
    mud.enqueue({ command: 'rest', priority: 'probe' });
    vi.advanceTimersByTime(900);
    expect(sent).toEqual(['sn']);

    // The player types while the `sn` is worked off: the `rest` stays behind it.
    mud.notePlayerLine('l n');
    echo('sn');
    vi.advanceTimersByTime(900);
    expect(sent).toEqual(['sn']);

    echo('l n');
    vi.advanceTimersByTime(100);
    expect(sent).toEqual(['sn', 'rest']);
  });

  it('is not released by a prompt repainted for something else', () => {
    mud.enqueue({ command: 'sn', priority: 'movement' });
    mud.enqueue({ command: 'rest', priority: 'probe' });
    mud.notePrompt();
    vi.advanceTimersByTime(500);
    expect(sent).toEqual(['sn']);
  });

  it('reads the echo glued onto a prompt', () => {
    mud.enqueue({ command: 'sn', priority: 'movement' });
    mud.enqueue({ command: 'rest', priority: 'probe' });
    mud.noteBlock({ type: 'status-line', text: '[HP=328/KAI=11]:sn', terminator: 'newline' });
    vi.advanceTimersByTime(100);
    expect(sent).toEqual(['sn', 'rest']);
  });

  it('sends a fight’s command and an escape at once', () => {
    mud.enqueue({ command: 'sn', priority: 'movement' });
    mud.enqueue({ command: 'aa orc', priority: 'combat' });
    expect(sent).toEqual(['sn', 'aa orc']);
  });

  it('writes off a line whose echo never comes', () => {
    mud.enqueue({ command: 'sn', priority: 'movement' });
    mud.enqueue({ command: 'rest', priority: 'probe' });
    vi.advanceTimersByTime(900);
    expect(sent).toEqual(['sn']);
    vi.advanceTimersByTime(200);
    expect(sent).toEqual(['sn', 'rest']);
    expect(recorded).toEqual(['unread-lapsed']);
  });

  it('answers a second look at the room with the Enter not yet read', () => {
    const told: string[] = [];
    mud.enqueue({ command: '', priority: 'probe', coalesceKey: 'loot:floor' });
    mud.enqueue({
      command: '',
      priority: 'probe',
      coalesceKey: 'combat-refresh',
      onSent: () => told.push('look')
    });
    expect(sent).toEqual(['']);
    expect(told).toEqual(['look']);
    expect(recorded).toEqual(['reread-shared']);

    // Read, the first says nothing of what happens next: another look is sent.
    enterRead();
    mud.notePrompt();
    mud.enqueue({ command: '', priority: 'probe', coalesceKey: 'combat-refresh' });
    expect(sent).toEqual(['', '']);
  });

  it('does not take an Enter whose echo never came for the answer to a later look', () => {
    mud.enqueue({ command: '', priority: 'probe' });
    mud.notePlayerLine('');
    vi.advanceTimersByTime(60_000);
    mud.enqueue({ command: '', priority: 'probe' });
    expect(sent).toEqual(['', '']);
    expect(recorded).toEqual(['unread-lapsed', 'unread-lapsed']);
  });

  it('sends one Enter for two looks asked for in the same socket read', () => {
    let readOver: (() => void) | null = null;
    let reading = true;
    sent = [];
    const q = new CommandQueue(base, {
      send: (command) => sent.push(command),
      readsInTurn: () => true,
      afterRead: (then) => {
        if (reading) readOver = then;
        return reading;
      }
    });
    q.enqueue({ command: '', priority: 'probe', coalesceKey: 'loot:floor' });
    q.enqueue({ command: '', priority: 'probe', coalesceKey: 'combat-refresh' });
    expect(sent).toEqual([]);
    reading = false;
    readOver!();
    q.noteBlock({ type: 'unknown', text: '', terminator: 'newline' });
    vi.advanceTimersByTime(900);
    expect(sent).toEqual(['']);
    q.dispose();
  });

  it('answers a login or a menu as before, since no echo is read there', () => {
    let inRealm = false;
    sent = [];
    const q = new CommandQueue(base, {
      send: (command) => sent.push(command),
      readsInTurn: () => true,
      inRealm: () => inRealm
    });
    q.enqueue({ command: 'yang', priority: 'user' });
    q.notePrompt();
    q.enqueue({ command: 'e', priority: 'user' });
    expect(sent).toEqual(['yang', 'e']);

    inRealm = true;
    q.notePrompt();
    q.enqueue({ command: 'st', priority: 'probe' });
    q.enqueue({ command: 'i', priority: 'probe' });
    vi.advanceTimersByTime(900);
    expect(sent).toEqual(['yang', 'e', 'st']);
    q.dispose();
  });

  it('reads a line typed key by key off its Enter alone', () => {
    mud.notePlayerLine('sn');
    mud.enqueue({ command: 'rest', priority: 'probe' });
    expect(sent).toEqual([]);
    enterRead();
    expect(sent).toEqual(['rest']);
  });

  it('always sends the Enter a pause waits for', () => {
    mud.enqueue({ command: '', priority: 'probe' });
    mud.enqueue({ command: '', priority: 'emergency', keepsLink: true, decision: 'output-pause' });
    expect(sent).toEqual(['', '']);
  });

  it('takes one empty line for every Enter typed ahead', () => {
    mud.notePlayerLine('');
    mud.notePlayerLine('');
    mud.enqueue({ command: 'rest', priority: 'probe' });
    expect(sent).toEqual([]);
    enterRead();
    expect(sent).toEqual(['rest']);
  });

  it('does not take the server’s own empty line for an Enter behind another command', () => {
    mud.enqueue({ command: 'i', priority: 'probe' });
    mud.notePlayerLine('');
    mud.enqueue({ command: 'rest', priority: 'probe' });
    enterRead();
    vi.advanceTimersByTime(500);
    expect(sent).toEqual(['i']);
    echo('i');
    enterRead();
    vi.advanceTimersByTime(100);
    expect(sent).toEqual(['i', 'rest']);
  });

  it('paces by the window alone on GreaterMUD, which reads as it receives', () => {
    majormud(false);
    mud.enqueue({ command: '', priority: 'movement' });
    mud.enqueue({ command: '', priority: 'probe' });
    vi.advanceTimersByTime(100);
    expect(sent).toEqual(['', '']);
    expect(recorded).toEqual([]);
  });
});

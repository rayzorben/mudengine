import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { Reconnect } from '../Reconnect';
import { DEFAULT_INTERNAL } from '../../../shared/internal';
import { t } from '../../app/i18n';
import { setTuning } from '../../app/tuning';
import type { ConnectionState, ConnectionTarget } from '../../../shared/types';
import type { DecisionKind } from '../../../shared/decisionSettings';

/**
 * The ladder is asserted against the **shipped** numbers rather than short
 * ones injected for the test. What a player asked for is 0s, 5s, 10s and then
 * 15s, and a test over 5ms steps proves the arithmetic while saying nothing
 * about the schedule anybody actually runs — which is the half `internal.yaml`
 * exists to keep editable and therefore the half worth pinning.
 */
const TARGET: ConnectionTarget = { host: 'realm.example', port: 2427, encoding: 'cp437' };

const state = (over: Partial<ConnectionState> = {}): ConnectionState => ({
  phase: 'closed',
  target: TARGET,
  connectedAt: null,
  detail: null,
  endedBy: 'realm',
  negotiated: {
    localEnabled: [],
    remoteEnabled: [],
    binary: false,
    suppressGoAhead: false,
    remoteEcho: false
  },
  ...over
});

let dials: ConnectionTarget[] = [];
let notices: string[] = [];
/** The decision each notice was said about, in order. */
let kinds: Array<DecisionKind | undefined> = [];
let enabled = true;
/** The character's `reconnectTries`: 0 never stops. */
let maxTries = 0;
/** Whether the low-lives hold answers yes; how many times it was asked. */
let held = false;
let heldAsks = 0;
/** How many times the host was told the retry state moved. */
let changes = 0;
/** What the next dial reports back. A retry follows anything but `connected`. */
let answer: ConnectionState = state({ phase: 'error' });

function build(): Reconnect {
  return new Reconnect({
    enabled: () => enabled,
    maxTries: () => maxTries,
    held: () => {
      heldAsks += 1;
      return held;
    },
    dial: (target) => {
      dials.push(target);
      return Promise.resolve(answer);
    },
    changed: () => {
      changes += 1;
    },
    notice: (message, decision) => {
      notices.push(message);
      kinds.push(decision);
    }
  });
}

/**
 * A session that connected, held for `heldMs`, and then lost its socket.
 *
 * The two states are what the host feeds through `observe`, in the order the
 * manager publishes them — the second is the one that nulls `connectedAt`, and
 * reading the clock from it rather than from the first is the mistake this
 * helper exists to make impossible to write by accident.
 */
function drop(reconnect: Reconnect, heldMs: number): void {
  reconnect.observe(state({ phase: 'connected', connectedAt: Date.now() - heldMs }));
  reconnect.observe(state({ phase: 'closed' }));
  reconnect.lost(null);
}

beforeEach(() => {
  vi.useFakeTimers();
  dials = [];
  notices = [];
  kinds = [];
  enabled = true;
  maxTries = 0;
  held = false;
  heldAsks = 0;
  changes = 0;
  answer = state({ phase: 'error' });
});

afterEach(() => {
  vi.useRealTimers();
  setTuning(DEFAULT_INTERNAL.tuning);
});

describe('a lost connection', () => {
  it('dials at once, then waits 5s, 10s and 15s for as long as it takes', async () => {
    const reconnect = build();
    drop(reconnect, 60_000);

    // Nothing is dialled from inside the close itself: `lost` is called while
    // the socket is still being torn down, so even the immediate attempt goes
    // through a timer.
    expect(dials).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(0);
    expect(dials).toHaveLength(1);

    // Each attempt reports `error`, so the next rung is scheduled from it.
    for (const wait of [5_000, 10_000, 15_000, 15_000]) {
      const before = dials.length;
      await vi.advanceTimersByTimeAsync(wait - 1);
      expect(dials).toHaveLength(before);
      await vi.advanceTimersByTimeAsync(1);
      expect(dials).toHaveLength(before + 1);
    }
    expect(dials.every((target) => target === TARGET)).toBe(true);
  });

  it('carries the ladder across a connection that did not hold', async () => {
    /*
     * Every dial *succeeds* here, and every connection is dropped a second
     * later — a full BBS, or a realm rebooting. This is the shape that would
     * dial somebody else's host as fast as TCP allows if a socket merely
     * opening were taken as the outage ending.
     */
    const reconnect = build();
    answer = state({ phase: 'connected', connectedAt: Date.now() });
    drop(reconnect, 60_000);

    await vi.advanceTimersByTimeAsync(0);
    expect(dials).toHaveLength(1);

    for (const wait of [5_000, 10_000, 15_000]) {
      drop(reconnect, 1_000);
      const before = dials.length;
      await vi.advanceTimersByTimeAsync(wait - 1);
      expect(dials).toHaveLength(before);
      await vi.advanceTimersByTimeAsync(1);
      expect(dials).toHaveLength(before + 1);
    }
  });

  it('starts the ladder over once a connection has settled', async () => {
    const reconnect = build();
    answer = state({ phase: 'connected', connectedAt: Date.now() });
    drop(reconnect, 60_000);
    await vi.advanceTimersByTimeAsync(0);
    expect(dials).toHaveLength(1);

    // One rung in, and then a connection that held past `settledMs`: the outage
    // ended with it, so the next loss is dialled at once rather than after 10s.
    drop(reconnect, 1_000);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(dials).toHaveLength(2);

    drop(reconnect, DEFAULT_INTERNAL.tuning.reconnect.settledMs);
    await vi.advanceTimersByTimeAsync(0);
    expect(dials).toHaveLength(3);
  });

  /* Over SSH the password goes out with the dial, so a ladder would send a wrong one for ever. */
  it('stops at a dial the SSH server refused, where one that failed goes on', async () => {
    const reconnect = build();
    drop(reconnect, 60_000);
    await vi.advanceTimersByTimeAsync(0);
    expect(dials).toHaveLength(1);
    answer = state({ phase: 'error', refused: true });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(dials).toHaveLength(2);

    await vi.advanceTimersByTimeAsync(60_000);
    expect(dials).toHaveLength(2);
    expect(notices.at(-1)).toBe(t('session.reconnect.sshRefused'));
  });

  it('dials where Connect says from then on, the realm’s SSH port put right meanwhile', async () => {
    const reconnect = build();
    drop(reconnect, 60_000);
    const righted = { ...TARGET, sshPort: 2222 };
    expect(reconnect.redials(righted)).toBe(true);
    await reconnect.now(righted);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(dials).toEqual([righted, righted]);
  });

  it('stops at the attempt cap and says how to dial again', async () => {
    maxTries = 2;
    const reconnect = build();
    drop(reconnect, 60_000);

    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(dials).toHaveLength(2);

    await vi.advanceTimersByTimeAsync(60_000);
    expect(dials).toHaveLength(2);
    expect(notices.at(-1)).toBe(t('session.reconnect.gaveUp'));
  });

  it('never stops at 0 tries, where 2 stopped after two', async () => {
    const reconnect = build();
    drop(reconnect, 60_000);

    await vi.advanceTimersByTimeAsync(0);
    for (let rung = 0; rung < 4; rung += 1) await vi.advanceTimersByTimeAsync(15_000);
    expect(dials.length).toBeGreaterThan(2);
    expect(notices).not.toContain(t('session.reconnect.gaveUp'));
  });

  it('leaves a connection alone once it is up again', async () => {
    const reconnect = build();
    answer = state({ phase: 'connected', connectedAt: Date.now() });
    drop(reconnect, 60_000);

    await vi.advanceTimersByTimeAsync(0);
    expect(dials).toHaveLength(1);
    // Whether it *holds* is the next `lost`'s business, not a second dial's.
    await vi.advanceTimersByTimeAsync(60_000);
    expect(dials).toHaveLength(1);
  });
});

describe('a connection that ended rather than dropped', () => {
  it('is not dialled again when the player left the realm, and is told so', async () => {
    const reconnect = build();
    reconnect.observe(state({ phase: 'connected', connectedAt: Date.now() }));
    reconnect.observe(state({ phase: 'closed' }));
    reconnect.lost('left-realm');

    await vi.advanceTimersByTimeAsync(60_000);
    expect(dials).toHaveLength(0);
    expect(notices).toContain(t('session.reconnect.leftRealm'));
  });

  it('is not dialled again when the realm refused the login', async () => {
    const reconnect = build();
    reconnect.observe(state({ phase: 'connected', connectedAt: Date.now() }));
    reconnect.observe(state({ phase: 'closed' }));
    reconnect.lost('login-refused');

    await vi.advanceTimersByTimeAsync(60_000);
    expect(dials).toHaveLength(0);
    expect(notices).toContain(t('session.reconnect.loginRefused'));
  });

  it('waits out a lockout and 15s more, then dials once', async () => {
    answer = state({ phase: 'connected', connectedAt: Date.now() });
    const reconnect = build();
    reconnect.observe(state({ phase: 'connected', connectedAt: Date.now() }));
    reconnect.observe(state({ phase: 'closed' }));
    reconnect.lost({ lockedOutMinutes: 3 });

    expect(notices).toEqual([t('session.reconnect.lockedOut', { minutes: 3, seconds: 15 })]);
    expect(reconnect.pending).toBe(true);
    await vi.advanceTimersByTimeAsync(3 * 60_000 + 14_999);
    expect(dials).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(dials).toEqual([TARGET]);
    expect(reconnect.pending).toBe(false);
  });

  it('waits again by the new figure when the redial is locked out too', async () => {
    answer = state({ phase: 'connected', connectedAt: Date.now() });
    const reconnect = build();
    for (const round of [1, 2, 3, 4, 5, 6]) {
      reconnect.observe(state({ phase: 'connected', connectedAt: Date.now() }));
      reconnect.observe(state({ phase: 'closed' }));
      reconnect.lost({ lockedOutMinutes: 1 });
      await vi.advanceTimersByTimeAsync(75_000);
      expect(dials).toHaveLength(round);
    }
    expect(notices).not.toContain(t('session.reconnect.keptDropping', { count: 5 }));
  });

  it('dials a locked-out character at once on Connect, and not again when the wait ends', async () => {
    answer = state({ phase: 'connected', connectedAt: Date.now() });
    const reconnect = build();
    reconnect.observe(state({ phase: 'closed' }));
    reconnect.lost({ lockedOutMinutes: 15 });
    expect(reconnect.redials(TARGET)).toBe(true);

    await reconnect.now(TARGET);
    reconnect.observe(answer);
    await vi.advanceTimersByTimeAsync(16 * 60_000);
    expect(dials).toHaveLength(1);
  });

  it('is called off through a lockout by Stop reconnecting', async () => {
    const reconnect = build();
    reconnect.observe(state({ phase: 'closed' }));
    reconnect.lost({ lockedOutMinutes: 1 });
    reconnect.cancel();

    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(dials).toHaveLength(0);
    expect(reconnect.pending).toBe(false);
  });

  it('does not wait out a lockout for a character that does not reconnect', async () => {
    enabled = false;
    const reconnect = build();
    reconnect.observe(state({ phase: 'closed' }));
    reconnect.lost({ lockedOutMinutes: 1 });

    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(dials).toHaveLength(0);
    expect(notices).toEqual([]);
  });

  it('says nothing at all when the character never asked for this', async () => {
    enabled = false;
    const reconnect = build();
    drop(reconnect, 60_000);

    await vi.advanceTimersByTimeAsync(60_000);
    expect(dials).toHaveLength(0);
    expect(notices).toEqual([]);
  });
});

describe('a character low on lives (todo 07)', () => {
  it('dials nothing when the hold answers, and arms no ladder', async () => {
    held = true;
    const reconnect = build();
    drop(reconnect, 60_000);
    expect(heldAsks).toBe(1);
    expect(reconnect.pending).toBe(false);
    expect(notices).not.toContain(t('session.reconnect.now'));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(dials).toHaveLength(0);
  });

  it('asks again before a later rung, and stops there when the answer changed', async () => {
    const reconnect = build();
    drop(reconnect, 60_000);
    await vi.advanceTimersByTimeAsync(0);
    expect(dials).toHaveLength(1);

    held = true;
    await vi.advanceTimersByTimeAsync(5_000);
    // At the loss, before the first rung, and before the second.
    expect(heldAsks).toBe(3);
    expect(dials).toHaveLength(1);
    expect(reconnect.pending).toBe(false);
  });

  it('is not asked about a close the player meant', () => {
    held = true;
    const reconnect = build();
    reconnect.observe(state({ phase: 'closed' }));
    reconnect.lost('left-realm');
    expect(heldAsks).toBe(0);
  });
});

describe('something else taking the connection over', () => {
  it('calls a pending retry off, which is what Disconnect presses', async () => {
    const reconnect = build();
    drop(reconnect, 60_000);
    await vi.advanceTimersByTimeAsync(0);
    expect(dials).toHaveLength(1);
    expect(reconnect.pending).toBe(true);

    reconnect.cancel();
    expect(reconnect.pending).toBe(false);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(dials).toHaveLength(1);
  });

  it('does not schedule another rung after the dial it already sent is called off', async () => {
    // A list rather than a variable: TypeScript narrows one assigned only from
    // inside a callback to `never`, and the workaround for that is noise.
    const settle: Array<(state: ConnectionState) => void> = [];
    const reconnect = new Reconnect({
      enabled: () => enabled,
      maxTries: () => maxTries,
      held: () => held,
      dial: (target) => {
        dials.push(target);
        return new Promise<ConnectionState>((resolve) => settle.push(resolve));
      },
      changed: () => {
        changes += 1;
      },
      notice: (message) => notices.push(message)
    });

    drop(reconnect, 60_000);
    await vi.advanceTimersByTimeAsync(0);
    expect(dials).toHaveLength(1);

    // The player pressed Connect while this dial was still in flight. The
    // answer that arrives afterwards belongs to an outage nobody is running.
    reconnect.cancel();
    settle[0]?.(state({ phase: 'error' }));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(dials).toHaveLength(1);
  });

  it('abandons a retry that would fire into a live connection', async () => {
    const reconnect = build();
    drop(reconnect, 60_000);
    await vi.advanceTimersByTimeAsync(0);
    expect(dials).toHaveLength(1);

    // The player dialled by hand during the 5s wait. Firing now would tear down
    // the socket they just made.
    reconnect.observe(state({ phase: 'connected', connectedAt: Date.now() }));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(dials).toHaveLength(1);
  });

  /*
   * **Switching the setting off reaches a ladder already running.**
   *
   * `enabled()` is a callback for exactly this, and it was consulted only when
   * the socket dropped — so the answer was fixed at the moment of the drop and
   * the ladder then ran to `reconnectTries` (none, as shipped) whatever the profile said
   * afterwards. With nothing on screen offering to stop it, that is a client
   * dialling a realm all night with credentials somebody has untick-ed.
   */
  it('stops when the character stops wanting it, mid-ladder', async () => {
    const reconnect = build();
    drop(reconnect, 60_000);
    await vi.advanceTimersByTimeAsync(0);
    expect(dials).toHaveLength(1);

    enabled = false;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(dials).toHaveLength(1);
    expect(notices).toContain(t('session.reconnect.switchedOff'));
    expect(kinds.at(-1)).toBe('reconnect');
    expect(reconnect.pending).toBe(false);
  });

  /*
   * **A server that accepts and hangs up is bounded far lower than an outage.**
   *
   * The realm this client ships pointed at is a MajorMUD behind a BBS, and
   * `login-failed` has exactly one pattern — GreaterMUD's wording. A front end
   * that answers a refused password in its own words and then drops the line
   * arrives here as an ordinary loss with nothing to stand the ladder down, so
   * without this the credentials go back out every fifteen seconds for as long
   * as the client is left running.
   */
  it('gives up when the realm keeps accepting and dropping', async () => {
    setTuning({
      ...DEFAULT_INTERNAL.tuning,
      reconnect: { ...DEFAULT_INTERNAL.tuning.reconnect, maxFlaps: 3 }
    });
    const reconnect = build();
    answer = state({ phase: 'connected', connectedAt: Date.now() });

    // Three connections, each dropped a second after it opened.
    drop(reconnect, 60_000);
    await vi.advanceTimersByTimeAsync(0);
    drop(reconnect, 1_000);
    await vi.advanceTimersByTimeAsync(5_000);
    drop(reconnect, 1_000);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(dials).toHaveLength(3);

    drop(reconnect, 1_000);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(dials).toHaveLength(3);
    expect(notices).toContain(t('session.reconnect.keptDropping', { count: 3 }));
  });

  /*
   * A login hung up short of the realm sat a minute at a menu first, which is
   * longer than `settledMs`. Read as settled, a login that stops at the same
   * menu every time was dialled back at once, for ever, with the account.
   */
  it('counts a login hung up short of the realm as a drop, however long it sat there', async () => {
    setTuning({
      ...DEFAULT_INTERNAL.tuning,
      reconnect: { ...DEFAULT_INTERNAL.tuning.reconnect, maxFlaps: 3 }
    });
    const reconnect = build();
    answer = state({ phase: 'connected', connectedAt: Date.now() });
    const stalled = (): void => {
      reconnect.observe(state({ phase: 'connected', connectedAt: Date.now() - 65_000 }));
      reconnect.observe(state({ phase: 'closed' }));
      reconnect.lost(null, true);
    };

    stalled();
    await vi.advanceTimersByTimeAsync(0);
    stalled();
    await vi.advanceTimersByTimeAsync(5_000);
    // The positive control: the first two were dialled back.
    expect(dials).toHaveLength(2);

    stalled();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(dials).toHaveLength(2);
    expect(notices).toContain(t('session.reconnect.keptStalling', { count: 3 }));
  });

  /* And an outage never flaps: it refuses or never answers, so it never gets a
     socket to be dropped from. That is the case asked to run unbounded. */
  it('does not count a dial that never connected as a drop', async () => {
    setTuning({
      ...DEFAULT_INTERNAL.tuning,
      reconnect: { ...DEFAULT_INTERNAL.tuning.reconnect, maxFlaps: 2 }
    });
    const reconnect = build();
    drop(reconnect, 60_000);
    // Every attempt fails to connect; the ladder runs on regardless.
    await vi.advanceTimersByTimeAsync(0);
    for (const wait of [5_000, 10_000, 15_000, 15_000, 15_000]) {
      await vi.advanceTimersByTimeAsync(wait);
    }
    expect(dials.length).toBeGreaterThanOrEqual(6);
    expect(notices).not.toContain(t('session.reconnect.keptDropping', { count: 2 }));
  });

  /* The rail draws it and the tab's dial acts on it, so it has to be told. */
  it('tells the host when a retry is armed and when it is called off', async () => {
    const reconnect = build();
    expect(changes).toBe(0);
    drop(reconnect, 60_000);
    expect(reconnect.pending).toBe(true);
    expect(changes).toBeGreaterThan(0);

    const armed = changes;
    reconnect.cancel();
    expect(reconnect.pending).toBe(false);
    expect(changes).toBeGreaterThan(armed);
  });

  it('releases its timer on dispose', async () => {
    const reconnect = build();
    drop(reconnect, 60_000);
    reconnect.dispose();
    expect(reconnect.pending).toBe(false);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(dials).toHaveLength(0);
  });
});

/* 2026-11-12: a redeploy landed in the realm's nightly cleanup, Connect on
   Start's one dial got no answer, and the character stayed offline. */
describe('a dial somebody asked for', () => {
  /** A dial that resolved as `answer`, published to the ladder as the host does. */
  async function asked(reconnect: Reconnect): Promise<ConnectionState> {
    const result = await reconnect.start(TARGET);
    reconnect.observe(result);
    return result;
  }

  it('dials again after 5s, 10s and 15s when it never connects', async () => {
    const reconnect = build();
    await asked(reconnect);
    expect(dials).toHaveLength(1);
    expect(reconnect.pending).toBe(true);

    for (const wait of [5_000, 10_000, 15_000]) {
      const before = dials.length;
      await vi.advanceTimersByTimeAsync(wait - 1);
      expect(dials).toHaveLength(before);
      await vi.advanceTimersByTimeAsync(1);
      expect(dials).toHaveLength(before + 1);
    }
  });

  it('arms nothing once it connects', async () => {
    answer = state({ phase: 'connected', connectedAt: Date.now() });
    const reconnect = build();
    await asked(reconnect);
    expect(reconnect.pending).toBe(false);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(dials).toHaveLength(1);
  });

  it('dials once when the character does not reconnect', async () => {
    enabled = false;
    const reconnect = build();
    await asked(reconnect);
    expect(reconnect.pending).toBe(false);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(dials).toHaveLength(1);
    expect(notices).toHaveLength(0);
  });

  it('counts itself against the attempt cap', async () => {
    maxTries = 2;
    const reconnect = build();
    await asked(reconnect);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(dials).toHaveLength(2);
    expect(notices).toContain(t('session.reconnect.gaveUp'));
  });

  it('is called off by Disconnect while its first answer is owed', async () => {
    let answerDial: (value: ConnectionState) => void = () => undefined;
    const reconnect = new Reconnect({
      enabled: () => true,
      maxTries: () => 0,
      held: () => false,
      dial: (target) => {
        dials.push(target);
        return new Promise((resolve) => {
          answerDial = resolve;
        });
      },
      changed: () => undefined,
      notice: (message) => notices.push(message)
    });
    const dialled = reconnect.start(TARGET);
    reconnect.cancel();
    answerDial(state({ phase: 'error' }));
    await dialled;
    // Positive control: the answer arrived and was read.
    await vi.advanceTimersByTimeAsync(60_000);
    expect(dials).toHaveLength(1);
    expect(reconnect.pending).toBe(false);
  });
});

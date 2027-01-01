import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CommandQueue } from '../CommandQueue';
import { Routines } from '../Routines';
import { t } from '../../app/i18n';
import { DEFAULT_CONFIG, type AutomationConfig } from '../../../shared/config';
import { EMPTY_CHARACTER, type CharacterState } from '../../../shared/character';
import { SET_STATLINE } from '../../../shared/statline';
import { NO_PLAYERS, observe } from '../../../shared/players';
import { DEFAULT_INTERNAL } from '../../../shared/internal';
import type { DecisionKind } from '../../../shared/decisionSettings';
import type { RealmOption } from '../../../shared/realmOptions';
import { domainOf, type Block } from '../../../shared/blocks';

/** Nothing sends: what matters here is what was *queued* and in which band. */
function make(
  overrides: Partial<AutomationConfig> = {},
  ground: { down: boolean } = { down: false }
): {
  routines: Routines;
  queue: CommandQueue;
  notices: string[];
  /** Each notice's decision, in step with `notices`. */
  kinds: Array<DecisionKind | undefined>;
} {
  const config: AutomationConfig = {
    ...DEFAULT_CONFIG.automation,
    enabled: true,
    idle: { ...DEFAULT_CONFIG.automation.idle, enabled: false },
    ...overrides
  };
  const notices: string[] = [];
  const kinds: Array<DecisionKind | undefined> = [];
  // A window of zero holds everything: the queue is being inspected, not drained.
  const queue = new CommandQueue(
    { ...config, pacing: { ...config.pacing, window: 0 } },
    { send: () => {} }
  );
  return {
    routines: new Routines(config, queue, {
      notice: (m, decision) => {
        notices.push(m);
        kinds.push(decision);
      },
      onTheGround: () => ground.down
    }),
    queue,
    notices,
    kinds
  };
}

const inRealm: CharacterState = { ...EMPTY_CHARACTER, phase: 'in-game' };
/** The asks with `abil` off, for a test that counts every other command sent. */
const QUIET = { ...DEFAULT_CONFIG.automation.asks, abilities: false };

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

/*
 * The realm answers almost nothing unprompted: no health maximum, no level, no
 * inventory. The entry probe is how a freshly connected client stops showing
 * dashes.
 */
describe('asking the realm on the way in', () => {
  it('asks once, on the transition into the realm', () => {
    const { routines, queue } = make();
    routines.onCharacter(inRealm);
    const asked = queue.snapshot.pending.length;
    expect(asked).toBeGreaterThan(0);
    routines.onCharacter(inRealm);
    expect(queue.snapshot.pending).toHaveLength(asked);
  });

  it('asks nothing before the realm is reached', () => {
    const { routines, queue } = make();
    routines.onCharacter({ ...EMPTY_CHARACTER, phase: 'authenticating' });
    expect(queue.snapshot.pending).toHaveLength(0);
  });

  it('says nothing while automation is off', () => {
    const { routines, queue } = make({ enabled: false });
    routines.onCharacter(inRealm);
    expect(queue.snapshot.pending).toHaveLength(0);
  });
});

/*
 * The party roster is the only place another character's health is visible, and
 * it is only as current as the last `party` — so a card that waits for somebody
 * to type one is a card that is empty at exactly the moment it became worth
 * having.
 */
describe('asking what the party is', () => {
  it('asks when the party changes', () => {
    const { routines, queue } = make();
    routines.onPartyChanged();
    expect(queue.snapshot.pending.map((intent) => intent.command)).toContain('party');
  });

  /* Somebody inviting three people in one breath asks once. */
  it('asks once however many times it changes', () => {
    const { routines, queue } = make();
    routines.onPartyChanged();
    routines.onPartyChanged();
    routines.onPartyChanged();
    expect(queue.snapshot.pending.filter((i) => i.command === 'party')).toHaveLength(1);
  });

  it('asks in the probe band, below anything the player is doing', () => {
    const { routines, queue } = make();
    routines.onPartyChanged();
    expect(queue.snapshot.pending.find((i) => i.command === 'party')?.priority).toBe('probe');
  });

  it('says nothing when automation is off', () => {
    const { routines, queue } = make({ enabled: false });
    routines.onPartyChanged();
    expect(queue.snapshot.pending).toHaveLength(0);
  });

  /* An empty setting is somebody saying "never ask", which is a real answer. */
  it('says nothing when the command is empty', () => {
    const { routines, queue } = make({ onPartyChange: '' });
    routines.onPartyChanged();
    expect(queue.snapshot.pending).toHaveLength(0);
  });
});

/*
 * A name arriving without a listing to explain it -- entering the realm, or
 * walking into a room -- is worth resolving. Asking `who` per arrival would be
 * one per adventurer in a busy room, so it is debounced rather than deferred:
 * the first asks, and every arrival inside the window is answered by that same
 * listing.
 *
 * It waited for the idle tick alone until 2026-09-02, which needed
 * `idle.enabled` *and* a character that had stopped doing anything -- so a
 * character that fights and walks all evening never asked, and the roster
 * stayed as stale as the last listing left it.
 */
describe('the roster catch-up', () => {
  const idling = (afterSeconds = 5) => ({
    idle: { enabled: true, afterSeconds, command: 'l' },
    onEnterRealm: []
  });

  const quiet = { idle: { enabled: false, afterSeconds: 5, command: 'l' }, onEnterRealm: [] };

  /*
   * Counted at the *proposal*, not in the pending list: the queue coalesces on
   * `idle:who`, so two decisions a minute apart are one pending intent while
   * nothing is draining — which is right for the wire and useless for telling
   * "asked twice" from "asked once". Coalescing has its own tests.
   */
  const asking = (queue: CommandQueue): (() => number) => {
    const spy = vi.spyOn(queue, 'enqueue');
    return () => spy.mock.calls.filter(([intent]) => intent.command === 'who').length;
  };

  it('asks straight away rather than waiting for the character to go quiet', () => {
    const { routines, queue } = make(idling());
    const whos = asking(queue);
    routines.onCharacter(inRealm);
    routines.onRosterUnknown();
    expect(whos()).toBe(1);
  });

  /*
   * The reported bug as a test: a character that never goes idle at all. With
   * the catch-up on the idle tick this asked nothing for the whole session, so
   * a `who` on screen and a record saying "offline" agreed with each other.
   */
  it('asks even with the idle keep-alive switched off entirely', () => {
    const { routines, queue } = make(quiet);
    const whos = asking(queue);
    routines.onCharacter(inRealm);
    routines.onRosterUnknown();
    expect(whos()).toBe(1);
  });

  it('asks in the idle band, below anything the player or a rule is doing', () => {
    const { routines, queue } = make(idling(5));
    routines.onCharacter(inRealm);
    routines.onRosterUnknown();
    expect(queue.snapshot.pending.find((i) => i.command === 'who')?.priority).toBe('idle');
  });

  /* One `who` answers every unlisted arrival, however many there were. */
  it('coalesces a whole room of arrivals into one `who`', () => {
    const { routines, queue } = make(idling(5));
    const whos = asking(queue);
    routines.onCharacter(inRealm);
    routines.onRosterUnknown();
    routines.onRosterUnknown();
    routines.onRosterUnknown();
    vi.advanceTimersByTime(6000);
    expect(whos()).toBe(1);
  });

  /*
   * The debounce, and why it is one: a second arrival a few seconds after a
   * listing answered the first is real news, and still must not spend a second
   * command.
   */
  it('does not ask twice inside the window, even after a listing answered', () => {
    const { routines, queue } = make(idling(5));
    const whos = asking(queue);
    routines.onCharacter(inRealm);
    routines.onRosterUnknown();
    routines.onWhoListing();
    vi.advanceTimersByTime(6000);
    routines.onRosterUnknown();
    expect(whos()).toBe(1);
  });

  it('asks again once the window has passed', () => {
    const { routines, queue } = make(idling(5));
    const whos = asking(queue);
    routines.onCharacter(inRealm);
    routines.onRosterUnknown();
    routines.onWhoListing();
    vi.advanceTimersByTime(61_000);
    routines.onRosterUnknown();
    expect(whos()).toBe(2);
  });

  /*
   * An arrival inside the window raises the flag and sends nothing; the idle
   * tick is one of the two things that drain it once the window opens, which
   * is why quiet is still where the command is preferably spent.
   */
  it('drains a flag raised inside the window on the next idle tick', () => {
    const { routines, queue } = make(idling(5));
    const whos = asking(queue);
    routines.onCharacter(inRealm);
    routines.onRosterUnknown();
    routines.onWhoListing();
    vi.advanceTimersByTime(6000);
    routines.onRosterUnknown();
    expect(whos()).toBe(1);
    vi.advanceTimersByTime(60_000);
    expect(whos()).toBe(2);
  });

  /* And a state change is the other, for a character that never goes quiet. */
  it('drains it on the next character state change too', () => {
    const { routines, queue } = make(quiet);
    const whos = asking(queue);
    routines.onCharacter(inRealm);
    routines.onRosterUnknown();
    routines.onWhoListing();
    routines.onRosterUnknown();
    expect(whos()).toBe(1);
    vi.advanceTimersByTime(61_000);
    routines.onCharacter(inRealm);
    expect(whos()).toBe(2);
  });

  it('asks nothing when nobody unlisted has arrived', () => {
    const { routines, queue } = make(idling(5));
    const whos = asking(queue);
    routines.onCharacter(inRealm);
    vi.advanceTimersByTime(6000);
    expect(whos()).toBe(0);
  });

  /*
   * The switch. On the idle tick alone this was gated twice by accident of
   * where it lived — `armIdle` arms nothing unless `enabled` and
   * `idle.enabled` are both on. Moving it off that tick took both away, and
   * what was left holding it was the command queue refusing a non-`user` band
   * while automation is off: true, and the wrong place for the only copy of a
   * decision.
   */
  it('asks nothing at all while automation is off', () => {
    const { routines, queue } = make({ ...idling(5), enabled: false });
    const whos = asking(queue);
    routines.onCharacter(inRealm);
    routines.onRosterUnknown();
    vi.advanceTimersByTime(6000);
    expect(whos()).toBe(0);
  });

  it('asks nothing before the realm is reached', () => {
    // `probed` gates it: a `who` sent at a login menu is typed into whatever
    // the menu was asking for.
    const { routines, queue } = make(idling(5));
    const whos = asking(queue);
    routines.onRosterUnknown();
    expect(whos()).toBe(0);
  });

  it('does not ask because of a listing on its own', () => {
    const { routines, queue } = make(idling(5));
    const whos = asking(queue);
    routines.onCharacter(inRealm);
    routines.onWhoListing();
    vi.advanceTimersByTime(6000);
    expect(whos()).toBe(0);
  });

  it('forgets on a new connection', () => {
    const { routines, queue } = make(idling(5));
    const whos = asking(queue);
    routines.onCharacter(inRealm);
    routines.onRosterUnknown();
    const asked = whos();
    routines.reset();
    routines.onCharacter(inRealm);
    vi.advanceTimersByTime(6000);
    expect(whos()).toBe(asked);
  });
});

/*
 * The idle clock used to arm only after the entry probe actually sent
 * something, so a character configured with an empty `onEnterRealm` -- a real
 * choice, not a mistake -- never got the keep-alive or the roster catch-up at
 * all, for the whole session.
 */
describe('arming the idle clock', () => {
  it('arms on entering the realm even with nothing configured to ask on the way in', () => {
    const { routines, queue } = make({
      idle: { enabled: true, afterSeconds: 5, command: 'l' },
      onEnterRealm: []
    });
    routines.onCharacter(inRealm);
    vi.advanceTimersByTime(6000);
    expect(queue.snapshot.pending.some((i) => i.command === 'l')).toBe(true);
  });

  /*
   * Idle means **this client has sent nothing**, not that the wire has been
   * quiet, and reading it the other way made the keep-alive unreachable on the
   * realms this client is for: GreaterMUD repaints its status line unprompted
   * every thirty seconds, which reset a forty-five second clock fifteen
   * seconds before it could expire, every time, for the whole session. In the
   * capture it was reported from
   * (`logs/2026-09-02_16-54-23_festus.mudcap.jsonl`) that is three repaints
   * across 140 seconds in which this client sent nothing at all, ended by the
   * player pressing Enter by hand.
   *
   * There is no inbound signal left to test with, which is the point — the
   * only way to restart the clock is to send something. So the positive
   * control is the pair: a session that sends nothing gets its keep-alive, and
   * one that is sending does not.
   */
  it('fires after the quiet period when this client has sent nothing', () => {
    const { routines, queue } = make({
      idle: { enabled: true, afterSeconds: 5, command: 'l' },
      onEnterRealm: []
    });
    routines.onCharacter(inRealm);
    // Well past three repaints, had inbound bytes still counted.
    vi.advanceTimersByTime(100_000);
    expect(queue.snapshot.pending.some((i) => i.command === 'l')).toBe(true);
  });

  /*
   * 2026-09-18, bearfather: automation switched off after a death took the
   * keep-alive with it, so when the link died half an hour later nothing had
   * gone out for `LinkWatch` to time and the client sat on a dead socket for
   * 23 minutes. The keep-alive serves the connection; the roster catch-up on
   * the same tick is the control, and still asks nothing.
   */
  it('keeps the link alive with automation switched off, and asks nothing else', () => {
    const { routines, queue } = make({
      enabled: false,
      idle: { enabled: true, afterSeconds: 5, command: '' },
      onEnterRealm: []
    });
    routines.onCharacter(inRealm);
    routines.onRosterUnknown();
    vi.advanceTimersByTime(6000);
    expect(queue.snapshot.pending.map((intent) => intent.command)).toEqual(['']);
  });

  it('does not fire while this client is the one talking', () => {
    const { routines, queue } = make({
      idle: { enabled: true, afterSeconds: 5, command: 'l' },
      onEnterRealm: []
    });
    routines.onCharacter(inRealm);
    // A character meditating every three seconds is not an idle one, and an
    // Enter behind that is a command spent from the budget it is recovering on.
    for (let beat = 0; beat < 20; beat += 1) {
      vi.advanceTimersByTime(3000);
      routines.noteSent();
    }
    expect(queue.snapshot.pending.some((i) => i.command === 'l')).toBe(false);
  });

  /*
   * 2026-09-18: the clock outlived the socket and proposed a bare Enter every
   * 45 seconds into a closed session for seven hours. Out of the realm is out,
   * a reload included; back in arms it again.
   */
  it('stops when the character leaves the realm, and starts again on the way back', () => {
    const idle = { enabled: true, afterSeconds: 5, command: 'l' };
    const { routines, queue } = make({ idle, onEnterRealm: [] });
    routines.onCharacter(inRealm);
    routines.onCharacter({ ...EMPTY_CHARACTER, phase: 'unknown' });
    routines.configure({ ...DEFAULT_CONFIG.automation, enabled: true, idle, onEnterRealm: [] });
    vi.advanceTimersByTime(100_000);
    expect(queue.snapshot.pending.some((i) => i.command === 'l')).toBe(false);

    routines.onCharacter(inRealm);
    vi.advanceTimersByTime(6000);
    expect(queue.snapshot.pending.some((i) => i.command === 'l')).toBe(true);
  });
});

/*
 * `abil` is the only place the realm states a quest's rank, so each session
 * owes one on entering the realm and another once the answer is old (the user,
 * 2026-11-10).
 */
describe('reading the quest counters', () => {
  const PERIOD = DEFAULT_CONFIG.automation.asks.abilitiesMinutes * 60_000;
  const abils = (queue: CommandQueue): number =>
    queue.snapshot.pending.filter((intent) => intent.command === 'abil').length;
  const listing = (): Block => ({
    seq: 1,
    at: Date.now(),
    type: 'user-abilities',
    domain: domainOf('user-abilities'),
    groups: {},
    text: '',
    terminator: 'newline',
    confidence: 1
  });
  /** A listing read, and the answered ask off the queue. */
  const answer = (routines: Routines, queue: CommandQueue): void => {
    routines.onBlock(listing());
    queue.cancel((intent) => intent.command === 'abil');
  };

  it('asks abil once on entering the realm, whatever an earlier session remembered', () => {
    const { routines, queue } = make();
    const remembered: CharacterState = {
      ...inRealm,
      abilities: { sums: { 200: 6 }, complete: true, at: 1 }
    };
    routines.onCharacter(remembered);
    routines.onCharacter(remembered);
    expect(abils(queue)).toBe(1);
  });

  it('asks nothing on entering when the player has already typed abil', () => {
    const { routines, queue } = make();
    routines.onBlock(listing());
    routines.onCharacter(inRealm);
    expect(abils(queue)).toBe(0);
  });

  it('asks nothing while the routines are switched off', () => {
    const { routines, queue } = make({ enabled: false });
    routines.onCharacter(inRealm);
    expect(abils(queue)).toBe(0);
  });

  it('asks again once the answer is as old as the period, out of a fight', () => {
    const { routines, queue } = make();
    routines.onCharacter(inRealm);
    answer(routines, queue);
    vi.advanceTimersByTime(PERIOD - 1);
    routines.onCharacter(inRealm);
    expect(abils(queue)).toBe(0);

    vi.advanceTimersByTime(1);
    routines.onCharacter({ ...inRealm, inCombat: true });
    expect(abils(queue)).toBe(0);
    routines.onCharacter(inRealm);
    expect(abils(queue)).toBe(1);
  });

  it('never asks again with the period at 0', () => {
    const { routines, queue } = make({
      asks: { ...DEFAULT_CONFIG.automation.asks, abilitiesMinutes: 0 }
    });
    routines.onCharacter(inRealm);
    answer(routines, queue);
    vi.advanceTimersByTime(PERIOD * 4);
    routines.onCharacter(inRealm);
    expect(abils(queue)).toBe(0);
  });

  /* A new connection is a new session's counters. */
  it('asks again after a reset, and not before one', () => {
    const { routines, queue } = make();
    routines.onCharacter(inRealm);
    answer(routines, queue);
    routines.onCharacter(inRealm);
    expect(abils(queue)).toBe(0);

    routines.reset();
    routines.onCharacter(inRealm);
    expect(abils(queue)).toBe(1);
  });
});

/*
 * The spellbook ask: `powers` for a character the wire calls KAI, `spells`
 * for one with mana, nothing for one the wire has said neither about — a
 * warrior's prompt simply has no mana field, and a guessed command is spoken
 * out loud in the room. Wire shapes from `npm run probe:spellbook`
 * (2026-09-01): the wrong book is refused with the right one named, which is
 * what the correction reads.
 */
describe('reading the spellbook', () => {
  const withResource = (manaType: 'MA' | 'KAI'): CharacterState => ({
    ...inRealm,
    vitals: { ...EMPTY_CHARACTER.vitals, manaType }
  });
  const commandsIn = (queue: CommandQueue): string[] =>
    queue.snapshot.pending.map((intent) => intent.command);

  it('asks nothing until the wire says which book, then asks the right one once', () => {
    const { routines, queue } = make();
    routines.onCharacter(inRealm);
    expect(commandsIn(queue)).not.toContain('spells');
    expect(commandsIn(queue)).not.toContain('powers');

    routines.onCharacter(withResource('KAI'));
    expect(commandsIn(queue)).toContain('powers');
    expect(commandsIn(queue)).not.toContain('spells');
    routines.onCharacter(withResource('KAI'));
    expect(commandsIn(queue).filter((command) => command === 'powers')).toHaveLength(1);
  });

  it('asks spells for a mana caster, behind the entry batch', () => {
    const { routines, queue } = make();
    routines.onCharacter(withResource('MA'));
    const commands = commandsIn(queue);
    // `rm` — the position fix — keeps the head of the probe band.
    expect(commands[0]).toBe(DEFAULT_CONFIG.automation.onEnterRealm[0]);
    // Behind every one of them, which is what the ordering claim is: the
    // counters (`abil`) queue behind the book and neither is the entry batch.
    const batch = DEFAULT_CONFIG.automation.onEnterRealm.length;
    expect(commands.indexOf('spells')).toBeGreaterThanOrEqual(batch);
  });

  it('asks the book the refusal names, once, and says so', () => {
    const { routines, queue, notices } = make();
    routines.onCharacter(withResource('MA'));
    const refusal = {
      type: 'spellbook-refused',
      groups: { book: 'powers' },
      at: Date.now()
    } as never;
    routines.onBlock(refusal);
    expect(commandsIn(queue)).toContain('powers');
    expect(notices.join(' ')).toContain('powers');
    // Bounded: a second refusal cannot start a loop of wrong asks.
    routines.onBlock(refusal);
    expect(commandsIn(queue).filter((command) => command === 'powers')).toHaveLength(1);
  });

  it('re-asks on a learned power, so the listing replaces the appended name', () => {
    const { routines, queue } = make();
    routines.onCharacter(withResource('KAI'));
    // Drain the coalesce key by pretending time passed is unnecessary: the
    // re-ask coalesces with the first while both are queued, which is right.
    const learned = {
      type: 'user-learns',
      groups: { kind: 'power', name: 'way of the owl' },
      at: Date.now()
    } as never;
    routines.onBlock(learned);
    expect(commandsIn(queue).filter((command) => command === 'powers')).toHaveLength(1);
  });

  // Todo 24: buy, read, check the book.
  it.each(['user-reads-spell', 'user-reads-known'])('re-asks on %s', (type) => {
    const { routines, queue } = make();
    routines.onCharacter(withResource('MA'));
    queue.cancel((intent) => intent.command === 'spells');
    routines.onBlock({ type, groups: { name: 'magic missile' }, at: Date.now() } as never);
    expect(commandsIn(queue).filter((command) => command === 'spells')).toHaveLength(1);
  });

  it('asks the book again once the character is forgotten, and not before', () => {
    const { routines, queue } = make();
    routines.onCharacter(withResource('MA'));
    expect(commandsIn(queue)).toContain('spells');
    // Off the queue, so a second ask is a second ask rather than a coalesce.
    queue.cancel((intent) => intent.command === 'spells');
    routines.onCharacter(withResource('MA'));
    expect(commandsIn(queue)).not.toContain('spells');

    routines.characterForgotten(withResource('MA'));
    expect(commandsIn(queue).filter((command) => command === 'spells')).toHaveLength(1);
  });

  it('asks nothing with automation off', () => {
    const { routines, queue } = make({ enabled: false });
    routines.onCharacter(withResource('KAI'));
    expect(commandsIn(queue)).not.toContain('powers');
  });
});

/*
 * A sentence that says a number changed without saying what to leaves the
 * client holding a figure nothing will ever correct — *Exp. needed* and *Will
 * level in* read against the level before the one the character is on, for the
 * rest of the session, and the maxima and the purse do the same. What each
 * sentence invalidated is `automation/staleness.ts`; this is the asking.
 *
 * The sentences are from the recorded sessions: six trains across five of
 * them, each `You hand over N copper farthings to train to the next level!`,
 * and a `[HP=40/MA=8]:exp` typed by hand right after one of them, which is
 * what this replaces.
 */
describe('asking again after training', () => {
  const commandsIn = (queue: CommandQueue): string[] =>
    queue.snapshot.pending.map((intent) => intent.command);

  const trained = {
    type: 'user-trains',
    groups: { price: '250' },
    at: Date.now()
  } as never;

  it('asks the experience again, once', () => {
    const { routines, queue } = make();
    routines.onBlock(trained);
    expect(commandsIn(queue).filter((command) => command === 'exp')).toHaveLength(1);
    // Coalesced by intent: a character that trained twice in a breath asks once.
    routines.onBlock(trained);
    expect(commandsIn(queue).filter((command) => command === 'exp')).toHaveLength(1);
  });

  /*
   * And the other two things a train invalidates. The maxima are rolled on the
   * level, and the sentence itself states a price handed over — so the purse
   * `Wealth:` and the coin counts are wrong from that line and nothing else
   * says so.
   */
  it('asks for the sheet and the pack as well, each once', () => {
    const { routines, queue } = make();
    routines.onBlock(trained);
    routines.onBlock(trained);
    expect(commandsIn(queue).filter((command) => command === 'st')).toHaveLength(1);
    expect(commandsIn(queue).filter((command) => command === 'i')).toHaveLength(1);
  });

  /*
   * MajorMUD says it differently and prints no welcome behind it, so the
   * sentence is the whole of the news there.
   */
  it('reads MajorMUD’s phrasing of a train', () => {
    const { routines, queue } = make();
    routines.onBlock({
      type: 'user-trains',
      groups: { price: 'nothing', level: '11' },
      at: Date.now()
    } as never);
    expect(commandsIn(queue)).toEqual(expect.arrayContaining(['st', 'exp', 'i']));
  });

  /*
   * `train stats` is a telnet field screen with no answer, so the only thing
   * on the wire that says it happened is the paragraph the screen prints on
   * the way out. It rewrites the attributes and the maximum hit points and
   * spends character points rather than coin — so the sheet, and only the
   * sheet.
   */
  it('asks for the sheet alone when the stats were retrained', () => {
    const { routines, queue } = make();
    routines.onBlock({ type: 'user-stats-assigned', groups: {}, at: Date.now() } as never);
    expect(commandsIn(queue)).toEqual(['st']);
  });

  /*
   * In the least urgent band there is: it must never displace an attack, an
   * escape or a walk step — and a level-up is exactly the moment a character
   * is standing in a guild rather than in a fight, so nothing is lost by it
   * waiting.
   */
  it('asks in the probe band, behind anything that matters', () => {
    const { routines, queue } = make();
    routines.onBlock(trained);
    const asked = queue.snapshot.pending.find((intent) => intent.command === 'exp');
    expect(asked?.priority).toBe('probe');
  });

  /*
   * A trainer quoting its price, and both of the ways it refuses, are none of
   * them this block type — so asking one what it charges spends nothing.
   */
  it('asks nothing for a quote or a refusal', () => {
    const { routines, queue } = make();
    /*
     * `Training will cost 50 copper farthings!`, `You can not afford to
     * train!` and `You do not have the required experience necessary to
     * train!` all classify as `unknown` against the real classifier, so a
     * trainer asked what it charges spends nothing.
     */
    for (const type of ['unknown', 'command-no-effect', 'user-gains']) {
      routines.onBlock({ type, groups: {}, at: Date.now() } as never);
    }
    expect(commandsIn(queue)).not.toContain('exp');
  });

  /*
   * The welcome asks too, and the pair asks once. On this realm the two lines
   * always arrive together, so the second is free — and it is the one that
   * states the fact the figure actually depends on.
   */
  it('asks on the welcome as well, and the pair asks once', () => {
    const { routines, queue } = make();
    const levelled = { type: 'user-levels', groups: { level: '7' }, at: Date.now() } as never;
    routines.onBlock(levelled);
    expect(commandsIn(queue).filter((command) => command === 'exp')).toHaveLength(1);

    const { routines: pair, queue: both } = make();
    pair.onBlock(trained);
    pair.onBlock(levelled);
    expect(both.snapshot.pending.filter((intent) => intent.command === 'exp')).toHaveLength(1);
  });

  it('asks nothing with automation off', () => {
    const { routines, queue } = make({ enabled: false });
    routines.onBlock(trained);
    expect(commandsIn(queue)).not.toContain('exp');
  });

  it('asks for the exp table as well', () => {
    const { routines, queue } = make();
    routines.onBlock(trained);
    expect(commandsIn(queue)).toContain('? exp');
  });

  /*
   * Soul, 2026-10-05: `train stats` followed the welcome at once, its hold
   * cleared the queue, and the level's `exp` never went.
   */
  it('asks again once the stat screen lets go of what it dropped', () => {
    const { routines, queue } = make({ onEnterRealm: [] });
    routines.onBlock(trained);
    expect(commandsIn(queue)).toContain('exp');
    queue.hold('the stat screen is up');
    expect(commandsIn(queue)).not.toContain('exp');
    routines.onCharacter(inRealm);
    expect(commandsIn(queue)).not.toContain('exp');
    queue.release();
    routines.onCharacter(inRealm);
    expect(commandsIn(queue)).toEqual(expect.arrayContaining(['st', 'exp', '? exp', 'i']));
  });

  it('stops asking once an answer read it', () => {
    const { routines, queue } = make({ onEnterRealm: [] });
    routines.onBlock(trained);
    queue.hold('the stat screen is up');
    queue.release();
    routines.onBlock({ type: 'user-experience', groups: {}, at: Date.now() } as never);
    routines.onCharacter(inRealm);
    expect(commandsIn(queue)).not.toContain('exp');
    expect(commandsIn(queue)).toContain('? exp');
  });
});

/*
 * The stat sheet asked for to settle a buff ending: on the tracker's word,
 * paced, coalesced onto the entry probe's own `st`.
 */
describe('asking for the stat sheet to settle a buff ending', () => {
  const commandsIn = (queue: CommandQueue): string[] =>
    queue.snapshot.pending.map((intent) => intent.command);

  it('asks once per floor, in the probe band, and not again inside it', () => {
    const { routines, queue } = make();
    routines.askSheet(1_000);
    routines.askSheet(2_000);
    routines.askSheet(29_000);
    expect(commandsIn(queue)).toEqual(['st']);
    expect(queue.snapshot.pending[0]?.priority).toBe('probe');
    // Past the floor it asks again — and the ask coalesces onto the one still queued.
    routines.askSheet(31_001);
    expect(commandsIn(queue).filter((command) => command === 'st')).toHaveLength(1);
  });

  it('asks nothing with automation off', () => {
    const { routines, queue } = make({ enabled: false });
    routines.askSheet(1_000);
    expect(commandsIn(queue)).toEqual([]);
  });

  it('asks about a blessing up past the time it lasts, under the same floor, and says it did', () => {
    const { routines, queue } = make();
    expect(routines.askSheetOverdue(1_000)).toBe('asked');
    expect(commandsIn(queue)).toEqual(['st']);
    // Inside the floor nothing more is queued, and the caller asks again.
    expect(routines.askSheetOverdue(2_000)).toBe('soon');
    expect(commandsIn(queue)).toEqual(['st']);
  });

  it('says it is not asking where the queue refused the st, and asks again once it is taken', () => {
    const { routines, queue } = make();
    queue.hold('a screen that is not a prompt');
    expect(routines.askSheetOverdue(1_000)).toBe('off');
    expect(commandsIn(queue)).toEqual([]);
    queue.release();
    // No floor started on the refusal.
    expect(routines.askSheetOverdue(2_000)).toBe('asked');
    expect(commandsIn(queue)).toEqual(['st']);
  });

  it('says it is not asking with automation off, so the blessing is cast instead', () => {
    const { routines, queue } = make({ enabled: false });
    expect(routines.askSheetOverdue(1_000)).toBe('off');
    expect(commandsIn(queue)).toEqual([]);
  });
});

/*
 * Looking at the people in the room, and the bug that made it worth a todo.
 *
 * Reported 2026-09-07: Durnan walked in, nothing looked, a long time passed
 * while the character cast and fought, Durnan left — and *then* the look went
 * out, to `You do not see durnan here!`. Two faults in one line: the queue was
 * a list of arrivals nothing ever took a name out of, and it drained only on
 * the idle tick, which a character that fights and walks all evening never
 * reaches.
 */
describe('looking at the people in the room', () => {
  const looking = (): ReturnType<typeof make> =>
    make({ talk: { ...DEFAULT_CONFIG.automation.talk, lookAtPlayers: true } });

  const looks = (queue: CommandQueue): string[] =>
    queue.snapshot.pending
      .map((intent) => intent.command)
      .filter((command) => command.startsWith('look '));

  it('looks as soon as somebody is there, not at the next quiet moment', () => {
    const { routines, queue } = looking();
    routines.onPlayersHere(['Durnan']);
    expect(looks(queue)).toEqual(['look durnan']);
  });

  it('forgets a look owed to somebody who has left', () => {
    const ground = { down: true };
    const { routines, queue } = make(
      { talk: { ...DEFAULT_CONFIG.automation.talk, lookAtPlayers: true } },
      ground
    );
    // Down, both names wait.
    routines.onPlayersHere(['Durnan', 'Roadkill']);
    expect(looks(queue)).toEqual([]);

    routines.onPlayersHere(['Durnan']);
    ground.down = false;
    routines.onPlayersHere(['Durnan']);
    // Roadkill left while the looks waited, so the look owed to them is gone
    // rather than spent on somebody who is not here.
    expect(looks(queue)).toEqual(['look durnan']);
  });

  it('drops a queued look held behind a fight when its person leaves', () => {
    const config: AutomationConfig = {
      ...DEFAULT_CONFIG.automation,
      enabled: true,
      idle: { ...DEFAULT_CONFIG.automation.idle, enabled: false },
      talk: { ...DEFAULT_CONFIG.automation.talk, lookAtPlayers: true },
      pacing: { ...DEFAULT_CONFIG.automation.pacing, window: 1 }
    };
    const sent: string[] = [];
    const queue = new CommandQueue(config, { send: (command) => sent.push(command) });
    const routines = new Routines(config, queue, {
      notice: () => {},
      onTheGround: () => false
    });
    queue.enqueue({ command: 'aa orc', priority: 'combat' });
    queue.enqueue({ command: 'aa orc', priority: 'combat', coalesceKey: 'round' });
    routines.onPlayersHere(['Durnan', 'Roadkill']);
    expect(looks(queue)).toEqual(['look durnan', 'look roadkill']);

    routines.onPlayersHere(['Durnan']);
    for (let round = 0; round < 3; round += 1) {
      queue.notePrompt();
      vi.advanceTimersByTime(5_000);
    }
    expect(sent).toContain('look durnan');
    expect(sent).not.toContain('look roadkill');
  });

  it('looks at everybody in the room at once', () => {
    const { routines, queue } = looking();
    routines.onPlayersHere(['Durnan', 'Roadkill', 'Air']);
    expect(looks(queue)).toEqual(['look durnan', 'look roadkill', 'look air']);
  });

  /*
   * festus, 2026-11-13: Yojimbo was in Town Gates, Inner Bailey, the walk's
   * `e` was already queued, and the look went out behind it to
   * `You do not see yojimbo here!` in the next room.
   */
  it('sends the look ahead of a walk step queued before it', () => {
    const config: AutomationConfig = {
      ...DEFAULT_CONFIG.automation,
      enabled: true,
      idle: { ...DEFAULT_CONFIG.automation.idle, enabled: false },
      talk: { ...DEFAULT_CONFIG.automation.talk, lookAtPlayers: true },
      pacing: { ...DEFAULT_CONFIG.automation.pacing, window: 1 }
    };
    const sent: string[] = [];
    const queue = new CommandQueue(config, { send: (command) => sent.push(command) });
    const routines = new Routines(config, queue, {
      notice: () => {},
      onTheGround: () => false
    });
    queue.enqueue({ command: 'prev', priority: 'probe' });
    queue.enqueue({ command: 'e', priority: 'movement' });
    routines.onPlayersHere(['Yojimbo']);
    expect(sent).toEqual(['prev']);

    queue.notePrompt();
    vi.advanceTimersByTime(5_000);
    expect(sent[1]).toBe('look yojimbo');
    queue.notePrompt();
    vi.advanceTimersByTime(5_000);
    expect(sent.slice(0, 3)).toEqual(['prev', 'look yojimbo', 'e']);
  });

  describe('once a day, counted from the look the game answered', () => {
    const { lookAgainMs, unreadRetryMs, unreadRetries } = DEFAULT_INTERNAL.tuning.queue;

    /** A queue that sends, and a registry a test answers a look into. */
    const sending = () => {
      const config: AutomationConfig = {
        ...DEFAULT_CONFIG.automation,
        enabled: true,
        idle: { ...DEFAULT_CONFIG.automation.idle, enabled: false },
        talk: { ...DEFAULT_CONFIG.automation.talk, lookAtPlayers: true },
        pacing: { window: 1, minGapMs: 0, ackTimeoutMs: 1000 }
      };
      const sent: string[] = [];
      const notices: string[] = [];
      let players = NO_PLAYERS;
      const queue = new CommandQueue(config, { send: (command) => sent.push(command) });
      const routines = new Routines(config, queue, {
        notice: (message) => notices.push(message),
        onTheGround: () => false,
        players: () => players
      });
      const answer = (name: string): void => {
        players = observe(players, name, Date.now(), { lookedAt: Date.now() });
      };
      return { routines, queue, sent, notices, answer };
    };

    /*
     * rayzor_cleric, 2026-12-31: `Qzyphus peeks in from the south!` queued a
     * look, the room printed again without him dropped it, and when he stood
     * there 24 seconds later he counted as looked at.
     */
    it('looks at somebody whose earlier look was dropped before it went', () => {
      const { routines, queue, sent } = sending();
      queue.enqueue({ command: 'aa orc', priority: 'combat' });
      routines.onPlayersHere(['Qzyphus']);
      routines.onPlayersHere([]);
      vi.advanceTimersByTime(5_000);
      expect(sent).toEqual(['aa orc']);

      routines.onPlayersHere(['Qzyphus']);
      vi.advanceTimersByTime(5_000);
      expect(sent).toEqual(['aa orc', 'look qzyphus']);
    });

    it('looks again at somebody the game never answered about, then says it stops', () => {
      const { routines, sent, notices } = sending();
      routines.onPlayersHere(['Sable']);
      vi.advanceTimersByTime(unreadRetryMs - 1_000);
      routines.onPlayersHere(['Sable']);
      expect(sent).toHaveLength(1);

      for (let round = 0; round < unreadRetries + 3; round += 1) {
        vi.advanceTimersByTime(unreadRetryMs);
        // A party member is out of the list for a moment at each step.
        routines.onPlayersHere([]);
        routines.onPlayersHere(['Sable']);
      }
      expect(sent).toHaveLength(unreadRetries + 1);
      expect(notices).toHaveLength(1);

      // Gone a while, and back.
      routines.onPlayersHere([]);
      vi.advanceTimersByTime(unreadRetryMs);
      routines.onPlayersHere(['Sable']);
      expect(sent).toHaveLength(unreadRetries + 2);
    });

    it('leaves an answered player alone for a day, over a reconnect too, then looks again', () => {
      const { routines, sent, answer } = sending();
      routines.onPlayersHere(['Durnan']);
      expect(sent).toEqual(['look durnan']);
      answer('Durnan');

      vi.advanceTimersByTime(lookAgainMs - 1_000);
      routines.onPlayersHere([]);
      routines.onPlayersHere(['Durnan']);
      routines.reset();
      routines.onPlayersHere(['Durnan']);
      expect(sent).toHaveLength(1);

      vi.advanceTimersByTime(1_000);
      routines.onPlayersHere(['Durnan']);
      expect(sent).toEqual(['look durnan', 'look durnan']);
    });
  });

  it('gives a queued look a shelf life, so a held one is dropped rather than sent', () => {
    const { routines, queue } = looking();
    routines.onPlayersHere(['Durnan']);
    expect(looks(queue)).toHaveLength(1);
    /*
     * The other half of the reported failure, from the queue's side: a look
     * held behind a fight until after the person walked out must not go. The
     * queue drops an expired intent, so this is the same assertion as "it was
     * never sent" — and the positive control is the line above.
     */
    vi.advanceTimersByTime(21_000);
    expect(looks(queue)).toEqual([]);
  });

  it('looks at nobody while the setting is off', () => {
    const { routines, queue } = make();
    routines.onPlayersHere(['Durnan']);
    expect(looks(queue)).toEqual([]);
  });

  it('and at nobody while automation is off', () => {
    const { routines, queue } = make({
      enabled: false,
      talk: { ...DEFAULT_CONFIG.automation.talk, lookAtPlayers: true }
    });
    routines.onPlayersHere(['Durnan']);
    expect(looks(queue)).toEqual([]);
  });
});

/*
 * The prompt's shape is the client's to set and the setting is the player's:
 * off, nothing about the status line goes out; on, the template and one `pro`
 * go behind the entry batch, once.
 */
describe('owning the status line', () => {
  const sent = (queue: CommandQueue): string[] =>
    queue.snapshot.pending.map((intent) => intent.command);

  it('sends the template and then pro, behind the entry batch, once', () => {
    const { routines, queue } = make({ statline: { control: true } });
    routines.onCharacter(inRealm);
    const commands = sent(queue);
    expect(commands.indexOf(SET_STATLINE)).toBeGreaterThan(commands.indexOf('rm'));
    expect(commands.indexOf('pro')).toBe(commands.indexOf(SET_STATLINE) + 1);
    routines.onCharacter(inRealm);
    expect(sent(queue)).toEqual(commands);
  });

  it('sends the template once when the setting is switched on in the realm', () => {
    const { routines, queue } = make();
    routines.onCharacter(inRealm);
    // The positive control: the entry batch went without it.
    expect(sent(queue)).toContain('rm');
    expect(sent(queue)).not.toContain(SET_STATLINE);
    const on = { ...DEFAULT_CONFIG.automation, enabled: true, statline: { control: true } };
    routines.configure(on);
    expect(sent(queue).filter((command) => command === SET_STATLINE)).toHaveLength(1);
    expect(sent(queue).at(-1)).toBe('pro');
    routines.configure(on);
    expect(sent(queue).filter((command) => command === SET_STATLINE)).toHaveLength(1);
  });

  it('waits for automation to be on before sending a template switched on mid-session', () => {
    const { routines, queue } = make();
    routines.onCharacter(inRealm);
    expect(sent(queue)).toContain('rm');
    const on = { ...DEFAULT_CONFIG.automation, enabled: false, statline: { control: true } };
    routines.configure(on);
    expect(sent(queue)).not.toContain(SET_STATLINE);
    routines.configure({ ...on, enabled: true });
    expect(sent(queue)).toContain(SET_STATLINE);
  });

  it('asks again on the next save when the queue refused the template', () => {
    const { routines, queue } = make();
    routines.onCharacter(inRealm);
    expect(sent(queue)).toContain('rm');
    const on = { ...DEFAULT_CONFIG.automation, enabled: true, statline: { control: true } };
    queue.hold('stat screen');
    routines.configure(on);
    expect(sent(queue)).not.toContain(SET_STATLINE);
    queue.release();
    routines.configure(on);
    expect(sent(queue)).toContain(SET_STATLINE);
  });

  it('sends nothing when switched on after the character left the realm', () => {
    const { routines, queue } = make();
    routines.onCharacter(inRealm);
    expect(sent(queue)).toContain('rm');
    routines.onCharacter({ ...EMPTY_CHARACTER, phase: 'authenticating' });
    routines.configure({
      ...DEFAULT_CONFIG.automation,
      enabled: true,
      statline: { control: true }
    });
    expect(sent(queue)).not.toContain(SET_STATLINE);
  });

  it('sends neither while the setting is off, though the entry batch still goes', () => {
    const { routines, queue } = make();
    routines.onCharacter(inRealm);
    const commands = sent(queue);
    // The positive control: the transition was seen and asked its questions.
    expect(commands).toContain('rm');
    expect(commands).not.toContain(SET_STATLINE);
    expect(commands).not.toContain('pro');
  });

  it("asks pro again on the tracker's word, and not with automation off", () => {
    const { routines, queue } = make();
    routines.askProfile();
    expect(sent(queue)).toEqual(['pro']);
    const off = make({ enabled: false });
    off.routines.askProfile();
    expect(sent(off.queue)).toEqual([]);
  });
});

/*
 * A character lying mortally wounded is fed no state, so what is asked here
 * comes from a block ahead of the session's gate or from the idle tick (todo
 * 760). The two drains stand down on `Grounded.down` and ask once the
 * character is up; the keep-alive goes on, since it serves the link and the
 * server's idle clock is the socket's (`TGSSocket.lastDataReceived`, reset by
 * any byte, refused command or not).
 */
describe('on the ground', () => {
  const commandsIn = (queue: CommandQueue): string[] =>
    queue.snapshot.pending.map((intent) => intent.command);
  const talk = { ...DEFAULT_CONFIG.automation.talk, lookAtPlayers: true };

  it('drains neither the roster nor the looks on the idle tick, but keeps the link', () => {
    const ground = { down: false };
    const { routines, queue } = make(
      {
        idle: { enabled: true, afterSeconds: 5, command: '' },
        onEnterRealm: [],
        talk,
        asks: QUIET
      },
      ground
    );
    routines.onCharacter(inRealm);
    ground.down = true;
    routines.onRosterUnknown();
    routines.onPlayersHere(['Durnan']);
    vi.advanceTimersByTime(6000);
    expect(commandsIn(queue)).toEqual(['']);

    // Positive control: up again, the next tick drains what waited.
    ground.down = false;
    vi.advanceTimersByTime(6000);
    expect(commandsIn(queue)).toEqual(expect.arrayContaining(['who', 'look durnan']));
  });

  /*
   * Exempt, and the exemption is the point: the server answers `par`, `st`
   * and `pro` on the ground, and each is asked once off a request the
   * tracker has already handed over, so standing it down would lose it.
   */
  it('still asks what the server answers there, once', () => {
    const { routines, queue } = make({}, { down: true });
    routines.onPartyChanged();
    routines.askSheet(1_000);
    routines.askProfile();
    expect(commandsIn(queue)).toEqual([DEFAULT_CONFIG.automation.onPartyChange, 'st', 'pro']);
  });
});

/*
 * Todo 835: what entering the realm asked for and never read is asked again,
 * once the wait is up, and never once any answer has come back.
 */
describe('asking again for what entering the realm never read', () => {
  const block = (type: string) =>
    ({ type, seq: 1, at: Date.now(), domain: 'status', groups: {} }) as never;
  const sending = (onEnterRealm: string[]) => {
    const config: AutomationConfig = {
      ...DEFAULT_CONFIG.automation,
      enabled: true,
      idle: { ...DEFAULT_CONFIG.automation.idle, enabled: false },
      onEnterRealm,
      asks: QUIET
    };
    const sent: string[] = [];
    const queue = new CommandQueue(
      { ...config, pacing: { window: 8, minGapMs: 0, ackTimeoutMs: 1000 } },
      { send: (command) => sent.push(command) }
    );
    const routines = new Routines(config, queue, { onTheGround: () => false });
    return { routines, sent };
  };
  const RETRY = DEFAULT_INTERNAL.tuning.queue.unreadRetryMs;

  it('asks a lost st and i again after the wait, and not before', () => {
    const { routines, sent } = sending(['st', 'i']);
    routines.onCharacter(inRealm);
    vi.advanceTimersByTime(500);
    expect(sent).toEqual(['st', 'i']);
    vi.advanceTimersByTime(RETRY - 1_000);
    routines.onCharacter(inRealm);
    vi.advanceTimersByTime(500);
    expect(sent).toEqual(['st', 'i']);
    vi.advanceTimersByTime(1_000);
    routines.onCharacter(inRealm);
    vi.advanceTimersByTime(500);
    expect(sent).toEqual(['st', 'i', 'st', 'i']);
  });

  it('stops at an answer, whatever the answer says', () => {
    const { routines, sent } = sending(['st', 'i']);
    routines.onCharacter(inRealm);
    // An `st` came back, one with no health in it; the pack never did.
    routines.onBlock(block('player-status'));
    vi.advanceTimersByTime(RETRY + 500);
    routines.onCharacter(inRealm);
    vi.advanceTimersByTime(500);
    expect(sent).toEqual(['st', 'i', 'i']);
  });

  it('sends the entry batch once automation is switched on, when it entered with it off', () => {
    const { routines, sent } = sending(['st', 'i']);
    const off = {
      ...DEFAULT_CONFIG.automation,
      enabled: false,
      onEnterRealm: ['st', 'i'],
      asks: QUIET
    };
    routines.configure(off);
    routines.onCharacter(inRealm);
    vi.advanceTimersByTime(500);
    expect(sent).toEqual([]);
    routines.configure({ ...off, enabled: true });
    routines.onCharacter(inRealm);
    vi.advanceTimersByTime(500);
    expect(sent).toEqual(['st', 'i']);
    // And the clock for asking again started with it.
    vi.advanceTimersByTime(RETRY);
    routines.onCharacter(inRealm);
    vi.advanceTimersByTime(500);
    expect(sent).toEqual(['st', 'i', 'st', 'i']);
  });

  it('never sends what entering the realm does not ask for', () => {
    const { routines, sent } = sending(['who']);
    routines.onCharacter(inRealm);
    vi.advanceTimersByTime(RETRY * 3);
    routines.onCharacter(inRealm);
    vi.advanceTimersByTime(500);
    expect(sent).toEqual(['who']);
  });
});

/*
 * A listing grows old (`tuning.queue.*RefreshMs`): rayzor's pack held a
 * destroyed torch as lit for 18 minutes until the player typed `i`.
 */
describe('asking i, st and exp again once they are old', () => {
  const block = (type: string) =>
    ({ type, seq: 1, at: Date.now(), domain: 'items', groups: {} }) as never;
  const sending = (asks = DEFAULT_CONFIG.automation.asks) => {
    const config: AutomationConfig = {
      ...DEFAULT_CONFIG.automation,
      enabled: true,
      idle: { ...DEFAULT_CONFIG.automation.idle, enabled: false },
      onEnterRealm: [],
      asks: { ...asks, abilities: false }
    };
    const sent: string[] = [];
    const queue = new CommandQueue(
      { ...config, pacing: { window: 8, minGapMs: 0, ackTimeoutMs: 1000 } },
      { send: (command) => sent.push(command) }
    );
    const routines = new Routines(config, queue, { onTheGround: () => false });
    return { routines, sent };
  };
  const PACK = DEFAULT_CONFIG.automation.asks.inventoryMinutes * 60_000;
  const fighting: CharacterState = { ...inRealm, inCombat: true };

  it('asks i again once the pack is old, and not before', () => {
    const { routines, sent } = sending();
    routines.onCharacter(inRealm);
    routines.onBlock(block('user-inventory'));
    vi.advanceTimersByTime(PACK - 1_000);
    routines.onCharacter(inRealm);
    vi.advanceTimersByTime(500);
    expect(sent).toEqual([]);
    vi.advanceTimersByTime(1_000);
    routines.onCharacter(inRealm);
    vi.advanceTimersByTime(500);
    expect(sent).toEqual(['i']);
    // Asked once a period while no answer comes, not on every status line.
    routines.onCharacter(inRealm);
    vi.advanceTimersByTime(500);
    expect(sent).toEqual(['i']);
  });

  it('counts from the last answer, whoever asked', () => {
    const { routines, sent } = sending();
    routines.onCharacter(inRealm);
    routines.onBlock(block('user-inventory'));
    vi.advanceTimersByTime(PACK - 1_000);
    routines.onBlock(block('user-inventory'));
    vi.advanceTimersByTime(1_000);
    routines.onCharacter(inRealm);
    vi.advanceTimersByTime(500);
    expect(sent).toEqual([]);
    vi.advanceTimersByTime(PACK);
    routines.onCharacter(inRealm);
    vi.advanceTimersByTime(500);
    expect(sent).toEqual(['i']);
  });

  it('waits out a fight', () => {
    const { routines, sent } = sending();
    routines.onCharacter(inRealm);
    routines.onBlock(block('user-inventory'));
    vi.advanceTimersByTime(PACK);
    routines.onCharacter(fighting);
    vi.advanceTimersByTime(500);
    expect(sent).toEqual([]);
    routines.onCharacter(inRealm);
    vi.advanceTimersByTime(500);
    expect(sent).toEqual(['i']);
  });

  it('never asks what no answer has read yet', () => {
    const { routines, sent } = sending();
    routines.onCharacter(inRealm);
    routines.onBlock(block('user-inventory'));
    vi.advanceTimersByTime(PACK * 10);
    routines.onCharacter(inRealm);
    vi.advanceTimersByTime(500);
    // Positive control: the pack was asked; the sheet nobody read was not.
    expect(sent).toEqual(['i']);
  });

  it('never asks i again while its period is 0', () => {
    const never = sending({ ...DEFAULT_CONFIG.automation.asks, inventoryMinutes: 0 });
    const shipped = sending();
    for (const { routines } of [never, shipped]) {
      routines.onCharacter(inRealm);
      routines.onBlock(block('user-inventory'));
    }
    vi.advanceTimersByTime(PACK * 10);
    for (const { routines } of [never, shipped]) routines.onCharacter(inRealm);
    vi.advanceTimersByTime(500);
    // The positive control: the same old pack, asked at the shipped period.
    expect(shipped.sent).toEqual(['i']);
    expect(never.sent).toEqual([]);
  });

  /* rayzor, 2026-11-27: level 28 with 29 paid for, and `? exp` never asked. */
  it('asks ? exp once the next level is paid for, after the fight', () => {
    const { routines, sent } = sending();
    const paid: CharacterState = {
      ...inRealm,
      progress: {
        ...inRealm.progress,
        level: 28,
        exp: 86_145_857,
        expNeeded: 0,
        expTable: { rows: [{ level: 29, experience: 86_141_218, source: 'realm' }] }
      }
    };
    routines.onCharacter({ ...paid, inCombat: true });
    vi.advanceTimersByTime(500);
    expect(sent).toEqual([]);
    routines.onCharacter(paid);
    vi.advanceTimersByTime(500);
    expect(sent).toEqual(['? exp']);
    routines.onCharacter(paid);
    vi.advanceTimersByTime(500);
    expect(sent).toEqual(['? exp']);
  });

  /* festus, OCI `2026-12-04_02-20-20_festus.log`: level 59 with only level 60 priced, so no level bar. */
  it('asks ? exp once while the level held has no row in the table', () => {
    const { routines, sent } = sending();
    const unpriced: CharacterState = {
      ...inRealm,
      progress: {
        ...inRealm.progress,
        level: 59,
        exp: 4_743_979_332,
        expNeeded: 236_533_881,
        expTable: { rows: [{ level: 60, experience: 4_980_513_213, source: 'realm' }] }
      }
    };
    routines.onCharacter(unpriced);
    vi.advanceTimersByTime(500);
    expect(sent).toEqual(['? exp']);
    routines.onCharacter(unpriced);
    vi.advanceTimersByTime(500);
    expect(sent).toEqual(['? exp']);
  });
});

/* Todo 118: each ask the client makes on its own has a setting, and off asks nothing. */
describe('what the client asks on its own, by setting', () => {
  const commandsIn = (queue: CommandQueue): string[] =>
    queue.snapshot.pending.map((intent) => intent.command);
  const asks = (over: Partial<AutomationConfig['asks']>): Partial<AutomationConfig> => ({
    onEnterRealm: [],
    asks: { ...DEFAULT_CONFIG.automation.asks, ...over }
  });

  it('asks who for an unlisted arrival only while its period is above 0', () => {
    const on = make(asks({}));
    const off = make(asks({ whoMinutes: 0 }));
    for (const { routines } of [on, off]) {
      routines.onCharacter(inRealm);
      routines.onRosterUnknown();
    }
    expect(commandsIn(on.queue)).toContain('who');
    expect(commandsIn(off.queue)).not.toContain('who');
  });

  it('asks abil only with Ask abil Each Session on', () => {
    const on = make(asks({}));
    const off = make(asks({ abilities: false }));
    for (const { routines } of [on, off]) routines.onCharacter(inRealm);
    expect(commandsIn(on.queue)).toContain('abil');
    expect(commandsIn(off.queue)).not.toContain('abil');
  });

  /* A realm without the option says `spawns` out loud to the room. */
  it('asks spawns only where the realm menu lists personal monster spawns', () => {
    const sentOn = (options: readonly RealmOption[], spawns = true): string[] => {
      const config = { ...DEFAULT_CONFIG.automation, enabled: true, ...asks({ spawns }) };
      const sent: string[] = [];
      const queue = new CommandQueue(config, { send: (command) => sent.push(command) });
      const realmOptions = (): readonly RealmOption[] => options;
      const routines = new Routines(config, queue, { onTheGround: () => false, realmOptions });
      routines.onCharacter(inRealm);
      const asked = [...sent, ...commandsIn(queue)];
      queue.dispose();
      return asked;
    };
    const listed = ['Personal Monster Spawns', 'Lootboxes'] as const;
    expect(sentOn(listed)).toContain('spawns');
    expect(sentOn(['Lootboxes'])).not.toContain('spawns');
    expect(sentOn(listed, false)).not.toContain('spawns');
  });

  it('asks ? exp for the level held only with Ask ? exp Each Level on', () => {
    const unpriced: CharacterState = {
      ...inRealm,
      progress: { ...inRealm.progress, level: 59, exp: 4_743_979_332 }
    };
    const on = make(asks({}));
    const off = make(asks({ expTable: false }));
    for (const { routines } of [on, off]) routines.onCharacter(unpriced);
    expect(commandsIn(on.queue)).toContain('? exp');
    expect(commandsIn(off.queue)).not.toContain('? exp');
  });

  it('asks the spell list only with Ask the Spell List on', () => {
    const caster: CharacterState = {
      ...inRealm,
      vitals: { ...EMPTY_CHARACTER.vitals, manaType: 'MA' }
    };
    const on = make(asks({}));
    const off = make(asks({ spellbook: false }));
    for (const { routines } of [on, off]) routines.onCharacter(caster);
    expect(commandsIn(on.queue)).toContain('spells');
    expect(commandsIn(off.queue)).not.toContain('spells');
  });

  it('asks st for a buff ending only with st When Buffs End on', () => {
    const on = make(asks({}));
    const off = make(asks({ statsOnBuffEnding: false }));
    for (const { routines } of [on, off]) routines.askSheet(1_000);
    expect(commandsIn(on.queue)).toEqual(['st']);
    expect(commandsIn(off.queue)).toEqual([]);
    expect(off.routines.askSheetOverdue(1_000)).toBe('off');
  });

  it('asks stat a only with Ask stat a on', () => {
    // `st` and `i` read, so what the character is and wears is known.
    const read: CharacterState = {
      ...inRealm,
      progress: { ...EMPTY_CHARACTER.progress, level: 12 },
      inventory: { ...EMPTY_CHARACTER.inventory, listedAt: 1 }
    };
    const on = make(asks({}));
    const off = make(asks({ statAll: false }));
    for (const { routines } of [on, off]) routines.onCharacter(read);
    vi.advanceTimersByTime(DEFAULT_INTERNAL.tuning.statAll.settleMs);
    for (const { routines } of [on, off]) routines.onCharacter(read);
    expect(commandsIn(on.queue)).toContain('stat a');
    expect(commandsIn(off.queue)).not.toContain('stat a');
  });
});

describe('asking again, bounded', () => {
  it('gives up after its tries, and says so', () => {
    const config: AutomationConfig = {
      ...DEFAULT_CONFIG.automation,
      enabled: true,
      idle: { ...DEFAULT_CONFIG.automation.idle, enabled: false },
      onEnterRealm: ['st'],
      asks: QUIET
    };
    const sent: string[] = [];
    const notices: string[] = [];
    const queue = new CommandQueue(
      { ...config, pacing: { window: 8, minGapMs: 0, ackTimeoutMs: 1000 } },
      { send: (command) => sent.push(command) }
    );
    const routines = new Routines(config, queue, {
      notice: (m) => notices.push(m),
      onTheGround: () => false
    });
    const { unreadRetryMs, unreadRetries } = DEFAULT_INTERNAL.tuning.queue;
    routines.onCharacter(inRealm);
    for (let n = 0; n < unreadRetries + 3; n += 1) {
      vi.advanceTimersByTime(unreadRetryMs);
      routines.onCharacter(inRealm);
      vi.advanceTimersByTime(500);
    }
    expect(sent).toEqual(Array.from({ length: unreadRetries + 1 }, () => 'st'));
    expect(notices).toContain(t('automation.routines.unreadGaveUp', { commands: 'st' }));
  });
});

describe('the decision behind each ask (todo 119)', () => {
  /** Every proposal, `enqueue`'s included, with the decision it names. */
  const decided = (queue: CommandQueue): (() => Array<[string, DecisionKind | undefined]>) => {
    const spy = vi.spyOn(queue, 'offer');
    return () => spy.mock.calls.map(([intent]) => [intent.command, intent.decision]);
  };

  it('names the way in, the status line and the keep-alive by their settings', () => {
    const { routines, queue, notices, kinds } = make({
      idle: { enabled: true, afterSeconds: 5, command: 'l' },
      onEnterRealm: ['st'],
      statline: { control: true }
    });
    const asked = decided(queue);
    routines.onCharacter(inRealm);
    vi.advanceTimersByTime(10_000);
    expect(asked()).toEqual(
      expect.arrayContaining([
        ['st', 'enter-realm-batch'],
        [SET_STATLINE, 'set-statline'],
        ['pro', 'set-statline'],
        ['l', 'keep-alive']
      ])
    );
    const entering = notices.indexOf(t('automation.routines.enteringRealm', { commands: 'st' }));
    expect(kinds[entering]).toBe('enter-realm-batch');
  });

  it('names the roster and the party listing asks by theirs', () => {
    const { routines, queue } = make({ onEnterRealm: [] });
    const asked = decided(queue);
    routines.onCharacter(inRealm);
    routines.onRosterUnknown();
    routines.onPartyChanged();
    expect(asked()).toEqual(
      expect.arrayContaining([
        ['who', 'ask-who'],
        ['party', 'party-change']
      ])
    );
  });
});

/* yangmajor, 2026-11-28: the BBS held an @do behind `Hit any key to continue...`. */
describe('pressing Enter for the BBS pause', () => {
  const paused = (): Block => ({
    seq: 1,
    at: Date.now(),
    type: 'output-paused',
    domain: domainOf('output-paused'),
    groups: {},
    text: 'Hit any key to continue...',
    terminator: 'flush',
    confidence: 1
  });
  const enters = (queue: CommandQueue): number =>
    queue.snapshot.pending.filter((intent) => intent.command === '').length;

  it('queues the Enter in the realm with automation off', () => {
    const { routines, queue } = make({ enabled: false });
    routines.onCharacter(inRealm);
    routines.onBlock(paused());
    expect(enters(queue)).toBe(1);
  });

  /* yangmajor, 2026-12-02: paused under the hang penalty's notice, between `E` and the first status line. */
  it('queues the Enter between the menu and the realm too, and nothing before the menu', () => {
    const { routines, queue } = make({ enabled: false });
    routines.onCharacter({ ...EMPTY_CHARACTER, phase: 'authenticating' });
    routines.onBlock(paused());
    expect(enters(queue)).toBe(0);
    routines.onBlock({ ...paused(), type: 'prompt-menu', text: '[MAJORMUD]: ' });
    routines.onBlock(paused());
    expect(enters(queue)).toBe(1);
  });
});

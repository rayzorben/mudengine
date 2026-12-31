/**
 * Noticing a connection that will get no further without the socket saying
 * so: a NAT table that forgot the flow, a host gone without a FIN, a login
 * stopped at a menu. It counts only while something is owed, and on expiry
 * says which and hangs up as a loss, so the loop is held and `Reconnect`
 * decides. `reply`: a line reached the wire, and the next byte in pays it.
 * `prompt`: on the way in the next prompt is owed after the socket opens and
 * after each login answer, and the echo of the answer does not pay it.
 * `realm`: with automation on, the realm is owed after each login answer.
 * `tuning.reconnect.silentForMs` times the first two and
 * `tuning.login.stalledAfterMs` the third, read at each arm; `0` is off. See
 * `mudengine-session` decisions › *A dead link is noticed by what is owed, not by silence*.
 */
import { deadline, type Deadline } from '../app/deadline';
import { t } from '../app/i18n';
import { tuning } from '../app/tuning';

/** What the far end owes: any byte back, or on the way in its next prompt and then the realm. */
type Owed = 'reply' | 'prompt' | 'realm';

/** A hang-up this watch asked for. */
export interface HangUp {
  /** What the closed connection reads as. */
  detail: string;
  /**
   * The login stopped short of the realm on a link that was answering. Such a
   * connection never settled however long it sat there, so `Reconnect` counts
   * it with the ones that open and drop, and stops after `maxFlaps` of them.
   */
  stalledLogin: boolean;
}

export interface LinkWatchSession {
  /** Said before the hang-up, so the console reads why it dropped, then that it did. */
  notice(message: string): void;
  /** Hang up as a loss, never a disconnect: whether to dial back is not decided here. */
  hangUp(how: HangUp): void;
}

/** One sentence per thing owed, so the console says which went unanswered. */
function deadNotice(owed: Owed, seconds: number, promptText: string | null): string {
  switch (owed) {
    case 'reply':
      return t('session.connection.deadLink', { seconds });
    case 'prompt':
      return t('session.connection.loginStalled', { seconds });
    case 'realm':
      return promptText === null
        ? t('session.connection.loginShortOfRealm', { seconds })
        : t('session.connection.loginShortOfRealmAt', { seconds, promptText });
    default: {
      const never: never = owed;
      return never;
    }
  }
}

/** How long each thing may stay owed; `0` owes nothing. */
function allowed(owed: Owed): number {
  return owed === 'realm' ? tuning().login.stalledAfterMs : tuning().reconnect.silentForMs;
}

export class LinkWatch {
  private readonly timers = new Map<Owed, Deadline>();
  /** The last prompt of this connection's way in, for the sentence that says where it stopped. */
  private lastPrompt: string | null = null;
  /**
   * The player typed on this connection's way in. The login is theirs from
   * then on: reading a screen for a minute between keys is not a stalled login.
   */
  private byHand = false;
  /** What the login reports of its way in, in the shape `LoginAutomator` takes (`LoginEvents`). */
  readonly wayIn = {
    promptOwed: (): void => this.owePrompt(),
    prompted: (text: string): void => this.notePrompt(text),
    realmOwed: (owed: boolean): void => this.oweRealm(owed)
  };

  constructor(private readonly session: LinkWatchSession) {}

  /** Whether an answer is currently owed. Read by the tests and nothing else. */
  get waiting(): boolean {
    return this.timers.size > 0;
  }

  /**
   * A command reached the wire.
   *
   * The first one arms; the ones behind it do not re-arm, because the deadline
   * belongs to the *oldest* unanswered command. Re-arming per command would let
   * a character that sends every three seconds hold a dead link open for ever.
   */
  noteSent(): void {
    this.arm('reply');
  }

  /** A byte arrived. Whatever reply was owed has been answered. */
  noteReceived(): void {
    this.clear('reply');
  }

  /** The socket opened for an automated login, or a login answer reached the wire. */
  owePrompt(): void {
    this.arm('prompt');
  }

  /** A prompt or the statline arrived on the way in. */
  notePrompt(text: string): void {
    this.clear('prompt');
    this.lastPrompt = text.replace(/\s+/g, ' ').trim();
  }

  /**
   * Whether the realm is owed. It is from each login answer that reaches the
   * wire with automation on, counted from the last one: yangmajor's login
   * answered its way into the BBS's QWK-mail menu and sat at a prompt no row
   * answers for 15 hours (`2026-12-27_03-06-07_yangmajor.mudcap.jsonl`, OCI,
   * t=879716). It is not once the statline shows, the login stops, or
   * automation goes off, where the login waits at the realm's menu by design.
   */
  oweRealm(owed: boolean): void {
    this.clear('realm');
    if (owed && !this.byHand) this.arm('realm');
  }

  /** The player sent a key or a line. */
  noteTyped(): void {
    if (this.byHand) return;
    this.byHand = true;
    this.clear('realm');
  }

  /** The socket opened or closed: nothing is owed across one. */
  reset(): void {
    this.clearAll();
    this.lastPrompt = null;
    this.byHand = false;
  }

  /** Deterministic cleanup: the timers are owned here, so they are released here. */
  dispose(): void {
    this.clearAll();
  }

  private arm(owed: Owed): void {
    if (this.timers.has(owed)) return;
    const after = allowed(owed);
    if (after <= 0) return;
    // Judged after the bytes that waited out a stall of this process are read
    // (`deadline`). It does not hold the process either: a client told to quit
    // should not be held open by a connection it is about to drop.
    this.timers.set(
      owed,
      deadline(after, () => this.expire(owed, after), false)
    );
  }

  private expire(owed: Owed, after: number): void {
    // One hang-up answers everything that was owed.
    this.clearAll();
    this.session.notice(deadNotice(owed, Math.round(after / 1000), this.lastPrompt));
    const stalledLogin = owed === 'realm';
    this.session.hangUp({
      detail: stalledLogin ? t('session.connection.hungUpLogin') : t('session.connection.hungUp'),
      stalledLogin
    });
  }

  private clear(owed: Owed): void {
    const timer = this.timers.get(owed);
    if (timer === undefined) return;
    timer.clear();
    this.timers.delete(owed);
  }

  private clearAll(): void {
    for (const timer of this.timers.values()) timer.clear();
    this.timers.clear();
  }
}

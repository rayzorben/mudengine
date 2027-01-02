/**
 * Dialling back a connection that was **lost**, rather than one that was ended.
 *
 * A character standing in a dungeon does not stop being in the realm because a
 * router rebooted. On this server family the socket going is not a pause: the
 * character stays where it was, whatever is in the room stays with it, and an
 * unclean disconnect is penalised on top (docs/greatermud/combat.md). So the
 * client dialling itself back in is not a convenience — it is the difference
 * between an outage and a death.
 *
 * Five rules shape everything here.
 *
 * - **Only a loss is redialled.** Every deliberate close — the player pressing
 *   Disconnect, the low-health hang-up, switching realms from the palette,
 *   quitting — arrives at `SessionManager` as the same `close` event, and the
 *   only thing that tells them apart is that this client asked for them.
 *   `SessionManager` makes that call and this is told about the remainder;
 *   reading the phase, or worse the notice's wording, would be the same
 *   decision taken from something that is not a protocol. A dial that never
 *   connects is a loss too (`start`).
 * - **And a loss the player caused is not one.** Typing your way out to the
 *   menu and then logging off the BBS closes the socket from the far end,
 *   which is indistinguishable from a dead link at the socket layer and
 *   entirely distinguishable one line above it. Redialling that would put
 *   somebody back in the realm they just left — with their password, if
 *   automatic login is on. `LoginAutomator.standDown` is the same latch that
 *   already stops the login sequence for exactly this, read rather than
 *   copied.
 * - **A lockout is waited out, then dialled once.** The realm states the
 *   minutes, and `waitOut` dials when they have passed.
 * - **A dial refused for good is not made again** (`ConnectionState.refused`):
 *   over SSH the password goes out as part of the dial.
 * - **The ladder is per outage, and an outage ends when a connection holds.**
 *   Resetting on every socket that merely *opens* is what turns a server that
 *   accepts and immediately drops — a full BBS, a realm rebooting — into a
 *   client dialling somebody else's host as fast as TCP allows, for ever. So
 *   the wait grows across the whole outage and only a connection that lasted
 *   `settledMs` starts it over.
 *
 * The waits are `min(maxDelayMs, attempts * stepMs)`, which with the shipped
 * numbers is immediate, then 5s, 10s, and 15s for as long as it takes; after a
 * dial that never connected the first wait is 5s. Every
 * one of them is a key under `tuning.reconnect`, because a wait that suits one
 * link is wrong for another and that must not be a release.
 */
import { t } from '../app/i18n';
import { LONGEST_TIMER_MS } from '../app/longestTimer';
import { tuning } from '../app/tuning';
import { isLockout, type LockedOut, type StandDown } from '../automation/LoginAutomator';
import {
  sameTarget,
  type ConnectionPhase,
  type ConnectionState,
  type ConnectionTarget
} from '../../shared/types';
import type { NoticeSink } from '../../shared/decisionSettings';
import { errorMessage } from '../../shared/values';

export interface ReconnectEvents {
  /**
   * A retry has been armed or called off.
   *
   * The rail exists to report on the characters nobody is looking at, and a
   * character waiting fifteen seconds for its next attempt looked exactly like
   * one nobody was dialling — with the tab's dial offering **Connect**,
   * because that button branches on `connected`. So there was no control
   * anywhere in the client that meant *stop trying*, while `Reconnect.cancel`'s
   * own comment claimed there was.
   */
  changed(): void;
  /**
   * Whether this character wants a lost connection, or a dial that never
   * connected, dialled again.
   *
   * A callback rather than a field, following `tuning()` and `configFor`: a
   * profile is watched, so switching this off has to reach a session that is
   * already counting down rather than one started after the edit.
   */
  enabled(): boolean;
  /**
   * The character's `reconnectTries`: failed dials in a row before the ladder
   * stops and says so, 0 never. Read before each rung, like `enabled`.
   */
  maxTries(): number;
  /**
   * Whether a dial to `target` waits for the player instead (`LowLivesHold`),
   * which says why itself. Asked when the socket goes and again before each
   * rung, so a floor raised during an outage reaches the ladder.
   */
  held(target: ConnectionTarget): boolean;
  /**
   * Dials, and reports where the attempt got to.
   *
   * Through the host rather than straight at the manager, so the session log
   * and the capture rotate per connection exactly as they do for a dial
   * somebody asked for. A reconnect that bypassed that would interleave two
   * sessions into one file, which is the one record a disagreement is settled
   * from.
   */
  dial(target: ConnectionTarget): Promise<ConnectionState>;
  notice: NoticeSink;
}

/** One sentence per reason, so the console says which one answered. */
function standDownNotice(why: Exclude<StandDown, LockedOut>): string {
  // A switch of literal `t()` calls rather than a reason → key map: literal
  // calls are what `i18n-coverage.test.ts` reads out of the source, and a
  // lookup would be a dynamic one — which it fails the build for, and rightly.
  switch (why) {
    case 'left-realm':
      return t('session.reconnect.leftRealm');
    case 'login-refused':
      return t('session.reconnect.loginRefused');
  }
}

/** A rung of a running ladder, or a dial somebody asked for (`start`). */
type DialKind = 'rung' | 'asked';

export class Reconnect {
  private timer: NodeJS.Timeout | null = null;
  /** Consecutive failures in this outage. Also the ladder's rung. */
  private attempts = 0;
  /**
   * Consecutive connections that opened and were dropped before they settled.
   *
   * Counted apart from `attempts` because the two bound different animals: an
   * outage cannot flap, and a server hanging up on a refused login cannot look
   * like an outage. See `lost`.
   */
  private flaps = 0;
  /**
   * Bumped by anything that supersedes a retry, so a dial already awaiting an
   * answer cannot schedule the next rung after being called off. A boolean
   * cannot say this: the call-off happens while the promise is in flight.
   */
  private epoch = 0;
  /**
   * Where to dial, which is the address last *dialled* rather than the one the
   * character's file names. A character dialled at a saved realm ad hoc from
   * the palette must come back to that realm; going home instead would be the
   * client moving somebody while they were not looking.
   */
  private target: ConnectionTarget | null = null;
  /** When the last connection became writable — the outage's own clock. */
  private connectedAt: number | null = null;
  private phase: ConnectionPhase = 'idle';
  /** True from the moment a dial is sent until its answer comes back. */
  private dialling = false;
  /** The last value `changed` was raised for, so a no-op raises nothing. */
  private published = false;

  constructor(private readonly events: ReconnectEvents) {}

  /** Whether an attempt is waiting on its timer, or is in flight. */
  get pending(): boolean {
    return this.timer !== null || this.dialling;
  }

  /** Republishes, and only when the answer actually moved. */
  private publish(): void {
    if (this.pending === this.published) return;
    this.published = this.pending;
    this.events.changed();
  }

  /**
   * Every connection state the session publishes.
   *
   * Read for three things it is the only source of: where to dial back to,
   * whether the connection had settled, and whether anything else has taken
   * the connection over since the timer was armed.
   */
  observe(state: ConnectionState): void {
    this.phase = state.phase;
    if (state.target !== null) this.target = state.target;
    if (state.phase === 'connected') this.connectedAt = state.connectedAt;
  }

  /**
   * The socket went and this client did not ask it to.
   *
   * `why` is the reason a redial would undo something somebody meant, or null
   * when the connection was simply lost. `stalledLogin` is a login this
   * client hung up short of the realm: it never settled, however long it sat
   * at a menu, so it counts as a socket that opened and dropped. Dialled back
   * at once each time, a login that stops at the same menu every time would
   * send the account again every minute for as long as the client ran.
   */
  lost(why: StandDown | null, stalledLogin = false): void {
    this.clearTimer();
    if (!this.events.enabled()) {
      // Nothing was promised, so nothing is said. The ladder is still put down:
      // switching this on later starts from the top, not from wherever an
      // outage nobody was retrying happened to have got to.
      this.attempts = 0;
      return;
    }
    if (isLockout(why)) {
      this.waitOut(why);
      return;
    }
    if (why !== null) {
      // Said out loud: somebody who turned this on is relying on it, and a
      // feature that declines silently is worse than one never offered.
      this.events.notice(standDownNotice(why), 'reconnect');
      this.attempts = 0;
      return;
    }
    if (this.target !== null && this.events.held(this.target)) {
      // The player's answer dials, so no ladder is armed and none is carried.
      this.attempts = 0;
      this.flaps = 0;
      this.connectedAt = null;
      return;
    }

    const established = this.connectedAt !== null;
    const held = this.connectedAt === null || stalledLogin ? 0 : Date.now() - this.connectedAt;
    if (held >= tuning().reconnect.settledMs) {
      this.attempts = 0;
      this.flaps = 0;
    } else if (established) {
      /*
       * **A socket that opened and was then dropped is the shape that has to be
       * bounded, and it is not the one `reconnectTries` bounds.**
       *
       * An outage — the router, the host — refuses or never answers, and
       * dialling that for as long as it takes is exactly what was asked for.
       * A server that *accepts* and hangs up seconds later is a different
       * animal: a full BBS, a realm rebooting, or — the one that costs
       * something — a front end that answers a refused password with its own
       * sentence and drops the line. `login-failed` has one pattern and it is
       * GreaterMUD's wording, so on another BBS that arrives as an ordinary
       * loss with nothing to stand the ladder down, and the credentials go out
       * again every fifteen seconds for as long as the client is left running.
       *
       * So consecutive **flaps** are counted apart from attempts and bounded
       * far lower. An outage never increments this, because an outage never
       * gets a socket.
       */
      this.flaps += 1;
      if (this.flaps >= tuning().reconnect.maxFlaps) {
        const count = this.flaps;
        this.events.notice(
          stalledLogin
            ? t('session.reconnect.keptStalling', { count })
            : t('session.reconnect.keptDropping', { count }),
          'reconnect'
        );
        this.attempts = 0;
        this.flaps = 0;
        this.connectedAt = null;
        this.publish();
        return;
      }
    }
    this.connectedAt = null;
    this.schedule();
  }

  /**
   * Something else has taken the connection over: an explicit dial, the
   * player pressing Disconnect, the session going away.
   *
   * Pressing Disconnect at a socket that is already closed is the one way
   * somebody can say *stop trying*, and it has nothing to close — so calling
   * this off has to be its own act rather than a side effect of the socket
   * shutting.
   */
  cancel(): void {
    this.clearTimer();
    this.epoch += 1;
    this.attempts = 0;
    this.flaps = 0;
    this.dialling = false;
    this.publish();
  }

  /** Whether a running ladder is dialling `target` back, so a Connect there is `now`. */
  redials(target: ConnectionTarget): boolean {
    return this.pending && this.target !== null && sameTarget(this.target, target);
  }

  /**
   * The player pressed Connect while this ran (todo 22): the wait is skipped
   * and a rung still dialling is given up for a fresh dial. A dial that fails
   * goes back on the ladder, so one press during a realm restart is not one
   * 15 s attempt and then nothing. Only `cancel` (Stop reconnecting) ends it.
   *
   * `target` is the same realm as the one being redialled (`redials`), and the
   * ladder takes it up: its SSH port may be what the player has just put right.
   */
  now(target: ConnectionTarget): Promise<ConnectionState> {
    this.target = target;
    this.clearTimer();
    this.epoch += 1;
    return this.attempt(target, 'rung');
  }

  /**
   * A dial somebody asked for: Connect, Connect on Start, `@relog`, the answer
   * to the low-lives question.
   *
   * One that never connects is the first rung of a ladder, the same as a
   * dropped socket. On 2026-11-12 the client was redeployed while
   * themajorbbs.com was down for its nightly cleanup, and Connect on Start's
   * one dial got no answer: nothing went back on the ladder, so Soul stayed
   * offline all day.
   */
  start(target: ConnectionTarget): Promise<ConnectionState> {
    this.clearTimer();
    this.epoch += 1;
    this.target = target;
    this.flaps = 0;
    this.attempts = 0;
    return this.attempt(target, 'asked');
  }

  /** Deterministic cleanup: the timer is owned, so it is released here. */
  dispose(): void {
    this.cancel();
  }

  /**
   * The realm locked the login out and said for how long: one dial once that
   * has passed, with `lockoutMarginMs` over it for the two clocks.
   *
   * Dialling sooner sends the account into the lockout again, and never
   * dialling left a character nobody was watching offline until somebody
   * pressed Connect (the user, 2026-12-10). A redial the realm locks out again
   * waits again by the realm's new figure; a wrong password is refused in its
   * own words (`login-refused`) and ends it. Connect dials now and Stop
   * reconnecting calls it off, as for any rung.
   */
  private waitOut(lockout: LockedOut): void {
    this.attempts = 0;
    this.flaps = 0;
    this.connectedAt = null;
    if (this.target === null) {
      this.events.notice(t('session.reconnect.noTarget'), 'reconnect');
      return;
    }
    const marginMs = tuning().reconnect.lockoutMarginMs;
    this.events.notice(
      t('session.reconnect.lockedOut', {
        minutes: lockout.lockedOutMinutes,
        seconds: Math.round(marginMs / 1000)
      }),
      'reconnect'
    );
    const wait = Math.min(LONGEST_TIMER_MS, lockout.lockedOutMinutes * 60_000 + marginMs);
    this.timer = setTimeout(() => this.run(), wait);
    this.timer.unref();
    this.publish();
  }

  private schedule(): void {
    const { stepMs, maxDelayMs } = tuning().reconnect;
    const maxTries = this.events.maxTries();
    if (maxTries > 0 && this.attempts >= maxTries) {
      // Named the way out rather than only the giving up: the dial is a button
      // and a palette command, and a message that stops without saying so
      // leaves somebody watching a console that has gone quiet.
      this.events.notice(t('session.reconnect.gaveUp'), 'reconnect');
      this.attempts = 0;
      this.publish();
      return;
    }
    if (this.target === null) {
      // Nothing has ever been dialled through this session, so there is no
      // address to go back to. Unreachable from a `close`, which only follows a
      // connection; guarded because the alternative is a silent no-op.
      this.events.notice(t('session.reconnect.noTarget'), 'reconnect');
      return;
    }

    const delay = Math.min(maxDelayMs, this.attempts * stepMs);
    this.attempts += 1;
    this.events.notice(
      delay === 0
        ? t('session.reconnect.now')
        : t('session.reconnect.waiting', {
            seconds: Math.round(delay / 1000),
            attempt: this.attempts
          }),
      'reconnect'
    );
    /*
     * A timer even for the immediate attempt. `lost` is called from inside the
     * socket's own close handling, and dialling from there would re-enter the
     * client while it is still tearing the old connection down.
     */
    this.timer = setTimeout(() => this.run(), delay);
    // The process must still be able to exit while a retry is pending: a client
    // that has been told to quit does not owe anybody another dial.
    this.timer.unref();
    this.publish();
  }

  private run(): void {
    this.timer = null;
    const target = this.target;
    if (target === null) return;
    /*
     * **Read here as well as in `lost`, because that is what "read at the point
     * of use" has to mean for a ladder that runs for hours.** The callback
     * shape exists so switching the setting off reaches a session that is
     * already counting down; consulting it only when the socket dropped meant
     * the answer was fixed at the moment of the drop and the ladder then ran to
     * `reconnectTries` (none, as shipped) whatever the profile said afterwards.
     */
    if (!this.events.enabled()) {
      this.attempts = 0;
      this.events.notice(t('session.reconnect.switchedOff'), 'reconnect');
      this.publish();
      return;
    }
    /*
     * The connection was picked up by something else while this waited — the
     * player dialled, or a connect is in flight. The ladder is put down rather
     * than carried: whatever happens next is somebody else's outage.
     */
    if (this.phase !== 'closed' && this.phase !== 'error') {
      this.attempts = 0;
      this.publish();
      return;
    }
    if (this.events.held(target)) {
      this.attempts = 0;
      this.publish();
      return;
    }

    void this.attempt(target, 'rung');
  }

  /**
   * One dial: a failure schedules the next rung, unless something superseded it.
   *
   * An `asked` dial is not marked `dialling`, so the rail shows a plain dial
   * until it fails, and one that threw is reported by whoever asked for it.
   */
  private attempt(target: ConnectionTarget, kind: DialKind): Promise<ConnectionState> {
    const mine = this.epoch;
    this.dialling = kind === 'rung';
    this.publish();
    const dialled = this.events.dial(target);
    void dialled.then(
      (state) => {
        // Another attempt superseding this one has its own `dialling` to keep.
        if (mine !== this.epoch) return;
        this.dialling = false;
        /*
         * A socket opened. Whether it *holds* is not decided here — the next
         * `lost` says, and `settledMs` is what makes the difference between an
         * outage that ended and one that is still going.
         */
        if (state.phase === 'connected') {
          this.publish();
          return;
        }
        if (state.refused === true) {
          // The same password again is how an account is locked out or an address banned.
          if (this.events.enabled())
            this.events.notice(t('session.reconnect.sshRefused'), 'reconnect');
          this.attempts = 0;
          this.publish();
          return;
        }
        if (kind === 'asked') {
          if (!this.events.enabled()) return;
          // The dial was the first failure, so the next one waits `stepMs`.
          this.attempts = 1;
        }
        this.schedule();
      },
      (error: unknown) => {
        if (mine !== this.epoch) return;
        this.dialling = false;
        if (kind === 'asked') {
          // Handed to the caller with the same rejection, and reported there.
          this.publish();
          return;
        }
        // Never swallowed: a dial that threw rather than reporting a refusal is
        // a fault in the client, and the retry that follows would otherwise
        // hide it for as long as the outage lasts.
        this.events.notice(
          t('session.reconnect.dialFailed', { detail: errorMessage(error) }),
          'reconnect'
        );
        this.schedule();
      }
    );
    return dialled;
  }

  private clearTimer(): void {
    if (this.timer === null) return;
    clearTimeout(this.timer);
    this.timer = null;
  }
}

/**
 * Answers the login sequence.
 *
 * Without this the client connects, shows a username prompt, and stops — which
 * is where it sat until now, because every test harness drove the login itself
 * and hid the gap.
 *
 * Every prompt arrives as a `flush`-terminated line — a prompt is a line that
 * ends because the server stopped talking — which is exactly what Phase 2's
 * idle flush exists to surface. What is answered, and with what, is the
 * configured script: a list of `{ when, send }` matched on the prompt's own
 * text. So this is a lookup from what the realm said to what the player
 * configured, not another parser.
 *
 * **The account is in that list too, as `{user}` and `{password}`.** It used to
 * be answered from the block vocabulary instead, keyed on `prompt-username` and
 * `prompt-password` — which are two of *this* realm family's sentences, so a
 * BBS that asks anything else got no answer and no way to describe the prompt.
 * See `src/shared/login.ts`; the values still live on the character's own file
 * and never in the script.
 *
 * ## Safety
 *
 * Automated credentials against a live service need care, so:
 *
 * - **A rejected password is never retried.** `Invalid username/password!` stops
 *   the whole sequence and says so. Retrying is how an automated client walks
 *   into a lockout, and a wrong password will not become right on the second
 *   attempt.
 * - **Each prompt is answered once per connection.** A prompt that repeats means
 *   the answer was refused; a step that carries a credential stops the sequence
 *   rather than answering twice, and a menu is simply not answered again. A row
 *   the realm's script marks `repeat` is the exception and answers every time,
 *   for a **pager** — which asks once per screenful and so comes back because
 *   the answer worked. Never for a credential: see `LoginStep.repeat`.
 * - **Nothing is sent if the answer is not configured.** A missing password
 *   leaves the prompt for the player rather than sending an empty line, and a
 *   placeholder the client cannot fill in is refused rather than typed.
 * - **The account-creation prompts are never answered.** `prompt-new-password`
 *   is *choose a password*, and answering it makes an account.
 *
 * Answers go through the arbiter at `user` priority: they are on the player's
 * behalf, and must outrank anything automated.
 */
import type { CommandQueue } from './CommandQueue';
import { t } from '../app/i18n';
import { commandOf } from '../../shared/commands';
import { credentialsNamed, fillLogin, stepMatches, type Credential } from '../../shared/login';
import { NO_LEARNED_WAY, type LearnedWayIn } from '../../shared/loginLearning';
import { endsAsPrompt, type Block } from '../../shared/blocks';
import type { LoginConfig, LoginStep } from '../../shared/config';
import type { SessionModule } from './Module';
import type { DecisionKind, NoticeSink } from '../../shared/decisionSettings';

const STOP: DecisionKind = 'login-stop';
/** A login script's answer to a screen before the realm, never a step (`SessionManager`'s send). */
export const LOGIN_STEP: DecisionKind = 'login-step';

export interface LoginEvents {
  notice?: NoticeSink;
  /** The next prompt is owed: the socket opened, or an answer reached the wire. */
  promptOwed?(): void;
  /** A prompt or the statline arrived, which pays what the way in owes. `text` is the line. */
  prompted?(text: string): void;
  /**
   * Whether the realm is owed: yes at each answer that reaches the wire with
   * automation on, no once the statline shows, the sequence stops or
   * automation goes off. A login that answered its way to a prompt no row
   * answers is otherwise never noticed (`LinkWatch.oweRealm`).
   */
  realmOwed?(owed: boolean): void;
}

/**
 * Why a *lost* socket must not be dialled again.
 *
 * The login sequence already stands itself down for both of these, and both
 * are facts only this side of the client knows: the socket closing looks
 * identical either way. Auto-reconnect reads the same latch rather than
 * keeping a second copy of it — a second copy is how the two answers drift,
 * and the one that would drift here dials somebody back into a realm they
 * walked out of, with their password.
 *
 * - `left-realm` — the player typed their way out and the BBS then hung up.
 * - `login-refused` — the realm rejected the credentials. Redialling is how an
 *   automated client walks into a lockout, which is the reason the sequence
 *   stops rather than retries in the first place.
 * - `LockedOut` — the realm refuses this login for a stated time. Nothing is
 *   dialled until it has passed, and then the character is dialled back (the
 *   user, 2026-12-10: a lockout must not leave a character offline).
 */
export type StandDown = 'left-realm' | 'login-refused' | LockedOut;

/** The realm's own figure: `You may try again in 15 minute(s).` */
export interface LockedOut {
  readonly lockedOutMinutes: number;
}

/** Whether a stand-down ends by itself, where the other two wait for the player. */
export function isLockout(why: StandDown | null): why is LockedOut {
  return why !== null && typeof why === 'object';
}

/**
 * Whether nothing dials the character back, so the lap ends with the
 * connection. A lockout is the realm's doing and is dialled back: the lap is
 * held for it, as for a lost link.
 */
export function staysOut(why: StandDown | null): boolean {
  return why !== null && !isLockout(why);
}

/** Whether the line's last words are this row's, as `stepMatches` compares them. */
function endsIn(step: LoginStep, text: string): boolean {
  const when = step.when.trim().toLowerCase();
  return when.length > 0 && text.trimEnd().toLowerCase().endsWith(when);
}

/** Whether two scripts are the same rows in the same order. */
function sameScript(before: readonly LoginStep[], after: readonly LoginStep[]): boolean {
  return (
    before.length === after.length &&
    before.every(
      (step, index) =>
        step.when === after[index]?.when &&
        step.send === after[index]?.send &&
        (step.repeat ?? false) === (after[index]?.repeat ?? false)
    )
  );
}

export class LoginAutomator implements SessionModule {
  /** Menu rows already used this connection: `s:<index>` in the script, `l:<when>` learned. */
  private used = new Set<string>();
  /**
   * Credentials already sent this connection.
   *
   * The account's own *used once*, kept per credential rather than per row
   * because a row is not the unit: two rows may answer one prompt in two
   * spellings, and a realm may re-ask in wording neither of them matched the
   * first time. Which credential is about to go out is the only test that does
   * not depend on how the script happens to be written or ordered.
   */
  private sentCredentials = new Set<Credential>();
  /** The script names no credential and the account is set: said once. */
  private saidAccountUnsent = false;
  private stopped = false;
  /**
   * Why the sequence stopped, when the reason outlives this connection.
   *
   * `stopped` alone cannot say: it is set both by the player walking out and by
   * the realm refusing the password, and the two are different answers to
   * *should this connection be dialled again*. See `standDown`.
   */
  private why: StandDown | null = null;
  /** The player asked to leave; the next menu is them arriving there, not a way in. */
  private leaving = false;
  private done = false;
  /** The realm's menu came up with automation off and was left alone: said once. */
  private saidHeldAtMenu = false;
  /** An answer went out with automation on and the realm has not been reached since. */
  private owesRealm = false;

  /**
   * @param entersRealm the master switch: off, the login stops at the realm's
   *   menu, the last prompt before the realm, and leaves `E` to the player.
   * @param learned what the player taught on earlier ways in (`LoginLearner`),
   *   answered ahead of the script.
   */
  constructor(
    private config: LoginConfig,
    private readonly queue: CommandQueue,
    private readonly events: LoginEvents = {},
    private entersRealm = true,
    private readonly learned: LearnedWayIn = NO_LEARNED_WAY
  ) {}

  configure(config: LoginConfig, entersRealm: boolean): void {
    this.entersRealm = entersRealm;
    /*
     * A changed script invalidates what has been used, because `used` is keyed
     * by *index*.
     *
     * The file is hot-reloaded, and `noAccountRow` sends the player to edit it
     * — while sitting at the prompt it names. Reindexed underneath, an
     * untouched row reads as used (the sequence stalls silently) or a menu
     * reprint reads as the account coming back (the sequence stops). Keyed by
     * index rather than by wording because two rows may legitimately share a
     * `when`; clearing is the cheaper half of that trade, and the cost of it is
     * one prompt answered twice across an edit the player just made.
     */
    if (!sameScript(this.config.steps, config.steps)) this.used.clear();
    this.config = config;
    this.settleRealm();
  }

  reset(): void {
    this.used.clear();
    this.sentCredentials.clear();
    this.saidAccountUnsent = false;
    this.stopped = false;
    this.why = null;
    this.leaving = false;
    this.done = false;
    this.saidHeldAtMenu = false;
    // Nothing is said: the socket's own reset put down whatever was owed across it.
    this.owesRealm = false;
  }

  /** True once a status line or a room's exits have been seen: the sequence is over. */
  get complete(): boolean {
    return this.done;
  }

  /**
   * Why a socket that has just been lost must not be dialled again, or null.
   *
   * Only a **completed** exit counts: MajorMUD's `Your character has been
   * saved.`, or the menu arriving after the request. The request is not
   * leaving — the realm refuses one and interrupts another — and read early
   * it stood down a link lost three hours after an exit a kobold had broken
   * (2026-09-18). It lasts while the character is out of the realm. A lockout
   * is the one that carries its own end (`isLockout`).
   */
  get standDown(): StandDown | null {
    return this.why;
  }

  /** What the player typed. `break` cancels a pending exit. */
  observeCommand(command: string): void {
    if (commandOf(command.trim().split(/\s+/)[0] ?? '') === 'Break') this.leaving = false;
  }

  /**
   * The socket opened. When this client is the one logging in, the first
   * prompt is owed; without an account to send, the player is logging in.
   */
  opened(): void {
    if (this.config.enabled) this.events.promptOwed?.();
  }

  onBlock(block: Block): void {
    this.answer(block);
    this.settleRealm();
  }

  /** The realm stops being owed once it is reached, or once this login waits for the player. */
  private settleRealm(): void {
    if (!this.owesRealm) return;
    if (!this.done && !this.stopped && this.config.enabled && this.entersRealm) return;
    this.owesRealm = false;
    this.events.realmOwed?.(false);
  }

  private answer(block: Block): void {
    /*
     * Whatever the way in owes is paid by a prompt or the statline, never by
     * the echo of an answer: Paradigm echoed `********` and then sent nothing
     * for seven hours (`logs/2026-10-06_00-27-14_rayzor.mudcap.jsonl`). Once
     * the realm is reached nothing more is owed; with no automated login
     * nothing ever was, and the call finds nothing to pay. A room's exits pay
     * it too, since they end the login below: they are drawn before the first
     * statline, which then paid nothing, and ten characters standing in the
     * realm were hung up 15 s after each login (OCI, 2026-12-31).
     */
    if (!this.done && (endsAsPrompt(block) || block.type === 'room-exits')) {
      this.events.prompted?.(block.text);
    }
    /*
     * The player asked to leave. A request, not the leaving: what it arms is
     * the reading of the menu that follows, which is the same menu the script
     * answers on the way in — and answering it would put them straight back
     * in a realm they just left.
     */
    if (block.type === 'user-exits-realm') {
      this.leaving = true;
      return;
    }
    // And the realm called it off: a blow, a spell, a player's attack.
    if (block.type === 'user-exit-interrupted') {
      this.leaving = false;
      return;
    }
    // MajorMUD says the exit completed (bearfather's wire, 2026-09-17); the
    // GreaterMUD family says nothing and draws the menu.
    if (block.type === 'user-left-realm') {
      this.leftTheRealm();
      return;
    }
    if (this.leaving && (block.type === 'prompt-menu' || block.type === 'prompt-selection')) {
      this.leftTheRealm();
      return;
    }
    /*
     * Back in the realm on the same connection — `E` at the menu — so nothing
     * has been left. Kept, the stand-down outlived its truth as `leaving` did,
     * and a link lost hours later was not dialled back. A refused login stays:
     * a player who typed their way in has not fixed the script's password.
     */
    if (block.type === 'status-line' && this.why === 'left-realm') this.why = null;
    if (!this.config.enabled || this.stopped) return;

    // The status line means we are in the realm. Nothing further to answer, and
    // continuing to match prompts in game would be a way to send `P` at a
    // conversation that happens to look like a menu. A room's exits say the
    // same where the statline is one this client cannot read (a custom line,
    // or none): unread, the realm stayed owed and a healthy login was hung up.
    if (block.type === 'status-line' || block.type === 'room-exits') {
      this.done = true;
      return;
    }
    if (this.done) return;

    if (block.type === 'login-failed') {
      this.stopped = true;
      const minutes = block.groups['minutes'];
      if (minutes === undefined) {
        this.why = 'login-refused';
        this.events.notice?.(t('automation.login.rejected'), STOP);
      } else {
        this.why = { lockedOutMinutes: Number(minutes) };
        this.events.notice?.(t('automation.login.lockedOut', { minutes }), STOP);
      }
      return;
    }

    /*
     * *Choose a password*, which is the account-creation path.
     *
     * Refused ahead of the script rather than left to it: the prompt says
     * `password`, so a perfectly reasonable row (`when: password`) matches it,
     * and answering would create an account with the player's credentials on a
     * realm they have one on already. The classifier types it separately for
     * exactly this reason (`patterns.ts`), and this is now the only thing that
     * reads that type.
     */
    if (block.type === 'prompt-new-password') return;

    /*
     * The realm's own menu, whose answer is the way into the game. With
     * automation off the login stops here, and the player types `E` to enter
     * the realm.
     */
    if (block.type === 'prompt-menu' && !this.entersRealm) {
      if (!this.saidHeldAtMenu) {
        this.saidHeldAtMenu = true;
        this.events.notice?.(t('automation.login.heldAtMenu'), STOP);
      }
      return;
    }

    /*
     * Every prompt, matched on its own text — the account's two included.
     *
     * Matched rather than *sequenced*, and each step used once. A BBS does not
     * always ask everything — a realm with one character skips the character
     * menu — so a script that insisted on its own order would stall on the
     * first prompt that did not arrive. First unused match wins, which handles
     * a skipped menu for free and still cannot answer the same menu twice.
     */
    /** A credential row matched but its credential has already gone out. */
    let repeated = false;
    /*
     * Whether this line is a *prompt*, which is what a credential may answer.
     *
     * A menu answer is `P` or `1` and costs nothing if a stray line matches it.
     * The account is different: matched on text alone it would go out at any
     * line containing the row's wording, and a BBS prints plenty pre-login —
     * `(C)hange Password`, `Forgot your password? mail sysop`. That is the
     * password in the clear at a live service, one line before the prompt that
     * asks for it, and it is a hazard this module did not have while the
     * credentials were keyed on a block type.
     *
     * Two ways to be one, because two things can know. A typed prompt is the
     * strong one, for a realm whose prompts are in `patterns.ts`; it holds
     * whatever the framing did, which is why nothing that works today changed.
     * `flush` is the other, and it is the only fact available on a BBS the
     * classifier has never met.
     *
     * **`flush` is evidence, not proof**, and `SessionManager`'s own framing
     * note says so in terms: it means the tokenizer found no terminator before
     * the idle window, which is *usually* the server waiting and occasionally a
     * line genuinely split across a pause — measured on bearfather at 88ms
     * minimum and 686ms maximum for one logical line in two socket writes. So
     * this narrows the hazard rather than closing it: a banner fragment ending
     * mid-pause can still be flushed. What closes the rest is the row's own
     * wording, which is why the shipped rows say `Please enter your password`
     * and not `Password` — a `when` short enough to appear inside a menu line
     * is a `when` that can answer one.
     */
    const isPromptLine = endsAsPrompt(block);

    /*
     * An account configured that the script has no row to send.
     *
     * `enabled` is only true with both credentials, so this is a player who
     * filled the account in and will watch the client sit at the username
     * prompt doing nothing — and every other refusal here is silent by design,
     * so nothing else would say why. The way in is a character that states its
     * own `login.steps` to change one row: that **replaces** the realm's list,
     * taking the account's two rows with it.
     *
     * Reported, not stopped: the menus below may still be worth answering, and
     * the player may be logging in by hand on purpose.
     */
    /*
     * The learned rows first: each is the player's own answer at that prompt,
     * and a script row they answered otherwise is no longer used.
     */
    const rows = [
      ...this.learned.rows().map((step) => ({ step, key: `l:${step.when}`, learned: true })),
      ...this.config.steps.flatMap((step, index) =>
        this.learned.retires(step) ? [] : [{ step, key: `s:${index}`, learned: false }]
      )
    ];
    if (
      !this.saidAccountUnsent &&
      !rows.some(({ step }) => credentialsNamed(step.send).length > 0)
    ) {
      this.saidAccountUnsent = true;
      this.events.notice?.(t('automation.login.noAccountRow'), LOGIN_STEP);
    }

    /*
     * A line that ends in a pager's prompt is the pager asking, whatever else
     * is on it, and only a pager row answers it. Omniverse's page ran out on
     * the realm menu's own prompt line, `[MAJORMUD]: (N)onstop, (Q)uit, or
     * (C)ontinue?`: the menu row's `E` went to the pager, the pager row's `Q`
     * to the menu drawn after it, and with both rows spent the login sat at
     * `[MAJORMUD]:` for 43 minutes (`2026-12-27_22-43-33_yang.mudcap.jsonl`,
     * OCI, t=6433). The other rows stay unspent for the prompt that follows.
     */
    const paging =
      isPromptLine && rows.some(({ step }) => step.repeat === true && endsIn(step, block.text));

    for (const { step, key, learned } of rows) {
      if (!stepMatches(step, block.text)) continue;
      if (paging && step.repeat !== true) continue;
      /*
       * A `repeat` row is answered only on a line that ends as a prompt. The Major BBS v10 prints
       * `(N)onstop, (Q)uit, or (C)ontinue?` with `\r\n` straight after it when
       * the screen it pages has ended, and carries on without input; the `Q`
       * answering that line reached the TOP menu and opened QWK-mail on every
       * login (`logs/2026-11-01_04-10-22_soul.mudcap.jsonl`, OCI). A newline
       * after the pager line means the BBS has already moved on.
       */
      if (step.repeat === true && !isPromptLine) continue;
      // A learned row is a prompt's own text, so it answers a prompt and nothing else.
      if (learned && !isPromptLine) continue;
      const names = credentialsNamed(step.send);
      if (names.length > 0) {
        // A credential answers a *prompt* and nothing else. See `isPromptLine`.
        if (!isPromptLine) continue;
        /*
         * And it goes out once per connection.
         *
         * The account coming back means the realm refused it, and answering
         * again loops towards a lockout. Asked **before** the used-row check
         * and keyed on the credential rather than the row, because the row is
         * not the unit: a script may hold two rows that both send
         * `{password}` in different wordings, and the realm may re-ask in the
         * one that did not match the first time — so *this row has been used*
         * answers no while the password has plainly gone out. Recorded and
         * skipped rather than stopped here, because a later row may still be a
         * menu worth answering on this same line.
         */
        if (names.some((name) => this.sentCredentials.has(name))) {
          repeated = true;
          continue;
        }
      } else if (this.used.has(key) && !step.repeat) {
        /*
         * A menu that came back. Ordinary — a BBS reprints one after an
         * unrelated line — and skipping to the next unused row handles it.
         *
         * Unless the row says it is a **pager**, which is asked once per
         * screenful rather than once per way in: see `LoginStep.repeat`. Such
         * a row is answered every time, and never reports the prompt as having
         * come back — coming back is what it is for.
         */
        continue;
      }

      const filled = fillLogin(step.send, this.config);
      if (filled.kind === 'unknown') {
        this.stopped = true;
        this.events.notice?.(
          t('automation.login.unknownPlaceholder', {
            placeholder: filled.placeholder,
            promptText: step.when
          }),
          STOP
        );
        return;
      }
      if (filled.kind === 'missing') {
        this.stopped = true;
        this.events.notice?.(
          t('automation.login.credentialMissing', { credentialType: filled.credential }),
          STOP
        );
        return;
      }

      this.used.add(key);
      // A learned answer is this line's answer: a script row matching it is spent with it,
      // unless the line is a pager's, where the other rows wait for their own prompt.
      if (learned && !paging) this.spendScriptRowsAt(block.text);
      for (const name of filled.credentials) this.sentCredentials.add(name);
      this.send(
        // On the wire: the learner reads the screen it answered as spent.
        () => this.learned.answered(block),
        filled.command,
        // The reason is written down; a step carrying a credential is named by
        // what it asked for rather than by the answer it produced.
        filled.credentials.length > 0
          ? t('automation.login.reasonCredential', {
              credentialType: filled.credentials.join(', ')
            })
          : t('automation.login.reasonMenu', { promptText: step.when }),
        /*
         * The record, not the wire. `reportable` arms on a password prompt the
         * classifier typed and falls back to an exact match against the
         * configured password; neither survives a realm this client cannot
         * type, answered with `login {user} {password}`. The module doing the
         * filling in is the one place that knows for certain.
         */
        filled.credentials.includes('password')
      );
      return;
    }

    if (repeated) {
      this.stopped = true;
      this.events.notice?.(
        t('automation.login.promptRepeated', { promptText: block.text.trim() }),
        STOP
      );
    }
  }

  private spendScriptRowsAt(text: string): void {
    for (const [index, step] of this.config.steps.entries()) {
      if (credentialsNamed(step.send).length === 0 && stepMatches(step, text)) {
        this.used.add(`s:${index}`);
      }
    }
  }

  private send(sent: () => void, command: string, reason: string, secret = false): void {
    this.queue.enqueue({
      command,
      priority: 'user',
      reason,
      decision: LOGIN_STEP,
      ...(secret ? { secret: true } : {}),
      /*
       * An answer means what it means only at the screen it answers. The
       * queue can hold one — behind the player's half-typed line, then behind
       * the combat band that outranks `user` — and past the status line it is
       * a game command: bearfather's pager answer `Q` reached the realm twice
       * on 2026-09-17, and MajorMUD v1.11p read it as the exit both times
       * (the GreaterMUD family's table has no `q`). A stopped or switched-off
       * sequence sends nothing either.
       */
      stillWanted: () => this.config.enabled && !this.done && !this.stopped,
      // On the wire, so the next prompt is owed; the echo does not count.
      onSent: () => {
        this.events.promptOwed?.();
        // And the realm, from this answer: with automation off the login stops at its menu.
        if (this.entersRealm) {
          this.owesRealm = true;
          this.events.realmOwed?.(true);
        }
        sent();
      }
    });
  }

  /** An exit completed: stand down, and say so once per exit. */
  private leftTheRealm(): void {
    this.leaving = false;
    if (this.why === 'left-realm') return;
    this.stopped = true;
    this.why = 'left-realm';
    this.events.notice?.(t('automation.login.leftOnPurpose'));
  }
}

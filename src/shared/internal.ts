/**
 * The client's *internal* settings: how it behaves about its own commands.
 *
 * Not the options file, and deliberately not a profile. The options file is
 * the player's — what to send, when to run, which alerts to raise — and every
 * value in it is a choice a player makes about a character. This is a choice
 * the *client* makes about itself: which of the commands it sends on its own
 * behalf are housekeeping the console should not be cluttered with. It lives
 * in its own file so that it can still be read, edited and hot-reloaded like
 * everything else, without a settings screen learning about it and without a
 * profile being able to override it into something two characters disagree
 * on.
 *
 * Dependency-free: main reads and coerces it, and the renderer may show it.
 */
import { bool, isRecord } from './values';

/**
 * Which of the client's own commands stay out of the console.
 *
 * A quiet command is one automation sends whose echo and answer are
 * withheld from the terminal until the status line that acknowledges it —
 * `rm`, which answers `Location: 1,2147` and is asked on every arrival so the
 * map knows where it is, and the idle `l` that re-reads the room every
 * forty-five seconds. Everything the *player* types is always shown, and so
 * is anything the server volunteers in the middle of the answer — a monster
 * walking in, somebody talking — because those are not the answer.
 */
export interface QuietConfig {
  enabled: boolean;
  /**
   * Command words, matched against the first word of what automation sent.
   *
   * The client's own room read has no first word — it is a bare Enter, so
   * that `l`'s `<name> is looking around the room.` is not broadcast every
   * few rounds — and answers to `enter` here instead (`BARE_ENTER`).
   */
  commands: string[];
}

export interface TerminalInternalConfig {
  quiet: QuietConfig;
  /**
   * Whether the console decorates what it recognises — a glyph beside a shop
   * or bank's name, a name that can be clicked for what the realm knows.
   * Nothing here touches the grid: decorations sit outside the cells, and a
   * sequence that counts rows or columns never sees them.
   */
  enrich: boolean;
}

/**
 * Which commands the palette lists under *Pinned*, where it opens, on a fresh
 * client: command ids, exact or with a trailing `*` (`loop:*` is every loop).
 *
 * This is what somebody *starts* with: every row's pin adds or removes a
 * command, and that choice is remembered per client (`usePinnedCommands`)
 * rather than written back here, so a click never rewrites a file full of the
 * user's own comments. Editing this block still wins for any command it
 * changes its mind about.
 */
export interface PaletteInternalConfig {
  pinned: string[];
}

/**
 * Which toolbar buttons a fresh client draws.
 *
 * The toolbar is one row of glyphs and the vocabulary behind it is every
 * automation switch plus the transport controls — far more than a row. So the
 * same two-source rule the palette's pins follow applies here: this states
 * what somebody *starts* with, the kebab at the end of the row moves a button
 * on or off, and that choice is remembered per client rather than written back
 * (`useToolbarPins`). A preference changed by clicking must not make the
 * client rewrite a file full of the user's own comments — and editing this
 * block still wins for any button it changes its mind about.
 */
export interface ToolbarInternalConfig {
  pinned: string[];
}

/**
 * Every number the client uses to decide something, in one place.
 *
 * The rule this exists for: **no value that makes a determination is written
 * into the code that acts on it.** A timeout that turns out to be too short on
 * somebody's link, a retry count that is one too few for their realm, a cap
 * that truncates a listing their server actually sends — every one of those was
 * a code change, a rebuild and a release, for a number. They are all here now,
 * so the answer is an edit to a file the player owns.
 *
 * Two things follow from that, and both are deliberate:
 *
 * - **The type is derived from the defaults, not written beside them.**
 *   `TUNING_DEFAULTS` is the only statement of what exists; `TuningConfig` is
 *   `typeof` it. That is the closed-union rule taken one step further — a
 *   field cannot be in the type and not in the runtime shape, because there is
 *   only one shape.
 * - **The coercion walks that shape rather than naming each key.** A number
 *   added below is read, bounded and defaulted with no second edit, so the
 *   half that validates cannot fall behind the half that declares.
 *
 * What is deliberately *not* here: anything in `src/shared/` that is not this
 * file. That directory is dependency-free by rule so main, preload and the
 * renderer can all import it, which means nothing in it can read a file — so
 * `MAX_BLESSINGS`, `COPPER_PER_GOLD` and the filename cap stay where they are.
 * The first two are the realm's own arithmetic rather than a determination
 * this client makes; the third is a filesystem limit.
 */
const TUNING_DEFAULTS = {
  /** Framing, negotiation and the socket itself — `src/main/net/`. */
  net: {
    /**
     * How long to wait for a socket to open before giving up on it.
     *
     * Generous for a BBS on a slow link and far short of the operating
     * system's own patience, which is what matters: the OS gives up on an
     * unanswered SYN after roughly two minutes, and a client that waits that
     * long has already stopped being usable.
     */
    connectTimeoutMs: 15_000,
    /**
     * Trailing window in which repeated geometry changes coalesce into one
     * NAWS report. A pane transition remeasures on every frame; without this,
     * one drag puts a report on the wire per frame of it.
     */
    nawsCoalesceMs: 150,
    /**
     * Cap on a single unterminated line held in the framing buffer. Past this
     * the content is not a line in any useful sense and is released as one:
     * losing the framing beats losing the process.
     */
    maxPendingBytes: 64 * 1024,
    /**
     * Longest partial escape sequence held back while the rest of it is
     * awaited. CSI sequences in this domain are far shorter; the cap only
     * stops a stuck stream when a lone ESC arrives and nothing follows.
     */
    maxPartialEscapeBytes: 32,
    /**
     * Longest Telnet subnegotiation payload collected while its `IAC SE` is
     * awaited. A server that opens one and never closes it would otherwise
     * swallow the rest of the session into the buffer.
     */
    maxSubnegotiationBytes: 8192,
    /**
     * How long after `end()` a closing socket is destroyed outright. `end()`
     * waits for the FIN handshake; this guarantees the socket is gone even if
     * the peer never replies.
     */
    destroyDelayMs: 250
  },
  /**
   * Dialling back a connection that was *lost* — `src/main/session/Reconnect.ts`.
   *
   * The ladder is `min(maxDelayMs, attempts * stepMs)`, so with the shipped
   * numbers the first attempt is immediate and the rest wait 5s, 10s, then 15s
   * for as long as it takes. Two keys rather than a list of four waits because
   * the shape generalises: somebody on a link that takes a minute to come back
   * raises `maxDelayMs` and gets a slower ladder, without a schedule to edit.
   */
  reconnect: {
    /** What each consecutive failure adds to the wait before the next one. */
    stepMs: 5_000,
    /** Where the wait stops growing, and sits for every attempt afterwards. */
    maxDelayMs: 15_000,
    /**
     * Consecutive connections that **opened and were dropped** before settling,
     * before the client stops dialling and says so.
     *
     * Far lower than a character's `reconnectTries` and bounding a different
     * thing. An outage refuses or never answers, and dialling that for as
     * long as it takes is the whole point of that setting. A server that accepts and hangs up
     * seconds later is a full BBS, a realm rebooting — or a front end
     * answering a refused password with a sentence this client has no pattern
     * for, in which case the credentials go back out on every rung.
     */
    maxFlaps: 5,
    /**
     * How long a connection must hold before the next loss starts the ladder
     * over rather than continuing it.
     *
     * Without this the ladder resets on every socket that opens, and a server
     * that *accepts and immediately drops* — a full BBS, a realm rebooting —
     * is dialled again at the speed TCP can manage, for ever. That is the one
     * shape of this feature that would be worse than not having it, and it is
     * aimed at somebody else's host.
     */
    settledMs: 30_000,
    /**
     * What is added to a login lockout's stated minutes before the character
     * is dialled again (the user, 2026-12-10: fifteen seconds), so the client's
     * clock running ahead of the realm's does not dial into the lockout.
     */
    lockoutMarginMs: 15_000,
    /**
     * How long a command may go unanswered before the link is called dead.
     *
     * The socket staying open is not evidence that anything is on the other
     * end of it: a NAT table that forgot the flow, a host that went away
     * without a FIN, a link that dropped mid-round all leave a writable socket
     * that will never answer again, and the client sat at one reporting
     * `connected` until somebody noticed. Nothing else here can see that —
     * `Reconnect` only ever hears about a socket that *closed*.
     *
     * Counted only while an answer is **owed**: the clock starts when a
     * command goes on the wire and stops at the next byte in. Wire silence on
     * its own would be the wrong reading twice over — this realm repaints its
     * status line unprompted every thirty seconds (`Routines.noteSent`), so
     * fifteen seconds of it is ordinary, and a client that has asked for
     * nothing is owed nothing. Every command this family answers is answered
     * with at least a status line, and promptly.
     *
     * On the way in the same number times the next prompt, owed when the
     * socket opens and after each login answer, and the echo of an answer
     * does not stop it: Paradigm echoed `********` and then sent nothing for
     * seven hours (2026-10-06). Measured: a login step answered within 1s,
     * the first prompt within 4s.
     *
     * `0` switches it off. The keep-alive (`automation.idle`) is what supplies
     * the traffic on a character nobody is playing; with both off, a link that
     * dies while nothing is being sent stays undetected, which is the honest
     * answer rather than a guess about silence.
     */
    silentForMs: 15_000
  },
  /** The learned login — `automation/LoginLearner.ts`. */
  login: {
    /** Complete logins in a row a learned answer's prompt may be missing from before it is forgotten, unless it came up again after the login that taught it. */
    forgetAfterMisses: 3,
    /**
     * How long after its last answer a login with automation on may stay
     * short of the realm before the client hangs up and dials again
     * (`LinkWatch`). Measured on 330 logins from OCI, 24 to 30 Dec 2026: half
     * were in the realm 0.8s after the last answer, nine in ten within 2.4s,
     * and the slowest took 32s, behind a stall of this process. `0` is off.
     */
    stalledAfterMs: 60_000
  },
  /** Reading the stream — `src/main/parse/`. */
  parse: {
    /** A text match on its own. Most blocks never get a colour opinion. */
    baseConfidence: 0.8,
    /** Text match plus the colour the rule expected. */
    colourAgrees: 0.95,
    /** Text matched, but not in the colour this rule usually wears. */
    colourDisagrees: 0.6,
    /**
     * Cap on description lines held for one room. A description is defined by
     * what it is *not*, so a room that never completes must not accumulate
     * without bound. Comfortably above the longest seen from the live server.
     */
    descriptionLines: 20,
    /**
     * The most texts whose reading rules are kept (`Classifier` `readersOf`),
     * for each of its two lists and every character together; all are dropped
     * when the count is reached. 96 minutes of one character printed 7,060
     * different texts in 167,991 lines (2026-12-15).
     */
    textsKept: 32_768,
    /**
     * Cap on the lines of a `who` listing.
     *
     * A key rather than a constant because it is the only listing whose length
     * is the **realm's** business: a `who` has one row per person logged in.
     * What actually ends the listing is the status line the server prints after
     * it, so this is the backstop for a realm whose prompt this client has
     * never met — and it has to sit above any population somebody plays on.
     *
     * It shipped as 60 beside the pattern, and a realm with more adventurers
     * than that truncated the roster: everybody past the sixtieth row was
     * dropped, the listing stopped marking them online, and the rows after the
     * cut were fed back through the classifier one at a time. The symptom was a
     * `who` listing on screen with the client saying the person on it was
     * offline.
     */
    rosterLines: 400,
    /**
     * How often a monster heals itself, in milliseconds.
     *
     * A monster regenerates on a server tick and **nothing announces it**, so a
     * wound estimate built from damage alone only ever falls and drifts below
     * the truth as a fight drags on. The realm data states the amount per
     * monster (`Monsters.HPRegen`) and the cadence is realm-wide; this is the
     * cadence.
     *
     * 30 s on GreaterMUD (6 rounds of 5 s) and 90 s on stock MajorMUD (18
     * rounds), read out of MMUD-Explorer's `GMUD_MOB_HPREGEN_ROUNDS` /
     * `STOCK_MOB_HPREGEN_ROUNDS` and its monster detail line, which spells both
     * out in words. GreaterMUD's is the default because it is this client's
     * default realm.
     *
     * **A key rather than a constant because realms change it.** The test realm
     * on `orohost` runs five times faster on purpose, which makes its tick 6 s —
     * and a number that moves by a factor of five between two servers of the
     * same game is exactly the kind this project refuses to bury beside the code
     * that acts on it.
     */
    mobRegenMs: 30_000,
    /**
     * How long a monster that was fighting the character may still walk in
     * after it, ms: `Mob.CheckFollow` stops tracking after 30 s (todo
     * 20261018-1314-02). A setting because a realm's own timing may differ, as with `mobRegenMs`.
     */
    followMs: 30_000,
    /**
     * How long after this character's own landed blow an unattributed damage
     * line still reads as that blow's weapon proc, in milliseconds.
     *
     * **The backstop, not the discriminator.** What actually binds a proc to
     * the blow that fired it is that the server composes the two into one
     * write, so nothing but the repainted prompt sits between them — see
     * `CharacterTracker.apply`, which breaks the binding on any other block.
     * A window on its own could not do that job: the server writes a whole
     * round in one breath, so a party member's article-led spell is inside 41
     * ms as readily as a proc is (`A withering blast of dragonfire sears
     * storm giant king for 163 damage!`, captures/168, which is Vulcan's).
     *
     * This bounds the case adjacency cannot: a blow, then a long silence, and
     * then an unattributed line that is nobody's proc. **Measured, not
     * chosen**: 581 procs across the recorded sessions of 2026-09-06, median
     * 3 ms behind the blow and slowest 41 ms. A second is two orders of
     * magnitude above that and still a fifth of a combat round.
     */
    procWindowMs: 1000,
    /**
     * How long an attack stays owed a `*Combat Engaged*` (`OwedAttacks`, todos
     * 802 and 763): the backstop for a refused attack no later echo retires.
     * **Measured** over 105,052 recorded engagements, scored by the first blow
     * this character landed after each (94,904 have one): with the echo
     * retiring, 28 bound wrongly from 1 s to 4 s and 29 from 5 s, while the
     * unbound fell 79, 41, 33, 23, 20, 16 at 1, 1.5, 2, 3, 4, 5 s; without an
     * end, 172 wrong. The longest before the wrong ones rise.
     */
    engageBindMs: 4000,
    /**
     * How long this character's kill may go without its experience or its
     * `*Combat Off*` before the fight counts as over (`UnpaidKill`). Both come
     * within 48 ms of the death in 99.9% of 20,440 kills (OCI, 2026-12-27 and
     * 28), so this is a round (5.0 s measured) and a margin: a fight that goes
     * on, an area spell's or a namesake's, shows a swing first.
     */
    unpaidKillMs: 6000,
    /** Remembered attackers in one fight. The names matter, not the count. */
    maxAttackers: 12,
    /** Monsters tracked in one fight. The oldest ledger is dropped. */
    maxLedgers: 8,
    /**
     * Unanswered room blocks remembered — directions, peeks and the client's
     * own re-reads share the queue. Deep enough for a burst a player can type
     * or a walk can enqueue, shallow enough that a client which has lost the
     * thread stops pretending.
     */
    maxPendingMoves: 12,
    /**
     * Commands sent and not yet seen echoed back.
     *
     * The server echoes what it is given, in order, and it does not wait for
     * one command to be answered before echoing the next: a burst arrives back
     * as a run of bare lines, one per command. So *what this client sent* has
     * to be a queue for the same reason `maxPendingMoves` is one — sends are
     * pipelined and answers are not instant.
     *
     * It shipped as a single value, and only the **last** command of any burst
     * was ever recognised as its own echo. Everything else was typed against
     * the rule table as though the game had said it, which is how a paste came
     * to teach the client a room it had never been in.
     *
     * Above the ~20 commands the server will hold in flight, so a legitimate
     * burst cannot overflow it and lose an echo out of the front.
     */
    maxPendingEchoes: 32,
    /**
     * How long one of them may wait before the client gives up on it.
     *
     * The depth cap above and this are the same claim on two axes — *this
     * client has lost the thread* — and until 2026-09-03 only the depth one
     * existed. A sentence the parser cannot read answering a move leaves the
     * claim outstanding for ever, and six things gate on it: the escape,
     * `Walker.start`, `LoopRunner.advance`, the walk home and auto-combat.
     * Exactly one of those had a clock of its own, so a lost step cost a
     * character every one of the others for the rest of the session.
     *
     * Long enough to cover a step the server is slow with — the movement round
     * measured 1,239ms — and short enough that a fight is still a fight when
     * it lapses.
     */
    staleMoveMs: 8000,
    /**
     * A step unanswered this long is probed: `rm` goes out behind it, and its
     * answer is an ordered one — the server answers in the order it was
     * asked — so a `Location:` arriving with the step still unanswered proves
     * the step produced nothing and it is dropped at once, while a probe
     * still unanswered proves the server is slow and the step waits, up to
     * `staleMoveMaxMs` (todo 10: a `n` answered after nine seconds cost a
     * loop its place). Thirty seconds is a link that has gone.
     *
     * This is the floor of the probe clock. The server's move delay is
     * 1,100 ms plus up to 2,000 by the pack's weight (`MoveCommand.cs`), and
     * measured on paramud.mudinfo.net 2026-10-21 (todo 20261020-2037-01) a
     * Medium step answered in 1,649 ms median and a Heavy one at 0.97 of the
     * limit in 3,026 ms, so three seconds named every one of them. The claim
     * queue measures the realm's moves and probes at the slowest recent one
     * plus `walk.nudgeAfterMs`, never under this and never past
     * `staleMoveMs` (`Expectations.probeAfterMs`).
     */
    staleProbeMs: 3000,
    staleMoveMaxMs: 30_000,
    /**
     * How long after its echo a command the table does not name can still be
     * answered by a room, and so be learned as a text exit. The server prints
     * a text exit's room in the answer the echo starts: over 1,560 of them in
     * 120 OCI captures (2026-12-07 to 12-10) the room's exits followed the
     * echo by 6 ms median, 119 ms at p99 and 506 ms at most. Four seconds is
     * past the longest move delay (3,100 ms, `MoveCommand.cs`). A room later
     * than this is a timed passage's or another command's.
     */
    textExitMs: 4000,
    /**
     * Pack changes held against a listing that has not finished arriving. A
     * listing takes about a second; this covers what a person or a fight can
     * do in one, and no more.
     */
    maxPackChanges: 16,
    /** Possible rooms kept for the resolution trace. */
    maxRoomCandidates: 8,
    /**
     * How often the experience total is sampled for the Combat Stats card's
     * rate graph, and how many samples are kept: a minute, and a day of them.
     * The newest sample is updated in place until its minute is spent, so a
     * burst of kills is one point.
     */
    statsSampleMs: 60_000,
    statsSamplesKept: 1440,
    /**
     * The band a line has to be inside to be read as a room's name.
     *
     * Tuned against the capture corpus: the shipped realm's longest is well
     * inside the ceiling, and the floor is what keeps a two-letter answer from
     * being taken for a place. Losing a name is not cosmetic — the room block
     * completes with nothing to look up, so the client stops knowing where it
     * is standing.
     */
    roomNameMinChars: 3,
    roomNameMaxChars: 60
  },
  /** The one writer to the socket, and what drives it. */
  queue: {
    /**
     * How long a half-typed line keeps holding automation after the last
     * keystroke, before it is written off as abandoned. It has to survive any
     * pause a person actually takes mid-word — a release landing in the middle
     * of one produced `lpu thin kobold thief`, said out loud in the room
     * (captured live, 2026-08-26) — and it must not silence the keep-alive for
     * a whole evening because somebody typed two characters and walked away.
     */
    abandonedLineMs: 20_000,
    /**
     * How long an `st` or `i` sent on entering the realm waits for its answer
     * before it is asked again (todo 835), health staying unknown all session
     * otherwise. The same wait as `abandonedLineMs`, the longest the queue
     * itself holds a command for the player; once any answer has come back
     * nothing is asked again.
     */
    unreadRetryMs: 20_000,
    /** How many times it is asked again before the client gives up and says so. */
    unreadRetries: 3,
    /**
     * How long `Hit any key to continue...` may stand with nothing arriving
     * before Enter is sent for it again (the user, 2026-12-01: five seconds).
     */
    pauseRetryMs: 5_000,
    /**
     * How long nothing is sent behind a `top` whose prompt has not come back
     * (`swallowsTypeAhead`). `top 100` took 1.4s on themajorbbs (2026-11-27).
     */
    typeAheadHoldMs: 5_000,
    /**
     * The longest line a card may hand the queue (`asCardCommand`). The
     * longest the realm data makes is an `ask` of 49 characters; a longer line
     * is a pasted blob.
     */
    cardCommandMaxChars: 120,
    /**
     * How long a command the server threw away waits before it is sent again.
     *
     * `You fumble in confusion!` is `ActionFigure.CheckConfusion` discarding
     * whatever was sent at the top of `Player.HandleCommand` — and the same
     * branch puts the character in a **1,000ms `DelayCommand`**, so the status
     * line that follows the fumble arrives *inside* that wait and a resend on
     * it would be sent into a server that is not listening yet.
     *
     * The server's own figure, which is a reading rather than a guess, and the
     * safe direction of the two: waiting too long costs latency where waiting
     * too little costs the command a second time.
     */
    fumbleRetryMs: 1_000,
    /**
     * The longest a command a stun threw away waits for `You are no longer
     * stunned.` before it goes anyway. The longest of 24 stuns in the OCI logs
     * of 2026-12-09 lasted 15 seconds.
     */
    stunHoldMs: 20_000,
    /** How long after the last combat message `mid-round` fires. */
    midRoundMs: 100,
    /**
     * A floor on the idle poll rate, not on the configured quiet period.
     * Unreachable from any options file — it exists so a config that arrived
     * here unnormalised cannot spin a timer hot.
     */
    minIdleTickMs: 100,
    /**
     * How long a queued look is worth sending.
     *
     * The answer is about somebody standing in *this room*, so a look held
     * behind a fight for a minute arrives at a person who has walked out —
     * which is the failure reported 2026-09-07, from the other side. Long
     * enough that a look queued behind a few rounds still goes; shorter than
     * anybody stays put.
     */
    lookExpiresMs: 20_000,
    /**
     * How old the last look at a player may be before they are looked at again
     * the next time they are in the room. A day (Ray, 2027-01-01).
     */
    lookAgainMs: 86_400_000,
    /** Decision-trace entries kept; it answers "why did it do that?". */
    traceLimit: 200
  },
  /** Fighting on the character's behalf — `AutoCombat`. */
  combat: {
    /**
     * How long after the last combat line a round verb goes out. Inside a
     * round rather than between rounds, and the one piece of timing worth
     * taking from `tproxy`. It also collapses a burst of six combat lines into
     * the one round they are.
     */
    roundMs: 100,
    /**
     * The quiet that separates two rounds' blows (`RoundBeat`). Measured
     * 2026-09-26 over 120 recorded sessions: gaps inside one round are under
     * 250 ms in 99% of cases and at most 1.5 s, and gaps between rounds are
     * 2.5 s at the least and 5 s typically. The server's figure: a realm that
     * runs faster divides it by its speed (`RealmSpeed`), down to `speedQuietMs`.
     */
    roundGapMs: 2000,
    /**
     * How long a command proposed on the round tick (a change of attack, a
     * `break`, a re-read of the room) stays worth sending: late, it answers a
     * room that has moved on.
     */
    roundCommandExpiryMs: 2000,
    /**
     * How many rounds `spells.areaPrecast` is asked for in one room with no
     * cast of it confirmed before the room spell goes without it
     * (`RoomPrecast`). A confirmation the client cannot read would otherwise
     * hold the room spell back for good.
     */
    precastRounds: 6,
    /**
     * The round's beat (`RoundClock`): how many of the latest rounds it is
     * fitted through, and how sure the fitted period must be before it
     * replaces `hunting.roundSeconds`. Measured 2026-10-05 on Paradigm over
     * festus's sessions of 1,244 to 2,396 rounds: one beat of 4,999.9 to
     * 5,000.1 ms for the whole connection.
     */
    roundSamples: 120,
    roundPeriodSureMs: 1,
    /**
     * How far from the beat, as a share of a round, a round may land and still
     * be on it, and how many off it in a row start a new beat.
     */
    offBeatShare: 0.25,
    offBeatRounds: 3,
    /**
     * How long an attack on one monster waits for the server's answer before
     * another is sent, at the server's own speed: divided by the realm's
     * speed, never under the least. An answer that says the attack did not
     * start (a spell with no effect, a refused verb) ends the wait at once.
     * Pacing comes from the prompt; this bounds an attack nobody answered.
     */
    engageCooldownMs: 4000,
    engageCooldownLeastMs: 1000,
    /**
     * How long a weapon and an off-hand item going back after the monster a weapon
     * was wielded for wait for `You are now holding` or `You are now wearing` before
     * they are sent again, and how many sends in all before the put-back is
     * said to have failed. MajorBBS answered a line typed ahead up to 3.4 s
     * after it went (OCI captures of 2026-12-28, 137 lines echoed twice).
     */
    putBackRetryMs: 4000,
    putBackTries: 3,
    /**
     * How long a typed `break` stands auto-combat down. The stand-down ends
     * early when the player attacks or the room changes; this is the backstop
     * for standing still.
     */
    breakStandoffMs: 30_000,
    /** How old a sighting of the leader's target may be before it is nobody's. */
    assistFreshMs: 60_000,
    /**
     * Attacking last (`AttackLast`): the re-attacks answering one member at one
     * monster with no round between them, after which that member attacks last
     * too and is no longer answered (the user, 2026-10-25: "stop auto attacking
     * after the 3rd attempt").
     */
    attackLastTries: 3,
    /**
     * Whole rounds of monsters' blows in a fight with none of this character's
     * before the attack is sent again (`SilentFight`). Measured 2027-01-02 over
     * Soul's and Rayzor's MajorBBS logs from 2026-12-20: of some 22,000 waits
     * between blows none was longer than three rounds, and nine were three.
     */
    silentRounds: 3,
    /**
     * The share of a fight's simulated runs survived, at full health, above
     * which a planned fight costs no more than `automation.movement.fightCost`. Below it the
     * plan adds up to `world.survivalCost` (`navigation/plan.ts`). It prices a
     * route; auto-combat never refuses a fight on it (the user, 2026-10-03).
     */
    openAbove: 0.95
  },
  /**
   * How a monster's hazards are priced when auto-combat decides what to hit
   * first — `src/shared/menace.ts`.
   *
   * A blow is hit points and needs no pricing. Everything else a monster can
   * do is priced in **rounds of the whole room's blows against this
   * character**: a round spent paralysed costs whatever everything in the
   * room lands in a round, because that is exactly what happens during it.
   * These are judgements, which is why they are here and not in code.
   */
  menace: {
    /**
     * A round held (`HoldPerson`): unable to leave, in a realm where leaving
     * is the only escape. Whole rounds, like `afraid`, `summon` and
     * `teleported` — a whole-number default takes whole numbers — where the
     * three halves below are fractions of one.
     */
    held: 1,
    /** A round confused, scaled by the spell's stated chance of an action misfiring. */
    confused: 0.5,
    /** A round blind. */
    blinded: 0.5,
    /** A round slowed. */
    slowed: 0.25,
    /** A round afraid, scaled by the stated chance of being shoved out of the room. */
    afraid: 1,
    /** One summoned ally: a fresh monster, in this room, now. */
    summon: 2,
    /** Being teleported somewhere the character did not choose. */
    teleported: 1,
    /**
     * Multiplier for a spell that reaches everybody in the room: it lands on
     * the character whoever the monster is facing, and on the party besides.
     * A whole number, because a whole-number default here takes whole numbers.
     */
    roomWide: 2,
    /**
     * How many three-second effect ticks of a poison or a lasting damage
     * spell are counted. A bite that poisons for a hundred ticks runs five
     * minutes and is cured or outrun long before that; twenty is a minute.
     */
    lastingTicks: 20,
    /**
     * The least one round of the room is worth, in hit points. A room of
     * pure casters lands no blows, and a round held in it is still not free.
     */
    unitFloor: 10,
    /**
     * A death spell fires once; it is spread over this many rounds so it
     * counts towards the order — taken early, at full health — without
     * outweighing every round of blows before it.
     */
    deathOverRounds: 5,
    /**
     * The fight, run (`simulateFight`): how many times, and how long a fight
     * may run before it is called. The shares that read as safe and risky are
     * `automation.combat.safeOddsAbove` and `riskyOddsAbove` (todo 118).
     * Three hundred runs are 3 to 6ms; the figures move a point or two
     * between seeds.
     */
    survivalTrials: 300,
    survivalRoundCap: 120,
    /**
     * How long fights run on the socket's thread before it is handed back,
     * where no worker runs them (`SlicedSimulator`: the tests, the probes, a
     * pool whose worker failed), and how long the odds book sets fights up
     * for at a time. One fight is 3 to 6ms, so a slice holds one or two.
     */
    survivalSliceMs: 8,
    /**
     * How many worker threads run the fights the odds book and the blessing
     * choice ask for (`SimulatorPool`), off the thread that holds the sockets.
     */
    simulatorThreads: 2,
    /**
     * Books the odds book keeps for figures the character had before, so a
     * blessing that lapses and is cast again picks its book up where it was.
     * A lapse moves the figures twice, at the wear-off and at the next `st`,
     * and the recast twice more, so three bring the first book back.
     */
    survivalBooksKept: 3
  },
  /** Asking `stat a` for the game's own figures (`StatAllAsk`). */
  statAll: {
    /**
     * How long what `stat all` is computed from has to hold before `stat a`
     * is asked (todo 45): a blessing cast lands a moment before the next, and
     * a sheet asked between them is asked again. 10 s kept Rayzor's 11.4 h
     * on Paradigm (2026-10-10) to six asks with each basis remembered
     * (todo 45's `basis-changes.mjs`); 5 s and 30 s gave seven and six.
     */
    settleMs: 10_000,
    /**
     * Asks in a row with no sheet back before the realm is taken not to have
     * `stat all` and is not asked again this session.
     */
    unansweredAsks: 3
  },
  /** The art server (`main/art/`, todo 20261019-0931-01). */
  art: {
    /**
     * How long one request may go unanswered. The server holds a portrait
     * request up to 25 s and a poll up to 20 s while it draws, so past 40 s
     * nothing is coming.
     */
    requestMs: 40_000,
    /** How long a portrait may take to draw, from the ask: 13 to 23 s each, ten queued at most. */
    drawMs: 300_000,
    /**
     * How long a living portrait's film still or idle loop may take, from the ask (todo
     * 20261209-1200-01): the Spark draws one at a time, a still in about 90 s and a loop in
     * about 150 s, with up to 20 waiting.
     */
    livingMs: 900_000,
    /** Portraits kept on disk, the newest; a character changing gear often comes back to one. */
    portraitsKept: 100,
    /** Film stills kept on disk, the newest, about 250 kB each. */
    filmsKept: 100,
    /** Idle loops kept on disk, the newest, about 1 MB each. */
    loopsKept: 50,
    /**
     * The least time between one character's new drawings (the user, 2026-11-28):
     * the server keeps no character, only 50 a day per install from midnight.
     */
    newPortraitEveryMs: 3_600_000,
    /** Room drawings kept on disk, the newest, about 30 kB each (todo 20261020-2015-01). */
    roomsKept: 1000,
    /** Room stills kept on disk, the newest, about 65 kB each (todo 20261209-1800-01). */
    roomStillsKept: 500,
    /** Room idle loops kept on disk, the newest, about 250 kB each. */
    roomLoopsKept: 100,
    /**
     * How long a character stays in a room before the server's drawing, still and idle loop are
     * asked for: the Spark paints a still in about 80 s and a loop in about 3 min, one at a time,
     * so a walk through town asks for nothing.
     */
    roomDwellMs: 15_000,
    /**
     * How long the registration's proof of work may take on its worker: 20
     * bits measured a median 3.1 s and at most 5.8 s (todo 20261019-0931-01).
     */
    workMs: 60_000,
    /**
     * The most zero bits of work a registration is done for: 28 is about 270
     * million hashes, several minutes. A server asking more is refused, said.
     */
    mostBits: 28,
    /** The wait before asking after a drawing again, where the server names none (it names 5 s). */
    pollMs: 5_000,
    /** The longest wait a server may name before the next ask after a drawing. */
    pollMostMs: 60_000,
    /** The shortest, so a server naming 0 is not asked in a tight loop. */
    pollLeastMs: 1_000,
    /**
     * How long a 429 holds new drawings of its kind where the server names no `retry_after`: the
     * room limit it answered Brackle with (2026-12-09) counts the last hour.
     */
    limitedMs: 3_600_000,
    /** The longest hold a server may name: a day, its longest limit. */
    limitedMostMs: 86_400_000
  },
  /** The sharing gateway's client (todo 20261031-1156-01): `PeerLink`, `PeerBook`. */
  peers: {
    /**
     * A sheet not heard of for this long counts as none: three of the
     * sharer's `freshEveryMs` missed means the link went quiet.
     */
    staleMs: 90_000,
    /** How often a sharer whose sheet has not changed says it is still current, by an empty patch. */
    freshEveryMs: 30_000,
    /** How long the handshake and one registration request may take. */
    requestMs: 20_000,
    /** The first wait before dialling the gateway again after a loss, doubled on each. */
    retryLeastMs: 2_000,
    /** The longest wait between dials. */
    retryMostMs: 300_000,
    /** How long registering's proof of work may take, as the art server's. */
    workMs: 60_000,
    /** The most zero bits of work a registration is done for. */
    mostBits: 28,
    /** How often the gateway's socket is pinged; one that has not answered the last is dropped. */
    pingEveryMs: 30_000,
    /**
     * What may wait unsent to the gateway before the socket is closed: a
     * controlled character's largest answer (`RELAY_MOST_MESSAGE_CHARS`) twice.
     */
    maxBufferedBytes: 8_388_608,
    /** Frames shorter than this go uncompressed; a change to a sheet is about 140 B. */
    deflateMinBytes: 512,
    /** Other players' characters heard of at once; past it the one heard of longest ago goes. */
    mostSharers: 256,
    /**
     * How long a call to a controlled character waits for its client's
     * answer: a route or a survey worked out there, and the way there and back.
     */
    controlAnswerMs: 30_000
  },
  /** Casting on the character's behalf — `AutoHeal`, `Cures`, `Blessings`. */
  spells: {
    /** How long a heal proposal stays worth sending. */
    healExpiresMs: 3000,
    /**
     * How long before a party member is healed again: long enough for their
     * bar to show the last heal. This character's own heals go once a round.
     */
    healCooldownMs: 6000,
    /**
     * How long a member's `@heal` stands waiting for a cast. Past one
     * `healCooldownMs`, so a request arriving just after a heal to that member
     * still gets its own once the first has been read; after that the asker's
     * client asks again if it is still low.
     */
    healRequestMs: 10_000,
    /**
     * A heal whose weighted worth is within this share of the best is as
     * good, and the cheapest of those is cast.
     */
    healNearEnough: 0.05,
    /**
     * Rounds ahead that this character's own heal over time is taken off the
     * heal's deficit (issue 33). One round is one effect tick at its least
     * roll: what lands before the next heal could.
     */
    healOverTimeRounds: 1,
    /** How long a cure proposal stays worth sending. */
    cureExpiresMs: 3000,
    /**
     * A party member's cure that left the poison standing waits this long,
     * doubling to the most below (MudPlay 3.142.36's 15 s to 2 min, todo 80).
     */
    partyCureRetryMs: 15_000,
    partyCureRetryMaxMs: 120_000,
    /** A member's `@held` or `@wait (poisoned)` is acted on this long after they last said it, short of their `@ok` (`PartyCures`). */
    partyHeldMs: 60_000,
    /** How often the blessing maintainer looks at what has lapsed. */
    buffTickMs: 1000,
    /** How long a blessing proposal stays worth sending. Never urgent. */
    buffExpiresMs: 10_000,
    /**
     * The gap between blessing proposals, module-wide: one blessing at a
     * time, at the pace the server confirms casts, because a second spell in
     * the same round is answered with a refusal.
     */
    blessCooldownMs: 6000,
    /**
     * How long a proposed blessing that was never confirmed is trusted to be
     * in flight before it is proposed again — a cast refused, under-manaed
     * or expired in the queue. The cures' own retry, for the same reason.
     */
    blessRetryMs: 30_000,
    /**
     * The watchdog behind a self blessing whose duration has never been
     * measured: how long the buff is trusted when no wear-off frame is read.
     * Once a cast→wear-off pair has been observed, the measured duration
     * (plus `blessSlack`) replaces this — the realm's own `Dur` column is
     * deliberately never used, its units being unestablished. Past it `st`
     * is asked where the sheet prints the spell's start, and the spell is
     * cast again where it does not (`Blessings.leftToSheet`).
     */
    blessWatchdogMs: 300_000,
    /**
     * Slack on a measured duration, as a fraction of it: the watchdog fires
     * this much *after* the buff should have ended, so the wear-off frame —
     * the honest signal — always gets to speak first.
     */
    blessSlack: 0.25,
    /**
     * How long after a bless weapon's swap sent its last `wear` the weapon it
     * put back may still be missing from the hand before the player is told
     * (`SwapBack`, todo 42). The server answers a `wear` within the round.
     */
    swapBackMs: 10_000,
    /** Runs of the hunted fight, bare and with each set of blessings, kept for the choice. */
    blessChoiceRuns: 256,
    /**
     * Seconds of mana rising out of combat, standing, the choice must have
     * watched before it trusts a regeneration it measured (a kai pool's,
     * which `stat all` does not state truly).
     */
    manaRegenLeastSeconds: 360,
    /** Two statlines further apart than this (the realm repaints every 30s) are not one stretch. */
    manaRegenGapSeconds: 45,
    /**
     * How soon after this character's own cast an onset sentence must arrive
     * to be learned as that spell's — `You feel safe from evil!` lands the
     * same tick, so this only has to reject an unrelated `You feel …!` a room
     * or a potion prints much later.
     */
    onsetWindowMs: 3000,
    /**
     * How long an unread sentence is kept as a possible ending for the buffs
     * whose ending the client does not know, waiting for an `st` sheet to say
     * which of them is gone. Past this the sentence is forgotten unresolved.
     */
    pendingStopMs: 600_000,
    /**
     * How soon after a *learned* ending removed a buff the same buff
     * reappearing unprompted — on an `st` sheet, typically — counts as the
     * wire contradicting the lesson, so the sentence is unlearned. A recast
     * arrives through its own cast frame and never trips this.
     */
    stopContradictionMs: 120_000,
    /**
     * The least often an `st` is asked for to settle a buff ending nothing
     * recognised. One ask per new question would be one per room emote in a
     * crowded room; this is the floor between two.
     */
    sheetAskMs: 30_000,
    /**
     * The longest a sentence nothing recognised may wait for a stat sheet and
     * still have the sheet's *silence* count against it (todo 00). The sheet
     * carries every lasting effect's own landing line, so one asked for after
     * the sentence and printed without it says the sentence was not a lasting
     * effect — unless the effect expired in between, which is the only reason
     * for a bound at all. Past this the candidate is dropped unresolved
     * rather than refused, and either way the next sheet that does carry the
     * sentence overwrites the verdict.
     */
    effectVerdictMs: 15_000,
    /**
     * How far apart an unnameable effect ending and a condition ending may be
     * and still be read as one event — which is what turns a *suspicion* about
     * what the effect causes into a verdict acted on (`deduceCauses`).
     *
     * The server ends a spell and everything it granted in one tick, so the
     * two sentences arrive inside a single combat round (`hunting.roundSeconds`,
     * five). Wider would let an unrelated cure a round later confirm the wrong
     * effect, and the confirmed verdict is what *clears* a condition — the
     * reassuring direction, which wants the higher bar.
     */
    effectCauseMs: 5000,
    /**
     * How long past a round (`hunting.roundSeconds`) a cast holds the next
     * one when no blow says a round began: out of a fight, where the room's
     * tick prints nothing.
     */
    castSlackMs: 1000,
    /**
     * How long a cast refused for fear holds the next one when no wear-off
     * line comes (`FearHold`). Fear on themajorbbs lasted 29 to 111 s.
     */
    fearProbeMs: 15_000,
    /**
     * The share of a round, counted from its blows, in which a blessing cast
     * in a fight still goes (`BlessRound`); later it waits for the next round.
     * The cast ends the attack and the attack is sent again behind it: on
     * Paradigm (Cretin, 2026-11-21) that took 35 to 524 ms of a 5 s round.
     * Half is this client's own figure.
     */
    blessOffRoundShare: 0.5
  },
  /** Drinking on the character's behalf — `Potions`. */
  potions: {
    expiresMs: 3000,
    /** Long enough for the next status line to say whether it worked. */
    cooldownMs: 6000
  },
  /** Picking things up — `AutoLoot`. */
  loot: {
    expiresMs: 5000
  },
  /**
   * Where to hunt — `src/shared/hunting.ts`, the cycle model MMUD-Explorer's
   * Model D is built on (`.scratch/MMUD-Explorer/docs/exp-per-hour-models.md`),
   * closed-form. Every figure here is one of that model's stated mechanics.
   */
  hunting: {
    /** A combat round, seconds — the server's `ROUND_SECONDS`, and MME's tick. */
    roundSeconds: 5,
    /** A resting regeneration tick, seconds (`Player.cs`: resting ticks at 15s, triple the rate). */
    restTickSeconds: 15,
    /**
     * The standing regeneration tick, seconds: `DoHPTick`, every second
     * `RestTickTime` fire, in a fight or out. On paramud festus, `MA Regen:
     * 4/4`, rose 4 every 30s (2026-10-05).
     */
    passiveTickSeconds: 30,
    /**
     * The pass that refills a room a player stands in, seconds
     * (`TimedEventManager.RegenTickTime`): it refills monsters, not players.
     */
    roomRegenSeconds: 121,
    /**
     * Reading how many times faster than these clocks the realm runs
     * (`RealmSpeed`, GreaterMUD's `GameSpeedMultiplier`): the quiet that opens
     * a round at any speed (a round's blows land within 250 ms in 99% of
     * cases, and orohost's rounds come a second apart), the longest gap between
     * openings that is still one fight's (half again the server's round), how
     * many gaps are needed before the figure is read, and how many are kept.
     * Once some speed explains `speedShare` of the gaps, the figure is the
     * slowest speed that explains `speedShare` of what the best explains, a gap
     * being explained where it is a whole number of the speed's rounds, give or
     * take `speedSlack` of a round (orohost's are within 53 ms of a 1 s round).
     */
    speedQuietMs: 500,
    speedGapMostMs: 7500,
    speedRounds: 12,
    speedKept: 60,
    speedSlack: 0.15,
    speedShare: 0.8,
    /**
     * How many parts a regeneration tick is timed in when the realm's speed is
     * read off health rising out of a fight. Paradigm splits each tick:
     * paramud rose a third of `HP Regen` every 10 s standing at speed 1
     * (festus, 2026-10-05; MudPlay 3.143.38 has resting every 5 s), which
     * whole ticks read as speed 3. GreaterMUD's whole ticks are still whole
     * numbers of the parts, so orohost reads 5 either way (todo 81).
     */
    speedTickParts: 3,
    /** One step of a walk — the movement round measured at 1,239ms. */
    stepMs: 1250,
    /**
     * GreaterMUD's regen adds thirty seconds to the elapsed time before it
     * compares with the room's delay (`RegenSlot.cs:33`, the author's own
     * comment calls it a kept bug), so a lair comes back this much sooner
     * than `Rooms.Delay` says. Measured 18–20s after the kill in a `Delay=1`
     * lair; MajorMUD has no such offset.
     */
    greatermudRespawnOffsetSeconds: 30,
    /** How many rooms a suggested loop visits at most, fillers included. */
    maxLoopRooms: 8,
    /**
     * How many of the best suggestions are measured — the ring's legs, its
     * size, its fillers. Every other one is still listed, on the survey's
     * first estimate: measuring all of them costs the thread a second.
     */
    maxSpots: 24,
    /**
     * How many rounds a spell's casts or an attack's swings at one stated
     * figure need before what the realm did (`RoundCount`) outranks the
     * formula and the sheet (todos 121, 123).
     */
    measuredRoundsMin: 30,
    /**
     * And a room that could not take this share off an *unarmoured* character
     * — every blow landing, at full damage — is beneath this level and left
     * out too. The bar is read `automation.hunting.trivialLevelMargin` lower
     * for the test.
     */
    trivialShare: 0.1,
    /**
     * How far apart a loop's own rooms are measured, in steps, by a bounded
     * sweep from each — the ring's real length rather than the survey's
     * out-and-back guess. Measured 0.8ms a sweep at thirty on Paradigm.
     */
    clusterRadius: 30,
    /**
     * How far, in steps, a collect loop looks for more lairs when the ring
     * at `clusterRadius` found only one: a dark monk drops the black serpent
     * key and Western Road, Fork was the one room in reach, one spawn in
     * seven, so Yang stood there for hours. Only widened where the ring held
     * a single room; a wider ring is a longer walk between stops.
     */
    lonelyLairRadius: 90,
    /**
     * A hunt's measured exp an hour (todo 70): kept per character and spot,
     * trusted for this long, only from a stay of at least `measuredMinutesLeast`,
     * and the pace it puts on every unhunted ground bounded so one strange spot
     * does not rescale the realm.
     */
    measuredForgetMs: 604_800_000,
    measuredMinutesLeast: 10,
    paceLeast: 0.2,
    paceMost: 10,
    /**
     * A rate measured this many levels away still prices its spot, by its
     * ratio to the model's figure it was measured beside (`withMeasured`).
     */
    measuredLevels: 3,
    /**
     * How many refills a room must have been timed over before its timed
     * clock prices it, where the world database states none
     * (`src/shared/spawns.ts`). One gap is a wanderer as often as a refill.
     */
    refillsLeast: 3,
    /**
     * A lair's timed gap shorter than this is the lair's second monster coming
     * in (`RoomClocks.lairClock`); half of orohost's record was under a
     * second. An arena's clock takes no floor.
     */
    refillShortestSeconds: 3,
    /** How many of each room's newest timed refills are kept. */
    refillsKept: 12,
    /**
     * A timed refill moves the delay the simulator prices a place on only
     * when it differs from the one in use by more than this share of it
     * (`LearnedExtra`). A clock is the median of 3 to 12 gaps in unrounded
     * seconds, the mean of the two middles on an even count, so nearly every
     * new gap moves it a little, and each move priced every lair and loop
     * again. Set from the `Delay` 1 lair on orohost, whose refills were timed
     * at 18 to 20 s (2026-09-30): a tenth of the clock is that spread.
     */
    refillMovedShare: 0.1,
    /**
     * How often automatic hunting may ask the survey — `AutoHunt`.
     *
     * A sweep is every room the exits reach and every lair in them priced, and
     * a status line arrives every few seconds: without a floor, a character
     * standing still would survey the realm two hundred times a minute. What
     * *re-opens* a settled answer is a level, the kit, or the lap stopping for
     * earning too little; this is only the floor under how often those may be
     * acted on.
     */
    resurveyMs: 60_000,
    /**
     * The same floor while a steered spot waits on the simulator: its lair
     * is left out until its fight is run, which a settings change starts
     * again from the top: 18 s for Soul on Paradigm, from its planner's run log (2026-10-01).
     */
    simulatingMs: 5000,
    /**
     * How many worker threads run the hunting planner's jobs (`HuntPool`):
     * every lair priced for a party, and the gear searches, a lair a job.
     */
    planThreads: 4,
    /**
     * How long those jobs hold main's thread before handing it back, where
     * no worker runs them (`HuntSlices`). One lair priced is about 1 ms and
     * one gear set scored 1 to 5 ms.
     */
    planSliceMs: 8,
    /**
     * How many priced answers one character's planner keeps, by what was
     * asked (`HuntPlans`), the one asked longest ago going first. One answer
     * is every lair and loop, about 2 MB.
     */
    plansKept: 16,
    /**
     * How many asks for one rating may fail one after another before the hunt
     * is told the rating cannot be worked out (`HuntPlans.rated`). Each ask
     * prices every lair and loop, and a status line asks again every few
     * seconds; a change of gear, level or shelf is another rating and is
     * asked afresh. Picked by hand (2026-11-28): a worker that died once is
     * replaced, and three in a row is the ask itself.
     */
    ratingFailuresMost: 3
  },
  /** Spending character points on the stat screen — `StatScreen`. */
  train: {
    /**
     * How long the screen has to echo a keystroke before the driver lets go
     * of it. The live form answered every key inside a quarter of a second.
     */
    echoMs: 4000,
    /**
     * How long after `train stats` is echoed a prompt is not yet the server
     * refusing it. The form started within 70ms of the echo in every OCI
     * capture of December 2026, and is read 700ms after that.
     */
    screenMs: 2000,
    /**
     * Once every trainer was out of reach, how long before the routes are
     * planned again — and only from a different room. A lap changes room
     * every three seconds and six routes per room is main-thread work spent
     * to learn nothing (todo 103).
     */
    reaskMs: 60000,
    /**
     * How long the routes `trainersAhead` planned stay its answer, wherever
     * the character walks. A trainer nothing reaches costs a search of the
     * whole realm, about four seconds on Paradigm, and the routes were planned
     * again on every step of a walk: 54 s of main's 240 s (2026-10-01).
     */
    aheadMs: 300_000,
    /**
     * Trainer rooms `trainersAhead` plans a route to in one call, the level in
     * hand always planned: the levels further ahead are filled in over later
     * calls, so no one call freezes the client.
     */
    aheadPlans: 2,
    /**
     * Trainers priced within this share of the cheapest count as one price,
     * and the nearest, safest walk among them is taken (`bestTrainer`).
     */
    costSlack: 0.25,
    /** A `train stats` still queued after this is for a moment that has passed. */
    expiresMs: 8000,
    /**
     * How long a sent `train` has to move the level before the errand gives up
     * on it and says so.
     *
     * The level moving is the confirmation — the server answers a paid `train`
     * with a welcome and a refused one with a band or a price, and the figure
     * the client already tracks says which without reading any of them. So
     * this covers only the case where nothing at all comes back, and it is
     * generous: the answer arrives with the next status line, and a realm
     * under load is still seconds rather than tens of them.
     */
    confirmMs: 10_000,
    /**
     * A level whose `train` went out and moved nothing is tried again after
     * this (todo 69): one unanswered attempt was the level refused for good,
     * and a character with levels banked stood under them for an hour.
     */
    retryMs: 60_000,
    /**
     * How many of the best spots a stat is weighed over: the best alone often
     * waits on its lair's clock, which no stat moves.
     */
    statPlaces: 5
  },
  /** Going back for the kit after a death — `GearRecovery`. */
  gearRecovery: {
    /**
     * How long after a death is first seen the inventory and stats have to come
     * back before the recovery is refused; until then no other trip starts, so
     * nothing walks the character away first.
     */
    decideMs: 20000,
    /** How long the pack has to reflect the `get`s before the kit is put on with what arrived. */
    collectMs: 8000,
    /** A `get` or `wear` still queued after this is for a room already left. */
    expiresMs: 6000
  },
  /** The gravestone on a corpse's room (`src/shared/corpses.ts`). */
  corpse: {
    /** Hours after the first move after a death that its gravestone goes (the user, 2026-12-18). */
    hours: 24
  },
  /** Picking the death pile back up — `DeathPile`. */
  deathPile: {
    /**
     * How many moves from the room died in a full floor is taken to spill its
     * items: the user's "2 to 3 rooms to gather all items" (2026-12-01), not
     * yet measured on a capture.
     */
    spillMoves: 2,
    /** Hours after the pick-up at a pile that what is still missing is forgotten. 0 never forgets. */
    forgetHours: 6,
    /** How long a room's `get`s have to be answered before what is still missing is said. */
    collectMs: 8000,
    /** A `get` still queued after this is for a room already left. */
    expiresMs: 6000
  },
  /** Getting back into the shadows between fights — `AutoStealth`. */
  stealth: {
    /**
     * The floor between two asks. A `hide` that failed its roll is asked for
     * again at this rate, not once per status line: at Stealth 20 the roll
     * fails seven times in eight, and a prompt answers every ask.
     */
    askEveryMs: 4000,
    /** A `hide` or `sn` still queued after this is for a room already left. */
    expiresMs: 5000,
    /**
     * A carried item whose Stealth is this far below zero or further makes
     * sneaking a lost cause (the user, 2026-12-12: "a major -stealth item
     * like log raft"). The log raft is -125, the wooden skiff -100, the
     * silverbark canoe -75, the wooden ladder and river punt -50.
     */
    heavyLoss: 50,
    /** Refused `sn`s in a row, carrying such an item, before sneaking stops (`SneakGiveUp`). */
    giveUpTries: 3
  },
  /** Readying a light before a dark step — `AutoLight`. */
  light: {
    /** A `light`/`remove` still queued after this is for a room already left. */
    expiresMs: 4000,
    /** A room the realm records darker than minus this gets no light, lit or bought. */
    ignoreDarkerThan: 350,
    /** How long one member has to cast and hand a light over before the next is asked `@light`. */
    askPartyAgainMs: 15_000,
    /** How many times a light spell is cast for a member's `@light` before giving up. */
    giveCastTries: 3
  },
  /** Keeping the pack stocked — `Supplies`. */
  supplies: {
    /** A `buy` unanswered by `You just bought …` for this long is taken as refused. */
    buyTimeoutMs: 8000,
    /** How long a queued `buy` waits for its turn before it is stale. */
    expiresMs: 6000,
    /** After a refused errand, how long before the same item is tried again. */
    retryMs: 300_000,
    /** Legs replanned after a fight or a stopped walk, before the errand gives up. */
    maxLegs: 4,
    /**
     * Counters a row naming no shop tries, nearest first, when each turns out
     * not to list the item, before the item waits `retryMs` (todo 49).
     */
    countersPerTrip: 2,
    /**
     * How long an errand's leg may go unwalked before it gives the lap back.
     *
     * `Walker.start` raises no `ended` when it replaces a running walk, so a
     * leg superseded by the player's own route leaves the errand with nothing
     * to wake it. Checked again at each lapse while the errand's own leg is
     * still walking, so a long walk to the shop is never cut short.
     */
    errandTimeoutMs: 300_000
  },
  /** Carrying a quest's plan through the arbiter — `QuestRunner`. */
  quests: {
    /**
     * How long an act has to move the counter, or a handover to reach the
     * pack, before the silence is read as a refusal. The server answers an
     * ask with the next prompt and `abil` lists everything in one burst, so
     * this covers only a realm under load; a step with an `adddelay` waits
     * that delay on top.
     */
    replyMs: 12_000,
    /**
     * How many times a listing the outcome waits on — `abil` for a counter,
     * `i` for a pack a script handed something to — is asked for, `replyMs`
     * apart, before the silence is a setback.
     */
    listingAsks: 3,
    /**
     * How long to stand at a step's room waiting for its asker or its
     * monster to be there before the run gives up on it. A lair's clock is
     * minutes; a boss summoned by a step before this one is seconds.
     */
    waitForMs: 600_000,
    /** Legs planned again after a stopped walk, before the run gives up. A fight spends none. */
    maxLegs: 6,
    /**
     * How long the run stands still after a setback before trying the same
     * thing again. Long enough for what caused one to pass — a move nobody
     * answered, an escape, a monster between the character and the door —
     * and short enough that a night's run is not spent waiting.
     */
    retryMs: 20_000,
    /**
     * Setbacks in a row, with nothing achieved between them, before the run
     * gives up for good. Anything going right — a leg started, an item in the
     * pack, a step confirmed — puts the count back to zero, so this counts a
     * run that is stuck rather than a run having a hard night.
     */
    setbacks: 20,
    /**
     * Times a weekly quest's hunt for different monsters laps one ground with
     * no new kind killed before it tries another.
     */
    dryLaps: 2,
    /**
     * How long a weekly quest's hunt laps with its count not moving before the
     * task is given up and the rest of the quest goes on. An hour: longer than
     * a boss of its own takes to come back to its room, short of a night.
     */
    huntIdleMs: 3_600_000,
    /**
     * How long after a death sentence an experience line is still that death's.
     * Over 167 kills on The Experiment (yang3, 2026-12-28) the two are 3ms
     * apart at the median and 32ms at most.
     */
    sentenceMs: 500,
    /** A queued ask, phrase or `abil` still waiting after this is for a moment that has passed. */
    expiresMs: 8000
  },
  /** Shedding named junk — `AutoDrop`. */
  drop: {
    expiresMs: 5000,
    /** How long a raft kept for want of a way back or a plan stays so before it is judged again. */
    raftAgainMs: 60_000,
    /** How long a loop's start waits for its raft to be judged and dropped (`RaftDrop`). */
    raftWaitMs: 8000
  },
  /** Selling listed items at a shop that buys them (`AutoSell`). */
  sell: {
    expiresMs: 5000,
    /** How long a walk stands still after a `sell` for the pack to answer it. */
    answerMs: 4000
  },
  /** Getting rid of outgrown gear — `OutgrownGear` (todo 12). */
  outgrown: {
    /** A `hide`, `sell` or `drop` that leaves the pack holding as many after this is refused. */
    confirmMs: 8000
  },
  /**
   * How rare an item is — `world/itemRarity.ts` (todo 13). The bands are the
   * hours to one copy at the item's quickest source: under `commonHours` is
   * common, under `uncommonHours` uncommon, under `rareHours` rare, under
   * `veryRareHours` very rare, and anything slower extremely rare.
   */
  rarity: {
    commonHours: 1,
    uncommonHours: 24,
    rareHours: 168,
    veryRareHours: 720,
    /** A lair whose room states no `Delay` is taken to refill this often. */
    lairSeconds: 300,
    /** A monster `Summoned By` puts in a roaming group comes once this often. */
    roamSeconds: 600,
    /** A phrase that asks nothing (a price, an item shown) is said this often. */
    onDemandSeconds: 60,
    /** An item placed in a room is put back by the nightly cleanup this often. */
    placedHours: 24,
    /** Monster and item rates feed each other; worked out this many times at most. */
    passes: 20
  },
  /** The Gear card and the trip that buys from it — `gearReads`, `gearTripPlan`, `GearTrip`. */
  gear: {
    /**
     * The most stops a trip's order is solved exactly for (items at the same
     * counters are one stop, a vault is one). The table doubles with each, so
     * a longer trip is ordered nearest first and then shortened by swaps.
     */
    exactStops: 10,
    /** The nearest counters of each item weighed for the order. */
    counters: 3,
    /** A `buy` the pack does not confirm within this is refused, as is a bought scroll's `read` unanswered. */
    confirmMs: 8000,
    /** How long before a `read` refused for the round is sent again, and how many times; together past a round. */
    readAgainMs: 1000,
    readAgainTries: 8,
    /** A `bank` or `withdraw` unanswered this long is that vault's refusal. */
    vaultMs: 8000,
    /** Legs one stop may take (a fight ends a leg) before the trip gives up on it. */
    maxLegs: 4
  },
  /** Selling what the Inventory card's Sell face picked — `sellRunPlan`, `SellRun`. */
  sellRun: {
    /** The most counters a round's order is solved exactly for; more are nearest first, shortened by swaps. */
    exactStops: 10,
    /** The nearest counters of each item weighed for the order. */
    counters: 3,
    /** A `get` or `sell` the pack does not confirm within this is refused. */
    confirmMs: 8000,
    /** Legs one stop may take (a fight ends a leg) before the run gives up on it. */
    maxLegs: 4,
    /** Rounds of selling one plan may hold, and times a run plans again for what a `get` left lying. */
    maxRounds: 20,
    /** Bare searches in the floor's room for a picked item no list shows; each can miss it. */
    searches: 3
  },
  /** Collecting cash on a loop and taking it to the bank by token — `CashRun`. */
  cashRun: {
    /** A look or a use still queued after this is for a moment already gone. */
    sendMs: 6000,
    /** A look at a token unanswered by its uses left this long is unread. */
    lookMs: 8000,
    /** A token's use that has not moved the character this long did not take (its script waits ten seconds). */
    useMs: 30000,
    /** How long the deposit sentence is waited for at the bank. */
    bankMs: 12000,
    /** Banks weighed within this many moves of where the token lands. */
    bankSteps: 40,
    /** Full in a room whose monsters stay this long without a fight, the run walks on and tries the next room. */
    clearMs: 20000,
    /** Legs one walk to the bank may take (a fight ends a leg) before the run gives up. */
    maxLegs: 4
  },
  /** Fetching named items from a stash — `StashFetch` (todo 05). */
  stashFetch: {
    /**
     * Bare searches before taking what the open floor holds. The server rolls
     * each hidden item against Perception per search (`Player.TrySearch`), so
     * one search can miss it.
     */
    searches: 4,
    /** How long a search's answer, then the pack showing each `get`, is waited for. */
    collectMs: 8000,
    /** A `get` for the stash still queued after this is for a room already left. */
    expiresMs: 6000
  },
  /** Walking a monster's lairs until it is seen — `MobFinder`. */
  mobFind: {
    /** The most lair rooms a find walks; a monster in more is refused, said. */
    maxRooms: 24,
    /** The most stops ordered exactly (`tour`); past it, nearest first and then shortened. */
    exactStops: 8,
    /** Rooms missed in a row (no way there, or the walk ended short twice) before the find ends. */
    missedInARow: 3
  },
  /** Sorting the ganghouse — `HouseSort`, `shared/houseSort.ts`. */
  houseSort: {
    /** A shop restocking this many or more at a time makes an item junk (R3). */
    junkShelf: 5,
    /** Limited to this many classes or fewer, an item is class gear (R7). */
    classGearMax: 4,
    /** A charged weapon that casts a spell and hits for this or less is a wand (R5). */
    wandMaxDamage: 3,
    /** Laps of the house at most; a lap that moves nothing ends it sooner. */
    maxLaps: 40,
    /** The share of the weight limit a lap fills; the rest is left for a later lap. */
    loadShare: 0.9,
    /** How long the pack has to show a `get` or a `drop`; past it, refused. */
    confirmMs: 5000,
    /** How long a room's search answer is waited for. */
    searchMs: 3000,
    /** Bare searches in each room; each rolls every hidden copy, so one can miss what the next shows. */
    searches: 2,
    /** How often a running sort reads its deadlines with no line arriving. */
    pollMs: 500,
    /** More rooms than any house has: a door with this many behind it opens onto the realm. */
    openRealm: 64
  },
  /** Listing every ganghouse shop — `ShopCatalog`. */
  shopCatalog: {
    /** The most stops ordered exactly (`tour`); past it, nearest first and then shortened. */
    exactStops: 8,
    /** How long a `list` may wait in the queue before the shop is passed over. */
    sendMs: 6000,
    /** How long after the `list` goes the shop's listing is waited for; none read is said. */
    answerMs: 5000
  },
  /** Searching every room near the character — `AreaSearch`. */
  areaSearch: {
    /** What the dialog offers first: the rooms a few steps away, each searched once. */
    firstRadius: 3,
    firstSearches: 1,
    /** How long a search's answer is waited for before the next goes out. */
    collectMs: 8000,
    /** Rooms missed in a row (no way there, or left mid-search) before the search ends. */
    missedInARow: 3
  },
  /**
   * Looking for what a room did not print — `AutoSearch`.
   *
   * Short, and shorter than the loot's on purpose: a search is about the room
   * the character is *standing in*, so one still queued after the character has
   * walked out would look somewhere else for something it was never asked
   * about. Loot is about the floor, which is worth waiting a moment for.
   */
  search: {
    expiresMs: 3000,
    /** How long the walk waits for a sent search's answer before stepping on regardless. */
    answerMs: 2000
  },
  /** Banking the purse — `AutoDeposit`. */
  banking: {
    /**
     * Long enough for the deposit sentence to move the purse; without it a
     * status line arriving before the answer would propose the same deposit
     * again.
     */
    cooldownMs: 10_000,
    expiresMs: 10_000,
    /** A vault silent this long refuses a fare's draw (`FareCash`) or an `@withdraw-all` (`BankRemotes`). */
    fareVaultMs: 8000,
    /** The legs to the fare's vault, a fight ending each, before it is given up. */
    fareLegs: 4
  },
  /** The `i` after an `open <chest>` (`ChestOpening`); a listing after this is not the chest's. */
  chest: {
    expiresMs: 10_000
  },
  /** The treasure dig (`TreasureDig`), switched on from the Automations card. */
  dig: {
    /** A dig, climb or `i` with no answer by now is read as unanswered and the inventory decides. */
    answerMs: 6000,
    /**
     * After the dig line, the roll waits out text block 3372's `adddelay 4`
     * (four seconds, GreaterMUD's `TextBlockPart`); the half second over is the
     * server's command tick. A roll that prints nothing is over by then.
     */
    delayMs: 4500,
    /** A `climb out` refused by a monster here is tried again after this. */
    climbRetryMs: 4000,
    /** A dig still queued after this is dropped and proposed again. */
    expiresMs: 5000,
    /** Digs in a row the server refused, with a spade in the inventory, before the run stops. */
    refusals: 2
  },
  /** Sitting down — `Recovery`. */
  rest: {
    /**
     * Generous, unlike an attack's: what this reacts to is a number that moves
     * slowly, and a `rest` that arrives two seconds late is still a rest.
     */
    expiresMs: 5000,
    /** How long a `l <direction>` and then the step next door may go unanswered. */
    peekMs: 4000,
    /**
     * How long a proposed `rest` is trusted to be in flight before it is
     * proposed again.
     *
     * `Recovery` re-derives from every status line and keeps nothing, and its
     * whole silence comes from the `(Resting)` flag — which does not arrive
     * until the server has answered the `rest`. With eight probe answers
     * outstanding at login, eight status lines came back before the first one
     * did and each got its own `rest`: captured 2026-09-02
     * (`logs/2026-09-02_09-08-19_festus.mudcap.jsonl`, eight `You are now
     * resting.` inside 80ms). The state guard is right and needs a memory of
     * having asked behind it, with a deadline so a `rest` the server swallowed
     * is still asked for again. Cleared the moment the flag does arrive, so a
     * rest broken a second later is re-proposed at once.
     */
    askedMs: 3000,
    /**
     * How long a stated poison may take no health before one `rest` is sent
     * to ask the game whether it is still there (`PoisonDoubt`). The answer
     * is the game's: `You are now resting.` or the refusal. Three of the
     * poison's ticks, which came 30 s apart (Rayzor on MajorBBS, 2026-12-27
     * 18:45 to 18:49: 37, 25, 13, -4).
     */
    poisonQuietMs: 90_000,
    /**
     * How long after a step a rest, and the look next door for one, waits for
     * the monsters that follow the character in (`FollowersWait`). Measured on
     * the lines `into the room from` within five seconds of a step's `Obvious
     * exits:`, Festus on Paradigm, two captures of 2026-11-16: 188 of 310
     * inside 100ms, 5 between 100ms and 700ms, 112 between 700ms and 1500ms,
     * 5 later.
     */
    followersMs: 1500
  },
  /** A room that hurts the character every tick, and leaving it — `RoomDamageSeen`, `LeaveHarm`. */
  roomHarm: {
    /** Health lost this many times out of a fight in one room is the room's damage. */
    drops: 2,
    /** And inside this long; the Silver River hit every 1.2s on orohost (2026-11-03). */
    withinMs: 30000,
    /** Rooms the damage was seen in, kept for the session. */
    keptRooms: 64,
    /**
     * A room's mark is cleared after standing in it this long with no health
     * lost: one `hunting.passiveTickSeconds` (30s), ten `passageTickMs` spell
     * ticks (3s), while the Silver River hit every 1.2s.
     */
    clearAfterMs: 30000,
    /** How far the nearest room that does not hurt is looked for. */
    searchSteps: 10
  },
  /** A boss this character killed, nearly back —`BossWatch`. */
  bossClock: {
    /** How often the kills are read and the warnings checked; under 1% of the shortest boss clock (1h). */
    periodMs: 15_000
  },
  /** Commands on a clock — `Events`. */
  events: {
    tickMs: 1000,
    /** How long a proposal stays worth sending. A timed command is not urgent. */
    expiresMs: 10_000
  },
  /** Walking a planned route — `Walker`. */
  walk: {
    /**
     * How long a step waits, from the send, for the answer to the `sn` ahead
     * of it before it goes without knowing whether the character is sneaking.
     * The answer comes in the same read as the prompt after it; this is a
     * lost line, not a slow server, so it is the step's own order of time.
     */
    sneakAnswerMs: 5_000,
    /**
     * The beat before `sn` is asked again after `You may not sneak right now!`
     * in a room with no monster (`SneakWait`). The refusal ends on its own
     * within about a round, so a few asks fit before it does.
     */
    sneakAgainMs: 1_000,
    /**
     * How long those refusals are asked through before the move goes without
     * sneaking. The longest measured was 5.1 seconds (Yang, three captures,
     * 2026-12-10 and 12-11); past three times that, something the client
     * cannot see refuses it.
     */
    sneakRefusedMs: 15_000,
    /**
     * How long a step waits, from the send, for `disarm trap <dir>` to say it
     * held before counting the try as failed (todo 53). A failure has no
     * fixed line, so this is the failure's answer as well as a lost line's.
     */
    disarmAnswerMs: 3_000,
    /**
     * How long a disarmed way stays safe: the server re-arms it 300 s after
     * the disarm (`TrapExit.TryDisarm`), read short by the answer's travel.
     */
    trapRearmMs: 290_000,
    /** How long one hold lasts before the walk tries the step again. */
    holdMs: 1_500,
    /**
     * A spell's tick, which a ship's passage is waited out in (format 73):
     * `TimedEventManager.EffectSpellTickTime` is 3 on a 1,000 ms game timer.
     */
    passageTickMs: 3_000,
    /** How many holds run back to back before it walks on regardless. */
    maxHolds: 3,
    /**
     * How much of a timed spell's spare time a leader waits for the party in
     * the room the way in landed in: *holding breath* is 25 ticks and the
     * oasis pool's far way out 11 moves, so half of the 14 left is 21 s. Half
     * is chosen, so a member who comes last still has the way out in hand.
     */
    regroupSpellShare: 0.5,
    /**
     * A room command whose check can pass later (a room to empty, a roll),
     * refused twice, is kept out of routes for this long (todo 65): a monster
     * dies or moves on, and the room refills on about this clock.
     */
    refusedForNowMs: 120_000,
    /**
     * How long a walk stands in the room it has just arrived in before
     * stepping out of it again, where the room it left held a monster.
     *
     * The server works the follow out **inside** the move — `Exits.cs:165`
     * collects every mob in the room whose `CurrentTarget` is this character,
     * rolls each against `MobType.FollowPercent` and moves the winners with
     * the player — so the arrival sentences are composed *after* the room
     * block, and `Also here:` is absent from a room block that is about to
     * hold five monsters. Measured on
     * `2026-09-23_09-33-51_festus.mudcap.jsonl` t=1678757: one socket read
     * carried the room block, the prompt and all five
     * `saracen ... moves into the room from the west.` lines, and the walk
     * sent `ne` six milliseconds in.
     *
     * **A margin over that window, and only that window.** Across every
     * session log on this machine, 28 monsters arrived from the direction the
     * character had just come, naming something the departure room's own
     * listing held. 22 are that synchronous follow: none later than 39ms, and
     * four of them a socket read behind the room block rather than in it, so
     * the read boundary alone is not the bound. One straggler at 330ms. This
     * covers both with room to spare.
     *
     * **It does not cover the chase, and nothing could.** The other five
     * arrived 959–1,670ms on: `Mob.CheckFollow` tracks through
     * `Room.RecentMovers` on the monster's own clock and forgets the target
     * only after thirty seconds, so a chaser can arrive at any tick. One that
     * arrives while the character is standing there is the ordinary arrival's
     * to answer; one that catches up after the walk has moved on is a
     * different problem, and a longer settle would buy a slower walk rather
     * than a solution.
     *
     * **Paid only where something could follow.** A room the character left
     * empty settles for nothing, so an ordinary corridor walks at the speed
     * it always did.
     */
    followSettleMs: 350,
    /**
     * How long the step out of a room a trap was walked into waits for the
     * prompt with the new health, and leading, for the party list asked for
     * after it, before walking on by the figures it has (`walk/TrapReads.ts`).
     * Yang's prompt came with the room and a `par` was answered inside a
     * second (2026-12-28), so this only runs out on a lost answer.
     */
    trapReadMs: 5_000,
    /**
     * How many steps away a room's spell is readied for while following a
     * leader (`session/RoomAhead.ts`): the leader's step moves the follower
     * with no command of its own, so its ward is used and its stopper worn
     * this far ahead. Two gives one whole step of the leader's for the `use`
     * to land. Brakkle, following Rayzor into the desert on Paradigm
     * 2026-12-02, drank after arriving.
     */
    wardFollowSteps: 2,
    /**
     * Slack on a run's predicted round (`walk/OffRounds.ts`): a step goes
     * only when two steps and this fit before it, and a round that went off
     * within this is taken as just fired. Measured 2026-10-05 on Paradigm over
     * three sessions: a round's first blow is 250 ms from the beat at the
     * median and 470 ms at p90.
     */
    offRoundMarginMs: 500,
    /** Move answers timed before a run is timed to the rounds; at most `nudgeSamples`. */
    offRoundStepSamples: 3,
    /**
     * How long a route waits out a fight before it gives up on the journey.
     *
     * A fight normally ends by itself — the monster dies, the character runs,
     * or the character does — so the hold that waits for it has no clock of
     * its own to need. This is the floor under the case where **nothing in
     * this client can end it**: auto-combat and the retreat are both off by
     * default, so on a fresh configuration a wandering monster can open on an
     * unattended character and neither of the two things that would finish the
     * fight is switched on. The route would then stand there silently for the
     * evening, which is the failure the whole hold exists to avoid, wearing
     * the other face.
     *
     * Generous on purpose: a fight this client *is* fighting is seconds, so
     * two minutes only ever expires on one it is not.
     */
    fightHoldMs: 120_000,
    /**
     * How long an errand keeps offering the way it owes before giving up.
     *
     * The window this exists for is a move of the client's own still on the
     * wire. Collecting is a loop, and a loop steps on without waiting for the
     * server to confirm what was picked up — measured 2026-09-14
     * (`logs/2026-09-14_16-00-21_festus.mudcap.jsonl`): `get black serpent
     * key` at t=783180, the lap's `n` at t=783182, `You took black serpent
     * key.` only at t=783262. So the instant the pack holds the thing there is
     * a step outstanding, `Walker.start` rightly refuses to plan across it
     * (`refusalMoveInFlight`, the room on the books is the one being left),
     * and the errand had exactly one attempt: the key was collected and the
     * journey it was collected for was never walked.
     *
     * A retry rather than a hold, because each attempt re-plans from where the
     * character now stands — so waiting costs nothing and catches the answer
     * whenever it lands. Seconds, not minutes: an unanswered move resolves in
     * about one, and past this the refusal is a real one worth reporting.
     */
    errandHandoverMs: 15_000,
    /**
     * How long the item errand waits after saying the phrase that summons a
     * monster which drops the item (todo 806) — `touch statue`, and the statue
     * has to die. A summons is a fight before it is an item, so minutes; past
     * it the errand says nothing came of it and walks nowhere. A handover's
     * own wait is `handoverDelayMs`.
     */
    errandAskMs: 180_000,
    /**
     * How many times a hunt for a room resident's drop steps out and walks back
     * in after a pass that did not get the item. The floating key's golden
     * lion key can be gone before it is picked up, and a player walks out and
     * in and kills the key again, sometimes several times (the user,
     * 2026-12-12). Past this the hunt stops and says so.
     */
    stepOutTries: 8,
    /**
     * How far from its room a hunt looks for a resident that can walk off, in
     * moves, and in how many rooms at most, nearest first. The werewolf of
     * 7/19 was killed two and three moves out and the slave-master of 7/11 one
     * move out, behind a door (Soul and Yang, 2026-12-28 and 29).
     */
    roamSteps: 3,
    roamRooms: 12,
    /** How many of those rooms are put in the best order exactly; more start nearest first. */
    roamExactStops: 8,
    /**
     * How late a script's `giveitem` can land after its phrase, which bounds
     * how long a handover's own listing is asked again for (todo 765): the
     * longest `adddelay` before a `giveitem` in GreaterMUD's official
     * Textblocks, `mine` (block 2622), of 1,684 `giveitem` lines with their
     * `text` chains followed; five wait two seconds and the rest none. The
     * server holds a listing asked meanwhile behind the delay
     * (`ProcessCommandQueue` waits on the current command), so on GreaterMUD
     * the first answer is already the pack after it: this is the margin for
     * a server whose order is unmeasured. Past it, the item may be a quest
     * flag (todo 814).
     */
    handoverDelayMs: 10_000,
    /**
     * How long a walk stands still for a condition before spending one step
     * to find out whether it is over.
     *
     * **A retry, not a deadline.** The other two bounds in this block give up;
     * this one asks. A hold ends when the realm says so and the client reads
     * twenty-two of those sentences — the two fixed in the server's code
     * (`You can move again!`, and `You are held!`'s own pair) and the twenty
     * the message table pairs with a spell whose `HoldPerson` row the realm
     * states. A realm is free to ship a twenty-third, and a wear-off nothing
     * here can read would otherwise stand a route still for the evening.
     *
     * One step is what settles it, and it is the cheapest thing that can:
     * `Exits.Move` either walks the character or prints the holding spell's
     * own sentence again, which re-arms the hold with a fresh window. So the
     * cost of being wrong is one command every half minute, and the cost of
     * having no bound at all is the journey.
     *
     * Long enough that a hold this client *can* read is over well inside it —
     * the realm states `knockdown` at `Dur` 4 against `hold person`'s 4 and
     * `sphere of isolation`'s 200, in units nothing has measured — and short
     * enough that an unreadable one costs seconds rather than an evening.
     */
    heldFallbackMs: 30_000,
    /**
     * How long a walk stands still in a room too dark to read, waiting for the
     * light `AutoLight` is readying.
     *
     * The whole of what it is waiting for is three commands and two server
     * answers — `light <thing>`, `You lit the torch.`, `l`, the room — and
     * measured live on 2026-09-15 that took **145ms** end to end. What makes
     * this seconds rather than a fifth of one is the queue: the light goes out
     * in the `movement` band behind whatever else is in flight, and the band
     * is paced by the prompt, so a busy corridor can put a couple of prompts
     * between the proposal and the wire.
     *
     * A deadline and not a retry, unlike `heldFallbackMs`: there is nothing
     * further to ask. Past it the room is dark for a reason no light in the
     * pack fixes — a pearl that lifts `pitch black` only as far as `very
     * dark` — and the walk stops with the sentence it always had.
     */
    lightWaitMs: 8_000,
    /**
     * How long a step waits for a blessing that gives light, where the way is
     * dark (`walk/LightBlessing.ts`). A swap for a bless item right after a
     * heal waits for the off-round of the second round on, about ten seconds
     * (Festus, 2026-12-29); the rest is the swap itself. Past it the walk goes
     * on in the dark.
     */
    blessLightWaitMs: 15_000,
    /**
     * How much longer than this realm's own slowest answer a step may go
     * unanswered before the walk sends one bare Enter to force a status line
     * out of the server.
     *
     * **A margin over a measurement, never a claim about the server.** This
     * read `1000` and meant "a move that landed is answered in well under a
     * second", which is a fact about one realm stated as a fact about all of
     * them. Measured on paramud.mudinfo.net 2026-09-02
     * (`2026-09-02_21-04-28_festus.mudcap.jsonl`, 22 uninterrupted town
     * steps): a move is answered in a **median 1,239ms**, p25 1,228 and p90
     * 1,250 — the realm's movement round, tight enough to be a constant of
     * the server. Against a flat second the fallback therefore fired on
     * *every* step of every walk, and the bare Enter it sends is answered
     * with a full reprint of the room, so the console showed each room twice
     * all the way round the lap.
     *
     * So `Walker` measures what a move actually costs here and this is the
     * headroom on top — see `nudgeSamples`. It is also the whole deadline
     * until the realm has answered a move even once, which is the only
     * moment there is nothing to measure against.
     *
     * One per step; the full `stepTimeoutMs` runs behind it before the walk
     * gives up.
     */
    nudgeAfterMs: 1_000,
    /**
     * How many recent move answers the deadline above is measured over.
     *
     * The statistic is the **slowest** of them, because the deadline exists
     * to be later than a normal answer and a single fast one says nothing
     * about the slow case — a step whose room dead reckoning had already
     * placed answers in a millisecond and is not evidence the realm is
     * quick. A window rather than an all-time maximum so that one lagged
     * answer ages out instead of standing the fallback down for the evening.
     */
    nudgeSamples: 5,
    /**
     * Confirmed steps a retreat looks back over.
     *
     * Its own figure, and deliberately a small one: the `doubles-back` rung
     * prefers an exit leading somewhere the character has already stood, and
     * with the whole session's history to hand that rung would claim every
     * exit in the realm. The trail itself is far longer (`trailSteps`); the
     * escape reads its tail.
     */
    recentSteps: 5,
    /**
     * How many confirmed moves the trail keeps — the back button's history.
     *
     * *Where we came from*, as a list of rooms and the move that joined each
     * pair, so going back is a route to the previous room rather than the
     * opposite of the last direction (which for a one-way exit leads nowhere,
     * and for a text exit is not a direction at all). Each press walks back
     * one entry and gives it up; the forward moves push.
     */
    trailSteps: 500,
    /**
     * How long a room the character ran out of stays a room it must not run
     * back into, once nothing is recorded fighting.
     *
     * The list used to be emptied by the first instant the client saw no
     * fight, and a fight against two monsters manufactures that instant for
     * free: `*Combat Off*` names the death of the current target and the dead
     * leave the attacker list with the kill, so between one monster dying and
     * the second swinging again there is nothing recorded at all. The next
     * escape then picked the room fled three seconds earlier and the character
     * died there — four times, across three areas and two monster families.
     *
     * Set from the gap actually measured rather than chosen for comfort: in
     * `out/drive-L30-long.jsonl` the second champion's blow lands in the same
     * millisecond as the `*Combat Off*` and again 915ms later, and the escape
     * that killed the character fired 2,009ms after the gap opened. Ten
     * seconds covers that with room to spare while staying far short of a
     * walk back through a corridor minutes later being refused, which is the
     * cost of setting it too high.
     */
    ranFromForgetMs: 10_000,
    /**
     * How long a walk stands at a hidden exit between two searches for it.
     *
     * There is no *count*: the realm's own data says a search reveals this
     * exit, and a client that stopped asking after two rolls of a skill check
     * would be deciding the realm is wrong — which is the reported failure
     * (todo 04), where a hand-typed third search found it a moment after the
     * route had struck the corridor out. So the ceiling is gone and this is
     * the pace instead, which is the whole of what bounds the spend.
     *
     * A little over one status line, which is the cadence the server answers
     * at: the search and the step behind it are two commands, and a floor
     * shorter than a round would put both into one.
     */
    searchRetryMs: 1_500,
    /**
     * How often a walk repeats the line about the hidden exit it is waiting
     * for.
     *
     * The searching has no ceiling, so the hold can outlast a lap — and said
     * once, the reason for a standstill is a line eight hours up the
     * scrollback. A hold that lasts one round says itself once (the barrier's
     * rule); one that can last a night has to keep saying so, or a character
     * standing in a corridor is silent about why.
     *
     * Five minutes: long enough that it is never the chrome talking over the
     * game, short enough that somebody who looks at the console gets an
     * answer without scrolling.
     */
    searchSayEveryMs: 300_000,
    /**
     * How many failed searches before the walk asks the server to reprint the
     * room, rather than only after a search that succeeded.
     *
     * A found exit joins the room's own `Obvious exits:` line, and that line is
     * what `Barriers.mustSearchFirst` reads to decide the exit is there — but the
     * server prints `You found an exit to the south!` and **does not reprint
     * the room**. So the walk went on searching a room whose exit it had
     * already found, reported off the wire as todo 03: eleven `search s`, seven
     * of them answered `You found an exit to the south!`, and not one step.
     *
     * A success is always answered with a reprint; this is the same reprint on
     * a count, for the two ways the success can be missed — the sentence
     * arriving in a burst the walk was not holding for, and somebody else
     * opening the way. Three: cheap enough beside three searches, and far
     * enough apart that a reprint is not queued behind every one of them.
     */
    searchRecheckEvery: 3,
    /**
     * How many levers-behind-levers one walk will fetch (todo 807): an errand
     * met on an errand's way is pushed onto the one it serves. The deepest the
     * fork reported is five (the Treetops' chain); the bound is for a realm
     * whose data loops, which `detoured` catches one gate at a time.
     */
    leverErrandDepth: 8,
    /**
     * How long a lever errand a fight interrupted is kept for the next walk to
     * the same place (`Levers.drop`). A loop plans its next leg within seconds
     * of the fight; a walk much later finds levers that may have reset.
     */
    leverResumeMs: 120_000,
    /**
     * The chance a lever's way is already open when the walk gets there and
     * this client did not open it (`pullFirstPays`, `navigation/leverTurn.ts`).
     * Pulling first wastes the turn off when it is open and saves the walk out
     * from the door and back when it is shut; at 0.1 the shipped realms keep
     * three quarters of what pulling first could save (todo 20261221-1838-01).
     */
    leverOpenChance: 0.1,
    /** What being refused at a shut lever way costs, in moves: the step and its answer. */
    leverRefusedCost: 2,
    /** How many steps before a lever way the walk looks for a room to turn off for its lever. */
    leverTurnSteps: 30,
    /**
     * How long a walk stands at a shut door it could not force before running
     * the whole ladder again.
     *
     * The figure is the one the report asked for. It is long enough that a
     * character resting under `restBelow` gets several status lines of
     * recovery between rounds — which is the case the retry exists for, since
     * a bash costs health and the rung that spends it is refused while the
     * character is too hurt to travel.
     */
    barrierRetryMs: 5_000,
    /**
     * How many times the ladder is run again before the walk gives up on the
     * door.
     *
     * `fightHoldMs`'s argument in the other shape: a hold whose end nothing in
     * this client can bring about needs a floor under it, or an unattended
     * character stands at a portcullis sending `bas w` all evening. What ends
     * *this* hold is the door opening — by this character's next bash, by a
     * lock that rolls better, or by somebody else walking through it — and
     * none of the three is guaranteed to happen at all.
     *
     * Twelve rounds at five seconds is a minute of trying, which is far longer
     * than the ladder used to get (it stopped on the first exhausted round)
     * and short enough that a lap whose route is genuinely walled off is
     * reported rather than silently stalled.
     */
    barrierRetries: 12
  },
  /**
   * The time to a walk's destination (`shared/arrival.ts`). A monster this
   * character has a fight record for is timed by it; these are for the
   * rest. Starting figures, not yet measured against a walk (2026-12-22).
   */
  arrival: {
    /** The share of a lair's cap expected up as a walk comes in: at least, likely, at most. */
    fillLow: 0.4,
    fillLikely: 0.75,
    fillHigh: 1,
    /** A verdict's rounds are a bound: the share of it a kill is expected to take, likely and at least. */
    roundsLikely: 0.85,
    roundsLow: 0.6,
    /** Rounds a kill is counted at where the realm cannot work them out: at least, likely, at most. */
    unknownRoundsLow: 2,
    unknownRoundsLikely: 4,
    unknownRoundsHigh: 9,
    /** The round lost coming into a room with monsters, before the first blow (db6ac00e4). */
    arrivalRounds: 1,
    /** A quiet run shorter than this many steps between fights in one area is drawn as part of the fighting. */
    joinSteps: 5,
    /** How many of the walk's last steps its pace is the median of. */
    paceSteps: 15,
    /**
     * How far the pace, a monster's timed fight (each of itself) or health (of
     * its maximum) moves before the stretches ahead are timed with the new figure.
     */
    restateShare: 0.05
  },
  /** Running a loop — `LoopRunner`. */
  loop: {
    /** How many times a lost loop asks the realm where it is before giving up. */
    maxLocates: 5,
    /**
     * How many times, `sheetWaitMs` apart, a leg blocked only by what the
     * stats, inventory or statline have not said yet is planned again before
     * it is skipped (`SheetWait`). Soul's lap came back from a reconnect and
     * skipped the assassin's throne room: the locked door was planned 3 s
     * before the `st` asked on entry answered (2026-12-20). Ten waits of 2.5 s
     * outlast one `queue.unreadRetryMs` (20 s) resend of an entry ask lost.
     */
    sheetWaits: 10,
    sheetWaitMs: 2_500,
    /**
     * How long to give a fact already on its way before asking for it. Long
     * enough that the answer normally arrives first, short enough that a move
     * the server swallowed does not leave a loop reporting progress it is not
     * making.
     */
    locateWaitMs: 2_500,
    /**
     * How long an arrival stands in a stop that asked for no longer.
     *
     * Not a politeness pause. Engagement fires from character state while the
     * character is *standing somewhere*, and a loop that advanced the moment
     * each leg confirmed walked past twelve laps of monsters engaging nothing.
     */
    dwellMs: 2_000,
    /**
     * A stop on a clock longer than this found empty is looked at again after
     * this many seconds (`LoopRunner.noteLeaving`): a boss somebody else
     * killed, on hours of clock.
     */
    emptyRecheckSeconds: 600,
    /**
     * In a loop with a `stay` stop, how long the lap stands in a clocked room
     * reached before its monster is back. The stated regen is the earliest a
     * room refills: the cave bear's Small Cavern (Delay 2) refilled 128 to 160
     * seconds after two kills, each time a second after a full minute
     * (session `2026-12-11_02-24-01_rayzor_cleric`, UTC). A `linger` longer
     * than this is kept.
     */
    stayAwaitSeconds: 60,
    /** And how soon that room is looked at again once the lap has gone back to its stay. */
    stayRecheckSeconds: 30,
    /**
     * In a loop with `arriveAfter` (a boss loop), how far ahead of its time a
     * clocked stop is walked to from another clocked stop and waited at, rather
     * than walking back to the ring first. Ten minutes is less than the walk
     * home and out again on Soul's boss loop, where the shortest leg between
     * two bosses that are not next door is 74 steps, about 90 s each way, and
     * the walk back to the reef is at least 160 steps (2026-12-18).
     */
    clockedWaitSeconds: 600,
    /**
     * In a boss loop, a walk to a clocked stop is planned only once its clock is
     * this close, since each plan is a route search on the socket's thread. An
     * hour is longer than any walk in the realm at 1.25 s a step.
     */
    leadWindowSeconds: 3_600,
    /**
     * In a boss loop, a boss found gone is looked for again after this share of
     * its clock: somebody else killed it at a time nobody saw, so it is back at
     * some point inside one clock. A guess, to be measured.
     */
    missedClockShare: 0.5,
    /**
     * In a boss loop, seconds between steps out of a boss's room and back in
     * while the lap waits there past the boss's clock with the room empty. The
     * server brings a room's own monster back only when a player walks in,
     * never while one stands there (the user, 2026-12-28; GreaterMUD
     * `Player.cs` `RegenNPCs`), so each walk back in is one more look.
     */
    knockSeconds: 10,
    /**
     * Trips a lap makes for what one leg to or from a stop with a clock needs,
     * before the stop is given up until it is looked at again. The leg to the
     * necromancer takes three (a potion, a raft, a potion for the party); the
     * rest is room for one that is interrupted.
     */
    legFetchTries: 5,
    /**
     * In a loop picking by regen (`byRefill`), how soon a stop found empty
     * once its clock is up is looked at again. A lair slot comes back on the
     * first entry after its delay (on Omniverse at the start of the third
     * clock minute after the kill, 97.9% of Yang's entries), and another
     * player's loop takes whatever it finds, so the player who walks back in
     * soonest gets it. Simulated against both of Draeven's stock lobster laps
     * (2026-12-20), the exp an hour left to him, which the player wants
     * lowest: 143k and 160k at 15 s, 149k and 180k at 20, 159k and 206k at
     * 30; 213k on the easier lap when an empty room waited out a whole regen.
     */
    refillRecheckSeconds: 15,
    /**
     * How long a loop stands still after an escape before it will plan again.
     *
     * An escape leaves the character one room from what it ran from, and the
     * lap's next leg is planned from where it landed — which is how a
     * step-back escape sent `e` and the loop sent `w` two seconds later, back
     * into the room with the cave worm in it. The health hold (`restTo`) is
     * what covers running away hurt; this is the floor under it, for running
     * away from a crowd at full health, where no threshold has anything to
     * say.
     */
    escapeSettleMs: 8_000,
    /**
     * The margin a lap held for health resumes above the floor it paused at,
     * when no ceiling is configured.
     *
     * `restTo` is the ceiling, and it is also the resume floor — but `restTo:
     * 0` means *the single sit-down* rather than *no hysteresis*, and it is a
     * value the settings screen offers, the template documents and
     * `statedTheRestCeiling` writes into every existing file. Read literally, a
     * lap would resume marching at exactly the health it paused at and the next
     * hit would put it straight back: pause and resume at status-line cadence,
     * which is the churn the pair exists to prevent. Clamping `loopResumeAt` up
     * to `loopPauseBelow` had the same worst case and nobody ever met it,
     * because the shipped pair was never equal.
     *
     * So a 0 ceiling resumes a fraction of maximum above the floor instead. Not
     * a multiplier: a proportional margin is nothing at all under a low floor,
     * which is the character that most needs the gap.
     */
    resumeMarginWhenUncapped: 0.1,
    /**
     * How long a loop that stopped on failed legs stands before it is tried
     * again (`LoopRetry`, `walk.retryFailedLoop` times). Long enough for a
     * fight's odds to settle, since the same plan in the same second fails
     * the same way.
     */
    retryAfterMs: 60_000,
    /**
     * The most steps one of those tries takes to find a room the client lost,
     * on a realm with no locate word. More than `maxLocates`: five steps did
     * not tell one White Marble Corridor from the next (2026-12-22).
     */
    retrySteps: 12,
    /**
     * How long one of those tries may wait before it takes its steps, for
     * health to come back or a fight to end. Past it the try has found nothing.
     */
    retryFindMs: 600_000
  },
  /** Answering for an absent player; see `automation.afk`. */
  afk: {
    /**
     * How often one sender is told the player is away. A person who telepaths
     * twice in a minute has been answered once; a reply per line is a client
     * arguing with them.
     */
    replyEveryMs: 600_000
  },
  /**
   * Exp against the character's usual pace (`expPace`, `ExpPaceWatch`).
   * The quarter hour and the six hours are the user's (2026-12-25); measured
   * on 23-25 December, 19 normal quarter hours in 20 were 80% of the average
   * or better.
   */
  pace: {
    /** The rate now is read over this, and the day is cut into slices this long. */
    windowMs: 900_000,
    /** How far back slices with exp in them are looked for. */
    dayHours: 24,
    /** The usual pace is the weighted average of this many hours of them, the newest. */
    usualHours: 6,
    /** Under this share of the usual pace is slow. */
    slowShare: 0.5,
    /** No exp for this long marks the tab as earning nothing. */
    quietMs: 900_000,
    /** Slices with exp in them the usual pace needs before it is trusted. */
    historyBins: 4,
    /** How often the pace is read again; the samples are a minute apart. */
    stepMs: 60_000
  },
  /** The `@` conversation with another player's client. */
  remotes: {
    /**
     * How long a question sent to another client waits for its answer before
     * it is written off.
     *
     * It decides one thing only: whether an **extended** remote — a question
     * only this client can answer — went to somebody who is not running it, so
     * the plain wording is sent instead and the player is recorded as not
     * reachable that way. Erring long costs a question its latency once; erring
     * short records somebody as the wrong client on a slow evening and stops
     * asking them the better question.
     *
     * **Not measured against a peer.** There is no capture of two of these
     * clients talking, because there has never been a second one. Thirty
     * seconds is chosen against what a telepath round trip costs on the wire
     * here — a status line answers in about 1.2s and the slowest measured
     * command answer is well under ten — with the rest as margin for a client
     * whose player is mid-fight. Revisit with a capture.
     */
    replyMs: 30_000,
    /**
     * How old a player's `@version` answer may be before their next join asks
     * again. A day (Ray, 2026-12-25: Brackle moved from MegaMUD to this client
     * and was still taken for MegaMUD).
     */
    versionAgainMs: 86_400_000,
    /**
     * How long a leader waits for a member's `@have` or `@stoppers` answer
     * before walking on without it. A member who has not granted the remote
     * never answers at all, and the leader stood in the shop for good
     * (the user, 2026-12-09: "time out after 3 seconds and just move on").
     */
    stopperReplyMs: 3_000,
    /**
     * How often the room is printed again while a member not listed in it is
     * waited for, to be handed an item or told to buy one. Chosen, not
     * measured: three looks in the hand-over's `replyMs`.
     */
    memberLookMs: 10_000,
    /**
     * How often a follower holding an update for its leader says
     * `@update-available` again (Ray, 2026-12-09: "debounce every 5 minutes").
     */
    updateAvailableEveryMs: 300_000,
    /**
     * How long after `--- Telepath Not Sent ---` a remote telepath (an `@`
     * command or a braced answer) is sent again. MajorBBS refuses one to a
     * player in a burst or walking in, and in OCI's logs (2026-11-28 to
     * 12-06) took the next telepath to them 55 ms to 2 s after a refusal.
     */
    refusedAgainMs: 2_000,
    /** How many times one refused telepath is sent again before it is given up and said. */
    refusedTries: 2,
    /**
     * How often a character still under `party.askForHealBelow` says `@heal`
     * again. MegaMUD's own party clock (`ParPeriod=15` in its sample.ini) is
     * how often it re-reads the listing in a fight; a healer that could not
     * answer the first request hears the second about as often.
     */
    healAskAgainMs: 15_000,
    /**
     * How often a character still held, blind, diseased or poisoned in a party
     * says `@held`, `@blind`, `@diseased` or `@poisoned` again (`AskForAid`). A healer casts one
     * cure a word (`PartyCures`), so this is how soon a cast that fumbled or
     * did not take is tried again: the party cure's own first retry,
     * `spells.partyCureRetryMs`. Chosen: MegaMUD says it once, so there is
     * nothing to measure.
     */
    cureAskAgainMs: 15_000,
    /**
     * How long after a `@join` to somebody this character invited the party
     * listing is asked again, and so how often the `@join` is repeated while
     * the listing still prints them `[Invited]` (todo 01, the user's figure).
     * Also how often it is asked again for a member back after a hangup
     * (`PartyRejoin`) until one comes.
     */
    inviteAgainMs: 5_000,
    /**
     * How long after inviting a player marked Invite When Seen they are not
     * invited again on arriving (todo 851): a player stepping in and out, or
     * hiding, is invited once. Chosen, not measured: no realm limits invites.
     */
    inviteSeenAgainMs: 60_000,
    /** How long a member removed on the Party card can be taken back there (Ray's mockup B1, 2026-12-25). */
    undoRemovalMs: 6_000,
    /**
     * How long after asking a member the party is owed back `@where` they are
     * not asked again (2026-12-02). Chosen, not measured: it is `replyMs`, so
     * a second question never goes while the first can still be answered.
     */
    whereAgainMs: 30_000,
    /**
     * How long a leader stands in front of a command that moves only whoever
     * types it, for followers still on their way into the room. Chosen: on the
     * wire a follower is in within 1 to 2 s of the leader (Rayzor and Yang,
     * MajorBBS, 2027-01-02 08:21:49 to :54 UTC), and a sneaking one never
     * prints an arrival, so the wait has to end.
     */
    portalArrivalMs: 5_000,
    /**
     * How long after `You are no longer following <leader>.`, or `<Name> is no
     * longer following you.`, the same name's `just disconnected!!!` still
     * says they hung up on the party (2026-10-28, Brakkle). GreaterMUD
     * sends the two back to back (`Player.Disconnects`), so this only covers
     * the wire between them. Chosen, not measured.
     */
    leaderDroppedMs: 5_000,
    /**
     * How soon after a member's `@wait` or `@heal` sent `par` another may send
     * it again (todo 142). MegaMUD's own party clock (`ParPeriod=15`) is how
     * often it re-reads the party list in a fight.
     */
    parOnWordMs: 15_000,
    /**
     * How often `par` is sent while a lap or route is stopped for a member's
     * bar (`ParWhileWaiting`): one resting tick on stock MajorMUD,
     * measured 10 and 11 s apart in Rayzor's log (2026-12-01).
     */
    parWhileWaitingMs: 10_000,
    /**
     * How long after the server drops a member from the party their `@wait`,
     * `@held` or `@comeback` still counts as a member's (2026-10-26: Brakkle's
     * `@wait (can't move)` landed about 3 s after the leader's step dropped
     * him). It was `party.regroupMinutes` until 2026-10-31, when that became a
     * wait with no limit by default. Chosen, not measured.
     */
    leftPartyMs: 300_000,
    /**
     * The longest line the server keeps: its `TGSModule` appends a typed
     * character only while the line is under 255 and drops the rest
     * (GreaterMUD source, `TGSModule.cs:299`). A `@loop` or `@goto` answer
     * listing candidates is cut to fit, counted on the whole `/<name> {…}`
     * line, never splitting one (todo 32). Not yet measured on the wire.
     */
    telepathMax: 255
  },
  /**
   * How many commands one press or one `@` may spend.
   *
   * One budget, because it is one budget: each `wear`, `get` or `drop` comes
   * out of the same allowance the fight is being fought with, and a pack's
   * worth of them queued behind an escape is the failure pacing exists to
   * prevent. Said out loud when it bites, rather than silently doing ten of
   * eighteen.
   */
  spending: {
    /** One press of the gear button. */
    maxGear: 10
  },
  /** What one session keeps in memory for the diagnostics cards. */
  session: {
    /**
     * How far experience must fall before it counts as a sign of a reset.
     *
     * The weakest of the four signals and the only one with an innocent
     * explanation: a death costs experience. So it is a *share* of what was
     * there rather than any drop at all, and at 0.3 a death would have to cost
     * a third of everything the character had earned to raise it — which on
     * this server family it does not. `0` switches the signal off; the other
     * three are facts a character cannot do to itself and have no threshold.
     */
    resetExpDropShare: 0.3,
    /**
     * How many times the mark book's size `marks.jsonl` may grow to before it
     * is written whole again (todo 143): each change is appended, so a long
     * session would otherwise grow the record without bound.
     */
    marksWholeAt: 4,
    /**
     * The most room name lines printed while lost that a resync reads back
     * over to give each the room it was printed for. A character lost for an
     * hour of idle reprints would otherwise keep every line.
     */
    lostLinesKept: 100,
    /** Negotiation records the diagnostics pane can look back over. */
    telnetLogLimit: 500,
    /** Framed lines retained; the terminal keeps the real backscroll. */
    lineLogLimit: 500,
    /**
     * The most commands one talk-box line may stand for (todo 04). The line
     * is paced by the prompt, so this is not the realm's flood limit; it is
     * what `99s` typed for `9s` would cost before anyone could stop it, and
     * room for a quest's `give 50 black diamond to yang` on MajorMUD.
     */
    macroCommands: 60,
    /**
     * How long a prompt that has opened its bracket and not closed it may
     * keep arriving before the client stops waiting for the rest.
     *
     * The bearfather BBS writes its prompt in two pieces about a tenth of a
     * second apart — `[HP=40/40,…,S= (Resting)` and then ` ]:` — and both the
     * idle flush that frames a prompt and the hold that draws a designed one
     * used to give up between them, so the prompt was neither read nor
     * redrawn. Measured on 2026-09-09 over 504 split prompts: median 123ms,
     * p99 258ms, longest 686ms. A prompt still arriving costs nothing to wait
     * for, since nothing else can follow it on the wire until it ends, so the
     * bound is generous; it is only what paints a prompt a server never
     * finishes. `mudengine-wire` § Line framing is not CRLF.
     */
    promptHoldMs: 1000,
    /**
     * How long a tail that is *not* a prompt may keep arriving before the
     * client frames it anyway.
     *
     * The quiet period that releases a prompt is 150ms, and over the internet
     * that is not long enough to mean a sentence ended: bearfather's BBS
     * paused 178ms in the middle of `Intersection of River St. & Mystic
     * Alley`, and the half in hand was framed as a line, read as a room name,
     * and written into the character's memory as a place that does not exist.
     * Measured over 670 captured sessions, 25 server sentences were cut in
     * half this way — room exits, a monster's arrival, and `who` roster rows
     * split mid-name; 700ms covers 22 of them. The three left are two BBS
     * banner lines nothing parses and one 33-second stall, where waiting
     * would be worse than splitting. Nothing waits on this deadline but text
     * the server appended after a prompt, which is why it is not longer.
     * `mudengine-wire` § Line framing is not CRLF.
     */
    sentenceHoldMs: 700,
    /**
     * How long the lines of a listing the client redraws (`ui.rewrites`) are
     * withheld while the rest of it arrives, before they are painted as sent.
     *
     * A listing is redrawn whole, at the status line that ends it, so its
     * lines wait for that prompt: the idle flush frames it 150ms after the
     * last byte, and the whole exchange is one round trip. This is the bound
     * behind that, for a server that stalls mid-listing or never ends it —
     * the same span a sent command waits for its acknowledgement.
     */
    rewriteHoldMs: 2000,
    /**
     * How long a line that a filter names as the one above its own (`filters:`,
     * the `***` over a WorldLink notice) waits for the line under it before it
     * is painted as sent. Measured on the OCI captures of 2026-12-11: the
     * notice follows its stars by 10ms at the median and 90ms at most (1,387
     * pairs).
     */
    filterHoldMs: 500,
    /**
     * How long another player's gear lines may pause and still be one change
     * of gear (`GearSwaps`), and how recent a rest or attack line must be to
     * say what the change was for as it began. Measured on the OCI captures
     * of 2026-12-23 to 26: 90% of gear lines follow the one before within
     * 250ms and 91% within this.
     */
    gearSwapQuietMs: 1000,
    /** How long after a change of gear the player's next rest or attack still says what it was for. */
    gearSwapReasonMs: 10_000,
    /**
     * How often a set must be seen, and the share of those times it was worn
     * for the same thing, before it is named from that. Replayed over the same
     * captures: 583 of the 603 names a later line could check were right.
     */
    gearHabitSightings: 3,
    gearHabitShare: 0.8,
    /**
     * How long a Goto or a Loop pressed in an unplaced room waits for the
     * locate word's answer before it plans anyway, and is refused as it always
     * was (todo 812, `Locating`). Derived, not measured for `rm` itself: the
     * probe can queue behind the three commands the pacing window lets out,
     * and one movement round measured 1,239ms, so three rounds and a margin.
     */
    locateResolveMs: 4000,
    /**
     * How long the locate ask (`Claims.askWhereIAm`) is worth sending while it
     * waits in the queue, for whichever of its askers raised it — a lost lap,
     * a scattered walk, a Goto, the Room card (todo 762). Past it the question
     * is stale: a room has arrived or the asker has stopped waiting.
     */
    locateExpiresMs: 10_000,
    /**
     * Records the debug window keeps, and therefore how far back a bug report
     * reaches.
     *
     * Larger than the others on purpose: this ring holds every kind of record
     * at once — the raw stream, the framed line, the classification, the state
     * change and the decision — so one line of the game costs several entries,
     * and a report that only covers the last few seconds does not cover the
     * thing somebody is reporting. It fills whether or not the window is open,
     * because a trace you have to turn on before the surprise is one that never
     * catches it. 10,000 is about six minutes of a fight on Paradigm and about
     * 1.9 MB of report; 4,000 was 2.3 minutes (todo 75).
     */
    debugLogLimit: 10000,
    /**
     * The most bytes one character's debug records are held in
     * (`session/debugRing.ts`), in 64 KB pages and never less than one. The
     * records are kept as bytes so the collector does not mark them; where these run out
     * before `debugLogLimit` records are held, the oldest page goes. A record
     * is 132 bytes on average and 506 at the 99th in a hundred (Festus's 96
     * minutes, 105,664 records, 2026-12-14), so 10,000 are 1.3 MB.
     */
    debugLogBytes: 3_145_728,
    /**
     * How long a repeat of one refused command is counted instead of recorded
     * in the session's activity file, and how many distinct refusals are
     * tracked at once. A proposer on a tick offers the same command every
     * status line.
     */
    refusalRepeatMs: 30000,
    refusalKeys: 500,
    /**
     * Shapes of unread line the debug window keeps per realm (todo 73). The
     * corpus puts a capture at 15 distinct shapes median, 87 at p95 and 368 at
     * most (`todo/73-unread-tally-census.txt`); past this the one seen longest
     * ago goes.
     */
    unreadShapes: 500,
    /**
     * Sent commands the decision trace keeps — enough to cover the minute
     * before something went wrong, which is the window anyone asks about.
     */
    sentLogLimit: 60,
    /**
     * Safety decisions kept. Small on purpose: these are rare by construction,
     * so a long list means something is wrong rather than something is busy.
     */
    safetyLogLimit: 40,
    /** How long a `safe-haven` retreat waits for the fight to end. */
    retreatPatienceMs: 20_000,
    /** How long a `safe-haven` retreat waits for the escape move to land. */
    retreatSettleMs: 5_000,
    /**
     * Longest a run for health waits on the heal that goes first (`HealFirst`).
     * Rayzor's heals on Paradigm were answered in 38 ms median, 1.6 s at p99
     * and 1,630 ms at most (675 casts, 2026-12-14/15 mudcaps).
     */
    healFirstMs: 2_000,
    /**
     * Poison or disease counts as harm to the hang-up once health is no more
     * than this many falls of the size last seen (`SickHarm`). Rayzor's poison
     * took 12, 12 and 17 a tick (MajorBBS, 2026-12-27 18:45): at 13 one fall of
     * 12 left 1, and the next took 17.
     */
    sickHangUpFalls: 2,
    /**
     * Minimum gap between decision-trace publishes. The queue changes several
     * times a second in combat and every change interests a diagnostics card
     * and nothing else.
     */
    automationPublishMs: 250,
    /**
     * Actions offered on the room line the console just printed. Enough for
     * every room either realm has: 9 commands at the most (Ancient Darkwood
     * Tree, Small Statue), and a bank's two buttons beside them.
     */
    roomActions: 12,
    /**
     * Cap on the half-typed line the client keeps a copy of. Past this it is
     * not a command anybody is typing, and dropping it beats growing for ever.
     */
    outboundLineLimit: 512,
    /**
     * How long a direction the *player* typed is watched for its room before
     * it is written off.
     *
     * A walk or a loop stands down when the player moves the character
     * themselves, and it is the arrival that says they did — a direction into
     * a wall moves nobody and must not end a lap. So the typed move is held
     * until a room answers it, and this is how long that wait may last before
     * the client stops attributing the next room change to it. Generous
     * against a slow link, because the cost of waiting too long is one
     * misattributed stop and the cost of too short is a lap that keeps
     * walking while somebody steers.
     */
    playerMoveWindowMs: 15_000,
    /**
     * How often the number-driven modules re-decide with no new status line.
     *
     * Everything automated here is derived from a state change, and a state
     * change needs a status line — which a **standing, idle** character gets
     * only when the server's own regen tick moves a vital, once every thirty
     * seconds. So a decision deferred for a reason with a clock behind it —
     * a heal's `healCooldownMs`, a potion's, a cure's retry — was not taken
     * when its clock lapsed; it was taken whenever the game next happened to
     * speak, or whenever the player pressed Enter. Measured 2026-09-02
     * (`logs/2026-09-02_09-08-19_festus.mudcap.jsonl`): a heal cast at 91.6s
     * came off cooldown at 97.6s and the next status line was the player's
     * own keystroke at 120.5s — twenty-three seconds of *should have cast,
     * did not*, which is what a player reads as "it only works when I type".
     *
     * `Blessings` already owns exactly this clock for exactly this reason
     * ("one owned interval, checked rather than trusted") and is therefore
     * **not** driven from here. Only the modules with no clock of their own
     * are: the heal, the potion, the cures and `Recovery`. Every one of them
     * re-derives from the state it is handed and guards itself, so a tick
     * where nothing has changed proposes nothing.
     */
    reconsiderMs: 1000
  },
  /** What the client writes to disk about a character and a realm. */
  records: {
    /** How long the fight log holds records before writing them. */
    fightFlushMs: 2000,
    /** How many it holds if a flush never happens. */
    fightsHeld: 2000,
    /**
     * How many recorded fights are folded per turn of the event loop when a
     * character's record is first read back. Forty thousand fights parse in
     * a quarter of a second, and that quarter used to be one stall of the
     * socket; sliced, the socket is read between the slices.
     */
    fightsFoldSlice: 500,
    /**
     * How many fights one segment of a character's fight log holds before the
     * next is started (`session/fightSegments.ts`). A read holds one segment's
     * text at a time: festus's 136,401 fights were 137 MB unpacked, about 1 KB
     * a fight, so 10,000 is about 10 MB.
     */
    fightsPerSegment: 10000,
    /** How long the conversation log holds lines before writing them. */
    talkFlushMs: 2000,
    /** How many it holds if a flush never happens. */
    talkHeld: 500,
    /** How long painted console output waits before it is written down. */
    backscrollFlushMs: 2000,
    /**
     * How far back from a page's cut the colour in effect is looked for.
     * Measured on Festus's capture of 2026-10-12 (18,252 lines): resets came
     * at most 1,269 characters apart, 130 at the 99th percentile.
     */
    colourLookBehind: 4096,
    /** How long a balance change waits before it is written. */
    belongingsWriteDelayMs: 2000,
    /**
     * How long the running totals wait before the record is written. Longer
     * than a balance, because they move on every blow and the record is
     * rewritten whole; a crash costs at most this much of them, and a quit
     * writes them exactly.
     */
    statsWriteDelayMs: 30_000,
    /**
     * Vaults kept for one character. The shipped realm has seven banks; a file
     * past this is one being fed something that is not a bank name.
     */
    maxVaults: 100,
    /**
     * How long a discovery waits before it is written. A discovery happens
     * while somebody is walking, which is the one time this process must not
     * touch a disk.
     */
    memoryWriteDelayMs: 2000,
    /** Observations one character keeps. */
    memoryLimit: 2000,
    /**
     * Rows in one realm's find log before the oldest is dropped.
     *
     * A find is one thing in one room, so this is a count of *places worth
     * searching* rather than of searches: a room searched every lap is one
     * row. Larger than `memoryLimit` would buy nothing — the shipped realm has
     * 2,150 rooms — and smaller would start dropping a realm somebody has
     * actually explored.
     */
    findLimit: 2000,
    /**
     * Sets of other players' gear one realm's record holds before the one
     * longest unseen is dropped. Four days of captures held 58.
     */
    gearHabitLimit: 500,
    /**
     * How long what was learned of the monsters waits before it is written.
     * The file is written whole and every kill moves it: nine characters kept
     * it always owed, so the hosted client wrote its 1.18 MB nine times a
     * minute at 5 s (2026-12-15). A quit writes it at once.
     */
    loreSaveDelayMs: 60_000,
    /**
     * Learned monsters per realm. The shipped realm names about 1,450 and
     * learning is only for the ones it does not, so a file past this is keyed
     * on something that is not a monster name.
     */
    maxLearned: 4_000,
    /** How long a walk's destination waits before it is written. */
    destinationsSaveDelayMs: 5_000,
    /**
     * Recent destinations offered before anything is typed. A query offers
     * every destination it matches, above the realm's own answer.
     */
    destinationsShown: 5,
    /** Rooms MegaMUD's room names add to a search, after the recent ones (todo 144). */
    nicknamesShown: 25,
    /**
     * Rooms the realm's own names add to a search: the best so many by score,
     * equal scores nearest first once the client knows where the character stands.
     */
    roomsShown: 25,
    /**
     * The lowest score, out of 1, at which a room search lists a name.
     * `nameMatch.ts` has what a typo, an abbreviation and a whole word score.
     */
    roomScoreFloor: 0.35,
    /**
     * How far under the best score a room walked to before is still listed
     * on top. Past it the room is left out, so one matching only by a typo
     * does not sit above the room typed in full.
     */
    recentScoreWithin: 0.2,
    /**
     * How long after the window opens MegaMUD's room names are read, so the
     * first room search does not pay for it (a 60ms parse cold, 2026-10-16).
     */
    nicknamesReadAfterMs: 3_000,
    /** Loops started by name offered on the console's right-click menu (todo 28). */
    recentLoopsShown: 5,
    /** Loops started by name one character's record keeps, newest first. */
    recentLoopsKept: 25,
    /**
     * How long a change to the player book waits before it is written. The
     * file is written whole, and a party member's room moves its record on
     * every step: 3,618 changes in 103 minutes of a party leader, and 528 KB
     * written eleven times a minute on the hosted client at 5 s (2026-12-15).
     * A quit writes it at once.
     */
    playersSaveDelayMs: 60_000,
    /**
     * Players per realm. Low deliberately: the registry rides on
     * `CharacterState`, which is structured-cloned to the window on every
     * status line.
     */
    maxPlayers: 1_000,
    /** How long a book that could not read its file waits before retrying. */
    playersRetryMs: 30_000,
    /**
     * How often old session logs and captures are looked for while the client
     * runs (`logging.keepDays`, todo 04). A day, the unit the setting counts in.
     */
    logSweepEveryMs: 86_400_000
  },
  /** The realm knowledge base — conversion, routing and the local map. */
  world: {
    /**
     * How long the route worker stays with nothing to plan before it exits,
     * handing back its copies of the realms (`LapPlanner`): the next Loops window
     * loads it again, about 0.7 s on Paradigm off main's thread.
     */
    routeWorkerIdleMs: 120_000,
    /**
     * How many realms a route worker keeps read (`lapWorker.ts`), the last
     * asked for first: characters on two realms ask by turns, and a realm it
     * has let go is read whole again. Paradigm is 51 MB read, 87 after a
     * route, and there are two workers, each with its own.
     */
    routeWorkerRealms: 3,
    /**
     * How long a route read for the route panel may hold main's thread before
     * it is planned on the route worker instead (`routeReadHandlers`). Most
     * reads end inside it and answer with no hop: 1 to 12 ms for the ways the
     * panel opens on, on orohost. One read held the hosted client's sockets
     * 8.2 s (2026-12-16 UTC).
     */
    routeReadMainMs: 50,
    /**
     * How long a refused leg that took longer than that to plan answers the
     * same ask again (`RefusedLegs`). The room, the goal and the pack are its
     * key; this bounds what no key names, a fight's odds or a shop's stock.
     */
    refusedLegMs: 300_000,
    /**
     * How long a lap's leg handed to the route worker, and a loop's start that
     * waits on such legs, is waited for (`LapLegReads`, `LapStartPlan`). Past
     * it the loop is not started and says so. The longest leg the hosted
     * client's worker planned in a week took 5.8 s (2026-12-25).
     */
    lapPlanWaitMs: 60_000,
    /**
     * How many times a loop's start is planned because the character moved
     * while the last plan was made, before the start is refused
     * (`LapStartPlan`). Unmeasured: no start in the logs has moved twice.
     */
    lapPlanMovedTries: 3,
    /**
     * Converted realms kept on disk. Editing a realm leaves the old conversion
     * behind, which makes going back free and was unbounded until this.
     */
    keepRealms: 8,
    /**
     * A safety ceiling on the rooms one flat placement holds, counted in the
     * map's `dropped` if reached (todo 130). The map places the whole flat
     * region; the largest measured is 6,488 rooms (Paradigm).
     */
    mapCells: 20_000,
    /**
     * Flat placements the maps keep per realm world (todo 20261102-1008-02):
     * a centre inside a kept one is answered on it, so a step moves no cell
     * and a tab is sent only the cells it lacks. Each placement is one region.
     */
    mapPlacementsKept: 8,
    /**
     * The rooms nearest the centre a kept placement must draw where a
     * placement from the centre would, or the centre is placed again. Placed
     * from map 2, Silvermere's Main Road broke a row up three rooms east of
     * the gates. This is the fewest checked: a window that holds more rooms
     * has that many checked, up to `mapNearRoomsMost`.
     */
    mapNearRooms: 150,
    /**
     * The most rooms that check covers, however many the asked window holds.
     * At 150 a placement made from the east Orc Barracks column (MajorMUD
     * 15/2106) set the west column a square east at 15/2261, nine steps from
     * the character, on a card showing about 200 rooms. Past this, a wide
     * window over a region that is not flat is placed again on every step.
     */
    mapNearRoomsMost: 600,
    /**
     * How the Map card's route preview gathers stretches onto one page: up to
     * `routePageStretches` of them, while they walk `routePageSteps` flat
     * steps or fewer between them. A way down five times, or a few rooms
     * either side of a manhole, then reads as one page, drawn floor above
     * floor. A stretch longer than the budget has a page to itself.
     */
    routePageStretches: 6,
    routePageSteps: 12,
    /**
     * The pages of a walk under way sent with the Map card's answer: the page
     * being walked and the next (todo 20261102-1008-02). The rest are asked
     * for as the pager turns to them.
     */
    walkPagesSent: 2,
    /** Rooms of map sent past the way on every side of a box of the route panel's map, for the window to show what fits. */
    routeBoxMargin: 9,
    /**
     * The pagings of a walk kept per character for those later pages, so a
     * second view paging the walk again leaves the first one's pages there.
     */
    walkPagingsKept: 4,
    /**
     * What a barrier the character cannot force costs to route through.
     *
     * Priced as a wall that can still be walked through when there is no other
     * way at all — never `null`, because refusing outright would hide the only
     * route there is.
     */
    wallCost: 100_000,
    /**
     * The scale a door the character cannot force is graded on, past
     * `wallCost`: a door further below its minimum costs up to this much more,
     * so the grade picks between two walls without outweighing a corridor.
     */
    wallTiebreak: 60,
    /**
     * How long a door or hidden exit the walk opened is routed as open
     * (todo 62): the shortest close timer GreaterMUD runs (`Para` of 1 is
     * 300 s, `RoomManager.cs:176`, `:196`), at the realm's measured speed.
     */
    openedWayMs: 300_000,
    /**
     * How many sweeps of the rooms within reach the navigation engine keeps
     * for one character as it stands (`Navigation.withinNow`): the hunting
     * survey's last whole-realm sweep, kept alone, and each spot's ring rooms
     * (`hunting.maxSpots` spots of up to `hunting.maxLoopRooms` rooms).
     */
    keptSweeps: 512,
    /**
     * How many lap legs' rooms are kept for one character as it stands
     * (`Errands.standsOnLeg`): a loop asks about two legs a stop, so 256 holds
     * a lap of 128 stops, each leg a few dozen room ids.
     */
    keptLegs: 256,
    /**
     * How many items seen lying in rooms the realm's floor record keeps
     * (`FloorBook`): one row per item per room, the longest unseen dropped
     * first. Players drop things everywhere, so the pairs grow without it.
     */
    floorSeenRows: 20_000,
    /**
     * How long an item seen on a floor keeps its last-seen time before a
     * sighting moves it on. The room is pushed with every statline, and a
     * minute does not change when it was last seen.
     */
    floorSeenRefreshMs: 60_000,
    /**
     * The least experience a monster that does not attack on sight pays to be
     * a boss (`realmBosses`). Shopkeepers and townsfolk have regen times too:
     * the shipped worlds' pay 5 to 4,000, and their polite bosses 5,000
     * (giant river turtle, catoblepas) and up.
     */
    politeBossExp: 5000,
    /** How many sightings and kills of one boss the realm's record keeps (`BossBook`), newest first. */
    bossEventsKept: 8,
    /** How long a boss still in sight keeps its last-seen time before it is moved on. */
    bossSeenRefreshMs: 60_000,
    /** A boss seen again in the same room within this long is the same sighting going on. */
    bossSameSightingMs: 1_800_000,
    /**
     * A boss listed in the room it died in this soon after is the room as it
     * was before it fell; the shortest regen time is an hour.
     */
    bossFellMs: 120_000,
    /**
     * How many level walls are routed past on the way to one step
     * (`questReach.ts`, todo 132): each wall met raises the level to it and
     * the step is routed again. MerchantCaptain's crate lies past a 40 and
     * a 60.
     */
    questReachTries: 3,
    /**
     * How long the reach may plan one step's way, all its tries together,
     * before that step is given up as unknown and said (`Router.budgeted`).
     * The plans run on the route worker where the realm came from a file
     * (`reachLegs.ts`), else on main a step a turn; on the thread that
     * reads the sockets, 21 legs at up to this each held every character for
     * 37 s on the host (2026-11-06 UTC). The worst shipped leg plans in about
     * two seconds on a desktop.
     */
    questReachLegMs: 4000,
    /**
     * What a room-script teleport costs over an ordinary step, so the router
     * prefers plain corridors unless the portal genuinely shortens the way —
     * usually across maps, which is what most of them are for.
     */
    portalPenalty: 3,
    /**
     * How long a walked step takes, which a ship's passage is priced in
     * (format 73): Festus walked a step every 1.86 s on his loops (2026-10-03
     * captures), so the Swiftwind's 100 ticks of `walk.passageTickMs` are
     * about 161 steps.
     */
    walkedStepMs: 1_860,
    /**
     * The most a planned fight's odds add on top of `automation.movement.fightCost`, in steps:
     * all of it for a fight never survived, nothing at `combat.openAbove`.
     * About resting the whole bar back: Festus rested 1.09 hp a second
     * (median of five clean rests, 319 HP) and walked a step every 1.86 s on
     * his loops (2026-10-03 captures), so 290 s of rest is 155 steps.
     */
    survivalCost: 155,
    /**
     * What using an item that teleports costs over an ordinary step
     * (`WorldItem.lands`).
     *
     * Dearer than a portal by a wide margin, and deliberately: a room script's
     * teleport is scenery the realm lets anybody walk through as often as they
     * like, and this **spends a charge somebody has to go and replace** — one
     * of a potion's one, one of a token's five. So the figure is not what the
     * move is worth in moves, it is the price at which the router stops
     * preferring a shortcut to a walk: at forty, a token is taken only where
     * it saves more than forty rooms of walking, and the potion of levitation
     * is still taken at any price at all because the Catacombs have no other
     * entrance and every alternative is `wallCost`.
     */
    itemLandingCost: 40,
    /**
     * The most ticks a room's own spell is expected to take to move whoever
     * stands there for it to be a way (format 77, `spellWays`): Crystal Lake's
     * way aboard the Ancient Galleon is ten, and the river's sweep, a hazard
     * at 143, is left out, so its 1,170 rooms add no ways nobody would wait for.
     * At most the 100 a converted world keeps (`SPELL_WAY_KEPT_TICKS`).
     */
    spellWayTicks: 100,
    /**
     * What a step along a route the player saved costs, as a fraction of an
     * ordinary one.
     *
     * A route drawn on the loop builder and saved (`prefer: true` in its
     * file) is the player saying *this is the way*; every step on it is
     * priced at this fraction, so the router follows it wherever it can and
     * leaves it only for a way shorter by more than the discount. A tenth
     * means a saved route of a hundred rooms still beats a shortcut of
     * eleven. Zero would make it free, which the router survives; one would
     * make saving a route mean nothing.
     */
    preferredStepCost: 0.1,
    /**
     * The share of current health one pass is expected to take at which a
     * lair is priced at `nearWallCost`, and a room spell at `wallCost`. One is
     * *expected to die there*.
     */
    deadlyShare: 1,
    /**
     * The most of the bar a pass **nobody can say will happen** may be priced
     * at, however bad it would be if it did.
     *
     * A monster's disposition can be conditional — `hates-evil` opens on an
     * Outlaw and leaves a Saint alone — so a character whose standing the
     * client has not read meets *nobody can say*, and `lairPassage` counts
     * such a monster **in** rather than out, because unknown is never the
     * reassuring answer. Counted in at its full share it reaches
     * `deadlyShare`, and a fact nobody has read then **walls** a corridor —
     * which is the one thing `edgePenalty` was fixed not to do for a gate it
     * cannot evaluate, and which sent a route 46 steps around a town square
     * it could have crossed (bearfather, 2026-09-17). So the share is capped
     * rather than the monster dropped: a tenth of the bar is about twenty
     * plain steps, enough to prefer a way round that exists and never enough
     * to justify a map. `deadlyShare` or above restores the wall; zero says
     * *safe*, which is the other way to be wrong.
     */
    unsureShare: 0.1,
    /**
     * What one pass through a room whose spell this client **cannot read** is
     * priced at, as a share of the bar.
     *
     * A room's own spell is followed to its harm at build time
     * (`spellHazard.ts`), and 27 of the shipped realm's room spells end in a
     * verb this reader cannot evaluate — `graveyard summon`, `fire trigger`.
     * Unknown is never the reassuring answer, and here the reassuring answer
     * is *walk through it for free*, which is what put a route down eighty-
     * eight rooms of the Silver River. Small on purpose: a few plain steps
     * each, so a corridor of them is avoided where there is an alternative
     * and still walked where there is not. Zero would restore the bug.
     */
    unreadHazardShare: 0.02,
    /**
     * The share of the bar a room's own spell has to take before the router
     * goes looking for a way round it (`Route.otherWay`).
     *
     * A second A* per route, so it is worth spending only where the answer
     * would change somebody's mind. A twentieth of the bar per room is
     * nothing on its own and a hundred rooms of it is the Silver River, so
     * the threshold is per *room*: anything at or above this is worth asking
     * *is there another way*, and anything below it is weather.
     */
    otherWayShare: 0.05,
    /**
     * The most rooms of one spell a way crosses with nothing fetched against
     * it (`crossedBriefly`): no log raft for three rooms of river.
     */
    briefHazardRooms: 3,
    /** And the most of the health held that a tick in each of them may take; above it the item is fetched. */
    briefHazardShare: 0.5,
    /**
     * How many steps shorter the way with the right items has to be before it
     * is offered beside the plan (`Route.carrying`).
     *
     * The river with a log raft against the slums without one is 88 steps
     * against 107 and worth a choice; a way two steps shorter is the same way
     * with a corner cut, which is exactly what the reader asked not to be
     * shown. One more A* per route planned for a reader.
     */
    alternativeMinSteps: 10,
    /**
     * How many moves in from its way in a passage under a timed spell is
     * followed for its rooms (`passageFrom`, `navigation/passages.ts`): the
     * water under the Icy Lake is 45 deep, to the Ice Jewel Cave. An area
     * still open there has no way out the realm states, and only the rooms the
     * spell lasts for are taken as under it.
     */
    passageReach: 64,
    /**
     * How many of the places an item is had are asked for the keys to the way
     * there, when the item is wanted to be given for another and every place
     * is shut off (`doorKeys`, `navigation/plan.ts`): the dark blue orb behind
     * the glowing key's door on Paradigm. Each is up to three searches of the
     * realm, on a plan that is otherwise refused.
     */
    doorsTried: 2,
    /**
     * The most a walk to a door's lever in another room and back may cost
     * before the door is priced as the wall it was (todo 837). The Grand
     * Stair door's detour to 7/152 prices at about 57, with a hidden exit and
     * a lair on the way; this allows one several times that and bars a walk
     * across the realm to open one door.
     */
    leverDetourCost: 500,
    /**
     * How many of a consumable a quest's plan buys against a room spell on
     * the way, where the realm says using one stops the spell.
     *
     * A waterskin is three uses and its spell lasts 600 ticks, the desert
     * crossing is 64 rooms each way, and the plan cannot know how many times
     * the walk will stop: two is one spare. A thing that is not spent
     * (`WorldItem.uses` absent or unbounded) is fetched once whatever this
     * says.
     */
    hazardSupplyCount: 2,
    /**
     * How many monsters a pass is priced against in a room with no lair where
     * the wire timed monsters walking in (`RoomClocks.wanderers`).
     */
    wanderersAtOnce: 2,
    /**
     * How many rounds of a lair's blows one pass through the room is priced
     * at. In and out is one round from whatever attacks on sight; two prices
     * every lair as if the character stood a round longer in each.
     */
    passRounds: 1,
    /**
     * What a lair whose run kills half the time costs to route through, in
     * plain steps (todo 23). A room is priced by the chance of dying running
     * past it with combat off (`lairRunner`): `runDeathCost × death / (1 − death)`,
     * a tenth costing about 220 steps and a twentieth about 105, capped at
     * `nearWallCost`.
     */
    runDeathCost: 2000,
    /**
     * The most a lair pass ever costs: near a wall, so any way round that is
     * survivable is taken, and finite, so the only way there is still planned
     * and its chance shown (the user, 2026-10-07: *near hard walls, not always
     * a hard wall*). `wallCost` is what a door nobody can open costs.
     */
    nearWallCost: 20000,
    /** The chance of dying on a run past a lair at which the step is called deadly and a way round is asked for. */
    deadlyRun: 0.5,
    /** The chance of dying on a run past a lair at or above which a way round it is looked for (`otherWay`). */
    otherWayRun: 0.05,
    /**
     * Rounds of blows a lair monster's first tick on a runner lands. An idle
     * monster banks energy to 1,999 (`Mob.cs:1797`), up to two rounds' worth,
     * so two; GreaterMUD2 banks none, and one prices it.
     */
    runFirstRounds: 2,
    /**
     * How many rooms a follower is counted for. A follower stays a move at
     * `follows`² (`Exits.cs:166-185,262-267`), so one that always follows is
     * on for every room of this; one at 70% is gone in about two.
     */
    runFollowRooms: 6,
    /**
     * How many times nearer than every other row sharing its name a monster
     * has to spawn before the room is taken to have resolved which row it is
     * (`WorldGraph.resolveMobRow`).
     *
     * The wire carries a name and the realm holds several rows under it —
     * `gnoll scout` is a 100-HP row 224 and an 830-HP row 2204 — so the card
     * folded them and answered `100–830 hp`. Where the room's own lair names
     * one, that is the answer and nothing here applies. Where it does not,
     * nearest-wins on its own would resolve a room one step nearer 224 than
     * 2204, which is evidence of nothing: monsters wander and are dragged.
     * Eight means five steps beats forty-one and does not beat thirty-nine.
     * One would make any tie-break a resolution; a very large figure resolves
     * nothing but the rows the realm places on one map only.
     */
    mobRowMargin: 8,
    /**
     * How many rooms that search may reach before it gives the question up.
     *
     * It stops on its own as soon as no room left could change the answer, so
     * this is only ever reached by a name whose rows all spawn a long way off
     * — where the honest answer is *this room says nothing* and walking the
     * remaining fifty thousand rooms would not change it. Bounded because the
     * question is asked from a status line.
     */
    mobRowRooms: 20_000,
    /**
     * How many of a quest step's items the errand solver will put in order
     * (`WorldGraph.errand`).
     *
     * The order is exact rather than greedy — every permutation, over every
     * place each item can be got — so the work is exponential in this figure
     * and the bound is what keeps it honest rather than approximate. Eight is
     * twice the largest step either shipped world holds (four, on
     * PhoenixQuest and Conquest1) and still solves in well under a
     * millisecond; a step above it gets no order at all and says so, which is
     * this project's refusal rather than a walk somebody guessed at.
     */
    errandItems: 8,
    /**
     * How many of the places one item can be got the solver will weigh.
     *
     * A quest component is usually handed over in exactly one room, but a
     * monster that drops one spawns in up to sixteen and a shop that stocks
     * one may be in fourteen — and every one of them is a sweep. The nearest
     * few to where the character is standing are kept, because a place further
     * off than three others is not the one the shortest walk goes to unless
     * the walk was going that way anyway, and the places kept are re-weighed
     * against the *whole* walk rather than picked by distance alone.
     */
    errandPlaces: 3,
    /**
     * How many rooms one of the errand solver's sweeps may settle before it
     * gives that origin up (`Router.sweepTo`).
     *
     * `scatterSweepRooms`' bound, one solve across, and for its reason: the
     * sweep stops on its own the moment every room it was asked about is
     * settled, so this is only ever reached by an errand whose places cannot
     * be walked to — where exhausting the component is exactly what the
     * answer *no way there* costs. Measured on Paradigm at 33,000 rooms
     * settled for the worst of the shipped errands.
     */
    errandSweepRooms: 60_000,
    /**
     * How many rooms one backward sweep of the scatter solve may settle before
     * it gives that figure up (`Router.sweepBack`).
     *
     * The sweep stops on its own the moment every room it was asked about is
     * settled, and a scatter's landings sit inside the maze the scatter
     * closes, so on both shipped realms the asylum's four sweeps settle 54 to
     * 68 rooms and stop. This is the bound for a realm this client has never
     * seen — a landing nothing can leave would otherwise walk the whole
     * fifty-seven thousand. Over it the scatter is left unpriced and the
     * router does not offer it, which refuses an option rather than inventing
     * a way through one.
     */
    scatterSweepRooms: 60_000,
    /**
     * How many rounds the scatter expectation is iterated before it is taken
     * as settled, and how small a round's movement has to be to stop early.
     *
     * The iteration contracts by `(landings − 1) / landings` a round — a
     * ninth of the way for the padded cells, a twenty-fourth for the asylum
     * itself — so the shipped realm stops moving by this much in about 120
     * rounds, and the ceiling is headroom for a wider draw. What is left at
     * that point is the tolerance over one minus the contraction: about two
     * thousandths of a move on the asylum, against a figure the reader is
     * shown as a whole number.
     */
    scatterRounds: 2_000,
    scatterTolerance: 0.0001,
    /**
     * How many scatter solves are kept by goal and traveller, and door sweeps
     * by traveller (`Router.scatterCosts`). A route asks for its traveller and
     * for its moves alone, and the quest reach for each goal at up to
     * `questReachTries` levels; sixteen covers both.
     */
    scatterSolvesKept: 16,
    /**
     * How many goals keep their fewest-moves table, the searches' heuristic
     * (`Router.movesTo`): one ask plans to the same room several times, a lap
     * to each of its stops.
     */
    movesToKept: 32
  },
  /** The process itself. */
  app: {
    /**
     * How long a quitting client waits for its last message to reach a pipe
     * nobody may be reading. The one thing worse than losing the message is not
     * exiting at all.
     */
    exitDrainMs: 500,
    /**
     * The largest picture put on the clipboard, as the PNG the window made of
     * it: a 512 by 768 portrait is well under 1 MB, a full-size one about 1.2 MB.
     */
    clipboardImageBytes: 8_000_000
  },
  /**
   * The flight recorder (`FlightRecorder`): each thread sampled in chunks, and
   * a chunk kept under the log directory's `stalls/` only when the thread was
   * busy without a break for `stallMs` (2026-10-01, lag at startup nobody
   * could catch afterwards).
   */
  diagnostics: {
    /** How long one sampled chunk runs before it is read and kept or dropped; 0 samples nothing. */
    chunkMs: 60_000,
    /** Microseconds between samples: 5 ms costs little and still shows a 250 ms stall. */
    sampleUs: 5_000,
    /** The busy stretch that keeps a chunk: about what a click feels as lag. */
    stallMs: 250,
    /** Kept profiles. */
    kept: 30,
    /** Past this, `logs/stalls/stalls.log` is moved to `stalls.log.1` and started again. */
    logBytes: 5_242_880,
    /**
     * Main's allocations are sampled about once in this many bytes, so that
     * what is alive can be written by where it was allocated; 0 samples none.
     * Read when the client starts.
     */
    heapSampleBytes: 524_288,
    /**
     * The share of a kept stall the garbage collector ran in at which what is
     * alive is written beside the chunk, as a `.heapprofile`.
     */
    heapProfileGcShare: 0.5,
    /** The least time between two of those files. */
    heapProfileEveryMs: 600_000
  },
  /** Watching the files the client owns. */
  files: {
    /**
     * The fallback check, for a disk that gives no change notification (an
     * Azure Files share). Where it does, a hand edit is seen at once.
     */
    pollIntervalMs: 5000,
    /** Collapses the burst of writes an editor emits into a single reload. */
    debounceMs: 80,
    /**
     * The most files whose parsed value is kept, one per file while its text
     * stands (`parseOwnedAt`); all are dropped when the count is reached. A
     * tree is the options file, each realm, each character and each loop
     * file: one save listed 423 loops (todo 854).
     */
    parsedKept: 2048
  },
  /** Exporting and importing a character (`config/CharacterTransfer.ts`). */
  transfer: {
    /**
     * The most a character file may be, and unpack to, on import. The
     * largest character here was 73 MB unpacked (2026-09-28: 48 MB of fights,
     * 22 MB of scrollback); past this it is not a file the client wrote.
     */
    maxImportBytes: 524_288_000,
    /**
     * The most a card layout file may be. One with every card placed is about
     * 4 KB; past this it is not a layout the client wrote.
     */
    maxLayoutBytes: 1_048_576,
    /**
     * The most a MegaMUD character file (.ini) may be for Import From
     * MegaMUD. MegaMUD 2.1's `sample.ini` is about 10 KB; past this it is not one.
     */
    maxIniBytes: 1_048_576,
    /**
     * The most a MegaMUD player list (`PLAYERS.md`) may be. A player takes
     * about 300 bytes in one, so this holds some fifty thousand.
     */
    maxPlayersBytes: 16_777_216
  },
  /** The client updating itself (`main/update/`, 2026-12-01). */
  update: {
    /**
     * How often the channel is asked for a newer build. Once an hour (the
     * user, 2026-12-01): main took 92 commits on its busiest day, and a build
     * is used at the next start whenever it came.
     */
    pollMs: 3_600_000,
    /** How long the ask for `update.json` or one picture may go unanswered. */
    requestMs: 30_000,
    /** How long a build's download may take; a build measured 7 MB. */
    downloadMs: 600_000,
    /**
     * The most `update.json` may be. One with 100 commit messages is about
     * 40 kB; past this it is not one a build wrote.
     */
    mostManifestBytes: 2_000_000,
    /** The most a build's download may be, packed: nine times the 7 MB measured. */
    mostBuildBytes: 64_000_000,
    /** The most a build may unpack to, so a download that unpacks without end fills no disk. */
    mostUnpackedBytes: 256_000_000,
    /** Pictures fetched side by side, so a release with many is not asked for all at once. */
    picturesAtOnce: 4,
    /** Past this, `updates/update.log` starts afresh. */
    logBytes: 1_000_000,
    /**
     * The least time between two asks of the channel made by Check Now (the
     * user, 2026-12-01). A press sooner is answered with what is already known.
     */
    checkNowEveryMs: 60_000
  },
  /**
   * Serving the window over HTTP (`MUDENGINE_WEB=1`; see `main/host/web/`).
   */
  web: {
    /**
     * The largest message a browser tab may send on the socket. A settings
     * draft or a loop handed over whole is tens of kilobytes; anything near
     * this is not a call the window makes, and reading it would be holding a
     * megabyte on behalf of whoever sent it.
     */
    maxMessageBytes: 1_048_576,
    /**
     * How much may be queued for a tab that has stopped reading before it is
     * closed. The game stream keeps arriving whether or not a tab takes it,
     * and a stalled one would otherwise hold it all in memory until the ping
     * sweep noticed. Several seconds of a busy fight, at most.
     */
    maxBufferedBytes: 8_388_608,
    /**
     * How long a wrong password waits for its answer. A guess a second is
     * what the delay costs an attacker; nothing at all is what it costs
     * somebody who mistyped once.
     */
    loginDelayMs: 1000,
    /**
     * How often the client pings each tab. A proxy closes an idle socket and
     * a tab that vanished never says goodbye; a ping unanswered by the next
     * one is how either is found, and the interval is what it costs. Each ping
     * goes with a beat the page hears (`RpcBeat`); a tab that has heard nothing
     * for two of these dials again.
     */
    pingIntervalMs: 10000,
    /**
     * How long the client keeps a browser tab whose socket dropped, and holds
     * what it sends that tab, so the tab can come back as the same window.
     * Past it, the tab comes back as a new window and redraws everything.
     * `resumeBytes` bounds the memory, so this can be long: a laptop asleep
     * over lunch.
     */
    resumeMs: 14_400_000,
    /** How long a new socket may stay silent before it is closed: a tab's hello is its first word. */
    helloMs: 10_000,
    /** Past this, `logs/web.log` is moved to `web.log.1` and started again. */
    logBytes: 5_242_880,
    /** How often `logs/web.log` says what each tab was sent, by channel. */
    trafficLogMs: 60_000,
    /**
     * Messages to a browser tab this long or longer are sent deflated, when
     * the browser offers it; shorter ones gain nothing for the work.
     */
    deflateMinBytes: 256,
    /**
     * The most held for a tab that has not taken it, away or not reading,
     * before it is let go and comes back as a new window.
     */
    resumeBytes: 33_554_432,
    /**
     * The most a tab coming back is sent of what it missed. Past it the tab
     * starts over as a new window from the state as it is, which costs about
     * 0.8 MB a character (attach replies in `logs/web.log`, 2026-12-05);
     * replaying more cost a phone 35 MB in 86,566 messages after eleven
     * minutes away, and its socket dropped again before it caught up. Four
     * characters fighting send a tab about 2.2 MB a minute.
     */
    catchUpBytes: 4_194_304,
    /**
     * A message to a tab at least this long is searched for pictures, and
     * each goes as the address the browser loads it from (`web/pictures.ts`).
     * A portrait is about 1.5 MB as a `data:` URL; the pushes sent a hundred
     * times a second are a few hundred characters and are never searched.
     */
    pictureLinkChars: 16_384,
    /**
     * A message to a tab this long or longer goes as parts of this many
     * characters (`rpcParts.ts`). A browser tells the page nothing until a
     * whole message is in, so the part is how often a tab on a slow link can
     * say it is still there, and a part has to arrive well inside one ping
     * interval on the slowest link served: 64 KB is half a second at 1 Mbit/s
     * before it is deflated. 100,000 lines of backscroll, 11.7 million
     * characters, took 20 s to arrive whole at 1 Mbit/s, and the tab was
     * closed for saying nothing (`npm run bench:web -- --attach 11700000`).
     */
    partChars: 65_536,
    /**
     * How many bytes of pictures are kept for tabs to load; past it the ones
     * sent longest ago go. A portrait is about 1.1 MB and a tab loads each
     * once, after which its browser keeps it.
     */
    picturesBytes: 67_108_864,
    /**
     * How long V8 puts off main's own share of marking in a collection of
     * the whole heap, so its helper threads mark first (`app/markingDelay.ts`).
     * At 0, V8's own way, main marked most of the heap itself: 560 ms of
     * collector a time on the hosted client's four cores. 0 leaves V8 as it
     * is. Read when the client starts.
     */
    markingDelayMs: 5
  },
  /** The control API (`api:` in the options file). */
  api: {
    /** The largest body a request may carry. A settings form sent back whole is tens of kilobytes. */
    maxBodyBytes: 1_048_576,
    /** How long a wrong password waits for its answer: a guess a second. */
    wrongPasswordDelayMs: 1000,
    /**
     * How many wrong passwords may be waiting for that answer at once. Past it
     * a wrong password is refused at once with 429, so a flood of guesses
     * holds no more than this many connections open.
     */
    mostWaiting: 20,
    /** How long after a refused request is recorded before the next is; the count between rides on it. */
    refusalsSaidEveryMs: 60_000,
    /** How many log files are asked their size and date at once when the folder is listed. */
    logStatsAtOnce: 32,
    /** How many of the realm's last lines `/characters/ID/screen` answers when no count is asked for. */
    screenLines: 200
  },
  /** The messages shown over the console (`MessagePills`, and the window's `SaidPills`). */
  pills: {
    /** How long one stays after it stops being true, in case it is true again: a heal cast mid-rest. */
    settleMs: 8000,
    /** How long after a message was said it comes back closed, and not opened in full. */
    repeatMs: 600_000
  },
  /**
   * The window's own numbers.
   *
   * Read through `src/renderer/src/lib/tuning.ts`, which is fed the moment
   * this file reaches the window. A render that happened before it arrived ran
   * on these defaults, which is the correct fallback rather than a gap.
   */
  view: {
    /** Diagnostics log kept in renderer memory. */
    telnetLogLimit: 500,
    /**
     * How long a new message over the console stays open in full before it
     * closes to its short version, and how long a gear change is shown at all.
     * Main and the window both read it.
     */
    pillOpenMs: 4000,
    /** How much longer than that a long message stays open: this much a character, where it comes to more. */
    pillReadMsPerChar: 45,
    /** How long a message said once stays over the console, counted while its console is on screen. */
    pillKeepMs: 60_000,
    /** The same for one that says something failed, stopped or needs the player. */
    pillTroubleKeepMs: 600_000,
    /** How many messages said once are kept over one console; the oldest goes first. */
    pillsKept: 12,
    /** Messages said within this of each other stand together; later ones on a subject replace the older. */
    pillBreathMs: 1000,
    /**
     * How far through its regen time a boss is warned about (`BossWatch`), and
     * what the monster card's bell says: 0.99 is about 10 minutes of 17 hours.
     * Main and the window both read it, so it sits in `view`.
     */
    bossWarnShare: 0.99,
    /** How many of the bosses that should be up the Bosses card lists before Show more. */
    bossRowsShown: 6,
    /**
     * How long a browser tab that lost its socket waits between tries at the
     * client; the first try is at once. Web mode only; the desktop window has
     * no socket to lose.
     */
    webReconnectMs: 1000,
    /**
     * How long a browser tab that lost its socket goes on showing the game
     * before covering the window. A link back within this is not shown.
     */
    webLostCoverMs: 1500,
    /**
     * How long a browser tab's dial may stay connecting before it is given
     * up and made again. A dial made while the network comes back can hang.
     */
    webDialMs: 5000,
    /** How often a browser tab reports how it is faring, into `logs/web.log`. */
    webReportMs: 60_000,
    /** Framed lines kept for the Stream card. */
    lineLogLimit: 200,
    /** Where an item comes from, on the Reference card: this many, quickest first, then a count. */
    raritySourcesShown: 6,
    /** An item's classes or races on its strip of facts: up to this many named, more a count. */
    restrictionNamesShown: 2,
    /**
     * Lines of conversation kept however old they are, and the newest lines
     * the Talk card draws until the reader scrolls up.
     */
    talkLimit: 500,
    /**
     * Past `talkLimit`, a line is kept while it is this recent, so the card,
     * its find field and its Mentions toggle reach two days back without
     * asking the log. Measured 2026-11-17 on the player's logs: 500 lines was
     * the last 9 hours for one character and 16 for another, and 48 hours was
     * at most 2,522 lines.
     */
    talkKeepHours: 48,
    /** The most lines kept by age, for a realm far busier than the ones measured. */
    talkKeepMost: 5000,
    /**
     * Lines the Talk card adds at its top each time the reader nears it: first
     * from what is kept, then from the log on disk a page at a time.
     */
    talkPageLines: 500,
    /**
     * How long the Talk card waits, after the reader's last scroll, before it
     * goes back to following the newest line.
     *
     * Scrolling up is a question being asked of the backlog, and a log that
     * yanks itself back down mid-sentence answers it by taking it away. But a
     * log that stops following *for good* is worse: the reader has gone back
     * to playing and the card is quietly frozen on a conversation from five
     * minutes ago, which is the failure this card exists to prevent. So the
     * hold is a hold, not a mode, and it expires.
     *
     * **Forty-five seconds** (todo 10, asked for): fifteen was measured
     * against a reader glancing back a line or two, and the thing people
     * actually do is read a paragraph of what somebody said while the fight
     * carries on underneath. Measured from the *last* scroll, so reading up
     * through a backlog keeps extending it; landing back at the live edge
     * resumes at once and does not wait, and the *jump to latest* button is
     * there for the whole of the hold.
     */
    talkFollowResumeMs: 45_000,
    /**
     * How long the quest run banner stays over the console saying how the run
     * ended, before it takes itself down. The ending is also in the stream
     * and on the Quest card, so the banner is a notice and not the record —
     * and while it stands it covers the console's top rows and takes their
     * clicks. Long enough to read a reason; the × on it is for sooner.
     */
    questRunLingerMs: 30_000,
    /**
     * Lines the Talk composer remembers for its Up arrow.
     *
     * A short list on purpose. This is the shell's history, not the card's
     * backlog: what it is for is saying the same thing again, or fixing a typo
     * in what was just said, and nobody arrows back forty lines to do either.
     */
    talkHistoryLimit: 40,
    /** Remembered notices. Same reasoning, same generosity. */
    noticeLimit: 400,
    /**
     * The least time between two desktop notifications of the *same kind*
     * about the same character.
     *
     * Without it the client raises one per flush that carries a new alert, and
     * a player being attacked is a fresh `user-hits` several times a round —
     * an evening away would leave a notification centre with hundreds of
     * entries in it, which is the state everybody's first act is to turn the
     * feature off from. Four blows from the same person is one thing that
     * happened.
     *
     * Per kind rather than per character, so a floor on being attacked cannot
     * swallow the notice that the character then died. A minute: long enough
     * for a fight to be one notification, short enough that somebody who did
     * not look the first time is asked again.
     */
    desktopAlertGapMs: 60_000,
    /** The tone an alert row with `sound` plays (todo 80): its pitch and length. */
    alertToneHz: 880,
    alertToneMs: 180,
    /** The most panes worth having; see docs/profiles.md §7.3. */
    maxPanes: 4,
    /**
     * Minimum gap between chrome state flushes in a window.
     *
     * Every pushed fact — a line, a character change, a block — used to be its
     * own React state update, and each one re-rendered every card on the rail;
     * on a busy realm the renderer spent its whole budget redrawing chrome and
     * the player watched their own keystrokes crawl onto the console. Pushes
     * now queue and flush together at most this often. Leading edge, so a lone
     * change still paints at once; the console itself never waits on this —
     * it is written imperatively, outside React.
     */
    chromeFlushMs: 100,
    /**
     * Rows the debug window keeps on screen.
     *
     * Its own key rather than main's `session.debugLogLimit`, because the two
     * bound different costs: main's ring is memory behind a bug report, and
     * this is DOM in a window that is scrolled through. Somebody who wants a
     * deeper report is not necessarily asking the window to hold more rows,
     * and the window is the half that gets slow first.
     */
    debugRows: 4000,
    /** Characters per second above which the window is under pressure. */
    streamHighWater: 1500,
    /**
     * Consecutive high samples before quieting the chrome.
     *
     * The exit had hysteresis from the beginning and the entry had none, so
     * one sample above the water line dimmed the whole window: at a 250ms
     * sample, that is **375 characters in a quarter of a second** — which is
     * one ordinary combat round with its colour codes, arriving in a single
     * packet. Every round therefore pulsed the blur, the secondary text and
     * every transition in the client, and relaxed two seconds later, for as
     * long as somebody was fighting. Reported as "the UI flickers every five
     * or ten seconds"; measured against a fake host, it was once per round.
     *
     * Four samples is one second of *sustained* pressure, which is the state
     * this feature was written for — a spam channel, a long fight, a screen
     * of description scrolling past. A burst that is over before then has
     * finished painting anyway, so dimming for it buys nothing and costs the
     * flicker.
     */
    streamHighSamples: 4,
    /** Consecutive calm samples before relaxing, so it cannot flicker. */
    streamCalmSamples: 8,
    streamSampleMs: 250,
    /**
     * Long enough that typing a sentence is one save, short enough that
     * somebody who stops to think has been saved by the time they look up.
     */
    autoSaveDelayMs: 700,
    /** How far an undo will go back. Bounded so a long session cannot grow. */
    historyDepth: 50,
    /** Below this height the rail cannot show three cards comfortably. */
    compactHeight: 820,
    compactWidth: 1180,
    /** How old a sighting of what a party member is fighting may be. */
    fightingFreshMs: 60_000,
    /**
     * Where a monster's bar turns from green to amber to red.
     *
     * **Not chosen, and changing them makes the client contradict itself.**
     * These are the server's own wound bands (`src/shared/wounds.ts`)
     * collapsed to three, so the colour and the word under it can never
     * disagree. They are here because everything is; they are the two numbers
     * in this block least likely to be worth moving.
     */
    woundCaution: 0.7,
    woundCritical: 0.3,
    /**
     * The width below which the console stops being a character grid.
     *
     * **Not a preference either.** The game lays out maps and stat columns by
     * counting characters and the server repaints its status line with a
     * literal `CSI 79 D`; there is no width this client can report that
     * changes what it sends.
     */
    minColumns: 80,
    /** Advance widths differing by more than this fraction count as uneven. */
    fontTolerance: 0.02,
    /**
     * The longest name the console will try to recognise, in words. Eight,
     * counted against the shipped realm's room table rather than chosen: 396
     * of its 55,806 names are six words or more.
     */
    maxNameWords: 8,
    /**
     * How far the pointer must travel before a press becomes a drag. Not zero:
     * a card header carries a close button, and a press that dragged
     * immediately would make it unclickable for anyone whose hand is not
     * perfectly still.
     */
    dragSlop: 5,
    /**
     * How much of a game view HUD piece stays in the window however far it is
     * dragged, in px: enough to take hold of again (user, 2026-12-08).
     */
    hudKeepInView: 48,
    /**
     * How near a card in hand must come to one already over the console
     * before releasing snaps it to that edge — and, across the edge, how much
     * of the two must face each other for *beside* to mean beside rather than
     * past the corner. One number for both: they are the same gesture, and a
     * second would be a second thing to tune to make one feel right.
     */
    snapDistance: 24,
    /**
     * How long the card desktop's rail must hold its width before a console
     * its terminal reports under 80 by 25 is grown back: the rail is drawn a
     * frame or two at another width as the desktop is turned on, and grown
     * then, every card was written in cells of a width about to go.
     */
    desktopSettleMs: 400,
    /** Between a popover and its anchor, and between a popover and the edge. */
    popoverGap: 8,
    popoverMargin: 8,
    /**
     * How wide a slide-out panel is allowed to be, and how small it may be
     * dragged.
     *
     * It was a flat 300px in the stylesheet, and a panel that narrow turns a
     * monster's `0 hp a round against you` into a column one word wide and
     * twenty lines tall — the panel then scrolls, so the answer somebody asked
     * for is below the fold on a screen with room for it three times over. The
     * width is chosen from the room actually beside the anchor now, between
     * these two: the floor is what the readout's two columns need to read as
     * columns, and the ceiling is where a line stops being comfortable to read
     * and starts being a paragraph the eye has to track back across.
     */
    popoverWidthMin: 300,
    popoverWidthMax: 560,
    /** The smallest a panel may be dragged to and still be worth reading. */
    popoverMinHeight: 120,
    /** How close a popup menu may come to the edge of the window. */
    menuMargin: 4,
    /** Room radius on the map, and the margin that keeps one in the viewBox. */
    mapRoomRadius: 3,
    /**
     * How far past the window the Map card asks for rooms, as a share of the
     * window's size each way (todo 130). Main sends only the cells in the
     * asked rectangle, and the view asks again once it leaves the rectangle's
     * inner half, so a pan has rooms under it before the next answer lands.
     */
    mapWindowMargin: 0.5,
    /**
     * How many rectangles of one placement a map names as already held when
     * it asks again, and how many placements the tab keeps the cells of
     * (todo 20261102-1008-02). Main sends only the cells outside them.
     */
    mapHeldWindows: 8,
    mapFramesKept: 6,
    /**
     * The smallest a room may be drawn when the wheel zooms out, in pixels
     * (user, 2026-10-14; 5 until 2026-12-06). Below `mapRoomPixelsDense` a
     * room is its plain shape with no marks; the `you` ring and the route
     * line are still drawn.
     */
    mapRoomPixelsFloor: 3,
    /**
     * The largest a room may be drawn when the wheel zooms in, in pixels
     * (user, 2026-12-06): past the density slider's sparse end, which stays
     * where it is.
     */
    mapRoomPixelsNear: 56,
    /**
     * Below this many pixels a room, the exit compass draws no room tiles,
     * only each area's paths (user, 2026-12-06). From here up to
     * `mapRoomPixelsDense` the tiles come in a few at a time (`revealAt`).
     */
    mapShapePixels: 5,
    /**
     * How far in the tiles have come, from 0 at `mapShapePixels` to 1 at
     * `mapRoomPixelsDense`, when each kind of room gets its tile
     * (`comesInAt`). A shop, a bank, a boss, a way off the plane and a room
     * where four ways meet are first, at any reveal above 0. The rooms
     * between two others start at `mapRevealBetween` and come in over
     * `mapRevealBetweenSteps` equal steps up to 1.
     */
    mapRevealFork: 0.2,
    mapRevealDeadEnd: 0.35,
    mapRevealLair: 0.5,
    mapRevealBetween: 0.6,
    mapRevealBetweenSteps: 8,
    /**
     * The cells each way a map asks for before its box is measured, so the
     * first paint has the rooms round the centre.
     */
    mapUnmeasuredReach: 2,
    /**
     * How far the game view's map window reaches each way from where it looks,
     * in cells (todo 140): main sends the square, and the renderer asks again
     * when the camera nears its edge. 40 covers a full-screen window zoomed
     * out to 0.4 (about 52 by 29 cells) with half a window to spare.
     */
    gameMapHalf: 40,
    /**
     * How long the game view waits after `n` or `s` for an `e` or `w` that
     * makes a diagonal, in rooms that have one (todo 140). Anywhere else the
     * key moves at once. The prototype's 200, agreed with the user.
     */
    gameDiagonalMs: 200,
    /**
     * How many pixels one room's cell wants, at each end of the Map card's
     * density slider — sparse first, dense second.
     *
     * Neither is a layout constant of the kind the pixel rule forbids: nothing
     * is *positioned* by either, and the box they divide is measured from the
     * laid-out element every time. They are the legibility budget — how small a
     * room may be drawn and still be a thing somebody can point at — and the
     * slider chooses between them (`roomPixelsFor`).
     *
     * There was one figure, 34, until 2026-09-02, and it was the whole answer:
     * how much of the realm a map showed was decided for the player. The two
     * ends are chosen so a **rail-sized** card (its picture is about 200px on
     * the short side) spans 5×5 rooms at the sparse end and 20×20 at the dense
     * one, which is what the request asked for. The middle lands at 25 against
     * the 34 it replaces, and a railed map goes from 7×7 to 9×9 for somebody
     * who never opens the slider: a step, not a redesign, and the control to
     * put it back is on the card. A float is bigger and shows more at every
     * setting. The wheel may go past the dense end, down to
     * `mapRoomPixelsFloor`.
     */
    mapRoomPixelsSparse: 40,
    mapRoomPixelsDense: 10,
    /**
     * The fewest pixels a room is drawn at in a box of the route panel's map
     * before a tall box is cut in two. Lower is more map to a box. A loop's
     * lap goes smaller first, so the whole of it stays together.
     */
    routeMapRoomPixels: 12,
    routeMapLapRoomPixels: 9,
    /** What a room there gets where the boxes run on past the window, if they are not too tall for it. */
    routeMapUsualPixels: 14,
    /** The most rooms of map shown either side of the way in a box, where all the boxes still fit. */
    routeMapMargin: 9,
    /** The least radius of the ring round the rooms the route starts and ends in on that map, in pixels. */
    routeMapEndPixels: 9,
    /**
     * How much one notch of the wheel zooms a map, as a percentage of the
     * room's size — in towards the reader, out away — about the point under
     * the pointer, between the two ends above. A whole number because a
     * fractional default here would be read as a fraction of one and clamped.
     * 25 until 2026-12-06, when the user asked for more steps in between.
     */
    mapZoomStepPercent: 18,
    /**
     * How many colours the way on a map may use before it stops changing.
     *
     * A lap that comes back the way it went draws one line over another, so
     * the way changes colour each time it starts doubling back over ground it
     * has already covered — which is the whole question somebody building a
     * loop is looking at the map to answer.
     *
     * Capped because the point is to tell a few passes apart, not to give
     * every one its own hue: past three the map is a colour chart and the
     * reader has to consult a legend to read a line. Bands beyond the cap all
     * draw in the last colour, which still says *this has been covered before*
     * without adding a fourth thing to learn.
     */
    mapTrailBands: 3,
    /**
     * How long after the last notch the Map card writes its zoom into its own
     * settings, where the density slider reads it. A wheel reports a dozen
     * events a second and every write re-lays the workspace out; one write
     * once the hand has stopped is the same setting kept for the same price
     * as moving the slider.
     */
    mapZoomSettleMs: 400,
    /**
     * How long the Map card stays on a room the player picked in its finder,
     * or a page turned to ahead of a walk, with no hand on the finder before
     * it goes back to following the character. A picture held on a far room
     * with the finder folded read as a map that had stopped updating.
     */
    mapFinderIdleMs: 60_000,
    /**
     * The fewest rooms the map names as an area when zoomed out (`mapAreas`).
     * A smaller stretch of one name joins the largest area beside it.
     */
    mapAreaRooms: 6,
    /** How many of the rooms the character last walked through the map marks (`useFootsteps`). */
    mapFootsteps: 6,
    /** How large, in pixels, the map writes an area's name zoomed out (`AreaNames`). */
    mapAreaLabelPx: 11,
    /**
     * An area of this many rooms has its name written at the size beside it,
     * and a name is written once within `mapAreaNameApartPx` pixels
     * (`placeAreaNames`).
     */
    mapAreaMediumRooms: 100,
    mapAreaMediumLabelPx: 12,
    mapAreaLargeRooms: 400,
    mapAreaLargeLabelPx: 14,
    mapAreaNameApartPx: 420,
    /**
     * The share of a name's box its area's rooms must cover on screen before
     * the name is written, and how many of its own heights a name may move up
     * or down to clear another (`placeAreaNames`).
     */
    mapAreaNameCover: 0.9,
    mapAreaNameMoves: 3,
    /** The radius, in pixels, of the mark on the window's edge pointing at the character (`EdgeArrow`). */
    mapEdgeMarkPx: 13,
    /**
     * The fewest rooms the route panel's Legs view makes a leg of. A shorter
     * run of one name, a square or a gate between two streets, joins the leg
     * before it.
     */
    routeAreaRooms: 3,
    /**
     * The share of the bar a lair takes for the route panel's views to draw
     * it in amber, and give it its figure on the Line view. Red is main's
     * `deadly`, never this.
     */
    routeHeavyShare: 0.4,
    /**
     * Where the Forecast view's walking line rests to full before a lair, as
     * a share of the bar. It stands for the rest the character's health
     * settings decide, which the panel cannot read.
     */
    routeRestShare: 0.5,
    /**
     * How many rooms two ways may differ by and still be one way on the route
     * panel, when they fetch and spend the same items and pass as many lairs, as
     * deadly. The later one is left out (Ray, 2026-12-16).
     */
    routeSameWayRooms: 4,
    /**
     * How often a card redraws a running clock — the uptime readout, and how
     * long a loop has been going. A second, because that is the unit shown.
     */
    clockTickMs: 1000,
    /**
     * How much restored backscroll a console is handed per write at launch.
     * xterm parses one write in one go and yields only between writes, so a
     * whole restored backscroll (100,000 lines, 8 MB) was a second-long task
     * per character (todo 02, 2026-09-23); slices this size keep each under a
     * frame.
     */
    restoreSliceChars: 65536,
    /**
     * The longest a console nobody is looking at waits, once mounted, for an
     * idle moment to take its WebGL renderer; the shown one takes it at once,
     * and a hidden one when it is shown.
     */
    hiddenWebglMs: 3000,
    /**
     * How many lines a console is sent when it attaches: a few screens, drawn
     * in a frame, so showing a character never plays its backscroll back
     * (todo 120). It keeps what it gathers after, up to `consolePageLines`.
     */
    consoleLiveLines: 300,
    /**
     * How many lines a console keeps as it plays, and how many lines of
     * backscroll the copy of the backscroll holds when it opens, and
     * how many more each *Load more* at its top brings back from main. Main
     * keeps `terminal.scrollback`; a tab attaching after a day of play was sent
     * all 100,000 lines (8 MB) and the web image closed it for it (2026-09-28).
     * It is also how many lines each backscroll file on disk holds, and only
     * the newest is kept in memory.
     */
    consolePageLines: 10000,
    /**
     * How many lines either side of where the reader's place should be in the
     * copy of the backscroll it is looked for: what arrived while the copy was being
     * read from main, with room to spare.
     */
    readBackReach: 2000,
    /**
     * How many lines in a row tell the reader's place from a line that
     * repeats: a fight prints the same swing several times over.
     */
    readBackSpan: 3,
    /**
     * How long after a plain Enter the shown console must have turned it into
     * input before the console says it did not (todo 00). xterm hands a key
     * over inside its own keydown, so this only has to outlast a busy frame.
     */
    enterTakenMs: 250,
    /**
     * How long a key drawn ahead of the realm's echo may wait for it before
     * the console takes it back (todo 20261104-1915-01). The echo comes in
     * under 30ms from the realm (p90, Paradigm from OCI) plus the browser's
     * round trip; a key still unechoed after this was lost on the way, as a
     * web tab drops a key it held past `webLostCoverMs` rather than resend it.
     */
    localEchoGiveUpMs: 1500,
    /**
     * The most characters the console keeps of a line typed at the statline
     * before Enter (`lib/typedLine.ts`). GreaterMUD's `TGSModule` stops
     * appending to `CurrentCommand` at 255.
     */
    typedLineMaxChars: 250,
    /**
     * Lines the console remembers for its Up arrow (`lib/typedLine.ts`): lines
     * the player entered at the statline, never automation's commands.
     */
    typedLineHistoryLimit: 100,
    /**
     * How long a room search waits after the last keystroke, and the shortest
     * query worth running.
     *
     * The realm has 55,806 rooms and a two-letter query matches a lot of them.
     * Shared by the route panel's own field and by the palette, which searches
     * the same index — two debounces that drifted would be two surfaces
     * answering the same typing at different speeds.
     */
    roomSearchDebounceMs: 150,
    roomSearchMinChars: 2,
    /**
     * How many of the realm's own things — monsters, items, spells — a palette
     * query lists beneath the rooms it found.
     *
     * The lookup answers a dozen per kind with the name-prefix matches first,
     * so the cap trims the substring tail rather than the answer somebody
     * typed for; typing one more letter is how the list narrows, not
     * scrolling.
     */
    paletteFoundRows: 12,
    /**
     * How many rooms, or players, an item's Seen tab lists before the rest
     * wait behind a control, newest first.
     */
    itemSeenRows: 5,
    /**
     * How many bars or points the Combat Stats card's rate graph draws across
     * its window, whatever the window is. Two dozen is what its width holds
     * on the rail at the shipped density.
     */
    statsGraphBins: 24,
    /**
     * How long a pointer rests on a room before its quick view opens, and how
     * long the panel stays after the pointer has left both it and the room.
     *
     * The dwell exists so sweeping across the map does not open two hundred
     * panels; the linger exists because the panel is a thing to *read*, and a
     * card that vanished while the hand was travelling the twenty pixels
     * towards it would be unreachable by pointer. A click settles it, and
     * neither number applies to a settled panel.
     */
    roomPeekDelayMs: 250,
    roomPeekLingerMs: 220,
    /**
     * The least time between two asks of main by the Hunting card. It asks
     * again while the loops are being planned, and when the character's
     * level, worn gear or sheet moves; an answer carries the realm's whole
     * hunting data, so it is not asked for on every change.
     */
    huntReaskMs: 10000,
    /** How long an edit on the Hunting card rests before main is asked to price it. */
    huntPriceSettleMs: 400,
    /** How long an edit rests before the saved characters are written. */
    huntSaveSettleMs: 1500,
    /** How many priced answers the card keeps in the window, by what was asked. */
    huntPricedKept: 24,
    /** The most rounds a one-slot swap is scored over. */
    huntSwapRounds: 1500,
    /** How many of a search of every lair's finds are kept as gear sets. */
    huntSetsFromSearch: 2,
    /** How many lairs that already pay lead the pool that search goes over. */
    huntPoolPayingFirst: 20,
    /** How many lairs the pool holds in all. */
    huntPoolSize: 34,
    /** A lair that takes more rounds than this to kill one monster as worn is left out of the pool. */
    huntPoolMostRounds: 8,
    /** And one whose room does more than this many times the character's hits. */
    huntPoolMostHitsARoom: 3,
    /** A gear change worth under this share of the best figure is not one a spot needs. */
    huntGearWorthShare: 0.02,
    /** Putting changed slots back stops where the figure has fallen this share under the best. */
    huntGearGivenUpShare: 0.05,
    /** The most passes of taking the least change back off. */
    huntGearPasses: 24,
    /** A loop's gear is searched for at this many of its lairs, the ones with most rooms. */
    huntLoopSeeds: 2,
    /** Under this share of the hour spent waiting for rooms to refill, a rate does not need every room. */
    huntRefillWaitShare: 0.005,
    /** A monster's spells are named beside its damage past this much a round. */
    huntSpellShown: 0.5,
    /** A swap that moves exp an hour by less than this is no change. */
    huntSwapFloor: 20,
    /** Nor is one that moves it by less than this share of the figure. */
    huntSwapShare: 0.002,
    /**
     * Past this percentage apart, the Room card warns that the client's round
     * against a monster and the server's `stat all <n>` `Avg/Rnd` disagree.
     * Festus's five readings sat within 6% of the server's formula (todo
     * 2322-01).
     */
    roundGapSaidPercent: 10,
    /**
     * How many levels above or below this character's own level the Players
     * card still calls near; past it a player's level square is tinted as
     * above or below.
     */
    playerLevelNear: 5,
    /** Lines the phone's Story keeps, newest first: a screenful several times over. */
    phoneStoryLimit: 80,
    /** Lines the phone's typing sheet lists as sent lately, one tap to send again. */
    phoneRecentCommands: 8,
    /** How much one wheel notch or one + or − zooms the drawn portrait, as a percentage. */
    portraitZoomStepPercent: 25,
    /**
     * The closest the portrait zooms, as a multiple of the whole picture
     * fitted to its box. The art server draws about 1024 px, so eight times
     * is about its own pixels on a large screen.
     */
    portraitZoomMost: 8,
    /** Where a double click on the whole portrait goes: at three times a 1024 px drawing's head fills the box. */
    portraitCloseUp: 3,
    /**
     * The most the portrait leans towards the pointer, in degrees. Past about
     * eight it looks like a card flipping (judged by eye, not measured).
     */
    portraitLeanDeg: 7,
    /** How far back the Self card's health trace reaches, in milliseconds: a minute of play. */
    selfTraceMs: 60000,
    /**
     * The server's own combat pulse, in milliseconds.
     *
     * Damage per round is the one figure on the Combat Stats card that needs a
     * length for a round, and the client never sees a round boundary — the
     * stream carries blows, not ticks. Five seconds is what MegaMUD's own
     * status bar counted down and what its damage-per-round figure divided by;
     * it is here rather than beside the card because it is a fact about the
     * *server*, and a derivative that pulses differently is a number to change
     * rather than a build to make.
     */
    combatRoundMs: 5000,
    /**
     * How long a scope must have run before the Combat Stats card claims a
     * rate for it.
     *
     * The rates divide a total by the scope's own clock, which is answerable
     * from the first millisecond and *absurd* there: 66 experience 300ms into a
     * session reads as 792,000/hr, and `Will level in` — the figure somebody
     * decides *keep going or go and train* on — reads as nine seconds. It
     * settles over the following minute, which makes it a number that is wrong
     * exactly while it is newest.
     *
     * **Deliberately short.** The complaint this card's rates were fixed for
     * (todo 01) was a dash where a figure was wanted, at forty seconds
     * elapsed — so a floor long enough to be statistically comfortable would
     * put that dash straight back for the first minute of every session and
     * after every Reset. Five seconds is the server's own combat round: long
     * enough that the divisor is not tens of milliseconds, short enough that
     * the reader sees a number while they are still looking.
     */
    rateFloorMs: 5_000
  }
};

/**
 * Every tunable number, typed from the defaults themselves.
 *
 * `typeof` rather than a hand-written interface on purpose: a field cannot be
 * in one and missing from the other when there is only one statement of it.
 */
export type TuningConfig = typeof TUNING_DEFAULTS;

export interface InternalConfig {
  terminal: TerminalInternalConfig;
  palette: PaletteInternalConfig;
  toolbar: ToolbarInternalConfig;
  tuning: TuningConfig;
}

export const DEFAULT_INTERNAL: InternalConfig = {
  terminal: {
    quiet: { enabled: true, commands: ['rm', 'look', 'pro', 'set'] },
    enrich: true
  },
  palette: {
    pinned: ['move:stop', 'route', 'loop:open', 'settings']
  },
  /*
   * The shipped row: dial in, the master switch, fighting, and the loop's
   * transport. Everything the user named in the request, and nothing else —
   * a toolbar that ships full is one nobody curates, and the kebab is right
   * there.
   */
  tuning: structuredClone(TUNING_DEFAULTS),
  toolbar: {
    pinned: [
      'connect',
      // Putting the kit back on: the first press after a death, beside the dial
      // rather than with the loop's transport because it is what somebody does
      // on arriving rather than while walking.
      'gear:restore',
      'automation',
      'combat',
      'retaliate',
      // Keeping the blessings up, on the row: the switch somebody flips for
      // one fight to keep the mana for healing, and back after.
      'autoBless',
      // Stopping a walk or a loop to rest: off for the walk under way, back on
      // at the next one.
      'autoRest',
      'loot',
      /*
       * Searching every room, on the row rather than in the kebab.
       *
       * It costs a command per room, which is the kind of thing somebody turns
       * on for one corridor and off again — and a switch you toggle that often
       * behind a menu is one you stop toggling. Everything else here is on the
       * row for the same reason.
       */
      'search',
      // The route panel `Ctrl/Cmd G` opens, for a player who has not found the key.
      'route:open',
      // Where a loop is found, beside the controls that drive the one running.
      // Pinned rather than left to the kebab: this is the way in to four
      // hundred and twenty loops, and a shelf reachable only from a menu at
      // the end of a row is the "command nobody can find" failure again.
      'loop:open',
      'move:toggle',
      // And one room back the way you came, beside the transport: a walk into
      // a room nobody meant to be in is answered by a press, not by working
      // out which direction undoes it.
      'move:back',
      'area:search',
      // Timing Run it to the combat rounds, beside the transport it times.
      'runBetweenRounds'
    ]
  }
};

/**
 * The durations whose template says `0` switches them off, as `group.key`.
 *
 * Floored at 1 like every other duration, `reconnect.silentForMs: 0` became a
 * one-millisecond deadline: the client called every connection dead a
 * millisecond after its first command and dialled again for ever. Its reader
 * (`LinkWatch`) arms no timer at 0, so nothing spins. `web.markingDelayMs: 0`
 * leaves V8 as it is; floored, it set a delay of a millisecond.
 */
const OFF_AT_ZERO: ReadonlySet<string> = new Set([
  'reconnect.silentForMs',
  'login.stalledAfterMs',
  'web.markingDelayMs'
]);

/**
 * One number out of the file, bounded by the shape of its default.
 *
 * Two rules, both mechanical so that a key added to `TUNING_DEFAULTS` needs no
 * second edit here:
 *
 * - **A fractional default means a fraction**, clamped to 0–1. Every one of
 *   them is a confidence, a threshold or a tolerance.
 * - **A key ending `Ms` is a duration and floors at 1.** A zero-millisecond
 *   timer spins a core, and this file is one somebody edits by hand — except
 *   a key in `OFF_AT_ZERO`, whose reader tests for 0 and arms nothing.
 *
 * Anything unreadable takes the default rather than throwing, for the reason
 * the whole file works that way: a bad edit must never take the client down.
 */
function tunedNumber(key: string, value: unknown, fallback: number): number {
  const n = typeof value === 'number' ? value : Number.parseFloat(String(value ?? ''));
  if (!Number.isFinite(n)) return fallback;
  if (!Number.isInteger(fallback)) return Math.min(1, Math.max(0, n));
  const floor = key.endsWith('Ms') && !OFF_AT_ZERO.has(key) ? 1 : 0;
  return Math.min(1_000_000_000, Math.max(floor, Math.round(n)));
}

/**
 * Coerces the `tuning:` block by **walking the defaults**, not by naming keys.
 *
 * The alternative is the closed-union failure this project has already paid
 * for twice: a field in the declaration and not in the reader type-checks,
 * then quietly never takes effect. Here there is nothing to fall behind — the
 * defaults are the only list, and anything the file states outside it is
 * ignored rather than carried, so a typo is a value that does not apply rather
 * than a key nothing validates.
 */
function normalizeTuning(raw: unknown): TuningConfig {
  const root = isRecord(raw) ? raw : {};
  const out = structuredClone(TUNING_DEFAULTS) as Record<string, Record<string, number>>;
  for (const [group, fields] of Object.entries(out)) {
    const stated = isRecord(root[group]) ? (root[group] as Record<string, unknown>) : {};
    for (const key of Object.keys(fields)) {
      fields[key] = tunedNumber(`${group}.${key}`, stated[key], fields[key] as number);
    }
  }
  return out as TuningConfig;
}

/** Whether a pinned pattern names this command id. `loop:*` is a prefix. */
export function pinnedMatches(pattern: string, id: string): boolean {
  if (pattern.endsWith('*')) return id.startsWith(pattern.slice(0, -1));
  return pattern === id;
}

/** A list of ids as the file states it, or the shipped one where it states no list. */
function pinnedList(stated: unknown, shipped: readonly string[]): string[] {
  if (!Array.isArray(stated)) return [...shipped];
  return stated
    .filter((entry): entry is string => typeof entry === 'string')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

/**
 * Coerces whatever the file said into a complete configuration.
 *
 * Every value falls back to the default rather than throwing, for the same
 * reason the options file does: a bad edit must never take the client down.
 * A command list that is not a list of words becomes the default list, not an
 * empty one — an empty list is a real choice ("nothing is quiet") and this
 * does not make it for somebody by accident.
 */
export function normalizeInternal(raw: unknown): InternalConfig {
  const d = DEFAULT_INTERNAL;
  const root = isRecord(raw) ? raw : {};
  const terminal = isRecord(root['terminal']) ? root['terminal'] : {};
  const quiet = isRecord(terminal['quiet']) ? terminal['quiet'] : {};

  const commands = Array.isArray(quiet['commands'])
    ? quiet['commands']
        .filter((entry): entry is string => typeof entry === 'string')
        .map((entry) => entry.trim().toLowerCase())
        .filter((entry) => entry.length > 0 && !/\s/.test(entry))
    : d.terminal.quiet.commands;

  const palette = isRecord(root['palette']) ? root['palette'] : {};
  const toolbar = isRecord(root['toolbar']) ? root['toolbar'] : {};

  return {
    terminal: {
      quiet: {
        enabled: bool(quiet['enabled'], d.terminal.quiet.enabled),
        commands: Array.isArray(quiet['commands']) ? commands : [...d.terminal.quiet.commands]
      },
      enrich: bool(terminal['enrich'], d.terminal.enrich)
    },
    palette: {
      // A stated block replaces the default whole: pinning is a curation, and
      // merging a curation with a default is nobody's list.
      pinned: pinnedList(palette['pinned'], d.palette.pinned)
    },
    toolbar: { pinned: pinnedList(toolbar['pinned'], d.toolbar.pinned) },
    tuning: normalizeTuning(root['tuning'])
  };
}

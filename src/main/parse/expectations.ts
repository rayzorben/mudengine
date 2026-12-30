/**
 * What the commands this client sent are waiting on.
 *
 * The fourth cluster out of `CharacterTracker` (2026-08-29), and the one the
 * survey said to take last: everything here is written on the **command
 * path**, from outside `reduce`, and read back by the room, the fight and the
 * prompts as their answers arrive. A queue of moves, peeks and re-reads the
 * next room block answers; the looks a wound sentence answers; the one
 * command that might be a text exit nobody wrote down; the walker's hint that
 * a command is a move; where a `sys go` said it was going; whether the player
 * asked to leave; what the last command named; and which command the realm
 * last echoed. Eight slots, one memory, because a room, a fight and a menu
 * each consume a different one and none may see the others'.
 *
 * Two things the tracker keeps, and this class is handed: whether the
 * character is in the realm (an unmodelled command is only worth remembering
 * there), and whether a typed word is a way out of the room it is standing in
 * — which asks the realm data and the current room, both the tracker's.
 *
 * `reset` and `leaveRealm` used to disagree about which of these a new
 * session or a closed socket cleared — the queue and the looks, but not the
 * hint, the teleport, the unmodelled command or the aim — and nothing said
 * why. Settled when this moved: `forget` clears all eight. Every one of them
 * is a claim about the *next* thing the server says, and after a reset or a
 * disconnect the next thing the server says answers nothing this client sent.
 */
import type { Direction, RoomId } from '../../shared/world';
import { mobKey } from '../../shared/world';
import {
  asEchoed,
  commandOf,
  echoes,
  movementEffect,
  type RereadClaim
} from '../../shared/commands';
import type { Block } from '../../shared/blocks';
import { AnswerTimes } from '../../shared/answerTimes';
import { tuning } from '../app/tuning';
import { answeringAfter, EchoSince } from './echo';
import { ROOM_EXITS_HEADER } from './patterns';
import { PortalAnswer, type PortalAnswered } from './portalAnswer';
import { SentEchoes } from './sentEchoes';

/**
 * What the next room block is expected to be an answer to.
 *
 * A move changes where the character is; a peek — `l n` — describes somewhere
 * else entirely and must change nothing; a **re-read** — a bare Enter, a bare
 * `look` — describes the room the character is already standing in. All three
 * are queued because all three are commands that can be sent faster than the
 * server answers them, and a room arriving has to be matched to the one that
 * caused it.
 *
 * The third kind was added 2026-09-02, and it exists because the client's own
 * re-reads were the one room-producing commands it did not write down. The
 * walker nudges a stalled step with a bare Enter; the server answered the step
 * and the nudge together — two room blocks in one packet
 * (`2026-09-02_18-07-07_festus.mudcap.jsonl`, t=4862445) — and the second was
 * read as the arrival of the step the *first* one had just released. The walk
 * then ran a room ahead of the character for the rest of the lap: it sent `e`
 * twice inside three milliseconds, auto-combat engaged two monsters out of a
 * room block the character was already leaving, and five `pu`s were answered
 * `Your command had no effect.` from somewhere else entirely.
 *
 * The existing reprint guard could not see it. That one asks the realm data
 * whether the block can be the room the pending move predicts, and in a
 * corridor of namesakes — 293 rooms called Sewer Tunnel, the reprint printing
 * a *subset* of the destination's exits — the answer is honestly *maybe*. The
 * client asked for that room block, which settles it with no realm data at
 * all.
 *
 * Measured before it was written, across every recorded session: of 3,227 bare
 * Enters the client sent, 2,589 were answered with a room block and 188 with a
 * dark-room or blind line (which `arrivedUnseen` already consumes); 449 were
 * sent outside the realm, where this is not queued at all; and **one** in-game
 * Enter went unanswered, in an eight-second stall. Bare `look` is the same
 * shape and the same measurement — 1,234 rooms, 14 dark lines, none unanswered
 * in the realm.
 */
export type Expectation = (
  | {
      kind: 'move';
      direction: Direction | null;
      /**
       * Where the realm's own spell put the character, for the **second** of
       * the two room blocks a cast exit answers with. One room is an address
       * and several are a draw; see `hintCast`.
       *
       * On the claim rather than in a slot beside the queue, which is what
       * makes it impossible to leave armed: it is created with the move it
       * belongs to and goes wherever that move goes — answered, refused, held
       * or written off.
       */
      landing?: readonly RoomId[];
      /**
       * A room command's landing, with no exit-table block before it: the
       * portal's guards hold for it (`isPortalClaim`, todo 808).
       */
      portal?: true;
    }
  | { kind: 'peek' }
  | { kind: 'reread' }
) & {
  /**
   * The command that queued this, lower-cased, or null for a move nobody
   * typed — a party follow, a drag.
   *
   * Kept because a refusal names the command and nothing else. `You say "go
   * manhole"` is the whole of what the server says when it will not run one,
   * and without the text there is no way to tell which queued expectation it
   * answers — so the expectation stayed, and the *next* room block was read
   * as the answer to a command that never ran. Measured, 2026-08-29: a walk
   * sent `go manhole` twice, the server ran the first and said the second out
   * loud, and the dark room the following `w` reached was resolved against
   * the phantom instead. The client lost its position and spent three `rm`s
   * finding it again.
   */
  command: string | null;
};

/**
 * One queued expectation with the moment it was queued.
 *
 * Separate from `Expectation` so that nothing which *classifies* a command has
 * to invent a timestamp: the stamp is put on at `push`, which is the one place
 * a claim enters the queue. See `expire` for what it is for.
 */
type Claim = Expectation & {
  at: number;
  probedAt?: number;
  /**
   * A `sys` teleport the server ran and printed no room for (`moved`). Kept on
   * the claim, since the Enter that asks for the room clears `unseen`.
   */
  landed?: true;
  /** A room block took it off the queue (`RereadClaim.answered`). */
  answered?: true;
};

/** Where a claim joins the queue: behind what is owed, or ahead of it (`pushFollow`). */
type QueueEnd = 'ahead' | 'behind';

/** A typed `sys go` still owed its room: its claim, and the echoes since it went (`Expectations.go`). */
type TypedGo = { claim: Claim; echo: EchoSince };

/**
 * What a portal's echo and bare prompt say of it (`Expectations.unseen`).
 * `moved`: a `sys` teleport with nothing between the two. The server answers
 * one it will not run with a sentence (`sys-refused`, `Your command had no
 * effect.`), so the character is in the town, whatever room was left: Rayzor's
 * `sys go khaz` out of the Dark Cave (OmniverseBBS,
 * `2026-12-11_04-25-27_rayzor_cleric.mudcap.jsonl` t=13483910). `answered`: a
 * room script's, whose room may still be on its way, or a `sys` teleport with
 * a line between.
 */
export type UnseenLanding = 'moved' | 'answered';

/**
 * A scripted teleport the walker hinted (`hintTeleport`), or a room command
 * that draws (`hintCast` with no direction): a move no exit names and no
 * cast exit's second block. One reading for the queue's `portalOwed` and the
 * room reader's guard (todo 808).
 */
export function isPortalClaim(claim: Expectation | null | undefined): boolean {
  return (
    claim?.kind === 'move' &&
    claim.direction === null &&
    (claim.landing === undefined || claim.portal === true)
  );
}

/** The head claim named for a probe, and the clock it was named on. */
export interface StaleProbe {
  /** The command that asked for it, or '' for a move nobody typed. */
  command: string;
  /** How long it had gone unanswered when it was named, in ms. */
  afterMs: number;
}

/** One claim the client has given up on, and whether anything waited on it. */
export interface LapsedClaim {
  /** The command that asked for it, or '' for a move nobody typed. */
  command: string;
  /** Whether it was a **move** — the only kind `pendingMoves` counts. */
  moved: boolean;
  /** A `sys` teleport the server ran, whose landing no Enter has asked for (`unseen`). */
  landed?: true;
}

/** A word that might have been a text exit, and how long after it the room came. */
export interface LateWord {
  command: string;
  afterMs: number;
}

/** Abbreviations of `look`, which the game accepts from one letter up. */
const LOOK_WORDS = new Set(['l', 'lo', 'loo', 'look']);
/** Compiled once: `observeCommand` reads every command that goes out. */
const SPACES = /\s+/;
const SYS_GOTO = /^sys\s+go(?:to)?\s+(\d{1,3})\s+(\d{1,6})\b/i;
/** A `sys go`, to coordinates or to a town by name (`sys go newh`). */
const SYS_GO = /^sys\s+go(?:to)?\b/i;

/** The ten directions, for recognising a movement command. */
export const MOVE_COMMANDS: Record<string, Direction> = {
  n: 'n',
  north: 'n',
  s: 's',
  south: 's',
  e: 'e',
  east: 'e',
  w: 'w',
  west: 'w',
  ne: 'ne',
  northeast: 'ne',
  nw: 'nw',
  northwest: 'nw',
  se: 'se',
  southeast: 'se',
  sw: 'sw',
  southwest: 'sw',
  u: 'u',
  up: 'u',
  d: 'd',
  down: 'd'
};

/**
 * Classifies an outbound command, or returns null when it is none of them.
 *
 * `look north` is not movement and must not be treated as any: the room it
 * prints is the one you looked at, not the one you are in. A bare `look`
 * prints the one you *are* in, which is not movement either — but it is still
 * a room block the client asked for, and one nobody wrote down is one that
 * answers somebody else's move.
 *
 * A bare **Enter** is the same fact and does not come through here: nothing
 * reaches this function for one, by a decision made in `SessionManager` and
 * kept. See `noteReread`.
 */
function expect(command: string): Expectation | null {
  const text = command.trim().toLowerCase();
  if (text.length === 0) return null;

  const direction = MOVE_COMMANDS[text];
  if (direction) return { kind: 'move', direction, command: text };

  if (LOOK_WORDS.has(text)) return { kind: 'reread', command: text };

  const [verb, target] = text.split(SPACES);
  if (verb !== undefined && target !== undefined && LOOK_WORDS.has(verb) && MOVE_COMMANDS[target]) {
    return { kind: 'peek', command: text };
  }

  return null;
}

/**
 * What a command asked to look *at*, if it named something rather than a way
 * out — `look orc rogue`, not `look n` and not a bare `look`.
 *
 * This is the whole binding between the wound sentence and the monster it
 * describes. `LookCommand` prints the name, the description, then `He appears
 * to be severely wounded.` — a bare pronoun — so nothing in the answer says
 * what was looked at and the question is the only record.
 *
 * Returns the `mobKey` form, which is what the damage ledger is keyed by: the
 * two disagreeing about whether the article counts would put a look and the
 * fight it describes into different buckets.
 */
export function lookTarget(command: string): string | null {
  const text = command.trim().toLowerCase();
  const space = text.indexOf(' ');
  if (space < 0) return null;

  const verb = text.slice(0, space);
  if (!LOOK_WORDS.has(verb)) return null;

  const rest = text.slice(space + 1).trim();
  // A direction is a peek at the next room, which has no wound line in it.
  if (rest.length === 0 || MOVE_COMMANDS[rest]) return null;
  return mobKey(rest);
}

/** What the tracker alone can say about a command, asked as it is observed. */
export interface CommandContext {
  /** Whether the character is in the realm; a menu answer is never a text exit. */
  inGame: boolean;
  /**
   * Whether the command casts a spell by the spell's own word (`vlwa`). The
   * command table has no such word and the server casts it all the same
   * (`Player.cs:1853-1864`), so it is never a text exit.
   */
  casts: boolean;
  /**
   * Whether the wire has said this character is standing at a **menu**.
   *
   * Narrower than `!inGame`, and the difference is load-bearing: `unknown` is
   * a fresh socket or a reconnect, where a typed direction is a real move.
   * This is the phase a menu prompt actually produced, so nothing queued
   * against it can be answered by a room.
   */
  atMenu: boolean;
  /** A typed word that is a way out of the current room, per the realm data. */
  typedExit(command: string): Direction | null;
  /**
   * The occupant a typed argument reaches, in the spelling the room printed.
   *
   * Asked **here**, as the command goes out, rather than when its answer comes
   * back: the room a look was asked about is the room the player was looking
   * at, and by the time the wound sentence arrives the occupant list may have
   * been replaced by a re-read, a kill or an arrival. Resolving late binds the
   * band to whatever now answers to those letters — or, if the list is empty,
   * to nothing at all, which is the original bug wearing a different hat.
   */
  occupantNamed(typed: string): string | null;
}

export class Expectations {
  /**
   * The direction the player last asked to walk.
   *
   * Movement from a known room is the strongest resolution signal there is —
   * the realm data already says where that exit leads — so it is worth
   * remembering what was typed.
   */
  private pending: Claim[] = [];
  /**
   * When `rm` last went out, or null (todo 10). The server answers in the
   * order it was asked, so the `Location:` that answers it — or the refusal
   * that retires it — proves every claim sent before it produced nothing:
   * `answeredInOrder` drops those. Unmodelled otherwise, like every word the
   * queue does not follow.
   */
  private locateSentAt: number | null = null;
  /**
   * When the server last answered a claim. The server runs one command at a
   * time, in order, so the claim behind reaches it only then: its clock is
   * the later of its send and this. Four steps typed in a second are answered
   * a movement round apart, and timed from the send the third was probed as
   * unanswered while it waited its turn. A write-off is not an answer.
   */
  private answeredAt = 0;
  /**
   * How long this realm has lately taken to answer a move, from the server
   * reaching the claim to the room that answered it. The probe clock is the
   * slowest of these plus the walk's margin, never under `staleProbeMs`: the
   * server's move delay grows with the pack's weight (`MoveCommand.cs`,
   * 1,100 ms plus up to 2,000 by encumbrance), so a Heavy character's every
   * step answers past a flat three seconds and was named as unanswered, with
   * an `rm` spent on each (todo 20261020-2037-01).
   */
  private readonly moveTimes = new AnswerTimes();
  /**
   * The player's half-typed line, until it is written off. `TGSSocket.Send`
   * backlogs every byte while `CurrentCommand` is non-empty and flushes it at
   * the commit, so no claim can be answered while one is open: nothing ages,
   * and every clock starts again at `typedUntil`. The write-off is the
   * queue's (`tuning.queue.abandonedLineMs` from the last keystroke), because
   * the mirror of the server's line has been wrong before.
   */
  private typing: { until: number } | null = null;
  /** When the last half-typed line was committed, erased or written off. */
  private typedUntil = 0;
  /** Whether the player asked to leave the realm and nothing has cancelled it. */
  private leaving = false;
  /** Where the last `sys go` or portal said it was going, until a room answers it. */
  private teleport: { map: number; number: number } | null = null;
  /**
   * A typed `sys go`: its claim, and the echoes since it went, which pair it
   * with a refusal that names nothing (`refused`, `heard`: todos 768, 769).
   * Read through `owedGo`. A hinted portal has none.
   */
  private go: TypedGo | null = null;
  /** Which command the realm's echo says the lines after it answer (`answeringAfter`). */
  private answering: string | null = null;
  /** The walker's word that a command is a scripted teleport. See `hintTeleport`. */
  private hintedTeleport: { command: string; map: number; number: number } | null = null;
  /** The walker's word that a command walks an exit whose cast moves you, or a room command that draws. */
  private hintedCast: {
    command: string;
    direction: Direction | null;
    rooms: readonly RoomId[];
    at: number;
  } | null = null;
  /**
   * What the player last asked to look at, if it was not a direction.
   *
   * The wound sentence names nothing — `He appears to be severely wounded.` —
   * so the only thing that says *what* is wounded is the command it answers.
   * A queue for the same reason the room expectations are one: looks can be
   * sent faster than the server answers them, and matching the *last* one asked
   * against the *first* answer to arrive is the bug that made a run of moves
   * resolve every room against the wrong exit. Each wound line consumes one.
   */
  private looking: string[] = [];
  /**
   * The last command this client sent that *might* have been a way through the
   * realm nobody wrote down.
   *
   * `go crimson portal`, `enter manhole`, `jump cliff` — text exits, which are
   * room data rather than commands, which is why there is no `Go` and no
   * `Enter` in the server's own command table. That absence is the test:
   * `movementEffect` says `unknown` for exactly the words the table does not
   * have, and only those reach this slot.
   *
   * It used to be *every* command the tracker did not model as movement, which
   * is a much wider net than it sounds. `l` reprints the room you are standing
   * in, so a look after a walk taught the client that `l` leads from a room to
   * itself; `sys go 5 1` teleports by room number, so it taught a route no
   * player without the command could walk. Both went into a permanent
   * per-character file. See `shared/commands.ts`.
   *
   * They are deliberately **not** queued as expectations: the expectation queue
   * is consumed by arriving rooms, and putting `st` in it would make the next
   * room block the answer to a stat sheet.
   *
   * One slot, cleared by the room block that consumes it, so a discovery is
   * only ever attributed to a command that was the last thing said before it.
   * Two commands and an arriving room is an attribution nobody can make.
   *
   * `since` is when the realm echoed it, or its send until then. The server
   * prints a text exit's room in the answer it starts with the echo, so a
   * room later than `parse.textExitMs` is somebody else's (`textExit`).
   */
  private unmodelled: { text: string; since: number } | null = null;
  /** A command the walker announced as a move, with the edge's direction. */
  private hinted: { command: string; direction: Direction } | null = null;
  /**
   * What the last command named, whatever the command was, in `mobKey` form.
   *
   * One slot, and read by exactly one thing: `Your command had no effect.`
   * The server says that when the thing a command was aimed at is not there,
   * and the sentence names nothing at all — so the command is the only record
   * of what it was about. See the tracker's `command-no-effect` case, which
   * reads it as `aimed`.
   */
  private aimedAt: string | null = null;
  /**
   * The claim the latest bare Enter filed, asked after by whoever sent it
   * (`lastReread`), or null when it filed none. Read in the same call that
   * sent it: the queue's `onSent` runs straight after the send that filed it.
   */
  private reread: RereadClaim | null = null;
  /** The claim `reread` asks after, which `heard` moves when a portal's landing takes the Enter. */
  private rereadFor: { claim: Claim } | null = null;
  /**
   * A portal's claim the realm answered with its echo and a bare prompt and no
   * room. MajorMUD's `sys go rhud` moves the character and prints nothing else
   * (OmniverseBBS and MajorBBS, every `sys go` in the 2026-11-26 to 11-28
   * sessions), so the room the next Enter prints is the portal's answer and
   * files no claim of its own (`noteReread`). Filed, it sat ahead of the next
   * step and every room after was credited one claim behind, each step waiting
   * out `staleMoveMs` (Yang and Soul, 2026-11-28). Read through `landedUnseen`.
   * Its hole: a slow portal with a broadcast and its prompt repaint between the
   * echo and the room reads as landed, and the Enter's reprint, arriving after
   * the next step is sent, would answer that step. No capture shows it.
   */
  private unseen: Claim | null = null;
  /** Whether `unseen` is `moved`; see `UnseenLanding`. */
  private unseenMoved = false;
  /** When the realm has finished answering a portal's command. */
  private readonly portalAnswer = new PortalAnswer();
  /** What was sent lately, for the echoes that say the server has not reached the head claim. */
  private readonly sentEchoes = new SentEchoes();
  /**
   * What the last `Location:` settled ahead of itself, until the session
   * takes it to say (`takeSettledByLocate`). An outbox, not a claim about the
   * next thing the server says, so `forget` leaves it to be said.
   */
  private settled: LapsedClaim[] = [];
  /** The words a room came too late to answer, until the session says them (`takeLateWords`). */
  private late: LateWord[] = [];

  /**
   * The walker is about to send `command`, and knows it is a move.
   *
   * `Text:` exits are commands (`go manhole`), and the command table cannot
   * model them as movement — `go` is not in `Commands.cs`, which is exactly
   * why they are text exits. Left unmodelled, the room they lead to falls back
   * to name matching, and the rooms text exits lead to are the ones a name
   * cannot settle: the sewers are 293 rooms called Sewer Tunnel, by design.
   * The walker planned the step off a realm edge, so it knows the direction;
   * this writes that knowledge down for the send that is about to happen.
   *
   * One slot, matched on the exact text. Not cleared on a non-matching
   * command — the queue may hold the step behind a half-typed line, and the
   * player's own commands must not eat the hint — but replaced by the next
   * hint, superseded by any modelled move, and dropped on leaving the realm.
   */
  hintMove(command: string, direction: Direction): void {
    this.hinted = { command: command.trim().toLowerCase(), direction };
  }

  /**
   * The walker's word that a command is a scripted teleport to exact
   * coordinates — `dive pool`, `go vortex`, a portal step on a route.
   *
   * One slot, matched on the exact text, exactly as `hintMove` is — and a
   * separate slot rather than a widened one, because what the match *does* is
   * different in both halves: the sent command queues a move with **no
   * direction** (a fabricated one would be resolved against an exit that does
   * not exist) and arms the same teleport slot a `sys go` arms, so the room
   * that arrives resolves by the coordinates the script states.
   */
  hintTeleport(command: string, map: number, number: number): void {
    this.hintedTeleport = { command: command.trim().toLowerCase(), map, number };
  }

  /**
   * The walker's word that a command walks an exit whose cast **moves** the
   * character — the Warped Asylum's one entrance, the Marble Rooms' wrong
   * squares, the gloomy maze, the padded cells (`Requirement.landing`).
   *
   * **Such an exit answers with two room blocks, not one**, and reading it as
   * one is what made the asylum unwalkable. `CastExit.TryMoveThroughExit`
   * calls `SuccessMoveThroughExit` — which moves the character into the room
   * the exit table names and describes it — and *then* casts, and the
   * teleport's own `plyrTarget.EnteringRoom(...)` describes the room it lands
   * them in. Both go down the wire, back to back, for one `w`. Measured on
   * the wire 2026-09-14: `w` out of the Asylum Ward printed `Warped Asylum /
   * north, south, west` (9/1183, exactly what the table says) and then
   * `Warped Asylum / north, south, east` (9/1188, where the spell put it,
   * confirmed by `rm`).
   *
   * So two claims. The first is the ordinary step, with its real direction,
   * and it resolves against the exit table like any other — the table is
   * **right** about it. The second carries the landing and is where the
   * character actually is. Reading the first as the answer meant resolving
   * the *table's* room inside the draw's rooms, which is why the client said
   * the name and exits could not tell them apart: it was asking the wrong
   * question about the wrong room.
   *
   * A null direction is a room command whose run draws (`go portal` from
   * 9/1291 without PhoenixQuest 5 lands in one of 9/1292–1327): no exit is
   * walked, so the landing is the one block and the one claim.
   */
  hintCast(command: string, direction: Direction | null, rooms: readonly RoomId[]): void {
    this.hintedCast = { command: command.trim().toLowerCase(), direction, rooms, at: Date.now() };
  }

  /**
   * Records an outbound command, so a room arriving next can be located.
   *
   * A *queue*, not a slot. Directions can be sent faster than the server
   * answers them — a walk enqueues them, and a player can simply type `n n n` —
   * and some of them fail: a direction into a wall leaves the character exactly
   * where it was. With one slot the last direction typed was matched against
   * the first room to arrive, so a run of moves quietly resolved every room
   * against the wrong exit. This is the model `user.coffee` uses: commands are
   * held until something arrives that could be their answer, and a failure
   * consumes its own command without moving anybody.
   *
   * **Returns whether this command was queued as a move**, which is a fact
   * only this function is in a position to state: it knows the command table,
   * the walker's hint and the room's own text exits, and the three of them are
   * what separate `n` and `go manhole` from `st`. `SessionManager` reads it to
   * tell whether the player has taken the wheel — see its `playerMove`.
   */
  observeCommand(command: string, context: CommandContext): boolean {
    const trimmed = command.trim();
    if (trimmed.length > 0) this.sentEchoes.sent(trimmed, Date.now());
    const space = trimmed.indexOf(' ');
    this.aimedAt = space < 0 ? null : mobKey(trimmed.slice(space + 1));

    // `break` cancels a pending exit as surely as it ends a fight.
    if (commandOf(trimmed) === 'Break') this.leaving = false;
    // The locate word, whose answer is an ordered one. See `answeredInOrder`.
    if (commandOf(trimmed) === 'Room') this.locateSentAt = Date.now();

    const looked = lookTarget(command);
    if (looked !== null) {
      // Bound to the room as it is *now*. See `occupantNamed`.
      this.looking.push(mobKey(context.occupantNamed(looked) ?? looked));
      if (this.looking.length > tuning().parse.maxPendingMoves) this.looking.shift();
    }

    const expectation = expect(command);
    /*
     * **Nothing is queued outside the realm**, which is `noteReread`'s rule
     * applied to the other two kinds and for the identical reason: a menu
     * answers what it is sent with a menu, never with a room.
     *
     * The realm this client ships pointed at makes that concrete. Paradigm's
     * way in is `[E] . Enter the Realm`, and the login script for every
     * character on it sends `E` — a direction word. Measured in
     * `2026-09-02_23-03-32_festus`: the `E` at the `[PARADIGM]:` prompt queued
     * a move that nothing answered until the realm-entry room block ate it
     * **49 seconds later**, and for the whole of that time `pendingMoves` was
     * 1 — which stands auto-combat down, refuses `Walker.start` and holds a
     * loop's next leg. Every login on this realm paid it.
     *
     * The entry room block then arrives with an empty queue, which is the
     * honest state: walking into the realm is not a step out of anywhere.
     *
     * **At a menu, not merely "not in the realm."** `inGame` is false until the
     * first status line, and that includes `unknown` — a fresh socket, a
     * reconnect, a session the client joined mid-stream — where a typed
     * direction is far more likely to be a real move than a menu answer.
     * `atMenu` is the phase the wire actually stated: a menu prompt was read,
     * so what is on the other end is a menu.
     */
    if (expectation && context.atMenu) return false;

    /*
     * A draw, and it is asked **before** the command table rather than after.
     *
     * This is the one hint that has to outrank the table, and the reason is
     * that a scatter exit's command is an ordinary direction: `w` out of the
     * Asylum Ward is `Move` on every reading, so the two hints below — which
     * exist for `go manhole` and `dive pool`, commands the table cannot model
     * at all — would never be reached. Left after it, the direction is queued,
     * the arriving room is resolved against the exit the character walked
     * through, and the answer is one of the seventy-two rooms called Warped
     * Asylum with 0.98 confidence.
     *
     * Queued as a move with no direction, for `hintTeleport`'s reason: it
     * moves them, so the walk and loop desynchronisation guards must count it,
     * and a direction here is exactly the thing that must not be believed.
     * The walker arms it immediately before the send (`Walker.sendCurrent`),
     * so the exact text is the match and nothing else can take it.
     */
    /*
     * **Bounded, unlike the other two hints, and because its command is a bare
     * direction.** The walker arms a hint immediately before `enqueue` — it
     * has to, since the queue may send inside that call — so an enqueue the
     * arbiter refuses leaves one armed. `go vortex` sitting there is harmless
     * and correct if the player ever types it; a stale `w` is neither, and it
     * would take the player's own next step and resolve it inside a draw that
     * never happened. `staleMoveMs` is the same window the queue writes a
     * lost move off in, which is the longest this can honestly be about.
     */
    const cast = this.hintedCast;
    if (cast !== null && Date.now() - cast.at >= tuning().parse.staleMoveMs) {
      this.hintedCast = null;
    } else if (cast && cast.command === command.trim().toLowerCase() && !context.atMenu) {
      this.hintedCast = null;
      this.looking = [];
      this.unmodelled = null;
      // The step the exit table describes, then the room the spell moves them
      // to. Two blocks are coming and both are this command's answer.
      if (cast.direction !== null) {
        this.push({ kind: 'move', direction: cast.direction, command: cast.command });
      }
      this.push({
        kind: 'move',
        direction: null,
        command: cast.command,
        landing: cast.rooms,
        ...(cast.direction === null ? { portal: true as const } : {})
      });
      return true;
    }

    if (!expectation) {
      const jump = this.hintedTeleport;
      if (jump && jump.command === command.trim().toLowerCase()) {
        /*
         * The walker said this exact command teleports, and to where. Queued
         * as a move with no direction — it moves the character, so the walk
         * and loop desynchronisation guards must count it — and the teleport
         * slot is armed so the arriving room resolves by the coordinates the
         * script states rather than by an exit that does not exist.
         */
        this.hintedTeleport = null;
        this.teleport = { map: jump.map, number: jump.number };
        this.looking = [];
        this.unmodelled = null;
        this.push({ kind: 'move', direction: null, command: jump.command });
        return true;
      }
      const hint = this.hinted;
      if (hint && hint.command === command.trim().toLowerCase()) {
        // The walker said this exact command is a move. Same push as a typed
        // direction, so the resolver gets its strongest signal — which in a
        // corridor of namesakes is the only signal there is.
        this.hinted = null;
        this.pushMove(hint.direction, hint.command);
        return true;
      }
      const derived = context.typedExit(command);
      if (derived !== null) {
        this.hinted = null;
        this.pushMove(derived, command);
        return true;
      }

      const effect = movementEffect(command);
      if (effect === 'teleports') {
        this.unmodelled = null;
        this.looking = [];
        const target = SYS_GOTO.exec(trimmed);
        this.teleport = target ? { map: Number(target[1]), number: Number(target[2]) } : null;
        if (SYS_GO.test(trimmed) && !context.atMenu) {
          /*
           * Queued behind what was sent before it, as a hinted portal is. The
           * server answers in order, so a step still in flight is answered
           * ahead of the go, and the go's room ahead of what was typed after.
           * The queue used to be emptied here with no claim filed: Rayzor
           * typed `sys go newh`, Enter and `u` behind a walk's `sw`, the `sw`'s
           * dark room took the Enter's claim, and the Enter's room, Newhaven,
           * Arena, was read as `u` out of the Dark Cave and learned (OmniverseBBS,
           * `2026-12-11_04-25-27_rayzor_cleric.mudcap.jsonl` t=36530829).
           */
          const claim = this.push({ kind: 'move', direction: null, command: asEchoed(trimmed) });
          this.go = { claim, echo: new EchoSince(trimmed) };
        } else {
          // Another `sys` command, or a go typed at a menu, which answers with a menu: nothing is filed,
          // and since what it does is not modelled nothing sent before it is trusted.
          this.pending = [];
        }
        /*
         * A teleport moves the character further than any step, but it is not
         * a *step*: nothing in the realm data connects here to there, so a
         * walk or a loop has nothing to be desynchronised by and the caller
         * has nothing to hand back. Reported as not-a-move for that reason,
         * and the room that arrives replans anything still running.
         */
        return false;
      }
      // A pasted exit line goes out as a say; the room after it is not its answer.
      const worth =
        context.inGame &&
        effect === 'unknown' &&
        !context.casts &&
        !ROOM_EXITS_HEADER.test(trimmed);
      const text = worth ? command.trim() : '';
      this.unmodelled = text.length > 0 ? { text, since: Date.now() } : null;
      return false;
    }
    // Walking away invalidates every unanswered look: the wound line that
    // arrives next describes something in a room this character has left.
    if (expectation.kind === 'move') {
      this.looking = [];
      // A typed direction supersedes a hint — either kind: whatever the
      // walker was about to send, the next room answers this.
      this.hinted = null;
      this.hintedTeleport = null;
      this.hintedCast = null;
    }
    // A modelled command supersedes it: whatever was typed before, this is what
    // the next room is the answer to.
    this.unmodelled = null;
    /*
     * A re-read outside the realm is answered by a menu, not by a room, so
     * nothing is waiting on one. 449 of the 3,227 bare Enters in the recorded
     * sessions are these — character creation, the login prompt, a socket that
     * had already died — and a claim on a room block that is never coming is
     * the one way this queue can be made worse than not keeping it.
     */
    if (expectation.kind === 'reread' && !context.inGame) return false;
    this.push(expectation);
    return expectation.kind === 'move';
  }

  /**
   * A bare Enter went out, which prints the room the character is standing in.
   *
   * **A door of its own, because an empty line must not go through
   * `observeCommand`.** That function reads the *command* — it clears `aimedAt`
   * and `unmodelled`, and its callers in `SessionManager` clear the
   * classifier's `lastCommand` alongside — and an empty line is not a command:
   * the server keeps nothing of it, so filing one would throw away the slots
   * that interpret the command *before* it. `aimedAt` is the one
   * `Your command had no effect.` reads, so wiping it on the walker's nudge
   * would break the other half of this same fix.
   *
   * So `SessionManager`'s `command.length > 0` gate stays exactly as it was and
   * this is called beside it. It touches one field. Everything that re-reads a
   * room on the client's own behalf sends `REREAD_ROOM` — the walker's nudge,
   * auto-combat's refresh, the read on anything walking in, the idle
   * keep-alive — and every one of them produces a room block the client would
   * otherwise attribute to somebody else's move. That was the whole failure,
   * and routing the nudge through `observeCommand` would have fixed it by
   * breaking two other things.
   *
   * Nor does its answer spend an armed teleport promise any more: a named
   * block takes one only once the portal's own move has been answered
   * (`portalOwed`, todo 808), so the walker nudges a stalled portal as it
   * nudges any other step, save one left from a room it cannot see.
   *
   * Not queued outside the realm: a menu answers an Enter with a menu.
   */
  noteReread(inGame: boolean): void {
    if (!inGame) {
      this.reread = null;
      return;
    }
    const landing = this.unseen;
    this.unseen = null;
    // A portal's room is what this Enter prints when the portal printed none (`unseen`).
    const claim =
      landing !== null && this.pending.includes(landing)
        ? landing
        : this.push({ kind: 'reread', command: '' });
    // Owed while it is on the queue: whatever takes it off, a room or not, closes it.
    const filed = { claim };
    this.rereadFor = filed;
    this.reread = {
      owed: () => this.pending.includes(filed.claim),
      answered: () => filed.claim.answered === true
    };
  }

  /** The claim the latest bare Enter filed; null when it filed none. See `reread`. */
  get lastReread(): RereadClaim | null {
    return this.reread;
  }

  /**
   * A move the command table does not model: the walker's hinted step, a typed
   * text exit the realm data knows. The same push as a typed direction, so the
   * resolver gets the same signal. A party follow is `pushFollow`.
   */
  pushMove(direction: Direction, command: string | null = null): void {
    this.move(direction, command?.trim().toLowerCase() ?? null, 'behind');
  }

  /**
   * ` -- Following your Party leader north --`: the server walked this
   * character after its leader, and prints the room straight after the line,
   * ahead of whatever it still owes this character's own commands. So the
   * claim goes to the head, where that room takes it. Queued behind, it was
   * answered by the room an Enter still owed (`sn`, Enter, `i`, `party`, Enter
   * after a fight, answered a second apart), every room after was credited one
   * claim behind, and the one left over kept auto-combat from attacking until
   * the write-off: Entreri sat out two fights the party was in (issue 30,
   * `debug-entreri-2026-12-23`, 21:33:24 and 21:34:03). Its hole: a follow
   * line whose room never completes leaves its claim at the head, out of send
   * order, where it takes the next reprint and stops `answeredInOrder` short
   * until the write-off. No log shows one.
   */
  pushFollow(direction: Direction): void {
    /*
     * A teleport landed and no Enter was sent for its room, so the leader's
     * step is out of a room never seen. Its room answers the teleport, a move
     * with no direction, and is placed by its own name and exits: from the
     * room on the books, `w` would be saved as a way that does not exist.
     */
    if (this.landedUnseen === 'moved') {
      this.teleport = null;
      this.unseen = null;
      this.looking = [];
      this.unmodelled = null;
      return;
    }
    this.move(direction, null, 'ahead');
  }

  private move(direction: Direction, command: string | null, where: QueueEnd): void {
    this.looking = [];
    this.unmodelled = null;
    this.push({ kind: 'move', direction, command }, where);
  }

  /** Stamped here, so no caller can queue a claim with no clock on it. */
  private push(expectation: Expectation, where: QueueEnd = 'behind'): Claim {
    const claim: Claim = { ...expectation, at: Date.now() };
    if (where === 'ahead') this.pending.unshift(claim);
    else this.pending.push(claim);
    // A queue this deep means the client has already lost track; keeping more
    // would only make it wrong for longer. The oldest goes, never this one.
    if (this.pending.length > tuning().parse.maxPendingMoves) {
      this.pending.splice(where === 'ahead' ? 1 : 0, 1);
    }
    return claim;
  }

  /** How many commands are still waiting on a room. */
  get count(): number {
    return this.pending.length;
  }

  /** How many of them would move the character. */
  get moves(): number {
    return this.pending.filter((expectation) => expectation.kind === 'move').length;
  }

  /**
   * Whether a command of this character's may be moving it: a counted move,
   * or a command nothing here models (`go manhole` with no realm to read the
   * text exit from), which may be one.
   */
  get mayBeMoving(): boolean {
    return this.moves > 0 || this.textExit !== null;
  }

  /**
   * The command that may be a text exit, while a room can still be its
   * answer. Festus cast `vlwa` aboard the Swiftwind, the boat landed 24s
   * later, and the beach was written down as where `vlwa` leads (OCI
   * `2026-12-10_21-50-23_festus.mudcap.jsonl`, t=1227370).
   */
  private get textExit(): string | null {
    const slot = this.unmodelled;
    return slot === null || this.lateBy(slot) > 0 ? null : slot.text;
  }

  /** How far past `parse.textExitMs` a room arriving now is for this word; 0 or less is in time. */
  private lateBy(slot: { since: number }): number {
    return Date.now() - slot.since - tuning().parse.textExitMs;
  }

  /**
   * Gives up on claims nothing has answered, and says which.
   *
   * **The bound belongs here, where the claim is made**, because six things
   * read `pendingMoves` — the escape, `Walker.start`, `LoopRunner.advance`,
   * the walk home and auto-combat — and until 2026-09-03 exactly one of them
   * had a clock. A sentence this parser cannot read answering a move therefore
   * let auto-combat recover after eight seconds and left the character unable
   * to run away, walk a route or run a loop **for the rest of the session**,
   * silently. That has already shipped twice from two different sentences (the
   * toll refusal, and `You are blind.` answering a move) and the file's own
   * note says the third has not been written yet — so the answer is a bound on
   * the fact rather than another bound on one reader of it.
   *
   * **Pruned from the front while stale, not dropped wholesale.** The queue is
   * in the order the commands were sent and the server answers in order, so a
   * stale head says nothing about a move queued behind it one second ago —
   * whose room may well be in the next packet. Dropping that one too would
   * turn one lost step into two.
   *
   * Returns what was given up on so the client can say it out loud once. A
   * move nobody typed contributes an empty command; the caller decides how to
   * word that.
   *
   * **`moved` is on it because only a move held anything.** `pendingMoves`
   * counts moves alone, so a lapsed peek or re-read gated neither the escape,
   * nor `Walker.start`, nor a loop's next leg — and the notice said it had. A
   * bare Enter goes unanswered about once in three thousand, so that sentence
   * was false roughly once a session.
   */
  expire(now: number): LapsedClaim[] {
    const { staleMoveMs, staleMoveMaxMs } = tuning().parse;
    const dropped: LapsedClaim[] = [];
    // A probed head has a longer life: the probe outstanding is the server
    // being slow, not the step being lost — see `staleProbe`.
    const lifeOf = (claim: Claim): number =>
      claim.probedAt === undefined ? staleMoveMs : Math.max(staleMoveMs, staleMoveMaxMs);
    if (this.typingHolds(now)) return dropped;
    while (
      this.pending[0] !== undefined &&
      now - this.reachedAt(this.pending[0]) >= lifeOf(this.pending[0])
    ) {
      const claim = this.pending[0];
      const landed = claim === this.unseen && this.unseenMoved;
      dropped.push({
        command: claim.command ?? '',
        moved: claim.kind === 'move',
        ...(landed ? { landed } : {})
      });
      this.spendPromise(claim);
      this.pending.shift();
    }
    return dropped;
  }

  /**
   * The head claim, unanswered past the probe clock and not yet probed: marked
   * probed and named with the clock, so the caller sends the locate word and
   * says how long it waited (todo 10). Null when there is nothing to probe.
   * Once per claim, because one `rm` answers the question and a second only
   * spends from the budget.
   *
   * The caller sends the probe only where the realm has the word; on a realm
   * without one nothing is marked and the flat clock stands.
   */
  staleProbe(now: number): StaleProbe | null {
    const head = this.pending[0];
    if (head === undefined || head.probedAt !== undefined) return null;
    // Answered, with no room: it is not late (`unseen`).
    if (this.landedUnseen === 'moved') return null;
    if (this.typingHolds(now)) return null;
    const afterMs = this.probeAfterMs();
    if (now - this.reachedAt(head) < afterMs) return null;
    head.probedAt = now;
    return { command: head.command ?? '', afterMs };
  }

  /**
   * How long the head may go unanswered before it is probed: the slowest move
   * this realm has lately answered plus the walk's margin (`walk.nudgeAfterMs`,
   * the same headroom the nudge puts over its own times for the same moves), never under
   * `staleProbeMs` and never past `staleMoveMs`, where the write-off would
   * beat the probe to it. Before a move has been answered the floor is the
   * whole clock, as on the first step the walk's nudge has nothing to measure
   * against either.
   */
  private probeAfterMs(): number {
    const { staleProbeMs, staleMoveMs } = tuning().parse;
    return this.moveTimes.after(tuning().walk.nudgeAfterMs, staleProbeMs, staleMoveMs);
  }

  /**
   * Whether the player has a half-typed line on the wire: `true` on every
   * keystroke that leaves one, `false` when it is committed or erased. Fed
   * from the one place the queue's typing hold is fed. See `typing`.
   */
  noteTyping(partial: boolean): void {
    const now = Date.now();
    if (partial) {
      this.typing = { until: now + tuning().queue.abandonedLineMs };
      return;
    }
    if (this.typing === null) return;
    this.typedUntil = Math.min(now, this.typing.until);
    this.typing = null;
  }

  /** Whether an open line holds every claim's clock at `now`, writing off an abandoned one. */
  private typingHolds(now: number): boolean {
    if (this.typing === null) return false;
    if (now < this.typing.until) return true;
    this.typedUntil = this.typing.until;
    this.typing = null;
    return false;
  }

  /** When the server reached the head claim. See `answeredAt` and `typing`. */
  private reachedAt(head: Claim): number {
    return Math.max(head.at, this.answeredAt, this.typedUntil);
  }

  /**
   * The locate word was answered — `Location:` came, or `You say "rm"` did —
   * so every claim sent before it was answered by nothing the parser could
   * read, and is dropped as `expire` would drop it. What was sent after the
   * locate is left alone: its answer may be in the next packet.
   */
  answeredInOrder(): LapsedClaim[] {
    const sentAt = this.locateSentAt;
    this.locateSentAt = null;
    if (sentAt === null) return [];
    const dropped: LapsedClaim[] = [];
    while (this.pending[0] !== undefined && this.pending[0].at <= sentAt) {
      const claim = this.pending[0];
      dropped.push({ command: claim.command ?? '', moved: claim.kind === 'move' });
      this.spendPromise(claim);
      this.pending.shift();
    }
    this.answeredAt = Date.now();
    return dropped;
  }

  /** `Location:` came: what it settled is kept for the session to say. See `answeredInOrder`. */
  located(): void {
    this.settled.push(...this.answeredInOrder());
  }

  /** The claims a `Location:` answer proved unanswerable, taken once. */
  takeSettledByLocate(): LapsedClaim[] {
    const settled = this.settled;
    this.settled = [];
    return settled;
  }

  /**
   * `sys go`'s promise dies with the move it was armed for, however it goes.
   *
   * It is armed beside a directionless move and spent by the room that answers
   * it — so every path that takes that move off the queue **without** an
   * arrival has to spend it too, or it waits for the next room block anywhere
   * in the realm and resolves it to somewhere nobody went. The paths are a
   * refusal (`refused`, `shiftRefused`), a hold refusing the move
   * (`shiftHeldMove`) and the eight-second write-off (`expire`). A `reread` at
   * the head is not one of them: it is shifted out from in front of a move
   * that is still coming.
   *
   * A cast exit's landing needs none of this — it rides on the claim
   * (`Expectation.landing`), so it cannot outlive it. See `hintCast`.
   */
  private spendPromise(claim: Expectation | undefined): void {
    if (claim?.kind !== 'move' || claim.direction !== null) return;
    this.teleport = null;
  }

  /**
   * A cast exit queues two claims for one command, so anything that kills the
   * command kills both.
   *
   * The first is the step the exit table describes and the second is the
   * teleport after it (`hintCast`). A refusal, a hold or a write-off means
   * **neither** room is coming — the server never moved anybody — so leaving
   * the second behind hands the landing to the next room block the character
   * walks to honestly, which `among` then resolves inside a draw that never
   * happened. An *arrival* is the one case that must not do this: the first
   * block is the answer to the first claim and the second is still on its way.
   */
  private dropLandingHalf(after: Expectation | null, at = 0): void {
    if (after?.kind !== 'move') return;
    const next = this.pending[at];
    if (next?.kind !== 'move') return;
    if (next.landing === undefined || next.direction !== null) return;
    if (next.command !== after.command) return;
    this.pending.splice(at, 1);
  }

  /** The command the next room block answers, left in place. */
  head(): Expectation | null {
    return this.pending[0] ?? null;
  }

  /** The step waiting straight behind re-reads at the head, or null. */
  get stepBehindRereads(): Expectation | null {
    if (this.pending[0]?.kind !== 'reread') return null;
    const next = this.pending.find((claim) => claim.kind !== 'reread');
    return next?.kind === 'move' ? next : null;
  }

  /**
   * The re-reads at the head go: the room that came answers the step behind
   * them (`RoomTracker.answersStep`), and rooms come in order, so none is
   * coming for them.
   */
  dropRereads(): void {
    const next = this.pending.findIndex((claim) => claim.kind !== 'reread');
    const gone = this.pending.splice(0, next < 0 ? this.pending.length : next);
    for (const claim of gone) claim.answered = true;
  }

  /** Whether `claim` is still waiting on the queue for its answer. */
  owes(claim: Expectation): boolean {
    return this.pending.some((one) => one === claim);
  }

  /** The command a room block has just answered. */
  shift(): Expectation | null {
    const answered = this.pending.shift() ?? null;
    if (answered !== null) {
      answered.answered = true;
      const now = Date.now();
      // A room answering a move is the realm's move delay, from when the
      // server reached the claim; a refusal or a hold answers at once and has
      // its own shift, so neither is measured.
      if (answered.kind === 'move') {
        this.moveTimes.record(now - this.reachedAt(answered), tuning().walk.nudgeSamples);
      }
      this.answeredAt = now;
    }
    return answered;
  }

  /**
   * The command a *refusal* has just answered — `There is no exit in that
   * direction!`, `The door is closed!`.
   *
   * A bare Enter cannot be refused, so a re-read still queued ahead of the
   * command that was is one whose room block never arrived: the server answers
   * in order, so anything queued behind it would still be waiting. That
   * happened once in 2,778 in-game re-reads across the recorded sessions — an
   * eight-second stall — and dropping the stale claim here is what keeps the
   * one occurrence from taking a real move's answer with it.
   */
  shiftRefused(): Expectation | null {
    const at = this.refusable();
    /*
     * Nothing behind them, so this refusal answered a command that queued
     * nothing — a barrier `open n`, a `bas n` on a wall. Taking a re-read for
     * one of those would take a room block that is still coming, which is the
     * same reasoning `refused()` makes by matching on the text; this sentence
     * names no command, so counting is all it can do.
     */
    if (at < 0) return null;
    const answered = this.takeRefused(at);
    this.spendPromise(answered);
    return answered;
  }

  /**
   * The first claim a refusal can answer, or -1. Not a re-read, which cannot
   * be refused; nor a teleport that landed (`Claim.landed`), whose own prompt
   * came before the refusal. Jeroboam's `s` behind a `sys go sil` was refused,
   * the go's claim went in its place, and the Enter for the room it landed in
   * with it, so the client read the Graveyard from the Halls of the Dead
   * (`2026-12-30_09-16-05_jeroboam.mudcap.jsonl`, t=52262).
   */
  private refusable(): number {
    return this.pending.findIndex((claim) => claim.kind !== 'reread' && claim.landed !== true);
  }

  /**
   * The claim at `at` (`refusable`), refused: off the queue with the re-reads
   * ahead of it, whose rooms never came, and its landing half behind it. A
   * landed teleport ahead of it stays, its room still to be shown.
   */
  private takeRefused(at: number): Claim {
    const refused = this.pending[at]!;
    const kept = this.pending.slice(0, at).filter((claim) => claim.kind !== 'reread');
    this.pending = [...kept, ...this.pending.slice(at + 1)];
    this.answeredAt = Date.now();
    this.dropLandingHalf(refused, kept.length);
    return refused;
  }

  /**
   * The move a *hold* has just refused — the realm's own words for the effect
   * that is standing on the character (`You are flat on your back!`, `You are
   * entangled!`, `You are held!`). Returns whether anything was taken.
   *
   * `Exits.Move` calls `CheckForHoldPerson()` before anybody is moved
   * anywhere and returns the moment it answers true, printing the holding
   * spell's own `DescMessage.Line3` and a prompt: **no room is coming**, and
   * an unconsumed move here is the failure the toll refusal and `You are
   * blind.` have both already shipped — `pendingMoves` above zero for the rest
   * of the session, with the escape, the walk, the lap and retaliation all
   * gated on it.
   *
   * Narrower than `shiftRefused`, which takes whatever is at the head: this
   * sentence is printed **twice over** — when the effect lands as well as when
   * it refuses a move — so only a move at the head may be taken for it. A
   * `look` or a `st` waiting there is answering its own command, and the
   * effect landing mid-fight has refused nothing at all.
   */
  shiftHeldMove(): boolean {
    const at = this.refusable();
    if (this.pending[at]?.kind !== 'move') return false;
    this.spendPromise(this.takeRefused(at));
    return true;
  }

  /**
   * The peek a *look refusal* has just answered — `There are no exits to the
   * south!`, which is what `l s` gets at a wall, a hidden exit nobody has
   * found, a text exit or a remote-action one (`TryLookThroughExit`: the look
   * path, never the move path). Returns whether anything was taken.
   *
   * Only a peek at the head is taken, after the re-reads a refusal skips for
   * the reason `shiftRefused` gives. A move at the head is left alone: the
   * server answers in order, so a move sent before the look would already
   * have had its room or its own refusal, and `lock <direction>` prints the
   * same sentence having queued nothing — which is why this cannot shift
   * blindly the way `shiftRefused` does for a sentence that only a move earns.
   *
   * Unconsumed, the peek stayed at the head and every room block after it
   * answered one claim late: the next move's room was read as the peek and
   * discarded, the one after that as the wrong move, and the move behind
   * *that* was written off by `expire` with nothing left to answer it
   * (`2026-09-05_06-17-12_festus.mudcap.jsonl`, t=12182876–12197847: `l s`,
   * `n`, `e` into the Universal Trainer; the character stayed filed in the
   * corridor it had walked out of, the trainer's room could not be placed,
   * and `e` was given up on eight seconds later, on the training screen).
   */
  shiftPeekRefused(): boolean {
    let ahead = 0;
    while (this.pending[ahead]?.kind === 'reread') ahead += 1;
    if (this.pending[ahead]?.kind !== 'peek') return false;
    this.pending.splice(0, ahead + 1);
    this.answeredAt = Date.now();
    return true;
  }

  /**
   * The server refused a command outright — `You say "<it>"`, which is what
   * this server does with a word it does not have. Returns whether that
   * answered something queued.
   *
   * Matched on the text rather than consumed blindly, because most refused
   * commands queued nothing at all: `exits`, `time`, `stats` and `gold` are
   * all said out loud, and shifting the queue for one of those would take the
   * move a room is still coming for. The refusal answers the **head** because
   * the server runs what it is sent in order — the same reason
   * `direction-failed` consumes the head — so a command sent twice has its
   * first answered by whatever it did and its second by this.
   *
   * Also clears the unmodelled slot when it is the same command: a way through
   * the realm the server would not run is not a way through the realm, and
   * writing it into a character's permanent file is the confidently wrong
   * record `shared/commands.ts` exists to prevent.
   */
  refused(command: string): boolean {
    const text = command.trim().toLowerCase();
    if (text.length === 0) return false;
    if (this.unmodelled !== null && asEchoed(this.unmodelled.text) === text) {
      this.unmodelled = null;
    }
    if (this.hinted?.command === text) this.hinted = null;
    if (this.hintedTeleport?.command === text) this.hintedTeleport = null;
    if (this.hintedCast?.command === text) this.hintedCast = null;
    // A `sys go` said out loud moved nobody (todo 768).
    const go = this.owedGo;
    if (go?.echo.command === text) {
      this.dropGo(go);
      return true;
    }
    /*
     * A re-read cannot be refused, so one queued ahead of the command this
     * names is one whose room block never arrived — the same reading
     * `shiftRefused` makes, and it has to be made here too or the refusal
     * stops matching and the move behind it stays queued for a room that is
     * not coming. That is the one position this client has ever lost
     * (`Expectation.command`, above), re-opened through the new kind.
     *
     * Counted rather than dropped first: most refused commands queued nothing
     * at all — `exits`, `time`, `gold` — and shifting for one of those would
     * take a re-read whose room *is* still coming.
     */
    const at = this.refusable();
    if (this.pending[at]?.command !== text) return false;
    // A refused teleport command must disarm the coordinates it promised, or
    // the *next* named room would be resolved to somewhere nobody went — and
    // a refused cast exit takes the landing half of its pair with it.
    this.spendPromise(this.takeRefused(at));
    return true;
  }

  /** The monster the next wound sentence describes, if a look asked. */
  shiftLook(): string | undefined {
    return this.looking.shift();
  }

  /** Every unanswered look is about a room, or a fight, that is over. */
  clearLooks(): void {
    this.looking = [];
  }

  /**
   * The command that may have been an unwritten way through the realm, and
   * only when the room that just arrived can be its answer: nothing else was
   * queued ahead of it. Cleared either way — one slot, one room. A room that
   * came too late to be its answer is kept for the session to say, unless a
   * bare Enter asked for it (`reprint`): then the room is the Enter's answer.
   * Festus's `nod`, then Enter 7.5 s later, drew a room in 20 ms and was told
   * it came 7 s after `nod` (OCI `2026-12-14_23-55-12_festus.mudcap.jsonl`,
   * t=858928). A late room that comes after an Enter was queued behind the
   * word is not reported either.
   */
  takeUnmodelled(answerable: boolean, reprint = false): string | null {
    const slot = answerable && this.pending.length === 0 ? this.unmodelled : null;
    this.unmodelled = null;
    if (slot === null) return null;
    if (this.lateBy(slot) <= 0) return slot.text;
    if (!reprint) this.late.push({ command: slot.text, afterMs: Date.now() - slot.since });
    return null;
  }

  /** The words a room came too late to answer, taken once. */
  takeLateWords(): LateWord[] {
    const late = this.late;
    this.late = [];
    return late;
  }

  /** Where a `sys go` or a portal said it was going, left in place. */
  get promised(): { map: number; number: number } | null {
    return this.teleport === null ? null : { map: this.teleport.map, number: this.teleport.number };
  }

  /**
   * Whether a portal's move is still waiting on its room — the move its
   * promise was armed beside (`hintTeleport`). A cast exit's landing rides on
   * its own claim and is not one. While it waits, no other block may spend
   * the promise (todo 808).
   */
  get portalOwed(): boolean {
    return this.pending.some(isPortalClaim);
  }

  /**
   * A reprint of the room being left, while a portal is owed and an Enter is
   * queued behind it. Either the reprint is unasked and the portal will still
   * land, or it is the Enter's answer and the portal was answered by no room;
   * nothing on the wire tells them apart (808, review). The Enter goes and the
   * portal's claim stays: in the first case the Enter's real answer reads as a
   * second look, in the second the probe or the write-off settles the claim,
   * and both spend the promise.
   */
  answerRereadBehind(): void {
    if (this.pending[1]?.kind !== 'reread') return;
    this.pending[1].answered = true;
    this.pending.splice(1, 1);
  }

  /**
   * Every block, for the two answers that say a typed `sys go` moved nobody
   * (`dropGo`); left armed, its coordinates placed the next dark room there,
   * and its claim would take the next step's room.
   *
   * `sys-refused` (a room it lacks, bad syntax, a live realm; todo 768) only
   * ever answers a `sys` command, and answers come in order, so while a go's
   * claim is owed it is that go's. An earlier `sys` still unanswered
   * would cost the go its coordinates, never place a wrong room.
   *
   * `Your command had no effect.` is a player's answer to any `sys` (todo 769,
   * `probe:goto`), and to an attack, a cast, a look, so it is the go's only
   * paired by the echo since it went (`EchoSince`, `FleeGoto`'s reading).
   * Unechoed is the go's: a typed command's letters are echoed before it is
   * sent. Its holes: an earlier command echoed after a typed go takes the go's
   * answer (the promise waits for a room, as before), and a bare prompt
   * repainted after an attack's echo, just before the go, gives the attack's
   * refusal to the go (its room resolves by name). Neither places a wrong room.
   * `autocombat-refused` (stock MajorMUD, an attack still on) is paired the same way.
   */
  heard(block: Pick<Block, 'type' | 'text'>): void {
    const go = this.owedGo;
    if (go !== null) {
      go.echo.heard(block, this.answering);
      const moments = block.type === 'command-no-effect' || block.type === 'autocombat-refused';
      if (block.type === 'sys-refused' || (moments && go.echo.answers)) this.dropGo(go);
    }
    const answered = this.portalAnswer.heard(block, (command) => this.owesPortal(command));
    if (answered !== null) this.portalAnswered(answered);
    /*
     * The server is still running what was sent before the head claim, so it
     * has not reached that claim and its clock starts here. Rayzor's `e`
     * waited eight seconds at login behind `gb`, `bank` and `pro`, and was
     * written off 370 ms after the server ran it
     * (OCI `2026-12-23_02-15-04_rayzormajor.mudcap.jsonl`, t=18966).
     */
    // An echo on a prompt comes again as a block of its own, so the prompt is not read.
    const sentAt = block.type === 'status-line' ? null : this.sentEchoes.heard(block.text);
    const waiting = this.pending[0];
    if (sentAt !== null && waiting !== undefined && sentAt < waiting.at) {
      this.answeredAt = Date.now();
    }
    const slot = this.unmodelled;
    if (slot !== null && echoes(answeringAfter(block, null), slot.text)) {
      this.unmodelled = { ...slot, since: Date.now() };
    }
    this.answering = answeringAfter(block, this.answering);
  }

  /** Whether `command`, as echoed, is a portal's still waiting on its room. */
  private owesPortal(command: string): boolean {
    return this.pending.some((claim) => isPortalClaim(claim) && echoes(claim.command, command));
  }

  /** The realm finished with a portal's command and printed no room (`unseen`). */
  private portalAnswered({ command, outcome }: PortalAnswered): void {
    if (outcome === 'refused') {
      const go = this.owedGo;
      if (go !== null && echoes(go.claim.command, command)) this.dropGo(go);
      return;
    }
    const head = this.pending[0];
    if (head?.command == null || !isPortalClaim(head) || !echoes(head.command, command)) return;
    const moved = outcome === 'silent' && movementEffect(head.command) === 'teleports';
    const behind = this.pending[1];
    if (moved && behind?.kind === 'reread') {
      // An Enter or a look already sent behind a go that moved prints the
      // landing, so its room is the go's answer and nothing more is asked.
      this.pending.splice(1, 1);
      if (this.rereadFor?.claim === behind) this.rereadFor.claim = head;
      return;
    }
    this.unseen = head;
    this.unseenMoved = moved;
    if (moved) head.landed = true;
  }

  /** The typed `sys go` whose claim is still on the queue, or null. */
  private get owedGo(): TypedGo | null {
    if (this.go !== null && !this.pending.includes(this.go.claim)) this.go = null;
    return this.go;
  }

  /** Whether a typed `sys go` is still waiting on its room. */
  get goOwed(): boolean {
    return this.owedGo !== null;
  }

  /** A typed `sys go` the realm refused: its claim and its coordinates go, since no room is coming. */
  private dropGo(go: Pick<TypedGo, 'claim'>): void {
    const at = this.pending.indexOf(go.claim);
    if (at >= 0) this.pending.splice(at, 1);
    if (at === 0) this.answeredAt = Date.now();
    this.teleport = null;
    this.go = null;
  }

  /** The portal that landed with no room shown and no Enter asked for yet (`unseen`), or null. */
  get landedUnseen(): UnseenLanding | null {
    if (this.unseen === null || !this.pending.includes(this.unseen)) return null;
    return this.unseenMoved ? 'moved' : 'answered';
  }

  /** Where a `sys go` said it was going, consumed by the room that answers it. */
  takeTeleport(): { map: number; number: number } | null {
    const said = this.promised;
    this.teleport = null;
    return said;
  }

  /** What the last command named, in `mobKey` form. */
  get aimed(): string | null {
    return this.aimedAt;
  }

  /** `You are about to leave the realm`: a menu prompt arriving next is the exit. */
  askedToLeave(): void {
    this.leaving = true;
  }

  /** The realm called the exit off: a menu prompt now is not the way out. */
  stayed(): void {
    this.leaving = false;
  }

  /**
   * A menu prompt arrived in the realm. True only when leaving was asked for,
   * in which case the queue and the looks go with the realm — they were about
   * rooms the character will not see answered.
   */
  leftForMenu(): boolean {
    if (!this.leaving) return false;
    this.leaving = false;
    this.pending = [];
    this.looking = [];
    return true;
  }

  /**
   * The character died, so the next room is the temple and no command led there.
   *
   * A death is a **teleport with no destination in it**. The realm moves the
   * character to wherever it keeps the dead, and every unanswered expectation
   * in the queue is now about a room that will never arrive — the move that was
   * being walked, the look that was asked, the text exit the last command might
   * have been. Left standing, the temple's room block consumes the head of that
   * queue and is resolved against it.
   *
   * That is not hypothetical. It wrote `Learned: "nw" leads from Darkwood
   * Forest to Temple, Halls of the Dead` into a permanent per-character file —
   * a way through the realm that does not exist, offered to every future route
   * — and the walk then stopped saying only that it had ended up somewhere the
   * route did not expect.
   *
   * The same clearing as `forget`, minus the two slots a death does not touch:
   * `leaving` is a request the player made and dying does not withdraw it, and
   * `aimedAt` is read only by `Your command had no effect.`, which cannot
   * follow a death. Nor the echo (`answering`), which is the wire's.
   */
  died(): void {
    this.pending = [];
    this.teleport = null;
    this.looking = [];
    this.unmodelled = null;
    this.hinted = null;
    this.hintedTeleport = null;
    this.hintedCast = null;
  }

  /** A closed socket: whatever the walker was about to send, it will not. */
  dropHint(): void {
    this.hinted = null;
    this.hintedTeleport = null;
    this.hintedCast = null;
  }

  /** A new session, or the realm left: nothing sent is still waiting on anything. */
  forget(): void {
    this.pending = [];
    this.portalAnswer.forget();
    this.sentEchoes.forget();
    this.moveTimes.reset();
    this.reread = null;
    this.leaving = false;
    this.teleport = null;
    this.looking = [];
    this.unmodelled = null;
    this.hinted = null;
    this.hintedTeleport = null;
    this.hintedCast = null;
    this.aimedAt = null;
    this.typing = null;
    this.answering = null;
  }
}

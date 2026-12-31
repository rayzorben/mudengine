/**
 * What a session tells whoever holds it: the one contract between a
 * `SessionManager` and its host, beside both so a unit carved out of the
 * session can take a `Pick` of it without reaching up into the manager. Its
 * optional members are diagnostics by design. See `mudengine-session`.
 */
import type { GearTripProgress } from '../../shared/gearTrip';
import type { SellRunProgress } from '../../shared/sellRun';
import type { Intent, QueueRefusal } from '../automation/CommandQueue';
import type { StandDown } from '../automation/LoginAutomator';
import type { AliasFile } from './aliasAnswers';
import type { AutomationSnapshot } from '../../shared/automation';
import type { Block } from '../../shared/blocks';
import type { NoticeSink } from '../../shared/decisionSettings';
import type { CharacterState, RealmFamily as RealmWord } from '../../shared/character';
import type { ConfigSwitch } from '../../shared/config';
import type { RoomLook } from '../../shared/roomArt';
import type { KeyBindings } from '../../shared/keys';
import type { Find } from '../../shared/finds';
import type { Shelf } from '../../shared/shops';
import type { Loop, LoopProgress } from '../../shared/loops';
import type { PartyHold } from '../../shared/partyHold';
import type { PartyUpdate } from '../../shared/partyUpdate';
import type { RefusedLeg } from '../../shared/refusedLeg';
import type { Discovery } from '../../shared/memory';
import type { PlayerRegistry } from '../../shared/players';
import type { QuestRunProgress, QuestWatched, RoomAsk } from '../../shared/quests';
import type { CharacterIdentity, ResetSignal } from '../../shared/reset';
import type { TimedChunk } from '../../shared/stamps';
import type { CombatTally } from '../../shared/tally';
import type { ConnectionState, StreamLine, TelnetEvent } from '../../shared/types';
import type { RoomVerdict } from '../../shared/verdict';
import type { WalkProgress } from '../../shared/walk';
import type { WeeklyBook } from '../../shared/weeklies';
import type { RoomId, RoomReference } from '../../shared/world';

export interface SessionSink {
  /** What the console is shown, with where its rows' times go (`stampChunk` writes them in). */
  data(chunk: TimedChunk): void;
  /**
   * Raw payload bytes, Telnet framing removed and *not yet decoded*.
   *
   * The one record that can settle a disagreement about what the server
   * actually sent and in what order. `data` is already decoded and
   * quirk-adjusted, so an encoding fault or a reordering argued from it is
   * argued from the client's own interpretation rather than from the wire.
   */
  bytes?(payload: Buffer): void;
  /** One framed line of server output. See `LineTokenizer` for why this is not CRLF. */
  line(line: StreamLine): void;
  /**
   * One classified line. Facts only — see docs/legacy-assessment.md §6.
   * `collecting` is `LineAct.collecting`: the line belongs to a listing, so an
   * `unknown` here is a row the listing reads, not a line nothing read.
   */
  block(block: Block, collecting: boolean): void;
  /** Character and room state, republished only when it actually changed. */
  character(state: CharacterState): void;
  /**
   * What is known about the other players, whole, republished only when it
   * changed — and never with the character, whose status line it used to ride
   * on at a clone per record (`mudengine-session` › *The registry is its own push*).
   */
  players(registry: PlayerRegistry): void;
  state(state: ConnectionState): void;
  /**
   * The socket went and this client never asked it to.
   *
   * Separate from `state` because a `closed` phase cannot tell the two apart:
   * the player pressing Disconnect, the low-health hang-up, switching realms
   * and a dead link all arrive at that phase, and only this side knows which.
   * The alternative on offer was matching the notice's wording, and copy is
   * not a protocol.
   *
   * `why` is the reason dialling back would undo something somebody meant —
   * see `LoginAutomator.standDown` — or null when the connection was simply
   * lost. A lockout is the one reason that is dialled back, once the realm's
   * stated minutes have passed. `stalledLogin` says the client hung up on a
   * login that had stopped short of the realm (`LinkWatch`'s `HangUp`).
   *
   * **Required**, unlike the other diagnostics on this sink. It is the only
   * channel auto-reconnect has, and a second implementation that forgot it
   * would be a client that silently never dials a dropped character back —
   * with no compile error to say so. The reason it was optional ("nothing in a
   * test needs it") was answered by the test file, which implements it.
   */
  dropped(why: StandDown | null, stalledLogin: boolean): void;
  /**
   * `@relog` hung this character up (todo 118): dial the realm it left again
   * once the socket has closed, as Connect does. Required for `dropped`'s
   * reason: a host without it would hang up and never come back.
   */
  redial(): void;
  telnet(event: TelnetEvent): void;
  /**
   * An engine message to surface inline in the terminal, naming the decision
   * it reports where the client made one on its own, for the capture (todo 119).
   */
  notice: NoticeSink;
  /**
   * The decoded stream, whole — every byte the server sent, escape sequences
   * intact, before the feed decided what the terminal is shown. For the
   * capture and the session log, which are records of what happened rather
   * than of what was painted; `data` is what was painted.
   */
  decoded?(text: string): void;
  /**
   * Everything this character has learned about the realm, after learning
   * something new.
   *
   * The whole list rather than the one addition, for the same reason a `who`
   * listing replaces the roster: a window that missed a push would otherwise
   * hold a record with a hole in it and no way to notice.
   */
  learned?(discoveries: Discovery[]): void;
  /**
   * Everything a `search` has turned up in this realm, after one turned up
   * something. The whole list, for the reason `learned` sends the whole list.
   */
  finds?(finds: Find[]): void;
  /** Every counter's last `list` in this realm, after one was listed. The whole record. */
  shops?(shelves: Shelf[]): void;
  /**
   * The character in the realm may not be the character these records are
   * about. Reported, never acted on: see `ResetWatch`.
   */
  reset?(notice: {
    signals: ResetSignal[];
    before: CharacterIdentity;
    after: CharacterIdentity;
  }): void;
  /**
   * The rank each quest has been seen to reach from what the player typed.
   * The whole map, for the reason `learned` sends the whole record.
   */
  questSaid?(progress: QuestWatched): void;
  /** How a run of a quest's plan is going, on every change. See `QuestRunner`. */
  questRun?(progress: QuestRunProgress): void;
  /** The board and this character's weekly quests, whole, on every change. See `WeeklyWatch`. */
  weeklies?(book: WeeklyBook): void;
  /** How the gear trip is going, on every change. See `GearTrip`. */
  gearTrip?(progress: GearTripProgress | null): void;
  /** How the sell run is going, on every change. See `SellRun`. */
  sellRun?(progress: SellRunProgress | null): void;
  /** Whom the party is stopped for and why, on every change. See `PartyHoldReport`. */
  partyHold?(hold: PartyHold): void;
  /**
   * A command the client committed to the wire, reassembled from keystrokes.
   * One place does this, so a capture and the tracker cannot disagree.
   */
  command?(command: string, source: 'user' | 'automation'): void;
  /**
   * A command the queue refused to take, and why. The one place a
   * proposer's silence is explained: an intent that is never sent leaves no
   * line on the wire.
   */
  queueRefused?(intent: Intent, refusal: QueueRefusal): void;
  /** How a route walk is going, when one is running. */
  walk?(progress: WalkProgress): void;
  /**
   * A walk the player asked for was started toward this room: the recent
   * destinations the room searches and the console's menu offer (todo 28).
   *
   * A hook rather than a store, for the reason `memory` is an interface: this
   * is the session layer, and where the file goes belongs to whoever decided
   * where the files go. Absent in every test and in the anonymous case, where
   * walking somewhere and forgetting it is better than refusing to walk.
   */
  destination?(room: RoomId, name: string): void;
  /** Loop progress — where the loop is, for the HUD. */
  loop?(progress: LoopProgress): void;
  /** A loop's leg the plan refused, for the capture alone (`RefusedLeg`). */
  legRefused?(leg: RefusedLeg): void;
  /**
   * The decision trace: what automation queued, sent and decided.
   *
   * Coalesced by the caller rather than published per change — during a combat
   * burst the queue changes many times a second, and chrome must never be able
   * to pace the stream.
   */
  automation?(snapshot: AutomationSnapshot): void;
  /**
   * The room appraised — every monster's verdict and what clearing the room
   * is expected to cost — on change. The same `Verdict` auto-combat ranks on.
   */
  verdict?(appraisal: RoomVerdict): void;
  /**
   * What the things standing in this room can be asked, for this character as
   * it stands — on change, and keyed like the verdict. See `asksHere`.
   */
  asks?(offers: readonly RoomAsk[]): void;
  /** The Combat Stats card's baseline, on each reset and each record read; null when never reset. */
  statsBase?(base: CombatTally | null): void;
  /**
   * The realm named its own data — `[MAJORMUD]:`, `[PARADIGM]:` at its menu —
   * once per connection. A hook rather than a store, like `destination`: which
   * bundled world that word chooses for this address next time is written
   * down by whoever decided where the files go (`WorldBook`).
   */
  realmTold?(realm: RealmWord): void;
  /** The BBS menu's realm was chosen, by the name it printed (`RealmMenu`, todo 34): the host re-keys the realm. */
  realmChosen?(realm: string): void;
  /**
   * Flip one automation switch in this character's own file and read it back
   * before this returns: a route the player sent the character on with
   * automation off is walked now, not on the next reload (todo 03), and Run
   * it's write lands before the first room. Whether it was written.
   */
  switchAutomationNow?(name: ConfigSwitch, on: boolean): boolean;
  /** Takes a row off this character's supplies list on disk (`SupplyListWriter`). */
  dropSupply?(name: string): boolean;
  /** Always Update's hold for this character's party leader; null before the updater is built. */
  partyUpdate?(): PartyUpdate | null;
  /** The keys this character binds, its own over the options file's, for a macro's `{f2}` (todo 134). */
  keys?(): KeyBindings;
  /** This character's own file, where `alias` writes (todo 134). */
  aliasFile?(): AliasFile | null;
  /** The shipped loops, which `@loop` reaches after the character's own (todo 32). */
  loopShelf?(): readonly Loop[];
  /** The room a MegaMUD code names on this character's realm, or null (todo 144). */
  roomCoded?(code: string): RoomReference | null;
  /** Whether this install draws portraits (`art.enabled`); absent is no. */
  portraits?(): boolean;
  /** What the look at a room shown without its description asks first (todo 20261020-2015-01). */
  roomLook?: RoomLook;
}

/**
 * Looking for what the room does not print.
 *
 * The realm hides exits — 249 of the shipped realm's are `Hidden/Searchable`,
 * and `Router.edgePenalty` prices one at "costs the search" precisely
 * because the router expects somebody to spend it. `Walker` spends it
 * **reactively**: a step it planned through a hidden edge is refused, and it
 * answers with `search <direction>` and the step again. That covers the exits
 * the router already knew about.
 *
 * This is the other half: a bare `search`, once per room arrived in. A bare
 * search finds hidden items, coins and hiding players, never an exit; only
 * `search <direction>` reaches `HiddenExit.SearchExit` (GreaterMUD
 * `SearchCommand.cs`, `Player.TrySearch`; every `You found an exit` in the
 * 2026-10-12 Rayzor log follows a directional search). Each hidden item is
 * rolled against Perception, so a second search can find what the first missed.
 *
 * On a walk it goes ahead of the step (`beforeStep`, todo 120): the walker
 * sends the next step from the arrival itself, so a search offered from the
 * status line always found a move in flight and was dropped. It also goes
 * ahead of the walk's `sn`, because `TrySearch` ends in `BreakStealth`.
 *
 * ## What it will not do
 *
 * - **Search the same room twice.** A room the character stands in for ten
 *   minutes, a `look` reprinting it, a fight ending with a courtesy reprint —
 *   all leave the room the same room, and a search per status line would be
 *   the whole command budget. The room is keyed by where it *is* (`map/room`),
 *   or by the name plus the exits it printed, **and by the arrival it was read
 *   on**, which is what keeps a corridor of namesakes from reading as one room
 *   (`whereIsThis`). Re-entering a room searches it again, because the realm
 *   may have changed and because a lap is the natural unit of "try again".
 * - **Search in a fight.** A command spent mid-round is one the fight paid for,
 *   and nothing found by it can be used until the fight ends. The server says
 *   so outright — `You may not search while attacking!` — and says it *after*
 *   spending the command, so this is asked twice: once when the search is
 *   proposed, and again immediately before it goes out (`Intent.stillWanted`).
 *   The second ask is the one that matters, because a search proposed on
 *   arriving in a room is held behind the attack auto-combat proposed from the
 *   same status line and lands inside the fight that attack started (todo 13,
 *   2026-09-13). Dropped rather than held, so the next status line after the
 *   fight proposes it again — which is *do it after attacking*, arrived at
 *   without a second memory of having wanted to.
 * - **Search a room holding a monster auto-combat would open on**
 *   (`AutoCombat.quarry`, the walker's `holdAt`). Fighting is not yet true
 *   while the attack is unanswered: `festus` (2026-09-18) sent `search` 3ms
 *   behind `aa fierce orc fanatic`, released by the prompt closing the room
 *   its leader dragged it into, 65ms before `*Combat Engaged*`. The monster
 *   first, then the room — and a room whose monsters nobody will fight is
 *   searched as before.
 * - **Search while resting**, for `AutoLoot`'s reason and with the same date on
 *   it: whether `search` breaks a rest has never been asked of the wire, and
 *   refusing costs only a delay where being wrong costs the rest. `npm run
 *   probe:rest` is where to settle it.
 * - **Search a room it is only passing through blind.** A room the client
 *   cannot identify at all — no coordinates, no name — is one it cannot
 *   remember having searched, so searching it would be the per-status-line
 *   failure above wearing a different hat.
 * - **Search a room the character cannot see** (`seesNoRoom`: `very dark`,
 *   `pitch black`, or blind). The server answers such a search with the
 *   darkness line again: a walk down a dark corridor sent a `search` in every
 *   room and each was answered that way (the user's screenshot, 2026-12-21).
 *   Recorded once per arrival. A room printed again on the same arrival, as
 *   `AutoLight`'s look after a light is lit, is searched then.
 *
 * `probe` band and coalesced, like every other unasked look: the least urgent
 * thing in the client, below the walk it usually happens during and far below a
 * escape. Nothing here touches a socket.
 */
import type { CommandQueue } from './CommandQueue';
import { t } from '../app/i18n';
import { fightHere, type CharacterState, type FightSigns } from '../../shared/character';
import { answersBareSearch, refusesSearch, type Block } from '../../shared/blocks';
import type { SearchConfig } from '../../shared/config';
import type { NoticeSink } from '../../shared/decisionSettings';
import { tuning } from '../app/tuning';
import type { SessionModule } from './Module';
import { seesNoRoom } from '../../shared/walk';

/** What the session tells the search, asked at the proposal and again at the send. */
export interface SearchEvents {
  /**
   * The character as it is *now*, for the ask made at the send.
   *
   * The state handed to `onCharacter` is the state the proposal was made
   * against, and the whole point of the second ask is that it is no longer
   * true. `Walker` takes its own `stateNow` for the same reason.
   */
  stateNow(): CharacterState;
  /** `AutoCombat.quarry` and a monster's recent blow, for `fightHere` (`FightSigns`). */
  signs: FightSigns;
  /**
   * Whether a move is outstanding (`CharacterTracker.pendingMoves`). The
   * server runs typed-ahead moves before anything sent now, so a search sent
   * while one waits lands in the room the moves end in (todo 88).
   */
  moveInFlight(): boolean;
  /** A timed spell's walk or a run: nothing but the move goes out. */
  standsDown(state: CharacterState): boolean;
  /**
   * Whether the room read asked after a kill is unanswered (`AutoLoot.floorReadOwed`).
   * The server answers in order, so that read's room name arrives ahead of a
   * search sent behind it and `Classifier.answerSearch` disarms on it: the
   * search's own listing then read as an open floor and the walk waited out
   * `tuning.search.answerMs` after every kill (Festus on OCI, 2026-11-27).
   */
  floorReadOwed(): boolean;
  /** Said and recorded: the walk waits on a sent search, and the wait that ran out. */
  notice?: NoticeSink;
}

/**
 * How this client addresses the room it is standing in, for the purpose of
 * remembering that it has looked here.
 *
 * Coordinates where the realm has settled them, because that is the one exact
 * statement of position; otherwise the name with the exits the server printed,
 * which is the same pair `resolve.ts` uses to tell one Sewer Tunnel from
 * another and is a great deal better than the name alone in a realm with 293
 * of them. Null when neither is known, and a null room is never searched.
 *
 * **And the arrival it was read on, because neither address is unique.** A
 * name and a set of exits is an address a maze repeats on purpose: three
 * rooms called `Secret Passage` printing `east, west` in a row (bearfather,
 * 2026-09-17) are one address, the first was searched, and the client then
 * believed it had already looked in the two it walked into afterwards — the
 * reported *it is skipping search in some rooms*. Coordinates repeat for the
 * honest reason instead: walking out and back in is the lap this feature
 * searches again on, and that used to work only because the room in between
 * happened to be addressed differently.
 *
 * `Room.arrival` is what separates the two questions. It moves when the
 * character arrives somewhere and not when the room is merely printed again,
 * so a `look`, a courtesy reprint after a fight and the idle Enter all leave
 * the address alone — which is the whole of what this key was guarding
 * against — while every step taken makes a new one.
 */
function whereIsThis(state: CharacterState): string | null {
  const { map, number, name, exits, arrival } = state.room;
  if (map !== null && number !== null) return `${arrival}@${map}/${number}`;
  if (name === null) return null;
  return `${arrival}@${name}|${exits.map((exit) => exit.direction).join(',')}`;
}

const KEY = 'search:';

export class AutoSearch implements SessionModule {
  /** The room last searched, as `whereIsThis` addresses it. */
  private room: string | null = null;
  /** How many searches have gone out for that room. */
  private tries = 0;
  /** When the wait for the last search's answer lapses, or 0 once it has been answered. */
  private answerBy = 0;
  /** The room a search was last recorded as not sent in for want of sight. */
  private unseenRoom: string | null = null;

  constructor(
    private config: SearchConfig,
    private enabled: boolean,
    private readonly queue: CommandQueue,
    private readonly events: SearchEvents
  ) {}

  /** A fight running here, one auto-combat is about to open, or a monster here still swinging. */
  private fightHere(state: CharacterState): boolean {
    return fightHere(state, this.events.signs, Date.now());
  }

  /**
   * Whether a search sent now would be about `here`: no fight, no move the
   * server has still to run, no room read still owed, and the character still
   * standing on the arrival it was proposed for. Six typed `e` put six moves
   * in the server's input before the first room printed, and a search proposed
   * on that room ran after all six (todo 88).
   */
  private searchesHere(here: string): boolean {
    const now = this.events.stateNow();
    return (
      !this.fightHere(now) &&
      !seesNoRoom(now) &&
      !this.events.moveInFlight() &&
      !this.events.floorReadOwed() &&
      whereIsThis(now) === here
    );
  }

  configure(config: SearchConfig, enabled: boolean): void {
    this.config = config;
    this.enabled = enabled;
  }

  /**
   * A new session or a closed socket. Forgetting is right rather than merely
   * safe: the character comes back somewhere, and a room remembered across the
   * gap would be one this character never searched in this life.
   */
  reset(): void {
    this.room = null;
    this.tries = 0;
    this.answerBy = 0;
    this.unseenRoom = null;
  }

  /**
   * Whether a search is queued or sent and its answer has not come. The walk
   * stands still for it: a search lists a floor after the step has gone, and
   * the `get` it earns then ran in the next room (`You don't see spade here.`,
   * the user's log 2026-11-26, `search` and `e` sent in the same second).
   * The answer is a bare search's (`answersBareSearch`) or the server's
   * refusal to look (`refusesSearch`); `tuning.search.answerMs` covers a
   * refusal with no pattern (`You may not search while attacking!`), and is
   * said when it runs out.
   */
  get inFlight(): boolean {
    if (this.queue.queued((intent) => intent.coalesceKey?.startsWith(KEY) === true)) return true;
    if (this.answerBy === 0) return false;
    if (Date.now() < this.answerBy) return true;
    this.answerBy = 0;
    this.events.notice?.(t('automation.search.unanswered'), 'search');
    return false;
  }

  /** The block, and the batch a wrapped listing arrives as: its lines alone are `unknown`. */
  onBlock(block: Block, batch?: Block | null): void {
    if ([block, batch].some((read) => read && (answersBareSearch(read) || refusesSearch(read))))
      this.answerBy = 0;
  }

  onCharacter(state: CharacterState): void {
    const here = this.wanted(state);
    if (here === null) return;
    // A search sent now would run in the room the typed moves end in.
    if (this.events.moveInFlight()) return;
    this.offer(here, 'probe');
  }

  /**
   * The claim clock wrote off the moves a search was waiting behind. Nothing
   * about the character changes when it does, so no status line follows and
   * `onCharacter` is not asked: rayzormajor stood unsearched in Small Alleyway
   * from the write-off at 18:33:56 until the player pressed Enter at 18:34:30
   * (2026-11-28).
   */
  movesSettled(): void {
    this.onCharacter(this.events.stateNow());
  }

  /**
   * A walk is about to step out of this room: the search goes first, in the
   * step's band, so the server runs it here and before the walk's `sn` (todo
   * 120). Same intent and key as the status line's, so the two are one search.
   */
  beforeStep(state: CharacterState): void {
    const here = this.wanted(state);
    if (here !== null) this.offer(here, 'movement');
  }

  /**
   * This room's address when a search is wanted in it now, else null. Moves
   * the budget to a new room as it asks.
   */
  private wanted(state: CharacterState): string | null {
    if (state.phase !== 'in-game') return null;
    const here = whereIsThis(state);
    if (here === null) return null;

    // A different room is a fresh budget, whether or not the switch is on —
    // otherwise turning it on mid-corridor would find a spent counter.
    if (here !== this.room) {
      this.room = here;
      this.tries = 0;
    }

    // Both gates: the master switch, and this feature's own.
    if (!this.enabled || !this.config.enabled) return null;
    // Unmeasured rather than settled, like `AutoLoot`: waiting costs the wait.
    if (state.vitals.resting || state.vitals.meditating) return null;
    // On the ground the server refuses every command; `movesSettled` asks outside that stand-down.
    if (state.mortallyWounded) return null;
    // The server answers with the darkness line; a light's reprint asks again on this arrival.
    if (seesNoRoom(state)) {
      if (this.unseenRoom !== here)
        this.events.notice?.(t('automation.search.unseen'), 'search-unseen');
      this.unseenRoom = here;
      return null;
    }
    /*
     * **One reading of *fighting*, used here and at the send.** This asked
     * `state.inCombat`, which is the server's flag alone; `fightIsRunning` is
     * this codebase's own definition everywhere a walk, a rest or a retreat
     * asks the question — the flag, something recorded swinging, or a target.
     * Two spellings of one gate agree exactly until one of them is edited, and
     * the send-time ask below has to be the same question as this one or the
     * pair would disagree about the round between a kill and the next swing.
     */
    if (this.fightHere(state)) return null;
    if (this.events.standsDown(state)) return null;
    // The statline that closes the read's room proposes the search again.
    if (this.events.floorReadOwed()) return null;
    return this.tries < this.config.tries ? here : null;
  }

  private offer(here: string, priority: 'probe' | 'movement'): void {
    this.queue.enqueue({
      /*
       * Bare, and deliberately not `search <direction>`.
       *
       * The walker's rung names a direction because it is answering a refusal
       * about one particular edge. Here nothing has been refused and no
       * direction is suspected — the question is *what is in this room that
       * was not printed* — and asking it once per direction would be ten
       * commands a room.
       */
      command: 'search',
      priority,
      /*
       * Per room, so the several status lines one arrival produces cannot
       * queue several searches. By intent and never by command text: two
       * searches in two rooms are two different intents that happen to spell
       * the same word, which is the distinction the queue exists to make.
       */
      coalesceKey: `${KEY}${here}`,
      expiresAt: Date.now() + tuning().search.expiresMs,
      /*
       * The fight that started, or the move typed, between the proposal and
       * the send. Dropped rather than held: the next status line proposes it
       * again, and the budget below is spent on what actually went out.
       */
      stillWanted: () => this.searchesHere(here),
      /*
       * **Counted at the send, never at the proposal.** A search the guard
       * above dropped never reached the server, and charging it to the room's
       * budget would mean a room entered during a fight was never searched at
       * all. Coalescing is what stops a second proposal queueing beside the
       * first while it waits: one intent per room, whatever the status lines do.
       */
      onSent: () => {
        this.tries += 1;
        this.answerBy = Date.now() + tuning().search.answerMs;
      },
      reason: t('automation.search.reason'),
      decision: 'search'
    });
  }
}

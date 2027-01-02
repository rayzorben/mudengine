/**
 * Line → block.
 *
 * The rule from docs/legacy-assessment.md §5 that shapes everything here:
 * **grammar first, colour second.** Every test is against plain text; ANSI is
 * read only to adjust a confidence score. `megamind-client` decided a line was
 * a room title because its span was bright cyan, exits because green, entities
 * because magenta — which breaks on any server with a different scheme, and on
 * every theme a colour-blind player would choose.
 */
import type { CoinReader } from '../../shared/coins';
import { domainOf, type Block, type BlockType } from '../../shared/blocks';
import { commandOf } from '../../shared/commands';
import {
  answersTo,
  monsterLeading,
  nameAtEnd,
  nameInMessage,
  nameLeading,
  type NameSources
} from '../../shared/mobs';
import { abilityAsked } from '../../shared/castUntil';
import {
  ABILITY_ROW,
  BATCH_RULES,
  RULES,
  STATUS_LINE,
  STATUS_LINE_START,
  type BatchRule,
  type Rule
} from './patterns';
import { keptByText } from '../../shared/keptByParts';
import type { LineTerminator, StreamLine } from '../../shared/types';
import type { SpellMessageHit } from '../../shared/spell-messages';
import type { ActionHit } from '../../shared/actions';
import { nameFills, type MessageHit } from '../../shared/messages';
import { mobKey } from '../../shared/world';
import { tuning } from '../app/tuning';
import { Receipts } from './receipts';
import { moveOfMessage, type MoveReading } from './moveMessage';
import { spellDamageOf } from './spellDamage';

/*
 * The patterns the per-line path evaluates, compiled once.
 *
 * A regex literal inside a function is compiled once by the engine but
 * *allocated* on every evaluation; measured 2026-09-04 (todo 01), an inline
 * literal `.test` costs about twice a hoisted one (60ns against 32ns) and a
 * `new RegExp` per call nine times (287ns). These run on every line the
 * server prints — `foregroundCodes` on all of them, `looksLikeRoomName` on
 * every line no other rule claimed — so they live here. A pattern evaluated
 * only inside a matched block's branch stays where it reads best.
 */
const SGR = /\x1B\[([0-9;]*)m/g;
const SPACES = /\s+/;
const ANY_SPACE = /\s/;
const WORD_EDGE = /^[^A-Za-z0-9&]+|[^A-Za-z0-9.&]+$/g;
const TITLE_START = /^[A-Z0-9&]/;
const SENTENCE_MARKS = /[!?;:]/;
const TWO_COLUMN_GAPS = /(?:\S\s{2,}\S.*){2}/;
const PROSE_STOP = /(?<=[A-Za-z]{5})\.(?=\s|$)/;
const SENTENCE_END = /[.!?"')\]]$/;
const PRONOUN_LED = /^(You|He|She|It|They|We|I)\b/;
const CAPITALISED_FIRST_WORD = /^([A-Z][\w'-]*)\s/;
/*
 * The capitalised words that lead a sentence and are never a name by grammar:
 * the articles, and `Your`, which leads this character's own spell lines
 * (`Your hands glow with a divine light as you point a finger at <target>!`,
 * searing light on Paradigm, 8,796 times in Rayzor's session of 2026-11-28,
 * each one putting a player called `Your` in the room).
 */
const NOT_A_NAME = /^(?:The|A|An|Your)$/;
/** A message template whose first word, past the server's article, is a fill. */
const LEADS_WITH_FILL = /^(?:(?:the|an?) )?%/i;
const GRAMMAR_TARGET = /^(?:critically )?\w+ (?:the )?(?<target>[A-Za-z][\w' -]*)$/;
const POSSESSIVE_LED = /^(?:a|an|your|his|her|its|their) /i;
/**
 * The weapon after the victim: `The mummy smashes Towser with its arm`,
 * `The greater hellion kicks Steel with a clawed foot` (captures/).
 */
const WEAPON_CLAUSE = / with (?:its|his|her|their|a|an) [^]+$/;
/**
 * A second verb after the victim: `Quickling lord circles around behind Rayzor
 * and backstabs` (the user's wire, 2026-12-28), and off the server's message
 * table `leaps on %s and chomps him` (33), `charges at %s and skewers` (976),
 * `picks up %s and slams them on the ground` (3333).
 */
const SECOND_VERB_CLAUSE = / and [a-z]+s(?: (?:him|her|it|them)(?: [a-z ]+)?)?$/;
const CONNECTIVE = / (?:at|with|upon|on|into|through|from|and) /i;

/** SGR foreground codes present in a raw line, in order of appearance. */
export function foregroundCodes(raw: string): number[] {
  const codes: number[] = [];
  for (const match of raw.matchAll(SGR)) {
    for (const part of (match[1] ?? '').split(';')) {
      const value = Number.parseInt(part, 10);
      if (value >= 30 && value <= 37) codes.push(value);
      if (value >= 90 && value <= 97) codes.push(value - 60);
    }
  }
  return codes;
}

/**
 * Guards the loosest rule in the table.
 *
 * A room name has no marker — it is a title-cased phrase on its own line — so
 * without a plausibility check it swallows any short capitalised sentence the
 * game prints. Requiring the absence of sentence punctuation and a sane length
 * is what keeps `You gain 5 experience` and prose out.
 */
/**
 * Words a room name may leave in lower case.
 *
 * Title case is what separates a name from prose, and these are the words a
 * title legitimately does not capitalise.
 */
const TITLE_CONNECTORS = new Set([
  'of',
  'the',
  'a',
  'an',
  'and',
  'at',
  'by',
  'for',
  'in',
  'on',
  'to',
  'with',
  'from',
  'into',
  'under',
  'over',
  '&'
]);

/**
 * Title case, allowing the small words a title leaves alone.
 *
 * This is the discriminator that does the real work. `The city wall is to the
 * north` and `The Silver River` are the same shape to every other test in this
 * function; only capitalisation tells them apart, and it tells them apart
 * reliably because the game titles its rooms and writes its prose in sentences.
 */
function titleCased(text: string): boolean {
  for (const [index, raw] of text.split(SPACES).entries()) {
    const word = raw.replace(WORD_EDGE, '');
    if (word === '') continue;
    if (TITLE_START.test(word)) continue;
    if (index > 0 && TITLE_CONNECTORS.has(word.toLowerCase())) continue;
    return false;
  }
  return true;
}

/** Whether a line is as long as a room name can be; asked of a realm spelling too. */
function fitsNameLength(text: string): boolean {
  const { roomNameMinChars, roomNameMaxChars } = tuning().parse;
  return text.length >= roomNameMinChars && text.length <= roomNameMaxChars;
}

/**
 * Whether a line that matched the room-name shape is plausibly a room name.
 *
 * Measured against the 3,789 distinct room names in the shipped realm data and
 * against the lines a live walk actually produces (`npm run probe:room`). The
 * previous rule — reject anything containing a full stop, and reject anything
 * beginning `The`, `A` or `An` — turned away **6.5% of every room in the game**,
 * including every street corner (`Intersection of Guild St. & River St.`) and
 * every room beginning `The`. This accepts 99.0% of them and adds no false
 * positive on that corpus.
 *
 * Losing a name is not cosmetic: the room block completes with nothing to look
 * up, so the client stops knowing where it is standing.
 */
export function looksLikeRoomName(text: string): boolean {
  if (!fitsNameLength(text)) return false;
  // Sentence punctuation a title never carries.
  if (SENTENCE_MARKS.test(text)) return false;
  /*
   * Two runs of spaces inside the line are *columns*, not a name. `Item
   * Quantity    Price` — the heading over a shop's stock — is title-cased and
   * unpunctuated and used to become the room, with every row under it read
   * as its description. Two rather than one, measured: four of the 3,790
   * names in the shipped realm carry a single doubled space (`Crumbling
   * Catacombs, West Stairwell`), and none carries two.
   */
  if (TWO_COLUMN_GAPS.test(text)) return false;
  /*
   * A full stop is allowed only where it abbreviates. `St.` and `Rd.` end a
   * short token; a sentence's full stop follows a whole word, so a stop after
   * five or more letters is prose.
   */
  if (PROSE_STOP.test(text)) return false;
  // Pronoun-led lines are prose, not titles. "You" is by far the commonest.
  // `The`, `A` and `An` are *not* here: they begin plenty of real rooms, and
  // title case already separates `The Silver River` from `The city wall is...`.
  if (PRONOUN_LED.test(text)) return false;
  return titleCased(text);
}

/**
 * Whether this line opens a listing whose lines can look like room names.
 *
 * The companion to `BatchRule.tailsLookLikeRooms`, for the one line that rule
 * cannot cover: a batch's header is classified before it is fed to the
 * collector, so while the header is being read there is no open batch to ask.
 * `abil` is the case — `Race` on a line of its own — and the columnar `who`
 * and the spellbook are covered for free.
 */
function opensRoomLikeListing(text: string): boolean {
  return BATCH_RULES.some((rule) => rule.tailsLookLikeRooms === true && rule.header.test(text));
}

/** The listing whose header this line is, as the batch collector opens one. */
export function listingOpenedBy(text: string): BatchRule | undefined {
  return BATCH_RULES.find((rule) => rule.header.test(text));
}

/**
 * What the server printed after the prompt, on the same framed line.
 *
 * `LineTokenizer` frames on the status line's own `ESC[79D ESC[K` repaint, so
 * a line begins at a repaint and ends at the next one. The server does not
 * always put a repaint between the prompt it just painted and the sentence it
 * then wants to say — `You withdrew 20000 copper farthings.` arrives glued to
 * the prompt, where `You deposit 20000 copper farthings.` gets a repaint of
 * its own and a line to itself. `STATUS_LINE` has no end anchor, so
 * `status-line` claimed the whole line and the sentence was unreadable by any
 * rule, which is what kept the withdrawal unparsed for three phases.
 *
 * **Measured before it was written, over the 218 posted captures and every
 * session this client has recorded** (125,306 status lines): 8,608 carry a
 * tail, 2,167 of them distinct. On this client's own wire the split is stark —
 * 3,159 tails, of which 3,064 are the echo of a command it had just sent, and
 * the 95 that are not are the server talking: `You withdrew …`, `Your command
 * had no effect.`, `Item # not found!`, `Quiet mode set`, the `Current
 * Adventurers` heading of a `who`. In the posted captures, where the poster's
 * own client did the framing, a room name follows the prompt routinely
 * (`Crimson Passage`, 29 times) — which is the client losing its position, the
 * failure `looksLikeRoomName` exists to prevent, happening one layer earlier.
 *
 * Returned **verbatim**, leading whitespace and all. A rule that tolerates
 * indentation says so with `^\s*` already; trimming here would invent a shape
 * the server did not send and would let anchored rules match text that was not
 * at the start of anything.
 */
export function tailAfterPrompt(text: string): string | null {
  const match = STATUS_LINE.exec(text);
  if (!match) return null;
  const tail = text.slice(match.index + match[0].length);
  return tail.trim().length === 0 ? null : tail;
}

export interface BatchBlock extends Block {
  /** Rows for an `array` batch, or merged groups for an `object` batch. */
  rows: Array<Record<string, string>>;
}

/**
 * Stateful across lines, because multi-line blocks exist. One instance per
 * session; `reset()` between connections.
 */
/** The frame a monster's spell at another player is read by, which `asAimedSpell` refines. */
const AIMED_SPELL_SHAPED: ReadonlySet<BlockType> = new Set<BlockType>(['player-misses']);

/**
 * The miss frames and `unknown`: read by a line's shape alone, so a table that
 * holds the whole sentence outranks them. See `asSpellMessage` and `asAction`.
 */
const READ_BY_SHAPE: ReadonlySet<BlockType> = new Set<BlockType>([
  'unknown',
  'user-misses',
  'mob-misses',
  'player-misses'
]);

/**
 * The rules that read somebody talking, tried before every other rule (see
 * `matchLine`) and left uncoined (`coinText`). `command-not-understood` is a
 * `You say` too, and goes with them so its guard still runs ahead of
 * `conversation-local`.
 */
const TALK_RULES = RULES.filter(
  (rule) => domainOf(rule.type) === 'conversation' || rule.type === 'command-not-understood'
);
/** Everything else, in the table's order. */
const GAME_RULES = RULES.filter((rule) => !TALK_RULES.includes(rule));

const NO_RULES: readonly Rule[] = [];

/**
 * The rules of `rules` whose pattern reads a text, in the table's order, kept
 * per text. Which of them wins is still decided per line (`firstMatch`): a
 * pattern reads a text or does not whatever the classifier holds, and the
 * guards are what move. Of 167,991 lines in 96 minutes of Festus 7,060 texts
 * were different (2026-12-15), and each line tried 57 patterns. One table
 * for every character, since a rule reads a text the same for each.
 */
function readersOf(rules: readonly Rule[]): (text: string) => readonly Rule[] {
  return keptByText(
    () => tuning().parse.textsKept,
    (text) => {
      const found = rules.filter((rule) => rule.pattern.test(text));
      return found.length === 0 ? NO_RULES : found;
    }
  );
}
const TALK_READERS = readersOf(TALK_RULES);
const GAME_READERS = readersOf(GAME_RULES);

/**
 * Whether a line of this type is somebody's quoted words, a player's or a
 * monster's: left uncoined (`coinText`) and never part of a listing
 * (`feedBatch`). A monster's shout is spoken and is on no channel.
 */
function spokenAloud(type: BlockType): boolean {
  return domainOf(type) === 'conversation' || type === 'mob-shouts';
}
/** The talk rules and the monster's shout. */
const SPOKEN_RULES = RULES.filter((rule) => TALK_RULES.includes(rule) || spokenAloud(rule.type));

export class Classifier {
  private batch: {
    rule: BatchRule;
    lines: string[];
    /** The lines with text in them, which `maxLines` counts. */
    written: number;
    startedAt: number;
    seq: number;
    /** How the most recent line of the batch ended — see `build`. */
    terminator: LineTerminator;
    /** What the header line itself captured — see `feedBatch`. */
    head: Record<string, string>;
  } | null = null;
  /**
   * The last command sent, whoever sent it.
   *
   * Two lines in this server's output can only be understood next to it: the
   * echo of the command itself, and `You say "<command>"` when the command was
   * not recognised. Both are otherwise indistinguishable from ordinary output —
   * a player typing `Rest` echoes a line that matches `room-name` exactly.
   */
  private lastCommand = '';
  /**
   * Every command sent and not yet seen echoed back, oldest first.
   *
   * **`lastCommand` above cannot serve for this, and that was a real defect
   * rather than a tidying opportunity.** The server echoes what it is given,
   * in order, and does not wait for one command to be answered before echoing
   * the next — a burst comes back as a run of bare lines, one per command:
   *
   *     [HP=120/MA=15]:rm
   *     aa big cave worm
   *     st
   *     i
   *
   * With one slot, only the **last** command of a burst could ever equal
   * `lastCommand`. Every other echo fell through to the rule table and was
   * typed as though the game had said it. Pasting a transcript into the
   * console therefore had the client read its own paste as the game: it
   * completed rooms out of the pasted room blocks and **learned an edge**
   * between two rooms the character had never walked between, which is a
   * permanent per-character file.
   *
   * This is the third time this codebase has met the same shape — the room
   * expectations and the look-target queue are both queues for the identical
   * reason, stated in each: *they go out faster than they are answered.* An
   * echo is no different, and the slot was written when a command was
   * something a person typed one at a time.
   *
   * Matched from the head and spliced rather than only compared against it, so
   * one echo the server never sent back cannot stall every echo behind it.
   * Bounded by `tuning.parse.maxPendingEchoes`.
   */
  private pendingEchoes: string[] = [];
  /** What this character said, bound to the receipt confirming it (`receipts.ts`). */
  private readonly receipts = new Receipts();
  /**
   * The command the previous line with any text on it echoed, or null when
   * that line was anything else. A line straight after an echo is that
   * command's answer, which is what tells a stun's fumble from its landing
   * (`asSpellMessage`).
   */
  private echoed: string | null = null;
  /** Whether an empty line has followed `echoed`, with nothing else since. */
  private blankAnswer = false;
  /**
   * A bare `search` is out and its answer has not arrived.
   *
   * The server prints `You notice … here.` for a look *and* for a search, so
   * nothing in the line says which — and the two are different facts, because
   * what a search turns up stays concealed and its coins refuse a bare `get`
   * (see `room-hidden-items`). The only discriminator is the command, which
   * makes this the same shape as the receipt queue (`receipts.ts`) and for the
   * same reason.
   *
   * **Bare only.** `search <direction>` is a different question with its own
   * answers (`You found an exit to the east!`), and `Walker` sends one at every
   * `Hidden/Searchable` edge it is refused by — so arming on those would have
   * the next room's floor listing read as a discovery.
   *
   * Cleared by the first answer of either kind, never by a timer and never by
   * an intervening command: the server answers in order, so a `search` with an
   * `n` sent behind it is still answered first.
   */
  private searching = false;
  /**
   * True between a room name and the first line that is anything else.
   *
   * The description has no marker: it is simply the prose printed under the
   * name. Recognising it needs one line of memory, which is the same reason
   * the batch collector lives here — and it belongs here rather than in the
   * tracker, because blocks are the fact stream everything else reads. A room
   * description that only the tracker can see is not a fact anyone else can
   * subscribe to.
   */
  private inDescription = false;

  /**
   * Whether the description's last line stopped inside a sentence. The server
   * folds the prose with a real CRLF, so the line after one is the rest of
   * that sentence whatever it looks like: Arlysia, City Entrance (17/2295)
   * ends `To the north and south of you is` + `Seaside Way. `, and that last
   * line was read as a room the client could not find, on every visit
   * (issue 36).
   */
  private sentenceOpen = false;

  /**
   * Where the monster in a combat or arrival line gets its name.
   *
   * Three patterns in the table capture the whole run of words between `The`
   * and the end of the frame, because nothing in the grammar says where the
   * name stops and the realm's own attack text starts — see the note beside
   * `mob-hits` in `patterns.ts`. Splitting it needs two things this module
   * deliberately does not hold: what the room is known to contain, and the
   * realm's monster table.
   *
   * So it is injected, in the shape every other realm-data consumer here takes
   * (`classifyOccupant` does the same): a lookup, not a graph. A classifier
   * with none — the anonymous session, every unit test that does not pass one —
   * still produces the block, and simply leaves `attacker` out. That is the
   * honest degradation: everything downstream already treats a missing name as
   * "a blow landed and nothing knows what threw it".
   */
  constructor(
    private readonly names?: NameSources,
    /**
     * What a whole line means as a spell message — the realm's own sentence
     * for an effect landing or ending, from `resources/world/spell-messages.csv`
     * and what the wire has taught. A lookup rather than the table, as `names`
     * is, because what has been learned changes while the session runs.
     */
    private readonly spells?: (text: string) => SpellMessageHit | null,
    /**
     * Every monster a whole line is the death sentence of: what this realm's
     * wire has taught first, then the server's own table
     * (`src/shared/death-messages.ts`), which shares one sentence between
     * monsters often enough that the answer is a list. Empty where the line
     * is nobody's. A lookup for the reason `spells` is.
     */
    private readonly deaths?: (text: string) => readonly string[],
    /**
     * What a whole line means as an emote — the server's action table
     * (`src/shared/actions.ts`), fitted as templates. A lookup so a test can
     * hand in three rows and a session the shipped sixty-four.
     */
    private readonly actions?: (text: string) => ActionHit | null,
    /**
     * The server's own message table fitted whole (`src/shared/messages.ts`):
     * what a spell prints to its caster, its target and the room, and every
     * other sentence the realm composes from a row rather than in code. Last
     * of the lookups and open to `unknown` only, so it fills what no frame and
     * no other table read (todo 109).
     */
    private readonly messages?: (text: string) => MessageHit | null,
    /**
     * Whether a message row is one a confusing spell prints on a fumble —
     * `ConfuseMsg`'s targets across this realm's spells (todo 05). The row
     * is what makes `You retch uncontrollably!` a thrown-away command rather
     * than a line the table merely explains.
     */
    private readonly fumbles?: (row: number) => boolean,
    /**
     * The realm's renamed coins read back to the stock names before a line is
     * matched (`coinReader`, todo 830), so every coin rule reads them as it
     * reads the stock ones. The terminal is shown the line as it came.
     */
    private readonly coins?: () => CoinReader,
    /**
     * Whether the realm's row for a spell, by the name a cast prints, heals
     * (todo 20261018-1314-01): `Eagle casts greater healing on you!` prints no
     * amount, so only the row can say the cast was a heal.
     */
    private readonly heals?: (spell: string) => boolean,
    /** The realm's name for a spell by its number, which a monster's aimed spell line prints. */
    private readonly spellName?: (id: number) => string | undefined,
    /**
     * Whether the realm has a room spelled exactly as this line, for the names
     * `looksLikeRoomName` turns away for their case: Paradigm's 13/206 prints
     * `Jungle trail`, and read as no name the walk lost the room on every visit
     * (festus log, 2026-11-12). Exact spelling, so prose never qualifies by
     * sharing a namesake's letters.
     */
    private readonly spelledAsRoom?: (text: string) => boolean
  ) {}

  /**
   * The line with the realm's renamed coins read as the stock ones (todo 830),
   * except where somebody is talking: a coin named in speech is the speaker's
   * word, and the talk card shows it as said.
   */
  private coinText(plain: string): string {
    const coined = this.coins?.().toStock(plain) ?? plain;
    if (coined === plain || SPOKEN_RULES.some((rule) => rule.pattern.test(plain))) return plain;
    return coined;
  }

  /** The type of the listing being collected, or null between listings. */
  get batchType(): BlockType | null {
    return this.batch?.rule.type ?? null;
  }

  /** Records an outbound command. Not cleared on use: two lines may need it. */
  observeCommand(command: string): void {
    this.lastCommand = command.trim();
    /*
     * And onto the queue, which is what the echo check actually reads. An
     * empty command is a bare Enter: it echoes nothing, so queueing it would
     * put a value in the queue that no line can ever match and push a real one
     * out of the back.
     */
    if (this.lastCommand.length > 0) {
      this.pendingEchoes.push(this.lastCommand);
      if (this.pendingEchoes.length > tuning().parse.maxPendingEchoes) {
        this.pendingEchoes.shift();
      }
    }
    this.receipts.sent(this.lastCommand);

    // A bare `search`, in any of the realm's four spellings for it.
    if (commandOf(this.lastCommand) === 'Search' && !ANY_SPACE.test(this.lastCommand)) {
      this.searching = true;
    }
  }

  /**
   * Classifies one line.
   *
   * Returns the single-line block, plus a batch block on the line that
   * completes one. A batch does not suppress single-line classification: the
   * lines of a stat sheet are still individually meaningful.
   *
   * And plus the blocks the server printed **after** the prompt on the same
   * framed line — see `tailAfterPrompt`. That is one framed line carrying
   * several facts, so it produces several blocks with the same `seq`, in the
   * order the server wrote them: the prompt first, then its tail.
   *
   * The tail is peeled repeatedly, because a prompt's tail can be another
   * prompt: `[HP=191]:[HP=188]:You surprise smash Rend for 86 damage!` occurs
   * in the corpus (138 such lines, some with three prompts), and the two
   * prompts carry *different* health — so stopping at one would either lose
   * the blow or lose the newer reading of the bar it changed.
   */
  classify(line: StreamLine): { block: Block; batch?: BatchBlock; tails?: Block[] } {
    const text = this.coinText(line.plain);
    const block = this.classifyLine(line, text);
    let batch = this.feedBatch(line, text, block.type);

    /*
     * Each segment goes through the whole of `classifyLine` rather than a
     * subset: it is an ordinary line that happens to have arrived late, and it
     * needs the echo check, the description state and the batch collector
     * exactly as a line of its own would. The feeds are ordered left to right
     * because the prompt is a batch *terminator* — a listing still open when
     * this line arrives has to be closed by the prompt before what follows is
     * offered as the header of the next one. At most one batch can complete on
     * one line: completing needs an open batch, and only one is ever open.
     */
    const tails: Block[] = [];
    let rest = block.type === 'status-line' ? tailAfterPrompt(text) : null;
    while (rest !== null) {
      const next = this.classifyLine(line, rest);
      const found = this.feedBatch(line, rest, next.type);
      batch ??= found;
      tails.push(next);
      // `tailAfterPrompt` always returns a strictly shorter string, so this
      // terminates on any input.
      rest = next.type === 'status-line' ? tailAfterPrompt(rest) : null;
    }

    /*
     * A wrapped floor listing answering a `search` is the same retype
     * `answerSearch` gives the single-line one. The per-line blocks of a
     * record are `unknown`, so the slot is still armed when the record
     * closes; consumed here, where the listing actually is.
     */
    if (batch?.type === 'room-items' && this.searching) {
      this.searching = false;
      batch = { ...batch, type: 'room-hidden-items', domain: domainOf('room-hidden-items') };
    }

    return {
      block,
      ...(batch ? { batch } : {}),
      ...(tails.length > 0 ? { tails } : {})
    };
  }

  reset(): void {
    this.lastCommand = '';
    this.pendingEchoes = [];
    this.receipts.reset();
    this.echoed = null;
    this.blankAnswer = false;
    this.searching = false;
    this.inDescription = false;
    this.sentenceOpen = false;
    this.batch = null;
  }

  /**
   * Moves `echoed` past one line. A fumble or a `slow down` straight after a
   * telepath's echo means the server threw the telepath away, so no receipt is
   * coming for it. So does an empty line and then the prompt: `/hog necro is i`
   * got only that (OCI, `2026-12-28_03-25-28_rayzor_cleric.mudcap.jsonl`,
   * t=2572502), and every later telepath to Hog was shown with the words of the
   * one before. The empty line alone is not enough, since a bare Enter sent
   * behind the telepath echoes as one ahead of the receipt.
   */
  private heard(block: Block, line: StreamLine, text: string): void {
    if (text.trim().length === 0) {
      if (line.terminator === 'newline' && this.echoed !== null) this.blankAnswer = true;
      return;
    }
    const thrownAway =
      block.type === 'command-fumbled' ||
      block.type === 'slow-down' ||
      (block.type === 'status-line' && this.blankAnswer);
    if (thrownAway && this.echoed !== null) this.receipts.refused(this.echoed);
    this.echoed = block.type === 'command-echo' ? text.trim() : null;
    this.blankAnswer = false;
  }

  private classifyLine(line: StreamLine, text: string): Block {
    const block = this.answerAbility(
      line,
      text,
      this.answerSearch(
        line,
        text,
        this.asRealmMessage(
          line,
          text,
          this.asDeathSentence(
            line,
            text,
            this.asSpellLanding(
              line,
              text,
              this.asAimedSpell(
                line,
                text,
                this.asAction(
                  line,
                  text,
                  this.asSpellMessage(line, text, this.matchLine(line, text))
                )
              )
            )
          )
        )
      )
    );
    this.heard(block, line, text);

    /*
     * Anything with a marker of its own ends the description: `Also here:`,
     * `You notice`, `Obvious exits:` and the status line all follow it. Closing
     * on the first recognised line keeps the description to the contiguous
     * prose it actually is, rather than "everything until further notice".
     */
    if (block.type === 'room-name') {
      this.inDescription = true;
      this.sentenceOpen = false;
      return block;
    }
    if (block.type !== 'unknown') {
      this.inDescription = false;
      return block;
    }
    if (!this.inDescription || text.trim().length === 0) return block;
    /*
     * A record the server wrapped is not prose, on any of its lines. Its
     * header ends the description exactly as the whole sentence does, and
     * its tail is read by the batch that closes on it — so both stay
     * `unknown` here rather than becoming scenery, which is where 65 wrapped
     * floor listings in one live run went (todo 03). The batch is fed after
     * this, so the header's own line asks the rule table; a continuation
     * finds the record already open.
     */
    if (this.batch?.rule.wraps === 'record' || opensRecord(text)) {
      this.inDescription = false;
      return block;
    }

    this.sentenceOpen = !SENTENCE_END.test(text.trimEnd());
    return this.build(line, 'room-description', {}, text, tuning().parse.baseConfidence);
  }

  private matchLine(line: StreamLine, text: string): Block {
    /*
     * The server echoes what we send. Checked ahead of the table rather than as
     * a pattern in it, because the thing that makes it an echo is not its shape
     * — it is that it equals a command this client sent. `Rest` typed at the
     * prompt echoes a line that matches `room-name` and passes
     * `looksLikeRoomName`, so without this the client would believe it had
     * walked into a room called Rest.
     *
     * Against the **queue** and not against the last command alone: see
     * `pendingEchoes`. The head is tried first because the server answers in
     * order, and anything skipped past is dropped with it — an echo that never
     * came back must not hold up every echo behind it, and a command still
     * sitting in the queue long after its turn is one more chance to eat a
     * real line that happens to read the same.
     *
     * Trimmed, as the queue is (`observeCommand`): a trailing space the player
     * typed comes back in the echo and is not part of the command.
     */
    const echoed = this.pendingEchoes.indexOf(text.trim());
    if (echoed !== -1) {
      this.pendingEchoes.splice(0, echoed + 1);
      this.receipts.echoed(text);
      return this.build(line, 'command-echo', {}, text, 1);
    }

    /*
     * A line in a channel's frame is talk, whatever it says (2026-10-30).
     * The talk rules are tried before the rest of the table, so no rule can
     * read what a player said as the game's own sentence. They sat below the
     * damage rules, whose only guard was `[^"]`, which protects the quoted
     * channels and not gossip, auction, telepath, gangpath or a page: Rayzor
     * gossiped `You pound obsidian demon for 18 damage!`, the line was read as
     * his own blow, and the loop waited three minutes on a fight that was not
     * there. Of 10,963 distinct sentences in the captures, 6,032 were misread
     * once said on one of those channels. See `mudengine-wire` › *Talk is talk*.
     */
    return (
      this.firstMatch(TALK_READERS(text), line, text) ??
      this.firstMatch(GAME_READERS(text), line, text) ??
      this.build(line, 'unknown', {}, text, 0)
    );
  }

  /** Whether a line shaped like a room name is one: title case, or the realm's exact spelling. */
  private namesRoom(name: string): boolean {
    return looksLikeRoomName(name) || (fitsNameLength(name) && this.spelledAsRoom?.(name) === true);
  }

  /** The first rule of `rules` that reads `text`, as a block; null when none does. */
  private firstMatch(rules: readonly Rule[], line: StreamLine, text: string): Block | null {
    for (const rule of rules) {
      const match = rule.pattern.exec(text);
      if (!match) continue;
      if (rule.type === 'room-name' && !this.namesRoom(text.trimEnd())) continue;
      if (rule.type === 'room-name' && this.inDescription && this.sentenceOpen) continue;
      if (this.inDescription && rule.outsideDescription) continue;
      /*
       * Not a room while a listing is being read. A gang name wrapped onto its
       * own line in a columnar `who` — `Khazarad`, the tail of `Dukes of` —
       * is title case and one word, which is exactly what a room name looks
       * like, and reading it as one moved the client's sense of location in
       * the middle of a roster. Only inside a listing that says its tails can
       * look like rooms (`BatchRule.tailsLookLikeRooms`): every other batch is
       * left alone, because a listing whose prompt the terminator does not
       * know runs to `maxLines`, and a room the character then walked into
       * would lose its name for as long as it stayed open — measured in the
       * corpus (captures/111, `Obsidian Tomb` inside an inventory).
       */
      /*
       * And not a room on the line that *opens* one either. `abil`'s listing
       * begins with the bare word `Race` — title case, one word, three
       * letters — so the guard above could never fire for it: the batch is
       * fed after the line has already been classified, and on the header
       * line there is no batch open yet. The client walked into a room called
       * `Race` and read the character's whole ability listing as its
       * description.
       */
      if (
        rule.type === 'room-name' &&
        (this.batch === null
          ? opensRoomLikeListing(text.trimEnd())
          : this.batch.rule.tailsLookLikeRooms)
      ) {
        continue;
      }
      // Only a `You say` of exactly what we just sent is a refused command.
      // Anything else is someone talking, and falls through to the rule below.
      if (
        rule.type === 'command-not-understood' &&
        (this.lastCommand.length === 0 || match.groups?.['message'] !== this.lastCommand)
      ) {
        continue;
      }

      let confidence = tuning().parse.baseConfidence;
      if (rule.expectColour) {
        const seen = foregroundCodes(line.text);
        const agrees = seen.some((code) => rule.expectColour?.includes(code));
        // No colour at all is not disagreement — plenty of servers send none.
        confidence =
          seen.length === 0
            ? tuning().parse.baseConfidence
            : agrees
              ? tuning().parse.colourAgrees
              : tuning().parse.colourDisagrees;
      }

      const groups = { ...(match.groups ?? {}) };
      /*
       * The name inside the frame, where anything can say what it is.
       *
       * Written into `attacker` rather than into a group of its own so that
       * `{attacker}` in a rule, `HangUp`'s PvP evidence and the tracker all go
       * on reading the one name they always read. `line` is kept beside it:
       * it is what the server actually said, and an unresolved one is the
       * only record of a monster nothing could name.
       */
      this.resolveNames(rule, groups, text);
      if (rule.named && groups['attacker'] === undefined) continue;
      this.receipts.bind(rule.type, groups);
      if (rule.type === 'spell-cast') this.markHeal(groups);

      return this.build(line, this.fellHere(rule.type, groups, text), groups, text, confidence);
    }
    return null;
  }

  /**
   * `<Name> drops to the ground!` naming this character is this character
   * going down.
   *
   * GreaterMUD sends the fallen `You drop to the ground!` and the room the
   * named line (`Player.cs:5165`); MajorMUD sends the fallen the room's line
   * (bearfather, `logs/2026-09-18_21-00-32_soul.mudcap.jsonl`: `Soul drops to
   * the ground!` at `[HP=-1/KAI=0]`). Read as a stranger's, nothing stood
   * down and automation sent `swan` and `s` into `You may not do that while
   * you are mortally wounded!` until the character died. Not `is dead.`,
   * which is the same rule and a different fact.
   */
  private fellHere(type: BlockType, groups: Record<string, string>, text: string): BlockType {
    if (type !== 'player-dies' || !text.endsWith('drops to the ground!')) return type;
    const own = this.names?.self?.() ?? null;
    const named = groups['player'] ?? null;
    if (own === null || named === null) return type;
    return own.toLowerCase() === named.toLowerCase() ? 'user-mortally-wounded' : type;
  }

  /**
   * The spell message table's reading of a line, where the table has one.
   *
   * Open to correction: `unknown`, because the table knows sentences no frame
   * does (`You are using pressure points!`, `You slow down.`); the miss frames,
   * which 24 of its sentences fit (`The organic cords binding you dissolve!`
   * was read as a swing, so a hold never ended and `@held` went out again,
   * OmniverseBBS 2026-12-27); and the two types it refines, `spell-onset`
   * and `user-buff-expired`, which then carry *which* spells the sentence
   * belongs to rather than an effect word or a name to be resolved later.
   * Every other type stands — `You are blind!` is an affliction with its own
   * two-ended state machine, and the table calling it the start of `flash`
   * would be a second opinion on a settled fact. A sentence the table holds
   * as both a start and a stop cannot be read as either and is left as the
   * frames read it.
   *
   * The spells travel in `spells`, `|`-separated: a group is a string, and a
   * spell's name never holds that character.
   */
  private asSpellMessage(line: StreamLine, text: string, block: Block): Block {
    if (!this.spells) return block;
    const byShape = READ_BY_SHAPE.has(block.type);
    if (!byShape && block.type !== 'spell-onset' && block.type !== 'user-buff-expired') {
      return block;
    }
    /*
     * A stun is confusion at 100%: `CheckConfusion` throws the command away
     * and prints the spell's `ConfuseMsg` row, and on GreaterMUD that row's
     * line is `You are stunned!`, the same sentence the stun prints when it
     * lands. Straight after an echo it is that command's answer, a fumble
     * (`asRealmMessage`); anywhere else it is the landing. On every capture
     * the split held: 9 after an echo, 3 after `You reel from the blow!` or a
     * prompt (2026-11-01). The server echoes input on arrival, so the echo
     * could in principle be a later command's than the one thrown away; no
     * capture shows it.
     */
    const hit = this.spells(text);
    if (!hit) return block;
    if (this.echoed !== null && this.readsAsFumble(text)) return block;
    const begins = hit.starts.length > 0;
    const ends = hit.stops.length > 0;
    if (begins === ends) return block;
    const confidence = Math.max(block.confidence, tuning().parse.baseConfidence);
    // A miss frame's captures name an attacker and a target this sentence does not have.
    const groups = byShape ? {} : block.groups;
    if (begins) {
      return this.build(
        line,
        'spell-onset',
        { ...groups, spells: hit.starts.join('|') },
        text,
        confidence
      );
    }
    return this.build(
      line,
      'user-buff-expired',
      {
        ...groups,
        spell: groups['spell'] ?? hit.stops[0],
        spells: hit.stops.join('|')
      },
      text,
      confidence
    );
  }

  /**
   * A whole line the realm's emote table fits is somebody's action.
   *
   * Open to `unknown`, after the spell table, and to the three miss frames
   * and no other: `<who> <verb> at <whom>!` is grammar, and an aimed emote is
   * exactly that grammar — `You giggle at Soul!` read as this character
   * missing a *player*, `Soul giggles loudly at you!` as a monster's swing
   * with `Soul` guessed for the attacker, `Galen winks at angry chimera!` as
   * a swing between two others that put both in the room (2026-09-12). The
   * table is the server's own sentence, fitted whole, so where it fits it
   * outranks the frame; a line it does not fit stands as the frame read it.
   * `player` is the actor and is left out where this character acted, which
   * is how the Talk card already tells `You say` from `Soul says`.
   */
  private asAction(line: StreamLine, text: string, block: Block): Block {
    if (!this.actions || !READ_BY_SHAPE.has(block.type)) return block;
    const hit = this.actions(text);
    if (hit === null) return block;
    return this.build(
      line,
      'conversation-action',
      {
        action: hit.action,
        player: hit.actor ?? undefined,
        target: hit.target ?? undefined,
        message: hit.message
      },
      text,
      tuning().parse.baseConfidence
    );
  }

  /**
   * A monster's spell aimed at somebody, which the miss frames read by shape:
   * `The big bola spider spits thick webbing at Brakkle!` is message 381's
   * room line, `The %s spits %s at %s!`, for spell 237 (todo
   * 20261104-2215-01). The frame stands, its engagement facts with it, and the
   * row's spell is added (`spell`, `spells`, `message`) only where a fill is
   * that spell's own name: 685 miss lines on the corpus fit a spell-linked
   * row, mostly generic ones such as `The %s %s at you!`, and 3 name the spell.
   */
  private asAimedSpell(line: StreamLine, text: string, block: Block): Block {
    if (!this.messages || !this.spellName || !AIMED_SPELL_SHAPED.has(block.type)) return block;
    const hit = this.messages(text);
    if (hit === null || hit.spells.length === 0) return block;
    const fills = new Set(hit.fills.map((fill) => fill.toLowerCase()));
    const spell = hit.spells.find((id) => {
      const name = this.spellName?.(id);
      return name !== undefined && fills.has(name.toLowerCase());
    });
    if (spell === undefined) return block;
    const groups = {
      ...block.groups,
      message: String(hit.number),
      spells: String(spell),
      spell: this.spellName(spell) ?? ''
    };
    return this.build(line, block.type, groups, text, block.confidence);
  }

  /**
   * A spell's landing read as a blow that names no caster: `A strange force
   * rips into big mangy dog for 137 damage!` is message 3087's line, printed
   * for soul rip with neither the spell nor the caster in it (`Spell.cs:1171`,
   * orohost wire, todo 857). The frame stands and the row's `message` and
   * `spells` are added, which is how the caster's casts are counted
   * (`UnnamedCasts`). The template's own first word is no attacker:
   * `Spiritual power strikes…` named `Spiritual` by grammar.
   */
  private asSpellLanding(line: StreamLine, text: string, block: Block): Block {
    if (!this.messages || block.type !== 'user-hits' || block.groups['attacker'] === 'You')
      return block;
    const hit = this.messages(text);
    if (hit === null || hit.spells.length === 0 || hit.template.startsWith('%')) return block;
    // `role` 1 is the caster's own line, which an area spell prints once naming nobody.
    const groups: Record<string, string> = {
      ...block.groups,
      message: String(hit.number),
      role: String(hit.role),
      spells: hit.spells.join('|')
    };
    if (groups['attacker'] !== undefined && hit.template.startsWith(`${groups['attacker']} `)) {
      delete groups['attacker'];
      delete groups['guessed'];
    }
    return this.build(line, block.type, groups, text, block.confidence);
  }

  /**
   * A whole line the server's message table composes (todo 109). Open to
   * `unknown` only, and last: every frame and every other table has had its
   * say. A row about casting — a `spell`-linked row, or one whose lines say
   * *casts*, *sings* or *invokes* — is read as `spell-cast` in the frame's
   * own groups, by the line's role: the caster's line fills `spell` then
   * `target`, the target's line names the caster and lands on `you`, the
   * room's line names caster, spell and target; a `%d` is the `amount`
   * (`Message.cs` documents the order). Anything else is `realm-message`
   * with the row's number and role, so the line is explained and attributed
   * without a guess at what it means.
   */
  private asRealmMessage(line: StreamLine, text: string, block: Block): Block {
    if (!this.messages) return block;
    /*
     * A monster following the character in (`The giant rat creeps in after
     * you!`, line 3 of its `Move Msg`) has the shape of the catch-all miss
     * frame, and is an arrival: only the movement row can tell them apart.
     */
    if (block.type === 'mob-misses') return this.asFollower(line, text, block);
    if (block.type !== 'unknown') return block;
    /*
     * Not a line the prompt is glued to: a template that opens with `%s` would
     * take the prompt into its first name (`[HP=67]:Towser swings…`), and the
     * tail after the prompt is classified on its own (`tailAfterPrompt`).
     */
    if (STATUS_LINE_START.test(text)) return block;
    const hit = this.messages(text);
    if (hit === null) return block;
    const confidence = tuning().parse.baseConfidence;
    if (this.isFumble(hit)) {
      return this.build(line, 'command-fumbled', this.messageGroups(hit), text, confidence);
    }
    const moved = this.moverOf(hit, text);
    if (moved !== null) return this.build(line, moved.type, moved.groups, text, confidence);
    const struck = spellDamageOf(hit, (id) => this.spellName?.(id));
    if (struck !== null) return this.build(line, 'user-hits', struck, text, confidence);
    const names = nameFills(hit);
    const figure = hit.fills.find((_, index) => hit.numeric[index] === true);
    const castShaped = hit.kind === 'spell' || hit.kind === 'cast';
    if (castShaped && /\b(casts?|sings?|invokes?|cast)\b/.test(hit.template) && names.length > 0) {
      const groups: Record<string, string> = {};
      if (hit.role === 1) {
        groups['caster'] = 'You';
        groups['spell'] = names[0]!;
        if (names[1] !== undefined) groups['target'] = names[1];
      } else if (hit.role === 2) {
        groups['caster'] = names[0]!;
        if (names[1] !== undefined) groups['spell'] = names[1];
        groups['target'] = 'you';
      } else {
        groups['caster'] = names[0]!;
        if (names[1] !== undefined) groups['spell'] = names[1];
        if (names[2] !== undefined) groups['target'] = names[2];
      }
      if (figure !== undefined) groups['amount'] = figure;
      if (groups['spell'] === undefined) {
        return this.build(line, 'realm-message', this.messageGroups(hit), text, confidence);
      }
      groups['message'] = String(hit.number);
      this.markHeal(groups);
      return this.build(line, 'spell-cast', groups, text, confidence);
    }
    return this.build(line, 'realm-message', this.messageGroups(hit), text, confidence);
  }

  private moverOf(hit: MessageHit, text: string): MoveReading | null {
    const names = this.names;
    return moveOfMessage(hit, text, {
      named: (whole) => (names ? nameInMessage(whole, names) : null),
      listed: (name) => names?.present().some((here) => mobKey(here) === mobKey(name)) ?? false
    });
  }

  /** A miss-shaped line that is a `move` row's: the monster that followed the character in. */
  private asFollower(line: StreamLine, text: string, block: Block): Block {
    const hit = this.messages?.(text) ?? null;
    if (hit === null || hit.kind !== 'move' || STATUS_LINE_START.test(text)) return block;
    const confidence = tuning().parse.baseConfidence;
    const moved = this.moverOf(hit, text);
    // A follower the room cannot settle among the row's monsters is still no miss.
    if (moved === null)
      return this.build(line, 'realm-message', this.messageGroups(hit), text, confidence);
    return this.build(line, moved.type, moved.groups, text, confidence);
  }

  /**
   * The character's own line of a confusion row (`You retch
   * uncontrollably!`) is the fumble `You fumble in confusion!` is: the
   * command was thrown away before the server read it. The room's line
   * (`%s retches uncontrollably!`) is somebody else's and stays explained.
   */
  private isFumble(hit: MessageHit): boolean {
    return hit.role === 1 && this.fumbles?.(hit.number) === true;
  }

  /** Whether `text` is the character's own line of one of the realm's confusion rows. */
  private readsAsFumble(text: string): boolean {
    const hit = this.messages?.(text) ?? null;
    return hit !== null && this.isFumble(hit);
  }

  private messageGroups(hit: MessageHit): Record<string, string> {
    return {
      message: String(hit.number),
      role: String(hit.role),
      kind: hit.kind,
      ...(hit.fills.length > 0 ? { fills: hit.fills.join('|') } : {}),
      ...(hit.spells.length > 0 ? { spells: hit.spells.join('|') } : {})
    };
  }

  /**
   * A whole line the realm knows as a death sentence is one monster dying.
   *
   * Only `unknown` and `mob-misses` are open to it: the sentence is free text
   * per monster type (`MobType.DeathMessage.Line3`) and matched whole, so a
   * line any other frame or the spell table already read stands. A miss is
   * open because its frames take any sentence that ends on `you`: Paradigm's
   * rogue dies with `The thief spews up blood before dying, his cold eyes
   * fixed on you.`, which read as a miss by the realm's `thief` put a thief in
   * the room and the next attack spell went at it (OCI, 2026-12-08). The
   * lookup answers with every monster the sentence belongs to, and **the room
   * settles which** (2026-09-12): the
   * server's table shares `The dog yelps loudly, and dies.` between the wild
   * dog and the mangy dog, and prints `The kobold falls to the ground with a
   * shriek!` for a monster the room listed as `thin kobold`, so the occupants
   * are asked which of them answers to a candidate — `answersTo`: exactly, or
   * with one leading word dropped where the realm knows the shorter name and
   * not the longer, so `kobold thief` never dies on the kobold's line. One
   * answer is `mob`, in the room's own
   * spelling, which is the spelling `FightTracker.diedNamed` removes by; a
   * candidate nobody in the room answers to is still `mob` when it is the
   * only one; several left standing are kept as `mobs`, `|`-separated, and
   * named by nothing — refused rather than guessed, and the experience line
   * that follows this character's own kill can still say which
   * (`DeathSentence.before`).
   */
  private asDeathSentence(line: StreamLine, text: string, block: Block): Block {
    if (!this.deaths || (block.type !== 'unknown' && block.type !== 'mob-misses')) return block;
    const candidates = this.deaths(text);
    if (candidates.length === 0) return block;
    const here = this.answeringTo(candidates);
    const confidence = tuning().parse.baseConfidence;
    if (here.length === 1) {
      return this.build(line, 'mob-dies', { mob: here[0] }, text, confidence);
    }
    if (here.length === 0 && candidates.length === 1) {
      return this.build(line, 'mob-dies', { mob: candidates[0] }, text, confidence);
    }
    const left = here.length > 0 ? here : candidates;
    return this.build(line, 'mob-dies', { mobs: left.join('|') }, text, confidence);
  }

  /**
   * The occupants answering to any of `candidates` (in `mobKey` spelling),
   * exactly or with the modifier the server hung on the name — `thin kobold`
   * answers to `kobold` — each once, in the room's own spelling.
   */
  private answeringTo(candidates: readonly string[]): string[] {
    const found: string[] = [];
    const known = (name: string): boolean => this.names?.mob(name) !== undefined;
    for (const who of this.names?.present() ?? []) {
      const name = who.trim();
      if (name.length === 0 || found.includes(name)) continue;
      const spelling = mobKey(name);
      if (candidates.some((candidate) => answersTo(spelling, candidate, known))) found.push(name);
    }
    return found;
  }

  /**
   * Fills in who and what a combat line names, from the room and the realm.
   *
   * Three patterns capture the whole run of words inside the frame, because
   * nothing in the grammar says where a name stops and the realm's own attack
   * text starts — see the note beside `mob-hits` in `patterns.ts`. Which end
   * of `line` the name sits on is the rule's `resolve`: a monster's blow names
   * itself first, this character's names its target last, and a blow between
   * two other parties names both. Where no source can say, the group is
   * left out — except that a rule may say its leading word is a name by
   * grammar (`nameFallback`), which is how a hidden player's opening blow gets
   * an attacker before any listing has shown them.
   */
  private resolveNames(rule: Rule, groups: Record<string, string | undefined>, text: string): void {
    const middle = groups['line'];
    const first = groups['first'];
    delete groups['first'];
    if (middle === undefined) return;
    const mode = rule.resolve ?? 'attacker';

    if (mode === 'target') {
      const named = this.names ? nameAtEnd(middle, this.names) : null;
      if (named !== null) groups['target'] = named;
      else if (rule.nameFallback) {
        const byGrammar = targetByGrammar(middle);
        if (byGrammar !== null) groups['target'] = byGrammar;
      }
      return;
    }

    if (mode === 'attacker') {
      const named = this.names ? this.knownOrCaster(nameInMessage(middle, this.names), text) : null;
      if (named !== null) groups['attacker'] = named;
      else if (
        rule.nameFallback &&
        first !== undefined &&
        !NOT_A_NAME.test(first) &&
        !this.namesNobody(text)
      ) {
        // A name by grammar alone. `Acid burns you for 1 damage!` has the
        // same shape as `Rend chops you for 9 damage!`, so the tracker holds
        // this to the roster and the room before it becomes an attacker.
        //
        // **Never an article** (todo 30, 2026-09-12), which the `both` branch
        // below has always refused and this one did not: `The short half-ogre
        // bodyguard swings at you with their battle-hammer!` named `The` as
        // the attacker, and auto-combat then sent `aa The short half-ogre
        // bodyguard` — four times, each answered `Your command had no
        // effect.` The room lists the monster without its article, so the
        // name is there to be had; taking the first capitalised word is the
        // fallback for when it is *not*, and `The` is never a name.
        groups['attacker'] = first;
        groups['guessed'] = 'attacker';
      }
      return;
    }

    // both: the attacker leads and the target trails. The realm's table is
    // consulted for the target (see `nameLeading`), and for a monster behind
    // the server's article that no listing names yet (`monsterLeading`).
    let rest = middle;
    const leading = this.names ? nameLeading(middle, this.names) : null;
    const monster = leading === null && this.names ? monsterLeading(middle, this.names) : null;
    if (leading !== null) {
      groups['attacker'] = leading;
      rest = middle.slice(leading.length);
    } else if (monster !== null) {
      groups['attacker'] = monster.name;
      rest = middle.slice(monster.length);
    } else if (rule.nameFallback) {
      const word = CAPITALISED_FIRST_WORD.exec(middle);
      if (word && !NOT_A_NAME.test(word[1] ?? '')) {
        groups['attacker'] = word[1];
        rest = middle.slice(word[0].length);
      }
    }
    const named = this.names ? victimIn(rest, this.names) : null;
    if (named !== null) groups['target'] = named;
    else if (rule.nameFallback) {
      const byGrammar = targetByGrammar(rest);
      if (byGrammar !== null) groups['target'] = byGrammar;
    }
  }

  /**
   * The name `nameInMessage` read, or the caster a message row names in a fill
   * where that name is no monster the room lists or the realm knows exactly.
   * `An eyestalk of the %s gazes at you!` is row 2746 in `messages.csv`, cast
   * for spells 395 to 397. `nameInMessage` returned `An eyestalk of the
   * beholder` as a monster name with a modifier, and once the beholder died
   * auto-combat sent `smash An eyestalk of the beholder` (Soul, themajorbbs
   * wire, 2026-12-21). The room's spelling stays first; the row is asked only
   * when its template opens on the realm's own words, and a fill naming no
   * monster leaves the name as read (`The sahuagin chases you in from the %s!`).
   */
  private knownOrCaster(named: string | null, text: string): string | null {
    const names = this.names;
    if (named === null || !names) return named;
    if (names.present().includes(named) || names.mob(named) !== undefined) return named;
    const hit = this.messages?.(text) ?? null;
    if (hit === null || LEADS_WITH_FILL.test(hit.template)) return named;
    for (const fill of nameFills(hit)) {
      const caster = nameInMessage(fill, names);
      if (caster !== null) return caster;
    }
    return named;
  }

  /**
   * Whether the realm's message table composes this whole line with no name in
   * it: `Acid burns you for 1 damage!` and `Lightning strikes you for 7
   * damage!` are a row's target line (`messages.csv` 51, 1150), so the leading
   * word is the realm's and not an attacker. Guessed, it read to `HangUpWatch`
   * as a player nobody had listed (todo 20261103-0930-01).
   */
  private namesNobody(text: string): boolean {
    const hit = this.messages?.(text) ?? null;
    return hit !== null && nameFills(hit).length === 0;
  }

  /**
   * A floor listing that is really a search's answer, retyped.
   *
   * Both answers to a bare `search` land here: a listing consumes the slot and
   * comes back as `room-hidden-items`, and `Your search revealed nothing.`
   * consumes it and is left exactly as it was. Consuming on the refusal too is
   * what stops the slot outliving its own question and turning the *next*
   * room's floor into a discovery.
   */
  private answerSearch(line: StreamLine, text: string, block: Block): Block {
    if (!this.searching) return block;
    /*
     * Every other way the question can end, so the slot cannot outlive it.
     *
     * `Your search revealed nothing.` is the empty listing. The other two are
     * the server refusing to look at all, read out of `Player.TrySearch`: a
     * room too dark to see (`room-light`) and a blind character
     * (`room-unseen`).
     */
    if (
      block.type === 'user-search-failed' ||
      // MajorMUD prints a found player alone when nothing else turned up (captures 008, 022).
      block.type === 'player-found-hiding' ||
      block.type === 'room-light' ||
      block.type === 'room-unseen' ||
      // `You may not search while attacking!`, read since 2026-12-02 (`command-refused`).
      block.type === 'command-refused' ||
      block.type === 'afraid-refused' ||
      /*
       * And a room, which is the backstop for an answer nothing here
       * recognises — the failure this was found by. `You may not search while
       * attacking!` is a **third** refusal (`Player.TrySearch` again) and it
       * has no pattern, so it classified as `unknown` and left the slot armed;
       * it is in the corpus twice, both times immediately after a bare `sea`
       * (`captures/006:265` and `captures/008:413`). The next room the
       * character walked into then had its **open** floor retyped as a
       * discovery — which loses it altogether, because the `room-items` case
       * is what writes the draft, and had `AutoLoot` asking for coins lying in
       * the open by a count that would take one pile and leave the rest.
       *
       * A room's name arrives before its `You notice`, so this catches it
       * exactly. The cost is the reverse order — a `n` and a `sea` typed in
       * one breath, where the room answers first and clears a slot the search
       * has not used yet — and that is the cheap direction: a hidden find
       * drawn as an open one, corrected by the next look. Enumerating the
       * refusals is what makes that window rare; the room bound is what makes
       * the *expensive* failure impossible, including for refusals nobody has
       * captured yet.
       */
      block.type === 'room-name'
    ) {
      this.searching = false;
      return block;
    }
    if (block.type !== 'room-items') return block;
    this.searching = false;
    return this.build(line, 'room-hidden-items', block.groups, text, block.confidence);
  }

  /**
   * The line straight after an `abil <id>` echo, where the realm printed the
   * total alone, retyped `user-ability-total`. Only the echo tells it from a
   * row of the whole `abil` list, which reads the same.
   */
  private answerAbility(line: StreamLine, text: string, block: Block): Block {
    if (block.type !== 'unknown' || this.echoed === null) return block;
    const asked = abilityAsked(this.echoed);
    const groups = ABILITY_ROW.exec(text)?.groups;
    if (asked === null || groups === undefined || Number(groups['id']) !== asked) return block;
    return this.build(line, 'user-ability-total', groups, text, tuning().parse.baseConfidence);
  }

  /** A cast of a spell whose realm row heals, marked `heals` for `castEffect` (todo 20261018-1314-01). */
  private markHeal(groups: Record<string, string | undefined>): void {
    const spell = groups['spell'];
    if (spell !== undefined && this.heals?.(spell) === true) groups['heals'] = 'yes';
  }

  private build(
    line: StreamLine,
    type: BlockType,
    groups: Record<string, string | undefined>,
    text: string,
    confidence: number
  ): Block {
    // Optional groups come through as undefined; drop them so consumers can use
    // `in` and `??` without tripping over keys that exist but hold nothing.
    const clean: Record<string, string> = {};
    for (const [key, value] of Object.entries(groups)) {
      if (value !== undefined) clean[key] = value;
    }

    return {
      seq: line.seq,
      at: line.at,
      type,
      domain: domainOf(type),
      groups: clean,
      text,
      // Carried, never re-derived: `flush` is what makes a line a prompt, and
      // it is a fact about the framing that nothing downstream can recover.
      terminator: line.terminator,
      confidence
    };
  }

  /**
   * Accumulates multi-line blocks, returning one when it completes.
   *
   * `type` is what the rule table made of this same line, which only a
   * `wraps: 'record'` batch reads: a line the table claimed is one the record
   * cannot continue through.
   */
  private feedBatch(line: StreamLine, text: string, type: BlockType): BatchBlock | undefined {
    // Talk that arrives inside a listing is not part of it: a gossip between
    // two `who` rows would be folded onto the row above, or end a record.
    // A monster's shout is volunteered the same way, between any two rows.
    if (spokenAloud(type)) return undefined;
    // A record ends at another listing's header, which opens as it would have:
    // a look's description cut short leaves `He is equipped with:` its kit.
    const open = this.batch?.rule;
    if (
      open?.wraps === 'record' &&
      BATCH_RULES.some((rule) => rule !== open && rule.header.test(text))
    ) {
      this.batch = null;
    }
    // A listing whose rows are contiguous ends at the first line that is not one of them,
    // and that line may open the next listing.
    let ended: BatchBlock | undefined;
    if (open?.contiguous === true && !open.qualifiers.some((qualifier) => qualifier.test(text))) {
      ended = this.finishBatch();
    }
    if (!this.batch) {
      const rule = listingOpenedBy(text);
      if (!rule) return ended;
      // A record already whole on its header line was read by the single-line
      // rule; there is nothing to join.
      if (rule.wraps === 'record' && rule.qualifiers.some((q) => q.test(text))) return ended;
      /*
       * The header's own captures are kept.
       *
       * An `array` batch used to publish `groups: {}` and throw them away, so a
       * header that states a fact about the whole listing — `Valor members (2)`
       * names the gang its rows belong to, and how many rows it sent — was
       * parsed and discarded. The rows alone cannot say either: a member row
       * names a person, not the gang. That is the shape this project calls a
       * fact the wire produced and nobody kept.
       */
      const heading = rule.header.exec(text)?.groups;
      const head: Record<string, string> = {};
      if (heading) {
        for (const [key, value] of Object.entries(heading)) {
          if (value !== undefined) head[key] = value;
        }
      }
      this.batch = {
        rule,
        lines: [text],
        written: 1,
        startedAt: line.at,
        seq: line.seq,
        terminator: line.terminator,
        head
      };
      return ended;
    }

    this.batch.lines.push(text);
    /*
     * Paradigm repaints the prompt after every row of a listing and each
     * repaint frames an empty line, so a 35-row `spells` listing is 72 lines
     * and closed at row 30 when the cap counted them (OCI
     * `logs/2026-11-28_23-57-58_rayzor`, t=4373). The cap counts lines with text.
     */
    if (text.trim().length > 0) this.batch.written += 1;
    this.batch.terminator = line.terminator;
    const { rule, lines, written } = this.batch;

    /*
     * A batch ends at the status line, or when it runs out of room.
     *
     * The status line is the unambiguous terminator — the server has moved on —
     * and it is matched **case-insensitively**, which the exported
     * `STATUS_LINE` is not: two MajorMUD realms in the corpus print `[hp=`
     * (captures/076, 43 times), and a batch that did not stop there ran to its
     * cap and swallowed the room, the coins and the occupants that followed a
     * `who`. Only the terminator is loosened; what a status line *means* is
     * still `STATUS_LINE`'s to say.
     *
     * **Two spellings of one fact, and this is the exemption with its date on
     * it.** On those realms the batch now closes correctly and the very line
     * that closed it is still not read as a status line, so they get framing
     * without vitals. Loosening `STATUS_LINE` itself is a *wire* change — it
     * decides what health the client believes — and the captures that would
     * settle it are scrubbed (`[hp=xxx/XXX`, digits replaced), so no capture
     * on disk shows a real lower-cased prompt with numbers in it. Held until
     * one does, or until `bbs.bearfather.net` is observed pre-login printing
     * one; a framing terminator that is wrong costs a swallowed room, and a
     * vitals pattern that is wrong costs a character.
     *
     * The cap is the backstop behind that, and for a `who` it is a tuning key
     * rather than a number here: the length of that listing is the realm's
     * population. See `BatchRule.maxLines`.
     */
    const cap = rule.maxLines === 'roster' ? tuning().parse.rosterLines : rule.maxLines;
    if (rule.wraps === 'record') {
      /*
       * A record closes on its own terminator, not the prompt's: the joined
       * sentence satisfying a qualifier is the whole block, and it has to be
       * handed on before `Obvious exits:` completes the room it belongs to.
       * Anything else that ends it — the table reading this line as something
       * of its own, the prompt, the cap — ends it with nothing: the lines were
       * each offered to the table on their own already.
       */
      const whole = foldWraps(rule, lines).some((joined) =>
        rule.qualifiers.some((qualifier) => qualifier.test(joined))
      );
      if (!whole) {
        const ended = type !== 'unknown' || written >= cap || STATUS_LINE_START.test(text);
        if (ended) this.batch = null;
        return undefined;
      }
    } else {
      const done =
        written >= cap || STATUS_LINE_START.test(text) || (rule.last?.test(text) ?? false);
      if (!done) return undefined;
    }
    return this.finishBatch();
  }

  /** The open listing, read into its block and closed; undefined where it read nothing. */
  private finishBatch(): BatchBlock | undefined {
    if (!this.batch) return undefined;
    const { rule, lines } = this.batch;
    const rows: Array<Record<string, string>> = [];
    const merged: Record<string, string> = {};

    for (const candidate of foldWraps(rule, lines)) {
      for (const qualifier of rule.qualifiers) {
        const match = qualifier.exec(candidate);
        if (!match?.groups) continue;
        const groups: Record<string, string> = {};
        for (const [key, value] of Object.entries(match.groups)) {
          if (value !== undefined) groups[key] = value;
        }
        if (Object.keys(groups).length === 0) continue;
        if (rule.shape === 'array') rows.push(groups);
        else Object.assign(merged, groups);
      }
    }

    const seq = this.batch.seq;
    const at = this.batch.startedAt;
    const head = this.batch.head;
    // The line that closed the listing, which is the one that ended it: a
    // batch is several lines and only the last one has a terminator to carry.
    const terminator = this.batch.terminator;
    this.batch = null;

    if (rule.shape === 'object' && Object.keys(merged).length === 0) return undefined;
    if (rule.shape === 'array' && rows.length === 0 && rule.headerAnswers !== true)
      return undefined;

    return {
      seq,
      at,
      type: rule.type,
      domain: domainOf(rule.type),
      // An `object` batch's own qualifiers win over the header where both name
      // a field: the header is the coarser statement of the two.
      groups: rule.shape === 'object' ? { ...head, ...merged } : head,
      rows: rule.shape === 'object' ? [merged] : rows,
      text: lines.join('\n'),
      terminator,
      confidence: tuning().parse.baseConfidence
    };
  }
}

/** The name a blow's words end in, else the one they end in without the clause after the victim. */
function victimIn(rest: string, names: NameSources): string | null {
  const whole = nameAtEnd(rest, names);
  if (whole !== null) return whole;
  for (const clause of [WEAPON_CLAUSE, SECOND_VERB_CLAUSE]) {
    const before = rest.replace(clause, '');
    const named = before === rest ? null : nameAtEnd(before, names);
    if (named !== null) return named;
  }
  return null;
}

/**
 * The target of a plain melee blow, by grammar alone, when nothing has listed it.
 *
 * `You slash the orc rogue` is one verb and a name, and a monster the room has
 * not listed and the realm does not know — a derivative's, or one met before
 * the room printed — still has to be a target, or this character is fighting
 * nothing. What is refused is exactly the shape that produced the 424 phantom
 * targets: a spell or a throw, which puts an article or a preposition between
 * the verb and the name (`fire an acid jet at Thrag`, `hurl your chakram at
 * giant crab`). Those name nothing here and wait for the room to say.
 */
function targetByGrammar(middle: string): string | null {
  const match = GRAMMAR_TARGET.exec(middle.trim());
  const target = match?.groups?.['target'];
  if (!target) return null;
  if (POSSESSIVE_LED.test(target)) return null;
  if (CONNECTIVE.test(` ${target} `)) return null;
  // A monster's name is at most four words (`captain of the guard`); a spell's
  // effect text is a sentence, and a sentence is not a target.
  if (target.split(SPACES).length > 4) return null;
  return target;
}

/**
 * Whether this line opens a record the server may have wrapped — the header
 * of a `wraps: 'record'` batch rule. Asked by `classifyLine` before the batch
 * is fed, so the header itself is kept out of the room description.
 */
function opensRecord(text: string): boolean {
  return BATCH_RULES.some((rule) => rule.wraps === 'record' && rule.header.test(text));
}

/**
 * Rejoins the lines the server folded, for a rule that says its block wraps.
 *
 * The server formats to a width of its own choosing and puts a real CRLF at the
 * fold, so a long inventory arrives as two lines of which only the first
 * announces itself. A line matching no qualifier, in a block that wraps, is the
 * tail of the one above it — joined with a single space, because the fold ate
 * one: `padded gloves` + `(Hands)` is what was sent, and gluing them without it
 * produces an item nobody carries.
 *
 * Two lines are never folded. A line before anything has matched has nothing to
 * continue, and the status line is the *terminator* — appending it would put
 * `[HP=34]:` on the end of whichever field happened to come last.
 *
 * **Opening a field and completing one are two questions**, and a qualifier
 * answers both only while the fold cannot land inside the field. Where it can,
 * the rule says so with `opens`: the key list of an `i` arrives with its full
 * stop on the *next* line, so its qualifier — which ends at that full stop, and
 * has to, since that terminator is what confines a mis-folded tail — cannot be
 * the test for whether the line began a field. `opens` is consulted as well as
 * the qualifiers, so every other field still opens on its own.
 */
function foldWraps(rule: BatchRule, lines: string[]): string[] {
  if (rule.wraps === 'assemble') return assembleWraps(rule, lines);
  // One sentence, folded at word boundaries: a single space is what each fold ate.
  if (rule.wraps === 'record') {
    return [
      lines
        .map((piece) => piece.trim())
        .filter((piece) => piece.length > 0)
        .join(' ')
    ];
  }
  if (rule.wraps !== true) return lines;

  const folded: string[] = [];
  let open = false;
  for (const line of lines) {
    const starts =
      rule.qualifiers.some((qualifier) => qualifier.test(line)) ||
      (rule.opens?.some((opener) => opener.test(line)) ?? false);
    if (!starts && open && line.length > 0 && !STATUS_LINE_START.test(line)) {
      folded[folded.length - 1] = `${folded[folded.length - 1]} ${line}`;
      continue;
    }
    folded.push(line);
    open = starts;
  }
  return folded;
}

/**
 * Joins fragments until they make a row, for a block whose rows may be folded
 * anywhere — including before the part that would have qualified them.
 *
 * A row is *open* until the joined text matches a qualifier, and *closed* once
 * it does; the next fragment starts a new row. The header is never joined to,
 * and neither is the status line that ends the block. A fragment that never
 * completes a row stays on its own line and matches nothing, which is the same
 * loss as before this existed and never a false row.
 */
function assembleWraps(rule: BatchRule, lines: string[]): string[] {
  const matches = (text: string): boolean => rule.qualifiers.some((q) => q.test(text));
  const out: string[] = [];
  let open = false;
  for (const [index, line] of lines.entries()) {
    if (index === 0 || line.trim().length === 0 || STATUS_LINE_START.test(line)) {
      out.push(line);
      open = false;
      continue;
    }
    if (open) {
      const joined = `${out[out.length - 1]} ${line.trim()}`;
      out[out.length - 1] = joined;
      open = !matches(joined);
      continue;
    }
    out.push(line);
    open = !matches(line);
  }
  return out;
}

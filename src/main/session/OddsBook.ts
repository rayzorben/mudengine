/**
 * The fights of monsters and lairs run for this character at full health
 * (todo 03), in the background, each once something reads or asks for it: set
 * up here in slices of `survivalSliceMs` and run by the simulator
 * (`FightSimulator`: worker threads in the app), one at a time. A book is for
 * one set of the character's figures and another is opened when they move (a
 * level gained, a helm put on, a blessing lapsed); the last
 * `survivalBooksKept` are kept for figures that move back. A fight the open
 * book has not run answers with its last run under any book, marked
 * `earlier`. What a reader asks for runs first, then what was read, the last
 * read first. See mudengine-automation › `parts/combat.md` › *The odds book
 * runs what is read*.
 */
import { tuning } from '../app/tuning';
import { roundMsAt } from '../automation/RoundBeat';
import type { SessionModule } from '../automation/Module';
import type { CharacterTracker } from '../parse/CharacterTracker';
import type { WorldGraph } from '../world/WorldGraph';
import type { Errands } from './Errands';
import {
  FightSetup,
  type FightCharacter,
  type FightFoe,
  type FightSetupParts,
  type FightSetupSession
} from './FightSetup';
import { standingOf, type CharacterState } from '../../shared/character';
import { waitsToBeStruck } from '../../shared/mobs';
import { SlicedSimulator } from './slicedSimulator';
import type { FightSimulator } from '../../shared/simulator';
import type { HarmOdds, HarmPrediction } from '../../shared/harm';
import { mobTerms, worstModel } from '../../shared/mobRound';
import { simulateFight, type Odds, type SurvivalInput } from '../../shared/survival';
import { parseLair, roomAddress, type WorldRoom } from '../../shared/world';
import {
  lairFightId,
  mobFightId,
  oddsReaders,
  UNRUN,
  type FightMissed,
  type LairWay,
  type OddsReaders,
  type OddsTable
} from '../world/oddsTable';

export type OddsWorld = Pick<WorldGraph, 'buildMobEntity' | 'lairEntities' | 'mobAsPrinted'>;

export interface OddsBookParts {
  readonly tracker: Pick<CharacterTracker, 'current'>;
  readonly world: OddsWorld | undefined;
  readonly errands: Pick<Errands, 'fitness' | 'realmSpeed'>;
  readonly setup: Pick<FightSetup, 'character' | 'readable' | 'foes' | 'settingsKey'>;
  readonly simulator: FightSimulator;
}

export interface OddsBookSession {
  /** A fight somebody asked for has been run: what reads it is due again. */
  ran(): void;
}

/** What a reader asks the book: one monster alone, or a lair. */
export type OddsReader = Pick<OddsBook, 'mob' | 'lair'>;

/**
 * The readers, a lair run past (todo 31), and the lair's fights as they stand
 * without queueing them (the router's).
 */
export type OddsPeeker = OddsReader &
  Pick<
    OddsBook,
    | 'pass'
    | 'mobKnown'
    | 'lairKnown'
    | 'passKnown'
    | 'lairsLeft'
    | 'lairsRun'
    | 'opened'
    | 'fightsRun'
    | 'table'
  >;

/** What the session holds of the book: the readers, the what-if, and its life. */
export type SessionOdds = Pick<
  OddsBook,
  | 'refresh'
  | 'mob'
  | 'mobKnown'
  | 'mobAs'
  | 'predict'
  | 'lair'
  | 'lairKnown'
  | 'pass'
  | 'passKnown'
  | 'lairsLeft'
  | 'lairsRun'
  | 'opened'
  | 'fightsRun'
  | 'table'
  | 'reset'
  | 'configure'
  | 'dispose'
>;

/**
 * The book and the character half it runs with, built together: `Appraisal`
 * runs the room as it stands with the same `FightSetup`.
 */
export function fightBook(
  parts: Omit<FightSetupParts, 'joiners'> &
    Omit<OddsBookParts, 'setup' | 'simulator'> & { world: Pick<WorldGraph, 'joiners'> | undefined },
  session: FightSetupSession & OddsBookSession,
  simulator: FightSimulator = new SlicedSimulator()
): { setup: FightSetup; odds: OddsBook; simulator: FightSimulator } {
  const setup = new FightSetup({ ...parts, joiners: parts.world?.joiners }, session);
  return { setup, odds: new OddsBook({ ...parts, setup, simulator }, session), simulator };
}

type Job =
  { kind: 'mob'; name: string } | { kind: 'lair'; key: string; room: WorldRoom; way: LairWay };

/** A fight's last run under any book, as a book that has not run it answers. */
type Earlier = Extract<Odds, { kind: 'run' }> & { earlier: true };

/** What is run for one set of figures, and what is still owed it. */
interface Book {
  /** The fitness and settings it is run for. */
  readonly key: string;
  /** Which opening of a book this one is, from 1: its own for the session (`OddsBook.opened`). */
  readonly opened: number;
  /**
   * The character rested, built for the book's first plain fight and kept:
   * the key stands for this character, so every fight in it meets the same one.
   */
  rested?: FightCharacter | null;
  readonly mobs: Map<string, Odds>;
  readonly lairs: Map<string, Odds>;
  /**
   * Asked for by a reader, the last asked first: run before anything read. A
   * fight the simulator had when the book was put down is handed back to its
   * head, whoever wanted it.
   */
  queue: Job[];
  /** What `queue` has held. A monster's is said when done; the verdict carries it. */
  readonly asked: Set<string>;
  readonly told: Set<string>;
  /** Read by a search before it was run: run after what was asked for, the last read first, and nobody is told. */
  readonly soon: Job[];
  /** What `soon` has held, so a fight read again is not put there again. */
  readonly readPending: Set<string>;
}

/** No fights: the table of a book that is not open. */
const NO_ODDS: ReadonlyMap<string, Odds> = new Map();

export class OddsBook implements SessionModule {
  private readonly tracker: OddsBookParts['tracker'];
  private readonly world: OddsBookParts['world'];
  private readonly errands: OddsBookParts['errands'];
  private readonly setup: OddsBookParts['setup'];
  private readonly simulator: FightSimulator;
  /** The book for the character as it stands; null while its figures are unread. */
  private book: Book | null = null;
  /** Books for figures the character had before, oldest first. */
  private readonly kept = new Map<string, Book>();
  /** How many times a book has been opened or taken up, for a new book's number. */
  private opens = 0;
  /**
   * Each fight's last run under any book, by what it is asked by (`idOf`). A
   * book was opened 81 times in Festus's 96 minutes, for 53 sets of figures,
   * and stayed open a median 25 seconds: the load band, a blessing, the
   * resting set (2026-12-15). Run from the realm's first lair each time, no
   * book was ever finished and a reader was mostly told pending. At most one
   * entry for each fight read or asked for, so the realm bounds it.
   */
  private readonly latest = new Map<string, Earlier>();
  private slice: NodeJS.Immediate | null = null;
  /** The fight with the simulator, and how to drop it. */
  private running: { book: Book; job: Job; drop: () => void } | null = null;
  /** The last `keyOf` answer and the state it was for; a state is never edited in place. */
  private keyed: { state: CharacterState; key: string } | null = null;
  /** The last `table` answer and the book it was for. */
  private tabled: { book: Book | null; table: OddsTable } | null = null;
  /** The six readers over the book as it stands; a fight it has not run is put to it (`owe`). */
  private readonly readers: OddsReaders;

  constructor(
    parts: OddsBookParts,
    private readonly session: OddsBookSession
  ) {
    this.tracker = parts.tracker;
    this.world = parts.world;
    this.errands = parts.errands;
    this.setup = parts.setup;
    this.simulator = parts.simulator;
    this.readers = oddsReaders(
      parts.world,
      () => this.table(),
      () => standingOf(this.tracker.current),
      (fight) => this.owe(fight)
    );
  }

  /**
   * Starts the book again when what it was run for moved. Asked on every
   * character change; it costs a string comparison when nothing did.
   */
  refresh(state: CharacterState): void {
    if (this.world === undefined || state.phase !== 'in-game') return;
    if (!this.setup.readable(state)) {
      // Nothing is run for a character nobody has read, and nothing kept from one that was.
      if (this.book !== null) this.reset();
      return;
    }
    const key = this.keyOf(state);
    if (key !== this.book?.key) this.open(key);
    this.schedule();
  }

  /** One monster fought alone. */
  mob(name: string): Odds {
    return this.readers.mob(name);
  }

  /**
   * One monster fought alone as the book holds it, telling nobody when it is
   * run: a route search weighs the wanderers of every room it expands (todo
   * 25). A read is what puts the fight in the book (`readPending`).
   */
  mobKnown(name: string): Odds {
    return this.readers.mobKnown(name);
  }

  /**
   * A fight a reader was asked that the open book has not run (`oddsReaders`).
   * Asked for, it is run before anything read, and a monster's is said when
   * done. Read by a search, it is run after and nobody is told.
   */
  private owe(fight: FightMissed): void {
    const book = this.book;
    if (book === null) return;
    const job: Job =
      fight.kind === 'mob'
        ? { kind: 'mob', name: fight.row }
        : { kind: 'lair', key: fight.key, room: fight.room, way: fight.way };
    if (fight.asked) this.promote(idOf(job), job, fight.kind === 'mob');
    else this.readPending(book, job);
  }

  /**
   * A fight a search read before the book had run it: it runs after what a
   * reader asked for, the last read first, and nobody is told.
   */
  private readPending(book: Book, job: Job): void {
    const id = idOf(job);
    if (book.readPending.has(id)) return;
    book.readPending.add(id);
    book.soon.push(job);
    this.schedule();
  }

  /**
   * One monster fought alone by `as` (the character in other gear, or at
   * another level), run now rather than queued and kept nowhere: one whole
   * fight, so a caller asks for one at a time. `attack` is the word it
   * fights with, where not `combat.attack`'s.
   */
  mobAs(name: string, as: CharacterState, attack?: string): Odds {
    const input = this.inputOf(
      as,
      { kind: 'mob', name },
      this.setup.character(as, 'rested', attack)
    );
    if ('kind' in input) return input;
    const survival = simulateFight(input);
    return survival === null ? UNRUN : { kind: 'run', survival };
  }

  /**
   * What the book predicts for the monster as printed against the character
   * as the line found it, stamped on a fight's record at its opening (todo 26): the
   * model's terms against its worst row (as the fight is run), and the
   * monster's fight alone as the book holds it. A fight not yet run is asked
   * for and runs off the thread, so the record says pending. Null with no
   * realm or no sheet.
   */
  predict(printed: string, state: CharacterState): HarmPrediction | null {
    const world = this.world;
    const character = this.setup.character(state, 'now');
    if (world === undefined || character === null) return null;
    const row = world.mobAsPrinted(printed)?.name ?? null;
    const entity = world.buildMobEntity(printed, { at: roomAddress(state.room) });
    const terms = entity.source === 'wire' ? null : mobTerms(worstModel(entity, character.player));
    const odds: HarmOdds = row === null ? { kind: 'unrun' } : harmOdds(this.mob(row));
    return { row, terms, odds, roundMs: roundMsAt(this.errands.realmSpeed) };
  }

  /**
   * A lair's fight as the book holds it, telling nobody when it is run: a
   * route search reads every lair it expands, and each is run behind what a
   * reader asked for (todo 23, `readPending`).
   */
  lairKnown(room: WorldRoom): Odds {
    return this.readers.lairKnown(room);
  }

  /** A lair's fight: as many as it holds at its cap, drawn from its rows. */
  lair(room: WorldRoom): Odds {
    return this.readers.lair(room);
  }

  /** `passKnown`'s queueing twin: a lair run past, as a route about to be read meets it. */
  pass(room: WorldRoom): Odds {
    return this.readers.pass(room);
  }

  /**
   * A lair run past as the book holds it, queueing nothing (`lairKnown`): the
   * same draw, with only the monsters that attack on sight swinging. Where
   * none of its monsters waits to be struck, it is the hunt's fight
   * (`lairFight`). The book is per standing and per item held that a monster
   * spares its holder for (`Errands.fitness`), so who waits is fixed for its
   * life.
   */
  passKnown(room: WorldRoom): Odds {
    return this.readers.passKnown(room);
  }

  /**
   * The book as a table: the open book's own maps and `latest`, read where
   * they stand by its readers, or copied by the message that carries them to
   * a route read planned off this thread (`tableOdds`). One object for each
   * book, since the readers ask with every fight.
   */
  table(): OddsTable {
    const book = this.book;
    if (this.tabled?.book === book) return this.tabled.table;
    const table: OddsTable =
      book === null
        ? { open: false, mobs: NO_ODDS, lairs: NO_ODDS, latest: NO_ODDS }
        : { open: true, mobs: book.mobs, lairs: book.lairs, latest: this.latest };
    this.tabled = { book, table };
    return table;
  }

  /**
   * The lair fights asked for or read and not yet run for the character as it
   * stands (hunts and passes), the one part way among them.
   */
  get lairsLeft(): number {
    const book = this.book;
    if (book === null) return 0;
    const left = new Set<string>();
    for (const job of [...book.queue, ...book.soon]) {
      if (job.kind === 'lair' && !done(book, job)) left.add(job.key);
    }
    if (this.running?.book === book && this.running.job.kind === 'lair') {
      left.add(this.running.job.key);
    }
    return left.size;
  }

  /**
   * The lair fights the book holds for the character as it stands, as one
   * string: what it is run for and how many it has run. A run only adds a
   * fight, so the count moves whenever one comes in.
   */
  get lairsRun(): string {
    const book = this.book;
    if (book === null) return '-';
    return `${book.key}|${book.lairs.size}`;
  }

  /**
   * Which book the fights are read from: a number of its own for each book
   * opened, 0 while none is. A book put down and taken up again
   * (`survivalBooksKept`) is the same book; one opened afresh for the same
   * figures, after a reset or once the kept one was forgotten, is another,
   * and its fights are run again.
   */
  get opened(): number {
    return this.book?.opened ?? 0;
  }

  /**
   * How many fights the book holds, lairs and monsters fought alone: every
   * fight a route's run prices reads. A run only adds one, so within one book
   * (`opened`) a fight pending at one count may be in at the next, and one the
   * book holds never changes.
   */
  get fightsRun(): number {
    return (this.book?.lairs.size ?? 0) + (this.book?.mobs.size ?? 0);
  }

  reset(): void {
    this.cancel();
    this.book = null;
    this.keyed = null;
    this.kept.clear();
    this.latest.clear();
  }

  /** The settings moved: the key is built again, though the state did not move. */
  configure(): void {
    this.keyed = null;
  }

  dispose(): void {
    this.reset();
  }

  private keyOf(state: CharacterState): string {
    if (this.keyed?.state === state) return this.keyed.key;
    const key = `${this.errands.fitness(state)}#${this.setup.settingsKey(state)}`;
    this.keyed = { state, key };
    return key;
  }

  /**
   * The book for `key`: one kept from before, else a new one owing nothing
   * until something reads or asks. The book put down is kept, part-run fight
   * and all, the oldest past `survivalBooksKept` forgotten.
   */
  private open(key: string): void {
    this.cancel();
    const kept = this.kept.get(key);
    this.kept.delete(key);
    if (this.book !== null) {
      this.kept.set(this.book.key, this.book);
      for (const oldest of this.kept.keys()) {
        if (this.kept.size <= tuning().menace.survivalBooksKept) break;
        this.kept.delete(oldest);
      }
    }
    this.opens += 1;
    this.book = kept ?? {
      key,
      opened: this.opens,
      mobs: new Map(),
      lairs: new Map(),
      queue: [],
      asked: new Set(),
      told: new Set(),
      soon: [],
      readPending: new Set()
    };
  }

  /**
   * The next fight to set up: what a reader asked for, then what a search
   * read, the last read first.
   */
  private next(book: Book): Job | undefined {
    return book.queue.shift() ?? book.soon.pop();
  }

  /** Whether a fight asked for or read is still to be set up. */
  private owes(book: Book): boolean {
    return book.queue.length > 0 || book.soon.length > 0;
  }

  private promote(id: string, job: Job, tell: boolean): void {
    const book = this.book;
    if (book === null || book.asked.has(id)) return;
    book.asked.add(id);
    if (tell) book.told.add(id);
    book.queue.unshift(job);
    this.schedule();
  }

  private schedule(): void {
    const book = this.book;
    if (this.slice !== null || this.running !== null || book === null) return;
    if (!this.owes(book)) return;
    this.slice = setImmediate(() => {
      this.slice = null;
      this.work();
    });
  }

  /** Stops setting fights up, and hands the one with the simulator back to its book's queue. */
  private cancel(): void {
    if (this.slice !== null) clearImmediate(this.slice);
    this.slice = null;
    const running = this.running;
    if (running === null) return;
    this.running = null;
    running.drop();
    running.book.queue.unshift(running.job);
  }

  /**
   * Sets fights up until one goes to the simulator or the slice is spent: a
   * job that cannot be fought is recorded here. A key that moved stops it
   * for `refresh`.
   */
  private work(): void {
    const book = this.book;
    if (book === null) return;
    const began = performance.now();
    const budget = tuning().menace.survivalSliceMs;
    let told = false;
    while (this.owes(book) && performance.now() - began < budget) {
      const state = this.tracker.current;
      // The character moved under the book: open the one for the character there now.
      if (this.keyOf(state) !== book.key) {
        this.refresh(state);
        return;
      }
      const job = this.next(book);
      if (job === undefined) break;
      if (done(book, job)) continue;
      book.rested ??= this.setup.character(state, 'rested');
      const input = this.inputOf(state, job, book.rested);
      if ('kind' in input) {
        told = this.record(book, job, input) || told;
        continue;
      }
      this.running = {
        book,
        job,
        drop: this.simulator.run(input, (survival) => {
          this.running = null;
          const odds: Odds = survival === null ? UNRUN : { kind: 'run', survival };
          if (this.record(book, job, odds)) this.session.ran();
          this.schedule();
        })
      };
      break;
    }
    if (told) this.session.ran();
    this.schedule();
  }

  /** Writes a job's odds into its book, and a run as the fight's latest: whether a reader asked to be told. */
  private record(book: Book, job: Job, odds: Odds): boolean {
    if (job.kind === 'mob') book.mobs.set(job.name, odds);
    else book.lairs.set(job.key, odds);
    const id = idOf(job);
    if (odds.kind === 'run') this.latest.set(id, { ...odds, earlier: true });
    // One that can no longer be fought has no earlier run to answer with.
    else this.latest.delete(id);
    return book.told.delete(id);
  }

  /**
   * The job's fight against `character` (`state` rested) as the simulator
   * takes it, or what it comes to where none can be set up.
   */
  private inputOf(
    state: CharacterState,
    job: Job,
    character: FightCharacter | null
  ): Odds | SurvivalInput {
    const world = this.world;
    if (world === undefined || character === null) return UNRUN;
    let met: FightFoe[];
    let draw: number | undefined;
    if (job.kind === 'mob') {
      const entity = world.buildMobEntity(job.name, { at: null });
      if (entity.source === 'wire') return UNRUN;
      met = [{ name: job.name, subject: entity }];
    } else {
      /*
       * Everything it spawns, at its cap. Hunted, all of it is fought, and
       * what does not attack on sight joins only when struck; run past,
       * nothing is struck that does not swing first, so that never joins.
       */
      const standing = standingOf(state);
      met = world.lairEntities(job.room).map((entity) => ({
        name: entity.name,
        subject: entity,
        waits: waitsToBeStruck(entity, standing),
        ...(entity.gameLimit === undefined ? {} : { limit: entity.gameLimit })
      }));
      draw = parseLair(job.room.lair ?? '').max ?? 1;
    }
    if (met.length === 0) return UNRUN;
    // A lair's draw and a monster met alone come into the room with the fight, arrivals and all.
    return {
      ...character,
      ...this.setup.foes(state, character, met, 'arriving'),
      ...(draw === undefined ? {} : { draw }),
      ...(job.kind === 'lair' && job.way === 'pass' ? { passing: true } : {})
    };
  }
}

/** What a job is asked and told by. */
function idOf(job: Job): string {
  return job.kind === 'mob' ? mobFightId(job.name) : lairFightId(job.key);
}

/** Whether a job's odds are in its book. */
function done(book: Book, job: Job): boolean {
  if (job.kind === 'mob') return book.mobs.has(job.name);
  return book.lairs.has(job.key);
}

/** The book's odds as a record keeps them: the figures a report reads, not the whole run. */
function harmOdds(odds: Odds): HarmOdds {
  if (odds.kind !== 'run') return { kind: odds.kind };
  const { survives, rounds, lostMean, worstRound } = odds.survival;
  return { kind: 'run', survives, rounds: rounds.value, lostMean, worstRound };
}

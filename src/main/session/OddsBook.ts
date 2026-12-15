/**
 * Every monster and every lair's fight run for this character at full health
 * (todo 03), in the background: each fight is set up here, in slices of
 * `survivalSliceMs`, and run by the simulator (`FightSimulator`: worker
 * threads in the app), one at a time. Run again from the start
 * when the character's fitness or its heal and casting settings move (a level
 * gained, a helm put on); the last `survivalBooksKept` books are kept, so
 * figures that move back (a blessing lapsing and cast again) pick theirs up
 * where it was. What a reader asks for goes to the front, and what a route
 * search read while it was pending runs next, in every later book too. The Map
 * card's lair colours, the hunting grounds and the Combat card read it. See
 * mudengine-automation › *The verdict is also run as a fight*.
 */
import { mobRowName } from '../world/rowNames';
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
import { waitsToBeStruck, type Standing } from '../../shared/mobs';
import { realmLairs } from './realmLairs';
import { SlicedSimulator } from './slicedSimulator';
import type { FightSimulator } from '../../shared/simulator';
import type { HarmOdds, HarmPrediction } from '../../shared/harm';
import { mobTerms, worstModel } from '../../shared/mobRound';
import { simulateFight, type Odds, type SurvivalInput } from '../../shared/survival';
import { lairKey, parseLair, roomAddress, type WorldRoom } from '../../shared/world';
import { keptByParts } from '../../shared/keptByParts';

export type OddsWorld = Pick<
  WorldGraph,
  'mobNames' | 'buildMobEntity' | 'everyRoom' | 'lairEntities' | 'mobAsPrinted'
>;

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

/**
 * How a lair is met: hunted, every monster struck in turn, or run past, where
 * nobody is struck and what waits to be struck stays out of it (todo 31).
 */
type LairWay = 'hunt' | 'pass';

type Job =
  { kind: 'mob'; name: string } | { kind: 'lair'; key: string; room: WorldRoom; way: LairWay };

/**
 * A fight a search read while it was pending, as every book can be asked it:
 * a lair's key hangs on the standing (`lairJob`), so a lair is kept as the
 * room and the way it is met.
 */
type Wanted = { kind: 'mob'; name: string } | { kind: 'lair'; room: WorldRoom; way: LairWay };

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
  queue: Job[];
  /** Asked for by a reader: run first. A monster's is said when done; the verdict carries it. */
  readonly asked: Set<string>;
  readonly told: Set<string>;
  /**
   * Read by a search while pending: run after what a reader asked for and
   * before the rest of the realm, the last read first. Each is in `queue`
   * too, and nobody is told when one is done.
   */
  readonly soon: Job[];
  /** What `soon` has held, so a fight read again is not put there again. */
  readonly readPending: Set<string>;
}

const UNREAD: Odds = { kind: 'unread' };
const PENDING: Odds = { kind: 'pending' };
const UNRUN: Odds = { kind: 'unrun' };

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
   * The fights a search read while they were pending, the last read last:
   * what each new book runs first. Held on a host, the odds were started
   * again 79 times in 96 minutes and each time from the realm's first lair, so
   * the fights along a route were rarely in (2026-12-14). At most one entry
   * for each lair's way and each monster a search reads: a route search reads
   * the realm's own lairs and wanderers, so the realm bounds it.
   */
  private readonly wanted = new Map<string, Wanted>();
  private slice: NodeJS.Immediate | null = null;
  /** The fight with the simulator, and how to drop it. */
  private running: { book: Book; job: Job; drop: () => void } | null = null;
  /** The last `keyOf` answer and the state it was for; a state is never edited in place. */
  private keyed: { state: CharacterState; key: string } | null = null;

  constructor(
    parts: OddsBookParts,
    private readonly session: OddsBookSession
  ) {
    this.tracker = parts.tracker;
    this.world = parts.world;
    this.errands = parts.errands;
    this.setup = parts.setup;
    this.simulator = parts.simulator;
  }

  /**
   * Starts the book again when what it was run for moved. Asked on every
   * character change; it costs a string comparison when nothing did.
   */
  refresh(state: CharacterState): void {
    const world = this.world;
    if (world === undefined || state.phase !== 'in-game') return;
    if (!this.setup.readable(state)) {
      // Nothing is run for a character nobody has read, and nothing kept from one that was.
      if (this.book !== null) this.reset();
      return;
    }
    const key = this.keyOf(state);
    if (key !== this.book?.key) this.open(key, world);
    this.schedule();
  }

  /** One monster fought alone. */
  mob(name: string): Odds {
    if (this.book === null) return UNREAD;
    const row = this.rowOf(name);
    const known = this.book.mobs.get(row);
    if (known !== undefined) return known;
    const job: Job = { kind: 'mob', name: row };
    this.promote(idOf(job), job, true);
    return PENDING;
  }

  /**
   * One monster fought alone as the book holds it, queueing nothing new: a
   * route search weighs the wanderers of every room it expands (todo 25).
   * Every monster is owed from the book's start, so pending until its turn,
   * which a read brings forward (`readPending`).
   */
  mobKnown(name: string): Odds {
    if (this.book === null) return UNREAD;
    const row = this.rowOf(name);
    const known = this.book.mobs.get(row);
    if (known !== undefined) return known;
    const job: Job = { kind: 'mob', name: row };
    this.readPending(this.book, job, job);
    return PENDING;
  }

  /**
   * A fight owed that a search read before it was run: it runs after what a
   * reader asked for and before the rest of the realm, in this book and in
   * each opened after. Nothing is added to what is owed, and nobody is told.
   */
  private readPending(book: Book, job: Job, wanted: Wanted): void {
    // Read again, so the last to go: a book opened after starts with what was read last.
    const lasting = wantedId(wanted);
    this.wanted.delete(lasting);
    this.wanted.set(lasting, wanted);
    const id = idOf(job);
    if (book.readPending.has(id)) return;
    book.readPending.add(id);
    book.soon.push(job);
  }

  /** The realm's row behind a printed name, so one fight is run for every spelling. */
  private rowOf(name: string): string {
    return mobRowName(this.world, name);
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
   * A lair's fight as the book holds it, queueing nothing: a route search
   * touches every lair it expands, and queueing each would run fights for
   * rooms nobody walks (todo 23). Pending until `lair` has asked for it.
   */
  lairKnown(room: WorldRoom): Odds {
    return this.known(room, 'hunt');
  }

  /** A lair's fight: as many as it holds at its cap, drawn from its rows. */
  lair(room: WorldRoom): Odds {
    return this.asked(room, 'hunt');
  }

  /** `passKnown`'s queueing twin: a lair run past, as a route about to be read meets it. */
  pass(room: WorldRoom): Odds {
    return this.asked(room, 'pass');
  }

  /**
   * A lair run past as the book holds it, queueing nothing (`lairKnown`): the
   * same draw, with only the monsters that attack on sight swinging. Where
   * none of its monsters waits to be struck, it is the hunt's fight.
   */
  passKnown(room: WorldRoom): Odds {
    return this.known(room, 'pass');
  }

  private known(room: WorldRoom, way: LairWay): Odds {
    if (room.lair === undefined) return UNRUN;
    if (this.book === null) return UNREAD;
    const job = this.lairJob(room, way);
    const known = this.book.lairs.get(job.key);
    if (known !== undefined) return known;
    this.readPending(this.book, job, { kind: 'lair', room, way });
    return PENDING;
  }

  private asked(room: WorldRoom, way: LairWay): Odds {
    if (room.lair === undefined) return UNRUN;
    if (this.book === null) return UNREAD;
    const job = this.lairJob(room, way);
    const known = this.book.lairs.get(job.key);
    if (known !== undefined) return known;
    this.promote(idOf(job), job, false);
    return PENDING;
  }

  /**
   * A lair's job and the key its odds are kept under. A pass where nothing
   * waits to be struck is the hunt's fight, so it shares the hunt's key and
   * is never run twice. The book is per standing and per item held that a
   * monster spares its holder for (`Errands.fitness`), so who waits is fixed
   * for its life.
   */
  private lairJob(room: WorldRoom, way: LairWay): Job & { kind: 'lair' } {
    const key = lairKey(room.lair ?? '');
    return way === 'pass' && this.someWait(room, standingOf(this.tracker.current))
      ? passJob(key, room)
      : huntJob(key, room);
  }

  /** Whether some of what a lair spawns waits to be struck by a character of this standing. */
  private someWait(room: WorldRoom, standing: Standing): boolean {
    return (this.world?.lairEntities(room) ?? []).some((entity) =>
      waitsToBeStruck(entity, standing)
    );
  }

  /** The lair fights not yet run for the character as it stands (hunts and passes): those queued and the one part way. */
  get lairsLeft(): number {
    const book = this.book;
    if (book === null) return 0;
    const running = this.running?.book === book && this.running.job.kind === 'lair' ? 1 : 0;
    return running + book.queue.filter((job) => job.kind === 'lair' && !done(book, job)).length;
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
    this.wanted.clear();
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
   * The book for `key`: one kept from before, else a new one owing every lair
   * and monster. The book put down is kept, part-run fight and all, the
   * oldest past `survivalBooksKept` forgotten.
   */
  private open(key: string, world: OddsWorld): void {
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
    this.book = kept ?? { ...this.owed(world), key, opened: this.opens };
    this.takeUpReads(this.book);
  }

  /**
   * Puts what a search read pending, under any book, next in `book`, the last
   * read on top: a book taken up again has the reads made while it was put
   * down. Each is keyed as this book keys it; one already in is passed over
   * when its turn comes (`next`).
   */
  private takeUpReads(book: Book): void {
    book.soon.length = 0;
    book.readPending.clear();
    for (const wanted of this.wanted.values()) {
      const job: Job = wanted.kind === 'mob' ? wanted : this.lairJob(wanted.room, wanted.way);
      const id = idOf(job);
      // A pass where nothing waits is the hunt's fight: one job for the two reads.
      if (book.readPending.has(id)) continue;
      book.readPending.add(id);
      book.soon.push(job);
    }
  }

  /**
   * A new book's queue: every lair hunted, once per spawn list, then each run
   * past where some of it waits to be struck (the router prices a pass off
   * the book without queueing it), then every monster.
   */
  private owed(world: OddsWorld): Omit<Book, 'key' | 'opened'> {
    const state = this.tracker.current;
    return {
      mobs: new Map(),
      lairs: new Map(),
      // Its own copy: a book puts what is asked for at the front of its queue.
      queue: [...this.owedJobs(world, standingOf(state).alignment, state.inventory)],
      asked: new Set(),
      told: new Set(),
      soon: [],
      readPending: new Set()
    };
  }

  /**
   * The next fight to set up: what a reader asked for, then what a search
   * read while it was pending, the last read first, then the rest of the realm
   * in its order.
   */
  private next(book: Book): Job | undefined {
    const head = book.queue[0];
    if (head !== undefined && book.asked.has(idOf(head))) return book.queue.shift();
    for (let job = book.soon.pop(); job !== undefined; job = book.soon.pop()) {
      if (!done(book, job)) return job;
    }
    return book.queue.shift();
  }

  /**
   * Every lair hunted, its pass, then every monster, for a realm and what the
   * lairs' monsters read of the character (`waitsToBeStruck`: the alignment
   * and the pack). A buff that lapses moves the book's key and not these, and
   * walking every room again for each new book was a tenth of a status line
   * (2026-11-04). The lairs are the realm's and read once per world
   * (`realmLairs`); only which of them is run past is the character's.
   */
  private readonly owedJobs = keptByParts(
    2,
    (world: OddsWorld, _alignment: unknown, _pack: unknown): readonly Job[] => {
      const standing = standingOf(this.tracker.current);
      const lairs = realmLairs(world);
      return [
        ...lairs.map(({ key, room }): Job => huntJob(key, room)),
        // Its pass where some of it waits to be struck; the hunt's own fight where none does.
        ...lairs
          .filter(({ room }) => this.someWait(room, standing))
          .map(({ key, room }): Job => passJob(key, room)),
        ...world.mobNames().map((name): Job => ({ kind: 'mob', name }))
      ];
    }
  );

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
    if (book.queue.length === 0) return;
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
    while (book.queue.length > 0 && performance.now() - began < budget) {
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

  /** Writes a job's odds into its book: whether a reader asked to be told. */
  private record(book: Book, job: Job, odds: Odds): boolean {
    if (job.kind === 'mob') book.mobs.set(job.name, odds);
    else book.lairs.set(job.key, odds);
    return book.told.delete(idOf(job));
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

/** A lair hunted: all of what it spawns, fought. */
function huntJob(key: string, room: WorldRoom): Job & { kind: 'lair' } {
  return { kind: 'lair', key, room, way: 'hunt' };
}

/** A lair run past, kept apart from its hunt. */
function passJob(key: string, room: WorldRoom): Job & { kind: 'lair' } {
  return { kind: 'lair', key: `${key}#pass`, room, way: 'pass' };
}

/** What a job is asked and told by. */
function idOf(job: Job): string {
  if (job.kind === 'mob') return `mob:${job.name}`;
  return `lair:${job.key}`;
}

/** What a read is remembered by across books: the standing moves a lair's key, never its room's spawn list or the way it is met. */
function wantedId(wanted: Wanted): string {
  if (wanted.kind === 'mob') return `mob:${wanted.name}`;
  return `${wanted.way}:${lairKey(wanted.room.lair ?? '')}`;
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

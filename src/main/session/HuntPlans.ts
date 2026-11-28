/**
 * One character's hunting planner, behind its card (`shared/huntPlan.ts`):
 * the realm's simulator data with the shelf's loops as their laps are
 * planned, the playing character as the simulator reads it, the lair places
 * it cannot walk to, the saved characters, and each ask run through the pool
 * (`app/huntPool.ts`). A priced answer is kept by what was asked; of swaps,
 * a lair's search, a spot's scores and a pool's search, a newer ask of the
 * same kind replaces the one still running, which is answered null.
 */
import { ownAlignment, type CharacterState } from '../../shared/character';
import { canPrice, readHuntCharacter } from '../../shared/huntCharacter';
import type { HuntData, HuntLoop } from '../../shared/huntData';
import { characterFromFacts } from '../../shared/huntFacts';
import type { HuntSwaps } from '../../shared/huntGear';
import type {
  HuntEvaluateAsk,
  HuntEvaluateReply,
  HuntFound,
  HuntMembers,
  HuntScoreAsk,
  HuntScored,
  HuntSearchAllAsk,
  HuntSearchAsk,
  HuntSearchProgress,
  HuntSwapsAsk
} from '../../shared/huntPlan';
import {
  NO_HUNT_REALM,
  type HuntRealm,
  type HuntSelf,
  type HuntUnreached
} from '../../shared/huntRealm';
import { savedChanges, type HuntSaved, type HuntSavedChange } from '../../shared/huntSaved';
import { bestFirst, worthFullSearch } from '../../shared/huntWork';
import { errorMessage } from '../../shared/values';
import { roomAddress, type RoomId } from '../../shared/world';
import type { HuntAnswer, HuntJob, HuntRunner, HuntShelf } from '../app/huntBench';
import { t } from '../app/i18n';
import { tuning } from '../app/tuning';
import type { BuiltHunt } from '../world/huntIndex';
import { huntDataOf, huntLoopsOf, type ShelfLap } from '../world/huntLoops';
import { openingLevels } from './gatedGrounds';
import { alignOf, factsOfCharacter } from './huntSelf';

function changeWord(change: HuntSavedChange): string {
  switch (change.kind) {
    case 'added':
      return t('notices.huntPlans.change.added', { name: change.name });
    case 'removed':
      return t('notices.huntPlans.change.removed', { name: change.name });
    case 'renamed':
      return t('notices.huntPlans.change.renamed', { name: change.name, was: change.was });
    case 'sheet':
      return t('notices.huntPlans.change.sheet', { name: change.name });
    case 'gear':
      return t('notices.huntPlans.change.gear', { name: change.name });
    case 'settings':
      return t('notices.huntPlans.change.settings', { name: change.name });
    case 'card':
      return t('notices.huntPlans.change.card');
    default: {
      const unhandled: never = change;
      return String(unhandled);
    }
  }
}

export interface HuntPlansParts {
  runner: HuntRunner;
  /** The file the character's realm was read from; null with no realm, or one with no file. */
  file(): string | null;
  /** The shelf's loops with their planned laps (`SessionLaps.laps`); null where none can be planned. */
  laps(): Promise<readonly ShelfLap[] | null>;
  character(): CharacterState;
  reach: {
    /** Every room the character can walk to from `from` as it stands (`Errands.reachNow`). */
    reachNow(from: RoomId): ReadonlyMap<RoomId, number>;
    /** What decides a way for the character as it stands (`Errands.reachKey`). */
    reachKey(): string;
    /** The same rooms were the character `level` (`navigation/reach.ts`). */
    reachAt(from: RoomId, level: number): ReadonlyMap<RoomId, number>;
  };
  /** The saved characters of the realm played; undefined with no realm to keep them against. */
  saved(): { readonly saved: HuntSaved; save(saved: HuntSaved): void } | undefined;
  /** How far a pool's search has got, for the card. */
  progress(progress: HuntSearchProgress): void;
  say(message: string): void;
  /** The character's activity record, written before a save is. */
  record(text: string): void;
}

/** The asks of which only the newest runs. */
type Replaced = 'swaps' | 'search' | 'score' | 'searchAll';

interface Asked<A> {
  readonly answer: Promise<A | null>;
  drop(): void;
}

/** One realm file's tables, the loops the card was last told, and what was priced over them. */
interface Realm {
  readonly file: string;
  readonly built: Promise<BuiltHunt | null>;
  /** The laps the loops were made from: undefined before any were planned, null where none can be. */
  laps: readonly ShelfLap[] | null | undefined;
  loops: readonly HuntLoop[];
  stamp: number;
  data: { readonly stamp: number; readonly data: HuntData } | null;
  /** The level that opens each lair place asked about, while what decides a way (`reachKey`) holds. */
  opens: { readonly key: string; readonly levels: Map<string, number | null> } | null;
  readonly priced: Map<string, Asked<HuntEvaluateReply>>;
}

/** Names a shelf's loops to every worker's bench, which the sessions share, so no two shelves share one. */
let stamps = 0;

const BLANK = readHuntCharacter(null);
export class HuntPlans {
  private held: Realm | null = null;
  /** The laps last planned, taken up by the next `realm`; undefined until a plan has finished. */
  private planned: readonly ShelfLap[] | null | undefined = undefined;
  private planningLaps = false;
  /** A failed plan is said once, until one succeeds. */
  private lapsFailureSaid = false;
  private readonly inFlight = new Set<() => void>();
  private readonly latest: Record<Replaced, (() => void) | null> = {
    swaps: null,
    search: null,
    score: null,
    searchAll: null
  };
  private disposed = false;

  constructor(private readonly parts: HuntPlansParts) {}

  /**
   * What the card needs once: the data with the loops planned so far, and
   * every ask after is priced over those loops until the next `realm`.
   */
  async realm(): Promise<HuntRealm> {
    const saved = this.parts.saved()?.saved ?? NO_HUNT_REALM.saved;
    const realm = this.realmNow();
    const built = realm === null ? null : await realm.built;
    if (realm === null || built === null || this.disposed) return { ...NO_HUNT_REALM, saved };
    this.planLaps();
    if (this.planned !== realm.laps) {
      realm.laps = this.planned;
      realm.loops = huntLoopsOf(built, this.planned ?? []);
      realm.stamp = ++stamps;
    }
    if (realm.data?.stamp !== realm.stamp) {
      realm.data = { stamp: realm.stamp, data: huntDataOf(built, realm.loops) };
    }
    const { data } = realm.data;
    return {
      data,
      planning: realm.laps === undefined,
      unreached: this.unreached(realm, data),
      self: this.self(data),
      saved
    };
  }

  evaluate(ask: HuntEvaluateAsk): Promise<HuntEvaluateReply | null> {
    const realm = this.realmNow();
    if (realm === null) return Promise.resolve(null);
    const key = `${realm.stamp}#${JSON.stringify(ask)}`;
    const had = realm.priced.get(key);
    // Taken out and put back, so the map's order stays the order last asked.
    realm.priced.delete(key);
    const asked =
      had ??
      this.job({ kind: 'evaluate', shelf: shelfOf(realm), ask }, (done) =>
        done.kind === 'evaluate' ? done.reply : null
      );
    realm.priced.set(key, asked);
    if (had === undefined) {
      // An answer that never came is asked again, not kept.
      void asked.answer.then((reply) => {
        if (reply === null && realm.priced.get(key) === asked) realm.priced.delete(key);
      });
    }
    for (const [oldest, old] of realm.priced) {
      if (realm.priced.size <= Math.max(1, tuning().hunting.plansKept)) break;
      realm.priced.delete(oldest);
      // One still waiting for a worker is dropped, so asks nobody keeps do not queue without end.
      old.drop();
    }
    return asked.answer;
  }

  swaps(ask: HuntSwapsAsk): Promise<HuntSwaps | null> {
    return this.newest('swaps', (shelf) =>
      this.job({ kind: 'swaps', shelf, ask }, (done) => (done.kind === 'swaps' ? done.reply : null))
    );
  }

  search(ask: HuntSearchAsk): Promise<HuntFound | null> {
    return this.newest('search', (shelf) => this.searching(shelf, ask));
  }

  score(ask: HuntScoreAsk): Promise<readonly HuntScored[] | null> {
    return this.newest('score', (shelf) =>
      this.job({ kind: 'score', shelf, ask }, (done) => (done.kind === 'score' ? done.reply : null))
    );
  }

  /**
   * A quick search of every lair in the pool, side by side, then a full
   * search of the best four from the gear each quick search found, best
   * first. Progress is said as each lair's quick search finishes.
   */
  searchAll(ask: HuntSearchAllAsk): Promise<readonly HuntFound[] | null> {
    return this.newest('searchAll', (shelf) => {
      const drops: Array<() => void> = [];
      let dropped = false;
      const [lead, ...mates] = ask.members;
      const search = (members: HuntMembers, lair: string, quick: boolean) => {
        const { excluded, noLimited } = ask;
        const asked = this.searching(shelf, { members, excluded, noLimited, lair, quick });
        drops.push(asked.drop);
        return asked.answer;
      };
      const run = async (): Promise<readonly HuntFound[] | null> => {
        let done = 0;
        const quick = await Promise.all(
          ask.pool.map(async (lair) => {
            const found = await search(ask.members, lair, true);
            done += 1;
            if (!dropped) this.parts.progress({ done, of: ask.pool.length, lair });
            return found;
          })
        );
        if (dropped) return null;
        const finals = await Promise.all(
          worthFullSearch(quick).map((found) =>
            search([{ ...lead, gear: found.gear }, ...mates], found.lair, false)
          )
        );
        return dropped ? null : bestFirst(finals);
      };
      return {
        answer: run(),
        drop: () => {
          dropped = true;
          for (const drop of drops) drop();
        }
      };
    });
  }

  /** Keeps the saved characters; false where there is no realm to keep them against, which is said. */
  save(saved: HuntSaved): boolean {
    const book = this.parts.saved();
    if (book === undefined) {
      this.parts.say(t('notices.huntPlans.noRealm'));
      return false;
    }
    // Recorded before it is written: who changed and how, by name, never a figure.
    this.parts.record(
      t('notices.huntPlans.saving', {
        changes:
          savedChanges(book.saved, saved).map(changeWord).join('; ') ||
          t('notices.huntPlans.change.none')
      })
    );
    book.save(saved);
    return true;
  }

  /** Drops every ask still running, each answered null, and answers every later one null. */
  dispose(): void {
    this.disposed = true;
    for (const drop of [...this.inFlight]) drop();
  }

  /** The realm the character plays now; what was held for another file is let go. */
  private realmNow(): Realm | null {
    const file = this.parts.file();
    if (file === null || this.disposed) return null;
    if (this.held?.file !== file) {
      const built = this.job({ kind: 'tables', file }, (done) =>
        done.kind === 'tables' ? done.reply : null
      ).answer;
      this.planned = undefined;
      this.held = {
        file,
        built,
        laps: undefined,
        loops: [],
        stamp: ++stamps,
        data: null,
        opens: null,
        priced: new Map()
      };
    }
    return this.held;
  }

  /** Asks for the shelf's laps, one ask at a time; the next `realm` takes up what comes back. */
  private planLaps(): void {
    if (this.planningLaps) return;
    this.planningLaps = true;
    const file = this.parts.file();
    this.parts
      .laps()
      .then(
        (laps) => {
          this.lapsFailureSaid = false;
          return laps;
        },
        (error: unknown) => {
          const said = this.lapsFailureSaid;
          this.lapsFailureSaid = true;
          if (!said) {
            this.parts.say(t('notices.huntPlans.lapsFailed', { error: errorMessage(error) }));
          }
          return null;
        }
      )
      .then((laps) => {
        this.planningLaps = false;
        // Laps planned over a realm since swapped are another realm's rooms.
        if (this.parts.file() === file) this.planned = laps;
      })
      // `say` threw: nothing is left to tell, and the next `realm` asks again.
      .catch(() => {
        this.planningLaps = false;
      });
  }

  /** One lair's gear search. */
  private searching(shelf: HuntShelf, ask: HuntSearchAsk): Asked<HuntFound> {
    return this.job({ kind: 'search', shelf, ask }, (done) =>
      done.kind === 'search' ? done.reply : null
    );
  }

  /** Starts an ask of a kind only the newest of which runs, dropping the one before it first. */
  private newest<A>(kind: Replaced, start: (shelf: HuntShelf) => Asked<A>): Promise<A | null> {
    const realm = this.realmNow();
    if (realm === null) return Promise.resolve(null);
    this.latest[kind]?.();
    const asked = start(shelfOf(realm));
    this.latest[kind] = asked.drop;
    return asked.answer;
  }

  /** One job through the pool: its reply as `take` reads it, null where it failed, was dropped or is another kind's. */
  private job<A>(job: HuntJob, take: (done: HuntAnswer) => A | null): Asked<A> {
    let settle: (value: A | null) => void = () => undefined;
    const answer = new Promise<A | null>((resolve) => {
      settle = resolve;
    });
    let stop: () => void = () => undefined;
    const drop = (): void => {
      this.inFlight.delete(drop);
      stop();
      settle(null);
    };
    this.inFlight.add(drop);
    stop = this.parts.runner.run(job, (done) => {
      this.inFlight.delete(drop);
      settle(done === null ? null : take(done));
    });
    return { answer, drop };
  }

  /** The lair places with no room the character can walk to, each with the least level that opens it. */
  private unreached(realm: Realm, data: HuntData): HuntUnreached[] | null {
    const state = this.parts.character();
    const here = roomAddress(state.room);
    if (here === null) return null;
    const reach = this.parts.reach.reachNow(here);
    const shut = data.lairs.filter((lair) => !lair.rs.some((room) => reach.has(room)));
    const level = state.progress.level;
    // With the level unread nothing says which level opens a place.
    if (level === null) return shut.map((lair) => ({ g: lair.g, opens: null }));
    const key = this.parts.reach.reachKey();
    if (realm.opens?.key !== key) realm.opens = { key, levels: new Map() };
    const { levels } = realm.opens;
    const unknown = new Map(
      shut.flatMap((lair) => (levels.has(lair.g) ? [] : [[lair.g, lair.rs] as const]))
    );
    if (unknown.size > 0) {
      const sweeps = new Map<number, ReadonlyMap<RoomId, number>>();
      const sweep = (at: number): ReadonlyMap<RoomId, number> => {
        const swept = sweeps.get(at) ?? this.parts.reach.reachAt(here, at);
        sweeps.set(at, swept);
        return swept;
      };
      for (const [g, at] of openingLevels(unknown, level, sweep)) levels.set(g, at);
    }
    return shut.map((lair) => ({ g: lair.g, opens: levels.get(lair.g) ?? null }));
  }

  /** The playing character off its sheet; null until one has given a level, a class and the six stats. */
  private self(data: HuntData): HuntSelf | null {
    const state = this.parts.character();
    const start = { ...BLANK, align: alignOf(ownAlignment(state)) };
    const { char, gear, found, missing } = characterFromFacts(
      data,
      start,
      {},
      factsOfCharacter(state)
    );
    if (state.name === null || char.cls === null || !canPrice(char)) return null;
    return { name: state.name, char, gear, found, missing };
  }
}

const shelfOf = (realm: Realm): HuntShelf => ({
  file: realm.file,
  loops: realm.loops,
  stamp: realm.stamp
});

/**
 * One character's hunting planner, behind its card (`shared/huntPlan.ts`):
 * the realm's simulator data with the shelf's loops as their laps are
 * planned, the playing character as the simulator reads it, the lair places
 * it cannot walk to, the saved characters, and each ask run through the pool
 * (`world/huntPool.ts`). A priced answer is kept by what was asked; of swaps,
 * a lair's search, a spot's scores and a pool's search, a newer ask of the
 * same kind replaces the one still running, which is answered null.
 */
import path from 'node:path';

import { joinedMembers, ownAlignment, type CharacterState } from '../../shared/character';
import { canPrice, readHuntCharacter } from '../../shared/huntCharacter';
import type { HuntData, HuntLoop } from '../../shared/huntData';
import { characterFromFacts } from '../../shared/huntFacts';
import type { HuntSwaps } from '../../shared/huntGear';
import {
  hydrate,
  type HuntEvaluated,
  type HuntEvaluateAsk,
  type HuntEvaluateReply,
  type HuntFound,
  type HuntMembers,
  type HuntScoreAsk,
  type HuntScored,
  type HuntSearchAllAsk,
  type HuntSearchAsk,
  type HuntSearchProgress,
  type HuntSwapsAsk
} from '../../shared/huntPlan';
import {
  NO_HUNT_REALM,
  type HuntRealm,
  type HuntSelf,
  type HuntUnreached
} from '../../shared/huntRealm';
import { savedChanges, type HuntSaved, type HuntSavedChange } from '../../shared/huntSaved';
import { lapInReach } from '../../shared/huntSpots';
import type { HuntPlayed } from '../../shared/weaponSwings';
import { bestFirst, worthFullSearch } from '../../shared/huntWork';
import { errorMessage } from '../../shared/values';
import { roomAddress, type RoomId } from '../../shared/world';
import type { HuntAnswer, HuntJob, HuntRunner, HuntShelf } from '../world/huntBench';
import { t } from '../app/i18n';
import { nextTurn } from '../app/nextTurn';
import { tuning } from '../app/tuning';
import type { BuiltHunt } from '../world/huntIndex';
import {
  huntDataOf,
  huntLoopsOf,
  NO_HUNT_EXTRA,
  type HuntExtra,
  type ShelfLap
} from '../world/huntLoops';
import { openingSearch } from './gatedGrounds';
import { RATING_PENDING, type HuntRater, type HuntRating } from './huntRater';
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
  /** What the session learned of its realm while playing: rooms timed refilling, and refills timed. */
  extra(tables: BuiltHunt): HuntExtra;
  character(): CharacterState;
  /** Whether a smash was seen to land or `abil` lists it (`Errands.knowsSmash`). */
  knowsSmash(): boolean;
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
  /** Whether `drop` is why the answer is null: an ask let go, as against one that failed. */
  dropped(): boolean;
}

/** The extra's content as one string, whatever order its delays were written in. */
const extraKey = (extra: HuntExtra): string =>
  JSON.stringify([extra.lairs, Object.entries(extra.delays).sort(([a], [b]) => (a < b ? -1 : 1))]);
const NO_EXTRA_KEY = extraKey(NO_HUNT_EXTRA);

/** One realm file's tables, the loops the card was last told, and what was priced over them. */
interface Realm {
  readonly file: string;
  readonly built: Promise<BuiltHunt | null>;
  /** `built` once it has answered: undefined while the file is read, null for a file with no tables. */
  tables: BuiltHunt | null | undefined;
  /** The laps the loops were made from: undefined before any were planned, null where none can be. */
  laps: readonly ShelfLap[] | null | undefined;
  loops: readonly HuntLoop[];
  /** What the session had learned at the last `realm`, and its content as `extraKey` gives it. */
  extra: HuntExtra;
  extraKey: string;
  stamp: number;
  data: { readonly stamp: number; readonly data: HuntData } | null;
  /** The level that opens each lair place asked about, while what decides a way (`reachKey`) holds. */
  opens: { readonly key: string; readonly levels: Map<string, number | null> } | null;
  readonly priced: Map<string, Asked<HuntEvaluateReply>>;
  /** The ratings read back whole, by the key they were priced under, and the keys still being priced. */
  readonly rated: Map<string, HuntEvaluated>;
  readonly rating: Set<string>;
  /** How many asks for a rating failed one after another, by its key; none once one answers. */
  readonly failed: Map<string, number>;
}

/** Names a shelf's loops and extra to every worker's bench, which the sessions share, so no two shelves share one. */
let stamps = 0;

const BLANK = readHuntCharacter(null);
export class HuntPlans implements HuntRater {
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
   * What the card needs once: the data with the loops planned so far and
   * what the session has learned so far, and every ask after is priced over
   * those until the next `realm`.
   */
  async realm(): Promise<HuntRealm> {
    const saved = this.parts.saved()?.saved ?? NO_HUNT_REALM.saved;
    const realm = this.realmNow();
    const built = realm === null ? null : await realm.built;
    if (realm === null || built === null || this.disposed) return { ...NO_HUNT_REALM, saved };
    const data = this.takeUp(realm, built);
    const loopsShut = this.loopsShut(realm);
    return {
      data,
      planning: realm.laps === undefined,
      loopsShut,
      unreached: await this.unreached(realm, data),
      self: this.self(data, this.parts.character()),
      saved
    };
  }

  /**
   * The realm's data with the laps planned so far and what the session has
   * learned so far. The shelf's stamp moves only when one of them changed,
   * so nothing is priced again for an ask that changed nothing.
   */
  private takeUp(realm: Realm, built: BuiltHunt): HuntData {
    this.planLaps();
    if (this.planned !== realm.laps) {
      realm.laps = this.planned;
      realm.loops = huntLoopsOf(built, this.planned ?? []);
      realm.stamp = ++stamps;
    }
    const extra = this.parts.extra(built);
    if (extra !== realm.extra) {
      const key = extraKey(extra);
      // The same content in a new object is the same shelf: nothing is priced again.
      if (key !== realm.extraKey) realm.stamp = ++stamps;
      realm.extra = extra;
      realm.extraKey = key;
    }
    return this.dataOf(realm, built);
  }

  /** The tables with the loops and the extra last taken up, made once a stamp. */
  private dataOf(realm: Realm, built: BuiltHunt): HuntData {
    if (realm.data?.stamp !== realm.stamp) {
      realm.data = {
        stamp: realm.stamp,
        data: huntDataOf(built, realm.loops, realm.extra)
      };
    }
    return realm.data.data;
  }

  /**
   * The playing character over its realm's tables, for damage worked out with
   * no lair in it (`weaponSwings`): no lap is planned for it. Null where the
   * tables or the sheet are not read.
   */
  async played(): Promise<HuntPlayed | null> {
    const realm = this.realmNow();
    const built = realm === null ? null : await realm.built;
    if (realm === null || built === null || this.disposed) return null;
    const data = this.dataOf(realm, built);
    const self = this.self(data, this.parts.character());
    return self === null ? null : { data, self };
  }

  /**
   * `state` rated at every lair place and loop, with the party members a
   * saved character is named for (the game's names, whatever their case)
   * rated beside it. Answered from what was kept; where nothing was, the ask
   * is started and the answer is pending. A hunt that never opened the card
   * is rated the same way, since the laps and the session's extra are taken
   * up here as `realm` takes them.
   */
  rated(state: CharacterState): HuntRating {
    const realm = this.realmNow();
    if (realm === null) return { kind: 'none', why: 'no-world' };
    if (realm.tables === undefined) return RATING_PENDING;
    if (realm.tables === null) return { kind: 'none', why: 'old-world' };
    const data = this.takeUp(realm, realm.tables);
    // Rated without its loops, a hunt would set off for a lair a loop then outranks.
    if (realm.laps === undefined) return RATING_PENDING;
    const self = this.self(data, state);
    if (self === null) return { kind: 'none', why: 'sheet-unread' };
    const saved = this.parts.saved()?.saved ?? NO_HUNT_REALM.saved;
    const sheets = new Map(saved.chars.map((one) => [one.name.toLowerCase(), one]));
    const mates: HuntMembers[number][] = [];
    const unrated: string[] = [];
    for (const { name } of joinedMembers(state)) {
      const sheet = sheets.get(name.toLowerCase());
      const gear = sheet?.sets[sheet.active]?.gear;
      if (sheet === undefined || gear === undefined) unrated.push(name);
      else mates.push({ name, char: sheet.char, gear });
    }
    const members: HuntMembers = [{ name: self.name, char: self.char, gear: self.gear }, ...mates];
    const ask: HuntEvaluateAsk = { members, rounds: saved.rounds };
    const key = `${realm.stamp}#${JSON.stringify(ask)}`;
    const { name } = self;
    const evaluated = realm.rated.get(key);
    if (evaluated !== undefined) {
      // Taken out and put back, as `asking` does: the rating read on every line is the last to go.
      realm.rated.delete(key);
      realm.rated.set(key, evaluated);
      const rated = members.map((member) => member.name);
      return { kind: 'rated', data, evaluated, laps: realm.laps ?? [], rated, unrated };
    }
    const { ratingFailuresMost } = tuning().hunting;
    if ((realm.failed.get(key) ?? 0) >= Math.max(1, ratingFailuresMost)) {
      return { kind: 'none', why: 'failed' };
    }
    if (!realm.rating.has(key)) {
      realm.rating.add(key);
      const asked = this.asking(realm, ask);
      void asked.answer
        .then((reply) => {
          realm.rating.delete(key);
          // An ask let go for newer ones never ran: it is asked again, and is no failure.
          if (reply === null && asked.dropped()) return;
          const back = reply === null ? null : hydrate(data, reply);
          // No answer (the pool said why), or one naming a lair or loop the shelf does not hold.
          if (back === null) return noteFailure(realm, key);
          realm.failed.delete(key);
          realm.rated.set(key, back);
          for (const oldest of realm.rated.keys()) {
            if (realm.rated.size <= Math.max(1, tuning().hunting.plansKept)) break;
            realm.rated.delete(oldest);
          }
        })
        .catch((error: unknown) => {
          realm.rating.delete(key);
          noteFailure(realm, key);
          this.parts.say(t('notices.huntPlans.ratingFailed', { name, error: errorMessage(error) }));
        })
        // `say` threw: nothing is left to tell, and the failure is counted already.
        .catch(() => undefined);
    }
    return RATING_PENDING;
  }

  evaluate(ask: HuntEvaluateAsk): Promise<HuntEvaluateReply | null> {
    const realm = this.realmNow();
    return realm === null ? Promise.resolve(null) : this.asking(realm, ask).answer;
  }

  /** One evaluation over the realm's shelf, from the ask kept under its key or started now. */
  private asking(realm: Realm, ask: HuntEvaluateAsk): Asked<HuntEvaluateReply> {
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
    return asked;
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
        },
        dropped: () => dropped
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
      const built = this.job({ kind: 'tables', file }, (done) => {
        if (done.kind !== 'tables') return null;
        // Once a file: `held` keeps the answer for as long as the character plays it.
        if (done.old)
          this.parts.say(t('notices.huntPlans.oldWorld', { file: path.basename(file) }));
        return done.reply;
      }).answer;
      this.planned = undefined;
      const held: Realm = {
        file,
        built,
        tables: undefined,
        laps: undefined,
        loops: [],
        extra: NO_HUNT_EXTRA,
        extraKey: NO_EXTRA_KEY,
        stamp: ++stamps,
        data: null,
        opens: null,
        priced: new Map(),
        rated: new Map(),
        rating: new Set(),
        failed: new Map()
      };
      void built.then((tables) => {
        held.tables = tables;
      });
      this.held = held;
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
    let dropped = false;
    const drop = (): void => {
      // Only an ask still waiting is let go; one already answered was not dropped.
      if (this.inFlight.delete(drop)) dropped = true;
      stop();
      settle(null);
    };
    this.inFlight.add(drop);
    stop = this.parts.runner.run(job, (done) => {
      this.inFlight.delete(drop);
      settle(done === null ? null : take(done));
    });
    return { answer, drop, dropped: () => dropped };
  }

  /**
   * The lair places with no room the character can walk to, each with the
   * least level that opens it. A turn of the thread is given back after each
   * sweep: 14 whole-realm sweeps of about 28 ms on Paradigm (2026-11-28).
   * Null where the room is not known, or what decides a way moved under it.
   */
  private async unreached(realm: Realm, data: HuntData): Promise<HuntUnreached[] | null> {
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
    const search = openingSearch(unknown, level);
    let step = search.next();
    while (!step.done) {
      const swept = this.parts.reach.reachAt(here, step.value);
      await nextTurn();
      // The sweeps so far are another character's reach now; the next ask starts over.
      if (this.disposed || this.parts.reach.reachKey() !== key) return null;
      step = search.next(swept);
    }
    for (const [g, at] of step.value) levels.set(g, at);
    return shut.map((lair) => ({ g: lair.g, opens: levels.get(lair.g) ?? null }));
  }

  /** The loops whose lap the character cannot walk now, as the survey leaves them out; null where its room is not known. */
  private loopsShut(realm: Realm): string[] | null {
    const here = roomAddress(this.parts.character().room);
    if (here === null) return null;
    const reach = this.parts.reach.reachNow(here);
    return (realm.laps ?? [])
      .filter((lap) => !lapInReach(lap.lap.rooms, reach))
      .map((lap) => lap.name);
  }

  /** A character off its sheet; null until one has given a name, a level, a class and the six stats. */
  private self(data: HuntData, state: CharacterState): HuntSelf | null {
    const start = { ...BLANK, align: alignOf(ownAlignment(state)) };
    const { char, gear, found, missing } = characterFromFacts(
      data,
      start,
      {},
      factsOfCharacter(state, this.parts.knowsSmash())
    );
    if (state.name === null || char.cls === null || !canPrice(char)) return null;
    return { name: state.name, char, gear, found, missing };
  }
}

/** One more failed ask for the rating under `key`, the counts kept for as many keys as ratings are. */
function noteFailure(realm: Realm, key: string): void {
  const count = (realm.failed.get(key) ?? 0) + 1;
  realm.failed.delete(key);
  realm.failed.set(key, count);
  for (const oldest of realm.failed.keys()) {
    if (realm.failed.size <= Math.max(1, tuning().hunting.plansKept)) break;
    realm.failed.delete(oldest);
  }
}

const shelfOf = (realm: Realm): HuntShelf => ({
  file: realm.file,
  loops: realm.loops,
  extra: realm.extra,
  stamp: realm.stamp
});

/**
 * One character's hunting planner in the window: what main said of its realm,
 * who is rated, each of that character's gear sets priced, the saved
 * characters and the card's filters. The card and its slide-outs read one
 * store, so a spot chosen on the card is the spot the slide-out shows.
 *
 * Nothing heavy runs here: pricing, gear searches and swap scoring are asked
 * of main (`IpcApi.hunt*`), and an edit is priced and saved once it has
 * settled, never on each keystroke. `huntView.ts` derives the rows.
 */
import { GearChecks, type GearJob } from './huntGearChecks';
import { t } from './i18n';
import { seedLairs } from './huntNeeds';
import { SPOT_PAGE, START, type HuntPlanState } from './huntPlanState';
import { searchPool } from './huntPool';
import { PricedSets } from './huntPriced';
import { LairSearch } from './huntLairSearch';
import {
  activeGear,
  blankCharacter,
  freshId,
  membersOf,
  recordFor,
  SELF_ID,
  withCharacter,
  withoutCharacter,
  withParty,
  withSet,
  withSetAt
} from './huntRated';
import { kindOfLair, type SpotRow } from './huntRows';
import { HuntViews, type HuntView } from './huntView';
import { tuning } from './tuning';
import { wearing, type HuntGear, type HuntSlotId } from '@shared/huntCharacter';
import { index, type HuntData } from '@shared/huntData';
import { characterFromFacts, type HuntFound as HuntSheetFound } from '@shared/huntFacts';
import type { HuntSwaps } from '@shared/huntGear';
import { factsFromPaste } from '@shared/huntPaste';
import type { HuntMembers, HuntSpot } from '@shared/huntPlan';
import type { HuntRealm } from '@shared/huntRealm';
import {
  type HuntKind,
  type HuntSaved,
  type HuntSavedCharacter,
  type HuntSavedFilter,
  type HuntSort
} from '@shared/huntSaved';
import type { IpcApi, SessionId } from '@shared/ipc';
import { errorMessage, sameJson } from '@shared/values';

export type HuntApi = Pick<
  IpcApi,
  | 'huntRealm'
  | 'huntEvaluate'
  | 'huntSwaps'
  | 'huntSearch'
  | 'huntScore'
  | 'huntSearchAll'
  | 'huntSave'
  | 'onHuntSearch'
>;

/** Whether two answers hold the same tables and loops, so the one already held can stay. */
function sameData(a: HuntData | null, b: HuntData | null): boolean {
  if (a === null || b === null) return a === b;
  return (
    a.rules === b.rules &&
    a.items.length === b.items.length &&
    a.monsters.length === b.monsters.length &&
    a.lairs.length === b.lairs.length &&
    a.lairs.every((lair, at) => lair.g === b.lairs[at]?.g && lair.lw === b.lairs[at]?.lw) &&
    sameJson(a.loops, b.loops)
  );
}

/** `next` with every part that says what `had` said kept as `had`'s object, so nothing downstream is redone. */
function settled(had: HuntRealm | null, next: HuntRealm): HuntRealm {
  if (had === null) return next;
  return {
    data: sameData(had.data, next.data) ? had.data : next.data,
    planning: next.planning,
    unreached: sameJson(had.unreached, next.unreached) ? had.unreached : next.unreached,
    loopsShut: sameJson(had.loopsShut, next.loopsShut) ? had.loopsShut : next.loopsShut,
    self: sameJson(had.self, next.self) ? had.self : next.self,
    saved: next.saved
  };
}

export class HuntPlanStore {
  private state: HuntPlanState = START;
  private readonly listeners = new Set<() => void>();
  private readonly views = new HuntViews();
  private readonly checks: GearChecks;
  private readonly priced: PricedSets;
  private readonly search: LairSearch;
  private checkedFor = '';
  private checksData: HuntData | null = null;
  private pricedKeys: readonly (string | null)[] = [];
  private selfStamp = '';
  private watchers = 0;
  private asking = false;
  private askAgain = false;
  private askedAt = 0;
  private askTimer: ReturnType<typeof setTimeout> | undefined;
  private priceTimer: ReturnType<typeof setTimeout> | undefined;
  private saveTimer: ReturnType<typeof setTimeout> | undefined;
  private priceGen = 0;
  private unsaved = false;
  private disposed = false;

  constructor(
    private readonly api: HuntApi,
    readonly session: SessionId
  ) {
    this.checks = new GearChecks(
      {
        search: (lair, gear, quick) => this.searchLair(lair, gear, quick),
        score: (spot, gears) => this.scoreSpot(spot, gears)
      },
      (checks) => this.set({ checks })
    );
    this.priced = new PricedSets((ask) => api.huntEvaluate(session, ask));
    this.search = new LairSearch(api, session, (search) => this.set({ search }));
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  readonly getView = (): HuntView => this.views.of(this.state, t('cards.hunting.wearingNow'));

  private set(patch: Partial<HuntPlanState>): void {
    if (this.disposed) return;
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }

  // ---- main's answer about the realm

  /** A card or a slide-out is on screen: main is asked, and asked again while the loops are planned. */
  watch(): () => void {
    this.watchers += 1;
    if (this.watchers === 1) this.askSoon(0);
    return () => {
      this.watchers -= 1;
      if (this.watchers === 0) clearTimeout(this.askTimer);
    };
  }

  /** The tab's character as the card knows it: a new name, level, room or worn item asks main again. */
  noteSelf(name: string | null, stamp: string): void {
    if (name !== this.state.selfName) this.set({ selfName: name });
    if (stamp === this.selfStamp) return;
    this.selfStamp = stamp;
    if (this.state.realm !== null) this.askSoon(this.askedAt + tuning().huntReaskMs - Date.now());
  }

  private askSoon(wait: number): void {
    clearTimeout(this.askTimer);
    if (this.disposed || this.watchers === 0) return;
    this.askTimer = setTimeout(() => void this.ask(), Math.max(0, wait));
  }

  private async ask(): Promise<void> {
    if (this.disposed) return;
    // What moved while main was answering is asked about once that answer is in.
    if (this.asking) {
      this.askAgain = true;
      return;
    }
    this.asking = true;
    this.askedAt = Date.now();
    try {
      const realm = settled(this.state.realm, await this.api.huntRealm(this.session));
      // The saved characters as main holds them, unless an edit here is still to be written.
      const saved =
        this.unsaved || realm.saved.savedAt <= this.state.saved.savedAt
          ? this.state.saved
          : realm.saved;
      this.set({ realm, saved });
      this.price(0);
      if (realm.planning) this.askSoon(tuning().huntReaskMs);
    } catch (error) {
      console.error(`[hunt] the realm ask: ${errorMessage(error)}`);
      this.askSoon(tuning().huntReaskMs);
    } finally {
      this.asking = false;
      if (this.askAgain) {
        this.askAgain = false;
        this.askSoon(0);
      }
    }
  }

  // ---- pricing the rated character's gear sets

  private asks(view: HuntView): (HuntMembers | null)[] {
    return view.rated.sets.map((set) => membersOf(view.rated, this.state.saved, set.gear));
  }

  /** Prices every gear set of the rated character that is not priced yet, once edits have rested `wait` ms. */
  private price(wait: number): void {
    clearTimeout(this.priceTimer);
    if (this.disposed) return;
    const view = this.getView();
    const D = view.data;
    this.priced.over(D);
    const { rounds } = this.state.saved;
    const keys = this.asks(view).map((members) => PricedSets.keyOf(members, rounds));
    const priced = keys.map((key) => this.priced.get(key));
    const missing = D !== null && keys.some((key, at) => key !== null && priced[at] === null);
    const gen = ++this.priceGen;
    this.resetChecks(view);
    if (
      !sameJson(keys, this.pricedKeys) ||
      priced.some((one, at) => one !== this.state.priced[at])
    ) {
      this.pricedKeys = keys;
      this.set({ priced, pricing: missing, pricingFailed: false });
    } else if (missing !== this.state.pricing) this.set({ pricing: missing });
    if (!missing || D === null) return;
    this.priceTimer = setTimeout(() => void this.priceNow(D, gen), wait);
  }

  private async priceNow(D: HuntData, gen: number): Promise<void> {
    const { rounds } = this.state.saved;
    const asked = this.asks(this.getView()).map(async (members) => {
      if (members === null) return null;
      try {
        return await this.priced.price(D, members, rounds);
      } catch (error) {
        console.error(`[hunt] pricing: ${errorMessage(error)}`);
        return null;
      }
    });
    // Each set's own answer, so one the keeping has since let go of is still drawn.
    const answers = await Promise.all(asked);
    if (gen !== this.priceGen || this.disposed) return;
    const failed = this.pricedKeys.some(
      (key, at) => key !== null && (answers[at] ?? null) === null
    );
    this.set({
      priced: this.pricedKeys.map((_, at) => answers[at] ?? null),
      pricing: false,
      pricingFailed: failed
    });
    // Priced over loops main has since replanned: its next answer about the realm carries them.
    if (failed) this.askSoon(tuning().huntReaskMs);
  }

  // ---- gear checks, swaps and the search of every lair

  /** Every check is for the rated character in its open gear among its party: any of those moving drops them. */
  private resetChecks(view: HuntView): void {
    const worn = activeGear(view.rated);
    const scope = this.scope(view);
    const key = JSON.stringify([
      membersOf(view.rated, this.state.saved, worn),
      scope,
      this.state.saved.rounds,
      view.data?.loops.length ?? 0
    ]);
    if (key === this.checkedFor && view.data === this.checksData) return;
    this.checkedFor = key;
    this.checksData = view.data;
    this.checks.reset(worn);
    this.set({ checksEpoch: this.state.checksEpoch + 1, swaps: null });
  }

  private scope(view: HuntView): { excluded: readonly number[]; noLimited: boolean } {
    return { excluded: view.rated.excluded, noLimited: view.rated.noLimited };
  }

  private async searchLair(lair: string, gear: HuntGear, quick: boolean): Promise<HuntGear | null> {
    const view = this.getView();
    const members = membersOf(view.rated, this.state.saved, gear);
    if (members === null) return null;
    const found = await this.api.huntSearch(this.session, {
      members,
      lair,
      quick,
      ...this.scope(view)
    });
    return found?.gear ?? null;
  }

  private scoreSpot(spot: HuntSpot, gears: readonly HuntGear[]): ReturnType<HuntApi['huntScore']> {
    const members = membersOf(this.getView().rated, this.state.saved, {});
    if (members === null) return Promise.resolve(null);
    return this.api.huntScore(this.session, {
      members,
      spot,
      gears,
      rounds: this.state.saved.rounds
    });
  }

  private jobFor(row: SpotRow): GearJob {
    if (row.kind === 'lair') {
      return { key: row.key, spot: { lair: row.lair.g }, seeds: [row.lair.g] };
    }
    return {
      key: row.key,
      spot: { loop: row.loop.name },
      seeds: seedLairs(row.loop, row.a.blocked?.lair.g ?? null)
    };
  }

  /** The rows on screen, each to be checked for gear that does better there. */
  checkGear(rows: readonly SpotRow[]): void {
    if (this.getView().rated.char === null) return;
    this.checks.want(rows.map((row) => this.jobFor(row)));
  }

  /** The selected spot: its gear searched in full, and a lair's one-slot swaps scored. */
  openSpot(row: SpotRow): void {
    const view = this.getView();
    if (view.rated.char === null) return;
    this.checks.open(this.jobFor(row));
    if (row.kind === 'lair') void this.askSwaps(row.lair.g);
  }

  private async askSwaps(lair: string): Promise<void> {
    const had = this.state.swaps;
    if (had !== null && had.lair === lair && had.state !== 'failed') return;
    const view = this.getView();
    const members = membersOf(view.rated, this.state.saved, activeGear(view.rated));
    if (members === null) return;
    this.set({ swaps: { lair, state: 'pending' } });
    const key = this.checkedFor;
    let swaps: HuntSwaps | null = null;
    try {
      swaps = await this.api.huntSwaps(this.session, {
        members,
        lair,
        rounds: Math.min(tuning().huntSwapRounds, this.state.saved.rounds),
        ...this.scope(view)
      });
    } catch (error) {
      console.error(`[hunt] swaps at ${lair}: ${errorMessage(error)}`);
    }
    // A newer spot's swaps, or other gear, replaced this ask: its answer is nobody's.
    if (key !== this.checkedFor || this.state.swaps?.lair !== lair) return;
    this.set({
      swaps: swaps === null ? { lair, state: 'failed' } : { lair, state: 'found', swaps }
    });
  }

  /** Searches the lairs worth it for the best gear, and keeps the best finds as gear sets. */
  async searchBest(): Promise<void> {
    const view = this.getView();
    const members = membersOf(view.rated, this.state.saved, activeGear(view.rated));
    if (view.data === null || members === null) return;
    const pool = searchPool(view.data, view.sets, view.rated.active, view.reach);
    if (pool.length === 0) {
      this.set({ search: { state: 'nothing' } });
      return;
    }
    const finals = await this.search.run(members, pool, this.scope(view));
    const [best] = finals ?? [];
    if (finals === null || best === undefined) return;
    const lairName = (g: string): string => view.data?.lairs.find((one) => one.g === g)?.name ?? g;
    // The best find is added last, so its set is the open one.
    const kept = finals.slice(0, tuning().huntSetsFromSearch).reverse();
    this.editRated((record) =>
      kept.reduce<HuntSavedCharacter>(
        (next, found) =>
          withSet(next, t('cards.hunting.sets.bestAt', { spot: lairName(found.lair) }), found.gear),
        { ...record, lair: best.lair }
      )
    );
    this.listKind(this.kindOf(best.lair));
    this.set({ search: { state: 'found', pool: pool.length, finals } });
  }

  stopSearch(): void {
    this.search.stop();
  }

  // ---- what the card changes

  /** Rates a saved character, or the character on the tab for `SELF_ID`. */
  rate(ratedId: string): void {
    if (ratedId === this.state.ratedId) return;
    // A search under way is for the character rated until now.
    this.search.stop(true);
    this.set({ ratedId, limit: SPOT_PAGE, search: { state: 'idle' } });
    this.price(0);
  }

  setQuery(query: string): void {
    this.set({ query, limit: SPOT_PAGE });
  }

  showMore(): void {
    this.set({ limit: this.state.limit + SPOT_PAGE });
  }

  setKind(kind: HuntKind): void {
    if (kind === this.state.saved.kind) return;
    this.set({ limit: SPOT_PAGE });
    this.change((saved) => ({ ...saved, kind }));
  }

  setSort(sort: HuntSort): void {
    this.change((saved) => ({ ...saved, sort }));
  }

  setFilter(patch: Partial<Omit<HuntSavedFilter, 'q'>>): void {
    this.change((saved) => ({ ...saved, filter: { ...saved.filter, ...patch } }));
  }

  /** Opens a spot for the rated character, switching the card to its kind. */
  choose(spot: HuntSpot): void {
    this.editRated((record) =>
      'loop' in spot ? { ...record, loop: spot.loop } : { ...record, lair: spot.lair }
    );
    this.listKind('loop' in spot ? 'loops' : this.kindOf(spot.lair));
  }

  /** The kind a lair is listed under; a lair the data does not hold is listed with the lairs. */
  private kindOf(g: string): HuntKind {
    const lair = this.getView().data?.lairs.find((one) => one.g === g);
    return lair === undefined ? 'lairs' : kindOfLair(lair);
  }

  private listKind(kind: HuntKind): void {
    if (kind !== this.state.saved.kind) this.change((saved) => ({ ...saved, kind }));
  }

  /** A blank saved character, rated at once; null where there is no realm data to make one from. */
  addCharacter(): string | null {
    const D = this.getView().data;
    if (D === null) return null;
    const id = freshId(this.state.saved, Date.now());
    const record = blankCharacter(
      D,
      id,
      t('cards.hunting.newCharacter'),
      t('cards.hunting.wearingNow')
    );
    this.change((saved) => withCharacter(saved, record));
    this.rate(id);
    return id;
  }

  /** Deletes the saved character rated, and rates the character on the tab. */
  deleteRated(): void {
    const { rated } = this.getView();
    if (rated.self || rated.record === null) return;
    const { id } = rated.record;
    this.search.stop(true);
    this.set({ ratedId: SELF_ID, search: { state: 'idle' } });
    this.change((saved) => withoutCharacter(saved, id));
  }

  /**
   * Changes the saved character behind the rated one. The character on the
   * tab gets one of its own name the first time; nothing is kept for it
   * before its sheet is read.
   */
  editRated(change: (record: HuntSavedCharacter) => HuntSavedCharacter): void {
    const { rated } = this.getView();
    const record = recordFor(rated, freshId(this.state.saved, Date.now()));
    if (record === null) return;
    this.change((saved) => withCharacter(saved, change(record)));
  }

  /**
   * Puts an item on in the open gear set; 0 takes the slot's item off. What
   * the game says the character on the tab wears is not edited: the change is
   * kept as a gear set of its own.
   */
  wear(slot: HuntSlotId, n: number): void {
    const { rated, data } = this.getView();
    const item = data === null ? undefined : index(data).item.get(n);
    const gear = wearing(activeGear(rated), slot, n, item);
    if (rated.self && rated.active === 0) {
      const name =
        item === undefined
          ? t('cards.hunting.sets.copy')
          : t('cards.hunting.sets.with', { item: item.name });
      this.editRated((record) => withSet(record, name, gear));
    } else
      this.editRated((record) => withSetAt(record, record.active, (set) => ({ ...set, gear })));
  }

  /** The rated character and a saved one hunt together, or stop. */
  setParty(mate: string, together: boolean): void {
    const { rated } = this.getView();
    const record = recordFor(rated, freshId(this.state.saved, Date.now()));
    if (record === null) return;
    this.change((saved) => withParty(withCharacter(saved, record), record.id, mate, together));
  }

  /**
   * Reads pasted `stat`, inventory and `st a` output into the rated saved
   * character: its sheet and the open gear set. Null for the character on the
   * tab, whose sheet is the game's.
   */
  paste(text: string): { found: readonly HuntSheetFound[]; missing: readonly string[] } | null {
    const view = this.getView();
    const { rated, data } = view;
    if (data === null || rated.self || rated.record === null) return null;
    const record = rated.record;
    const facts = factsFromPaste(data, text);
    const read = characterFromFacts(data, record.char, activeGear(rated), facts);
    if (read.found.length === 0) return { found: [], missing: read.missing };
    const named = record.guessed && facts.name !== null ? facts.name : record.name;
    this.editRated((now) => ({
      ...withSetAt(now, now.active, (set) => ({ ...set, gear: read.gear })),
      name: named,
      char: read.char,
      guessed: false
    }));
    return { found: read.found, missing: read.missing };
  }

  private change(next: (saved: HuntSaved) => HuntSaved): void {
    const saved = { ...next(this.state.saved), savedAt: Date.now() };
    this.unsaved = true;
    this.set({ saved, saveRefused: false });
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => void this.save(), tuning().huntSaveSettleMs);
    this.price(tuning().huntPriceSettleMs);
  }

  private async save(): Promise<void> {
    clearTimeout(this.saveTimer);
    if (!this.unsaved) return;
    const { saved } = this.state;
    this.unsaved = false;
    let kept = false;
    try {
      kept = await this.api.huntSave(this.session, saved);
    } catch (error) {
      console.error(`[hunt] saving the characters: ${errorMessage(error)}`);
    }
    if (kept) return;
    // Still to be written: the next edit, or the card going, tries again.
    this.unsaved = true;
    this.set({ saveRefused: true });
  }

  /** Writes what is unsaved and lets go of every timer and subscription. */
  dispose(): void {
    void this.save();
    this.disposed = true;
    this.search.stop(true);
    this.priceGen += 1;
    clearTimeout(this.askTimer);
    clearTimeout(this.priceTimer);
    this.checks.reset({});
    this.listeners.clear();
  }
}

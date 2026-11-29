/**
 * What the Hunting card draws, derived from its store's state: who is rated,
 * that character's sheet in each gear set, every lair and loop as a row, the
 * rows the filters leave and the spot that is open. Each step is kept while
 * its own inputs are, so typing in the find field does not rebuild a sheet
 * and a gear check landing does not rebuild a row.
 */
import type { HuntPlanState } from './huntPlanState';
import { pickRated, ratedFrom, SELF_ID, type HuntRated } from './huntRated';
import {
  lairRows,
  loopRows,
  pricedSet,
  reachOf,
  selectedSpot,
  spotList,
  type HuntReach,
  type PricedSet,
  type SpotList,
  type SpotRow
} from './huntRows';
import type { HuntData } from '@shared/huntData';
import type { HuntKind } from '@shared/huntSaved';
import { buildSheet, type HuntSheet } from '@shared/huntSheet';

export interface HuntView {
  readonly state: HuntPlanState;
  /** Null before main's first answer, and where the character has no realm data. */
  readonly data: HuntData | null;
  readonly rated: HuntRated;
  /** A saved character is rated, so nothing on the card acts for the character on the tab. */
  readonly other: boolean;
  /** The rated character's sheet in each of its gear sets, a blank one's included; empty where it has no sheet. */
  readonly sheets: readonly HuntSheet[];
  /** The sheet in the open set. */
  readonly sheet: HuntSheet | null;
  /** Each gear set as priced, one for one with `rated.sets`. */
  readonly sets: readonly (PricedSet | null)[];
  readonly reach: HuntReach;
  /** The kind listed: lairs in place of loops while the data holds no loop. */
  readonly kind: HuntKind;
  /** Null until the open gear set is priced; while it is priced again, the rows it had before. */
  readonly list: SpotList | null;
  readonly selected: SpotRow | null;
}

/** `fn`, answered from the last call while every argument is the same one. */
function kept<A extends readonly unknown[], R>(fn: (...args: A) => R): (...args: A) => R {
  let last: { readonly args: A; readonly value: R } | null = null;
  return (...args: A): R => {
    const had = last;
    if (had !== null && args.every((arg, at) => Object.is(arg, had.args[at]))) return had.value;
    const value = fn(...args);
    last = { args, value };
    return value;
  };
}

/** One store's derivations. */
export class HuntViews {
  private last: HuntView | null = null;
  private stale: { readonly ratedId: string; readonly list: SpotList } | null = null;
  private readonly rated = kept(ratedFrom);
  private readonly reach = kept(reachOf);
  private readonly sheets = kept((D: HuntData | null, rated: HuntRated): HuntSheet[] => {
    const { char } = rated;
    if (D === null || char === null) return [];
    return rated.sets.map((set) => buildSheet(D, char, set.gear));
  });
  private readonly sets = kept(
    (sheets: readonly HuntSheet[], priced: HuntPlanState['priced']): (PricedSet | null)[] =>
      priced.map((one, at) => {
        const sheet = sheets[at];
        return one === null || sheet === undefined ? null : pricedSet(sheet, one);
      })
  );
  private readonly lairs = kept(lairRows);
  private readonly loops = kept(loopRows);
  private readonly list = kept(spotList);
  private readonly selected = kept(selectedSpot);
  private readonly open = kept((lair: string | null, loop: string | null) => ({ lair, loop }));

  /** The view of `state`; `wearing` names the gear set the game's own gear is. */
  of(state: HuntPlanState, wearing: string): HuntView {
    if (this.last !== null && this.last.state === state) return this.last;
    const data = state.realm?.data ?? null;
    const self = state.realm?.self ?? null;
    const picked = pickRated(state.ratedId, self?.name ?? state.selfName, state.saved);
    const rated = this.rated(picked.record, picked.self, self, state.selfName, wearing);
    const sheets = this.sheets(data, rated);
    const sheet = sheets[rated.active] ?? null;
    const sets = this.sets(sheets, state.priced);
    const reach = this.reach(state.realm?.unreached ?? null, state.realm?.loopsShut ?? null);
    const priced = data !== null && sheet !== null && sets[rated.active] != null;
    const { saved } = state;
    const kind: HuntKind =
      saved.kind === 'loops' && data !== null && data.loops.length === 0 ? 'lairs' : saved.kind;
    const list =
      data !== null && sheet !== null && priced
        ? this.list(
            this.lairs(data, sets, rated.active, reach),
            this.loops(data, sets, rated.active, reach),
            kind,
            saved.filter,
            state.query,
            saved.sort,
            sheet
          )
        : null;
    // While an edit or new loops are priced, the rows last priced for this character stay up.
    const shown =
      list ?? (state.pricing && this.stale?.ratedId === state.ratedId ? this.stale.list : null);
    if (list !== null) this.stale = { ratedId: state.ratedId, list };
    const view: HuntView = {
      state,
      data,
      rated,
      other: !rated.self && state.ratedId !== SELF_ID,
      sheets,
      sheet,
      sets,
      reach,
      kind,
      list: shown,
      selected:
        shown === null ? null : this.selected(shown, kind, this.open(rated.lair, rated.loop))
    };
    this.last = view;
    return view;
  }
}

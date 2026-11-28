/**
 * The Hunting card's state as its store holds it (`huntPlanStore.ts`) and its
 * view reads it (`huntView.ts`): what main said, who is rated, what is priced
 * and what is being searched.
 */
import type { GearCheck } from './huntGearChecks';
import { SELF_ID } from './huntRated';
import type { HuntSwaps } from '@shared/huntGear';
import type { HuntEvaluated, HuntFound } from '@shared/huntPlan';
import type { HuntRealm } from '@shared/huntRealm';
import { NO_HUNT_SAVED, type HuntSaved } from '@shared/huntSaved';

/** Rows the card lists before "Show more", and how many more each press adds. */
export const SPOT_PAGE = 30;

export type SwapsState =
  | { readonly lair: string; readonly state: 'pending' | 'failed' }
  | { readonly lair: string; readonly state: 'found'; readonly swaps: HuntSwaps };

export type SearchState =
  | { readonly state: 'idle' }
  /** `lair` is the one just searched; null before the first has finished. */
  | {
      readonly state: 'running';
      readonly done: number;
      readonly of: number;
      readonly lair: string | null;
    }
  | { readonly state: 'found'; readonly pool: number; readonly finals: readonly HuntFound[] }
  | { readonly state: 'nothing' | 'failed' | 'stopped' };

export interface HuntPlanState {
  /** What main last said; null before its first answer. */
  readonly realm: HuntRealm | null;
  readonly saved: HuntSaved;
  /** The saved character rated; `SELF_ID` for the character on the tab. */
  readonly ratedId: string;
  /** The tab's character's name, for before its sheet is read. */
  readonly selfName: string | null;
  readonly query: string;
  /** Rows listed. */
  readonly limit: number;
  /** The rated character's gear sets as priced, one for one; null for a set not priced yet. */
  readonly priced: readonly (HuntEvaluated | null)[];
  readonly pricing: boolean;
  /** Main answered nothing for a set: its realm changed, or the ask was dropped. */
  readonly pricingFailed: boolean;
  readonly checks: ReadonlyMap<string, GearCheck>;
  /** Counts each time every check was dropped, so the rows on screen are asked about again. */
  readonly checksEpoch: number;
  readonly swaps: SwapsState | null;
  readonly search: SearchState;
  /** Main refused the last write of the saved characters. */
  readonly saveRefused: boolean;
}

const NO_CHECKS: ReadonlyMap<string, GearCheck> = new Map();

export const START: HuntPlanState = {
  realm: null,
  saved: NO_HUNT_SAVED,
  ratedId: SELF_ID,
  selfName: null,
  query: '',
  limit: SPOT_PAGE,
  priced: [],
  pricing: false,
  pricingFailed: false,
  checks: NO_CHECKS,
  checksEpoch: 0,
  swaps: null,
  search: { state: 'idle' },
  saveRefused: false
};

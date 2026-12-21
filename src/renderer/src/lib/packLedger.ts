/**
 * The phone's Pack as a ledger (Ray's pick, 2026-12-05): one row per kind of
 * thing with its count, grouped worn, carried and keys, narrowed by a filter
 * and a find field. Tokens fold into one row. What a row says of armour is
 * `armourText`.
 */
import type { CarriedItem, Inventory } from '@shared/character';
import { packOf, stacked } from './packGroups';

/** The filters, the closed list beside its type. */
export const LEDGER_FILTERS = ['all', 'worn', 'carried', 'keys', 'weapons'] as const;
export type LedgerFilter = (typeof LEDGER_FILTERS)[number];

export interface Ledger {
  worn: readonly CarriedItem[];
  carried: readonly CarriedItem[];
  tokens: readonly CarriedItem[];
  keys: readonly string[];
}

type LedgerGroup = keyof Ledger;

/** What each filter shows: which groups, and whether only weapons in them. */
const SHOWS: Record<LedgerFilter, { groups: readonly LedgerGroup[]; weaponsOnly: boolean }> = {
  all: { groups: ['worn', 'carried', 'tokens', 'keys'], weaponsOnly: false },
  worn: { groups: ['worn'], weaponsOnly: false },
  carried: { groups: ['carried', 'tokens'], weaponsOnly: false },
  keys: { groups: ['keys'], weaponsOnly: false },
  weapons: { groups: ['worn', 'carried'], weaponsOnly: true }
};

const matches = (name: string, query: string): boolean =>
  query === '' || name.toLowerCase().includes(query);

/** What the pack holds under a filter and a find, or null until the pack has been listed. */
export function ledgerOf(inventory: Inventory, filter: LedgerFilter, find: string): Ledger | null {
  const pack = packOf(inventory);
  if (pack === null) return null;
  const { groups, weaponsOnly } = SHOWS[filter];
  const query = find.trim().toLowerCase();
  const shows = (item: CarriedItem): boolean =>
    matches(item.name, query) && (!weaponsOnly || item.weapon !== undefined);
  const { worn, gear, use, scroll, other } = pack.groups;
  const has = (group: LedgerGroup) => groups.includes(group);
  return {
    worn: has('worn') ? stacked(worn.filter(shows)) : [],
    carried: has('carried') ? stacked([...gear, ...use, ...scroll, ...other].filter(shows)) : [],
    tokens: has('tokens') ? pack.tokens.filter(shows) : [],
    keys: has('keys') ? inventory.keys.filter((key) => matches(key, query)) : []
  };
}

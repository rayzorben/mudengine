/**
 * A monster card's tabs (user, 2026-12-14, mockup A with tabs): what each one
 * holds and how many rows that is, so a tab says how full it is before it is
 * opened. A tab with nothing to say is not offered, as an item's faces are
 * not (`itemFaces`); Fight, Traits and Pays always have something, Pays at
 * least its experience, known or not. Settings is offered only once the
 * monster rules are read. The counts read the same lists the tabs draw
 * (`traitChips`, `mobPays`). See `mudengine-ui` › `parts/tables.md`.
 */
import { mobPays, paysCount, traitChips } from './mobTraits';
import type { ReferenceEntry } from './reference';

export const MOB_TABS = ['fight', 'traits', 'pays', 'where', 'record', 'settings'] as const;
export type MobTab = (typeof MOB_TABS)[number];

type MobEntry = Extract<ReferenceEntry, { kind: 'mob' }>;

export interface MobTabCount {
  tab: MobTab;
  /** How many rows the tab lists; null for one that lists none of its own (Settings). */
  count: number | null;
}

/** How many of a monster's acts the Fight tab lists: every attack, every cast, its death spell. */
function actsOf(entry: MobEntry): number {
  const profiles = entry.mob.profiles ?? [];
  const acts = profiles.reduce((sum, each) => sum + each.attacks.length + each.casts.length, 0);
  return acts + (entry.mob.deathSpell === undefined ? 0 : 1);
}

/** The tabs a monster offers, in their fixed order, each with its count. */
export function mobTabs(entry: MobEntry, settings: boolean): MobTabCount[] {
  const where = entry.places?.spawns.length ?? 0;
  const offered: MobTabCount[] = [
    { tab: 'fight', count: actsOf(entry) },
    { tab: 'traits', count: traitChips(entry).length + (entry.mob.abilities?.length ?? 0) },
    { tab: 'pays', count: paysCount(mobPays(entry.mob)) }
  ];
  if (where > 0) offered.push({ tab: 'where', count: where });
  if (entry.fights !== null || entry.learned !== null) {
    offered.push({ tab: 'record', count: entry.fights?.fights ?? 0 });
  }
  if (settings) offered.push({ tab: 'settings', count: null });
  return offered;
}

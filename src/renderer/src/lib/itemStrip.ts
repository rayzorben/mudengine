/**
 * The strip of facts over an item's faces: where it is worn, its figure and
 * weight, how many the realm allows where it limits them (`Items.Limit`, on
 * MajorMUD), and every gate on who may use it, with the one this character fails
 * marked. Pure, so the Reference card and the slide-out read one answer. See
 * `mudengine-ui` › `parts/tables.md`.
 */
import { readEffects, type ReferredNames } from '@shared/abilities';
import type { RealmFamily } from '@shared/character';
import { blockReason, classesListed, useGateOf, type EquipBlock } from '@shared/gear';
import type { UiLookup } from '@shared/i18n';
import type { WorldItem } from '@shared/world';
import { damageRangeText } from './figures';

/** The realm's tables the strip names rows from. */
export interface StripNames {
  family: RealmFamily | null;
  classNames: Record<number, string>;
  raceNames: Record<number, string>;
  referred: ReferredNames;
  /** Past this many names a restriction is a count (`tuning.restrictionNamesShown`). */
  namesShown: number;
}

export interface StripFact {
  key: string;
  text: string;
  /** Why this character fails it; null where it does not. */
  failed: string | null;
}

/** Row ids as names, or null where the table lacks one or the list is past `most`. */
function fewNames(
  ids: readonly number[],
  table: Record<number, string>,
  most: number
): string | null {
  if (ids.length > most) return null;
  const names = ids.map((id) => table[id]);
  return names.every((name): name is string => name !== undefined) ? names.join(', ') : null;
}

/** An item's AC and DR as one figure; null where the realm states neither. */
function stopsFigure(armour: NonNullable<WorldItem['armour']>, t: UiLookup): string | null {
  const { ac, dr } = armour;
  const stops = [
    ac === undefined ? null : t('cards.reference.item.armour.acFigure', { ac }),
    dr === undefined ? null : t('cards.reference.item.armour.drFigure', { dr })
  ].filter((part): part is string => part !== null);
  return stops.length === 0 ? null : stops.join(' · ');
}

export function itemStrip(
  item: WorldItem,
  blocked: EquipBlock | null,
  names: StripNames,
  t: UiLookup
): StripFact[] {
  const why = blocked === null ? null : blockReason(blocked, names.classNames, names.raceNames, t);
  const failedBy = (...kinds: Array<EquipBlock['kind']>): string | null =>
    blocked !== null && kinds.includes(blocked.kind) ? why : null;
  const facts: StripFact[] = [];
  if (item.slot !== undefined) {
    facts.push({ key: 'slot', text: item.slot, failed: failedBy('armour', 'weapon') });
  }
  const figure = item.weapon
    ? damageRangeText(item.weapon)
    : item.armour
      ? stopsFigure(item.armour, t)
      : null;
  if (figure !== null) facts.push({ key: 'figure', text: figure, failed: null });
  if (item.encumbrance !== undefined) {
    facts.push({
      key: 'weight',
      text: t('cards.reference.item.strip.weight', { weight: item.encumbrance }),
      failed: null
    });
  }
  if (item.minLevel !== undefined) {
    facts.push({
      key: 'level',
      text: t('cards.reference.item.strip.level', { level: item.minLevel }),
      failed: failedBy('level')
    });
  }
  if (item.limit !== undefined) {
    facts.push({
      key: 'limit',
      text: t('cards.reference.item.strip.limit', { count: item.limit }),
      failed: null
    });
  }
  // The other gates in the realm's own words, as Effects drew them.
  const gates = (item.abilities ?? []).filter(([id]) => {
    const gate = useGateOf(id);
    return gate === 'maxLevel' || gate === 'alignment';
  });
  const read = readEffects(
    gates,
    {
      table: 'item',
      realm: names.family,
      classNames: names.classNames,
      referred: names.referred
    },
    t
  );
  for (const effect of read.shown) {
    const gate = useGateOf(effect.id);
    facts.push({
      key: `gate-${effect.id}`,
      text: effect.value === '' ? effect.label : `${effect.label} ${effect.value}`,
      failed: gate === null || gate === 'level' ? null : failedBy(gate)
    });
  }
  const classes = classesListed(item);
  if (classes.length > 0) {
    facts.push({
      key: 'classes',
      text:
        fewNames(classes, names.classNames, names.namesShown) ??
        t('cards.reference.item.strip.classes', { count: classes.length }),
      failed: failedBy('class')
    });
  }
  const races = item.races ?? [];
  if (races.length > 0) {
    facts.push({
      key: 'races',
      text:
        fewNames(races, names.raceNames, names.namesShown) ??
        t('cards.reference.item.strip.races', { count: races.length }),
      failed: failedBy('race')
    });
  }
  // A refusal no fact above states: a class that may use nothing magical.
  if (why !== null && !facts.some((fact) => fact.failed !== null)) {
    facts.push({ key: 'blocked', text: why, failed: why });
  }
  return facts;
}

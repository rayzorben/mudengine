/**
 * The realm's spells that hand over a light (`CastLight`): a supply run a
 * player casts (format 89) whose items include one the realm files as a light
 * with a stated reach. Stock MajorMUD and gmud.zip have one, illuminate and
 * its light ball; Paradigm has none, its illuminate being night vision.
 *
 * And the spells that are themselves a light while up (`spellLightOf`), where
 * a player pays mana for one: starlight (175) in both shipped worlds.
 */
import { spellLightOf, type CastLight } from '../../shared/castLight';
import { abilitySum, LIGHT_REACH_ABILITY } from '../../shared/light';
import type { WorldItem, WorldSpell } from '../../shared/world';
import type { WorldSupply } from './supply';

/** What this reads of the realm; `WorldGraph` is one. */
export interface CastLightWorld {
  supply(): WorldSupply;
  item(id: number): Pick<WorldItem, 'name' | 'kind' | 'abilities'> | undefined;
  spellById(id: number): Pick<WorldSpell, 'name' | 'short' | 'mana'> | null;
  /** Every row of the spell table, for an empty query with no limit. */
  searchSpells(query: string, limit: number): readonly LightRow[];
}

type LightRow = Pick<
  WorldSpell,
  'name' | 'short' | 'mana' | 'abilities' | 'power' | 'duration' | 'targets'
>;

/** Worked out once per realm loaded, on the first ask. */
const found = new WeakMap<CastLightWorld, readonly CastLight[]>();

/** None for a session with no world database. */
export function castLights(world: CastLightWorld | undefined): readonly CastLight[] {
  if (world === undefined) return [];
  const held = found.get(world);
  if (held !== undefined) return held;
  const lights: CastLight[] = [];
  for (const run of world.supply().runs) {
    if (run.by.kind !== 'cast') continue;
    const spell = world.spellById(run.by.spell);
    if (spell === null) continue;
    for (const id of run.items.keys()) {
      const item = world.item(id);
      if (item === undefined || item.kind !== 'light') continue;
      const reach = abilitySum(item.abilities ?? [], LIGHT_REACH_ABILITY);
      if (reach <= 0) continue;
      lights.push({
        kind: 'item',
        spell: spell.name,
        short: spell.short ?? null,
        mana: spell.mana ?? null,
        item: item.name,
        reach
      });
    }
  }
  // Only a spell paid for in mana is cast for light here.
  const cast = world.searchSpells('', Infinity).filter((spell) => spell.mana !== undefined);
  for (const spell of cast) {
    const reach = spellLightOf(spell);
    if (reach <= 0) continue;
    const name = spell.name.toLowerCase();
    const shared = cast.some((other) => other !== spell && other.name.toLowerCase() === name);
    lights.push({
      kind: 'self',
      spell: spell.name,
      short: spell.short ?? null,
      mana: spell.mana ?? null,
      reach,
      ...(shared ? { sharesName: true as const } : {})
    });
  }
  found.set(world, lights);
  return lights;
}

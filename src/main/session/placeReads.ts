/**
 * The realm's half of the armour a room calls for (todo 69): what a room
 * deals by element, off its own spell and the monsters standing in it, a
 * carried item's resistances, negations, slot and armour, and the gear weights a swap
 * may not give up. Out of `Errands` so the session wires one call; the
 * choice is `shared/placeGear.ts`.
 */
import type { PlaceGearSources } from '../automation/PlaceGear';
import { equipBlock } from '../../shared/gear';
import { exposureAt } from '../../shared/placeGear';
import { passageAt } from '../world/navigation/passages';
import type { WorldGraph } from '../world/WorldGraph';
import type { Errands } from './Errands';

type PlaceWorld = Pick<
  WorldGraph,
  'byId' | 'spellById' | 'itemsNamed' | 'spellOver' | 'portalsFrom'
>;

export function placeReads(
  world: () => PlaceWorld | undefined,
  errands: Pick<Errands, 'gearSlotOf' | 'gearWeighing' | 'wearer'>,
  ahead: Pick<PlaceGearSources, 'goingOn'>,
  live: Pick<PlaceGearSources, 'carrying' | 'foes'>
): PlaceGearSources {
  return {
    ...live,
    goingOn: () => ahead.goingOn(),
    exposureAt: (room, monsters) => {
      const realm = world();
      const found = realm?.byId(room);
      if (realm === undefined || found === undefined) return null;
      const spell = found.spell === undefined ? null : realm.spellById(found.spell);
      return exposureAt(spell, monsters, (id) => realm.spellById(id));
    },
    passageStoppers: (room) => {
      const realm = world();
      const passage = realm === undefined ? null : passageAt(realm, room);
      return (passage?.stoppers ?? []).map((item) => item.name);
    },
    weighing: () => errands.gearWeighing(),
    placeItem: (item) => {
      const slot = errands.gearSlotOf(item.name);
      const row = world()?.itemsNamed([item.name])[item.name];
      // A weapon is left out: changing one changes the damage a round as well
      // as the resistance, and which way that trade goes is todo 69's open question 1.
      if (slot === null || row === undefined || row.weapon !== undefined) return null;
      return {
        name: item.name,
        slot: slot.toLowerCase(),
        equipped: item.equipped,
        abilities: row.abilities,
        armour:
          row.armour === undefined ? null : { ac: row.armour.ac ?? 0, dr: row.armour.dr ?? 0 },
        negates: row.negates ?? [],
        ...(equipBlock(row, errands.wearer()) === null ? {} : { unwearable: true as const })
      };
    }
  };
}

/**
 * The session's answer to `AutoCombatEvents.reach` (todo 46): the room's
 * monster row, the pack's weapons, the class and race rows, the worn items
 * other than the weapon and the active spells, handed to `weaponReach`.
 * The ranking is the gear planner's own (`GearReads.attacks` holding each
 * weapon), so a swap picks what the Gear card would. A weapon this character
 * may not wield (`equipBlock`) or the server refused to put in hand is left
 * out: Festus, level 47, was handed Darkbane (`MinLevel` 50) every round.
 */
import type { CarriedItem, CharacterState } from '../../shared/character';
import { equipBlock, heldWeapon, restrictionsOf } from '../../shared/gear';
import { keptByFields } from '../../shared/keptByParts';
import {
  hitMagicOf,
  reachTarget,
  REACH_UNKNOWN,
  weaponReach,
  type ReachWeapon,
  type WeaponReach
} from '../../shared/reach';
import { mobListed } from '../../shared/mobRules';
import { WEARER_READS, type WearerState } from '../world/wearer';
import type { WorldGraph } from '../world/WorldGraph';
import type { Errands } from './Errands';
import type { GearReads } from './gearReads';

/** The weapons the server would not put in hand this session (`EquipmentManager`). */
export interface WieldRefusals {
  refusesWield(weapon: string): boolean;
}

/** An item's rows, or null where the realm has none for a name off the wire. */
function unreadAsNull(item: CarriedItem): NonNullable<CarriedItem['abilities']> | null {
  return item.abilities ?? (item.source === 'wire' ? null : []);
}

export function handReach(
  errands: Pick<Errands, 'capabilities' | 'wearer'>,
  world: () => Pick<WorldGraph, 'spellNamed'> | undefined,
  gear: () => { reads: Pick<GearReads, 'attacks' | 'wearing'>; refusals: WieldRefusals }
): (state: CharacterState, target: string, handRefused: boolean) => WeaponReach {
  const asWeapon = (item: CarriedItem): ReachWeapon => ({
    name: item.name,
    abilities: unreadAsNull(item) ?? undefined,
    equipped: item.equipped
  });
  /*
   * The hand, the hit magic and the carried weapons the character may wield
   * are the same for every monster here and on every status line, until the
   * pack, the spells up or the character's own rows move. Read again for each
   * monster on each update, they were 10% of what the modules did with one
   * (Festus's 96 minutes, 2026-12-14). Kept by what `wearer` reads of the
   * character (`WEARER_READS`, which holds the class and race `capabilities`
   * reads), the pack, the spells up and the realm.
   */
  const armsOf = keptByFields(
    2,
    WEARER_READS,
    (
      _own: WearerState,
      items: readonly CarriedItem[],
      buffs: CharacterState['buffs'],
      realm: Pick<WorldGraph, 'spellNamed'> | undefined
    ) => {
      const hand = heldWeapon(items);
      const worn = items.filter((item) => item.equipped && item !== hand);
      const hitMagic = hitMagicOf([
        errands.capabilities().abilities,
        ...worn.map((item) => unreadAsNull(item)),
        ...(buffs ?? []).map((buff) => realm?.spellNamed(buff.spell)?.abilities ?? null)
      ]);
      const wearer = errands.wearer();
      // An item the realm cannot name may be a weapon: carried as unread, never refusing.
      const wieldable = items.filter(
        (item) =>
          !item.equipped &&
          (item.kind === 'weapon' || (item.kind === undefined && item.source === 'wire')) &&
          equipBlock(restrictionsOf(item), wearer) === null
      );
      return { hand: hand === undefined ? null : asWeapon(hand), hitMagic, wieldable };
    }
  );
  return (state, target, handRefused) => {
    const mob = mobListed(state.room.occupants, target);
    if (mob?.mob === undefined || state.inventory.listedAt === null) return REACH_UNKNOWN;
    const { hand, hitMagic, wieldable } = armsOf(
      state,
      state.inventory.items,
      state.buffs,
      world()
    );
    // What the server refused to put in hand moves with no line of the state, so it is asked each time.
    const { refusals } = gear();
    const carried = wieldable.filter((item) => !refusals.refusesWield(item.name));
    const rank = (weapon: string): number | null => {
      const reads = gear().reads;
      const held = reads.wearing([weapon], state);
      if (held.worn.length === 0) return null;
      const best = reads
        .attacks(held.state, [target])
        .map((option) => option.perRound?.value ?? null)
        .filter((value): value is number => value !== null);
      return best.length === 0 ? null : Math.max(...best);
    };
    // One row's own figures: a room resolved it, or the name has only the one.
    const oneRow = mob.mob.row !== undefined || (mob.mob.ids?.length ?? 1) <= 1;
    return weaponReach(
      reachTarget(mob.mob.abilities ?? (mob.mob.source === 'wire' ? undefined : []), oneRow),
      hand,
      carried.map(asWeapon),
      hitMagic,
      rank,
      handRefused
    );
  };
}

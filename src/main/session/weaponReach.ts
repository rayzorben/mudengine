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
import { equipBlock, restrictionsOf } from '../../shared/gear';
import { heldWeapon } from '../../shared/hands';
import { keptByFields } from '../../shared/keptByParts';
import { sameItem } from '../../shared/items';
import {
  hitMagicOf,
  reachTarget,
  REACH_UNKNOWN,
  wantedAnswer,
  weaponReach,
  type ReachTarget,
  type ReachWeapon,
  type WantedWeapon,
  type WeaponReach,
  type WieldReason
} from '../../shared/reach';
import { mobListed } from '../../shared/mobRules';
import { WEARER_READS, type WearerState } from '../world/wearer';
import type { WorldGraph } from '../world/WorldGraph';
import type { AutoCombatEvents } from '../automation/AutoCombat';
import type { Errands } from './Errands';
import type { GearReads } from './gearReads';

/** What puts a weapon in hand, what is owed back, and what the server refused this session (`EquipmentManager`). */
export interface WieldHands {
  refusesWield(weapon: string): boolean;
  wieldFor(state: CharacterState, weapon: string, target: string, why: WieldReason): void;
  owedBack(state: CharacterState): string | null;
  keepFor(state: CharacterState, target: string): void;
}

/** An item's rows, or null where the realm has none for a name off the wire. */
function unreadAsNull(item: CarriedItem): NonNullable<CarriedItem['abilities']> | null {
  return item.abilities ?? (item.source === 'wire' ? null : []);
}

/** The session's reach, the row weapon's answer and the hands, wired into `AutoCombatEvents` as they are. */
export type HandReach = Required<
  Pick<AutoCombatEvents, 'reach' | 'rowDecline' | 'wield' | 'owedBack' | 'keepWeapon'>
>;

/** An item the realm cannot name off the wire may be a weapon: carried as unread, never refusing. */
function mayBeWeapon(item: CarriedItem): boolean {
  return item.kind === 'weapon' || (item.kind === undefined && item.source === 'wire');
}

/** Whether class, race, level and alignment let this character use the item (`equipBlock`). */
function mayWield(item: CarriedItem, wearer: ReturnType<Errands['wearer']>): boolean {
  return equipBlock(restrictionsOf(item), wearer) === null;
}

export function handReach(
  errands: Pick<Errands, 'capabilities' | 'wearer'>,
  world: () => Pick<WorldGraph, 'spellNamed'> | undefined,
  gear: () => { reads: Pick<GearReads, 'attacks' | 'wearing'>; hands: WieldHands }
): HandReach {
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
      const wieldable = items.filter(
        (item) => !item.equipped && mayBeWeapon(item) && mayWield(item, wearer)
      );
      return { hand: hand === undefined ? null : asWeapon(hand), hitMagic, wieldable };
    }
  );
  const armsNow = (state: CharacterState) =>
    armsOf(state, state.inventory.items, state.buffs, world());
  /** The monster's side, or null where the room cannot place it. */
  const targetOf = (state: CharacterState, target: string): ReachTarget | null => {
    const mob = mobListed(state.room.occupants, target)?.mob;
    if (mob === undefined) return null;
    // One row's own figures: a room resolved it, or the name has only the one.
    const oneRow = mob.row !== undefined || (mob.ids?.length ?? 1) <= 1;
    return reachTarget(mob.abilities ?? (mob.source === 'wire' ? undefined : []), oneRow);
  };
  /*
   * The row's weapon (`MobRule.wield`), one answer for the reach and for the
   * notice that says why it stayed in the pack. Null while the pack is unread
   * or the weapon is already in hand: neither is a decision.
   */
  const rowAnswer = (state: CharacterState, target: string, wanted: string) => {
    if (state.inventory.listedAt === null) return null;
    const items = state.inventory.items;
    const held = heldWeapon(items);
    if (held !== undefined && sameItem(held.name, wanted)) return null;
    const item = items.find((each) => !each.equipped && sameItem(each.name, wanted));
    const weapon: WantedWeapon | null =
      item === undefined
        ? null
        : {
            name: item.name,
            abilities: asWeapon(item).abilities,
            weapon: mayBeWeapon(item),
            wieldable: mayWield(item, errands.wearer()),
            refused: gear().hands.refusesWield(item.name)
          };
    return wantedAnswer(targetOf(state, target), weapon, armsNow(state).hitMagic);
  };
  const reach = (
    state: CharacterState,
    target: string,
    handRefused: boolean,
    wanted: string | null
  ): WeaponReach => {
    const asked = wanted === null ? null : rowAnswer(state, target, wanted);
    if (asked?.kind === 'swap') return asked;
    const mob = mobListed(state.room.occupants, target);
    if (mob?.mob === undefined || state.inventory.listedAt === null) return REACH_UNKNOWN;
    const { hand, hitMagic, wieldable } = armsNow(state);
    // What the server refused to put in hand moves with no line of the state, so it is asked each time.
    const { hands } = gear();
    const carried = wieldable.filter((item) => !hands.refusesWield(item.name));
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
    return weaponReach(
      targetOf(state, target),
      hand,
      carried.map(asWeapon),
      hitMagic,
      rank,
      handRefused
    );
  };
  const rowDecline = (state: CharacterState, target: string, wanted: string) => {
    const answer = rowAnswer(state, target, wanted);
    return answer?.kind === 'declined' ? answer.why : null;
  };
  return {
    reach,
    rowDecline,
    wield: (state, weapon, target, why) => gear().hands.wieldFor(state, weapon, target, why),
    owedBack: (state) => gear().hands.owedBack(state),
    keepWeapon: (state, target) => gear().hands.keepFor(state, target)
  };
}

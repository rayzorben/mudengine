/**
 * The saved gear held from a death until each item comes back (todo 82).
 *
 * A death locks every saved slot to what was in it, so spare gear worn on the
 * way back to the corpse is not saved, and Re-equip Gear after `recover
 * corpse` puts on what the character died in. A slot frees when its item is
 * carried again (taken from the corpse, bought, picked up), or when the
 * allowance has run out, counted from the first command the player types after
 * the death (`startLocks`; the user, 2026-12-24). Pure, and in `shared/`
 * because the parser (`died`, `rememberGear`) and `GearLockWatch` both use it.
 * See `mudengine-automation` › gear.
 */
import type { CarriedItem, CharacterState } from './character';
import type { Loadout, WornSlot } from './gear';
import { READIED, sameItem, sameSlot } from './items';

/**
 * The loadout a death leaves: every free slot locked at `at`. A slot still
 * locked from an earlier death keeps that lock, so a second corpse cannot
 * make the spare gear the saved gear, but its hours wait for the player again.
 */
export function lockLoadout(held: Loadout, at: number): Loadout {
  if (held.every(waiting)) return held;
  return held.map((worn) => ({ ...worn, locked: { at: worn.locked?.at ?? at, from: null } }));
}

/** The loadout once the player types a command at `at`: every lock still waiting for one starts its hours. */
export function startLocks(held: Loadout, at: number): Loadout {
  if (!held.some(waiting)) return held;
  return held.map((worn) =>
    worn.locked?.from === null ? { ...worn, locked: { ...worn.locked, from: at } } : worn
  );
}

/** Held, with nothing typed since the death. */
function waiting(worn: WornSlot): boolean {
  return worn.locked !== null && worn.locked.from === null;
}

/**
 * The loadout with a lock lifted for each locked item the pack holds again.
 *
 * One carried copy frees one slot of that name, in slot order. A slot a
 * different worn item still fills stays locked until that item comes off:
 * freed while the spare is on, the next listing would save the spare, and the
 * re-equip after the recover would find nothing to put on.
 */
export function freeLoadout(held: Loadout, items: readonly CarriedItem[]): Loadout {
  if (held.every((worn) => worn.locked === null)) return held;
  const used = new Set<CarriedItem>();
  let changed = false;
  const next = held.map((worn) => {
    if (worn.locked === null || filledByAnother(worn, held, items)) return worn;
    const copy = items.find((item) => !used.has(item) && sameItem(item.name, worn.item));
    if (copy === undefined) return worn;
    used.add(copy);
    changed = true;
    return { ...worn, locked: null };
  });
  return changed ? next : held;
}

/** Whether the slot wears an item the saved gear does not name there: the second saved ring is not a spare. */
function filledByAnother(worn: WornSlot, held: Loadout, items: readonly CarriedItem[]): boolean {
  const saved = held.filter((other) => sameSlot(other.slot, worn.slot));
  return items.some(
    (item) =>
      item.equipped &&
      item.slot !== null &&
      sameSlot(item.slot, worn.slot) &&
      !saved.some((other) => sameItem(item.name, other.item))
  );
}

/** The slot words of these entries, each once: two held rings are one `Finger`. */
export function slotWords(slots: readonly WornSlot[]): string[] {
  return [...new Set(slots.map((worn) => worn.slot))];
}

/** The slots still held. */
export function lockedSlots(held: Loadout): WornSlot[] {
  return held.filter((worn) => worn.locked !== null);
}

/**
 * Whether the character is naked after a death (todo 79, MegaMUD's
 * `HangupNaked`): a death holds saved slots, the pack has been listed since
 * the latest of those locks, and nothing in it is worn but a light. A death
 * drops everything (`Player.Death`, `DropAllItems`), so the pack read after it
 * holds nothing worn until the kit or spare gear goes on. Null while the pack
 * is unread since the death; false with no slot held.
 */
export function nakedAfterDeath(
  state: Pick<CharacterState, 'loadout' | 'inventory'>
): boolean | null {
  const marks = lockedSlots(state.loadout).flatMap((worn) =>
    worn.locked === null ? [] : [worn.locked.at]
  );
  if (marks.length === 0) return false;
  const listed = state.inventory.listedAt;
  if (listed === null || listed < Math.max(...marks)) return null;
  const light = READIED.toLowerCase();
  return !state.inventory.items.some((item) => item.equipped && item.slot?.toLowerCase() !== light);
}

/** The locked slots whose allowance has run out at `now`. One waiting for the player runs out only at 0. */
export function expiredSlots(held: Loadout, now: number, allowanceMs: number): WornSlot[] {
  return held.filter(({ locked }) => {
    if (locked === null) return false;
    return allowanceMs <= 0 || (locked.from !== null && now - locked.from >= allowanceMs);
  });
}

/** Time left on the lock that started first, or null while every one held waits for the player. */
export function allowanceLeft(held: Loadout, now: number, allowanceMs: number): number | null {
  const marks = held.flatMap(({ locked }) =>
    locked === null || locked.from === null ? [] : [locked.from]
  );
  if (marks.length === 0) return null;
  return Math.max(0, allowanceMs - (now - Math.min(...marks)));
}

/** The loadout with the named slots freed. The same reference when none was held. */
export function releaseSlots(held: Loadout, slots: readonly string[]): Loadout {
  const named = (worn: WornSlot): boolean => slots.some((slot) => sameSlot(slot, worn.slot));
  if (!held.some((worn) => worn.locked !== null && named(worn))) return held;
  return held.map((worn) => (named(worn) ? { ...worn, locked: null } : worn));
}

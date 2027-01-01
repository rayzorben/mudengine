/**
 * The playing character's sheet as the hunting simulator's facts
 * (`shared/huntFacts.ts`), read off the session's state. A field the state
 * has not been told stays null. `Prev:`, `Dodge:`, quick and deadly's share of
 * the crits and which attack rows were printed come off the `stat all` sheet
 * (`CharacterState.stated`) while what they were computed from holds.
 */
import type { Alignment, CharacterState } from '../../shared/character';
import type { HuntAlign } from '../../shared/huntCharacter';
import type { HuntSheetFacts, HuntStatedRow } from '../../shared/huntFacts';
import { ownSheetFor, statedNow, type StatedAttack } from '../../shared/stated';

/** What of the state the facts are read from; `buffs` and `party` are what a `stat all` sheet is held against. */
export type HuntSelfState = Pick<
  CharacterState,
  'name' | 'race' | 'className' | 'progress' | 'vitals' | 'inventory' | 'stated' | 'buffs' | 'party'
>;

/** A row whose accuracy still holds: the pack's weight moves it, and the load is read as it stands now. */
function rowOf(attack: StatedAttack | undefined): HuntStatedRow | null {
  if (attack?.accuracy === undefined || attack.damage === undefined) return null;
  return { accuracy: attack.accuracy, min: attack.damage.min, max: attack.damage.max };
}

/** `knowsSmash`: a smash was seen to land or `abil` lists it (`SmashWatch`), for a realm with no `st a`. */
export function factsOfCharacter(state: HuntSelfState, knowsSmash = false): HuntSheetFacts {
  const { progress, vitals, inventory } = state;
  // `stated`: the `stat all` sheet computed from what is worn and up now, less what the load has since moved.
  const stated = statedNow(state);
  const attacks = stated?.attacks;
  const attack = rowOf(attacks?.attack);
  const crits = attacks?.attack?.crits;
  const printed = ownSheetFor(state)?.printed ?? null;
  return {
    name: state.name,
    level: progress.level,
    className: state.className,
    raceName: state.race,
    // `stat`'s six, as shown with gear and spells on.
    stats: {
      str: progress.strength,
      agi: progress.agility,
      int: progress.intellect,
      wil: progress.willpower,
      hea: progress.health,
      chm: progress.charm
    },
    // `Hits: n/max` and `Mana: n/max` off `stat`.
    maxHits: vitals.hpMax,
    maxMana: vitals.manaMax,
    // `Armour Class: a/b` off `stat`, the line a paste is read from.
    ac: progress.armourClass,
    dr: progress.damageResist,
    magicRes: progress.magicRes,
    spellcasting: progress.spellcasting,
    // The inventory listing's last line.
    encumbrance: inventory.encumbrance,
    encumbranceMax: inventory.encumbranceMax,
    prev: stated?.protectionFromEvil ?? null,
    dodge: stated?.dodge ?? null,
    // `MA Regen: a/b`'s `b`, the passive tick.
    manaRegen: stated?.mana ?? null,
    // `QnD(Total)`: quick and deadly's share, then the total.
    attack:
      attack && crits !== undefined
        ? { ...attack, quick: attacks?.attack?.quickCrits ?? null, crits }
        : null,
    // A table read to its end says which rows it printed; short of that, nothing says.
    smashRow: printed?.smash ?? (knowsSmash ? true : null),
    backstabRow: printed?.backstab ?? null,
    martial: [rowOf(attacks?.punch), rowOf(attacks?.kick), rowOf(attacks?.jumpkick)],
    // `inventory.items` once a listing has landed (`listedAt`); `equipped` is worn, wielded or lit.
    items:
      inventory.listedAt === null
        ? null
        : inventory.items.map((item) => ({
            name: item.name,
            count: item.count ?? 1,
            worn: item.equipped
          }))
  };
}

/**
 * The simulator's three alignments for the realm's word (`ownAlignment`).
 * The bands are the item gates' (`gear.ts` `ALIGNMENT_GATES`): good is under
 * -50 points, evil is 40 and over, and Seedy (30 to 40) sits between.
 */
export function alignOf(alignment: Alignment | null): HuntAlign | null {
  switch (alignment) {
    case null:
      return null;
    case 'Saint':
    case 'Lawful':
    case 'Good':
      return 'good';
    case 'Neutral':
    case 'Seedy':
      return 'neutral';
    case 'Outlaw':
    case 'Criminal':
    case 'Villain':
    case 'FIEND':
      return 'evil';
    default: {
      const unread: never = alignment;
      return unread;
    }
  }
}

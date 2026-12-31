/**
 * What each weapon does with each attack the character can make: MMUD
 * Explorer's *Maximum effort!* (`frmMain.frm`), its `Dmg/1st` and `Dmg/Rnd`
 * for every weapon swung plainly, bashed, smashed and backstabbed with. The
 * round is the hunting simulator's (`huntSwing.ts`) with the rest of the gear
 * worn, against a monster with no armour. The slot quick view ranks the weapon
 * hand by it. See `mudengine-ui` › `parts/tables.md`.
 */
import { weaponBackstabs } from './backstab';
import { ATTACK_TYPE, BACKSTAB_TYPE } from './huntAttack';
import { wearing, type HuntCharacter } from './huntCharacter';
import { BLANK_TARGET, index, isStock, type HuntData, type HuntItem } from './huntData';
import type { HuntSelf } from './huntRealm';
import { buildSheet, type HuntSheet } from './huntSheet';
import { calculateAttack } from './huntSwing';
import { strengthBonus } from './prowess';

/** Every way a weapon is used, in the order the switches stand. */
export const WEAPON_ATTACKS = ['attack', 'bash', 'smash', 'backstab'] as const;
export type WeaponAttack = (typeof WEAPON_ATTACKS)[number];

/** One attack with one weapon, a critical's share and the weapon's own spells counted. */
export interface SwingFigures {
  /** The opening round, which has only whole blows. */
  readonly first: number;
  /** A round once the fight is under way. Null for a backstab, which needs the character hidden and so only opens. */
  readonly round: number | null;
}

/** What `BestSwings` reads of a weapon: the attacks it takes, each with its figures. */
export type SwingsOfWeapon = Readonly<Partial<Record<WeaponAttack, SwingFigures>>>;

export interface WeaponSwings {
  /** The attacks this character can make with any weapon listed, in `WEAPON_ATTACKS` order. */
  readonly attacks: readonly WeaponAttack[];
  /** By `Items` row; a weapon the simulator's tables lack has no entry. */
  readonly weapons: Readonly<Record<number, SwingsOfWeapon>>;
}

/** The playing character over its realm's tables. */
export interface HuntPlayed {
  readonly data: HuntData;
  readonly self: HuntSelf;
}

/**
 * The character with strength's share of a blow where `st a` has not said it:
 * the simulator takes it from that table on GreaterMUD (`attackRow`) and works
 * it out itself only on stock.
 */
function withStrength({ data, self }: HuntPlayed): HuntCharacter {
  const { char, gear, found } = self;
  if (isStock(data) || found.some((one) => one.kind === 'attack')) return char;
  const { low, high } = strengthBonus(buildSheet(data, char, gear).stats.str, 0);
  const { minDmg, maxDmg } = char.adj;
  return { ...char, adj: { ...char.adj, minDmg: minDmg + low, maxDmg: maxDmg + high } };
}

/** The character with the weapon in hand gone, for a weapon not carried yet, which replaces it. */
function withoutHeld(char: HuntCharacter, held: number | undefined): HuntCharacter {
  const owned = char.owned?.map(
    ([item, count]) => [item, item === held ? count - 1 : count] as const
  );
  return { ...char, owned: owned ?? null };
}

/** Whether the server lets the character make the attack with this weapon in hand. */
function allows(sheet: HuntSheet, weapon: HuntItem, attack: WeaponAttack): boolean {
  switch (attack) {
    case 'attack':
      return true;
    case 'bash':
      return sheet.canBash;
    case 'smash':
      return sheet.canSmash;
    case 'backstab':
      return (
        (sheet.classStealth || sheet.raceStealth) &&
        weaponBackstabs({ weapon: { kind: weapon.wt }, abilities: weapon.ab }) === true
      );
    default: {
      const unhandled: never = attack;
      return unhandled;
    }
  }
}

function swingsOf(data: HuntData, sheet: HuntSheet, weapon: HuntItem): SwingsOfWeapon {
  const swings: Partial<Record<WeaponAttack, SwingFigures>> = {};
  const { ac, dr } = BLANK_TARGET;
  for (const attack of WEAPON_ATTACKS) {
    if (!allows(sheet, weapon, attack)) continue;
    const type = attack === 'backstab' ? BACKSTAB_TYPE : ATTACK_TYPE[attack];
    const blow = calculateAttack(data, sheet, type, ac, dr, 0);
    if (blow !== null)
      swings[attack] = { first: blow.first, round: attack === 'backstab' ? null : blow.roundTotal };
  }
  return swings;
}

/** Each weapon by its `Items` row, worn in place of the one in hand. */
export function weaponSwings(played: HuntPlayed, weapons: readonly number[]): WeaponSwings {
  const { data, self } = played;
  const items = index(data).item;
  const char = withStrength(played);
  const replacing = withoutHeld(char, self.gear.weapon);
  const carried = new Set(char.owned?.map(([item]) => item));
  const by: Record<number, SwingsOfWeapon> = {};
  for (const id of weapons) {
    const weapon = items.get(id);
    if (weapon === undefined) continue;
    const sheet = buildSheet(
      data,
      carried.has(id) ? char : replacing,
      wearing(self.gear, 'weapon', id, weapon)
    );
    by[id] = swingsOf(data, sheet, weapon);
  }
  const made = Object.values(by);
  return {
    attacks: WEAPON_ATTACKS.filter((attack) => made.some((swings) => swings[attack])),
    weapons: by
  };
}

/** A figure and the attack that does it. */
export interface BestSwing {
  readonly attack: WeaponAttack;
  readonly damage: number;
}

/** The best opening round of the attacks chosen, and the best round after it; null where none of them does either. */
export interface BestSwings {
  readonly first: BestSwing | null;
  readonly round: BestSwing | null;
}

function bestOf(
  swings: SwingsOfWeapon,
  chosen: readonly WeaponAttack[],
  figure: keyof SwingFigures
): BestSwing | null {
  let best: BestSwing | null = null;
  for (const attack of chosen) {
    const damage = swings[attack]?.[figure];
    if (damage != null && (best === null || damage > best.damage)) best = { attack, damage };
  }
  return best;
}

export function bestSwings(swings: SwingsOfWeapon, chosen: readonly WeaponAttack[]): BestSwings {
  return {
    first: bestOf(swings, chosen, 'first'),
    round: bestOf(swings, chosen, 'round')
  };
}

/** A row and what its weapon does best; null figures where the tables lack the weapon. */
export interface RankedWeapon<Row> {
  readonly row: Row;
  readonly best: BestSwings;
}

const NO_SWINGS: BestSwings = { first: null, round: null };

/**
 * The weapons the chosen attacks can be made with, best opening round first,
 * then best round after it, as Explorer sorts `Dmg/1st`. A weapon that takes
 * none of them is left out; one the tables lack goes last, in the order given.
 */
export function rankWeapons<Row extends { readonly id: number }>(
  rows: readonly Row[],
  { weapons }: WeaponSwings,
  chosen: readonly WeaponAttack[]
): RankedWeapon<Row>[] {
  const ranked = rows.flatMap((row) => {
    const swings = weapons[row.id];
    if (swings === undefined) return [{ row, best: NO_SWINGS }];
    const best = bestSwings(swings, chosen);
    return best.first === null ? [] : [{ row, best }];
  });
  const by = (figure: keyof BestSwings, one: RankedWeapon<Row>): number =>
    one.best[figure]?.damage ?? -1;
  return ranked.sort((a, b) => by('first', b) - by('first', a) || by('round', b) - by('round', a));
}

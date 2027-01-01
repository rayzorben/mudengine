/**
 * What Auto Choose Blessings weighs (`BlessingChoice`, todo 10 and 41): the
 * spellbook's self blessings at the character's level, and every carried item
 * that blesses (`carriedBlessings`). An item cast skips the spellbook and the
 * level (`UseCommand` calls `TrySpell` with its check overridden) but pays the
 * spell's mana and rolls the caster's own spellcasting (`InitiateSpell`,
 * `TryInvokeSpell`), so both are priced the same way. See
 * mudengine-automation › *Recovery*.
 */
import type {
  BlessingCandidate,
  BlessingVia,
  ItemHand,
  StandingBlessing
} from '../../shared/blessingchoice';
import { castableSpells } from '../../shared/armourSpells';
import { effectOf, NO_EFFECT, type BlessingEffect } from '../../shared/blessingeffects';
import type { BlessingConfig } from '../../shared/blessings';
import type { CharacterState } from '../../shared/character';
import { useFromPackSteps, type WornReads } from '../../shared/wornForUse';
import { carriedBlessings, type BlessingRealm, type ItemBlessing } from '../../shared/invoke';
import { realmLastsSeconds } from '../../shared/menace';
import { castOdds, type ProwessSheet } from '../../shared/prowess';
import type { RealmFamily } from '../../shared/realm';
import { castsOnSelf, sameSpell, spellTargeting } from '../../shared/spellcraft';
import type { WorldSpell } from '../../shared/world';

/** What pricing a candidate reads besides the spell. */
export interface CandidatePricing {
  level: number;
  sheet: ProwessSheet;
  family: RealmFamily | null;
  /** The realm's speed, which a duration in ticks is read at. */
  speed: number;
  /** This character's measured duration of the spell, seconds; null unmeasured. */
  learnedDuration(spell: string): number | null;
}

/** The book's self blessings this character can cast at its level, each priced. */
export function bookCandidates(
  bare: CharacterState,
  pricing: CandidatePricing,
  own: readonly BlessingConfig[],
  spellOf: (name: string) => WorldSpell | null
): BlessingCandidate[] {
  const known = castableSpells(bare.spellbook, pricing.level, spellOf);
  return known.flatMap(({ name, spell }): BlessingCandidate[] => {
    const row = own.find((each) => sameSpell(each.spell, name, bare.spellbook, spellOf));
    const candidate = priced(name, spell, pricing, { kind: 'book', row: row ?? null });
    return candidate === null ? [] : [candidate];
  });
}

/**
 * The armour spells kept up whatever is chosen (`armourSpells`), each priced
 * for its upkeep. One that moves nothing a run reads, as protection from
 * evil, is among them: its mana is spent all the same.
 */
export function standingCandidates(
  rows: readonly BlessingConfig[],
  pricing: CandidatePricing,
  spellOf: (name: string) => WorldSpell | null
): StandingBlessing[] {
  return rows.flatMap((row) => {
    const spell = spellOf(row.spell);
    if (spell === null) return [];
    const effect = effectOf(spell, pricing.level) ?? NO_EFFECT;
    return [{ ...pricedAt(row.spell, spell, effect, pricing, { kind: 'book', row }), row }];
  });
}

/**
 * The listed self rows the choice cannot weigh: a spell the character can
 * cast on itself at its level that moves nothing a run reads (`effectOf`),
 * as protection from evil does. `BlessingChoice` casts them as listed. The
 * first row of a spell; an unread book lists none.
 */
export function unweighedRows(
  bare: CharacterState,
  level: number,
  own: readonly BlessingConfig[],
  spellOf: (name: string) => WorldSpell | null
): BlessingConfig[] {
  return castableSpells(bare.spellbook, level, spellOf)
    .filter(({ spell }) => landsOnCaster(spell) && effectOf(spell, level) === null)
    .flatMap(({ name }) => {
      const row = own.find((each) => sameSpell(each.spell, name, bare.spellbook, spellOf));
      return row === undefined ? [] : [row];
    });
}

/**
 * The carried items that bless, each priced. Only a listed pack: an unlisted
 * one is not an empty one. A weapon or armour in the pack carries its swap's
 * commands, and one with no swap (its slot unknown) is `not-worn`, so the
 * choice can price the one and say why it passed over the other.
 */
export function itemCandidates(
  bare: CharacterState,
  pricing: CandidatePricing,
  realm: BlessingRealm,
  reads: WornReads
): BlessingCandidate[] {
  if (bare.inventory.listedAt === null) return [];
  const items = bare.inventory.items;
  // Unlimited items only: upkeep over an hour outruns a charged item's uses a day (todo 44).
  return carriedBlessings(items, realm).flatMap(
    ({ item, blessing, equipped }): BlessingCandidate[] => {
      const hand = handOf(item, blessing, equipped, items, reads);
      const candidate = priced(item, blessing.spell, pricing, { kind: 'item', item, hand });
      return candidate === null ? [] : [candidate];
    }
  );
}

/** How `use` takes the item as carried; a swap is the one `AutoInvoke` sends. */
function handOf(
  item: string,
  blessing: ItemBlessing,
  equipped: boolean,
  items: CharacterState['inventory']['items'],
  reads: WornReads
): ItemHand {
  if (equipped || !blessing.mustBeEquipped) return { kind: 'ready' };
  // The `use` is a cast like any book cast; the commands around it are the swap.
  const plan = useFromPackSteps(item, blessing.weapon, items, reads);
  const commands = (plan?.commands.length ?? 0) - 1;
  return commands < 1 ? { kind: 'not-worn' } : { kind: 'swap', commands };
}

/**
 * A spell as a candidate: one that lands on the caster and weighs something
 * the fight reads, with its expected cost and how long it lasts. Null where
 * it is neither.
 */
function priced(
  name: string,
  spell: WorldSpell,
  pricing: CandidatePricing,
  via: BlessingVia
): BlessingCandidate | null {
  if (!landsOnCaster(spell)) return null;
  const effect = effectOf(spell, pricing.level);
  return effect === null ? null : pricedAt(name, spell, effect, pricing, via);
}

/** A spell of this effect with its expected cost and how long it lasts. */
function pricedAt(
  name: string,
  spell: WorldSpell,
  effect: BlessingEffect,
  pricing: CandidatePricing,
  via: BlessingVia
): BlessingCandidate {
  // The book's own spelling, which its measurement was kept under; an item's spell by its whole name.
  const measured = pricing.learnedDuration(via.kind === 'book' ? name : spell.name);
  const lasts = realmLastsSeconds(spell, pricing.level, pricing.speed);
  return {
    name,
    spell,
    effect,
    cost: costOf(spell, pricing),
    duration:
      measured !== null && measured > 0
        ? { seconds: measured, from: 'measured' }
        : lasts !== null
          ? { seconds: lasts, from: 'realm' }
          : null,
    via
  };
}

/**
 * The mana a cast is expected to take, or the listed cost on MajorMUD, whose
 * odds nobody has measured: priced as unknown there, Auto-Choose Bless Spells
 * cast nothing on MajorBBS (Yang and Rayzor, 2027-01-01).
 */
function costOf(spell: WorldSpell, { sheet, family }: CandidatePricing): number | null {
  const odds = castOdds(spell, sheet, family);
  if (odds !== null) return odds.expectedMana.value;
  if (family !== 'majormud') return null;
  // A row stating a difficulty writes its mana only above zero, as `castOdds` reads it.
  return spell.mana ?? (spell.difficulty === undefined ? null : 0);
}

/** Whether the realm says the spell can be cast on its caster; an unstated aim is not a yes. */
function landsOnCaster(spell: WorldSpell): boolean {
  const aim = spellTargeting(spell.targets);
  return aim !== 'unknown' && castsOnSelf(aim);
}

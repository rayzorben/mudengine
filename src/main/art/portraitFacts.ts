/**
 * What a portrait request says about the character (todo 20261019-0931-01):
 * race and class, the look's phrase and the number for each of the six stats, gender, hair
 * and eyes where the look said them, and what is worn where a listing printed
 * the slot. Never the wounds: health moves all the time and each change would
 * be a new drawing, at most one an hour. The name is not a fact: it goes
 * beside them (`askerOf`), so the same look on two characters is one drawing.
 */
import { createHash } from 'node:crypto';

import { hairWords } from '../../shared/appearance';
import type { CharacterState } from '../../shared/character';
import { READIED, slotNameOf } from '../../shared/items';
import { bandOf, LOOK_STATS, type LookStat } from '../../shared/lookBands';
import type { PortraitAsker, PortraitFacts, PortraitGear } from '../../shared/portrait';

/**
 * A name the game could have given: letters only, the shape of all 454 names mudengine's players
 * record held on 2026-12-09 (the longest 10 letters). 30 leaves room without letting text through.
 */
const GAME_NAME = /^[A-Za-z]{1,30}$/;

/** Whose portrait this is, for the art server's gallery, or null before the name is read. */
export function askerOf(state: CharacterState): PortraitAsker | null {
  const { name, realm } = state;
  if (name === null || !GAME_NAME.test(name)) return null;
  return { name, realm };
}

/**
 * The facts, or null until everything they are made of has been read: `st`
 * for race, class and stats, `i` for the gear, and the look at this character.
 */
export function portraitFactsOf(state: CharacterState): PortraitFacts | null {
  const { race, className, appearance, progress, inventory } = state;
  if (race === null || className === null || appearance === null) return null;
  if (inventory.listedAt === null) return null;
  const phrases: Partial<Record<LookStat, string>> = {};
  const stats: Partial<Record<LookStat, number>> = {};
  for (const stat of LOOK_STATS) {
    const value = progress[stat];
    const phrase = bandOf(stat, value);
    if (value === null || phrase === null) return null;
    phrases[stat] = phrase;
    stats[stat] = value;
  }
  const gear: PortraitGear[] = inventory.items
    // A slot guessed from the realm's data is not one the listing printed, and
    // the lit light comes and goes: neither is drawn.
    .filter(
      (item) =>
        item.equipped && item.slot !== null && item.slot !== READIED && item.slotSource !== 'realm'
    )
    // The gateway knows the realm's slot names; a listing alias such as
    // `(Two handed)` sent as printed refused the whole portrait.
    .map((item) => ({ slot: slotNameOf(item.slot!) ?? item.slot!, item: item.name }))
    .sort((a, b) => a.slot.localeCompare(b.slot) || a.item.localeCompare(b.item));
  return {
    race,
    class: className,
    ...(appearance.gender === null ? {} : { gender: appearance.gender }),
    ...(appearance.hair === null ? {} : { hair: hairWords(appearance.hair) }),
    ...(appearance.eyes === null ? {} : { eyes: appearance.eyes }),
    ...(phrases as Record<LookStat, string>),
    stats: stats as Record<LookStat, number>,
    gear
  };
}

/** One name for one set of facts: what the portrait is kept under, and asked again by. */
export function factsHash(facts: PortraitFacts): string {
  const keys = Object.keys(facts).sort();
  const canonical = JSON.stringify(facts, keys.concat('slot', 'item'));
  return createHash('sha256').update(canonical).digest('hex').slice(0, 32);
}

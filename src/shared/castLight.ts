/**
 * A light a spell hands over: illuminate's light ball.
 *
 * Stock MajorMUD's and GreaterMUD's illuminate runs text block 4012,
 * `giveitem 1085`, and the light ball is a light like a torch (reach 100, 800
 * uses). The server prints nothing for the `giveitem` (`TextBlockPart.cs`),
 * so the cast is followed by `light light ball` unasked, as MegaMUD answers
 * `You cast illuminate!` with `use light ball`. Read from the realm databases
 * and the GreaterMUD source, 2026-11-30; no capture of the cast is on hand.
 *
 * Dependency-free, like everything in `src/shared/`.
 */
import type { CharacterState, KnownSpell } from './character';
import { chooseLight, guessLight, type CarriedLight } from './light';

/** One spell the realm says makes a light, with the light it makes. */
export interface CastLight {
  /** The spell's name, as the spellbook lists it. */
  spell: string;
  /** The realm's casting word. */
  short: string | null;
  /** The realm's mana column, or null where it states none. */
  mana: number | null;
  /** The light one cast puts in the pack. */
  item: string;
  /** The light's `IlluTarget`. */
  reach: number;
}

/** The realm's light spells this character's spellbook lists, at the spellbook's own cost. */
export function knownCastLights(
  spellbook: ReadonlyArray<KnownSpell> | null,
  realm: ReadonlyArray<CastLight>
): CastLight[] {
  const known: CastLight[] = [];
  for (const cast of realm) {
    const name = cast.spell.toLowerCase();
    const listed = (spellbook ?? []).find((spell) => spell.name.toLowerCase() === name);
    if (listed === undefined) continue;
    known.push({ ...cast, short: listed.short ?? cast.short, mana: listed.cost ?? cast.mana });
  }
  return known;
}

/**
 * The spell to cast for a room at `level`, or null where none reaches or the
 * room needs none: `chooseLight`'s answer over the lights the casts make.
 * `level` undefined is a dark room the realm records no level for
 * (`guessLight`).
 */
export function chooseCast(
  level: number | undefined,
  vision: number,
  casts: ReadonlyArray<CastLight>,
  dim = false
): CastLight | null {
  // Chosen as the lights the casts would put in the pack, so one rule picks both.
  const made = casts.map(castAsCarried);
  const choice = level === undefined ? guessLight(made) : chooseLight(level, vision, made, dim);
  if (choice.kind !== 'ready') return null;
  return casts[made.indexOf(choice.light)] ?? null;
}

/** The light a cast would put in the pack, for a plan made before it is cast. */
export function castAsCarried(cast: CastLight): CarriedLight {
  return { name: cast.item, reach: cast.reach, charges: null, lit: false };
}

/** Whether the mana the statline last stated pays for the cast; unstated on either side is tried. */
export function hasManaFor(cast: CastLight, state: Pick<CharacterState, 'vitals'>): boolean {
  const mana = state.vitals.mana;
  return mana === null || cast.mana === null || mana >= cast.mana;
}

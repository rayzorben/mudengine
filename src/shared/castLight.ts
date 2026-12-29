/**
 * A light a spell makes. Illuminate (stock MajorMUD, GreaterMUD) runs text
 * block 4012, `giveitem 1085`: a light ball (reach 100, 800 uses) the server
 * hands over without a line (`TextBlockPart.cs`), so `light light ball`
 * follows the cast unasked, as MegaMUD's `use light ball` does. Starlight
 * (spell 26, druid magic, 4 mana) is itself the light: `RoomIllu` 175 on its
 * caster while it is up, which the server adds to the room's level
 * (`Room.CurrentRoomIllu`, `Player.ShowRoom`). Realm databases and GreaterMUD
 * source, 2026-11-30 and 2026-12-10; no capture of either cast.
 *
 * Dependency-free, like everything in `src/shared/`.
 */
import type { ActiveBuff, CharacterState, KnownSpell } from './character';
import { DESC_MESSAGE_ABILITY, START_MESSAGE_ABILITY } from './abilities';
import {
  chooseLight,
  guessLight,
  NIGHT_VISION_ABILITY,
  ROOM_LIGHT_ABILITY,
  type CarriedLight
} from './light';
import { spellTargeting } from './spellcraft';
import type { WorldSpell } from './world';

interface CastLightSpell {
  /** The spell's name, as the spellbook lists it. */
  spell: string;
  /** The realm's casting word. */
  short: string | null;
  /** The realm's mana column, or null where it states none. */
  mana: number | null;
  /** What the light adds to the room's level: an item's `IlluTarget`, a spell's own light. */
  reach: number;
}

/** A spell that hands over a light to be lit: `item` is what one cast puts in the pack. */
export type HandedLight = CastLightSpell & { kind: 'item'; item: string };

/**
 * A spell that lights its caster for as long as it is up. `sharesName` is set
 * where the realm has another spell a player casts under the same name:
 * Paradigm's second starlight (5820, `strl`) lights nothing.
 */
export type SpellLight = CastLightSpell & { kind: 'self'; sharesName?: true };

/** One spell the realm says makes a light. */
export type CastLight = HandedLight | SpellLight;

/** The columns a spell may carry and still be a light and nothing else. */
const LIGHT_ONLY: ReadonlySet<number> = new Set([
  NIGHT_VISION_ABILITY,
  ROOM_LIGHT_ABILITY,
  DESC_MESSAGE_ABILITY,
  START_MESSAGE_ABILITY
]);

/**
 * What a spell adds to its caster's sight while it is up, or 0 for a spell
 * that is not a light and nothing else: one that lasts, that is cast on its
 * caster alone, and whose every column is `Illu`, `RoomIllu` or a message. A
 * light column of 0 takes the spell's power (`Spell.cs:1406`), at its lower
 * end and before level raises it, so the figure is the least a cast gives.
 * Cross of vengeance lights 200 and takes 15 from stealth, so it is never
 * cast for light. Paradigm's illuminate (night vision 95) is cast on anyone
 * and `spell-messages.csv` has no sentences for it, so the client could not
 * tell when it is up; it is left out until a capture shows them (2026-12-10).
 */
export function spellLightOf(
  spell: Pick<WorldSpell, 'abilities' | 'power' | 'duration' | 'targets'>
): number {
  if ((spell.duration ?? 0) <= 0) return 0;
  if (spellTargeting(spell.targets) !== 'self') return 0;
  if ((spell.abilities ?? []).some(([ability]) => !LIGHT_ONLY.has(ability))) return 0;
  return lightWhileUp(spell);
}

/**
 * What any spell adds to its caster's sight while it is up, whatever else it
 * does: cross of vengeance's 200 beside its fifteen off stealth.
 */
export function lightWhileUp(spell: Pick<WorldSpell, 'abilities' | 'power'>): number {
  const floor = Math.min(...(spell.power ?? [0, 0]));
  let total = 0;
  for (const [ability, value] of spell.abilities ?? []) {
    if (ability !== NIGHT_VISION_ABILITY && ability !== ROOM_LIGHT_ABILITY) continue;
    total += value !== 0 ? value : floor;
  }
  return Math.max(0, total);
}

/** Whether the cast leaves a light in the pack, which can be given away. */
export function handsOver(cast: CastLight): cast is HandedLight {
  return cast.kind === 'item';
}

/**
 * The realm's light spells this character's spellbook lists, at the spellbook's
 * own word and cost. A name the realm gives two spells (`sharesName`) is
 * this one only where the spellbook states the realm's casting word for it:
 * a row with no word could be either, and is taken as neither.
 */
export function knownCastLights(
  spellbook: ReadonlyArray<KnownSpell> | null,
  realm: ReadonlyArray<CastLight>
): CastLight[] {
  const known: CastLight[] = [];
  for (const cast of realm) {
    const name = cast.spell.toLowerCase();
    const told = cast.kind === 'self' && cast.sharesName === true;
    const listed = (spellbook ?? []).find(
      (spell) => spell.name.toLowerCase() === name && (!told || sameWord(spell.short, cast.short))
    );
    if (listed === undefined) continue;
    known.push({ ...cast, short: listed.short ?? cast.short, mana: listed.cost ?? cast.mana });
  }
  return known;
}

/** Two casting words, both stated and the same. */
function sameWord(a: string | null, b: string | null): boolean {
  return a !== null && b !== null && a.toLowerCase() === b.toLowerCase();
}

/**
 * Whether a spell that lights its caster is among the spells up. By the
 * buff's own name only: one it could be (`candidates`) is not light to walk by.
 */
function isUp(cast: CastLight, buffs: ReadonlyArray<ActiveBuff>): boolean {
  if (cast.kind !== 'self') return false;
  const name = cast.spell.toLowerCase();
  return buffs.some((buff) => buff.spell.toLowerCase() === name);
}

/**
 * The known light spells a cast would still add light from: a spell already
 * up is in `Sight.vision` (`spellVision`), and casting it again adds nothing.
 */
export function castable(
  known: ReadonlyArray<CastLight>,
  buffs: ReadonlyArray<ActiveBuff>
): CastLight[] {
  return known.filter((cast) => !isUp(cast, buffs));
}

/** What the known light spells that are up add to what the character sees by. */
export function spellVision(
  known: ReadonlyArray<CastLight>,
  buffs: ReadonlyArray<ActiveBuff>
): number {
  let total = 0;
  for (const cast of known) if (isUp(cast, buffs)) total += cast.reach;
  return total;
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

/** What a cast makes, by name: the item handed over, or the spell itself. */
export function lightNamed(cast: CastLight): string {
  switch (cast.kind) {
    case 'item':
      return cast.item;
    case 'self':
      return cast.spell;
    default: {
      const never: never = cast;
      return never;
    }
  }
}

/** A cast's light as one in the pack, for a plan made before it is cast. */
export function castAsCarried(cast: CastLight): CarriedLight {
  return { name: lightNamed(cast), reach: cast.reach, charges: null, lit: false };
}

/** Whether the mana the statline last stated pays for the cast; unstated on either side is tried. */
export function hasManaFor(cast: CastLight, state: Pick<CharacterState, 'vitals'>): boolean {
  const mana = state.vitals.mana;
  return mana === null || cast.mana === null || mana >= cast.mana;
}

/**
 * Which spells may have just been put on this character, and at what level:
 * read off the landing line, the character's own commands and the world
 * database. `EffectClocks` meets them with the effect's own sentence.
 */
import type { WorldGraph } from '../world/WorldGraph';
import { castAimedAt, isSelfTarget, lastingCastOnSelf } from '../../shared/aim';
import type { Block } from '../../shared/blocks';
import type { CharacterState } from '../../shared/character';
import { commandOf } from '../../shared/commands';
import { itemInvocation } from '../../shared/items';
import { spellSlots } from '../../shared/menace';
import { isTargetLine } from '../../shared/messages';
import { spellKey } from '../../shared/spell-messages';
import { nameAnswersTo, phraseKey, roomId, type WorldMob } from '../../shared/world';

/** A spell and the level its length grows by; a null level is one nothing has said. */
export interface PossibleCast {
  readonly spell: number;
  readonly level: number | null;
  readonly by: 'player' | 'mob';
}

/** What a landing line says about the cast: whose it is, and which rows print the line. */
export interface Landing {
  /** The names the line prints; none where it names nobody (`You are knocked off your feet…`). */
  readonly names: readonly string[];
  /** The spells whose landing line it is; null where the line does not say. */
  readonly ids: ReadonlySet<number> | null;
}

/** A line that can be a spell landing on this character; null for every other line. */
export function landingOf(block: Block): Landing | null {
  const g = block.groups;
  const named = (name: string | undefined): string[] => (name === undefined ? [] : [name]);
  switch (block.type) {
    case 'realm-message':
    case 'user-hits':
      // The room's line is a spell on somebody else.
      if (!isTargetLine(g)) return null;
      return {
        names: g['fills']?.split('|') ?? named(g['attacker']),
        ids: g['spells'] === undefined ? null : new Set(g['spells'].split('|').map(Number))
      };
    // A gaze (`An eyestalk of the beholder gazes at you!`) has the shape of a miss, and is
    // read as one; the effect's sentence straight after it says it landed.
    case 'mob-misses':
    case 'mob-hits':
      return { names: named(g['attacker']), ids: null };
    case 'spell-cast':
      return g['target']?.toLowerCase() === 'you' ? { names: named(g['caster']), ids: null } : null;
    default:
      return null;
  }
}

/**
 * Every spell a monster can put on the character and the level its length grows
 * by: an attack's own, and 0 for the rest. A cast between rounds runs its base
 * length whatever level its row states (MajorMUD, captures to 2026-12-27: Leo
 * the Quick's flash 15s, the shard creature's zaps 3s, the dark priest's curse
 * 120s), and the server casts a blow's hit spell at 0.
 */
export function mobCasts(mob: WorldMob): PossibleCast[] {
  const profiles = mob.profiles ?? [];
  const attacks = profiles.flatMap((row) => spellSlots({ ...row, casts: [] }, () => 1));
  const flat = profiles.flatMap((row) => row.casts.map((cast) => cast.spell));
  if (mob.deathSpell !== undefined) flat.push(mob.deathSpell);
  return [
    ...attacks.map(({ spell, level }): PossibleCast => ({ spell, level, by: 'mob' })),
    ...flat.map((spell): PossibleCast => ({ spell, level: 0, by: 'mob' }))
  ];
}

/** What a sent command is read against. */
export type CommandWorld = Pick<WorldGraph, 'byId' | 'itemsNamed' | 'spellNamed'>;

/**
 * The spells a command of this character's can put on it, all cast at its own
 * level (`TextBlockPart.cs` and `UseCommand.cs` both cast as the player): a
 * room command's (`touch gem`), an item's in the pack (`use wand`), and a spell
 * named by its own word (`skin`) or behind `c`, unless aimed at somebody else.
 */
export function commandCasts(
  command: string,
  state: Pick<CharacterState, 'name' | 'room' | 'inventory' | 'progress' | 'spellbook'>,
  world: CommandWorld
): PossibleCast[] {
  const said = phraseKey(command);
  const { map, number } = state.room;
  const here = map === null || number === null ? undefined : world.byId(roomId(map, number));
  const spells = (here?.commands ?? [])
    .filter((answer) => answer.say.some((phrase) => phraseKey(phrase) === said))
    .flatMap((answer) => answer.casts ?? []);
  const argument = said.split(/\s+/).slice(1).join(' ');
  const verb = commandOf(said);
  const uses = verb === 'Use' || verb === 'Drink';
  const carried = (uses ? state.inventory.items : [])
    .map((item) => item.name)
    .filter((name) => nameAnswersTo(name.toLowerCase(), argument));
  for (const item of Object.values(world.itemsNamed(carried)))
    spells.push(...(itemInvocation(item)?.spells ?? []));
  const cast = castAimedAt(said, state.spellbook, (word) => world.spellNamed(word));
  const onSelf = cast !== null && (cast.aimed === '' || isSelfTarget(cast.aimed, state.name));
  const own = onSelf ? world.spellNamed(cast.word) : null;
  if (own !== null) spells.push(own.id);
  return spells.map((spell) => ({ spell, level: state.progress.level, by: 'player' }));
}

/** A cast line naming its spell, and the player it is by. */
export interface NamedCast {
  readonly spell: string;
  readonly level: number | null;
}

/**
 * The player's lasting cast on this character a `spell-cast` line prints, or
 * null for a monster's or a cast on anybody else: this character's own at its
 * level, a party member's at the level its `@stats` gave, and any other
 * player's at none.
 */
export function playerCast(
  block: Block,
  state: Pick<CharacterState, 'name' | 'progress' | 'party'>,
  isMob: (name: string) => boolean
): NamedCast | null {
  const { spell, caster } = block.groups;
  if (block.type !== 'spell-cast' || spell === undefined || caster === undefined) return null;
  if (!lastingCastOnSelf(block.groups, state.name)) return null;
  if (isSelfTarget(caster, state.name))
    return { spell: spellKey(spell), level: state.progress.level };
  if (isMob(caster)) return null;
  const who = caster.toLowerCase();
  const member = state.party.members.find((one) => one.name.toLowerCase() === who);
  return { spell: spellKey(spell), level: member?.sheet?.level ?? null };
}

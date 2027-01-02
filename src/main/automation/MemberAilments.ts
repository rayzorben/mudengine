/**
 * What a line of the room says about a party member's condition: a spell that
 * poisons, holds or blinds landing on one, and a poison cure landing on one.
 * Soul stood poisoned for two minutes beside a cleric who had seen `A volley
 * of blow darts sink into Soul!` (OmniverseBBS, 2026-12-29). Read by
 * `PartyCures`. A disease is never read here, since no ability names one.
 * `mudengine-automation` › `parts/recovery.md`.
 */
import { carriesAbility, HAZARD_ABILITY } from '../../shared/abilities';
import type { Block } from '../../shared/blocks';
import { joinedMember, type CharacterState, type PartyMember } from '../../shared/character';
import type { Cure } from '../../shared/castOrder';
import { isRoomLine } from '../../shared/messages';
import { splitSpells } from '../../shared/spell-messages';
import {
  castAnnounced,
  holdsMovement,
  poisons,
  spellServes,
  spellTargeting
} from '../../shared/spellcraft';
import type { WorldSpell } from '../../shared/world';
import type { CureNeed } from './PeerCare';

/** The realm's spells, by the name a cast prints and by the number a message row carries. */
export interface RealmSpells {
  named: (name: string) => WorldSpell | null;
  byId: (id: number) => WorldSpell | null;
}

/**
 * The member this line shows a spell landing on, and the cure for what every
 * spell it could be does. Null where the spells differ, where the line names a
 * whole room, or where the last name in it is not a member.
 */
export function ailmentLanded(
  block: Block,
  state: CharacterState,
  spells: RealmSpells
): CureNeed | null {
  const landed = landing(block, spells);
  if (landed === null) return null;
  const member = joinedMember(state, landed.on ?? '');
  const [first, ...others] = landed.spells.map(cureFor);
  if (member === undefined || first === undefined || first === null) return null;
  return others.every((cure) => cure === first) ? { member: member.name, cure: first } : null;
}

/** The member this line shows a poison cure landing on, whoever cast it. */
export function poisonCuredOn(
  block: Block,
  state: CharacterState,
  spells: RealmSpells
): PartyMember | null {
  if (block.type !== 'spell-cast' || castAnnounced(block)) return null;
  const spell = spells.named(block.groups['spell'] ?? '');
  if (!spellServes(spell?.abilities).poisoned) return null;
  return joinedMember(state, block.groups['target'] ?? '') ?? null;
}

/** Who a line shows a spell landing on, and every spell it could be. */
function landing(
  block: Block,
  spells: RealmSpells
): { on: string | undefined; spells: (WorldSpell | null)[] } | null {
  const g = block.groups;
  if (block.type === 'spell-cast' && !castAnnounced(block)) {
    return { on: g['target'], spells: [spells.named(g['spell'] ?? '')] };
  }
  if (block.type !== 'realm-message' || g['spells'] === undefined || !isRoomLine(g)) return null;
  // The target is the last name in every room line of one: `%s throws a %s on %s, entangling them!`.
  return {
    on: g['fills']?.split('|').at(-1),
    spells: splitSpells(g['spells']).map((id) => spells.byId(Number(id)))
  };
}

/** The cure for what a spell does to the one it lands on; null for a spell on a whole room. */
function cureFor(spell: WorldSpell | null): Cure | null {
  if (spell === null || spellTargeting(spell.targets) === 'enemies') return null;
  if (holdsMovement(spell)) return 'freedom';
  if (poisons(spell)) return 'poison';
  // `BlindUser` alone: a cure ends no darkness (`cureReach`, GitHub #28).
  return carriesAbility(spell.abilities, HAZARD_ABILITY.blind) ? 'blindness' : null;
}

/**
 * Who outside the party wants curing, from the sheets other players share
 * with this character (todo 20261031-1156-01): a sharer its own client says
 * is poisoned, blind, diseased or held, while the room's own list shows them here.
 * A sheet's room never decides that, since a sheet can lie and a cast at
 * somebody elsewhere is refused. `PartyCures` casts what this finds, through
 * the same queue and waits as for a member. `mudengine-session` ›
 * `parts/peers.md`.
 */
import {
  joinedMembers,
  standingHere,
  type Afflictions,
  type CharacterState
} from '../../shared/character';
import { CURES, type Cure } from '../../shared/castOrder';
import { newestSheets, type SharedSheet } from '../../shared/peers';
import { playerKey } from '../../shared/players';
import { CURE_CONDITION } from '../../shared/spellcraft';

/** A character to cure, and of what. */
export interface CureNeed {
  member: string;
  cure: Cure;
}

/** The cures a shared sheet's conditions call for (`CURE_CONDITION`), in the order they are cast. */
export function curesFor(afflictions: Afflictions): Cure[] {
  return CURES.filter((cure) => afflictions[CURE_CONDITION[cure]] === 'yes');
}

/** Sharers standing here who are not in this character's party, and what each wants cured. */
export function peerCareNeeds(state: CharacterState, sheets: readonly SharedSheet[]): CureNeed[] {
  const here = standingHere(state);
  const party = new Set(joinedMembers(state).map((member) => playerKey(member.name)));
  const self = state.name === null ? null : playerKey(state.name);
  const needs: CureNeed[] = [];
  for (const [key, shared] of newestSheets(sheets)) {
    const { afflictions } = shared.sheet;
    if (key === self || party.has(key) || !here.has(key) || afflictions === null) continue;
    for (const cure of curesFor(afflictions)) needs.push({ member: shared.from.name, cure });
  }
  return needs;
}

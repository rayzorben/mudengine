/**
 * Who else is here to share a kill with (todos 70, AutoHunt's company): a
 * person standing in the room or holding a claim, never this character and
 * never a party member. `Mob.cs:2270` divides a kill's experience among
 * everybody who hit it, so this is what a measured rate, and a learned kill,
 * must know about. The party's own share of a kill is `killShare` (todo 48).
 */
import { joinedMembers, type CharacterState } from './character';

/**
 * The first other person here, or null. `unplaced`: a name the realm cannot
 * place counts as a player, since learning from a shared kill would record a
 * share.
 */
export function companyIn(
  state: Pick<CharacterState, 'name' | 'party' | 'room' | 'combat'>,
  unplaced = false
): string | null {
  const mine = new Set(state.party.members.map((member) => member.name.toLowerCase()));
  const own = state.name?.toLowerCase() ?? '';
  const other = (name: string): boolean => {
    const key = name.toLowerCase();
    return key !== own && !mine.has(key);
  };
  return (
    state.room.occupants.find(
      (who) => (who.kind === 'player' || (unplaced && who.kind === 'unknown')) && other(who.name)
    )?.name ??
    Object.values(state.combat.claimed).find((claim) => other(claim.by))?.by ??
    null
  );
}

/** A kill nobody could have shared: no party, and nobody else here. */
export function killedAlone(
  state: Pick<CharacterState, 'name' | 'party' | 'room' | 'combat'>
): boolean {
  return state.party.members.length === 0 && companyIn(state, true) === null;
}

/**
 * How many ways a kill's experience splits in this character's party (todo
 * 48): every member who joined, this character among them, and 1 alone.
 * `Mob.Killed` divides `Exp × XPMultiplier` among the players in the room
 * targeting the monster, and a party attacks one target together.
 */
export function killShare(state: Pick<CharacterState, 'name' | 'party'>): number {
  return joinedMembers(state).length + 1;
}

/**
 * This character's exp an hour over the figure the simulator reports for a
 * party (`huntParty.ts`). The simulator fights with the `rated` members, this
 * character among them, and reports one member's part of what they earn
 * together: P / rated. The server splits each kill among everybody in the
 * party there, `share` of them (`killShare`: the rated and the members with
 * no saved character, who deal nothing in the simulator and are still paid).
 * So this character earns P / share, which is the reported figure × rated /
 * share. Alone that is 1; two rated, 1; one rated and one not, 1/2.
 *
 * Both counts are of the members who have joined, wherever they stand when
 * asked: a party is who follows the leader, the hunt walks the leader to the
 * spot and its followers come with it. Never above 1, so a rating made for
 * more members than now share a kill credits this character with no more
 * than its own part of what the rated party earns.
 */
export function ownPartOfRated(rated: number, share: number): number {
  const fighting = Math.max(1, rated);
  return fighting / Math.max(fighting, share);
}

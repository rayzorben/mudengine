/**
 * What `Your command had no effect.` and `You do not see <name> here!` take out
 * of the room and the fight: every occupant, the target and each attacker the
 * refused command's argument answers to. Out of `CharacterTracker` whole; the
 * account is `mudengine-wire` › `parts/room.md`.
 */
import type { CharacterState } from '../../shared/character';
import { mobKey, nameAnswersTo } from '../../shared/world';

/** The state with what `aimed` names gone, or null where it named nothing here. */
export function notHere(s: CharacterState, aimed: string): CharacterState | null {
  // The server's own matching rule, not a leading prefix: `du` reaches
  // `practice dummy`. See `nameAnswersTo`.
  const answers = (name: string): boolean => nameAnswersTo(mobKey(name), aimed);
  const gone = s.room.occupants.filter((who) => answers(who.name));
  const names = new Set(gone.map((who) => mobKey(who.name)));
  /*
   * **The room listing is not the gate.** It used to be — `gone.length
   * === 0` returned early — so a monster the room had *already* dropped
   * kept its place in `attackers` for ever, and that is the state a
   * client cannot get out of on its own: `fightIsRunning` (`shared/character.ts`)
   * reads `attackers`, so the walk stops and books a failed leg, three
   * of which end the lap; `retaliation` re-proposes the attack on every
   * state change; and every one of them comes back here to be refused by
   * the same sentence that should have ended it. Measured 2026-09-02
   * (`2026-09-02_18-07-07_festus.mudcap.jsonl`, t=4865201): the room
   * block arrived with no `Also here:` at all, the rat that had lunged a
   * second earlier stayed on the books, and `pu angry giant rat` went out
   * three more times over the following forty seconds — into a room the
   * client had itself just listed as empty — with the lap stopped for the
   * whole of it.
   *
   * So the fight's own two fields are matched against the name directly.
   * Nothing is invented by that: a command that named an item, a
   * direction, or nothing at all answers to no monster this client is
   * fighting, exactly as it answers to no occupant.
   *
   * **And the trade, stated in both directions.** This sentence is the
   * generic *the command did nothing*, not a refusal that names a
   * target, so `aimed` is whatever the last command's argument was —
   * `rem cloak` while a `cloaked figure` swings would clear it, since
   * `nameAnswersTo` is prefix-or-word-start. The window is narrow: the
   * monster must be genuinely attacking, absent from `room.occupants`,
   * and share a name with an unrelated argument. And what it costs when
   * it happens is that `fightIsRunning` and `Recovery.fightIsHere` both
   * go quiet on a fight still running — one spent command, since being
   * attacked breaks a rest and the next blow re-files the attacker.
   * Against a deadlock nothing but a person can end, that is the cheaper
   * error, and it is the same *correction that corrects itself* argument
   * the tracker's experience line makes.
   */
  const target = s.combat.target !== null && answers(s.combat.target) ? null : s.combat.target;
  // What the server says is not here is not attacking: a stale attacker is a corpse to swing at.
  const attackers = s.combat.attackers.filter((name) => !answers(name));
  if (
    gone.length === 0 &&
    target === s.combat.target &&
    attackers.length === s.combat.attackers.length
  ) {
    return null;
  }
  return {
    ...s,
    room: {
      ...s.room,
      occupants: s.room.occupants.filter((who) => !names.has(mobKey(who.name)))
    },
    combat:
      target === s.combat.target && attackers.length === s.combat.attackers.length
        ? s.combat
        : { ...s.combat, target, attackers, health: target === null ? null : s.combat.health }
  };
}

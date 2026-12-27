/**
 * The figures a fight's odds depend on, as one string (`Errands.fitness`), kept
 * by the parts of the state it reads: the odds book asks with every state, and
 * building it again for each was 3% of a line's time on the hosted client
 * (2026-12-14). A field read here is named in `FITNESS_READS`, and what is read
 * from outside the state is an argument. See mudengine-automation ›
 * `parts/combat.md` › *The book's key is kept by the parts it reads*.
 */
import { gearEffect } from '../../shared/blessingeffects';
import { ownAlignment, packRows, type CharacterState } from '../../shared/character';
import { keptByFields } from '../../shared/keptByParts';
import type { RealmFamily } from '../../shared/realm';
import { statedNow } from '../../shared/stated';
import { wieldedWeapon } from '../../shared/verdict';

/** The parts of the state the key reads. */
type FitnessState = Pick<
  CharacterState,
  'progress' | 'name' | 'online' | 'className' | 'race' | 'inventory' | 'stated' | 'buffs' | 'party'
>;
const FITNESS_READS: { readonly [Field in keyof FitnessState]: true } = {
  progress: true,
  name: true,
  online: true,
  className: true,
  race: true,
  inventory: true,
  stated: true,
  buffs: true,
  party: true
};

/** The key for a state, the server's family, the attack typed and the items some monster spares a holder for. */
export type FitnessKey = (
  state: CharacterState,
  family: RealmFamily | null,
  attack: string,
  spared: ReadonlySet<number> | undefined
) => string;

/** One character's key, with the last answers kept. */
export function fitnessKey(): FitnessKey {
  return keptByFields(
    2,
    FITNESS_READS,
    (
      state: FitnessState,
      family: RealmFamily | null,
      attack: string,
      spared: ReadonlySet<number> | undefined
    ): string => {
      const { progress } = state;
      return [
        progress.level,
        ownAlignment(state),
        progress.armourClass,
        progress.damageResist,
        progress.magicRes,
        progress.agility,
        progress.intellect,
        progress.charm,
        progress.strength,
        state.className,
        // The race row's crits and martial rows (`realmClass`).
        state.race,
        JSON.stringify(wieldedWeapon(state.inventory.items)),
        // The accuracy and martial rows of what is worn (`gearEffect`): gloves move a punch and leave the printed sheet as it is.
        JSON.stringify(gearEffect(state.inventory.items)),
        family,
        JSON.stringify(statedNow(state)),
        attack,
        JSON.stringify(sparedHeld(state.inventory, spared))
      ].join('|');
    }
  );
}

/** The items held that some monster spares their holder for, in row order: who waits moves with them. */
function sparedHeld(
  inventory: CharacterState['inventory'],
  spared: ReadonlySet<number> | undefined
): number[] {
  if (spared === undefined || spared.size === 0) return [];
  return (packRows(inventory) ?? []).filter((id) => spared.has(id)).sort((a, b) => a - b);
}

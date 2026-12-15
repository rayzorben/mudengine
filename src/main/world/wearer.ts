/**
 * Who a character is, in the realm's own row ids: the join the equip check
 * (`src/shared/gear.ts`) needs, made once for the pack card, the console's
 * rewritten listing and a slot's quick view, so a Paladin cannot be one class
 * to one of them and another to the next.
 */
import { ownAlignment, type CharacterState } from '../../shared/character';
import type { Wearer } from '../../shared/gear';
import { ANTI_MAGIC_ABILITY, carriesAbility } from '../../shared/abilities';
import type { WorldGraph } from './WorldGraph';

/** What of the realm the join reads. */
export type WearerRealm = Pick<WorldGraph, 'classNamed' | 'raceId' | 'namedClasses' | 'namedRaces'>;

/** The parts of the state the join reads. */
export type WearerState = Pick<
  CharacterState,
  'className' | 'race' | 'progress' | 'name' | 'online'
>;

/**
 * Those parts by name, for an answer made from a wearer to be kept by them
 * (`keptByFields`): a part read here is one named here, and the type says so.
 */
export const WEARER_READS: { readonly [Field in keyof WearerState]: true } = {
  className: true,
  race: true,
  progress: true,
  name: true,
  online: true
};

/** Null throughout until a stat sheet has printed, and null is unknown. */
export function wearerOf(state: WearerState, world: WearerRealm | null): Wearer {
  const row = world && state.className ? world.classNamed(state.className) : null;
  return {
    classId: row?.id ?? null,
    raceId: world && state.race ? world.raceId(state.race) : null,
    level: state.progress.level,
    strength: state.progress.strength,
    alignment: ownAlignment(state),
    weaponType: row?.weaponType ?? null,
    armourType: row?.armourType ?? null,
    antiMagic: row ? carriesAbility(row.abilities, ANTI_MAGIC_ABILITY) : null,
    classNames: world?.namedClasses() ?? {},
    raceNames: world?.namedRaces() ?? {}
  };
}

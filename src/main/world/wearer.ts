/**
 * Who a character is, in the realm's own row ids: the join the equip check
 * (`src/shared/gear.ts`) needs, made once for the pack card, the console's
 * rewritten listing and a slot's quick view, so a Paladin cannot be one class
 * to one of them and another to the next.
 */
import { ownAlignment, type CharacterState } from '../../shared/character';
import type { Alignment } from '../../shared/alignment';
import { UNKNOWN_WEARER, type Wearer } from '../../shared/gear';
import { ANTI_MAGIC_ABILITY, carriesAbility } from '../../shared/abilities';
import type { WorldClass } from '../../shared/world';

/** What of the realm the join reads: `WorldGraph`'s own answers, below it since the router's port names them. */
export interface WearerRealm {
  classNamed(name: string): WorldClass | null;
  raceId(name: string): number | null;
  namedClasses(): Record<number, string>;
  namedRaces(): Record<number, string>;
}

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

/** What the class row decides of what goes on; null throughout for a class nobody has read. */
function classLimits(
  row: WorldClass | null
): Pick<Wearer, 'classId' | 'weaponType' | 'armourType' | 'antiMagic'> {
  return {
    classId: row?.id ?? null,
    weaponType: row?.weaponType ?? null,
    armourType: row?.armourType ?? null,
    antiMagic: row ? carriesAbility(row.abilities, ANTI_MAGIC_ABILITY) : null
  };
}

/** Null throughout until a stat sheet has printed, and null is unknown. */
export function wearerOf(state: WearerState, world: WearerRealm | null): Wearer {
  return {
    ...classLimits(world && state.className ? world.classNamed(state.className) : null),
    raceId: world && state.race ? world.raceId(state.race) : null,
    level: state.progress.level,
    strength: state.progress.strength,
    alignment: ownAlignment(state),
    classNames: world?.namedClasses() ?? {},
    raceNames: world?.namedRaces() ?? {}
  };
}

/** The parts of a traveller the check reads, as row ids (`Traveller`). */
export interface WearerRows {
  classId?: number | null;
  raceId?: number | null;
  level?: number | null;
  alignment?: Alignment | null;
}

/** `wearerOf` for a traveller, who carries row ids and no names: absent is unknown. */
export function wearerByRow(
  who: WearerRows,
  world: Pick<WearerRealm, 'classNamed' | 'namedClasses'>
): Wearer {
  const name = who.classId == null ? undefined : world.namedClasses()[who.classId];
  return {
    ...UNKNOWN_WEARER,
    ...classLimits(name === undefined ? null : world.classNamed(name)),
    raceId: who.raceId ?? null,
    level: who.level ?? null,
    alignment: who.alignment ?? null
  };
}

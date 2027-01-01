/**
 * What a walk's traveller prices a room with: the lair in it, the run past
 * it, the room's own spell and a one-off hit, each against the character as
 * it stands. Built here from what the caller reads them off, so the session
 * (`Errands.travellerNow`) and a route read planned on the route worker
 * (`routeRead.ts`) price a room the same way. See `mudengine-world` ›
 * `parts/routing.md`.
 */
import type { CharacterState } from '../../shared/character';
import type { GateFacts } from '../../shared/gates';
import { passShare, type LairPass } from '../../shared/verdict';
import {
  hazardAvoided,
  hazardCarried,
  wardsUpCarrying,
  type RoomId,
  type WorldRoom
} from '../../shared/world';
import { tuning } from '../app/tuning';
import { healthShare } from './healthShare';
import { relocatingShare } from './relocating';
import type { Traveller } from './Router';
import type { LairRunner } from './runRisk';
import type { WorldGraph } from './WorldGraph';

/**
 * The health the character has now, for a share of it, null while unread.
 * The maximum stands in for an unread current where a share is a price (a
 * room's spell, a lair); it does not for a one-off hit, whose wall is the
 * whole bar and a fall that can kill is not priced on a guess.
 */
export function healthOf(
  vitals: Pick<CharacterState['vitals'], 'hp' | 'hpMax'>,
  maxStandsIn: boolean
): number | null {
  const health = maxStandsIn ? (vitals.hp ?? vitals.hpMax) : vitals.hp;
  return health !== null && health > 0 ? health : null;
}

/**
 * What a room's own spell is expected to cost a character, as a share of
 * `health` (`Traveller.hazard`, todo 01). The damage is a figure the realm
 * states. What varies is the pack (a log raft turns eight hundred and
 * forty-five rooms of the Silver River from a wall into a corridor) and the
 * bar.
 */
export function roomHazardShare(
  world: Pick<WorldGraph, 'hazardOf' | 'itemsCasting'>,
  room: WorldRoom,
  /** Who the character is, and the wards it has up or wears (`Traveller`'s own reading). */
  who: GateFacts & Pick<Traveller, 'spellsUp' | 'ward' | 'usesWards'>,
  carrying: readonly number[],
  health: number | null
): number | null {
  // Who the character is: the realm gates some effects on level and
  // alignment, and a sandstorm that cannot catch this character is not a
  // price it pays. A room spell a worn item negates does nothing to it (`hazardOf`).
  const stated = world.hazardOf(room, who, who.ward);
  if (stated === null) return null;
  // A ward a carried item casts is up by the step in, where `Wards` uses it
  // first: the waterskin opens desert spell 2's rooms, which teleport.
  const wards = wardsUpCarrying(stated, carrying, who.spellsUp, who.usesWards, (spell) =>
    world.itemsCasting(spell)
  );
  // Carrying what stops it is not *unknown*, it is *free*: the room costs a
  // plain step, which is what it is for that character.
  if (hazardAvoided(stated, carrying, wards)) return null;
  // A room that moves the character is a wall (`relocatingShare`).
  const relocating = relocatingShare(stated, carrying, wards);
  if (relocating !== null) return relocating;
  // And what stops one effect of it takes that effect off the price.
  const hazard = hazardCarried(stated, carrying, wards);
  if (health === null) return null;
  /*
   * A chain the reader could not follow prices as a *discouragement* rather
   * than as nothing: `graveyard summon` and `fire trigger` end in verbs this
   * client cannot evaluate, and walking such a room for free is exactly what
   * put a route down the Silver River. `unreadHazardShare` is what a step
   * through one is worth as a share of the bar — small, and never zero.
   */
  /*
   * The worse of the two, not one or the other: `unread` means the chain
   * carried on past what this reader could follow, so a spell that does a
   * readable ten and then something unreadable is *at least* the ten. Taking
   * the damage alone would let the unread half read as nothing.
   */
  const read = hazard.damage === undefined ? null : hazard.damage / health;
  // A chain that can put a monster in the room is priced on the same
  // discouragement: what it does is what a lair does, and how much is a
  // number this cannot weigh without knowing what turns up.
  const unread =
    hazard.unread === true || hazard.summons === true ? tuning().world.unreadHazardShare : null;
  if (read === null) return unread;
  return unread === null ? read : Math.max(read, unread);
}

/** What a walk's prices are read off. */
export interface WalkPricing {
  /** The weighed pass through a room: its lair's, or who the wire timed coming in (`passHere`). */
  pass(room: WorldRoom): LairPass | null;
  /** The run past a room; null with no realm to read one off. */
  run: LairRunner | null;
  /** The room's own spell as a share of health, with these items carried (`roomHazardShare`). */
  hazard(room: WorldRoom, carrying: readonly number[]): number | null;
  /** The health a share is taken of (`healthOf`). */
  health(maxStandsIn: boolean): number | null;
  /** The items carried, which a room's spell is priced with unless a search says otherwise. */
  keys: readonly number[];
}

/** The traveller's functions a walk is priced by. */
export type WalkFunctions = Pick<
  Traveller,
  'danger' | 'runDeath' | 'unseen' | 'lairDamage' | 'hazard' | 'shareOfHealth'
>;

export function walkFunctions(pricing: WalkPricing): WalkFunctions {
  const { run } = pricing;
  return {
    /*
     * What a room's lair is expected to cost, as a share of the health the
     * character has now (`dangerPenalty`, todo 13). The damage is remembered
     * and the share taken at every call, because a route planned at a third
     * of the bar has to be three times as careful as one planned at the top
     * of it. A pass nobody can say will happen is capped below the wall
     * (`passShare`, `tuning.world.unsureShare`): `attacksOnSight` answers
     * null for a conditional monster met by a character whose standing has
     * not been read, and counted in at its full share it would close a
     * corridor on a fact nobody has read. Null where nothing can be weighed,
     * which the router prices as nothing.
     */
    danger: (room) =>
      passShare(pricing.pass(room), pricing.health(true), tuning().world.unsureShare),
    // And the chance of dying running past it, where its fight has run (todo 23).
    ...(run === null
      ? {}
      : {
          runDeath: (room: WorldRoom, from: RoomId) => run(room, from)?.death ?? null,
          // And the chance a sneak gets past it, for a lair whose fight has not run.
          unseen: (room: WorldRoom, from: RoomId) => run(room, from)?.unseen ?? 0
        }),
    /*
     * And the same figure before the division, in hit points, for the
     * walker's rest before a trap. Uncapped: a reserve shaded by how sure the
     * router is would be the router's caution spent as the walker's margin.
     */
    lairDamage: (room) => pricing.pass(room)?.damage ?? null,
    // And what the room itself does to whoever stands in it.
    hazard: (room, carrying = pricing.keys) => pricing.hazard(room, carrying),
    // And a room command's one-off hit as a share of the health now; null
    // while health is unread, which `hitCost` walls.
    shareOfHealth: healthShare(pricing.health(false))
  };
}

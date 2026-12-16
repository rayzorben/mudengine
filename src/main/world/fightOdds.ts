/**
 * A fight on a planned way, as the navigation engine's oracle answers it:
 * read off the odds of the monster alone or of the lair it stands in. The
 * session's oracle reads the odds book (`session/navigation.ts`); a route
 * read planned on the route worker reads the book as a table
 * (`oddsTable.ts`).
 */
import type { Odds } from '../../shared/survival';
import type { FightOdds, RoomId, WorldRoom } from '../../shared/world';
import { tuning } from '../app/tuning';
import { unfoughtShare } from './danger';
import type { WorldGraph } from './WorldGraph';

/** What `fightOdds` asks: one monster fought alone, or a lair hunted. */
export interface FightReader {
  mob(name: string): Odds;
  lair(room: WorldRoom): Odds;
}

/**
 * Whether a fight with a monster where it stands is survived at least
 * `openAbove` of the time (`unfoughtShare`), with the share walked out of
 * wherever the simulator ran it: one of the room's lair is weighed
 * with the whole lair at its cap, as combat meets it there; any other monster
 * (a resident, a summoner, one met away from its lair) on its own.
 */
export function fightOdds(
  odds: FightReader,
  world: Pick<WorldGraph, 'byId' | 'lairOf'>,
  monster: string,
  room: RoomId | null
): FightOdds {
  const known = room === null ? undefined : world.byId(room);
  const inLair = known !== undefined && world.lairOf(known).some((mob) => mob.name === monster);
  const fight = inLair ? odds.lair(known) : odds.mob(monster);
  // Not run yet is unread whatever `openAbove` says; only one nobody can run is a win unweighed.
  if (fight.kind === 'pending' || fight.kind === 'unread') return { kind: 'unread' };
  const survives = unfoughtShare(fight, tuning().combat.openAbove);
  if (survives === undefined) {
    return { kind: 'win', survives: fight.kind === 'run' ? fight.survival.survives : null };
  }
  return survives === null ? { kind: 'unread' } : { kind: 'lose', survives };
}

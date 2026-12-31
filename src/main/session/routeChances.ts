/**
 * A route's chance of coming through alive, run and walked (todo 23), for the
 * panel's buttons: `Run it (98%)` off `runRiskOf`, `Walk it (3%)` off the odds
 * book's fight of every lair whose monsters attack on sight, as auto-combat
 * fights them, and of each wanderer that does at its chance (todo 25). Laid on
 * each way the panel can show.
 */
import { survivalLevel, type SurvivalLevels } from '../../shared/survival';
import type { Route, RouteChances, WorldRoom } from '../../shared/world';
import { lostFight, noneOpens, opensOn, runRiskOf, type RunRiskParts } from '../world/runRisk';
import { wanderersOf } from '../world/wanderersIn';
import { onEachWay } from '../../shared/eachWay';

/** The chance of dying fighting what is met in one room; null where a fight has not run. */
function fightDeath(room: WorldRoom, parts: RunRiskParts): number | null {
  if (room.lair !== undefined) {
    return noneOpens(parts.world.lairEntities(room), parts.state)
      ? 0
      : lostFight(parts.lairOdds(room));
  }
  let death = 0;
  for (const { entity, chance } of wanderersOf(room, parts.world)) {
    if (!opensOn(entity, parts.state)) continue;
    const each = lostFight(parts.mobOdds(entity.name));
    if (each === null) return null;
    // One of them is met on a pass, so the deaths add at their chances.
    death += chance * each;
  }
  return death;
}

/** The chance of surviving every lair and wanderer fought on the way; null where one has not run. */
function walkChance(route: Route, parts: RunRiskParts): number | null {
  let lives = 1;
  for (const step of route.steps) {
    const room = parts.world.byId(step.to);
    if (room === undefined) continue;
    const death = fightDeath(room, parts);
    if (death === null) return null;
    lives *= 1 - death;
  }
  return lives;
}

export function chancesOf(route: Route, parts: RunRiskParts, levels: SurvivalLevels): RouteChances {
  const { death } = runRiskOf(route, parts);
  const walk = walkChance(route, parts);
  return {
    run: death === null ? null : 1 - death,
    walk,
    level: walk === null ? null : survivalLevel(walk, levels)
  };
}

/** The route and every alternative it carries, each with its own chances. */
export function withChances(route: Route, parts: RunRiskParts, levels: SurvivalLevels): Route {
  return onEachWay(route, (way) => ({ ...way, chances: chancesOf(way, parts, levels) }));
}

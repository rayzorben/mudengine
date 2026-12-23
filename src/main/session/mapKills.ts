/**
 * When this character last killed each boss the map shows (`KillsOf`), off its
 * fight log: the latest kill's last blow, which a boss's respawn clock counts
 * from (`FightSummary.latestKill`). A name is resolved through the realm's
 * table the way the Reference card's clock resolves it, so the two agree.
 */
import type { FightLog } from './FightLog';
import type { MobResolver } from '../../shared/fights';
import type { KillsOf } from '../../shared/mapPiece';
import type { WorldGraph } from '../world/WorldGraph';

export function killsFrom(
  log: Pick<FightLog, 'summaries'> | undefined,
  world: Pick<WorldGraph, 'mobAsPrinted'>
): KillsOf {
  return async (names) => {
    const read = await log?.summaries(names, mobResolver(world));
    const kills = new Map<string, number>();
    for (const [name, summary] of read ?? []) {
      if (summary.latestKill !== null) kills.set(name, summary.latestKill);
    }
    return kills;
  };
}

/** A printed name as the record files it: the realm's row it names, else itself (`MobResolver`). */
export function mobResolver(world: Pick<WorldGraph, 'mobAsPrinted'>): MobResolver {
  return (printed) => world.mobAsPrinted(printed)?.name ?? printed;
}

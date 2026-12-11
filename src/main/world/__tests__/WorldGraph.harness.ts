/**
 * Helpers for the WorldGraph tests.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { WorldGraph } from '../WorldGraph';
import type { NavigationOracle } from '../../../shared/navigation';

/** Every fight won and every counter paid: what a quest plan's way is weighed on here. */
export const WINS: NavigationOracle = {
  fight: () => ({ kind: 'win', survives: null }),
  affords: () => true
};

/** Writes a throwaway world file in the format `build-world.mjs` emits. */
export function makeWorld(
  rooms: Array<Record<string, unknown>>,
  mobs?: Array<Record<string, unknown>> | Record<string, unknown>,
  version?: number
): WorldGraph {
  // Either the mob table on its own -- which is what nearly every case here
  // wants -- or a whole header, for the ones that need the item and spell
  // indexes beside it.
  const tables = Array.isArray(mobs) ? { mobs } : (mobs ?? {});
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-world-'));
  const file = path.join(dir, 'rooms.jsonl.gz');
  const header = JSON.stringify({
    v: version ?? (mobs ? 3 : 1),
    source: 'test',
    rooms: rooms.length,
    generatedAt: 'x',
    ...tables
  });
  const body = [header, ...rooms.map((r) => JSON.stringify(r))].join('\n') + '\n';
  fs.writeFileSync(file, zlib.gzipSync(body));
  const graph = WorldGraph.load(file);
  fs.rmSync(dir, { recursive: true, force: true });
  return graph;
}

/** A corridor of `count` rooms on map 1, each linked east to the next. */
export function corridor(count: number): Array<Record<string, unknown>> {
  return Array.from({ length: count }, (_, i) => ({
    m: 1,
    r: i + 1,
    n: `Room ${i + 1}`,
    x: i + 1 < count ? { e: { m: 1, r: i + 2 } } : {}
  }));
}

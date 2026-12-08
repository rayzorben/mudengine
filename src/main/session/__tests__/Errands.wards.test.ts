import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';

import { Errands, type ErrandsParts, type ErrandsSession } from '../Errands';
import { WorldGraph } from '../../world/WorldGraph';
import { relocatingHazard } from '../../world/lapLegs';
import { tuning } from '../../app/tuning';
import { DEFAULT_CONFIG } from '../../../shared/config';
import { EMPTY_CHARACTER, type CharacterState } from '../../../shared/character';

/*
 * Desert spell 2 teleports whoever stands in its rooms, so the router walls
 * them, and the waterskin's spell stops it (Soul's way into the saracen
 * fortress, 2026-11-30). `Wards` uses a carried skin before the step in, so
 * while it is on, a skin in the pack is the ward up; while it is off, the
 * room is still a wall.
 */
function desert(): WorldGraph {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-wards-'));
  const file = path.join(dir, 'rooms.jsonl.gz');
  const header = JSON.stringify({
    v: 43,
    source: 'test',
    rooms: 1,
    generatedAt: 'x',
    items: [{ id: 283, n: 'waterskin', ab: [[43, 711]], type: 5, uses: 3 }],
    spells: [
      { id: 684, n: 'desert spell 2', hz: { r: { tp: [[null, null, [1180], [711]]] }, tp: 1 } },
      { id: 711, n: 'waterskin', dur: 600 }
    ]
  });
  const rooms = [{ m: 12, r: 1008, n: 'Scorching Desert', x: {}, sp: 684 }];
  fs.writeFileSync(
    file,
    zlib.gzipSync([header, ...rooms.map((r) => JSON.stringify(r))].join('\n'))
  );
  const graph = WorldGraph.load(file);
  fs.rmSync(dir, { recursive: true, force: true });
  return graph;
}

const world = desert();
const errands = (wardsUsed: boolean): Errands =>
  new Errands(
    {
      world,
      tracker: { current: EMPTY_CHARACTER, pendingMoves: 0 },
      combatOn: () => true,
      wardsUsed: () => wardsUsed,
      lore: { measuredRounds: () => null }
    } as unknown as ErrandsParts,
    {
      config: () => DEFAULT_CONFIG.automation,
      family: () => 'majormud',
      // As the odds book with the character's figures unread: nothing run.
      odds: () => ({ fightsRun: '-' }),
      notice: () => undefined
    } as unknown as ErrandsSession
  );
const state: CharacterState = {
  ...EMPTY_CHARACTER,
  vitals: { ...EMPTY_CHARACTER.vitals, hp: 331, hpMax: 331 }
};
const room = world.get(12, 1008)!;
const share = (book: Errands, carrying: number[]): number | null =>
  book.roomHazard(room, state, carrying, [], book.wardNow(state), book.gateFactsNow(state));

describe('a ward a carried item casts', () => {
  it('opens a room that teleports while Wards will use it', () => {
    expect(share(errands(true), [283])).toBeNull();
  });

  it('leaves the room a wall with Wards off, or with no skin in the pack', () => {
    expect(share(errands(false), [283])).toBe(tuning().world.deadlyShare);
    expect(share(errands(true), [])).toBe(tuning().world.deadlyShare);
  });

  it('reads the same on the lap, whose hazard is rebuilt from plain data on the worker', () => {
    const lap = (usesWards: boolean): number | null =>
      relocatingHazard(world, { level: 31 }, { keys: [283], usesWards })(room);
    expect(lap(true)).toBeNull();
    expect(lap(false)).toBe(tuning().world.deadlyShare);
    expect(errands(true).travellerNow(state).usesWards).toBe(true);
  });
});

import { describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

import { worldOf } from './realmFile';
import { decorate, pieceOf, type LairLevel } from '../localMap';
import { MapPlacements } from '../MapPlacements';
import { placeFlat } from '../flatPlacement';
import { WorldGraph } from '../WorldGraph';
import { MapCellStore } from '../../../shared/mapCells';
import type { MapWindow } from '../../../shared/map';
import { asMapAsk, type MapAsk } from '../../../shared/mapPiece';

/** A `size` by `size` grid of rooms joined to each neighbour, 1/1 at its north-west corner. */
function gridOf(size: number) {
  const id = (x: number, y: number) => y * size + x + 1;
  const rooms = [];
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const x_: Record<string, { m: number; r: number }> = {};
      if (x + 1 < size) x_['e'] = { m: 1, r: id(x + 1, y) };
      if (x > 0) x_['w'] = { m: 1, r: id(x - 1, y) };
      if (y + 1 < size) x_['s'] = { m: 1, r: id(x, y + 1) };
      if (y > 0) x_['n'] = { m: 1, r: id(x, y - 1) };
      // Every fifth room a lair, so the odds ride across held cells.
      const lair = id(x, y) % 5 === 0 ? { lair: '(Max 2): 781,' } : {};
      rooms.push({ m: 1, r: id(x, y), n: `Room ${x},${y}`, x: x_, ...lair });
    }
  }
  return { graph: worldOf(rooms), id: (x: number, y: number) => `1/${id(x, y)}` };
}

const square = (reach: number): MapWindow => ({
  minX: -reach,
  maxX: reach,
  minY: -reach,
  maxY: reach
});

const limits = () => ({ frames: 4, windows: 8 });

/** A lair rated by its room number, so two characters can disagree. */
const rated: LairLevel = (room) => (room.room % 10 === 0 ? 'deadly' : 'safe');

/** Whole placements made, leaving out the nearest rooms a kept one is checked against. */
function wholePlacements(place: { mock: { calls: ReadonlyArray<readonly unknown[]> } }): number {
  return place.mock.calls.filter((call) => call[2] === undefined).length;
}

/** Main's answer to `ask` round `centre`, as the handler gives it. */
function answer(
  placements: MapPlacements,
  graph: WorldGraph,
  centre: string,
  ask: MapAsk,
  lairLevel: LairLevel = rated
) {
  const placed = placements.of(graph, centre, ask);
  if (placed === null) throw new Error(`no placement for ${centre}`);
  return pieceOf(graph, placed, ask, lairLevel);
}

describe('the placements the maps are drawn on', () => {
  it('keeps a placement while the centre moves inside it, and places again outside it', () => {
    const graph = worldOf([
      { m: 1, r: 1, n: 'West', x: { e: { m: 1, r: 2 } } },
      { m: 1, r: 2, n: 'East', x: { w: { m: 1, r: 1 } } },
      { m: 2, r: 1, n: 'Island', x: {} }
    ]);
    const place = vi.fn(placeFlat);
    const placements = new MapPlacements(place);
    const first = placements.of(graph, '1/1');
    const moved = placements.of(graph, '1/2');
    expect(wholePlacements(place)).toBe(1);
    expect(moved).toMatchObject({ frame: first?.frame, centre: '1/2', at: { gx: 1, gy: 0 } });

    // The positive control: a room no kept placement holds is placed afresh.
    const away = placements.of(graph, '2/1');
    expect(wholePlacements(place)).toBe(2);
    expect(away?.frame).not.toBe(first?.frame);
    expect(away?.at).toEqual({ gx: 0, gy: 0 });
  });

  it('places again where the kept placement draws the rooms beside the centre apart', () => {
    /*
     * A road 1/1, 1/2, 1/3 running east, and from 1/10 a lane north of it
     * that also comes out at 1/3. Placed from 1/10 the lane reaches 1/3
     * first, a row above the road: Silvermere's Main Road placed from map 2.
     */
    const graph = worldOf([
      { m: 1, r: 10, n: 'Far', x: { n: { m: 1, r: 11 }, e: { m: 1, r: 1 } } },
      { m: 1, r: 11, n: 'Lane', x: { s: { m: 1, r: 10 }, e: { m: 1, r: 12 } } },
      { m: 1, r: 12, n: 'Lane', x: { w: { m: 1, r: 11 }, e: { m: 1, r: 3 } } },
      { m: 1, r: 1, n: 'Road', x: { w: { m: 1, r: 10 }, e: { m: 1, r: 2 } } },
      { m: 1, r: 2, n: 'Road', x: { w: { m: 1, r: 1 }, e: { m: 1, r: 3 } } },
      { m: 1, r: 3, n: 'Road', x: { w: { m: 1, r: 2 } } }
    ]);
    const place = vi.fn(placeFlat);
    const placements = new MapPlacements(place);
    const far = placements.of(graph, '1/10');
    const cellOf = (placed: typeof far, id: string) => {
      const found = placed?.placement.rooms.find(({ room }) => `${room.map}/${room.room}` === id);
      return found && placed ? { gx: found.gx - placed.at.gx, gy: found.gy - placed.at.gy } : null;
    };
    expect(cellOf(far, '1/3')).toEqual({ gx: 2, gy: -1 });

    // The positive control: the lane is drawn alike from either placement, so it is kept.
    const lane = placements.of(graph, '1/11');
    expect(lane?.frame).toBe(far?.frame);
    expect(wholePlacements(place)).toBe(1);

    const road = placements.of(graph, '1/2');
    expect(wholePlacements(place)).toBe(2);
    expect(road?.frame).not.toBe(far?.frame);
    expect(cellOf(road, '1/3')).toEqual({ gx: 1, gy: 0 });
  });

  /*
   * The user's map, 2026-12-11: the ring of Orc Barracks round the Huge
   * Cavern (15/2261) does not close on a grid. Placed from 15/2106 in its
   * east column, the west column is set a square east beside 15/2261, nine
   * steps from 15/2195 in the cavern and past the 150 rooms nearest it.
   */
  const REALM = path.resolve('resources/world/paradigm.jsonl.gz');
  const realm = fs.existsSync(REALM) ? WorldGraph.load(REALM) : null;

  it.runIf(realm !== null && realm.size > 0)(
    'places again where the kept placement breaks a row inside the asked window',
    () => {
      const place = vi.fn(placeFlat);
      const placements = new MapPlacements(place);
      const east = placements.of(realm!, '15/2106');
      const offset = (placed: typeof east, from: string, to: string) => {
        const at = (id: string) =>
          placed?.placement.rooms.find(({ room }) => `${room.map}/${room.room}` === id);
        const [a, b] = [at(from), at(to)];
        return a && b ? { gx: b.gx - a.gx, gy: b.gy - a.gy } : null;
      };
      // 15/2261's way north is 15/2260, which the far placement sets a square west of north.
      expect(offset(east, '15/2261', '15/2260')).toEqual({ gx: -1, gy: -1 });

      // The positive control: with no window the 150 nearest rooms agree, and it is kept.
      const kept = placements.of(realm!, '15/2195');
      expect(kept?.frame).toBe(east?.frame);
      expect(wholePlacements(place)).toBe(1);

      // A window that holds the break is checked as far as the break.
      const shown = placements.of(realm!, '15/2195', {
        window: square(12),
        held: east ? { frame: east.frame, windows: [] } : null
      });
      expect(shown?.frame).not.toBe(east?.frame);
      expect(wholePlacements(place)).toBe(2);
      expect(offset(shown, '15/2261', '15/2260')).toEqual({ gx: 0, gy: -1 });
    }
  );

  it('places a world loaded afresh again', () => {
    const rooms = [{ m: 1, r: 1, n: 'Here', x: {} }];
    const place = vi.fn(placeFlat);
    const placements = new MapPlacements(place);
    const first = placements.of(worldOf(rooms), '1/1');
    const again = placements.of(worldOf(rooms), '1/1');
    expect(wholePlacements(place)).toBe(2);
    expect(again?.frame).not.toBe(first?.frame);
  });
});

describe('a map asked for again after a step', () => {
  it('is sent only the new strip, and draws what a whole fetch draws', () => {
    const { graph, id } = gridOf(15);
    const placements = new MapPlacements();
    const tab = new MapCellStore(limits);
    const window = square(3);

    const firstAsk = tab.ask(id(7, 7), window);
    expect(firstAsk.held).toBeNull();
    const first = answer(placements, graph, id(7, 7), firstAsk);
    expect(first.cells).toHaveLength(49);
    tab.take(first, firstAsk);

    // One room east: the window moves one column.
    const nextAsk = tab.ask(id(8, 7), window);
    expect(nextAsk.held?.frame).toBe(first.frame);
    const next = answer(placements, graph, id(8, 7), nextAsk);
    expect(next.frame).toBe(first.frame);
    expect(next.cells).toHaveLength(7);
    expect(new Set(next.cells.map((cell) => cell.gx))).toEqual(new Set([4]));
    const drawn = tab.take(next, nextAsk);

    // A whole fetch of the same window, by a tab that holds nothing.
    const fresh = new MapCellStore(limits);
    const wholeAsk: MapAsk = { window, held: null };
    const whole = fresh.take(answer(placements, graph, id(8, 7), wholeAsk), wholeAsk);
    expect(drawn).toEqual(whole);
    expect(drawn?.cells).toHaveLength(49);
    expect(drawn?.cells.find((cell) => cell.id === id(8, 7))).toMatchObject({ gx: 0, gy: 0 });
  });

  it('draws the same cells as the decorated window of the placement', () => {
    const { graph, id } = gridOf(9);
    const placements = new MapPlacements();
    const tab = new MapCellStore(limits);
    const ask: MapAsk = { window: square(2), held: null };
    const drawn = tab.take(answer(placements, graph, id(4, 4), ask), ask);
    const placement = placeFlat(graph, id(4, 4));
    if (placement === null) throw new Error('not placed');
    const decorated = decorate(graph, placement, square(2), rated);
    const byId = (cells: ReadonlyArray<{ id: string }>) =>
      [...cells].sort((a, b) => a.id.localeCompare(b.id));
    expect(byId(drawn?.cells ?? [])).toEqual(byId(decorated.cells));
  });

  it('gives a held lair this character’s odds, sent again with each answer', () => {
    const { graph, id } = gridOf(9);
    const placements = new MapPlacements();
    const tab = new MapCellStore(limits);
    const window = square(2);
    const ask = tab.ask(id(4, 4), window);
    tab.take(answer(placements, graph, id(4, 4), ask), ask);
    // Another character of the realm, who rates every lair deadly, steps in place.
    const again = tab.ask(id(4, 4), window);
    const piece = answer(placements, graph, id(4, 4), again, () => 'deadly');
    expect(piece.cells).toHaveLength(0);
    const drawn = tab.take(piece, again);
    const lairs = drawn?.cells.filter((cell) => cell.lair) ?? [];
    expect(lairs.length).toBeGreaterThan(0);
    expect(lairs.every((cell) => cell.lairOdds === 'deadly')).toBe(true);
  });

  it('asks again whole when the placement it named was dropped meanwhile', () => {
    const { graph, id } = gridOf(5);
    const placements = new MapPlacements();
    const tab = new MapCellStore(() => ({ frames: 1, windows: 8 }));
    const window = square(1);
    const ask = tab.ask(id(2, 2), window);
    tab.take(answer(placements, graph, id(2, 2), ask), ask);
    const held = tab.ask(id(2, 2), window);
    expect(held.held).not.toBeNull();
    // Another realm's answer pushes the placement out before this one lands.
    const other = gridOf(3);
    const otherAsk: MapAsk = { window, held: null };
    tab.take(answer(placements, other.graph, other.id(1, 1), otherAsk), otherAsk);
    expect(tab.take(answer(placements, graph, id(2, 2), held), held)).toBeNull();
  });

  it('refuses an answer to a held ask when the placement was dropped and begun again', () => {
    const { graph, id } = gridOf(5);
    const placements = new MapPlacements();
    const tab = new MapCellStore(() => ({ frames: 1, windows: 8 }));
    const window = square(1);
    const ask = tab.ask(id(2, 2), window);
    tab.take(answer(placements, graph, id(2, 2), ask), ask);
    const held = tab.ask(id(2, 2), window);
    const other = gridOf(3);
    const otherAsk: MapAsk = { window, held: null };
    tab.take(answer(placements, other.graph, other.id(1, 1), otherAsk), otherAsk);
    // Another character's whole answer begins the same placement again, with fewer cells.
    const narrow: MapAsk = { window: square(0), held: null };
    expect(tab.take(answer(placements, graph, id(2, 2), narrow), narrow)?.cells).toHaveLength(1);
    expect(tab.take(answer(placements, graph, id(2, 2), held), held)).toBeNull();
  });

  it('reads an ask off the wire, dropping a held part it cannot use', () => {
    const window = square(1);
    expect(asMapAsk({ window, held: null }, 8)).toEqual({ window, held: null });
    expect(asMapAsk({ window, held: { frame: 3, windows: [window] } }, 8)?.held?.frame).toBe(3);
    expect(asMapAsk({ window, held: { frame: 3, windows: [window, window] } }, 1)?.held).toBeNull();
    expect(asMapAsk({ window, held: { frame: 0, windows: [] } }, 8)?.held).toBeNull();
    expect(asMapAsk({ window: { minX: 1, maxX: 0, minY: 0, maxY: 0 }, held: null }, 8)).toBeNull();
  });
});

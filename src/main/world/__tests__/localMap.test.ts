import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

import { WorldGraph } from '../WorldGraph';
import { worldOf } from './realmFile';
import { decorate, type LairLevel } from '../localMap';
import { placeFlat } from '../flatPlacement';
import { EMPTY_MAP, layoutMap, type LocalMap, type MapWindow } from '../../../shared/map';
import { phrase } from '../../app/copyMatch';

/** The map round `centre` as `Invoke.localMap` answers it: placed, then decorated inside `window`. */
function localMap(
  graph: WorldGraph,
  centre: string,
  window: MapWindow | null = null,
  lairLevel?: LairLevel
): LocalMap {
  const placement = placeFlat(graph, centre);
  return placement === null
    ? EMPTY_MAP
    : decorate(graph, placement, window ?? placement.extent, lairLevel);
}

/** Where the map put a room, or undefined if it did not place it. */
const at = (map: ReturnType<typeof localMap>, id: string) =>
  map.cells.find((cell) => cell.id === id);

/** A square window `reach` cells each way from the centre. */
const square = (reach: number): MapWindow => ({
  minX: -reach,
  maxX: reach,
  minY: -reach,
  maxY: reach
});

/** A corridor of `length` rooms running east from 1/1. */
const corridorOf = (length: number) =>
  Array.from({ length }, (_, i) => ({
    m: 1,
    r: i + 1,
    n: `Room ${i + 1}`,
    x: i + 1 < length ? { e: { m: 1, r: i + 2 } } : {}
  }));

describe('laying out a local map', () => {
  it('puts the character at the origin', () => {
    const graph = worldOf([{ m: 1, r: 1, n: 'Here', x: {} }]);
    const map = localMap(graph, '1/1');
    expect(map.centre).toBe('1/1');
    expect(at(map, '1/1')).toMatchObject({ gx: 0, gy: 0 });
  });

  it('walks each direction the way a compass does', () => {
    const graph = worldOf([
      {
        m: 1,
        r: 1,
        n: 'Middle',
        x: {
          n: { m: 1, r: 2 },
          s: { m: 1, r: 3 },
          e: { m: 1, r: 4 },
          w: { m: 1, r: 5 },
          ne: { m: 1, r: 6 },
          sw: { m: 1, r: 7 }
        }
      },
      { m: 1, r: 2, n: 'North', x: {} },
      { m: 1, r: 3, n: 'South', x: {} },
      { m: 1, r: 4, n: 'East', x: {} },
      { m: 1, r: 5, n: 'West', x: {} },
      { m: 1, r: 6, n: 'Northeast', x: {} },
      { m: 1, r: 7, n: 'Southwest', x: {} }
    ]);
    const map = localMap(graph, '1/1');
    // North is *up* the screen, which is why gy decreases.
    expect(at(map, '1/2')).toMatchObject({ gx: 0, gy: -1 });
    expect(at(map, '1/3')).toMatchObject({ gx: 0, gy: 1 });
    expect(at(map, '1/4')).toMatchObject({ gx: 1, gy: 0 });
    expect(at(map, '1/5')).toMatchObject({ gx: -1, gy: 0 });
    expect(at(map, '1/6')).toMatchObject({ gx: 1, gy: -1 });
    expect(at(map, '1/7')).toMatchObject({ gx: -1, gy: 1 });
  });

  it('does not place what is up or down, and marks the room instead', () => {
    // A map that put a staircase on the plane would draw two different rooms in
    // one square and call it a floor plan.
    const graph = worldOf([
      { m: 1, r: 1, n: 'Stairwell', x: { u: { m: 1, r: 2 }, d: { m: 1, r: 3 } } },
      { m: 1, r: 2, n: 'Above', x: {} },
      { m: 1, r: 3, n: 'Below', x: {} }
    ]);
    const map = localMap(graph, '1/1');
    expect(map.cells).toHaveLength(1);
    // And says which way, not merely that it goes somewhere: a room with only
    // a way down drawn with an arrow pointing up is a map stating the opposite
    // of the truth.
    expect(at(map, '1/1')?.vertical).toBe('both');
  });

  it('tells a way down from a way up', () => {
    const graph = worldOf([
      { m: 1, r: 1, n: 'Cellar Steps', x: { d: { m: 1, r: 2 } } },
      { m: 1, r: 2, n: 'Cellar', x: {} }
    ]);
    expect(at(localMap(graph, '1/1'), '1/1')?.vertical).toBe('down');
  });

  it('leaves a room with no stairs unmarked', () => {
    const graph = worldOf([
      { m: 1, r: 1, n: 'Street', x: { n: { m: 1, r: 2 } } },
      { m: 1, r: 2, n: 'Street', x: {} }
    ]);
    expect(at(localMap(graph, '1/1'), '1/1')?.vertical).toBeNull();
  });

  it('gives a contested square to the nearer room, and says one was dropped', () => {
    /*
     * A MUD is not Euclidean. Here east-then-north and north-then-east lead to
     * different rooms, which cannot both be northeast of the centre. The nearer
     * claim is arbitrary but *stable*, and the count is reported rather than the
     * conflict being drawn as though it were not there.
     */
    const graph = worldOf([
      { m: 1, r: 1, n: 'Centre', x: { e: { m: 1, r: 2 }, n: { m: 1, r: 3 } } },
      { m: 1, r: 2, n: 'East', x: { n: { m: 1, r: 4 } } },
      { m: 1, r: 3, n: 'North', x: { e: { m: 1, r: 5 } } },
      { m: 1, r: 4, n: 'Corner A', x: {} },
      { m: 1, r: 5, n: 'Corner B', x: {} }
    ]);
    const map = localMap(graph, '1/1');
    const corners = [at(map, '1/4'), at(map, '1/5')].filter(Boolean);
    expect(corners).toHaveLength(1);
    expect(map.dropped).toBe(1);
  });

  /* Todo 130: the 12-step limit drew 13 of these 40 rooms. */
  it('places a whole corridor, with no step limit', () => {
    const map = localMap(worldOf(corridorOf(40)), '1/1');
    expect(map.cells).toHaveLength(40);
    expect(at(map, '1/40')).toMatchObject({ gx: 39, gy: 0 });
    expect(map.extent).toEqual({ minX: 0, maxX: 39, minY: 0, maxY: 0 });
  });

  it('sends only the cells inside the window, and the whole region as the extent', () => {
    const map = localMap(worldOf(corridorOf(40)), '1/1', { minX: 10, maxX: 14, minY: -1, maxY: 1 });
    expect(map.cells.map((cell) => cell.gx)).toEqual([10, 11, 12, 13, 14]);
    expect(map.placed).toBe(40);
    expect(map.extent).toEqual({ minX: 0, maxX: 39, minY: 0, maxY: 0 });
  });

  it('decorates only the rooms inside the window', () => {
    const asked: string[] = [];
    const graph = worldOf(corridorOf(6).map((room) => ({ ...room, lair: '(Max 2): 781,' })));
    localMap(graph, '1/1', square(2), (room) => {
      asked.push(room.name);
      return null;
    });
    expect(asked).toEqual(['Room 1', 'Room 2', 'Room 3']);
  });

  it('counts the rooms past the ceiling as dropped', () => {
    const placement = placeFlat(worldOf(corridorOf(10)), '1/1', 4);
    expect(placement?.rooms).toHaveLength(4);
    expect(placement?.dropped).toBe(1);
  });

  it('returns nothing for a room the realm does not have', () => {
    expect(localMap(worldOf([{ m: 1, r: 1, n: 'Here', x: {} }]), '9/9')).toMatchObject({
      centre: null,
      cells: []
    });
  });

  it('carries what the card needs to draw a room', () => {
    const graph = worldOf([
      // `s` and `lair` are the field names `build-world.mjs` actually writes.
      { m: 1, r: 1, n: 'Shop', x: { e: { m: 1, r: 2 } }, s: 4 },
      { m: 1, r: 2, n: 'Den', x: {}, lair: '(Max 2): 781,' }
    ]);
    const map = localMap(graph, '1/1');
    expect(at(map, '1/1')).toMatchObject({ shop: true, name: 'Shop' });
    expect(at(map, '1/2')).toMatchObject({ lair: true });
  });

  /* Todo 03: a lair drawn by how its fight goes, and only a lair asked. */
  it('carries a lair’s level where its fight has been run, and none where not', () => {
    const graph = worldOf([
      { m: 1, r: 1, n: 'Road', x: { e: { m: 1, r: 2 }, w: { m: 1, r: 3 } } },
      { m: 1, r: 2, n: 'Den', x: { w: { m: 1, r: 1 } }, lair: '(Max 2): 781,' },
      { m: 1, r: 3, n: 'Pit', x: { e: { m: 1, r: 1 } }, lair: '(Max 1): 782,' }
    ]);
    const asked: string[] = [];
    const map = localMap(graph, '1/1', null, (room) => {
      asked.push(room.name);
      return room.name === 'Den' ? 'deadly' : null;
    });
    expect(at(map, '1/2')).toMatchObject({ lair: true, lairOdds: 'deadly' });
    expect(at(map, '1/3')?.lairOdds).toBeUndefined();
    expect(asked.sort()).toEqual(['Den', 'Pit']);
    expect(layoutMap(map).nodes.find((node) => node.id === '1/2')?.odds).toBe('deadly');
  });
});

describe('against the shipped realm data', () => {
  const REALM = path.resolve('resources/world/paradigm.jsonl.gz');
  const realm = fs.existsSync(REALM) ? WorldGraph.load(REALM) : null;

  it.runIf(realm !== null && realm.size > 0)('draws only the agreed vocabulary', () => {
    // The layout and the drawing are separate, and this is the one place they
    // meet real data: a stray character here means a glyph or a link was drawn
    // that nothing defines.
    const drawing = layoutMap(localMap(realm!, '1/2147', square(4)));
    expect(drawing.nodes.filter((node) => node.here)).toHaveLength(1);
    // Every room the layout placed is findable in the picture.
    expect(drawing.nodes).toHaveLength(localMap(realm!, '1/2147', square(4)).cells.length);
    // And every link joins two rooms it is actually showing.
    const points = new Set(drawing.nodes.map((node) => `${node.x},${node.y}`));
    for (const link of drawing.links) {
      expect(points.has(`${link.x1},${link.y1}`)).toBe(true);
      expect(points.has(`${link.x2},${link.y2}`)).toBe(true);
    }
  });

  it.runIf(realm !== null && realm.size > 0)(
    'draws a corridor only between rooms an exit joins, where the realm is not flat',
    () => {
      /*
       * The Orc Barracks round the Huge Cavern, placed from its east column:
       * the west column is set a square east from 15/2261 down, so the square
       * south of 15/2260 holds a room it has no exit to (the user's map,
       * 2026-12-11).
       */
      const map = localMap(realm!, '15/2106', square(40));
      const drawing = layoutMap(map);
      const cellOf = new Map(map.cells.map((cell) => [cell.id, cell]));
      const leadsTo = (from: string, to: string): boolean =>
        Object.values(cellOf.get(from)!.to).includes(to);
      for (const link of drawing.links) {
        expect(leadsTo(link.from, link.to) || leadsTo(link.to, link.from)).toBe(true);
      }
      // The positive control: the break is in this window, drawn as a bent corridor.
      const bent = drawing.links.filter((link) => link.bent === true);
      const between = (a: string, b: string) =>
        bent.some((link) => [link.from, link.to].sort().join() === [a, b].sort().join());
      expect(between('15/2260', '15/2261')).toBe(true);
      // And 15/2260's way south is the realm's, which is not the room placed south of it.
      const above = cellOf.get('15/2260')!;
      expect(above.to.s).toBe('15/2261');
      const south = map.cells.find((cell) => cell.gx === above.gx && cell.gy === above.gy + 1);
      expect(south).toBeDefined();
      expect(south?.id).not.toBe('15/2261');
    }
  );

  it.runIf(realm !== null && realm.size > 0)('maps the streets around Newhaven', () => {
    // The Adventurer's Guild, where a fresh character starts. A synthetic graph
    // proves the algorithm; this proves it survives real exits.
    const map = localMap(realm!, '1/2147', square(4));
    expect(map.centre).toBe('1/2147');
    expect(map.cells.length).toBeGreaterThan(3);
    expect(at(map, '1/2147')).toMatchObject({ gx: 0, gy: 0 });
    // Every placed room occupies its own square.
    const squares = new Set(map.cells.map((cell) => `${cell.gx},${cell.gy}`));
    expect(squares.size).toBe(map.cells.length);
  });

  it.runIf(realm !== null && realm.size > 0)(
    'says what stands in the way, and what would get you through',
    () => {
      /*
       * The whole chain in one assertion: the realm database named the item at
       * build time, the graph kept the index, and the map turned `Key: 1124`
       * into something a player can act on. A key number is not actionable;
       * "jail key, dropped by Sheriff Lionheart" is.
       */
      const map = localMap(realm!, '1/42', square(1));
      const cell = map.cells.find((entry) => entry.id === '1/42');
      const door = cell?.blocked?.['s'];

      expect(door?.kind).toBe('key');
      expect(door?.detail).toContain('jail key');
      // Where to get one...
      expect(door?.detail).toContain('Sheriff Lionheart');
      // ...and the way through without it.
      expect(door?.detail).toMatch(phrase('map.obstacle.pickOrBash'));
      // The realm's own words survive for anything not modelled.
      expect(door?.raw).toContain('Key:');
      /*
       * And the chip form of the same fact, which is what a route step has
       * room for: the key by name, the way through, and *not* the paragraph
       * about who drops it.
       */
      expect(door?.label).toContain('jail key');
      expect(door?.label).not.toContain('Sheriff Lionheart');
    }
  );

  it.runIf(realm !== null && realm.size > 0)('reads a door with no key as a door', () => {
    const map = localMap(realm!, '1/297', square(1));
    const vault = map.cells.find((entry) => entry.id === '1/297')?.blocked?.['w'];
    expect(vault?.kind).toBe('door');
    expect(vault?.detail).toMatch(phrase('map.obstacle.pickOrBash'));
  });

  it.runIf(realm !== null && realm.size > 0)(
    'reads an exit that needs a phrase rather than a direction',
    () => {
      // `Text:` exits are commands, not obstacles — the way through is to say
      // the words, and the map should show them rather than a bare wall.
      const map = localMap(realm!, '1/1', square(3));
      const spoken = map.cells
        .flatMap((cell) => Object.values(cell.blocked ?? {}))
        .find((block) => block.kind === 'text');
      if (spoken) expect(spoken.detail).toMatch(phrase('map.obstacle.sayCommand'));
    }
  );
});

describe('the ways out that leave the plane', () => {
  it('carries up and down with where each lands', () => {
    const graph = worldOf([
      { m: 1, r: 1, n: 'Foot', x: { u: { m: 1, r: 2 }, d: { m: 1, r: 3 } } },
      { m: 1, r: 2, n: 'Ledge', x: { d: { m: 1, r: 1 } } },
      { m: 1, r: 3, n: 'Cellar', x: { u: { m: 1, r: 1 } } }
    ]);
    expect(at(localMap(graph, '1/1'), '1/1')?.away).toEqual([
      { kind: 'up', to: '1/2', name: 'Ledge', command: 'u' },
      { kind: 'down', to: '1/3', name: 'Cellar', command: 'd' }
    ]);
  });

  it("sends the exit's own phrase where the direction does not work", () => {
    const graph = worldOf([
      { m: 1, r: 1, n: 'Foot', x: { u: { m: 1, r: 2, i: 'Text: climb rope' } } },
      { m: 1, r: 2, n: 'Ledge', x: {} }
    ]);
    expect(at(localMap(graph, '1/1'), '1/1')?.away?.[0]?.command).toBe('climb rope');
  });

  it('carries the door on the way up, so the control can say so', () => {
    const graph = worldOf([
      { m: 1, r: 1, n: 'Foot', x: { u: { m: 1, r: 2, i: 'Door' } } },
      { m: 1, r: 2, n: 'Ledge', x: {} }
    ]);
    expect(at(localMap(graph, '1/1'), '1/1')?.away?.[0]?.obstacle?.kind).toBe('door');
  });

  it('leaves out a way to a room the realm does not have', () => {
    const graph = worldOf([{ m: 1, r: 1, n: 'Foot', x: { u: { m: 9, r: 9 } } }]);
    expect(at(localMap(graph, '1/1'), '1/1')?.away).toBeUndefined();
  });

  it('carries one teleport per room it lands in, and no roll among several', () => {
    const graph = worldOf([
      {
        m: 1,
        r: 1,
        n: 'Lake',
        x: {},
        sp: 1,
        cmd: [
          { say: ['go portal'], to: '1/2' },
          { say: ['swim'], to: '1/2' }
        ],
        sw: {
          landings: [
            { to: '1/3', chance: 0.1 },
            { to: '1/4', chance: 0.1 }
          ]
        }
      },
      { m: 1, r: 2, n: 'Shore', x: {} },
      { m: 1, r: 3, n: 'Reeds', x: {} },
      { m: 1, r: 4, n: 'Island', x: {} }
    ]);
    expect(at(localMap(graph, '1/1'), '1/1')?.away?.map((way) => way.to)).toEqual(['1/2']);
  });

  it('carries nothing for an ordinary room', () => {
    const graph = worldOf([
      { m: 1, r: 1, n: 'A', x: { e: { m: 1, r: 2 } } },
      { m: 1, r: 2, n: 'B', x: {} }
    ]);
    expect(at(localMap(graph, '1/1'), '1/1')?.away).toBeUndefined();
  });
});

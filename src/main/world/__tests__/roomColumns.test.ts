import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { readExits, readRows } from '../roomColumns';
import { WorldGraph } from '../WorldGraph';

describe('a room’s list of monster rows', () => {
  it('reads positive row ids, and holds each distinct list once', () => {
    const kept = new Map<string, readonly number[]>();
    const first = readRows([6, 10], kept);
    expect(first).toEqual([6, 10]);
    expect(readRows([6, 10], kept)).toBe(first);
  });

  it('reads nothing from an empty or malformed cell rather than a part of it', () => {
    const kept = new Map<string, readonly number[]>();
    expect(readRows(undefined, kept)).toBeNull();
    expect(readRows([], kept)).toBeNull();
    expect(readRows([6, 'ten'], kept)).toBeNull();
    expect(readRows([6, 0], kept)).toBeNull();
  });
});

describe('a room’s exits', () => {
  const join = (): void => undefined;
  const alley = 'Text: go alley, go alleyway, enter alley';

  it('leaves a phrase two exits list on the first in exit order, and drops the other', () => {
    // Rhudaur, Massive Doors 2/2519, written west first; the server takes the phrase in exit order.
    const exits = readExits(
      { w: { m: 2, r: 2530, i: alley }, e: { m: 2, r: 2540, i: alley }, s: { m: 2, r: 2520 } },
      join
    );
    expect(exits.map((exit) => [exit.direction, exit.room])).toEqual([
      ['s', 2520],
      ['e', 2540]
    ]);
  });

  it('keeps a later exit with the phrases no earlier one lists', () => {
    const exits = readExits(
      {
        n: { m: 1, r: 2, i: 'Text: go path, enter path' },
        d: { m: 1, r: 3, i: 'Text: Go Path, go hole' }
      },
      join
    );
    expect(exits.map((exit) => exit.requirement?.commands)).toEqual([
      ['go path', 'enter path'],
      ['go hole']
    ]);
  });

  it('hands each requirement to the join with the map its exit leads to', () => {
    const joined: Array<[string, number]> = [];
    readExits({ n: { m: 7, r: 2, i: 'Door' }, s: { m: 7, r: 3 } }, (requirement, onMap) => {
      joined.push([requirement.kind, onMap]);
    });
    expect(joined).toEqual([['door', 7]]);
  });
});

const file = path.resolve('resources/world/paradigm.jsonl.gz');
const graph = fs.existsSync(file) ? WorldGraph.load(file) : null;

describe.skipIf(graph === null)('on the shipped realm', () => {
  it('walks `go alley` from Rhudaur’s Massive Doors east, the exit the server takes', () => {
    const doors = graph!.get(2, 2519)!;
    expect(doors.exits.map((exit) => exit.direction)).toEqual(['n', 's', 'e']);
    expect(doors.exits.at(-1)).toMatchObject({ room: 2540, requirement: { kind: 'text' } });
  });

  it('names Slum Street’s thugs and orc rogues as who may walk in, and no lair’s', () => {
    const street = graph!.get(1, 1074)!;
    expect(graph!.wandererEntities(street).map((mob) => mob.name)).toEqual(['orc rogue', 'thug']);
    expect(graph!.wandererEntities(graph!.get(1, 1073)!)).toEqual([]);
  });
});

import { describe, expect, it } from 'vitest';

import type { WorldGraph } from '../WorldGraph';
import { worldOf } from './realmFile';
import { isLoopFile, readLoopFile } from '../loopFileImport';

/** The cave bear's three rooms: Cavern s Entrance, Entrance s Arena. */
function rooms(): WorldGraph {
  return worldOf([
    { m: 1, r: 2156, n: 'Small Cavern', x: { s: { m: 1, r: 2152 } } },
    { m: 1, r: 2152, n: 'Dungeon, Entrance', x: { n: { m: 1, r: 2156 }, s: { m: 1, r: 2150 } } },
    { m: 1, r: 2150, n: 'Newhaven, Arena', x: { n: { m: 1, r: 2152 } } }
  ]);
}

const BEAR = [
  "name: 'Newhaven: Cave bear and Arena'",
  'stops:',
  "  - room: 'Small Cavern 1/2156'",
  '    every: 120',
  "  - 'Dungeon, Entrance 1/2152'",
  "  - room: 'Newhaven, Arena 1/2150'",
  '    stay: true'
].join('\n');

describe('reading one of this client’s loop files', () => {
  it('knows a loop file from a path file by its name', () => {
    expect(isLoopFile('cave-bear.yaml')).toBe(true);
    expect(isLoopFile('BEAR.YML')).toBe(true);
    expect(isLoopFile('NARNLOOP.mp')).toBe(false);
  });

  it('turns a ring into picks closed on the first room, with each stop’s regen and the stay', () => {
    const read = readLoopFile(rooms(), 'cave-bear.yaml', BEAR);
    expect(read).toEqual({
      ok: true,
      file: 'cave-bear.yaml',
      name: 'Newhaven: Cave bear and Arena',
      picks: ['1/2156', '1/2152', '1/2150', '1/2156'],
      closed: true,
      unread: 0,
      timing: { lingers: {}, regens: { '1/2156': 120 }, stay: '1/2150', options: {}, beside: {} }
    });
  });

  it('keeps a bounce loop as a route, with its waits', () => {
    const read = readLoopFile(
      rooms(),
      'there-and-back.yaml',
      "name: Back\nbounce: true\nstops:\n  - 'Small Cavern 1/2156'\n  - { room: 'Newhaven, Arena 1/2150', linger: 20 }"
    );
    expect(read.ok && read.picks).toEqual(['1/2156', '1/2150']);
    expect(read.ok && read.timing?.lingers).toEqual({ '1/2150': 20 });
  });

  it("keeps each stop's options and the loop's avoid list for the builder to save back", () => {
    const read = readLoopFile(
      rooms(),
      'crabs.yaml',
      "name: Crabs\nstops:\n  - { room: 'Small Cavern 1/2156', stash: true, rest: never }\n  - 'Dungeon, Entrance 1/2152'\navoid: ['Newhaven, Arena 1/2150']\n"
    );
    expect(read.ok && read.timing?.options).toEqual({ '1/2156': { stash: true, rest: 'never' } });
    expect(read.ok && read.timing?.beside).toEqual({ avoid: ['Newhaven, Arena 1/2150'] });
  });

  it('refuses with a reason rather than guessing', () => {
    const world = rooms();
    expect(readLoopFile(world, 'a.yaml', 'name: [')).toMatchObject({ ok: false, reason: 'header' });
    expect(readLoopFile(world, 'a.yaml', 'just words')).toMatchObject({
      ok: false,
      reason: 'header'
    });
    expect(
      readLoopFile(world, 'a.yaml', "name: One\nstops: ['Small Cavern 1/2156']")
    ).toMatchObject({ ok: false, reason: 'tiny' });
    // A room of another realm, and a stop that states no `map/room`.
    expect(
      readLoopFile(world, 'a.yaml', "name: Far\nstops: ['Small Cavern 1/2156', 'Nowhere 9/9']")
    ).toMatchObject({ ok: false, reason: 'start' });
    expect(
      readLoopFile(world, 'a.yaml', "name: Bare\nstops: ['Small Cavern 1/2156', 'Newhaven, Arena']")
    ).toMatchObject({ ok: false, reason: 'start' });
  });
});

import { describe, expect, it } from 'vitest';

import { worldOf } from './realmFile';

/*
 * A way walked one fixed way (format 96): the Great Pyramid's fourth floor
 * lets a character in only after it has come out, which no exit can say, so
 * the shipped table names the moves (the user, 2026-12-12). Here, 1/1's door
 * north to 1/4 is the way in, and only a walk round east, north through the
 * door to 1/3 and back south through its door comes through it.
 */
describe('a way walked one fixed way', () => {
  const rooms = (pinned?: string[][]) => [
    {
      m: 1,
      r: 1,
      n: 'Start',
      x: { e: { m: 1, r: 2 }, n: { m: 1, r: 4, i: 'Door' } },
      ...(pinned === undefined ? {} : { pw: pinned })
    },
    { m: 1, r: 2, n: 'Ring', x: { w: { m: 1, r: 1 }, n: { m: 1, r: 3, i: 'Door' } } },
    { m: 1, r: 3, n: 'Arch', x: { s: { m: 1, r: 1, i: 'Door' } } },
    { m: 1, r: 4, n: 'Stair', x: { s: { m: 1, r: 1 } } }
  ];
  const commands = (world: ReturnType<typeof worldOf>, from: string, to: string) =>
    world.route(from, to, {}).steps.map((step) => step.command);

  it('walks the pinned moves, through the room it starts in again', () => {
    const world = worldOf(rooms([['e', 'n', 's', 'n']]));
    const route = world.route('1/1', '1/4', {});
    expect(route.steps.map((step) => step.command)).toEqual(['e', 'n', 's', 'n']);
    expect(route.steps.map((step) => step.to)).toEqual(['1/2', '1/3', '1/1', '1/4']);
    expect(route.steps.map((step) => step.from)).toEqual(['1/1', '1/2', '1/3', '1/1']);
  });

  it('walks to the start of the way first, and the rest of it from inside', () => {
    const world = worldOf(rooms([['e', 'n', 's', 'n']]));
    expect(commands(world, '1/2', '1/4')).toEqual(['w', 'e', 'n', 's', 'n']);
    // Entered by a guarded exit, so a walk stopped there plans what is left.
    expect(commands(world, '1/3', '1/4')).toEqual(['s', 'n']);
  });

  it('leaves the plain exits on it to anybody', () => {
    const world = worldOf(rooms([['e', 'n', 's', 'n']]));
    expect(commands(world, '1/1', '1/2')).toEqual(['e']);
    expect(commands(world, '1/4', '1/1')).toEqual(['s']);
  });

  it('takes the shortest way where no way is pinned, or the pinned moves are not there', () => {
    expect(commands(worldOf(rooms()), '1/1', '1/4')).toEqual(['n']);
    expect(commands(worldOf(rooms([['e', 'e']])), '1/1', '1/4')).toEqual(['n']);
  });
});

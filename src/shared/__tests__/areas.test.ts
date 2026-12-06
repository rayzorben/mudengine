import { describe, expect, it } from 'vitest';

import { areaWord, hueOf, mapAreas, mostOf, type AreaRoom } from '../areas';

const room = (id: string, name: string, x: number, areaName?: string): AreaRoom => ({
  id,
  name,
  x,
  y: 0,
  ...(areaName === undefined ? {} : { areaName })
});
const chain = (ids: readonly string[]) => ids.slice(1).map((to, at) => ({ from: ids[at]!, to }));

describe('the areas the map names', () => {
  it('reads the place off a room name, a corner belonging to neither street', () => {
    expect(areaWord('Darkwood Forest, Main Road')).toBe('Darkwood Forest');
    expect(areaWord('Scorching Desert')).toBe('Scorching Desert');
    expect(areaWord('Intersection of Silver St. & Brass St.')).toBeNull();
    expect(areaWord('Corner of Southwall St. and Anchor St.')).toBeNull();
    expect(mostOf(['a', null, 'b', 'b'])).toBe('b');
  });

  it('groups joined rooms of one name, folds a short stretch into its neighbour', () => {
    const rooms = [
      room('1/1', 'Darkwood Forest', 0),
      room('1/2', 'Darkwood Forest', 10),
      room('1/3', 'Darkwood Forest, Clearing', 20),
      room('1/4', 'Small Cell', 30),
      room('1/5', 'Darkwood Forest', 40)
    ];
    const { areas, of } = mapAreas(rooms, chain(rooms.map((r) => r.id)), 3);
    expect(areas).toHaveLength(1);
    expect(areas[0]!.name).toBe('Darkwood Forest');
    expect(of.get('1/4')).toBe(0);
  });

  it("names an area for MegaMUD's folder where its rooms have one", () => {
    const rooms = [
      room('2/1', 'Main Street', 0, 'Silvermere'),
      room('2/2', 'Main Street', 10),
      room('2/3', 'Main Street', 20)
    ];
    const { areas } = mapAreas(rooms, chain(rooms.map((r) => r.id)), 1);
    expect(areas.map((area) => area.name)).toEqual(['Silvermere']);
  });

  it('keeps two places apart, each its own hue whatever order it is met in', () => {
    const rooms = [
      ...['3/1', '3/2', '3/3'].map((id, at) => room(id, 'Rugged Plateau', at * 10)),
      ...['3/4', '3/5', '3/6'].map((id, at) => room(id, 'Scorching Desert', 30 + at * 10))
    ];
    const { areas } = mapAreas(rooms, chain(rooms.map((r) => r.id)), 2);
    expect(areas.map((area) => area.name).sort()).toEqual(['Rugged Plateau', 'Scorching Desert']);
    expect(areas.find((area) => area.name === 'Rugged Plateau')!.hue).toBe(hueOf('Rugged Plateau'));
  });

  it('says how far north and south an area reaches, and anchors its name on one of its rooms', () => {
    const rooms = [-20, 0, 30].map((y, at) => ({ ...room(`4/${at}`, 'Misty Valley', 0), y }));
    const { areas } = mapAreas(rooms, chain(rooms.map((r) => r.id)), 1);
    expect(areas).toMatchObject([{ name: 'Misty Valley', top: -20, bottom: 30, x: 0, y: 0 }]);
  });
});

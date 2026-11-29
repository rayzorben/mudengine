import { describe, expect, it } from 'vitest';

import { gangShopRooms, isGangShop } from '../gangShops';
import type { WorldRoom } from '../../../shared/world';

const room = (map: number, number: number, name: string, extra: Partial<WorldRoom> = {}) =>
  ({ map, room: number, name, exits: [], ...extra }) as unknown as WorldRoom;

describe('the ganghouse shops', () => {
  it("are the shop rooms under the realm's gang shop names, Paradigm's first", () => {
    // Stock 1.11p prints the road shop as a house room; Paradigm's name says which it is.
    const road = room(15, 973, 'Shop Red House Room', { paradigmName: 'Red Road Shop', shop: 136 });
    const house = room(6, 3390, 'Copper House Shop', { shop: 301 });
    const silvermere = room(1, 1809, 'Gang House', { shop: 123 });
    const vault = room(15, 920, 'Silver House Vault');
    const unshopped = room(15, 1, 'Red Road Shop');
    const general = room(1, 2, 'General Store', { shop: 3 });
    expect([road, house, silvermere].every(isGangShop)).toBe(true);
    expect([vault, unshopped, general].some(isGangShop)).toBe(false);
    const world = { everyRoom: () => [road, vault, house, general, silvermere] };
    expect(gangShopRooms(world)).toEqual(['15/973', '6/3390', '1/1809']);
  });
});

import { expect, it } from 'vitest';
import type { Loop } from '../../../shared/loops';
import { RefillLaps } from '../RefillLaps';

it('counts a refill lap once every stop with a regen is visited, whatever the order', () => {
  const loop: Loop = {
    name: 'Reef',
    byRefill: true,
    stops: [{ room: 'A', every: 150 }, { room: 'B' }, { room: 'C', every: 150 }]
  };
  const laps = new RefillLaps();
  expect(laps.lapped(loop, 2, true)).toBe(false);
  expect(laps.lapped(loop, 2, false)).toBe(false);
  expect(laps.lapped(loop, 0, false)).toBe(true);
  expect(laps.lapped(loop, 0, true)).toBe(false);
});

it('keeps the list count on any other loop', () => {
  const loop: Loop = { name: 'Ring', stops: [{ room: 'A', every: 150 }, { room: 'B' }] };
  expect(new RefillLaps().lapped(loop, 0, true)).toBe(true);
  expect(new RefillLaps().lapped(loop, 1, false)).toBe(false);
});

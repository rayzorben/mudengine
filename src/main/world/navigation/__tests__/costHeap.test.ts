import { describe, expect, it } from 'vitest';

import { CostHeap } from '../costHeap';

const drain = (heap: CostHeap): number[] => {
  const out: number[] = [];
  while (heap.size > 0) out.push(heap.pop());
  return out;
};

describe('the open list of a priced search', () => {
  it('pops the cheapest first, and the lower room number first among equal costs', () => {
    const heap = new CostHeap();
    heap.push(5, 1);
    heap.push(2, 9);
    heap.push(2, 3);
    heap.push(7, 0);
    heap.push(2, 6);
    expect(drain(heap)).toEqual([3, 6, 9, 1, 0]);
  });

  it('keeps its order past the room it was made for', () => {
    const heap = new CostHeap();
    // Dearest first, so every push climbs to the top, through two doublings.
    for (let room = 0; room < 5000; room += 1) heap.push(5000 - room, room);
    expect(heap.size).toBe(5000);
    const popped = drain(heap);
    expect(popped.slice(0, 3)).toEqual([4999, 4998, 4997]);
    expect(popped[4999]).toBe(0);
  });

  it('holds a room that waits behind every other, and says -1 when empty', () => {
    const heap = new CostHeap();
    heap.push(Infinity, 2);
    heap.push(Infinity, 1);
    heap.push(40, 8);
    expect(heap.least).toBe(40);
    expect(drain(heap)).toEqual([8, 1, 2]);
    expect(heap.pop()).toBe(-1);
    expect(heap.least).toBe(Infinity);
  });
});

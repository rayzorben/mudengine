/**
 * The open list of the router's priced searches: room numbers by cost, the
 * cheapest first and the lower number first among equals. A room's number is
 * its place in id order (`flatRealm.ts`), so equal costs pop in room order
 * and the same search always answers the same way. Two flat arrays that
 * double when full: a search over Paradigm pushes 150,000 times, and an
 * object made for each push was a third of a search's time (2026-12-11).
 */
export class CostHeap {
  private keys = new Float64Array(1024);
  private rooms = new Int32Array(1024);
  private count = 0;

  get size(): number {
    return this.count;
  }

  push(key: number, room: number): void {
    if (this.count === this.keys.length) this.grow();
    let at = this.count;
    this.count += 1;
    while (at > 0) {
      const parent = (at - 1) >> 1;
      if (!before(key, room, this.keys[parent]!, this.rooms[parent]!)) break;
      this.keys[at] = this.keys[parent]!;
      this.rooms[at] = this.rooms[parent]!;
      at = parent;
    }
    this.keys[at] = key;
    this.rooms[at] = room;
  }

  /** The cost the next room popped was pushed at; Infinity when none is left. */
  get least(): number {
    return this.count === 0 ? Infinity : this.keys[0]!;
  }

  /** The cheapest room, or -1 when none is left. */
  pop(): number {
    if (this.count === 0) return -1;
    const top = this.rooms[0]!;
    this.count -= 1;
    if (this.count === 0) return top;
    const key = this.keys[this.count]!;
    const room = this.rooms[this.count]!;
    let at = 0;
    for (;;) {
      let child = 2 * at + 1;
      if (child >= this.count) break;
      const right = child + 1;
      if (
        right < this.count &&
        before(this.keys[right]!, this.rooms[right]!, this.keys[child]!, this.rooms[child]!)
      )
        child = right;
      if (!before(this.keys[child]!, this.rooms[child]!, key, room)) break;
      this.keys[at] = this.keys[child]!;
      this.rooms[at] = this.rooms[child]!;
      at = child;
    }
    this.keys[at] = key;
    this.rooms[at] = room;
    return top;
  }

  private grow(): void {
    const keys = new Float64Array(this.keys.length * 2);
    const rooms = new Int32Array(this.rooms.length * 2);
    keys.set(this.keys);
    rooms.set(this.rooms);
    this.keys = keys;
    this.rooms = rooms;
  }
}

function before(key: number, room: number, otherKey: number, otherRoom: number): boolean {
  return key < otherKey || (key === otherKey && room < otherRoom);
}

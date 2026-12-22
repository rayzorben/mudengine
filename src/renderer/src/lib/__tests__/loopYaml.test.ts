import { describe, expect, it } from 'vitest';

import { loopYaml, offersAt, readLoopYaml, saysAnotherLoop } from '../loopYaml';
import type { Loop } from '@shared/loops';

const crabs: Loop = {
  name: 'Sandbar crabs',
  stops: [
    { room: 'Sandbar 16/272', rest: 'full' },
    { room: 'Sandbar 16/296' },
    { room: 'Sandbar 16/289', stash: true }
  ],
  avoid: ['Sandbar 16/287']
};
const known = { rooms: ['Sandbar 16/272', 'Sandbar 16/289'], items: ['giant crab shell'] };

describe("the loop builder's YAML view", () => {
  it('writes a loop as its file and reads the same loop back', () => {
    const text = loopYaml(crabs);
    expect(text).toContain('room: Sandbar 16/272');
    const read = readLoopYaml(text);
    expect(read.problems).toEqual([]);
    expect(read.loop === null ? null : loopYaml(read.loop)).toBe(text);
  });

  it('underlines an unknown key where it stands, and draws nothing past an error', () => {
    const text =
      'name: Crabs\nstops:\n  - Sandbar 16/272\n  - room: Sandbar 16/296\n    sleep: true\n';
    const read = readLoopYaml(text);
    expect(read.loop).toBeNull();
    const [problem] = read.problems;
    expect(problem?.severity).toBe('error');
    expect(text.slice(problem?.from, problem?.to)).toBe('true');
  });

  it('draws only text that says another loop than the one held', () => {
    const written = readLoopYaml(loopYaml(crabs)).loop;
    expect(written).not.toBeNull();
    if (written === null) return;
    expect(saysAnotherLoop(written, crabs)).toBe(false);
    const commented = readLoopYaml(`# mine\n${loopYaml(crabs)}`).loop;
    expect(commented !== null && saysAnotherLoop(commented, crabs)).toBe(false);
    expect(saysAnotherLoop({ ...crabs, stops: crabs.stops.slice(0, 2) }, crabs)).toBe(true);
    expect(saysAnotherLoop(written, null)).toBe(true);
  });

  it('says a line that is not YAML', () => {
    const read = readLoopYaml('name: [Crabs\n');
    expect(read.loop).toBeNull();
    expect(read.problems[0]?.severity).toBe('error');
  });

  it('offers loop keys at the left edge and stop keys inside a stop', () => {
    expect(offersAt('av', 2, known)?.offers.map((offer) => offer.label)).toContain('avoid');
    const stop = 'name: x\nstops:\n  - room: a\n    re';
    expect(offersAt(stop, stop.length, known)?.offers.map((offer) => offer.label)).toContain(
      'rest'
    );
    const flow = 'stops:\n  - { room: a, st';
    const flowOffers = offersAt(flow, flow.length, known);
    expect(flowOffers?.offers.map((offer) => offer.label)).toContain('stopBefore');
    expect(flowOffers?.from).toBe(flow.length - 2);
  });

  it('offers values after a key, rooms after room:, and items in a stash list', () => {
    const rest = '  - room: a\n    rest: ';
    expect(offersAt(rest, rest.length, known)?.offers.map((offer) => offer.label)).toEqual([
      'full',
      'never'
    ]);
    const room = '  - room: San';
    const rooms = offersAt(room, room.length, known);
    expect(rooms?.offers.map((offer) => offer.label)).toEqual(known.rooms);
    expect(rooms?.from).toBe(room.length - 3);
    const stash = '  - { room: a, stash: [gi';
    expect(offersAt(stash, stash.length, known)?.offers.map((offer) => offer.label)).toEqual([
      'giant crab shell'
    ]);
  });
});

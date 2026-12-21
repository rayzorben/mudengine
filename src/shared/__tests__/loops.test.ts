import { describe, expect, it } from 'vitest';

import {
  asLoops,
  dueStop,
  expRateSince,
  loopCategory,
  loopRecord,
  matchLoop,
  matchLoopIn,
  matchStop,
  nextDue,
  nextStop,
  readLoop,
  readStop,
  retimed,
  sameLoop,
  sameLoops,
  splitStop,
  staysAt,
  UNCATEGORISED,
  type Loop
} from '../loops';
import { withLoopSupplies } from '../supplies';

describe("a run's exp rate", () => {
  it('says nothing inside the grace or while a figure is unread', () => {
    const from = { at: 0, exp: 1_000 };
    expect(expRateSince(from, 2_000, 600_000, 900_000)).toBeNull();
    expect(expRateSince(null, 2_000, 3_600_000, 0)).toBeNull();
    expect(expRateSince(from, null, 3_600_000, 0)).toBeNull();
    expect(expRateSince(from, 1_000, 0, 0)).toBeNull();
  });

  it('is the exp made an hour past the grace', () => {
    expect(expRateSince({ at: 0, exp: 1_000 }, 2_500, 1_800_000, 900_000)).toEqual({
      perHour: 3_000,
      minutes: 30
    });
  });
});

describe('reading a loop out of the options file', () => {
  it('takes a bare list of room names', () => {
    const [loop] = asLoops([
      { name: 'Arena', stops: ['Newhaven, Arena', 'Newhaven, Narrow Road'] }
    ]);
    expect(loop?.name).toBe('Arena');
    expect(loop?.stops).toEqual([{ room: 'Newhaven, Arena' }, { room: 'Newhaven, Narrow Road' }]);
  });

  it('reads a route this character prefers, and nothing else as one', () => {
    const loops = asLoops([
      { name: 'To the bank', stops: ['A', 'B'], bounce: true, prefer: true },
      { name: 'Sewers', stops: ['A', 'B'], prefer: 'yes' }
    ]);
    expect(loops[0]).toMatchObject({ bounce: true, prefer: true });
    expect(loops[1]).not.toHaveProperty('prefer');
  });

  it('takes a stop with a linger, and clamps it', () => {
    const [loop] = asLoops([
      {
        name: 'L',
        stops: [
          { room: 'A', linger: 30.6 },
          { room: 'B', linger: 9000 },
          { room: 'C', linger: -5 }
        ]
      }
    ]);
    expect(loop?.stops).toEqual([
      { room: 'A', linger: 31 },
      { room: 'B', linger: 600 },
      { room: 'C' }
    ]);
  });

  it('drops a loop that is not one', () => {
    // No name, no stops, not an object: none of these is a loop. One stop is
    // a camp and is kept (todo 108).
    expect(asLoops([{ name: '', stops: ['A', 'B'] }])).toEqual([]);
    expect(asLoops([{ name: 'L', stops: ['A'] }]).map((loop) => loop.stops)).toEqual([
      [{ room: 'A' }]
    ]);
    expect(asLoops([{ name: 'L' }])).toEqual([]);
    expect(asLoops(['nope'])).toEqual([]);
    expect(asLoops('nope')).toEqual([]);
  });
});

describe('naming a room a loop visits', () => {
  it('reads coordinates off the end when the name is shared', () => {
    expect(splitStop({ room: 'Town Gates 1/2150' })).toEqual({
      name: 'Town Gates',
      at: { map: 1, room: 2150 }
    });
    expect(splitStop({ room: 'Newhaven, Arena' })).toEqual({ name: 'Newhaven, Arena', at: null });
  });
});

describe('where a loop goes next', () => {
  const ring: Loop = { name: 'r', stops: [{ room: 'A' }, { room: 'B' }, { room: 'C' }] };
  const there: Loop = { ...ring, bounce: true };

  it('rings round to the start', () => {
    expect(nextStop(ring, 0, true)).toEqual({ index: 1, forward: true });
    expect(nextStop(ring, 2, true)).toEqual({ index: 0, forward: true });
  });

  it('bounces back down a corridor instead of jumping to the far end', () => {
    expect(nextStop(there, 1, true)).toEqual({ index: 2, forward: true });
    expect(nextStop(there, 2, true)).toEqual({ index: 1, forward: false });
    expect(nextStop(there, 1, false)).toEqual({ index: 0, forward: false });
    expect(nextStop(there, 0, false)).toEqual({ index: 1, forward: true });
  });
});

/*
 * A stop may carry the clock of the room it names, and the lap walks it only
 * when that clock has come round (todo 15). The Hunting card already prices a
 * slow filler as entered on some laps and not others; before this the runner
 * walked its detour on every one, so the rate the card promised was not the
 * rate the lap earned.
 */
describe('which stop is worth walking to', () => {
  /** The user's own example: two rooms on 30 seconds, a third on 60. */
  const clocked: Loop = {
    name: 'r',
    stops: [
      { room: 'A', every: 30 },
      { room: 'B', every: 30 },
      { room: 'C', every: 60 }
    ]
  };
  const plain: Loop = { name: 'r', stops: [{ room: 'A' }, { room: 'B' }, { room: 'C' }] };
  const at = (seconds: number): number => seconds * 1000;

  /* With nothing clocked, this is `nextStop` and nothing else: a loop written
     by hand walks exactly as it was written. */
  it('walks the list as written when no stop states a clock', () => {
    expect(dueStop(plain, 0, true, new Map(), at(0))).toEqual({
      index: 1,
      forward: true,
      lapped: false
    });
    expect(dueStop(plain, 2, true, new Map(), at(0))).toEqual({
      index: 0,
      forward: true,
      lapped: true
    });
  });

  /* A stop the client has never cleared has no elapsed time to judge by, so it
     is walked rather than guessed at. */
  it('walks a stop it has never cleared', () => {
    expect(dueStop(clocked, 0, true, new Map([['A', at(0)]]), at(1)).index).toBe(1);
  });

  /* The whole of the todo: standing in B at 20s with A cleared at 0 and C at
     20, nothing is due — so the soonest is taken (A, at 30) rather than the
     next in the list (C, at 80), whose detour would earn nothing. */
  it('takes the stop whose clock comes round soonest when none is due', () => {
    const cleared = new Map([
      ['A', at(0)],
      ['B', at(10)],
      ['C', at(20)]
    ]);
    expect(dueStop(clocked, 1, true, cleared, at(20))).toEqual({
      index: 0,
      forward: true,
      lapped: true
    });
  });

  /* And once the slow one has come round it is walked, in its own place. */
  it('walks the slow stop once its clock has come round', () => {
    const cleared = new Map([
      ['A', at(60)],
      ['B', at(70)],
      ['C', at(20)]
    ]);
    expect(dueStop(clocked, 1, true, cleared, at(85)).index).toBe(2);
  });

  /* A skipped stop is not a visit, and the lap counter is answered by the scan
     that skipped it — a loop of three rooms must not report laps it never
     walked. */
  it('counts the lap from the stops it passed over, not from the one it took', () => {
    const cleared = new Map([
      ['A', at(100)],
      ['B', at(0)],
      ['C', at(0)]
    ]);
    // Standing in C at 40s: A is not due until 130, B is due at 30.
    const next = dueStop(clocked, 2, true, cleared, at(40));
    expect(next.index).toBe(1);
    expect(next.lapped).toBe(true);
  });

  /* Picking by refill (`byRefill`): three lobster rooms on 150 s clocks. The lap
     walks to whichever is back soonest once the walk there is counted. */
  describe('in a loop with byRefill', () => {
    const reef: Loop = {
      name: 'r',
      byRefill: true,
      stops: [
        { room: 'A', every: 150 },
        { room: 'B', every: 150 },
        { room: 'C', every: 150 }
      ]
    };
    const walks = (seconds: Record<number, number>) => ({
      afterMs: 0,
      slackMs: 0,
      lead: (index: number) => (seconds[index] ?? 0) * 1000
    });

    it('takes the room back soonest, not the next in the list', () => {
      const cleared = new Map([
        ['A', at(0)],
        ['B', at(100)],
        ['C', at(10)]
      ]);
      // B is back at 250 and C at 160; both walks are 5 s, so C.
      expect(dueStop(reef, 0, true, cleared, at(150), false, walks({ 1: 5, 2: 5 })).index).toBe(2);
    });

    it('counts the walk, so a near room back a little later beats a far one back now', () => {
      const cleared = new Map([
        ['A', at(0)],
        ['B', at(0)],
        ['C', at(20)]
      ]);
      // At 160: B is back but 40 s away (200); C is back at 170, 5 s away.
      expect(dueStop(reef, 0, true, cleared, at(160), false, walks({ 1: 40, 2: 5 })).index).toBe(2);
    });

    it('ranks a room with no planned walk after every planned one', () => {
      const cleared = new Map([
        ['A', at(0)],
        ['B', at(0)],
        ['C', at(100)]
      ]);
      const blocked = {
        afterMs: 0,
        slackMs: 0,
        lead: (index: number) => (index === 1 ? null : 5_000)
      };
      // B is back now but no walk is planned there; C, back at 250, is chosen.
      expect(dueStop(reef, 0, true, cleared, at(160), false, blocked).index).toBe(2);
    });

    it('walks only the rooms with a regen, and the list where none has one', () => {
      const mixed: Loop = {
        ...reef,
        stops: [{ room: 'A' }, { room: 'B' }, { room: 'C', every: 150 }]
      };
      expect(
        dueStop(mixed, 0, true, new Map([['C', at(0)]]), at(10), false, walks({ 1: 5, 2: 60 }))
          .index
      ).toBe(2);
      const plain: Loop = {
        name: 'p',
        byRefill: true,
        stops: [{ room: 'A' }, { room: 'B' }, { room: 'C' }]
      };
      expect(dueStop(plain, 0, true, new Map(), at(0), false, walks({ 1: 50, 2: 5 })).index).toBe(
        1
      );
    });

    it('goes to a room never cleared first, by the shorter walk, and never stays put', () => {
      expect(dueStop(reef, 1, true, new Map(), at(0), false, walks({ 0: 9, 2: 3 }))).toEqual({
        index: 2,
        forward: true,
        lapped: false
      });
    });
  });

  /* A boss loop (`arriveAfter`): a lobster ring R1, R2 with two bosses on hour
     clocks. The lap leaves the ring for a boss once the walk there would land
     two minutes past its clock, and goes home when the next boss is not near. */
  describe('in a loop with arriveAfter', () => {
    const bosses: Loop = {
      name: 'b',
      arriveAfter: 120,
      stops: [
        { room: 'R1' },
        { room: 'R2' },
        { room: 'X', every: 3600 },
        { room: 'Y', every: 3600 }
      ]
    };
    const timing = (leadSeconds: number, slackSeconds = 600) => ({
      afterMs: 120_000,
      slackMs: slackSeconds * 1000,
      lead: () => leadSeconds * 1000
    });

    it('stays on the ring while the walk would arrive too early', () => {
      const cleared = new Map([
        ['X', at(0)],
        ['Y', at(0)]
      ]);
      // X is due at 3600, to be stood in at 3720; a 300 s walk leaves at 3420.
      expect(dueStop(bosses, 0, true, cleared, at(3400), false, timing(300)).index).toBe(1);
    });

    it('leaves the ring for the boss once the walk lands two minutes after its clock', () => {
      const cleared = new Map([
        ['X', at(0)],
        ['Y', at(0)]
      ]);
      expect(dueStop(bosses, 0, true, cleared, at(3420), false, timing(300))).toEqual({
        index: 2,
        forward: true,
        lapped: false
      });
    });

    it('walks on to the next boss when it is back within the wait, and home when it is not', () => {
      const soon = new Map([
        ['X', at(3700)],
        ['Y', at(500)]
      ]);
      // At X at 3800: Y stands at 4220, 100 s away, inside the ten minutes.
      expect(dueStop(bosses, 2, true, soon, at(3800), false, timing(100)).index).toBe(3);
      const late = new Map([
        ['X', at(3700)],
        ['Y', at(3000)]
      ]);
      // Y stands at 6720: home to R1.
      expect(dueStop(bosses, 2, true, late, at(3800), false, timing(100)).index).toBe(0);
    });

    it('takes a boss never killed at once, as the first lap does', () => {
      expect(dueStop(bosses, 0, true, new Map(), at(0), false, timing(300)).index).toBe(2);
    });
  });

  /* A bounce loop still bounces: the walking order is `nextStop`'s own. */
  it('keeps the shape of a bounce loop', () => {
    const corridor: Loop = { ...clocked, bounce: true };
    const cleared = new Map([
      ['A', at(0)],
      ['B', at(0)],
      ['C', at(0)]
    ]);
    expect(dueStop(corridor, 2, true, cleared, at(45))).toEqual({
      index: 1,
      forward: false,
      lapped: true
    });
  });

  /*
   * One stop whose clock has not come round: stay on it, and count the lap as
   * a one-room camp already counts it. The dwell is what waits — a camp steps
   * to the same stop and dwells again without a command leaving (todo 108).
   */
  it('stays on a single stop that is not due yet', () => {
    const camp: Loop = { name: 'c', stops: [{ room: 'A', every: 60 }] };
    expect(dueStop(camp, 0, true, new Map([['A', at(0)]]), at(10))).toEqual({
      index: 0,
      forward: true,
      lapped: true
    });
  });
});

/*
 * Limits are for a payload that crossed the IPC boundary, and *only* for that.
 * A file the player owns is read whole: a loop somebody spent an evening
 * recording must not lose its tail to a number chosen for a different caller.
 */
describe('how much of a list to keep', () => {
  const many = (count: number): unknown[] =>
    Array.from({ length: count }, (_, index) => ({
      name: `loop ${index}`,
      stops: ['A', 'B', 'C']
    }));

  it('keeps all of it for the options file, which nobody else wrote', () => {
    expect(asLoops(many(300))).toHaveLength(300);
  });

  it('stops at the ceiling for a payload from a window', () => {
    expect(asLoops(many(300), { loops: 10, stops: 500 })).toHaveLength(10);
  });

  it('bounds the stops as well, so one long list cannot slip through', () => {
    const long = [{ name: 'long', stops: Array.from({ length: 40 }, (_, at) => `room ${at}`) }];
    expect(asLoops(long, { loops: 10, stops: 5 })[0]?.stops).toHaveLength(5);
  });

  /* One stop is a camp (todo 108); a ceiling that cuts a loop to one keeps it
     as one, and a ceiling of none drops it. */
  it('keeps a loop the ceiling cut down to one stop, and drops one cut to none', () => {
    expect(
      asLoops([{ name: 'x', stops: ['A', 'B'] }], { loops: 10, stops: 1 }).map((loop) => loop.stops)
    ).toEqual([[{ room: 'A' }]]);
    expect(asLoops([{ name: 'x', stops: ['A', 'B'] }], { loops: 10, stops: 0 })).toEqual([]);
  });
});

/*
 * What decides whether a character's file has to *state* its loops at all.
 * `overlay` replaces lists rather than merging them, so writing a list
 * identical to the inherited one takes that character out of the shared one
 * for good — silently, on a save made for some other reason.
 */
describe('whether two lists of loops say the same thing', () => {
  const one: Loop = { name: 'sewers', stops: [{ room: 'A' }, { room: 'B' }] };

  it('sees the same list as the same', () => {
    expect(sameLoops([one], [{ ...one, stops: [{ room: 'A' }, { room: 'B' }] }])).toBe(true);
  });

  it('reads an absent linger and a zero one as the same absence', () => {
    expect(
      sameLoops([one], [{ name: 'sewers', stops: [{ room: 'A' }, { room: 'B', linger: 0 }] }])
    ).toBe(true);
  });

  it('sees a renamed, reordered, re-routed or turned-round loop as different', () => {
    expect(sameLoops([one], [{ ...one, name: 'tunnels' }])).toBe(false);
    expect(sameLoops([one], [{ ...one, stops: [{ room: 'B' }, { room: 'A' }] }])).toBe(false);
    expect(sameLoops([one], [{ ...one, stops: [{ room: 'A' }, { room: 'C' }] }])).toBe(false);
    expect(sameLoops([one], [{ ...one, bounce: true }])).toBe(false);
    expect(sameLoops([one], [{ ...one, prefer: true }])).toBe(false);
    expect(sameLoops([one], [{ ...one, stops: [{ room: 'A' }, { room: 'B', linger: 20 }] }])).toBe(
      false
    );
  });

  it('sees a longer or shorter list as different, and two empties as the same', () => {
    expect(sameLoops([one], [])).toBe(false);
    expect(sameLoops([], [])).toBe(true);
  });
});

/*
 * The group a loop is listed under, which the Loops modal draws as a heading.
 *
 * Derived from the name rather than stored, because MegaMUD's own 420 already
 * carry it — every one of them is `Area: Room-map room`, and they fall into 57
 * areas. The cases that matter are the ones a `split(':')` scattered through
 * the consumers would each get to decide for itself.
 */
describe('the area a loop is grouped under', () => {
  it('takes the prefix before the colon', () => {
    expect(loopCategory('Ancient Fortress: Alabaster Palace, North End-17 9670')).toBe(
      'Ancient Fortress'
    );
    expect(loopCategory("Dragon's Teeth Hills: Cave-9 100")).toBe("Dragon's Teeth Hills");
  });

  /* A name with two colons is an area and then a room whose own name has one.
     Taking the last would make the room the group. */
  it('splits on the first colon, never the last', () => {
    expect(loopCategory('A: B: C')).toBe('A');
  });

  /* The commonest shape for a loop somebody wrote by hand — and a blank
     heading over a run of rows reads as a fault rather than as the answer. */
  it('calls a name with no area uncategorised, never blank', () => {
    expect(loopCategory('Sewer circuit')).toBe(UNCATEGORISED);
    expect(loopCategory(': leading colon')).toBe(UNCATEGORISED);
    expect(loopCategory('   : spaces')).toBe(UNCATEGORISED);
  });

  it('gives every parsed loop one, so every row has a heading to sit under', () => {
    const loops = asLoops([
      { name: 'Sewers: Dark Cave-1 866', stops: ['A', 'B'] },
      { name: 'Sewer circuit', stops: ['A', 'B'] }
    ]);
    expect(loops.map((loop) => loop.category)).toEqual(['Sewers', UNCATEGORISED]);
  });

  /* For the loop whose area is not in its name. The file wins over the
     derivation, which is what makes the derivation a fallback. */
  it('lets a file state its own, overriding the name', () => {
    const [loop] = asLoops([
      { name: 'Sewers: Dark Cave-1 866', stops: ['A', 'B'], category: 'Mine' }
    ]);
    expect(loop?.category).toBe('Mine');
  });

  /*
   * A stated category is a real difference, and `sameLoops` has to see it.
   *
   * Comparing it looks like a tautology while every category is derived from
   * the name. It stops being one as soon as a file states its own: `sameLoops`
   * is `ConfigStore.setExtras`'s change detector, so an edit it calls "no
   * change" is a file that silently does not hot-reload — the modal would go on
   * grouping the loop under its old area until something unrelated forced a
   * reload.
   */
  it('is a real difference between two loops that share a name', () => {
    const [one] = asLoops([{ name: 'L', stops: ['A', 'B'], category: 'One' }]);
    const [two] = asLoops([{ name: 'L', stops: ['A', 'B'], category: 'Two' }]);
    expect(sameLoops([one as Loop], [two as Loop])).toBe(false);
  });

  /* And two that agree about it are still the same loop — the derived case,
     which is every loop nobody has stated one for. Load-bearing in the other
     direction: if this compared unequal, the store would recompose and
     republish the whole configuration on every poll. */
  it('leaves two loops that agree about it identical', () => {
    const [one] = asLoops([{ name: 'Sewers: A', stops: ['A', 'B'] }]);
    const [two] = asLoops([{ name: 'Sewers: A', stops: ['A', 'B'] }]);
    expect(sameLoops([one as Loop], [two as Loop])).toBe(true);
  });
});

/* Todo 16: `@loop` names a loop by its name or by the room it starts in. */
describe('picking a loop out of what somebody said', () => {
  const loop = (name: string, first: string): Loop => ({
    name,
    stops: [{ room: first }, { room: 'Somewhere 1/1' }]
  });
  const trail = loop('Blackwood Forest: Overgrown Forest Trail', 'Overgrown Forest Trail 17/16');
  const palace = loop('Ancient Fortress: Alabaster Palace NW Loop', 'Alabaster Palace 17/9670');
  const forest = loop('Forest Trail', 'Forest 3/4');
  const loops = [trail, palace, forest];

  it('takes the exact name first, over any looser reading', () => {
    expect(matchLoop(loops, 'Forest Trail')).toEqual({ kind: 'one', loop: forest });
  });

  it('ignores case and lets the area be left off', () => {
    expect(matchLoop(loops, 'overgrown forest trail')).toEqual({ kind: 'one', loop: trail });
    expect(matchLoop(loops, 'BLACKWOOD FOREST: overgrown forest trail')).toEqual({
      kind: 'one',
      loop: trail
    });
  });

  it('picks the one loop whose name holds every word said', () => {
    expect(matchLoop(loops, 'Overgrown Trail')).toEqual({ kind: 'one', loop: trail });
    expect(matchLoop(loops, 'palace nw')).toEqual({ kind: 'one', loop: palace });
  });

  it('keeps every candidate when the words fit several, and picks none', () => {
    expect(matchLoop(loops, 'trail')).toEqual({ kind: 'several', loops: [trail, forest] });
  });

  it('keeps both when two areas have a loop of the same name', () => {
    const other = loop('Silvermere: Overgrown Forest Trail', 'Overgrown Forest Trail 1/5');
    expect(matchLoop([trail, other], 'Overgrown Forest Trail')).toEqual({
      kind: 'several',
      loops: [trail, other]
    });
  });

  it('reads map/room as the first stop, and only the first', () => {
    expect(matchLoop(loops, '17/16')).toEqual({ kind: 'one', loop: trail });
    expect(matchLoop(loops, '1/1')).toEqual({ kind: 'none' });
  });

  it('finds nothing for words no loop holds, or for no words at all', () => {
    expect(matchLoop(loops, 'Sewer')).toEqual({ kind: 'none' });
    expect(matchLoop(loops, ' : ')).toEqual({ kind: 'none' });
  });
});

/* Todo 17: `@goto` reads a room the way a loop stop names one. */
describe('reading a room asked for', () => {
  const gates = [
    { map: 1, room: 2150 },
    { map: 1, room: 2151 }
  ];
  const named = (name: string) =>
    name.toLowerCase() === 'town gates' ? gates : name === 'Newhaven, Arena' ? [gates[0]!] : [];

  it('reads a name, a name with its map/room, and a bare map/room', () => {
    expect(readStop('Newhaven, Arena')).toEqual({ name: 'Newhaven, Arena', at: null });
    expect(readStop('Town Gates 1/2150')).toEqual({
      name: 'Town Gates',
      at: { map: 1, room: 2150 }
    });
    expect(readStop(' 17/16 ')).toEqual({ name: '17/16', at: { map: 17, room: 16 } });
  });

  it('takes the map/room over the name, and one room by its name', () => {
    expect(matchStop(readStop('Town Gates 1/2151'), named)).toEqual({
      kind: 'one',
      at: { map: 1, room: 2151 }
    });
    expect(matchStop(readStop('Newhaven, Arena'), named)).toEqual({
      kind: 'one',
      at: { map: 1, room: 2150 }
    });
  });

  it('keeps every room a shared name could be, and finds none for a name nothing has', () => {
    expect(matchStop(readStop('town gates'), named)).toEqual({ kind: 'several', rooms: gates });
    expect(matchStop(readStop('BFOT'), named)).toEqual({ kind: 'none' });
  });
});

/* 2026-10-06, run 15: the same azure slime ring planned from its far room came listed backwards. */
describe('a lap given another loop’s stops', () => {
  const lap: Loop = {
    name: 'Slimes',
    stops: [
      { room: 'A 9/2', every: 356 },
      { room: 'B 9/4', every: 356 }
    ]
  };

  it('keeps its own order and takes each room’s new stop, whatever order the other lists them in', () => {
    const listed: Loop = {
      name: 'Other',
      stops: [
        { room: 'B 9/4', every: 71 },
        { room: 'A 9/2', every: 70 }
      ]
    };
    expect(retimed(lap, listed)).toEqual({
      name: 'Slimes',
      stops: [
        { room: 'A 9/2', every: 70 },
        { room: 'B 9/4', every: 71 }
      ]
    });
  });

  it('is nothing on other rooms, more rooms, or a bounce for a ring', () => {
    expect(retimed(lap, { name: 'x', stops: [{ room: 'A 9/2' }, { room: 'C 9/9' }] })).toBeNull();
    expect(retimed(lap, { name: 'x', stops: [...lap.stops, { room: 'C 9/9' }] })).toBeNull();
    expect(retimed(lap, { ...lap, bounce: true })).toBeNull();
  });
});

/* Todo 32: `@loop` reads back what `@path` sent, MegaMUD's path file first. */
describe('picking a loop by its path file, and from several lists', () => {
  const caveworm = asLoops([
    {
      name: 'Sewers: CaveWorm',
      pathFile: 'DCCWLOOP.mp',
      stops: ['Dark Cave 1/866', 'Dark Cave 1/865']
    }
  ])[0]!;
  const rope = asLoops([
    {
      name: 'Black House: Caveworm Area (Need Rope)',
      pathFile: 'BHCWLOOP.mp',
      stops: ['A 2/1', 'B 2/2']
    }
  ])[0]!;
  const mine = asLoops([{ name: 'Sewer circuit', stops: ['Dark Cave 1/866', 'Sewer 1/1'] }])[0]!;

  it('keeps the path file through the options file and compares it', () => {
    expect(caveworm.pathFile).toBe('DCCWLOOP.mp');
    expect(mine.pathFile).toBeUndefined();
    expect(sameLoops([caveworm], [{ ...caveworm, pathFile: 'OTHER.mp' }])).toBe(false);
  });

  it('takes the file with or without .mp, in any case', () => {
    for (const said of ['DCCWLOOP.mp', 'dccwloop', 'DccwLoop.MP']) {
      expect(matchLoop([caveworm, rope], said)).toEqual({ kind: 'one', loop: caveworm });
    }
  });

  it('still reads a name with a colon and brackets, and a start room', () => {
    expect(matchLoop([caveworm, rope], 'Black House: Caveworm Area (Need Rope)')).toEqual({
      kind: 'one',
      loop: rope
    });
    expect(matchLoop([caveworm, rope], '1/866')).toEqual({ kind: 'one', loop: caveworm });
  });

  it("stops at the first list that matches, so a character's own loop is never shadowed", () => {
    expect(matchLoopIn([[mine], [], [caveworm]], '1/866')).toEqual({ kind: 'one', loop: mine });
    expect(matchLoopIn([[mine], [], [caveworm, rope]], 'DCCWLOOP.mp')).toEqual({
      kind: 'one',
      loop: caveworm
    });
    expect(matchLoopIn([[], [mine], []], 'Sewer circuit')).toEqual({ kind: 'one', loop: mine });
    expect(matchLoopIn([[mine], [], [caveworm]], 'nothing')).toEqual({ kind: 'none' });
  });
});

describe('a stop the lap stays at until a clock comes round', () => {
  const at = (seconds: number): number => seconds * 1000;
  // The cave bear's Small Cavern on two minutes, the lair on the way, and the Arena to stay in.
  const bear: Loop = {
    name: 'bear',
    stops: [{ room: 'Cavern', every: 120 }, { room: 'Entrance' }, { room: 'Arena', stay: true }]
  };

  it('reads stay from a file, and stays only where a clock can end it', () => {
    const read = asLoops([
      {
        name: 'bear',
        stops: [
          { room: 'Cavern', every: 120 },
          { room: 'Arena', stay: true }
        ]
      },
      { name: 'plain', stops: ['Cavern', { room: 'Arena', stay: true }] }
    ]);
    expect(read[0]?.stops[1]).toEqual({ room: 'Arena', stay: true });
    const [stayed, plain] = [read[0]?.stops ?? [], read[1]?.stops ?? []];
    expect(staysAt(stayed[1]!, stayed)).toBe(true);
    // No clock anywhere, and a stop on a clock of its own: neither is stayed at.
    expect(staysAt(plain[1]!, plain)).toBe(false);
    expect(staysAt({ room: 'Cavern', every: 120, stay: true }, stayed)).toBe(false);
  });

  it('says when the first clock comes round, and that a stop never cleared is due already', () => {
    expect(nextDue(bear, new Map())?.at).toBe(0);
    expect(nextDue(bear, new Map([['Cavern', at(10)]]))).toEqual({
      at: at(130),
      stop: bear.stops[0]
    });
    expect(nextDue({ name: 'p', stops: [{ room: 'A' }, { room: 'B' }] }, new Map())).toBeNull();
  });

  /* Leaving the stay for the bear: the lair with no clock sits first in a
     ring listed the other way round, and is passed over. */
  it('walks from the stay to the stop with a clock, past one with none', () => {
    const other: Loop = {
      name: 'other',
      stops: [{ room: 'Cavern', every: 120 }, { room: 'Arena', stay: true }, { room: 'Entrance' }]
    };
    const cleared = new Map([['Cavern', at(0)]]);
    expect(dueStop(other, 1, true, cleared, at(120)).index).toBe(2);
    expect(dueStop(other, 1, true, cleared, at(120), true)).toEqual({
      index: 0,
      forward: true,
      lapped: true
    });
  });

  it('is a different loop from the same rooms with no stay', () => {
    const plain: Loop = {
      ...bear,
      stops: bear.stops.map(({ room, every }) => ({ room, ...(every ? { every } : {}) }))
    };
    expect(sameLoops([bear], [plain])).toBe(false);
  });
});

describe('a loop file read for the builder', () => {
  const codes = (value: unknown): string[] =>
    readLoop(value).problems.map((p) => `${p.path.join('.')}:${p.code}`);

  it('reads every stop option', () => {
    const { loop, problems } = readLoop({
      name: 'Sandbar crabs',
      stops: [
        { room: 'Sandbar 16/272', rest: 'full' },
        {
          room: 'Sandbar 16/289',
          stash: ['giant crab shell'],
          attack: false,
          stopBefore: true,
          commands: ['search']
        }
      ],
      avoid: ['Sandbar 16/287']
    });
    expect(problems).toEqual([]);
    expect(loop?.stops[1]).toEqual({
      room: 'Sandbar 16/289',
      stash: ['giant crab shell'],
      attack: false,
      stopBefore: true,
      commands: ['search']
    });
    expect(loop?.avoid).toEqual(['Sandbar 16/287']);
  });

  it('says what is wrong, by key, and keeps only what it can read', () => {
    const value = {
      name: 'x',
      stopz: [],
      stops: [
        { room: 'A 1/1', rest: 'sometimes', lingr: 5, linger: 900 },
        { room: 'B 1/2', commands: ['north', 'search'] }
      ]
    };
    expect(codes(value)).toEqual([
      'stopz:unknownKey',
      'stops.0.lingr:unknownKey',
      'stops.0.linger:linger',
      'stops.0.rest:rest',
      'stops.1.commands.0:commandMoves'
    ]);
    const { loop } = readLoop(value);
    expect(loop?.stops[0]?.rest).toBeUndefined();
    expect(loop?.stops[1]?.commands).toEqual(['search']);
  });

  /* Soul's boss loop (2026-12-21): the swamp boots and canoe it needs live in
     its own file, not on the character's list every loop reads. */
  it("reads, compares and writes a loop's own supplies", () => {
    const value = {
      name: 'Reef bosses',
      stops: ['Lagoon, Reef 16/585', 'Sandbar 16/287'],
      supplies: [{ name: 'swamp boots', min: 1, max: 1, shop: '' }]
    };
    const { loop, problems } = readLoop(value);
    expect(problems).toEqual([]);
    expect(loop?.supplies).toEqual([
      { name: 'swamp boots', min: 1, max: 1, shop: '', at: null, buy: true, doneOnFound: false }
    ]);
    expect(loopRecord(loop!)).toMatchObject({ supplies: value.supplies });
    expect(readLoop(loopRecord(loop!)).loop).toEqual(loop);
    expect(sameLoop(loop!, { ...loop!, supplies: [] })).toBe(false);
    expect(readLoop({ ...value, supplies: [] }).loop).not.toHaveProperty('supplies');
    expect(codes({ ...value, supplies: [{ name: 'swamp boots' }] })).toEqual(['supplies:supplies']);
  });

  /* Soul's boss loop (2026-12-18): out to each boss two minutes after its
     clock, and straight through the snake temple on the way home. */
  it('reads, compares and writes a boss loop', () => {
    const value = {
      name: 'Reef bosses',
      stops: ['Lagoon, Reef 16/585', { room: 'Sandbar 16/287', every: 10_800 }],
      arriveAfter: 120,
      passThrough: ['Abandoned Temple, Hallway 16/1407']
    };
    const { loop, problems } = readLoop(value);
    expect(problems).toEqual([]);
    expect(loop).toMatchObject({
      arriveAfter: 120,
      passThrough: ['Abandoned Temple, Hallway 16/1407']
    });
    expect(loopRecord(loop!)).toMatchObject({ arriveAfter: 120, passThrough: value.passThrough });
    expect(sameLoop(loop!, { ...loop!, arriveAfter: 60 })).toBe(false);
    expect(sameLoop(loop!, { ...loop!, passThrough: [] })).toBe(false);
    const running = readLoop({ ...value, runToBosses: true });
    expect(running.loop?.runToBosses).toBe(true);
    expect(loopRecord(running.loop!)).toMatchObject({ runToBosses: true });
    expect(sameLoop(loop!, running.loop!)).toBe(false);
    expect(readLoop({ ...value, runToBosses: false }).loop).not.toHaveProperty('runToBosses');
    expect(codes({ ...value, runToBosses: 'yes' })).toEqual(['runToBosses:boolean']);
    expect(readLoop({ ...value, arriveAfter: 0, passBelow: 0 }).loop).not.toHaveProperty(
      'arriveAfter'
    );
    expect(codes({ ...value, passThrough: ['Sandbar 16/287'] })).toEqual([
      'passThrough.0:throughStop'
    ]);
    expect(codes({ ...value, arriveAfter: -1, passThrough: 'temple' })).toEqual([
      'passThrough:passThrough',
      'arriveAfter:arriveAfter'
    ]);
  });

  it('warns where a value restates what every room does', () => {
    expect(codes({ name: 'x', stops: ['A 1/1', { room: 'A 1/1', attack: true }] })).toEqual([
      'stops.1.attack:restatesDefault',
      'stops.1.room:sameRoom'
    ]);
  });

  it('refuses a file that is not a loop', () => {
    expect(codes(['A 1/1'])).toEqual([':notLoop']);
    expect(codes({ stops: [] })).toEqual(['name:name', 'stops:stops']);
  });

  it('loads what it reads, silently, through asLoops', () => {
    expect(
      asLoops([{ name: 'x', stops: [{ room: 'A 1/1', stash: true, rest: 'never' }] }])[0]?.stops
    ).toEqual([{ room: 'A 1/1', stash: true, rest: 'never' }]);
  });

  it('calls two loops different when only a stop option differs', () => {
    const a: Loop = { name: 'x', stops: [{ room: 'A 1/1' }] };
    expect(sameLoop(a, { ...a, stops: [{ room: 'A 1/1', stash: true }] })).toBe(false);
    expect(sameLoop(a, { ...a, stops: [{ room: 'A 1/1', stay: true }] })).toBe(false);
    expect(sameLoop(a, { ...a, avoid: ['B 1/2'] })).toBe(false);
    expect(sameLoop(a, { ...a })).toBe(true);
  });
});

describe("a running loop's supplies", () => {
  const row = (name: string, min: number, max: number, shop = '') => ({
    name,
    min,
    max,
    shop,
    at: null,
    buy: true,
    doneOnFound: false
  });
  const own = {
    supplies: { enabled: true, items: [row('brass lamp', 2, 6)], cashBuffer: 0, dearerSteps: 0 }
  };

  it('joins the list while it runs and leaves the list as it was', () => {
    const laid = withLoopSupplies(own, [row('swamp boots', 1, 1)]);
    expect(laid.supplies.items.map((item) => item.name)).toEqual(['brass lamp', 'swamp boots']);
    expect(own.supplies.items).toHaveLength(1);
    // No rows: the very same settings, so nothing is laid again.
    expect(withLoopSupplies(own, [])).toBe(own);
  });

  it('keeps the larger figures and the shop the loop names for an item on both', () => {
    const laid = withLoopSupplies(own, [row('Brass Lamp', 1, 9, 'General Store')]);
    expect(laid.supplies.items).toEqual([{ ...row('brass lamp', 2, 9), shop: 'General Store' }]);
  });
});

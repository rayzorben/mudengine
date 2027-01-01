import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { EMPTY_CHARACTER } from '../../../shared/character';
import { readHuntCharacter, readHuntGear } from '../../../shared/huntCharacter';
import { evaluate } from '../../../shared/huntLair';
import { loopResult } from '../../../shared/huntLoop';
import { hydrate } from '../../../shared/huntPlan';
import { HuntSlices } from '../../world/huntSlices';
import { NO_HUNT_EXTRA, type ShelfLap } from '../../world/huntLoops';
import { HuntPlans } from '../HuntPlans';

/*
 * The planner's service against the simulator it wraps: one of the parity
 * cases (`hunt-parity.json`) priced through `HuntPlans` on main's slices,
 * over the shipped Paradigm tables and two loops, then hydrated and held to
 * what `evaluate` and `loopResult` give directly over the same data. Nothing
 * may be lost or reordered on the way, but a row's per-round damage, which
 * the answer leaves behind on purpose.
 */
const fixture = JSON.parse(
  fs.readFileSync(path.resolve('src/main/world/__tests__/hunt-parity.json'), 'utf8')
) as {
  cases: Array<{ id: string; rounds: number; members: Array<{ char: unknown; gear: unknown }> }>;
};
const file = path.resolve('resources/world/paradigm.jsonl.gz');

describe("the hunting planner's evaluate, hydrated", () => {
  it('equals what the simulator gives directly, lair for lair and loop for loop', async () => {
    const saved = fixture.cases.find((one) => one.id === 'cretin-solo');
    const member = saved?.members[0];
    if (saved === undefined || member === undefined) throw new Error('no cretin-solo case');
    const char = readHuntCharacter(member.char);
    const gear = readHuntGear(member.gear);

    let laps: readonly ShelfLap[] = [];
    const slices = new HuntSlices((message) => {
      throw new Error(message);
    });
    const plans = new HuntPlans({
      knowsSmash: () => false,
      runner: slices,
      file: () => file,
      laps: () => Promise.resolve(laps),
      extra: () => NO_HUNT_EXTRA,
      character: () => EMPTY_CHARACTER,
      reach: { reachNow: () => new Map(), reachKey: () => '', reachAt: () => new Map() },
      saved: () => undefined,
      progress: () => undefined,
      record: () => undefined,
      say: (message) => {
        throw new Error(message);
      }
    });

    // Two loops over the rooms of the first lair places, so the loops are priced too.
    const tables = (await plans.realm()).data;
    if (tables === null) throw new Error('the shipped Paradigm world has no hunt tables');
    laps = [0, 1].map((at) => {
      const lairs = tables.lairs.slice(at * 3, at * 3 + 3);
      const rooms = lairs.flatMap((lair) => lair.rs);
      const name = `Loop ${at}`;
      return { name, file: '', lap: { rooms, steps: rooms.length * 2 }, loop: { name, stops: [] } };
    });
    // The first ask takes the laps up once they are planned; the one after answers with them.
    await plans.realm();
    const D = (await plans.realm()).data;
    if (D === null) throw new Error('the tables went away');
    expect(D.loops.map((loop) => loop.name)).toEqual(['Loop 0', 'Loop 1']);

    const reply = await plans.evaluate({
      members: [{ name: 'Cretin', char, gear }],
      rounds: saved.rounds
    });
    if (reply === null) throw new Error('the evaluation was not answered');
    // What crosses is JSON on one of the two hosts.
    const hydrated = hydrate(D, JSON.parse(JSON.stringify(reply)) as typeof reply);

    const direct = evaluate(D, char, gear, { rounds: saved.rounds });
    const by = new Map(direct.lairs.map((lair) => [lair.lair.g, lair]));
    const lairOf = new Map(D.lairs.map((lair) => [lair.g, lair]));
    const loops = D.loops.map((loop) =>
      loopResult(D, direct.sheet, loop, by, (g) => lairOf.get(g))
    );
    const withoutRounds = direct.lairs.map((lair) => ({
      ...lair,
      rows: lair.rows.map(({ dmg: { per: _per, ...dmg }, ...row }) => ({ ...row, dmg }))
    }));

    expect(direct.lairs.length).toBeGreaterThan(500);
    expect(loops.some((loop) => loop.parts.length > 0)).toBe(true);
    expect(hydrated?.lairs).toEqual(withoutRounds);
    // A part's lair is the priced lair of the same answer, rounds and all.
    expect(hydrated?.loops).toEqual(
      loops.map((loop) => ({
        ...loop,
        parts: loop.parts.map((part) => ({
          ...part,
          r: withoutRounds.find((lair) => lair.lair.g === part.lair.g)
        }))
      }))
    );
    plans.dispose();
    slices.dispose();
  });
});

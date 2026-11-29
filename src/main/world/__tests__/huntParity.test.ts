import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { readHuntCharacter, readHuntGear } from '../../../shared/huntCharacter';
import { isLairGroup, type HuntData, type HuntLoop } from '../../../shared/huntData';
import { evaluate, optsFor } from '../../../shared/huntLair';
import { loopResult, type HuntPricedLair } from '../../../shared/huntLoop';
import { finish } from '../../../shared/huntMath';
import { evaluatingParty, type HuntMember, type HuntParty } from '../../../shared/huntParty';
import { buildSheet } from '../../../shared/huntSheet';
import { huntTablesIn } from '../huntTables';

/*
 * The simulator's figures are MMUD Explorer's, and the planner page held them
 * against play for a week before the client took them. This holds the client
 * to the planner: the shipped Paradigm tables, three of its saved characters,
 * and what the planner's own simulator gave for every lair and loop.
 */
interface Fixture {
  lw: Record<string, number>;
  loops: HuntLoop[];
  cases: Array<{
    id: string;
    rounds: number;
    members: Array<{ name: string; char: unknown; gear: unknown }>;
    lairs: Record<string, number>;
    loops: number[];
  }>;
}

const fixture = JSON.parse(
  fs.readFileSync(path.join(__dirname, 'hunt-parity.json'), 'utf8')
) as Fixture;
const tables = huntTablesIn(path.resolve('resources/world/paradigm.jsonl.gz'));

describe('the hunting simulator against the planner it came from', () => {
  it('reads the shipped tables', () => {
    expect(tables).not.toBeNull();
    expect(tables?.rules).toBe('gmud');
  });

  for (const saved of fixture.cases) {
    it(`gives the planner's exp an hour for ${saved.id}`, () => {
      if (tables === null) throw new Error('the shipped Paradigm world has no hunt tables');
      const D: HuntData = {
        ...tables,
        // The lair groups alone: the planner had no row for a room's own monster (`huntResidents.test.ts`).
        lairs: tables.lairs
          .filter(isLairGroup)
          .map((lair) => ({ ...lair, lw: fixture.lw[lair.g] ?? 0 })),
        loops: fixture.loops
      };
      const members = saved.members.map((member): HuntMember => {
        const char = readHuntCharacter(member.char);
        const sheet = buildSheet(D, char, readHuntGear(member.gear));
        const opts = optsFor(D, char, sheet, { rounds: saved.rounds });
        return { name: member.name, char, sheet, opts, cache: new Map() };
      });
      const [lead, ...mates] = members;
      if (lead === undefined) throw new Error(`${saved.id} has no members`);
      const party: HuntParty = [lead, ...mates];
      const priced =
        mates.length > 0
          ? finish(evaluatingParty(D, party))
          : evaluate(D, lead.char, readHuntGear(saved.members[0]?.gear), { rounds: saved.rounds });

      const by = new Map<string, HuntPricedLair>();
      for (const lair of priced.lairs) by.set(lair.lair.g, lair);
      expect(by.size).toBe(Object.keys(saved.lairs).length);
      for (const [g, exp] of Object.entries(saved.lairs)) {
        expect(by.get(g)?.expPerHour, g).toBeCloseTo(exp, 6);
      }

      const lairOf = new Map(D.lairs.map((lair) => [lair.g, lair]));
      const loops = D.loops.map((loop) =>
        loopResult(D, priced.sheet, loop, by, (g) => lairOf.get(g))
      );
      loops.forEach((loop, i) => {
        expect(loop.expPerHour, D.loops[i]?.file).toBeCloseTo(saved.loops[i] ?? NaN, 6);
      });
    });
  }
});

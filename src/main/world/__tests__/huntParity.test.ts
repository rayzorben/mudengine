import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { SLOTS, readHuntCharacter, readHuntGear, wearing } from '../../../shared/huntCharacter';
import { isLairGroup, type HuntData, type HuntLoop } from '../../../shared/huntData';
import { candidates, lairScore } from '../../../shared/huntGear';
import { evaluate, lairResult } from '../../../shared/huntLair';
import { loopResult, type HuntPricedLair } from '../../../shared/huntLoop';
import { finish } from '../../../shared/huntMath';
import {
  evaluatingParty,
  memberOf,
  type HuntMember,
  type HuntMemberSpec,
  type HuntParty
} from '../../../shared/huntParty';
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
        return memberOf(
          D,
          { name: member.name, char, gear: readHuntGear(member.gear) },
          saved.rounds
        );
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

  /*
   * A gear search spares a set its slow part where the set cannot beat the best, and shares simulated
   * monsters between sets. Neither may move a figure the search goes by.
   */
  for (const world of ['paradigm', 'majormud']) {
    for (const saved of fixture.cases) {
      it(`scores ${saved.id}'s gear on ${world} the same with the search's shortcuts`, () => {
        const shipped = huntTablesIn(path.resolve(`resources/world/${world}.jsonl.gz`));
        if (shipped === null) throw new Error(`the shipped ${world} world has no hunt tables`);
        const D: HuntData = {
          ...shipped,
          lairs: shipped.lairs.map((lair) => ({ ...lair, lw: 0 })),
          loops: []
        };
        const [lead, ...mates] = saved.members.map((member): HuntMemberSpec => ({
          name: member.name,
          char: readHuntCharacter(member.char),
          gear: readHuntGear(member.gear)
        }));
        if (lead === undefined) throw new Error(`${saved.id} has no members`);
        const bySlot = candidates(D, lead.char, new Set(), { noLimited: false });
        const gears = SLOTS.flatMap((slot) =>
          bySlot[slot.id].slice(0, 2).map((it) => wearing(lead.gear, slot.id, it.n, it))
        );
        // Lairs refused as deadly beside a spread of the rest: the risk is what the shortcut skips.
        const self = memberOf(D, lead, 100);
        const deadly = D.lairs.filter(
          (lair) => lairResult(D, self.sheet, lair, self.opts, self.cache)?.reason === 'deadly'
        );
        expect(deadly.length).toBeGreaterThan(0);
        const some = [...D.lairs.filter((_, i) => i % 97 === 0), ...deadly.slice(0, 4)];
        let beaten = 0;
        let refused = 0;
        for (const lair of some) {
          const shared = lairScore(D, [lead, ...mates], lair, 100);
          const over = lairScore(D, [lead, ...mates], lair, 100)(lead.gear) * 1.0005;
          for (const gear of gears) {
            const exact = lairScore(D, [lead, ...mates], lair, 100)(gear);
            const answered = shared(gear, over);
            if (exact > over) {
              beaten++;
              expect(answered, lair.g).toBe(exact);
            } else {
              refused++;
              expect(answered, lair.g).toBeLessThanOrEqual(over);
            }
            expect(shared(gear), lair.g).toBe(exact);
          }
        }
        expect(beaten).toBeGreaterThan(0);
        expect(refused).toBeGreaterThan(0);
      });
    }
  }
});

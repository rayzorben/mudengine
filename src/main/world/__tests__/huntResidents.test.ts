import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { describe, expect, it } from 'vitest';

import { readHuntCharacter, readHuntGear } from '../../../shared/huntCharacter';
import { index, isLairGroup } from '../../../shared/huntData';
import { evaluate } from '../../../shared/huntLair';
import { REALM_FORMAT } from '../buildRealm';
import { huntDataOf, NO_HUNT_EXTRA } from '../huntLoops';
import { HUNT_FORMAT, huntTablesIn } from '../huntTables';
import { headerOf } from '../realmHeader';

/*
 * A room's own monster as a hunting ground (format 88), over the shipped
 * Paradigm world and one of the parity cases (`hunt-parity.json`). The lair
 * groups' figures are `huntParity.test.ts`'s; these are the rows after them.
 */
const file = path.resolve('resources/world/paradigm.jsonl.gz');
const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, 'hunt-parity.json'), 'utf8')) as {
  cases: Array<{ id: string; rounds: number; members: Array<{ char: unknown; gear: unknown }> }>;
};

describe("a room's own monster in the shipped hunt tables", () => {
  const tables = huntTablesIn(file);
  if (tables === null) throw new Error('the shipped Paradigm world has no hunt tables');
  const D = huntDataOf(tables, [], NO_HUNT_EXTRA);
  const residents = D.lairs.filter((lair) => lair.via === 'resident');

  it('is read at the format the tables last changed at', () => {
    const text = zlib.gunzipSync(fs.readFileSync(file)).toString('utf8');
    expect(headerOf(text.slice(0, text.indexOf('\n')))?.v).toBe(REALM_FORMAT);
    expect(REALM_FORMAT).toBeGreaterThanOrEqual(HUNT_FORMAT);
  });

  it('has the fallen angel of the Negative Power Plane, on its own clock of an hour', () => {
    const place = D.lairs.find((lair) => lair.g === 'npc-8-1040');
    expect(place).toMatchObject({
      via: 'resident',
      name: 'Negative Power Plane',
      names: ['Negative Power Plane'],
      n: 1,
      delay: 60,
      walk: 0,
      lw: 0,
      maxes: [[1, 1]],
      delays: [[60, 1]],
      rs: ['8/1040'],
      near: []
    });
    expect(place?.mobs.map((n) => index(D).mob.get(n)?.name)).toEqual(['fallen angel']);
  });

  it('lists them after every lair place, each a monster the tables hold, and no lair place near one', () => {
    expect(residents.length).toBeGreaterThan(300);
    const first = D.lairs.findIndex((lair) => !isLairGroup(lair));
    expect(D.lairs.slice(first).every((lair) => lair.via === 'resident')).toBe(true);
    expect(residents.every((lair) => lair.mobs.every((n) => index(D).mob.has(n)))).toBe(true);
    const places = first;
    for (const lair of D.lairs.slice(0, first)) {
      expect(lair.near.every(([at]) => at < places)).toBe(true);
    }
  });

  it('prices each for festus-solo, the fallen angel above nothing', () => {
    const saved = fixture.cases.find((one) => one.id === 'festus-solo');
    const member = saved?.members[0];
    if (saved === undefined || member === undefined) throw new Error('no festus-solo case');
    const priced = evaluate(
      D,
      readHuntCharacter(member.char),
      readHuntGear(member.gear),
      { rounds: saved.rounds },
      (lair) => lair.via === 'resident'
    );
    expect(priced.lairs).toHaveLength(residents.length);
    expect(priced.lairs.every((one) => Number.isFinite(one.expPerHour))).toBe(true);
    const angel = priced.lairs.find((one) => one.lair.g === 'npc-8-1040');
    expect(angel?.expPerHour).toBeGreaterThan(0);
    // One room on an hour's clock is at most one kill an hour, and a little over for the half minute's credit.
    expect(angel !== undefined && 'supply' in angel ? angel.supply : null).toBeCloseTo(1, 1);
  });
});

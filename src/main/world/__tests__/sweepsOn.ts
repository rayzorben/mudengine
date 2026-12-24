import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';

import { buildRealm } from '../buildRealm';
import { openRealm } from '../RealmSource';
import { WorldGraph } from '../WorldGraph';

/**
 * The engine's breadth-first sweep (`navigation/sweep.ts`) on the two world
 * databases in `mdb/`, against answers measured before it replaced the
 * searches written by hand in `withinSteps` and `WorldGraph.searchMobRow`
 * (2026-11-03). Each figure is a digest of every answer over a fixed sample of
 * rooms, so a change in any one of them fails. Skips where an archive is
 * absent. The timed-passage sweep (`corridorFrom`) finds the two dives into
 * the Muddy Underwater Passage in both, once `drowning`'s `DamageNoMR 0` is
 * read as its 5–20 roll (2026-11-03). A traveller whose bar is unread finds a
 * room command's one-off hit a wall (`Router.hitCost`), so 10 of the 1,704
 * sampled sweeps reach fewer rooms: 196 between them, behind the pyramid pits,
 * the flaming portals, a tentacle hole and the roof at 8/758 (2026-11-03).
 * A room's wanderers name a row as its lair does (2026-11-18), so a row found
 * `nearest` in such a room is `here`; the sample resolves as many as before.
 * `go alley` at Rhudaur's Massive Doors 2/2519 is the east exit's alone
 * (`roomColumns.ts`, 2026-12-01), so on pmud the sweeps from 2/170 and 2/2570
 * reach the west alley's rooms later or not within twelve moves.
 * The Great Pyramid's door floor is crossed by the doors its own spell opens
 * (format 92, 2026-12-11), so on gmud the sweep from 12/2031 reaches 43 rooms
 * where it reached 8; no other sampled sweep moved.
 * The fourth floor's `arch fail` exits are draws (format 95, 2026-12-18), which
 * a sweep does not walk, so with no traveller the sweep from 12/2031 on gmud
 * reaches 270 rooms where it reached 285, and from 12/2056 on pmud 80 where
 * it reached 119; no other sampled sweep moved.
 * A room's own spell that wounds, or a landing a carried item stops, is no way
 * (`spellWays`, 2026-12-24): 18 of gmud's 840 sweeps and 33 of pmud's 864
 * reach fewer rooms, around the ice cavern, the White Forest, Crystal Lake and
 * the desert's drop into the Limestone Caverns, and none reaches one more.
 */
const MEASURED = {
  gmud: {
    within: '50385021e9898024',
    rows: { asked: 1638, resolved: 388, digest: '6d468d89b3de62ce' }
  },
  pmud: {
    within: '09b0fb6cc0a298e0',
    rows: { asked: 1832, resolved: 451, digest: '7d908ffaeb9b678a' }
  }
} as const;

const roomsOf = (world: WorldGraph): string[] =>
  [...world.everyRoom()].map((room) => `${room.map}/${room.room}`);

/**
 * The sweeps on one archive, a file per archive (`sweeps.<name>.realm.test.ts`):
 * vitest runs the tests in a file in turn, and the two archives in one file
 * were 90 of CI's 133 seconds of realm tests (2026-12-15).
 */
export function sweepsOn(name: keyof typeof MEASURED): void {
  const archive = `mdb/${name}.zip`;
  const worlds = new Map<string, WorldGraph>();
  let dir = '';

  beforeAll(() => {
    if (!fs.existsSync(archive)) return;
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-sweeps-'));
    const source = openRealm(path.resolve(archive));
    try {
      const built = buildRealm(source, '2026-11-03');
      const file = path.join(dir, `${name}.jsonl.gz`);
      fs.writeFileSync(
        file,
        zlib.gzipSync([JSON.stringify(built.header), ...built.lines].join('\n') + '\n')
      );
      worlds.set(name, WorldGraph.load(file));
    } finally {
      source.close();
    }
  }, 240_000);

  afterAll(() => {
    if (dir !== '') fs.rmSync(dir, { recursive: true, force: true });
  });

  (fs.existsSync(archive) ? describe : describe.skip)(`the sweeps on ${name}`, () => {
    const measured = MEASURED[name];

    it('reaches the same rooms within twelve moves, for nobody and for two travellers', () => {
      const world = worlds.get(name)!;
      const hash = crypto.createHash('sha256');
      for (const at of roomsOf(world).filter((_, i) => i % 200 === 0)) {
        for (const traveller of [undefined, {}, { level: 5 }]) {
          const got = world.withinSteps(at, 12, traveller);
          hash.update(`${at}|${JSON.stringify([...got].sort())}\n`);
        }
      }
      expect(hash.digest('hex').slice(0, 16)).toBe(measured.within);
    });

    it('puts the two oasis dives and the Icy Lake under holding breath, and nothing else', () => {
      const world = worlds.get(name)!;
      const passages = roomsOf(world).flatMap((at) =>
        world.portalsFrom(at).flatMap((way) => {
          const corridor = way.requirement.corridor;
          return corridor === undefined ? [] : [{ at, to: `${way.map}/${way.room}`, ...corridor }];
        })
      );
      const stoppers = [expect.objectContaining({ id: 929, name: 'gnomish fish-helm' })];
      if (name === 'pmud') stoppers.push(expect.objectContaining({ name: 'coral fetish' }));
      const breath = { spell: 512, name: 'holding breath', ends: true, ticks: 25, stoppers };
      const dive = { ...breath, rooms: 11, then: 'drowning' };
      expect(passages).toEqual([
        { at: '12/73', to: '12/121', ...dive },
        { at: '12/118', to: '12/131', ...dive }
      ]);
      // The lake's way down casts it itself (6/1138): 70 rooms of water and the cave.
      const casting = [...world.everyRoom()].flatMap((room) =>
        room.exits.flatMap(({ requirement, map, room: to }) =>
          requirement?.corridor === undefined
            ? []
            : [{ at: `${room.map}/${room.room}`, to: `${map}/${to}`, ...requirement.corridor }]
        )
      );
      expect(casting).toEqual([
        { at: '6/1138', to: '6/1139', ...breath, rooms: 1, then: 'drowning' }
      ]);
      const under = roomsOf(world).filter((at) => world.spellOver(at) !== null);
      expect(under.sort()).toEqual(
        [
          ...Array.from({ length: 11 }, (_, index) => `12/${121 + index}`),
          ...Array.from({ length: 71 }, (_, index) => `6/${1139 + index}`)
        ].sort()
      );
      // The way through costs its eleven rooms on top of the steps.
      const route = world.route('12/73', '12/118', {});
      expect(route.blocked).toBe(false);
      expect(route.hazards).toContainEqual(
        expect.objectContaining({ spell: 'holding breath', corridor: expect.anything() })
      );
    });

    it('resolves a shared monster name to the same row from the same rooms', () => {
      const world = worlds.get(name)!;
      const names = world
        .mobNames()
        .filter((mob) => (world.mobAsPrinted(mob)?.ids?.length ?? 0) >= 2);
      const answers: string[] = [];
      let asked = 0;
      for (const mob of names) {
        for (const at of roomsOf(world).filter((_, i) => i % 8000 === 0)) {
          asked += 1;
          const choice = world.resolveMobRow(mob, at);
          if (choice !== null) answers.push(`${mob}@${at}=${JSON.stringify(choice)}`);
        }
      }
      const digest = crypto.createHash('sha256').update(answers.sort().join('\n')).digest('hex');
      expect({ asked, resolved: answers.length, digest: digest.slice(0, 16) }).toEqual(
        measured.rows
      );
    }, 60_000);
  });
}

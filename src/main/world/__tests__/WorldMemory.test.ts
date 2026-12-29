import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { t } from '../../app/i18n';
import { MEMORY_REPAIRS } from '../memoryRepairs';
import { WorldMemory } from '../WorldMemory';
import type { Discovery } from '../../../shared/memory';

let dir = '';
let file = '';

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-memory-'));
  file = path.join(dir, 'memory', 'vaelor.json');
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

/** What a load says once it has copied a damaged file aside. */
const kept = (): string =>
  t('notices.world.records.keptAside', {
    fileName: path.basename(file),
    backup: `${path.basename(file)}.bak`
  });

const discovery = (over: Partial<Discovery> = {}): Discovery => ({
  reason: 'unknown-exit',
  from: '1/10',
  fromName: 'Cliff Top',
  command: 'jump cliff',
  to: '1/12',
  name: 'Narrow Ledge',
  exits: ['u'],
  at: 1_700_000_000_000,
  ...over
});

describe('what a character remembers about its realm', () => {
  it('keeps a discovery and writes it where it was told to', () => {
    const memory = new WorldMemory(file, 'test-realm');
    expect(memory.learn(discovery())).not.toBeNull();
    memory.close();

    expect(fs.existsSync(file)).toBe(true);
    const written = JSON.parse(fs.readFileSync(file, 'utf8'));
    expect(written).toMatchObject({ version: 1, realm: 'test-realm' });
    expect(written.discoveries).toHaveLength(1);
  });

  /*
   * The reason the store de-duplicates rather than the caller: walking a new
   * corridor is something a player does every day, and a record that grew by
   * one entry each time would bury the day it was found.
   */
  it('keeps one copy of the same way out, however often it is walked', () => {
    const memory = new WorldMemory(file, 'test-realm');
    expect(memory.learn(discovery())).not.toBeNull();
    expect(memory.learn(discovery({ at: 1_700_000_009_999 }))).toBeNull();
    expect(memory.all).toHaveLength(1);
    // The *first* sighting is the discovery; a repeat does not restamp it.
    expect(memory.all[0]?.at).toBe(1_700_000_000_000);
  });

  it('treats the same command from a different room as a different way out', () => {
    const memory = new WorldMemory(file, 'test-realm');
    memory.learn(discovery());
    expect(memory.learn(discovery({ from: '1/99' }))).not.toBeNull();
    expect(memory.all).toHaveLength(2);
  });

  it('reads back what a previous session learned', () => {
    const first = new WorldMemory(file, 'test-realm');
    first.learn(discovery());
    first.close();

    const second = new WorldMemory(file, 'test-realm');
    expect(second.all).toHaveLength(1);
    // And still knows it, so the same walk does not announce itself again.
    expect(second.learn(discovery())).toBeNull();
  });

  /*
   * A realm that changes its `database` is a different map: room
   * numbers do not mean the same places, so an edge learned against one realm
   * is not merely stale against another, it is wrong.
   */
  it('ignores a record learned against a different realm', () => {
    const first = new WorldMemory(file, 'shipped-realm');
    first.learn(discovery());
    first.close();

    expect(new WorldMemory(file, 'somebody-elses-realm').all).toEqual([]);
  });

  /*
   * 2026-12-29: the first exit learned on the second world replaced the file,
   * and everything learned on the first went with it.
   */
  it("keeps each realm's record when a character plays on another and comes back", () => {
    const onFirst = discovery();
    const onSecond = discovery({ from: '2/7', command: 'enter hole' });
    const play = (realm: string, learned: Discovery): readonly Discovery[] => {
      const memory = new WorldMemory(file, realm);
      const before = [...memory.all];
      memory.learn(learned);
      memory.close();
      return before;
    };
    expect(play('paradigm', onFirst)).toEqual([]);
    expect(play('majormud', onSecond)).toEqual([]);
    expect(play('paradigm', onFirst)).toEqual([onFirst]);
    expect(play('majormud', onSecond)).toEqual([onSecond]);

    // The startup rename of an old archive's name can leave two parts for one realm.
    const { others, ...last } = JSON.parse(fs.readFileSync(file, 'utf8'));
    fs.writeFileSync(file, JSON.stringify({ ...last, realm: 'paradigm', others }), 'utf8');
    expect(play('paradigm', onFirst)).toEqual([onSecond, onFirst]);
    expect(play('paradigm', onFirst)).toEqual([onSecond, onFirst]);
  });

  it('drops a damaged part for another realm alone, keeping the file aside', () => {
    const memory = new WorldMemory(file, 'test-realm');
    memory.learn(discovery());
    memory.close();
    const whole = JSON.parse(fs.readFileSync(file, 'utf8'));
    fs.writeFileSync(file, JSON.stringify({ ...whole, others: [{ realm: 7 }] }), 'utf8');
    expect(new WorldMemory(file, 'test-realm').all).toEqual([discovery()]);
    expect(fs.existsSync(`${file}.bak`)).toBe(true);
  });

  it('keeps a record it cannot read rather than overwriting it', () => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, 'this is not json', 'utf8');

    const problems: string[] = [];
    const memory = new WorldMemory(file, 'test-realm', (message) => problems.push(message));
    expect(memory.all).toEqual([]);
    expect(problems).toEqual([expect.any(String), kept()]);
    // Untouched: it is the only copy of what this character learned, and a
    // parse failure is not permission to throw it away.
    expect(fs.readFileSync(file, 'utf8')).toBe('this is not json');
  });

  it('keeps a second damaged record beside the first copy, never over it', () => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(`${file}.bak`, 'the first', 'utf8');
    fs.writeFileSync(file, 'the second', 'utf8');
    const memory = new WorldMemory(file, 'test-realm', () => undefined);
    memory.learn(discovery());
    memory.close();
    expect(fs.readFileSync(`${file}.bak`, 'utf8')).toBe('the first');
    expect(fs.readFileSync(`${file}.2.bak`, 'utf8')).toBe('the second');
  });

  it('copies the same damaged record aside once, however often it is loaded', () => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, 'this is not json', 'utf8');
    const problems: string[] = [];
    new WorldMemory(file, 'test-realm', (m) => problems.push(m)).close();
    new WorldMemory(file, 'test-realm', (m) => problems.push(m)).close();
    expect(fs.readFileSync(`${file}.bak`, 'utf8')).toBe('this is not json');
    expect(fs.existsSync(`${file}.2.bak`)).toBe(false);
    expect(problems.filter((m) => m === kept())).toHaveLength(2);
  });

  // Root ignores the folder's permissions, so the copy cannot be made to fail that way.
  it.skipIf(process.getuid?.() === 0)(
    'says so, and still loads, when a damaged record cannot be copied aside',
    () => {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, 'this is not json', 'utf8');
      // A directory where the copy would go: the copy fails with something other than "exists".
      fs.mkdirSync(`${file}.bak`);
      fs.chmodSync(path.dirname(file), 0o500);
      const problems: string[] = [];
      try {
        expect(new WorldMemory(file, 'test-realm', (m) => problems.push(m)).all).toEqual([]);
      } finally {
        fs.chmodSync(path.dirname(file), 0o700);
      }
      expect(problems).toHaveLength(2);
      expect(problems[1]).toMatch(
        t('notices.world.records.notKeptAside', {
          fileName: path.basename(file),
          message: 'MESSAGE'
        }).split('MESSAGE')[0]!
      );
    }
  );

  it('keeps a damaged record aside before the next discovery replaces it', () => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const malformed = JSON.stringify({
      version: 1,
      realm: 'test-realm',
      discoveries: [{ from: '1/10' }]
    });
    for (const damaged of ['this is not json', malformed]) {
      fs.rmSync(`${file}.bak`, { force: true });
      fs.writeFileSync(file, damaged, 'utf8');
      const memory = new WorldMemory(file, 'test-realm', () => undefined);
      memory.learn(discovery());
      memory.close();
      expect(fs.readFileSync(`${file}.bak`, 'utf8')).toBe(damaged);
    }
  });

  it('refuses a file that parses but is not a memory file', () => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ version: 99, realm: 1 }), 'utf8');

    const problems: string[] = [];
    expect(new WorldMemory(file, 'test-realm', (m) => problems.push(m)).all).toEqual([]);
    expect(problems).toEqual([expect.any(String), kept()]);
  });

  it('drops a malformed entry rather than trusting the file whole', () => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(
      file,
      JSON.stringify({
        version: 1,
        realm: 'test-realm',
        discoveries: [discovery(), { from: '1/10' }],
        repaired: MEMORY_REPAIRS.map((step) => step.id)
      }),
      'utf8'
    );
    const problems: string[] = [];
    // One bad row makes the file untrustworthy, and half a record read as a
    // whole one is the failure this refuses: `exits` missing is not "no exits".
    expect(new WorldMemory(file, 'test-realm', (m) => problems.push(m)).all).toEqual([]);
    expect(problems).toEqual([expect.any(String), kept()]);
  });

  it('answers what has been found about leaving one room', () => {
    const memory = new WorldMemory(file, 'test-realm');
    memory.learn(discovery());
    memory.learn(discovery({ command: 'climb tree', to: null, reason: 'unknown-room' }));
    memory.learn(discovery({ from: '1/99', command: 'n' }));

    expect(memory.from('1/10').map((entry) => entry.command)).toEqual(['jump cliff', 'climb tree']);
  });

  it('survives being closed twice', () => {
    const memory = new WorldMemory(file, 'test-realm');
    memory.learn(discovery());
    memory.close();
    expect(() => memory.close()).not.toThrow();
  });
});

/*
 * The one edit the record accepts is a player striking an observation out.
 * Nothing automatic can tell a mistyped direction the server accepted from a
 * genuine way through, so the decision is theirs — and it is not final: the
 * next walk down the same way writes it down again, which is the right answer
 * when the player was wrong and the map was not.
 */
describe('forgetting an observation the player says is wrong', () => {
  it('strikes it out, on disk as well as in memory', () => {
    const memory = new WorldMemory(file, 'test-realm');
    memory.learn(discovery());
    memory.learn(discovery({ command: 'ne', to: '1/13', name: 'Ledge Path' }));
    expect(memory.forget('1/10|jump cliff')).toBe(true);
    expect(memory.all.map((entry) => entry.command)).toEqual(['ne']);
    memory.close();

    const again = new WorldMemory(file, 'test-realm');
    expect(again.all.map((entry) => entry.command)).toEqual(['ne']);
  });

  it('says so when there was nothing to strike', () => {
    const memory = new WorldMemory(file, 'test-realm');
    expect(memory.forget('1/10|jump cliff')).toBe(false);
  });

  it('can learn the same way again afterwards', () => {
    const memory = new WorldMemory(file, 'test-realm');
    memory.learn(discovery());
    memory.forget('1/10|jump cliff');
    expect(memory.learn(discovery())).not.toBeNull();
    expect(memory.all).toHaveLength(1);
  });

  /*
   * The regression this file existed without.
   *
   * `isDiscovery` named two of the three reasons — `unknown-stock` was added to
   * the type when shops were first learned from and never to the reader — and
   * the check is whole-file, so one stock row made the client reject its own
   * file entirely and start fresh. The visible symptom was a shop being learned
   * again every session, which reads as a record that is not being *saved*
   * rather than one that cannot be *read*, and the exits learned beside it went
   * silently too.
   *
   * The exit is in this test on purpose: it is the half that was lost without
   * anything saying so.
   */
  it('reads back a stock discovery, and does not discard the file over one', () => {
    const memory = new WorldMemory(file, 'test-realm');
    memory.learn(discovery());
    memory.learn(
      discovery({
        reason: 'unknown-stock',
        from: '1/3302',
        fromName: "Jorah's Plate/Scale",
        command: 'black plate leggings',
        to: null,
        name: 'black plate leggings',
        exits: []
      })
    );
    memory.close();

    const again = new WorldMemory(file, 'test-realm');
    expect(again.all.map((entry) => entry.command)).toEqual(['jump cliff', 'black plate leggings']);
    // And the point of reading it back: it is not learned a second time, which
    // is what was announcing the same three lines every session.
    expect(
      again.learn(
        discovery({
          reason: 'unknown-stock',
          from: '1/3302',
          command: 'black plate leggings',
          to: null,
          name: 'black plate leggings',
          exits: []
        })
      )
    ).toBeNull();
  });

  /*
   * A reason from a *newer* build costs its own row and nothing else — which is
   * deliberately **not** what a malformed row costs (the test above keeps that
   * refusing the whole file). An unnamed reason is intact data this version has
   * no word for; a row missing `exits` is damage. Reading them as one thing is
   * what erased `unknown-stock` characters' whole records.
   */
  it('drops a row whose reason this build does not know, and keeps the rest', () => {
    const memory = new WorldMemory(file, 'test-realm');
    memory.learn(discovery());
    memory.close();

    const held = JSON.parse(fs.readFileSync(file, 'utf8')) as { discoveries: unknown[] };
    held.discoveries.push({ ...discovery(), reason: 'unknown-something-later', command: 'sw' });
    fs.writeFileSync(file, JSON.stringify(held), 'utf8');

    const again = new WorldMemory(file, 'test-realm');
    expect(again.all.map((entry) => entry.command)).toEqual(['jump cliff']);
  });
});

/*
 * Todo 151: a build without the fix wrote found ways from the room it wrongly
 * believed the character stood in, and the file cannot say which. The repair
 * drops every way, once, says how many, keeps a shop's stock, and records
 * that it ran.
 */
describe('the repairs a memory file is given once', () => {
  const writeOld = (): void => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(
      file,
      JSON.stringify({
        version: 1,
        realm: 'test-realm',
        discoveries: [
          discovery({ from: '1/297', command: 'e', to: '1/2140' }),
          discovery({ command: 'climb tree', to: null, reason: 'unknown-room' }),
          discovery({ reason: 'unknown-stock', command: 'rope', to: null })
        ]
      })
    );
  };

  it('forgets every found way, says so, and keeps the stock', () => {
    writeOld();
    const said: string[] = [];
    const memory = new WorldMemory(file, 'test-realm', undefined, (m) => said.push(m));
    expect(memory.all.map((entry) => entry.reason)).toEqual(['unknown-stock']);
    expect(said).toEqual([t('notices.world.memory.foundWaysForgotten.many', { count: 2 })]);
    memory.close();
    const written = JSON.parse(fs.readFileSync(file, 'utf8'));
    expect(written.repaired).toEqual([
      'found-ways-forgotten-2026-10',
      'late-ways-forgotten-2026-12',
      'teleport-ways-forgotten-2026-12'
    ]);
    expect(written.discoveries).toHaveLength(1);

    // Positive control: the step ran, so a way learned after it stays put.
    const later = new WorldMemory(file, 'test-realm');
    expect(later.learn(discovery({ command: 'n' }))).not.toBeNull();
    later.close();
    const again: string[] = [];
    const reread = new WorldMemory(file, 'test-realm', undefined, (m) => again.push(m));
    expect(reread.all.map((entry) => entry.command)).toEqual(['rope', 'n']);
    expect(again).toEqual([]);
  });

  // Festus's file: the first repair had run, then `vlwa` was written as a way.
  it("forgets a spell's word written as a way after the first repair ran", () => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(
      file,
      JSON.stringify({
        version: 1,
        realm: 'test-realm',
        repaired: ['found-ways-forgotten-2026-10'],
        discoveries: [
          discovery({ from: '14/717', command: 'vlwa', to: '14/702' }),
          discovery({ reason: 'unknown-stock', command: 'rope', to: null })
        ]
      })
    );
    const said: string[] = [];
    const memory = new WorldMemory(file, 'test-realm', undefined, (m) => said.push(m));
    expect(memory.all.map((entry) => entry.command)).toEqual(['rope']);
    expect(said).toEqual([t('notices.world.memory.lateWaysForgotten.one', { count: 1 })]);
    memory.close();
  });

  // Rayzor's file on OCI, 2026-12-11: both earlier repairs had run, then a step after a `sys go` was written.
  it('forgets a step after a sys go written as a way after both earlier repairs ran', () => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(
      file,
      JSON.stringify({
        version: 1,
        realm: 'test-realm',
        repaired: ['found-ways-forgotten-2026-10', 'late-ways-forgotten-2026-12'],
        discoveries: [
          discovery({ from: '1/863', command: 'u', to: '1/2150' }),
          discovery({ reason: 'unknown-stock', command: 'rope', to: null })
        ]
      })
    );
    const said: string[] = [];
    const memory = new WorldMemory(file, 'test-realm', undefined, (m) => said.push(m));
    expect(memory.all.map((entry) => entry.command)).toEqual(['rope']);
    expect(said).toEqual([t('notices.world.memory.teleportWaysForgotten.one', { count: 1 })]);
    memory.close();
  });

  it('gives a file written from nothing nothing to repair', () => {
    const memory = new WorldMemory(file, 'test-realm');
    memory.learn(discovery());
    memory.close();
    const said: string[] = [];
    expect(new WorldMemory(file, 'test-realm', undefined, (m) => said.push(m)).all).toHaveLength(1);
    expect(said).toEqual([]);
  });
});

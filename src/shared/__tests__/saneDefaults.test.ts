import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import YAML from 'yaml';
import { describe, expect, it } from 'vitest';

import { DEFAULT_CONFIG, normalizeConfig } from '../config';
import { withLayer } from '../extensions';
import {
  asSaneDefaults,
  asSanePaths,
  chosenWrites,
  saneChanges,
  saneWrites,
  saneWritesGained,
  type SaneNode
} from '../saneDefaults';
import { valueAt } from '../values';

const SHIPPED = DEFAULT_CONFIG.automation;

function tree(raw: unknown): readonly SaneNode[] {
  const read = asSaneDefaults(raw, SHIPPED);
  if (!read.ok) throw new Error(read.faults.join('; '));
  return read.nodes;
}

const valueOf = (
  nodes: readonly SaneNode[],
  race: string,
  className: string,
  level: number,
  at: string
) => saneWrites(nodes, { race, className, level })?.find(([p]) => p.join('.') === at)?.[1];

describe('the order nodes apply in', () => {
  const nodes = tree([
    // Deliberately out of order: where a node sits decides nothing.
    { when: { race: 'Kang', class: 'Ninja' }, set: { 'health.restBelow': 0.4 } },
    {
      when: { class: ['Ninja', 'Thief'] },
      set: { 'health.restBelow': 0.3, 'movement.sneak': true }
    },
    { when: { level: 10 }, set: { 'health.restTo': 0.9 } },
    {
      when: { race: 'Kang' },
      set: { 'health.restBelow': 0.2, 'movement.walkWhilePoisoned': true }
    },
    { set: { 'health.restBelow': 0.1, 'health.restTo': 0.8, 'movement.sneak': false } },
    { when: { class: 'Thief', level: 20 }, set: { 'health.restBelow': 0.35 } }
  ]);

  it('is everyone, race, class, then race and class', () => {
    expect(valueOf(nodes, 'Human', 'Warrior', 1, 'health.restBelow')).toBe(0.1);
    expect(valueOf(nodes, 'Kang', 'Warrior', 1, 'health.restBelow')).toBe(0.2);
    expect(valueOf(nodes, 'Human', 'Ninja', 1, 'health.restBelow')).toBe(0.3);
    expect(valueOf(nodes, 'Kang', 'Ninja', 1, 'health.restBelow')).toBe(0.4);
  });

  it('gives a level node from its level up, the higher level winning', () => {
    expect(valueOf(nodes, 'Human', 'Warrior', 9, 'health.restTo')).toBe(0.8);
    expect(valueOf(nodes, 'Human', 'Warrior', 10, 'health.restTo')).toBe(0.9);
    expect(valueOf(nodes, 'Human', 'Thief', 19, 'health.restBelow')).toBe(0.3);
    expect(valueOf(nodes, 'Human', 'Thief', 45, 'health.restBelow')).toBe(0.35);
  });

  it('reads a name as the realm prints it, whatever its case', () => {
    expect(valueOf(nodes, 'KANG', ' ninja ', 1, 'health.restBelow')).toBe(0.4);
  });

  it('gives nothing while the race, class or level is unknown', () => {
    expect(saneWrites(nodes, { race: null, className: 'Ninja', level: 1 })).toBeNull();
    expect(saneWrites(nodes, { race: 'Kang', className: null, level: 1 })).toBeNull();
    expect(saneWrites(nodes, { race: 'Kang', className: 'Ninja', level: null })).toBeNull();
  });

  it('names what a level brings, and nothing where it brings nothing', () => {
    const thief = { race: 'Human', className: 'Thief', level: 20 };
    expect(saneWritesGained(nodes, thief, 19).map(([p]) => p.join('.'))).toEqual([
      'health.restBelow'
    ]);
    expect(saneWritesGained(nodes, { ...thief, level: 19 }, 18)).toEqual([]);
    expect(saneWritesGained(nodes, { ...thief, race: null }, 19)).toEqual([]);
  });

  it('lists only the settings that would change, and keeps the ones chosen', () => {
    const writes = saneWrites(nodes, { race: 'Kang', className: 'Warrior', level: 1 })!;
    const own = withLayer(SHIPPED, [[['health', 'restBelow'], 0.2]]);
    const changes = saneChanges(own, writes);
    expect(changes.map((c) => c.path)).not.toContain('health.restBelow');
    expect(changes).toContainEqual({
      path: 'movement.walkWhilePoisoned',
      now: false,
      proposed: true
    });
    expect(chosenWrites(writes, ['movement.walkWhilePoisoned', 'not.a.path'])).toEqual([
      [['movement', 'walkWhilePoisoned'], true]
    ]);
  });
});

describe('the paths a window keeps', () => {
  it('is a list of names, or nothing', () => {
    expect(asSanePaths(['health.restBelow'])).toEqual(['health.restBelow']);
    expect(asSanePaths([])).toEqual([]);
    expect(asSanePaths(['health.restBelow', 3])).toBeNull();
    expect(asSanePaths('health.restBelow')).toBeNull();
    expect(asSanePaths(undefined)).toBeNull();
  });
});

describe('a tree that is refused', () => {
  const faults = (raw: unknown): string[] => {
    const read = asSaneDefaults(raw, SHIPPED);
    return read.ok ? [] : read.faults;
  };

  it('names a path the client has no setting for', () => {
    expect(faults([{ set: { 'combat.invented': 1 } }])).toEqual([
      'node 1: combat.invented is not a setting'
    ]);
  });

  it('names a value of the wrong kind', () => {
    expect(faults([{ set: { 'movement.sneak': 'yes' } }])[0]).toContain('movement.sneak');
    expect(faults([{ set: { 'loot.coinKinds': 'gold' } }])[0]).toContain('loot.coinKinds');
  });

  it('names two nodes that would both be last for one character', () => {
    const tied = faults([
      { when: { class: ['Mage', 'Druid'], level: 5 }, set: { 'health.restBelow': 0.5 } },
      { when: { class: 'Mage', level: 5 }, set: { 'health.restBelow': 0.6 } }
    ]);
    expect(tied).toEqual(['nodes 1 and 2 both set health.restBelow for the same character']);
    // Positive control: the same pair agrees, or sits at another level, and is taken.
    expect(
      faults([
        { when: { class: ['Mage', 'Druid'], level: 5 }, set: { 'health.restBelow': 0.5 } },
        { when: { class: 'Mage', level: 10 }, set: { 'health.restBelow': 0.6 } }
      ])
    ).toEqual([]);
  });

  it('refuses a file that is not a list, a node with no set, and a level that is no number', () => {
    expect(faults({})).toHaveLength(1);
    expect(faults([{ when: { class: 'Mage' } }])).toEqual(['node 1 has no "set"']);
    expect(faults([{ when: { level: 'ten' }, set: {} }])).toEqual([
      'node 1: "level" is not a whole number'
    ]);
  });
});

describe('the shipped tree', () => {
  const nodes = tree(
    YAML.parse(fs.readFileSync(path.resolve('resources/config/sane-defaults.yaml'), 'utf8'))
  );
  const LEVELS = [1, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 75];

  for (const realm of ['paradigm', 'majormud']) {
    const head = JSON.parse(
      zlib
        .gunzipSync(fs.readFileSync(path.resolve(`resources/world/${realm}.jsonl.gz`)))
        .toString('utf8')
        .split('\n', 1)[0]!
    ) as { races: Array<{ n: string }>; classes: Array<{ n: string }> };
    const races = head.races.map((r) => r.n);
    const classes = head.classes.map((c) => c.n);

    it(`names only races and classes ${realm} has`, () => {
      const names = new Set([...races, ...classes].map((n) => n.toLowerCase()));
      for (const node of nodes)
        for (const n of [...node.races, ...node.classes]) expect(names).toContain(n);
    });

    it(`gives every ${realm} race and class the same settings at every level, each one the client keeps`, () => {
      const paths = saneWrites(nodes, { race: 'Human', className: 'Warrior', level: 1 })!.map(
        ([p]) => p.join('.')
      );
      expect(paths.length).toBeGreaterThan(40);
      for (const race of races)
        for (const className of classes)
          for (const level of LEVELS) {
            const writes = saneWrites(nodes, { race, className, level })!;
            expect(writes.map(([p]) => p.join('.')).sort()).toEqual([...paths].sort());
            const laid = withLayer(SHIPPED, writes);
            const kept = normalizeConfig({ automation: laid }).automation;
            for (const [at, value] of writes)
              expect(valueAt(kept, at), at.join('.')).toEqual(value);
            // The run comes before the hangup for everyone (the user, 2026-11-28).
            expect(laid.safety.retreat.belowHealth).toBeGreaterThan(laid.safety.hangUp.belowHealth);
          }
    });
  }

  it('sneaks from level 40 with stealth from the race or the class, and from level 1 with both', () => {
    const sneaks = (race: string, className: string, level: number) =>
      valueOf(nodes, race, className, level, 'movement.sneak');
    expect(sneaks('Human', 'Warrior', 50)).toBe(false);
    expect(sneaks('Nekojin', 'Warrior', 39)).toBe(false);
    expect(sneaks('Nekojin', 'Warrior', 40)).toBe(true);
    expect(sneaks('Human', 'Thief', 39)).toBe(false);
    expect(sneaks('Human', 'Thief', 40)).toBe(true);
    expect(sneaks('Nekojin', 'Ninja', 1)).toBe(true);
  });

  it('hangs up below a quarter of health for everyone', () => {
    expect(valueOf(nodes, 'Human', 'Warrior', 1, 'safety.hangUp.enabled')).toBe(true);
    expect(valueOf(nodes, 'Human', 'Warrior', 1, 'safety.hangUp.belowHealth')).toBe(0.25);
  });
});

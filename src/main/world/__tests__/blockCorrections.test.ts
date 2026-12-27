import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  BLOCK_CORRECTIONS_FILE,
  completeBlocks,
  parseBlockCorrections,
  withMissingBlocks
} from '../blockCorrections';
import type { RealmSource, RealmTable } from '../RealmSource';
import { WorldGraph } from '../WorldGraph';

const SHIPPED = path.resolve(__dirname, '../../../../resources/world');
const corrections = parseBlockCorrections(
  fs.readFileSync(path.join(SHIPPED, BLOCK_CORRECTIONS_FILE), 'utf8')
);

const blocks = (rows: Record<string, unknown>[]): RealmTable => ({
  name: 'TBInfo',
  columns: ['Number', 'LinkTo', 'Action'],
  rows
});
/* Paradigm's desert spell 683, whose damage block 2654 the export leaves out. */
const CALLER = { Number: 2653, LinkTo: 0, Action: 'failspell 711 2654:random 2655\r\n\u0000' };

describe('block corrections', () => {
  it('adds the missing block where the one naming it reads the same', () => {
    const { rows } = completeBlocks(blocks([CALLER]), corrections);
    expect(rows).toEqual([
      CALLER,
      {
        Number: 2654,
        LinkTo: 0,
        Action: 'failitem 1180:cast 712:random 2655\ncheckitem 1180:random 2655'
      }
    ]);
  });

  it('leaves a table that holds the block, or whose caller reads otherwise', () => {
    const held = blocks([CALLER, { Number: 2654, LinkTo: 0, Action: 'text hello' }]);
    const other = blocks([{ ...CALLER, Action: 'checkspell 711 2654:random 2655' }]);
    expect(completeBlocks(held, corrections)).toBe(held);
    expect(completeBlocks(other, corrections)).toBe(other);
  });

  it('completes the TBInfo table of a source and passes every other table through', () => {
    const monsters: RealmTable = { name: 'Monsters', columns: ['Number'], rows: [{ Number: 1 }] };
    const inner: RealmSource = {
      path: 'pmud.mdb',
      kind: 'mdb',
      tableNames: () => ['TBInfo', 'Monsters'],
      table: (name) =>
        name === 'TBInfo' ? blocks([CALLER]) : name === 'Monsters' ? monsters : null,
      close: () => undefined
    };
    const source = withMissingBlocks(inner, corrections);
    expect(source.table('TBInfo')?.rows).toHaveLength(2);
    expect(source.table('Monsters')).toBe(monsters);
    expect(source.table('Shops')).toBeNull();
  });

  it('gives both shipped worlds the same desert heat', () => {
    for (const world of ['paradigm', 'majormud']) {
      const graph = WorldGraph.load(path.join(SHIPPED, `${world}.jsonl.gz`));
      for (const room of ['12/1047', '12/985'] as const) {
        const hazard = graph.hazardOf(graph.byId(room)!, { level: 41 });
        expect(hazard?.damage).toBe(13);
        expect(hazard?.reach?.damage).toEqual([{ fails: [1180], wards: [711] }]);
      }
    }
  });
});

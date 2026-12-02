import { describe, expect, it } from 'vitest';

import { asMobRule, rowBeneath, type MobRule, type MonsterRuleRows } from '../mobRules';

const row = (treat: MobRule['treat']): MobRule => ({ mob: 'orc', treat }) as MobRule;
const NONE: MonsterRuleRows = { megamud: null, global: null, realm: null, character: null };

describe("the row beneath a list's own", () => {
  it('is the narrowest broader list that names the monster', () => {
    const rows = { ...NONE, megamud: row('low'), global: row('high'), realm: row('never') };
    expect(rowBeneath(rows, 'character')).toEqual({ row: row('never'), source: 'realm' });
    expect(rowBeneath(rows, 'realm')).toEqual({ row: row('high'), source: 'global' });
    expect(rowBeneath(rows, 'global')).toEqual({ row: row('low'), source: 'megamud' });
  });

  it('skips a list with no row, and is null where none names it', () => {
    expect(rowBeneath({ ...NONE, megamud: row('low') }, 'character')).toEqual({
      row: row('low'),
      source: 'megamud'
    });
    // A list is never beneath itself or a broader one.
    expect(
      rowBeneath({ ...NONE, character: row('first'), realm: row('last') }, 'realm')
    ).toBeNull();
    expect(rowBeneath(NONE, 'character')).toBeNull();
  });
});

describe('one row off the wire', () => {
  it('is read as a list reads its rows', () => {
    expect(asMobRule({ mob: 'The Orc', treat: 'first', noBackstab: true })).toEqual({
      mob: 'orc',
      treat: 'first',
      noBackstab: true
    });
    // A stance keeps nothing of how a monster is fought.
    expect(asMobRule({ mob: 'orc', treat: 'never', noBackstab: true })).toEqual({
      mob: 'orc',
      treat: 'never'
    });
  });

  it('is null for a row naming no monster or no treatment the table knows', () => {
    expect(asMobRule({ mob: '', treat: 'first' })).toBeNull();
    expect(asMobRule({ mob: 'orc', treat: 'sometimes' })).toBeNull();
    expect(asMobRule('orc')).toBeNull();
  });
});

import { describe, expect, it } from 'vitest';
import path from 'node:path';

import { readHuntCharacter } from '../../../shared/huntCharacter';
import { characterFromFacts, type HuntSheetFacts } from '../../../shared/huntFacts';
import { rankWeapons, weaponSwings } from '../../../shared/weaponSwings';
import { huntDataOf, NO_HUNT_EXTRA } from '../huntLoops';
import { huntTablesRead } from '../huntTables';

const tables = huntTablesRead(path.resolve('resources/world/paradigm.jsonl.gz')).tables;
if (tables === null) throw new Error('the shipped Paradigm world has no hunt tables');
const data = huntDataOf(tables, [], NO_HUNT_EXTRA);

const numberOf = (name: string): number => {
  const item = data.items.find((one) => one.name === name && one.t === 1);
  if (item === undefined) throw new Error(`no ${name}`);
  return item.n;
};

const worn = [
  ...['hard leather helm', 'iron earrings', 'golden amulet', 'greatcloak'],
  ...['studded leather tunic', 'spiked leather gauntlets', 'amethyst ring', 'silver ring'],
  ...['leather belt', 'rigid leather pants', 'spiked leather boots', 'red rose', 'witchwood spear']
];

/** Yin, a level 10 Halfling Ranger, as `stat`, `i` and `st a` printed him (OCI, 2026-12-31 19:27). */
const YIN: HuntSheetFacts = {
  ...{ name: 'Yin', level: 10, className: 'Ranger', raceName: 'Halfling' },
  stats: { str: 60, agi: 88, int: 35, wil: 40, hea: 60, chm: 42 },
  ...{ maxHits: 115, maxMana: 26, ac: 38, dr: 3, magicRes: 43, spellcasting: 51 },
  ...{ encumbrance: 1739, encumbranceMax: 3312, prev: 0, dodge: 23, manaRegen: 2 },
  attack: { accuracy: 87, min: 6, max: 23, quick: 0, crits: 2 },
  ...{ smashRow: false, backstabRow: true, martial: [null, null, null] },
  items: [
    ...worn.map((name) => ({ name, count: 1, worn: true })),
    { name: 'club', count: 1, worn: false }
  ]
};

const played = (facts: HuntSheetFacts) => {
  const { char, gear, found, missing } = characterFromFacts(
    data,
    readHuntCharacter(null),
    {},
    facts
  );
  return { data, self: { name: 'Yin', char, gear, found, missing } };
};

describe('what each weapon does with each attack', () => {
  const spear = numberOf('witchwood spear');

  /*
   * His own `st a`: Attack 2.755 swings, 42 a round; Bash 1.378 and 63;
   * Backstab 42 to 80, 61. The first round has two whole swings and one bash.
   */
  it("gives the server's own rounds for the weapon in hand", () => {
    const { attacks, weapons } = weaponSwings(played(YIN), [spear]);
    expect(attacks).toEqual(['attack', 'bash', 'backstab']);
    const swings = weapons[spear];
    expect(swings?.attack).toEqual({ first: 30, round: 42 });
    expect(swings?.backstab).toEqual({ first: 61, round: null });
    expect(swings?.bash?.first).toBe(45);
    // The server floors where Explorer rounds.
    expect(Math.abs((swings?.bash?.round ?? 0) - 63)).toBeLessThanOrEqual(1);
  });

  it("adds strength's share before any st a has been read", () => {
    const { weapons } = weaponSwings(played({ ...YIN, attack: null }), [spear]);
    expect(weapons[spear]?.backstab).toEqual({ first: 61, round: null });
  });

  it('ranks by the best opening round of the attacks chosen, and leaves out a weapon that takes none', () => {
    const staff = data.items.find((one) => one.t === 1 && one.wt === 1 && one.ab.length === 0);
    if (staff === undefined) throw new Error('no two-handed blunt weapon without abilities');
    const rows = [{ id: staff.n }, { id: spear }];
    const swings = weaponSwings(
      played(YIN),
      rows.map((row) => row.id)
    );
    const [opener] = rankWeapons(rows, swings, ['attack', 'bash', 'backstab']).filter(
      ({ row }) => row.id === spear
    );
    expect(opener?.best.first).toEqual({ attack: 'backstab', damage: 61 });
    // A backstab only opens, so the rounds after it are the best of the rest.
    expect(opener?.best.round?.attack).toBe('bash');
    expect(rankWeapons(rows, swings, ['backstab']).map(({ row }) => row.id)).toEqual([spear]);
    expect(rankWeapons(rows, swings, ['attack'])).toHaveLength(2);
  });
});

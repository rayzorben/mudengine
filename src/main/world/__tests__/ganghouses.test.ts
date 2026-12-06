import { describe, expect, it } from 'vitest';

import { tuning } from '../../app/tuning';
import { houseLayout, sortCategory, type SortCategory } from '../../../shared/houseSort';
import { ganghouseAt } from '../ganghouses';
import { sortRowOf } from '../sortRows';
import { WorldGraph } from '../WorldGraph';

/* The shipped Paradigm world; the layouts the user settled on for Brass, 2026-12-05. */
const shipped = WorldGraph.load('resources/world/paradigm.jsonl.gz');

function pinsOf(here: string): Record<string, SortCategory> {
  const house = ganghouseAt(shipped, here as never);
  if (house === null) throw new Error(`no house at ${here}`);
  const layout = houseLayout(house.rooms);
  return Object.fromEntries(layout.pins.map((pin) => [pin.room, pin.category]));
}

function categoryOf(name: string): SortCategory {
  const id = shipped.itemIdNamed(name);
  const item = id === null ? undefined : shipped.item(id);
  if (item === undefined) throw new Error(`no row for ${name}`);
  return sortCategory(sortRowOf(shipped, item), tuning().houseSort).category;
}

describe('the ganghouse a room is in', () => {
  it('finds the Brass House from inside it and from its front door, and nothing on the street', () => {
    expect(ganghouseAt(shipped, '6/3436' as never)?.entrance).toBe('6/3427');
    expect(ganghouseAt(shipped, '6/3427' as never)?.rooms[0]?.room).toBe('6/3429');
    expect(ganghouseAt(shipped, '6/1271' as never)).toBeNull();
  });

  it('lays the Brass House out as the user settled it', () => {
    expect(pinsOf('6/3429')).toEqual({
      '6/3444': 'keys',
      '6/3430': 'junk',
      '6/3431': 'misc',
      '6/3432': 'consumables',
      '6/3433': 'priest',
      '6/3434': 'cloth',
      '6/3435': 'mage',
      '6/3436': 'blunt',
      '6/3443': 'blades',
      '6/3445': 'rings',
      '6/3447': 'trinkets',
      '6/3437': 'druid',
      '6/3438': 'leather',
      '6/3439': 'ninja',
      '6/3440': 'scale',
      '6/3441': 'plate'
    });
    const house = ganghouseAt(shipped, '6/3429' as never)!;
    expect(houseLayout(house.rooms).spare).toEqual(['6/3429', '6/3442']);
  });

  it('leaves the vaults and the rubbish chamber out', () => {
    const rooms = ganghouseAt(shipped, '6/3429' as never)!.rooms.map((each) => each.room);
    expect(rooms).not.toContain('6/3446');
    expect(rooms).not.toContain('6/3448');
    expect(rooms).not.toContain('6/3449');
    // 3429 to 3442 round the ring, and 3443, 3444, 3445 and 3447 up the branch.
    expect(rooms).toHaveLength(18);
  });

  it('folds the Violet House into its seven rooms and keeps 897, behind the vault, out', () => {
    expect(pinsOf('15/892')).toEqual({
      '15/893': 'junk',
      '15/900': 'consumables',
      '15/899': 'blunt',
      '15/898': 'keys',
      '15/901': 'rings',
      '15/894': 'leather',
      '15/895': 'plate'
    });
  });

  it('puts the Blue House keys in its one room without guardians', () => {
    expect(pinsOf('15/950')['15/960']).toBe('keys');
    expect(pinsOf('15/950')['15/959']).toBe('plate');
  });
});

describe('the sort rules on the realm rows', () => {
  it('reads only the row: a cleric flail is blunt, a cleric ring a ring, a red skull priest gear', () => {
    expect(categoryOf('black flail')).toBe('blunt');
    expect(categoryOf('morningstar ring')).toBe('rings');
    expect(categoryOf('red skull')).toBe('priest');
  });

  it('sends shared caster gear to the first class with a room, and wide gear to its slot', () => {
    expect(categoryOf('sash of the wizard')).toBe('mage');
    expect(categoryOf('blackwood shield')).toBe('druid');
    expect(categoryOf('kote')).toBe('ninja');
    expect(categoryOf('blackwood harp')).toBe('leather');
    expect(categoryOf('mirror orb')).toBe('trinkets');
  });

  it('files keys, wands, junk and armour by their own fields', () => {
    expect(categoryOf('adamantite key')).toBe('keys');
    expect(categoryOf('mahogany wand')).toBe('consumables');
    expect(categoryOf('ruby staff')).toBe('blunt');
    expect(categoryOf('lantern')).toBe('junk');
    expect(categoryOf('aegis plate leggings')).toBe('plate');
    expect(categoryOf('crimson scalemail tunic')).toBe('scale');
    expect(categoryOf('behemoth hide tunic')).toBe('leather');
    expect(categoryOf('spider silk robes')).toBe('cloth');
    expect(categoryOf('Darkbane')).toBe('blades');
  });
});

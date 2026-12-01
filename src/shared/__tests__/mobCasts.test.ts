import { describe, expect, it } from 'vitest';

import { attackFitsRound, readCast } from '../mobCasts';
import { fightSpells } from '../summons';
import type { WorldSpell } from '../world';

/*
 * The ancient gypsy woman's spells, as `resources/world/majormud.jsonl.gz`
 * states them (rows 288, 1215, 256, 937 and 922's kind): a blow that is a
 * spell, one that reaches the room, a fog that lasts and can be turned, a
 * curse that wounds on every tick, and a spell that lands on its caster.
 */
const dragonfire: WorldSpell = {
  id: 288,
  name: 'dragonfire',
  targets: 8,
  abilities: [[17, 0]],
  power: [100, -50],
  cap: 40,
  minGrowth: [4, 1],
  maxGrowth: [1, 10]
};
const eldritchStorm: WorldSpell = {
  id: 1215,
  name: 'eldritch storm',
  targets: 12,
  abilities: [[17, 0]],
  power: [-30, -20],
  cap: 55,
  minGrowth: [1, 4],
  maxGrowth: [1, 10]
};
const solidFog: WorldSpell = {
  id: 256,
  name: 'solid fog',
  targets: 12,
  duration: 30,
  resist: 2,
  abilities: [[68, 200]],
  power: [125, 125]
};
const gruesomeCurse: WorldSpell = {
  id: 937,
  name: 'gruesome curse',
  targets: 8,
  duration: 10,
  abilities: [
    [1, 0],
    [107, 1]
  ],
  power: [5, 15]
};
const summon: WorldSpell = { id: 922, name: 'necro summon', targets: 1, abilities: [[148, 0]] };

describe("what a monster's cast does", () => {
  it('states a blow at the level it is cast at, uncapped as a monster casts', () => {
    expect(readCast(dragonfire, 50)).toEqual({
      lands: 'target',
      rounds: null,
      wound: { low: 112, high: 450 },
      repeats: false,
      turnable: false
    });
  });

  it('says a spell reaches the room', () => {
    const cast = readCast(eldritchStorm, 50);
    expect(cast.lands).toBe('room');
    expect(cast.wound).toEqual({ low: 170, high: 480 });
  });

  it('gives a lasting spell its rounds, and says resistance can turn it', () => {
    // Thirty effect ticks of three seconds are eighteen rounds of five.
    expect(readCast(solidFog, 40)).toEqual({
      lands: 'room',
      rounds: 18,
      wound: null,
      repeats: false,
      turnable: true
    });
  });

  it('marks a wound that lands again on every tick', () => {
    const cast = readCast(gruesomeCurse, 40);
    expect(cast).toMatchObject({ rounds: 6, wound: { low: 5, high: 15 }, repeats: true });
  });

  it('claims no wound of a spell that lands on the monster', () => {
    expect(readCast(summon, 35)).toMatchObject({ lands: 'caster', wound: null });
  });
});

describe('how many of an attack fit a round', () => {
  it('divides the round by the energy, six at most and one at least', () => {
    expect(attackFitsRound({ energy: 1000 })).toBe(1);
    expect(attackFitsRound({ energy: 500 })).toBe(2);
    expect(attackFitsRound({ energy: 166 })).toBe(6);
    expect(attackFitsRound({ energy: 100 })).toBe(6);
    expect(attackFitsRound({ energy: 0 })).toBe(6);
    expect(attackFitsRound({ energy: 2000 })).toBe(1);
  });
});

describe("the rows of a monster's fight spells", () => {
  it('holds every spell the monsters name once, and leaves out one the realm has no row for', () => {
    const rows = new Map([dragonfire, solidFog, summon].map((spell) => [spell.id, spell]));
    const found = fightSpells(
      [
        {
          profiles: [
            {
              attacks: [
                { kind: 'spell', chance: 1, spell: 288, castChance: 1, level: 50, energy: 1000 },
                { kind: 'melee', chance: 0, accuracy: 95, min: 5, max: 18, energy: 500, onHit: 9 }
              ],
              casts: [{ spell: 256, chance: 0.2, level: 40 }]
            }
          ],
          deathSpell: 922
        },
        { deathSpell: 288 }
      ],
      (id) => rows.get(id) ?? null
    );
    expect(Object.keys(found).map(Number)).toEqual([256, 288, 922]);
  });
});

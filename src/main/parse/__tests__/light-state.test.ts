import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

import { Classifier } from '../Classifier';
import { actsOf, applyAct, readLine } from '../lineActs';
import { CharacterTracker } from '../CharacterTracker';
import { WorldGraph } from '../../world/WorldGraph';
import { SpellMessageBook, spellLoreOf, type SpellLore } from '../../../shared/spell-messages';

const REALM = path.resolve('resources/world/paradigm.jsonl.gz');
const realm = fs.existsSync(REALM) ? WorldGraph.load(REALM) : null;

/** The stat sheet as the live realm prints it (festus, 2026-09-03). */
const SHEET = [
  'Name: Festus Marcus                    Lives/CP:      9/2',
  'Race: Kang        Exp: 88213           Perception:     60',
  'Class: Paladin    Level: 6             Stealth:         0',
  'Hits:    86/86    Armour Class:  41/5  Thievery:        0',
  'Mana:     4/18    Spellcasting: 48     Traps:           0',
  '                                       Picklocks:       0',
  'Strength:  80     Agility: 56          Tracking:        0',
  'Intellect: 40     Health:  60          Martial Arts:   12',
  'Willpower: 50     Charm:   50          MagicRes:       47',
  '[HP=86/MA=4]:'
];

/** The listing closes on the lines the server prints after it. */
const PACK_TAIL = [
  'You have no keys.',
  'Wealth: 0 copper farthings',
  'Encumbrance: 260/3360 - None [7%]',
  '[HP=86/MA=3]:'
];

function feeder(
  world?: WorldGraph,
  lore?: SpellLore
): {
  tracker: CharacterTracker;
  feed: (text: string) => void;
  pack: (line: string) => void;
} {
  const classifier = new Classifier(undefined, lore && ((text) => lore.match(text)));
  const tracker = new CharacterTracker(world, undefined, undefined, undefined, undefined, lore);
  let seq = 0;
  const feed = (text: string): void => {
    seq += 1;
    const line = {
      seq,
      at: 1_700_000_000_000 + seq,
      text,
      plain: text,
      terminator: 'newline' as const
    };
    for (const act of actsOf(readLine(classifier, line))) applyAct(tracker, act);
  };
  const pack = (line: string): void => {
    feed(line);
    for (const tail of PACK_TAIL) feed(tail);
  };
  return { tracker, feed, pack };
}

describe('the rest of the stat sheet', () => {
  it('keeps every figure the sheet prints, and the whole name', () => {
    const { tracker, feed } = feeder();
    for (const line of SHEET) feed(line);
    const { progress } = tracker.current;
    expect(tracker.current.name).toBe('Festus');
    expect(tracker.current.fullName).toBe('Festus Marcus');
    expect(progress).toMatchObject({
      lives: 9,
      cp: 2,
      perception: 60,
      stealthSkill: 0,
      thievery: 0,
      armourClass: 41,
      damageResist: 5,
      spellcasting: 48,
      traps: 0,
      picklocks: 0,
      strength: 80,
      agility: 56,
      tracking: 0,
      intellect: 40,
      health: 60,
      martialArts: 12,
      willpower: 50,
      charm: 50,
      magicRes: 47
    });
  });

  it('draws nothing as zero before the sheet has printed', () => {
    const { tracker, feed } = feeder();
    feed('[HP=86/MA=4]:');
    expect(tracker.current.progress.charm).toBeNull();
    expect(tracker.current.fullName).toBeNull();
  });
});

describe('a light burning down', () => {
  /* `Your torch flickers and goes out.`: the server destroys the readied light
     (`TickLightSources`); `remove torch` behind it has no effect on Paradigm
     (rayzor, 2026-10-08). */
  it('takes the readied torch out of the pack and leaves the spares', () => {
    const { tracker, feed, pack } = feeder();
    feed('[HP=86/MA=3]:');
    pack('You are carrying torch (Readied/11), 2 torch, token of Silvermere');
    feed('Your torch flickers and goes out.');
    const torches = tracker.current.inventory.items.filter((item) => item.name === 'torch');
    expect(torches.map((item) => [item.equipped, item.charges])).toEqual([
      [false, null],
      [false, null]
    ]);
  });

  /* rayzor, 2026-10-08 07:21: the second burnout of the session left the lit
     torch lit in the client's eyes, and nothing lit the third. */
  it('takes the second torch lit as well, leaving only the last', () => {
    const { tracker, feed, pack } = feeder();
    feed('[HP=86/MA=3]:');
    pack('You are carrying 3 torch, copper cross');
    feed('You lit the torch.');
    feed('Your torch flickers and goes out.');
    feed('You lit the torch.');
    feed('Your torch flickers and goes out.');
    const torches = tracker.current.inventory.items.filter((item) => item.name === 'torch');
    expect(torches.map((item) => [item.equipped, item.charges])).toEqual([[false, null]]);
  });

  /* yangmajor, 2026-12-29 18:54:21 (mudcap t=4615462): the sentence matched no
     rule, the burnt-out ball stayed lit in the client's eyes with 27 spare
     ones carried, and Rayzor was asked for a light instead. */
  it('reads the light ball’s spelling, and keeps the count of the spare ones', () => {
    const { tracker, feed, pack } = feeder();
    feed('[HP=86/MA=3]:');
    pack(
      'You are carrying platinum mace (Weapon Hand), light ball (Readied/16), tattered white bible, 27 light ball'
    );
    /** The light balls carried: how many lit, how many not. */
    const balls = (): { lit: number; spare: number } => {
      const carried = tracker.current.inventory.items.filter((item) => item.name === 'light ball');
      const lit = carried.filter((item) => item.equipped).length;
      return { lit, spare: carried.length - lit };
    };
    expect(balls()).toEqual({ lit: 1, spare: 27 });
    feed('Your light ball disappears out of existance.');
    expect(balls()).toEqual({ lit: 0, spare: 27 });
    feed('You lit the light ball.');
    expect(balls()).toEqual({ lit: 1, spare: 26 });
  });

  it('reads the lamp’s spelling from the corpus too, by the one readied row', () => {
    const { tracker, feed, pack } = feeder();
    feed('[HP=86/MA=3]:');
    pack('You are carrying lantern (Readied/240), lantern');
    // `lamp` is not `lantern` by name, but only one thing sits in `Readied`.
    feed('Your lamp runs out of oil, and goes out.');
    expect(tracker.current.inventory.items.map((item) => item.equipped)).toEqual([false]);
  });
});

describe.skipIf(realm === null)('what the character sees by', () => {
  it('is worked out from the race and the pack once both are known', () => {
    const { tracker, feed, pack } = feeder(realm!);
    feed('[HP=86/MA=4]:');
    expect(tracker.current.sight).toBeNull();
    pack('You are carrying carved ivory mask (Face), torch (Readied/62), 2 torch');
    // The pack alone: the mask's 25, a lit torch reaching 100, race unknown.
    expect(tracker.current.sight).toEqual({
      vision: 25,
      reach: 100,
      lit: 'torch',
      total: 125,
      raceKnown: false
    });
    for (const line of SHEET) feed(line);
    // A Kang sees by nothing of its own; the mask and the torch are the lot.
    expect(tracker.current.sight).toMatchObject({ vision: 25, total: 125, raceKnown: true });
  });

  it('counts a race’s night vision, and a burnt-out torch as no reach', () => {
    const { tracker, feed, pack } = feeder(realm!);
    feed('[HP=86/MA=4]:');
    for (const line of SHEET) feed(line.replace('Race: Kang       ', 'Race: Gaunt One  '));
    pack('You are carrying torch (Readied/62)');
    expect(tracker.current.sight).toMatchObject({ vision: 200, reach: 100, total: 300 });
    feed('Your torch flickers and goes out.');
    expect(tracker.current.sight).toMatchObject({ vision: 200, reach: 0, lit: null, total: 200 });
  });

  /*
   * Starlight (spell 26) is `RoomIllu` 175 on its caster. The two sentences are
   * its row in `spell-messages.csv`; no capture of the cast is on hand.
   */
  it('counts starlight while it is up, for a character whose spellbook lists it', () => {
    const shipped = SpellMessageBook.fromRows([
      {
        spell: 'starlight',
        start: 'You are surrounded by a shimmering light!',
        stop: 'Your starlight spell fades away.'
      }
    ]);
    const lore = spellLoreOf(shipped, new SpellMessageBook());
    const { tracker, feed, pack } = feeder(realm!, lore);
    for (const line of SHEET) feed(line);
    pack('You are carrying rope');
    for (const line of [
      'You have the following spells:',
      'Level Mana Short Spell Name',
      '  1   4    star  starlight',
      '[HP=86/MA=4]:'
    ]) {
      feed(line);
    }
    expect(tracker.current.sight).toMatchObject({ vision: 0, total: 0 });
    feed('You are surrounded by a shimmering light!');
    feed('[HP=86/MA=0]:');
    expect(tracker.current.buffs.map((buff) => buff.spell)).toEqual(['starlight']);
    expect(tracker.current.sight).toMatchObject({ vision: 175, reach: 0, lit: null, total: 175 });
    feed('Your starlight spell fades away.');
    feed('[HP=86/MA=0]:');
    expect(tracker.current.buffs).toEqual([]);
    expect(tracker.current.sight).toMatchObject({ vision: 0, total: 0 });
  });
});

/*
 * rayzor, 2026-10-09 (todo 30): `i` printed `torch (Readied/5)` and `l rayz`
 * printed `torch (Readied)` under `He is equipped with:`, and both are the
 * torch lit beside an unlit lamp.
 */
describe('a lit torch read from either listing', () => {
  const lit = (tracker: CharacterTracker): Array<[string, boolean]> =>
    tracker.current.inventory.items.map((item) => [item.name, item.equipped]);

  it('is lit from `i`', () => {
    const { tracker, feed, pack } = feeder();
    for (const line of SHEET) feed(line);
    pack('You are carrying torch (Readied/5), brass lamp');
    expect(lit(tracker)).toEqual([
      ['torch', true],
      ['brass lamp', false]
    ]);
  });

  it('is lit from a look at yourself', () => {
    const { tracker, feed, pack } = feeder();
    for (const line of SHEET) feed(line);
    pack('You are carrying torch, brass lamp');
    feed('[HP=86/MA=4]:l festus');
    feed('[ Festus Marcus ]');
    feed('Festus is a big, strong Kang Paladin.');
    feed('He is equipped with:');
    feed('torch                          (Readied)');
    feed('[HP=86/MA=4]:');
    expect(lit(tracker)).toEqual([
      ['torch', true],
      ['brass lamp', false]
    ]);
  });
});

import { describe, expect, it } from 'vitest';

import { completion, completionWorld, NO_WORLD, type CompletionWorld } from '../lineCompletion';
import { EMPTY_CHARACTER, type CharacterState } from '@shared/character';

const world: CompletionWorld = {
  ...NO_WORLD,
  floor: [
    { name: 'warhammer', count: 1 },
    { name: 'silver warhammer', count: 3 },
    { name: 'rope and grapple', count: 1 },
    { name: 'gold', count: 40 }
  ],
  pack: [
    { name: 'war horn', count: 1 },
    { name: 'warhammer', count: 1 },
    { name: 'warhammer', count: 1 },
    { name: 'silver', count: 12 }
  ],
  worn: [{ name: 'padded helm', count: 1 }],
  coins: [{ name: 'silver', count: 12 }],
  shop: [{ name: 'warhammer', count: 4 }],
  foes: [
    { name: 'fat goblin', count: 1 },
    { name: 'Bob', count: 1 }
  ],
  players: [{ name: 'Bob', count: 1 }],
  people: [
    { name: 'Bob', count: 1 },
    { name: 'Rayzor', count: 1 }
  ],
  spells: [{ name: 'mihe', count: 1 }]
};

const offers = (line: string) => completion(line, world);

describe('Tab at the statline', () => {
  it('completes from the floor after get, a whole name before a later word', () => {
    expect(offers('g warh')).toEqual({ start: 2, options: ['warhammer', 'silver warhammer'] });
    expect(offers('get rope')).toEqual({ start: 4, options: ['rope and grapple'] });
  });

  it('puts what there are enough of first when a count is typed', () => {
    expect(offers('g 2 warh')).toEqual({ start: 4, options: ['silver warhammer', 'warhammer'] });
    expect(offers('g 50 go')?.options).toEqual(['gold']);
  });

  it('counts the pack by its rows, and completes sell from it', () => {
    expect(offers('sell warh')).toEqual({ start: 5, options: ['warhammer'] });
    expect(offers('drop 2 war')?.options).toEqual(['warhammer', 'war horn']);
    expect(offers('dr 5 sil')?.options).toEqual(['silver']);
  });

  it('takes a name of several words typed so far', () => {
    expect(offers('g silver w')).toEqual({ start: 2, options: ['silver warhammer'] });
  });

  it('completes worn gear for remove and the pack for wear', () => {
    expect(offers('rem pa')?.options).toEqual(['padded helm']);
    expect(offers('wear pa')).toBeNull();
    expect(offers('wear war')?.options).toEqual(['war horn', 'warhammer']);
  });

  it('completes the counter for buy, monsters for attack and spells then targets for cast', () => {
    expect(offers('buy w')?.options).toEqual(['warhammer']);
    expect(offers('a ')).toEqual({ start: 2, options: ['fat goblin', 'Bob'] });
    expect(offers('aa gob')?.options).toEqual(['fat goblin']);
    expect(offers('c mi')).toEqual({ start: 2, options: ['mihe'] });
    expect(offers('c mihe go')).toEqual({ start: 7, options: ['fat goblin'] });
  });

  it('completes the thing and then the player for give', () => {
    expect(offers('give 3 sil')?.options).toEqual(['silver']);
    expect(offers('give warhammer to b')).toEqual({ start: 18, options: ['Bob'] });
  });

  it('completes the name of a telepath', () => {
    expect(offers('/ra')).toEqual({ start: 1, options: ['Rayzor'] });
    expect(offers('/ra hello')).toBeNull();
  });

  it('offers nothing for a first word, a command without things, or no match', () => {
    expect(offers('warh')).toBeNull();
    expect(offers('who wa')).toBeNull();
    expect(offers('g zzz')).toBeNull();
  });
});

describe('what Tab can offer a character', () => {
  it('reads the room, the pack, the coins and the spellbook', () => {
    const base = EMPTY_CHARACTER;
    const item = (name: string, equipped = false, count?: number) => ({
      name,
      source: 'listing' as const,
      slot: null,
      equipped,
      charges: null,
      ...(count === undefined ? {} : { count })
    });
    const character = {
      ...base,
      name: 'Clean',
      room: {
        ...base.room,
        items: [item('warhammer', false, 2)],
        cash: { runic: 0, platinum: 0, gold: 7, silver: 0, copper: 0, totalCopper: 700 },
        occupants: [
          { name: 'Bob', kind: 'player', disposition: null, uncertain: false },
          { name: 'fat goblin', kind: 'mob', disposition: null, uncertain: false }
        ]
      },
      inventory: {
        ...base.inventory,
        items: [item('padded helm', true), item('rope and grapple')],
        coins: { runic: null, platinum: null, gold: null, silver: 5, copper: 0 }
      },
      online: [
        {
          name: 'Clean Sweep',
          alignment: null,
          title: null,
          flags: null,
          gang: null,
          provisional: false
        },
        {
          name: 'Bob Smith',
          alignment: null,
          title: null,
          flags: null,
          gang: null,
          provisional: false
        }
      ],
      spellbook: [{ name: 'minor healing', short: 'mihe', level: 1, cost: 2 }]
    } as unknown as CharacterState;
    const got = completionWorld(character);
    expect(got.floor).toEqual([
      { name: 'warhammer', count: 2 },
      { name: 'gold', count: 7 }
    ]);
    expect(got.pack).toEqual([
      { name: 'rope and grapple', count: 1 },
      { name: 'silver', count: 5 }
    ]);
    expect(got.worn).toEqual([{ name: 'padded helm', count: 1 }]);
    expect(got.foes.map((f) => f.name)).toEqual(['fat goblin', 'Bob']);
    expect(got.players.map((p) => p.name)).toEqual(['Bob']);
    expect(got.people.map((p) => p.name)).toEqual(['Bob']);
    expect(got.spells.map((s) => s.name)).toEqual(['mihe']);
    expect(completionWorld(null)).toBe(NO_WORLD);
  });
});

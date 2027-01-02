/**
 * WorldGraph: loading, names, indexes and what the realm records say about rooms, items and monsters.
 * Helpers and hooks: `WorldGraph.harness.ts`.
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { WorldGraph } from '../WorldGraph';
import { NO_LOOKUP, roomId } from '../../../shared/world';
import { questLevel } from '../../../shared/quests';
import { corridor, makeWorld } from './WorldGraph.harness';

describe('loading', () => {
  it('reads the header and indexes rooms by id', () => {
    const graph = makeWorld(corridor(3));
    expect(graph.size).toBe(3);
    expect(graph.info.source).toBe('test');
    expect(graph.get(1, 2)?.name).toBe('Room 2');
  });

  it('returns an empty graph for a missing file rather than throwing', () => {
    // The app must start even if the world data was never built.
    expect(WorldGraph.load('/nonexistent/rooms.jsonl.gz').size).toBe(0);
  });

  it('skips a malformed line instead of losing the realm', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-world-'));
    const file = path.join(dir, 'rooms.jsonl.gz');
    const body = [
      JSON.stringify({ v: 1, source: 'test', rooms: 2, generatedAt: 'x' }),
      '{ not json',
      JSON.stringify({ m: 1, r: 1, n: 'Fine', x: {} })
    ].join('\n');
    fs.writeFileSync(file, zlib.gzipSync(body));
    expect(WorldGraph.load(file).size).toBe(1);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('parses exit instructions on load', () => {
    const graph = makeWorld([
      { m: 1, r: 1, n: 'A', x: { w: { m: 1, r: 2, i: 'Door [1000 picklocks/strength]' } } },
      { m: 1, r: 2, n: 'B', x: {} }
    ]);
    expect(graph.get(1, 1)?.exits[0]?.requirement).toMatchObject({
      kind: 'door',
      pickDifficulty: 1000
    });
  });
});

describe('name lookup', () => {
  const graph = makeWorld([
    { m: 1, r: 1, n: 'Mossy Tunnel', x: {} },
    { m: 2, r: 5, n: 'Mossy Tunnel', x: {} },
    { m: 1, r: 9, n: 'Bank of Godfrey', x: {} }
  ]);

  it('returns every room bearing a repeated name', () => {
    // Names are far from unique; this is the whole reason room resolution is
    // hard, and a lookup that returned one would silently pick wrong.
    expect(graph.findByName('Mossy Tunnel')).toHaveLength(2);
  });

  it('matches case-insensitively', () => {
    expect(graph.findByName('bank of godfrey')).toHaveLength(1);
  });

  it('lists every room under its lower-cased name', () => {
    expect(graph.roomsByName().get('mossy tunnel')).toHaveLength(2);
    expect(graph.roomsByName().get('bank of godfrey')?.[0]?.room).toBe(9);
  });
});

/*
 * Access stores fixed-width text padded, and a realm file is now something a
 * player points at rather than something this project built. `findByName` has
 * always trimmed its query; the index had not, so a padded record was filed
 * under a key no lookup could produce and the room was unfindable by name.
 * Sixteen rooms in the shipped realm arrived that way.
 */
describe('a realm record whose name carries padding', () => {
  it('is still found by the name the server prints', () => {
    const graph = makeWorld([
      { m: 1, r: 1, n: 'Private Tomb                    ', x: {} },
      { m: 1, r: 2, n: 'Town Gates', x: {} }
    ]);
    expect(graph.findByName('Private Tomb').map((room) => room.room)).toEqual([1]);
  });

  it('shares a bucket with an unpadded room of the same name', () => {
    const graph = makeWorld([
      { m: 1, r: 1, n: 'Private Tomb   ', x: {} },
      { m: 1, r: 2, n: 'Private Tomb', x: {} }
    ]);
    // Which is the point: they *are* the same name, and a resolver that saw one
    // of them would report a unique match for a room that has two.
    expect(graph.findByName('Private Tomb')).toHaveLength(2);
  });
});

/**
 * Monster health, looked up by the only handle the wire ever gives: a name.
 *
 * The realm data is keyed by id and spells names in its own case; the stream
 * spells one monster several ways in the same fight. A lookup that disagreed
 * with the damage ledger about which of those is the key would silently keep
 * two half-fights.
 */
describe('what the realm says a monster is worth', () => {
  const world = makeWorld(corridor(2), [
    { n: 'wharf rat', hp: 12, d: 'h' },
    { n: 'cocoon', hp: 100, hi: 250 },
    { n: 'broken', hp: 0 },
    // The realm data disagreeing with itself about one name, which is 21 of the
    // 1,514 in the shipped realm.
    { n: 'shade', hp: 40, d: 'h', x: 1 },
    // Attacking one costs alignment, always for the first and only sometimes
    // for the second — the distinction that keeps the refusal from swallowing
    // the commonest monster in the realm.
    { n: 'village priest', hp: 200, d: 'p', ep: 'a' },
    { n: 'giant rat', hp: 12, d: 'h', x: 1, ep: 's' }
  ]);

  it('finds a monster however the stream spelled it', () => {
    expect(world.mob('wharf rat')?.hp).toBe(12);
    expect(world.mob('The Wharf Rat')?.hp).toBe(12);
    expect(world.mob('  a wharf   rat ')?.hp).toBe(12);
  });

  /*
   * The high end, and the span said out loud. Over-stating a monster's health
   * means it dies before the bar promised; under-stating it says "nearly dead"
   * about something that is not, which is the error that keeps a character in
   * a fight it should have left.
   */
  it('works from the high end of a name the realm data is unsure about', () => {
    expect(world.mob('cocoon')).toEqual({
      name: 'cocoon',
      hp: 250,
      span: [100, 250],
      disposition: null,
      uncertain: false,
      costly: 'never'
    });
  });

  /*
   * Whether it starts the fight, which is the question auto-combat turns on.
   * A realm file with no `d` on a row says *nothing* about that monster rather
   * than saying it is peaceable — the same distinction every absence in this
   * client keeps, and the one that stops a v4 realm reading as a harmless one.
   */
  it('says whether a monster attacks on sight, and admits when it cannot', () => {
    expect(world.mob('wharf rat')?.disposition).toBe('hostile');
    expect(world.mob('wharf rat')?.uncertain).toBe(false);
    expect(world.mob('cocoon')?.disposition).toBeNull();
  });

  it('marks a name whose realm rows disagree', () => {
    expect(world.mob('shade')?.disposition).toBe('hostile');
    expect(world.mob('shade')?.uncertain).toBe(true);
  });

  /*
   * What attacking one costs the *character* rather than the fight: ten evil
   * points, cumulative. Three answers, because a name covers several rows and
   * they need not agree.
   */
  it('says what attacking one costs, in three answers', () => {
    expect(world.mob('village priest')?.costly).toBe('always');
    expect(world.mob('giant rat')?.costly).toBe('sometimes');
    expect(world.mob('shade')?.costly).toBe('never');
  });

  it('refuses a maximum of zero rather than dividing by it later', () => {
    expect(world.mob('broken')).toBeUndefined();
  });

  it('says nothing about a monster it does not carry', () => {
    expect(world.mob('grue')).toBeUndefined();
  });

  /* Format 79: the alignment side `Prev` meets, folded over a name's rows like the cost. */
  it('says whether a monster is evil, and carries it to the entity', () => {
    const evil = makeWorld(
      corridor(2),
      [
        { n: 'gate guard', hp: 80, d: 'p', ev: 'a' },
        { n: 'giant rat', hp: 12, d: 'h', x: 1, ev: 's' },
        { n: 'kobold slave', hp: 39, d: 'p' }
      ],
      79
    );
    expect(evil.mob('gate guard')?.evil).toBe('always');
    expect(evil.mob('giant rat')?.evil).toBe('sometimes');
    expect(evil.mob('kobold slave')?.evil).toBeUndefined();
    expect(evil.buildMobEntity('gate guard', { at: null })?.evil).toBe('always');
  });

  /* A realm built before the index existed simply names no monsters. */
  it('loads a realm from before this index existed', () => {
    const old = makeWorld(corridor(2));
    expect(old.size).toBe(2);
    expect(old.mobCount).toBe(0);
    expect(old.mob('giant rat')).toBeUndefined();
  });
});

/**
 * What a shop stocks and what a spell costs, read back out of the header.
 *
 * Both are v4; a realm built before them names no shops and no spells, and
 * every consumer already has to answer "the realm does not say" — so an older
 * file degrades to exactly that case rather than failing to load.
 */
describe('the shop and spell indexes', () => {
  /** A world file with the v4 header, written the way the build script emits. */
  const richWorld = (header: Record<string, unknown>): WorldGraph => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-world-'));
    const file = path.join(dir, 'rooms.jsonl.gz');
    const body =
      [
        JSON.stringify({ v: 4, source: 'test', rooms: 1, generatedAt: 'x', ...header }),
        JSON.stringify({ m: 1, r: 1, n: 'Market', x: {}, s: 4 })
      ].join('\n') + '\n';
    fs.writeFileSync(file, zlib.gzipSync(body));
    const graph = WorldGraph.load(file);
    fs.rmSync(dir, { recursive: true, force: true });
    return graph;
  };

  const stocked = () =>
    richWorld({
      items: [
        { id: 12, n: 'lantern', price: 2, enc: 30 },
        { id: 34, n: 'crowbar' }
      ],
      shops: [{ id: 4, n: 'General Store', items: [12, 34, 999], markup: 250 }]
    });

  it('names every item a shop stocks, so a card needs no second lookup', () => {
    const shop = stocked().shop(4);
    expect(shop?.name).toBe('General Store');
    expect(shop?.markup).toBe(250);
    expect(shop?.items).toEqual([
      { id: 12, name: 'lantern', price: 2, encumbrance: 30 },
      { id: 34, name: 'crowbar' }
    ]);
  });

  /* An id the item index does not carry is a row the realm dropped. Naming it
     "item 999" would be worse than leaving it out. */
  it('leaves out a stocked id it cannot name', () => {
    expect(
      stocked()
        .shop(4)
        ?.items.some((item) => item.id === 999)
    ).toBe(false);
  });

  it('says nothing about a shop the realm has no stock for', () => {
    expect(stocked().shop(5)).toBeUndefined();
  });

  /*
   * Where a shop *is*, which `WorldItem.shops` names and cannot answer.
   *
   * `Sold by: General Store` was a lead the client could print and not act on,
   * because a shop is a property of a room and the item index carries only the
   * shop's name. This is that join, and it is what makes a shop in the
   * Reference card the control it looks like it should be.
   */
  describe('where a shop is', () => {
    /** Two named shops: one in a single room, one in three. */
    const placed = (): WorldGraph => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-world-'));
      const file = path.join(dir, 'rooms.jsonl.gz');
      const rooms = [
        { m: 1, r: 1, n: 'Market Square', x: {}, s: 4 },
        { m: 1, r: 2, n: 'Guild Hall', x: {}, s: 5 },
        { m: 2, r: 7, n: 'Barracks', x: {}, s: 5 },
        { m: 3, r: 9, n: 'Keep', x: {}, s: 5 },
        // A room with no shop at all, and one whose shop the header never named.
        { m: 1, r: 3, n: 'Alley', x: {} },
        { m: 1, r: 4, n: 'Cellar', x: {}, s: 99 }
      ];
      const body =
        [
          JSON.stringify({
            v: 4,
            source: 'test',
            rooms: rooms.length,
            generatedAt: 'x',
            items: [{ id: 12, n: 'lantern' }],
            shops: [
              { id: 4, n: 'General Store', items: [12] },
              { id: 5, n: 'Trainer', t: 8, items: [] },
              // Named, stocked, and in no room: a lead with no place.
              { id: 6, n: 'Lost Emporium', items: [12] }
            ]
          }),
          ...rooms.map((room) => JSON.stringify(room))
        ].join('\n') + '\n';
      fs.writeFileSync(file, zlib.gzipSync(body));
      const graph = WorldGraph.load(file);
      fs.rmSync(dir, { recursive: true, force: true });
      return graph;
    };

    it('names the one room holding it, so a click can plan a route', () => {
      expect(placed().shopPlace('General Store')).toEqual({
        at: 'one',
        map: 1,
        room: 1,
        roomName: 'Market Square'
      });
    });

    /* Case and surrounding space are the item index's, not the shop table's:
       the two are separate columns of the realm database. */
    it('matches the name however the item index spelled it', () => {
      expect(placed().shopPlace('  general STORE ')).toMatchObject({ at: 'one', room: 1 });
    });

    /*
     * Measured against the shipped realm 2026-09-03: 231 shop names are
     * placed, 216 in exactly one room and 15 in between two and **fourteen**
     * — `albion inn` is in fourteen of them. Picking the first would send a
     * character somewhere arbitrary, so the count is reported and the card
     * leaves the name as text.
     */
    it('reports the count rather than picking one of several, and lists them to choose from', () => {
      const place = placed().shopPlace('Trainer');
      expect(place).toMatchObject({ at: 'several', count: 3 });
      // The rooms ride along for a control that lets the player *choose*
      // one — never for a button that walks to the first.
      expect(place?.at === 'several' ? place.rooms : []).toHaveLength(3);
    });

    it('answers nothing for a shop the realm places in no room', () => {
      expect(placed().shopPlace('Lost Emporium')).toBeUndefined();
    });

    it('answers nothing for a name the realm has never heard of, or for none', () => {
      expect(placed().shopPlace('Fishmonger')).toBeUndefined();
      expect(placed().shopPlace('   ')).toBeUndefined();
    });

    /* A room whose shop number the header never named contributes no name at
       all, rather than an empty-string key every unnamed shop would collide in. */
    it('ignores a room whose shop the header does not name', () => {
      expect(placed().shopPlace('')).toBeUndefined();
    });
  });

  it('carries the shop number on the room, which is how one is found at all', () => {
    expect(stocked().byId(roomId(1, 1))?.shop).toBe(4);
  });

  it('finds a spell by prefix ahead of one that merely contains it', () => {
    const graph = richWorld({
      spells: [
        { id: 1, n: 'Greater Heal', mana: 20 },
        { id: 2, n: 'Heal', short: 'hea', level: 2, mana: 5 }
      ]
    });
    // Somebody typing `heal` means the spell called Heal, not the eleven with
    // "heal" somewhere in the name.
    expect(graph.searchSpells('heal').map((spell) => spell.name)).toEqual(['Heal', 'Greater Heal']);
    expect(graph.searchSpells('heal')[0]).toEqual({
      id: 2,
      name: 'Heal',
      short: 'hea',
      level: 2,
      mana: 5
    });
  });

  it('matches an abbreviation exactly, which is what the realm accepts', () => {
    const graph = richWorld({ spells: [{ id: 2, n: 'Heal', short: 'hea' }] });
    expect(graph.searchSpells('hea')).toHaveLength(1);
  });

  it('answers an empty query with the list rather than nothing', () => {
    expect(richWorld({ spells: [{ id: 1, n: 'Light' }] }).searchSpells('')).toHaveLength(1);
  });

  it('degrades to knowing nothing on a realm built before either existed', () => {
    const old = makeWorld(corridor(2));
    expect(old.shop(4)).toBeUndefined();
    expect(old.spellCount).toBe(0);
    expect(old.searchSpells('heal')).toEqual([]);
  });
});

describe('looking a name up across everything the realm knows', () => {
  const rich = (): WorldGraph => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-world-'));
    const file = path.join(dir, 'rooms.jsonl.gz');
    const body =
      JSON.stringify({
        v: 5,
        source: 'test',
        rooms: 0,
        generatedAt: 'x',
        items: [{ id: 12, n: 'healing salve', price: 8, enc: 4 }],
        spells: [{ id: 2, n: 'Heal', short: 'hea', level: 2, mana: 5 }],
        mobs: [{ n: 'heald the butcher', hp: 40, d: 'p' }]
      }) + '\n';
    fs.writeFileSync(file, zlib.gzipSync(body));
    const graph = WorldGraph.load(file);
    fs.rmSync(dir, { recursive: true, force: true });
    return graph;
  };

  /** A realm whose header is exactly what the caller says, at format 14. */
  const withHeader = (header: Record<string, unknown>): WorldGraph => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-world-'));
    const file = path.join(dir, 'rooms.jsonl.gz');
    const body =
      JSON.stringify({ v: 14, source: 'test', rooms: 0, generatedAt: 'x', ...header }) + '\n';
    fs.writeFileSync(file, zlib.gzipSync(body));
    const graph = WorldGraph.load(file);
    fs.rmSync(dir, { recursive: true, force: true });
    return graph;
  };

  it('answers one query from all three name indexes at once', () => {
    // The person asking has a *name* — off a room listing, a pack, a shop
    // shelf — and should not have to know which table answers it.
    const found = rich().lookup('heal');
    expect(found.mobs.map((mob) => mob.name)).toEqual(['heald the butcher']);
    expect(found.items.map((item) => item.name)).toEqual(['healing salve']);
    expect(found.spells.map((spell) => spell.name)).toEqual(['Heal']);
  });

  it('answers an empty query with nothing rather than everything', () => {
    const found = rich().lookup('');
    // `classNames` is the realm's own class table rather than a search result,
    // so an empty query returns it empty too — nothing was looked up.
    expect(found).toEqual(NO_LOOKUP);
  });

  /*
   * What the two `ExpTable` columns are for: the multiplier the whole
   * experience table is built from. Both recorded pairs, from characters whose
   * tables this client has off the wire — see `src/shared/experience.ts`.
   */
  it('adds the race and the class to a base of a hundred', () => {
    const graph = withHeader({
      races: [
        { id: 11, n: 'Kang', expTable: 150 },
        { id: 13, n: 'Gaunt One', expTable: 120 },
        // A race the realm prices at nothing: absent from the built row, and
        // contributing nothing to the sum, which is what absent means here.
        { id: 1, n: 'Human' }
      ],
      classes: [
        { id: 3, n: 'Paladin', expTable: 490 },
        { id: 15, n: 'Mystic', expTable: 420 },
        // Stock MajorMUD's Thief. A sign filter anywhere on this path charges
        // one a fifth more per level than the realm does.
        { id: 8, n: 'Thief', expTable: -20 }
      ]
    });
    expect(graph.experiencePercent('Kang', 'Paladin')).toBe(740);
    expect(graph.experiencePercent('Gaunt One', 'Mystic')).toBe(640);
    expect(graph.experiencePercent('human', 'thief')).toBe(80);
  });

  it('names the classes whose magery can learn each spell it finds', () => {
    const graph = withHeader({
      spells: [
        { id: 1, n: 'thunderclap', mt: 1, ml: 1 },
        { id: 2, n: 'thunderstorm', mt: 1, ml: 3 },
        { id: 3, n: 'thunderous roar' }
      ],
      classes: [
        { id: 4, n: 'Mage', magery: 3, mt: 1 },
        { id: 5, n: 'Warlock', magery: 2, mt: 1 },
        { id: 6, n: 'Priest', magery: 3, mt: 2 },
        { id: 7, n: 'Warrior', mt: 0 },
        // Converted before format 55: its type is unknown, so it is left out.
        { id: 8, n: 'Gypsy', magery: 1 }
      ]
    });
    const casters = Object.fromEntries(
      graph.lookup('thunder').spells.map((spell) => [spell.name, spell.casters])
    );
    expect(casters).toEqual({
      thunderclap: [4, 5],
      thunderstorm: [4],
      'thunderous roar': undefined
    });
  });

  it('refuses a race or a class the realm does not name', () => {
    // Not the base rate. A missing term is not a zero one — a realm converted
    // before v10 names no races at all — and a plausible wrong table is worse
    // on this card than no table.
    const graph = withHeader({
      races: [{ id: 11, n: 'Kang', expTable: 150 }],
      classes: [{ id: 3, n: 'Paladin', expTable: 490 }]
    });
    expect(graph.experiencePercent('Nekojin', 'Paladin')).toBeNull();
    expect(graph.experiencePercent('Kang', 'Necromancer')).toBeNull();
    expect(graph.experiencePercent('', '')).toBeNull();
  });

  /*
   * Format 14: every one of the five indexes carries `Abil-n` pairs, and until
   * 2026-08-31 only the item reader looked for them. The failure mode this
   * guards is silent — a builder writing `ab` and a loader never reading it
   * loses the whole feature with no error anywhere, which is exactly what had
   * already happened to four of the five tables.
   */
  it('reads the effect pairs back off every index that carries them', () => {
    const graph = withHeader({
      items: [{ id: 1, n: 'ring', ab: [[46, 10]] }],
      mobs: [{ n: 'wraith', hp: 40, d: 'p', ab: [[3, 100]] }],
      spells: [{ id: 2, n: 'mend', ab: [[18, 0]] }],
      races: [{ id: 3, n: 'Kang', ab: [[21, 100]] }],
      classes: [{ id: 4, n: 'Thief', ab: [[1003, 10]] }]
    });
    const found = graph.lookup('');
    expect(graph.mob('wraith')?.abilities).toEqual([[3, 100]]);
    expect(graph.lookup('ring').items[0]?.abilities).toEqual([[46, 10]]);
    expect(graph.lookup('mend').spells[0]?.abilities).toEqual([[18, 0]]);
    expect(graph.lookup('Kang').races[0]?.abilities).toEqual([[21, 100]]);
    expect(graph.lookup('Thief').classes[0]?.abilities).toEqual([[1003, 10]]);
    expect(found).toBeDefined();
  });

  /*
   * A realm converted before format 14 has no `ab` on those four, and must
   * load rather than fail — the same degradation every earlier bump takes.
   */
  it('loads a realm built before the effects were written, without them', () => {
    const graph = withHeader({
      mobs: [{ n: 'wraith', hp: 40, d: 'p' }],
      spells: [{ id: 2, n: 'mend' }]
    });
    expect(graph.mob('wraith')?.abilities).toBeUndefined();
    expect(graph.lookup('mend').spells[0]?.abilities).toBeUndefined();
  });

  it('caps each kind separately, so one crowd cannot drown the others', () => {
    const graph = (() => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-world-'));
      const file = path.join(dir, 'rooms.jsonl.gz');
      const spells = Array.from({ length: 40 }, (_, index) => ({
        id: index + 1,
        n: `Heal ${index + 1}`
      }));
      const body =
        JSON.stringify({
          v: 5,
          source: 'test',
          rooms: 0,
          generatedAt: 'x',
          spells,
          mobs: [{ n: 'healer', hp: 10, d: 'p' }]
        }) + '\n';
      fs.writeFileSync(file, zlib.gzipSync(body));
      const built = WorldGraph.load(file);
      fs.rmSync(dir, { recursive: true, force: true });
      return built;
    })();
    const found = graph.lookup('heal');
    expect(found.spells.length).toBeLessThanOrEqual(12);
    // The forty spells did not push the one monster out.
    expect(found.mobs.map((mob) => mob.name)).toEqual(['healer']);
  });

  /*
   * The server hangs a modifier off either end of a monster's name and this
   * client's database does not carry the modifier list, so the name a person
   * clicks off the room listing is a name the table cannot match as printed.
   * The listing itself has always undone it (`classifyOccupant`); the panel
   * answering the click had not, and told them the world data did not name a
   * monster the card beside it was describing.
   */
  it('finds a monster the server printed with a name modifier', () => {
    const found = rich().lookup('fierce heald the butcher');
    expect(found.mobs.map((mob) => mob.name)).toEqual(['heald the butcher']);
  });

  it('will not invent one by matching a shortened name loosely', () => {
    // `butcher` is a substring of a monster the realm has, and a word left
    // over from stripping is not a claim that monster is what was clicked.
    expect(rich().lookup('small rat of butcher').mobs).toEqual([]);
  });

  it('reads a printed name for anything else holding one off the wire', () => {
    // The health estimator asks this way: the name in a combat line carries
    // the modifier, and the row it needs is filed under the name without it.
    expect(rich().mobAsPrinted('nasty heald the butcher')?.name).toBe('heald the butcher');
    expect(rich().mobAsPrinted('heald the butcher')?.name).toBe('heald the butcher');
    expect(rich().mobAsPrinted('butcher')).toBeUndefined();
  });
});

/*
 * The file carries the realm's numbers; the words are `shared/items.ts`'s
 * reading of them, applied on load so a correction reaches an already
 * converted realm without a rebuild.
 */
describe('reading an item kind back off disk', () => {
  const graph = (() => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-world-'));
    const file = path.join(dir, 'rooms.jsonl.gz');
    const body =
      JSON.stringify({
        v: 6,
        source: 'test',
        rooms: 0,
        generatedAt: 'x',
        items: [
          {
            id: 100,
            n: 'quarterstaff',
            type: 1,
            worn: 1,
            wpn: { min: 2, max: 12, spd: 1200, str: 30, kind: 1 }
          },
          {
            id: 745,
            n: 'blades of balance',
            type: 1,
            wpn: { min: 8, max: 32, spd: 2100, str: 50, kind: 3 }
          },
          { id: 336, n: 'padded boots', type: 0, worn: 5, arm: { ac: 10, dr: 1, kind: 1 } },
          { id: 500, n: 'scroll of flash', type: 9, uses: 1 },
          { id: 7, n: 'brass key' },
          { id: 1656, n: 'morningstar ring', type: 0, worn: 13 },
          { id: 8, n: 'odd thing', type: 42, worn: 18 }
        ]
      }) + '\n';
    fs.writeFileSync(file, zlib.gzipSync(body));
    const loaded = WorldGraph.load(file);
    fs.rmSync(dir, { recursive: true, force: true });
    return loaded;
  })();

  it('names a weapon, its slot and its skill', () => {
    expect(graph.item(100)).toEqual({
      id: 100,
      name: 'quarterstaff',
      kind: 'weapon',
      slot: 'Weapon Hand',
      worn: 1,
      /*
       * `WeaponType` names two axes — handedness and damage kind — and was read
       * as one, so a quarterstaff said `staff` and nothing in the table said it
       * needs both hands. See `WEAPON_CLASS`.
       */
      weapon: {
        min: 2,
        max: 12,
        speed: 1200,
        strength: 30,
        type: 'two-handed blunt',
        hands: 2,
        kind: 1
      }
    });
  });

  // MajorMUD v1.11p's export states no `Worn` on any weapon (issue 24).
  it('puts a weapon that states no slot in the weapon hand', () => {
    expect(graph.item(745)).toMatchObject({ kind: 'weapon', slot: 'Weapon Hand', worn: 1 });
    expect(graph.itemsWornIn(1).map((item) => item.name)).toContain('blades of balance');
  });

  // MajorMUD v1.11p states 13 on 13 rings (Soul's morningstar ring, 2027-01-02).
  it('reads the second finger code as the finger', () => {
    expect(graph.item(1656)).toMatchObject({ slot: 'Finger', worn: 4 });
    expect(graph.itemsWornIn(4).map((item) => item.name)).toContain('morningstar ring');
  });

  it('names armour, its slot and its material', () => {
    expect(graph.item(336)).toEqual({
      id: 336,
      name: 'padded boots',
      kind: 'armour',
      slot: 'Feet',
      worn: 5,
      // Class 1 is the whole cloth category — padded, cotton, silk, robes —
      // and neither `padded` nor MMUD-Explorer's `Silk` was true of it.
      armour: { ac: 10, dr: 1, material: 'cloth', kind: 1 }
    });
  });

  it('carries a use count and nothing invented beside it', () => {
    expect(graph.item(500)).toEqual({ id: 500, name: 'scroll of flash', kind: 'scroll', uses: 1 });
  });

  it('says nothing for an item the file says nothing about', () => {
    expect(graph.item(7)).toEqual({ id: 7, name: 'brass key' });
  });

  /*
   * A number the sample never showed is not given a word — but the number is
   * kept, because a listing that names an item carrying it can still teach
   * what the server prints for it (`shared/lore.ts`, `SlotLoreEntry`).
   */
  it('leaves an unrecognised kind or slot unnamed, and keeps the code', () => {
    expect(graph.item(8)).toEqual({ id: 8, name: 'odd thing', worn: 18 });
  });
});

/*
 * A glyph beside a room's name is a claim, made the moment the name is
 * printed — before the room resolves — so it is only made when every room
 * bearing the name agrees.
 */
describe('what kind of place a room name is', () => {
  const graph = (() => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-world-'));
    const file = path.join(dir, 'rooms.jsonl.gz');
    const body =
      [
        JSON.stringify({
          v: 7,
          source: 'test',
          rooms: 4,
          generatedAt: 'x',
          items: [{ id: 12, n: 'lantern' }],
          shops: [
            { id: 1, n: 'Bank of Godfrey', items: [], t: 7 },
            { id: 2, n: 'General Store', items: [12], t: 10 },
            { id: 3, n: 'Temple', items: [12], t: 5 }
          ],
          mobs: [{ n: 'giant rat', hp: 20 }],
          spells: [{ id: 1, n: 'Heal', short: 'heal', level: 2, mana: 4 }]
        }),
        JSON.stringify({ m: 1, r: 1, n: 'Bank', s: 1 }),
        JSON.stringify({ m: 1, r: 2, n: 'Bank', s: 1 }),
        JSON.stringify({ m: 1, r: 3, n: 'Square', s: 2 }),
        JSON.stringify({ m: 1, r: 4, n: 'Square' }),
        JSON.stringify({ m: 1, r: 5, n: 'Chapel', s: 3 })
      ].join('\n') + '\n';
    fs.writeFileSync(file, zlib.gzipSync(body));
    const loaded = WorldGraph.load(file);
    fs.rmSync(dir, { recursive: true, force: true });
    return loaded;
  })();

  it('names the kind when every room bearing the name agrees', () => {
    expect(graph.placeAmong(graph.findByName('Bank'))).toEqual({
      kind: 'bank',
      shop: 'Bank of Godfrey'
    });
    expect(graph.placeAmong(graph.findByName('Chapel'))).toEqual({
      kind: 'temple',
      shop: 'Temple'
    });
    expect(graph.shop(1)?.kind).toBe('bank');
    // Kept for its kind alone: it stocks nothing.
    expect(graph.shop(1)?.items).toEqual([]);
  });

  it('claims nothing when they disagree, or when there is no such room', () => {
    expect(graph.placeAmong(graph.findByName('Square'))).toBeUndefined();
    expect(graph.placeAmong(graph.findByName('Nowhere'))).toBeUndefined();
  });

  it('lists every name it knows, lower-cased, for the console to recognise', () => {
    expect(graph.names()).toEqual({
      items: ['lantern'],
      mobs: ['giant rat'],
      spells: ['heal'],
      races: [],
      classes: [],
      // Multi-word only, and both fixture rooms are called `Bank` or `Square`.
      rooms: []
    });
  });
});

describe('the commands a room named this takes', () => {
  const withRooms = (rooms: Array<Record<string, unknown>>): WorldGraph => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'world-exits-'));
    const file = path.join(dir, 'rooms.jsonl.gz');
    const body =
      [
        JSON.stringify({ v: 11, source: 'test', rooms: rooms.length, generatedAt: 'x' }),
        ...rooms.map((room) => JSON.stringify(room))
      ].join('\n') + '\n';
    fs.writeFileSync(file, zlib.gzipSync(body));
    const loaded = WorldGraph.load(file);
    fs.rmSync(dir, { recursive: true, force: true });
    return loaded;
  };

  it('answers with the realm’s own first phrasing', () => {
    const graph = withRooms([
      { m: 1, r: 1, n: 'Sewer Grate', x: { d: { m: 1, r: 2, i: 'Text: go manhole, go man' } } }
    ]);
    expect(graph.roomCommandsAmong(graph.findByName('Sewer Grate'))).toEqual(['go manhole']);
  });

  /*
   * Paradigm 12/1075 has one exit, `sw`, and the way down is in its text block
   * alone; reading the exits alone left it with no button. The `Text:` exit
   * and the lever are added here to fix the order: exits, then the block.
   */
  it('answers with the words the room’s text block takes, after its exits', () => {
    const graph = withRooms([
      {
        m: 12,
        r: 1075,
        n: 'Scorching Desert, Sinkhole',
        x: { sw: { m: 12, r: 687 }, d: { m: 12, r: 9, i: 'Text: go crack' } },
        cmd: [
          { say: ['dive sinkhole', 'jump sinkhole', 'go sinkhole'], to: '12/2224' },
          { say: ['pull lever'], opens: { room: '12/1075', direction: 'e' } }
        ]
      }
    ]);
    expect(graph.roomCommandsAmong(graph.findByName('Scorching Desert, Sinkhole'))).toEqual([
      'go crack',
      'dive sinkhole',
      'pull lever'
    ]);
  });

  it('refuses a name whose rooms’ text blocks disagree', () => {
    const graph = withRooms([
      { m: 1, r: 1, n: 'Oasis', cmd: [{ say: ['dive pool'] }] },
      { m: 1, r: 2, n: 'Oasis' }
    ]);
    expect(graph.roomCommandsAmong(graph.findByName('Oasis'))).toBeUndefined();
  });

  it('says nothing for a room whose exits carry no command', () => {
    const graph = withRooms([{ m: 1, r: 1, n: 'Town Square', x: { n: { m: 1, r: 2 } } }]);
    expect(graph.roomCommandsAmong(graph.findByName('Town Square'))).toBeUndefined();
  });

  it('refuses a name whose rooms disagree', () => {
    const graph = withRooms([
      { m: 1, r: 1, n: 'Town Gates', x: { d: { m: 1, r: 3, i: 'Text: go manhole' } } },
      { m: 1, r: 2, n: 'Town Gates', x: { d: { m: 1, r: 4, i: 'Text: go hatch' } } }
    ]);
    expect(graph.roomCommandsAmong(graph.findByName('Town Gates'))).toBeUndefined();
  });

  /*
   * Agreement is the test, not uniqueness: two rooms of one name that offer
   * the same way onward answer the same thing whichever one you are in.
   */
  it('answers when several rooms of the name agree', () => {
    const graph = withRooms([
      { m: 1, r: 1, n: 'Sewer Grate', x: { d: { m: 1, r: 3, i: 'Text: go manhole' } } },
      { m: 1, r: 2, n: 'Sewer Grate', x: { d: { m: 1, r: 4, i: 'Text: go manhole' } } }
    ]);
    expect(graph.roomCommandsAmong(graph.findByName('Sewer Grate'))).toEqual(['go manhole']);
  });

  it('says nothing about a room the realm does not have', () => {
    expect(withRooms([]).roomCommandsAmong([])).toBeUndefined();
  });
});

/*
 * The realm's `Spells` table is every *effect* the engine has, not a
 * spellbook: 848 of the shipped realm's 2,094 rows state no level, mana,
 * energy or abbreviation because nobody casts them. Linked on sight they turn
 * prose into false spells — `Encumbrance:` in an inventory listing offered a
 * card reading "encumbrance · SPELL · Lasts 1", off the effect row behind
 * being overloaded (id 1236).
 */
describe('only castable spells are offered to the console', () => {
  const withSpells = (spells: unknown[]): WorldGraph => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'world-castable-'));
    const file = path.join(dir, 'rooms.jsonl.gz');
    const body =
      [
        JSON.stringify({ v: 7, source: 'test', rooms: 1, generatedAt: 'x', spells }),
        JSON.stringify({ m: 1, r: 1, n: 'Square' })
      ].join('\n') + '\n';
    fs.writeFileSync(file, zlib.gzipSync(body));
    const loaded = WorldGraph.load(file);
    fs.rmSync(dir, { recursive: true, force: true });
    return loaded;
  };

  it('drops an effect row that states nothing a caster would need', () => {
    const graph = withSpells([
      { id: 1236, n: 'encumbrance', dur: 1 },
      { id: 900, n: 'breathes a jet of frost' },
      { id: 901, n: 'food' }
    ]);
    expect(graph.names().spells).toEqual([]);
  });

  /*
   * Any one of the four signals is enough, and it has to be: `harm` and `mend`
   * carry no abbreviation on the shipped realm and are real spells, kept by
   * their level and mana.
   */
  it('keeps a spell that states any one of level, mana, energy or abbreviation', () => {
    expect(withSpells([{ id: 1, n: 'Magic Missile', short: 'mmis' }]).names().spells).toEqual([
      'magic missile'
    ]);
    expect(withSpells([{ id: 12, n: 'harm', level: 1, mana: 1 }]).names().spells).toEqual(['harm']);
    expect(withSpells([{ id: 13, n: 'zap', energy: 500 }]).names().spells).toEqual(['zap']);
  });

  /*
   * The filter governs what is underlined without being asked, and nothing
   * else: somebody who types `encumbrance` into the Reference card is asking,
   * and the realm's answer is the one to give.
   */
  it('still answers a search for one by name', () => {
    const graph = withSpells([{ id: 1236, n: 'encumbrance', dur: 1 }]);
    expect(graph.searchSpells('encumbrance').map((spell) => spell.name)).toEqual(['encumbrance']);
  });
});

/*
 * MegaMUD's Avoid, from the realm data: a name every row of which states no
 * attack, or no experience. The sleazy shopkeeper is both (2026-10-04).
 */
describe('a monster the realm data says to avoid', () => {
  const bite = { a: [[1, 1, 100, 8, 30, 1000, 0]] };
  const statue = { n: 'obsidian statue', hp: 300, i: [347], d: 'h', pf: [bite] };
  function withMobs(version: number, mobs?: object[]): WorldGraph {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'world-avoid-'));
    const file = path.join(dir, 'rooms.jsonl.gz');
    const header = JSON.stringify({
      v: version,
      source: 'test',
      rooms: 1,
      generatedAt: 'x',
      mobs: mobs ?? [
        { n: 'sleazy shopkeeper', hp: 100, i: [348], d: 'h' },
        { n: 'cocoon', hp: 150, i: [40], d: 'p', xp: 20 },
        statue,
        { n: 'thug', hp: 40, i: [9], d: 'h', xp: 30, pf: [bite] },
        {
          n: 'giant rat',
          hp: 20,
          i: [1, 2],
          d: 'h',
          pf: [bite],
          rw: [
            { hp: 10, p: 0, d: 'h' },
            { hp: 20, p: 0, d: 'h', xp: 5 }
          ]
        }
      ]
    });
    const body = [header, JSON.stringify({ m: 1, r: 1, n: 'Square' })].join('\n') + '\n';
    fs.writeFileSync(file, zlib.gzipSync(body));
    const loaded = WorldGraph.load(file);
    fs.rmSync(dir, { recursive: true, force: true });
    return loaded;
  }

  it('avoids a monster with no attacks, or one worth nothing', () => {
    const graph = withMobs(55);
    expect(graph.mob('sleazy shopkeeper')?.avoid).toBe('no-experience');
    expect(graph.mob('obsidian statue')?.avoid).toBe('no-experience');
    expect(graph.mob('cocoon')?.avoid).toBe('no-attacks');
    expect(graph.mob('thug')?.avoid).toBeUndefined();
    expect(graph.buildMobEntity('sleazy shopkeeper').avoid).toBe('no-experience');
  });

  it('avoids a name only where every row agrees', () => {
    expect(withMobs(55).mob('giant rat')?.avoid).toBeUndefined();
  });

  /* A file older than the column says nothing, which is not *nothing to gain*. */
  it('says nothing on a file written before the columns', () => {
    const graph = withMobs(11);
    expect(graph.mob('sleazy shopkeeper')?.avoid).toBeUndefined();
    expect(graph.mob('obsidian statue')?.avoid).toBeUndefined();
  });

  /* A derivative built without the EXP column states none anywhere. */
  it('says nothing about worth on a realm with no experience column', () => {
    expect(withMobs(55, [statue]).mob('obsidian statue')?.avoid).toBeUndefined();
  });
});

/*
 * Format 20: how a monster fights, read back off the file and handed to its
 * entity with every spell it names resolved — the shape `menace.ts` weighs.
 */
describe('how a monster fights, read back', () => {
  function withProfiles(version: number): WorldGraph {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'world-profiles-'));
    const file = path.join(dir, 'rooms.jsonl.gz');
    const header = JSON.stringify({
      v: version,
      source: 'test',
      rooms: 1,
      generatedAt: 'x',
      mobs: [
        {
          n: 'guardsman',
          hp: 200,
          d: 'h',
          ds: 888,
          pf: [
            {
              a: [
                [1, 0.85, 80, 8, 30, 1000, 583],
                [2, 0.15, 5429, 1, 30, 1000]
              ],
              c: [[66, 0.1, 12]]
            }
          ]
        },
        { n: 'old man', hp: 10, d: 'p' }
      ],
      spells: [
        { id: 66, n: 'hold person', tg: 8, dur: 4, res: 2, ab: [[74, 0]] },
        { id: 583, n: 'knockdown', ab: [[74, 1]] },
        { id: 888, n: 'calls for aid', ab: [[12, 13]] }
      ]
    });
    const body = [header, JSON.stringify({ m: 1, r: 1, n: 'Square' })].join('\n') + '\n';
    fs.writeFileSync(file, zlib.gzipSync(body));
    const loaded = WorldGraph.load(file);
    fs.rmSync(dir, { recursive: true, force: true });
    return loaded;
  }

  it('loads the profiles and whether a spell can be resisted', () => {
    const graph = withProfiles(20);
    expect(graph.mob('guardsman')?.profiles).toEqual([
      {
        attacks: [
          { kind: 'melee', chance: 0.85, accuracy: 80, min: 8, max: 30, energy: 1000, onHit: 583 },
          { kind: 'spell', chance: 0.15, spell: 5429, castChance: 1, level: 30, energy: 1000 }
        ],
        casts: [{ spell: 66, chance: 0.1, level: 12 }]
      }
    ]);
    expect(graph.spellById(66)?.resist).toBe(2);
    expect(graph.spellById(583)?.resist).toBeUndefined();
  });

  /* Two absences: a file written with profiles that states none for a name
     is saying it fights with nothing; a file written before them says
     nothing at all, which is weighed as unknown rather than as harmless. */
  it('tells a name that fights with nothing from a file that says nothing', () => {
    expect(withProfiles(20).mob('old man')?.profiles).toEqual([]);
    expect(withProfiles(19).mob('old man')?.profiles).toBeUndefined();
  });

  it('hands the entity its profiles and every spell they or its death name', () => {
    const entity = withProfiles(20).buildMobEntity('guardsman');
    expect(entity.profiles).toHaveLength(1);
    expect(
      Object.keys(entity.spells ?? {})
        .map(Number)
        .sort((a, b) => a - b)
    ).toEqual([66, 583, 888]);
    expect(entity.spells?.[66]?.name).toBe('hold person');
    // Spell 5429 is named by the profile and absent from this file: no entry,
    // rather than one invented for it.
    expect(entity.spells?.[5429]).toBeUndefined();
  });
});

/*
 * *Where do I find one of these* — the reverse of `Rooms.NPC` and
 * `Rooms.Lair`, which the world file has carried since it began and which
 * nothing could read backwards.
 */
describe('where the realm puts a monster', () => {
  function withPlacements(): WorldGraph {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-spawns-'));
    const file = path.join(dir, 'rooms.jsonl.gz');
    const header = JSON.stringify({
      v: 9,
      source: 'test',
      rooms: 5,
      generatedAt: 'x',
      mobs: [
        { n: 'wounded messenger', hp: 9999, i: [243], d: 'p' },
        { n: 'snow cat', hp: 300, i: [70, 71], d: 'h' },
        { n: 'healer', hp: 40, i: [47], d: 'p' },
        { n: 'summoned wisp', hp: 5, i: [900], d: 'h' }
      ]
    });
    const rooms = [
      // The resident, and a lair in the same room: two claims, and `npc` is
      // the specific one.
      { m: 1, r: 527, n: 'Temple Healer', x: {}, npc: 243, lair: '(Max 1): 47,[2-16-16-1]' },
      // Three rooms of one name, and one of another: the group is the name.
      { m: 2, r: 1, n: 'Snowy Plains', x: {}, lair: '(Max 2): 70,[6-30-31-2]' },
      { m: 2, r: 2, n: 'Snowy Plains', x: {}, lair: '(Max 2): 71,[6-30-31-2]' },
      { m: 2, r: 3, n: 'Snowy Plains', x: {}, lair: '(Max 3): 70,[6-30-31-3]' },
      { m: 2, r: 9, n: 'Ice Field', x: {}, lair: '(Max 2): 70,[6-30-31-2]' }
    ];
    fs.writeFileSync(
      file,
      zlib.gzipSync([header, ...rooms.map((room) => JSON.stringify(room))].join('\n') + '\n')
    );
    const graph = WorldGraph.load(file);
    fs.rmSync(dir, { recursive: true, force: true });
    return graph;
  }

  /* The reported case: search a name, see the room, walk there. */
  it('names the room a resident lives in, as one place', () => {
    const world = withPlacements();
    const places = world.mobPlaces(world.mob('wounded messenger')!);
    expect(places).toEqual({
      rooms: 1,
      lairRooms: 0,
      more: 0,
      spawns: [
        {
          via: 'npc',
          roomName: 'Temple Healer',
          count: 1,
          rooms: [{ map: 1, room: 527 }],
          max: null
        }
      ]
    });
  });

  /*
   * A name resolving to several of the realm's rows is one monster, and every
   * row's placements are its placements — `snow cat` is ids 70 and 71.
   */
  it('groups by room name, and counts the rooms behind each', () => {
    const world = withPlacements();
    const places = world.mobPlaces(world.mob('snow cat')!)!;
    expect(places.rooms).toBe(4);
    expect(places.more).toBe(0);
    // Every lair room, for the find; the messenger's room is its home, not a lair of it.
    expect(places.lairRooms).toBe(4);
    expect(world.lairRoomsOf(world.mob('snow cat')!).sort()).toEqual(['2/1', '2/2', '2/3', '2/9']);
    expect(world.lairRoomsOf(world.mob('healer')!)).toEqual(['1/527']);
    expect(world.lairRoomsOf(world.mob('wounded messenger')!)).toEqual([]);
    expect(world.mobPlaces(world.mob('wounded messenger')!)?.lairRooms).toBe(0);
    expect(places.spawns.map((spawn) => [spawn.roomName, spawn.count])).toEqual([
      // Widest spread first: it is where the thing is most likely to be.
      ['Snowy Plains', 3],
      ['Ice Field', 1]
    ]);
    // Every address is kept, so a group of several is a choice rather than a
    // guess at which of them was meant.
    expect(places.spawns[0]!.rooms).toEqual([
      { map: 2, room: 1 },
      { map: 2, room: 2 },
      { map: 2, room: 3 }
    ]);
  });

  /* A figure the rows disagree about is no figure. */
  it('states the slot count only where the group agrees on one', () => {
    const world = withPlacements();
    const places = world.mobPlaces(world.mob('snow cat')!)!;
    // Snowy Plains is two rooms at Max 2 and one at Max 3.
    expect(places.spawns[0]!.max).toBeNull();
    expect(places.spawns[1]!.max).toBe(2);
  });

  /*
   * One room reached both ways is one place, and the resident wins: the realm
   * saying a creature lives here is a stronger claim than its being one
   * candidate for a regeneration slot.
   */
  it('folds a room that is both a lair and a home, keeping the home', () => {
    const world = withPlacements();
    const healer = world.mobPlaces(world.mob('healer')!)!;
    expect(healer.spawns.map((spawn) => spawn.via)).toEqual(['lair']);
    const messenger = world.mobPlaces(world.mob('wounded messenger')!)!;
    expect(messenger.rooms).toBe(1);
    expect(messenger.spawns.map((spawn) => spawn.via)).toEqual(['npc']);
  });

  /*
   * Undefined rather than an empty list: 153 of the shipped realm's 1,514
   * names are summoned or scripted in, and *no rooms* would read as a claim
   * that the thing is nowhere.
   */
  it('answers nothing for a monster the realm places in no room', () => {
    const world = withPlacements();
    expect(world.mobPlaces(world.mob('summoned wisp')!)).toBeUndefined();
  });

  /* A truncated answer that reads as a whole one is the lie a cap can tell. */
  it('caps the groups and the rooms in one, and says how many it left out', () => {
    const world = withPlacements();
    const places = world.mobPlaces(world.mob('snow cat')!, 1, 2)!;
    expect(places.spawns).toHaveLength(1);
    expect(places.more).toBe(1);
    // The count is every room, whether or not the list holds it.
    expect(places.spawns[0]!.count).toBe(3);
    expect(places.spawns[0]!.rooms).toHaveLength(2);
    // And the total is the rooms, not the groups.
    expect(places.rooms).toBe(4);
  });
});

/*
 * `Rooms.Placed` read the other way — format 42: the fourth answer to *where
 * does this come from*, in the shape a monster's placements are answered in.
 */
describe('where the realm puts an item', () => {
  const world = (): WorldGraph =>
    makeWorld(
      [
        { m: 1, r: 1, n: 'Boat Launch', x: {}, pl: [690] },
        { m: 3, r: 2, n: 'Riverbank', x: {}, pl: [690, 938] },
        { m: 3, r: 1, n: 'Riverbank', x: {}, pl: [690] },
        { m: 4, r: 1, n: 'Empty Field', x: {} },
        // A name two rows share, the first placed nowhere: `yellow bone portal`'s shape.
        { m: 5, r: 1, n: 'Bone Dock', x: {}, pl: [1807] },
        // And one that is loot and furniture both: the Treasure Room's `wooden box`.
        { m: 6, r: 1, n: 'Treasure Room', x: {}, pl: [1809] }
      ],
      {
        items: [
          { id: 690, n: 'log raft' },
          { id: 938, n: 'slag sign', ngt: 1 },
          { id: 12, n: 'lantern' },
          { id: 1749, n: 'yellow bone portal', ngt: 1 },
          { id: 1807, n: 'yellow bone portal', ngt: 1 },
          { id: 907, n: 'wooden box', price: 150 },
          { id: 1809, n: 'wooden box', ngt: 1, price: 1 },
          // Paradigm's `ancient scroll`: one row `Magical`, the other not.
          { id: 1007, n: 'ancient scroll', ab: [[28, 1]] },
          { id: 1568, n: 'ancient scroll' }
        ]
      },
      42
    );

  it('groups the rooms by name, widest spread first, in the map’s own order', () => {
    expect(world().itemPlaces([690])).toEqual({
      more: 0,
      groups: [
        {
          roomName: 'Riverbank',
          count: 2,
          rooms: [
            { map: 3, room: 1 },
            { map: 3, room: 2 }
          ]
        },
        { roomName: 'Boat Launch', count: 1, rooms: [{ map: 1, room: 1 }] }
      ]
    });
  });

  it('answers the lookup with it, and leaves an item placed nowhere alone', () => {
    const found = world().lookup('l');
    const raft = found.items.find((item) => item.name === 'log raft');
    expect(raft?.placed?.groups.map((group) => group.count)).toEqual([2, 1]);
    expect(raft?.placed).not.toHaveProperty('fixed');
    const lantern = found.items.find((item) => item.name === 'lantern');
    expect(lantern).toBeDefined();
    expect(lantern).not.toHaveProperty('placed');
    // A copy: the row every lookup shares is never written into.
    expect(world().item(690)).not.toHaveProperty('placed');
  });

  /* `mobPlaces`' rule: every row behind the name, not the lookup's first. */
  it('answers for every row a name holds, and says when none of it can be taken', () => {
    const portal = world()
      .lookup('yellow bone portal')
      .items.find((item) => item.name === 'yellow bone portal');
    expect(portal?.placed?.groups.map((group) => group.roomName)).toEqual(['Bone Dock']);
    expect(portal?.placed?.fixed).toBe(true);
  });

  it('caps the groups and the rooms in one, and says how many it left out', () => {
    const places = world().itemPlaces([690], 1, 1)!;
    expect(places.groups).toHaveLength(1);
    expect(places.more).toBe(1);
    expect(places.groups[0]!.count).toBe(2);
    expect(places.groups[0]!.rooms).toHaveLength(1);
  });

  it('answers nothing for an item the realm places in no room', () => {
    expect(world().itemPlaces([12])).toBeUndefined();
  });

  /*
   * A name several rows share is settled by the room that places one of
   * them, as a lair settles a monster's row: the Treasure Room's box is its
   * fixed row, not the loot row the name answers with.
   */
  /* Format 79: what a worn copy negates, read back onto the carried entity. */
  it('carries the spells an item negates to its entity', () => {
    const graph = makeWorld(
      corridor(2),
      {
        items: [
          { id: 7, n: 'large silvery cross', neg: [101, 361] },
          { id: 8, n: 'plain cross' }
        ]
      },
      79
    );
    expect(graph.buildItemEntity('large silvery cross', {}).negates).toEqual([101, 361]);
    expect(graph.buildItemEntity('plain cross', {}).negates).toBeUndefined();
  });

  it('settles a shared name on the floor to the row the room places', () => {
    const graph = world();
    const box = graph.buildItemEntity('wooden box', {});
    expect(box.price).toBe(150);
    const here = graph.itemPlacedHere(box, graph.get(6, 1)!);
    expect(here).toMatchObject({ id: 1809, row: { id: 1809 }, gettable: false, price: 1 });
    expect(here.ids).toEqual([907, 1809]);
    // Anywhere else, the name keeps its rows and says nothing about which.
    expect(graph.itemPlacedHere(box, graph.get(4, 1)!)).toBe(box);
  });

  it("carries each row's use rules where the rows of a name differ in them", () => {
    const graph = world();
    const scroll = graph.buildItemEntity('ancient scroll', {});
    expect(scroll.variants).toEqual([{ abilities: [[28, 1]] }, {}]);
    // The box's two rows differ in price and gettable, never in who may use them.
    expect(graph.buildItemEntity('wooden box', {}).variants).toBeUndefined();
    expect(graph.buildItemEntity('log raft', {}).variants).toBeUndefined();
  });

  /*
   * Among several rows, one the realm offers no way to hold is never the one
   * held; a name with one row is that row, whatever its flag says — a script
   * hands over `acid gland`, which is `Gettable` 0.
   */
  it('reads a carried name past the furniture that shares it', () => {
    expect(world().itemIdNamed('wooden box')).toBe(907);
    expect(world().itemIdNamed('yellow bone portal')).toBeNull();
    expect(world().itemIdNamed('slag sign')).toBe(938);
  });
});

describe('building entities', () => {
  /** A world with one item, one monster and a shop, for the joins. */
  const built = (): WorldGraph => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-world-'));
    const file = path.join(dir, 'rooms.jsonl.gz');
    const header = JSON.stringify({
      v: 18,
      source: 'test',
      rooms: 2,
      generatedAt: 'x',
      items: [
        {
          id: 7,
          n: 'padded helm',
          price: 120,
          enc: 4,
          type: 2,
          worn: 5,
          ngt: 1,
          ndr: 1,
          lim: 3
        },
        { id: 9, n: 'rusty key' },
        { id: 11, n: 'shiny bauble', price: 5 }
      ],
      mobs: [
        {
          n: 'giant rat',
          hp: 12,
          hi: 20,
          d: 'h',
          ac: 3,
          fol: 100,
          und: 1,
          drops: ['shiny bauble'],
          ty: [2],
          dmg: 6,
          cast: [41],
          ds: 99
        },
        { n: 'mariana', hp: 40, d: 'p' }
      ],
      shops: [{ id: 202, t: 1, i: [] }]
    });
    const rooms = [
      {
        m: 1,
        r: 1,
        n: "Mariana's Clothing",
        s: 202,
        npc: 500,
        x: { e: { m: 1, r: 2, i: 'Key: 9' } }
      },
      { m: 1, r: 2, n: 'Back Room', li: -50, x: {} }
    ];
    const body = [header, ...rooms.map((r) => JSON.stringify(r))].join('\n') + '\n';
    fs.writeFileSync(file, zlib.gzipSync(body));
    const graph = WorldGraph.load(file);
    fs.rmSync(dir, { recursive: true, force: true });
    return graph;
  };

  describe('an item', () => {
    it('joins the realm’s row and keeps what the listing observed', () => {
      const item = built().buildItemEntity('padded helm', {
        slot: 'Head',
        equipped: true,
        charges: 2
      });
      expect(item).toMatchObject({
        name: 'padded helm',
        source: 'hybrid',
        slot: 'Head',
        equipped: true,
        charges: 2,
        id: 7,
        price: 120,
        encumbrance: 4,
        wornSlotCode: 5,
        gettable: false,
        notDroppable: true,
        limit: 3
      });
    });

    /*
     * The dual-source rule. A derivative realm, an uncatalogued item, or a
     * session with no realm file at all: the entity is whole and says the
     * realm contributed nothing.
     */
    it('is whole for a name the realm has never heard of', () => {
      const item = built().buildItemEntity('gnarled widget', { slot: null });
      expect(item).toEqual({
        name: 'gnarled widget',
        source: 'wire',
        slot: null,
        equipped: false,
        charges: null
      });
      expect(item.price).toBeUndefined();
    });

    /* A shelf or a drop table is the realm alone, and says so — which is what
       lets a card distinguish "the realm says this shop stocks it" from "this
       is in your pack". */
    it('is mdb where nothing was observed against it', () => {
      expect(built().buildItemEntity('padded helm').source).toBe('mdb');
    });
  });

  describe('a monster', () => {
    it('joins the realm’s row and resolves its drops to entities', () => {
      const mob = built().buildMobEntity('giant rat', { charmed: true });
      expect(mob).toMatchObject({
        name: 'giant rat',
        rawName: 'giant rat',
        source: 'hybrid',
        charmed: true,
        disposition: 'hostile',
        hp: 20,
        span: [12, 20],
        armour: 3,
        follows: 100,
        undead: true,
        realmType: 2
      });
      // Resolved, not a bare name: choosing a target by what it carries is
      // the question a string could not answer.
      expect(mob.drops?.[0]).toMatchObject({ name: 'shiny bauble', price: 5, source: 'mdb' });
    });

    /* Uncatalogued, and therefore not safe: a null disposition is never read
       as passive, and attacking it is not known to be free. */
    it('is whole and unplaced for a monster the realm cannot name', () => {
      const mob = built().buildMobEntity('thing from the deep');
      expect(mob).toEqual({
        name: 'thing from the deep',
        rawName: 'thing from the deep',
        source: 'wire',
        charmed: false,
        disposition: null,
        uncertain: false,
        costly: 'never'
      });
    });

    /* `MobNameModifierType` hangs a word off either end, so the room's
       spelling and the table's differ — and a command must use the room's. */
    it('keeps the wire’s spelling beside the realm’s', () => {
      const mob = built().buildMobEntity('large giant rat');
      expect(mob.rawName).toBe('large giant rat');
      expect(mob.name).toBe('giant rat');
      expect(mob.source).toBe('hybrid');
    });
  });

  describe('the creature a room holds', () => {
    /* `Rooms.NPC` joined to the room's own shop — the only sound source for a
       role, since `Monsters.Type` was measured and does not say. */
    it('names the shopkeeper from the room’s shop, not from the monster row', () => {
      const graph = built();
      const room = graph.get(1, 1)!;
      expect(room.npcId).toBe(500);
      // The row is not in this fixture's monster index, so nothing is claimed.
      expect(graph.buildNpcEntity(room)).toBeNull();
    });

    it('is null for a room the realm ties nobody to', () => {
      const graph = built();
      expect(graph.buildNpcEntity(graph.get(1, 2)!)).toBeNull();
    });
  });

  describe('the ways out', () => {
    it('joins the destination, its name and the key the passage wants', () => {
      const graph = built();
      const exits = graph.buildExitEntities(
        [{ direction: 'e', note: 'closed gate' }],
        graph.get(1, 1)
      );
      expect(exits[0]).toMatchObject({
        direction: 'e',
        note: 'closed gate',
        targetMap: 1,
        targetRoom: 2,
        targetName: 'Back Room',
        // The realm records the far side as dark; the phrase the server prints
        // on arrival is a different claim and is not this.
        dark: true
      });
      expect(exits[0]?.keyItem).toMatchObject({ name: 'rusty key' });
    });

    /*
     * The wire leads. An exit the server printed is real whatever the realm
     * says, so a direction the realm does not know still produces an entity —
     * with the destination left null rather than invented.
     */
    it('keeps an exit the realm knows nothing about', () => {
      const graph = built();
      const exits = graph.buildExitEntities([{ direction: 'w', note: null }], graph.get(1, 1));
      expect(exits[0]).toEqual({
        direction: 'w',
        note: null,
        targetMap: null,
        targetRoom: null,
        targetName: null,
        requirement: null
      });
    });

    it('works with no realm room at all', () => {
      const exits = built().buildExitEntities([{ direction: 'n', note: null }], null);
      expect(exits).toHaveLength(1);
      expect(exits[0]?.targetRoom).toBeNull();
    });
  });
});

/**
 * The quest book's joins: a step's room named, and its items placed.
 *
 * `indexQuests` names every item a step demands and stops there — a quest item
 * is not in `neededItems`, so `indexItems` gives most of them no `shops` and no
 * `mobs`. `WorldGraph.quests()` joins the two indexes the file already holds,
 * and these hold both halves of that join and the refusal in between.
 */
describe('the quest book’s item and room joins', () => {
  /** A world with one room, one shop, one monster and one quest step. */
  function questWorld(step: Record<string, unknown>): WorldGraph {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-quests-'));
    const file = path.join(dir, 'rooms.jsonl.gz');
    const header = JSON.stringify({
      v: 25,
      source: 'test',
      rooms: 1,
      generatedAt: 'x',
      items: [
        { id: 10, n: 'adamant ore' },
        { id: 11, n: 'serpent ring' },
        { id: 12, n: 'quest token' }
      ],
      shops: [{ id: 1, n: 'Stonemill General', items: [10], t: 0 }],
      mobs: [{ n: 'hanging cocoon', hp: 400, drops: ['serpent ring'] }],
      quests: [{ id: 131, name: 'TestQuest', steps: [step] }]
    });
    const body =
      [header, JSON.stringify({ m: 1, r: 5, n: 'Temple of Ashes', x: {} })].join('\n') + '\n';
    fs.writeFileSync(file, zlib.gzipSync(body));
    const graph = WorldGraph.load(file);
    fs.rmSync(dir, { recursive: true, force: true });
    return graph;
  }

  const bare = { block: 1, say: [], needs: [], takes: [], gives: [] };

  it('names the room a step’s NPC stands in', () => {
    const graph = questWorld({ ...bare, who: 'Morukai', room: '1/5' });
    expect(graph.quests()[0]?.steps[0]?.place).toBe('Temple of Ashes');
  });

  it('leaves a room the realm no longer has unnamed, keeping its address', () => {
    const graph = questWorld({ ...bare, who: 'Morukai', room: '9/9999' });
    const step = graph.quests()[0]?.steps[0];
    expect(step?.room).toBe('9/9999');
    expect(step?.place).toBeUndefined();
  });

  it('finds the shop that stocks an item the step demands', () => {
    const graph = questWorld({
      ...bare,
      needs: [{ kind: 'carry', item: 10, name: 'adamant ore' }],
      takes: [{ id: 10, name: 'adamant ore' }]
    });
    const sources = graph.quests()[0]?.steps[0]?.sources;
    expect(sources).toEqual([{ id: 10, shops: ['Stonemill General'] }]);
  });

  /*
   * The half that matters most: `serpent ring` is in no shop's stock and has no
   * `mobs` of its own, because `indexItems` was never asked for it. The monster
   * index names it, and the match is on the name the realm gave both.
   */
  it('finds the monster that drops an item the item index does not place', () => {
    const graph = questWorld({
      ...bare,
      takes: [{ id: 11, name: 'serpent ring' }]
    });
    expect(graph.quests()[0]?.steps[0]?.sources).toEqual([{ id: 11, mobs: ['hanging cocoon'] }]);
  });

  it('says nothing at all about an item the realm places nowhere', () => {
    const graph = questWorld({
      ...bare,
      takes: [{ id: 12, name: 'quest token' }]
    });
    // Not an empty record and not a "no known source" string: the name and
    // stop, which is what `localMap` already does for a key with no source.
    expect(graph.quests()[0]?.steps[0]?.sources).toBeUndefined();
  });

  it('states an item once when the step both checks it and takes it', () => {
    const graph = questWorld({
      ...bare,
      needs: [{ kind: 'carry', item: 10, name: 'adamant ore' }],
      takes: [{ id: 10, name: 'adamant ore' }],
      gives: []
    });
    expect(graph.quests()[0]?.steps[0]?.sources).toHaveLength(1);
  });

  it('computes the join once and hands back the same book', () => {
    const graph = questWorld({ ...bare, who: 'Morukai', room: '1/5' });
    expect(graph.quests()).toBe(graph.quests());
  });

  describe('on the realm that ships', () => {
    const REALM = path.resolve('resources/world/paradigm.jsonl.gz');
    const realm = fs.existsSync(REALM) ? WorldGraph.load(REALM) : null;
    /*
     * On the realm being *present*, never on it having quests. Gating on the
     * subject means a build that stopped assembling quests altogether skips
     * every assertion below and the suite stays green — which is the shape of
     * a check that can only ever agree with the code.
     */
    const has = realm !== null && realm.size > 0;

    it.runIf(has)('assembles a book at all, which the rest of these assume', () => {
      expect(realm!.quests().length).toBeGreaterThan(20);
    });

    it.runIf(has)('places a real share of what the quests ask for', () => {
      let wanted = 0;
      let placed = 0;
      for (const quest of realm!.quests()) {
        for (const step of quest.steps) {
          /*
           * Counted the way `itemsDemanded` counts — every route's, and
           * `lack` with the rest. Reading the step's own `needs` for
           * `carry` alone counted 73 against 82 sources, which is two different
           * sets compared as one: the ceiling below is an arithmetic check on
           * the join, and it can only hold while both sides ask one question.
           */
          const ids = new Set<number>();
          for (const way of [step, ...(step.ways ?? [])]) {
            for (const gate of way.needs) {
              if (gate.kind === 'carry' || gate.kind === 'lack') ids.add(gate.item);
            }
            for (const item of way.takes) ids.add(item.id);
          }
          wanted += ids.size;
          placed += step.sources?.length ?? 0;
        }
      }
      /*
       * A figure, not a ratio: the point is that the join answers a real share
       * of the question and never more of it than was asked. It was 32 of 86
       * before the monsters' own drop lists were read from the other
       * direction, and it is 82 of 87 since format 39 added what a *script*
       * hands over — the five left are the silence, and on the stock realm
       * there is none left at all.
       */
      expect(wanted).toBeGreaterThan(50);
      expect(placed).toBeGreaterThan(wanted / 2);
      expect(placed).toBeLessThanOrEqual(wanted);
    });

    /*
     * The four the report named — format 39. Three are `giveitem` in a block a
     * monster's **death** runs and the fourth in one a cave answers, so until
     * the traversal was read for items the index held none of the first three
     * at all and placed none of the four: the Reference card said *Named in
     * the world data, with no further detail* about the things the quest had
     * just told the player to go and fetch.
     *
     * Against the realm that ships rather than a fixture, because the whole
     * failure was a conversion that dropped them: a fixture proves the reader
     * and this proves the file.
     */
    it.runIf(has)('names the Phoenix components and says where each is got', () => {
      const found = Object.fromEntries(
        (
          ['acid gland', 'unfertilized eggs', 'double-terminated quartz', 'cave roots'] as const
        ).map((name) => [name, realm!.lookup(name, 4).items.find((item) => item.name === name)])
      );
      // Named, with the realm's own weight — the half that read as missing.
      for (const [name, item] of Object.entries(found)) {
        expect(item, name).toBeDefined();
        expect(item!.encumbrance, name).toBeGreaterThan(0);
      }
      expect(found['acid gland']!.from).toEqual([
        {
          kind: 'killed',
          who: 'white jelly',
          room: '9/146',
          place: 'Slimy Sewer Tunnel, Drainage Pipe'
        }
      ]);
      expect(found['unfertilized eggs']!.from?.[0]?.who).toBe('queen ant');
      expect(found['double-terminated quartz']!.from?.[0]?.who).toBe('Leo the Quick');
      // The cave is the odd one: a word said in a room, and five spellings of it.
      const roots = found['cave roots']!.from?.[0];
      expect(roots?.kind).toBe('said');
      expect(roots?.room).toBe('9/500');
      expect(roots?.place).toBe('Earthy Cave');
      expect(roots?.say).toContain('get roots');
      // MajorMUD v1.11p reads `get roots` as its get command; `cut` is typed.
      expect(roots?.say?.[0]).toBe('cut roots');
    });

    /*
     * A block holds one line per class on the long chains, and those lines are
     * alternatives. Unioned into one step they said *be a Warrior and a
     * Witchunter*, *be level 22 and level 20*, and *take all fifteen classes'
     * perks* — which is a wrong answer, not a long one. `shareRoutes` keeps
     * them apart, and nothing but the realm that ships can prove it stayed
     * apart through the conversion.
     */
    it.runIf(has)('never states two classes or two levels as one step’s demands', () => {
      const contradictory = realm!
        .quests()
        .flatMap((quest) => quest.steps)
        .filter(
          (step) =>
            step.needs.filter((gate) => gate.kind === 'class').length > 1 ||
            step.needs.filter((gate) => gate.kind === 'level').length > 1
        );
      expect(contradictory).toEqual([]);
    });

    it.runIf(has)('hands the class routes back whole, each with its own reward', () => {
      const routed = realm!
        .quests()
        .flatMap((quest) => quest.steps)
        .filter((step) => step.ways !== undefined);
      // 23 of the shipped realm's 251 steps, across the three great chains and
      // seven shorter ones. A build that quietly stopped splitting them would
      // otherwise read as the book simply having got longer.
      expect(routed.length).toBeGreaterThan(10);
      // Every route names at most one class, and none is empty — an empty
      // route means "no extra condition", which `shareRoutes` folds away
      // rather than offering as a choice between something and nothing.
      for (const step of routed) {
        for (const way of step.ways ?? []) {
          expect(way.needs.filter((gate) => gate.kind === 'class').length).toBeLessThan(2);
          expect(way.needs.length + way.takes.length + way.gives.length).toBeGreaterThan(0);
        }
      }
    });

    /*
     * The three that state their level on every route and nothing on the line
     * the routes share. Read off `needs` alone they were quests with no level
     * requirement at all, which is the reassuring lie: a level-1 character
     * would have walked to a master assassin on the strength of a blank cell.
     */
    it.runIf(has)('states a level for a quest that gates on it per route', () => {
      for (const name of ['Smash', 'PerfectStealth', 'Meditate']) {
        const quest = realm!.quests().find((entry) => entry.name === name);
        expect(quest === undefined ? name : questLevel(quest)).toBeGreaterThan(0);
      }
    });

    it.runIf(has)('names the room for most of the steps that trace to somebody', () => {
      const sited = realm!
        .quests()
        .flatMap((quest) => quest.steps)
        .filter((step) => step.room !== undefined);
      expect(sited.length).toBeGreaterThan(100);
      expect(sited.every((step) => step.place !== undefined)).toBe(true);
    });
  });
});

/*
 * Which trainer will take this character, and where it stands.
 *
 * The rows are Paradigm's own (`Shops`, `ShopType 8`): the bands overlap, the
 * markups span a factor of eight, and the class rooms stop at level 10 — so a
 * level 30 Ninja walking to the Ninja Training Room is told *You have
 * progressed too far* (todos 18 and 25). `trainersFor` is the rule; this is
 * the join that knows the rooms.
 */
describe('the trainers that will take this character', () => {
  const realm = (): WorldGraph =>
    makeWorld(
      [
        { m: 1, r: 200, n: 'Ninja Training Room', s: 26 },
        { m: 3, r: 542, n: 'Training Area', s: 74 },
        { m: 10, r: 271, n: 'Ancient Keep, Throne Room', s: 74 },
        { m: 16, r: 384, n: "Elders' Council Chambers", s: 135 }
      ],
      {
        shops: [
          {
            id: 26,
            n: 'Ninja Training Room',
            items: [],
            t: 8,
            min: 1,
            max: 10,
            markup: 300,
            cls: 7
          },
          { id: 74, n: 'Titan Trainer', items: [], t: 8, min: 21, max: 50, markup: 6000 },
          { id: 135, n: 'Amazon trainer', items: [], t: 8, min: 31, max: 52, markup: 9999 }
        ]
      },
      35
    );

  it('does not offer the class room a level 30 Ninja would walk to', () => {
    const names = realm()
      .trainersTaking(30, 7)
      .map((entry) => entry.trainer.name);
    expect(names).not.toContain('Ninja Training Room');
  });

  /* One shop row placed in two rooms is two places, both eligible. */
  it('lists every room a trainer stands in', () => {
    const titan = realm()
      .trainersTaking(30, 7)
      .filter((entry) => entry.trainer.name === 'Titan Trainer');
    expect(titan.map((entry) => `${entry.map}/${entry.room}`)).toEqual(['3/542', '10/271']);
  });

  /* Cheapest first: Titan is 6,000% and Amazon 9,999%. */
  it('puts the cheaper trainer first', () => {
    expect(realm().trainersTaking(31, 7)[0]?.trainer.name).toBe('Titan Trainer');
  });

  /* `MinLVL - 1`: training is what makes the character 21. */
  it('offers a 21-50 trainer to a level 20 character', () => {
    expect(realm().trainersTaking(20, 7).length).toBeGreaterThan(0);
  });

  it('offers nothing where no trainer takes this character', () => {
    // Level 5 is inside the Ninja room's band but the class is a Warrior.
    expect(realm().trainersTaking(5, 1)).toEqual([]);
  });
});

/*
 * Which items would serve a condition — the potion picker's list (todo 19).
 *
 * A realm query and not a name match, which is the whole point: `cure poison
 * potion` casts a spell the realm calls `violet potion`, and no reading of the
 * two names says they are the same fact. Measured on the shipped Paradigm
 * file: 5 items serve poison, 2 blindness, 36 healing — and no healing potion
 * appears in the poison list.
 */
describe('the items that would serve a condition', () => {
  const realm = (): WorldGraph =>
    makeWorld(
      [{ m: 1, r: 1, n: 'Somewhere' }],
      {
        items: [
          // A potion whose spell cures poison — `CastsSp` (43) at the spell row.
          { id: 10, n: 'cure poison potion', ab: [[43, 500]] },
          // A healing potion, whose spell carries `Heal` (18).
          { id: 11, n: 'minor healing potion', ab: [[43, 501]] },
          // An item with no usable spell at all.
          { id: 12, n: 'rusty dagger' }
        ],
        spells: [
          { id: 500, n: 'violet potion', ab: [[20, 0]] },
          { id: 501, n: 'minor healing', ab: [[18, 0]] }
        ]
      },
      35
    );

  it('offers the antidote for poison and not the healing potion', () => {
    const names = realm()
      .itemsServing('poisoned')
      .map((item) => item.name);
    expect(names).toEqual(['cure poison potion']);
  });

  it('offers the healing potion for health', () => {
    expect(
      realm()
        .itemsServing('hp')
        .map((item) => item.name)
    ).toEqual(['minor healing potion']);
  });

  it('offers nothing for a condition no item serves', () => {
    expect(realm().itemsServing('blind')).toEqual([]);
  });
});

/*
 * And the realm's own rules of the same shape — the wards (todo 02).
 *
 * `Wards` makes this join a room at a time; the settings screen asks for the
 * whole realm's worth, so a switch over rules nobody can read is not what the
 * player is offered. Shaped on the desert: spell 683 is stopped outright by
 * the sunstone wristband (1180) and by spell 711, which using a waterskin
 * casts.
 */
describe('the wards the realm itself writes', () => {
  const realm = (): WorldGraph =>
    makeWorld(
      [
        { m: 12, r: 1, n: 'Scorching Desert', sp: 683 },
        { m: 12, r: 2, n: 'Scorching Desert', sp: 683 },
        // A room whose spell nothing carried stops, and one with no spell.
        { m: 12, r: 3, n: 'Silver River', sp: 753 },
        { m: 12, r: 4, n: 'Ornate Tent' }
      ],
      {
        items: [
          { id: 283, n: 'waterskin', uses: 3, ab: [[43, 711]] },
          // Stops the desert outright, and no `use` casts it: a thing to go
          // and find, not a rule to switch on.
          { id: 1180, n: 'sunstone wristband' }
        ],
        spells: [
          { id: 683, n: 'desert spell', hz: { d: 13, r: { d: [[null, null, [1180], [711]]] } } },
          { id: 711, n: 'waterskin', dur: 600 },
          { id: 753, n: 'silver river', hz: { d: 15, r: { d: [[null, null, [690]]] } } }
        ]
      },
      45
    );

  it('names the item, the ward and the room spell, counted over the rooms', () => {
    expect(realm().wards()).toEqual([
      { item: 'waterskin', ward: 'waterskin', hazard: 'desert spell', rooms: 2 }
    ]);
  });
});

/*
 * Format 49: a monster's coin maxima ride the fold and each row, so the
 * Hunting grounds can price what a lair carries. Absent from a file that has
 * them is none; absent from an older file is unknown.
 */
describe('a monster’s coins', () => {
  const rooms = [
    { m: 1, r: 1, n: 'Dungeon, Entrance', x: {}, lair: '(Max 1): 7,' },
    { m: 1, r: 2, n: 'Small Cavern', x: {}, lair: '(Max 1): 80,' },
    { m: 1, r: 3, n: 'Orc Den', x: {}, lair: '(Max 1): 31,' }
  ];
  const mobs = [
    { n: 'kobold thief', hp: 20, i: [7], cs: [0, 0, 0, 7, 20] },
    { n: 'cave bear', hp: 90, i: [80] },
    {
      n: 'orc',
      hp: 40,
      i: [30, 31],
      cs: [0, 0, 2, 0, 0],
      rw: [
        { hp: 40, cs: [0, 0, 2, 0, 0] },
        { hp: 40, cs: [0, 0, 0, 30, 0] }
      ]
    }
  ];
  const none = { runic: 0, platinum: 0, gold: 0, silver: 0, copper: 0 };

  it('reads each lair’s own row, and none where the row states none', () => {
    const graph = makeWorld(rooms, { mobs }, 49);
    expect(graph.lairEntities(graph.byId('1/1')!)[0]?.coins).toEqual({
      ...none,
      silver: 7,
      copper: 20
    });
    expect(graph.lairEntities(graph.byId('1/2')!)[0]?.coins).toEqual(none);
    expect(graph.lairEntities(graph.byId('1/3')!)[0]?.coins).toEqual({ ...none, silver: 30 });
  });

  it('knows nothing of coins on a file that predates them', () => {
    const graph = makeWorld(rooms, { mobs }, 48);
    expect(graph.lairEntities(graph.byId('1/2')!)[0]?.coins).toBeUndefined();
  });
});

/* Todo 36: a weapon's hit spells are joined onto its weapon row, so every reader of the hand prices them. */
describe('a weapon that casts on a hit', () => {
  const graph = makeWorld(
    [],
    {
      items: [
        {
          id: 1,
          n: 'blizzardfang',
          type: 1,
          worn: 1,
          wpn: { min: 6, max: 20, spd: 1400, kind: 2 },
          ab: [
            [114, 100],
            [43, 400]
          ]
        },
        { id: 2, n: 'longsword', type: 1, worn: 1, wpn: { min: 3, max: 12, spd: 1300, kind: 2 } }
      ],
      spells: [{ id: 400, n: 'frost hits', ab: [[1, 0]], pw: [2, 8] }]
    },
    64
  );

  it('carries the spell and its chance on the weapon', () => {
    const hits = graph.buildItemEntity('blizzardfang').weapon?.hits;
    expect(hits?.map(({ chance, spell }) => [chance, spell.name, spell.power])).toEqual([
      [100, 'frost hits', [2, 8]]
    ]);
  });

  it('leaves a weapon that casts nothing without hits', () => {
    // Positive control: the same realm joins blizzardfang's above.
    expect(graph.buildItemEntity('longsword').weapon).toBeDefined();
    expect(graph.buildItemEntity('longsword').weapon?.hits).toBeUndefined();
  });
});

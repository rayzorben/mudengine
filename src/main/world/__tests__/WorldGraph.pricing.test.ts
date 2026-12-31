/**
 * WorldGraph: shops, counters, lairs and what a room costs to pass through.
 * Helpers and hooks: `WorldGraph.harness.ts`.
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { WorldGraph } from '../WorldGraph';
import { dangerPenalty, runPenalty } from '../roomRisk';
import type { Traveller } from '../WorldGraph';
import type { Direction, WorldRoom } from '../../../shared/world';
import { describeBlock, hazardAvoided, itemsWanted, lairsAlong } from '../../../shared/world';
import { roomId } from '../../../shared/world';
import { routePrices } from '../../../shared/walkChoices';
import { DEFAULT_SUPPLIES } from '../../../shared/packConfig';
import { NO_WARD, wardOf, type SpellWard } from '../../../shared/spellWard';
import { makeWorld } from './WorldGraph.harness';

/**
 * Choosing where to buy a thing, on the way to somewhere — `buyingPlaces`.
 *
 * Reported 2026-09-16: *nowhere to buy log raft: 2 rooms hold a shop called
 * Boat Launch*, said to a character standing on a route that walks through one
 * of the two. Three mistakes met there — the client could only address a
 * counter by **name**, it priced a name standing in several rooms at infinity,
 * and it then asked `shopPlace` to resolve the name it had chosen and was
 * refused for the ambiguity. What a person wants is the question this answers:
 * how far off the road is the stop, and is the cheaper one worth the extra.
 */
/*
 * Format 50: a Recycler Shop buys everything and restocks nothing, and was
 * offered as the nearest place to buy a lantern.
 */
describe('a shelf that only buys', () => {
  const town = (): WorldGraph =>
    makeWorld(
      [
        { m: 1, r: 1, n: 'Square', x: { e: { m: 1, r: 2 } } },
        { m: 1, r: 2, n: 'Recycler', x: { w: { m: 1, r: 1 }, e: { m: 1, r: 3 } }, s: 1 },
        { m: 1, r: 3, n: 'General Store', x: { w: { m: 1, r: 2 } }, s: 2 }
      ],
      {
        items: [{ id: 12, n: 'lantern' }],
        shops: [
          { id: 1, n: 'Recycler Shop', items: [12], idle: [12] },
          { id: 2, n: 'General Store', items: [12] }
        ]
      }
    );

  it('is never offered as a place to buy, and is a place to sell', () => {
    const world = town();
    const buy = world.stockingPlaces([12], roomId(1, 1), null, {});
    expect(buy.map((place) => place.shop)).toEqual(['General Store']);
    const sell = world.stockingPlaces([12], roomId(1, 1), null, {}, true);
    expect(sell.map((place) => place.shop).sort()).toEqual(['General Store', 'Recycler Shop']);
  });
});

describe('where to buy a thing, on the way to somewhere', () => {
  /**
   * A twenty-one room corridor east, with counters hung off it.
   *
   * `onRoute` and `alsoOnRoute` sit in the corridor itself, so a journey from
   * one end to the other walks through both and stopping at either costs
   * nothing — which is what makes them a real tie for the price to break.
   * `spur` is **nearer to the start** and off to one side, which is the
   * disagreement the whole feature turns on: ranking by nearness picks it,
   * ranking by detour does not. `far` is a counter at the end of a corridor of
   * `off` rooms, and `sealed` is a room nothing leads to.
   */
  const market = (
    off: number,
    markups: { onRoute: number; alsoOnRoute?: number; spur: number; far: number }
  ): WorldGraph => {
    const link = (m: number, r: number, to: Array<[Direction, number, number]>) => ({
      m,
      r,
      n: `Room ${m}/${r}`,
      x: Object.fromEntries(to.map(([dir, tm, tr]) => [dir, { m: tm, r: tr }]))
    });
    const rooms: Array<Record<string, unknown>> = [];
    for (let i = 1; i <= 21; i += 1) {
      const to: Array<[Direction, number, number]> = [];
      if (i < 21) to.push(['e', 1, i + 1]);
      if (i > 1) to.push(['w', 1, i - 1]);
      if (i === 3) to.push(['n', 1, 50], ['s', 1, 100]);
      const counter = i === 11 ? { s: 1 } : i === 15 ? { s: 5 } : {};
      rooms.push({ ...link(1, i, to), ...counter });
    }
    // The spur: two rooms north of room 3, so its counter is four moves from
    // the start where the corridor's is ten.
    rooms.push(
      link(1, 50, [
        ['n', 1, 51],
        ['s', 1, 3]
      ])
    );
    rooms.push({ ...link(1, 51, [['s', 1, 50]]), s: 2 });
    // The cheap counter, `off` rooms south of room 3.
    for (let i = 0; i < off; i += 1) {
      const to: Array<[Direction, number, number]> = [['n', 1, i === 0 ? 3 : 100 + i - 1]];
      if (i < off - 1) to.push(['s', 1, 100 + i + 1]);
      rooms.push({ ...link(1, 100 + i, to), ...(i === off - 1 ? { s: 3 } : {}) });
    }
    // And one nothing leads to at all.
    rooms.push({ ...link(9, 1, []), s: 4 });
    return makeWorld(rooms, {
      items: [{ id: 12, n: 'lantern' }],
      shops: [
        { id: 1, n: 'Corner Shop', items: [12], markup: markups.onRoute },
        { id: 2, n: 'Side Street', items: [12], markup: markups.spur },
        { id: 3, n: 'Far Bazaar', items: [12], markup: markups.far },
        { id: 4, n: 'Sealed Vault', items: [12] },
        { id: 5, n: 'High Street', items: [12], markup: markups.alsoOnRoute ?? markups.onRoute }
      ]
    });
  };

  const walker: Traveller = {};
  const ends = { from: roomId(1, 1), to: roomId(1, 21) };

  /*
   * **The headline.** Every counter priced the same, so only the geometry
   * decides: the one in the corridor is ten moves away and costs nothing to
   * stop at, the one on the spur is four moves away and costs four. Ranking by
   * how near a shop is picked the second, which is how a character standing
   * outside the Alchemist's Hut came to be offered Albion Docks.
   */
  it('prefers the counter the way already passes over a nearer one off it', () => {
    const places = market(30, { onRoute: 100, spur: 100, far: 100 }).buyingPlaces(
      12,
      ends.from,
      ends.to,
      walker
    );
    // Both corridor counters cost nothing to stop at and are ordered by how
    // soon they come up; the spur is nearer than either and still behind them.
    expect(places.map((place) => [place.shop, place.detour, place.moves])).toEqual([
      ['Corner Shop', 0, 10],
      ['High Street', 0, 14],
      ['Side Street', 4, 4],
      ['Far Bazaar', 60, 32]
    ]);
  });

  /* And a counter nothing leads to is left out, not ranked last: there is no
     walk to it, so any figure beside it would be a fiction. */
  it('leaves out a counter nothing can reach', () => {
    const places = market(30, { onRoute: 100, spur: 100, far: 100 }).buyingPlaces(
      12,
      ends.from,
      ends.to,
      walker
    );
    expect(places.map((place) => place.shop)).not.toContain('Sealed Vault');
  });

  /* Two counters equally out of the way — both in the corridor — so the price
     decides, and the markup is the whole of the difference because the base
     figure belongs to the item and is the same wherever it is sold. */
  it('takes the cheaper of two counters that cost the same to stop at', () => {
    const places = market(30, {
      onRoute: 300,
      alsoOnRoute: 100,
      spur: 100,
      far: 100
    }).buyingPlaces(12, ends.from, ends.to, walker);
    /*
     * And the ordering behind it says the same thing the other way round:
     * `Corner Shop` costs nothing to stop at and is the dearest, and four steps
     * of going out of the way to `Side Street` is worth less than the doubling
     * it saves — so the dear counter on the road comes last of the three.
     */
    expect(places.slice(0, 3).map((place) => [place.shop, place.detour])).toEqual([
      ['High Street', 0],
      ['Side Street', 4],
      ['Corner Shop', 0]
    ]);
  });

  /*
   * **And price never outruns the walk.** `dearerSteps` is what one doubling is
   * worth in steps of going out of the way, and 100% markup against none is
   * exactly one doubling — `(100 + markup)` is the price in the item's own
   * unit. So the cheap counter wins while the extra walk is under that figure
   * and loses the moment it is over, which is the petrol-station rule the
   * report asked for: 4.01 two minutes off the road beats 3.99 twenty-five.
   */
  it('trades a dearer counter against a shorter walk, one doubling at a time', () => {
    const worth = DEFAULT_SUPPLIES.dearerSteps;
    const prices = { onRoute: 100, spur: 100, far: 0 };
    // The spur is walked out and back, so its rooms cost twice over.
    const nearer = market(Math.floor((worth - 6) / 2), prices);
    expect(nearer.buyingPlaces(12, ends.from, ends.to, walker)[0]?.shop).toBe('Far Bazaar');
    // The traveller's own figure: at 0 the price counts for nothing and the shorter walk wins.
    const priceless = { ...walker, dearerSteps: 0 };
    expect(nearer.buyingPlaces(12, ends.from, ends.to, priceless)[0]?.shop).toBe('Corner Shop');
    const further = market(Math.ceil((worth + 6) / 2), prices);
    expect(further.buyingPlaces(12, ends.from, ends.to, walker)[0]?.shop).toBe('Corner Shop');
  });

  /* No destination is the supply list's own errand: the trip *is* the detour,
     so this is the plain nearest-and-cheapest question. */
  it('ranks by what the trip costs where there is nowhere to go on to', () => {
    const places = market(30, { onRoute: 100, spur: 100, far: 100 }).buyingPlaces(
      12,
      ends.from,
      null,
      walker
    );
    expect(places[0]).toMatchObject({ shop: 'Side Street', detour: 4, moves: 4 });
  });
});

/*
 * Cash for a counter the purse cannot meet (todo 00): what the counter charges
 * is the realm's own arithmetic once it states the coin, and which vault to
 * draw on is the detour, as for the counter itself.
 */
describe('what a counter charges, and which vault pays for it', () => {
  const link = (m: number, r: number, to: Array<[Direction, number, number]>) => ({
    m,
    r,
    n: `Room ${m}/${r}`,
    x: Object.fromEntries(to.map(([dir, tm, tr]) => [dir, { m: tm, r: tr }]))
  });
  /** A corridor 1/1–1/21, a vault in it at 1/11 and one up a spur off 1/3. */
  const town = (version = 47): WorldGraph => {
    const rooms: Array<Record<string, unknown>> = [];
    for (let i = 1; i <= 21; i += 1) {
      const to: Array<[Direction, number, number]> = [];
      if (i < 21) to.push(['e', 1, i + 1]);
      if (i > 1) to.push(['w', 1, i - 1]);
      if (i === 3) to.push(['n', 1, 50]);
      const counter = i === 11 ? { s: 1 } : i === 21 ? { s: 3 } : {};
      rooms.push({ ...link(1, i, to), ...counter });
    }
    rooms.push(
      link(1, 50, [
        ['n', 1, 51],
        ['s', 1, 3]
      ])
    );
    rooms.push({ ...link(1, 51, [['s', 1, 50]]), s: 2 });
    return makeWorld(
      rooms,
      {
        items: [
          { id: 12, n: 'waterskin', price: 25, cur: 1 },
          { id: 13, n: 'torch', price: 0 },
          { id: 14, n: 'short-spear', price: 2, cur: 2 },
          { id: 15, n: 'rope' }
        ],
        shops: [
          { id: 1, n: 'Bank of Godfrey', items: [], t: 7 },
          { id: 2, n: 'Silvermere Bank', items: [], t: 7 },
          { id: 3, n: 'General Store', items: [12, 13, 14, 15], markup: 100 }
        ]
      },
      version
    );
  };
  const ends = { from: roomId(1, 1), to: roomId(1, 21) };
  const said = (shop: number | null, name: string, copper: number) => ({
    shop,
    name,
    copper,
    at: 1
  });

  it('prices a counter in copper, as the wire quoted it', () => {
    const world = town();
    expect(world.priceAt(12, 3)).toBe(500);
    expect(world.priceAt(14, 3)).toBe(400);
    // A price of 0 is free, as the listing prints it; no price stated is unknown (format 64).
    expect(world.priceAt(13, 3)).toBe(0);
    expect(world.item(13)?.price).toBe(0);
    expect(world.priceAt(15, 3)).toBeNull();
    expect(world.item(15)?.price).toBeUndefined();
    expect(world.priceAt(99, 3)).toBeNull();
  });

  it('prices nothing on a file that predates the coin', () => {
    expect(town(46).priceAt(12, 3)).toBeNull();
  });

  it('prefers the vault the way passes over a nearer one off it', () => {
    const places = town().cashPlaces(
      [said(1, 'Bank of Godfrey', 9_000_000), said(2, 'Silvermere Bank', 9_000_000)],
      1650,
      ends.from,
      ends.to,
      {}
    );
    expect(places.map((place) => [place.name, place.detour])).toEqual([
      ['Bank of Godfrey', 0],
      ['Silvermere Bank', 4]
    ]);
    expect(places[0]).toMatchObject({ copper: 9_000_000, moves: 10 });
  });

  it('leaves out a vault short of the need, and one nobody has asked', () => {
    const places = town().cashPlaces(
      [said(2, 'Silvermere Bank', 100)],
      1650,
      ends.from,
      ends.to,
      {}
    );
    expect(places).toEqual([]);
  });

  it('matches a balance the header gave no id by the name, article and all', () => {
    const places = town().cashPlaces(
      [said(null, 'The Bank of Godfrey', 5000)],
      1650,
      ends.from,
      ends.to,
      {}
    );
    expect(places.map((place) => place.name)).toEqual(['Bank of Godfrey']);
  });
});

describe('lairs', () => {
  function withLairs(): WorldGraph {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-lair-'));
    const file = path.join(dir, 'rooms.jsonl.gz');
    const header = JSON.stringify({
      v: 9,
      source: 'test',
      rooms: 2,
      generatedAt: 'x',
      mobs: [
        { n: 'giant rat', hp: 12, i: [1, 109], d: 'h' },
        { n: 'cave bear', hp: 50, i: [80], d: 'h' }
      ]
    });
    const entrance = {
      m: 1,
      r: 1,
      n: 'Dungeon, Entrance',
      x: { n: { m: 1, r: 2 } },
      lair: '(Max 3): 1,109,',
      // `Rooms.Delay`, minutes -- the lair's own respawn clock (format 33).
      // The cavern below states none, which is the other half of the reading.
      dl: 2
    };
    const cavern = {
      m: 1,
      r: 2,
      n: 'Small Cavern',
      x: { s: { m: 1, r: 1 } },
      lair: '(Max 1): 80,'
    };
    fs.writeFileSync(
      file,
      zlib.gzipSync([header, JSON.stringify(entrance), JSON.stringify(cavern)].join('\n') + '\n')
    );
    const graph = WorldGraph.load(file);
    fs.rmSync(dir, { recursive: true, force: true });
    return graph;
  }

  it('resolves a lair descriptor to monsters by the realm’s own numbers', () => {
    const world = withLairs();
    expect(world.mobById(109)?.name).toBe('giant rat');
    expect(world.lairOf(world.byId('1/1')!).map((mob) => mob.name)).toEqual(['giant rat']);
    expect(world.lairOf(world.byId('1/2')!).map((mob) => mob.hp)).toEqual([50]);
  });

  /* The face's question: how many at once, how often, and what. */
  it('reads the lair whole, with how many are up at once', () => {
    const world = withLairs();
    const lair = world.lair(world.byId('1/1')!, null);
    expect(lair?.max).toBe(3);
    expect(lair?.mobs.map((mob) => mob.name)).toEqual(['giant rat']);
    expect(world.lair(world.byId('1/2')!, null)).toEqual({
      max: 1,
      respawnSeconds: null,
      mobs: [expect.objectContaining({ name: 'cave bear', hp: 50 })]
    });
  });

  /*
   * And when it fills again -- `Rooms.Delay`, which the card could price the
   * cost of a lair from and never what it pays (format 33).
   *
   * The family is the caller's because the only reading outside the column is
   * GreaterMUD's, whose regen adds thirty seconds to the elapsed time before
   * comparing (`RegenSlot.cs:33`) -- so its two-minute lair is back in ninety
   * seconds. Unknown takes the nominal figure, never the shorter one.
   */
  it('reads the lair clock the way the server the wire named reads it', () => {
    const world = withLairs();
    const entrance = world.byId('1/1')!;
    expect(world.lair(entrance, 'majormud')?.respawnSeconds).toBe(120);
    expect(world.lair(entrance, null)?.respawnSeconds).toBe(120);
    expect(world.lair(entrance, 'greatermud')?.respawnSeconds).toBe(90);
    // A room that states no clock claims none, on either server.
    expect(world.lair(world.byId('1/2')!, 'greatermud')?.respawnSeconds).toBeNull();
  });

  it('is no lair at all for a room the realm does not mark as one', () => {
    const world = withLairs();
    expect(world.lair({ ...world.byId('1/1')!, lair: undefined }, null)).toBeNull();
    // A descriptor naming nothing the table knows is still a lair -- the map
    // marks it as one -- and comes back empty so the face can say why.
    expect(world.lair({ ...world.byId('1/1')!, lair: '(Max 2): 9999,' }, null)).toEqual({
      max: 2,
      respawnSeconds: 120,
      mobs: []
    });
  });

  /*
   * Weighed by the rows the lair names, not by the name (todo 01, 2026-09-10).
   * The guard post on the Hillside Path names row 224, a 100-HP gnoll scout
   * that lands a blow in twenty-five; folded by name it was weighed as row
   * 2204, the 830-HP one that swings four times a round, and a level-12
   * Paladin was told the room was expected to kill it.
   */
  describe('weighed by the row it names', () => {
    const weak = { a: [[1, 1, 70, 4, 15, 500, 0]], c: [] };
    const strong = { a: [[1, 1, 150, 15, 40, 250, 0]], c: [] };
    /**
     * A corridor of `count` rooms walkable **both** ways.
     *
     * `corridor` links each room east to the next and nothing back, which is a
     * one-way drop: a spawn one step behind the reader is unreachable, and a
     * search that followed it would answer with the row it could get to rather
     * than the row that is near. Which is the right behaviour, and the wrong
     * fixture for a question about distance.
     */
    const line = (count: number): Array<Record<string, unknown>> =>
      Array.from({ length: count }, (_, i) => ({
        m: 1,
        r: i + 1,
        n: `Room ${i + 1}`,
        x: {
          ...(i + 1 < count ? { e: { m: 1, r: i + 2 } } : {}),
          ...(i > 0 ? { w: { m: 1, r: i } } : {})
        }
      }));
    /** The pair the whole decision is named after: rows 224 and 2204. */
    const scoutRows = {
      n: 'gnoll scout',
      hp: 100,
      hi: 830,
      i: [224, 2204],
      d: 'h',
      rw: [
        { hp: 100, ac: 75, xp: 340 },
        { hp: 830, ac: 40, xp: 2000 }
      ]
    };
    const rooms = [
      { m: 1, r: 1, n: 'Guard Post', x: {}, lair: '(Max 3): 224,' },
      { m: 1, r: 2, n: 'Barracks', x: {}, lair: '(Max 1): 2204,' },
      { m: 1, r: 3, n: 'Gate', x: {}, lair: '(Max 2): 14,' },
      { m: 1, r: 4, n: 'Stall', x: {}, lair: '(Max 1): 5,' }
    ];
    const byRow = () =>
      makeWorld(
        rooms,
        {
          mobs: [
            {
              n: 'gnoll scout',
              hp: 100,
              hi: 830,
              i: [224, 2204],
              d: 'h',
              // The fold: the hardest to hit and the least worth killing.
              ac: 75,
              xp: 340,
              pf: [weak, strong],
              rw: [
                { hp: 100, d: 'h', p: 0, ac: 75, xp: 340 },
                { hp: 830, d: 'h', p: 1, ac: 40, xp: 2000 }
              ]
            },
            {
              n: 'guardsman',
              hp: 200,
              i: [13, 14],
              d: 'h',
              x: 1,
              pf: [weak],
              rw: [
                { hp: 200, d: 'h', p: 0 },
                { hp: 200, d: 'e', p: 0 }
              ]
            },
            { n: 'old man', hp: 10, i: [5, 6], d: 'p', pf: [weak], rw: [{ hp: 10, d: 'p' }, {}] }
          ]
        },
        32
      );

    it('hands a lair the row’s own profile, not the fold’s worst', () => {
      const graph = byRow();
      expect(graph.buildMobEntity('gnoll scout').profiles).toHaveLength(2);
      const [scout] = graph.lairEntities(graph.byId('1/1')!);
      expect(scout?.profiles).toHaveLength(1);
      expect(scout?.profiles?.[0]?.attacks[0]).toMatchObject({ accuracy: 70 });
      const [veteran] = graph.lairEntities(graph.byId('1/2')!);
      expect(veteran?.profiles?.[0]?.attacks[0]).toMatchObject({ accuracy: 150 });
    });

    it('and the row’s own disposition, certain about itself', () => {
      const graph = byRow();
      expect(graph.mob('guardsman')).toMatchObject({ disposition: 'hostile', uncertain: true });
      expect(graph.lairEntities(graph.byId('1/3')!)[0]).toMatchObject({
        disposition: 'hates-evil',
        uncertain: false
      });
    });

    it('reads a row that states no attack as fighting with nothing', () => {
      expect(byRow().lairEntities(byRow().byId('1/4')!)[0]?.profiles).toEqual([]);
    });

    /*
     * And the readout says the same thing the price does. `lair()` folded by
     * name, so the room quick view hovering a route step answered `100-830 hp`
     * about Dragon's Teeth Hills 2/390 -- whose descriptor is `(Max 1): 224,`,
     * a 100-HP scout -- and the Room card's own LAIR face said it about the
     * room the character was standing in.
     */
    it('reads a lair as the row its descriptor names, range and all', () => {
      const graph = byRow();
      const post = graph.lair(graph.byId('1/1')!, null);
      expect(post?.mobs).toHaveLength(1);
      expect(post?.mobs[0]).toMatchObject({
        name: 'gnoll scout',
        hp: 100,
        armour: 75,
        experience: 340,
        row: { id: 224, how: 'here', steps: 0, beyond: null }
      });
      // The fold's range was doubt about the row's twins, and the row is not
      // in doubt about itself.
      expect(post?.mobs[0]).not.toHaveProperty('span');
      expect(graph.lair(graph.byId('1/2')!, null)?.mobs[0]).toMatchObject({
        hp: 830,
        experience: 2000
      });
      // The disposition too, for a name whose rows disagree about it.
      expect(graph.lair(graph.byId('1/3')!, null)?.mobs[0]).toMatchObject({
        disposition: 'hates-evil',
        uncertain: false
      });
    });

    it('lists two rows of one name as the two monsters they are', () => {
      const warren = makeWorld(
        [{ m: 1, r: 1, n: 'Warren', x: {}, lair: '(Max 2): 224,2204,224,' }],
        {
          mobs: [
            {
              n: 'gnoll scout',
              hp: 100,
              hi: 830,
              i: [224, 2204],
              d: 'h',
              rw: [
                { hp: 100, d: 'h' },
                { hp: 830, d: 'h' }
              ]
            }
          ]
        },
        32
      );
      // Two entries, not one line saying `100-830`: the descriptor names both
      // rows and they are a 100-HP monster and an 830-HP one. The repeat is
      // still one line, because a row is its own identity.
      expect(warren.lair(warren.byId('1/1')!, null)?.mobs.map((mob) => mob.hp)).toEqual([100, 830]);
    });

    it('folds by name again on a realm with no per-row records', () => {
      // Format 31 wrote no `rw`, so the fold is every answer the file holds and
      // two ids of one name are one line, exactly as they always were.
      const older = makeWorld(
        [{ m: 1, r: 1, n: 'Warren', x: {}, lair: '(Max 2): 224,2204,' }],
        { mobs: [{ n: 'gnoll scout', hp: 100, hi: 830, i: [224, 2204], d: 'h' }] },
        31
      );
      const only = older.lair(older.byId('1/1')!, null)?.mobs;
      expect(only).toHaveLength(1);
      expect(only?.[0]).toMatchObject({ hp: 830, span: [100, 830] });
      expect(only?.[0]).not.toHaveProperty('row');
    });

    /*
     * Format 57: each row carries its own `Abil-n`, so a spell can be told it
     * has no effect (`spellReaches`). A `zombie`'s three rows are all
     * `NonLiving`, and harm is living-only.
     */
    describe('what each row is, for a spell', () => {
      const rows = (...ab: Array<Array<[number, number]> | undefined>) =>
        makeWorld(
          [
            { m: 1, r: 1, n: 'Graveyard', x: {}, lair: '(Max 1): 7,' },
            { m: 1, r: 2, n: 'Field', x: {}, lair: '(Max 1): 9,' }
          ],
          {
            mobs: [
              {
                n: 'zombie',
                hp: 62,
                hi: 130,
                i: [7, 8],
                d: 'h',
                und: 1,
                ab: [
                  [5, -100],
                  [109, 0]
                ],
                rw: [
                  { hp: 62, und: 1, ab: ab[0] },
                  { hp: 130, und: 1, ab: ab[1] }
                ]
              },
              { n: 'giant rat', hp: 10, i: [9], d: 'h', ab: [[78, 0]] }
            ]
          },
          57
        );

      it('is what every row agrees, and a row resolved here is its own', () => {
        const graph = rows(
          [
            [5, -100],
            [109, 0]
          ],
          [[109, 0]]
        );
        expect(graph.mob('zombie')?.nature).toMatchObject({ nonLiving: true, undead: true });
        const here = graph.mobAt('zombie', '1/1')!;
        expect(here.abilities).toEqual([
          [5, -100],
          [109, 0]
        ]);
        expect(graph.mob('giant rat')?.nature).toMatchObject({ nonLiving: false, animal: true });
      });

      it('is unsaid where the rows disagree, and a resolved row still says', () => {
        const graph = rows([[109, 0]], undefined);
        expect(graph.mob('zombie')?.nature?.nonLiving).toBeNull();
        expect(graph.mobAt('zombie', '1/1')?.nature?.nonLiving).toBe(true);
      });
    });

    /*
     * And a name off the wire is resolved by the room it was printed in
     * (todo 02). The wire carries no row number, so `gnoll scout` folded rows
     * 224 and 2204 and the card answered `100–830 hp` for a monster the room's
     * own lair names outright.
     */
    describe('resolved by the room the name was printed in', () => {
      it('takes the row this room’s own lair names', () => {
        const graph = byRow();
        expect(graph.resolveMobRow('gnoll scout', '1/1')).toEqual({
          id: 224,
          how: 'here',
          steps: 0,
          beyond: null
        });
        const here = graph.mobAt('gnoll scout', '1/1')!;
        expect(here).toMatchObject({ hp: 100, armour: 75, experience: 340 });
        // One row states one number, so the fold's range goes with the fold.
        expect(here).not.toHaveProperty('span');
        expect(graph.mobAt('gnoll scout', '1/2')).toMatchObject({ hp: 830, experience: 2000 });
      });

      it('reads a modifier off the name the way every other lookup does', () => {
        // `thin gnoll scout` is what the server printed; `MobNameModifierType`
        // hangs the word on and the realm's row does not carry it.
        expect(byRow().mobAt('thin gnoll scout', '1/1')).toMatchObject({ hp: 100 });
      });

      it('leaves the fold alone where the room says nothing', () => {
        const graph = byRow();
        // Room 1/3 is a `guardsman` lair: it names neither gnoll scout row, and
        // the corridor these rooms sit in has no exits to search along.
        expect(graph.resolveMobRow('gnoll scout', '1/3')).toBeNull();
        expect(graph.mobAt('gnoll scout', '1/3')).toMatchObject({ hp: 830, span: [100, 830] });
        expect(graph.mobAt('gnoll scout', null)).toMatchObject({ hp: 830 });
      });

      it('refuses a room whose own lair names two of them', () => {
        const graph = makeWorld(
          [{ m: 1, r: 1, n: 'Both', x: {}, lair: '(Max 3): 224,2204,' }],
          { mobs: [scoutRows] },
          32
        );
        // The room cannot tell them apart, so neither can anything reading it.
        expect(graph.resolveMobRow('gnoll scout', '1/1')).toBeNull();
        expect(graph.mobAt('gnoll scout', '1/1')).toMatchObject({ hp: 830, span: [100, 830] });
      });

      /*
       * Cretin, 2026-11-18: `giant rat` is rows 1 and 109, which attack on
       * sight, and row 1116, which does not. The Newhaven Arena's group holds
       * only the first two, and each rat that walked in swung first.
       */
      describe('a room naming several of the rows', () => {
        const rats = {
          n: 'giant rat',
          hp: 10,
          hi: 12,
          i: [1, 109, 1116],
          d: 'h',
          x: 1,
          rw: [
            { hp: 12, d: 'h', xp: 9 },
            { hp: 12, d: 'h', xp: 9 },
            { hp: 10, d: 'p', xp: 5 }
          ]
        };
        const arena = (rows: Record<string, unknown>, mob: object = rats, format = 61) =>
          makeWorld(
            [
              { m: 1, r: 1, n: 'Arena', x: {}, ...rows },
              { m: 1, r: 2, n: 'Small Cavern', x: {}, lair: '(Max 1): 1116,' }
            ],
            { mobs: [mob] },
            format
          );

        it('is certain where the rows its wanderers name agree', () => {
          const graph = arena({ wd: [1, 2, 109] });
          expect(graph.mob('giant rat')).toMatchObject({ disposition: 'hostile', uncertain: true });
          expect(graph.resolveMobRow('giant rat', '1/1')).toBeNull();
          const here = graph.mobAt('giant rat', '1/1')!;
          expect(here).toMatchObject({ disposition: 'hostile', uncertain: false, ids: [1, 109] });
          // Only the rows and the temper narrow: the figures stay the name's.
          expect(here).toMatchObject({ hp: 12, span: [10, 12] });
          expect(here).not.toHaveProperty('row');
          expect(graph.buildMobEntity('small giant rat', { at: '1/1' })).toMatchObject({
            disposition: 'hostile',
            uncertain: false
          });
        });

        it('stays uncertain where the rows named disagree, or the room names every one', () => {
          const mixed = arena({ lair: '(Max 2): 109,1116,' });
          expect(mixed.mobAt('giant rat', '1/1')).toMatchObject({
            disposition: 'hostile',
            uncertain: true,
            ids: [109, 1116]
          });
          const all = arena({ wd: [1, 109, 1116] });
          expect(all.mobAt('giant rat', '1/1')).toBe(all.mob('giant rat'));
        });

        /*
         * Yang, 2026-12-27: row 1116 is Good and costs evil points, and every
         * rat in the Newhaven dungeon was refused for it.
         */
        it('narrows what attacking one costs to the rows named (format 101)', () => {
          const [first, second, good] = rats.rw;
          const priced = { ...rats, ep: 's', rw: [first, second, { ...good, ep: 1 }] };
          const graph = arena({ wd: [1, 2, 109] }, priced, 101);
          expect(graph.mob('giant rat')).toMatchObject({ costly: 'sometimes' });
          expect(graph.mobAt('giant rat', '1/1')).toMatchObject({ costly: 'never' });
          expect(graph.buildMobEntity('small giant rat', { at: '1/1' }).costly).toBe('never');
          // The cavern's own rat is the Good one.
          expect(graph.mobAt('giant rat', '1/2')).toMatchObject({ costly: 'always' });
          // The rows named all cost, and the free one is not among them.
          const dear = { ...priced, rw: [first, { ...second, ep: 1 }, { ...good, ep: 1 }] };
          const mixed = arena({ lair: '(Max 2): 109,1116,' }, dear, 101);
          expect(mixed.mobAt('giant rat', '1/1')).toMatchObject({ costly: 'always' });
          // A file from before the format says nothing per row, and the name's answer stands.
          const older = arena({ wd: [1, 2, 109] }, { ...rats, ep: 's' }, 100);
          expect(older.mobAt('giant rat', '1/1')).toMatchObject({ costly: 'sometimes' });
          expect(older.mobAt('giant rat', '1/2')).toMatchObject({ costly: 'sometimes' });
        });

        it('takes the one row its wanderers name', () => {
          const graph = arena({ wd: [109, 7] });
          expect(graph.resolveMobRow('giant rat', '1/1')).toMatchObject({ id: 109, how: 'here' });
          expect(graph.mobAt('giant rat', '1/2')).toMatchObject({ disposition: 'passive' });
        });
      });

      it('takes the decisively nearer row where no room here names one', () => {
        // A corridor: the scout's two rows spawn at either end, and the reader
        // stands one step from row 224 and eleven from row 2204.
        const rows = line(13).map((room, i) =>
          i === 0
            ? { ...room, lair: '(Max 1): 224,' }
            : i === 12
              ? { ...room, lair: '(Max 1): 2204,' }
              : room
        );
        const graph = makeWorld(rows, { mobs: [scoutRows] }, 32);
        expect(graph.resolveMobRow('gnoll scout', '1/2')).toMatchObject({
          id: 224,
          how: 'nearest',
          steps: 1,
          // Nothing else of the name inside eight times that, which is what
          // makes one step evidence rather than a coin toss.
          beyond: 8
        });
        expect(graph.mobAt('gnoll scout', '1/2')).toMatchObject({ hp: 100 });
      });

      it('refuses two rows that are about as near as each other', () => {
        // Three steps against five is not evidence: a monster wanders, and it
        // is dragged. `mobRowMargin` is what the nearer one has to beat.
        const rows = line(9).map((room, i) =>
          i === 0
            ? { ...room, lair: '(Max 1): 224,' }
            : i === 8
              ? { ...room, lair: '(Max 1): 2204,' }
              : room
        );
        const graph = makeWorld(rows, { mobs: [scoutRows] }, 32);
        expect(graph.resolveMobRow('gnoll scout', '1/4')).toBeNull();
      });

      it('answers where the other row is nowhere the search could reach', () => {
        const rows = line(4).map((room, i) =>
          i === 0 ? { ...room, lair: '(Max 1): 224,' } : room
        );
        const graph = makeWorld(rows, { mobs: [scoutRows] }, 32);
        // Row 2204 is placed in no room at all, which is the strongest form of
        // the answer rather than the weakest.
        expect(graph.resolveMobRow('gnoll scout', '1/3')).toMatchObject({
          id: 224,
          how: 'nearest',
          steps: 2,
          // Four rooms is the whole of what there is to walk, so the radius
          // searched is the map rather than the margin.
          beyond: 2
        });
      });

      it('lists only the resolved row’s rooms as where this monster is', () => {
        const rows = line(13).map((room, i) =>
          i === 0
            ? { ...room, lair: '(Max 1): 224,' }
            : i === 12
              ? { ...room, lair: '(Max 1): 2204,' }
              : room
        );
        const graph = makeWorld(rows, { mobs: [scoutRows] }, 32);
        // Folded, the name is in both rooms; resolved, the other room is where
        // its namesake lives. And `mobPlaces` matched on object identity, so a
        // re-answered copy lost the list outright.
        expect(graph.mobPlaces(graph.mobAsPrinted('gnoll scout')!)?.rooms).toBe(2);
        expect(graph.mobPlaces(graph.mobAt('gnoll scout', '1/1')!)?.rooms).toBe(1);
      });

      it('resolves nothing for a name the realm places once', () => {
        const graph = byRow();
        expect(graph.resolveMobRow('old man', '1/4')).toBeNull();
        expect(graph.mobAt('old man', '1/4')).toMatchObject({ hp: 10 });
      });
    });

    it('and the row’s own numbers, never the worst of its twins’', () => {
      const graph = byRow();
      // The fold is the hardest to hit and the least worth killing.
      expect(graph.mob('gnoll scout')).toMatchObject({ hp: 830, armour: 75, experience: 340 });
      expect(graph.lairEntities(graph.byId('1/1')!)[0]).toMatchObject({
        hp: 100,
        armour: 75,
        experience: 340
      });
      expect(graph.lairEntities(graph.byId('1/2')!)[0]).toMatchObject({
        hp: 830,
        armour: 40,
        experience: 2000
      });
    });

    it('degrades to the fold on a file written before the rows were kept', () => {
      const graph = makeWorld(
        rooms,
        {
          mobs: [{ n: 'gnoll scout', hp: 100, hi: 830, i: [224, 2204], d: 'h', pf: [weak, strong] }]
        },
        30
      );
      expect(graph.lairEntities(graph.byId('1/1')!)[0]?.profiles).toHaveLength(2);
      expect(graph.lairEntities(graph.byId('1/1')!)[0]?.hp).toBe(830);
    });

    it('refuses a row list the writer did not keep in step with the ids', () => {
      const graph = makeWorld(
        rooms,
        {
          mobs: [
            {
              n: 'gnoll scout',
              hp: 100,
              hi: 830,
              i: [224, 2204],
              d: 'h',
              pf: [weak, strong],
              // One short: read by position, this would answer for 2204 with
              // 224's record and for 224 with nothing.
              rw: [{ hp: 100, p: 0 }]
            }
          ]
        },
        32
      );
      expect(graph.lairEntities(graph.byId('1/1')!)[0]?.hp).toBe(830);
    });

    it('is empty for a room that is not a lair', () => {
      const graph = byRow();
      expect(graph.lairEntities({ ...graph.byId('1/1')!, lair: undefined })).toEqual([]);
    });
  });

  it('reads the Max count as a count, never as a monster', () => {
    const world = withLairs();
    // `(Max 1): 80,` — the 1 is not monster #1.
    expect(world.lairOf(world.byId('1/2')!).map((mob) => mob.name)).toEqual(['cave bear']);
  });

  /*
   * The shipped realm is Paradigm's, and every one of its 14,068 lairs ends in
   * the exporter's own bracketed parameters. Read as monster numbers, the
   * Lucky Strike Casino's pair of drunks became six creatures.
   */
  it('reads the exporter’s bracketed parameters as parameters, not monsters', () => {
    const world = withLairs();
    const spelled = { ...world.byId('1/1')!, lair: '(Max 3): 1,109,[6-30-31-2]' };
    expect(world.lairOf(spelled).map((mob) => mob.name)).toEqual(['giant rat']);
    expect(world.lair(spelled, null)?.max).toBe(3);
  });

  /*
   * GreaterMUD writes a single space into `Rooms.Lair` for every ordinary
   * room, and the converter's emptiness test lets a space through — so on that
   * realm every one of 55,806 rooms was a lair on the map and a lair of
   * nothing on the card.
   */
  it('is no lair for a descriptor naming nothing at all', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-blanklair-'));
    const file = path.join(dir, 'rooms.jsonl.gz');
    const header = JSON.stringify({
      v: 9,
      source: 'test',
      rooms: 1,
      generatedAt: 'x',
      mobs: [{ n: 'giant rat', hp: 12, i: [1], d: 'h' }]
    });
    const blank = { m: 1, r: 1, n: 'Plain Road', x: {}, lair: ' ' };
    fs.writeFileSync(file, zlib.gzipSync([header, JSON.stringify(blank)].join('\n') + '\n'));
    const world = WorldGraph.load(file);
    fs.rmSync(dir, { recursive: true, force: true });
    // Undefined, not an empty lair: the map's glyph reads this field directly.
    expect(world.byId('1/1')?.lair).toBeUndefined();
    expect(world.lair(world.byId('1/1')!, null)).toBeNull();
  });
});

/*
 * What waits in a room is part of the way through it. `Traveller.danger`
 * says what a room's lair is expected to cost as a share of the health bar,
 * the router prices it (`dangerPenalty`), and past `deadlyShare` the room is
 * a wall — walked only when there is no other way, and said to be.
 */
describe('what waits in a room prices the way through it', () => {
  /* Gate → Lair → Keep is two steps; Gate → Long Way → Longer Way → Keep is three. */
  const twoWays = (): Array<Record<string, unknown>> => [
    { m: 1, r: 1, n: 'Gate', x: { n: { m: 1, r: 2 }, e: { m: 1, r: 3 } } },
    { m: 1, r: 2, n: 'Lair', lair: '(Max 1): 7,', x: { s: { m: 1, r: 1 }, n: { m: 1, r: 4 } } },
    { m: 1, r: 3, n: 'Long Way', x: { w: { m: 1, r: 1 }, n: { m: 1, r: 5 } } },
    { m: 1, r: 5, n: 'Longer Way', x: { s: { m: 1, r: 3 }, w: { m: 1, r: 4 } } },
    { m: 1, r: 4, n: 'Keep', x: { s: { m: 1, r: 2 }, e: { m: 1, r: 5 } } }
  ];
  const lairs = (share: number) => (room: { name: string }) =>
    room.name === 'Lair' ? share : null;

  it('walks straight through when nothing is weighed', () => {
    const route = makeWorld(twoWays()).route(roomId(1, 1), roomId(1, 4), {});
    expect(route.steps.map((step) => step.name)).toEqual(['Lair', 'Keep']);
    expect(route.steps.every((step) => step.danger === undefined)).toBe(true);
  });

  it('goes round a lair that would cost more than the detour', () => {
    // Half the bar is 200 on the step; the detour is one more room.
    const route = makeWorld(twoWays()).route(roomId(1, 1), roomId(1, 4), { danger: lairs(0.5) });
    expect(route.steps.map((step) => step.name)).toEqual(['Long Way', 'Longer Way', 'Keep']);
    expect(route.cost).toBe(3);
  });

  it('walks through a lair cheaper than the detour, and says what it costs', () => {
    // A fifth of a percent of the bar rounds to nothing on the step, and the
    // step still says what waits there.
    const route = makeWorld(twoWays()).route(roomId(1, 1), roomId(1, 4), { danger: lairs(0.002) });
    expect(route.steps.map((step) => step.name)).toEqual(['Lair', 'Keep']);
    expect(route.steps[0]?.danger).toBe(0.002);
    expect(route.steps[0]?.deadly).toBeUndefined();
    expect(route.cost).toBe(2 + Math.round((0.002 * 200) / 0.998));
    // Two percent is already dearer than the one-room detour.
    const round = makeWorld(twoWays()).route(roomId(1, 1), roomId(1, 4), { danger: lairs(0.02) });
    expect(round.steps.map((step) => step.name)).toEqual(['Long Way', 'Longer Way', 'Keep']);
  });

  /*
   * A slope and not a cliff. The old price was forty a bar, linear, with the
   * wall at one: a pass expected to take 99% of the bar cost thirty-nine
   * steps and one expected to take all of it a hundred thousand.
   */
  it('prices a pass ever more steeply as it approaches the whole bar', () => {
    expect(dangerPenalty(0.1)).toBe(22);
    expect(dangerPenalty(0.5)).toBe(200);
    expect(dangerPenalty(0.9)).toBe(1800);
    expect(dangerPenalty(0.99)).toBe(19_800);
    // Just short of deadly is dear and still not a wall; deadly is the wall.
    expect(dangerPenalty(0.999_999_9)).toBe(100_000);
    expect(dangerPenalty(1)).toBe(100_000);
    expect(dangerPenalty(31)).toBe(100_000);
    expect(dangerPenalty(0)).toBe(0);
    expect(dangerPenalty(null)).toBe(0);
  });

  it('prices a deadly lair near a wall, walks it when there is no other way, and marks the step', () => {
    const graph = makeWorld(twoWays());
    const round = graph.route(roomId(1, 1), roomId(1, 4), { danger: lairs(1.2) });
    expect(round.steps.map((step) => step.name)).toEqual(['Long Way', 'Longer Way', 'Keep']);

    // Only the lair leads on: still offered, priced near a wall but under one, and said.
    const onlyWay = makeWorld(twoWays().filter((room) => room['r'] !== 3 && room['r'] !== 5));
    const through = onlyWay.route(roomId(1, 1), roomId(1, 4), { danger: lairs(1.2) });
    expect(through.blocked).toBe(false);
    expect(through.steps.map((step) => step.name)).toEqual(['Lair', 'Keep']);
    expect(through.cost).toBe(2 + 20_000);
    expect(through.steps[0]).toMatchObject({ danger: 1.2, deadly: true });
    // Nothing gated stood on a shorter way, so nothing is claimed to be needed.
    expect(through.blocks).toBeUndefined();
  });

  /* Yang, level 42 and sneaking, was kept out of the Abandoned Temple as certain death (2026-12-31). */
  it('charges a sneaking character a lair less the sneaks that hold', () => {
    const only = makeWorld(twoWays().filter((room) => room['r'] !== 3 && room['r'] !== 5));
    const through = (unseen: number) =>
      only.route(roomId(1, 1), roomId(1, 4), { danger: lairs(2), unseen: () => unseen });
    expect(through(0).steps[0]).toMatchObject({ danger: 2, deadly: true });
    const past = through(0.75);
    expect(past.steps[0]?.danger).toBe(0.5);
    expect(past.steps[0]?.deadly).toBeUndefined();
    expect(past.cost).toBe(2 + dangerPenalty(0.5));
    // A sneak that always holds is a lair weighed at nothing, not one unweighed.
    expect(through(1).steps[0]).toMatchObject({ danger: 0, lair: true });
  });

  it('prices an unknown lair as nothing, never as a wall', () => {
    const route = makeWorld(twoWays()).route(roomId(1, 1), roomId(1, 4), { danger: () => null });
    expect(route.steps.map((step) => step.name)).toEqual(['Lair', 'Keep']);
    expect(route.cost).toBe(2);
  });
});

/*
 * Todo 23: a lair whose fight has run is priced as a run past it with combat
 * off, the chance of dying on it, on a slope that ends near a wall. Festus's
 * vortex way crossed one lair priced as its worst monster standing there, a
 * wall, and the plan took 280 steps round a 48-step way.
 */
describe('a lair is priced as a run past it', () => {
  const twoWays = (): Array<Record<string, unknown>> => [
    { m: 1, r: 1, n: 'Gate', x: { n: { m: 1, r: 2 }, e: { m: 1, r: 3 } } },
    { m: 1, r: 2, n: 'Lair', lair: '(Max 1): 7,', x: { s: { m: 1, r: 1 }, n: { m: 1, r: 4 } } },
    { m: 1, r: 3, n: 'Long Way', x: { w: { m: 1, r: 1 }, n: { m: 1, r: 5 } } },
    { m: 1, r: 5, n: 'Longer Way', x: { s: { m: 1, r: 3 }, w: { m: 1, r: 4 } } },
    { m: 1, r: 4, n: 'Keep', x: { s: { m: 1, r: 2 }, e: { m: 1, r: 5 } } }
  ];
  const runs = (death: number | null) => (room: { name: string }) =>
    room.name === 'Lair' ? death : null;

  it('costs the chance of dying on a slope capped near the wall', () => {
    expect(runPenalty(0, null)).toBe(0);
    expect(runPenalty(0.05, null)).toBe(105);
    expect(runPenalty(0.5, null)).toBe(2000);
    expect(runPenalty(0.9, null)).toBe(18_000);
    expect(runPenalty(1, null)).toBe(20_000);
    // Unrun, the pass's share prices it under the same ceiling.
    expect(runPenalty(null, 0.5)).toBe(200);
    expect(runPenalty(null, 31)).toBe(20_000);
    expect(runPenalty(null, null)).toBe(0);
  });

  it('runs through a lair that seldom kills, and says the chance on the step', () => {
    const route = makeWorld(twoWays()).route(roomId(1, 1), roomId(1, 4), {
      danger: runs(1.4),
      runDeath: runs(0.0001)
    });
    expect(route.steps.map((step) => step.name)).toEqual(['Lair', 'Keep']);
    expect(route.steps[0]).toMatchObject({ runDeath: 0.0001 });
    expect(route.steps[0]?.deadly).toBeUndefined();
  });

  it('goes round a run that likely kills, and walks it as the only way', () => {
    const graph = makeWorld(twoWays());
    const round = graph.route(roomId(1, 1), roomId(1, 4), { runDeath: runs(0.6) });
    expect(round.steps.map((step) => step.name)).toEqual(['Long Way', 'Longer Way', 'Keep']);
    const onlyWay = makeWorld(twoWays().filter((room) => room['r'] !== 3 && room['r'] !== 5));
    const through = onlyWay.route(roomId(1, 1), roomId(1, 4), { runDeath: runs(0.6) });
    expect(through.blocked).toBe(false);
    expect(through.cost).toBe(2 + 3000);
    expect(through.steps[0]).toMatchObject({ runDeath: 0.6, deadly: true });
  });

  it('prices by the pass where the fight has not run', () => {
    const route = makeWorld(twoWays()).route(roomId(1, 1), roomId(1, 4), {
      danger: runs(0.5),
      runDeath: runs(null)
    });
    expect(route.steps.map((step) => step.name)).toEqual(['Long Way', 'Longer Way', 'Keep']);
  });

  // The character's own Lair Costs (todo 118), handed in with the request: the
  // same lair at a price of 0 is walked through rather than round.
  it('prices a lair at the asker’s own figure', () => {
    const prices = { ...routePrices(undefined), dangerCost: 0 };
    const through = makeWorld(twoWays()).route(roomId(1, 1), roomId(1, 4), {
      danger: runs(0.5),
      runDeath: runs(null),
      prices
    });
    expect(through.steps.map((step) => step.name)).not.toContain('Long Way');
    expect(through.cost).toBe(2);
  });

  /*
   * Todo 25: a room with no lair is run on its group's wanderers, and its pass
   * share is the monsters the wire timed walking in; the two are different
   * facts, so both are charged.
   */
  it('charges a lair-less room its wanderers’ run beside its pass share', () => {
    const street = (): Array<Record<string, unknown>> =>
      twoWays()
        .filter((room) => room['r'] !== 3 && room['r'] !== 5)
        .map((room) =>
          room['r'] === 2 ? { ...room, n: 'Street', lair: undefined, wd: [7] } : room
        );
    const both = makeWorld(street()).route(roomId(1, 1), roomId(1, 4), {
      danger: (room) => (room.name === 'Street' ? 0.5 : null),
      runDeath: (room) => (room.name === 'Street' ? 0.05 : null)
    });
    expect(both.cost).toBe(2 + 105 + 200);
    expect(both.steps[0]).toMatchObject({ runDeath: 0.05 });
    expect(both.steps[0]?.deadly).toBeUndefined();
    // Unrun, its share still counts and the step says the wanderers are unknown.
    const unrun = makeWorld(street()).route(roomId(1, 1), roomId(1, 4), {
      danger: (room) => (room.name === 'Street' ? 0.5 : null),
      runDeath: () => null
    });
    expect(unrun.cost).toBe(2 + 200);
    expect(unrun.steps[0]).toMatchObject({ wanderersUnweighed: true });
  });
});

/*
 * A route offered through a wall is not the way anybody would choose, so it
 * carries what the shorter way needed: the reader is told *needs the key*
 * rather than handed a walk through a door that will not open (todo 13).
 */
describe('what a room does to whoever stands in it prices the way through it', () => {
  /*
   * The Silver River in miniature. Pier → River → River → Landing is the short
   * way and every river room casts something; Pier → Street → Road → Gate →
   * Landing is the long way and casts nothing.
   */
  /**
   * `dry` rooms of dry land against two of river, so which way is cheaper
   * turns on what the river costs rather than on the shape of the fixture.
   */
  const bothWays = (dry: number): Array<Record<string, unknown>> => [
    { m: 1, r: 1, n: 'Pier', x: { n: { m: 1, r: 2 }, e: { m: 1, r: 10 } } },
    { m: 1, r: 2, n: 'River', sp: 753, x: { s: { m: 1, r: 1 }, n: { m: 1, r: 3 } } },
    { m: 1, r: 3, n: 'River', sp: 753, x: { s: { m: 1, r: 2 }, n: { m: 1, r: 4 } } },
    ...Array.from({ length: dry }, (_, index) => ({
      m: 1,
      r: 10 + index,
      n: 'Street',
      x: {
        [index === 0 ? 'w' : 's']: { m: 1, r: index === 0 ? 1 : 9 + index },
        [index + 1 === dry ? 'w' : 'n']: { m: 1, r: index + 1 === dry ? 4 : 11 + index }
      }
    })),
    { m: 1, r: 4, n: 'Landing', x: { s: { m: 1, r: 3 }, e: { m: 1, r: 10 + dry - 1 } } }
  ];
  const header = {
    items: [{ id: 690, n: 'log raft' }],
    spells: [{ id: 753, n: 'river damage', hz: { d: 15, r: { d: [[null, null, [690]]] } } }]
  };
  const world = (dry = 3) => makeWorld(bothWays(dry), header, 30);
  /** The session's own arithmetic, in miniature: damage over the bar, unless carried. */
  const hazardFor =
    (graph: WorldGraph, hp: number, keys: number[]) =>
    (room: WorldRoom, carrying: readonly number[] = keys) => {
      const hazard = graph.hazardOf(room);
      if (hazard === null || hazardAvoided(hazard, carrying)) return null;
      return (hazard.damage ?? 0) / hp;
    };

  /*
   * The bug this is all for. `Rooms.Spell` had been in the realm file since
   * format 13 and nothing read it, so the whole Silver River was priced at one
   * step a room and a route from the Pier to the Gnoll Encampment went eighty-
   * eight rooms down it rather than a hundred and four through the slums.
   */
  it('walked the short way for free while nothing read the room’s spell', () => {
    const route = world().route(roomId(1, 1), roomId(1, 4), {});
    expect(route.steps.map((step) => step.name)).toEqual(['River', 'River', 'Landing']);
  });

  it('goes the long way round rooms that hurt', () => {
    const graph = world();
    const route = graph.route(roomId(1, 1), roomId(1, 4), { hazard: hazardFor(graph, 100, []) });
    expect(route.steps.map((step) => step.name)).toEqual(['Street', 'Street', 'Street', 'Landing']);
  });

  /* And the item the realm names turns it back into a corridor. */
  it('takes the short way again for a pack holding what stops it', () => {
    const graph = world();
    const route = graph.route(roomId(1, 1), roomId(1, 4), {
      keys: [690],
      packKnown: true,
      hazard: hazardFor(graph, 100, [690])
    });
    expect(route.steps.map((step) => step.name)).toEqual(['River', 'River', 'Landing']);
    expect(route.hazards).toBeUndefined();
  });

  /*
   * Rayzor, 2026-11-06: magma heat (526) states 45 a tick and names no
   * stopper, and the phoenix feather (1000) negates it from the item's side
   * (`Items.NegateSpell`). Worn, the lava rooms cost nothing; carried, they do.
   */
  describe('a worn item that negates the room’s spell', () => {
    const lava = () =>
      makeWorld(
        bothWays(3).map((room) => (room['sp'] === 753 ? { ...room, sp: 526 } : room)),
        {
          items: [{ id: 1000, n: 'phoenix feather', worn: 8, neg: [218, 526] }],
          spells: [{ id: 526, n: 'magma heat', hz: { d: 45 } }]
        },
        30
      );
    const feather: SpellWard = { ...NO_WARD, negates: new Set([218, 526]) };

    it('takes the whole spell off its wearer', () => {
      const graph = lava();
      const pool = graph.get(1, 2)!;
      expect(graph.hazardOf(pool)?.damage).toBe(45);
      expect(graph.hazardOf(pool, null, feather)).toBeNull();
      expect(graph.hazardOf(pool, null, wardOf([], null))).not.toBeNull();
    });

    it('walks the lava for a wearer and names no hazard on the way', () => {
      const graph = lava();
      const hazard = (room: WorldRoom) => {
        const stated = graph.hazardOf(room, null, feather);
        return stated === null ? null : (stated.damage ?? 0) / 100;
      };
      const route = graph.route(roomId(1, 1), roomId(1, 4), { ward: feather, hazard });
      expect(route.steps.map((step) => step.name)).toEqual(['River', 'River', 'Landing']);
      expect(route.hazards).toBeUndefined();
    });
  });

  /*
   * Festus, a Kang, 2026-11-21: `You take 0 damage from the poisonous swamp!`
   * in Misty Bog, and the client walked him out of it four times. gmud.zip's
   * swamp poison (485) is poison-typed (`at` 6) and carries Damage, not Poison.
   */
  describe('a poison-typed room spell and ImmuPoison at 100', () => {
    const bog = () =>
      makeWorld(
        bothWays(3).map((room) => (room['sp'] === 753 ? { ...room, sp: 485 } : room)),
        {
          spells: [
            {
              id: 485,
              n: 'swamp poison',
              ab: [
                [1, 0],
                [144, 0]
              ],
              pw: [2, 20],
              at: 6,
              hz: { d: 11 }
            }
          ]
        },
        34
      );

    it('costs a Kang no health, and anybody else the stated figure', () => {
      const graph = bog();
      const room = graph.get(1, 2)!;
      expect(graph.hazardOf(room)?.damage).toBe(11);
      expect(graph.hazardOf(room, null, wardOf([], 99))?.damage).toBe(11);
      expect(graph.hazardOf(room, null, wardOf([], null))?.damage).toBe(11);
      expect(graph.hazardOf(room, null, wardOf([], 100))?.damage).toBeUndefined();
    });
  });

  it('says on the step what the room took, and names what would stop it', () => {
    const graph = world();
    const route = graph.route(
      roomId(1, 1),
      roomId(1, 4),
      // A bar so large that the river is still the cheap way, so the route is
      // walked and the panel has something to explain.
      { hazard: hazardFor(graph, 100_000, []) },
      { withoutStopper: true }
    );
    expect(route.steps.map((step) => step.name)).toEqual(['River', 'River', 'Landing']);
    expect(route.steps[0]?.hazard).toBeCloseTo(15 / 100_000);
    expect(route.hazards).toEqual([
      {
        id: 753,
        spell: 'river damage',
        rooms: 2,
        share: 15 / 100_000,
        damage: 15,
        unread: false,
        summons: false,
        relocates: false,
        needs: [{ id: 690, name: 'log raft' }],
        needsSpell: [],
        first: { room: roomId(1, 2), name: 'River' }
      }
    ]);
    // And the way that keeps off the river, for a loop leg's trace (todo 20261105-1440-01);
    // a route nobody asked it of pays for no search.
    expect(
      graph.route(roomId(1, 1), roomId(1, 4), { hazard: hazardFor(graph, 100_000, []) })
        .withoutStopper
    ).toBeUndefined();
    expect(route.withoutStopper?.steps.map((step) => step.name)).toEqual([
      'Street',
      'Street',
      'Street',
      'Landing'
    ]);
  });

  /*
   * `failitem 185`, the manhole, opens the plateau's room script: the server
   * checks the pack, and nothing puts the town's manhole in one, so the route
   * offered to collect it first (todo 135).
   */
  describe('an item nobody can hold stops nothing', () => {
    const across = (manhole: Record<string, unknown>) => {
      const graph = makeWorld(
        bothWays(3),
        {
          items: [manhole],
          spells: [{ id: 753, n: 'river damage', hz: { d: 15, r: { d: [[null, null, [185]]] } } }]
        },
        30
      );
      const route = graph.route(roomId(1, 1), roomId(1, 4), {
        hazard: hazardFor(graph, 100_000, [])
      });
      return { hazard: graph.hazardOf(graph.get(1, 2)!), route };
    };

    it('is no stopper, and the route asks for nothing to carry', () => {
      const { hazard, route } = across({ id: 185, n: 'manhole', ngt: 1 });
      expect(hazard).toMatchObject({ damage: 15 });
      expect(hazard?.avoidedBy).toBeUndefined();
      // The river is still crossed and still named, with nothing to carry.
      expect(route.hazards?.map((crossed) => crossed.needs)).toEqual([[]]);
      expect(itemsWanted(route)).toEqual([]);
    });

    it('while a not-gettable item a monster drops still is', () => {
      const { hazard, route } = across({ id: 185, n: 'manhole', ngt: 1, mobs: ['sewer rat'] });
      expect(hazard?.avoidedBy).toEqual([185]);
      expect(itemsWanted(route)).toEqual([{ id: 185, name: 'manhole' }]);
    });
  });

  /*
   * *There is no other way* used to be asserted off the price of a single
   * search: the router walls a deadly room rather than pruning it, so such a
   * room is an expensive option the cheapest route happened to include. This
   * is the search that makes the sentence checkable.
   */
  it('offers the way round the rooms that hurt, where there is one', () => {
    // A bar of 300 puts the river at a twentieth each -- `otherWayShare`, so
    // worth asking about -- and thirty rooms of dry land is dearer than that,
    // so the router walks the river. Which is exactly the case the reader has
    // to be told about: it chose to hurt them and used to say nothing.
    const graph = world(30);
    const cheap = graph.route(
      roomId(1, 1),
      roomId(1, 4),
      { hazard: hazardFor(graph, 300, []) },
      { alternatives: true }
    );
    expect(cheap.steps.map((step) => step.name)).toEqual(['River', 'River', 'Landing']);
    expect(cheap.otherWay?.steps).toHaveLength(31);
    expect(cheap.otherWay?.steps.every((step) => step.hazard === undefined)).toBe(true);
    // Read and chosen, never used to plan a third.
    expect(cheap.otherWay?.otherWay).toBeUndefined();
  });

  it('offers nothing where the plan already is the way round', () => {
    const graph = world();
    const route = graph.route(
      roomId(1, 1),
      roomId(1, 4),
      { hazard: hazardFor(graph, 100, []) },
      { alternatives: true }
    );
    expect(route.steps.every((step) => step.hazard === undefined)).toBe(true);
    expect(route.otherWay).toBeUndefined();
  });

  /*
   * The second alternative, the one asked for by name (todo 01, 2026-09-10):
   * *I know there is another way, through the Silvermere River, but it needs
   * a log raft.* The way round avoids the rooms the plan priced badly and so
   * can never find the river; this asks where the search would go with every
   * item-stopped hazard switched off, and offers it where that is materially
   * shorter, priced as the premise says and naming what the pack lacks.
   */
  describe('the way with the right items', () => {
    const asked = (graph: WorldGraph, hp: number, keys: number[]) =>
      graph.route(
        roomId(1, 1),
        roomId(1, 4),
        { hazard: hazardFor(graph, hp, keys), keys, packKnown: true },
        { alternatives: true }
      );

    it('offers it where it is materially shorter, priced as carried, naming the item', () => {
      // Thirty rooms of dry land against two of river at 15 of a 100-point bar:
      // the plan goes round, and the river is the way for a character with a raft.
      const graph = world(30);
      const route = asked(graph, 100, []);
      expect(route.steps).toHaveLength(31);
      expect(route.carrying?.steps.map((step) => step.name)).toEqual(['River', 'River', 'Landing']);
      expect(route.carrying?.steps.every((step) => step.hazard === undefined)).toBe(true);
      expect(route.carrying?.hazards?.[0]?.needs).toEqual([{ id: 690, name: 'log raft' }]);
      // Read and chosen, never used to plan a third.
      expect(route.carrying?.carrying).toBeUndefined();
    });

    it('withholds a way that is shorter by a corner cut', () => {
      // Eight rooms of dry land: the river saves six steps, under the floor.
      expect(asked(world(8), 100, []).carrying).toBeUndefined();
    });

    it('offers nothing where the plan already carries what it needs', () => {
      const route = asked(world(30), 100, [690]);
      expect(route.steps).toHaveLength(3);
      expect(route.carrying).toBeUndefined();
    });

    it('is not planned for a walk that is not read, and nor is the way round', () => {
      const graph = world(30);
      const route = graph.route(roomId(1, 1), roomId(1, 4), { hazard: hazardFor(graph, 100, []) });
      expect(route.carrying).toBeUndefined();
      const river = graph.route(roomId(1, 1), roomId(1, 4), { hazard: hazardFor(graph, 300, []) });
      expect(river.steps).toHaveLength(3);
      expect(river.otherWay).toBeUndefined();
    });
  });

  /*
   * A room whose own spell takes the whole bar is walled exactly as a lair
   * expected to kill is, and has to *say so* by the same word: the head of the
   * plan reads `deadly` off the step, and it was set from the lair alone. Down
   * a corridor with no dry way at all, so the router has to walk it.
   */
  it('calls a step deadly when the room’s own spell takes the whole bar', () => {
    const oneWay = [
      { m: 1, r: 1, n: 'Pier', x: { n: { m: 1, r: 2 } } },
      { m: 1, r: 2, n: 'River', sp: 753, x: { s: { m: 1, r: 1 }, n: { m: 1, r: 4 } } },
      { m: 1, r: 4, n: 'Landing', x: { s: { m: 1, r: 2 } } }
    ];
    const graph = makeWorld(oneWay, header, 30);
    // 15 damage against a 10-point bar: expected to die there.
    const route = graph.route(roomId(1, 1), roomId(1, 4), { hazard: hazardFor(graph, 10, []) });
    const river = route.steps.find((step) => step.name === 'River');
    expect(river?.hazard).toBeCloseTo(1.5);
    expect(river?.deadly).toBe(true);
  });

  /*
   * **A way round is expected to be dearer, and cost was briefly the test.**
   * Pruning can only remove options, so a way round always costs at least what
   * the plan costs — and a plan holding a deadly room costs `wallCost`, so
   * every alternative was refused on the one route whose panel says *and there
   * is no other way*. What is offered instead is a way that is not deadly,
   * whatever it costs, carrying what it needs: trading a certain death for a
   * door somebody can go and find the key to is the choice worth putting in
   * front of them, and it is only a choice if the door is named.
   */
  it('offers a walled way round a deadly one, and names what it needs', () => {
    const graph = makeWorld(
      [
        { m: 1, r: 1, n: 'Gate', x: { n: { m: 1, r: 2 }, e: { m: 1, r: 3 } } },
        { m: 1, r: 2, n: 'Lair', lair: '(Max 1): 7,', x: { n: { m: 1, r: 4 } } },
        // The dry way, behind a door this character has no key for and no
        // skill the realm accepts instead.
        { m: 1, r: 3, n: 'Locked Way', x: { n: { m: 1, r: 5, i: 'Key: 12' } } },
        { m: 1, r: 5, n: 'Beyond', x: { w: { m: 1, r: 4 } } },
        { m: 1, r: 4, n: 'Keep', x: {} }
      ],
      { items: [{ id: 12, n: 'brass key' }], mobs: [{ i: [7], n: 'ogre', hp: 90 }] },
      30
    );
    const route = graph.route(
      roomId(1, 1),
      roomId(1, 4),
      {
        danger: (room) => (room.name === 'Lair' ? 1.4 : null),
        packKnown: true,
        keys: []
      },
      { alternatives: true }
    );
    expect(route.steps.map((step) => step.name)).toEqual(['Lair', 'Keep']);
    expect(lairsAlong(route.steps).deadly).toEqual({ room: '1/2', name: 'Lair' });
    // And the client actually looked, rather than asserting the absolute.
    expect(route.otherWay?.steps.map((step) => step.name)).toEqual([
      'Locked Way',
      'Beyond',
      'Keep'
    ]);
    // Its own crossing, on its own head — not what a cheaper way needed.
    expect(route.otherWay?.walls?.map((block) => block.kind)).toEqual(['key']);
    expect(route.otherWay?.blocks).toBeUndefined();
    expect(route.otherWay?.steps.some((step) => step.deadly === true)).toBe(false);
  });

  /*
   * Reported 2026-09-13: Dragon's Teeth Hills to the Bank of Rhudaur planned
   * eighty-six steps through `2/176`, whose south door reads `Key: 593 [or 81
   * picklocks]`, against a character with 0 picklocks and no key — and said
   * nothing until the walker stopped at the door. In Paradigm's data that
   * door is Rhudaur's only entrance, so the plan was right to walk it and
   * wrong to be silent about it.
   */
  it('names a door below the character on the plan, and says when there is no other way', () => {
    const graph = makeWorld(
      [
        {
          m: 1,
          r: 1,
          n: 'Rocky Valley, Massive Doors',
          x: { s: { m: 1, r: 2, i: 'Key: 593 [or 81 picklocks]' } }
        },
        { m: 1, r: 2, n: 'Rhudaur, Massive Doors', x: { s: { m: 1, r: 3 } } },
        { m: 1, r: 3, n: 'Bank of Rhudaur', x: {} }
      ],
      { items: [{ id: 593, n: 'black serpent key' }], mobs: [] },
      30
    );
    const traveller: Traveller = { pickSkill: 0, strength: 50, keys: [], packKnown: true };
    const route = graph.route(roomId(1, 1), roomId(1, 3), traveller, { alternatives: true });
    expect(route.blocked).toBe(false);
    expect(route.cost).toBeGreaterThanOrEqual(100_000);
    expect(route.walls).toEqual([
      {
        kind: 'door',
        at: '1/1',
        to: '1/2',
        name: 'Rhudaur, Massive Doors',
        pickDifficulty: 81,
        picklocks: 0,
        strength: 50,
        keyId: 593,
        itemName: 'black serpent key'
      }
    ]);
    expect(describeBlock(route.walls![0]!)).toBe(
      'Rhudaur, Massive Doors is locked — needs black serpent key or 81 picklocks; you have 0 picklocks'
    );
    // The gates-open way is this way, so nothing cheaper is claimed to exist;
    // and the way round was looked for and not found, rather than never asked.
    expect(route.blocks).toBeUndefined();
    expect(route.otherWay).toBeUndefined();
    // With the skill it is a door like any other, and nothing is said.
    const picker = graph.route(
      roomId(1, 1),
      roomId(1, 3),
      { ...traveller, pickSkill: 400 },
      { alternatives: true }
    );
    expect(picker.walls).toBeUndefined();
    expect(picker.cost).toBeLessThan(1000);
    // An unread sheet is priced as unable to force it, and said so — never as 0.
    const unread = graph.route(roomId(1, 1), roomId(1, 3), { keys: [], packKnown: true });
    expect(unread.walls?.[0]).toMatchObject({ kind: 'door', picklocks: null, strength: null });
    expect(describeBlock(unread.walls![0]!)).toContain('your picklocks is not known yet');
  });

  it('looks for a way round a door it cannot force, avoiding the door and not the room beyond', () => {
    const graph = makeWorld(
      [
        {
          m: 1,
          r: 1,
          n: 'Gate',
          x: { n: { m: 1, r: 2, i: 'Door [301 picklocks/strength]' }, e: { m: 1, r: 3 } }
        },
        { m: 1, r: 2, n: 'Hall', x: { n: { m: 1, r: 4 } } },
        { m: 1, r: 3, n: 'Side Passage', x: { n: { m: 1, r: 5, i: 'Key: 12' } } },
        { m: 1, r: 5, n: 'Beyond', x: { w: { m: 1, r: 2 } } },
        { m: 1, r: 4, n: 'Keep', x: {} }
      ],
      { items: [{ id: 12, n: 'brass key' }], mobs: [] },
      30
    );
    const traveller: Traveller = { pickSkill: 10, strength: 40, keys: [], packKnown: true };
    const route = graph.route(roomId(1, 1), roomId(1, 4), traveller, { alternatives: true });
    expect(route.steps.map((step) => step.name)).toEqual(['Hall', 'Keep']);
    expect(route.walls?.map((block) => block.kind)).toEqual(['door']);
    // The way round arrives in the Hall too: the door was avoided, not the room.
    expect(route.otherWay?.steps.map((step) => step.name)).toEqual([
      'Side Passage',
      'Beyond',
      'Hall',
      'Keep'
    ]);
    expect(route.otherWay?.walls?.map((block) => block.kind)).toEqual(['key']);
    // A loop's leg pays for no second search.
    expect(graph.route(roomId(1, 1), roomId(1, 4), traveller).otherWay).toBeUndefined();
  });

  it('refuses a way round that is expected to kill you as well', () => {
    const graph = makeWorld(
      [
        { m: 1, r: 1, n: 'Gate', x: { n: { m: 1, r: 2 }, e: { m: 1, r: 3 } } },
        { m: 1, r: 2, n: 'Lair', lair: '(Max 1): 7,', x: { n: { m: 1, r: 4 } } },
        { m: 1, r: 3, n: 'Den', lair: '(Max 1): 7,', x: { n: { m: 1, r: 4 } } },
        { m: 1, r: 4, n: 'Keep', x: {} }
      ],
      { mobs: [{ i: [7], n: 'ogre', hp: 90 }] },
      30
    );
    const route = graph.route(
      roomId(1, 1),
      roomId(1, 4),
      { danger: () => 1.4 },
      { alternatives: true }
    );
    expect(lairsAlong(route.steps).deadly).not.toBeNull();
    expect(route.otherWay).toBeUndefined();
  });

  it('offers nothing where the only way is the one that hurts', () => {
    const oneWay = [
      { m: 1, r: 1, n: 'Pier', x: { n: { m: 1, r: 2 } } },
      { m: 1, r: 2, n: 'River', sp: 753, x: { s: { m: 1, r: 1 }, n: { m: 1, r: 4 } } },
      { m: 1, r: 4, n: 'Landing', x: { s: { m: 1, r: 2 } } }
    ];
    const graph = makeWorld(oneWay, header, 30);
    const route = graph.route(
      roomId(1, 1),
      roomId(1, 4),
      { hazard: hazardFor(graph, 150, []) },
      { alternatives: true }
    );
    expect(route.steps.map((step) => step.name)).toEqual(['River', 'Landing']);
    expect(route.otherWay).toBeUndefined();
  });
});

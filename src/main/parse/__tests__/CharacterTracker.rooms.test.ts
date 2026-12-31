/**
 * CharacterTracker: the room, its exits and occupants, and where the character is after each move.
 * Helpers and hooks: `CharacterTracker.harness.ts`.
 */
import { describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { WorldGraph } from '../../world/WorldGraph';
import { CharacterTracker } from '../CharacterTracker';
import { parseExit } from '../room';
import { Classifier } from '../Classifier';
import type { StreamLine } from '../../../shared/types';
import { NO_LORE } from '../../../shared/lore';
import type { Discovery } from '../../../shared/memory';
import { NO_BELONGINGS, type BelongingsSink, type KeptRoom } from '../../../shared/belongings';
import { DEFAULT_INTERNAL } from '../../../shared/internal';
import { Step, TUNING, names, play, realm } from './CharacterTracker.harness';

/*
 * Which of the realm's rows an occupant is, decided by the room it is standing
 * in rather than by the room behind you (2026-09-10).
 *
 * `Also here:` arrives before `Obvious exits:` completes the room, so the
 * address in hand when the list is read is the previous room's. And
 * `classifyOccupant` takes a name-only lookup, so the occupant's own
 * `disposition` and `uncertain` came off the fold while `occupant.mob` came
 * off the row — the two halves `AutoCombat` reads in one filter.
 */
describe('an occupant is the row its own room resolves it to', () => {
  function twoLairs(): WorldGraph {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-rows-'));
    const file = path.join(dir, 'rooms.jsonl.gz');
    const header = JSON.stringify({
      v: 101,
      source: 'test',
      rooms: 2,
      generatedAt: 'x',
      mobs: [
        {
          n: 'gnoll scout',
          hp: 100,
          hi: 830,
          i: [224, 2204],
          // One of the two costs evil points to attack.
          ep: 's',
          // The fold: the worst disposition of the two, marked uncertain
          // because they disagree, and the high end of the health.
          d: 'h',
          x: 1,
          rw: [
            { hp: 100, d: 'p' },
            { hp: 830, d: 'h', ep: 1 }
          ]
        }
      ]
    });
    const rooms = [
      { m: 1, r: 1, n: 'Guard Post', x: { e: { m: 1, r: 2 } }, lair: '(Max 1): 2204,' },
      { m: 1, r: 2, n: 'Gnoll Tent', x: { w: { m: 1, r: 1 } }, lair: '(Max 1): 224,' }
    ];
    const body = [header, ...rooms.map((r) => JSON.stringify(r))].join('\n') + '\n';
    fs.writeFileSync(file, zlib.gzipSync(body));
    const graph = WorldGraph.load(file);
    fs.rmSync(dir, { recursive: true, force: true });
    return graph;
  }

  /** Standing in the Guard Post, then stepping east into the Gnoll Tent. */
  const walk = (): CharacterTracker =>
    play(
      [
        '[HP=98]:',
        'Guard Post',
        'Obvious exits: east',
        '[HP=98]:e',
        'Gnoll Tent',
        'Also here: gnoll scout.',
        'Obvious exits: west',
        '[HP=98]:'
      ],
      twoLairs()
    );

  it('answers the room it arrived in, not the one it stepped out of', () => {
    const [scout] = walk().current.room.occupants;
    // Row 224 — the Gnoll Tent's own. Resolved against the Guard Post, which
    // is where `Also here:` was read, it would be row 2204's 830.
    expect(scout?.mob).toMatchObject({ hp: 100, row: { id: 224, how: 'here' } });
  });

  it('and the classification agrees with it, because one filter reads both', () => {
    const [scout] = walk().current.room.occupants;
    expect(scout?.mob?.disposition).toBe('passive');
    // The fold says hostile-and-uncertain; the row says passive and is certain
    // about itself. `AutoCombat` reads these two, not `mob`.
    expect(scout?.disposition).toBe('passive');
    expect(scout?.uncertain).toBe(false);
    // Nor is it refused for what attacking the other row costs (Yang, 2026-12-27).
    expect(scout?.costly).toBe('never');
  });

  /*
   * A monster that comes after the room was read is one of the rows the room
   * names too (Yang, 2026-12-27: `A small giant rat creeps into the room`).
   */
  it.each([
    ['walks in', 'A gnoll scout creeps into the room from the west!'],
    ['swings first', 'The gnoll scout slashes you for 5 damage!']
  ])('answers the room for one that %s', (_how, line) => {
    const tracker = play(
      ['[HP=98]:', 'Gnoll Tent', 'Obvious exits: west', `[HP=98]:${line}`, '[HP=98]:'],
      twoLairs()
    );
    const [scout] = tracker.current.room.occupants;
    expect(scout).toMatchObject({ disposition: 'passive', uncertain: false, costly: 'never' });
    expect(scout?.mob).toMatchObject({ hp: 100, row: { id: 224, how: 'here' } });
  });

  it('keeps the realm’s answer when a listing re-reads the room', () => {
    const tracker = play(
      [
        '[HP=98]:',
        'Gnoll Tent',
        'Also here: gnoll scout.',
        'Obvious exits: west',
        '[HP=98]:who',
        '             Current Adventurers',
        '             ===================',
        '             Vaelor                -  Apprentice',
        '[HP=98]:'
      ],
      twoLairs()
    );
    // `reclassify` returns what `classifyOccupant` answers, and that shape
    // carries no entity: the listing was dropping the row from every monster
    // in the room, and `Also here:` routinely arrives before the first one.
    const [scout] = tracker.current.room.occupants;
    expect(scout?.mob).toMatchObject({ hp: 100, row: { id: 224 } });
    expect(scout?.disposition).toBe('passive');
  });
});

describe('room assembly', () => {
  const room = [
    'Newhaven, Village Entrance',
    '    Welcome to Newhaven! You are standing at the crude wooden gates.',
    'You notice newbie manual here.',
    'Also here: Nathaniel.',
    'Obvious exits: north, south, west, southeast'
  ];

  it('assembles a room and completes it on the exits line', () => {
    const r = play(room).current.room;
    expect(r.name).toBe('Newhaven, Village Entrance');
    expect(r.exits.map((e) => e.direction)).toEqual(['n', 's', 'w', 'se']);
    expect(names(r.occupants)).toEqual(['Nathaniel']);
    expect(r.items.map((item) => item.name)).toEqual(['newbie manual']);
  });

  it('publishes nothing until exits arrive', () => {
    // Exits complete a room; everything before is a draft. A half-room on the
    // HUD is worse than the previous one.
    expect(play(room.slice(0, 4)).current.room.name).toBeNull();
  });

  /*
   * The server wraps both listings at a word boundary (todo 03, 2026-09-12),
   * and the joined record has to reach the draft before the exits close it.
   * Live: this pile was walked through six times and never seen.
   */
  it('assembles a room whose floor and occupants the server wrapped', () => {
    const r = play([
      'Ancient Stronghold, Stable',
      'You notice 39 gold crowns, 72 silver nobles, 4 copper farthings, ice crystal',
      'falchion, iron earrings, crimson cloak, platinum bracers, gold jeweled ring,',
      'black leather belt here.',
      'Also here: short wererat, wererat,',
      'wererat.',
      'Obvious exits: closed door south'
    ]).current.room;
    expect(r.name).toBe('Ancient Stronghold, Stable');
    expect(r.items.map((item) => item.name)).toEqual([
      'ice crystal falchion',
      'iron earrings',
      'crimson cloak',
      'platinum bracers',
      'gold jeweled ring',
      'black leather belt'
    ]);
    expect(r.cash).toMatchObject({ gold: 39, silver: 72, copper: 4 });
    expect(names(r.occupants)).toEqual(['short wererat', 'wererat', 'wererat']);
  });

  /* Festus's wire, 2026-11-03: the eighth exit folded onto a line of its own. */
  it('completes a room with every exit of a list the server wrapped', () => {
    const r = play([
      'Blackwood Forest, Webbed Lair',
      'Obvious exits: north, south, east, west, northeast, northwest, southeast,',
      'southwest'
    ]).current.room;
    expect(r.name).toBe('Blackwood Forest, Webbed Lair');
    expect(r.exits.map((exit) => exit.direction)).toEqual([
      'n',
      's',
      'e',
      'w',
      'ne',
      'nw',
      'se',
      'sw'
    ]);
  });

  /*
   * A death is a teleport and clears the trail, which is right for the escape
   * and would destroy the one fact going back for the kit needs (todo 07).
   */
  it('records where the character died, before the trail is cleared', () => {
    const tracker = play([...room, 'Location: 1,2150', 'You have been killed!']);
    expect(tracker.current.lastDeath).toMatchObject({
      map: 1,
      number: 2150,
      name: 'Newhaven, Village Entrance'
    });
    expect(tracker.trail).toEqual([]);
  });

  /*
   * The user, 2026-11-30: a gravestone on every corpse; 2026-12-18: until one
   * of the items died with is taken in its room, or a day after the first move.
   */
  describe('the corpses', () => {
    const rooms = (tracker: CharacterTracker): string[] =>
      tracker.current.corpses.map((corpse) => `${corpse.map}/${corpse.room}`);
    const diedIn = (number: number): string[] => [
      ...room,
      `Location: 1,${number}`,
      'You have been killed!',
      ...room,
      'Location: 1,1'
    ];

    it('keeps one for every death, each in the room it happened in', () => {
      const tracker = play([...diedIn(2150), ...diedIn(2151)]);
      expect(rooms(tracker)).toEqual(['1/2150', '1/2151']);
      expect(tracker.current.corpses[0]).toMatchObject({ name: 'Newhaven, Village Entrance' });
    });

    it('keeps a corpse when the character walks into its room', () => {
      const after = play([...diedIn(2150), ...diedIn(2151), ...room, 'Location: 1,2150']);
      expect(rooms(after)).toEqual(['1/2150', '1/2151']);
    });

    it('takes a corpse off once an item it held is taken in its room, and only that one', () => {
      const listed = ['You are carrying torch', 'You have no keys.', '[HP=34]:'];
      const back = [...room, 'Location: 1,2150'];
      const lines = [...listed, ...diedIn(2150), ...listed, ...diedIn(2151), ...back];
      expect(rooms(play([...lines, 'You took newbie manual.']))).toHaveLength(2);
      expect(rooms(play([...lines, 'You took torch.']))).toEqual(['1/2151']);
    });

    it('keeps no corpse for a death in a room the client could not place', () => {
      const placed = play(diedIn(2150));
      expect(rooms(placed)).toHaveLength(1);
      expect(play([...room, 'You have been killed!']).current.corpses).toEqual([]);
    });
  });

  /* 2026-10-02: the purse carried into a fatal fight sent the dead character to a toll gate. */
  it('empties the pack and the purse on a death, the listing before it notwithstanding', () => {
    const tracker = play([
      ...room,
      'You are carrying 6 gold crowns, 38 silver nobles, 101 copper farthings',
      'Wealth: 1081 copper farthings',
      'You have been killed!'
    ]);
    expect(tracker.current.inventory.wealth).toBe(0);
    expect(tracker.current.inventory.items).toEqual([]);
    expect(tracker.current.inventory.coins.gold).toBe(0);
  });

  it('does not leak a fragment of one room into the next', () => {
    // The failure mode in megamind-client's roomHandler: mutable fields carried
    // across, so a missed line put the wrong occupants in the new room.
    const tracker = play([...room, 'Newhaven, Weapons Shop', 'Obvious exits: south']);
    expect(tracker.current.room.name).toBe('Newhaven, Weapons Shop');
    expect(tracker.current.room.exits.map((e) => e.direction)).toEqual(['s']);
    expect(tracker.current.room.occupants).toEqual([]);
    expect(tracker.current.room.items).toEqual([]);
  });

  it('applies reported coordinates to the room they describe', () => {
    const tracker = play(['Location:   5,1201']);
    expect(tracker.current.room.map).toBe(5);
    expect(tracker.current.room.number).toBe(1201);
  });

  it('clears stale coordinates when a new room arrives', () => {
    // `Location: 5,1201` describes where you were. Carrying it into the next
    // room is a confidently wrong location, which sends the pathfinder
    // somewhere else entirely. Without a world graph to re-resolve against,
    // unknown is the honest answer.
    const tracker = play(['Location:   5,1201', ...room]);
    expect(tracker.current.room.name).toBe('Newhaven, Village Entrance');
    expect(tracker.current.room.map).toBeNull();
    expect(tracker.current.room.resolvedBy).toBeNull();
  });

  it('splits an occupant list on both commas and "and"', () => {
    const tracker = play(['Also here: Nathaniel, Masta and Rayzor.', 'Obvious exits: north']);
    expect(names(tracker.current.room.occupants)).toEqual(['Nathaniel', 'Masta', 'Rayzor']);
  });
});

describe('exit parsing', () => {
  it('reads a plain direction as its canonical short code', () => {
    // One representation everywhere: the realm database uses short codes, and
    // holding two is what let exit-signature resolution silently never match.
    expect(parseExit('north')).toEqual({ direction: 'n', note: null });
    expect(parseExit('n')).toEqual({ direction: 'n', note: null });
  });

  it('separates an obstacle from its direction', () => {
    // A real capture from the local server: `Obvious exits: north, east,
    // closed gate west`. Splitting naively leaves an "exit" that is not a
    // direction and cannot be pathed on.
    expect(parseExit('closed gate west')).toEqual({ direction: 'w', note: 'closed gate' });
  });

  it('prefers the longer compass direction', () => {
    expect(parseExit('northeast').direction).toBe('ne');
    expect(parseExit('door northwest')).toEqual({ direction: 'nw', note: 'door' });
  });

  /*
   * The server's other pair of words for the vertical ways, and the only two
   * it uses for them in a printed exit list: `Obvious exits: north, open trap
   * door below` — 20 lines across five captures, and never a bare `below`.
   * Unread until 2026-09-06, so a trapdoor the server printed was a direction
   * no route could plan on, and a walk that searched one out had no way to
   * recognise it had been found.
   */
  it('reads the trapdoor words the corpus prints', () => {
    expect(parseExit('open trap door below')).toEqual({
      direction: 'd',
      note: 'open trap door'
    });
    expect(parseExit('open trap door above')).toEqual({
      direction: 'u',
      note: 'open trap door'
    });
    expect(parseExit('open trapdoor below')).toEqual({ direction: 'd', note: 'open trapdoor' });
  });

  /* And they never shadow the words they sit beside. */
  it('still reads up and down themselves', () => {
    expect(parseExit('up')).toEqual({ direction: 'u', note: null });
    expect(parseExit('down')).toEqual({ direction: 'd', note: null });
    expect(parseExit('open trap door up')).toEqual({ direction: 'u', note: 'open trap door' });
  });

  it('keeps an unrecognised exit rather than dropping it', () => {
    // Silently losing an exit strands a route; keeping it lets phase 4 report
    // that it could not understand one.
    expect(parseExit('gate')).toEqual({ direction: 'gate', note: null });
  });

  it('parses a real mixed exits line end to end', () => {
    const tracker = play(['Bank of Godfrey', 'Obvious exits: north, east, closed gate west']);
    // The wire's own halves. With no realm loaded there is nowhere for them
    // to lead, and a null destination is the honest answer rather than a guess.
    expect(tracker.current.room.exits.map((exit) => [exit.direction, exit.note])).toEqual([
      ['n', null],
      ['e', null],
      ['w', 'closed gate']
    ]);
  });
});

describe('locating the character in the world', () => {
  const file = path.resolve('resources/world/paradigm.jsonl.gz');
  const available = fs.existsSync(file);
  const world = available ? WorldGraph.load(file) : null;

  /** Same as `play`, but with a world graph and observed commands. */
  function walk(script: Array<string | { send: string }>): CharacterTracker {
    const classifier = new Classifier();
    const tracker = new CharacterTracker(world ?? undefined);
    let seq = 0;
    for (const entry of script) {
      if (typeof entry === 'object') {
        tracker.observeCommand(entry.send);
        continue;
      }
      seq += 1;
      const line: StreamLine = {
        seq,
        at: 1_700_000_000_000 + seq,
        text: entry,
        plain: entry,
        terminator: 'newline'
      };
      const { block, batch } = classifier.classify(line);
      tracker.apply(block);
      if (batch) tracker.apply(batch);
    }
    return tracker;
  }

  it.runIf(available)('resolves a uniquely named room to its coordinates', () => {
    // Exactly what the live server showed: Bank of Godfrey, north/east/west.
    const tracker = walk(['Bank of Godfrey', 'Obvious exits: north, east, closed gate west']);
    expect(tracker.current.room.map).toBe(1);
    expect(tracker.current.room.number).toBe(297);
    expect(tracker.current.room.resolvedBy).toBe('unique-name');
  });

  it.runIf(available)('follows a movement command into the next room', () => {
    const bank = world!.get(1, 297)!;
    const north = bank.exits.find((e) => e.direction === 'n')!;
    const next = world!.get(north.map, north.room)!;

    const tracker = walk([
      'Bank of Godfrey',
      'Obvious exits: north, east, closed gate west',
      { send: 'n' },
      next.name,
      `Obvious exits: ${next.exits.map((e) => e.direction).join(', ')}`
    ]);

    expect(tracker.current.room.number).toBe(next.room);
    expect(tracker.current.room.resolvedBy).toBe('movement');
    expect(tracker.current.room.confidence).toBeGreaterThan(0.9);
  });

  it.runIf(available)('reports ambiguity rather than guessing', () => {
    // Many rooms share a name; picking one would be confidently wrong.
    const tracker = walk(['Mossy Tunnel', 'Obvious exits: north']);
    if (tracker.current.room.map === null) {
      expect(tracker.current.room.ambiguous).toBeGreaterThan(0);
      expect(tracker.current.room.confidence).toBeLessThan(1);
    }
  });

  it.runIf(available)('leaves an unknown room unlocated', () => {
    const tracker = walk(['Some Room That Does Not Exist', 'Obvious exits: north']);
    expect(tracker.current.room.name).toBe('Some Room That Does Not Exist');
    expect(tracker.current.room.map).toBeNull();
    expect(tracker.current.room.resolvedBy).toBeNull();
  });
});

describe('room description', () => {
  /** The real paragraph the local server prints for the Adventurer's Guild. */
  const guild = [
    "Newhaven, Adventurer's Guild",
    '    This nicely crafted room is well furnished and decorated with things that',
    'you have never seen before, from strange exotic weapons, to swirling vials of',
    'liquid.',
    'Also here: Corwyn.',
    'Obvious exits: south'
  ];

  it('collects the prose between the name and the exits', () => {
    const room = play(guild).current.room;
    expect(room.description).toMatch(/^This nicely crafted room/);
    expect(room.description).toMatch(/swirling vials of liquid\.$/);
  });

  it('does not put the description in the room until the room is complete', () => {
    // Half a paragraph is not a fact about anywhere.
    const partial = play(guild.slice(0, 4)).current.room;
    expect(partial.description).toBeNull();
  });

  it('is null when the server sends none', () => {
    const room = play(["Newhaven, Adventurer's Guild", 'Obvious exits: south']).current.room;
    expect(room.description).toBeNull();
  });

  it('discards a draft description when a new room starts', () => {
    // The failure mode of `megamind-client`'s mutable accumulator: fragments of
    // one room leaking into the next.
    const room = play([
      'Newhaven, Narrow Road',
      '    A dusty path leads away.',
      "Newhaven, Adventurer's Guild",
      '    This nicely crafted room is well furnished.',
      'Obvious exits: south'
    ]).current.room;
    expect(room.name).toBe("Newhaven, Adventurer's Guild");
    expect(room.description).toBe('This nicely crafted room is well furnished.');
  });

  it('does not sweep up unrecognised output when no room is open', () => {
    const state = play(['Something the parser has never seen.']).current;
    expect(state.room.description).toBeNull();
  });
});

describe('a second look at the same room', () => {
  /*
   * Re-deriving the location on every room block *loses* information: the
   * ladder can only return what a name and an exit list support, so certainty
   * from `pro` decays into inference the moment the player types `l`.
   *
   * These need a world to resolve against, so they build a two-room one rather
   * than depending on the shipped realm data.
   */
  const GUILD = { m: 1, r: 2147, n: "Newhaven, Adventurer's Guild", x: { s: { m: 1, r: 2146 } } };
  const ROAD = { m: 1, r: 2146, n: 'Newhaven, Narrow Road', x: { n: { m: 1, r: 2147 } } };

  function world(): WorldGraph {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-tracker-'));
    const file = path.join(dir, 'rooms.jsonl.gz');
    const header = JSON.stringify({ v: 1, source: 'test', rooms: 2, generatedAt: 'x' });
    fs.writeFileSync(
      file,
      zlib.gzipSync([header, JSON.stringify(GUILD), JSON.stringify(ROAD)].join('\n') + '\n')
    );
    const graph = WorldGraph.load(file);
    fs.rmSync(dir, { recursive: true, force: true });
    return graph;
  }

  /** A tracker that can resolve, plus a way to keep feeding it. */
  function session(): { tracker: CharacterTracker; feed: (lines: string[]) => void } {
    const classifier = new Classifier();
    const tracker = new CharacterTracker(world());
    let seq = 0;
    const feed = (lines: string[]): void => {
      for (const plain of lines) {
        seq += 1;
        const line: StreamLine = {
          seq,
          at: 1_700_000_000_000 + seq,
          text: plain,
          plain,
          terminator: 'newline'
        };
        const { block, batch } = classifier.classify(line);
        tracker.apply(block);
        if (batch) tracker.apply(batch);
      }
    };
    return { tracker, feed };
  }

  const GUILD_LINES = ["Newhaven, Adventurer's Guild", 'Obvious exits: south'];
  const ROAD_LINES = ['Newhaven, Narrow Road', 'Obvious exits: north'];

  it('keeps a location the realm stated outright', () => {
    const { tracker, feed } = session();
    feed(['Location:            1,2147', ...GUILD_LINES]);
    expect(tracker.current.room).toMatchObject({
      map: 1,
      number: 2147,
      resolvedBy: 'coordinates',
      confidence: 1
    });
  });

  it('still says coordinates after looking again', () => {
    const { tracker, feed } = session();
    feed(['Location:            1,2147', ...GUILD_LINES, ...GUILD_LINES]);
    expect(tracker.current.room.resolvedBy).toBe('coordinates');
  });

  it('re-derives when the room actually changed', () => {
    // Carrying a location past a real move would be the worst failure of all:
    // a confidently wrong position sends the pathfinder somewhere else.
    const { tracker, feed } = session();
    feed(['Location:            1,2147', ...GUILD_LINES]);
    tracker.observeCommand('s');
    feed(ROAD_LINES);
    expect(tracker.current.room).toMatchObject({
      name: 'Newhaven, Narrow Road',
      number: 2146,
      resolvedBy: 'movement'
    });
  });

  it('re-derives when the name differs without a move', () => {
    // Something moved us that we did not do. The old belief is worthless.
    const { tracker, feed } = session();
    feed(['Location:            1,2147', ...GUILD_LINES, ...ROAD_LINES]);
    expect(tracker.current.room.name).toBe('Newhaven, Narrow Road');
    expect(tracker.current.room.resolvedBy).not.toBe('coordinates');
  });
});

/*
 * The room the character stood in outlives the socket, the account menu and a
 * relaunch, so the map goes on drawing it. The first room the server prints
 * after login keeps it when it is that room and replaces it when it is not.
 */
describe('the last room outlives the socket', () => {
  const GUILD = { m: 1, r: 2147, n: "Newhaven, Adventurer's Guild", x: { s: { m: 1, r: 2146 } } };
  const ROAD = { m: 1, r: 2146, n: 'Newhaven, Narrow Road', x: { n: { m: 1, r: 2147 } } };
  const GUILD_LINES = [
    "Newhaven, Adventurer's Guild",
    'Also here: kobold thief.',
    'Obvious exits: south'
  ];
  const ROAD_LINES = ['Newhaven, Narrow Road', 'Obvious exits: north'];

  function session(
    record: BelongingsSink = NO_BELONGINGS,
    kept: KeptRoom | null = null
  ): {
    tracker: CharacterTracker;
    feed: (lines: string[]) => void;
  } {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-tracker-'));
    const file = path.join(dir, 'rooms.jsonl.gz');
    const header = JSON.stringify({ v: 1, source: 'test', rooms: 2, generatedAt: 'x' });
    fs.writeFileSync(
      file,
      zlib.gzipSync([header, JSON.stringify(GUILD), JSON.stringify(ROAD)].join('\n') + '\n')
    );
    const graph = WorldGraph.load(file);
    fs.rmSync(dir, { recursive: true, force: true });
    const classifier = new Classifier();
    const tracker = new CharacterTracker(
      graph,
      NO_LORE,
      undefined,
      undefined,
      undefined,
      undefined,
      kept
    );
    tracker.useBelongings(record);
    let seq = 0;
    const feed = (lines: string[]): void => {
      for (const plain of lines) {
        seq += 1;
        const at = 1_700_000_000_000 + seq;
        const { block, batch } = classifier.classify({
          seq,
          at,
          text: plain,
          plain,
          terminator: 'newline'
        });
        tracker.apply(block);
        if (batch) tracker.apply(batch);
      }
    };
    return { tracker, feed };
  }

  it('keeps the room when the socket closes, without who was in it', () => {
    const { tracker, feed } = session();
    feed(['Location:            1,2147', ...GUILD_LINES]);
    expect(tracker.current.room.occupants).not.toEqual([]);
    tracker.leaveRealm();
    expect(tracker.current.room).toMatchObject({
      name: GUILD.n,
      map: 1,
      number: 2147,
      resolvedBy: 'remembered',
      occupants: [],
      items: []
    });
  });

  it('keeps the room at the account menu', () => {
    const { tracker, feed } = session();
    feed(['[HP=98/MA=50]:', 'Location:            1,2147', ...GUILD_LINES]);
    expect(tracker.current.phase).toBe('in-game');
    feed(['Please select a character:']);
    expect(tracker.current.phase).toBe('authenticating');
    expect(tracker.current.room).toMatchObject({ map: 1, number: 2147, resolvedBy: 'remembered' });
  });

  it('confirms the remembered room when the first room after login is that room', () => {
    const { tracker, feed } = session();
    feed(['Location:            1,2147', ...GUILD_LINES]);
    tracker.leaveRealm();
    expect(tracker.current.room.resolvedBy).toBe('remembered');
    feed(GUILD_LINES);
    // Carried and confirmed rather than re-derived: the realm alone would say unique name.
    expect(tracker.current.room).toMatchObject({
      map: 1,
      number: 2147,
      resolvedBy: 'exit-signature',
      confidence: 1
    });
    expect(tracker.current.room.occupants).not.toEqual([]);
  });

  it('places the first room afresh when it is another', () => {
    const { tracker, feed } = session();
    feed(['Location:            1,2147', ...GUILD_LINES]);
    tracker.leaveRealm();
    feed(ROAD_LINES);
    expect(tracker.current.room.number).toBe(2146);
    expect(tracker.current.room.resolvedBy).not.toBe('remembered');
  });

  it('starts a connection from the room the record kept', () => {
    const { tracker } = session({
      ...NO_BELONGINGS,
      recallRoom: () => ({ map: 1, room: 2147, confidence: 1 })
    });
    tracker.reset();
    expect(tracker.current.room).toMatchObject({
      name: GUILD.n,
      map: 1,
      number: 2147,
      resolvedBy: 'remembered'
    });
  });

  it('starts on the room the record kept, before any connection', () => {
    const { tracker } = session(NO_BELONGINGS, { map: 1, room: 2147, confidence: 0.8 });
    expect(tracker.current.phase).toBe('unknown');
    expect(tracker.current.room).toMatchObject({
      name: GUILD.n,
      number: 2147,
      resolvedBy: 'remembered',
      confidence: 0.8
    });
  });

  it('writes the lives to the record when a death states them, once per change (todo 07)', () => {
    const kept: number[] = [];
    const { tracker, feed } = session({
      ...NO_BELONGINGS,
      rememberLives: (count) => kept.push(count)
    });
    tracker.reset();
    feed(['You have been killed!', 'You have 41 lives left.']);
    expect(tracker.current.progress.lives).toBe(41);
    feed(['You have 41 lives left.']);
    expect(kept).toEqual([41]);
  });

  it('writes the name to the record only when a stat sheet gives it', () => {
    const kept: string[] = [];
    const { tracker, feed } = session({
      ...NO_BELONGINGS,
      rememberName: (name) => kept.push(name)
    });
    tracker.reset();
    // The welcome line names the login handle on Paradigm, so it names nobody.
    feed(['Welcome back, soul!']);
    expect(tracker.current.name).toBeNull();
    expect(kept).toEqual([]);
    feed([
      '[HP=56/MA=12]: ',
      'Name: Rayzor Bennett                   Lives/CP:      9/2',
      'Race: Kang        Exp: 60410           Perception:     57',
      'Class: Paladin    Level: 3             Stealth:         0',
      'Hits:    56/56    Armour Class:  40/5  Thievery:        0',
      '[HP=56/MA=12]: '
    ]);
    expect(kept).toEqual(['Rayzor']);
    // A welcome line after the sheet leaves the name and keeps nothing.
    feed(['Welcome back, soul!']);
    expect(tracker.current.name).toBe('Rayzor');
    expect(kept).toEqual(['Rayzor']);
  });

  it('places nothing from a record naming a room the realm does not have', () => {
    const { tracker } = session({
      ...NO_BELONGINGS,
      recallRoom: () => ({ map: 9, room: 9, confidence: 1 })
    });
    tracker.reset();
    expect(tracker.current.room.map).toBeNull();
  });

  it('writes each newly placed room to the record, and never a remembered one', () => {
    const kept: KeptRoom[] = [];
    const { tracker, feed } = session({
      ...NO_BELONGINGS,
      recallRoom: () => ({ map: 1, room: 2146, confidence: 0.5 }),
      rememberRoom: (place) => kept.push(place)
    });
    tracker.reset();
    // The positive control: a remembered room is standing, and nothing was written for it.
    expect(tracker.current.room.resolvedBy).toBe('remembered');
    expect(kept).toEqual([]);
    feed(['Location:            1,2147', ...GUILD_LINES]);
    expect(kept.at(-1)).toEqual({ map: 1, room: 2147, confidence: 1 });
    tracker.leaveRealm();
    expect(kept.every((place) => place.map === 1 && place.room === 2147)).toBe(true);
  });
});

describe.runIf(realm !== null && realm.size > 0)('keeping track while walking', () => {
  /** Guild Street runs south from 1,21; four of its rooms share one name. */
  const guildCorner = 'Intersection of Guild St. & River St.';

  it('follows a move into a room whose name is not unique', () => {
    const tracker = play(
      [
        'Location:   1,218',
        { send: 's' },
        'Guild Street',
        'Obvious exits: north, south, east, west'
      ],
      realm!
    );
    // Four rooms are called "Guild Street"; only the exit walked says which.
    expect(tracker.current.room.resolvedBy).toBe('movement');
    expect(`${tracker.current.room.map},${tracker.current.room.number}`).toBe('1,219');
  });

  it('reads a reprint of a namesake room by its exits, not by its name', () => {
    /*
     * The server reprints the room you are standing in unasked — when a fight
     * ends, and on a bare Enter. If a move is still in flight the reprint
     * looks exactly like the arrival, and the guard that told them apart read
     * only the name.
     *
     * **83.85% of this realm's edges lead to a room carrying the origin's
     * name**, so that guard was blind on almost every step. Estwall Street
     * runs north into Estwall Street; what separates them is that 1,5 prints
     * a west exit and 1,6 has none, and the server can only print exits the
     * realm records. So a block showing `west` cannot be 1,6 — the move is
     * still being answered, and the reprint takes nothing.
     */
    const tracker = play(
      [
        'Location:   1,5',
        { send: 'n' },
        'Estwall Street',
        'Obvious exits: north, south, west',
        'Estwall Street',
        'Obvious exits: north, south'
      ],
      realm!
    );

    expect(tracker.current.room.resolvedBy).toBe('movement');
    expect(`${tracker.current.room.map},${tracker.current.room.number}`).toBe('1,6');
    expect(tracker.pendingMoves).toBe(0);
  });

  /**
   * `You may not do that while you are mortally wounded!` — the server refusing
   * whatever was sent, without naming it.
   *
   * The most common sentence this client had never read: 33,402 across the
   * recorded sessions, 33,396 of them one session in which a character sat at
   * `[HP=-21]` while automation attacked, was refused, and died. A **step**
   * sent in that state is refused by this and nothing else, so its claim sat
   * outstanding — 126 seconds, measured — and `pendingMoves` gates the escape,
   * `Walker.start`, a loop's next leg and hitting back. The one moment a
   * character most needs to run is the one this took the escape away in.
   */
  it('gives back the move a refusal for being mortally wounded answered', () => {
    const tracker = play([
      'Guild Street',
      'Obvious exits: north, south',
      '[HP=-21/MA=12]: ',
      { send: 'n' },
      'You may not do that while you are mortally wounded!'
    ]);
    expect(tracker.pendingMoves).toBe(0);
  });

  /* A room command's own check failing (todo 65): the move at the head is the
     one refused, and a look there is not a move, so it stays owed. */
  it('gives back the move a room command refused, and never a look', () => {
    const refusal = (tracker: CharacterTracker): void => {
      const classifier = new Classifier({ present: () => [], mob: () => undefined });
      const text = 'You cannot do that right now!';
      const { block } = classifier.classify({
        seq: 1,
        at: 1,
        text,
        plain: text,
        terminator: 'newline'
      });
      expect(block.type).toBe('room-command-refused');
      tracker.apply(block);
    };
    const stepping = new CharacterTracker();
    stepping.observeCommand('n');
    expect(stepping.pendingMoves).toBe(1);
    refusal(stepping);
    expect(stepping.pendingMoves).toBe(0);

    const looking = new CharacterTracker();
    looking.observeCommand('l n');
    refusal(looking);
    expect(looking.pendingCount).toBe(1);
  });

  /* And the exit is not written off with it: the step failed because the
     character is at zero, not because the corridor is shut. */
  it('does not read that refusal as a corridor the realm refuses', () => {
    const refused: string[] = [];
    const tracker = new CharacterTracker();
    const classifier = new Classifier({
      present: () => tracker.current.room.occupants.map((who) => who.name),
      mob: () => undefined
    });
    let seq = 0;
    for (const text of ['You may not do that while you are mortally wounded!']) {
      seq += 1;
      const { block } = classifier.classify({
        seq,
        at: seq,
        text,
        plain: text,
        terminator: 'newline'
      });
      // The type is what decides it: `direction-failed` is what
      // `SessionManager` blacklists an edge on, and this is deliberately not
      // one of those.
      refused.push(block.type);
    }
    expect(refused).toEqual(['command-refused']);
  });

  it('gives back the move a refused command queued, and keeps the walk placed', () => {
    /*
     * The one position this client has ever lost, replayed
     * (`logs/2026-08-29_21-18-33_main.mudcap.jsonl`). A walk sent
     * `go manhole` twice three milliseconds apart; the server ran the first
     * and *said the second out loud*, which is what it does with a word it
     * will not run. The refusal left a move queued that no room was coming
     * for, so the dark room the following `w` reached was resolved against
     * the phantom `go manhole` instead of against `w` — dead reckoning had no
     * direction that fitted, and three `rm`s went out to find the character
     * again.
     */
    const tracker = play(
      [
        'Location:   1,224',
        { send: 'go manhole' },
        { send: 'go manhole' },
        'Sewer Tunnel, Junction',
        'Obvious exits: north, south, east, west, up',
        'You say "go manhole"',
        { send: 'w' },
        "The room is very dark - you can't see anything"
      ],
      realm!
    );

    // West of 1,766 is 1,767, which the realm also records as dark — so the
    // arrival places itself with nothing to ask.
    expect(tracker.current.room.resolvedBy).toBe('dead-reckoning');
    expect(`${tracker.current.room.map},${tracker.current.room.number}`).toBe('1,767');
    expect(tracker.pendingMoves).toBe(0);
  });

  it('does not spend a queued direction on a room it did not reach', () => {
    /*
     * Two directions sent before either was answered, and the first hits a
     * wall. With a single pending slot the room that arrives was matched
     * against the *last* direction typed, so a run of moves resolved every
     * room against the wrong exit — quietly, and further from the truth with
     * every step.
     */
    const tracker = play(
      [
        'Location:   1,218',
        { send: 'e' },
        { send: 's' },
        'There is no exit in that direction!',
        'Guild Street',
        'Obvious exits: north, south, east, west'
      ],
      realm!
    );
    expect(tracker.current.room.resolvedBy).toBe('movement');
    expect(`${tracker.current.room.map},${tracker.current.room.number}`).toBe('1,219');
  });

  /*
   * The reported failure, as an assertion.
   *
   * A toll refusal went unread, so the step it answered stayed in the
   * expectation queue for ever. `pendingMoves` never fell, and `AutoCombat`
   * suppresses retaliation while a move is outstanding — so the character
   * stopped hitting back for the rest of the session. From the player's own
   * log, 2026-08-30:
   *
   *     Wealth: 0 copper farthings
   *     [HP=334/KAI=27]:e
   *     You do not have enough to cover the toll of 5 gold crowns.
   *     [HP=334/KAI=27]:The large wild dog snaps at you, ...   (x3, unanswered)
   */
  it('spends the queued direction on a toll it could not pay', () => {
    const tracker = play(
      [
        'Location:   1,218',
        { send: 'e' },
        'You do not have enough to cover the toll of 5 gold crowns.'
      ],
      realm!
    );
    expect(tracker.pendingMoves).toBe(0);
  });

  /* The same, for the three refusals read from the server's own source. Each
     one left the identical phantom move. */
  it('spends it on the other refusals that stop a step dead', () => {
    for (const refusal of [
      'Your current alignment prevents you from entering this exit.',
      'You may not enter that room while in combat.',
      'You are too heavy to move!'
    ]) {
      const tracker = play(['Location:   1,218', { send: 'e' }, refusal], realm!);
      expect(tracker.pendingMoves, refusal).toBe(0);
    }
  });

  it('keeps where it is when a look brings no name it can read', () => {
    /*
     * The room name has no marker of its own, so a line the classifier does
     * not recognise leaves the draft nameless and `Obvious exits:` completes a
     * room with nothing to look up. Throwing the location away at that point is
     * how one unparsed street corner blanked the map.
     */
    const tracker = play(
      ['Location:   1,21', { send: 'l' }, 'Obvious exits: south, east, west'],
      realm!
    );
    expect(`${tracker.current.room.map},${tracker.current.room.number}`).toBe('1,21');
  });

  it('reads a street corner as a room, so standing on one is not being lost', () => {
    const tracker = play(
      ['Location:   1,21', guildCorner, 'Obvious exits: south, east, west'],
      realm!
    );
    expect(tracker.current.room.name).toBe(guildCorner);
    expect(`${tracker.current.room.map},${tracker.current.room.number}`).toBe('1,21');
  });

  it('admits it is lost when a move lands somewhere it cannot name', () => {
    // Honest, not stubborn: only a room arriving *without* a move may keep the
    // old belief.
    const tracker = play(
      ['Location:   1,21', { send: 's' }, 'Obvious exits: north, south'],
      realm!
    );
    expect(tracker.current.room.map).toBeNull();
  });

  it.runIf(realm !== null && realm.size > 0)(
    'does not move the character when it only looked that way',
    () => {
      /*
       * `l n` prints the room to the north in full — name, description,
       * occupants, exits — and nothing in it says it is not where you are
       * standing. Applying it walked the character into the neighbour without
       * a step being taken, and every route planned afterwards started from
       * the wrong place.
       */
      const tracker = play(
        ['Location:   1,2140', { send: 'l n' }, 'Newhaven, Spell Shop', 'Obvious exits: south'],
        realm!
      );
      expect(`${tracker.current.room.map},${tracker.current.room.number}`).toBe('1,2140');
    }
  );

  it.runIf(realm !== null && realm.size > 0)('accepts every abbreviation of look', () => {
    for (const verb of ['l', 'lo', 'loo', 'look']) {
      const tracker = play(
        [
          'Location:   1,2140',
          { send: `${verb} north` },
          'Newhaven, Spell Shop',
          'Obvious exits: south'
        ],
        realm!
      );
      expect(`${tracker.current.room.map},${tracker.current.room.number}`).toBe('1,2140');
    }
  });

  it.runIf(realm !== null && realm.size > 0)(
    'still walks when the command really is a direction',
    () => {
      // The guard must not swallow movement: a bare `n` is still a step.
      const tracker = play(
        ['Location:   1,218', { send: 'n' }, 'Guild Street', 'Obvious exits: north, south'],
        realm!
      );
      expect(tracker.current.room.resolvedBy).toBe('movement');
      expect(`${tracker.current.room.map},${tracker.current.room.number}`).toBe('1,217');
    }
  );

  it.runIf(realm !== null && realm.size > 0)(
    'does not let a look consume the move queued behind it',
    () => {
      const tracker = play(
        [
          'Location:   1,218',
          { send: 'l n' },
          { send: 's' },
          'Guild Street',
          'Obvious exits: north, south, east, west',
          'Guild Street',
          'Obvious exits: north, south, east, west'
        ],
        realm!
      );
      // The first room answered the look and changed nothing; the second
      // answered the step.
      expect(`${tracker.current.room.map},${tracker.current.room.number}`).toBe('1,219');
    }
  );

  it.runIf(realm !== null && realm.size > 0)(
    'a look the server refuses does not hold up the moves behind it',
    () => {
      /*
       * `2026-09-05_06-17-12_festus`, t=12182876: `l s` at a wall answered
       * `There are no exits to the south!`, the peek stayed queued, and the
       * next two room blocks were each read as the claim before them — the
       * Main Room as the look, the Universal Trainer as the `n` — so the
       * character stayed filed in the corridor it had walked out of, the
       * trainer (one of three by that name) could not be placed, and the `e`
       * was written off eight seconds later, on the training screen.
       */
      const tracker = play(
        [
          'Location:   1,350',
          "Adventurer's Guild, South Corridor",
          'Obvious exits: north, west',
          { send: 'l s' },
          'There are no exits to the south!',
          { send: 'n' },
          { send: 'e' },
          "Adventurer's Guild, Main Room",
          'Obvious exits: north, south, east, west',
          "Adventurer's Guild, Universal Trainer",
          'Obvious exits: west'
        ],
        realm!
      );
      expect(tracker.current.room).toMatchObject({
        map: 1,
        number: 1376,
        resolvedBy: 'movement'
      });
      expect(tracker.pendingMoves).toBe(0);
    }
  );

  it('a look down the server refuses does not hold up the move behind it', () => {
    /*
     * `2026-11-28_18-07-17_rayzormajor`, 18:32:49: `l d` on the Docks got
     * `There are no exits downwards!`, unread, and the `d` after it had its
     * room taken as the look's.
     */
    const tracker = play([
      'Docks',
      'Obvious exits: south, east, open trapdoor below',
      { send: 'l d' },
      'There are no exits downwards!',
      { send: 'd' },
      'Rickety Hanging Walkway',
      'Obvious exits: west, closed trap door above'
    ]);
    expect(tracker.current.room.name).toBe('Rickety Hanging Walkway');
    expect(tracker.current.peeked).toBeNull();
    expect(tracker.pendingMoves).toBe(0);
  });
});

/*
 * A room block that arrives after the client has given up on the move it
 * answers is not a second look at the room being stood in.
 *
 * `2026-09-04_22-01-13_festus.mudcap.jsonl`, t=24422627–24430802: a loop's `w`
 * out of Dark Cave 1/865 was answered 8,175ms later — the server lagged — and
 * the claim lapsed at `staleMoveMs` on the line before its own answer. The
 * room that then arrived, `Dark Cave` with `Obvious exits: east`, is 1/866,
 * and the tracker carried 1/865 forward on the strength of the name. Every
 * reprint that night said the same and re-affirmed the same wrong room; the
 * loop planned `w` out of 1/866 three times, was refused three times, and
 * stopped, and the character stood in the lair until morning.
 */
describe.runIf(realm !== null && realm.size > 0)(
  'a late answer to a move the client gave up on',
  () => {
    /** A tracker on the real realm, fed a line at a time so a claim can lapse mid-stream. */
    function session(): { tracker: CharacterTracker; feed: (lines: string[]) => void } {
      const tracker = new CharacterTracker(realm!);
      const classifier = new Classifier({
        present: () => tracker.current.room.occupants.map((who) => who.name),
        mob: (name) => realm!.mob(name)
      });
      let seq = 0;
      const feed = (lines: string[]): void => {
        for (const plain of lines) {
          seq += 1;
          const line: StreamLine = {
            seq,
            at: 1_700_000_000_000 + seq,
            text: plain,
            plain,
            terminator: 'newline'
          };
          const { block, batch } = classifier.classify(line);
          tracker.apply(block);
          if (batch) tracker.apply(batch);
          // As `SessionManager` does, on every line.
          tracker.expireStaleClaims(Date.now());
        }
      };
      return { tracker, feed };
    }

    const EAST_CAVE = ['Dark Cave', 'Obvious exits: west, southeast'];
    const WEST_CAVE = ['Dark Cave', 'Obvious exits: east'];

    it('resolves the arrival by its exits rather than carrying the old room forward', () => {
      const { tracker, feed } = session();
      feed(['Location:   1,865', ...EAST_CAVE]);
      expect(tracker.current.room).toMatchObject({ map: 1, number: 865 });

      tracker.observeCommand('w');
      // The server is eight seconds behind: the claim lapses on the line before
      // its own answer arrives.
      const life = DEFAULT_INTERNAL.tuning.parse.staleMoveMs;
      expect(tracker.expireStaleClaims(Date.now() + life)).toEqual([{ command: 'w', moved: true }]);
      expect(tracker.pendingMoves).toBe(0);

      feed(WEST_CAVE);
      // 1/865 has no east exit, so this cannot be a re-look at it. One step from
      // 1/865 there is exactly one Dark Cave whose exits fit.
      expect(tracker.current.room).toMatchObject({
        map: 1,
        number: 866,
        resolvedBy: 'neighbour'
      });
    });

    it('still keeps a placed room across a re-look whose exits fit', () => {
      // The positive control: the carry-forward this narrows is what keeps
      // `pro`'s certainty across a `l`, and it must go on doing that.
      const { tracker, feed } = session();
      feed(['Location:   1,865', ...EAST_CAVE, ...EAST_CAVE]);
      expect(tracker.current.room).toMatchObject({
        map: 1,
        number: 865,
        resolvedBy: 'coordinates'
      });
    });
  }
);

/*
 * Somebody walking into *this room* is a different fact from entering the
 * realm, and the more urgent one: the realm is large and this room is where a
 * fight happens.
 */
describe('who is in the room, between looks', () => {
  const feeder = (): { tracker: CharacterTracker; feed: (text: string) => void } => {
    const classifier = new Classifier();
    const tracker = new CharacterTracker();
    let seq = 0;
    const feed = (text: string): void => {
      seq += 1;
      const { block, batch } = classifier.classify({
        seq,
        at: 1_700_000_000_000 + seq,
        text,
        plain: text,
        terminator: 'newline'
      });
      tracker.apply(block);
      if (batch) tracker.apply(batch, batch.rows);
    };
    return { tracker, feed };
  };

  const inRoom = (): { tracker: CharacterTracker; feed: (text: string) => void } => {
    const made = feeder();
    made.feed('[HP=33]:');
    made.feed('Guild Street');
    made.feed('Also here: Nathaniel.');
    made.feed('Obvious exits: north, south');
    return made;
  };

  it('adds somebody who walks in', () => {
    const { tracker, feed } = inRoom();
    feed('Soul walks into the room from the north.');
    expect(names(tracker.current.room.occupants)).toEqual(['Nathaniel', 'Soul']);
  });

  it('removes somebody who walks out', () => {
    const { tracker, feed } = inRoom();
    feed('Soul walks into the room from the north.');
    feed('Soul just left to the north.');
    expect(names(tracker.current.room.occupants)).toEqual(['Nathaniel']);
  });

  // captures/063:3 and 076:67: a sneaking player the character spotted.
  it('adds somebody seen sneaking in, and removes somebody seen sneaking out', () => {
    const { tracker, feed } = inRoom();
    feed('You notice Caemin sneak in from below.');
    expect(names(tracker.current.room.occupants)).toEqual(['Nathaniel', 'Caemin']);
    feed('You notice Nathaniel sneaking out to the north.');
    expect(names(tracker.current.room.occupants)).toEqual(['Caemin']);
  });

  it('does not list the same person twice', () => {
    const { tracker, feed } = inRoom();
    feed('Soul walks into the room from the north.');
    feed('Soul walks into the room from the north.');
    expect(names(tracker.current.room.occupants).filter((who) => who === 'Soul')).toHaveLength(1);
  });

  /* `Also here:` remains authoritative and replaces the list outright. */
  it('is overruled by the next room the server describes', () => {
    const { tracker, feed } = inRoom();
    feed('Soul walks into the room from the north.');
    feed('Newhaven, Docks');
    feed('Also here: ferryman.');
    feed('Obvious exits: north');
    expect(names(tracker.current.room.occupants)).toEqual(['ferryman']);
  });

  /*
   * `<Name> walks into the room from the east.` is composed in `Player.cs` and
   * nowhere else — a monster's arrival comes out of `MobType.MoveMessage`,
   * which is realm data and reads nothing like it. So the sentence itself says
   * this is a player, and classifying it would only be able to weaken that:
   * somebody who has not appeared in a listing yet is a capitalised name and
   * nothing else, which is precisely the unplaced case.
   */
  it('takes somebody walking in as a player, because only a player produces that line', () => {
    const { tracker, feed } = inRoom();
    feed('Soul walks into the room from the north.');
    const soul = tracker.current.room.occupants.find((who) => who.name === 'Soul');
    expect(soul?.kind).toBe('player');
  });

  /* Todo 826: every namesake that walks in is counted, and one leaves per departure. */
  it('counts every namesake that walks in, as Also here: lists them', () => {
    // captures/049:28-38: two more giant crabs walk in, and the next listing has three.
    const { tracker, feed } = feeder();
    feed('[HP=678/738]:');
    feed('Sandbar');
    feed('Also here: king crab, giant crab.');
    feed('Obvious exits: north, south, northeast');
    feed('giant crab moves into the room from the north.');
    feed('giant crab moves into the room from the north.');
    expect(names(tracker.current.room.occupants)).toEqual([
      'king crab',
      'giant crab',
      'giant crab',
      'giant crab'
    ]);
  });

  it('takes one namesake out per departure', () => {
    // The wire, 2026-09-21_15-27-56_soul.log:1008-1015.
    const { tracker, feed } = feeder();
    feed('[HP=61/KAI=5]:');
    feed('Bank of Godfrey');
    feed('Also here: big elite guardsman, big elite guardsman.');
    feed('Obvious exits: north, east');
    feed('guardsman moves into the room from the north.');
    feed('big elite guardsman just left to the west.');
    expect(names(tracker.current.room.occupants)).toEqual(['big elite guardsman', 'guardsman']);
    feed('big elite guardsman just left to the north.');
    expect(names(tracker.current.room.occupants)).toEqual(['guardsman']);
  });
});

/*
 * Which of the two kinds each thing in the room is, against the realm this
 * client actually ships. The classifier has its own tests; this is the wiring —
 * that the tracker reaches the realm data at all, and that a listing arriving
 * afterwards corrects what it could not place at the time.
 */
describe('what is in the room, and who', () => {
  const feeder = (): { tracker: CharacterTracker; feed: (text: string) => void } => {
    const classifier = new Classifier();
    const tracker = new CharacterTracker(realm ?? undefined);
    let seq = 0;
    const feed = (text: string): void => {
      seq += 1;
      const { block, batch } = classifier.classify({
        seq,
        at: 1_700_000_000_000 + seq,
        text,
        plain: text,
        terminator: 'newline'
      });
      tracker.apply(block);
      if (batch) tracker.apply(batch, batch.rows);
    };
    return { tracker, feed };
  };

  it.skipIf(realm === null)('reads a monster the shipped realm names', () => {
    const { tracker, feed } = feeder();
    feed('[HP=33]:');
    feed('Guild Street');
    feed('Also here: giant rat.');
    feed('Obvious exits: north');

    const rat = tracker.current.room.occupants[0];
    expect(rat?.kind).toBe('mob');
    // `giant rat` is one of the twenty-one names the realm data disagrees with
    // itself about, which is exactly why the flag exists.
    expect(rat?.disposition).toBe('hostile');
    expect(rat?.uncertain).toBe(true);
  });

  /*
   * The entry probe sends `l` and `sc` in one breath, so `Also here:` routinely
   * arrives before the first listing. Somebody standing in the room whose name
   * nothing had placed would stay unplaced until the next time a room completed
   * — which in a room somebody is waiting in is the moment it matters.
   */
  it('re-reads the room when a listing finally says who is a player', () => {
    const { tracker, feed } = feeder();
    feed('[HP=33]:');
    feed('Guild Street');
    feed('Also here: Grimjaw.');
    feed('Obvious exits: north');
    expect(tracker.current.room.occupants[0]?.kind).toBe('unknown');

    feed('Current Adventurers');
    feed('  Neutral  Grimjaw  -  Apprentice');
    feed('[HP=33]:');
    expect(tracker.current.room.occupants[0]?.kind).toBe('player');
  });

  /*
   * **A name can belong to both**, and this is not hypothetical: the shipped
   * realm has a monster called `nathaniel`, and Nathaniel is also a character
   * on the test realm. Nothing in the `Also here:` line separates them.
   *
   * The roster wins, which is why it is tested first in `classifyOccupant`. The
   * other order would have the client treat a person as a monster and — with
   * auto-combat on and the realm calling that monster hostile — swing at them.
   */
  it.skipIf(realm === null)('lets the roster overrule a monster of the same name', () => {
    const { tracker, feed } = feeder();
    feed('[HP=33]:');
    feed('Guild Street');
    feed('Also here: Nathaniel.');
    feed('Obvious exits: north');
    // With nothing to say otherwise, the realm's monster table is the best
    // evidence there is.
    expect(tracker.current.room.occupants[0]?.kind).toBe('mob');

    feed('Current Adventurers');
    feed('  Neutral  Nathaniel  -  Apprentice');
    feed('[HP=33]:');
    expect(tracker.current.room.occupants[0]?.kind).toBe('player');
    expect(tracker.current.room.occupants[0]?.disposition).toBeNull();
  });
});

/*
 * Whether this character is moving unseen, which is what decides whether the
 * things in the next room notice it arrive. Parsed since phase 3 and read by
 * nothing until now.
 */
describe('moving unseen', () => {
  const feeder = (): { tracker: CharacterTracker; feed: (text: string) => void } => {
    const classifier = new Classifier();
    const tracker = new CharacterTracker();
    let seq = 0;
    const feed = (text: string): void => {
      seq += 1;
      const { block, batch } = classifier.classify({
        seq,
        at: 1_700_000_000_000 + seq,
        text,
        plain: text,
        terminator: 'newline'
      });
      tracker.apply(block);
      if (batch) tracker.apply(batch, batch.rows);
    };
    return { tracker, feed };
  };

  it('starts not knowing, which is not the same as being seen', () => {
    const { tracker } = feeder();
    expect(tracker.current.stealth).toBe('unknown');
  });

  /*
   * And entering the realm settles it, because the server does: `Sneaking` is
   * not carried across a login, so this is a fact rather than the absence of
   * one. It used to stay `unknown` until something said otherwise, which read
   * the same to every consumer and meant the first `sn` went out on a guess.
   */
  it('is seen on entering the realm', () => {
    const { tracker, feed } = feeder();
    feed('[HP=33]:');
    expect(tracker.current.stealth).toBe('seen');
  });

  it('is sneaking once the server says so', () => {
    const { tracker, feed } = feeder();
    feed('[HP=33]:');
    feed('Sneaking...');
    expect(tracker.current.stealth).toBe('sneaking');
  });

  /*
   * Attempting is not succeeding. Treating the attempt as the outcome is how a
   * rule comes to believe a character is hidden while it is walking into a lair
   * in plain sight.
   */
  it('does not call an attempt a success', () => {
    const { tracker, feed } = feeder();
    feed('[HP=33]:');
    feed('Attempting to sneak...');
    expect(tracker.current.stealth).not.toBe('sneaking');
  });

  it('is seen when it makes a sound, fails, or cannot', () => {
    for (const line of [
      'You make a sound as you enter the room!',
      "Attempting to sneak...You don't think you're sneaking.",
      'You may not sneak right now!'
    ]) {
      const { tracker, feed } = feeder();
      feed('[HP=33]:');
      feed('Sneaking...');
      feed(line);
      expect(tracker.current.stealth, line).toBe('seen');
    }
  });

  /*
   * The heart of it: `BreakStealth()` prints nothing at about thirty call
   * sites, so the **absence** of `Sneaking...` on a move is the only thing
   * that can say stealth broke. Before this the flag went up on the first
   * `Sneaking...` and stayed up for the session, and `Walker.sneakFirst` —
   * which stands down while the character is already sneaking — never sent
   * another `sn`.
   */
  it('is still sneaking after a move the server announced', () => {
    const { tracker, feed } = feeder();
    feed('[HP=33]:');
    tracker.observeCommand('e');
    feed('Sneaking...');
    feed('Newhaven, Narrow Path');
    feed('Obvious exits: north, south, east, west');
    expect(tracker.current.stealth).toBe('sneaking');
  });

  it('is seen after a move the server did not announce', () => {
    const { tracker, feed } = feeder();
    feed('[HP=33]:');
    tracker.observeCommand('e');
    feed('Sneaking...');
    feed('Newhaven, Narrow Path');
    feed('Obvious exits: north, south, east, west');
    expect(tracker.current.stealth, 'the first move kept it').toBe('sneaking');

    // The second move prints no `Sneaking...`, which is the server saying the
    // character was visible walking into this room.
    tracker.observeCommand('e');
    feed('Newhaven, Village Entrance');
    feed('Obvious exits: north, south, west, southeast');
    expect(tracker.current.stealth).toBe('seen');
  });

  /*
   * A look is not a step, so it says nothing about stealth either. Without
   * this the room block a `l` produced would be read as a move with no
   * `Sneaking...` and put a genuinely sneaking character down as seen — one
   * wasted `sn` per look, and the walker re-asking on every one.
   */
  it('is unmoved by a look', () => {
    const { tracker, feed } = feeder();
    feed('[HP=33]:');
    tracker.observeCommand('e');
    feed('Sneaking...');
    feed('Newhaven, Narrow Path');
    feed('Obvious exits: north, south, east, west');

    tracker.observeCommand('l');
    feed('Newhaven, Narrow Path');
    feed('Obvious exits: north, south, east, west');
    expect(tracker.current.stealth).toBe('sneaking');
  });

  /*
   * The same fact counted rather than read for stealth, and published so that
   * something other than this file can tell an arrival from a reprint — see
   * `Room.arrival`. Two rooms a maze gives the same name and the same exits
   * are one address and two arrivals, which is the whole of what `AutoSearch`
   * could not see on bearfather (2026-09-17).
   */
  it('counts an arrival, and a reprint of the same room as none', () => {
    const { tracker, feed } = feeder();
    feed('[HP=33]:');
    expect(tracker.current.room.arrival).toBe(0);

    tracker.observeCommand('e');
    feed('Secret Passage');
    feed('Obvious exits: east, west');
    expect(tracker.current.room.arrival).toBe(1);

    // A namesake with the very same exits is still somewhere else.
    tracker.observeCommand('e');
    feed('Secret Passage');
    feed('Obvious exits: east, west');
    expect(tracker.current.room.arrival).toBe(2);

    // A look is not a step, so nowhere changed.
    tracker.observeCommand('l');
    feed('Secret Passage');
    feed('Obvious exits: east, west');
    expect(tracker.current.room.arrival).toBe(2);
  });

  /*
   * `MoveCommand`'s no-exit branch calls `BreakStealth()` beside the sentence
   * — running into a wall is announced to the room — and a bash does the same
   * in `Door.cs`.
   */
  it('is seen after a move the server refused', () => {
    const { tracker, feed } = feeder();
    feed('[HP=33]:');
    tracker.observeCommand('n');
    feed('Sneaking...');
    feed('Newhaven, Narrow Path');
    feed('Obvious exits: north, south, east, west');
    expect(tracker.current.stealth).toBe('sneaking');

    tracker.observeCommand('n');
    feed('There is no exit in that direction!');
    expect(tracker.current.stealth).toBe('seen');
  });

  /*
   * The doors: the one family of `BreakStealth()` call sites this client
   * provokes itself, and the one it therefore has to read rather than wait a
   * whole move to find out about. Reported 2026-09-11 as a route that picked
   * and opened a locked door and stepped through believing it was sneaking.
   */
  it('is seen after opening, closing or picking a barrier', () => {
    for (const line of [
      'The door is now open.',
      'The door is now closed.',
      'You successfully unlocked the door.',
      'You bashed the door open.',
      'Your skill fails you this time.'
    ]) {
      const { tracker, feed } = feeder();
      feed('[HP=33]:');
      feed('Sneaking...');
      expect(tracker.current.stealth, line).toBe('sneaking');
      feed(line);
      expect(tracker.current.stealth, line).toBe('seen');
    }
  });

  /*
   * And `already` is the server declining to act — `TryOpenDoor`'s and
   * `TryBashDoor`'s one branch with no `BreakStealth()` beside it — which is
   * the whole reason the word is captured.
   */
  it('is left alone by a barrier that was already in that state', () => {
    const { tracker, feed } = feeder();
    feed('[HP=33]:');
    feed('Sneaking...');
    feed('The door was already open.');
    expect(tracker.current.stealth).toBe('sneaking');
  });

  /*
   * And the receipt goes with it: a `Sneaking...` printed before the door was
   * picked belongs to the move the door refused, and left standing it would
   * be spent on the move *after* the door.
   */
  it('does not spend a move receipt from before the door', () => {
    const { tracker, feed } = feeder();
    feed('[HP=33]:');
    tracker.observeCommand('n');
    feed('Sneaking...');
    feed('The door is closed!');
    feed('You successfully unlocked the door.');
    feed('The door is now open.');

    tracker.observeCommand('n');
    feed('Newhaven, Narrow Path');
    feed('Obvious exits: north, south, east, west');
    expect(tracker.current.stealth).toBe('seen');
  });

  /*
   * The fight, which is where this was reported from: a character sneaked into
   * a room, backstabbed what was in it, walked on and opened the next fight
   * with `a` rather than `bs`, because the last thing said about stealth was
   * the `Sneaking...` two moves back. `AttackCommand.cs:408` breaks it beside
   * `*Combat Engaged*`, and `BackstabCombatRound.DoPostRound` breaks it for the
   * one case that exempts — both without a word.
   */
  it('is seen the moment this character attacks', () => {
    for (const command of ['a fat mutant', 'bs fat mutant', 'mm fat mutant']) {
      const { tracker, feed } = feeder();
      feed('[HP=33]:');
      feed('Sneaking...');
      expect(tracker.current.stealth, command).toBe('sneaking');
      tracker.observeCommand(command);
      expect(tracker.current.stealth, command).toBe('seen');
    }
  });

  /*
   * And the rest of the silent list: sitting down, dressing, shopping and a
   * bare search all call `BreakStealth()` and none of them says so.
   */
  it('is seen after the other commands the server breaks it for', () => {
    for (const command of ['rest', 'med', 'wear ring', 'buy torch', 'search']) {
      const { tracker, feed } = feeder();
      feed('[HP=33]:');
      feed('Sneaking...');
      tracker.observeCommand(command);
      expect(tracker.current.stealth, command).toBe('seen');
    }
  });

  /*
   * The walker's answer to a hidden edge, and the asks it spends a lap on.
   * Costing an `sn` per look or per hidden exit is how a correction becomes
   * its own bug.
   */
  it('is left alone by a step, a look, an ask or a telepath', () => {
    for (const command of ['l', 'i', 'st', 'rm', 'search n', '/Soul @health']) {
      const { tracker, feed } = feeder();
      feed('[HP=33]:');
      feed('Sneaking...');
      tracker.observeCommand(command);
      expect(tracker.current.stealth, command).toBe('sneaking');
    }
  });

  /*
   * The other half, which no command of this character's can account for:
   * `Mob.TryFindTarget` clears `Sneaking` on whoever it picks (`Mob.cs:1888`)
   * and says nothing, so the blow is the only evidence there is.
   */
  it('is seen once something in the room swings at it', () => {
    const { tracker, feed } = feeder();
    feed('[HP=33]:');
    feed('Sneaking...');
    feed('The fat mutant hits you for 7 damage!');
    expect(tracker.current.stealth).toBe('seen');
  });

  /*
   * `hide` and `sn` going out ask for the shadows back, and neither receipt
   * says whether they came: the honest word until a move or a failure says is
   * `unknown`, which is where the opener is spent (todo 01, 2026-09-12: 34
   * `hide`s and every fight after them opened with `a`).
   */
  it('is unknown once hide or sn has gone out from a seen character', () => {
    for (const command of ['hide', 'sn']) {
      const { tracker, feed } = feeder();
      feed('[HP=33]:');
      expect(tracker.current.stealth).toBe('seen');
      tracker.observeCommand(command);
      expect(tracker.current.stealth, command).toBe('unknown');
    }
  });

  /* `HideCommand.cs` appends the sentence on every branch that does not hide. */
  it('is seen again when the hide is refused or fails', () => {
    for (const line of [
      "Attempting to hide... You don't think you are hidden.",
      'You may not hide while attacking or being attacked!'
    ]) {
      const { tracker, feed } = feeder();
      feed('[HP=33]:');
      tracker.observeCommand('hide');
      feed(line);
      expect(tracker.current.stealth, line).toBe('seen');
    }
  });

  /* And the bare receipt moves nothing: the walker must still ask before its step. */
  it('stays unknown on the bare Attempting to hide...', () => {
    const { tracker, feed } = feeder();
    feed('[HP=33]:');
    tracker.observeCommand('hide');
    feed('Attempting to hide...');
    expect(tracker.current.stealth).toBe('unknown');
  });

  /* Nobody is sneaking through a closed socket, and "seen" would be a claim
     about a realm this character is no longer in. */
  it('forgets it on leaving the realm', () => {
    const { tracker, feed } = feeder();
    feed('[HP=33]:');
    feed('Sneaking...');
    tracker.leaveRealm();
    expect(tracker.current.stealth).toBe('unknown');
  });
});

describe('a dark room', () => {
  it('is an arrival somewhere unknown, and leaves the fight behind', () => {
    const t = play([
      '[HP=62/KAI=4]:',
      'Dungeon, Entrance',
      'Also here: giant rat.',
      'Obvious exits: north, south',
      '*Combat Engaged*',
      'You punch giant rat for 5 damage!',
      { send: 'n' },
      "The room is very dark - you can't see anything"
    ]);
    expect(t.current.room.name).toBeNull();
    expect(t.current.room.occupants).toEqual([]);
    expect(t.current.combat.target).toBeNull();
  });

  it('changes nothing when nobody moved — a look in the dark is still here', () => {
    const t = play([
      '[HP=62/KAI=4]:',
      'Dungeon, Entrance',
      'Obvious exits: north, south',
      { send: 'l' },
      "The room is very dark - you can't see anything"
    ]);
    expect(t.current.room.name).toBe('Dungeon, Entrance');
  });

  /*
   * The failure that made this worth fixing. `pitch black` matched no pattern,
   * so nothing consumed the move and nothing cleared the room — and the client
   * went on reporting the *previous* room with a full exit list and no
   * ambiguity, which is a confidently wrong answer rather than blindness.
   */
  it('is dark at the darkest phrase too, rather than leaving the last room standing', () => {
    const t = play([
      '[HP=62/KAI=4]:',
      'Twisting Alley',
      'Obvious exits: north, south',
      { send: 'n' },
      "The room is pitch black - you can't see anything"
    ]);
    expect(t.current.room.name).toBeNull();
    expect(t.current.room.exits).toEqual([]);
    expect(t.current.room.light).toBe('pitch black');
  });

  /*
   * The other two phrases arrive *after* `Obvious exits:` (captures/009,
   * captures/022), so they annotate a room already on the books. Reading them
   * as an arrival would consume a move that nothing made.
   */
  it('annotates the room already read when the phrase is not a blinding one', () => {
    const t = play([
      '[HP=62/KAI=4]:',
      'Slimy Tunnel',
      'Obvious exits: south',
      'The room is barely visible'
    ]);
    expect(t.current.room.name).toBe('Slimy Tunnel');
    expect(t.current.room.light).toBe('barely visible');
    expect(t.pendingMoves).toBe(0);
  });

  /* festus `l n` in the dark and rayzormajor `l e`, OCI logs, 2026-12-31. */
  it('gives the light of a room looked into to that room, not to the one stood in', () => {
    const here = ['[HP=62/KAI=4]:', 'Slimy Tunnel', 'Obvious exits: east'];
    const dark = play([...here, { send: 'l e' }, "The room is very dark - you can't see anything"]);
    expect(dark.current.room).toMatchObject({ name: 'Slimy Tunnel', light: null });
    expect(dark.current.peeked).toMatchObject({
      direction: 'e',
      room: { name: null, light: 'very dark' }
    });
    expect(dark.pendingCount).toBe(0);

    const dim = play([
      ...here,
      { send: 'l e' },
      'White Marble Corridor',
      'Obvious exits: north, east',
      'The room is dimly lit'
    ]);
    expect(dim.current.room).toMatchObject({ name: 'Slimy Tunnel', light: null });
    expect(dim.current.peeked?.room).toMatchObject({
      name: 'White Marble Corridor',
      light: 'dimly lit'
    });
  });
});

/*
 * A room the server refuses to describe can still be placed, from the previous
 * room and the direction walked — and only when the realm data agrees the
 * destination is dark. Measured live 2026-08-27: `1/17` has `d → 1/607 Sewer
 * Tunnel`, light −175, and the client knew both before it stepped.
 */
describe('dead reckoning into the dark', () => {
  const LIT = {
    m: 1,
    r: 17,
    n: 'Intersection of Brass St. & River St.',
    x: { d: { m: 1, r: 607 } }
  };
  const DARK = { m: 1, r: 607, n: 'Sewer Tunnel', li: -175, x: { u: { m: 1, r: 17 } } };
  // A namesake, so name matching could not have produced the answer: this is
  // the case in the realm — 98% of dark rooms share their name with another.
  const TWIN = { m: 1, r: 608, n: 'Sewer Tunnel', li: -175, x: {} };
  const BRIGHT = { m: 1, r: 18, n: 'Brass Street', x: { w: { m: 1, r: 17 } } };
  const OUT = { m: 1, r: 19, n: 'River Street', x: {} };

  function darkWorld(rooms: object[]): WorldGraph {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-dark-'));
    const file = path.join(dir, 'rooms.jsonl.gz');
    const header = JSON.stringify({ v: 1, source: 'test', rooms: rooms.length, generatedAt: 'x' });
    fs.writeFileSync(
      file,
      zlib.gzipSync([header, ...rooms.map((room) => JSON.stringify(room))].join('\n') + '\n')
    );
    const graph = WorldGraph.load(file);
    fs.rmSync(dir, { recursive: true, force: true });
    return graph;
  }

  it('places the character when the realm agrees the destination is dark', () => {
    const t = play(
      [
        '[HP=62/KAI=4]:',
        'Intersection of Brass St. & River St.',
        'Obvious exits: down',
        { send: 'd' },
        "The room is pitch black - you can't see anything"
      ],
      darkWorld([LIT, DARK, TWIN])
    );
    expect(t.current.room.map).toBe(1);
    expect(t.current.room.number).toBe(607);
    expect(t.current.room.resolvedBy).toBe('dead-reckoning');
    // Below the 0.98 a name-verified move earns: nothing corroborated the
    // arrival except agreement about the dark.
    expect(t.current.room.confidence).toBeLessThan(0.98);
    expect(t.current.room.light).toBe('pitch black');
  });

  /*
   * The refusal, which is the half that keeps this honest. If the realm says
   * the destination is lit, the character is somewhere it did not expect and
   * placing it there would be the confident wrong answer.
   */
  it('refuses when the realm says the destination is lit, and keeps the working', () => {
    const t = play(
      [
        '[HP=62/KAI=4]:',
        'Intersection of Brass St. & River St.',
        'Obvious exits: east',
        { send: 'e' },
        "The room is pitch black - you can't see anything"
      ],
      darkWorld([{ ...LIT, x: { e: { m: 1, r: 18 } } }, BRIGHT, OUT])
    );
    expect(t.current.room.map).toBeNull();
    expect(t.current.room.number).toBeNull();
    expect(t.current.room.resolvedBy).toBeNull();
    expect(t.current.room.candidates.map((c) => c.name)).toEqual(['Brass Street']);
  });

  it('says nothing when it does not know where it started from', () => {
    const t = play(
      ['[HP=62/KAI=4]:', { send: 'd' }, "The room is pitch black - you can't see anything"],
      darkWorld([LIT, DARK, TWIN])
    );
    expect(t.current.room.map).toBeNull();
    expect(t.current.room.light).toBe('pitch black');
  });

  /*
   * A blinded character is told `You are blind.` in a torchlit hall as readily
   * as in a cavern, so there is nothing for the realm data to agree with and
   * the darkness refusal above must not apply — it would throw away the only
   * answer there is. Less corroboration, so lower confidence; that is what the
   * number is for.
   */
  it('places a blinded character into a lit room, which the dark refusal would not', () => {
    const t = play(
      [
        '[HP=62/KAI=4]:',
        'Intersection of Brass St. & River St.',
        'Obvious exits: east',
        { send: 'e' },
        'You are blind.'
      ],
      darkWorld([{ ...LIT, x: { e: { m: 1, r: 18 } } }, BRIGHT, OUT])
    );
    expect(t.current.room.number).toBe(18);
    expect(t.current.room.resolvedBy).toBe('dead-reckoning');
    expect(t.current.room.confidence).toBeLessThan(0.75);
    // Nothing was said about the light, so nothing is claimed about it.
    expect(t.current.room.light).toBeNull();
  });
});

/*
 * `You are blind.` is a room block wearing a condition's words: the server
 * prints it in place of every room it would otherwise draw, and 31 of the 31
 * in the corpus arrive directly after a status line — it is always an answer.
 *
 * Read as the onset of blindness, nothing consumed the move it answers, and
 * `pendingMoves` never came back down. Auto-combat does not hit back while a
 * step is unanswered, so the player's log of 2026-09-01 has a slime beast
 * swinging at a character that never once swung back, for two hours.
 */
describe('a room the character cannot see', () => {
  it('is the arrival, and consumes the move that earned it', () => {
    const t = play([
      '[HP=311/KAI=27]:',
      'Huge Cave, Ledge',
      'Also here: black orc shaman.',
      'Obvious exits: northwest',
      { send: 'nw' },
      'You are blind.'
    ]);
    expect(t.pendingMoves).toBe(0);
    // The room it left is not the room it is in, and saying so is the point.
    expect(t.current.room.name).toBeNull();
    expect(t.current.room.occupants).toEqual([]);
  });

  it('leaves the fight behind with the room, as a dark arrival does', () => {
    const t = play([
      '[HP=311/KAI=27]:',
      'Huge Cave, Ledge',
      'Obvious exits: northwest',
      '*Combat Engaged*',
      'You punch black orc shaman for 5 damage!',
      'The black orc shaman swipes at you with their iron-capped staff, but you dodge!',
      { send: 'nw' },
      'You are blind.'
    ]);
    expect(t.current.combat.target).toBeNull();
    expect(t.current.combat.attackers).toEqual([]);
  });

  /*
   * The player's log of 2026-09-01, replayed whole against the real realm.
   *
   * It is the whole of what the client had to go on: no room block, no arrival
   * sentence — a blinded character sees neither — and only the monster's
   * swings to say anything was in the pit at all. The name comes off the realm
   * data, the placement off the previous room and the step, and both are
   * checked against what the server itself said afterwards: the `rm` the
   * player eventually sent read `Location: 1,1765`.
   */
  it.runIf(realm !== null && realm.size > 0)(
    'leaves what is swinging in the dark on the books, hittable, and placed',
    () => {
      const t = play(
        [
          '[HP=311/KAI=27]:',
          'Location:            1,1764',
          { send: 'nw' },
          'You step onto the crumbling edge of a pit, and fall inside!',
          'You are blind.',
          'The slime beast flails at you, but you dodge out of the way!'
        ],
        realm!
      );
      expect(t.pendingMoves).toBe(0);
      expect(t.current.combat.attackers).toEqual(['slime beast']);
      expect(names(t.current.room.occupants)).toEqual(['slime beast']);
      expect(`${t.current.room.map},${t.current.room.number}`).toBe('1,1765');
    }
  );

  /*
   * A bare Enter, a `look` and a `look <mob>` are all answered with it too
   * (captures/007, captures/191), and none of them moved the character. Only
   * the head of the queue can say which this is, exactly as for a dark room.
   */
  it('changes nothing when nobody moved', () => {
    const t = play([
      '[HP=311/KAI=27]:',
      'Huge Cave, Ledge',
      'Also here: black orc shaman.',
      'Obvious exits: northwest',
      { send: 'l' },
      'You are blind.'
    ]);
    expect(t.current.room.name).toBe('Huge Cave, Ledge');
    expect(names(t.current.room.occupants)).toEqual(['black orc shaman']);
  });

  /* And a peek is consumed by it, so the next real room is not read against it. */
  it('consumes a peek without moving the character', () => {
    const t = play([
      '[HP=311/KAI=27]:',
      'Huge Cave, Ledge',
      'Obvious exits: northwest',
      { send: 'l nw' },
      'You are blind.'
    ]);
    expect(t.pendingCount).toBe(0);
    expect(t.current.room.name).toBe('Huge Cave, Ledge');
  });

  /*
   * And a peek that *is* answered publishes the neighbour as another room
   * (todo 08): what stands next door, read before stepping there to rest,
   * with the character's own room untouched.
   */
  it('publishes the room a peek described, as a different room', () => {
    const t = play([
      '[HP=311/KAI=27]:',
      'Huge Cave, Ledge',
      'Obvious exits: northwest',
      { send: 'l nw' },
      'Huge Cave, Floor',
      'Also here: cave rat.',
      'Obvious exits: southeast'
    ]);
    expect(t.current.room.name).toBe('Huge Cave, Ledge');
    expect(t.current.peeked?.direction).toBe('nw');
    expect(t.current.peeked?.room.name).toBe('Huge Cave, Floor');
    expect(t.current.peeked?.room.occupants.map((who) => who.name)).toEqual(['cave rat']);
  });

  /*
   * MajorMUD printed a monster's arrival in the room looked into to the
   * character looking, between the look's echo and its room, and `lbol mummy`
   * was answered `You do not see mummy here!` (OCI
   * `2026-12-01_03-06-10_rayzormajor.log`, 17:27:25). See `LookArrivals`.
   */
  const lookedNorth: Step[] = [
    '[HP=75/75,MA=79/81]:',
    'Crypt, Stone Hallway',
    'Also here: Yang.',
    'Obvious exits: north, south, east, west',
    { send: 'l n' },
    'A mummy shambles into the room from the south.',
    '[HP=75/75,MA=79/81]:'
  ];

  it('leaves an arrival printed during a look in the room the look lists it in', () => {
    const waiting = play(lookedNorth);
    expect(names(waiting.current.room.occupants)).toEqual(['Yang']);

    const t = play([
      ...lookedNorth,
      'Crypt, Sealed Tomb',
      'Also here: mummy.',
      'Obvious exits: open door north, south'
    ]);
    expect(t.current.room.name).toBe('Crypt, Stone Hallway');
    expect(names(t.current.room.occupants)).toEqual(['Yang']);
    expect(names(t.current.peeked?.room.occupants ?? [])).toEqual(['mummy']);
  });

  it('puts an arrival printed during a look in this room when the look does not list it', () => {
    const t = play([
      ...lookedNorth,
      'Crypt, Sealed Tomb',
      'Also here: zombie.',
      'Obvious exits: open door north, south'
    ]);
    expect(names(t.current.room.occupants)).toEqual(['Yang', 'mummy']);
    expect(names(t.current.peeked?.room.occupants ?? [])).toEqual(['zombie']);
  });

  it('puts an arrival printed during a look in this room when the look is refused', () => {
    const t = play([...lookedNorth, 'The door is closed in that direction!']);
    expect(t.pendingCount).toBe(0);
    expect(names(t.current.room.occupants)).toEqual(['Yang', 'mummy']);
  });

  /* Whatever takes the look off the queue with no room: here, the refusal that names no command. */
  it('puts an arrival printed during a look in this room when the look gets no room', () => {
    const t = play([...lookedNorth, 'You may not do that while you are mortally wounded!']);
    expect(t.pendingCount).toBe(0);
    expect(names(t.current.room.occupants)).toEqual(['Yang', 'mummy']);
  });

  /*
   * It only reaches the wire while the condition holds, so it restates it —
   * which matters because a cure the server answers with nothing leaves the
   * flag exactly where it was.
   */
  it('says the character is still blind', () => {
    const t = play(['[HP=311/KAI=27]:', 'You are blind.']);
    expect(t.current.afflictions.blind).toBe('yes');
  });

  /* And the onset, which is the other sentence and was matching nothing. */
  it('reads the onset off the bang, beside the attack that caused it', () => {
    const t = play(['[HP=311/KAI=27]:', 'black orc shaman casts blind on you!', 'You are blind!']);
    expect(t.current.afflictions.blind).toBe('yes');
  });
});

/*
 * The walker hints a `Text:` exit before sending it, so a walked `go manhole`
 * has always resolved. A **hand-typed** one had nothing to supply the
 * direction, and the sewer it reaches is one of 293 rooms called `Sewer
 * Tunnel` — so a player exploring lost their place at the one exit the realm
 * data describes best.
 */
describe('a text exit the player types', () => {
  const STREET = {
    m: 1,
    r: 17,
    n: 'Intersection of Brass St. & River St.',
    x: { d: { m: 1, r: 607, i: 'Text: go manhole, go man, enter manhole' } }
  };
  const SEWER = { m: 1, r: 607, n: 'Sewer Tunnel', x: { u: { m: 1, r: 17 } } };

  function streetWorld(): WorldGraph {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-text-exit-'));
    const file = path.join(dir, 'rooms.jsonl.gz');
    const header = JSON.stringify({ v: 1, source: 'test', rooms: 2, generatedAt: 'x' });
    fs.writeFileSync(
      file,
      zlib.gzipSync([header, JSON.stringify(STREET), JSON.stringify(SEWER)].join('\n') + '\n')
    );
    const graph = WorldGraph.load(file);
    fs.rmSync(dir, { recursive: true, force: true });
    return graph;
  }

  it('is a move, derived from the room’s own exits', () => {
    const t = play(
      [
        '[HP=62/KAI=4]:',
        'Intersection of Brass St. & River St.',
        'Obvious exits: down',
        { send: 'go manhole' }
      ],
      streetWorld()
    );
    expect(t.pendingMoves).toBe(1);
  });

  it('takes any of the phrasings the realm names', () => {
    const t = play(
      [
        '[HP=62/KAI=4]:',
        'Intersection of Brass St. & River St.',
        'Obvious exits: down',
        { send: 'enter manhole' }
      ],
      streetWorld()
    );
    expect(t.pendingMoves).toBe(1);
  });

  it('is not a move when the realm names no such command here', () => {
    const t = play(
      [
        '[HP=62/KAI=4]:',
        'Intersection of Brass St. & River St.',
        'Obvious exits: down',
        { send: 'go hatch' }
      ],
      streetWorld()
    );
    expect(t.pendingMoves).toBe(0);
  });
});

describe('a move the walker hinted', () => {
  it('expects a room for a text-exit command instead of holding it unmodelled', () => {
    const tracker = play(['[HP=31]: ']);
    // `go manhole` is not in the command table, so alone it would sit in the
    // unmodelled slot and the sewer room would fall back to name matching —
    // against 293 rooms called Sewer Tunnel.
    tracker.hintMove('go manhole', 'd');
    tracker.observeCommand('go manhole');
    expect(tracker.pendingMoves).toBe(1);
  });

  it('is not eaten by another command holding the queue', () => {
    const tracker = play(['[HP=31]: ']);
    tracker.hintMove('go manhole', 'd');
    // The player typed something while the step waited in the queue.
    tracker.observeCommand('l');
    tracker.observeCommand('go manhole');
    expect(tracker.pendingMoves).toBe(1);
  });

  it('is superseded by a typed direction', () => {
    const tracker = play(['[HP=31]: ']);
    tracker.hintMove('go manhole', 'd');
    tracker.observeCommand('n');
    tracker.observeCommand('go manhole');
    // The `n` is the one move expected; the hint did not survive it.
    expect(tracker.pendingMoves).toBe(1);
  });
});

describe('a reprint while a move is in flight', () => {
  /*
   * Measured live (2026-08-27): the sewer fight ended, the server reprinted
   * the room unasked, the reprint consumed the `e` still in flight, and the
   * real arrival — with no expectation left — fell back to name matching
   * among 293 Sewer Tunnels. A known location died of a courtesy.
   */
  const INTERSECTION = {
    m: 1,
    r: 622,
    n: 'Sewer Tunnel, Intersection',
    x: { e: { m: 1, r: 623 } }
  };
  const TUNNEL = { m: 1, r: 623, n: 'Sewer Tunnel', x: { w: { m: 1, r: 622 } } };
  // A namesake, so re-deriving the intersection by name would be ambiguous —
  // which is what proves identity was kept rather than re-found.
  const TWIN = { m: 1, r: 700, n: 'Sewer Tunnel, Intersection', x: { e: { m: 1, r: 701 } } };

  function sewerWorld(): WorldGraph {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-reprint-'));
    const file = path.join(dir, 'rooms.jsonl.gz');
    const header = JSON.stringify({ v: 1, source: 'test', rooms: 3, generatedAt: 'x' });
    fs.writeFileSync(
      file,
      zlib.gzipSync(
        [header, JSON.stringify(INTERSECTION), JSON.stringify(TUNNEL), JSON.stringify(TWIN)].join(
          '\n'
        ) + '\n'
      )
    );
    const graph = WorldGraph.load(file);
    fs.rmSync(dir, { recursive: true, force: true });
    return graph;
  }

  const INTERSECTION_LINES = ['Sewer Tunnel, Intersection', 'Obvious exits: east'];
  const TUNNEL_LINES = ['Sewer Tunnel', 'Obvious exits: west'];

  function sewerSession(): { tracker: CharacterTracker; feed: (lines: string[]) => void } {
    const classifier = new Classifier();
    const tracker = new CharacterTracker(sewerWorld());
    let seq = 0;
    const feed = (lines: string[]): void => {
      for (const plain of lines) {
        seq += 1;
        const line: StreamLine = {
          seq,
          at: 1_700_000_000_000 + seq,
          text: plain,
          plain,
          terminator: 'newline'
        };
        const { block, batch } = classifier.classify(line);
        tracker.apply(block);
        if (batch) tracker.apply(batch);
      }
    };
    return { tracker, feed };
  }

  it('leaves the move for the room still coming, and keeps the location', () => {
    const { tracker, feed } = sewerSession();
    feed(['Location:            1,622', ...INTERSECTION_LINES]);
    expect(tracker.current.room.number).toBe(622);

    tracker.observeCommand('e');
    // The courtesy reprint arrives before the move lands.
    feed(INTERSECTION_LINES);
    expect(tracker.current.room.number).toBe(622);
    expect(tracker.pendingMoves).toBe(1);

    // The real arrival consumes the move and dead-reckons through it.
    feed(TUNNEL_LINES);
    expect(tracker.current.room.number).toBe(623);
    expect(tracker.pendingMoves).toBe(0);
  });
});

describe('a reprint the client asked for', () => {
  /*
   * The case the guard above cannot settle, and the one that shipped.
   *
   * `Walker` nudges a step that has not been answered inside a second with a
   * bare Enter. The server then answers the step and the nudge in one packet —
   * two identical room blocks — and the client read the second as the arrival
   * of the step it had just sent on the strength of the first. Measured
   * 2026-09-02 (`2026-09-02_18-07-07_festus.mudcap.jsonl`, t=4862445): `e`
   * went out twice inside three milliseconds and the walk ran a room ahead of
   * the character for the rest of the lap.
   *
   * Nothing in the block says it is wrong. The reprint prints `east, west`,
   * which is a *subset* of the destination's exits, and the destination is a
   * namesake — so the name half of the guard ties and the exit half cannot
   * refuse it. What settles it is that the client asked for that room block.
   */
  const HERE = {
    m: 1,
    r: 900,
    n: 'Sewer Tunnel',
    x: { e: { m: 1, r: 901 }, w: { m: 1, r: 899 } }
  };
  // The step's destination: a namesake whose exits are a superset of what the
  // reprint prints, which is what makes the two blocks indistinguishable.
  const EAST = {
    m: 1,
    r: 901,
    n: 'Sewer Tunnel',
    x: { n: { m: 1, r: 910 }, e: { m: 1, r: 902 }, w: { m: 1, r: 900 } }
  };

  function tunnels(): WorldGraph {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-asked-'));
    const file = path.join(dir, 'rooms.jsonl.gz');
    const header = JSON.stringify({ v: 1, source: 'test', rooms: 2, generatedAt: 'x' });
    fs.writeFileSync(
      file,
      zlib.gzipSync([header, JSON.stringify(HERE), JSON.stringify(EAST)].join('\n') + '\n')
    );
    const graph = WorldGraph.load(file);
    fs.rmSync(dir, { recursive: true, force: true });
    return graph;
  }

  const HERE_LINES = ['Sewer Tunnel', 'Obvious exits: east, west'];
  const EAST_LINES = ['Sewer Tunnel', 'Obvious exits: closed door north, east, west'];

  function session(): { tracker: CharacterTracker; feed: (lines: string[]) => void } {
    const classifier = new Classifier();
    const tracker = new CharacterTracker(tunnels());
    let seq = 0;
    const feed = (lines: string[]): void => {
      for (const plain of lines) {
        seq += 1;
        const line: StreamLine = {
          seq,
          at: 1_700_000_000_000 + seq,
          text: plain,
          plain,
          terminator: 'newline'
        };
        const { block, batch } = classifier.classify(line);
        tracker.apply(block);
        if (batch) tracker.apply(batch);
      }
    };
    return { tracker, feed };
  }

  it('does not let the nudge’s reprint answer the step sent behind it', () => {
    const { tracker, feed } = session();
    feed(['[HP=80/KAI=5]:', 'Location:            1,900', ...HERE_LINES]);
    expect(tracker.current.room.number).toBe(900);

    // The step is unanswered for a second, so the walker nudges.
    tracker.observeReread();
    expect(tracker.pendingMoves).toBe(0);

    // The walker confirms the room it is standing in and sends the next step.
    tracker.observeCommand('e');
    expect(tracker.pendingMoves).toBe(1);

    // And the nudge's reprint lands. It is the room already resolved, and the
    // step's own answer is still coming.
    feed(HERE_LINES);
    expect(tracker.current.room.number).toBe(900);
    expect(tracker.pendingMoves).toBe(1);

    // Which arrives, and is what moves the character.
    feed(EAST_LINES);
    expect(tracker.current.room.number).toBe(901);
    expect(tracker.pendingMoves).toBe(0);
  });

  it('answers a bare look the same way, and a peek not at all', () => {
    const { tracker, feed } = session();
    feed(['[HP=80/KAI=5]:', 'Location:            1,900', ...HERE_LINES]);

    tracker.observeCommand('l');
    tracker.observeCommand('e');
    feed(HERE_LINES);
    // The look answered itself; the step is still out.
    expect(tracker.pendingMoves).toBe(1);
    expect(tracker.current.room.number).toBe(900);

    feed(EAST_LINES);
    expect(tracker.current.room.number).toBe(901);
  });

  it('leaves a re-read out of the queue outside the realm', () => {
    // A menu answers an Enter with a menu, so a claim on a room block that is
    // never coming would sit at the head of the queue and take the first real
    // arrival after logging in.
    const { tracker, feed } = session();
    tracker.observeReread();
    feed(['[HP=80/KAI=5]:', 'Location:            1,900', ...HERE_LINES]);
    expect(tracker.current.room.number).toBe(900);

    tracker.observeCommand('e');
    feed(EAST_LINES);
    expect(tracker.current.room.number).toBe(901);
    expect(tracker.pendingMoves).toBe(0);
  });

  it('gives a refusal the move, not the re-read queued in front of it', () => {
    /*
     * The one in-game bare Enter in 2,778 recorded ones that the server never
     * answered. Left at the head of the queue it would swallow the refusal
     * that belongs to the step behind it, and the step would then be answered
     * by the *next* room block — the phantom-move failure in a new hat.
     */
    const { tracker, feed } = session();
    feed(['[HP=80/KAI=5]:', 'Location:            1,900', ...HERE_LINES]);
    tracker.observeReread();
    tracker.observeCommand('e');
    feed(['There is no exit in that direction!']);
    expect(tracker.pendingMoves).toBe(0);
    expect(tracker.current.room.number).toBe(900);
  });
});

/*
 * A portal step on a route — `dive pool`, `go vortex` — is a scripted teleport
 * to exact coordinates. The walker hints the command and the destination
 * before sending it; the arriving room then resolves by the coordinates the
 * script states, never by an exit that does not exist. 46 of the shipped
 * realm's 60 routable portals land in the dark, so the dark arrival is the
 * ordinary case, not the edge.
 */
/**
 * Where we came from.
 *
 * The client had this fact and threw it away. `Walker.recent` held a copy, of
 * the walker's own confirmed steps only, and the escape asked *that* — so
 * measured on 2026-09-02 (`logs/2026-09-02_21-04-28_festus.mudcap.jsonl`,
 * t=418517) a loop sent `n`, a giant bat re-opened combat 2ms later and stopped
 * the walk, the room arrived 1,244ms after that, and the step that had actually
 * moved the character was never recorded. The escape then reported *no
 * confirmed step to retrace from here* while standing in `Graveyard,
 * North-West Corner`, which it had walked into itself a minute earlier, with
 * `Obvious exits: south, east` on the screen.
 *
 * So it is the tracker's: a room block resolving against a queued move is the
 * moment the fact exists, and every move goes through it whoever caused it.
 */
describe('the way back', () => {
  const WEST = { m: 1, r: 1, n: 'Western Edge', x: { n: { m: 1, r: 2 } } };
  const NORTH = { m: 1, r: 2, n: 'North-West Corner', x: { s: { m: 1, r: 1 }, e: { m: 1, r: 3 } } };
  const EAST = { m: 1, r: 3, n: 'North Wall', x: { w: { m: 1, r: 2 } } };

  function graveyard(): WorldGraph {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-trail-'));
    const file = path.join(dir, 'rooms.jsonl.gz');
    const rooms = [WEST, NORTH, EAST];
    const header = JSON.stringify({ v: 1, source: 'test', rooms: rooms.length, generatedAt: 'x' });
    fs.writeFileSync(
      file,
      zlib.gzipSync([header, ...rooms.map((room) => JSON.stringify(room))].join('\n') + '\n')
    );
    const graph = WorldGraph.load(file);
    fs.rmSync(dir, { recursive: true, force: true });
    return graph;
  }

  function session(): {
    tracker: CharacterTracker;
    feed: (lines: string[]) => void;
    send: (command: string) => void;
  } {
    const tracker = new CharacterTracker(graveyard());
    const classifier = new Classifier({
      present: () => tracker.current.room.occupants.map((who) => who.name),
      mob: () => undefined
    });
    let seq = 0;
    const feed = (lines: string[]): void => {
      for (const plain of lines) {
        seq += 1;
        const line: StreamLine = {
          seq,
          at: 1_700_000_000_000 + seq,
          text: plain,
          plain,
          terminator: 'newline'
        };
        const { block, batch } = classifier.classify(line);
        tracker.apply(block);
        if (batch) tracker.apply(batch);
      }
    };
    const send = (command: string): void => {
      tracker.observeCommand(command);
      classifier.observeCommand(command);
    };
    feed(['[HP=62]:', 'Western Edge', 'Obvious exits: north']);
    return { tracker, feed, send };
  }

  it('records the move and offers its reverse from the room it landed in', () => {
    const { tracker, feed, send } = session();
    send('n');
    feed(['North-West Corner', 'Obvious exits: south, east']);
    expect(tracker.current.room.number).toBe(2);
    expect(tracker.trail).toEqual([{ from: '1/1', direction: 'n', to: '1/2' }]);
    expect(tracker.wayBackFrom('1/2')).toMatchObject({ from: '1/1', direction: 'n', to: '1/2' });
  });

  /*
   * The step that mattered in the capture was a *loop's*, and the walker never
   * confirmed it because combat stopped the walk first. Nothing here is a
   * walker: a typed direction and an automated one reach the tracker through
   * the same call, which is the whole reason the fact lives here.
   */
  it('does not care who sent the move', () => {
    const { tracker, feed, send } = session();
    send('n');
    feed(['*Combat Engaged*', 'North-West Corner', 'Obvious exits: south, east']);
    expect(tracker.wayBackFrom('1/2')?.direction).toBe('n');
  });

  /* The opposite of a step taken from somewhere else leads somewhere else. */
  it('offers nothing from a room the newest move did not end in', () => {
    const { tracker, feed, send } = session();
    send('n');
    feed(['North-West Corner', 'Obvious exits: south, east']);
    expect(tracker.wayBackFrom('1/1')).toBeNull();
    expect(tracker.wayBackFrom('1/3')).toBeNull();
  });

  /* A room block nobody asked for moved nothing: the server reprints unasked. */
  it('writes nothing down for a room that answers no move', () => {
    const { tracker, feed } = session();
    feed(['Western Edge', 'Obvious exits: north']);
    expect(tracker.trail).toEqual([]);
  });

  /*
   * A teleport arrives along no edge, so it has no opposite to state. Guessing
   * one sends a character somewhere it may not come back from — the same rule
   * the walker's own portal handling keeps.
   */
  it('writes nothing down for a teleport', () => {
    const { tracker, feed } = session();
    tracker.hintTeleport('dive pool', 1, 3);
    tracker.observeCommand('dive pool');
    feed(['North Wall', 'Obvious exits: west']);
    expect(tracker.current.room.number).toBe(3);
    expect(tracker.trail).toEqual([]);
  });

  /*
   * **A way the realm describes in full is not a discovery, even when its exit
   * table names the wrong end of it.**
   *
   * An exit whose cast teleports puts the character in the spell's room and
   * never in the table's, so testing the table's room never matched and every
   * walk through one wrote a permanent `Discovery` into the character's file.
   * 49 exits on each shipped realm — every wrong square of the Marble Rooms —
   * and nothing walked them until the router learned where they land, which is
   * what made a silent leak into a leak on every route through the puzzle.
   *
   * The same failure `dive pool` taught the room-script branch below it, in
   * the shape a `Cast:` exit makes it.
   */
  it('writes nothing down for an exit whose cast teleports', () => {
    const found: Discovery[] = [];
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-teleport-'));
    const file = path.join(dir, 'rooms.jsonl.gz');
    const header = JSON.stringify({
      v: 3,
      source: 'test',
      rooms: 2,
      generatedAt: 'x',
      spells: [{ id: 900, n: 'recall', ab: [[140, 0]], pw: [11, 11] }]
    });
    fs.writeFileSync(
      file,
      zlib.gzipSync(
        [
          header,
          JSON.stringify({
            m: 1,
            r: 1,
            n: 'Ward',
            x: { w: { m: 1, r: 10, i: 'Cast: pre-0, post-900' } }
          }),
          JSON.stringify({ m: 1, r: 10, n: 'Cell', x: {} }),
          JSON.stringify({ m: 1, r: 11, n: 'Hall', x: { e: { m: 1, r: 1 } } })
        ].join('\n') + '\n'
      )
    );
    const graph = WorldGraph.load(file);
    fs.rmSync(dir, { recursive: true, force: true });

    const classifier = new Classifier();
    const tracker = new CharacterTracker(graph, undefined, (d) => found.push(d));
    let seq = 0;
    const feed = (lines: string[]): void => {
      for (const plain of lines) {
        seq += 1;
        const { block, batch } = classifier.classify({
          seq,
          at: 1_700_000_000_000 + seq,
          text: plain,
          plain,
          terminator: 'newline'
        });
        tracker.apply(block);
        if (batch) tracker.apply(batch);
      }
    };

    feed(['Location:            1,1', 'Ward', 'Obvious exits: west']);
    tracker.hintCast('w', 'w', ['1/11']);
    tracker.observeCommand('w');
    // The exit table's own room, which the realm describes before it casts.
    feed(['Cell', 'Obvious exits: none']);
    // And where the spell put them, which the exit table never names. One
    // room, so the landing is an address and the answer is exact.
    feed(['Hall', 'Obvious exits: east']);

    expect(tracker.current.room).toMatchObject({ number: 11, resolvedBy: 'scattered' });
    expect(found).toEqual([]);
  });

  /*
   * The realm puts a dead character in its area's temple, along no edge — and
   * the newest step on the trail is the one that walked into whatever did the
   * killing, which is the last direction any escape should offer.
   */
  it('forgets the whole trail when the character dies', () => {
    const { tracker, feed, send } = session();
    send('n');
    feed(['North-West Corner', 'Obvious exits: south, east']);
    expect(tracker.trail).toHaveLength(1);
    feed(['You have been killed!']);
    expect(tracker.trail).toEqual([]);
  });

  /* And a new connection is a new journey: nothing behind it is one room away. */
  it('forgets it on a reset', () => {
    const { tracker, feed, send } = session();
    send('n');
    feed(['North-West Corner', 'Obvious exits: south, east']);
    tracker.reset();
    expect(tracker.trail).toEqual([]);
  });

  /* Bounded, like every other trace this client keeps — by its own figure,
     which is the back button's history and not the retreat's short look back. */
  it('keeps only the last few steps', () => {
    const { tracker, feed, send } = session();
    for (let lap = 0; lap < 6; lap += 1) {
      send('n');
      feed(['North-West Corner', 'Obvious exits: south, east']);
      send('s');
      feed(['Western Edge', 'Obvious exits: north']);
    }
    expect(tracker.trail.length).toBeLessThanOrEqual(TUNING.walk.trailSteps);
    expect(tracker.wayBackFrom('1/1')?.direction).toBe('s');
  });

  /*
   * Going back pops it. Without that, one press of back records the move it
   * made and the next press walks back over *that* — two rooms oscillating for
   * ever, which is the naive reverse under another name (todo 04).
   */
  it('gives up the step a back press walked over, and what the walk back added', () => {
    const { tracker, feed, send } = session();
    send('n');
    feed(['North-West Corner', 'Obvious exits: south, east']);
    // The entry the press is made about, not its index: the trail is bounded,
    // and at the cap every push shifts the oldest off.
    const mark = tracker.trail.at(-1)!;
    // The way back, walked: one more step on the trail, landing where it began.
    send('s');
    feed(['Western Edge', 'Obvious exits: north']);
    expect(tracker.trail).toHaveLength(2);

    tracker.retraced(mark);
    expect(tracker.trail).toEqual([]);
  });
});

describe('a scripted teleport the walker hinted', () => {
  const SHORE = { m: 1, r: 1, n: 'Shore', x: { e: { m: 1, r: 2 } } };
  const BEACH = { m: 1, r: 2, n: 'East Beach', x: { w: { m: 1, r: 1 } } };
  const CAVERN = { m: 2, r: 1, n: 'Far Cavern', x: { w: { m: 2, r: 3 } } };
  const HOLLOW = { m: 2, r: 3, n: 'Hollow', x: {} };
  const PIT = { m: 2, r: 2, n: 'Black Pit', li: -200, x: {} };

  function portalWorld(namesakes: ReadonlyArray<typeof CAVERN> = []): WorldGraph {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-portal-'));
    const file = path.join(dir, 'rooms.jsonl.gz');
    const rooms = [SHORE, BEACH, CAVERN, HOLLOW, PIT, ...namesakes];
    const header = JSON.stringify({ v: 1, source: 'test', rooms: rooms.length, generatedAt: 'x' });
    fs.writeFileSync(
      file,
      zlib.gzipSync([header, ...rooms.map((room) => JSON.stringify(room))].join('\n') + '\n')
    );
    const graph = WorldGraph.load(file);
    fs.rmSync(dir, { recursive: true, force: true });
    return graph;
  }

  function session(world = portalWorld()): {
    tracker: CharacterTracker;
    feed: (lines: string[]) => void;
    send: (command: string) => void;
  } {
    const tracker = new CharacterTracker(world);
    // Wired the way `SessionManager` wires it: a combat line carries the
    // monster's name inside realm-supplied words, and only the room can say
    // where it ends.
    const classifier = new Classifier({
      present: () => tracker.current.room.occupants.map((who) => who.name),
      mob: () => undefined
    });
    let seq = 0;
    const feed = (lines: string[]): void => {
      for (const plain of lines) {
        seq += 1;
        const line: StreamLine = {
          seq,
          at: 1_700_000_000_000 + seq,
          text: plain,
          plain,
          terminator: 'newline'
        };
        const { block, batch, tails } = classifier.classify(line);
        tracker.apply(block);
        if (batch) tracker.apply(batch);
        for (const tail of tails ?? []) tracker.apply(tail);
      }
    };
    const send = (command: string): void => {
      tracker.observeCommand(command);
      classifier.observeCommand(command);
    };
    feed(['[HP=62]:', 'Shore', 'Obvious exits: east']);
    return { tracker, feed, send };
  }

  it('resolves a named arrival by the coordinates the script stated', () => {
    const { tracker, feed, send } = session();
    tracker.hintTeleport('dive pool', 2, 1);
    send('dive pool');
    // Counted as a move while in flight: the walk and loop desynchronisation
    // guards must hold across a teleport exactly as across a step.
    expect(tracker.pendingMoves).toBe(1);
    feed(['Far Cavern', 'Obvious exits: west']);
    expect(tracker.current.room.map).toBe(2);
    expect(tracker.current.room.number).toBe(1);
    expect(tracker.current.room.resolvedBy).toBe('coordinates');
    expect(tracker.pendingMoves).toBe(0);
  });

  /*
   * MajorMUD's `sys go rhud` moves the character and answers with its echo and
   * a bare prompt; the room arrives with the next Enter (Yang, OmniverseBBS,
   * `2026-11-28_01-39-37_yang.mudcap.jsonl` t=11132159, and t=11006495 with
   * the echo on the prompt). Filed, the Enter's own claim sat ahead of the next
   * step, and every room after was credited one claim behind.
   */
  for (const [shape, echo] of [
    ['echoed on a line of its own', ['sys go far', '[HP=62]:']],
    ['echoed on the prompt', ['[HP=62]:sys go far', '[HP=62]:']]
  ] as const) {
    it(`takes an Enter’s room as the answer to a portal that printed none, ${shape}`, () => {
      const { tracker, feed, send } = session();
      tracker.hintTeleport('sys go far', 2, 1);
      send('sys go far');
      feed([...echo]);
      expect(tracker.landedUnseen).toBe('moved');
      tracker.observeReread();
      expect(tracker.landedUnseen).toBeNull();
      expect(tracker.lastReread?.owed()).toBe(true);
      feed(['', 'Far Cavern', 'Obvious exits: west', '[HP=62]:']);
      expect(tracker.current.room.number).toBe(1);
      expect(tracker.current.room.resolvedBy).toBe('coordinates');
      expect(tracker.pendingMoves).toBe(0);
      expect(tracker.lastReread?.owed()).toBe(false);

      send('w');
      expect(tracker.pendingMoves).toBe(1);
      feed(['Hollow', 'Obvious exits: none']);
      expect(tracker.current.room.number).toBe(3);
      expect(tracker.pendingMoves).toBe(0);
    });
  }

  // The positive control: a portal that prints its room leaves the next Enter its own claim.
  it('files an Enter after a portal that printed its room as a re-read', () => {
    const { tracker, feed, send } = session();
    tracker.hintTeleport('sys go far', 2, 1);
    send('sys go far');
    feed(['sys go far', 'Far Cavern', 'Obvious exits: west', '[HP=62]:']);
    expect(tracker.pendingMoves).toBe(0);
    expect(tracker.landedUnseen).toBeNull();
    tracker.observeReread();
    expect(tracker.lastReread?.owed()).toBe(true);
    feed(['', 'Far Cavern', 'Obvious exits: west']);
    expect(tracker.lastReread?.owed()).toBe(false);
    expect(tracker.current.room.number).toBe(1);
  });

  // A prompt before the portal's echo is the last command's, not the portal's answer.
  it('does not read a prompt ahead of the portal’s echo as its landing', () => {
    const { tracker, feed, send } = session();
    tracker.hintTeleport('sys go far', 2, 1);
    send('sys go far');
    feed(['[HP=62]:']);
    expect(tracker.landedUnseen).toBeNull();
  });

  /*
   * The teleport out at low health goes behind `break`, hinted before either
   * is sent (`FleeGoto.send`). Yang's wire, OmniverseBBS:
   * `2026-12-02_03-38-11_yang.mudcap.jsonl` t=2589021 to t=2589358.
   */
  it('reads a hinted portal sent behind break as landed unseen on its bare prompt', () => {
    const { tracker, feed, send } = session();
    tracker.hintTeleport('sys go far', 2, 1);
    send('break');
    feed(['break', '*Combat Off*', '[HP=76/KAI=0]:']);
    expect(tracker.landedUnseen).toBeNull();
    send('sys go far');
    feed(['[HP=76/KAI=0]:sys go far', '[HP=76/KAI=0]:']);
    expect(tracker.landedUnseen).toBe('moved');
    tracker.observeReread();
    feed(['', 'Far Cavern', 'Obvious exits: west', '[HP=76/KAI=0]:']);
    expect(tracker.current.room.number).toBe(1);
    expect(tracker.current.room.resolvedBy).toBe('coordinates');
    expect(tracker.pendingMoves).toBe(0);
  });

  /*
   * Rayzor's `sys go khaz` out of the Dark Cave with no light: the echo on the
   * prompt and a bare prompt, and the Enter Soul sent 46 seconds later printed
   * Khazarad, Entry Arch (OmniverseBBS,
   * `2026-12-11_04-25-27_rayzor_cleric.mudcap.jsonl` t=13483910).
   */
  it('reads a sys go out of a pitch-black room as moved, and its Enter’s room as the landing', () => {
    const { tracker, feed, send } = session();
    feed(["The room is pitch black - you can't see anything", '[HP=62]:']);
    tracker.hintTeleport('sys go far', 2, 1);
    send('sys go far');
    feed(['[HP=62]:sys go far', '[HP=62]:']);
    expect(tracker.landedUnseen).toBe('moved');
    tracker.observeReread();
    expect(tracker.landedUnseen).toBeNull();
    feed(['', 'Far Cavern', 'Obvious exits: west', '[HP=62]:']);
    expect(tracker.current.room.number).toBe(1);
    expect(tracker.current.room.resolvedBy).toBe('coordinates');
    expect(tracker.pendingMoves).toBe(0);
  });

  /*
   * Dimebag's `@party sys goto sil`: the `{ok}` went out right behind the
   * teleport, so the prompt that answered it carried the `{ok}`'s echo. No
   * Enter was sent, and with the rooms Yang then followed through on screen
   * the client said nothing had answered (OmniverseBBS,
   * `2026-12-24_17-20-08_yang.mudcap.jsonl` t=8663800 to t=8695152).
   */
  const OK_BEHIND = ['[HP=62]:sys goto far', '[HP=62]:>Dimebag {ok}'];
  const asked = (): ReturnType<typeof session> => {
    const it = session();
    it.send('sys goto far');
    it.send('>Dimebag {ok}');
    it.feed(OK_BEHIND);
    return it;
  };

  it('reads a sys go as landed when the next command’s echo is on its prompt', () => {
    const { tracker, feed } = asked();
    expect(tracker.landedUnseen).toBe('moved');
    tracker.observeReread();
    feed(['--- Message Directed to Dimebag ---', '[HP=62]:']);
    feed(['', 'Far Cavern', 'Obvious exits: west', '[HP=62]:']);
    expect(tracker.current.room.number).toBe(1);
    expect(tracker.current.room.map).toBe(2);
    expect(tracker.pendingMoves).toBe(0);
  });

  // Constructed: no capture has a refusal on the prompt behind a run of echoes.
  it('lets a refused sys go go, with another command echoed ahead of the refusal', () => {
    const { tracker, feed, send } = session();
    feed(["The room is pitch black - you can't see anything", '[HP=62]:']);
    send('sys goto 2 2');
    send('>Dimebag {ok}');
    const refused = '[HP=62]:You may not be in autocombat when you do that.';
    feed(['sys goto 2 2', '>Dimebag {ok}', refused]);
    expect(tracker.landedUnseen).toBeNull();
    expect(tracker.pendingMoves).toBe(0);
    feed(["The room is pitch black - you can't see anything"]);
    expect(tracker.current.room.number).not.toBe(2);
  });

  it('ends a landed sys go no Enter asked about when the leader walks on', () => {
    const { tracker, feed } = asked();
    expect(tracker.pendingMoves).toBe(1);
    feed([' -- Following your Party leader west --']);
    // One room is owed, the leader's, and no second one for the teleport.
    expect(tracker.pendingMoves).toBe(1);
    expect(tracker.landedUnseen).toBeNull();
    feed(['Hollow', 'Obvious exits: none']);
    expect(tracker.pendingMoves).toBe(0);
  });

  // The hole `unseen` names is a room script's: its bare prompt may be ahead of its room.
  it('does not read a room script that printed no room as moved', () => {
    const { tracker, feed, send } = session();
    tracker.hintTeleport('dive pool', 2, 1);
    send('dive pool');
    feed(['[HP=62]:dive pool', '[HP=62]:']);
    expect(tracker.landedUnseen).toBe('answered');
  });

  // Refused, the go moved nobody: a dark reprint would place the cave in the town.
  it('does not read a sys go with a sentence ahead of its prompt as moved', () => {
    const { tracker, feed, send } = session();
    tracker.hintTeleport('sys go far', 2, 1);
    send('sys go far');
    feed(['[HP=62]:sys go far', 'Your command had no effect.', '[HP=62]:']);
    expect(tracker.landedUnseen).not.toBe('moved');
    // Positive control: the same go answered by its echo and prompt alone.
    const clean = session();
    clean.tracker.hintTeleport('sys go far', 2, 1);
    clean.send('sys go far');
    clean.feed(['[HP=62]:sys go far', '[HP=62]:']);
    expect(clean.tracker.landedUnseen).toBe('moved');
  });

  it('resolves a dark arrival the same way, when the realm agrees it is dark', () => {
    const { tracker, feed, send } = session();
    tracker.hintTeleport('jump pit', 2, 2);
    send('jump pit');
    feed(["The room is pitch black - you can't see anything"]);
    expect(tracker.current.room.map).toBe(2);
    expect(tracker.current.room.number).toBe(2);
    expect(tracker.current.room.resolvedBy).toBe('coordinates');
    expect(tracker.pendingMoves).toBe(0);
  });

  /*
   * The server saying the phrase out loud is what it does with a word it will
   * not run. The refusal must disarm the promised coordinates, or the next
   * named room would be resolved to somewhere nobody went.
   */
  it('disarms the coordinates when the server refuses the command', () => {
    const { tracker, feed, send } = session();
    tracker.hintTeleport('dive pool', 2, 1);
    send('dive pool');
    feed(['You say "dive pool"']);
    expect(tracker.pendingMoves).toBe(0);
    send('e');
    feed(['East Beach', 'Obvious exits: west']);
    expect(tracker.current.room.map).toBe(1);
    expect(tracker.current.room.number).toBe(2);
  });

  /*
   * A step taken leaves the fight's participants behind, and a portal is a
   * step: 14 of the 60 routable teleports land lit, take the coordinate
   * branch, and used to carry `attackers` two maps — retaliation then swung
   * at a monster standing somewhere else entirely.
   */
  it('leaves the fight behind on a teleport-resolved arrival', () => {
    const { tracker, feed, send } = session();
    feed(['Also here: giant rat.', 'Obvious exits: east', 'The giant rat bites you for 3 damage!']);
    expect(tracker.current.combat.attackers).toEqual(['giant rat']);
    tracker.hintTeleport('dive pool', 2, 1);
    send('dive pool');
    feed(['Far Cavern', 'Obvious exits: west']);
    expect(tracker.current.room.number).toBe(1);
    expect(tracker.current.combat.attackers).toEqual([]);
    expect(tracker.current.combat.target).toBeNull();
  });

  /*
   * "Nothing moved, so nowhere changed" must not swallow a portal arrival
   * whose name line the classifier could not read: a teleport is a move, and
   * a move may honestly report that it does not know where it landed.
   */
  it('does not keep the old room across a teleport whose name went unread', () => {
    const { tracker, feed, send } = session();
    expect(tracker.current.room.number).toBe(1);
    tracker.hintTeleport('dive pool', 2, 1);
    send('dive pool');
    // A nameless completed room: the name line was prose the classifier
    // refused, and only the exits arrived.
    feed(['Obvious exits: west']);
    expect(tracker.current.room.map).toBeNull();
    expect(tracker.current.room.number).toBeNull();
  });

  /*
   * A reprint of the room being left is not the landing (todo 808). Nothing in
   * the recorded sessions shows one ahead of a portal's arrival — 355 portal
   * commands, first answer median 59ms and slowest 804ms, none past the
   * nudge's margin — so these are constructed: the walker's nudge behind a stalled step, a
   * reprint the server sends unasked, and a keep-alive Enter ahead of the step.
   * Each used to spend the promise, and the arrival then resolved by name.
   */
  describe('and a reprint of the room being left before it lands', () => {
    it("is the nudge's answer, not the landing, which still claims the promise", () => {
      const { tracker, feed, send } = session();
      tracker.hintTeleport('dive pool', 2, 1);
      send('dive pool');
      tracker.observeReread();
      feed(['Shore', 'Obvious exits: east']);
      expect(tracker.current.room.number).toBe(1);
      expect(tracker.pendingMoves).toBe(1);
      // The Enter was answered: only the portal is still owed.
      expect(tracker.pendingCount).toBe(1);

      feed(['Far Cavern', 'Obvious exits: west']);
      expect(tracker.current.room.map).toBe(2);
      expect(tracker.current.room.number).toBe(1);
      expect(tracker.current.room.resolvedBy).toBe('coordinates');
      expect(tracker.pendingCount).toBe(0);
    });

    it('nor is a reprint nobody asked for', () => {
      const { tracker, feed, send } = session();
      tracker.hintTeleport('dive pool', 2, 1);
      send('dive pool');
      feed(['Shore', 'Obvious exits: east']);
      expect(tracker.pendingMoves).toBe(1);
      feed(['Far Cavern', 'Obvious exits: west']);
      expect(tracker.current.room.resolvedBy).toBe('coordinates');
    });

    it('nor the answer to an Enter sent ahead of the step', () => {
      const { tracker, feed, send } = session();
      tracker.observeReread();
      tracker.hintTeleport('dive pool', 2, 1);
      send('dive pool');
      feed(['Shore', 'Obvious exits: east']);
      expect(tracker.pendingMoves).toBe(1);
      feed(['Far Cavern', 'Obvious exits: west']);
      expect(tracker.current.room.number).toBe(1);
      expect(tracker.current.room.map).toBe(2);
      expect(tracker.current.room.resolvedBy).toBe('coordinates');
    });
  });

  /*
   * A portal retried before the first one answered (todo 763): the first
   * landing answers the first claim while the retry's is still owed, so a
   * promise spent only when nothing is owed left it resolved by name — here
   * between two rooms called Far Cavern. Constructed; no capture holds it.
   */
  it('spends the promise on the landing a retried portal answers first', () => {
    const NAMESAKE = { m: 3, r: 1, n: 'Far Cavern', x: { w: { m: 2, r: 3 } } };
    const { tracker, feed, send } = session(portalWorld([NAMESAKE]));
    tracker.hintTeleport('dive pool', 2, 1);
    send('dive pool');
    tracker.hintTeleport('dive pool', 2, 1);
    send('dive pool');
    expect(tracker.pendingMoves).toBe(2);
    feed(['Far Cavern', 'Obvious exits: west']);
    expect(tracker.current.room.map).toBe(2);
    expect(tracker.current.room.number).toBe(1);
    expect(tracker.current.room.resolvedBy).toBe('coordinates');
    expect(tracker.pendingMoves).toBe(1);
  });

  it('a typed direction supersedes the hint, exactly as it supersedes a move hint', () => {
    const { tracker, feed, send } = session();
    tracker.hintTeleport('dive pool', 2, 1);
    send('e');
    feed(['East Beach', 'Obvious exits: west']);
    // The hint was never spent, and the typed move resolved normally.
    expect(tracker.current.room.number).toBe(2);
    // Sending the phrase now queues nothing: the hint is gone.
    send('dive pool');
    expect(tracker.pendingMoves).toBe(0);
  });
});

describe('a step that hands the character to a draw', () => {
  /*
   * A maze of namesakes with one entrance, which is the Warped Asylum's shape
   * in four rooms: the door west out of 1/1 walks an exit the table says leads
   * to 1/10, and the spell on it rolls a room in 1/10–1/12.
   *
   * The names are identical on purpose. That is what makes `movement` — the
   * strongest rung and the one a walk arms every step — answer *1/10* with
   * 0.98 confidence wherever the draw actually put the character, and every
   * plan after it directions from a room nobody is in.
   */
  const MAZE = [
    { m: 1, r: 1, n: 'Ward', x: { w: { m: 1, r: 10, i: 'Cast: pre-0, post-900' } } },
    { m: 1, r: 10, n: 'Cell', x: { n: { m: 1, r: 1 } } },
    { m: 1, r: 11, n: 'Cell', x: { e: { m: 1, r: 1 } } },
    { m: 1, r: 12, n: 'Cell', x: { s: { m: 1, r: 1 } } }
  ];

  function maze(): WorldGraph {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-scatter-'));
    const file = path.join(dir, 'rooms.jsonl.gz');
    const header = JSON.stringify({
      v: 3,
      source: 'test',
      rooms: MAZE.length,
      generatedAt: 'x',
      spells: [{ id: 900, n: 'muddle', ab: [[140, 0]], pw: [10, 12] }]
    });
    fs.writeFileSync(
      file,
      zlib.gzipSync([header, ...MAZE.map((room) => JSON.stringify(room))].join('\n') + '\n')
    );
    const graph = WorldGraph.load(file);
    fs.rmSync(dir, { recursive: true, force: true });
    return graph;
  }

  function session(): { tracker: CharacterTracker; feed: (lines: string[]) => void } {
    const classifier = new Classifier();
    const tracker = new CharacterTracker(maze());
    let seq = 0;
    const feed = (lines: string[]): void => {
      for (const plain of lines) {
        seq += 1;
        const line: StreamLine = {
          seq,
          at: 1_700_000_000_000 + seq,
          text: plain,
          plain,
          terminator: 'newline'
        };
        const { block, batch } = classifier.classify(line);
        tracker.apply(block);
        if (batch) tracker.apply(batch);
      }
    };
    return { tracker, feed };
  }

  /*
   * **Two room blocks, and the second one is where you are.**
   *
   * `CastExit.TryMoveThroughExit` moves the character into the room the exit
   * table names and describes it, *then* casts — and the teleport describes
   * the room it lands them in. Measured on the wire 2026-09-14 walking west
   * out of the Asylum Ward: `Warped Asylum / north, south, west` (9/1183,
   * exactly the table's room) and then `Warped Asylum / north, south, east`
   * (9/1188, where the spell put it, confirmed by `rm`).
   *
   * Reading the first as the answer is what made the asylum unwalkable: the
   * client resolved the *table's* room inside the draw's rooms, found several
   * that matched, and reported that the name and exits could not tell them
   * apart — about a room it knew exactly.
   */
  it('reads the second of the two blocks a cast exit prints', () => {
    const { tracker, feed } = session();
    feed(['Location:            1,1', 'Ward', 'Obvious exits: west']);
    expect(tracker.current.room.number).toBe(1);

    tracker.hintCast('w', 'w', ['1/10', '1/11', '1/12']);
    tracker.observeCommand('w');
    // The exit table's own room, described because the character really did
    // pass through it. Resolved as the ordinary step it is.
    feed(['Cell', 'Obvious exits: north']);
    expect(tracker.current.room).toMatchObject({ number: 10, resolvedBy: 'movement' });

    // And then where the spell put them, resolved inside the draw.
    feed(['Cell', 'Obvious exits: east']);
    expect(tracker.current.room).toMatchObject({ number: 11, resolvedBy: 'scattered' });
  });

  /*
   * And a refusal where the draw still holds several, because a confident
   * answer here is worth a plan and a wrong one costs the walk. The asylum is
   * built so this is every arrival — no signature among its twenty-four
   * landing rooms is held by one room — which is why the walk then asks `rm`.
   */
  it('refuses rather than picks when two of the draw are still consistent', () => {
    const { tracker, feed } = session();
    feed(['Location:            1,1', 'Ward', 'Obvious exits: west']);

    tracker.hintCast('w', 'w', ['1/10', '1/11', '1/12']);
    tracker.observeCommand('w');
    feed(['Cell', 'Obvious exits: north']);
    // No exit line at all on the landing, so nothing separates the three.
    feed(['Cell', 'Obvious exits: none']);
    expect(tracker.current.room.number).toBeNull();
    expect(tracker.current.room.ambiguous).toBe(3);
  });

  /*
   * Both blocks are moves, so a walk or a lap counts both — the guard that
   * refuses to plan across an unanswered command has to see them, or the next
   * plan is drawn from a room the character has already left.
   */
  it('counts both blocks as moves in flight until each is answered', () => {
    const { tracker, feed } = session();
    feed(['Location:            1,1', 'Ward', 'Obvious exits: west']);

    tracker.hintCast('w', 'w', ['1/10', '1/11', '1/12']);
    expect(tracker.observeCommand('w')).toBe(true);
    expect(tracker.pendingMoves).toBe(2);
    feed(['Cell', 'Obvious exits: north']);
    expect(tracker.pendingMoves).toBe(1);
    feed(['Cell', 'Obvious exits: east']);
    expect(tracker.pendingMoves).toBe(0);
  });

  /*
   * And the landing rides on the claim, so it cannot outlive it. A refusal
   * takes both claims off the queue with no room at all; left in a slot beside
   * the queue, the promise would be taken by the *next* room block anywhere in
   * the realm — and `among` replaces the ladder rather than joining it, so a
   * stale one throws away the strongest rung for a bare name lookup.
   */
  it('drops the landing when the step is refused instead of answered', () => {
    const { tracker, feed } = session();
    feed(['Location:            1,1', 'Ward', 'Obvious exits: west']);

    tracker.hintCast('w', 'w', ['1/10', '1/11', '1/12']);
    tracker.observeCommand('w');
    // The server refused the direction, so no room is coming for it.
    feed(['There is no exit in that direction!']);

    // The next room answers an ordinary step and must be resolved as one.
    tracker.observeCommand('w');
    feed(['Cell', 'Obvious exits: east']);
    expect(tracker.current.room.resolvedBy).not.toBe('scattered');
  });
});

/*
 * A door the room listed changes state without a reprint (todo 00,
 * 2026-09-17). The live transcript: `open door northwest` on the list, then
 * `The door to the northwest just closed.` from the door's own timer, and the
 * next reprint said `closed door northwest` — the sentence was the whole of
 * the news, and it was read as nothing and suspected as an effect.
 */
describe('a door the room listed changes state without a reprint', () => {
  const WORKSHOP = [
    'Cluttered Workshop',
    'Also here: gnome inventor.',
    'Obvious exits: open door northwest, south'
  ];
  const notes = (tracker: CharacterTracker): Array<[string, string | null]> =>
    tracker.current.room.exits.map((exit) => [exit.direction, exit.note]);

  it('re-notes the exit when the door swings shut on its own', () => {
    const tracker = play([...WORKSHOP, 'The door to the northwest just closed.']);
    expect(notes(tracker)).toEqual([
      ['nw', 'closed door'],
      ['s', null]
    ]);
  });

  it('and open again when somebody beyond it opens it', () => {
    const tracker = play([
      ...WORKSHOP,
      'The door to the northwest just closed.',
      'The gate to the northwest just opened.'
    ]);
    expect(notes(tracker)).toEqual([
      ['nw', 'open gate'],
      ['s', null]
    ]);
  });

  it('invents no exit the list never printed', () => {
    const tracker = play([...WORKSHOP, 'The door to the east just closed.']);
    expect(notes(tracker)).toEqual([
      ['nw', 'open door'],
      ['s', null]
    ]);
  });

  it("re-notes the door this character's own command named", () => {
    const tracker = play([...WORKSHOP, { send: 'close nw' }, 'The door is now closed.']);
    expect(notes(tracker)).toEqual([
      ['nw', 'closed door'],
      ['s', null]
    ]);
    // Opened by the walker's own `open`, and `already` is still a statement.
    const reopened = play([
      ...WORKSHOP,
      { send: 'close nw' },
      'The door is now closed.',
      { send: 'open nw' },
      'The door was already open.'
    ]);
    expect(notes(reopened)[0]).toEqual(['nw', 'open door']);
  });

  it('places nothing when the last command named no door', () => {
    const tracker = play([
      ...WORKSHOP,
      { send: 'close nw' },
      { send: 'l s' },
      'The door is now closed.'
    ]);
    expect(notes(tracker)[0]).toEqual(['nw', 'open door']);
    // A pick leaves a shut door shut.
    const picked = play([
      ...WORKSHOP,
      'The door to the northwest just closed.',
      { send: 'pi nw' },
      'You successfully unlocked the door.'
    ]);
    expect(notes(picked)[0]).toEqual(['nw', 'closed door']);
  });
});

/*
 * `Location:` is `rm`'s answer and an ordered one (todo 10, 2026-09-17): a
 * step still unanswered when it arrives produced nothing, and is dropped
 * where the flat clock would have waited eight seconds for it.
 */
describe('a location answer settles the steps sent before the ask', () => {
  it('drops the unanswered step, places the character, and says which step', () => {
    const tracker = play([
      '[HP=34]:',
      { send: 'n' },
      { send: 'rm' },
      'Location:            1,1210',
      '[HP=34]:'
    ]);
    expect(tracker.current.room.map).toBe(1);
    expect(tracker.current.room.number).toBe(1210);
    expect(tracker.pendingMoves).toBe(0);
    expect(tracker.takeSettledByLocate()).toEqual([{ command: 'n', moved: true }]);
    // Taken once.
    expect(tracker.takeSettledByLocate()).toEqual([]);
  });

  it('leaves a step sent after the ask alone', () => {
    // The ask's moment is the wall clock's, so the clock is held here.
    vi.useFakeTimers();
    try {
      const classifier = new Classifier();
      const tracker = new CharacterTracker();
      let seq = 0;
      const feed = (text: string): void => {
        seq += 1;
        const { block, batch } = classifier.classify({
          seq,
          at: 1_700_000_000_000 + seq,
          text,
          plain: text,
          terminator: 'newline'
        });
        tracker.apply(block);
        if (batch) tracker.apply(batch, batch.rows);
      };
      feed('[HP=34]:');
      tracker.observeCommand('rm');
      vi.advanceTimersByTime(5);
      tracker.observeCommand('e');
      feed('Location:            1,1210');
      expect(tracker.pendingMoves).toBe(1);
      expect(tracker.takeSettledByLocate()).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });
});

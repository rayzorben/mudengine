/**
 * CharacterTracker: the session's phase, vitals, progress, the clock, the status line and the realm's prompt.
 * Helpers and hooks: `CharacterTracker.harness.ts`.
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { WorldGraph } from '../../world/WorldGraph';
import { CharacterTracker } from '../CharacterTracker';
import { Classifier } from '../Classifier';
import { pastimeOf } from '../tally';
import { Step, names, play, worldOf } from './CharacterTracker.harness';

describe('session phase', () => {
  it('starts knowing nothing', () => {
    expect(play([]).current.phase).toBe('unknown');
  });

  it('moves to authenticating on a login prompt', () => {
    expect(play(['Please enter your username or "new": ']).current.phase).toBe('authenticating');
  });

  it('moves to in-game on the first status line, and only then', () => {
    // The status line is the discriminator; a menu prompt is not evidence of
    // being in the realm, and neither is a room description.
    const before = play(['[PARADIGM]: ', 'Newhaven, Village Entrance']);
    expect(before.current.phase).toBe('authenticating');

    const after = play(['[PARADIGM]: ', '[HP=31]: ']);
    expect(after.current.phase).toBe('in-game');
  });

  it('does not fall back to authenticating on a menu prompt seen in-game', () => {
    // Game text can quote a menu; losing in-game state over it would blank the
    // HUD mid-fight.
    const tracker = play(['[HP=31]: ', '[PARADIGM]: ']);
    expect(tracker.current.phase).toBe('in-game');
  });

  // Cretin's welcome is `Welcome back, soul!`: the BBS account, never the character.
  it('takes no character name from the welcome line', () => {
    const tracker = play(['Welcome back, soul!']);
    expect(tracker.current.phase).toBe('authenticating');
    expect(tracker.current.name).toBeNull();
  });
});

describe('vitals', () => {
  it('reads hp and mana from the status line', () => {
    const v = play(['[HP=100/MA=50]: ']).current.vitals;
    expect(v.hp).toBe(100);
    expect(v.mana).toBe(50);
    expect(v.manaType).toBe('MA');
  });

  it('leaves mana null for a class that has none', () => {
    // Not zero. A warrior has no mana bar at all, and showing 0/0 is a lie the
    // HUD would then have to render.
    const v = play(['[HP=31]: ']).current.vitals;
    expect(v.hp).toBe(31);
    expect(v.mana).toBeNull();
    expect(v.manaMax).toBeNull();
  });

  it('tracks resting and meditating', () => {
    expect(play(['[HP=50 (Resting) ]: ']).current.vitals.resting).toBe(true);
    expect(play(['[HP=50]: (Meditating)']).current.vitals.meditating).toBe(true);
    expect(play(['[HP=50]: ']).current.vitals.resting).toBe(false);
  });

  /* The Combat Stats card's `Time` face, read off the prompt's own suffix. */
  it('times a rest from the prompt that says it to the one that stops saying it', () => {
    const tracker = play(['[HP=50]: ', '[HP=50 (Resting) ]: ', { wait: 3_000 }, '[HP=60]: ']);
    expect(tracker.current.tally.spent.resting).toBe(3_001);
    expect(tracker.current.tally.doing).toBeNull();
  });

  it('times a route as moving', () => {
    const tracker = play(['[HP=50]: ']);
    const start = tracker.current.updatedAt ?? 0;
    tracker.noteMoving(true, start + 1_000);
    expect(tracker.current.tally.doing).toEqual({ what: 'moving', since: start + 1_000 });
    tracker.noteMoving(false, start + 5_000);
    expect(tracker.current.tally.spent.moving).toBe(4_000);
    expect(tracker.current.tally.doing).toBeNull();
  });

  /* The Combat Stats card's HP and mana ranges, read off each statline. */
  it('keeps the least and most of HP and mana, and starts them again at a reset', () => {
    const tracker = play([
      '[HP=100/MA=50]: ',
      { wait: 2_000 },
      '[HP=40/MA=50]: ',
      { wait: 1_000 },
      '[HP=70/MA=20]: '
    ]);
    expect(tracker.current.tally.vitals.hp).toMatchObject({ least: 40, most: 100, last: 70 });
    expect(tracker.current.tally.vitals.mana).toMatchObject({ least: 20, most: 50, last: 20 });

    const at = (tracker.current.updatedAt ?? 0) + 5_000;
    const based = tracker.rebasedTally(at);
    expect(based).toBe(tracker.current.tally);
    expect(based.vitals.hp).toMatchObject({ from: at, least: 70, most: 70, ms: 0 });
    expect(based.vitals.mana).toMatchObject({ from: at, least: 20, most: 20, ms: 0 });
  });

  it('stops the ranges when the socket closes, and reads no range for a class with no mana', () => {
    const tracker = play(['[HP=31]: ']);
    expect(tracker.current.tally.vitals.mana).toBeNull();
    tracker.leaveRealm((tracker.current.updatedAt ?? 0) + 4_000);
    expect(tracker.current.tally.vitals.hp).toMatchObject({ least: 31, ms: 4_000, since: null });
  });

  it('counts a fight on the way, or a rest, as that rather than moving', () => {
    const here = play(['[HP=50]: ']).current;
    expect(pastimeOf(here, true)).toBe('moving');
    expect(pastimeOf({ ...here, inCombat: true }, true)).toBeNull();
    expect(pastimeOf({ ...here, vitals: { ...here.vitals, resting: true } }, true)).toBe('resting');
    expect(pastimeOf({ ...here, phase: 'unknown' }, true)).toBeNull();
  });

  it('takes maxima from the stat sheet, which the status line never carries', () => {
    const tracker = play([
      'Name:   Rayzor              Lives/CP: 3/12',
      'Race:   Human      Exp:      1500   Perception:  20',
      'Class:  Warrior    Level:    4      Stealth:     10',
      'Hits:   58/72      Armour Class: 12/3   Thievery:    5',
      '[HP=58]: '
    ]);
    expect(tracker.current.vitals.hpMax).toBe(72);
    expect(tracker.current.className).toBe('Warrior');
    expect(tracker.current.race).toBe('Human');
    expect(tracker.current.progress.level).toBe(4);
  });

  it('reads a Stealth below zero, as a carried log raft prints it', () => {
    // Cretin's sheet with a log raft in the pack (OCI, 2026-12-13 04:54:56 UTC).
    const tracker = play([
      'Name: Cretin                           Lives/CP:      7/0',
      'Race: Elf         Exp: 82619294        Perception:    127',
      'Class: Mage       Level: 27            Stealth:       -40',
      'Hits:   265/265   Armour Class:  59/4  Thievery:        0',
      '[HP=265]: '
    ]);
    expect(tracker.current.progress.stealthSkill).toBe(-40);
    expect(tracker.current.className).toBe('Mage');
    expect(tracker.current.progress.level).toBe(27);
  });
});

describe('progress and combat', () => {
  it('accumulates session experience', () => {
    const tracker = play(['You gain 40 experience.', 'You gain 2 experience.']);
    expect(tracker.current.progress.expThisSession).toBe(42);
  });

  it('leaves total experience unknown until the game states it', () => {
    // Adding a gain to an unknown total would invent a number.
    expect(play(['You gain 40 experience.']).current.progress.exp).toBeNull();
  });

  it('advances a known total and counts down what is needed', () => {
    const tracker = play([
      'Exp: 1500 Level: 4 Exp needed for next level: 500 (2000) [75%]',
      'You gain 100 experience.'
    ]);
    expect(tracker.current.progress.exp).toBe(1600);
    expect(tracker.current.progress.expNeeded).toBe(400);
  });

  it('tracks combat state', () => {
    expect(play(['*Combat Engaged*']).current.inCombat).toBe(true);
    expect(play(['*Combat Engaged*', '*Combat Off*']).current.inCombat).toBe(false);
  });

  it('keeps the fight on the two no-effect spellings that print their own Off', () => {
    const lines = [
      'Your spell has no effect in this room!',
      'Your spell has no effect against this monster!'
    ];
    for (const line of lines) {
      expect(play(['*Combat Engaged*', line]).current.inCombat).toBe(true);
    }
  });

  it('does not put realm-wide arrivals in the room', () => {
    // "just entered the Realm" is a global announcement, not room occupancy.
    const tracker = play(['Obvious exits: north', 'Masta just entered the Realm.']);
    expect(tracker.current.room.occupants).toEqual([]);
  });
});

describe('change reporting', () => {
  it('reports no change for a line that says nothing new', () => {
    // The caller republishes state only when this returns true; during a combat
    // burst most lines are prose.
    const classifier = new Classifier();
    const tracker = new CharacterTracker();
    const line = {
      seq: 1,
      at: 1,
      text: 'The torch gutters.',
      plain: 'The torch gutters.',
      terminator: 'newline' as const
    };
    expect(tracker.apply(classifier.classify(line).block)).toBe(false);
  });

  /*
   * The registry is its own push (todo 730). Somebody else speaking is a
   * sighting of them and says nothing about this character: the registry
   * moves, `apply` says the character did not, and it is the same object.
   */
  it('reports a registry that alone moved as no change to the character', () => {
    const classifier = new Classifier();
    const tracker = new CharacterTracker();
    const [character, known] = [tracker.current, tracker.players];
    const text = 'Soul gossips: anyone selling a rope?';
    const line = { seq: 1, at: 1, text, plain: text, terminator: 'newline' as const };
    expect(tracker.apply(classifier.classify(line).block)).toBe(false);
    expect(tracker.current).toBe(character);
    expect(tracker.players).not.toBe(known);
    expect(tracker.players['soul']?.online).toBe(true);
  });

  it('forgets everything on reset', () => {
    const tracker = play(['[HP=31]: ', 'Obvious exits: north']);
    tracker.reset();
    expect(tracker.current.phase).toBe('unknown');
    expect(tracker.current.vitals.hp).toBeNull();
    expect(tracker.current.room.exits).toEqual([]);
  });
});

describe('the health command', () => {
  it('learns a maximum from the one line that carries both numbers', () => {
    // The status line has no maximum and the stat sheet costs a whole screen.
    const vitals = play(['Health:   33/33   [100%]']).current.vitals;
    expect(vitals.hp).toBe(33);
    expect(vitals.hpMax).toBe(33);
  });
});

describe('the experience table', () => {
  /*
   * A realm that names two races and two classes and nothing else. `exp`'s
   * table is the base progression scaled by the pair, so this is the whole of
   * what the derivation needs from a realm — and it is the shipped realm's own
   * numbers for a Kang Paladin, whose table this client has recorded off the
   * wire (`src/shared/experience.ts`).
   */
  function realmWithClasses(): WorldGraph {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-exp-'));
    const file = path.join(dir, 'rooms.jsonl.gz');
    const header = JSON.stringify({
      v: 10,
      source: 'test',
      rooms: 0,
      generatedAt: 'x',
      races: [
        { id: 11, n: 'Kang', expTable: 150 },
        { id: 13, n: 'Gaunt One', expTable: 120 }
      ],
      classes: [
        { id: 3, n: 'Paladin', expTable: 490 },
        { id: 15, n: 'Mystic', expTable: 420 }
      ]
    });
    fs.writeFileSync(file, zlib.gzipSync(header + '\n'));
    const graph = WorldGraph.load(file);
    fs.rmSync(dir, { recursive: true, force: true });
    return graph;
  }

  /** The listing, verbatim off the wire — a Kang Paladin at level 3. */
  const LISTING = [
    'The following is a table of experience for your character:',
    '',
    'Level   Experience',
    '-----   ----------',
    '   2     7400',
    '   3     14800',
    '   4     27133',
    '   5     49743',
    '   6     85273',
    '   7     146182',
    '   8     237545',
    '   9     386010',
    '  10     600460',
    '  11     934048',
    '[HP=56/MA=12]: '
  ];

  it('keeps every row the realm printed', () => {
    const table = play(['[HP=56/MA=12]: ', ...LISTING]).current.progress.expTable;
    expect(table?.rows).toHaveLength(10);
    expect(table?.rows.every((row) => row.source === 'realm')).toBe(true);
    expect(table?.rows.at(-1)).toEqual({ level: 11, experience: 934048, source: 'realm' });
  });

  it('takes the one row the summary line states, which was being discarded', () => {
    /*
     * `Exp: 75547 Level: 3 Exp needed for next level: 0 (27133) [278%]` — the
     * parenthesised figure is the price of level 4, and the pattern has
     * captured it since it was written without anything reading it.
     */
    const tracker = play([
      '[HP=56/MA=12]: ',
      'Exp: 75547 Level: 3 Exp needed for next level: 0 (27133) [278%]'
    ]);
    const rows = tracker.current.progress.expTable?.rows ?? [];
    expect(rows.find((row) => row.level === 4)).toEqual({
      level: 4,
      experience: 27133,
      source: 'realm'
    });
    // 27,133 is a Kang Paladin's 740%, so the rest of the window is chained from it.
    expect(rows.find((row) => row.level === 5)).toEqual({
      level: 5,
      experience: 49743,
      source: 'chained'
    });
  });

  it('works the table out from the realm data before anything has been asked', () => {
    // The point of the derivation: a character that has just logged in and read
    // its stat sheet already knows what the next nine levels cost.
    const tracker = play(
      [
        '[HP=56/MA=12]: ',
        'Name: Festus Marcus                    Lives/CP:      9/2',
        'Race: Kang        Exp: 60410           Perception:     57',
        'Class: Paladin    Level: 3             Stealth:         0',
        'Hits:    56/56    Armour Class:  40/5  Thievery:        0',
        '[HP=56/MA=12]: '
      ],
      realmWithClasses()
    );
    const table = tracker.current.progress.expTable;
    expect(table?.rows.map((row) => row.experience)).toEqual([
      7400, 14800, 27133, 49743, 85273, 146182, 237545, 386010, 600460, 934048
    ]);
    expect(table?.rows.every((row) => row.source === 'database')).toBe(true);
  });

  it('says nothing at all for a race the realm data does not name', () => {
    // Not the base rate: a missing term is not a zero one, and a plausible
    // wrong number here is worse than a card that says it does not know.
    const tracker = play(
      [
        '[HP=57/KAI=9]: ',
        'Name: Someone Else                     Lives/CP:      3/0',
        'Race: Nekojin     Exp: 100             Perception:     10',
        'Class: Mystic     Level: 2             Stealth:         0',
        '[HP=57/KAI=9]: '
      ],
      realmWithClasses()
    );
    expect(tracker.current.progress.expTable).toBeNull();
  });

  it('fills in around the one row GreaterMUD ever states', () => {
    /*
     * The realm this client now ships as its default answers `exp` with the
     * summary line and **no table** — nought tables across every recorded
     * `orohost` session. So the wire states one row and the derivation has to
     * supply the other nine; a client that stopped deriving the moment any row
     * was the realm's showed a chart of one.
     */
    const tracker = play(
      [
        '[HP=56/MA=12]: ',
        'Name: Festus Marcus                    Lives/CP:      9/2',
        'Race: Kang        Exp: 60410           Perception:     57',
        'Class: Paladin    Level: 3             Stealth:         0',
        '[HP=56/MA=12]: ',
        'Exp: 60410 Level: 3 Exp needed for next level: 0 (27133) [222%]',
        '[HP=56/MA=12]: '
      ],
      realmWithClasses()
    );
    const table = tracker.current.progress.expTable;
    expect(table?.rows).toHaveLength(10);
    expect(table?.rows.find((row) => row.level === 4)?.source).toBe('realm');
    expect(table?.rows.filter((row) => row.source === 'database')).toHaveLength(9);
  });

  it('adds nothing more once the realm has contradicted the derivation', () => {
    // A realm whose own data this client does not have — `orohost` prices two
    // of its classes differently from every database on disk. The wire wins,
    // and it goes on winning: the row that refused the chain refuses it again.
    const tracker = play(
      [
        '[HP=56/MA=12]: ',
        'Name: Festus Marcus                    Lives/CP:      9/2',
        'Race: Kang        Exp: 60410           Perception:     57',
        'Class: Paladin    Level: 3             Stealth:         0',
        '[HP=56/MA=12]: ',
        'Exp: 60410 Level: 3 Exp needed for next level: 1 (99999) [1%]',
        '[HP=56/MA=12]: ',
        'Name: Festus Marcus                    Lives/CP:      9/3',
        'Race: Kang        Exp: 60411           Perception:     57',
        'Class: Paladin    Level: 3             Stealth:         0',
        '[HP=56/MA=12]: '
      ],
      realmWithClasses()
    );
    expect(tracker.current.progress.expTable?.rows).toEqual([
      { level: 4, experience: 99999, source: 'realm' }
    ]);
  });

  it('stops deriving once the realm has spoken', () => {
    /*
     * The wire wins, and it goes on winning: a stat sheet arriving after the
     * listing must not put nine worked-out rows back over ten the server sent.
     */
    const tracker = play(
      [
        '[HP=56/MA=12]: ',
        ...LISTING,
        'Name: Festus Marcus                    Lives/CP:      9/2',
        'Race: Kang        Exp: 60410           Perception:     57',
        'Class: Paladin    Level: 3             Stealth:         0',
        '[HP=56/MA=12]: '
      ],
      realmWithClasses()
    );
    const table = tracker.current.progress.expTable;
    // Ten rows, all of them the realm's: the derived window is the same ten
    // levels, so it has nothing to add and adds nothing.
    expect(table?.rows).toHaveLength(10);
    expect(table?.rows.every((row) => row.source === 'realm')).toBe(true);
  });
});

/*
 * A socket that closes takes the character out of the realm, and nothing else.
 *
 * Found by the smoke test once the rail stopped disappearing along with the
 * connection: the phase stayed `in-game` after a disconnect, so the HUD went on
 * reporting vitals and a room for a character that was gone.
 */
describe('leaving the realm', () => {
  const arrive = (): CharacterTracker =>
    play([
      '[HP=98/MA=50]:',
      'Newhaven Village Entrance',
      'Obvious exits: north, south',
      'Name: Vaelor   Race: Human   Class: Warrior'
    ]);

  it('stops claiming the character is in the realm', () => {
    const tracker = arrive();
    expect(tracker.current.phase).toBe('in-game');
    tracker.leaveRealm();
    expect(tracker.current.phase).not.toBe('in-game');
  });

  /* A room never placed has nothing to remember; a placed one is kept (see
   *the last room outlives the socket*). */
  it('forgets a room it never placed', () => {
    const tracker = arrive();
    expect(tracker.current.room.name).not.toBeNull();
    tracker.leaveRealm();
    expect(tracker.current.room.name).toBeNull();
    expect(tracker.current.room.map).toBeNull();
    expect(tracker.current.room.exits).toEqual([]);
  });

  /* Who they are is still the last true thing known, and it is what the tab
     and the offline card have to show. */
  it('keeps who they are', () => {
    const tracker = arrive();
    const { name, className } = tracker.current;
    tracker.leaveRealm();
    expect(tracker.current.name).toBe(name);
    expect(tracker.current.className).toBe(className);
  });

  it('reports whether anything actually changed, so a closed session is quiet', () => {
    const tracker = arrive();
    expect(tracker.leaveRealm()).toBe(true);
    // Twice is not two disconnections.
    expect(tracker.leaveRealm()).toBe(false);
  });

  /* A move sent before the socket died can never be answered now, and holding
     it would let the *next* session's first room consume it and resolve the
     wrong location off it. */
  it('drops moves that can no longer be answered', () => {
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
      if (batch) tracker.apply(batch);
    };

    feed('[HP=98/MA=50]:');
    feed('Newhaven Village Entrance');
    feed('Obvious exits: north, south');
    tracker.observeCommand('n');
    tracker.observeCommand('n');
    expect(tracker.pendingCount).toBe(2);

    tracker.leaveRealm();
    expect(tracker.pendingCount).toBe(0);
  });

  /*
   * `l n` prints the neighbour in full and nothing in it says the character is
   * not standing there. The tracker has always honoured that; the console's
   * decoration needs the same answer, because it marks a room's *name* line
   * before the block is applied — and a button beside a peeked room sends that
   * room's command into the room the character is actually in, where
   * `go manhole` with no manhole is said out loud to everybody present.
   */
  it('says whether the next room block answers a peek or a step', () => {
    const tracker = new CharacterTracker();
    expect(tracker.nextRoom?.kind === 'peek').toBe(false);

    tracker.observeCommand('l n');
    expect(tracker.nextRoom?.kind === 'peek').toBe(true);

    // Read at the head and never shifted: the room block that consumes this
    // expectation has not been applied yet.
    expect(tracker.nextRoom?.kind === 'peek').toBe(true);
    expect(tracker.pendingCount).toBe(1);
  });

  it('reads a step as a step, and answers the queue in order', () => {
    const tracker = new CharacterTracker();
    tracker.observeCommand('n');
    tracker.observeCommand('l n');
    // The move is at the head, so the next room is somewhere the character is
    // going — the peek behind it does not make it one.
    expect(tracker.nextRoom?.kind === 'peek').toBe(false);
    expect(tracker.nextRoom).toMatchObject({ kind: 'move', direction: 'n' });
  });
});

/*
 * What the capture corpus taught the tracker (docs/capture-analysis.md). Every
 * line is verbatim from `captures/`.
 */
describe('what the prompt says on other realms', () => {
  it('takes the maxima from a prompt that carries them', () => {
    const t = play(['[HP=498/498,MA=391/442]:']);
    expect(t.current.vitals).toMatchObject({
      hp: 498,
      hpMax: 498,
      mana: 391,
      manaMax: 442,
      manaType: 'MA'
    });
  });

  it('reads the single-letter keys as the same two resources', () => {
    const t = play(['[H=100|M=50|E=200]:']);
    expect(t.current.vitals).toMatchObject({ hp: 100, mana: 50, manaType: 'MA' });
  });

  it('reads the fields the player switched on, and skips the rest', () => {
    const t = play([
      '[HP=600/600,MA=100/100,Exp=12345,Need=999]:',
      '[HP=200/200,Wealth=5000,Need=12]:'
    ]);
    expect(t.current.progress).toMatchObject({ exp: 12345, expNeeded: 12 });
    expect(t.current.inventory.wealth).toBe(5000);
  });

  it('keeps a maximum the stat sheet gave when the prompt does not carry one', () => {
    const t = play(['[HP=498/498]:', '[HP=400]:']);
    expect(t.current.vitals).toMatchObject({ hp: 400, hpMax: 498 });
  });

  it('knows which realm the wire said it is', () => {
    expect(play(['[PARADIGM]:']).current.realm).toBe('paradigm');
    expect(play(['[MAJORMUD]:']).current.realm).toBe('majormud');
    expect(play(['Welcome to the official GreaterMUD server!']).current.realm).toBe('greatermud');
    // The menu names the data; the welcome names the server, and yields to it.
    expect(play(['Welcome to the official GreaterMUD server!', '[PARADIGM]:']).current.realm).toBe(
      'paradigm'
    );
    expect(play([]).current.realm).toBeNull();
  });

  it('rests on the sentence before the flag arrives', () => {
    expect(play(['[HP=50]:', 'You are now resting.']).current.vitals.resting).toBe(true);
  });

  // Todo 860: meditation ends by itself, said before the status line drops the flag.
  it('wakes from meditation on its sentence before the flag goes', () => {
    const meditating = ['[HP=50]:', 'You are now meditating.'];
    expect(play(meditating).current.vitals.meditating).toBe(true);
    const awake = play([...meditating, 'You awake from deep meditation feeling stronger!']);
    expect(awake.current.vitals.meditating).toBe(false);
    expect(awake.current.vitals.resting).toBe(false);
  });
});

describe('being walked after a party leader', () => {
  it('treats the server’s follow as a move, so the next room is reached by one', () => {
    const t = play([
      '[HP=38/MA=10]:',
      'Newhaven, Village Entrance',
      'Obvious exits: north, south',
      'Soul just left to the north.',
      ' -- Following your Party leader north --',
      'Newhaven, Weapons Shop',
      'Also here: Soul, Nathaniel.',
      'Obvious exits: south'
    ]);
    expect(t.current.room.name).toBe('Newhaven, Weapons Shop');
    expect(names(t.current.room.occupants)).toEqual(['Soul', 'Nathaniel']);
  });

  // Issue 30: the follow's room comes ahead of an Enter's still owed, and answers the follow.
  describe('while an Enter of its own is still unanswered', () => {
    const street = (): WorldGraph =>
      worldOf([
        { m: 8, r: 531, n: 'Dark Tower, Entrance', x: { n: { m: 8, r: 475 } } },
        {
          m: 8,
          r: 475,
          n: 'Dark Street, Junction',
          x: { n: { m: 8, r: 486 }, s: { m: 8, r: 531 }, e: { m: 8, r: 476 } }
        },
        { m: 8, r: 486, n: 'Dark Street', x: { s: { m: 8, r: 475 } } },
        { m: 8, r: 476, n: 'City, Main Street', x: { w: { m: 8, r: 475 }, e: { m: 8, r: 477 } } },
        { m: 8, r: 477, n: 'City, Main Street', x: { w: { m: 8, r: 476 }, e: { m: 8, r: 478 } } },
        { m: 8, r: 478, n: 'City, Main Street', x: { w: { m: 8, r: 477 } } }
      ]);
    const followed = (direction: string, room: string, exits: string): Step[] => [
      `Drizzt just left to the ${direction}.`,
      ` -- Following your Party leader ${direction} --`,
      room,
      'Also here: Drizzt.',
      `Obvious exits: ${exits}`,
      '[HP=282]:'
    ];
    // `debug-entreri-2026-12-23`, 21:33:17 to 21:33:24: Enter, the follow north, then the Enter's room.
    const walked = (): Step[] => [
      '[HP=282]:',
      'Dark Tower, Entrance',
      'Obvious exits: north',
      '[HP=282]:',
      { reread: true },
      ...followed('north', 'Dark Street, Junction', 'north, south, east'),
      '',
      'Dark Street, Junction',
      'Also here: Drizzt.',
      'Obvious exits: north, south, east',
      '[HP=282]:'
    ];

    it('owes nothing once the Enter’s room has come', () => {
      const t = play(walked(), street());
      expect(t.current.room.number).toBe(475);
      // Left owed, it kept auto-combat from attacking until the eight-second write-off.
      expect(t.pendingMoves).toBe(0);
    });

    it('and places every follow after it by its own direction', () => {
      const t = play(
        [
          ...walked(),
          ...followed('east', 'City, Main Street', 'east, west'),
          ...followed('east', 'City, Main Street', 'east, west')
        ],
        street()
      );
      expect(t.current.room.number).toBe(477);
      expect(t.pendingMoves).toBe(0);
    });
  });
});

describe('sys go', () => {
  const HALL = { m: 1, r: 2147, n: "Newhaven, Adventurer's Guild", x: {} };
  const TWIN = { m: 2, r: 5, n: "Newhaven, Adventurer's Guild", x: {} };
  const twinWorld = (): WorldGraph => worldOf([HALL, TWIN]);

  it('resolves the room that answers a teleport by the coordinates the command named', () => {
    // Two rooms share the name, so a name alone is ambiguous; the command is not.
    const t = play(
      ['[HP=34]:', { send: 'sys go 2 5' }, "Newhaven, Adventurer's Guild", 'Obvious exits: north'],
      twinWorld()
    );
    expect(t.current.room.resolvedBy).toBe('coordinates');
    expect(t.current.room.map).toBe(2);
    expect(t.current.room.number).toBe(5);
  });

  it('does not trust the command when the realm data disagrees about the name', () => {
    const t = play(
      ['[HP=34]:', { send: 'sys go 2 5' }, 'Somewhere Else', 'Obvious exits: north'],
      twinWorld()
    );
    expect(t.current.room.resolvedBy).not.toBe('coordinates');
  });

  /*
   * Todo 768: a `sys go` the realm refused (`sys-refused`, todo 766) left its
   * coordinates armed, and a dark room has no name to check them against, so
   * the next step into the dark was placed where the refused command pointed.
   * The refusals arrive as the captures have them: glued to the prompt
   * (`2026-09-19_00-44-05_vaelor2`) or on a line of their own after it
   * (`2026-09-16_19-31-48_main`).
   */
  describe('refused', () => {
    const SHORE = { m: 1, r: 1, n: 'Shore', x: { e: { m: 1, r: 2 } } };
    const CELLAR = { m: 1, r: 2, n: 'Black Pit', li: -200, x: { w: { m: 1, r: 1 } } };
    const VAULT = { m: 2, r: 5, n: 'Black Pit', li: -200, x: {} };
    // Where `probe:goto`'s command points (todo 769).
    const BANK = { m: 1, r: 297, n: 'Black Pit', li: -200, x: {} };
    const darkWorld = (): WorldGraph => worldOf([SHORE, CELLAR, VAULT, BANK]);
    const PIT = "The room is pitch black - you can't see anything";
    const at = (t: CharacterTracker): number[] => [
      t.current.room.map ?? 0,
      t.current.room.number ?? 0
    ];

    it('does not place the next dark room where the refused command pointed', () => {
      for (const refusal of [
        '[HP=34]:Command not allowed in live realm.',
        'Map and/or Room not found',
        'Incorrect syntax'
      ]) {
        const t = play(
          [
            '[HP=34]:',
            'Shore',
            'Obvious exits: east',
            { send: 'sys go 2 5' },
            'sys go 2 5',
            refusal,
            '[HP=34]:',
            { send: 'e' },
            PIT
          ],
          darkWorld()
        );
        expect(at(t), refusal).toEqual([1, 2]);
      }
    });

    // The positive control: accepted, the same command still places its room.
    it('still places the room an accepted command reached', () => {
      const t = play(
        [
          '[HP=34]:',
          'Shore',
          'Obvious exits: east',
          { send: 'sys go 2 5' },
          'Black Pit',
          'Obvious exits: none'
        ],
        darkWorld()
      );
      expect(t.current.room.resolvedBy).toBe('coordinates');
      expect(at(t)).toEqual([2, 5]);
    });

    // Only a `sys go` is answered by one: a portal's promise waits for its own room.
    it('leaves a portal’s coordinates alone', () => {
      const t = new CharacterTracker(darkWorld());
      const classifier = new Classifier();
      const feed = (lines: string[]): void =>
        lines.forEach((plain, index) =>
          t.apply(
            classifier.classify({
              seq: index,
              at: index,
              text: plain,
              plain,
              terminator: 'newline'
            }).block
          )
        );
      feed(['[HP=34]:', 'Shore', 'Obvious exits: east']);
      t.hintTeleport('dive pit', 2, 5);
      t.observeCommand('dive pit');
      feed(['Incorrect syntax', 'Black Pit', 'Obvious exits: none']);
      expect(t.current.room.resolvedBy).toBe('coordinates');
      expect(at(t)).toEqual([2, 5]);
    });

    /*
     * Todo 769: a player's `sys go` is answered `Your command had no effect.`
     * (`probe:goto -- --as probe`), the sentence an attack's refusal wears, so
     * it is paired with the go by the echo since the send, as `FleeGoto` reads
     * it. The shapes are the wire's: a typed go answered after a bare prompt
     * with nothing echoed since (`2026-09-01_14-26-16_vaelor2`, `2026-09-03_
     * 22-46-22_vaelor2`), the answer glued to the prompt (`2026-08-26_13-44-52_
     * main`), a whole line sent echoed on the prompt (`[HP=34]:pu giant rat`,
     * `2026-08-26_14-22-23_main`) or on a line of its own (`a thin thug`,
     * `2026-08-28_00-24-41_vaelor2`), with a bare prompt repainted between
     * (`2026-08-30_20-57-36_main`).
     */
    describe('by a player', () => {
      const NO_EFFECT = 'Your command had no effect.';
      const SHAPES: Record<string, Step[]> = {
        'after a bare prompt, unechoed': ['[HP=34]:', NO_EFFECT],
        'glued to the prompt': [`[HP=34]:${NO_EFFECT}`],
        'echoed on the prompt': ['[HP=34]:sys go 1 297', NO_EFFECT],
        'echoed on a line of its own': ['sys go 1 297', '[HP=34]:', NO_EFFECT]
      };
      const ashore: Step[] = ['[HP=34]:', 'Shore', 'Obvious exits: east'];
      // Three rooms share the name, so only the go's coordinates place it.
      const landing: Step[] = ['Black Pit', 'Obvious exits: none'];

      it('does not place the next dark room where the refused command pointed', () => {
        for (const [shape, answer] of Object.entries(SHAPES)) {
          const t = play(
            [...ashore, { send: 'sys go 1 297' }, ...answer, '[HP=34]:', { send: 'e' }, PIT],
            darkWorld()
          );
          expect(at(t), shape).toEqual([1, 2]);
        }
      });

      // The positive control: an attack's refusal, echoed against the attack,
      // before the go was sent or after, is not the go's.
      it('leaves the promise to an attack’s refusal, and still places the landing', () => {
        for (const steps of [
          [{ send: 'aa rat' }, '[HP=34]:aa rat', { send: 'sys go 1 297' }, NO_EFFECT],
          [{ send: 'aa rat' }, { send: 'sys go 1 297' }, '[HP=34]:aa rat', '[HP=34]:', NO_EFFECT]
        ] satisfies Step[][]) {
          const t = play([...ashore, ...steps, '[HP=34]:sys go 1 297', ...landing], darkWorld());
          expect(t.current.room.resolvedBy).toBe('coordinates');
          expect(at(t)).toEqual([1, 297]);
        }
      });

      // And accepted, the same command still places its room.
      it('still places the room an accepted command reached', () => {
        const t = play(
          [...ashore, { send: 'sys go 1 297' }, '[HP=34]:sys go 1 297', ...landing],
          darkWorld()
        );
        expect(t.current.room.resolvedBy).toBe('coordinates');
        expect(at(t)).toEqual([1, 297]);
      });
    });
  });
});

describe('leaving the realm on purpose', () => {
  const inside = [
    'Welcome back, Vaelor!',
    '[HP=34]:',
    'Bank of Godfrey',
    'Also here: Soul.',
    'Obvious exits: north'
  ];

  it('stays in the realm on the request alone: the exit takes seconds and can be broken', () => {
    const t = play([...inside, 'You will exit after a period of silent meditation.', '[HP=34]:']);
    expect(t.current.phase).toBe('in-game');
    expect(t.current.room.name).toBe('Bank of Godfrey');
  });

  /*
   * The name goes too, which is where this differs from a closed socket.
   *
   * `leaveRealm` keeps who the character is on purpose — the tab and the
   * offline card have to show somebody, and the last stat sheet is still the
   * last true thing known. The **menu** carries no such guarantee: it is
   * exactly where a player rerolls or picks somebody else, and a character
   * renamed at that menu came back with every card still naming the one
   * before it.
   */
  it('leaves when the menu arrives after a request, forgetting who was there', () => {
    const t = play([
      ...inside,
      'You will exit after a period of silent meditation.',
      '[PARADIGM]:'
    ]);
    expect(t.current.phase).toBe('authenticating');
    expect(t.current.room.name).toBeNull();
    expect(t.current.name).toBeNull();
    expect(t.current.vitals.hp).toBeNull();
    // The realm is the one thing the menu prompt itself states.
    expect(t.current.realm).toBe('paradigm');
  });

  /*
   * What survives is the *record*, which is not about standing in the realm:
   * who else plays here is learned once and asked about precisely when they
   * are no longer in front of you. Everyone is marked offline — the listing
   * described a realm this character has left — and nobody is forgotten.
   */
  it('keeps what was learned about other people across the menu', () => {
    const t = play([
      '         Current Adventurers',
      '         ===================',
      '    Good Soul                  -  Kai Warrior of Mudengine S',
      '[HP=34]:',
      ...inside,
      'You will exit after a period of silent meditation.',
      '[PARADIGM]:'
    ]);
    expect(t.current.online).toEqual([]);
    expect(t.players['soul']).toBeDefined();
    expect(t.players['soul']?.online).toBe(false);
  });

  /*
   * `quit` is not the only way back to the menu, and the account layer's own
   * questions say where the character is without needing to be corroborated —
   * a room never prints one.
   */
  it('leaves on the character menu with nothing having asked to', () => {
    const t = play([...inside, 'Please select a character:']);
    expect(t.current.phase).toBe('authenticating');
    expect(t.current.name).toBeNull();
  });

  it('treats a menu echoed inside the game as an echo when nothing asked to leave', () => {
    const t = play([...inside, '[PARADIGM]:']);
    expect(t.current.phase).toBe('in-game');
  });

  it('forgets the request once the player breaks it', () => {
    const t = play([
      ...inside,
      'You will exit after a period of silent meditation.',
      { send: 'break' },
      '[PARADIGM]:'
    ]);
    expect(t.current.phase).toBe('in-game');
  });

  // Bearfather's wire, 2026-09-17: MajorMUD says the exit completed.
  it("leaves on MajorMUD's saved sentence even with the request unread", () => {
    const t = play([
      ...inside,
      'Your character has been saved. If you have any comments or suggestions, please',
      '[MAJORMUD]:'
    ]);
    expect(t.current.phase).toBe('authenticating');
  });

  // Bearfather's wire, 2026-09-17: a monster's blow ends the meditation.
  it('forgets the request once the realm interrupts it', () => {
    const t = play([
      ...inside,
      'You will exit after a period of silent meditation.',
      'Your meditation has been interrupted - you may not exit now!',
      '[HP=34]:',
      '[PARADIGM]:'
    ]);
    expect(t.current.phase).toBe('in-game');
  });
});

describe('training at the guild', () => {
  it('takes the level from the guild’s welcome, and forgets the old maxima', () => {
    const t = play(['[HP=34]:', 'Health:   34/34 [100%]', 'Welcome to level 2!']);
    expect(t.current.progress.level).toBe(2);
    // The stat sheet that said 34 was read at level 1; 165% health followed.
    expect(t.current.vitals.hpMax).toBeNull();
  });
});

describe('the session clock', () => {
  it('starts at the first status line and does not restart at the second', () => {
    const tracker = play(['[HP=31]: ', '[HP=30]: ']);
    // play() stamps lines at 1_700_000_000_000 + seq.
    expect(tracker.current.progress.realmEnteredAt).toBe(1_700_000_000_001);
  });
});

/*
 * Captured live 2026-08-29: `buy flask` → 980 copper, `sell flask` → 275. Both
 * lines state an exact figure in the unit `Wealth:` is normalised into, and the
 * item already moved between the pack and the shop — the money did not, so a
 * shop trip left the purse describing the character as it was before it.
 */
describe('a figure the server quoted moves the purse', () => {
  /*
   * `Wealth:` is a qualifier *inside* the inventory batch, not a line of its
   * own, so the purse is seeded the way the wire seeds it — with a listing.
   */
  const listing = (wealth: number): string[] => [
    'You are carrying crystal flask',
    'You have no keys.',
    `Wealth: ${wealth} copper farthings`,
    'Encumbrance: 885/4800 - Light [18%]',
    '[HP=334/KAI=27]:'
  ];
  const purse = (steps: string[], wealth = 103_056): number | null =>
    play([...listing(wealth), ...steps]).current.inventory.wealth;

  it('takes what a purchase cost', () => {
    expect(purse(['You just bought crystal flask for 980 copper farthings.'])).toBe(102_076);
  });

  it('adds what a sale paid', () => {
    expect(purse(['You sold crystal flask for 275 copper farthings.'])).toBe(103_331);
  });

  /*
   * Adding to an unknown purse would claim the transaction was the whole of
   * it — the refusal the coin pick-up already makes, for the same reason.
   */
  it('leaves an unread purse unread', () => {
    const tracker = play(['You just bought crystal flask for 980 copper farthings.']);
    expect(tracker.current.inventory.wealth).toBeNull();
  });

  /*
   * A sale against a stale total must never produce a negative purse: there is
   * no number a readout could mean by one.
   */
  it('floors at nothing rather than going negative', () => {
    expect(purse(['You just bought crystal flask for 980 copper farthings.'], 100)).toBe(0);
  });

  /*
   * A level is bought too, and this was the last way money left the purse that
   * nothing moved. Both figures are the reported ones
   * (`logs/2026-09-04_20-39-52_festus`): two trains in the Paladin guild, 1000
   * then 1200, against a `Wealth:` that fell from 192600 to 190400 — and the
   * Deposit All button spent the whole walk back to Godfrey naming the number
   * before them.
   */
  it('takes what a level cost', () => {
    expect(
      purse(
        [
          'You hand over 1000 copper farthings to train to the next level!',
          'Welcome to level 7!',
          'You hand over 1200 copper farthings to train to the next level!',
          'Welcome to level 8!'
        ],
        192_600
      )
    ).toBe(190_400);
  });

  /*
   * MajorMUD names the coins (todo 745). Wire, bearfather,
   * `logs/2026-09-17_23-22-47_soul:433`: `Wealth:` fell from 33800 to 33750
   * across the first, and `2026-09-18_12-05-09_soul:18909` paid in two
   * denominations. Read as `parseInt`, the first cost 5 copper.
   */
  it('takes a price said in coin words up the ladder', () => {
    expect(
      purse(['You hand over 5 silver nobles and you receive training to attain level 2.'], 33_800)
    ).toBe(33_750);
    expect(
      purse(
        ['You hand over 1 gold crown, 5 silver nobles and you receive training to attain level 4.'],
        33_800
      )
    ).toBe(33_650);
    expect(
      purse(['You hand over nothing and you receive training to attain level 11.'], 33_800)
    ).toBe(33_800);
  });

  /*
   * MajorMUD quotes a purchase in any coin (todo 815): bearfather,
   * `logs/2026-09-17_16-16-56_soul:1027,1213`. Unread, the pack and the purse
   * both stayed as they were.
   */
  it('takes a purchase quoted in any coin up the ladder', () => {
    expect(purse(['You just bought silk robe for 30 gold crowns.'], 33_800)).toBe(30_800);
    expect(purse(['You just bought bone charm for 1 platinum piece.'], 33_800)).toBe(23_800);
    expect(purse(['You just bought bone charm for 3 bronze bits.'], 33_800)).toBeNull();
  });

  /* majormud, 2026-11-02: a price that is not whole coins of one kind is a list of them. */
  it('takes a purchase quoted in more than one coin', () => {
    expect(purse(['You just bought brass lamp for 4 gold crowns, 2 silver nobles.'], 33_800)).toBe(
      33_380
    );
  });

  /* A coin this client cannot read: money went, so the purse is unknown, never a guess. */
  it('makes the purse unknown when the price is in a coin it cannot read', () => {
    expect(
      purse(['You hand over 3 bronze bits and you receive training to attain level 2.'], 33_800)
    ).toBeNull();
  });

  /* Unknown is not rich here either — the same refusal a purchase makes. */
  it('leaves an unread purse unread across a level', () => {
    const tracker = play(['You hand over 1000 copper farthings to train to the next level!']);
    expect(tracker.current.inventory.wealth).toBeNull();
  });
});

/*
 * A command the realm threw away — todo 02, reported 2026-09-06.
 *
 * `ActionFigure.CheckConfusion` runs at the top of `Player.HandleCommand` and
 * `return`s on a hit, so `You fumble in confusion!` means whatever was sent did
 * not run: not a failed move, not a missed swing, not a fizzled cast. No room
 * is coming for it, and the expectation it queued has to go with it — the same
 * fact `command-not-understood` carries, in a sentence that names nothing.
 */
describe('a command confusion threw away', () => {
  it('drops the move it queued, so the next room answers the right one', () => {
    const tracker = play([
      '[HP=134/MA=24]:',
      'Rocky Trail',
      'Obvious exits: north, east',
      { send: 'e' }
    ]);
    expect(tracker.pendingMoves).toBe(1);

    tracker.noteFumbled('e');
    expect(tracker.pendingMoves).toBe(0);
  });

  /*
   * Matched on the text, not consumed blindly: most commands queue nothing at
   * all, and shifting for one of those would take the answer a real move is
   * still waiting for.
   */
  it('leaves a move alone when the fumbled command was something else', () => {
    const tracker = play(['[HP=134/MA=24]:', 'Rocky Trail', 'Obvious exits: east', { send: 'e' }]);
    tracker.noteFumbled('st');
    expect(tracker.pendingMoves).toBe(1);
  });

  /* A bare prompt names nothing, so nobody can say what was fumbled. */
  it('consumes nothing when the status line echoed no command', () => {
    const tracker = play(['[HP=134/MA=24]:', 'Rocky Trail', 'Obvious exits: east', { send: 'e' }]);
    tracker.noteFumbled(null);
    expect(tracker.pendingMoves).toBe(1);
  });
});

/*
 * The prompt is read by the matcher built from what `pro` said it is, and by
 * the tolerant pattern until `pro` has said, or where what it said cannot be
 * built from. The prompts are the two families' renderings of the client's own
 * template (2026-09-09); the `pro` row is GreaterMUD's, spacing and all.
 */
describe('the status line pro reports', () => {
  const REPORT = 'Statusline:          [HP=%h/%H,MA=%m/%M,Exp=%x,Need=%X,Wealth=%c%r]:';

  it('reads a prompt exactly once pro has said what it is', () => {
    const tracker = play([
      '[HP=156/156,MA=11/28,Exp=1386670,Need=14402,Wealth=0 ]:',
      REPORT,
      '[HP=150/156,MA=11/28,Exp=1386670,Need=14402,Wealth=25 (Meditating) ]:'
    ]);
    const { statline, vitals, progress, inventory } = tracker.current;
    expect(statline).toEqual({
      reported: '[HP=%h/%H,MA=%m/%M,Exp=%x,Need=%X,Wealth=%c%r]:',
      exact: true,
      exp: 1386670,
      expBehind: null
    });
    expect(vitals).toMatchObject({
      hp: 150,
      hpMax: 156,
      mana: 11,
      manaMax: 28,
      meditating: true,
      resting: false
    });
    expect(progress.exp).toBe(1386670);
    expect(progress.expNeeded).toBe(14402);
    expect(inventory.wealth).toBe(25);
    expect(tracker.takeStatlineRequest()).toBe(false);
  });

  /*
   * Soul on themajorbbs (MajorMUD Plus), 2026-11-10, off the wire: the quest
   * reward reached `exp` and never the prompt's `%x`, so each prompt put the
   * experience back 750,000 and the client asked whether Soul was still the
   * same character.
   */
  describe('a prompt whose Exp= is behind what exp states', () => {
    const BEFORE = '[HP=142/178,MA=6/36,Exp=1711951,Need=361744,Wealth=2821300]:';
    const AFTER = '[HP=166/178,MA=22/36,Exp=1713069,Need=360626,Wealth=2821300]:';
    const STATED = 'Exp: 2463069 Level: 15 Exp needed for next level: 0 (2073695) [118%]';

    it('keeps the figure exp stated, and corrects each prompt after it by the difference', () => {
      const tracker = play([
        BEFORE,
        '<For clensing the altar, you gain 750,000 experience points!>',
        AFTER,
        STATED,
        AFTER
      ]);
      expect(tracker.current.statline).toMatchObject({ exp: 1713069, expBehind: 750000 });
      expect(tracker.current.progress).toMatchObject({ exp: 2463069, expNeeded: 0 });
    });

    it('keeps the difference through a kill and a second statement', () => {
      const tracker = play([
        AFTER,
        STATED,
        'You gain 800 experience.',
        'Exp: 2463869 Level: 15 Exp needed for next level: 0 (2073695) [118%]',
        '[HP=166/178,MA=22/36,Exp=1713869,Need=359826,Wealth=2821300]:'
      ]);
      expect(tracker.current.statline.expBehind).toBe(750000);
      expect(tracker.current.progress.exp).toBe(2463869);
    });

    it('finds no difference where the prompt and exp agree', () => {
      const tracker = play([
        '[HP=154/178,MA=34/36,Exp=1710899,Need=362796,Wealth=2821300]:',
        'Exp: 1710899 Level: 15 Exp needed for next level: 362796 (2073695) [82%]',
        '[HP=154/178,MA=34/36,Exp=1710899,Need=362796,Wealth=2821300]:'
      ]);
      expect(tracker.current.statline.expBehind).toBe(0);
      expect(tracker.current.progress).toMatchObject({ exp: 1710899, expNeeded: 362796 });
    });

    it('checks nothing against a prompt that carries no Exp=', () => {
      const tracker = play(['[HP=142/MA=6]:', STATED, '[HP=142/MA=6]:']);
      expect(tracker.current.statline).toMatchObject({ exp: null, expBehind: null });
      expect(tracker.current.progress.exp).toBe(2463069);
    });

    it('leaves the prompt unchecked again on entering the realm after leaving it', () => {
      const tracker = play([AFTER, STATED, AFTER, 'Please select a character:', AFTER]);
      expect(tracker.current.statline).toMatchObject({ exp: 1713069, expBehind: null });
      expect(tracker.current.progress.exp).toBe(1713069);
    });
  });

  it('forgets what pro said at the character menu, as the card does', () => {
    const tracker = play([
      '[HP=156/156,MA=11/28,Exp=1386670,Need=14402,Wealth=0 ]:',
      REPORT,
      '[HP=150/156,MA=11/28,Exp=1386670,Need=14402,Wealth=25 ]:',
      'Please select a character:',
      '[HP=40/40,MA=7/8,Exp=0,Need=2500,Wealth=0 ]:'
    ]);
    expect(tracker.current.statline).toMatchObject({ reported: null, exact: null });
  });

  it('reads the same figures by the tolerant pattern before pro has said', () => {
    const tracker = play(['[HP=40/40,MA=7/8,Exp=0,Need=2500,Wealth=0]:']);
    expect(tracker.current.statline).toMatchObject({ reported: null, exact: null });
    expect(tracker.current.vitals).toMatchObject({ hp: 40, hpMax: 40, mana: 7, manaMax: 8 });
    expect(tracker.current.progress.expNeeded).toBe(2500);
    expect(tracker.takeStatlineRequest()).toBe(false);
  });

  it('falls back to the tolerant pattern when a prompt stops fitting, and asks pro once', () => {
    const tracker = play([
      REPORT,
      '[HP=156/156,MA=11/28,Exp=1,Need=2,Wealth=0 ]:',
      '[HP=140/MA=11]:',
      '[HP=130/MA=11]:'
    ]);
    expect(tracker.current.statline.exact).toBe(false);
    // Read loosely: the figure moved, and the maximum the last exact prompt stated is kept.
    expect(tracker.current.vitals.hp).toBe(130);
    expect(tracker.current.vitals.hpMax).toBe(156);
    expect(tracker.takeStatlineRequest()).toBe(true);
    expect(tracker.takeStatlineRequest()).toBe(false);
  });

  it('reads full by the tolerant pattern, with nothing for a prompt to agree with', () => {
    const tracker = play(['Statusline:          full', '[HP=134/MA=24]:']);
    expect(tracker.current.statline).toMatchObject({ reported: 'full', exact: null });
    expect(tracker.current.vitals.hp).toBe(134);
  });

  it('states the next level from a prompt carrying both the experience and what is owed', () => {
    const tracker = play([
      '[HP=10/MA=0]:',
      'Welcome to level 3!',
      '[HP=10/10,MA=0/0,Exp=100,Need=900,Wealth=0 ]:'
    ]);
    expect(tracker.current.progress.expTable?.rows).toContainEqual({
      level: 4,
      experience: 1000,
      source: 'realm'
    });
  });

  it('owes nothing on a negative Need, which the realm prints once the level is affordable', () => {
    const tracker = play([REPORT, '[HP=10/10,MA=0/0,Exp=100,Need=-40,Wealth=0 ]:']);
    expect(tracker.current.progress.expNeeded).toBe(0);
    expect(tracker.current.statline.exact).toBe(true);
  });

  it('owes nothing on a negative Need before pro has described the prompt', () => {
    const tracker = play([
      '[HP=10/10,MA=0/0,Exp=60,Need=40,Wealth=0 ]:',
      '[HP=10/10,MA=0/0,Exp=100,Need=-40,Wealth=0 ]:'
    ]);
    expect(tracker.current.progress.expNeeded).toBe(0);
    expect(tracker.current.statline.exact).toBeNull();
  });

  it('states nothing from Need=0, which is the realm saying the next level is affordable', () => {
    const tracker = play([
      '[HP=10/MA=0]:',
      'Welcome to level 3!',
      '[HP=10/10,MA=0/0,Exp=100,Need=0,Wealth=0 ]:'
    ]);
    expect(tracker.current.progress.expTable?.rows.find((row) => row.level === 4)).toBeUndefined();
  });
});

/*
 * Yang on stock MajorMUD, OCI, 2026-12-02 19:28:59: the login script answered
 * `[MAJORMUD]:` with `E` inside the line that read the prompt, before the
 * tracker had applied it, so the phase was still `unknown` and the `E` was
 * kept as a step east. The room after it, north of the remembered dead end,
 * then fitted no step and was left as one of 33 namesakes.
 */
describe('a login answer sent before its menu prompt is applied', () => {
  it('is kept as a step when nothing says it answers a menu, and as none when the send does', () => {
    const typed = new CharacterTracker();
    expect(typed.observeCommand('E')).toBe(true);
    expect(typed.pendingMoves).toBe(1);

    const answered = new CharacterTracker();
    expect(answered.observeCommand('E', Date.now(), true)).toBe(false);
    expect(answered.pendingMoves).toBe(0);
  });
});

import { coinReader, type CoinNames } from '../../../shared/coins';
import { describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';

import { WorldGraph } from '../../world/WorldGraph';
import type { FightRecord, FightSink } from '../../../shared/fights';
import type { Stash } from '../../../shared/stash';
import type { Corpses } from '../../../shared/corpses';
import type { DeathPiles } from '../../../shared/deathPile';
import { CharacterTracker } from '../CharacterTracker';
import { Belongings } from '../../session/Belongings';
import { parseExit } from '../room';
import { Classifier } from '../Classifier';
import { actsOf, applyAct, readLine } from '../lineActs';
import type { StreamLine } from '../../../shared/types';
import { partyMember, type AbilitySums, type PartyMember } from '../../../shared/character';
import {
  learn,
  learnSlot,
  loreMaximum,
  NO_LORE,
  type MobLore,
  type MobLoreEntry,
  type SlotLoreEntry
} from '../../../shared/lore';
import type { Discovery } from '../../../shared/memory';
import type { RoomOccupant } from '../../../shared/character';
import type { ShippedSentences } from '../../../shared/sentences';
import { ActionBook, parseActionsCsv } from '../../../shared/actions';
import { DeathBook, parseDeathMessagesCsv } from '../../../shared/death-messages';
import { NO_MESSAGES } from '../../../shared/messages';
import type { PlayerFacts, RealmPlayers } from '../../../shared/players';
import {
  NO_BELONGINGS,
  type BelongingsSink,
  type KeptRoom,
  type StatsRecord
} from '../../../shared/belongings';
import {
  effectKey,
  SpellMessageBook,
  spellLoreOf,
  type EffectLedger,
  type LearnedEffect,
  type SpellLore,
  type SpellMessageKind
} from '../../../shared/spell-messages';
import { DEFAULT_INTERNAL } from '../../../shared/internal';
import { NO_TALLY, swings, type CombatTally } from '../../../shared/tally';
import { pastimeOf } from '../tally';
import { statedNow } from '../../../shared/stated';

const TUNING = DEFAULT_INTERNAL.tuning;

/**
 * Feeds plain lines through the real classifier into the tracker.
 *
 * A string is a line the server sent; `{ send }` is a command the client sent,
 * which is how the tracker learns a direction was attempted. Both go through
 * the real classifier, because what a line *is* depends on the command before
 * it.
 */
/** A line, a command this character typed, or a pause in the stream. */
type Step = string | { send: string } | { wait: number };

/**
 * The names off a room's occupant list.
 *
 * Most of these assertions are about *who is in the room*, which is still a
 * list of names; what each one turned out to be is asserted where the
 * classification itself is tested.
 */
function names(occupants: readonly RoomOccupant[]): string[] {
  return occupants.map((who) => who.name);
}

/**
 * The server's own tables, three rows of each: the emote and the two death
 * sentences that were on the live wire on 2026-09-12, one of them shared by
 * two monsters (`death-messages.csv`).
 */
function shipped(): ShippedSentences {
  return {
    actions: ActionBook.fromRows(
      parseActionsCsv(
        [
          'action,single_to_user,single_to_room,user_to_user,user_to_other_user,monster_to_room',
          'giggle,You giggle loudly!,%s giggles loudly!,You giggle at %s!,%s giggles loudly at you!,%s giggles loudly at %s!',
          'wink,You wink.,%s winks.,You wink at %s!,%s winks at you!,%s winks at %s!'
        ].join('\n')
      )
    ),
    deaths: DeathBook.fromRows(
      parseDeathMessagesCsv(
        [
          'mob_id,mob_name,death_msg_id,sentence',
          '6,orc rogue,39,The orc rogue collapses with a grunt.',
          '404,kobold,1515,The kobold falls to the ground with a shriek!',
          '17,wild dog,8352,"The dog yelps loudly, and dies."',
          '18,mangy dog,8352,"The dog yelps loudly, and dies."',
          '797,rogue,2738,"The thief spews up blood before dying, his cold eyes fixed on you."'
        ].join('\n')
      )
    ),
    messages: NO_MESSAGES
  };
}

function play(
  steps: Step[],
  world?: WorldGraph,
  lore?: MobLore,
  fights?: FightSink,
  players?: RealmPlayers,
  spellLore?: SpellLore,
  sentences?: ShippedSentences
): CharacterTracker {
  const tracker = new CharacterTracker(world, lore, undefined, fights, players, spellLore);
  /*
   * Wired the way `SessionManager` wires it, and that matters here rather than
   * being ceremony: a combat line carries the monster's name inside a run of
   * realm-supplied words, and only the room and the realm's monster table can
   * say where it ends. A classifier built without them classifies the line and
   * names nothing, which is not what the client does.
   */
  const classifier = new Classifier(
    {
      present: () => tracker.current.room.occupants.map((who) => who.name),
      mob: (name) => world?.mob(name)
    },
    spellLore ? (text) => spellLore.match(text) : undefined,
    // And how this realm's monsters die: the lore the tracker learns into
    // beside the shipped table, exactly as `SessionManager` joins them.
    (text) => {
      const learned = lore?.deathOf?.(text) ?? [];
      const shipped = sentences?.deaths.mobsOf(text) ?? [];
      return learned.length === 0 ? shipped : [...new Set([...learned, ...shipped])];
    },
    // And the realm's emotes, where a test ships them.
    sentences ? (text) => sentences.actions.match(text) : undefined
  );
  let seq = 0;
  // Lines are a millisecond apart unless a step says otherwise, so a test
  // about what happens *later* says how much later.
  let clock = 0;
  for (const step of steps) {
    if (typeof step !== 'string') {
      if ('wait' in step) {
        clock += step.wait;
        continue;
      }
      // On the lines' own clock, so a `wait` ages a command as it ages a line.
      tracker.observeCommand(step.send, 1_700_000_000_000 + seq + clock);
      classifier.observeCommand(step.send);
      continue;
    }
    const plain = step;
    seq += 1;
    const line: StreamLine = {
      seq,
      at: 1_700_000_000_000 + seq + clock,
      text: plain,
      plain,
      terminator: 'newline'
    };
    // The client's own sequence: the line, its listing, its tails, `collecting`.
    for (const act of actsOf(readLine(classifier, line))) applyAct(tracker, act);
  }
  return tracker;
}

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
});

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
      v: 32,
      source: 'test',
      rooms: 2,
      generatedAt: 'x',
      mobs: [
        {
          n: 'gnoll scout',
          hp: 100,
          hi: 830,
          i: [224, 2204],
          // The fold: the worst disposition of the two, marked uncertain
          // because they disagree, and the high end of the health.
          d: 'h',
          x: 1,
          rw: [
            { hp: 100, d: 'p' },
            { hp: 830, d: 'h' }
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
   * The user, 2026-11-30: a gravestone on every corpse, until the character
   * walks back into its room.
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

    it('takes a corpse off once the character walks into its room, and only that one', () => {
      const before = play([...diedIn(2150), ...diedIn(2151)]);
      expect(rooms(before)).toHaveLength(2);
      const after = play([...diedIn(2150), ...diedIn(2151), ...room, 'Location: 1,2150']);
      expect(rooms(after)).toEqual(['1/2151']);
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

/*
 * These use the real realm data. Which room you are in is entirely a question
 * of how ambiguous real names are, and a hand-made world of three rooms cannot
 * express a city with four streets called "Guild Street".
 */
const realmFile = path.resolve('resources/world/paradigm.jsonl.gz');
const realm = fs.existsSync(realmFile) ? WorldGraph.load(realmFile) : null;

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
 * The `who` listing was parsed three phases ago and nothing ever read more than
 * the names — which is the wrong half. On a PvP realm the fact that matters
 * about somebody is what the realm thinks of them, and the listing states it.
 *
 * The lines here are verbatim from `npm run probe:who` against gmud-tgs:2427.
 */
describe('who else is in the realm', () => {
  const listing = (...rows: string[]): CharacterTracker =>
    play([
      '[HP=33]:',
      '         Current Adventurers',
      '         ===================',
      ...rows,
      '[HP=33]:'
    ]);

  it('keeps the whole row, not only the name', () => {
    const tracker = listing('         Vaelor                -  Apprentice S');
    expect(tracker.current.online).toHaveLength(1);
    expect(tracker.current.online[0]).toMatchObject({
      name: 'Vaelor',
      title: 'Apprentice',
      flags: 'S',
      provisional: false
    });
  });

  it('reads the alignment column, which is the PvP-relevant one', () => {
    const tracker = listing('         Outlaw   Grimjaw     -  Apprentice');
    expect(tracker.current.online[0]?.alignment).toBe('Outlaw');
  });

  /* The server prints nothing for the Neutral band (`GetAlignmentTitle` with
     `inTechnical = false`). Rows verbatim from captures/076's `sc`. */
  it('reads a blank alignment column as Neutral', () => {
    const tracker = listing(
      '         Assad IbnAbbas            -  Menace',
      '    Good CARLOS DANGER             -  Lyricist  of EyeExploredDora',
      '   FIEND Nordyr TrampledUnderFoot  -  Scout  of EyeExploredDora',
      '         Xero I                    x  Magebane'
    );
    expect(tracker.current.online.map((entry) => [entry.name, entry.alignment])).toEqual([
      ['Assad', 'Neutral'],
      ['CARLOS', 'Good'],
      ['Nordyr', 'FIEND'],
      ['Xero', 'Neutral']
    ]);
  });

  it('never presents a word the realm does not print as a standing', () => {
    const tracker = listing('         Sideways Grimjaw      -  Apprentice');
    // `Sideways` is not an alignment, so the row reads it as a name with a
    // surname and a blank column.
    expect(tracker.current.online[0]).toMatchObject({ name: 'Sideways', alignment: 'Neutral' });
  });

  /* A listing is authoritative: somebody absent from it has left. */
  it('replaces the roster rather than merging into it', () => {
    const tracker = listing(
      '         Vaelor                -  Apprentice',
      '         Yang                  -  Apprentice'
    );
    expect(tracker.current.online.map((entry) => entry.name)).toEqual(['Vaelor', 'Yang']);
  });
});

/*
 * Presence between listings, for free.
 *
 * A `who` costs a command from the budget walking and fighting spend from, so
 * re-asking to stay current is the expensive way to learn what the server is
 * already announcing.
 */
describe('keeping the roster true without asking', () => {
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

  it('adds somebody who walks in', () => {
    const { tracker, feed } = feeder();
    feed('[HP=33]:');
    feed('Grimjaw just entered the Realm.');
    expect(tracker.current.online.map((entry) => entry.name)).toEqual(['Grimjaw']);
  });

  /* An arrival is a name and nothing else. Saying more would be inventing it. */
  it('marks them provisional, with no alignment invented for them', () => {
    const { tracker, feed } = feeder();
    feed('[HP=33]:');
    feed('Grimjaw just entered the Realm.');
    expect(tracker.current.online[0]).toMatchObject({ alignment: null, provisional: true });
  });

  it('removes somebody who leaves, and somebody who drops', () => {
    const { tracker, feed } = feeder();
    feed('[HP=33]:');
    feed('Grimjaw just entered the Realm.');
    feed('Yang just entered the Realm.');
    feed('Grimjaw just left the Realm.');
    expect(tracker.current.online.map((entry) => entry.name)).toEqual(['Yang']);
    feed('Yang just disconnected!!!');
    expect(tracker.current.online).toEqual([]);
  });

  // captures/091:59: MajorMUD's other word for a dropped line, 36 times in captures/.
  it('removes somebody who hung up, from the realm and the room', () => {
    const { tracker, feed } = feeder();
    feed('[HP=85]:');
    feed('Slimy Sewer Tunnel');
    feed('Also here: Gambit, Eminence.');
    feed('Obvious exits: south, east');
    feed('Gambit just entered the Realm.');
    feed('Gambit just hung up!!!');
    expect(tracker.current.online).toEqual([]);
    expect(tracker.current.room.occupants.map((who) => who.name)).toEqual(['Eminence']);
  });

  it('does not list the same person twice', () => {
    const { tracker, feed } = feeder();
    feed('[HP=33]:');
    feed('Grimjaw just entered the Realm.');
    feed('Grimjaw just entered the Realm.');
    expect(tracker.current.online).toHaveLength(1);
  });

  /* A listing confirms what an arrival could only name. */
  it('a later listing fills in what the arrival could not say', () => {
    const { tracker, feed } = feeder();
    feed('[HP=33]:');
    feed('Grimjaw just entered the Realm.');
    expect(tracker.current.online[0]?.provisional).toBe(true);
    feed('         Current Adventurers');
    feed('         ===================');
    feed('         Outlaw   Grimjaw     -  Apprentice');
    feed('[HP=33]:');
    expect(tracker.current.online[0]).toMatchObject({
      alignment: 'Outlaw',
      provisional: false
    });
  });

  it('empties the roster when the character leaves the realm', () => {
    const { tracker, feed } = feeder();
    feed('[HP=33]:');
    feed('Grimjaw just entered the Realm.');
    tracker.leaveRealm();
    expect(tracker.current.online).toEqual([]);
  });
});

/*
 * `inCombat` was a boolean, which answers "am I fighting" and nothing else.
 * Every decision worth automating needs the other half: what, and what is
 * hitting me. Assembled from blocks the classifier already produces — nothing
 * new is asked of the server and no pattern is guessed at.
 */
describe('the fight this character is in', () => {
  /*
   * A realm that names the two monsters these tests fight.
   *
   * Needed rather than decorative: a monster's attack text is realm data, so
   * `The orc rogue slashes you for 5 damage!` is one run of words with nothing
   * in the grammar to say where the name stops. Either the room or the realm's
   * table has to say, and a fight that starts before a room block has arrived
   * only has the table.
   */
  function combatWorld(): WorldGraph {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-combat-'));
    const file = path.join(dir, 'rooms.jsonl.gz');
    const header = JSON.stringify({
      v: 5,
      source: 'test',
      rooms: 0,
      generatedAt: 'x',
      mobs: [
        { n: 'orc rogue', hp: 30, d: 'h' },
        { n: 'cave rat', hp: 10, d: 'h' },
        { n: 'giant rat', hp: 12, d: 'h' },
        { n: 'orc shaman', hp: 40, d: 'h' }
      ]
    });
    fs.writeFileSync(file, zlib.gzipSync(header + '\n'));
    const graph = WorldGraph.load(file);
    fs.rmSync(dir, { recursive: true, force: true });
    return graph;
  }

  const fighting = (...lines: string[]): CharacterTracker =>
    play(
      ['[HP=98/MA=50]:', 'Name: Vaelor    Lives/CP: 3/12', '*Combat Engaged*', ...lines],
      combatWorld()
    );

  /*
   * themajorbbs wire, 2026-12-10: `The tortured spirit touches Yang with a
   * ghostly hand for 6 damage!` in a room whose last listing was `Also here:
   * Yang.` The spirit came unannounced, so the hit is the only word of it.
   */
  it('puts a monster that hits a party member in the room, and files the threat', () => {
    const tracker = play(
      [
        '[HP=98]:',
        { send: 'party' },
        'The following people are in your travel party:',
        '  Vaelor                        (Warrior)             [H:100%]  - Frontrank',
        '  Soul                          (Paladin)    [M:100%] [H:100%]  - Backrank',
        '[HP=98]:',
        'Town Square',
        'Also here: Soul.',
        'Obvious exits: north',
        'The giant rat bites Soul with its teeth for 4 damage!'
      ],
      combatWorld()
    );
    expect(tracker.current.room.occupants).toContainEqual(
      expect.objectContaining({ name: 'giant rat', kind: 'mob' })
    );
    expect(tracker.current.party.threatened['Soul']?.target).toBe('giant rat');
    // Somebody else's fight: this character's target and attackers are untouched.
    expect(tracker.current.combat.target).toBeNull();
    expect(tracker.current.combat.attackers).toEqual([]);
  });

  it('puts no player in the room off a blow that lands on a monster', () => {
    const tracker = play(
      ['[HP=98]:', 'Town Square', 'Obvious exits: north', 'Rend chops giant rat for 9 damage!'],
      combatWorld()
    );
    expect(names(tracker.current.room.occupants)).not.toContain('Rend');
  });

  it('knows a fight is on, in the server’s own words', () => {
    expect(fighting().current.combat.engaged).toBe(true);
    expect(fighting().current.inCombat).toBe(true);
  });

  it('learns what it is fighting when it swings', () => {
    const tracker = fighting('You slash the orc rogue for 12 damage!');
    expect(tracker.current.combat.target).toBe('orc rogue');
  });

  /*
   * Being attacked says what is fighting *you*, which is a different question.
   * A rule that swings at `{target}` must not be handed the name of something
   * that merely hit you while you were fighting something else.
   */
  it('does not call something a target just because it hit you', () => {
    const tracker = fighting('The orc rogue slashes you for 5 damage!');
    expect(tracker.current.combat.target).toBeNull();
    expect(tracker.current.combat.attackers).toEqual(['orc rogue']);
  });

  it('counts a miss as an attacker too, because it is still fighting you', () => {
    expect(fighting('The orc rogue swings at you.').current.combat.attackers).toEqual([
      'orc rogue'
    ]);
  });

  /*
   * `*Combat Engaged*` names nothing, so the attack command it answers is the
   * only record of what was attacked — and it is the earliest the client can
   * know its target. Waiting for the first damage line left `{target}` empty
   * for the round in between, which is exactly when a round verb wants it.
   */
  it('binds the target from the attack command the engagement answers', () => {
    const tracker = play(['[HP=98]:', { send: 'pu orc rogue' }, '*Combat Engaged*'], combatWorld());
    expect(tracker.current.combat.target).toBe('orc rogue');
    expect(tracker.current.inCombat).toBe(true);
  });

  it('resolves a typed prefix to the occupant it reaches, as the server does', () => {
    const tracker = play(
      [
        '[HP=98]:',
        'Also here: giant rat.',
        'Obvious exits: north',
        { send: 'a giant' },
        '*Combat Engaged*'
      ],
      combatWorld()
    );
    expect(tracker.current.combat.target).toBe('giant rat');
  });

  it('resolves a typed base name to the modified occupant, as the server does', () => {
    // Measured live: `pu giant rat` engages a room's `small giant rat` — the
    // server's name-modifier system answers to the base name. Binding the
    // typed text would record a target no occupant matches, which reads as
    // "not fighting" while the server disagrees.
    const tracker = play(
      [
        '[HP=98]:',
        'Also here: small giant rat.',
        'Obvious exits: north',
        { send: 'pu giant rat' },
        '*Combat Engaged*'
      ],
      combatWorld()
    );
    expect(tracker.current.combat.target).toBe('small giant rat');
  });

  it('ends the fight on a spell with no effect on the monster', () => {
    // `InitiateSpell` answers it with `BreakCombat(false)`: the attack ends and no Off is printed.
    const engaged = ['[HP=98]:', { send: 'pu orc rogue' }, '*Combat Engaged*'] as const;
    expect(play([...engaged], combatWorld()).current.combat.target).toBe('orc rogue');
    const tracker = play([...engaged, 'Your spell has no effect on orc rogue.'], combatWorld());
    expect(tracker.current.inCombat).toBe(false);
    expect(tracker.current.combat.target).toBeNull();
  });

  it('binds through the Off half of a disengage/engage pair', () => {
    // Re-attacking makes the server answer one command with `*Combat Off*`
    // then `*Combat Engaged*`. Consuming the slot on the Off left the Engaged
    // nothing to bind, the client believed it had no target, and it re-asked
    // on the next state change — the loop captured live on 2026-08-26.
    const tracker = play(
      ['[HP=98]:', { send: 'pu orc rogue' }, '*Combat Off*', '*Combat Engaged*'],
      combatWorld()
    );
    expect(tracker.current.combat.target).toBe('orc rogue');
  });

  it('keeps the binding across a command that cannot engage', () => {
    // The server answers in order and a look is never engaged, so the
    // engagement behind it is still the attack's (`AttackCommand.cs:405`).
    const tracker = play(
      ['[HP=98]:', { send: 'pu orc rogue' }, { send: 'l' }, '*Combat Engaged*'],
      combatWorld()
    );
    expect(tracker.current.combat.target).toBe('orc rogue');
  });

  it('forgets an attack nothing answered in time', () => {
    // A stale attack must not bind the engagement a later command causes.
    const tracker = play(
      [
        '[HP=98]:',
        { send: 'pu orc rogue' },
        { wait: TUNING.parse.engageBindMs + 1 },
        '*Combat Engaged*'
      ],
      combatWorld()
    );
    expect(tracker.current.combat.target).toBeNull();
    expect(tracker.current.inCombat).toBe(true);
  });

  /*
   * Two attacks out before either was answered, verbatim from orohost
   * (`2026-08-26_23-03-07_main.mudcap.jsonl`, t=68194..68327). The server's
   * echo says which command each pair answers, and it is the order they went
   * out; one slot bound the first engagement to the second attack and the
   * second to nothing, so the client stood in the rat's fight with no target.
   */
  describe('two attacks owed at once, orohost 2026-08-26', () => {
    const opening: Step[] = [
      '[HP=62/KAI=4]:',
      'Newhaven, Arena',
      'Also here: Soul, large giant rat, small filthbug.',
      'Obvious exits: closed door north, up, down',
      '[HP=62/KAI=4]:',
      'The small filthbug swipes at you with its claws!',
      { send: 'pu small filthbug' },
      '[HP=62/KAI=4]:',
      { send: 'pu large giant rat' },
      'You punch large giant rat for 8 damage!',
      '[HP=62/KAI=4]:',
      'You punch large giant rat for 2 damage!',
      '[HP=62/KAI=4]:pu small filthbug',
      '*Combat Off*',
      '[HP=62/KAI=4]:',
      '*Combat Engaged*'
    ];

    it('binds the first engagement to the first attack', () => {
      expect(play(opening, combatWorld()).current.combat.target).toBe('small filthbug');
    });

    it('binds the second engagement to the second attack', () => {
      const tracker = play(
        [
          ...opening,
          '[HP=62/KAI=4]:pu large giant rat',
          '*Combat Off*',
          '[HP=62/KAI=4]:',
          '*Combat Engaged*'
        ],
        combatWorld()
      );
      expect(tracker.current.combat.target).toBe('large giant rat');
    });
  });

  /*
   * A cast at a listed monster engages it as `a` does, and the server answers
   * a combat spell cast into a fight with `*Combat Off*` and `*Combat
   * Engaged*` (todo 816). Verbatim from orohost
   * (`2026-09-01_14-26-16_vaelor2.mudcap.jsonl`, t=68554–70423): the target
   * used to wait a round for `You cast harm at tall kobold thief`.
   */
  describe('a cast at a monster owes an engagement', () => {
    function castWorld(): WorldGraph {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-cast-'));
      const file = path.join(dir, 'rooms.jsonl.gz');
      const header = JSON.stringify({
        v: 5,
        source: 'test',
        rooms: 0,
        generatedAt: 'x',
        mobs: [{ n: 'tall kobold thief', hp: 20, d: 'h' }],
        spells: [
          { id: 1, n: 'harm', level: 1, mana: 1, tg: 8 },
          { id: 2, n: 'minor healing', short: 'mihe', level: 1, mana: 2, tg: 3 }
        ]
      });
      fs.writeFileSync(file, zlib.gzipSync(header + '\n'));
      const graph = WorldGraph.load(file);
      fs.rmSync(dir, { recursive: true, force: true });
      return graph;
    }
    const arena = [
      '[HP=33/MA=18]:',
      'Newhaven, Arena',
      'Also here: Soul, tall kobold thief.',
      'Obvious exits: closed door north, up, down',
      '[HP=33/MA=18]:'
    ];

    it('binds the re-engagement a spell cast into the fight answers', () => {
      const tracker = play(
        [
          ...arena,
          { send: 'a tall kobold thief' },
          '[HP=33/MA=18]:a tall kobold thief',
          '*Combat Engaged*',
          '[HP=33/MA=18]:',
          'You punch tall kobold thief for 2 damage!',
          '[HP=33/MA=18]:',
          { send: 'harm k' },
          'The tall kobold thief lunges at you with their shortsword, but you dodge!',
          '[HP=33/MA=18]:',
          'You punch tall kobold thief for 1 damage!',
          '[HP=33/MA=21]:',
          '*Combat Off*',
          '[HP=33/MA=21]:',
          '*Combat Engaged*'
        ],
        castWorld()
      );
      expect(tracker.current.combat.target).toBe('tall kobold thief');
    });

    /* A heal at a player engages nothing, so it is owed nothing: were it
       queued, the attack's engagement behind it would bind `soul`. */
    it('owes nothing for a cast at a player', () => {
      const tracker = play(
        [...arena, { send: 'mihe soul' }, { send: 'a tall kobold thief' }, '*Combat Engaged*'],
        castWorld()
      );
      expect(tracker.current.combat.target).toBe('tall kobold thief');
    });
  });

  it('binds nothing from a bare attack verb', () => {
    // `a` alone falls back to the server's own LastTarget, which this client
    // cannot read; a guessed name is a name a rule would swing at.
    const tracker = play(['[HP=98]:', { send: 'a' }, '*Combat Engaged*'], combatWorld());
    expect(tracker.current.combat.target).toBeNull();
  });

  /*
   * A named attack the server refused, then a bare `a` inside the window: the
   * engagement is the bare verb's, and the queue cannot say so, so it binds
   * nothing rather than the refused name (802, review).
   */
  it('binds nothing when a bare attack is owed behind a refused named one', () => {
    const tracker = play(
      ['[HP=98]:', { send: 'pu orc rogue' }, { send: 'a' }, '*Combat Engaged*'],
      combatWorld()
    );
    expect(tracker.current.combat.target).toBeNull();
    // Positive control: the named attack alone binds.
    const named = play(['[HP=98]:', { send: 'pu orc rogue' }, '*Combat Engaged*'], combatWorld());
    expect(named.current.combat.target).not.toBeNull();
  });

  /*
   * An attack the server refused is answered by something other than an
   * engagement, and the echo says so (todo 763): its prompt and the echo of a
   * later command pass it. Verbatim from orohost
   * (`2026-08-26_10-57-20_main.mudcap.jsonl`, t=34699–35052): the rat had just
   * died, and the lashworm's engagement was bound to the rat.
   */
  it('lets a refused attack go once its prompt and a later echo pass it', () => {
    const tracker = play([
      '[HP=34]:',
      'A small lashworm crawls into the room from the above!',
      '[HP=34]:',
      { send: 'pu nasty giant rat' },
      'pu nasty giant rat',
      { send: 'pu small lashworm' },
      'Your command had no effect.',
      '[HP=34]:pu small lashworm',
      '*Combat Engaged*'
    ]);
    expect(tracker.current.combat.target).toBe('small lashworm');
  });

  /*
   * And a bare echo passes nothing: a burst comes back as a run of echoes, the
   * server reading ahead of its answers, and the attack's engagement arrives
   * behind all of them. Verbatim from Paradigm
   * (`2026-08-31_18-54-18_festus.mudcap.jsonl`, t=1672–2787).
   */
  it('keeps an attack owed through a burst of bare echoes', () => {
    const tracker = play([
      'Newhaven, Arena',
      'Also here: small acid slime.',
      'Obvious exits: closed door north, up, down',
      '[HP=34]:',
      { send: 'rm' },
      'rm',
      { send: 'pu small acid slime' },
      'pu small acid slime',
      { send: 'st' },
      'st',
      { send: 'i' },
      'i',
      'Location:            1,2150',
      'Regen Time:            4m 30s',
      'Room Illu:            0 (200)',
      '[HP=34]:',
      '*Combat Engaged*'
    ]);
    expect(tracker.current.combat.target).toBe('small acid slime');
  });

  /*
   * `X moves to protect Y` (`AttackCommand.cs:342`): the guard turns on the
   * attacker and the server makes it the target. Verbatim from Paradigm
   * (`2026-09-12_20-41-11_festus.mudcap.jsonl`, t=399623–399706); the binding
   * said the ward, and the first blow landed on the guard.
   */
  describe('a guard stepping in', () => {
    const room: Step[] = [
      'Swampside Path',
      'Also here: nasty wild dog, thin wild dog, small wild dog, large wild dog.',
      'Obvious exits: west, northeast',
      '[HP=191/191,MA=10/36,Exp=4831244,Need=1307526,Wealth=982660 ]:'
    ];

    it("makes the engagement behind it the guard's", () => {
      const tracker = play([
        ...room,
        { send: 'aa nasty wild dog' },
        'aa nasty wild dog',
        'thin wild dog moves to protect nasty wild dog',
        '[HP=191/191,MA=10/36,Exp=4831244,Need=1307526,Wealth=982660 ]:',
        '*Combat Engaged*'
      ]);
      expect(tracker.current.combat.target).toBe('thin wild dog');
    });

    /*
     * A spell's engagement comes first and the guard after it — captures/005
     * (`dfir q`, `soldier ant moves to protect queen ant`) and 136 (`soul
     * tas`) — so the sentence moves a fight already bound.
     */
    it('retargets a fight a spell has just engaged', () => {
      const tracker = play([
        'Earthen Tunnel',
        'Also here: queen ant, soldier ant.',
        'Obvious exits: south',
        '[HP=389/MA=324]:',
        { send: 'dfir q' },
        '[HP=389/MA=324]:dfir q',
        '*Combat Engaged*',
        'soldier ant moves to protect queen ant',
        '[HP=389/MA=324]:'
      ]);
      expect(tracker.current.combat.target).toBe('soldier ant');
    });

    /*
     * The guard the character cannot hit: `Your weapon has no effect against
     * this monster!` and no engagement (`AttackCommand.cs:355-363`, source; no
     * capture holds it). Nothing is bound, so no rule swings at a guard the
     * character is not fighting.
     */
    it('binds nothing when the guard turns the attack away', () => {
      const tracker = play([
        ...room,
        { send: 'aa nasty wild dog' },
        'aa nasty wild dog',
        'thin wild dog moves to protect nasty wild dog',
        'Your weapon has no effect against this monster!',
        '[HP=191/191,MA=10/36,Exp=4831244,Need=1307526,Wealth=982660 ]:'
      ]);
      expect(tracker.current.combat.target).toBeNull();
      expect(tracker.current.inCombat).toBe(false);
      // Positive control: a later attack's engagement binds that attack, not the guard.
      const after = play([
        ...room,
        { send: 'aa nasty wild dog' },
        'aa nasty wild dog',
        'thin wild dog moves to protect nasty wild dog',
        'Your weapon has no effect against this monster!',
        '[HP=191/191,MA=10/36,Exp=4831244,Need=1307526,Wealth=982660 ]:',
        { send: 'aa kobold' },
        'aa kobold',
        '*Combat Engaged*'
      ]);
      expect(after.current.combat.target).toBe('kobold');
    });
  });

  it('never overwrites the target of a fight already in progress', () => {
    const tracker = play(
      [
        '[HP=98]:',
        { send: 'pu orc rogue' },
        '*Combat Engaged*',
        'You slash the orc rogue for 12 damage!',
        { send: 'pu cave rat' },
        '*Combat Engaged*'
      ],
      combatWorld()
    );
    // The engagement of a fight already running says nothing new; the damage
    // lines are what move the target.
    expect(tracker.current.combat.target).toBe('orc rogue');
  });

  /*
   * The dead leave the attacker list with the kill. They used to stay, and in
   * the two lines between the experience line and `*Combat Off*` retaliation
   * read the corpse as something still swinging and attacked it — captured
   * live, once per kill.
   */
  it('takes a dead monster out of the attacker list with the kill', () => {
    const tracker = fighting(
      'The orc rogue slashes you for 5 damage!',
      'You slash the orc rogue for 40 damage!',
      'You gain 25 experience.'
    );
    expect(tracker.current.combat.target).toBeNull();
    expect(tracker.current.combat.attackers).toEqual([]);
  });

  /* Todo 70: what a kill paid is kept for the realm only where nobody else could have shared it. */
  describe('what a kill paid', () => {
    const paid = (): MobLore & { kills: Array<[string, number]> } => {
      const kills: Array<[string, number]> = [];
      return { ...NO_LORE, kills, observeKillExp: (name, exp) => void kills.push([name, exp]) };
    };

    it('is kept from a solo kill, under the target', () => {
      const lore = paid();
      play(
        [
          '[HP=98/MA=50]:',
          'Also here: orc rogue.',
          'Obvious exits: north',
          '*Combat Engaged*',
          'You slash the orc rogue for 40 damage!',
          'You gain 25 experience.'
        ],
        combatWorld(),
        lore
      );
      expect(lore.kills).toEqual([['orc rogue', 25]]);
    });

    // captures/075:175-176: the monster's own sentence, then the pay.
    it('is kept when a known death sentence took the target out first', () => {
      const lore = {
        ...paid(),
        deathOf: (text: string) =>
          text === 'The orc rogue utters a low growl, and dies.' ? ['orc rogue'] : []
      };
      play(
        [
          '[HP=98/MA=50]:',
          'Also here: orc rogue.',
          'Obvious exits: north',
          '*Combat Engaged*',
          'You slash the orc rogue for 40 damage!',
          'The orc rogue utters a low growl, and dies.',
          'You gain 25 experience.'
        ],
        combatWorld(),
        lore
      );
      expect(lore.kills).toEqual([['orc rogue', 25]]);
    });

    it('is not kept while another player is in the room', () => {
      const lore = paid();
      play(
        [
          '[HP=98/MA=50]:',
          'Also here: Rend, orc rogue.',
          'Obvious exits: north',
          '*Combat Engaged*',
          'You slash the orc rogue for 40 damage!',
          'You gain 25 experience.'
        ],
        combatWorld(),
        lore
      );
      expect(lore.kills).toEqual([]);
    });
  });

  /*
   * The death sentence is realm data with no column in the shipped database,
   * so it is read positionally: the unread line immediately before this
   * character's experience line, naming the target (todo 04, 2026-09-12; 29 of
   * 29 live kills arrived in that order). Learned, it takes the monster out
   * of the room on its own — the kill nobody's experience line announces.
   */
  describe('the death sentence', () => {
    const remembered = (): MobLore & { deaths: Map<string, string> } => {
      const deaths = new Map<string, string>();
      return {
        ...NO_LORE,
        deaths,
        deathOf: (text) => [...deaths].filter(([, sentence]) => sentence === text).map(([m]) => m),
        observeDeath: (name, text) => void deaths.set(name, text)
      };
    };

    it('is learned from the line before the experience line, when it names the target', () => {
      const lore = remembered();
      play(
        [
          '[HP=98/MA=50]:',
          'Also here: orc rogue.',
          'Obvious exits: north',
          '*Combat Engaged*',
          'You slash the orc rogue for 40 damage!',
          'The orc rogue utters a low growl, and dies.',
          'You gain 25 experience.'
        ],
        combatWorld(),
        lore
      );
      expect(lore.deaths.get('orc rogue')).toBe('The orc rogue utters a low growl, and dies.');
    });

    it('learns nothing from a line that names something else, or carries a figure', () => {
      const lore = remembered();
      play(
        [
          '[HP=98/MA=50]:',
          '*Combat Engaged*',
          'You slash the orc rogue for 40 damage!',
          'Rend makes a complex circling gesture!',
          'You gain 25 experience.',
          'You slash the orc rogue for 40 damage!',
          'The orc rogue has 3 lives left.',
          'You gain 25 experience.'
        ],
        combatWorld(),
        lore
      );
      expect(lore.deaths.size).toBe(0);
    });

    /*
     * The server's own table ships the sentence now, so the kill nothing
     * could learn — listed `thin kobold`, dying as `The kobold falls…`, the
     * modifier never in the sentence — leaves the room on its line and asks
     * for no sheet; and a sentence the table shares between two monsters is
     * settled by the room, or failing that by the experience line, which
     * teaches the realm which one it was.
     */
    describe('from the server’s table', () => {
      /** `combatWorld` plus the rows the table names — and `kobold thief`, a row of its own. */
      function tableWorld(): WorldGraph {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-deaths-'));
        const file = path.join(dir, 'rooms.jsonl.gz');
        const header = JSON.stringify({
          v: 5,
          source: 'test',
          rooms: 0,
          generatedAt: 'x',
          mobs: [
            'orc rogue',
            'cave rat',
            'kobold',
            'kobold thief',
            'thief',
            'rogue',
            'wild dog',
            'mangy dog'
          ].map((n) => ({ n, hp: 30, d: 'h' }))
        });
        fs.writeFileSync(file, zlib.gzipSync(header + '\n'));
        const graph = WorldGraph.load(file);
        fs.rmSync(dir, { recursive: true, force: true });
        return graph;
      }

      it('takes a modified monster out of the room, learns nothing and spends no sheet', () => {
        const lore = remembered();
        const tracker = play(
          [
            '[HP=98/MA=50]:',
            'Also here: thin kobold.',
            'Obvious exits: north',
            '*Combat Engaged*',
            'You slash thin kobold for 37 damage!',
            'The kobold falls to the ground with a shriek!'
          ],
          tableWorld(),
          lore,
          undefined,
          undefined,
          undefined,
          shipped()
        );
        expect(names(tracker.current.room.occupants)).toEqual([]);
        expect(tracker.current.combat.target).toBeNull();
        expect(tracker.takeSheetRequest()).toBe(false);
        expect(lore.deaths.size).toBe(0);
      });

      it('reads a sentence ending on `you` as the death, not a miss by the monster it names', () => {
        // Paradigm's rogue, OCI 2026-12-08: the miss frame `The … you.` read
        // it as the realm's thief swinging, and the next spell went at a thief.
        const tracker = play(
          [
            '[HP=98/MA=50]:',
            'Also here: rogue.',
            'Obvious exits: north',
            '*Combat Engaged*',
            'You slash rogue for 37 damage!',
            'The thief spews up blood before dying, his cold eyes fixed on you.',
            'You gain 1100 experience.'
          ],
          tableWorld(),
          undefined,
          undefined,
          undefined,
          undefined,
          shipped()
        );
        expect(names(tracker.current.room.occupants)).toEqual([]);
        expect(tracker.current.combat.attackers).toEqual([]);
        expect(tracker.current.combat.target).toBeNull();
      });

      it('settles a shared sentence by the room', () => {
        const tracker = play(
          [
            '[HP=98/MA=50]:',
            'Also here: mangy dog, cave rat.',
            'Obvious exits: north',
            'The dog yelps loudly, and dies.'
          ],
          tableWorld(),
          undefined,
          undefined,
          undefined,
          undefined,
          shipped()
        );
        expect(names(tracker.current.room.occupants)).toEqual(['cave rat']);
      });

      it('and by the experience line where the room cannot, teaching the realm which', () => {
        const lore = remembered();
        const tracker = play(
          [
            '[HP=98/MA=50]:',
            'Also here: wild dog, mangy dog.',
            'Obvious exits: north',
            '*Combat Engaged*',
            'You slash the mangy dog for 20 damage!',
            'The dog yelps loudly, and dies.',
            'You gain 10 experience.'
          ],
          tableWorld(),
          lore,
          undefined,
          undefined,
          undefined,
          shipped()
        );
        expect(lore.deaths.get('mangy dog')).toBe('The dog yelps loudly, and dies.');
        expect(names(tracker.current.room.occupants)).toEqual(['wild dog']);
      });

      it('learns nothing from a sentence naming a shorter name the realm gives its own row', () => {
        // The thief's own sentence, the kobold thief the target: `kobold thief`
        // is a row, so its leading word is no modifier and the lesson is refused.
        const lore = remembered();
        play(
          [
            '[HP=98/MA=50]:',
            'Also here: kobold thief.',
            'Obvious exits: north',
            '*Combat Engaged*',
            'You slash kobold thief for 37 damage!',
            'The thief spews up blood before dying, his cold eyes fixed on you.',
            'You gain 80 experience.'
          ],
          tableWorld(),
          lore,
          undefined,
          undefined,
          undefined,
          shipped()
        );
        expect(lore.deaths.size).toBe(0);
      });

      it('still learns a sentence the table lacks, the room’s modifier admitted', () => {
        const lore = remembered();
        play(
          [
            '[HP=98/MA=50]:',
            'Also here: thin kobold.',
            'Obvious exits: north',
            '*Combat Engaged*',
            'You slash thin kobold for 37 damage!',
            'The kobold utters a sharp cry, and dies.',
            'You gain 80 experience.'
          ],
          tableWorld(),
          lore,
          undefined,
          undefined,
          undefined,
          shipped()
        );
        expect(lore.deaths.get('thin kobold')).toBe('The kobold utters a sharp cry, and dies.');
      });
    });

    it('takes the monster out of the room on its learned sentence alone, whoever killed it', () => {
      const lore = remembered();
      lore.deaths.set('orc rogue', 'The orc rogue utters a low growl, and dies.');
      const tracker = play(
        [
          '[HP=98/MA=50]:',
          'Also here: orc rogue, orc rogue, giant rat.',
          'Obvious exits: north',
          'The orc rogue utters a low growl, and dies.'
        ],
        combatWorld(),
        lore
      );
      // One sentence is one death: the namesake stays.
      expect(names(tracker.current.room.occupants)).toEqual(['orc rogue', 'giant rat']);
    });

    /*
     * And the experience line behind it is the same death, not a second one
     * (todo 00, 2026-09-23): Festus killed one of two `saracen raider`s, the
     * sentence took it out and the experience line took the other, and the
     * walk stepped out of a fight with a monster still swinging.
     */
    it('takes one namesake out for a sentence and the experience line together', () => {
      const lore = remembered();
      lore.deaths.set('orc rogue', 'The orc rogue utters a low growl, and dies.');
      const tracker = play(
        [
          '[HP=98/MA=50]:',
          'Also here: orc rogue, orc rogue.',
          'Obvious exits: north',
          '*Combat Engaged*',
          'You slash the orc rogue for 40 damage!',
          'The orc rogue utters a low growl, and dies.',
          '[HP=98/MA=50]:',
          'You gain 25 experience.'
        ],
        combatWorld(),
        lore
      );
      expect(names(tracker.current.room.occupants)).toEqual(['orc rogue']);
    });

    it('takes one namesake out for an experience line with no sentence', () => {
      const tracker = play(
        [
          '[HP=98/MA=50]:',
          'Also here: orc rogue, orc rogue.',
          'Obvious exits: north',
          '*Combat Engaged*',
          'You slash the orc rogue for 40 damage!',
          'You gain 25 experience.'
        ],
        combatWorld()
      );
      expect(names(tracker.current.room.occupants)).toEqual(['orc rogue']);
    });

    /*
     * And somebody else's kill is somebody else's: it takes their monster out
     * of the room and leaves this character's fight exactly where it was.
     *
     * Clearing the target here cost the experience line behind it the one
     * thing that can attribute a kill — `suspectDeath` has nothing to suspect
     * without a target — so this character's own corpse stayed in the room
     * for the rest of the session and auto-combat went on choosing it
     * (live, 2026-09-14, four dark monks in Rhudaur Town Centre).
     */
    it('leaves this character’s own fight alone when another monster dies', () => {
      const lore = remembered();
      lore.deaths.set('giant rat', 'The giant rat squeals once, and dies.');
      const tracker = play(
        [
          '[HP=98/MA=50]:',
          'Also here: orc rogue, giant rat.',
          'Obvious exits: north',
          '*Combat Engaged*',
          'You slash the orc rogue for 40 damage!',
          'The giant rat squeals once, and dies.'
        ],
        combatWorld(),
        lore
      );
      expect(names(tracker.current.room.occupants)).toEqual(['orc rogue']);
      expect(tracker.current.combat.target).toBe('orc rogue');
    });

    /* Read from `Mob.cs:1235`, the one death sentence the server composes itself. */
    it('reads the server’s own fallback without being taught', () => {
      const tracker = play(
        [
          '[HP=98/MA=50]:',
          'Also here: giant rat.',
          'Obvious exits: north',
          'The giant rat falls to the ground dead.'
        ],
        combatWorld()
      );
      expect(tracker.current.room.occupants).toEqual([]);
    });

    it('records which of the two said the monster died', () => {
      const records: FightRecord[] = [];
      const sink: FightSink = { record: (record) => void records.push(record) };
      const lore = remembered();
      play(
        [
          '[HP=98/MA=50]:',
          'Also here: orc rogue.',
          'Obvious exits: north',
          '*Combat Engaged*',
          'You slash the orc rogue for 40 damage!',
          'The orc rogue utters a low growl, and dies.',
          'You gain 25 experience.',
          '*Combat Off*',
          '*Combat Engaged*',
          'You slash the giant rat for 40 damage!',
          'You gain 5 experience.',
          '*Combat Off*'
        ],
        combatWorld(),
        lore,
        sink
      );
      expect(records.map((record) => [record.mob, record.killed, record.killedBy])).toEqual([
        ['orc rogue', true, 'sentence'],
        ['giant rat', true, 'experience']
      ]);
    });

    /*
     * And both readings put the name where `QuestWatch.noteKilled`
     * can take it: a quest step can be owned by a monster's death (realm
     * format 37) and there is nothing to type for one, so this slot is the
     * only thing that can move the book. Reported 2026-09-15.
     */
    describe('what died, for the quest step a death runs', () => {
      it('is taken from the room’s own death sentence', () => {
        const lore = remembered();
        lore.deaths.set('orc rogue', 'The orc rogue utters a low growl, and dies.');
        const tracker = play(
          [
            '[HP=98/MA=50]:',
            'Also here: orc rogue.',
            'Obvious exits: north',
            'The orc rogue utters a low growl, and dies.'
          ],
          combatWorld(),
          lore
        );
        expect(tracker.takeDeaths()).toEqual(['orc rogue']);
        // Cleared by the taking, as `takeSheetRequest` is.
        expect(tracker.takeDeaths()).toEqual([]);
      });

      it('is taken from the experience line where no sentence was read', () => {
        const tracker = play(
          [
            '[HP=98/MA=50]:',
            'Also here: giant rat.',
            'Obvious exits: north',
            '*Combat Engaged*',
            'You slash the giant rat for 40 damage!',
            'You gain 25 experience.'
          ],
          combatWorld()
        );
        expect(tracker.takeDeaths()).toEqual(['giant rat']);
      });

      /*
       * Under the realm's **row**, never the room's spelling of one instance:
       * a quest step names the row, and the room hangs a modifier on the name
       * it prints. `rowNameOf`, the same rule the learned death sentence is
       * filed under.
       */
      it('folds the modifier the room hung on the name', () => {
        const tracker = play(
          [
            '[HP=98/MA=50]:',
            'Also here: thin giant rat.',
            'Obvious exits: north',
            '*Combat Engaged*',
            'You slash the thin giant rat for 40 damage!',
            'You gain 25 experience.'
          ],
          combatWorld()
        );
        expect(tracker.takeDeaths()).toEqual(['giant rat']);
      });

      it('says nothing about a fight nothing died in', () => {
        const tracker = play(
          [
            '[HP=98/MA=50]:',
            'Also here: giant rat.',
            'Obvious exits: north',
            '*Combat Engaged*',
            'You slash the giant rat for 4 damage!'
          ],
          combatWorld()
        );
        expect(tracker.takeDeaths()).toEqual([]);
      });
    });
  });

  it('drops an attacker the server says is not there', () => {
    // `Your command had no effect.` — the same cleanup a death does, for the
    // same reason: something absent cannot be attacking this character.
    const tracker = play(
      [
        '[HP=98]:',
        'Also here: orc rogue.',
        'Obvious exits: north',
        'The orc rogue slashes you for 5 damage!',
        { send: 'pu orc rogue' },
        'Your command had no effect.'
      ],
      combatWorld()
    );
    expect(tracker.current.combat.attackers).toEqual([]);
    expect(tracker.current.room.occupants).toEqual([]);
  });

  it('drops one the room listing had already dropped', () => {
    /*
     * The state a client cannot get out of on its own, from the player's log
     * of 2026-09-02 (`2026-09-02_18-07-07_festus.mudcap.jsonl`, t=4865201): a
     * step the client had lost track of took the character out of the room, a
     * rat that had lunged a second earlier stayed in `attackers`, and the room
     * block that arrived listed nobody at all — so the occupant filter matched
     * nothing and the whole correction was skipped. `Walker.fighting` reads
     * `attackers`, so the lap stood still; `retaliation` re-proposed the
     * attack on every state change; and every one came back to this sentence
     * to be refused by it. Three more `pu`s over the following forty seconds,
     * into a room the client had itself just listed as empty.
     */
    const tracker = play(
      [
        '[HP=98]:',
        'Also here: orc rogue.',
        'Obvious exits: north',
        'The orc rogue slashes you for 5 damage!',
        // The room says the rat is gone before the attack is even refused.
        'Sewer Tunnel',
        'Obvious exits: north',
        { send: 'pu orc rogue' },
        'Your command had no effect.'
      ],
      combatWorld()
    );
    expect(tracker.current.room.occupants).toEqual([]);
    expect(tracker.current.combat.attackers).toEqual([]);
  });

  /* Being fought by three things is the situation that decides whether to run,
     and it is exactly the situation a single `attacker` field hides. */
  it('keeps every attacker, newest first', () => {
    const tracker = fighting(
      'The orc rogue slashes you for 5 damage!',
      'The cave rat bites you for 2 damage!',
      'The orc rogue slashes you for 4 damage!'
    );
    expect(tracker.current.combat.attackers).toEqual(['orc rogue', 'cave rat']);
  });

  /* A caster's spell is damage taken, and the caster is fighting this character (todo 23). */
  it('counts a monster’s spell as an attacker and as damage taken', () => {
    const tracker = fighting(
      'The orc rogue slashes you for 5 damage!',
      'orc shaman casts harm on you for 17 damage!'
    );
    expect(tracker.current.combat.attackers).toEqual(['orc shaman', 'orc rogue']);
    expect(tracker.current.tally.taken).toMatchObject({ hits: 2, damage: 22 });
  });

  /* todo 56: `You are shocked for 3 damage!` was this character's blow on a monster named `shocked`. */
  it('counts a shield’s or hit spell’s `You are … for N damage!` as damage taken, keeping the target', () => {
    const tracker = fighting(
      'You slash the orc rogue for 12 damage!',
      'You are shocked for 3 damage!'
    );
    expect(tracker.current.combat.target).toBe('orc rogue');
    expect(tracker.current.tally.taken).toMatchObject({ hits: 1, damage: 3 });
    expect(tracker.current.tally.dealt.melee).toMatchObject({ hits: 1, damage: 12 });
  });

  it('recognises a blow from a player, who has no article', () => {
    // Named by grammar alone, so the room has to vouch for him: `Acid burns
    // you for 1 damage!` has the same shape and names nobody.
    const tracker = fighting(
      'Blah',
      'Also here: Grimjaw.',
      'Obvious exits: north',
      'Grimjaw slashes you for 20 damage!'
    );
    expect(tracker.current.combat.attackers).toEqual(['Grimjaw']);
  });

  it('counts blows either way, so a card can say how it is going', () => {
    const tracker = fighting(
      'You slash the orc rogue for 12 damage!',
      'The orc rogue slashes you for 5 damage!'
    );
    expect(tracker.current.combat.blows).toBe(2);
  });

  it('remembers when the last blow landed, for mid-round timing', () => {
    const tracker = fighting('You slash the orc rogue for 12 damage!');
    expect(tracker.current.combat.lastBlowAt).not.toBeNull();
  });

  /*
   * A stale target is worse than none: a rule that attacks `{target}` would
   * swing at something that is not there, in a room that may have somebody else
   * in it.
   */
  it('forgets the fight when the server says it is over', () => {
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

    feed('[HP=98/MA=50]:');
    feed('*Combat Engaged*');
    feed('You slash the orc rogue for 12 damage!');
    expect(tracker.current.combat.target).toBe('orc rogue');

    feed('*Combat Off*');
    expect(tracker.current.combat.target).toBeNull();
    expect(tracker.current.combat.attackers).toEqual([]);
    expect(tracker.current.inCombat).toBe(false);
  });

  /*
   * A greeting is not a blow — todo 00, reported 2026-09-06.
   *
   * `ask wound mission` at the Temple Healer answered `The wounded messenger
   * looks you up and down.`, which wears the miss frame exactly: `^The …you….`
   * The messenger was in `Also here:`, so the name resolved, and auto-combat's
   * retaliation — the one path that ignores the disposition and the ten evil
   * points — sent `aa wounded messenger` at a Lawful Good quest NPC, twice.
   */
  function questNpcWorld(): WorldGraph {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-greet-'));
    const file = path.join(dir, 'rooms.jsonl.gz');
    const header = JSON.stringify({
      v: 5,
      source: 'test',
      rooms: 0,
      generatedAt: 'x',
      // The realm's own rows: passive, and ten evil points to attack.
      mobs: [
        { n: 'wounded messenger', hp: 9999, d: 'p', ep: 'a' },
        { n: 'orc rogue', hp: 30, d: 'h' }
      ]
    });
    fs.writeFileSync(file, zlib.gzipSync(header + '\n'));
    const graph = WorldGraph.load(file);
    fs.rmSync(dir, { recursive: true, force: true });
    return graph;
  }

  const atTheTemple = (...lines: Step[]): CharacterTracker =>
    play(
      [
        '[HP=148/MA=18]:',
        'Temple Healer',
        'Also here: wounded messenger, orc rogue.',
        'Obvious exits: south, down',
        ...lines
      ],
      questNpcWorld()
    );

  it('does not read a passive monster’s sentence as a blow', () => {
    const tracker = atTheTemple('The wounded messenger looks you up and down.');
    expect(tracker.current.combat.attackers).toEqual([]);
    // The blow still counts, which is exactly what the frame's own note says a
    // false match costs: a round clock and a blow count with no attacker.
    expect(tracker.current.combat.blows).toBe(1);
  });

  /* The realm says the orc rogue would have swung, so its miss is a miss. */
  it('still reads a hostile monster’s miss as a blow', () => {
    const tracker = atTheTemple('The orc rogue lunges at you!');
    expect(tracker.current.combat.attackers).toEqual(['orc rogue']);
  });

  /*
   * And the glance, which is the same fact in the spelling the rules could not
   * take until todo 02 — the whole of the reported bug, end to end.
   *
   * `*Combat Off*` clears the fight outright, and this client produces one
   * itself every time a blessing is cast mid-fight. What said the monster was
   * still there was its next blow, and *that* blow's sentence was unread: the
   * client stood in a room being hit with `combat.attackers` empty, so
   * `fightIsRunning` read false, the walker spent its three beats and stepped
   * out, and retaliation — which needs an attacker — never fired.
   * (`logs/2026-09-22_08-02-35_festus.mudcap.jsonl`, t=619556 to t=624061.)
   */
  it('reads the glancing blow that follows a fight this client ended', () => {
    const tracker = atTheTemple(
      { send: 'aa orc rogue' },
      '*Combat Engaged*',
      { send: 'prev' },
      '*Combat Off*',
      'The orc rogue hits you, but the swing glances off!'
    );
    expect(tracker.current.combat.attackers).toEqual(['orc rogue']);
  });

  /*
   * A passive monster fights back once provoked, so the guard is off the
   * moment this character is in a fight with it — otherwise attacking a quest
   * NPC by hand would leave the client unable to see it swinging back.
   */
  it('reads a passive monster’s miss once this character has attacked it', () => {
    const tracker = atTheTemple(
      { send: 'a wounded messenger' },
      '*Combat Engaged*',
      'The wounded messenger looks you up and down.'
    );
    expect(tracker.current.combat.target).toBe('wounded messenger');
    expect(tracker.current.combat.attackers).toEqual(['wounded messenger']);
  });

  /*
   * And a landed blow is a blow whatever the realm says about temper: it
   * carries ` for <n> damage!`, which no sentence about the room wears.
   */
  it('reads a passive monster’s landed blow as a blow', () => {
    const tracker = atTheTemple('The wounded messenger clubs you for 3 damage!');
    expect(tracker.current.combat.attackers).toEqual(['wounded messenger']);
  });

  /*
   * Unknown is never the reassuring answer. A monster the realm cannot place
   * keeps its attribution, exactly as an unknown maximum never sits a
   * character down.
   */
  it('keeps the attribution for a monster the realm cannot place', () => {
    const tracker = play(
      [
        '[HP=148/MA=18]:',
        'Dark Alley',
        'Also here: shambling thing.',
        'Obvious exits: south',
        'The shambling thing gropes at you!'
      ],
      questNpcWorld()
    );
    expect(tracker.current.combat.attackers).toEqual(['shambling thing']);
  });

  /* A fight cannot continue through a closed socket, and a remembered target
     would be the first thing a rule swung at on reconnecting. */
  it('forgets the fight when the character leaves the realm', () => {
    const tracker = fighting('You slash the orc rogue for 12 damage!');
    tracker.leaveRealm();
    expect(tracker.current.combat).toEqual({
      engaged: false,
      target: null,
      targetEntity: null,
      health: null,
      healthHere: {},
      attackers: [],
      lastBlowAt: null,
      blows: 0,
      claimed: {}
    });
  });
});

/*
 * The party roster is the only place another character's health is visible, and
 * it costs one command rather than a second connection — which makes it the
 * most valuable thing on this server for a client running four characters.
 *
 * Every line here is verbatim from `npm run probe:party`: two characters on
 * the test realm, one inviting and the other joining. The mana column would have
 * been got wrong from a single sample.
 */
describe('the party this character travels with', () => {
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

  const roster = (): CharacterTracker => {
    const { tracker, feed } = feeder();
    feed('[HP=33]:');
    feed('The following people are in your travel party:');
    feed('  Vaelor                        (Warrior)             [H:100%]  - Frontrank');
    feed('  Soul                          (Paladin)    [M:100%] [H:100%]  - Backrank');
    feed('[HP=33]:');
    return tracker;
  };

  it('reads everyone in it', () => {
    expect(roster().current.party.members.map((member) => member.name)).toEqual(['Vaelor', 'Soul']);
  });

  it('reads their class and where they stand', () => {
    const [vaelor, soul] = roster().current.party.members;
    expect(vaelor).toMatchObject({ className: 'Warrior', rank: 'front' });
    expect(soul).toMatchObject({ className: 'Paladin', rank: 'back' });
  });

  /* The one fact worth having: another character's health, without a second
     connection. As a fraction, like every other vital. */
  it('reads their health as a fraction', () => {
    expect(roster().current.party.members[0]?.health).toBe(1);
  });

  /*
   * The mana column is optional — a warrior has none — exactly as it is in the
   * status line. Reading one sample would have produced a pattern that silently
   * never matched a caster, or one that read a caster's mana as its health.
   */
  it('leaves mana null for a class that has none, and reads it for one that does', () => {
    const [vaelor, soul] = roster().current.party.members;
    expect(vaelor?.mana).toBeNull();
    expect(soul?.mana).toBe(1);
    expect(vaelor?.health).toBe(1);
  });

  /*
   * A resting member used to take the whole party with it: the flag between the
   * health and the rank matched nothing, so the row qualified as nothing, two
   * members became one, and one member is not a party — the card vanished the
   * moment somebody sat down (live, 2026-08-27).
   */
  it('keeps the party when a member is resting, and says which one', () => {
    const { tracker, feed } = feeder();
    feed('[HP=101/KAI=5]:');
    feed('The following people are in your travel party:');
    feed('  Vaelor                        (Mystic)     [M:100%] [H:100%]  - Frontrank');
    feed('  Soul Guardian                 (Warrior)             [H:100%]R - Frontrank');
    feed('[HP=101/KAI=5]:');
    const [vaelor, soul] = tracker.current.party.members;
    expect(tracker.current.party.members).toHaveLength(2);
    expect(vaelor?.activity).toBeNull();
    expect(soul?.activity).toEqual({ state: 'resting' });
  });

  /*
   * A member under 10% prints `[M:  5%]`, padded to three columns. Unread, the
   * listing fell to one row, the party emptied, and Brackle's `@health` answer
   * found no member to land on exactly when he was lowest (wire, 2026-10-14).
   */
  it('keeps a member whose figure is under 10%, and puts his answer on his row', () => {
    const { tracker, feed } = feeder();
    const listing = (kai: string): void => {
      feed('The following people are in your travel party:');
      feed('  Festus Ival                   (Paladin)    [M: 63%] [H:100%]R - Frontrank');
      feed(`  Brackle                       (Mystic)     [M:${kai}%] [H: 90%]R - Frontrank`);
      feed('[HP=516/516,MA=62/98 (Resting)]:');
    };
    feed('[HP=516/516,MA=62/98 (Resting)]:');
    listing(' 11');
    expect(tracker.current.party.members).toHaveLength(2);
    listing('  5');
    expect(tracker.current.party.members.map((m) => m.name)).toEqual(['Festus', 'Brackle']);
    expect(tracker.current.party.members[1]?.mana).toBeCloseTo(0.05);
    feed('Brackle telepaths: {HP=105/693,KAI=3/51}');
    const brackle = tracker.current.party.members[1];
    expect(brackle?.vitals).toMatchObject({ hp: 105, hpMax: 693, mana: 3, manaMax: 51 });
  });

  /*
   * Festus's log, 2026-11-15: Kai died beside him, both following Killa. The
   * server told Festus nothing about the party, the next `par` listed Kai no
   * more, and until then Kai was healed into `You don't see kai here!`.
   */
  it('takes a member who dies out of the party, and not one who only falls', () => {
    const { tracker, feed } = feeder();
    const members = (): string[] => tracker.current.party.members.map((m) => m.name);
    feed('[HP=734/734,MA=26/187]:');
    feed('You are following Killa.');
    feed('The following people are in your travel party:');
    feed('  Killa                         (Mage)       [M:100%] [H: 99%]R - Frontrank');
    feed('  Festus Ival                   (Paladin)    [M: 22%] [H:100%]  - Frontrank');
    feed('  Kai                           (Mystic)     [K: 94%] [H: 40%]  - Midrank');
    feed('[HP=734/734,MA=26/187]:');
    feed('Kai drops to the ground!');
    expect(members()).toEqual(['Killa', 'Festus', 'Kai']);
    feed('Rend is dead.');
    expect(members()).toEqual(['Killa', 'Festus', 'Kai']);
    feed('Kai is dead.');
    expect(members()).toEqual(['Killa', 'Festus']);
    expect(tracker.current.party.following).toBe('Killa');
  });

  /* `Party.MemberLeave` takes off a leader or a follower only (server source, no capture). */
  it('keeps an invitation whose invitee dies', () => {
    const { tracker, feed } = feeder();
    feed('[HP=101/KAI=5]:');
    feed('The following people are in your travel party:');
    feed('  Vaelor                        (Mystic)     [M:100%] [H:100%]  - Frontrank');
    feed('  Soul Guardian                 (Warrior)    [Invited]');
    feed('[HP=101/KAI=5]:');
    feed('Soul is dead.');
    expect(tracker.current.party.members.map((m) => m.name)).toEqual(['Vaelor', 'Soul']);
  });

  /*
   * Todo 142, the same evening: Brackle's MegaMUD appends `, Resting`, and
   * after he rejoined his row had no figures while the registry still held
   * his maximum, so the listing's share is laid over it.
   */
  it("reads a resting member's answer, and seeds a rejoin from his last maximum", () => {
    const { tracker, feed } = feeder();
    const listing = (health: string): void => {
      feed('The following people are in your travel party:');
      feed('  Festus Ival                   (Paladin)    [M: 63%] [H:100%]  - Frontrank');
      feed(`  Brackle                       (Mystic)     [M:  5%] [H:${health}%]  - Frontrank`);
      feed('[HP=516/516,MA=62/98]:');
    };
    feed('[HP=516/516,MA=62/98]:');
    listing('100');
    feed('Brackle telepaths: {HP=105/693,KAI=3/51, Resting}');
    let brackle = tracker.current.party.members[1];
    expect(brackle?.vitals).toMatchObject({ hp: 105, hpMax: 693 });
    expect(brackle?.activity).toEqual({ state: 'resting' });
    feed('Brackle is no longer following you.');
    feed('Brackle started to follow you.');
    const rejoined = (): PartyMember | undefined =>
      tracker.current.party.members.find((m) => m.name === 'Brackle');
    expect(rejoined()?.vitals).toBeNull();
    listing(' 31');
    brackle = rejoined();
    expect(brackle?.vitals).toMatchObject({ hp: 215, hpMax: 693 });
  });

  /* Rayzor, OCI, 2026-10-31: an invitation still open kept the party past its last member. */
  it('ends the party when the server disbands it', () => {
    const { tracker, feed } = feeder();
    feed('[HP=135/135,MA=17/123]:');
    feed('The following people are in your travel party:');
    feed('  Rayzor Blade                  (Priest)     [M: 13%] [H: 77%]  - Frontrank');
    feed('  Brakkle                       (Ninja)               [H:100%]  - Frontrank');
    feed('[HP=135/135,MA=17/123]:');
    expect(tracker.current.party.members).toHaveLength(2);
    feed('Your party has been disbanded.');
    expect(tracker.current.party.members).toEqual([]);
  });

  /* Capture 039's rows; `P` is poison by GreaterMUD's `PartyCommand.cs`. A
     letter nothing has established keeps its letter and claims nothing. */
  it('reads P as poisoned and keeps a flag it cannot name as printed', () => {
    const { tracker, feed } = feeder();
    feed('[HP=590/754]:');
    feed('The following people are in your travel party:');
    feed('  Alucard Vampire                (Gypsy)      [M: 81%] [H:100%]P  - Frontrank');
    feed('  Ultralisk SevenHundred         (Witchunter)          [H: 78%]Q  - Frontrank');
    feed('[HP=590/754]:');
    expect(tracker.current.party.members[0]?.activity).toEqual({ state: 'poisoned' });
    expect(tracker.current.party.members[1]?.activity).toEqual({ state: 'unknown', flag: 'Q' });
  });

  /*
   * The free half of the maintained listing: a listing establishes who is
   * resting and the sentence keeps it true until the next one. It is said about
   * anybody in the room, so it counts only for a member the roster has.
   */
  it('takes a member sitting down from the sentence that announces it', () => {
    const tracker = roster();
    const rests = (text: string): void => {
      const { block } = new Classifier().classify({
        seq: 9,
        at: 9,
        text,
        plain: text,
        terminator: 'newline'
      });
      tracker.apply(block);
    };
    rests('Soul stops to rest.');
    rests('Stranger kneels to meditate.');
    expect(tracker.current.party.members[1]?.activity).toEqual({ state: 'resting' });
    expect(tracker.current.party.members.map((member) => member.name)).toEqual(['Vaelor', 'Soul']);
    rests('Soul kneels to meditate.');
    expect(tracker.current.party.members[1]?.activity).toEqual({ state: 'meditating' });
  });

  /*
   * `mid` answers `You have moved to the middle ranks of your group.` and the
   * pattern knew only front and back, so the middle rank was read as the front
   * one — a formation the player had just changed, reported as its opposite.
   */
  it('moves this character to the middle rank when the server says so', () => {
    const { tracker, feed } = feeder();
    feed('[HP=33]:');
    feed('Name: Soul            Lives/CP: 3/0');
    feed('[HP=33]:');
    feed('The following people are in your travel party:');
    feed('  Vaelor                        (Warrior)             [H:100%]  - Frontrank');
    feed('  Soul                          (Paladin)    [M:100%] [H:100%]  - Backrank');
    feed('[HP=33]:');
    feed('You have moved to the middle ranks of your group.');
    expect(tracker.current.party.members[1]?.rank).toBe('mid');
  });

  it('knows who it is following, when it is not leading', () => {
    const { tracker, feed } = feeder();
    feed('[HP=24/MA=18]:');
    feed('You are following Vaelor.');
    expect(tracker.current.party.following).toBe('Vaelor');
  });

  // yang's wire on the Omniverse BBS, 2026-11-12: `join` is answered with no full stop.
  it('knows who it follows from the join answer, full stop or not', () => {
    const { tracker, feed } = feeder();
    feed('[HP=115/KAI=11]:');
    feed('You are now following Nito');
    expect(tracker.current.party.following).toBe('Nito');
  });

  /*
   * `follow` aimed at somebody already being followed answers with the same
   * fact and the word `already` in it. Unread, the client concluded it was
   * following nobody — measured in the overnight run's first minute, where it
   * re-formed the party every two minutes for as long as it ran.
   */
  it('reads the refusal that restates who it is following', () => {
    const { tracker, feed } = feeder();
    feed('[HP=24/MA=18]:');
    feed('You are already following Vaelor.');
    expect(tracker.current.party.following).toBe('Vaelor');
  });

  // captures/075:94-97 and 100:90-92: MajorMUD prints the sentence and no row.
  it('reports no party on the sentence alone, after a member was lost', () => {
    const { tracker, feed } = feeder();
    feed('[HP=33]:');
    feed('The following people are in your travel party:');
    feed('  Vaelor                        (Warrior)             [H:100%]  - Frontrank');
    feed('  Romulus                       (Priest)              [H:100%]  - Backrank');
    feed('[HP=33]:');
    expect(tracker.current.party.members).toHaveLength(2);
    feed('You are not in a party at the present time.');
    feed('[HP=33]:');
    expect(tracker.current.party.members).toEqual([]);
  });

  /* A party of one is not a party. The server still prints your own row. */
  it('reports no party when there is nobody else in it', () => {
    const { tracker, feed } = feeder();
    feed('[HP=33]:');
    feed('You are not in a party at the present time.');
    feed('  Vaelor                        (Warrior)             [H:100%]  - Frontrank');
    feed('[HP=33]:');
    expect(tracker.current.party).toEqual({
      engaged: {},
      threatened: {},
      following: null,
      members: []
    });
  });

  it('adds somebody who starts following, with nothing invented for them', () => {
    const { tracker, feed } = feeder();
    feed('[HP=33]:');
    feed('The following people are in your travel party:');
    feed('  Vaelor                        (Warrior)             [H:100%]  - Frontrank');
    feed('  Soul                          (Paladin)    [M:100%] [H:100%]  - Frontrank');
    feed('[HP=33]:');
    feed('Thorn started to follow you.');
    const thorn = tracker.current.party.members.find((member) => member.name === 'Thorn');
    // The announcement carries no health, and null is the honest answer.
    expect(thorn).toEqual(partyMember('Thorn'));
  });

  /*
   * Rayzor, OCI, 2026-11-30 23:57: the room printed before Yang walked up, and
   * no line said Yang arrived. `join` needs the leader in the room, so both
   * join lines put the other player in the room.
   */
  it('puts a member who joins, and a leader joined, in the room', () => {
    const { tracker, feed } = feeder();
    const here = (): string[] => tracker.current.room.occupants.map((who) => who.name);
    feed('[HP=54/70,MA=13/75]:');
    feed('Newhaven, Narrow Road');
    feed('Obvious exits: north, east, west, down');
    feed('[HP=54/70,MA=13/75]:');
    feed('You have invited Yang to follow you.');
    expect(here()).toEqual([]);
    feed('Yang started to follow you.');
    expect(here()).toEqual(['Yang']);
    // Said again of a member already listed, it adds nobody twice.
    feed('Yang started to follow you.');
    expect(here()).toEqual(['Yang']);

    const follower = feeder();
    follower.feed('[HP=74/77,MA=5/65]:');
    follower.feed('You are now following Rayzor.');
    expect(follower.tracker.current.room.occupants.map((who) => who.name)).toEqual(['Rayzor']);
    expect(follower.tracker.current.party.following).toBe('Rayzor');
  });

  /*
   * An invitation, from the moment it goes out until it is answered.
   *
   * Verbatim from a live session on 2026-08-28: `invite soul`, `par` before the
   * answer, then the acceptance. The listing in the middle is the one that used
   * to close the card — `[Invited]` matched nothing, so a roster of two fell to
   * one row and a party of one is no party.
   */
  it('keeps the party while an invitation is outstanding', () => {
    const { tracker, feed } = feeder();
    feed('[HP=101/KAI=5]:');
    feed('You have invited Soul to follow you.');
    // Before any listing: the offer is the whole roster, and it is still a card.
    expect(tracker.current.party.members).toEqual([partyMember('Soul', { invited: true })]);

    feed('The following people are in your travel party:');
    feed('  Vaelor                        (Mystic)     [M:100%] [H:100%]  - Frontrank');
    feed('  Soul Guardian                 (Warrior)    [Invited]');
    feed('[HP=101/KAI=5]:');
    const [vaelor, soul] = tracker.current.party.members;
    expect(vaelor).toMatchObject({ name: 'Vaelor', rank: 'front', invited: false });
    // The row carries a class and nothing else it has not been told.
    expect(soul).toMatchObject(partyMember('Soul', { className: 'Warrior', invited: true }));
  });

  /*
   * Accepting is an announcement about somebody already on the roster, and the
   * entry has to stop being an offer. Dropping it as a name already known would
   * leave `invited` set for ever: the card would go on waiting for an answer
   * that has arrived.
   */
  it('turns an invitation into a member when it is accepted', () => {
    const { tracker, feed } = feeder();
    feed('[HP=101/KAI=5]:');
    feed('You have invited Soul to follow you.');
    feed('Soul started to follow you.');
    expect(tracker.current.party.members).toMatchObject([{ name: 'Soul', invited: false }]);
  });

  /* `uninvite soul`: withdrawn before it was ever accepted. */
  it('takes an invitation off when it is withdrawn', () => {
    const { tracker, feed } = feeder();
    feed('[HP=101/KAI=5]:');
    feed('You have invited Soul to follow you.');
    feed('Soul has been removed from your followers.');
    expect(tracker.current.party).toEqual({
      engaged: {},
      threatened: {},
      following: null,
      members: []
    });
  });

  /*
   * Being invited is not being in a party. The incoming sentence names a
   * `leader` rather than a `player`, and nothing has been accepted — the roster
   * that would say otherwise is the leader's.
   */
  it('joins no party on an invitation this character received', () => {
    const { tracker, feed } = feeder();
    feed('[HP=101/KAI=5]:');
    feed('Vaelor has invited you to follow him.');
    expect(tracker.current.party).toEqual({
      engaged: {},
      threatened: {},
      following: null,
      members: []
    });
  });

  it('removes somebody who stops', () => {
    const { tracker, feed } = feeder();
    feed('[HP=33]:');
    feed('The following people are in your travel party:');
    feed('  Vaelor                        (Warrior)             [H:100%]  - Frontrank');
    feed('  Soul                          (Paladin)    [M:100%] [H:100%]  - Frontrank');
    feed('  Thorn                         (Ranger)              [H:80%]   - Backrank');
    feed('[HP=33]:');
    feed('Soul is no longer following you.');
    expect(tracker.current.party.members.map((m) => m.name)).toEqual(['Vaelor', 'Thorn']);
  });

  it('follows a rank change', () => {
    const { tracker, feed } = feeder();
    feed('[HP=33]:');
    feed('The following people are in your travel party:');
    feed('  Vaelor                        (Warrior)             [H:100%]  - Frontrank');
    feed('  Soul                          (Paladin)    [M:100%] [H:100%]  - Frontrank');
    feed('[HP=33]:');
    feed('Soul just moved to the back rank in your group.');
    expect(tracker.current.party.members.find((m) => m.name === 'Soul')?.rank).toBe('back');
  });

  it('ends the party when this character stops following', () => {
    const { tracker, feed } = feeder();
    feed('[HP=24/MA=18]:');
    feed('You are following Vaelor.');
    feed('You are no longer following Vaelor.');
    expect(tracker.current.party).toEqual({
      engaged: {},
      threatened: {},
      following: null,
      members: []
    });
  });
});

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
 * What is carried, and what is on the floor, between `i` commands.
 *
 * The server volunteers both, so keeping them true costs nothing — the same
 * reasoning as the realm roster and the room's occupants, and the same rule:
 * a listing is authoritative and replaces what is here.
 */
describe('what is carried, between listings', () => {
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

  /** The carried names, which is what most of these assertions are about. */
  const held = (tracker: CharacterTracker): string[] =>
    tracker.current.inventory.items.map((item) => item.name);

  const carrying = (): { tracker: CharacterTracker; feed: (text: string) => void } => {
    const made = feeder();
    made.feed('[HP=33]:');
    made.feed('You are carrying a torch, a rusty dagger.');
    made.feed('You have no keys.');
    made.feed('Wealth: 40 copper farthings');
    // The batch closes on a status line, exactly as it does on the wire.
    made.feed('[HP=33]:');
    return made;
  };

  it('adds something this character picked up', () => {
    const { tracker, feed } = carrying();
    feed('You took a healing potion.');
    expect(held(tracker)).toContain('a healing potion');
  });

  it('removes something it dropped', () => {
    const { tracker, feed } = carrying();
    feed('You dropped a torch.');
    expect(held(tracker).some((i) => /torch/.test(i))).toBe(false);
  });

  /* Something another player gave (`GiveCommand.cs`; orohost wire, 2026-10-09). */
  it('adds what another player gave and removes what it gave away', () => {
    const { tracker, feed } = carrying();
    feed('Killa gives you red iron axe.');
    expect(held(tracker)).toContain('red iron axe');
    feed('Killa gives you 2 padded gloves.');
    expect(held(tracker).filter((name) => name === 'padded gloves')).toHaveLength(2);
    feed('You give a torch to Killa.');
    expect(held(tracker).some((i) => /torch/.test(i))).toBe(false);
    // A look from a named monster is not an item.
    const before = held(tracker).length;
    feed('Grimjaw gives you a stern look.');
    expect(held(tracker)).toHaveLength(before);
  });

  it('moves the purse by coins handed over either way', () => {
    const { tracker, feed } = carrying();
    feed('Killa gives you 3 silver nobles');
    expect(tracker.current.inventory.coins.silver).toBe(3);
    expect(tracker.current.inventory.wealth).toBe(70);
    feed('You give 2 silver nobles to Killa');
    expect(tracker.current.inventory.coins.silver).toBe(1);
    expect(tracker.current.inventory.wealth).toBe(50);
    // More than were counted: the count was stale, so it is unknown.
    feed('You give 5 silver nobles to Killa');
    expect(tracker.current.inventory.coins.silver).toBeNull();
    expect(tracker.current.inventory.wealth).toBeNull();
    expect(tracker.current.inventory.items.map((i) => i.name)).not.toContain('silver nobles');
  });

  /*
   * `player-gets` covers two different sentences and the `player` capture is
   * what separates them. Getting it backwards would put another player's loot
   * in this character's pack.
   */
  it('does not put somebody else’s loot in this character’s pack', () => {
    const { tracker, feed } = carrying();
    const before = tracker.current.inventory.items.length;
    feed('Grimjaw picks up a healing potion.');
    expect(tracker.current.inventory.items).toHaveLength(before);
  });

  it('tracks what is on the floor as well', () => {
    const { tracker, feed } = feeder();
    feed('[HP=33]:');
    feed('Guild Street');
    feed('You notice a torch here.');
    feed('Obvious exits: north');
    expect(tracker.current.room.items.map((i) => i.name)).toContain('a torch');

    feed('Grimjaw drops a shield.');
    expect(tracker.current.room.items.map((i) => i.name)).toContain('a shield');
    feed('Grimjaw picks up a shield.');
    expect(tracker.current.room.items.some((i) => /shield/.test(i.name))).toBe(false);
  });

  it('moves an item between the floor and the pack in one step', () => {
    const { tracker, feed } = feeder();
    feed('[HP=33]:');
    feed('Guild Street');
    feed('You notice a torch here.');
    feed('Obvious exits: north');
    feed('You took a torch.');
    expect(held(tracker)).toContain('a torch');
    expect(tracker.current.room.items.some((i) => /torch/.test(i.name))).toBe(false);
  });

  /*
   * Both sources keep their articles in every capture so far, so this passes
   * without normalisation — it is here for the day one of them does not, when
   * the cost would be an item that can be picked up and never put down.
   */
  /* `i` lists keys on their own line, so a dropped key comes off the ring.
     Festus's festus.log, 2026-09-29: `drop 3 black star` with six on it. */
  it('takes a dropped key off the key ring', () => {
    const made = feeder();
    made.feed('[HP=33]:');
    made.feed('You are carrying a torch.');
    made.feed('You have the following keys: golden idol, 6 black star key.');
    made.feed('Wealth: 40 copper farthings');
    made.feed('[HP=33]:');
    made.feed('You dropped 3 black star key.');
    expect(made.tracker.current.inventory.keys).toEqual([
      'golden idol',
      'black star key',
      'black star key',
      'black star key'
    ]);
  });

  // A key picked up since the listing is in the pack, the rest on the ring.
  it('takes what the pack did not give up of a counted drop off the ring', () => {
    const made = feeder();
    made.feed('[HP=33]:');
    made.feed('You are carrying a torch.');
    made.feed('You have the following keys: 3 black star key.');
    made.feed('Wealth: 40 copper farthings');
    made.feed('[HP=33]:');
    made.feed('You took black star key.');
    made.feed('You dropped 3 black star key.');
    expect(held(made.tracker).some((name) => /black star/.test(name))).toBe(false);
    expect(made.tracker.current.inventory.keys).toEqual(['black star key']);
  });

  it('matches an item however the article is spelled', () => {
    const { tracker, feed } = carrying();
    feed('You dropped rusty dagger.');
    expect(held(tracker).some((i) => /dagger/.test(i))).toBe(false);
  });

  /*
   * The one this was reported for. An `i` listing annotates anything worn or
   * wielded with the slot it is in; the sentence reporting it put down does
   * not. Captured verbatim:
   *
   *     [HP=34]:i
   *     You are carrying padded helm (Head), padded vest (Torso), ...
   *     [HP=34]:drop quar
   *     You dropped quarterstaff.
   *
   * The card went on listing the quarterstaff until the next `i` — which is the
   * command the maintained listing exists to make unnecessary.
   */
  it('removes something equipped, whose listing carried the slot it was in', () => {
    const { tracker, feed } = feeder();
    feed('[HP=34]:');
    feed('You are carrying padded helm (Head), padded vest (Torso), quarterstaff (Weapon Hand)');
    feed('You have no keys.');
    feed('Wealth: 0 copper farthings');
    feed('Encumbrance: 500/3360 - None [14%]');
    feed('[HP=34]:');
    expect(tracker.current.inventory.items).toHaveLength(3);

    feed('You dropped quarterstaff.');
    feed('You dropped padded vest.');
    expect(held(tracker)).toEqual(['padded helm']);
    // And they are on the floor, where they were dropped.
    expect(tracker.current.room.items.map((i) => i.name)).toEqual(['quarterstaff', 'padded vest']);
  });

  /*
   * The pack holds instances, not names. A second helm picked up while one is
   * worn is a second helm — the server lists both (`padded gloves (Hands), …,
   * padded gloves`, captured live) — and it used to vanish from the card
   * because the name was already there.
   */
  it('adds a second copy of something already held in a slot', () => {
    const { tracker, feed } = feeder();
    feed('[HP=34]:');
    feed('You are carrying padded helm (Head)');
    feed('You have no keys.');
    feed('[HP=34]:');
    feed('You took padded helm.');
    expect(tracker.current.inventory.items).toEqual([
      { name: 'padded helm', source: 'wire', slot: 'Head', equipped: true, charges: null },
      { name: 'padded helm', source: 'wire', slot: null, equipped: false, charges: null }
    ]);
  });

  /*
   * The realm has two items whose *name* contains `and`, and the pack listing
   * separates with commas alone — so splitting on ` and ` cut both in half.
   *
   * It matters beyond the card: `rope and grapple` is the item 157 of the
   * shipped realm's exits are gated on, so the router could never see one in a
   * pack that held it. Both sentences below are verbatim from the corpus —
   * `captures/044` for the ring, `captures/119` for the rope on a floor — and
   * across all 218 captures no `You are carrying`, `You notice` or key listing
   * uses ` and ` as a separator.
   */
  it('keeps an item whose own name contains the word and', () => {
    const { tracker, feed } = feeder();
    feed('[HP=34]:');
    feed(
      'You are carrying 65 runic coins, black and white serpent ring (Finger), ' +
        'rope and grapple, jeweled main-gauche (Off-Hand)'
    );
    feed('You have no keys.');
    feed('Encumbrance: 500/3360 - None [14%]');
    feed('[HP=34]:');
    expect(held(tracker)).toEqual([
      'black and white serpent ring',
      'rope and grapple',
      'jeweled main-gauche'
    ]);
    // The coins still fold into the purse rather than the pack.
    expect(tracker.current.inventory.coins.runic).toBe(65);
  });

  /*
   * Todo 830: captures/024:260, a realm that calls runic coins dime bags. With
   * the realm's `coins:` stated they are counted as runic; without, they are
   * an item, as they always were.
   */
  it("counts a realm's renamed coin once the realm names it", () => {
    const read = (coins: CoinNames): CharacterTracker => {
      const classifier = new Classifier(
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        () => coinReader(coins)
      );
      const tracker = new CharacterTracker();
      let seq = 0;
      for (const text of [
        '[HP=630]:',
        'You are carrying 4 dime bags, 48 platinum pieces, 30 gold crowns, 5 silver',
        'nobles, white gold ring (Finger)',
        'You have no keys.',
        'Encumbrance: 500/3360 - None [14%]',
        '[HP=630]:'
      ]) {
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
      }
      return tracker;
    };
    const named = read({ runic: 'dime bag' });
    expect(named.current.inventory.coins.runic).toBe(4);
    expect(held(named)).toEqual(['white gold ring']);
    // The control: the same listing with no names stated counts no runic.
    expect(read({}).current.inventory.coins.runic).not.toBe(4);
  });

  it('keeps one on the floor, and a key with the same shape', () => {
    const { tracker, feed } = feeder();
    feed('[HP=34]:');
    // `Obvious exits:` is what completes a room; the floor is a draft until it.
    feed('Guild Street');
    feed('You notice 41 gold crowns, 2 rope and grapple, 2 mine pass here.');
    feed('Obvious exits: north');
    /*
     * One entry each, which is the whole of the claim about the split: `2 rope
     * and grapple` is a rope and a count, not `2 rope` and a `grapple`.
     *
     * And the count is on the entry rather than on the front of its name
     * (2026-09-06, todo 01). It was in the name until then, so `rope and
     * grapple` — the item 157 of the shipped realm's exits are gated on —
     * could not be found in the realm's index while two of them lay on the
     * floor, and neither could anything else a room lists more than one of.
     * The floor no longer expands into instances the way the pack does: sixty-
     * six bone keys are one line on a card, not sixty-six rows.
     */
    expect(tracker.current.room.items.map((item) => item.name)).toEqual([
      'rope and grapple',
      'mine pass'
    ]);
    expect(tracker.current.room.items.map((item) => item.count)).toEqual([2, 2]);

    feed('You are carrying rope and grapple');
    feed('You have the following keys: black star key, ancient obsidian key.');
    feed('Encumbrance: 500/3360 - None [14%]');
    feed('[HP=34]:');
    expect(tracker.current.inventory.keys).toEqual(['black star key', 'ancient obsidian key']);
  });

  /*
   * The reported failure, 2026-09-06: a character standing in Crypt, Sealed
   * Tomb with `2 bone key` on its key ring was told the north door needed a
   * bone key. Nothing was wrong with the door or the pack — the count was
   * glued to the front of the name, so the realm's row 177 was never found.
   *
   * The corpus states both spellings of a counted key line, which is why the
   * plural is left on the name here and settled against the realm's index by
   * `WorldGraph.itemIdNamed` instead.
   */
  it('counts the keys, in both spellings the realms use', () => {
    const { tracker, feed } = feeder();
    feed('[HP=148/MA=26]:');
    feed('You are carrying 4 platinum pieces, katana');
    feed('You have the following keys: 2 bone key.');
    feed('Encumbrance: 1844/4128 - Medium [44%]');
    feed('[HP=148/MA=26]:');
    expect(tracker.current.inventory.keys).toEqual(['bone key', 'bone key']);

    // captures/002: the same fact with the realm's own plural on it.
    feed('You are carrying katana');
    feed('You have the following keys:  2 black star keys.');
    feed('Encumbrance: 1844/4128 - Medium [44%]');
    feed('[HP=148/MA=26]:');
    expect(tracker.current.inventory.keys).toEqual(['black star keys', 'black star keys']);
  });

  /*
   * The reported failure, 2026-09-15: a character carrying four keys was shown
   * `Keys: none`, three of the keys as carried items, and the fourth glued to
   * the end of the last real item's name.
   *
   * `InventoryCommand.Execute` builds the whole block into one string and
   * hands it to `SendWordWrap`, so the server's fold falls wherever the width
   * does — including inside the key sentence, before the `.` that ended it.
   * The qualifier demanded that period, so the opening line of a long key list
   * matched nothing, `foldWraps` read it as the carried list's tail, and the
   * keys arrived as items. captures/065:193 and captures/111 both state it.
   */
  it('reads a key list the server folded before its full stop', () => {
    const { tracker, feed } = feeder();
    feed('[HP=709]:');
    feed('You are carrying 12 platinum pieces, sunstone wristband (Wrist),');
    feed('rope and grapple, magma amulet, vorpal sword, severed head of Irikani');
    feed('You have the following keys: golden idol, rusty iron key, black serpent key,');
    feed('ancient obsidian key, black star key.');
    feed('Wealth: 120000 copper farthings');
    // The capture's own spelling of the terminator, which is the other half.
    feed('Encumberance: 3304/4800 - Heavy');
    feed('[HP=709]:');

    expect(tracker.current.inventory.keys).toEqual([
      'golden idol',
      'rusty iron key',
      'black serpent key',
      'ancient obsidian key',
      'black star key'
    ]);
    // None of them reached the pack, and nothing was glued to the last item.
    // The coins stay out of it, as they do in every listing.
    expect(held(tracker)).toEqual([
      'sunstone wristband',
      'rope and grapple',
      'magma amulet',
      'vorpal sword',
      'severed head of Irikani'
    ]);
    expect(tracker.current.inventory.coins.platinum).toBe(12);
    expect(tracker.current.inventory.encumbrance).toBe(3304);
  });

  /*
   * The other half of `opens`: the qualifier still ends at the key list's own
   * full stop, because that terminator is what confines a field the table
   * failed to claim. Widening it to match the opening line as well — one
   * pattern doing both jobs — put the stray line on the end of the last key,
   * which is the failure `parseKeyEntries` exists to prevent: a key the realm
   * cannot be asked about is a door the character holds the key to and cannot
   * open. `Wealth:` names its denomination, so a realm that renamed one is the
   * way in.
   */
  it('confines a field the table failed to claim, rather than gluing it to a key', () => {
    const { tracker, feed } = feeder();
    feed('[HP=709]:');
    feed('You are carrying rope and grapple');
    feed('You have the following keys: golden idol, black star key.');
    feed('Wealth: 500 bronze bits');
    feed('Encumbrance: 100/4800 - None [2%]');
    feed('[HP=709]:');
    expect(tracker.current.inventory.keys).toEqual(['golden idol', 'black star key']);
  });

  /*
   * The other half of moving the count off the name: the broadcasts maintain
   * the floor, and with the name now matching a counted entry a bare filter
   * would have one `get` erase the sixty-five keys the server still prints.
   */
  it('takes one off a counted pile rather than the pile', () => {
    const { tracker, feed } = feeder();
    feed('[HP=148]:');
    feed('Crypt, Sealed Tomb');
    feed('You notice 66 bone key, iron ring here.');
    feed('Obvious exits: north, south');
    feed('You took bone key.');
    expect(tracker.current.room.items.map((item) => [item.name, item.count])).toEqual([
      ['bone key', 65],
      ['iron ring', undefined]
    ]);

    // The count the sentence states, and the entry goes when the pile does.
    feed('You took 65 bone key.');
    expect(tracker.current.room.items.map((item) => item.name)).toEqual(['iron ring']);

    // An uncounted entry is one, and goes as it always did.
    feed('You took iron ring.');
    expect(tracker.current.room.items).toEqual([]);
  });

  /* And a drop onto a floor that already lists the name raises the count. */
  it('adds to a pile already lying here rather than doing nothing', () => {
    const { tracker, feed } = feeder();
    feed('[HP=148]:');
    feed('Crypt, Sealed Tomb');
    feed('You notice 2 amethyst ring here.');
    feed('Obvious exits: north');
    feed('You dropped amethyst ring.');
    expect(tracker.current.room.items.map((item) => [item.name, item.count])).toEqual([
      ['amethyst ring', 3]
    ]);
  });

  it('lists the same thing twice when the character has two', () => {
    const { tracker, feed } = carrying();
    feed('You took a torch.');
    expect(held(tracker).filter((i) => /torch/.test(i))).toHaveLength(2);
  });

  /*
   * The capture of 2026-08-26: two pairs of gloves, one worn, one spare.
   *
   *     You are carrying padded helm (Head), padded gloves (Hands), padded pants
   *     (Legs), padded boots (Feet), quarterstaff (Weapon Hand), padded gloves
   *     [HP=34]:hid glov
   *     You hid padded gloves.
   *     [HP=34]:i
   *     You are carrying padded helm (Head), padded gloves (Hands), …
   */
  const twoPairs = (): { tracker: CharacterTracker; feed: (text: string) => void } => {
    const made = feeder();
    made.feed('[HP=34]:');
    made.feed('You are carrying padded helm (Head), padded gloves (Hands), padded pants');
    made.feed('(Legs), padded boots (Feet), quarterstaff (Weapon Hand), padded gloves');
    made.feed('You have no keys.');
    made.feed('Wealth: 0 copper farthings');
    made.feed('Encumbrance: 300/3360 - None [8%]');
    made.feed('[HP=34]:');
    return made;
  };

  const gloves = (tracker: CharacterTracker) =>
    tracker.current.inventory.items.filter((item) => item.name === 'padded gloves');

  it('lists two of a thing as two rows', () => {
    const { tracker } = twoPairs();
    expect(gloves(tracker)).toEqual([
      { name: 'padded gloves', source: 'wire', slot: 'Hands', equipped: true, charges: null },
      { name: 'padded gloves', source: 'wire', slot: null, equipped: false, charges: null }
    ]);
  });

  it('hides one instance out of the pack, and onto no floor', () => {
    const { tracker, feed } = twoPairs();
    feed('You hid padded gloves.');
    expect(gloves(tracker)).toEqual([
      { name: 'padded gloves', source: 'wire', slot: 'Hands', equipped: true, charges: null }
    ]);
    // Hidden is exactly what `You notice` does not show.
    expect(tracker.current.room.items).toEqual([]);
  });

  it('drops the spare before the worn one', () => {
    // The server's own order: `drop gloves` with one pair on and one in the
    // pack drops the pack's. Removing by name took both; removing in listing
    // order took the worn pair.
    const { tracker, feed } = twoPairs();
    feed('You dropped padded gloves.');
    expect(gloves(tracker)).toEqual([
      { name: 'padded gloves', source: 'wire', slot: 'Hands', equipped: true, charges: null }
    ]);
    expect(tracker.current.room.items.map((i) => i.name)).toEqual(['padded gloves']);
  });

  it('drops as many as the server counted', () => {
    const { tracker, feed } = twoPairs();
    feed('You dropped 2 padded gloves.');
    expect(gloves(tracker)).toEqual([]);
    expect(held(tracker)).toEqual(['padded helm', 'padded pants', 'padded boots', 'quarterstaff']);
  });

  it('takes as many as the server counted', () => {
    const { tracker, feed } = twoPairs();
    feed('You dropped 2 padded gloves.');
    feed('You took 2 padded gloves.');
    expect(gloves(tracker)).toHaveLength(2);
  });

  it('changes nothing on a refused drop', () => {
    const { tracker, feed } = twoPairs();
    feed("You don't have 3 gloves to drop!");
    expect(gloves(tracker)).toHaveLength(2);
  });

  it('wears one spare rather than every row of the name', () => {
    const { tracker, feed } = twoPairs();
    feed('You have removed padded gloves.');
    expect(gloves(tracker).map((item) => item.equipped)).toEqual([false, false]);
    feed('You are now wearing padded gloves.');
    expect(gloves(tracker).map((item) => item.equipped)).toEqual([true, false]);
  });

  it('buys a second one as a second row', () => {
    const { tracker, feed } = twoPairs();
    feed('You just bought padded gloves for 0 copper farthings.');
    expect(gloves(tracker)).toHaveLength(3);
  });

  /* The replay across a listing counts too: a listing that predates a
     counted drop must lose that many. */
  it('replays a counted change that landed inside a listing', () => {
    const { tracker, feed } = twoPairs();
    feed('[HP=34]:');
    feed('You are carrying padded helm (Head), padded gloves (Hands), padded pants');
    feed('(Legs), padded boots (Feet), quarterstaff (Weapon Hand), padded gloves');
    feed('You dropped 2 padded gloves.');
    feed('You have no keys.');
    feed('Wealth: 0 copper farthings');
    feed('[HP=34]:');
    expect(gloves(tracker)).toEqual([]);
  });

  /* A listing replaces it outright, which is what makes the approximation safe. */
  it('is overruled by the next listing', () => {
    const { tracker, feed } = carrying();
    feed('You took a healing potion.');
    feed('You are carrying a shield.');
    feed('You have no keys.');
    feed('Wealth: 40 copper farthings');
    feed('[HP=33]:');
    expect(held(tracker)).toEqual(['a shield']);
  });
});

/*
 * And which realm rows those names are, which is the question a keyed door, a
 * room's hazard, what the things standing here answer to and the quest book's
 * ticks all ask. One join, made where the state is committed, so no two of
 * them can disagree about whether the key is already in hand.
 */
describe.runIf(realm !== null && realm.size > 0)('the pack, as realm rows', () => {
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

  it('names the row for each thing a listing states, from both halves of it', () => {
    const { tracker, feed } = feeder();
    feed('[HP=208/MA=30]:');
    feed('You are carrying acid gland, cave roots');
    feed('You have the following keys: bone key.');
    feed('Wealth: 0 copper farthings');
    feed('[HP=208/MA=30]:');
    // 966 and 995 are what PhoenixQuest's sixth step asks for; 177 is the key.
    expect(tracker.current.inventory.rows).toEqual([966, 995, 177]);
    expect(tracker.current.inventory.listedAt).not.toBeNull();
  });

  /*
   * From the sentence that announced it rather than from the next `i`, which
   * on an ordinary configuration is not sent again all session: the broadcasts
   * maintain the listing, and the rows have to be maintained with it or the
   * quest book ticks a thing the player picked up an hour ago.
   */
  it('counts a thing picked up from the sentence that announced it', () => {
    const { tracker, feed } = feeder();
    feed('[HP=208/MA=30]:');
    feed('You are carrying cave roots');
    feed('You have no keys.');
    feed('Wealth: 0 copper farthings');
    feed('[HP=208/MA=30]:');
    expect(tracker.current.inventory.rows).toEqual([995]);
    feed('You took acid gland.');
    expect(tracker.current.inventory.rows).toEqual([995, 966]);
    feed('You dropped acid gland.');
    expect(tracker.current.inventory.rows).toEqual([995]);
  });

  /* An empty pack and a pack nobody has read are the same list and different
     facts; `listedAt` is the one that tells them apart. */
  it('states rows before any listing and still says nobody has looked', () => {
    const { tracker, feed } = feeder();
    feed('[HP=208/MA=30]:');
    feed('You took acid gland.');
    expect(tracker.current.inventory.rows).toEqual([966]);
    expect(tracker.current.inventory.listedAt).toBeNull();
  });

  /* The refusal the whole join is built on: a name several rows share says
     which *kind* of thing is carried, never which row. */
  it('says nothing about a name the realm places more than once', () => {
    const shared = realm!.itemIdsCarried([{ name: 'iron key' }]);
    expect(shared).toEqual([]);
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

/* A bare encumbrance line arrives on its own, not only inside an `i` listing. */
describe('how much is being carried', () => {
  it('reads a line that arrives on its own', () => {
    const classifier = new Classifier();
    const tracker = new CharacterTracker();
    let seq = 0;
    for (const text of ['[HP=33]:', 'Encumbrance: 120/2400 - Light [5%]']) {
      seq += 1;
      const { block } = classifier.classify({
        seq,
        at: 1_700_000_000_000 + seq,
        text,
        plain: text,
        terminator: 'newline'
      });
      tracker.apply(block);
    }
    expect(tracker.current.inventory.encumbrance).toBe(120);
    expect(tracker.current.inventory.encumbranceMax).toBe(2400);
  });
});

/**
 * A lore that answers from a table and records what it is told.
 *
 * The whole point of `MobLore` being an interface: the parse path asks a
 * question, and what answers it here is a `Map` rather than a realm file and a
 * write schedule. §1 dependency inversion, in the one place in this codebase
 * where reaching for a database handle would recreate the per-line query
 * docs/legacy-assessment.md §5 records as the CoffeeScript engine's worst
 * mistake.
 */
function testLore(known: Record<string, number> = {}): MobLore & {
  entries: Map<string, MobLoreEntry>;
} {
  const entries = new Map<string, MobLoreEntry>();
  return {
    // The slot half is somebody else's test; this lore knows nothing about it.
    ...NO_LORE,
    entries,
    learnedFor: () => null,
    maximumFor: (name) => {
      const realm = known[name];
      if (realm !== undefined) return { max: realm, source: 'realm', span: null };
      const max = loreMaximum(entries.get(name));
      return max === null
        ? { max: null, source: null, span: null }
        : { max, source: 'learned', span: null };
    },
    observe: (name, outcome) => {
      entries.set(name, learn(entries.get(name), outcome));
    }
  };
}

/**
 * How the thing on the other end of the fight is holding up.
 *
 * The server never states a monster's health — not in a status line, not on a
 * hit, not on a death. So everything here is a maximum from somewhere else
 * minus the damage lines the stream carries, and the tests that matter are the
 * ones about what happens when there is no maximum and when the arithmetic has
 * drifted away from the truth.
 */
describe('how the target is holding up', () => {
  const engage = (...lines: string[]): string[] => [
    '[HP=98/MA=50]:',
    'Name: Vaelor    Lives/CP: 3/12',
    '*Combat Engaged*',
    ...lines
  ];

  it('draws a bar against what the realm data says', () => {
    const tracker = play(
      engage('You slash the giant rat for 4 damage!'),
      undefined,
      testLore({ 'giant rat': 12 })
    );
    const health = tracker.current.combat.health;
    expect(health?.max).toBe(12);
    expect(health?.source).toBe('realm');
    expect(health?.remaining).toBeCloseTo(8 / 12);
    expect(health?.damage).toEqual({ mine: 4, others: 0 });
  });

  /*
   * The common case on any realm this client does not ship. A tally and a
   * split are still worth having; a bar drawn against a maximum nobody knows
   * is the lie that gets a character killed.
   */
  it('gives an unknown monster a tally and no bar', () => {
    const tracker = play(engage('You slash the thing for 40 damage!'), undefined, testLore());
    const health = tracker.current.combat.health;
    expect(health?.name).toBe('thing');
    expect(health?.max).toBeNull();
    expect(health?.source).toBeNull();
    expect(health?.remaining).toBeNull();
    expect(health?.damage.mine).toBe(40);
  });

  /*
   * A fight four people are in is a different fight. This used to be discarded
   * outright, so the bar showed a monster at full health seconds before it fell
   * over.
   */
  it('counts everybody else’s damage, separately from its own', () => {
    const tracker = play(
      engage('You slash the giant rat for 3 damage!', 'Borin cleaves the giant rat for 5 damage!'),
      undefined,
      testLore({ 'giant rat': 12 })
    );
    expect(tracker.current.combat.health?.damage).toEqual({ mine: 3, others: 5 });
    expect(tracker.current.combat.health?.remaining).toBeCloseTo(4 / 12);
  });

  /*
   * …and must not let it become *this* character's fight. A rule that swings at
   * `{target}` handed the name of something a stranger is fighting starts a
   * second fight in a room already holding one.
   */
  it('never lets somebody else’s swing name this character’s target', () => {
    const tracker = play(
      engage('Borin cleaves the giant rat for 5 damage!'),
      undefined,
      testLore({ 'giant rat': 12 })
    );
    expect(tracker.current.combat.target).toBeNull();
    expect(tracker.current.combat.health).toBeNull();
  });

  /* One monster's blows must not be charged to another's bar. */
  it('keeps a ledger per monster, not per fight', () => {
    const tracker = play(
      engage(
        'You slash the giant rat for 4 damage!',
        'You slash the giant rat for 2 damage!',
        'You slash the lashworm for 6 damage!'
      ),
      undefined,
      testLore({ 'giant rat': 12, lashworm: 15 })
    );
    // The bar follows the target, and carries only that monster's six.
    expect(tracker.current.combat.target).toBe('lashworm');
    expect(tracker.current.combat.health?.damage.mine).toBe(6);
    expect(tracker.current.combat.health?.remaining).toBeCloseTo(9 / 15);
  });

  /* `The giant rat` and `giant rat` are one monster, not two. */
  it('treats the article as spelling, not identity', () => {
    const tracker = play(
      engage('You slash the giant rat for 4 damage!', 'Borin hits giant rat for 3 damage!'),
      undefined,
      testLore({ 'giant rat': 12 })
    );
    expect(tracker.current.combat.health?.damage).toEqual({ mine: 4, others: 3 });
  });
});

/**
 * A weapon's chance-on-hit — the blow the sentence attributes to nobody.
 *
 * Reported 2026-09-06 (todo 02) with the Combat card reading `Dealt: 48` and
 * `Party/Others: 3` in a cave the character was alone in. `A shining spark
 * strikes fierce cave worm for 3 damage!` is the proc spell's own message data
 * with the target and the number substituted in; there is no attacker in the
 * line to read, `A` is an article and articles are never attackers, so the
 * damage fell through to everybody *else* in the room.
 *
 * The lines here are the user's own transcript. The realm row is verbatim out
 * of the shipped realm — `[114, 40]` immediately before `[43, 170]` is a
 * forty-per-cent chance of `silvery mace`, whose power of 1–3 is the 1, 2 and
 * 3 that spark line carries.
 */
describe('a blow the sentence attributes to nobody', () => {
  /** The abilities the shipped realm gives item 347, `shimmering longsword`. */
  const PROC_WEAPON: Array<[number, number]> = [
    [28, 1],
    [86, 50],
    [43, 114],
    [114, 40],
    [43, 170],
    [135, 10]
  ];

  /** A realm that indexes the weapon, and optionally a second proccing thing. */
  function realmWithWeapon(
    abilities: Array<[number, number]>,
    ring?: Array<[number, number]>
  ): WorldGraph {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-proc-'));
    const file = path.join(dir, 'rooms.jsonl.gz');
    const header = {
      v: 26,
      source: 'test',
      rooms: 0,
      generatedAt: 'x',
      items: [
        { id: 347, n: 'shimmering longsword', type: 1, worn: 1, uses: -1, ab: abilities },
        ...(ring === undefined
          ? []
          : [{ id: 348, n: 'spark ring', type: 3, worn: 8, uses: -1, ab: ring }])
      ]
    };
    fs.writeFileSync(file, zlib.gzipSync(JSON.stringify(header) + '\n'));
    const graph = WorldGraph.load(file);
    fs.rmSync(dir, { recursive: true, force: true });
    return graph;
  }

  /** The `i` the entry probe sends, with the weapon in the hand. */
  const WIELDING = [
    '[HP=148/MA=20]:',
    'You are carrying shimmering longsword (Weapon Hand), 6 torch',
    'You have no keys.',
    'Wealth: 0 copper farthings',
    'Encumbrance: 500/3360 - None [14%]',
    '[HP=148/MA=20]:'
  ];

  /** The cave, so the room names the worm before any blow has to. */
  const CAVE = [
    'Dark Cave',
    'You notice 128 silver nobles, 332 copper farthings here.',
    'Also here: fierce cave worm.',
    'Obvious exits: east',
    '*Combat Engaged*'
  ];

  const SPARK = 'A shining spark strikes fierce cave worm for 3 damage!';

  it('reads it as this character’s own when the realm says the weapon fires one', () => {
    const tracker = play(
      [...WIELDING, ...CAVE, 'You slash fierce cave worm for 25 damage!', SPARK],
      realmWithWeapon(PROC_WEAPON)
    );
    expect(tracker.current.combat.health?.damage).toEqual({ mine: 28, others: 0 });
  });

  /*
   * And it is counted as its own kind. Folding it into Melee would inflate the
   * hit count the accuracy share divides by — the proc lands *off* a swing
   * already in that denominator — and drag the melee average down with a
   * figure the weapon rolled rather than the character.
   */
  it('counts it apart from the swing it landed off', () => {
    const tally = play(
      [...WIELDING, ...CAVE, 'You slash fierce cave worm for 25 damage!', SPARK],
      realmWithWeapon(PROC_WEAPON)
    ).current.tally;
    expect(tally.dealt.melee).toEqual({ hits: 1, damage: 25, least: 25, most: 25 });
    expect(tally.dealt.proc).toEqual({ hits: 1, damage: 3, least: 3, most: 3 });
    // A proc is not a swing, so it is outside the accuracy denominator.
    expect(swings(tally)).toBe(1);
  });

  /*
   * **The realm is what attributes it, and without that answer the client
   * declines.** `Spiritual power strikes aged earth dragon for 106 damage!`
   * (captures/038) has exactly this shape and is somebody else's — Joe's
   * soulstrike, a line above. A character wielding nothing that procs must not
   * have such a line credited to it.
   */
  it('leaves it with the rest of the room when nothing this character holds procs', () => {
    const tracker = play(
      [...WIELDING, ...CAVE, 'You slash fierce cave worm for 25 damage!', SPARK],
      // The same weapon with the bless alone: a bare `CastsSp` is what `use`
      // invokes, and it fires nothing on a hit.
      realmWithWeapon([
        [28, 1],
        [43, 114]
      ])
    );
    expect(tracker.current.combat.health?.damage).toEqual({ mine: 25, others: 3 });
    expect(tracker.current.tally.dealt.proc.hits).toBe(0);
  });

  /* No realm at all is the same refusal, from the other end of the same lookup. */
  it('declines with no realm loaded', () => {
    const tracker = play([
      ...WIELDING,
      ...CAVE,
      'You slash fierce cave worm for 25 damage!',
      SPARK
    ]);
    expect(tracker.current.combat.health?.damage).toEqual({ mine: 25, others: 3 });
  });

  /*
   * The round is the other half of the binding, and it is what keeps a party
   * member's un-named-caster spell out. Measured over 538 procs in the
   * recorded sessions of 2026-09-06: every one arrived after this character's
   * own blow on that monster, median 3 ms behind it and slowest 41 ms.
   */
  it('refuses one that arrives a round later than the blow it would ride on', () => {
    const tracker = play(
      [...WIELDING, ...CAVE, 'You slash fierce cave worm for 25 damage!', { wait: 5_000 }, SPARK],
      realmWithWeapon(PROC_WEAPON)
    );
    expect(tracker.current.combat.health?.damage).toEqual({ mine: 25, others: 3 });
  });

  /* And one that names a monster this character has not just struck. */
  it('refuses one aimed at something else in the room', () => {
    const tracker = play(
      [
        ...WIELDING,
        'Dark Cave',
        'Also here: fierce cave worm, mummy.',
        'Obvious exits: east',
        '*Combat Engaged*',
        'You slash fierce cave worm for 25 damage!',
        'A shining spark strikes mummy for 3 damage!'
      ],
      realmWithWeapon(PROC_WEAPON)
    );
    const fought = tracker.current.combat;
    expect(fought.target).toBe('fierce cave worm');
    expect(fought.health?.damage).toEqual({ mine: 25, others: 0 });
    expect(tracker.current.tally.dealt.proc.hits).toBe(0);
  });

  /*
   * **The line has to be the one the server wrote with the blow.**
   *
   * captures/168, a party of three on the storm giant king. `A withering
   * blast of dragonfire sears storm giant king for 163 damage!` is
   * article-led, so it names nobody; it lands on the monster this character
   * last hit; and the whole round arrives in one breath, so no window can
   * separate it. It is **Vulcan's** — `Vulcan makes a complex circling
   * gesture!` is the start message two lines above.
   *
   * What separates them is that a proc is composed into the *same write* as
   * the blow that fired it: all 581 in the recorded sessions arrive with
   * nothing but a status-line repaint in the gap. Everything here — two
   * blows by another player, two of his misses and the start message — is
   * another actor interleaving, and each one breaks the binding.
   */
  it('refuses a party member’s article-led spell landing in the same round', () => {
    const tracker = play(
      [
        ...WIELDING,
        'Dark Cave',
        'Also here: fierce cave worm.',
        'Obvious exits: east',
        '*Combat Engaged*',
        'You slash fierce cave worm for 25 damage!',
        'Hari pounds fierce cave worm for 24 damage!',
        'Hari swings at fierce cave worm!',
        'Vulcan makes a complex circling gesture!',
        'A withering blast of dragonfire sears fierce cave worm for 163 damage!'
      ],
      realmWithWeapon(PROC_WEAPON)
    );
    expect(tracker.current.combat.health?.damage).toEqual({ mine: 25, others: 187 });
    expect(tracker.current.tally.dealt.proc.hits).toBe(0);
  });

  /*
   * And the prompt the server repaints after every write does **not** break
   * it. This is the shape every one of the 581 recorded procs actually has —
   * `[HP=148/MA=20]:` sits between the blow and the spark on the wire — so a
   * rule that broke on any intervening block at all would refuse the reported
   * case itself.
   */
  it('is not broken by the status line the server repaints between them', () => {
    const tracker = play(
      [
        ...WIELDING,
        ...CAVE,
        'You slash fierce cave worm for 25 damage!',
        '',
        '[HP=148/MA=20]:',
        SPARK
      ],
      realmWithWeapon(PROC_WEAPON)
    );
    expect(tracker.current.combat.health?.damage).toEqual({ mine: 28, others: 0 });
  });

  /*
   * A proc is a blow *exchanged*, so it moves the fight's own counter — that
   * field already counts what lands on this character, which is nothing this
   * character swung. It stays outside `swings()`, which answers the other
   * question. Asserted rather than left to fall out of sharing a code path.
   */
  it('counts as a blow exchanged, while staying outside the swings', () => {
    const tracker = play(
      [...WIELDING, ...CAVE, 'You slash fierce cave worm for 25 damage!', SPARK],
      realmWithWeapon(PROC_WEAPON)
    );
    expect(tracker.current.combat.blows).toBe(2);
    expect(swings(tracker.current.tally)).toBe(1);
  });

  /*
   * A named blow is that name's, whatever this character is wielding. The
   * realm row says a proc is *possible*, never that a given line was one.
   */
  it('never takes a blow the sentence did name', () => {
    const tracker = play(
      [
        ...WIELDING,
        ...CAVE,
        'You slash fierce cave worm for 25 damage!',
        'Borin cleaves fierce cave worm for 5 damage!'
      ],
      realmWithWeapon(PROC_WEAPON)
    );
    expect(tracker.current.combat.health?.damage).toEqual({ mine: 25, others: 5 });
  });

  /*
   * **The realm says how many, as well as whether.** A round can carry several
   * unattributed lines and only some of them are this character's; one
   * proccing item is one of them, and the second belongs to whoever else is
   * swinging. The alternative — taking every unattributed line in the window —
   * is a hope rather than a limit, and the alternative to *that*, consuming
   * the binding on the first, would only change which wrong answer comes out
   * when a stranger's spell happens to land first.
   */
  it('takes no more procs off one blow than the realm says the kit can fire', () => {
    const tracker = play(
      [...WIELDING, ...CAVE, 'You slash fierce cave worm for 25 damage!', SPARK, SPARK],
      realmWithWeapon(PROC_WEAPON)
    );
    expect(tracker.current.combat.health?.damage).toEqual({ mine: 28, others: 3 });
    expect(tracker.current.tally.dealt.proc.hits).toBe(1);
  });

  /*
   * And two of them where the realm says two: the pair is per *item*, so a
   * character wielding a second proccing thing fires a second one off the same
   * blow. The ceiling is read, never assumed to be one.
   */
  it('takes both where the kit carries two', () => {
    const tracker = play(
      [
        '[HP=148/MA=20]:',
        'You are carrying shimmering longsword (Weapon Hand), spark ring (Finger)',
        'You have no keys.',
        'Wealth: 0 copper farthings',
        'Encumbrance: 500/3360 - None [14%]',
        '[HP=148/MA=20]:',
        ...CAVE,
        'You slash fierce cave worm for 25 damage!',
        SPARK,
        SPARK
      ],
      realmWithWeapon(PROC_WEAPON, [
        [114, 20],
        [43, 170]
      ])
    );
    expect(tracker.current.combat.health?.damage).toEqual({ mine: 31, others: 0 });
    expect(tracker.current.tally.dealt.proc).toEqual({ hits: 2, damage: 6, least: 3, most: 3 });
  });
});

/**
 * `look <mob>` is the only statement of a monster's health this server makes,
 * and the sentence it makes it in names nothing: `He appears to be severely
 * wounded.` So the binding is the command it answers, and getting that wrong
 * puts one monster's condition on another's bar.
 */
describe('re-anchoring an estimate from a look', () => {
  const engage = (...steps: Step[]): Step[] => [
    '[HP=98/MA=50]:',
    'Name: Vaelor    Lives/CP: 3/12',
    '*Combat Engaged*',
    ...steps
  ];

  it('pulls an estimate back up when the monster has healed', () => {
    /*
     * The regeneration case. Mobs heal on a server tick and nothing announces
     * it, so an estimate built from damage alone only falls — here to 1/12 —
     * while the server reports the monster is over half.
     */
    const tracker = play(
      engage(
        'You slash the giant rat for 11 damage!',
        { send: 'look giant rat' },
        'giant rat',
        'A mangy thing with too many teeth.',
        'He appears to be heavily wounded.'
      ),
      undefined,
      testLore({ 'giant rat': 12 })
    );
    const health = tracker.current.combat.health;
    expect(health?.observed).toBe('heavily wounded');
    expect(health?.remaining).toBeCloseTo(0.5);
  });

  /* Damage after the look continues from the corrected figure, not from zero. */
  it('carries on from the corrected figure', () => {
    const tracker = play(
      engage(
        'You slash the giant rat for 11 damage!',
        { send: 'look giant rat' },
        'He appears to be heavily wounded.',
        'You slash the giant rat for 3 damage!'
      ),
      undefined,
      testLore({ 'giant rat': 12 })
    );
    expect(tracker.current.combat.health?.remaining).toBeCloseTo(0.5 - 3 / 12);
  });

  /*
   * The failure the binding exists to prevent: a player who looked at the other
   * monster in the room, shown its condition on the bar of the one they are
   * fighting — wrong in the reassuring direction.
   */
  it('never puts one monster’s condition on another’s bar', () => {
    const tracker = play(
      engage(
        'You slash the giant rat for 11 damage!',
        { send: 'look lashworm' },
        'He appears to be unwounded.'
      ),
      undefined,
      testLore({ 'giant rat': 12, lashworm: 15 })
    );
    expect(tracker.current.combat.health?.observed).toBeNull();
    expect(tracker.current.combat.health?.remaining).toBeCloseTo(1 / 12);
  });

  /* A wound line with no look behind it describes nothing this client can name. */
  it('drops a wound line it cannot bind', () => {
    const tracker = play(
      engage('You slash the giant rat for 11 damage!', 'He appears to be unwounded.'),
      undefined,
      testLore({ 'giant rat': 12 })
    );
    expect(tracker.current.combat.health?.observed).toBeNull();
  });

  /*
   * The abbreviation case, and the one that was actually on screen: `l du`
   * against the arena's practice dummy. The server resolves an argument as a
   * prefix — that is why players type that way — so a band filed under the
   * typed text lands on a ledger no blow ever touches, and the card kept
   * showing `0/32000 CRITICAL` while the same screen said *slightly wounded*.
   */
  it('binds a look through the abbreviation the player typed', () => {
    const tracker = play(
      [
        '[HP=98/MA=50]:',
        'Also here: practice dummy.',
        'Obvious exits: north',
        '*Combat Engaged*',
        'You punch practice dummy for 11 damage!',
        { send: 'l du' },
        'He appears to be slightly wounded.'
      ],
      undefined,
      testLore({ 'practice dummy': 12 })
    );
    const health = tracker.current.combat.health;
    expect(health?.observed).toBe('slightly wounded');
    expect(health?.remaining).toBeCloseTo(0.85);
  });

  /*
   * A monster's name modifier is a word hung on the front, and a look answers
   * to the base name the same way an attack does.
   */
  it('binds a look through a name modifier', () => {
    const tracker = play(
      [
        '[HP=98/MA=50]:',
        'Also here: small giant rat.',
        'Obvious exits: north',
        '*Combat Engaged*',
        'You slash the small giant rat for 11 damage!',
        { send: 'look giant rat' },
        'He appears to be heavily wounded.'
      ],
      undefined,
      testLore({ 'small giant rat': 12 })
    );
    expect(tracker.current.combat.health?.observed).toBe('heavily wounded');
  });

  /*
   * The typed text may span a word boundary: `Misc.IsMatch` boundary-checks
   * only where the match *starts*, never where it ends. A rule that split the
   * name into words and tested each would refuse this, and the server does not.
   */
  it('binds a look through an abbreviation that spans a space', () => {
    const tracker = play(
      [
        '[HP=98/MA=50]:',
        'Also here: practice dummy.',
        'Obvious exits: north',
        '*Combat Engaged*',
        'You punch practice dummy for 11 damage!',
        { send: 'l practice du' },
        'It appears to be slightly wounded.'
      ],
      undefined,
      testLore({ 'practice dummy': 12 })
    );
    expect(tracker.current.combat.health?.observed).toBe('slightly wounded');
  });

  /*
   * A match that starts mid-word is not a match. `ummy` reaches nothing, so the
   * band is filed against the typed text and never lands on the dummy's bar —
   * the refusing direction, which is the safe one.
   */
  it('refuses a match that starts inside a word', () => {
    const tracker = play(
      [
        '[HP=98/MA=50]:',
        'Also here: practice dummy.',
        'Obvious exits: north',
        '*Combat Engaged*',
        'You punch practice dummy for 11 damage!',
        { send: 'l ummy' },
        'It appears to be unwounded.'
      ],
      undefined,
      testLore({ 'practice dummy': 12 })
    );
    expect(tracker.current.combat.health?.observed).toBeNull();
  });

  /*
   * An exact name wins outright over a boundary match, and not merely by being
   * first in the list. The server compares `==` across every candidate and
   * *clears* what it had accumulated on a hit, so a room holding both `rat` and
   * `giant rat` resolves a typed `rat` to `rat` — even though `giant rat` is
   * listed first and matches the boundary rule at its second word.
   */
  it('prefers an exact name over a boundary match listed before it', () => {
    const tracker = play(
      [
        '[HP=98/MA=50]:',
        'Also here: giant rat, rat.',
        'Obvious exits: north',
        '*Combat Engaged*',
        'You slash rat for 3 damage!',
        { send: 'l rat' },
        'He appears to be heavily wounded.'
      ],
      undefined,
      testLore({ rat: 12, 'giant rat': 40 })
    );
    const health = tracker.current.combat.health;
    expect(health?.name).toBe('rat');
    expect(health?.observed).toBe('heavily wounded');
  });

  /*
   * The look is bound to the room it was *asked* in, not the room its answer
   * arrives in. A re-read can land between the two — the `refreshRounds`
   * backstop exists to make that happen — and resolving late would pin the band
   * onto whatever now answers to those letters. Here `du` means the dummy when
   * it is typed; by the time the sentence arrives the dummy is gone and a
   * `dune wolf` answers to `du` instead. The band must still be the dummy's.
   */
  it('binds a look to the room it was asked in, not the one that answers', () => {
    const tracker = play(
      [
        '[HP=98/MA=50]:',
        'Also here: practice dummy.',
        'Obvious exits: north',
        '*Combat Engaged*',
        'You punch practice dummy for 11 damage!',
        { send: 'l du' },
        // The room is re-read before the answer comes back, and it has changed.
        'Arena Practice Room',
        'Also here: dune wolf.',
        'Obvious exits: north',
        'It appears to be slightly wounded.'
      ],
      undefined,
      testLore({ 'practice dummy': 12, 'dune wolf': 30 })
    );
    const health = tracker.current.combat.health;
    expect(health?.name).toBe('practice dummy');
    expect(health?.observed).toBe('slightly wounded');
  });

  /*
   * A refused look answers nothing, so its queue entry has to go with it.
   * Left behind, the *next* wound sentence — about a different monster, in a
   * different room — binds to it. Both refusals take this path; the server
   * ships three spellings of the first and only one was ever matched.
   */
  it.each([
    ['You do not see du here!', 'the LookCommand spelling'],
    ["You don't see du here!", 'the exclamation spelling'],
    ["You don't see du here.", 'the captured spelling'],
    ['Please be more specific.  You could have meant any of these:', 'the ambiguity refusal']
  ])('drops a look the server refused with %s', (refusal, _what) => {
    /*
     * Two looks go out. The first is refused, so no sentence answers it; the
     * second is answered. Left in the queue, the refused look would consume
     * the *second* look's sentence — and the band the player asked about the
     * rat would be filed against the dummy, which is exactly the wrong-monster
     * failure the queue exists to prevent.
     */
    const tracker = play(
      [
        '[HP=98/MA=50]:',
        'Also here: practice dummy, giant rat.',
        'Obvious exits: north',
        '*Combat Engaged*',
        'You slash the giant rat for 3 damage!',
        { send: 'l du' },
        refusal,
        { send: 'l giant rat' },
        'He appears to be heavily wounded.'
      ],
      undefined,
      testLore({ 'practice dummy': 12, 'giant rat': 12 })
    );
    const health = tracker.current.combat.health;
    // The rat is what was engaged, and the band that arrived is the rat's.
    expect(health?.name).toBe('giant rat');
    expect(health?.observed).toBe('heavily wounded');
  });

  /*
   * `LookCommand` collapses an ambiguity by kind: exactly one matching player
   * beats any number of matching monsters. A look at a *player* prints no wound
   * sentence, so binding the monster here would leave the queue holding an
   * entry that the next unrelated wound line would answer.
   */
  it('does not bind a monster when the server would have looked at a player', () => {
    const tracker = play(
      [
        '[HP=98/MA=50]:',
        // The roster is what makes Ratface a person rather than an unknown:
        // capitalisation alone is deliberately not enough.
        '         Current Adventurers',
        '         ===================',
        '         Ratface               -  Apprentice',
        '[HP=98/MA=50]:',
        'Also here: Ratface, giant rat.',
        'Obvious exits: north',
        '*Combat Engaged*',
        'You slash the giant rat for 3 damage!',
        // Both `Ratface` and `giant rat` answer to `rat`, and the player wins
        // outright — so the server looks at Ratface and says nothing about a
        // wound. Exactly one monster matches too, which is what makes this
        // test discriminating: without the player branch the rat is bound.
        { send: 'l rat' },
        'He appears to be unwounded.'
      ],
      undefined,
      testLore({ 'giant rat': 12 })
    );
    expect(tracker.current.combat.health?.observed).toBeNull();
  });

  /* Walking away invalidates an unanswered look: that room is behind you. */
  it('forgets an unanswered look once the character moves', () => {
    const tracker = play(
      engage(
        'You slash the giant rat for 11 damage!',
        { send: 'look giant rat' },
        { send: 'n' },
        'He appears to be unwounded.'
      ),
      undefined,
      testLore({ 'giant rat': 12 })
    );
    expect(tracker.current.combat.health?.observed).toBeNull();
  });
});

/**
 * What a fight teaches, and the two ways it could teach something false.
 *
 * The death sentence itself is realm data (`MobType.DeathMessage`), so there is
 * no phrase to match on that survives the next realm — experience is the
 * nearest thing to an announcement, and it is not exact.
 */
describe('learning a monster’s health by fighting it', () => {
  const engage = (...lines: string[]): string[] => [
    '[HP=98/MA=50]:',
    'Name: Vaelor    Lives/CP: 3/12',
    '*Combat Engaged*',
    ...lines
  ];

  it('records the total it took to kill, once the fight is over', () => {
    const lore = testLore();
    play(
      engage(
        'You slash the thing for 40 damage!',
        'Borin cleaves the thing for 25 damage!',
        'You gain 300 experience.',
        '*Combat Off*'
      ),
      undefined,
      lore
    );
    expect(lore.entries.get('thing')?.kill).toBe(65);
    expect(lore.entries.get('thing')?.kills).toBe(1);
  });

  /*
   * A party member's kill credits this character with experience too. Charging
   * that to whatever this character happened to be swinging at would record a
   * live monster's part-total as what it took to kill it — permanently, because
   * the estimator is a minimum. A monster that goes on taking blows did not die.
   */
  it('drops a suspected death the next blow disproves', () => {
    const lore = testLore();
    play(
      engage(
        'You slash the thing for 40 damage!',
        'You gain 300 experience.',
        'You slash the thing for 30 damage!',
        '*Combat Off*'
      ),
      undefined,
      lore
    );
    expect(lore.entries.get('thing')?.kill).toBeNull();
    // Still a floor: it absorbed 70 and was standing when the fight ended.
    expect(lore.entries.get('thing')?.survived).toBe(70);
  });

  /*
   * Walking in on somebody else's fight and landing the last blow yields a
   * total far below the monster's real health — and a minimum estimator keeps
   * an undercount for good. The first blow being somebody else's is the one
   * signal available that there was a fight before this client was watching.
   */
  it('refuses to learn a kill from a fight it did not see the start of', () => {
    const lore = testLore();
    play(
      engage(
        'Borin cleaves the thing for 5 damage!',
        'You slash the thing for 3 damage!',
        'You gain 300 experience.',
        '*Combat Off*'
      ),
      undefined,
      lore
    );
    // Nothing at all, rather than a low number written down as the answer.
    expect(lore.entries.get('thing')).toBeUndefined();
  });

  it('records what a monster survived as a floor under its health', () => {
    const lore = testLore();
    play(engage('You slash the thing for 90 damage!', '*Combat Off*'), undefined, lore);
    expect(lore.entries.get('thing')).toEqual(
      expect.objectContaining({ kill: null, survived: 90 })
    );
  });

  /* A socket that closed mid-fight says nothing about whether anything lived. */
  it('learns nothing from a fight a disconnection ended', () => {
    const lore = testLore();
    const tracker = play(engage('You slash the thing for 90 damage!'), undefined, lore);
    tracker.leaveRealm();
    expect(lore.entries.size).toBe(0);
  });
});

/*
 * What the client learns when the realm disagrees with the data it shipped.
 *
 * The whole value of this is in what it *refuses* to write down: a record kept
 * against a character is only worth having if everything in it is a fact, and
 * the ordinary case — a known room, a known exit, a known destination — is the
 * overwhelming majority of every walk.
 */
describe('learning what the realm data does not have', () => {
  const CLIFF = { m: 1, r: 10, n: 'Cliff Top', x: { n: { m: 1, r: 11 } } };
  const NORTH = { m: 1, r: 11, n: 'North Meadow', x: { s: { m: 1, r: 10 } } };
  /** Reachable in the data from nowhere: the ledge is a room with no way in. */
  const LEDGE = { m: 1, r: 12, n: 'Narrow Ledge', x: { u: { m: 1, r: 10 } } };

  function learningWorld(): WorldGraph {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-memory-'));
    const file = path.join(dir, 'rooms.jsonl.gz');
    const header = JSON.stringify({
      v: 4,
      source: 'test',
      rooms: 3,
      generatedAt: 'x',
      spells: [{ id: 1, n: 'vile ward', short: 'vlwa' }]
    });
    fs.writeFileSync(
      file,
      zlib.gzipSync(
        [header, JSON.stringify(CLIFF), JSON.stringify(NORTH), JSON.stringify(LEDGE)].join('\n') +
          '\n'
      )
    );
    const graph = WorldGraph.load(file);
    fs.rmSync(dir, { recursive: true, force: true });
    return graph;
  }

  /** A tracker that records what it learns, so a test can read it back. */
  function learner(): {
    tracker: CharacterTracker;
    found: Discovery[];
    feed: (lines: string[]) => void;
    send: (command: string) => void;
  } {
    const classifier = new Classifier();
    const found: Discovery[] = [];
    const tracker = new CharacterTracker(learningWorld(), undefined, (discovery) =>
      found.push(discovery)
    );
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
    /*
     * In the realm before anything else. Nothing typed at a login menu can be a
     * way through the realm, and one of the things typed there is a password —
     * so the tracker only holds an unmodelled command while the status line
     * says the character is playing.
     */
    feed(['[HP=100]: ']);
    return { tracker, found, feed, send };
  }

  const AT_CLIFF = ['Cliff Top', 'Obvious exits: north'];
  const AT_NORTH = ['North Meadow', 'Obvious exits: south'];
  const AT_LEDGE = ['Narrow Ledge', 'Obvious exits: up'];

  it('says nothing about an ordinary step the data already has', () => {
    const { found, feed, send } = learner();
    feed(['Location:            1,10', ...AT_CLIFF]);
    send('n');
    feed(AT_NORTH);
    expect(found).toEqual([]);
  });

  /*
   * The example this exists for: a text exit, which is room data rather than a
   * command, and therefore has no entry in the server's command table
   * (`shared/commands.ts`). That absence is the whole test — `climb cliff`
   * reaches this because nothing in `Commands.cs` claims the word `climb`.
   *
   * `jump cliff` reads more naturally and is the wrong example: `jump` **is**
   * in the table, as `Jumpkick`, so typing it aims a kick at something called
   * cliff rather than going anywhere. Losing that one is the safe direction to
   * be wrong in — a missed discovery, rather than a route written into a
   * permanent file that nobody can walk.
   */
  it('learns a text exit the realm data does not have', () => {
    const { found, feed, send } = learner();
    feed(['Location:            1,10', ...AT_CLIFF]);
    send('climb cliff');
    feed(AT_LEDGE);

    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({
      reason: 'unknown-exit',
      from: '1/10',
      fromName: 'Cliff Top',
      command: 'climb cliff',
      to: '1/12',
      name: 'Narrow Ledge'
    });
  });

  /*
   * The failure this replaced. Both of these went into a real character's
   * permanent record in one evening, and neither is a way through anything.
   */
  it('learns nothing from a command the realm cannot move anybody with', () => {
    const { found, feed, send } = learner();
    feed(['Location:            1,10', ...AT_CLIFF]);
    // `l` reprints the room you are standing in, so the room that arrives is
    // the room you were already in — which taught the client that looking
    // leads from a room to itself.
    send('l');
    feed(AT_LEDGE);
    expect(found).toEqual([]);
  });

  it('learns nothing from a `sys` teleport', () => {
    const { found, feed, send } = learner();
    feed(['Location:            1,10', ...AT_CLIFF]);
    // `sys go 1 12` really does move the character — along no edge, by room
    // number, and only for somebody who has the command.
    send('sys go 1 12');
    feed(AT_LEDGE);
    expect(found).toEqual([]);
  });

  it('learns a compass exit the data does not have', () => {
    const { found, feed, send } = learner();
    feed(['Location:            1,10', ...AT_CLIFF]);
    // The data says Cliff Top goes north and nowhere else.
    send('d');
    feed(AT_LEDGE);
    expect(found[0]).toMatchObject({ reason: 'unknown-exit', command: 'd', to: '1/12' });
  });

  it('learns a room the realm data does not have at all, and keeps its exits', () => {
    const { found, feed, send } = learner();
    feed(['Location:            1,10', ...AT_CLIFF]);
    send('ne');
    feed(['Hidden Hollow', 'Obvious exits: south, west']);

    expect(found[0]).toMatchObject({
      reason: 'unknown-room',
      from: '1/10',
      command: 'ne',
      to: null,
      name: 'Hidden Hollow'
    });
    // The exits are the only description of a room the data does not have, so
    // they are the part worth keeping.
    expect(found[0]?.exits).toEqual(['s', 'w']);
  });

  it('says nothing when it does not know where it was standing', () => {
    // An edge from nowhere is not an edge, and writing one down against a
    // character would be a permanent record of a guess. Starting in a room the
    // realm data does not have is the honest version of "we do not know": the
    // client has a name and no coordinates, and nothing moved it there.
    const { tracker, found, feed, send } = learner();
    feed(['Hidden Hollow', 'Obvious exits: south']);
    expect(tracker.current.room.map).toBeNull();
    send('jump cliff');
    feed(AT_LEDGE);
    expect(found).toEqual([]);
  });

  /*
   * The reported failure, replayed from the transcript that produced it.
   *
   *     nw
   *     The small baby green dragon breathes a cloud of poison on you for 91 damage!
   *     You drop to the ground!
   *     You have been killed!
   *     But, due to a miracle, you have been saved.
   *     You have 41 lives left.
   *     Temple, Halls of the Dead
   *     Obvious exits: up
   *     │ Learned: "nw" leads from Darkwood Forest to Temple, Halls of the Dead.
   *
   * That line went into a permanent per-character file and would have been
   * offered to every route planned afterwards. A death is a teleport with no
   * destination in it: the realm moves the character, and the move that was
   * outstanding is about a room that will never arrive.
   */
  it('learns nothing from the room a death moved the character to', () => {
    const { found, feed, send } = learner();
    feed(['Location:            1,10', ...AT_CLIFF]);
    send('d');
    feed(['You drop to the ground!', 'You have been killed!']);
    feed(['But, due to a miracle, you have been saved.', 'You have 41 lives left.']);
    feed(AT_LEDGE);
    expect(found).toEqual([]);
  });

  /*
   * The positive control for the assertion above. `d` from Cliff Top to Narrow
   * Ledge is an edge the realm data does not have, and it *is* learned — so the
   * empty list above is the death being read, not the transcript failing to
   * reach the learner at all.
   */
  it('learns the same step when nothing killed the character', () => {
    const { found, feed, send } = learner();
    feed(['Location:            1,10', ...AT_CLIFF]);
    send('d');
    feed(AT_LEDGE);
    expect(found[0]).toMatchObject({ reason: 'unknown-exit', command: 'd' });
  });

  /*
   * OCI `2026-12-10_21-50-23_festus.mudcap.jsonl`, t=1227370: Festus cast vile
   * ward aboard the Swiftwind and the boat landed 24 s later.
   *
   *     │ Learned: "vlwa" leads from Aboard the Swiftwind, Crew Quarters to Shoreline, Sandy Beach.
   */
  it("learns nothing from a spell's own word, whenever the next room arrives", () => {
    const { found, feed, send } = learner();
    feed(['Location:            1,10', ...AT_CLIFF]);
    send('vlwa');
    feed(['vlwa', 'You cast vile ward, and Festus is surrounded by a dark glow!', '[HP=100]: ']);
    feed(['A crewman rows you to a deserted beach, where you disembark.', ...AT_LEDGE]);
    expect(found).toEqual([]);
  });

  /*
   * The same landing after a word no spell answers to: a text exit's room
   * follows its echo within half a second (`parse.textExitMs`), and this one
   * is the boat's. With no wait it is learned, which is the positive control.
   */
  it('learns nothing from a room that arrives long after an unnamed word was answered', () => {
    vi.useFakeTimers();
    try {
      for (const [wait, learned] of [
        [0, 1],
        [24_000, 0]
      ] as const) {
        const { found, feed, send } = learner();
        feed(['Location:            1,10', ...AT_CLIFF]);
        send('pull rope');
        feed(['pull rope', 'You pull the rope.', '[HP=100]: ']);
        vi.advanceTimersByTime(wait);
        feed(['A crewman rows you to a deserted beach, where you disembark.', ...AT_LEDGE]);
        expect(found).toHaveLength(learned);
      }
    } finally {
      vi.useRealTimers();
    }
  });

  /*
   * And the count the server states while it is at it. The stat sheet's
   * `Lives/CP:` establishes the figure; this keeps it true without a command.
   */
  it('reads the lives left off the death itself', () => {
    const { tracker, feed } = learner();
    feed(['You have been killed!', 'You have 41 lives left.']);
    expect(tracker.current.progress.lives).toBe(41);
  });

  it('says nothing when nothing was typed', () => {
    // A room can arrive because somebody else opened a door. That is not a way
    // this character found.
    const { found, feed } = learner();
    feed(['Location:            1,10', ...AT_CLIFF, ...AT_LEDGE]);
    expect(found).toEqual([]);
  });

  it('attributes nothing when two commands went out before the room came back', () => {
    const { found, feed, send } = learner();
    feed(['Location:            1,10', ...AT_CLIFF]);
    send('pull lever');
    send('climb cliff');
    feed(AT_LEDGE);
    // One slot, deliberately: which of the two moved the character is a
    // question nobody can answer, and the record only holds answers.
    expect(found).toEqual([{ ...found[0], command: 'climb cliff' }]);
  });

  it('does not attribute a queued direction to the command before it', () => {
    const { found, feed, send } = learner();
    feed(['Location:            1,10', ...AT_CLIFF]);
    send('st');
    send('n');
    feed(AT_NORTH);
    expect(found).toEqual([]);
  });

  it('holds nothing typed before the character is in the realm', () => {
    // One of the things typed at a login menu is a password, and this file is
    // written to disk and read back next launch.
    const classifier = new Classifier();
    const found: Discovery[] = [];
    const tracker = new CharacterTracker(learningWorld(), undefined, (d) => found.push(d));
    let seq = 0;
    const feed = (lines: string[]): void => {
      for (const plain of lines) {
        seq += 1;
        const { block } = classifier.classify({
          seq,
          at: 1_700_000_000_000 + seq,
          text: plain,
          plain,
          terminator: 'newline'
        });
        tracker.apply(block);
      }
    };

    feed(['Please enter your password: ']);
    tracker.observeCommand('hunter2');
    feed(['Location:            1,10', ...AT_CLIFF, '[HP=100]: ']);
    feed(AT_LEDGE);
    expect(found).toEqual([]);
  });

  it('says nothing about a look that did not move anybody', () => {
    const { found, feed, send } = learner();
    feed(['Location:            1,10', ...AT_CLIFF]);
    send('l');
    feed(AT_CLIFF);
    expect(found).toEqual([]);
  });
});

/*
 * The shop half of the realm memory.
 *
 * Answerable *without* a capture of the `list` output, which is what had
 * blocked it: the buying sentence is already parsed, the room already resolves,
 * and the realm data already says which shop the room holds and what it stocks.
 */
describe('learning what a shop stocks that the realm data does not', () => {
  const MARKET = { m: 1, r: 20, n: 'Market Square', x: {}, s: 4 };
  /** A room whose shop the realm data has no stock for. */
  const BACKSTREET = { m: 1, r: 21, n: 'Backstreet Stall', x: {}, s: 9 };
  const PLAIN = { m: 1, r: 22, n: 'Empty Lot', x: {} };

  function shopWorld(): WorldGraph {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-shopmem-'));
    const file = path.join(dir, 'rooms.jsonl.gz');
    const header = JSON.stringify({
      v: 4,
      source: 'test',
      rooms: 3,
      generatedAt: 'x',
      items: [{ id: 12, n: 'lantern' }],
      shops: [{ id: 4, n: 'General Store', items: [12] }]
    });
    fs.writeFileSync(
      file,
      zlib.gzipSync(
        [header, JSON.stringify(MARKET), JSON.stringify(BACKSTREET), JSON.stringify(PLAIN)].join(
          '\n'
        ) + '\n'
      )
    );
    const graph = WorldGraph.load(file);
    fs.rmSync(dir, { recursive: true, force: true });
    return graph;
  }

  function shopper(): { found: Discovery[]; feed: (lines: string[]) => void } {
    const classifier = new Classifier();
    const found: Discovery[] = [];
    const tracker = new CharacterTracker(shopWorld(), undefined, (d) => found.push(d));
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
    feed(['[HP=100]: ']);
    return { found, feed };
  }

  const IN_MARKET = ['Location:            1,20', 'Market Square', 'Obvious exits: north'];

  it('says nothing when the shop is selling what the realm says it sells', () => {
    const { found, feed } = shopper();
    feed([...IN_MARKET, 'You just bought lantern for 4 copper farthings.']);
    expect(found).toEqual([]);
  });

  it('writes down something the realm data does not list the shop as stocking', () => {
    const { found, feed } = shopper();
    feed([...IN_MARKET, 'You just bought brass lantern for 9 copper farthings.']);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({
      reason: 'unknown-stock',
      from: '1/20',
      fromName: 'General Store',
      name: 'brass lantern',
      to: null
    });
  });

  /*
   * No stock recorded is not "stocks nothing": it is a shop the realm data
   * cannot speak for, and every purchase there would otherwise be a finding.
   */
  it('says nothing in a shop the realm data has no stock for', () => {
    const { found, feed } = shopper();
    feed([
      'Location:            1,21',
      'Backstreet Stall',
      'Obvious exits: north',
      'You just bought anything at all for 1 copper farthings.'
    ]);
    expect(found).toEqual([]);
  });

  it('says nothing in a room that is not a shop', () => {
    const { found, feed } = shopper();
    feed([
      'Location:            1,22',
      'Empty Lot',
      'Obvious exits: north',
      'You just bought a rumour for 1 copper farthings.'
    ]);
    expect(found).toEqual([]);
  });

  /* Compared the way items are compared everywhere else, so an article cannot
     make a listed item look unlisted. */
  it('matches the listing however the article is spelled', () => {
    const { found, feed } = shopper();
    feed([...IN_MARKET, 'You just bought a lantern for 4 copper farthings.']);
    expect(found).toEqual([]);
  });
});

/*
 * A shop trip, and what the pack looks like afterwards.
 *
 * Captured from the live realm, where a starter shop sells and buys back for
 * nothing:
 *
 *     [HP=34]:bu quar
 *     You just bought quarterstaff for 0 copper farthings.
 *     [HP=34]:sell qua
 *     You sold quarterstaff for 0 copper farthings.
 */
describe('buying and selling move an item without asking again', () => {
  const feeder = () => {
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

  it('adds what was bought', () => {
    const { tracker, feed } = feeder();
    feed('You just bought quarterstaff for 0 copper farthings.');
    expect(tracker.current.inventory.items.map((i) => i.name)).toContain('quarterstaff');
  });

  it('removes what was sold', () => {
    const { tracker, feed } = feeder();
    feed('You just bought quarterstaff for 0 copper farthings.');
    feed('You sold quarterstaff for 0 copper farthings.');
    expect(tracker.current.inventory.items).toEqual([]);
  });

  /*
   * The shop has it, not the floor. Putting it in the room's list would show an
   * item in the room that nobody in the room can pick up — which is the
   * difference between selling and dropping.
   */
  it('does not leave what was sold lying on the floor', () => {
    const { tracker, feed } = feeder();
    feed('You just bought quarterstaff for 0 copper farthings.');
    feed('You sold quarterstaff for 0 copper farthings.');
    expect(tracker.current.room.items).toEqual([]);
  });

  it('sells something the listing wrote with its slot', () => {
    const { tracker, feed } = feeder();
    feed('[HP=34]:');
    feed('You are carrying quarterstaff (Weapon Hand)');
    feed('You have no keys.');
    feed('[HP=34]:');
    feed('You sold quarterstaff for 0 copper farthings.');
    expect(tracker.current.inventory.items).toEqual([]);
  });
});

/*
 * Banking: the vault states what it holds, and a round trip moves both figures.
 *
 * Captured live at the Bank of Godfrey (2026-08-29 and 2026-08-30):
 *
 *     [HP=334/KAI=27]:deposit 102351
 *     You deposit 102351 copper farthings.
 *     [HP=334/KAI=27]:bank
 *     Your balance at Bank of Godfrey is:
 *     On deposit: 310335 copper farthings [3,103.35 gold crowns]
 *     [HP=334/KAI=27]:You withdrew 20000 copper farthings.
 *
 * The last of those is one framed line carrying two facts — the server put no
 * repaint between the prompt and the sentence — which is why the feeder below
 * applies the classifier's `tail` as well as its block.
 *
 * And the same record on MajorMUD (captures/007:114), which spells the header
 * differently in both of the two ways it can:
 *
 *     Your balance at The Bank of Godfrey (#8) is:
 *     On deposit: 57137 copper farthings
 */
describe('a bank states what it holds, and only for itself', () => {
  const feeder = () => {
    const classifier = new Classifier();
    const tracker = new CharacterTracker();
    let seq = 0;
    const feed = (text: string): void => {
      seq += 1;
      const { block, batch, tails } = classifier.classify({
        seq,
        at: 1_700_000_000_000 + seq,
        text,
        plain: text,
        terminator: 'newline'
      });
      tracker.apply(block);
      if (batch) tracker.apply(batch, batch.rows);
      // The prompt first, then what the server printed after it — the order
      // `SessionManager.publishLine` uses, and the order the server wrote them.
      for (const tail of tails ?? []) tracker.apply(tail);
    };
    return { tracker, feed };
  };

  /*
   * The prompt is not decoration here. A batch closes on the status line — the
   * server having moved on is what says the record is whole — so a transcript
   * replayed without it leaves the batch open and nothing reaches the tracker.
   * Every capture has it; a test that omits it is testing a wire that does not
   * exist.
   */
  const balance = (feed: (t: string) => void, header: string, copper: string): void => {
    feed(header);
    feed(`On deposit: ${copper}`);
    feed('[HP=334/KAI=27]:');
  };

  const purse = (feed: (t: string) => void, copper: number): void => {
    feed('You are carrying sandals');
    feed('You have no keys.');
    feed(`Wealth: ${copper} copper farthings`);
    feed('Encumbrance: 868/4800 - Light [18%]');
    feed('[HP=334/KAI=27]:');
  };

  it('reads the balance the vault stated', () => {
    const { tracker, feed } = feeder();
    balance(
      feed,
      'Your balance at Bank of Godfrey is:',
      '310335 copper farthings [3,103.35 gold crowns]'
    );
    expect(tracker.current.banks).toEqual([
      { shop: null, name: 'Bank of Godfrey', copper: 310335, at: expect.any(Number) }
    ]);
  });

  /*
   * The bracketed figure is the server's own arithmetic over the same total,
   * exactly as `Wealth:` is over the five denominations. Keeping it would be a
   * second copy of one fact, and it is the *separated* one — reading it as the
   * balance would make 310335 into 3.
   */
  it('keeps the copper and never the conversion beside it', () => {
    const { tracker, feed } = feeder();
    balance(
      feed,
      'Your balance at Bank of Godfrey is:',
      '310335 copper farthings [3,103.35 gold crowns]'
    );
    expect(tracker.current.banks[0]?.copper).toBe(310_335);
  });

  /*
   * MajorMUD prints `The` and the realm's own shop id; GreaterMUD prints
   * neither. Left in the name, `(#8)` would make one vault into two.
   */
  it('lifts the shop id out of the name and drops the article', () => {
    const { tracker, feed } = feeder();
    balance(feed, 'Your balance at The Bank of Godfrey (#8) is:', '57137 copper farthings');
    expect(tracker.current.banks).toEqual([
      { shop: 8, name: 'Bank of Godfrey', copper: 57137, at: expect.any(Number) }
    ]);
  });

  /*
   * The inversion this state does not otherwise make. `bank` answers for the
   * vault the character is standing in and says nothing whatever about the
   * others, so replacing the list would empty a bank on the word of a command
   * that never mentioned it.
   */
  it('leaves every other bank alone', () => {
    const { tracker, feed } = feeder();
    balance(feed, 'Your balance at Bank of Godfrey is:', '310335 copper farthings');
    balance(feed, 'Your balance at Rhudaur Bank is:', '42 copper farthings');
    expect(tracker.current.banks.map((b) => [b.name, b.copper])).toEqual([
      ['Bank of Godfrey', 310_335],
      ['Rhudaur Bank', 42]
    ]);
  });

  it('replaces a vault\u2019s own figure rather than listing it twice', () => {
    const { tracker, feed } = feeder();
    balance(feed, 'Your balance at Bank of Godfrey is:', '310335 copper farthings');
    balance(feed, 'Your balance at The Bank of Godfrey (#8) is:', '400000 copper farthings');
    expect(tracker.current.banks).toEqual([
      { shop: 8, name: 'Bank of Godfrey', copper: 400_000, at: expect.any(Number) }
    ]);
  });

  /*
   * The vault under two spellings at once, which is what a character gets by
   * being read on one realm and then on a derivative that prints the id. The
   * id has to win over the whole list rather than over whichever row comes
   * first — otherwise the unided row is updated, the ided row is left behind,
   * and the card's total counts one vault twice.
   */
  it('folds a name-keyed row into the id that arrives for it', () => {
    const { tracker, feed } = feeder();
    balance(feed, 'Your balance at Bank of Godfrey is:', '50 copper farthings');
    balance(feed, 'Your balance at The Bank of Godfrey (#8) is:', '100 copper farthings');
    balance(feed, 'Your balance at The Bank of Godfrey (#8) is:', '999 copper farthings');
    expect(tracker.current.banks).toEqual([
      { shop: 8, name: 'Bank of Godfrey', copper: 999, at: expect.any(Number) }
    ]);
  });

  /* Two vaults that genuinely are two vaults stay two, ids or not. */
  it('keeps distinct vaults distinct', () => {
    const { tracker, feed } = feeder();
    balance(feed, 'Your balance at Bank of Godfrey (#8) is:', '50 copper farthings');
    balance(feed, 'Your balance at Bank of Albion (#185) is:', '100 copper farthings');
    expect(tracker.current.banks.map((b) => b.shop)).toEqual([8, 185]);
  });

  it('has no banks before one has answered', () => {
    const { tracker } = feeder();
    expect(tracker.current.banks).toEqual([]);
  });

  /*
   * A balance outlives the socket, because `bank` answers only for the counter
   * the character is standing at: a figure read in Godfrey is unreadable again
   * until somebody walks back there. The seeding happens at `reset()` and not
   * at `useVaults`, which is exactly where the realm's player registry is
   * seeded and for the same reason — a reconnect is a new session, and has to
   * be filled in like the first one.
   */
  it('restores what the banks said before this session, with the time they said it', () => {
    const kept = [{ shop: 8, name: 'Bank of Godfrey', copper: 310_335, at: 1_600_000_000_000 }];
    const { tracker } = feeder();

    tracker.useBelongings({
      ...NO_BELONGINGS,
      recallBanks: () => kept
    });
    tracker.reset();

    expect(tracker.current.banks).toEqual(kept);
  });

  /* Copied on the way in: a session must not be able to edit the record. */
  it('does not hand the store a reference into live state', () => {
    const kept = [{ shop: 8, name: 'Bank of Godfrey', copper: 310_335, at: 1_600_000_000_000 }];
    const { tracker, feed } = feeder();

    tracker.useBelongings({
      ...NO_BELONGINGS,
      recallBanks: () => kept
    });
    tracker.reset();
    balance(feed, 'Your balance at Bank of Godfrey is:', '999 copper farthings');

    expect(kept[0]?.copper).toBe(310_335);
  });

  it('writes a balance down the moment a vault states one', () => {
    const written: number[] = [];
    const { tracker, feed } = feeder();

    tracker.useBelongings({
      ...NO_BELONGINGS,
      rememberBanks: (banks) => written.push(banks.length)
    });
    balance(feed, 'Your balance at Bank of Godfrey is:', '310335 copper farthings');
    balance(feed, 'Your balance at Rhudaur Bank is:', '42 copper farthings');

    // The whole merged list each time, not the entry that moved: the merge is
    // `withBankBalance`'s and re-deriving it in the store would be a second
    // copy of the rule that decides when two printed names are one vault.
    expect(written).toEqual([1, 2]);
  });

  it('takes a deposit out of the purse', () => {
    const { tracker, feed } = feeder();
    purse(feed, 102_351);
    feed('You deposit 102351 copper farthings.');
    expect(tracker.current.inventory.wealth).toBe(0);
  });

  /*
   * The deposit's own sentence names no bank — but the `bank` that answered in
   * this room did, and the character has not moved since. That is the
   * maintained-listing shape: a command establishes the figure and the
   * sentences the server volunteers keep it true.
   */
  it('credits the vault named by the bank in this room', () => {
    const { tracker, feed } = feeder();
    balance(feed, 'Your balance at Bank of Godfrey is:', '310335 copper farthings');
    purse(feed, 102_351);
    feed('You deposit 102351 copper farthings.');
    expect(tracker.current.banks[0]?.copper).toBe(412_686);
    expect(tracker.current.inventory.wealth).toBe(0);
  });

  /*
   * And nothing at all when no bank has spoken here. The room is not a
   * substitute: it resolves to a bank shop only with a realm file loaded, the
   * room matched and a shop recorded for it, and crediting on that chain
   * attributes money to the wrong vault rather than to none.
   */
  it('credits nothing when no bank has answered in this room', () => {
    const { tracker, feed } = feeder();
    purse(feed, 102_351);
    feed('You deposit 102351 copper farthings.');
    expect(tracker.current.banks).toEqual([]);
    expect(tracker.current.inventory.wealth).toBe(0);
  });

  /*
   * The vault belongs to the room it answered in, exactly as a shop's listing
   * does. Walk to the next town and deposit without asking, and there is
   * nothing to credit — which is absence, not the wrong bank.
   */
  it('forgets the vault once the character has walked away', () => {
    const { tracker, feed } = feeder();
    balance(feed, 'Your balance at Bank of Godfrey is:', '310335 copper farthings');
    purse(feed, 102_351);
    feed('Silverwood Glade');
    feed('Obvious exits: north');
    feed('You deposit 102351 copper farthings.');
    expect(tracker.current.banks[0]?.copper).toBe(310_335);
    expect(tracker.current.inventory.wealth).toBe(0);
  });

  /*
   * The other half of the round trip, and the reason the classifier splits a
   * prompt's tail at all: this sentence arrives on the prompt's own framed
   * line, so for three phases no rule could see it (`logs/2026-08-30_23-00-16`).
   */
  it('reads a withdrawal the server glued to the prompt', () => {
    const { tracker, feed } = feeder();
    balance(feed, 'Your balance at Bank of Godfrey is:', '310335 copper farthings');
    purse(feed, 0);
    feed('[HP=334/KAI=27]:You withdrew 20000 copper farthings.');
    expect(tracker.current.inventory.wealth).toBe(20_000);
    expect(tracker.current.banks[0]?.copper).toBe(290_335);
  });

  /*
   * A vault cannot go below nothing. A balance that has drifted is a reading
   * to correct with one `bank`; a negative one is a bug wearing a number.
   */
  it('never draws a vault below zero', () => {
    const { tracker, feed } = feeder();
    balance(feed, 'Your balance at Bank of Godfrey is:', '100 copper farthings');
    feed('You withdrew 20000 copper farthings.');
    expect(tracker.current.banks[0]?.copper).toBe(0);
  });

  /*
   * Null is not zero. Depositing against a purse nobody has counted must not
   * invent the figure this transaction happened to name.
   */
  it('leaves an uncounted purse uncounted', () => {
    const { tracker, feed } = feeder();
    feed('You deposit 102351 copper farthings.');
    expect(tracker.current.inventory.wealth).toBeNull();
  });
});

/*
 * Putting something on and taking it off, which moves an item without moving
 * it anywhere: it was carried before and it is carried after.
 *
 * Captured whole, wrap included, and replayed line for line below:
 *
 *     [HP=34]:i
 *     You are carrying padded helm (Head), padded gloves (Hands), padded pants
 *     (Legs), padded boots (Feet), quarterstaff
 *     [HP=34]:ar qua
 *     You are now holding quarterstaff.
 *     [HP=34]:rem boo
 *     You have removed padded boots.
 *     [HP=34]:ar boo
 *     You are now wearing padded boots.
 *
 * The listing is the only line in that capture that names a slot. Everything
 * after it is a sentence about an item with no slot in it, which is why the
 * slot has to be remembered rather than read.
 */
describe('wearing and removing', () => {
  const feeder = () => {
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
    /** The capture's own listing, wrapped where the server wrapped it. */
    const listed = (): void => {
      feed('[HP=34]:');
      feed('You are carrying padded helm (Head), padded gloves (Hands), padded pants');
      feed('(Legs), padded boots (Feet), quarterstaff');
      feed('You have no keys.');
      feed('Wealth: 0 copper farthings');
      feed('Encumbrance: 260/3360 - None [7%]');
      feed('[HP=34]:');
    };
    return { tracker, feed, listed };
  };

  const item = (tracker: CharacterTracker, name: string) =>
    tracker.current.inventory.items.find((held) => held.name === name);

  it('splits the listing into a name and a slot', () => {
    const { tracker, listed } = feeder();
    listed();
    expect(tracker.current.inventory.items).toEqual([
      { name: 'padded helm', source: 'wire', slot: 'Head', equipped: true, charges: null },
      { name: 'padded gloves', source: 'wire', slot: 'Hands', equipped: true, charges: null },
      { name: 'padded pants', source: 'wire', slot: 'Legs', equipped: true, charges: null },
      { name: 'padded boots', source: 'wire', slot: 'Feet', equipped: true, charges: null },
      { name: 'quarterstaff', source: 'wire', slot: null, equipped: false, charges: null }
    ]);
  });

  /* Taking something off is not dropping it: it stays in the pack. */
  it('keeps a removed item, and only takes its slot away', () => {
    const { tracker, feed, listed } = feeder();
    listed();
    feed('You have removed padded boots.');
    expect(item(tracker, 'padded boots')).toEqual({
      name: 'padded boots',
      source: 'wire',
      slot: null,
      equipped: false,
      charges: null
    });
    expect(tracker.current.room.items).toEqual([]);
  });

  /*
   * The point of the whole exercise. `You are now wearing padded boots.` says
   * nothing about where the boots went; the listing said `(Feet)` before they
   * came off, so that is where they go back.
   */
  it('puts the slot back from what the listing said, with no second `i`', () => {
    const { tracker, feed, listed } = feeder();
    listed();
    feed('You have removed padded boots.');
    feed('You are now wearing padded boots.');
    expect(item(tracker, 'padded boots')).toEqual({
      name: 'padded boots',
      source: 'wire',
      slot: 'Feet',
      equipped: true,
      charges: null
    });
  });

  /*
   * And the honest half: a slot no listing has ever named is not invented. The
   * quarterstaff was bought after the last `i`, so the client knows it is in
   * use and does not know where.
   */
  it('says in use without naming a slot it has never been told', () => {
    const { tracker, feed, listed } = feeder();
    listed();
    feed('You are now holding quarterstaff.');
    expect(item(tracker, 'quarterstaff')).toEqual({
      name: 'quarterstaff',
      source: 'wire',
      slot: null,
      equipped: true,
      charges: null
    });
  });

  /* Wielding and wearing are one block type, so both reach the same consumer. */
  it('reads holding as equipping', () => {
    const { tracker, feed, listed } = feeder();
    listed();
    feed('You are now holding quarterstaff.');
    feed('You have removed quarterstaff.');
    expect(item(tracker, 'quarterstaff')?.equipped).toBe(false);
    feed('You are now holding quarterstaff.');
    expect(item(tracker, 'quarterstaff')?.equipped).toBe(true);
  });

  /*
   * Something worn before any listing has been asked for. Refusing to add it
   * would leave the card silent about an item the server has just confirmed the
   * character is holding — and the next `i` replaces the lot anyway.
   */
  it('adds something equipped that no listing has mentioned', () => {
    const { tracker, feed } = feeder();
    feed('[HP=34]:');
    feed('You are now wearing padded boots.');
    expect(tracker.current.inventory.items).toEqual([
      { name: 'padded boots', source: 'wire', slot: null, equipped: true, charges: null }
    ]);
  });

  /* A lit lantern is equipped by the same sentence family. */
  it('reads lighting something as equipping it', () => {
    const { tracker, feed } = feeder();
    feed('[HP=34]:');
    feed('You lit the lantern.');
    expect(item(tracker, 'lantern')?.equipped).toBe(true);
  });

  /* The remembered slot outlives the listing that taught it. */
  it('survives a listing that no longer mentions the item', () => {
    const { tracker, feed, listed } = feeder();
    listed();
    feed('You have removed padded boots.');
    feed('You dropped padded boots.');
    feed('You took padded boots.');
    feed('You are now wearing padded boots.');
    expect(item(tracker, 'padded boots')?.slot).toBe('Feet');
  });

  /* And the whole capture, in order, ending where it ended. */
  it('replays the capture', () => {
    const { tracker, feed, listed } = feeder();
    feed('You just bought quarterstaff for 0 copper farthings.');
    listed();
    feed('You are now holding quarterstaff.');
    feed('You have removed padded boots.');
    feed('You have removed quarterstaff.');
    feed('You are now holding quarterstaff.');
    feed('You are now wearing padded boots.');
    feed('You have removed padded boots.');
    feed('You are now wearing padded boots.');
    expect(tracker.current.inventory.items).toEqual([
      { name: 'padded helm', source: 'wire', slot: 'Head', equipped: true, charges: null },
      { name: 'padded gloves', source: 'wire', slot: 'Hands', equipped: true, charges: null },
      { name: 'padded pants', source: 'wire', slot: 'Legs', equipped: true, charges: null },
      { name: 'padded boots', source: 'wire', slot: 'Feet', equipped: true, charges: null },
      { name: 'quarterstaff', source: 'wire', slot: null, equipped: true, charges: null }
    ]);
  });
});

/*
 * A fight, written down.
 *
 * Nothing reads these yet, which is the point: every question worth asking
 * about how a character fights needs a record that predates the question. What
 * is asserted here is that the record carries the *conditions* as well as the
 * measurement — a damage figure without a level, a class and what was worn
 * cannot be compared with anything, and that is the whole reason it is a record
 * rather than a counter.
 */
describe('what a fight is written down as', () => {
  function fought(...lines: string[]): FightRecord[] {
    const written: FightRecord[] = [];
    play(
      [
        '[HP=30/MA=12]:',
        'Name: Vaelor    Lives/CP: 3/12',
        'Race: Kang        Exp: 261             Perception:     57',
        'Class: Mystic     Level: 1             Stealth:        46',
        'Hits:    30/34    Armour Class:  10/1  Thievery:        0',
        // A batch ends on a status line or not at all, so each of these needs
        // one behind it — the same courtesy the smoke fixture's own note asks
        // for, and for the same reason.
        '[HP=30/MA=12]:',
        'You are carrying quarterstaff (Weapon Hand), a rope.',
        '[HP=30/MA=12]:',
        '*Combat Engaged*',
        ...lines,
        '*Combat Off*'
      ],
      undefined,
      undefined,
      { record: (fight) => written.push(fight) }
    );
    return written;
  }

  it('records what it cost and what killed it', () => {
    const [fight] = fought(
      'You punch giant rat for 8 damage!',
      'The giant rat bites you for 2 damage!',
      'You punch giant rat for 6 damage!',
      'You gain 9 experience.'
    );
    expect(fight).toMatchObject({ mob: 'giant rat', mine: 14, others: 0, killed: true });
  });

  /* The conditions, which is what makes two records comparable at all. */
  it('records the character it was fought by', () => {
    const [fight] = fought('You punch giant rat for 8 damage!');
    expect(fight).toMatchObject({
      name: 'Vaelor',
      race: 'Kang',
      className: 'Mystic',
      level: 1,
      hpMax: 34
    });
  });

  /*
   * Worn and wielded only. What is merely in the pack changes nothing about a
   * fight except how much it weighs, and that is `encumbrance`.
   */
  it('records what was in use, and not what was merely carried', () => {
    const [fight] = fought('You punch giant rat for 8 damage!');
    expect(fight?.gear).toEqual([{ name: 'quarterstaff', slot: 'Weapon Hand' }]);
  });

  /*
   * The lore refuses to *learn* from a kill this client did not open, because a
   * minimum estimator that accepts an undercount keeps it for good. The record
   * has no such problem: it carries the flag, so whoever reads it later decides
   * — and a fight thrown away here is one nobody can ever ask about.
   */
  it('records a fight it joined halfway, and says it joined halfway', () => {
    const [fight] = fought(
      'Grimjaw slashes the giant rat for 20 damage!',
      'You punch giant rat for 3 damage!',
      'You gain 9 experience.'
    );
    expect(fight).toMatchObject({ opened: false, mine: 3, others: 20, killed: true });
  });

  /* Todo 152: what a party member deals a round is measured off whose blows these were. */
  it('records what each other player named dealt', () => {
    const [fight] = fought(
      'You punch giant rat for 3 damage!',
      'Grimjaw slashes the giant rat for 20 damage!',
      'Grimjaw slashes the giant rat for 5 damage!',
      'Soul smashes the giant rat for 4 damage!'
    );
    expect(fight?.struckBy).toEqual({ grimjaw: 25, soul: 4 });
    // Positive control: alone, there is nobody to name.
    expect(fought('You punch giant rat for 8 damage!')[0]?.struckBy).toBeUndefined();
  });

  /* Todo 20261020-1654-01: the party recap's swings, and who landed the last blow. */
  it("records each attacker's swings and the killing blow", () => {
    const [fight] = fought(
      'The following people are in your travel party:',
      '  Vaelor                        (Mystic)              [H:100%]  - Frontrank',
      '  Grimjaw                       (Warrior)             [H:100%]  - Frontrank',
      '[HP=30/MA=12]:',
      'You punch giant rat for 3 damage!',
      'Grimjaw critically slashes the giant rat for 20 damage!',
      'Grimjaw swings at giant rat!',
      'You critically punch giant rat for 9 damage!',
      'You gain 9 experience.'
    );
    expect(fight?.strikes).toEqual({
      vaelor: { hits: 2, crits: 1, backstabs: 0, misses: 0, most: 9 },
      grimjaw: { hits: 1, crits: 1, backstabs: 0, misses: 1, most: 20 }
    });
    expect(fight).toMatchObject({ killed: true, killingBlow: 'vaelor', party: ['Grimjaw'] });
  });

  /* An invitation is not membership: the invited player's blows count outside the party. */
  it('keeps an invited player out of the party it writes down', () => {
    const [fight] = fought(
      'The following people are in your travel party:',
      '  Vaelor                        (Mystic)              [H:100%]  - Frontrank',
      '  Grimjaw                       (Warrior)             [H:100%]  - Frontrank',
      '  Soul Guardian                 (Warrior)    [Invited]',
      '[HP=30/MA=12]:',
      'You punch giant rat for 3 damage!',
      'Grimjaw slashes the giant rat for 5 damage!',
      'You gain 9 experience.'
    );
    expect(fight?.party).toEqual(['Grimjaw']);
  });

  it('writes nothing for a fight in which nothing was hit', () => {
    expect(fought('The giant rat swings at you.')).toEqual([]);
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

describe('the opening of a PvP fight', () => {
  it('puts the attacker in the room and in attackers a round before any damage', () => {
    const t = play(['[HP=159]:', 'Rend moves to attack you!']);
    expect(t.current.combat.attackers).toEqual(['Rend']);
    expect(names(t.current.room.occupants)).toContain('Rend');
  });

  it('names a guessed attacker only when the roster or the room can vouch for it', () => {
    // `Acid burns you` has the shape of a player's blow, and names nobody.
    const acid = play(['[HP=38/MA=10]:', 'Acid burns you for 1 damage!']);
    expect(acid.current.combat.attackers).toEqual([]);
    expect(acid.current.combat.blows).toBe(1);
    // A hidden player who just opened on you is on the realm roster.
    const rend = play([
      '[HP=159]:',
      '             Current Adventurers',
      '             ===================',
      '             Rend                  -  Apprentice S',
      '[HP=159]:',
      'Rend surprise chops you for 59 damage!'
    ]);
    expect(rend.current.combat.attackers).toEqual(['Rend']);
  });

  it('changes nothing for somebody else’s fight', () => {
    const t = play(['[HP=159]:', 'Cercio moves to attack massive ice dragon.']);
    expect(t.current.combat.attackers).toEqual([]);
  });

  it('does not set this character’s target to a spell', () => {
    const t = play([
      '[HP=98/MA=50]:',
      '*Combat Engaged*',
      'You fire an acid jet at Thrag for 34 damage!'
    ]);
    expect(t.current.combat.target).toBeNull();
    expect(t.current.combat.blows).toBe(1);
  });

  it('takes a dead player out of the room and the fight', () => {
    const t = play([
      '[HP=159]:',
      'Rend moves to attack you!',
      'Rend drops to the ground!',
      'Rend is dead.'
    ]);
    expect(t.current.combat.attackers).toEqual([]);
    expect(names(t.current.room.occupants)).not.toContain('Rend');
  });

  /*
   * The player by the capital of the name; a monster nothing names is left
   * out, since the words before `at` can hold a two-word verb (todo 834).
   */
  it('puts the player of somebody else’s swing in the room, and adds no unnamed monster', () => {
    const t = play(['[HP=159]:', 'The giant wasp lunges at Caligula!']);
    expect(names(t.current.room.occupants)).toEqual(['Caligula']);
  });
});

describe('loot and listings from other realms', () => {
  it('puts dropped coins on the floor until the next look replaces them', () => {
    const t = play([
      '[HP=159]:',
      'Blah Blah',
      'Obvious exits: north',
      '18 gold drop to the ground.',
      '3 silver drop to the ground.'
    ]);
    /*
     * Coins are `room.cash` now, not rows in the item list: `18 gold` among
     * the items landed in the encumbrance count and read as something to
     * `get` by name. Two drops fold into one pile, and the total is the
     * measured ladder's.
     */
    expect(t.current.room.items).toEqual([]);
    expect(t.current.room.cash).toMatchObject({ gold: 18, silver: 3, totalCopper: 1830 });
  });

  it('reads the MajorMUD party listing with its middle rank and percentages', () => {
    const t = play([
      '[HP=100]:',
      'The following people are in your travel party:',
      '  Slayer OfSouls                 (Gypsy)      [M: 81%] [H: 76%]   - Midrank',
      '  Dungeon Breath                 (Paladin)    [M: 68%] [H: 84%]   - Frontrank',
      '[HP=100]:'
    ]);
    expect(t.current.party.members).toEqual([
      partyMember('Slayer', {
        className: 'Gypsy',
        health: 0.76,
        mana: 0.81,
        pool: 'MA',
        rank: 'mid'
      }),
      partyMember('Dungeon', {
        className: 'Paladin',
        health: 0.84,
        mana: 0.68,
        pool: 'MA',
        rank: 'front'
      })
    ]);
  });

  /* MajorMUD prints a kai class's column as `[K:`, and the card labels it so. */
  it('reads a kai column as kai', () => {
    const t = play([
      '[HP=100]:',
      'The following people are in your travel party:',
      '  Slayer OfSouls                 (Mystic)     [K:  2%] [H: 76%]   - Midrank',
      '  Dungeon Breath                 (Paladin)    [M: 68%] [H: 84%]   - Frontrank',
      '[HP=100]:'
    ]);
    expect(t.current.party.members.map((member) => [member.name, member.pool])).toEqual([
      ['Slayer', 'KAI'],
      ['Dungeon', 'MA']
    ]);
  });
});

describe('the pack listing, as captured buying from a shop', () => {
  it('reads a counted entry as that many instances, and a charge as its own field', () => {
    const t = play([
      '[HP=38/MA=10]:',
      'You are carrying torch (Readied/79), 2 scroll of magic missile',
      'You have no keys.',
      'Wealth: 0 copper farthings',
      'Encumbrance: 10/2400 - None [0%]',
      '[HP=38/MA=10]:'
    ]);
    expect(t.current.inventory.items).toEqual([
      { name: 'torch', source: 'wire', slot: 'Readied', equipped: true, charges: 79 },
      {
        name: 'scroll of magic missile',
        source: 'wire',
        slot: null,
        equipped: false,
        charges: null
      },
      {
        name: 'scroll of magic missile',
        source: 'wire',
        slot: null,
        equipped: false,
        charges: null
      }
    ]);
  });

  /*
   * `glowing pearl (Readied/0)` — Vaelor's real listing, 2026-08-27. The
   * server treats it as absent (`use glowing pearl` → `You don't have glowing
   * pearl.`), so zero is a fact worth keeping and is emphatically not the same
   * as "the listing did not count".
   */
  it('keeps a spent charge as zero rather than as nothing said', () => {
    const t = play([
      '[HP=38/MA=10]:',
      'You are carrying glowing pearl (Readied/0), quarterstaff',
      'You have no keys.',
      'Wealth: 0 copper farthings',
      'Encumbrance: 10/2400 - None [0%]',
      '[HP=38/MA=10]:'
    ]);
    expect(t.current.inventory.items).toEqual([
      { name: 'glowing pearl', source: 'wire', slot: 'Readied', equipped: true, charges: 0 },
      { name: 'quarterstaff', source: 'wire', slot: null, equipped: false, charges: null }
    ]);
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
});

describe('sys go', () => {
  const HALL = { m: 1, r: 2147, n: "Newhaven, Adventurer's Guild", x: {} };
  const TWIN = { m: 2, r: 5, n: "Newhaven, Adventurer's Guild", x: {} };
  function twinWorld(): WorldGraph {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-sysgo-'));
    const file = path.join(dir, 'rooms.jsonl.gz');
    const header = JSON.stringify({ v: 1, source: 'test', rooms: 2, generatedAt: 'x' });
    fs.writeFileSync(
      file,
      zlib.gzipSync([header, JSON.stringify(HALL), JSON.stringify(TWIN)].join('\n') + '\n')
    );
    const graph = WorldGraph.load(file);
    fs.rmSync(dir, { recursive: true, force: true });
    return graph;
  }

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
    function darkWorld(): WorldGraph {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-sysgo-dark-'));
      const file = path.join(dir, 'rooms.jsonl.gz');
      const rows = [SHORE, CELLAR, VAULT, BANK];
      const header = JSON.stringify({ v: 1, source: 'test', rooms: rows.length, generatedAt: 'x' });
      fs.writeFileSync(
        file,
        zlib.gzipSync([header, ...rows.map((row) => JSON.stringify(row))].join('\n') + '\n')
      );
      const graph = WorldGraph.load(file);
      fs.rmSync(dir, { recursive: true, force: true });
      return graph;
    }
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

describe('coins off the floor', () => {
  /*
   * Counts one denomination up and converts nothing.
   *
   * This used to add `count × COIN_IN_COPPER` to `wealth`, and that table was
   * wrong — measured against the corpus and against this realm the ladder is
   * 1 / 10 / 100 / 10 000 / 1 000 000, so every platinum piece understated the
   * purse tenfold and every runic coin a hundredfold. With the counts kept
   * there is nothing to convert: `Wealth:` is the server's own arithmetic.
   */
  it('counts the coin picked up and takes it off the floor', () => {
    const t = play([
      '[HP=34]:',
      'You are carrying Nothing!',
      'You have no keys.',
      'Wealth: 5 copper farthings',
      'Encumbrance: 0/2400 - None [0%]',
      '[HP=34]:',
      'Blah',
      'Obvious exits: north',
      '3 silver drop to the ground.',
      'You picked up 3 silver nobles'
    ]);
    // The listing enumerated and named no silver, so it was zero; three were
    // picked up. Wealth is the figure the listing stated and is not recomputed.
    expect(t.current.inventory.coins.silver).toBe(3);
    expect(t.current.inventory.wealth).toBe(5);
    // Off the floor's coins, where the drop line put them (todo 746).
    expect(t.current.room.cash?.silver).toBe(0);
    expect(t.current.room.items).toEqual([]);
    expect(t.current.inventory.items).toEqual([]);
  });

  /*
   * The floor's coins are `room.cash`, not items, and a pick-up takes them
   * from there and leaves an item named after the coin alone (todo 746). Wire,
   * `logs/2026-09-04_20-39-52_festus:715`; the pick-up in that room is
   * constructed.
   */
  /* Another player's pick-up names no count: the pile goes unknown (todo 757). */
  it('leaves the floor’s coins unknown when another player takes some, and items by name', () => {
    const t = play([
      '[HP=86/MA=18]:',
      'Temple Street, Eastern End',
      'You notice 5 gold crowns, rope here.',
      'Also here: Faramir.',
      'Obvious exits: north, south',
      '[HP=86/MA=18]:',
      'Faramir picks up some gold crowns',
      'Faramir picks up rope.'
    ]);
    expect(t.current.room.cash).toBeNull();
    expect(t.current.room.items).toEqual([]);
  });

  it('takes the coins off the floor and leaves an item named after them', () => {
    const t = play([
      '[HP=86/MA=18]:',
      'Temple Street, Eastern End',
      'You notice 3 silver nobles, silver holy amulet here.',
      'Also here: thin guardsman.',
      'Obvious exits: north, south, east, west',
      '[HP=86/MA=18]:',
      'You picked up 3 silver nobles.'
    ]);
    expect(t.current.room.items.map((item) => item.name)).toEqual(['silver holy amulet']);
    expect(t.current.room.cash?.silver).toBe(0);
  });

  /*
   * A coin drop: `You dropped 10 gold crowns` (GreaterMUD `DropCommand.cs:115`,
   * no full stop), and the room's `Shooting dropped some gold crowns.`
   * (captures/060:40). Unread, the purse kept the dropped coins.
   */
  it('takes dropped coins out of the purse and onto the floor', () => {
    const t = play([
      '[HP=34]:',
      'You are carrying 61 gold crowns',
      'You have no keys.',
      'Wealth: 6100 copper farthings',
      'Encumbrance: 0/2400 - None [0%]',
      '[HP=34]:',
      'Temple Street, Eastern End',
      'You notice 5 gold crowns here.',
      'Obvious exits: north, south',
      '[HP=34]:',
      'You dropped 10 gold crowns'
    ]);
    expect(t.current.inventory.coins.gold).toBe(51);
    expect(t.current.inventory.wealth).toBe(5100);
    expect(t.current.room.cash?.gold).toBe(15);
    expect(t.current.room.items).toEqual([]);
  });

  it('leaves the floor’s coins unknown when another player drops some', () => {
    const t = play([
      '[HP=86/MA=18]:',
      'Temple Street, Eastern End',
      'You notice 5 gold crowns here.',
      'Also here: Shooting.',
      'Obvious exits: north, south',
      '[HP=86/MA=18]:',
      'Shooting dropped some gold crowns.'
    ]);
    expect(t.current.room.cash).toBeNull();
    expect(t.current.room.items).toEqual([]);
  });

  it('leaves a denomination nothing has counted uncounted', () => {
    // No listing has been seen, so nobody has said how many silver there are.
    // Adding to that would claim the three picked up were the whole purse.
    const t = play(['[HP=34]:', 'Blah', 'Obvious exits: north', 'You picked up 3 silver nobles']);
    expect(t.current.inventory.coins.silver).toBeNull();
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

describe('coins in the pack listing', () => {
  /*
   * Counted, and not items.
   *
   * They were matched by this exact regex and then *dropped*, on the reasoning
   * that `Wealth:` already said it — one number where the listing gives five.
   * `51 gold crowns, 7 copper farthings` beside `Wealth: 5107` is also what
   * settles what `Wealth:` is: the server's own total, 51 × 100 + 7.
   */
  it('are counted per denomination, and are not items', () => {
    const t = play([
      '[HP=56/KAI=3]:',
      'You are carrying 51 gold crowns, 7 copper farthings, padded helm (Head), torch',
      'You have no keys.',
      'Wealth: 5107 copper farthings',
      'Encumbrance: 359/3360 - None [10%]',
      '[HP=56/KAI=3]:'
    ]);
    expect(t.current.inventory.items.map((item) => item.name)).toEqual(['padded helm', 'torch']);
    expect(t.current.inventory.wealth).toBe(5107);
    expect(t.current.inventory.coins).toEqual({
      runic: 0,
      platinum: 0,
      gold: 51,
      silver: 0,
      // The listing enumerates, so a denomination it does not name is none —
      // which is what lets a pick-up count up from a number afterwards.
      copper: 7
    });
  });

  it('reads all five, richest first, as the server prints them', () => {
    // `65 runic coins, 51 platinum pieces, 118 gold crowns` with
    // `Wealth: 65521800` is the corpus sample that pins the whole ladder
    // (captures/044): 65 000 000 + 510 000 + 11 800, exactly.
    const t = play([
      '[HP=649/MA=290]:',
      'You are carrying 65 runic coins, 51 platinum pieces, 118 gold crowns, light ball',
      'You have no keys.',
      'Wealth: 65521800 copper farthings',
      'Encumbrance: 1587/4320 - Medium [36%]',
      '[HP=649/MA=290]:'
    ]);
    expect(t.current.inventory.coins).toEqual({
      runic: 65,
      platinum: 51,
      gold: 118,
      silver: 0,
      copper: 0
    });
    expect(t.current.inventory.items.map((item) => item.name)).toEqual(['light ball']);
  });

  /*
   * `wealth` states the same five facts the `i` listing does, in one line for a
   * fifth of the output. Captured live 2026-08-28 by `npm run probe:tour`,
   * which found it as the one unread line of the run worth reading — the
   * arithmetic checks against the `Wealth: 225034` from the same session.
   */
  it('reads the purse off the one-line answer to `wealth`', () => {
    const t = play([
      '[HP=101/KAI=5]:',
      'You have 22 platinum pieces, 50 gold crowns, 3 silver nobles, 4 copper farthings.'
    ]);
    expect(t.current.inventory.coins).toEqual({
      runic: 0,
      platinum: 22,
      gold: 50,
      silver: 3,
      copper: 4
    });
    // The total is the server's own arithmetic and is not computed here.
    expect(t.current.inventory.wealth).toBeNull();
  });

  /*
   * The refusal that keeps the loose frame safe: the noun after a number is
   * realm data, so the pattern cannot name the denominations — and this is
   * where a sentence of the same shape about something else is dropped rather
   * than becoming a purse.
   */
  it('refuses a sentence of the same shape that names no denomination', () => {
    const t = play([
      '[HP=101/KAI=5]:',
      'You have 22 platinum pieces, 50 gold crowns, 3 silver nobles, 4 copper farthings.',
      'You have 3 lives left.'
    ]);
    expect(t.current.inventory.coins.platinum).toBe(22);
  });

  it('starts a session knowing nothing about any of them', () => {
    const t = play(['[HP=34]:']);
    expect(t.current.inventory.coins).toEqual({
      runic: null,
      platinum: null,
      gold: null,
      silver: null,
      copper: null
    });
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

describe('the session clock', () => {
  it('starts at the first status line and does not restart at the second', () => {
    const tracker = play(['[HP=31]: ', '[HP=30]: ']);
    // play() stamps lines at 1_700_000_000_000 + seq.
    expect(tracker.current.progress.realmEnteredAt).toBe(1_700_000_000_001);
  });
});

describe('who is in a gang', () => {
  /*
   * captures/076, a MajorMUD realm with fifteen gangs on. The gang follows
   * the title behind a double space, and glued into the title it put
   * `Squire  of EyeExploredDora` on the Realm card as a rank.
   */
  const WHO = [
    '         Current Adventurers',
    '         ===================',
    '         Assad IbnAbbas            -  Menace',
    '         Beaver IzCoo              -  Squire  of EyeExploredDora',
    "    Good Crown Jewels              -  Acolyte  of Est? I'm on it?",
    'Criminal Lyki NigNogLover          x  Rogue Priest  of EyeExploredDora',
    '    Good Nester TheDupe            -  Monk  of Old Guard',
    '         Khaine Rhayne             -  Spellslinger  of ~RaT HoUSe RaBBle~',
    // GreaterMUD, live (`npm run probe:who`, 2026-08-29): one space before `of`,
    // a two-word title, and the status flag still last.
    '         Vaelor                -  Kai Warrior of Mudengine S',
    '         Rand                  -  Apprentice of Mudengine',
    '[HP=10/MA=5]:'
  ];
  const entry = (tracker: CharacterTracker, name: string) =>
    tracker.current.online.find((who) => who.name === name);

  it('splits the gang out of the title on a who row', () => {
    const tracker = play(WHO);
    expect(entry(tracker, 'Beaver')).toMatchObject({ title: 'Squire', gang: 'EyeExploredDora' });
    expect(entry(tracker, 'Lyki')).toMatchObject({
      title: 'Rogue Priest',
      gang: 'EyeExploredDora'
    });
    expect(entry(tracker, 'Crown')).toMatchObject({ title: 'Acolyte', gang: "Est? I'm on it?" });
    expect(entry(tracker, 'Khaine')).toMatchObject({ gang: '~RaT HoUSe RaBBle~' });
    expect(entry(tracker, 'Assad')).toMatchObject({ title: 'Menace', gang: null });
  });

  it('reads the single-spaced form the live GreaterMUD realm prints', () => {
    const tracker = play(WHO);
    expect(entry(tracker, 'Vaelor')).toMatchObject({
      title: 'Kai Warrior',
      gang: 'Mudengine',
      flags: 'S'
    });
    expect(entry(tracker, 'Rand')).toMatchObject({
      title: 'Apprentice',
      gang: 'Mudengine',
      flags: null
    });
  });

  it('takes the gang a look prints onto the roster row', () => {
    const tracker = play([...WHO, '[ Assad IbnAbbas ] (Repentance)']);
    expect(entry(tracker, 'Assad')?.gang).toBe('Repentance');
    expect(entry(tracker, 'Assad')?.provisional).toBe(false);
  });

  it('adds somebody looked at whom no listing has reached, provisionally', () => {
    const tracker = play([...WHO, '[ Philipe Gaston ] (Old Guard)']);
    expect(entry(tracker, 'Philipe')).toMatchObject({ gang: 'Old Guard', provisional: true });
  });
});

describe("the counter's own listing", () => {
  /* Jael's Missile Weapons, live 2026-08-27. */
  const LIST = [
    'The following items are for sale here:',
    'Item                          Quantity    Price',
    '--------------------------------------------------------------',
    "shortbow                      25          20 gold crowns (You can't use)",
    "runed longbow                 1           20 platinum pieces (You can't use)",
    'sling                         3           Free',
    // Not seen on this realm; the shapes the coin patterns already accept
    // elsewhere, so a one-word or capitalised noun is not a row lost in silence.
    'pebble                        9           1 runic',
    'stone                         2           3 Gold Crowns',
    '[HP=10/MA=5]:'
  ];
  const ROOM = (name: string) => [name, 'Obvious exits: north', '[HP=10/MA=5]:'];

  it('is kept as the counter said it, note and quoted price included', () => {
    const tracker = play([...ROOM("Jael's Missile Weapons"), ...LIST]);
    expect(tracker.current.shopListing?.items).toEqual([
      { name: 'shortbow', quantity: 25, price: '20 gold crowns', note: "You can't use" },
      { name: 'runed longbow', quantity: 1, price: '20 platinum pieces', note: "You can't use" },
      { name: 'sling', quantity: 3, price: 'Free', note: null },
      { name: 'pebble', quantity: 9, price: '1 runic', note: null },
      { name: 'stone', quantity: 2, price: '3 Gold Crowns', note: null }
    ]);
  });

  /* A quotation belongs to the shop it was made in. */
  it('goes when another room completes', () => {
    const tracker = play([
      ...ROOM("Jael's Missile Weapons"),
      ...LIST,
      ...ROOM('Newhaven, Main Street')
    ]);
    expect(tracker.current.shopListing).toBeNull();
  });

  /* The entry probe's `rm` resolves the shop's own coordinates; that is not a move. */
  it('survives the room being placed by rm', () => {
    const tracker = play([
      ...ROOM("Jael's Missile Weapons"),
      ...LIST,
      'Location: 1,2140',
      '[HP=10/MA=5]:'
    ]);
    expect(tracker.current.shopListing?.items).toHaveLength(5);
  });
});

describe('lives, and the word for the load', () => {
  it('keeps the lives the stat sheet states and counts a gain onto them', () => {
    const tracker = play([
      'Name:   Rayzor              Lives/CP: 3/12',
      'Race:   Human      Exp:      1500   Perception:  20',
      'Class:  Warrior    Level:    4      Stealth:     10',
      'Hits:   98/400     Armour Class: 12/3   Thievery:    5',
      'Mana:   50/120     Spellcasting: 12     Traps:       3',
      '[HP=98/MA=50]:',
      'You gain 2 additional lives.'
    ]);
    expect(tracker.current.progress.lives).toBe(5);
  });

  /*
   * The sheet stars the mana figures while an item or effect raises the maximum
   * (`HasManaAdder`, GreaterMUD `Player.cs:3700`, printed at `:7088`):
   * `captures/214`:10, and 227 of the user's own sessions (todo 801). Unread,
   * the whole row went, Spellcasting and Traps with it.
   */
  it('reads a starred mana row', () => {
    const tracker = play([
      'Name: Ruby Red                         Lives/CP:      9/0',
      'Race: Dwarf       Exp: 143136004       Perception:     62',
      'Class: Paladin    Level: 36            Stealth:         0',
      'Hits:   442/442   Armour Class:  64/16 Thievery:        0',
      'Mana: *  98/98    Spellcasting: 133    Traps:           0',
      '                                       Picklocks:       0',
      '[HP=442/442,MA=98/98]:'
    ]);
    expect(tracker.current.vitals.manaMax).toBe(98);
    expect(tracker.current.progress.spellcasting).toBe(133);
  });

  /* An unknown plus two is not two. */
  it('does not count a gain before any sheet has stated a total', () => {
    const tracker = play(['[HP=98/MA=50]:', 'You gain 2 additional lives.']);
    expect(tracker.current.progress.lives).toBeNull();
  });

  it("keeps the server's own word for the load, from the listing and from the bare line", () => {
    const tracker = play([
      'You are carrying Nothing!',
      'You have no keys.',
      'Wealth: 0 copper farthings',
      'Encumbrance: 0/2400 - None [0%]',
      '[HP=98/MA=50]:'
    ]);
    expect(tracker.current.inventory).toMatchObject({
      encumbrance: 0,
      encumbranceMax: 2400,
      encumbranceWord: 'None'
    });
    const bare = play(['[HP=98/MA=50]:', 'Encumbrance: 500/3360 - Light [14%]']);
    expect(bare.current.inventory.encumbranceWord).toBe('Light');
  });

  /*
   * GreaterMUD writes `Encumbrance:` (`InventoryCommand.cs`) and MajorMUD
   * writes `Encumberance:` — 16 readable lines of the corpus against 5
   * (captures/004, /009, /010, /012, /024, /065, /111; /044 prints the word
   * three times as a bare label with no figures behind it, which the anchored
   * rule rightly refuses). Reading only the first spelling
   * cost a MajorMUD character the figure twice over: the bare line said
   * nothing, and inside the `i` listing the line matched no qualifier at all,
   * so it folded onto the end of `Wealth:` instead of terminating the block.
   */
  it("reads MajorMUD's own spelling of the word", () => {
    const listed = play([
      'You are carrying a torch',
      'You have no keys.',
      'Wealth: 40 copper farthings',
      'Encumberance: 609/3504 - Light',
      '[HP=98/MA=50]:'
    ]);
    expect(listed.current.inventory).toMatchObject({
      encumbrance: 609,
      encumbranceMax: 3504,
      encumbranceWord: 'Light'
    });
    const bare = play(['[HP=98/MA=50]:', 'Encumberance: 489/3504 - None']);
    expect(bare.current.inventory.encumbrance).toBe(489);
  });

  // captures/004:285-292: a blow lands between the listing's last line and the prompt.
  it('ends the listing at its last line, so a blow after it is not folded in', () => {
    const t = play([
      '[HP=68/MA=50]:',
      'You are carrying 13 gold crowns, rigid leather pants (Legs), 2 rigid leather',
      'pants, glowing warhammer, hard leather helm',
      'You have the following keys: bone key.',
      'Wealth: 1300 copper farthings',
      'Encumberance: 1899/4032 - Medium',
      'Frost serpent fires a frost jet at you for 16 damage!',
      '[HP=58/MA=50]:'
    ]);
    expect(t.current.inventory).toMatchObject({
      encumbrance: 1899,
      encumbranceMax: 4032,
      encumbranceWord: 'Medium'
    });
    expect(t.current.tally.taken).toMatchObject({ hits: 1, damage: 16 });
  });
});

describe('the gang listing, through the whole tracker', () => {
  /*
   * Fed through `play`, which classifies and calls `apply` exactly as
   * `SessionManager` does. That matters here rather than being ceremony:
   * `apply` runs the reducer **and** `trackPlayers` on the same block, and the
   * bug this pins lived entirely in the composition of the two. A test that
   * called `withGangListing` on its own passed while the client did the
   * opposite.
   */
  const WHO = [
    'Title           Name                            Reputation Gang/Guild',
    'Squire          Vaelor                          Neutral    Valor',
    '[HP=334/KAI=27]:'
  ];
  const BG_SAYS_OFFLINE = [
    'Valor members (1)',
    'Vaelor                        28 Half-Ogre Mystic           ',
    '[HP=334/KAI=27]:'
  ];

  it('reads a level, race and class off the listing into the registry', () => {
    const tracker = play([...WHO, ...BG_SAYS_OFFLINE]);
    expect(tracker.players['vaelor']).toMatchObject({
      level: 28,
      race: 'Half-Ogre',
      className: 'Mystic'
    });
  });

  /*
   * The roster is stale by design between `who` listings — a departure this
   * client missed leaves the entry sitting there — and `trackPlayers` folds it
   * whole on every block. It used to fold `online: true` over the gang
   * listing's explicit `online: false` **within the same apply**, so a member
   * the listing had just called offline was reported online again before
   * anything could see otherwise: unknown answered with the reassuring value.
   *
   * The level assertion above is the positive control for this one — it proves
   * the same fold reached the registry, so a passing `online: false` cannot be
   * a listing that was never read.
   */
  it('keeps a member offline even while the roster still lists them', () => {
    const tracker = play([...WHO, ...BG_SAYS_OFFLINE]);
    expect(tracker.current.online.map((who) => who.name)).toContain('Vaelor');
    expect(tracker.players['vaelor']?.online).toBe(false);
  });

  // The other direction still works: a listing that marks somebody online says so.
  it('marks a member online when the listing does', () => {
    const tracker = play([
      ...WHO,
      'Valor members (1)',
      'Vaelor                        28 Half-Ogre Mystic       - Online [Leader]',
      '[HP=334/KAI=27]:'
    ]);
    expect(tracker.players['vaelor']?.online).toBe(true);
    expect(tracker.players['vaelor']?.gangRank).toBe('Leader');
  });

  /*
   * A row the pattern could not read is a member missing from the card, and the
   * header's count is the only thing that can say so — the server increments it
   * alongside each row it prints, so the two are equal by construction.
   */
  it('records that a listing was short when a row could not be read', () => {
    const tracker = play([
      'Valor members (3)',
      'Vaelor                        28 Half-Ogre Mystic       - Online [Leader]',
      '[HP=334/KAI=27]:'
    ]);
    expect(tracker.current.gangListing?.short).toBe(3);
  });

  it('records no shortfall when every row was read', () => {
    const tracker = play([
      'Valor members (1)',
      'Vaelor                        28 Half-Ogre Mystic       - Online [Leader]',
      '[HP=334/KAI=27]:'
    ]);
    expect(tracker.current.gangListing?.short).toBeNull();
  });

  /*
   * The 25-column case, which is the one that was silently dropped. The
   * level/race/class field is padded to 25, so a member whose field is exactly
   * that long leaves a single space before `- Online` instead of the run of
   * padding every shorter row has.
   */
  it('reads a row whose level, race and class exhaust the padding', () => {
    const tracker = play([
      'Valor members (2)',
      'Vaelor                        28 Half-Ogre Mystic       - Online [Leader]',
      'Zed                           100 Gaunt One Necromancer - Online ',
      '[HP=334/KAI=27]:'
    ]);
    expect(tracker.current.gangListing?.short).toBeNull();
    expect(tracker.players['zed']).toMatchObject({
      level: 100,
      race: 'Gaunt One',
      className: 'Necromancer'
    });
  });
});

describe('gang membership changing while playing', () => {
  /*
   * `who` first, so the character's own gang is known — `ownGang` reads it off
   * this character's own row, and until it lands nothing can be said about
   * somebody joining "your gang".
   */
  const WHO = [
    '[HP=334/KAI=27]:',
    // The stat sheet names this character. `ownGang` reads its gang off its own
    // row in the listing below, and it cannot find that row without the name.
    'Name: Vaelor    Lives/CP: 3/12',
    '[HP=334/KAI=27]:',
    '         Current Adventurers',
    '         ===================',
    '    Good Vaelor                -  Kai Warrior of Valor S',
    '    Good Rand                  -  Apprentice',
    '[HP=334/KAI=27]:'
  ];

  it('puts somebody who just joined into the gang, on the broadcast alone', () => {
    const tracker = play([...WHO, 'Rand just joined your gang.']);
    expect(tracker.players['rand']?.gang).toBe('Valor');
    // And on the roster too, which is the half `Remotes` reads.
    expect(tracker.current.online.find((who) => who.name === 'Rand')?.gang).toBe('Valor');
  });

  /*
   * The one that matters. Gang membership is a *permission* — the gang grant
   * answers `@` commands for whoever shares this character's gang — so a
   * departure has to take effect on the broadcast rather than at the next
   * `who`. Until it does, the client keeps answering somebody who has left.
   *
   * The join above is this test's positive control: it proves the same path
   * writes a gang, so a passing `null` cannot be a broadcast nothing read.
   */
  it('takes somebody who left back out of it, so the gang grant stops reaching them', () => {
    const tracker = play([...WHO, 'Rand just joined your gang.', 'Rand has left Valor.']);
    expect(tracker.players['rand']?.gang).toBeNull();
    expect(tracker.current.online.find((who) => who.name === 'Rand')?.gang).toBeNull();
  });

  /*
   * `<word> has left <anything>.` is loose enough to match prose on a realm
   * this client has not seen, so the gang it names is checked against the one
   * this character is in rather than trusted.
   */
  it('ignores a departure from a gang this character is not in', () => {
    const tracker = play([...WHO, 'Rand just joined your gang.', 'Rand has left Norway.']);
    expect(tracker.players['rand']?.gang).toBe('Valor');
  });

  // Nothing has said which gang this character is in, so nothing can be said
  // about somebody joining it.
  it("says nothing about a join before any listing has named this character's gang", () => {
    const tracker = play(['[HP=334/KAI=27]:', 'Rand just joined your gang.']);
    expect(tracker.players['rand']).toBeUndefined();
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
 * Looking at yourself.
 *
 * `l vae` prints the same equipment block a look at anybody else does, and for
 * three phases the slots in it went nowhere for the one character they were
 * actually about: a ring worn and then looked at still read `in use` on the
 * card. The transcript below is the reported one, live on GreaterMUD
 * (2026-08-30).
 */
describe('looking at this character', () => {
  /* The stat sheet, closed by its own prompt, so this character has a name to
     be recognised by — and so the batch is not still open when the look
     arrives. */
  const named = (...lines: string[]): string[] => [
    '[HP=334/KAI=27]:',
    'Name: Vaelor    Lives/CP: 3/12',
    '[HP=334/KAI=27]:',
    ...lines
  ];

  /** The reported transcript: three things worn, then `l vae`. */
  const SELF_LOOK = [
    '[ Vaelor ](Valor)',
    'Vaelor is a massive, Herculean Half-Ogre Mystic with no hair and black eyes.',
    '',
    'He is equipped with:',
    '',
    'skullcap                       (Head)',
    '<empty>                        (Ears)',
    'bone charm                     (Neck)',
    '<empty>                        (Hands)',
    'silver ring                    (Finger)',
    '<empty>                        (Finger)',
    '<empty>                        (Weapon Hand)',
    '',
    '[HP=334/KAI=27]:'
  ];

  const slots = (tracker: CharacterTracker): Record<string, string | null> =>
    Object.fromEntries(tracker.current.inventory.items.map((item) => [item.name, item.slot]));

  it('names the slot of everything it says is worn', () => {
    const tracker = play(
      named('You are carrying skullcap, bone charm, silver ring.', '[HP=334/KAI=27]:', ...SELF_LOOK)
    );
    expect(slots(tracker)).toEqual({
      skullcap: 'Head',
      'bone charm': 'Neck',
      'silver ring': 'Finger'
    });
    expect(tracker.current.inventory.items.every((item) => item.equipped)).toBe(true);
  });

  /*
   * The block lists kit, not the pack. An item it does not name is one this
   * character is not *wearing* — never one it does not have — so a look must
   * not empty the card.
   */
  it('leaves what it does not name in the pack', () => {
    const tracker = play(
      named(
        'You are carrying skullcap, a rusty dagger, silver ring.',
        '[HP=334/KAI=27]:',
        ...SELF_LOOK
      )
    );
    // The positive control: without it this passes just as well when the look
    // was never read at all, which is the shape half the slow assertions in
    // the `SessionManager` tests used to have.
    expect(slots(tracker)['silver ring']).toBe('Finger');
    expect(slots(tracker)['a rusty dagger']).toBeNull();
    expect(tracker.current.inventory.items.map((item) => item.name)).toContain('a rusty dagger');
  });

  /*
   * Something worn that no listing has ever put in the pack: the entry is
   * created rather than the fact dropped, which is the answer `withEquipped`
   * already gives for `You are now wearing …` before any `i`.
   */
  it('adds something worn that no listing has mentioned', () => {
    const tracker = play(named(...SELF_LOOK));
    expect(slots(tracker)).toEqual({
      skullcap: 'Head',
      'bone charm': 'Neck',
      'silver ring': 'Finger'
    });
  });

  /*
   * `<empty>` is proof the block enumerates, so something the client thought
   * was on is off. Without that proof — MajorMUD omits its bare slots — the
   * absence says nothing and the flag is left alone, because clearing on no
   * evidence is the reassuring guess this project refuses.
   */
  it('takes off what an enumerating block does not name', () => {
    const tracker = play(
      named('You are carrying padded helm (Head), silver ring.', '[HP=334/KAI=27]:', ...SELF_LOOK)
    );
    const helm = tracker.current.inventory.items.find((item) => item.name === 'padded helm');
    expect(helm).toMatchObject({ equipped: false, slot: null });
  });

  it('leaves it alone when the block omits its empty slots', () => {
    const tracker = play(
      named(
        'You are carrying padded vest (Torso), silver ring.',
        '[HP=334/KAI=27]:',
        '[ Vaelor ](Valor)',
        'He is equipped with:',
        '',
        'silver ring                    (Finger)',
        '[HP=334/KAI=27]:'
      )
    );
    // Positive control again: the ring the block *did* name must have moved,
    // or this is asserting that nothing happened because nothing ran.
    expect(slots(tracker)['silver ring']).toBe('Finger');
    const vest = tracker.current.inventory.items.find((item) => item.name === 'padded vest');
    expect(vest).toMatchObject({ equipped: true, slot: 'Torso' });
  });

  /*
   * The pack holds instances. With a spare beside the worn pair, the block's
   * one row is matched to the pair already in use — otherwise a look would take
   * the gloves off the hands and put the spare on them.
   */
  it('matches the instance already in use before its spare', () => {
    const tracker = play(
      named(
        'You are carrying padded gloves (Hands), padded gloves',
        '[HP=334/KAI=27]:',
        '[ Vaelor ](Valor)',
        'He is equipped with:',
        '',
        'padded gloves                  (Hands)',
        '[HP=334/KAI=27]:'
      )
    );
    expect(tracker.current.inventory.items).toEqual([
      { name: 'padded gloves', source: 'wire', slot: 'Hands', equipped: true, charges: null },
      { name: 'padded gloves', source: 'wire', slot: null, equipped: false, charges: null }
    ]);
  });

  /*
   * Remembered, so putting it back on names the slot with no `i` in between —
   * which is the whole point of a listing that teaches.
   */
  it('remembers the slot for the next time the item goes on', () => {
    const tracker = play(
      named(...SELF_LOOK, 'You have removed silver ring.', 'You are now wearing silver ring.')
    );
    expect(slots(tracker)['silver ring']).toBe('Finger');
  });

  /*
   * And it goes to the pack **instead of** the registry. `trackPlayers` files
   * everybody the roster lists except self, precisely so a name in the console
   * does not open a panel about the person reading it — and this path reached
   * `observe` directly, which put this character in the registry the moment it
   * looked at itself.
   */
  it('does not file this character among the other players', () => {
    const tracker = play(named(...SELF_LOOK));
    expect(tracker.players['vaelor']).toBeUndefined();
    // The roster entry is right and stays: this character is in the realm.
    expect(tracker.current.online.some((entry) => entry.name === 'Vaelor')).toBe(true);
  });

  /* Unknown is not "yes": with no name on file nothing may be claimed as self. */
  it('treats the look as somebody else while this character has no name', () => {
    const tracker = play(SELF_LOOK);
    expect(tracker.players['vaelor']?.equipment).toEqual([
      { name: 'skullcap', slot: 'Head' },
      { name: 'bone charm', slot: 'Neck' },
      { name: 'silver ring', slot: 'Finger' }
    ]);
    expect(tracker.current.inventory.items).toEqual([]);
  });
});

describe('looking at another player', () => {
  /* captures/034, and the format string at `Player.cs:5379`. */
  const LOOK = [
    '[ Pherough Heretic ] (Insurrected Angels)',
    'Pherough is a colossal, Herculean Dark-Elf Mystic with short white hair and',
    'He is equipped with:',
    '',
    'gilded robes                   (Torso)',
    'padded pants                   (Legs)',
    'black and white serpent ring   (Finger)',
    '[HP=334/KAI=27]:'
  ];

  it('files the equipment block against the player the look was about', () => {
    const tracker = play(LOOK);
    expect(tracker.players['pherough']?.equipment).toEqual([
      { name: 'gilded robes', slot: 'Torso' },
      { name: 'padded pants', slot: 'Legs' },
      { name: 'black and white serpent ring', slot: 'Finger' }
    ]);
  });

  /*
   * `(Weapon Hand)` is a two-word slot, and a single-word slot class dropped
   * four of the corpus's thirty-six blocks — losing the weapon, which is the
   * one item that decides what a fight with this person looks like.
   */
  it('reads a two-word slot', () => {
    const tracker = play([
      '[ Pherough Heretic ]',
      'He is equipped with:',
      '',
      'jeweled scimitar               (Weapon Hand)',
      '[HP=334/KAI=27]:'
    ]);
    expect(tracker.players['pherough']?.equipment).toEqual([
      { name: 'jeweled scimitar', slot: 'Weapon Hand' }
    ]);
  });

  /*
   * The header is built from a gendered pronoun (`Misc.GetGenderPronoun`), and
   * every one of the corpus's thirty-six blocks says `He is` — so a pattern
   * written from the captures alone would have read a quarter of the realm and
   * drawn an empty list for everybody else.
   */
  it('reads the header for every gender the server can print', () => {
    for (const header of [
      'She is equipped with:',
      'They are equipped with:',
      'It is equipped with:'
    ]) {
      const tracker = play([
        '[ Pherough Heretic ]',
        header,
        '',
        'gilded robes                   (Torso)',
        '[HP=334/KAI=27]:'
      ]);
      expect(tracker.players['pherough']?.equipment).toEqual([
        { name: 'gilded robes', slot: 'Torso' }
      ]);
    }
  });

  // An equipment block with no `[ Name ]` line above it names nobody, and a
  // list filed against the wrong person is a decision made from another
  // player's kit.
  it('refuses a block it cannot attribute', () => {
    const tracker = play([
      'He is equipped with:',
      '',
      'gilded robes                   (Torso)',
      '[HP=334/KAI=27]:'
    ]);
    expect(Object.keys(tracker.players)).toEqual([]);
  });

  /*
   * Live on GreaterMUD, 2026-08-29. Two things about this realm that the
   * corpus could not have taught, and both of them silenced the whole look:
   *
   *   - the gang follows the bracket with **no space** (`](Valor)`), where all
   *     25 corpus occurrences are MajorMUD's `] (Gang)`. No name meant no
   *     `lookedAt`, so the equipment block below it was refused as
   *     unattributable and the card said nobody had looked.
   *   - every slot is printed, the bare ones as `<empty>`. MajorMUD says the
   *     same by omitting the row and the corpus has no `<empty>` anywhere.
   */
  const LIVE_LOOK = [
    '[ Soul Guardian ](Valor)',
    'Soul is a thin, moderately built Human Warrior with no hair and black eyes. He',
    'moves sluggishly, and is quite unfriendly and aloof. Soul appears to be',
    'slightly dull and seems a little naive. He is unwounded.',
    '',
    'He is equipped with:',
    '',
    '<empty>                        (Head)',
    '<empty>                        (Ears)',
    'silk gloves                    (Hands)',
    '<empty>                        (Worn)',
    '<empty>                        (Weapon Hand)',
    '',
    '[HP=334/KAI=27]:'
  ];

  it('reads a gang printed hard against the bracket', () => {
    const tracker = play(LIVE_LOOK);
    expect(tracker.players['soul']?.gang).toBe('Valor');
  });

  it('keeps only the slots that hold something', () => {
    const tracker = play(LIVE_LOOK);
    expect(tracker.players['soul']?.equipment).toEqual([{ name: 'silk gloves', slot: 'Hands' }]);
  });

  /*
   * Somebody wearing nothing is a *looked at* answer, not an unlooked one. With
   * `<empty>` kept as an item the two were indistinguishable — eighteen items
   * called `<empty>` — and dropping the rows without keeping the timestamp
   * would collapse it the other way, into "nobody has looked".
   */
  it('distinguishes wearing nothing from never having been looked at', () => {
    const tracker = play([
      '[ Soul Guardian ](Valor)',
      'He is equipped with:',
      '',
      '<empty>                        (Head)',
      '<empty>                        (Weapon Hand)',
      '[HP=334/KAI=27]:'
    ]);
    expect(tracker.players['soul']?.equipment).toEqual([]);
    expect(tracker.players['soul']?.equipmentAt).not.toBeNull();
  });
});

describe('a who listing printed as columns', () => {
  /* captures/013: a MajorMUD realm with the gang in a column that wraps. */
  const COLUMNS = [
    'Slum Street, Intersection',
    'Obvious exits: north, south, east',
    '[HP=107/MA=22]:',
    'Title           Name                            Reputation Gang/Guild',
    '=-=-=-=-=-=-=-=-=-=-=-=-=-=-=-=-=-=-=-=-=-=-=-=-=-=-=-=-=-=-=-=-=-=-=-=-=',
    'Guardian        Arcain OfKells                  Neutral    Dukes of',
    'Khazarad',
    'Conjurer        Dorf Dodger                     Good       ThiefsOfPern',
    'Strider         Heretic Infidel                 Neutral    None',
    'Magician        IceFairy ImCold                 Neutral',
    'FuryOfTheForgotten',
    'Woodsman        Monarth Lodune               ga Lawful     Bendyn Weyr',
    '[HP=107/MA=22]:'
  ];
  const entry = (tracker: CharacterTracker, name: string) =>
    tracker.current.online.find((who) => who.name === name);

  it('reads the row, the gang column, and a gang wrapped mid-name or whole', () => {
    const tracker = play(COLUMNS);
    expect(entry(tracker, 'Arcain')).toMatchObject({
      title: 'Guardian',
      alignment: 'Neutral',
      gang: 'Dukes of Khazarad'
    });
    expect(entry(tracker, 'IceFairy')).toMatchObject({ gang: 'FuryOfTheForgotten' });
    expect(entry(tracker, 'Monarth')).toMatchObject({
      alignment: 'Lawful',
      flags: 'ga',
      gang: 'Bendyn Weyr'
    });
    expect(entry(tracker, 'Dorf')).toMatchObject({ alignment: 'Good', gang: 'ThiefsOfPern' });
  });

  /* `None` is the realm's own word for no gang, and null is how this client says it. */
  it('reads None as no gang', () => {
    expect(entry(play(COLUMNS), 'Heretic')?.gang).toBeNull();
  });

  /* The live false positive: a wrapped gang name is title case and one word,
     which is what a room name looks like, and it moved the character. */
  it('does not take a wrapped gang name for a room', () => {
    const tracker = play(COLUMNS);
    expect(tracker.current.room.name).toBe('Slum Street, Intersection');
  });
});

/*
 * The realm records a `Worn` code per item and the listing prints a word per
 * worn item, and neither says the other. A listing that names an item the
 * realm knows teaches the pair, realm-wide — so a pair of boots this session
 * never saw listed reads `(Feet)` the first time it goes on, with no `i`.
 *
 * And where **no** listing has ever taught the code, the realm file's own
 * reading of it stands in, marked `slotSource: 'realm'` so the card can say
 * whose word it is. A disagreement is not that case: two words for one code
 * is a code that does not decide the word here, and the realm's reading would
 * be a guess between them.
 */
describe('what the listing calls a worn slot, learned per Worn code', () => {
  /** Three pairs of boots on code 5 and a helm on code 2, as the realm would list them. */
  function bootsRealm(): WorldGraph {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-slots-'));
    const file = path.join(dir, 'rooms.jsonl.gz');
    const header = {
      v: 6,
      source: 'test',
      rooms: 0,
      generatedAt: 'x',
      items: [
        { id: 1, n: 'padded boots', type: 3, worn: 5 },
        { id: 2, n: 'leather boots', type: 3, worn: 5 },
        { id: 3, n: 'iron boots', type: 3, worn: 5 },
        { id: 4, n: 'padded helm', type: 3, worn: 2 }
      ]
    };
    fs.writeFileSync(file, zlib.gzipSync(JSON.stringify(header) + '\n'));
    const graph = WorldGraph.load(file);
    fs.rmSync(dir, { recursive: true, force: true });
    return graph;
  }

  /** A lore that remembers slot words in memory, through the shared rules. */
  function slotLore(): MobLore & { taught: Map<number, SlotLoreEntry> } {
    const taught = new Map<number, SlotLoreEntry>();
    return {
      ...NO_LORE,
      taught,
      slotWordsFor: (worn) => taught.get(worn)?.words ?? [],
      observeSlot: (worn, word, at) => {
        const next = learnSlot(taught.get(worn), word, at);
        if (next) taught.set(worn, next);
      }
    };
  }

  const LISTING = [
    '[HP=34]:',
    'You are carrying padded boots (Feet), padded helm (Head)',
    'You have no keys.',
    'Wealth: 0 copper farthings',
    'Encumbrance: 500/3360 - None [14%]',
    '[HP=34]:'
  ];

  it('names the slot of boots never listed worn, from a pair that was', () => {
    const lore = slotLore();
    const tracker = play([...LISTING, 'You are now wearing leather boots.'], bootsRealm(), lore);
    expect(lore.taught.get(5)?.words).toEqual(['Feet']);
    expect(lore.taught.get(2)?.words).toEqual(['Head']);
    const boots = tracker.current.inventory.items.find((i) => i.name === 'leather boots');
    expect(boots?.equipped).toBe(true);
    expect(boots?.slot).toBe('Feet');
  });

  it('learns from somebody else’s kit as readily as from its own', () => {
    const lore = slotLore();
    const tracker = play(
      [
        '[ Vaelor ]',
        'He is equipped with:',
        '',
        'iron boots                     (Feet)',
        '<empty>                        (Head)',
        '[HP=34]:',
        'You are now wearing leather boots.'
      ],
      bootsRealm(),
      lore
    );
    expect(lore.taught.get(5)?.words).toEqual(['Feet']);
    // `<empty>` is a bare slot, not an item, and teaches nothing about code 2.
    expect(lore.taught.get(2)).toBeUndefined();
    const boots = tracker.current.inventory.items.find((i) => i.name === 'leather boots');
    expect(boots?.slot).toBe('Feet');
  });

  /* Two words for one code is not a vote; the card goes back to `in use`. */
  it('refuses to name a slot the listings have disagreed about', () => {
    const lore = slotLore();
    lore.observeSlot(5, 'Boots', 1);
    const tracker = play([...LISTING, 'You are now wearing leather boots.'], bootsRealm(), lore);
    expect(lore.taught.get(5)?.words).toEqual(['Boots', 'Feet']);
    const boots = tracker.current.inventory.items.find((i) => i.name === 'leather boots');
    expect(boots?.equipped).toBe(true);
    expect(boots?.slot).toBeNull();
  });

  /*
   * The case the third rung exists for: a character that bought and wore its
   * first kit, with nothing listed and nothing taught. The realm file has said
   * `Worn: 5` the whole time, and the card read `in use` until an `i` — the
   * command the maintained listing exists to save.
   */
  it('falls back to the realm file’s own word for a code nothing has taught', () => {
    const lore = slotLore();
    const tracker = play(['[HP=34]:', 'You are now wearing leather boots.'], bootsRealm(), lore);
    const boots = tracker.current.inventory.items.find((i) => i.name === 'leather boots');
    expect(boots?.equipped).toBe(true);
    expect(boots?.slot).toBe('Feet');
    // And says whose word it is, because no listing has printed it.
    expect(boots?.slotSource).toBe('realm');
  });

  /* A listing's word carries no source: the server printed it. */
  it('marks nothing when a listing taught the code', () => {
    const lore = slotLore();
    const tracker = play([...LISTING, 'You are now wearing leather boots.'], bootsRealm(), lore);
    const boots = tracker.current.inventory.items.find((i) => i.name === 'leather boots');
    expect(boots?.slot).toBe('Feet');
    expect(boots?.slotSource).toBeUndefined();
  });

  /* Taking it off takes the word and its source with it. */
  it('drops the realm’s word when the item comes off', () => {
    const lore = slotLore();
    const tracker = play(
      ['[HP=34]:', 'You are now wearing leather boots.', 'You have removed leather boots.'],
      bootsRealm(),
      lore
    );
    const boots = tracker.current.inventory.items.find((i) => i.name === 'leather boots');
    expect(boots?.equipped).toBe(false);
    expect(boots?.slot).toBeNull();
    expect(boots?.slotSource).toBeUndefined();
  });

  it('says nothing about an item the realm does not know', () => {
    const lore = slotLore();
    const tracker = play([...LISTING, 'You are now wearing silk slippers.'], bootsRealm(), lore);
    const slippers = tracker.current.inventory.items.find((i) => i.name === 'silk slippers');
    expect(slippers?.equipped).toBe(true);
    expect(slippers?.slot).toBeNull();
  });

  /* The session's own memory of the exact item still answers first. */
  it('prefers where this very item was last listed over what the code says', () => {
    const lore = slotLore();
    lore.observeSlot(5, 'Feet', 1);
    const tracker = play(
      [
        '[HP=34]:',
        'You are carrying padded boots (Footwear)',
        'You have no keys.',
        'Wealth: 0 copper farthings',
        'Encumbrance: 500/3360 - None [14%]',
        '[HP=34]:',
        'You have removed padded boots.',
        'You are now wearing padded boots.'
      ],
      bootsRealm(),
      lore
    );
    const boots = tracker.current.inventory.items.find((i) => i.name === 'padded boots');
    expect(boots?.slot).toBe('Footwear');
  });
});

/*
 * A condition is what the server has said, three ways: nobody has said,
 * on, off. Only the two sentences move it, and leaving the realm forgets it.
 */
describe('what the server has said is wrong with the character', () => {
  it('starts unknown, goes on with the onset and off with the ending', () => {
    const tracker = play([
      '[HP=34]:',
      'Poison burns through your veins!',
      'Your legs are paralyzed!',
      'You are blind.'
    ]);
    expect(tracker.current.afflictions).toEqual({
      blind: 'yes',
      poisoned: 'yes',
      diseased: 'unknown',
      held: 'yes',
      confused: 'unknown',
      afraid: 'unknown'
    });
    const later = play([
      '[HP=34]:',
      'Poison burns through your veins!',
      'The dizzying poison runs its course.',
      'You can see again!',
      'You can move again!'
    ]);
    expect(later.current.afflictions).toEqual({
      blind: 'no',
      poisoned: 'no',
      diseased: 'unknown',
      held: 'no',
      confused: 'unknown',
      afraid: 'unknown'
    });
  });

  /*
   * The hold family, reported live 2026-09-11: `ne`, and the server answered
   * `You are flat on your back!` and nothing else. Eight seconds later the
   * walk stopped with *nothing came back after ne* and the expectation queue
   * gave the step up — a journey ended by a knockdown the client did not know
   * was a knockdown.
   *
   * The realm states which spells hold (`HoldPerson`, ability 74 — 60 of the
   * shipped realm's spells) and the message table states their sentences
   * (twenty distinct ones), so neither is written down here. `holdsMovement`
   * is the join.
   */
  describe('being held, in the realm’s own words', () => {
    /** A realm that states `knockdown` the way the shipped one does. */
    function holdRealm(): WorldGraph {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-holds-'));
      const file = path.join(dir, 'rooms.jsonl.gz');
      const header = {
        v: 32,
        source: 'test',
        rooms: 0,
        generatedAt: 'x',
        spells: [
          // `HoldPerson` is 74; the value is the realm's own and decides nothing.
          { id: 318, n: 'knockdown', dur: 4, ab: [[74, 1]] },
          // A duration spell that does *not* hold, to keep the test honest.
          { id: 8, n: 'bless', dur: 90, ab: [[3, 10]] }
        ]
      };
      fs.writeFileSync(file, zlib.gzipSync(JSON.stringify(header) + '\n'));
      const graph = WorldGraph.load(file);
      fs.rmSync(dir, { recursive: true, force: true });
      return graph;
    }

    /** The two sentences `spell-messages.csv` pairs with `knockdown`. */
    function knockdownLore(): SpellLore {
      return spellLoreOf(
        SpellMessageBook.fromRows([
          {
            spell: 'knockdown',
            start: 'You are flat on your back!',
            stop: 'You get back on your feet.'
          },
          { spell: 'bless', start: 'You feel lucky!', stop: 'The effects of bless wear off!' }
        ]),
        new SpellMessageBook()
      );
    }

    it('holds on the spell the realm marks, and lets go on its wear-off', () => {
      const down = play(
        ['[HP=143/MA=29]:', 'You are flat on your back!'],
        holdRealm(),
        undefined,
        undefined,
        undefined,
        knockdownLore()
      );
      expect(down.current.afflictions.held).toBe('yes');

      const up = play(
        ['[HP=143/MA=29]:', 'You are flat on your back!', 'You get back on your feet.'],
        holdRealm(),
        undefined,
        undefined,
        undefined,
        knockdownLore()
      );
      expect(up.current.afflictions.held).toBe('no');
    });

    /* 2026-10-07: Soul knocked down, killed, and held in the temple until somebody looked. */
    it('lets go of every condition at a death', () => {
      const lore = knockdownLore();
      const down = play(
        ['[HP=143/MA=29]:', 'You are flat on your back!'],
        holdRealm(),
        undefined,
        undefined,
        undefined,
        lore
      );
      expect(down.current.afflictions.held).toBe('yes');
      const dead = play(
        ['[HP=143/MA=29]:', 'You are flat on your back!', '[HP=-35/MA=29]:You have been killed!'],
        holdRealm(),
        undefined,
        undefined,
        undefined,
        lore
      );
      expect(dead.current.afflictions).toEqual({
        blind: 'no',
        poisoned: 'no',
        diseased: 'no',
        held: 'no',
        confused: 'no',
        afraid: 'no'
      });
      expect(dead.current.buffs).toEqual([]);
    });

    /*
     * The whole of the reported failure: `Exits.Move` calls
     * `CheckForHoldPerson()` and returns before anybody moves, so no room is
     * coming. Left queued, the step gated the escape, the walk, the lap and
     * retaliation until it went stale — the failure the toll refusal and `You
     * are blind.` have each already shipped once.
     */
    it('consumes the step the hold refused, so nothing waits for a room', () => {
      const tracker = play(
        ['[HP=143/MA=29]:', { send: 'ne' }, 'You are flat on your back!'],
        holdRealm(),
        undefined,
        undefined,
        undefined,
        knockdownLore()
      );
      expect(tracker.current.afflictions.held).toBe('yes');
      expect(tracker.pendingMoves).toBe(0);
    });

    /*
     * A buff landing mid-step refuses nothing, and taking its move would hand
     * the room that *is* coming to the wrong expectation — the one position
     * loss in 113 recorded sessions was exactly that.
     */
    it('leaves the step alone for an onset the realm does not call a hold', () => {
      const tracker = play(
        ['[HP=143/MA=29]:', { send: 'ne' }, 'You feel lucky!'],
        holdRealm(),
        undefined,
        undefined,
        undefined,
        knockdownLore()
      );
      expect(tracker.current.afflictions.held).toBe('unknown');
      expect(tracker.pendingMoves).toBe(1);
    });

    /*
     * `You are held!` is the literal `CheckForHoldPerson` falls back to when
     * the ability is on the character but no active effect carries a sentence
     * to print. Fixed in the server's code, so it is a pattern and needs no
     * realm at all.
     */
    it('reads the server’s own fallback sentence with no realm loaded', () => {
      const tracker = play(['[HP=143/MA=29]:', 'You are held!']);
      expect(tracker.current.afflictions.held).toBe('yes');
    });

    /*
     * Stock MajorMUD answers a held move in a sentence of its own (yang's
     * wire, 2026-11-18). Unread, the run's `ne` stayed pending and the
     * teleport waited behind it.
     */
    it('consumes the step `You can’t seem to move anywhere!` refused', () => {
      const tracker = play(['[HP=49/KAI=16]:', { send: 'ne' }, "You can't seem to move anywhere!"]);
      expect(tracker.current.afflictions.held).toBe('yes');
      expect(tracker.pendingMoves).toBe(0);
    });

    /*
     * The release that needs no sentence, for the realm that ships a
     * twenty-first hold the table does not pair. A held character is refused
     * before it moves, so a step that *landed* is proof the hold was over.
     */
    it('lets go on a step that landed, whatever the wire said', () => {
      const tracker = play(
        [
          '[HP=143/MA=29]:',
          'You are flat on your back!',
          { send: 'ne' },
          'Dragon\u2019s Teeth Hills',
          'Obvious exits: west, northeast',
          '[HP=144/MA=25]:'
        ],
        holdRealm(),
        undefined,
        undefined,
        undefined,
        knockdownLore()
      );
      expect(tracker.current.afflictions.held).toBe('no');
    });
  });

  it('reads the disease, and not somebody else’s', () => {
    const tracker = play([
      '[HP=34]:',
      'SandTiger is inflicted with a hideous rotting disease!',
      'You are inflicted with a hideous rotting disease!',
      'The disease dies down.'
    ]);
    expect(tracker.current.afflictions.diseased).toBe('no');
  });

  /*
   * todo 02's second half: *"blind is also kind of a special case, if you get
   * a room you know you can see, so likely blind can be removed."*
   *
   * The server does not describe a room to a blind character — a look, a peek
   * and a move are all answered with `You are blind.` and no room, which is
   * what `room-unseen` above reads. So a completed room block is the wire
   * stating sight, and it is the backstop for every ending the client cannot
   * read: a stop sentence no table holds, somebody else's cure, a condition
   * that lapsed while the socket was down.
   */
  it('reads a room it could see as proof the blindness is over', () => {
    const tracker = play([
      '[HP=148/MA=24]:',
      'You are blind!',
      '[HP=148/MA=24]:',
      'Crypt, Shadowed Hall',
      'Obvious exits: north, east, west'
    ]);
    expect(tracker.current.afflictions.blind).toBe('no');
  });

  /* And a room says nothing about a condition nobody stated: `unknown` is not
     moved, or the first room of every session would change the flag for every
     character nobody has ever blinded. */
  it('leaves an unstated blindness unknown', () => {
    const tracker = play([
      '[HP=148/MA=24]:',
      'Crypt, Shadowed Hall',
      'Obvious exits: north, east, west'
    ]);
    expect(tracker.current.afflictions.blind).toBe('unknown');
  });

  it('forgets on leaving the realm', () => {
    const tracker = play(['[HP=34]:', 'You are blind.']);
    expect(tracker.current.afflictions.blind).toBe('yes');
    tracker.leaveRealm();
    expect(tracker.current.afflictions.blind).toBe('unknown');
  });
});

/*
 * The duration spells the wire has confirmed on this character. The cast
 * confirmation is the one onset signal the wire frames and names — the
 * per-spell onset sentences are unenumerable realm message data — and the
 * wear-off frames end it.
 */
describe('the duration spells confirmed on this character', () => {
  /** A realm that knows one duration spell and one instant one. */
  function spellWorld(): WorldGraph {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-spells-'));
    const file = path.join(dir, 'rooms.jsonl.gz');
    const header = JSON.stringify({
      v: 5,
      source: 'test',
      rooms: 0,
      generatedAt: 'x',
      spells: [
        { id: 1, n: 'bless', short: 'bls', mana: 5, dur: 100 },
        { id: 2, n: 'minor healing', short: 'mihe', mana: 4 }
      ]
    });
    fs.writeFileSync(file, zlib.gzipSync(header + '\n'));
    const graph = WorldGraph.load(file);
    fs.rmSync(dir, { recursive: true, force: true });
    return graph;
  }

  it('is established by the cast confirmation and ended by the wear-off', () => {
    const tracker = play(['[HP=34]:', 'You cast bless on yourself!']);
    expect(tracker.current.buffs).toHaveLength(1);
    expect(tracker.current.buffs[0]).toMatchObject({ spell: 'bless', by: null });
    const gone = play([
      '[HP=34]:',
      'You cast bless on yourself!',
      'The effects of bless wear off!'
    ]);
    expect(gone.current.buffs).toEqual([]);
  });

  /*
   * The kai vocabulary: no `cast`, no target, and the ending names the power.
   * Both powers sat off this list for a whole session while `Blessings`
   * recast them every thirty seconds (2026-09-04).
   */
  it("is established by a kai power's own confirmation and ended by its stop", () => {
    const up = play([
      '[HP=334/KAI=9]:',
      'You use your knowledge of pressure points!',
      'You are using pressure points!',
      'You invoke the way of the tiger.',
      'You feel ferocious!'
    ]);
    expect(up.current.buffs.map((buff) => buff.spell)).toEqual([
      'pressure points',
      'way of the tiger'
    ]);
    // The ending is the power's own sentence, read from the table rather than a frame.
    const table = spellLoreOf(
      SpellMessageBook.fromRows([
        {
          spell: 'pressure points',
          start: 'You are using pressure points!',
          stop: 'You stop using pressure points.'
        }
      ]),
      new SpellMessageBook()
    );
    const down = play(
      [
        '[HP=334/KAI=9]:',
        'You use your knowledge of pressure points!',
        'You invoke the way of the tiger.',
        'You stop using pressure points.'
      ],
      undefined,
      undefined,
      undefined,
      undefined,
      table
    );
    expect(down.current.buffs.map((buff) => buff.spell)).toEqual(['way of the tiger']);
  });

  /*
   * todo 02, 2026-09-06: *"it doesnt detect blind wearing off ... in this case
   * it is the mummys curse that causes blind and it wore off but it didnt
   * remove blind."*
   *
   * The mummy's breath is spell 84 of `spell-messages.csv`: it **starts** with
   * `You are blind!` and **stops** with a sentence naming the breath and not
   * the condition. So the onset reached `afflictions.blind` through
   * `user-blinded` and the ending reached the buff case, where nothing on
   * `buffs` matched — and the flag stayed `yes` for the session, holding a
   * seventeen-step route with *Blind; waiting here until you can see again.*
   */
  it("clears the condition a wear-off's own start turned on", () => {
    const table = spellLoreOf(
      SpellMessageBook.fromRows([
        {
          spell: 'breathes',
          start: 'You are blind!',
          stop: "The effects of the mummy's breath wears off!"
        }
      ]),
      new SpellMessageBook()
    );
    const blind = play(
      ['[HP=148/MA=24]:', 'The small mummy breathes on you!', 'You are blind!'],
      undefined,
      undefined,
      undefined,
      undefined,
      table
    );
    expect(blind.current.afflictions.blind).toBe('yes');

    const over = play(
      [
        '[HP=148/MA=24]:',
        'The small mummy breathes on you!',
        'You are blind!',
        "The effects of the mummy's breath wears off!"
      ],
      undefined,
      undefined,
      undefined,
      undefined,
      table
    );
    expect(over.current.afflictions.blind).toBe('no');
  });

  /*
   * And it does not read every wear-off as a cure. An ordinary blessing's
   * start is flavour text that turns nothing on, so the condition is left
   * exactly where it was — which is the positive control for the case above:
   * a reducer that cleared `blind` on any wear-off at all would pass that one
   * perfectly.
   */
  it('leaves a condition alone when the wear-off starts nothing', () => {
    const table = spellLoreOf(
      SpellMessageBook.fromRows([
        {
          spell: 'protection from evil',
          start: 'You feel safe from evil!',
          stop: 'You no longer feel safe from evil!'
        }
      ]),
      new SpellMessageBook()
    );
    const still = play(
      [
        '[HP=148/MA=24]:',
        'You are blind!',
        'You cast protection from evil, and Festus is surrounded in a white glow!',
        'You no longer feel safe from evil!'
      ],
      undefined,
      undefined,
      undefined,
      undefined,
      table
    );
    expect(still.current.afflictions.blind).toBe('yes');
    expect(still.current.buffs).toEqual([]);
  });

  it('records who blessed this character, for the wear-off notification', () => {
    const tracker = play(['[HP=34]:', 'Naji casts bless on you!']);
    expect(tracker.current.buffs[0]).toMatchObject({ spell: 'bless', by: 'Naji' });
  });

  it('tracks neither an instant amount nor a cast on somebody else', () => {
    const tracker = play([
      '[HP=34]:',
      'You cast major healing on yourself, healing 16 damage!',
      'Naji casts mend on Naji!',
      'You cast bless on Sir!'
    ]);
    expect(tracker.current.buffs).toEqual([]);
  });

  /*
   * The pre-cast announcement is not the confirmation: the cast can still
   * fizzle, and a buff recorded from it is a shield believed up for the whole
   * fallback clock while it may never have landed.
   */
  it('does not establish a buff from a moves-to-cast announcement', () => {
    const tracker = play([
      '[HP=34]:',
      'Name: Vaelor    Lives/CP: 3/12',
      '[HP=34]:',
      'Naji moves to cast bless upon Vaelor.'
    ]);
    expect(tracker.current.name).toBe('Vaelor');
    expect(tracker.current.buffs).toEqual([]);
  });

  it('refreshes a recast rather than listing it twice', () => {
    const tracker = play([
      '[HP=34]:',
      'You cast bless on yourself!',
      'You cast bless on yourself!'
    ]);
    expect(tracker.current.buffs).toHaveLength(1);
  });

  it('asks the realm whether the spell lasts, where the realm can say', () => {
    // The realm states a duration: tracked.
    expect(
      play(['[HP=34]:', 'You cast bless on yourself!'], spellWorld()).current.buffs
    ).toHaveLength(1);
    // The realm knows the spell and states none: an instant, not a buff.
    expect(
      play(['[HP=34]:', 'You cast minor healing on yourself!'], spellWorld()).current.buffs
    ).toEqual([]);
    // A spell the realm cannot name is kept — a derivative realm's buff is
    // still a buff, and the fallback clock bounds its life.
    expect(
      play(['[HP=34]:', 'You cast strange glow on yourself!'], spellWorld()).current.buffs
    ).toHaveLength(1);
  });

  it('matches a wear-off through the realm table, so two spellings are one spell', () => {
    const tracker = play(
      ['[HP=34]:', 'You cast bls on yourself!', 'The effects of bless wear off!'],
      spellWorld()
    );
    expect(tracker.current.buffs).toEqual([]);
  });

  it('leaves the list alone for a wear-off naming nothing on it', () => {
    const tracker = play([
      '[HP=34]:',
      'You cast bless on yourself!',
      "The effects of the mummy's curse wears off!"
    ]);
    expect(tracker.current.buffs).toHaveLength(1);
  });

  it('dies with the character, and does not survive leaving the realm', () => {
    const dead = play(['[HP=34]:', 'You cast bless on yourself!', 'You have been killed!']);
    expect(dead.current.buffs).toEqual([]);
    const left = play(['[HP=34]:', 'You cast bless on yourself!']);
    expect(left.current.buffs).toHaveLength(1);
    left.leaveRealm();
    expect(left.current.buffs).toEqual([]);
  });
});

/*
 * The spell message table: the server's own sentence for each effect landing
 * and ending, keyed by spell, and what the wire teaches where the table is
 * silent. Reported 2026-09-04 as two kai powers recast every thirty seconds:
 * the powers' sentences matched no frame, so nothing put them on this list
 * or took them off it.
 */
describe('the spell message table and what it teaches', () => {
  const SHEET = [
    'Name: Vaelor                           Lives/CP:     41/0',
    'Race: Half-Ogre   Exp: 40077160        Perception:     68',
    'Class: Mystic     Level: 28            Stealth:       101',
    'Hits:   334/334   Armour Class:   0/32 Thievery:        0',
    'Kai:      2/27                         Traps:           0',
    '                                       Picklocks:       0',
    'Strength:  100    Agility: 80          Tracking:        0',
    'Intellect: 60     Health:  85          Martial Arts:  166',
    'Willpower: 30     Charm:   60          MagicRes:       52'
  ];
  /** The `st` sheet with the given effect lines at its foot, terminated by the prompt. */
  const sheet = (...tail: string[]): string[] => [...SHEET, ...tail, '[HP=334/KAI=2]:'];

  /** An effect ledger that remembers, as `RealmLore`'s does, without a file. */
  function ledger(): EffectLedger & { rows: Map<string, LearnedEffect> } {
    const rows = new Map<string, LearnedEffect>();
    return {
      rows,
      seen: (text) => rows.get(effectKey(text)) ?? null,
      lasting: (text, lasting, at) => {
        const held = rows.get(effectKey(text));
        rows.set(effectKey(text), { ...held, text: text.trim(), at: held?.at ?? at, lasting });
      },
      causes: (text, condition, verdict) => {
        const held = rows.get(effectKey(text));
        if (!held || held.lasting !== 'yes') return;
        const causes = { ...held.causes };
        if (verdict === null) delete causes[condition];
        else if (causes[condition] !== 'confirmed') causes[condition] = verdict;
        const next: LearnedEffect = { ...held };
        if (Object.keys(causes).length > 0) next.causes = causes;
        else delete next.causes;
        rows.set(effectKey(text), next);
      }
    };
  }

  function table(): {
    lore: SpellLore;
    effects: ReturnType<typeof ledger>;
    taught: Array<{ spell: string; kind: SpellMessageKind; text: string }>;
    forgot: Array<{ spell: string; kind: SpellMessageKind }>;
  } {
    const taught: Array<{ spell: string; kind: SpellMessageKind; text: string }> = [];
    const forgot: Array<{ spell: string; kind: SpellMessageKind }> = [];
    const effects = ledger();
    const shipped = SpellMessageBook.fromRows([
      {
        spell: 'way of the tiger',
        start: 'You feel ferocious!',
        stop: 'The effects of way of the tiger wear off!'
      },
      {
        spell: 'pressure points',
        start: 'You are using pressure points!',
        stop: 'You stop using pressure points.'
      },
      { spell: 'speed', start: 'You feel fast!', stop: 'You slow down.' },
      { spell: 'way of the mantis', start: 'You feel fast!', stop: 'You slow down.' },
      { spell: 'bless', start: 'You feel lucky!', stop: 'The effects of bless wear off!' },
      { spell: 'chant', start: 'You feel lucky!', stop: 'The effects of bless wear off!' }
    ]);
    const lore = spellLoreOf(shipped, new SpellMessageBook(), {
      learned: (spell, kind, text) => taught.push({ spell, kind, text }),
      unlearned: (spell, kind) => forgot.push({ spell, kind }),
      effects
    });
    return { lore, effects, taught, forgot };
  }
  const names = (tracker: CharacterTracker): string[] =>
    tracker.current.buffs.map((buff) => buff.spell);

  it('establishes a buff from the table’s own sentence, with no cast in front of it', () => {
    const { lore } = table();
    const tracker = play(
      ['[HP=34]:', 'You are using pressure points!'],
      undefined,
      undefined,
      undefined,
      undefined,
      lore
    );
    expect(names(tracker)).toEqual(['pressure points']);
    // The sheet restating it a minute later changes nothing, least of all when it was applied.
    const restated = play(
      [
        '[HP=34]:',
        'You are using pressure points!',
        { wait: 60_000 },
        'You are using pressure points!'
      ],
      undefined,
      undefined,
      undefined,
      undefined,
      lore
    );
    expect(restated.current.buffs).toHaveLength(1);
    expect(restated.current.buffs[0]!.appliedAt).toBe(tracker.current.buffs[0]!.appliedAt);
  });

  it('ends a buff by its own sentence, whatever shape the sentence has', () => {
    const { lore } = table();
    const tracker = play(
      ['[HP=34]:', 'You cast speed on yourself!', { wait: 30_000 }, 'You slow down.'],
      undefined,
      undefined,
      undefined,
      undefined,
      lore
    );
    expect(tracker.current.buffs).toEqual([]);
  });

  it('keeps every spell a shared sentence could mean as candidates', () => {
    const { lore } = table();
    const tracker = play(
      ['[HP=34]:', 'You feel lucky!'],
      undefined,
      undefined,
      undefined,
      undefined,
      lore
    );
    expect(tracker.current.buffs).toHaveLength(1);
    expect(tracker.current.buffs[0]).toMatchObject({ spell: 'bless', candidates: ['chant'] });
    // The cast a moment before names which, and no candidates are kept.
    const cast = play(
      ['[HP=34]:', 'You cast chant on yourself!', 'You feel lucky!'],
      undefined,
      undefined,
      undefined,
      undefined,
      lore
    );
    expect(cast.current.buffs).toHaveLength(1);
    expect(cast.current.buffs[0]!.spell).toBe('chant');
    expect(cast.current.buffs[0]!.candidates).toBeUndefined();
    // And the shared ending ends it under either name.
    const gone = play(
      ['[HP=34]:', 'You feel lucky!', 'The effects of bless wear off!'],
      undefined,
      undefined,
      undefined,
      undefined,
      lore
    );
    expect(gone.current.buffs).toEqual([]);
  });

  it('reads the stat sheet as the listing of what is up', () => {
    const { lore } = table();
    const tracker = play(
      [
        '[HP=34]:',
        'You cast bless on yourself!',
        'You feel lucky!',
        'You cast strange glow on yourself!',
        { wait: 120_000 },
        ...sheet('You feel ferocious!')
      ],
      undefined,
      undefined,
      undefined,
      undefined,
      lore
    );
    // bless: its start is known and the sheet did not print it — gone.
    // strange glow: nothing knows its start, so the sheet cannot judge it — kept.
    // way of the tiger: on the sheet, on the list.
    expect(names(tracker).sort()).toEqual(['strange glow', 'way of the tiger']);
  });

  it('learns the start of a spell the table lacks from the cast it follows', () => {
    const { lore, taught } = table();
    play(
      ['[HP=34]:', 'You cast strange glow on yourself!', 'You shimmer with a strange light.'],
      undefined,
      undefined,
      undefined,
      undefined,
      lore
    );
    expect(taught).toEqual([
      { spell: 'strange glow', kind: 'start', text: 'You shimmer with a strange light.' }
    ]);
    // Learned, the sentence establishes the buff on its own — and the sheet can now judge it.
    const later = play(
      ['[HP=34]:', 'You shimmer with a strange light.', { wait: 60_000 }, ...sheet()],
      undefined,
      undefined,
      undefined,
      undefined,
      lore
    );
    expect(later.current.buffs).toEqual([]);
  });

  /*
   * The line naming the thug is nobody's lesson, and a line ten seconds after
   * the cast is not its onset — it is, by the single-suspect rule, taken for
   * the ending of the one buff whose ending nobody knows, which is what the
   * next `st` sheet exists to confirm or take back.
   */
  it('does not learn a start from a line that arrives long after the cast, or that names somebody', () => {
    const { lore, taught } = table();
    play(
      [
        'Town Square',
        'Also here: thug.',
        'Obvious exits: north',
        '[HP=34]:',
        'You cast strange glow on yourself!',
        'The thug nods.',
        { wait: 10_000 },
        'You shimmer with a strange light.'
      ],
      undefined,
      undefined,
      undefined,
      undefined,
      lore
    );
    expect(taught.filter((lesson) => lesson.kind === 'start')).toEqual([]);
    expect(taught.map((lesson) => lesson.text)).not.toContain('The thug nods.');
  });

  it('learns the one unknown ending when one such buff is up, and acts on it', () => {
    const { lore, taught } = table();
    const tracker = play(
      [
        '[HP=34]:',
        'You cast strange glow on yourself!',
        'You shimmer with a strange light.',
        { wait: 60_000 },
        'The strange light fades.'
      ],
      undefined,
      undefined,
      undefined,
      undefined,
      lore
    );
    expect(taught.map((lesson) => `${lesson.kind}: ${lesson.text}`)).toEqual([
      'start: You shimmer with a strange light.',
      'stop: The strange light fades.'
    ]);
    expect(tracker.current.buffs).toEqual([]);
  });

  it('holds an ending against several suspects until the sheet says which', () => {
    const { lore, taught } = table();
    const tracker = play(
      [
        '[HP=34]:',
        'You cast strange glow on yourself!',
        'You shimmer with a strange light.',
        { wait: 5_000 },
        'You cast odd hum on yourself!',
        'You hum oddly.',
        { wait: 60_000 },
        'The strange light fades.'
      ],
      undefined,
      undefined,
      undefined,
      undefined,
      lore
    );
    // Two buffs with unknown endings: nothing is concluded yet.
    expect(names(tracker).sort()).toEqual(['odd hum', 'strange glow']);
    expect(taught.filter((lesson) => lesson.kind === 'stop')).toEqual([]);

    const settled = play(
      [
        '[HP=34]:',
        'You cast strange glow on yourself!',
        'You shimmer with a strange light.',
        { wait: 5_000 },
        'You cast odd hum on yourself!',
        'You hum oddly.',
        { wait: 60_000 },
        'The strange light fades.',
        { wait: 2_000 },
        ...sheet('You hum oddly.')
      ],
      undefined,
      undefined,
      undefined,
      undefined,
      lore
    );
    // The sheet still lists odd hum, so the sentence was not its ending; it has
    // stopped listing strange glow, whose start it knows — that is the one.
    expect(names(settled)).toEqual(['odd hum']);
    expect(taught.filter((lesson) => lesson.kind === 'stop')).toEqual([
      { spell: 'strange glow', kind: 'stop', text: 'The strange light fades.' }
    ]);
  });

  it('takes back a learned ending the sheet contradicts', () => {
    const { lore, taught, forgot } = table();
    const tracker = play(
      [
        '[HP=34]:',
        'You cast strange glow on yourself!',
        'You shimmer with a strange light.',
        { wait: 60_000 },
        'The room grows quiet.',
        { wait: 5_000 },
        ...sheet('You shimmer with a strange light.')
      ],
      undefined,
      undefined,
      undefined,
      undefined,
      lore
    );
    expect(taught.some((lesson) => lesson.text === 'The room grows quiet.')).toBe(true);
    expect(forgot).toEqual([{ spell: 'strange glow', kind: 'stop' }]);
    expect(lore.stopOf('strange glow')).toBeNull();
    expect(names(tracker)).toEqual(['strange glow']);
  });

  /*
   * An effect somebody *else* landed, which the learning here could never see
   * before (todo 00, 2026-09-12): it matches no frame, follows no cast of this
   * character's, and names no spell any table on disk holds. The stat sheet is
   * what answers for it — the server prints every timed effect's own landing
   * line on the sheet, friend or foe alike — so the sentence is the identity
   * and the sheet is the listing that maintains it.
   */
  it('learns an effect nobody cast on the sheet that reprints it', () => {
    const { lore, effects } = table();
    const tracker = play(
      [
        '[HP=334/KAI=2]:',
        'You are enveloped in a green jelly!',
        ...sheet('You are enveloped in a green jelly!')
      ],
      undefined,
      undefined,
      undefined,
      undefined,
      lore
    );
    expect(effects.seen('You are enveloped in a green jelly!')?.lasting).toBe('yes');
    expect(names(tracker)).toEqual(['effect: You are enveloped in a green jelly!']);
    // And it is the realm's from now on: the sentence reads as that effect's
    // start without a sheet in front of it.
    expect(lore.match('You are enveloped in a green jelly!')?.starts).toEqual([
      'effect: you are enveloped in a green jelly!'
    ]);
  });

  it('learns its ending from the one sentence left unclaimed while it is up', () => {
    const { lore, taught } = table();
    const tracker = play(
      [
        '[HP=334/KAI=2]:',
        'You are enveloped in a green jelly!',
        ...sheet('You are enveloped in a green jelly!'),
        { wait: 60_000 },
        'The green jelly dissolves.'
      ],
      undefined,
      undefined,
      undefined,
      undefined,
      lore
    );
    expect(names(tracker)).toEqual([]);
    expect(taught).toContainEqual({
      spell: 'effect: You are enveloped in a green jelly!',
      kind: 'stop',
      text: 'The green jelly dissolves.'
    });
  });

  /*
   * What the effect *does*, deduced — the whole of the evidence, and the bar
   * for acting on it. A suspicion is written down; only the effect and the
   * condition ending together turns it into the verdict that clears a flag.
   */
  it('suspects an unnameable effect of the condition nothing else explains', () => {
    const { lore, effects } = table();
    play(
      [
        '[HP=334/KAI=2]:',
        'You are enveloped in a green jelly!',
        ...sheet('You are enveloped in a green jelly!'),
        'Poison burns through your veins!'
      ],
      undefined,
      undefined,
      undefined,
      undefined,
      lore
    );
    expect(effects.seen('You are enveloped in a green jelly!')?.causes).toEqual({
      poisoned: 'suspected'
    });
  });

  it('confirms it when the effect and the condition end together, and clears the flag after', () => {
    const { lore, effects } = table();
    const first = play(
      [
        '[HP=334/KAI=2]:',
        'You are enveloped in a green jelly!',
        ...sheet('You are enveloped in a green jelly!'),
        'Poison burns through your veins!',
        { wait: 60_000 },
        'The green jelly dissolves.',
        'The dizzying poison runs its course.'
      ],
      undefined,
      undefined,
      undefined,
      undefined,
      lore
    );
    expect(first.current.afflictions.poisoned).toBe('no');
    expect(effects.seen('You are enveloped in a green jelly!')?.causes).toEqual({
      poisoned: 'confirmed'
    });

    /*
     * And the next time, the ending alone is enough — which is the deadlock
     * this exists to break: the poison flag came off on the effect's own
     * sentence, with nothing else said about it.
     */
    const second = play(
      [
        '[HP=334/KAI=2]:',
        'You are enveloped in a green jelly!',
        'Poison burns through your veins!',
        { wait: 60_000 },
        'The green jelly dissolves.'
      ],
      undefined,
      undefined,
      undefined,
      undefined,
      lore
    );
    expect(second.current.afflictions.poisoned).toBe('no');
  });

  it('drops the suspicion when the condition ends while the effect is still up', () => {
    const { lore, effects } = table();
    play(
      [
        '[HP=334/KAI=2]:',
        'You are enveloped in a green jelly!',
        ...sheet('You are enveloped in a green jelly!'),
        'Poison burns through your veins!',
        { wait: 10_000 },
        'The dizzying poison runs its course.'
      ],
      undefined,
      undefined,
      undefined,
      undefined,
      lore
    );
    // The jelly is still on the list and the poison has gone: the two are
    // unrelated, and a suspicion the wire contradicted is not a weaker one.
    expect(effects.seen('You are enveloped in a green jelly!')?.causes).toBeUndefined();
  });

  it('suspects nothing while a named spell already explains the condition', () => {
    const { lore, effects } = table();
    play(
      [
        '[HP=334/KAI=2]:',
        'You are enveloped in a green jelly!',
        ...sheet('You are enveloped in a green jelly!'),
        'You are blind!'
      ],
      undefined,
      undefined,
      undefined,
      undefined,
      lore
    );
    // Blindness is not poison and nothing named is up for it either, so the
    // jelly is suspected of that one instead — the deduction is per condition.
    expect(effects.seen('You are enveloped in a green jelly!')?.causes).toEqual({
      blind: 'suspected'
    });
  });

  it('never reads a line of the sheet as an ending', () => {
    const { lore } = table();
    /*
     * The sheet's lines arrive twice — once each as their own block, then
     * again as the batch — and one of them saying an effect is up must not be
     * read as the end of the one buff whose ending nobody knows.
     */
    const tracker = play(
      [
        '[HP=334/KAI=2]:',
        'You cast odd hum on yourself!',
        ...sheet('You are enveloped in a green jelly!')
      ],
      undefined,
      undefined,
      undefined,
      undefined,
      lore
    );
    expect(names(tracker)).toContain('odd hum');
  });

  /*
   * Todo 33: `ar mace` on orohost printed the heavy line after the equip and
   * the client spent an `st` on it, then wrote it down as no lasting effect.
   * The control is an unclaimed sentence in the same place, which does ask.
   */
  it('wants no stat sheet for the equip reply’s heavy line', () => {
    const { lore } = table();
    const opening = [
      '[HP=34]:',
      'You cast strange glow on yourself!',
      'You shimmer with a strange light.',
      { wait: 60_000 },
      'You are now holding platinum mace.'
    ];
    const heavy = play(
      [...opening, 'This weapon feels heavy in your hands.'],
      undefined,
      undefined,
      undefined,
      undefined,
      lore
    );
    expect(heavy.takeSheetRequest()).toBe(false);
    const control = play(
      [...opening, 'The strange light fades.'],
      undefined,
      undefined,
      undefined,
      undefined,
      table().lore
    );
    expect(control.takeSheetRequest()).toBe(true);
  });

  it('wants the stat sheet only when a sheet could settle the question', () => {
    const { lore } = table();
    // A learned start means the sheet would print it: one buff, one unknown ending — ask.
    const single = play(
      [
        '[HP=34]:',
        'You cast strange glow on yourself!',
        'You shimmer with a strange light.',
        { wait: 60_000 },
        'The strange light fades.'
      ],
      undefined,
      undefined,
      undefined,
      undefined,
      lore
    );
    expect(single.takeSheetRequest()).toBe(true);
    // Taken once.
    expect(single.takeSheetRequest()).toBe(false);

    /*
     * Nothing knows this buff's start, so no sheet could say whether *it* is
     * gone — but the sheet can still say whether the sentence that arrived is
     * an effect of its own, which is a question nothing else answers (todo
     * 00). So it is asked, and then it is settled for good: the sheet comes
     * back without the sentence, the realm writes down that it is no lasting
     * effect, and the next sighting asks nothing.
     */
    const { lore: second, effects } = table();
    const blind = play(
      [
        '[HP=34]:',
        'You cast odd hum on yourself!',
        { wait: 60_000 },
        'The hum dies away.',
        ...sheet()
      ],
      undefined,
      undefined,
      undefined,
      undefined,
      second
    );
    expect(blind.takeSheetRequest()).toBe(true);
    expect(effects.seen('The hum dies away.')?.lasting).toBe('no');

    // Same realm, same sentence, a session later: the question is answered.
    const again = play(
      ['[HP=34]:', 'You cast odd hum on yourself!', { wait: 60_000 }, 'The hum dies away.'],
      undefined,
      undefined,
      undefined,
      undefined,
      second
    );
    expect(again.takeSheetRequest()).toBe(false);

    // A line naming somebody in the room is nobody's question.
    const emote = play(
      [
        'Town Square',
        'Also here: thug.',
        'Obvious exits: north',
        '[HP=34]:',
        'You cast strange glow on yourself!',
        'You shimmer with a strange light.',
        { wait: 60_000 },
        'The thug nods.'
      ],
      undefined,
      undefined,
      undefined,
      undefined,
      lore
    );
    expect(emote.takeSheetRequest()).toBe(false);
  });

  /*
   * A line inside a listing is nobody's question either (2026-09-12). The `i`
   * listing's keys row and the `pro` listing's last line both have the shape,
   * both reach the tracker typed `unknown` — every line of a batch does — and
   * both were suspected, spent one `st` between them (`src: automation` in the
   * capture) and were written down as no lasting effect, out loud. The same
   * sentence on its own, with nothing collecting, is still the question.
   */
  /*
   * `You giggle loudly!` fits the effect shape exactly, and did cost a sheet
   * (live, 2026-09-12). With the action table shipped it is conversation and
   * asks for nothing; without it the sheet is still the question, which is
   * the control.
   */
  it('does not take an emote for an effect, nor an aimed one for a swing', () => {
    const lines = [
      '[HP=34]:',
      'You giggle loudly!',
      'Soul giggles loudly at you!',
      'You giggle at Soul!',
      'Galen winks at angry chimera!'
    ];
    const bare = play(lines);
    expect(bare.takeSheetRequest()).toBe(true);
    // The aimed forms fit the miss frames: this character was fighting a
    // *player*, and a wink put two names in the room.
    expect(bare.current.combat.target).toBe('Soul');
    const present = (tracker: CharacterTracker): string[] =>
      tracker.current.room.occupants.map((who) => who.name);
    expect(present(bare)).toEqual(['Galen', 'angry chimera']);

    const read = play(lines, undefined, undefined, undefined, undefined, undefined, shipped());
    expect(read.takeSheetRequest()).toBe(false);
    expect(read.current.combat.target).toBeNull();
    expect(present(read)).toEqual([]);
  });

  it('does not take a line inside a listing for an effect', () => {
    const { lore } = table();
    const inventory = play(
      [
        '[HP=34]:',
        'You are carrying 1 runic coin, visored greathelm (Head), shimmering longsword (Weapon Hand)',
        'You have no keys.',
        'Wealth: 1081100 copper farthings',
        'Encumbrance: 2525/4800 - Medium [52%]',
        '[HP=34]:'
      ],
      undefined,
      undefined,
      undefined,
      undefined,
      lore
    );
    expect(inventory.takeSheetRequest()).toBe(false);

    const profile = play(
      [
        '[HP=34]:',
        'Player ID:           187',
        'Location:            9,719',
        'Recover Password:    Off',
        'You do not have a suicide password set.',
        'Recent Deaths:',
        '9/9/2026 9:55 PM - Festus - 1/2372',
        '[HP=34]:'
      ],
      undefined,
      undefined,
      undefined,
      undefined,
      lore
    );
    expect(profile.takeSheetRequest()).toBe(false);

    // The control: the same sentence with nothing collecting is a candidate.
    const alone = play(
      ['[HP=34]:', 'You do not have a suicide password set.'],
      undefined,
      undefined,
      undefined,
      undefined,
      lore
    );
    expect(alone.takeSheetRequest()).toBe(true);
  });

  it('measures a duration only from an ending it recognised', () => {
    const { lore } = table();
    const durations: Record<string, number> = {};
    const tracker = new CharacterTracker(
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      lore
    );
    tracker.useBelongings({
      ...NO_BELONGINGS,
      rememberSpellDuration: (spell, seconds) => {
        durations[spell] = seconds;
      }
    });
    const classifier = new Classifier(undefined, (text) => lore.match(text));
    let at = 1_700_000_000_000;
    const feed = (plain: string, after = 1): void => {
      at += after;
      const { block, batch } = classifier.classify({
        seq: at,
        at,
        text: plain,
        plain,
        terminator: 'newline'
      });
      tracker.apply(block);
      if (batch) tracker.apply(batch, batch.rows);
    };
    feed('[HP=34]:');
    feed('You cast speed on yourself!');
    feed('You cast strange glow on yourself!');
    feed('You shimmer with a strange light.');
    feed('You slow down.', 60_000);
    feed('The strange light fades.', 10_000);
    expect(Object.keys(durations)).toEqual(['speed']);
    expect(durations['speed']).toBeCloseTo(60, 0);
  });
});

/*
 * What a party member is fighting, from the sentences the server volunteers
 * about other people's blows — the fact `automation.party.assistLeader` acts
 * on. Only a member; only a target that is not this character or a person.
 */
describe('what a party member was last seen fighting', () => {
  /* The listing puts Soul in the party, and the follow sentence makes them the leader. */
  const inParty = [
    '[HP=33]:',
    'The following people are in your travel party:',
    '  Vaelor                        (Warrior)             [H:100%]  - Frontrank',
    '  Soul                          (Paladin)    [M:100%] [H:100%]  - Backrank',
    '[HP=33]:',
    'You are following Soul.'
  ];

  it('records the leader’s target from an opening on a monster', () => {
    const tracker = play([...inParty, 'Soul moves to attack giant rat!']);
    expect(tracker.current.party.following).toBe('Soul');
    expect(tracker.current.party.engaged['Soul']).toMatchObject({
      kind: 'mob',
      target: 'giant rat'
    });
  });

  it('ignores somebody outside the party, and a blow on this character', () => {
    const tracker = play([
      ...inParty,
      'Rend moves to attack giant rat!',
      'Soul moves to attack you!'
    ]);
    expect(Object.keys(tracker.current.party.engaged)).toEqual([]);
  });

  /*
   * The same sentences read the other way round: what is attacking a member —
   * the fact `automation.party.defendParty` acts on. `engaged` is the fight a
   * member chose; this is the fight brought to them, and a member being
   * pummelled without swinging back is exactly the case defending exists for.
   */
  it('records a monster’s blow on a member, with the article dropped', () => {
    const tracker = play([
      ...inParty,
      'Frozen Lake',
      'Also here: Soul, massive ice dragon.',
      'Obvious exits: north',
      'The massive ice dragon snaps at Soul with its fangs!'
    ]);
    expect(tracker.current.party.threatened['Soul']?.target).toBe('massive ice dragon');
    // And the member's own fight is untouched: Soul has not swung.
    expect(tracker.current.party.engaged['Soul']).toBeUndefined();
  });

  /* A member swinging is `engaged`'s fact, never a threat to the target. */
  it('never records a member as the attacker', () => {
    const tracker = play([...inParty, 'Soul swings at Vaelor with his axe!']);
    expect(Object.keys(tracker.current.party.threatened)).toEqual([]);
  });

  it('ignores a blow on somebody outside the party', () => {
    const tracker = play([...inParty, 'The giant rat claws at Rend with its claws!']);
    expect(Object.keys(tracker.current.party.threatened)).toEqual([]);
  });
});

/*
 * The registry used to die with the session, and the Worn tab said *nobody has
 * looked at Soul yet* about a player looked at the evening before by another
 * character. What the realm knows about a player is seeded in, remembered as
 * it changes, and absorbed from the other sessions on the realm.
 */
describe('what the realm remembers about a player', () => {
  const LOOK = [
    '[ Soul Guardian ](Valor)',
    'He is equipped with:',
    '',
    'silk gloves                    (Hands)',
    '[HP=334/KAI=27]:'
  ];

  /** A realm's book, in memory: what a session remembers is what the next one recalls. */
  function realm(seed: readonly PlayerFacts[] = []) {
    const held = new Map(seed.map((facts) => [facts.name.toLowerCase(), facts]));
    const remembered: PlayerFacts[] = [];
    const view: RealmPlayers = {
      recall: () => [...held.values()],
      remember: (facts) => {
        remembered.push(facts);
        held.set(facts.name.toLowerCase(), facts);
      },
      subscribe: () => () => {}
    };
    return { view, remembered, held };
  }

  it('tells the realm what a look showed, and only the facts about the player', () => {
    const { view, remembered, held } = realm();
    play(LOOK, undefined, undefined, undefined, view);
    // What the realm *holds* is the record to read: a look is remembered as
    // its parts arrive, and the last of them carries the whole.
    expect(remembered.length).toBeGreaterThan(0);
    const soul = held.get('soul');
    expect(soul).toMatchObject({
      gang: 'Valor',
      equipment: [{ name: 'silk gloves', slot: 'Hands' }]
    });
    expect(soul?.equipmentAt).not.toBeNull();
    // Whether *this* session has seen them online is not the realm's to say.
    expect(soul).not.toHaveProperty('online');
    expect(soul).not.toHaveProperty('inParty');
  });

  it('starts a fresh session on the realm already knowing the kit, and nobody online', () => {
    const { view } = realm();
    play(LOOK, undefined, undefined, undefined, view);

    const next = new CharacterTracker(undefined, undefined, undefined, undefined, view);
    expect(next.players['soul']).toMatchObject({
      equipment: [{ name: 'silk gloves', slot: 'Hands' }],
      gang: 'Valor',
      online: false,
      inParty: false
    });
  });

  /*
   * The entry room prints after `E` and before the first prompt, while the
   * phase is still `authenticating` (todo 748; wire,
   * `logs/2026-09-02_21-04-28_festus:250-263`). Held until the prompt, and told
   * then; never from the menu itself.
   */
  const ENTRY = [
    '[E] . Enter the Realm',
    '[PARADIGM]: E',
    'Bank of Godfrey',
    'Also here: Aries*.',
    'Obvious exits: north, east, closed gate west'
  ];

  it('tells the book who stood in the entry room once the first prompt lands', () => {
    const before = realm();
    const menu = play(ENTRY, undefined, undefined, undefined, before.view);
    expect(menu.current.phase).not.toBe('in-game');
    expect(menu.players['aries']).toBeDefined();
    expect(before.remembered).toEqual([]);

    const { view, held } = realm();
    play([...ENTRY, '[HP=80/KAI=5]:'], undefined, undefined, undefined, view);
    expect(held.get('aries')).toBeDefined();
  });

  /* A reconnect is a new session on the same realm, not a new realm. */
  it('seeds the realm back in on reset', () => {
    const { view } = realm();
    const tracker = play(LOOK, undefined, undefined, undefined, view);
    tracker.reset();
    expect(tracker.players['soul']?.equipment).toEqual([{ name: 'silk gloves', slot: 'Hands' }]);
    expect(tracker.players['soul']?.online).toBe(false);
  });

  it('absorbs what another session learned, says whether it changed, and never hands it back', () => {
    const { view, remembered } = realm();
    const tracker = new CharacterTracker(undefined, undefined, undefined, undefined, view);
    const seen: PlayerFacts = {
      name: 'Soul',
      alignment: null,
      title: null,
      gang: 'Valor',
      level: null,
      race: null,
      className: null,
      gangRank: null,
      client: null,
      extendedRemotes: 'unknown',
      equipment: [{ name: 'gilded robes', slot: 'Torso' }],
      equipmentAt: 1_700_000_000_500,
      lastRoom: null,
      lastRoomName: null,
      lastRoomAt: null,
      lastSeen: 1_700_000_000_500,
      vitals: null,
      vitalsAt: null
    };
    expect(tracker.absorbPlayers([seen])).toBe(true);
    expect(tracker.players['soul']?.equipment).toEqual(seen.equipment);
    expect(tracker.absorbPlayers([seen])).toBe(false);
    expect(remembered).toEqual([]);
  });
});

/*
 * Dying takes everything off and leaves it in the pack, and at that moment
 * `CarriedItem.slot` is null on every item — a slot is where the *listing* said
 * something sits, and the listing no longer says. So a character standing up
 * after a death has a pack full of kit and nothing that knows which helm was on
 * its head. `CharacterState.loadout` is the memory that answers that.
 */
describe('what was in each worn slot', () => {
  const feeder = () => {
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

  /* The listing is the only thing that states a slot. */
  const listing = (feed: (t: string) => void, carrying: string): void => {
    feed(`You are carrying ${carrying}`);
    feed('You have no keys.');
    feed('Wealth: 0 copper farthings');
    feed('Encumbrance: 868/4800 - Light [18%]');
    feed('[HP=334/KAI=27]:');
  };

  it('is learned from a listing that names a slot', () => {
    const { tracker, feed } = feeder();
    listing(feed, 'padded helm (Head), rope');
    expect(tracker.current.loadout).toEqual([
      { slot: 'Head', item: 'padded helm', at: expect.any(Number), locked: null }
    ]);
  });

  /* The state this exists for: everything off, everything still in the pack. */
  it('survives the kit coming off', () => {
    const { tracker, feed } = feeder();
    listing(feed, 'padded helm (Head)');
    listing(feed, 'padded helm');
    expect(tracker.current.inventory.items[0]?.equipped).toBe(false);
    expect(tracker.current.loadout).toHaveLength(1);
  });

  it('follows a swap made by hand', () => {
    const { tracker, feed } = feeder();
    listing(feed, 'padded helm (Head)');
    listing(feed, 'iron helm (Head), padded helm');
    expect(tracker.current.loadout).toEqual([
      { slot: 'Head', item: 'iron helm', at: expect.any(Number), locked: null }
    ]);
  });

  it('has none before a listing has named one', () => {
    const { tracker } = feeder();
    expect(tracker.current.loadout).toEqual([]);
  });

  /*
   * Restored at `reset()` from the character's own record, beside the
   * balances, and for the same reason: a reconnect is a new session and has to
   * be seeded like the first one.
   */
  it('is restored from the record on a new connection', () => {
    const kept = [{ slot: 'Head', item: 'padded helm', at: 1_600_000_000_000, locked: null }];
    const { tracker } = feeder();

    tracker.useBelongings({ ...NO_BELONGINGS, recallLoadout: () => kept });
    tracker.reset();

    expect(tracker.current.loadout).toEqual(kept);
  });

  it('writes a slot down the moment a listing names one', () => {
    const written: string[][] = [];
    const { tracker, feed } = feeder();

    tracker.useBelongings({
      ...NO_BELONGINGS,
      rememberLoadout: (loadout) => written.push(loadout.map((worn) => worn.item))
    });
    listing(feed, 'padded helm (Head)');
    // The same listing again: nothing moved, so nothing is written.
    listing(feed, 'padded helm (Head)');

    expect(written).toEqual([['padded helm']]);
  });

  /*
   * festus's two swaps, `wea chalice` then `wea cros`, with no `i` between
   * (logs/2026-10-03_10-53-22_festus.log:944, 3742). Each sentence names no
   * slot; the listings before had named both items `(Off-Hand)`. The record
   * on disk and the next connection both hold the cross (todo 18).
   */
  it('keeps a swap made by hand in the saved record and across a reconnect', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-loadout-'));
    try {
      const file = path.join(dir, 'festus.json');
      const realm = 'orohost:2427';
      const record = new Belongings({ file, realm });
      const { tracker, feed } = feeder();
      tracker.useBelongings(record);
      tracker.reset();

      listing(feed, 'golden chalice (Off-Hand), large silvery cross');
      listing(feed, 'large silvery cross (Off-Hand), golden chalice');
      feed('You have removed large silvery cross.');
      feed('You are now wearing golden chalice.');
      expect(tracker.current.loadout).toEqual([
        { slot: 'Off-Hand', item: 'golden chalice', at: expect.any(Number), locked: null }
      ]);
      feed('You have removed golden chalice.');
      feed('You are now wearing large silvery cross.');
      record.close();

      const saved = JSON.parse(fs.readFileSync(file, 'utf8')) as { loadout: unknown };
      expect(saved.loadout).toEqual([
        { slot: 'Off-Hand', item: 'large silvery cross', at: expect.any(Number), locked: null }
      ]);

      const next = feeder().tracker;
      next.useBelongings(new Belongings({ file, realm }));
      next.reset();
      expect(next.current.loadout.map((worn) => worn.item)).toEqual(['large silvery cross']);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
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
        const { block, batch } = classifier.classify(line);
        tracker.apply(block);
        if (batch) tracker.apply(batch);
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
      expect(tracker.landedUnseen).toBe(true);
      tracker.observeReread();
      expect(tracker.landedUnseen).toBe(false);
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
    expect(tracker.landedUnseen).toBe(false);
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
    expect(tracker.landedUnseen).toBe(false);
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
    expect(tracker.landedUnseen).toBe(false);
    send('sys go far');
    feed(['[HP=76/KAI=0]:sys go far', '[HP=76/KAI=0]:']);
    expect(tracker.landedUnseen).toBe(true);
    tracker.observeReread();
    feed(['', 'Far Cavern', 'Obvious exits: west', '[HP=76/KAI=0]:']);
    expect(tracker.current.room.number).toBe(1);
    expect(tracker.current.room.resolvedBy).toBe('coordinates');
    expect(tracker.pendingMoves).toBe(0);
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

/*
 * The spellbook: what the `sp` / `pow` listing said this character knows.
 * Wire shapes from `npm run probe:spellbook` (2026-09-01). The listing is
 * authoritative — it replaces the whole book — and null is *never read*,
 * which is not the same as knowing nothing.
 */
describe('the spellbook', () => {
  const powers = [
    '[HP=334/KAI=27]:',
    'You have the following powers:',
    'Level Kai  Short Spell Name',
    '  2   1    swan  way of the swan',
    ' 10   6    mant  way of the mantis',
    '[HP=334/KAI=27]:'
  ];

  it('starts unread, and unread is not empty', () => {
    expect(play(['[HP=34]:']).current.spellbook).toBeNull();
  });

  /*
   * And the other half of that distinction, which is the whole of todo 15:
   * `You have no spells.` is the *answer* a Warrior or a Ninja gets, printed
   * by the same command as the listing (`SpellsCommand.cs:40` is the `else` of
   * the branch that prints it). Read as nothing, the client was left saying it
   * had never asked — a false statement rather than a missing one, and the one
   * state `Belongings` keeps null to mean.
   */
  it('reads an empty book as empty, not as unread', () => {
    const tracker = play(['[HP=34]:', 'You have no spells.']);
    expect(tracker.current.spellbook).toEqual([]);
    expect(tracker.current.spellbook).not.toBeNull();
  });

  it('takes the resource word off the empty answer too', () => {
    expect(play(['[HP=334]:', 'You have no powers.']).current.vitals.manaType).toBe('KAI');
    expect(play(['[HP=34]:', 'You have no spells.']).current.vitals.manaType).toBe('MA');
  });

  /* And a later listing fills an empty book, as it replaces a full one. */
  it('is replaced by a listing that arrives after an empty answer', () => {
    const tracker = play(['[HP=34]:', 'You have no spells.', ...powers]);
    expect(tracker.current.spellbook).toHaveLength(2);
  });

  it('is read whole from the listing, and the header restates the resource', () => {
    const tracker = play(powers);
    expect(tracker.current.spellbook).toEqual([
      { name: 'way of the swan', short: 'swan', level: 2, cost: 1 },
      { name: 'way of the mantis', short: 'mant', level: 10, cost: 6 }
    ]);
    expect(tracker.current.vitals.manaType).toBe('KAI');
  });

  /*
   * A row is anchored by its three leading columns and the name is the rest of
   * the line. `lower portal (uninvited)` is in both shipped realms and its
   * bracket was refused by the old name class, which dropped the row whole.
   */
  it.each(["god's wrath", "banshee's wail", 'thunderstaff-lbol', 'lower portal (uninvited)'])(
    'keeps a spell named %s',
    (name) => {
      const tracker = play([
        'You have the following spells:',
        'Level Mana Short Spell Name',
        '  8   3    agon  agony',
        ` 25   12   gwra  ${name}`,
        '[HP=33/MA=22]:'
      ]);
      expect(tracker.current.spellbook?.map((spell) => spell.name)).toEqual(['agony', name]);
    }
  );

  it.each(['majormud', 'paradigm'])('keeps every castable spell name of %s', (realmName) => {
    const file = path.resolve(`resources/world/${realmName}.jsonl.gz`);
    if (!fs.existsSync(file)) return;
    const names = WorldGraph.load(file)
      .castableSpells()
      .map((spell) => spell.name);
    expect(names.length).toBeGreaterThan(0);
    // The listing's own cap is 64 rows, so a long book is read in pages.
    for (let at = 0; at < names.length; at += 60) {
      const page = names.slice(at, at + 60);
      const tracker = play([
        'You have the following spells:',
        'Level Mana Short Spell Name',
        ...page.map((name, i) => `  ${i + 1}   ${i + 1}    s${i}  ${name}`),
        '[HP=33/MA=22]:'
      ]);
      expect(tracker.current.spellbook?.map((spell) => spell.name)).toEqual(page);
    }
  });

  it('is replaced by the next listing, never merged', () => {
    const tracker = play([
      ...powers,
      'You have the following spells:',
      'Level Mana Short Spell Name',
      '  1   1    harm  harm',
      '[HP=33/MA=22]:'
    ]);
    expect(tracker.current.spellbook).toEqual([{ name: 'harm', short: 'harm', level: 1, cost: 1 }]);
  });

  it('appends a learned power onto a read book, once, and never onto an unread one', () => {
    const learned = play([...powers, 'You have learned a new power way of the owl!']);
    expect(learned.current.spellbook?.at(-1)).toEqual({
      name: 'way of the owl',
      short: null,
      level: null,
      cost: null
    });
    const again = play([
      ...powers,
      'You have learned a new power way of the owl!',
      'You have learned a new power way of the owl!'
    ]);
    expect(again.current.spellbook).toHaveLength(3);
    /*
     * A learn with no listing behind it stays off the state: a book of one
     * would read as "knows nothing else" to everything downstream. The
     * asking routine re-asks instead, and the listing that answers is whole.
     */
    expect(
      play(['[HP=34]:', 'You have learned a new power way of the owl!']).current.spellbook
    ).toBeNull();
  });

  it('reads the resource word off the stat sheet, even where the prompt omits it', () => {
    const tracker = play([
      'Name:   Daytona             Lives/CP: 3/12',
      'Race:   Human      Exp:      1500   Perception:  20',
      'Class:  Mystic     Level:    4      Stealth:     10',
      'Hits:   58/72      Armour Class: 12/3   Thievery:    5',
      'Kai:    27/27      Spellcasting: 0      Traps:       0',
      '[HP=58]: '
    ]);
    expect(tracker.current.vitals.manaType).toBe('KAI');
    expect(tracker.current.vitals.manaMax).toBe(27);
  });
});

/*
 * `stat all`: the server's own arithmetic, kept with what it was computed
 * from. The user's own sheet (Festus on Paradigm, 2026-09-18), typed at a
 * prompt as it was.
 */
describe('the stat all sheet', () => {
  const sheet = [
    '[HP=259/259,MA=49/49]:stat all',
    'Name: Festus                                     Illu:           25',
    'HP Regen:   6/18       AC vs Evil:  68           Cold Resist:     0',
    'MA Regen:   3/3        Shadow:       0           Water Resist:    0',
    'Max HP:    45          Party:        0           Fire Resist:    10',
    'Max Mana:   5          Prev:        10           Stone Resist:    0',
    'Encum:      0          Prgd:         0           Lit Resist:      0',
    '                       vs Good:     58           Dodge:          13',
    '                                                 Crits:           3',
    '                                                 Spell Damage:    0',
    'Attacks:',
    'Type        Swings   Accy   Min   Max   QnD(Total)   Avg/Rnd(+xtra)',
    'Attack       3.584    105     8    25     0(3)            65(67)  ',
    'Bash         1.792    105    22    82                     93(94)  ',
    '[HP=259/259,MA=49/49]:'
  ];

  it('starts unread', () => {
    expect(play(['[HP=34]:']).current.stated).toBeNull();
  });

  it('keeps the figures, and they hold while nothing has moved', () => {
    const state = play(sheet).current;
    expect(state.stated?.[0]).toMatchObject({ healthRegen: 6, restingRegen: 18, manaRegen: 3 });
    expect(statedNow(state)).toMatchObject({
      health: 6,
      attacks: {
        attack: { accuracy: 105, swings: 3.584, crits: 3 },
        bash: { accuracy: 105, swings: 1.792, damage: { min: 22, max: 82 } }
      }
    });
  });
});

/*
 * `abil`: the ability sums, and the only statement of a quest counter that
 * exists on any of the three realms. Wire from this client's own recorded
 * session (2026-09-07, orohost, `2026-09-07_14-46-24_festus.log`).
 */
describe('the ability listing', () => {
  const abil = [
    '[HP=156/MA=4]:',
    'Race',
    'ImmuPoison(21)             100',
    'AC(2)                      50',
    '',
    'Class',
    'Bash(31)                   0',
    '',
    'Worn Items',
    'AC(2)                      510',
    'Stealth(27)                -17',
    '',
    'Spell effects',
    'NotEvil(111)               10',
    '',
    'GrantedAbilities',
    'GoodQuest(126)             4',
    '',
    '[HP=156/MA=4]:'
  ];

  it('starts unread, and unread is not a character with no abilities', () => {
    expect(play(['[HP=34]:']).current.abilities).toBeNull();
  });

  it('states the quest counter the realm gates on', () => {
    const tracker = play(abil);
    expect(tracker.current.abilities?.sums[126]).toBe(4);
  });

  it('sums an id across the sources, as the realm does', () => {
    /*
     * `checkability`, `checkabilityexact` and `testability` each read
     * `Player.GetAbility(id).Sum`, which adds all five containers together —
     * so 50 from the race and 510 from the kit is the 560 the server answers,
     * and reading one section alone would be a different number.
     */
    expect(play(abil).current.abilities?.sums[2]).toBe(560);
  });

  it('keeps a row printed at zero, which is not the same as an absent id', () => {
    // `failability` turns on whether a modifier exists at all, not on its sum.
    const sums = play(abil).current.abilities?.sums;
    expect(sums?.[31]).toBe(0);
    expect(sums && 31 in sums).toBe(true);
    expect(sums && 999 in sums).toBe(false);
  });

  it('keeps a negative magnitude as the figure it is', () => {
    expect(play(abil).current.abilities?.sums[27]).toBe(-17);
  });

  it('says the whole listing arrived, so an absent id can be read as zero', () => {
    expect(play(abil).current.abilities?.complete).toBe(true);
  });

  it('keeps a listing the server did not finish, and gives up the enumeration', () => {
    /*
     * A regeneration tick repaints the prompt on its own clock, and a repaint
     * terminates a batch — so a listing can close before its last section
     * through nothing being wrong. The rows that arrived are rows the server
     * printed and are kept; what a short listing cannot support is *absence*
     * read as zero, and `complete` is the one judgement carried to the reader.
     * Throwing the block away was the first cut: it lost counters the server
     * had just stated, and said nothing while doing it.
     */
    const cut = play([
      '[HP=156/MA=4]:',
      'Race',
      'ImmuPoison(21)             100',
      '',
      'Worn Items',
      'AC(2)                      510',
      '[HP=156/MA=4]:'
    ]);
    expect(cut.current.abilities?.complete).toBe(false);
    expect(cut.current.abilities?.sums[21]).toBe(100);
  });

  it('is replaced whole by the next listing, and survives leaving the realm', () => {
    const tracker = play([
      ...abil,
      'Race',
      'AC(2)                      50',
      '',
      'GrantedAbilities',
      'GoodQuest(126)             6',
      '[HP=156/MA=4]:'
    ]);
    expect(tracker.current.abilities?.sums[126]).toBe(6);
    // The kit's 510 was in the previous listing and not in this one.
    expect(tracker.current.abilities?.sums[2]).toBe(50);
    /*
     * And it stays through the socket going (2026-09-07, todo 07). It used to
     * be dropped here, on the argument that nothing on the wire reports a quest
     * counter moving — which is equally true of a bank balance, kept anyway
     * with `at` beside it so the card can draw a stale figure as stale. What
     * the drop cost was a quest book that opened empty after every disconnect
     * until somebody spent an `abil`.
     */
    tracker.leaveRealm();
    expect(tracker.current.abilities?.sums[126]).toBe(6);
  });

  it('leaves the room alone: the listing is not somewhere the character went', () => {
    // `Race` is a room name to every test the loosest rule makes, and the
    // client used to walk into one and read the listing as its description.
    const tracker = play(['Newhaven', 'Obvious exits: north', ...abil]);
    expect(tracker.current.room.name).toBe('Newhaven');
  });
});

/*
 * Reading a scroll: two facts in one sentence, and the second one is not in it.
 *
 * Captured live 2026-09-03 — `bu harm`, `bu minor`, then `read harm` and
 * `read minor`, answered by `You add harm to your spellbook!` and `You add
 * minor healing to your spellbook!`. The server names the *spell*, expanded
 * from whatever prefix was typed, and never the scroll; the link back to the
 * item is `Items.Abil-n` holding `LearnSp` with the `Spells` row id beside it.
 *
 * These run against the shipped realm because that link is the thing under
 * test: `scroll of cause harm` carries `[42, 12]` and spell 12 is `harm`,
 * `scroll of minor healing` carries `[42, 13]` and spell 13 is `minor
 * healing`. Those are exactly the two names the wire printed, which is what
 * makes this reading confirmed rather than inferred from another client's enum.
 */
describe.runIf(realm !== null && realm.size > 0)('reading a spell off a scroll', () => {
  /** Two scrolls and something that teaches nothing, then a book to append to. */
  const shelf = [
    '[HP=40/MA=8]:',
    'You are carrying scroll of cause harm, scroll of minor healing, a torch.',
    'You have no keys.',
    'Wealth: 40 copper farthings',
    '[HP=40/MA=8]:',
    'You have the following spells:',
    'Level Mana Short Spell Name',
    '  1   1    harm  harm',
    '[HP=40/MA=8]:'
  ];

  const carried = (tracker: CharacterTracker): string[] =>
    tracker.current.inventory.items.map((item) => item.name);

  it('adds the spell and spends the one scroll that taught it', () => {
    const tracker = play(
      [...shelf, 'You add minor healing to your spellbook!'],
      realm ?? undefined
    );

    expect(tracker.current.spellbook).toEqual([
      { name: 'harm', short: 'harm', level: 1, cost: 1 },
      // The realm's own columns, so an appended spell is as complete as a
      // listed one rather than three nulls waiting on the next `sp`.
      { name: 'minor healing', short: 'mihe', level: 1, cost: 2 }
    ]);
    // The *other* scroll is untouched: the spell decides which item went.
    expect(carried(tracker)).toEqual(['scroll of cause harm', 'a torch']);
  });

  it("reads MajorMUD's spelling, which names the scroll", () => {
    const tracker = play(
      [...shelf, 'You read scroll of minor healing and learn the spell minor healing.'],
      realm ?? undefined
    );

    expect(tracker.current.spellbook?.at(-1)?.name).toBe('minor healing');
    expect(carried(tracker)).toEqual(['scroll of cause harm', 'a torch']);
  });

  it('spends nothing when no carried item teaches that spell', () => {
    const tracker = play([...shelf, 'You add bless to your spellbook!'], realm ?? undefined);

    expect(tracker.current.spellbook?.at(-1)?.name).toBe('bless');
    expect(carried(tracker)).toEqual([
      'scroll of cause harm',
      'scroll of minor healing',
      'a torch'
    ]);
  });

  /*
   * The two halves are independent. A character who has never typed `sp` has
   * no book to append to -- one spell appended to `null` would publish a book
   * of one -- but the scroll is gone from the pack either way, because that is
   * a fact about the pack and not about the book.
   */
  it('spends the scroll even with no book read, and still publishes no book', () => {
    const tracker = play(
      [
        '[HP=40/MA=8]:',
        'You are carrying scroll of minor healing, a torch.',
        'You have no keys.',
        'Wealth: 40 copper farthings',
        '[HP=40/MA=8]:',
        'You add minor healing to your spellbook!'
      ],
      realm ?? undefined
    );

    expect(tracker.current.spellbook).toBeNull();
    expect(carried(tracker)).toEqual(['a torch']);
  });

  /*
   * And with no realm loaded neither half of the lookup can be answered, so
   * the pack is left exactly as it was. The next `i` is what corrects it; a
   * guess at which item went would take a real one off the card, and that is
   * the failure that does not correct itself.
   */
  it('leaves the pack alone when the realm cannot place the spell', () => {
    const tracker = play([...shelf, 'You add minor healing to your spellbook!']);

    expect(tracker.current.spellbook?.at(-1)).toEqual({
      name: 'minor healing',
      short: null,
      level: null,
      cost: null
    });
    expect(carried(tracker)).toEqual([
      'scroll of cause harm',
      'scroll of minor healing',
      'a torch'
    ]);
  });

  /*
   * `ReadCommand`'s other answers keep the scroll: a use is spent only on a
   * spell added. `Unable to learn` is the wire's (captures/219); `already
   * know` the server's string, sent the same way.
   */
  it('keeps the scroll on a spell already known, and lists it in the book', () => {
    const tracker = play(
      [...shelf, 'You already know how to cast minor healing!'],
      realm ?? undefined
    );

    expect(tracker.current.spellbook?.map((spell) => spell.name)).toEqual([
      'harm',
      'minor healing'
    ]);
    expect(carried(tracker)).toEqual([
      'scroll of cause harm',
      'scroll of minor healing',
      'a torch'
    ]);
  });

  it('keeps the scroll and the book on a spell the class cannot learn', () => {
    const tracker = play([...shelf, 'Unable to learn minor healing!'], realm ?? undefined);

    expect(tracker.current.spellbook?.map((spell) => spell.name)).toEqual(['harm']);
    expect(carried(tracker)).toEqual([
      'scroll of cause harm',
      'scroll of minor healing',
      'a torch'
    ]);
  });
});

/*
 * The belongings seam: the book survives the session, and a cast→wear-off
 * pair is a measured duration — the only statement of one this client
 * trusts, the realm's `Dur` units being unestablished.
 */
describe('the spellbook and the belongings record', () => {
  function fakeBelongings() {
    const state = {
      spellbook: null as ReadonlyArray<{
        name: string;
        short: string | null;
        level: number | null;
        cost: number | null;
      }> | null,
      durations: {} as Record<string, number>,
      abilities: null as AbilitySums | null,
      stats: null as StatsRecord | null,
      room: null as KeptRoom | null,
      stash: [] as Stash,
      corpses: [] as Corpses,
      deathPiles: [] as DeathPiles
    };
    return {
      state,
      sink: {
        recallBanks: () => [],
        rememberBanks: () => {},
        recallLoadout: () => [],
        rememberLoadout: () => {},
        recallStash: () => state.stash,
        rememberStash: (stash: Stash) => {
          state.stash = stash;
        },
        recallCorpses: () => state.corpses,
        rememberCorpses: (corpses: Corpses) => {
          state.corpses = corpses;
        },
        recallDeathPiles: () => state.deathPiles,
        rememberDeathPiles: (piles: DeathPiles) => {
          state.deathPiles = piles;
        },
        recallSpellbook: () => state.spellbook,
        rememberSpellbook: (book: ReadonlyArray<(typeof state.spellbook & object)[number]>) => {
          state.spellbook = book.map((spell) => ({ ...spell }));
        },
        recallSpellDurations: () => state.durations,
        rememberSpellDuration: (spell: string, seconds: number) => {
          state.durations[spell.toLowerCase()] = Math.round(seconds);
        },
        recallFled: () => [],
        rememberFled: () => {},
        recallHuntRates: () => new Map(),
        rememberHuntRate: () => {},
        recallAbilities: () => state.abilities,
        rememberAbilities: (abilities: AbilitySums) => {
          state.abilities = { ...abilities, sums: { ...abilities.sums } };
        },
        recallIdentity: () => null,
        rememberIdentity: () => {},
        recallStats: () => state.stats,
        rememberStats: (tally: CombatTally) => {
          state.stats = { savedAt: state.stats?.savedAt ?? 0, tally: { ...tally } };
        },
        recallStatsBase: () => null,
        rememberStatsBase: () => {},
        recallRoom: () => state.room,
        rememberRoom: (place: KeptRoom) => {
          state.room = { ...place };
        },
        rememberName: () => {},
        rememberLives: () => {},
        forget: () => false
      }
    };
  }

  const feedThrough = (tracker: CharacterTracker, lines: string[]): void => {
    const classifier = new Classifier({
      present: () => tracker.current.room.occupants.map((who) => who.name),
      mob: () => undefined
    });
    let seq = 0;
    for (const plain of lines) {
      seq += 1;
      const { block, batch } = classifier.classify({
        seq,
        at: 1_700_000_000_000 + seq * 1000,
        text: plain,
        plain,
        terminator: 'newline'
      });
      tracker.apply(block);
      if (batch) tracker.apply(batch, batch.rows);
    }
  };

  it('writes every corpse down, and seeds them back at reset', () => {
    const { state, sink } = fakeBelongings();
    const tracker = new CharacterTracker();
    tracker.useBelongings(sink);
    // Woken in the temple, as the realm moves the dead.
    feedThrough(tracker, ['[HP=34]:', 'Location: 8,915', 'You have been killed!', 'Location: 1,1']);
    expect(state.corpses).toMatchObject([{ map: 8, room: 915 }]);

    const next = new CharacterTracker();
    next.useBelongings(sink);
    next.reset();
    expect(next.current.corpses).toBe(state.corpses);
    // And walking into the room takes it off the record too.
    feedThrough(next, [
      '[HP=34]:',
      'Ancient Stronghold, Stable',
      'Obvious exits: north',
      'Location: 8,915',
      '[HP=34]:'
    ]);
    expect(state.corpses).toEqual([]);
  });

  /* The user, 2026-12-01: a death lists what was carried, and each item is crossed off as it comes back. */
  it('writes a death pile down from the inventory, and crosses off what comes back', () => {
    const { state, sink } = fakeBelongings();
    const tracker = new CharacterTracker();
    tracker.useBelongings(sink);
    const left = (): string[] =>
      (state.deathPiles[0]?.items ?? []).map((item) => `${item.left}/${item.count} ${item.name}`);
    // A realm that keeps a corpse writes no list: `recover corpse` gives it all back.
    feedThrough(tracker, ['[HP=34]:', 'You are carrying torch', 'You have no keys.', '[HP=34]:']);
    expect(tracker.current.inventory.items).toHaveLength(1);
    feedThrough(tracker, ['Location: 8,915', 'You have been killed!', 'Location: 1,1']);
    expect(state.deathPiles).toEqual([]);

    tracker.useFamily('majormud');
    feedThrough(tracker, [
      '[HP=34]:',
      'You are carrying 55 gold crowns, 2 torch, padded helm (Head), rope and grapple',
      'You have the following keys: bone key.',
      '[HP=34]:',
      'Location: 8,915',
      'You have been killed!',
      'Location: 1,1',
      // The listing after the death still holds the helm: it never dropped. One
      // feed, since each starts its clock again and a listing is read by its time.
      'You are carrying padded helm',
      'You have no keys.',
      '[HP=34]:'
    ]);
    expect(state.deathPiles).toMatchObject([{ map: 8, room: 915, settled: true }]);
    expect(left()).toEqual([
      '2/2 torch',
      '0/1 padded helm',
      '1/1 rope and grapple',
      '1/1 bone key',
      '55/55 gold crowns'
    ]);

    // A torch taken in the temple is another torch; back in the room died in it is the pile's.
    feedThrough(tracker, ['You took torch.']);
    expect(left()[0]).toBe('2/2 torch');
    feedThrough(tracker, [
      'Location: 8,915',
      'You took torch.',
      'You took bone key.',
      'You picked up 30 gold crowns.'
    ]);
    expect(left()).toEqual([
      '1/2 torch',
      '0/1 padded helm',
      '1/1 rope and grapple',
      '0/1 bone key',
      '25/55 gold crowns'
    ]);

    // Seeded back at reset, and the pick-up's stamp goes to the record.
    const next = new CharacterTracker();
    next.useBelongings(sink);
    next.reset();
    expect(next.current.deathPiles).toBe(state.deathPiles);
    expect(next.amendDeathPiles((piles) => piles)).toBe(false);
    expect(next.amendDeathPiles(() => [])).toBe(true);
    expect(state.deathPiles).toEqual([]);
  });

  it('writes what was hidden down, and seeds it back at reset', () => {
    const { state, sink } = fakeBelongings();
    const tracker = new CharacterTracker();
    tracker.useBelongings(sink);
    feedThrough(tracker, [
      '[HP=34]:',
      'You are carrying padded gloves, 3 torch',
      'You have no keys.',
      '[HP=34]:',
      'You hid padded gloves.',
      '[HP=34]:',
      'You hid 3 torch.',
      '[HP=34]:'
    ]);
    // No world placed the room, so the room is recorded as unknown, never guessed.
    expect(state.stash.map(({ item, count, map }) => ({ item, count, map }))).toEqual([
      { item: 'padded gloves', count: 1, map: null },
      { item: 'torch', count: 3, map: null }
    ]);
    // And a take in an unplaced room takes from no pile.
    feedThrough(tracker, ['You took padded gloves.', '[HP=34]:']);
    expect(state.stash).toHaveLength(2);

    const next = new CharacterTracker();
    next.useBelongings(sink);
    next.reset();
    expect(next.current.stash).toBe(state.stash);
  });

  it('writes the ability listing down, and seeds it back at reset', () => {
    const { state, sink } = fakeBelongings();
    const tracker = new CharacterTracker();
    tracker.useBelongings(sink);
    feedThrough(tracker, [
      '[HP=156/MA=4]:',
      'Race',
      'ImmuPoison(21)             100',
      '',
      'GrantedAbilities',
      'GoodQuest(126)             6',
      '',
      '[HP=156/MA=4]:'
    ]);
    expect(state.abilities?.sums[126]).toBe(6);

    // The whole point of the todo: a restart is a new tracker, and the quest
    // book must not open empty on it.
    const next = new CharacterTracker();
    next.useBelongings(sink);
    next.reset();
    expect(next.current.abilities?.sums[126]).toBe(6);
    // With the clock the listing was read on, so a stale figure draws as stale.
    expect(next.current.abilities?.at).toBe(state.abilities?.at);
  });

  it('seeds null back as null: never read is not "the realm counts none"', () => {
    const { sink } = fakeBelongings();
    const tracker = new CharacterTracker();
    tracker.useBelongings(sink);
    tracker.reset();
    expect(tracker.current.abilities).toBeNull();
  });

  /*
   * The running totals (todo 06, 2026-09-17): what the fighting added up to
   * outlives the socket and the launch, and the rates it is read at divide
   * by time in the realm rather than by a night spent disconnected.
   */
  describe('the running totals', () => {
    const T0 = 1_700_000_000_000;
    const ARRIVE = ['Welcome back, Vaelor!', '[HP=34]:'];

    it('starts the clock the rates divide by on arrival, and writes every change down', () => {
      const { state, sink } = fakeBelongings();
      const tracker = new CharacterTracker();
      tracker.useBelongings(sink);
      feedThrough(tracker, ARRIVE);
      expect(tracker.current.tally.onlineSince).toBe(T0 + 2_000);
      expect(state.stats?.tally.onlineSince).toBe(T0 + 2_000);
    });

    it('settles both clocks when the realm is left, and keeps the totals', () => {
      const { state, sink } = fakeBelongings();
      const tracker = new CharacterTracker();
      tracker.useBelongings(sink);
      feedThrough(tracker, [...ARRIVE, 'You gain 66 experience.']);
      expect(tracker.current.tally.experience).toBe(66);
      tracker.leaveRealm(T0 + 10_000);
      const { tally } = tracker.current;
      expect(tally.experience).toBe(66);
      expect(tally.onlineSince).toBeNull();
      expect(tally.onlineMs).toBe(8_000);
      // Handed to the record settled, so a quit right after writes it so.
      expect(state.stats?.tally).toEqual(tally);
    });

    it('carries the totals through a reconnect, the gap between not counted', () => {
      const { sink } = fakeBelongings();
      const tracker = new CharacterTracker();
      tracker.useBelongings(sink);
      feedThrough(tracker, [...ARRIVE, 'You gain 66 experience.']);
      tracker.leaveRealm(T0 + 10_000);
      tracker.reset();
      expect(tracker.current.tally.experience).toBe(66);
      expect(tracker.current.tally.onlineMs).toBe(8_000);
      expect(tracker.current.tally.onlineSince).toBeNull();
      feedThrough(tracker, ARRIVE);
      expect(tracker.current.tally.experience).toBe(66);
      expect(tracker.current.tally.onlineMs).toBe(8_000);
      expect(tracker.current.tally.onlineSince).toBe(T0 + 2_000);
    });

    // captures/008:94 and captures/075:107: a player's blow, and a named monster's.
    it('counts a blow from a named attacker as damage taken', () => {
      const tracker = new CharacterTracker();
      feedThrough(tracker, [
        ...ARRIVE,
        'Frak impales you for 4 damage!',
        'Champion Gudruk chops you for 18 damage!'
      ]);
      expect(tracker.current.tally.taken).toMatchObject({ hits: 2, damage: 22 });
      expect(tracker.current.tally.dealt.melee).toMatchObject({ hits: 0 });
    });

    it('keeps the totals through the character menu, and writes them down settled', () => {
      const { state, sink } = fakeBelongings();
      const tracker = new CharacterTracker();
      tracker.useBelongings(sink);
      feedThrough(tracker, [...ARRIVE, 'You gain 66 experience.', 'Please select a character:']);
      expect(tracker.current.phase).toBe('authenticating');
      const { tally } = tracker.current;
      expect(tally.experience).toBe(66);
      expect(tally.onlineSince).toBeNull();
      expect(tally.onlineMs).toBe(2_000);
      expect(state.stats?.tally).toEqual(tally);
    });

    /* A launch that ended without the socket closing left both clocks open;
       the write is the last moment the client is known to have been in the
       realm, and that is where they close. */
    it('seeds a launch back from the record, closing what it left open at the write', () => {
      const { sink, state } = fakeBelongings();
      state.stats = {
        savedAt: T0 + 5_000,
        tally: {
          ...NO_TALLY,
          since: T0,
          at: T0 + 3_000,
          kills: 2,
          experience: 500,
          onlineSince: T0 + 2_000,
          engagedSince: T0 + 3_000
        }
      };
      const next = new CharacterTracker();
      next.useBelongings(sink);
      next.reset();
      const { tally } = next.current;
      expect(tally.kills).toBe(2);
      expect(tally.experience).toBe(500);
      expect(tally.onlineSince).toBeNull();
      expect(tally.onlineMs).toBe(3_000);
      expect(tally.engagedSince).toBeNull();
      expect(tally.engagedMs).toBe(2_000);
    });

    it('seeds nothing kept as nothing counted', () => {
      const { sink } = fakeBelongings();
      const tracker = new CharacterTracker();
      tracker.useBelongings(sink);
      tracker.reset();
      expect(tracker.current.tally).toBe(NO_TALLY);
    });

    it('closes the stretch away on arriving, so the graph can leave it blank', () => {
      const { sink, state } = fakeBelongings();
      state.stats = { savedAt: T0, tally: { ...NO_TALLY, since: T0 - 1, leftAt: T0 } };
      const next = new CharacterTracker();
      next.useBelongings(sink);
      next.reset();
      feedThrough(next, ARRIVE);
      expect(next.current.tally.away).toEqual([{ from: T0, to: T0 + 2_000 }]);
      expect(next.current.tally.leftAt).toBeNull();
    });

    it('starts the clocks again when the record is thrown away in the realm', () => {
      const { sink } = fakeBelongings();
      const tracker = new CharacterTracker();
      tracker.useBelongings(sink);
      feedThrough(tracker, [...ARRIVE, 'You gain 66 experience.']);
      tracker.forgetBelongings(T0 + 9_000);
      expect(tracker.current.tally.experience).toBe(0);
      expect(tracker.current.tally.since).toBe(T0 + 9_000);
      expect(tracker.current.tally.onlineSince).toBe(T0 + 9_000);
    });
  });

  it('writes the book down when a listing commits, and seeds it back at reset', () => {
    const { state, sink } = fakeBelongings();
    const tracker = new CharacterTracker();
    tracker.useBelongings(sink);
    feedThrough(tracker, [
      '[HP=334/KAI=27]:',
      'You have the following powers:',
      'Level Kai  Short Spell Name',
      '  2   1    swan  way of the swan',
      '[HP=334/KAI=27]:'
    ]);
    expect(state.spellbook).toEqual([
      { name: 'way of the swan', short: 'swan', level: 2, cost: 1 }
    ]);

    const next = new CharacterTracker();
    next.useBelongings(sink);
    next.reset();
    expect(next.current.spellbook).toEqual([
      { name: 'way of the swan', short: 'swan', level: 2, cost: 1 }
    ]);
  });

  it("measures its own cast→wear-off pair into the record, and nobody else's", () => {
    const { state, sink } = fakeBelongings();
    const tracker = new CharacterTracker();
    tracker.useBelongings(sink);
    feedThrough(tracker, [
      'Welcome back, Vaelor!',
      '[HP=34]:',
      'You cast bless on yourself!',
      // Two lines at one second apiece — the fake clock steps 1s per line.
      'The effects of bless wear off!'
    ]);
    expect(state.durations['bless']).toBe(1);

    const other = fakeBelongings();
    const blessed = new CharacterTracker();
    blessed.useBelongings(other.sink);
    feedThrough(blessed, [
      'Welcome back, Vaelor!',
      '[HP=34]:',
      'Eagle casts bless on you!',
      'The effects of bless wear off!'
    ]);
    expect(other.state.durations['bless']).toBeUndefined();
  });
});

/**
 * The running totals behind the Combat Stats card, driven through the real
 * classifier from lines the corpus and a live session actually carried.
 *
 * These are the *transcript* the user pasted into todo 10 plus the crit and
 * cast frames from the capture corpus, because what is being asserted is that
 * the frames a real fight produces reach the counters — a hand-made block
 * would test the counter against itself.
 */
describe('what the fighting adds up to', () => {
  it('counts nothing before anything has happened, and only starts the clock', () => {
    const tally = play(['[HP=57/KAI=3]: ']).current.tally;
    // Arrival opens the clock the rates divide by (todo 06); it counts nothing.
    expect(tally.since).not.toBeNull();
    expect(tally.onlineSince).toBe(tally.since);
    expect(tally.kills).toBe(0);
    expect(tally.dealt.melee.hits).toBe(0);
    expect(tally.samples).toEqual([]);
  });

  it('separates a critical from an ordinary blow, and keeps both extremes', () => {
    const tally = play([
      '[HP=57/KAI=0]: ',
      '*Combat Engaged*',
      'You punch fat giant rat for 6 damage!',
      'You critically punch fat giant rat for 29 damage!',
      'You punch fat giant rat for 11 damage!'
    ]).current.tally;
    expect(tally.dealt.melee).toEqual({ hits: 2, damage: 17, least: 6, most: 11 });
    expect(tally.dealt.critical).toEqual({ hits: 1, damage: 29, least: 29, most: 29 });
  });

  it('counts a spell apart from a swing', () => {
    const tally = play([
      '[HP=57/MA=30]: ',
      '*Combat Engaged*',
      'You cast earthfist at storm giant king for 44 damage!'
    ]).current.tally;
    expect(tally.dealt.spell.hits).toBe(1);
    expect(tally.dealt.spell.damage).toBe(44);
    expect(tally.dealt.melee.hits).toBe(0);
  });

  /*
   * Somebody else's blow on the same monster is a real fact the fight ledger
   * records, and counting it here would put another player's damage into this
   * character's own average.
   */
  it("counts only this character's own blows", () => {
    const tally = play([
      '[HP=57/KAI=0]: ',
      '*Combat Engaged*',
      'You punch fat giant rat for 6 damage!',
      'Cercio slices fat giant rat for 40 damage!'
    ]).current.tally;
    expect(tally.dealt.melee.hits).toBe(1);
    expect(tally.dealt.melee.damage).toBe(6);
  });

  it('counts what swung at this character, landed or not', () => {
    const tally = play([
      '[HP=57/KAI=0]: ',
      '*Combat Engaged*',
      'The small filthbug swipes at you with its claws!',
      'The angry kobold thief lunges at you for 7 damage!'
    ]).current.tally;
    expect(tally.turned).toBe(1);
    expect(tally.taken.hits).toBe(1);
    expect(tally.taken.damage).toBe(7);
  });

  /*
   * `bs <target>` answers `*Combat Engaged*` and then `You surprise <verb>
   * <target> for N damage!` — captures/001, 008, 009, 011, 013 and 022. That
   * is MegaMUD's `BS:` row, and the tally used to file every one of these
   * under Melee because `blowKind` had never been told the adverb.
   */
  it('separates a backstab from an ordinary blow', () => {
    const tally = play([
      '[HP=104/KAI=9]: ',
      '*Combat Engaged*',
      'You surprise punch Buttah for 37 damage!',
      'You punch Buttah for 11 damage!'
    ]).current.tally;
    expect(tally.dealt.backstab).toEqual({ hits: 1, damage: 37, least: 37, most: 37 });
    expect(tally.dealt.melee.hits).toBe(1);
  });

  /*
   * A swing that did nothing, and one the server said was **dodged**. The
   * second is a fact about this character and the first is not, so they are
   * two figures — 362 lines of the corpus used to land in one.
   */
  it('counts a stated dodge apart from a swing that merely did nothing', () => {
    const tally = play([
      '[HP=57/KAI=0]: ',
      '*Combat Engaged*',
      'The small filthbug swipes at you with its claws!',
      'The small vampire bat swoops towards you, but you dodge!'
    ]).current.tally;
    expect(tally.turned).toBe(1);
    expect(tally.dodged).toBe(1);
  });

  /*
   * MegaMUD's `Sneak:` row. The refusal arrives glued to the attempt on one
   * line, so both halves of the rate are on the wire and neither is inferred.
   */
  it('counts a sneak attempt and the ones the realm refused', () => {
    const tally = play([
      '[HP=107/MA=26]: ',
      'Attempting to sneak...',
      "Attempting to sneak...You don't think you're sneaking."
    ]).current.tally;
    expect(tally.sneakTried).toBe(2);
    expect(tally.sneakFailed).toBe(1);
  });

  /* Coins off the floor, normalised down the ladder the purse is kept on. */
  it('counts coins picked up, in copper', () => {
    const tally = play([
      '[HP=57/KAI=0]: ',
      'You picked up 17 copper farthings',
      'You picked up 3 gold crowns'
    ]).current.tally;
    expect(tally.coins).toBe(317);
  });

  /*
   * The server never says a monster died. Experience gained *while engaged* is
   * the claim the kill count makes, and it says so — experience from anything
   * else arrives out of combat and is experience without being a kill.
   */
  it('counts a kill from experience gained in a fight, and not from experience alone', () => {
    const killed = play([
      '[HP=57/KAI=0]: ',
      '*Combat Engaged*',
      'You critically punch fat giant rat for 29 damage!',
      'The giant rat falls to the ground with a tortured squeak.',
      'You gain 9 experience.'
    ]).current.tally;
    expect(killed.kills).toBe(1);
    expect(killed.experience).toBe(9);

    const handed = play(['[HP=57/KAI=0]: ', 'You gain 500 experience.']).current.tally;
    expect(handed.kills).toBe(0);
    expect(handed.experience).toBe(500);
  });

  /*
   * An area spell that kills several: MajorMUD prints `*Combat Off*` after each
   * experience line (captures/069, captures/081), so only the first was ever
   * read as in a fight. Each line is its own kill (todo 57); a prompt between
   * two ends the run, and experience after it is a hand-in again.
   */
  it('counts every kill of one area spell, and none after the prompt', () => {
    const tally = play([
      '[HP=57/KAI=0]: ',
      '*Combat Engaged*',
      'You make a sharp gesture!',
      'An earthquake rocks the room for 184 damage!',
      'The orc warrior slips in his own blood, and falls dead.',
      'You gain 275 experience.',
      '*Combat Off*',
      'The orc warrior slips in his own blood, and falls dead.',
      'You gain 275 experience.',
      '*Combat Off*',
      'The orc fanatic dies gurgling on its own froth.',
      'You gain 400 experience.',
      '*Combat Off*',
      '[HP=57/KAI=0]: ',
      'You gain 500 experience.'
    ]).current.tally;
    expect(tally.kills).toBe(3);
    expect(tally.experience).toBe(1450);
  });

  /* The server's own word for being in a fight, both ends of it. */
  it('closes the engagement clock when the server says the fight is over', () => {
    const tally = play([
      '[HP=57/KAI=0]: ',
      '*Combat Engaged*',
      'You punch fat giant rat for 6 damage!',
      '*Combat Off*'
    ]).current.tally;
    expect(tally.engagedSince).toBeNull();
    expect(tally.engagedMs).toBeGreaterThanOrEqual(0);
    expect(tally.since).not.toBeNull();
  });

  /*
   * The totals outlive the socket (todo 06, 2026-09-17); what must not
   * outlive it is a clock. An engagement clock left open across a closed
   * socket would count the hours the client sat disconnected as time spent in
   * combat, and the realm clock the same hours as time the character earned
   * nothing in.
   */
  it('keeps the totals on leaving the realm, with both clocks settled', () => {
    const tracker = play([
      '[HP=57/KAI=0]: ',
      '*Combat Engaged*',
      'You punch fat giant rat for 6 damage!'
    ]);
    const { tally: before } = tracker.current;
    expect(before.dealt.melee.hits).toBe(1);
    expect(before.engagedSince).not.toBeNull();
    expect(before.onlineSince).not.toBeNull();
    tracker.leaveRealm((before.at ?? 0) + 4_000);
    const { tally } = tracker.current;
    expect(tally.dealt.melee.hits).toBe(1);
    expect(tally.since).toBe(before.since);
    expect(tally.engagedSince).toBeNull();
    expect(tally.engagedMs).toBe(4_000 + (before.at ?? 0) - (before.engagedSince ?? 0));
    expect(tally.onlineSince).toBeNull();
    expect(tally.onlineMs).toBe(4_000 + (before.at ?? 0) - (before.onlineSince ?? 0));
  });
});

/*
 * The floor a search reveals, which is not the floor a look lists.
 *
 * Reproduced from the live realm, 2026-09-02, in Sarkhee's Jewellery: the room
 * block printed no `You notice` line at all, a `search` turned up four copper
 * farthings and two things, and a bare Enter afterwards reprinted the room
 * still listing nothing. Everything the search found used to be written into a
 * draft that `Obvious exits:` had already completed and discarded — parsed, and
 * read by nobody.
 */
describe('what a search turns up', () => {
  const inTheShop = [
    '[HP=40/MA=8]:',
    "Sarkhee's Jewellery",
    'Also here: Sarkhee.',
    'Obvious exits: east',
    '[HP=40/MA=8]:'
  ];

  it('lands on the room the character is standing in, not in a discarded draft', () => {
    const tracker = play([
      ...inTheShop,
      { send: 'search' },
      'You notice 4 copper farthings, scroll of minor healing, sash of the trainee here.'
    ]);

    const room = tracker.current.room;
    expect(room.name).toBe("Sarkhee's Jewellery");
    expect(room.hidden.map((item) => item.name)).toEqual([
      'scroll of minor healing',
      'sash of the trainee'
    ]);
    expect(room.hiddenCash?.copper).toBe(4);
    // And the open floor is untouched: the search did not put them there.
    expect(room.items).toEqual([]);
    expect(room.cash).toBeNull();
  });

  it("keeps a look's listing and a search's apart on the same floor", () => {
    const tracker = play([
      '[HP=40/MA=8]:',
      'Sewer Tunnel',
      'You notice a rusty key here.',
      'Obvious exits: north',
      '[HP=40/MA=8]:',
      { send: 'search' },
      'You notice 4 copper farthings here.'
    ]);

    expect(tracker.current.room.items.map((item) => item.name)).toEqual(['a rusty key']);
    expect(tracker.current.room.hidden).toEqual([]);
    expect(tracker.current.room.hiddenCash?.copper).toBe(4);
  });

  /* A search is a listing, and a listing replaces what is there. */
  it('is cleared by a search that finds nothing', () => {
    const tracker = play([
      ...inTheShop,
      { send: 'search' },
      'You notice 4 copper farthings here.',
      { send: 'search' },
      'Your search revealed nothing.'
    ]);

    expect(tracker.current.room.hidden).toEqual([]);
    expect(tracker.current.room.hiddenCash).toBeNull();
  });

  /*
   * The directional refusal is an answer about an *exit* and says nothing about
   * the floor — and `Walker` sends one at every `Hidden/Searchable` edge it is
   * refused by, so acting on it would empty the list on every route.
   */
  it('is left alone by a fruitless search in a direction', () => {
    const tracker = play([
      ...inTheShop,
      { send: 'search' },
      'You notice 4 copper farthings here.',
      { send: 'search north' },
      'You notice nothing different to the north'
    ]);

    expect(tracker.current.room.hiddenCash?.copper).toBe(4);
  });

  /*
   * A reprint of the *same* room must not erase it, and this is the one thing
   * that made the feature useless in practice: `automation.idle` sends a bare
   * Enter every 45 seconds by default, `refreshRounds` re-reads the room, and
   * a loop queues an `rm` on every `*Combat Off*`. `items` survives all three
   * because the server reprints `You notice …` on a look — and the whole
   * reason this second floor exists is that it does **not**.
   */
  it('survives a reprint of the same room, which the server sends without it', () => {
    const tracker = play([
      ...inTheShop,
      { send: 'search' },
      'You notice 4 copper farthings, scroll of minor healing here.',
      // The idle keep-alive: a bare Enter, and the room comes back with no
      // `You notice` line at all.
      { send: '' },
      "Sarkhee's Jewellery",
      'Also here: Sarkhee.',
      'Obvious exits: east',
      '[HP=40/MA=8]:'
    ]);

    expect(tracker.current.room.hidden.map((item) => item.name)).toEqual([
      'scroll of minor healing'
    ]);
    expect(tracker.current.room.hiddenCash?.copper).toBe(4);
  });

  /*
   * `GetCommand` takes from the open floor, then from what this character's
   * search showed: a find picked up is no longer lying there, and one the open
   * floor also lists comes off the open floor first.
   */
  it('loses what is picked up, the open floor first', () => {
    const tracker = play([
      '[HP=40/MA=8]:',
      'Sewer Tunnel',
      'You notice a rusty key here.',
      'Obvious exits: north',
      '[HP=40/MA=8]:',
      { send: 'search' },
      'You notice scroll of minor healing, rusty key here.',
      'You took scroll of minor healing.',
      'You took rusty key.'
    ]);

    expect(tracker.current.room.items).toEqual([]);
    expect(tracker.current.room.hidden.map((item) => item.name)).toEqual(['rusty key']);
  });

  it('is left behind when the character walks out', () => {
    const tracker = play([
      ...inTheShop,
      { send: 'search' },
      'You notice 4 copper farthings here.',
      { send: 'e' },
      'Silver Street',
      'Obvious exits: north, south',
      '[HP=40/MA=8]:'
    ]);

    expect(tracker.current.room.name).toBe('Silver Street');
    expect(tracker.current.room.hidden).toEqual([]);
    expect(tracker.current.room.hiddenCash).toBeNull();
  });
});

/*
 * What somebody *outside* the party is fighting — the fact `combat.joinFights`
 * (MegaMUD's PoliteAttacks) reads before opening on a monster. The same
 * volunteered sentences `party.engaged` is read from, for everybody it ignores;
 * keyed by the monster, and forgotten with the room.
 */
describe('what a stranger was last seen fighting', () => {
  const inParty = [
    '[HP=33]:',
    'The following people are in your travel party:',
    '  Vaelor                        (Warrior)             [H:100%]  - Frontrank',
    '  Soul                          (Paladin)    [M:100%] [H:100%]  - Backrank',
    '[HP=33]:',
    'You are following Soul.'
  ];
  const room = [
    'Newhaven, Village Entrance',
    '    Welcome to Newhaven! You are standing at the crude wooden gates.',
    'Also here: giant rat.',
    'Obvious exits: north, south, west, southeast'
  ];

  it('records a stranger’s opening and a stranger’s swing against the monster', () => {
    const opened = play(['[HP=33]:', 'Rend moves to attack giant rat!']);
    expect(opened.current.combat.claimed['giant rat']?.by).toBe('Rend');
    const swung = play(['[HP=33]:', 'Rend swings at giant rat with his axe!']);
    expect(swung.current.combat.claimed['giant rat']?.by).toBe('Rend');
  });

  /* A member's fight is `party.engaged`, and joining it is assisting; a blow
     aimed at this character is this character's fight. */
  it('records neither a party member’s fight nor a blow on this character', () => {
    const tracker = play([
      ...inParty,
      'Soul moves to attack giant rat!',
      'Rend moves to attack you!'
    ]);
    expect(tracker.current.combat.claimed).toEqual({});
    expect(tracker.current.party.engaged['Soul']).toMatchObject({
      kind: 'mob',
      target: 'giant rat'
    });
  });

  /*
   * An area attack names no monster (todo 747): `Player.cs:6169` and
   * `Spell.cs:2131` print it for every monster in the room, and the wire has
   * Killa's three (`logs/2026-09-13_22-38-55_festus`). A stranger's claims
   * each one the room lists; nothing is filed under the phrase.
   */
  it('reads a stranger’s area attack as a claim on every monster the room lists', () => {
    const tracker = play([
      'Newhaven, Village Entrance',
      'Also here: giant rat, cave bear.',
      'Obvious exits: north, south, west, southeast',
      'Killa moves to attack everyone in the room.'
    ]);
    expect(tracker.current.combat.claimed).toEqual({
      'giant rat': expect.objectContaining({ by: 'Killa' }),
      'cave bear': expect.objectContaining({ by: 'Killa' })
    });
  });

  /*
   * Another player's area spell names nobody: `captures/126`:33-34, `Raptor
   * makes a sweeping gesture!` then `A whirling maelstrom assaults the room for
   * 100 damage!`. The damage frame types it as a blow between two others, and
   * nothing of this character's moves: no target, no dealt damage (todo 756).
   */
  it('books another player’s area damage as nobody’s blow', () => {
    const before = play(['[HP=194/MA=21]:', '*Combat Engaged*']);
    const after = play([
      '[HP=194/MA=21]:',
      '*Combat Engaged*',
      'Raptor makes a sweeping gesture!',
      'A whirling maelstrom assaults the room for 100 damage!'
    ]);
    expect(after.current.combat.target).toBeNull();
    expect(after.current.tally.dealt).toEqual(before.current.tally.dealt);
  });

  /* A leader's area attack names no monster: the fight is the whole room, for
     the follower to pick its own from (todo 756). */
  it('records the leader’s area attack as the whole room', () => {
    const tracker = play([
      ...inParty,
      'Soul moves to attack giant rat!',
      'Soul moves to attack everyone in the room.'
    ]);
    expect(tracker.current.party.engaged['Soul']?.kind).toBe('room');
    expect(tracker.current.combat.claimed).toEqual({});
  });

  it('forgets every claim when the room changes', () => {
    const tracker = play([
      ...room,
      'Rend moves to attack giant rat!',
      'Newhaven, Weapons Shop',
      'Obvious exits: south'
    ]);
    expect(tracker.current.combat.claimed).toEqual({});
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
 * On the ground: a state between fighting and dead (todo 20).
 *
 * The server prints `You drop to the ground!` at `CurHP < 1` and kills at
 * `Misc.DeathHP`, which is **−30** — so thirty hit points of it are
 * survivable, and from the drop every command is refused. Unread, the client
 * announced a retreat for a character lying on the floor and sent it.
 */
describe('being mortally wounded', () => {
  it('starts up, because nobody has been knocked down', () => {
    expect(play(['[HP=34]:']).current.mortallyWounded).toBe(false);
  });

  it('is recorded on the drop, and is not a death', () => {
    const tracker = play(['[HP=34]:', 'You drop to the ground!']);
    expect(tracker.current.mortallyWounded).toBe(true);
    // None of what a death tears down: this one may still stand up.
    expect(tracker.current.lastDeath).toBeNull();
  });

  /* The status line is the proof of standing, not a clock. */
  it('lifts on a status line stating positive health', () => {
    const tracker = play(['[HP=34]:', 'You drop to the ground!', '[HP=12]:']);
    expect(tracker.current.mortallyWounded).toBe(false);
  });

  /*
   * And not on a negative one, which is the whole window: at −8 the character
   * is still on the ground and still refusing everything.
   */
  it('stays down on a status line stating negative health', () => {
    const tracker = play(['[HP=34]:', 'You drop to the ground!', '[HP=-8]:']);
    expect(tracker.current.mortallyWounded).toBe(true);
  });

  it('is cleared by the death that ends it', () => {
    const tracker = play(['[HP=34]:', 'You drop to the ground!', 'You have been killed!']);
    expect(tracker.current.mortallyWounded).toBe(false);
  });
});

/*
 * The poison the realm actually casts, read from both ends (todo 23).
 *
 * `You feel ill.` is what 22 spells in `spell-messages.csv` print when they
 * land, paired there with `The effects of the poison wear off!`. Unlisted as
 * an onset it was unread — and the *ending* then matched the generic
 * buff-expiry frame, whose pairing asks what the stopped spell's start turns
 * on and got null. `poisoned` stayed `yes` for ever and a lap holding for it
 * stood at full health until the run was killed.
 */
describe("the realm's own poison", () => {
  it('reads the start the realm states', () => {
    expect(play(['[HP=34]:', 'You feel ill.']).current.afflictions.poisoned).toBe('yes');
  });

  /* The ending is the spell table's, so it is tested against the shipped
     table in `spell-timing.test.ts`. */

  /* The two captured sentences still read, and still end the same way. */
  it('keeps the captured onsets', () => {
    expect(
      play(['[HP=34]:', 'Poison burns through your veins!']).current.afflictions.poisoned
    ).toBe('yes');
    expect(
      play(['[HP=34]:', 'You are dizzy and disoriented from poison!']).current.afflictions.poisoned
    ).toBe('yes');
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
 * The nightly cleanup takes a `Remove@Maint` item out of the pack and says so
 * once per item (`GMUDServer.DoCleanup`, todo 01, 2026-09-17). Onto no floor:
 * the server poofs it. A weekly quest's end prints the same line once for the
 * whole stack (the realm's handoff, 2026-12-06, section 5.5), so the first
 * line takes every one and a cleanup's further lines find none.
 */
describe('the cleanup returning an item to its proper place', () => {
  it('takes every one of the item out of the pack, and onto no floor', () => {
    const tracker = play([
      '[HP=34]:',
      'You are carrying padded helm (Head), black star key, black star key',
      'You have no keys.',
      'Wealth: 0 copper farthings',
      'Encumbrance: 300/3360 - None [8%]',
      '[HP=34]:',
      'Your black star key has been returned to its proper place',
      'Your black star key has been returned to its proper place'
    ]);
    expect(
      tracker.current.inventory.items.filter((item) => item.name === 'black star key')
    ).toHaveLength(0);
    expect(tracker.current.inventory.items.map((item) => item.name)).toEqual(['padded helm']);
    expect(tracker.current.room.items).toEqual([]);
  });
});

/*
 * Confusion, read three ways (todo 05, 2026-09-17): the fixed `You are
 * confused!`, the realm's own `Confusion` rows through the spell table
 * (`Your lungs are filled with spores!` is `spore cloud` and `fungus cloud`),
 * and the fumble itself. Ended by the table alone — no server sentence ends
 * it, and inventing one is the thing the vocabulary test refuses.
 */
describe('confusion', () => {
  const sporeTable = () =>
    spellLoreOf(
      SpellMessageBook.fromRows([
        {
          spell: 'fungus cloud',
          start: 'Your lungs are filled with spores!',
          stop: 'Your lungs fill with fresh air.'
        }
      ]),
      new SpellMessageBook()
    );

  it('is stated by the fixed onset and by a fumble', () => {
    expect(play(['You are confused!']).current.afflictions.confused).toBe('yes');
    expect(play(['You fumble in confusion!']).current.afflictions.confused).toBe('yes');
    expect(play(['You are blind!']).current.afflictions.confused).toBe('unknown');
  });

  /*
   * And ended by the table on the capture's own sequence, which now stops a
   * walk (todo 809): `captures/001`:1711-1766, `Rend casts confusion on you!`,
   * the fumbles, then `The effects of confusion wear off!`, the shipped
   * `confusion` row (`resources/world/spell-messages.csv`:36).
   */
  it('is ended by the shipped row on the captured sequence', () => {
    const table = spellLoreOf(
      SpellMessageBook.fromRows([
        {
          spell: 'confusion',
          start: 'You are confused!',
          stop: 'The effects of confusion wear off!'
        }
      ]),
      new SpellMessageBook()
    );
    const lines = ['[HP=38]:', 'You are confused!', 'You fumble in confusion!'];
    const on = play(lines, undefined, undefined, undefined, undefined, table);
    expect(on.current.afflictions.confused).toBe('yes');
    const off = play(
      [...lines, '[HP=13]:', 'The effects of confusion wear off!'],
      undefined,
      undefined,
      undefined,
      undefined,
      table
    );
    expect(off.current.afflictions.confused).toBe('no');
  });

  it.runIf(realm !== null)('is read from the realm’s own row, both ways', () => {
    const tracker = play(
      ['[HP=208/208]:', 'Your lungs are filled with spores!'],
      realm!,
      undefined,
      undefined,
      undefined,
      sporeTable()
    );
    expect(tracker.current.afflictions.confused).toBe('yes');
    // Nothing was refused by the landing: the queue is untouched.
    expect(tracker.current.afflictions.held).toBe('unknown');
    const over = play(
      ['[HP=208/208]:', 'Your lungs are filled with spores!', 'Your lungs fill with fresh air.'],
      realm!,
      undefined,
      undefined,
      undefined,
      sporeTable()
    );
    expect(over.current.afflictions.confused).toBe('no');
  });
});

/*
 * Fear (todo 66): `Spell.cs`'s `Fear` case shoves the target through a random
 * exit on the cast and on every spell tick, and prints only the room it lands
 * in. `captures/150`:13-37 is the shape: `You are afraid!`, then a room nobody
 * asked for. The landing and the wear-off are `phoenix terror`'s shipped row.
 */
describe.runIf(realm !== null && realm.size > 0)('fear', () => {
  const fearTable = () =>
    spellLoreOf(
      SpellMessageBook.fromRows([
        {
          spell: 'phoenix terror',
          start: 'You are afraid!',
          stop: 'The effects of fear wear off!'
        }
      ]),
      new SpellMessageBook()
    );
  const feared = (lines: string[]) =>
    play(lines, realm!, undefined, undefined, undefined, fearTable());
  const EAST_CAVE = ['Dark Cave', 'Obvious exits: west, southeast'];
  const WEST_CAVE = ['Dark Cave', 'Obvious exits: east'];

  it('is stated by the spell’s landing and ended by its wear-off', () => {
    expect(feared(['[HP=452]:', 'You are afraid!']).current.afflictions.afraid).toBe('yes');
    expect(
      feared(['[HP=452]:', 'You are afraid!', 'The effects of fear wear off!']).current.afflictions
        .afraid
    ).toBe('no');
  });

  it('reads the room a shove lands in as an arrival from the room left', () => {
    const before = feared(['Location:   1,865', ...EAST_CAVE]).current.room.arrival;
    const tracker = feared(['Location:   1,865', ...EAST_CAVE, 'You are afraid!', ...WEST_CAVE]);
    expect(tracker.current.room).toMatchObject({ map: 1, number: 866, resolvedBy: 'neighbour' });
    expect(tracker.current.room.arrival).toBe(before + 1);
  });

  // The positive control: the same room unafraid is placed the same way and not counted.
  it('counts no arrival for the same room when nothing frightened the character', () => {
    const before = feared(['Location:   1,865', ...EAST_CAVE]).current.room.arrival;
    const tracker = feared(['Location:   1,865', ...EAST_CAVE, ...WEST_CAVE]);
    expect(tracker.current.room).toMatchObject({ map: 1, number: 866 });
    expect(tracker.current.room.arrival).toBe(before);
  });

  it('keeps a re-look at the room being stood in while afraid', () => {
    const before = feared(['Location:   1,865', ...EAST_CAVE]).current.room.arrival;
    const tracker = feared(['Location:   1,865', ...EAST_CAVE, 'You are afraid!', ...EAST_CAVE]);
    expect(tracker.current.room).toMatchObject({ map: 1, number: 865 });
    expect(tracker.current.room.arrival).toBe(before);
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

/*
 * Rayzor, 2026-11-04 21:33: `The nasty serpentkin hunter spits venom in your
 * eyes!`, `You feel dizzy and weak!`, a point a tick until `You are no longer
 * dizzy and weak!`, and the party list printing `P` on his row. The onset is
 * spell 238 `spits`, which carries Poison (19), and `rainbow2`, which shares
 * the sentence (`resources/world/spell-messages.csv`:238, 1163). Unread, the
 * ticks were taken for a room that hurts.
 */
describe.runIf(realm !== null)('a realm spell that poisons', () => {
  const venomTable = () =>
    spellLoreOf(
      SpellMessageBook.fromRows(
        ['spits', 'rainbow2'].map((spell) => ({
          spell,
          start: 'You feel dizzy and weak!',
          stop: 'You are no longer dizzy and weak!'
        }))
      ),
      new SpellMessageBook()
    );
  const venom = (lines: string[]) =>
    play(lines, realm!, undefined, undefined, undefined, venomTable());
  const LANDED = [
    '[HP=150/151]:',
    'The nasty serpentkin hunter spits venom in your eyes!',
    'You feel dizzy and weak!'
  ];

  it('is stated by its landing and ended by its wear-off', () => {
    expect(venom(LANDED).current.afflictions.poisoned).toBe('yes');
    expect(
      venom([...LANDED, '[HP=143/151]:', 'You are no longer dizzy and weak!']).current.afflictions
        .poisoned
    ).toBe('no');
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

import { describe, expect, it } from 'vitest';

import { blocksInReach, indexQuests, itemsInReach, spellsTaughtInReach } from '../indexQuests';
import type { RealmSource, RealmTable } from '../RealmSource';

/** A realm database made of literals, as `buildRealm.test.ts` builds one. */
function fake(tables: Record<string, Record<string, unknown>[]>): RealmSource {
  return {
    path: '/tmp/test.mdb',
    kind: 'mdb',
    tableNames: () => Object.keys(tables),
    table: (name): RealmTable | null => {
      const found = Object.entries(tables).find(
        ([key]) => key.toLowerCase() === name.toLowerCase()
      );
      if (!found) return null;
      return { name: found[0], columns: Object.keys(found[1][0] ?? {}), rows: found[1] };
    },
    close: () => {}
  };
}

const naming = { classes: [], races: [], spells: [] };

/**
 * The realm's own altar, abridged: a room whose script grants the counter a
 * later block demands, which is what makes it a quest at all.
 *
 * Two blocks, because a counter is derived rather than listed — granted by one
 * script and demanded by another — and one block alone would be a script this
 * index has no reason to believe is a chain.
 */
const ALTAR = {
  Rooms: [
    {
      'Map Number': 7,
      'Room Number': 142,
      Name: 'Large Clearing, Stone Altar',
      CMD: 4703
    }
  ],
  TBInfo: [
    {
      Number: 4703,
      Action: [
        'touch gem:minlevel 12:giveability 129 2:addexp 250000',
        'touch black gem:minlevel 12:giveability 129 2:addexp 250000'
      ].join('\n'),
      LinkTo: 0
    },
    // The other end of the chain: something that demands the counter, which is
    // the test that makes 129 a quest counter rather than a one-off grant.
    { Number: 4800, Action: 'ask druid:checkability 129 2:giveability 129 3', LinkTo: 0 }
  ]
};

describe('a quest step the realm scripts onto a room', () => {
  /*
   * Reported live (todo 12): somebody did the Dark Druid quest by typing
   * `touch gem` on the altar and the book neither said where to do it nor
   * noticed it being done. Both halves were one wrong column name — the Rooms
   * table calls them `Map Number` and `Room Number`, and reading `Map`/`Number`
   * gave every room-scripted step an owner of nothing.
   */
  it('carries the room it is scripted onto', () => {
    const quests = indexQuests(fake(ALTAR), naming);
    const step = quests.find((quest) => quest.id === 129)?.steps[0];
    expect(step?.room).toBe('7/142');
    // A room is not somebody: the step has a place and no asker at all, rather
    // than an empty name that reads as one.
    expect(step?.who).toBeUndefined();
  });

  /* And the phrases its own script answers to, which is what a player types. */
  it('carries the phrases the room answers to', () => {
    const quests = indexQuests(fake(ALTAR), naming);
    const step = quests.find((quest) => quest.id === 129)?.steps[0];
    expect(step?.say).toEqual(['touch gem', 'touch black gem']);
  });

  /*
   * **Per step, not per block.** One room's script routinely states several
   * quests: block 4355 of the shipped realm is `pledge good`, `pledge neutral`
   * and `pledge evil` in one room, advancing three different counters. Handing
   * every step every phrase told an evil character to pledge good — and
   * `stepSaid` matched whichever quest came first when they typed the right
   * one.
   */
  it('gives each step the phrase of its own line rather than the block’s', () => {
    const pledges = {
      Rooms: [{ 'Map Number': 1, 'Room Number': 163, Name: 'Shrine', CMD: 4355 }],
      TBInfo: [
        {
          Number: 4355,
          Action: [
            'pledge good:giveability 126 6',
            'pledge neutral:giveability 127 7',
            'pledge evil:giveability 128 3',
            // And a line beside them that is not a quest at all, which must
            // reach none of the three.
            'buy healing:addexp 10'
          ].join('\n'),
          LinkTo: 0
        },
        {
          Number: 4400,
          Action: [
            'ask elder:checkability 126 6:giveability 126 7',
            'ask elder:checkability 127 7:giveability 127 8',
            'ask elder:checkability 128 3:giveability 128 4'
          ].join('\n'),
          LinkTo: 0
        }
      ]
    };
    const quests = indexQuests(fake(pledges), naming);
    const say = (id: number): string[] | undefined =>
      quests.find((quest) => quest.id === id)?.steps[0]?.say;
    expect(say(126)).toEqual(['pledge good']);
    expect(say(127)).toEqual(['pledge neutral']);
    expect(say(128)).toEqual(['pledge evil']);
  });

  /* A row the table cannot place owns no room, rather than a made-up one. */
  it('leaves a step whose room the table cannot place without one', () => {
    const quests = indexQuests(fake({ ...ALTAR, Rooms: [{ Name: 'Nowhere', CMD: 4703 }] }), naming);
    const step = quests.find((quest) => quest.id === 129)?.steps[0];
    expect(step?.room).toBeUndefined();
  });
});

describe('a quest step a monster’s death hands over', () => {
  /*
   * The Phoenix chain's second step, as the shipped realm writes it: the dread
   * mystic's `DeathSpell` is a one-second holder whose `EndCast` is the spell
   * that actually carries the payload, and that spell's `TextBlock` is the
   * step. Nothing rooted at a death, so the block had no owner at all — no
   * place, nobody, no words — and the book drew it as a bare rank and a
   * yellowed note with no word about where either came from.
   */
  const MYSTIC = {
    Monsters: [
      {
        Number: 490,
        Name: 'dread mystic',
        GreetTXT: 0,
        DeathSpell: 603,
        'Summoned By': 'Room 9/930'
      }
    ],
    TBInfo: [
      {
        Number: 1417,
        Action: 'checkability 133 1:testability 133 1:giveitem 989:giveability 133 2',
        LinkTo: 0
      },
      // The far end of the chain, so 133 is a counter rather than a one-off.
      { Number: 1431, Action: 'checkability 133 2:giveability 133 3', LinkTo: 0 }
    ]
  };
  const CHAIN = [
    { id: 603, n: 'dread mystic temp', ab: [[151, 604]] as Array<[number, number]> },
    { id: 604, n: 'dread mystic text', ab: [[148, 1417]] as Array<[number, number]> }
  ];

  it('names the monster, and where it stands', () => {
    const quests = indexQuests(fake(MYSTIC), { ...naming, spells: CHAIN });
    const step = quests.find((quest) => quest.id === 133)?.steps[0];
    expect(step?.kill).toBe('dread mystic');
    expect(step?.room).toBe('9/930');
    expect(step?.to).toBe(2);
  });

  /*
   * And nothing to say, which is the half that made the tagged owner worth
   * having: read as *an asker whose name happens to be empty*, this would have
   * taken the room's branch and been handed the first field of its first line
   * as the phrase to type — `checkability 133 1`, offered to the player as the
   * words to say, and matched by `stepSaid` if they ever typed it.
   */
  it('has no asker and no words, because nothing is said to a corpse', () => {
    const quests = indexQuests(fake(MYSTIC), { ...naming, spells: CHAIN });
    const step = quests.find((quest) => quest.id === 133)?.steps[0];
    expect(step?.who).toBeUndefined();
    expect(step?.say).toEqual([]);
  });

  /*
   * A block the same monster both greets you with and hands over on death is a
   * conversation: the smuggler boss is that monster in the shipped realm, and
   * the roots are queued greeting-first so the more direct act wins.
   */
  it('leaves a block its monster also greets you with a conversation', () => {
    const both = {
      Monsters: [
        {
          Number: 478,
          Name: 'smuggler boss',
          GreetTXT: 1417,
          DeathSpell: 603,
          'Summoned By': 'Room 9/223'
        }
      ],
      TBInfo: MYSTIC.TBInfo
    };
    const quests = indexQuests(fake(both), { ...naming, spells: CHAIN });
    const step = quests.find((quest) => quest.id === 133)?.steps[0];
    expect(step?.who).toBe('smuggler boss');
    expect(step?.kill).toBeUndefined();
  });

  /* A spell that hands on to itself is a chain with an end, not a hang. */
  it('terminates on a spell chain that loops', () => {
    const looped = [
      { id: 603, n: 'a', ab: [[151, 604]] as Array<[number, number]> },
      {
        id: 604,
        n: 'b',
        ab: [
          [151, 603],
          [148, 1417]
        ] as Array<[number, number]>
      }
    ];
    const quests = indexQuests(fake(MYSTIC), { ...naming, spells: looped });
    expect(quests.find((quest) => quest.id === 133)?.steps[0]?.kill).toBe('dread mystic');
  });

  /* A death spell that runs no block owns nothing, rather than every block. */
  it('claims nothing for a death spell that names no text block', () => {
    const quests = indexQuests(fake(MYSTIC), {
      ...naming,
      spells: [{ id: 603, n: 'plain harm', ab: [[1, 40]] as Array<[number, number]> }]
    });
    const step = quests.find((quest) => quest.id === 133)?.steps[0];
    expect(step?.kill).toBeUndefined();
    expect(step?.room).toBeUndefined();
  });
});

/*
 * The four Phoenix components, as the shipped realm hands them over. Reported
 * live: *sundry items are missing, it says the realm data does not name it* —
 * `acid gland`, `unfertilized eggs`, `double-terminated quartz` and `cave
 * roots` are `giveitem` in blocks reached by a monster's death or a cave's own
 * word, so `neededItems` (exits, levers, shops, drop lists and *room-owned*
 * scripts) held none of the first three and the Reference card said *Named in
 * the world data, with no further detail*.
 */
describe('where a script hands an item over', () => {
  const COMPONENTS = {
    Monsters: [
      {
        Number: 471,
        Name: 'white jelly',
        GreetTXT: 0,
        DeathSpell: 608,
        'Summoned By': 'Room 9/146'
      },
      {
        Number: 500,
        Name: 'Morukai',
        GreetTXT: 1437,
        DeathSpell: 0,
        'Summoned By': 'Room 9/1425'
      }
    ],
    Rooms: [{ 'Map Number': 9, 'Room Number': 500, Name: 'Earthy Cave', CMD: 1446 }],
    TBInfo: [
      // A death's block: no phrase, because nothing is typed at a corpse.
      {
        Number: 1443,
        Action: 'failitem 966:testability 133 5:checkability 133 5:giveitem 966',
        LinkTo: 0
      },
      // A room's: one line per spelling, all handing over the same thing.
      {
        Number: 1446,
        Action: [
          'get roots:failitem 995:checkability 133 5:giveitem 995',
          'pick roots:failitem 995:checkability 133 5:giveitem 995',
          'cut roots:failitem 995:checkability 133 5:giveitem 995'
        ].join('\n'),
        LinkTo: 0
      },
      // And an asker's keyword table, two words onto one block.
      { Number: 1437, Action: 'components:1447\nbarrier:1447', LinkTo: 0 },
      { Number: 1447, Action: 'checkability 133 5:giveitem 996:giveability 133 6', LinkTo: 0 },
      // An orphan: reachable from nothing, so it places nothing.
      { Number: 9999, Action: 'giveitem 4242', LinkTo: 0 }
    ]
  };
  const JELLY = [
    { id: 608, n: 'white jelly temp', ab: [[151, 609]] as Array<[number, number]> },
    { id: 609, n: 'white jelly text', ab: [[148, 1443]] as Array<[number, number]> }
  ];
  const read = (): ReturnType<typeof itemsInReach> =>
    itemsInReach(blocksInReach(fake(COMPONENTS), JELLY));

  it('names every item a reached block refers to', () => {
    // 966 and 995 are `giveitem`, and each is `failitem` on the same line —
    // both verbs are the realm referring to a thing somebody will be holding.
    expect([...read().named].sort((a, b) => a - b)).toEqual([966, 995, 996]);
  });

  it('places a death’s item on the monster, in the room the realm summons it to', () => {
    expect(read().from.get(966)).toEqual([{ k: 'death', w: 'white jelly', at: '9/146' }]);
  });

  /*
   * The first spelling is the one typed: MajorMUD v1.11p reads `get roots` as
   * its own get command, so the cave hands over nothing for it, and `cut roots`
   * on the same block does (the user, live, 2026-11-27).
   */
  it('gathers a room’s spellings into one place, `cut roots` first', () => {
    expect(read().from.get(995)).toEqual([
      { k: 'room', at: '9/500', say: ['cut roots', 'get roots', 'pick roots'] }
    ]);
  });

  it('gives an asker’s item the words the keyword table reached it with', () => {
    expect(read().from.get(996)).toEqual([
      { k: 'npc', w: 'Morukai', at: '9/1425', say: ['components', 'barrier'] }
    ]);
  });

  /*
   * Paradigm's sleazy shopkeeper (8/486), as pmud.zip states blocks 838 and
   * 842: the line takes the opal brooch (811) before the glowing key (808).
   */
  it('keeps what a line takes and checks for ahead of the handing over', () => {
    const SHOPKEEPER = {
      ...COMPONENTS,
      Monsters: [
        {
          Number: 348,
          Name: 'sleazy shopkeeper',
          GreetTXT: 838,
          DeathSpell: 0,
          'Summoned By': 'Room 8/486'
        }
      ],
      Rooms: [],
      TBInfo: [
        { Number: 838, Action: 'brooch:842\npass:850', LinkTo: 0 },
        { Number: 842, Action: 'takeitem 811 1368:giveitem 808:text 843', LinkTo: 0 },
        { Number: 850, Action: 'checkitem 811:checkitem 812:takeitem 812:giveitem 809', LinkTo: 0 }
      ]
    };
    const from = itemsInReach(blocksInReach(fake(SHOPKEEPER), [])).from;
    expect(from.get(808)).toEqual([
      { k: 'npc', w: 'sleazy shopkeeper', at: '8/486', say: ['brooch'], t: [811] }
    ]);
    expect(from.get(809)).toEqual([
      { k: 'npc', w: 'sleazy shopkeeper', at: '8/486', say: ['pass'], t: [812], c: [811] }
    ]);
  });

  /*
   * A block nothing can run is not a place to go. The realm keeps blocks its
   * own editor orphaned, and offering one as an errand would be the client
   * inventing a way to get something.
   */
  it('places nothing for a block the realm can never run', () => {
    const answer = read();
    expect(answer.from.has(4242)).toBe(false);
    expect(answer.named.has(4242)).toBe(false);
  });
});

/*
 * Where a spell is learned (todo 71), as gmud.mdb states it: Naram Fireblade
 * teaches on `learn 3` through an empty block that links on, for a price, and
 * the room at 16/2667 teaches a Ninja's form for a totem handed over.
 */
describe('where a script teaches a spell', () => {
  const TEACHERS = {
    Monsters: [
      {
        Number: 1288,
        Name: 'Naram Fireblade',
        GreetTXT: 5252,
        DeathSpell: 0,
        'Summoned By': 'Room 1/274'
      }
    ],
    Rooms: [{ 'Map Number': 16, 'Room Number': 2667, Name: 'Shrine', CMD: 2903 }],
    TBInfo: [
      { Number: 5252, Action: 'spells:5254\nlearn 3:5272', LinkTo: 0 },
      { Number: 5272, Action: '', LinkTo: 5273 },
      {
        Number: 5273,
        Action: 'class 11:minlevel 24 9392:price 360000:learnspell 5539:text 5274',
        LinkTo: 0
      },
      {
        Number: 2903,
        Action:
          'give crane totem to kuel:check class:class 15:race 1:checkitem 1276 2552:takeitem 1276 2552:learnspell 838:text 2904',
        LinkTo: 0
      },
      // An orphan teaches nobody anything.
      { Number: 9999, Action: 'learnspell 4242', LinkTo: 0 }
    ]
  };
  const taught = (): ReturnType<typeof spellsTaughtInReach> =>
    spellsTaughtInReach(blocksInReach(fake(TEACHERS), []));

  it('places a trainer’s spell on the trainer, with the topic and the price', () => {
    expect(taught().get(5539)).toEqual([
      { k: 'npc', w: 'Naram Fireblade', at: '1/274', say: ['learn 3'], p: 360000 }
    ]);
  });

  it('places a room’s spell on the room, with its words', () => {
    expect(taught().get(838)).toEqual([
      { k: 'room', at: '16/2667', say: ['give crane totem to kuel'], t: [1276] }
    ]);
  });

  it('teaches nothing from a block the realm can never run', () => {
    expect(taught().has(4242)).toBe(false);
  });
});

/*
 * The roll and the delay the runner needs (todo 106): the red book's own
 * shape, a step that rolls after the server holds the block ten seconds.
 */
describe('a step that rolls after a delay', () => {
  const BOOKS = {
    Rooms: [{ 'Map Number': 12, 'Room Number': 2248, Name: 'Secret Library', CMD: 2605 }],
    TBInfo: [
      {
        Number: 2605,
        Action: [
          'read red:checkability 134 6:adddelay 10:testskill intellect 30 2607:giveability 134 7',
          'read blue:checkability 134 5:giveability 134 6'
        ].join('\n'),
        LinkTo: 0
      },
      {
        Number: 2700,
        Action: 'ask seeress head:checkability 134 7:giveability 134 8',
        LinkTo: 0
      }
    ]
  };

  it('carries the roll as a gate and the delay onto the step, and neither onto a step without them', () => {
    const quest = indexQuests(fake(BOOKS), naming).find((each) => each.id === 134);
    const red = quest?.steps.find((step) => step.to === 7);
    expect(red?.needs).toContainEqual({ kind: 'roll', stat: 'intellect', value: 30 });
    expect(red?.delaySeconds).toBe(10);
    const blue = quest?.steps.find((step) => step.to === 6);
    expect(blue?.needs.some((gate) => gate.kind === 'roll')).toBe(false);
    expect(blue?.delaySeconds).toBeUndefined();
  });
});

/**
 * GoodCheck, abridged from Paradigm (todo 38): at GoodQuest rank 7, the step
 * hands over Goru-Nezar's head and sets GoodCheck; GoodQuest rank 8 takes the
 * head. Beside it a counter whose own item is kept, which stays a quest.
 */
const BOOKKEEPING = {
  Rooms: [
    { 'Map Number': 1, 'Room Number': 10, Name: 'Chancellor', CMD: 10 },
    { 'Map Number': 3, 'Room Number': 668, Name: 'Lair', CMD: 20 },
    { 'Map Number': 2, 'Room Number': 30, Name: 'Shrine', CMD: 30 }
  ],
  TBInfo: [
    { Number: 9, Action: 'begin:giveability 126 7', LinkTo: 0 },
    {
      Number: 10,
      Action: 'return:checkability 126 7:checkitem 684:takeitem 684:giveability 126 8',
      LinkTo: 0
    },
    {
      Number: 20,
      Action: 'search:failability 216:checkability 126 7:giveitem 684:giveability 216 1',
      LinkTo: 0
    },
    { Number: 30, Action: 'pray:failability 300:giveitem 999:giveability 300 1', LinkTo: 0 }
  ]
};

describe('a counter that is only another quest’s bookkeeping', () => {
  it('leaves out a counter whose only gives are itself and an item another quest takes', () => {
    const ids = indexQuests(fake(BOOKKEEPING), naming).map((quest) => quest.id);
    expect(ids).toContain(126);
    expect(ids).not.toContain(216);
  });

  it('keeps a counter that pays something kept', () => {
    const ids = indexQuests(fake(BOOKKEEPING), naming).map((quest) => quest.id);
    expect(ids).toContain(300);
  });

  it('still says where the taken item is had, for the step that takes it', () => {
    const from = itemsInReach(blocksInReach(fake(BOOKKEEPING), naming.spells)).from;
    expect(from.get(684)).toEqual([{ k: 'room', at: '3/668', say: ['search'] }]);
  });
});

describe('a quest step a roll table pays', () => {
  /*
   * DarkbaneQuest as gmud.zip and pmud.zip write it (todo 132): the Ghost of
   * Justice Darkbane's `return` links to block 1809, whose class lines gate on
   * level 50 and the holy item and then roll 1810, which pays the counter on
   * its top line. The orc warlord greets with 1810 itself. Read without the
   * rolling line, the step was open to a level 13 character and asked of the
   * orc warlord.
   */
  const DARKBANE = {
    Monsters: [
      {
        Number: 849,
        Name: 'Ghost of Justice Darkbane',
        GreetTXT: 9317,
        'Summoned By': 'Room 17/1746'
      },
      { Number: 724, Name: 'orc warlord', GreetTXT: 1810, 'Summoned By': 'Room 15/183' }
    ],
    TBInfo: [
      { Number: 9317, Action: 'return:9615', LinkTo: 0 },
      { Number: 9615, Action: '\u0000', LinkTo: 1809 },
      {
        Number: 1809,
        Action: [
          'class 1:minlevel 50 3020:goodaligned -51 3020:failability 205 3667:checkitem 1655 3020:takeitem 1655:random 1810',
          'class 3:minlevel 50 3020:goodaligned -51 3020:failability 205 3667:checkitem 1655 3020:takeitem 1655:random 1810',
          'class 2:message 3020'
        ].join('\n'),
        LinkTo: 0
      },
      {
        Number: 1810,
        Action: '75:giveitem 1448:message 3039\n100:giveitem 1449:giveability 205 1:message 3039',
        LinkTo: 0
      }
    ]
  };

  const step = () =>
    indexQuests(fake(DARKBANE), naming).find((quest) => quest.id === 205)?.steps[0];

  it('asks the one who rolls it, with the words that reach the roll', () => {
    expect(step()?.who).toBe('Ghost of Justice Darkbane');
    expect(step()?.room).toBe('17/1746');
    expect(step()?.say).toEqual(['return']);
  });

  it('carries the rolling line’s gates and takes, each class line a route', () => {
    const found = step();
    expect(found?.needs).toEqual(
      expect.arrayContaining([expect.objectContaining({ kind: 'level', min: 50 })])
    );
    expect(found?.takes.map((item) => item.id)).toEqual([1655]);
    expect(found?.ways?.map((way) => way.needs.map((gate) => gate.kind))).toEqual([
      ['class'],
      ['class']
    ]);
  });

  it('never reads a roll’s threshold as a phrase', () => {
    expect(step()?.say).not.toContain('100');
  });

  it('keeps the plain route of a roll table also reached without a roll', () => {
    const [ghost, warlord] = DARKBANE.Monsters;
    const both = {
      Monsters: [{ ...ghost!, GreetTXT: 9320 }, warlord!],
      TBInfo: [
        ...DARKBANE.TBInfo,
        { Number: 9320, Action: 'return:9615\nfree:9318', LinkTo: 0 },
        { Number: 9318, Action: 'free:1810', LinkTo: 0 }
      ]
    };
    const found = indexQuests(fake(both), naming).find((quest) => quest.id === 205)?.steps[0];
    // One route asks nothing, so the rolls' extra gates are not conditions.
    expect(found?.needs.some((gate) => gate.kind === 'level')).toBe(false);
  });

  it('carries a roll’s gates on to the block the rolled table links to', () => {
    // 1809 rolls 1812, whose line links on to 1810: the step is still behind level 50.
    const linked = {
      Monsters: [DARKBANE.Monsters[0]!],
      TBInfo: [
        ...DARKBANE.TBInfo.map((row) =>
          row.Number === 1809
            ? { ...row, Action: row.Action.replaceAll('random 1810', 'random 1812') }
            : row
        ),
        { Number: 1812, Action: '\u0000', LinkTo: 1810 }
      ]
    };
    const found = indexQuests(fake(linked), naming).find((quest) => quest.id === 205)?.steps[0];
    expect(found?.who).toBe('Ghost of Justice Darkbane');
    expect(found?.needs).toEqual(
      expect.arrayContaining([expect.objectContaining({ kind: 'level', min: 50 })])
    );
  });
});

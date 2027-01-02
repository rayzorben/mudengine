/**
 * Classifier: the status line, prompts, rooms, conversation, movement and the lines between.
 * Helpers and hooks: `Classifier.harness.ts`.
 */
import { DENOMINATIONS } from '../../../shared/character';
import { coinReader, STOCK_COIN } from '../../../shared/coins';
import { parseCoinEntry } from '../inventory';
import { describe, expect, it } from 'vitest';
import { SpellMessageBook, spellLoreOf } from '../../../shared/spell-messages';
import { ActionBook, parseActionsCsv } from '../../../shared/actions';
import { Classifier, foregroundCodes, looksLikeRoomName, tailAfterPrompt } from '../Classifier';
import type { BlockType } from '../../../shared/blocks';
import type { StreamLine } from '../../../shared/types';
import { MessageBook, parseMessagesCsv } from '../../../shared/messages';
import { NAMES, classify, expectType, line, seq, setSeq } from './Classifier.harness';

describe('status line', () => {
  it('reads a status line with mana', () => {
    const g = expectType('[HP=100/MA=50]: ', 'status-line');
    expect(g).toMatchObject({ hp: '100', manaType: 'MA', mana: '50' });
  });

  it('reads a status line with no mana at all', () => {
    // A warrior has none. This is the shape the local server actually sends,
    // and treating a missing mana as zero is how a HUD invents a stat.
    const g = expectType('[HP=31]: ', 'status-line');
    expect(g['hp']).toBe('31');
    expect(g['mana']).toBeUndefined();
  });

  it('reads the monk KAI variant', () => {
    expect(expectType('[HP=80/KAI=12]: ', 'status-line')['manaType']).toBe('KAI');
  });

  it('reads resting on either side of the colon', () => {
    expect(expectType('[HP=50 (Resting) ]: ', 'status-line')['stateA']).toBe('Resting');
    expect(expectType('[HP=50]: (Meditating)', 'status-line')['stateB']).toBe('Meditating');
  });
});

describe('room', () => {
  it('reads exits', () => {
    const g = expectType('Obvious exits: north, south, west, southeast', 'room-exits');
    expect(g['exits']).toBe('north, south, west, southeast');
  });

  it('reads occupants', () => {
    expect(expectType('Also here: Nathaniel.', 'room-also-here')['who']).toBe('Nathaniel');
  });

  it('reads noticed items', () => {
    expect(expectType('You notice newbie manual here.', 'room-items')['items']).toBe(
      'newbie manual'
    );
  });

  it('reads a room name', () => {
    expect(expectType('Newhaven, Village Entrance', 'room-name')['name']).toBe(
      'Newhaven, Village Entrance'
    );
  });

  it('does not mistake prose for a room name', () => {
    // The room-name rule is the loosest in the table; without the plausibility
    // guard it swallows any short capitalised line.
    for (const prose of [
      'You are now wearing a cap.',
      'The orc swings at you.',
      'Welcome to Newhaven!',
      'A stocky man stands here'
    ]) {
      expect(classify(prose).type, prose).not.toBe('room-name');
    }
  });
});

describe('session prompts', () => {
  const cases: Array<[string, BlockType]> = [
    ['Please enter your username or "new": ', 'prompt-username'],
    ['Please enter your password: ', 'prompt-password'],
    // The account-creation pair, captured live 2026-08-26; both echo `*`.
    ['Please enter the password you would like to use: ', 'prompt-new-password'],
    ['Please confirm your new password: ', 'prompt-new-password'],
    ['Please enter your selection: ', 'prompt-selection'],
    ['Please select a realm: ', 'prompt-realm'],
    ['Please select a character: ', 'prompt-character'],
    ['[PARADIGM]: ', 'prompt-menu'],
    ['Invalid username/password!', 'login-failed'],
    ['Welcome to the official Paradigm server!', 'login-welcome'],
    ['Welcome back, soul!', 'login-welcome']
  ];

  for (const [text, type] of cases) {
    it(`reads ${type}`, () => {
      expectType(text, type);
    });
  }
});

describe('conversation, movement, items', () => {
  it('reads the conversation channels', () => {
    expect(expectType('Rayzor gossips: hello', 'conversation-gossip')).toMatchObject({
      player: 'Rayzor',
      message: 'hello'
    });
    expect(expectType('Rayzor telepaths: hi', 'conversation-telepath')['player']).toBe('Rayzor');
    expect(expectType('Broadcast from Admin "reboot"', 'conversation-broadcast')['player']).toBe(
      'Admin'
    );
    expect(expectType('Rayzor says "hi there"', 'conversation-local')['message']).toBe('hi there');
  });

  it("reads a look's uses left and a use with none left", () => {
    // The user's paste, paramud 2026-10-09: `l silverm`.
    expect(expectType('Uses remaining: 2', 'item-uses-left')['uses']).toBe('2');
    expectType('That item has no more uses left!', 'item-used-up');
    expect(expectType('There are no more uses in token of Rhudaur.', 'item-used-up')['item']).toBe(
      'token of Rhudaur'
    );
  });

  // Server source only (todo 43): `UseCommand.cs` and `Player.InitiateSpell`.
  it('reads a use refused for the hand and a cast refused for mana', () => {
    expect(
      expectType('You do not have shimmering longsword equipped.', 'item-not-equipped')['item']
    ).toBe('shimmering longsword');
    expectType('You do not have enough mana to cast that spell.', 'spell-short-of-mana');
    expectType('You do not have shimmering longsword left unequipped.', 'user-equipped-failed');
  });

  it('reads movement failures', () => {
    expectType('There is no exit in that direction!', 'direction-failed');
    expect(expectType('The door is closed!', 'direction-failed')['barrier']).toBe('door');
    expect(expectType('The gate is closed!', 'direction-failed')['barrier']).toBe('gate');
    // Yang's run east, OCI 2026-12-17 20:20:47.
    const shut = expectType('There is a closed door in that direction!', 'direction-failed');
    expect(shut['barrier']).toBe('door');
    // `l n` at a shut door (Door.cs:98): a look's refusal, not the move's.
    expectType('The door is closed in that direction!', 'peek-failed');
    // A refused *look* is not a refused move: the walker acts on the other one.
    expect(expectType('There are no exits to the south!', 'peek-failed')['direction']).toBe(
      'south'
    );
    // `l d` and `l u` have no `to the` (themajorbbs wire 2026-11-28; Exits.cs:567).
    expectType('There are no exits downwards!', 'peek-failed');
    expectType('There are no exits upwards!', 'peek-failed');
    expect(expectType('You hear movement to the north.', 'heard-movement')['direction']).toBe(
      'north'
    );
  });

  it('reads the rate-limit complaints', () => {
    // These are the messages the pacing question in legacy-assessment 6.2 turns
    // on; recognising them is how that experiment gets its answer.
    expectType('You are typing too quickly - command ignored', 'command-ignored');
    // Every death with a life left prints this after `You have been killed!` (Player.cs:1467).
    expectType('But, due to a miracle, you have been saved.', 'user-saved');
    // The nightly cleanup, all four announcements (the user's own log, 2026-08-25).
    expect(expectType('A new day begins to approach.', 'realm-cleanup')['phase']).toBe(
      'begins to approach'
    );
    expect(expectType('A new day is fast approaching.', 'realm-cleanup')['phase']).toBe(
      'is fast approaching'
    );
    expect(expectType('A new day is imminent.', 'realm-cleanup')['phase']).toBe('is imminent');
    expect(expectType('A new day has come!', 'realm-cleanup')['phase']).toBe('has come');
    // And what it prints for a `Remove@Maint` item in the pack (`GMUDServer.cs:445`, no full stop).
    expect(
      expectType('Your black star key has been returned to its proper place', 'user-item-returned')[
        'item'
      ]
    ).toBe('black star key');
    expectType("Why don't you slow down for a few seconds?", 'slow-down');
    // The realm's message table (`messages.csv` 503, 1093, 1692, 1981), todo 65.
    // themajorbbs, 2026-12-28_00-39-01_soul.log 02:47:22: an `aa` and a `mahe` while afraid.
    expectType('You are too afraid!', 'afraid-refused');
    expectType('You cannot do that right now!', 'room-command-refused');
    expectType("You can't do that right now!", 'room-command-refused');
    expectType("You can't get to that right now!", 'room-command-refused');
    expectType('You cannot do that while there are enemies present!', 'room-command-refused');
  });

  it('reads item actions', () => {
    expect(expectType('You took a rusty dagger.', 'player-gets')['item']).toBe('a rusty dagger');
    expect(expectType('Rayzor picks up a torch.', 'player-gets')['player']).toBe('Rayzor');
    // Somebody else's coins: GreaterMUD ends it without a stop (todo 757).
    expect(expectType('Kenwood picks up some silver nobles', 'player-gets')).toMatchObject({
      player: 'Kenwood',
      item: 'some silver nobles'
    });
    // A give: the stack carries its count, coins end without a stop.
    expect(expectType('Killa gives you red iron axe.', 'user-given')).toMatchObject({
      player: 'Killa',
      item: 'red iron axe'
    });
    expect(expectType('Killa gives you 4 gold crowns', 'user-given')).toMatchObject({
      count: '4',
      coin: 'gold crowns'
    });
    expect(expectType('You give 2 padded gloves to Killa.', 'user-gives')).toMatchObject({
      count: '2',
      item: 'padded gloves',
      target: 'Killa'
    });
    expect(expectType('You give 1 runic coin to Killa', 'user-gives')['coin']).toBe('runic coin');
    expect(
      expectType('You just bought 2 healing potion for 40 copper farthings.', 'user-buys')
    ).toMatchObject({ quantity: '2', item: 'healing potion', price: '40 copper farthings' });
  });

  it('reads presence announcements', () => {
    expect(expectType('Masta just entered the Realm.', 'player-enters')['player']).toBe('Masta');
    expect(expectType('Masta just left the Realm.', 'player-exits')['player']).toBe('Masta');
  });

  /*
   * The welcome banner charging for the last session, and the reason it has a
   * rule of its own: `^The …\byou\b…[.!]$` is the frame a monster's swing
   * wears, so unmatched it was read as a **blow**. No attacker — nothing
   * places `gods` — but a bumped round clock and blow count on every unclean
   * reconnect, at the moment a character is standing in a room it has not
   * looked at yet. Measured twice on bbs.bearfather.net, 2026-09-05.
   *
   * `RULES` is first-match-wins, so the assertion that matters is the *type*:
   * a rule added below the combat frames would leave this test passing on
   * `mob-misses`.
   */
  it('reads the disconnect penalty rather than a blow from the gods', () => {
    expectType('The gods have punished you appropriately.', 'user-disconnect-penalty');
    /*
     * And the frame it had to be lifted out of still works, in both the shapes
     * the server composes it in — the default (`<Name> <missMsg> at you, but
     * you dodge out of the way!`, Mob.cs:1672) and a realm's own
     * `MissMessage.Line1` template, which is what the corpus's 31 non-`at you`
     * shapes are.
     */
    expectType('The large lashworm lunges at you!', 'mob-misses');
    expectType('The Lord of the Hunt misses you with its nexus spear.', 'mob-misses');
  });

  /*
   * Both realms' way of saying a level was trained for, and the one thing on
   * the wire that says `train stats` happened. Each of the three leaves a
   * figure the client is holding out of date — see `automation/staleness.ts`.
   */
  it('reads the training sentences, on both realms', () => {
    expect(
      expectType('You hand over 250 copper farthings to train to the next level!', 'user-trains')[
        'price'
      ]
    ).toBe('250');
    // MajorMUD, `captures/004:869` and `captures/177:34` — and the price is a
    // word there, which is why it is captured verbatim rather than as digits.
    expect(
      expectType(
        'You hand over nothing and you receive training to attain level 11.',
        'user-trains'
      )
    ).toMatchObject({ price: 'nothing', level: '11' });
    // Coming out of the stat screen having saved, live on Paradigm.
    expectType('To prevent accidental suicide or reroll, these commands', 'user-stats-assigned');
  });

  /*
   * Going into it. The screen is drawn with cursor moves and carries no
   * newline at all, so the tokenizer frames the whole form as one `flush`
   * line — which is why the rule is the only unanchored one in the table and
   * why this fixture is a blob rather than a line.
   *
   * Reconstructed from `AssignStatsState.ShowStaticText`'s own format strings
   * with the ANSI stripped, the box characters decoded from CP437 and the rows
   * concatenated in the order they are sent: there is no capture of this
   * screen, because there are no lines in it to post.
   */
  const STAT_SCREEN =
    '.' +
    '\u2500'.repeat(37) +
    '.' +
    '\u2500'.repeat(2) +
    '.' +
    '/ G R E A T E R  M U D Char. Creation /    \\  \u250c\u2500    Point Cost Chart    \u2500\u2510' +
    '\u2502\u251c\u2500\u2500.   \u2502 \u2502' +
    ' '.repeat(26) +
    '\u2502' +
    '\u2502 \u00af Given Name\u00ae\u2502___\\_/  \u2502 1st 10 points: 1 CP each \u2502';

  it('reads the field screen the trainer hands the terminal to', () => {
    expectType(STAT_SCREEN, 'user-stats-screen');
  });

  it('does not read one of the screen’s two phrases out of somebody’s sentence', () => {
    // Unanchored rules are cheap to fire by accident, so this one costs two
    // phrases from the same `Socket.Send` rather than one.
    const block = classify('Festus gossips: anyone remember the Char. Creation screen?');
    expect(block.type).not.toBe('user-stats-screen');
  });
});

describe('the BBS pausing the game', () => {
  it('reads Hit any key to continue... alone as the pause', () => {
    // yangmajor on themajorbbs, 2026-11-28: framed `flush`, no newline.
    expectType('Hit any key to continue...', 'output-paused');
  });

  it('does not read the continuation the key let through as the pause', () => {
    expect(classify('Hit any key to continue..t').type).not.toBe('output-paused');
  });
});

describe('unknown lines', () => {
  it('returns an unknown block with zero confidence rather than guessing', () => {
    const block = classify('    Welcome to Newhaven! You are standing at the gates.');
    expect(block.type).toBe('unknown');
    expect(block.confidence).toBe(0);
  });

  it('leaves an empty line unknown', () => {
    expect(classify('').type).toBe('unknown');
  });
});

describe('colour as a confidence signal, never a test', () => {
  it('classifies exits with no colour at all', () => {
    // The whole point: a server with a different scheme, or none, still parses.
    expect(classify('Obvious exits: north').type).toBe('room-exits');
  });

  it('raises confidence when the colour agrees', () => {
    const plain = classify('Obvious exits: north');
    const green = classify('Obvious exits: north', '\x1b[0;32mObvious exits: north\x1b[0m');
    expect(green.confidence).toBeGreaterThan(plain.confidence);
  });

  it('lowers but does not veto when the colour disagrees', () => {
    const red = classify('Obvious exits: north', '\x1b[0;31mObvious exits: north\x1b[0m');
    expect(red.type).toBe('room-exits');
    expect(red.confidence).toBeLessThan(0.8);
  });

  it('extracts foreground codes, including the bright range', () => {
    expect(foregroundCodes('\x1b[0;32mA\x1b[1;36mB\x1b[0m')).toEqual([32, 36]);
    expect(foregroundCodes('\x1b[92mA')).toEqual([32]);
    expect(foregroundCodes('no colour here')).toEqual([]);
  });
});

describe('looksLikeRoomName', () => {
  it('accepts titles and rejects sentences', () => {
    expect(looksLikeRoomName('Newhaven, Village Entrance')).toBe(true);
    expect(looksLikeRoomName('Mossy Tunnel')).toBe(true);
    expect(looksLikeRoomName('You are here.')).toBe(false);
    expect(looksLikeRoomName('a')).toBe(false);
    expect(looksLikeRoomName('X'.repeat(80))).toBe(false);
  });

  // Mutant: the realm's own spelling not asked when the case fails.
  it('reads a name the realm spells without title case, and only that spelling', () => {
    // Paradigm's 13/206 and 17/2253, as the festus logs printed them (2026-11-12, 2026-11-15).
    const realm = new Set(['Jungle trail', 'mausoleum, Stone Hallway', 'Up']);
    const spelledAsRoom = (text: string): boolean => realm.has(text);
    const none = undefined;
    const classifier = new Classifier(
      NAMES,
      none,
      none,
      none,
      none,
      none,
      none,
      none,
      none,
      spelledAsRoom
    );
    expect(looksLikeRoomName('Jungle trail')).toBe(false);
    expect(classifier.classify(line('Jungle trail')).block.type).toBe('room-name');
    // Positive control: a line the realm does not spell so is still not a name.
    expect(classifier.classify(line('Jungle path')).block.type).not.toBe('room-name');
    // That line is the trail's description, and its sentence is still open (issue 36).
    classifier.reset();
    // A lower-case first letter reaches the realm's spelling too, and only that spelling.
    expect(classifier.classify(line('mausoleum, Stone Hallway')).block.type).toBe('room-name');
    // Padded as the server printed it, the name is still the realm's trimmed spelling.
    const padded = classifier.classify(line(`mausoleum, Stone Hallway${' '.repeat(29)}`)).block;
    expect(padded.type).toBe('room-name');
    expect(padded.groups['name']).toBe('mausoleum, Stone Hallway');
    expect(classifier.classify(line('mausoleum, Stone Stairs')).block.type).not.toBe('room-name');
    // And a realm room too short to tell from a stray word stays out (Paradigm has an `Up`).
    expect(classifier.classify(line('Up')).block.type).not.toBe('room-name');
  });
});

describe('batch blocks', () => {
  it('assembles the stat sheet spread over many lines', () => {
    const classifier = new Classifier();
    const sheet = [
      'Name:   Rayzor              Lives/CP: 3/12',
      'Race:   Human      Exp:      1500   Perception:  20',
      'Class:  Warrior    Level:    4      Stealth:     10',
      'Hits:   58/72      Armour Class: 12/3   Thievery:    5',
      '        Spellcasting: 0   Traps:   4',
      '        Picklocks:  6',
      'Strength:  18   Agility:  14   Tracking:   9',
      'Willpower: 11   Charm:    10   MagicRes:   3',
      '[HP=58]: '
    ];

    let batch;
    for (const text of sheet) {
      const result = classifier.classify(line(text));
      if (result.batch) batch = result.batch;
    }

    expect(batch?.type).toBe('player-status');
    expect(batch?.groups).toMatchObject({
      first: 'Rayzor',
      race: 'Human',
      class: 'Warrior',
      level: '4',
      hp: '58',
      hpMax: '72'
    });
  });

  it('reads a row whose skill is below zero', () => {
    // OCI, 2026-12-24, a Kang Cleric in plate: the row was lost, and with it intellect and health.
    const classifier = new Classifier();
    const sheet = [
      'Name: Rayzor Blade                     Lives/CP:      9/3',
      'Race: Kang        Exp: 11038079        Perception:     25',
      'Class: Cleric     Level: 21            Stealth:         0',
      'Hits:   154/154   Armour Class:  75/17 Thievery:        0',
      'Mana: * 140/140   Spellcasting: 103    Traps:           0',
      '                                       Picklocks:       0',
      'Strength:  125    Agility: 63          Tracking:        0',
      'Intellect: 30     Health:  50          Martial Arts:   -2',
      'Willpower: 50     Charm:   30          MagicRes:       45',
      '[HP=154/154]:'
    ];
    const batches = sheet.map((text) => classifier.classify(line(text)).batch);
    expect(batches.find((batch) => batch)?.groups).toMatchObject({
      intellect: '30',
      health: '50',
      martialArts: '-2'
    });
  });

  it('reads a starred stat and the older Wisdom row', () => {
    // Verbatim, captures/023 (MajorMUD): a star marks a stat raised by an item
    // or a spell, and this server still calls willpower `Wisdom`.
    const classifier = new Classifier();
    const sheet = [
      'Name: Merry Songster                   Lives/CP:      8/0',
      'Race: Elf         Exp: 91216672        Perception:     79',
      'Class: Bard       Level: 35            Stealth:       138',
      'Hits:   193/320   Armour Class:  51/2  Thievery:      147',
      'Mana:   136/146   Spellcasting: 144    Traps:         155',
      '                                       Picklocks:     124',
      'Strength: *90     Agility:*110         Tracking:        0',
      'Intellect:*75     Health:  95          Martial Arts:   28',
      'Wisdom:   *60     Charm:   100         MagicRes:      100',
      '[HP=193/MA=136]:'
    ];

    let batch;
    for (const text of sheet) {
      const result = classifier.classify(line(text));
      if (result.batch) batch = result.batch;
    }

    expect(batch?.groups).toMatchObject({
      strength: '90',
      agility: '110',
      tracking: '0',
      intellect: '75',
      health: '95',
      martialArts: '28',
      willpower: '60',
      charm: '100',
      magicRes: '100'
    });
  });

  it('reads a two-word race, and the two fields that used to go with it', () => {
    /*
     * `Gaunt One` is one of the thirteen races the shipped realm data names,
     * and a single-token race did not merely lose the word — the whole
     * qualifier failed, so this character's *experience* and *perception* were
     * on screen and reached nothing. Verbatim off the wire (2026-09-01,
     * Paradigm, a Gaunt One Mystic).
     */
    const classifier = new Classifier();
    const sheet = [
      'Name: Festus Marcus                    Lives/CP:      9/0',
      'Race: Gaunt One   Exp: 53477           Perception:     88',
      'Class: Mystic     Level: 4             Stealth:        57',
      'Hits:    57/57    Armour Class:  11/0  Thievery:        0',
      '[HP=57/KAI=9]: '
    ];

    let batch;
    for (const text of sheet) {
      const result = classifier.classify(line(text));
      if (result.batch) batch = result.batch;
    }

    expect(batch?.groups).toMatchObject({
      race: 'Gaunt One',
      exp: '53477',
      perception: '88',
      class: 'Mystic',
      level: '4'
    });
  });

  /*
   * Captured from the live realm. The server wraps at its own width with a real
   * CRLF at the fold, so an inventory long enough to wrap arrives as two lines
   * and only the first says `You are carrying`. The tail used to be dropped in
   * silence: the Carrying card listed three of six items and looked like a
   * character wearing half its kit.
   */
  it('rejoins an inventory the server wrapped mid-list', () => {
    const classifier = new Classifier();
    const listing = [
      'You are carrying padded helm (Head), padded vest (Torso), padded gloves',
      '(Hands), padded pants (Legs), padded boots (Feet), quarterstaff (Weapon Hand)',
      'You have no keys.',
      'Wealth: 0 copper farthings',
      'Encumbrance: 500/3360 - None [14%]',
      '[HP=34]: '
    ];

    let batch;
    for (const text of listing) {
      const result = classifier.classify(line(text));
      if (result.batch) batch = result.batch;
    }

    expect(batch?.type).toBe('user-inventory');
    // The fold ate a space, so it is put back: `gloves` and `(Hands)` are one
    // item and gluing them without it produces something nobody carries.
    expect(batch?.groups['items']).toBe(
      'padded helm (Head), padded vest (Torso), padded gloves (Hands), ' +
        'padded pants (Legs), padded boots (Feet), quarterstaff (Weapon Hand)'
    );
    expect(batch?.groups).toMatchObject({ carried: '500', max: '3360' });
  });

  it('keeps the terminator out of the last field it followed', () => {
    const classifier = new Classifier();
    let batch;
    // The status line matches no qualifier either, and folding it in would have
    // written `[HP=34]:` onto the end of whichever field came last.
    for (const text of [
      'You are carrying a rusty dagger',
      'Encumbrance: 12/2400 - None [0%]',
      '[HP=34]: '
    ]) {
      const result = classifier.classify(line(text));
      if (result.batch) batch = result.batch;
    }
    expect(batch?.groups['max']).toBe('2400');
    expect(batch?.groups['items']).toBe('a rusty dagger');
  });

  it('does not start a batch on an unrelated line', () => {
    const classifier = new Classifier();
    for (const text of ['Obvious exits: north', '[HP=31]: ']) {
      expect(classifier.classify(line(text)).batch).toBeUndefined();
    }
  });

  it('forgets a partial batch on reset', () => {
    const classifier = new Classifier();
    classifier.classify(line('Name:   Rayzor              Lives/CP: 3/12'));
    classifier.reset();
    // Without the reset the next status line would close the stale batch.
    expect(classifier.classify(line('[HP=31]: ')).batch).toBeUndefined();
  });
});

describe('lines that only make sense next to the command that caused them', () => {
  /*
   * Both of these were found by capturing a real session against the local
   * server — `npm run capture:analyse`. Neither is recognisable from its shape
   * alone, which is exactly why they were unclassified until a capture showed
   * them next to the command that produced them.
   */
  function afterCommand(command: string, ...lines: string[]) {
    const classifier = new Classifier();
    classifier.observeCommand(command);
    return lines.map((text) => classifier.classify(line(text)).block);
  }

  it('recognises the server echoing back what was sent', () => {
    expect(afterCommand('exp', 'exp')[0]?.type).toBe('command-echo');
  });

  /*
   * The reported bug, in the shape it was reported in.
   *
   * A player pasted a transcript into the console. Every line of it went out
   * as a command, the server echoed every one back, and the classifier — whose
   * echo check compared against a single `lastCommand` — recognised only the
   * **last** of them. The rest were typed against the rule table as though the
   * game had said them: the room blocks in the paste completed rooms, and the
   * client learned an edge between two rooms the character had never walked
   * between.
   *
   * The lines here are the paste from the report.
   */
  it('recognises every echo of a burst, not only the last', () => {
    const classifier = new Classifier();
    const pasted = [
      '[HP=33/MA=22]:e',
      'Sneaking...',
      'Newhaven, Narrow Path',
      'Obvious exits: north, south, east, west',
      '[HP=33/MA=22]:e',
      'Newhaven, Village Entrance',
      'You notice newbie manual, large sign here.',
      'Obvious exits: north, south, west, southeast'
    ];
    for (const command of pasted) classifier.observeCommand(command);

    const types = pasted.map((text) => classifier.classify(line(text)).block.type);
    expect(types).toEqual(pasted.map(() => 'command-echo'));
  });

  /*
   * And the echo is consumed, so the *game* saying the same words afterwards
   * is read as the game. Without the splice a queued command would sit there
   * eating every later line that happened to read the same.
   */
  it('stops treating a line as an echo once its command has been answered', () => {
    const classifier = new Classifier();
    classifier.observeCommand('Newhaven, Narrow Path');
    expect(classifier.classify(line('Newhaven, Narrow Path')).block.type).toBe('command-echo');
    expect(classifier.classify(line('Newhaven, Narrow Path')).block.type).toBe('room-name');
  });

  /*
   * An echo the server never sent back must not stall the ones behind it: the
   * queue is searched and everything skipped is dropped with the match.
   */
  it('does not stall on an echo that never came back', () => {
    const classifier = new Classifier();
    classifier.observeCommand('swallowed');
    classifier.observeCommand('exp');
    expect(classifier.classify(line('exp')).block.type).toBe('command-echo');
  });

  it('does not mistake an echoed command for a room name', () => {
    // `Rest` matches the room-name pattern and passes `looksLikeRoomName`, so
    // without the echo check the client believes it walked into a room by that
    // name — and then resolves a location from it.
    expect(classify('Rest').type).toBe('room-name');
    expect(afterCommand('Rest', 'Rest')[0]?.type).toBe('command-echo');
  });

  /*
   * The rules that read a text are kept per text (`readersOf`); which of them
   * wins is not, since that moves with what the classifier holds.
   */
  it('reads one text by what it holds each time, with the rules that read it kept', () => {
    const one = new Classifier();
    // A sentence said aloud, the same text three times over.
    expect(one.classify(line('You say "kept by text"')).block.type).toBe('conversation-local');
    one.observeCommand('kept by text');
    // The echo the server sends first, then the command said out loud.
    one.classify(line('kept by text'));
    expect(one.classify(line('You say "kept by text"')).block.type).toBe('command-not-understood');
    // Another classifier, which sent nothing, reads the kept text as talk.
    expect(new Classifier().classify(line('You say "kept by text"')).block.type).toBe(
      'conversation-local'
    );
  });

  it('reports a command the realm said out loud instead of running', () => {
    // Captured live: this server does not refuse an unknown command, it speaks
    // it. `exits`, `time`, `stats` and `gold` all came back this way, which
    // means a typo in a rule file broadcasts to everyone in the room.
    const [block] = afterCommand('exits', 'You say "exits"');
    expect(block?.type).toBe('command-not-understood');
    expect(block?.groups['message']).toBe('exits');
  });

  it('leaves a real conversation alone', () => {
    // `say hello` is someone talking. Only a `You say` of exactly the command
    // just sent is a refusal.
    const [block] = afterCommand('say hello', 'You say "hello"');
    expect(block?.type).toBe('conversation-local');
  });

  it('treats another player speaking as conversation whatever was typed', () => {
    const [block] = afterCommand('exits', 'Corwyn says "exits"');
    expect(block?.type).toBe('conversation-local');
  });

  it('claims nothing before anything has been sent', () => {
    expect(classify('You say "exits"').type).toBe('conversation-local');
  });

  /*
   * And that `conversation-local` names **nobody**: `You` is a pronoun the
   * server writes where a name would go, and the generic say rule captured it
   * as a player. Everything downstream believed it — the registry filed a
   * player called `You`, the Talk card drew it as a control because the
   * registry knew it, and clicking it opened a flyout headed `You  OFFLINE`.
   * Reported 2026-09-02, with the screenshot.
   *
   * Absence is how this client already says *this character said it*, which is
   * what `You yell` had been doing correctly all along.
   */
  it('names nobody when this character is the one speaking', () => {
    const block = classify('You say "hello"');
    expect(block.type).toBe('conversation-local');
    expect(block.groups['player']).toBeUndefined();
    expect(block.groups['message']).toBe('hello');
  });

  it('still names the speaker when it is somebody else', () => {
    expect(classify('Youngblood says "hello"').groups['player']).toBe('Youngblood');
    expect(classify('Rayth says "hello"').groups['player']).toBe('Rayth');
  });

  it('does the same for a yell, which is where the shape came from', () => {
    expect(classify('You yell "hello"').groups['player']).toBeUndefined();
    expect(classify('Rayth yells "hello"').groups['player']).toBe('Rayth');
  });
});

describe('the receipt for an addressed message carries what was said', () => {
  /*
   * `--- Telepath Sent to Soul ---` confirms the send and names the resolved
   * recipient, and nothing else — the body is never echoed (captured
   * 2026-08-27, the same session that fixed the receipt's capitalisation). The
   * command that provoked it is the only record of the words, so the
   * classifier binds it into `sent` — a group of its own, because `message` on
   * this channel means *incoming*, and three consumers recognise the receipt
   * as our own outbound half by its absence.
   */
  function sends(...commands: string[]) {
    const classifier = new Classifier();
    for (const command of commands) classifier.observeCommand(command);
    return (text: string) => classifier.classify(line(text)).block;
  }

  it('binds the telepath body to its receipt', () => {
    const block = sends('/Soul hi there')('--- Telepath Sent to Soul ---');
    expect(block.type).toBe('conversation-telepath');
    expect(block.groups).toMatchObject({ player: 'Soul', sent: 'hi there' });
    expect(block.groups['message']).toBeUndefined();
  });

  it('matches the name as typed against the recipient the server resolved', () => {
    // The server resolves a target by prefix: `/brack` answers `to Brackle`.
    const block = sends('/brack bitch')('--- Telepath Sent to Brackle ---');
    expect(block.groups['sent']).toBe('bitch');
  });

  it('binds a directed say to its own receipt', () => {
    const block = sends('>soul look behind you')('--- Message Directed to Soul ---');
    expect(block.type).toBe('conversation-directed');
    expect(block.groups['sent']).toBe('look behind you');
  });

  it('does not let one sigil answer the other receipt', () => {
    // `/soul hi` is a telepath; a directed receipt cannot be its confirmation.
    const block = sends('/soul hi')('--- Message Directed to Soul ---');
    expect(block.groups['sent']).toBeUndefined();
  });

  it('refuses a recipient the typed name does not extend', () => {
    // A wrong body on a receipt is the client misquoting its own player.
    const block = sends('/soul hi')('--- Telepath Sent to Brackle ---');
    expect(block.groups['sent']).toBeUndefined();
  });

  it('binds a refusal to the oldest telepath, and the next receipt to the one after', () => {
    // Yang to Rayzor on MajorBBS, 2026-12-06: the fifth of five refused.
    const read = sends('/Rayzor @health', '/Rayzor {mudengine 0.14.1}');
    const refused = read('--- Telepath Not Sent ---');
    expect(refused.type).toBe('telepath-refused');
    expect(refused.groups).toMatchObject({ player: 'Rayzor', sent: '@health' });
    expect(read('--- Telepath Sent to Rayzor ---').groups['sent']).toBe('{mudengine 0.14.1}');
  });

  it('survives an unrelated command sent behind it', () => {
    // The server answers in order: the receipt for `/soul hi` still means
    // `/soul hi` after an `n` has gone out behind it.
    const block = sends('/soul hi', 'n')('--- Telepath Sent to Soul ---');
    expect(block.groups['sent']).toBe('hi');
  });

  it('binds each body once', () => {
    const next = sends('/soul hi');
    expect(next('--- Telepath Sent to Soul ---').groups['sent']).toBe('hi');
    expect(next('--- Telepath Sent to Soul ---').groups['sent']).toBeUndefined();
  });

  it('binds each of two in flight to its own receipt', () => {
    const next = sends('/soul hi', '/brack yo');
    expect(next('--- Telepath Sent to Soul ---').groups['sent']).toBe('hi');
    expect(next('--- Telepath Sent to Brackle ---').groups['sent']).toBe('yo');
  });

  it('binds a burst to one player in the order it was sent', () => {
    // A party join: `@health`, `@version` and the answer to their `@health`
    // went out before the first receipt came back (rayzor, 2026-10-09 12:44:04).
    const next = sends('/Brakkle @health', '/Brakkle @version', '/Brakkle {HP=79/97,MA=0/71}');
    expect(next('--- Telepath Sent to Brakkle ---').groups['sent']).toBe('@health');
    expect(next('--- Telepath Sent to Brakkle ---').groups['sent']).toBe('@version');
    expect(next('--- Telepath Sent to Brakkle ---').groups['sent']).toBe('{HP=79/97,MA=0/71}');
  });

  it('drops a refused send when a later receipt is matched past it', () => {
    // `/rayzor hi` to oneself is refused with no receipt; the next receipt is Soul's.
    const next = sends('/rayzor hi', '/soul yo');
    expect(next('--- Telepath Sent to Soul ---').groups['sent']).toBe('yo');
    expect(next('--- Telepath Sent to Soul ---').groups['sent']).toBeUndefined();
  });

  it('leaves a receipt unbound when two sends under different names could own it', () => {
    // `/br hi` refused as `Please be more specific` with Bracken online, then
    // retyped in full: binding the oldest match would put every later
    // receipt to Brakkle one send behind.
    const next = sends('/br hi', '/brakkle hi', '/Brakkle @health');
    expect(next('--- Telepath Sent to Brakkle ---').groups['sent']).toBeUndefined();
    expect(next('--- Telepath Sent to Brakkle ---').groups['sent']).toBe('@health');
  });

  it('keeps a directed say queued behind a telepath receipt', () => {
    const next = sends('>soul look', '/brack yo');
    expect(next('--- Telepath Sent to Brackle ---').groups['sent']).toBe('yo');
    expect(next('--- Message Directed to Soul ---').groups['sent']).toBe('look');
  });

  it('never decorates an incoming telepath', () => {
    // A refused send leaves the slot armed; somebody else's message on the
    // same channel is incoming, and its `message` is theirs.
    const block = sends('/soul hi')('Soul telepaths: ok');
    expect(block.groups).toMatchObject({ player: 'Soul', message: 'ok' });
    expect(block.groups['sent']).toBeUndefined();
  });

  it('does not read an address into an ordinary command', () => {
    const block = sends('gos hi soul')('--- Telepath Sent to Soul ---');
    expect(block.groups['sent']).toBeUndefined();
  });

  it('forgets the slot on reset', () => {
    const classifier = new Classifier();
    classifier.observeCommand('/soul hi');
    classifier.reset();
    const block = classifier.classify(line('--- Telepath Sent to Soul ---')).block;
    expect(block.groups['sent']).toBeUndefined();
  });

  /*
   * A stun is confusion at 100% on GreaterMUD: `CheckConfusion` throws the
   * command away and prints row 56's `You are stunned!`, which is also the
   * sentence row 57 prints when the stun lands. Festus, 2026-11-01: two
   * stunned `@wait`s to Ire got no receipt, and every later telepath to Ire
   * showed the words of the one sent two before it.
   */
  /*
   * Todo 20261103-0930-01: a guessed attacker now starts the PvP timer, so a
   * sentence the realm composes with no name in it must not hand one over.
   */
  describe('a blow the realm composes with no name in it', () => {
    const rows = MessageBook.fromRows(
      parseMessagesCsv(
        [
          'number,kind,line1,line2,line3',
          '51,other,"%s takes %d acid damage!","Acid burns you for %d damage!","%s is burned by acid for %s damage!"'
        ].join('\n')
      )
    );
    const read = (text: string) =>
      new Classifier(NAMES, undefined, undefined, undefined, (said) => rows.match(said)).classify(
        line(text)
      ).block;

    it('names no attacker for the realm sentence, and still guesses a player', () => {
      const acid = read('Acid burns you for 1 damage!');
      expect(acid.type).toBe('user-hits');
      expect(acid.groups['attacker']).toBeUndefined();
      // Positive control: the same frame with a name in it is still guessed.
      const rend = read('Rend chops you for 9 damage!');
      expect(rend.groups).toMatchObject({ attacker: 'Rend', guessed: 'attacker' });
    });
  });

  describe("a monster's spell row that opens on the realm's words", () => {
    // Soul's log on themajorbbs, 2026-12-21: rows 2746 and 1061, `messages.csv`.
    const rows = MessageBook.fromRows(
      parseMessagesCsv(
        [
          'number,kind,line1,line2,line3',
          '2746,spell,"","An eyestalk of the %s gazes at you!","An eyestalk of the %s gazes at %s!"',
          '1061,spell,"","The beholder gazes at you with an eyestalk!","The beholder gazes at %s with an eyestalk!"',
          '2770,other,"A corpse held by the %s punches you for %d damage!","A corpse held by the %s punches %s for %s damage!",""',
          // Made up, not realm data: a row whose own words carry part of the listed monster's
          // name. The real one, 775 (`The hideous %s scuttles after you!`), is a move row.
          '9001,other,"","The hideous %s glares at you!",""'
        ].join('\n')
      )
    );
    const known = new Set(['beholder', 'spider']);
    const read = (text: string) =>
      new Classifier(
        {
          present: () => ['beholder', 'hideous spider'],
          mob: (name: string) =>
            known.has(name.toLowerCase())
              ? ({ disposition: 'hostile', uncertain: false, costly: 'never' } as const)
              : undefined
        },
        undefined,
        undefined,
        undefined,
        (said) => rows.match(said)
      ).classify(line(text)).block;

    it('names the monster in the fill as the caster', () => {
      const gaze = read('An eyestalk of the beholder gazes at you!');
      expect(gaze.type).toBe('mob-misses');
      expect(gaze.groups['attacker']).toBe('beholder');
      expect(gaze.groups['guessed']).toBeUndefined();
    });

    it('names no monster from the words in front of an unknown one', () => {
      expect(read('An eyestalk of the gauth gazes at you!').groups['attacker']).toBeUndefined();
    });

    it("keeps the room's spelling over a shorter name in the fill", () => {
      expect(read('The hideous spider glares at you!').groups['attacker']).toBe('hideous spider');
    });

    it("names the corpse's holder for a blow the corpse lands", () => {
      const blow = read('A corpse held by the beholder punches you for 9 damage!');
      expect(blow.type).toBe('mob-hits');
      expect(blow.groups['attacker']).toBe('beholder');
    });

    it('names the caster of the gaze at another', () => {
      const room = read('An eyestalk of the beholder gazes at Yang!');
      expect(room.groups).toMatchObject({ attacker: 'beholder', target: 'Yang' });
    });

    it('still names a monster a row spells out whole', () => {
      expect(read('The beholder gazes at you with an eyestalk!').groups['attacker']).toBe(
        'beholder'
      );
    });
  });

  /*
   * Soul, themajorbbs, 2027-01-02: the shaman's arrival listed it without its
   * `angry`, and the article stayed on the name its swing was read by. The tail
   * is 33 characters, one past the miss rule that leaves the article out.
   */
  it('leaves the article off a monster whose swing adds to the name the room lists', () => {
    const swing = new Classifier({
      present: () => ['stone giant shaman'],
      mob: (name: string) =>
        name.toLowerCase() === 'stone giant shaman'
          ? ({ disposition: 'hostile', uncertain: false, costly: 'never' } as const)
          : undefined
    }).classify(
      line('The angry stone giant shaman swipes at you with their gargantuan stone maul!')
    ).block;
    expect(swing.type).toBe('mob-misses');
    expect(swing.groups['attacker']).toBe('angry stone giant shaman');
  });

  describe('a send the server threw away', () => {
    const rows = MessageBook.fromRows(
      parseMessagesCsv(
        [
          'number,kind,line1,line2,line3',
          '56,spell,"You are stunned!","%s stares about blankly, drooling from the mouth.","You are stunned!"',
          '57,spell,"You are no longer stunned.","","You are stunned!"'
        ].join('\n')
      )
    );
    const lore = spellLoreOf(
      SpellMessageBook.fromRows([
        { spell: 'stun', start: 'You are stunned!', stop: 'You are no longer stunned.' }
      ]),
      new SpellMessageBook()
    );
    const stunnable = () => {
      const classifier = new Classifier(
        NAMES,
        (text) => lore.match(text),
        undefined,
        undefined,
        (text) => rows.match(text),
        (row) => row === 56
      );
      const sent = (command: string, echo = command) => {
        classifier.observeCommand(command);
        return classifier.classify(line(echo));
      };
      const read = (text: string) => classifier.classify(line(text)).block;
      return { sent, read };
    };

    it('reads the stun straight after an echo as that command thrown away', () => {
      const { sent, read } = stunnable();
      sent('/Ire @ok');
      expect(read('You are stunned!').type).toBe('command-fumbled');
    });

    it('reads the stun anywhere else as the stun landing', () => {
      const { sent, read } = stunnable();
      sent('/Ire @ok');
      expect(read('You reel from the blow!').type).not.toBe('command-echo');
      expect(read('You are stunned!').type).toBe('spell-onset');
    });

    it('keeps each later receipt bound to its own words', () => {
      const { sent, read } = stunnable();
      // Echoed on the prompt, as the server does it.
      const echoed = sent("/Ire @wait (HP's too low)", "[HP=465/658]:/Ire @wait (HP's too low)");
      expect(echoed.tails?.[0]?.type).toBe('command-echo');
      expect(read('You are stunned!').type).toBe('command-fumbled');
      sent('/ire well crap');
      expect(read('--- Telepath Sent to Ire ---').groups['sent']).toBe('well crap');
    });

    it('drops only the oldest of two identical sends', () => {
      const { sent, read } = stunnable();
      sent('/Ire @ok');
      expect(read('You are stunned!').type).toBe('command-fumbled');
      sent('/Ire @ok');
      expect(read('--- Telepath Sent to Ire ---').groups['sent']).toBe('@ok');
      expect(read('--- Telepath Sent to Ire ---').groups['sent']).toBeUndefined();
    });

    it('leaves the send queued when the stun is a landing', () => {
      // The landing refuses nothing, so the telepath's own receipt still binds it.
      const { sent, read } = stunnable();
      sent('/ire hi');
      read('Ire telepaths: one sec');
      expect(read('You are stunned!').type).toBe('spell-onset');
      expect(read('--- Telepath Sent to Ire ---').groups['sent']).toBe('hi');
    });
  });
});

describe('health', () => {
  it('reads current and maximum from the one command that reports both', () => {
    const g = expectType('Health:   33/33   [100%]', 'user-health');
    expect(g).toMatchObject({ hp: '33', hpMax: '33', percent: '100' });
  });

  it('is not confused by the statistic of the same name on the stat sheet', () => {
    // `Intellect: 45  Health:  45  Martial Arts: 14` carries the *statistic*
    // called Health, which is a different number entirely.
    expect(classify('Intellect: 45     Health:  45          Martial Arts:   14').type).not.toBe(
      'user-health'
    );
  });
});

describe('room names the realm actually has', () => {
  /*
   * Measured against the 3,789 distinct names in the shipped realm data. The
   * previous rule turned away 6.5% of every room in the game, concentrated in
   * the starting city — and losing a name is not cosmetic, because the room
   * block then completes with nothing to look up and the client stops knowing
   * where it is.
   */
  const names = [
    'Intersection of Guild St. & River St.',
    'Corner of Sovereign St. & Noble St.',
    'Intersection of Stone St. and Crown St.',
    'The Silver River, Silvermere Docks',
    'The Homely Hearth, Common Room',
    'Newhaven, Village Entrance',
    'Guild Street, Northern End'
  ];

  for (const name of names) {
    it(`recognises ${name}`, () => {
      expect(looksLikeRoomName(name)).toBe(true);
    });
  }

  const prose = [
    'This is a cobblestoned street.',
    'It continues to the east and west.',
    'You stand at the southernmost edge of Newhaven.',
    'The city wall is to the north, towering over twenty feet.',
    'A dusty path leads away from the gates.',
    'You do not have a suicide password set.'
  ];

  for (const line of prose) {
    it(`does not mistake prose for a room: ${line.slice(0, 32)}`, () => {
      expect(looksLikeRoomName(line)).toBe(false);
    });
  }

  it('separates a title from a sentence by its capitals alone', () => {
    // The only difference between these two is title case, which is why it
    // carries the discrimination rather than a word list.
    expect(looksLikeRoomName('The Silver River')).toBe(true);
    expect(looksLikeRoomName('The city wall is to the north')).toBe(false);
  });

  it('allows an abbreviating stop but not a sentence stop', () => {
    expect(looksLikeRoomName('Oak St. & Brass St.')).toBe(true);
    expect(looksLikeRoomName('Newhaven Docks are quiet.')).toBe(false);
  });
});

describe('shapes read out of the server source', () => {
  /*
   * The first three were not seen on the wire. They came from
   * `GreaterMUD.Module/Comms/CommManager.cs`, which is the server's own account
   * of what it sends — and every one of them was invisible to this client until
   * the source said it existed. See docs/greatermud/communication.md.
   *
   * The two receipts below have since been seen, which is how the spelling of
   * one of them turned out to be wrong: a shape read from a source still has
   * to meet the wire before it can be trusted.
   */
  const cases: Array<[string, string, Record<string, string>]> = [
    [
      'a say directed at you',
      'Rayth says (to Vaelor) "meet me at the docks"',
      { player: 'Rayth', target: 'Vaelor', message: 'meet me at the docks' }
    ],
    [
      'a yell carrying from the next room',
      'Someone yells from the north "help!"',
      { direction: 'north', message: 'help!' }
    ],
    [
      'a gangpath an admin is ghosting',
      '(ghosting - Wolves) Soul gangpaths: on my way',
      { player: 'Soul', message: 'on my way' }
    ],
    /*
     * The receipts for a message addressed to one person, and the only thing
     * on the wire that says either went out: neither `/Soul hi` nor `>Soul hi`
     * is echoed back as a sentence the way a yell is.
     *
     * `Sent` is capitalised, and this pattern was written from the shape
     * rather than from the bytes and spelled `sent` — so it matched nothing
     * for as long as it existed, and every telepath sent from this client was
     * invisible to it. Four captures in `captures/` say `Sent`, the wire said
     * `Sent` on 2026-08-27, and `CommManager.cs` agrees.
     */
    [
      'the receipt for a telepath sent from here',
      '--- Telepath Sent to Soul ---',
      {
        player: 'Soul'
      }
    ],
    [
      'the receipt for a say directed from here',
      '--- Message Directed to Soul ---',
      {
        player: 'Soul'
      }
    ]
  ];

  for (const [what, line, groups] of cases) {
    it(`reads ${what}`, () => {
      const block = classify(line);
      expect(block.domain).toBe('conversation');
      for (const [key, value] of Object.entries(groups)) {
        expect(block.groups[key]).toBe(value);
      }
    });
  }

  it('files each receipt on the channel it is a receipt for', () => {
    expect(classify('--- Telepath Sent to Soul ---').type).toBe('conversation-telepath');
    expect(classify('--- Message Directed to Soul ---').type).toBe('conversation-directed');
  });

  it('does not let the general say swallow a directed one', () => {
    // Order is load-bearing: the general pattern matches this line too, and
    // would report the message as `(to Vaelor) "..."`.
    expect(classify('Rayth says (to Vaelor) "hello"').type).toBe('conversation-directed');
    expect(classify('Rayth says "hello"').type).toBe('conversation-local');
  });

  it('recognises being told it has stopped listening', () => {
    /*
     * The one place the server admits it is ignoring you. The command window
     * discards in silence; this does not, which makes it the only throttle
     * automation can actually observe.
     */
    const block = classify(
      'Too many messages sent - please wait for a few moments before trying again'
    );
    expect(block.type).toBe('comms-throttled');
  });
});

/*
 * Shapes from the capture corpus — 214 captures across MajorMUD, GreaterMUD
 * and Paradigm (docs/capture-analysis.md). Every line below is verbatim from
 * `captures/`; none was written from memory of another client.
 */
describe('the status line as a field grammar', () => {
  it('reads current of maximum for both resources', () => {
    const g = expectType('[HP=498/498,MA=391/442]:', 'status-line');
    expect(g).toMatchObject({
      hp: '498',
      hpMax: '498',
      manaType: 'MA',
      mana: '391',
      manaMax: '442'
    });
  });

  it('keeps the optional fields for the tracker to read', () => {
    const g = expectType('[HP=580/754,Need=16848293]:', 'status-line');
    expect(g).toMatchObject({ hp: '580', hpMax: '754' });
    expect(g['fields']).toContain('Need=16848293');
  });

  it('accepts every separator the corpus uses', () => {
    expect(expectType('[HP=120/120|MA=40/40]:', 'status-line')['manaMax']).toBe('40');
    expect(expectType('[H=100|M=50|E=200]:', 'status-line')).toMatchObject({
      hp: '100',
      manaType: 'M',
      mana: '50'
    });
    expect(expectType('[HP=100 MA=50 XP=200]', 'status-line')['mana']).toBe('50');
    expect(expectType('[HP=120/120 : Need 500 XP]:', 'status-line')['hpMax']).toBe('120');
  });

  it('still reads the resting flag on either side', () => {
    expect(expectType('[HP=34 (Resting) ]:', 'status-line')['stateA']).toBe('Resting');
  });
});

/*
 * `sys go`'s three refusals (`SysCommand.cs` `GotoCommand`), each off
 * orohost's wire: a bad room (`logs/2026-08-30_20-57-36_main.log:757`), a
 * malformed one (`2026-08-27_23-45-31_main.log:429`) and a mudop on a live
 * realm (`2026-09-19_00-44-05_vaelor2.log:591`, glued to the prompt).
 */
describe('a sysop command the realm refuses', () => {
  it('reads all three of the teleport’s refusals', () => {
    for (const text of [
      'Map and/or Room not found',
      'Incorrect syntax',
      'Command not allowed in live realm.'
    ]) {
      expectType(text, 'sys-refused');
    }
    const tails = new Classifier(NAMES).classify(
      line('[HP=33/MA=22]:Command not allowed in live realm.')
    ).tails;
    expect(tails?.map((tail) => tail.type)).toEqual(['sys-refused']);
  });

  it('does not read the sentence quoted, or a sibling that is not the teleport’s', () => {
    // Positive control: the bare sentence is read.
    expectType('Map and/or Room not found', 'sys-refused');
    for (const text of [
      'Soul says "Map and/or Room not found"',
      'Incorrect syntax or player not found'
    ]) {
      expect(classify(text).type, text).not.toBe('sys-refused');
    }
  });

  /* Stock MajorMUD, OCI `logs/2026-11-25_00-18-38_yang.log:13216`, after `sys go s`. */
  it('reads the teleport refused for an attack still on, and not the sentence quoted', () => {
    const text = 'You may not be in autocombat when you do that.';
    expectType(text, 'autocombat-refused');
    expect(classify(`Yang says "${text}"`).type).not.toBe('autocombat-refused');
  });
});

describe('a table heading is not a room', () => {
  it('refuses the heading over a shop’s stock, captured live', () => {
    expect(looksLikeRoomName('Item                          Quantity    Price')).toBe(false);
    expect(classify('Item                          Quantity    Price').type).not.toBe('room-name');
    expect(looksLikeRoomName('Newhaven, Spell Shop')).toBe(true);
    // Four real rooms carry one doubled space; a heading carries two.
    expect(looksLikeRoomName('Crumbling  Catacombs, West Stairwell')).toBe(true);
  });
});

/*
 * One framed line, two facts.
 *
 * `LineTokenizer` frames on the status line's `ESC[79D ESC[K` repaint, and the
 * server does not always emit one between the prompt it painted and the
 * sentence it then says. `You withdrew 20000 copper farthings.` arrives glued
 * to the prompt; `You deposit 20000 copper farthings.` gets a repaint and a
 * line of its own. Measured over the 218 posted captures and every recorded
 * session: 8,608 of 125,306 status lines carry a tail.
 */
describe('a prompt may carry a tail', () => {
  const classify = (text: string) =>
    new Classifier().classify({
      seq: 1,
      at: 1_700_000_000_000,
      text,
      plain: text,
      terminator: 'newline'
    });

  it('leaves a bare prompt alone', () => {
    const { block, tails } = classify('[HP=334/KAI=27]:');
    expect(block.type).toBe('status-line');
    expect(tails).toBeUndefined();
  });

  it('reads the prompt and the sentence after it', () => {
    const { block, tails } = classify('[HP=334/KAI=27]:You withdrew 20000 copper farthings.');
    expect(block.type).toBe('status-line');
    expect(block.groups['hp']).toBe('334');
    expect(tails?.map((t) => t.type)).toEqual(['user-withdraws']);
    expect(tails?.[0]?.groups['amount']).toBe('20000');
  });

  /*
   * The commonest tail by far is this client's own command coming back — 3,064
   * of the 3,159 tails on its own wire. It was invisible before, because
   * `status-line` claimed the whole line.
   */
  it('recognises an echo that arrived after the prompt', () => {
    const classifier = new Classifier();
    classifier.observeCommand('deposit 30000');
    const { tails } = classifier.classify({
      seq: 1,
      at: 1_700_000_000_000,
      text: '[HP=334/KAI=27]:deposit 30000',
      plain: '[HP=334/KAI=27]:deposit 30000',
      terminator: 'newline'
    });
    expect(tails?.map((t) => t.type)).toEqual(['command-echo']);
  });

  /*
   * Health goes below zero on the way down, and the pattern refused it for
   * three phases: 126 such prompts across the corpus and every recorded
   * session, every one unread, freezing the health readout at the last
   * positive figure for exactly the run of lines somebody is watching it
   * hardest. It cost the corpus's one death its sentence too — a prompt that
   * does not match has no tail to peel.
   */
  it('reads a prompt whose health has gone below zero, and its tail', () => {
    const { block, tails } = classify('[HP=-25/MA=26]:You have been killed!');
    expect(block.type).toBe('status-line');
    expect(block.groups['hp']).toBe('-25');
    expect(block.groups['mana']).toBe('26');
    expect(tails?.map((t) => t.type)).toEqual(['user-dies']);
  });

  /*
   * A prompt's tail can be another prompt, and the two carry different health.
   * `[HP=191]:[HP=188]:You surprise smash Rend for 86 damage!` is in the
   * corpus; peeling once would keep the stale bar and lose the blow.
   */
  it('peels a prompt whose tail is another prompt', () => {
    const { block, tails } = classify('[HP=191]:[HP=188]:Rend just left to the south.');
    expect(block.groups['hp']).toBe('191');
    expect(tails?.map((t) => t.type)).toEqual(['status-line', 'player-leaves-room']);
    expect(tails?.[0]?.groups['hp']).toBe('188');
  });

  /*
   * Verbatim, leading whitespace and all: a rule that tolerates indentation
   * says `^\\s*` already, and trimming here would let an anchored rule match
   * text that was not at the start of anything.
   */
  it('keeps the tail exactly as the server sent it', () => {
    expect(tailAfterPrompt('[HP=334/KAI=27]:   Current Adventurers')).toBe(
      '   Current Adventurers'
    );
    expect(tailAfterPrompt('[HP=334/KAI=27]:   ')).toBeNull();
    expect(tailAfterPrompt('You withdrew 20000 copper farthings.')).toBeNull();
  });
});

/*
 * A search's answer wears a look's sentence.
 *
 * `You notice … here.` is printed for both and nothing in the line separates
 * them, so the classifier tells them apart from the command each answers —
 * which matters because what a search turns up stays concealed and its coins
 * refuse a bare `get`. Measured on the live realm 2026-09-02.
 */
/*
 * The server folds a long sentence at a word boundary with a real CRLF, so a
 * floor listing or an occupant list long enough to wrap arrives in pieces of
 * which only the first announces itself (todo 03, 2026-09-12: 65 of 72 live
 * `You notice` lines, 123 + 143 in the corpus). A `wraps: 'record'` batch
 * joins the pieces and closes on the sentence's own terminator — before
 * `Obvious exits:` completes the room it belongs to.
 */
describe('a room sentence the server wrapped', () => {
  const run = (lines: string[]) => {
    const classifier = new Classifier(NAMES);
    return lines.map((plain) => classifier.classify(line(plain)));
  };

  it('joins a two-line floor listing and hands it on where the second line ends it', () => {
    const [name, prose, head, tail] = run([
      'Dank Chamber',
      '    Water drips somewhere in the dark.',
      'You notice 197 gold crowns, 614 silver nobles, 74 copper farthings,',
      'skin-covered book, holy writ here.'
    ]);
    expect(name?.block.type).toBe('room-name');
    expect(prose?.block.type).toBe('room-description');
    // Neither piece is scenery, and neither is read alone.
    expect(head?.block.type).toBe('unknown');
    expect(head?.batch).toBeUndefined();
    expect(tail?.block.type).toBe('unknown');
    expect(tail?.batch?.type).toBe('room-items');
    expect(tail?.batch?.groups['items']).toBe(
      '197 gold crowns, 614 silver nobles, 74 copper farthings, skin-covered book, holy writ'
    );
  });

  /* Verbatim from the corpus (captures/039, 082): the fold lands inside a name. */
  it('mends a name the fold cut in half, across three lines', () => {
    const results = run([
      'Also here: tall orc warlord, nasty orc captain, nasty orc lieutenant, orc',
      'warrior, orc fanatic, angry ogre gladiator, fierce orc fanatic, ogre',
      'gladiator.'
    ]);
    expect(results.slice(0, 2).every((r) => r.batch === undefined)).toBe(true);
    expect(results[2]?.batch?.type).toBe('room-also-here');
    expect(results[2]?.batch?.groups['who']).toBe(
      'tall orc warlord, nasty orc captain, nasty orc lieutenant, orc warrior, orc fanatic, angry ogre gladiator, fierce orc fanatic, ogre gladiator'
    );
  });

  /* The optional period let this read as a whole listing ending in `tall orc`. */
  it('no longer reads a wrapped first line as a complete occupant list', () => {
    expect(classify('Also here: young girl, orc rogue, nasty orc rogue, tall orc').type).toBe(
      'unknown'
    );
    expect(expectType('Also here: young girl, tall orc warlord.', 'room-also-here')['who']).toBe(
      'young girl, tall orc warlord'
    );
  });

  /* Festus's wire, 2026-11-03: Blackwood Forest, Webbed Lair folds after its seventh exit. */
  it('joins an exit list the server folded after a comma', () => {
    const [head, tail, prompt] = run([
      'Obvious exits: north, south, east, west, northeast, northwest, southeast,',
      'southwest',
      '[HP=633/633,MA=141/155]:'
    ]);
    expect(head?.block.type).toBe('unknown');
    expect(head?.batch).toBeUndefined();
    expect(tail?.batch?.type).toBe('room-exits');
    expect(tail?.batch?.groups['exits']).toBe(
      'north, south, east, west, northeast, northwest, southeast, southwest'
    );
    expect(prompt?.batch).toBeUndefined();
  });

  it('reads a whole exit list on its own line, trailing marks and all', () => {
    const [only] = run(['Obvious exits: north, south, east, west{P0}{A0}{L12}']);
    expect(only?.block.type).toBe('room-exits');
    expect(only?.block.groups['exits']).toBe('north, south, east, west');
    expect(only?.batch).toBeUndefined();
  });

  it('opens no record for a sentence that is whole on its own line', () => {
    const [only] = run(['You notice 3 gold crowns, 8 silver nobles here.']);
    expect(only?.block.type).toBe('room-items');
    expect(only?.batch).toBeUndefined();
  });

  /* A line the table reads is one the record cannot continue through. */
  it('drops an unterminated record when the table claims the next line, reading that line as itself', () => {
    const [, exits, prompt] = run([
      'You notice 197 gold crowns, 614 silver nobles,',
      'Obvious exits: north, south',
      '[HP=100]:'
    ]);
    expect(exits?.block.type).toBe('room-exits');
    expect(exits?.batch).toBeUndefined();
    expect(prompt?.batch).toBeUndefined();
  });

  it('is the same retype for a wrapped listing that answers a search', () => {
    const classifier = new Classifier(NAMES);
    classifier.observeCommand('search');
    classifier.classify(line('You notice 4 copper farthings, scroll of minor healing,'));
    const { batch } = classifier.classify(line('rusty key here.'));
    expect(batch?.type).toBe('room-hidden-items');
    expect(batch?.groups['items']).toBe('4 copper farthings, scroll of minor healing, rusty key');
  });

  it("never reads the rest of a description's sentence as a room", () => {
    // Issue 36, the reporter's wire: Arlysia, City Entrance (17/2295) on MajorMUD 1.11p.
    const classifier = new Classifier(NAMES);
    const types = [
      'Arlysia, City Entrance',
      '    The western entrance to Arlysia has light, but steady traffic as people',
      'is the local market and several small shops. To the north and south of you is',
      'Seaside Way. ',
      'Obvious exits: north, south, east, west',
      'Seaside Way'
    ].map((text) => classifier.classify(line(text)).block.type);
    expect(types).toEqual([
      'room-name',
      'room-description',
      'room-description',
      'room-description',
      'room-exits',
      'room-name'
    ]);
  });
});

/*
 * An emote is the server's action table, fitted whole (`src/shared/actions.ts`),
 * and it is conversation: `You giggle loudly!` was read as nothing, suspected
 * of being an effect, and cost a stat sheet (live, 2026-09-12).
 */
describe('an emote', () => {
  const book = ActionBook.fromRows(
    parseActionsCsv(
      [
        'action,single_to_user,single_to_room,user_to_user,user_to_other_user,user_to_room',
        'giggle,You giggle loudly!,%s giggles loudly!,You giggle at %s!,%s giggles loudly at you!,%s giggles loudly at %s!'
      ].join('\n')
    )
  );
  const classifier = new Classifier(NAMES, undefined, undefined, (text) => book.match(text));
  const read = (plain: string) => classifier.classify(line(plain)).block;

  it('reads this character’s own, with no player named', () => {
    const block = read('You giggle loudly!');
    expect(block.type).toBe('conversation-action');
    expect(block.domain).toBe('conversation');
    expect(block.groups).toEqual({ action: 'giggle', message: 'giggle loudly!' });
  });

  it('reads another’s, naming the actor and what it was aimed at', () => {
    expect(read('Soul giggles loudly at Yang!').groups).toEqual({
      action: 'giggle',
      player: 'Soul',
      target: 'Yang',
      message: 'giggles loudly at Yang!'
    });
    expect(read('Soul giggles loudly at you!').groups).toEqual({
      action: 'giggle',
      player: 'Soul',
      message: 'giggles loudly at you!'
    });
  });

  /*
   * The three miss frames are `<who> <verb> at <whom>!`, which an aimed emote
   * is: each of these was a swing before the table was asked, and the middle
   * one put `Soul` forward as an attacker.
   */
  it('outranks the miss frames an aimed emote fits', () => {
    expect(read('You giggle at Soul!')).toMatchObject({
      type: 'conversation-action',
      groups: { action: 'giggle', target: 'Soul' }
    });
    expect(read('Soul giggles loudly at you!')).toMatchObject({
      type: 'conversation-action',
      groups: { player: 'Soul' }
    });
    expect(read('Soul giggles loudly at Yang!')).toMatchObject({
      type: 'conversation-action',
      groups: { player: 'Soul', target: 'Yang' }
    });
    // A swing that fits no template is still a swing.
    expect(read('Soul swings at Yang!').type).toBe('player-misses');
  });

  it('leaves a line the table does not hold as the frames read it', () => {
    expect(read('You giggle loudly').type).toBe('unknown');
    expect(read('You feel safe from evil!').type).toBe('spell-onset');
  });
});

/**
 * How the line ended reaches the block.
 *
 * `LoginAutomator` is the reader, and it is the only one: a script row that
 * sends the account may answer a prompt and must not answer a notice, and on a
 * BBS whose prompts this client has never met both arrive as `unknown` with
 * nothing else to tell them apart. A regression here is silent in both
 * directions — `newline` where the server flushed stops an unknown realm
 * answering its login, `flush` where it did not removes the gate — so the
 * producer is asserted as well as the consumer.
 */
describe('the terminator reaches the block', () => {
  function framed(plain: string, terminator: StreamLine['terminator']) {
    setSeq(seq + 1);
    return new Classifier(NAMES).classify({
      seq,
      at: 1_700_000_000_000 + seq,
      text: plain,
      plain,
      terminator
    });
  }

  it('carries what the tokenizer framed, whichever it was', () => {
    // The login prompt: no newline, released by the idle flush.
    expect(framed('Please enter your password:', 'flush').block.terminator).toBe('flush');
    expect(framed('Please enter your password:', 'newline').block.terminator).toBe('newline');
    // The status line's own repaint, which is how this stream frames at all.
    expect(framed('[HP=33/33]:', 'repaint').block.terminator).toBe('repaint');
  });

  it('carries it for a line no rule claimed', () => {
    // The case the gate turns on: an unrecognised BBS's prompt is `unknown`.
    const block = framed('Login ID: ', 'flush').block;
    expect(block.type).toBe('unknown');
    expect(block.terminator).toBe('flush');
  });

  /*
   * A batch is several lines and only the last one has a terminator to carry,
   * so it takes the terminator of the line that *closed* it — here the status
   * line the server moved on with.
   */
  it('gives a batch the terminator of the line that closed it', () => {
    const classifier = new Classifier(NAMES);
    const feed = (plain: string, terminator: StreamLine['terminator']) => {
      setSeq(seq + 1);
      return classifier.classify({
        seq,
        at: 1_700_000_000_000 + seq,
        text: plain,
        plain,
        terminator
      });
    };
    feed('You are carrying a rope and grapple, 6 torch.', 'newline');
    feed('You have no keys.', 'newline');
    const closed = feed('[HP=33/33]:', 'flush');
    expect(closed.batch?.type).toBe('user-inventory');
    expect(closed.batch?.terminator).toBe('flush');
  });
});

/*
 * Todo 826: players moving up and down, monsters leaving, and a room's own
 * prose never read as either. Each line is quoted from where it was seen.
 */
describe('arrivals and departures', () => {
  it('reads a player going up or down', () => {
    // captures/006:40 and captures/113:5.
    expect(expectType('FourQueTwo just left upwards.', 'player-leaves-room')['player']).toBe(
      'FourQueTwo'
    );
    expect(
      expectType('Alathar walks into the room from below.', 'player-arrives-room')
    ).toMatchObject({ player: 'Alathar', vertical: 'below' });
    // captures/001:2396: leaving the realm is not leaving the room.
    expectType('Electra just left the Realm.', 'player-exits');
  });

  it('reads a player entering the realm where they stand', () => {
    // The user's log, 2026-10-29: read as a monster, it put Brakkle in the room twice.
    expect(
      expectType('Brakkle walks into the room from nowhere.', 'player-arrives-room')['player']
    ).toBe('Brakkle');
  });

  it('reads a monster leaving, named or not, with or without an article', () => {
    // The wire, 2026-09-21_15-27-56_soul.log:1013, and captures/005:833.
    expect(
      expectType('big elite guardsman just left to the west.', 'mob-leaves-room')
    ).toMatchObject({ mob: 'big elite guardsman', direction: 'west' });
    expectType('angry warlock bandit just left to the south.', 'mob-leaves-room');
    // captures/155:14: one lowercase word is a monster, not a player.
    expectType('guardsman just left to the west.', 'mob-leaves-room');
    // The realm's own departure verbs, on the wire (festus logs, 2026-09-18 and 09-21).
    expectType('A giant crab scurries off to the north.', 'mob-leaves-room');
    expectType('The large wild dog lopes out to the west!', 'mob-leaves-room');
  });

  it("reads the server's default departure and a way up or down", () => {
    // Source only (`Mob.GetMobExitMessage`, `Exit.GetExitName`): no capture has these yet.
    expectType('dark priest exits the room to the east.', 'mob-leaves-room');
    expectType('A large lashworm crawls off to the above!', 'mob-leaves-room');
    expectType('giant crab just left to the below.', 'mob-leaves-room');
  });

  it('reads a lowercase one-word arrival as a monster', () => {
    // captures/002:548.
    expectType('shade walks into the room from the north.', 'mob-arrives-room');
  });

  it("never reads a room's description as somebody leaving", () => {
    // captures/005:287-293: the room's prose ends `leads out to the east.`
    const classifier = new Classifier(NAMES);
    const types = [
      'Mossy Cave, Waterfall',
      '    The dark brown walls of this naturally-formed cave are covered with a pale',
      'down the side of the hole, following the waterfall into the darkness, and a',
      'smooth tunnel leads out to the east.'
    ].map((text) => classifier.classify(line(text)).block.type);
    expect(types).toEqual([
      'room-name',
      'room-description',
      'room-description',
      'room-description'
    ]);
  });
});

/* Todo 830: a realm's renamed coins, read back to the stock ones where the server names them. */
describe('renamed coins', () => {
  const reader = coinReader({ runic: 'dime bag' });
  const read = (plain: string) =>
    new Classifier(
      NAMES,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      () => reader
    ).classify(line(plain)).block;

  it("reads a pickup of the realm's coin as the stock one", () => {
    expect(read('You picked up 3 dime bags')).toMatchObject({
      type: 'user-gets-coins',
      groups: { count: '3', coin: 'runic coins' }
    });
  });

  it('leaves a coin named in speech as it was said', () => {
    expect(read('Soul says "selling 3 dime bags"').groups['message']).toBe('selling 3 dime bags');
  });

  // The stock phrases the reader writes are the ones the coin rules read.
  it.each(DENOMINATIONS)('reads every stock %s phrase', (coin) => {
    expect(parseCoinEntry(`2 ${STOCK_COIN[coin]}s`)).toEqual({ denomination: coin, count: 2 });
    expect(classify(`You picked up 2 ${STOCK_COIN[coin]}s`).type).toBe('user-gets-coins');
  });
});

/**
 * Classifier: listings and sheets: shops, parties, gangs, looks, experience, abilities, stats, the spellbook and the floor.
 * Helpers and hooks: `Classifier.harness.ts`.
 */
import { describe, expect, it } from 'vitest';
import { Classifier } from '../Classifier';
import { ABIL, NAMES, STAT_ALL, classify, expectType, line } from './Classifier.harness';

/*
 * A batch ends on a status line or not at all — `maxLines` is a backstop, not a
 * terminator. That is easy to forget when writing a *fixture*, and forgetting
 * it is silent: the second listing is not mis-parsed, it simply never exists,
 * and whatever reads it shows an empty card.
 *
 * It cost a smoke run: a wrapped inventory was added in front of the `who`
 * listing with nothing between them, the inventory batch swallowed
 * `Current Adventurers` and the four rows under it, and five assertions about
 * the Realm card failed in a place that had nothing to do with the change.
 */
describe('two listings in a row', () => {
  const feed = (lines: string[]) => {
    const classifier = new Classifier();
    const batches: string[] = [];
    let seq = 0;
    for (const text of lines) {
      seq += 1;
      const { batch } = classifier.classify({
        seq,
        at: seq,
        text,
        plain: text,
        terminator: 'newline'
      });
      if (batch) batches.push(batch.type);
    }
    return batches;
  };

  const INVENTORY = [
    'You are carrying padded helm (Head), padded vest (Torso), padded gloves',
    '(Hands), padded pants (Legs), quarterstaff (Weapon Hand)',
    'You have no keys.',
    'Wealth: 0 copper farthings',
    'Encumbrance: 500/3360 - None [14%]'
  ];
  const WHO = [
    '         Current Adventurers',
    '         ===================',
    '         Rayzor                -  Apprentice S',
    '         Outlaw   Grimjaw     -  Cutpurse',
    '[HP=98/MA=50]:'
  ];

  it('frames both when a status line closes the first', () => {
    expect(feed([...INVENTORY, '[HP=98/MA=50]:', ...WHO])).toEqual(['user-inventory', 'who-list']);
  });

  // `i` ends at its own load line, which is printed last (`BatchRule.last`).
  it('frames both when the first ends at its own last line', () => {
    expect(feed([...INVENTORY, ...WHO])).toEqual(['user-inventory', 'who-list']);
  });

  /*
   * Recorded rather than fixed. The server does not send two listings back to
   * back, and inventing a second terminator would mean guessing which lines
   * belong to which. What is worth pinning is the *shape of the failure*: the
   * first block wins and the second is not merely wrong but absent.
   */
  it('loses the second when nothing closes the first', () => {
    expect(feed([...WHO.slice(0, -1), ...INVENTORY, '[HP=98/MA=50]:'])).toEqual(['who-list']);
  });

  /*
   * A `who` is the one listing whose length is the realm's population rather
   * than the pattern's, and it shipped capped at sixty lines beside the rule.
   * A realm with more adventurers than that truncated its own roster: the rows
   * past the cut were dropped, the roster was replaced by the short version —
   * a listing is authoritative — and the rows after it were fed back through
   * the classifier one at a time. The reported symptom was a `who` on screen
   * with the client calling somebody on it offline.
   */
  it('reads a listing longer than the cap it used to carry', () => {
    const crowd = Array.from(
      { length: 120 },
      (_, at) => `         Player${at.toString().padStart(3, '0')}          -  Apprentice`
    );
    const classifier = new Classifier();
    let batch;
    let seq = 0;
    for (const text of ['         Current Adventurers', ...crowd, '[HP=98/MA=50]:']) {
      seq += 1;
      const out = classifier.classify({ seq, at: seq, text, plain: text, terminator: 'newline' });
      if (out.batch) batch = out.batch;
    }
    expect(batch?.type).toBe('who-list');
    expect(batch?.rows).toHaveLength(120);
  });

  /*
   * And what makes that cap safe to raise: the status line is the terminator,
   * and two MajorMUD realms in the corpus print it lower-cased (`[hp=`,
   * captures/076, 43 times). Matched case-insensitively *only here* — what a
   * status line means is still `STATUS_LINE`'s to say.
   */
  it('closes a listing on a lower-cased prompt', () => {
    expect(feed([...WHO.slice(0, 4), '[hp=98/MA=50]:', ...INVENTORY, '[HP=98/MA=50]:'])).toEqual([
      'who-list',
      'user-inventory'
    ]);
  });

  /*
   * `pro` is one listing from `Player ID:` to the prompt (Paradigm, live
   * 2026-09-12; `ProfileCommand.cs` composes it the same way). Its rows are
   * read one at a time; what the batch says is that the sentence Paradigm
   * closes the settings with — shaped exactly like an effect landing — is
   * inside a listing while it is collected, which is what the tracker refuses
   * a candidate on.
   */
  it('collects the profile as one listing, its last sentence inside it', () => {
    const classifier = new Classifier();
    const open: boolean[] = [];
    let batch;
    let seq = 0;
    for (const text of [
      'Player ID:           187',
      'Location:            9,719',
      'Statusline:          [HP=%h/%H,MA=%m/%M]:',
      'Recover Password:    Off',
      'You do not have a suicide password set.',
      'Recent Deaths:',
      '9/9/2026 9:55 PM - Festus - 1/2372',
      '[HP=98/MA=50]:'
    ]) {
      seq += 1;
      const out = classifier.classify({ seq, at: seq, text, plain: text, terminator: 'newline' });
      open.push(classifier.batchType !== null);
      if (out.batch) batch = out.batch;
    }
    // Collecting from the header through the tail; the prompt closes it.
    expect(open).toEqual([true, true, true, true, true, true, true, false]);
    expect(batch?.type).toBe('user-profile');
    expect(batch?.groups).toEqual({ map: '9', room: '719' });
  });

  // The row as Paradigm printed it under `pro` (2026-09-12); `death` prints the same rows.
  it('reads a Recent Deaths row, and the none that stands for no rows', () => {
    expect(expectType('9/9/2026 9:55 PM - Festus - 1/2372', 'user-recent-death')).toMatchObject({
      month: '9',
      day: '9',
      year: '2026',
      hour: '9',
      minute: '55',
      half: 'PM',
      killer: 'Festus',
      map: '1',
      room: '2372'
    });
    expect(expectType('None! :)', 'user-recent-death')['room']).toBeUndefined();
  });
});

/*
 * `list`, in a shop. Captured verbatim from the live realm:
 *
 *     [HP=34]:list
 *     The following items are for sale here:
 *
 *     Item                          Quantity    Price
 *     ------------------------------------------------------
 *     quarterstaff                  31           Free
 *     club                          26           Free (You can't use)
 */
describe('a shop listing', () => {
  const listing = [
    'The following items are for sale here:',
    '',
    'Item                          Quantity    Price',
    '------------------------------------------------------',
    'quarterstaff                  31           Free',
    'club                          26           Free (You can’t use)',
    'iron ration                   12           25',
    '[HP=34]: '
  ];

  const read = () => {
    const classifier = new Classifier();
    let batch;
    for (const text of listing) {
      const result = classifier.classify(line(text));
      if (result.batch) batch = result.batch;
    }
    return batch;
  };

  it('reads a row per item on sale', () => {
    const batch = read();
    expect(batch?.type).toBe('shop-list');
    expect(batch?.rows.map((row) => row['item'])).toEqual(['quarterstaff', 'club', 'iron ration']);
  });

  /*
   * The heading and the rule of dashes are excluded by the qualifier itself
   * rather than by hand: "Quantity" is not a number, and a row of dashes has no
   * columns at all.
   */
  it('does not read its own heading as an item', () => {
    expect(read()?.rows.some((row) => row['item'] === 'Item')).toBe(false);
    expect(read()?.rows.some((row) => String(row['item']).startsWith('---'))).toBe(false);
  });

  /* `Free` is what this realm prints, and reading it as zero invents a figure. */
  it('keeps a price the realm states in words', () => {
    const rows = read()?.rows ?? [];
    expect(rows[0]).toMatchObject({ item: 'quarterstaff', quantity: '31', price: 'Free' });
    expect(rows[2]).toMatchObject({ item: 'iron ration', quantity: '12', price: '25' });
  });

  /* A class restriction is an annotation on the row, not part of the name. */
  it('keeps the restriction apart from the item it applies to', () => {
    const club = read()?.rows.find((row) => row['item'] === 'club');
    expect(club?.['note']).toMatch(/can.t use/);
  });
});

describe('buying and selling', () => {
  it('reads what was bought and what it cost', () => {
    const g = expectType('You just bought quarterstaff for 0 copper farthings.', 'user-buys');
    expect(g).toMatchObject({ item: 'quarterstaff', price: '0 copper farthings' });
  });

  /* majormud, 2026-11-02: a price in two coins went unread and Supplies gave up on the lamp. */
  it('reads a purchase whose price is a list of coins', () => {
    const g = expectType(
      'You just bought brass lamp for 4 gold crowns, 2 silver nobles.',
      'user-buys'
    );
    expect(g).toMatchObject({ item: 'brass lamp', price: '4 gold crowns, 2 silver nobles' });
  });

  it('reads what was sold, which mirrors it', () => {
    const g = expectType('You sold quarterstaff for 0 copper farthings.', 'user-sells');
    expect(g).toMatchObject({ item: 'quarterstaff', price: '0' });
  });

  /* orohost, logs/2026-10-04_20-37-18_soul:549: the staff went unread and the buy was never confirmed. */
  it('reads an item whose name has a hyphen, an apostrophe or a full stop', () => {
    expect(
      expectType('You just bought iron-capped staff for 78 copper farthings.', 'user-buys')
    ).toMatchObject({
      item: 'iron-capped staff',
      price: '78 copper farthings'
    });
    expect(expectType('You are now holding iron-capped staff.', 'user-equipped')).toMatchObject({
      item: 'iron-capped staff'
    });
    expect(expectType("You are now wearing thief's kit.", 'user-equipped')).toMatchObject({
      item: "thief's kit"
    });
    // Todo 33: the equip reply's second line, never an unread sentence.
    expect(expectType('This weapon feels heavy in your hands.', 'user-weapon-feel')['feel']).toBe(
      'heavy'
    );
    expect(
      expectType('You are extremely quick and deadly with this weapon.', 'user-weapon-feel')['feel']
    ).toBe('quick');
    expect(
      expectType('You have removed severed head of Goru-Nezar.', 'user-removed')
    ).toMatchObject({
      item: 'severed head of Goru-Nezar'
    });
    expect(
      expectType('You sold scroll of prot. from evil for 5 copper farthings.', 'user-sells')
    ).toMatchObject({
      item: 'scroll of prot. from evil'
    });
  });
});

describe('the cheap eight', () => {
  it('has the hide vocabulary, split exactly like sneaking', () => {
    expectType('Attempting to hide...', 'user-hide-initiate');
    expectType("Attempting to hide... You don't think you are hidden.", 'user-hide-failed');
    expectType('You may not hide while attacking or being attacked!', 'user-cant-hide');
  });

  it('reads coins picked up, which go to wealth and not the pack', () => {
    expect(expectType('You picked up 17 copper farthings', 'user-gets-coins')).toMatchObject({
      count: '17',
      coin: 'copper farthings'
    });
    expect(expectType('You picked up 1 silver noble', 'user-gets-coins')['coin']).toBe(
      'silver noble'
    );
  });

  /* `RecoverCommand.cs`; no capture yet (todo 39). */
  it('reads the end of a recover, emptied or not', () => {
    expect(expectType('You have recovered the corpse of Probe.', 'user-recovers-corpse')).toEqual({
      player: 'Probe'
    });
    expect(expectType('The corpse of Probe remains.', 'user-recovers-corpse')['player']).toBe(
      'Probe'
    );
  });

  /* `GiveCommand.cs`; no capture yet. */
  it('reads a give of what the pack does not hold', () => {
    expect(expectType("You don't have 4 silver nobles to give!", 'user-gives-nothing')).toEqual({
      what: '4 silver nobles'
    });
  });

  /* Festus's wire, 2026-11-19. */
  it('reads the start of a recover', () => {
    expect(
      expectType('You begin to pick through the corpse of Cretin...', 'user-picks-through-corpse')
    ).toEqual({ player: 'Cretin' });
  });

  it('reads the guild training a level, captured live', () => {
    expect(expectType('Welcome to level 2!', 'user-levels')['level']).toBe('2');
    expect(
      expectType('You hand over 0 copper farthings to train to the next level!', 'user-trains')[
        'price'
      ]
    ).toBe('0');
    expect(
      expectType('You have learned a new power way of the swan!', 'user-learns')
    ).toMatchObject({ kind: 'power', name: 'way of the swan' });
    expect(expectType('You gain 10 CPs', 'user-gains')).toMatchObject({ count: '10', what: 'CPs' });
    expect(expectType('You gain 0 additional lives.', 'user-gains')['what']).toBe(
      'additional lives'
    );
  });

  it('reads a scroll read in both spellings', () => {
    expect(expectType('You add minor healing to your spellbook!', 'user-reads-spell')['name']).toBe(
      'minor healing'
    );
    // MajorMUD's, from bearfather's wire.
    expect(
      expectType('You read scroll of cause harm and learn the spell harm.', 'user-reads-spell')[
        'name'
      ]
    ).toBe('harm');
  });

  it('reads an item refused for the round', () => {
    expectType('You have already used an item this round!', 'item-round-used');
  });

  it('reads coins landing on the floor', () => {
    expect(expectType('18 gold drop to the ground.', 'room-coins')).toMatchObject({
      count: '18',
      coin: 'gold'
    });
    expect(expectType('1 platinum drop to the ground.', 'room-coins')['coin']).toBe('platinum');
  });

  it('reads the room’s light, the search failure and the exit refusal', () => {
    expect(expectType('The room is barely visible', 'room-light')['light']).toBe('barely visible');
    expect(
      expectType("The room is very dark - you can't see anything", 'room-light')['light']
    ).toBe('very dark');
    expectType('Your search revealed nothing.', 'user-search-failed');
    /*
     * Both shapes of the success. The corpus has exactly one successful search
     * in it (`captures/005:187`) and it is the second: a bare adverb with no
     * `to the` in front of it, which the first pattern could never match — so
     * a walk searching for a hidden **down** exit had no way to learn it had
     * found one.
     */
    expectType('You found an exit to the south!', 'user-search-succeeded');
    expectType('You found an exit downwards!', 'user-search-succeeded');
    expectType('You may not go through this exit!', 'direction-failed');
  });

  it("reads Paradigm's treasure dig, off the user's wire (2026-11-08)", () => {
    expectType('You use your spade and dig up the ground, to find...', 'user-digs');
    // Two spaces on the wire between the article and the item.
    expect(expectType('You find a  treasure chest!', 'user-dig-finds')['item']).toBe(
      'treasure chest'
    );
    expectType(
      'You dig too deep, and the ground beneath you begins to collapse inward.',
      'user-dig-collapses'
    );
    expectType('You slowly climb up the rough stone wall, out of the pit.', 'user-climbs-out');
    expectType('You find yourself... elsewhere.', 'unknown');
  });

  /*
   * Measured live 2026-08-27 by teleporting to rooms of known light value:
   * −100 and −150 print `dimly lit`, −175 `barely visible`, −999 this. It
   * matched nothing for four phases, so the darkest ninety-five rooms in the
   * realm classified as `unknown` and the tracker went on reporting the room
   * the character had been in before.
   */
  it('reads the darkest phrase of the four', () => {
    expect(
      expectType("The room is pitch black - you can't see anything", 'room-light')['light']
    ).toBe('pitch black');
    expect(expectType('The room is dimly lit', 'room-light')['light']).toBe('dimly lit');
  });

  /*
   * The level gate seen from inside it. Its sibling `You may not go through
   * this exit!` has been read since phase 3; this one classified as `unknown`,
   * which leaves the pending move in the queue and mis-resolves the next room
   * the character genuinely does reach.
   */
  it('reads the gate a character has outgrown as a refusal', () => {
    expectType('You have progressed too far to go through this exit!', 'direction-failed');
  });

  it('reads the refusal that names what is not here', () => {
    expect(expectType("You don't see soul here.", 'target-missing')['target']).toBe('soul');
  });

  /*
   * The command the server threw away before it looked at it — todo 02. 23
   * lines across five captures, and the reported transcript. It is not a
   * failed move: `ActionFigure.CheckConfusion` runs at the top of
   * `Player.HandleCommand` and returns, so nothing that was sent ran.
   */
  it('reads a command confusion threw away', () => {
    expectType('You fumble in confusion!', 'command-fumbled');
  });

  /*
   * And only that spelling. The server takes the line from the spell's own
   * `ConfuseMsg` ability, so the sentence is realm data and a frame cannot be
   * generalised from a message table; what the corpus has is what is claimed.
   */
  it('claims no other wording for it', () => {
    expectType('You fumble about in confusion!', 'unknown');
    expectType('Rend fumbles in confusion!', 'unknown');
  });

  it('reads the server walking a follower after its leader, captured live', () => {
    expect(
      expectType(' -- Following your Party leader north --', 'party-follows')['direction']
    ).toBe('north');
  });

  /*
   * The two invitations are opposite facts under one block type, and the name
   * of the capture is the only thing that separates them: `player` is somebody
   * this character invited, `leader` is somebody who invited this character.
   */
  it('reads an invitation from either side, captured live', () => {
    expect(expectType('You have invited Soul to follow you.', 'party-invited')['player']).toBe(
      'Soul'
    );
    const incoming = expectType('Soul has invited you to follow him.', 'party-invited');
    expect(incoming['leader']).toBe('Soul');
    expect(incoming['player']).toBeUndefined();
  });

  // `uninvite soul`, captured live: the offer withdrawn before it was accepted.
  it('reads an invitation withdrawn, captured live', () => {
    const removed = expectType('Soul has been removed from your followers.', 'party-left');
    expect(removed['player']).toBe('Soul');
    // Marked, so a member left behind is told from the leader's own uninvite (`PartyWait`).
    expect(removed['removed']).toBeDefined();
    expect(expectType('Soul is no longer following you.', 'party-left')['removed']).toBeUndefined();
  });

  // Rayzor's screen as the realm dropped Brakkle, live (OCI, 2026-10-31): the party is gone.
  it('reads the party disbanded, naming nobody', () => {
    const disbanded = expectType('Your party has been disbanded.', 'party-left');
    expect(disbanded['disbanded']).toBeDefined();
    expect(disbanded['player']).toBeUndefined();
    expect(disbanded['leader']).toBeUndefined();
  });

  it('reads this character’s own rank change, captured live', () => {
    expect(
      expectType('You have moved to the back ranks of your group.', 'party-rank-changed')['rank']
    ).toBe('back');
  });

  // The `st` sheet in a party (themajorbbs, 2026-12-23). Nothing moved, so it is not a change.
  it('reads the rank the sheet states', () => {
    const rank = (word: string): string | undefined =>
      expectType(`You are in the ${word} rank of your group.`, 'party-rank-stated')['rank'];
    expect(rank('front')).toBe('front');
    expect(rank('back')).toBe('back');
  });

  it('reads the realm’s conscience, and somebody looking, both captured live', () => {
    expectType(
      'You are overcome with a feeling of guilt and break off your attack.',
      'attack-warned'
    );
    expectType('To do this action, you must turn off your evil warnings.', 'attack-warned');
    expect(expectType('Yang is looking around the room.', 'player-looks')).toMatchObject({
      player: 'Yang',
      at: 'around the room'
    });
    expect(expectType('RedruM is looking at you.', 'player-looks')['at']).toBe('at you');
  });

  it('reads the evil-warnings toggle both ways, captured live', () => {
    expect(
      expectType('You will no longer be stopped from performing evil actions.', 'user-warnings')[
        'state'
      ]
    ).toContain('no longer');
    expect(
      expectType(
        'You will now be warned and stopped from doing most evil actions.',
        'user-warnings'
      )['state']
    ).toContain('now be warned');
  });

  it('reads the refusal to ready what is already in hand, captured live', () => {
    expect(
      expectType('You do not have quarterstaff left unequipped.', 'user-equipped-failed')['item']
    ).toBe('quarterstaff');
    expect(expectType('You are already wearing padded helm!', 'user-equipped-failed')['item']).toBe(
      'padded helm'
    );
  });

  // rayzor, 2026-10-09: `light brass lamp` with a torch readied.
  it('reads the refusal to light over a readied light, captured live', () => {
    expectType('You already have something lit!', 'light-refused');
  });

  it('reads the two refusals the stealth probe captured live', () => {
    expectType('That is not a door or a gate!', 'open-failed');
    expect(expectType('The door is locked.', 'open-failed')).toMatchObject({
      barrier: 'door',
      reason: 'locked'
    });
    expectType('You cannot LIST if you are not in a shop!', 'user-list-failed');
  });

  it('reads doors and tracks', () => {
    expect(expectType('The door is now open.', 'door-changed')['state']).toBe('open');
    // Past tense, captured live: the same fact said after somebody else opened it.
    expect(expectType('The door was already open.', 'door-changed')['state']).toBe('open');
    expect(expectType('You successfully unlocked the door.', 'door-changed')['state2']).toBe(
      'unlocked'
    );
    // A door nobody here touched, from `Door.cs`: the timer and the far side
    // both compose it, and it is the one door sentence naming the direction.
    expect(expectType('The door to the northwest just closed.', 'door-swings')).toMatchObject({
      barrier: 'door',
      direction: 'northwest',
      state: 'closed'
    });
    expect(expectType('The gate to the south just opened.', 'door-swings')['state']).toBe('opened');
    // Somebody else's failed bash (captures/014).
    expect(
      expectType('You see Baby attempt to bash the gate to the east.', 'player-bashes-door')
    ).toMatchObject({ player: 'Baby', barrier: 'gate', direction: 'east' });
    expect(expectType('Rend went west from here.', 'user-tracks')).toMatchObject({
      player: 'Rend',
      direction: 'west'
    });
    expectType('Your tracking skills fail you this time.', 'user-tracks-failed');
    expectType('You are now resting.', 'user-rests');
    // MajorMUD's `confusion` and `song of dazzling` land with this (captures/001, 037, 092).
    expectType('You are confused!', 'user-confused');
  });
});

describe('the gang listing', () => {
  const feed = (lines: string[]) => {
    const c = new Classifier(NAMES);
    let batch;
    for (const text of lines) {
      const out = c.classify(line(text));
      if (out.batch) batch = out.batch;
    }
    return batch;
  };

  /*
   * Captured from the live realm, `bg` with no argument. The trailing space on
   * the second row is the server's — the rank field is padded and empty — and
   * it is kept here deliberately: it is the shape an unranked member arrives
   * in, and stripping it in the fixture would test a line the server does not
   * send.
   */
  const CAPTURED = [
    'Valor members (2)',
    'Vaelor                        28 Half-Ogre Mystic       - Online [Leader]',
    'Soul Guardian                 1 Human Warrior           - Online ',
    '[HP=334/KAI=27]:'
  ];

  it('reads the header the gang and its whole membership count', () => {
    const batch = feed(CAPTURED);
    expect(batch?.type).toBe('gang-roster');
    expect(batch?.groups).toMatchObject({ gang: 'Valor', count: '2' });
  });

  it('reads a level, a hyphenated race, a class and the leader mark', () => {
    const batch = feed(CAPTURED);
    expect(batch?.rows).toHaveLength(2);
    expect(batch?.rows[0]).toMatchObject({
      name: 'Vaelor',
      level: '28',
      who: 'Half-Ogre Mystic',
      online: 'Online',
      rank: 'Leader'
    });
  });

  // `Soul Guardian` is a first name and a surname in one 29-column field, the
  // same shape the party listing prints. Read as one word it would file two
  // people under one name.
  it('keeps a surname with its name, and leaves an unranked member unranked', () => {
    const batch = feed(CAPTURED);
    expect(batch?.rows[1]).toMatchObject({
      name: 'Soul',
      last: 'Guardian',
      level: '1',
      who: 'Human Warrior',
      online: 'Online'
    });
    expect(batch?.rows[1]?.['rank']).toBeUndefined();
  });

  /*
   * The offline half of the roster, which is the reason to read this listing
   * rather than `who`: the field keeps its column and is simply empty, so the
   * absence of `- Online` is the statement. Synthesised rather than captured —
   * no gang member has been offline during a capture — and marked as such.
   */
  it('reads an absent Online field as offline rather than as a broken row', () => {
    const batch = feed([
      'Valor members (2)',
      'Vaelor                        28 Half-Ogre Mystic       - Online [Leader]',
      'Offliner                      7 Human Warrior           ',
      '[HP=334/KAI=27]:'
    ]);
    expect(batch?.rows).toHaveLength(2);
    expect(batch?.rows[1]).toMatchObject({ name: 'Offliner', level: '7', who: 'Human Warrior' });
    expect(batch?.rows[1]?.['online']).toBeUndefined();
  });

  // `Gaunt One` is the one two-word race the realm ships, so the race/class
  // boundary cannot be found by counting words from either end.
  it('carries a two-word race through as part of the pair', () => {
    const batch = feed([
      'Valor members (1)',
      'Someone Else                  12 Gaunt One Druid                [Captain]',
      '[HP=334/KAI=27]:'
    ]);
    expect(batch?.rows[0]).toMatchObject({ who: 'Gaunt One Druid', rank: 'Captain' });
  });
});

describe('the MajorMUD party listing', () => {
  const feed = (lines: string[]) => {
    const c = new Classifier(NAMES);
    let batch;
    for (const text of lines) {
      const out = c.classify(line(text));
      if (out.batch) batch = out.batch;
    }
    return batch;
  };

  it('reads surnames, spaced percentages, kai and the middle rank', () => {
    const batch = feed([
      'The following people are in your travel party:',
      '  Slayer OfSouls                 (Gypsy)      [M: 81%] [H: 76%]   - Midrank',
      '  Daytona KingOfThePrudes        (Mystic)     [K:100%] [H:100%]   - Frontrank',
      '[HP=100]:'
    ]);
    expect(batch?.type).toBe('party-roster');
    expect(batch?.rows).toHaveLength(2);
    expect(batch?.rows[0]).toMatchObject({
      name: 'Slayer',
      last: 'OfSouls',
      class: 'Gypsy',
      mana: '81',
      health: '76',
      rank: 'Midrank'
    });
    expect(batch?.rows[1]).toMatchObject({ manaType: 'K', mana: '100' });
  });

  /*
   * The row that reads as having no rank is a folded one, every time.
   *
   * Nine rows across five captures end at the dash and all nine have their rank
   * on the next line; the shape was read as MajorMUD printing an empty rank,
   * which made the rank optional — and an optional rank closes the row at the
   * fold, losing the rank and leaving `Backrank` to swallow the member below.
   */
  it('rejoins a rank the server folded onto the next line', () => {
    const batch = feed([
      'The following people are in your travel party:',
      '  Azazyl Raines                  (Bard)       [M: 91%] [H: 43%] R -',
      'Backrank',
      '  Legolas GreanLeaf              (Mystic)     [K:100%] [H:100%] R -',
      'Frontrank',
      '[HP=267/KAI=30]:'
    ]);
    expect(batch?.rows).toHaveLength(2);
    expect(batch?.rows[0]).toMatchObject({ name: 'Azazyl', flag: 'R', rank: 'Backrank' });
    expect(batch?.rows[1]).toMatchObject({ name: 'Legolas', flag: 'R', rank: 'Frontrank' });
  });

  /*
   * The flag a resting member carries, glued to the bracket on GreaterMUD and
   * spaced off it elsewhere. Unmatched, the row qualified as nothing and a
   * party of two fell to one — which the tracker reads as no party at all.
   */
  it('reads the status flag between the health and the rank', () => {
    const batch = feed([
      'The following people are in your travel party:',
      '  Vaelor                        (Mystic)     [M:100%] [H:100%]  - Frontrank',
      '  Soul Guardian                 (Warrior)             [H:100%]R - Frontrank',
      '[HP=101/KAI=5]:'
    ]);
    expect(batch?.rows).toHaveLength(2);
    expect(batch?.rows[0]?.['flag']).toBeUndefined();
    expect(batch?.rows[1]).toMatchObject({ name: 'Soul', flag: 'R', rank: 'Frontrank' });
  });

  /*
   * The server pads each figure to three columns (`[M:{0,3}%]`), so a member
   * under 10% prints two spaces after the colon. Unread, the listing of two fell
   * to one row and the card went (Festus and Brackle, wire, 2026-10-14).
   */
  it('reads a figure under 10% the server pads with two spaces', () => {
    const batch = feed([
      'The following people are in your travel party:',
      '  Festus Ival                   (Paladin)    [M: 63%] [H:100%]R - Frontrank',
      '  Brackle                       (Mystic)     [M:  5%] [H: 90%]R - Frontrank',
      '  Rend                          (Warrior)             [H:  7%]  - Backrank',
      '  Daytona                       (Mystic)     [K:  2%] [H:100%]  - Midrank',
      '[HP=516/516,MA=62/98 (Resting)]:'
    ]);
    expect(batch?.type).toBe('party-roster');
    expect(batch?.rows.map((r) => r['name'])).toEqual(['Festus', 'Brackle', 'Rend', 'Daytona']);
    expect(batch?.rows[1]).toMatchObject({ mana: '5', health: '90' });
    expect(batch?.rows[2]).toMatchObject({ health: '7' });
    expect(batch?.rows[3]).toMatchObject({ manaType: 'K', mana: '2' });
  });

  // `P` on every member of a party mid-fight, twice in captures/039, with
  // nothing on the wire saying what it means. The letter is kept; the meaning
  // is not invented.
  it('keeps a flag it cannot name', () => {
    const batch = feed([
      'The following people are in your travel party:',
      '  Alucard Vampire                (Gypsy)      [M: 81%] [H:100%]P  - Frontrank',
      '  Ultralisk SevenHundred         (Witchunter)          [H: 78%]P  - Frontrank',
      '[HP=590/754,Need=16848293]:'
    ]);
    expect(batch?.rows.map((r) => r['flag'])).toEqual(['P', 'P']);
  });

  it('assembles a row a poster’s client folded into four lines', () => {
    const batch = feed([
      'The following people are in your travel party:',
      '        Brutus Nobleblood',
      '        (Warrior)',
      '        [H:100%]',
      '        - Frontrank',
      '        Daytona KingOfThePrudes',
      '        (Mystic)',
      '        [K:100%] [H:100%]',
      '        - Frontrank',
      '[HP=100]:'
    ]);
    expect(batch?.rows.map((r) => r['name'])).toEqual(['Brutus', 'Daytona']);
    expect(batch?.rows[1]).toMatchObject({ health: '100', mana: '100', rank: 'Frontrank' });
  });

  /*
   * `invite soul`, then `par` before the answer — captured live, 2026-08-28.
   * `[Invited]` stands where the health, the flag and the rank would be, and
   * the row matched nothing: the listing fell to one row, which the tracker
   * reads as no party, so the card vanished at the moment the player was
   * watching it for an answer.
   */
  it('reads the row of somebody invited who has not accepted', () => {
    const batch = feed([
      'The following people are in your travel party:',
      '  Vaelor                        (Mystic)     [M:100%] [H:100%]  - Frontrank',
      '  Soul Guardian                 (Warrior)    [Invited]',
      '[HP=101/KAI=5]:'
    ]);
    expect(batch?.rows).toHaveLength(2);
    expect(batch?.rows[1]).toMatchObject({
      name: 'Soul',
      last: 'Guardian',
      class: 'Warrior',
      invited: 'Invited'
    });
    expect(batch?.rows[1]?.['health']).toBeUndefined();
    expect(batch?.rows[1]?.['rank']).toBeUndefined();
  });

  it('still reads the GreaterMUD listing it was built from', () => {
    const batch = feed([
      'The following people are in your travel party:',
      '  Vaelor                        (Warrior)             [H:100%]  - Frontrank',
      '  Soul                          (Paladin)    [M:100%] [H:100%]  - Backrank',
      '[HP=100]:'
    ]);
    expect(batch?.rows).toHaveLength(2);
    expect(batch?.rows[1]).toMatchObject({ name: 'Soul', mana: '100', rank: 'Backrank' });
  });
});

describe('a player looked at', () => {
  /* captures/076: the same player the who listing puts in `Old Guard`. */
  it('reads the name and the gang off the first line of look', () => {
    const g = expectType('[ Nester TheDupe ] (Old Guard)', 'player-look');
    expect(g).toMatchObject({ name: 'Nester', last: 'TheDupe', gang: 'Old Guard' });
  });

  /* captures/058: two files print the line with no parentheses at all. */
  it('reads a player with no gang as having none', () => {
    const g = expectType('[ Sirkilla Dathrilla ]', 'player-look');
    expect(g['name']).toBe('Sirkilla');
    expect(g['gang']).toBeUndefined();
  });

  it('keeps the odd gang names the corpus has', () => {
    expect(expectType('[ Buttah Bang ] (--=ICP FOREVER=--)', 'player-look')['gang']).toBe(
      '--=ICP FOREVER=--'
    );
    expect(expectType('[ Ultralisk SevenHundred ] (................)', 'player-look')['gang']).toBe(
      '................'
    );
  });

  /* captures/011 and captures/023, the sentence under that line. */
  it('reads the race and class out of the description sentence', () => {
    const g = expectType(
      'Trickster is a massive, muscular Nekojin Ranger with no hair and black eyes.',
      'player-described'
    );
    expect(g).toMatchObject({ player: 'Trickster', who: 'muscular Nekojin Ranger' });
  });

  /*
   * captures/022: the server folds the sentence at its own width, and the fold
   * lands after ` with ` — which is why the rule ends there and not at `eyes.`.
   */
  it('reads a sentence the server folded after the pair', () => {
    const g = expectType(
      'FourQueTwo is a massive, well built Nekojin Bard with',
      'player-described'
    );
    expect(g['who']).toBe('well built Nekojin Bard');
  });

  /* A fold landing before the pair carries neither, and is left alone. */
  it('reads nothing from a sentence folded before the pair', () => {
    expect(classify('Youngblood is a massive, well built Goblin')?.type).not.toBe(
      'player-described'
    );
  });
});

/*
 * Hair, eyes and the pronoun (todo 20261019-0931-01). A look at yourself
 * folds at about 150 characters (`probe:look`, orohost, wire); the user's
 * pastes of Soul and Festus are the same sentence at 80 and at 150.
 */
describe('what a look says a character looks like', () => {
  const run = (lines: string[]) => {
    const classifier = new Classifier(NAMES);
    return lines.map((plain) => classifier.classify(line(plain)));
  };

  it('reads the whole first sentence off one line', () => {
    const [opening] = run([
      'Probe is a stout, well built Gnome Priest with no hair and black eyes. He moves cautiously, and is hostile and rather unappealing. Probe appears to be',
      'intelligent and has a worldly air about him. He is unwounded.'
    ]);
    expect(opening?.block.type).toBe('player-described');
    expect(opening?.block.groups).toMatchObject({
      player: 'Probe',
      who: 'well built Gnome Priest',
      hair: 'no',
      eyes: 'black',
      pronoun: 'He'
    });
    expect(opening?.batch).toBeUndefined();
  });

  it('joins a sentence folded at 80 before the eyes', () => {
    const [opening, rest] = run([
      'Soul is a healthy, moderately built Halfling Mystic with no hair and black',
      'eyes. He moves very swiftly, and is likable in an unassuming sort of way. Soul'
    ]);
    // The first line still gives the race and class on its own.
    expect(opening?.block.type).toBe('player-described');
    expect(opening?.block.groups['hair']).toBeUndefined();
    expect(rest?.batch?.type).toBe('player-described');
    expect(rest?.batch?.groups).toMatchObject({
      player: 'Soul',
      who: 'moderately built Halfling Mystic',
      hair: 'no',
      eyes: 'black',
      pronoun: 'He'
    });
  });

  it('reads two-word hair and hyphened eyes', () => {
    const [opening] = run([
      'Festus is a massive, physically Godlike Kang Paladin with shoulder-length brown hair and slate-grey eyes. He moves blindingly fast, and is likable in an'
    ]);
    expect(opening?.block.groups).toMatchObject({
      hair: 'shoulder-length brown',
      eyes: 'slate-grey',
      pronoun: 'He'
    });
  });

  /* The kit after a description cut short is still the kit. */
  it('gives way to the equipment block’s header', () => {
    const results = run([
      'Pherough is a colossal, Herculean Dark-Elf Mystic with short white hair and',
      'He is equipped with:',
      'gilded robes                   (Torso)',
      '[HP=334/KAI=27]:'
    ]);
    expect(results[3]?.batch?.type).toBe('player-equipment');
    expect(results[3]?.batch?.rows).toEqual([{ item: 'gilded robes', slot: 'Torso' }]);
  });

  /* captures/036 and 034, verbatim: MajorMUD folds inside the hair, and spaces its stops twice. */
  it('joins a MajorMUD fold inside the hair and inside the eyes', () => {
    const bhaal = run([
      'Bhaal is a massive, powerfully built Dark-Elf Thief with shoulder-length red',
      'hair and crimson eyes.  He moves blindingly fast, and is incredibly'
    ]);
    expect(bhaal[1]?.batch?.groups).toMatchObject({
      who: 'powerfully built Dark-Elf Thief',
      hair: 'shoulder-length red',
      eyes: 'crimson',
      pronoun: 'He'
    });
    const pherough = run([
      'Pherough is a colossal, Herculean Dark-Elf Mystic with short white hair and',
      'black eyes.  He moves blindingly fast, and is quite unfriendly and aloof.'
    ]);
    expect(pherough[1]?.batch?.groups).toMatchObject({ hair: 'short white', eyes: 'black' });
  });

  /* OCI, 2026-12-23, verbatim: MajorMUD prints a two-word colour with a space. */
  it('reads two-word eyes with a space in them', () => {
    const rayzor = run([
      'Rayzor is a healthy, physically Godlike Kang Cleric with short white hair and',
      'slate grey eyes.  He moves gracefully, and is hostile and rather unappealing. '
    ]);
    expect(rayzor[1]?.batch?.groups).toMatchObject({
      hair: 'short white',
      eyes: 'slate grey',
      pronoun: 'He'
    });
  });

  /* OCI, 2026-12-24, and captures/066: worn gear hides the whole description. */
  it('reads a look that hides who it is at', () => {
    const [, hidden] = run(['[ Yang Yin ] (*TRU*)', 'A shadowy figure']);
    expect(hidden?.block.type).toBe('player-described');
    expect(hidden?.block.groups).toEqual({});
  });
});

/*
 * The table `exp` prints, taken verbatim out of this client's own recorded
 * sessions (2026-09-03, Paradigm, a Kang Paladin at level 3). The blank line
 * and the rule of dashes are real; the status line terminates it.
 */
describe('the experience table', () => {
  const feed = (lines: string[]) => {
    const c = new Classifier(NAMES);
    let batch;
    for (const text of lines) {
      const out = c.classify(line(text));
      if (out.batch) batch = out.batch;
    }
    return batch;
  };

  const WIRE = [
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
    '  11     934048'
  ];

  it('reads every row, and neither the rule nor the blank line as one', () => {
    const batch = feed([...WIRE, '[HP=56/MA=12]:']);
    expect(batch?.type).toBe('user-experience-table');
    expect(batch?.rows).toHaveLength(10);
    expect(batch?.rows[0]).toEqual({ level: '2', experience: '7400' });
    expect(batch?.rows[9]).toEqual({ level: '11', experience: '934048' });
  });

  it("reads The Major BBS v10's header, `Your character:` over two blank lines", () => {
    // Soul's wire, 2026-12-04 (OCI `2026-12-04_03-06-18_soul.mudcap.jsonl`).
    const batch = feed([
      'The following is a table of experience for Your character:',
      '',
      '',
      'Level   Experience',
      '-----   ----------',
      '  30     41270791',
      '  31     47461300',
      '  32     54580400',
      '  33     62767400',
      '  34     72182500',
      '  35     83009800',
      '  36     95461200',
      '  37     109780300',
      '  38     126247300',
      '  39     145184300',
      '[HP=331/378,MA=67/72,Exp=76732071,Need=0,Wealth=3139500]:'
    ]);
    expect(batch?.type).toBe('user-experience-table');
    expect(batch?.rows).toHaveLength(10);
    expect(batch?.rows[5]).toEqual({ level: '35', experience: '83009800' });
  });

  it('emits no room block anywhere in the listing', () => {
    /*
     * `Level   Experience` is title case and multi-word — exactly what the
     * loosest rule in the table accepts — so without `tailsLookLikeRooms` the
     * column header begins a phantom room draft in the middle of the table.
     * The spellbook's own listing had this bug and this is the same guard.
     */
    const c = new Classifier(NAMES);
    const seen: string[] = [];
    for (const text of [...WIRE, '[HP=56/MA=12]:']) seen.push(c.classify(line(text)).block.type);
    expect(seen).not.toContain('room-name');
  });
});

describe('the ability listing', () => {
  const feed = (lines: string[]) => {
    const c = new Classifier(NAMES);
    const seen: string[] = [];
    let batch;
    for (const text of lines) {
      const out = c.classify(line(text));
      seen.push(out.block.type);
      if (out.batch) batch = out.batch;
    }
    return { batch, seen };
  };

  it('reads every row, with the section headings kept', () => {
    const { batch } = feed([...ABIL, '[HP=156/MA=4]:']);
    expect(batch?.type).toBe('user-abilities');
    expect(batch?.rows).toContainEqual({ name: 'GoodQuest', id: '126', value: '4' });
    // Both sides of the same id, so a reader can add them the way the server does.
    expect(batch?.rows).toContainEqual({ name: 'AC', id: '2', value: '50' });
    expect(batch?.rows).toContainEqual({ name: 'AC', id: '2', value: '510' });
    // A negative magnitude is a figure, not a failed match.
    expect(batch?.rows).toContainEqual({ name: 'Stealth', id: '27', value: '-17' });
    expect(batch?.rows).toContainEqual({ source: 'GrantedAbilities' });
  });

  it('reads every name the command can actually print', () => {
    /*
     * The names are **C# field names**: `AbilityInitializer` builds each
     * `AbilityType` from `field.Name` by reflection over `GMUDAbilities`, so
     * what arrives is `DamageWithMR` and never the `Damage(-MR)` the shipped
     * `abilities.ts` calls id 17 — that table decodes the database's columns,
     * not this command's output. `%Spell` and `Del@Maint` are the awkward
     * shapes an identifier *can* have.
     */
    const { batch } = feed([
      'Race',
      'DamageWithMR(17)           5',
      'Resist-Cold(3)             20',
      'GrantedAbilities',
      '[HP=156/MA=4]:'
    ]);
    expect(batch?.rows).toContainEqual({ name: 'DamageWithMR', id: '17', value: '5' });
    expect(batch?.rows).toContainEqual({ name: 'Resist-Cold', id: '3', value: '20' });
  });

  it('takes the last bracketed number as the id, defensively', () => {
    /*
     * Not a captured shape — no name this command prints contains a bracket —
     * but the greedy read costs nothing and is what would hold if a derivative
     * ever named one differently. Anchored on the *last* group, so a bracket
     * inside the name would take the name and not the id.
     */
    const { batch } = feed([
      'Race',
      'Damage(-MR)(17)            5',
      'GrantedAbilities',
      '[HP=156/MA=4]:'
    ]);
    expect(batch?.rows).toContainEqual({ name: 'Damage(-MR)', id: '17', value: '5' });
  });

  it('emits no room block anywhere in the listing, header included', () => {
    /*
     * `Race` is title case, one word and three letters — a room name to every
     * test the loosest rule in the table makes. `tailsLookLikeRooms` cannot
     * cover it, because a batch's header is classified before it is fed to the
     * collector: on that line there is no open batch to ask. Without the
     * second half of the guard the client walked into a room called `Race` and
     * read the whole listing as its description.
     */
    const { seen } = feed([...ABIL, '[HP=156/MA=4]:']);
    expect(seen).not.toContain('room-name');
    expect(seen).not.toContain('room-description');
  });

  it('refuses only the listing headings, not one-word room names at large', () => {
    /*
     * The positive control the guard needs: a check that no room block appears
     * passes just as well for a classifier that stopped naming rooms at all.
     *
     * The guard's cost is exact and measured — a room whose name *is* one of
     * the five headings could not be read — and on the shipped realm it is
     * nothing: none of `Race`, `Class`, `Worn Items`, `Spell effects` or
     * `GrantedAbilities` is among the 3,990 room names in
     * `resources/world/paradigm.jsonl.gz`.
     */
    const c = new Classifier(NAMES);
    expect(c.classify(line('Newhaven')).block.type).toBe('room-name');
    expect(c.classify(line('The Silver River')).block.type).toBe('room-name');
    expect(c.classify(line('Race')).block.type).not.toBe('room-name');
  });
});

describe('the stat all sheet', () => {
  const feed = (lines: string[]) => {
    const c = new Classifier(NAMES);
    const seen: string[] = [];
    let batch;
    for (const text of lines) {
      const out = c.classify(line(text));
      seen.push(out.block.type, ...(out.tails ?? []).map((tail) => tail.type));
      if (out.batch) batch = out.batch;
    }
    return { batch, seen };
  };

  it('reads both regeneration lines and each attack’s row, and nothing it does not use', () => {
    const { batch } = feed([...STAT_ALL, '[HP=259/259,MA=49/49]:']);
    expect(batch?.type).toBe('user-stat-all');
    expect(batch?.rows).toEqual([
      { healthRegen: '6', restingRegen: '18', versusEvil: '68' },
      { baseManaRegen: '3', manaRegen: '3' },
      { protectionFromEvil: '10' },
      { versusGood: '58', dodge: '13' },
      { section: 'Attacks' },
      // No `QnD(Total)` on a bash, and `(+xtra)` on both: optional columns.
      {
        attack: 'Attack',
        swings: '3.584',
        accuracy: '105',
        min: '8',
        max: '25',
        quickCrits: '0',
        crits: '3',
        perRound: '65',
        withExtra: '67'
      },
      { printed: 'Attack' },
      {
        attack: 'Bash',
        swings: '1.792',
        accuracy: '105',
        min: '22',
        max: '82',
        perRound: '93',
        withExtra: '94'
      },
      { printed: 'Bash' },
      { section: 'Spells' },
      { ended: '[HP=' }
    ]);
  });

  /* The orohost probe's sheet (`docs/game-behaviour.md`, 2026-09-05): no spell table, so the prompt ends the attacks. */
  it('reads the end of an attack table the prompt closes, on GreaterMUD', () => {
    const { batch } = feed([
      'Name: Probe                                      Illu:            0',
      'HP Regen:   1/3        AC vs Evil:   0           Cold Resist:     0',
      'MA Regen:   0/0        Shadow:       0           Water Resist:    0',
      'Max HP:     0          Party:        0           Fire Resist:     0',
      'Max Mana:   0          Prev:         0           Stone Resist:    0',
      'Encum:      0          Prgd:         0           Lit Resist:      0',
      '                       vs Good:      0           Dodge:           8',
      '                                                 Crits:           2',
      '                                                 Spell Damage:    0',
      'Attacks:',
      'Type        Swings   Accy   Min   Max   QnD(Total)   Avg/Rnd',
      'Attack       1.842     45     1     3     0(2)             3',
      'Bash         0.921     31     2     9                      5',
      '[HP=33]:'
    ]);
    expect(batch?.rows).toContainEqual({ protectionFromEvil: '0' });
    expect(batch?.rows).toContainEqual({ versusGood: '0', dodge: '8' });
    expect(batch?.rows.filter((row) => row['printed'] !== undefined)).toEqual([
      { printed: 'Attack' },
      { printed: 'Bash' }
    ]);
    expect(batch?.rows.at(-1)).toEqual({ ended: '[HP=' });
  });

  it('is found behind the prompt it was typed at', () => {
    const [first, ...rest] = STAT_ALL;
    const { batch } = feed([`[HP=156/MA=13]:${first}`, ...rest, '[HP=156/MA=13]:']);
    expect(batch?.type).toBe('user-stat-all');
  });

  it('names the monster a sheet was run against', () => {
    const { batch } = feed([
      ...STAT_ALL.slice(0, 9),
      'Attacks against <black orc captain>:',
      'Type        Swings   Accy   Min   Max   QnD(Total)   Avg/Rnd(+xtra)',
      'Attack        2.32     86     5    22     0(2)            25(26)  ',
      'Bash          1.16     83    19    79                     39      ',
      '[HP=156/MA=13]:'
    ]);
    expect(batch?.rows).toContainEqual({ section: 'Attacks', against: 'black orc captain' });
    expect(batch?.rows).toContainEqual({
      attack: 'Attack',
      swings: '2.32',
      accuracy: '86',
      min: '5',
      max: '22',
      quickCrits: '0',
      crits: '2',
      perRound: '25',
      withExtra: '26'
    });
  });

  it('reads a sheet without the extra column, and a negative figure', () => {
    const { batch } = feed([
      ...STAT_ALL.slice(0, 9),
      'Attacks against <Mother Ungol>:',
      'Type        Swings   Accy   Min   Max   QnD(Total)   Avg/Rnd',
      'Attack       2.817     79     0     0     0(-2)            0      ',
      '[HP=148/MA=13]:'
    ]);
    expect(batch?.rows).toContainEqual({
      attack: 'Attack',
      swings: '2.817',
      accuracy: '79',
      min: '0',
      max: '0',
      quickCrits: '0',
      crits: '-2',
      perRound: '0'
    });
  });

  /* Walking into a room called `Attacks` is the failure the abilities listing had. */
  it('reads no line of it as a room', () => {
    const { batch, seen } = feed([...STAT_ALL, '[HP=259/259,MA=49/49]:']);
    expect(batch?.type).toBe('user-stat-all');
    expect(seen).not.toContain('room-name');
    expect(seen).not.toContain('room-description');
  });

  it('is not the stat sheet', () => {
    const { batch } = feed([
      'Name: Festus Marcus                  Lives/CP:      9/0',
      '[HP=259/259,MA=49/49]:'
    ]);
    expect(batch?.type).not.toBe('user-stat-all');
  });
});

/*
 * The `sp` / `pow` listings, captured live from both sides (`npm run
 * probe:spellbook`, 2026-09-01, orohost) — one grammar under two headers,
 * with the column header consumed and the status line terminating. Before
 * this batch existed, the title-cased column header read as a *room name*
 * and every row after it was swallowed as room description, live and in
 * captures/056.
 */
describe('the spellbook listing', () => {
  const feed = (lines: string[]) => {
    const c = new Classifier(NAMES);
    let batch;
    for (const text of lines) {
      const out = c.classify(line(text));
      if (out.batch) batch = out.batch;
    }
    return batch;
  };

  it('reads the powers listing, wire-verbatim, rows keyed off the columns', () => {
    const batch = feed([
      'You have the following powers:',
      'Level Kai  Short Spell Name',
      '  2   1    swan  way of the swan',
      ' 10   6    mant  way of the mantis',
      ' 24   5    fist  way of the exploding fist',
      '[HP=334/KAI=27]:'
    ]);
    expect(batch?.type).toBe('spellbook');
    expect(batch?.groups['book']).toBe('powers');
    expect(batch?.rows).toEqual([
      { level: '2', cost: '1', short: 'swan', name: 'way of the swan' },
      { level: '10', cost: '6', short: 'mant', name: 'way of the mantis' },
      { level: '24', cost: '5', short: 'fist', name: 'way of the exploding fist' }
    ]);
  });

  it('reads the spells listing under its own header', () => {
    const batch = feed([
      'You have the following spells:',
      'Level Mana Short Spell Name',
      '  1   1    harm  harm',
      '  1   2    mihe  minor healing',
      '[HP=33/MA=22]:'
    ]);
    expect(batch?.type).toBe('spellbook');
    expect(batch?.groups['book']).toBe('spells');
    expect(batch?.rows).toHaveLength(2);
    expect(batch?.rows[1]).toMatchObject({ name: 'minor healing', short: 'mihe' });
  });

  it('reads every row of a long book on a realm that repaints between rows', () => {
    // Paradigm frames an empty repaint after each row (OCI
    // `logs/2026-11-28_23-57-58_rayzor.mudcap.jsonl`, t=4355-4380): Rayzor's
    // 35 spells closed at row 30 when the cap counted the blanks.
    const rows = Array.from(
      { length: 35 },
      (_, i) => ` ${i + 1}   5    sp${i + 1}  spell ${i + 1}`
    );
    const batch = feed([
      'You have the following spells:',
      '',
      'Level Mana Short Spell Name',
      ...rows.flatMap((row) => ['', row]),
      '',
      '[HP=208/246,MA=192/276]:'
    ]);
    expect(batch?.type).toBe('spellbook');
    expect(batch?.rows).toHaveLength(35);
    expect(batch?.rows[34]).toMatchObject({ short: 'sp35', name: 'spell 35' });
  });

  it('emits no room block anywhere in the listing', () => {
    // The mis-read this batch ends: the title-cased column header used to
    // start a phantom room draft and the rows filled it as description. On
    // the wire the header sentence always precedes it, so the batch claims
    // the whole run.
    const c = new Classifier(NAMES);
    const seen: string[] = [];
    for (const text of [
      'You have the following powers:',
      'Level Kai  Short Spell Name',
      '  2   1    swan  way of the swan',
      '[HP=334/KAI=27]:'
    ]) {
      seen.push(c.classify(line(text)).block.type);
    }
    expect(seen).not.toContain('room-name');
    expect(seen).not.toContain('room-description');
  });

  it('reads the wrong-book refusals and the book each names', () => {
    expect(
      expectType(
        'You may not list your spells. You are KAI! You must list your powers.',
        'spellbook-refused'
      )['book']
    ).toBe('powers');
    expect(
      expectType(
        'You may not list your powers. You are not KAI! You must list your spells.',
        'spellbook-refused'
      )['book']
    ).toBe('spells');
  });

  /*
   * And the empty book, which is an *answer* and not a refusal: the same
   * command prints it as the `else` of the branch that prints the listing
   * (`SpellsCommand.cs:40`, `PowCommand.cs:40`), so both spellings come from
   * the server's own source rather than one being inferred from the other.
   */
  it('reads an empty book as an answer, naming which book answered', () => {
    expect(expectType('You have no spells.', 'spellbook-empty')['book']).toBe('spells');
    expect(expectType('You have no powers.', 'spellbook-empty')['book']).toBe('powers');
  });
});

describe('a floor listing that answers a search', () => {
  const feed = (classifier: Classifier, plain: string) => classifier.classify(line(plain)).block;

  it('retypes the listing a bare search provoked', () => {
    const classifier = new Classifier(NAMES);
    classifier.observeCommand('search');
    const block = feed(classifier, 'You notice 4 copper farthings, scroll of minor healing here.');
    expect(block.type).toBe('room-hidden-items');
    expect(block.groups['items']).toBe('4 copper farthings, scroll of minor healing');
  });

  it('accepts every spelling the realm accepts, and only a bare one', () => {
    for (const word of ['sea', 'sear', 'searc', 'search']) {
      const classifier = new Classifier(NAMES);
      classifier.observeCommand(word);
      expect(feed(classifier, 'You notice a rusty key here.').type).toBe('room-hidden-items');
    }
    /*
     * `search north` is a different question with its own answers, and the
     * walker sends one at every `Hidden/Searchable` edge it is refused by — so
     * arming on those would read the next room's floor as a discovery.
     */
    const directed = new Classifier(NAMES);
    directed.observeCommand('search north');
    expect(feed(directed, 'You notice a rusty key here.').type).toBe('room-items');
  });

  it('leaves an ordinary look alone', () => {
    const classifier = new Classifier(NAMES);
    classifier.observeCommand('l');
    expect(feed(classifier, 'You notice a rusty key here.').type).toBe('room-items');
  });

  /*
   * The slot must not outlive its own question: a fruitless search consumes it
   * too, or the *next* room's floor would come back as a discovery.
   */
  /*
   * The leak this was found by. `You may not search while attacking!` is a
   * third refusal (`Player.TrySearch`) with no pattern, so it classifies as
   * `unknown` — and it is in the corpus twice, both times straight after a
   * bare `sea` (`captures/006:265`, `captures/008:413`). With the slot still
   * armed, the **next room's open floor** was retyped as a discovery, which
   * loses it: the `room-items` case is what writes the draft.
   */
  it('does not carry into the next room when the refusal is one it cannot read', () => {
    const classifier = new Classifier(NAMES);
    classifier.observeCommand('sea');
    expect(feed(classifier, 'The search is refused in words nobody captured.').type).toBe(
      'unknown'
    );
    // A room's name arrives before its `You notice`, which is what makes the
    // room the exact backstop.
    expect(feed(classifier, 'Town Square').type).toBe('room-name');
    expect(feed(classifier, 'You notice padded boots, large sign here.').type).toBe('room-items');
  });

  /* And the three other refusals the server's own source names end it outright. */
  it('is consumed by a room too dark to search, by being blind, and by a fight', () => {
    const refusals = [
      'The room is pitch black',
      'You are blind.',
      'You may not search while attacking!'
    ];
    for (const refusal of refusals) {
      const classifier = new Classifier(NAMES);
      classifier.observeCommand('search');
      feed(classifier, refusal);
      expect(feed(classifier, 'You notice a rusty key here.').type, refusal).toBe('room-items');
    }
  });

  /* MajorMUD prints a found player alone when nothing else turned up (captures 008, 022). */
  it('is consumed by a search that found only a hidden player (todo 87)', () => {
    const classifier = new Classifier(NAMES);
    classifier.observeCommand('sea');
    const found = feed(classifier, 'You see Nusse hiding in the shadows.');
    expect(found.type).toBe('player-found-hiding');
    expect(found.groups['player']).toBe('Nusse');
    expect(feed(classifier, 'You notice a rusty key here.').type).toBe('room-items');
  });

  it('is consumed by a search that found nothing', () => {
    const classifier = new Classifier(NAMES);
    classifier.observeCommand('search');
    expect(feed(classifier, 'Your search revealed nothing.').type).toBe('user-search-failed');
    expect(feed(classifier, 'You notice a rusty key here.').type).toBe('room-items');
  });

  it('is consumed by the listing it answered, so the next look is a look', () => {
    const classifier = new Classifier(NAMES);
    classifier.observeCommand('search');
    expect(feed(classifier, 'You notice a rusty key here.').type).toBe('room-hidden-items');
    expect(feed(classifier, 'You notice a rusty key here.').type).toBe('room-items');
  });

  /*
   * The server answers in order, so a command sent behind the search does not
   * invalidate what its answer will mean — the `addressed` slot's own rule.
   */
  it('survives a command sent behind it', () => {
    const classifier = new Classifier(NAMES);
    classifier.observeCommand('search');
    classifier.observeCommand('n');
    expect(feed(classifier, 'You notice a rusty key here.').type).toBe('room-hidden-items');
  });
});

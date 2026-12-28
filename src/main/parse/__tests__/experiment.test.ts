import { describe, expect, it } from 'vitest';

import { Classifier, type BatchBlock } from '../Classifier';
import type { Block } from '../../../shared/blocks';

/*
 * The lines a realm with personal monster spawns, lootboxes and weekly quests
 * sends, from the realm's handoff to client developers (2026-12-06). There is
 * no capture until the test realm opens on 2026-12-20: every line here is the
 * handoff's own text, and each is checked against the wire then.
 */
function read(text: string): Block | null {
  return new Classifier().classify({ seq: 1, at: 1, text, plain: text, terminator: 'newline' })
    .block;
}

/** The listings a run of lines makes, read by one classifier in order. */
function batches(lines: readonly string[]): BatchBlock[] {
  const classifier = new Classifier();
  return lines.flatMap((text, index) => {
    const line = { seq: index + 1, at: 1, text, plain: text, terminator: 'newline' as const };
    const { batch } = classifier.classify(line);
    return batch === undefined ? [] : [batch];
  });
}

const typed = (text: string): string | undefined => read(text)?.type;

describe('a boss this character is flagged for', () => {
  it('reads the refused attack with its monster and time left', () => {
    const block = read('You cannot engage the ancient dragon again so soon! (42m remaining)');
    expect(block?.type).toBe('attack-forbidden');
    expect(block?.groups).toMatchObject({ target: 'ancient dragon', left: '42m' });
    expect(
      read('You cannot engage the big ancient dragon again so soon! (6d 23h 14m remaining)')?.groups
    ).toMatchObject({ target: 'big ancient dragon', left: '6d 23h 14m' });
  });

  it('reads the refused heal', () => {
    expect(typed('A dark force prevents your healing magic here!')).toBe('heal-forbidden');
  });

  it('reads the mark in both wordings', () => {
    expect(read('You are marked by the death of the ancient dragon for 5h.')?.groups).toMatchObject(
      { target: 'ancient dragon', left: '5h' }
    );
    const staged = read(
      'You are marked by the death of the lich king and cannot engage any stage for 126s.'
    );
    expect(staged?.type).toBe('boss-flagged');
    expect(staged?.groups).toMatchObject({ target: 'lich king', left: '126s' });
  });

  it('reads the respawn and the summon charges', () => {
    expect(typed('Natural kill! ancient dragon can respawn in 5h.')).toBe('boss-respawns');
    expect(typed('You have earned a summoning charge. (2/3)')).toBe('summon-charge');
    expect(typed('You expend a summoning charge. (1 remaining)')).toBe('summon-charge');
  });
});

describe('a lootbox', () => {
  it('reads one appearing, opened, emptied, left part full, and crumbling', () => {
    expect(read('A lootbox for Gandalf materializes on the ground!')).toMatchObject({
      type: 'lootbox-appears',
      groups: { player: 'Gandalf' }
    });
    expect(typed('You begin to unpack the lootbox for Gandalf...')).toBe('user-unpacks-lootbox');
    const collected = read('You have collected the lootbox for Gandalf.');
    expect(collected?.type).toBe('user-collects-lootbox');
    expect(collected?.groups['left']).toBeUndefined();
    expect(read('The lootbox for Gandalf remains.')?.groups).toMatchObject({
      player: 'Gandalf',
      left: 'remains'
    });
    expect(
      read('The lootbox for Gandalf crumbles to dust, its contents lost forever.')?.groups[
        'spilled'
      ]
    ).toBeUndefined();
    expect(
      read('The lootbox for Gandalf crumbles to dust, spilling its contents onto the ground!')
        ?.groups['spilled']
    ).toBe('spilling');
  });

  /* Read by `You took`, this was 1204 items named `gold crowns from the lootbox for Gandalf`. */
  it('reads coins taken out by name as coins', () => {
    const coins = read('You took 1204 gold crowns from the lootbox for Gandalf.');
    expect(coins?.type).toBe('user-gets-coins');
    expect(coins?.groups).toMatchObject({ count: '1204', coin: 'gold crowns' });
  });

  it('reads an item taken out by name as that item', () => {
    const item = read('You took dragonscale hauberk from the lootbox for Gandalf.');
    expect(item?.type).toBe('player-gets');
    expect(item?.groups['item']).toBe('dragonscale hauberk');
    expect(item?.groups['player']).toBeUndefined();
  });

  it('still reads a plain pickup, and a collect, as before', () => {
    expect(read('You took ring of the deep.')?.groups['item']).toBe('ring of the deep');
    expect(read('You picked up 1204 gold crowns.')?.type).toBe('user-gets-coins');
  });

  it('reads every refusal of a collect', () => {
    for (const line of [
      'You may not collect the lootbox for Gandalf.',
      'There is no hauberk in the lootbox for Gandalf.',
      'You take no gold crowns.',
      'You cannot carry that much weight!',
      'An unseen force prevents you from grabbing an item!',
      'An unseen force prevents you from grabbing 2 items!',
      'Too many wrong passwords. Try again in 15 minutes.',
      'Too many wrong passwords. Try again in 1 minute.'
    ]) {
      expect(typed(line), line).toBe('lootbox-refused');
    }
  });

  it("reads another player's collect as theirs, off no floor", () => {
    for (const line of [
      'Brannoc begins to unpack the lootbox for Gandalf...',
      'Brannoc picked up 12 gold crowns.',
      'Brannoc took ring of the deep.'
    ]) {
      expect(typed(line), line).toBe('player-unpacks-lootbox');
    }
  });

  it('reads discarded coins and the sorted pack', () => {
    expect(typed('You discard 34 silver nobles and 120 copper farthings.')).toBe(
      'user-discards-coins'
    );
    expect(typed('You sort through your belongings.')).toBe('user-sorts-pack');
  });
});

describe('a weekly quest', () => {
  /* Each line as the wire printed it on 2026-12-28 (OCI, yang3 and yin). */
  it('reads what the server says about one', () => {
    const groups = (line: string): unknown => {
      const block = read(line);
      expect(block?.type, line).toBe('weekly-quest');
      return block?.groups;
    };
    expect(groups('You have started the weekly quest "Silvermere Rounds".')).toMatchObject({
      started: 'Silvermere Rounds'
    });
    expect(
      groups('Weekly quest "Silvermere Rounds": Ask Skali about "godfrey" - done.')
    ).toMatchObject({ quest: 'Silvermere Rounds', task: 'Ask Skali about "godfrey"' });
    expect(groups('Reward: A boon from bishop (Utility). Ends Jan 03.')).toMatchObject({
      reward: 'A boon from bishop (Utility)',
      ends: 'Jan 03'
    });
    expect(groups('bishop may have a task for you (graves)')).toMatchObject({
      giver: 'bishop',
      abouts: 'graves'
    });
    expect(groups('You have no weekly quests in progress.')).toMatchObject({ none: 'no' });
  });

  it('reads a task with its count', () => {
    for (const [line, task, count] of [
      ['  Ask Skali about "godfrey": not done', 'Ask Skali about "godfrey"', 'not done'],
      ['  Kill different monsters: 0/5', 'Kill different monsters', '0/5'],
      ['  Kill gravedigger: 0/1', 'Kill gravedigger', '0/1']
    ] as const) {
      const block = read(line);
      expect(block?.type, line).toBe('weekly-task');
      expect(block?.groups).toMatchObject({ task, count });
    }
  });

  /* The handoff's own text (2026-12-06), not seen on the wire yet. */
  it('reads the lines only the handoff states', () => {
    for (const line of [
      'You have completed the weekly quest "Wolves at the Door".',
      'Weekly quest "Wolves at the Door": 10 wolf pelt - done.',
      'The weekly quest "Wolves at the Door" has ended. Your progress is lost.',
      'Your weekly buff has worn off: "Hunter\'s Luck".',
      'You receive 2 platinum 50 gold.',
      'You receive dragonscale hauberk.',
      'You receive 3 x orange potion.',
      'You gain "Hunter\'s Luck" for 7 days.',
      'It replaces "Old Luck".'
    ]) {
      expect(typed(line), line).toBe('weekly-quest');
    }
  });

  it("leaves a trainer's `You receive the following:` to its own rule", () => {
    expect(typed('You receive the following:')).not.toBe('weekly-quest');
  });

  /* The server folds at 79 columns: yin, 02:09:05. */
  it('joins a line the server folded', () => {
    const met = batches([
      'Weekly quest "Silvermere Rounds": all requirements met. Return to Mayor',
      'Godfrey.'
    ]);
    expect(met).toMatchObject([
      { type: 'weekly-quest', groups: { quest: 'Silvermere Rounds', giver: 'Mayor Godfrey' } }
    ]);
    const list = batches([
      '  Kill skeleton or zombie or shade or ghoul or wight or lesser mummy or ghast',
      'or spectre: 12/40'
    ]);
    expect(list).toMatchObject([{ type: 'weekly-task', groups: { count: '12/40' } }]);
    expect(list[0]?.groups['task']).toContain('ghast or spectre');
    expect(
      batches(['  Ask Loremaster Thulgraf about "the ancestors of the mountain hall":', 'not done'])
    ).toMatchObject([{ type: 'weekly-task', groups: { count: 'not done' } }]);
  });

  it("reads the Adventurer's Board", () => {
    const [board] = batches([
      "+---------------------------- Adventurer's Board -----------------------------+",
      '|     Quests generally last 7 days and turn over at midnight server time.     |',
      '| Buffs last 7 days from acquisition. You may only have 1 buff of each type.  |',
      '| CURRENT                                                                     |',
      '|   The Gravedigger (bishop)                                      Ends Jan 03 |',
      '|     Reward (Utility): +10 Quickness, +5 Encum%                              |',
      '|   Silvermere Rounds (Mayor Godfrey)                             Ends Jan 03 |',
      '|     Reward (Instant): 5 platinum, 2 x minor healing potion                  |',
      '| UPCOMING                                                                    |',
      '|   Bull by the Horns (Helfgrim)                                Starts Jan 01 |',
      '|     Reward (Offensive): +3 Accuracy, +5 SpellCasting, +5 BSAccu             |',
      "|   The Traveller's Luggage - Level 10 and above                Starts Jan 01 |",
      '|   Barkskin (Aldreth)                                          Starts Jan 04 |',
      '|     Reward (Defensive): +2 AC, +20 MaxHP                                    |',
      '|   Tales of Khazarad - Level 10 and above                      Starts Jan 04 |',
      '+-----------------------------------------------------------------------------+'
    ]);
    expect(board?.type).toBe('weekly-board');
    expect(board?.rows).toMatchObject([
      { quest: 'The Gravedigger', giver: 'bishop', when: 'Ends', day: 'Jan 03' },
      { buff: 'Utility', reward: '+10 Quickness, +5 Encum%' },
      { quest: 'Silvermere Rounds', giver: 'Mayor Godfrey', when: 'Ends', day: 'Jan 03' },
      { buff: 'Instant', reward: '5 platinum, 2 x minor healing potion' },
      { quest: 'Bull by the Horns', giver: 'Helfgrim', when: 'Starts', day: 'Jan 01' },
      { buff: 'Offensive', reward: '+3 Accuracy, +5 SpellCasting, +5 BSAccu' },
      { quest: "The Traveller's Luggage", level: '10', when: 'Starts', day: 'Jan 01' },
      { quest: 'Barkskin', giver: 'Aldreth', when: 'Starts', day: 'Jan 04' },
      { buff: 'Defensive', reward: '+2 AC, +20 MaxHP' },
      { quest: 'Tales of Khazarad', level: '10', when: 'Starts', day: 'Jan 04' }
    ]);
  });
});

describe('logging in', () => {
  it('reads both lockouts as a refused login, with the wait', () => {
    for (const line of [
      'Too many failed login attempts from your address. You may try again in 15 minute(s).',
      'That account is temporarily locked due to too many failed login attempts. You may try again in 3 minute(s).'
    ]) {
      const block = read(line);
      expect(block?.type, line).toBe('login-failed');
      expect(block?.groups['minutes']).toMatch(/^\d+$/);
    }
    expect(read('Invalid username/password!')?.groups['minutes']).toBeUndefined();
  });

  /* Unread, each was a room's name. */
  it('reads the options under a realm on the menu', () => {
    for (const option of [
      'Personal Monster Spawns',
      'Lootboxes',
      'Loot Tracking',
      'Weekly Quests'
    ]) {
      expect(read(`    . . ${option} On`)).toMatchObject({
        type: 'realm-option',
        groups: { option }
      });
      expect(typed(`${option} On`)).toBe('realm-option');
    }
  });
});

describe('the room with a petrified boss in it', () => {
  it('still reads `Also here:` whole, the tag left on the name for `readOccupant`', () => {
    const block = read('Also here: Brannoc, ancient dragon (Charmed) (Petrified), orc guard.');
    expect(block?.type).toBe('room-also-here');
  });
});

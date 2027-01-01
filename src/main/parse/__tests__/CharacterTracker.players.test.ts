/**
 * CharacterTracker: other players, the party, gangs and looks.
 * Helpers and hooks: `CharacterTracker.harness.ts`.
 */
import { describe, expect, it } from 'vitest';
import { CharacterTracker } from '../CharacterTracker';
import { Classifier } from '../Classifier';
import { partyMember, type PartyMember } from '../../../shared/character';
import type { PlayerFacts, RealmPlayers } from '../../../shared/players';
import { play } from './CharacterTracker.harness';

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

  /* Yang, OCI, 2026-12-20 05:10:45: MajorMUD answers the leader's `disband party` with nothing. */
  it('ends the party it leads when this character sends disband', () => {
    const { tracker, feed } = feeder();
    feed('[HP=291/KAI=9]:');
    feed('The following people are in your travel party:');
    feed('  Hog ForLife                    (Warrior)    [Invited]');
    feed('  Yang Yin                       (Mystic)     [K: 26%] [H:100%]   - Frontrank');
    feed('[HP=291/KAI=9]:');
    expect(tracker.current.party.members).toHaveLength(2);
    tracker.observeCommand('disband party');
    expect(tracker.current.party.members).toEqual([]);
  });

  it('leaves a party it follows to the server after this character sends disband', () => {
    const { tracker, feed } = feeder();
    feed('[HP=291/KAI=9]:');
    feed('The following people are in your travel party:');
    feed('  Hog ForLife                    (Warrior)             [H:100%]   - Frontrank');
    feed('  Yang Yin                       (Mystic)     [K: 26%] [H:100%]   - Frontrank');
    feed('[HP=291/KAI=9]:');
    feed('You are following Hog.');
    feed('[HP=291/KAI=9]:');
    const party = tracker.current.party;
    expect(party.following).toBe('Hog');
    expect(party.members).toHaveLength(2);
    tracker.observeCommand('disband party');
    expect(tracker.current.party).toBe(party);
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

  /*
   * Soul's wire on the Omniverse BBS, 2026-12-18 02:41: Rayzor, the leader,
   * trained and came back. Soul read only these lines, then invited him and
   * led him, and the client went on saying Soul followed Rayzor for 14 hours.
   */
  it('follows nobody once the leader leaves the Realm', () => {
    const { tracker, feed } = feeder();
    feed('[HP=129/MA=13]:');
    feed('You are now following Rayzor');
    expect(tracker.current.party.following).toBe('Rayzor');
    feed('Rayzor just left the Realm.');
    expect(tracker.current.party.following).toBeNull();
  });

  /*
   * Rayzor's wire on The Major BBS, 2026-12-22: following Soul at 16:39:03,
   * then `sys go sil` took him out of the party with no line saying so. The
   * listing at 17:26:22 has no `You are following` above it: he leads it.
   */
  it('leads a listing with no following line above it', () => {
    const { tracker, feed } = feeder();
    feed('[HP=110/164,MA=193/209]:');
    feed('You are following Soul.');
    feed('The following people are in your travel party:');
    feed('  Soul Guardian                  (Paladin)    [M: 89%] [H:100%]   - Frontrank');
    feed('  Yang Yin                       (Priest)     [M: 93%] [H: 65%]   - Midrank');
    feed('  Rayzor Blade                   (Mage)       [M: 92%] [H: 67%]   - Midrank');
    feed('[HP=110/164,MA=193/209]:');
    expect(tracker.current.party.following).toBe('Soul');
    feed('[HP=164/164,MA=209/209 (Resting) ]:');
    feed('You have invited Yang to follow you.');
    feed('[HP=164/164,MA=209/209 (Resting) ]:');
    feed('The following people are in your travel party:');
    feed('  Yang Yin                       (Priest)     [Invited]');
    feed('  Rayzor Blade                   (Mage)       [M:100%] [H:100%] R - Frontrank');
    feed('[HP=164/164,MA=209/209 (Resting) ]:');
    expect(tracker.current.party.following).toBeNull();
    expect(tracker.current.party.members.map((m) => [m.name, m.invited])).toEqual([
      ['Yang', true],
      ['Rayzor', false]
    ]);
  });

  /*
   * Bob's wire on Paradigm, 2026-12-28 05:32:16: a blank repaint between the
   * two lines. Read as a listing he led, he invited Yin instead of joining him.
   */
  it('follows the leader of a listing with a repaint above its header', () => {
    const { tracker, feed } = feeder();
    feed('[HP=59/MA=10]:');
    feed('You are following Yin.');
    feed('');
    feed('The following people are in your travel party:');
    feed('  Yin Yang                      (Ranger)     [M:100%] [H:100%]  - Frontrank');
    feed('  Bob                           (Paladin)    [M:100%] [H:100%]  - Midrank');
    feed('[HP=59/MA=10]:');
    expect(tracker.current.party.following).toBe('Yin');
    expect(tracker.current.party.members.map((m) => m.name)).toEqual(['Yin', 'Bob']);
  });

  /* The `par` asked after a follower's teleport (`FleeGoto`), answered with the header alone. */
  it('follows nobody once the listing says this character is in no party', () => {
    const { tracker, feed } = feeder();
    feed('[HP=110/164,MA=193/209]:');
    feed('You are following Soul.');
    feed('The following people are in your travel party:');
    feed('  Soul Guardian                  (Paladin)    [M: 89%] [H:100%]   - Frontrank');
    feed('  Rayzor Blade                   (Mage)       [M: 92%] [H: 67%]   - Midrank');
    feed('[HP=110/164,MA=193/209]:');
    expect(tracker.current.party.following).toBe('Soul');
    feed('[HP=71/164,MA=185/209]:');
    feed('You are not in a party at the present time.');
    feed('[HP=71/164,MA=185/209]:');
    expect(tracker.current.party.following).toBeNull();
  });

  /* `follow` answered `You are already following <leader>.` stands alone, heading no listing. */
  it('does not take a following line for the listing of a later party', () => {
    const { tracker, feed } = feeder();
    feed('[HP=24/MA=18]:');
    feed('You are already following Vaelor.');
    feed('[HP=24/MA=18]:');
    feed('The following people are in your travel party:');
    feed('  Soul Guardian                 (Warrior)    [Invited]');
    feed('  Rand                          (Mystic)     [M:100%] [H:100%]  - Frontrank');
    feed('[HP=24/MA=18]:');
    expect(tracker.current.party.following).toBeNull();
  });

  it('leads the leader on the books who starts to follow this character', () => {
    const { tracker, feed } = feeder();
    feed('[HP=129/MA=13]:');
    feed('You are now following Rayzor');
    feed('Rayzor started to follow you.');
    expect(tracker.current.party.following).toBeNull();
    expect(tracker.current.party.members.map((member) => member.name)).toEqual(['Rayzor']);
  });

  it('still follows the leader when somebody else leaves the Realm', () => {
    const { tracker, feed } = feeder();
    feed('[HP=129/MA=13]:');
    feed('You are now following Rayzor');
    feed('Grimor just left the Realm.');
    expect(tracker.current.party.following).toBe('Rayzor');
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

  // `A shadowy figure` prints no gear, and is still a look the game answered.
  it('keeps when the game answered the look, gear or none', () => {
    expect(play(LOOK).players['pherough']?.lookedAt).toBeGreaterThan(0);
    const hidden = play(['[ Pherough Heretic ]', 'A shadowy figure', '[HP=334/KAI=27]:']);
    expect(hidden.players['pherough']).toMatchObject({ equipment: null });
    expect(hidden.players['pherough']?.lookedAt).toBeGreaterThan(0);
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
      clientAt: null,
      equipment: [{ name: 'gilded robes', slot: 'Torso' }],
      equipmentAt: 1_700_000_000_500,
      lookedAt: null,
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

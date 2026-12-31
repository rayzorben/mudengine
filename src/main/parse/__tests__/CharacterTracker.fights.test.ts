/**
 * CharacterTracker: the fight, the target's health, and what fighting teaches.
 * Helpers and hooks: `CharacterTracker.harness.ts`.
 */
import { describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { WorldGraph } from '../../world/WorldGraph';
import type { FightRecord, FightSink } from '../../../shared/fights';
import { CharacterTracker } from '../CharacterTracker';
import { Classifier } from '../Classifier';
import type { StreamLine } from '../../../shared/types';
import { NO_LORE, type MobLore } from '../../../shared/lore';
import type { Discovery } from '../../../shared/memory';
import { swings } from '../../../shared/tally';
import { Step, TUNING, names, play, shipped, testLore } from './CharacterTracker.harness';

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

    /*
     * Ragtop's wire, themajorbbs 2026-12-21: a maxed character's kill, a
     * sentence all four goblins answer to, and the maxed line where the pay
     * would be. The target leaves the room; the realm learns no pay of 0.
     */
    it.each([
      ['acquire', "Ragtop's wire"],
      ['aquire', 'captures/152:56']
    ])('takes the target out on a maxed kill (%s, %s) and keeps no pay', (spelling) => {
      const lore = paid();
      const tracker = play(
        [
          '[HP=805/MA=141]:',
          'Also here: fierce dark goblin, short dark goblin, nasty dark goblin, fat dark',
          'goblin.',
          'Obvious exits: open door north',
          { send: 'attack fierce dark goblin' },
          '*Combat Engaged*',
          'You slash fierce dark goblin for 11 damage!',
          'You hack fierce dark goblin for 29 damage!',
          'The dark goblin spits up blood and dies!',
          `You have progressed too far without training to ${spelling} anymore experience!`,
          '*Combat Off*'
        ],
        combatWorld(),
        lore
      );
      expect(tracker.current.combat.target).toBeNull();
      expect(tracker.current.room.occupants.map((o) => o.name)).toEqual([
        'short dark goblin',
        'nasty dark goblin',
        'fat dark goblin'
      ]);
      expect(lore.kills).toEqual([]);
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

      /*
       * Cretin's mana storm, OCI 2026-12-12 04:05:40: `The vampire bat utters
       * a heart-wrenching shriek, and falls dead!` four times for a big, two
       * small and an angry vampire bat. All four stayed listed and the next
       * mana storm went into an empty room.
       */
      const KOBOLDS = [
        '[HP=98/MA=50]:',
        'Also here: thin kobold, fat kobold, fat kobold, cave rat.',
        'Obvious exits: north',
        'The thin kobold lunges at you with a short sword!',
        'The fat kobold lunges at you with a short sword!'
      ];
      const KOBOLD_DIES = 'The kobold falls to the ground with a shriek!';

      it('takes nobody out on a sentence several here answer to', () => {
        const tracker = play(
          [...KOBOLDS, KOBOLD_DIES, 'You gain 80 experience.', KOBOLD_DIES],
          tableWorld(),
          undefined,
          undefined,
          undefined,
          undefined,
          shipped()
        );
        expect(names(tracker.current.room.occupants)).toEqual([
          'thin kobold',
          'fat kobold',
          'fat kobold',
          'cave rat'
        ]);
        expect(tracker.current.combat.attackers).toEqual(['fat kobold', 'thin kobold']);
      });

      it('and the next listing takes the ones it no longer holds out of the attackers', () => {
        const tracker = play(
          [...KOBOLDS, KOBOLD_DIES, 'Also here: fat kobold, cave rat.', 'Obvious exits: north'],
          tableWorld(),
          undefined,
          undefined,
          undefined,
          undefined,
          shipped()
        );
        expect(tracker.current.combat.attackers).toEqual(['fat kobold']);
      });

      it('keeps the attackers through a listing with nobody in it, as a dark room prints', () => {
        const tracker = play(
          [...KOBOLDS, 'Obvious exits: north'],
          tableWorld(),
          undefined,
          undefined,
          undefined,
          undefined,
          shipped()
        );
        expect(tracker.current.combat.attackers).toEqual(['fat kobold', 'thin kobold']);
      });

      it('takes them all out once the sentences number them', () => {
        const dies = [KOBOLD_DIES, 'You gain 80 experience.'];
        const tracker = play(
          [...KOBOLDS, ...dies, ...dies, ...dies],
          tableWorld(),
          undefined,
          undefined,
          undefined,
          undefined,
          shipped()
        );
        expect(names(tracker.current.room.occupants)).toEqual(['cave rat']);
        expect(tracker.current.combat.attackers).toEqual([]);
      });

      /*
       * Cretin's spirit horde, OCI 2026-12-16 04:52:30: four `green tortoise`
       * and four `sandworm` sentences, interleaved. The tortoises coming off
       * started the sandworms' count again, and four stayed listed.
       */
      it('keeps counting one group after another comes off', () => {
        const DOG_DIES = 'The dog yelps loudly, and dies.';
        const tracker = play(
          [
            '[HP=98/MA=50]:',
            'Also here: thin kobold, fat kobold, wild dog, mangy dog, cave rat.',
            'Obvious exits: north',
            KOBOLD_DIES,
            DOG_DIES,
            DOG_DIES,
            KOBOLD_DIES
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

      it('counts again from a new listing', () => {
        const tracker = play(
          [
            ...KOBOLDS,
            KOBOLD_DIES,
            KOBOLD_DIES,
            'Also here: thin kobold, fat kobold, cave rat.',
            'Obvious exits: north',
            KOBOLD_DIES
          ],
          tableWorld(),
          undefined,
          undefined,
          undefined,
          undefined,
          shipped()
        );
        expect(names(tracker.current.room.occupants)).toEqual([
          'thin kobold',
          'fat kobold',
          'cave rat'
        ]);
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

  /*
   * Rayzor typed `sys go newh`, Enter and `u` while a walk's `sw` was still in
   * flight (OmniverseBBS, `2026-12-11_04-25-27_rayzor_cleric.mudcap.jsonl`
   * t=36530829). The go emptied the queue, the `sw`'s room took the Enter's
   * claim, and the Enter's room was read as `u` out of the cave:
   *
   *     │ Learned: "u" leads from Dark Cave to Newhaven, Arena.
   */
  it('learns nothing from a step typed behind a `sys go` and its Enter', () => {
    const { tracker, found, feed, send } = learner();
    feed(['Location:            1,10', ...AT_CLIFF]);
    send('n');
    send('sys go ledge');
    tracker.observeReread();
    send('u');
    feed([...AT_NORTH, '[HP=100]:sys go ledge', '[HP=100]:']);
    // The Enter already sent prints the landing, so no second one is asked for.
    expect(tracker.landedUnseen).toBeNull();
    expect(tracker.lastReread?.owed()).toBe(true);
    feed(['', ...AT_LEDGE]);
    expect(tracker.lastReread?.owed()).toBe(false);
    expect(found).toEqual([]);
    expect(tracker.current.room.number).toBe(12);
    // Positive control: the `u` is still owed, and its room answers it.
    expect(tracker.pendingMoves).toBe(1);
    feed(['[HP=100]:u', ...AT_CLIFF]);
    expect(found).toEqual([]);
    expect(tracker.current.room.number).toBe(10);
    expect(tracker.pendingMoves).toBe(0);
  });

  /*
   * Soul typed `sys go newh` and then `u` with no Enter (OmniverseBBS,
   * `2026-12-11_04-34-32_soulrange.mudcap.jsonl` t=4385062): the echo, a bare
   * prompt, and the `u`'s room, written as `u` out of the Halls of the Dead.
   * The bare prompt says the go landed unseen, and the session asks for the room.
   */
  it('learns nothing from a step typed after a `sys go` that printed no room', () => {
    const { tracker, found, feed, send } = learner();
    feed(['Location:            1,10', ...AT_CLIFF]);
    send('sys go ledge');
    feed(['sys go ledge', '[HP=100]:']);
    expect(tracker.landedUnseen).toBe('moved');
    tracker.observeReread();
    send('u');
    feed(['', ...AT_LEDGE, '[HP=100]:u', ...AT_CLIFF]);
    expect(found).toEqual([]);
    expect(tracker.current.room.number).toBe(10);
    expect(tracker.pendingMoves).toBe(0);
  });

  it('learns nothing from the leader’s step after a `sys go` no Enter asked about', () => {
    const { tracker, found, feed, send } = learner();
    feed(['Location:            1,10', ...AT_CLIFF]);
    send('sys go ledge');
    feed(['sys go ledge', '[HP=100]:']);
    expect(tracker.landedUnseen).toBe('moved');
    feed([' -- Following your Party leader down --', ...AT_LEDGE]);
    expect(found).toEqual([]);
    expect(tracker.current.room.number).toBe(12);
    expect(tracker.pendingMoves).toBe(0);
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

  /*
   * A blind character is shown no `Also here:`. Yang stood out a round of each
   * fight Yin opened, until the mummy itself swung (OCI, yang3, 2026-12-31
   * 05:06:13), because the follower's assist needs the monster in the room.
   */
  it.each(['Soul moves to attack giant rat.', 'Soul moves to cast sunbolt upon giant rat.'])(
    'puts the monster in a blind character’s room: %s',
    (opening) => {
      const tracker = play([...inParty, 'You are blind.', '[HP=33]:', opening]);
      expect(tracker.current.afflictions.blind).toBe('yes');
      expect(tracker.current.room.occupants).toContainEqual(
        expect.objectContaining({ name: 'giant rat', kind: 'mob' })
      );
      expect(tracker.current.party.engaged['Soul']).toMatchObject({ target: 'giant rat' });
    }
  );

  it('puts nobody in the room for an attack on everyone in it', () => {
    const tracker = play([...inParty, 'Soul moves to attack everyone in the room.']);
    expect(tracker.current.party.engaged['Soul']?.kind).toBe('room');
    expect(tracker.current.room.occupants.filter((who) => who.kind === 'mob')).toEqual([]);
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

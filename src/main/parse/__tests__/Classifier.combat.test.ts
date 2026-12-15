/**
 * Classifier: combat, spells, afflictions, deaths and the message tables.
 * Helpers and hooks: `Classifier.harness.ts`.
 */
import { describe, expect, it } from 'vitest';
import { SpellMessageBook, spellLoreOf } from '../../../shared/spell-messages';
import { DeathBook } from '../../../shared/death-messages';
import { Classifier } from '../Classifier';
import type { BlockType } from '../../../shared/blocks';
import { MessageBook, parseMessagesCsv } from '../../../shared/messages';
import { NAMES, classify, expectType, line } from './Classifier.harness';

describe('combat', () => {
  it('distinguishes a mob hitting the player from the player hitting a mob', () => {
    // Ordering in the table is what makes this work: `The orc hits you for 3`
    // matches the generic attacker pattern too, with source="The".
    const mob = expectType('The orc rogue hits you for 7 damage!', 'mob-hits');
    expect(mob).toMatchObject({ attacker: 'orc rogue', damage: '7' });

    const user = expectType('Rayzor slashes the orc rogue for 12 damage!', 'user-hits');
    expect(user).toMatchObject({ attacker: 'Rayzor', target: 'orc rogue', damage: '12' });
  });

  it('reads a miss', () => {
    expect(expectType('The giant rat swings at you.', 'mob-misses')['attacker']).toBe('giant rat');
  });

  /*
   * The two lines that were in front of somebody when the old pair of patterns
   * was found to be wrong. Neither is `<one word> you` and neither ends in a
   * full stop, so the client did not know it was being attacked at all — it
   * went on trying to open a fight with a monster it had already killed while
   * a second one hit it eleven times.
   */
  it('reads an attack however many words the realm spent on it', () => {
    const teeth = expectType('The thin carrion beast snaps at you with its teeth!', 'mob-misses');
    expect(teeth['line']).toBe('thin carrion beast snaps at you with its teeth');

    const lunge = expectType('The large lashworm lunges at you!', 'mob-misses');
    expect(lunge['line']).toBe('large lashworm lunges at you');

    const tail = expectType('The cave rat lashes you with its tail for 4 damage!', 'mob-hits');
    expect(tail).toMatchObject({ attacker: 'cave rat', damage: '4' });
  });

  /*
   * The name is a *modifier plus* a name the realm knows, and the modifier is
   * kept: `MobNameModifierType.Before` is what the server prints and what an
   * `attack` has to be given back.
   */
  it('keeps the modifier the realm hung on the front of a name', () => {
    const g = expectType('The huge cave rat bites you for 3 damage!', 'mob-hits');
    expect(g['attacker']).toBe('huge cave rat');
  });

  /*
   * A monster's spell carries no article on Paradigm, and its name is the
   * realm's lowercase spelling (orohost wire, todo 23). Each names its caster
   * and counts as damage taken.
   */
  it('reads a monster’s spell on this character without an article', () => {
    expect(expectType('orc shaman casts harm on you for 17 damage!', 'mob-hits')).toMatchObject({
      attacker: 'orc shaman',
      damage: '17'
    });
    expect(
      expectType('moaning spirit draws the breath from your body for 7 damage!', 'mob-hits')
    ).toMatchObject({ attacker: 'moaning spirit', damage: '7' });
  });

  it('leaves a lowercase blow nothing can name to the blow between others', () => {
    expect(classify('gelatinous horror casts harm on you for 17 damage!').type).toBe('user-hits');
    expect(classify('orc shaman casts harm on Youssef for 17 damage!').type).toBe('user-hits');
  });

  /*
   * The three blows whose tail carries a comma (todo 02).
   *
   * `…swings at you, but you dodge out of the way!` was read the whole time
   * and `…hits you, but the swing glances off!` was read as nothing, and the
   * only difference between them is a second `you` for the lazy head to eat.
   * The cost of the gap: `*Combat Off*` had just cleared the fight — this
   * client's own blessing cast produced it — the glance was the only evidence
   * the sandworm was still swinging, `combat.attackers` stayed empty, and the
   * walker spent its three beats and stepped out of the fight
   * (`logs/2026-09-22_08-02-35_festus.mudcap.jsonl`, the glance at t=620598
   * and `sw` at t=624061).
   *
   * The article is optional on the glance because the wire carries lowercase
   * monsters (`quickling lord jabs you, …`) and because a player's blow is
   * the same sentence.
   */
  it('reads a blow whose clause after "you" carries a comma', () => {
    const glance = expectType(
      'The big sandworm hits you, but the swing glances off!',
      'mob-misses'
    );
    expect(glance['line']).toBe('big sandworm hits you');
    expect(classify('quickling lord jabs you, but the swing glances off!').type).toBe('mob-misses');

    const missed = expectType(
      'The mermex hunter swings at you with its claws, but misses!',
      'mob-misses'
    );
    expect(missed['line']).toBe('mermex hunter swings at you with its claws');

    expect(
      expectType('The orc rogue slashes at you, but your armour deflects the blow!', 'mob-misses')[
        'line'
      ]
    ).toBe('orc rogue slashes at you');
  });

  /*
   * And what the frame must not swallow, which is why the tail class was not
   * simply given a comma instead: replaying the corpus that way moved 46
   * lines and 16 of them were **deaths** becoming misses. A death read as a
   * miss leaves the corpse standing in the room for ever, and it is
   * irreversible — `asDeathSentence` returns early on a block a rule has
   * already typed, so no table gets a second look at it.
   *
   * These are the realm's own death sentences, so the rules leave them for
   * that table; what this asserts is that they do not become a blow.
   */
  it('leaves a death whose sentence mentions this character to the death table', () => {
    for (const line of [
      'The bandit eyes you evilly, and dies.',
      'The minotaur chieftain curses at you spitefully, and dies!',
      'The fire ant soldier snaps at you, stumbles, and is still!'
    ]) {
      expect(classify(line).type).not.toBe('mob-misses');
    }
  });

  /* Speech is not a swing, and a name that merely starts with "you" is not you. */
  it('does not read an ordinary sentence as a blow', () => {
    expect(classify('The shopkeeper says "I have nothing for you!"').type).not.toBe('mob-misses');
    expect(classify('The orc rogue slashes Youssef for 5 damage!').type).not.toBe('mob-hits');
  });

  it('names nothing when neither the room nor the realm can say', () => {
    const g = expectType('The gelatinous horror engulfs you!', 'mob-misses');
    expect(g['attacker']).toBeUndefined();
    expect(g['line']).toBe('gelatinous horror engulfs you');
  });

  it('reads this character’s own miss, and what it swung at', () => {
    expect(expectType('You swing at thin carrion beast!', 'user-misses')['target']).toBe(
      'thin carrion beast'
    );
    // The armour-turned-it frame, which names the target the same way.
    expect(expectType('Your punch glances off big filthbug!', 'user-misses')['target']).toBe(
      'big filthbug'
    );
  });

  /*
   * The same sentence from both sides of the fight, as a pair: the mob's
   * rule took the trailing clause from the day it was written and the
   * player's did not, and nothing said they were mirrors until 55 of this
   * character's misses read as nothing beside 155 of the monster's (live,
   * 2026-09-12). Whichever side gains a spelling, the other must too.
   */
  it('reads a miss with its dodge clause from either side of the fight', () => {
    const pairs: Array<[string, string]> = [
      [
        'The wererat swings at you with their bastard sword, but you dodge!',
        'You swing at wererat, but it dodges out of the way!'
      ],
      [
        'The mutant swings at you, but you dodge out of the way!',
        'You swing at wererat champion, but he dodges out of the way!'
      ]
    ];
    for (const [theirs, ours] of pairs) {
      expect(classify(theirs).type).toBe('mob-misses');
      expect(expectType(ours, 'user-misses')['target']).toBe(ours.match(/at ([\w ]+?),/)![1]);
    }
    expect(
      expectType('You swing at wererat shaman, but she dodges out of the way!', 'user-misses')[
        'target'
      ]
    ).toBe('wererat shaman');
    // The bare sentence still reads: it is what the other GreaterMUD tree prints.
    expect(expectType('You swing at wererat!', 'user-misses')['target']).toBe('wererat');
  });

  /*
   * A monster walking in. The arrival verb is per-monster realm data exactly
   * like the attack message, so again only the frame is matched.
   */
  it('reads a monster walking into the room', () => {
    const g = expectType(
      'A large lashworm crawls into the room from the above!',
      'mob-arrives-room'
    );
    expect(g['line']).toBe('large lashworm crawls');
    expect(g['direction']).toBe('above');

    const slither = expectType('A giant rat slithers in from the north.', 'mob-arrives-room');
    expect(slither).toMatchObject({ attacker: 'giant rat', direction: 'north' });

    /*
     * `in the room`, not `into the room`. Both came out of the same room in the
     * same two minutes, for two different monsters — the preposition is part of
     * the per-monster string, so it is data like everything else in there.
     */
    const creep = expectType('A giant rat creeps in the room from the above!', 'mob-arrives-room');
    expect(creep).toMatchObject({ attacker: 'giant rat', direction: 'above' });
  });

  it('reads combat state and experience', () => {
    expect(expectType('*Combat Engaged*', 'combat-status')['status']).toBe('Engaged');
    expect(expectType('You gain 42 experience.', 'user-gain-experience')['exp']).toBe('42');
  });

  /*
   * The answer to `look <mob>` — the only statement of a monster's health this
   * server ever makes. Every pronoun the three server builds can produce, and
   * the plural verb the newest of them added for non-binary mobs.
   */
  it('reads a wound level, whatever pronoun the mob has', () => {
    expect(expectType('He appears to be severely wounded.', 'mob-wounded')['band']).toBe(
      'severely wounded'
    );
    expect(expectType('She appears to be unwounded.', 'mob-wounded')['band']).toBe('unwounded');
    expect(expectType('It appears to be mortally wounded.', 'mob-wounded')['band']).toBe(
      'mortally wounded'
    );
    expect(expectType('They appear to be slightly wounded.', 'mob-wounded')['band']).toBe(
      'slightly wounded'
    );
  });

  /*
   * `very critically wounded` has to beat `critically wounded` in the
   * alternation, or the band arrives one step less urgent than the server said.
   */
  it('does not read the worst band as the one above it', () => {
    expect(expectType('He appears to be very critically wounded.', 'mob-wounded')['band']).toBe(
      'very critically wounded'
    );
  });

  /* A ninth word is a line somebody can go and look at, not a wound level. */
  it('refuses a band the server cannot produce', () => {
    expect(classify('He appears to be a bit poorly.').type).not.toBe('mob-wounded');
  });

  /*
   * The refusals, read out of `AttackCommand.Execute` rather than captured —
   * producing one means being a class that lacks the skill and typing it
   * anyway, which is a thing to recognise rather than a thing to go and do on a
   * live realm.
   *
   * They matter because the refusal is printed *in the room*: a client that
   * kept sending a verb its character cannot use would announce that once a
   * round for as long as the fight lasted.
   */
  it('reads an attack the character cannot make, and which one', () => {
    expect(
      expectType("You don't know the first thing about bashing!", 'attack-refused')['skill']
    ).toBe('bashing');
    expect(
      expectType("You don't know the first thing about jumpkicking!", 'attack-refused')['skill']
    ).toBe('jumpkicking');
  });

  /*
   * Backstab refuses on the *weapon*, so the sentence has a different shape —
   * and `weapon` is captured because that is what the reader has to know: a
   * refusal about equipment lasts as long as the equipment
   * (`AutoCombat.refused`).
   *
   * Two wordings, one fact. `You cannot backstab with this weapon.` is the
   * corpus's (`captures/005:538`, `captures/106:12`, both MajorMUD) and
   * `You may not backstab with this weapon!` is GreaterMUD's, live 2026-09-11.
   */
  it('reads the backstab refusal in both families’ wording', () => {
    for (const line of [
      'You may not backstab with this weapon!',
      'You cannot backstab with this weapon.'
    ]) {
      const groups = expectType(line, 'attack-refused');
      expect(groups['skill'], line).toBe('backstab');
      expect(groups['weapon'], line).toBe('this weapon');
    }
    // And the class refusals carry no weapon, which is how the two are told
    // apart without matching the sentence a second time.
    expect(
      expectType("You don't know the first thing about bashing!", 'attack-refused')['weapon']
    ).toBeUndefined();
  });

  /*
   * The one refusal that matters most to automation: the attack is landing and
   * achieving nothing, and the damage lines that would say so never arrive.
   */
  it('reads a weapon that is achieving nothing', () => {
    const groups = expectType(
      'Your weapon has no effect against this creature!',
      'attack-ineffective'
    );
    expect(groups['weapon']).toBe('weapon');
    expect(groups['target']).toBe('creature');
    expect(
      expectType('Your fists have no effect against this golem!', 'attack-ineffective')['weapon']
    ).toBe('fists');
  });

  /* The server composes three spellings (`Player.cs:5919`, `:6195`, `:6249`);
     two are in the corpus. The target is read where there is one; the spell is
     never named, which is why `AutoCombat` keeps the cast it proposed. */
  it('reads a spell that has no effect, in all three of the server’s spellings', () => {
    expect(
      expectType('Your spell has no effect on adult red dragon.', 'spell-ineffective')['target']
    ).toBe('adult red dragon');
    expectType('Your spell has no effect against this monster!', 'spell-ineffective');
    expectType('Your spell has no effect in this room!', 'spell-ineffective');
  });
});

describe('combat, anchored on the frame', () => {
  const present = (...who: string[]) => new Classifier({ present: () => who, mob: NAMES.mob });
  const withRoom = (who: string[], plain: string) => present(...who).classify(line(plain)).block;

  it('reads this character’s target off the end of the line', () => {
    const g = expectType('You slash the orc rogue for 12 damage!', 'user-hits');
    expect(g).toMatchObject({ attacker: 'You', target: 'orc rogue', damage: '12' });
  });

  it('does not turn a spell into a target', () => {
    // 424 lines in 41 captures set `combat.target` to this fragment.
    const g = expectType('You fire an acid jet at Thrag for 34 damage!', 'user-hits');
    expect(g['attacker']).toBe('You');
    expect(g['target']).toBeUndefined();
  });

  /*
   * An article is never a name (todo 30, 2026-09-12).
   *
   * `The short half-ogre bodyguard swings at you with their battle-hammer!`
   * fits the no-article frame — the leading word is a name by grammar there,
   * which is how a hidden player's opening blow gets an attacker — and the
   * fallback took `The`. Auto-combat then sent `aa The short half-ogre
   * bodyguard` four times, each answered `Your command had no effect.` The
   * `both` branch has always refused an article; this one did not.
   */
  it('never names an article as the attacker', () => {
    const b = withRoom([], 'The short half-ogre bodyguard swings at you with their battle-hammer!');
    expect(b.type).toBe('mob-misses');
    expect(b.groups?.['attacker']).toBeUndefined();
  });

  /* And with the room listed, the monster is named without its article. */
  it('names the monster the room listed, article and all stripped', () => {
    const b = withRoom(
      ['short half-ogre bodyguard'],
      'The short half-ogre bodyguard swings at you with their battle-hammer!'
    );
    expect(b.type).toBe('mob-misses');
    expect(b.groups?.['attacker']).toBe('short half-ogre bodyguard');
  });

  /* Nor `Your`, which leads this character's own spell line (Paradigm's searing light, 2026-11-28). */
  it('never names `Your` as the attacker', () => {
    const b = withRoom(
      ['big embalmed horror'],
      'Your hands glow with a divine light as you point a finger at big embalmed horror!'
    );
    expect(b.type).toBe('player-misses');
    expect(b.groups?.['attacker']).toBeUndefined();
    expect(b.groups?.['target']).toBe('big embalmed horror');
  });

  /* A real name by grammar still stands in: that is what the fallback is for. */
  it('still names a capitalised attacker nothing has listed', () => {
    const b = withRoom([], 'Rend swings at you!');
    expect(b.type).toBe('mob-misses');
    expect(b.groups?.['attacker']).toBe('Rend');
  });

  it('names a player target the room has listed', () => {
    const b = withRoom(['Thrag'], 'You fire an acid jet at Thrag for 34 damage!');
    expect(b.type).toBe('user-hits');
    expect(b.groups['target']).toBe('Thrag');
  });

  it('reads a surprise attack as a blow on this character', () => {
    // The two-word verb used to make this "You attacking `chops you`".
    const g = expectType('Lynx surprise chops you for 59 damage!', 'user-hits');
    expect(g).toMatchObject({ attacker: 'Lynx', target: 'you', damage: '59' });
  });

  it('prefers the room’s spelling of the attacker', () => {
    const b = withRoom(['Champion Gudruk'], 'Champion Gudruk smashes you for 20 damage!');
    expect(b.groups['attacker']).toBe('Champion Gudruk');
  });

  it('counts a spell’s blow on this character without inventing a caster', () => {
    const g = expectType('A withering blast of dragonfire sears you for 152 damage!', 'mob-hits');
    expect(g['damage']).toBe('152');
    expect(g['attacker']).toBeUndefined();
  });

  it('records a blow between two other parties against the target', () => {
    const b = withRoom(['Cercio', 'orc rogue'], 'Cercio chops orc rogue for 11 damage!');
    expect(b.type).toBe('user-hits');
    expect(b.groups).toMatchObject({ attacker: 'Cercio', target: 'orc rogue', damage: '11' });
  });

  it('refuses an article as an attacker', () => {
    const b = withRoom(
      ['orc rogue'],
      'A withering blast of dragonfire sears orc rogue for 205 damage!'
    );
    expect(b.groups['attacker']).toBeUndefined();
    expect(b.groups['target']).toBe('orc rogue');
  });

  it('reads the opening of a PvP fight', () => {
    expect(expectType('Rend moves to attack you!', 'player-attacks')).toMatchObject({
      attacker: 'Rend',
      target: 'you'
    });
    expect(
      expectType('Cercio moves to attack massive ice dragon.', 'player-attacks')['target']
    ).toBe('massive ice dragon');
    expect(
      expectType('Raptor moves to attack everyone in the room.', 'player-attacks')['target']
    ).toBe('everyone in the room');
  });

  /*
   * The guard's sentence, which only the attacker is sent (`AttackCommand.cs:342`,
   * `Player.cs:6138`): no article and no full stop on either side. Paradigm's
   * wire (`2026-09-12_20-41-11_festus`), captures/089 (a ward with a title) and
   * captures/040 (after the prompt, where the tail is read on its own).
   */
  it('reads a guard stepping in front of its ward', () => {
    expect(
      expectType('thin wild dog moves to protect nasty wild dog', 'mob-protects')
    ).toMatchObject({ guard: 'thin wild dog', ward: 'nasty wild dog' });
    expect(
      expectType('vampire elder moves to protect Ozrinom the Vampire Lord', 'mob-protects')
    ).toMatchObject({ guard: 'vampire elder', ward: 'Ozrinom the Vampire Lord' });
    const tails = new Classifier(NAMES).classify(
      line('[HP=201/MA=66]:ice golem moves to protect ice sorceress')
    ).tails;
    expect(tails?.map((tail) => [tail.type, tail.groups['guard']])).toEqual([
      ['mob-protects', 'ice golem']
    ]);
  });

  /* Talk quoting the phrase is talk, and a stopped line is scenery (763, review). */
  it('does not read talk or a stopped line as a guard stepping in', () => {
    for (const text of [
      'Soul gossips: the golem moves to protect the queen',
      'Soul says "ant moves to protect queen"',
      'Soul telepaths: x moves to protect y',
      'The statue moves to protect the gate.'
    ]) {
      expect(
        new Classifier().classify({ seq: 1, at: 1, text, plain: text, terminator: 'newline' }).block
          .type
      ).not.toBe('mob-protects');
    }
  });

  it('reads a miss between two other parties, with or without a weapon', () => {
    expect(expectType('Cercio swings at massive ice dragon!', 'player-misses')).toMatchObject({
      attacker: 'Cercio',
      target: 'massive ice dragon'
    });
    expect(
      expectType('LaW swings at adult she-dragon with his starsteel greatsword!', 'player-misses')
    ).toMatchObject({ target: 'adult she-dragon', weapon: 'starsteel greatsword' });
    expect(
      expectType('The massive ice dragon snaps at Cercio with its fangs!', 'player-misses')
    ).toMatchObject({ attacker: 'The massive ice dragon', target: 'Cercio' });
    expect(
      expectType(
        " Shooting's swing at ancient sand dragon hits, but glances off its armour.",
        'player-misses'
      )['target']
    ).toBe('ancient sand dragon');
  });

  // captures/054:88, 064:48, 064:103: gestures shaped like a miss. A miss
  // names its target by name alone (`Mob.cs:1754`), never `the` or a clause.
  it('reads no target from a gesture shaped like a miss', () => {
    for (const text of [
      'The Champion of Blood clutches at the sky!',
      'The high druid points at SandTiger and clenches his fist!',
      'The high druid points at SandTiger and utters a harsh word!'
    ]) {
      expect(classify(text).groups['target'], text).toBeUndefined();
    }
  });

  it('keeps a monster’s swing at this character as mob-misses', () => {
    expect(expectType('The silver cobra lunges at you!', 'mob-misses')).toBeTruthy();
  });

  it('reads a swing at this character from something with no article', () => {
    expect(expectType('Rend swings at you!', 'mob-misses')['attacker']).toBe('Rend');
    const b = withRoom(['Champion Gudruk'], 'Champion Gudruk swings at you with a dwarven axe!');
    expect(b.type).toBe('mob-misses');
    expect(b.groups['attacker']).toBe('Champion Gudruk');
    expect(expectType('You miss giant crab!', 'user-misses')['target']).toBe('giant crab');
  });

  it('reads this character’s own miss with a weapon or a thrown item', () => {
    expect(
      expectType('You swing at adult she-dragon with your starsteel greatsword!', 'user-misses')[
        'target'
      ]
    ).toBe('adult she-dragon');
    expect(
      expectType('You hurl your chakram at large black dragon!', 'user-misses')['target']
    ).toBe('large black dragon');
  });

  it('reads a player’s death and a rest', () => {
    expect(expectType('Trickster drops to the ground!', 'player-dies')['player']).toBe('Trickster');
    expect(expectType('Rend is dead.', 'player-dies')['player']).toBe('Rend');
    // The fall is not the death: only `is dead.` takes a member out of the party.
    expect(expectType('Rend is dead.', 'player-dies')['dead']).toBeDefined();
    expect(expectType('Rend drops to the ground!', 'player-dies')['dead']).toBeUndefined();
    expect(expectType('Kaylon kneels to meditate.', 'player-rests')['player']).toBe('Kaylon');
  });

  /*
   * MajorMUD tells the fallen character the room's sentence (bearfather,
   * `logs/2026-09-18_21-00-32_soul.mudcap.jsonl`: `Soul drops to the ground!`
   * at `[HP=-1/KAI=0]`, then every command refused as mortally wounded).
   */
  it('reads this character’s own name dropping as this character going down', () => {
    const as = (self: string | null) => new Classifier({ ...NAMES, self: () => self });
    const type = (classifier: Classifier, plain: string) =>
      classifier.classify(line(plain)).block.type;
    expect(type(as('Soul'), 'Soul drops to the ground!')).toBe('user-mortally-wounded');
    // Somebody else, the other sentence of the rule, and a name nobody has said.
    expect(type(as('Soul'), 'Trickster drops to the ground!')).toBe('player-dies');
    expect(type(as('Soul'), 'Soul is dead.')).toBe('player-dies');
    expect(type(as(null), 'Soul drops to the ground!')).toBe('player-dies');
  });

  it('reads damage with no attacker', () => {
    expect(
      expectType('You take 1 damage for bashing the door!', 'user-takes-damage')
    ).toMatchObject({ damage: '1', paidFor: 'bashing the door' });
    expect(expectType('You take 8 fire damage!', 'user-takes-damage')).toMatchObject({
      damage: '8',
      kind: 'fire'
    });
  });
});

describe('spells', () => {
  it('reads the refusal the mid-round tick needs', () => {
    expectType('You have already cast a spell this round!', 'spell-refused');
  });

  it('reads who cast what on whom, in all three spellings of the amount', () => {
    expect(expectType('You cast major healing on Sir for 20 healing!', 'spell-cast')).toMatchObject(
      { caster: 'You', spell: 'major healing', target: 'Sir', amount: '20' }
    );
    expect(
      expectType('You cast mend on Techno, regenerating 10 damage!', 'spell-cast')['amount']
    ).toBe('10');
    expect(
      expectType('You cast minor healing on Sylvio, healing 16 damage!', 'spell-cast')['amount']
    ).toBe('16');
    expect(expectType('Naji casts mend on Naji!', 'spell-cast')).toMatchObject({
      caster: 'Naji',
      target: 'Naji'
    });
    expect(expectType('You cast barkskin on yourself!', 'spell-cast')['target']).toBe('yourself');
    expect(
      expectType('Cass moves to cast forked lightning upon whipvine.', 'spell-cast')
    ).toMatchObject({ caster: 'Cass', spell: 'forked lightning', target: 'whipvine' });
  });

  /* The receiving half of the frame — a party member blessing this character. */
  it('reads a cast landing on this character', () => {
    expect(expectType('Buster casts chant on you!', 'spell-cast')).toMatchObject({
      caster: 'Buster',
      spell: 'chant',
      target: 'you'
    });
    expect(expectType('Celyn casts speed on you.', 'spell-cast')['target']).toBe('you');
    // A kai power's confirmation, which never says `cast`: a self cast with no target.
    expect(expectType('You invoke the way of the tiger.', 'spell-cast')).toMatchObject({
      caster: 'You',
      spell: 'way of the tiger'
    });
    expect(expectType('You invoke the way of the tiger.', 'spell-cast')['target']).toBeUndefined();
    expect(expectType('You use your knowledge of pressure points!', 'spell-cast')).toMatchObject({
      caster: 'You',
      spell: 'pressure points'
    });
    expect(classify('You have already invoked a power this round!').type).toBe('spell-refused');
    expect(expectType('Eagle casts greater healing on you!', 'spell-cast')).toMatchObject({
      spell: 'greater healing',
      target: 'you'
    });
  });
});

describe('a duration spell ending', () => {
  it('reads the generic frame in every captured spelling', () => {
    expect(expectType('The effects of bless wear off!', 'user-buff-expired')['spell']).toBe(
      'bless'
    );
    expect(
      expectType('The effects of song of traveling wear off.', 'user-buff-expired')['spell']
    ).toBe('song of traveling');
    expect(
      expectType("The effects of the mummy's curse wears off!", 'user-buff-expired')['spell']
    ).toBe("mummy's curse");
  });

  it('reads the per-spell endings that keep the frame', () => {
    expect(expectType('Your shield of deflection wears off.', 'user-buff-expired')['spell']).toBe(
      'shield of deflection'
    );
    expect(expectType('The song of soothing wears off.', 'user-buff-expired')['spell']).toBe(
      'song of soothing'
    );
    expect(expectType('Your heroism wears off.', 'user-buff-expired')['spell']).toBe('heroism');
  });

  /*
   * The endings that abandon the frame are realm message data none of the
   * realm databases on hand export — they cannot be enumerated, so they are
   * deliberately not matched and the fallback clock expires those buffs.
   */
  it('does not guess at a custom ending', () => {
    expect(classify('Your skin returns to normal.').type).not.toBe('user-buff-expired');
    expect(classify('The silvery aura fades.').type).not.toBe('user-buff-expired');
  });
});

/*
 * Blindness is two sentences and the punctuation is the whole difference: the
 * bang is the onset, beside the attack that caused it (10 in the corpus, every
 * one of them behind a `casts blind`, a `flash` or a smoke bomb), and the full
 * stop is the server declining to draw a room (31, every one of them directly
 * after a status line).
 *
 * They were one pattern, keyed on the full stop, which had it exactly
 * backwards: the alert fired once per *look* and never once when the condition
 * began, and the room block that answers a move was read as a status line
 * nothing consumes. See `room-unseen` in patterns.ts.
 */
describe('blindness', () => {
  function typeOf(text: string): string | undefined {
    const classifier = new Classifier();
    return classifier.classify({ seq: 1, at: 1, text, plain: text, terminator: 'newline' }).block
      ?.type;
  }

  it('reads the onset off the bang', () => {
    expect(typeOf('You are blind!')).toBe('user-blinded');
  });

  it('reads the undrawn room off the full stop', () => {
    expect(typeOf('You are blind.')).toBe('room-unseen');
  });
});

/*
 * The conditions the corpus states both ends of. Counts are across the 218
 * posted captures; a single sample is still the wire, and the wire wins.
 */
describe('afflictions, on and off', () => {
  const cases: Array<[string, BlockType]> = [
    ['You can see again!', 'user-blind-ends'],
    ['You are dizzy and disoriented from poison!', 'user-poisoned'],
    ['Poison burns through your veins!', 'user-poisoned'],
    ['The dizzying poison runs its course.', 'user-poison-ends'],
    ['You are inflicted with a hideous rotting disease!', 'user-diseased'],
    ['The disease dies down.', 'user-disease-ends'],
    ['Your legs are paralyzed!', 'user-held'],
    ["You are held by the queen's spit!", 'user-held'],
    // `CheckForHoldPerson`'s own fallback, when the ability is on the
    // character and no active effect carries a sentence to print for it.
    ['You are held!', 'user-held'],
    // Stock MajorMUD's answer to a move while held (yang's wire, 2026-11-18).
    ["You can't seem to move anywhere!", 'user-held'],
    ['You can move again!', 'user-held-ends']
  ];
  for (const [text, type] of cases) {
    it(`reads ${type} from "${text}"`, () => {
      expectType(text, type);
    });
  }

  /* Somebody else's disease is a fact about them, not about this character. */
  it('does not read another player’s affliction as its own', () => {
    const classifier = new Classifier();
    const { block } = classifier.classify({
      seq: 1,
      at: 1,
      text: 'SandTiger is inflicted with a hideous rotting disease!',
      plain: 'SandTiger is inflicted with a hideous rotting disease!',
      terminator: 'newline'
    });
    expect(block?.type).not.toBe('user-diseased');
  });
});

/*
 * A monster's death sentence is realm data (`MobType.DeathMessage.Line3`), so
 * only the server's own fallback is a pattern; the rest reach the classifier
 * as a lookup the realm's lore fills as fights are won (todo 04).
 */
describe('the wererat’s bite', () => {
  /* Live, three times in one fight (`out/drive-L30-wererat.jsonl`, 2026-09-12); unread until now. */
  it('reads You are diseased! as the disease onset, beside the corpus’s longer sentence', () => {
    expect(classify('You are diseased!').type).toBe('user-diseased');
    expect(classify('You are inflicted with a hideous rotting disease!').type).toBe(
      'user-diseased'
    );
  });
});

describe('a monster dying', () => {
  it('reads the server’s composed fallback, naming the monster off the room', () => {
    const g = expectType('The orc rogue falls to the ground dead.', 'mob-dies');
    expect(g['attacker']).toBe('orc rogue');
  });

  it('reads a sentence the realm has taught, and nothing it has not', () => {
    const taught = new Map([['mutant', 'The mutant sighs softy, and dies!']]);
    const classifier = new Classifier(NAMES, undefined, (text) => {
      const mob = [...taught].find(([, sentence]) => sentence === text)?.[0];
      return mob === undefined ? [] : [mob];
    });
    const learned = classifier.classify(line('The mutant sighs softy, and dies!')).block;
    expect(learned.type).toBe('mob-dies');
    expect(learned.groups['mob']).toBe('mutant');
    expect(classifier.classify(line('The mutant coughs, and dies!')).block.type).toBe('unknown');
  });

  /*
   * The server's own table ships the sentences now (`death-messages.csv`),
   * and it shares one between monsters often enough that the lookup answers
   * with a list; the room settles which (2026-09-12). The kobold is the live
   * case: listed `thin kobold`, dying as `The kobold falls…`, and unlearnable
   * by the experience line because the sentence never carries the modifier.
   */
  describe('from the server’s table', () => {
    const KOBOLD = 'The kobold falls to the ground with a shriek!';
    const DOG = 'The dog yelps loudly, and dies.';
    const table = (): ((text: string) => readonly string[]) => {
      const book = new DeathBook();
      book.add('kobold', KOBOLD);
      book.add('wild dog', DOG);
      book.add('mangy dog', DOG);
      return (text) => book.mobsOf(text);
    };
    // The realm's own rows: `thin kobold` is not one, `kobold thief` is.
    const ROWS = new Set(['kobold', 'kobold thief', 'wild dog', 'mangy dog', 'cave rat']);
    const inRoom = (...present: string[]): Classifier =>
      new Classifier(
        {
          present: () => present,
          mob: (name) =>
            ROWS.has(name)
              ? ({ disposition: 'hostile', uncertain: false, costly: 'never' } as const)
              : undefined
        },
        undefined,
        table()
      );

    it('names the monster in the room’s own spelling, modifier and all', () => {
      const block = inRoom('thin kobold', 'cave rat').classify(line(KOBOLD)).block;
      expect(block.type).toBe('mob-dies');
      expect(block.groups['mob']).toBe('thin kobold');
    });

    it('never settles a sentence onto a monster the realm gives a row of its own', () => {
      // `kobold thief` has its own sentence; the kobold's names the kobold,
      // which is not here, and nothing leaves the room on it.
      const block = inRoom('kobold thief').classify(line(KOBOLD)).block;
      expect(block.type).toBe('mob-dies');
      expect(block.groups['mob']).toBe('kobold');
    });

    it('names the table’s one monster where nothing in the room answers to it', () => {
      const block = inRoom().classify(line(KOBOLD)).block;
      expect(block.type).toBe('mob-dies');
      expect(block.groups['mob']).toBe('kobold');
    });

    it('settles a shared sentence by the room', () => {
      const block = inRoom('mangy dog', 'cave rat').classify(line(DOG)).block;
      expect(block.groups['mob']).toBe('mangy dog');
    });

    it('keeps the candidates, naming nobody, where the room cannot say', () => {
      for (const classifier of [inRoom('wild dog', 'mangy dog'), inRoom()]) {
        const block = classifier.classify(line(DOG)).block;
        expect(block.type).toBe('mob-dies');
        expect(block.groups['mob']).toBeUndefined();
        expect(block.groups['mobs']).toBe('wild dog|mangy dog');
      }
    });
  });
});

/*
 * The spell message table: the server's own sentence for an effect landing
 * and ending, per spell (`resources/world/spell-messages.csv`), consulted for
 * the whole line where no frame reads it and to refine the two frame types
 * that do. Everything else the frames decided stands.
 */
describe('the spell message table', () => {
  const lore = spellLoreOf(
    SpellMessageBook.fromRows([
      {
        spell: 'pressure points',
        start: 'You are using pressure points!',
        stop: 'You stop using pressure points.'
      },
      { spell: 'bless', start: 'You feel lucky!', stop: 'The effects of bless wear off!' },
      { spell: 'chant', start: 'You feel lucky!', stop: 'The effects of bless wear off!' },
      { spell: 'flash', start: 'You are blind!', stop: 'You can see again!' },
      {
        spell: 'song of hopelessness',
        start: 'A dark cloud appears!',
        stop: 'A dark cloud appears!'
      }
    ]),
    new SpellMessageBook()
  );
  const read = (plain: string) =>
    new Classifier(NAMES, (text) => lore.match(text)).classify(line(plain)).block;

  it('reads a sentence no frame knows as the start or the end it is', () => {
    expect(read('You are using pressure points!')).toMatchObject({
      type: 'spell-onset',
      groups: { spells: 'pressure points' }
    });
    expect(read('You stop using pressure points.')).toMatchObject({
      type: 'user-buff-expired',
      groups: { spell: 'pressure points', spells: 'pressure points' }
    });
  });

  it('refines the frame types with every spell the sentence belongs to', () => {
    expect(read('You feel lucky!')).toMatchObject({
      type: 'spell-onset',
      groups: { effect: 'lucky', spells: 'bless|chant' }
    });
    expect(read('The effects of bless wear off!')).toMatchObject({
      type: 'user-buff-expired',
      groups: { spell: 'bless', spells: 'bless|chant' }
    });
  });

  it('leaves every other verdict alone, and a sentence that is both ends', () => {
    // An affliction with its own two-ended state machine, not the start of `flash`.
    expect(read('You are blind!').type).toBe('user-blinded');
    expect(read('A dark cloud appears!').type).toBe('unknown');
    expect(read('You stop using pressure points.').type).toBe('user-buff-expired');
    // Without the table the same line is what the frames make of it.
    expect(classify('You stop using pressure points.').type).toBe('unknown');
  });
});

/*
 * The server's own message table, fitted last and to `unknown` only (todo
 * 109, 2026-09-13). The rows are `Message.cs`'s shapes for a cast — what the
 * caster, the target and the room see — and a heal's figure.
 */
describe("the server's message table", () => {
  const book = MessageBook.fromRows(
    parseMessagesCsv(
      [
        'number,kind,line1,line2,line3',
        '7,cast,"You cast %s on %s!","%s casts %s upon you!","%s casts %s on %s!"',
        '127,other,"%s is healed of %d damage!","You are healed of %d damage!","%s is healed of %s damage!"'
      ].join('\n')
    )
  );
  const read = (plain: string) =>
    new Classifier(NAMES, undefined, undefined, undefined, (text) => book.match(text)).classify(
      line(plain)
    ).block;

  it("reads the caster's line as this character's cast, in the frame's own groups", () => {
    const block = read('You cast blind on kobold thief!');
    expect(block.type).toBe('spell-cast');
    expect(block.groups).toMatchObject({
      caster: 'You',
      spell: 'blind',
      target: 'kobold thief',
      message: '7'
    });
  });

  it("reads the target's line as a cast landing on this character", () => {
    const block = read('kobold thief casts curse upon you!');
    expect(block.type).toBe('spell-cast');
    expect(block.groups).toMatchObject({ caster: 'kobold thief', spell: 'curse', target: 'you' });
  });

  /*
   * `You retch uncontrollably!` is row 72, the `ConfuseMsg` of six spells on
   * the shipped realm — `ActionFigure.CheckConfusion` printing it means the
   * command was thrown away (todo 05). The character's own line is the
   * fumble; the room's line is somebody else's and stays explained.
   */
  it("reads the character's line of a confusion row as a fumbled command", () => {
    const rows = MessageBook.fromRows(
      parseMessagesCsv(
        [
          'number,kind,line1,line2,line3',
          '72,spell,"You retch uncontrollably!","%s retches uncontrollably!","You feel nauseous!"'
        ].join('\n')
      )
    );
    const confused = (plain: string) =>
      new Classifier(
        NAMES,
        undefined,
        undefined,
        undefined,
        (text) => rows.match(text),
        (row) => row === 72
      ).classify(line(plain)).block;
    expect(confused('You retch uncontrollably!').type).toBe('command-fumbled');
    expect(confused('Soul retches uncontrollably!').type).toBe('realm-message');
    // And a realm that names no such row explains the line and decides nothing.
    const plain = new Classifier(NAMES, undefined, undefined, undefined, (text) =>
      rows.match(text)
    ).classify(line('You retch uncontrollably!')).block;
    expect(plain.type).toBe('realm-message');
  });

  it('explains any other row by its number and role, and decides nothing', () => {
    const block = read('You are healed of 12 damage!');
    expect(block.type).toBe('realm-message');
    expect(block.groups).toMatchObject({ message: '127', role: '2', fills: '12' });
  });

  it('never overrules a frame', () => {
    expect(read('You have been killed!').type).toBe('user-dies');
    expect(read('[HP=74/MA=66]:').type).toBe('status-line');
  });
});

/*
 * themajorbbs wire, 2026-12-10: a monster's hit on another player names the
 * monster behind the server's article, whether or not the room lists it.
 */
describe('a monster’s hit on somebody else', () => {
  // The player it hit is named by the room or the party, which the tracker's test gives it.
  it('names the monster the realm knows', () => {
    expect(
      expectType('The giant rat bites Fatty with its teeth for 4 damage!', 'user-hits')
    ).toMatchObject({ attacker: 'giant rat', damage: '4' });
  });

  it('leaves the attacker out when the realm has no such monster', () => {
    const g = expectType('The red wyvern bites Fatty for 4 damage!', 'user-hits');
    expect(g['attacker']).toBeUndefined();
  });
});

/*
 * Todo 834: a miss between two others whose verb is two words. No capture or
 * log of ours has one (all of them searched 2026-09-26); the line is the
 * fork author's, `The red wyvern swoops down at Fatty!`, with a monster this
 * realm names.
 */
describe('a miss between two others with a two-word verb', () => {
  it('names the monster, not the monster and its verb', () => {
    // The article stays on the name, as the tracker expects and drops.
    expect(expectType('The giant rat swoops down at Fatty!', 'player-misses')).toMatchObject({
      attacker: 'The giant rat',
      target: 'Fatty'
    });
  });

  it('leaves the attacker out when the realm has no such monster', () => {
    const g = expectType('The red wyvern swoops down at Fatty!', 'player-misses');
    expect(g['attacker']).toBeUndefined();
    expect(g['target']).toBe('Fatty');
  });

  it('reads paramud’s miss at another player, which ends in a space', () => {
    // Paramud's wire, 2026-10-08: the server writes a space before the CRLF.
    expect(expectType('The big cave worm lunges at Beanis! ', 'player-misses')).toMatchObject({
      attacker: 'The big cave worm',
      target: 'Beanis'
    });
  });

  it('still names a player swinging at a monster with one verb', () => {
    expect(expectType('Soul swings at giant rat!', 'player-misses')).toMatchObject({
      attacker: 'Soul',
      target: 'giant rat'
    });
  });
});

/* Todo 53: `disarm trap <dir>`'s two answers that end it (`TrapExit.TryDisarm`, source). */
describe('a trap disarmed', () => {
  it('reads the success with its way, and the already-disarmed line without one', () => {
    const done = classify('You successfully disarmed the trap to the northeast.');
    expect(done.type).toBe('trap-disarmed');
    expect(done.groups['direction']).toBe('northeast');
    const already = classify('The trap is already disarmed.');
    expect(already.type).toBe('trap-disarmed');
    expect(already.groups['direction']).toBeUndefined();
  });

  it('leaves a failed pick as a failed pick', () => {
    expect(classify('Your skill fails you this time.').type).toBe('skill-failed');
  });
});

describe('a cast the realm says heals', () => {
  // captures/060: the heal prints no amount, so only the spell's row can say it healed.
  const heals = (spell: string) => spell === 'greater healing';
  const classify = (plain: string) =>
    new Classifier(
      NAMES,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      heals
    ).classify(line(plain, plain)).block;

  it('marks a cast of a healing spell, amount or none', () => {
    expect(classify('Eagle casts greater healing on you!')?.groups['heals']).toBe('yes');
  });

  it('leaves any other cast unmarked', () => {
    expect(classify('Eagle casts bless on you!')?.groups['heals']).toBeUndefined();
  });
});

/*
 * Todo 20261104-2215-01, Rayzor's wire on OCI: message 381's room line for
 * spell 237, read by the miss frame for its shape.
 */
describe("a monster's spell aimed at somebody", () => {
  const book = MessageBook.fromRows(
    parseMessagesCsv(
      [
        'number,kind,line1,line2,line3,spells',
        '381,other,"","The %s spits thick webbing at you!","The %s spits %s at %s!",237',
        '1026,other,"","The %s %s madly at you!","The %s %s madly at %s!",79'
      ].join('\n')
    )
  );
  const names: Record<number, string> = { 237: 'thick webbing', 79: 'lunge' };
  const tabled = (): Classifier =>
    new Classifier(
      { present: () => ['Brakkle'], mob: () => undefined } as never,
      undefined,
      undefined,
      undefined,
      (text) => book.match(text),
      undefined,
      undefined,
      undefined,
      (id) => names[id]
    );

  it('keeps the miss frame and adds the spell a fill names', () => {
    const block = tabled().classify(
      line('The big bola spider spits thick webbing at Brakkle!')
    ).block;
    expect(block).toMatchObject({
      type: 'player-misses',
      groups: { target: 'Brakkle', spell: 'thick webbing', spells: '237', message: '381' }
    });
  });

  it('adds nothing where the row is linked to a spell no fill names', () => {
    const block = tabled().classify(line('The cave bear claws madly at Brakkle!')).block;
    expect(block.type).toBe('player-misses');
    expect(block.groups['spells']).toBeUndefined();
  });
});

// Todo 857: a spell's landing that names neither spell nor caster (orohost wire, soul rip).
describe('a spell landing that names no caster', () => {
  const book = MessageBook.fromRows(
    parseMessagesCsv(
      [
        'number,kind,line1,line2,line3,spells',
        '3087,other,"A strange force rips into %s for %d damage!","A strange force rips into you for %d damage!","A strange force rips into %s for %s damage!",211|5033',
        '2043,other,"Spiritual power strikes %s for %d damage!","Spiritual power strikes you for %d damage!","Spiritual power strikes %s for %s damage!",721|5034'
      ].join('\n')
    )
  );
  const tabled = (): Classifier =>
    new Classifier(
      { present: () => ['big mangy dog'], mob: () => undefined } as never,
      undefined,
      undefined,
      undefined,
      (text) => book.match(text)
    );

  it('keeps the blow and adds the row and its spells', () => {
    const block = tabled().classify(
      line('A strange force rips into big mangy dog for 137 damage!')
    ).block;
    expect(block).toMatchObject({
      type: 'user-hits',
      groups: { message: '3087', spells: '211|5033', damage: '137' }
    });
    expect(block.groups['attacker']).toBeUndefined();
  });

  it("names no attacker from the template's own first word", () => {
    const block = tabled().classify(
      line('Spiritual power strikes big mangy dog for 40 damage!')
    ).block;
    expect(block.type).toBe('user-hits');
    expect(block.groups['spells']).toBe('721|5034');
    expect(block.groups['attacker']).toBeUndefined();
  });

  it('reads the same line as a guessed attacker without the table (the control)', () => {
    const block = new Classifier({
      present: () => ['big mangy dog'],
      mob: () => undefined
    } as never).classify(line('Spiritual power strikes big mangy dog for 40 damage!')).block;
    expect(block.groups['attacker']).toBe('Spiritual');
  });
});

// An area spell's caster line leaves its glued `%s` empty (`Spell.cs:1338`; Cretin, OCI 2026-12-15).
describe("an area spell's landing on the caster's screen", () => {
  const book = MessageBook.fromRows(
    parseMessagesCsv(
      [
        'number,kind,line1,line2,line3,spells',
        '571,other,"A horde of shrieking spirits ravages your %sfoe for %d damage!","A horde of shrieking spirits ravages you for %d damage!","A horde of shrieking spirits sweeps through the room!",287|5024',
        '563,other,"A swirling mana storm%s engulfs your foe for %d damage!","A swirling mana storm engulfs you for %d damage!","A swirling mana storm%s engulfs the room for %s damage!",281'
      ].join('\n')
    )
  );
  const tabled = (): Classifier =>
    new Classifier(
      { present: () => ['large vampire bat'], mob: () => undefined } as never,
      undefined,
      undefined,
      undefined,
      (text) => book.match(text)
    );

  it.each([
    ['A horde of shrieking spirits ravages your foe for 202 damage!', '571', '287|5024'],
    ['A swirling mana storm engulfs your foe for 135 damage!', '563', '281']
  ])('reads %s as the caster line of its row, naming nobody', (text, message, spells) => {
    const block = tabled().classify(line(text)).block;
    expect(block).toMatchObject({ type: 'user-hits', groups: { message, spells, role: '1' } });
    expect(block.groups['target']).toBeUndefined();
    expect(block.groups['attacker']).toBeUndefined();
  });
});

/**
 * Lines Paradigm and themajorbbs sent that nothing read, from the OCI captures
 * of 2026-11, read now through the shipped tables and the shipped realms as a
 * session wires them (`SessionManager`): each one's block, and what it moves.
 */
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { Classifier } from '../Classifier';
import { CharacterTracker } from '../CharacterTracker';
import { actsOf, applyAct, readLine } from '../lineActs';
import { WorldGraph } from '../../world/WorldGraph';
import { loadShippedSentences } from '../../world/ShippedSentences';
import { domainOf, type Block } from '../../../shared/blocks';

const sentences = loadShippedSentences(path.resolve('resources/world'));
const worlds = {
  paradigm: WorldGraph.load(path.resolve('resources/world/paradigm.jsonl.gz')),
  majormud: WorldGraph.load(path.resolve('resources/world/majormud.jsonl.gz'))
};

/** A classifier and tracker on one realm, the room listing `present`. */
function session(realm: keyof typeof worlds, present: string[] = []) {
  const world = worlds[realm];
  const tracker = new CharacterTracker(world);
  const classifier = new Classifier(
    {
      present: () => [...present, ...tracker.current.room.occupants.map((who) => who.name)],
      mob: (name) => world.mob(name),
      self: () => 'Rayzor'
    },
    undefined,
    (text) => sentences.deaths.mobsOf(text),
    (text) => sentences.actions.match(text),
    (text) => sentences.messages.match(text),
    undefined,
    undefined,
    undefined,
    (id) => world.spellById(id)?.name
  );
  let seq = 0;
  const read = (text: string): Block => {
    seq += 1;
    const line = readLine(classifier, { seq, at: seq, text, plain: text, terminator: 'newline' });
    for (const act of actsOf(line)) applyAct(tracker, act);
    return line.block;
  };
  return { read, tracker };
}

/** A room the server completed, listing `also`. */
function room(read: (text: string) => Block, also: string): void {
  read('Dark Hall');
  read(`Also here: ${also}.`);
  read('Obvious exits: north');
}

const names = (tracker: CharacterTracker): string[] =>
  tracker.current.room.occupants.map((who) => who.name);

describe('a monster coming and going in its own words', () => {
  it('reads a movement row whose sentence names no direction as an arrival', () => {
    const { read, tracker } = session('paradigm');
    const block = read('A barrow wight steps out of the shadows!');
    expect(block.type).toBe('mob-arrives-room');
    expect(block.groups).toMatchObject({ mob: 'barrow wight' });
    expect(block.groups['direction']).toBeUndefined();
    expect(names(tracker)).toEqual(['barrow wight']);
  });

  it('names the row’s own monster where the sentence names another', () => {
    const { read } = session('paradigm', ['Champion of Blood']);
    const block = read('As the Champion of Blood falls, a tower of fire whirls about his body!');
    expect(block.groups['mob']).toBe('greater hellion');
  });

  it('reads a monster following the character in as an arrival, never a miss', () => {
    const { read, tracker } = session('paradigm');
    expect(read('The carrion beast charges after you, hissing furiously!')).toMatchObject({
      type: 'mob-arrives-room',
      groups: { mob: 'carrion beast' }
    });
    expect(tracker.current.combat.attackers).toEqual([]);
  });

  // Row 26 is seven rats' (`giant rat`, `really giant rat`, …): the room settles which, or nothing does.
  it('names a row several monsters share only where the room lists one of them', () => {
    const { read, tracker } = session('majormud');
    expect(read('The giant rat creeps in after you!').type).toBe('realm-message');
    expect(tracker.current.combat.attackers).toEqual([]);
    room(read, 'really giant rat');
    expect(read('The giant rat creeps in after you!').groups['mob']).toBe('really giant rat');
  });

  it('reads an article-led arrival into the room only for a monster the realm knows', () => {
    const { read } = session('paradigm');
    expect(read('A buccaneer walks into the room.').type).toBe('mob-arrives-room');
    expect(read('A cold breeze drifts into the room.').type).not.toBe('mob-arrives-room');
  });
});

describe('a death in a sentence about another word', () => {
  it('takes the monster the sentence belongs to out of the room', () => {
    const { read, tracker } = session('paradigm');
    room(read, 'embalmed horror');
    expect(names(tracker)).toEqual(['embalmed horror']);
    const block = read('The dried mummy crumbles before you, its wrappings dropping to the floor.');
    expect(block.type).toBe('mob-dies');
    expect(names(tracker)).toEqual([]);
  });
});

describe('a swing the target answered after a comma', () => {
  it('is a miss between a monster and a player, both of them here', () => {
    const { read, tracker } = session('paradigm');
    room(read, 'embalmed horror');
    for (const line of [
      'The embalmed horror swings at Brakkle, but he dodges out of the way!',
      'The embalmed horror swings at Brakkle with their claws, but he dodges!',
      'The embalmed horror swings at Brakkle, but his armour deflects the blow!'
    ]) {
      const block = read(line);
      expect(block.type, line).toBe('player-misses');
      expect(block.groups, line).toMatchObject({
        attacker: 'embalmed horror',
        target: 'Brakkle'
      });
    }
    expect(names(tracker)).toEqual(expect.arrayContaining(['embalmed horror', 'Brakkle']));
  });

  it('keeps a death that ends in `, and dies` a death', () => {
    const { read } = session('majormud', ['bandit']);
    expect(read('The bandit eyes you evilly, and dies.').type).toBe('mob-dies');
  });

  it('reads this character’s blow turned by armour as a miss, and a negation as the spell missing', () => {
    const { read } = session('majormud', ['king crab', 'embalmed horror']);
    expect(read('Your swipe at king crab hits, but glances off its armour.')).toMatchObject({
      type: 'user-misses',
      groups: { target: 'king crab' }
    });
    expect(read("You negate embalmed horror's cast of breathes!")).toMatchObject({
      type: 'mob-misses',
      groups: { attacker: 'embalmed horror' }
    });
    expect(read("Brakkle negates embalmed horror's cast of breathes!")).toMatchObject({
      type: 'player-misses',
      groups: { attacker: 'embalmed horror', target: 'Brakkle' }
    });
  });
});

describe('a cast, from whoever cast it', () => {
  it('tells this character’s resisted cast from a party member’s', () => {
    const { read } = session('majormud', ['giant rat']);
    expect(read('You attempt to cast harm at giant rat, but the spell is resisted.')).toMatchObject(
      { type: 'spell-resisted', groups: { caster: 'You', spell: 'harm', target: 'giant rat' } }
    );
    expect(read("giant rat resisted Yang's harm.")).toMatchObject({
      type: 'spell-resisted',
      groups: { caster: 'Yang', spell: 'harm' }
    });
  });

  it('reads another player’s fizzle as theirs, never as this character’s `spell-failed`', () => {
    const { read } = session('majormud');
    expect(read('Yang attempted to cast harm, but failed.')).toMatchObject({
      type: 'player-cast-failed',
      groups: { caster: 'Yang', spell: 'harm' }
    });
  });

  it('reads a targetless cast by a monster as no buff of this character’s', () => {
    const { read, tracker } = session('paradigm', ['embalmed horror']);
    expect(read('The embalmed horror casts zeal!')).toMatchObject({
      type: 'spell-cast',
      groups: { caster: 'embalmed horror', spell: 'zeal' }
    });
    expect(tracker.current.buffs).toEqual([]);
    expect(read('orc shaman casts harm on you for 17 damage!').type).not.toBe('spell-cast');
  });
});

describe('damage nobody swung', () => {
  it('reads a room spell hurting a monster as nobody’s blow, never this character’s', () => {
    const { read } = session('paradigm', ['fat salamander']);
    const block = read('fat salamander takes 4 damage from the cold!');
    expect(block.type).toBe('user-hits');
    expect(block.groups).toMatchObject({ target: 'fat salamander', damage: '4', source: 'spell' });
    expect(block.groups['attacker']).toBeUndefined();
  });

  it('reads the same spell on this character as damage taken from the room', () => {
    const { read } = session('paradigm');
    expect(read('You take 12 damage from the poisonous swamp!')).toMatchObject({
      type: 'user-takes-damage',
      groups: { damage: '12', kind: 'poisonous swamp' }
    });
  });
});

describe('who is seen here', () => {
  it('puts a smashed monster and a player changing kit in the room', () => {
    const { read, tracker } = session('majormud');
    expect(read('The coral lobster is smashed to the floor defenseless!').type).toBe('mob-floored');
    expect(read('Yang removes brass lamp!').type).toBe('player-seen');
    expect(read('Yang is looking to the north.').type).toBe('player-seen');
    expect(names(tracker)).toEqual(expect.arrayContaining(['coral lobster', 'Yang']));
  });

  // Rayzor's log, OCI, 2026-12-11 03:19:35 to 03:19:40: Yang came back into the realm beside him.
  it('puts a player the roster lists in the room when they cast', () => {
    const { read, tracker } = session('majormud');
    read('White Marble Corridor');
    read('Obvious exits: south, west');
    read('Yang just entered the Realm.');
    expect(names(tracker)).toEqual([]);
    expect(read('Yang casts protection from evil on Yang!').type).toBe('spell-cast');
    expect(names(tracker)).toEqual(['Yang']);
    // The announced cast puts its monster in the room too.
    read('Yang moves to cast turn undead upon tortured spirit.');
    expect(names(tracker)).toEqual(['Yang', 'tortured spirit']);
  });

  // The positive control is the case above: the same line with Yang on the roster.
  it('leaves a caster the roster does not list, and this character, out of the room', () => {
    const { read, tracker } = session('majormud');
    read('White Marble Corridor');
    read('Obvious exits: south, west');
    expect(read('Yang casts protection from evil on Yang!').type).toBe('spell-cast');
    expect(read('You cast illuminate!').type).toBe('spell-cast');
    expect(names(tracker)).toEqual([]);
  });

  it('reads a bash the room saw work as the door open, not a call for help', () => {
    const { read, tracker } = session('paradigm');
    read('Dark Alley');
    read('Obvious exits: east, closed door west');
    const block = read('You see Festus bash the door to the west.');
    expect(block.type).toBe('door-swings');
    expect(tracker.current.room.exits.find((exit) => exit.direction === 'w')?.note).toBe(
      'open door'
    );
  });

  it('names the door a bash opened by its direction, compass or vertical', () => {
    const { read } = session('paradigm');
    expect(read('You see Festus bash the door to the west.').groups.direction).toBe('west');
    expect(read('You see Festus bash the trap door above you.')).toMatchObject({
      type: 'door-swings',
      groups: { direction: 'above' }
    });
    expect(read('You see Festus bash the door below you.').groups.direction).toBe('below');
    expect(read('You see Festus bash the door to the west you.').type).not.toBe('door-swings');
    expect(read('You see Festus bash the door west.').type).not.toBe('door-swings');
  });
});

describe('coins and items handed over in MajorMUD’s words', () => {
  it('moves the purse and the pack both ways, and takes a toll out', () => {
    const { read } = session('majormud');
    expect(read('You just gave silver bracelet to Yang.')).toMatchObject({
      type: 'user-gives',
      groups: { item: 'silver bracelet', target: 'Yang' }
    });
    expect(read('Rayzor just gave you silver bracelet.').type).toBe('user-given');
    expect(read('You gave Yang 45 platinum')).toMatchObject({
      type: 'user-gives',
      groups: { count: '45', coin: 'platinum' }
    });
    expect(read('Soul gave you 45 platinum').type).toBe('user-given');
    const toll = read('You just paid 5 gold crowns in toll charges.');
    expect(toll).toMatchObject({ type: 'user-gives', groups: { paidFor: 'toll' } });
    expect(toll.groups['target']).toBeUndefined();
  });
});

describe('the BBS around the game', () => {
  it('types the account prompts, the page prompt and the cleanup warning', () => {
    const { read } = session('majormud');
    expect(read('Please enter your User-ID or type "new" to register: ').type).toBe(
      'prompt-username'
    );
    expect(read('Enter your password: ').type).toBe('prompt-password');
    expect(read('(N)onstop, (Q)uit, or (C)ontinue?').type).toBe('output-paused');
    expect(read('down in 5 minutes for the nightly "auto-cleanup"').type).toBe('realm-cleanup');
  });

  it('reads a monster’s shout as the monster’s, outside every talk channel', () => {
    const { read } = session('paradigm');
    const block = read('The cultist sneers and shouts, "Your flesh shall feed the Old One!"');
    expect(block.type).toBe('mob-shouts');
    expect(domainOf(block.type)).toBe('room');
    expect(block.groups).toMatchObject({ mob: 'cultist' });
    expect(block.groups['player']).toBeUndefined();
    // The control: a player's yell is still talk.
    expect(domainOf(read('Soul yells "hi"').type)).toBe('conversation');
  });
});

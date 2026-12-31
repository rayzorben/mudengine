import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { LORE_REPAIRS } from '../loreRepairs';
import { RealmLore, playedKey, realmKey } from '../RealmLore';
import type { WorldGraph } from '../WorldGraph';
import { mobNameCandidates } from '../../../shared/mobs';
import {
  effectKey,
  spellKey,
  SpellMessageBook,
  unnamedEffect
} from '../../../shared/spell-messages';
import { SPAWNS_VERSION } from '../../../shared/spawns';
import { t } from '../../app/i18n';
import { complaint } from './complaint';

/** The realm played, which only refills and kill exp are keyed by (todo 34). */
const PLAYED = (): string => 'orohost:2427';

/** The two rows this realm names. */
const rows: Record<string, { name: string; hp: number; span?: [number, number] }> = {
  'giant rat': { name: 'giant rat', hp: 12 },
  'giant rat king': { name: 'giant rat king', hp: 120 },
  cocoon: { name: 'cocoon', hp: 250, span: [100, 250] }
};

/**
 * A realm that names two monsters. Only the two name accessors are reached for
 * here, so a stub is honest rather than lazy: standing up 55,806 rooms to ask what a giant rat
 * is worth would be testing the file loader again. It undoes a name modifier
 * with the shared rule rather than a second copy of it — what is being checked
 * on this side is *which* accessor the lore asks.
 *
 * Two accessors and one answer: `maximumFor` asks `mobAt`, because the room a
 * monster is standing in resolves a name holding several of the realm's rows
 * to one of them and a bar drawn against the fold's high end is drawn against
 * the wrong row wherever it does; `learnedFor` asks `mobAsPrinted`, because
 * folding a character's fights is a question about spelling and not about
 * where anybody is standing. The stub ignores the room, which is what a name
 * holding one row does too.
 */
const named = (name: string) =>
  mobNameCandidates(name)
    .map((candidate) => rows[candidate])
    .find((row) => row !== undefined);
/*
 * And `mob` is the exact one — no modifier undone — because it is what says a
 * leading word *is* a modifier: `answersTo` drops it only where the realm
 * knows the shorter name and not the longer. The classifier asks the same
 * accessor, and a lore that filed a sentence by a rule the classifier does not
 * share would file it where the classifier cannot read it.
 */
const world = {
  mobAt: named,
  mobAsPrinted: named,
  mob: (name: string) => rows[name.trim().toLowerCase()]
} as unknown as WorldGraph;

let dir: string;
let file: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-lore-'));
  file = path.join(dir, 'mob-lore.json');
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

/** Writes eagerly, which is what a test wants and a fight does not. */
const store = (notify?: (message: string) => void): RealmLore =>
  new RealmLore({ file, saveDelayMs: 0, ...(notify ? { notify } : {}) });

/*
 * And the regeneration figure is asked the same way (2026-09-10). The two are
 * read together in one estimate — `combat.healthFor` corrects a maximum by
 * what the monster healed back — so a maximum from row 224 corrected by row
 * 2204's regeneration is a bar drawn from two different monsters. `gnoll
 * scout` folds to 168 a tick; row 224's own figure is 8.
 */
describe('the two halves of the health estimate ask the same question', () => {
  const byRoom = {
    mobAt: (name: string, from: string | null) =>
      name !== 'gnoll scout'
        ? undefined
        : from === '1/1'
          ? { hp: 100, regen: 8 }
          : { hp: 830, regen: 168 },
    mobAsPrinted: () => undefined
  } as unknown as WorldGraph;

  it('resolves the regeneration by the room, as the maximum beside it is', () => {
    const lore = store().forRealm('gmud.sqlite', byRoom, PLAYED);
    expect(lore.regenFor('gnoll scout', '1/1')).toBe(8);
    // No room, or one that cannot tell the rows apart: the fold, as before.
    expect(lore.regenFor('gnoll scout')).toBe(168);
    expect(lore.maximumFor('gnoll scout', '1/1').max).toBe(100);
  });
});

describe('what is known about a monster', () => {
  it('answers from the realm data where the realm speaks', () => {
    const lore = store().forRealm('gmud.sqlite', world, PLAYED);
    expect(lore.maximumFor('The Giant Rat')).toEqual({ max: 12, source: 'realm', span: null });
  });

  /*
   * The wire prints `large giant rat`; the `Monsters` row is `giant rat`. A
   * modifier is common on the live realm, so an exact lookup here would fall
   * through to what fighting has taught for most monsters — a tally and no bar
   * for something the shipped realm knows the number for.
   */
  it('sees through the modifier the server hangs off a name', () => {
    const lore = store().forRealm('gmud.sqlite', world, PLAYED);
    expect(lore.maximumFor('large giant rat')).toEqual({ max: 12, source: 'realm', span: null });
  });

  /* The realm is exact; learning is a bound. A bound never outranks a number. */
  it('lets the realm data outrank anything fighting taught', () => {
    const lore = store().forRealm('gmud.sqlite', world, PLAYED);
    lore.observe('giant rat', { damage: 400, killed: true, at: 1 });
    expect(lore.maximumFor('giant rat').source).toBe('realm');
    expect(lore.maximumFor('giant rat').max).toBe(12);
  });

  it('carries the span for a name the realm data is unsure about', () => {
    const lore = store().forRealm('gmud.sqlite', world, PLAYED);
    expect(lore.maximumFor('cocoon').span).toEqual([100, 250]);
  });

  /*
   * The common case on any realm this client does not ship. Nothing knows, and
   * saying so is what stops a bar being drawn against a number nobody has.
   */
  it('knows nothing about a monster nothing has taught it', () => {
    const lore = store().forRealm('gmud.sqlite', world, PLAYED);
    expect(lore.maximumFor('grue')).toEqual({ max: null, source: null, span: null });
  });

  it('answers from what fighting taught, once something has died', () => {
    const lore = store().forRealm('gmud.sqlite', world, PLAYED);
    lore.observe('grue', { damage: 300, killed: false, at: 1 });
    // Still standing after 300 is a floor, not a maximum, and not a bar.
    expect(lore.maximumFor('grue').max).toBeNull();
    lore.observe('grue', { damage: 420, killed: true, at: 2 });
    expect(lore.maximumFor('grue')).toEqual({ max: 420, source: 'learned', span: null });
  });
});

describe('keeping what was learned', () => {
  it('writes what it learned and reads it back', () => {
    const first = store();
    first
      .forRealm('gmud.sqlite', world, PLAYED)
      .observe('grue', { damage: 420, killed: true, at: 2 });
    first.flush();

    expect(store().forRealm('gmud.sqlite', world, PLAYED).maximumFor('grue').max).toBe(420);
  });

  it('keeps the refills it timed per realm and reads them back', () => {
    const first = store();
    const view = first.forRealm('gmud.sqlite', world, PLAYED);
    view.observeRefill(
      { room: '1/2156', seconds: 32, names: ['cave bear'], lair: true, made: false },
      5
    );
    view.observeRefill(
      { room: '1/2156', seconds: 19, names: ['cave bear'], lair: true, made: true },
      6
    );
    first.flush();

    const again = store();
    expect(again.forRealm('gmud.sqlite', world, PLAYED).spawnsAt('1/2156')).toEqual({
      refills: [32, 19],
      seen: { 'cave bear': 2 },
      at: 6,
      v: SPAWNS_VERSION,
      made: 1
    });
    expect(again.forRealm('other.sqlite', world, PLAYED).spawnsAt('1/2156')).toBeNull();
  });

  /* Todo 34: Paradigm's PvE and PvP run one world file behind one address. */
  it('keeps refills and kill exp to the realm played, and the monsters to the world', () => {
    const lore = store();
    const pve = lore.forRealm('gmud.sqlite', world, () => 'paramud:2323/Paradigm PVE');
    const pvp = lore.forRealm('gmud.sqlite', world, () => 'paramud:2323/Paradigm PVP');
    pve.observeRefill(
      { room: '1/2156', seconds: 32, names: ['cave bear'], lair: true, made: false },
      5
    );
    pve.observeKillExp?.('giant rat', 40, 5);
    pve.observe('grue', { damage: 420, killed: true, at: 5 });
    expect(pve.spawnsAt('1/2156')).not.toBeNull();
    expect(pvp.spawnsAt('1/2156')).toBeNull();
    expect(pve.killExpFor('giant rat')).toBe(40);
    expect(pvp.killExpFor('giant rat')).toBeNull();
    expect(pvp.maximumFor('grue').max).toBe(420);
  });

  /*
   * How much health a giant rat has is a fact about the *world*. Four
   * characters on one realm share what any of them learns; a character that
   * switches realms does not carry the old realm's monsters with it.
   */
  it('keeps one realm’s monsters out of another’s', () => {
    const lore = store();
    lore
      .forRealm('gmud.sqlite', world, PLAYED)
      .observe('grue', { damage: 420, killed: true, at: 2 });
    lore.flush();

    const reopened = store();
    expect(reopened.forRealm('gmud.sqlite', undefined, PLAYED).maximumFor('grue').max).toBe(420);
    expect(reopened.forRealm('paradigm.mdb', undefined, PLAYED).maximumFor('grue').max).toBeNull();
  });

  it('does not touch the disk when nothing was learned', () => {
    const lore = store();
    const realm = lore.forRealm('gmud.sqlite', world, PLAYED);
    realm.observe('grue', { damage: 300, killed: false, at: 2 });
    lore.flush();
    const stamp = fs.statSync(file).mtimeMs;

    // A lower floor than the one already recorded teaches nothing, so there is
    // nothing to write — `learn` returns its input and identity decides.
    realm.observe('grue', { damage: 100, killed: false, at: 3 });
    lore.flush();
    expect(fs.statSync(file).mtimeMs).toBe(stamp);
  });

  /*
   * It is somebody's file and it could have been edited. Starting again from
   * empty would silently discard everything a hundred fights taught, so
   * learning is suspended and said out loud instead — the alternative is a
   * client that quietly stopped learning.
   */
  it('refuses to overwrite a file it cannot parse, and says so', () => {
    fs.writeFileSync(file, '{ this is not json');
    const said: string[] = [];
    const lore = store((message) => said.push(message));

    lore
      .forRealm('gmud.sqlite', world, PLAYED)
      .observe('grue', { damage: 420, killed: true, at: 2 });
    lore.flush();

    expect(said).toContain(
      t('notices.world.lore.parseSuspended', {
        fileName: path.basename(file),
        message: complaint(() => JSON.parse('{ this is not json'))
      })
    );
    expect(fs.readFileSync(file, 'utf8')).toBe('{ this is not json');
  });

  it('learns to disk again once a file it could not parse is removed', () => {
    fs.writeFileSync(file, '{ this is not json');
    const lore = store();
    const realm = lore.forRealm('gmud.sqlite', world, PLAYED);
    realm.observe('grue', { damage: 420, killed: true, at: 2 });
    lore.flush();
    expect(fs.readFileSync(file, 'utf8')).toBe('{ this is not json');

    fs.rmSync(file);
    realm.observe('ghost', { damage: 400, killed: true, at: 3 });
    lore.flush();

    const reread = store().forRealm('gmud.sqlite', world, PLAYED);
    expect(reread.learnedFor('grue')?.kills).toBe(1);
    expect(reread.learnedFor('ghost')?.kills).toBe(1);
  });

  it('ignores an entry with nothing usable in it', () => {
    fs.writeFileSync(
      file,
      JSON.stringify({ v: 1, realms: { 'gmud.sqlite': { grue: {}, ghost: { kill: 'lots' } } } })
    );
    const lore = store().forRealm('gmud.sqlite', world, PLAYED);
    expect(lore.maximumFor('grue').max).toBeNull();
    expect(lore.maximumFor('ghost').max).toBeNull();
  });

  it('starts from nothing when there is no file yet', () => {
    expect(store().forRealm('gmud.sqlite', world, PLAYED).maximumFor('grue').max).toBeNull();
  });
});

/* The key becomes a filename's worth of characters and nothing else: a realm
   named after a path must not be able to grow keys that are really paths. */
describe('how a monster dies', () => {
  it('learns the sentence once, says so, persists it and answers it back', () => {
    const said: string[] = [];
    const realm = store((message) => said.push(message));
    const lore = realm.forRealm('gmud.sqlite', undefined, PLAYED);
    lore.observeDeath?.('The Mutant', 'The mutant sighs softy, and dies!', 5);
    lore.observeDeath?.('mutant', 'The mutant sighs softy, and dies!', 9);
    expect(said).toHaveLength(1);
    expect(said[0]).toContain('mutant');
    expect(lore.deathOf?.('The mutant sighs softy, and dies!')).toEqual(['mutant']);
    expect(lore.deathOf?.('The mutant growls.')).toEqual([]);

    realm.flush();
    const file = JSON.parse(fs.readFileSync(path.join(dir, 'mob-lore.json'), 'utf8'));
    expect(file.deaths[realmKey('gmud.sqlite')]['mutant']).toEqual({
      text: 'The mutant sighs softy, and dies!',
      at: 5
    });

    const again = store().forRealm('gmud.sqlite', undefined, PLAYED);
    expect(again.deathOf?.('The mutant sighs softy, and dies!')).toEqual(['mutant']);
    // Another realm learned nothing.
    expect(
      store()
        .forRealm('paradigm.sqlite', undefined, PLAYED)
        .deathOf?.('The mutant sighs softy, and dies!')
    ).toEqual([]);
  });

  /*
   * The sentence is the monster **type**'s (`MobType.DeathMessage.Line3`) and
   * the room hangs a per-instance modifier on the name it prints. Filed under
   * that spelling, the one sentence four monsters of a row share resolved to
   * whichever of them died last — and the classifier reads a single answer as
   * *the* monster that died. Live, 2026-09-14: the large dark monk died, the
   * sentence named the small one, the small one left the room and the corpse
   * stayed in it.
   */
  it('files the sentence under the realm’s own row, not the room’s spelling', () => {
    const realm = store();
    const lore = realm.forRealm('gmud.sqlite', world, PLAYED);
    lore.observeDeath?.('thin giant rat', 'The giant rat squeals, and dies.', 5);
    expect(lore.deathOf?.('The giant rat squeals, and dies.')).toEqual(['giant rat']);

    realm.flush();
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    expect(Object.keys(saved.deaths[realmKey('gmud.sqlite')])).toEqual(['giant rat']);
  });

  /* `giant rat king` is a row of its own, so its leading words are no modifier. */
  it('leaves a name the realm gives its own row alone', () => {
    const lore = store().forRealm('gmud.sqlite', world, PLAYED);
    lore.observeDeath?.('giant rat king', 'The rat king shrieks, and dies.', 5);
    expect(lore.deathOf?.('The rat king shrieks, and dies.')).toEqual(['giant rat king']);
  });

  /* And what a client filed under the room's spelling before this goes with
     the first kill that files the row — it says nothing the row does not. */
  it('drops an entry already filed under a modifier of the row', () => {
    fs.writeFileSync(
      file,
      JSON.stringify({
        v: 1,
        realms: {},
        deaths: {
          [realmKey('gmud.sqlite')]: {
            'thin giant rat': { text: 'The giant rat squeals, and dies.', at: 1 }
          }
        }
      })
    );
    const realm = store();
    const lore = realm.forRealm('gmud.sqlite', world, PLAYED);
    lore.observeDeath?.('fat giant rat', 'The giant rat squeals, and dies.', 5);
    expect(lore.deathOf?.('The giant rat squeals, and dies.')).toEqual(['giant rat']);

    realm.flush();
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    expect(Object.keys(saved.deaths[realmKey('gmud.sqlite')])).toEqual(['giant rat']);
  });

  /* Two rows may share one record, and an answer naming one of them is a
     guess. The room settles which, or nothing does. */
  it('answers with every monster a sentence was learned for', () => {
    const lore = store().forRealm('gmud.sqlite', world, PLAYED);
    lore.observeDeath?.('giant rat', 'The rodent expires.', 5);
    lore.observeDeath?.('cocoon', 'The rodent expires.', 6);
    expect(lore.deathOf?.('The rodent expires.')).toEqual(['giant rat', 'cocoon']);
  });
});

describe('the key a realm’s monsters are stored under', () => {
  it('reduces anything to a plain name', () => {
    expect(realmKey('GMUD 2023.sqlite')).toBe('gmud-2023.sqlite');
    expect(realmKey('../../etc/passwd')).toBe('etc-passwd');
    expect(realmKey('   ')).toBe('unknown');
  });
});

describe('the record, whole, for a card', () => {
  /* `maximumFor` is the decision and prefers the realm; this is what fighting
     taught, kept even where the realm speaks -- "seen to survive 20 against a
     realm figure of 12" is the sentence that decides whether to trust the bar. */
  it('is null before anything is learned, and the entry afterwards, realm figure or not', () => {
    const lore = store().forRealm(realmKey('test'), world, PLAYED);
    expect(lore.learnedFor('giant rat')).toBeNull();
    lore.observe('giant rat', { damage: 20, killed: false, at: 1 });
    lore.observe('giant rat', { damage: 14, killed: true, at: 2 });
    expect(lore.learnedFor('giant rat')).toMatchObject({ kill: 14, survived: 20, kills: 1 });
    expect(lore.maximumFor('giant rat')).toMatchObject({ max: 12, source: 'realm' });
  });

  /* `observe` files under the printed name, modifier and all; the card asks by
     the table's bare name. The record has to be reachable from the bare name or
     the fights with a `small` one are evidence nothing can read. */
  it('gathers every printed spelling that resolves to the asked name', () => {
    const lore = store().forRealm(realmKey('test'), world, PLAYED);
    lore.observe('small giant rat', { damage: 9, killed: true, at: 1 });
    lore.observe('giant rat', { damage: 30, killed: false, at: 2 });
    lore.observe('large giant rat', { damage: 11, killed: true, at: 3 });
    expect(lore.learnedFor('giant rat')).toEqual({ kill: 9, survived: 30, kills: 2, at: 3 });
    // Asked with a modifier, it is the same realm monster, and answers as one.
    expect(lore.learnedFor('small giant rat')).toMatchObject({ kill: 9, kills: 2 });
    expect(lore.learnedFor('cave bear')).toBeNull();
    // A rat king the realm names is its own monster: first hit, not any rung.
    lore.observe('giant rat king', { damage: 200, killed: false, at: 4 });
    expect(lore.learnedFor('giant rat')).toMatchObject({ kills: 2, survived: 30 });
    expect(lore.learnedFor('giant rat king')).toMatchObject({ survived: 200, kills: 0 });
  });
});

/*
 * The slot half: what listings have printed for each `Worn` code, per realm,
 * kept in the same file as the monsters and read back the same way.
 */
describe('what the listing calls a worn slot', () => {
  it('answers the word once a listing has taught the code, and persists it', () => {
    const first = store();
    const lore = first.forRealm('Test Realm', world, PLAYED);
    expect(lore.slotWordsFor(5)).toEqual([]);
    lore.observeSlot(5, 'Feet', 1_000);
    expect(lore.slotWordsFor(5)).toEqual(['Feet']);
    first.flush();

    const again = store().forRealm('Test Realm', world, PLAYED);
    expect(again.slotWordsFor(5)).toEqual(['Feet']);
    const written = JSON.parse(fs.readFileSync(file, 'utf8')) as {
      slots: Record<string, Record<string, { words: string[] }>>;
    };
    expect(written.slots['test-realm']?.['5']?.words).toEqual(['Feet']);
  });

  /*
   * Both words are kept and neither is the answer. The caller reads the length:
   * one word is the server's, several is a code that does not decide the word
   * on this realm, and none at all is what lets the realm file's own reading
   * stand in (`CharacterTracker.slotOf`).
   */
  it('keeps both words for one code rather than choosing', () => {
    const lore = store().forRealm('Test Realm', world, PLAYED);
    lore.observeSlot(5, 'Feet', 1_000);
    lore.observeSlot(5, 'Boots', 1_001);
    expect(lore.slotWordsFor(5)).toEqual(['Boots', 'Feet']);
  });

  it('keeps one realm’s words out of another’s', () => {
    const one = store();
    one.forRealm('One', world, PLAYED).observeSlot(2, 'Head', 1_000);
    expect(one.forRealm('Two', world, PLAYED).slotWordsFor(2)).toEqual([]);
  });

  it('does not touch the disk for a word it already knows', () => {
    const lore = store();
    const view = lore.forRealm('Test Realm', world, PLAYED);
    view.observeSlot(5, 'Feet', 1_000);
    lore.flush();
    const before = fs.statSync(file).mtimeMs;
    const size = fs.statSync(file).size;
    view.observeSlot(5, 'Feet', 2_000);
    // Written at once after the flush, so a write it did make is on disk below.
    lore.save();
    expect(fs.statSync(file).size).toBe(size);
    expect(fs.statSync(file).mtimeMs).toBe(before);
  });
});

/*
 * What the wire teaches about a spell's sentences is kept per realm beside
 * the monster health, and said out loud each time, because a persisted
 * sentence that ends a shield is a decision somebody must be able to read.
 */
describe('the spell sentences a realm taught', () => {
  const shipped = SpellMessageBook.fromRows([
    { spell: 'bless', start: 'You feel lucky!', stop: 'The effects of bless wear off!' }
  ]);

  it('learns where the shipped table is silent, persists, and reads back', () => {
    const said: string[] = [];
    const realm = store((message) => said.push(message));
    const lore = realm.spellsFor('gmud.sqlite', shipped);
    lore.learn('strange glow', 'start', 'You shimmer with a strange light.', 5);
    lore.learn('strange glow', 'stop', 'The strange light fades.', 65);
    // The shipped table already speaks for bless.
    lore.learn('bless', 'stop', 'You feel less lucky.', 70);
    expect(said).toHaveLength(2);
    expect(said[0]).toContain('strange glow');
    expect(said[0]).toContain('You shimmer with a strange light.');

    expect(lore.match('You shimmer with a strange light.')).toEqual({
      starts: ['strange glow'],
      stops: []
    });
    expect(lore.match('You feel lucky!')?.starts).toEqual(['bless']);
    expect(lore.stopOf('bless')).toBe('The effects of bless wear off!');

    realm.flush();
    const file = JSON.parse(fs.readFileSync(path.join(dir, 'mob-lore.json'), 'utf8'));
    expect(file.spells[realmKey('gmud.sqlite')]['strange glow']).toEqual({
      start: { text: 'You shimmer with a strange light.', at: 5 },
      stop: { text: 'The strange light fades.', at: 65 }
    });

    const again = store().spellsFor('gmud.sqlite', shipped);
    expect(again.startOf('strange glow')).toBe('You shimmer with a strange light.');
    expect(again.stopOf('strange glow')).toBe('The strange light fades.');
    // Another realm learned nothing.
    expect(store().spellsFor('paradigm.sqlite', shipped).startOf('strange glow')).toBeNull();
  });

  it('takes a lesson back, and says so', () => {
    const said: string[] = [];
    const realm = store((message) => said.push(message));
    const lore = realm.spellsFor('gmud.sqlite', shipped);
    lore.learn('strange glow', 'start', 'You shimmer with a strange light.', 5);
    lore.learn('strange glow', 'stop', 'The room grows quiet.', 65);
    lore.unlearn('strange glow', 'stop');
    lore.unlearn('strange glow', 'stop');
    expect(said).toHaveLength(3);
    expect(said[2]).toContain('The room grows quiet.');
    expect(lore.stopOf('strange glow')).toBeNull();
    expect(lore.startOf('strange glow')).toBe('You shimmer with a strange light.');

    realm.flush();
    const file = JSON.parse(fs.readFileSync(path.join(dir, 'mob-lore.json'), 'utf8'));
    expect(file.spells[realmKey('gmud.sqlite')]['strange glow']).toEqual({
      start: { text: 'You shimmer with a strange light.', at: 5 }
    });
  });
});

/*
 * What a realm works out about a spell it cannot name — todo 00, 2026-09-12.
 * Kept beside the monster health for the same reason: what a monster's spell
 * does is a fact about the world, not about whoever it landed on.
 */
describe('the effects a realm could not name', () => {
  const shipped = SpellMessageBook.fromRows([
    { spell: 'bless', start: 'You feel lucky!', stop: 'The effects of bless wear off!' }
  ]);

  it('remembers the sheet’s verdict and what the effect turned out to cause', () => {
    const said: string[] = [];
    const realm = store((message) => said.push(message));
    const effects = realm.spellsFor('gmud.sqlite', shipped).effects;

    expect(effects.seen('You are enveloped in a green jelly!')).toBeNull();
    effects.lasting('You are enveloped in a green jelly!', 'yes', 5);
    effects.causes('You are enveloped in a green jelly!', 'poisoned', 'suspected');
    effects.causes('You are enveloped in a green jelly!', 'poisoned', 'confirmed');
    // A verdict is reached once: the confirmed reading is not walked back.
    effects.causes('You are enveloped in a green jelly!', 'poisoned', 'suspected');
    // And a sentence the sheet declined is written down as the refusal it is.
    effects.lasting('You are poisoned!', 'no', 9);
    expect(said).toHaveLength(4);
    expect(said[3]).toContain('You are poisoned!');

    expect(effects.seen('  You  are enveloped in a GREEN jelly!  ')).toEqual({
      text: 'You are enveloped in a green jelly!',
      at: 5,
      lasting: 'yes',
      causes: { poisoned: 'confirmed' }
    });

    realm.flush();
    const file = JSON.parse(fs.readFileSync(path.join(dir, 'mob-lore.json'), 'utf8'));
    expect(file.effects[realmKey('gmud.sqlite')]).toEqual({
      'you are enveloped in a green jelly!': {
        text: 'You are enveloped in a green jelly!',
        at: 5,
        lasting: 'yes',
        causes: { poisoned: 'confirmed' }
      },
      'you are poisoned!': { text: 'You are poisoned!', at: 9, lasting: 'no' }
    });

    const again = store().spellsFor('gmud.sqlite', shipped).effects;
    expect(again.seen('You are poisoned!')?.lasting).toBe('no');
    // Another realm worked nothing out.
    expect(
      store().spellsFor('paradigm.sqlite', shipped).effects.seen('You are poisoned!')
    ).toBeNull();
  });

  // Soul on MajorBBS was told what Yang's wire taught on Paradigm (2026-12-30).
  it('tells only the character whose wire taught it', () => {
    const told: Array<string | null> = [];
    const realm = new RealmLore({
      file,
      saveDelayMs: 0,
      notify: (_, session) => told.push(session)
    });
    realm.spellsFor('gmud.sqlite', shipped, 'yang').effects.lasting('You glow!', 'yes', 1);
    realm.forRealm('gmud.sqlite', world, PLAYED, 'yin').observeDeath?.('grue', 'The grue dies.', 2);
    expect(told).toEqual(['yang', 'yin']);
  });

  it('drops a cause the wire contradicted rather than weakening it', () => {
    const realm = store();
    const effects = realm.spellsFor('gmud.sqlite', shipped).effects;
    effects.lasting('You are covered in acid!', 'yes', 1);
    effects.causes('You are covered in acid!', 'blind', 'suspected');
    effects.causes('You are covered in acid!', 'blind', null);
    expect(effects.seen('You are covered in acid!')?.causes).toBeUndefined();
  });

  it('records nothing against a sentence the sheet has not vouched for', () => {
    const realm = store();
    const effects = realm.spellsFor('gmud.sqlite', shipped).effects;
    effects.causes('You are poisoned!', 'poisoned', 'suspected');
    expect(effects.seen('You are poisoned!')).toBeNull();
  });
});

/*
 * Todo 820: an attack spell the wire answered instantly (`AttackSpells.
 * noteInstant`) is the realm's fact, kept beside the death sentences, by the
 * realm's name for the spell, so the misjudged opening is paid once per realm.
 */
describe('the attack spells a realm answered instantly', () => {
  it('persists by the realm’s spell name, per realm, and reads back', () => {
    const lore = store();
    lore.forRealm('gmud.sqlite', world, PLAYED).observeInstantSpell('Hold Person ', 7);
    lore.flush();
    const file = JSON.parse(fs.readFileSync(path.join(dir, 'mob-lore.json'), 'utf8'));
    expect(file.instants[realmKey('gmud.sqlite')]).toEqual({ 'hold person': { at: 7 } });

    const again = store();
    expect(again.forRealm('gmud.sqlite', world, PLAYED).isInstantSpell('hold person')).toBe(true);
    // The control: a spell never answered instantly is not.
    expect(again.forRealm('gmud.sqlite', world, PLAYED).isInstantSpell('harm')).toBe(false);
    // Another realm learned nothing.
    expect(again.forRealm('paradigm.sqlite', world, PLAYED).isInstantSpell('hold person')).toBe(
      false
    );
  });

  it('does not touch the disk for a spell it already holds', () => {
    const lore = store();
    lore.forRealm('gmud.sqlite', world, PLAYED).observeInstantSpell('hold person', 7);
    lore.flush();
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('"at": 7', '"at": 8'));
    const again = store();
    again.forRealm('gmud.sqlite', world, PLAYED).observeInstantSpell('hold person', 9);
    again.flush();
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).instants['gmud.sqlite']).toEqual({
      'hold person': { at: 8 }
    });
  });

  it('forgets a lesson the wire contradicted, on disk too', () => {
    const lore = store();
    const realm = lore.forRealm('gmud.sqlite', world, PLAYED);
    realm.observeInstantSpell('hold person', 7);
    realm.observeInstantSpell('slow', 7);
    realm.forgetInstantSpell('Hold Person');
    lore.flush();
    const again = store().forRealm('gmud.sqlite', world, PLAYED);
    expect(again.isInstantSpell('hold person')).toBe(false);
    // The control: the other lesson stands.
    expect(again.isInstantSpell('slow')).toBe(true);
  });

  it('is forgotten by the player’s reset of realm lore, deleting the file', () => {
    const lore = store();
    lore.forRealm('gmud.sqlite', world, PLAYED).observeInstantSpell('hold person', 7);
    lore.flush();
    fs.rmSync(file);
    expect(store().forRealm('gmud.sqlite', world, PLAYED).isInstantSpell('hold person')).toBe(
      false
    );
  });
});

/*
 * `Your spell has no effect on <monster>.` is the realm's fact (2026-10-06):
 * the server asks only the monster's type row and the spell, so it is kept
 * under the row name and holds for every size of the monster.
 */
describe('the spells a realm said have no effect on a monster', () => {
  it('persists under the row name, per realm, and reads back', () => {
    const lore = store();
    lore.forRealm('gmud.sqlite', world, PLAYED).observeNoEffect('Harm', 'big giant rat', 7);
    lore.flush();
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).noEffects['gmud.sqlite']).toEqual({
      'giant rat': { harm: 7 }
    });
    const again = store().forRealm('gmud.sqlite', world, PLAYED);
    expect(again.hasNoEffect('harm', 'fat giant rat')).toBe(true);
    // The controls: another spell, another monster, another realm.
    expect(again.hasNoEffect('magic missile', 'giant rat')).toBe(false);
    expect(again.hasNoEffect('harm', 'cave bear')).toBe(false);
    expect(
      store().forRealm('paradigm.sqlite', world, PLAYED).hasNoEffect('harm', 'giant rat')
    ).toBe(false);
  });

  it('counts a change, and not a repeat, for a price to key on', () => {
    const realm = store().forRealm('gmud.sqlite', world, PLAYED);
    const start = realm.noEffectChanges();
    realm.observeNoEffect('harm', 'giant rat', 7);
    const kept = realm.noEffectChanges();
    expect(kept).toBeGreaterThan(start);
    realm.observeNoEffect('harm', 'giant rat', 8);
    expect(realm.noEffectChanges()).toBe(kept);
    realm.forgetNoEffect('harm', 'giant rat');
    expect(realm.noEffectChanges()).toBeGreaterThan(kept);
  });

  it('forgets one the wire took back, on disk too', () => {
    const lore = store();
    const realm = lore.forRealm('gmud.sqlite', world, PLAYED);
    realm.observeNoEffect('harm', 'giant rat', 7);
    realm.observeNoEffect('cause light wounds', 'giant rat', 7);
    realm.forgetNoEffect('harm', 'thin giant rat');
    lore.flush();
    const again = store().forRealm('gmud.sqlite', world, PLAYED);
    expect(again.hasNoEffect('harm', 'giant rat')).toBe(false);
    expect(again.hasNoEffect('cause light wounds', 'giant rat')).toBe(true);
  });
});

/*
 * Todo 131: before the fix a refusal could be filed under the wrong spell, and
 * nothing in the file says who cast. The repair drops every entry, once,
 * says how many, and records that it ran.
 */
describe('the repairs a file is given once', () => {
  const before = Date.UTC(2026, 9, 14);
  const writeOld = (): void =>
    fs.writeFileSync(
      file,
      JSON.stringify({
        v: 1,
        realms: {},
        noEffects: {
          paradigm: { 'acid slime': { harm: before }, gravedigger: { harm: before } },
          'gmud.zip': { 'acid slime': { harm: before } }
        }
      })
    );

  it('drops what the misread wrote, says so, and keeps a later lesson', () => {
    writeOld();
    const said: string[] = [];
    const lore = store((message) => said.push(message));
    const paradigm = lore.forRealm('paradigm', world, PLAYED);
    expect(paradigm.hasNoEffect('harm', 'gravedigger')).toBe(false);
    expect(lore.forRealm('gmud.zip', world, PLAYED).hasNoEffect('harm', 'acid slime')).toBe(false);
    expect(said).toEqual([t('notices.world.lore.noEffectMisread.many', { count: 3 })]);
    lore.flush();
    const written = JSON.parse(fs.readFileSync(file, 'utf8'));
    expect(written.repaired).toEqual(LORE_REPAIRS.map((step) => step.id));
    expect(written.noEffects ?? {}).toEqual({});

    // Positive control: the step ran, and a second load leaves an entry of any age alone.
    fs.writeFileSync(
      file,
      JSON.stringify({ ...written, noEffects: { paradigm: { gravedigger: { harm: before } } } })
    );
    const again: string[] = [];
    const reread = store((message) => again.push(message));
    expect(reread.forRealm('paradigm', world, PLAYED).hasNoEffect('harm', 'gravedigger')).toBe(
      true
    );
    expect(again).toEqual([]);
  });

  // The OCI file, 2026-12-23: the rank line beside a real effect, which stays.
  it('drops the party rank kept as a spell effect, and keeps a real one', () => {
    const rank = 'You are in the front rank of your group.';
    const jelly = 'You are enveloped in a green jelly!';
    const row = (text: string): object => ({ text, at: before, lasting: 'yes' });
    const spell = (text: string): object => ({ start: { text, at: before } });
    fs.writeFileSync(
      file,
      JSON.stringify({
        v: 1,
        realms: {},
        effects: {
          'gmud.zip': { [effectKey(rank)]: row(rank), [effectKey(jelly)]: row(jelly) }
        },
        spells: {
          'gmud.zip': {
            [spellKey(unnamedEffect(rank))]: spell(rank),
            [spellKey(unnamedEffect(jelly))]: spell(jelly)
          }
        }
      })
    );
    const said: string[] = [];
    const spells = store((message) => said.push(message)).spellsFor(
      'gmud.zip',
      SpellMessageBook.fromRows([])
    );
    expect(said).toEqual([t('notices.world.lore.rankLineAsEffect.many', { count: 2 })]);
    expect(spells.match(rank)).toBeNull();
    expect(spells.effects.seen(rank)).toBeNull();
    expect(spells.match(jelly)?.starts).toEqual([spellKey(unnamedEffect(jelly))]);
    expect(spells.effects.seen(jelly)?.lasting).toBe('yes');
  });
});

/*
 * Todo 70: what a realm pays for a kill is not the database's figure (Paradigm
 * paid 300 for a cave bear rated 100), so a solo kill's figure is kept per
 * realm, under the realm's own row name.
 */
describe('what a realm pays for a kill', () => {
  it('keeps the last solo kill under the row name, per realm, and reads it back', () => {
    const lore = store();
    lore.forRealm('gmud.sqlite', world, PLAYED).observeKillExp?.('big giant rat', 27, 7);
    lore.flush();
    expect(
      JSON.parse(fs.readFileSync(file, 'utf8')).killExp[playedKey('gmud.sqlite', PLAYED())]
    ).toEqual({
      'giant rat': { exp: 27, at: 7 }
    });
    const again = store().forRealm('gmud.sqlite', world, PLAYED);
    expect(again.killExpFor('giant rat')).toBe(27);
    expect(again.killExpFor('fat giant rat')).toBe(27);
    expect([...again.allKillExp()]).toEqual([['giant rat', 27]]);
    // Another realm learned nothing.
    expect(store().forRealm('paradigm.sqlite', world, PLAYED).killExpFor('giant rat')).toBeNull();
  });

  it('keeps nothing from a kill that paid nothing', () => {
    const lore = store();
    lore.forRealm('gmud.sqlite', world, PLAYED).observeKillExp?.('giant rat', 0, 7);
    expect(lore.forRealm('gmud.sqlite', world, PLAYED).killExpFor('giant rat')).toBeNull();
  });
});

/*
 * What a realm's rounds measured (todos 121, 123) is the realm played's: harm
 * once a round on paramud where its energy buys two.
 */
describe("what a realm's rounds measured", () => {
  it('persists per realm played, reads back, and counts only past the least rounds', () => {
    const lore = store();
    const realm = lore.forRealm('gmud.sqlite', world, PLAYED);
    for (let i = 0; i < 29; i++) realm.observeRound('casts', 'harm', 1);
    expect(realm.measuredRounds()).toBeNull();
    realm.observeRound('casts', 'harm', 2);
    realm.observeRound('swings', 'bash@3.402', 3);
    expect(realm.measuredRounds()?.casts['harm']).toBeCloseTo(31 / 30, 6);
    lore.flush();
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    const played = playedKey('gmud.sqlite', PLAYED());
    expect(saved.castRounds[played]).toEqual({ harm: { rounds: 30, count: 31 } });
    expect(saved.swingRounds[played]).toEqual({ 'bash@3.402': { rounds: 1, count: 3 } });
    const again = store().forRealm('gmud.sqlite', world, PLAYED);
    expect(again.measuredRounds()).toEqual({ casts: { harm: 31 / 30 }, swings: {} });
    // The control: another realm played on the same world file has measured nothing.
    expect(
      store()
        .forRealm('gmud.sqlite', world, () => 'paramud:23')
        .measuredRounds()
    ).toBeNull();
  });
});

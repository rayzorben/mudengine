import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  asidePath,
  Belongings,
  peekHungUp,
  peekLives,
  peekName,
  peekRoom,
  peekSpellbook
} from '../Belongings';
import type { BankBalance } from '../../../shared/character';
import { NO_TALLY, type CombatTally } from '../../../shared/tally';
import { NOTHING_UNDERWAY } from '../../../shared/underway';
import type { RoomId } from '../../../shared/world';
import { t } from '../../app/i18n';

let dir = '';
let file = '';

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-vaults-'));
  file = path.join(dir, 'vaults', 'vaelor.json');
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

const REALM = 'orohost:2427';

const balance = (over: Partial<BankBalance> = {}): BankBalance => ({
  shop: 8,
  name: 'Bank of Godfrey',
  copper: 310_335,
  at: 1_700_000_000_000,
  ...over
});

const read = (): { version: number; realm: string; banks: BankBalance[] } =>
  JSON.parse(fs.readFileSync(file, 'utf8'));

describe('what the banks told this character', () => {
  it('keeps a balance and writes it where it was told to', () => {
    const book = new Belongings({ file, realm: REALM });
    book.rememberBanks([balance()]);
    book.close();

    expect(read()).toMatchObject({ version: 1, realm: REALM });
    expect(read().banks).toEqual([balance()]);
  });

  it('hands it back to the next session, with the time it was stated', () => {
    const first = new Belongings({ file, realm: REALM });
    first.rememberBanks([balance()]);
    first.close();

    const second = new Belongings({ file, realm: REALM });
    expect(second.recallBanks()).toEqual([balance()]);
  });

  /*
   * The whole point of the file. A vault answers only for the counter the
   * character is standing at, so a balance read in Godfrey is unreadable again
   * until somebody walks back — and the card that exists to say how much there
   * is and where was empty on every launch until they did.
   */
  it('keeps every vault, not only the one last asked', () => {
    const book = new Belongings({ file, realm: REALM });
    book.rememberBanks([balance(), balance({ shop: 12, name: 'Bank of Silverwood', copper: 40 })]);
    book.close();

    expect(new Belongings({ file, realm: REALM }).recallBanks()).toHaveLength(2);
  });

  /*
   * `at` moves on every `bank` whether the figure did or not, and a re-read
   * that said the same number is not a reason to touch a disk from the thread
   * that is framing bytes.
   */
  it('does not write again for a re-read that said the same figure', () => {
    const book = new Belongings({ file, realm: REALM });
    book.rememberBanks([balance()]);
    book.close();
    const first = fs.statSync(file).mtimeMs;

    book.rememberBanks([balance({ at: 1_700_000_600_000 })]);
    book.close();
    expect(fs.statSync(file).mtimeMs).toBe(first);
  });

  it('writes when the figure actually moves', () => {
    const book = new Belongings({ file, realm: REALM });
    book.rememberBanks([balance()]);
    book.close();

    book.rememberBanks([balance({ copper: 310_325 })]);
    book.close();
    expect(read().banks[0]?.copper).toBe(310_325);
  });

  /*
   * A vault is the server's. A character dialled at a saved realm from the
   * palette must not be shown the savings it has somewhere else — and the
   * shop id that keys a balance names a different place on a different realm.
   */
  it('will not hand one realm the balances banked on another', () => {
    const first = new Belongings({ file, realm: REALM });
    first.rememberBanks([balance()]);
    first.close();

    const elsewhere = new Belongings({ file, realm: 'bbs.bearfather.net:23' });
    expect(elsewhere.recallBanks()).toEqual([]);
  });

  /*
   * Set aside, not deleted: somebody who dials back gets it back. Soul and Yang
   * (2026-11-07) had moved realm, and a record kept suspended for the old one
   * saved nothing, the lap a relaunch takes up included.
   */
  it('sets the other realm record aside, writes this one, and swaps back', () => {
    const away = 'bbs.bearfather.net:23';
    const first = new Belongings({ file, realm: REALM });
    first.rememberBanks([balance()]);
    first.close();

    const said: string[] = [];
    const elsewhere = new Belongings({ file, realm: away, notify: (m: string) => said.push(m) });
    expect(elsewhere.recallBanks()).toEqual([]);
    elsewhere.rememberBanks([balance({ shop: 3, name: 'Somewhere Else', copper: 5 })]);
    elsewhere.close();

    expect(read().realm).toBe(away);
    expect(fs.existsSync(asidePath(file, REALM))).toBe(true);
    expect(said).toHaveLength(1);
    expect(peekLives(file, REALM)).toBeNull();

    const home = new Belongings({ file, realm: REALM });
    expect(home.recallBanks()).toEqual([balance()]);
    home.rememberBanks([balance({ copper: 7 })]);
    home.close();

    expect(read().realm).toBe(REALM);
    expect(fs.existsSync(asidePath(file, REALM))).toBe(false);
    expect(new Belongings({ file, realm: away }).recallBanks()).toEqual([
      balance({ shop: 3, name: 'Somewhere Else', copper: 5 })
    ]);
  });

  it('moves nothing aside for a dial that writes nothing', () => {
    const first = new Belongings({ file, realm: REALM });
    first.rememberBanks([balance()]);
    first.close();

    new Belongings({ file, realm: 'bbs.bearfather.net:23' }).close();

    expect(read().realm).toBe(REALM);
    expect(fs.existsSync(asidePath(file, 'bbs.bearfather.net:23'))).toBe(false);
  });

  /*
   * This is the only copy of what the banks said. A parse failure is not
   * permission to overwrite it with an empty list on the next deposit — and it
   * is said out loud, because a client that silently forgets money is worse
   * than one that says it cannot read the file.
   */
  it('reports an unreadable file and writes nothing over it', () => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '{ not json', 'utf8');
    const said: string[] = [];

    const book = new Belongings({ file, realm: REALM, notify: (m: string) => said.push(m) });
    expect(said).toHaveLength(1);
    expect(book.recallBanks()).toEqual([]);

    book.rememberBanks([balance()]);
    book.close();
    expect(fs.readFileSync(file, 'utf8')).toBe('{ not json');
  });

  it('refuses a file whose entries are not balances, and says so', () => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(
      file,
      JSON.stringify({ version: 1, realm: REALM, banks: [{ name: 'Bank of Godfrey' }] }),
      'utf8'
    );
    const said: string[] = [];

    expect(
      new Belongings({ file, realm: REALM, notify: (m: string) => said.push(m) }).recallBanks()
    ).toEqual([]);
    expect(said).toHaveLength(1);
  });

  /*
   * A check made stricter refused festus's whole record for two days, and the
   * notice did not say why (todo 18). The field is named now.
   */
  it('names the field it could not read', () => {
    const { spent: _spent, ...older } = NO_TALLY;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(
      file,
      JSON.stringify({ version: 1, realm: REALM, banks: [], stats: { savedAt: 1, tally: older } }),
      'utf8'
    );
    const said: string[] = [];

    new Belongings({ file, realm: REALM, notify: (m: string) => said.push(m) });
    expect(said).toEqual([
      t('notices.world.belongings.invalidField', {
        fileName: 'vaelor.json',
        field: 'stats.tally.spent',
        notSaved: t('notices.world.belongings.notSaved')
      })
    ]);
  });

  /* Totals written before the HP and mana ranges were kept (2026-12-11) still read. */
  it('reads totals and a baseline written before the ranges, with none read yet', () => {
    const { vitals: _vitals, ...older } = { ...NO_TALLY, kills: 4 };
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(
      file,
      JSON.stringify({
        version: 1,
        realm: REALM,
        banks: [],
        stats: { savedAt: 1, tally: older },
        statsBase: older
      }),
      'utf8'
    );
    const said: string[] = [];

    const store = new Belongings({ file, realm: REALM, notify: (m: string) => said.push(m) });
    expect(said).toEqual([]);
    expect(store.recallStats()?.tally.kills).toBe(4);
    expect(store.recallStats()?.tally.vitals).toEqual(NO_TALLY.vitals);
    expect(store.recallStatsBase()?.vitals).toEqual(NO_TALLY.vitals);
  });

  /* Nothing kept is not nothing banked, and a missing file is the first case. */
  it('starts empty and silent when there is no file yet', () => {
    const said: string[] = [];
    const book = new Belongings({ file, realm: REALM, notify: (m: string) => said.push(m) });
    expect(book.recallBanks()).toEqual([]);
    expect(said).toEqual([]);
  });

  /*
   * The caller hands over the array that is on `CharacterState`. A store
   * holding a reference into live state would write whatever that state became
   * between the change and the deferred save.
   */
  it('copies what it is handed rather than aliasing live state', () => {
    const banks = [balance()];
    const book = new Belongings({ file, realm: REALM });
    book.rememberBanks(banks);

    const held = banks[0];
    if (held) held.copper = 1;
    book.close();

    expect(read().banks[0]?.copper).toBe(310_335);
  });

  it('is safe to close twice', () => {
    const book = new Belongings({ file, realm: REALM });
    book.rememberBanks([balance()]);
    book.close();
    expect(() => book.close()).not.toThrow();
  });
});

describe('what this character had on', () => {
  const helm = { slot: 'Head', item: 'padded helm', at: 1_700_000_000_000, locked: null };

  it('keeps a loadout and hands it back to the next session', () => {
    const first = new Belongings({ file, realm: REALM });
    first.rememberLoadout([helm]);
    first.close();

    expect(new Belongings({ file, realm: REALM }).recallLoadout()).toEqual([helm]);
  });

  /* A lock counted in play time waited 39 days once the play clock was reset (Festus, 2026-12-24). */
  it('keeps when a lock started, and reads one counted in play time as waiting for a command', () => {
    const lock = (locked: object): unknown => ({
      version: 1,
      realm: REALM,
      banks: [],
      loadout: [{ ...helm, locked }]
    });
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(lock({ at: 5, played: 3_794_400_000 })), 'utf8');
    const book = new Belongings({ file, realm: REALM });
    expect(book.recallLoadout()).toEqual([{ ...helm, locked: { at: 5, from: null } }]);

    const started = { ...helm, locked: { at: 5, from: 9 } };
    book.rememberLoadout([started]);
    book.close();
    expect(new Belongings({ file, realm: REALM }).recallLoadout()).toEqual([started]);
  });

  /* One file, both facts: they are the same kind of thing about the same
     character and there is no reason for two. */
  it('shares one file with the balances', () => {
    const book = new Belongings({ file, realm: REALM });
    book.rememberBanks([balance()]);
    book.rememberLoadout([helm]);
    book.close();

    const written = JSON.parse(fs.readFileSync(file, 'utf8'));
    expect(written.banks).toHaveLength(1);
    expect(written.loadout).toEqual([helm]);
  });

  /*
   * A record written before the loadout was kept has no key for it. Read as
   * "nothing known" rather than refused: the balances in the same file are
   * still the only copy of what the banks said, and throwing them away over a
   * key that did not exist yet is the pre-v1 rule read backwards.
   */
  it('reads a file written before the loadout was kept', () => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(
      file,
      JSON.stringify({ version: 1, realm: REALM, banks: [balance()] }),
      'utf8'
    );
    const book = new Belongings({ file, realm: REALM });
    expect(book.recallLoadout()).toEqual([]);
    expect(book.recallBanks()).toHaveLength(1);
  });

  it('refuses a loadout whose entries are not slots, and says so', () => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(
      file,
      JSON.stringify({ version: 1, realm: REALM, banks: [], loadout: [{ slot: 'Head' }] }),
      'utf8'
    );
    const said: string[] = [];
    const book = new Belongings({ file, realm: REALM, notify: (m: string) => said.push(m) });
    expect(book.recallLoadout()).toEqual([]);
    expect(said).toHaveLength(1);
  });

  /* A listing restates every slot on every `i`. */
  it('does not write again for a listing that named the same kit', () => {
    const book = new Belongings({ file, realm: REALM });
    book.rememberLoadout([helm]);
    book.close();
    const first = fs.statSync(file).mtimeMs;

    book.rememberLoadout([{ ...helm, at: helm.at + 60_000 }]);
    book.close();
    expect(fs.statSync(file).mtimeMs).toBe(first);
  });

  it('writes when the kit in a slot actually changes', () => {
    const book = new Belongings({ file, realm: REALM });
    book.rememberLoadout([helm]);
    book.close();

    book.rememberLoadout([{ ...helm, item: 'iron helm' }]);
    book.close();
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).loadout[0].item).toBe('iron helm');
  });

  /* A kit is the server's, exactly as a vault is. */
  it('will not hand one realm the kit worn on another', () => {
    const first = new Belongings({ file, realm: REALM });
    first.rememberLoadout([helm]);
    first.close();

    expect(new Belongings({ file, realm: 'bbs.bearfather.net:23' }).recallLoadout()).toEqual([]);
  });
});

/*
 * The spellbook and the measured durations, kept beside the balances: what
 * the `sp`/`pow` listing said this character knows, and how long its own
 * casts were observed to last.
 */
describe('what this character knows how to cast', () => {
  const swan = { name: 'way of the swan', short: 'swan', level: 2, cost: 1 };

  it('keeps the book, and hands it to the next session', () => {
    const first = new Belongings({ file, realm: REALM });
    first.rememberSpellbook([swan]);
    first.close();

    const second = new Belongings({ file, realm: REALM });
    expect(second.recallSpellbook()).toEqual([swan]);
  });

  it('answers null while nothing has been read — never an empty book', () => {
    const book = new Belongings({ file, realm: REALM });
    expect(book.recallSpellbook()).toBeNull();
    // A file written with no book keeps the distinction on disk too.
    book.rememberBanks([balance()]);
    book.close();
    const reopened = new Belongings({ file, realm: REALM });
    expect(reopened.recallSpellbook()).toBeNull();
  });

  it('keeps a read-but-empty book as empty, which is a different fact', () => {
    const first = new Belongings({ file, realm: REALM });
    first.rememberSpellbook([]);
    first.close();
    expect(new Belongings({ file, realm: REALM }).recallSpellbook()).toEqual([]);
  });

  it('keeps the newest measured duration per spell, rounded to seconds', () => {
    const book = new Belongings({ file, realm: REALM });
    book.rememberSpellDuration('Bless', 99.6);
    book.rememberSpellDuration('bless', 120);
    book.rememberSpellDuration('bless', -5);
    book.rememberSpellDuration('  ', 30);
    book.close();

    const next = new Belongings({ file, realm: REALM });
    expect(next.recallSpellDuration('Bless')).toBe(120);
    expect(next.recallSpellDuration('  ')).toBeNull();
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).spellDurations).toEqual({ bless: 120 });
  });

  /* Festus, 2026-11-01: `knockdown: 0` was written, and every read after refused the whole record. */
  it('keeps no duration that rounds to nothing, so the record reads back', () => {
    const said: string[] = [];
    const book = new Belongings({ file, realm: REALM });
    book.rememberSpellDuration('knockdown', 0.4);
    book.rememberSpellDuration('bless', 99.6);
    book.close();

    const next = new Belongings({ file, realm: REALM, notify: (m: string) => said.push(m) });
    expect(next.recallSpellDuration('knockdown')).toBeNull();
    expect(next.recallSpellDuration('bless')).toBe(100);
    expect(said).toEqual([]);
  });

  it("ignores another realm's record, like the balances", () => {
    const home = new Belongings({ file, realm: REALM });
    home.rememberSpellbook([swan]);
    home.close();
    const away = new Belongings({ file, realm: 'elsewhere:23' });
    expect(away.recallSpellbook()).toBeNull();
  });

  it('peeks the book read-only for the settings screen, and answers null for everything null means', () => {
    const book = new Belongings({ file, realm: REALM });
    book.rememberSpellbook([swan]);
    book.close();

    expect(peekSpellbook(file, REALM)).toEqual([swan]);
    // The wrong realm, a missing file and an unreadable one all widen to
    // "not read yet" rather than narrowing to "knows nothing".
    expect(peekSpellbook(file, 'elsewhere:23')).toBeNull();
    expect(peekSpellbook(path.join(dir, 'nowhere.json'), REALM)).toBeNull();
    fs.writeFileSync(file, 'not json', 'utf8');
    expect(peekSpellbook(file, REALM)).toBeNull();
  });
});

/*
 * The ability listing, kept beside the balances (2026-09-07, todo 07).
 *
 * The argument for keeping it is the one the balances already won: nothing on
 * the wire reports a quest counter moving, so the figure is only ever as fresh
 * as the last `abil` — and `at` is what makes drawing it honest rather than
 * what makes keeping it wrong.
 */
describe('what abil last summed', () => {
  const sums = { sums: { 126: 6, 2: 560 }, complete: true, at: 1_757_000_000_000 };

  it('starts null, because never read is not "the realm counts none"', () => {
    expect(new Belongings({ file, realm: REALM }).recallAbilities()).toBeNull();
  });

  it('survives a restart with the clock it was read on', () => {
    const store = new Belongings({ file, realm: REALM });
    store.rememberAbilities(sums);
    store.close();
    expect(new Belongings({ file, realm: REALM }).recallAbilities()).toEqual(sums);
  });

  it('is not written while it has never been read, so the absence round-trips', () => {
    const store = new Belongings({ file, realm: REALM });
    // Something else has to move, or nothing is written at all.
    store.rememberLoadout([{ slot: 'Head', item: 'a leather cap', at: 1, locked: null }]);
    store.close();
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).abilities).toBeUndefined();
    expect(new Belongings({ file, realm: REALM }).recallAbilities()).toBeNull();
  });

  it('holds its own copy, so live state moving does not rewrite the record', () => {
    const store = new Belongings({ file, realm: REALM });
    const live = { sums: { 126: 6 }, complete: true, at: 1 };
    store.rememberAbilities(live);
    live.sums[126] = 99;
    store.close();
    expect(new Belongings({ file, realm: REALM }).recallAbilities()?.sums[126]).toBe(6);
  });

  it('is ignored with the rest of the file when the realm changed', () => {
    const home = new Belongings({ file, realm: REALM });
    home.rememberAbilities(sums);
    home.close();
    expect(new Belongings({ file, realm: 'elsewhere:23' }).recallAbilities()).toBeNull();
  });

  it('keeps the quest ranks watched through a restart, and drops them when forgotten', () => {
    const watched = { 126: { to: 4, at: 1_757_000_000_000 } };
    const store = new Belongings({ file, realm: REALM });
    store.rememberQuestWatched(watched);
    store.close();

    const next = new Belongings({ file, realm: REALM });
    expect(next.recallQuestWatched()).toEqual(watched);

    next.forget();
    next.close();
    expect(new Belongings({ file, realm: REALM }).recallQuestWatched()).toEqual({});
  });

  it('reads a watched rank that is not a number as nothing watched for that quest', () => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(
      file,
      JSON.stringify({
        version: 1,
        realm: REALM,
        banks: [balance()],
        questWatched: { 126: { to: 'four', at: 1 }, 127: { to: 2, at: 9 } }
      }),
      'utf8'
    );
    const store = new Belongings({ file, realm: REALM });
    expect(store.recallQuestWatched()).toEqual({ 127: { to: 2, at: 9 } });
    expect(store.recallBanks()).toEqual([balance()]);
  });

  it('refuses a row with no `complete` flag, which is what decides an absent id', () => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(
      file,
      JSON.stringify({
        version: 1,
        realm: REALM,
        banks: [],
        abilities: { sums: { 126: 6 }, at: 1 }
      }),
      'utf8'
    );
    const store = new Belongings({ file, realm: REALM });
    // The whole file is refused, not the one key: a record missing the flag
    // that says whether zero means zero is half a fact presented as a whole.
    expect(store.recallAbilities()).toBeNull();
    expect(store.recallBanks()).toEqual([]);
  });
});

/*
 * Who this character was, and throwing the record away when it is not them.
 *
 * The identity is kept for one purpose — noticing that a player deleted a
 * character and made a new one on the same login — and `forget` is the one
 * destructive call on this seam, reached only from a player answering.
 */
/* The name the stat sheet gave, so a tab is not labelled by the login handle after a relaunch. */
describe('the name the stat sheet gave', () => {
  it('starts null, because no sheet was ever read', () => {
    expect(new Belongings({ file, realm: REALM }).recallName()).toBeNull();
  });

  it('survives a restart, and can be read at launch for its own realm only', () => {
    const store = new Belongings({ file, realm: REALM });
    store.rememberName('Rayzor');
    store.close();
    expect(new Belongings({ file, realm: REALM }).recallName()).toBe('Rayzor');
    expect(peekName(file, REALM)).toBe('Rayzor');
    expect(peekName(file, 'elsewhere:23')).toBeNull();
  });

  it('goes with the rest when the player says this is somebody else', () => {
    const store = new Belongings({ file, realm: REALM });
    store.rememberName('Rayzor');
    expect(store.forget()).toBe(true);
    store.close();
    expect(new Belongings({ file, realm: REALM }).recallName()).toBeNull();
  });
});

/* The room last stood in, so a relaunch starts the map from it. See `parse/lastRoom.ts`. */
describe('the room this character last stood in', () => {
  it('starts null, because no room was ever placed', () => {
    expect(new Belongings({ file, realm: REALM }).recallRoom()).toBeNull();
  });

  it('survives a restart', () => {
    const store = new Belongings({ file, realm: REALM });
    store.rememberRoom({ map: 1, room: 2147, confidence: 1 });
    store.close();
    expect(new Belongings({ file, realm: REALM }).recallRoom()).toEqual({
      map: 1,
      room: 2147,
      confidence: 1
    });
  });

  it('can be read at launch without opening the record, for its own realm only', () => {
    const store = new Belongings({ file, realm: REALM });
    store.rememberRoom({ map: 1, room: 2147, confidence: 1 });
    store.close();
    expect(peekRoom(file, REALM)).toEqual({ map: 1, room: 2147, confidence: 1 });
    expect(peekRoom(file, 'elsewhere:23')).toBeNull();
    expect(peekRoom(path.join(dir, 'missing.json'), REALM)).toBeNull();
  });

  it('goes with the rest when the player says this is somebody else', () => {
    const store = new Belongings({ file, realm: REALM });
    store.rememberRoom({ map: 1, room: 2147, confidence: 1 });
    expect(store.forget()).toBe(true);
    store.close();
    expect(new Belongings({ file, realm: REALM }).recallRoom()).toBeNull();
  });

  it('refuses a file whose room is not two whole numbers, and writes nothing over it', () => {
    const body = {
      version: 1,
      realm: REALM,
      banks: [],
      room: { map: '1', room: 2147, confidence: 1 }
    };
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(body));
    const store = new Belongings({ file, realm: REALM });
    expect(store.recallRoom()).toBeNull();
    store.rememberRoom({ map: 1, room: 2146, confidence: 1 });
    store.close();
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual(body);
  });
});

/* The lives last read, for the ask before a dial (todo 07). See `LowLivesHold`. */
describe('the lives this character last had', () => {
  it('starts null, because none were ever read', () => {
    expect(new Belongings({ file, realm: REALM }).recallLives()).toBeNull();
  });

  it('survives a restart, and can be read at launch for its own realm only', () => {
    const store = new Belongings({ file, realm: REALM });
    store.rememberLives(2);
    store.close();
    expect(new Belongings({ file, realm: REALM }).recallLives()).toMatchObject({ count: 2 });
    expect(peekLives(file, REALM)).toMatchObject({ count: 2 });
    expect(peekLives(file, 'elsewhere:23')).toBeNull();
  });

  it('goes with the rest when the player says this is somebody else', () => {
    const store = new Belongings({ file, realm: REALM });
    store.rememberLives(2);
    expect(store.forget()).toBe(true);
    store.close();
    expect(new Belongings({ file, realm: REALM }).recallLives()).toBeNull();
  });

  it('refuses a file whose count is not a whole number, and names the field', () => {
    const body = { version: 1, realm: REALM, banks: [], lives: { count: 'two', at: 1 } };
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(body));
    const said: string[] = [];
    const store = new Belongings({ file, realm: REALM, notify: (message) => said.push(message) });
    expect(store.recallLives()).toBeNull();
    expect(said.join('\n')).toContain('lives');
    store.rememberLives(1);
    store.close();
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual(body);
  });
});

describe('who the record is about', () => {
  const identity = {
    race: 'Human',
    className: 'Battlemage',
    level: 34,
    exp: 1_000_000,
    at: 1_757_000_000_000
  };

  it('starts null: an empty record has nothing to disagree with', () => {
    expect(new Belongings({ file, realm: REALM }).recallIdentity()).toBeNull();
  });

  it('survives a restart', () => {
    const store = new Belongings({ file, realm: REALM });
    store.rememberIdentity(identity);
    store.close();
    expect(new Belongings({ file, realm: REALM }).recallIdentity()).toEqual(identity);
  });

  it('keeps an unknown as unknown rather than as a value', () => {
    const store = new Belongings({ file, realm: REALM });
    store.rememberIdentity({ ...identity, race: null, exp: null });
    store.close();
    const back = new Belongings({ file, realm: REALM }).recallIdentity();
    expect(back?.race).toBeNull();
    expect(back?.exp).toBeNull();
  });

  it('refuses a record with no clock, which could not be aged', () => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(
      file,
      JSON.stringify({
        version: 1,
        realm: REALM,
        banks: [],
        identity: { race: 'Human', className: null, level: null, exp: null }
      }),
      'utf8'
    );
    expect(new Belongings({ file, realm: REALM }).recallIdentity()).toBeNull();
  });

  /*
   * The watch that asks is run with every state of the character: 20,896 asks
   * in 96 minutes of Festus, each of which had the 250 KB record written two
   * seconds later for a clock that moved (2026-12-15).
   */
  it('writes nothing for the same character seen again, and its clock at a quit', async () => {
    vi.useFakeTimers();
    try {
      const store = new Belongings({ file, realm: REALM });
      store.rememberIdentity(identity);
      vi.advanceTimersByTime(2_500);
      // Positive control: who the character is was written as a balance is.
      await vi.waitFor(() => expect(fs.existsSync(file)).toBe(true));
      const written = fs.statSync(file).mtimeMs;
      const first = fs.readFileSync(file, 'utf8');

      store.rememberIdentity({ ...identity, at: identity.at + 60_000 });
      // No write waits for it; the next test has one waiting for experience.
      expect(vi.getTimerCount()).toBe(0);
      vi.advanceTimersByTime(120_000);
      expect(fs.readFileSync(file, 'utf8')).toBe(first);
      expect(fs.statSync(file).mtimeMs).toBe(written);
      // Held meanwhile, and landed by the quit.
      expect(store.recallIdentity()?.at).toBe(identity.at + 60_000);
      store.close();
      expect(new Belongings({ file, realm: REALM }).recallIdentity()?.at).toBe(
        identity.at + 60_000
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it('waits with the totals to write experience, and writes a level as a balance is', async () => {
    vi.useFakeTimers();
    try {
      const store = new Belongings({ file, realm: REALM });
      store.rememberIdentity(identity);
      vi.advanceTimersByTime(2_500);
      await vi.waitFor(() => expect(fs.existsSync(file)).toBe(true));
      const kept = (): { exp: number | null; level: number | null } | undefined =>
        (JSON.parse(fs.readFileSync(file, 'utf8')) as { identity?: never }).identity;

      store.rememberIdentity({ ...identity, exp: 1_000_500 });
      expect(vi.getTimerCount()).toBe(1);
      vi.advanceTimersByTime(2_500);
      // Not yet: a kill's experience waits as the running totals do.
      expect(kept()?.exp).toBe(1_000_000);
      vi.advanceTimersByTime(30_000);
      await vi.waitFor(() => expect(kept()?.exp).toBe(1_000_500));

      store.rememberIdentity({ ...identity, exp: 1_000_500, level: 35 });
      vi.advanceTimersByTime(2_500);
      await vi.waitFor(() => expect(kept()?.level).toBe(35));
      store.close();
    } finally {
      vi.useRealTimers();
    }
  });

  it('throws the whole record away at the word, and only what is about a character', () => {
    const store = new Belongings({ file, realm: REALM });
    store.rememberIdentity(identity);
    store.rememberLoadout([{ slot: 'Head', item: 'a leather cap', at: 1, locked: null }]);
    store.rememberAbilities({ sums: { 126: 6 }, complete: true, at: 1 });
    expect(store.forget()).toBe(true);
    store.close();

    const back = new Belongings({ file, realm: REALM });
    expect(back.recallIdentity()).toBeNull();
    expect(back.recallLoadout()).toEqual([]);
    expect(back.recallAbilities()).toBeNull();
    expect(back.recallSpellbook()).toBeNull();
    expect(back.recallBanks()).toEqual([]);
  });

  it('refuses to forget a record it could not read', () => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, 'not json', 'utf8');
    const store = new Belongings({ file, realm: REALM });
    // Suspended: the file is the only copy of something this build cannot read,
    // and overwriting it with an empty record is what the suspension prevents.
    expect(store.forget()).toBe(false);
    store.close();
    expect(fs.readFileSync(file, 'utf8')).toBe('not json');
  });
});

/*
 * The running totals (todo 06, 2026-09-17): the Combat Stats card and its
 * rate graph open where they were left, and the clock a launch left running
 * is closed at the last moment the client is known to have been in the realm.
 */
describe('what the fighting added up to', () => {
  const tally: CombatTally = {
    ...NO_TALLY,
    since: 1_000,
    at: 9_000,
    kills: 3,
    experience: 800,
    samples: [{ at: 9_000, experience: 800 }],
    onlineMs: 4_000,
    onlineSince: 5_000
  };

  it('survives a restart with the moment it was handed over', () => {
    const store = new Belongings({ file, realm: REALM });
    store.rememberStats(tally);
    store.close();

    const back = new Belongings({ file, realm: REALM }).recallStats();
    expect(back?.tally.kills).toBe(3);
    expect(back?.tally.samples).toEqual([{ at: 9_000, experience: 800 }]);
    expect(typeof back?.savedAt).toBe('number');
  });

  it('closes a clock still running on the way out, at that moment', () => {
    const store = new Belongings({ file, realm: REALM });
    store.rememberStats(tally);
    const before = Date.now();
    store.close();

    const back = new Belongings({ file, realm: REALM }).recallStats();
    expect(back?.tally.onlineSince).toBeNull();
    // Four seconds settled, plus the visit open since 5,000 closed at the
    // write — which is now, not the moment the tally was handed over.
    expect(back?.tally.onlineMs).toBeGreaterThanOrEqual(4_000 + (before - 5_000));
    expect(back?.savedAt).toBeGreaterThanOrEqual(before);
  });

  it('starts null: never kept is not "never fought"', () => {
    expect(new Belongings({ file, realm: REALM }).recallStats()).toBeNull();
  });

  /* The totals move on every blow, so they wait on their own longer delay;
     a balance still lands on the short one, and brings them with it. */
  it('waits longer to write the totals than a balance, and a balance brings them forward', async () => {
    vi.useFakeTimers();
    try {
      const store = new Belongings({ file, realm: REALM });
      store.rememberStats(tally);
      vi.advanceTimersByTime(2_500);
      // No write is out: the totals' own timer has not fired, so nothing was started.
      expect(fs.existsSync(file)).toBe(false);
      store.rememberBanks([balance()]);
      vi.advanceTimersByTime(2_500);
      // Written in the background; the totals' own 30s were not waited for.
      await vi.waitFor(() => expect(fs.existsSync(file)).toBe(true));
      expect(new Belongings({ file, realm: REALM }).recallStats()?.tally.kills).toBe(3);
      store.close();
    } finally {
      vi.useRealTimers();
    }
  });

  it('refuses a record whose tally another hand has bent, with the rest of the file', () => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(
      file,
      JSON.stringify({
        version: 1,
        realm: REALM,
        banks: [balance()],
        stats: { savedAt: 1, tally: { ...tally, kills: 'three' } }
      }),
      'utf8'
    );
    const store = new Belongings({ file, realm: REALM });
    expect(store.recallStats()).toBeNull();
    // Suspended, like every unreadable record: the balances in the same file
    // are the only copy of what the banks said.
    expect(store.recallBanks()).toEqual([]);
    expect(store.forget()).toBe(false);
  });

  it('goes with the rest of the record at the word', () => {
    const store = new Belongings({ file, realm: REALM });
    store.rememberStats(tally);
    expect(store.forget()).toBe(true);
    store.close();
    expect(new Belongings({ file, realm: REALM }).recallStats()).toBeNull();
  });

  it('keeps the Combat Stats baseline beside the totals, and forgets it with them', () => {
    const store = new Belongings({ file, realm: REALM });
    expect(store.recallStatsBase()).toBeNull();
    store.rememberStats(tally);
    store.rememberStatsBase(tally);
    store.close();
    const back = new Belongings({ file, realm: REALM });
    expect(back.recallStatsBase()?.kills).toBe(3);
    expect(back.forget()).toBe(true);
    back.close();
    expect(new Belongings({ file, realm: REALM }).recallStatsBase()).toBeNull();
  });
});

describe('what this character was doing when the app closed', () => {
  const lap = {
    loop: { name: 'Forest trail', stops: [{ room: 'Trail 1/100' }, { room: 'Glade 1/101' }] },
    index: 1,
    forward: true,
    laps: 3,
    running: true,
    reason: null,
    startedAt: 1_700_000_000_000,
    lapBegunAt: 1_700_000_001_000,
    expAtStart: null
  };
  const route = { to: '1/2140', name: 'Town Square', run: false };

  it('keeps the lap, the route and the party and hands them back to the next launch', () => {
    const party = {
      kind: 'leading' as const,
      members: [
        { name: 'Brakkle', droppedAt: null, quit: false },
        { name: 'Soul', droppedAt: 1_700_000_002_000, quit: true }
      ]
    };
    const first = new Belongings({ file, realm: REALM });
    first.rememberUnderway({ lap, route, party, combatOffForRun: true, hungUp: null });
    first.close();

    const back = new Belongings({ file, realm: REALM }).recallUnderway();
    expect(back.route).toEqual(route);
    expect(back.party).toEqual(party);
    expect(back.combatOffForRun).toBe(true);
    expect(back.lap).toMatchObject({ index: 1, laps: 3, running: true, expAtStart: null });
    expect(back.lap?.loop.stops).toHaveLength(2);
  });

  /*
   * Every stop moves the lap's place. Soulrange walks a loop of a few rooms,
   * and its 250 KB record was written 13 times a minute for it on the hosted
   * client (2026-12-16 UTC).
   */
  it('waits with the totals to write the lap’s place, and writes a stopped loop as a balance', async () => {
    vi.useFakeTimers();
    try {
      const underway = { ...NOTHING_UNDERWAY, lap };
      const book = new Belongings({ file, realm: REALM });
      book.rememberUnderway(underway);
      vi.advanceTimersByTime(2_500);
      await vi.waitFor(() => expect(fs.existsSync(file)).toBe(true));
      const kept = (): { index: number; laps: number; running: boolean } =>
        (JSON.parse(fs.readFileSync(file, 'utf8')) as { underway: { lap: never } }).underway.lap;

      // The next stop, and the lap after it.
      book.rememberUnderway({ ...underway, lap: { ...lap, index: 0, laps: 4 } });
      expect(vi.getTimerCount()).toBe(1);
      vi.advanceTimersByTime(2_500);
      // Not yet: the place waits as the running totals do, its write still owed.
      expect(vi.getTimerCount()).toBe(1);
      expect(kept().index).toBe(1);
      vi.advanceTimersByTime(30_000);
      await vi.waitFor(() => expect(kept()).toMatchObject({ index: 0, laps: 4 }));

      // Stopped: whether the loop is walked is written at once, and the place with it.
      book.rememberUnderway({
        ...underway,
        lap: { ...lap, index: 1, laps: 4, running: false, reason: 'stopped' }
      });
      vi.advanceTimersByTime(2_500);
      await vi.waitFor(() => expect(kept()).toMatchObject({ index: 1, running: false }));
      book.close();
    } finally {
      vi.useRealTimers();
    }
  });

  it('writes the lap’s place exactly at a quit', () => {
    const underway = { ...NOTHING_UNDERWAY, lap };
    const book = new Belongings({ file, realm: REALM });
    book.rememberUnderway(underway);
    book.rememberUnderway({ ...underway, lap: { ...lap, index: 0, laps: 9 } });
    book.close();
    expect(new Belongings({ file, realm: REALM }).recallUnderway().lap).toMatchObject({
      index: 0,
      laps: 9
    });
  });

  it('writes nothing for a session with nothing underway', () => {
    const book = new Belongings({ file, realm: REALM });
    book.rememberBanks([balance()]);
    book.rememberUnderway(NOTHING_UNDERWAY);
    book.close();
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).not.toHaveProperty('underway');
  });

  /* Nothing walking, but a run had turned auto-combat off: that alone is kept. */
  it('keeps auto-combat a run turned off when nothing else is underway', () => {
    const book = new Belongings({ file, realm: REALM });
    book.rememberUnderway({ ...NOTHING_UNDERWAY, combatOffForRun: true });
    book.close();
    expect(new Belongings({ file, realm: REALM }).recallUnderway().combatOffForRun).toBe(true);
  });

  /* 2026-12-05, Cretin: a hangup the client chose is read back before any dial, so a launch does not dial. */
  it('keeps a hangup the client chose for the next launch to read', () => {
    const hungUp = { at: 1_700_000_003_000, why: 'health at 12%' };
    const book = new Belongings({ file, realm: REALM });
    book.rememberUnderway({ ...NOTHING_UNDERWAY, hungUp });
    book.close();
    expect(peekHungUp(file, REALM)).toEqual(hungUp);
    expect(new Belongings({ file, realm: REALM }).recallUnderway().hungUp).toEqual(hungUp);
  });

  /* A part that does not parse is nothing carried; the balances beside it still load. */
  it('reads a lap whose place is off the end of its loop as no lap', () => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(
      file,
      JSON.stringify({
        version: 1,
        realm: REALM,
        banks: [balance()],
        underway: { lap: { ...lap, index: 9 }, route: { ...route, to: 'nowhere' } }
      }),
      'utf8'
    );
    const book = new Belongings({ file, realm: REALM });
    expect(book.recallUnderway()).toEqual(NOTHING_UNDERWAY);
    expect(book.recallBanks()).toHaveLength(1);
  });
});

describe('a change after the record was closed', () => {
  /* A realm switch closes the old record, then clears what was underway on it. */
  it('is written at once rather than on a timer nothing waits for', () => {
    const book = new Belongings({ file, realm: REALM });
    book.rememberUnderway({
      ...NOTHING_UNDERWAY,
      route: { to: '1/2140', name: 'Town Square', run: false }
    });
    book.close();
    book.rememberUnderway(NOTHING_UNDERWAY);
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).not.toHaveProperty('underway');
  });
});

describe('what this character hid', () => {
  const hidden = {
    map: 1,
    room: 2150,
    name: 'Ganghouse, Vault',
    item: 'padded gloves',
    count: 1,
    at: 1_700_000_000_000
  };

  it('keeps the stash and hands it back to the next session', () => {
    const first = new Belongings({ file, realm: REALM });
    first.rememberStash([hidden]);
    first.close();

    expect(new Belongings({ file, realm: REALM }).recallStash()).toEqual([hidden]);
  });

  it('keeps what an ended ganghouse sort left in the pack, a name each copy', () => {
    const first = new Belongings({ file, realm: REALM });
    first.rememberSortLoad(['amber talisman', 'amber talisman', 'lantern']);
    first.close();

    const next = new Belongings({ file, realm: REALM });
    expect(next.recallSortLoad()).toEqual(['amber talisman', 'amber talisman', 'lantern']);
    next.rememberSortLoad([]);
    next.close();
    expect(new Belongings({ file, realm: REALM }).recallSortLoad()).toEqual([]);
  });

  it('keeps the ganghouse report the last sort wrote', () => {
    const report = {
      house: 5,
      at: 1_700_000_000_000,
      rooms: [
        {
          room: '6/3431',
          name: 'Brass House Room',
          holds: ['misc' as const],
          place: { x: -2, y: 0 },
          ways: ['e' as const, 's' as const],
          seenAt: 1_700_000_000_000,
          items: [
            { name: 'amber talisman', count: 47, hidden: false, belongs: '6/3447', unknown: false }
          ]
        }
      ]
    };
    const first = new Belongings({ file, realm: REALM });
    expect(first.recallHouseReport()).toBeNull();
    first.rememberHouseReport(report);
    first.close();

    expect(new Belongings({ file, realm: REALM }).recallHouseReport()).toEqual(report);
  });

  it('refuses a stash whose entries are not hides, and says so', () => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(
      file,
      JSON.stringify({ version: 1, realm: REALM, banks: [], stash: [{ ...hidden, count: 0 }] })
    );
    const notify = vi.fn();
    const book = new Belongings({ file, realm: REALM, notify });
    expect(book.recallStash()).toEqual([]);
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it('forgets it with the rest of the character', () => {
    const book = new Belongings({ file, realm: REALM });
    book.rememberStash([hidden]);
    expect(book.forget()).toBe(true);
    expect(book.recallStash()).toEqual([]);
  });
});

/* The user, 2026-11-30: every corpse stays on the map over a restart. */
describe('where the corpses lie', () => {
  const at = 1_700_000_000_000;
  const corpse = {
    map: 8,
    room: 915,
    name: 'Ancient Stronghold, Stable',
    at,
    gear: ['torch'],
    wokeIn: '1/1',
    movedAt: null
  };

  /* 2026-12-18: a corpse kept before its gear and hours reads with an unlisted pack, its hours not started. */
  it('reads a corpse written before it kept its gear and hours', () => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const { map, room, name } = corpse;
    const older = { map, room, name, at };
    fs.writeFileSync(
      file,
      JSON.stringify({ version: 1, realm: REALM, banks: [], corpses: [older] })
    );
    const notify = vi.fn();
    const book = new Belongings({ file, realm: REALM, notify });
    expect(book.recallCorpses()).toEqual([{ ...older, gear: null, wokeIn: null, movedAt: null }]);
    expect(notify).not.toHaveBeenCalled();
  });

  it('keeps them and hands them back to the next session', () => {
    const first = new Belongings({ file, realm: REALM });
    first.rememberCorpses([corpse, { ...corpse, room: 916 }]);
    first.close();

    expect(new Belongings({ file, realm: REALM }).recallCorpses()).toEqual([
      corpse,
      { ...corpse, room: 916 }
    ]);
  });

  it('refuses a corpse with no room, and says so', () => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(
      file,
      JSON.stringify({ version: 1, realm: REALM, banks: [], corpses: [{ ...corpse, room: null }] })
    );
    const notify = vi.fn();
    const book = new Belongings({ file, realm: REALM, notify });
    expect(book.recallCorpses()).toEqual([]);
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it('forgets them with the rest of the character', () => {
    const book = new Belongings({ file, realm: REALM });
    book.rememberCorpses([corpse]);
    expect(book.forget()).toBe(true);
    expect(book.recallCorpses()).toEqual([]);
  });
});

/* The user, 2026-12-01: what a death left on the floor is still listed after a restart. */
describe('the death piles', () => {
  const pile = {
    map: 8,
    room: 915,
    name: 'Ancient Stronghold, Stable',
    at: 1_700_000_000_000,
    items: [
      { name: 'torch', count: 2, left: 1 },
      { name: 'rope and grapple', count: 1, left: 1 }
    ],
    settled: true,
    acquiredAt: null,
    reach: ['8/915', '8/916'] as RoomId[]
  };

  it('keeps them and hands them back to the next session', () => {
    const first = new Belongings({ file, realm: REALM });
    first.rememberDeathPiles([pile]);
    first.close();
    expect(new Belongings({ file, realm: REALM }).recallDeathPiles()).toEqual([pile]);
  });

  it('refuses a list owed more than was carried, and says so', () => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const broken = { ...pile, items: [{ name: 'torch', count: 1, left: 2 }] };
    fs.writeFileSync(
      file,
      JSON.stringify({ version: 1, realm: REALM, banks: [], deathPiles: [broken] })
    );
    const notify = vi.fn();
    const book = new Belongings({ file, realm: REALM, notify });
    expect(book.recallDeathPiles()).toEqual([]);
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it('forgets them with the rest of the character', () => {
    const book = new Belongings({ file, realm: REALM });
    book.rememberDeathPiles([pile]);
    expect(book.forget()).toBe(true);
    expect(book.recallDeathPiles()).toEqual([]);
  });
});

/*
 * Festus's record stopped saving on 2026-11-01: a spell duration rounded to 0
 * had been written, and the reader refused the file for it.
 */
describe('a record holding a spell duration of 0', () => {
  it('drops it, says so, and goes on saving', () => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(
      file,
      JSON.stringify({
        version: 1,
        realm: REALM,
        banks: [balance()],
        spellDurations: { bless: 41, knockdown: 0 }
      })
    );
    const said: string[] = [];
    const book = new Belongings({ file, realm: REALM, notify: (m: string) => said.push(m) });
    expect(book.recallBanks()).toEqual([balance()]);
    expect(said).toHaveLength(1);
    book.rememberBanks([balance({ copper: 9 })]);
    book.close();

    const written = JSON.parse(fs.readFileSync(file, 'utf8'));
    expect(written.spellDurations).toEqual({ bless: 41 });
    expect(written.banks[0].copper).toBe(9);
  });
});

/*
 * 2026-11-28: the survey's spots took the Hunting grounds card's keys. A rate
 * kept under an old key was measured beside the old survey's figure and names
 * no spot now.
 */
describe('rates kept under the old survey’s spot keys', () => {
  const rate = { perHour: 40_000, minutes: 30, level: 12, at: 1_700_000_000_000 };

  it('drops them on read, says so once, and writes the file without them', () => {
    const first = new Belongings({ file, realm: REALM });
    first.rememberHuntRate('lair:2:5,7:3', rate);
    first.rememberHuntRate('resident:44', rate);
    first.rememberHuntRate('seen:1/2150', rate);
    first.rememberHuntRate('lair:1-297-312', rate);
    first.rememberHuntRate('loop:Slums', rate);
    first.close();

    const said: string[] = [];
    const second = new Belongings({ file, realm: REALM, notify: (message) => said.push(message) });
    // The control: the two under the card's keys are still there.
    expect([...second.recallHuntRates().keys()]).toEqual(['lair:1-297-312', 'loop:Slums']);
    expect(said).toEqual([
      t('notices.world.belongings.oldHuntRatesDropped', { fileName: 'vaelor.json', count: 3 })
    ]);
    second.close();
    const written = JSON.parse(fs.readFileSync(file, 'utf8')) as { huntRates: object };
    expect(Object.keys(written.huntRates)).toEqual(['lair:1-297-312', 'loop:Slums']);

    const third = new Belongings({ file, realm: REALM, notify: (message) => said.push(message) });
    expect(third.recallHuntRates().size).toBe(2);
    expect(said).toHaveLength(1);
  });
});

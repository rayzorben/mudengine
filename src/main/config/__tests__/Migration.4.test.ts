import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { parse, parseDocument } from 'yaml';
import { migrateHome, type MigrationOptions } from '../Migration';
import { homeAt, type Home } from '../../app/home';
import { DEFAULT_CONFIG } from '../../../shared/config';
import { DEFAULT_INTERNAL } from '../../../shared/internal';
import { ACTIONABLE_REMOTES } from '../../../shared/remotes';
import { t } from '../../app/i18n';
import { notesOf } from '../../app/copyMatch';
import { playedKey, playedStamp, realmKey } from '../../world/RealmLore';
import { at, migrate, profile, useMigrationHome } from './migrationHome';

useMigrationHome();

describe('training is stated', () => {
  let home: Home;
  let dir: string;
  const said: string[] = [];

  const migrate = (): void =>
    migrateHome({ home, legacyOptions: [], note: (message) => said.push(message) });

  const automation = (): Record<string, unknown> =>
    (parse(fs.readFileSync(home.options, 'utf8')).automation ?? {}) as Record<string, unknown>;

  beforeEach(() => {
    said.length = 0;
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-training-'));
    home = homeAt(dir);
    fs.mkdirSync(path.dirname(home.options), { recursive: true });
  });

  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('writes the whole block off and wanting nothing, after movement, into the options file alone, once', () => {
    fs.writeFileSync(
      home.options,
      'automation:\n  movement:\n    openDoors: true\n  spells:\n    attack: mmis\n',
      'utf8'
    );
    const profile = home.profile('vaelor');
    fs.mkdirSync(path.dirname(profile.file), { recursive: true });
    fs.writeFileSync(
      profile.file,
      'name: Vaelor\nautomation:\n  movement:\n    sneak: true\n',
      'utf8'
    );
    migrate();
    expect(automation()['train']).toEqual(DEFAULT_CONFIG.automation.train);
    const text = fs.readFileSync(home.options, 'utf8');
    // Between the two the file stated, as the template orders them.
    const keys = Object.keys(automation());
    expect(keys.indexOf('movement')).toBeLessThan(keys.indexOf('train'));
    expect(keys.indexOf('train')).toBeLessThan(keys.indexOf('spells'));
    expect(notesOf(said, 'notices.migration.training')).toHaveLength(1);
    expect(parse(fs.readFileSync(profile.file, 'utf8')).automation).not.toHaveProperty('train');
    migrate();
    expect(fs.readFileSync(home.options, 'utf8')).toBe(text);
  });

  /*
   * A block the file already states keeps what it says — `statedTheTraining`
   * writes a whole block or nothing — but the keys added to it *since* are
   * written in by `statedTheLevelling`, which is the other half of the same
   * rule: a key added inside a block reaches nobody who already has one.
   */
  it('leaves what a stated block says alone, and adds the keys it predates', () => {
    fs.writeFileSync(home.options, 'automation:\n  train:\n    stats: true\n', 'utf8');
    migrate();
    expect(automation()['train']).toEqual({
      stats: true,
      levels: false,
      trainer: 0,
      statHorizon: DEFAULT_CONFIG.automation.train.statHorizon
    });
  });

  /*
   * And collecting the level comes first in the block, because it comes first
   * in time: the points `stats` spends are awarded by the level `levels`
   * collects.
   */
  it('puts the levelling keys at the head of the block, and says so once', () => {
    fs.writeFileSync(home.options, 'automation:\n  train:\n    stats: true\n', 'utf8');
    migrate();
    const train = automation()['train'] as Record<string, unknown>;
    expect(Object.keys(train)).toEqual(['levels', 'trainer', 'stats', 'statHorizon']);
    expect(
      notesOf(said, 'notices.migration.levelling.one', 'notices.migration.levelling.many')
    ).toHaveLength(1);
    const after = fs.readFileSync(home.options, 'utf8');
    migrate();
    expect(fs.readFileSync(home.options, 'utf8')).toBe(after);
  });
});

/**
 * The account's two prompts become rows in the login script.
 *
 * They were answered off the block type — two regexes over this realm family's
 * own wording — so a BBS that asks `Login ID:` had a client that could answer
 * its menus and not its login. Every script somebody already has therefore
 * answers one prompt fewer than it used to, and gets the pair written in.
 */
describe('the account joins the login script', () => {
  const server = (): Record<string, unknown> =>
    parse(fs.readFileSync(at.home.server('para').file, 'utf8')) as Record<string, unknown>;

  function realm(login: string): void {
    const scope = at.home.server('para');
    fs.mkdirSync(scope.dir, { recursive: true });
    fs.writeFileSync(
      scope.file,
      `name: Paradigm\nhost: paramud.mudinfo.net\nport: 2323\n${login}`,
      'utf8'
    );
  }

  it('writes both rows at the front of a realm that states a script', () => {
    // At the front because that is where a BBS asks: the account comes before
    // the menus that depend on having one.
    realm("login:\n  - when: 'Please enter your selection'\n    send: P\n");
    migrate();
    expect(server()['login']).toEqual([
      { when: 'Please enter your username', send: '{user}' },
      { when: 'Please enter your password', send: '{password}' },
      { when: 'Please enter your selection', send: 'P' }
    ]);
    expect(at.said.join('\n')).toContain(at.home.server('para').file);
    // Said, by the matcher the scripts left alone are checked with.
    expect(
      notesOf(
        at.said,
        'notices.migration.accountJoinedTheScript.one',
        'notices.migration.accountJoinedTheScript.many'
      )
    ).toHaveLength(1);
  });

  it('writes them into the options file and a character that states its own', () => {
    fs.mkdirSync(path.dirname(at.home.options), { recursive: true });
    fs.writeFileSync(
      at.home.options,
      "connection:\n  login:\n    steps:\n      - when: 'Please select a character'\n        send: '1'\n",
      'utf8'
    );
    const scope = at.home.profile('soul');
    fs.mkdirSync(scope.dir, { recursive: true });
    fs.writeFileSync(
      scope.file,
      "server: Paradigm\nlogin:\n  steps:\n    - when: 'Please select a character'\n      send: '2'\n",
      'utf8'
    );
    migrate();

    const options = parse(fs.readFileSync(at.home.options, 'utf8')) as {
      connection: { login: { steps: unknown[] } };
    };
    expect(options.connection.login.steps[0]).toEqual({
      when: 'Please enter your username',
      send: '{user}'
    });
    const profile = parse(fs.readFileSync(scope.file, 'utf8')) as { login: { steps: unknown[] } };
    expect(profile.login.steps).toHaveLength(3);
    expect(profile.login.steps[1]).toEqual({
      when: 'Please enter your password',
      send: '{password}'
    });
  });

  /*
   * A list already naming a credential is one somebody has written rows for,
   * and a second pair would answer the same prompt twice — the second answer
   * landing at whatever came next. This is what makes it idempotent, which a
   * list entry is not for free.
   */
  it('leaves a script that already asks for the account alone, and runs twice safely', () => {
    realm(
      "login:\n  - when: 'Login ID'\n    send: '{user}'\n  - when: 'Password'\n    send: '{password}'\n"
    );
    migrate();
    expect(
      notesOf(
        at.said,
        'notices.migration.accountJoinedTheScript.one',
        'notices.migration.accountJoinedTheScript.many'
      )
    ).toEqual([]);

    realm("login:\n  - when: 'Please enter your selection'\n    send: P\n");
    migrate();
    const after = fs.readFileSync(at.home.server('para').file, 'utf8');
    migrate();
    expect(fs.readFileSync(at.home.server('para').file, 'utf8')).toBe(after);
  });

  /*
   * A stated but empty `login:` means *this realm has no menus* — and on a
   * realm file it is also what makes a character there inherit the options
   * file's script. Two rows would turn that inheritance off and take the menus
   * with it.
   */
  it('writes nothing into an empty list or a file that states no script', () => {
    realm('login: []\n');
    migrate();
    expect(server()['login']).toEqual([]);

    realm('');
    migrate();
    expect(server()['login']).toBeUndefined();
    expect(
      notesOf(
        at.said,
        'notices.migration.accountJoinedTheScript.one',
        'notices.migration.accountJoinedTheScript.many'
      )
    ).toEqual([]);
  });

  it('keeps the comments, and never writes a credential down', () => {
    realm("# The user's own note.\nlogin:\n  - when: 'Please enter your selection'\n    send: P\n");
    migrate();
    const text = fs.readFileSync(at.home.server('para').file, 'utf8');
    expect(text).toContain("# The user's own note.");
    expect(text).toContain('{user}');
    // Every message names a path and a count; these files hold passwords.
    expect(at.said.join('\n')).not.toContain('{password}');
  });
});

/**
 * A pager row is marked to answer every screenful.
 *
 * `(N)onstop, (Q)uit, or (C)ontinue?` is asked once per screenful, so the
 * prompt coming back is the answer working — the opposite of a menu, which the
 * script's once-per-row rule was written for. Measured on bearfather: the
 * script's `Q` stopped the first pageful and the login then sat at the second
 * prompt for the rest of the connection.
 */
describe('a pager answers every screenful', () => {
  const server = (): Record<string, unknown> =>
    parse(fs.readFileSync(at.home.server('bf').file, 'utf8')) as Record<string, unknown>;

  function realm(login: string): void {
    const scope = at.home.server('bf');
    fs.mkdirSync(scope.dir, { recursive: true });
    fs.writeFileSync(
      scope.file,
      `name: Bearfather
host: bbs.bearfather.net
port: 23
${login}`,
      'utf8'
    );
  }

  it('ticks the pager row and leaves the menus once-only', () => {
    realm(
      "login:\n  - when: 'Login ID'\n    send: '{user}'\n" +
        "  - when: '(N)onstop, (Q)uit, or (C)ontinue?'\n    send: Q\n" +
        "  - when: 'Make Your Selection'\n    send: M\n"
    );
    migrate();
    expect(server()['login']).toEqual([
      { when: 'Login ID', send: '{user}' },
      { when: '(N)onstop, (Q)uit, or (C)ontinue?', send: 'Q', repeat: true },
      { when: 'Make Your Selection', send: 'M' }
    ]);
    expect(at.said.join('\n')).toContain(at.home.server('bf').file);
    // Said, by the matcher the stated flag is checked with.
    expect(
      notesOf(at.said, 'notices.migration.pagerRepeats.one', 'notices.migration.pagerRepeats.many')
    ).toHaveLength(1);
  });

  it('leaves a stated flag alone, and runs twice safely', () => {
    // Somebody who has turned it off has answered the question; a migration
    // that overwrote that would be the client arguing with them.
    //
    // The account row is there so `theAccountJoinedTheScript`, which runs
    // first, leaves this script alone: what is under test is the pager flag.
    realm(
      "login:\n  - when: 'Login ID'\n    send: '{user}'\n" +
        "  - when: 'or (C)ontinue'\n    send: Q\n    repeat: false\n"
    );
    migrate();
    expect(server()['login']).toEqual([
      { when: 'Login ID', send: '{user}' },
      { when: 'or (C)ontinue', send: 'Q', repeat: false }
    ]);
    expect(
      notesOf(at.said, 'notices.migration.pagerRepeats.one', 'notices.migration.pagerRepeats.many')
    ).toEqual([]);

    realm(
      "login:\n  - when: 'Login ID'\n    send: '{user}'\n" +
        "  - when: '(N)onstop, (Q)uit, or (C)ontinue?'\n    send: Q\n"
    );
    migrate();
    const after = fs.readFileSync(at.home.server('bf').file, 'utf8');
    migrate();
    expect(fs.readFileSync(at.home.server('bf').file, 'utf8')).toBe(after);
  });

  it('never ticks a row that sends a credential', () => {
    // Whatever it is worded like: the account's once-per-connection is what
    // stops a password being retried into a lockout.
    realm("login:\n  - when: 'or (C)ontinue'\n    send: '{password}'\n");
    migrate();
    expect(server()['login']).toEqual([{ when: 'or (C)ontinue', send: '{password}' }]);
  });
});

/*
 * The Omniverse realms shipped with MajorBBS's login (2026-11-30); a copy
 * still holding it takes the realm's corrected one. Against the real shipped
 * files, since the comparison is with what shipped.
 */
describe('a shipped login corrected from the wire', () => {
  const shipped = path.resolve('resources/servers');
  const worlds = {
    shippedDir: path.resolve('resources/world'),
    resourcesDir: path.resolve('resources')
  };
  const loginIn = (file: string): unknown =>
    (parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>)['login'];
  const majorbbs = loginIn(path.join(shipped, 'majorbbs', 'server.yaml'));

  function copy(id: string, login: unknown): string {
    const scope = at.home.server(id);
    fs.mkdirSync(scope.dir, { recursive: true });
    const text = fs.readFileSync(path.join(shipped, id, 'server.yaml'), 'utf8');
    const document = parseDocument(text);
    document.set('login', login);
    fs.writeFileSync(scope.file, String(document), 'utf8');
    return scope.file;
  }

  it('replaces the MajorBBS rows in an Omniverse copy, once', () => {
    const file = copy('omniverse-stock', majorbbs);
    migrate(false, worlds);
    expect(loginIn(file)).toEqual(loginIn(path.join(shipped, 'omniverse-stock', 'server.yaml')));
    expect(at.said.filter((note) => note.includes(file))).toEqual([
      t('notices.migration.shippedLoginCorrected', { file })
    ]);
    expect(loginIn(`${file}.bak`)).toEqual(majorbbs);

    const after = fs.readFileSync(file, 'utf8');
    migrate(false, worlds);
    expect(fs.readFileSync(file, 'utf8')).toBe(after);
    expect(at.said.filter((note) => note.includes(file))).toEqual([]);
  });

  it('leaves a list the player changed, and a realm that still ships MajorBBS rows', () => {
    const edited = [...(majorbbs as unknown[]), { when: 'Please make your selection', send: 'm' }];
    const omniverse = copy('omniverse-omnimud', edited);
    const bbs = copy('majorbbs', majorbbs);
    const untouched = copy('omniverse-stock', majorbbs);
    migrate(false, worlds);
    // The positive control: the same run corrected the copy nobody changed.
    expect(at.said).toContain(t('notices.migration.shippedLoginCorrected', { file: untouched }));
    expect(loginIn(omniverse)).toEqual(edited);
    expect(loginIn(bbs)).toEqual(majorbbs);
    expect(fs.existsSync(`${omniverse}.bak`)).toBe(false);
  });
});

/*
 * The fourth cure (`statedTheFreedomCure`, todo 810): a key inside a `cures:`
 * block the file already states reaches nobody through the template, so a
 * block listing three would go on saying nothing about the fourth.
 */
describe('the Freedom cure is stated', () => {
  const cures = (file: string): Record<string, unknown> =>
    (
      parse(fs.readFileSync(file, 'utf8')) as {
        automation: { spells: { cures: Record<string, unknown> } };
      }
    ).automation.spells.cures;

  const write = (file: string, body: string): void => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `automation:\n  spells:\n${body}`, 'utf8');
  };

  it('writes it blank, directly after disease, into a profile, and says so', () => {
    const profile = at.home.profile('festus').file;
    write(
      profile,
      "    cures:\n      blindness: ''\n      poison: cure poison\n      disease: ''\n    blessings: []\n"
    );
    migrate();
    const stated = cures(profile);
    expect(stated).toEqual({ blindness: '', poison: 'cure poison', disease: '', freedom: '' });
    expect(Object.keys(stated)).toEqual(['blindness', 'poison', 'disease', 'freedom']);
    expect(
      notesOf(
        at.said,
        'notices.migration.freedomCureStated.one',
        'notices.migration.freedomCureStated.many'
      )
    ).toHaveLength(1);
    expect(at.said.join('\n')).toContain(profile);
  });

  it('never overwrites a stated spell, never adds a block the file lacks, and runs twice safely', () => {
    const named = at.home.profile('soul').file;
    write(named, '    cures:\n      freedom: free\n');
    // A file stating `spells:` without `cures:` takes the whole default and is left alone.
    write(at.home.options, '    minMana: 0.15\n');
    migrate();
    expect(cures(named)).toEqual({ freedom: 'free' });
    const options = parse(fs.readFileSync(at.home.options, 'utf8')) as {
      automation: { spells: Record<string, unknown> };
    };
    expect(options.automation.spells['cures']).toBeUndefined();
    expect(
      notesOf(
        at.said,
        'notices.migration.freedomCureStated.one',
        'notices.migration.freedomCureStated.many'
      )
    ).toEqual([]);

    const bare = at.home.profile('yang').file;
    write(bare, "    cures:\n      blindness: ''\n");
    migrate();
    const once = fs.readFileSync(bare, 'utf8');
    expect(cures(bare)).toEqual({ blindness: '', freedom: '' });
    migrate();
    expect(fs.readFileSync(bare, 'utf8')).toBe(once);
    expect(
      notesOf(
        at.said,
        'notices.migration.freedomCureStated.one',
        'notices.migration.freedomCureStated.many'
      )
    ).toEqual([]);
  });
});

/* `theManaPairRests` (the user, 2026-10-03): the mana pair rests for mana, and meditating is a switch. */
describe('the mana pair rests for mana', () => {
  const write = (file: string, body: string): void => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `automation:\n  health:\n${body}`, 'utf8');
  };
  const healthOf = (file: string): Record<string, unknown> =>
    (parse(fs.readFileSync(file, 'utf8')) as { automation: { health: Record<string, unknown> } })
      .automation.health;

  it('renames the pair in place, keeps the figures, and turns Use Meditate on where it meditated, once', () => {
    const profile = at.home.profile('festus').file;
    write(
      profile,
      '    restBelow: 0.4\n    meditateBelow: 0.2\n    meditateTo: 0.9\n    useWards: true\n'
    );
    migrate(true);
    const text = fs.readFileSync(profile, 'utf8');
    const health = healthOf(profile);
    const keys = Object.keys(health);
    expect(keys).not.toContain('meditateBelow');
    expect(keys).not.toContain('meditateTo');
    expect(keys.indexOf('restToMana')).toBe(keys.indexOf('restBelowMana') + 1);
    expect(keys.indexOf('useMeditate')).toBe(keys.indexOf('restToMana') + 1);
    expect(health['restBelowMana']).toBe(0.2);
    expect(health['restToMana']).toBe(0.9);
    expect(health['useMeditate']).toBe(true);
    expect(health['meditateFirst']).toBe(false);
    expect(text).toContain('Rest for mana with `med` rather than `rest`');
    expect(
      notesOf(at.said, 'notices.migration.manaRest.one', 'notices.migration.manaRest.many')
    ).toHaveLength(1);
    migrate(true);
    expect(fs.readFileSync(profile, 'utf8')).toBe(text);
  });

  it('states Use Meditate at its default where the file never rested for mana (todo 50)', () => {
    const profile = at.home.profile('soul').file;
    write(profile, '    restBelow: 0.4\n    meditateBelow: 0\n');
    migrate(true);
    const health = healthOf(profile);
    expect(health['restBelowMana']).toBe(0);
    expect(health['restToMana']).toBe(0);
    expect(health['useMeditate']).toBe(true);
  });
});

/* `statedThePartyPacing` (todo 831): MegaMUD's party settings after askForHealBelow, with the template's words. */
describe('the party settings are stated', () => {
  it('writes them in order after askForHealBelow, once, and never over a stated one', () => {
    const profile = at.home.profile('festus').file;
    fs.mkdirSync(path.dirname(profile), { recursive: true });
    fs.writeFileSync(
      profile,
      'automation:\n  party:\n    restWithLeader: true\n    askForHealBelow: 0.4\n    parSeconds: 20\n',
      'utf8'
    );
    migrate(true);
    const text = fs.readFileSync(profile, 'utf8');
    const party = (parse(text) as { automation: { party: Record<string, unknown> } }).automation
      .party;
    // Other steps add their own keys to the block; these keep the template's order.
    const mine = new Set([
      'askForHealBelow',
      'waitBelow',
      'waitMinutes',
      'ignoreWait',
      'ignoreParty',
      'askHealth',
      'parSeconds',
      'parAfterRound'
    ]);
    expect(Object.keys(party).filter((key) => mine.has(key))).toEqual([
      'askForHealBelow',
      'waitBelow',
      'waitMinutes',
      'ignoreWait',
      'ignoreParty',
      'askHealth',
      'parSeconds',
      'parAfterRound'
    ]);
    expect(party['parSeconds']).toBe(20);
    expect(party['askHealth']).toBe(true);
    expect(text).toContain("MegaMUD's Wait For Party Members");
    expect(
      notesOf(at.said, 'notices.migration.partyPacing.one', 'notices.migration.partyPacing.many')
    ).toHaveLength(1);
    migrate(true);
    expect(fs.readFileSync(profile, 'utf8')).toBe(text);
  });

  /* `statedParWhenCleared` (the user, 2026-12-01): par when the room is cleared, and every 3 rounds. */
  it('adds Send Par When Cleared and moves the shipped 5 rounds to 3, once', () => {
    const partyOf = (file: string): Record<string, unknown> =>
      (parse(fs.readFileSync(file, 'utf8')) as { automation: { party: Record<string, unknown> } })
        .automation.party;
    const write = (name: string, rounds: number): string => {
      const file = at.home.profile(name).file;
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const body = `automation:\n  party:\n    askForHealBelow: 0\n    parAfterRound: false\n    parEveryRounds: ${rounds}\n`;
      fs.writeFileSync(file, body, 'utf8');
      return file;
    };
    const shipped = write('rayzor', 5);
    const chosen = write('yang', 8);
    migrate(true);
    expect(partyOf(shipped)).toMatchObject({ parEveryRounds: 3, parWhenCleared: true });
    expect(partyOf(chosen)).toMatchObject({ parEveryRounds: 8, parWhenCleared: true });
    const keys = Object.keys(partyOf(shipped));
    expect(keys.indexOf('parWhenCleared')).toBe(keys.indexOf('parAfterRound') + 1);
    expect(notesOf(at.said, 'notices.migration.parWhenCleared')).toHaveLength(1);
    // Only the file that moved is named.
    const movedNotes = notesOf(at.said, 'notices.migration.parEveryRounds');
    expect(movedNotes).toHaveLength(1);
    expect(movedNotes[0]).toContain(shipped);
    expect(movedNotes[0]).not.toContain(chosen);
    // A 5 chosen once the key is in stays 5.
    const text = fs.readFileSync(shipped, 'utf8');
    fs.writeFileSync(shipped, text.replace('parEveryRounds: 3', 'parEveryRounds: 5'));
    migrate(true);
    expect(partyOf(shipped)).toMatchObject({ parEveryRounds: 5, parWhenCleared: true });
  });
});

// Buy a light first (todo 11): on after extinguishInLight, with the template's paragraph, once.
describe('buying a light is stated', () => {
  let home: Home;
  let dir: string;
  const said: string[] = [];

  const migrate = (): void =>
    migrateHome({
      home,
      legacyOptions: [],
      note: (message) => said.push(message),
      template: path.resolve('resources/config/default.yaml')
    });

  beforeEach(() => {
    said.length = 0;
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-buy-light-'));
    home = homeAt(dir);
    fs.mkdirSync(path.dirname(home.options), { recursive: true });
  });

  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('writes the switch on after extinguishInLight, once, and leaves a stated one alone', () => {
    fs.writeFileSync(
      home.options,
      'automation:\n  movement:\n    provideLight: true\n    extinguishInLight: true\n    sneak: false\n',
      'utf8'
    );
    const soul = home.profile('soul').file;
    fs.mkdirSync(path.dirname(soul), { recursive: true });
    fs.writeFileSync(soul, 'name: Soul\nautomation:\n  movement:\n    buyLight: false\n', 'utf8');
    migrate();
    const text = fs.readFileSync(home.options, 'utf8');
    const movement = (parse(text).automation as Record<string, Record<string, unknown>>)[
      'movement'
    ]!;
    const keys = Object.keys(movement);
    expect(keys[keys.indexOf('extinguishInLight') + 1]).toBe('buyLight');
    expect(movement['buyLight']).toBe(true);
    expect(text).toContain('# Buy a light before the dark.');
    expect(fs.readFileSync(soul, 'utf8')).toContain('buyLight: false');
    expect(
      notesOf(said, 'notices.migration.buyLight.one', 'notices.migration.buyLight.many')
    ).toHaveLength(1);
    migrate();
    expect(fs.readFileSync(home.options, 'utf8')).toBe(text);
  });
});

// Aliases (todo 74): empty after afk in the options file, with the template's paragraph, once.
describe('the aliases are stated', () => {
  let home: Home;
  let dir: string;
  const said: string[] = [];

  const migrate = (): void =>
    migrateHome({
      home,
      legacyOptions: [],
      note: (message) => said.push(message),
      template: path.resolve('resources/config/default.yaml')
    });

  beforeEach(() => {
    said.length = 0;
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-aliases-'));
    home = homeAt(dir);
    fs.mkdirSync(path.dirname(home.options), { recursive: true });
  });

  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('writes an empty list after afk in the options file, once', () => {
    fs.writeFileSync(
      home.options,
      'automation:\n  afk:\n    enabled: false\n  movement:\n    sneak: false\n',
      'utf8'
    );
    const soul = home.profile('soul').file;
    fs.mkdirSync(path.dirname(soul), { recursive: true });
    fs.writeFileSync(soul, 'name: Soul\nautomation:\n  afk:\n    enabled: true\n', 'utf8');
    migrate();
    const text = fs.readFileSync(home.options, 'utf8');
    const automation = parse(text).automation as Record<string, unknown>;
    const keys = Object.keys(automation);
    expect(keys[keys.indexOf('afk') + 1]).toBe('aliases');
    expect(automation['aliases']).toEqual({});
    // A character's own list only adds to the options file's, so its file is left alone.
    expect(parse(fs.readFileSync(soul, 'utf8')).automation).not.toHaveProperty('aliases');
    expect(notesOf(said, 'notices.migration.aliases')).toHaveLength(1);
    migrate();
    expect(fs.readFileSync(home.options, 'utf8')).toBe(text);
  });
});

// The stash list (2026-12-12, issue 11): empty after supplies, options file only, once.
describe('the stash list is stated', () => {
  let home: Home;
  let dir: string;
  const said: string[] = [];

  const migrate = (): void =>
    migrateHome({
      home,
      legacyOptions: [],
      note: (message) => said.push(message),
      template: path.resolve('resources/config/default.yaml')
    });

  beforeEach(() => {
    said.length = 0;
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-stash-'));
    home = homeAt(dir);
    fs.mkdirSync(path.dirname(home.options), { recursive: true });
  });

  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('writes an empty list after supplies in the options file, once', () => {
    fs.writeFileSync(
      home.options,
      'automation:\n  supplies:\n    enabled: true\n  loot:\n    coins: false\n',
      'utf8'
    );
    const soul = home.profile('soul').file;
    fs.mkdirSync(path.dirname(soul), { recursive: true });
    fs.writeFileSync(soul, 'name: Soul\nautomation:\n  supplies:\n    enabled: true\n', 'utf8');
    migrate();
    const text = fs.readFileSync(home.options, 'utf8');
    const automation = parse(text).automation as Record<string, unknown>;
    const keys = Object.keys(automation);
    expect(keys[keys.indexOf('supplies') + 1]).toBe('stash');
    expect(automation['stash']).toEqual({ items: [] });
    expect(parse(fs.readFileSync(soul, 'utf8')).automation).not.toHaveProperty('stash');
    expect(notesOf(said, 'notices.migration.stashList')).toHaveLength(1);
    migrate();
    expect(fs.readFileSync(home.options, 'utf8')).toBe(text);
  });

  it('writes an empty sell list after the stash list, with the template paragraph, once', () => {
    fs.writeFileSync(home.options, 'automation:\n  stash:\n    items: []\n', 'utf8');
    migrate();
    const text = fs.readFileSync(home.options, 'utf8');
    const keys = Object.keys(parse(text).automation as Record<string, unknown>);
    expect(keys[keys.indexOf('stash') + 1]).toBe('sell');
    expect(parse(text).automation.sell).toEqual({ items: [] });
    expect(text).toContain("MegaMUD's Auto-Sell on an item");
    expect(notesOf(said, 'notices.migration.sellList')).toHaveLength(1);
    migrate();
    expect(fs.readFileSync(home.options, 'utf8')).toBe(text);
  });
});

// Run between rounds (2026-10-04): on after sneak, with the template's paragraph, once.
describe('running between rounds is stated', () => {
  let home: Home;
  let dir: string;
  const said: string[] = [];

  const migrate = (): void =>
    migrateHome({
      home,
      legacyOptions: [],
      note: (message) => said.push(message),
      template: path.resolve('resources/config/default.yaml')
    });

  beforeEach(() => {
    said.length = 0;
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-run-rounds-'));
    home = homeAt(dir);
    fs.mkdirSync(path.dirname(home.options), { recursive: true });
  });

  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('writes the switch on after sneak, once, and leaves a stated one alone', () => {
    fs.writeFileSync(
      home.options,
      'automation:\n  movement:\n    sneak: false\n    provideLight: true\n',
      'utf8'
    );
    const soul = home.profile('soul').file;
    fs.mkdirSync(path.dirname(soul), { recursive: true });
    fs.writeFileSync(
      soul,
      'name: Soul\nautomation:\n  movement:\n    runBetweenRounds: false\n',
      'utf8'
    );
    migrate();
    const text = fs.readFileSync(home.options, 'utf8');
    const movement = (parse(text).automation as Record<string, Record<string, unknown>>)[
      'movement'
    ]!;
    const keys = Object.keys(movement);
    // After sneak, with the sneak's own refusal count (todo 118) between them.
    expect(keys.indexOf('runBetweenRounds')).toBeGreaterThan(keys.indexOf('sneak'));
    expect(movement['runBetweenRounds']).toBe(true);
    expect(text).toContain('# Time a run to the combat rounds');
    expect(fs.readFileSync(soul, 'utf8')).toContain('runBetweenRounds: false');
    expect(
      notesOf(
        said,
        'notices.migration.runBetweenRounds.one',
        'notices.migration.runBetweenRounds.many'
      )
    ).toHaveLength(1);
    migrate();
    expect(fs.readFileSync(home.options, 'utf8')).toBe(text);
  });
});

// Re-equip after recover corpse (todo 39): on after the recovery's floor, once.
describe('re-equipping after recover corpse is stated', () => {
  let home: Home;
  let dir: string;
  const said: string[] = [];

  const migrate = (): void =>
    migrateHome({
      home,
      legacyOptions: [],
      note: (message) => said.push(message),
      template: path.resolve('resources/config/default.yaml')
    });

  beforeEach(() => {
    said.length = 0;
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-reequip-'));
    home = homeAt(dir);
    fs.mkdirSync(path.dirname(home.options), { recursive: true });
  });

  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('writes the switch on after recoverGearFloor, once, and leaves a stated one alone', () => {
    fs.writeFileSync(
      home.options,
      'automation:\n  movement:\n    recoverGear: false\n    recoverGearTries: 2\n    recoverGearFloor: 2\n    provideLight: true\n',
      'utf8'
    );
    const soul = home.profile('soul').file;
    fs.mkdirSync(path.dirname(soul), { recursive: true });
    fs.writeFileSync(
      soul,
      'name: Soul\nautomation:\n  movement:\n    reequipOnRecover: false\n',
      'utf8'
    );
    migrate();
    const text = fs.readFileSync(home.options, 'utf8');
    const movement = (parse(text).automation as Record<string, Record<string, unknown>>)[
      'movement'
    ]!;
    const keys = Object.keys(movement);
    expect(keys[keys.indexOf('recoverGearFloor') + 1]).toBe('reequipOnRecover');
    expect(movement['reequipOnRecover']).toBe(true);
    expect(text).toContain('# Put your gear back on after `recover corpse`');
    expect(fs.readFileSync(soul, 'utf8')).toContain('reequipOnRecover: false');
    expect(
      notesOf(
        said,
        'notices.migration.reequipOnRecover.one',
        'notices.migration.reequipOnRecover.many'
      )
    ).toHaveLength(1);
    migrate();
    expect(fs.readFileSync(home.options, 'utf8')).toBe(text);
  });
});

// The hours a death holds the saved gear (todo 82): after the re-equip switch, once.
describe('the hours a death keeps the saved gear are stated', () => {
  let home: Home;
  let dir: string;
  const said: string[] = [];

  const migrate = (): void =>
    migrateHome({
      home,
      legacyOptions: [],
      note: (message) => said.push(message),
      template: path.resolve('resources/config/default.yaml')
    });

  beforeEach(() => {
    said.length = 0;
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-gear-lock-'));
    home = homeAt(dir);
    fs.mkdirSync(path.dirname(home.options), { recursive: true });
  });

  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('writes the template hours after reequipOnRecover, once, and leaves a stated one alone', () => {
    fs.writeFileSync(
      home.options,
      'automation:\n  movement:\n    recoverGear: false\n    recoverGearTries: 2\n    recoverGearFloor: 2\n    reequipOnRecover: true\n',
      'utf8'
    );
    const soul = home.profile('soul').file;
    fs.mkdirSync(path.dirname(soul), { recursive: true });
    fs.writeFileSync(soul, 'name: Soul\nautomation:\n  movement:\n    gearLockHours: 1\n', 'utf8');
    migrate();
    const text = fs.readFileSync(home.options, 'utf8');
    const movement = (parse(text).automation as Record<string, Record<string, unknown>>)[
      'movement'
    ]!;
    const keys = Object.keys(movement);
    expect(keys[keys.indexOf('reequipOnRecover') + 1]).toBe('gearLockHours');
    expect(movement['gearLockHours']).toBe(3);
    expect(fs.readFileSync(soul, 'utf8')).toContain('gearLockHours: 1');
    expect(
      notesOf(said, 'notices.migration.gearLockHours.one', 'notices.migration.gearLockHours.many')
    ).toHaveLength(1);
    migrate();
    expect(fs.readFileSync(home.options, 'utf8')).toBe(text);
  });

  // The death pile's pick-up (2026-12-01): on after gearLockHours, once.
  it('writes takeDeathPile on after gearLockHours, once, and leaves a stated one alone', () => {
    fs.writeFileSync(
      home.options,
      'automation:\n  movement:\n    reequipOnRecover: true\n    gearLockHours: 3\n    walkWhileBlind: false\n',
      'utf8'
    );
    const soul = home.profile('soul').file;
    fs.mkdirSync(path.dirname(soul), { recursive: true });
    fs.writeFileSync(
      soul,
      'name: Soul\nautomation:\n  movement:\n    takeDeathPile: false\n',
      'utf8'
    );
    migrate();
    const text = fs.readFileSync(home.options, 'utf8');
    const movement = (parse(text).automation as Record<string, Record<string, unknown>>)[
      'movement'
    ]!;
    const keys = Object.keys(movement);
    expect(keys[keys.indexOf('gearLockHours') + 1]).toBe('takeDeathPile');
    expect(movement['takeDeathPile']).toBe(true);
    expect(fs.readFileSync(soul, 'utf8')).toContain('takeDeathPile: false');
    expect(
      notesOf(said, 'notices.migration.takeDeathPile.one', 'notices.migration.takeDeathPile.many')
    ).toHaveLength(1);
    migrate();
    expect(fs.readFileSync(home.options, 'utf8')).toBe(text);
  });
});

// Armour for the room (todo 69): on after offRound, once.
describe('wearing resist gear for the room is stated', () => {
  let home: Home;
  let dir: string;
  const said: string[] = [];

  const migrate = (): void =>
    migrateHome({
      home,
      legacyOptions: [],
      note: (message) => said.push(message),
      template: path.resolve('resources/config/default.yaml')
    });

  beforeEach(() => {
    said.length = 0;
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-resist-gear-'));
    home = homeAt(dir);
    fs.mkdirSync(path.dirname(home.options), { recursive: true });
  });

  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('writes the switch on after offRound, once, and leaves a stated one alone', () => {
    fs.writeFileSync(
      home.options,
      "automation:\n  gear:\n    enabled: false\n    sets: []\n    offRound:\n      item: ''\n      everyRounds: 0\n",
      'utf8'
    );
    const soul = home.profile('soul').file;
    fs.mkdirSync(path.dirname(soul), { recursive: true });
    fs.writeFileSync(soul, 'name: Soul\nautomation:\n  gear:\n    resists: false\n', 'utf8');
    migrate();
    const text = fs.readFileSync(home.options, 'utf8');
    const gear = (parse(text).automation as Record<string, Record<string, unknown>>)['gear']!;
    const keys = Object.keys(gear);
    expect(keys[keys.indexOf('offRound') + 1]).toBe('resists');
    expect(gear['resists']).toBe(true);
    expect(fs.readFileSync(soul, 'utf8')).toContain('resists: false');
    expect(
      notesOf(said, 'notices.migration.resistGear.one', 'notices.migration.resistGear.many')
    ).toHaveLength(1);
    migrate();
    expect(fs.readFileSync(home.options, 'utf8')).toBe(text);
  });
});

// The spell cast before a rest (todo 60): empty after meditateFirst, once.
describe('the spell cast before a rest is stated', () => {
  let home: Home;
  let dir: string;
  const said: string[] = [];

  const migrate = (): void =>
    migrateHome({
      home,
      legacyOptions: [],
      note: (message) => said.push(message),
      template: path.resolve('resources/config/default.yaml')
    });

  beforeEach(() => {
    said.length = 0;
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-rest-spell-'));
    home = homeAt(dir);
    fs.mkdirSync(path.dirname(home.options), { recursive: true });
  });

  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('writes it empty after meditateFirst, once, and leaves a typed one alone', () => {
    fs.writeFileSync(
      home.options,
      'automation:\n  health:\n    restBelow: 0.35\n    useMeditate: false\n    meditateFirst: false\n',
      'utf8'
    );
    const soul = home.profile('soul').file;
    fs.mkdirSync(path.dirname(soul), { recursive: true });
    fs.writeFileSync(soul, 'name: Soul\nautomation:\n  health:\n    restSpell: rhel\n', 'utf8');
    migrate();
    const text = fs.readFileSync(home.options, 'utf8');
    const health = (parse(text).automation as Record<string, Record<string, unknown>>)['health']!;
    const keys = Object.keys(health);
    expect(keys[keys.indexOf('meditateFirst') + 1]).toBe('restSpell');
    expect(health['restSpell']).toBe('');
    expect(fs.readFileSync(soul, 'utf8')).toContain('restSpell: rhel');
    expect(
      notesOf(said, 'notices.migration.restSpell.one', 'notices.migration.restSpell.many')
    ).toHaveLength(1);
    migrate();
    expect(fs.readFileSync(home.options, 'utf8')).toBe(text);
  });
});

// Better gear off the floor (todo 77): on after maxEncumbrance, once.
describe('taking better gear off the floor is stated', () => {
  let home: Home;
  let dir: string;
  const said: string[] = [];

  const migrate = (): void =>
    migrateHome({
      home,
      legacyOptions: [],
      note: (message) => said.push(message),
      template: path.resolve('resources/config/default.yaml')
    });

  beforeEach(() => {
    said.length = 0;
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-loot-upgrades-'));
    home = homeAt(dir);
    fs.mkdirSync(path.dirname(home.options), { recursive: true });
  });

  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('writes the switch off after maxEncumbrance, once, and leaves a stated one alone', () => {
    fs.writeFileSync(
      home.options,
      'automation:\n  loot:\n    coins: true\n    minPrice: 0\n    maxEncumbrance: 0\n',
      'utf8'
    );
    const soul = home.profile('soul').file;
    fs.mkdirSync(path.dirname(soul), { recursive: true });
    fs.writeFileSync(soul, 'name: Soul\nautomation:\n  loot:\n    upgrades: false\n', 'utf8');
    migrate();
    const text = fs.readFileSync(home.options, 'utf8');
    const loot = (parse(text).automation as Record<string, Record<string, unknown>>)['loot']!;
    const keys = Object.keys(loot);
    expect(keys[keys.indexOf('maxEncumbrance') + 1]).toBe('upgrades');
    expect(loot['upgrades']).toBe(false);
    expect(fs.readFileSync(soul, 'utf8')).toContain('upgrades: false');
    expect(
      notesOf(said, 'notices.migration.lootUpgrades.one', 'notices.migration.lootUpgrades.many')
    ).toHaveLength(1);
    migrate();
    expect(fs.readFileSync(home.options, 'utf8')).toBe(text);
  });
});

describe('Ask ? exp Each Level is stated beside the other asks (2026-12-03)', () => {
  let home: Home;
  let dir: string;
  const said: string[] = [];

  const migrate = (): void =>
    migrateHome({
      home,
      legacyOptions: [],
      note: (message) => said.push(message),
      template: path.resolve('resources/config/default.yaml')
    });

  beforeEach(() => {
    said.length = 0;
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-exp-table-ask-'));
    home = homeAt(dir);
    fs.mkdirSync(path.dirname(home.options), { recursive: true });
  });

  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('writes the switch on after abilitiesMinutes, once, and leaves a stated one alone', () => {
    fs.writeFileSync(
      home.options,
      'automation:\n  statline:\n    control: false\n  asks:\n    abilities: true\n    abilitiesMinutes: 720\n    spellbook: true\n',
      'utf8'
    );
    const soul = home.profile('soul').file;
    fs.mkdirSync(path.dirname(soul), { recursive: true });
    fs.writeFileSync(soul, 'name: Soul\nautomation:\n  asks:\n    expTable: false\n', 'utf8');
    migrate();
    const text = fs.readFileSync(home.options, 'utf8');
    const asks = (parse(text).automation as Record<string, Record<string, unknown>>)['asks']!;
    const keys = Object.keys(asks);
    expect(keys[keys.indexOf('abilitiesMinutes') + 1]).toBe('expTable');
    expect(asks['expTable']).toBe(true);
    expect(text).toMatch(/#[^\n]*\? exp once while the exp table has no row/);
    expect(fs.readFileSync(soul, 'utf8')).toContain('expTable: false');
    expect(
      notesOf(said, 'notices.migration.expTableAsk.one', 'notices.migration.expTableAsk.many')
    ).toHaveLength(1);
    migrate();
    expect(fs.readFileSync(home.options, 'utf8')).toBe(text);
  });

  it('writes Look at Item Uses Every after itemUses, once, and leaves a stated one alone', () => {
    fs.writeFileSync(
      home.options,
      'automation:\n  statline:\n    control: false\n  asks:\n    itemUses: true\n    expTable: true\n',
      'utf8'
    );
    const soul = home.profile('soul').file;
    fs.mkdirSync(path.dirname(soul), { recursive: true });
    fs.writeFileSync(soul, 'name: Soul\nautomation:\n  asks:\n    itemUsesMinutes: 0\n', 'utf8');
    migrate();
    const text = fs.readFileSync(home.options, 'utf8');
    const asks = (parse(text).automation as Record<string, Record<string, unknown>>)['asks']!;
    const keys = Object.keys(asks);
    expect(keys[keys.indexOf('itemUses') + 1]).toBe('itemUsesMinutes');
    expect(asks['itemUsesMinutes']).toBe(180);
    expect(text).toMatch(/#[^\n]*minutes old the uses of an item a route uses/);
    expect(fs.readFileSync(soul, 'utf8')).toContain('itemUsesMinutes: 0');
    expect(
      notesOf(said, 'notices.migration.itemUsesClock.one', 'notices.migration.itemUsesClock.many')
    ).toHaveLength(1);
    migrate();
    expect(fs.readFileSync(home.options, 'utf8')).toBe(text);
  });
});

describe('the gear weights are stated and Auto-Get Better Gear goes off once (todo 117)', () => {
  let home: Home;
  let dir: string;
  const said: string[] = [];

  const migrate = (): void =>
    migrateHome({
      home,
      legacyOptions: [],
      note: (message) => said.push(message),
      template: path.resolve('resources/config/default.yaml')
    });
  const lootOf = (file: string): Record<string, unknown> =>
    (parse(fs.readFileSync(file, 'utf8')).automation as Record<string, Record<string, unknown>>)[
      'loot'
    ]!;

  beforeEach(() => {
    said.length = 0;
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-gear-weights-'));
    home = homeAt(dir);
    fs.mkdirSync(path.dirname(home.options), { recursive: true });
  });

  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('adds the weights after upgrades with the paragraph, turns a true off, and keeps a later true', () => {
    fs.writeFileSync(home.options, 'automation:\n  loot:\n    upgrades: false\n', 'utf8');
    const festus = home.profile('festus').file;
    fs.mkdirSync(path.dirname(festus), { recursive: true });
    fs.writeFileSync(festus, 'name: Festus\nautomation:\n  loot:\n    upgrades: true\n', 'utf8');
    migrate();
    const loot = lootOf(festus);
    const keys = Object.keys(loot);
    expect(keys[keys.indexOf('upgrades') + 1]).toBe('gearWeights');
    expect(loot['upgrades']).toBe(false);
    expect(loot['gearWeights']).toEqual(DEFAULT_CONFIG.automation.loot.gearWeights);
    expect(fs.readFileSync(festus, 'utf8')).toContain('# How many of an item');
    expect(lootOf(home.options)['gearWeights']).toEqual(DEFAULT_CONFIG.automation.loot.gearWeights);
    expect(
      notesOf(said, 'notices.migration.gearWeights.one', 'notices.migration.gearWeights.many')
    ).toHaveLength(1);
    expect(
      notesOf(
        said,
        'notices.migration.lootUpgradesOff.one',
        'notices.migration.lootUpgradesOff.many'
      )
    ).toHaveLength(1);
    // The player turns it back on: a second run leaves the file as it is.
    fs.writeFileSync(
      festus,
      fs.readFileSync(festus, 'utf8').replace('upgrades: false', 'upgrades: true'),
      'utf8'
    );
    const text = fs.readFileSync(festus, 'utf8');
    said.length = 0;
    migrate();
    expect(fs.readFileSync(festus, 'utf8')).toBe(text);
    expect(lootOf(festus)['upgrades']).toBe(true);
    expect(said).toEqual([]);
  });
});

describe('the talk block is stated (todo 118)', () => {
  let home: Home;
  let dir: string;
  const said: string[] = [];

  const migrate = (): void =>
    migrateHome({
      home,
      legacyOptions: [],
      note: (message) => said.push(message),
      template: path.resolve('resources/config/default.yaml')
    });

  beforeEach(() => {
    said.length = 0;
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-talk-'));
    home = homeAt(dir);
    fs.mkdirSync(path.dirname(home.options), { recursive: true });
  });

  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('adds talk after onPartyChange with its paragraph, once', () => {
    fs.writeFileSync(home.options, 'automation:\n  onPartyChange: party\n  idle: {}\n', 'utf8');
    migrate();
    const automation = parse(fs.readFileSync(home.options, 'utf8')).automation as Record<
      string,
      unknown
    >;
    const keys = Object.keys(automation);
    expect(keys[keys.indexOf('onPartyChange') + 1]).toBe('talk');
    expect(automation['talk']).toEqual(DEFAULT_CONFIG.automation.talk);
    expect(fs.readFileSync(home.options, 'utf8')).toContain('# What this character learns');
    expect(notesOf(said, 'notices.migration.talkStated')).toHaveLength(1);
    const text = fs.readFileSync(home.options, 'utf8');
    said.length = 0;
    migrate();
    expect(fs.readFileSync(home.options, 'utf8')).toBe(text);
    expect(said).toEqual([]);
  });
});

describe('hanging up naked gets its own switch and its margin leaves internal.yaml (todo 118)', () => {
  let home: Home;
  let dir: string;
  const said: string[] = [];

  const migrate = (): void =>
    migrateHome({
      home,
      legacyOptions: [],
      note: (message) => said.push(message),
      template: path.resolve('resources/config/default.yaml')
    });
  const hangUpOf = (file: string): Record<string, unknown> =>
    (
      parse(fs.readFileSync(file, 'utf8')).automation as Record<
        string,
        Record<string, Record<string, unknown>>
      >
    )['safety']!['hangUp']!;

  beforeEach(() => {
    said.length = 0;
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-naked-'));
    home = homeAt(dir);
    fs.mkdirSync(path.dirname(home.options), { recursive: true });
  });

  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('states the switch after onPlayerInRoom and carries a margin the player changed', () => {
    fs.writeFileSync(
      home.options,
      'automation:\n  safety:\n    hangUp:\n      enabled: false\n      onPlayerInRoom: false\n',
      'utf8'
    );
    fs.writeFileSync(
      home.internal,
      'tuning:\n  session:\n    # The margin.\n    nakedHangMargin: 0.25\n    retreatSettleMs: 5000\n',
      'utf8'
    );
    // A character that states its own hang-up block gets the player's figure too.
    const festus = home.profile('festus').file;
    fs.mkdirSync(path.dirname(festus), { recursive: true });
    fs.writeFileSync(
      festus,
      'name: Festus\nautomation:\n  safety:\n    hangUp:\n      enabled: true\n',
      'utf8'
    );
    migrate();
    expect(hangUpOf(festus)['nakedMargin']).toBe(0.25);
    const hangUp = hangUpOf(home.options);
    const keys = Object.keys(hangUp);
    expect(keys.slice(keys.indexOf('onPlayerInRoom') + 1)).toEqual([
      'whenNaked',
      'nakedMargin',
      'afterRunSeconds'
    ]);
    expect(hangUp['whenNaked']).toBe(true);
    expect(hangUp['nakedMargin']).toBe(0.25);
    const internal = fs.readFileSync(home.internal, 'utf8');
    expect(internal).not.toContain('nakedHangMargin');
    expect(internal).not.toContain('# The margin.');
    expect(internal).toContain('retreatSettleMs: 5000');
    expect(notesOf(said, 'notices.migration.tuningPromoted')).toHaveLength(1);
    expect(notesOf(said, 'notices.migration.tuningCarried')).toHaveLength(1);
    const text = fs.readFileSync(home.options, 'utf8');
    said.length = 0;
    migrate();
    expect(fs.readFileSync(home.options, 'utf8')).toBe(text);
    expect(said).toEqual([]);
  });

  it('writes a carried figure into an options file that states no hang-up block', () => {
    fs.writeFileSync(home.options, 'automation:\n  enabled: true\n', 'utf8');
    fs.writeFileSync(home.internal, 'tuning:\n  session:\n    nakedHangMargin: 0.3\n', 'utf8');
    migrate();
    // The block the figure made is stated whole by the next step.
    expect(hangUpOf(home.options)).toEqual({
      nakedMargin: 0.3,
      afterRunSeconds: DEFAULT_CONFIG.automation.safety.hangUp.afterRunSeconds
    });
  });

  it('carries nothing when the player left the shipped figure', () => {
    fs.writeFileSync(
      home.options,
      'automation:\n  safety:\n    hangUp:\n      enabled: false\n',
      'utf8'
    );
    fs.writeFileSync(home.internal, 'tuning:\n  session:\n    nakedHangMargin: 0.1\n', 'utf8');
    migrate();
    expect(hangUpOf(home.options)['nakedMargin']).toBe(
      DEFAULT_CONFIG.automation.safety.hangUp.nakedMargin
    );
    expect(notesOf(said, 'notices.migration.tuningCarried')).toEqual([]);
  });
});

describe('the fixed figures of combat, spells, hang-up and gear become settings (todo 118)', () => {
  let home: Home;
  let dir: string;
  const said: string[] = [];

  const migrate = (): void =>
    migrateHome({
      home,
      legacyOptions: [],
      note: (message) => said.push(message),
      template: path.resolve('resources/config/default.yaml'),
      profileTemplate: path.resolve('resources/config/profile.default.yaml')
    });
  const automationOf = (file: string): Record<string, Record<string, unknown>> =>
    parse(fs.readFileSync(file, 'utf8')).automation as Record<string, Record<string, unknown>>;

  beforeEach(() => {
    said.length = 0;
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-choices-'));
    home = homeAt(dir);
    fs.mkdirSync(path.dirname(home.options), { recursive: true });
  });

  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('states each beside its switch, at the player own figure, in units a player reads', () => {
    fs.writeFileSync(
      home.options,
      [
        'automation:',
        '  combat:',
        '    enabled: false',
        '    maxMonsterExperience: 0',
        '  spells:',
        '    autoChoose: false',
        '    attack: ""',
        '    autoChooseHeal: false',
        '    autoChooseBlessings: false',
        '  safety:',
        '    hangUp:',
        '      enabled: false',
        '  gear:',
        '    resists: true',
        ''
      ].join('\n'),
      'utf8'
    );
    fs.writeFileSync(
      home.internal,
      [
        'tuning:',
        '  combat:',
        '    fledForgetMs: 600000',
        '    openAbove: 0.95',
        '  menace:',
        '    survivalSafeAbove: 0.7',
        '  spells:',
        '    killConfidence: 0.9',
        '  session:',
        '    hangUpAfterRunMs: 5000',
        '  placeGear:',
        '    minSaved: 5',
        ''
      ].join('\n'),
      'utf8'
    );
    migrate();
    const { combat, spells, safety, gear } = automationOf(home.options);
    const keys = Object.keys(combat!);
    const after = keys.indexOf('maxMonsterExperience') + 1;
    expect(keys.slice(after, after + 6)).toEqual([
      'attackCostly',
      'swapWeapons',
      'fledLevels',
      'fledForgetMinutes',
      'safeOddsAbove',
      'riskyOddsAbove'
    ]);
    expect(combat!['attackCostly']).toBe(false);
    expect(combat!['swapWeapons']).toBe(true);
    expect(combat!['fledForgetMinutes']).toBe(10);
    expect(combat!['safeOddsAbove']).toBe(0.7);
    const spellKeys = Object.keys(spells!);
    expect(spellKeys[spellKeys.indexOf('autoChoose') + 1]).toBe('killConfidence');
    expect(spellKeys[spellKeys.indexOf('autoChooseHeal') + 1]).toBe('healUrgency');
    expect(spells!['killConfidence']).toBe(DEFAULT_CONFIG.automation.spells.killConfidence);
    expect((safety!['hangUp'] as Record<string, unknown>)['afterRunSeconds']).toBe(5);
    expect(gear!['resistMinSaved']).toBe(5);
    const internal = fs.readFileSync(home.internal, 'utf8');
    expect(internal).not.toContain('fledForgetMs');
    expect(internal).not.toContain('placeGear');
    expect(internal).toContain('openAbove: 0.95');
    expect(
      notesOf(said, 'notices.migration.fightChoices.one', 'notices.migration.fightChoices.many')
    ).toHaveLength(1);
    const text = fs.readFileSync(home.options, 'utf8');
    said.length = 0;
    migrate();
    expect(fs.readFileSync(home.options, 'utf8')).toBe(text);
    expect(said).toEqual([]);
  });

  it('states the re-dials in each character file, the shipped 999999 as 0', () => {
    fs.writeFileSync(home.options, 'automation:\n  enabled: true\n', 'utf8');
    fs.writeFileSync(home.internal, 'tuning:\n  reconnect:\n    maxAttempts: 999999\n', 'utf8');
    const festus = home.profile('festus').file;
    fs.mkdirSync(path.dirname(festus), { recursive: true });
    fs.writeFileSync(festus, 'name: Festus\nautoReconnect: true\nlowLives: 2\n', 'utf8');
    migrate();
    const written = parse(fs.readFileSync(festus, 'utf8')) as Record<string, unknown>;
    expect(Object.keys(written)).toEqual(['name', 'autoReconnect', 'reconnectTries', 'lowLives']);
    expect(written['reconnectTries']).toBe(0);
    expect(
      notesOf(said, 'notices.migration.reconnectTries.one', 'notices.migration.reconnectTries.many')
    ).toHaveLength(1);
    expect(notesOf(said, 'notices.migration.tuningCarried')).toEqual([]);
  });

  it('carries a limit the player set', () => {
    fs.writeFileSync(home.options, 'automation:\n  enabled: true\n', 'utf8');
    fs.writeFileSync(home.internal, 'tuning:\n  reconnect:\n    maxAttempts: 40\n', 'utf8');
    const festus = home.profile('festus').file;
    fs.mkdirSync(path.dirname(festus), { recursive: true });
    fs.writeFileSync(festus, 'name: Festus\nautoReconnect: true\n', 'utf8');
    migrate();
    expect(
      (parse(fs.readFileSync(festus, 'utf8')) as Record<string, unknown>)['reconnectTries']
    ).toBe(40);
  });
});

describe('the walk and route figures and three barrier switches become settings (todo 118)', () => {
  let home: Home;
  let dir: string;
  const said: string[] = [];

  const migrate = (): void =>
    migrateHome({
      home,
      legacyOptions: [],
      note: (message) => said.push(message),
      template: path.resolve('resources/config/default.yaml')
    });
  const automationOf = (file: string): Record<string, Record<string, unknown>> =>
    parse(fs.readFileSync(file, 'utf8')).automation as Record<string, Record<string, unknown>>;
  const after = (block: Record<string, unknown>, key: string, count: number): string[] => {
    const keys = Object.keys(block);
    return keys.slice(keys.indexOf(key) + 1, keys.indexOf(key) + 1 + count);
  };

  beforeEach(() => {
    said.length = 0;
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-walk-choices-'));
    home = homeAt(dir);
    fs.mkdirSync(path.dirname(home.options), { recursive: true });
  });

  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('states each beside its switch, at the player own figure, in minutes', () => {
    fs.writeFileSync(
      home.options,
      [
        'automation:',
        '  walk:',
        '    minExpPerHour: 0',
        '  movement:',
        '    bashTries: 3',
        '    sneak: false',
        '    buyLight: true',
        '    walkWhileConfused: false',
        '  health:',
        '    restNextDoor: true',
        '  search:',
        '    tries: 1',
        ''
      ].join('\n'),
      'utf8'
    );
    fs.writeFileSync(
      home.internal,
      [
        'tuning:',
        '  combat:',
        '    shunRoomMs: 1800000',
        '    openAbove: 0.95',
        '  world:',
        '    fightCost: 45',
        '  loop:',
        '    expRateGraceMs: 600000',
        '  rest:',
        '    lairClockMaxSeconds: 300',
        '  walk:',
        '    pickMargin: 20',
        ''
      ].join('\n'),
      'utf8'
    );
    // A character that states its own movement block gets the player's figure too.
    const festus = home.profile('festus').file;
    fs.mkdirSync(path.dirname(festus), { recursive: true });
    fs.writeFileSync(festus, 'name: Festus\nautomation:\n  movement:\n    sneak: true\n', 'utf8');
    migrate();
    const { walk, movement, health, search } = automationOf(home.options);
    expect(after(movement!, 'bashTries', 7)).toEqual([
      'pickMargin',
      'bashMargin',
      'disarmTraps',
      'disarmDoubt',
      'searchHidden',
      'pullLevers',
      'leverTries'
    ]);
    expect(after(movement!, 'buyLight', 1)).toEqual(['carryLights']);
    expect(after(movement!, 'walkWhileConfused', 5)).toEqual([
      'fightCost',
      'dangerCost',
      'anotherWayPenalty',
      'anotherWayLonger',
      'avoidRanFromMinutes'
    ]);
    expect(movement!['disarmTraps']).toBe(true);
    expect(movement!['fightCost']).toBe(45);
    expect(movement!['avoidRanFromMinutes']).toBe(30);
    expect(movement!['pickMargin']).toBe(DEFAULT_CONFIG.automation.movement.pickMargin);
    // `retryFailedLoop` is `statedLoopRetries`' in the same run, after `failedLegs`.
    expect(after(walk!, 'minExpPerHour', 4)).toEqual([
      'expRateGraceMinutes',
      'failedLegs',
      'retryFailedLoop',
      'resumeAskSteps'
    ]);
    expect(walk!['expRateGraceMinutes']).toBe(10);
    expect(health!['restNextDoorMinutes']).toBe(5);
    expect(after(search!, 'tries', 2)).toEqual(['areaMaxSteps', 'areaMaxSearches']);
    expect(automationOf(festus)['movement']!['fightCost']).toBe(45);
    const internal = fs.readFileSync(home.internal, 'utf8');
    for (const gone of ['shunRoomMs', 'fightCost', 'expRateGraceMs', 'lairClockMaxSeconds']) {
      expect(internal).not.toContain(gone);
    }
    expect(internal).toContain('openAbove: 0.95');
    expect(
      notesOf(said, 'notices.migration.walkChoices.one', 'notices.migration.walkChoices.many')
    ).toHaveLength(1);
    const text = fs.readFileSync(home.options, 'utf8');
    said.length = 0;
    migrate();
    expect(fs.readFileSync(home.options, 'utf8')).toBe(text);
    expect(said).toEqual([]);
  });
});

describe('the hunting, outgrown, supplies and other figures become settings (todo 118)', () => {
  let home: Home;
  let dir: string;
  const said: string[] = [];

  const migrate = (): void =>
    migrateHome({
      home,
      legacyOptions: [],
      note: (message) => said.push(message),
      template: path.resolve('resources/config/default.yaml')
    });
  const automationOf = (file: string): Record<string, Record<string, unknown>> =>
    parse(fs.readFileSync(file, 'utf8')).automation as Record<string, Record<string, unknown>>;
  const after = (block: Record<string, unknown>, key: string, count: number): string[] => {
    const keys = Object.keys(block);
    return keys.slice(keys.indexOf(key) + 1, keys.indexOf(key) + 1 + count);
  };

  beforeEach(() => {
    said.length = 0;
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-carry-choices-'));
    home = homeAt(dir);
    fs.mkdirSync(path.dirname(home.options), { recursive: true });
  });

  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('states each beside its block’s own keys, at the player’s own figure', () => {
    fs.writeFileSync(
      home.options,
      [
        'automation:',
        '  hunting:',
        '    enabled: false',
        '    radius: 0',
        '    cashPerHour: 0',
        '  outgrown:',
        '    enabled: false',
        "    ganghouseRoom: ''",
        '  drop:',
        '    worthless: false',
        '  supplies:',
        '    enabled: true',
        '    items: []',
        '  party:',
        '    parEveryRounds: 5',
        '  remotes:',
        '    players: {}',
        ''
      ].join('\n'),
      'utf8'
    );
    fs.writeFileSync(
      home.internal,
      [
        'tuning:',
        '  hunting:',
        '    moveMargin: 0.4',
        '    stepMs: 1250',
        '  outgrown:',
        '    sellFromCopper: 500',
        '    confirmMs: 8000',
        '  spending:',
        '    maxGets: 6',
        '    maxGear: 10',
        '  remotes:',
        '    parAtLoss: 0.25',
        ''
      ].join('\n'),
      'utf8'
    );
    // A character that states its own hunting block gets the player's figure too.
    const festus = home.profile('festus').file;
    fs.mkdirSync(path.dirname(festus), { recursive: true });
    fs.writeFileSync(festus, 'name: Festus\nautomation:\n  hunting:\n    enabled: true\n', 'utf8');
    migrate();
    const { hunting, outgrown, drop, supplies, party, remotes } = automationOf(home.options);
    expect(after(hunting!, 'cashPerHour', 5)).toEqual([
      'moveMargin',
      'cashExpShare',
      'betterSpotRadius',
      'trivialLevelMargin'
    ]);
    expect(hunting!['moveMargin']).toBe(0.4);
    expect(hunting!['betterSpotRadius']).toBe(DEFAULT_CONFIG.automation.hunting.betterSpotRadius);
    expect(after(outgrown!, 'ganghouseRoom', 4)).toEqual([
      'keepRare',
      'stashFromCopper',
      'sellFromCopper',
      'sellDetour'
    ]);
    expect(outgrown!['keepRare']).toBe(true);
    expect(outgrown!['sellFromCopper']).toBe(500);
    expect(drop!['keepQuestItems']).toBe(true);
    expect(after(supplies!, 'items', 2)).toEqual(['cashBuffer', 'dearerSteps']);
    expect(party!['parAtLoss']).toBe(DEFAULT_CONFIG.automation.party.parAtLoss);
    expect(remotes!['maxGets']).toBe(6);
    expect(automationOf(festus)['hunting']!['moveMargin']).toBe(0.4);
    const internal = fs.readFileSync(home.internal, 'utf8');
    for (const gone of ['moveMargin', 'sellFromCopper', 'maxGets', 'parAtLoss']) {
      expect(internal).not.toContain(gone);
    }
    // Positive control: the keys nobody promoted stay where they were.
    expect(internal).toContain('maxGear: 10');
    expect(internal).toContain('confirmMs: 8000');
    expect(
      notesOf(said, 'notices.migration.carryChoices.one', 'notices.migration.carryChoices.many')
    ).toHaveLength(1);
    const text = fs.readFileSync(home.options, 'utf8');
    said.length = 0;
    migrate();
    expect(fs.readFileSync(home.options, 'utf8')).toBe(text);
    expect(said).toEqual([]);
  });
});

describe('how long logs are kept is stated', () => {
  let home: Home;
  let dir: string;
  const said: string[] = [];

  const migrate = (): void =>
    migrateHome({
      home,
      legacyOptions: [],
      note: (message) => said.push(message),
      template: path.resolve('resources/config/default.yaml')
    });

  beforeEach(() => {
    said.length = 0;
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-keep-days-'));
    home = homeAt(dir);
    fs.mkdirSync(path.dirname(home.options), { recursive: true });
  });

  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('writes a week after capture into the options file only, once, and leaves a stated one alone', () => {
    fs.writeFileSync(home.options, 'logging:\n  enabled: true\n  capture: true\n  directory: ""\n');
    const soul = home.profile('soul').file;
    fs.mkdirSync(path.dirname(soul), { recursive: true });
    fs.writeFileSync(soul, 'name: Soul\nlogging:\n  capture: false\n', 'utf8');
    migrate();
    const text = fs.readFileSync(home.options, 'utf8');
    const logging = (parse(text) as { logging: Record<string, unknown> }).logging;
    const keys = Object.keys(logging);
    expect(keys[keys.indexOf('capture') + 1]).toBe('keepDays');
    expect(logging['keepDays']).toBe(7);
    expect(text).toContain('# How many days a session log or capture is kept');
    expect(fs.readFileSync(soul, 'utf8')).not.toContain('keepDays');
    expect(notesOf(said, 'notices.migration.logKeeping')).toHaveLength(1);
    migrate();
    expect(fs.readFileSync(home.options, 'utf8')).toBe(text);

    fs.writeFileSync(home.options, 'logging:\n  keepDays: 0\n');
    migrate();
    const stated = parse(fs.readFileSync(home.options, 'utf8')) as {
      logging: Record<string, unknown>;
    };
    expect(stated.logging['keepDays']).toBe(0);
  });
});

describe('keeping the typed line until Enter is stated', () => {
  let home: Home;
  let dir: string;
  const said: string[] = [];

  const migrate = (): void =>
    migrateHome({
      home,
      legacyOptions: [],
      note: (message) => said.push(message),
      template: path.resolve('resources/config/default.yaml')
    });
  const terminalOf = (): Record<string, unknown> =>
    (parse(fs.readFileSync(home.options, 'utf8')) as { terminal: Record<string, unknown> })
      .terminal;

  beforeEach(() => {
    said.length = 0;
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-line-on-enter-'));
    home = homeAt(dir);
    fs.mkdirSync(path.dirname(home.options), { recursive: true });
  });

  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('writes it on after localEcho with its paragraph, once, and leaves one turned off alone', () => {
    fs.writeFileSync(home.options, 'terminal:\n  localEcho: true\n  scrollback: 5000\n');
    migrate();
    const text = fs.readFileSync(home.options, 'utf8');
    const keys = Object.keys(terminalOf());
    expect(keys[keys.indexOf('localEcho') + 1]).toBe('lineOnEnter');
    expect(terminalOf()['lineOnEnter']).toBe(true);
    expect(text).toContain('# Keep the line you type at the statline');
    expect(notesOf(said, 'notices.migration.lineOnEnter')).toHaveLength(1);
    migrate();
    expect(fs.readFileSync(home.options, 'utf8')).toBe(text);

    fs.writeFileSync(home.options, 'terminal:\n  lineOnEnter: false\n');
    migrate();
    expect(terminalOf()['lineOnEnter']).toBe(false);
  });
});

describe('the room numbers on a name line are stated', () => {
  let home: Home;
  let dir: string;
  const said: string[] = [];

  const migrate = (): void =>
    migrateHome({
      home,
      legacyOptions: [],
      note: (message) => said.push(message),
      template: path.resolve('resources/config/default.yaml')
    });
  const terminalOf = (): Record<string, unknown> =>
    (parse(fs.readFileSync(home.options, 'utf8')) as { terminal: Record<string, unknown> })
      .terminal;

  beforeEach(() => {
    said.length = 0;
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-room-numbers-'));
    home = homeAt(dir);
    fs.mkdirSync(path.dirname(home.options), { recursive: true });
  });

  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('writes it on after timestamps with its paragraph, once, and leaves one turned off alone', () => {
    fs.writeFileSync(home.options, 'terminal:\n  timestamps: false\n  scrollback: 5000\n');
    migrate();
    const text = fs.readFileSync(home.options, 'utf8');
    const keys = Object.keys(terminalOf());
    expect(keys[keys.indexOf('timestamps') + 1]).toBe('roomNumbers');
    expect(terminalOf()['roomNumbers']).toBe(true);
    expect(text).toContain("# The room's map and number after its name");
    expect(notesOf(said, 'notices.migration.roomNumbers')).toHaveLength(1);
    migrate();
    expect(fs.readFileSync(home.options, 'utf8')).toBe(text);

    fs.writeFileSync(home.options, 'terminal:\n  roomNumbers: false\n');
    migrate();
    expect(terminalOf()['roomNumbers']).toBe(false);
  });
});

describe('the gear swap switch is stated', () => {
  it('goes in on after roomNumbers with its paragraph, once, and one turned off is left alone', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-gear-swaps-'));
    const home = homeAt(dir);
    const said: string[] = [];
    const migrate = (): void =>
      migrateHome({
        home,
        legacyOptions: [],
        note: (message) => said.push(message),
        template: path.resolve('resources/config/default.yaml')
      });
    const terminal = (): Record<string, unknown> =>
      (parse(fs.readFileSync(home.options, 'utf8')) as { terminal: Record<string, unknown> })
        .terminal;
    try {
      fs.mkdirSync(path.dirname(home.options), { recursive: true });
      fs.writeFileSync(home.options, 'terminal:\n  roomNumbers: false\n  scrollback: 5000\n');
      migrate();
      const text = fs.readFileSync(home.options, 'utf8');
      const keys = Object.keys(terminal());
      expect(keys[keys.indexOf('roomNumbers') + 1]).toBe('gearSwaps');
      expect(terminal()['gearSwaps']).toBe(true);
      expect(text).toContain('# When another player changes gear');
      expect(notesOf(said, 'notices.migration.gearSwaps')).toHaveLength(1);
      migrate();
      expect(fs.readFileSync(home.options, 'utf8')).toBe(text);

      fs.writeFileSync(home.options, 'terminal:\n  gearSwaps: false\n');
      migrate();
      expect(terminal()['gearSwaps']).toBe(false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('the heal kept its own mana floor', () => {
  const said: string[] = [];
  let dir: string;
  let home: Home;
  const migrate = (): void =>
    migrateHome({
      home,
      legacyOptions: [],
      note: (message) => said.push(message),
      template: path.resolve('resources/config/default.yaml')
    });

  beforeEach(() => {
    said.length = 0;
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-heal-floor-'));
    home = homeAt(dir);
    fs.mkdirSync(path.dirname(home.options), { recursive: true });
  });

  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it("copies each file's minMana after it, once, and leaves a file stating neither alone", () => {
    fs.writeFileSync(
      home.options,
      'automation:\n  spells:\n    minMana: 0.2\n    healParty: false\n',
      'utf8'
    );
    const soul = home.profile('soul').file;
    fs.mkdirSync(path.dirname(soul), { recursive: true });
    fs.writeFileSync(soul, 'name: Soul\nautomation:\n  spells:\n    heal: mend\n', 'utf8');
    const yang = home.profile('yang').file;
    fs.mkdirSync(path.dirname(yang), { recursive: true });
    fs.writeFileSync(yang, 'name: Yang\nautomation:\n  spells:\n    minMana: 0.4\n', 'utf8');
    migrate();
    const text = fs.readFileSync(home.options, 'utf8');
    const spells = (parse(text).automation as Record<string, Record<string, unknown>>)['spells']!;
    const keys = Object.keys(spells);
    expect(keys[keys.indexOf('minMana') + 1]).toBe('healMinMana');
    expect(spells['healMinMana']).toBe(0.2);
    expect(text).toContain('# Do not heal below this fraction of maximum mana.');
    // The key, not the text: the combat floor's comment names `healMinMana` in its example.
    const soulSpells = (parse(fs.readFileSync(soul, 'utf8')).automation as Record<string, unknown>)[
      'spells'
    ] as Record<string, unknown>;
    expect(soulSpells).not.toHaveProperty('healMinMana');
    const own = (parse(fs.readFileSync(yang, 'utf8')).automation as Record<string, unknown>)[
      'spells'
    ] as Record<string, unknown>;
    expect(own['healMinMana']).toBe(0.4);
    expect(
      notesOf(said, 'notices.migration.healMinMana.one', 'notices.migration.healMinMana.many')
    ).toHaveLength(1);
    migrate();
    expect(fs.readFileSync(home.options, 'utf8')).toBe(text);
  });
});

/*
 * Five themes left the registry, 2026-10-10 (todo 40). A file naming one is
 * moved to the nearest kept theme, comments and all, and says so.
 */
describe('the themes that were cut', () => {
  beforeEach(() => {
    fs.mkdirSync(at.home.globalDir, { recursive: true });
  });

  it('moves the chrome and the console theme to the nearest kept one, keeping comments', () => {
    fs.writeFileSync(
      at.home.options,
      'ui:\n  # Mine.\n  theme: ayu-light\n  console:\n    darkTheme: tokyo-night\n',
      'utf8'
    );
    const festus = profile('festus', 'ui:\n  theme: one-dark\n');
    migrate();
    const text = fs.readFileSync(at.home.options, 'utf8');
    const ui = (parse(text) as { ui: { theme: string; console: { darkTheme: string } } }).ui;
    expect(ui.theme).toBe('light');
    expect(ui.console.darkTheme).toBe('catppuccin-mocha');
    expect(text).toContain('# Mine.');
    expect((parse(fs.readFileSync(festus, 'utf8')) as { ui: { theme: string } }).ui.theme).toBe(
      'dracula'
    );
    expect(notesOf(at.said, 'notices.migration.themeCut')).toHaveLength(3);
  });

  it('leaves a kept theme alone, and is safe to run again', () => {
    fs.writeFileSync(at.home.options, 'ui:\n  theme: github-light\n', 'utf8');
    const kept = profile('soul', 'ui:\n  theme: nord\n');
    migrate();
    const after = fs.readFileSync(at.home.options, 'utf8');
    migrate();
    expect(fs.readFileSync(at.home.options, 'utf8')).toBe(after);
    expect((parse(fs.readFileSync(kept, 'utf8')) as { ui: { theme: string } }).ui.theme).toBe(
      'nord'
    );
    expect(notesOf(at.said, 'notices.migration.themeCut')).toEqual([]);
  });
});

/*
 * Todo 20261103-1930-01: a typed `a` is the plain attack, so the old paragraph
 * telling the player to type `attack` becomes the template's; a comment the
 * player wrote stays.
 */
describe('the attack paragraph says a', () => {
  const OLD = [
    '    # Blank picks the attack that does the most damage a round against the',
    '    # monster, out of the ones this class and race can use: `pu` or `ju` for a',
    '    # mystic, `aa` where bashing out-hits a plain `a`. A verb typed here is',
    '    # always used instead; type `attack` for the plain attack, since an `a` is',
    '    # read as the old default and set blank again.'
  ].join('\n');
  const combat = (comment: string): string =>
    `automation:\n  combat:\n    enabled: false\n${comment}\n    attack: a\n`;
  const attackOf = (file: string): string =>
    (parse(fs.readFileSync(file, 'utf8')) as { automation: { combat: { attack: string } } })
      .automation.combat.attack;

  beforeEach(() => {
    fs.mkdirSync(at.home.globalDir, { recursive: true });
  });

  it('replaces the old paragraph, leaves a custom one, and is safe to run again', () => {
    fs.writeFileSync(at.home.options, combat(OLD), 'utf8');
    const festus = profile('festus', combat(OLD));
    const yang = profile('yang', combat('    # My own: type `attack` for the plain one.'));
    migrate(true);
    const text = fs.readFileSync(at.home.options, 'utf8');
    expect(text).toContain('always used instead, and `a` is the plain attack.');
    expect(text).not.toContain('set blank again');
    expect(attackOf(at.home.options)).toBe('a');
    expect(fs.readFileSync(festus, 'utf8')).toContain('`a` is the plain attack.');
    expect(attackOf(festus)).toBe('a');
    const custom = fs.readFileSync(yang, 'utf8');
    expect(custom).toContain('# My own: type `attack` for the plain one.');
    expect(custom).not.toContain('`a` is the plain attack.');
    expect(notesOf(at.said, 'notices.migration.attackParagraph')).toHaveLength(2);
    migrate(true);
    expect(fs.readFileSync(at.home.options, 'utf8')).toBe(text);
    expect(fs.readFileSync(yang, 'utf8')).toBe(custom);
    expect(notesOf(at.said, 'notices.migration.attackParagraph')).toEqual([]);
  });
});

/* The death gear's hours start at a typed command (the user, 2026-12-24). */
describe('the death gear paragraph says when its hours start', () => {
  it('replaces the play-time paragraph once, and keeps the value', () => {
    fs.mkdirSync(at.home.globalDir, { recursive: true });
    const old = [
      '    # the floor. Play is fighting and walking a route or loop; resting and',
      '    # standing in a room do not count. 0 never holds the gear.'
    ].join('\n');
    fs.writeFileSync(
      at.home.options,
      `automation:\n  movement:\n    recoverGear: false\n${old}\n    gearLockHours: 5\n`,
      'utf8'
    );
    migrate(true);
    const text = fs.readFileSync(at.home.options, 'utf8');
    expect(text).toContain('The hours start at the first command you type after the death');
    expect(text).not.toContain('Play is fighting');
    expect(text).toContain('gearLockHours: 5');
    expect(notesOf(at.said, 'notices.migration.gearHoursParagraph')).toHaveLength(1);
    migrate(true);
    expect(fs.readFileSync(at.home.options, 'utf8')).toBe(text);
    expect(notesOf(at.said, 'notices.migration.gearHoursParagraph')).toEqual([]);
  });
});

/* Todo 87: a search finding a player was filed as a passing spell sentence. */
describe('aFoundPlayerIsNoEffect', () => {
  const lore = (): Record<string, Record<string, Record<string, unknown>>> =>
    JSON.parse(fs.readFileSync(at.home.state('mob-lore.json'), 'utf8')).effects;

  it('drops the found-player sentences, keeps the rest, backs the file up, and runs once', () => {
    fs.mkdirSync(path.dirname(at.home.state('mob-lore.json')), { recursive: true });
    fs.writeFileSync(
      at.home.state('mob-lore.json'),
      JSON.stringify({
        v: 1,
        effects: {
          paradigm: {
            'you see nusse hiding in the shadows.': {
              text: 'You see Nusse hiding in the shadows.',
              at: 1,
              lasting: 'no'
            },
            'you feel stronger!': { text: 'You feel stronger!', at: 2, lasting: 'yes' }
          }
        }
      })
    );
    migrate();
    expect(Object.keys(lore()['paradigm']!)).toEqual(['you feel stronger!']);
    expect(fs.existsSync(`${at.home.state('mob-lore.json')}.bak`)).toBe(true);
    expect(notesOf(at.said, 'notices.migration.foundPlayerNoEffect')).toHaveLength(1);
    migrate();
    expect(notesOf(at.said, 'notices.migration.foundPlayerNoEffect')).toEqual([]);
  });
});

describe('theSightingNamesItsMap', () => {
  it('clears a last room kept as a bare number, keeps its name and time, backs up, and runs once', () => {
    const file = at.home.state('players.json');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(
      file,
      JSON.stringify({
        v: 1,
        realms: {
          orohost: {
            nusse: { name: 'Nusse', lastRoom: 1124, lastRoomName: 'Town Square', lastRoomAt: 5 },
            soul: { name: 'Soul', lastRoom: '1/7', lastRoomName: 'Docks', lastRoomAt: 6 }
          }
        }
      })
    );
    migrate();
    const players = JSON.parse(fs.readFileSync(file, 'utf8')).realms.orohost;
    expect(players.nusse).toMatchObject({
      lastRoom: null,
      lastRoomName: 'Town Square',
      lastRoomAt: 5
    });
    expect(players.soul.lastRoom).toBe('1/7');
    expect(fs.existsSync(`${file}.before-maps`)).toBe(true);
    expect(notesOf(at.said, 'notices.migration.sightingNamesItsMap')).toHaveLength(1);
    migrate();
    expect(notesOf(at.said, 'notices.migration.sightingNamesItsMap')).toEqual([]);
  });
});

describe('theSilenceKeptOurClient', () => {
  it('marks a player whose @version named mudengine as running it again, backs up, and runs once', () => {
    const file = at.home.state('players.json');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(
      file,
      JSON.stringify({
        v: 1,
        realms: {
          'bbs.themajorbbs.com-23': {
            rayzor: { name: 'Rayzor', client: 'mudengine 0.14.1', extendedRemotes: 'no' },
            killa: { name: 'Killa', client: 'MegaMMUD 2.1', extendedRemotes: 'no' },
            nusse: { name: 'Nusse', client: null, extendedRemotes: 'no' }
          }
        }
      })
    );
    migrate();
    const players = JSON.parse(fs.readFileSync(file, 'utf8')).realms['bbs.themajorbbs.com-23'];
    expect(players.rayzor.extendedRemotes).toBe('yes');
    expect(players.killa.extendedRemotes).toBe('no');
    expect(players.nusse.extendedRemotes).toBe('no');
    expect(fs.existsSync(`${file}.bak`)).toBe(true);
    expect(notesOf(at.said, 'notices.migration.silenceKeptOurClient.one')).toHaveLength(1);
    migrate();
    expect(notesOf(at.said, 'notices.migration.silenceKeptOurClient.one')).toEqual([]);
  });
});

/* Todo 34: Paradigm's PvE and PvP sit behind one address and shared every store. */
describe('theRealmIsTheMenusChoice', () => {
  const ADDRESS = 'paramud.mudinfo.net:2323';
  const PVE = `${ADDRESS}/Paradigm PVE`;
  const PVP = `${ADDRESS}/Paradigm PVP`;
  const write = (file: string, value: unknown): void => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(value));
  };
  // JSON.parse's own answer, read back by the assertions below.
  const read = (file: string) => JSON.parse(fs.readFileSync(file, 'utf8'));

  beforeEach(() => {
    const server = at.home.server('paradigm');
    fs.mkdirSync(server.dir, { recursive: true });
    fs.writeFileSync(
      server.file,
      `name: Paradigm\nhost: paramud.mudinfo.net\nport: 2323\nlogin:\n  - when: Please select a realm\n    send: '1'\n`
    );
    profile('festus', 'server: Paradigm\n');
    profile(
      'rayzor',
      `server: paradigm\nlogin:\n  steps:\n    - when: Please select a realm\n      send: '2'\n`
    );
    write(at.home.record('belongings', 'festus'), { v: 1, realm: ADDRESS });
    write(at.home.record('belongings', 'rayzor'), { v: 1, realm: ADDRESS });
    write(at.home.state('players.json'), {
      v: 1,
      realms: { 'paramud.mudinfo.net-2323': { nusse: { name: 'Nusse' } }, orohost: {} }
    });
    write(at.home.state('worlds.json'), {
      v: 1,
      realms: { [ADDRESS]: { world: 'paradigm', realm: 'paradigm', at: 1 } },
      speeds: { [ADDRESS]: { speed: 5, at: 1 } }
    });
    write(at.home.state('mob-lore.json'), {
      v: 1,
      realms: { paradigm: { grue: { kill: 1 } } },
      spawns: { paradigm: { '1/2': { refills: [30] } } },
      killExp: { paradigm: { 'giant rat': { exp: 27, at: 1 } } }
    });
    write(at.home.state('memory', 'finds-paradigm.json'), {
      version: 1,
      realm: 'paradigm',
      finds: []
    });
  });

  it('restamps each character by its menu answer and files what carries no realm under the first', () => {
    migrate();
    expect(read(at.home.record('belongings', 'festus')).realm).toBe(PVE);
    expect(read(at.home.record('belongings', 'rayzor')).realm).toBe(PVP);
    expect(fs.existsSync(`${at.home.record('belongings', 'rayzor')}.before-realms`)).toBe(true);
    expect(Object.keys(read(at.home.state('players.json')).realms).sort()).toEqual([
      'orohost',
      realmKey(PVE)
    ]);
    const worlds = read(at.home.state('worlds.json'));
    expect(worlds.realms[PVP].world).toBe('paradigm');
    expect(worlds.speeds[PVE].speed).toBe(5);
    expect(worlds.realms[ADDRESS].world).toBe('paradigm');
    const lore = read(at.home.state('mob-lore.json'));
    expect(lore.realms.paradigm).toBeDefined();
    expect(Object.keys(lore.spawns)).toEqual([playedKey('paradigm', PVE)]);
    expect(Object.keys(lore.killExp)).toEqual([playedKey('paradigm', PVE)]);
    const finds = read(at.home.state('memory', `finds-${playedKey('paradigm', PVE)}.json`));
    expect(finds.realm).toBe(playedStamp('paradigm', PVE));
    expect(fs.existsSync(at.home.state('memory', 'finds-paradigm.json'))).toBe(false);
    expect(notesOf(at.said, 'notices.migration.realmIsTheMenusChoice')).toHaveLength(1);

    migrate();
    expect(notesOf(at.said, 'notices.migration.realmIsTheMenusChoice')).toEqual([]);
    expect(read(at.home.record('belongings', 'rayzor')).realm).toBe(PVP);
  });

  it('sets aside a world characters on two realms load, and says so once', () => {
    const server = at.home.server('orohost');
    fs.mkdirSync(server.dir, { recursive: true });
    fs.writeFileSync(server.file, 'name: Local\nhost: orohost\nport: 2427\ndatabase: paradigm\n');
    profile('vaelor', 'server: Local\n');
    migrate();
    expect(read(at.home.state('mob-lore.json')).spawns).toEqual({});
    expect(read(`${at.home.state('mob-lore.json')}.before-realms`).spawns.paradigm).toBeDefined();
    expect(fs.existsSync(at.home.state('memory', 'finds-paradigm.json'))).toBe(false);
    expect(fs.existsSync(at.home.state('memory', 'finds-paradigm.json.before-realms'))).toBe(true);
    expect(notesOf(at.said, 'notices.migration.realmRecordsSetAside')).toHaveLength(1);
    migrate();
    expect(notesOf(at.said, 'notices.migration.realmRecordsSetAside')).toEqual([]);
  });

  it('counts a database file as possibly the shipped world it may load', () => {
    const server = at.home.server('orohost');
    fs.mkdirSync(server.dir, { recursive: true });
    fs.writeFileSync(
      server.file,
      'name: Local\nhost: orohost\nport: 2427\ndatabase: /data/pmud.zip\n'
    );
    profile('vaelor', 'server: Local\n');
    migrate();
    expect(read(at.home.state('mob-lore.json')).spawns).toEqual({});
    expect(notesOf(at.said, 'notices.migration.realmRecordsSetAside')).toHaveLength(1);
  });

  /** A shipped Paradigm world built from `pmud`'s bytes, and a local realm loading `database`. */
  const shippedParadigm = (pmud: Buffer, database: string): MigrationOptions['worlds'] => {
    const shippedDir = path.join(at.dir, 'world');
    const sha1 = crypto.createHash('sha1').update(pmud).digest('hex');
    const header = {
      v: 1,
      source: 'paradigm',
      archive: { name: 'pmud.zip', size: pmud.length, sha1 }
    };
    fs.mkdirSync(shippedDir, { recursive: true });
    fs.writeFileSync(
      path.join(shippedDir, 'paradigm.jsonl.gz'),
      zlib.gzipSync(`${JSON.stringify(header)}\n`)
    );
    const server = at.home.server('orohost');
    fs.mkdirSync(server.dir, { recursive: true });
    fs.writeFileSync(
      server.file,
      `name: Local\nhost: orohost\nport: 2427\ndatabase: ${database}\n`
    );
    profile('vaelor', 'server: Local\n');
    return { shippedDir, resourcesDir: path.join(at.dir, 'resources') };
  };

  it("files a world under the one realm loading it when another realm's file is a different archive", () => {
    const gmud = path.join(at.dir, 'gmud.zip');
    // The same size as the shipped archive, so the hash decides.
    fs.writeFileSync(gmud, 'gmud-bytes');
    migrate(false, shippedParadigm(Buffer.from('pmud-bytes'), gmud));
    expect(Object.keys(read(at.home.state('mob-lore.json')).spawns)).toEqual([
      playedKey('paradigm', PVE)
    ]);
    expect(notesOf(at.said, 'notices.migration.realmRecordsSetAside')).toEqual([]);
  });

  it("sets aside a world when another realm's file is that world's very archive", () => {
    const pmud = path.join(at.dir, 'pmud-copy.zip');
    fs.writeFileSync(pmud, 'pmud-bytes');
    migrate(false, shippedParadigm(Buffer.from('pmud-bytes'), pmud));
    expect(read(at.home.state('mob-lore.json')).spawns).toEqual({});
    expect(notesOf(at.said, 'notices.migration.realmRecordsSetAside')).toHaveLength(1);
  });

  it('claims the world a failed load falls back to for a file that cannot be read', () => {
    migrate(false, shippedParadigm(Buffer.from('pmud-bytes'), path.join(at.dir, 'missing.zip')));
    expect(read(at.home.state('mob-lore.json')).spawns).toEqual({});
    expect(notesOf(at.said, 'notices.migration.realmRecordsSetAside')).toHaveLength(1);
  });

  it('keys a converted database by its file name and a realm with no menu by its address', () => {
    fs.rmSync(at.home.server('paradigm').dir, { recursive: true });
    fs.rmSync(at.home.profile('festus').dir, { recursive: true });
    fs.rmSync(at.home.profile('rayzor').dir, { recursive: true });
    const server = at.home.server('orohost');
    fs.mkdirSync(server.dir, { recursive: true });
    fs.writeFileSync(
      server.file,
      'name: Local\nhost: orohost\nport: 2427\ndatabase: mdb/gmud.zip\n'
    );
    profile('vaelor', 'server: Local\n');
    write(at.home.state('mob-lore.json'), {
      v: 1,
      realms: {},
      spawns: { 'gmud.zip': { '1/2': {} } }
    });
    migrate();
    expect(Object.keys(read(at.home.state('mob-lore.json')).spawns)).toEqual([
      playedKey('gmud.zip', 'orohost:2427')
    ]);
  });
});

describe('what the client asks on its own becomes a block, and its periods leave internal.yaml (todo 118)', () => {
  let home: Home;
  let dir: string;
  const said: string[] = [];

  const migrate = (): void =>
    migrateHome({
      home,
      legacyOptions: [],
      note: (message) => said.push(message),
      template: path.resolve('resources/config/default.yaml')
    });
  const automationOf = (file: string): Record<string, unknown> =>
    parse(fs.readFileSync(file, 'utf8')).automation as Record<string, unknown>;

  beforeEach(() => {
    said.length = 0;
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-asks-'));
    home = homeAt(dir);
    fs.mkdirSync(path.dirname(home.options), { recursive: true });
  });

  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('states the block after statline, in minutes, with the figure the player changed', () => {
    fs.writeFileSync(
      home.options,
      'automation:\n  enabled: true\n  statline:\n    control: false\n  idle:\n    enabled: true\n',
      'utf8'
    );
    fs.writeFileSync(
      home.internal,
      'tuning:\n  queue:\n    # How old.\n    packRefreshMs: 600000\n    rosterAskMs: 60000\n    fumbleRetryMs: 1000\n',
      'utf8'
    );
    migrate();
    const automation = automationOf(home.options);
    const keys = Object.keys(automation);
    expect(keys[keys.indexOf('statline') + 1]).toBe('asks');
    expect(automation['asks']).toEqual({ ...DEFAULT_CONFIG.automation.asks, inventoryMinutes: 10 });
    const internal = fs.readFileSync(home.internal, 'utf8');
    expect(internal).not.toContain('packRefreshMs');
    expect(internal).not.toContain('rosterAskMs');
    expect(internal).not.toContain('# How old.');
    expect(internal).toContain('fumbleRetryMs: 1000');
    expect(notesOf(said, 'notices.migration.asksStated')).toHaveLength(1);
    expect(notesOf(said, 'notices.migration.tuningCarried')).toHaveLength(1);
    const text = fs.readFileSync(home.options, 'utf8');
    said.length = 0;
    migrate();
    expect(fs.readFileSync(home.options, 'utf8')).toBe(text);
    expect(said).toEqual([]);
  });

  it('leaves a block the player already states as they wrote it', () => {
    fs.writeFileSync(
      home.options,
      'automation:\n  statline:\n    control: false\n  asks:\n    inventoryMinutes: 3\n',
      'utf8'
    );
    fs.writeFileSync(home.internal, 'tuning:\n  queue:\n    packRefreshMs: 600000\n', 'utf8');
    migrate();
    // What they wrote, and the keys later steps state (`statedTheExpTableAsk`,
    // `statedTheItemUsesClock`, `statedTheSpawnsAsk`).
    expect(automationOf(home.options)['asks']).toEqual({
      inventoryMinutes: 3,
      expTable: true,
      itemUsesMinutes: 180,
      spawns: true
    });
    expect(notesOf(said, 'notices.migration.asksStated')).toHaveLength(0);
  });
});

describe('Allow @relog and @panic! is stated, off (todo 118)', () => {
  let home: Home;
  let dir: string;
  const said: string[] = [];

  const migrate = (): void =>
    migrateHome({
      home,
      legacyOptions: [],
      note: (message) => said.push(message),
      template: path.resolve('resources/config/default.yaml')
    });
  const remotesOf = (file: string): Record<string, unknown> =>
    (parse(fs.readFileSync(file, 'utf8')).automation as Record<string, Record<string, unknown>>)[
      'remotes'
    ]!;

  beforeEach(() => {
    said.length = 0;
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-killhangup-'));
    home = homeAt(dir);
    fs.mkdirSync(path.dirname(home.options), { recursive: true });
  });

  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('adds the switch after maxGets in every file that states remotes', () => {
    fs.writeFileSync(
      home.options,
      'automation:\n  remotes:\n    enabled: true\n    maxGets: 10\n    gang: []\n',
      'utf8'
    );
    const festus = home.profile('festus').file;
    fs.mkdirSync(path.dirname(festus), { recursive: true });
    fs.writeFileSync(
      festus,
      'name: Festus\nautomation:\n  remotes:\n    enabled: true\n    maxGets: 4\n',
      'utf8'
    );
    migrate();
    for (const file of [home.options, festus]) {
      const remotes = remotesOf(file);
      const keys = Object.keys(remotes);
      expect(keys[keys.indexOf('maxGets') + 1]).toBe('allowRelogAndPanic');
      expect(remotes['allowRelogAndPanic']).toBe(false);
    }
    expect(notesOf(said, 'notices.migration.relogAndPanic.many')).toHaveLength(1);
    const text = fs.readFileSync(festus, 'utf8');
    said.length = 0;
    migrate();
    expect(fs.readFileSync(festus, 'utf8')).toBe(text);
    expect(notesOf(said, 'notices.migration.relogAndPanic.many')).toHaveLength(0);
  });

  it('renames Allow @kill and @hangup in place, keeping its value', () => {
    fs.writeFileSync(
      home.options,
      'automation:\n  remotes:\n    maxGets: 10\n    allowKillAndHangup: true\n    gang: []\n',
      'utf8'
    );
    migrate();
    const remotes = remotesOf(home.options);
    const keys = Object.keys(remotes);
    expect(keys[keys.indexOf('maxGets') + 1]).toBe('allowRelogAndPanic');
    expect(keys).not.toContain('allowKillAndHangup');
    expect(remotes['allowRelogAndPanic']).toBe(true);
    expect(notesOf(said, 'notices.migration.relogAndPanicRenamed.one')).toHaveLength(1);
    expect(notesOf(said, 'notices.migration.relogAndPanic.one')).toHaveLength(0);
    const text = fs.readFileSync(home.options, 'utf8');
    said.length = 0;
    migrate();
    expect(fs.readFileSync(home.options, 'utf8')).toBe(text);
    expect(said).toEqual([]);
  });
});

describe('Combat Zoom is stated, off (todo 20261019-1358-01)', () => {
  let home: Home;
  let dir: string;
  const said: string[] = [];

  const migrate = (): void =>
    migrateHome({
      home,
      legacyOptions: [],
      note: (message) => said.push(message),
      template: path.resolve('resources/config/default.yaml')
    });
  const gameViewOf = (file: string): Record<string, unknown> =>
    parse(fs.readFileSync(file, 'utf8')).gameView as Record<string, unknown>;

  beforeEach(() => {
    said.length = 0;
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-combatzoom-'));
    home = homeAt(dir);
    fs.mkdirSync(path.dirname(home.options), { recursive: true });
  });

  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('adds the zoom after opacity, off, once', () => {
    fs.writeFileSync(home.options, 'gameView:\n  dock: bottom\n  opacity: 0.55\n', 'utf8');
    migrate();
    const keys = Object.keys(gameViewOf(home.options));
    expect(keys[keys.indexOf('opacity') + 1]).toBe('combatZoom');
    expect(gameViewOf(home.options)['combatZoom']).toBe(0);
    expect(notesOf(said, 'notices.migration.combatZoom.one')).toHaveLength(1);
    const text = fs.readFileSync(home.options, 'utf8');
    said.length = 0;
    migrate();
    expect(fs.readFileSync(home.options, 'utf8')).toBe(text);
    expect(notesOf(said, 'notices.migration.combatZoom.one')).toHaveLength(0);
  });
});

describe('the game view tutorial is stated, on', () => {
  let home: Home;
  let dir: string;
  const said: string[] = [];

  const migrate = (): void =>
    migrateHome({
      home,
      legacyOptions: [],
      note: (message) => said.push(message),
      template: path.resolve('resources/config/default.yaml')
    });
  const gameViewOf = (file: string): Record<string, unknown> =>
    parse(fs.readFileSync(file, 'utf8')).gameView as Record<string, unknown>;

  beforeEach(() => {
    said.length = 0;
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-tutorial-'));
    home = homeAt(dir);
    fs.mkdirSync(path.dirname(home.options), { recursive: true });
  });

  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('adds the tutorial after combatZoom, on, once', () => {
    fs.writeFileSync(
      home.options,
      'gameView:\n  dock: bottom\n  opacity: 0.55\n  combatZoom: 0\n',
      'utf8'
    );
    migrate();
    const keys = Object.keys(gameViewOf(home.options));
    expect(keys[keys.indexOf('combatZoom') + 1]).toBe('tutorial');
    expect(gameViewOf(home.options)['tutorial']).toBe(true);
    expect(notesOf(said, 'notices.migration.gameTutorial.one')).toHaveLength(1);
    const text = fs.readFileSync(home.options, 'utf8');
    said.length = 0;
    migrate();
    expect(fs.readFileSync(home.options, 'utf8')).toBe(text);
    expect(notesOf(said, 'notices.migration.gameTutorial.one')).toHaveLength(0);
  });
});

describe('the room art opacity is stated, at 85%', () => {
  let home: Home;
  let dir: string;
  const said: string[] = [];

  const migrate = (): void =>
    migrateHome({
      home,
      legacyOptions: [],
      note: (message) => said.push(message),
      template: path.resolve('resources/config/default.yaml')
    });
  const gameViewOf = (file: string): Record<string, unknown> =>
    parse(fs.readFileSync(file, 'utf8')).gameView as Record<string, unknown>;

  beforeEach(() => {
    said.length = 0;
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-roomartopacity-'));
    home = homeAt(dir);
    fs.mkdirSync(path.dirname(home.options), { recursive: true });
  });

  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('adds the opacity after tutorial, at 0.85, once', () => {
    fs.writeFileSync(
      home.options,
      'gameView:\n  dock: bottom\n  opacity: 0.55\n  combatZoom: 0\n  tutorial: true\n',
      'utf8'
    );
    migrate();
    const keys = Object.keys(gameViewOf(home.options));
    expect(keys[keys.indexOf('tutorial') + 1]).toBe('roomArtOpacity');
    expect(gameViewOf(home.options)['roomArtOpacity']).toBe(0.85);
    expect(notesOf(said, 'notices.migration.roomArtOpacityStated')).toHaveLength(1);
    const text = fs.readFileSync(home.options, 'utf8');
    said.length = 0;
    migrate();
    expect(fs.readFileSync(home.options, 'utf8')).toBe(text);
    expect(notesOf(said, 'notices.migration.roomArtOpacityStated')).toHaveLength(0);
  });

  it('leaves a figure the player chose', () => {
    fs.writeFileSync(home.options, 'gameView:\n  tutorial: true\n  roomArtOpacity: 0.4\n', 'utf8');
    migrate();
    expect(gameViewOf(home.options)['roomArtOpacity']).toBe(0.4);
    expect(notesOf(said, 'notices.migration.roomArtOpacityStated')).toHaveLength(0);
  });
});

describe('a switch per installed extension is stated (todo 118)', () => {
  let home: Home;
  let dir: string;
  const said: string[] = [];

  const migrate = (): void =>
    migrateHome({
      home,
      legacyOptions: [],
      note: (message) => said.push(message),
      template: path.resolve('resources/config/default.yaml')
    });
  const optionsOf = (): Record<string, unknown> =>
    parse(fs.readFileSync(home.options, 'utf8')) as Record<string, unknown>;

  beforeEach(() => {
    said.length = 0;
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-extensions-'));
    home = homeAt(dir);
    fs.mkdirSync(path.dirname(home.options), { recursive: true });
  });

  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('states the block empty after keys, with its paragraph, once', () => {
    fs.writeFileSync(home.options, 'keys:\n  Numpad5: map\nlogging:\n  enabled: true\n', 'utf8');
    migrate();
    const keys = Object.keys(optionsOf());
    expect(keys[keys.indexOf('keys') + 1]).toBe('extensions');
    expect(optionsOf()['extensions']).toEqual(DEFAULT_CONFIG.extensions);
    expect(notesOf(said, 'notices.migration.extensionSwitches')).toHaveLength(1);
    const text = fs.readFileSync(home.options, 'utf8');
    said.length = 0;
    migrate();
    expect(fs.readFileSync(home.options, 'utf8')).toBe(text);
    expect(said).toEqual([]);
  });

  it('leaves a block the player already states as they wrote it', () => {
    fs.writeFileSync(
      home.options,
      'keys:\n  Numpad5: map\nextensions:\n  planner: false\n',
      'utf8'
    );
    migrate();
    expect(optionsOf()['extensions']).toEqual({ planner: false });
    expect(notesOf(said, 'notices.migration.extensionSwitches')).toHaveLength(0);
  });
});

// Auto-Rest (todo 148): the key after useWards, and the switch on the toolbar.
describe('auto-rest is stated and pinned', () => {
  let home: Home;
  let dir: string;
  const said: string[] = [];

  const migrate = (): void =>
    migrateHome({
      home,
      legacyOptions: [],
      note: (message) => said.push(message),
      template: path.resolve('resources/config/default.yaml')
    });
  const pinned = (): string[] =>
    (parse(fs.readFileSync(home.internal, 'utf8')) as { toolbar: { pinned: string[] } }).toolbar
      .pinned;

  beforeEach(() => {
    said.length = 0;
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-auto-rest-'));
    home = homeAt(dir);
    fs.mkdirSync(path.dirname(home.options), { recursive: true });
    fs.mkdirSync(path.dirname(home.internal), { recursive: true });
  });

  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('writes it on after useWards with its paragraph, once, and leaves an off one alone', () => {
    fs.writeFileSync(
      home.options,
      "automation:\n  health:\n    # The user's own note.\n    restBelow: 0.35\n    useWards: true\n",
      'utf8'
    );
    const soul = home.profile('soul').file;
    fs.mkdirSync(path.dirname(soul), { recursive: true });
    fs.writeFileSync(soul, 'name: Soul\nautomation:\n  health:\n    autoRest: false\n', 'utf8');
    migrate();
    const text = fs.readFileSync(home.options, 'utf8');
    const health = (parse(text).automation as Record<string, Record<string, unknown>>)['health']!;
    const keys = Object.keys(health);
    expect(keys[keys.indexOf('useWards') + 1]).toBe('autoRest');
    expect(health['autoRest']).toBe(true);
    expect(text).toContain("The user's own note.");
    expect(text).toContain("# Auto-Rest, the toolbar's switch");
    expect(fs.readFileSync(soul, 'utf8')).toContain('autoRest: false');
    expect(
      notesOf(said, 'notices.migration.autoRest.one', 'notices.migration.autoRest.many')
    ).toHaveLength(1);
    said.length = 0;
    migrate();
    expect(fs.readFileSync(home.options, 'utf8')).toBe(text);
    expect(
      notesOf(said, 'notices.migration.autoRest.one', 'notices.migration.autoRest.many')
    ).toHaveLength(0);
  });

  it('pins the switch after Auto-Bless, once', () => {
    fs.writeFileSync(
      home.internal,
      'toolbar:\n  pinned:\n    - connect\n    - autoBless\n    - loot\n',
      'utf8'
    );
    migrate();
    const row = pinned();
    expect(row[row.indexOf('autoBless') + 1]).toBe('autoRest');
    expect(notesOf(said, 'notices.migration.autoRestSwitchPinned')).toHaveLength(1);
    said.length = 0;
    migrate();
    expect(pinned().filter((id) => id === 'autoRest')).toHaveLength(1);
    expect(notesOf(said, 'notices.migration.autoRestSwitchPinned')).toHaveLength(0);
  });
});

describe("the player's own room names are stated (todo 153)", () => {
  let home: Home;
  let dir: string;
  const said: string[] = [];

  const migrate = (): void =>
    migrateHome({
      home,
      legacyOptions: [],
      note: (message) => said.push(message),
      template: path.resolve('resources/config/default.yaml')
    });
  const optionsOf = (): Record<string, unknown> =>
    parse(fs.readFileSync(home.options, 'utf8')) as Record<string, unknown>;

  beforeEach(() => {
    said.length = 0;
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-rooms-'));
    home = homeAt(dir);
    fs.mkdirSync(path.dirname(home.options), { recursive: true });
  });

  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('states the list empty after gameView, with its paragraph, once', () => {
    fs.writeFileSync(
      home.options,
      'gameView:\n  dock: bottom\nlogging:\n  enabled: true\n',
      'utf8'
    );
    migrate();
    const keys = Object.keys(optionsOf());
    expect(keys[keys.indexOf('gameView') + 1]).toBe('rooms');
    expect(optionsOf()['rooms']).toEqual([]);
    expect(fs.readFileSync(home.options, 'utf8')).toMatch(/#.*\n(#.*\n)*rooms: \[\]/);
    expect(notesOf(said, 'notices.migration.roomNamesStated')).toHaveLength(1);
    const text = fs.readFileSync(home.options, 'utf8');
    said.length = 0;
    migrate();
    expect(fs.readFileSync(home.options, 'utf8')).toBe(text);
    expect(said).toEqual([]);
  });

  it('leaves a list the player already states as they wrote it', () => {
    const own = "rooms:\n  - { code: 'GATE', name: 'Gates', room: 'Town Gates 1/1' }\n";
    fs.writeFileSync(home.options, `gameView:\n  dock: bottom\n${own}`, 'utf8');
    migrate();
    expect(fs.readFileSync(home.options, 'utf8')).toContain(own);
    expect(notesOf(said, 'notices.migration.roomNamesStated')).toHaveLength(0);
  });
});

/*
 * `safety.fleeGoto.resume` and `inParty` (`statedInTheTeleport`): a key added
 * inside a block the file already states reaches nobody through the template.
 */
describe('the teleport resume switch is stated', () => {
  const block = (file: string): Record<string, unknown> =>
    (
      parse(fs.readFileSync(file, 'utf8')) as {
        automation: { safety: { fleeGoto: Record<string, unknown> } };
      }
    ).automation.safety.fleeGoto;

  it('adds it on to a fleeGoto block that predates it, keeps a stated one, and says so', () => {
    const old = at.home.profile('festus').file;
    const own = at.home.profile('soul').file;
    fs.mkdirSync(path.dirname(old), { recursive: true });
    fs.mkdirSync(path.dirname(own), { recursive: true });
    fs.writeFileSync(
      old,
      'automation:\n  safety:\n    fleeGoto:\n      enabled: true\n      belowHealth: 0.1\n',
      'utf8'
    );
    fs.writeFileSync(
      own,
      'automation:\n  safety:\n    fleeGoto:\n      enabled: true\n      resume: false\n',
      'utf8'
    );
    migrate();
    expect(block(old)).toEqual({ enabled: true, belowHealth: 0.1, resume: true, inParty: true });
    expect(block(own)).toEqual({ enabled: true, resume: false, inParty: true });
    expect(
      notesOf(
        at.said,
        'notices.migration.teleportResumeStated.one',
        'notices.migration.teleportResumeStated.many'
      )
    ).toHaveLength(1);
    expect(notesOf(at.said, 'notices.migration.teleportInPartyStated.many')).toHaveLength(1);
    const before = fs.readFileSync(old, 'utf8');
    migrate();
    expect(fs.readFileSync(old, 'utf8')).toBe(before);
  });
});

/*
 * `safety.leaveHarm` (`statedLeavingRoomsThatHurt`, the user, 2026-12-10): the
 * block is stated off in every file that states `safety:`.
 */
describe('leaving a room that hurts is stated off', () => {
  const safety = (file: string): Record<string, unknown> =>
    (parse(fs.readFileSync(file, 'utf8')) as { automation: { safety: Record<string, unknown> } })
      .automation.safety;

  const migrate = (): void =>
    migrateHome({
      home: at.home,
      legacyOptions: [],
      note: (message) => at.said.push(message),
      template: path.resolve('resources/config/default.yaml')
    });

  it('adds the block off after fleeGoto, keeps a stated one, and says so', () => {
    const old = at.home.profile('festus').file;
    const own = at.home.profile('soul').file;
    const bare = at.home.profile('yang').file;
    for (const file of [old, own, bare]) fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(
      old,
      'automation:\n  safety:\n    fleeGoto:\n      enabled: true\n    hangUp:\n      enabled: false\n',
      'utf8'
    );
    fs.writeFileSync(own, 'automation:\n  safety:\n    leaveHarm:\n      enabled: true\n', 'utf8');
    fs.writeFileSync(bare, 'name: Yang\n', 'utf8');
    migrate();
    expect(safety(old)['leaveHarm']).toEqual({ enabled: false });
    expect(Object.keys(safety(old)).slice(0, 2)).toEqual(['fleeGoto', 'leaveHarm']);
    expect(safety(own)['leaveHarm']).toEqual({ enabled: true });
    // A file stating no `safety:` inherits the options file's and gains no block.
    expect(fs.readFileSync(bare, 'utf8')).not.toContain('leaveHarm');
    expect(
      notesOf(
        at.said,
        'notices.migration.leaveHarmStated.one',
        'notices.migration.leaveHarmStated.many'
      )
    ).toHaveLength(1);
    const before = fs.readFileSync(old, 'utf8');
    migrate();
    expect(fs.readFileSync(old, 'utf8')).toBe(before);
  });
});

/*
 * `walk.retryFailedLoop` (`statedLoopRetries`, todo 20261105-1440-02): a key
 * added inside a `walk:` block the file already states.
 */
describe('the tries for a stopped loop are stated', () => {
  const walk = (file: string): Record<string, unknown> =>
    (
      parse(fs.readFileSync(file, 'utf8')) as {
        automation: { walk: Record<string, unknown> };
      }
    ).automation.walk;

  it('adds it after failedLegs with the template’s comment, and keeps a stated one', () => {
    const old = profile(
      'festus',
      'automation:\n  walk:\n    failedLegs: 4\n    resumeAskSteps: 9\n'
    );
    const own = profile(
      'soul',
      'automation:\n  walk:\n    failedLegs: 3\n    retryFailedLoop: 0\n'
    );
    migrate(true);
    const keys = Object.keys(walk(old));
    expect(keys.indexOf('retryFailedLoop')).toBe(keys.indexOf('failedLegs') + 1);
    expect(walk(old)['retryFailedLoop']).toBe(DEFAULT_CONFIG.automation.walk.retryFailedLoop);
    expect(walk(old)['failedLegs']).toBe(4);
    expect(fs.readFileSync(old, 'utf8')).toContain('# How many times a loop that stopped');
    expect(walk(own)['retryFailedLoop']).toBe(0);
    expect(
      notesOf(at.said, 'notices.migration.loopRetries.one', 'notices.migration.loopRetries.many')
    ).toHaveLength(1);
    const before = fs.readFileSync(old, 'utf8');
    migrate(true);
    expect(fs.readFileSync(old, 'utf8')).toBe(before);
    expect(
      notesOf(at.said, 'notices.migration.loopRetries.one', 'notices.migration.loopRetries.many')
    ).toEqual([]);
  });
});

/*
 * The top-level `updates:` block (`statedTheUpdates`) and the `tuning.update`
 * group (`theTuningBlockGainedKeys`), 2026-12-01: the client updating itself.
 */
describe('the update channel is stated, on release and asking first', () => {
  const optionsOf = (): Record<string, unknown> =>
    parse(fs.readFileSync(at.home.options, 'utf8')) as Record<string, unknown>;

  beforeEach(() => {
    fs.mkdirSync(path.dirname(at.home.options), { recursive: true });
  });

  it('states the block after peers, with its paragraph, once', () => {
    fs.writeFileSync(
      at.home.options,
      'peers:\n  enabled: false\nlogging:\n  enabled: true\n',
      'utf8'
    );
    migrate(true);
    const keys = Object.keys(optionsOf());
    expect(keys[keys.indexOf('peers') + 1]).toBe('updates');
    expect(optionsOf()['updates']).toEqual(DEFAULT_CONFIG.updates);
    expect(fs.readFileSync(at.home.options, 'utf8')).toMatch(/#.*\n(#.*\n)*updates:\n/);
    expect(notesOf(at.said, 'notices.migration.updatesStated')).toHaveLength(1);
    const text = fs.readFileSync(at.home.options, 'utf8');
    migrate(true);
    expect(fs.readFileSync(at.home.options, 'utf8')).toBe(text);
    expect(notesOf(at.said, 'notices.migration.updatesStated')).toEqual([]);
  });

  it('leaves a block the player already states as they wrote it', () => {
    const own = 'updates:\n  channel: commit\n';
    fs.writeFileSync(at.home.options, `peers:\n  enabled: false\n${own}`, 'utf8');
    migrate(true);
    expect(fs.readFileSync(at.home.options, 'utf8')).toContain(own);
    expect(optionsOf()['updates']).toEqual({ channel: 'commit' });
    expect(notesOf(at.said, 'notices.migration.updatesStated')).toEqual([]);
  });

  it('writes the update group into a tuning block that lacks it, with its comments, once', () => {
    fs.mkdirSync(path.dirname(at.home.internal), { recursive: true });
    fs.writeFileSync(at.home.internal, 'tuning:\n  net:\n    connectTimeoutMs: 15000\n', 'utf8');
    migrate(true);
    const text = fs.readFileSync(at.home.internal, 'utf8');
    expect((parse(text) as { tuning: Record<string, unknown> }).tuning['update']).toEqual(
      DEFAULT_INTERNAL.tuning.update
    );
    expect(text).toMatch(/#[^\n]*How often the channel is asked/);
    migrate(true);
    expect(fs.readFileSync(at.home.internal, 'utf8')).toBe(text);
  });
});

describe('the theme follows the system', () => {
  /** The paragraph above `ui.theme` while the template shipped `dark`. */
  const SHIPPED_DARK =
    '  # dark | light | system\n  #\n' +
    '  # `system` follows the OS appearance and repaints live when it changes.\n';
  const write = (theme: string): void => {
    fs.mkdirSync(path.dirname(at.home.options), { recursive: true });
    fs.writeFileSync(
      at.home.options,
      `ui:\n  cards: right\n\n${SHIPPED_DARK}  theme: ${theme}\n`,
      'utf8'
    );
  };
  const theme = (): unknown =>
    (parse(fs.readFileSync(at.home.options, 'utf8')) as { ui: Record<string, unknown> }).ui[
      'theme'
    ];
  const moved = (): string[] =>
    notesOf(
      at.said,
      'notices.migration.themeFollowsSystem.one',
      'notices.migration.themeFollowsSystem.many'
    );

  it('moves dark to system under the shipped paragraph, and replaces the paragraph', () => {
    write('dark');
    migrate(true);
    expect(theme()).toBe('system');
    expect(fs.readFileSync(at.home.options, 'utf8')).not.toContain(
      '`system` follows the OS appearance'
    );
    expect(moved()).toHaveLength(1);
    expect(at.said.join(' ')).toContain(at.home.options);
  });

  it('leaves dark alone once it is chosen after the move', () => {
    write('dark');
    migrate(true);
    // Positive control: the move happened, so the second run had its chance.
    expect(moved()).toHaveLength(1);
    const chosen = fs.readFileSync(at.home.options, 'utf8').replace('theme: system', 'theme: dark');
    fs.writeFileSync(at.home.options, chosen, 'utf8');
    migrate(true);
    expect(fs.readFileSync(at.home.options, 'utf8')).toBe(chosen);
    expect(moved()).toEqual([]);
  });

  it('keeps a theme the player named under the shipped paragraph', () => {
    write('nord');
    migrate(true);
    expect(theme()).toBe('nord');
    expect(moved()).toEqual([]);
  });
});

describe('the equipment sets lost always and resting', () => {
  const setsOf = (file: string): Array<Record<string, unknown>> =>
    (
      parse(fs.readFileSync(file, 'utf8')) as {
        automation: { gear: { sets: Array<Record<string, unknown>> } };
      }
    ).automation.gear.sets;

  it('removes an always set, makes a resting set two, and keeps the rest, once', () => {
    const file = profile(
      'vaelor',
      [
        'automation:',
        '  gear:',
        '    enabled: true',
        '    sets:',
        '      # what I always wear',
        '      - name: Default',
        '        when: always',
        '        wear: [plate boots, lifestealer]',
        '      - name: Moving',
        '        when: moving',
        '        wear: [brown leather boots]',
        '      - name: Resting',
        '        when: resting',
        '        wear: [lightstone ring]',
        ''
      ].join('\n')
    );
    migrate(true);
    expect(setsOf(file)).toEqual([
      { name: 'Moving', when: 'moving', wear: ['brown leather boots'] },
      { name: 'Resting', when: 'resting-hp', wear: ['lightstone ring'] },
      {
        name: t('notices.migration.gearSets.manaName', { name: 'Resting' }),
        when: 'resting-mana',
        wear: ['lightstone ring']
      }
    ]);
    expect(notesOf(at.said, 'notices.migration.gearSets.always.one')).toHaveLength(1);
    expect(notesOf(at.said, 'notices.migration.gearSets.resting.one')).toHaveLength(1);
    const text = fs.readFileSync(file, 'utf8');
    migrate(true);
    expect(fs.readFileSync(file, 'utf8')).toBe(text);
    expect(notesOf(at.said, 'notices.migration.gearSets.always.one')).toEqual([]);
  });

  it('replaces the shipped paragraph that shows an always set, and leaves current sets alone', () => {
    const own = '    sets:\n      - name: Moving\n        when: moving\n        wear: [boots]\n';
    fs.mkdirSync(path.dirname(at.home.options), { recursive: true });
    fs.writeFileSync(
      at.home.options,
      `automation:\n  enabled: true\n  # An old paragraph.\n  #       when: always\n  gear:\n    enabled: false\n${own}`,
      'utf8'
    );
    migrate(true);
    const text = fs.readFileSync(at.home.options, 'utf8');
    expect(text).not.toContain('when: always');
    expect(text).toContain('# `when` is checked in this order');
    expect(setsOf(at.home.options)).toEqual([{ name: 'Moving', when: 'moving', wear: ['boots'] }]);
    expect(notesOf(at.said, 'notices.migration.gearSets.always.one')).toEqual([]);
    expect(notesOf(at.said, 'notices.migration.gearSets.resting.one')).toEqual([]);
  });
});

/* The user, 2026-12-15: the Fighting set is the Default set, and meditating is resting for mana. */
describe('the fighting set became the default set', () => {
  const setsOf = (file: string): Array<Record<string, unknown>> =>
    (
      parse(fs.readFileSync(file, 'utf8')) as {
        automation: { gear: { sets: Array<Record<string, unknown>> } };
      }
    ).automation.gear.sets;

  it('makes the fighting set the default and folds meditating into resting for mana, once', () => {
    // Cretin's sets on OCI, in their flow style.
    const file = profile(
      'cretin',
      [
        'automation:',
        '  gear:',
        '    enabled: true',
        '    sets:',
        '      [',
        '        { name: Fighting, when: fighting, mob: "", wear: [ Crest of Arlysia ] },',
        '        { name: Boss, when: fighting, mob: nasty sandworm, wear: [ nexus spear ] },',
        '        { name: Meditating, when: meditating, mob: "", wear: [ sash of the learned, Bone Necklace ] },',
        '        { name: Resting for Mana, when: resting-mana, mob: "", wear: [ bone necklace ] }',
        '      ]',
        ''
      ].join('\n')
    );
    migrate(true);
    expect(setsOf(file)).toEqual([
      { name: 'Fighting', when: 'default', mob: '', wear: ['Crest of Arlysia'] },
      { name: 'Boss', when: 'fighting', mob: 'nasty sandworm', wear: ['nexus spear'] },
      {
        name: 'Resting for Mana',
        when: 'resting-mana',
        mob: '',
        wear: ['bone necklace', 'sash of the learned']
      }
    ]);
    expect(notesOf(at.said, 'notices.migration.gearSets.default.one')).toHaveLength(1);
    expect(notesOf(at.said, 'notices.migration.gearSets.meditating.one')).toHaveLength(1);
    const text = fs.readFileSync(file, 'utf8');
    migrate(true);
    expect(fs.readFileSync(file, 'utf8')).toBe(text);
    expect(notesOf(at.said, 'notices.migration.gearSets.default.one')).toEqual([]);
  });

  it('makes a meditating set the mana set where the file has none', () => {
    const file = profile(
      'vaelor',
      [
        'automation:',
        '  gear:',
        '    sets:',
        '      - name: Meditating',
        '        when: meditating',
        '        wear: [lightstone ring]',
        ''
      ].join('\n')
    );
    migrate(true);
    expect(setsOf(file)).toEqual([
      { name: 'Meditating', when: 'resting-mana', wear: ['lightstone ring'] }
    ]);
  });

  it('keeps the note above a meditating set folded into the mana set', () => {
    const file = profile(
      'vaelor',
      [
        'automation:',
        '  gear:',
        '    sets:',
        '      - name: Mana',
        '        when: resting-mana',
        '        wear: [ruby ring]',
        '      # the ring Vaelor meditates in',
        '      - name: Meditating',
        '        when: meditating',
        '        wear: [lightstone ring]',
        ''
      ].join('\n')
    );
    migrate(true);
    expect(setsOf(file)).toEqual([
      { name: 'Mana', when: 'resting-mana', wear: ['ruby ring', 'lightstone ring'] }
    ]);
    expect(fs.readFileSync(file, 'utf8')).toContain('# the ring Vaelor meditates in');
  });
});

/* Ray, 2026-12-09: `@auto-all` goes into every list that allowed every other remote. */
describe('auto-all follows allow all', () => {
  const others = ACTIONABLE_REMOTES.filter((name) => name !== 'auto-all');
  const remotesIn = (file: string): Record<string, unknown> =>
    (parse(fs.readFileSync(file, 'utf8')).automation as Record<string, unknown>)[
      'remotes'
    ] as Record<string, unknown>;

  it('grants it to a full list once, and leaves a partial list and the flag alone', () => {
    fs.mkdirSync(path.dirname(at.home.options), { recursive: true });
    fs.writeFileSync(
      at.home.options,
      `automation:\n  remotes:\n    gang: [${others.join(', ')}]\n    party: [health, join]\n`,
      'utf8'
    );
    const file = profile(
      'rayzor',
      'name: Rayzor\nautomation:\n  remotes:\n    players:\n' +
        `      brakkle:\n        allow: [${others.map((name) => `"@${name}"`).join(', ')}]\n` +
        '      soul:\n        allow: []\n        allowAll: true\n'
    );
    migrate();
    expect(remotesIn(at.home.options)['gang']).toEqual([...others, 'auto-all']);
    expect(remotesIn(at.home.options)['party']).toEqual(['health', 'join']);
    const players = remotesIn(file)['players'] as Record<string, { allow: string[] }>;
    expect(players['brakkle']?.allow.at(-1)).toBe('@auto-all');
    expect(players['soul']?.allow).toEqual([]);
    expect(notesOf(at.said, 'notices.migration.autoAllFollowsAllowAll')).toHaveLength(1);
    const text = fs.readFileSync(file, 'utf8');
    migrate();
    expect(fs.readFileSync(file, 'utf8')).toBe(text);
    expect(notesOf(at.said, 'notices.migration.autoAllFollowsAllowAll')).toEqual([]);
  });
});

/*
 * `party.preferredRank` became `rank` (`thePartyRankSaysNone`, the user,
 * 2026-12-11): `mid` sent nothing and now sends `midrank`, so a file that said
 * `mid` says `none`.
 */
describe('the party rank says none', () => {
  const rankOf = (file: string): Record<string, unknown> =>
    (parse(fs.readFileSync(file, 'utf8')) as { automation: { party: Record<string, unknown> } })
      .automation.party;
  const stating = (rank: string): string =>
    `automation:\n  party:\n    helpWithDoors: false\n    # Mine.\n    ${rank}\n`;

  it('renames the key once, mid to none and back carried, and keeps a mid chosen after', () => {
    const quiet = profile('festus', stating('preferredRank: mid'));
    const behind = profile('yang', stating('preferredRank: back'));
    migrate(true);
    expect(rankOf(quiet)).toMatchObject({ rank: 'none' });
    expect(rankOf(quiet)).not.toHaveProperty('preferredRank');
    expect(rankOf(behind)).toMatchObject({ rank: 'back' });
    expect(fs.readFileSync(quiet, 'utf8')).toContain('If the back rank does not take you');
    expect(notesOf(at.said, 'notices.migration.partyRankSaysNone.many')).toHaveLength(1);

    fs.writeFileSync(quiet, fs.readFileSync(quiet, 'utf8').replace('rank: none', 'rank: mid'));
    migrate(true);
    expect(rankOf(quiet)).toMatchObject({ rank: 'mid' });
    expect(
      notesOf(
        at.said,
        'notices.migration.partyRankSaysNone.one',
        'notices.migration.partyRankSaysNone.many'
      )
    ).toEqual([]);
  });
});

describe('What Goes First', () => {
  it('is stated after the cures, and takes Before Healing off the bless rows', () => {
    fs.mkdirSync(at.home.globalDir, { recursive: true });
    const row = '{ spell: bless, minMana: 0.3, prioritizeOverHeal: true }';
    fs.writeFileSync(
      at.home.options,
      `automation:\n  spells:\n    cures: {}\n    # Mid-fight; \`prioritizeOverHeal\` recasts it ahead of the\n    # heal when both are due. Mine.\n    blessings:\n      - ${row} # mine\n`,
      'utf8'
    );
    migrate(true);
    const text = fs.readFileSync(at.home.options, 'utf8');
    const spells = parse(text).automation.spells;
    expect(spells).toMatchObject({
      castOrder: ['cures', 'blessings', 'heal'],
      emergencyRounds: 2,
      emergencyBelow: 0.4
    });
    expect(spells.blessings).toEqual([{ spell: 'bless', minMana: 0.3 }]);
    expect(text).toContain('# mine');
    expect(text).toContain('# Mid-fight. Mine.');
    expect(text).not.toContain('prioritizeOverHeal');
  });

  it('leaves an order the file already states alone', () => {
    fs.mkdirSync(at.home.globalDir, { recursive: true });
    fs.writeFileSync(
      at.home.options,
      'automation:\n  spells:\n    castOrder: [heal, cures, blessings]\n    emergencyRounds: 0\n',
      'utf8'
    );
    migrate();
    expect(parse(fs.readFileSync(at.home.options, 'utf8')).automation.spells).toMatchObject({
      castOrder: ['heal', 'cures', 'blessings'],
      emergencyRounds: 0
    });
  });
});

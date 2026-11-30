import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { isMap, isScalar, parse, parseDocument } from 'yaml';

import { DEFAULT_LOW_LIVES } from '../../../shared/lives';
import { migrateHome, type MigrationOptions } from '../Migration';
import { LoopStore } from '../LoopStore';
import { DEFAULT_INTERNAL } from '../../../shared/internal';
import { ServerStore } from '../ServerStore';
import { homeAt, type Home } from '../../app/home';
import { ACTIONABLE_REMOTES } from '../../../shared/remotes';
import { DEFAULT_CONFIG } from '../../../shared/config';
import type { Loop } from '../../../shared/loops';
import { t } from '../../app/i18n';
import { templateParts } from '../../../shared/i18n';
import { composes, notesOf } from '../../app/copyMatch';
import { playedKey, playedStamp, realmKey } from '../../world/RealmLore';

let dir = '';
let old = '';
let home: Home;
let said: string[] = [];

const OPTIONS = `# The user's own notes, which they wrote.
connection:
  host: orohost
  port: 2427

servers:
  # Added by the server itself on 2026-08-27.
  - name: GreaterMUD (local)
    host: orohost
    port: 2427
    encoding: cp437
  - name: Bearfather
    host: bbs.bearfather.net
    port: 23

automation:
  # The sewers: the lairs a level 6 can reach.
  loops:
    - name: Sewer loop
      stops:
        - 'Sewer Tunnel 1/606'
        - 'Sewer Tunnel 1/604'
`;

function migrate(withTemplate = false, worlds?: MigrationOptions['worlds']): void {
  said = [];
  migrateHome({
    worlds,
    home,
    legacyOptions: [path.join(old, 'user.yaml')],
    // Off by default so the sparse-overlay cases below are read as themselves;
    // the two that are about the template ask for it by name.
    template: withTemplate ? path.resolve('resources/config/default.yaml') : undefined,
    internalTemplate: withTemplate ? path.resolve('resources/config/internal.yaml') : undefined,
    profileTemplate: withTemplate
      ? path.resolve('resources/config/profile.default.yaml')
      : undefined,
    note: (m) => said.push(m)
  });
}

/** A character's file with the given text, as `home` lays it out. */
function profile(id: string, text: string): string {
  const scope = home.profile(id);
  fs.mkdirSync(scope.dir, { recursive: true });
  fs.writeFileSync(scope.file, text, 'utf8');
  return scope.file;
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-home-'));
  home = homeAt(path.join(dir, 'home'));
  old = path.join(dir, 'old');
  fs.mkdirSync(old, { recursive: true });
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('bringing an older layout across', () => {
  beforeEach(() => {
    fs.writeFileSync(path.join(old, 'user.yaml'), OPTIONS, 'utf8');
    fs.mkdirSync(path.join(old, 'profiles'), { recursive: true });
    fs.writeFileSync(
      path.join(old, 'profiles', 'vaelor.yaml'),
      "# my main\nserver: GreaterMUD (local)\nautomation:\n  loops:\n    - name: Arena\n      stops:\n        - 'Newhaven, Arena 1/2150'\n        - 'Newhaven, Narrow Road 1/2146'\n",
      'utf8'
    );
    fs.mkdirSync(path.join(old, 'memory'), { recursive: true });
    fs.writeFileSync(path.join(old, 'memory', 'vaelor.json'), '{}', 'utf8');
  });

  it('moves the options file, the characters and the records with it', () => {
    migrate();
    expect(fs.existsSync(home.options)).toBe(true);
    expect(fs.existsSync(home.profile('vaelor').file)).toBe(true);
    expect(fs.existsSync(home.state('memory', 'vaelor.json'))).toBe(true);
    // And leaves nothing behind to be found again by a later launch.
    expect(fs.existsSync(path.join(old, 'user.yaml'))).toBe(false);
  });

  it('keeps the comments, which are the documentation', () => {
    migrate();
    expect(fs.readFileSync(home.options, 'utf8')).toContain("# The user's own notes");
    expect(fs.readFileSync(home.profile('vaelor').file, 'utf8')).toContain('# my main');
  });

  /*
   * A server acquired a login script and loops of its own, and neither fits in
   * a list inside a global file -- see `ServerStore`.
   */
  it('gives every server its own directory', () => {
    migrate();
    expect(new ServerStore(home).all.map((entry) => entry.id).sort()).toEqual([
      'bearfather',
      'greatermud-local'
    ]);
    expect(parse(fs.readFileSync(home.options, 'utf8'))['servers']).toBeUndefined();
  });

  /*
   * Comments travel with the node, not with the file -- and `yaml` files a note
   * above `loops:` on the *key* and one above the first `- name:` on the
   * *sequence*, which look identical in the file. Both have to come.
   */
  it('carries a comment written inside the block it moved', () => {
    migrate();
    const text = fs.readFileSync(home.server('greatermud-local').file, 'utf8');
    expect(text).toContain('# Added by the server itself');
  });

  it('carries the note somebody wrote above the block itself', () => {
    migrate();
    const loops = fs.readdirSync(home.globalLoops);
    const text = fs.readFileSync(path.join(home.globalLoops, loops[0]!), 'utf8');
    expect(text).toContain('# The sewers: the lairs a level 6 can reach.');
  });

  it('files each loop where its scope says it belongs', () => {
    migrate();
    const loops = new LoopStore(home);
    expect(loops.globalLoops.map((loop) => loop.name)).toEqual(['Sewer loop']);
    expect(loops.forProfile('vaelor').map((loop) => loop.name)).toEqual(['Arena']);
    expect(
      parse(fs.readFileSync(home.profile('vaelor').file, 'utf8'))['automation']
    ).toBeUndefined();
  });

  it('says what it did, and never what is inside', () => {
    migrate();
    expect(said.join('\n')).toContain(home.options);
    expect(said).toContain(
      t('notices.migration.serversLifted.many', { count: 2, serversDir: home.serversDir })
    );
    expect(said.join('\n')).not.toContain('orohost');
  });

  /* Interrupted halfway, it finishes; run twice, it does nothing the second
     time. Both are the same property: every step checks its destination. */
  it('is safe to run again', () => {
    migrate();
    const before = fs.readFileSync(home.options, 'utf8');
    migrate();
    expect(fs.readFileSync(home.options, 'utf8')).toBe(before);
    expect(said).toEqual([]);
    expect(new ServerStore(home).all).toHaveLength(2);
  });

  it('leaves an options file already in the new place alone', () => {
    fs.mkdirSync(home.globalDir, { recursive: true });
    fs.writeFileSync(home.options, 'connection:\n  host: elsewhere\n', 'utf8');
    migrate();
    expect(fs.readFileSync(home.options, 'utf8')).toContain('elsewhere');
    // The older file is a leftover, not the truth, and is left where it is.
    expect(fs.existsSync(path.join(old, 'user.yaml'))).toBe(true);
  });
});

/*
 * The old layout kept the live files in the same directory as the shipped
 * templates -- `internal.yaml` was both -- so "move everything beside the
 * options file" once carried a repository file off with somebody's characters.
 */
describe('the shipped templates', () => {
  it('are left where they are', () => {
    const template = path.join(old, 'internal.yaml');
    fs.writeFileSync(path.join(old, 'user.yaml'), 'connection:\n  host: orohost\n', 'utf8');
    fs.writeFileSync(template, 'palette:\n  pinned: []\n', 'utf8');
    said = [];
    migrateHome({
      home,
      legacyOptions: [path.join(old, 'user.yaml')],
      keep: [template],
      note: (m) => said.push(m)
    });
    expect(fs.existsSync(template)).toBe(true);
    expect(fs.existsSync(home.internal)).toBe(false);
  });
});

describe('a file that will not parse', () => {
  it('is left exactly as it is', () => {
    fs.writeFileSync(path.join(old, 'user.yaml'), 'servers: [unclosed\n', 'utf8');
    migrate();
    // Moved -- it is still the options file -- but never rewritten: it is
    // somebody's only copy, and rebuilding it from the parts that did parse
    // would discard the rest without asking.
    expect(fs.readFileSync(home.options, 'utf8')).toBe('servers: [unclosed\n');
  });
});

describe('nothing to bring across', () => {
  it('does nothing at all, quietly', () => {
    migrate();
    expect(said).toEqual([]);
    expect(fs.existsSync(home.options)).toBe(false);
  });
});

/*
 * The thresholds that stood a character up, and the command with them.
 *
 * `l` does not break a rest, so the threshold that sent one on reaching it
 * proposed the same look at every status line that answered the last —
 * 431 of them in fourteen seconds, live, on 2026-08-27.
 */
describe('the "stand up at" health thresholds', () => {
  const OPTIONS_WITH = `automation:
  # Rest below 60%, stand at 95%.
  health:
    restBelow: 0.6
    restUntil: 0.95
    meditateBelow: 0.3
    meditateUntil: 0.9
`;

  beforeEach(() => {
    fs.mkdirSync(home.globalDir, { recursive: true });
    fs.writeFileSync(home.options, OPTIONS_WITH, 'utf8');
  });

  it('go from the options file, leaving the two that still mean something', () => {
    migrate();
    expect(parse(fs.readFileSync(home.options, 'utf8')).automation.health).toEqual({
      restBelow: 0.6,
      // Written by `statedTheRestCeiling` in the same run, at the default that
      // changes nothing — and deliberately *not* what the stand-up thresholds
      // this test removes used to mean. See `HealthConfig`.
      restTo: 0,
      // And by `statedTheTrapRest`, at the shipped figure.
      restBeforeTraps: 0.45,
      // And by `statedTheRestNextDoor`, on.
      restNextDoor: true,
      restNextDoorMinutes: DEFAULT_CONFIG.automation.health.restNextDoorMinutes,
      // Renamed by `theManaPairRests`, the ceiling stated off, and Use
      // Meditate at its default, on (todo 50).
      restBelowMana: 0.3,
      restToMana: 0,
      useMeditate: true,
      meditateFirst: false,
      // And by `statedTheRestSpell`, empty.
      restSpell: '',
      // And by `statedTheNewAutomation`, at the default.
      useWards: true,
      // And by `statedAutoRest`, on (todo 148).
      autoRest: true
    });
  });

  it('go from every character too', () => {
    const scope = home.profile('main');
    fs.mkdirSync(scope.dir, { recursive: true });
    fs.writeFileSync(scope.file, 'automation:\n  health:\n    restUntil: 0.9\n', 'utf8');
    migrate();
    // The block held nothing else, so it goes rather than sitting there empty
    // and reading as a setting somebody meant to fill in.
    expect(parse(fs.readFileSync(scope.file, 'utf8')).automation).toEqual({});
  });

  it('keep the comments, which are the documentation', () => {
    migrate();
    expect(fs.readFileSync(home.options, 'utf8')).toContain('# Rest below 60%, stand at 95%.');
  });

  it('say so, naming files and no values', () => {
    migrate();
    const said_ = said.join('\n');
    expect(notesOf(said, 'notices.migration.restThresholdsDropped.one')).toHaveLength(1);
    expect(said_).toContain(home.options);
    expect(said_).not.toContain('0.95');
  });

  it('is safe to run again', () => {
    migrate();
    const after = fs.readFileSync(home.options, 'utf8');
    migrate();
    expect(fs.readFileSync(home.options, 'utf8')).toBe(after);
    expect(
      notesOf(
        said,
        'notices.migration.restThresholdsDropped.one',
        'notices.migration.restThresholdsDropped.many'
      )
    ).toEqual([]);
  });

  it('leaves a file that never had them alone', () => {
    fs.writeFileSync(home.options, 'automation:\n  health:\n    restBelow: 0.6\n', 'utf8');
    migrate();
    expect(
      notesOf(
        said,
        'notices.migration.restThresholdsDropped.one',
        'notices.migration.restThresholdsDropped.many'
      )
    ).toEqual([]);
  });
});

/*
 * The combat and potion settings todo 00 took out, and the one it renamed.
 *
 * The carrying matters more than the deleting: somebody who wrote
 * `drinkHealingPotionBelow: 0.4` asked for a behaviour, and a key that goes
 * without becoming a row is a setting that silently stops working.
 */
describe('the combat and potion settings that went', () => {
  const migrate = (): void =>
    migrateHome({ home, legacyOptions: [], note: (message) => said.push(message) });

  const combatOf = () =>
    parse(fs.readFileSync(home.options, 'utf8')).automation.combat as Record<string, unknown>;
  const healthOf = () =>
    parse(fs.readFileSync(home.options, 'utf8')).automation.health as Record<string, unknown>;

  beforeEach(() => {
    said.length = 0;
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-combat-went-'));
    home = homeAt(dir);
    fs.mkdirSync(path.dirname(home.options), { recursive: true });
  });

  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  /*
   * `joinFights: false` was *be polite*, so it becomes `politeAttacks: true`
   * and the character keeps standing aside. The negation is the whole point:
   * carrying the value across unflipped would reverse what the file asked for.
   */
  it('flips a stated joinFights into politeAttacks, keeping the behaviour', () => {
    fs.writeFileSync(home.options, 'automation:\n  combat:\n    joinFights: false\n', 'utf8');
    migrate();
    const combat = combatOf();
    expect(combat['politeAttacks']).toBe(true);
    expect(combat).not.toHaveProperty('joinFights');
  });

  /*
   * And a file that said `joinFights: true` was asking for the *new* default,
   * so nothing is stated: writing `politeAttacks: false` would put a setting
   * in somebody's file that they never chose.
   */
  it('states nothing where the file asked for what is now the default', () => {
    fs.writeFileSync(home.options, 'automation:\n  combat:\n    joinFights: true\n', 'utf8');
    migrate();
    expect(combatOf()).not.toHaveProperty('politeAttacks');
  });

  it('drops the four keys that no longer decide anything', () => {
    fs.writeFileSync(
      home.options,
      [
        'automation:',
        '  combat:',
        '    attack: kic',
        '    whileWalking: true',
        '    avoidUndead: true',
        '    avoidDeathSpell: true',
        '    prefer: [wererat shaman]',
        ''
      ].join('\n'),
      'utf8'
    );
    migrate();
    const combat = combatOf();
    expect(combat['attack']).toBe('kic');
    for (const key of ['whileWalking', 'avoidUndead', 'avoidDeathSpell', 'prefer']) {
      expect(combat).not.toHaveProperty(key);
    }
  });

  it('carries the two named potion slots into rows, keeping their thresholds', () => {
    fs.writeFileSync(
      home.options,
      [
        'automation:',
        '  health:',
        '    drinkHealingPotionBelow: 0.4',
        '    drinkManaPotionBelow: 0.2',
        '    healingPotionName: minor healing potion',
        '    potionVerb: use',
        ''
      ].join('\n'),
      'utf8'
    );
    migrate();
    const health = healthOf();
    expect(health['potions']).toEqual([
      { name: 'minor healing potion', when: 'hp', below: 0.4, verb: 'use' },
      // The name was never stated, so the slot's own default is what it asked for.
      { name: 'mana potion', when: 'mana', below: 0.2, verb: 'use' }
    ]);
    for (const key of [
      'drinkHealingPotionBelow',
      'drinkManaPotionBelow',
      'healingPotionName',
      'potionVerb'
    ]) {
      expect(health).not.toHaveProperty(key);
    }
  });

  /* A 0 threshold asked for nothing, so it carries nothing. */
  it('carries no row for a slot that was never turned on', () => {
    fs.writeFileSync(
      home.options,
      'automation:\n  health:\n    drinkHealingPotionBelow: 0\n    potionVerb: drink\n',
      'utf8'
    );
    migrate();
    expect(healthOf()['potions'] ?? []).toEqual([]);
  });

  /* The player's own rows are theirs: a carried slot goes after them. */
  it('appends a carried slot after rows the player wrote', () => {
    fs.writeFileSync(
      home.options,
      [
        'automation:',
        '  health:',
        '    drinkHealingPotionBelow: 0.3',
        '    potions:',
        '      - name: antidote',
        '        when: poisoned',
        '        below: 0',
        '        verb: drink',
        ''
      ].join('\n'),
      'utf8'
    );
    migrate();
    const rows = healthOf()['potions'] as Array<Record<string, unknown>>;
    expect(rows.map((row) => row['name'])).toEqual(['antidote', 'healing potion']);
    // Said, by the matcher the file that never had them is checked with.
    expect(
      notesOf(
        said,
        'notices.migration.combatAndPotionSettings.one',
        'notices.migration.combatAndPotionSettings.many'
      )
    ).toHaveLength(1);
  });

  it('is safe to run again, and leaves a file that never had them alone', () => {
    fs.writeFileSync(home.options, 'automation:\n  combat:\n    joinFights: false\n', 'utf8');
    migrate();
    const after = fs.readFileSync(home.options, 'utf8');
    said.length = 0;
    migrate();
    expect(fs.readFileSync(home.options, 'utf8')).toBe(after);
    expect(
      notesOf(
        said,
        'notices.migration.combatAndPotionSettings.one',
        'notices.migration.combatAndPotionSettings.many'
      )
    ).toEqual([]);
  });
});

/*
 * The round combat macro, and the belief that produced it.
 *
 * `automation.combat.rounds` sent one verb a round for "the classes that have
 * to ask for their attack each round". No class does: captures/032 is a mystic
 * opening on a night hag with one `bs ha` and then jumpkicking it for 94 lines
 * with nothing else typed, and MegaMUD's own help puts `pu`, `kic` and `ju` in
 * its single Attack Command. Every verb the setting sent was a command spent
 * to be answered by nothing.
 */
describe('the round combat macro', () => {
  const OPTIONS_WITH = `automation:
  # Fighting for you, rather than keeping you alive.
  combat:
    attack: kic
    rounds: [kic, pu]
    engage: hostile
`;

  beforeEach(() => {
    fs.mkdirSync(home.globalDir, { recursive: true });
    fs.writeFileSync(home.options, OPTIONS_WITH, 'utf8');
  });

  it('goes from the options file, leaving the rest of the block', () => {
    migrate();
    expect(parse(fs.readFileSync(home.options, 'utf8')).automation.combat).toEqual({
      attack: 'kic',
      engage: 'hostile',
      // Written by `statedTheEntityPredicates` in the same run, after this
      // step, at the defaults that change nothing.
      maxTargetHealth: 0,
      minMobs: 0,
      maxMonsterExperience: 0,
      // And by `statedTheHideForOpener`, off.
      hideForOpener: false,
      // And by `statedTheMobRules`, empty, which is what the client already
      // does without the key.
      mobRules: [],
      // And by `statedTheFightChoices`, at what the client already did.
      attackCostly: false,
      swapWeapons: true,
      fledLevels: 2,
      fledForgetMinutes: 30,
      safeOddsAbove: 0.6,
      riskyOddsAbove: 0.25
    });
  });

  it('goes from every character too', () => {
    const scope = home.profile('main');
    fs.mkdirSync(scope.dir, { recursive: true });
    fs.writeFileSync(scope.file, 'automation:\n  combat:\n    rounds: [bash]\n', 'utf8');
    migrate();
    // The block held nothing else, so it goes rather than sitting there empty
    // and reading as a setting somebody meant to fill in.
    expect(parse(fs.readFileSync(scope.file, 'utf8')).automation).toEqual({});
  });

  it('keeps the comments, which are the documentation', () => {
    migrate();
    expect(fs.readFileSync(home.options, 'utf8')).toContain(
      '# Fighting for you, rather than keeping you alive.'
    );
  });

  it('says so, naming files and no values', () => {
    migrate();
    const said_ = said.join('\n');
    expect(notesOf(said, 'notices.migration.roundMacroDropped.one')).toHaveLength(1);
    expect(said_).toContain(home.options);
    expect(said_).not.toContain('kic');
  });

  it('is safe to run again', () => {
    migrate();
    const after = fs.readFileSync(home.options, 'utf8');
    migrate();
    expect(fs.readFileSync(home.options, 'utf8')).toBe(after);
    expect(
      notesOf(
        said,
        'notices.migration.roundMacroDropped.one',
        'notices.migration.roundMacroDropped.many'
      )
    ).toEqual([]);
  });

  it('leaves a file that never had it alone', () => {
    fs.writeFileSync(home.options, 'automation:\n  combat:\n    attack: a\n', 'utf8');
    migrate();
    expect(
      notesOf(
        said,
        'notices.migration.roundMacroDropped.one',
        'notices.migration.roundMacroDropped.many'
      )
    ).toEqual([]);
  });
});

/**
 * `ui.showDiagnostics` had to go with the setting itself.
 *
 * The cards are a tool reached for when the wire looks wrong, not part of how
 * a player has arranged their instrument — so they start hidden every launch
 * and the palette toggle lasts only as long as the window. A key left in the
 * file would be a value no screen can edit and no code can read, which is a
 * setting somebody changes and then waits to see work.
 */
/*
 * The client's own mark, stated in an options file that predates it.
 *
 * `reconcileWithTemplate` brings a whole absent top-level block across and
 * deliberately never reaches inside one, so a key added to `ui:` afterwards
 * reaches nobody who has already run the client. `normalizeConfig` still
 * defaults it — the mark is drawn either way — but a setting absent from the
 * file is one nobody reading the file can find.
 */
/*
 * The last-ditch teleport (todo 813) is a block inside `automation.safety`,
 * which `reconcileWithTemplate` never reaches into: without this step the
 * setting is invisible in every options file that predates it.
 */
describe('the teleport below the retreat', () => {
  const SAFETY =
    'automation:\n  safety:\n    retreat:\n      enabled: false\n    hangUp:\n      enabled: false\n';
  const fleeGoto = (): unknown =>
    (
      (parse(fs.readFileSync(home.options, 'utf8')).automation as Record<string, unknown>)[
        'safety'
      ] as Record<string, unknown>
    )['fleeGoto'];

  beforeEach(() => {
    fs.mkdirSync(home.globalDir, { recursive: true });
  });

  it('is stated off, beside the retreat, with the template’s paragraph', () => {
    fs.writeFileSync(home.options, SAFETY, 'utf8');
    migrate(true);
    expect(fleeGoto()).toEqual({
      enabled: false,
      belowHealth: 0.2,
      command: '',
      resume: true
    });
    const text = fs.readFileSync(home.options, 'utf8');
    expect(text.indexOf('fleeGoto')).toBeGreaterThan(text.indexOf('retreat'));
    expect(text.indexOf('fleeGoto')).toBeLessThan(text.indexOf('hangUp'));
    expect(text).toMatch(/sys goto silvermere/);
  });

  it('leaves a file that already states it alone, and runs once', () => {
    fs.writeFileSync(
      home.options,
      `${SAFETY}    fleeGoto:\n      enabled: true\n      belowHealth: 0.1\n`,
      'utf8'
    );
    migrate(true);
    migrate(true);
    expect(fleeGoto()).toEqual({ enabled: true, belowHealth: 0.1, resume: true });
    // Positive control: the same run states it where it is missing.
    fs.writeFileSync(home.options, SAFETY, 'utf8');
    migrate(true);
    expect(fleeGoto()).toMatchObject({ enabled: false });
  });
});

describe('the party recap switch', () => {
  beforeEach(() => {
    fs.mkdirSync(home.globalDir, { recursive: true });
  });

  it('is stated after the mark, with the template’s paragraph, in a file that lacks it', () => {
    fs.writeFileSync(
      home.options,
      'ui:\n  showHud: true\n  showLogo: true\n  density: auto\n',
      'utf8'
    );
    migrate(true);
    const text = fs.readFileSync(home.options, 'utf8');
    expect((parse(text).ui as Record<string, unknown>)['partyRecap']).toBe(true);
    expect(text.indexOf('partyRecap')).toBeGreaterThan(text.indexOf('showLogo'));
    expect(text.indexOf('partyRecap')).toBeLessThan(text.indexOf('density'));
    const ui = parseDocument(text).get('ui', true);
    const key = isMap(ui)
      ? ui.items.find((item) => isScalar(item.key) && item.key.value === 'partyRecap')?.key
      : undefined;
    expect(isScalar(key) ? (key.commentBefore ?? '') : '').not.toBe('');
  });

  it('leaves a file that already states it alone, however it was answered', () => {
    fs.writeFileSync(home.options, 'ui:\n  showLogo: true\n  partyRecap: false\n', 'utf8');
    migrate();
    const text = fs.readFileSync(home.options, 'utf8');
    expect((parse(text).ui as Record<string, unknown>)['partyRecap']).toBe(false);
    expect(text.match(/partyRecap/g)).toHaveLength(1);
  });
});

describe('the tab rail hiding', () => {
  beforeEach(() => {
    fs.mkdirSync(home.globalDir, { recursive: true });
  });

  it('is stated off after the tabs, with the template’s paragraph, in a file that lacks it', () => {
    fs.writeFileSync(home.options, 'ui:\n  tabs: left\n  showHud: true\n', 'utf8');
    migrate(true);
    const text = fs.readFileSync(home.options, 'utf8');
    expect((parse(text).ui as Record<string, unknown>)['tabsAutoHide']).toBe(false);
    expect(text.indexOf('tabsAutoHide')).toBeGreaterThan(text.indexOf('tabs:'));
    expect(text.indexOf('tabsAutoHide')).toBeLessThan(text.indexOf('showHud'));
    const ui = parseDocument(text).get('ui', true);
    const key = isMap(ui)
      ? ui.items.find((item) => isScalar(item.key) && item.key.value === 'tabsAutoHide')?.key
      : undefined;
    expect(isScalar(key) ? (key.commentBefore ?? '') : '').not.toBe('');
  });

  it('leaves a file that already states it alone', () => {
    fs.writeFileSync(home.options, 'ui:\n  tabs: right\n  tabsAutoHide: true\n', 'utf8');
    migrate();
    const text = fs.readFileSync(home.options, 'utf8');
    expect((parse(text).ui as Record<string, unknown>)['tabsAutoHide']).toBe(true);
    expect(text.match(/tabsAutoHide/g)).toHaveLength(1);
  });
});

describe('the cards’ side', () => {
  beforeEach(() => {
    fs.mkdirSync(home.globalDir, { recursive: true });
  });

  it('is stated right after the tab hiding in a file that lacks it', () => {
    fs.writeFileSync(
      home.options,
      'ui:\n  tabs: right\n  tabsAutoHide: false\n  showHud: true\n',
      'utf8'
    );
    migrate(true);
    const text = fs.readFileSync(home.options, 'utf8');
    expect((parse(text).ui as Record<string, unknown>)['cards']).toBe('right');
    expect(text.indexOf('cards:')).toBeGreaterThan(text.indexOf('tabsAutoHide'));
    expect(text.indexOf('cards:')).toBeLessThan(text.indexOf('showHud'));
  });

  it('leaves a file that already states it alone', () => {
    fs.writeFileSync(home.options, 'ui:\n  tabs: right\n  cards: left\n', 'utf8');
    migrate();
    const text = fs.readFileSync(home.options, 'utf8');
    expect((parse(text).ui as Record<string, unknown>)['cards']).toBe('left');
    expect(text.match(/cards:/g)).toHaveLength(1);
  });
});

describe('the mark at the head of the card rail', () => {
  beforeEach(() => {
    fs.mkdirSync(home.globalDir, { recursive: true });
  });

  it('is stated beside the other piece of chrome it is a question about', () => {
    fs.writeFileSync(home.options, 'ui:\n  showHud: true\n  density: auto\n', 'utf8');
    migrate();
    const text = fs.readFileSync(home.options, 'utf8');
    expect((parse(text).ui as Record<string, unknown>)['showLogo']).toBe(true);
    // Beside `showHud`, not appended after the density: the two are the same
    // question asked about two pieces of chrome.
    expect(text.indexOf('showLogo')).toBeGreaterThan(text.indexOf('showHud'));
    expect(text.indexOf('showLogo')).toBeLessThan(text.indexOf('density'));
  });

  it('brings the paragraph that explains it, because the file is the documentation', () => {
    fs.writeFileSync(home.options, 'ui:\n  showHud: true\n', 'utf8');
    migrate();
    // The template's own paragraph above the key, whatever it currently says.
    // Line by line, trimmed: a bare `#` reads back as an empty line or a space.
    const paragraph = (file: string): string[] => {
      const ui = parseDocument(fs.readFileSync(file, 'utf8')).get('ui', true);
      if (!isMap(ui)) return [];
      const key = ui.items.find((item) => isScalar(item.key) && item.key.value === 'showLogo')?.key;
      const comment = isScalar(key) ? (key.commentBefore ?? '') : '';
      return comment.split('\n').map((line) => line.trim());
    };
    expect(
      (parse(fs.readFileSync(home.options, 'utf8')).ui as Record<string, unknown>)['showLogo']
    ).toBe(true);
    expect(paragraph(home.options).join('')).not.toBe('');
    expect(paragraph(home.options)).toEqual(
      paragraph(path.resolve('resources/config/default.yaml'))
    );
  });

  it('leaves a file that already states it alone, however it was answered', () => {
    fs.writeFileSync(home.options, 'ui:\n  showHud: true\n  showLogo: false\n', 'utf8');
    migrate();
    migrate();
    expect(
      (parse(fs.readFileSync(home.options, 'utf8')).ui as Record<string, unknown>)['showLogo']
    ).toBe(false);
  });

  /*
   * The options file only. It is a fact about the client rather than about a
   * character, and writing it into every profile would put a per-character
   * override in front of somebody who never asked for one.
   */
  it('does not write itself into a character', () => {
    fs.writeFileSync(home.options, 'ui:\n  showHud: true\n', 'utf8');
    const scope = home.profile('main');
    fs.mkdirSync(scope.dir, { recursive: true });
    fs.writeFileSync(scope.file, 'ui:\n  theme: dark\n', 'utf8');
    migrate();
    expect(
      (parse(fs.readFileSync(scope.file, 'utf8')).ui as Record<string, unknown>)['showLogo']
    ).toBeUndefined();
  });

  /*
   * A file with no `ui:` block at all is `reconcileWithTemplate`'s job, not
   * this one's: it copies the whole block across with its comments, and a key
   * written here first would be a second, comment-less `ui:` for it to find.
   */
  it('leaves a file with no ui block for the template to fill in', () => {
    fs.writeFileSync(home.options, 'terminal:\n  scrollback: 100\n', 'utf8');
    migrate();
    expect(parse(fs.readFileSync(home.options, 'utf8')).ui).toBeUndefined();
  });
});

/*
 * `ui.console`, 2026-09-07 (todo 03).
 *
 * A whole block inside `ui:`, which `reconcileWithTemplate` will not reach —
 * it fills in an absent top-level block and never goes inside one. Without
 * this the console under a light theme goes light with the chrome and nothing
 * in the file names the setting that decided so.
 */
/*
 * Opening and bashing doors, turned on where the client had written them off
 * (2026-09-07, todo 06).
 *
 * The one migration here that moves an answer rather than adding a missing one,
 * and only because `statedDoorForcing` is where the answer came from: it wrote
 * both keys into every file at the shipped default, so a flipped default alone
 * would reach nobody.
 */
/*
 * Todo 50: on is *when the sheet says the character can*, so a `false` still
 * under the shipped note that told the player to turn it on is moved, and the
 * new note is what stops it moving again.
 */
describe('pick locks and meditate follow the sheet', () => {
  const stale =
    'automation:\n  movement:\n' +
    '    # made with a skill the client cannot check the character has.\n' +
    '    pickLocks: false\n' +
    '  health:\n' +
    "    # but needs the class's Meditate ability: turn it on once the character has\n" +
    '    # it.\n' +
    '    useMeditate: false\n';
  const answers = (): { pick: unknown; med: unknown } => {
    const parsed = parse(fs.readFileSync(home.options, 'utf8')) as {
      automation: { movement: Record<string, unknown>; health: Record<string, unknown> };
    };
    return {
      pick: parsed.automation.movement['pickLocks'],
      med: parsed.automation.health['useMeditate']
    };
  };

  beforeEach(() => {
    fs.mkdirSync(home.globalDir, { recursive: true });
  });

  it('turns on a false under the old note, once, and says so', () => {
    fs.writeFileSync(home.options, stale, 'utf8');
    migrate(true);
    expect(answers()).toEqual({ pick: true, med: true });
    expect(fs.readFileSync(home.options, 'utf8')).not.toContain('cannot check the character has');
    expect(
      notesOf(
        said,
        'notices.migration.sheetAnswersSkills.one',
        'notices.migration.sheetAnswersSkills.many'
      )
    ).toHaveLength(1);
    // Switched off by hand under the new note: never moved again.
    const after = fs.readFileSync(home.options, 'utf8');
    fs.writeFileSync(
      home.options,
      after
        .replace('pickLocks: true', 'pickLocks: false')
        .replace('useMeditate: true', 'useMeditate: false'),
      'utf8'
    );
    migrate(true);
    expect(answers()).toEqual({ pick: false, med: false });
  });

  it('leaves a false with no note above it alone', () => {
    fs.writeFileSync(
      home.options,
      'automation:\n  movement:\n    pickLocks: false\n  health:\n    useMeditate: false\n',
      'utf8'
    );
    migrate(true);
    expect(answers()).toEqual({ pick: false, med: false });
  });
});

describe('doors opening by default', () => {
  const movement = (body: string): string => `automation:\n  movement:\n${body}`;

  beforeEach(() => {
    fs.mkdirSync(home.globalDir, { recursive: true });
  });

  it('moves the two the client wrote, and not the lock-pick', () => {
    fs.writeFileSync(
      home.options,
      movement('    openDoors: false\n    bashDoors: false\n    pickLocks: false\n'),
      'utf8'
    );
    migrate();
    const parsed = parse(fs.readFileSync(home.options, 'utf8')) as Record<string, unknown>;
    const after = (parsed['automation'] as Record<string, unknown>)['movement'] as Record<
      string,
      unknown
    >;
    expect(after['openDoors']).toBe(true);
    expect(after['bashDoors']).toBe(true);
    // Not this step's: todo 50's moves a lock-pick only under the old note.
    expect(after['pickLocks']).toBe(false);
  });

  it("reaches a character's own file, not only the options", () => {
    const file = path.join(home.profilesDir, 'vaelor', 'profile.yaml');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, movement('    bashDoors: false\n'), 'utf8');
    migrate();
    const parsed = parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
    expect(
      ((parsed['automation'] as Record<string, unknown>)['movement'] as Record<string, unknown>)[
        'bashDoors'
      ]
    ).toBe(true);
  });

  it('states nothing a file was silent about', () => {
    /*
     * Absence already inherits the new default; writing the key in would be
     * this migration *stating* a setting rather than moving one. Asserted on
     * `openDoors`, which no other migration writes — `statedDoorForcing` above
     * legitimately states `bashDoors` and `pickLocks` where they are missing,
     * and this one then finds the `false` it wrote and moves it, which is the
     * same sequence a real file went through.
     */
    fs.writeFileSync(
      home.options,
      movement('    openTries: 1\n    pickLocks: false\n    pickTries: 3\n'),
      'utf8'
    );
    migrate();
    expect(fs.readFileSync(home.options, 'utf8')).not.toContain('openDoors');
  });

  it('cannot undo a later switch-off, and has nothing to say twice', () => {
    /*
     * Every door key stated, so `statedDoorForcing` — which runs before this
     * and legitimately writes the two it is missing at the value it shipped —
     * has nothing to add and cannot hand this one a `false` to move.
     */
    const stated = (open: boolean): string =>
      movement(
        `    openDoors: ${open}\n    openTries: 1\n` +
          '    pickLocks: false\n    pickTries: 3\n    bashDoors: true\n    bashTries: 3\n'
      );
    fs.writeFileSync(home.options, stated(false), 'utf8');
    migrate();
    // What somebody does afterwards is theirs: only `false` moves, so a file
    // switched back off by hand is left exactly as it was found.
    fs.writeFileSync(home.options, stated(true), 'utf8');
    migrate();
    const parsed = parse(fs.readFileSync(home.options, 'utf8')) as Record<string, unknown>;
    expect(
      ((parsed['automation'] as Record<string, unknown>)['movement'] as Record<string, unknown>)[
        'openDoors'
      ]
    ).toBe(true);
    expect(
      notesOf(said, 'notices.migration.doorsOpened.one', 'notices.migration.doorsOpened.many')
    ).toEqual([]);
  });

  it('says so, and names the file', () => {
    fs.writeFileSync(home.options, movement('    openDoors: false\n'), 'utf8');
    migrate();
    expect(notesOf(said, 'notices.migration.doorsOpened.one')).toHaveLength(1);
    expect(said.join(' ')).toContain(home.options);
  });
});

/*
 * The ward switch moves to Health and comes on, 2026-09-22 (todo 02).
 *
 * `statedTheNewAutomation` wrote it into every file at the shipped `false` one
 * day earlier, and in that day it could not fire at all: no shipped world
 * named a warding spell, because the converter declined to read `checkspell`
 * as that claim. So no file's `false` is somebody's answer, and the key also
 * belongs beside the potion rules it is the realm's half of.
 */
describe('the ward switch moving to health', () => {
  beforeEach(() => {
    fs.mkdirSync(home.globalDir, { recursive: true });
  });

  const both = (wards: boolean): string =>
    'automation:\n  health:\n    restBelow: 0.4\n' +
    `  movement:\n    openDoors: true\n    useWards: ${wards}\n`;

  const health = (file: string): Record<string, unknown> => {
    const parsed = parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
    return (parsed['automation'] as Record<string, unknown>)['health'] as Record<string, unknown>;
  };

  it('moves the key, turns it on, and leaves the rest of movement alone', () => {
    fs.writeFileSync(home.options, both(false), 'utf8');
    migrate();
    const text = fs.readFileSync(home.options, 'utf8');
    const parsed = parse(text) as Record<string, unknown>;
    const movement = (parsed['automation'] as Record<string, unknown>)['movement'] as Record<
      string,
      unknown
    >;
    expect(movement['useWards']).toBeUndefined();
    expect(movement['openDoors']).toBe(true);
    expect(health(home.options)['useWards']).toBe(true);
    // And it carries its own sentence in, as every key this writes does.
    expect(text).toContain('waterskin');
  });

  it("reaches a character's own file, and a stated `true` travels unchanged", () => {
    const file = path.join(home.profilesDir, 'festus', 'profile.yaml');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, both(true), 'utf8');
    migrate();
    expect(health(file)['useWards']).toBe(true);
  });

  it('states it under health for a file that never had it, and says so once', () => {
    fs.writeFileSync(home.options, 'automation:\n  health:\n    restBelow: 0.4\n', 'utf8');
    migrate();
    expect(health(home.options)['useWards']).toBe(true);
    // Nothing moved, so the move is not announced — the statement pass has
    // its own sentence for a key it added.
    expect(
      notesOf(said, 'notices.migration.wardsMoved.one', 'notices.migration.wardsMoved.many')
    ).toEqual([]);
  });

  it('says so and names the file when it does move one', () => {
    fs.writeFileSync(home.options, both(false), 'utf8');
    migrate();
    expect(notesOf(said, 'notices.migration.wardsMoved.one')).toHaveLength(1);
    expect(said.join(' ')).toContain(home.options);
  });
});

/*
 * `onlyWhenClean` became `penalties`, 2026-09-23 (todo 01): whether the realm
 * charges for a hang-up. The options file takes the new default; a character
 * inherits its realm unless it had said `false`, which was *hang up anyway*.
 */
/* 2026-10-28, the user: the loop waits a day for a member who hung up. */
describe('the rejoin window moving from 30 minutes to a day', () => {
  const party = (minutes: number): string =>
    `automation:\n  party:\n    comebackRooms: 15\n    reinviteMinutes: ${minutes}\n`;
  const stated = (file: string): unknown =>
    (
      (parse(fs.readFileSync(file, 'utf8')) as Record<string, Record<string, unknown>>)[
        'automation'
      ]?.['party'] as Record<string, unknown>
    )['reinviteMinutes'];

  beforeEach(() => {
    fs.mkdirSync(home.globalDir, { recursive: true });
  });

  it('moves the 30 the client wrote, said, and leaves a figure somebody chose', () => {
    fs.writeFileSync(home.options, party(30), 'utf8');
    const chosen = profile('vaelor', party(45));
    migrate();
    expect(stated(home.options)).toBe(DEFAULT_CONFIG.automation.party.reinviteMinutes);
    expect(stated(chosen)).toBe(45);
    expect(notesOf(said, 'notices.migration.reinviteADay.one')).toHaveLength(1);
    expect(said.join(' ')).toContain(home.options);
    migrate();
    expect(notesOf(said, 'notices.migration.reinviteADay.one')).toEqual([]);
  });
});

/* 2026-10-31, the user: the walk waits behind a portal until the party is back. */
describe('the rejoin wait moving from 5 minutes to no limit', () => {
  const party = (minutes: number): string =>
    `automation:\n  party:\n    relayPortals: true\n    regroupMinutes: ${minutes}\n`;
  const stated = (file: string): unknown =>
    (
      (parse(fs.readFileSync(file, 'utf8')) as Record<string, Record<string, unknown>>)[
        'automation'
      ]?.['party'] as Record<string, unknown>
    )['regroupMinutes'];

  beforeEach(() => {
    fs.mkdirSync(home.globalDir, { recursive: true });
  });

  it('moves the 5 the client wrote, said, and leaves a figure somebody chose', () => {
    fs.writeFileSync(home.options, party(5), 'utf8');
    const chosen = profile('vaelor', party(10));
    migrate();
    expect(stated(home.options)).toBe(0);
    expect(stated(chosen)).toBe(10);
    expect(notesOf(said, 'notices.migration.regroupUntilBack.one')).toHaveLength(1);
    expect(said.join(' ')).toContain(home.options);
    migrate();
    expect(notesOf(said, 'notices.migration.regroupUntilBack.one')).toEqual([]);
  });
});

describe('the hang-up refusal becoming whether the realm charges', () => {
  beforeEach(() => {
    fs.mkdirSync(home.globalDir, { recursive: true });
  });

  const block = (clean: boolean): string =>
    `automation:\n  safety:\n    hangUp:\n      enabled: true\n      onlyWhenClean: ${clean}\n`;
  const hangUp = (file: string): Record<string, unknown> => {
    const parsed = parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
    const automation = parsed['automation'] as Record<string, Record<string, unknown>>;
    return automation['safety']!['hangUp'] as Record<string, unknown>;
  };
  it('gives the options file the new default, with its sentence', () => {
    fs.writeFileSync(home.options, block(true), 'utf8');
    migrate();
    // The naked hang-up's two keys (todo 118) are another migration's.
    expect(hangUp(home.options)).toMatchObject({ enabled: true, penalties: false });
    expect(hangUp(home.options)).not.toHaveProperty('onlyWhenClean');
    expect(fs.readFileSync(home.options, 'utf8')).toContain('charges for a hang-up');
  });

  it('leaves a character to its realm, unless it had said hang up anyway', () => {
    const copied = profile('festus', block(true));
    const chosen = profile('soul', block(false));
    migrate();
    expect(hangUp(copied)).toMatchObject({ enabled: true });
    expect(hangUp(copied)).not.toHaveProperty('penalties');
    expect(hangUp(copied)).not.toHaveProperty('onlyWhenClean');
    expect(hangUp(chosen)).toMatchObject({ enabled: true, penalties: false });
  });

  it('says so, naming the files, and is safe to run again', () => {
    fs.writeFileSync(home.options, block(true), 'utf8');
    migrate();
    expect(notesOf(said, 'notices.migration.hangPenalties.one')).toHaveLength(1);
    expect(said.join(' ')).toContain(home.options);
    const after = fs.readFileSync(home.options, 'utf8');
    migrate();
    expect(fs.readFileSync(home.options, 'utf8')).toBe(after);
    expect(
      notesOf(said, 'notices.migration.hangPenalties.one', 'notices.migration.hangPenalties.many')
    ).toEqual([]);
  });
});

/*
 * The old alert surface becomes rows, 2026-09-12 (todo 02).
 *
 * The severity floor, the per-channel mute list, the find watch and the
 * per-happening desktop mute went; every question they answered is a row. What
 * a player stated is carried over rather than discarded, and the one that
 * cannot be — the floor, which hid by *level* — is removed and said out loud.
 */
describe('the old alert settings becoming rows', () => {
  beforeEach(() => {
    fs.mkdirSync(home.globalDir, { recursive: true });
  });

  const alertsIn = (text: string): Record<string, unknown> =>
    ((parse(text).ui as Record<string, unknown>)['alerts'] as Record<string, unknown>) ?? {};
  // Without the `mentioned` row `theMentionRowWasShipped` adds, which has its own test.
  const rulesIn = (text: string): Record<string, unknown>[] =>
    ((alertsIn(text)['rules'] as Record<string, unknown>[]) ?? []).filter(
      (rule) => rule['on'] !== 'mentioned'
    );

  it('turns a muted channel into a row that does not alert', () => {
    fs.writeFileSync(home.options, 'ui:\n  alerts:\n    mute: [movement, items]\n', 'utf8');
    migrate();
    const written = fs.readFileSync(home.options, 'utf8');
    expect(alertsIn(written)['mute']).toBeUndefined();
    /*
     * The channel words this step writes are converted to events by
     * `alertRowsBecameEvents` in the same run (todo 03), so what lands on disk
     * is the event each channel was carried to. Asserted here rather than in
     * the other step's tests because this is the file the pair produces.
     */
    expect(rulesIn(written)).toEqual([
      expect.objectContaining({ on: 'arrived', alert: false }),
      expect.objectContaining({ on: 'item-found', alert: false })
    ]);
  });

  it('turns a watched word into an item row and a cash figure into a cash row', () => {
    fs.writeFileSync(
      home.options,
      'ui:\n  alerts:\n    finds:\n      items: [ring]\n      cashOverCopper: 5000\n',
      'utf8'
    );
    migrate();
    const written = fs.readFileSync(home.options, 'utf8');
    expect(alertsIn(written)['finds']).toBeUndefined();
    expect(rulesIn(written)).toEqual([
      expect.objectContaining({ on: 'item-found', name: 'ring', notify: true }),
      expect.objectContaining({ on: 'cash-found', value: 5000, notify: true })
    ]);
  });

  /*
   * *Do not interrupt me outside the window* is not *do not tell me*, so a
   * muted happening becomes a row that still shows and does not notify. Turning
   * it into silence would be the migration deciding something nobody said.
   */
  it('turns a muted happening into a row that shows but does not notify', () => {
    fs.writeFileSync(
      home.options,
      'ui:\n  alerts:\n    desktop:\n      enabled: true\n      mute: [arrived]\n',
      'utf8'
    );
    migrate();
    const written = fs.readFileSync(home.options, 'utf8');
    expect(
      ((alertsIn(written)['desktop'] as Record<string, unknown>) ?? {})['mute']
    ).toBeUndefined();
    expect(rulesIn(written)).toEqual([
      expect.objectContaining({ on: 'arrived', alert: true, notify: false })
    ]);
  });

  /*
   * The floor hid by *level*, and a level is a property of the line rather than
   * of a channel, so no set of rows says what it said and none is invented. It
   * goes, and the player is told by name.
   */
  it('removes the floor and says so rather than inventing rows for it', () => {
    fs.writeFileSync(home.options, 'ui:\n  alerts:\n    minimum: critical\n', 'utf8');
    migrate();
    const written = fs.readFileSync(home.options, 'utf8');
    expect(alertsIn(written)['minimum']).toBeUndefined();
    // No rows are invented *for the floor*; the shipped ones arrive from
    // `statedTheAlertRules`, which runs after this and is tested on its own.
    expect(alertsIn(written)['rules']).toEqual(DEFAULT_CONFIG.ui.alerts.rules);
    expect(notesOf(said, 'notices.migration.alertFloorDropped')).toHaveLength(1);
    expect(said.join(' ')).toContain(home.options);
  });

  /* Their own rows were always the more specific statement, so these go after. */
  it('appends after the rows the player already wrote', () => {
    fs.writeFileSync(
      home.options,
      'ui:\n  alerts:\n    rules:\n      - on: health\n        value: 30\n    mute: [items]\n',
      'utf8'
    );
    migrate();
    const rows = rulesIn(fs.readFileSync(home.options, 'utf8'));
    expect(rows.map((row) => row['on'])).toEqual(['health', 'item-found']);
  });

  it('leaves a converted file alone on a second run', () => {
    fs.writeFileSync(home.options, 'ui:\n  alerts:\n    mute: [movement]\n', 'utf8');
    migrate();
    const once = fs.readFileSync(home.options, 'utf8');
    migrate();
    expect(fs.readFileSync(home.options, 'utf8')).toBe(once);
  });

  it('does nothing to a file with no alerts block to reach into', () => {
    fs.writeFileSync(home.options, 'ui:\n  showHud: true\n', 'utf8');
    migrate();
    expect(fs.readFileSync(home.options, 'utf8')).not.toContain('alerts');
  });
});

/*
 * The two desktop-notification switches become the rows' own, 2026-09-13.
 *
 * `ui.alerts.desktop` was `enabled` and `whileFocused`, and both are questions
 * a row already answers -- `notify`, and its own `whileFocused`. What the
 * player stated is carried onto the rows rather than dropped, which is the two
 * directions these hold.
 */
describe('the desktop switches becoming the rows\u2019 own', () => {
  beforeEach(() => {
    fs.mkdirSync(home.globalDir, { recursive: true });
  });

  const alertsIn = (text: string): Record<string, unknown> =>
    ((parse(text).ui as Record<string, unknown>)['alerts'] as Record<string, unknown>) ?? {};
  // The rows the file stated; the `mentioned` row added beside them is asserted on its own.
  const rulesIn = (text: string): Record<string, unknown>[] =>
    ((alertsIn(text)['rules'] as Record<string, unknown>[]) ?? []).filter(
      (rule) => rule['on'] !== 'mentioned'
    );
  const mentionedIn = (text: string): Record<string, unknown> | undefined =>
    (alertsIn(text)['rules'] as Record<string, unknown>[]).find(
      (rule) => rule['on'] === 'mentioned'
    );

  /* The shipped answer says nothing new: the rows are left exactly as written. */
  it('removes the block and leaves the rows alone where it said the default', () => {
    fs.writeFileSync(
      home.options,
      'ui:\n  alerts:\n    rules:\n      - on: health\n        notify: true\n' +
        '    desktop:\n      enabled: true\n      whileFocused: false\n',
      'utf8'
    );
    migrate();
    const written = fs.readFileSync(home.options, 'utf8');
    expect(alertsIn(written)['desktop']).toBeUndefined();
    /*
     * The row is untouched, `whileFocused` included: the file never stated it,
     * and writing it here would put the migration's opinion into a list the
     * player owns. `normalizeAlertRules` reads an absent one as off.
     */
    expect(rulesIn(written)).toEqual([expect.objectContaining({ on: 'health', notify: true })]);
    expect(rulesIn(written)[0]!['whileFocused']).toBeUndefined();
    expect(notesOf(said, 'notices.migration.desktopSwitchesBecameRows')).toHaveLength(1);
  });

  /*
   * `enabled: false` outranked every row, so the same silence is kept -- said
   * where it can now be undone one row at a time, and said out loud because
   * notifications going quiet is a thing somebody may want to put back.
   */
  it('turns every row\u2019s notify off where notifications were switched off', () => {
    fs.writeFileSync(
      home.options,
      'ui:\n  alerts:\n    rules:\n      - on: health\n        notify: true\n' +
        '        whileFocused: true\n      - on: arrived\n        notify: true\n' +
        '    desktop:\n      enabled: false\n',
      'utf8'
    );
    migrate();
    const written = fs.readFileSync(home.options, 'utf8');
    expect(rulesIn(written)).toEqual([
      expect.objectContaining({ on: 'health', notify: false, whileFocused: false }),
      expect.objectContaining({ on: 'arrived', notify: false })
    ]);
    // The row added in the same run is silenced with the rest.
    expect(mentionedIn(written)).toMatchObject({ notify: false, whileFocused: false });
    expect(notesOf(said, 'notices.migration.desktopSwitchesSilenced')).toHaveLength(1);
  });

  /* `whileFocused: true` meant it for everything raised, so every notifying
     row gains it -- and a row that does not notify does not, because there it
     would mean nothing. */
  it('carries a standing while-focused onto the rows that notify, and only those', () => {
    fs.writeFileSync(
      home.options,
      'ui:\n  alerts:\n    rules:\n      - on: health\n        notify: true\n' +
        '      - on: arrived\n        notify: false\n' +
        '    desktop:\n      enabled: true\n      whileFocused: true\n',
      'utf8'
    );
    migrate();
    const rows = rulesIn(fs.readFileSync(home.options, 'utf8'));
    expect(rows).toEqual([
      expect.objectContaining({ on: 'health', notify: true, whileFocused: true }),
      expect.objectContaining({ on: 'arrived', notify: false })
    ]);
    // Not written where it would mean nothing, rather than written as false.
    expect(rows[1]!['whileFocused']).toBeUndefined();
  });

  it('leaves a converted file alone on a second run', () => {
    fs.writeFileSync(
      home.options,
      'ui:\n  alerts:\n    rules:\n      - on: health\n        notify: true\n' +
        '    desktop:\n      whileFocused: true\n',
      'utf8'
    );
    migrate();
    const once = fs.readFileSync(home.options, 'utf8');
    migrate();
    expect(fs.readFileSync(home.options, 'utf8')).toBe(once);
  });

  /* A character's own file carries its own rows, so it is walked too. */
  it('reaches a character\u2019s own file', () => {
    const profile = home.profile('thorn');
    fs.mkdirSync(path.dirname(profile.file), { recursive: true });
    fs.writeFileSync(
      profile.file,
      'name: Thorn\nserver: local\nui:\n  alerts:\n    rules:\n      - on: health\n' +
        '        notify: true\n    desktop:\n      enabled: false\n',
      'utf8'
    );
    migrate();
    const written = fs.readFileSync(profile.file, 'utf8');
    expect(alertsIn(written)['desktop']).toBeUndefined();
    expect(rulesIn(written)).toEqual([expect.objectContaining({ on: 'health', notify: false })]);
  });
});

describe('the console keeping its own ground', () => {
  beforeEach(() => {
    fs.mkdirSync(home.globalDir, { recursive: true });
  });

  it('is stated with all three of its keys, and on', () => {
    fs.writeFileSync(home.options, 'ui:\n  showHud: true\n  showLogo: true\n', 'utf8');
    migrate();
    const ui = parse(fs.readFileSync(home.options, 'utf8')).ui as Record<string, unknown>;
    expect(ui['console']).toEqual({ palette: 'theme', keepDark: true, darkTheme: 'dark' });
  });

  it("brings the template's own paragraph rather than a copy of it", () => {
    fs.writeFileSync(home.options, 'ui:\n  showLogo: true\n', 'utf8');
    migrate(true);
    expect(fs.readFileSync(home.options, 'utf8')).toMatch(/ANSI art drawn against black/);
  });

  it('leaves a file that already answered it alone, twice over', () => {
    fs.writeFileSync(
      home.options,
      'ui:\n  showLogo: true\n  console:\n    keepDark: false\n    darkTheme: nord\n',
      'utf8'
    );
    migrate();
    migrate();
    const ui = parse(fs.readFileSync(home.options, 'utf8')).ui as Record<string, unknown>;
    // The palette is added — the block predates it — and the two keys the file
    // did answer are left exactly as they were.
    expect(ui['console']).toEqual({ palette: 'theme', keepDark: false, darkTheme: 'nord' });
  });

  // The console block written before 2026-09-08 has two keys, not three, and a
  // setting absent from the file is one nobody reading the file can find.
  it('adds the palette to a console block that predates it, at its head', () => {
    fs.writeFileSync(
      home.options,
      'ui:\n  showLogo: true\n  console:\n    keepDark: false\n    darkTheme: nord\n',
      'utf8'
    );
    migrate();
    const text = fs.readFileSync(home.options, 'utf8');
    expect(text).toMatch(/console:\n(?:\s*#[^\n]*\n)*\s*palette: theme\n/);
    const before = text;
    migrate();
    expect(fs.readFileSync(home.options, 'utf8')).toBe(before);
  });

  it('leaves a palette the file already named alone', () => {
    fs.writeFileSync(
      home.options,
      'ui:\n  showLogo: true\n  console:\n    palette: neon-night\n    keepDark: true\n',
      'utf8'
    );
    migrate();
    const ui = parse(fs.readFileSync(home.options, 'utf8')).ui as Record<string, unknown>;
    expect((ui['console'] as Record<string, unknown>)['palette']).toBe('neon-night');
  });

  it('does nothing to a file with no ui block to reach into', () => {
    fs.writeFileSync(home.options, 'automation:\n  enabled: true\n', 'utf8');
    migrate();
    expect(fs.readFileSync(home.options, 'utf8')).not.toContain('console');
  });
});

describe('owning the status line', () => {
  beforeEach(() => {
    fs.mkdirSync(home.globalDir, { recursive: true });
  });

  it('is stated after onPartyChange, off, and the designed line beside the ui block', () => {
    fs.writeFileSync(
      home.options,
      'ui:\n  showLogo: true\n' +
        'automation:\n  enabled: true\n  onPartyChange: party\n  idle:\n    enabled: true\n',
      'utf8'
    );
    migrate();
    const file = parse(fs.readFileSync(home.options, 'utf8')) as Record<string, unknown>;
    const automation = file['automation'] as Record<string, unknown>;
    const ui = file['ui'] as Record<string, unknown>;
    expect(automation['statline']).toEqual({ control: false });
    expect(ui['rewrites']).toEqual(DEFAULT_CONFIG.ui.rewrites);
    // Where the template puts it; the other blocks the migrations add come after.
    const keys = Object.keys(automation);
    expect(keys.indexOf('statline')).toBe(keys.indexOf('onPartyChange') + 1);
    expect(keys.indexOf('idle')).toBe(keys.indexOf('statline') + 1);
    expect(notesOf(said, 'notices.migration.statusLineStated')).toHaveLength(1);
  });

  it("brings the template's own paragraph rather than a copy of it", () => {
    fs.writeFileSync(home.options, 'automation:\n  enabled: true\n', 'utf8');
    migrate(true);
    expect(fs.readFileSync(home.options, 'utf8')).toMatch(/set statline full custom/);
  });

  it('moves a designed line the player already had into the rewrites list, with the shipped designs beside it', () => {
    const layout = '{room} HP {hp}/{hpMax}> ';
    fs.writeFileSync(
      home.options,
      'ui:\n  showLogo: true\n  # my line\n  statline:\n    enabled: true\n    layout: "' +
        layout +
        '"\n    bands:\n      hp: []\n      mana: []\n  alerts:\n    minimum: info\n',
      'utf8'
    );
    fs.mkdirSync(path.dirname(home.profile('soul').file), { recursive: true });
    fs.writeFileSync(
      home.profile('soul').file,
      'name: Soul\nserver: Bearfather\nui:\n  statline:\n    enabled: true\n    layout: "' +
        layout +
        '"\n',
      'utf8'
    );
    migrate(true);
    for (const file of [home.options, home.profile('soul').file]) {
      const ui = (parse(fs.readFileSync(file, 'utf8')) as { ui: Record<string, unknown> }).ui;
      expect(ui['statline']).toBeUndefined();
      const rewrites = ui['rewrites'] as { bands: unknown; designs: Record<string, unknown>[] };
      expect(rewrites.designs[0]).toEqual({
        name: 'Statline',
        entity: 'statline',
        enabled: true,
        template: layout
      });
      expect(rewrites.designs.slice(1)).toEqual(DEFAULT_CONFIG.ui.rewrites.designs.slice(1));
    }
    // The player's own bands, empty, over the shipped ones; a file that
    // stated none takes the shipped ones.
    const options = parse(fs.readFileSync(home.options, 'utf8')) as {
      ui: { rewrites: { bands: unknown } };
    };
    expect(options.ui.rewrites.bands).toEqual({ hp: [], mana: [] });
    const soul = parse(fs.readFileSync(home.profile('soul').file, 'utf8')) as {
      ui: { rewrites: { bands: unknown } };
    };
    expect(soul.ui.rewrites.bands).toEqual(DEFAULT_CONFIG.ui.rewrites.bands);
    // Where the block was, with the player's own paragraph; the neighbours untouched.
    const text = fs.readFileSync(home.options, 'utf8');
    const keys = Object.keys(parse(text).ui as Record<string, unknown>);
    expect(keys).not.toContain('statline');
    expect(keys.indexOf('rewrites')).toBeGreaterThan(keys.indexOf('showLogo'));
    expect(keys.indexOf('rewrites')).toBeLessThan(keys.indexOf('alerts'));
    expect(text).toMatch(/# my line\n  rewrites:/);
    expect(fs.readFileSync(home.profile('soul').file, 'utf8')).toMatch(
      /A template is text with tags/
    );
    expect(notesOf(said, 'notices.migration.rewritesGathered')).toHaveLength(2);
    // Twice over: a file already gathered is left alone.
    said = [];
    migrate(true);
    expect(notesOf(said, 'notices.migration.rewritesGathered')).toEqual([]);
  });

  /*
   * The notice once had `{action}` in its copy, which `t` reads as a
   * placeholder nobody gave a value for and reports as a copy defect. Checked
   * on the copy itself, since `t` reports each problem only once per run.
   */
  it('names the moved tag in its notice, with every placeholder given', () => {
    fs.writeFileSync(
      home.options,
      "ui:\n  rewrites:\n    designs:\n      - name: Mine\n        entity: inventory\n        enabled: true\n        template: '{for items}{action} {item}{/for}'\n",
      'utf8'
    );
    migrate();
    const [notice] = notesOf(said, 'notices.migration.actionsFamilied');
    expect(notice).toContain('"{action}"');
    expect(notice).toContain('"{action.toggleEquip}"');
    const placeholders = templateParts(t('notices.migration.actionsFamilied')).filter(
      (_, index) => index % 2 === 1
    );
    expect(new Set(placeholders)).toEqual(new Set(['file', 'old', 'new']));
  });

  it('folds a block keyed by kind into the list of designs, one template each', () => {
    const older = [
      'ui:',
      '  showLogo: true',
      '  rewrites:',
      '    statline:',
      '      enabled: true',
      '      layout: "HP {hp}> "',
      '      bands:',
      '        hp:',
      '          - { atLeast: 0.5, colour: green }',
      '        mana: []',
      '    inventory:',
      '      enabled: true',
      '      style: table',
      '      header: false',
      '      lines:',
      '        row: "{action} {item} {weight}"',
      '        keys: "Keys: {keys}"',
      '        wealth: ""',
      '        load: "Load: {encumbrance}"',
      '    who:',
      '      enabled: false',
      '      style: lines',
      '      header: true',
      '      lines:',
      '        head: "{count} here"',
      '        row: "{name}"',
      '    experience:',
      '      enabled: true',
      '      style: lines',
      '      header: false',
      '      lines:',
      '        line: "+{gained}"',
      '  alerts:',
      '    minimum: info',
      ''
    ].join('\n');
    fs.writeFileSync(home.options, older, 'utf8');
    fs.mkdirSync(path.dirname(home.profile('soul').file), { recursive: true });
    fs.writeFileSync(home.profile('soul').file, `name: Soul\nserver: Bearfather\n${older}`, 'utf8');
    migrate(true);
    for (const file of [home.options, home.profile('soul').file]) {
      const ui = (parse(fs.readFileSync(file, 'utf8')) as { ui: Record<string, unknown> }).ui;
      const rewrites = ui['rewrites'] as { bands: unknown; designs: Record<string, unknown>[] };
      expect(rewrites.bands).toEqual({ hp: [{ atLeast: 0.5, colour: 'green' }], mana: [] });
      expect(rewrites.designs.map((design) => [design['entity'], design['enabled']])).toEqual([
        ['statline', true],
        ['inventory', true],
        ['who', false],
        ['shop', false],
        ['party', false],
        ['experience', true],
        ['room', false],
        ['floor', false]
      ]);
      expect(rewrites.designs[0]?.['template']).toBe('HP {hp}> ');
      expect(rewrites.designs[1]?.['template']).toBe(
        [
          '{table}',
          '{for items}',
          // The two passes compose: the fold writes the older block's own
          // template, and `theActionsBecameAFamily` then moves the one tag
          // whose meaning changed (todo 14). A bare row field is untouched,
          // because `{for items}` still binds the row's figures bare.
          '{action.toggleEquip} {item} {weight}',
          '{/for}',
          '{/table}',
          'Keys: {keys|or:none}',
          'Load: {encumbrance}'
        ].join('\n')
      );
      expect(rewrites.designs[2]?.['template']).toBe(
        ['{count} here', '{for players}', '{name}', '{/for}'].join('\n')
      );
      expect(rewrites.designs[3]).toEqual(DEFAULT_CONFIG.ui.rewrites.designs[3]);
      expect(rewrites.designs[5]?.['template']).toBe('+{gained}');
    }
    const text = fs.readFileSync(home.options, 'utf8');
    const keys = Object.keys(parse(text).ui as Record<string, unknown>);
    expect(keys.indexOf('rewrites')).toBeGreaterThan(keys.indexOf('showLogo'));
    expect(keys.indexOf('rewrites')).toBeLessThan(keys.indexOf('alerts'));
    expect(text).toMatch(/A template is text with tags/);
    expect(notesOf(said, 'notices.migration.rewritesListed')).toHaveLength(2);
    said = [];
    migrate(true);
    expect(notesOf(said, 'notices.migration.rewritesListed')).toEqual([]);
  });

  it('adds the exits and floor designs, off, to a list of designs without them, and only once', () => {
    const designs = (file: string): Record<string, unknown>[] =>
      (parse(fs.readFileSync(file, 'utf8')) as { ui: { rewrites: { designs: [] } } }).ui.rewrites
        .designs;
    const withoutExits = [
      'ui:',
      '  rewrites:',
      '    designs:',
      '      - name: Mine',
      '        entity: inventory',
      '        enabled: true',
      "        template: '{item}'",
      ''
    ].join('\n');
    fs.writeFileSync(home.options, withoutExits, 'utf8');
    migrate();
    expect(designs(home.options).map((design) => design['entity'])).toEqual([
      'inventory',
      'room',
      'floor'
    ]);
    for (const [at, entity] of [
      [1, 'room'],
      [2, 'floor']
    ] as const) {
      expect(designs(home.options)[at]).toEqual(
        DEFAULT_CONFIG.ui.rewrites.designs.find((design) => design.entity === entity)
      );
    }
    expect(notesOf(said, 'notices.migration.exitsDesigned')).toHaveLength(1);
    expect(notesOf(said, 'notices.migration.floorDesigned')).toHaveLength(1);
    said = [];
    migrate();
    expect(designs(home.options)).toHaveLength(3);
    expect(notesOf(said, 'notices.migration.exitsDesigned')).toEqual([]);
    expect(notesOf(said, 'notices.migration.floorDesigned')).toEqual([]);
  });

  it('adds the mentioned row to a stated alert list without one, and only once', () => {
    const rules = (): Record<string, unknown>[] =>
      (parse(fs.readFileSync(home.options, 'utf8')) as { ui: { alerts: { rules: [] } } }).ui.alerts
        .rules;
    const row = (on: string, enabled: boolean): string[] => [
      `      - on: ${on}`,
      `        enabled: ${enabled}`,
      '        quietSeconds: 30'
    ];
    const stated = (rows: string[]): string =>
      ['ui:', '  alerts:', '    rules:', ...rows, ''].join('\n');
    fs.writeFileSync(home.options, stated(row('died', true)), 'utf8');
    migrate();
    expect(rules().map((rule) => rule['on'])).toEqual(['died', 'mentioned']);
    expect(rules()[1]).toEqual(
      DEFAULT_CONFIG.ui.alerts.rules.find((rule) => rule.on === 'mentioned')
    );
    expect(notesOf(said, 'notices.migration.mentionRowAdded')).toHaveLength(1);
    said = [];
    migrate();
    expect(rules()).toHaveLength(2);
    expect(notesOf(said, 'notices.migration.mentionRowAdded')).toEqual([]);
    // A row the player turned off is theirs: it is not added beside.
    fs.writeFileSync(home.options, stated(row('mentioned', false)), 'utf8');
    migrate();
    expect(rules().map((rule) => rule['enabled'])).toEqual([false]);
    expect(notesOf(said, 'notices.migration.mentionRowAdded')).toEqual([]);
  });

  it('takes the unplaced-room mark out of every exits design, and only once', () => {
    const designs = (file: string): Record<string, unknown>[] =>
      (parse(fs.readFileSync(file, 'utf8')) as { ui: { rewrites: { designs: [] } } }).ui.rewrites
        .designs;
    const marked = [
      'ui:',
      '  rewrites:',
      '    designs:',
      '      - name: Hidden exits',
      '        entity: room',
      '        enabled: true',
      "        template: '{green}Obvious exits: {room.exitsWithHidden}{/green}{if not room.known} ?{/if}'",
      '      - name: Mine',
      '        entity: room',
      '        enabled: false',
      "        template: '{room.exits}'",
      ''
    ].join('\n');
    fs.writeFileSync(home.options, marked, 'utf8');
    migrate();
    const shipped = DEFAULT_CONFIG.ui.rewrites.designs.find((design) => design.entity === 'room');
    expect(designs(home.options)[0]).toEqual({ ...shipped, enabled: true });
    expect(designs(home.options)[1]?.['template']).toBe('{room.exits}');
    expect(notesOf(said, 'notices.migration.unplacedExitsUnmarked')).toHaveLength(1);
    said = [];
    migrate();
    expect(notesOf(said, 'notices.migration.unplacedExitsUnmarked')).toEqual([]);
  });

  it('gives the shipped shop design the strike, and leaves a written one alone', () => {
    const designs = (file: string): Record<string, unknown>[] =>
      (parse(fs.readFileSync(file, 'utf8')) as { ui: { rewrites: { designs: [] } } }).ui.rewrites
        .designs;
    const shipped = DEFAULT_CONFIG.ui.rewrites.designs.find((design) => design.entity === 'shop');
    const before = [
      'ui:',
      '  rewrites:',
      '    designs:',
      '      - name: Shop shelf',
      '        entity: shop',
      '        enabled: true',
      '        template: |',
      '          {table header}',
      '          {for item in items}',
      '          {bold}{item}{/bold}  {dim}x{item.quantity}{/dim}  {item.priceLong}  {item.afford}  {item.usable}  {item.icon}',
      '          {/for}',
      '          {/table}',
      '      - name: Mine',
      '        entity: shop',
      '        enabled: false',
      "        template: '{item} {item.afford}'",
      ''
    ].join('\n');
    fs.writeFileSync(home.options, before, 'utf8');
    migrate();
    expect(String(designs(home.options)[0]?.['template']).trimEnd()).toBe(shipped?.template);
    expect(designs(home.options)[0]?.['enabled']).toBe(true);
    expect(designs(home.options)[1]?.['template']).toBe('{item} {item.afford}');
    expect(notesOf(said, 'notices.migration.shelfStrikesLearned')).toHaveLength(1);
    said = [];
    migrate();
    expect(notesOf(said, 'notices.migration.shelfStrikesLearned')).toEqual([]);
  });

  it("gives the shipped designs the game's words, and leaves a chosen name alone", () => {
    const names = (): unknown[] =>
      (
        parse(fs.readFileSync(home.options, 'utf8')) as {
          ui: { rewrites: { designs: Record<string, unknown>[] } };
        }
      ).ui.rewrites.designs.map((design) => design['name']);
    const before = [
      'ui:',
      '  rewrites:',
      '    designs:',
      ...[
        ['Status line', 'statline'],
        ['Pack', 'inventory'],
        ['Roster', 'who'],
        ['Shop shelf', 'shop'],
        ['Pack', 'shop'],
        ['My pack', 'inventory']
      ].flatMap(([name, entity]) => [
        `      - name: ${name}`,
        `        entity: ${entity}`,
        '        enabled: false',
        "        template: '{hp}'"
      ]),
      ''
    ].join('\n');
    fs.writeFileSync(home.options, before, 'utf8');
    migrate();
    // The two after these are added by the steps that ship the exits and floor designs.
    expect(names().slice(0, 6)).toEqual([
      'Statline',
      'Inventory',
      'Who list',
      'Shop list',
      'Pack',
      'My pack'
    ]);
    expect(notesOf(said, 'notices.migration.designsRenamed')).toHaveLength(1);
    said = [];
    migrate();
    expect(notesOf(said, 'notices.migration.designsRenamed')).toEqual([]);
  });

  it('states the fallback its own cast limit where a file had a fallback and a limit', () => {
    const festus = home.profile('festus').file;
    fs.mkdirSync(path.dirname(festus), { recursive: true });
    fs.writeFileSync(
      festus,
      'name: Festus\nautomation:\n  spells:\n    attack: lbol\n    attackFallback: mmis\n    attackCasts: 2\n'
    );
    fs.writeFileSync(home.options, 'automation:\n  spells:\n    attackCasts: 2\n', 'utf8');
    migrate();
    const spellsOf = (file: string): Record<string, unknown> | undefined =>
      (
        parse(fs.readFileSync(file, 'utf8')) as {
          automation?: { spells?: Record<string, unknown> };
        }
      ).automation?.spells;
    expect(spellsOf(festus)?.['fallbackCasts']).toBe(2);
    // No fallback stated: nothing to state it for.
    expect(spellsOf(home.options)?.['fallbackCasts']).toBeUndefined();
    expect(notesOf(said, 'notices.migration.fallbackCastsStated')).toHaveLength(1);
    said = [];
    migrate();
    expect(notesOf(said, 'notices.migration.fallbackCastsStated')).toEqual([]);
  });

  it('takes the shared spot worth out of every file, and its clock out of the tuning', () => {
    fs.writeFileSync(
      home.options,
      'automation:\n  hunting:\n    moveMargin: 0.4\n    contestedShare: 0.5\n',
      'utf8'
    );
    const festus = home.profile('festus').file;
    fs.mkdirSync(path.dirname(festus), { recursive: true });
    fs.writeFileSync(festus, 'name: Festus\nautomation:\n  hunting:\n    contestedShare: 0.3\n');
    fs.writeFileSync(
      home.internal,
      'tuning:\n  hunting:\n    contestedShare: 0.5\n    contestedForgetMs: 1800000\n'
    );
    migrate();
    expect(fs.readFileSync(home.internal, 'utf8')).not.toContain('contested');
    const huntingOf = (file: string): Record<string, unknown> | undefined =>
      (
        parse(fs.readFileSync(file, 'utf8')) as {
          automation?: { hunting?: Record<string, unknown> };
        }
      ).automation?.hunting;
    expect(huntingOf(home.options)?.['contestedShare']).toBeUndefined();
    expect(huntingOf(home.options)?.['moveMargin']).toBe(0.4);
    expect(huntingOf(festus)?.['contestedShare']).toBeUndefined();
    expect(notesOf(said, 'notices.migration.sharedSpotWorthWent')).toHaveLength(2);
    said = [];
    migrate();
    expect(notesOf(said, 'notices.migration.sharedSpotWorthWent')).toEqual([]);
  });

  it('takes the room cost limit out of every file with its paragraph, and says so once', () => {
    fs.writeFileSync(
      home.options,
      [
        'automation:',
        '  hunting:',
        '    # Mine: move sooner.',
        '    moveMargin: 0.4',
        '    # A room whose one visit takes more than this share of the health bar is',
        '    # left out: its rate is mostly resting.',
        '    maxDamageShare: 0.5',
        '    # Kept beneath it.',
        '    trivialLevelMargin: 0.05',
        ''
      ].join('\n'),
      'utf8'
    );
    const festus = home.profile('festus').file;
    fs.mkdirSync(path.dirname(festus), { recursive: true });
    fs.writeFileSync(festus, 'name: Festus\nautomation:\n  hunting:\n    maxDamageShare: 0.3\n');
    fs.writeFileSync(home.internal, 'tuning:\n  hunting:\n    maxDamageShare: 0.6\n');
    migrate();
    const options = fs.readFileSync(home.options, 'utf8');
    expect(options).not.toContain('maxDamageShare');
    expect(options).not.toContain('mostly resting');
    expect(options).toContain('# Mine: move sooner.');
    expect(options).toContain('# Kept beneath it.');
    const hunting = (parse(options) as { automation: { hunting: Record<string, unknown> } })
      .automation.hunting;
    expect(hunting).toMatchObject({ moveMargin: 0.4, trivialLevelMargin: 0.05 });
    // The character stated nothing else, so its emptied block goes too.
    expect(fs.readFileSync(festus, 'utf8')).not.toContain('maxDamageShare');
    expect(fs.readFileSync(home.internal, 'utf8')).not.toContain('maxDamageShare');
    expect(notesOf(said, 'notices.migration.roomCostLimitWent')).toHaveLength(2);
    said = [];
    migrate();
    expect(notesOf(said, 'notices.migration.roomCostLimitWent')).toEqual([]);
    expect(fs.readFileSync(home.options, 'utf8')).not.toContain('maxDamageShare');
  });

  it('leaves a file that already answered it alone, twice over', () => {
    fs.writeFileSync(home.options, 'automation:\n  statline:\n    control: true\n', 'utf8');
    migrate();
    migrate();
    const automation = parse(fs.readFileSync(home.options, 'utf8')).automation as Record<
      string,
      unknown
    >;
    expect(automation['statline']).toEqual({ control: true });
  });

  const quietList = (): string[] =>
    (
      parse(fs.readFileSync(home.internal, 'utf8')) as {
        terminal: { quiet: { commands: string[] } };
      }
    ).terminal.quiet.commands;

  it('quiets pro and set on the list the client shipped, and on no other', () => {
    fs.mkdirSync(path.dirname(home.internal), { recursive: true });
    fs.writeFileSync(
      home.internal,
      'terminal:\n  quiet:\n    enabled: true\n    commands:\n      - rm\n      - look\n',
      'utf8'
    );
    migrate();
    expect(quietList()).toEqual(['rm', 'look', 'pro', 'set']);
    expect(notesOf(said, 'notices.migration.statusLineAsksQuieted')).toHaveLength(1);
    // Once: the list is no longer the shipped one, so it is theirs now.
    migrate();
    expect(quietList()).toEqual(['rm', 'look', 'pro', 'set']);

    fs.writeFileSync(
      home.internal,
      'terminal:\n  quiet:\n    enabled: true\n    commands:\n      - rm\n',
      'utf8'
    );
    migrate();
    expect(quietList()).toEqual(['rm']);
  });
});

/**
 * `combat.minHealth` had to go with the setting itself.
 *
 * There is no health floor on *opening* a fight any more: the goal of the game
 * is survival, and a character that will not swing at what is swinging at it
 * is not safer for the refusal (todo 13). Nothing on disk changes behaviour by
 * this — the key shipped at 0, which was already off — but a file naming a
 * setting the client no longer reads is a value somebody edits and then waits
 * to see work.
 */
/**
 * `automation.health.potions` — the *use this when that* list (todo 19).
 *
 * Written only where the block already carries a potion section: a `health:`
 * that states a threshold and nothing about potions belongs to somebody who
 * has never asked for them, and adding an empty key to it would be a key for
 * the sake of a key.
 */
/**
 * `ui.alerts.rules` — the player's own alert rows (todo 29).
 *
 * At the head of the block, because that is the order the client asks in: a
 * row decides before `minimum` and `mute` are consulted.
 */
describe('the alert rules', () => {
  beforeEach(() => {
    fs.mkdirSync(home.globalDir, { recursive: true });
  });

  const alertsIn = (): Record<string, unknown> =>
    ((parse(fs.readFileSync(home.options, 'utf8')).ui as Record<string, unknown> | undefined)?.[
      'alerts'
    ] ?? {}) as Record<string, unknown>;

  it('is written into a file that states alerts and predates it', () => {
    fs.writeFileSync(home.options, 'ui:\n  alerts:\n    minimum: warning\n', 'utf8');
    migrate();
    const alerts = alertsIn();
    // The rows a fresh client ships, not an empty list -- see below.
    expect(alerts['rules']).toEqual(DEFAULT_CONFIG.ui.alerts.rules);
    // First in the block, because that is the order the client asks in — other
    // migrations legitimately add to `alerts:` too, so only the head is
    // asserted rather than the whole list of keys.
    expect(Object.keys(alerts)[0]).toBe('rules');
    expect(notesOf(said, 'notices.migration.alertRules.one')).toHaveLength(1);
  });

  /*
   * **The `[]` this very migration wrote for four days is filled in.**
   *
   * It wrote an empty list while the severity floor and the mute list still
   * stood behind the rows, where empty meant *carry on as before*. With those
   * gone (todo 02) empty means *the player deleted every row*, which the
   * normalizer honours — so a file carrying that `[]` would have started with
   * no alerts at all, silently, against a fresh install's four, and its owner
   * would just have lost the floor as well. Nobody deleted anything: the UI to
   * do so arrived in the same change. Found in review.
   */
  it('fills in the empty list an earlier run of itself left behind', () => {
    fs.writeFileSync(home.options, 'ui:\n  alerts:\n    rules: []\n', 'utf8');
    migrate();
    expect(alertsIn()['rules']).toEqual(DEFAULT_CONFIG.ui.alerts.rules);
  });

  /* And a list with anything in it is the player's: only the `mentioned` row joins it. */
  it('leaves a list somebody has written alone', () => {
    fs.writeFileSync(
      home.options,
      'ui:\n  alerts:\n    rules:\n      - on: items\n        alert: false\n',
      'utf8'
    );
    migrate();
    const rules = alertsIn()['rules'] as Record<string, unknown>[];
    // The other shipped rows are not added over a list somebody wrote.
    // The first `on` is the event the `items` channel was carried to (todo 03).
    expect(rules.map((rule) => rule['on'])).toEqual(['item-found', 'mentioned']);
  });

  it('leaves a file with no alerts block alone', () => {
    fs.writeFileSync(home.options, 'ui:\n  showHud: true\n', 'utf8');
    migrate();
    const ui = parse(fs.readFileSync(home.options, 'utf8')).ui as Record<string, unknown>;
    expect(ui['alerts']).toBeUndefined();
  });

  it('is safe to run again', () => {
    fs.writeFileSync(home.options, 'ui:\n  alerts:\n    minimum: warning\n', 'utf8');
    migrate();
    const after = fs.readFileSync(home.options, 'utf8');
    migrate();
    expect(fs.readFileSync(home.options, 'utf8')).toBe(after);
    expect(
      notesOf(said, 'notices.migration.alertRules.one', 'notices.migration.alertRules.many')
    ).toEqual([]);
  });
});

describe('the potion rules', () => {
  beforeEach(() => {
    fs.mkdirSync(home.globalDir, { recursive: true });
  });

  it('is written where the file already states a potion section', () => {
    fs.writeFileSync(
      home.options,
      'automation:\n  health:\n    healingPotionName: healing potion\n',
      'utf8'
    );
    migrate();
    const health = (
      parse(fs.readFileSync(home.options, 'utf8')).automation as Record<string, unknown> | undefined
    )?.['health'] as Record<string, unknown>;
    expect(health['potions']).toEqual([]);
    expect(notesOf(said, 'notices.migration.potionRules.one')).toHaveLength(1);
  });

  it('is left out of a health block that never mentioned potions', () => {
    fs.writeFileSync(home.options, 'automation:\n  health:\n    restBelow: 0.5\n', 'utf8');
    migrate();
    const health = (
      parse(fs.readFileSync(home.options, 'utf8')).automation as Record<string, unknown> | undefined
    )?.['health'] as Record<string, unknown>;
    expect(health['potions']).toBeUndefined();
  });

  it('is safe to run again', () => {
    fs.writeFileSync(
      home.options,
      'automation:\n  health:\n    healingPotionName: healing potion\n',
      'utf8'
    );
    migrate();
    const after = fs.readFileSync(home.options, 'utf8');
    migrate();
    expect(fs.readFileSync(home.options, 'utf8')).toBe(after);
    expect(
      notesOf(said, 'notices.migration.potionRules.one', 'notices.migration.potionRules.many')
    ).toEqual([]);
  });
});

describe('the floor on opening a fight', () => {
  const OPTIONS_WITH = `automation:
  combat:
    # Swing at what the realm says would attack anyway.
    engage: hostile
    minHealth: 0.35
`;

  beforeEach(() => {
    fs.mkdirSync(home.globalDir, { recursive: true });
    fs.writeFileSync(home.options, OPTIONS_WITH, 'utf8');
  });

  it('goes from the options file, leaving the rest of the block', () => {
    migrate();
    const combat = (
      parse(fs.readFileSync(home.options, 'utf8')).automation as Record<string, unknown> | undefined
    )?.['combat'] as Record<string, unknown>;
    expect(combat['minHealth']).toBeUndefined();
    expect(combat['engage']).toBe('hostile');
  });

  /*
   * By key, not by the block going: other migrations legitimately write into
   * `automation.combat` (`statedTheEntityPredicates` and `statedTheHideForOpener`
   * both do), so a character file that held only this key does not come back
   * empty — and asserting that it did would be a tripwire on every future key
   * rather than a claim about this one.
   */
  it('goes from a character that had been given one by hand', () => {
    const scope = home.profile('main');
    fs.mkdirSync(scope.dir, { recursive: true });
    fs.writeFileSync(scope.file, 'automation:\n  combat:\n    minHealth: 0.5\n', 'utf8');
    migrate();
    const combat = (
      parse(fs.readFileSync(scope.file, 'utf8')).automation as Record<string, unknown> | undefined
    )?.['combat'] as Record<string, unknown> | undefined;
    expect(combat?.['minHealth']).toBeUndefined();
  });

  it('keeps the comments, which are the documentation', () => {
    migrate();
    expect(fs.readFileSync(home.options, 'utf8')).toContain(
      '# Swing at what the realm says would attack anyway.'
    );
  });

  it('says so, naming files', () => {
    migrate();
    const said_ = said.join('\n');
    expect(notesOf(said, 'notices.migration.combatFloorDropped.one')).toHaveLength(1);
    expect(said_).toContain(home.options);
  });

  it('is safe to run again', () => {
    migrate();
    const after = fs.readFileSync(home.options, 'utf8');
    migrate();
    expect(fs.readFileSync(home.options, 'utf8')).toBe(after);
    expect(
      notesOf(
        said,
        'notices.migration.combatFloorDropped.one',
        'notices.migration.combatFloorDropped.many'
      )
    ).toEqual([]);
  });
});

/**
 * Auto-combat off is off (the user, 2026-10-02): the two settings that turned
 * it back on leave the user's files.
 */
describe('the settings that turned auto-combat back on', () => {
  const OPTIONS_WITH = `automation:
  movement:
    # Wait out blindness.
    walkWhileBlind: false
    fightOnArrival: true
  combat:
    retaliate: true
    defendAfterRounds: 2
`;

  beforeEach(() => {
    fs.mkdirSync(home.globalDir, { recursive: true });
    fs.writeFileSync(home.options, OPTIONS_WITH, 'utf8');
  });

  it('go from the options file, leaving the rest of each block and its comments', () => {
    migrate();
    const text = fs.readFileSync(home.options, 'utf8');
    const automation = parse(text).automation as Record<string, Record<string, unknown>>;
    expect(automation['movement']?.['fightOnArrival']).toBeUndefined();
    expect(automation['movement']?.['walkWhileBlind']).toBe(false);
    expect(automation['combat']?.['defendAfterRounds']).toBeUndefined();
    expect(automation['combat']?.['retaliate']).toBe(true);
    expect(text).toContain('# Wait out blindness.');
  });

  it('go from a character file, and say so once', () => {
    const scope = home.profile('main');
    fs.mkdirSync(scope.dir, { recursive: true });
    fs.writeFileSync(scope.file, 'automation:\n  combat:\n    defendAfterRounds: 0\n', 'utf8');
    migrate();
    const automation = parse(fs.readFileSync(scope.file, 'utf8')).automation as
      Record<string, Record<string, unknown> | undefined> | undefined;
    expect(automation?.['combat']?.['defendAfterRounds']).toBeUndefined();
    expect(notesOf(said, 'notices.migration.combatOverridesDropped.many')).toHaveLength(1);
    said.length = 0;
    migrate();
    expect(notesOf(said, 'notices.migration.combatOverridesDropped.many')).toHaveLength(0);
  });
});

/*
 * Todo 20261102-1830-01: auto-combat is the session's switch, so
 * `combat.enabled` leaves every file that states it, and nothing else does.
 */
describe('the auto-combat switch leaving the files', () => {
  const combatOf = (file: string): Record<string, unknown> | undefined =>
    (
      parse(fs.readFileSync(file, 'utf8')).automation as
        Record<string, Record<string, unknown> | undefined> | undefined
    )?.['combat'];

  beforeEach(() => {
    fs.mkdirSync(home.globalDir, { recursive: true });
    fs.writeFileSync(
      home.options,
      'automation:\n  combat:\n    # Mine: off until I say.\n    enabled: false\n    # Hit back.\n    retaliate: true\n',
      'utf8'
    );
  });

  it('goes from the options file and a character, keeping the rest and its comments', () => {
    const scope = home.profile('main');
    fs.mkdirSync(scope.dir, { recursive: true });
    fs.writeFileSync(scope.file, 'automation:\n  combat:\n    enabled: true\n', 'utf8');
    migrate();
    expect(combatOf(home.options)?.['enabled']).toBeUndefined();
    expect(combatOf(home.options)?.['retaliate']).toBe(true);
    expect(fs.readFileSync(home.options, 'utf8')).toContain('# Hit back.');
    expect(combatOf(scope.file)?.['enabled']).toBeUndefined();
    expect(fs.existsSync(`${home.options}.bak`)).toBe(true);
    expect(notesOf(said, 'notices.migration.combatSwitchLeft.many')).toHaveLength(1);
    expect(said.join('\n')).toContain(scope.file);
  });

  it('is safe to run again', () => {
    migrate();
    // Positive control: the first run removed it and said so.
    expect(notesOf(said, 'notices.migration.combatSwitchLeft.one')).toHaveLength(1);
    said.length = 0;
    migrate();
    expect(notesOf(said, 'notices.migration.combatSwitchLeft.one')).toHaveLength(0);
    expect(combatOf(home.options)?.['enabled']).toBeUndefined();
  });
});

/**
 * `combat.maxFightCost` had to go with the setting itself.
 *
 * Nothing declines a fight on what it would cost any more (2026-09-21). As
 * with the floor above, nothing on disk changes behaviour — the key shipped at
 * 0, which was already off — and as with the floor above, a file naming a
 * setting nothing reads is a value somebody edits and then waits to see work.
 */
describe('the cap on what a fight may cost', () => {
  const OPTIONS_WITH = `automation:
  combat:
    # Swing at what the realm says would attack anyway.
    engage: hostile
    maxFightCost: 0.3
`;

  beforeEach(() => {
    fs.mkdirSync(home.globalDir, { recursive: true });
    fs.writeFileSync(home.options, OPTIONS_WITH, 'utf8');
  });

  it('goes from the options file, leaving the rest of the block', () => {
    migrate();
    const combat = (
      parse(fs.readFileSync(home.options, 'utf8')).automation as Record<string, unknown> | undefined
    )?.['combat'] as Record<string, unknown>;
    expect(combat['maxFightCost']).toBeUndefined();
    expect(combat['engage']).toBe('hostile');
  });

  it('goes from a character that had been given one by hand', () => {
    const scope = home.profile('main');
    fs.mkdirSync(scope.dir, { recursive: true });
    fs.writeFileSync(scope.file, 'automation:\n  combat:\n    maxFightCost: 0.5\n', 'utf8');
    migrate();
    const combat = (
      parse(fs.readFileSync(scope.file, 'utf8')).automation as Record<string, unknown> | undefined
    )?.['combat'] as Record<string, unknown> | undefined;
    expect(combat?.['maxFightCost']).toBeUndefined();
  });

  it('keeps the comments, which are the documentation', () => {
    migrate();
    expect(fs.readFileSync(home.options, 'utf8')).toContain(
      '# Swing at what the realm says would attack anyway.'
    );
  });

  it('says so, naming files', () => {
    migrate();
    const said_ = said.join('\n');
    expect(notesOf(said, 'notices.migration.fightCostDropped.one')).toHaveLength(1);
    expect(said_).toContain(home.options);
  });

  it('is safe to run again', () => {
    migrate();
    const after = fs.readFileSync(home.options, 'utf8');
    migrate();
    expect(fs.readFileSync(home.options, 'utf8')).toBe(after);
    expect(
      notesOf(
        said,
        'notices.migration.fightCostDropped.one',
        'notices.migration.fightCostDropped.many'
      )
    ).toEqual([]);
  });
});

describe('the diagnostics preference', () => {
  const OPTIONS_WITH = `ui:
  # Show the HUD rail beside the console.
  showHud: true
  showDiagnostics: true
`;

  beforeEach(() => {
    fs.mkdirSync(home.globalDir, { recursive: true });
    fs.writeFileSync(home.options, OPTIONS_WITH, 'utf8');
  });

  it('goes from the options file, leaving the rest of the block', () => {
    migrate();
    /*
     * By key rather than by whole-block equality. The claim is that the one
     * key goes and its neighbours do not — and `ui:` is a block other
     * migrations legitimately add to (`statedTheMark` writes `showLogo` into
     * it), so an exact match here is a tripwire that fires on every future key
     * and says nothing about the diagnostics preference.
     */
    const ui = parse(fs.readFileSync(home.options, 'utf8')).ui as Record<string, unknown>;
    expect(ui['showDiagnostics']).toBeUndefined();
    expect(ui['showHud']).toBe(true);
  });

  it('goes from a character that had been given one by hand', () => {
    const scope = home.profile('main');
    fs.mkdirSync(scope.dir, { recursive: true });
    fs.writeFileSync(scope.file, 'ui:\n  showDiagnostics: true\n', 'utf8');
    migrate();
    // The block held nothing else, so it goes rather than sitting there empty
    // and reading as a setting somebody meant to fill in.
    expect(parse(fs.readFileSync(scope.file, 'utf8')).ui).toBeUndefined();
  });

  it('keeps the comments, which are the documentation', () => {
    migrate();
    expect(fs.readFileSync(home.options, 'utf8')).toContain(
      '# Show the HUD rail beside the console.'
    );
  });

  it('says so, naming files', () => {
    migrate();
    const said_ = said.join('\n');
    expect(notesOf(said, 'notices.migration.diagnosticsPreferenceDropped.one')).toHaveLength(1);
    expect(said_).toContain(home.options);
  });

  it('is safe to run again', () => {
    migrate();
    const after = fs.readFileSync(home.options, 'utf8');
    migrate();
    expect(fs.readFileSync(home.options, 'utf8')).toBe(after);
    expect(
      notesOf(
        said,
        'notices.migration.diagnosticsPreferenceDropped.one',
        'notices.migration.diagnosticsPreferenceDropped.many'
      )
    ).toEqual([]);
  });

  it('leaves a file that never had it alone', () => {
    fs.writeFileSync(home.options, 'ui:\n  showHud: true\n', 'utf8');
    migrate();
    expect(
      notesOf(
        said,
        'notices.migration.diagnosticsPreferenceDropped.one',
        'notices.migration.diagnosticsPreferenceDropped.many'
      )
    ).toEqual([]);
  });

  /*
   * The shipped comment goes too, which is this file's one rewrite of prose.
   * It is the template's own sentence rather than the user's, and left behind
   * it teaches a key the client ignores -- so somebody reads their own file,
   * greps for `showDiagnostics`, finds nothing and concludes a setting has
   * gone missing. `reconcileWithTemplate` cannot reach inside `ui:` to fix it.
   */
  describe('and the shipped sentence that names it', () => {
    const SHIPPED = `ui:
  # Show the Vitals and Room cards once you are in the realm.
  #
  # Separate from showDiagnostics on purpose: the HUD is what you read while
  # playing, and it appears on its own without opening a panel named after
  # something else. Toggle it from the command palette without editing this.
  showHud: true
`;

    it('goes, leaving the half of the paragraph that is still true', () => {
      fs.writeFileSync(home.options, SHIPPED, 'utf8');
      migrate();
      const after = fs.readFileSync(home.options, 'utf8');
      expect(after).not.toContain('showDiagnostics');
      expect(after).toContain('# Toggle it from the command palette without editing this.');
      expect(after).toContain('# Show the Vitals and Room cards once you are in the realm.');
      // `yaml` writes `#` straight onto what follows, so the space matters.
      expect(after).not.toMatch(/#\S/);
    });

    it('goes even once the key itself has already been removed', () => {
      // The two halves ran in separate launches for the one file this shipped
      // against, so the comment sweep cannot depend on the key still being there.
      fs.writeFileSync(home.options, SHIPPED.replace('showHud: true', 'showHud: true'), 'utf8');
      migrate();
      migrate();
      expect(fs.readFileSync(home.options, 'utf8')).not.toContain('showDiagnostics');
    });

    it('leaves a sentence somebody wrote themselves alone', () => {
      const mine = 'ui:\n  # I turned showDiagnostics on to watch the wire.\n  showHud: true\n';
      fs.writeFileSync(home.options, mine, 'utf8');
      migrate();
      expect(fs.readFileSync(home.options, 'utf8')).toContain(
        '# I turned showDiagnostics on to watch the wire.'
      );
    });

    it('is safe to run again', () => {
      fs.writeFileSync(home.options, SHIPPED, 'utf8');
      migrate();
      const after = fs.readFileSync(home.options, 'utf8');
      migrate();
      expect(fs.readFileSync(home.options, 'utf8')).toBe(after);
    });
  });
});

/**
 * The peers switch grew a gate, and a file that had it on must keep meaning
 * what it meant.
 *
 * `enabled: true` used to mean *answer everybody*. With `trust` absent it now
 * means answer nobody, so an unmigrated file would leave a feature somebody
 * turned on silently doing nothing, with the switch still reading as on.
 */
/*
 * `InternalStore` copies its template on first run and never overwrites, which
 * is right — the file is full of the user's own choices. It also means a
 * button added to the shipped row afterwards reaches nobody who has already
 * run the client, which is the pre-v1 rule's own case: a change to a shipped
 * default is a change to what is on disk.
 */
describe('a loop copied off the shelf, after the shelf was renamed', () => {
  /*
   * The shelf as it is now: named the way whoever recorded the path named it,
   * rather than after the room the loop starts in. Two entries, because the
   * refusal below needs one whose places nothing on disk matches.
   */
  const SHELF: Loop[] = [
    {
      name: 'Goblin caves: Slime Beast Loop',
      category: 'Goblin caves',
      stops: [{ room: 'Huge Cave, Refuse Pit 1/1765' }, { room: 'Huge Cave 1/1764' }]
    },
    {
      name: 'Sewers: CaveWorm',
      category: 'Sewers',
      stops: [{ room: 'Dark Cave 1/866' }, { room: 'Dark Cave 1/865' }]
    }
  ];

  /* What the picker wrote when the shelf named a loop after its start room. */
  const COPIED = `# Written by the client when this loop was chosen.
name: 'Goblin caves: Slime Beast-1 1765'
stops:
  - 'Huge Cave, Refuse Pit 1/1765'
  - 'Huge Cave 1/1764'
`;

  let reads = 0;

  function migrateWithShelf(): void {
    said = [];
    reads = 0;
    migrateHome({
      home,
      legacyOptions: [],
      loopShelf: () => {
        reads += 1;
        return SHELF;
      },
      note: (message) => said.push(message)
    });
  }

  function write(file: string, body: string): void {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, body, 'utf8');
  }

  const nameIn = (file: string): unknown =>
    (parse(fs.readFileSync(file, 'utf8')) as { name: string }).name;

  it('renames it, keeping the file and what is written above it', () => {
    const file = path.join(home.profile('vaelor').loops, 'slime-beast.yaml');
    write(file, COPIED);

    migrateWithShelf();

    expect(nameIn(file)).toBe('Goblin caves: Slime Beast Loop');
    // The comments are the documentation; a rename must not cost them.
    expect(fs.readFileSync(file, 'utf8')).toContain('# Written by the client');
    expect(said.join(' ')).toContain('Goblin caves: Slime Beast Loop');
  });

  /*
   * Matched on the places *and* the area, so a loop somebody wrote themselves
   * keeps the name they gave it even when it happens to walk the same rooms.
   * The name is exactly what changed, so it cannot be the thing matched on --
   * but a name a person chose does not carry the shelf's area in front of it.
   */
  it('leaves a loop the player named alone', () => {
    const file = path.join(home.globalLoops, 'mine.yaml');
    write(
      file,
      "name: My gnoll grind\nstops:\n  - 'Huge Cave, Refuse Pit 1/1765'\n  - 'Huge Cave 1/1764'\n"
    );

    migrateWithShelf();

    expect(nameIn(file)).toBe('My gnoll grind');
    expect(said).toEqual([]);
  });

  it('leaves a loop that walks somewhere else alone', () => {
    const file = path.join(home.server('greatermud').loops, 'elsewhere.yaml');
    write(
      file,
      "name: 'Sewers: Dark Cave-1 866'\nstops:\n  - 'Dark Cave 1/866'\n  - 'Sewer Tunnel 1/604'\n"
    );

    migrateWithShelf();

    expect(nameIn(file)).toBe('Sewers: Dark Cave-1 866');
  });

  /*
   * The player copied the renamed row again, so the folder holds both
   * spellings. Renaming the old one would leave two files of one name.
   */
  it('keeps the old name where the folder already has the new one, and says so', () => {
    const old = path.join(home.profile('vaelor').loops, 'slime-beast.yaml');
    const again = path.join(home.profile('vaelor').loops, 'slime-beast-loop.yaml');
    write(old, COPIED);
    write(again, COPIED.replace('Slime Beast-1 1765', 'Slime Beast Loop'));

    migrateWithShelf();

    expect(nameIn(old)).toBe('Goblin caves: Slime Beast-1 1765');
    expect(notesOf(said, 'notices.migration.loopsRenameTaken.one')).toHaveLength(1);
    expect(said.join(' ')).toContain('slime-beast.yaml');
    // The positive control: the same loop alone in another folder is renamed.
    const elsewhere = path.join(home.globalLoops, 'slime-beast.yaml');
    write(elsewhere, COPIED);
    migrateWithShelf();
    expect(nameIn(elsewhere)).toBe('Goblin caves: Slime Beast Loop');
  });

  it('does not read four hundred loops for a client that has copied none', () => {
    migrateWithShelf();
    expect(reads).toBe(0);
    expect(said).toEqual([]);
  });

  it('is idempotent: a second run finds nothing left to rename', () => {
    const file = path.join(home.profile('vaelor').loops, 'slime-beast.yaml');
    write(file, COPIED);

    migrateWithShelf();
    migrateWithShelf();

    expect(said).toEqual([]);
    expect(nameIn(file)).toBe('Goblin caves: Slime Beast Loop');
  });
});

describe('the loop shelf on an existing toolbar', () => {
  const INTERNAL = `# The user's own note about their row.
toolbar:
  pinned:
    - connect
    - automation
    - combat
    - retaliate
    - loot
    - 'loop:toggle'
    - 'loop:stop'
    - 'walk:stop'
`;

  const pinned = (): unknown =>
    (parse(fs.readFileSync(home.internal, 'utf8')) as { toolbar: { pinned: string[] } }).toolbar
      .pinned;

  beforeEach(() => {
    fs.mkdirSync(path.dirname(home.internal), { recursive: true });
    fs.writeFileSync(home.internal, INTERNAL, 'utf8');
  });

  /* After `loot`, where the shipped row puts it, so a migrated client draws
     the row a fresh one draws. Appending would have put the shelf on the far
     side of the transport controls, which is a different toolbar. */
  it('adds it where the shipped row has it, leaving the rest alone', () => {
    migrate();
    // `gear:restore` is the other button a migrated row gains, from
    // `pinTheGearButton` below; both are asserted here so the row a migrated
    // client draws is the row a fresh one draws, in order.
    expect(pinned()).toEqual([
      'connect',
      'gear:restore',
      'automation',
      'combat',
      'retaliate',
      // And the bless switch beside retaliate (`pinTheBlessSwitch`).
      'autoBless',
      'autoRest',
      'loot',
      'loop:open',
      // The three transport keys this row shipped with are one button now, and
      // `theTransportBecameOneButton` renames the first of them in place —
      // which is what keeps it here rather than appended past the shelf.
      'move:toggle',
      // And back goes in beside it (`theToolbarGainedBack`).
      'move:back',
      // And the run's round timing at the end (`pinTheRunBetweenRounds`).
      'runBetweenRounds'
    ]);
  });

  it('says so, because a toolbar that changed silently is one nobody trusts', () => {
    migrate();
    expect(notesOf(said, 'notices.migration.loopShelfPinned')).toHaveLength(1);
  });

  /* The user's own comments are why this goes through `parseDocument` rather
     than a parse-and-rewrite. */
  it('keeps the notes the user wrote in it', () => {
    migrate();
    expect(fs.readFileSync(home.internal, 'utf8')).toContain("The user's own note");
  });

  /* Idempotent: the migration runs on every launch, and a second pass must not
     file a second copy of the button. */
  it('does nothing on a second run', () => {
    migrate();
    migrate();
    expect((pinned() as string[]).filter((id) => id === 'loop:open')).toHaveLength(1);
  });

  /*
   * A row curated by hand is still the user's answer. The button goes on at
   * the front rather than nowhere — present is what matters — and nothing else
   * is disturbed.
   */
  it('still adds it to a row that has been curated', () => {
    fs.writeFileSync(home.internal, 'toolbar:\n  pinned:\n    - connect\n', 'utf8');
    migrate();
    // The shelf goes to the front — its own anchor, `loot`, is not on this row
    // — the gear button lands after `connect`, which is, and back has no
    // `move:toggle` to sit beside so it goes on the end. The bless switch has
    // none of its neighbours here either, and runs last, so it takes the front.
    expect(pinned()).toEqual([
      'autoBless',
      'autoRest',
      'loop:open',
      'connect',
      'gear:restore',
      'move:back',
      'runBetweenRounds'
    ]);
  });

  /* A deviation from the shipped row lives in `localStorage`, which this
     cannot and must not reach; a file with no toolbar block is left alone. */
  it('leaves a file that states no toolbar alone', () => {
    fs.writeFileSync(home.internal, 'terminal:\n  scrollback: 5000\n', 'utf8');
    migrate();
    expect(fs.readFileSync(home.internal, 'utf8')).toBe('terminal:\n  scrollback: 5000\n');
  });
});

/*
 * `GMUD (5X)` shipped as the default realm for two days and was seeded onto
 * disks; it left the distribution on 2026-09-05, and this takes it back off
 * the disks it was put on -- but only where there is provably nothing of the
 * player's in the directory.
 */
describe('the realm that left the distribution', () => {
  const gmud = (): string => path.join(home.serversDir, 'gmud-5x', 'server.yaml');

  const seeded = (body = 'name: GMUD (5X)\nhost: 70.176.151.219\nport: 2427\n'): void => {
    fs.mkdirSync(path.join(home.serversDir, 'gmud-5x'), { recursive: true });
    fs.writeFileSync(gmud(), body, 'utf8');
  };

  const character = (id: string, realm: string): void => {
    fs.mkdirSync(home.profile(id).dir, { recursive: true });
    fs.writeFileSync(home.profile(id).file, `server: ${realm}\n`, 'utf8');
  };

  it('removes the copy the client seeded, and says so', () => {
    seeded();
    migrate();

    expect(fs.existsSync(path.dirname(gmud()))).toBe(false);
    // Said out loud, like everything else that touches somebody's files.
    expect(said.join(' ')).toContain('GMUD (5X)');
  });

  it('runs twice, and the second time has nothing to say', () => {
    seeded();
    migrate();
    migrate();
    expect(said).toEqual([]);
  });

  it('leaves a realm somebody has made their own under that id alone', () => {
    // The id is this client's; the realm in the file is theirs. A directory
    // name is the weaker half of the pair.
    seeded('name: My GreaterMUD\nhost: orohost\nport: 2427\n');
    migrate();
    expect(fs.existsSync(gmud())).toBe(true);
  });

  it('leaves it alone once it has been edited or has loops beside it', () => {
    seeded();
    fs.mkdirSync(path.join(home.serversDir, 'gmud-5x', 'loops'), { recursive: true });
    fs.writeFileSync(
      path.join(home.serversDir, 'gmud-5x', 'loops', 'sewers.yaml'),
      'name: Sewers\nstops: []\n',
      'utf8'
    );
    migrate();

    // A loop is a fact about the realm and may be the only copy of an
    // evening's work: a removed realm keeps its loops.
    expect(fs.existsSync(gmud())).toBe(true);
    expect(fs.existsSync(path.join(home.serversDir, 'gmud-5x', 'loops', 'sewers.yaml'))).toBe(true);
  });

  it('leaves it alone while a character still plays there', () => {
    seeded();
    character('thorn', 'GMUD (5X)');
    migrate();

    expect(fs.existsSync(gmud())).toBe(true);
    /*
     * And says nothing about it, on this launch or any other. A migration that
     * cannot finish and announces so every launch is a complaint that repeats
     * for as long as the file does -- the `findMissingSettings` failure. The
     * realm still works; its `database:` no longer ships, and the connection's
     * own fallback notice is what reports that, every time.
     *
     * By name rather than by silence: writing a character file is enough to
     * set other migrations off, and this is a claim about this one.
     */
    expect(said.join(' ')).not.toContain('GMUD (5X)');
  });

  it('leaves it alone rather than reading past a character file it cannot parse', () => {
    seeded();
    fs.mkdirSync(home.profile('broken').dir, { recursive: true });
    fs.writeFileSync(home.profile('broken').file, 'server: [unclosed\n', 'utf8');
    migrate();
    // An unreadable character file may be the character that plays here.
    expect(fs.existsSync(gmud())).toBe(true);
  });

  it('leaves a home that never had it alone', () => {
    character('thorn', 'Paradigm Game 1 PVE');
    migrate();
    expect(said.join(' ')).not.toContain('GMUD (5X)');
  });
});

describe('the bank on the way into the realm', () => {
  const ENTRY = `automation:
  # The user's own note about the probe.
  onEnterRealm:
    - rm
    - st
    - i
    - exp
    - sc
    - gb
    - l
`;

  const probe = (file: string): string[] =>
    (parse(fs.readFileSync(file, 'utf8')) as { automation: { onEnterRealm: string[] } }).automation
      .onEnterRealm;

  beforeEach(() => {
    fs.mkdirSync(path.dirname(home.options), { recursive: true });
    fs.writeFileSync(home.options, ENTRY, 'utf8');
  });

  /* Before the closing look, where the shipped list put it, so the last thing
     the probe left on screen was the room rather than a balance. The look
     itself is gone by the end of the pass — `stoppedAnnouncingTheLook` runs
     after this one — so what is asserted here is the order the two steps
     leave: `bank` last, and no `l` behind it. */
  it('adds it before the look that ends the probe', () => {
    migrate();
    expect(probe(home.options)).toEqual(['rm', 'st', 'i', 'exp', 'sc', 'gb', 'bank']);
  });

  it('appends when the list does not end with a look', () => {
    fs.writeFileSync(home.options, 'automation:\n  onEnterRealm:\n    - rm\n    - st\n', 'utf8');
    migrate();
    expect(probe(home.options)).toEqual(['rm', 'st', 'bank']);
  });

  /* Every character's own file too: a profile overlay states its own list, and
     one left behind is a character whose vault is never read on the way in. */
  it('reaches a character that states its own probe', () => {
    const profile = home.profile('vaelor');
    fs.mkdirSync(profile.dir, { recursive: true });
    fs.writeFileSync(profile.file, 'automation:\n  onEnterRealm:\n    - rm\n    - l\n', 'utf8');
    migrate();
    expect(probe(profile.file)).toEqual(['rm', 'bank']);
  });

  it('says so, naming the files and no values', () => {
    migrate();
    expect(notesOf(said, 'notices.migration.bankAskedOnEntry.one')).toHaveLength(1);
  });

  /* The user's own comments are why this goes through `parseDocument`. */
  it('keeps the notes the user wrote in it', () => {
    migrate();
    expect(fs.readFileSync(home.options, 'utf8')).toContain("The user's own note");
  });

  /* Idempotent: the migration runs on every launch, and a second pass must not
     file a second copy of the command. */
  it('does nothing on a second run', () => {
    migrate();
    migrate();
    expect(probe(home.options).filter((c) => c === 'bank')).toHaveLength(1);
  });

  it('leaves a file that states no entry probe alone', () => {
    fs.writeFileSync(home.options, 'automation:\n  enabled: true\n', 'utf8');
    migrate();
    // Other steps may state their own new blocks in this file; what this one
    // must not do is invent an entry probe to add `bank` to.
    const read = parse(fs.readFileSync(home.options, 'utf8')) as {
      automation: Record<string, unknown>;
    };
    expect(read.automation['onEnterRealm']).toBeUndefined();
    expect(read.automation['enabled']).toBe(true);
  });
});

/*
 * The back button, and the trail it walks (todo 04, 2026-09-13). A button
 * added to the shipped row reaches nobody who has already run the client,
 * because the row they draw is stated in their own copy of the file.
 */
/* A shipped figure the player has a copy of: the client they run would keep
   the old hold and the change would be invisible to whoever asked for it. */
describe("the Talk card's hold", () => {
  const held = (): unknown =>
    (parse(fs.readFileSync(home.internal, 'utf8')) as { tuning: { view: Record<string, number> } })
      .tuning.view['talkFollowResumeMs'];

  beforeEach(() => {
    fs.mkdirSync(path.dirname(home.internal), { recursive: true });
  });

  it('carries the old default forward to the new one', () => {
    fs.writeFileSync(home.internal, 'tuning:\n  view:\n    talkFollowResumeMs: 15000\n', 'utf8');
    migrate();
    expect(held()).toBe(DEFAULT_INTERNAL.tuning.view.talkFollowResumeMs);
    expect(notesOf(said, 'notices.migration.talkHold')).toHaveLength(1);
  });

  /* A figure somebody tuned is their answer, not a stale default. */
  it('leaves a figure the player chose alone', () => {
    fs.writeFileSync(home.internal, 'tuning:\n  view:\n    talkFollowResumeMs: 5000\n', 'utf8');
    migrate();
    expect(held()).toBe(5000);
  });
});

describe("the debug window's trace", () => {
  const held = (): unknown =>
    (
      parse(fs.readFileSync(home.internal, 'utf8')) as {
        tuning: { session: Record<string, number> };
      }
    ).tuning.session['debugLogLimit'];

  beforeEach(() => {
    fs.mkdirSync(path.dirname(home.internal), { recursive: true });
  });

  it('carries the old default forward to the new one', () => {
    fs.writeFileSync(home.internal, 'tuning:\n  session:\n    debugLogLimit: 4000\n', 'utf8');
    migrate();
    expect(held()).toBe(DEFAULT_INTERNAL.tuning.session.debugLogLimit);
    expect(notesOf(said, 'notices.migration.debugTrace')).toHaveLength(1);
  });

  it('leaves a figure the player chose alone', () => {
    fs.writeFileSync(home.internal, 'tuning:\n  session:\n    debugLogLimit: 2000\n', 'utf8');
    migrate();
    expect(held()).toBe(2000);
    expect(notesOf(said, 'notices.migration.debugTrace')).toHaveLength(0);
  });
});

describe('the file poll, a fallback since the directory watch (todo 137)', () => {
  /** The paragraph above `files.pollIntervalMs`, on the key or on the block. */
  const paragraphIn = (text: string): unknown => {
    const files = parseDocument(text).getIn(['tuning', 'files'], true);
    if (!isMap(files)) return undefined;
    const first = files.items[0]?.key;
    return (isScalar(first) ? first.commentBefore : undefined) ?? files.commentBefore;
  };
  const held = (): unknown =>
    (parse(fs.readFileSync(home.internal, 'utf8')) as { tuning: { files: Record<string, number> } })
      .tuning.files['pollIntervalMs'];

  beforeEach(() => {
    fs.mkdirSync(path.dirname(home.internal), { recursive: true });
  });

  it('carries the old default and its paragraph forward to the template', () => {
    const old =
      'tuning:\n  files:\n    # One listing twice a second costs nothing.\n    pollIntervalMs: 500\n';
    fs.writeFileSync(home.internal, old, 'utf8');
    migrate(true);
    expect(held()).toBe(DEFAULT_INTERNAL.tuning.files.pollIntervalMs);
    const shipped = paragraphIn(fs.readFileSync('resources/config/internal.yaml', 'utf8'));
    expect(shipped).toBeTypeOf('string');
    expect(paragraphIn(fs.readFileSync(home.internal, 'utf8'))).toBe(shipped);
    expect(notesOf(said, 'notices.migration.filePollFallback')).toHaveLength(1);
  });

  it('leaves a figure the player chose alone', () => {
    fs.writeFileSync(home.internal, 'tuning:\n  files:\n    pollIntervalMs: 60000\n', 'utf8');
    migrate(true);
    expect(held()).toBe(60000);
    expect(notesOf(said, 'notices.migration.filePollFallback')).toHaveLength(0);
  });
});

describe('the back button on an existing toolbar', () => {
  const ROW = `toolbar:
  pinned:
    - connect
    - combat
    - 'move:toggle'
    - 'loop:open'
tuning:
  walk:
    maxHolds: 3
    recentSteps: 5
`;

  const pinned = (): unknown =>
    (parse(fs.readFileSync(home.internal, 'utf8')) as { toolbar: { pinned: string[] } }).toolbar
      .pinned;

  beforeEach(() => {
    fs.mkdirSync(path.dirname(home.internal), { recursive: true });
    fs.writeFileSync(home.internal, ROW, 'utf8');
  });

  /* Beside the transport, where the shipped row puts it — not appended past
     the shelf, which would land it wherever the row happens to end.
     (`gear:restore` is another pass's, asserted here so the row a migrated
     client draws is the row it draws, in order.) */
  it('adds it after the transport, leaving the rest alone', () => {
    migrate();
    expect(pinned()).toEqual([
      'connect',
      'gear:restore',
      'combat',
      // Beside combat, the nearest of its shipped neighbours on this row.
      'autoBless',
      'autoRest',
      'move:toggle',
      'move:back',
      'loop:open',
      'runBetweenRounds'
    ]);
  });

  it('does nothing on a second run', () => {
    migrate();
    migrate();
    expect((pinned() as string[]).filter((id) => id === 'move:back')).toHaveLength(1);
  });

  /* The trail is what the button walks, and it was five steps long because a
     retreat was all that read it. */
  it('states how long a trail the button walks', () => {
    migrate();
    const walk = (
      parse(fs.readFileSync(home.internal, 'utf8')) as {
        tuning: { walk: Record<string, number> };
      }
    ).tuning.walk;
    expect(walk['trailSteps']).toBe(DEFAULT_INTERNAL.tuning.walk.trailSteps);
    expect(walk['recentSteps']).toBe(DEFAULT_INTERNAL.tuning.walk.recentSteps);
  });

  it('leaves a row that already has it alone', () => {
    fs.writeFileSync(home.internal, "toolbar:\n  pinned:\n    - 'move:back'\n", 'utf8');
    migrate();
    expect((pinned() as string[]).filter((id) => id === 'move:back')).toHaveLength(1);
  });
});

describe('the gear button on an existing toolbar', () => {
  const ROW = `toolbar:
  pinned:
    - connect
    - automation
    - 'loop:open'
`;

  const pinned = (): unknown =>
    (parse(fs.readFileSync(home.internal, 'utf8')) as { toolbar: { pinned: string[] } }).toolbar
      .pinned;

  beforeEach(() => {
    fs.mkdirSync(path.dirname(home.internal), { recursive: true });
    fs.writeFileSync(home.internal, ROW, 'utf8');
  });

  /* After `connect`, where the shipped row puts it: it is what somebody does on
     arriving, not while walking. */
  it('adds it beside the dial, leaving the rest alone', () => {
    migrate();
    expect(pinned()).toEqual([
      'connect',
      'gear:restore',
      'automation',
      'autoBless',
      'autoRest',
      'loop:open',
      'move:back',
      'runBetweenRounds'
    ]);
  });

  it('says so, because a toolbar that changed silently is one nobody trusts', () => {
    migrate();
    expect(notesOf(said, 'notices.migration.gearButtonPinned')).toHaveLength(1);
  });

  /* Idempotent: the migration runs on every launch, and a second pass must not
     file a second copy of the button. */
  it('does nothing on a second run', () => {
    migrate();
    migrate();
    expect((pinned() as string[]).filter((id) => id === 'gear:restore')).toHaveLength(1);
  });

  /* A row curated by hand is still the user's answer: present is what matters.
     The loop shelf lands on the same row for the same reason, at the front
     before this one, because neither of their anchors is on it. */
  it('goes to the front of a row with no dial on it', () => {
    fs.writeFileSync(home.internal, 'toolbar:\n  pinned:\n    - combat\n', 'utf8');
    migrate();
    expect(pinned()).toEqual([
      'gear:restore',
      'loop:open',
      'combat',
      'autoBless',
      'autoRest',
      'move:back',
      'runBetweenRounds'
    ]);
  });

  it('leaves a file that states no toolbar alone', () => {
    fs.writeFileSync(home.internal, 'terminal:\n  scrollback: 5000\n', 'utf8');
    migrate();
    expect(fs.readFileSync(home.internal, 'utf8')).toBe('terminal:\n  scrollback: 5000\n');
  });
});

describe('the bless switch on an existing toolbar', () => {
  const ROW = `toolbar:
  pinned:
    - connect
    - 'gear:restore'
    - automation
    - combat
    - retaliate
    - loot
    - 'loop:open'
    - 'move:toggle'
    - 'move:back'
`;

  const pinned = (): unknown =>
    (parse(fs.readFileSync(home.internal, 'utf8')) as { toolbar: { pinned: string[] } }).toolbar
      .pinned;

  beforeEach(() => {
    fs.mkdirSync(path.dirname(home.internal), { recursive: true });
    fs.writeFileSync(home.internal, ROW, 'utf8');
  });

  /* Beside retaliate, where the shipped row puts it (todo 04). */
  it('adds it beside retaliate, leaving the rest alone', () => {
    migrate();
    expect(pinned()).toEqual([
      'connect',
      'gear:restore',
      'automation',
      'combat',
      'retaliate',
      'autoBless',
      'autoRest',
      'loot',
      'loop:open',
      'move:toggle',
      'move:back',
      'runBetweenRounds'
    ]);
  });

  it('says so', () => {
    migrate();
    expect(notesOf(said, 'notices.migration.blessSwitchPinned')).toHaveLength(1);
  });

  it('does nothing on a second run', () => {
    migrate();
    migrate();
    expect((pinned() as string[]).filter((id) => id === 'autoBless')).toHaveLength(1);
  });

  /* A curated row keeps its own order: the switch lands after the nearest of
     the neighbours the shipped row gives it, else at the front. */
  it('goes to the front of a row with none of its neighbours on it', () => {
    fs.writeFileSync(home.internal, "toolbar:\n  pinned:\n    - 'loop:open'\n", 'utf8');
    migrate();
    expect((pinned() as string[])[0]).toBe('autoBless');
  });
});

describe("the walk's nudge interval in an existing tuning file", () => {
  const WALK = `tuning:
  walk:
    # A note the user wrote.
    holdMs: 1500
    maxHolds: 3
    recentSteps: 5
`;

  const walk = (): Record<string, number> =>
    (parse(fs.readFileSync(home.internal, 'utf8')) as { tuning: { walk: Record<string, number> } })
      .tuning.walk;

  beforeEach(() => {
    fs.mkdirSync(path.dirname(home.internal), { recursive: true });
    fs.writeFileSync(home.internal, WALK, 'utf8');
  });

  /* Beside `maxHolds`, where the shipped file puts it, so a migrated tuning
     file reads as a fresh one. */
  it('writes it in beside the hold budget, and keeps the rest', () => {
    migrate();
    expect(Object.keys(walk())).toEqual([
      'holdMs',
      'maxHolds',
      // How far a drawn plan may drift before pressing Walk asks about the plan
      // it is redrawn as, beside the hold budget.
      'replanDriftSteps',
      'nudgeAfterMs',
      'nudgeSamples',
      'recentSteps',
      // The back button's history, beside the retreat's own short one.
      'trailSteps',
      // What replaced `searchTries`, added by the same pass.
      'searchRetryMs',
      'searchSayEveryMs',
      // How often a searching walk asks the server to reprint the room, which
      // is what stops it searching one whose exit it has already found.
      'searchRecheckEvery',
      // How long it stands in the room it has arrived in for whatever was
      // chasing it to walk in after it, rather than dragging it on. Appended,
      // like the two below: the shipped file states it beside `maxHolds`, and
      // `addKey` writes to the end of a block somebody may have rearranged.
      'followSettleMs',
      // How long an item errand waits on a summons it asked for (todo 806).
      'errandAskMs',
      // And how late a handover's item can land (todo 765).
      'handoverDelayMs',
      // And how deep a walk fetches levers behind levers (todo 807).
      'leverErrandDepth',
      // How long a walk waits in a room too dark to read for the light that
      // fixes it. Appended: this file states no `heldFallbackMs` to sit beside.
      'lightWaitMs'
    ]);
    expect(walk()['nudgeAfterMs']).toBe(1000);
    expect(fs.readFileSync(home.internal, 'utf8')).toContain('A note the user wrote');
  });

  /*
   * The window the interval above is now a margin over. A file that states the
   * interval and not the window is one migrated before the deadline became a
   * measurement, and the comment beside it still explains the old meaning — so
   * both go in, and the stale explanation is replaced rather than left.
   */
  it('states the measurement window beside the interval', () => {
    migrate();
    expect(walk()['nudgeSamples']).toBe(5);
    expect(fs.readFileSync(home.internal, 'utf8')).toContain('The statistic is the slowest');
  });

  /*
   * A file migrated before the deadline became a measurement states the
   * interval already, with a comment explaining it as the whole deadline. The
   * key stays and its meaning has moved, so the stale explanation is replaced
   * rather than left standing beside a figure that no longer works that way.
   */
  it('restates an interval whose comment still explains the old meaning', () => {
    fs.writeFileSync(
      home.internal,
      `tuning:
  walk:
    holdMs: 1500
    # How long a step that is already on the wire may go unanswered before the walk
    # sends one bare Enter to force a status line out of the server.
    #
    # A move that landed is answered in well under a second, so this is already the
    # abnormal case by the time it fires.
    nudgeAfterMs: 1000
`,
      'utf8'
    );
    migrate();
    const text = fs.readFileSync(home.internal, 'utf8');
    expect(walk()).toEqual({
      holdMs: 1500,
      nudgeAfterMs: 1000,
      nudgeSamples: 5,
      searchRetryMs: DEFAULT_INTERNAL.tuning.walk.searchRetryMs,
      searchSayEveryMs: DEFAULT_INTERNAL.tuning.walk.searchSayEveryMs,
      searchRecheckEvery: DEFAULT_INTERNAL.tuning.walk.searchRecheckEvery,
      replanDriftSteps: DEFAULT_INTERNAL.tuning.walk.replanDriftSteps,
      trailSteps: DEFAULT_INTERNAL.tuning.walk.trailSteps,
      lightWaitMs: DEFAULT_INTERNAL.tuning.walk.lightWaitMs,
      followSettleMs: DEFAULT_INTERNAL.tuning.walk.followSettleMs,
      errandAskMs: DEFAULT_INTERNAL.tuning.walk.errandAskMs,
      handoverDelayMs: DEFAULT_INTERNAL.tuning.walk.handoverDelayMs,
      leverErrandDepth: DEFAULT_INTERNAL.tuning.walk.leverErrandDepth
    });
    expect(text).toContain("longer than this realm's own slowest answer");
    expect(text).not.toContain('so this is already the');
  });

  it('leaves a stated window alone', () => {
    fs.writeFileSync(home.internal, 'tuning:\n  walk:\n    nudgeSamples: 12\n', 'utf8');
    migrate();
    expect(walk()['nudgeSamples']).toBe(12);
  });

  it('says so, because a figure that governs behaviour has to be findable', () => {
    migrate();
    expect(notesOf(said, 'notices.migration.nudgeWindowStated')).toHaveLength(1);
  });

  /* Idempotent: the migration runs on every launch. */
  it('does nothing on a second run', () => {
    migrate();
    const after = fs.readFileSync(home.internal, 'utf8');
    migrate();
    expect(fs.readFileSync(home.internal, 'utf8')).toBe(after);
  });

  /* A figure the user has already set is their answer, not this one's. */
  it('leaves a stated interval alone', () => {
    fs.writeFileSync(home.internal, 'tuning:\n  walk:\n    nudgeAfterMs: 2500\n', 'utf8');
    migrate();
    expect(walk()['nudgeAfterMs']).toBe(2500);
  });

  it('leaves a file that states no walk block alone', () => {
    fs.writeFileSync(home.internal, 'terminal:\n  scrollback: 5000\n', 'utf8');
    migrate();
    expect(fs.readFileSync(home.internal, 'utf8')).toBe('terminal:\n  scrollback: 5000\n');
  });
});

/*
 * The dark-room wait, which is what a walk into a blinding room does instead of
 * stopping. The figure is the only thing standing between waiting for a light
 * and waiting for ever, so it goes in the file the player owns.
 */
describe('the dark-room wait in an existing tuning file', () => {
  const WALK = `tuning:
  walk:
    holdMs: 1500
    heldFallbackMs: 30000
    nudgeAfterMs: 1000
`;

  const walk = (): Record<string, number> =>
    (parse(fs.readFileSync(home.internal, 'utf8')) as { tuning: { walk: Record<string, number> } })
      .tuning.walk;

  beforeEach(() => {
    fs.mkdirSync(path.dirname(home.internal), { recursive: true });
    fs.writeFileSync(home.internal, WALK, 'utf8');
  });

  /* Beside the other hold's bound, where the shipped file puts it. */
  it('writes it in beside the condition wait, in the template’s words', () => {
    migrate();
    expect(walk()['lightWaitMs']).toBe(DEFAULT_INTERNAL.tuning.walk.lightWaitMs);
    const text = fs.readFileSync(home.internal, 'utf8');
    expect(text.indexOf('lightWaitMs')).toBeGreaterThan(text.indexOf('heldFallbackMs'));
    expect(text.indexOf('lightWaitMs')).toBeLessThan(text.indexOf('nudgeAfterMs'));
    expect(text).toContain('too dark to read');
  });

  it('says so, because a figure that governs behaviour has to be findable', () => {
    migrate();
    expect(notesOf(said, 'notices.migration.lightWaitStated')).toHaveLength(1);
  });

  /* Idempotent: the migration runs on every launch. */
  it('does nothing on a second run', () => {
    migrate();
    const after = fs.readFileSync(home.internal, 'utf8');
    migrate();
    expect(fs.readFileSync(home.internal, 'utf8')).toBe(after);
  });

  /* A figure the user has already set is their answer, not this one's. */
  it('leaves a stated wait alone', () => {
    fs.writeFileSync(home.internal, 'tuning:\n  walk:\n    lightWaitMs: 2500\n', 'utf8');
    migrate();
    expect(walk()['lightWaitMs']).toBe(2500);
  });
});

/*
 * The `who` listing's cap, which was 60 beside the pattern. A realm with more
 * adventurers than that truncated its own roster and then fed the rows past the
 * cut back through the classifier one at a time — reported as a `who` on screen
 * with the client calling somebody on it offline.
 */
describe('the roster cap in an existing tuning file', () => {
  const PARSE = `tuning:
  parse:
    # A note the user wrote.
    baseConfidence: 0.8
    descriptionLines: 20
    mobRegenMs: 6000
`;

  const block = (): Record<string, number> =>
    (parse(fs.readFileSync(home.internal, 'utf8')) as { tuning: { parse: Record<string, number> } })
      .tuning.parse;

  beforeEach(() => {
    fs.mkdirSync(path.dirname(home.internal), { recursive: true });
    fs.writeFileSync(home.internal, PARSE, 'utf8');
  });

  it('writes it in beside the description cap, and keeps the rest', () => {
    migrate();
    /* `staleMoveMs` on the end is `theTuningBlockGainedKeys` filling in the
       other key `tuning.parse` gained, in the same migration pass. */
    expect(Object.keys(block())).toEqual([
      'baseConfidence',
      'descriptionLines',
      'rosterLines',
      'mobRegenMs',
      'staleMoveMs'
    ]);
    expect(block()['rosterLines']).toBe(400);
    expect(fs.readFileSync(home.internal, 'utf8')).toContain('A note the user wrote');
  });

  it('says so, because a figure that governs behaviour has to be findable', () => {
    migrate();
    expect(notesOf(said, 'notices.migration.rosterCapStated')).toHaveLength(1);
  });

  it('does nothing on a second run', () => {
    migrate();
    const after = fs.readFileSync(home.internal, 'utf8');
    migrate();
    expect(fs.readFileSync(home.internal, 'utf8')).toBe(after);
  });

  it('leaves a stated cap alone', () => {
    fs.writeFileSync(home.internal, 'tuning:\n  parse:\n    rosterLines: 90\n', 'utf8');
    migrate();
    expect(block()['rosterLines']).toBe(90);
  });

  it('leaves a file that states no parse block alone', () => {
    fs.writeFileSync(home.internal, 'terminal:\n  scrollback: 5000\n', 'utf8');
    migrate();
    expect(fs.readFileSync(home.internal, 'utf8')).toBe('terminal:\n  scrollback: 5000\n');
  });
});

/*
 * One figure decided for the player how much of the realm a map showed. The
 * card has a density slider now and what it chooses between are two named
 * ends, so the single key is a setting nothing reads — `dropStandUpThresholds`'
 * rule, in another block.
 */
describe('the map density pair in an existing tuning file', () => {
  const VIEW = `tuning:
  view:
    mapRadiusMin: 3
    mapRadiusMax: 12
    mapRoomPixels: 34
    clockTickMs: 1000
`;

  const view = (): Record<string, number> =>
    (parse(fs.readFileSync(home.internal, 'utf8')) as { tuning: { view: Record<string, number> } })
      .tuning.view;

  beforeEach(() => {
    fs.mkdirSync(path.dirname(home.internal), { recursive: true });
    fs.writeFileSync(home.internal, VIEW, 'utf8');
  });

  it('takes the retired key out and states the pair where it stood', () => {
    migrate();
    /*
     * By key and by *position*, not by whole-block equality.
     *
     * The claim is that `mapRoomPixels` is gone and the pair stands where it
     * did — and `tuning.view` is a block other migrations legitimately add to,
     * so an exact key list is a tripwire that fires on every future key and
     * says nothing about the map density. It fired twice already.
     */
    const keys = Object.keys(view());
    expect(keys).not.toContain('mapRoomPixels');
    expect(keys.slice(0, 2)).toEqual(['mapRoomPixelsSparse', 'mapRoomPixelsDense']);
    expect(view()['mapRoomPixelsSparse']).toBe(40);
    expect(view()['mapRoomPixelsDense']).toBe(10);
  });

  /*
   * Not carried into either end: 34 was the answer to a different question,
   * and writing it into the sparse end would leave two settings that no longer
   * relate to each other.
   */
  it('does not carry the old figure into either end, and says so', () => {
    fs.writeFileSync(home.internal, 'tuning:\n  view:\n    mapRoomPixels: 88\n', 'utf8');
    migrate();
    expect(view()['mapRoomPixelsSparse']).toBe(40);
    expect(notesOf(said, 'notices.migration.mapDensityStated')).toHaveLength(1);
  });

  /* Todo 130: every map places the whole flat region and asks for the window it shows. */
  it('drops the radius bounds and states the window margin and the zoom floor', () => {
    migrate();
    const keys = Object.keys(view());
    expect(keys).not.toContain('mapRadiusMin');
    expect(keys).not.toContain('mapRadiusMax');
    expect(view()['mapWindowMargin']).toBe(0.5);
    expect(view()['mapRoomPixelsFloor']).toBe(5);
    expect(view()['mapUnmeasuredReach']).toBe(2);
  });

  it('raises the shipped room cap to the safety ceiling, and leaves a chosen one', () => {
    const world = (): Record<string, number> =>
      (
        parse(fs.readFileSync(home.internal, 'utf8')) as {
          tuning: { world: Record<string, number> };
        }
      ).tuning.world;
    fs.writeFileSync(home.internal, 'tuning:\n  world:\n    mapCells: 200\n', 'utf8');
    migrate();
    expect(world()['mapCells']).toBe(20_000);
    fs.writeFileSync(home.internal, 'tuning:\n  world:\n    mapCells: 900\n', 'utf8');
    migrate();
    expect(world()['mapCells']).toBe(900);
  });

  it('does nothing on a second run', () => {
    migrate();
    const after = fs.readFileSync(home.internal, 'utf8');
    migrate();
    expect(fs.readFileSync(home.internal, 'utf8')).toBe(after);
  });

  it('leaves a file that states no view block alone', () => {
    fs.writeFileSync(home.internal, 'terminal:\n  scrollback: 5000\n', 'utf8');
    migrate();
    expect(fs.readFileSync(home.internal, 'utf8')).toBe('terminal:\n  scrollback: 5000\n');
  });
});

describe('peers became remotes', () => {
  const ON = `automation:
  # Answer other players' @ commands.
  peers:
    enabled: true
    trust:
      - named
      - party
    allow:
      - Soul
    block:
      - Rend
`;

  beforeEach(() => {
    fs.mkdirSync(home.globalDir, { recursive: true });
    fs.writeFileSync(home.options, ON, 'utf8');
  });

  const remotes = (file = home.options) => parse(fs.readFileSync(file, 'utf8')).automation.remotes;

  it('renames the block and keeps the switch', () => {
    migrate();
    expect(parse(fs.readFileSync(home.options, 'utf8')).automation.peers).toBeUndefined();
    expect(remotes().enabled).toBe(true);
  });

  /*
   * A profile is a sparse overlay, and the first version of this step wrote
   * `enabled: false` into every file whose old block did not state it -- so a
   * character inheriting `enabled: true` from the options file came out of the
   * migration switched off. A migration turning a feature off is the one thing
   * it must never do.
   */
  it('does not state a key the old block did not state', () => {
    const scope = home.profile('sparse');
    fs.mkdirSync(scope.dir, { recursive: true });
    fs.writeFileSync(
      scope.file,
      'automation:\n  peers:\n    trust: [named]\n    allow: [Soul]\n',
      'utf8'
    );
    migrate();
    const block = remotes(scope.file);
    expect('enabled' in block).toBe(false);
    expect(block.players.soul.allow).toEqual([...ACTIONABLE_REMOTES]);
    // And nothing empty is written either: a sparse overlay stays sparse.
    expect('gang' in block).toBe(false);
  });

  /*
   * The block stays where the file had it, with whatever the person wrote above
   * it. Deleting and re-adding moved it to the end of `automation:` and dropped
   * the comment, which in this project is the documentation.
   */
  it('renames in place, keeping the position and the comment', () => {
    const scope = home.profile('noted');
    fs.mkdirSync(scope.dir, { recursive: true });
    fs.writeFileSync(
      scope.file,
      'automation:\n  # Mine, and I wrote it.\n  peers:\n    enabled: true\n  combat:\n    enabled: false\n',
      'utf8'
    );
    migrate();
    const after = fs.readFileSync(scope.file, 'utf8');
    expect(after).toContain('# Mine, and I wrote it.');
    expect(after.indexOf('remotes:')).toBeLessThan(after.indexOf('combat:'));
  });

  /*
   * The options file is the copied template, and `reconcileWithTemplate` never
   * reaches inside a top-level block -- so nothing else would ever put the new
   * keys, or a word of prose about them, into a file whose `automation:` block
   * already exists.
   */
  it('gives the options file the template’s own block, comments and all', () => {
    migrate(true);
    const after = fs.readFileSync(home.options, 'utf8');
    expect(after).toContain('gangpath:');
    expect(after).toContain('players:');
    // The template's prose about the new shape, not the old block's about the
    // one it replaced.
    expect(after).toMatch(/#[^\n]*gangpath/i);
    expect(remotes().enabled).toBe(true);
  });

  /*
   * Faithful where it can be: `named` + `allow: [Soul]` meant Soul could use
   * everything, so Soul keeps everything this client can actually answer —
   * written out by name, never a wildcard, so a later build that makes a new
   * remote answerable does not silently hand it to somebody.
   */
  it('keeps what an allowed name could already do, as an explicit list', () => {
    migrate();
    expect(remotes().players.soul.allow).toEqual([...ACTIONABLE_REMOTES]);
    expect(remotes().players.soul.deny).toEqual([]);
  });

  it('keeps a block as an explicit deny, so it cannot evaporate in a rename', () => {
    // Inert while nothing else grants Rend anything, and exactly right the day
    // somebody grants their gang something.
    migrate();
    expect(remotes().players.rend.deny).toEqual([...ACTIONABLE_REMOTES]);
    expect(remotes().players.rend.allow).toEqual([]);
  });

  it('drops the party ground and says so, because nobody can grant themselves one now', () => {
    migrate();
    expect(notesOf(said, 'notices.migration.remotes.partyGroundDropped')).toHaveLength(1);
  });

  it('carries a trusted gang across as the gang list', () => {
    fs.writeFileSync(
      home.options,
      'automation:\n  peers:\n    enabled: true\n    trust: [gang]\n',
      'utf8'
    );
    migrate();
    expect(remotes().gang).toEqual([...ACTIONABLE_REMOTES]);
  });

  it('grants the gang nothing when it was not a trusted ground', () => {
    migrate();
    expect(remotes().gang).toBeUndefined();
  });

  /*
   * No realm ever answered a gangpath `@` command before this, so turning it on
   * during a migration would start a behaviour nobody chose.
   */
  it('leaves the gangpath switch off', () => {
    migrate(true);
    expect(remotes().gangpath).toBe(false);
  });

  it('converts a file with the switch off too, because the rename is not optional', () => {
    fs.writeFileSync(home.options, 'automation:\n  peers:\n    enabled: false\n', 'utf8');
    migrate();
    // `statedPartyRemotes` and `statedTheAutoJoin` run behind this one and state their keys into
    // the block it just produced, which is the whole point of running it after.
    expect(remotes()).toEqual({
      enabled: false,
      party: [...DEFAULT_CONFIG.automation.remotes.party],
      autoJoin: false,
      maxGets: DEFAULT_CONFIG.automation.remotes.maxGets,
      allowRelogAndPanic: false
    });
  });

  it('does the same for a character', () => {
    const scope = home.profile('main');
    fs.mkdirSync(scope.dir, { recursive: true });
    fs.writeFileSync(
      scope.file,
      'automation:\n  peers:\n    enabled: true\n    trust: [named]\n    allow: [Vaelor]\n',
      'utf8'
    );
    migrate();
    expect(remotes(scope.file).players.vaelor.allow).toEqual([...ACTIONABLE_REMOTES]);
  });

  it('keeps the comments, which are the documentation', () => {
    migrate();
    expect(fs.readFileSync(home.options, 'utf8')).toContain("# Answer other players' @ commands.");
  });

  it('says so, naming files', () => {
    migrate();
    const said_ = said.join('\n');
    expect(notesOf(said, 'notices.migration.remotes.one')).toHaveLength(1);
    expect(said_).toContain(home.options);
  });

  it('is safe to run again', () => {
    migrate();
    const after = fs.readFileSync(home.options, 'utf8');
    migrate();
    expect(fs.readFileSync(home.options, 'utf8')).toBe(after);
    expect(
      notesOf(said, 'notices.migration.remotes.one', 'notices.migration.remotes.many')
    ).toEqual([]);
  });

  /*
   * A file that has already been converted and then hand-edited back to having
   * both keys keeps the new one: the old is the dead key, and guessing which
   * the person meant is how a permission gets overwritten.
   */
  it('drops a leftover peers block beside an existing remotes one', () => {
    fs.writeFileSync(
      home.options,
      'automation:\n  peers:\n    enabled: true\n  remotes:\n    enabled: false\n',
      'utf8'
    );
    migrate();
    const automation = parse(fs.readFileSync(home.options, 'utf8')).automation;
    expect(automation.peers).toBeUndefined();
    expect(automation.remotes).toEqual({
      enabled: false,
      party: [...DEFAULT_CONFIG.automation.remotes.party],
      autoJoin: false,
      maxGets: DEFAULT_CONFIG.automation.remotes.maxGets,
      allowRelogAndPanic: false
    });
  });
});

/*
 * The party list ships non-empty, so a file that predates it takes the default
 * and says nothing about why. `reconcileWithTemplate` fills an absent top-level
 * block and never reaches inside one, so nothing else would ever put it there.
 */
describe('the party remotes list is stated in the options file', () => {
  let home: Home;
  let dir: string;
  const said: string[] = [];

  const migrate = (): void =>
    migrateHome({ home, legacyOptions: [], note: (message) => said.push(message) });

  const remotes = (): Record<string, unknown> =>
    (parse(fs.readFileSync(home.options, 'utf8')).automation as Record<string, unknown>)[
      'remotes'
    ] as Record<string, unknown>;

  beforeEach(() => {
    said.length = 0;
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-party-remotes-'));
    home = homeAt(dir);
    fs.mkdirSync(path.dirname(home.options), { recursive: true });
  });

  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('writes the shipped list into a block that has everything else', () => {
    fs.writeFileSync(
      home.options,
      'automation:\n  remotes:\n    enabled: true\n    gangpath: false\n    gang: []\n    players: {}\n',
      'utf8'
    );
    migrate();
    expect(remotes()['party']).toEqual([...DEFAULT_CONFIG.automation.remotes.party]);
    expect(notesOf(said, 'notices.migration.partyRemotesStated')).toHaveLength(1);
  });

  it('puts it where the template does — after the gang, before the players', () => {
    fs.writeFileSync(
      home.options,
      'automation:\n  remotes:\n    enabled: true\n    gang: []\n    players: {}\n',
      'utf8'
    );
    migrate();
    const text = fs.readFileSync(home.options, 'utf8');
    expect(text.indexOf('gang:')).toBeLessThan(text.indexOf('party:'));
    expect(text.indexOf('party:')).toBeLessThan(text.indexOf('players:'));
  });

  it('carries the paragraph that says why a permission list ships non-empty', () => {
    fs.writeFileSync(home.options, 'automation:\n  remotes:\n    enabled: true\n', 'utf8');
    migrate();
    expect(fs.readFileSync(home.options, 'utf8')).toContain('invitation nobody accepted');
  });

  it('leaves a list somebody pruned on purpose alone, and is safe to run again', () => {
    /*
     * Absence is the only thing filled. An empty list is a decision — *my
     * party gets nothing* — and a migration that grew it back every launch
     * would be the "a list the user pruned would grow back" failure
     * `reconcileWithTemplate` refuses by design.
     */
    fs.writeFileSync(
      home.options,
      'automation:\n  remotes:\n    enabled: true\n    party: []\n',
      'utf8'
    );
    migrate();
    expect(remotes()['party']).toEqual([]);
    const after = fs.readFileSync(home.options, 'utf8');
    migrate();
    expect(fs.readFileSync(home.options, 'utf8')).toBe(after);
    expect(notesOf(said, 'notices.migration.partyRemotesStated')).toEqual([]);
  });

  it('never states it in a character file, which is a sparse overlay', () => {
    /*
     * Writing today's default into an overlay pins it against every later
     * change to the list — `peersBecameRemotes`' own rule, a key the old block
     * did not state is not stated by the new one, applied to a value.
     */
    const scope = home.profile('vaelor');
    fs.mkdirSync(scope.dir, { recursive: true });
    fs.writeFileSync(scope.file, 'automation:\n  remotes:\n    enabled: true\n', 'utf8');
    fs.writeFileSync(home.options, 'ui: {}\n', 'utf8');
    migrate();
    expect(fs.readFileSync(scope.file, 'utf8')).not.toContain('party:');
  });

  it('does nothing to a file with no remotes block at all', () => {
    // That one is `reconcileWithTemplate`'s: it copies the whole block, party
    // key and comments and all.
    fs.writeFileSync(home.options, 'ui: {}\n', 'utf8');
    migrate();
    // `ui.rewrites.party` is another migration's and another block's.
    const file = parse(fs.readFileSync(home.options, 'utf8')) as Record<string, unknown>;
    expect(
      (file['automation'] as Record<string, unknown> | undefined)?.['remotes']
    ).toBeUndefined();
  });
});

/*
 * The anonymous session's own account and autoconnect go from the options file
 * with the session that spent them. Nothing in the notice is a value: the file
 * may have held a real password.
 */
describe('the anonymous connection', () => {
  const OPTIONS_WITH = `connection:
  # Where the client dials when nobody is loaded.
  host: orohost
  port: 2427
  autoConnect: true
  login:
    enabled: true
    username: someone
    password: secret-value
    steps:
      - when: 'Please enter your selection'
        send: P
`;

  beforeEach(() => {
    fs.mkdirSync(home.globalDir, { recursive: true });
    fs.writeFileSync(home.options, OPTIONS_WITH, 'utf8');
  });

  it('loses its account and its autoconnect, and keeps the steps', () => {
    migrate();
    const written = parse(fs.readFileSync(home.options, 'utf8'));
    expect(written.connection).toEqual({
      host: 'orohost',
      port: 2427,
      login: {
        steps: [
          // The two `theAccountJoinedTheScript` writes in. Which is the same
          // decision read from the other end: the *values* never belonged in
          // this file, and the *prompts* that ask for them are menus like any
          // other, so the account leaves and the rows naming it arrive.
          { when: 'Please enter your username', send: '{user}' },
          { when: 'Please enter your password', send: '{password}' },
          { when: 'Please enter your selection', send: 'P' }
        ]
      }
    });
  });

  it('keeps the comments, which are the documentation', () => {
    migrate();
    expect(fs.readFileSync(home.options, 'utf8')).toContain('# Where the client dials');
  });

  it('says so, naming the file and never the password', () => {
    migrate();
    const said_ = said.join('\n');
    expect(notesOf(said, 'notices.migration.anonymousConnectionDropped')).toHaveLength(1);
    expect(said_).toContain(home.options);
    expect(said_).not.toContain('secret-value');
    expect(said_).not.toContain('someone');
  });

  it('takes an emptied login block with it', () => {
    fs.writeFileSync(
      home.options,
      'connection:\n  host: orohost\n  login:\n    username: someone\n    password: x\n',
      'utf8'
    );
    migrate();
    expect(parse(fs.readFileSync(home.options, 'utf8')).connection).toEqual({ host: 'orohost' });
  });

  it('is safe to run again', () => {
    migrate();
    const after = fs.readFileSync(home.options, 'utf8');
    migrate();
    expect(fs.readFileSync(home.options, 'utf8')).toBe(after);
    expect(notesOf(said, 'notices.migration.anonymousConnectionDropped')).toEqual([]);
  });

  it('leaves a file that never had them alone', () => {
    fs.writeFileSync(
      home.options,
      'connection:\n  host: orohost\n  login:\n    steps: []\n',
      'utf8'
    );
    migrate();
    expect(notesOf(said, 'notices.migration.anonymousConnectionDropped')).toEqual([]);
  });
});

/*
 * `l` prints the room *and* tells everybody standing in it that this character
 * is looking around — a sentence the client already reads from the other side.
 * On the idle tick that is a beacon every forty-five seconds all evening. A
 * bare Enter prints the same block silently, so the two places the player's
 * own file still names a look have to move with the code, or the change
 * reaches nobody who has already run the client.
 */
describe('the look that told the room', () => {
  // `bank` is already here so `askedTheBankOnEntry`, which runs in the same
  // pass, is a no-op and these read as being about the look alone.
  const ENTRY = `automation:
  onEnterRealm:
    - rm
    - st
    - bank
    - l
  idle:
    # The user's own note about the keep-alive.
    enabled: true
    afterSeconds: 45
    command: l
`;

  const read = (file: string) =>
    parse(fs.readFileSync(file, 'utf8')) as {
      automation: { onEnterRealm: string[]; idle: { command: string } };
    };

  beforeEach(() => {
    fs.mkdirSync(path.dirname(home.options), { recursive: true });
    fs.writeFileSync(home.options, ENTRY, 'utf8');
  });

  it('makes the idle command a bare Enter and drops the closing look', () => {
    migrate();
    const after = read(home.options).automation;
    expect(after.idle.command).toBe('');
    expect(after.onEnterRealm).toEqual(['rm', 'st', 'bank']);
  });

  /* Every character's own file too: a profile overlay states its own, and one
     left behind is a character still announcing itself every idle tick. */
  it('reaches a character that states its own', () => {
    const profile = home.profile('vaelor');
    fs.mkdirSync(profile.dir, { recursive: true });
    fs.writeFileSync(profile.file, 'automation:\n  idle:\n    command: look\n', 'utf8');
    migrate();
    expect(read(profile.file).automation.idle.command).toBe('');
  });

  /* Anything else there is a command somebody chose, and this is not the place
     to have an opinion about it. */
  it('leaves an idle command that is not a look alone', () => {
    fs.writeFileSync(home.options, 'automation:\n  idle:\n    command: exp\n', 'utf8');
    migrate();
    expect(read(home.options).automation.idle.command).toBe('exp');
  });

  /* Only a *trailing* look: one in the middle of the list was put there to
     separate two answers, and removing it changes what the console shows. */
  it('leaves a look in the middle of the entry probe alone', () => {
    fs.writeFileSync(
      home.options,
      'automation:\n  onEnterRealm:\n    - l\n    - bank\n    - st\n',
      'utf8'
    );
    migrate();
    expect(read(home.options).automation.onEnterRealm).toEqual(['l', 'bank', 'st']);
  });

  it('says so, naming the file and no values', () => {
    migrate();
    expect(said.join(' ')).toContain(home.options);
    expect(notesOf(said, 'notices.migration.lookNoLongerBroadcast.one')).toHaveLength(1);
  });

  /* The user's own comments are why this goes through `parseDocument`. */
  it('keeps the notes the user wrote in it, and is safe to run again', () => {
    migrate();
    const after = fs.readFileSync(home.options, 'utf8');
    expect(after).toContain("# The user's own note about the keep-alive.");
    migrate();
    expect(fs.readFileSync(home.options, 'utf8')).toBe(after);
  });
});

/*
 * The world database moving off the character and onto the realm.
 *
 * It was per character because a profile is an overlay and two characters on
 * two realms was the case it existed for — but that reasoning was about the
 * *realm* all along. Two characters on one realm cannot be walking two
 * different maps, so stating it per character was the same answer written out
 * once each, and a third character added afterwards silently got the shipped
 * world while the two beside it walked Paradigm.
 */
describe('the realm owns the world database', () => {
  const realm = (id: string, name: string): string => {
    const scope = home.server(id);
    fs.mkdirSync(scope.dir, { recursive: true });
    fs.writeFileSync(scope.file, `name: ${name}\nhost: orohost\nport: 2427\n`, 'utf8');
    return scope.file;
  };

  const read = (file: string): Record<string, unknown> =>
    parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;

  beforeEach(() => {
    fs.mkdirSync(path.dirname(home.options), { recursive: true });
    fs.writeFileSync(home.options, 'connection:\n  host: orohost\n', 'utf8');
  });

  it('writes what a character stated onto the realm it names, and takes it off the character', () => {
    const server = realm('greatermud-local', 'GreaterMUD (local)');
    const own = profile(
      'vaelor',
      'server: GreaterMUD (local)\nworld:\n  database: /realms/paradigm.mdb\n'
    );

    migrate();

    expect(read(server)['database']).toBe('/realms/paradigm.mdb');
    expect(read(own)['world']).toBeUndefined();
    // And the character is otherwise untouched.
    expect(read(own)['server']).toBe('GreaterMUD (local)');
  });

  /* Every character on that realm now walks it, including the ones that never
     stated a database and were silently on the shipped world. */
  it('reaches a character on the same realm that stated nothing', () => {
    realm('greatermud-local', 'GreaterMUD (local)');
    profile('vaelor', 'server: GreaterMUD (local)\nworld:\n  database: /realms/paradigm.mdb\n');
    const quiet = profile('yang', 'server: GreaterMUD (local)\n');

    migrate();

    expect(read(quiet)['world']).toBeUndefined();
    expect(read(home.server('greatermud-local').file)['database']).toBe('/realms/paradigm.mdb');
  });

  /* A character that says nothing but `world: {}` — an empty block an earlier
     save left behind — has nothing to carry, but the key still goes: with
     `world:` out of the schema it is a key nothing reads. */
  it('clears an empty world block without inventing a database', () => {
    const server = realm('greatermud-local', 'GreaterMUD (local)');
    const own = profile('vaelor', 'server: GreaterMUD (local)\nworld: {}\n');

    migrate();

    expect(read(own)['world']).toBeUndefined();
    expect(read(server)['database']).toBeUndefined();
  });

  /*
   * The options file's own `world:` was the default every character inherited,
   * so dropping it silently would move somebody's whole client onto a different
   * map. It goes under everything a character said.
   */
  it('falls back to the client-wide default for a realm nobody named one for', () => {
    fs.writeFileSync(
      home.options,
      'connection:\n  host: orohost\nworld:\n  database: /realms/global.mdb\n',
      'utf8'
    );
    const stated = realm('greatermud-local', 'GreaterMUD (local)');
    const quiet = realm('greatermud-test', 'GreaterMUD (test)');
    profile('vaelor', 'server: GreaterMUD (local)\nworld:\n  database: /realms/paradigm.mdb\n');

    migrate();

    expect(read(stated)['database']).toBe('/realms/paradigm.mdb');
    expect(read(quiet)['database']).toBe('/realms/global.mdb');
    expect(read(home.options)['world']).toBeUndefined();
  });

  /* Nothing is overwritten: a realm that already names a map keeps it, and the
     character's copy is dropped rather than fought over. */
  it('leaves a realm that already states one alone', () => {
    const scope = home.server('greatermud-local');
    fs.mkdirSync(scope.dir, { recursive: true });
    fs.writeFileSync(
      scope.file,
      'name: GreaterMUD (local)\nhost: orohost\ndatabase: /realms/chosen.mdb\n',
      'utf8'
    );
    profile('vaelor', 'server: GreaterMUD (local)\nworld:\n  database: /realms/other.mdb\n');

    migrate();

    expect(read(scope.file)['database']).toBe('/realms/chosen.mdb');
  });

  /* The paragraph that explains it goes beside the key, because in these files
     the comments are the documentation. */
  it('writes the reason beside the path', () => {
    const server = realm('greatermud-local', 'GreaterMUD (local)');
    profile('vaelor', 'server: GreaterMUD (local)\nworld:\n  database: /realms/paradigm.mdb\n');

    migrate();

    expect(fs.readFileSync(server, 'utf8')).toContain('two different maps');
  });

  /* Counts and no paths at all: this one would otherwise be printing a database
     path out of somebody's own file. */
  it('says so, in counts', () => {
    realm('greatermud-local', 'GreaterMUD (local)');
    profile('vaelor', 'server: GreaterMUD (local)\nworld:\n  database: /realms/paradigm.mdb\n');

    migrate();

    expect(notesOf(said, 'notices.migration.realmOwnsDatabase.one')).toHaveLength(1);
    expect(said.join(' ')).not.toContain('/realms/paradigm.mdb');
  });

  /* Idempotent: the migration runs on every launch, and the second pass has
     nothing left to match. */
  it('does nothing on a second run', () => {
    const server = realm('greatermud-local', 'GreaterMUD (local)');
    profile('vaelor', 'server: GreaterMUD (local)\nworld:\n  database: /realms/paradigm.mdb\n');

    migrate();
    const after = fs.readFileSync(server, 'utf8');
    migrate();

    expect(fs.readFileSync(server, 'utf8')).toBe(after);
    expect(said).toEqual([]);
  });

  /* A character that names no realm at all is reported and skipped everywhere
     else; here it simply has nowhere to put its database, and the key still
     goes rather than being left for something that no longer reads it. */
  it('drops the key from a character whose realm cannot be found', () => {
    const own = profile('vaelor', 'world:\n  database: /realms/paradigm.mdb\n');

    migrate();

    expect(read(own)?.['world']).toBeUndefined();
  });
});

/*
 * A shop's stock became the realm's rather than each character's, so the rows
 * already written into every character's own file have to move — otherwise the
 * running client looks for them in the realm file, does not find them, and the
 * first character to type `list` learns the same counter a second time. Which
 * is the complaint the whole change answers.
 */
describe('what shops stock moved into the realm’s own record', () => {
  const stock = (command: string) => ({
    reason: 'unknown-stock',
    from: '1/3302',
    fromName: "Jorah's Plate/Scale",
    command,
    to: null,
    name: command,
    exits: [],
    at: 1_700_000_000_000
  });

  const exit = {
    reason: 'unknown-exit',
    from: '1/10',
    fromName: 'Cliff Top',
    command: 'jump cliff',
    to: '1/12',
    name: 'Narrow Ledge',
    exits: ['u'],
    at: 1_700_000_000_000
  };

  /** One character's memory file, as the client would have written it. */
  function wrote(who: string, discoveries: unknown[], realm = 'gmud.mdb'): string {
    const file = home.state('memory', `${who}.json`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ version: 1, realm, discoveries }), 'utf8');
    return file;
  }

  const read = (file: string) =>
    (
      JSON.parse(fs.readFileSync(file, 'utf8')) as { discoveries: Array<{ command: string }> }
    ).discoveries.map((entry) => entry.command);

  it('moves the stock across and leaves the exits where they are', () => {
    const own = wrote('vaelor', [exit, stock('black plate leggings')]);
    migrate();

    expect(read(own)).toEqual(['jump cliff']);
    expect(read(home.state('memory', 'realm-gmud.mdb.json'))).toEqual(['black plate leggings']);
    expect(
      notesOf(
        said,
        'notices.migration.shopStockShared.one',
        'notices.migration.shopStockShared.many'
      )
    ).toHaveLength(1);
  });

  /*
   * Four characters that each learned the same counter must not write four
   * identical rows into one file — the store would drop three on the next load
   * anyway, and a record that grows by three every migration is one nobody can
   * read.
   */
  it('folds what several characters each learned into one row', () => {
    wrote('vaelor', [stock('black plate boots')]);
    wrote('soul', [stock('black plate boots'), stock('eagle helm')]);
    migrate();

    expect(read(home.state('memory', 'realm-gmud.mdb.json')).sort()).toEqual([
      'black plate boots',
      'eagle helm'
    ]);
  });

  /* Two realms are two records: the room numbers do not mean the same places. */
  it('keeps two realms apart', () => {
    wrote('vaelor', [stock('black plate boots')], 'gmud.mdb');
    wrote('other', [stock('bronze helm')], 'stock.mdb');
    migrate();

    expect(read(home.state('memory', 'realm-gmud.mdb.json'))).toEqual(['black plate boots']);
    expect(read(home.state('memory', 'realm-stock.mdb.json'))).toEqual(['bronze helm']);
  });

  /* Every mutation path is safely retryable — the standing rule. */
  it('does nothing the second time', () => {
    wrote('vaelor', [exit, stock('black plate leggings')]);
    migrate();
    const first = said.length;
    migrate();

    expect(said).toHaveLength(0);
    expect(first).toBeGreaterThan(0);
    expect(read(home.state('memory', 'realm-gmud.mdb.json'))).toEqual(['black plate leggings']);
  });

  it('says nothing when no character learned a shop', () => {
    wrote('vaelor', [exit]);
    migrate();
    expect(
      notesOf(
        said,
        'notices.migration.shopStockShared.one',
        'notices.migration.shopStockShared.many'
      )
    ).toEqual([]);
    expect(fs.existsSync(home.state('memory', 'realm-gmud.mdb.json'))).toBe(false);
  });
});

/*
 * The blocks and keys 2026-09-01 added, written into the file the player owns:
 * `reconcileWithTemplate` never reaches inside `automation:`, so without this
 * a setting the screens can edit was invisible in the file that documents it.
 */
describe('the conversation log stated in logging:', () => {
  const readLogging = (): Record<string, unknown> =>
    (parse(fs.readFileSync(home.options, 'utf8')) as { logging: Record<string, unknown> }).logging;

  beforeEach(() => {
    fs.mkdirSync(path.dirname(home.options), { recursive: true });
    fs.writeFileSync(
      home.options,
      'logging:\n  # My note.\n  enabled: true\n  fights: true\n',
      'utf8'
    );
  });

  it('states the pair at its defaults, keeps the note, and is idempotent', () => {
    migrate();
    expect(readLogging()).toEqual({
      enabled: true,
      fights: true,
      conversations: true,
      conversationDays: 365,
      keepDays: 7,
      // Todo 80: MegaMUD's DelPlayers, after conversationDays.
      playerDays: 90
    });
    const once = fs.readFileSync(home.options, 'utf8');
    expect(once).toContain('# My note.');
    expect(once).toContain("Talk card's conversation history");
    migrate();
    expect(fs.readFileSync(home.options, 'utf8')).toBe(once);
  });

  it('never overwrites a key the user already stated', () => {
    fs.writeFileSync(home.options, 'logging:\n  conversations: false\n', 'utf8');
    migrate();
    expect(readLogging()).toEqual({
      conversations: false,
      conversationDays: 365,
      keepDays: 7,
      playerDays: 90
    });
  });
});

/*
 * The escape stops naming a command the server does not have.
 *
 * `flee` was never in the realm's 94-command dispatch table, and the wire said
 * so eleven times in seventy seconds while a character died standing still
 * (`logs/2026-09-02_21-04-28_festus.mudcap.jsonl`). What makes this a migration
 * rather than a rename is that `normalizeConfig` ignores a key it does not
 * know: left alone, a file still saying `flee:` would silently revert to the
 * shipped defaults, so somebody who had switched running away **on** would have
 * it switched off by the fix.
 */
describe('the escape becomes a direction', () => {
  const stated = (body: string): void => {
    fs.mkdirSync(path.dirname(home.options), { recursive: true });
    fs.writeFileSync(home.options, body, 'utf8');
  };
  const safety = (): Record<string, Record<string, unknown>> =>
    (
      parse(fs.readFileSync(home.options, 'utf8')) as {
        automation: { safety: Record<string, Record<string, unknown>> };
      }
    ).automation.safety;

  it('renames the block in place and keeps every value on it', () => {
    stated(`automation:
  safety:
    flee:
      enabled: true
      belowHealth: 0.5
      whenOutnumbered: 3
      strategy: reverse-step
      safeHavenRoom: 'Newhaven, Town Gates 1/2150'
`);
    migrate();
    expect(safety()['flee']).toBeUndefined();
    expect(safety()['retreat']).toEqual({
      enabled: true,
      belowHealth: 0.5,
      whenOutnumbered: 3,
      // Both retired spellings named the word; both become the one that walks.
      strategy: 'step-back',
      safeHavenRoom: 'Newhaven, Town Gates 1/2150'
    });
  });

  it('carries the other retired strategy across too', () => {
    stated('automation:\n  safety:\n    flee:\n      strategy: flee\n');
    migrate();
    expect(safety()['retreat']?.['strategy']).toBe('step-back');
  });

  /* `safe-haven` always walked. It is the one thing in the old block that worked. */
  it('leaves the haven strategy exactly as it was', () => {
    stated('automation:\n  safety:\n    flee:\n      strategy: safe-haven\n');
    migrate();
    expect(safety()['retreat']?.['strategy']).toBe('safe-haven');
  });

  it('renames the pvp reaction with it', () => {
    stated('automation:\n  safety:\n    pvp:\n      action: flee\n');
    migrate();
    expect(safety()['pvp']?.['action']).toBe('retreat');
    // Said, by the matcher the file that never said it is checked with.
    expect(
      notesOf(
        said,
        'notices.migration.escapeIsADirection.one',
        'notices.migration.escapeIsADirection.many'
      )
    ).toHaveLength(1);
  });

  /* Whatever the person wrote above the block is theirs, and the block does not
     move: the pair is renamed in place rather than deleted and re-added. */
  it('keeps the comment the person wrote above it', () => {
    stated(`automation:
  safety:
    # Mine. Do not touch.
    flee:
      enabled: true
`);
    migrate();
    expect(fs.readFileSync(home.options, 'utf8')).toContain('# Mine. Do not touch.');
  });

  /* Two blocks disagreeing about whether a character runs away is not something
     to resolve by guessing; the new one stands and the dead key goes. */
  it('drops the old key outright when both are stated', () => {
    stated(`automation:
  safety:
    flee:
      enabled: true
    retreat:
      enabled: false
`);
    migrate();
    expect(safety()['flee']).toBeUndefined();
    expect(safety()['retreat']).toEqual({ enabled: false });
  });

  it('says nothing about a file that never said it', () => {
    stated('automation:\n  safety:\n    retreat:\n      enabled: true\n');
    migrate();
    // Other steps in the chain still write to this file, so what is asserted is
    // that *this* one reported nothing — a migration that claims to have
    // changed something it did not is the failure the notices exist to prevent.
    expect(
      notesOf(
        said,
        'notices.migration.escapeIsADirection.one',
        'notices.migration.escapeIsADirection.many'
      )
    ).toEqual([]);
    expect(safety()['retreat']).toEqual({ enabled: true });
  });

  /*
   * And the prose, which is the other half of the file somebody reads. An
   * earlier template wrote paragraphs recommending the word by name; a comment
   * left saying *`flee` is the escape that works* is documentation for a
   * command that does nothing, in the file you edit to decide how you run away.
   */
  it('refreshes a comment that still recommends it, from the template', () => {
    stated(`automation:
  enabled: false
  # Running away outranks fighting. \`flee\` is proposed in the emergency band.
  combat:
    enabled: false
`);
    migrate(true);
    const written = fs.readFileSync(home.options, 'utf8');
    expect(written.split('\n').filter((l) => /flee/i.test(l))).toEqual([]);
    expect(written).toContain('Running away outranks fighting');
  });

  /*
   * Todo 847: a file laid out like the template has the paragraph above
   * `safety:` that names `flee` to say there is no such command. `yaml` files
   * it on the map, the redistribution moved it, and the next read put it back,
   * so every start wrote the file, left a backup and said so again.
   */
  it('moves an old paragraph on a block once, and not again', () => {
    stated(`automation:
  safety:
    # Running away. \`flee\` is the escape that works.
    retreat:
      enabled: true
`);
    const notes = (): string[] =>
      notesOf(
        said,
        'notices.migration.escapeIsADirection.one',
        'notices.migration.escapeIsADirection.many'
      );
    migrate(true);
    expect(notes()).toHaveLength(1);
    const written = fs.readFileSync(home.options, 'utf8');
    expect(written).not.toContain('is the escape that works');
    migrate(true);
    expect(notes()).toEqual([]);
    expect(fs.readFileSync(home.options, 'utf8')).toBe(written);
  });

  it('leaves the template’s own paragraphs where they are, run after run', () => {
    fs.mkdirSync(path.dirname(home.options), { recursive: true });
    fs.copyFileSync(path.resolve('resources/config/default.yaml'), home.options);
    fs.copyFileSync(path.resolve('resources/config/internal.yaml'), home.internal);
    migrate(true);
    const options = fs.readFileSync(home.options, 'utf8');
    const internal = fs.readFileSync(home.internal, 'utf8');
    for (const name of fs.readdirSync(path.dirname(home.options)))
      if (name.endsWith('.bak')) fs.rmSync(path.join(path.dirname(home.options), name));
    for (const name of fs.readdirSync(path.dirname(home.internal)))
      if (name.endsWith('.bak')) fs.rmSync(path.join(path.dirname(home.internal), name));
    const files = fs.readdirSync(path.dirname(home.options));
    const beside = fs.readdirSync(path.dirname(home.internal));
    migrate(true);
    expect(fs.readFileSync(home.options, 'utf8')).toBe(options);
    expect(fs.readFileSync(home.internal, 'utf8')).toBe(internal);
    expect(fs.readdirSync(path.dirname(home.options))).toEqual(files);
    expect(fs.readdirSync(path.dirname(home.internal))).toEqual(beside);
    expect(
      notesOf(
        said,
        'notices.migration.escapeIsADirection.one',
        'notices.migration.escapeIsADirection.many',
        'notices.migration.escapeSettle'
      )
    ).toEqual([]);
  });
});

describe('the new automation settings', () => {
  const OPTIONS = `automation:
  # The user's own note.
  enabled: true
  safety:
    retreat:
      enabled: false
  party:
    assistLeader: false
  spells:
    attack: ''
`;

  const read = (file: string): Record<string, Record<string, unknown>> =>
    (parse(fs.readFileSync(file, 'utf8')) as { automation: Record<string, never> }).automation;

  beforeEach(() => {
    fs.mkdirSync(path.dirname(home.options), { recursive: true });
    fs.writeFileSync(home.options, OPTIONS, 'utf8');
  });

  it('states the two new blocks and the in-block keys, at their defaults', () => {
    migrate();
    const automation = read(home.options);
    // `worthless` arrives with `statedTheEntityPredicates`, which runs after
    // this one and fills the same block — the two are asserted separately.
    expect(automation['drop']).toMatchObject({
      enabled: false,
      items: [],
      whenEncumbered: false
    });
    expect(automation['banking']).toEqual({
      autoDeposit: false,
      // Added by `statedTheEntityPredicates` in the same run (todo 00), at the
      // default that keeps what the file was already doing.
      bank: 0,
      depositThresholdCopper: 50_000,
      keepCopper: 500
    });
    expect(automation['safety']?.['pvp']).toEqual({ notifyGang: false, action: 'none' });
    expect(automation['party']?.['defendParty']).toBe(false);
    expect(automation['spells']).toMatchObject({
      areaAttack: '',
      areaMinMobs: 3,
      areaMinMana: 0.35,
      notifyPartyOnWearOff: false
    });
  });

  it('never overwrites a key the user already stated', () => {
    fs.writeFileSync(
      home.options,
      'automation:\n  drop:\n    enabled: true\n    items: [rusty sword]\n',
      'utf8'
    );
    migrate();
    expect(read(home.options)['drop']).toMatchObject({ enabled: true, items: ['rusty sword'] });
  });

  /*
   * A profile gets the in-block keys only where it already states the block —
   * the options file is what is inherited, and writing whole default blocks
   * into every profile would freeze today's defaults into each.
   */
  it('reaches inside a profile block that is stated, and adds no new blocks to one', () => {
    const profile = home.profile('vaelor');
    fs.mkdirSync(profile.dir, { recursive: true });
    fs.writeFileSync(profile.file, "automation:\n  spells:\n    attack: 'ma'\n", 'utf8');
    migrate();
    const automation = read(profile.file);
    expect(automation['spells']).toMatchObject({ attack: 'ma', areaMinMobs: 3 });
    expect(automation['drop']).toBeUndefined();
    expect(automation['banking']).toBeUndefined();
    expect(automation['safety']).toBeUndefined();
  });

  /*
   * The ways and places routes keep out of (todo 806): the shipped words into
   * a stated `movement:` block, with the paragraph, and a list the user has
   * written — an empty one included — left as it is.
   */
  it('states what routes keep out of in a movement block, and keeps a stated list', () => {
    fs.writeFileSync(home.options, 'automation:\n  movement:\n    sneak: false\n', 'utf8');
    const profile = home.profile('vaelor');
    fs.mkdirSync(profile.dir, { recursive: true });
    fs.writeFileSync(profile.file, 'automation:\n  movement:\n    keepOutOf: []\n', 'utf8');
    migrate();
    expect(read(home.options)['movement']?.['keepOutOf']).toEqual([
      'vortex',
      'Negative Power Plane'
    ]);
    expect(fs.readFileSync(home.options, 'utf8')).toContain('routes keep out of');
    expect(read(profile.file)['movement']?.['keepOutOf']).toEqual([]);
  });

  it('keeps the notes the user wrote, says so once, and is idempotent', () => {
    migrate();
    const once = fs.readFileSync(home.options, 'utf8');
    expect(once).toContain("The user's own note");
    expect(notesOf(said, 'notices.migration.newAutomationStated.one')).toHaveLength(1);
    migrate();
    expect(fs.readFileSync(home.options, 'utf8')).toBe(once);
  });
});

describe('the settings the entities made possible', () => {
  const read = (file: string): Record<string, Record<string, unknown>> =>
    (parse(fs.readFileSync(file, 'utf8')) as { automation: Record<string, never> }).automation;

  const write = (spells: string): void => {
    fs.mkdirSync(path.dirname(home.options), { recursive: true });
    fs.writeFileSync(home.options, `automation:\n${spells}`, 'utf8');
  };

  /* All off, so nothing about how the client behaves changes — what changes is
     that the file says the settings exist. */
  it('states the three at their defaults', () => {
    write('  loot:\n    coins: true\n  drop:\n    enabled: true\n');
    migrate();
    const automation = read(home.options);
    expect(automation['loot']).toMatchObject({ coins: true, minPrice: 0, maxEncumbrance: 0 });
    expect(automation['drop']).toMatchObject({ enabled: true, worthless: false });
    expect(notesOf(said, 'notices.migration.entityPredicates.one')).toHaveLength(1);
  });

  /*
   * All five denominations, because that is what `coins: true` alone has always
   * meant — the migration must not quietly stop a character picking up copper.
   */
  it('states the cash settings so that nothing about looting changes', () => {
    write('  loot:\n    coins: true\n');
    migrate();
    expect(read(home.options)['loot']).toMatchObject({
      coins: true,
      coinKinds: ['runic', 'platinum', 'gold', 'silver', 'copper'],
      stopAtGrade: 'never',
      convertWith: '',
      convertAt: 'never'
    });
  });

  it('never overwrites what the file already states, and is idempotent', () => {
    write('  loot:\n    minPrice: 500\n  drop:\n    worthless: true\n');
    migrate();
    expect(read(home.options)['loot']).toMatchObject({ minPrice: 500 });
    expect(read(home.options)['drop']).toMatchObject({ worthless: true });
    const once = fs.readFileSync(home.options, 'utf8');
    migrate();
    expect(fs.readFileSync(home.options, 'utf8')).toBe(once);
  });

  /*
   * Reaching inside a block that is not there would be the migration inventing
   * configuration. Tested on a *profile*, because the options file legitimately
   * gains a whole `drop:` block from `statedTheNewAutomation` — a profile that
   * never mentioned one inherits it and is left alone.
   */
  it('adds nothing to a profile that states neither block', () => {
    write('  enabled: true\n');
    const profile = home.profile('vaelor');
    fs.mkdirSync(profile.dir, { recursive: true });
    fs.writeFileSync(profile.file, 'automation:\n  enabled: true\n', 'utf8');
    migrate();
    const automation = read(profile.file);
    expect(automation['loot']).toBeUndefined();
    expect(automation['drop']).toBeUndefined();
  });
});

describe('the heal became two spells and gained a ceiling', () => {
  const read = (file: string): Record<string, unknown> =>
    (
      parse(fs.readFileSync(file, 'utf8')) as {
        automation: { spells: Record<string, unknown> };
      }
    ).automation.spells;

  const write = (file: string, spells: string): void => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `automation:\n  spells:\n${spells}`, 'utf8');
  };

  /*
   * The seed is the whole reason this runs at migration time rather than being
   * left to the defaults: a file that was healing the party was doing it with
   * `heal`, so switching party healing off silently would be the migration
   * changing behaviour rather than preserving it.
   */
  it('carries the old single spell into the party field where the party was being healed', () => {
    write(home.options, "    heal: 'minor healing'\n    healParty: true\n");
    migrate();
    expect(read(home.options)).toMatchObject({
      heal: 'minor healing',
      healPartyWith: 'minor healing',
      healTo: 0
    });
  });

  /*
   * And not otherwise: a spell copied into a file with party healing off would
   * arm the party heal the moment somebody pressed the toolbar toggle, with a
   * spell they never chose for it.
   */
  it('leaves the party field blank where the party was not being healed', () => {
    write(home.options, "    heal: 'way of the swan'\n    healParty: false\n");
    migrate();
    expect(read(home.options)).toMatchObject({ heal: 'way of the swan', healPartyWith: '' });
  });

  /* 0 is the single cast at the threshold, which is what the client did
     before the pair existed — so nothing about it changes on migration. */
  it('adds the ceiling at the value that preserves today’s behaviour', () => {
    write(home.options, "    heal: ''\n");
    migrate();
    expect(read(home.options)['healTo']).toBe(0);
  });

  it('never overwrites what the file already states', () => {
    write(home.options, "    healPartyWith: 'mend'\n    healTo: 0.8\n");
    migrate();
    expect(read(home.options)).toMatchObject({ healPartyWith: 'mend', healTo: 0.8 });
  });

  it('reaches a profile that states the block, says so once, and is idempotent', () => {
    write(home.options, "    heal: ''\n");
    const profile = home.profile('vaelor');
    write(profile.file, "    heal: 'godheal'\n    healParty: true\n");
    migrate();
    expect(read(profile.file)).toMatchObject({ healPartyWith: 'godheal' });
    const once = fs.readFileSync(home.options, 'utf8');
    expect(
      notesOf(said, 'notices.migration.healSplit.one', 'notices.migration.healSplit.many')
    ).toHaveLength(1);
    migrate();
    expect(fs.readFileSync(home.options, 'utf8')).toBe(once);
  });

  /* A file with no spells block at all is left to the template, which fills a
     whole missing block; reaching inside one that is not there would be the
     migration inventing configuration. */
  it('leaves a file that states no spells block alone', () => {
    fs.mkdirSync(path.dirname(home.options), { recursive: true });
    fs.writeFileSync(home.options, 'automation:\n  enabled: true\n', 'utf8');
    migrate();
    const automation = (
      parse(fs.readFileSync(home.options, 'utf8')) as { automation: Record<string, unknown> }
    ).automation;
    expect(automation['spells']).toBeUndefined();
  });
});

/*
 * Resting gained a ceiling, because casting turns out to break a rest — see
 * `statedTheRestCeiling`. Written at 0, which is the single sit-down this
 * client has always done, so what changes is that the file says the setting
 * exists rather than how anything behaves.
 */
describe('the resting ceiling', () => {
  const read = (file: string): Record<string, unknown> =>
    (
      parse(fs.readFileSync(file, 'utf8')) as {
        automation: { health: Record<string, unknown> };
      }
    ).automation.health;

  const write = (file: string, health: string): void => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `automation:\n  health:\n${health}`, 'utf8');
  };

  it('adds it at the value that preserves today’s behaviour', () => {
    write(home.options, '    restBelow: 0.5\n');
    migrate();
    expect(read(home.options)).toMatchObject({ restBelow: 0.5, restTo: 0 });
  });

  /* Beside its partner, because the two are one pair: a ceiling filed under the
     potions reads as a third unrelated threshold. */
  it('puts it directly after the floor it belongs to', () => {
    write(home.options, '    restBelow: 0.5\n    meditateBelow: 0.2\n');
    migrate();
    const keys = Object.keys(read(home.options));
    expect(keys.indexOf('restTo')).toBe(keys.indexOf('restBelow') + 1);
  });

  it('never overwrites what the file already states', () => {
    write(home.options, '    restBelow: 0.5\n    restTo: 0.9\n');
    migrate();
    expect(read(home.options)['restTo']).toBe(0.9);
  });

  it('reaches a profile that states the block, says so once, and is idempotent', () => {
    write(home.options, '    restBelow: 0\n');
    const profile = home.profile('festus');
    write(profile.file, '    restBelow: 0.5\n');
    migrate();
    expect(read(profile.file)).toMatchObject({ restBelow: 0.5, restTo: 0 });
    const once = fs.readFileSync(home.options, 'utf8');
    expect(
      notesOf(said, 'notices.migration.restCeiling.one', 'notices.migration.restCeiling.many')
    ).toHaveLength(1);
    migrate();
    expect(fs.readFileSync(home.options, 'utf8')).toBe(once);
  });

  /* A file with no health block is left to the template, which fills a whole
     missing block; reaching inside one that is not there would be the migration
     inventing configuration. */
  it('leaves a file that states no health block alone', () => {
    fs.mkdirSync(path.dirname(home.options), { recursive: true });
    fs.writeFileSync(home.options, 'automation:\n  enabled: true\n', 'utf8');
    migrate();
    const automation = (
      parse(fs.readFileSync(home.options, 'utf8')) as { automation: Record<string, unknown> }
    ).automation;
    expect(automation['health']).toBeUndefined();
  });
});

/*
 * Resting before a trap (`statedTheTrapRest`, todo 01, 2026-09-10): the same
 * gap the ceiling filled, one key along — a figure inside a block the file
 * already states reaches nobody through the template, and a setting nobody's
 * file names is one nobody finds.
 */
describe('resting before a trap', () => {
  const read = (file: string): Record<string, unknown> =>
    (
      parse(fs.readFileSync(file, 'utf8')) as {
        automation: { health: Record<string, unknown> };
      }
    ).automation.health;

  const write = (file: string, health: string): void => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `automation:\n  health:\n${health}`, 'utf8');
  };

  it('adds it at the shipped figure, directly after the ceiling', () => {
    write(home.options, '    restBelow: 0.5\n    restTo: 0.7\n    meditateBelow: 0.2\n');
    migrate();
    const health = read(home.options);
    expect(health['restBeforeTraps']).toBe(0.45);
    const keys = Object.keys(health);
    expect(keys.indexOf('restBeforeTraps')).toBe(keys.indexOf('restTo') + 1);
  });

  it('never overwrites what the file already states', () => {
    write(home.options, '    restBelow: 0.5\n    restBeforeTraps: 0.2\n');
    migrate();
    expect(read(home.options)['restBeforeTraps']).toBe(0.2);
  });

  it('reaches a profile, says so once, and is idempotent', () => {
    write(home.options, '    restBelow: 0\n');
    const profile = home.profile('festus');
    write(profile.file, '    restBelow: 0.5\n');
    migrate();
    expect(read(profile.file)).toMatchObject({
      restBelow: 0.5,
      restBeforeTraps: 0.45,
      restNextDoor: true,
      restNextDoorMinutes: DEFAULT_CONFIG.automation.health.restNextDoorMinutes,
      // Written by `statedTheNewAutomation` in the same run, at the default.
      useWards: true,
      // And by `theManaPairRests`: off, but Use Meditate at its default (todo 50).
      restBelowMana: 0,
      restToMana: 0,
      useMeditate: true,
      meditateFirst: false,
      // And by `statedTheRestSpell`, empty.
      restSpell: ''
    });
    const once = fs.readFileSync(profile.file, 'utf8');
    expect(
      notesOf(said, 'notices.migration.trapRest.one', 'notices.migration.trapRest.many')
    ).toHaveLength(1);
    migrate();
    expect(fs.readFileSync(profile.file, 'utf8')).toBe(once);
  });
});

/*
 * `restIsOnePair`. The loop's own health pair folds into the resting one, and
 * the user's numbers are carried across rather than discarded: a file that set
 * `loopPauseBelow` chose that figure deliberately, and dropping the key would
 * silently move the lap's floor.
 */
describe('the loop pause pair folded into the resting pair', () => {
  const read = (file: string): Record<string, unknown> =>
    (
      parse(fs.readFileSync(file, 'utf8')) as {
        automation: { health: Record<string, unknown> };
      }
    ).automation.health;

  const write = (file: string, health: string): void => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `automation:\n  health:\n${health}`, 'utf8');
  };

  it('carries the figures across into an absent rest pair', () => {
    write(home.options, '    loopPauseBelow: 0.6\n    loopResumeAt: 0.9\n');
    migrate();
    expect(read(home.options)).toEqual({
      restBelow: 0.6,
      restTo: 0.9,
      restBeforeTraps: 0.45,
      restNextDoor: true,
      restNextDoorMinutes: DEFAULT_CONFIG.automation.health.restNextDoorMinutes,
      // Written by `statedTheNewAutomation` in the same run, at the default.
      useWards: true,
      // And by `theManaPairRests`: off, but Use Meditate at its default (todo 50).
      restBelowMana: 0,
      restToMana: 0,
      useMeditate: true,
      meditateFirst: false,
      // And by `statedTheRestSpell`, empty.
      restSpell: '',
      autoRest: true
    });
  });

  /* The rest pair wins where both are stated: it is the one the settings screen
     has always drawn under "Rest If Below", so it is the half a person is more
     likely to have set on purpose. Overwriting it to preserve a figure they can
     no longer reach would change a setting they can see. */
  it('leaves a stated rest pair alone and drops the retired keys', () => {
    write(
      home.options,
      '    restBelow: 0.5\n    restTo: 0.75\n    loopPauseBelow: 0.6\n    loopResumeAt: 0.9\n'
    );
    migrate();
    expect(read(home.options)).toEqual({
      restBelow: 0.5,
      restTo: 0.75,
      restBeforeTraps: 0.45,
      restNextDoor: true,
      restNextDoorMinutes: DEFAULT_CONFIG.automation.health.restNextDoorMinutes,
      // Written by `statedTheNewAutomation` in the same run, at the default.
      useWards: true,
      // And by `theManaPairRests`: off, but Use Meditate at its default (todo 50).
      restBelowMana: 0,
      restToMana: 0,
      useMeditate: true,
      meditateFirst: false,
      // And by `statedTheRestSpell`, empty.
      restSpell: '',
      autoRest: true
    });
  });

  it('folds each half independently', () => {
    write(home.options, '    restBelow: 0.5\n    loopResumeAt: 0.9\n');
    migrate();
    expect(read(home.options)).toEqual({
      restBelow: 0.5,
      restTo: 0.9,
      restBeforeTraps: 0.45,
      restNextDoor: true,
      restNextDoorMinutes: DEFAULT_CONFIG.automation.health.restNextDoorMinutes,
      // Written by `statedTheNewAutomation` in the same run, at the default.
      useWards: true,
      // And by `theManaPairRests`: off, but Use Meditate at its default (todo 50).
      restBelowMana: 0,
      restToMana: 0,
      useMeditate: true,
      meditateFirst: false,
      // And by `statedTheRestSpell`, empty.
      restSpell: '',
      autoRest: true
    });
  });

  it('reaches a profile, says so once, and is idempotent', () => {
    write(home.options, '    restBelow: 0.5\n');
    const profile = home.profile('festus');
    write(profile.file, '    loopPauseBelow: 0.6\n    loopResumeAt: 0.9\n');
    migrate();
    expect(read(profile.file)).toEqual({
      restBelow: 0.6,
      restTo: 0.9,
      restBeforeTraps: 0.45,
      restNextDoor: true,
      restNextDoorMinutes: DEFAULT_CONFIG.automation.health.restNextDoorMinutes,
      // Written by `statedTheNewAutomation` in the same run, at the default.
      useWards: true,
      // And by `theManaPairRests`: off, but Use Meditate at its default (todo 50).
      restBelowMana: 0,
      restToMana: 0,
      useMeditate: true,
      meditateFirst: false,
      // And by `statedTheRestSpell`, empty.
      restSpell: '',
      autoRest: true
    });
    const once = fs.readFileSync(profile.file, 'utf8');
    expect(
      notesOf(said, 'notices.migration.restOnePair.one', 'notices.migration.restOnePair.many')
    ).toHaveLength(1);
    migrate();
    expect(fs.readFileSync(profile.file, 'utf8')).toBe(once);
  });

  /* An emptied block reads as a setting somebody meant to fill in, which is the
     same reason `liftLoops` takes `automation:` with it when it empties. */
  /*
   * The fold runs *before* `statedTheRestCeiling`, which is what lets a stated
   * `loopResumeAt` become the ceiling. Run the other way round that migration
   * would write `restTo: 0` first and the fold would discard the figure as
   * already-stated -- so this asserts the ordering by its consequence, which is
   * the only place it is visible.
   */
  it('carries a lone resume figure across before the ceiling is stated', () => {
    write(home.options, '    loopResumeAt: 0.9\n');
    migrate();
    expect(read(home.options)).toMatchObject({ restTo: 0.9 });
  });

  it('leaves a file that states neither retired key alone', () => {
    write(home.options, '    restBelow: 0.5\n');
    migrate();
    expect(read(home.options)).toMatchObject({ restBelow: 0.5 });
  });
});

/*
 * `spells.buffs` and `party.blessings` became one list, `spells.blessings`,
 * with the rows carried across: name, spell and mana floor kept,
 * `intervalSeconds` renamed to `fallbackSeconds` (the same number, doing the
 * same job), and the target recording which list each row came from.
 */
describe('buffs and party blessings became spells.blessings', () => {
  const OPTIONS = `automation:
  # The user's own note.
  spells:
    attack: ''
    buffs:
      - name: armour
        spell: protection
        minMana: 0.3
        intervalSeconds: 600
  party:
    assistLeader: true
    blessings:
      - name: bless
        spell: bless
        intervalSeconds: 300
`;

  const read = (file: string): Record<string, Record<string, unknown>> =>
    (parse(fs.readFileSync(file, 'utf8')) as { automation: Record<string, never> }).automation;

  beforeEach(() => {
    fs.mkdirSync(path.dirname(home.options), { recursive: true });
    fs.writeFileSync(home.options, OPTIONS, 'utf8');
  });

  it('carries both lists into one, in order, and removes the old keys', () => {
    migrate();
    const automation = read(home.options);
    // `inCombat: false` written out on every carried row: the old module
    // refused combat outright, and the new default for self is `true` — a
    // carried row keeps its behaviour rather than gaining the new default.
    // `keyedBlessingsOnSpell` runs in the same pass: the carried rows come
    // out keyed on the spell alone, and only the party row keeps a clock.
    expect(automation['spells']?.['blessings']).toEqual([
      {
        spell: 'protection',
        target: 'self',
        inCombat: false,
        minMana: 0.3
      },
      { spell: 'bless', target: 'party', inCombat: false, fallbackSeconds: 300 }
    ]);
    expect(automation['spells']?.['buffs']).toBeUndefined();
    expect(automation['party']?.['blessings']).toBeUndefined();
    expect(automation['party']?.['assistLeader']).toBe(true);
    expect(
      notesOf(
        said,
        'notices.migration.blessingsMerged.one',
        'notices.migration.blessingsMerged.many'
      )
    ).toHaveLength(1);
  });

  it('renames an empty list too, so the stale key does not linger', () => {
    fs.writeFileSync(home.options, 'automation:\n  spells:\n    buffs: []\n', 'utf8');
    migrate();
    const automation = read(home.options);
    expect(automation['spells']?.['blessings']).toEqual([]);
    expect(automation['spells']?.['buffs']).toBeUndefined();
  });

  it('reaches a profile that states its own', () => {
    const profile = home.profile('vaelor');
    fs.mkdirSync(profile.dir, { recursive: true });
    fs.writeFileSync(
      profile.file,
      'automation:\n  party:\n    blessings:\n      - name: haste\n        spell: haste\n        intervalSeconds: 120\n',
      'utf8'
    );
    migrate();
    const automation = read(profile.file);
    expect(automation['spells']?.['blessings']).toEqual([
      { spell: 'haste', target: 'party', inCombat: false, fallbackSeconds: 120 }
    ]);
    expect(automation['party']?.['blessings']).toBeUndefined();
  });

  it('never overwrites a blessings key the user already stated', () => {
    fs.writeFileSync(
      home.options,
      'automation:\n  spells:\n    blessings: []\n    buffs:\n      - name: armour\n        spell: protection\n',
      'utf8'
    );
    migrate();
    const automation = read(home.options);
    expect(automation['spells']?.['blessings']).toEqual([]);
    // The old key stays: it is the record of what was not carried.
    expect(automation['spells']?.['buffs']).toEqual([{ name: 'armour', spell: 'protection' }]);
  });

  it('keeps the notes, says so once, and is idempotent', () => {
    migrate();
    const once = fs.readFileSync(home.options, 'utf8');
    expect(once).toContain("The user's own note");
    migrate();
    expect(fs.readFileSync(home.options, 'utf8')).toBe(once);
  });

  /*
   * The second step on its own: a file already in the merged shape — rows
   * with a display name, and a clock on every row — is normalised to the
   * spell-keyed shape, and only the party row keeps its clock.
   */
  it('re-keys an already-merged list on the spell and strips the self clock', () => {
    fs.writeFileSync(
      home.options,
      [
        'automation:',
        '  spells:',
        '    blessings:',
        '      - name: armour',
        '        spell: protection',
        '        target: self',
        '        fallbackSeconds: 600',
        '      - name: bless',
        '        spell: bless',
        '        target: party',
        '        fallbackSeconds: 120',
        ''
      ].join('\n'),
      'utf8'
    );
    migrate();
    const automation = read(home.options);
    expect(automation['spells']?.['blessings']).toEqual([
      { spell: 'protection', target: 'self' },
      { spell: 'bless', target: 'party', fallbackSeconds: 120 }
    ]);
    const again = fs.readFileSync(home.options, 'utf8');
    migrate();
    expect(fs.readFileSync(home.options, 'utf8')).toBe(again);
  });
});

/*
 * `autoReconnect`, written into a character's own file at the value it was
 * already running under. The behaviour does not change — absence reads as on —
 * so what this is for is the file *saying so*: a character's file is edited by
 * hand, and a setting reachable only from a form is the invisible-setting
 * failure with the settings screen papering over it.
 */
describe('stating auto-reconnect in a character file', () => {
  const write = (body: string): string => {
    const profile = home.profile('vaelor');
    fs.mkdirSync(profile.dir, { recursive: true });
    fs.writeFileSync(profile.file, body, 'utf8');
    return profile.file;
  };

  it('writes it on, beside the setting it is most confused with, with its paragraph', () => {
    const file = write('name: Vaelor\nserver: GreaterMUD (local)\nautoConnect: false\n');
    migrate();

    const text = fs.readFileSync(file, 'utf8');
    expect(parse(text)).toMatchObject({ autoConnect: false, autoReconnect: true });
    expect(text.indexOf('autoReconnect')).toBeGreaterThan(text.indexOf('autoConnect'));
    expect(text).toContain('a link that dropped');
    expect(
      notesOf(
        said,
        'notices.migration.autoReconnectStated.one',
        'notices.migration.autoReconnectStated.many'
      )
    ).toHaveLength(1);
  });

  it('appends it to a file that never stated autoConnect either', () => {
    const file = write('name: Vaelor\nserver: GreaterMUD (local)\n');
    migrate();
    expect(parse(fs.readFileSync(file, 'utf8'))).toMatchObject({ autoReconnect: true });
  });

  /* A key stays added whatever its value, so somebody who turned it off keeps
     it off — the property `pinTheGearButton`'s list cannot have. */
  it('leaves a character that turned it off alone, and is idempotent', () => {
    const file = write('name: Vaelor\nserver: GreaterMUD (local)\nautoReconnect: false\n');
    migrate();
    expect(parse(fs.readFileSync(file, 'utf8'))['autoReconnect']).toBe(false);

    const once = fs.readFileSync(file, 'utf8');
    migrate();
    expect(fs.readFileSync(file, 'utf8')).toBe(once);
  });

  /* A property of a character, so the options file has no such key to state. */
  it('never touches the options file', () => {
    fs.mkdirSync(home.globalDir, { recursive: true });
    fs.writeFileSync(home.options, 'ui: {}\n', 'utf8');
    migrate();
    expect(fs.readFileSync(home.options, 'utf8')).not.toContain('autoReconnect');
  });
});

/* `lowLives` (todo 07), stated in each character's file beside `autoReconnect`. */
describe('stating the lives a character asks at', () => {
  const write = (body: string): string => {
    const profile = home.profile('vaelor');
    fs.mkdirSync(profile.dir, { recursive: true });
    fs.writeFileSync(profile.file, body, 'utf8');
    return profile.file;
  };

  it("writes the default after autoReconnect, with the template's paragraph", () => {
    const file = write(
      'name: Vaelor\nserver: GreaterMUD (local)\nautoReconnect: true\naccent: amber\n'
    );
    migrate(true);

    const text = fs.readFileSync(file, 'utf8');
    expect(parse(text)).toMatchObject({ autoReconnect: true, lowLives: DEFAULT_LOW_LIVES });
    expect(text.indexOf('lowLives')).toBeGreaterThan(text.indexOf('autoReconnect'));
    expect(text.indexOf('lowLives')).toBeLessThan(text.indexOf('accent'));
    const shipped = fs.readFileSync('resources/config/profile.default.yaml', 'utf8');
    const paragraph = shipped.slice(
      shipped.lastIndexOf('\n\n', shipped.indexOf('lowLives:')),
      shipped.indexOf('lowLives:')
    );
    expect(text).toContain(paragraph.trim());
    expect(
      notesOf(said, 'notices.migration.lowLivesStated.one', 'notices.migration.lowLivesStated.many')
    ).toHaveLength(1);
  });

  it('leaves a stated value alone, and is idempotent', () => {
    const file = write('name: Vaelor\nserver: GreaterMUD (local)\nlowLives: 0\n');
    migrate(true);
    expect(parse(fs.readFileSync(file, 'utf8'))['lowLives']).toBe(0);
    const once = fs.readFileSync(file, 'utf8');
    migrate(true);
    expect(fs.readFileSync(file, 'utf8')).toBe(once);
  });
});

/**
 * The `tuning:` keys added and retired on 2026-09-03, in a file that already
 * has a `tuning:` block — which is every file anybody is running.
 *
 * `reconcileWithTemplate` fills in an absent **top-level** block and never
 * reaches inside one, so these four reached nobody. The defaults still applied,
 * so nothing behaved wrongly; what was wrong is that `internal.yaml` exists so
 * that a number can be changed without waiting for a release, and four numbers
 * nobody can find in it are four numbers nobody can change.
 */
describe('the tuning keys 2026-09-03 added and retired', () => {
  const EXISTING = `tuning:
  net:
    connectTimeoutMs: 15000

  parse:
    # A note the user wrote about their own realm.
    maxPendingMoves: 12

  combat:
    movePendingMs: 8000
    roundMs: 100

  tally:
    markMs: 60000
    markLimit: 16

  view:
    clockTickMs: 1000
`;

  const tuning = (): Record<string, Record<string, number>> =>
    (parse(fs.readFileSync(home.internal, 'utf8')) as { tuning: Record<string, never> }).tuning;

  beforeEach(() => {
    fs.mkdirSync(path.dirname(home.internal), { recursive: true });
    fs.writeFileSync(home.internal, EXISTING, 'utf8');
  });

  it('writes the whole reconnect group in, at the shipped values', () => {
    migrate();
    expect(tuning()['reconnect']).toEqual(DEFAULT_INTERNAL.tuning.reconnect);
  });

  it('writes the two new keys into the blocks that already state them', () => {
    migrate();
    expect(tuning()['parse']?.['staleMoveMs']).toBe(DEFAULT_INTERNAL.tuning.parse.staleMoveMs);
    expect(tuning()['view']?.['rateFloorMs']).toBe(DEFAULT_INTERNAL.tuning.view.rateFloorMs);
  });

  /*
   * The eight this file had fallen behind by, caught on review 2026-09-23.
   *
   * Each was stated in the shipped template and read through `tuning()`, so
   * nothing behaved wrongly — and each was absent from every `internal.yaml`
   * anybody was running, because `reconcileWithTemplate` fills in an absent
   * top-level block and never reaches inside `tuning:`. Eight numbers
   * documented in a file nobody's copy contained, which is the one thing this
   * file exists not to be.
   *
   * Listed by name rather than swept out of `TUNING_DEFAULTS`: a sweep over
   * the whole shape would demand this migration rebuild every key a user's
   * file has held since it was first copied, which is `reconcileWithTemplate`'s
   * job and not this one's.
   */
  it('writes in the keys added after the last pass', () => {
    // Shaped like a real file rather than the six-group fixture above: this
    // machine's own states `spells:`, `view:`, `world:` and `walk:` and no
    // `remotes:`, which is the case the group-then-key pair exists for.
    fs.writeFileSync(
      home.internal,
      `${EXISTING}
  spells:
    blessRetryMs: 4000

  world:
    wallCost: 100000

  walk:
    holdMs: 1500
`,
      'utf8'
    );
    migrate();
    const file = tuning();
    expect(file['spells']?.['healRequestMs']).toBe(DEFAULT_INTERNAL.tuning.spells.healRequestMs);
    expect(file['remotes']?.['healAskAgainMs']).toBe(
      DEFAULT_INTERNAL.tuning.remotes.healAskAgainMs
    );
    // Written by an earlier build and retired with the survey's own model (2026-11-28).
    expect(file['hunting']?.['measuredFightsMin']).toBeUndefined();
    expect(file['view']?.['questRunLingerMs']).toBe(DEFAULT_INTERNAL.tuning.view.questRunLingerMs);
    expect(file['world']?.['hazardSupplyCount']).toBe(
      DEFAULT_INTERNAL.tuning.world.hazardSupplyCount
    );
    expect(file['walk']?.['followSettleMs']).toBe(DEFAULT_INTERNAL.tuning.walk.followSettleMs);
  });

  /*
   * And the two blocks that were absent whole: the quest runner's clocks, which
   * are every wait a run makes, and `remotes:`, which this machine's own file
   * does not state at all.
   */
  it('writes an absent block in whole, at the shipped values', () => {
    migrate();
    expect(tuning()['quests']).toEqual(DEFAULT_INTERNAL.tuning.quests);
    expect(tuning()['remotes']).toEqual(DEFAULT_INTERNAL.tuning.remotes);
  });

  /* A key this build no longer reads is a number somebody tunes and then waits
     to see work. Same reasoning as `dropDiagnosticsPreference`. */
  it('takes the retired keys out', () => {
    migrate();
    expect(tuning()['tally']).toBeUndefined();
    expect(tuning()['combat']?.['movePendingMs']).toBeUndefined();
    // And leaves the rest of that block alone.
    expect(tuning()['combat']?.['roundMs']).toBe(100);
  });

  it('keeps the notes the user wrote, says so, and is idempotent', () => {
    migrate();
    const once = fs.readFileSync(home.internal, 'utf8');
    expect(once).toContain('A note the user wrote');
    expect(notesOf(said, 'notices.migration.tuningKeysChanged')).toHaveLength(1);

    migrate();
    expect(fs.readFileSync(home.internal, 'utf8')).toBe(once);
  });

  /*
   * **The paragraphs come from the shipped template, not from here.** The
   * template is the documentation and a copy made by hand is a second copy to
   * keep in step — `theLoopSettlesAfterAnEscape`'s precedent, and the reason
   * this migration takes the template as an argument at all. Asked for by name,
   * like the other two cases in this file that are about the template.
   */
  it('brings each key’s paragraph across from the shipped template', () => {
    migrate(true);
    const text = fs.readFileSync(home.internal, 'utf8');
    expect(text).toMatch(/#[^\n]*Dialling back a connection that was LOST/);
    expect(text).toMatch(/#[^\n]*gives up on it/);
  });

  /* A file with no `tuning:` at all is `reconcileWithTemplate`'s job — it
     copies the whole top-level block with its comments — and not this one's. */
  it('does nothing to a file that states no tuning block', () => {
    fs.writeFileSync(home.internal, 'terminal:\n  enrich: true\n', 'utf8');
    migrate();
    expect(fs.readFileSync(home.internal, 'utf8')).toBe('terminal:\n  enrich: true\n');
  });
});

describe('light before the dark, and the supplies list', () => {
  const profile = (): string => home.profile('vaelor').file;

  beforeEach(() => {
    fs.writeFileSync(path.join(old, 'user.yaml'), OPTIONS, 'utf8');
    migrate();
    fs.mkdirSync(path.dirname(profile()), { recursive: true });
    fs.writeFileSync(
      profile(),
      'server: GreaterMUD (local)\nautomation:\n  movement:\n    # doors\n    openDoors: true\n',
      'utf8'
    );
  });

  it('writes the three keys into a movement block that lacks them, with the paragraph', () => {
    migrate();
    const movement = (
      parse(fs.readFileSync(profile(), 'utf8'))['automation'] as Record<string, unknown>
    )['movement'] as Record<string, unknown>;
    // `toMatchObject`: the door-forcing step fills its own four keys into the
    // same block on the same run.
    expect(movement).toMatchObject({
      openDoors: true,
      provideLight: true,
      lightDimRooms: false,
      extinguishInLight: true
    });
    const text = fs.readFileSync(profile(), 'utf8');
    expect(text).toContain('# doors');
    expect(text).toContain("MegaMUD's AutoLight");
    expect(
      notesOf(said, 'notices.migration.lightStated.one', 'notices.migration.lightStated.many')
    ).toHaveLength(1);
  });

  it('leaves a stated key alone and does not run twice', () => {
    fs.writeFileSync(
      profile(),
      'server: GreaterMUD (local)\nautomation:\n  movement:\n    provideLight: false\n',
      'utf8'
    );
    migrate();
    migrate();
    const movement = (
      parse(fs.readFileSync(profile(), 'utf8'))['automation'] as Record<string, unknown>
    )['movement'] as Record<string, unknown>;
    expect(movement['provideLight']).toBe(false);
    expect(
      notesOf(said, 'notices.migration.lightStated.one', 'notices.migration.lightStated.many')
    ).toEqual([]);
  });

  it('writes an empty supplies block into the options file once', () => {
    fs.writeFileSync(home.options, 'automation:\n  idle:\n    afterSeconds: 90\n', 'utf8');
    migrate();
    expect(
      (parse(fs.readFileSync(home.options, 'utf8'))['automation'] as Record<string, unknown>)[
        'supplies'
      ]
    ).toEqual(DEFAULT_CONFIG.automation.supplies);
    expect(notesOf(said, 'notices.migration.suppliesStated')).toHaveLength(1);
    migrate();
    expect(notesOf(said, 'notices.migration.suppliesStated')).toEqual([]);
    expect(fs.readFileSync(home.options, 'utf8')).toContain('Must Have Minimum');
  });

  it('leaves a file with no movement block alone', () => {
    fs.writeFileSync(profile(), 'server: GreaterMUD (local)\n', 'utf8');
    migrate();
    expect(parse(fs.readFileSync(profile(), 'utf8'))['automation']).toBeUndefined();
  });
});

/*
 * The pair added on 2026-09-05 with no migration behind it, which is how the
 * reporter's own options file came to end its `movement` block at
 * `extinguishInLight`: the switch that says whether a blind character walks on
 * existed everywhere except the file they were reading.
 */
describe('waiting a condition out', () => {
  const profile = (): string => home.profile('vaelor').file;

  beforeEach(() => {
    fs.writeFileSync(path.join(old, 'user.yaml'), OPTIONS, 'utf8');
    migrate();
    fs.mkdirSync(path.dirname(profile()), { recursive: true });
    fs.writeFileSync(
      profile(),
      'server: GreaterMUD (local)\nautomation:\n  movement:\n    # doors\n    openDoors: true\n',
      'utf8'
    );
  });

  it('writes the waits into a movement block that lacks them, with the paragraphs', () => {
    // The paragraphs are the template's own, read from it.
    migrate(true);
    const movement = (
      parse(fs.readFileSync(profile(), 'utf8'))['automation'] as Record<string, unknown>
    )['movement'] as Record<string, unknown>;
    // `toMatchObject`: door forcing and the light fill their own keys into the
    // same block on the same run.
    expect(movement).toMatchObject({
      openDoors: true,
      walkWhileBlind: false,
      walkWhilePoisoned: false,
      walkWhileConfused: false
    });
    const text = fs.readFileSync(profile(), 'utf8');
    expect(text).toContain('# doors');
    expect(text).toContain('IgnoreBlind');
    expect(text).toContain('IgnoreConfusion');
    // The half the defaults refuse to make configurable, which is the reason
    // the paragraph travels with the keys.
    expect(text).toContain('Paralysis always holds');
    expect(
      said.some(
        composes(
          [
            'notices.migration.conditionWaitsStated.one',
            'notices.migration.conditionWaitsStated.many'
          ],
          { keys: 'walkWhileBlind, walkWhilePoisoned, walkWhileConfused' }
        )
      )
    ).toBe(true);
  });

  /*
   * Confusion joined the run on 2026-09-24 (todo 809), into files that
   * already state the pair: beside it, with its own paragraph, and the pair's
   * untouched.
   */
  it('writes the confusion wait beside a stated pair, with its own paragraph', () => {
    fs.writeFileSync(
      profile(),
      'server: GreaterMUD (local)\nautomation:\n  movement:\n    # the pair\n    walkWhileBlind: true\n    walkWhilePoisoned: true\n    fightOnArrival: true\n',
      'utf8'
    );
    migrate(true);
    const text = fs.readFileSync(profile(), 'utf8');
    const movement = (parse(text)['automation'] as Record<string, unknown>)['movement'] as Record<
      string,
      unknown
    >;
    expect(movement).toMatchObject({
      walkWhileBlind: true,
      walkWhilePoisoned: true,
      walkWhileConfused: false
    });
    const keys = Object.keys(movement);
    expect(keys.indexOf('walkWhileConfused')).toBe(keys.indexOf('walkWhilePoisoned') + 1);
    expect(text).toContain('# the pair');
    expect(text).toContain('IgnoreConfusion');
    // The pair's paragraph is not written a second time above the third key.
    expect(text).not.toContain('Paralysis always holds');
    // Naming only the key it wrote: the pair was already the player's.
    const [waits, ...more] = notesOf(
      said,
      'notices.migration.conditionWaitsStated.one',
      'notices.migration.conditionWaitsStated.many'
    );
    expect(more).toEqual([]);
    expect(waits).toContain('walkWhileConfused');
    expect(waits).not.toContain('walkWhileBlind');
  });

  it('leaves a stated key alone and does not run twice', () => {
    fs.writeFileSync(
      profile(),
      'server: GreaterMUD (local)\nautomation:\n  movement:\n    walkWhileBlind: true\n    walkWhilePoisoned: true\n    walkWhileConfused: true\n',
      'utf8'
    );
    migrate();
    migrate();
    const movement = (
      parse(fs.readFileSync(profile(), 'utf8'))['automation'] as Record<string, unknown>
    )['movement'] as Record<string, unknown>;
    expect(movement['walkWhileBlind']).toBe(true);
    expect(movement['walkWhileConfused']).toBe(true);
    expect(
      notesOf(
        said,
        'notices.migration.conditionWaitsStated.one',
        'notices.migration.conditionWaitsStated.many'
      )
    ).toEqual([]);
  });

  it('leaves a file with no movement block alone', () => {
    fs.writeFileSync(profile(), 'server: GreaterMUD (local)\n', 'utf8');
    migrate();
    expect(parse(fs.readFileSync(profile(), 'utf8'))['automation']).toBeUndefined();
  });
});

/*
 * The switch added on 2026-09-06 for the reported wall: a character standing on
 * sixty-six bone keys, told the door beside it needed a bone key. It ships on,
 * so a file that predates it behaves correctly and says nothing about it —
 * which is exactly the invisible-setting failure the two migrations above were
 * each written for.
 */
describe('bending down for the key to the way out', () => {
  const profile = (): string => home.profile('vaelor').file;

  beforeEach(() => {
    fs.writeFileSync(path.join(old, 'user.yaml'), OPTIONS, 'utf8');
    migrate();
    fs.mkdirSync(path.dirname(profile()), { recursive: true });
    fs.writeFileSync(
      profile(),
      'server: GreaterMUD (local)\nautomation:\n  movement:\n    # doors\n    openDoors: true\n',
      'utf8'
    );
  });

  it('writes the key into a movement block that lacks it, with the paragraph', () => {
    migrate();
    const movement = (
      parse(fs.readFileSync(profile(), 'utf8'))['automation'] as Record<string, unknown>
    )['movement'] as Record<string, unknown>;
    // `toMatchObject`: the light and the condition waits fill their own keys
    // into the same block on the same run.
    expect(movement).toMatchObject({ openDoors: true, collectKeys: true });
    const text = fs.readFileSync(profile(), 'utf8');
    expect(text).toContain('# doors');
    // The half somebody deciding whether to leave it on needs: what it will
    // *not* do, which is why the paragraph travels with the key.
    expect(text).toContain('Narrow on purpose');
    expect(
      notesOf(
        said,
        'notices.migration.keyPickupStated.one',
        'notices.migration.keyPickupStated.many'
      )
    ).toHaveLength(1);
  });

  it('leaves a stated key alone and does not run twice', () => {
    fs.writeFileSync(
      profile(),
      'server: GreaterMUD (local)\nautomation:\n  movement:\n    collectKeys: false\n',
      'utf8'
    );
    migrate();
    migrate();
    const movement = (
      parse(fs.readFileSync(profile(), 'utf8'))['automation'] as Record<string, unknown>
    )['movement'] as Record<string, unknown>;
    expect(movement['collectKeys']).toBe(false);
    expect(
      notesOf(
        said,
        'notices.migration.keyPickupStated.one',
        'notices.migration.keyPickupStated.many'
      )
    ).toEqual([]);
  });
});

/*
 * The archives this repository keeps became the two worlds the client bundles
 * on 2026-09-07, named after themselves — so a realm file naming one of them
 * relatively names the world by its word, and what was learned against an
 * archive's name is re-filed under the world's. Absolute paths are left to
 * `RealmLibrary.bundledFor`, which recognises the bytes.
 */
describe('the worlds are bundled', () => {
  const realm = (): string => home.server('paradigm').file;

  function stating(database: string): void {
    fs.mkdirSync(path.dirname(realm()), { recursive: true });
    fs.writeFileSync(
      realm(),
      `name: Paradigm\nhost: paramud.mudinfo.net\nport: 2323\n# my map\ndatabase: ${database}\n`,
      'utf8'
    );
  }

  const stated = (): unknown => parse(fs.readFileSync(realm(), 'utf8'))['database'];

  it('names a bundled world by its word where a relative path named its archive', () => {
    stating('mdb/2026-07-26-pmud.zip');
    migrate();
    expect(stated()).toBe('paradigm');
    expect(said).toContain(
      t('notices.migration.worldsNamed.one', { file: '2026-07-26-pmud.zip', world: 'paradigm' })
    );
    expect(fs.readFileSync(realm(), 'utf8')).toContain('# my map');
    // Once: the word is not an archive name.
    migrate();
    expect(
      notesOf(said, 'notices.migration.worldsNamed.one', 'notices.migration.worldsNamed.many')
    ).toEqual([]);
  });

  it('follows the earlier rename, so a loose name still lands on the word', () => {
    stating('mdb/default-pmud.mdb');
    migrate();
    expect(stated()).toBe('paradigm');
  });

  it('leaves an absolute path alone: the library recognises the bytes, a name cannot', () => {
    const mine = path.join(dir, 'realms');
    fs.mkdirSync(mine, { recursive: true });
    fs.writeFileSync(path.join(mine, 'pmud.zip'), 'x');
    stating(path.join(mine, 'pmud.zip'));
    migrate();
    expect(stated()).toBe(path.join(mine, 'pmud.zip'));
  });

  it('leaves a private realm alone, whatever it is called', () => {
    stating('mdb/my-own-pmud-edit.zip');
    migrate();
    expect(stated()).toBe('mdb/my-own-pmud-edit.zip');
  });

  it('re-files the lore, the destinations and the memory under the world', () => {
    const state = (name: string): string => home.state(name);
    fs.mkdirSync(home.state('memory'), { recursive: true });
    fs.writeFileSync(
      state('mob-lore.json'),
      JSON.stringify({
        v: 1,
        realms: {
          '2026-07-26-pmud.zip': { 'giant rat': { kills: 3, least: 12, most: 14 } },
          paradigm: { 'giant rat': { kills: 9, least: 11, most: 15 }, kobold: { kills: 1 } },
          'gmud20230902.mdb': { 'giant rat': { kills: 1 } }
        },
        slots: { 'data-v1.11p-mme2.0.zip': { '11': { words: ['torso'], at: 1 } } },
        spells: { 'pmud.zip': { bless: { start: { text: 'x', at: 1 } } } }
      })
    );
    fs.writeFileSync(
      state('destinations.json'),
      JSON.stringify({
        v: 1,
        realms: {
          '2026-07-26-pmud.zip': [
            { id: '1/1', name: 'Town Square', at: 5 },
            { id: '1/2', name: 'Bank', at: 4 }
          ],
          paradigm: [{ id: '1/1', name: 'Town Square', at: 5 }]
        }
      })
    );
    fs.writeFileSync(
      path.join(home.state('memory'), 'festus.json'),
      JSON.stringify({
        version: 1,
        realm: '2026-07-26-pmud.zip',
        discoveries: [
          {
            reason: 'unknown-exit',
            from: '1/1',
            fromName: 'Town Square',
            command: 'n',
            to: null,
            name: '',
            exits: [],
            at: 1
          }
        ]
      })
    );
    fs.writeFileSync(
      path.join(home.state('memory'), 'realm-2026-07-26-pmud.zip.json'),
      JSON.stringify({
        version: 1,
        realm: '2026-07-26-pmud.zip',
        discoveries: [
          {
            reason: 'unknown-stock',
            from: '1/2',
            fromName: 'Bank',
            command: 'list',
            to: null,
            name: '',
            exits: [],
            at: 1
          }
        ]
      })
    );
    migrate();

    const lore = JSON.parse(fs.readFileSync(state('mob-lore.json'), 'utf8'));
    // The world's own entry wins; the archive's adds what it lacked.
    expect(lore.realms.paradigm['giant rat']).toEqual({ kills: 9, least: 11, most: 15 });
    expect(lore.realms.paradigm.kobold).toEqual({ kills: 1 });
    expect(lore.realms['2026-07-26-pmud.zip']).toBeUndefined();
    // A database that is no bundled world is not touched.
    expect(lore.realms['gmud20230902.mdb']).toEqual({ 'giant rat': { kills: 1 } });
    expect(lore.slots.majormud['11']).toEqual({ words: ['torso'], at: 1 });
    expect(lore.spells.paradigm.bless).toBeDefined();

    // No character to copy it into, so the re-filed list is only in the backup.
    const destinations = JSON.parse(
      fs.readFileSync(state('destinations.json.before-characters'), 'utf8')
    );
    expect(destinations.realms.paradigm).toEqual([
      { id: '1/1', name: 'Town Square', at: 5 },
      { id: '1/2', name: 'Bank', at: 4 }
    ]);
    expect(destinations.realms['2026-07-26-pmud.zip']).toBeUndefined();

    const festus = JSON.parse(
      fs.readFileSync(path.join(home.state('memory'), 'festus.json'), 'utf8')
    );
    expect(festus.realm).toBe('paradigm');
    expect(festus.discoveries).toHaveLength(1);
    expect(fs.existsSync(path.join(home.state('memory'), 'realm-2026-07-26-pmud.zip.json'))).toBe(
      false
    );
    const shared = JSON.parse(
      fs.readFileSync(path.join(home.state('memory'), 'realm-paradigm.json'), 'utf8')
    );
    expect(shared.realm).toBe('paradigm');
    expect(shared.discoveries).toHaveLength(1);

    expect(
      notesOf(said, 'notices.migration.loreRekeyed.one', 'notices.migration.loreRekeyed.many')
    ).toHaveLength(1);
    // Nothing left to re-file: silent the second time.
    migrate();
    expect(
      notesOf(said, 'notices.migration.loreRekeyed.one', 'notices.migration.loreRekeyed.many')
    ).toEqual([]);
  });

  it('leaves a lore file that will not parse exactly as it is', () => {
    fs.mkdirSync(path.dirname(home.state('mob-lore.json')), { recursive: true });
    fs.writeFileSync(home.state('mob-lore.json'), '{broken');
    migrate();
    expect(fs.readFileSync(home.state('mob-lore.json'), 'utf8')).toBe('{broken');
  });
});

/*
 * The realm databases became zips on 2026-09-04 and the loose copies went, so a
 * realm file naming one by its old name names a file that is not there. Left
 * alone, that is the announced fallback to the shipped world on every single
 * connection — for a rename nobody made on purpose.
 */
describe('the realm databases were zipped', () => {
  const realm = (): string => home.server('greatermud-local').file;

  function stating(database: string): void {
    fs.mkdirSync(path.dirname(realm()), { recursive: true });
    fs.writeFileSync(
      realm(),
      `name: GreaterMUD (local)\nhost: orohost\nport: 2427\n# my map\ndatabase: ${database}\n`,
      'utf8'
    );
  }

  const stated = (): unknown => parse(fs.readFileSync(realm(), 'utf8'))['database'];

  it('rewrites the shipped relative path on the name alone', () => {
    // Relative can only have come from a file the client ships, and that file
    // is gone from the package by definition — there is nothing to check.
    stating('mdb/gmud20230902.mdb');
    migrate();
    expect(stated()).toBe(path.join('mdb', '2023-09-02-gmud.zip'));
    expect(notesOf(said, 'notices.migration.databaseZipped.one')).toEqual([
      expect.stringContaining('2023-09-02-gmud.zip')
    ]);
    // The comment above the key is the documentation in these files.
    expect(fs.readFileSync(realm(), 'utf8')).toContain('# my map');
  });

  it('rewrites an absolute path only when the archive is really beside it', () => {
    const mine = path.join(dir, 'realms');
    fs.mkdirSync(mine, { recursive: true });
    stating(path.join(mine, 'default-pmud.mdb'));
    migrate();
    // Nothing there to point at: the path stands, and the fallback says so at
    // connection time as it always has.
    expect(stated()).toBe(path.join(mine, 'default-pmud.mdb'));
    expect(
      notesOf(said, 'notices.migration.databaseZipped.one', 'notices.migration.databaseZipped.many')
    ).toEqual([]);

    fs.writeFileSync(path.join(mine, '2026-07-26-pmud.zip'), 'not really an archive');
    migrate();
    expect(stated()).toBe(path.join(mine, '2026-07-26-pmud.zip'));
  });

  it('leaves a path that still resolves alone, whatever it names', () => {
    const mine = path.join(dir, 'realms');
    fs.mkdirSync(mine, { recursive: true });
    // Both files present: their loose copy is still there, so it is still
    // their answer. A migration that edited a path that resolves would be
    // answering a question nobody asked.
    fs.writeFileSync(path.join(mine, 'default-pmud.mdb'), 'x');
    fs.writeFileSync(path.join(mine, '2026-07-26-pmud.zip'), 'x');
    stating(path.join(mine, 'default-pmud.mdb'));
    migrate();
    expect(stated()).toBe(path.join(mine, 'default-pmud.mdb'));
  });

  it('leaves a private realm alone: this is two renames, not a rule about .mdb', () => {
    const mine = path.join(dir, 'realms');
    fs.mkdirSync(mine, { recursive: true });
    stating(path.join(mine, 'my-own-realm.mdb'));
    migrate();
    expect(stated()).toBe(path.join(mine, 'my-own-realm.mdb'));
    expect(
      notesOf(said, 'notices.migration.databaseZipped.one', 'notices.migration.databaseZipped.many')
    ).toEqual([]);
  });

  it('says so once, not on every launch', () => {
    stating('mdb/gmud20230902.mdb');
    migrate();
    migrate();
    expect(
      notesOf(said, 'notices.migration.databaseZipped.one', 'notices.migration.databaseZipped.many')
    ).toEqual([]);
  });
});

/*
 * The Hunting card's reach retires — todo 00, 2026-09-13.
 *
 * The survey sweeps everything the exits reach and distance is a column, so
 * `tuning.view.huntRadiusSteps` reads nothing and has to go; its place is the
 * re-ask clock, written in at its default, and the new hunting keys beside
 * it. The suggestion cap moved with the sweep: a file still stating the old
 * shipped twelve takes the new figure, a figure the player chose is kept.
 */
describe('the hunting survey’s reach', () => {
  const withReach = `tuning:
  view:
    # Mine.
    huntRadiusSteps: 120
    clockTickMs: 1000
  hunting:
    maxSpots: 12
    stepMs: 1250
`;

  const block = (group: string): Record<string, unknown> =>
    (
      parse(fs.readFileSync(home.internal, 'utf8')) as {
        tuning: Record<string, Record<string, unknown>>;
      }
    ).tuning[group]!;

  beforeEach(() => {
    fs.mkdirSync(path.dirname(home.internal), { recursive: true });
    fs.writeFileSync(home.internal, withReach, 'utf8');
  });

  it('takes the reach out and writes the re-ask clock in at its default', () => {
    migrate();
    expect(block('view')['huntRadiusSteps']).toBeUndefined();
    expect(block('view')['huntReaskMs']).toBe(DEFAULT_INTERNAL.tuning.view.huntReaskMs);
    expect(block('view')['clockTickMs']).toBe(1000);
  });

  it('writes the survey’s new keys in beside the ones the file states', () => {
    migrate();
    expect(block('hunting')['trivialShare']).toBe(DEFAULT_INTERNAL.tuning.hunting.trivialShare);
    expect(block('hunting')['fillerRadius']).toBeUndefined();
    expect(block('hunting')['stepMs']).toBe(1250);
  });

  it('takes out the gap a fight record no longer times', () => {
    fs.writeFileSync(home.internal, `${withReach}    killGapMostMs: 8000\n`, 'utf8');
    expect(block('hunting')['killGapMostMs']).toBe(8000);
    migrate();
    expect(block('hunting')['killGapMostMs']).toBeUndefined();
    expect(block('hunting')['stepMs']).toBe(1250);
  });

  it('raises a cap still at the old shipped figure, and keeps one the player chose', () => {
    migrate();
    expect(block('hunting')['maxSpots']).toBe(DEFAULT_INTERNAL.tuning.hunting.maxSpots);
    fs.writeFileSync(home.internal, withReach.replace('maxSpots: 12', 'maxSpots: 7'), 'utf8');
    migrate();
    expect(block('hunting')['maxSpots']).toBe(7);
  });

  /* 2026-10-05: 121 was the room refill; the player's own tick is 30. */
  it('moves a standing tick still at the shipped 121 to 30, and adds the room refill', () => {
    fs.writeFileSync(home.internal, `${withReach}    passiveTickSeconds: 121\n`, 'utf8');
    migrate();
    expect(block('hunting')['passiveTickSeconds']).toBe(
      DEFAULT_INTERNAL.tuning.hunting.passiveTickSeconds
    );
    expect(block('hunting')['roomRegenSeconds']).toBe(
      DEFAULT_INTERNAL.tuning.hunting.roomRegenSeconds
    );
    fs.writeFileSync(home.internal, `${withReach}    passiveTickSeconds: 40\n`, 'utf8');
    migrate();
    expect(block('hunting')['passiveTickSeconds']).toBe(40);
  });

  it('says so, and does nothing on a second run', () => {
    migrate();
    expect(said.join(' ')).toContain('huntRadiusSteps');
    const after = fs.readFileSync(home.internal, 'utf8');
    migrate();
    expect(fs.readFileSync(home.internal, 'utf8')).toBe(after);
  });
});

/*
 * The router's own key planning retires (2026-10-02): the navigation engine
 * prices a key's fetch as the walks it plans, and the way into a quest step's
 * room is its plan, so `tuning.world.keyFetchTrips` and `approachRooms` read
 * nothing and go.
 */
describe('the retired key-planning figures', () => {
  const retired = `tuning:
  world:
    keyFetchTrips: 2
    approachRooms: 300
    wallCost: 100000
`;

  const worldBlock = (): Record<string, unknown> =>
    (
      parse(fs.readFileSync(home.internal, 'utf8')) as {
        tuning: { world: Record<string, unknown> };
      }
    ).tuning.world;

  beforeEach(() => {
    fs.mkdirSync(path.dirname(home.internal), { recursive: true });
    fs.writeFileSync(home.internal, retired, 'utf8');
  });

  it('takes both out, says so, and leaves the rest of the block alone', () => {
    migrate();
    expect(worldBlock()['keyFetchTrips']).toBeUndefined();
    expect(worldBlock()['approachRooms']).toBeUndefined();
    expect(worldBlock()['wallCost']).toBe(100000);
    expect(said.join(' ')).toContain('keyFetchTrips');
  });
});

/*
 * The search count retires — todo 04, 2026-09-06.
 *
 * A `Hidden/Searchable` exit is one the realm's own data says a search reveals,
 * and giving up after two rolls of a skill check struck a real corridor out of
 * every route for the session. The searching is unbounded now and the pace is
 * what is left, so `tuning.walk.searchTries` reads nothing and has to go —
 * `internal.test.ts` asserts the shipped template normalises to the constant
 * exactly, and a key nothing reads is a number somebody sets and waits on.
 */
describe('the walker’s search count', () => {
  const withTries = `tuning:
  walk:
    # My own note about this one.
    searchTries: 5
    maxHolds: 4
`;

  const walkBlock = (): Record<string, unknown> =>
    (parse(fs.readFileSync(home.internal, 'utf8')) as { tuning: { walk: Record<string, unknown> } })
      .tuning.walk;

  beforeEach(() => {
    fs.mkdirSync(path.dirname(home.internal), { recursive: true });
    fs.writeFileSync(home.internal, withTries, 'utf8');
  });

  it('takes the retired key out and leaves the rest of the block alone', () => {
    migrate();
    expect(walkBlock()['searchTries']).toBeUndefined();
    expect(walkBlock()['maxHolds']).toBe(4);
  });

  /*
   * The number is deliberately **not** carried into `searchRetryMs`: a count
   * of searches and a delay between them are not the same quantity, and
   * writing 5 into a milliseconds field would be the migration inventing a
   * figure.
   */
  /*
   * The number is deliberately not *carried* — a count of searches and a delay
   * between them are not the same quantity — but the two keys that replace it
   * are written in, with their paragraphs. A retired key removed and its
   * replacements absent is the invisible-setting failure in a new place, in
   * the one file this user hand-edits as a scratchpad.
   */
  it('writes in the keys that replace it, at their own defaults', () => {
    migrate();
    expect(walkBlock()['searchRetryMs']).toBe(DEFAULT_INTERNAL.tuning.walk.searchRetryMs);
  });

  it('says so, because a figure that vanished silently is one nobody trusts', () => {
    migrate();
    expect(said.join(' ')).toContain('searchTries');
  });

  it('does nothing on a second run', () => {
    migrate();
    const after = fs.readFileSync(home.internal, 'utf8');
    migrate();
    expect(fs.readFileSync(home.internal, 'utf8')).toBe(after);
  });

  /* A file that never had it is untouched by *this* migration — another one
     fills the nudge figures in, which is not this one's business. */
  it('leaves a file that never had it alone', () => {
    fs.writeFileSync(home.internal, 'tuning:\n  walk:\n    maxHolds: 4\n', 'utf8');
    migrate();
    expect(walkBlock()['searchTries']).toBeUndefined();
    expect(walkBlock()['maxHolds']).toBe(4);
    expect(said.join(' ')).not.toContain('searchTries');
  });

  /* And the fumble delay, the other key this build added. */
  it('writes in the queue’s fumble delay too', () => {
    fs.writeFileSync(home.internal, 'tuning:\n  queue:\n    midRoundMs: 100\n', 'utf8');
    migrate();
    const queue = (
      parse(fs.readFileSync(home.internal, 'utf8')) as {
        tuning: { queue: Record<string, unknown> };
      }
    ).tuning.queue;
    expect(queue['fumbleRetryMs']).toBe(DEFAULT_INTERNAL.tuning.queue.fumbleRetryMs);
  });
});

/*
 * `@where-room` is `@where` with the ambiguity taken out, and the *asker*
 * chooses between them — so a grant of one that refused the other would refuse
 * a wording nobody chose and nobody can see.
 */
describe('the room remote follows where', () => {
  let home: Home;
  let dir: string;
  const said: string[] = [];

  const migrate = (): void =>
    migrateHome({ home, legacyOptions: [], note: (message) => said.push(message) });

  const remotes = (): Record<string, unknown> =>
    (parse(fs.readFileSync(home.options, 'utf8')).automation as Record<string, unknown>)[
      'remotes'
    ] as Record<string, unknown>;

  beforeEach(() => {
    said.length = 0;
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-room-remote-'));
    home = homeAt(dir);
    fs.mkdirSync(path.dirname(home.options), { recursive: true });
  });

  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('adds it to the gang, the party and each player’s allow list', () => {
    fs.writeFileSync(
      home.options,
      'automation:\n  remotes:\n    gang: [where]\n    party: [health, where]\n' +
        '    players:\n      soul:\n        allow: [where, do]\n        deny: []\n',
      'utf8'
    );
    migrate();
    const after = remotes();
    expect(after['gang']).toEqual(['where', 'where-room']);
    expect(after['party']).toEqual(['health', 'where', 'where-room']);
    const players = after['players'] as Record<string, { allow: string[] }>;
    expect(players['soul']?.allow).toEqual(['where', 'do', 'where-room']);
    expect(notesOf(said, 'notices.migration.roomRemoteFollowsWhere')).toHaveLength(1);
  });

  it('keeps the file’s own spelling of the name', () => {
    fs.writeFileSync(home.options, 'automation:\n  remotes:\n    gang: ["@where"]\n', 'utf8');
    migrate();
    expect(remotes()['gang']).toEqual(['@where', '@where-room']);
  });

  /*
   * A `deny` names what somebody decided to refuse, and `comeback-room` walks
   * this character across the realm on another player's word. Neither is a
   * decision a migration may make.
   */
  it('touches neither a deny list nor the walking remote', () => {
    fs.writeFileSync(
      home.options,
      'automation:\n  remotes:\n    gang: [where, comeback]\n' +
        '    players:\n      rend:\n        allow: []\n        deny: [where]\n',
      'utf8'
    );
    migrate();
    const after = remotes();
    expect(after['gang']).toEqual(['where', 'comeback', 'where-room']);
    const players = after['players'] as Record<string, { deny: string[] }>;
    expect(players['rend']?.deny).toEqual(['where']);
  });

  it('grants nothing where nothing was granted, and is safe to run again', () => {
    fs.writeFileSync(home.options, 'automation:\n  remotes:\n    gang: [health]\n', 'utf8');
    migrate();
    expect(remotes()['gang']).toEqual(['health']);
    const after = fs.readFileSync(home.options, 'utf8');
    migrate();
    expect(fs.readFileSync(home.options, 'utf8')).toBe(after);
  });
});

/* Todo 32: `@path` became grantable, and goes wherever `@status` is granted. */
describe('path follows status', () => {
  let home: Home;
  let dir: string;
  const said: string[] = [];

  const migrate = (): void =>
    migrateHome({ home, legacyOptions: [], note: (message) => said.push(message) });
  const remotesIn = (file: string): Record<string, unknown> =>
    (parse(fs.readFileSync(file, 'utf8')).automation as Record<string, unknown>)[
      'remotes'
    ] as Record<string, unknown>;

  beforeEach(() => {
    said.length = 0;
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-path-remote-'));
    home = homeAt(dir);
    fs.mkdirSync(path.dirname(home.options), { recursive: true });
  });

  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('grants it in the options and in a character’s own file, once', () => {
    fs.writeFileSync(home.options, 'automation:\n  remotes:\n    gang: [status]\n', 'utf8');
    const character = home.profile('rayzor').file;
    fs.mkdirSync(path.dirname(character), { recursive: true });
    fs.writeFileSync(
      character,
      'name: Rayzor\nautomation:\n  remotes:\n    players:\n      brakkle:\n' +
        '        allow: ["@status", goto, loop]\n        deny: []\n',
      'utf8'
    );
    migrate();
    expect(remotesIn(home.options)['gang']).toEqual(['status', 'path']);
    const players = remotesIn(character)['players'] as Record<string, { allow: string[] }>;
    expect(players['brakkle']?.allow).toEqual(['@status', 'goto', 'loop', '@path']);
    expect(fs.existsSync(`${character}.bak`)).toBe(true);
    expect(notesOf(said, 'notices.migration.pathFollowsStatus')).toHaveLength(1);
    const after = fs.readFileSync(character, 'utf8');
    migrate();
    expect(fs.readFileSync(character, 'utf8')).toBe(after);
  });
});

/* Todo 20261021-1200-01: `@stoppers` goes wherever `@have` is granted. */
describe('stoppers follow have', () => {
  let home: Home;
  let dir: string;
  const said: string[] = [];

  const migrate = (): void =>
    migrateHome({ home, legacyOptions: [], note: (message) => said.push(message) });
  const remotesIn = (file: string): Record<string, unknown> =>
    (parse(fs.readFileSync(file, 'utf8')).automation as Record<string, unknown>)[
      'remotes'
    ] as Record<string, unknown>;

  beforeEach(() => {
    said.length = 0;
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-stoppers-remote-'));
    home = homeAt(dir);
    fs.mkdirSync(path.dirname(home.options), { recursive: true });
  });

  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('grants it beside @have in the options and a character’s file, once', () => {
    fs.writeFileSync(home.options, 'automation:\n  remotes:\n    party: [health, have]\n', 'utf8');
    const character = home.profile('rayzor').file;
    fs.mkdirSync(path.dirname(character), { recursive: true });
    fs.writeFileSync(
      character,
      'name: Rayzor\nautomation:\n  remotes:\n    players:\n      brakkle:\n' +
        '        allow: ["@have", goto]\n        deny: []\n',
      'utf8'
    );
    migrate();
    expect(remotesIn(home.options)['party']).toEqual(['health', 'have', 'stoppers']);
    const players = remotesIn(character)['players'] as Record<string, { allow: string[] }>;
    expect(players['brakkle']?.allow).toEqual(['@have', 'goto', '@stoppers']);
    expect(notesOf(said, 'notices.migration.stoppersFollowHave')).toHaveLength(1);
    const after = fs.readFileSync(character, 'utf8');
    migrate();
    expect(fs.readFileSync(character, 'utf8')).toBe(after);
  });
});

/* Todo 20261024-1810-01: a min-0 row with no shop was only ever picked up. */
describe('collected rows say buy off', () => {
  let home: Home;
  let dir: string;
  const said: string[] = [];

  beforeEach(() => {
    said.length = 0;
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-collected-rows-'));
    home = homeAt(dir);
    fs.mkdirSync(path.dirname(home.options), { recursive: true });
  });

  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('states buy off on a min-0 row with no shop, and leaves a bought or shopped row', () => {
    fs.writeFileSync(
      home.options,
      'automation:\n  supplies:\n    items:\n' +
        '      - { name: skull, min: 0, max: 2, shop: "" }\n' +
        '      - { name: torch, min: 3, max: 7, shop: "" }\n' +
        '      - { name: rations, min: 0, max: 5, shop: General Store }\n',
      'utf8'
    );
    const migrate = (): void =>
      migrateHome({ home, legacyOptions: [], note: (message) => said.push(message) });
    migrate();
    const items = (
      (parse(fs.readFileSync(home.options, 'utf8')).automation as Record<string, unknown>)[
        'supplies'
      ] as { items: unknown[] }
    ).items;
    expect(items).toEqual([
      { name: 'skull', max: 2, shop: '', buy: false },
      { name: 'torch', min: 3, max: 7, shop: '' },
      { name: 'rations', min: 0, max: 5, shop: 'General Store' }
    ]);
    expect(notesOf(said, 'notices.migration.collectedRows')).toHaveLength(1);
    const after = fs.readFileSync(home.options, 'utf8');
    migrate();
    expect(fs.readFileSync(home.options, 'utf8')).toBe(after);
  });
});

/* Todo 20261023-1950-01: `@held` and `@comeback` go wherever `@wait` is granted. */
describe('held and comeback follow wait', () => {
  let home: Home;
  let dir: string;
  const said: string[] = [];

  beforeEach(() => {
    said.length = 0;
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-held-remote-'));
    home = homeAt(dir);
    fs.mkdirSync(path.dirname(home.options), { recursive: true });
  });

  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('grants both beside @wait, once', () => {
    fs.writeFileSync(home.options, 'automation:\n  remotes:\n    party: [wait, ok]\n', 'utf8');
    const migrate = (): void =>
      migrateHome({ home, legacyOptions: [], note: (message) => said.push(message) });
    migrate();
    const remotes = (
      parse(fs.readFileSync(home.options, 'utf8')).automation as Record<string, unknown>
    )['remotes'] as Record<string, unknown>;
    expect(remotes['party']).toEqual(['wait', 'ok', 'held', 'comeback']);
    expect(notesOf(said, 'notices.migration.heldFollowsWait')).toHaveLength(1);
    const after = fs.readFileSync(home.options, 'utf8');
    migrate();
    expect(fs.readFileSync(home.options, 'utf8')).toBe(after);
  });
});

/*
 * `automation.party.askForHealBelow` is a key inside a block the file may
 * already state, which `reconcileWithTemplate` never reaches.
 */
describe('the asking line is stated', () => {
  let home: Home;
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-ask-heal-'));
    home = homeAt(dir);
    fs.mkdirSync(path.dirname(home.options), { recursive: true });
  });

  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('writes it off, with its paragraph, into a party block that predates it', () => {
    fs.writeFileSync(home.options, 'automation:\n  party:\n    assistLeader: false\n', 'utf8');
    migrateHome({ home, legacyOptions: [], note: () => undefined });
    const party = (
      parse(fs.readFileSync(home.options, 'utf8')).automation as Record<string, unknown>
    )['party'] as Record<string, unknown>;
    expect(party['askForHealBelow']).toBe(0);
    expect(fs.readFileSync(home.options, 'utf8')).toContain('Ask For Healing');
  });

  /*
   * Granting `heal` beside `bless-expired` was tried and taken back: a list
   * entry cannot be written once, so a player unticking it had it back on the
   * next launch. The shipped default carries it; a stated list is theirs.
   */
  it('never adds @heal to a stated permission list', () => {
    fs.writeFileSync(
      home.options,
      'automation:\n  party:\n    assistLeader: false\n  remotes:\n    party: [health, bless-expired]\n',
      'utf8'
    );
    migrateHome({ home, legacyOptions: [], note: () => undefined });
    const automation = parse(fs.readFileSync(home.options, 'utf8')).automation as Record<
      string,
      Record<string, unknown>
    >;
    // The positive control: this run did migrate the file.
    expect(automation['party']?.['askForHealBelow']).toBe(0);
    expect(automation['remotes']?.['party']).toEqual(['health', 'bless-expired']);
  });
});

describe('choosing the spell is stated', () => {
  let home: Home;
  let dir: string;
  const said: string[] = [];

  const migrate = (): void =>
    migrateHome({ home, legacyOptions: [], note: (message) => said.push(message) });

  const spells = (): Record<string, unknown> =>
    ((parse(fs.readFileSync(home.options, 'utf8')).automation as Record<string, unknown>)[
      'spells'
    ] ?? {}) as Record<string, unknown>;

  beforeEach(() => {
    said.length = 0;
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-spell-choice-'));
    home = homeAt(dir);
    fs.mkdirSync(path.dirname(home.options), { recursive: true });
  });

  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('writes the switch off at the head of a spells block that predates it, once', () => {
    fs.writeFileSync(home.options, 'automation:\n  spells:\n    attack: mmis\n', 'utf8');
    migrate();
    expect(spells()['autoChoose']).toBe(false);
    const text = fs.readFileSync(home.options, 'utf8');
    expect(text.indexOf('autoChoose:')).toBeLessThan(text.indexOf('attack:'));
    expect(
      notesOf(said, 'notices.migration.spellChoice.one', 'notices.migration.spellChoice.many')
    ).toHaveLength(1);
    migrate();
    expect(fs.readFileSync(home.options, 'utf8')).toBe(text);
  });

  it('leaves a stated switch alone', () => {
    fs.writeFileSync(home.options, 'automation:\n  spells:\n    autoChoose: true\n', 'utf8');
    migrate();
    expect(spells()['autoChoose']).toBe(true);
  });

  /* Todo 05: the heal had no switch of its own, so each file keeps what it had. */
  it('gives the heal its own switch, on where the spell choice was on, after healParty', () => {
    fs.writeFileSync(
      home.options,
      'automation:\n  spells:\n    autoChoose: true\n    healParty: true\n    minMana: 0.2\n',
      'utf8'
    );
    migrate();
    expect(spells()['autoChooseHeal']).toBe(true);
    const text = fs.readFileSync(home.options, 'utf8');
    expect(text.indexOf('autoChooseHeal:')).toBeGreaterThan(text.indexOf('healParty:'));
    expect(text.indexOf('autoChooseHeal:')).toBeLessThan(text.indexOf('minMana:'));
    expect(
      notesOf(said, 'notices.migration.healChoice.one', 'notices.migration.healChoice.many')
    ).toHaveLength(1);
    migrate();
    expect(fs.readFileSync(home.options, 'utf8')).toBe(text);
  });

  // Drain when hurt (todo 841): four keys after `areaCasts`, off, once.
  it('writes the drain keys off after areaCasts, once, and leaves a stated drain alone', () => {
    fs.writeFileSync(
      home.options,
      'automation:\n  spells:\n    attack: aslt\n    areaCasts: 0\n    heal: ""\n',
      'utf8'
    );
    migrate();
    const keys = Object.keys(spells());
    const at = keys.indexOf('areaCasts');
    expect(keys.slice(at + 1, at + 5)).toEqual(['drain', 'areaDrain', 'drainBelow', 'drainTo']);
    expect(spells()['drainBelow']).toBe(0);
    expect(
      notesOf(said, 'notices.migration.drainStated.one', 'notices.migration.drainStated.many')
    ).toHaveLength(1);
    const text = fs.readFileSync(home.options, 'utf8');
    migrate();
    expect(fs.readFileSync(home.options, 'utf8')).toBe(text);
    fs.writeFileSync(
      home.options,
      'automation:\n  spells:\n    drain: vampiric assault\n    drainBelow: 0.7\n',
      'utf8'
    );
    migrate();
    expect(spells()['drain']).toBe('vampiric assault');
    expect(spells()['drainBelow']).toBe(0.7);
  });

  // Auto Choose Blessings (todo 10): off after autoBless, in every file stating spells, once.
  it('writes the blessing choice off after autoBless, once, and leaves a stated one alone', () => {
    fs.writeFileSync(
      home.options,
      'automation:\n  spells:\n    autoBless: true\n    healParty: false\n',
      'utf8'
    );
    const soul = home.profile('soul').file;
    fs.mkdirSync(path.dirname(soul), { recursive: true });
    fs.writeFileSync(
      soul,
      'name: Soul\nautomation:\n  spells:\n    autoChooseBlessings: true\n',
      'utf8'
    );
    migrate();
    const keys = Object.keys(spells());
    expect(keys[keys.indexOf('autoBless') + 1]).toBe('autoChooseBlessings');
    expect(spells()['autoChooseBlessings']).toBe(false);
    expect(fs.readFileSync(soul, 'utf8')).toContain('autoChooseBlessings: true');
    expect(
      notesOf(said, 'notices.migration.blessingChoice.one', 'notices.migration.blessingChoice.many')
    ).toHaveLength(1);
    const text = fs.readFileSync(home.options, 'utf8');
    migrate();
    expect(fs.readFileSync(home.options, 'utf8')).toBe(text);
  });

  it('writes the heal switch off where the spell choice was off, and leaves a stated one', () => {
    fs.writeFileSync(home.options, 'automation:\n  spells:\n    autoChoose: false\n', 'utf8');
    migrate();
    expect(spells()['autoChooseHeal']).toBe(false);
    fs.writeFileSync(
      home.options,
      'automation:\n  spells:\n    autoChoose: false\n    autoChooseHeal: true\n',
      'utf8'
    );
    migrate();
    expect(spells()['autoChooseHeal']).toBe(true);
  });
});

describe('joining when invited is stated', () => {
  let home: Home;
  let dir: string;
  const said: string[] = [];

  const migrate = (): void =>
    migrateHome({ home, legacyOptions: [], note: (message) => said.push(message) });

  const remotes = (): Record<string, unknown> =>
    ((parse(fs.readFileSync(home.options, 'utf8')).automation as Record<string, unknown>)[
      'remotes'
    ] ?? {}) as Record<string, unknown>;

  beforeEach(() => {
    said.length = 0;
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-auto-join-'));
    home = homeAt(dir);
    fs.mkdirSync(path.dirname(home.options), { recursive: true });
  });

  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('writes the switch off after gangpath in a remotes block that predates it, once', () => {
    fs.writeFileSync(
      home.options,
      'automation:\n  remotes:\n    enabled: true\n    gangpath: false\n    gang: []\n',
      'utf8'
    );
    migrate();
    expect(remotes()['autoJoin']).toBe(false);
    const text = fs.readFileSync(home.options, 'utf8');
    expect(text.indexOf('autoJoin:')).toBeGreaterThan(text.indexOf('gangpath:'));
    expect(text.indexOf('autoJoin:')).toBeLessThan(text.indexOf('gang:'));
    expect(
      notesOf(said, 'notices.migration.autoJoin.one', 'notices.migration.autoJoin.many')
    ).toHaveLength(1);
    migrate();
    expect(fs.readFileSync(home.options, 'utf8')).toBe(text);
  });

  it('leaves a stated switch alone', () => {
    fs.writeFileSync(home.options, 'automation:\n  remotes:\n    autoJoin: true\n', 'utf8');
    migrate();
    expect(remotes()['autoJoin']).toBe(true);
  });
});

describe('resting next door to a lair is stated', () => {
  let home: Home;
  let dir: string;
  const said: string[] = [];

  const migrate = (): void =>
    migrateHome({ home, legacyOptions: [], note: (message) => said.push(message) });

  const health = (): Record<string, unknown> =>
    ((parse(fs.readFileSync(home.options, 'utf8')).automation as Record<string, unknown>)[
      'health'
    ] ?? {}) as Record<string, unknown>;

  beforeEach(() => {
    said.length = 0;
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-rest-next-door-'));
    home = homeAt(dir);
    fs.mkdirSync(path.dirname(home.options), { recursive: true });
  });

  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('writes the switch on into a health block that predates it, beside the ceiling', () => {
    fs.writeFileSync(
      home.options,
      'automation:\n  health:\n    restBelow: 0.35\n    restTo: 0.7\n    meditateBelow: 0\n',
      'utf8'
    );
    migrate();
    expect(health()['restNextDoor']).toBe(true);
    const text = fs.readFileSync(home.options, 'utf8');
    expect(text.indexOf('restTo:')).toBeLessThan(text.indexOf('restNextDoor:'));
    expect(text.indexOf('restNextDoor:')).toBeLessThan(text.indexOf('restBelowMana:'));
    expect(
      notesOf(said, 'notices.migration.restNextDoor.one', 'notices.migration.restNextDoor.many')
    ).toHaveLength(1);
    const after = text;
    migrate();
    expect(fs.readFileSync(home.options, 'utf8')).toBe(after);
  });

  it('leaves a switch somebody turned off alone', () => {
    fs.writeFileSync(home.options, 'automation:\n  health:\n    restNextDoor: false\n', 'utf8');
    migrate();
    expect(health()['restNextDoor']).toBe(false);
  });
});

describe('fetching the kit after a death is stated', () => {
  let home: Home;
  let dir: string;
  const said: string[] = [];

  const migrate = (): void =>
    migrateHome({ home, legacyOptions: [], note: (message) => said.push(message) });

  const movement = (): Record<string, unknown> =>
    ((parse(fs.readFileSync(home.options, 'utf8')).automation as Record<string, unknown>)[
      'movement'
    ] ?? {}) as Record<string, unknown>;

  beforeEach(() => {
    said.length = 0;
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-recover-gear-'));
    home = homeAt(dir);
    fs.mkdirSync(path.dirname(home.options), { recursive: true });
  });

  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('writes the switch off into a movement block that predates it, and is safe to run again', () => {
    fs.writeFileSync(home.options, 'automation:\n  movement:\n    openDoors: true\n', 'utf8');
    migrate();
    expect(movement()['recoverGear']).toBe(false);
    expect(
      notesOf(said, 'notices.migration.gearRecovery.one', 'notices.migration.gearRecovery.many')
    ).toHaveLength(1);
    const after = fs.readFileSync(home.options, 'utf8');
    migrate();
    expect(fs.readFileSync(home.options, 'utf8')).toBe(after);
  });

  it('leaves a stated switch alone', () => {
    fs.writeFileSync(home.options, 'automation:\n  movement:\n    recoverGear: true\n', 'utf8');
    migrate();
    expect(movement()['recoverGear']).toBe(true);
  });
});

describe('alert rows name events rather than channels', () => {
  let home: Home;
  let dir: string;
  const said: string[] = [];

  const migrate = (): void =>
    migrateHome({ home, legacyOptions: [], note: (message) => said.push(message) });

  const rows = (): Array<Record<string, unknown>> => {
    const ui = parse(fs.readFileSync(home.options, 'utf8')).ui as Record<string, unknown>;
    const alerts = (ui?.['alerts'] ?? {}) as Record<string, unknown>;
    return (alerts['rules'] ?? []) as Array<Record<string, unknown>>;
  };

  beforeEach(() => {
    said.length = 0;
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-alert-events-'));
    home = homeAt(dir);
    fs.mkdirSync(path.dirname(home.options), { recursive: true });
  });

  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('carries a channel row to the happening a player most likely meant', () => {
    fs.writeFileSync(
      home.options,
      "ui:\n  alerts:\n    rules:\n      - 'on': combat\n        alert: true\n",
      'utf8'
    );
    migrate();
    expect(rows()[0]?.['on']).toBe('died');
    // Said out loud, and by name: the row is narrower than what was written.
    expect(notesOf(said, 'notices.migration.alertRowsBecameEvents')).toEqual([
      expect.stringContaining('combat')
    ]);
  });

  /* The watches were events in everything but the name, so they keep meaning. */
  it('keeps a watch row meaning exactly what it meant', () => {
    fs.writeFileSync(
      home.options,
      "ui:\n  alerts:\n    rules:\n      - 'on': item\n        name: gold ring\n",
      'utf8'
    );
    migrate();
    expect(rows()[0]?.['on']).toBe('item-found');
    expect(rows()[0]?.['name']).toBe('gold ring');
  });

  it('gives every row the shipped quiet time', () => {
    fs.writeFileSync(
      home.options,
      "ui:\n  alerts:\n    rules:\n      - 'on': health\n        value: 35\n",
      'utf8'
    );
    migrate();
    expect(rows()[0]?.['quietSeconds']).toBe(30);
  });

  /* A row already naming an event and stating its own quiet time is somebody's
     own, and running twice changes nothing. */
  it('leaves a converted list alone, and is safe to run again', () => {
    fs.writeFileSync(
      home.options,
      "ui:\n  alerts:\n    rules:\n      - 'on': died\n        quietSeconds: 5\n",
      'utf8'
    );
    migrate();
    expect(rows()[0]?.['quietSeconds']).toBe(5);
    const after = fs.readFileSync(home.options, 'utf8');
    migrate();
    expect(fs.readFileSync(home.options, 'utf8')).toBe(after);
  });
});

describe('the mob rules list is stated', () => {
  let home: Home;
  let dir: string;
  const said: string[] = [];

  const migrate = (): void =>
    migrateHome({ home, legacyOptions: [], note: (message) => said.push(message) });

  const combat = (): Record<string, unknown> =>
    ((parse(fs.readFileSync(home.options, 'utf8')).automation as Record<string, unknown>)[
      'combat'
    ] ?? {}) as Record<string, unknown>;

  beforeEach(() => {
    said.length = 0;
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-mob-priority-'));
    home = homeAt(dir);
    fs.mkdirSync(path.dirname(home.options), { recursive: true });
  });

  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('writes the empty list into a block that predates it', () => {
    fs.writeFileSync(
      home.options,
      'automation:\n  combat:\n    enabled: true\n    engage: hostile\n',
      'utf8'
    );
    migrate();
    expect(combat()['mobRules']).toEqual([]);
    expect(
      notesOf(said, 'notices.migration.mobRules.one', 'notices.migration.mobRules.many')
    ).toHaveLength(1);
  });

  /* The list somebody wrote by hand is theirs, and running twice changes nothing. */
  it('leaves a stated list alone, and is safe to run again', () => {
    fs.writeFileSync(
      home.options,
      'automation:\n  combat:\n    mobRules:\n      - { mob: gnoll shaman, treat: first }\n',
      'utf8'
    );
    migrate();
    expect(combat()['mobRules']).toEqual([{ mob: 'gnoll shaman', treat: 'first' }]);
    const after = fs.readFileSync(home.options, 'utf8');
    migrate();
    expect(fs.readFileSync(home.options, 'utf8')).toBe(after);
  });

  /* Every character's file, not only the options file. */
  it('writes it into a character that states a combat block of its own', () => {
    fs.writeFileSync(home.options, 'automation:\n  combat:\n    enabled: true\n', 'utf8');
    const scope = home.profile('main');
    fs.mkdirSync(path.dirname(scope.file), { recursive: true });
    fs.writeFileSync(
      scope.file,
      'name: Main\nserver: Home\nautomation:\n  combat:\n    engage: all\n',
      'utf8'
    );
    migrate();
    const profile = parse(fs.readFileSync(scope.file, 'utf8')) as Record<string, unknown>;
    const block = (profile['automation'] as Record<string, unknown>)['combat'] as Record<
      string,
      unknown
    >;
    expect(block['mobRules']).toEqual([]);
  });
});

/**
 * The two lists became one (2026-09-21, todo 104).
 *
 * `combat.avoid` was a flat list of names replaced wholesale per scope;
 * `combat.mobPriority` was a per-monster ranking merged narrowest-wins. One
 * list of rows now, `treat: never` being what `avoid` said.
 */
describe('the two monster lists became one', () => {
  let home: Home;
  let dir: string;
  const said: string[] = [];

  const migrate = (): void =>
    migrateHome({ home, legacyOptions: [], note: (message) => said.push(message) });

  const combat = (): Record<string, unknown> =>
    ((parse(fs.readFileSync(home.options, 'utf8')).automation as Record<string, unknown>)[
      'combat'
    ] ?? {}) as Record<string, unknown>;

  beforeEach(() => {
    said.length = 0;
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-mob-rules-'));
    home = homeAt(dir);
    fs.mkdirSync(path.dirname(home.options), { recursive: true });
  });

  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('turns an avoided monster into a row set to never attack', () => {
    fs.writeFileSync(
      home.options,
      'automation:\n  combat:\n    enabled: true\n    avoid: [town guard, priest]\n',
      'utf8'
    );
    migrate();
    expect(combat()['avoid']).toBeUndefined();
    expect(combat()['mobRules']).toEqual([
      { mob: 'town guard', treat: 'never' },
      { mob: 'priest', treat: 'never' }
    ]);
    expect(
      notesOf(said, 'notices.migration.mobRulesFolded.one', 'notices.migration.mobRulesFolded.many')
    ).toHaveLength(1);
  });

  it('keeps every ranked monster in its band', () => {
    fs.writeFileSync(
      home.options,
      'automation:\n  combat:\n    mobPriority:\n' +
        '      - { mob: gnoll shaman, priority: first }\n' +
        '      - { mob: giant rat, priority: last }\n',
      'utf8'
    );
    migrate();
    expect(combat()['mobPriority']).toBeUndefined();
    expect(combat()['mobRules']).toEqual([
      { mob: 'gnoll shaman', treat: 'first' },
      { mob: 'giant rat', treat: 'last' }
    ]);
  });

  /*
   * A monster on both lists was one the player had said to leave alone, and
   * `normalizeMobRules` keeps the first row for a monster — so the refusal has
   * to be written in front of the band, not behind it.
   */
  it('puts the refusal in front where a monster was on both lists', () => {
    fs.writeFileSync(
      home.options,
      'automation:\n  combat:\n    avoid: [town guard]\n' +
        '    mobPriority:\n      - { mob: town guard, priority: first }\n' +
        '    engage: hostile\n',
      'utf8'
    );
    migrate();
    expect(combat()['mobRules']).toEqual([
      { mob: 'town guard', treat: 'never' },
      { mob: 'town guard', treat: 'first' }
    ]);
    // And where the first of the two keys stood, not at the end of the block.
    const text = fs.readFileSync(home.options, 'utf8');
    expect(text.indexOf('mobRules:')).toBeLessThan(text.indexOf('engage:'));
  });

  it('renames the realm’s own list, which has no avoid half', () => {
    fs.writeFileSync(home.options, 'automation:\n  combat:\n    enabled: true\n', 'utf8');
    const scope = home.server('home');
    fs.mkdirSync(path.dirname(scope.file), { recursive: true });
    fs.writeFileSync(
      scope.file,
      'name: Home\nhost: gmud-tgs\nport: 2427\n' +
        'mobPriority:\n  - { mob: sewer rat, priority: last }\n',
      'utf8'
    );
    migrate();
    const realm = parse(fs.readFileSync(scope.file, 'utf8')) as Record<string, unknown>;
    expect(realm['mobPriority']).toBeUndefined();
    expect(realm['mobRules']).toEqual([{ mob: 'sewer rat', treat: 'last' }]);
  });

  it('is safe to run again', () => {
    fs.writeFileSync(home.options, 'automation:\n  combat:\n    avoid: [town guard]\n', 'utf8');
    migrate();
    const after = fs.readFileSync(home.options, 'utf8');
    said.length = 0;
    migrate();
    expect(fs.readFileSync(home.options, 'utf8')).toBe(after);
    expect(
      notesOf(said, 'notices.migration.mobRulesFolded.one', 'notices.migration.mobRulesFolded.many')
    ).toEqual([]);
  });
});

describe('hiding for the opener is stated', () => {
  let home: Home;
  let dir: string;
  const said: string[] = [];

  const migrate = (): void =>
    migrateHome({ home, legacyOptions: [], note: (message) => said.push(message) });

  const combat = (): Record<string, unknown> =>
    ((parse(fs.readFileSync(home.options, 'utf8')).automation as Record<string, unknown>)[
      'combat'
    ] ?? {}) as Record<string, unknown>;

  beforeEach(() => {
    said.length = 0;
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-hide-opener-'));
    home = homeAt(dir);
    fs.mkdirSync(path.dirname(home.options), { recursive: true });
  });

  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('writes the switch off into a block that predates it, after the opener', () => {
    fs.writeFileSync(
      home.options,
      'automation:\n  combat:\n    enabled: true\n    opener: bs\n    engage: hostile\n',
      'utf8'
    );
    migrate();
    expect(combat()['hideForOpener']).toBe(false);
    const text = fs.readFileSync(home.options, 'utf8');
    expect(text.indexOf('opener:')).toBeLessThan(text.indexOf('hideForOpener:'));
    expect(text.indexOf('hideForOpener:')).toBeLessThan(text.indexOf('engage:'));
    expect(
      notesOf(said, 'notices.migration.hideForOpener.one', 'notices.migration.hideForOpener.many')
    ).toHaveLength(1);
  });

  it('leaves a stated switch alone, and is safe to run again', () => {
    fs.writeFileSync(
      home.options,
      'automation:\n  combat:\n    opener: bs\n    hideForOpener: true\n',
      'utf8'
    );
    migrate();
    expect(combat()['hideForOpener']).toBe(true);
    const after = fs.readFileSync(home.options, 'utf8');
    migrate();
    expect(fs.readFileSync(home.options, 'utf8')).toBe(after);
  });

  it('writes nothing into a file that states no combat block', () => {
    fs.writeFileSync(home.options, 'automation:\n  loot:\n    coins: true\n', 'utf8');
    migrate();
    expect(combat()['hideForOpener']).toBeUndefined();
  });
});

describe('the coins can be shed', () => {
  let home: Home;
  let dir: string;
  const said: string[] = [];

  const migrate = (): void =>
    migrateHome({ home, legacyOptions: [], note: (message) => said.push(message) });

  const loot = (): Record<string, unknown> =>
    ((parse(fs.readFileSync(home.options, 'utf8')).automation as Record<string, unknown>)['loot'] ??
      {}) as Record<string, unknown>;

  beforeEach(() => {
    said.length = 0;
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-shed-coins-'));
    home = homeAt(dir);
    fs.mkdirSync(path.dirname(home.options), { recursive: true });
  });

  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('writes the empty list into a block that predates it, beside the collect list', () => {
    fs.writeFileSync(
      home.options,
      'automation:\n  loot:\n    coins: true\n    coinKinds: [gold]\n    items: []\n',
      'utf8'
    );
    migrate();
    expect(loot()['discardKinds']).toEqual([]);
    const text = fs.readFileSync(home.options, 'utf8');
    // Directly after the list it is exclusive with: a file whose two halves
    // were pages apart would hide the rule between them.
    expect(text.indexOf('coinKinds:')).toBeLessThan(text.indexOf('discardKinds:'));
    expect(text.indexOf('discardKinds:')).toBeLessThan(text.indexOf('items:'));
    expect(
      notesOf(said, 'notices.migration.coinsCanBeShed.one', 'notices.migration.coinsCanBeShed.many')
    ).toHaveLength(1);
  });

  it('carries the paragraph that says what a coin on neither list means', () => {
    fs.writeFileSync(home.options, 'automation:\n  loot:\n    coins: true\n', 'utf8');
    migrate();
    // A phrase the comment's own re-wrapping cannot split.
    expect(fs.readFileSync(home.options, 'utf8')).toContain('different from "throw the copper');
  });

  it('leaves a list somebody filled in alone, and is safe to run again', () => {
    fs.writeFileSync(
      home.options,
      'automation:\n  loot:\n    coins: true\n    discardKinds: [copper]\n',
      'utf8'
    );
    migrate();
    expect(loot()['discardKinds']).toEqual(['copper']);
    const after = fs.readFileSync(home.options, 'utf8');
    migrate();
    expect(fs.readFileSync(home.options, 'utf8')).toBe(after);
  });
});

describe('the quest run is stated', () => {
  let home: Home;
  let dir: string;
  const said: string[] = [];

  const migrate = (): void =>
    migrateHome({ home, legacyOptions: [], note: (message) => said.push(message) });

  const automation = (): Record<string, unknown> =>
    (parse(fs.readFileSync(home.options, 'utf8')).automation ?? {}) as Record<string, unknown>;

  beforeEach(() => {
    said.length = 0;
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-quests-'));
    home = homeAt(dir);
    fs.mkdirSync(path.dirname(home.options), { recursive: true });
  });

  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('writes the block into the options file alone, once, and leaves a stated one alone', () => {
    fs.writeFileSync(home.options, 'automation:\n  movement:\n    openDoors: true\n', 'utf8');
    const profile = home.profile('vaelor');
    fs.mkdirSync(path.dirname(profile.file), { recursive: true });
    fs.writeFileSync(
      profile.file,
      'name: Vaelor\nautomation:\n  movement:\n    sneak: true\n',
      'utf8'
    );
    migrate();
    expect(automation()['quests']).toEqual(DEFAULT_CONFIG.automation.quests);
    expect(parse(fs.readFileSync(profile.file, 'utf8')).automation).not.toHaveProperty('quests');
    const text = fs.readFileSync(home.options, 'utf8');
    migrate();
    expect(fs.readFileSync(home.options, 'utf8')).toBe(text);

    fs.writeFileSync(home.options, 'automation:\n  quests:\n    enabled: false\n', 'utf8');
    migrate();
    expect(automation()['quests']).toEqual({ ...DEFAULT_CONFIG.automation.quests, enabled: false });
  });

  /** The block as the template shipped it and as `statedTheNewAutomation` wrote it, both off. */
  const SHIPPED_OFF = [
    '  # Off, because a run walks across the realm, buys, hunts and fights for as\n' +
      '  # long as the chain takes, and that is a night to sign up for on purpose.\n',
    '  # with `abil` before the next step starts. Off, because a run walks across\n' +
      '  # the realm, buys, hunts and fights for as long as the chain takes.\n'
  ];
  const stated = (paragraph: string, enabled: boolean): string =>
    `automation:\n  movement:\n    openDoors: true\n\n${paragraph}  quests:\n    enabled: ${enabled}\n`;
  const turnedOn = (): string[] =>
    notesOf(said, 'notices.migration.autoQuestOn.one', 'notices.migration.autoQuestOn.many');

  it.each(SHIPPED_OFF)('turns Auto-Quest on under the paragraph that shipped it off', (shipped) => {
    fs.writeFileSync(home.options, stated(shipped, false), 'utf8');
    migrate();
    expect(automation()['quests']).toEqual(DEFAULT_CONFIG.automation.quests);
    expect(fs.readFileSync(home.options, 'utf8')).not.toContain('Off, because');
    expect(turnedOn()).toHaveLength(1);
    expect(said.join(' ')).toContain(home.options);
  });

  it('leaves Auto-Quest off when it is turned off after the move', () => {
    fs.writeFileSync(home.options, stated(SHIPPED_OFF[0]!, false), 'utf8');
    migrate();
    // Positive control: the move happened, so the second run had its chance.
    expect(turnedOn()).toHaveLength(1);
    const off = fs.readFileSync(home.options, 'utf8').replace('enabled: true', 'enabled: false');
    fs.writeFileSync(home.options, off, 'utf8');
    said.length = 0;
    migrate();
    expect(fs.readFileSync(home.options, 'utf8')).toBe(off);
    expect(turnedOn()).toEqual([]);
  });

  it('replaces the paragraph over a block already on, and says nothing', () => {
    fs.writeFileSync(home.options, stated(SHIPPED_OFF[0]!, true), 'utf8');
    migrate();
    expect((automation()['quests'] as Record<string, unknown>)['enabled']).toBe(true);
    expect(fs.readFileSync(home.options, 'utf8')).not.toContain('Off, because');
    expect(turnedOn()).toEqual([]);
  });
});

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
    parse(fs.readFileSync(home.server('para').file, 'utf8')) as Record<string, unknown>;

  function realm(login: string): void {
    const scope = home.server('para');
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
    expect(said.join('\n')).toContain(home.server('para').file);
    // Said, by the matcher the scripts left alone are checked with.
    expect(
      notesOf(
        said,
        'notices.migration.accountJoinedTheScript.one',
        'notices.migration.accountJoinedTheScript.many'
      )
    ).toHaveLength(1);
  });

  it('writes them into the options file and a character that states its own', () => {
    fs.mkdirSync(path.dirname(home.options), { recursive: true });
    fs.writeFileSync(
      home.options,
      "connection:\n  login:\n    steps:\n      - when: 'Please select a character'\n        send: '1'\n",
      'utf8'
    );
    const scope = home.profile('soul');
    fs.mkdirSync(scope.dir, { recursive: true });
    fs.writeFileSync(
      scope.file,
      "server: Paradigm\nlogin:\n  steps:\n    - when: 'Please select a character'\n      send: '2'\n",
      'utf8'
    );
    migrate();

    const options = parse(fs.readFileSync(home.options, 'utf8')) as {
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
        said,
        'notices.migration.accountJoinedTheScript.one',
        'notices.migration.accountJoinedTheScript.many'
      )
    ).toEqual([]);

    realm("login:\n  - when: 'Please enter your selection'\n    send: P\n");
    migrate();
    const after = fs.readFileSync(home.server('para').file, 'utf8');
    migrate();
    expect(fs.readFileSync(home.server('para').file, 'utf8')).toBe(after);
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
        said,
        'notices.migration.accountJoinedTheScript.one',
        'notices.migration.accountJoinedTheScript.many'
      )
    ).toEqual([]);
  });

  it('keeps the comments, and never writes a credential down', () => {
    realm("# The user's own note.\nlogin:\n  - when: 'Please enter your selection'\n    send: P\n");
    migrate();
    const text = fs.readFileSync(home.server('para').file, 'utf8');
    expect(text).toContain("# The user's own note.");
    expect(text).toContain('{user}');
    // Every message names a path and a count; these files hold passwords.
    expect(said.join('\n')).not.toContain('{password}');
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
    parse(fs.readFileSync(home.server('bf').file, 'utf8')) as Record<string, unknown>;

  function realm(login: string): void {
    const scope = home.server('bf');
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
    expect(said.join('\n')).toContain(home.server('bf').file);
    // Said, by the matcher the stated flag is checked with.
    expect(
      notesOf(said, 'notices.migration.pagerRepeats.one', 'notices.migration.pagerRepeats.many')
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
      notesOf(said, 'notices.migration.pagerRepeats.one', 'notices.migration.pagerRepeats.many')
    ).toEqual([]);

    realm(
      "login:\n  - when: 'Login ID'\n    send: '{user}'\n" +
        "  - when: '(N)onstop, (Q)uit, or (C)ontinue?'\n    send: Q\n"
    );
    migrate();
    const after = fs.readFileSync(home.server('bf').file, 'utf8');
    migrate();
    expect(fs.readFileSync(home.server('bf').file, 'utf8')).toBe(after);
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
    const scope = home.server(id);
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
    expect(said.filter((note) => note.includes(file))).toEqual([
      t('notices.migration.shippedLoginCorrected', { file })
    ]);
    expect(loginIn(`${file}.bak`)).toEqual(majorbbs);

    const after = fs.readFileSync(file, 'utf8');
    migrate(false, worlds);
    expect(fs.readFileSync(file, 'utf8')).toBe(after);
    expect(said.filter((note) => note.includes(file))).toEqual([]);
  });

  it('leaves a list the player changed, and a realm that still ships MajorBBS rows', () => {
    const edited = [...(majorbbs as unknown[]), { when: 'Please make your selection', send: 'm' }];
    const omniverse = copy('omniverse-omnimud', edited);
    const bbs = copy('majorbbs', majorbbs);
    const untouched = copy('omniverse-stock', majorbbs);
    migrate(false, worlds);
    // The positive control: the same run corrected the copy nobody changed.
    expect(said).toContain(t('notices.migration.shippedLoginCorrected', { file: untouched }));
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
    const profile = home.profile('festus').file;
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
        said,
        'notices.migration.freedomCureStated.one',
        'notices.migration.freedomCureStated.many'
      )
    ).toHaveLength(1);
    expect(said.join('\n')).toContain(profile);
  });

  it('never overwrites a stated spell, never adds a block the file lacks, and runs twice safely', () => {
    const named = home.profile('soul').file;
    write(named, '    cures:\n      freedom: free\n');
    // A file stating `spells:` without `cures:` takes the whole default and is left alone.
    write(home.options, '    minMana: 0.15\n');
    migrate();
    expect(cures(named)).toEqual({ freedom: 'free' });
    const options = parse(fs.readFileSync(home.options, 'utf8')) as {
      automation: { spells: Record<string, unknown> };
    };
    expect(options.automation.spells['cures']).toBeUndefined();
    expect(
      notesOf(
        said,
        'notices.migration.freedomCureStated.one',
        'notices.migration.freedomCureStated.many'
      )
    ).toEqual([]);

    const bare = home.profile('yang').file;
    write(bare, "    cures:\n      blindness: ''\n");
    migrate();
    const once = fs.readFileSync(bare, 'utf8');
    expect(cures(bare)).toEqual({ blindness: '', freedom: '' });
    migrate();
    expect(fs.readFileSync(bare, 'utf8')).toBe(once);
    expect(
      notesOf(
        said,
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
    const profile = home.profile('festus').file;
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
      notesOf(said, 'notices.migration.manaRest.one', 'notices.migration.manaRest.many')
    ).toHaveLength(1);
    migrate(true);
    expect(fs.readFileSync(profile, 'utf8')).toBe(text);
  });

  it('states Use Meditate at its default where the file never rested for mana (todo 50)', () => {
    const profile = home.profile('soul').file;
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
    const profile = home.profile('festus').file;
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
      notesOf(said, 'notices.migration.partyPacing.one', 'notices.migration.partyPacing.many')
    ).toHaveLength(1);
    migrate(true);
    expect(fs.readFileSync(profile, 'utf8')).toBe(text);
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
        '    keepOutOf: []',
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
    expect(after(movement!, 'sneak', 1)).toEqual(['sneakGiveUp']);
    expect(after(movement!, 'buyLight', 1)).toEqual(['carryLights']);
    expect(after(movement!, 'keepOutOf', 5)).toEqual([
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
    expect(fs.readFileSync(soul, 'utf8')).not.toContain('healMinMana');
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
    fs.mkdirSync(home.globalDir, { recursive: true });
  });

  it('moves the chrome and the console theme to the nearest kept one, keeping comments', () => {
    fs.writeFileSync(
      home.options,
      'ui:\n  # Mine.\n  theme: ayu-light\n  console:\n    darkTheme: tokyo-night\n',
      'utf8'
    );
    const festus = profile('festus', 'ui:\n  theme: one-dark\n');
    migrate();
    const text = fs.readFileSync(home.options, 'utf8');
    const ui = (parse(text) as { ui: { theme: string; console: { darkTheme: string } } }).ui;
    expect(ui.theme).toBe('light');
    expect(ui.console.darkTheme).toBe('catppuccin-mocha');
    expect(text).toContain('# Mine.');
    expect((parse(fs.readFileSync(festus, 'utf8')) as { ui: { theme: string } }).ui.theme).toBe(
      'dracula'
    );
    expect(notesOf(said, 'notices.migration.themeCut')).toHaveLength(3);
  });

  it('leaves a kept theme alone, and is safe to run again', () => {
    fs.writeFileSync(home.options, 'ui:\n  theme: github-light\n', 'utf8');
    const kept = profile('soul', 'ui:\n  theme: nord\n');
    migrate();
    const after = fs.readFileSync(home.options, 'utf8');
    migrate();
    expect(fs.readFileSync(home.options, 'utf8')).toBe(after);
    expect((parse(fs.readFileSync(kept, 'utf8')) as { ui: { theme: string } }).ui.theme).toBe(
      'nord'
    );
    expect(notesOf(said, 'notices.migration.themeCut')).toEqual([]);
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
    fs.mkdirSync(home.globalDir, { recursive: true });
  });

  it('replaces the old paragraph, leaves a custom one, and is safe to run again', () => {
    fs.writeFileSync(home.options, combat(OLD), 'utf8');
    const festus = profile('festus', combat(OLD));
    const yang = profile('yang', combat('    # My own: type `attack` for the plain one.'));
    migrate(true);
    const text = fs.readFileSync(home.options, 'utf8');
    expect(text).toContain('always used instead, and `a` is the plain attack.');
    expect(text).not.toContain('set blank again');
    expect(attackOf(home.options)).toBe('a');
    expect(fs.readFileSync(festus, 'utf8')).toContain('`a` is the plain attack.');
    expect(attackOf(festus)).toBe('a');
    const custom = fs.readFileSync(yang, 'utf8');
    expect(custom).toContain('# My own: type `attack` for the plain one.');
    expect(custom).not.toContain('`a` is the plain attack.');
    expect(notesOf(said, 'notices.migration.attackParagraph')).toHaveLength(2);
    migrate(true);
    expect(fs.readFileSync(home.options, 'utf8')).toBe(text);
    expect(fs.readFileSync(yang, 'utf8')).toBe(custom);
    expect(notesOf(said, 'notices.migration.attackParagraph')).toEqual([]);
  });
});

/* Todo 87: a search finding a player was filed as a passing spell sentence. */
describe('aFoundPlayerIsNoEffect', () => {
  const lore = (): Record<string, Record<string, Record<string, unknown>>> =>
    JSON.parse(fs.readFileSync(home.state('mob-lore.json'), 'utf8')).effects;

  it('drops the found-player sentences, keeps the rest, backs the file up, and runs once', () => {
    fs.mkdirSync(path.dirname(home.state('mob-lore.json')), { recursive: true });
    fs.writeFileSync(
      home.state('mob-lore.json'),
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
    expect(fs.existsSync(`${home.state('mob-lore.json')}.bak`)).toBe(true);
    expect(notesOf(said, 'notices.migration.foundPlayerNoEffect')).toHaveLength(1);
    migrate();
    expect(notesOf(said, 'notices.migration.foundPlayerNoEffect')).toEqual([]);
  });
});

describe('theSightingNamesItsMap', () => {
  it('clears a last room kept as a bare number, keeps its name and time, backs up, and runs once', () => {
    const file = home.state('players.json');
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
    expect(notesOf(said, 'notices.migration.sightingNamesItsMap')).toHaveLength(1);
    migrate();
    expect(notesOf(said, 'notices.migration.sightingNamesItsMap')).toEqual([]);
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
    const server = home.server('paradigm');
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
    write(home.record('belongings', 'festus'), { v: 1, realm: ADDRESS });
    write(home.record('belongings', 'rayzor'), { v: 1, realm: ADDRESS });
    write(home.state('players.json'), {
      v: 1,
      realms: { 'paramud.mudinfo.net-2323': { nusse: { name: 'Nusse' } }, orohost: {} }
    });
    write(home.state('worlds.json'), {
      v: 1,
      realms: { [ADDRESS]: { world: 'paradigm', realm: 'paradigm', at: 1 } },
      speeds: { [ADDRESS]: { speed: 5, at: 1 } }
    });
    write(home.state('mob-lore.json'), {
      v: 1,
      realms: { paradigm: { grue: { kill: 1 } } },
      spawns: { paradigm: { '1/2': { refills: [30] } } },
      killExp: { paradigm: { 'giant rat': { exp: 27, at: 1 } } }
    });
    write(home.state('memory', 'finds-paradigm.json'), {
      version: 1,
      realm: 'paradigm',
      finds: []
    });
  });

  it('restamps each character by its menu answer and files what carries no realm under the first', () => {
    migrate();
    expect(read(home.record('belongings', 'festus')).realm).toBe(PVE);
    expect(read(home.record('belongings', 'rayzor')).realm).toBe(PVP);
    expect(fs.existsSync(`${home.record('belongings', 'rayzor')}.before-realms`)).toBe(true);
    expect(Object.keys(read(home.state('players.json')).realms).sort()).toEqual([
      'orohost',
      realmKey(PVE)
    ]);
    const worlds = read(home.state('worlds.json'));
    expect(worlds.realms[PVP].world).toBe('paradigm');
    expect(worlds.speeds[PVE].speed).toBe(5);
    expect(worlds.realms[ADDRESS].world).toBe('paradigm');
    const lore = read(home.state('mob-lore.json'));
    expect(lore.realms.paradigm).toBeDefined();
    expect(Object.keys(lore.spawns)).toEqual([playedKey('paradigm', PVE)]);
    expect(Object.keys(lore.killExp)).toEqual([playedKey('paradigm', PVE)]);
    const finds = read(home.state('memory', `finds-${playedKey('paradigm', PVE)}.json`));
    expect(finds.realm).toBe(playedStamp('paradigm', PVE));
    expect(fs.existsSync(home.state('memory', 'finds-paradigm.json'))).toBe(false);
    expect(notesOf(said, 'notices.migration.realmIsTheMenusChoice')).toHaveLength(1);

    migrate();
    expect(notesOf(said, 'notices.migration.realmIsTheMenusChoice')).toEqual([]);
    expect(read(home.record('belongings', 'rayzor')).realm).toBe(PVP);
  });

  it('sets aside a world characters on two realms load, and says so once', () => {
    const server = home.server('orohost');
    fs.mkdirSync(server.dir, { recursive: true });
    fs.writeFileSync(server.file, 'name: Local\nhost: orohost\nport: 2427\ndatabase: paradigm\n');
    profile('vaelor', 'server: Local\n');
    migrate();
    expect(read(home.state('mob-lore.json')).spawns).toEqual({});
    expect(read(`${home.state('mob-lore.json')}.before-realms`).spawns.paradigm).toBeDefined();
    expect(fs.existsSync(home.state('memory', 'finds-paradigm.json'))).toBe(false);
    expect(fs.existsSync(home.state('memory', 'finds-paradigm.json.before-realms'))).toBe(true);
    expect(notesOf(said, 'notices.migration.realmRecordsSetAside')).toHaveLength(1);
    migrate();
    expect(notesOf(said, 'notices.migration.realmRecordsSetAside')).toEqual([]);
  });

  it('counts a database file as possibly the shipped world it may load', () => {
    const server = home.server('orohost');
    fs.mkdirSync(server.dir, { recursive: true });
    fs.writeFileSync(
      server.file,
      'name: Local\nhost: orohost\nport: 2427\ndatabase: /data/pmud.zip\n'
    );
    profile('vaelor', 'server: Local\n');
    migrate();
    expect(read(home.state('mob-lore.json')).spawns).toEqual({});
    expect(notesOf(said, 'notices.migration.realmRecordsSetAside')).toHaveLength(1);
  });

  /** A shipped Paradigm world built from `pmud`'s bytes, and a local realm loading `database`. */
  const shippedParadigm = (pmud: Buffer, database: string): MigrationOptions['worlds'] => {
    const shippedDir = path.join(dir, 'world');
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
    const server = home.server('orohost');
    fs.mkdirSync(server.dir, { recursive: true });
    fs.writeFileSync(
      server.file,
      `name: Local\nhost: orohost\nport: 2427\ndatabase: ${database}\n`
    );
    profile('vaelor', 'server: Local\n');
    return { shippedDir, resourcesDir: path.join(dir, 'resources') };
  };

  it("files a world under the one realm loading it when another realm's file is a different archive", () => {
    const gmud = path.join(dir, 'gmud.zip');
    // The same size as the shipped archive, so the hash decides.
    fs.writeFileSync(gmud, 'gmud-bytes');
    migrate(false, shippedParadigm(Buffer.from('pmud-bytes'), gmud));
    expect(Object.keys(read(home.state('mob-lore.json')).spawns)).toEqual([
      playedKey('paradigm', PVE)
    ]);
    expect(notesOf(said, 'notices.migration.realmRecordsSetAside')).toEqual([]);
  });

  it("sets aside a world when another realm's file is that world's very archive", () => {
    const pmud = path.join(dir, 'pmud-copy.zip');
    fs.writeFileSync(pmud, 'pmud-bytes');
    migrate(false, shippedParadigm(Buffer.from('pmud-bytes'), pmud));
    expect(read(home.state('mob-lore.json')).spawns).toEqual({});
    expect(notesOf(said, 'notices.migration.realmRecordsSetAside')).toHaveLength(1);
  });

  it('claims the world a failed load falls back to for a file that cannot be read', () => {
    migrate(false, shippedParadigm(Buffer.from('pmud-bytes'), path.join(dir, 'missing.zip')));
    expect(read(home.state('mob-lore.json')).spawns).toEqual({});
    expect(notesOf(said, 'notices.migration.realmRecordsSetAside')).toHaveLength(1);
  });

  it('keys a converted database by its file name and a realm with no menu by its address', () => {
    fs.rmSync(home.server('paradigm').dir, { recursive: true });
    fs.rmSync(home.profile('festus').dir, { recursive: true });
    fs.rmSync(home.profile('rayzor').dir, { recursive: true });
    const server = home.server('orohost');
    fs.mkdirSync(server.dir, { recursive: true });
    fs.writeFileSync(
      server.file,
      'name: Local\nhost: orohost\nport: 2427\ndatabase: mdb/gmud.zip\n'
    );
    profile('vaelor', 'server: Local\n');
    write(home.state('mob-lore.json'), { v: 1, realms: {}, spawns: { 'gmud.zip': { '1/2': {} } } });
    migrate();
    expect(Object.keys(read(home.state('mob-lore.json')).spawns)).toEqual([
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
    expect(automationOf(home.options)['asks']).toEqual({ inventoryMinutes: 3 });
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
 * `safety.fleeGoto.resume` (`statedTheTeleportResume`): a key added inside a
 * block the file already states reaches nobody through the template.
 */
describe('the teleport resume switch is stated', () => {
  const block = (file: string): Record<string, unknown> =>
    (
      parse(fs.readFileSync(file, 'utf8')) as {
        automation: { safety: { fleeGoto: Record<string, unknown> } };
      }
    ).automation.safety.fleeGoto;

  it('adds it on to a fleeGoto block that predates it, keeps a stated one, and says so', () => {
    const old = home.profile('festus').file;
    const own = home.profile('soul').file;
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
    expect(block(old)).toEqual({ enabled: true, belowHealth: 0.1, resume: true });
    expect(block(own)).toEqual({ enabled: true, resume: false });
    expect(
      notesOf(
        said,
        'notices.migration.teleportResumeStated.one',
        'notices.migration.teleportResumeStated.many'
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
      notesOf(said, 'notices.migration.loopRetries.one', 'notices.migration.loopRetries.many')
    ).toHaveLength(1);
    const before = fs.readFileSync(old, 'utf8');
    migrate(true);
    expect(fs.readFileSync(old, 'utf8')).toBe(before);
    expect(
      notesOf(said, 'notices.migration.loopRetries.one', 'notices.migration.loopRetries.many')
    ).toEqual([]);
  });
});

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isMap, isScalar, parse, parseDocument } from 'yaml';
import { migrateHome } from '../Migration';
import { LoopStore } from '../LoopStore';
import { ServerStore } from '../ServerStore';
import { homeAt } from '../../app/home';
import { DEFAULT_CONFIG } from '../../../shared/config';
import { t } from '../../app/i18n';
import { templateParts } from '../../../shared/i18n';
import { notesOf } from '../../app/copyMatch';
import { OPTIONS, at, migrate, profile, useMigrationHome } from './migrationHome';

useMigrationHome();

describe('bringing an older layout across', () => {
  beforeEach(() => {
    fs.writeFileSync(path.join(at.old, 'user.yaml'), OPTIONS, 'utf8');
    fs.mkdirSync(path.join(at.old, 'profiles'), { recursive: true });
    fs.writeFileSync(
      path.join(at.old, 'profiles', 'vaelor.yaml'),
      "# my main\nserver: GreaterMUD (local)\nautomation:\n  loops:\n    - name: Arena\n      stops:\n        - 'Newhaven, Arena 1/2150'\n        - 'Newhaven, Narrow Road 1/2146'\n",
      'utf8'
    );
    fs.mkdirSync(path.join(at.old, 'memory'), { recursive: true });
    fs.writeFileSync(path.join(at.old, 'memory', 'vaelor.json'), '{}', 'utf8');
  });

  it('moves the options file, the characters and the records with it', () => {
    migrate();
    expect(fs.existsSync(at.home.options)).toBe(true);
    expect(fs.existsSync(at.home.profile('vaelor').file)).toBe(true);
    expect(fs.existsSync(at.home.state('memory', 'vaelor.json'))).toBe(true);
    // And leaves nothing behind to be found again by a later launch.
    expect(fs.existsSync(path.join(at.old, 'user.yaml'))).toBe(false);
  });

  it('keeps the comments, which are the documentation', () => {
    migrate();
    expect(fs.readFileSync(at.home.options, 'utf8')).toContain("# The user's own notes");
    expect(fs.readFileSync(at.home.profile('vaelor').file, 'utf8')).toContain('# my main');
  });

  /*
   * A server acquired a login script and loops of its own, and neither fits in
   * a list inside a global file -- see `ServerStore`.
   */
  it('gives every server its own directory', () => {
    migrate();
    expect(new ServerStore(at.home).all.map((entry) => entry.id).sort()).toEqual([
      'bearfather',
      'greatermud-local'
    ]);
    expect(parse(fs.readFileSync(at.home.options, 'utf8'))['servers']).toBeUndefined();
  });

  /*
   * Comments travel with the node, not with the file -- and `yaml` files a note
   * above `loops:` on the *key* and one above the first `- name:` on the
   * *sequence*, which look identical in the file. Both have to come.
   */
  it('carries a comment written inside the block it moved', () => {
    migrate();
    const text = fs.readFileSync(at.home.server('greatermud-local').file, 'utf8');
    expect(text).toContain('# Added by the server itself');
  });

  it('carries the note somebody wrote above the block itself', () => {
    migrate();
    const loops = fs.readdirSync(at.home.globalLoops);
    const text = fs.readFileSync(path.join(at.home.globalLoops, loops[0]!), 'utf8');
    expect(text).toContain('# The sewers: the lairs a level 6 can reach.');
  });

  it('files each loop where its scope says it belongs', () => {
    migrate();
    const loops = new LoopStore(at.home);
    expect(loops.globalLoops.map((loop) => loop.name)).toEqual(['Sewer loop']);
    expect(loops.forProfile('vaelor').map((loop) => loop.name)).toEqual(['Arena']);
    expect(
      parse(fs.readFileSync(at.home.profile('vaelor').file, 'utf8'))['automation']
    ).toBeUndefined();
  });

  it('says what it did, and never what is inside', () => {
    migrate();
    expect(at.said.join('\n')).toContain(at.home.options);
    expect(at.said).toContain(
      t('notices.migration.serversLifted.many', { count: 2, serversDir: at.home.serversDir })
    );
    expect(at.said.join('\n')).not.toContain('orohost');
  });

  /* Interrupted halfway, it finishes; run twice, it does nothing the second
     time. Both are the same property: every step checks its destination. */
  it('is safe to run again', () => {
    migrate();
    const before = fs.readFileSync(at.home.options, 'utf8');
    migrate();
    expect(fs.readFileSync(at.home.options, 'utf8')).toBe(before);
    expect(at.said).toEqual([]);
    expect(new ServerStore(at.home).all).toHaveLength(2);
  });

  it('leaves an options file already in the new place alone', () => {
    fs.mkdirSync(at.home.globalDir, { recursive: true });
    fs.writeFileSync(at.home.options, 'connection:\n  host: elsewhere\n', 'utf8');
    migrate();
    expect(fs.readFileSync(at.home.options, 'utf8')).toContain('elsewhere');
    // The older file is a leftover, not the truth, and is left where it is.
    expect(fs.existsSync(path.join(at.old, 'user.yaml'))).toBe(true);
  });
});

/*
 * The old layout kept the live files in the same directory as the shipped
 * templates -- `internal.yaml` was both -- so "move everything beside the
 * options file" once carried a repository file off with somebody's characters.
 */
describe('the shipped templates', () => {
  it('are left where they are', () => {
    const template = path.join(at.old, 'internal.yaml');
    fs.writeFileSync(path.join(at.old, 'user.yaml'), 'connection:\n  host: orohost\n', 'utf8');
    fs.writeFileSync(template, 'palette:\n  pinned: []\n', 'utf8');
    at.said = [];
    migrateHome({
      home: at.home,
      legacyOptions: [path.join(at.old, 'user.yaml')],
      keep: [template],
      note: (m) => at.said.push(m)
    });
    expect(fs.existsSync(template)).toBe(true);
    expect(fs.existsSync(at.home.internal)).toBe(false);
  });
});

describe('a file that will not parse', () => {
  it('is left exactly as it is', () => {
    fs.writeFileSync(path.join(at.old, 'user.yaml'), 'servers: [unclosed\n', 'utf8');
    migrate();
    // Moved -- it is still the options file -- but never rewritten: it is
    // somebody's only copy, and rebuilding it from the parts that did parse
    // would discard the rest without asking.
    expect(fs.readFileSync(at.home.options, 'utf8')).toBe('servers: [unclosed\n');
  });
});

describe('nothing to bring across', () => {
  it('does nothing at all, quietly', () => {
    migrate();
    expect(at.said).toEqual([]);
    expect(fs.existsSync(at.home.options)).toBe(false);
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
    fs.mkdirSync(at.home.globalDir, { recursive: true });
    fs.writeFileSync(at.home.options, OPTIONS_WITH, 'utf8');
  });

  it('go from the options file, leaving the two that still mean something', () => {
    migrate();
    expect(parse(fs.readFileSync(at.home.options, 'utf8')).automation.health).toEqual({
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
    const scope = at.home.profile('main');
    fs.mkdirSync(scope.dir, { recursive: true });
    fs.writeFileSync(scope.file, 'automation:\n  health:\n    restUntil: 0.9\n', 'utf8');
    migrate();
    // The block held nothing else, so it goes rather than sitting there empty
    // and reading as a setting somebody meant to fill in.
    expect(parse(fs.readFileSync(scope.file, 'utf8')).automation).toEqual({});
  });

  it('keep the comments, which are the documentation', () => {
    migrate();
    expect(fs.readFileSync(at.home.options, 'utf8')).toContain('# Rest below 60%, stand at 95%.');
  });

  it('say so, naming files and no values', () => {
    migrate();
    const said_ = at.said.join('\n');
    expect(notesOf(at.said, 'notices.migration.restThresholdsDropped.one')).toHaveLength(1);
    expect(said_).toContain(at.home.options);
    expect(said_).not.toContain('0.95');
  });

  it('is safe to run again', () => {
    migrate();
    const after = fs.readFileSync(at.home.options, 'utf8');
    migrate();
    expect(fs.readFileSync(at.home.options, 'utf8')).toBe(after);
    expect(
      notesOf(
        at.said,
        'notices.migration.restThresholdsDropped.one',
        'notices.migration.restThresholdsDropped.many'
      )
    ).toEqual([]);
  });

  it('leaves a file that never had them alone', () => {
    fs.writeFileSync(at.home.options, 'automation:\n  health:\n    restBelow: 0.6\n', 'utf8');
    migrate();
    expect(
      notesOf(
        at.said,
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
    migrateHome({ home: at.home, legacyOptions: [], note: (message) => at.said.push(message) });

  const combatOf = () =>
    parse(fs.readFileSync(at.home.options, 'utf8')).automation.combat as Record<string, unknown>;
  const healthOf = () =>
    parse(fs.readFileSync(at.home.options, 'utf8')).automation.health as Record<string, unknown>;

  beforeEach(() => {
    at.said.length = 0;
    at.dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-combat-went-'));
    at.home = homeAt(at.dir);
    fs.mkdirSync(path.dirname(at.home.options), { recursive: true });
  });

  afterEach(() => fs.rmSync(at.dir, { recursive: true, force: true }));

  /*
   * `joinFights: false` was *be polite*, so it becomes `politeAttacks: true`
   * and the character keeps standing aside. The negation is the whole point:
   * carrying the value across unflipped would reverse what the file asked for.
   */
  it('flips a stated joinFights into politeAttacks, keeping the behaviour', () => {
    fs.writeFileSync(at.home.options, 'automation:\n  combat:\n    joinFights: false\n', 'utf8');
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
    fs.writeFileSync(at.home.options, 'automation:\n  combat:\n    joinFights: true\n', 'utf8');
    migrate();
    expect(combatOf()).not.toHaveProperty('politeAttacks');
  });

  it('drops the four keys that no longer decide anything', () => {
    fs.writeFileSync(
      at.home.options,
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
      at.home.options,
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
      at.home.options,
      'automation:\n  health:\n    drinkHealingPotionBelow: 0\n    potionVerb: drink\n',
      'utf8'
    );
    migrate();
    expect(healthOf()['potions'] ?? []).toEqual([]);
  });

  /* The player's own rows are theirs: a carried slot goes after them. */
  it('appends a carried slot after rows the player wrote', () => {
    fs.writeFileSync(
      at.home.options,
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
        at.said,
        'notices.migration.combatAndPotionSettings.one',
        'notices.migration.combatAndPotionSettings.many'
      )
    ).toHaveLength(1);
  });

  it('is safe to run again, and leaves a file that never had them alone', () => {
    fs.writeFileSync(at.home.options, 'automation:\n  combat:\n    joinFights: false\n', 'utf8');
    migrate();
    const after = fs.readFileSync(at.home.options, 'utf8');
    at.said.length = 0;
    migrate();
    expect(fs.readFileSync(at.home.options, 'utf8')).toBe(after);
    expect(
      notesOf(
        at.said,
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
    fs.mkdirSync(at.home.globalDir, { recursive: true });
    fs.writeFileSync(at.home.options, OPTIONS_WITH, 'utf8');
  });

  it('goes from the options file, leaving the rest of the block', () => {
    migrate();
    expect(parse(fs.readFileSync(at.home.options, 'utf8')).automation.combat).toEqual({
      attack: 'kic',
      engage: 'hostile',
      // Written by `statedTheEntityPredicates` in the same run, after this
      // step, at the defaults that change nothing.
      maxTargetHealth: 0,
      minMobs: 0,
      maxMonsterExperience: 0,
      // And by `statedTheHideForOpener`, off.
      hideForOpener: false,
      // And by `statedTheSmashWeapon`, blank.
      smashWeapon: '',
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
    const scope = at.home.profile('main');
    fs.mkdirSync(scope.dir, { recursive: true });
    fs.writeFileSync(scope.file, 'automation:\n  combat:\n    rounds: [bash]\n', 'utf8');
    migrate();
    // The block held nothing else, so it goes rather than sitting there empty
    // and reading as a setting somebody meant to fill in.
    expect(parse(fs.readFileSync(scope.file, 'utf8')).automation).toEqual({});
  });

  it('keeps the comments, which are the documentation', () => {
    migrate();
    expect(fs.readFileSync(at.home.options, 'utf8')).toContain(
      '# Fighting for you, rather than keeping you alive.'
    );
  });

  it('says so, naming files and no values', () => {
    migrate();
    const said_ = at.said.join('\n');
    expect(notesOf(at.said, 'notices.migration.roundMacroDropped.one')).toHaveLength(1);
    expect(said_).toContain(at.home.options);
    expect(said_).not.toContain('kic');
  });

  it('is safe to run again', () => {
    migrate();
    const after = fs.readFileSync(at.home.options, 'utf8');
    migrate();
    expect(fs.readFileSync(at.home.options, 'utf8')).toBe(after);
    expect(
      notesOf(
        at.said,
        'notices.migration.roundMacroDropped.one',
        'notices.migration.roundMacroDropped.many'
      )
    ).toEqual([]);
  });

  it('leaves a file that never had it alone', () => {
    fs.writeFileSync(at.home.options, 'automation:\n  combat:\n    attack: a\n', 'utf8');
    migrate();
    expect(
      notesOf(
        at.said,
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
      (parse(fs.readFileSync(at.home.options, 'utf8')).automation as Record<string, unknown>)[
        'safety'
      ] as Record<string, unknown>
    )['fleeGoto'];

  beforeEach(() => {
    fs.mkdirSync(at.home.globalDir, { recursive: true });
  });

  it('is stated off, beside the retreat, with the template’s paragraph', () => {
    fs.writeFileSync(at.home.options, SAFETY, 'utf8');
    migrate(true);
    expect(fleeGoto()).toEqual({
      enabled: false,
      belowHealth: 0.2,
      command: '',
      resume: true,
      inParty: true
    });
    const text = fs.readFileSync(at.home.options, 'utf8');
    expect(text.indexOf('fleeGoto')).toBeGreaterThan(text.indexOf('retreat'));
    expect(text.indexOf('fleeGoto')).toBeLessThan(text.indexOf('hangUp'));
    expect(text).toMatch(/sys go sil/);
  });

  it('leaves a file that already states it alone, and runs once', () => {
    fs.writeFileSync(
      at.home.options,
      `${SAFETY}    fleeGoto:\n      enabled: true\n      belowHealth: 0.1\n`,
      'utf8'
    );
    migrate(true);
    migrate(true);
    expect(fleeGoto()).toEqual({
      enabled: true,
      belowHealth: 0.1,
      resume: true,
      inParty: true
    });
    // Positive control: the same run states it where it is missing.
    fs.writeFileSync(at.home.options, SAFETY, 'utf8');
    migrate(true);
    expect(fleeGoto()).toMatchObject({ enabled: false });
  });
});

describe('the party recap switch', () => {
  beforeEach(() => {
    fs.mkdirSync(at.home.globalDir, { recursive: true });
  });

  it('is stated after the mark, with the template’s paragraph, in a file that lacks it', () => {
    fs.writeFileSync(
      at.home.options,
      'ui:\n  showHud: true\n  showLogo: true\n  density: auto\n',
      'utf8'
    );
    migrate(true);
    const text = fs.readFileSync(at.home.options, 'utf8');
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
    fs.writeFileSync(at.home.options, 'ui:\n  showLogo: true\n  partyRecap: false\n', 'utf8');
    migrate();
    const text = fs.readFileSync(at.home.options, 'utf8');
    expect((parse(text).ui as Record<string, unknown>)['partyRecap']).toBe(false);
    expect(text.match(/partyRecap/g)).toHaveLength(1);
  });
});

describe('the tab rail hiding', () => {
  beforeEach(() => {
    fs.mkdirSync(at.home.globalDir, { recursive: true });
  });

  it('is stated off after the tabs, with the template’s paragraph, in a file that lacks it', () => {
    fs.writeFileSync(at.home.options, 'ui:\n  tabs: left\n  showHud: true\n', 'utf8');
    migrate(true);
    const text = fs.readFileSync(at.home.options, 'utf8');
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
    fs.writeFileSync(at.home.options, 'ui:\n  tabs: right\n  tabsAutoHide: true\n', 'utf8');
    migrate();
    const text = fs.readFileSync(at.home.options, 'utf8');
    expect((parse(text).ui as Record<string, unknown>)['tabsAutoHide']).toBe(true);
    expect(text.match(/tabsAutoHide/g)).toHaveLength(1);
  });
});

describe('the cards’ side', () => {
  beforeEach(() => {
    fs.mkdirSync(at.home.globalDir, { recursive: true });
  });

  it('is stated right after the tab hiding in a file that lacks it', () => {
    fs.writeFileSync(
      at.home.options,
      'ui:\n  tabs: right\n  tabsAutoHide: false\n  showHud: true\n',
      'utf8'
    );
    migrate(true);
    const text = fs.readFileSync(at.home.options, 'utf8');
    expect((parse(text).ui as Record<string, unknown>)['cards']).toBe('right');
    expect(text.indexOf('cards:')).toBeGreaterThan(text.indexOf('tabsAutoHide'));
    expect(text.indexOf('cards:')).toBeLessThan(text.indexOf('showHud'));
  });

  it('leaves a file that already states it alone', () => {
    fs.writeFileSync(at.home.options, 'ui:\n  tabs: right\n  cards: left\n', 'utf8');
    migrate();
    const text = fs.readFileSync(at.home.options, 'utf8');
    expect((parse(text).ui as Record<string, unknown>)['cards']).toBe('left');
    expect(text.match(/cards:/g)).toHaveLength(1);
  });
});

describe('the old map going', () => {
  beforeEach(() => {
    fs.mkdirSync(at.home.globalDir, { recursive: true });
  });

  it('takes the map style and its paragraph out, and keeps the keys around it', () => {
    fs.writeFileSync(
      at.home.options,
      'ui:\n  # the route\n  routeView: line\n\n  # which map\n  mapStyle: classic\n\n' +
        '  # the bar\n  activityBar: false\n',
      'utf8'
    );
    migrate();
    const text = fs.readFileSync(at.home.options, 'utf8');
    const ui = parse(text).ui as Record<string, unknown>;
    expect(ui).toMatchObject({ routeView: 'line', activityBar: false });
    expect(text).not.toMatch(/mapStyle|which map/);
    expect(text).toContain('# the route');
    expect(text).toContain('# the bar');
  });

  it('takes a paragraph that leads the block with the key it was about', () => {
    fs.writeFileSync(
      at.home.options,
      'ui:\n  # which map\n  mapStyle: compass\n  # the bar\n  activityBar: false\n',
      'utf8'
    );
    migrate();
    const text = fs.readFileSync(at.home.options, 'utf8');
    expect(text).not.toMatch(/mapStyle|which map/);
    expect(text).toContain('# the bar');
  });
});

describe('the activity bar above the console', () => {
  beforeEach(() => {
    fs.mkdirSync(at.home.globalDir, { recursive: true });
  });

  it('is stated as on after the route view, with the template’s paragraph', () => {
    fs.writeFileSync(at.home.options, 'ui:\n  routeView: legs\n  showHud: true\n', 'utf8');
    migrate(true);
    const text = fs.readFileSync(at.home.options, 'utf8');
    expect((parse(text).ui as Record<string, unknown>)['activityBar']).toBe(true);
    expect(text.indexOf('activityBar')).toBeGreaterThan(text.indexOf('routeView'));
    expect(text.indexOf('activityBar')).toBeLessThan(text.indexOf('showHud'));
    const ui = parseDocument(text).get('ui', true);
    const key = isMap(ui)
      ? ui.items.find((item) => isScalar(item.key) && item.key.value === 'activityBar')?.key
      : undefined;
    expect(isScalar(key) ? (key.commentBefore ?? '') : '').not.toBe('');
  });

  it('leaves a file that already put it away alone', () => {
    fs.writeFileSync(at.home.options, 'ui:\n  routeView: legs\n  activityBar: false\n', 'utf8');
    migrate();
    const text = fs.readFileSync(at.home.options, 'utf8');
    expect((parse(text).ui as Record<string, unknown>)['activityBar']).toBe(false);
    expect(text.match(/activityBar/g)).toHaveLength(1);
  });
});

describe('the style the window wears', () => {
  beforeEach(() => {
    fs.mkdirSync(at.home.globalDir, { recursive: true });
  });

  it('is stated as the look the client has, after the theme', () => {
    fs.writeFileSync(at.home.options, 'ui:\n  theme: nord\n  showHud: true\n', 'utf8');
    migrate(true);
    const text = fs.readFileSync(at.home.options, 'utf8');
    expect((parse(text).ui as Record<string, unknown>)['style']).toBe('glass');
    expect(text.indexOf('style:')).toBeGreaterThan(text.indexOf('theme:'));
  });

  it('leaves a file that already chose one alone', () => {
    fs.writeFileSync(at.home.options, 'ui:\n  theme: nord\n  style: codex\n', 'utf8');
    migrate();
    const text = fs.readFileSync(at.home.options, 'utf8');
    expect((parse(text).ui as Record<string, unknown>)['style']).toBe('codex');
  });
});

describe('the mark at the head of the card rail', () => {
  beforeEach(() => {
    fs.mkdirSync(at.home.globalDir, { recursive: true });
  });

  it('is stated beside the other piece of chrome it is a question about', () => {
    fs.writeFileSync(at.home.options, 'ui:\n  showHud: true\n  density: auto\n', 'utf8');
    migrate();
    const text = fs.readFileSync(at.home.options, 'utf8');
    expect((parse(text).ui as Record<string, unknown>)['showLogo']).toBe(true);
    // Beside `showHud`, not appended after the density: the two are the same
    // question asked about two pieces of chrome.
    expect(text.indexOf('showLogo')).toBeGreaterThan(text.indexOf('showHud'));
    expect(text.indexOf('showLogo')).toBeLessThan(text.indexOf('density'));
  });

  it('brings the paragraph that explains it, because the file is the documentation', () => {
    fs.writeFileSync(at.home.options, 'ui:\n  showHud: true\n', 'utf8');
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
      (parse(fs.readFileSync(at.home.options, 'utf8')).ui as Record<string, unknown>)['showLogo']
    ).toBe(true);
    expect(paragraph(at.home.options).join('')).not.toBe('');
    expect(paragraph(at.home.options)).toEqual(
      paragraph(path.resolve('resources/config/default.yaml'))
    );
  });

  it('leaves a file that already states it alone, however it was answered', () => {
    fs.writeFileSync(at.home.options, 'ui:\n  showHud: true\n  showLogo: false\n', 'utf8');
    migrate();
    migrate();
    expect(
      (parse(fs.readFileSync(at.home.options, 'utf8')).ui as Record<string, unknown>)['showLogo']
    ).toBe(false);
  });

  /*
   * The options file only. It is a fact about the client rather than about a
   * character, and writing it into every profile would put a per-character
   * override in front of somebody who never asked for one.
   */
  it('does not write itself into a character', () => {
    fs.writeFileSync(at.home.options, 'ui:\n  showHud: true\n', 'utf8');
    const scope = at.home.profile('main');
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
    fs.writeFileSync(at.home.options, 'terminal:\n  scrollback: 100\n', 'utf8');
    migrate();
    expect(parse(fs.readFileSync(at.home.options, 'utf8')).ui).toBeUndefined();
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
    const parsed = parse(fs.readFileSync(at.home.options, 'utf8')) as {
      automation: { movement: Record<string, unknown>; health: Record<string, unknown> };
    };
    return {
      pick: parsed.automation.movement['pickLocks'],
      med: parsed.automation.health['useMeditate']
    };
  };

  beforeEach(() => {
    fs.mkdirSync(at.home.globalDir, { recursive: true });
  });

  it('turns on a false under the old note, once, and says so', () => {
    fs.writeFileSync(at.home.options, stale, 'utf8');
    migrate(true);
    expect(answers()).toEqual({ pick: true, med: true });
    expect(fs.readFileSync(at.home.options, 'utf8')).not.toContain(
      'cannot check the character has'
    );
    expect(
      notesOf(
        at.said,
        'notices.migration.sheetAnswersSkills.one',
        'notices.migration.sheetAnswersSkills.many'
      )
    ).toHaveLength(1);
    // Switched off by hand under the new note: never moved again.
    const after = fs.readFileSync(at.home.options, 'utf8');
    fs.writeFileSync(
      at.home.options,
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
      at.home.options,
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
    fs.mkdirSync(at.home.globalDir, { recursive: true });
  });

  it('moves the two the client wrote, and not the lock-pick', () => {
    fs.writeFileSync(
      at.home.options,
      movement('    openDoors: false\n    bashDoors: false\n    pickLocks: false\n'),
      'utf8'
    );
    migrate();
    const parsed = parse(fs.readFileSync(at.home.options, 'utf8')) as Record<string, unknown>;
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
    const file = path.join(at.home.profilesDir, 'vaelor', 'profile.yaml');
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
      at.home.options,
      movement('    openTries: 1\n    pickLocks: false\n    pickTries: 3\n'),
      'utf8'
    );
    migrate();
    expect(fs.readFileSync(at.home.options, 'utf8')).not.toContain('openDoors');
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
    fs.writeFileSync(at.home.options, stated(false), 'utf8');
    migrate();
    // What somebody does afterwards is theirs: only `false` moves, so a file
    // switched back off by hand is left exactly as it was found.
    fs.writeFileSync(at.home.options, stated(true), 'utf8');
    migrate();
    const parsed = parse(fs.readFileSync(at.home.options, 'utf8')) as Record<string, unknown>;
    expect(
      ((parsed['automation'] as Record<string, unknown>)['movement'] as Record<string, unknown>)[
        'openDoors'
      ]
    ).toBe(true);
    expect(
      notesOf(at.said, 'notices.migration.doorsOpened.one', 'notices.migration.doorsOpened.many')
    ).toEqual([]);
  });

  it('says so, and names the file', () => {
    fs.writeFileSync(at.home.options, movement('    openDoors: false\n'), 'utf8');
    migrate();
    expect(notesOf(at.said, 'notices.migration.doorsOpened.one')).toHaveLength(1);
    expect(at.said.join(' ')).toContain(at.home.options);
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
    fs.mkdirSync(at.home.globalDir, { recursive: true });
  });

  const both = (wards: boolean): string =>
    'automation:\n  health:\n    restBelow: 0.4\n' +
    `  movement:\n    openDoors: true\n    useWards: ${wards}\n`;

  const health = (file: string): Record<string, unknown> => {
    const parsed = parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
    return (parsed['automation'] as Record<string, unknown>)['health'] as Record<string, unknown>;
  };

  it('moves the key, turns it on, and leaves the rest of movement alone', () => {
    fs.writeFileSync(at.home.options, both(false), 'utf8');
    migrate();
    const text = fs.readFileSync(at.home.options, 'utf8');
    const parsed = parse(text) as Record<string, unknown>;
    const movement = (parsed['automation'] as Record<string, unknown>)['movement'] as Record<
      string,
      unknown
    >;
    expect(movement['useWards']).toBeUndefined();
    expect(movement['openDoors']).toBe(true);
    expect(health(at.home.options)['useWards']).toBe(true);
    // And it carries its own sentence in, as every key this writes does.
    expect(text).toContain('waterskin');
  });

  it("reaches a character's own file, and a stated `true` travels unchanged", () => {
    const file = path.join(at.home.profilesDir, 'festus', 'profile.yaml');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, both(true), 'utf8');
    migrate();
    expect(health(file)['useWards']).toBe(true);
  });

  it('states it under health for a file that never had it, and says so once', () => {
    fs.writeFileSync(at.home.options, 'automation:\n  health:\n    restBelow: 0.4\n', 'utf8');
    migrate();
    expect(health(at.home.options)['useWards']).toBe(true);
    // Nothing moved, so the move is not announced — the statement pass has
    // its own sentence for a key it added.
    expect(
      notesOf(at.said, 'notices.migration.wardsMoved.one', 'notices.migration.wardsMoved.many')
    ).toEqual([]);
  });

  it('says so and names the file when it does move one', () => {
    fs.writeFileSync(at.home.options, both(false), 'utf8');
    migrate();
    expect(notesOf(at.said, 'notices.migration.wardsMoved.one')).toHaveLength(1);
    expect(at.said.join(' ')).toContain(at.home.options);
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
    fs.mkdirSync(at.home.globalDir, { recursive: true });
  });

  it('moves the 30 the client wrote, said, and leaves a figure somebody chose', () => {
    fs.writeFileSync(at.home.options, party(30), 'utf8');
    const chosen = profile('vaelor', party(45));
    migrate();
    expect(stated(at.home.options)).toBe(DEFAULT_CONFIG.automation.party.reinviteMinutes);
    expect(stated(chosen)).toBe(45);
    expect(notesOf(at.said, 'notices.migration.reinviteADay.one')).toHaveLength(1);
    expect(at.said.join(' ')).toContain(at.home.options);
    migrate();
    expect(notesOf(at.said, 'notices.migration.reinviteADay.one')).toEqual([]);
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
    fs.mkdirSync(at.home.globalDir, { recursive: true });
  });

  it('moves the 5 the client wrote, said, and leaves a figure somebody chose', () => {
    fs.writeFileSync(at.home.options, party(5), 'utf8');
    const chosen = profile('vaelor', party(10));
    migrate();
    expect(stated(at.home.options)).toBe(0);
    expect(stated(chosen)).toBe(10);
    expect(notesOf(at.said, 'notices.migration.regroupUntilBack.one')).toHaveLength(1);
    expect(at.said.join(' ')).toContain(at.home.options);
    migrate();
    expect(notesOf(at.said, 'notices.migration.regroupUntilBack.one')).toEqual([]);
  });
});

describe('the hang-up refusal becoming whether the realm charges', () => {
  beforeEach(() => {
    fs.mkdirSync(at.home.globalDir, { recursive: true });
  });

  const block = (clean: boolean): string =>
    `automation:\n  safety:\n    hangUp:\n      enabled: true\n      onlyWhenClean: ${clean}\n`;
  const hangUp = (file: string): Record<string, unknown> => {
    const parsed = parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
    const automation = parsed['automation'] as Record<string, Record<string, unknown>>;
    return automation['safety']!['hangUp'] as Record<string, unknown>;
  };
  it('gives the options file the new default, with its sentence', () => {
    fs.writeFileSync(at.home.options, block(true), 'utf8');
    migrate();
    // The naked hang-up's two keys (todo 118) are another migration's.
    expect(hangUp(at.home.options)).toMatchObject({ enabled: true, penalties: false });
    expect(hangUp(at.home.options)).not.toHaveProperty('onlyWhenClean');
    expect(fs.readFileSync(at.home.options, 'utf8')).toContain('charges for a hang-up');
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
    fs.writeFileSync(at.home.options, block(true), 'utf8');
    migrate();
    expect(notesOf(at.said, 'notices.migration.hangPenalties.one')).toHaveLength(1);
    expect(at.said.join(' ')).toContain(at.home.options);
    const after = fs.readFileSync(at.home.options, 'utf8');
    migrate();
    expect(fs.readFileSync(at.home.options, 'utf8')).toBe(after);
    expect(
      notesOf(
        at.said,
        'notices.migration.hangPenalties.one',
        'notices.migration.hangPenalties.many'
      )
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
    fs.mkdirSync(at.home.globalDir, { recursive: true });
  });

  const alertsIn = (text: string): Record<string, unknown> =>
    ((parse(text).ui as Record<string, unknown>)['alerts'] as Record<string, unknown>) ?? {};
  // Without the `mentioned`, `boss-due` and `exp-slow` rows the migration ships, which have their own test.
  const rulesIn = (text: string): Record<string, unknown>[] =>
    ((alertsIn(text)['rules'] as Record<string, unknown>[]) ?? []).filter(
      (rule) => !['mentioned', 'boss-due', 'exp-slow'].includes(String(rule['on']))
    );

  it('turns a muted channel into a row that does not alert', () => {
    fs.writeFileSync(at.home.options, 'ui:\n  alerts:\n    mute: [movement, items]\n', 'utf8');
    migrate();
    const written = fs.readFileSync(at.home.options, 'utf8');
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
      at.home.options,
      'ui:\n  alerts:\n    finds:\n      items: [ring]\n      cashOverCopper: 5000\n',
      'utf8'
    );
    migrate();
    const written = fs.readFileSync(at.home.options, 'utf8');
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
      at.home.options,
      'ui:\n  alerts:\n    desktop:\n      enabled: true\n      mute: [arrived]\n',
      'utf8'
    );
    migrate();
    const written = fs.readFileSync(at.home.options, 'utf8');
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
    fs.writeFileSync(at.home.options, 'ui:\n  alerts:\n    minimum: critical\n', 'utf8');
    migrate();
    const written = fs.readFileSync(at.home.options, 'utf8');
    expect(alertsIn(written)['minimum']).toBeUndefined();
    // No rows are invented *for the floor*; the shipped ones arrive from
    // `statedTheAlertRules`, which runs after this and is tested on its own.
    expect(alertsIn(written)['rules']).toEqual(DEFAULT_CONFIG.ui.alerts.rules);
    expect(notesOf(at.said, 'notices.migration.alertFloorDropped')).toHaveLength(1);
    expect(at.said.join(' ')).toContain(at.home.options);
  });

  /* Their own rows were always the more specific statement, so these go after. */
  it('appends after the rows the player already wrote', () => {
    fs.writeFileSync(
      at.home.options,
      'ui:\n  alerts:\n    rules:\n      - on: health\n        value: 30\n    mute: [items]\n',
      'utf8'
    );
    migrate();
    const rows = rulesIn(fs.readFileSync(at.home.options, 'utf8'));
    expect(rows.map((row) => row['on'])).toEqual(['health', 'item-found']);
  });

  it('leaves a converted file alone on a second run', () => {
    fs.writeFileSync(at.home.options, 'ui:\n  alerts:\n    mute: [movement]\n', 'utf8');
    migrate();
    const once = fs.readFileSync(at.home.options, 'utf8');
    migrate();
    expect(fs.readFileSync(at.home.options, 'utf8')).toBe(once);
  });

  it('does nothing to a file with no alerts block to reach into', () => {
    fs.writeFileSync(at.home.options, 'ui:\n  showHud: true\n', 'utf8');
    migrate();
    expect(fs.readFileSync(at.home.options, 'utf8')).not.toContain('alerts');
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
    fs.mkdirSync(at.home.globalDir, { recursive: true });
  });

  const alertsIn = (text: string): Record<string, unknown> =>
    ((parse(text).ui as Record<string, unknown>)['alerts'] as Record<string, unknown>) ?? {};
  // The rows the file stated; the `mentioned`, `boss-due` and `exp-slow` rows added beside them are asserted on their own.
  const rulesIn = (text: string): Record<string, unknown>[] =>
    ((alertsIn(text)['rules'] as Record<string, unknown>[]) ?? []).filter(
      (rule) => !['mentioned', 'boss-due', 'exp-slow'].includes(String(rule['on']))
    );
  const mentionedIn = (text: string): Record<string, unknown> | undefined =>
    (alertsIn(text)['rules'] as Record<string, unknown>[]).find(
      (rule) => rule['on'] === 'mentioned'
    );

  /* The shipped answer says nothing new: the rows are left exactly as written. */
  it('removes the block and leaves the rows alone where it said the default', () => {
    fs.writeFileSync(
      at.home.options,
      'ui:\n  alerts:\n    rules:\n      - on: health\n        notify: true\n' +
        '    desktop:\n      enabled: true\n      whileFocused: false\n',
      'utf8'
    );
    migrate();
    const written = fs.readFileSync(at.home.options, 'utf8');
    expect(alertsIn(written)['desktop']).toBeUndefined();
    /*
     * The row is untouched, `whileFocused` included: the file never stated it,
     * and writing it here would put the migration's opinion into a list the
     * player owns. `normalizeAlertRules` reads an absent one as off.
     */
    expect(rulesIn(written)).toEqual([expect.objectContaining({ on: 'health', notify: true })]);
    expect(rulesIn(written)[0]!['whileFocused']).toBeUndefined();
    expect(notesOf(at.said, 'notices.migration.desktopSwitchesBecameRows')).toHaveLength(1);
  });

  /*
   * `enabled: false` outranked every row, so the same silence is kept -- said
   * where it can now be undone one row at a time, and said out loud because
   * notifications going quiet is a thing somebody may want to put back.
   */
  it('turns every row\u2019s notify off where notifications were switched off', () => {
    fs.writeFileSync(
      at.home.options,
      'ui:\n  alerts:\n    rules:\n      - on: health\n        notify: true\n' +
        '        whileFocused: true\n      - on: arrived\n        notify: true\n' +
        '    desktop:\n      enabled: false\n',
      'utf8'
    );
    migrate();
    const written = fs.readFileSync(at.home.options, 'utf8');
    expect(rulesIn(written)).toEqual([
      expect.objectContaining({ on: 'health', notify: false, whileFocused: false }),
      expect.objectContaining({ on: 'arrived', notify: false })
    ]);
    // The row added in the same run is silenced with the rest.
    expect(mentionedIn(written)).toMatchObject({ notify: false, whileFocused: false });
    expect(notesOf(at.said, 'notices.migration.desktopSwitchesSilenced')).toHaveLength(1);
  });

  /* `whileFocused: true` meant it for everything raised, so every notifying
     row gains it -- and a row that does not notify does not, because there it
     would mean nothing. */
  it('carries a standing while-focused onto the rows that notify, and only those', () => {
    fs.writeFileSync(
      at.home.options,
      'ui:\n  alerts:\n    rules:\n      - on: health\n        notify: true\n' +
        '      - on: arrived\n        notify: false\n' +
        '    desktop:\n      enabled: true\n      whileFocused: true\n',
      'utf8'
    );
    migrate();
    const rows = rulesIn(fs.readFileSync(at.home.options, 'utf8'));
    expect(rows).toEqual([
      expect.objectContaining({ on: 'health', notify: true, whileFocused: true }),
      expect.objectContaining({ on: 'arrived', notify: false })
    ]);
    // Not written where it would mean nothing, rather than written as false.
    expect(rows[1]!['whileFocused']).toBeUndefined();
  });

  it('leaves a converted file alone on a second run', () => {
    fs.writeFileSync(
      at.home.options,
      'ui:\n  alerts:\n    rules:\n      - on: health\n        notify: true\n' +
        '    desktop:\n      whileFocused: true\n',
      'utf8'
    );
    migrate();
    const once = fs.readFileSync(at.home.options, 'utf8');
    migrate();
    expect(fs.readFileSync(at.home.options, 'utf8')).toBe(once);
  });

  /* A character's own file carries its own rows, so it is walked too. */
  it('reaches a character\u2019s own file', () => {
    const profile = at.home.profile('thorn');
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
    fs.mkdirSync(at.home.globalDir, { recursive: true });
  });

  it('is stated with all three of its keys, and on', () => {
    fs.writeFileSync(at.home.options, 'ui:\n  showHud: true\n  showLogo: true\n', 'utf8');
    migrate();
    const ui = parse(fs.readFileSync(at.home.options, 'utf8')).ui as Record<string, unknown>;
    expect(ui['console']).toEqual({ palette: 'theme', keepDark: true, darkTheme: 'dark' });
  });

  it("brings the template's own paragraph rather than a copy of it", () => {
    fs.writeFileSync(at.home.options, 'ui:\n  showLogo: true\n', 'utf8');
    migrate(true);
    expect(fs.readFileSync(at.home.options, 'utf8')).toMatch(/ANSI art drawn against black/);
  });

  it('leaves a file that already answered it alone, twice over', () => {
    fs.writeFileSync(
      at.home.options,
      'ui:\n  showLogo: true\n  console:\n    keepDark: false\n    darkTheme: nord\n',
      'utf8'
    );
    migrate();
    migrate();
    const ui = parse(fs.readFileSync(at.home.options, 'utf8')).ui as Record<string, unknown>;
    // The palette is added — the block predates it — and the two keys the file
    // did answer are left exactly as they were.
    expect(ui['console']).toEqual({ palette: 'theme', keepDark: false, darkTheme: 'nord' });
  });

  // The console block written before 2026-09-08 has two keys, not three, and a
  // setting absent from the file is one nobody reading the file can find.
  it('adds the palette to a console block that predates it, at its head', () => {
    fs.writeFileSync(
      at.home.options,
      'ui:\n  showLogo: true\n  console:\n    keepDark: false\n    darkTheme: nord\n',
      'utf8'
    );
    migrate();
    const text = fs.readFileSync(at.home.options, 'utf8');
    expect(text).toMatch(/console:\n(?:\s*#[^\n]*\n)*\s*palette: theme\n/);
    const before = text;
    migrate();
    expect(fs.readFileSync(at.home.options, 'utf8')).toBe(before);
  });

  it('leaves a palette the file already named alone', () => {
    fs.writeFileSync(
      at.home.options,
      'ui:\n  showLogo: true\n  console:\n    palette: neon-night\n    keepDark: true\n',
      'utf8'
    );
    migrate();
    const ui = parse(fs.readFileSync(at.home.options, 'utf8')).ui as Record<string, unknown>;
    expect((ui['console'] as Record<string, unknown>)['palette']).toBe('neon-night');
  });

  it('does nothing to a file with no ui block to reach into', () => {
    fs.writeFileSync(at.home.options, 'automation:\n  enabled: true\n', 'utf8');
    migrate();
    expect(fs.readFileSync(at.home.options, 'utf8')).not.toContain('console');
  });
});

describe('owning the status line', () => {
  beforeEach(() => {
    fs.mkdirSync(at.home.globalDir, { recursive: true });
  });

  it('is stated after onPartyChange, off, and the designed line beside the ui block', () => {
    fs.writeFileSync(
      at.home.options,
      'ui:\n  showLogo: true\n' +
        'automation:\n  enabled: true\n  onPartyChange: party\n  idle:\n    enabled: true\n',
      'utf8'
    );
    migrate();
    const file = parse(fs.readFileSync(at.home.options, 'utf8')) as Record<string, unknown>;
    const automation = file['automation'] as Record<string, unknown>;
    const ui = file['ui'] as Record<string, unknown>;
    expect(automation['statline']).toEqual({ control: false });
    expect(ui['rewrites']).toEqual(DEFAULT_CONFIG.ui.rewrites);
    // Where the template puts it; the other blocks the migrations add come after.
    const keys = Object.keys(automation);
    expect(keys.indexOf('statline')).toBe(keys.indexOf('onPartyChange') + 1);
    expect(keys.indexOf('idle')).toBe(keys.indexOf('statline') + 1);
    expect(notesOf(at.said, 'notices.migration.statusLineStated')).toHaveLength(1);
  });

  it("brings the template's own paragraph rather than a copy of it", () => {
    fs.writeFileSync(at.home.options, 'automation:\n  enabled: true\n', 'utf8');
    migrate(true);
    expect(fs.readFileSync(at.home.options, 'utf8')).toMatch(/set statline full custom/);
  });

  it('moves a designed line the player already had into the rewrites list, with the shipped designs beside it', () => {
    const layout = '{room} HP {hp}/{hpMax}> ';
    fs.writeFileSync(
      at.home.options,
      'ui:\n  showLogo: true\n  # my line\n  statline:\n    enabled: true\n    layout: "' +
        layout +
        '"\n    bands:\n      hp: []\n      mana: []\n  alerts:\n    minimum: info\n',
      'utf8'
    );
    fs.mkdirSync(path.dirname(at.home.profile('soul').file), { recursive: true });
    fs.writeFileSync(
      at.home.profile('soul').file,
      'name: Soul\nserver: Bearfather\nui:\n  statline:\n    enabled: true\n    layout: "' +
        layout +
        '"\n',
      'utf8'
    );
    migrate(true);
    for (const file of [at.home.options, at.home.profile('soul').file]) {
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
    const options = parse(fs.readFileSync(at.home.options, 'utf8')) as {
      ui: { rewrites: { bands: unknown } };
    };
    expect(options.ui.rewrites.bands).toEqual({ hp: [], mana: [] });
    const soul = parse(fs.readFileSync(at.home.profile('soul').file, 'utf8')) as {
      ui: { rewrites: { bands: unknown } };
    };
    expect(soul.ui.rewrites.bands).toEqual(DEFAULT_CONFIG.ui.rewrites.bands);
    // Where the block was, with the player's own paragraph; the neighbours untouched.
    const text = fs.readFileSync(at.home.options, 'utf8');
    const keys = Object.keys(parse(text).ui as Record<string, unknown>);
    expect(keys).not.toContain('statline');
    expect(keys.indexOf('rewrites')).toBeGreaterThan(keys.indexOf('showLogo'));
    expect(keys.indexOf('rewrites')).toBeLessThan(keys.indexOf('alerts'));
    expect(text).toMatch(/# my line\n  rewrites:/);
    expect(fs.readFileSync(at.home.profile('soul').file, 'utf8')).toMatch(
      /A template is text with tags/
    );
    expect(notesOf(at.said, 'notices.migration.rewritesGathered')).toHaveLength(2);
    // Twice over: a file already gathered is left alone.
    at.said = [];
    migrate(true);
    expect(notesOf(at.said, 'notices.migration.rewritesGathered')).toEqual([]);
  });

  /*
   * The notice once had `{action}` in its copy, which `t` reads as a
   * placeholder nobody gave a value for and reports as a copy defect. Checked
   * on the copy itself, since `t` reports each problem only once per run.
   */
  it('names the moved tag in its notice, with every placeholder given', () => {
    fs.writeFileSync(
      at.home.options,
      "ui:\n  rewrites:\n    designs:\n      - name: Mine\n        entity: inventory\n        enabled: true\n        template: '{for items}{action} {item}{/for}'\n",
      'utf8'
    );
    migrate();
    const [notice] = notesOf(at.said, 'notices.migration.actionsFamilied');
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
    fs.writeFileSync(at.home.options, older, 'utf8');
    fs.mkdirSync(path.dirname(at.home.profile('soul').file), { recursive: true });
    fs.writeFileSync(
      at.home.profile('soul').file,
      `name: Soul\nserver: Bearfather\n${older}`,
      'utf8'
    );
    migrate(true);
    for (const file of [at.home.options, at.home.profile('soul').file]) {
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
    const text = fs.readFileSync(at.home.options, 'utf8');
    const keys = Object.keys(parse(text).ui as Record<string, unknown>);
    expect(keys.indexOf('rewrites')).toBeGreaterThan(keys.indexOf('showLogo'));
    expect(keys.indexOf('rewrites')).toBeLessThan(keys.indexOf('alerts'));
    expect(text).toMatch(/A template is text with tags/);
    expect(notesOf(at.said, 'notices.migration.rewritesListed')).toHaveLength(2);
    at.said = [];
    migrate(true);
    expect(notesOf(at.said, 'notices.migration.rewritesListed')).toEqual([]);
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
    fs.writeFileSync(at.home.options, withoutExits, 'utf8');
    migrate();
    expect(designs(at.home.options).map((design) => design['entity'])).toEqual([
      'inventory',
      'room',
      'floor'
    ]);
    for (const [index, entity] of [
      [1, 'room'],
      [2, 'floor']
    ] as const) {
      expect(designs(at.home.options)[index]).toEqual(
        DEFAULT_CONFIG.ui.rewrites.designs.find((design) => design.entity === entity)
      );
    }
    expect(notesOf(at.said, 'notices.migration.exitsDesigned')).toHaveLength(1);
    expect(notesOf(at.said, 'notices.migration.floorDesigned')).toHaveLength(1);
    at.said = [];
    migrate();
    expect(designs(at.home.options)).toHaveLength(3);
    expect(notesOf(at.said, 'notices.migration.exitsDesigned')).toEqual([]);
    expect(notesOf(at.said, 'notices.migration.floorDesigned')).toEqual([]);
  });

  it('adds the mentioned row to a stated alert list without one, and only once', () => {
    const rules = (): Record<string, unknown>[] =>
      (parse(fs.readFileSync(at.home.options, 'utf8')) as { ui: { alerts: { rules: [] } } }).ui
        .alerts.rules;
    const row = (on: string, enabled: boolean): string[] => [
      `      - on: ${on}`,
      `        enabled: ${enabled}`,
      '        quietSeconds: 30'
    ];
    const stated = (rows: string[]): string =>
      ['ui:', '  alerts:', '    rules:', ...rows, ''].join('\n');
    fs.writeFileSync(at.home.options, stated(row('died', true)), 'utf8');
    migrate();
    expect(rules().map((rule) => rule['on'])).toEqual([
      'died',
      'mentioned',
      'boss-due',
      'exp-slow'
    ]);
    expect(rules()[1]).toEqual(
      DEFAULT_CONFIG.ui.alerts.rules.find((rule) => rule.on === 'mentioned')
    );
    expect(notesOf(at.said, 'notices.migration.mentionRowAdded')).toHaveLength(1);
    at.said = [];
    migrate();
    expect(rules()).toHaveLength(4);
    expect(notesOf(at.said, 'notices.migration.mentionRowAdded')).toEqual([]);
    // A row the player turned off is theirs: it is not added beside.
    fs.writeFileSync(
      at.home.options,
      stated([...row('mentioned', false), ...row('boss-due', true)]),
      'utf8'
    );
    migrate();
    expect(rules().map((rule) => rule['enabled'])).toEqual([false, true, true]);
    expect(notesOf(at.said, 'notices.migration.mentionRowAdded')).toEqual([]);
  });

  it('adds the boss-due row, sounded and notified, to a stated alert list without one, and only once', () => {
    const rules = (): Record<string, unknown>[] =>
      (parse(fs.readFileSync(at.home.options, 'utf8')) as { ui: { alerts: { rules: [] } } }).ui
        .alerts.rules;
    const stated = (on: string, enabled: boolean): string =>
      [
        'ui:',
        '  alerts:',
        '    rules:',
        `      - on: ${on}`,
        `        enabled: ${enabled}`,
        ''
      ].join('\n');
    fs.writeFileSync(at.home.options, stated('mentioned', true), 'utf8');
    migrate();
    expect(rules().map((rule) => rule['on'])).toEqual(['mentioned', 'boss-due', 'exp-slow']);
    expect(rules()[1]).toMatchObject({ alert: true, notify: true, sound: true, enabled: true });
    expect(notesOf(at.said, 'notices.migration.bossRowAdded')).toHaveLength(1);
    at.said = [];
    migrate();
    expect(rules()).toHaveLength(3);
    expect(notesOf(at.said, 'notices.migration.bossRowAdded')).toEqual([]);
    fs.writeFileSync(at.home.options, stated('boss-due', false), 'utf8');
    migrate();
    expect(
      rules()
        .filter((rule) => rule['on'] === 'boss-due')
        .map((rule) => rule['enabled'])
    ).toEqual([false]);
    expect(notesOf(at.said, 'notices.migration.bossRowAdded')).toEqual([]);
  });

  it('adds the exp-slow row, notified, to a stated alert list without one, and only once', () => {
    const rules = (): Record<string, unknown>[] =>
      (parse(fs.readFileSync(at.home.options, 'utf8')) as { ui: { alerts: { rules: [] } } }).ui
        .alerts.rules;
    const stated = (on: string, enabled: boolean): string =>
      [
        'ui:',
        '  alerts:',
        '    rules:',
        `      - on: ${on}`,
        `        enabled: ${enabled}`,
        ''
      ].join('\n');
    fs.writeFileSync(at.home.options, stated('died', true), 'utf8');
    migrate();
    expect(rules().find((rule) => rule['on'] === 'exp-slow')).toMatchObject({
      alert: true,
      notify: true,
      enabled: true
    });
    expect(notesOf(at.said, 'notices.migration.expRowAdded')).toHaveLength(1);
    at.said = [];
    migrate();
    expect(notesOf(at.said, 'notices.migration.expRowAdded')).toEqual([]);
    fs.writeFileSync(at.home.options, stated('exp-slow', false), 'utf8');
    migrate();
    expect(
      rules()
        .filter((rule) => rule['on'] === 'exp-slow')
        .map((rule) => rule['enabled'])
    ).toEqual([false]);
    expect(notesOf(at.said, 'notices.migration.expRowAdded')).toEqual([]);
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
    fs.writeFileSync(at.home.options, marked, 'utf8');
    migrate();
    const shipped = DEFAULT_CONFIG.ui.rewrites.designs.find((design) => design.entity === 'room');
    expect(designs(at.home.options)[0]).toEqual({ ...shipped, enabled: true });
    expect(designs(at.home.options)[1]?.['template']).toBe('{room.exits}');
    expect(notesOf(at.said, 'notices.migration.unplacedExitsUnmarked')).toHaveLength(1);
    at.said = [];
    migrate();
    expect(notesOf(at.said, 'notices.migration.unplacedExitsUnmarked')).toEqual([]);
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
    fs.writeFileSync(at.home.options, before, 'utf8');
    migrate();
    expect(String(designs(at.home.options)[0]?.['template']).trimEnd()).toBe(shipped?.template);
    expect(designs(at.home.options)[0]?.['enabled']).toBe(true);
    expect(designs(at.home.options)[1]?.['template']).toBe('{item} {item.afford}');
    expect(notesOf(at.said, 'notices.migration.shelfStrikesLearned')).toHaveLength(1);
    at.said = [];
    migrate();
    expect(notesOf(at.said, 'notices.migration.shelfStrikesLearned')).toEqual([]);
  });

  it("gives the shipped designs the game's words, and leaves a chosen name alone", () => {
    const names = (): unknown[] =>
      (
        parse(fs.readFileSync(at.home.options, 'utf8')) as {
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
    fs.writeFileSync(at.home.options, before, 'utf8');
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
    expect(notesOf(at.said, 'notices.migration.designsRenamed')).toHaveLength(1);
    at.said = [];
    migrate();
    expect(notesOf(at.said, 'notices.migration.designsRenamed')).toEqual([]);
  });

  it('states the fallback its own cast limit where a file had a fallback and a limit', () => {
    const festus = at.home.profile('festus').file;
    fs.mkdirSync(path.dirname(festus), { recursive: true });
    fs.writeFileSync(
      festus,
      'name: Festus\nautomation:\n  spells:\n    attack: lbol\n    attackFallback: mmis\n    attackCasts: 2\n'
    );
    fs.writeFileSync(at.home.options, 'automation:\n  spells:\n    attackCasts: 2\n', 'utf8');
    migrate();
    const spellsOf = (file: string): Record<string, unknown> | undefined =>
      (
        parse(fs.readFileSync(file, 'utf8')) as {
          automation?: { spells?: Record<string, unknown> };
        }
      ).automation?.spells;
    expect(spellsOf(festus)?.['fallbackCasts']).toBe(2);
    // No fallback stated: nothing to state it for.
    expect(spellsOf(at.home.options)?.['fallbackCasts']).toBeUndefined();
    expect(notesOf(at.said, 'notices.migration.fallbackCastsStated')).toHaveLength(1);
    at.said = [];
    migrate();
    expect(notesOf(at.said, 'notices.migration.fallbackCastsStated')).toEqual([]);
  });

  it('takes the shared spot worth out of every file, and its clock out of the tuning', () => {
    fs.writeFileSync(
      at.home.options,
      'automation:\n  hunting:\n    moveMargin: 0.4\n    contestedShare: 0.5\n',
      'utf8'
    );
    const festus = at.home.profile('festus').file;
    fs.mkdirSync(path.dirname(festus), { recursive: true });
    fs.writeFileSync(festus, 'name: Festus\nautomation:\n  hunting:\n    contestedShare: 0.3\n');
    fs.writeFileSync(
      at.home.internal,
      'tuning:\n  hunting:\n    contestedShare: 0.5\n    contestedForgetMs: 1800000\n'
    );
    migrate();
    expect(fs.readFileSync(at.home.internal, 'utf8')).not.toContain('contested');
    const huntingOf = (file: string): Record<string, unknown> | undefined =>
      (
        parse(fs.readFileSync(file, 'utf8')) as {
          automation?: { hunting?: Record<string, unknown> };
        }
      ).automation?.hunting;
    expect(huntingOf(at.home.options)?.['contestedShare']).toBeUndefined();
    expect(huntingOf(at.home.options)?.['moveMargin']).toBe(0.4);
    expect(huntingOf(festus)?.['contestedShare']).toBeUndefined();
    expect(notesOf(at.said, 'notices.migration.sharedSpotWorthWent')).toHaveLength(2);
    at.said = [];
    migrate();
    expect(notesOf(at.said, 'notices.migration.sharedSpotWorthWent')).toEqual([]);
  });

  it('takes the room cost limit out of every file with its paragraph, and says so once', () => {
    fs.writeFileSync(
      at.home.options,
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
    const festus = at.home.profile('festus').file;
    fs.mkdirSync(path.dirname(festus), { recursive: true });
    fs.writeFileSync(festus, 'name: Festus\nautomation:\n  hunting:\n    maxDamageShare: 0.3\n');
    fs.writeFileSync(at.home.internal, 'tuning:\n  hunting:\n    maxDamageShare: 0.6\n');
    migrate();
    const options = fs.readFileSync(at.home.options, 'utf8');
    expect(options).not.toContain('maxDamageShare');
    expect(options).not.toContain('mostly resting');
    expect(options).toContain('# Mine: move sooner.');
    expect(options).toContain('# Kept beneath it.');
    const hunting = (parse(options) as { automation: { hunting: Record<string, unknown> } })
      .automation.hunting;
    expect(hunting).toMatchObject({ moveMargin: 0.4, trivialLevelMargin: 0.05 });
    // The character stated nothing else, so its emptied block goes too.
    expect(fs.readFileSync(festus, 'utf8')).not.toContain('maxDamageShare');
    expect(fs.readFileSync(at.home.internal, 'utf8')).not.toContain('maxDamageShare');
    expect(notesOf(at.said, 'notices.migration.roomCostLimitWent')).toHaveLength(2);
    at.said = [];
    migrate();
    expect(notesOf(at.said, 'notices.migration.roomCostLimitWent')).toEqual([]);
    expect(fs.readFileSync(at.home.options, 'utf8')).not.toContain('maxDamageShare');
  });

  it('takes Stop After Failures out of every file with its paragraph, and says so once', () => {
    fs.writeFileSync(
      at.home.options,
      [
        'automation:',
        '  movement:',
        '    # Mine: sneak everywhere.',
        '    sneak: true',
        '    # Failed sneaks in a row before the walk stops asking, until the next',
        '    # level or connection.',
        '    sneakGiveUp: 4',
        '    # Kept beneath it.',
        '    carryLights: 2',
        ''
      ].join('\n'),
      'utf8'
    );
    const festus = at.home.profile('festus').file;
    fs.mkdirSync(path.dirname(festus), { recursive: true });
    fs.writeFileSync(festus, 'name: Festus\nautomation:\n  movement:\n    sneakGiveUp: 9\n');
    fs.writeFileSync(at.home.internal, 'tuning:\n  walk:\n    sneakGiveUp: 6\n');
    migrate();
    const options = fs.readFileSync(at.home.options, 'utf8');
    expect(options).not.toContain('sneakGiveUp');
    expect(options).not.toContain('stops asking');
    expect(options).toContain('# Mine: sneak everywhere.');
    expect(options).toContain('# Kept beneath it.');
    const movement = (parse(options) as { automation: { movement: Record<string, unknown> } })
      .automation.movement;
    expect(movement).toMatchObject({ sneak: true, carryLights: 2 });
    expect(fs.readFileSync(festus, 'utf8')).not.toContain('sneakGiveUp');
    expect(fs.readFileSync(at.home.internal, 'utf8')).not.toContain('sneakGiveUp');
    expect(notesOf(at.said, 'notices.migration.sneakGiveUpWent')).toHaveLength(2);
    at.said = [];
    migrate();
    expect(notesOf(at.said, 'notices.migration.sneakGiveUpWent')).toEqual([]);
    expect(fs.readFileSync(at.home.options, 'utf8')).not.toContain('sneakGiveUp');
  });

  it('leaves a file that already answered it alone, twice over', () => {
    fs.writeFileSync(at.home.options, 'automation:\n  statline:\n    control: true\n', 'utf8');
    migrate();
    migrate();
    const automation = parse(fs.readFileSync(at.home.options, 'utf8')).automation as Record<
      string,
      unknown
    >;
    expect(automation['statline']).toEqual({ control: true });
  });

  const quietList = (): string[] =>
    (
      parse(fs.readFileSync(at.home.internal, 'utf8')) as {
        terminal: { quiet: { commands: string[] } };
      }
    ).terminal.quiet.commands;

  it('quiets pro and set on the list the client shipped, and on no other', () => {
    fs.mkdirSync(path.dirname(at.home.internal), { recursive: true });
    fs.writeFileSync(
      at.home.internal,
      'terminal:\n  quiet:\n    enabled: true\n    commands:\n      - rm\n      - look\n',
      'utf8'
    );
    migrate();
    expect(quietList()).toEqual(['rm', 'look', 'pro', 'set']);
    expect(notesOf(at.said, 'notices.migration.statusLineAsksQuieted')).toHaveLength(1);
    // Once: the list is no longer the shipped one, so it is theirs now.
    migrate();
    expect(quietList()).toEqual(['rm', 'look', 'pro', 'set']);

    fs.writeFileSync(
      at.home.internal,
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
    fs.mkdirSync(at.home.globalDir, { recursive: true });
  });

  const alertsIn = (): Record<string, unknown> =>
    ((parse(fs.readFileSync(at.home.options, 'utf8')).ui as Record<string, unknown> | undefined)?.[
      'alerts'
    ] ?? {}) as Record<string, unknown>;

  it('is written into a file that states alerts and predates it', () => {
    fs.writeFileSync(at.home.options, 'ui:\n  alerts:\n    minimum: warning\n', 'utf8');
    migrate();
    const alerts = alertsIn();
    // The rows a fresh client ships, not an empty list -- see below.
    expect(alerts['rules']).toEqual(DEFAULT_CONFIG.ui.alerts.rules);
    // First in the block, because that is the order the client asks in — other
    // migrations legitimately add to `alerts:` too, so only the head is
    // asserted rather than the whole list of keys.
    expect(Object.keys(alerts)[0]).toBe('rules');
    expect(notesOf(at.said, 'notices.migration.alertRules.one')).toHaveLength(1);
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
    fs.writeFileSync(at.home.options, 'ui:\n  alerts:\n    rules: []\n', 'utf8');
    migrate();
    expect(alertsIn()['rules']).toEqual(DEFAULT_CONFIG.ui.alerts.rules);
  });

  /* And a list with anything in it is the player's: only the `mentioned` row joins it. */
  it('leaves a list somebody has written alone', () => {
    fs.writeFileSync(
      at.home.options,
      'ui:\n  alerts:\n    rules:\n      - on: items\n        alert: false\n',
      'utf8'
    );
    migrate();
    const rules = alertsIn()['rules'] as Record<string, unknown>[];
    // The other shipped rows are not added over a list somebody wrote; `mentioned`, `boss-due` and `exp-slow` are.
    // The first `on` is the event the `items` channel was carried to (todo 03).
    expect(rules.map((rule) => rule['on'])).toEqual([
      'item-found',
      'mentioned',
      'boss-due',
      'exp-slow'
    ]);
  });

  it('leaves a file with no alerts block alone', () => {
    fs.writeFileSync(at.home.options, 'ui:\n  showHud: true\n', 'utf8');
    migrate();
    const ui = parse(fs.readFileSync(at.home.options, 'utf8')).ui as Record<string, unknown>;
    expect(ui['alerts']).toBeUndefined();
  });

  it('is safe to run again', () => {
    fs.writeFileSync(at.home.options, 'ui:\n  alerts:\n    minimum: warning\n', 'utf8');
    migrate();
    const after = fs.readFileSync(at.home.options, 'utf8');
    migrate();
    expect(fs.readFileSync(at.home.options, 'utf8')).toBe(after);
    expect(
      notesOf(at.said, 'notices.migration.alertRules.one', 'notices.migration.alertRules.many')
    ).toEqual([]);
  });
});

describe('the potion rules', () => {
  beforeEach(() => {
    fs.mkdirSync(at.home.globalDir, { recursive: true });
  });

  it('is written where the file already states a potion section', () => {
    fs.writeFileSync(
      at.home.options,
      'automation:\n  health:\n    healingPotionName: healing potion\n',
      'utf8'
    );
    migrate();
    const health = (
      parse(fs.readFileSync(at.home.options, 'utf8')).automation as
        Record<string, unknown> | undefined
    )?.['health'] as Record<string, unknown>;
    expect(health['potions']).toEqual([]);
    expect(notesOf(at.said, 'notices.migration.potionRules.one')).toHaveLength(1);
  });

  it('is left out of a health block that never mentioned potions', () => {
    fs.writeFileSync(at.home.options, 'automation:\n  health:\n    restBelow: 0.5\n', 'utf8');
    migrate();
    const health = (
      parse(fs.readFileSync(at.home.options, 'utf8')).automation as
        Record<string, unknown> | undefined
    )?.['health'] as Record<string, unknown>;
    expect(health['potions']).toBeUndefined();
  });

  it('is safe to run again', () => {
    fs.writeFileSync(
      at.home.options,
      'automation:\n  health:\n    healingPotionName: healing potion\n',
      'utf8'
    );
    migrate();
    const after = fs.readFileSync(at.home.options, 'utf8');
    migrate();
    expect(fs.readFileSync(at.home.options, 'utf8')).toBe(after);
    expect(
      notesOf(at.said, 'notices.migration.potionRules.one', 'notices.migration.potionRules.many')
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
    fs.mkdirSync(at.home.globalDir, { recursive: true });
    fs.writeFileSync(at.home.options, OPTIONS_WITH, 'utf8');
  });

  it('goes from the options file, leaving the rest of the block', () => {
    migrate();
    const combat = (
      parse(fs.readFileSync(at.home.options, 'utf8')).automation as
        Record<string, unknown> | undefined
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
    const scope = at.home.profile('main');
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
    expect(fs.readFileSync(at.home.options, 'utf8')).toContain(
      '# Swing at what the realm says would attack anyway.'
    );
  });

  it('says so, naming files', () => {
    migrate();
    const said_ = at.said.join('\n');
    expect(notesOf(at.said, 'notices.migration.combatFloorDropped.one')).toHaveLength(1);
    expect(said_).toContain(at.home.options);
  });

  it('is safe to run again', () => {
    migrate();
    const after = fs.readFileSync(at.home.options, 'utf8');
    migrate();
    expect(fs.readFileSync(at.home.options, 'utf8')).toBe(after);
    expect(
      notesOf(
        at.said,
        'notices.migration.combatFloorDropped.one',
        'notices.migration.combatFloorDropped.many'
      )
    ).toEqual([]);
  });
});

/* 2026-12-07, the user: a leader waits after a fight for a member who can sneak. */
describe('the wait for a sneaking member', () => {
  const stated = (file: string): unknown =>
    (
      (parse(fs.readFileSync(file, 'utf8')) as Record<string, Record<string, unknown>>)[
        'automation'
      ]?.['party'] as Record<string, unknown>
    )['sneakWaitMs'];

  beforeEach(() => {
    fs.mkdirSync(at.home.globalDir, { recursive: true });
  });

  it('is written after ignoreWait where party is stated, said once, and a figure stays', () => {
    fs.writeFileSync(at.home.options, 'automation:\n  party:\n    ignoreWait: false\n', 'utf8');
    const chosen = profile('vaelor', 'automation:\n  party:\n    sneakWaitMs: 800\n');
    migrate(true);
    expect(stated(at.home.options)).toBe(DEFAULT_CONFIG.automation.party.sneakWaitMs);
    expect(stated(chosen)).toBe(800);
    expect(notesOf(at.said, 'notices.migration.sneakWait.one')).toHaveLength(1);
    migrate(true);
    expect(notesOf(at.said, 'notices.migration.sneakWait.one')).toEqual([]);
  });
});

/* Ray, 2027-01-02: a member still away after two minutes is gone back for. */
describe('going back for a member', () => {
  it('is written after comebackRooms where party is stated, and a figure stays', () => {
    fs.mkdirSync(at.home.globalDir, { recursive: true });
    fs.writeFileSync(at.home.options, 'automation:\n  party:\n    comebackRooms: 20\n', 'utf8');
    const chosen = profile('vaelor', 'automation:\n  party:\n    fetchMinutes: 0\n');
    migrate(true);
    const party = (file: string): unknown => parse(fs.readFileSync(file, 'utf8')).automation.party;
    expect(party(at.home.options)).toMatchObject({ comebackRooms: 20, fetchMinutes: 2 });
    expect(party(chosen)).toMatchObject({ fetchMinutes: 0 });
    expect(notesOf(at.said, 'notices.migration.fetchMinutes.one')).toHaveLength(1);
  });
});

/* Issue 32: MegaMUD's Attack In Reverse Order. */
describe('attacking in reverse order', () => {
  const stated = (file: string): unknown =>
    (
      (parse(fs.readFileSync(file, 'utf8')) as Record<string, Record<string, unknown>>)[
        'automation'
      ]?.['party'] as Record<string, unknown>
    )['attackReverse'];

  beforeEach(() => {
    fs.mkdirSync(at.home.globalDir, { recursive: true });
  });

  it('is written off where party is stated, said once, and a choice stays', () => {
    fs.writeFileSync(at.home.options, 'automation:\n  party:\n    attackLast: false\n', 'utf8');
    const chosen = profile('vaelor', 'automation:\n  party:\n    attackReverse: true\n');
    migrate(true);
    expect(stated(at.home.options)).toBe(false);
    expect(stated(chosen)).toBe(true);
    expect(notesOf(at.said, 'notices.migration.attackReverse.one')).toHaveLength(1);
    migrate(true);
    expect(notesOf(at.said, 'notices.migration.attackReverse.one')).toEqual([]);
  });
});

/* Ray, 2026-12-29: a raft nothing ahead needs. */
describe('the two raft drops', () => {
  const stated = (file: string): Record<string, unknown> =>
    (parse(fs.readFileSync(file, 'utf8')) as Record<string, Record<string, unknown>>)[
      'automation'
    ]?.['drop'] as Record<string, unknown>;

  beforeEach(() => {
    fs.mkdirSync(at.home.globalDir, { recursive: true });
  });

  it('are written off where drop is stated, said once, and a choice stays', () => {
    fs.writeFileSync(at.home.options, 'automation:\n  drop:\n    keepQuestItems: true\n', 'utf8');
    const chosen = profile(
      'vaelor',
      'automation:\n  drop:\n    raftToSneak: true\n    raftBeforeLoop: true\n'
    );
    migrate(true);
    expect(stated(at.home.options)).toMatchObject({ raftToSneak: false, raftBeforeLoop: false });
    expect(stated(chosen)).toMatchObject({ raftToSneak: true, raftBeforeLoop: true });
    expect(notesOf(at.said, 'notices.migration.raftDrops.one')).toHaveLength(1);
    migrate(true);
    expect(notesOf(at.said, 'notices.migration.raftDrops.one')).toEqual([]);
  });
});

/* Ray, 2027-01-01: the armour spells kept up. */
describe('keeping armour spells up', () => {
  const stated = (file: string): Record<string, unknown> =>
    (parse(fs.readFileSync(file, 'utf8')) as Record<string, Record<string, unknown>>)[
      'automation'
    ]?.['spells'] as Record<string, unknown>;

  it('is written on where spells is stated, said once, and a choice stays', () => {
    fs.mkdirSync(at.home.globalDir, { recursive: true });
    fs.writeFileSync(at.home.options, 'automation:\n  spells:\n    autoBless: true\n', 'utf8');
    const chosen = profile(
      'vaelor',
      'automation:\n  spells:\n    armourSpells: false\n    armourMinMana: 0.6\n'
    );
    migrate(true);
    expect(stated(at.home.options)).toMatchObject({ armourSpells: true, armourMinMana: 0.3 });
    expect(stated(chosen)).toMatchObject({ armourSpells: false, armourMinMana: 0.6 });
    expect(notesOf(at.said, 'notices.migration.armourSpells.one')).toHaveLength(1);
    migrate(true);
    expect(notesOf(at.said, 'notices.migration.armourSpells.one')).toEqual([]);
  });
});

/* Ray, 2027-01-01: one weapon for every monster row that smashes. */
describe('the smash weapon', () => {
  it('is written blank where combat is stated, said once, and a choice stays', () => {
    const blank = profile('vaelor', 'automation:\n  combat:\n    attack: aa\n');
    const chosen = profile('soul', 'automation:\n  combat:\n    smashWeapon: titanic stone maul\n');
    migrate(true);
    expect(fs.readFileSync(blank, 'utf8')).toMatch(/^ {4}smashWeapon: ["']{2}$/m);
    expect(fs.readFileSync(chosen, 'utf8')).toContain('    smashWeapon: titanic stone maul\n');
    expect(notesOf(at.said, 'notices.migration.smashWeapon.one')).toHaveLength(1);
    migrate(true);
    expect(notesOf(at.said, 'notices.migration.smashWeapon.one')).toEqual([]);
  });

  it('is the weapon every smashing row names, taken off them, and blank where they differ', () => {
    const rules = (second: string): string =>
      [
        'automation:',
        '  combat:',
        '    hideForOpener: false',
        '    mobRules:',
        '      - { mob: beholder, treat: high, attack: smash, wield: titanic stone maul }',
        `      - { mob: terror beast, treat: high, wield: ${second}, attack: smash }`,
        '      - { mob: orc, treat: high, attack: bash, wield: nexus spear }',
        ''
      ].join('\n');
    const combatOf = (file: string): Record<string, unknown> =>
      (parse(fs.readFileSync(file, 'utf8')) as Record<string, Record<string, unknown>>)[
        'automation'
      ]?.['combat'] as Record<string, unknown>;
    const alike = profile('soul', rules('titanic stone maul'));
    const differ = profile('yang', rules('wicked bone scythe'));
    migrate(true);
    expect(combatOf(alike)).toMatchObject({
      smashWeapon: 'titanic stone maul',
      mobRules: [
        { mob: 'beholder', treat: 'high', attack: 'smash' },
        { mob: 'terror beast', treat: 'high', attack: 'smash' },
        { mob: 'orc', treat: 'high', attack: 'bash', wield: 'nexus spear' }
      ]
    });
    expect((combatOf(alike)['mobRules'] as object[])[0]).not.toHaveProperty('wield');
    expect(combatOf(differ)).toEqual(
      expect.objectContaining({
        ...(parse(rules('wicked bone scythe')) as { automation: { combat: object } }).automation
          .combat,
        smashWeapon: ''
      })
    );
    expect(notesOf(at.said, 'notices.migration.smashWeapon.moved')).toHaveLength(1);
  });

  it("leaves every row's weapon where Global's list smashes something too", () => {
    const row = (mob: string, wield: string): string =>
      `automation:\n  combat:\n    mobRules:\n      - { mob: ${mob}, treat: high, attack: smash, wield: ${wield} }\n`;
    fs.mkdirSync(at.home.globalDir, { recursive: true });
    fs.writeFileSync(at.home.options, row('beholder', 'wicked bone scythe'), 'utf8');
    const soul = profile('soul', row('terror beast', 'titanic stone maul'));
    migrate(true);
    for (const [file, wield] of [
      [at.home.options, 'wicked bone scythe'],
      [soul, 'titanic stone maul']
    ] as const) {
      const said = fs.readFileSync(file, 'utf8');
      expect(said).toContain(`wield: ${wield}`);
      expect(said).toMatch(/^ {4}smashWeapon: ["']{2}$/m);
    }
  });
});

/* 2026-12-13, issue 11: the heal's mana floor in a fight. */
describe('the combat heal floor', () => {
  const stated = (file: string): Record<string, unknown> =>
    (parse(fs.readFileSync(file, 'utf8')) as Record<string, Record<string, unknown>>)[
      'automation'
    ]?.['spells'] as Record<string, unknown>;

  beforeEach(() => {
    fs.mkdirSync(at.home.globalDir, { recursive: true });
  });

  it('is written after healMinMana where spells is stated, said once, and a figure stays', () => {
    fs.writeFileSync(at.home.options, 'automation:\n  spells:\n    healMinMana: 0.9\n', 'utf8');
    const chosen = profile('vaelor', 'automation:\n  spells:\n    healMinManaInCombat: 0.05\n');
    migrate(true);
    const options = stated(at.home.options);
    expect(options['healMinManaInCombat']).toBe(0);
    expect(Object.keys(options).indexOf('healMinManaInCombat')).toBe(
      Object.keys(options).indexOf('healMinMana') + 1
    );
    expect(stated(chosen)['healMinManaInCombat']).toBe(0.05);
    expect(notesOf(at.said, 'notices.migration.combatHealFloor.one')).toHaveLength(1);
    migrate(true);
    expect(notesOf(at.said, 'notices.migration.combatHealFloor.one')).toEqual([]);
  });
});

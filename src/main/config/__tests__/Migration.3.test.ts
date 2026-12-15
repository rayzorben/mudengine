import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parse } from 'yaml';
import { DEFAULT_LOW_LIVES } from '../../../shared/lives';
import { migrateHome } from '../Migration';
import { DEFAULT_INTERNAL } from '../../../shared/internal';
import { homeAt, type Home } from '../../app/home';
import { DEFAULT_CONFIG } from '../../../shared/config';
import { t } from '../../app/i18n';
import { composes, notesOf } from '../../app/copyMatch';
import { OPTIONS, at, migrate, useMigrationHome } from './migrationHome';

useMigrationHome();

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
    fs.mkdirSync(path.dirname(at.home.options), { recursive: true });
    fs.writeFileSync(at.home.options, OPTIONS, 'utf8');
  });

  it('states the two new blocks and the in-block keys, at their defaults', () => {
    migrate();
    const automation = read(at.home.options);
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
      at.home.options,
      'automation:\n  drop:\n    enabled: true\n    items: [rusty sword]\n',
      'utf8'
    );
    migrate();
    expect(read(at.home.options)['drop']).toMatchObject({ enabled: true, items: ['rusty sword'] });
  });

  /*
   * A profile gets the in-block keys only where it already states the block —
   * the options file is what is inherited, and writing whole default blocks
   * into every profile would freeze today's defaults into each.
   */
  it('reaches inside a profile block that is stated, and adds no new blocks to one', () => {
    const profile = at.home.profile('vaelor');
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
   * *Places to Avoid* is retired (the user, 2026-12-14): the list leaves every
   * file that states it, with its paragraph, said once per file.
   */
  it('takes the places to avoid out of every file, once', () => {
    fs.writeFileSync(
      at.home.options,
      [
        'automation:',
        '  movement:',
        '    sneak: false',
        '    # Ways and places routes keep out of, in the realm own words.',
        '    keepOutOf:',
        '      - vortex',
        ''
      ].join('\n'),
      'utf8'
    );
    const profile = at.home.profile('vaelor');
    fs.mkdirSync(profile.dir, { recursive: true });
    fs.writeFileSync(profile.file, 'automation:\n  movement:\n    keepOutOf: []\n', 'utf8');
    migrate();
    const options = fs.readFileSync(at.home.options, 'utf8');
    expect(options).not.toContain('keepOutOf');
    expect(options).not.toContain('routes keep out of');
    expect(read(at.home.options)['movement']?.['sneak']).toBe(false);
    expect(fs.readFileSync(profile.file, 'utf8')).not.toContain('keepOutOf');
    expect(notesOf(at.said, 'notices.migration.placesToAvoidWent')).toHaveLength(2);
    at.said = [];
    migrate();
    expect(notesOf(at.said, 'notices.migration.placesToAvoidWent')).toEqual([]);
  });

  it('keeps the notes the user wrote, says so once, and is idempotent', () => {
    migrate();
    const once = fs.readFileSync(at.home.options, 'utf8');
    expect(once).toContain("The user's own note");
    expect(notesOf(at.said, 'notices.migration.newAutomationStated.one')).toHaveLength(1);
    migrate();
    expect(fs.readFileSync(at.home.options, 'utf8')).toBe(once);
  });
});

describe('the settings the entities made possible', () => {
  const read = (file: string): Record<string, Record<string, unknown>> =>
    (parse(fs.readFileSync(file, 'utf8')) as { automation: Record<string, never> }).automation;

  const write = (spells: string): void => {
    fs.mkdirSync(path.dirname(at.home.options), { recursive: true });
    fs.writeFileSync(at.home.options, `automation:\n${spells}`, 'utf8');
  };

  /* All off, so nothing about how the client behaves changes — what changes is
     that the file says the settings exist. */
  it('states the three at their defaults', () => {
    write('  loot:\n    coins: true\n  drop:\n    enabled: true\n');
    migrate();
    const automation = read(at.home.options);
    expect(automation['loot']).toMatchObject({ coins: true, minPrice: 0, maxEncumbrance: 0 });
    expect(automation['drop']).toMatchObject({ enabled: true, worthless: false });
    expect(notesOf(at.said, 'notices.migration.entityPredicates.one')).toHaveLength(1);
  });

  /*
   * All five denominations, because that is what `coins: true` alone has always
   * meant — the migration must not quietly stop a character picking up copper.
   */
  it('states the cash settings so that nothing about looting changes', () => {
    write('  loot:\n    coins: true\n');
    migrate();
    expect(read(at.home.options)['loot']).toMatchObject({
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
    expect(read(at.home.options)['loot']).toMatchObject({ minPrice: 500 });
    expect(read(at.home.options)['drop']).toMatchObject({ worthless: true });
    const once = fs.readFileSync(at.home.options, 'utf8');
    migrate();
    expect(fs.readFileSync(at.home.options, 'utf8')).toBe(once);
  });

  /*
   * Reaching inside a block that is not there would be the migration inventing
   * configuration. Tested on a *profile*, because the options file legitimately
   * gains a whole `drop:` block from `statedTheNewAutomation` — a profile that
   * never mentioned one inherits it and is left alone.
   */
  it('adds nothing to a profile that states neither block', () => {
    write('  enabled: true\n');
    const profile = at.home.profile('vaelor');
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
    write(at.home.options, "    heal: 'minor healing'\n    healParty: true\n");
    migrate();
    expect(read(at.home.options)).toMatchObject({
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
    write(at.home.options, "    heal: 'way of the swan'\n    healParty: false\n");
    migrate();
    expect(read(at.home.options)).toMatchObject({ heal: 'way of the swan', healPartyWith: '' });
  });

  /* 0 is the single cast at the threshold, which is what the client did
     before the pair existed — so nothing about it changes on migration. */
  it('adds the ceiling at the value that preserves today’s behaviour', () => {
    write(at.home.options, "    heal: ''\n");
    migrate();
    expect(read(at.home.options)['healTo']).toBe(0);
  });

  it('never overwrites what the file already states', () => {
    write(at.home.options, "    healPartyWith: 'mend'\n    healTo: 0.8\n");
    migrate();
    expect(read(at.home.options)).toMatchObject({ healPartyWith: 'mend', healTo: 0.8 });
  });

  it('reaches a profile that states the block, says so once, and is idempotent', () => {
    write(at.home.options, "    heal: ''\n");
    const profile = at.home.profile('vaelor');
    write(profile.file, "    heal: 'godheal'\n    healParty: true\n");
    migrate();
    expect(read(profile.file)).toMatchObject({ healPartyWith: 'godheal' });
    const once = fs.readFileSync(at.home.options, 'utf8');
    expect(
      notesOf(at.said, 'notices.migration.healSplit.one', 'notices.migration.healSplit.many')
    ).toHaveLength(1);
    migrate();
    expect(fs.readFileSync(at.home.options, 'utf8')).toBe(once);
  });

  /* A file with no spells block at all is left to the template, which fills a
     whole missing block; reaching inside one that is not there would be the
     migration inventing configuration. */
  it('leaves a file that states no spells block alone', () => {
    fs.mkdirSync(path.dirname(at.home.options), { recursive: true });
    fs.writeFileSync(at.home.options, 'automation:\n  enabled: true\n', 'utf8');
    migrate();
    const automation = (
      parse(fs.readFileSync(at.home.options, 'utf8')) as { automation: Record<string, unknown> }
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
    write(at.home.options, '    restBelow: 0.5\n');
    migrate();
    expect(read(at.home.options)).toMatchObject({ restBelow: 0.5, restTo: 0 });
  });

  /* Beside its partner, because the two are one pair: a ceiling filed under the
     potions reads as a third unrelated threshold. */
  it('puts it directly after the floor it belongs to', () => {
    write(at.home.options, '    restBelow: 0.5\n    meditateBelow: 0.2\n');
    migrate();
    const keys = Object.keys(read(at.home.options));
    expect(keys.indexOf('restTo')).toBe(keys.indexOf('restBelow') + 1);
  });

  it('never overwrites what the file already states', () => {
    write(at.home.options, '    restBelow: 0.5\n    restTo: 0.9\n');
    migrate();
    expect(read(at.home.options)['restTo']).toBe(0.9);
  });

  it('reaches a profile that states the block, says so once, and is idempotent', () => {
    write(at.home.options, '    restBelow: 0\n');
    const profile = at.home.profile('festus');
    write(profile.file, '    restBelow: 0.5\n');
    migrate();
    expect(read(profile.file)).toMatchObject({ restBelow: 0.5, restTo: 0 });
    const once = fs.readFileSync(at.home.options, 'utf8');
    expect(
      notesOf(at.said, 'notices.migration.restCeiling.one', 'notices.migration.restCeiling.many')
    ).toHaveLength(1);
    migrate();
    expect(fs.readFileSync(at.home.options, 'utf8')).toBe(once);
  });

  /* A file with no health block is left to the template, which fills a whole
     missing block; reaching inside one that is not there would be the migration
     inventing configuration. */
  it('leaves a file that states no health block alone', () => {
    fs.mkdirSync(path.dirname(at.home.options), { recursive: true });
    fs.writeFileSync(at.home.options, 'automation:\n  enabled: true\n', 'utf8');
    migrate();
    const automation = (
      parse(fs.readFileSync(at.home.options, 'utf8')) as { automation: Record<string, unknown> }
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
    write(at.home.options, '    restBelow: 0.5\n    restTo: 0.7\n    meditateBelow: 0.2\n');
    migrate();
    const health = read(at.home.options);
    expect(health['restBeforeTraps']).toBe(0.45);
    const keys = Object.keys(health);
    expect(keys.indexOf('restBeforeTraps')).toBe(keys.indexOf('restTo') + 1);
  });

  it('never overwrites what the file already states', () => {
    write(at.home.options, '    restBelow: 0.5\n    restBeforeTraps: 0.2\n');
    migrate();
    expect(read(at.home.options)['restBeforeTraps']).toBe(0.2);
  });

  it('reaches a profile, says so once, and is idempotent', () => {
    write(at.home.options, '    restBelow: 0\n');
    const profile = at.home.profile('festus');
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
      notesOf(at.said, 'notices.migration.trapRest.one', 'notices.migration.trapRest.many')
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
    write(at.home.options, '    loopPauseBelow: 0.6\n    loopResumeAt: 0.9\n');
    migrate();
    expect(read(at.home.options)).toEqual({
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
      at.home.options,
      '    restBelow: 0.5\n    restTo: 0.75\n    loopPauseBelow: 0.6\n    loopResumeAt: 0.9\n'
    );
    migrate();
    expect(read(at.home.options)).toEqual({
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
    write(at.home.options, '    restBelow: 0.5\n    loopResumeAt: 0.9\n');
    migrate();
    expect(read(at.home.options)).toEqual({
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
    write(at.home.options, '    restBelow: 0.5\n');
    const profile = at.home.profile('festus');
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
      notesOf(at.said, 'notices.migration.restOnePair.one', 'notices.migration.restOnePair.many')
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
    write(at.home.options, '    loopResumeAt: 0.9\n');
    migrate();
    expect(read(at.home.options)).toMatchObject({ restTo: 0.9 });
  });

  it('leaves a file that states neither retired key alone', () => {
    write(at.home.options, '    restBelow: 0.5\n');
    migrate();
    expect(read(at.home.options)).toMatchObject({ restBelow: 0.5 });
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
    fs.mkdirSync(path.dirname(at.home.options), { recursive: true });
    fs.writeFileSync(at.home.options, OPTIONS, 'utf8');
  });

  it('carries both lists into one, in order, and removes the old keys', () => {
    migrate();
    const automation = read(at.home.options);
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
        at.said,
        'notices.migration.blessingsMerged.one',
        'notices.migration.blessingsMerged.many'
      )
    ).toHaveLength(1);
  });

  it('renames an empty list too, so the stale key does not linger', () => {
    fs.writeFileSync(at.home.options, 'automation:\n  spells:\n    buffs: []\n', 'utf8');
    migrate();
    const automation = read(at.home.options);
    expect(automation['spells']?.['blessings']).toEqual([]);
    expect(automation['spells']?.['buffs']).toBeUndefined();
  });

  it('reaches a profile that states its own', () => {
    const profile = at.home.profile('vaelor');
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
      at.home.options,
      'automation:\n  spells:\n    blessings: []\n    buffs:\n      - name: armour\n        spell: protection\n',
      'utf8'
    );
    migrate();
    const automation = read(at.home.options);
    expect(automation['spells']?.['blessings']).toEqual([]);
    // The old key stays: it is the record of what was not carried.
    expect(automation['spells']?.['buffs']).toEqual([{ name: 'armour', spell: 'protection' }]);
  });

  it('keeps the notes, says so once, and is idempotent', () => {
    migrate();
    const once = fs.readFileSync(at.home.options, 'utf8');
    expect(once).toContain("The user's own note");
    migrate();
    expect(fs.readFileSync(at.home.options, 'utf8')).toBe(once);
  });

  /*
   * The second step on its own: a file already in the merged shape — rows
   * with a display name, and a clock on every row — is normalised to the
   * spell-keyed shape, and only the party row keeps its clock.
   */
  it('re-keys an already-merged list on the spell and strips the self clock', () => {
    fs.writeFileSync(
      at.home.options,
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
    const automation = read(at.home.options);
    expect(automation['spells']?.['blessings']).toEqual([
      { spell: 'protection', target: 'self' },
      { spell: 'bless', target: 'party', fallbackSeconds: 120 }
    ]);
    const again = fs.readFileSync(at.home.options, 'utf8');
    migrate();
    expect(fs.readFileSync(at.home.options, 'utf8')).toBe(again);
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
    const profile = at.home.profile('vaelor');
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
        at.said,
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
    fs.mkdirSync(at.home.globalDir, { recursive: true });
    fs.writeFileSync(at.home.options, 'ui: {}\n', 'utf8');
    migrate();
    expect(fs.readFileSync(at.home.options, 'utf8')).not.toContain('autoReconnect');
  });
});

/* `lowLives` (todo 07), stated in each character's file beside `autoReconnect`. */
describe('stating the lives a character asks at', () => {
  const write = (body: string): string => {
    const profile = at.home.profile('vaelor');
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
      notesOf(
        at.said,
        'notices.migration.lowLivesStated.one',
        'notices.migration.lowLivesStated.many'
      )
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
    (parse(fs.readFileSync(at.home.internal, 'utf8')) as { tuning: Record<string, never> }).tuning;

  beforeEach(() => {
    fs.mkdirSync(path.dirname(at.home.internal), { recursive: true });
    fs.writeFileSync(at.home.internal, EXISTING, 'utf8');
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
      at.home.internal,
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
    const once = fs.readFileSync(at.home.internal, 'utf8');
    expect(once).toContain('A note the user wrote');
    expect(notesOf(at.said, 'notices.migration.tuningKeysChanged')).toHaveLength(1);

    migrate();
    expect(fs.readFileSync(at.home.internal, 'utf8')).toBe(once);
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
    const text = fs.readFileSync(at.home.internal, 'utf8');
    expect(text).toMatch(/#[^\n]*Dialling back a connection that was LOST/);
    expect(text).toMatch(/#[^\n]*gives up on it/);
  });

  /* A file with no `tuning:` at all is `reconcileWithTemplate`'s job — it
     copies the whole top-level block with its comments — and not this one's. */
  it('does nothing to a file that states no tuning block', () => {
    fs.writeFileSync(at.home.internal, 'terminal:\n  enrich: true\n', 'utf8');
    migrate();
    expect(fs.readFileSync(at.home.internal, 'utf8')).toBe('terminal:\n  enrich: true\n');
  });
});

describe('light before the dark, and the supplies list', () => {
  const profile = (): string => at.home.profile('vaelor').file;

  beforeEach(() => {
    fs.writeFileSync(path.join(at.old, 'user.yaml'), OPTIONS, 'utf8');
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
      notesOf(at.said, 'notices.migration.lightStated.one', 'notices.migration.lightStated.many')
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
      notesOf(at.said, 'notices.migration.lightStated.one', 'notices.migration.lightStated.many')
    ).toEqual([]);
  });

  it('writes an empty supplies block into the options file once', () => {
    fs.writeFileSync(at.home.options, 'automation:\n  idle:\n    afterSeconds: 90\n', 'utf8');
    migrate();
    expect(
      (parse(fs.readFileSync(at.home.options, 'utf8'))['automation'] as Record<string, unknown>)[
        'supplies'
      ]
    ).toEqual(DEFAULT_CONFIG.automation.supplies);
    expect(notesOf(at.said, 'notices.migration.suppliesStated')).toHaveLength(1);
    migrate();
    expect(notesOf(at.said, 'notices.migration.suppliesStated')).toEqual([]);
    expect(fs.readFileSync(at.home.options, 'utf8')).toContain('Must Have Minimum');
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
  const profile = (): string => at.home.profile('vaelor').file;

  beforeEach(() => {
    fs.writeFileSync(path.join(at.old, 'user.yaml'), OPTIONS, 'utf8');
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
      at.said.some(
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
      at.said,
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
        at.said,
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
  const profile = (): string => at.home.profile('vaelor').file;

  beforeEach(() => {
    fs.writeFileSync(path.join(at.old, 'user.yaml'), OPTIONS, 'utf8');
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
        at.said,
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
        at.said,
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
  const realm = (): string => at.home.server('paradigm').file;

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
    expect(at.said).toContain(
      t('notices.migration.worldsNamed.one', { file: '2026-07-26-pmud.zip', world: 'paradigm' })
    );
    expect(fs.readFileSync(realm(), 'utf8')).toContain('# my map');
    // Once: the word is not an archive name.
    migrate();
    expect(
      notesOf(at.said, 'notices.migration.worldsNamed.one', 'notices.migration.worldsNamed.many')
    ).toEqual([]);
  });

  it('follows the earlier rename, so a loose name still lands on the word', () => {
    stating('mdb/default-pmud.mdb');
    migrate();
    expect(stated()).toBe('paradigm');
  });

  it('leaves an absolute path alone: the library recognises the bytes, a name cannot', () => {
    const mine = path.join(at.dir, 'realms');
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
    const state = (name: string): string => at.home.state(name);
    fs.mkdirSync(at.home.state('memory'), { recursive: true });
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
      path.join(at.home.state('memory'), 'festus.json'),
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
      path.join(at.home.state('memory'), 'realm-2026-07-26-pmud.zip.json'),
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
      fs.readFileSync(path.join(at.home.state('memory'), 'festus.json'), 'utf8')
    );
    expect(festus.realm).toBe('paradigm');
    expect(festus.discoveries).toHaveLength(1);
    expect(
      fs.existsSync(path.join(at.home.state('memory'), 'realm-2026-07-26-pmud.zip.json'))
    ).toBe(false);
    const shared = JSON.parse(
      fs.readFileSync(path.join(at.home.state('memory'), 'realm-paradigm.json'), 'utf8')
    );
    expect(shared.realm).toBe('paradigm');
    expect(shared.discoveries).toHaveLength(1);

    expect(
      notesOf(at.said, 'notices.migration.loreRekeyed.one', 'notices.migration.loreRekeyed.many')
    ).toHaveLength(1);
    // Nothing left to re-file: silent the second time.
    migrate();
    expect(
      notesOf(at.said, 'notices.migration.loreRekeyed.one', 'notices.migration.loreRekeyed.many')
    ).toEqual([]);
  });

  it('leaves a lore file that will not parse exactly as it is', () => {
    fs.mkdirSync(path.dirname(at.home.state('mob-lore.json')), { recursive: true });
    fs.writeFileSync(at.home.state('mob-lore.json'), '{broken');
    migrate();
    expect(fs.readFileSync(at.home.state('mob-lore.json'), 'utf8')).toBe('{broken');
  });
});

/*
 * The realm databases became zips on 2026-09-04 and the loose copies went, so a
 * realm file naming one by its old name names a file that is not there. Left
 * alone, that is the announced fallback to the shipped world on every single
 * connection — for a rename nobody made on purpose.
 */
describe('the realm databases were zipped', () => {
  const realm = (): string => at.home.server('greatermud-local').file;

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
    expect(notesOf(at.said, 'notices.migration.databaseZipped.one')).toEqual([
      expect.stringContaining('2023-09-02-gmud.zip')
    ]);
    // The comment above the key is the documentation in these files.
    expect(fs.readFileSync(realm(), 'utf8')).toContain('# my map');
  });

  it('rewrites an absolute path only when the archive is really beside it', () => {
    const mine = path.join(at.dir, 'realms');
    fs.mkdirSync(mine, { recursive: true });
    stating(path.join(mine, 'default-pmud.mdb'));
    migrate();
    // Nothing there to point at: the path stands, and the fallback says so at
    // connection time as it always has.
    expect(stated()).toBe(path.join(mine, 'default-pmud.mdb'));
    expect(
      notesOf(
        at.said,
        'notices.migration.databaseZipped.one',
        'notices.migration.databaseZipped.many'
      )
    ).toEqual([]);

    fs.writeFileSync(path.join(mine, '2026-07-26-pmud.zip'), 'not really an archive');
    migrate();
    expect(stated()).toBe(path.join(mine, '2026-07-26-pmud.zip'));
  });

  it('leaves a path that still resolves alone, whatever it names', () => {
    const mine = path.join(at.dir, 'realms');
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
    const mine = path.join(at.dir, 'realms');
    fs.mkdirSync(mine, { recursive: true });
    stating(path.join(mine, 'my-own-realm.mdb'));
    migrate();
    expect(stated()).toBe(path.join(mine, 'my-own-realm.mdb'));
    expect(
      notesOf(
        at.said,
        'notices.migration.databaseZipped.one',
        'notices.migration.databaseZipped.many'
      )
    ).toEqual([]);
  });

  it('says so once, not on every launch', () => {
    stating('mdb/gmud20230902.mdb');
    migrate();
    migrate();
    expect(
      notesOf(
        at.said,
        'notices.migration.databaseZipped.one',
        'notices.migration.databaseZipped.many'
      )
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
      parse(fs.readFileSync(at.home.internal, 'utf8')) as {
        tuning: Record<string, Record<string, unknown>>;
      }
    ).tuning[group]!;

  beforeEach(() => {
    fs.mkdirSync(path.dirname(at.home.internal), { recursive: true });
    fs.writeFileSync(at.home.internal, withReach, 'utf8');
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
    fs.writeFileSync(at.home.internal, `${withReach}    killGapMostMs: 8000\n`, 'utf8');
    expect(block('hunting')['killGapMostMs']).toBe(8000);
    migrate();
    expect(block('hunting')['killGapMostMs']).toBeUndefined();
    expect(block('hunting')['stepMs']).toBe(1250);
  });

  it('raises a cap still at the old shipped figure, and keeps one the player chose', () => {
    migrate();
    expect(block('hunting')['maxSpots']).toBe(DEFAULT_INTERNAL.tuning.hunting.maxSpots);
    fs.writeFileSync(at.home.internal, withReach.replace('maxSpots: 12', 'maxSpots: 7'), 'utf8');
    migrate();
    expect(block('hunting')['maxSpots']).toBe(7);
  });

  /* 2026-10-05: 121 was the room refill; the player's own tick is 30. */
  it('moves a standing tick still at the shipped 121 to 30, and adds the room refill', () => {
    fs.writeFileSync(at.home.internal, `${withReach}    passiveTickSeconds: 121\n`, 'utf8');
    migrate();
    expect(block('hunting')['passiveTickSeconds']).toBe(
      DEFAULT_INTERNAL.tuning.hunting.passiveTickSeconds
    );
    expect(block('hunting')['roomRegenSeconds']).toBe(
      DEFAULT_INTERNAL.tuning.hunting.roomRegenSeconds
    );
    fs.writeFileSync(at.home.internal, `${withReach}    passiveTickSeconds: 40\n`, 'utf8');
    migrate();
    expect(block('hunting')['passiveTickSeconds']).toBe(40);
  });

  it('says so, and does nothing on a second run', () => {
    migrate();
    expect(at.said.join(' ')).toContain('huntRadiusSteps');
    const after = fs.readFileSync(at.home.internal, 'utf8');
    migrate();
    expect(fs.readFileSync(at.home.internal, 'utf8')).toBe(after);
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
      parse(fs.readFileSync(at.home.internal, 'utf8')) as {
        tuning: { world: Record<string, unknown> };
      }
    ).tuning.world;

  beforeEach(() => {
    fs.mkdirSync(path.dirname(at.home.internal), { recursive: true });
    fs.writeFileSync(at.home.internal, retired, 'utf8');
  });

  it('takes both out, says so, and leaves the rest of the block alone', () => {
    migrate();
    expect(worldBlock()['keyFetchTrips']).toBeUndefined();
    expect(worldBlock()['approachRooms']).toBeUndefined();
    expect(worldBlock()['wallCost']).toBe(100000);
    expect(at.said.join(' ')).toContain('keyFetchTrips');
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
    (
      parse(fs.readFileSync(at.home.internal, 'utf8')) as {
        tuning: { walk: Record<string, unknown> };
      }
    ).tuning.walk;

  beforeEach(() => {
    fs.mkdirSync(path.dirname(at.home.internal), { recursive: true });
    fs.writeFileSync(at.home.internal, withTries, 'utf8');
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
    expect(at.said.join(' ')).toContain('searchTries');
  });

  it('does nothing on a second run', () => {
    migrate();
    const after = fs.readFileSync(at.home.internal, 'utf8');
    migrate();
    expect(fs.readFileSync(at.home.internal, 'utf8')).toBe(after);
  });

  /* A file that never had it is untouched by *this* migration — another one
     fills the nudge figures in, which is not this one's business. */
  it('leaves a file that never had it alone', () => {
    fs.writeFileSync(at.home.internal, 'tuning:\n  walk:\n    maxHolds: 4\n', 'utf8');
    migrate();
    expect(walkBlock()['searchTries']).toBeUndefined();
    expect(walkBlock()['maxHolds']).toBe(4);
    expect(at.said.join(' ')).not.toContain('searchTries');
  });

  /* And the fumble delay, the other key this build added. */
  it('writes in the queue’s fumble delay too', () => {
    fs.writeFileSync(at.home.internal, 'tuning:\n  queue:\n    midRoundMs: 100\n', 'utf8');
    migrate();
    const queue = (
      parse(fs.readFileSync(at.home.internal, 'utf8')) as {
        tuning: { queue: Record<string, unknown> };
      }
    ).tuning.queue;
    expect(queue['fumbleRetryMs']).toBe(DEFAULT_INTERNAL.tuning.queue.fumbleRetryMs);
  });

  /*
   * 2026-12-10: a plan the character has moved off the start of is planned
   * again and walked however far it has gone, so nothing reads the distance.
   */
  it('takes out how far a drawn plan may drift, and says so', () => {
    fs.writeFileSync(
      at.home.internal,
      'tuning:\n  walk:\n    maxHolds: 4\n    replanDriftSteps: 25\n',
      'utf8'
    );
    migrate();
    expect(walkBlock()['replanDriftSteps']).toBeUndefined();
    expect(walkBlock()['maxHolds']).toBe(4);
    expect(at.said.join(' ')).toContain('replanDriftSteps');
  });
});

/*
 * `@where-room` is no longer a remote (the user, 2026-12-02): `@where` answers
 * with the room's address itself, so the name comes out of every list.
 */
describe('where-room is taken out of the permission lists', () => {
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

  it('takes it out of the gang, the party and each player’s allow and deny lists', () => {
    fs.writeFileSync(
      home.options,
      'automation:\n  remotes:\n    gang: [where, where-room]\n' +
        '    party: [health, "@where-room", where]\n' +
        '    players:\n      soul:\n        allow: [where, do, where-room]\n' +
        '        deny: [where-room, hangup]\n',
      'utf8'
    );
    migrate();
    const after = remotes();
    expect(after['gang']).toEqual(['where']);
    expect(after['party']).toEqual(['health', 'where']);
    const players = after['players'] as Record<string, { allow: string[]; deny: string[] }>;
    expect(players['soul']?.allow).toEqual(['where', 'do']);
    expect(players['soul']?.deny).toEqual(['hangup']);
    expect(said).toContain(t('notices.migration.whereRoomGone', { count: 4 }));
  });

  it('takes it out of a character’s own file too', () => {
    const profile = home.profile('rayzor');
    fs.mkdirSync(profile.dir, { recursive: true });
    fs.writeFileSync(
      profile.file,
      'automation:\n  remotes:\n    party: [where, where-room, comeback]\n',
      'utf8'
    );
    migrate();
    const automation = parse(fs.readFileSync(profile.file, 'utf8')).automation as {
      remotes: { party: string[] };
    };
    expect(automation.remotes.party).toEqual(['where', 'comeback']);
  });

  // The positive control is the first case: a list naming it is rewritten and said.
  it('leaves a file that never named it as it was, and is safe to run again', () => {
    fs.writeFileSync(
      home.options,
      'automation:\n  remotes:\n    gang: [where, comeback-room]\n',
      'utf8'
    );
    migrate();
    expect(remotes()['gang']).toEqual(['where', 'comeback-room']);
    expect(notesOf(said, 'notices.migration.whereRoomGone')).toHaveLength(0);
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

  // AE Precast Spell (2026-11-30): blank after areaMinMana, in every file stating spells, once.
  it('writes the area precast blank after areaMinMana, once, and leaves a stated one alone', () => {
    fs.writeFileSync(
      home.options,
      'automation:\n  spells:\n    areaAttack: fbal\n    areaMinMana: 0.35\n    attackFallback: ""\n',
      'utf8'
    );
    migrate();
    const keys = Object.keys(spells());
    expect(keys[keys.indexOf('areaMinMana') + 1]).toBe('areaPrecast');
    expect(spells()['areaPrecast']).toBe('');
    expect(
      notesOf(
        said,
        'notices.migration.areaPrecastStated.one',
        'notices.migration.areaPrecastStated.many'
      )
    ).toHaveLength(1);
    const text = fs.readFileSync(home.options, 'utf8');
    migrate();
    expect(fs.readFileSync(home.options, 'utf8')).toBe(text);
    fs.writeFileSync(home.options, 'automation:\n  spells:\n    areaPrecast: flash\n', 'utf8');
    migrate();
    expect(spells()['areaPrecast']).toBe('flash');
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

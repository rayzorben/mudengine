/**
 * SettingsEditor: creating, editing, saving and removing a character, and what it keeps.
 * Helpers and hooks: `SettingsEditor.harness.ts`.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { parse } from 'yaml';
import { SettingsEditor } from '../SettingsEditor';
import { sshKeyFile } from '../../app/home';
import { resolveProfile } from '../../../shared/profiles';
import { asProfileDraft, type ProfileDraft } from '../../../shared/drafts';
import { DEFAULT_CONFIG } from '../../../shared/config';
import { type Loop } from '../../../shared/loops';
import { NO_PEER_GRANT } from '../../../shared/peerGrant';
import { NO_GRANT, type RemoteGrant, type RemoteName } from '../../../shared/remotes';
import {
  OPTIONS,
  configPath,
  dir,
  draft,
  editor,
  home,
  profilesDir,
  read,
  setEditor,
  useSettingsEditorHarness
} from './SettingsEditor.harness';

useSettingsEditorHarness();

describe('creating a character', () => {
  it('writes a file the client can actually load', () => {
    expect(editor.saveProfile('vaelor', draft())).toEqual({ ok: true });
    const result = resolveProfile('vaelor', read('vaelor'), parse(OPTIONS));
    expect(result.error).toBeUndefined();
    if (result.error !== undefined) return;
    expect(result.profile.target).toEqual({ host: 'gmud-tgs', port: 2427, encoding: 'cp437' });
  });

  it('refers to a saved server by name rather than copying its address', () => {
    editor.saveProfile('vaelor', draft());
    // So renaming the host in one place moves every character that plays there.
    expect(read('vaelor')['server']).toBe('GreaterMUD (local)');
  });

  it('takes an address spelled out, for the first character on a new realm', () => {
    const result = editor.saveProfile('thorn', {
      ...draft(),
      server: { kind: 'inline', host: 'gmud-tgs', port: 2500, encoding: 'utf8' }
    });
    expect(result).toEqual({ ok: true });
    expect(read('thorn')['server']).toEqual({ host: 'gmud-tgs', port: 2500, encoding: 'utf8' });
  });

  /*
   * Rule 2 of `profiles.ts`: a profile that cannot name a server is not a
   * profile. Refusing it here is what stops the screen creating one that will
   * be reported and skipped on the next read.
   */
  it('refuses a character whose server does not exist', () => {
    const result = editor.saveProfile('ghost', {
      ...draft(),
      server: { kind: 'saved', name: 'Somewhere Else' }
    });
    expect(result.ok).toBe(false);
    expect(fs.existsSync(home.profile('ghost').file)).toBe(false);
  });

  // 2026-11-28: a new character given the file name "Rayzor", folded to `rayzor`, rewrote that character.
  it('refuses a new character a file name another character has', () => {
    expect(editor.createProfile('vaelor', draft())).toEqual({ ok: true });
    const before = fs.readFileSync(home.profile('vaelor').file, 'utf8');
    const result = editor.createProfile('vaelor', draft({ accent: 'violet' }));
    expect(result.ok).toBe(false);
    expect(fs.readFileSync(home.profile('vaelor').file, 'utf8')).toBe(before);
  });

  it('leaves a character with no account at all rather than an empty one', () => {
    editor.saveProfile('nobody', { ...draft(), username: '', password: '' });
    expect(read('nobody')['account']).toBeUndefined();
  });

  /*
   * A character states its own script only to *differ* from the others on its
   * BBS — in practice, a different character slot. The ordinary case is an
   * absent `login:`, meaning "use the server's".
   */
  it('writes a character’s own menu script when it has one', () => {
    editor.saveProfile('vaelor', {
      ...draft(),
      login: [
        { when: 'Please select a character', send: '2' },
        // An empty answer is a real one: several menus want a bare Enter.
        { when: 'Press ENTER to continue', send: '' }
      ]
    });
    expect(read('vaelor')['login']).toEqual({
      steps: [
        { when: 'Please select a character', send: '2' },
        { when: 'Press ENTER to continue', send: '' }
      ]
    });
  });

  /*
   * An empty script means "use the server's", so the block goes rather than
   * being left behind saying the opposite — a character that answers no menus.
   */
  it('removes the script when the last row is deleted', () => {
    editor.saveProfile('vaelor', {
      ...draft(),
      login: [{ when: 'Please select a character', send: '2' }]
    });
    editor.saveProfile('vaelor', draft());
    expect(read('vaelor')['login']).toBeUndefined();
  });

  // Off is written beside the script and read back; on is the default and removes it.
  it('writes Log In Automatically off, keeps the script beside it, and removes it when on', () => {
    const steps = [{ when: 'Please select a character', send: '2' }];
    editor.saveProfile('vaelor', { ...draft(), login: steps, autoLogin: false });
    expect(read('vaelor')['login']).toEqual({ steps, enabled: false });
    const found = editor.snapshot().characters.find((entry) => entry.id === 'vaelor');
    expect(found?.autoLogin).toBe(false);
    editor.saveProfile('vaelor', { ...draft(), autoLogin: false });
    expect(read('vaelor')['login']).toEqual({ enabled: false });
    editor.saveProfile('vaelor', draft());
    expect(read('vaelor')['login']).toBeUndefined();
  });
});

/*
 * The designs are a list, judged against what the character would inherit
 * rather than the shipped six: the form shows the resolved list, and writing
 * it back unchanged would pin Global's list into the character.
 */
describe('the designs a character keeps', () => {
  const globalDesigns = DEFAULT_CONFIG.ui.rewrites.designs.map((design) =>
    design.entity === 'inventory' ? { ...design, enabled: true } : design
  );

  beforeEach(() => {
    fs.writeFileSync(
      configPath,
      `${OPTIONS}\nui:\n  rewrites:\n    designs: ${JSON.stringify(globalDesigns)}\n`,
      'utf8'
    );
    setEditor(new SettingsEditor({ home }));
  });

  it('writes the whole list once made, and drops it again when it agrees with Global', () => {
    editor.saveProfile('vaelor', {
      ...draft(),
      rewrites: { ...DEFAULT_CONFIG.ui.rewrites, designs: globalDesigns }
    });
    const written = read('vaelor')['ui'] as { rewrites: { designs: unknown } };
    expect(written.rewrites.designs).toEqual(globalDesigns);

    const own = [
      ...globalDesigns,
      { name: 'Mine', entity: 'who', enabled: true, template: '{count}' }
    ];
    editor.saveProfile('vaelor', {
      ...draft(),
      rewrites: { ...DEFAULT_CONFIG.ui.rewrites, designs: own as typeof globalDesigns }
    });
    expect((read('vaelor')['ui'] as { rewrites: { designs: unknown } }).rewrites.designs).toEqual(
      own
    );

    editor.saveProfile('vaelor', {
      ...draft(),
      rewrites: { ...DEFAULT_CONFIG.ui.rewrites, designs: globalDesigns }
    });
    const after = read('vaelor')['ui'] as { rewrites?: { designs?: unknown } };
    expect(after.rewrites?.designs).toBeUndefined();
  });

  it('leaves an edit of another field from pinning Global’s list into the character', () => {
    editor.saveProfile('vaelor', draft());
    editor.saveProfile('vaelor', {
      ...draft(),
      afk: { enabled: true, afterMinutes: 5, reply: '{AFK}' },
      rewrites: { ...DEFAULT_CONFIG.ui.rewrites, designs: globalDesigns }
    });
    const after = read('vaelor')['ui'] as { rewrites?: { designs?: unknown } } | undefined;
    expect(after?.rewrites?.designs).toBeUndefined();
  });
});

describe('editing a character that already exists', () => {
  /*
   * The failure this is guarding against: a character whose automation rules
   * vanished because its colour was changed. A profile is a sparse overlay and
   * may carry blocks this screen knows nothing about.
   */
  it('keeps blocks the screen knows nothing about', () => {
    const file = home.profile('vaelor').file;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(
      file,
      `server: GreaterMUD (local)
automation:
  rules:
    - when: 'hp < 0.3'
      do: s
ui:
  theme: slate
`,
      'utf8'
    );
    expect(editor.saveProfile('vaelor', draft({ accent: 'violet' }))).toEqual({ ok: true });
    const after = read('vaelor');
    expect(after['accent']).toBe('violet');
    expect(after['automation']).toEqual({ rules: [{ when: 'hp < 0.3', do: 's' }] });
    expect((after['ui'] as Record<string, unknown>)['theme']).toBe('slate');
  });

  /*
   * Todo 20261102-1830-01: auto-combat is the session's switch, so the combat
   * block a save writes says nothing of whether it runs.
   */
  it('writes the combat block with no auto-combat switch in it', () => {
    const combat = { ...DEFAULT_CONFIG.automation.combat, retaliate: false, attack: 'kic' };
    expect(editor.saveProfile('vaelor', draft({ combat }))).toEqual({ ok: true });
    const written = (read('vaelor')['automation'] as Record<string, Record<string, unknown>>)[
      'combat'
    ];
    // Positive control: the block was written, with the form's values.
    expect(written?.['attack']).toBe('kic');
    expect(written?.['retaliate']).toBe(false);
    expect(written !== undefined && 'enabled' in written).toBe(false);
  });

  /* Todo 07: the lives a character asks at, written and read back as the form shows them. */
  it('writes the lives it asks at, and reads them back', () => {
    expect(editor.saveProfile('vaelor', draft({ lowLives: 4 }))).toEqual({ ok: true });
    expect(read('vaelor')['lowLives']).toBe(4);
    const found = editor.snapshot().characters.find((entry) => entry.id === 'vaelor');
    expect(found?.lowLives).toBe(4);
  });

  /* Todo 118: the re-dials, written and read back as the form shows them. */
  it('writes the re-dials it makes, and reads them back', () => {
    expect(editor.saveProfile('vaelor', draft({ reconnectTries: 12 }))).toEqual({ ok: true });
    expect(read('vaelor')['reconnectTries']).toBe(12);
    const found = editor.snapshot().characters.find((entry) => entry.id === 'vaelor');
    expect(found?.reconnectTries).toBe(12);
  });

  /* The file is theirs, and the template is the documentation. */
  it('keeps the comments somebody wrote in it', () => {
    const file = home.profile('vaelor').file;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `# my main\nserver: GreaterMUD (local)\n`, 'utf8');
    editor.saveProfile('vaelor', draft());
    expect(fs.readFileSync(file, 'utf8')).toContain('# my main');
  });

  /*
   * The character page's Retreat below mana (MegaMUD's ManaRun%) was drawn and
   * sent but never written: the retreat block was rebuilt from a list of
   * fields without it, and replaced whole, which also dropped a hand-set
   * `cooldownMs` the form does not show.
   */
  it('writes the retreat below mana, and keeps a cooldown set by hand', () => {
    const file = home.profile('vaelor').file;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(
      file,
      [
        'server: GreaterMUD (local)',
        'automation:',
        '  safety:',
        '    retreat:',
        '      enabled: true',
        '      cooldownMs: 5000',
        ''
      ].join('\n'),
      'utf8'
    );
    const retreat = { ...draft().retreat, enabled: true, belowMana: 0.25 };
    expect(editor.saveProfile('vaelor', draft({ retreat }))).toEqual({ ok: true });
    const written = (read('vaelor')['automation'] as { safety: { retreat: unknown } }).safety
      .retreat;
    expect(written).toMatchObject({ enabled: true, belowMana: 0.25, cooldownMs: 5000 });
    const found = editor.snapshot().characters.find((entry) => entry.id === 'vaelor');
    expect(found?.retreat.belowMana).toBe(0.25);
  });

  // The character page's Auto-Look at Players was drawn and sent, and never written.
  it('writes Auto-Look at Players, and reads it back', () => {
    const talk = { lookAtPlayers: true };
    expect(editor.saveProfile('vaelor', draft({ talk }))).toEqual({ ok: true });
    expect(read('vaelor')['automation']).toMatchObject({ talk: { lookAtPlayers: true } });
    const found = editor.snapshot().characters.find((entry) => entry.id === 'vaelor');
    expect(found?.talk.lookAtPlayers).toBe(true);
  });

  it('writes the retreat over a block left empty', () => {
    const file = home.profile('vaelor').file;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(
      file,
      'server: GreaterMUD (local)\nautomation:\n  safety:\n    retreat:\n',
      'utf8'
    );
    const retreat = { ...draft().retreat, enabled: true };
    expect(editor.saveProfile('vaelor', draft({ retreat }))).toEqual({ ok: true });
    expect(read('vaelor')['automation']).toMatchObject({ safety: { retreat: { enabled: true } } });
  });

  it('keeps the comments inside a block it writes', () => {
    const file = home.profile('vaelor').file;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(
      file,
      [
        'server: GreaterMUD (local)',
        'automation:',
        '  safety:',
        '    retreat:',
        '      # run early, this one is fragile',
        '      enabled: true',
        '      belowHealth: 0.5',
        '  combat:',
        '    # kick, never bash',
        "    attack: 'kic'",
        ''
      ].join('\n'),
      'utf8'
    );
    const combat = { ...DEFAULT_CONFIG.automation.combat, attack: 'kic' };
    const retreat = { ...draft().retreat, enabled: true, belowHealth: 0.4 };
    expect(editor.saveProfile('vaelor', draft({ combat, retreat }))).toEqual({ ok: true });
    const text = fs.readFileSync(file, 'utf8');
    // Positive control: the change was written.
    expect(read('vaelor')['automation']).toMatchObject({
      safety: { retreat: { belowHealth: 0.4 } }
    });
    expect(text).toContain('# run early, this one is fragile');
    expect(text).toContain('# kick, never bash');
  });

  /*
   * Festus, 2026-11-03: a save of the settings page dropped `autoRest: true`
   * and its comment. The draft crosses IPC and is read by `asProfileDraft`,
   * which carries no `autoRest` (a toolbar switch, not on the form), so the
   * draft here goes through the same reader.
   */
  it('keeps the comments and a stated key the form does not carry', () => {
    const file = home.profile('vaelor').file;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(
      file,
      [
        'server: GreaterMUD (local)',
        'automation:',
        '  combat:',
        "    # The realm's own words.",
        '    #',
        '    # Blank picks the attack.',
        '    attack: ""',
        '    # Sent instead of `attack` for the first blow of a fight.',
        '    opener: ""',
        '  health:',
        '    restBelow: 0.7',
        '    # Auto-Rest, the toolbar switch.',
        '    autoRest: true',
        '    # Left off by the toolbar.',
        '    useWards: true',
        ''
      ].join('\n'),
      'utf8'
    );
    const sent = draft({ combat: { ...DEFAULT_CONFIG.automation.combat, attack: 'a' } });
    const parsed = asProfileDraft(JSON.parse(JSON.stringify(sent)));
    if (parsed === null) throw new Error('the draft did not parse');
    expect(editor.saveProfile('vaelor', parsed)).toEqual({ ok: true });
    const once = fs.readFileSync(file, 'utf8');
    // Positive control: the edited field was written.
    expect(read('vaelor')['automation']).toMatchObject({ combat: { attack: 'a' } });
    for (const line of [
      "# The realm's own words.",
      '# Blank picks the attack.',
      '# Sent instead of `attack` for the first blow of a fight.',
      '# Auto-Rest, the toolbar switch.',
      'autoRest: true',
      '# Left off by the toolbar.'
    ]) {
      expect(once).toContain(line);
    }
    // Saving the same draft again changes nothing.
    expect(editor.saveProfile('vaelor', parsed)).toEqual({ ok: true });
    expect(fs.readFileSync(file, 'utf8')).toBe(once);
  });

  // A toolbar switch turned off stays off through a save of the form.
  it('keeps a toolbar switch the form does not carry at what the file says', () => {
    const file = home.profile('vaelor').file;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(
      file,
      'server: GreaterMUD (local)\nautomation:\n  health:\n    autoRest: false\n',
      'utf8'
    );
    const parsed = asProfileDraft(JSON.parse(JSON.stringify(draft({ accent: 'amber' }))));
    if (parsed === null) throw new Error('the draft did not parse');
    expect(editor.saveProfile('vaelor', parsed)).toEqual({ ok: true });
    expect(read('vaelor')['accent']).toBe('amber');
    expect(read('vaelor')['automation']).toMatchObject({ health: { autoRest: false } });
  });

  // Inside a key the draft names, the draft is the whole value: a removed player goes.
  it('removes a remote player the draft no longer names', () => {
    const file = home.profile('vaelor').file;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const grant = (allow: RemoteName[]): RemoteGrant => ({ ...NO_GRANT, allow });
    const remotes = {
      ...DEFAULT_CONFIG.automation.remotes,
      players: { ana: grant(['health']), bo: grant(['exp']) }
    };
    expect(editor.saveProfile('vaelor', draft({ remotes }))).toEqual({ ok: true });
    // Positive control: both were written.
    expect(read('vaelor')['automation']).toMatchObject({
      remotes: { players: { ana: {}, bo: {} } }
    });
    const kept = { ...remotes, players: { ana: remotes.players.ana } };
    const parsed = asProfileDraft(JSON.parse(JSON.stringify(draft({ remotes: kept }))));
    if (parsed === null) throw new Error('the draft did not parse');
    expect(editor.saveProfile('vaelor', parsed)).toEqual({ ok: true });
    const players = (read('vaelor')['automation'] as { remotes: { players: object } }).remotes
      .players;
    expect(Object.keys(players)).toEqual(['ana']);
  });

  it('does not leave the old server behind when switching to an inline one', () => {
    editor.saveProfile('vaelor', draft());
    editor.saveProfile('vaelor', {
      ...draft(),
      server: { kind: 'inline', host: 'gmud-tgs', port: 2500, encoding: 'cp437' }
    });
    expect(read('vaelor')['server']).toEqual({
      host: 'gmud-tgs',
      port: 2500,
      encoding: 'cp437'
    });
  });

  /*
   * There is no shared account store any more, so a stale name left over from
   * before that removal is not a reference this screen can honour — it writes
   * the character's own inline credentials over it, same as any other save.
   */
  it('overwrites a stale named account reference with inline credentials', () => {
    const file = home.profile('vaelor').file;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `server: GreaterMUD (local)\naccount: shared\n`, 'utf8');
    editor.saveProfile('vaelor', draft());
    expect(read('vaelor')['account']).toEqual({ username: 'someone', password: 'secret-value' });
  });

  /*
   * A controller of a shared character (`peerRelay.ts`) edits how it plays.
   * Its draft arrives with a blank account and whatever dial switches the
   * form held, and none of those may reach the sharer's file.
   */
  describe('a save for a character another player controls', () => {
    const own = { username: 'someone', password: 'secret-value' };

    beforeEach(() => {
      editor.saveProfile('vaelor', draft({ autoConnect: true, lowLives: 3 }));
    });

    it('changes the colour and leaves the account, realm, login and switches as they were', () => {
      editor.saveProfile(
        'vaelor',
        draft({
          accent: 'violet',
          username: '',
          password: '',
          changePassword: false,
          server: { kind: 'inline', host: 'elsewhere', port: 23, encoding: 'cp437' },
          autoConnect: false,
          lowLives: 0
        }),
        'shared'
      );
      const file = read('vaelor');
      expect(file['accent']).toBe('violet');
      expect(file['account']).toEqual(own);
      expect(file['server']).toBe('GreaterMUD (local)');
      expect(file['autoConnect']).toBe(true);
      expect(file['lowLives']).toBe(3);
    });

    it('shows the form without the account', () => {
      const form = editor.sharedCharacter('vaelor');
      expect(form).toMatchObject({ id: 'vaelor', username: '', hasPassword: false, login: [] });
      expect(JSON.stringify(form)).not.toContain(own.password);
      expect(editor.sharedCharacter('nobody-at-all')).toBeNull();
    });
  });

  it('refuses to touch a file that does not parse', () => {
    const file = home.profile('broken').file;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, 'server: [unclosed\n', 'utf8');
    const result = editor.saveProfile('broken', draft());
    expect(result.ok).toBe(false);
    // The only copy of whatever was in it is still there.
    expect(fs.readFileSync(file, 'utf8')).toBe('server: [unclosed\n');
  });
});

/*
 * Festus, 2026-11-03: replaying his pre-save file through the character page
 * (`formOf`, `draftOf`, the IPC round trip, `asProfileDraft`) added `share`,
 * `receive` and `keys` to every remote player and `belowMana` to the retreat,
 * although only `attack` was edited. A save writes a key the file does not
 * state only when its value differs from what the file resolves to now.
 */
describe('a save writes only what the player changed', () => {
  const FESTUS = [
    'name: Festus',
    'accent: cyan',
    'autoConnect: false',
    'autoReconnect: true',
    'lowLives: 2',
    'reconnectTries: 0',
    'server: GreaterMUD (local)',
    'account:',
    '  username: festus',
    '  password: secret-value',
    'automation:',
    '  combat:',
    '    # Blank picks the attack.',
    '    attack: ""',
    '  safety:',
    '    retreat:',
    '      enabled: true',
    '      belowHealth: 0.4',
    '  remotes:',
    '    enabled: true',
    '    players:',
    '      # The cleric.',
    '      ana:',
    '        allow: [ health, exp ]',
    '      bo:',
    '        allow: [ status ]',
    ''
  ].join('\n');

  const file = (): string => home.profile('festus').file;
  const write = (text: string): void => {
    fs.mkdirSync(path.dirname(file()), { recursive: true });
    fs.writeFileSync(file(), text, 'utf8');
  };
  /**
   * The draft the page sends for the file as it is, after `edit` changes it:
   * the screen's entry, each field as the form draws it (`formOf`, `draftOf`
   * are the renderer's and outside this project), through the IPC reader.
   */
  const sent = (edit: (form: ProfileDraft) => void): ProfileDraft => {
    const entry = editor.snapshot().characters.find((one) => one.id === 'festus');
    if (entry === undefined || entry.serverName === null) throw new Error('festus is missing');
    const form = draft({
      name: entry.name,
      accent: entry.accent,
      theme: entry.theme,
      autoConnect: entry.autoConnect,
      autoReconnect: entry.autoReconnect,
      autoLogin: entry.autoLogin,
      lowLives: entry.lowLives,
      reconnectTries: entry.reconnectTries,
      server: { kind: 'saved', name: entry.serverName },
      username: entry.username,
      password: '',
      changePassword: false,
      login: entry.login,
      locate: entry.locate,
      hangUp: entry.hangUp,
      retreat: entry.retreat,
      fleeGoto: entry.fleeGoto,
      leaveHarm: entry.leaveHarm,
      pvp: entry.pvp,
      combat: entry.combat,
      party: entry.party,
      health: entry.health,
      movement: entry.movement,
      hunting: entry.hunting,
      train: entry.train,
      quests: entry.quests,
      gear: entry.gear,
      loot: entry.loot,
      drop: entry.drop,
      outgrown: entry.outgrown,
      search: entry.search,
      banking: entry.banking,
      supplies: entry.supplies,
      remotes: entry.remotes,
      afk: entry.afk,
      talk: entry.talk,
      statline: entry.statline,
      asks: entry.asks,
      aliases: entry.aliases,
      keys: entry.keys,
      rewrites: entry.rewrites,
      loops: entry.loops,
      spells: entry.spells,
      alerts: entry.alerts
    });
    edit(form);
    const parsed = asProfileDraft(JSON.parse(JSON.stringify(form)));
    if (parsed === null) throw new Error('the draft did not parse');
    return parsed;
  };
  const changed = (before: string, after: string): string[] => {
    const was = before.split('\n');
    return after.split('\n').filter((line, index) => line !== was[index]);
  };

  it('changes only the line that was edited, and a second save changes nothing', () => {
    write(FESTUS);
    const draft = sent((form) => {
      form.combat = { ...form.combat, attack: 'a' };
    });
    expect(editor.saveProfile('festus', draft)).toEqual({ ok: true });
    const once = fs.readFileSync(file(), 'utf8');
    expect(once.split('\n')).toHaveLength(FESTUS.split('\n').length);
    expect(changed(FESTUS, once)).toEqual(['    attack: "a"']);
    expect(
      editor.saveProfile(
        'festus',
        sent(() => undefined)
      )
    ).toEqual({ ok: true });
    expect(fs.readFileSync(file(), 'utf8')).toBe(once);
  });

  it('keeps a player the file names in capitals through a save of another field', () => {
    write(FESTUS.replace('      bo:\n', '      Bo:\n'));
    const draft = sent((form) => {
      form.combat = { ...form.combat, attack: 'a' };
    });
    expect(editor.saveProfile('festus', draft)).toEqual({ ok: true });
    const players = (read('festus')['automation'] as { remotes: { players: object } }).remotes
      .players as Record<string, { allow?: unknown }>;
    // The control: the edit landed.
    expect(fs.readFileSync(file(), 'utf8')).toContain('attack: "a"');
    // The grant is kept, under the name the client files it as.
    expect(players['bo']?.allow).toEqual(['status']);
    expect(players['ana']).toEqual({ allow: ['health', 'exp'] });
  });

  it('writes a player the page added, and removes one it dropped', () => {
    write(FESTUS);
    const added: RemoteGrant = { ...NO_GRANT, allow: ['exp'] };
    const draft = sent((form) => {
      const ana = form.remotes.players['ana'];
      if (ana === undefined) throw new Error('ana is not on the form');
      form.remotes = { ...form.remotes, players: { ana, cy: added } };
    });
    expect(editor.saveProfile('festus', draft)).toEqual({ ok: true });
    const players = (read('festus')['automation'] as { remotes: { players: object } }).remotes
      .players;
    expect(players).toEqual({ ana: { allow: ['health', 'exp'] }, cy: added });
    expect(fs.readFileSync(file(), 'utf8')).toContain('# The cleric.');
  });

  it('writes nothing for a field set to what the file already resolves to', () => {
    write(FESTUS);
    const draft = sent((form) => {
      form.retreat = { ...form.retreat, belowMana: 0 };
    });
    expect(editor.saveProfile('festus', draft)).toEqual({ ok: true });
    expect(fs.readFileSync(file(), 'utf8')).toBe(FESTUS);
  });

  it('writes the default over a file that states something else', () => {
    write(FESTUS.replace('    attack: ""', '    attack: kick'));
    const draft = sent((form) => {
      form.combat = { ...form.combat, attack: DEFAULT_CONFIG.automation.combat.attack };
    });
    expect(editor.saveProfile('festus', draft)).toEqual({ ok: true });
    expect(read('festus')['automation']).toMatchObject({
      combat: { attack: DEFAULT_CONFIG.automation.combat.attack }
    });
  });

  // Inherited from the options file and moved back to the shipped default: a change.
  it('writes the default over a value the options file states', () => {
    fs.writeFileSync(configPath, `${OPTIONS}automation:\n  combat:\n    attack: kick\n`);
    write(FESTUS.replace('  combat:\n    # Blank picks the attack.\n    attack: ""\n', ''));
    const draft = sent((form) => {
      form.combat = { ...form.combat, attack: DEFAULT_CONFIG.automation.combat.attack };
    });
    expect(editor.saveProfile('festus', draft)).toEqual({ ok: true });
    expect(read('festus')['automation']).toMatchObject({
      combat: { attack: DEFAULT_CONFIG.automation.combat.attack }
    });
  });

  // An inherited list and an inherited player stay in the options file alone.
  it('writes nothing the options file states for the character to inherit', () => {
    fs.writeFileSync(
      configPath,
      [
        OPTIONS,
        'automation:',
        '  combat:',
        '    mobRules:',
        '      - { mob: town guard, treat: never }',
        '  loot:',
        '    items: [ silver, gold ]',
        '  remotes:',
        '    players:',
        '      cy:',
        '        allow: [ exp ]',
        ''
      ].join('\n')
    );
    write(FESTUS);
    expect(
      editor.saveProfile(
        'festus',
        sent(() => undefined)
      )
    ).toEqual({ ok: true });
    expect(fs.readFileSync(file(), 'utf8')).toBe(FESTUS);
    // Positive control: the same draft with one edit is written.
    const draft = sent((form) => {
      form.combat = { ...form.combat, attack: 'a' };
    });
    expect(editor.saveProfile('festus', draft)).toEqual({ ok: true });
    expect(changed(FESTUS, fs.readFileSync(file(), 'utf8'))).toEqual(['    attack: "a"']);
  });
});

describe('keeping an extension’s settings (todo 84)', () => {
  it('writes each one under automation, and nothing the client does not have', () => {
    const file = home.profile('vaelor').file;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, 'server: GreaterMUD (local)\n', 'utf8');
    expect(editor.setAutomationValues('vaelor', [[['combat', 'attack'], 'kic']])).toEqual({
      ok: true
    });
    expect(read('vaelor')['automation']).toEqual({ combat: { attack: 'kic' } });
    const refused = editor.setAutomationValues('vaelor', [[['combat', 'invented'], 1]]);
    expect(refused.ok).toBe(false);
    expect(read('vaelor')['automation']).toEqual({ combat: { attack: 'kic' } });
  });
});

describe('players’ permissions written with the settings (Import From MegaMUD)', () => {
  it('writes both in one edit, and leaves the other players and the comments', () => {
    const file = home.profile('vaelor').file;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(
      file,
      'server: GreaterMUD (local)\nautomation:\n  remotes:\n    players:\n      # mine\n      rend:\n        allow: []\n        deny: [do]\n',
      'utf8'
    );
    expect(
      editor.setAutomationValues('vaelor', [[['remotes', 'autoJoin'], true]], 'sane-defaults', [
        ['soul', { ...NO_GRANT, allow: ['health', 'join'] }]
      ])
    ).toEqual({ ok: true });
    expect(read('vaelor')['automation']).toEqual({
      remotes: {
        players: {
          rend: { allow: [], deny: ['do'] },
          soul: { allow: ['health', 'join'], deny: [], autoInvite: false }
        },
        autoJoin: true
      }
    });
    expect(fs.readFileSync(file, 'utf8')).toContain('# mine');
  });
});

describe('a new character waits for its sane defaults', () => {
  it('is marked when made, and the first write takes the mark out', () => {
    expect(editor.createProfile('vaelor', draft())).toEqual({ ok: true });
    expect(read('vaelor')['saneDefaults']).toBe('pending');
    // A later save of the same character is not a new character.
    expect(editor.saveProfile('vaelor', draft({ accent: 'violet' }))).toEqual({ ok: true });
    expect(read('vaelor')['saneDefaults']).toBe('pending');

    // A write that is not the first one leaves the mark.
    editor.setAutomationValues('vaelor', [[['health', 'restBelow'], 0.6]]);
    expect(read('vaelor')['saneDefaults']).toBe('pending');
    const first = editor.setAutomationValues(
      'vaelor',
      [[['health', 'restBelow'], 0.75]],
      'sane-defaults'
    );
    expect(first).toEqual({ ok: true });
    const after = read('vaelor');
    expect('saneDefaults' in after).toBe(false);
    expect((after['automation'] as { health: { restBelow: number } }).health.restBelow).toBe(0.75);
  });

  it('leaves the mark where the write is refused', () => {
    expect(editor.createProfile('vaelor', draft())).toEqual({ ok: true });
    const refused = editor.setAutomationValues(
      'vaelor',
      [[['combat', 'invented'], 1]],
      'sane-defaults'
    );
    expect(refused.ok).toBe(false);
    expect(read('vaelor')['saneDefaults']).toBe('pending');
  });
});

describe('the alias command’s write (todo 134)', () => {
  const profile = (text: string): void => {
    const file = home.profile('vaelor').file;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text, 'utf8');
  };

  it('adds one entry and leaves the others and the comments', () => {
    profile('server: GreaterMUD (local)\nautomation:\n  # mine\n  aliases:\n    kk: pu kobold\n');
    expect(editor.setAlias('vaelor', 'doit', 'ne;recover corpse;sw')).toEqual({ ok: true });
    expect(read('vaelor')['automation']).toEqual({
      aliases: { kk: 'pu kobold', doit: 'ne;recover corpse;sw' }
    });
    expect(fs.readFileSync(home.profile('vaelor').file, 'utf8')).toContain('# mine');
    // Idempotent: the same write leaves the same file.
    const once = fs.readFileSync(home.profile('vaelor').file, 'utf8');
    editor.setAlias('vaelor', 'doit', 'ne;recover corpse;sw');
    expect(fs.readFileSync(home.profile('vaelor').file, 'utf8')).toBe(once);
  });

  it('removes its own word, and writes a Global word empty', () => {
    fs.writeFileSync(configPath, `${OPTIONS}automation:\n  aliases:\n    dg: dig grave\n`, 'utf8');
    profile('server: GreaterMUD (local)\nautomation:\n  aliases:\n    kk: pu kobold\n');
    expect(editor.setAlias('vaelor', 'kk', null)).toEqual({ ok: true });
    expect(editor.setAlias('vaelor', 'dg', null)).toEqual({ ok: true });
    expect(read('vaelor')['automation']).toEqual({ aliases: { dg: '' } });
    expect(editor.ownAliases('vaelor')).toEqual([{ name: 'dg', text: '' }]);
  });

  it('writes nothing for an alias that loops through a Global key', () => {
    fs.writeFileSync(configPath, `${OPTIONS}keys:\n  F2: '{doit}'\n`, 'utf8');
    profile('server: GreaterMUD (local)\n');
    expect(editor.setAlias('vaelor', 'doit', 'l;{f2}').ok).toBe(false);
    expect(read('vaelor')['automation']).toBeUndefined();
    // Positive control: the same word without the call is written.
    expect(editor.setAlias('vaelor', 'doit', 'l').ok).toBe(true);
  });

  it('writes nothing for a word that would not load', () => {
    profile('server: GreaterMUD (local)\n');
    expect(editor.setAlias('vaelor', 'alias', 'x').ok).toBe(false);
    expect(editor.setAlias('vaelor', 'l', 'look').ok).toBe(false);
    expect(read('vaelor')['automation']).toBeUndefined();
    // Positive control: a word that loads is written.
    expect(editor.setAlias('vaelor', 'dg', 'dig grave').ok).toBe(true);
  });
});

describe('a character’s own keys (todo 134)', () => {
  it('writes them as a list and reads them back as its own', () => {
    editor.saveProfile('vaelor', draft({ keys: [{ name: 'F2', text: 'n\ns' }] }));
    expect(read('vaelor')['keys']).toEqual({ F2: ['n', 's'] });
    const entry = editor.snapshot().characters.find((one) => one.id === 'vaelor');
    expect(entry?.keys).toEqual([{ name: 'F2', text: 'n\ns' }]);
  });
});

describe('removing a character', () => {
  it('removes the file and keeps a copy of it', () => {
    editor.saveProfile('vaelor', draft());
    expect(editor.deleteProfile('vaelor')).toEqual({ ok: true });
    expect(fs.existsSync(home.profile('vaelor').file)).toBe(false);
    // A click that may have destroyed the only record of a password has to be
    // reversible.
    expect(fs.existsSync(`${home.profile('vaelor').file}.bak`)).toBe(true);
  });

  it('says so rather than throwing when it is already gone', () => {
    expect(editor.deleteProfile('nobody').ok).toBe(false);
  });
});

/*
 * These functions run with a password in scope and their errors reach the
 * terminal and the notice channel. Not one of them may interpolate a value from
 * the draft.
 */
describe('credentials in the messages', () => {
  it('never puts a password in an error', () => {
    const results = [
      editor.saveProfile('ghost', {
        ...draft(),
        server: { kind: 'saved', name: 'Nowhere' }
      }),
      editor.deleteProfile('missing'),
      editor.deleteServer('GreaterMUD (local)')
    ];
    for (const result of results) {
      if (result.ok) continue;
      expect(result.error).not.toContain('secret-value');
    }
  });

  // A YAML error quotes the line it failed on, and that can be the password's.
  it('says where a file will not parse without quoting the line', () => {
    const file = home.profile('vaelor').file;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(
      file,
      'server: GreaterMUD (local)\naccount:\n  username: me\n  password: @hunter2\n',
      'utf8'
    );
    const saved = editor.saveProfile('vaelor', draft({ changePassword: false }));
    const shown = editor.snapshot().characters.find((entry) => entry.id === 'vaelor');
    for (const error of [saved.ok ? null : saved.error, shown?.error]) {
      // Positive control: each refuses, and says where.
      expect(error).toContain('line 4');
      expect(error).not.toContain('hunter2');
    }
  });

  // `!hunter2` is a tag YAML only warns about; the stores refuse the file, so a save does too.
  it('refuses to edit a file YAML only warns about', () => {
    const file = home.profile('vaelor').file;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const text = 'server: GreaterMUD (local)\naccount:\n  username: me\n  password: !hunter2\n';
    fs.writeFileSync(file, text, 'utf8');
    const saved = editor.saveProfile('vaelor', draft({ changePassword: false }));
    expect(saved.ok ? null : saved.error).toContain('line 4');
    expect(fs.readFileSync(file, 'utf8')).toBe(text);
  });

  it('keeps an SSH key in a file of its own, tells the screen only that it is there, and takes it with the character', () => {
    const untouched = { login: 'key', username: 'bob', password: null } as const;
    editor.saveProfile('vaelor', draft({ ssh: { ...untouched, passphrase: 'open', key: 'PEM' } }));
    const file = sshKeyFile(home, 'vaelor');
    expect(fs.readFileSync(file, 'utf8')).toBe('PEM\n');
    expect(read('vaelor')['ssh']).toEqual({ login: 'key', username: 'bob', passphrase: 'open' });
    const shown = editor.snapshot().characters[0]!.ssh;
    expect(shown).toMatchObject({ login: 'key', hasKey: true, hasPassphrase: true });
    expect(JSON.stringify(shown)).not.toContain('open');

    // A save of something else leaves what nobody touched.
    editor.saveProfile('vaelor', draft({ ssh: { ...untouched, passphrase: null, key: null } }));
    expect(read('vaelor')['ssh']).toMatchObject({ passphrase: 'open' });
    expect(fs.existsSync(file)).toBe(true);

    editor.deleteProfile('vaelor');
    expect(fs.existsSync(file)).toBe(false);
  });

  it('writes the password to the character file and nowhere else', () => {
    editor.saveProfile('vaelor', draft());
    expect(read('vaelor')['account']).toEqual({ username: 'someone', password: 'secret-value' });
    // Not into the options file, which is shared and which somebody may well
    // paste into a bug report.
    expect(fs.readFileSync(configPath, 'utf8')).not.toContain('secret-value');
    // And not into the backup of it either, which is written on every server
    // edit and lives in the same directory.
    editor.saveServer(null, {
      name: 'Spare',
      host: 'gmud-tgs',
      port: 2500,
      encoding: 'cp437',
      ssh: null,
      login: [],
      loops: [],
      database: '',
      mobRules: [],
      hangPenalties: null,
      lootboxes: false,
      locate: 'rm',
      coins: {},
      fleeGoto: ''
    });
    for (const file of fs.readdirSync(dir)) {
      if (!fs.statSync(path.join(dir, file)).isFile()) continue;
      expect(fs.readFileSync(path.join(dir, file), 'utf8')).not.toContain('secret-value');
    }
  });
});

/*
 * The safety block is an ordinary overlay key, so it goes where it lives in the
 * options schema rather than being lifted to the top of the file the way
 * `server` and `account` are. The realm database is not here at all any more:
 * it is a property of the realm, on the realm's own file.
 */
describe('what a character plays against, and what keeps it alive', () => {
  /*
   * `automation.remotes` is the switch that makes a character answer another
   * player's `@` commands, and it is per character on purpose: a pair run
   * together answer each other, and the one being played by hand is left out.
   * So it has to reach that character's own file rather than only the options
   * file everybody inherits.
   */
  it('writes a character’s own answer to `@` commands', () => {
    editor.saveProfile(
      'vaelor',
      draft({
        remotes: {
          enabled: true,
          gangpath: false,
          autoJoin: false,
          gang: [],
          party: [],
          players: {},
          maxGets: DEFAULT_CONFIG.automation.remotes.maxGets,
          allowRelogAndPanic: false
        }
      })
    );
    const automation = read('vaelor')['automation'] as Record<string, unknown>;
    expect(automation['remotes']).toEqual({
      enabled: true,
      gangpath: false,
      autoJoin: false,
      gang: [],
      party: [],
      players: {},
      maxGets: DEFAULT_CONFIG.automation.remotes.maxGets,
      allowRelogAndPanic: false
    });
  });

  /*
   * What a character bends down for is its own (todo 03, 2026-09-12). The four
   * blocks were on the Global draft alone, so `resolveProfile` would have
   * overlaid a hand-written `automation.loot:` all along and no screen could
   * write one — reported as *"i do not see auto collect or discard cash on the
   * players ui"*.
   */
  it('writes a character’s own answer to what it picks up and what it sheds', () => {
    editor.saveProfile(
      'vaelor',
      draft({
        loot: {
          ...DEFAULT_CONFIG.automation.loot,
          coins: true,
          coinKinds: ['runic', 'platinum', 'gold', 'silver'],
          discardKinds: ['copper']
        },
        banking: { autoDeposit: true, depositThresholdCopper: 100_000, keepCopper: 500, bank: 0 }
      })
    );
    const automation = read('vaelor')['automation'] as Record<string, unknown>;
    expect(automation['loot']).toMatchObject({
      coins: true,
      coinKinds: ['runic', 'platinum', 'gold', 'silver'],
      discardKinds: ['copper']
    });
    expect(automation['banking']).toEqual({
      autoDeposit: true,
      depositThresholdCopper: 100_000,
      keepCopper: 500,
      // Whichever counter it stands at, which is what the draft said.
      bank: 0
    });
    // And the two that were not touched are still stated, like every other
    // block a character owns: creating takes the copy whole.
    expect(automation['drop']).toEqual({ ...DEFAULT_CONFIG.automation.drop });
    expect(automation['search']).toEqual({ ...DEFAULT_CONFIG.automation.search });
  });

  /*
   * And a character being *created* states it either way, like every other
   * block here: the copy is written whole so that a later change to Global
   * changes what the next character starts with rather than reaching back into
   * this one. That is the whole of "Global is just defaults".
   */
  it('states it on creation, copied whole from Global', () => {
    editor.saveProfile('vaelor', draft());
    const automation = read('vaelor')['automation'] as Record<string, unknown>;
    expect(automation['remotes']).toEqual({
      enabled: true,
      gangpath: false,
      autoJoin: false,
      gang: [],
      // Copied from Global, which is where the shipped party list lives.
      party: [...DEFAULT_CONFIG.automation.remotes.party],
      players: {},
      maxGets: DEFAULT_CONFIG.automation.remotes.maxGets,
      allowRelogAndPanic: false
    });
  });

  /*
   * Once stated, kept. Turning it back off has to write `false` rather than
   * deleting the key -- otherwise the inherited value comes straight back and
   * the switch cannot be switched off, which is the trap `saveProfile`'s own
   * comment describes.
   */
  it('keeps the key when it is turned back off', () => {
    editor.saveProfile(
      'vaelor',
      draft({
        remotes: {
          enabled: true,
          gangpath: false,
          autoJoin: false,
          gang: [],
          party: [],
          players: {},
          maxGets: DEFAULT_CONFIG.automation.remotes.maxGets,
          allowRelogAndPanic: false
        }
      })
    );
    editor.saveProfile(
      'vaelor',
      draft({
        remotes: {
          enabled: false,
          gangpath: false,
          autoJoin: false,
          gang: [],
          party: [],
          players: {},
          maxGets: DEFAULT_CONFIG.automation.remotes.maxGets,
          allowRelogAndPanic: false
        }
      })
    );
    const automation = read('vaelor')['automation'] as Record<string, unknown>;
    expect(automation['remotes']).toEqual({
      enabled: false,
      gangpath: false,
      autoJoin: false,
      gang: [],
      party: [],
      players: {},
      maxGets: DEFAULT_CONFIG.automation.remotes.maxGets,
      allowRelogAndPanic: false
    });
  });

  /*
   * The realm database is the realm's, and a character never states one — not
   * even an empty block. Two characters on one realm cannot be walking two
   * different maps, and the key used to be the same answer written out once
   * each with as many places to drift.
   */
  it('writes no realm database into a character at all', () => {
    editor.saveProfile('vaelor', draft());
    expect(read('vaelor')['world']).toBeUndefined();
  });

  /*
   * A character takes a copy of the defaults when it is made, and states it.
   *
   * The blocks used to be written only when they differed from the shipped
   * ones, which made a copy indistinguishable from inheritance — so a change
   * to the Global page reached back into every character already made. Stating
   * them is what "no longer needs those defaults" means.
   */
  it('states the safety block from the moment the character is created', () => {
    editor.saveProfile('vaelor', draft());
    const created = (read('vaelor')['automation'] as Record<string, Record<string, unknown>>)[
      'safety'
    ];
    expect(created?.['hangUp']).toMatchObject({ enabled: false });
    expect(created?.['retreat']).toMatchObject({ enabled: false });

    editor.saveProfile(
      'vaelor',
      draft({
        hangUp: {
          enabled: true,
          belowHealth: 0.2,
          penalties: true,
          onPlayerInRoom: false,
          whenNaked: true,
          nakedMargin: 0.1,
          afterRunSeconds: 3
        }
      })
    );
    const safety = (read('vaelor')['automation'] as Record<string, Record<string, unknown>>)[
      'safety'
    ];
    expect(safety?.['hangUp']).toEqual({
      enabled: true,
      belowHealth: 0.2,
      penalties: true,
      onPlayerInRoom: false,
      whenNaked: true,
      nakedMargin: 0.1,
      afterRunSeconds: 3
    });

    // Left to the realm: no key, so the realm's own answer reaches it (todo 01).
    editor.saveProfile(
      'vaelor',
      draft({
        hangUp: {
          enabled: true,
          belowHealth: 0.2,
          penalties: null,
          onPlayerInRoom: false,
          whenNaked: true,
          nakedMargin: 0.1,
          afterRunSeconds: 3
        }
      })
    );
    const again = (read('vaelor')['automation'] as Record<string, Record<string, unknown>>)[
      'safety'
    ];
    expect(again?.['hangUp']).toEqual({
      enabled: true,
      belowHealth: 0.2,
      onPlayerInRoom: false,
      whenNaked: true,
      nakedMargin: 0.1,
      afterRunSeconds: 3
    });
  });

  /*
   * The half that made the switch unswitchable.
   *
   * A disabled block used to be deleted, which put the character straight back
   * onto whatever it inherited — so a character whose defaults turned running
   * away on could not turn it off, and the form showed it off while the file
   * said on.
   */
  it('keeps saying no once it has said no', () => {
    editor.saveProfile(
      'vaelor',
      draft({
        retreat: {
          enabled: true,
          belowHealth: 0.4,
          belowMana: 0,
          whenOutnumbered: 3,
          strategy: 'step-back',
          safeHavenRoom: ''
        }
      })
    );
    editor.saveProfile(
      'vaelor',
      draft({
        retreat: {
          enabled: false,
          belowHealth: 0.4,
          belowMana: 0,
          whenOutnumbered: 3,
          strategy: 'step-back',
          safeHavenRoom: ''
        }
      })
    );
    const safety = (read('vaelor')['automation'] as Record<string, Record<string, unknown>>)[
      'safety'
    ];
    expect(safety?.['retreat']).toMatchObject({ enabled: false });
  });

  /* The rules a character already has must survive its safety block changing. */
  it('leaves the character’s own automation rules alone', () => {
    const file = home.profile('vaelor').file;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(
      file,
      `server: GreaterMUD (local)\nautomation:\n  rules:\n    - when: 'hp < 0.3'\n      do: s\n`,
      'utf8'
    );
    editor.saveProfile(
      'vaelor',
      draft({
        hangUp: {
          enabled: true,
          belowHealth: 0.2,
          penalties: null,
          onPlayerInRoom: false,
          whenNaked: true,
          nakedMargin: 0.1,
          afterRunSeconds: 3
        }
      })
    );
    const automation = read('vaelor')['automation'] as Record<string, unknown>;
    expect(automation['rules']).toEqual([{ when: 'hp < 0.3', do: 's' }]);
    expect(automation['safety']).toBeDefined();
  });

  /*
   * A form populated from the character's own file alone would show `false` for
   * a setting switched on globally — which is the opposite of what a profile
   * being an overlay means.
   */
  it('reports the settings a character inherits, not only the ones it states', () => {
    fs.writeFileSync(
      configPath,
      `${OPTIONS}\nautomation:\n  safety:\n    hangUp:\n      enabled: true\n`,
      'utf8'
    );
    // Written by hand rather than saved, because saving copies the defaults
    // into the character's own file — which is the point of a copy at
    // creation, and would make this assertion prove nothing.
    const file = home.profile('vaelor').file;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, 'server: GreaterMUD (local)\n', 'utf8');
    const found = editor.snapshot().characters.find((entry) => entry.id === 'vaelor');
    expect(found?.hangUp.enabled).toBe(true);
  });
});

describe('a character theme', () => {
  it('writes ui.theme, clears one the form showed, and leaves one it could not', () => {
    const file = home.profile('vaelor').file;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `server: GreaterMUD (local)\n`, 'utf8');
    expect(editor.saveProfile('vaelor', draft({ theme: 'nord' }))).toEqual({ ok: true });
    expect((read('vaelor')['ui'] as Record<string, unknown>)['theme']).toBe('nord');
    expect(editor.saveProfile('vaelor', draft({ theme: '' }))).toEqual({ ok: true });
    expect(read('vaelor')['ui']).toBeUndefined();
    fs.writeFileSync(file, `server: GreaterMUD (local)\nui:\n  theme: slate\n`, 'utf8');
    expect(editor.saveProfile('vaelor', draft({ theme: '' }))).toEqual({ ok: true });
    expect((read('vaelor')['ui'] as Record<string, unknown>)['theme']).toBe('slate');
  });
});

/* A character's own locate word over its realm's (todo 811), seeded and saved as its own. */
describe('a character\u2019s own locate word', () => {
  it('writes `locate`, clears one the form showed, and leaves one it could not', () => {
    const file = home.profile('vaelor').file;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `server: GreaterMUD (local)\n`, 'utf8');
    const own = () => editor.snapshot().characters.find((entry) => entry.id === 'vaelor')?.locate;
    expect(own()).toBeNull();
    expect(editor.saveProfile('vaelor', draft({ locate: 'none' }))).toEqual({ ok: true });
    expect(read('vaelor')['locate']).toBe('none');
    expect(own()).toBe('none');
    expect(editor.saveProfile('vaelor', draft({ locate: null }))).toEqual({ ok: true });
    expect(read('vaelor')).not.toHaveProperty('locate');
    fs.writeFileSync(file, `server: GreaterMUD (local)\nlocate: sys-status\n`, 'utf8');
    expect(editor.saveProfile('vaelor', draft({ locate: null }))).toEqual({ ok: true });
    expect(read('vaelor')['locate']).toBe('sys-status');
  });
});

/* A character's own teleport over its realm's (todo 813), seeded and saved as its own. */
describe('a character\u2019s own teleport command', () => {
  it('writes `command` only when stated, and never seeds the realm\u2019s as its own', () => {
    const realm = home.server('greatermud-local').file;
    fs.mkdirSync(path.dirname(realm), { recursive: true });
    fs.writeFileSync(
      realm,
      'name: GreaterMUD (local)\nhost: gmud-tgs\nport: 2427\nfleeGoto: sys go 1 297\n',
      'utf8'
    );
    const file = home.profile('vaelor').file;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `server: GreaterMUD (local)\n`, 'utf8');
    const own = () => editor.snapshot().characters.find((entry) => entry.id === 'vaelor')?.fleeGoto;
    // The realm states one, and the form's field is still this character's own: empty.
    expect(own()?.command).toBe('');
    const safety = () =>
      (read('vaelor')['automation'] as Record<string, Record<string, unknown>>)['safety'];

    const stated = {
      enabled: true,
      belowHealth: 0.1,
      command: 'sys goto silvermere',
      resume: true,
      inParty: true
    };
    expect(editor.saveProfile('vaelor', draft({ fleeGoto: stated }))).toEqual({ ok: true });
    // The resume and party switches equal the inherited ones, so no key is written for them.
    expect(safety()?.['fleeGoto']).toEqual({
      enabled: true,
      belowHealth: 0.1,
      command: 'sys goto silvermere'
    });
    expect(own()?.command).toBe('sys goto silvermere');

    expect(editor.saveProfile('vaelor', draft({ fleeGoto: { ...stated, command: '' } }))).toEqual({
      ok: true
    });
    expect(safety()?.['fleeGoto']).toEqual({ enabled: true, belowHealth: 0.1 });
    expect(own()?.command).toBe('');
  });
});

describe('a character named by the window', () => {
  /*
   * The id crosses IPC from a window or a browser tab. One that climbs out of
   * `profiles/` must not reach a `profile.yaml` somewhere else on the disk.
   */
  it('is refused when it climbs out of the characters directory, and nothing is written', () => {
    const outside = path.join(dir, 'outside');
    fs.mkdirSync(outside, { recursive: true });
    const decoy = path.join(outside, 'profile.yaml');
    fs.writeFileSync(decoy, 'name: Decoy\n', 'utf8');
    const climbing = path.relative(profilesDir, outside);
    expect(climbing.startsWith('..')).toBe(true);
    const grant = {
      allow: ['health' as const],
      deny: [],
      allowAll: false,
      autoInvite: false,
      ...NO_PEER_GRANT
    };
    expect(editor.setRemoteGrant(climbing, 'Soul', grant).ok).toBe(false);
    expect(editor.setGangRemotes(climbing, []).ok).toBe(false);
    expect(editor.setRemoteGangpath(climbing, true).ok).toBe(false);
    const loop: Loop = {
      name: 'Climb',
      stops: [{ room: 'Sewer Tunnel 1/606' }, { room: 'Sewer Tunnel 1/604' }]
    };
    expect(editor.addLoop('profile', climbing, loop).ok).toBe(false);
    expect(fs.readFileSync(decoy, 'utf8')).toBe('name: Decoy\n');
    expect(fs.existsSync(path.join(outside, 'loops'))).toBe(false);
  });
});

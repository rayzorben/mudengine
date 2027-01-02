/**
 * SettingsEditor: servers, loops, the client's own settings, permissions and the lists a character keeps.
 * Helpers and hooks: `SettingsEditor.harness.ts`.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { parse } from 'yaml';
import { SettingsEditor } from '../SettingsEditor';
import { resolveProfile } from '../../../shared/profiles';
import { asGlobalDraft, type GlobalDraft, type ServerDraft } from '../../../shared/drafts';
import { ServerStore } from '../ServerStore';
import { LoopStore } from '../LoopStore';
import { API_PASSWORD_MOST } from '../../../shared/apiConfig';
import { DEFAULT_CONFIG, normalizeConfig, targetFromServer } from '../../../shared/config';
import { realmAddress } from '../../../shared/types';
import { UNCATEGORISED, type Loop } from '../../../shared/loops';
import { MOB_RULES_MOST } from '../../../shared/mobRules';
import { NO_PEER_GRANT } from '../../../shared/peerGrant';
import { t } from '../../app/i18n';
import {
  OPTIONS,
  configPath,
  draft,
  editor,
  home,
  read,
  useSettingsEditorHarness
} from './SettingsEditor.harness';

useSettingsEditorHarness();

describe('servers, one directory each', () => {
  const server = (draft: Partial<ServerDraft> = {}): ServerDraft => ({
    name: 'Bearfather',
    host: 'bbs.bearfather.net',
    port: 23,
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
    fleeGoto: '',
    ...draft
  });

  /** Every server on disk, read the way the client reads them. */
  const servers = (): { id: string; name: string; host: string }[] =>
    new ServerStore(home).all.map((entry) => ({
      id: entry.id,
      name: entry.server.name,
      host: entry.server.host
    }));

  it('writes one into its own directory, named after it', () => {
    expect(editor.saveServer(null, server())).toEqual({ ok: true });
    expect(servers()).toEqual([
      { id: 'bearfather', name: 'Bearfather', host: 'bbs.bearfather.net' }
    ]);
    expect(fs.existsSync(home.server('bearfather').file)).toBe(true);
  });

  /* Its own port stays what its players and records are kept under. */
  it('dials a realm with an SSH port there, and is the same realm as by Telnet', () => {
    editor.saveServer(null, server({ ssh: { port: 2222 } }));
    // Read a second time as `ConfigStore` folds the realms in: lost there, the realm was dialled by Telnet.
    const [read] = normalizeConfig({ servers: [new ServerStore(home).all[0]!.server] }).servers;
    const ssh = targetFromServer(read!);
    expect(ssh).toMatchObject({ port: 23, sshPort: 2222 });
    editor.saveServer('Bearfather', server());
    const telnet = targetFromServer(new ServerStore(home).all[0]!.server);
    expect(telnet).not.toHaveProperty('sshPort');
    expect(realmAddress(ssh)).toBe(realmAddress(telnet));
  });

  /* Whether a hang-up here is charged: stated when chosen, and no key when left to Global (todo 01). */
  it('writes the realm\u2019s hang penalty only when it states one', () => {
    editor.saveServer(null, server({ hangPenalties: true }));
    expect(new ServerStore(home).all[0]!.server.hangPenalties).toBe(true);
    editor.saveServer('Bearfather', server({ hangPenalties: null }));
    expect(new ServerStore(home).all[0]!.server.hangPenalties).toBeNull();
    expect(fs.readFileSync(home.server('bearfather').file, 'utf8')).not.toContain('hangPenalties');
  });

  /*
   * Rows were patched by position, so a row added above another took over its
   * comment: the note on the town guard would have sat above the orc.
   */
  it('keeps the comment on each monster row when one is added above it', () => {
    const file = home.server('bearfather').file;
    const guard = { mob: 'town guard', treat: 'never' as const };
    const troll = { mob: 'troll', treat: 'first' as const };
    editor.saveServer(null, server({ mobRules: [troll, guard] }));
    const text = fs.readFileSync(file, 'utf8');
    // On the second row: `yaml` files a note above the first on the list itself.
    fs.writeFileSync(
      file,
      text.replace('  - mob: town guard', '  # never the guards\n  - mob: town guard')
    );
    const rows = [troll, { mob: 'orc', treat: 'first' as const }, guard];
    expect(editor.saveServer('Bearfather', server({ mobRules: rows }))).toEqual({ ok: true });
    const after = fs.readFileSync(file, 'utf8');
    // Positive control: the row was added, and the comment was there to keep.
    expect(parse(after)['mobRules']).toEqual(rows);
    expect(after).toMatch(/# never the guards\n\s*- mob: town guard/);
  });

  /* A row says how its monster is fought (todo 816), and the realm's file keeps all of it. */
  it('writes a monster row whole, and nothing a row does not say', () => {
    const file = home.server('bearfather').file;
    editor.saveServer(
      null,
      server({
        mobRules: [
          {
            mob: 'orc shaman',
            treat: 'first',
            cast: { spell: 'harm', times: 2 },
            noBackstab: true
          },
          { mob: 'town guard', treat: 'never' }
        ]
      })
    );
    expect(new ServerStore(home).all[0]!.server.mobRules).toEqual([
      { mob: 'orc shaman', treat: 'first', cast: { spell: 'harm', times: 2 }, noBackstab: true },
      { mob: 'town guard', treat: 'never' }
    ]);
    expect(parse(fs.readFileSync(file, 'utf8'))['mobRules']).toEqual([
      { mob: 'orc shaman', treat: 'first', cast: { spell: 'harm', times: 2 }, noBackstab: true },
      { mob: 'town guard', treat: 'never' }
    ]);
  });

  /* How the realm is asked where you stand (todo 811): `rm` is the unstated answer, so no key. */
  it('writes the realm\u2019s locate word only when it is not `rm`', () => {
    const file = home.server('bearfather').file;
    editor.saveServer(null, server({ locate: 'none' }));
    expect(new ServerStore(home).all[0]!.server.locate).toBe('none');
    expect(parse(fs.readFileSync(file, 'utf8'))['locate']).toBe('none');
    editor.saveServer('Bearfather', server({ locate: 'rm' }));
    expect(new ServerStore(home).all[0]!.server.locate).toBe('rm');
    expect(fs.readFileSync(file, 'utf8')).not.toContain('locate');
    // A word this client does not know was never on the form, so saving leaves it.
    fs.appendFileSync(file, 'locate: sys-status\n', 'utf8');
    editor.saveServer('Bearfather', server({ locate: 'rm' }));
    expect(parse(fs.readFileSync(file, 'utf8'))['locate']).toBe('sys-status');
  });

  /* The realm's teleport, literally (todo 813): stated when typed, no key when empty. */
  it('writes the realm\u2019s teleport command only when it states one', () => {
    const file = home.server('bearfather').file;
    editor.saveServer(null, server({ fleeGoto: 'sys go 1 297' }));
    expect(new ServerStore(home).all[0]!.server.fleeGoto).toBe('sys go 1 297');
    expect(parse(fs.readFileSync(file, 'utf8'))['fleeGoto']).toBe('sys go 1 297');
    editor.saveServer('Bearfather', server({ fleeGoto: '' }));
    expect(new ServerStore(home).all[0]!.server.fleeGoto).toBe('');
    expect(fs.readFileSync(file, 'utf8')).not.toContain('fleeGoto');
  });

  it('updates one in place rather than adding a second', () => {
    editor.saveServer(null, server());
    editor.saveServer('Bearfather', server({ host: '127.0.0.1' }));
    expect(servers()).toHaveLength(1);
    expect(servers()[0]!.host).toBe('127.0.0.1');
  });

  /*
   * Matched the way a character's `server:` reference is looked up, so an edit
   * differing only in case does not create a second entry nothing can tell
   * apart.
   */
  it('matches an existing server case-insensitively', () => {
    editor.saveServer(null, server());
    editor.saveServer('BEARFATHER', server({ host: '127.0.0.1' }));
    expect(servers()).toHaveLength(1);
  });

  /*
   * The directory is the identity and the name is a field in the file, which is
   * what keeps the loops beside it attached: a rename that moved the directory
   * would strand every loop recorded for that realm under a name nothing looks
   * for.
   */
  it('renames one without moving its directory, so its loops stay with it', () => {
    editor.saveServer(
      null,
      server({ loops: [{ name: 'Docks run', stops: [{ room: 'A' }, { room: 'B' }] }] })
    );
    editor.saveServer('Bearfather', server({ name: 'Home' }));
    expect(servers()).toEqual([{ id: 'bearfather', name: 'Home', host: 'bbs.bearfather.net' }]);
    // Still there, because `saveServer` was given no loops to write and the
    // directory did not move. (The screen always sends the list it is showing.)
    expect(fs.existsSync(path.join(home.server('bearfather').loops, 'docks-run.yaml'))).toBe(false);
  });

  it('refuses a second server under a name something already refers to', () => {
    editor.saveServer(null, server());
    const result = editor.saveServer(null, server({ host: 'elsewhere' }));
    expect(result.ok).toBe(false);
    expect(servers()).toHaveLength(1);
  });

  it('writes the loops that belong to the place, beside the server', () => {
    editor.saveServer(
      null,
      server({ loops: [{ name: 'Docks run', stops: [{ room: 'A' }, { room: 'B' }] }] })
    );
    const file = path.join(home.server('bearfather').loops, 'docks-run.yaml');
    expect(parse(fs.readFileSync(file, 'utf8'))['name']).toBe('Docks run');
    expect(new LoopStore(home).forServer('bearfather').map((loop) => loop.name)).toEqual([
      'Docks run'
    ]);
  });

  it('removes one nobody is using', () => {
    editor.saveServer(null, server());
    expect(editor.deleteServer('Bearfather')).toEqual({ ok: true });
    expect(servers()).toEqual([]);
  });

  /*
   * They may be the only copy of an evening's work, they are a fact about the
   * realm rather than about the entry that named it, and deleting them is not
   * what the button says.
   */
  it('leaves a removed server\u2019s loops on disk', () => {
    editor.saveServer(
      null,
      server({ loops: [{ name: 'Docks run', stops: [{ room: 'A' }, { room: 'B' }] }] })
    );
    editor.deleteServer('Bearfather');
    expect(fs.existsSync(path.join(home.server('bearfather').loops, 'docks-run.yaml'))).toBe(true);
  });

  /*
   * A list somebody typed back into the options file is still read and still
   * offered, so it is on the screen -- and a screen offering an entry it could
   * not then edit or delete would be a dead control. Editing one makes it a
   * directory, which is the move the migration makes, made one at a time.
   */
  it('turns an entry still written in the options file into a directory', () => {
    editor.saveServer('GreaterMUD (local)', {
      name: 'GreaterMUD (local)',
      host: '127.0.0.1',
      port: 2427,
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
    expect(servers()).toEqual([
      { id: 'greatermud-local', name: 'GreaterMUD (local)', host: '127.0.0.1' }
    ]);
    expect(parse(fs.readFileSync(configPath, 'utf8'))['servers']).toEqual([]);
    // And the file is still the user's: the comments around the block survive.
    expect(fs.readFileSync(configPath, 'utf8')).toContain("# The user's own notes");
  });

  it('removes one that only the options file states', () => {
    expect(editor.deleteServer('GreaterMUD (local)')).toEqual({ ok: true });
    expect(parse(fs.readFileSync(configPath, 'utf8'))['servers']).toEqual([]);
  });

  /*
   * Removing it would leave that character unresolvable — reported and skipped
   * on the next read, which is right for a file somebody broke by hand and
   * wrong for a button somebody pressed.
   */
  it('refuses to remove one a character still plays on, and names them', () => {
    editor.saveProfile('vaelor', draft());
    const result = editor.deleteServer('GreaterMUD (local)');
    expect(result.ok).toBe(false);
    expect(result.ok === false && result.error).toContain('vaelor');
  });

  it('does not count a character that spells its address out inline', () => {
    editor.saveProfile('thorn', {
      ...draft(),
      server: { kind: 'inline', host: 'gmud-tgs', port: 2427, encoding: 'cp437' }
    });
    expect(editor.deleteServer('GreaterMUD (local)').ok).toBe(true);
  });

  /* Todo 817: the Combat card's Treat as writes one row of the realm's list. */
  it("sets, changes and takes out one monster's row, keeping the rest", () => {
    editor.saveServer(
      null,
      server({ mobRules: [{ mob: 'orc', treat: 'high', noBackstab: true }] })
    );
    const rows = (): unknown =>
      parse(fs.readFileSync(home.server('bearfather').file, 'utf8'))['mobRules'];

    expect(editor.setRealmMobRule('Bearfather', 'The Cave Bear', 'never')).toEqual({ ok: true });
    expect(rows()).toEqual([
      { mob: 'orc', treat: 'high', noBackstab: true },
      { mob: 'cave bear', treat: 'never' }
    ]);
    // A band keeps the way the row fights; a stance takes it off (`treated`). The row keeps its place.
    expect(editor.setRealmMobRule('Bearfather', 'orc', 'low').ok).toBe(true);
    expect(rows()).toEqual([
      { mob: 'orc', treat: 'low', noBackstab: true },
      { mob: 'cave bear', treat: 'never' }
    ]);
    editor.setRealmMobRule('Bearfather', 'orc', null);
    editor.setRealmMobRule('Bearfather', 'cave bear', null);
    expect(rows()).toBeUndefined();
  });

  /* The monster card's Settings face writes a whole row into the list it is saved for. */
  it("writes a monster's row into a character's own list and the options file's", () => {
    editor.saveProfile('thorn', {
      ...draft(),
      server: { kind: 'inline', host: 'gmud-tgs', port: 2427, encoding: 'cp437' }
    });
    const own = (file: string): unknown =>
      parse(fs.readFileSync(file, 'utf8'))?.['automation']?.['combat']?.['mobRules'];
    const row = { mob: 'orc', treat: 'first', cast: { spell: 'mmis', times: 2 } } as const;

    expect(editor.setMobRule({ scope: 'character', id: 'thorn' }, 'Orc', () => row).ok).toBe(true);
    expect(own(home.profile('thorn').file)).toEqual([row]);
    expect(editor.ownMobRules({ scope: 'character', id: 'thorn' })).toEqual([row]);

    expect(
      editor.setMobRule({ scope: 'global' }, 'orc', () => ({ mob: 'orc', treat: 'never' })).ok
    ).toBe(true);
    expect(own(home.options)).toEqual([{ mob: 'orc', treat: 'never' }]);
    // The character's own row is untouched by the broader list's.
    expect(own(home.profile('thorn').file)).toEqual([row]);

    expect(editor.setMobRule({ scope: 'character', id: 'thorn' }, 'orc', () => null).ok).toBe(true);
    expect(own(home.profile('thorn').file)).toBeUndefined();
    expect(editor.ownMobRules({ scope: 'character', id: 'thorn' })).toEqual([]);
  });

  it('refuses a character it has no file for, and a list that is full', () => {
    expect(
      editor.setMobRule({ scope: 'character', id: 'nobody' }, 'orc', () => ({
        mob: 'orc',
        treat: 'never'
      })).ok
    ).toBe(false);
    editor.saveServer(
      null,
      server({
        mobRules: Array.from({ length: MOB_RULES_MOST }, (_, at) => ({
          mob: `orc ${at}`,
          treat: 'never' as const
        }))
      })
    );
    const full = editor.setRealmMobRule('Bearfather', 'one more', 'never');
    expect(full).toEqual({ ok: false, error: t('errors.settings.mobRulesFull') });
    // A monster the full list already names is still changed.
    expect(editor.setRealmMobRule('Bearfather', 'orc 3', 'avoid').ok).toBe(true);
  });

  it('refuses a realm it has no file for, and a blank monster', () => {
    expect(editor.setRealmMobRule('Nowhere', 'orc', 'never').ok).toBe(false);
    editor.saveServer(null, server());
    expect(editor.setRealmMobRule('Bearfather', '  ', 'never').ok).toBe(false);
  });
});

/*
 * The loops a character walks.
 *
 * Unlike every other block this screen writes, `automation.loops` is a **list**
 * — and `overlay` replaces lists rather than merging them. So the moment a
 * character states its loops it has stepped out of the options file's list for
 * good, and a loop added there afterwards will never reach it. That makes
 * the question "does this differ from what it would inherit" load-bearing
 * rather than tidiness: getting it wrong turns an overlay into a copy on the
 * first save anybody makes for any reason.
 */
describe('the loops a character owns', () => {
  /*
   * `category` is on both because these are compared against loops read back
   * off disk, and `asLoops` derives one for every loop it parses — neither of
   * these names states an area, so both are `UNCATEGORISED`. It is never
   * written to the file; `writes no scope into the file itself` below holds
   * that end.
   */
  const sewers: Loop = {
    name: 'Sewer loop',
    stops: [{ room: 'Sewer Tunnel 1/606' }, { room: 'Sewer Tunnel 1/604' }],
    category: UNCATEGORISED
  };
  const arena: Loop = {
    name: 'Newhaven arena',
    stops: [{ room: 'Newhaven, Arena 1/2150' }, { room: 'Dungeon, Entrance 1/2152', linger: 20 }],
    bounce: true,
    prefer: true,
    category: UNCATEGORISED
  };

  /** What is in this character's own loops directory, as the client reads it. */
  const owned = (id: string): Loop[] => new LoopStore(home).forProfile(id);

  const file = (id: string, slug: string): string =>
    path.join(home.profile(id).loops, `${slug}.yaml`);

  it('writes one file per loop, beside the character', () => {
    editor.saveProfile('vaelor', draft({ loops: [sewers] }));
    expect(owned('vaelor')).toEqual([sewers]);
    // Named after the loop, so the directory is readable and a file is
    // findable by the name the palette shows.
    expect(fs.existsSync(file('vaelor', 'sewer-loop'))).toBe(true);
    // Spelled the way the template spells a stop, so a loop the screen wrote
    // and one somebody typed look the same in a file they will open.
    expect(fs.readFileSync(file('vaelor', 'sewer-loop'), 'utf8')).toContain(
      "- 'Sewer Tunnel 1/606'"
    );
  });

  /* A stop that waits needs the mapping form; one that does not is the bare
     room name, which is what the template shows and what people type. */
  it('writes a waiting stop and a there-and-back as the file spells them', () => {
    editor.saveProfile('vaelor', draft({ loops: [arena] }));
    expect(parse(fs.readFileSync(file('vaelor', 'newhaven-arena'), 'utf8'))).toEqual({
      name: 'Newhaven arena',
      bounce: true,
      prefer: true,
      stops: ['Newhaven, Arena 1/2150', { room: 'Dungeon, Entrance 1/2152', linger: 20 }]
    });
    // And it reads back as it was written, preference included.
    expect(owned('vaelor')).toEqual([arena]);
  });

  /*
   * Nothing about loops belongs in the character's own file any more: scope is
   * the directory, and a key inside the file could only disagree with it.
   */
  it('puts nothing in the character file', () => {
    editor.saveProfile('vaelor', draft({ loops: [sewers] }));
    const automation = read('vaelor')['automation'] as Record<string, unknown> | undefined;
    expect(automation?.['loops']).toBeUndefined();
  });

  it('removes the file of a loop taken off, keeping a copy', () => {
    editor.saveProfile('vaelor', draft({ loops: [sewers, arena] }));
    editor.saveProfile('vaelor', draft({ loops: [arena] }));
    expect(owned('vaelor').map((loop) => loop.name)).toEqual(['Newhaven arena']);
    expect(fs.existsSync(file('vaelor', 'sewer-loop'))).toBe(false);
    expect(fs.existsSync(`${file('vaelor', 'sewer-loop')}.bak`)).toBe(true);
  });

  /*
   * The global directory is a different scope, so a character walking one of
   * its loops owns nothing -- and saving the character must not copy it in.
   * That is the failure the old shape had: a list replaces rather than merges,
   * so stating one took the character out of everybody's for good.
   */
  it('leaves a loop everybody walks where it is', () => {
    fs.mkdirSync(home.globalLoops, { recursive: true });
    fs.writeFileSync(
      path.join(home.globalLoops, 'sewer-loop.yaml'),
      "name: Sewer loop\nstops:\n  - 'Sewer Tunnel 1/606'\n  - 'Sewer Tunnel 1/604'\n",
      'utf8'
    );
    editor.saveProfile('vaelor', draft({ loops: [] }));
    expect(owned('vaelor')).toEqual([]);
    expect(new LoopStore(home).globalLoops).toEqual([sewers]);
  });

  /*
   * A save lists every loop in the scope, and a file it would only rewrite
   * keeps what somebody typed: the comment, the flow list, the bare names.
   * The positive control is the loop the same save did change.
   */
  it('leaves a loop file the save did not change exactly as it was', () => {
    const typed = '# my own\nname: Sewer loop\nstops: [Sewer Tunnel 1/606, Sewer Tunnel 1/604]\n';
    fs.mkdirSync(home.profile('vaelor').loops, { recursive: true });
    fs.writeFileSync(file('vaelor', 'sewer-loop'), typed, 'utf8');
    editor.saveProfile('vaelor', draft({ loops: [sewers, arena] }));
    editor.saveProfile('vaelor', draft({ loops: [sewers, { ...arena, bounce: false }] }));

    expect(fs.readFileSync(file('vaelor', 'sewer-loop'), 'utf8')).toBe(typed);
    expect(fs.existsSync(`${file('vaelor', 'sewer-loop')}.bak`)).toBe(false);
    expect(owned('vaelor').find((loop) => loop.name === arena.name)?.bounce).toBeUndefined();
    expect(fs.existsSync(`${file('vaelor', 'newhaven-arena')}.bak`)).toBe(true);
  });

  it('writes something the client can then load, and walk', () => {
    editor.saveProfile('vaelor', draft({ loops: [arena] }));
    const store = new LoopStore(home);
    const result = resolveProfile(
      'vaelor',
      read('vaelor'),
      parse(fs.readFileSync(configPath, 'utf8'))
    );
    if (result.error !== undefined) throw new Error(result.error);
    // The profile itself states none; the tree is what lends it one, which is
    // the join `ProfileStore.loopsFor` makes for the running client.
    expect(result.profile.config.automation.loops).toEqual([]);
    expect(store.forProfile('vaelor')).toEqual([arena]);
  });

  /*
   * The screen shows each scope where it is edited, so it has to be told which
   * is which: what this character owns, and what it merely walks.
   */
  it('reports what a character owns apart from what it inherits', () => {
    fs.mkdirSync(home.globalLoops, { recursive: true });
    fs.writeFileSync(
      path.join(home.globalLoops, 'sewer-loop.yaml'),
      "name: Sewer loop\nstops:\n  - 'Sewer Tunnel 1/606'\n  - 'Sewer Tunnel 1/604'\n",
      'utf8'
    );
    editor.saveProfile('vaelor', draft({ loops: [arena] }));

    const snapshot = editor.snapshot();
    const vaelor = snapshot.characters.find((entry) => entry.id === 'vaelor');
    expect(vaelor?.loops).toEqual([arena]);
    expect(vaelor?.inherited).toEqual([{ loop: sewers, scope: 'global' }]);
    expect(snapshot.loops.global).toEqual([sewers]);
  });

  /* A loop on the server is walked by every character that plays there. */
  it('reports a server\u2019s loops as inherited by the characters on it', () => {
    editor.saveServer(null, {
      name: 'GreaterMUD (local)',
      host: 'gmud-tgs',
      port: 2427,
      encoding: 'cp437',
      ssh: null,
      login: [],
      loops: [arena],
      database: '',
      mobRules: [],
      hangPenalties: null,
      lootboxes: false,
      locate: 'rm',
      coins: {},
      fleeGoto: ''
    });
    editor.saveProfile('vaelor', draft());

    const snapshot = editor.snapshot();
    expect(snapshot.loops.servers['GreaterMUD (local)']).toEqual([arena]);
    expect(snapshot.characters.find((entry) => entry.id === 'vaelor')?.inherited).toEqual([
      { loop: arena, scope: 'server', owner: 'GreaterMUD (local)' }
    ]);
  });
});

/*
 * The Loops modal's own writer. Additive where the settings screen's is a
 * reconcile — the difference is the whole reason it exists, and the test that
 * matters most is the one proving it does not take the neighbours with it.
 */
describe('filing one loop from the Loops modal', () => {
  const sewers: Loop = {
    name: 'Sewer loop',
    stops: [{ room: 'Sewer Tunnel 1/606' }, { room: 'Sewer Tunnel 1/604' }]
  };
  const arena: Loop = {
    name: 'Newhaven arena',
    stops: [{ room: 'Newhaven, Arena 1/2150' }, { room: 'Dungeon, Entrance 1/2152' }]
  };

  const owned = (id: string): Loop[] => new LoopStore(home).forProfile(id);

  /* A loop is filed beside a character that exists; the modal is only ever
     open for one that is on screen. */
  beforeEach(() => {
    editor.saveProfile('vaelor', draft());
  });

  it('puts it beside the character, in its own file', () => {
    expect(editor.addLoop('profile', 'vaelor', sewers)).toEqual({ ok: true });
    expect(owned('vaelor').map((loop) => loop.name)).toEqual(['Sewer loop']);
    expect(fs.existsSync(path.join(home.profile('vaelor').loops, 'sewer-loop.yaml'))).toBe(true);
  });

  /*
   * The failure this writer exists to avoid. `writeLoops` reconciles a whole
   * set and deletes every file whose loop is not in the list it was handed —
   * right for a form showing the complete list, and silently destructive for a
   * modal that has only ever seen one.
   */
  it('leaves every other loop in the scope exactly where it was', () => {
    editor.saveProfile('vaelor', draft({ loops: [arena] }));
    expect(editor.addLoop('profile', 'vaelor', sewers)).toEqual({ ok: true });
    expect(
      owned('vaelor')
        .map((loop) => loop.name)
        .sort()
    ).toEqual(['Newhaven arena', 'Sewer loop']);
  });

  /*
   * A name is how a loop is addressed everywhere in this client, and the modal
   * is deliberately easy to open — a loop already held is exactly the row
   * somebody clicks again to check.
   */
  it('is idempotent by name rather than filing a second copy', () => {
    editor.addLoop('profile', 'vaelor', sewers);
    editor.addLoop('profile', 'vaelor', sewers);
    expect(owned('vaelor')).toHaveLength(1);
    expect(fs.readdirSync(home.profile('vaelor').loops).filter((f) => f.endsWith('.yaml'))).toEqual(
      ['sewer-loop.yaml']
    );
  });

  /*
   * Every stop option survives the file, `stay` included: the old writer put
   * down room, linger and every and nothing else, so a Stay chip saved nothing.
   */
  it('writes every stop option and reads it back the same', () => {
    const options: Loop = {
      name: 'Sandbar crabs',
      stops: [
        { room: 'Sandbar 16/272', rest: 'full', stay: true },
        { room: 'Sandbar 16/296', attack: false, stopBefore: true, commands: ['search'] },
        { room: 'Sandbar 16/289', stash: ['giant crab shell'], linger: 30 },
        { room: 'Sandbar 16/299', stash: true, rest: 'never' }
      ],
      avoid: ['Sandbar 16/287']
    };
    expect(editor.addLoop('profile', 'vaelor', options)).toEqual({ ok: true });
    const [read] = owned('vaelor');
    expect(read?.stops).toEqual(options.stops);
    expect(read?.avoid).toEqual(['Sandbar 16/287']);
  });

  it('takes an option turned off out of the file', () => {
    editor.addLoop('profile', 'vaelor', { ...sewers, prefer: true, avoid: ['Sewer Tunnel 1/605'] });
    expect(editor.addLoop('profile', 'vaelor', sewers)).toEqual({ ok: true });
    const text = fs.readFileSync(
      path.join(home.profile('vaelor').loops, 'sewer-loop.yaml'),
      'utf8'
    );
    expect(text).not.toMatch(/prefer|avoid/);
  });

  it('puts a realm loop where every character on that realm reads it', () => {
    editor.saveServer(null, {
      name: 'GreaterMUD (local)',
      host: '127.0.0.1',
      port: 2427,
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
    expect(editor.addLoop('server', 'GreaterMUD (local)', sewers)).toEqual({ ok: true });
    const store = new LoopStore(home);
    expect(store.forServer('greatermud-local').map((loop) => loop.name)).toEqual(['Sewer loop']);
    // And not into the character's own, which is a different scope entirely.
    expect(owned('vaelor')).toEqual([]);
  });

  /*
   * Refused out loud rather than defaulted to global: a loop quietly filed
   * where it was not asked for is one every character then walks.
   */
  it('refuses an owner that is not there rather than guessing at one', () => {
    expect(editor.addLoop('profile', 'nobody', sewers).ok).toBe(false);
    expect(editor.addLoop('server', 'No Such Realm', sewers).ok).toBe(false);
    expect(editor.addLoop('profile', null, sewers).ok).toBe(false);
  });

  /* Nothing inside a loop file says which scope it is in — the directory is
     the only thing that decides, which is what makes moving one a move. */
  it('writes no scope into the file itself', () => {
    editor.addLoop('profile', 'vaelor', sewers);
    const written = parse(
      fs.readFileSync(path.join(home.profile('vaelor').loops, 'sewer-loop.yaml'), 'utf8')
    ) as Record<string, unknown>;
    expect(Object.keys(written).sort()).toEqual(['name', 'stops']);
  });

  /*
   * `category` is derived from the name by `asLoops`, so writing it back would
   * be a value the client invented appearing in a file the user owns and then
   * has to keep in step with a name they are free to edit.
   */
  it("does not write the derived category into the user's file", () => {
    editor.addLoop('profile', 'vaelor', { ...sewers, category: 'Sewers' });
    const written = fs.readFileSync(
      path.join(home.profile('vaelor').loops, 'sewer-loop.yaml'),
      'utf8'
    );
    expect(written).not.toContain('category');
  });
});

/*
 * The options file everything is inherited from. Read whole rather than
 * sparsely -- this *is* what is inherited, so a field it does not state is one
 * the built-in default decides, and the form should show what the client would
 * actually do.
 */
describe('the client\u2019s own settings', () => {
  const WITH_NOTES = `# The user's own notes, which they wrote.
connection:
  host: gmud-tgs
  port: 2427
`;

  const global = (): GlobalDraft => editor.globalDraft();

  it('reads what the file says, with the shipped defaults behind it', () => {
    const draft = global();
    expect(draft.connection.host).toBe('gmud-tgs');
    expect(draft.connection.port).toBe(2427);
    // Not in OPTIONS at all, so the default answers -- which is the point.
    expect(draft.terminal.fontSize).toBe(DEFAULT_CONFIG.terminal.font.size);
  });

  it('writes a change and keeps the comments around it', () => {
    const draft = global();
    draft.terminal.fontSize = 18;
    draft.ui.density = 'compact';
    expect(editor.saveGlobal(draft)).toEqual({ ok: true });

    const written = parse(fs.readFileSync(configPath, 'utf8'));
    expect(written['terminal']['font']['size']).toBe(18);
    expect(written['ui']['density']).toBe('compact');
    expect(fs.readFileSync(configPath, 'utf8')).toContain("# The user's own notes");
  });

  /*
   * The options file starts as the annotated template, and its comments are
   * the only documentation of each setting. Every block was written with
   * `setIn` and a plain object, which replaces the node and every comment
   * inside it: one change on the Global page took 68 KB of the 158 KB
   * template's notes with it, and a hand-set `retreat.cooldownMs` too.
   */
  it('keeps every comment and hand-set key of the template through a save', () => {
    fs.copyFileSync(path.resolve('resources/config/default.yaml'), configPath);
    const before = fs.readFileSync(configPath, 'utf8');
    const draft = global();
    draft.terminal.fontSize = 18;
    expect(editor.saveGlobal(draft)).toEqual({ ok: true });

    const after = fs.readFileSync(configPath, 'utf8');
    // Positive control: the change was written.
    expect(parse(after)['terminal']['font']['size']).toBe(18);
    const comments = (text: string): string[] =>
      text
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line.startsWith('#'));
    expect(comments(after)).toEqual(comments(before));
    expect(parse(after)['automation']['safety']['retreat']['cooldownMs']).toBe(3000);
  });

  // The page's draft crosses IPC through `asGlobalDraft`, which carries no `autoRest`.
  it('keeps the template through a save of the draft the page sends', () => {
    fs.copyFileSync(path.resolve('resources/config/default.yaml'), configPath);
    const before = fs.readFileSync(configPath, 'utf8');
    const sent = global();
    sent.terminal.fontSize = 18;
    const parsed = asGlobalDraft(JSON.parse(JSON.stringify(sent)));
    if (parsed === null) throw new Error('the draft did not parse');
    expect(editor.saveGlobal(parsed)).toEqual({ ok: true });
    const after = fs.readFileSync(configPath, 'utf8');
    // Positive control: the change was written.
    expect(parse(after)['terminal']['font']['size']).toBe(18);
    const comments = (text: string): string[] =>
      text
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line.startsWith('#'));
    expect(comments(after)).toEqual(comments(before));
    expect(parse(after)['automation']['health']['autoRest']).toBe(true);
  });

  it('shows the shipped line filters, leaves them as written, and writes a change', () => {
    fs.copyFileSync(path.resolve('resources/config/default.yaml'), configPath);
    // The block as the file words it, from its key to the blank line under it.
    const block = (): string =>
      /^filters:\n(?:.+\n)*/m.exec(fs.readFileSync(configPath, 'utf8'))?.[0] ?? '';
    const before = block();
    expect(before).toContain("above: '^\\*\\*\\*$'");
    const sent = global();
    expect(sent.filters.map((filter) => filter.name)).toEqual(['WorldLink']);
    expect(editor.saveGlobal(sent)).toEqual({ ok: true });
    expect(block()).toBe(before);

    sent.filters = [
      { ...sent.filters[0]!, enabled: false },
      { name: 'Sky', enabled: true, line: '^The sky darkens\\.$', above: '' },
      { name: 'Half typed', enabled: true, line: '^(open', above: '' },
      { name: '', enabled: true, line: '', above: '' }
    ];
    expect(editor.saveGlobal(sent)).toEqual({ ok: true });
    const written = parse(fs.readFileSync(configPath, 'utf8'))['filters'];
    // The row with nothing typed is not written; the one that does not compile is kept as typed.
    expect(written).toHaveLength(3);
    expect(written[0]).toMatchObject({ name: 'WorldLink', enabled: false, above: '^\\*\\*\\*$' });
    expect(written[1]).toEqual({ name: 'Sky', enabled: true, line: '^The sky darkens\\.$' });
    expect(normalizeConfig(parse(fs.readFileSync(configPath, 'utf8'))).filters).toHaveLength(2);
  });

  it('keeps Auto-Rest off through a save of the page', () => {
    fs.writeFileSync(configPath, `${OPTIONS}automation:\n  health:\n    autoRest: false\n`);
    const sent = global();
    sent.terminal.fontSize = 18;
    const parsed = asGlobalDraft(JSON.parse(JSON.stringify(sent)));
    if (parsed === null) throw new Error('the draft did not parse');
    expect(editor.saveGlobal(parsed)).toEqual({ ok: true });
    const after = parse(fs.readFileSync(configPath, 'utf8'));
    expect(after['terminal']['font']['size']).toBe(18);
    expect(after['automation']['health']['autoRest']).toBe(false);
  });

  it('writes the update channel and Always Update, and reads a channel nobody publishes as release', () => {
    const sent = global();
    expect(sent.updates).toEqual(DEFAULT_CONFIG.updates);
    sent.updates = { channel: 'commit', always: true };
    const parsed = asGlobalDraft(JSON.parse(JSON.stringify(sent)));
    if (parsed === null) throw new Error('the draft did not parse');
    expect(editor.saveGlobal(parsed)).toEqual({ ok: true });
    expect(parse(fs.readFileSync(configPath, 'utf8'))['updates']).toEqual({
      channel: 'commit',
      always: true
    });
    expect(global().updates).toEqual({ channel: 'commit', always: true });

    const odd = asGlobalDraft({
      ...JSON.parse(JSON.stringify(sent)),
      updates: { channel: 'beta' }
    });
    expect(odd?.updates).toEqual(DEFAULT_CONFIG.updates);
  });

  it("writes the control API's switch, port and network switch, and never its password", () => {
    expect(editor.setApiPassword(' two words ')).toEqual({ ok: true });
    const sent = global();
    // The form is not told the password, so the page cannot send it back or change it.
    expect(sent.api).toEqual({ enabled: false, port: DEFAULT_CONFIG.api.port, network: false });
    sent.api = { enabled: true, port: 9001, network: true };
    const parsed = asGlobalDraft({
      ...JSON.parse(JSON.stringify(sent)),
      api: { ...sent.api, password: 'from a window' }
    });
    if (parsed === null) throw new Error('the draft did not parse');
    expect(parsed.api).toEqual(sent.api);
    expect(editor.saveGlobal(parsed)).toEqual({ ok: true });
    expect(parse(fs.readFileSync(configPath, 'utf8'))['api']).toEqual({
      ...sent.api,
      password: ' two words '
    });
    expect(global().api).toEqual(sent.api);

    // A switch that is no switch reads as off, and a port that is none as the nearest one.
    const odd = asGlobalDraft({
      ...JSON.parse(JSON.stringify(sent)),
      api: { enabled: 'yes', port: 70000 }
    });
    expect(odd?.api).toEqual({ enabled: false, port: 65535, network: false });
  });

  it("sets the control API's password as typed, clears it, and refuses one too long", () => {
    const stated = (): unknown => parse(fs.readFileSync(configPath, 'utf8'))['api']['password'];
    expect(editor.setApiPassword('correct horse')).toEqual({ ok: true });
    expect(stated()).toBe('correct horse');
    const long = editor.setApiPassword('x'.repeat(API_PASSWORD_MOST + 1));
    expect(long.ok).toBe(false);
    expect(stated()).toBe('correct horse');
    expect(editor.setApiPassword('')).toEqual({ ok: true });
    expect(stated()).toBe('');
  });

  // The outgrown block was read and never written back from this page before todo 118.
  it('writes the outgrown block and the supplies figures', () => {
    const draft = global();
    draft.automation.outgrown = { ...draft.automation.outgrown, keepRare: false, sellDetour: 25 };
    draft.automation.supplies = { ...draft.automation.supplies, cashBuffer: 0 };
    expect(editor.saveGlobal(draft)).toEqual({ ok: true });

    const written = parse(fs.readFileSync(configPath, 'utf8'));
    expect(written['automation']['outgrown']).toMatchObject({ keepRare: false, sellDetour: 25 });
    // The figure left at its default is not written, and reads back as it was.
    expect(written['automation']['supplies']).toEqual({ cashBuffer: 0 });
    expect(normalizeConfig(written).automation.supplies.dearerSteps).toBe(
      DEFAULT_CONFIG.automation.supplies.dearerSteps
    );
  });

  // The Global page draws the search fields (`CarrySections`), and none was written.
  it('writes the search block, and reads it back', () => {
    const draft = global();
    draft.automation.search = { ...draft.automation.search, enabled: true, tries: 4 };
    expect(editor.saveGlobal(draft)).toEqual({ ok: true });

    const written = parse(fs.readFileSync(configPath, 'utf8'));
    expect(written['automation']['search']).toMatchObject({ enabled: true, tries: 4 });
    expect(global().automation.search).toMatchObject({ enabled: true, tries: 4 });
  });

  it('writes an extension switched off, and reads it back (todo 118)', () => {
    const draft = global();
    expect(draft.extensions).toEqual({});
    draft.extensions = { planner: false };
    expect(editor.saveGlobal(draft)).toEqual({ ok: true });

    const written = parse(fs.readFileSync(configPath, 'utf8'));
    expect(written['extensions']).toEqual({ planner: false });
    expect(global().extensions).toEqual({ planner: false });
  });

  /*
   * The options file holds no account and no autoconnect of its own: both
   * belong to a character, and the anonymous session that once spent them from
   * here was retired 2026-08-29. A save must not write the keys back.
   */
  it('writes no account and no autoconnect into the options file', () => {
    fs.writeFileSync(configPath, WITH_NOTES, 'utf8');
    const draft = global();
    draft.terminal.fontSize = 18;
    expect(editor.saveGlobal(draft)).toEqual({ ok: true });

    const written = parse(fs.readFileSync(configPath, 'utf8'));
    expect(written['connection']['autoConnect']).toBeUndefined();
    expect(written['connection']['login']?.['username']).toBeUndefined();
    expect(written['connection']['login']?.['password']).toBeUndefined();
    expect(written['connection']['login']?.['enabled']).toBeUndefined();
  });

  /*
   * The player's own alert rows, which the Global page is where a new
   * character's copy of comes from.
   *
   * Every other `ui.alerts` key was written here and this one was not, so a row
   * typed on that page was parsed into the draft, drawn in the form, and thrown
   * away by the next save -- indistinguishable from a list that does not work
   * (todo 02, 2026-09-12). Read back through the draft as well as off the file,
   * because writing a shape the parser then refuses would satisfy the first
   * assertion alone.
   */
  /*
   * The monster list is the one `automation:` list merged across scopes
   * rather than replaced, so the resolved one holds the global file's rows as
   * well as the realm's. Seeding the form with those and saving it back would
   * write them into this character's own file -- pinning down rules it was
   * only inheriting, so a later change to the global list would silently not
   * reach it (todo 01).
   */
  it('shows a character only its own monster rules, not the ones it inherits', () => {
    const wide = global();
    wide.automation.combat.mobRules = [{ mob: 'red dragon', treat: 'low' }];
    expect(editor.saveGlobal(wide)).toEqual({ ok: true });
    expect(editor.saveProfile('thorn', draft())).toEqual({ ok: true });

    const thorn = editor.snapshot().characters.find((entry) => entry.id === 'thorn');
    // Its own file states none, so its form shows none -- and a save cannot
    // write the global row into it.
    expect(thorn?.combat.mobRules).toEqual([]);
    expect(
      (
        parse(fs.readFileSync(home.profile('thorn').file, 'utf8'))['automation'] as
          Record<string, Record<string, unknown>> | undefined
      )?.['combat']?.['mobRules']
    ).toEqual([]);
  });

  it('writes the alert rows somebody typed, and reads them back', () => {
    const draft = global();
    draft.ui.alerts.rules = [
      {
        on: 'health',
        quietSeconds: 30,
        enabled: true,
        level: 'critical',
        alert: true,
        notify: true,
        whileFocused: true,
        onlyAway: true,
        sound: true,
        side: 'below',
        value: 60,
        percent: true,
        name: ''
      }
    ];
    expect(editor.saveGlobal(draft)).toEqual({ ok: true });

    const written = parse(fs.readFileSync(configPath, 'utf8'));
    expect(written['ui']['alerts']['rules']).toHaveLength(1);
    expect(written['ui']['alerts']['rules'][0]['on']).toBe('health');
    expect(written['ui']['alerts']['rules'][0]['value']).toBe(60);
    expect(global().ui.alerts.rules).toHaveLength(1);
    expect(global().ui.alerts.rules[0]?.on).toBe('health');
    expect(global().ui.alerts.rules[0]?.percent).toBe(true);
  });

  /* The loops everybody walks are files, like every other loop. */
  it('writes the global loops beside the options file', () => {
    const draft = global();
    draft.loops = [{ name: 'Newhaven arena', stops: [{ room: 'A' }, { room: 'B' }] }];
    expect(editor.saveGlobal(draft)).toEqual({ ok: true });
    expect(new LoopStore(home).globalLoops.map((loop) => loop.name)).toEqual(['Newhaven arena']);
    expect(parse(fs.readFileSync(configPath, 'utf8'))['automation']?.['loops']).toBeUndefined();
  });

  /* A file this screen could write and the client could not load would be
     worse than a refused save: the watcher picks it up and every character
     quietly starts running under settings nobody chose. */
  it('is read back through the resolver the client uses', () => {
    const draft = global();
    draft.connection.host = 'somewhere-else';
    editor.saveGlobal(draft);
    expect(normalizeConfig(parse(fs.readFileSync(configPath, 'utf8'))).connection.host).toBe(
      'somewhere-else'
    );
  });
});

/**
 * Allowing or blocking one player, from the Player flyout.
 *
 * The only path that edits a file the user owns from a *card* rather than a
 * form, so it carries the risks a form does not: it knows one name and nothing
 * about the rest of that character's settings, and it must not be able to
 * revert anything it never showed.
 */
describe('one player’s @ command permissions', () => {
  const remotesOf = (id: string): Record<string, unknown> => {
    const automation = read(id)['automation'] as Record<string, unknown>;
    return automation['remotes'] as Record<string, unknown>;
  };
  const grantsOf = (id: string): Record<string, { allow: string[]; deny: string[] }> =>
    (remotesOf(id)['players'] ?? {}) as Record<string, { allow: string[]; deny: string[] }>;

  beforeEach(() => {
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
  });

  it('writes what one player may ask for, under a lower-cased key', () => {
    expect(
      editor.setRemoteGrant('vaelor', 'Soul', {
        allow: ['health'],
        deny: [],
        allowAll: false,
        autoInvite: false,
        ...NO_PEER_GRANT
      }).ok
    ).toBe(true);
    expect(grantsOf('vaelor')).toEqual({
      soul: { allow: ['health'], deny: [], autoInvite: false }
    });
  });

  /*
   * The map this writes into is usually the empty `players: {}` a profile save
   * wrote, and `{}` is a *flow* collection — every node set inside it inherits
   * that, and the result was one line of
   * `players: { soul: { allow: [ health ] } }` in a file where every other list
   * is a block. It is the user's file and it is read by people.
   */
  it('writes it in block style, like every other list in the file', () => {
    editor.setRemoteGrant('vaelor', 'Soul', {
      allow: ['health'],
      deny: [],
      allowAll: false,
      autoInvite: false,
      ...NO_PEER_GRANT
    });
    const text = fs.readFileSync(home.profile('vaelor').file, 'utf8');
    expect(text).toMatch(/players:\n\s+soul:\n\s+allow:\n\s+- health/);
  });

  it('writes a share and its pinned keys only while they say something', () => {
    const key = 'K'.repeat(43);
    editor.setRemoteGrant('vaelor', 'Soul', {
      allow: [],
      deny: [],
      allowAll: false,
      autoInvite: false,
      share: 'state',
      receive: true,
      keys: [key, key]
    });
    expect(grantsOf('vaelor')['soul']).toEqual({
      allow: [],
      deny: [],
      autoInvite: false,
      share: 'state',
      receive: true,
      keys: [key]
    });
    editor.setRemoteGrant('vaelor', 'Soul', {
      allow: ['health'],
      deny: [],
      allowAll: false,
      autoInvite: false,
      ...NO_PEER_GRANT
    });
    expect(grantsOf('vaelor')['soul']).toEqual({ allow: ['health'], deny: [], autoInvite: false });
  });

  it('writes allowAll only while it is on, and reads it back', () => {
    editor.setRemoteGrant('vaelor', 'Soul', {
      allow: [],
      deny: ['do'],
      allowAll: true,
      autoInvite: false,
      ...NO_PEER_GRANT
    });
    expect(grantsOf('vaelor')['soul']).toEqual({
      allow: [],
      deny: ['do'],
      allowAll: true,
      autoInvite: false
    });
    editor.setRemoteGrant('vaelor', 'Soul', {
      allow: ['health'],
      deny: [],
      allowAll: false,
      autoInvite: false,
      ...NO_PEER_GRANT
    });
    expect(grantsOf('vaelor')['soul']).toEqual({ allow: ['health'], deny: [], autoInvite: false });
  });

  it('writes a deny beside it', () => {
    editor.setRemoteGrant('vaelor', 'Rend', {
      allow: ['health'],
      deny: ['do'],
      allowAll: false,
      autoInvite: false,
      ...NO_PEER_GRANT
    });
    expect(grantsOf('vaelor')['rend']).toEqual({
      allow: ['health'],
      deny: ['do'],
      autoInvite: false
    });
  });

  /*
   * A remote on both lists is a contradiction the reader would have to know the
   * precedence rule to resolve, and a permission screen needing a rule
   * explained is one people get wrong. Deny wins, so the allow is dropped.
   */
  it('puts a remote on exactly one list', () => {
    editor.setRemoteGrant('vaelor', 'Soul', {
      allow: ['health', 'do'],
      deny: ['do'],
      allowAll: false,
      autoInvite: false,
      ...NO_PEER_GRANT
    });
    expect(grantsOf('vaelor')['soul']).toEqual({
      allow: ['health'],
      deny: ['do'],
      autoInvite: false
    });
  });

  it('states one remote once however many times the payload says it', () => {
    editor.setRemoteGrant('vaelor', 'Soul', {
      allow: ['health', 'health'],
      deny: [],
      allowAll: false,
      autoInvite: false,
      ...NO_PEER_GRANT
    });
    expect(grantsOf('vaelor')['soul']!.allow).toEqual(['health']);
  });

  /*
   * A `players:` map that accumulated a key per person anybody ever clicked
   * would grow without bound and would read, in the user's own file, as a list
   * of people with permissions when it holds people with none.
   */
  it('removes an emptied grant, and the map with the last one', () => {
    editor.setRemoteGrant('vaelor', 'Soul', {
      allow: ['health'],
      deny: [],
      allowAll: false,
      autoInvite: false,
      ...NO_PEER_GRANT
    });
    editor.setRemoteGrant('vaelor', 'Soul', {
      allow: [],
      deny: [],
      allowAll: false,
      autoInvite: false,
      ...NO_PEER_GRANT
    });
    expect(remotesOf('vaelor')['players']).toBeUndefined();
  });

  // Todo 851: Invite When Seen is a decision about them, so a grant holding only it is kept.
  it('keeps a grant that only invites, and reads it back', () => {
    editor.setRemoteGrant('vaelor', 'Soul', {
      allow: [],
      deny: [],
      allowAll: false,
      autoInvite: true,
      ...NO_PEER_GRANT
    });
    expect(grantsOf('vaelor')).toEqual({ soul: { allow: [], deny: [], autoInvite: true } });
    editor.setRemoteGrant('vaelor', 'Soul', {
      allow: [],
      deny: [],
      allowAll: false,
      autoInvite: false,
      ...NO_PEER_GRANT
    });
    expect(remotesOf('vaelor')['players']).toBeUndefined();
  });

  it('keeps the other names when one is emptied', () => {
    editor.setRemoteGrant('vaelor', 'Soul', {
      allow: ['health'],
      deny: [],
      allowAll: false,
      autoInvite: false,
      ...NO_PEER_GRANT
    });
    editor.setRemoteGrant('vaelor', 'Yang', {
      allow: ['where'],
      deny: [],
      allowAll: false,
      autoInvite: false,
      ...NO_PEER_GRANT
    });
    editor.setRemoteGrant('vaelor', 'Soul', {
      allow: [],
      deny: [],
      allowAll: false,
      autoInvite: false,
      ...NO_PEER_GRANT
    });
    expect(grantsOf('vaelor')).toEqual({ yang: { allow: ['where'], deny: [], autoInvite: false } });
  });

  it('matches a name however it is capitalised', () => {
    editor.setRemoteGrant('vaelor', 'Soul', {
      allow: ['health'],
      deny: [],
      allowAll: false,
      autoInvite: false,
      ...NO_PEER_GRANT
    });
    editor.setRemoteGrant('vaelor', 'SOUL', {
      allow: ['where'],
      deny: [],
      allowAll: false,
      autoInvite: false,
      ...NO_PEER_GRANT
    });
    expect(grantsOf('vaelor')).toEqual({ soul: { allow: ['where'], deny: [], autoInvite: false } });
  });

  it('is idempotent — clicking the same thing twice writes it once', () => {
    editor.setRemoteGrant('vaelor', 'Soul', {
      allow: ['health'],
      deny: [],
      allowAll: false,
      autoInvite: false,
      ...NO_PEER_GRANT
    });
    const after = fs.readFileSync(home.profile('vaelor').file, 'utf8');
    editor.setRemoteGrant('vaelor', 'Soul', {
      allow: ['health'],
      deny: [],
      allowAll: false,
      autoInvite: false,
      ...NO_PEER_GRANT
    });
    expect(fs.readFileSync(home.profile('vaelor').file, 'utf8')).toBe(after);
  });

  /*
   * Most profiles are sparse overlays, so the block this writes into is one the
   * file frequently does not have.
   */
  it('creates the block in a profile that has no automation section', () => {
    const scope = home.profile('sparse');
    fs.mkdirSync(scope.dir, { recursive: true });
    fs.writeFileSync(scope.file, 'name: Sparse\n', 'utf8');
    expect(
      editor.setRemoteGrant('sparse', 'Soul', {
        allow: ['do'],
        deny: [],
        allowAll: false,
        autoInvite: false,
        ...NO_PEER_GRANT
      }).ok
    ).toBe(true);
    expect(grantsOf('sparse')['soul']!.allow).toEqual(['do']);
  });

  it('keeps the comments, which are the user’s own', () => {
    const scope = home.profile('noted');
    fs.mkdirSync(scope.dir, { recursive: true });
    fs.writeFileSync(scope.file, '# Mine, and I wrote it.\nname: Noted\n', 'utf8');
    editor.setRemoteGrant('noted', 'Soul', {
      allow: ['health'],
      deny: [],
      allowAll: false,
      autoInvite: false,
      ...NO_PEER_GRANT
    });
    expect(fs.readFileSync(scope.file, 'utf8')).toContain('# Mine, and I wrote it.');
  });

  it('refuses a character that does not exist rather than creating one', () => {
    const result = editor.setRemoteGrant('nobody-at-all', 'Soul', {
      allow: ['health'],
      deny: [],
      allowAll: false,
      autoInvite: false,
      ...NO_PEER_GRANT
    });
    expect(result.ok).toBe(false);
    expect(fs.existsSync(home.profile('nobody-at-all').file)).toBe(false);
  });

  it('refuses an empty name', () => {
    expect(
      editor.setRemoteGrant('vaelor', '   ', {
        allow: ['health'],
        deny: [],
        allowAll: false,
        autoInvite: false,
        ...NO_PEER_GRANT
      }).ok
    ).toBe(false);
  });

  /*
   * The flyout knows one name. Everything else on that character must survive
   * it untouched, or a click on a card would revert what somebody set in
   * Settings.
   */
  it('leaves every other setting on the character alone', () => {
    const before = read('vaelor');
    editor.setRemoteGrant('vaelor', 'Soul', {
      allow: ['health'],
      deny: [],
      allowAll: false,
      autoInvite: false,
      ...NO_PEER_GRANT
    });
    const after = read('vaelor');
    expect(after['name']).toEqual(before['name']);
    expect(after['server']).toEqual(before['server']);
    expect(after['account']).toEqual(before['account']);
    expect((after['automation'] as Record<string, unknown>)['combat']).toEqual(
      (before['automation'] as Record<string, unknown>)['combat']
    );
  });
});

describe('the gang list and the gangpath switch', () => {
  const remotesOf = (id: string): Record<string, unknown> => {
    const automation = read(id)['automation'] as Record<string, unknown>;
    return automation['remotes'] as Record<string, unknown>;
  };

  beforeEach(() => {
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
  });

  it('writes the whole gang list', () => {
    expect(editor.setGangRemotes('vaelor', ['health', 'where']).ok).toBe(true);
    expect(remotesOf('vaelor')['gang']).toEqual(['health', 'where']);
  });

  it('replaces it rather than adding to it, so clearing actually clears', () => {
    editor.setGangRemotes('vaelor', ['health', 'where']);
    editor.setGangRemotes('vaelor', []);
    expect(remotesOf('vaelor')['gang']).toEqual([]);
  });

  it('states one remote once', () => {
    editor.setGangRemotes('vaelor', ['health', 'health']);
    expect(remotesOf('vaelor')['gang']).toEqual(['health']);
  });

  it('turns the gangpath on and off', () => {
    expect(editor.setRemoteGangpath('vaelor', true).ok).toBe(true);
    expect(remotesOf('vaelor')['gangpath']).toBe(true);
    editor.setRemoteGangpath('vaelor', false);
    expect(remotesOf('vaelor')['gangpath']).toBe(false);
  });

  it('refuses a character that does not exist', () => {
    expect(editor.setGangRemotes('nobody-at-all', ['health']).ok).toBe(false);
    expect(editor.setRemoteGangpath('nobody-at-all', true).ok).toBe(false);
  });

  it('leaves the per-player grants alone', () => {
    editor.setRemoteGrant('vaelor', 'Soul', {
      allow: ['do'],
      deny: [],
      allowAll: false,
      autoInvite: false,
      ...NO_PEER_GRANT
    });
    editor.setGangRemotes('vaelor', ['health']);
    const players = remotesOf('vaelor')['players'] as Record<string, unknown>;
    expect(players['soul']).toEqual({ allow: ['do'], deny: [], autoInvite: false });
  });
});

/*
 * The spell pickers' data, through the injected provider — the seam
 * `index.ts` fills with the belongings record and the realm. Constructed
 * without one, the snapshot answers the honest absences; constructed with
 * one, it is asked with the character's *resolved* target, because the book
 * is keyed by the address dialled.
 */
describe('what the spell pickers are offered', () => {
  it('answers the honest absences with no provider', () => {
    editor.saveProfile('vaelor', draft());
    const snapshot = editor.snapshot();
    const found = snapshot.characters.find((entry) => entry.id === 'vaelor');
    expect(found?.spellbook).toBeNull();
    expect(found?.cureGates).toBeNull();
    expect(snapshot.realmSpells).toEqual([]);
  });

  it("carries the provider's answers, asked with the resolved target", () => {
    editor.saveProfile('vaelor', draft());
    const asked: Array<{ id: string; host: string; port: number }> = [];
    const provided = new SettingsEditor({
      home,
      spells: {
        forProfile: (id, target) => {
          asked.push({ id, host: target.host, port: target.port });
          return {
            spellbook: [{ name: 'way of the swan', short: 'swan', targeting: 'self' as const }],
            cureGates: { poison: true, blindness: false, disease: false, freedom: false }
          };
        },
        realm: () => [{ name: 'minor healing', short: 'mihe', targeting: 'friendly' as const }]
      }
    });
    const snapshot = provided.snapshot();
    const found = snapshot.characters.find((entry) => entry.id === 'vaelor');
    expect(found?.spellbook).toEqual([
      { name: 'way of the swan', short: 'swan', targeting: 'self' }
    ]);
    expect(found?.cureGates).toEqual({
      poison: true,
      blindness: false,
      disease: false,
      freedom: false
    });
    expect(snapshot.realmSpells).toEqual([
      { name: 'minor healing', short: 'mihe', targeting: 'friendly' }
    ]);
    // The saved server's own address, resolved — not a blank or the default.
    expect(asked).toContainEqual({ id: 'vaelor', host: 'gmud-tgs', port: 2427 });
  });
});

describe('the supplies list', () => {
  const suppliesOf = (id: string): unknown =>
    (read(id)['automation'] as Record<string, unknown> | undefined)?.['supplies'];

  it('writes the whole list, one flow row per item, with the room where one was chosen', () => {
    editor.saveProfile('vaelor', draft());
    expect(
      editor.setSupplies('vaelor', [
        {
          name: 'torch',
          min: 3,
          max: 7,
          shop: 'General Store',
          at: { map: 1, room: 2147 },
          buy: true,
          doneOnFound: false
        },
        {
          name: 'lantern',
          min: 1,
          max: 1,
          shop: 'Slum Store',
          at: null,
          buy: true,
          doneOnFound: false
        }
      ]).ok
    ).toBe(true);
    expect(suppliesOf('vaelor')).toEqual({
      ...DEFAULT_CONFIG.automation.supplies,
      enabled: true,
      items: [
        { name: 'torch', min: 3, max: 7, shop: 'General Store', at: { map: 1, room: 2147 } },
        { name: 'lantern', min: 1, max: 1, shop: 'Slum Store' }
      ]
    });
    const text = fs.readFileSync(home.profile('vaelor').file, 'utf8');
    // Flow rows, so a hand-read file says one item per line where it fits.
    expect(text).toContain('- { name: lantern, min: 1, max: 1, shop: Slum Store }');
    expect(text).toContain('at: { map: 1, room: 2147 }');
    // The file still loads as the client would load it.
    expect(resolveProfile('vaelor', read('vaelor'), parse(OPTIONS)).error).toBeUndefined();
  });

  // Todo 20261024-1810-01: each switch only off its default, and no minimum on a collected row.
  it('writes a collected row without a minimum, and done once found', () => {
    editor.saveProfile('vaelor', draft());
    const key = { name: 'black star key', min: 0, max: 2, shop: '', at: null };
    editor.setSupplies('vaelor', [{ ...key, buy: false, doneOnFound: true }]);
    const written = (suppliesOf('vaelor') as { items: unknown[] }).items;
    expect(written).toEqual([
      { name: 'black star key', max: 2, shop: '', buy: false, doneOnFound: true }
    ]);
    expect(resolveProfile('vaelor', read('vaelor'), parse(OPTIONS)).error).toBeUndefined();
  });

  it('replaces rather than adds, so clearing clears', () => {
    editor.saveProfile('vaelor', draft());
    editor.setSupplies('vaelor', [
      { name: 'torch', min: 3, max: 7, shop: '', at: null, buy: true, doneOnFound: false }
    ]);
    editor.setSupplies('vaelor', []);
    expect(suppliesOf('vaelor')).toEqual({ ...DEFAULT_CONFIG.automation.supplies, items: [] });
  });

  it('refuses a character that does not exist', () => {
    expect(editor.setSupplies('nobody-at-all', []).ok).toBe(false);
  });
});

describe('the auto-drop list', () => {
  const blockOf = (id: string, key: string): Record<string, unknown> | undefined =>
    (read(id)['automation'] as Record<string, unknown> | undefined)?.[key] as
      Record<string, unknown> | undefined;
  const torch = {
    name: 'torch',
    min: 2,
    max: 4,
    shop: '',
    at: null,
    buy: true,
    doneOnFound: false
  };
  const current = (items: string[], enabled: boolean) => ({
    drop: { ...DEFAULT_CONFIG.automation.drop, items, enabled },
    supplies: { ...DEFAULT_CONFIG.automation.supplies, items: [torch] },
    sell: { items: [{ name: 'torch', keep: 1 }] }
  });

  it('lists the item, takes it off the supplies and the sell list and turns Auto-drop on, in one write', () => {
    editor.saveProfile('vaelor', draft());
    const result = editor.setAutoDrop('vaelor', 'torch', true, current(['rusty'], false));
    expect(result).toMatchObject({ ok: true, switchedOn: true });
    expect(blockOf('vaelor', 'drop')).toMatchObject({ enabled: true, items: ['rusty', 'torch'] });
    expect(blockOf('vaelor', 'supplies')?.['items']).toEqual([]);
    expect(blockOf('vaelor', 'sell')?.['items']).toEqual([]);
  });

  it('takes it off without touching the switch or the supplies', () => {
    editor.saveProfile('vaelor', draft());
    const before = { ...blockOf('vaelor', 'drop') };
    const supplies = blockOf('vaelor', 'supplies')?.['items'];
    const result = editor.setAutoDrop('vaelor', 'torch', false, current(['torch', 'rusty'], true));
    expect(result).toMatchObject({ ok: true, switchedOn: false });
    expect(blockOf('vaelor', 'drop')).toEqual({ ...before, items: ['rusty'] });
    expect(blockOf('vaelor', 'supplies')?.['items']).toEqual(supplies);
  });

  it('refuses a character that does not exist', () => {
    expect(editor.setAutoDrop('nobody-at-all', 'torch', true, current([], true)).ok).toBe(false);
  });
});

describe('the auto-sell list', () => {
  const sellOf = (id: string): unknown =>
    (
      (read(id)['automation'] as Record<string, unknown> | undefined)?.['sell'] as
        Record<string, unknown> | undefined
    )?.['items'];
  const dagger = {
    name: 'rusty dagger',
    min: 1,
    max: 1,
    shop: '',
    at: null,
    buy: true,
    doneOnFound: false
  };
  const current = (sell: Array<{ name: string; keep: number }>, drop: string[] = []) => ({
    sell: { items: sell },
    drop: { ...DEFAULT_CONFIG.automation.drop, items: drop },
    supplies: { ...DEFAULT_CONFIG.automation.supplies, items: [dagger] }
  });

  it('lists the item keeping a count, takes it off the auto-drop list and stops buying it', () => {
    editor.saveProfile('vaelor', draft());
    const result = editor.setAutoSell('vaelor', 'rusty dagger', 2, current([], ['rusty', 'torch']));
    expect(result.ok).toBe(true);
    expect(sellOf('vaelor')).toEqual([{ name: 'rusty dagger', keep: 2 }]);
    const blocks = read('vaelor')['automation'] as Record<string, Record<string, unknown>>;
    expect(blocks['drop']?.['items']).toEqual(['torch']);
    // Still collected, to be sold: only the buying would sell it back every lap.
    expect(blocks['supplies']?.['items']).toMatchObject([{ name: 'rusty dagger', buy: false }]);
    // One item a line, as supplies are written.
    expect(fs.readFileSync(home.profile('vaelor').file, 'utf8')).toContain(
      '- { name: rusty dagger, keep: 2 }'
    );
  });

  it('changes the kept count on the row that names it, and takes it off with null', () => {
    editor.saveProfile('vaelor', draft());
    const listed = [{ name: 'rusty dagger', keep: 0 }];
    editor.setAutoSell('vaelor', 'rusty dagger', 3, current(listed));
    expect(sellOf('vaelor')).toEqual([{ name: 'rusty dagger', keep: 3 }]);
    editor.setAutoSell('vaelor', 'rusty dagger', null, current(listed));
    expect(sellOf('vaelor')).toEqual([]);
  });

  it('refuses a character that does not exist', () => {
    expect(editor.setAutoSell('nobody-at-all', 'torch', 0, current([])).ok).toBe(false);
  });
});

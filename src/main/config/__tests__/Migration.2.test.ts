import { beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { isMap, isScalar, parse, parseDocument } from 'yaml';
import { migrateHome } from '../Migration';
import { DEFAULT_INTERNAL } from '../../../shared/internal';
import { ACTIONABLE_REMOTES } from '../../../shared/remotes';
import { DEFAULT_CONFIG } from '../../../shared/config';
import type { Loop } from '../../../shared/loops';
import { notesOf } from '../../app/copyMatch';
import { at, migrate, profile, useMigrationHome } from './migrationHome';

useMigrationHome();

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
    fs.mkdirSync(at.home.globalDir, { recursive: true });
    fs.writeFileSync(at.home.options, OPTIONS_WITH, 'utf8');
  });

  it('go from the options file, leaving the rest of each block and its comments', () => {
    migrate();
    const text = fs.readFileSync(at.home.options, 'utf8');
    const automation = parse(text).automation as Record<string, Record<string, unknown>>;
    expect(automation['movement']?.['fightOnArrival']).toBeUndefined();
    expect(automation['movement']?.['walkWhileBlind']).toBe(false);
    expect(automation['combat']?.['defendAfterRounds']).toBeUndefined();
    expect(automation['combat']?.['retaliate']).toBe(true);
    expect(text).toContain('# Wait out blindness.');
  });

  it('go from a character file, and say so once', () => {
    const scope = at.home.profile('main');
    fs.mkdirSync(scope.dir, { recursive: true });
    fs.writeFileSync(scope.file, 'automation:\n  combat:\n    defendAfterRounds: 0\n', 'utf8');
    migrate();
    const automation = parse(fs.readFileSync(scope.file, 'utf8')).automation as
      Record<string, Record<string, unknown> | undefined> | undefined;
    expect(automation?.['combat']?.['defendAfterRounds']).toBeUndefined();
    expect(notesOf(at.said, 'notices.migration.combatOverridesDropped.many')).toHaveLength(1);
    at.said.length = 0;
    migrate();
    expect(notesOf(at.said, 'notices.migration.combatOverridesDropped.many')).toHaveLength(0);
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
    fs.mkdirSync(at.home.globalDir, { recursive: true });
    fs.writeFileSync(
      at.home.options,
      'automation:\n  combat:\n    # Mine: off until I say.\n    enabled: false\n    # Hit back.\n    retaliate: true\n',
      'utf8'
    );
  });

  it('goes from the options file and a character, keeping the rest and its comments', () => {
    const scope = at.home.profile('main');
    fs.mkdirSync(scope.dir, { recursive: true });
    fs.writeFileSync(scope.file, 'automation:\n  combat:\n    enabled: true\n', 'utf8');
    migrate();
    expect(combatOf(at.home.options)?.['enabled']).toBeUndefined();
    expect(combatOf(at.home.options)?.['retaliate']).toBe(true);
    expect(fs.readFileSync(at.home.options, 'utf8')).toContain('# Hit back.');
    expect(combatOf(scope.file)?.['enabled']).toBeUndefined();
    expect(fs.existsSync(`${at.home.options}.bak`)).toBe(true);
    expect(notesOf(at.said, 'notices.migration.combatSwitchLeft.many')).toHaveLength(1);
    expect(at.said.join('\n')).toContain(scope.file);
  });

  it('is safe to run again', () => {
    migrate();
    // Positive control: the first run removed it and said so.
    expect(notesOf(at.said, 'notices.migration.combatSwitchLeft.one')).toHaveLength(1);
    at.said.length = 0;
    migrate();
    expect(notesOf(at.said, 'notices.migration.combatSwitchLeft.one')).toHaveLength(0);
    expect(combatOf(at.home.options)?.['enabled']).toBeUndefined();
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
    fs.mkdirSync(at.home.globalDir, { recursive: true });
    fs.writeFileSync(at.home.options, OPTIONS_WITH, 'utf8');
  });

  it('goes from the options file, leaving the rest of the block', () => {
    migrate();
    const combat = (
      parse(fs.readFileSync(at.home.options, 'utf8')).automation as
        Record<string, unknown> | undefined
    )?.['combat'] as Record<string, unknown>;
    expect(combat['maxFightCost']).toBeUndefined();
    expect(combat['engage']).toBe('hostile');
  });

  it('goes from a character that had been given one by hand', () => {
    const scope = at.home.profile('main');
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
    expect(fs.readFileSync(at.home.options, 'utf8')).toContain(
      '# Swing at what the realm says would attack anyway.'
    );
  });

  it('says so, naming files', () => {
    migrate();
    const said_ = at.said.join('\n');
    expect(notesOf(at.said, 'notices.migration.fightCostDropped.one')).toHaveLength(1);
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
    fs.mkdirSync(at.home.globalDir, { recursive: true });
    fs.writeFileSync(at.home.options, OPTIONS_WITH, 'utf8');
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
    const ui = parse(fs.readFileSync(at.home.options, 'utf8')).ui as Record<string, unknown>;
    expect(ui['showDiagnostics']).toBeUndefined();
    expect(ui['showHud']).toBe(true);
  });

  it('goes from a character that had been given one by hand', () => {
    const scope = at.home.profile('main');
    fs.mkdirSync(scope.dir, { recursive: true });
    fs.writeFileSync(scope.file, 'ui:\n  showDiagnostics: true\n', 'utf8');
    migrate();
    // The block held nothing else, so it goes rather than sitting there empty
    // and reading as a setting somebody meant to fill in.
    expect(parse(fs.readFileSync(scope.file, 'utf8')).ui).toBeUndefined();
  });

  it('keeps the comments, which are the documentation', () => {
    migrate();
    expect(fs.readFileSync(at.home.options, 'utf8')).toContain(
      '# Show the HUD rail beside the console.'
    );
  });

  it('says so, naming files', () => {
    migrate();
    const said_ = at.said.join('\n');
    expect(notesOf(at.said, 'notices.migration.diagnosticsPreferenceDropped.one')).toHaveLength(1);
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
        'notices.migration.diagnosticsPreferenceDropped.one',
        'notices.migration.diagnosticsPreferenceDropped.many'
      )
    ).toEqual([]);
  });

  it('leaves a file that never had it alone', () => {
    fs.writeFileSync(at.home.options, 'ui:\n  showHud: true\n', 'utf8');
    migrate();
    expect(
      notesOf(
        at.said,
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
      fs.writeFileSync(at.home.options, SHIPPED, 'utf8');
      migrate();
      const after = fs.readFileSync(at.home.options, 'utf8');
      expect(after).not.toContain('showDiagnostics');
      expect(after).toContain('# Toggle it from the command palette without editing this.');
      expect(after).toContain('# Show the Vitals and Room cards once you are in the realm.');
      // `yaml` writes `#` straight onto what follows, so the space matters.
      expect(after).not.toMatch(/#\S/);
    });

    it('goes even once the key itself has already been removed', () => {
      // The two halves ran in separate launches for the one file this shipped
      // against, so the comment sweep cannot depend on the key still being there.
      fs.writeFileSync(at.home.options, SHIPPED.replace('showHud: true', 'showHud: true'), 'utf8');
      migrate();
      migrate();
      expect(fs.readFileSync(at.home.options, 'utf8')).not.toContain('showDiagnostics');
    });

    it('leaves a sentence somebody wrote themselves alone', () => {
      const mine = 'ui:\n  # I turned showDiagnostics on to watch the wire.\n  showHud: true\n';
      fs.writeFileSync(at.home.options, mine, 'utf8');
      migrate();
      expect(fs.readFileSync(at.home.options, 'utf8')).toContain(
        '# I turned showDiagnostics on to watch the wire.'
      );
    });

    it('is safe to run again', () => {
      fs.writeFileSync(at.home.options, SHIPPED, 'utf8');
      migrate();
      const after = fs.readFileSync(at.home.options, 'utf8');
      migrate();
      expect(fs.readFileSync(at.home.options, 'utf8')).toBe(after);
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
    at.said = [];
    reads = 0;
    migrateHome({
      home: at.home,
      legacyOptions: [],
      loopShelf: () => {
        reads += 1;
        return SHELF;
      },
      note: (message) => at.said.push(message)
    });
  }

  function write(file: string, body: string): void {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, body, 'utf8');
  }

  const nameIn = (file: string): unknown =>
    (parse(fs.readFileSync(file, 'utf8')) as { name: string }).name;

  it('renames it, keeping the file and what is written above it', () => {
    const file = path.join(at.home.profile('vaelor').loops, 'slime-beast.yaml');
    write(file, COPIED);

    migrateWithShelf();

    expect(nameIn(file)).toBe('Goblin caves: Slime Beast Loop');
    // The comments are the documentation; a rename must not cost them.
    expect(fs.readFileSync(file, 'utf8')).toContain('# Written by the client');
    expect(at.said.join(' ')).toContain('Goblin caves: Slime Beast Loop');
  });

  /*
   * Matched on the places *and* the area, so a loop somebody wrote themselves
   * keeps the name they gave it even when it happens to walk the same rooms.
   * The name is exactly what changed, so it cannot be the thing matched on --
   * but a name a person chose does not carry the shelf's area in front of it.
   */
  it('leaves a loop the player named alone', () => {
    const file = path.join(at.home.globalLoops, 'mine.yaml');
    write(
      file,
      "name: My gnoll grind\nstops:\n  - 'Huge Cave, Refuse Pit 1/1765'\n  - 'Huge Cave 1/1764'\n"
    );

    migrateWithShelf();

    expect(nameIn(file)).toBe('My gnoll grind');
    expect(at.said).toEqual([]);
  });

  it('leaves a loop that walks somewhere else alone', () => {
    const file = path.join(at.home.server('greatermud').loops, 'elsewhere.yaml');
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
    const old = path.join(at.home.profile('vaelor').loops, 'slime-beast.yaml');
    const again = path.join(at.home.profile('vaelor').loops, 'slime-beast-loop.yaml');
    write(old, COPIED);
    write(again, COPIED.replace('Slime Beast-1 1765', 'Slime Beast Loop'));

    migrateWithShelf();

    expect(nameIn(old)).toBe('Goblin caves: Slime Beast-1 1765');
    expect(notesOf(at.said, 'notices.migration.loopsRenameTaken.one')).toHaveLength(1);
    expect(at.said.join(' ')).toContain('slime-beast.yaml');
    // The positive control: the same loop alone in another folder is renamed.
    const elsewhere = path.join(at.home.globalLoops, 'slime-beast.yaml');
    write(elsewhere, COPIED);
    migrateWithShelf();
    expect(nameIn(elsewhere)).toBe('Goblin caves: Slime Beast Loop');
  });

  it('does not read four hundred loops for a client that has copied none', () => {
    migrateWithShelf();
    expect(reads).toBe(0);
    expect(at.said).toEqual([]);
  });

  it('is idempotent: a second run finds nothing left to rename', () => {
    const file = path.join(at.home.profile('vaelor').loops, 'slime-beast.yaml');
    write(file, COPIED);

    migrateWithShelf();
    migrateWithShelf();

    expect(at.said).toEqual([]);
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
    (parse(fs.readFileSync(at.home.internal, 'utf8')) as { toolbar: { pinned: string[] } }).toolbar
      .pinned;

  beforeEach(() => {
    fs.mkdirSync(path.dirname(at.home.internal), { recursive: true });
    fs.writeFileSync(at.home.internal, INTERNAL, 'utf8');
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
      // Go To a Room goes in ahead of the shelf (`pinTheGoToButton`).
      'route:open',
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
    expect(notesOf(at.said, 'notices.migration.loopShelfPinned')).toHaveLength(1);
  });

  /* The user's own comments are why this goes through `parseDocument` rather
     than a parse-and-rewrite. */
  it('keeps the notes the user wrote in it', () => {
    migrate();
    expect(fs.readFileSync(at.home.internal, 'utf8')).toContain("The user's own note");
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
    fs.writeFileSync(at.home.internal, 'toolbar:\n  pinned:\n    - connect\n', 'utf8');
    migrate();
    // The shelf goes to the front — its own anchor, `loot`, is not on this row
    // — the gear button lands after `connect`, which is, and back has no
    // `move:toggle` to sit beside so it goes on the end. The bless switch has
    // none of its neighbours here either, and runs last, so it takes the front.
    expect(pinned()).toEqual([
      'autoBless',
      'autoRest',
      'route:open',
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
    fs.writeFileSync(at.home.internal, 'terminal:\n  scrollback: 5000\n', 'utf8');
    migrate();
    expect(fs.readFileSync(at.home.internal, 'utf8')).toBe('terminal:\n  scrollback: 5000\n');
  });
});

/*
 * `GMUD (5X)` shipped as the default realm for two days and was seeded onto
 * disks; it left the distribution on 2026-09-05, and this takes it back off
 * the disks it was put on -- but only where there is provably nothing of the
 * player's in the directory.
 */
describe('the realm that left the distribution', () => {
  const gmud = (): string => path.join(at.home.serversDir, 'gmud-5x', 'server.yaml');

  const seeded = (body = 'name: GMUD (5X)\nhost: 70.176.151.219\nport: 2427\n'): void => {
    fs.mkdirSync(path.join(at.home.serversDir, 'gmud-5x'), { recursive: true });
    fs.writeFileSync(gmud(), body, 'utf8');
  };

  const character = (id: string, realm: string): void => {
    fs.mkdirSync(at.home.profile(id).dir, { recursive: true });
    fs.writeFileSync(at.home.profile(id).file, `server: ${realm}\n`, 'utf8');
  };

  it('removes the copy the client seeded, and says so', () => {
    seeded();
    migrate();

    expect(fs.existsSync(path.dirname(gmud()))).toBe(false);
    // Said out loud, like everything else that touches somebody's files.
    expect(at.said.join(' ')).toContain('GMUD (5X)');
  });

  it('runs twice, and the second time has nothing to say', () => {
    seeded();
    migrate();
    migrate();
    expect(at.said).toEqual([]);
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
    fs.mkdirSync(path.join(at.home.serversDir, 'gmud-5x', 'loops'), { recursive: true });
    fs.writeFileSync(
      path.join(at.home.serversDir, 'gmud-5x', 'loops', 'sewers.yaml'),
      'name: Sewers\nstops: []\n',
      'utf8'
    );
    migrate();

    // A loop is a fact about the realm and may be the only copy of an
    // evening's work: a removed realm keeps its loops.
    expect(fs.existsSync(gmud())).toBe(true);
    expect(fs.existsSync(path.join(at.home.serversDir, 'gmud-5x', 'loops', 'sewers.yaml'))).toBe(
      true
    );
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
    expect(at.said.join(' ')).not.toContain('GMUD (5X)');
  });

  it('leaves it alone rather than reading past a character file it cannot parse', () => {
    seeded();
    fs.mkdirSync(at.home.profile('broken').dir, { recursive: true });
    fs.writeFileSync(at.home.profile('broken').file, 'server: [unclosed\n', 'utf8');
    migrate();
    // An unreadable character file may be the character that plays here.
    expect(fs.existsSync(gmud())).toBe(true);
  });

  it('leaves a home that never had it alone', () => {
    character('thorn', 'Paradigm Game 1 PVE');
    migrate();
    expect(at.said.join(' ')).not.toContain('GMUD (5X)');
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
    fs.mkdirSync(path.dirname(at.home.options), { recursive: true });
    fs.writeFileSync(at.home.options, ENTRY, 'utf8');
  });

  /* Before the closing look, where the shipped list put it, so the last thing
     the probe left on screen was the room rather than a balance. The look
     itself is gone by the end of the pass — `stoppedAnnouncingTheLook` runs
     after this one — so what is asserted here is the order the two steps
     leave: `bank` last, and no `l` behind it. */
  it('adds it before the look that ends the probe', () => {
    migrate();
    expect(probe(at.home.options)).toEqual(['rm', 'st', 'i', 'exp', 'sc', 'gb', 'bank']);
  });

  it('appends when the list does not end with a look', () => {
    fs.writeFileSync(at.home.options, 'automation:\n  onEnterRealm:\n    - rm\n    - st\n', 'utf8');
    migrate();
    expect(probe(at.home.options)).toEqual(['rm', 'st', 'bank']);
  });

  /* Every character's own file too: a profile overlay states its own list, and
     one left behind is a character whose vault is never read on the way in. */
  it('reaches a character that states its own probe', () => {
    const profile = at.home.profile('vaelor');
    fs.mkdirSync(profile.dir, { recursive: true });
    fs.writeFileSync(profile.file, 'automation:\n  onEnterRealm:\n    - rm\n    - l\n', 'utf8');
    migrate();
    expect(probe(profile.file)).toEqual(['rm', 'bank']);
  });

  it('says so, naming the files and no values', () => {
    migrate();
    expect(notesOf(at.said, 'notices.migration.bankAskedOnEntry.one')).toHaveLength(1);
  });

  /* The user's own comments are why this goes through `parseDocument`. */
  it('keeps the notes the user wrote in it', () => {
    migrate();
    expect(fs.readFileSync(at.home.options, 'utf8')).toContain("The user's own note");
  });

  /* Idempotent: the migration runs on every launch, and a second pass must not
     file a second copy of the command. */
  it('does nothing on a second run', () => {
    migrate();
    migrate();
    expect(probe(at.home.options).filter((c) => c === 'bank')).toHaveLength(1);
  });

  it('leaves a file that states no entry probe alone', () => {
    fs.writeFileSync(at.home.options, 'automation:\n  enabled: true\n', 'utf8');
    migrate();
    // Other steps may state their own new blocks in this file; what this one
    // must not do is invent an entry probe to add `bank` to.
    const read = parse(fs.readFileSync(at.home.options, 'utf8')) as {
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
    (
      parse(fs.readFileSync(at.home.internal, 'utf8')) as {
        tuning: { view: Record<string, number> };
      }
    ).tuning.view['talkFollowResumeMs'];

  beforeEach(() => {
    fs.mkdirSync(path.dirname(at.home.internal), { recursive: true });
  });

  it('carries the old default forward to the new one', () => {
    fs.writeFileSync(at.home.internal, 'tuning:\n  view:\n    talkFollowResumeMs: 15000\n', 'utf8');
    migrate();
    expect(held()).toBe(DEFAULT_INTERNAL.tuning.view.talkFollowResumeMs);
    expect(notesOf(at.said, 'notices.migration.talkHold')).toHaveLength(1);
  });

  /* A figure somebody tuned is their answer, not a stale default. */
  it('leaves a figure the player chose alone', () => {
    fs.writeFileSync(at.home.internal, 'tuning:\n  view:\n    talkFollowResumeMs: 5000\n', 'utf8');
    migrate();
    expect(held()).toBe(5000);
  });
});

describe("the debug window's trace", () => {
  const held = (): unknown =>
    (
      parse(fs.readFileSync(at.home.internal, 'utf8')) as {
        tuning: { session: Record<string, number> };
      }
    ).tuning.session['debugLogLimit'];

  beforeEach(() => {
    fs.mkdirSync(path.dirname(at.home.internal), { recursive: true });
  });

  it('carries the old default forward to the new one', () => {
    fs.writeFileSync(at.home.internal, 'tuning:\n  session:\n    debugLogLimit: 4000\n', 'utf8');
    migrate();
    expect(held()).toBe(DEFAULT_INTERNAL.tuning.session.debugLogLimit);
    expect(notesOf(at.said, 'notices.migration.debugTrace')).toHaveLength(1);
  });

  it('leaves a figure the player chose alone', () => {
    fs.writeFileSync(at.home.internal, 'tuning:\n  session:\n    debugLogLimit: 2000\n', 'utf8');
    migrate();
    expect(held()).toBe(2000);
    expect(notesOf(at.said, 'notices.migration.debugTrace')).toHaveLength(0);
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
    (
      parse(fs.readFileSync(at.home.internal, 'utf8')) as {
        tuning: { files: Record<string, number> };
      }
    ).tuning.files['pollIntervalMs'];

  beforeEach(() => {
    fs.mkdirSync(path.dirname(at.home.internal), { recursive: true });
  });

  it('carries the old default and its paragraph forward to the template', () => {
    const old =
      'tuning:\n  files:\n    # One listing twice a second costs nothing.\n    pollIntervalMs: 500\n';
    fs.writeFileSync(at.home.internal, old, 'utf8');
    migrate(true);
    expect(held()).toBe(DEFAULT_INTERNAL.tuning.files.pollIntervalMs);
    const shipped = paragraphIn(fs.readFileSync('resources/config/internal.yaml', 'utf8'));
    expect(shipped).toBeTypeOf('string');
    expect(paragraphIn(fs.readFileSync(at.home.internal, 'utf8'))).toBe(shipped);
    expect(notesOf(at.said, 'notices.migration.filePollFallback')).toHaveLength(1);
  });

  it('leaves a figure the player chose alone', () => {
    fs.writeFileSync(at.home.internal, 'tuning:\n  files:\n    pollIntervalMs: 60000\n', 'utf8');
    migrate(true);
    expect(held()).toBe(60000);
    expect(notesOf(at.said, 'notices.migration.filePollFallback')).toHaveLength(0);
  });
});

/*
 * Both files are written whole and with nine characters were always owed:
 * 1.18 MB nine times a minute and 528 KB eleven on the hosted client, whose
 * own file stated the old 5 s and so kept it when the default moved.
 */
describe('the lore and player files, written a minute after a change', () => {
  const OLD = `tuning:
  records:
    findLimit: 2000

    # How long learned monster health waits before it is written.
    loreSaveDelayMs: 5000

    # How long a change to the player book waits before it is written.
    playersSaveDelayMs: 5000
`;
  const records = (): Record<string, number> =>
    (parse(fs.readFileSync(at.home.internal, 'utf8')) as { tuning: { records: never } }).tuning
      .records;
  /** The paragraph above one key of `tuning.records`. */
  const paragraphOf = (text: string, name: string): unknown => {
    const map = parseDocument(text).getIn(['tuning', 'records'], true);
    if (!isMap(map)) return undefined;
    const key = map.items.find((item) => isScalar(item.key) && item.key.value === name)?.key;
    return isScalar(key) ? key.commentBefore : undefined;
  };

  beforeEach(() => {
    fs.mkdirSync(path.dirname(at.home.internal), { recursive: true });
  });

  it('carries both old defaults and their paragraphs forward to the template', () => {
    fs.writeFileSync(at.home.internal, OLD, 'utf8');
    migrate(true);
    expect(records()).toMatchObject({
      findLimit: 2000,
      loreSaveDelayMs: DEFAULT_INTERNAL.tuning.records.loreSaveDelayMs,
      playersSaveDelayMs: DEFAULT_INTERNAL.tuning.records.playersSaveDelayMs
    });
    expect(DEFAULT_INTERNAL.tuning.records.loreSaveDelayMs).toBe(60_000);
    const template = fs.readFileSync('resources/config/internal.yaml', 'utf8');
    const now = fs.readFileSync(at.home.internal, 'utf8');
    for (const name of ['loreSaveDelayMs', 'playersSaveDelayMs']) {
      expect(paragraphOf(template, name)).toBeTypeOf('string');
      expect(paragraphOf(now, name)).toBe(paragraphOf(template, name));
    }
    expect(notesOf(at.said, 'notices.migration.recordFilesWait')).toHaveLength(1);

    // A second launch finds nothing to move.
    migrate(true);
    expect(notesOf(at.said, 'notices.migration.recordFilesWait')).toHaveLength(0);
  });

  it('moves the one under its shipped paragraph, and leaves the one under a paragraph the player wrote', () => {
    fs.writeFileSync(
      at.home.internal,
      OLD.replace('# How long a change to the player book waits before it is written.', '# Mine.'),
      'utf8'
    );
    migrate(true);
    // Positive control: the step ran and moved the key still under the shipped paragraph.
    expect(records()).toMatchObject({ loreSaveDelayMs: 60000, playersSaveDelayMs: 5000 });
    expect(paragraphOf(fs.readFileSync(at.home.internal, 'utf8'), 'playersSaveDelayMs')).toBe(
      ' Mine.'
    );
    expect(notesOf(at.said, 'notices.migration.recordFilesWait')).toHaveLength(1);
  });

  it('leaves a figure the player chose, and one set back to 5 seconds after the move', () => {
    fs.writeFileSync(
      at.home.internal,
      OLD.replace('loreSaveDelayMs: 5000', 'loreSaveDelayMs: 15000'),
      'utf8'
    );
    migrate(true);
    expect(records()).toMatchObject({ loreSaveDelayMs: 15000, playersSaveDelayMs: 60000 });
    expect(notesOf(at.said, 'notices.migration.recordFilesWait')).toHaveLength(1);

    // Set back by hand under the paragraph the move left: it stays, and nothing is said.
    const moved = fs.readFileSync(at.home.internal, 'utf8');
    fs.writeFileSync(
      at.home.internal,
      moved.replace('playersSaveDelayMs: 60000', 'playersSaveDelayMs: 5000'),
      'utf8'
    );
    migrate(true);
    expect(records()).toMatchObject({ loreSaveDelayMs: 15000, playersSaveDelayMs: 5000 });
    expect(notesOf(at.said, 'notices.migration.recordFilesWait')).toHaveLength(0);
  });
});

/** `palette.pinned` was a list per section until the sections changed (2026-12-24). */
describe('the palette pins, in one list', () => {
  const OLD = `# Which commands the palette pins, matched against the group.
palette:
  pinned:
    character:
      - settings
    navigate:
      - route
      - 'loop:*'
      - 'move:stop'
    # Nothing in View.
    layout:
      - 'pane:*'
      - 'cards:reset'
toolbar:
  pinned:
    - connect
`;
  const pins = (): unknown =>
    (parse(fs.readFileSync(at.home.internal, 'utf8')) as { palette: { pinned: unknown } }).palette
      .pinned;
  const said = (): number => notesOf(at.said, 'notices.migration.palettePins').length;
  const start = (text: string): void => {
    fs.mkdirSync(path.dirname(at.home.internal), { recursive: true });
    fs.writeFileSync(at.home.internal, text, 'utf8');
    migrate(true);
  };

  it('takes the new list and its paragraph where the file states what shipped, once', () => {
    start(OLD);
    expect(pins()).toEqual(DEFAULT_INTERNAL.palette.pinned);
    expect(said()).toBe(1);
    const text = fs.readFileSync(at.home.internal, 'utf8');
    expect(text).not.toContain('matched against the group');
    expect(text).toContain('lists under Pinned');
    migrate(true);
    expect(said()).toBe(0);
  });

  it('keeps what the player listed, in order, under the names the commands have now', () => {
    start(OLD.replace('      - settings\n', '      - settings\n      - tabside\n'));
    expect(pins()).toEqual([
      'settings',
      'tabside:*',
      'route',
      'loop:*',
      'move:stop',
      'pane:*',
      'cards:reset'
    ]);
  });

  it('leaves a list already flat alone', () => {
    start("palette:\n  pinned:\n    - 'loop:*'\n");
    expect(pins()).toEqual(['loop:*']);
    expect(said()).toBe(0);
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
    (parse(fs.readFileSync(at.home.internal, 'utf8')) as { toolbar: { pinned: string[] } }).toolbar
      .pinned;

  beforeEach(() => {
    fs.mkdirSync(path.dirname(at.home.internal), { recursive: true });
    fs.writeFileSync(at.home.internal, ROW, 'utf8');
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
      'route:open',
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
      parse(fs.readFileSync(at.home.internal, 'utf8')) as {
        tuning: { walk: Record<string, number> };
      }
    ).tuning.walk;
    expect(walk['trailSteps']).toBe(DEFAULT_INTERNAL.tuning.walk.trailSteps);
    expect(walk['recentSteps']).toBe(DEFAULT_INTERNAL.tuning.walk.recentSteps);
  });

  it('leaves a row that already has it alone', () => {
    fs.writeFileSync(at.home.internal, "toolbar:\n  pinned:\n    - 'move:back'\n", 'utf8');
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
    (parse(fs.readFileSync(at.home.internal, 'utf8')) as { toolbar: { pinned: string[] } }).toolbar
      .pinned;

  beforeEach(() => {
    fs.mkdirSync(path.dirname(at.home.internal), { recursive: true });
    fs.writeFileSync(at.home.internal, ROW, 'utf8');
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
      'route:open',
      'loop:open',
      'move:back',
      'runBetweenRounds'
    ]);
  });

  it('says so, because a toolbar that changed silently is one nobody trusts', () => {
    migrate();
    expect(notesOf(at.said, 'notices.migration.gearButtonPinned')).toHaveLength(1);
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
    fs.writeFileSync(at.home.internal, 'toolbar:\n  pinned:\n    - combat\n', 'utf8');
    migrate();
    expect(pinned()).toEqual([
      'gear:restore',
      'route:open',
      'loop:open',
      'combat',
      'autoBless',
      'autoRest',
      'move:back',
      'runBetweenRounds'
    ]);
  });

  it('leaves a file that states no toolbar alone', () => {
    fs.writeFileSync(at.home.internal, 'terminal:\n  scrollback: 5000\n', 'utf8');
    migrate();
    expect(fs.readFileSync(at.home.internal, 'utf8')).toBe('terminal:\n  scrollback: 5000\n');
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
    (parse(fs.readFileSync(at.home.internal, 'utf8')) as { toolbar: { pinned: string[] } }).toolbar
      .pinned;

  beforeEach(() => {
    fs.mkdirSync(path.dirname(at.home.internal), { recursive: true });
    fs.writeFileSync(at.home.internal, ROW, 'utf8');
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
      'route:open',
      'loop:open',
      'move:toggle',
      'move:back',
      'runBetweenRounds'
    ]);
  });

  it('says so', () => {
    migrate();
    expect(notesOf(at.said, 'notices.migration.blessSwitchPinned')).toHaveLength(1);
  });

  it('does nothing on a second run', () => {
    migrate();
    migrate();
    expect((pinned() as string[]).filter((id) => id === 'autoBless')).toHaveLength(1);
  });

  /* A curated row keeps its own order: the switch lands after the nearest of
     the neighbours the shipped row gives it, else at the front. */
  it('goes to the front of a row with none of its neighbours on it', () => {
    fs.writeFileSync(at.home.internal, "toolbar:\n  pinned:\n    - 'loop:open'\n", 'utf8');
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
    (
      parse(fs.readFileSync(at.home.internal, 'utf8')) as {
        tuning: { walk: Record<string, number> };
      }
    ).tuning.walk;

  beforeEach(() => {
    fs.mkdirSync(path.dirname(at.home.internal), { recursive: true });
    fs.writeFileSync(at.home.internal, WALK, 'utf8');
  });

  /* Beside `maxHolds`, where the shipped file puts it, so a migrated tuning
     file reads as a fresh one. */
  it('writes it in beside the hold budget, and keeps the rest', () => {
    migrate();
    expect(Object.keys(walk())).toEqual([
      'holdMs',
      'maxHolds',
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
      // How long the step after a trap waits for what it took to be read.
      'trapReadMs',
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
    expect(fs.readFileSync(at.home.internal, 'utf8')).toContain('A note the user wrote');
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
    expect(fs.readFileSync(at.home.internal, 'utf8')).toContain('The statistic is the slowest');
  });

  /*
   * A file migrated before the deadline became a measurement states the
   * interval already, with a comment explaining it as the whole deadline. The
   * key stays and its meaning has moved, so the stale explanation is replaced
   * rather than left standing beside a figure that no longer works that way.
   */
  it('restates an interval whose comment still explains the old meaning', () => {
    fs.writeFileSync(
      at.home.internal,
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
    const text = fs.readFileSync(at.home.internal, 'utf8');
    expect(walk()).toEqual({
      holdMs: 1500,
      nudgeAfterMs: 1000,
      nudgeSamples: 5,
      searchRetryMs: DEFAULT_INTERNAL.tuning.walk.searchRetryMs,
      searchSayEveryMs: DEFAULT_INTERNAL.tuning.walk.searchSayEveryMs,
      searchRecheckEvery: DEFAULT_INTERNAL.tuning.walk.searchRecheckEvery,
      trailSteps: DEFAULT_INTERNAL.tuning.walk.trailSteps,
      lightWaitMs: DEFAULT_INTERNAL.tuning.walk.lightWaitMs,
      followSettleMs: DEFAULT_INTERNAL.tuning.walk.followSettleMs,
      trapReadMs: DEFAULT_INTERNAL.tuning.walk.trapReadMs,
      errandAskMs: DEFAULT_INTERNAL.tuning.walk.errandAskMs,
      handoverDelayMs: DEFAULT_INTERNAL.tuning.walk.handoverDelayMs,
      leverErrandDepth: DEFAULT_INTERNAL.tuning.walk.leverErrandDepth
    });
    expect(text).toContain("longer than this realm's own slowest answer");
    expect(text).not.toContain('so this is already the');
  });

  it('leaves a stated window alone', () => {
    fs.writeFileSync(at.home.internal, 'tuning:\n  walk:\n    nudgeSamples: 12\n', 'utf8');
    migrate();
    expect(walk()['nudgeSamples']).toBe(12);
  });

  it('says so, because a figure that governs behaviour has to be findable', () => {
    migrate();
    expect(notesOf(at.said, 'notices.migration.nudgeWindowStated')).toHaveLength(1);
  });

  /* Idempotent: the migration runs on every launch. */
  it('does nothing on a second run', () => {
    migrate();
    const after = fs.readFileSync(at.home.internal, 'utf8');
    migrate();
    expect(fs.readFileSync(at.home.internal, 'utf8')).toBe(after);
  });

  /* A figure the user has already set is their answer, not this one's. */
  it('leaves a stated interval alone', () => {
    fs.writeFileSync(at.home.internal, 'tuning:\n  walk:\n    nudgeAfterMs: 2500\n', 'utf8');
    migrate();
    expect(walk()['nudgeAfterMs']).toBe(2500);
  });

  it('leaves a file that states no walk block alone', () => {
    fs.writeFileSync(at.home.internal, 'terminal:\n  scrollback: 5000\n', 'utf8');
    migrate();
    expect(fs.readFileSync(at.home.internal, 'utf8')).toBe('terminal:\n  scrollback: 5000\n');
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
    (
      parse(fs.readFileSync(at.home.internal, 'utf8')) as {
        tuning: { walk: Record<string, number> };
      }
    ).tuning.walk;

  beforeEach(() => {
    fs.mkdirSync(path.dirname(at.home.internal), { recursive: true });
    fs.writeFileSync(at.home.internal, WALK, 'utf8');
  });

  /* Beside the other hold's bound, where the shipped file puts it. */
  it('writes it in beside the condition wait, in the template’s words', () => {
    migrate();
    expect(walk()['lightWaitMs']).toBe(DEFAULT_INTERNAL.tuning.walk.lightWaitMs);
    const text = fs.readFileSync(at.home.internal, 'utf8');
    expect(text.indexOf('lightWaitMs')).toBeGreaterThan(text.indexOf('heldFallbackMs'));
    expect(text.indexOf('lightWaitMs')).toBeLessThan(text.indexOf('nudgeAfterMs'));
    expect(text).toContain('too dark to read');
  });

  it('says so, because a figure that governs behaviour has to be findable', () => {
    migrate();
    expect(notesOf(at.said, 'notices.migration.lightWaitStated')).toHaveLength(1);
  });

  /* Idempotent: the migration runs on every launch. */
  it('does nothing on a second run', () => {
    migrate();
    const after = fs.readFileSync(at.home.internal, 'utf8');
    migrate();
    expect(fs.readFileSync(at.home.internal, 'utf8')).toBe(after);
  });

  /* A figure the user has already set is their answer, not this one's. */
  it('leaves a stated wait alone', () => {
    fs.writeFileSync(at.home.internal, 'tuning:\n  walk:\n    lightWaitMs: 2500\n', 'utf8');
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
    (
      parse(fs.readFileSync(at.home.internal, 'utf8')) as {
        tuning: { parse: Record<string, number> };
      }
    ).tuning.parse;

  beforeEach(() => {
    fs.mkdirSync(path.dirname(at.home.internal), { recursive: true });
    fs.writeFileSync(at.home.internal, PARSE, 'utf8');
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
    expect(fs.readFileSync(at.home.internal, 'utf8')).toContain('A note the user wrote');
  });

  it('says so, because a figure that governs behaviour has to be findable', () => {
    migrate();
    expect(notesOf(at.said, 'notices.migration.rosterCapStated')).toHaveLength(1);
  });

  it('does nothing on a second run', () => {
    migrate();
    const after = fs.readFileSync(at.home.internal, 'utf8');
    migrate();
    expect(fs.readFileSync(at.home.internal, 'utf8')).toBe(after);
  });

  it('leaves a stated cap alone', () => {
    fs.writeFileSync(at.home.internal, 'tuning:\n  parse:\n    rosterLines: 90\n', 'utf8');
    migrate();
    expect(block()['rosterLines']).toBe(90);
  });

  it('leaves a file that states no parse block alone', () => {
    fs.writeFileSync(at.home.internal, 'terminal:\n  scrollback: 5000\n', 'utf8');
    migrate();
    expect(fs.readFileSync(at.home.internal, 'utf8')).toBe('terminal:\n  scrollback: 5000\n');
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
    (
      parse(fs.readFileSync(at.home.internal, 'utf8')) as {
        tuning: { view: Record<string, number> };
      }
    ).tuning.view;

  beforeEach(() => {
    fs.mkdirSync(path.dirname(at.home.internal), { recursive: true });
    fs.writeFileSync(at.home.internal, VIEW, 'utf8');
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
    fs.writeFileSync(at.home.internal, 'tuning:\n  view:\n    mapRoomPixels: 88\n', 'utf8');
    migrate();
    expect(view()['mapRoomPixelsSparse']).toBe(40);
    expect(notesOf(at.said, 'notices.migration.mapDensityStated')).toHaveLength(1);
  });

  /* Todo 130: every map places the whole flat region and asks for the window it shows. */
  it('drops the radius bounds and states the window margin and the zoom floor', () => {
    migrate();
    const keys = Object.keys(view());
    expect(keys).not.toContain('mapRadiusMin');
    expect(keys).not.toContain('mapRadiusMax');
    expect(view()['mapWindowMargin']).toBe(0.5);
    expect(view()['mapRoomPixelsFloor']).toBe(3);
    expect(view()['mapUnmeasuredReach']).toBe(2);
  });

  /* The user, 2026-12-06: the map zooms further out and in, in finer steps. */
  it('moves the shipped zoom floor and step, states the near end, and leaves chosen figures', () => {
    const stated = (floor: number, step: number): string =>
      `tuning:\n  view:\n    mapRoomPixelsFloor: ${floor}\n    mapZoomStepPercent: ${step}\n`;
    fs.writeFileSync(at.home.internal, stated(5, 25), 'utf8');
    migrate();
    expect(view()['mapRoomPixelsFloor']).toBe(3);
    expect(view()['mapZoomStepPercent']).toBe(18);
    expect(view()['mapRoomPixelsNear']).toBe(56);
    expect(view()['mapShapePixels']).toBe(5);
    fs.writeFileSync(at.home.internal, stated(4, 30), 'utf8');
    migrate();
    expect(view()['mapRoomPixelsFloor']).toBe(4);
    expect(view()['mapZoomStepPercent']).toBe(30);
  });

  it('raises the shipped room cap to the safety ceiling, and leaves a chosen one', () => {
    const world = (): Record<string, number> =>
      (
        parse(fs.readFileSync(at.home.internal, 'utf8')) as {
          tuning: { world: Record<string, number> };
        }
      ).tuning.world;
    fs.writeFileSync(at.home.internal, 'tuning:\n  world:\n    mapCells: 200\n', 'utf8');
    migrate();
    expect(world()['mapCells']).toBe(20_000);
    fs.writeFileSync(at.home.internal, 'tuning:\n  world:\n    mapCells: 900\n', 'utf8');
    migrate();
    expect(world()['mapCells']).toBe(900);
  });

  it('does nothing on a second run', () => {
    migrate();
    const after = fs.readFileSync(at.home.internal, 'utf8');
    migrate();
    expect(fs.readFileSync(at.home.internal, 'utf8')).toBe(after);
  });

  it('leaves a file that states no view block alone', () => {
    fs.writeFileSync(at.home.internal, 'terminal:\n  scrollback: 5000\n', 'utf8');
    migrate();
    expect(fs.readFileSync(at.home.internal, 'utf8')).toBe('terminal:\n  scrollback: 5000\n');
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
    fs.mkdirSync(at.home.globalDir, { recursive: true });
    fs.writeFileSync(at.home.options, ON, 'utf8');
  });

  const remotes = (file = at.home.options) =>
    parse(fs.readFileSync(file, 'utf8')).automation.remotes;

  it('renames the block and keeps the switch', () => {
    migrate();
    expect(parse(fs.readFileSync(at.home.options, 'utf8')).automation.peers).toBeUndefined();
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
    const scope = at.home.profile('sparse');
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
    const scope = at.home.profile('noted');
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
    const after = fs.readFileSync(at.home.options, 'utf8');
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
    expect(notesOf(at.said, 'notices.migration.remotes.partyGroundDropped')).toHaveLength(1);
  });

  it('carries a trusted gang across as the gang list', () => {
    fs.writeFileSync(
      at.home.options,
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
    fs.writeFileSync(at.home.options, 'automation:\n  peers:\n    enabled: false\n', 'utf8');
    migrate();
    // `statedTheAutoJoin` runs behind this one and states its key into
    // the block it just produced, which is the whole point of running it after.
    expect(remotes()).toEqual({
      enabled: false,
      autoJoin: false,
      maxGets: DEFAULT_CONFIG.automation.remotes.maxGets,
      allowRelogAndPanic: false
    });
  });

  it('does the same for a character', () => {
    const scope = at.home.profile('main');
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
    expect(fs.readFileSync(at.home.options, 'utf8')).toContain(
      "# Answer other players' @ commands."
    );
  });

  it('says so, naming files', () => {
    migrate();
    const said_ = at.said.join('\n');
    expect(notesOf(at.said, 'notices.migration.remotes.one')).toHaveLength(1);
    expect(said_).toContain(at.home.options);
  });

  it('is safe to run again', () => {
    migrate();
    const after = fs.readFileSync(at.home.options, 'utf8');
    migrate();
    expect(fs.readFileSync(at.home.options, 'utf8')).toBe(after);
    expect(
      notesOf(at.said, 'notices.migration.remotes.one', 'notices.migration.remotes.many')
    ).toEqual([]);
  });

  /*
   * A file that has already been converted and then hand-edited back to having
   * both keys keeps the new one: the old is the dead key, and guessing which
   * the person meant is how a permission gets overwritten.
   */
  it('drops a leftover peers block beside an existing remotes one', () => {
    fs.writeFileSync(
      at.home.options,
      'automation:\n  peers:\n    enabled: true\n  remotes:\n    enabled: false\n',
      'utf8'
    );
    migrate();
    const automation = parse(fs.readFileSync(at.home.options, 'utf8')).automation;
    expect(automation.peers).toBeUndefined();
    expect(automation.remotes).toEqual({
      enabled: false,
      autoJoin: false,
      maxGets: DEFAULT_CONFIG.automation.remotes.maxGets,
      allowRelogAndPanic: false
    });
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
    fs.mkdirSync(at.home.globalDir, { recursive: true });
    fs.writeFileSync(at.home.options, OPTIONS_WITH, 'utf8');
  });

  it('loses its account and its autoconnect, and keeps the steps', () => {
    migrate();
    const written = parse(fs.readFileSync(at.home.options, 'utf8'));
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
    expect(fs.readFileSync(at.home.options, 'utf8')).toContain('# Where the client dials');
  });

  it('says so, naming the file and never the password', () => {
    migrate();
    const said_ = at.said.join('\n');
    expect(notesOf(at.said, 'notices.migration.anonymousConnectionDropped')).toHaveLength(1);
    expect(said_).toContain(at.home.options);
    expect(said_).not.toContain('secret-value');
    expect(said_).not.toContain('someone');
  });

  it('takes an emptied login block with it', () => {
    fs.writeFileSync(
      at.home.options,
      'connection:\n  host: orohost\n  login:\n    username: someone\n    password: x\n',
      'utf8'
    );
    migrate();
    expect(parse(fs.readFileSync(at.home.options, 'utf8')).connection).toEqual({ host: 'orohost' });
  });

  it('is safe to run again', () => {
    migrate();
    const after = fs.readFileSync(at.home.options, 'utf8');
    migrate();
    expect(fs.readFileSync(at.home.options, 'utf8')).toBe(after);
    expect(notesOf(at.said, 'notices.migration.anonymousConnectionDropped')).toEqual([]);
  });

  it('leaves a file that never had them alone', () => {
    fs.writeFileSync(
      at.home.options,
      'connection:\n  host: orohost\n  login:\n    steps: []\n',
      'utf8'
    );
    migrate();
    expect(notesOf(at.said, 'notices.migration.anonymousConnectionDropped')).toEqual([]);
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
    fs.mkdirSync(path.dirname(at.home.options), { recursive: true });
    fs.writeFileSync(at.home.options, ENTRY, 'utf8');
  });

  it('makes the idle command a bare Enter and drops the closing look', () => {
    migrate();
    const after = read(at.home.options).automation;
    expect(after.idle.command).toBe('');
    expect(after.onEnterRealm).toEqual(['rm', 'st', 'bank']);
  });

  /* Every character's own file too: a profile overlay states its own, and one
     left behind is a character still announcing itself every idle tick. */
  it('reaches a character that states its own', () => {
    const profile = at.home.profile('vaelor');
    fs.mkdirSync(profile.dir, { recursive: true });
    fs.writeFileSync(profile.file, 'automation:\n  idle:\n    command: look\n', 'utf8');
    migrate();
    expect(read(profile.file).automation.idle.command).toBe('');
  });

  /* Anything else there is a command somebody chose, and this is not the place
     to have an opinion about it. */
  it('leaves an idle command that is not a look alone', () => {
    fs.writeFileSync(at.home.options, 'automation:\n  idle:\n    command: exp\n', 'utf8');
    migrate();
    expect(read(at.home.options).automation.idle.command).toBe('exp');
  });

  /* Only a *trailing* look: one in the middle of the list was put there to
     separate two answers, and removing it changes what the console shows. */
  it('leaves a look in the middle of the entry probe alone', () => {
    fs.writeFileSync(
      at.home.options,
      'automation:\n  onEnterRealm:\n    - l\n    - bank\n    - st\n',
      'utf8'
    );
    migrate();
    expect(read(at.home.options).automation.onEnterRealm).toEqual(['l', 'bank', 'st']);
  });

  it('says so, naming the file and no values', () => {
    migrate();
    expect(at.said.join(' ')).toContain(at.home.options);
    expect(notesOf(at.said, 'notices.migration.lookNoLongerBroadcast.one')).toHaveLength(1);
  });

  /* The user's own comments are why this goes through `parseDocument`. */
  it('keeps the notes the user wrote in it, and is safe to run again', () => {
    migrate();
    const after = fs.readFileSync(at.home.options, 'utf8');
    expect(after).toContain("# The user's own note about the keep-alive.");
    migrate();
    expect(fs.readFileSync(at.home.options, 'utf8')).toBe(after);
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
    const scope = at.home.server(id);
    fs.mkdirSync(scope.dir, { recursive: true });
    fs.writeFileSync(scope.file, `name: ${name}\nhost: orohost\nport: 2427\n`, 'utf8');
    return scope.file;
  };

  const read = (file: string): Record<string, unknown> =>
    parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;

  beforeEach(() => {
    fs.mkdirSync(path.dirname(at.home.options), { recursive: true });
    fs.writeFileSync(at.home.options, 'connection:\n  host: orohost\n', 'utf8');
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
    expect(read(at.home.server('greatermud-local').file)['database']).toBe('/realms/paradigm.mdb');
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
      at.home.options,
      'connection:\n  host: orohost\nworld:\n  database: /realms/global.mdb\n',
      'utf8'
    );
    const stated = realm('greatermud-local', 'GreaterMUD (local)');
    const quiet = realm('greatermud-test', 'GreaterMUD (test)');
    profile('vaelor', 'server: GreaterMUD (local)\nworld:\n  database: /realms/paradigm.mdb\n');

    migrate();

    expect(read(stated)['database']).toBe('/realms/paradigm.mdb');
    expect(read(quiet)['database']).toBe('/realms/global.mdb');
    expect(read(at.home.options)['world']).toBeUndefined();
  });

  /* Nothing is overwritten: a realm that already names a map keeps it, and the
     character's copy is dropped rather than fought over. */
  it('leaves a realm that already states one alone', () => {
    const scope = at.home.server('greatermud-local');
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

    expect(notesOf(at.said, 'notices.migration.realmOwnsDatabase.one')).toHaveLength(1);
    expect(at.said.join(' ')).not.toContain('/realms/paradigm.mdb');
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
    expect(at.said).toEqual([]);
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
    const file = at.home.state('memory', `${who}.json`);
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
    expect(read(at.home.state('memory', 'realm-gmud.mdb.json'))).toEqual(['black plate leggings']);
    expect(
      notesOf(
        at.said,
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

    expect(read(at.home.state('memory', 'realm-gmud.mdb.json')).sort()).toEqual([
      'black plate boots',
      'eagle helm'
    ]);
  });

  /* Two realms are two records: the room numbers do not mean the same places. */
  it('keeps two realms apart', () => {
    wrote('vaelor', [stock('black plate boots')], 'gmud.mdb');
    wrote('other', [stock('bronze helm')], 'stock.mdb');
    migrate();

    expect(read(at.home.state('memory', 'realm-gmud.mdb.json'))).toEqual(['black plate boots']);
    expect(read(at.home.state('memory', 'realm-stock.mdb.json'))).toEqual(['bronze helm']);
  });

  /* Every mutation path is safely retryable — the standing rule. */
  it('does nothing the second time', () => {
    wrote('vaelor', [exit, stock('black plate leggings')]);
    migrate();
    const first = at.said.length;
    migrate();

    expect(at.said).toHaveLength(0);
    expect(first).toBeGreaterThan(0);
    expect(read(at.home.state('memory', 'realm-gmud.mdb.json'))).toEqual(['black plate leggings']);
  });

  it('says nothing when no character learned a shop', () => {
    wrote('vaelor', [exit]);
    migrate();
    expect(
      notesOf(
        at.said,
        'notices.migration.shopStockShared.one',
        'notices.migration.shopStockShared.many'
      )
    ).toEqual([]);
    expect(fs.existsSync(at.home.state('memory', 'realm-gmud.mdb.json'))).toBe(false);
  });
});

/*
 * The blocks and keys 2026-09-01 added, written into the file the player owns:
 * `reconcileWithTemplate` never reaches inside `automation:`, so without this
 * a setting the screens can edit was invisible in the file that documents it.
 */
describe('the conversation log stated in logging:', () => {
  const readLogging = (): Record<string, unknown> =>
    (parse(fs.readFileSync(at.home.options, 'utf8')) as { logging: Record<string, unknown> })
      .logging;

  beforeEach(() => {
    fs.mkdirSync(path.dirname(at.home.options), { recursive: true });
    fs.writeFileSync(
      at.home.options,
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
    const once = fs.readFileSync(at.home.options, 'utf8');
    expect(once).toContain('# My note.');
    expect(once).toContain("Talk card's conversation history");
    migrate();
    expect(fs.readFileSync(at.home.options, 'utf8')).toBe(once);
  });

  it('never overwrites a key the user already stated', () => {
    fs.writeFileSync(at.home.options, 'logging:\n  conversations: false\n', 'utf8');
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
    fs.mkdirSync(path.dirname(at.home.options), { recursive: true });
    fs.writeFileSync(at.home.options, body, 'utf8');
  };
  const safety = (): Record<string, Record<string, unknown>> =>
    (
      parse(fs.readFileSync(at.home.options, 'utf8')) as {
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
        at.said,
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
    expect(fs.readFileSync(at.home.options, 'utf8')).toContain('# Mine. Do not touch.');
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
        at.said,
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
    const written = fs.readFileSync(at.home.options, 'utf8');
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
        at.said,
        'notices.migration.escapeIsADirection.one',
        'notices.migration.escapeIsADirection.many'
      );
    migrate(true);
    expect(notes()).toHaveLength(1);
    const written = fs.readFileSync(at.home.options, 'utf8');
    expect(written).not.toContain('is the escape that works');
    migrate(true);
    expect(notes()).toEqual([]);
    expect(fs.readFileSync(at.home.options, 'utf8')).toBe(written);
  });

  it('leaves the template’s own paragraphs where they are, run after run', () => {
    fs.mkdirSync(path.dirname(at.home.options), { recursive: true });
    fs.copyFileSync(path.resolve('resources/config/default.yaml'), at.home.options);
    fs.copyFileSync(path.resolve('resources/config/internal.yaml'), at.home.internal);
    migrate(true);
    const options = fs.readFileSync(at.home.options, 'utf8');
    const internal = fs.readFileSync(at.home.internal, 'utf8');
    for (const name of fs.readdirSync(path.dirname(at.home.options)))
      if (name.endsWith('.bak')) fs.rmSync(path.join(path.dirname(at.home.options), name));
    for (const name of fs.readdirSync(path.dirname(at.home.internal)))
      if (name.endsWith('.bak')) fs.rmSync(path.join(path.dirname(at.home.internal), name));
    const files = fs.readdirSync(path.dirname(at.home.options));
    const beside = fs.readdirSync(path.dirname(at.home.internal));
    migrate(true);
    expect(fs.readFileSync(at.home.options, 'utf8')).toBe(options);
    expect(fs.readFileSync(at.home.internal, 'utf8')).toBe(internal);
    expect(fs.readdirSync(path.dirname(at.home.options))).toEqual(files);
    expect(fs.readdirSync(path.dirname(at.home.internal))).toEqual(beside);
    expect(
      notesOf(
        at.said,
        'notices.migration.escapeIsADirection.one',
        'notices.migration.escapeIsADirection.many',
        'notices.migration.escapeSettle'
      )
    ).toEqual([]);
  });
});

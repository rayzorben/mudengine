import { describe, expect, it } from 'vitest';

import {
  asProfileDraft,
  asProfileId,
  asServerDraft,
  profileIdFrom,
  readProfileId
} from '../drafts';
import { UNCATEGORISED } from '../loops';
import { DEFAULT_MOVEMENT_CHOICES } from '../walkChoices';
import { DEFAULT_CONFIG } from '../config';
import { DEFAULT_CAST_ORDER_SETTINGS } from '../castOrder';
import { DEFAULT_HUNT_CHOICES } from '../huntChoices';
import { DEFAULT_OUTGROWN, DEFAULT_SUPPLIES } from '../packConfig';

/*
 * These are the payloads that become files on disk holding credentials, and a
 * malformed one is a character dialling somewhere nobody chose. Parsed, not
 * checked: a caller cannot carry on with something that merely looked right.
 */
describe('a name a character can be filed under', () => {
  it('takes an ordinary one', () => {
    expect(asProfileId('vaelor')).toBe('vaelor');
    expect(asProfileId('my-alt_2')).toBe('my-alt_2');
  });

  it('lower-cases it, because the id is a filename and a lookup key', () => {
    expect(asProfileId('Vaelor')).toBe('vaelor');
  });

  /*
   * Refused outright rather than sanitised. A sanitised path is one nobody can
   * predict, and the id is also the session id, the log name and the key every
   * remembered UI preference hangs off.
   */
  it('refuses anything that could climb out of the profiles directory', () => {
    expect(asProfileId('../../etc/passwd')).toBeNull();
    expect(asProfileId('a/b')).toBeNull();
    expect(asProfileId('..')).toBeNull();
    expect(asProfileId('a\\b')).toBeNull();
    expect(asProfileId('.hidden')).toBeNull();
  });

  it('refuses an empty one and an absurd one', () => {
    expect(asProfileId('')).toBeNull();
    expect(asProfileId('   ')).toBeNull();
    expect(asProfileId('x'.repeat(49))).toBeNull();
    expect(asProfileId(null)).toBeNull();
    expect(asProfileId(42)).toBeNull();
  });

  // Issue #3: a blank File Name was refused as bad characters, which sent the
  // player hunting through the password for the fault.
  it('says a blank one is missing, apart from one with characters a file cannot hold', () => {
    expect(readProfileId('')).toEqual({ ok: false, fault: 'missing' });
    expect(readProfileId('   ')).toEqual({ ok: false, fault: 'missing' });
    expect(readProfileId(undefined)).toEqual({ ok: false, fault: 'missing' });
    expect(readProfileId('thorn@home')).toEqual({ ok: false, fault: 'unsafe' });
    expect(readProfileId('x'.repeat(49))).toEqual({ ok: false, fault: 'unsafe' });
    expect(readProfileId(' Thorn ')).toEqual({ ok: true, id: 'thorn' });
  });

  // 2026-12-06: a new player typed a Name, pressed Create and was told the File Name was missing.
  it('makes one from a display name, and every one it makes is accepted', () => {
    expect(profileIdFrom('Thorn')).toBe('thorn');
    expect(profileIdFrom('  Sir Thorn the 2nd! ')).toBe('sir-thorn-the-2nd');
    expect(profileIdFrom('_alt')).toBe('alt');
    expect(profileIdFrom('!!!')).toBe('');
    for (const name of ['Thorn', "D'arth Vader", 'x'.repeat(47) + ' y', 'Ærik 9', 'a/b\\c']) {
      const id = profileIdFrom(name);
      expect(readProfileId(id)).toEqual({ ok: true, id });
    }
  });
});

describe('a saved server', () => {
  const good = { name: 'Home', host: 'gmud-tgs', port: 2427, encoding: 'cp437' };

  it('takes a well-formed one', () => {
    // A server with no menus at all is every MUD reached directly rather than
    // through a BBS front end, so an absent script is an empty one.
    // And no loops: those are files under `servers/<id>/loops`, so a payload
    // that mentions none means this server lends its characters none.
    // An absent database is the world the client ships.
    expect(asServerDraft(good)).toEqual({
      ...good,
      ssh: null,
      login: [],
      loops: [],
      database: '',
      // Absent above: a realm rules nothing until somebody playing it says so.
      mobRules: [],
      hangPenalties: null,
      lootboxes: false,
      // And asked with `rm`, what every realm was asked before (todo 811).
      locate: 'rm',
      // And the stock coin names: a renamed one is the player's to state (todo 830).
      coins: {},
      // And no teleport: it is never guessed (todo 813).
      fleeGoto: ''
    });
    expect(asServerDraft({ ...good, coins: { runic: 'Dime Bag', lead: 'slug' } })?.coins).toEqual({
      runic: 'dime bag'
    });
  });

  it('takes the realm’s teleport as typed, trimmed and bounded', () => {
    expect(asServerDraft({ ...good, fleeGoto: ' sys go 1 297 ' })?.fleeGoto).toBe('sys go 1 297');
    expect(asServerDraft({ ...good, fleeGoto: 42 })?.fleeGoto).toBe('');
    expect(asServerDraft({ ...good, fleeGoto: 'x'.repeat(300) })?.fleeGoto).toHaveLength(120);
  });

  it('takes the realm’s locate word, and reads one it does not know as `rm`', () => {
    expect(asServerDraft({ ...good, locate: 'none' })?.locate).toBe('none');
    expect(asServerDraft({ ...good, locate: 'sys-status' })?.locate).toBe('rm');
  });

  /*
   * The map every character on this realm walks — on the realm, because two of
   * them cannot be walking two different maps. It used to be stated per
   * character, which was the same answer written out once each.
   */
  it('takes the realm database, and bounds it', () => {
    expect(asServerDraft({ ...good, database: '/realms/paradigm.mdb' })?.database).toBe(
      '/realms/paradigm.mdb'
    );
    expect(asServerDraft({ ...good, database: 'x'.repeat(600) })?.database).toHaveLength(400);
    expect(asServerDraft({ ...good, database: 42 })?.database).toBe('');
  });

  it('takes the menu script a BBS needs, and keeps a bare Enter', () => {
    const draft = asServerDraft({
      ...good,
      login: [
        { when: 'S : Shift', send: 's' },
        { when: 'Press ENTER', send: '' },
        // A row the `+` button just made and nobody has filled in yet. Dropped
        // rather than refusing the save, which would make the button hostile.
        { when: '', send: 'x' }
      ]
    });
    expect(draft?.login).toEqual([
      { when: 'S : Shift', send: 's' },
      { when: 'Press ENTER', send: '' }
    ]);
  });

  it('takes a port typed into a text field', () => {
    expect(asServerDraft({ ...good, port: '2427' })?.port).toBe(2427);
  });

  /*
   * Refused rather than coerced: a port outside the range is a typo, and
   * dialling it burns the whole fifteen-second connect deadline before saying
   * anything useful.
   */
  it('refuses a port that is not one', () => {
    for (const port of [0, -1, 65536, 1.5, 'abc', null, undefined]) {
      expect(asServerDraft({ ...good, port })).toBeNull();
    }
  });

  it('refuses an encoding the client cannot decode', () => {
    expect(asServerDraft({ ...good, encoding: 'utf16' })).toBeNull();
  });

  it('refuses one with nowhere to connect', () => {
    expect(asServerDraft({ ...good, host: '' })).toBeNull();
    expect(asServerDraft({ ...good, name: '  ' })).toBeNull();
    expect(asServerDraft(null)).toBeNull();
    expect(asServerDraft([good])).toBeNull();
  });
});

describe('a character', () => {
  const good = {
    name: 'Vaelor',
    server: { kind: 'saved', name: 'Home' },
    username: 'someone',
    password: 'secret',
    changePassword: true,
    autoConnect: true,
    accent: 'violet',
    login: [{ when: 'Please select a character', send: '1' }]
  };

  it('keys blessings on spell and target, drops duplicates, and gives only party rows a clock', () => {
    const draft = asProfileDraft({
      ...good,
      spells: {
        blessings: [
          { spell: 'protection', fallbackSeconds: 600 },
          // Same spell, same target: dropped. Same spell, other target: kept —
          // self and party recast on different mechanisms.
          { spell: 'Protection' },
          { spell: 'Protection', target: 'party' },
          { spell: '', target: 'party' },
          { spell: 'bless', target: 'party' }
        ]
      }
    });
    expect(draft?.spells.blessings).toEqual([
      {
        spell: 'protection',
        target: 'self',
        minMana: 0,
        inCombat: true,
        whileResting: false
      },
      {
        spell: 'Protection',
        target: 'party',
        minMana: 0,
        inCombat: false,
        whileResting: false,
        fallbackSeconds: 300
      },
      {
        spell: 'bless',
        target: 'party',
        minMana: 0,
        inCombat: false,
        whileResting: false,
        fallbackSeconds: 300
      }
    ]);
  });

  it('keeps Cast Until on a self blessing and drops it from a party one', () => {
    const until = { ability: 145, atLeast: 100 };
    const draft = asProfileDraft({
      ...good,
      spells: {
        blessings: [
          { spell: 'mana flux', until },
          { spell: 'bless', target: 'party', until }
        ]
      }
    });
    expect(draft?.spells.blessings.map((row) => row.until)).toEqual([until, undefined]);
  });

  it('keeps every PvP reaction it is handed (todo 78)', () => {
    const draft = asProfileDraft({ ...good, pvp: { action: 'retreat-then-hangup' } });
    expect(draft?.pvp.action).toBe('retreat-then-hangup');
    expect(asProfileDraft({ ...good, pvp: { action: 'fight' } })?.pvp.action).toBe('none');
  });

  it('takes a well-formed one', () => {
    const draft = asProfileDraft(good);
    expect(draft).not.toBeNull();
    expect(draft?.server).toEqual({ kind: 'saved', name: 'Home' });
    expect(draft?.accent).toBe('violet');
    expect(draft?.login).toEqual([{ when: 'Please select a character', send: '1' }]);
  });

  it('takes an address spelled out inline', () => {
    const draft = asProfileDraft({
      ...good,
      server: { kind: 'inline', host: 'gmud-tgs', port: 2427, encoding: 'cp437' }
    });
    expect(draft?.server).toEqual({
      kind: 'inline',
      host: 'gmud-tgs',
      port: 2427,
      encoding: 'cp437'
    });
  });

  /*
   * Rule 2 of `profiles.ts`: a profile that cannot name a server is not a
   * profile, because a defaulted one is a tab that silently dials somewhere the
   * player never chose.
   */
  it('refuses one with nowhere to play', () => {
    expect(asProfileDraft({ ...good, server: undefined })).toBeNull();
    expect(asProfileDraft({ ...good, server: { kind: 'saved', name: '' } })).toBeNull();
    expect(asProfileDraft({ ...good, server: { kind: 'inline', host: 'x' } })).toBeNull();
    expect(asProfileDraft({ ...good, server: 'Home' })).toBeNull();
  });

  /* Blank means "I did not touch this", and the flag is what says otherwise. */
  it('does not treat a blank password as a change unless it is told to', () => {
    expect(asProfileDraft({ ...good, changePassword: undefined })?.changePassword).toBe(false);
    expect(asProfileDraft({ ...good, changePassword: 'yes' })?.changePassword).toBe(false);
  });

  /* A password is the user's, and truncating one silently is how an account
     becomes unreachable from the client that did it. */
  it('passes a password through exactly as typed', () => {
    const password = '  spaces and $ymbols\t ';
    expect(asProfileDraft({ ...good, password })?.password).toBe(password);
  });

  it('falls back to a real accent rather than passing an invented one through', () => {
    expect(asProfileDraft({ ...good, accent: 'danger' })?.accent).toBe('cyan');
    expect(asProfileDraft({ ...good, accent: 42 })?.accent).toBe('cyan');
  });

  it('treats a missing login block as "use the server’s" rather than failing', () => {
    const draft = asProfileDraft({ ...good, login: undefined });
    expect(draft?.login).toEqual([]);
  });

  it('takes its own locate word, and reads anything else as "as the realm says"', () => {
    expect(asProfileDraft({ ...good, locate: 'none' })?.locate).toBe('none');
    expect(asProfileDraft({ ...good, locate: '' })?.locate).toBeNull();
    expect(asProfileDraft({ ...good, locate: 'sys-status' })?.locate).toBeNull();
  });

  it('refuses anything that is not a mapping', () => {
    expect(asProfileDraft(null)).toBeNull();
    expect(asProfileDraft('vaelor')).toBeNull();
    expect(asProfileDraft([good])).toBeNull();
  });

  /*
   * The three blocks MegaMUD names in its own tabs, and the boundary they cross.
   *
   * Every threshold is a fraction and every one is clamped here as well as in
   * `normalizeConfig`: this is the payload a *window* sends, and a payload that
   * reached the network is parsed rather than checked.
   */
  describe('health, movement and spells', () => {
    it('takes them, as fractions', () => {
      const draft = asProfileDraft({
        ...good,
        health: { restBelow: 0.5, restBelowMana: 0.25, restToMana: 0.6, restSpell: ' rhel ' },
        movement: { openDoors: true, openTries: 2, sneak: true },
        spells: { attack: 'ice blade', minMana: 0.2, healMinMana: 0.1 }
      });
      expect(draft?.health).toEqual({
        restBelow: 0.5,
        // The shipped ceiling, not 0: an omitted key falls back rather than
        // turning off the loop's health hold, which this pair now carries.
        restTo: 0.7,
        restBeforeTraps: 0.45,
        // Absent above, and on: a blank field must not sit a character down in a lair.
        restNextDoor: true,
        restNextDoorMinutes: 10,
        restBelowMana: 0.25,
        restToMana: 0.6,
        // Absent above, and on: `med` when the character has Meditate (todo 50).
        useMeditate: true,
        meditateFirst: false,
        // Trimmed, as the options file reads it.
        restSpell: 'rhel',
        // The rules list, empty where the payload states none.
        potions: [],
        // And the realm's own half of them: absent above, and on, on the
        // same rule `collectKeys` follows below.
        useWards: true
      });
      expect(draft?.movement).toEqual({
        openDoors: true,
        openTries: 2,
        // Absent above, and on: picking follows the sheet (todo 50).
        pickLocks: true,
        pickTries: 0,
        bashDoors: false,
        bashTries: 0,
        sneak: true,
        runBetweenRounds: true,
        // A draft states what the form showed; absent is off, and the
        // template's `true` for the light is the file's, not the payload's.
        provideLight: false,
        lightDimRooms: false,
        extinguishInLight: false,
        // Absent above, and on as shipped, `collectKeys`' rule below.
        buyLight: true,
        // Absent above, and off: it walks the character back to where it died.
        recoverGear: false,
        // The bounds on trying again; absent in the payload, so zero.
        recoverGearTries: 0,
        recoverGearFloor: 0,
        reequipOnRecover: true,
        // Absent above, and the shipped hours (todo 82).
        gearLockHours: 3,
        takeDeathPile: true,
        walkWhileBlind: false,
        walkWhilePoisoned: false,
        walkWhileConfused: false,
        // Except the one that is on by default and whose absence would switch
        // it off, which is the health block's rule two assertions down: a
        // payload that failed to send the field must not mean `false`.
        collectKeys: true,
        // Todo 118's figures, absent above, and each the shipped one.
        ...DEFAULT_MOVEMENT_CHOICES
      });
      // The whole spell name: the realm matches a spell on a prefix, so `ice`
      // would cast whatever begins with it.
      expect(draft?.spells).toEqual({
        attack: 'ice blade',
        areaAttack: '',
        areaMinMobs: 3,
        areaMinMana: 0,
        areaPrecast: '',
        heal: '',
        healPartyWith: '',
        attackFallback: '',
        autoChoose: false,
        attackCasts: 0,
        attackMinMana: 0,
        fallbackCasts: 0,
        fallbackMinMana: 0,
        attackThird: '',
        thirdCasts: 0,
        thirdMinMana: 0,
        areaCasts: 0,
        drain: '',
        areaDrain: '',
        drainBelow: 0,
        drainTo: 0,
        healBelow: 0,
        healBelowInCombat: 0,
        healTo: 0,
        healParty: false,
        autoChooseHeal: false,
        minMana: 0.2,
        healMinMana: 0.1,
        healMinManaInCombat: 0,
        cures: { blindness: '', poison: '', disease: '', freedom: '' },
        blessings: [],
        notifyPartyOnWearOff: false,
        autoBless: true,
        autoChooseBlessings: false,
        armourSpells: true,
        invokeItems: false,
        invokeWith: [],
        killConfidence: 0.9,
        healUrgency: 2,
        armourMinMana: 0.3,
        blessMinGain: 0.02,
        blessHealReserve: 2,
        blessSwapCommandsPerHour: 120,
        ...DEFAULT_CAST_ORDER_SETTINGS
      });
    });

    // The condition waits carry through the payload a window sends (todo 809).
    it('takes each condition wait the form switched on', () => {
      const draft = asProfileDraft({
        ...good,
        movement: { walkWhileBlind: true, walkWhilePoisoned: true, walkWhileConfused: true }
      });
      expect(draft?.movement).toMatchObject({
        walkWhileBlind: true,
        walkWhilePoisoned: true,
        walkWhileConfused: true
      });
    });

    // The fourth cure carries through as the other three do (todo 810).
    it('takes the Freedom cure the form named, trimmed', () => {
      const draft = asProfileDraft({
        ...good,
        spells: { cures: { poison: 'cure poison', freedom: ' freedom ' } }
      });
      expect(draft?.spells.cures).toEqual({
        blindness: '',
        poison: 'cure poison',
        disease: '',
        freedom: 'freedom'
      });
    });

    it('clamps a fraction somebody typed as a percentage', () => {
      const draft = asProfileDraft({ ...good, health: { restBelow: 50 } });
      expect(draft?.health.restBelow).toBe(1);
    });

    it('falls back rather than refusing the save when a block is nonsense', () => {
      const draft = asProfileDraft({ ...good, health: 'half', movement: 7, spells: null });
      expect(draft?.health).toEqual({
        // The shipped pair, for the reason the fraction case above states: a
        // nonsense block must not silently set a lap marching at any health.
        restBelow: 0.35,
        restTo: 0.7,
        restBeforeTraps: 0.45,
        // Absent above, and on: a blank field must not sit a character down in a lair.
        restNextDoor: true,
        restNextDoorMinutes: 10,
        restBelowMana: 0,
        restToMana: 0,
        useMeditate: true,
        meditateFirst: false,
        restSpell: '',
        // The rules list, empty where the payload states none.
        potions: [],
        useWards: true
      });
      expect(draft?.movement).toEqual({
        openDoors: false,
        openTries: 0,
        pickLocks: true,
        pickTries: 0,
        bashDoors: false,
        bashTries: 0,
        sneak: false,
        runBetweenRounds: true,
        provideLight: false,
        lightDimRooms: false,
        extinguishInLight: false,
        // Absent above, and on as shipped, `collectKeys`' rule below.
        buyLight: true,
        // Absent above, and off: it walks the character back to where it died.
        recoverGear: false,
        // The bounds on trying again; absent in the payload, so zero.
        recoverGearTries: 0,
        recoverGearFloor: 0,
        reequipOnRecover: true,
        // Absent above, and the shipped hours (todo 82).
        gearLockHours: 3,
        takeDeathPile: true,
        walkWhileBlind: false,
        walkWhilePoisoned: false,
        walkWhileConfused: false,
        // The shipped default, for the same reason `restBelow` keeps 0.35
        // here: a nonsense block must not silently switch off something that
        // ships on.
        collectKeys: true,
        // Todo 118's figures, absent above, and each the shipped one.
        ...DEFAULT_MOVEMENT_CHOICES
      });
      expect(draft?.spells).toEqual({
        attack: '',
        areaAttack: '',
        areaMinMobs: 3,
        areaMinMana: 0,
        areaPrecast: '',
        heal: '',
        healPartyWith: '',
        healBelow: 0,
        healBelowInCombat: 0,
        healTo: 0,
        healParty: false,
        autoChooseHeal: false,
        minMana: 0,
        healMinMana: 0,
        healMinManaInCombat: 0,
        attackFallback: '',
        autoChoose: false,
        attackCasts: 0,
        attackMinMana: 0,
        fallbackCasts: 0,
        fallbackMinMana: 0,
        attackThird: '',
        thirdCasts: 0,
        thirdMinMana: 0,
        areaCasts: 0,
        drain: '',
        areaDrain: '',
        drainBelow: 0,
        drainTo: 0,
        cures: { blindness: '', poison: '', disease: '', freedom: '' },
        blessings: [],
        notifyPartyOnWearOff: false,
        autoBless: true,
        autoChooseBlessings: false,
        armourSpells: true,
        invokeItems: false,
        invokeWith: [],
        killConfidence: 0.9,
        healUrgency: 2,
        armourMinMana: 0.3,
        blessMinGain: 0.02,
        blessHealReserve: 2,
        blessSwapCommandsPerHour: 120,
        ...DEFAULT_CAST_ORDER_SETTINGS
      });
    });

    /* The items that bless, by name; anything that is not one is dropped. */
    it('takes the items chosen to bless with', () => {
      const spells = { invokeWith: ['shimmering longsword', 3, ''] };
      expect(asProfileDraft({ ...good, spells })?.spells.invokeWith).toEqual([
        'shimmering longsword'
      ]);
    });

    /* A door that did not open on the third try is locked. */
    it('caps the door tries', () => {
      expect(asProfileDraft({ ...good, movement: { openTries: 99 } })?.movement.openTries).toBe(3);
    });

    /*
     * Forcing is capped higher, and deliberately: `open` is an answer that
     * repeats, and a pick or a bash is a roll. `captures/002` shows three
     * picks before the lock gave.
     */
    it('caps the forcing tries higher than the opening ones', () => {
      const draft = asProfileDraft({ ...good, movement: { pickTries: 99, bashTries: 99 } });
      expect(draft?.movement.pickTries).toBe(10);
      expect(draft?.movement.bashTries).toBe(10);
    });
  });

  /*
   * Auto-combat, which is the one part of a draft that turns into the client
   * *doing* something unasked — so every field of it is coerced towards doing
   * less rather than refusing the whole save, which would lose the rest of the
   * form over a mistyped number.
   */
  /*
   * A loop chosen on the settings screen. Read by the same parser the
   * options file goes through, so a loop picked off the shelf and a loop typed
   * into YAML cannot mean different things — and bounded, because this one
   * crossed the wire.
   */
  describe('the loops it walks', () => {
    it('takes them, in the shape the options file uses', () => {
      const draft = asProfileDraft({
        ...good,
        loops: [{ name: 'Sewer loop', stops: ['Sewer Tunnel 1/606', 'Sewer Tunnel 1/604'] }]
      });
      expect(draft?.loops).toEqual([
        {
          name: 'Sewer loop',
          stops: [{ room: 'Sewer Tunnel 1/606' }, { room: 'Sewer Tunnel 1/604' }],
          /* Derived at parse time, so every loop has a group to sit under.
             `Sewer loop` states no area, which is the commonest shape for a
             loop somebody wrote by hand. */
          category: UNCATEGORISED
        }
      ]);
    });

    /* A character that walks none is a legitimate state, and an empty list is
       how the form says so — never a reason to refuse the whole save. */
    it('treats a missing block as walking none', () => {
      expect(asProfileDraft(good)?.loops).toEqual([]);
      expect(asProfileDraft({ ...good, loops: 'the sewers' })?.loops).toEqual([]);
    });

    it('drops a loop that is not one rather than refusing the save', () => {
      // One stop is a camp and is kept (todo 108); no name or no stops is not a loop.
      const draft = asProfileDraft({
        ...good,
        loops: [
          { name: '', stops: ['A', 'B'] },
          { name: 'one stop', stops: ['A'] },
          { name: 'none', stops: [] },
          { name: 'real', stops: ['A', 'B'] }
        ]
      });
      expect(draft?.loops.map((loop) => loop.name)).toEqual(['one stop', 'real']);
    });

    /* The ceiling exists so a window bug cannot write an unbounded file, not to
       limit a loop: MegaMUD's longest of 420 is under forty stops. */
    it('bounds a list no person typed', () => {
      const many = Array.from({ length: 400 }, (_, at) => ({
        name: `loop ${at}`,
        stops: ['A', 'B']
      }));
      expect(asProfileDraft({ ...good, loops: many })?.loops.length).toBe(200);
    });
  });

  describe('what it fights with', () => {
    it('takes a well-formed combat block', () => {
      const draft = asProfileDraft({
        ...good,
        combat: {
          enabled: true,
          attack: 'a',
          opener: 'bs',
          engage: 'all',
          retaliate: false,
          maxMobs: 3,
          refreshRounds: 3,
          mobRules: [{ mob: 'town guard', treat: 'never' }],
          politeAttacks: true
        }
      });
      // `enabled` is not the draft's: auto-combat is the session's switch.
      expect(draft?.combat).toEqual({
        attack: 'a',
        opener: 'bs',
        // Absent from the block above, so they take their defaults: each is a
        // refusal, and a refusal nobody asked for is off.
        maxTargetHealth: 0,
        minMobs: 0,
        maxMonsterExperience: 0,
        // Stated above, keyed the way the wire spells it.
        mobRules: [{ mob: 'town guard', treat: 'never' }],
        engage: 'all',
        retaliate: false,
        // Absent above, and off: it spends a command per fight.
        hideForOpener: false,
        smashWeapon: '',
        // Stated above, and the one direction MegaMUD's own default is not.
        politeAttacks: true,
        // Absent above: the shipped figure, since 0 would mean never defend.
        maxMobs: 3,
        refreshRounds: 3,
        // Absent above: what the client did before each was a setting (todo 118).
        attackCostly: false,
        swapWeapons: true,
        fledLevels: 2,
        fledForgetMinutes: 30,
        safeOddsAbove: 0.6,
        riskyOddsAbove: 0.25
      });
    });

    /* Todo 118: a missing or cleared figure is the shipped one, never 0. */
    it('reads the choices that were fixed figures, at the shipped ones when missing', () => {
      const draft = asProfileDraft({
        ...good,
        combat: { attackCostly: true, fledForgetMinutes: 0, safeOddsAbove: 0.2 },
        spells: { killConfidence: 0.75 },
        hangUp: { afterRunSeconds: 9 },
        reconnectTries: '12'
      });
      expect(draft?.combat).toMatchObject({
        attackCostly: true,
        swapWeapons: true,
        fledLevels: 2,
        // Floored at a minute: 0 would forget at once.
        fledForgetMinutes: 1,
        safeOddsAbove: 0.2,
        // Never above the safe line.
        riskyOddsAbove: 0.2
      });
      expect(draft?.spells).toMatchObject({
        killConfidence: 0.75,
        healUrgency: 2,
        blessMinGain: 0.02,
        blessHealReserve: 2,
        blessSwapCommandsPerHour: 120
      });
      expect(draft?.hangUp.afterRunSeconds).toBe(9);
      expect(draft?.reconnectTries).toBe(12);
      expect(asProfileDraft({ ...good })?.reconnectTries).toBe(0);
    });

    /* Todo 118, batch C: the same rule for the hunt, the pack, quests, gear, party and remotes. */
    it('reads the hunting and pack figures and switches, at the shipped ones when missing', () => {
      const draft = asProfileDraft({
        ...good,
        hunting: { moveMargin: 0.1 },
        outgrown: { sellFromCopper: 200 },
        drop: { enabled: true },
        remotes: { maxGets: 3 },
        party: { parEveryRounds: 5 }
      });
      expect(draft?.hunting).toMatchObject({ ...DEFAULT_HUNT_CHOICES, moveMargin: 0.1 });
      expect(draft?.outgrown).toMatchObject({ ...DEFAULT_OUTGROWN, sellFromCopper: 200 });
      expect(draft?.drop).toMatchObject({
        keepQuestItems: true,
        raftToSneak: false,
        raftBeforeLoop: false
      });
      const rafts = { raftToSneak: true, raftBeforeLoop: true };
      expect(asProfileDraft({ ...good, drop: rafts })?.drop).toMatchObject(rafts);
      expect(draft?.supplies).toMatchObject({
        cashBuffer: DEFAULT_SUPPLIES.cashBuffer,
        dearerSteps: DEFAULT_SUPPLIES.dearerSteps
      });
      expect(draft?.remotes.maxGets).toBe(3);
      expect(draft?.party.parAtLoss).toBe(DEFAULT_CONFIG.automation.party.parAtLoss);
      expect(draft?.quests.rollTries).toBe(DEFAULT_CONFIG.automation.quests.rollTries);
      expect(draft?.train.statHorizon).toBe(DEFAULT_CONFIG.automation.train.statHorizon);
      expect(draft?.gear.offersPerSlot).toBe(DEFAULT_CONFIG.automation.gear.offersPerSlot);
      expect(
        asProfileDraft({ ...good, drop: { keepQuestItems: false } })?.drop.keepQuestItems
      ).toBe(false);
    });

    /* Hitting back on; whether it runs is no draft's (todo 20261102-1830-01). */
    it('defaults a missing block to hitting back, and carries no switch', () => {
      const draft = asProfileDraft({ ...good, combat: undefined });
      expect(draft === null ? null : 'enabled' in draft.combat).toBe(false);
      expect(draft?.combat.retaliate).toBe(true);
      expect(draft?.combat.engage).toBe('hostile');
      expect(draft?.combat.attack).toBe('');
    });

    it('refuses an engage policy it has never heard of', () => {
      expect(asProfileDraft({ ...good, combat: { engage: 'players' } })?.combat.engage).toBe(
        'hostile'
      );
    });

    /*
     * A monster is called `giant rat`, so a name is one row with a space in
     * it — splitting on whitespace would make it two that match nothing.
     */
    it('keeps a two-word monster name as one row', () => {
      const draft = asProfileDraft({
        ...good,
        combat: {
          mobRules: [
            { mob: 'giant rat', treat: 'never' },
            { mob: 'town guard', treat: 'never' }
          ]
        }
      });
      expect(draft?.combat.mobRules).toEqual([
        { mob: 'giant rat', treat: 'never' },
        { mob: 'town guard', treat: 'never' }
      ]);
    });

    it('takes only the first word of a command verb', () => {
      const draft = asProfileDraft({ ...good, combat: { attack: 'a the rat' } });
      expect(draft?.combat.attack).toBe('a');
    });

    /*
     * The rule list is parsed at the boundary like everything else here: a
     * payload that reached the network is parsed, never trusted (todo 19).
     */
    it('parses the potion rules, dropping the rows that name nothing usable', () => {
      const draft = asProfileDraft({
        ...good,
        health: {
          potions: [
            { name: 'cure poison potion', when: 'poisoned', below: 0, verb: 'drink' },
            // No name: a rule naming nothing fires on nothing.
            { name: '   ', when: 'hp', below: 0.5, verb: 'drink' },
            // A condition the closed union does not hold.
            { name: 'mystery flask', when: 'cursed', below: 0.5, verb: 'drink' },
            // An unreadable verb reads as `drink`, and the share is clamped.
            { name: 'scroll of major healing', when: 'hp', below: 4, verb: 'chug' }
          ]
        }
      });
      expect(draft?.health.potions).toEqual([
        { name: 'cure poison potion', when: 'poisoned', below: 0, verb: 'drink' },
        { name: 'scroll of major healing', when: 'hp', below: 1, verb: 'drink' }
      ]);
    });

    it('clamps rather than refusing the whole save', () => {
      const draft = asProfileDraft({
        ...good,
        combat: { maxMobs: 999, mobRules: 'town guard' }
      });
      expect(draft?.combat.maxMobs).toBe(20);
      // Not a list at all: nothing rather than a guess at what was meant.
      expect(draft?.combat.mobRules).toEqual([]);
    });
  });
});

describe('a character theme', () => {
  it('reads a theme preference and treats anything else as following the file', () => {
    const base = { name: 'X', server: { kind: 'saved', name: 'S' }, username: 'x', password: '' };
    expect(asProfileDraft({ ...base, theme: 'nord' })?.theme).toBe('nord');
    expect(asProfileDraft({ ...base, theme: 'system' })?.theme).toBe('system');
    expect(asProfileDraft({ ...base, theme: 'neon' })?.theme).toBe('');
    expect(asProfileDraft(base)?.theme).toBe('');
  });
});

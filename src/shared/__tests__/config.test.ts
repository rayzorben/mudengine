import { describe, expect, it } from 'vitest';

import {
  asAutomationSwitch,
  automationSwitches,
  AUTOMATION_SWITCH_NAMES,
  AUTOMATION_SWITCHES,
  configSwitches,
  CP437_FALLBACK_FONT,
  DEFAULT_CONFIG,
  HELD_DEFAULTS,
  isHeldSwitch,
  readAutomationSwitch,
  switchIsOn,
  normalizeConfig,
  resolveTerminalFonts,
  resolveUiFonts,
  stillFor,
  targetFromConfig,
  toCssFontStack,
  type AppConfig
} from '../config';
import { mergeMobRules, mobRuleFor, normalizeMobRules, treated } from '../mobRules';
import { DENOMINATIONS } from '../character';

describe('normalizeRewrites', () => {
  it('keeps every design naming an entity, drops the rest, and reads the bands', () => {
    const ui = normalizeConfig({
      ui: {
        rewrites: {
          bands: {
            hp: [
              { atLeast: 0.5, colour: 'green' },
              { atLeast: 1, colour: 'plaid' }
            ]
          },
          designs: [
            { name: ' Mine ', entity: 'inventory', enabled: true, template: '{item}' },
            { name: 'Nope', entity: 'map', template: '{x}' },
            'nope',
            { entity: 'who' }
          ]
        }
      }
    }).ui.rewrites;
    expect(ui.designs).toEqual([
      { name: 'Mine', entity: 'inventory', enabled: true, template: '{item}' },
      { name: '', entity: 'who', enabled: false, template: '' }
    ]);
    expect(ui.bands.hp).toEqual([{ atLeast: 0.5, colour: 'green' }]);
    expect(ui.bands.mana).toEqual(DEFAULT_CONFIG.ui.rewrites.bands.mana);
  });

  it('keeps a stated empty list empty, and ships the six only where none is stated', () => {
    expect(normalizeConfig({ ui: { rewrites: { designs: [] } } }).ui.rewrites.designs).toEqual([]);
    expect(normalizeConfig({ ui: { rewrites: {} } }).ui.rewrites.designs).toEqual(
      DEFAULT_CONFIG.ui.rewrites.designs
    );
  });
});

describe('toCssFontStack', () => {
  it('quotes families containing spaces and leaves generics bare', () => {
    expect(toCssFontStack(['LucidaProgrammer Nerd Font Mono', 'Consolas', 'monospace'])).toBe(
      "'LucidaProgrammer Nerd Font Mono', Consolas, monospace"
    );
  });

  it('escapes an apostrophe rather than closing the quote early', () => {
    expect(toCssFontStack(["O'Hara Mono"])).toBe("'O\\'Hara Mono'");
  });
});

describe('resolveTerminalFonts', () => {
  it('always terminates in the generic monospace keyword', () => {
    expect(resolveTerminalFonts(['Comic Sans MS']).at(-1)).toBe('monospace');
  });

  it('appends the bundled CP437 face for glyphs a modern font lacks', () => {
    expect(resolveTerminalFonts(['Consolas'])).toContain(CP437_FALLBACK_FONT);
  });

  it('keeps the user preference first', () => {
    expect(resolveTerminalFonts(['LucidaProgrammer Nerd Font Mono'])[0]).toBe(
      'LucidaProgrammer Nerd Font Mono'
    );
  });

  it('does not repeat a fallback the user already named', () => {
    const stack = resolveTerminalFonts(['Consolas', 'Menlo']);
    expect(stack.filter((family) => family === 'Consolas')).toHaveLength(1);
    expect(stack.filter((family) => family === 'Menlo')).toHaveLength(1);
  });

  it('matches case-insensitively when deduplicating', () => {
    expect(resolveTerminalFonts(['consolas']).filter((f) => /^consolas$/i.test(f))).toHaveLength(1);
  });

  it('does not demote a user who names the CP437 face first', () => {
    expect(resolveTerminalFonts([CP437_FALLBACK_FONT])[0]).toBe(CP437_FALLBACK_FONT);
  });
});

describe('resolveUiFonts', () => {
  it('also terminates in the generic monospace keyword', () => {
    expect(resolveUiFonts(['Inter']).at(-1)).toBe('monospace');
  });

  it('omits the CP437 bitmap face, which chrome never needs', () => {
    // An 8x16 bitmap standing in for a missing glyph at 13px reads as a bug.
    expect(resolveUiFonts(['Consolas'])).not.toContain(CP437_FALLBACK_FONT);
  });

  it('differs from the terminal stack, so the two are distinguishable', () => {
    expect(resolveUiFonts(['Consolas'])).not.toEqual(resolveTerminalFonts(['Consolas']));
  });
});

describe('normalizeConfig', () => {
  it('returns the defaults for an empty document', () => {
    // A file that is only comments parses to null. That is "all defaults", not
    // an error, and must not throw.
    expect(normalizeConfig(null)).toEqual(DEFAULT_CONFIG);
    expect(normalizeConfig(undefined)).toEqual(DEFAULT_CONFIG);
    expect(normalizeConfig({})).toEqual(DEFAULT_CONFIG);
  });

  it('survives a document of entirely the wrong shape', () => {
    expect(normalizeConfig('a string')).toEqual(DEFAULT_CONFIG);
    expect(normalizeConfig([1, 2, 3])).toEqual(DEFAULT_CONFIG);
    expect(normalizeConfig({ terminal: 'nope', ui: 42, connection: [] })).toEqual(DEFAULT_CONFIG);
  });

  it('accepts a single family as a bare string', () => {
    const config = normalizeConfig({ terminal: { font: { family: 'Consolas' } } });
    expect(config.terminal.font.family).toEqual(['Consolas']);
  });

  it('accepts a family list and drops blank entries', () => {
    const config = normalizeConfig({
      terminal: { font: { family: ['Consolas', '  ', '', 'Menlo'] } }
    });
    expect(config.terminal.font.family).toEqual(['Consolas', 'Menlo']);
  });

  it('falls back when a family list contains nothing usable', () => {
    const config = normalizeConfig({ terminal: { font: { family: [null, 7] } } });
    expect(config.terminal.font.family).toEqual(DEFAULT_CONFIG.terminal.font.family);
  });

  it('clamps out-of-range numbers instead of rejecting the file', () => {
    const config = normalizeConfig({
      connection: { port: 999_999 },
      terminal: { font: { size: 0 }, scrollback: -5 }
    });
    expect(config.connection.port).toBe(65535);
    expect(config.terminal.font.size).toBe(6);
    expect(config.terminal.scrollback).toBe(0);
  });

  it('coerces a port written as a quoted string', () => {
    expect(normalizeConfig({ connection: { port: '2427' } }).connection.port).toBe(2427);
  });

  it('rejects an unknown encoding rather than passing it to iconv', () => {
    expect(normalizeConfig({ connection: { encoding: 'ebcdic' } }).connection.encoding).toBe(
      'cp437'
    );
  });

  it('keeps a valid non-default encoding', () => {
    expect(normalizeConfig({ connection: { encoding: 'utf8' } }).connection.encoding).toBe('utf8');
  });

  it('keeps a well-formed server list', () => {
    const config = normalizeConfig({
      servers: [{ name: 'Home', host: 'example.test', port: 4000, encoding: 'utf8' }]
    });
    // Empty menus, not the shipped Paradigm script: a server states its own,
    // and a MUD reached directly rather than through a BBS has none at all.
    expect(config.servers).toEqual([
      {
        name: 'Home',
        host: 'example.test',
        port: 4000,
        encoding: 'utf8',
        login: [],
        database: '',
        // Empty for the same reason the menus are: a realm ranks nothing until
        // somebody playing it says so.
        mobRules: [],
        hangPenalties: null,
        lootboxes: false,
        // Asked with `rm` until it says it has no such word (todo 811).
        locate: 'rm',
        coins: {},
        // No teleport until the realm's own is written (todo 813).
        fleeGoto: ''
      }
    ]);
  });

  /*
   * The four keys the schema used to name — `selection`, `realm`, `character`,
   * `enterRealm` — were *Paradigm's* menus, and naming them made one realm's
   * layout part of the client's vocabulary. They are gone: the client is
   * pre-v1 and carries no legacy shapes, so a file still using them states no
   * script at all rather than half of one nobody can see in the form.
   */
  it('ignores the four login keys the schema used to name', () => {
    const config = normalizeConfig({
      connection: {
        login: { username: 'v', password: 'p', selection: 'P', realm: '1', character: '2' }
      }
    });
    expect(config.connection.login.steps).toEqual(DEFAULT_CONFIG.connection.login.steps);
  });

  it('keeps a server’s own menu script', () => {
    const config = normalizeConfig({
      servers: [
        {
          name: 'Bearfather',
          host: 'bbs.example',
          port: 23,
          login: [
            { when: 'S : Shift', send: 's' },
            { when: 'Please select a realm', send: '1' },
            // Several menus want a bare Enter, which is a real answer.
            { when: 'Press ENTER to continue', send: '' }
          ]
        }
      ]
    });
    expect(config.servers[0]?.login).toEqual([
      { when: 'S : Shift', send: 's' },
      { when: 'Please select a realm', send: '1' },
      { when: 'Press ENTER to continue', send: '' }
    ]);
  });

  it('ignores a `profiles:` list, which now means characters', () => {
    // The word was reused: `profiles:` meant saved realms until a profile came
    // to mean a character, and characters are directories. Reading it as a
    // realm list would make a stale key in an old file conjure a realm nothing
    // on this screen can edit.
    const config = normalizeConfig({
      profiles: [{ name: 'Home', host: 'example.test', port: 4000 }]
    });
    expect(config.servers).toEqual([]);
  });

  it('drops a server with no host rather than defaulting it', () => {
    // A defaulted entry would be a palette row that silently connects
    // somewhere the user never named — and a profile could name it.
    const config = normalizeConfig({ servers: [{ name: 'Broken' }, { host: 'ok.test' }] });
    expect(config.servers).toHaveLength(1);
    expect(config.servers[0]?.host).toBe('ok.test');
  });

  it('names an unnamed server after its address', () => {
    const config = normalizeConfig({ servers: [{ host: 'ok.test', port: 9999 }] });
    expect(config.servers[0]?.name).toBe('ok.test:9999');
  });

  it('drops a duplicate server name, keeping the first', () => {
    const config = normalizeConfig({
      servers: [
        { name: 'Realm', host: 'first.test' },
        { name: 'realm', host: 'second.test' }
      ]
    });
    expect(config.servers).toHaveLength(1);
    expect(config.servers[0]?.host).toBe('first.test');
  });

  it('falls back to the built-in servers when the key is not a list', () => {
    expect(normalizeConfig({ servers: 'nope' }).servers).toEqual(DEFAULT_CONFIG.servers);
  });

  it('tolerates a server list of entirely junk', () => {
    expect(normalizeConfig({ servers: [null, 7, 'x', []] }).servers).toEqual([]);
  });

  it('clamps an absurd log cap instead of accepting it', () => {
    expect(normalizeConfig({ logging: { maxBytes: 1 } }).logging.maxBytes).toBe(64 * 1024);
  });

  it('shows the HUD by default and lets it be turned off', () => {
    expect(DEFAULT_CONFIG.ui.showHud).toBe(true);
    expect(normalizeConfig({ ui: { showHud: false } }).ui.showHud).toBe(false);
  });

  it('lets logging be turned off', () => {
    expect(normalizeConfig({ logging: { enabled: false } }).logging.enabled).toBe(false);
  });

  it('defaults the connection to Paradigm, which is what the client ships for', () => {
    expect(targetFromConfig(DEFAULT_CONFIG)).toEqual({
      host: 'paramud.mudinfo.net',
      port: 2323,
      encoding: 'cp437'
    });
  });
});

describe('ui.vitals thresholds', () => {
  const vitals = (raw: unknown): ReturnType<typeof normalizeConfig>['ui']['vitals'] =>
    normalizeConfig({ ui: { vitals: raw } }).ui.vitals;

  it('defaults to half and a quarter for both resources', () => {
    expect(normalizeConfig({}).ui.vitals).toEqual({
      hp: { caution: 0.5, critical: 0.25 },
      mana: { caution: 0.5, critical: 0.25 }
    });
  });

  it('reads a value above 1 as a percentage', () => {
    // `caution: 50` is what someone writes when the comment says "percentage",
    // and clamping it to 1 would paint the bar permanently red. A plausible
    // misreading must not be the dangerous one.
    expect(vitals({ hp: { caution: 50, critical: 25 } }).hp).toEqual({
      caution: 0.5,
      critical: 0.25
    });
  });

  it('never lets red sit above yellow', () => {
    expect(vitals({ hp: { caution: 0.2, critical: 0.8 } }).hp).toEqual({
      caution: 0.2,
      critical: 0.2
    });
  });

  it('keeps health and mana independent', () => {
    const v = vitals({ hp: { caution: 0.7, critical: 0.4 } });
    expect(v.hp).toEqual({ caution: 0.7, critical: 0.4 });
    expect(v.mana).toEqual({ caution: 0.5, critical: 0.25 });
  });

  it('keeps a finished walk on screen when asked to keep it', () => {
    // Zero is meaningful rather than absent: it means "leave it until something
    // else happens", for anyone who would rather dismiss it themselves.
    expect(
      normalizeConfig({ automation: { walk: { clearAfterSeconds: 0 } } }).automation.walk
        .clearAfterSeconds
    ).toBe(0);
  });

  it('clamps an absurd dwell rather than accepting it', () => {
    expect(
      normalizeConfig({ automation: { walk: { clearAfterSeconds: 99_999 } } }).automation.walk
        .clearAfterSeconds
    ).toBe(3600);
  });

  it('falls back rather than throwing on nonsense', () => {
    expect(vitals('very low').hp).toEqual({ caution: 0.5, critical: 0.25 });
    expect(vitals({ hp: { caution: 'half', critical: -3 } }).hp).toEqual({
      caution: 0.5,
      critical: 0.25
    });
    expect(vitals({ hp: [] }).hp).toEqual({ caution: 0.5, critical: 0.25 });
  });
});

describe('automation.walk', () => {
  it('defaults to a patience longer than the queue waits for an acknowledgement', () => {
    // A step abandoned while the arbiter is still waiting its turn to send it
    // looks exactly like a broken route.
    const { walk, pacing } = normalizeConfig({}).automation;
    expect(walk.stepTimeoutMs).toBeGreaterThan(pacing.ackTimeoutMs);
  });

  it('floors the timeout rather than accepting an instant give-up', () => {
    expect(
      normalizeConfig({ automation: { walk: { stepTimeoutMs: 5 } } }).automation.walk.stepTimeoutMs
    ).toBe(1000);
  });

  it('falls back rather than throwing on nonsense', () => {
    expect(normalizeConfig({ automation: { walk: 'soon' } }).automation.walk.stepTimeoutMs).toBe(
      DEFAULT_CONFIG.automation.walk.stepTimeoutMs
    );
  });
});

/*
 * Auto-combat, which is the one block here that makes the client *do* something
 * unasked. Every value is coerced towards doing less, because that is the
 * direction a misread setting has to fail in.
 */
describe('automation.combat', () => {
  const combat = (raw: unknown): AppConfig['automation']['combat'] =>
    normalizeConfig({ automation: { combat: raw } }).automation.combat;

  /* Whether it runs is the session's switch, on unless turned off (todo 20261102-1830-01). */
  it('hits back by default, and says nothing of whether it runs', () => {
    const d = DEFAULT_CONFIG.automation.combat;
    expect('enabled' in d).toBe(false);
    expect(HELD_DEFAULTS.combat).toBe(true);
    // The one default that is on, because it is the one that cannot start a
    // fight: something is already swinging.
    expect(d.retaliate).toBe(true);
    expect(d.engage).toBe('hostile');
  });

  it('takes the three engage policies and refuses anything else', () => {
    expect(combat({ engage: 'none' }).engage).toBe('none');
    expect(combat({ engage: 'all' }).engage).toBe('all');
    expect(combat({ engage: 'players' }).engage).toBe('hostile');
  });

  /* Blank chooses the attack (todo 47); `AutoCombat` never sends a bare line. */
  it('keeps a blank attack verb, which chooses the attack', () => {
    expect(combat({ attack: '' }).attack).toBe('');
    expect(combat({ attack: '   ' }).attack).toBe('');
    expect(combat({ attack: ' aa the rat' }).attack).toBe('aa');
  });

  /* Blank is meaningful for the opener: it is chosen, and may be none. */
  it('keeps an empty opener, which chooses the opener', () => {
    expect(combat({ opener: '' }).opener).toBe('');
    expect(combat({ opener: 'bs' }).opener).toBe('bs');
  });

  /*
   * A field somebody typed a sentence into is not a command. Sending it would
   * type the sentence into the game, which on this server is said out loud.
   */
  it('takes only the first word of a command', () => {
    expect(combat({ attack: 'attack the rat' }).attack).toBe('attack');
    expect(combat({ opener: 'backstab the rat' }).opener).toBe('backstab');
  });

  /*
   * Monster names are keyed the way the wire spells them, once, here — so
   * `Giant Rat`, `giant rat` and `the giant rat` are one row rather than
   * three that miss.
   */
  it('keys monster names the way the stream spells them', () => {
    expect(
      combat({
        mobRules: [
          { mob: 'The Giant Rat', treat: 'never' },
          { mob: 'giant rat', treat: 'first' },
          { mob: '  A Kobold  Thief ', treat: 'last' }
        ]
      }).mobRules
    ).toEqual([
      { mob: 'giant rat', treat: 'never' },
      { mob: 'kobold thief', treat: 'last' }
    ]);
  });

  it('clamps the rest rather than refusing the file', () => {
    expect(combat({ maxMobs: 900 }).maxMobs).toBe(20);
    expect(combat({ maxMobs: -4 }).maxMobs).toBe(0);
  });

  it('falls back to the defaults for a block that is not one', () => {
    expect(combat('yes')).toEqual(DEFAULT_CONFIG.automation.combat);
  });
});

/*
 * Resting is a pair, and the pair has an order. A ceiling under the floor asks
 * the client to sit down at 50% and stand up at 40%, so normalisation lifts it
 * rather than refusing the file.
 *
 * This pair also carries the loop's health hold since `loopPauseBelow` and
 * `loopResumeAt` were folded into it (2026-09-02), which is why the shipped
 * figures are the ones that pair had rather than the 0 every other automated
 * threshold here ships at.
 */
/* Drain when hurt (todo 841): the heal's pair, for the round spell. */
describe('the drain pair', () => {
  const spells = (raw: Record<string, unknown>) =>
    normalizeConfig({ automation: { spells: raw } }).automation.spells;

  it('ships off', () => {
    expect(spells({})).toMatchObject({ drain: '', areaDrain: '', drainBelow: 0, drainTo: 0 });
  });

  it('lifts a ceiling under the floor, and keeps 0 as no ceiling', () => {
    expect(spells({ drainBelow: 0.5, drainTo: 0.3 }).drainTo).toBe(0.5);
    expect(spells({ drainBelow: 0.5, drainTo: 0 }).drainTo).toBe(0);
  });
});

describe('the resting pair', () => {
  const health = (raw: Record<string, unknown>) =>
    normalizeConfig({ automation: { health: raw } }).automation.health;

  it('ships at the figures the retired loop pair had', () => {
    expect(health({}).restBelow).toBe(0.35);
    expect(health({}).restTo).toBe(0.7);
  });

  it('reads a figure above one as a percentage, like every other threshold', () => {
    expect(health({ restBelow: 60, restTo: 90 })).toMatchObject({
      restBelow: 0.6,
      restTo: 0.9
    });
  });

  it('lifts a ceiling that sits under the floor', () => {
    expect(health({ restBelow: 0.6, restTo: 0.4 })).toMatchObject({
      restBelow: 0.6,
      restTo: 0.6
    });
  });

  // Todo 825: the meditate pair on the same terms, 0 staying 0.
  it('lifts a meditate line under its floor, and leaves 0 alone', () => {
    expect(health({}).restToMana).toBe(0);
    expect(health({ restBelowMana: 0.4, restToMana: 0.2 })).toMatchObject({ restToMana: 0.4 });
    expect(health({ restBelowMana: 0.4, restToMana: 0.9 })).toMatchObject({ restToMana: 0.9 });
    expect(health({ restBelowMana: 0.4, restToMana: 0 })).toMatchObject({ restToMana: 0 });
  });

  /*
   * 0 is the single sit-down, not a lower bound, so it is deliberately *not*
   * lifted to the floor the way any other under-figure is. This is the one
   * place the folded pair does not behave as `loopResumeAt` did, and it is the
   * reason `LoopRunner.resumeAt` reads the floor rather than the raw ceiling.
   */
  it('leaves a 0 ceiling alone, because 0 means the single sit-down', () => {
    expect(health({ restBelow: 0.6, restTo: 0 })).toMatchObject({
      restBelow: 0.6,
      restTo: 0
    });
  });

  it('lets 0 mean never', () => {
    expect(health({ restBelow: 0, restTo: 0 })).toMatchObject({
      restBelow: 0,
      restTo: 0
    });
  });
});

/*
 * Resting before a trap (todo 01, 2026-09-10): the share of maximum a walk
 * keeps *after* the trap ahead has fired, on which the floor slides with the
 * trap's damage. 45% is the figure both of the player's own examples land on.
 */
describe('resting before a trap', () => {
  const health = (raw: Record<string, unknown>) =>
    normalizeConfig({ automation: { health: raw } }).automation.health;

  it('ships at 45%', () => {
    expect(health({}).restBeforeTraps).toBe(0.45);
  });

  it('reads a figure above one as a percentage, and 0 as never', () => {
    expect(health({ restBeforeTraps: 60 }).restBeforeTraps).toBe(0.6);
    expect(health({ restBeforeTraps: 0 }).restBeforeTraps).toBe(0);
  });
});

describe('the potion settings', () => {
  const health = (raw: Record<string, unknown>) =>
    normalizeConfig({ automation: { health: raw } }).automation.health;

  it('ships with nothing in the list, like every other list that spends things', () => {
    expect(health({}).potions).toEqual([]);
  });

  it('reads a row, trimming the name and taking the threshold as a fraction', () => {
    expect(
      health({ potions: [{ name: '  minor healing potion ', when: 'hp', below: 25, verb: 'use' }] })
        .potions
    ).toEqual([{ name: 'minor healing potion', when: 'hp', below: 0.25, verb: 'use' }]);
  });

  it('drops a row naming nothing, and one whose condition the table does not know', () => {
    expect(
      health({
        potions: [
          { name: '', when: 'hp', below: 0.3 },
          { name: 'antidote', when: 'cursed', below: 0 }
        ]
      }).potions
    ).toEqual([]);
  });

  it('normalises a verb the realm does not have, rather than sending it', () => {
    // It would be said out loud in the room.
    expect(
      health({ potions: [{ name: 'red potion', when: 'hp', verb: 'quaff' }] }).potions
    ).toEqual([{ name: 'red potion', when: 'hp', below: 0, verb: 'drink' }]);
  });
});

describe('the way out of a fight', () => {
  const retreat = (raw: Record<string, unknown>) =>
    normalizeConfig({ automation: { safety: { retreat: raw } } }).automation.safety.retreat;

  it('ships as the single step back, with no haven', () => {
    expect(retreat({})).toMatchObject({ strategy: 'step-back', safeHavenRoom: '' });
  });

  it('reads the haven strategy, and falls back from one it does not have', () => {
    expect(retreat({ strategy: 'safe-haven' }).strategy).toBe('safe-haven');
    expect(retreat({ strategy: 'teleport' }).strategy).toBe('step-back');
  });

  /*
   * The two words that used to be here. `flee` named a command this server
   * family does not have and `reverse-step` fell back to it, so a file still
   * saying either must land on the strategy that walks — never on a spelling
   * the client would quietly keep and then not act on.
   */
  it('will not read back the two strategies that named a command', () => {
    expect(retreat({ strategy: 'flee' }).strategy).toBe('step-back');
    expect(retreat({ strategy: 'reverse-step' }).strategy).toBe('step-back');
  });

  it('keeps the haven as typed, trimmed', () => {
    expect(retreat({ safeHavenRoom: '  Newhaven, Town Gates 1/2150 ' }).safeHavenRoom).toBe(
      'Newhaven, Town Gates 1/2150'
    );
  });
});

/* The teleport below the retreat (todo 813): off, between the two floors, no command. */
describe('the last-ditch teleport', () => {
  const fleeGoto = (raw: unknown) =>
    normalizeConfig({ automation: { safety: { fleeGoto: raw } } }).automation.safety.fleeGoto;

  it('ships off, under the retreat’s floor and over the hang-up’s, stating no command', () => {
    const shipped = fleeGoto(undefined);
    expect(shipped).toEqual({
      enabled: false,
      belowHealth: 0.2,
      command: '',
      resume: true,
      inParty: true
    });
    const safety = normalizeConfig({}).automation.safety;
    expect(shipped.belowHealth).toBeLessThan(safety.retreat.belowHealth);
    expect(shipped.belowHealth).toBeGreaterThan(safety.hangUp.belowHealth);
  });

  it('keeps the command literally, trimmed, and clamps the floor', () => {
    expect(fleeGoto({ command: '  sys goto silvermere ' }).command).toBe('sys goto silvermere');
    // A figure over 1 is a percentage, as every threshold here reads one.
    expect(fleeGoto({ belowHealth: 15 }).belowHealth).toBe(0.15);
    expect(fleeGoto({ enabled: 'yes' }).enabled).toBe(false);
  });
});

describe('cures and blessings', () => {
  const spells = (raw: Record<string, unknown>) =>
    normalizeConfig({ automation: { spells: raw } }).automation.spells;

  it('ships with no cure, no blessing, and the notification off', () => {
    expect(spells({}).cures).toEqual({ blindness: '', poison: '', disease: '', freedom: '' });
    expect(spells({}).blessings).toEqual([]);
    expect(spells({}).notifyPartyOnWearOff).toBe(false);
  });

  it('trims a cure name and ignores one it does not know', () => {
    expect(
      spells({ cures: { poison: ' cure poison ', freedom: ' free ', paralysis: 'x' } }).cures
    ).toEqual({
      blindness: '',
      poison: 'cure poison',
      disease: '',
      freedom: 'free'
    });
  });

  it('keys a blessing on spell and target, drops the spell-less and the duplicate, and floors the party clock', () => {
    expect(
      spells({
        blessings: [
          { spell: 'protection', minMana: 30, fallbackSeconds: 5, whileResting: true },
          // The same spell at the same target is the same row: the first
          // wins, since the order is the priority.
          { spell: 'Protection' },
          // The same spell at the *other* target is a second legitimate row —
          // self and party recast on different mechanisms.
          { spell: 'Protection', target: 'party' },
          { spell: '' },
          'nonsense',
          { spell: 'bless', target: 'party', fallbackSeconds: 5 }
        ]
      }).blessings
    ).toEqual([
      {
        spell: 'protection',
        target: 'self',
        minMana: 0.3,
        prioritizeOverHeal: false,
        inCombat: true,
        whileResting: true
      },
      {
        spell: 'Protection',
        target: 'party',
        minMana: 0,
        prioritizeOverHeal: false,
        inCombat: false,
        whileResting: false,
        fallbackSeconds: 300
      },
      {
        spell: 'bless',
        target: 'party',
        minMana: 0,
        prioritizeOverHeal: false,
        inCombat: false,
        whileResting: false,
        fallbackSeconds: 30
      }
    ]);
  });

  it('defaults inCombat by target: on for self, off for party — and only party rows carry a clock', () => {
    const rows = spells({
      blessings: [
        { spell: 'mage shield', fallbackSeconds: 600 },
        { spell: 'bless', target: 'party' },
        { spell: 'guard', target: 'party', inCombat: true }
      ]
    }).blessings;
    expect(rows.map((row) => [row.target, row.inCombat])).toEqual([
      ['self', true],
      ['party', false],
      ['party', true]
    ]);
    // A self row's clock is measured, never typed: the key is not carried.
    expect(rows.map((row) => row.fallbackSeconds)).toEqual([undefined, 300, 300]);
  });
});

describe('following somebody', () => {
  const party = (raw: Record<string, unknown>) =>
    normalizeConfig({ automation: { party: raw } }).automation.party;

  /*
   * Nothing new sent unasked: every switch off and every figure 0, but for
   * asking a joining member's @health, which the client always did, and a
   * time limit on a wait nothing starts (todo 831). The one exception is the
   * leader's @party before a portal and the wait behind it, which the user
   * asked to have on (todo 839, 2026-09-30), and par when the room is cleared
   * and every 3 rounds (the user, 2026-12-01).
   */
  it('ships sending only what the user asked to have on', () => {
    expect(party({})).toEqual({
      assistLeader: false,
      defendParty: false,
      attackLast: false,
      attackReverse: false,
      restWithLeader: false,
      askForHealBelow: 0,
      waitBelow: 0,
      waitMinutes: 2,
      ignoreWait: false,
      sneakWaitMs: 300,
      manageParty: true,
      ignoreParty: false,
      sayPanic: true,
      askHealth: true,
      parSeconds: 0,
      parAfterRound: false,
      parWhenCleared: true,
      parEveryRounds: 3,
      parAtLoss: 0.25,
      relayPortals: true,
      regroupMinutes: 0,
      // Walks nothing until a member granted `@comeback` asks.
      comebackRooms: 15,
      reinviteMinutes: 1440,
      helpWithDoors: false,
      // Stands where the party put it, so nothing is sent.
      rank: 'none'
    });
  });

  it('reads a party rank and refuses any other word', () => {
    expect(party({ rank: 'back' }).rank).toBe('back');
    expect(party({ rank: 'mid' }).rank).toBe('mid');
    expect(party({ rank: 'Front' }).rank).toBe('none');
    expect(party({ rank: 2 }).rank).toBe('none');
  });

  it('reads the switches', () => {
    expect(
      party({
        assistLeader: true,
        defendParty: true,
        restWithLeader: true,
        askForHealBelow: 0.4
      })
    ).toEqual({
      ...DEFAULT_CONFIG.automation.party,
      assistLeader: true,
      defendParty: true,
      restWithLeader: true,
      askForHealBelow: 0.4
    });
  });

  // Todo 831: MegaMUD's party settings, with its own units (`PartyWait%=50`, `PartyWaitMax=2`).
  it('reads the leading and listing settings', () => {
    expect(
      party({
        waitBelow: 50,
        waitMinutes: 5,
        ignoreWait: true,
        ignoreParty: true,
        askHealth: false,
        parSeconds: 15,
        parAfterRound: true
      })
    ).toMatchObject({
      waitBelow: 0.5,
      waitMinutes: 5,
      ignoreWait: true,
      ignoreParty: true,
      askHealth: false,
      parSeconds: 15,
      parAfterRound: true
    });
    // Absent is what the client already did: nobody waited for, and @health asked.
    expect(party({})).toMatchObject({ waitBelow: 0, askHealth: true, parSeconds: 0 });
  });

  // MegaMUD states it as a percentage (`PartyAskHeal%=50`), and so will people.
  it('reads the ask-for-healing line as a share, a percentage included', () => {
    expect(party({ askForHealBelow: 50 }).askForHealBelow).toBe(0.5);
    expect(party({ askForHealBelow: -1 }).askForHealBelow).toBe(0);
  });
});

/**
 * The union and the paths behind it, checked against the shape they address.
 *
 * The same failure `guard-fields.test.ts` exists for: a name in the type with
 * a path that leads nowhere type-checks, and the only symptom is a toolbar
 * button that reads `off` for ever and writes a key nothing looks at. The
 * table is the only place either half is written down, so this walks it.
 */
describe('the automation switches the toolbar flips', () => {
  it('every path leads to a boolean in the shipped configuration', () => {
    const bad: string[] = [];
    for (const name of AUTOMATION_SWITCH_NAMES) {
      const path = AUTOMATION_SWITCHES[name];
      if (path === 'session') continue;
      let node: unknown = DEFAULT_CONFIG.automation;
      for (const key of path) {
        node = typeof node === 'object' && node !== null ? (node as never)[key] : undefined;
      }
      if (typeof node !== 'boolean') bad.push(`${name} -> ${path.join('.')}`);
    }
    expect(bad, `switches whose path is not a boolean: ${bad.join(', ')}`).toEqual([]);
  });

  /* Todo 20261102-1830-01: auto-combat is the session's, and the only switch that is. */
  it('holds auto-combat in the session and every other switch in the file', () => {
    const held = AUTOMATION_SWITCH_NAMES.filter(isHeldSwitch);
    expect(held).toEqual(['combat']);
    expect(Object.keys(HELD_DEFAULTS)).toEqual(held);
    const file = configSwitches(DEFAULT_CONFIG.automation);
    expect('combat' in file).toBe(false);
    expect(Object.keys(file)).toHaveLength(AUTOMATION_SWITCH_NAMES.length - held.length);
    // Both halves together are every switch, the session's answer winning.
    const all = automationSwitches(file, { combat: false });
    expect(Object.keys(all).sort()).toEqual([...AUTOMATION_SWITCH_NAMES].sort());
    expect(all.combat).toBe(false);
    expect(switchIsOn(DEFAULT_CONFIG.automation, { combat: false }, 'combat')).toBe(false);
    expect(switchIsOn(DEFAULT_CONFIG.automation, { combat: true }, 'combat')).toBe(true);
  });

  it('reads each one out of a resolved configuration', () => {
    const on: AppConfig = {
      ...DEFAULT_CONFIG,
      automation: { ...DEFAULT_CONFIG.automation, enabled: true }
    };
    expect(readAutomationSwitch(on.automation, 'automation')).toBe(true);
    expect(readAutomationSwitch(on.automation, 'retaliate')).toBe(true);
    // Off by default, like most of what is automated.
    expect(readAutomationSwitch(on.automation, 'retreat')).toBe(false);
    // The exceptions: a route that stops at a shut door stops for no reason a
    // player would recognise (2026-09-07), bashing is gated on the realm's own
    // strength number, and picking on the sheet's Picklocks (todo 50).
    expect(configSwitches(on.automation).bashDoors).toBe(true);
    expect(configSwitches(on.automation).openDoors).toBe(true);
    expect(configSwitches(on.automation).pickLocks).toBe(true);
  });

  it('refuses a name that is not one', () => {
    expect(asAutomationSwitch('combat')).toBe('combat');
    expect(asAutomationSwitch('combat.enabled')).toBeNull();
    expect(asAutomationSwitch(7)).toBeNull();
    expect(asAutomationSwitch('toString')).toBeNull();
  });
});

/*
 * The two coin lists are exclusive, and the file is where that is enforced: a
 * coin on both would be picked up and dropped for ever, one command each way.
 */
describe('the coins collected and the coins shed', () => {
  const loot = (raw: Record<string, unknown>) =>
    normalizeConfig({ automation: { loot: raw } }).automation.loot;

  it('ships collecting all five and shedding none', () => {
    expect(DEFAULT_CONFIG.automation.loot.coinKinds).toEqual([...DENOMINATIONS]);
    expect(DEFAULT_CONFIG.automation.loot.discardKinds).toEqual([]);
  });

  it('keeps a coin a file names on both lists, rather than shedding it', () => {
    // Only one of the two readings throws money away, so an ambiguous file
    // resolves towards keeping.
    const after = loot({ coinKinds: ['gold', 'copper'], discardKinds: ['copper', 'silver'] });
    expect(after.coinKinds).toEqual(['gold', 'copper']);
    expect(after.discardKinds).toEqual(['silver']);
  });

  it('refuses a word that is not a denomination', () => {
    expect(loot({ coinKinds: [], discardKinds: ['copper', 'groats'] }).discardKinds).toEqual([
      'copper'
    ]);
  });

  it('leaves a coin on neither list alone, which is how a purse is kept', () => {
    const after = loot({ coinKinds: ['gold'], discardKinds: ['runic'] });
    expect(after.coinKinds).toEqual(['gold']);
    expect(after.discardKinds).toEqual(['runic']);
    for (const list of [after.coinKinds, after.discardKinds]) expect(list).not.toContain('copper');
  });
});

describe('the monster list, merged across scopes rather than replaced', () => {
  it('keeps a monster only one scope names', () => {
    const merged = mergeMobRules(
      [{ mob: 'rat', treat: 'low' }],
      [{ mob: 'sewer rat', treat: 'last' }],
      [{ mob: 'dragon', treat: 'first' }]
    );
    expect(merged.map((row) => row.mob).sort()).toEqual(['dragon', 'rat', 'sewer rat']);
  });

  /*
   * The whole reason this list is merged and every other one is replaced: a
   * character that wants the realm's rules plus one row of its own must not
   * have to restate the realm's.
   */
  it('lets the narrowest scope win for a monster two of them name', () => {
    const merged = mergeMobRules(
      [{ mob: 'rat', treat: 'low' }],
      [{ mob: 'rat', treat: 'high' }],
      [{ mob: 'rat', treat: 'first' }]
    );
    expect(merged).toEqual([{ mob: 'rat', treat: 'first' }]);
  });

  it('lets the realm win over the global list where the character is silent', () => {
    const merged = mergeMobRules(
      [{ mob: 'rat', treat: 'low' }],
      [{ mob: 'rat', treat: 'last' }],
      []
    );
    expect(merged).toEqual([{ mob: 'rat', treat: 'last' }]);
  });

  it('keys a row the way the wire spells a monster', () => {
    const merged = mergeMobRules([{ mob: 'The Giant Rat', treat: 'low' }], [], []);
    expect(merged).toEqual([{ mob: 'giant rat', treat: 'low' }]);
  });

  it('drops a row naming no monster, which could only ever match nothing', () => {
    expect(normalizeMobRules([{ mob: '   ', treat: 'first' }])).toEqual([]);
  });

  /*
   * The runtime half of a closed union. Dropped rather than defaulted to
   * `default`: a typo that became a row reading as deliberate and doing
   * nothing is worse than one that is visibly absent.
   */
  it('drops a row whose treatment the table does not know', () => {
    expect(normalizeMobRules([{ mob: 'rat', treat: 'urgent' }])).toEqual([]);
  });

  /*
   * `never` is the refusal the flat `avoid` list used to be, and it merges by
   * the same rule as a band: a character that leaves the town guard alone
   * where the realm ranks it `first` leaves it alone.
   */
  it('lets a character leave alone what a broader scope ranks', () => {
    const merged = mergeMobRules(
      [{ mob: 'town guard', treat: 'first' }],
      [],
      [{ mob: 'town guard', treat: 'never' }]
    );
    expect(merged).toEqual([{ mob: 'town guard', treat: 'never' }]);
  });

  it('keeps the first row for a monster and drops a later duplicate', () => {
    expect(
      normalizeMobRules([
        { mob: 'rat', treat: 'first' },
        { mob: 'the rat', treat: 'last' }
      ])
    ).toEqual([{ mob: 'rat', treat: 'first' }]);
  });
});

/* Todo 816: how a banded row fights its monster, on the row rather than a second list. */
describe('how a row says to fight its monster', () => {
  it('reads the spell, its casts and no backstab off a banded row', () => {
    expect(
      normalizeMobRules([
        {
          mob: 'orc shaman',
          treat: 'first',
          cast: { spell: ' magic missile ', times: 2 },
          noBackstab: true
        }
      ])
    ).toEqual([
      {
        mob: 'orc shaman',
        treat: 'first',
        cast: { spell: 'magic missile', times: 2 },
        noBackstab: true
      }
    ]);
  });

  it('writes nothing a row does not say', () => {
    expect(normalizeMobRules([{ mob: 'rat', treat: 'low', noBackstab: 'yes' }])).toEqual([
      { mob: 'rat', treat: 'low' }
    ]);
  });

  /* A cast of nothing is not a cast; a count past MegaMUD's own 99 is 99. */
  it('drops a cast naming no spell and clamps its count', () => {
    expect(normalizeMobRules([{ mob: 'rat', treat: 'low', cast: { times: 3 } }])).toEqual([
      { mob: 'rat', treat: 'low' }
    ]);
    expect(
      normalizeMobRules([{ mob: 'rat', treat: 'low', cast: { spell: 'mmis', times: 500 } }])
    ).toEqual([{ mob: 'rat', treat: 'low', cast: { spell: 'mmis', times: 99 } }]);
  });

  /* A monster left alone is fought with nothing. */
  it('carries no way of fighting a monster it leaves alone', () => {
    expect(
      normalizeMobRules([{ mob: 'town guard', treat: 'never', cast: { spell: 'mmis', times: 1 } }])
    ).toEqual([{ mob: 'town guard', treat: 'never' }]);
    const row = { mob: 'rat', treat: 'low' as const, cast: { spell: 'mmis', times: 1 } };
    expect(treated(row, 'never')).toEqual({ mob: 'rat', treat: 'never' });
    expect(treated(row, 'first')).toEqual({ ...row, treat: 'first' });
  });

  it('keeps the narrowest scope’s row whole when merging', () => {
    const own = { mob: 'rat', treat: 'high' as const, cast: { spell: 'mmis', times: 1 } };
    expect(mergeMobRules([{ mob: 'rat', treat: 'low' }], [], [own])).toEqual([own]);
  });

  it('finds the row for a monster however the room spells it', () => {
    const rows = normalizeMobRules([{ mob: 'giant rat', treat: 'last' }]);
    expect(mobRuleFor(rows, 'The Giant Rat')?.treat).toBe('last');
    expect(mobRuleFor(rows, 'rat')).toBeUndefined();
  });
});

/* Todo 148: Auto-Rest off, no journey stands still for a vital; on, the same figures hold. */
describe('Auto-Rest and the journey holds', () => {
  const health = { ...DEFAULT_CONFIG.automation.health, restBelow: 0.5, restBelowMana: 0.5 };
  const vitals = { hp: 20, hpMax: 100, mana: 10, manaMax: 100 };

  it('holds under the floors with it on', () => {
    expect(stillFor('health', vitals, health, false, 0.1)).toBe(true);
    expect(stillFor('mana', vitals, health, false, 0.1)).toBe(true);
  });

  it('holds nothing with it off, and lets a held one go', () => {
    const off = { ...health, autoRest: false };
    expect(stillFor('health', vitals, off, false, 0.1)).toBe(false);
    expect(stillFor('health', vitals, off, true, 0.1)).toBe(false);
    expect(stillFor('mana', vitals, off, true, 0.1)).toBe(false);
  });

  it('reads a missing or mistyped key as on', () => {
    expect(normalizeConfig({}).automation.health.autoRest).toBe(true);
    expect(
      normalizeConfig({ automation: { health: { autoRest: 'no' } } }).automation.health.autoRest
    ).toBe(true);
    expect(
      normalizeConfig({ automation: { health: { autoRest: false } } }).automation.health.autoRest
    ).toBe(false);
  });
});

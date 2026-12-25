/**
 * The desktop smoke's harness: the fake MUD host, the app launched against it,
 * the CDP client and every wait and check the area files share. Importing it
 * starts the app; `scripts/smoke.mjs` runs the areas in order against it. See
 * `mudengine-verify` › `parts/harnesses.md`.
 */
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { parseDocument } from 'yaml';

// The UI's own words, read from the dictionary the app renders: a check finds
// copy by its key, never by its wording (run under `scripts/lib/register.mjs`).
// A key the dictionary lacks throws, so a renamed key stops the run loudly.
import { literalsOf, phrase, phraseOfAny, sentence } from '../../src/main/app/copyMatch.ts';
import { normalizeInternal } from '../../src/shared/internal.ts';
import { holdPort } from '../lib/port-lock.mjs';
import { spawnElectron, useVirtualDisplay } from '../lib/display.mjs';
import { dropdowns } from '../lib/dropdown.mjs';

/*
 * Every pattern here is case-blind: a CSS `text-transform` reaches
 * `innerText`, and the case is the stylesheet's to choose.
 */
export const CASE_BLIND = { flags: 'i' };

/** What a dictionary string renders as, each placeholder matching `fill`. */
export const copyShape = (key, fill) => phrase(key, {}, { ...CASE_BLIND, fill });
/** The same, filled with `params` where given, or with anything where not. */
export const copyRx = (key, params = {}) => phrase(key, params, CASE_BLIND);
/**
 * The same, as the whole of an element's text: `isCopy` in Node, and in a page
 * string as `${copyWhole(key)}.test(el.innerText.trim())` (it prints as a
 * regex literal, `/` escaped), so both sides compare by one rule.
 */
export const copyWhole = (key, params = {}) => sentence(key, params, CASE_BLIND);

/** Any of several dictionary strings, as one pattern. */
export const copyRxAny = (...keys) => phraseOfAny(keys, {}, CASE_BLIND);

/**
 * The longest run of a dictionary string's own words, placeholders aside: what
 * to type into a filter to find a row whose filled-in label is not known here.
 */
export const copyStem = (key) =>
  literalsOf(key)
    .map((part) => part.trim())
    .reduce((longest, part) => (part.length > longest.length ? part : longest), '');

/** A tab's mark counting alerts, one or several. */
export const alertMark = copyRxAny('tabs.tab.alertSingular', 'tabs.tab.alertPlural');

/** A lap the Navigation card reports as under way, in any of its states. */
export const lapGoing = copyRxAny(
  'cards.navigation.loop.statusRunning',
  'cards.navigation.loop.statusFighting',
  'cards.navigation.loop.statusResting'
);

/** This repository's own version, which is the one a bug report must name. */
export const pkg = JSON.parse(
  fs.readFileSync(new URL('../../package.json', import.meta.url), 'utf8')
);

export const IAC = 255,
  WILL = 251,
  DO = 253,
  SB = 250,
  SE = 240,
  GA = 249;
export const OPT_ECHO = 1,
  OPT_SGA = 3,
  OPT_TTYPE = 24,
  OPT_NAWS = 31;

export const CDP_PORT = 9333;
await holdPort(CDP_PORT, 'smoke');
/**
 * The session this harness drives.
 *
 * Every session-scoped call over the bridge names its character. There is one
 * until profiles supply real ids, but the harness passes it explicitly for the
 * same reason the client does: a call that does not say which character it
 * means is the bug the addressed contract exists to prevent, and a test harness
 * quietly exercising a different shape from the app is how automatic login
 * stayed broken for three phases.
 */
export const SESSION = 'smoke';

/** What the client asks the realm on entering it, per the shipped defaults. */
export const DEFAULT_PROBE = ['rm', 'st', 'i', 'exp', 'sc', 'l'];
export const SHOT = path.resolve('out/smoke-screenshot.png');
export const keepOpen = process.argv.includes('--keep-open');

/**
 * The run gets its own home directory rather than touching the developer's.
 *
 * One variable for the whole tree — the options, the characters, the servers,
 * the loops and every record the client keeps — which is the property worth
 * exercising: `MUDENGINE_HOME` has to relocate all of it together, or a test
 * run writes into somebody's real characters. It also pins values the checks
 * below assert on, so this doubles as coverage of the YAML reaching the
 * renderer.
 */
export const HOME = path.resolve('out/smoke-home');
fs.rmSync(HOME, { recursive: true, force: true });
export const CONFIG = path.join(HOME, 'global', 'default.yaml');

/*
 * No dead-link hang-up in this run. The fixture below answers four commands
 * and keeps silent after every other, which no realm does -- it answers each
 * line with at least its status line. `LinkWatch` reads fifteen seconds of
 * that silence after a line as a dead link, correctly, hangs up and dials
 * back, and a run then holds a socket per redial: two log files, a second
 * character counted as the third socket, and a remount checked mid-dial.
 * `LinkWatch.test.ts` owns that behaviour; the fixture cannot honestly
 * exercise it. And the fallback poll an hour away, so a toolbar press and a
 * loop written by hand are seen through the store and the directory watch,
 * never the poll (todo 137). And the Talk card's scroll hold at eight seconds:
 * the shipped forty-five, waited out, was a quarter of the run (2026-12-25).
 * The shipped template otherwise, comments and all.
 */
const TALK_HOLD_MS = 8000;
export const SNAP_DISTANCE = (() => {
  const internal = parseDocument(fs.readFileSync('resources/config/internal.yaml', 'utf8'));
  if (!internal.hasIn(['tuning', 'reconnect', 'silentForMs'])) {
    throw new Error('internal.yaml has no tuning.reconnect.silentForMs to switch off');
  }
  internal.setIn(['tuning', 'reconnect', 'silentForMs'], 0);
  internal.setIn(['tuning', 'files', 'pollIntervalMs'], 3_600_000);
  internal.setIn(['tuning', 'view', 'talkFollowResumeMs'], TALK_HOLD_MS);
  fs.mkdirSync(HOME, { recursive: true });
  fs.writeFileSync(path.join(HOME, 'internal.yaml'), internal.toString(), 'utf8');
  // How near a dragged card must come to another's edge to snap to it, as the
  // app reads it from this file.
  return normalizeInternal(internal.toJS()).tuning.view.snapDistance;
})();
export const SMOKE_FONT = 'LucidaProgrammer Nerd Font Mono';
export const SMOKE_FONT_SIZE = 15;
fs.mkdirSync(path.dirname(CONFIG), { recursive: true });

export const writeConfig = (theme) =>
  fs.writeFileSync(
    CONFIG,
    [
      'connection:',
      '  host: 127.0.0.1',
      '  port: 1',
      '  encoding: cp437',
      'terminal:',
      '  font:',
      '    family:',
      `      - ${SMOKE_FONT}`,
      `    size: ${SMOKE_FONT_SIZE}`,
      '  scrollback: 12345',
      'ui:',
      '  density: auto',
      // Stated, not inherited: the shipped default is `left`, so this also
      // proves the options file still wins.
      '  tabs: top',
      `  theme: ${theme}`,
      // Pinned rather than defaulted: the band assertions below are about these
      // numbers, and a change to the shipped default should not quietly move
      // what this run is checking.
      '  vitals:',
      '    hp:',
      '      caution: 0.5',
      '      critical: 0.25',
      '    mana:',
      '      caution: 0.5',
      '      critical: 0.25',
      /*
       * No desktop notifications from a test run (2026-09-10, todo 01). Two
       * reasons and both stand on their own: a harness must not put real
       * notifications on somebody's screen, which is the same rule that makes
       * every harness here refuse a session without `xvfb-run` rather than
       * steal the keyboard; and under `xvfb` there is no notification service
       * to take them, where the call can leave Electron's browser process
       * waiting on a bus nothing answers -- a run that then hangs on the next
       * `Runtime.evaluate` rather than failing a check. The Alerts card is
       * asserted either way; what is switched off here is only the third
       * reading of it.
       */
      '  alerts:',
      '    desktop:',
      '      enabled: false',
      'logging:',
      '  enabled: true',
      `  directory: '${LOG_DIR}'`,
      ''
    ].join('\n'),
    'utf8'
  );

/**
 * A wiped Electron profile per run.
 *
 * Without this the app reuses the developer's real profile, so `localStorage`
 * -- which holds the theme and density overrides -- carries over between runs
 * and silently changes what the assertions below see. A stale override there
 * masked a genuine precedence bug once already.
 */
/**
 * The realm the character plays on, as a directory of its own.
 *
 * It used to be a `profiles:` list inside the options file, which is the shape
 * a realm had before it acquired a login script and loops of its own. There is
 * no such key any more -- a realm is a file -- so writing one here is what
 * makes the character below resolvable at all.
 */
export const REALMS_DIR = path.join(HOME, 'servers');
export const writeRealm = () => {
  const dir = path.join(REALMS_DIR, 'smoke-realm');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'server.yaml'),
    ['name: Smoke Realm', 'host: 127.0.0.1', `port: ${PORT}`, 'encoding: cp437', ''].join('\n'),
    'utf8'
  );
};

export const PROFILE = path.resolve('out/smoke-profile');
fs.rmSync(PROFILE, { recursive: true, force: true });

/** Session logs land here, wiped per run so the assertion below is about this run. */
export const LOG_DIR = path.resolve('out/smoke-logs');

/**
 * Characters live under the home directory, one directory each, with their own
 * loops beside them.
 *
 * Wiping HOME above takes the world memory with it, which matters for the same
 * reason the Electron profile is wiped: that record is *permanent* by design,
 * and a second run starting out already knowing what the first one found would
 * assert nothing.
 */
export const PROFILES_DIR = path.join(HOME, 'profiles');

/**
 * One character, plus one file that cannot be one.
 *
 * The whole run is driven through `smoke.yaml`: the session id every
 * session-scoped call uses is the *filename*, so if profiles did not load,
 * nothing below this point would address a session that exists. `broken.yaml`
 * is there to prove the other half of the rule -- one unparseable profile is
 * reported and skipped, and must not cost you the characters that are fine.
 */
export const writeProfiles = () => {
  fs.rmSync(PROFILES_DIR, { recursive: true, force: true });
  const character = (id) => {
    fs.mkdirSync(path.join(PROFILES_DIR, id), { recursive: true });
    return path.join(PROFILES_DIR, id, 'profile.yaml');
  };
  fs.writeFileSync(
    character('smoke'),
    [
      'name: Smoke Character',
      // By name, from the realm directory beside the options file.
      'server: Smoke Realm',
      'autoConnect: false',
      'accent: amber',
      // A sparse overlay: everything not mentioned is inherited.
      'automation:',
      '  idle:',
      '    afterSeconds: 111',
      /*
       * Running away, switched on for this character only.
       *
       * Worth driving through the real client rather than only in a unit test:
       * it is a safety feature that sends a command on its own, and the failure
       * nobody would notice is it quietly not firing.
       *
       * **The threshold is under the fixture's own health on purpose.** The
       * character sits at 98/400 -- under a quarter -- for the whole run, so a
       * threshold of 0.3 fires the escape continuously, and the escape is a
       * *move* now. A move nothing answers stands the whole client down:
       * `Walker.start` refuses across one, `LoopRunner.advance` waits on one,
       * auto-combat will not open a fight through one. Measured here, not
       * reasoned about -- with 0.3 it took fourteen checks down with it, about
       * the loop, the route, the Combat card and the room this client learns
       * its way into, and every one of them was the harness rather than the
       * client. The escape section below drops the health itself, asserts, and
       * answers the move.
       */
      '  safety:',
      '    retreat:',
      '      enabled: true',
      '      belowHealth: 0.1',
      /*
       * Resting under the fixture's health too, for the same reason: the
       * smoke loop starts on its first stop, and a lap standing on a stop at
       * 98/400 holds to rest and never sends the step the loop checks read.
       */
      '  health:',
      '    restBelow: 0.2',
      /*
       * No `abil` of the session's own (asked on entry since 2026-11-10). The
       * quest book's checks mark steps by hand before any listing, and then
       * send `abil` themselves to see the realm's count take over.
       */
      '  asks:',
      '    abilities: false',
      ''
    ].join('\n'),
    'utf8'
  );

  /*
   * A loop from the fixture's room (1/2140) over the two shops beside it, so
   * the palette carries a "Loop:" command and starting it sends a real step.
   * The fixture never answers the rooms; the check stops the loop and settles
   * the in-flight move itself, like the route-panel check above. The first stop
   * is the room the character stands in, so the lap is reached at Start: a lap
   * still walking out to its loop is drawn as routing (`navigationFace`), and
   * the checks below are of the Loop face.
   *
   * A **file in the character's own loops directory**, which is where a loop
   * lives now -- and driving it from there is what proves the scope reaches
   * the running client rather than only the settings screen.
   */
  fs.mkdirSync(path.join(PROFILES_DIR, 'smoke', 'loops'), { recursive: true });
  fs.writeFileSync(
    path.join(PROFILES_DIR, 'smoke', 'loops', 'smoke-loop.yaml'),
    [
      'name: Smoke loop',
      'stops:',
      "  - 'Newhaven, Village Entrance 1/2140'",
      "  - 'Newhaven, Weapons Shop 1/2141'",
      "  - 'Newhaven, Armour Shop 1/2142'",
      ''
    ].join('\n'),
    'utf8'
  );

  fs.writeFileSync(
    character('smoke2'),
    ['name: Second Character', 'server: Smoke Realm', 'accent: violet', ''].join('\n'),
    'utf8'
  );
  fs.writeFileSync(character('broken'), 'server: [unclosed\n', 'utf8');
};
fs.rmSync(LOG_DIR, { recursive: true, force: true });

export let failures = 0;
/** Each failed check by name, which is what the baseline compares. */
export const failedNames = [];
export const log = (...a) => console.log('  ', ...a);
export const pass = (m) => log('PASS ', m);
export const fail = (m, name = m) => {
  failures += 1;
  failedNames.push(name);
  log('FAIL ', m);
};
export const check = (ok, m, detail) =>
  ok ? pass(m) : fail(`${m}${detail ? ` -- ${detail}` : ''}`, m);
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Rough sRGB luminance of a #rrggbb string, for light/dark assertions. */
export const luminanceOf = (hex) => {
  const v = hex.replace('#', '');
  if (v.length !== 6) return NaN;
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(v.slice(i, i + 2), 16) / 255);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

// --------------------------------------------------------------- fake MUD host

export const received = [];
export let clientSocket = null;

/**
 * What each accepted connection received, and in what order they arrived.
 *
 * Two characters connect in this run, so "what the server got" is no longer one
 * question. `received` stays the flat view the single-session assertions use;
 * `perSocket` is what proves a keystroke reached one character and not the
 * other.
 */
export const perSocket = [];

/**
 * Every socket still open, in accept order.
 *
 * `perSocket` holds what each connection *received*; this holds the connections
 * themselves, so a check can say something to a character whose terminal is not
 * on screen — which is the only way to test what the tab rail is for.
 */
export const liveSockets = [];

export const server = net.createServer((socket) => {
  const index = perSocket.length;
  perSocket.push([]);
  liveSockets.push(socket);
  socket.on('close', () => {
    const at = liveSockets.indexOf(socket);
    if (at !== -1) liveSockets.splice(at, 1);
  });
  clientSocket = socket;
  socket.setNoDelay(true);

  // The opening volley a BBS front end typically sends.
  socket.write(
    Buffer.from([IAC, WILL, OPT_SGA, IAC, WILL, OPT_ECHO, IAC, DO, OPT_TTYPE, IAC, DO, OPT_NAWS])
  );

  setTimeout(() => socket.write(Buffer.from([IAC, SB, OPT_TTYPE, 1, IAC, SE])), 30);

  setTimeout(() => {
    // CP437 double-line box art, ANSI colour, a status line, and a GA prompt
    // mark -- every decode path the terminal has to get right.
    const top = Buffer.from([0xc9, ...Array(30).fill(0xcd), 0xbb, 0x0d, 0x0a]);
    const mid = Buffer.from([
      0xba,
      ...Buffer.from('   Welcome to the Realm       ', 'latin1'),
      0xba,
      0x0d,
      0x0a
    ]);
    const bottom = Buffer.from([0xc8, ...Array(30).fill(0xcd), 0xbc, 0x0d, 0x0a]);

    socket.write(
      Buffer.concat([
        Buffer.from('\x1b[1;36m', 'latin1'),
        top,
        mid,
        bottom,
        // A full room, in the order the game sends one: name, description,
        // items, occupants, then exits -- which is what completes it.
        Buffer.from('\x1b[1;36mNewhaven, Village Entrance\x1b[0m\r\n', 'latin1'),
        Buffer.from('    A dusty path leads away from the gates.\r\n', 'latin1'),
        Buffer.from('\x1b[0;36mYou notice newbie manual, grey robes here.\x1b[0m\r\n', 'latin1'),
        Buffer.from('\x1b[0;35mAlso here: Nathaniel.\x1b[0m\r\n', 'latin1'),
        // The stat sheet, which is the only source of maxima.
        Buffer.from('Name:   Rayzor              Lives/CP: 3/12\r\n', 'latin1'),
        Buffer.from('Race:   Human      Exp:      1500   Perception:  20\r\n', 'latin1'),
        Buffer.from('Class:  Warrior    Level:    4      Stealth:     10\r\n', 'latin1'),
        // 98/400 and 50/120: the stat sheet agrees with the status line below, and
        // the two land in different threshold bands so the HUD's red and yellow
        // are both driven for real rather than only unit-tested.
        Buffer.from('Hits:   98/400     Armour Class: 12/3   Thievery:    5\r\n', 'latin1'),
        Buffer.from('Mana:   50/120     Spellcasting: 12     Traps:       3\r\n', 'latin1'),
        Buffer.from(
          '\x1b[0;32mObvious exits: \x1b[1;33mnorth\x1b[0;32m, \x1b[1;33msouth\x1b[0m\r\n',
          'latin1'
        ),
        // A literal 0xFF in the payload, escaped as IAC IAC: must survive as one
        // byte and must not be mistaken for the start of a command.
        Buffer.from([0x9f, IAC, IAC, 0x0d, 0x0a]),
        // The in-place status-line repaint: this family rewrites the prompt with
        // ESC[79D ESC[K rather than sending a newline, which is what the line
        // tokenizer has to frame on.
        Buffer.from('\x1b[1;32m[HP=100/MA=50]:\x1b[0m\x1b[79D\x1b[K', 'latin1')
      ])
    );
  }, 120);

  // Enough lines to push the viewport off the live edge, so the jump-to-latest
  // affordance -- and the focus rule attached to it -- can actually be driven.
  setTimeout(() => {
    const filler = Array.from(
      { length: 200 },
      (_, i) => `\x1b[0;37mThe torchlight flickers. (${i})\x1b[0m\r\n`
    ).join('');
    socket.write(Buffer.from(filler, 'latin1'));
  }, 200);

  // Last of all, and deliberately unterminated: a prompt is a line that ends
  // because the server stopped talking. Nothing follows it, so the only thing
  // that can release it is the idle flush.
  setTimeout(() => {
    socket.write(
      Buffer.concat([
        // Somebody talking, so the conversation feed has something to hold.
        Buffer.from('\x1b[0;36mNathaniel gossips: anyone selling a rope?\x1b[0m\r\n', 'latin1'),
        // A link, because people paste them and a link that has to be retyped
        // is a link nobody follows. And a scheme that is not the web, which
        // must stay text: this is somebody else's typing.
        Buffer.from(
          '\x1b[0;36mSoul gossips: map at https://example.test/newhaven (file:///etc/passwd)\x1b[0m\r\n',
          'latin1'
        ),
        Buffer.from('\x1b[0;35mRayth telepaths: meet me at the docks\x1b[0m\r\n', 'latin1'),
        // Two things the Alerts card ranks differently: a command that did not
        // run, and somebody arriving. Real server phrasings, so the card is
        // proven against the actual classifier rather than against a fixture
        // written to match it.
        Buffer.from('\x1b[0;31mThere is no exit in that direction!\x1b[0m\r\n', 'latin1'),
        // A fight: the server's own marker, this character swinging, and two
        // things swinging back. What it is *hitting* and what is *hitting it*
        // are different questions, and the second is what decides a retreat.
        Buffer.from('\x1b[1;31m*Combat Engaged*\x1b[0m\r\n', 'latin1'),
        Buffer.from('\x1b[0;37mYou slash the orc rogue for 12 damage!\x1b[0m\r\n', 'latin1'),
        Buffer.from('\x1b[0;31mThe orc rogue slashes you for 5 damage!\x1b[0m\r\n', 'latin1'),
        Buffer.from('\x1b[0;31mThe giant rat bites you for 2 damage!\x1b[0m\r\n', 'latin1'),
        Buffer.from('\x1b[0;33mSoul just entered the Realm.\x1b[0m\r\n', 'latin1'),
        /*
         * An inventory long enough to wrap, exactly as the live realm sends
         * one: the server formats to a width of its own and puts a real CRLF at
         * the fold, so only the first line says `You are carrying`. The tail
         * used to be dropped in silence and the card listed half a kit.
         */
        /*
         * Coins first, which is where the server prints them, and all five so
         * the row has something to shorten. They are *not* items: the pack
         * listing states them separately and the card counts them separately.
         */
        Buffer.from(
          'You are carrying 2 runic coins, 16 platinum pieces, 353 gold crowns, 450 silver\r\n',
          'latin1'
        ),
        Buffer.from(
          'nobles, 7 copper farthings, padded helm (Head), padded vest (Torso), padded gloves\r\n',
          'latin1'
        ),
        /*
         * The tail, folded by the server at a width of its own choosing — and
         * the *quarterstaff carries no slot*, deliberately. Two later checks
         * turn on this line and they want opposite things from it: the boots
         * are worn and listed, so taking them off and putting them back on has
         * a slot to remember; the quarterstaff is merely carried, so wielding
         * it later is the case where the client knows something is in use and
         * honestly does not know where. Annotating both left the second with
         * nothing to test.
         */
        /*
         * And one **quest** sundry, which is what the Quest card's ticks are
         * read off: PhoenixQuest's sixth step asks for four things and this is
         * one of them, so the track has a row that is held and three that are
         * not — the positive control for an assertion about a tick.
         */
        Buffer.from(
          '(Hands), padded pants (Legs), padded boots (Feet), quarterstaff, cave roots\r\n',
          'latin1'
        ),
        Buffer.from('You have no keys.\r\n', 'latin1'),
        // The server's own total for those coins, at the measured ladder:
        // 2 000 000 + 160 000 + 35 300 + 4 500 + 7.
        Buffer.from('Wealth: 2199807 copper farthings\r\n', 'latin1'),
        Buffer.from('Encumbrance: 500/3360 - None [14%]\r\n', 'latin1'),
        // Picked up *after* the listing, which is the shape that matters: a
        // listing is authoritative and replaces what is there, and the
        // broadcasts the server volunteers keep it true until the next one.
        Buffer.from('\x1b[0;33mYou took a healing potion.\x1b[0m\r\n', 'latin1'),
        /*
         * A status line, for the same reason one sits between the `who` listing
         * and the party listing below: **a batch ends on a status line or not
         * at all** (`Classifier.feedBatch`, and `maxLines` is 20). Without one
         * here the inventory batch stays open, swallows `Current Adventurers`
         * and everything under it, and the `who` listing is never framed — so
         * the roster arrives empty and the Realm card has nothing to show. The
         * fixture's own note two blocks down warns about exactly this; the
         * inventory listing above needs the same courtesy.
         */
        Buffer.from('\x1b[1;32m[HP=98/MA=50]:\x1b[0m\r\n', 'latin1'),
        // A `who` listing, verbatim in shape from `npm run probe:who`. The
        // alignment column is the PvP-relevant one.
        Buffer.from('\x1b[0;36m         Current Adventurers\x1b[0m\r\n', 'latin1'),
        Buffer.from('\x1b[0;36m         ===================\x1b[0m\r\n', 'latin1'),
        Buffer.from(
          '\x1b[0;37m         Rayzor                -  Apprentice S\x1b[0m\r\n',
          'latin1'
        ),
        Buffer.from('\x1b[0;31m         Outlaw   Grimjaw     -  Cutpurse\x1b[0m\r\n', 'latin1'),
        /*
         * A status line closes the `who` batch before the next listing starts.
         * Two batches back to back is not a shape the server sends, and letting
         * one run into the other is how the first gets eaten.
         *
         * Terminated, unlike the prompt at the end of this volley: an
         * unterminated line is framed together with whatever follows it, which
         * would glue the status line to the party header and match neither.
         */
        Buffer.from('\x1b[1;32m[HP=98/MA=50]:\x1b[0m\r\n', 'latin1'),
        // Somebody who walks in after the listing, and so is a name and nothing
        // else: the Realm card's unknown. Soul's arrival above comes before the
        // listing, which drops her as gone.
        Buffer.from('\x1b[0;33mVaga just entered the Realm.\x1b[0m\r\n', 'latin1'),
        // A travel party, verbatim in shape from `npm run probe:party` with two
        // characters on the local server. The mana column is present only for a
        // class that has any -- exactly as in the status line.
        Buffer.from(
          '\x1b[0;36mThe following people are in your travel party:\x1b[0m\r\n',
          'latin1'
        ),
        Buffer.from(
          '\x1b[0;37m  Rayzor                        (Warrior)             [H:100%]  - Frontrank\x1b[0m\r\n',
          'latin1'
        ),
        Buffer.from(
          '\x1b[0;37m  Brakkle                       (Ninja)               [H:100%]  - Frontrank\x1b[0m\r\n',
          'latin1'
        ),
        Buffer.from(
          '\x1b[0;37m  Soul                          (Paladin)    [M:100%] [H:100%]  - Backrank\x1b[0m\r\n',
          'latin1'
        ),
        Buffer.from('\x1b[1;32m[HP=98/MA=50]:\x1b[0m\r\n', 'latin1'),
        /*
         * And again, with somebody hurt -- sitting down, and followed.
         *
         * Two listings, because an alert fires on the *crossing*: "they were
         * already hurt when I looked" is not news, and one listing cannot tell
         * the difference between somebody who just got hit and somebody who has
         * been at 40% all evening.
         *
         * The `R` between the health and the rank is what a resting member
         * looks like, and it used to match nothing: the row qualified as
         * nothing, two members became one, and one member is not a party -- so
         * the whole card *disappeared* the moment somebody sat down. It is here
         * rather than in a unit test because that is where it was seen.
         *
         * `You are following ...` is printed above the roster only for a
         * character that is not at the head of the party, and the card puts
         * whoever that names first however the listing arrived.
         */
        Buffer.from('\x1b[0;36mYou are following Soul.\x1b[0m\r\n', 'latin1'),
        Buffer.from(
          '\x1b[0;36mThe following people are in your travel party:\x1b[0m\r\n',
          'latin1'
        ),
        Buffer.from(
          '\x1b[0;37m  Rayzor                        (Warrior)             [H:100%]  - Frontrank\x1b[0m\r\n',
          'latin1'
        ),
        Buffer.from(
          '\x1b[0;37m  Brakkle                       (Ninja)               [H:100%]  - Frontrank\x1b[0m\r\n',
          'latin1'
        ),
        Buffer.from(
          '\x1b[0;37m  Soul                          (Paladin)    [M: 62%] [H:40%] R - Backrank\x1b[0m\r\n',
          'latin1'
        ),
        /*
         * Soul's client answering `@health` -- the one line that gives a party
         * member a *maximum*. The roster is percentage-only, so without this
         * the card can say `40%` and never `40% of 4,434`; 1774/4434 is the
         * same 40% the row above states, so the two never disagree.
         */
        Buffer.from('\x1b[0;35mSoul telepaths: {HP=1774/4434,MA=320/516}\x1b[0m\r\n', 'latin1'),

        // Distinguishable per connection, so cross-talk between two characters
        // is visible rather than inferred. Sent after the filler above, or it
        // would fall out of the renderer's 200-line stream window before
        // anything could read it.
        Buffer.from(`\x1b[0;37mmarker-for-connection-${index}\x1b[0m\r\n`, 'latin1'),
        /*
         * A bank's name, alone, as its own line. Every room the realm calls
         * this is a bank, so the console draws a gold glyph after it. No
         * `Obvious exits:` follows, so the room never completes and the
         * character stays where it is. Last but one, so the row is still in
         * the viewport when the glyph is looked for -- a decoration exists in
         * the DOM only while its row is on screen.
         */
        Buffer.from('\x1b[1;36mBank of Godfrey\x1b[0m\r\n', 'latin1'),
        Buffer.from('\x1b[1;32m[HP=98/MA=50]:\x1b[0m ', 'latin1'),
        Buffer.from([IAC, GA])
      ])
    );
  }, 400);

  socket.on('data', (chunk) => {
    received.push(chunk);
    perSocket[index].push(chunk);
    /*
     * The one command this host answers: `rm`, which the client asks on
     * entering the realm so the map knows where it is. Answered the way the
     * realm answers it — echo, the location, a blank, the status line and its
     * repaint — so that the feed's quiet window has a real answer to withhold
     * and a real acknowledgement to close on.
     */
    if (/(^|\n)rm\r?\n/.test(chunk.toString('latin1'))) {
      socket.write(
        Buffer.from(
          'rm\r\nLocation: 1,2140\r\n\r\n\x1b[1;32m[HP=98/MA=50]:\x1b[0m\x1b[79D\x1b[K',
          'latin1'
        )
      );
    }
    /*
     * The second command this host answers: `abil`, GreaterMUD's ability
     * listing and the only thing on the wire that ever states a quest counter.
     * Shaped exactly as `AbilitiesCommand.cs` writes it -- five headings in a
     * fixed order, `Name(id)` padded to 26 columns, the sum after it -- so the
     * quest book downstream is being fed the real thing rather than the shape
     * the client hopes for. `GoodQuest(126)` is a quest of the shipped realm,
     * which is what makes the count land on a row the card actually lists.
     */
    if (/(^|\n)abil\r?\n/.test(chunk.toString('latin1'))) {
      socket.write(
        Buffer.from(
          [
            'abil',
            'Race',
            'AC(2)                      50',
            '',
            'Class',
            'Bash(31)                   0',
            '',
            'Worn Items',
            'AC(2)                      510',
            '',
            'Spell effects',
            '',
            'GrantedAbilities',
            'GoodQuest(126)             4',
            '',
            '\x1b[1;32m[HP=98/MA=50]:\x1b[0m\x1b[79D\x1b[K'
          ].join('\r\n'),
          'latin1'
        )
      );
    }
    /*
     * The third: a burst of somebody else's gossip, so the Talk card has a
     * backlog longer than the box it is drawn in. Nothing else on this host
     * talks after the opening script, and the follow rule is about what
     * arrives *while somebody is reading back* -- which needs a feed that is
     * still going. The realm's own sentence shape, so the classifier is being
     * fed the real thing; only the trigger is the fixture's.
     */
    if (/(^|\n)gos burst\r?\n/.test(chunk.toString('latin1'))) {
      socket.write(
        Buffer.from(
          Array.from(
            { length: 40 },
            (_, i) => `\x1b[0;36mBrackle gossips: burst ${i}\x1b[0m\r\n`
          ).join(''),
          'latin1'
        )
      );
    }
    /* And one more line, for the question of what a held feed does with it. */
    if (/(^|\n)gos onemore\r?\n/.test(chunk.toString('latin1'))) {
      socket.write(Buffer.from('\x1b[0;36mBrackle gossips: one more line\x1b[0m\r\n', 'latin1'));
    }
  });
  socket.on('error', () => {});
});

await new Promise((r) => server.listen(0, '127.0.0.1', r));
export const PORT = server.address().port;
// Written here rather than at the top: the saved server names this port.
writeConfig('light');
writeRealm();
writeProfiles();
console.log(`\nmudengine smoke test -- fake host on 127.0.0.1:${PORT}\n`);

// ------------------------------------------------------------------- launch

export const electron =
  process.platform === 'win32'
    ? 'node_modules/electron/dist/electron.exe'
    : './node_modules/electron/dist/electron';

/**
 * `ELECTRON_RUN_AS_NODE` makes the Electron binary behave as a plain Node
 * runtime: no app, no window, no `electron` module — `import { app } from
 * 'electron'` resolves to the npm shim and dies during ESM preparse before any
 * of our code runs. VS Code exports it to its own helper processes, so a run
 * launched from an integrated terminal inherits it. Strip it rather than
 * trusting the caller's environment.
 */
export const appEnv = { ...process.env, MUDENGINE_HOME: HOME };
delete appEnv.ELECTRON_RUN_AS_NODE;

export const electronArgs = [
  'out/main/index.js',
  '--no-sandbox',
  `--user-data-dir=${PROFILE}`,
  `--remote-debugging-port=${CDP_PORT}`
];

export const virtual = useVirtualDisplay(process.argv.includes('--windowed'));
if (virtual) console.log('running on a virtual display -- your focus is left alone\n');

// `detached` puts the app in its own process group so the whole tree can be
// signalled at the end.
export const child = spawnElectron(virtual, electron, electronArgs, {
  stdio: ['ignore', 'pipe', 'pipe'],
  env: appEnv,
  detached: true
});

/** Signal the app's whole process group, not just the process we spawned. */
export const killApp = (signal) => {
  try {
    process.kill(-child.pid, signal);
  } catch {
    /* already gone */
  }
};

/**
 * Ask the *app* to end, rather than signalling everything under `xvfb-run`.
 *
 * Both are in the same process group, and `xvfb-run` is a shell script that
 * traps a signal by killing its Xvfb. So a group SIGTERM is a race: Electron's
 * own handler runs the clean teardown, and Xvfb dying under it takes the X
 * connection away, which aborts the browser process where it stands. With a
 * window and a GPU process actually running — which is every real run, and not
 * the empty one this was first checked against — the abort usually wins, and
 * the client looked like it could not shut down cleanly when it could.
 *
 * So the graceful path signals the Electron process by pid and lets `xvfb-run`
 * clean up afterwards. The group SIGKILL below is unchanged: that one is for
 * runs that end badly, where leaving an Xvfb behind is the failure.
 */
export let signalledPid = null;
export let signalledArgs = '(no match)';
export const askAppToQuit = () => {
  let pid = null;
  try {
    /*
     * The *browser* process, not a renderer and not Xvfb. Electron's helpers
     * all carry `--type=` and only the browser process installs the signal
     * handler, so signalling any of the others ends a child and leaves the app
     * standing — which reads exactly like an app that ignored the signal.
     */
    const rows = execSync(`ps -o pid=,args= -g ${child.pid}`).toString().split('\n');
    for (const row of rows) {
      const match = /^\s*(\d+)\s+(.*)$/.exec(row);
      if (!match) continue;
      const [, id, args] = match;
      /*
       * Anchored at the start, because `xvfb-run` is a shell script whose own
       * command line *contains* the electron path — so an unanchored match
       * killed the wrapper, which traps the signal by killing Xvfb, which takes
       * the X connection away and aborts the browser process before its handler
       * finishes. Which is the exact failure this was written to avoid.
       */
      if (!/^\S*electron\/dist\/electron\s/.test(args) || /--type=/.test(args)) continue;
      pid = Number(id);
      signalledArgs = args.slice(0, 90);
      break;
    }
  } catch {
    /* no group left, or `ps` is not this shape: fall back to the group */
  }
  signalledPid = Number.isInteger(pid) && pid !== null && pid > 0 ? pid : -child.pid;
  try {
    process.kill(signalledPid, 'SIGTERM');
  } catch (error) {
    signalledPid = `${signalledPid} (${String(error)})`;
  }
};

// Runs that end early -- a thrown assertion, Ctrl-C, a failed attach -- must
// not leak either. Without this the leak is worst exactly when a run is going
// badly and is most likely to be repeated.
process.on('exit', () => {
  if (!keepOpen) killApp('SIGKILL');
});
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    killApp('SIGKILL');
    process.exit(1);
  });
}

export const NOISE =
  /Fontconfig|wayland|libwayland|GPU|dbus|Vulkan|MESA|gbm|EGL|invalid |Failed to shutdown/i;
export let appErr = '';
child.stderr.on('data', (d) => {
  const s = d.toString().trim();
  // Kept whole, filtered only for *display*: the noise filter exists so a run
  // is readable, and a shutdown that failed is exactly the thing it would hide.
  appErr += `${s}\n`;
  if (s && !NOISE.test(s)) process.stderr.write(`   [app] ${s}\n`);
});

/**
 * Kept, not just drained.
 *
 * The app explains itself on stdout -- notices, and the shutdown line the
 * check at the end reads. Piping it and listening to nothing is also how a
 * chatty run wedges: an unread pipe fills at 64KB and the write blocks the
 * process this harness is driving.
 */
export let appOut = '';
child.stdout.on('data', (d) => {
  appOut += d.toString();
});

// ----------------------------------------------------------------- CDP client

export async function attach() {
  for (let i = 0; i < 80; i += 1) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json();
      const page = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
      if (page) return page;
    } catch {
      /* debugger not listening yet */
    }
    await sleep(250);
  }
  throw new Error('renderer never exposed a CDP target');
}

export const target = await attach();
export const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((res, rej) => {
  ws.onopen = res;
  ws.onerror = rej;
});

export let nextId = 0;
export const inflight = new Map();
ws.onmessage = (event) => {
  const msg = JSON.parse(event.data);
  if (msg.method === 'Runtime.exceptionThrown') {
    fail(`renderer exception: ${msg.params.exceptionDetails?.text ?? 'unknown'}`);
  }
  if (msg.id && inflight.has(msg.id)) {
    inflight.get(msg.id)(msg);
    inflight.delete(msg.id);
  }
};

export const cdp = (method, params = {}) =>
  new Promise((resolve) => {
    const id = ++nextId;
    inflight.set(id, resolve);
    ws.send(JSON.stringify({ id, method, params }));
  });

export async function evaluate(expression) {
  const r = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (r.result?.exceptionDetails)
    throw new Error(
      `${r.result.exceptionDetails.text}: ${r.result.exceptionDetails.exception?.description ?? ''}`
    );
  return r.result?.result?.value;
}

/**
 * Waits for an **effect**, not for the clock.
 *
 * The whole of this harness used to be `await sleep(250)` between an action and
 * the check that read its result — 372 of them, 155 of the run's 197 seconds,
 * and every one of them both too long (the effect had landed in 20ms) and too
 * short (on a loaded machine it had not landed at all, and the check reported a
 * feature as broken). A wait on the thing being asserted is faster *and*
 * steadier, which is the rare change that is not a trade.
 *
 * Returns what the probe last answered, truthy or not, so the `check` that
 * follows still reports **what was actually there** rather than a timeout. A
 * probe that throws counts as *not yet*: reading a node that has not been drawn
 * is exactly the state being waited out.
 *
 * The default ceiling is generous on purpose — nothing waits it out in the
 * ordinary case, and it exists so a genuinely broken assertion fails as a
 * failed check with its own words rather than as a hung run.
 *
 * A wait that runs out is printed with where it was called from. Eight of them
 * cost three seconds each in a passing run on 2026-12-15: a wait for something
 * that is never true is the ceiling every time, and nothing else shows it.
 */
export async function waitFor(probe, tries = 60, every = 50) {
  let last = null;
  const t0 = Date.now();
  for (let i = 0; i < tries; i += 1) {
    try {
      last = await probe();
    } catch {
      last = null;
    }
    if (last) return last;
    await sleep(every);
  }
  // Two frames: a helper such as `settled` and the line that called it.
  const caller = (new Error().stack ?? '')
    .split('\n')
    .slice(2, 4)
    .map((f) => f.trim().replace(/^at /, ''))
    .join(' < ');
  log(`WAIT  ran out after ${Date.now() - t0}ms ${caller}`);
  return last;
}

/**
 * Waits until the card `selector` names has finished arriving, and says
 * whether it did. `card-enter` (index.css) slides a card up and fades it in,
 * so a box read during it is off where the card comes to rest and an alpha is
 * below its resting value (2026-10-17: the builder's map was measured
 * mid-arrival and the pointer landed on the corridor below the room).
 */
export const cardArrived = (selector) =>
  waitFor(async () =>
    evaluate(
      `(() => { const c = document.querySelector(${JSON.stringify(selector)}); return !!c && c.getAnimations().length === 0; })()`
    )
  );

/**
 * Waits for the room panel to hold the realm's answer. It opens before the
 * lookup answers, its heading the pending name till then, and a read in
 * between finds "This room" for any room (2026-10-02).
 */
export const peekAnswered = () =>
  waitFor(
    async () =>
      await evaluate(`(() => {
        const heading = document.querySelector('.room-peek .peek-name');
        return heading !== null && !${copyWhole('cards.roomPeek.pendingName')}.test(heading.innerText.trim());
      })()`)
  );

/**
 * Waits until reading the page answers `want`, and hands back the last answer.
 *
 * The shape most of this file wanted: do a thing, wait for the page to say what
 * it should, assert on it. `await settled(...)` in place of `await sleep(250)`
 * makes the wait the same statement as the fact.
 */
export async function settled(expression, want) {
  return waitFor(async () => {
    const value = await evaluate(expression);
    return value === want ? { value } : null;
  }).then((answer) => answer?.value ?? evaluate(expression));
}

/**
 * Reads until the reading is the one being asserted, and hands back the last
 * reading either way.
 *
 * The other half of `waitFor`, for the shape this file is mostly made of: read
 * a value out of the page, then check something about it. The wait belongs
 * *inside* the read, and handing back the last reading rather than a boolean is
 * what keeps the `check` below able to say what was actually there.
 */
export async function readUntil(read, holds, tries = 60, every = 50) {
  let last;
  for (let i = 0; i < tries; i += 1) {
    try {
      last = await read();
    } catch {
      last = undefined;
    }
    if (last !== undefined && holds(last)) return last;
    await sleep(every);
  }
  return last;
}

/**
 * Reads a file until it says what is being asserted, and hands back the last
 * reading.
 *
 * The settings screen writes itself to disk after a debounce, so a check on
 * what landed used to wait 1.6 seconds and hope. The effect is the file's own
 * contents; polling them is both faster and the only reading that cannot be too
 * short on a loaded machine. A file that is not there yet reads as empty, which
 * is exactly the state being waited out.
 */
export async function fileBecomes(file, holds, tries = 80, every = 50) {
  let last = '';
  for (let i = 0; i < tries; i += 1) {
    last = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
    if (holds(last)) return last;
    await sleep(every);
  }
  return last;
}

/** Waits for a selector to be in the document. The commonest effect of all. */
export async function shown(selector) {
  return waitFor(async () => evaluate(`!!document.querySelector(${JSON.stringify(selector)})`));
}

/**
 * Opens every leg of the route panel's Legs view and waits for their rows, so
 * a check reads the steps as the whole list drew them. A new way on screen
 * closes the legs again.
 */
export async function openLegs() {
  await evaluate(
    `document.querySelectorAll('.route-legs .route-leg-head[aria-expanded="false"]').forEach((leg) => leg.click())`
  );
  return shown('.route-legs .route-steps li');
}

/** And the other half: waits for it to be gone. A negative with its own probe. */
export async function gone(selector) {
  return waitFor(
    async () => !(await evaluate(`!!document.querySelector(${JSON.stringify(selector)})`))
  );
}

/** Presses the Jump to latest under `scope` and waits for `until` (the button itself) to go. */
export async function jumpToLatest(scope, until = `${scope} .jump-latest`) {
  await evaluate(
    `(document.querySelector(${JSON.stringify(`${scope} .jump-latest`)})?.click(), true)`
  );
  return gone(until);
}

/**
 * A real wheel over the middle of `selector`, `times` notches of `deltaY`.
 *
 * Assigning `scrollTop` moves nothing a reader can: xterm 6 scrolls the console
 * by redrawing and listens to the wheel, not to the element's scroll, and a
 * card's feed is scrolled on the compositor with its event delivered at the
 * next rendering update. The wheel is the gesture a reader makes.
 */
export async function wheelAt(selector, deltaY, times = 1) {
  const at = await evaluate(`
    (() => {
      const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
      return Math.round(r.left + r.width / 2) + ',' + Math.round(r.top + r.height / 2);
    })()
  `);
  const [x, y] = at.split(',').map(Number);
  for (let i = 0; i < times; i += 1) {
    await cdp('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: 0, deltaY });
  }
}

/**
 * Puts the route panel away by its own close, so nothing below reads a panel
 * a check left standing; its scrim takes the next real press anywhere in the
 * window. Escape cannot be trusted for it: once a walk is asked for, the
 * caret is back in the terminal and Escape goes to the game. The close is
 * addressed as the *direct* child of the search row: `ClearField` keeps a
 * clear button in the DOM whether or not it is drawn, so `.route-search
 * button` is that one and empties the field instead.
 */
export async function closeRoutePanel() {
  await evaluate(`document.querySelector('.route-panel .route-search > button')?.click()`);
  return gone('.route-panel');
}

/**
 * One painted frame, which is what a picture is taken off.
 *
 * A React commit and `scrollIntoView` are both finished as far as the DOM is
 * concerned the moment they return, and neither has reached the compositor
 * yet — which is where `Page.captureScreenshot` reads. Two frames, not one:
 * the first is the one the change is painted in, the second is this being told
 * about it after that one went out.
 */
export async function painted() {
  return evaluate(
    `new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))`
  );
}

/**
 * Has the fake host say something, and waits for the client to have **framed**
 * all of it, prompt included.
 *
 * The pair belongs together. A write returns the moment the bytes are on the
 * socket, and every check after one depends on the *client* having read them,
 * so the two used to be separated by a fixed sleep — too long in the ordinary
 * case and too short on a loaded machine. `getLines` is the framed stream the
 * parser consumes, and a line is classified in the same call that frames it,
 * so it is the nearest observable there is: the console is painted on a WebGL
 * canvas and holds no text in the DOM at all.
 *
 * **Counted, not looked for**, because the fixture says the same sentence more
 * than once — *there is no exit in that direction* answers three different
 * steps in this file — and a line still in the backscroll from the last one
 * answers for bytes that have not arrived.
 *
 * **`prompt: true` says the bytes end in a prompt the server has not closed**,
 * and then the tail has to be framed as well — which is the half that bites. A
 * prompt is a line that ends because the server went quiet, so an unterminated
 * one waits on the idle flush, a *timer* in `SessionManager`; until it fires,
 * the next thing written is appended to it. The run that found this glued
 * `*Combat Off*` onto the prompt above it, so what the classifier saw was a
 * status line: the fight never ended, the lap below stood waiting it out
 * instead of walking, and ten checks over the next fifteen hundred lines
 * failed about laps and combat arithmetic. The fixed sleep this replaces was
 * buying that flush without ever saying so. The flushed line says which it is
 * (`terminator`), so this waits on the flush itself and not on the clock.
 */
/**
 * Waits until the fake host has been sent something it had not been, and hands
 * back everything that arrived after `was`.
 *
 * The effect every check on what the client *said* is waiting for. Read in the
 * turn a key was pressed, the buffer is the one from before the keystroke
 * reached the socket — a check that passes or fails by the clock.
 */
export async function sentSince(was, holds) {
  return readUntil(async () => Buffer.concat(received).subarray(was).toString('latin1'), holds);
}

/**
 * Reads until the reading stops changing, and hands back the settled one.
 *
 * For the handful of effects that are an **animation**: the workspace mirrors
 * its grid with a transition on the column tracks, so there is no single event
 * that says it has arrived — only a box that stops moving. Three equal readings
 * rather than two, because a transition can be sampled twice inside one frame,
 * and the wait before it is on the thing that *did* change.
 */
export async function stable(read, times = 3, every = 50) {
  let last = JSON.stringify(await read());
  let run = 1;
  for (let i = 0; i < 40 && run < times; i += 1) {
    await sleep(every);
    const now = JSON.stringify(await read());
    run = now === last ? run + 1 : 1;
    last = now;
  }
  return JSON.parse(last);
}

/**
 * The command palette open **and** holding the keyboard.
 *
 * Mounted is not ready. The field takes focus in an effect after it mounts and
 * the palette's own state settles with it, so a value set on the field in the
 * turn it appeared lands on a palette that is still opening — and the shelf,
 * the groups and the pins are then read as they were before anything was typed.
 * A fixed sleep used to cover this; what actually says it is the caret.
 */
export async function paletteReady() {
  return waitFor(async () =>
    evaluate(`document.activeElement === document.querySelector('.palette input')`)
  );
}

/** A field's value as React committed it, which is not the value that was set. */
export async function valued(selector, want) {
  return readUntil(
    () => evaluate(`document.querySelector(${JSON.stringify(selector)})?.value ?? null`),
    (value) => value === want
  );
}

/**
 * The client's dropdown, as a check drives it (`scripts/lib/dropdown.mjs`):
 * `chosen(control)` is the value it shows, `choose(control, value)` opens its
 * list and presses a row, `listed(control)` is what the list offers.
 */
export const dropdown = dropdowns(evaluate);

/** The character form's Realm and Copy From dropdowns, each by its field's name. */
export const REALM_PICKER = '.settings-form label[data-field="realm"] button.select';
export const COPY_PICKER = '.settings-form label[data-field="copy-from"] button.select';

/** The Talk card's channel picker, beside its message box. */
export const TALK_PICKER = '.conversation-say button.select';

/** A dropdown's value as React committed it: `valued`, for a `button.select`. */
export async function chosenBecomes(selector, want) {
  return readUntil(
    () => dropdown.chosen(selector),
    (value) => value === want
  );
}

/** The opening volley's fight, sent again wherever the checks below need it running. */
export function fightVolley() {
  return Buffer.from(
    '\x1b[1;31m*Combat Engaged*\x1b[0m\r\n' +
      '\x1b[0;37mYou slash the orc rogue for 12 damage!\x1b[0m\r\n' +
      '\x1b[0;31mThe orc rogue slashes you for 5 damage!\x1b[0m\r\n' +
      '\x1b[0;31mThe giant rat bites you for 2 damage!\x1b[0m\r\n' +
      '\x1b[1;32m[HP=98/MA=50]:\x1b[0m\r\n',
    'latin1'
  );
}

export async function hostSays(write, holds, { prompt = false, session = SESSION } = {}) {
  const framed = async () => (await evaluate(`window.mudengine.getLines('${session}')`)) ?? [];
  // A string where the line is built from a value this run read out of the
  // realm, a pattern where the fixture wrote the words itself.
  const matches =
    typeof holds === 'string' ? (plain) => plain.includes(holds) : (plain) => holds.test(plain);
  const said = (lines) => lines.filter((line) => matches(String(line.plain ?? ''))).length;
  const flushed = (lines) => lines.filter((line) => line.terminator === 'flush').length;
  const before = await framed();
  const wasSaid = said(before);
  const wasFlushed = flushed(before);
  await write();
  return readUntil(
    framed,
    (lines) => said(lines) > wasSaid && (!prompt || flushed(lines) > wasFlushed)
  );
}

await cdp('Runtime.enable');
await cdp('Page.enable');

for (let i = 0; i < 60; i += 1) {
  if (await evaluate(`!!document.querySelector('.status-rail')`)) break;
  await sleep(250);
}
pass('renderer mounted');

// From the startup section, read by others too.

// -------------------------------------------------------------- assert: focus

/** Where focus is, as a stable description. */
export const focusPath = () =>
  evaluate(`
    (() => {
      const el = document.activeElement;
      if (!el || el === document.body) return 'body';
      if (el.closest('.terminal-cell')) return 'terminal';
      if (el.closest('.palette')) return 'palette';
      if (el.closest('.conversation-say')) return 'say';
      if (el.closest('.status-rail')) return 'rail:' + (el.className || el.tagName);
      return el.tagName + '.' + el.className;
    })()
  `);

// From the wire section, read by others too.

// The shown character's console layer, and its live console under the copy of the backscroll.
export const SHOWN_LAYER = '.terminal-layer[data-shown="true"]';

// From the wire section, read by others too.
export const SHOWN_CELL = `${SHOWN_LAYER} > .terminal-cell`;

// From the renderer section, read by others too.

/**
 * Ensures the diagnostics cards are on screen.
 *
 * Retried rather than assumed: the toggle is a flip, so a single blind press
 * lands in whichever state it did not start in, and the readouts below need a
 * known one.
 */
export async function ensureDiagnostics() {
  for (let attempt = 0; attempt < 4; attempt += 1) {
    if (await evaluate(`!!document.querySelector('.link-card')`)) return true;
    await cdp('Input.dispatchKeyEvent', {
      type: 'keyDown',
      key: 'D',
      code: 'KeyD',
      windowsVirtualKeyCode: 68,
      modifiers: 10
    });
    await cdp('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key: 'D',
      code: 'KeyD',
      windowsVirtualKeyCode: 68,
      modifiers: 10
    });
    await sleep(350);
  }
  return false;
}

// From the rail section, read by others too.

// ------------------------------------------------ assert: the rail rearranges
//
// A rail is one player's instrument. The order is theirs, and a card can be
// lifted off it entirely and left over the console -- which is the third of the
// three placements asked for in TODO.md, and the one that also answers "a
// conversation area floating translucent over the terminal".
//
// Driven with real pointer events rather than by calling the hook: the whole
// risk in a drag is the hit-testing, and a test that skips the pointer skips
// the only part that can be wrong.
export const boxOf = async (selector) =>
  JSON.parse(
    await evaluate(`
      (() => {
        const el = document.querySelector(${JSON.stringify(selector)});
        if (!el) return 'null';
        const b = el.getBoundingClientRect();
        return JSON.stringify({ x: b.left + b.width / 2, y: b.top + b.height / 2,
                                top: b.top, bottom: b.bottom, left: b.left, right: b.right,
                                width: b.width, height: b.height });
      })()
    `)
  );

// From the rail section, read by others too.

/**
 * A press, a few moves so the gesture passes the slop threshold, and a release.
 *
 * **A missing box fails its own check rather than ending the run.** `boxOf`
 * answers `null` for an element that is not there, and reading `.x` off that
 * threw — which took the whole harness down at the first flaky drag and hid
 * every check after it. One assertion failing is a result; the run stopping is
 * the absence of forty of them, and the two used to look the same in the exit
 * code. Seen on 2026-09-06, where an intermittent docking drag hid the settings
 * checks two thousand lines below it.
 *
 * `until` is **where the drop is shown to be going**, waited for before the
 * release. The client re-measures its lanes per pointer move and commits what
 * the *last* move decided, so a lane that mounts during the gesture — the
 * docked strips do exactly that — is only reachable by a move made after it is
 * there. Holding the pointer still and asking again is how a person does it;
 * the extra `mouseMoved` is at the same coordinates as the last one, so it is
 * the pointer resting, not a second gesture.
 */
export const drag = async (from, to, until = null) => {
  if (from === null || from === undefined || to === null || to === undefined) {
    check(
      false,
      'a drag needs both ends, and one of them was not on screen',
      JSON.stringify({ from, to })
    );
    return;
  }
  await cdp('Input.dispatchMouseEvent', {
    type: 'mousePressed',
    x: Math.round(from.x),
    y: Math.round(from.y),
    button: 'left',
    buttons: 1,
    clickCount: 1,
    pointerType: 'mouse'
  });
  for (let step = 1; step <= 6; step += 1) {
    await cdp('Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x: Math.round(from.x + ((to.x - from.x) * step) / 6),
      y: Math.round(from.y + ((to.y - from.y) * step) / 6),
      button: 'left',
      buttons: 1,
      pointerType: 'mouse'
    });
    await sleep(25);
  }
  if (until !== null) {
    for (let tries = 0; tries < 40; tries += 1) {
      let there = false;
      try {
        there = Boolean(await until());
      } catch {
        there = false;
      }
      if (there) break;
      await cdp('Input.dispatchMouseEvent', {
        type: 'mouseMoved',
        x: Math.round(to.x),
        y: Math.round(to.y),
        button: 'left',
        buttons: 1,
        pointerType: 'mouse'
      });
      await sleep(50);
    }
  }
  await cdp('Input.dispatchMouseEvent', {
    type: 'mouseReleased',
    x: Math.round(to.x),
    y: Math.round(to.y),
    button: 'left',
    buttons: 0,
    clickCount: 1,
    pointerType: 'mouse'
  });
  // Nothing waited for here. What a drop does is the caller's business — a card
  // in a lane, a rail at a width, a panel at a corner — and each of them polls
  // for its own, which is both faster and the only reading that cannot be too
  // early on a loaded machine.
};

// From the play section, read by others too.

/** Clicks the first element `selector` names; false where there is none. */
export const clickOn = (selector) =>
  evaluate(`
    (() => {
      const button = document.querySelector(${JSON.stringify(selector)});
      if (!button) return false;
      button.click();
      return true;
    })()
  `);

// From the realm section, read by others too.

// -------------------------------- assert: the rail keeps its space when offline
//
// Measured here while the character is in the realm; the offline half of the
// check runs after the disconnect at the end of the run, because taking a
// character out of the realm mid-suite would break every assertion after it.
export const consoleSize = async () =>
  JSON.parse(
    await evaluate(`JSON.stringify({
      width: Math.round(document.querySelector('.terminal-layers').getBoundingClientRect().width),
      cols: Number(document.querySelector('.terminal-layer[data-focused="true"] .xterm')?.dataset.cols)
    })`)
  );

// From the records section, read by others too.

// ------------------------------------------------------------------ screenshot

export async function capture(file, label) {
  const shot = await cdp('Page.captureScreenshot', { format: 'png' });
  if (!shot.result?.data) return fail(`screenshot capture failed (${label})`);
  const out = path.resolve('out', file);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, Buffer.from(shot.result.data, 'base64'));
  pass(`${label} screenshot -> ${path.relative(process.cwd(), out)}`);
}

/**
 * End-to-end smoke test for a built distribution.
 *
 *   npm run build && node --import ./scripts/lib/register.mjs scripts/smoke.mjs [--keep-open]
 *
 * Stands up a fake MajorMUD-style host, launches the built app, drives the real
 * UI over the Chrome DevTools Protocol, and asserts on both sides of the wire:
 * what the server received (Telnet negotiation, CR LF commands) and what the
 * client reported (connection state, decoded character count). A screenshot of
 * the rendered terminal is written to `out/smoke-screenshot.png` for eyeballing
 * the CP437 and ANSI output, which lives in a canvas and so cannot be asserted
 * on from the DOM.
 *
 * Exits non-zero if any check fails, so it is CI-usable as-is.
 */
import net from 'node:net';
import fs from 'node:fs';
import zlib from 'node:zlib';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { parseDocument } from 'yaml';

import { judgeFailures } from './lib/smoke-baseline.mjs';
// The UI's own words, read from the dictionary the app renders: a check finds
// copy by its key, never by its wording (run under `scripts/lib/register.mjs`).
// A key the dictionary lacks throws, so a renamed key stops the run loudly.
import {
  copyOf as copy,
  isCopy,
  literalsOf,
  phrase,
  phraseOfAny,
  sentence
} from '../src/main/app/copyMatch.ts';
import { escapeRegExp } from '../src/shared/regex.ts';
import { askLine } from '../src/shared/asking.ts';
import { cardWindowName, GAME_WINDOW_NAME, gamePieceWindowName } from '../src/shared/cardWindow.ts';
import { normalizeInternal } from '../src/shared/internal.ts';
import { holdPort } from './lib/port-lock.mjs';
import { spawnElectron, useVirtualDisplay } from './lib/display.mjs';
import { dropdowns } from './lib/dropdown.mjs';

/*
 * Every pattern here is case-blind: a CSS `text-transform` reaches
 * `innerText`, and the case is the stylesheet's to choose.
 */
const CASE_BLIND = { flags: 'i' };

/** What a dictionary string renders as, each placeholder matching `fill`. */
const copyShape = (key, fill) => phrase(key, {}, { ...CASE_BLIND, fill });
/** The same, filled with `params` where given, or with anything where not. */
const copyRx = (key, params = {}) => phrase(key, params, CASE_BLIND);
/**
 * The same, as the whole of an element's text: `isCopy` in Node, and in a page
 * string as `${copyWhole(key)}.test(el.innerText.trim())` (it prints as a
 * regex literal, `/` escaped), so both sides compare by one rule.
 */
const copyWhole = (key, params = {}) => sentence(key, params, CASE_BLIND);

/** Any of several dictionary strings, as one pattern. */
const copyRxAny = (...keys) => phraseOfAny(keys, {}, CASE_BLIND);

/**
 * The longest run of a dictionary string's own words, placeholders aside: what
 * to type into a filter to find a row whose filled-in label is not known here.
 */
const copyStem = (key) =>
  literalsOf(key)
    .map((part) => part.trim())
    .reduce((longest, part) => (part.length > longest.length ? part : longest), '');

/** A tab's mark counting alerts, one or several. */
const alertMark = copyRxAny('tabs.tab.alertSingular', 'tabs.tab.alertPlural');

/** A lap the Navigation card reports as under way, in any of its states. */
const lapGoing = copyRxAny(
  'cards.navigation.loop.statusRunning',
  'cards.navigation.loop.statusFighting',
  'cards.navigation.loop.statusResting'
);

/** This repository's own version, which is the one a bug report must name. */
const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

const IAC = 255,
  WILL = 251,
  DO = 253,
  SB = 250,
  SE = 240,
  GA = 249;
const OPT_ECHO = 1,
  OPT_SGA = 3,
  OPT_TTYPE = 24,
  OPT_NAWS = 31;

const CDP_PORT = 9333;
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
const SESSION = 'smoke';

/** What the client asks the realm on entering it, per the shipped defaults. */
const DEFAULT_PROBE = ['rm', 'st', 'i', 'exp', 'sc', 'l'];
const SHOT = path.resolve('out/smoke-screenshot.png');
const keepOpen = process.argv.includes('--keep-open');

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
const HOME = path.resolve('out/smoke-home');
fs.rmSync(HOME, { recursive: true, force: true });
const CONFIG = path.join(HOME, 'global', 'default.yaml');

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
 * never the poll (todo 137). The shipped template otherwise, comments and all.
 */
const SNAP_DISTANCE = (() => {
  const internal = parseDocument(fs.readFileSync('resources/config/internal.yaml', 'utf8'));
  if (!internal.hasIn(['tuning', 'reconnect', 'silentForMs'])) {
    throw new Error('internal.yaml has no tuning.reconnect.silentForMs to switch off');
  }
  internal.setIn(['tuning', 'reconnect', 'silentForMs'], 0);
  internal.setIn(['tuning', 'files', 'pollIntervalMs'], 3_600_000);
  fs.mkdirSync(HOME, { recursive: true });
  fs.writeFileSync(path.join(HOME, 'internal.yaml'), internal.toString(), 'utf8');
  // How near a dragged card must come to another's edge to snap to it, as the
  // app reads it from this file.
  return normalizeInternal(internal.toJS()).tuning.view.snapDistance;
})();
const SMOKE_FONT = 'LucidaProgrammer Nerd Font Mono';
const SMOKE_FONT_SIZE = 15;
fs.mkdirSync(path.dirname(CONFIG), { recursive: true });

const writeConfig = (theme) =>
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
const REALMS_DIR = path.join(HOME, 'servers');
const writeRealm = () => {
  const dir = path.join(REALMS_DIR, 'smoke-realm');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'server.yaml'),
    ['name: Smoke Realm', 'host: 127.0.0.1', `port: ${PORT}`, 'encoding: cp437', ''].join('\n'),
    'utf8'
  );
};

const PROFILE = path.resolve('out/smoke-profile');
fs.rmSync(PROFILE, { recursive: true, force: true });

/** Session logs land here, wiped per run so the assertion below is about this run. */
const LOG_DIR = path.resolve('out/smoke-logs');

/**
 * Characters live under the home directory, one directory each, with their own
 * loops beside them.
 *
 * Wiping HOME above takes the world memory with it, which matters for the same
 * reason the Electron profile is wiped: that record is *permanent* by design,
 * and a second run starting out already knowing what the first one found would
 * assert nothing.
 */
const PROFILES_DIR = path.join(HOME, 'profiles');

/**
 * One character, plus one file that cannot be one.
 *
 * The whole run is driven through `smoke.yaml`: the session id every
 * session-scoped call uses is the *filename*, so if profiles did not load,
 * nothing below this point would address a session that exists. `broken.yaml`
 * is there to prove the other half of the rule -- one unparseable profile is
 * reported and skipped, and must not cost you the characters that are fine.
 */
const writeProfiles = () => {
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

let failures = 0;
/** Each failed check by name, which is what the baseline compares. */
const failedNames = [];
const log = (...a) => console.log('  ', ...a);
const pass = (m) => log('PASS ', m);
const fail = (m, name = m) => {
  failures += 1;
  failedNames.push(name);
  log('FAIL ', m);
};
const check = (ok, m, detail) => (ok ? pass(m) : fail(`${m}${detail ? ` -- ${detail}` : ''}`, m));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Rough sRGB luminance of a #rrggbb string, for light/dark assertions. */
const luminanceOf = (hex) => {
  const v = hex.replace('#', '');
  if (v.length !== 6) return NaN;
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(v.slice(i, i + 2), 16) / 255);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

// --------------------------------------------------------------- fake MUD host

const received = [];
let clientSocket = null;

/**
 * What each accepted connection received, and in what order they arrived.
 *
 * Two characters connect in this run, so "what the server got" is no longer one
 * question. `received` stays the flat view the single-session assertions use;
 * `perSocket` is what proves a keystroke reached one character and not the
 * other.
 */
const perSocket = [];

/**
 * Every socket still open, in accept order.
 *
 * `perSocket` holds what each connection *received*; this holds the connections
 * themselves, so a check can say something to a character whose terminal is not
 * on screen — which is the only way to test what the tab rail is for.
 */
const liveSockets = [];

const server = net.createServer((socket) => {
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
const PORT = server.address().port;
// Written here rather than at the top: the saved server names this port.
writeConfig('light');
writeRealm();
writeProfiles();
console.log(`\nmudengine smoke test -- fake host on 127.0.0.1:${PORT}\n`);

// ------------------------------------------------------------------- launch

const electron =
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
const appEnv = { ...process.env, MUDENGINE_HOME: HOME };
delete appEnv.ELECTRON_RUN_AS_NODE;

const electronArgs = [
  'out/main/index.js',
  '--no-sandbox',
  `--user-data-dir=${PROFILE}`,
  `--remote-debugging-port=${CDP_PORT}`
];

const virtual = useVirtualDisplay(process.argv.includes('--windowed'));
if (virtual) console.log('running on a virtual display -- your focus is left alone\n');

// `detached` puts the app in its own process group so the whole tree can be
// signalled at the end.
const child = spawnElectron(virtual, electron, electronArgs, {
  stdio: ['ignore', 'pipe', 'pipe'],
  env: appEnv,
  detached: true
});

/** Signal the app's whole process group, not just the process we spawned. */
const killApp = (signal) => {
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
let signalledPid = null;
let signalledArgs = '(no match)';
const askAppToQuit = () => {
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

const NOISE =
  /Fontconfig|wayland|libwayland|GPU|dbus|Vulkan|MESA|gbm|EGL|invalid |Failed to shutdown/i;
let appErr = '';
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
let appOut = '';
child.stdout.on('data', (d) => {
  appOut += d.toString();
});

// ----------------------------------------------------------------- CDP client

async function attach() {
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

const target = await attach();
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((res, rej) => {
  ws.onopen = res;
  ws.onerror = rej;
});

let nextId = 0;
const inflight = new Map();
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

const cdp = (method, params = {}) =>
  new Promise((resolve) => {
    const id = ++nextId;
    inflight.set(id, resolve);
    ws.send(JSON.stringify({ id, method, params }));
  });

async function evaluate(expression) {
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
 */
async function waitFor(probe, tries = 60, every = 50) {
  let last = null;
  for (let i = 0; i < tries; i += 1) {
    try {
      last = await probe();
    } catch {
      last = null;
    }
    if (last) return last;
    await sleep(every);
  }
  return last;
}

/**
 * Waits until the card `selector` names has finished arriving, and says
 * whether it did. `card-enter` (index.css) slides a card up and fades it in,
 * so a box read during it is off where the card comes to rest and an alpha is
 * below its resting value (2026-10-17: the builder's map was measured
 * mid-arrival and the pointer landed on the corridor below the room).
 */
const cardArrived = (selector) =>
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
const peekAnswered = () =>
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
async function settled(expression, want) {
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
async function readUntil(read, holds, tries = 60, every = 50) {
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
async function fileBecomes(file, holds, tries = 80, every = 50) {
  let last = '';
  for (let i = 0; i < tries; i += 1) {
    last = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
    if (holds(last)) return last;
    await sleep(every);
  }
  return last;
}

/** Waits for a selector to be in the document. The commonest effect of all. */
async function shown(selector) {
  return waitFor(async () => evaluate(`!!document.querySelector(${JSON.stringify(selector)})`));
}

/**
 * Opens every leg of the route panel's Legs view and waits for their rows, so
 * a check reads the steps as the whole list drew them. A new way on screen
 * closes the legs again.
 */
async function openLegs() {
  await evaluate(
    `document.querySelectorAll('.route-legs .route-leg-head[aria-expanded="false"]').forEach((leg) => leg.click())`
  );
  return shown('.route-legs .route-steps li');
}

/** And the other half: waits for it to be gone. A negative with its own probe. */
async function gone(selector) {
  return waitFor(
    async () => !(await evaluate(`!!document.querySelector(${JSON.stringify(selector)})`))
  );
}

/** Presses the Jump to latest under `scope` and waits for `until` (the button itself) to go. */
async function jumpToLatest(scope, until = `${scope} .jump-latest`) {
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
async function wheelAt(selector, deltaY, times = 1) {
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
async function closeRoutePanel() {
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
async function painted() {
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
async function sentSince(was, holds) {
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
async function stable(read, times = 3, every = 50) {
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
async function paletteReady() {
  return waitFor(async () =>
    evaluate(`document.activeElement === document.querySelector('.palette input')`)
  );
}

/** A field's value as React committed it, which is not the value that was set. */
async function valued(selector, want) {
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
const dropdown = dropdowns(evaluate);

/** The character form's Realm and Copy From dropdowns, each by its field's name. */
const REALM_PICKER = '.settings-form label[data-field="realm"] button.select';
const COPY_PICKER = '.settings-form label[data-field="copy-from"] button.select';

/** The Talk card's channel picker, beside its message box. */
const TALK_PICKER = '.conversation-say button.select';

/** A dropdown's value as React committed it: `valued`, for a `button.select`. */
async function chosenBecomes(selector, want) {
  return readUntil(
    () => dropdown.chosen(selector),
    (value) => value === want
  );
}

/** The opening volley's fight, sent again wherever the checks below need it running. */
function fightVolley() {
  return Buffer.from(
    '\x1b[1;31m*Combat Engaged*\x1b[0m\r\n' +
      '\x1b[0;37mYou slash the orc rogue for 12 damage!\x1b[0m\r\n' +
      '\x1b[0;31mThe orc rogue slashes you for 5 damage!\x1b[0m\r\n' +
      '\x1b[0;31mThe giant rat bites you for 2 damage!\x1b[0m\r\n' +
      '\x1b[1;32m[HP=98/MA=50]:\x1b[0m\r\n',
    'latin1'
  );
}

async function hostSays(write, holds, { prompt = false, session = SESSION } = {}) {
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

// ----------------------------------------------------------- assert: profiles

const roster = await evaluate(`window.mudengine.listSessions()`);
check(
  roster.length === 2 && roster.map((s) => s.id).join(',') === 'smoke,smoke2',
  'a session per profile file, named after it',
  JSON.stringify(roster.map((s) => s.id))
);
check(
  roster[0]?.name === 'Smoke Character',
  'the character is shown by the name its profile gives it',
  roster[0]?.name
);
check(
  roster[0]?.accent === 'amber',
  'the character keeps the identity colour it chose',
  roster[0]?.accent
);
// broken.yaml sits in the same directory and cannot be a character. One bad
// file must not cost you the good ones.
check(roster.length === 2, 'an unparseable profile is skipped, not fatal');

// ------------------------------------------------------------ assert: layout
//
// The status rail is the height of its own content and nothing more; the
// workspace takes the rest. Removing the command strip without removing its
// grid track once left the workspace sized to its content and the rail filling
// the window, which reads as a strangely tall status bar and is really the
// terminal refusing to grow.
{
  const box = await evaluate(`
    (() => {
      const app = document.querySelector('.app').getBoundingClientRect();
      const rail = document.querySelector('.status-rail').getBoundingClientRect();
      const work = document.querySelector('.workspace').getBoundingClientRect();
      return { app: app.height, rail: rail.height, work: work.height };
    })()
  `);
  check(
    box.rail < 80,
    'the status rail is the height of its content',
    `${Math.round(box.rail)}px of ${Math.round(box.app)}px`
  );
  check(
    box.work > box.app * 0.8,
    'the workspace takes the rest of the window',
    `${Math.round(box.work)}px of ${Math.round(box.app)}px`
  );
}

// ----------------------------------------------------------- assert: tab rail

const tabNames = await evaluate(`
  [...document.querySelectorAll('.tab-rail .tab .name')].map((n) => n.innerText).join('|')
`);
check(
  tabNames === 'Smoke Character|Second Character',
  'a tab per character, named by its profile',
  tabNames
);
check(
  (await evaluate(`document.querySelector('.tab-rail')?.dataset.side`)) === 'top',
  'the rail takes the edge the options file asks for, not the shipped default'
);
check(
  (await evaluate(
    `document.querySelector('.tab-rail .tab[data-active="true"] .name')?.innerText`
  )) === 'Smoke Character',
  'the first character is the one shown'
);

check(
  (await evaluate(`document.querySelector('.tab-rail .tab')?.dataset.accent`)) === 'amber',
  'a tab wears the identity colour its profile chose'
);

// -------------------------------------------------------------- assert: focus

/** Where focus is, as a stable description. */
const focusPath = () =>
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

// Rule one: the client opens ready to type at.
let focus = '';
for (let i = 0; i < 40; i += 1) {
  focus = await focusPath();
  if (focus === 'terminal') break;
  await sleep(100);
}
check(focus === 'terminal', 'focus starts in the terminal', focus);

// ------------------------------------------------------------ assert: options

// The address is no longer typed anywhere: it belongs to the character, and the
// character's file names a server from the options file. What proves that
// resolved is the status rail, which reports where this character connects.
let seeded = '';
for (let i = 0; i < 40; i += 1) {
  seeded = await evaluate(`document.querySelector('.status-rail .detail')?.innerText ?? ''`);
  if (seeded.includes(`127.0.0.1:${PORT}`)) break;
  await sleep(100);
}

// The slate carries the console stack rather than inheriting the chrome one.
// xterm renders into a canvas, so this element is the only place the resolved
// terminal stack is observable from the DOM.
const termFont = await evaluate(
  `getComputedStyle(document.querySelector('.terminal-mount')).fontFamily`
);
check(termFont.includes(SMOKE_FONT), 'terminal font comes from the options file', termFont);
check(
  /monospace\s*$/.test(termFont),
  'terminal font stack terminates in the generic monospace keyword',
  termFont
);
check(
  termFont.includes('Web437 IBM VGA 8x16'),
  'terminal stack carries the bundled CP437 fallback face',
  termFont
);

// The chrome follows the same configured family, so the client is monospace
// throughout -- but without the CP437 bitmap face, which chrome never needs.
const chromeFont = await evaluate(
  `getComputedStyle(document.querySelector('.status-rail')).fontFamily`
);
check(chromeFont.includes(SMOKE_FONT), 'chrome font comes from the options file', chromeFont);
check(!chromeFont.includes('Web437'), 'chrome stack omits the CP437 bitmap face', chromeFont);

// ------------------------------------------------------------- assert: theme

// The options file asked for `light`, so the whole instrument -- chrome and
// terminal ground alike -- must have repainted before the first frame.
const themeState = await evaluate(`
  (() => {
    const root = document.documentElement;
    const cs = getComputedStyle(root);
    return [
      root.dataset.theme,
      root.dataset.appearance,
      cs.colorScheme,
      cs.getPropertyValue('--ink-card').trim(),
      cs.getPropertyValue('--ink-slate').trim(),
      cs.getPropertyValue('--text-lo').trim(),
      cs.getPropertyValue('--text-lo-normal').trim(),
      cs.getPropertyValue('--text-lo-quiet').trim()
    ].join(' | ');
  })()
`);
const [themeId, appearance, colorScheme, inkCard, inkSlate, textLo, textLoNormal, textLoQuiet] =
  themeState.split(' | ');
check(themeId === 'light', 'theme comes from the options file', themeState);

// The diagnostics cards are session-only and start hidden on every launch, so
// nothing in the options file can open them. The rail itself is still here --
// it keeps its space for the HUD -- and asserting both halves is the point:
// the container present, the diagnostic cards not.
check(await evaluate(`!!document.querySelector('.rail')`), 'the rail keeps its space');
check(
  await evaluate(`!document.querySelector('.link-card')`),
  'the diagnostics cards start hidden, whatever the options file says'
);
check(appearance === 'light', 'appearance is published for CSS to branch on', appearance);
check(colorScheme === 'light', 'color-scheme is set so native widgets follow', colorScheme);

// A light theme that left the dark neutrals in place would still report
// data-theme=light, so assert the tokens actually moved.
check(luminanceOf(inkCard) > 0.5, 'card fill is actually light', inkCard);

/*
 * The frame around the slate is derived from the **console's** terminal
 * palette rather than restated, so the two can never drift apart.
 *
 * Dark under a light theme, and that is the assertion (2026-09-07, todo 03):
 * `ui.console.keepDark` ships on, because a light terminal palette has to make
 * the realm's black its paper and every `ESC[30m` then comes back as the page.
 * The chrome above is light and this is not, which is the whole feature — and
 * it is still a *derivation*, since a light console would report the light
 * ground and the check would move with it rather than rot.
 */
check(luminanceOf(inkSlate) < 0.5, 'the console keeps a dark ground under a light theme', inkSlate);
check(
  luminanceOf(inkCard) > 0.5 && luminanceOf(inkSlate) < luminanceOf(inkCard),
  'and the chrome around it is the light one the options file asked for',
  `${inkCard} / ${inkSlate}`
);

// `--text-lo` must resolve *through* the theme's -normal value rather than
// being set directly: the stream-pressure rule overrides it, and an inline
// custom property would beat that rule and silently disable the quiet state.
check(
  textLo === textLoNormal && textLo !== textLoQuiet,
  'muted text resolves through the composed token',
  `--text-lo ${textLo}, normal ${textLoNormal}, quiet ${textLoQuiet}`
);

// Cycling from the palette must outrank the file and survive as a preference.
await evaluate(`(document.querySelector('.status-rail .kbd-hint').click(), true)`);
await paletteReady();
// Typed, not browsed: the palette opens to collapsed groups now, and the
// theme commands are reached the way a person reaches them.
await evaluate(`
  (() => {
    const el = document.querySelector('.palette input');
    if (!el) return false;
    const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set;
    set.call(el, ${JSON.stringify(copy('palette.view.themeCycleLabel'))});
    el.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()
`);
await waitFor(async () =>
  evaluate(`document.querySelector('.palette li[data-command="theme"]') !== null`)
);
const wore = await evaluate(`document.documentElement.dataset.theme`);
await evaluate(`
  (() => {
    const i = document.querySelector('.palette li[data-command="theme"]');
    if (i) i.click();
    return true;
  })()
`);
// The theme the cycle moved to, which is what the check below reads. Named as
// *a change* rather than as a particular theme: the order is the registry's.
await readUntil(
  () => evaluate(`document.documentElement.dataset.theme`),
  (now) => now !== wore
);
const cycled = await evaluate(`
  document.documentElement.dataset.theme + ' | ' + localStorage.getItem('mudengine.theme')
`);
// Any registered theme: the cycle order is dark, the seven dark editor
// themes, light, the seven light ones — so the neighbour of `dark` is not `light`.
check(
  /^[a-z-]+ \| \{"value":"[a-z-]+"/.test(cycled),
  'palette cycles the theme and remembers the choice',
  cycled
);
check(cycled.includes('|'), 'theme choice is persisted', cycled);

/*
 * The theme picker (the user, 2026-11-15): opened from the status rail, a
 * click on a swatch wears that theme at once and the panel stays up for the
 * next one; the Dark/Light switch shows the other half; the closer puts it
 * away.
 */
await evaluate(`(document.querySelector('.status-rail [data-open-themes]').click(), true)`);
check(await shown('.theme-picker'), 'the status rail opens the theme picker');
const pickerHalf = await evaluate(
  `document.querySelector('.theme-picker .palette-half[data-active="true"]')?.getAttribute('data-half') ?? ''`
);
const picked = await evaluate(`
  (() => {
    // By the theme worn, since no swatch is marked while the choice is the system's.
    const worn = document.documentElement.dataset.theme;
    const pick = [...document.querySelectorAll('.theme-picker .palette-pick')].find(
      (el) => el.getAttribute('data-theme-pick') !== worn
    );
    if (!pick) return '';
    pick.click();
    return pick.getAttribute('data-theme-pick') ?? '';
  })()
`);
const pickedWore = await readUntil(
  () => evaluate(`document.documentElement.dataset.theme`),
  (now) => now === picked
);
check(
  picked !== '' && pickedWore === picked,
  'a click in the theme picker wears that theme at once',
  `clicked ${picked}, wearing ${pickedWore}`
);
check(
  await evaluate(`!!document.querySelector('.theme-picker')`),
  'and the picker stays up for the next one'
);
await evaluate(
  `(document.querySelector('.theme-picker .palette-half:not([data-active="true"])').click(), true)`
);
const otherPickerHalf = await readUntil(
  () =>
    evaluate(
      `document.querySelector('.theme-picker .palette-half[data-active="true"]')?.getAttribute('data-half') ?? ''`
    ),
  (now) => now !== pickerHalf
);
check(
  otherPickerHalf !== '' && otherPickerHalf !== pickerHalf,
  'its Dark/Light switch shows the other half',
  `${pickerHalf} then ${otherPickerHalf}`
);
await evaluate(`(document.querySelector('.theme-picker header button.quiet').click(), true)`);
check(await gone('.theme-picker'), 'its closer puts the theme picker away');

// ...and an edit to the options file must outrank that remembered choice.
// Without this rule the file's `ui.theme` key goes dead after the first toggle,
// which is the opposite of what a watched config is for.
const remembered = await evaluate(`document.documentElement.dataset.theme`);
const other = remembered === 'dark' ? 'light' : 'dark';
writeConfig(other);
let adopted = '';
for (let i = 0; i < 40; i += 1) {
  adopted = await evaluate(`document.documentElement.dataset.theme`);
  if (adopted === other) break;
  await sleep(150);
}
check(
  adopted === other,
  'editing the options file outranks a remembered palette choice',
  `remembered ${remembered}, file asked for ${other}, got ${adopted}`
);

// Restore, so the rest of the run and the screenshots use the light theme.
writeConfig('light');
for (let i = 0; i < 40; i += 1) {
  if ((await evaluate(`document.documentElement.dataset.theme`)) === 'light') break;
  await sleep(150);
}

// --------------------------------------------------------------- drive the UI

// React ignores a direct `.value` assignment, so go through the prototype
// setter and dispatch the input event it listens for.
// Nothing is typed: the character's file says where it connects. The status
// rail states the connection, so the connection is what it acts on.
await evaluate(`(document.querySelector('.status-rail .phase').click(), true)`);

let connected = false;
for (let i = 0; i < 60; i += 1) {
  if (await evaluate(`!!document.querySelector('.status-rail .dot.connected')`)) {
    connected = true;
    break;
  }
  await sleep(250);
}
check(connected, 'client reaches the connected state');

// Submitting the connection form hands focus back rather than leaving it on
// the button that was just clicked.
for (let i = 0; i < 20; i += 1) {
  focus = await focusPath();
  if (focus === 'terminal') break;
  await sleep(100);
}
check(focus === 'terminal', 'focus returns to the terminal after connecting', focus);

/*
 * The console decorates a place it recognised: the bank's name arrived as a
 * bare line and the glyph after it is an xterm decoration — an element over
 * the row, not a character in it. Gold, and labelled with the bank's name.
 */
{
  // The line goes out with the last of the fixture's output; wait for it.
  let mark = null;
  for (let tries = 0; tries < 20 && mark === null; tries += 1) {
    mark = await evaluate(`
      (() => {
        const el = document.querySelector('.terminal-mark[data-mark="bank"]');
        if (!el) return null;
        return JSON.stringify({ label: el.getAttribute('aria-label'), svg: !!el.querySelector('svg') });
      })()
    `);
    if (mark === null) await sleep(100);
  }
  check(
    typeof mark === 'string' && /Bank of Godfrey/.test(mark) && /"svg":true/.test(mark),
    "a bank's name in the console carries the bank glyph",
    String(mark)
  );
  await capture('smoke-bank.png', 'the bank glyph after a room name');

  /*
   * The buttons after the name, measured rather than eyeballed.
   *
   * Two things can only be caught by geometry, and both shipped broken once.
   * The column was computed from `segment.text`, which carries the colour
   * sequences and the terminator — `Bank of Godfrey` arrives as 28 bytes and
   * paints 15 cells, so the buttons floated thirteen columns right of the name
   * they belong to. And the row grew taller than a cell, so they overlapped the
   * lines above and below, which on a console being written to is every line.
   *
   * Asserted against the *painted* text: the buttons start after the name ends
   * and within a couple of cells of it, and stand no taller than one row.
   */
  const geometry = await evaluate(`
    (() => {
      const row = document.querySelector('.terminal-actions');
      if (!row) return null;
      const button = row.querySelector('.terminal-action');
      if (!button) return null;
      const screen = document.querySelector('.xterm-screen');
      const box = screen.getBoundingClientRect();
      /*
       * The cell is measured from the glyph the console already painted,
       * never a constant: the terminal font is configurable and the pane is
       * resizable. The place glyph's own decoration is exactly two cells
       * (GLYPH_CELLS) wide, so it is the ruler that is always on screen.
       */
      const glyph = document.querySelector('.terminal-mark[data-mark]');
      const cell = glyph ? glyph.getBoundingClientRect().width / 2 : 0;
      if (!cell) return null;
      const r = row.getBoundingClientRect();
      const b = button.getBoundingClientRect();
      return JSON.stringify({
        label: button.textContent,
        rowHeight: Math.round(r.height),
        buttonHeight: Math.round(b.height),
        cells: (r.left - box.left) / cell
      });
    })()
  `);
  if (typeof geometry === 'string') {
    const box = JSON.parse(geometry);
    /*
     * One cell tall. The line box is the constraint, not a control height —
     * the `button.lookup` trap, where a 32px control around 12px of text made
     * every row of the pack look double-spaced.
     */
    check(
      box.buttonHeight <= box.rowHeight,
      'a terminal action button is no taller than the row it sits on',
      geometry
    );
    /*
     * `Bank of Godfrey` is 15 painted cells, then a cell, the 2-cell glyph and
     * a cell, so the buttons belong at about column 19, nowhere near the 30 the
     * byte count produced. Measured in cells against the console's own left
     * edge; no pixel constant, per the layout rule.
     */
    check(
      box.cells > 15 && box.cells < 24,
      'and starts just after the painted name, not after its escape codes',
      `${geometry} -> ${box.cells.toFixed(1)} cells`
    );
  } else {
    check(false, 'the bank offers a deposit button beside its name', String(geometry));
  }
}

// ------------------------------------------------------- assert: line framing

// Framing is invisible in the terminal, so it is asserted against the framed
// stream the parser will consume rather than against what was painted.
let framed = [];
for (let i = 0; i < 40; i += 1) {
  framed = (await evaluate(`window.mudengine.getLines('${SESSION}')`)) ?? [];
  if (framed.some((line) => line.terminator === 'repaint')) break;
  await sleep(150);
}

check(framed.length > 0, 'server output is framed into lines', `${framed.length} lines`);
check(
  framed.some((line) => line.plain === 'Obvious exits: north, south'),
  'a CRLF-terminated line is framed with its ANSI stripped',
  JSON.stringify(framed.map((l) => l.plain).slice(0, 8))
);

const repaint = framed.find((line) => line.terminator === 'repaint');
check(
  repaint?.plain === '[HP=100/MA=50]:',
  'the in-place status-line repaint is framed as its own line',
  JSON.stringify(repaint)
);
check(
  repaint?.text.includes('\u001b[79D'),
  'the framed line keeps the escape sequences the parser may want',
  JSON.stringify(repaint?.text)
);

// ---------------------------------------------------------- assert: profiles

await evaluate(`(document.querySelector('.status-rail .kbd-hint').click(), true)`);
await paletteReady();
await evaluate(`
  (() => {
    const el = document.querySelector('.palette input');
    if (!el) return false;
    const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set;
    set.call(el, ${JSON.stringify(copy('palette.character.connectRealmLabel', { realmName: 'Smoke Realm' }))});
    el.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()
`);
const profileRows = await readUntil(
  () =>
    evaluate(`
  [...document.querySelectorAll('.palette li[data-command^="server:"]')]
    .map((li) => li.dataset.command)
    .join(' | ')
`),
  (profileRows) => profileRows.split(' | ').includes('server:Smoke Realm')
);
check(
  profileRows.split(' | ').includes('server:Smoke Realm'),
  'a saved realm is offered in the palette',
  profileRows
);
await evaluate(`
  (() => {
    const el = document.querySelector('.palette input');
    if (!el) return false;
    const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set;
    set.call(el, 'find');
    el.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()
`);
await shown('.palette li[data-command="search"]');
check(
  await evaluate(`document.querySelector('.palette li[data-command="search"]') !== null`),
  'search is offered in the palette'
);
await cdp('Input.dispatchKeyEvent', {
  type: 'keyDown',
  key: 'Escape',
  code: 'Escape',
  windowsVirtualKeyCode: 27
});
await cdp('Input.dispatchKeyEvent', {
  type: 'keyUp',
  key: 'Escape',
  code: 'Escape',
  windowsVirtualKeyCode: 27
});
await gone('.palette');

// The shown character's console layer, and its live console under the copy of the backscroll.
const SHOWN_LAYER = '.terminal-layer[data-shown="true"]';
const SHOWN_CELL = `${SHOWN_LAYER} > .terminal-cell`;

// ------------------------------------------------------------ assert: search

await evaluate(
  `(window.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', ctrlKey: true, bubbles: true })), true)`
);
await waitFor(async () => await evaluate(`!!document.querySelector('.search-bar')`));
check(await evaluate(`!!document.querySelector('.search-bar')`), 'search opens on its shortcut');
// And the caret, which the bar takes in an effect after it mounts: read in the
// turn it appeared, the terminal still has it.
await waitFor(async () => (await focusPath()) !== 'terminal');
check(
  (await focusPath()) === 'terminal' ? false : true,
  'search takes focus while open',
  await focusPath()
);

await evaluate(`
  (() => {
    const el = document.querySelector('.search-bar input');
    const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set;
    set.call(el, 'Welcome to the Realm');
    el.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()
`);
const searchFound = sentence('terminal.search.matchCount', {}, { ...CASE_BLIND, fill: '\\d+' });
const count = await readUntil(
  () => evaluate(`document.querySelector('.search-count')?.innerText ?? ''`),
  (count) => searchFound.test(count)
);
check(searchFound.test(count), 'search finds the banner text in the backscroll', count);

await cdp('Input.dispatchKeyEvent', {
  type: 'keyDown',
  key: 'Escape',
  code: 'Escape',
  windowsVirtualKeyCode: 27
});
await cdp('Input.dispatchKeyEvent', {
  type: 'keyUp',
  key: 'Escape',
  code: 'Escape',
  windowsVirtualKeyCode: 27
});
await waitFor(async () => !(await evaluate(`!!document.querySelector('.search-bar')`)));
check(!(await evaluate(`!!document.querySelector('.search-bar')`)), 'Escape closes search');
await waitFor(async () => (await focusPath()) === 'terminal');
check(
  (await focusPath()) === 'terminal',
  'focus returns to the terminal when search closes',
  await focusPath()
);
// Find opened the copy of the backscroll, which holds still over the live
// console once the bar is gone; back to the live one, as a reader does.
await jumpToLatest(`${SHOWN_LAYER} > .read-back`, `${SHOWN_LAYER} > .read-back[data-shown="true"]`);

// ------------------------------------------------------- assert: parsing/HUD

// Classification and the state it feeds are the phase-3 deliverable; the HUD is
// how a regression in either becomes visible rather than silent.
let character = null;
for (let i = 0; i < 40; i += 1) {
  character = await evaluate(`window.mudengine.getCharacter('${SESSION}')`);
  if (character?.phase === 'in-game' && character.room.name) break;
  await sleep(200);
}

check(character?.phase === 'in-game', 'the status line puts the session in-game', character?.phase);
// 98, not 100: the fixture's second status line is the current one.
check(
  character?.vitals?.hp === 98,
  'hp comes from the latest status line',
  String(character?.vitals?.hp)
);
check(
  character?.vitals?.mana === 50 && character?.vitals?.manaType === 'MA',
  'mana and its type come from the status line',
  JSON.stringify(character?.vitals)
);
check(
  character?.vitals?.hpMax === 400 && character?.vitals?.manaMax === 120,
  'maxima come from the stat sheet, not the status line',
  `${character?.vitals?.hpMax} / ${character?.vitals?.manaMax}`
);
check(
  character?.className === 'Warrior' && character?.race === 'Human',
  'the stat sheet identifies the character',
  `${character?.className} / ${character?.race}`
);
check(
  character?.room?.name === 'Newhaven, Village Entrance',
  'the room name is parsed without relying on its colour',
  character?.room?.name
);
check(
  JSON.stringify(character?.room?.exits?.map((e) => e.direction)) === JSON.stringify(['n', 's']),
  'exits are parsed and split',
  JSON.stringify(character?.room?.exits)
);
check(
  JSON.stringify(character?.room?.occupants?.map((who) => who.name)) ===
    JSON.stringify(['Nathaniel', 'orc rogue', 'giant rat']),
  'room occupants are parsed, and kept true by what happens next',
  JSON.stringify(character?.room?.occupants)
);
/*
 * The last two were never listed. `Also here:` said only Nathaniel; the orc
 * rogue and the giant rat are in the list because they *hit this character*,
 * and something hitting you is something in the room whatever the last listing
 * said.
 *
 * The same maintained-listing shape as the roster and the pack, and the case it
 * catches is the one a listing cannot: a monster that was already here when the
 * character walked in, or that walked in afterwards. Without it the list only
 * ever shrank — which is how a client came to spend a whole fight attacking a
 * monster it had already killed while a second one it had never heard of hit it
 * thirty times.
 */
/*
 * And each one says which of the two kinds it is, which is what auto-combat
 * turns on. `Nathaniel` is the interesting case rather than a convenient one:
 * the shipped realm has a *monster* of that name, so with nothing else to go on
 * the realm data is the best evidence there is and the client says `mob`. It
 * takes a `who` listing to overrule that — which is exactly the order
 * `classifyOccupant` tests its sources in, and getting it the other way round
 * is how a client comes to swing at a person.
 */
check(
  character?.room?.occupants?.[0]?.kind === 'mob',
  'an occupant says which kind it is, from the realm data',
  JSON.stringify(character?.room?.occupants?.[0])
);
check(
  JSON.stringify(character?.room?.items?.map((item) => item.name)) ===
    JSON.stringify(['newbie manual', 'grey robes']),
  'room items are parsed',
  JSON.stringify(character?.room?.items)
);
// The description has no marker of its own -- it is simply the prose between
// the name and the lines that do -- so it is the one part of a room that can
// only be recognised by position.
check(
  character?.room?.description === 'A dusty path leads away from the gates.',
  'the room description is collected from between the markers',
  JSON.stringify(character?.room?.description)
);

// ------------------------------------------------- assert: HUD threshold bands

/*
 * The one number that decides whether you run, and whether it looks like it.
 *
 * Thresholds are fractions of maximum, so this is checked against a character
 * whose maxima the client actually learned: 98/400 is 24.5% -- under a critical
 * of 0.25 -- and 50/120 is 41.7%, under a caution of 0.5 but above critical. A
 * fixed number of points could not distinguish the two.
 *
 * The colour is read back computed rather than as a class name, because the
 * token -> theme -> CSS path is where this can silently come apart: the level
 * attribute can be perfectly correct while the fill still paints green.
 */
const meters = await evaluate(`
  (() => {
    const read = (sel) => {
      const el = document.querySelector(sel);
      if (!el) return null;
      const fill = getComputedStyle(el.querySelector('.fill')).backgroundColor;
      return {
        level: el.dataset.level,
        text: el.innerText.trim(),
        state: el.querySelector('.meter-state')?.innerText.trim() ?? '',
        fill
      };
    };
    return { hp: read('.meter.hp'), mana: read('.meter.mana') };
  })()
`);

/**
 * The three colour channels of a computed background, for hue-family checks.
 *
 * Chrome resolves a `color-mix()` to `color(srgb 0.70 0.25 0.23 / 0.72)` rather
 * than to `rgb(...)`, so both spellings have to be read -- and 0-255 and 0-1
 * cannot be compared to each other. Only the *ordering* of the channels is
 * asserted, which is scale-free.
 */
const rgbOf = (value) => {
  const parts = (value ?? '').match(/[\d.]+/g)?.map(Number) ?? [];
  return parts.length >= 3 ? parts.slice(0, 3) : [];
};

check(meters?.hp?.level === 'critical', 'hp at 24.5% of maximum is critical', meters?.hp?.level);
check(
  meters?.mana?.level === 'caution',
  'mana at 41.7% of maximum is caution',
  meters?.mana?.level
);

// docs/ui-design.md §6: state is never colour-only. The word is the part a
// colour-blind player reads, so it is asserted as text, not as a class.
check(
  isCopy(meters?.hp?.state, 'cards.vitals.level.critical'),
  'the hp meter says so in words as well as in hue',
  meters?.hp?.text
);
check(
  isCopy(meters?.mana?.state, 'cards.vitals.level.caution'),
  'the mana meter says so in words as well as in hue',
  meters?.mana?.text
);

const hpFill = rgbOf(meters?.hp?.fill);
const manaFill = rgbOf(meters?.mana?.fill);
check(
  hpFill.length === 3 && hpFill[0] > hpFill[1] && hpFill[0] > hpFill[2],
  'the critical fill actually paints red',
  meters?.hp?.fill
);
check(
  manaFill.length === 3 && manaFill[0] > manaFill[2] && manaFill[1] > manaFill[2],
  'the caution fill actually paints yellow rather than the mana accent',
  meters?.mana?.fill
);

/*
 * And the figures inside the bar survive a larger interface font.
 *
 * The bar was a flat 18px with overflow: hidden, measured against the default
 * chrome type -- and --font-ui-base is written at runtime from ui.font.size, so
 * a player who asked for larger chrome had the ascenders and descenders of
 * 334/334 sheared off flat by the bar's own box. It is a floor now rather than
 * a value, so the box grows with the type past the point it stops fitting.
 *
 * Proved by moving the token rather than by restating the arithmetic the
 * stylesheet already carries: the run's own font is well inside the floor, so a
 * check at that size would pass whatever the rule said. The previous inline
 * value is put back exactly -- App writes this token onto the same element from
 * an effect that will not run again on its own, so removing it would leave the
 * rest of the run drawing at the stylesheet default.
 */
const meterFit = await evaluate(`
  (() => {
    const root = document.documentElement;
    const before = root.style.getPropertyValue('--font-ui-base');
    const measure = () => {
      const labels = [...document.querySelectorAll('.meter > .meter-label')];
      if (labels.length === 0) return null;
      // Forced layout is the point here, and this runs once.
      return labels.every((el) => el.scrollHeight <= el.clientHeight + 1);
    };
    const small = measure();
    root.style.setProperty('--font-ui-base', '22px');
    const large = measure();
    if (before === '') root.style.removeProperty('--font-ui-base');
    else root.style.setProperty('--font-ui-base', before);
    return { small, large, restored: root.style.getPropertyValue('--font-ui-base') === before };
  })()
`);
// The positive control: no labels at all reports null, not "everything fits".
check(
  meterFit !== null && meterFit.small === true,
  'the vital bars hold their own figures',
  JSON.stringify(meterFit)
);
check(
  meterFit !== null && meterFit.large === true,
  'and still hold them when the interface font is turned up',
  JSON.stringify(meterFit)
);
check(
  meterFit !== null && meterFit.restored === true,
  'and the font token is put back where it was',
  JSON.stringify(meterFit)
);

// ------------------------------------------------------ assert: renderer side

/*
 * The rail's automation segment. The fixture reaches the realm, which fires the
 * realm-entry probe, so there is something queued to report -- and it must be
 * absent, not "idle", when there is not.
 */
const acting = await evaluate(`document.querySelector('.status-rail .acting')?.innerText ?? null`);
check(
  acting === null ||
    copyRx('statusRail.action.queued').test(acting) ||
    copyRx('statusRail.action.walking').test(acting) ||
    copyRx('statusRail.action.running').test(acting),
  'the rail says what automation is doing, or says nothing at all',
  JSON.stringify(acting)
);

const status = (await evaluate(`document.querySelector('.status-rail').innerText`)).replace(
  /\s+/g,
  ' '
);
const chars = Number.parseInt(
  status.match(copyShape('statusRail.chars.count', '([\\d,]+)'))?.[1].replace(/,/g, '') ?? '0',
  10
);
check(chars > 100, 'decoded server output reached the renderer', `${chars} chars`);

// The configured point size is only observable in the rendered cell: xterm
// draws into a canvas and never writes font-size into the DOM. Deriving it
// from the grid the fit addon settled on is what proves the YAML value reached
// the renderer rather than merely being parsed in the main process.
const grid = status.match(/(\d+)×(\d+)/);
// The shown character's live console: the status rail's grid is that one's.
const SHOWN_SCREEN = `document.querySelector('${SHOWN_CELL} .xterm-screen')`;
const screen = await evaluate(`
  (() => {
    const r = ${SHOWN_SCREEN}.getBoundingClientRect();
    return r.width + 'x' + r.height;
  })()
`);
if (!grid) {
  fail('status rail did not report a grid size');
} else {
  const [, cols, rows] = grid.map(Number);
  const [width, height] = screen.split('x').map(Number);
  const cellHeight = height / rows;
  check(
    Math.abs(cellHeight - SMOKE_FONT_SIZE) <= 2,
    'rendered cell height matches the configured font size',
    `${cols}×${rows} grid, ${screen}px -> ${cellHeight.toFixed(2)}px cell vs ${SMOKE_FONT_SIZE}px`
  );
  check(width / cols > 3, 'rendered cell width is plausible', `${(width / cols).toFixed(2)}px`);
  // A grid fitted on a cell that has since changed leaves rows of black under its last line.
  const box = await evaluate(
    `${SHOWN_SCREEN}.closest('.terminal-mount').getBoundingClientRect().height`
  );
  check(
    box - height >= 0 && box - height < cellHeight,
    'the grid fills its box to within a row',
    `${height}px of rows in a ${box}px box, ${cellHeight.toFixed(2)}px cell`
  );
}

// Open diagnostics and read back what was negotiated. The strip no longer
// carries a Diagnostics button — the palette is the only route, so driving it
// here is what proves that route works.
const railButtons = await evaluate(
  `[...document.querySelectorAll('.status-rail button')].map((b) => b.innerText.trim()).join('|')`
);
check(
  !copyRx('palette.view.showDiagnosticsLabel').test(railButtons) &&
    !copyRx('palette.view.hideDiagnosticsLabel').test(railButtons),
  'the status rail carries no Diagnostics button',
  railButtons
);

// The header that held a host, a port and an encoding is gone: those describe a
// character, not the client, and a pair of fields at the top of the window can
// only ever describe one of several.
check(
  (await evaluate(`!document.querySelector('.command-strip')`)) === true,
  'there is no command strip'
);

await evaluate(`(document.querySelector('.status-rail .kbd-hint').click(), true)`);
await waitFor(async () => await evaluate(`!!document.querySelector('.palette')`));
check(
  await evaluate(`!!document.querySelector('.palette')`),
  'command palette opens from the strip'
);

/*
 * The palette is the one dialog that takes typing focus — a frame after it
 * mounts, which is what the fixed sleep here used to cover. The surface being
 * in the document and the surface holding the caret are two effects, and this
 * check is about the second.
 */
await waitFor(async () => (await focusPath()) === 'palette');
check((await focusPath()) === 'palette', 'the palette takes focus while open', await focusPath());

/*
 * The shelf, and the pin that curates it.
 *
 * Opening the palette answers "the handful of commands I actually use": a
 * pinned section at the top, every group under it collapsed to its heading.
 * The shelf `internal.yaml` ships is only where somebody starts -- the pin on
 * any row moves a command on or off it, per client, remembered without
 * rewriting a file full of the user's own comments. All of which is worth
 * exactly nothing if the click does not survive the palette being closed, so
 * that is what this drives.
 */
const readShelf = async () =>
  await evaluate(`
    (() => {
      const rows = [...document.querySelectorAll('.palette li')];
      const heading = (li) => li.classList.contains('palette-group-label');
      const first = rows[0];
      const shelf = [];
      for (const li of rows.slice(1)) {
        if (heading(li)) break;
        shelf.push(li.dataset.command);
      }
      return {
        first: first ? (first.dataset.group ?? '') : '',
        shelf,
        headings: rows.filter(heading).map((li) => li.dataset.group),
        commands: rows.filter((li) => !heading(li)).map((li) => li.dataset.command)
      };
    })()
  `);

const shelfAtRest = await readShelf();
// Read by the section's key and each row's command id, never their words.
check(shelfAtRest.first === 'pinned', 'the palette opens on a pinned section', shelfAtRest.first);
check(
  shelfAtRest.shelf.includes('route'),
  'and the shelf holds what internal.yaml pins',
  shelfAtRest.shelf
);
check(
  ['character', 'navigate', 'view', 'layout'].every((group) =>
    shelfAtRest.headings.includes(group)
  ),
  'with every group under it, collapsed to a heading',
  shelfAtRest.headings
);

const pinClicked = await evaluate(`
  (() => {
    const row = document.querySelector('.palette li[data-command="route"]');
    const pin = row?.querySelector('.palette-pin');
    if (!pin) return false;
    pin.click();
    return true;
  })()
`);
check(pinClicked, 'every row carries a pin');
/*
 * The positive control, and this assertion is worthless without it: what is
 * being claimed is that the palette *stayed* open, which is true before the
 * click as well as after. So the wait is on the unpinning — the shelf losing
 * the row — and the palette is asserted once that has actually happened.
 */
await waitFor(async () => !(await readShelf()).commands.includes('route'));
check(
  await evaluate(`!!document.querySelector('.palette')`),
  'unpinning a row does not run the command underneath it'
);
const unpinned = await readShelf();
check(
  !unpinned.commands.includes('route'),
  'an unpinned command leaves the shelf, and its group is collapsed over it',
  unpinned.shelf
);

// Closed and opened again: a shelf that forgets is a shelf nobody arranges.
await cdp('Input.dispatchKeyEvent', {
  type: 'keyDown',
  key: 'Escape',
  code: 'Escape',
  windowsVirtualKeyCode: 27
});
await cdp('Input.dispatchKeyEvent', {
  type: 'keyUp',
  key: 'Escape',
  code: 'Escape',
  windowsVirtualKeyCode: 27
});
await gone('.palette');
await evaluate(`(document.querySelector('.status-rail .kbd-hint').click(), true)`);
/*
 * The palette being back is the positive control. "The row is not on the shelf"
 * is equally true of a palette that has not reopened, which is exactly the
 * state this used to sleep through.
 */
await shown('.palette');
const reopened = await readUntil(
  () => readShelf(),
  (reopened) => !reopened.commands.includes('route')
);
check(
  !reopened.commands.includes('route'),
  'and the client remembers it was unpinned',
  reopened.shelf
);

// Typing still finds it -- pinning curates the shelf, it does not lock the
// warehouse -- and the pin puts it back from wherever it was found.
await evaluate(`
  (() => {
    const el = document.querySelector('.palette input');
    const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set;
    set.call(el, ${JSON.stringify(copy('palette.navigate.routeLabel'))});
    el.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()
`);
await shown('.palette li[data-command="route"]');
check(
  await evaluate(`document.querySelector('.palette li[data-command="route"]') !== null`),
  'an unpinned command is still found by typing'
);
await evaluate(`
  (() => {
    const row = document.querySelector('.palette li[data-command="route"]');
    row?.querySelector('.palette-pin')?.click();
    return true;
  })()
`);
// The row saying it is pinned, which is what the shelf below is read for.
await waitFor(async () =>
  evaluate(`
    [...document.querySelectorAll('.palette li[data-command="route"]')]
      .some((li) => li.querySelector('.palette-pin')?.dataset.pinned === 'true')
  `)
);
await evaluate(`
  (() => {
    const el = document.querySelector('.palette input');
    const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set;
    set.call(el, '');
    el.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()
`);
const repinned = await readUntil(
  () => readShelf(),
  (repinned) => repinned.shelf.includes('route')
);
check(
  repinned.shelf.includes('route'),
  'and pinning it again puts it back at the top',
  repinned.shelf
);

await evaluate(`
  (() => {
    const el = document.querySelector('.palette input');
    if (!el) return false;
    const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set;
    set.call(el, 'options');
    el.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()
`);
await shown('.palette li[data-command="config"]');
check(
  await evaluate(`document.querySelector('.palette li[data-command="config"]') !== null`),
  'palette offers the options file'
);
// Typed, because the next thing this visit reaches for is the toggle -- by
// the label it wears now, which says which way it would flip.
const railBefore = await evaluate(`!!document.querySelector('.link-card')`);
const railLabel = copy(
  railBefore ? 'palette.view.hideDiagnosticsLabel' : 'palette.view.showDiagnosticsLabel'
);
await evaluate(`
  (() => {
    const el = document.querySelector('.palette input');
    if (!el) return false;
    const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set;
    set.call(el, ${JSON.stringify(railLabel)});
    el.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()
`);
await shown('.palette li[data-command="rail"]');

// The rail container now persists for the HUD, so what the diagnostics toggle
// flips is the diagnostic cards, not the rail itself.
const opened = await evaluate(`
  (() => {
    const item = document.querySelector('.palette li[data-command="rail"]');
    if (!item) return false;
    item.click();
    return true;
  })()
`);
check(opened, 'palette offers the diagnostics toggle');
await waitFor(
  async () => (await evaluate(`!!document.querySelector('.link-card')`)) !== railBefore
);
check(
  (await evaluate(`!!document.querySelector('.link-card')`)) !== railBefore,
  'the palette toggle actually flips the diagnostics cards'
);

// ...and hands it straight back on the way out.
for (let i = 0; i < 20; i += 1) {
  focus = await focusPath();
  if (focus === 'terminal') break;
  await sleep(100);
}
check(focus === 'terminal', 'focus returns to the terminal when the palette closes', focus);

// The rail takes no typed input, so opening it must not move focus at all.
await waitFor(async () => (await focusPath()) === 'terminal');
check(
  (await focusPath()) === 'terminal',
  'toggling the rail leaves focus in the terminal',
  await focusPath()
);

/**
 * Ensures the diagnostics cards are on screen.
 *
 * Retried rather than assumed: the toggle is a flip, so a single blind press
 * lands in whichever state it did not start in, and the readouts below need a
 * known one.
 */
async function ensureDiagnostics() {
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

check(await ensureDiagnostics(), 'diagnostics cards can be shown for the readouts below');
// `?? ''` rather than a bare read: a missing element should fail one check, not
// abort the whole run with an uncaught error.
const options = (await evaluate(`document.querySelector('.link-card')?.innerText ?? ''`)).replace(
  /\s+/g,
  ' '
);
check(/SUPPRESS-GO-AHEAD/.test(options), 'SUPPRESS-GO-AHEAD negotiated', options);
check(
  await evaluate(
    `[...document.querySelectorAll('.link-card .flags .chip.on')].some((chip) => ${copyWhole('cards.link.flagEcho')}.test(chip.innerText.trim()))`
  ),
  'server ECHO detected',
  options
);

// The HUD cards render what the parser produced.
const vitals = (await evaluate(`document.querySelector('.vitals-card')?.innerText ?? ''`)).replace(
  /\s+/g,
  ' '
);
check(/98\/400/.test(vitals), 'vitals card shows health against its maximum', vitals.slice(0, 90));
check(/50\/120/.test(vitals), 'vitals card shows mana against its maximum', vitals.slice(0, 90));
check(/Warrior/.test(vitals), 'vitals card shows the class', vitals.slice(0, 90));

/*
 * The decision trace. `docs/legacy-assessment.md` §6 lists "why did the bot
 * run?" as a reason the outbound side is one arbiter rather than a fan-out --
 * and an arbiter nobody can see is only half of that argument.
 *
 * The realm-entry probe is what produces traffic here: reaching the realm makes
 * the client ask `st, i, exp, sc, l` on its own, each through the queue.
 */
const trace = (
  await evaluate(`document.querySelector('.automation-card')?.innerText ?? ''`)
).replace(/\s+/g, ' ');
// Each heading with the number of rows under it: the heading alone is drawn
// over an empty trace too, so what is asserted is rows under the Sent one.
const traceSections = JSON.parse(
  await evaluate(`JSON.stringify([...document.querySelectorAll('.automation-card .trace-heading')]
    .map((h) => [h.innerText.trim(), h.nextElementSibling?.querySelectorAll('.row').length ?? 0]))`)
);
check(
  traceSections.some(
    ([heading, rows]) => isCopy(heading, 'cards.automation.headings.sent') && rows > 0
  ),
  'the automation card reports what was sent',
  JSON.stringify(traceSections)
);
check(
  copyRx('automation.routines.reasonEnterRealm').test(trace),
  'and why it was sent, not merely that it was',
  trace.slice(0, 160)
);
check(
  DEFAULT_PROBE.some((command) => new RegExp(`\\b${command}\\b`).test(trace)),
  'the realm-entry probe appears in the trace',
  trace.slice(0, 160)
);

/*
 * The same probe is a decision the client made on its own, so its echo carries
 * a gear that opens the setting behind it (todo 119). On Enter Realm is drawn
 * only on the Global page, so the press also proves the screen moves on to
 * the page that holds it when the character's draws none.
 *
 * The notice is written before the opening's 200-odd filler lines, and a
 * decoration exists in the DOM only while its row is on screen, so once the
 * filler is painted the gear is gone with its row. Looked for before then, it
 * passed; after, it failed (measured 2026-12-05: the notice on buffer line
 * 11, the viewport from line 219). The check wheels the console up to it,
 * as a player would.
 */
const ENTRY_GEAR = `${SHOWN_CELL} .terminal-decision[data-decision="enter-realm-batch"]`;
// The opening painted to its bank row, the last but one, so the filler is above the notice.
await shown(`${SHOWN_CELL} .terminal-mark[data-mark="bank"]`);
await waitFor(async () => {
  if (await evaluate(`!!document.querySelector('${ENTRY_GEAR}')`)) return true;
  await wheelAt(`${SHOWN_CELL} .xterm-screen`, -120);
  return false;
}, 150);
check(
  await evaluate(`!!document.querySelector('${ENTRY_GEAR}')`),
  "the realm-entry probe's echo carries a gear",
  await evaluate(
    `JSON.stringify([...document.querySelectorAll('.terminal-decision')].map((g) => g.dataset.decision))`
  )
);
await evaluate(`document.querySelector('${ENTRY_GEAR}')?.click()`);
await waitFor(async () =>
  evaluate(
    `!!document.querySelector('.settings-form [data-setting="automation.onEnterRealm"][data-search="hit"]')`
  )
);
check(
  await evaluate(
    `!!document.querySelector('.settings-form [data-setting="automation.onEnterRealm"][data-search="hit"]')`
  ),
  'and pressing it opens the settings on that setting, marked',
  await evaluate(
    `JSON.stringify([...document.querySelectorAll('.settings-form [data-search="hit"]')].map((f) => f.dataset.setting))`
  )
);
check(
  /^(INPUT|SELECT|TEXTAREA)/.test(await focusPath()),
  'and the caret is in that setting, not left in the console',
  await focusPath()
);
// Back on Characters, which is where the shortcut opens the screen next, then closed.
await evaluate(
  `[...document.querySelectorAll('.settings .crumb')].find((b) => ${copyWhole('settings.crumbs.characters')}.test(b.innerText.trim()))?.click()`
);
await evaluate(
  `document.querySelector('.settings button[aria-label=${JSON.stringify(copy('settings.dialog.closeAria'))}]')?.click()`
);
check(await gone('.settings'), 'and it closes');
// Back to the newest line, where the bank's row below is looked for.
await jumpToLatest(SHOWN_CELL);

/*
 * A room's glyph and buttons after the line is on screen (todo 143). Both are
 * state main holds by the line's id, written into the painted text, so a
 * console written again from main's record draws them again, and the buttons
 * come off the line once the character is in another room.
 */
{
  /** Runs the palette's timestamps toggle: turning the times on rewrites the console's page. */
  const toggleTimes = async () => {
    await evaluate(`(document.querySelector('.status-rail .kbd-hint').click(), true)`);
    await paletteReady();
    await evaluate(`
      (() => {
        const el = document.querySelector('.palette input');
        const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set;
        set.call(el, 'timestamp');
        el.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
      })()
    `);
    await shown('.palette li[data-command="timestamps"]');
    await evaluate(
      `(document.querySelector('.palette li[data-command="timestamps"]').click(), true)`
    );
    await gone('.palette');
  };
  const bankRow = () =>
    evaluate(`
      JSON.stringify({
        glyph: !!document.querySelector('.terminal-mark[data-mark="bank"]'),
        buttons: document.querySelectorAll('.terminal-action').length,
        times: document.querySelectorAll('.terminal-stamp').length
      })
    `);
  // The bank's name again, at the foot of the console, so its row is on screen throughout.
  await hostSays(
    () =>
      liveSockets[0]?.write(
        Buffer.from(
          '\x1b[1;36mBank of Godfrey\x1b[0m\r\n\x1b[1;32m[HP=98/MA=50]:\x1b[0m ',
          'latin1'
        )
      ),
    /^Bank of Godfrey$/,
    { prompt: true }
  );
  // The positive control: the line has its buttons before anything is written again.
  const drawn = await readUntil(bankRow, (row) => {
    const { glyph, buttons } = JSON.parse(row);
    return glyph && buttons > 0;
  });
  check(
    /"glyph":true/.test(drawn) && !/"buttons":0/.test(drawn),
    "a bank's name printed again carries its glyph and buttons",
    drawn
  );
  const timesWereOn = await evaluate(`document.querySelectorAll('.terminal-stamp').length > 0`);
  if (timesWereOn) await toggleTimes();
  await toggleTimes();
  // The refill is what draws the times on the lines already held, so their arrival says it ran.
  const refilled = await readUntil(bankRow, (row) => {
    const { glyph, buttons, times } = JSON.parse(row);
    return times > 0 && glyph && buttons > 0;
  });
  check(
    /"glyph":true/.test(refilled) && !/"buttons":0/.test(refilled) && !/"times":0/.test(refilled),
    "the bank's glyph and buttons come back when the console is written again",
    refilled
  );
  await toggleTimes();
  if (timesWereOn) await toggleTimes();

  // A step into another room: its name line, then the prompt.
  await hostSays(
    () =>
      liveSockets[0]?.write(
        Buffer.from('\x1b[1;36mSmoke Lane\x1b[0m\r\n\x1b[1;32m[HP=98/MA=50]:\x1b[0m ', 'latin1')
      ),
    /^Smoke Lane$/,
    { prompt: true }
  );
  const left = await readUntil(bankRow, (row) => JSON.parse(row).buttons === 0);
  check(
    /"glyph":true/.test(left) && /"buttons":0/.test(left),
    "the bank's line keeps its glyph and loses its buttons once the character is elsewhere",
    left
  );
}

/*
 * The map is drawn from the realm data, so it only appears once the client has
 * resolved where it is standing -- which the fixture's room name does, because
 * `Newhaven, Village Entrance` is a real room in the shipped data.
 */
const mapCard = await evaluate(`
  (() => {
    const plan = document.querySelector('.map-card .map-plan');
    if (plan === null) return null;
    return {
      rooms: plan.querySelectorAll('.map-room').length,
      here: plan.querySelectorAll('.map-room[data-kind="here"]').length,
      links: plan.querySelectorAll('.map-links line').length,
      // Every colour must resolve to something the theme supplied; a literal
      // that slipped in would not change between themes. The room's *shape*
      // by name, not "a circle in a room": the group also holds the marks for
      // where you are and where you are going, and those have colours of
      // their own -- which is the whole reason the shape is named.
      roomFill: getComputedStyle(plan.querySelector('.map-room > .map-shape')).fill,
      // The "you" ring is a ring: an outline in the accent, with nothing
      // inside it. It drew as a filled grey disc for as long as this map
      // existed, because the room-shape rule was written as "a circle inside
      // a room" and outranked it -- see .map-shape in the stylesheet.
      // (No backticks in here: this whole block is a template literal.)
      youFill: getComputedStyle(plan.querySelector('.map-you')).fill,
      youStroke: getComputedStyle(plan.querySelector('.map-you')).stroke,
      // An *ordinary* room's edge, which is what the cascade was painting the
      // marks: the room the character stands in is accent-edged itself, so
      // comparing against that one would compare the ring to its own colour.
      shapeStroke: getComputedStyle(
        plan.querySelector('.map-room:not([data-kind="here"]) > .map-shape')
      ).stroke
    };
  })()
`);
check(mapCard !== null, 'the map card draws the rooms around the character');
check(
  mapCard !== null && mapCard.here === 1,
  'and marks the character exactly once',
  JSON.stringify(mapCard)
);
check(
  mapCard !== null && mapCard.rooms > 1 && mapCard.links > 0,
  'and joins the rooms it shows with corridors',
  JSON.stringify(mapCard)
);
// Vector, not characters, and every colour comes from the theme rather than
// from a literal in the map's own stylesheet.
check(
  mapCard !== null && /^(rgba?|color)\(/.test(mapCard.roomFill) && mapCard.roomFill !== 'none',
  'and paints rooms with a colour the theme resolved',
  mapCard?.roomFill
);
/*
 * And the one deliberately loud element on the surface is drawn in its own
 * colours rather than in the room's.
 *
 * A count of the marks cannot see this: the ring was *there* the whole time it
 * was being painted the room's grey. So the assertion is on what won -- the
 * ring is hollow, and its edge is not the edge every ordinary room wears.
 */
check(
  mapCard !== null && mapCard.youFill === 'none' && mapCard.youStroke !== mapCard.shapeStroke,
  'and draws the “you” ring in its own colours, not the room’s',
  JSON.stringify(mapCard)
);

/*
 * And the picture is a window at the card's zoom, not a fit.
 *
 * Until 2026-09-05 the viewBox was padded around whatever neighbourhood was
 * fetched, and the check here was on that padding. The map is looked at
 * through a window now (MapView, shared with the loop builder): the viewBox
 * has the picture's own aspect, so a pixel is a known number of map units --
 * which is what lets the wheel keep the room under the pointer still -- and
 * the room the character stands in sits at the window's centre until the eye
 * is moved. Asserted as arithmetic, because where the character happens to be
 * standing decides nothing about either. The ring's reach is the positive
 * control: a ring with no radius, or a plan with no rooms, would centre
 * perfectly.
 */
const mapFit = await evaluate(`
  (() => {
    const view = document.querySelector('.map-card .map-view');
    const plan = document.querySelector('.map-card .map-plan');
    if (view === null || plan === null) return null;
    const box = view.getBoundingClientRect();
    const v = (plan.getAttribute('viewBox') || '').split(/\\s+/).map(Number);
    if (v.length !== 4 || v.some((n) => !Number.isFinite(n))) return null;
    const [vx, vy, vw, vh] = v;
    const here = plan.querySelector('.map-room[data-kind="here"] > .map-shape');
    const ring = plan.querySelector('.map-you');
    if (here === null || ring === null || box.height === 0) return null;
    const b = here.getBBox();
    const r = Number(ring.getAttribute('r'));
    const stroke = Number.parseFloat(getComputedStyle(ring).strokeWidth) || 0;
    const round = (n) => Math.round(n * 100) / 100;
    return {
      boxAspect: round(box.width / box.height),
      viewAspect: round(vw / vh),
      offCentre: round(
        Math.hypot(b.x + b.width / 2 - (vx + vw / 2), b.y + b.height / 2 - (vy + vh / 2))
      ),
      reach: round(r + stroke / 2),
      half: round(Math.min(vw, vh) / 2)
    };
  })()
`);
check(
  mapFit !== null && mapFit.reach > 0 && mapFit.half > 0,
  'the map states a viewBox and draws a ring with a radius in it',
  JSON.stringify(mapFit)
);
check(
  mapFit !== null && Math.abs(mapFit.boxAspect - mapFit.viewAspect) <= 0.02,
  'and the viewBox has the picture’s own aspect, so a pixel is a known distance on the map',
  JSON.stringify(mapFit)
);
check(
  mapFit !== null && mapFit.offCentre < 0.5 && mapFit.half >= mapFit.reach,
  'and the character’s room sits at the centre of the window with its ring inside it',
  JSON.stringify(mapFit)
);

/*
 * The wheel zooms about the pointer, and a drag on the background pans.
 *
 * Both driven with synthetic events on the real elements, and both graded on
 * the effect rather than on the handler having run: after a notch in, the map
 * point under the pointer is where it was and the window is a step narrower;
 * after a drag, the window has moved by the hand's distance in map units and
 * no further than the drawing extends. A notch out afterwards puts the zoom
 * back, so the density this card remembers is the one the run started with.
 */
const mapWindow = () =>
  evaluate(`
    (() => {
      const view = document.querySelector('.map-card .map-view');
      const plan = document.querySelector('.map-card .map-plan');
      if (view === null || plan === null) return null;
      const box = view.getBoundingClientRect();
      const v = (plan.getAttribute('viewBox') || '').split(/\\s+/).map(Number);
      return { box: { left: box.left, top: box.top, width: box.width, height: box.height }, v };
    })()
  `);
// A constructed event carries whole-pixel client coordinates, so the point
// is rounded before it is sent and the same rounded point is what the check
// reads the map through -- or the sub-pixel it lost reads as the map moving.
const wheelOver = (fractionX, fractionY, deltaY) =>
  evaluate(`
    (() => {
      const view = document.querySelector('.map-card .map-view');
      if (view === null) return null;
      const box = view.getBoundingClientRect();
      const at = {
        x: Math.round(box.left + box.width * ${fractionX}),
        y: Math.round(box.top + box.height * ${fractionY})
      };
      const event = new WheelEvent('wheel', {
        deltaY: ${deltaY},
        clientX: at.x,
        clientY: at.y,
        bubbles: true,
        cancelable: true
      });
      view.dispatchEvent(event);
      // The listener refuses the default, or the rail would scroll with it.
      return event.defaultPrevented ? at : null;
    })()
  `);
{
  const before = await mapWindow();
  const at = await wheelOver(0.25, 0.25, -100);
  check(at !== null, 'a wheel over the map is claimed by the map');
  // The window the wheel moved, which every figure below is read off.
  const after = await readUntil(
    mapWindow,
    (after) => JSON.stringify(after) !== JSON.stringify(before)
  );
  // The map point under the event, read through the window it was sent to.
  const under = (w) =>
    w === null || at === null
      ? null
      : {
          x: w.v[0] + ((at.x - w.box.left) / w.box.width) * w.v[2],
          y: w.v[1] + ((at.y - w.box.top) / w.box.height) * w.v[3]
        };
  const stillness =
    before !== null && after !== null && at !== null
      ? Math.hypot(under(after).x - under(before).x, under(after).y - under(before).y)
      : Infinity;
  check(
    before !== null && after !== null && after.v[2] < before.v[2] && after.v[3] < before.v[3],
    'a notch rolled away from the reader zooms the map in',
    JSON.stringify({ before: before?.v, after: after?.v })
  );
  check(
    stillness < 0.05,
    'about the pointer: the map point under it stays where it was',
    JSON.stringify({ stillness, before: before?.v, after: after?.v })
  );
  check((await wheelOver(0.25, 0.25, 100)) !== null, 'and a notch rolled towards zooms back out');
  const back = await readUntil(
    () => mapWindow(),
    (back) => before !== null && back !== null && Math.abs(back.v[2] - before.v[2]) < 0.05
  );
  check(
    before !== null && back !== null && Math.abs(back.v[2] - before.v[2]) < 0.05,
    'to exactly the width it started at',
    JSON.stringify({ before: before?.v, back: back?.v })
  );
}
{
  /*
   * Zoomed out, the map draws more of the realm (todo 130): the flat region
   * is placed whole and the window asks main for the cells it now shows. Five
   * notches out from the middle (at 18% a notch, past the fetched rectangle's
   * margin, which is twice the window), waited on until the count rises, then
   * five back in to the width the run had.
   *
   * Corridors are counted, since zoomed out the exit compass leaves most room
   * tiles out (2026-12-06): each is a line while every mark is drawn, and a
   * move in its area's ribbon once the picture is plain.
   */
  const corridors = () =>
    evaluate(`
      (() => {
        const plan = document.querySelector('.map-card .map-plan');
        if (plan === null) return 0;
        const moves = (path) => (path.getAttribute('d') || '').split('M').length - 1;
        return (
          plan.querySelectorAll('.map-links line').length +
          [...plan.querySelectorAll('.map-ribbon')].reduce((sum, path) => sum + moves(path), 0)
        );
      })()
    `);
  const before = await mapWindow();
  const shown = await corridors();
  let claimed = true;
  for (let notch = 0; notch < 5; notch += 1) {
    claimed = (await wheelOver(0.5, 0.5, 100)) !== null && claimed;
  }
  const wider = await waitFor(async () => {
    const count = await corridors();
    return count > shown ? count : null;
  });
  check(
    claimed && shown > 0 && wider !== null,
    'zoomed out, the map fetches and draws more of the realm',
    JSON.stringify({ shown, wider })
  );
  for (let notch = 0; notch < 5; notch += 1) await wheelOver(0.5, 0.5, -100);
  const back = await readUntil(
    () => mapWindow(),
    (back) => before !== null && back !== null && Math.abs(back.v[2] - before.v[2]) < 0.05
  );
  check(
    before !== null && back !== null && Math.abs(back.v[2] - before.v[2]) < 0.05,
    'and zoomed back in to the width it started at',
    JSON.stringify({ before: before?.v, back: back?.v })
  );
}
{
  /*
   * The drag, sideways towards the rooms: the eye can only be taken as far as
   * the drawing goes, so the expected shift is the hand's distance in map
   * units capped at the furthest room in that direction -- which is the
   * extent, because every placed room is drawn. The press is sent to the
   * SVG itself, which is the background between rooms: the rail may have
   * scrolled the card off screen by now, and a point looked up on screen
   * would find nothing there.
   */
  const plan = await evaluate(`
    (() => {
      const view = document.querySelector('.map-card .map-view');
      const svg = document.querySelector('.map-card .map-plan');
      if (view === null || svg === null) return null;
      const box = view.getBoundingClientRect();
      const v = (svg.getAttribute('viewBox') || '').split(/\\s+/).map(Number);
      const here = svg.querySelector('.map-room[data-kind="here"] > .map-shape');
      if (here === null) return null;
      const hb = here.getBBox();
      const hx = hb.x + hb.width / 2;
      let farthest = 0;
      for (const shape of svg.querySelectorAll('.map-room > .map-shape')) {
        const b = shape.getBBox();
        const dx = b.x + b.width / 2 - hx;
        if (Math.abs(dx) > Math.abs(farthest)) farthest = dx;
      }
      return { v, width: box.width, farthest, press: { x: box.left + 3, y: box.top + 3 } };
    })()
  `);
  check(
    plan !== null && plan.farthest !== 0,
    'the picture has a room to pan towards',
    JSON.stringify(plan)
  );
  if (plan !== null && plan.farthest !== 0) {
    // The hand moves against the eye: to look east, drag west.
    const hand = plan.farthest > 0 ? -15 : 15;
    await evaluate(`
      (() => {
        const el = document.querySelector('.map-card .map-plan');
        const at = (x, y) => ({
          pointerId: 7, pointerType: 'mouse', isPrimary: true, button: 0, buttons: 1,
          clientX: x, clientY: y, bubbles: true, cancelable: true
        });
        el.dispatchEvent(new PointerEvent('pointerdown', at(${plan.press.x}, ${plan.press.y})));
        el.dispatchEvent(new PointerEvent('pointermove', at(${plan.press.x + hand}, ${plan.press.y})));
        el.dispatchEvent(new PointerEvent('pointerup', at(${plan.press.x + hand}, ${plan.press.y})));
        return true;
      })()
    `);
    const after = await readUntil(mapWindow, (after) => after !== null && after.v[0] !== plan.v[0]);
    const unitsPerPixel = plan.v[2] / plan.width;
    const wanted = Math.sign(plan.farthest) * Math.min(Math.abs(plan.farthest), 15 * unitsPerPixel);
    const moved = after === null ? null : after.v[0] - plan.v[0];
    check(
      moved !== null && Math.abs(moved - wanted) < 0.05 && after.v[1] === plan.v[1],
      'a drag on the background pans the window by the hand’s distance, and no further than the rooms go',
      JSON.stringify({ moved, wanted, farthest: plan.farthest })
    );
  }
}

// ------------------------------- assert: a room on the map answers for itself
//
// The map has drawn a lair glyph since the realm data was indexed and nothing
// on the screen could say what was in one -- the Room card's Lair face is about
// the room the character is *standing in*, and a room on the map is somewhere
// else by definition. So a room now opens the realm's whole answer beside it,
// and the way there is a button on that panel rather than the room's bare
// click, which used to send a character somewhere on one mis-click.
//
// Clicked rather than hovered: a synthesised `pointerenter` would be testing
// the dwell timer, and what is worth holding is that the panel opens beside the
// room, states the room's facts, and carries the walk.
{
  /*
   * Brought into view first, and in its own step: the rail scrolls, and a
   * scroll that enclosed the anchor is one of the four things that dismiss
   * a panel -- so scrolling in the same breath as the click would open the
   * panel and then put it away again.
   */
  await evaluate(`
    (() => {
      document.querySelector('.map-card')?.scrollIntoView({ block: 'nearest' });
      return true;
    })()
  `);
  await painted();
  const clicked = await evaluate(`
    (() => {
      // A room the picture is actually *showing* -- and one the window is
      // showing too. The SVG clips at its box but the elements outside it
      // still have boxes, and the panel is clamped into the window: either way
      // the check would be testing the harness's own choice of room rather
      // than the placement.
      const map = document.querySelector('.map-card .map-view').getBoundingClientRect();
      const rooms = [...document.querySelectorAll('.map-card .map-room:not([data-kind="here"])')];
      const room = rooms.find((node) => {
        const box = node.getBoundingClientRect();
        return box.left >= map.left && box.right <= map.right &&
               box.top >= map.top && box.bottom <= map.bottom &&
               box.top >= 0 && box.bottom <= window.innerHeight;
      });
      if (room === undefined) return null;
      room.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
      return room.getAttribute('data-room');
    })()
  `);
  check(clicked !== null, 'the map draws a room to point at', String(clicked));
  await peekAnswered();
  const peek = await evaluate(`
    (() => {
      const panel = document.querySelector('.room-peek');
      if (panel === null) return null;
      const map = document.querySelector('.map-card .map-view').getBoundingClientRect();
      const box = panel.getBoundingClientRect();
      return {
        badge: panel.querySelector('.popover-head h2')?.innerText ?? '',
        heading: panel.querySelector('.peek-name')?.innerText ?? '',
        exits: panel.querySelectorAll('[data-peek="exits"]').length,
        walk: panel.querySelector('.peek-actions button.primary')?.innerText ?? '',
        // Beside the room rather than anywhere: it hangs off the room, and
        // placePopover is what decides which side. Checked as an overlap in
        // both axes with the picture's own box, which is what "beside" means
        // for a panel placed against something inside it.
        box: { left: box.left, top: box.top, width: box.width, height: box.height },
        map: { left: map.left, top: map.top, width: map.width, height: map.height },
        window: { width: window.innerWidth, height: window.innerHeight },
        beside:
          box.width > 0 &&
          box.right > map.left - box.width &&
          box.left < map.right + box.width &&
          box.bottom > map.top - box.height &&
          box.top < map.bottom + box.height
      };
    })()
  `);
  check(
    peek !== null && copyWhole('cards.roomPeek.where', { room: clicked }).test(peek.badge.trim()),
    'a room on the map opens the realm’s answer about that room',
    JSON.stringify(peek)
  );
  check(
    peek !== null && peek.heading.length > 0 && peek.exits === 1,
    'and states its name and the ways out of it',
    JSON.stringify(peek)
  );
  check(peek !== null && peek.beside, 'placed against the room it hangs off', JSON.stringify(peek));
  // The walk moved here from the room's own click, so this is the check that
  // the map can still send anybody anywhere at all. Named for what it does:
  // it lays out a route and walks nothing, which the check below asserts.
  check(
    peek !== null && copyRx('cards.roomPeek.walkToButton').test(peek.walk),
    'and carries the way there, which the bare click used to be',
    JSON.stringify(peek)
  );
  await evaluate(`document.querySelector('.room-peek .peek-actions button.primary')?.click()`);
  await waitFor(async () => await evaluate(`!!document.querySelector('.route-panel')`));
  check(
    await evaluate(`!!document.querySelector('.route-panel')`),
    'and pressing it plans the way there -- it never walks one'
  );
  check(
    !(await evaluate(`!!document.querySelector('.room-peek')`)),
    'and the panel goes with it, because one thing is open at a time'
  );
  check(
    await closeRoutePanel(),
    'and the route panel closes on its own ✕, leaving nothing standing'
  );
}

// ------------------------------------------------- assert: the tab says who it is
//
// A profile's display name is a filename until the realm says who the character
// actually is. "Main" identifies nobody, and two characters on two BBSes need
// telling apart, so the tab carries the name the stat sheet gave and the realm
// they play on.
{
  const named = await evaluate(`window.mudengine.listSessions()`);
  const shown = await evaluate(`
    (() => {
      const tab = document.querySelector('.tab-rail .tab[data-active="true"]');
      if (!tab) return null;
      return {
        name: tab.querySelector('.name')?.innerText ?? '',
        on: tab.querySelector('.on')?.innerText ?? ''
      };
    })()
  `);
  check(
    named[0]?.name === 'Rayzor',
    'the roster takes the character name the realm gave, not the filename',
    JSON.stringify(named.map((entry) => entry.name))
  );
  check(
    named[0]?.server === 'Smoke Realm',
    'and the realm it plays on',
    JSON.stringify(named.map((entry) => entry.server))
  );
  check(
    shown?.name === 'Rayzor' && shown?.on === 'Smoke Realm',
    'and the tab shows both',
    JSON.stringify(shown)
  );
}

// ------------------------------------ assert: the whole route, without the mouse
//
// Ctrl-K, route, Enter, a name, Enter, Enter — and the character is moving. The
// last Enter used to do nothing at all: the panel showed the plan, the field
// kept the caret, and the only way on was to click "Walk it".
//
// This does not skip the review the panel exists for. The plan is drawn before
// the second Enter, so walking is still a separate keystroke on a route the
// player can see.
{
  const press = async (key, code, vk, modifiers = 0) => {
    await cdp('Input.dispatchKeyEvent', {
      type: 'rawKeyDown',
      key,
      code,
      windowsVirtualKeyCode: vk,
      modifiers
    });
    await cdp('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key,
      code,
      windowsVirtualKeyCode: vk,
      modifiers
    });
  };
  const type = async (selector, text) => {
    await evaluate(`
      (() => {
        const el = document.querySelector(${JSON.stringify(selector)});
        if (!el) return false;
        const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set;
        set.call(el, ${JSON.stringify(text)});
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.focus();
        return true;
      })()
    `);
  };

  await press('k', 'KeyK', 75, 2);
  // The field, waited for: the palette is a mount, and a value set on a
  // field that is not there yet is typed into nothing.
  await paletteReady();
  await type('.palette input', copy('palette.navigate.routeLabel'));
  await waitFor(
    async () =>
      (await evaluate(
        `document.querySelector('.palette li[data-active="true"]')?.dataset.command ?? ''`
      )) === 'route'
  );
  check(
    (await evaluate(
      `document.querySelector('.palette li[data-active="true"]')?.dataset.command ?? ''`
    )) === 'route',
    'typing "route" into the palette highlights the route command'
  );

  await press('Enter', 'Enter', 13);
  await waitFor(async () => await evaluate(`!!document.querySelector('.route-panel')`));
  check(
    await evaluate(`!!document.querySelector('.route-panel')`),
    'and Enter opens the route panel'
  );
  /*
   * The same field takes the pair the Room card's badge shows.
   *
   * `1/2150` is what a player reads off the badge, and typing it here used to
   * be a *name* search -- a substring query over 55,806 room names, which finds
   * nothing and says "No room by that name" about something that was never a
   * name. All three separators, because all three are what people type.
   */
  {
    /*
     * The listing, with how much of it is a room rather than a message: the
     * empty row carries no button, and telling the two apart is what lets a
     * wait say *the search answered* without reading the copy back.
     */
    const listing = async () =>
      JSON.parse(
        await evaluate(`
          JSON.stringify({
            rows: [...document.querySelectorAll('.route-matches li')].map((li) =>
              li.innerText.replace(/\\s+/g, ' ').trim()
            ),
            listed: document.querySelectorAll('.route-matches li button').length
          })
        `)
      );

    /**
     * Types a query and reads the listing it settles on, `holds` being the
     * listing the check below asserts.
     *
     * **The wait is the caller's**, because the panel passes *through* the
     * answer to some of these: a reference is parsed the moment it is typed,
     * so `1/999999` reads "the realm has no room" before the search has run
     * as well as after, and a wait on "no longer the hint" would return
     * halfway. What each query is waiting for is what it is being asked.
     *
     * And the field is emptied *behind* each query rather than in front of the
     * next one, waited for against the listing just read: three of these
     * queries name the same room, so a listing left standing from the one
     * before answers the next one without the field having been read at all.
     */
    const roomsFor = async (typed, holds) => {
      await type('.route-panel input', typed);
      const found = await readUntil(listing, holds);
      await evaluate(`
        (() => {
          const el = document.querySelector('.route-panel input');
          const set = Object.getOwnPropertyDescriptor(
            window.HTMLInputElement.prototype,
            'value'
          ).set;
          set.call(el, '');
          el.dispatchEvent(new Event('input', { bubbles: true }));
          return true;
        })()
      `);
      await readUntil(listing, (now) => JSON.stringify(now) !== JSON.stringify(found));
      return found.rows;
    };

    for (const typed of ['1/2141', '1,2141', '1 2141']) {
      const found = await roomsFor(
        typed,
        (seen) => seen.listed === 1 && /1\/2141/.test(seen.rows[0] ?? '')
      );
      check(
        found.length === 1 && /1\/2141/.test(found[0]),
        `typing ${JSON.stringify(typed)} finds exactly the room it names`,
        JSON.stringify(found)
      );
    }

    /*
     * Two numbers are already a unique key, so there is no candidate ladder to
     * fall back to -- and no name search either. A reference that misses is a
     * room the realm does not have, and saying "no room by that name" about it
     * would blame the wrong thing and have somebody retype it.
     */
    const missing = await roomsFor(
      '1/999999',
      (seen) => seen.listed === 0 && /999999/.test(seen.rows[0] ?? '')
    );
    check(
      missing.length === 1 &&
        copyRx('cards.route.noRoomByReference', { roomRef: '1/999999' }).test(missing[0]),
      'and a reference the realm has no room for says so, rather than blaming the name',
      JSON.stringify(missing)
    );

    // A bare number names no map, so it stays a name search -- room names can
    // be numbers, and reading one as a map would send somebody somewhere else.
    const bare = await roomsFor('2141', (seen) => seen.listed > 0);
    check(
      bare.every((row) => !copyRx('cards.route.noRoomByReference').test(row)),
      'while a bare number is still a name search',
      JSON.stringify(bare.slice(0, 3))
    );
  }

  /*
   * Somewhere the character is not. Plain "Newhaven" matches the room it is
   * standing in, and a plan of no steps is correctly unwalkable — which would
   * make the assertion below pass for the wrong reason.
   */
  await type('.route-panel input', 'Newhaven, D');
  /*
   * The row the list has made active, waited for: Enter takes *that*, and a
   * list that has not caught up with the field either has no active row or
   * still holds the query before. The listing was left cleared behind the
   * reference queries above, so a row with a button in it is this search's.
   */
  await waitFor(async () =>
    evaluate(`!!document.querySelector('.route-matches li[data-active="true"] button')`)
  );
  /*
   * Every room listed says how many steps away it is, and the rooms not
   * walked to before run nearest first, one with no way last
   * (`shared/stepsAway.ts`). Read off `data-steps`, the count before rounding.
   */
  {
    const listed = JSON.parse(
      await evaluate(`
        JSON.stringify(
          [...document.querySelectorAll('.route-matches li:not(.room-matches-group)')].map((li) => ({
            visited: li.dataset.visited === 'true',
            steps: li.querySelector('.steps-away')?.dataset.steps ?? null
          }))
        )
      `)
    );
    const rank = (row) => (row.steps === 'none' ? Number.POSITIVE_INFINITY : Number(row.steps));
    const others = listed.filter((row) => !row.visited).map(rank);
    check(
      listed.length > 0 && listed.every((row) => row.steps !== null),
      'every room a search lists says how many steps away it is',
      JSON.stringify(listed.slice(0, 5))
    );
    check(
      others.every((steps, index) => index === 0 || others[index - 1] <= steps),
      'and the rooms not walked to before are listed nearest first',
      JSON.stringify(listed.slice(0, 8))
    );
    await capture('smoke-route-matches.png', 'the rooms a search lists, nearest first');
  }
  await press('Enter', 'Enter', 13);
  const plan = await readUntil(
    () =>
      evaluate(
        // Without the buttons, whose chances are percentages (todo 23).
        `(() => { const head = document.querySelector('.route-panel .route-summary'); if (!head) return null; const presses = head.querySelector('.route-presses')?.innerText ?? ''; return head.innerText.replace(presses, '').replace(/\\s+/g, ' '); })()`
      ),
    (plan) => plan !== null
  );
  check(plan !== null, 'a name and Enter plans a route to the highlighted room', plan);
  check(
    typeof plan === 'string' && copyShape('cards.route.routeSummary', '[1-9]\\d*').test(plan),
    'and the plan has steps to walk',
    plan
  );
  check(
    // One number, the steps: the router's cost is what it sorted by, not a figure.
    typeof plan === 'string' && (plan.match(/\d+/g) ?? []).length === 1,
    'and says how far without pricing it',
    plan
  );
  /*
   * The way opens in the view `ui.routeView` names, Legs as shipped, with the
   * toggle at the end of the head. Line and Forecast draw it; back on Legs,
   * every leg is opened, so the rows the checks below read are drawn as the
   * whole list drew them.
   */
  const views = await evaluate(
    `[...document.querySelectorAll('.route-panel .route-view-toggle button')].map((b) => b.dataset.view + ':' + b.getAttribute('aria-pressed')).join(' ')`
  );
  check(
    views === 'legs:true line:false forecast:false',
    'the way opens in Legs, with a toggle to Line and Forecast',
    views
  );
  check(
    (await evaluate(`document.querySelectorAll('.route-panel .route-legs .route-leg').length`)) > 0,
    'and Legs lists the way by area'
  );
  // A picture of each, for the geometry no assertion here catches.
  await painted();
  await capture('smoke-route-legs.png', 'the route panel in Legs');
  for (const [view, drawn] of [
    ['line', '.route-lines .route-lane[data-shown="true"]'],
    ['forecast', '.route-forecast .route-forecast-walk']
  ]) {
    await evaluate(
      `document.querySelector('.route-view-toggle button[data-view="${view}"]').click()`
    );
    check(
      await readUntil(
        () => evaluate(`!!document.querySelector('.route-panel ${drawn}')`),
        (seen) => seen
      ),
      `and ${view} draws the way`
    );
    await painted();
    await capture(`smoke-route-${view}.png`, `the route panel in ${view}`);
  }
  await evaluate(`document.querySelector('.route-view-toggle button[data-view="legs"]').click()`);
  await openLegs();

  /*
   * *Run it* and *Walk it* are one choice made two ways, so they sit on one
   * line: the head wraps around the box holding them, never between them.
   * Measured off the laid-out boxes rather than asserted on the markup, which
   * is what a flex container's wrapping actually decides, and `found` is the
   * positive control -- two rects missing would make equal tops vacuous.
   */
  const presses = JSON.parse(
    await evaluate(`
    (() => {
      const run = document.querySelector('.route-panel .route-summary .route-run');
      const walk = document.querySelector('.route-panel .route-summary button.primary');
      const found = [run, walk].filter((press) => press !== null).length;
      if (found < 2) return JSON.stringify({ found, sameLine: null });
      return JSON.stringify({
        found,
        sameLine:
          Math.abs(run.getBoundingClientRect().top - walk.getBoundingClientRect().top) < 1
      });
    })()
  `)
  );
  check(
    presses.found === 2 && presses.sameLine === true,
    'and Run it and Walk it are on one row',
    JSON.stringify(presses)
  );

  /*
   * The picture of where the route ends, under the head.
   *
   * A route says how to get there completely and says nothing about what the
   * place *is* — a dead end off a corridor, or a junction with four ways out.
   * Asserted on the rooms actually drawn rather than on the frame existing,
   * because an empty `<svg>` in a bordered box would satisfy the frame and be
   * exactly the picture that claims a place has no neighbours.
   */
  await waitFor(
    async () => await evaluate(`!!document.querySelector('.route-panel .route-map .map-room')`)
  );
  const thereMap = JSON.parse(
    await evaluate(`
      JSON.stringify({
        frame: !!document.querySelector('.route-panel .route-map'),
        rooms: document.querySelectorAll('.route-panel .route-map .map-room').length,
        // The picture's own SVG, named: the legend beside it is svgs too, and a
        // selector that took whichever came first would pass on a key.
        label: document.querySelector('.route-panel .route-map .map-plan')?.getAttribute('aria-label') ?? null,
        // Panned and zoomed like every other map, and keyed like every other
        // map: this strip drew the picture fitted and bare until 2026-09-14.
        // (No backticks in here -- this is inside a template literal.)
        window: document.querySelectorAll('.route-panel .route-map .map-view').length,
        legend: document.querySelectorAll('.route-panel .route-map .map-legend').length
      })
    `)
  );
  check(
    thereMap.frame && thereMap.rooms > 0,
    'and the panel draws the realm around the destination',
    JSON.stringify(thereMap)
  );
  check(
    thereMap.window === 1 && thereMap.legend === 1,
    'through the same window every other map is drawn through, legend and all',
    JSON.stringify(thereMap)
  );
  /*
   * Centred on where the route ends, not on where the character is standing —
   * the loud ring is the map's centre, so a label saying "you" here would be
   * the one deliberately loud element on screen claiming the character is
   * somewhere it is not.
   */
  check(
    typeof thereMap.label === 'string' &&
      copyRx('cards.map.svgAriaLabelDestination').test(thereMap.label),
    'from the destination’s own point of view',
    thereMap.label
  );
  await capture('smoke-route-map.png', 'the destination’s neighbourhood in the route panel');

  /*
   * Stopping short at a room on the way.
   *
   * The room somebody wants is often *on* the route rather than at the end of
   * it, and the plan already lists every one — so a step's name is a control
   * and picking one offers `Walk here`, which walks the prefix.
   *
   * Asserted on the geometry as well as on the button existing, because the
   * failure this guards is a layout one: the button appears inside a row of a
   * scrolling list, and a row that changed height when it was picked would
   * move every row under it out from under the hand reaching for the button.
   * `Walk here` is deliberately never clicked here — walking would take the
   * character somewhere the checks after this one do not expect.
   */
  /*
   * The height is measured *before* the click and read back after, and the
   * click and the reading are two `evaluate`s with a wait between them:
   * React renders on a later task, so a DOM read in the same synchronous block
   * as the click reports the state before it — which is a check that fails for
   * a reason that has nothing to do with what it is testing.
   */
  const heightBefore = await evaluate(`
    (() => {
      const row = document.querySelector('.route-steps li.step');
      return row ? String(row.getBoundingClientRect().height) : 'none';
    })()
  `);
  const clicked = await evaluate(`
    (() => {
      const name = document.querySelector('.route-steps li.step button.step-name');
      if (!name) return 'the step name is not a control';
      name.click();
      return 'clicked';
    })()
  `);
  check(clicked === 'clicked', 'a step’s room name is a control', clicked);
  // The pick itself, which is what every check below reads off the row.
  await readUntil(
    () => evaluate(`document.querySelectorAll('.route-steps li.step[data-picked="true"]').length`),
    (picked) => Number(picked) === 1
  );
  const pickStep = await evaluate(`
    (() => {
      const row = document.querySelector('.route-steps li.step');
      if (!row) return JSON.stringify({ error: 'no steps' });
      const name = row.querySelector('button.step-name');
      return JSON.stringify({
        picked: row.getAttribute('data-picked'),
        walkHere: !!row.querySelector('.step-walk'),
        pressed: name ? name.getAttribute('aria-pressed') : null,
        height: row.getBoundingClientRect().height,
        others: document.querySelectorAll('.route-steps li.step[data-picked="true"]').length
      });
    })()
  `);
  const picked = JSON.parse(pickStep);
  picked.grew = Math.round(picked.height - Number(heightBefore));
  check(picked.picked === 'true' && picked.walkHere, 'clicking a step offers Walk here', pickStep);
  check(picked.pressed === 'true', 'and the step says it is the one picked', pickStep);
  check(picked.others === 1, 'and it is the only one picked', pickStep);
  check(picked.grew === 0, 'and the row does not change height when it is picked', pickStep);

  // Toggling off, because a selection nothing can clear is a mode.
  await evaluate(`document.querySelector('.route-steps li.step button.step-name').click()`);
  const unpick = await readUntil(
    () => evaluate(`document.querySelectorAll('.route-steps li.step[data-picked="true"]').length`),
    (unpick) => Number(unpick) === 0
  );
  check(Number(unpick) === 0, 'and clicking it again puts it back', unpick);

  /*
   * Walking up to a room without entering it (todo 03).
   *
   * The tick beside `Walk it` drops the last step from what the press hands
   * main: a doorway to wait in for a party, rather than the boss room itself.
   *
   * Asserted on the list as well as on the toggle, because the toggle is at
   * the top of a list that scrolls — by the time the reader is down among the
   * steps it is off the screen, so the step that will not be walked has to
   * say so where the reader is, and it has to be its own row rather than
   * folded into a run of rooms that *will* be walked. Never actually walked
   * here: the checks below drive this same panel.
   *
   * The toggle names no room: *entering* can only mean the destination, and
   * the head states that one line above. So what is asserted is the pair —
   * the toggle offered and held off, and the head naming somewhere — rather
   * than the toggle repeating the head's words.
   */
  const stopOffer = JSON.parse(
    await evaluate(`
    (() => {
      const toggle = document.querySelector('.route-panel .route-stop');
      const head = document.querySelector('.route-panel .route-head strong');
      return JSON.stringify({
        offered: toggle !== null,
        held: toggle === null ? null : toggle.getAttribute('aria-pressed'),
        text: toggle === null ? '' : toggle.innerText.replace(/\\s+/g, ' ').trim().toLowerCase(),
        destination: head === null ? '' : head.innerText.trim().toLowerCase(),
        skipped: document.querySelectorAll('.route-steps li[data-skipped="true"]').length
      });
    })()
  `)
  );
  check(
    stopOffer.offered &&
      stopOffer.held === 'false' &&
      stopOffer.destination.length > 0 &&
      copyRx('cards.route.stopShort').test(stopOffer.text),
    'the route panel offers to stop before entering the room the way ends in',
    JSON.stringify(stopOffer)
  );
  check(
    stopOffer.skipped === 0,
    'and drops nothing from the plan until it is ticked',
    JSON.stringify(stopOffer)
  );

  await evaluate(`document.querySelector('.route-panel .route-stop').click()`);
  await readUntil(
    () => evaluate(`document.querySelectorAll('.route-steps li[data-skipped="true"]').length`),
    (count) => Number(count) === 1
  );
  const stopped = JSON.parse(
    await evaluate(`
    (() => {
      const rows = document.querySelectorAll('.route-steps > li');
      const last = rows.length === 0 ? null : rows[rows.length - 1];
      const toggle = document.querySelector('.route-panel .route-stop');
      return JSON.stringify({
        skipped: document.querySelectorAll('.route-steps li[data-skipped="true"]').length,
        lastSkipped: last === null ? null : last.getAttribute('data-skipped'),
        lastIsStep: last === null ? null : last.classList.contains('step'),
        // The toggle is a chip now, so the only thing that says which way
        // it is held is aria-pressed -- read here against the false above.
        held: toggle === null ? null : toggle.getAttribute('aria-pressed')
      });
    })()
  `)
  );
  check(
    stopped.skipped === 1 &&
      stopped.lastSkipped === 'true' &&
      stopped.lastIsStep === true &&
      stopped.held === 'true',
    'and ticking it drops the last step, on a row of its own rather than folded into a run',
    JSON.stringify(stopped)
  );

  // Back off again, because what the checks below read has to be the whole plan.
  await evaluate(`document.querySelector('.route-panel .route-stop').click()`);
  const unstop = await readUntil(
    () => evaluate(`document.querySelectorAll('.route-steps li[data-skipped="true"]').length`),
    (count) => Number(count) === 0
  );
  check(Number(unstop) === 0, 'and unticking it puts the step back', unstop);

  /*
   * And pointing at a room on the plan says what is in it.
   *
   * *Four lairs on the way, one is expected to kill you* is a summary, and
   * before walking it the reader has to be able to look at each -- which is
   * the panel the map opens, from the same query, with this list's own action:
   * walk only as far as that room.
   *
   * Dispatched as `pointerover`, not `pointerenter`: React derives enter and
   * leave from over and out at its own root, so a raw `pointerenter` on the
   * element reaches no handler at all. `relatedTarget` is outside the row, or
   * React reads it as a move *within* the element and fires nothing.
   */
  await evaluate(`
    (() => {
      const name = document.querySelector('.route-steps li.step button.step-name');
      name.dispatchEvent(
        new PointerEvent('pointerover', {
          bubbles: true,
          cancelable: true,
          relatedTarget: document.body
        })
      );
      return true;
    })()
  `);
  await peekAnswered();
  const planPeek = await evaluate(`
    (() => {
      const panel = document.querySelector('.room-peek');
      if (panel === null) return null;
      const step = document.querySelector('.route-steps li.step button.step-name');
      return {
        heading: panel.querySelector('.peek-name')?.innerText ?? '',
        step: step.innerText.trim(),
        walk: panel.querySelector('.peek-actions button.primary')?.innerText ?? ''
      };
    })()
  `);
  check(
    planPeek !== null && planPeek.heading.toLowerCase() === planPeek.step.toLowerCase(),
    'pointing at a room on the plan opens the realm’s answer about that room',
    JSON.stringify(planPeek)
  );
  check(
    planPeek !== null && copyRx('cards.roomPeek.walkHereButton').test(planPeek.walk),
    'and its action is to walk only that far, which is what picking the step means',
    JSON.stringify(planPeek)
  );
  await capture('smoke-room-peek.png', 'the realm’s answer about a room on the plan');
  // Away again, without walking anywhere: the checks below drive this panel.
  await evaluate(`document.querySelector('.room-peek .card-close')?.click()`);
  await waitFor(async () => !(await evaluate(`!!document.querySelector('.room-peek')`)));
  check(
    !(await evaluate(`!!document.querySelector('.room-peek')`)),
    'and the close glyph puts it away'
  );

  /*
   * And the map under the head is the Map card's map, quick view included.
   *
   * There is one picture and one window (`MapView`) and they are drawn on
   * every surface; a room that answered for itself on the card and stayed mute
   * on the plan was them drifting apart. Clicked, as on the card: a click
   * settles the panel.
   * The action follows the room -- the destination is the last step, so it
   * says *walk here*; a neighbour the plan does not pass through says *walk
   * to*, the card's own action, so nothing drawn is a room that cannot be
   * gone to.
   */
  /** Click one room on the plan's map, wait for its panel, read it, put it away. */
  const peekOnPlan = async (which) => {
    const clicked = await evaluate(`
      (() => {
        const rooms = [...document.querySelectorAll('.route-map .map-room')];
        const room = rooms.find((node) =>
          ${
            which === 'destination'
              ? `node.getAttribute('data-kind') === 'here'`
              : `node.getAttribute('data-kind') !== 'here'`
          }
        );
        if (room === undefined) return null;
        room.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
        return room.getAttribute('data-room');
      })()
    `);
    if (clicked === null) return null;
    await peekAnswered();
    const read = await evaluate(`
      (() => {
        const panel = document.querySelector('.room-peek');
        if (panel === null) return null;
        const steps = [...document.querySelectorAll('.route-steps li.step button.step-name')]
          .map((step) => step.innerText.trim().toLowerCase());
        const heading = panel.querySelector('.peek-name')?.innerText ?? '';
        return {
          badge: panel.querySelector('.popover-head h2')?.innerText ?? '',
          heading,
          onPlan: steps.includes(heading.trim().toLowerCase()),
          walk: panel.querySelector('.peek-actions button.primary')?.innerText ?? ''
        };
      })()
    `);
    await evaluate(`document.querySelector('.room-peek .card-close')?.click()`);
    await waitFor(async () => !(await evaluate(`!!document.querySelector('.room-peek')`)));
    return read === null ? null : { ...read, clicked };
  };
  const planDestination = await peekOnPlan('destination');
  const planNeighbour = await peekOnPlan('neighbour');
  check(
    planDestination !== null &&
      copyWhole('cards.roomPeek.where', { room: planDestination.clicked }).test(
        planDestination.badge.trim()
      ),
    'a room on the plan’s own map opens the same panel the Map card opens',
    JSON.stringify(planDestination)
  );
  check(
    planDestination !== null && copyRx('cards.roomPeek.walkHereButton').test(planDestination.walk),
    'and the destination offers to walk here, being the last step',
    JSON.stringify(planDestination)
  );
  check(
    planNeighbour !== null &&
      (planNeighbour.onPlan
        ? copyRx('cards.roomPeek.walkHereButton').test(planNeighbour.walk)
        : copyRx('cards.roomPeek.walkToButton').test(planNeighbour.walk)),
    'and a neighbour offers what fits it: walk here on the plan, plan route off it',
    JSON.stringify(planNeighbour)
  );

  /*
   * The one that was broken. Before the fix the panel simply sat there: the
   * list was empty so the navigation hook ignored Enter, and the form had
   * nothing to submit.
   */
  const beforeWalk = await evaluate(`
    (() => {
      const open = !!document.querySelector('.route-panel');
      const refused = !!document.querySelector('.route-refused');
      return { open, refused };
    })()
  `);
  await press('Enter', 'Enter', 13);
  /*
   * Either outcome, waited for: the panel closing and a refusal appearing are
   * the two things a second Enter can do, and doing neither is the regression
   * this section exists for. The wait times out into exactly that reading
   * rather than into a hung run, so the check below still says what happened.
   */
  await waitFor(async () =>
    evaluate(
      `!document.querySelector('.route-panel') || !!document.querySelector('.route-refused')`
    )
  );
  const afterWalk = await evaluate(`
    (() => {
      const open = !!document.querySelector('.route-panel');
      const refused = document.querySelector('.route-refused')?.innerText ?? null;
      return { open, refused };
    })()
  `);
  // Either it started walking — the panel closes and the caret goes back to the
  // terminal — or it said why not. Doing nothing is the regression.
  check(
    !afterWalk.open || afterWalk.refused !== null,
    'and a second Enter walks it, rather than doing nothing',
    `before ${JSON.stringify(beforeWalk)} after ${JSON.stringify(afterWalk)}`
  );
  /*
   * A refusal leaves the panel standing. Whether this walk is refused depends
   * on a move from above still being unanswered.
   */
  if (afterWalk.open) {
    check(await closeRoutePanel(), 'and a refused walk leaves a panel that closes');
  }
  /*
   * And the caret is back in the terminal. Typing is what stops a walk, so
   * the hand that started one has to be able to type at once.
   */
  if (!afterWalk.open) {
    const caret = await readUntil(
      () => evaluate(`!!document.activeElement?.closest('.xterm')`),
      (inTerminal) => inTerminal === true
    );
    check(
      caret === true,
      'and starting it hands the caret back to the terminal',
      await evaluate(`document.activeElement?.className ?? 'none'`)
    );
  }

  /*
   * And now a route really is being walked, which is the one moment the
   * Navigation card is the *route's*: named for it in the heading, with the
   * destination as a control rather than as text.
   *
   * A room the character is not in opens in the route panel, as a room clicked
   * on the map does -- the same `chooseOnMap`, so the two cannot drift apart.
   * Asserted here rather than under the lap further down: a lap hides the leg
   * it is walking, because the route is the mechanism and not the thing
   * happening.
   */
  if (!afterWalk.open) {
    // Waited for: the panel closes as the walk is asked for, and the card
    // turns only when main's first walk push reaches it. Read once, this
    // failed whenever the smoke ran after the gate's heavier steps.
    const routeHead = await readUntil(
      () => evaluate(`document.querySelector('.navigation-card')?.dataset.face ?? ''`),
      (face) => face === 'route'
    );
    check(
      routeHead === 'route',
      'walking a route names the Navigation card for it',
      String(routeHead)
    );
    const heading = await evaluate(`
      (() => {
        const button = document.querySelector('.navigation-card .walk-destination button.lookup');
        if (!button) return '';
        button.click();
        return button.innerText.trim();
      })()
    `);
    check(
      String(heading).length > 0,
      'and names where it is going as a control',
      String(routeHead)
    );
    const panelText = await readUntil(
      () =>
        evaluate(`document.querySelector('.route-panel')?.innerText.replace(/\\s+/g, ' ') ?? ''`),
      (panelText) => panelText.includes(String(heading))
    );
    check(
      String(heading).length > 0 && panelText.includes(String(heading)),
      'and pressing it opens the route panel on that room',
      `${String(heading)} -- ${JSON.stringify(panelText)}`
    );
    /*
     * Alt G is *Walk it* from the keyboard. Waited for the plan first, since
     * the chord is bound only while there is one to walk; then any of the
     * three answers a press can have, and doing nothing is the failure.
     */
    await waitFor(async () => evaluate(`!!document.querySelector('.route-panel .route-run')`));
    await press('g', 'KeyG', 71, 1);
    await waitFor(async () =>
      evaluate(
        `!document.querySelector('.route-panel') || !!document.querySelector('.route-refused, .route-redrawn')`
      )
    );
    const altWalk = await evaluate(`
      (() => ({
        open: !!document.querySelector('.route-panel'),
        answered: !!document.querySelector('.route-refused, .route-redrawn')
      }))()
    `);
    check(
      !altWalk.open || altWalk.answered,
      'and Alt G walks the plan on screen, as Walk it does',
      JSON.stringify(altWalk)
    );
    if (altWalk.open) {
      check(await closeRoutePanel(), 'and a refused Alt G leaves a panel that closes');
    }
  }

  // Leave nothing running, and put the caret back where it lives.
  await evaluate(`(window.mudengine.stopMoving('${SESSION}'), true)`);
  /*
   * Both effects, waited for: the transport turning from stop into play is the
   * walk having actually ended rather than the message having merely been
   * sent, and no panel is left standing above it. Read off the transport and
   * not the heading — a *stopped* route is still drawn as a route, so a
   * heading that stops saying ROUTE is a thing that never happens.
   */
  await waitFor(async () =>
    evaluate(`
      (() => {
        if (document.querySelector('.route-panel')) return false;
        const controls = [...document.querySelectorAll('.navigation-card > header .card-heading-action')]
          .map((b) => b.dataset.action);
        return controls.includes('play') && !controls.includes('stop');
      })()
    `)
  );

  /*
   * And answer the step the walk already sent.
   *
   * Stopping a walk cannot un-send the command in flight -- the protocol has no
   * cancel, which is the whole reason the queue exists -- so the tracker is
   * left holding an unanswered move. A real server always answers one; this
   * fixture does not unless it is told to, and an unanswered move sits in the
   * expectation queue until *some* room block arrives and is matched against a
   * direction typed twenty checks earlier. Which is exactly the failure the
   * queue exists to make impossible, arriving through the harness instead: the
   * discovery test below recorded its new room against `se` rather than against
   * the command that actually reached it.
   *
   * `There is no exit in that direction!` is the honest answer here, and the
   * one that consumes a move without moving anybody.
   */
  await hostSays(
    () =>
      liveSockets[0]?.write(
        Buffer.from(
          '\x1b[0;31mThere is no exit in that direction!\x1b[0m\r\n' +
            '\x1b[1;32m[HP=98/MA=50]:\x1b[0m ',
          'latin1'
        )
      ),
    /no exit in that direction/,
    { prompt: true }
  );
  // A loop is the palette command, the runner, the walker and the Navigation
  // card in one gesture: running "Loop: Smoke loop" must put a real step on the
  // socket and the loop's name on the card, and stopping it must stop both.
  // Sampled before the gesture: the step can reach the wire faster than the
  // evaluates that follow the click, and a snapshot taken after it misses it.
  /*
   * The picker is what play will move, and it is on the card whatever the
   * character was last doing.
   *
   * A walk was stopped a few lines above, so the card is the route's -- and
   * the picker is still there, with the stopped route first and every lap
   * under it. That is the whole of why it is one control: without it a route
   * that ended at a shut door left the card with no way to start anything.
   */
  {
    const rows = await dropdown.listed('.navigation-card .loop-card-picker');
    const offered = rows === null ? 'no picker' : rows.map((row) => row.value).join('|');
    check(
      /^\|/.test(String(offered)) && /Smoke loop/.test(String(offered)),
      'the stopped route is what play would move, with the loops under it',
      String(offered)
    );
  }
  /*
   * The loop face's picker opens when it is clicked.
   *
   * It did not while it was a native `<select>` carrying `keepFocus` on
   * `mousedown` like every other control in the rail: every loop was in the
   * list and clicking it showed none of them, which reads as a card that has
   * lost its loops rather than as a control refusing the caret.
   *
   * It is the client's dropdown now, so the assertion is the effect: a click
   * on it draws its list.
   */
  {
    const rows = await dropdown.listed('.loop-card-picker');
    check(
      rows !== null,
      'the loop picker is left free to open its own popup',
      rows === null ? 'no list' : 'ok'
    );
    /* And it really is holding every loop, not merely the one on show: the
       closed control draws the chosen option and nothing else. */
    const options = (rows ?? []).map((row) => row.value);
    check(
      Array.isArray(options) && options.includes('Smoke loop'),
      'and holds the character’s loops as its options',
      JSON.stringify(options)
    );
  }

  /*
   * The fixture's fight has run since the opening volley, and a loop started
   * mid-fight now waits it out rather than stepping out of the room
   * (`LoopRunner`'s fighting wait, captured live 2026-09-01) — the walker
   * likewise refuses to start a walk in combat. So the server ends the fight
   * here, before the loop is asked to walk, and the fixture re-engages it
   * after these checks: everything later about combat reads the fight as
   * still running.
   */
  for (const socket of liveSockets) {
    socket.write(
      Buffer.from('\x1b[0;36m*Combat Off*\x1b[0m\r\n\x1b[1;32m[HP=98/MA=50]:\x1b[0m\r\n', 'latin1')
    );
    /*
     * **And the room empties**, which the fight ending does not say on its own.
     *
     * A lap fights whatever the auto-combat switch says (todo 03,
     * 2026-09-06): the loop is chosen for what lives on it. This room still
     * lists the orc rogue the opening volley put in it, so the lap's first act
     * became `a orc rogue` rather than a step — correct, and not what the
     * check below is about. A listing is authoritative and replaces what is
     * there, so the same room reprinted with no `Also here:` line is the
     * server saying the fight's monsters are gone, which is the state the
     * fixture was implicitly assuming all along.
     */
    socket.write(
      Buffer.from(
        '\x1b[1;36mNewhaven, Village Entrance\x1b[0m\r\n' +
          '\x1b[0;32mObvious exits: \x1b[1;33mnorth\x1b[0;32m, \x1b[1;33msouth\x1b[0m\r\n' +
          '\x1b[1;32m[HP=98/MA=50]:\x1b[0m\r\n',
        'latin1'
      )
    );
  }
  /*
   * Both of them landed **in the client's own state**, which is the effect and
   * not the bytes: the lap started below waits a fight out rather than stepping
   * out of the room, so a loop asked to walk before the tracker has read
   * `*Combat Off*` stands there and every check under it says it is not
   * walking. A wait on the framed line is too early — the line is read, and
   * what decides is what the tracker made of it — and the fixed 700ms this
   * replaces was the same bet with no reading behind it at all.
   */
  await readUntil(
    () => evaluate(`window.mudengine.getCharacter('${SESSION}')`),
    (state) =>
      state?.combat?.engaged === false &&
      !/orc rogue/.test(JSON.stringify(state?.room?.occupants ?? []))
  );

  const beforeLoop = received.length;
  await press('k', 'KeyK', 75, 2);
  await paletteReady();
  await type('.palette input', 'loop');
  const row = await readUntil(
    () =>
      evaluate(`
    (() => {
      const li = document.querySelector('.palette li[data-command="loop:Smoke loop"]');
      if (li) li.click();
      return !!li;
    })()
  `),
    (row) => row
  );
  check(row, 'the palette offers the loop the character configured');
  if (!row) {
    // Leave nothing half-open for the checks that follow: a palette left up
    // with 'loop' in its filter starves every later palette gesture.
    await press('Escape', 'Escape', 27);
    await gone('.palette');
  }
  /*
   * The card *become* the lap's, waited for: starting a loop is a message to
   * main and a push back, and every check below reads what the card says.
   *
   * Off the heading, and not off the card's text: the picker lists every lap
   * the character has, by name, so `Smoke loop` is in the card while it is
   * still the route's — a wait on that answers before the click has done
   * anything and the first of these checks then reads a card saying ROUTE.
   */
  await waitFor(async () =>
    evaluate(`/loop/i.test(document.querySelector('.navigation-card h2')?.innerText ?? '')`)
  );
  /*
   * Starting a loop makes the Navigation card the loop's, and nothing else's.
   *
   * The card draws **one** face -- what the character is doing, in the player's
   * own three words -- so this is the whole feature in one assertion: the only
   * crumb there is says Loop, and there is no Route face beside it describing
   * the lap's own footwork.
   */
  const faces = JSON.parse(
    await evaluate(`
      (() => {
        const card = document.querySelector('.navigation-card');
        if (!card) return JSON.stringify({ found: false });
        return JSON.stringify({
          found: true,
          face: card.dataset.face ?? '',
          heading: card.querySelector('h2')?.innerText.trim() ?? '',
          crumbs: [...card.querySelectorAll('.crumb')].map((c) => c.innerText.trim())
        });
      })()
    `)
  );
  // One face, named in the heading: a lone crumb would read as a tab that does
  // nothing, and `NAVIGATION` over it would leave the card's one question --
  // routing, looping or stopped -- unanswered.
  check(
    faces.found &&
      faces.face === 'loop' &&
      isCopy(faces.heading, 'cards.navigation.loop.title') &&
      faces.crumbs.length === 0,
    'starting a loop makes the card the loop, and only the loop',
    JSON.stringify(faces)
  );
  const loopCard = await evaluate(
    `document.querySelector('.navigation-card')?.innerText.replace(/\\s+/g, ' ') ?? ''`
  );
  check(/Smoke loop/.test(loopCard), 'and the card names the running loop', loopCard);

  /*
   * And the lap as a progression: what is behind, what it is walking to, and
   * what is still owed.
   *
   * The emphasis runs the other way from the reading order — `done` quietest,
   * `now` loudest, `left` in between — because the reader does not care what
   * they have done and cares most about what is next. Asserted as *marks and
   * their colours*, since the grammar is stated once in the stylesheet and any
   * card that adopts it has to read the same way.
   */
  const lap = JSON.parse(
    await evaluate(`
      (() => {
        const list = document.querySelector('.navigation-card .progression');
        if (!list) return JSON.stringify({ found: false });
        const rows = [...list.children].map((li) => ({
          state: li.dataset.progress,
          colour: getComputedStyle(li).color,
          marker: getComputedStyle(li, '::before').content
        }));
        const accent = getComputedStyle(document.documentElement)
          .getPropertyValue('--accent')
          .trim();
        return JSON.stringify({ found: true, rows, accent, count: rows.length });
      })()
    `)
  );
  check(
    lap.found && lap.count > 0,
    'the Loop face lists the lap it is walking',
    JSON.stringify(lap)
  );
  check(
    lap.rows?.every((row) => ['done', 'now', 'left'].includes(row.state)),
    'and every stop says which of the three it is',
    JSON.stringify(lap.rows)
  );
  check(
    lap.rows?.filter((row) => row.state === 'now').length <= 1,
    'with exactly one of them the one being walked to',
    JSON.stringify(lap.rows?.map((row) => row.state))
  );
  /*
   * The one loud row, and the quiet one, proved by their own paint rather than
   * by their class: a stylesheet that stopped applying would still leave the
   * attributes in place.
   */
  const nowRow = lap.rows?.find((row) => row.state === 'now');
  const leftRow = lap.rows?.find((row) => row.state === 'left');
  check(
    nowRow === undefined || nowRow.colour !== leftRow?.colour,
    'and it is painted differently from what is still to come',
    JSON.stringify({ now: nowRow, left: leftRow })
  );
  check(
    nowRow === undefined || /▸/.test(String(nowRow.marker)),
    'and carries the bearing mark, which nothing else on the list does',
    JSON.stringify(nowRow)
  );

  /*
   * And a picture of it, for the reason the pack's own screenshot exists:
   * geometry is the one thing no assertion here catches, and this card is all
   * new geometry — two crumbs in the heading, and a bar where the loop's stop
   * used to be a row of text.
   */
  await evaluate(`
    (() => {
      const card = document.querySelector('.navigation-card');
      if (card) card.scrollIntoView({ block: 'center' });
      return !!card;
    })()
  `);
  await painted();
  await capture('smoke-navigation.png', 'the Navigation card, running a loop');
  /*
   * The transport, which is the movement's rather than the lap's: one stop,
   * in the heading beside the chip (todo 05), and no skip. No pause -- a stop
   * keeps the lap's place, so play is the resume and a third word for the
   * same state was a distinction nobody could hold.
   */
  const running = await evaluate(
    `[...document.querySelectorAll('.navigation-card > header .card-heading-action')].map((b) => b.dataset.action).join(',')`
  );
  check(
    /stop/.test(String(running)) &&
      !/skip/.test(String(running)) &&
      !/pause/.test(String(running)) &&
      !/play/.test(String(running)),
    'with stop in the heading, and no pause, play or skip beside it',
    String(running)
  );
  const stepped = await readUntil(
    async () => received.slice(beforeLoop),
    // `received` holds what the socket got, which is not always a string.
    (stepped) => stepped.some((line) => /^(n|s)$/.test(String(line).trim()))
  );
  check(
    stepped.some((line) => /^(n|s)$/.test(String(line).trim())),
    'and the first step of the loop reached the wire',
    JSON.stringify(stepped)
  );

  /*
   * The map draws where the character is going, over the map of where it is.
   *
   * The leg being walked is a line along the corridors it walks, and the
   * stops the lap still owes are rings -- a loop is a list of places, so its
   * legs are drawn only as they are planned. Asserted here because this is the
   * one moment in the run when a route and a lap are both live: the loop is
   * running, its first leg is on the wire, and the fixture has not answered
   * the room, so nothing has been walked off the route yet.
   */
  /*
   * Read the moment it is drawn, not a moment later: the fixture never answers
   * the move, so the walker gives up on it after its own deadline
   * (`tuning.walk.stepTimeoutMs`) and the leg goes with it. The quest-book
   * tour that once stood between the loop starting and this read (2026-09-07)
   * put the read at that deadline, and the checks passed or failed by which
   * push the renderer had applied last. So this polls for the effect from the
   * step going out, bounded well inside the deadline, and keeps the last
   * reading for the refusal to name.
   */
  let trail = null;
  for (let attempt = 0; attempt < 30; attempt += 1) {
    trail = await evaluate(`
    (() => {
      const plan = document.querySelector('.map-card .map-plan');
      if (plan === null) return null;
      const ring = plan.querySelector('.map-stop');
      const halo = plan.querySelector('.map-onroute');
      return {
        legs: plan.querySelectorAll('.map-trail line').length,
        onRoute: plan.querySelectorAll('.map-onroute').length,
        stops: plan.querySelectorAll('.map-stop').length,
        // What actually won, not merely what was drawn. Both marks sit inside
        // a room's group beside its shape, and the shape's own fill and edge
        // used to outrank them -- a lap stop on a shop came out amber, which
        // is the hue that already means "shop".
        ringFill: ring && getComputedStyle(ring).fill,
        ringStroke: ring && getComputedStyle(ring).stroke,
        ringDashes: ring && getComputedStyle(ring).strokeDasharray,
        haloStroke: halo && getComputedStyle(halo).stroke,
        shapeStroke: getComputedStyle(
          plan.querySelector('.map-room:not([data-kind="here"]) > .map-shape')
        ).stroke
      };
    })()
  `);
    if (trail !== null && trail.legs > 0 && trail.onRoute > 0) break;
    await sleep(100);
  }
  check(
    trail !== null && trail.legs > 0 && trail.onRoute > 0,
    'the map draws the leg the loop is walking',
    JSON.stringify(trail)
  );
  check(
    trail !== null && trail.stops > 0,
    'and rings the stops the lap still owes',
    JSON.stringify(trail)
  );
  /*
   * Shape carries the difference and hue reinforces it (§6), so both have to
   * survive the cascade: the lap's ring is hollow and dashed where the `you`
   * ring is solid, and neither it nor the route's halo wears the edge an
   * ordinary room wears.
   */
  check(
    trail !== null &&
      trail.ringFill === 'none' &&
      trail.ringStroke !== trail.shapeStroke &&
      /\d/.test(String(trail.ringDashes)) &&
      trail.haloStroke === 'none',
    'and draws both marks in their own colours rather than the room’s',
    JSON.stringify(trail)
  );
  /*
   * And there is still no Route face beside it: a loop's legs are the
   * mechanism, not the thing happening, and the card reports what the player
   * would say the character is doing.
   */
  const soleFace = await evaluate(`
    (() => {
      const card = document.querySelector('.navigation-card');
      if (!card) return 'no card';
      const tabs = [...card.querySelectorAll('.crumb[data-tab]')].map((c) => c.dataset.tab);
      return [card.dataset.face ?? '', ...tabs].join(',');
    })()
  `);
  check(
    String(soleFace).split(',')[0] === 'loop' && !String(soleFace).split(',').includes('route'),
    'and the lap never draws a Route face beside it',
    String(soleFace)
  );

  /*
   * ------------------------------------------------- assert: the quest book
   *
   * The realm has no Quests table; this book is assembled from the scripts its
   * NPCs run (`indexQuests.ts`), so the thing worth proving end to end is that
   * the derivation survives the conversion, the IPC and the card — a book that
   * is empty here is a chain that broke somewhere along it.
   *
   * Brought out of the palette, which is also the check that a put-away card
   * is reachable at all: a card nobody can find does not exist.
   */
  await evaluate(`document.querySelector('.route-panel .route-search button')?.click()`);
  await gone('.route-panel');
  await evaluate(`(document.querySelector('.status-rail .kbd-hint').click(), true)`);
  await paletteReady();
  await evaluate(`
    (() => {
      const el = document.querySelector('.palette input');
      if (!el) return false;
      const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set;
      set.call(el, ${JSON.stringify(copy('cards.quests.title'))});
      el.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()
  `);
  const openedQuests = await readUntil(
    () =>
      evaluate(`
    (() => {
      const row = document.querySelector('.palette li[data-command="card:quests"]');
      if (!row) return 'no palette entry';
      // The row itself, as every other palette check here does. A row carries
      // its own pin control, so a querySelector for a button finds THAT --
      // which pins the command and never runs it, and the check then passes
      // while nothing has happened. No backticks in here: this is inside a
      // template literal and one would end it.
      row.click();
      return 'clicked';
    })()
  `),
    (openedQuests) => openedQuests === 'clicked'
  );
  check(openedQuests === 'clicked', 'the Quest Book is reachable from the palette', openedQuests);
  // The book itself, assembled in main and pushed: a card drawn before its rows
  // have arrived is what the check below would otherwise read as an empty realm.
  await shown('.quest-card .quest-tile');

  const book = JSON.parse(
    await evaluate(`
      (() => {
        const card = document.querySelector('.quest-card');
        if (!card) return JSON.stringify({ error: 'no card' });
        // The quests, not the shelves' heads, which are rows of the same body.
        const rows = [...card.querySelectorAll('.quest-tile')];
        return JSON.stringify({
          rows: rows.length,
          shelves: [...card.querySelectorAll('.quest-shelf-head')].map((th) =>
            th.innerText.replace(/\s+/g, ' ').trim()
          ),
          first: rows[0]?.innerText.replace(/\\s+/g, ' ').trim() ?? '',
          facets: [...card.querySelectorAll('.table-facets .chip')].map((c) => c.innerText.trim())
        });
      })()
    `)
  );
  check(book.rows > 0, 'the realm’s quests are assembled and listed', JSON.stringify(book));
  check(
    Array.isArray(book.facets) && book.facets.length > 0,
    'and they can be cut by who each is for',
    JSON.stringify(book.facets)
  );
  // Shelved in the card's own order, with a head naming each shelf that has a
  // row on it; a book with rows and no head is one whose order says nothing.
  check(
    Array.isArray(book.shelves) && book.shelves.length > 0,
    'and they are shelved under a head that says why they are in that order',
    JSON.stringify(book.shelves)
  );

  /*
   * Hiding is the whole of what this card lets a player record, because the
   * counters are server-side and no command prints one — so it is the one
   * behaviour worth driving rather than reading.
   */
  const hidQuest = await evaluate(`
    (() => {
      const before = document.querySelectorAll('.quest-card .quest-tile').length;
      const hide = document.querySelector('.quest-card .quest-tile-hide');
      if (!hide) return JSON.stringify({ error: 'no hide control' });
      hide.click();
      return JSON.stringify({ before });
    })()
  `);
  const afterHide = await readUntil(
    () => evaluate(`document.querySelectorAll('.quest-card .quest-tile').length`),
    (afterHide) => Number(afterHide) === JSON.parse(hidQuest).before - 1
  );
  check(
    Number(afterHide) === JSON.parse(hidQuest).before - 1,
    'hiding a quest takes it out of the book',
    `${hidQuest} -> ${afterHide}`
  );

  /*
   * And it can be brought back, or hiding would be a one-way door. Keyed on
   * the action's own id rather than on an English label, which is what the
   * rest of this file does and what keeps a reworded button from failing a
   * check about behaviour.
   */
  await evaluate(
    `document.querySelector('.quest-card [data-action="show-hidden"]')?.click() ?? null`
  );
  const restored = await readUntil(
    () => evaluate(`document.querySelectorAll('.quest-card .quest-tile').length`),
    (restored) => Number(restored) === JSON.parse(hidQuest).before
  );
  check(
    Number(restored) === JSON.parse(hidQuest).before,
    'and the hidden ones can be brought back',
    `${restored} of ${JSON.parse(hidQuest).before}`
  );
  /*
   * ------------------------------------- assert: the track under the table
   *
   * A quest is a counter and its steps advance it, so opening one draws a
   * track: a node per step down a connecting line. Driven rather than read,
   * because the two things worth proving about it are both behaviours.
   */
  const openedQuest = JSON.parse(
    await evaluate(`
      (() => {
        const name = document.querySelector('.quest-card .quest-tile-name');
        if (!name) return JSON.stringify({ error: 'no quest to open' });
        const label = name.innerText.trim();
        name.click();
        return JSON.stringify({ label });
      })()
    `)
  );
  await shown('.quest-card .quest-track .quest-node');
  const track = JSON.parse(
    await evaluate(`
      (() => {
        const el = document.querySelector('.quest-card .quest-track');
        if (!el) return JSON.stringify({ error: 'no track' });
        return JSON.stringify({
          heading: el.querySelector('h4')?.innerText.trim() ?? '',
          steps: el.querySelectorAll('.quest-step').length,
          nodes: el.querySelectorAll('.quest-node').length,
          done: el.querySelectorAll('.quest-step[data-state="done"]').length,
          next: el.querySelectorAll('.quest-step[data-state="next"]').length,
          marked: document.querySelectorAll('.quest-card .quest-tile[data-open="true"]').length
        });
      })()
    `)
  );
  check(
    track.steps > 0 && track.nodes === track.steps,
    'a quest opens into a track with a node on every step',
    JSON.stringify(track)
  );
  /*
   * Case-folded, because `innerText` reports what is **rendered** and the
   * heading is `text-transform: uppercase`. Comparing it raw failed the gate
   * on `SMASH` vs `Smash` — a check about which quest the track belongs to,
   * failing on a CSS property that has nothing to do with the question.
   */
  check(
    track.heading.toLowerCase() === openedQuest.label.toLowerCase() && track.marked === 1,
    'and the track names the quest, whose row is marked',
    JSON.stringify({ ...track, asked: openedQuest.label })
  );
  /*
   * The counters are server-side and no command prints one, so nothing here is
   * ever inferred: until the player says otherwise every step is outstanding
   * and exactly one is next. A book that opened with steps already greyed
   * would be the client guessing in the reassuring direction.
   */
  check(
    track.done === 0 && track.next === 1,
    'and nothing is done until the player says it is',
    JSON.stringify(track)
  );

  await evaluate(`document.querySelector('.quest-card .quest-node')?.click() ?? null`);
  await shown('.quest-card .quest-step[data-state="done"]');
  const marked = JSON.parse(
    await evaluate(`
      (() => JSON.stringify({
        done: document.querySelectorAll('.quest-card .quest-step[data-state="done"]').length,
        clear: !!document.querySelector('.quest-card .quest-track-head button')
      }))()
    `)
  );
  check(
    marked.done >= 1 && marked.clear,
    'marking a step greys it, and says how to take it back',
    JSON.stringify(marked)
  );
  await evaluate(`document.querySelector('.quest-card .quest-track-head button')?.click() ?? null`);
  await waitFor(
    async () =>
      Number(
        await evaluate(
          `document.querySelectorAll('.quest-card .quest-step[data-state="done"]').length`
        )
      ) === 0
  );
  check(
    Number(
      await evaluate(
        `document.querySelectorAll('.quest-card .quest-step[data-state="done"]').length`
      )
    ) === 0,
    'and taking it back puts every step back',
    'cleared'
  );

  /*
   * The track is a detail *of a row*, and a filter that hides the row has to
   * close it. It did not: opening a quest and then muting the facet it is in
   * left its steps on screen under a table that no longer listed it -- a panel
   * with nothing visible to say where it came from. The find field is the same
   * code path and one gesture, so it is what drives it here.
   *
   * The positive control is above: the checks that the track was there at all
   * with a node on every step. Without them "no track" passes just as well for
   * a track that never rendered.
   */
  await evaluate(`
    (() => {
      const el = document.querySelector('.quest-card .table-find input');
      if (!el) return false;
      const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set;
      set.call(el, 'zzzz-no-such-quest');
      el.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()
  `);
  await gone('.quest-card .quest-tile');
  const orphaned = JSON.parse(
    await evaluate(`
      (() => JSON.stringify({
        rows: document.querySelectorAll('.quest-card .quest-tile').length,
        track: !!document.querySelector('.quest-card .quest-track')
      }))()
    `)
  );
  check(
    orphaned.rows === 0 && !orphaned.track,
    'filtering the opened quest away closes its track',
    JSON.stringify(orphaned)
  );
  await evaluate(`
    (() => {
      const el = document.querySelector('.quest-card .table-find input');
      if (!el) return false;
      const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set;
      set.call(el, '');
      el.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()
  `);
  await waitFor(
    async () =>
      Number(await evaluate(`document.querySelectorAll('.quest-card .quest-tile').length`)) ===
      JSON.parse(hidQuest).before
  );
  check(
    Number(await evaluate(`document.querySelectorAll('.quest-card .quest-tile').length`)) ===
      JSON.parse(hidQuest).before,
    'and clearing the filter brings the book back',
    'restored'
  );

  /*
   * ------------------------------------- the realm counts the quest itself
   *
   * Until 2026-09-07 this card said in as many words that a quest counter
   * could not be known: it is a server-side ability, no command printed one,
   * and a book that guessed would guess in the reassuring direction. `abil`
   * prints every one of them on GreaterMUD, so the progress on this card is
   * now a *fact* wherever a listing has been read, and this is the only place
   * the whole chain -- wire, tracker, IPC, card -- is driven end to end.
   *
   * The find field narrows to the quest the listing names, so the check does
   * not depend on which row happens to sort first.
   */
  const findQuest = async (query) => {
    await evaluate(`
      (() => {
        const el = document.querySelector('.quest-card .table-find input');
        if (!el) return false;
        const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set;
        set.call(el, ${JSON.stringify(query)});
        el.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
      })()
    `);
    // The table narrowed to the quest named, which is what the row below is
    // read off: the find field is debounced, so the row standing here a moment
    // ago is the one the query before left.
    await readUntil(
      () => evaluate(`document.querySelector('.quest-card .quest-tile')?.innerText ?? ''`),
      (row) => row.toLowerCase().includes(query.toLowerCase())
    );
    /*
     * Opened, and only if it is not open already -- the same click closes it,
     * and this is called twice against the same quest so that the reading
     * before the listing and the reading after it are of one row.
     */
    await evaluate(`
      (() => {
        const row = document.querySelector('.quest-card .quest-tile');
        if (!row) return false;
        if (row.getAttribute('data-open') !== 'true') row.querySelector('.quest-tile-name')?.click();
        return true;
      })()
    `);
    await shown('.quest-card .quest-track');
    return JSON.parse(
      await evaluate(`
        (() => {
          const track = document.querySelector('.quest-card .quest-track');
          return JSON.stringify({
            open: !!track,
            name: track?.querySelector('h4')?.innerText.trim() ?? null,
            steps: track ? track.querySelectorAll('.quest-step').length : 0,
            nodes: track ? track.querySelectorAll('.quest-node').length : 0,
            buttons: track ? track.querySelectorAll('button.quest-node').length : 0,
            done: track ? track.querySelectorAll('.quest-step[data-state="done"]').length : 0,
            head: track?.querySelector('.quest-track-head')?.innerText.trim() ?? '',
            /*
             * Measured, not counted. The name column clips with an ellipsis
             * and the chip is the last thing on the line, so a chip that is in
             * the DOM can still be entirely outside the cell it belongs to --
             * which a node count cannot see. The check is that it has a box,
             * and that the box is inside its own cell's.
             */
            chips: (() => {
              const chip = document.querySelector('.quest-card .quest-tile-count');
              if (!chip) return null;
              const cell = chip.closest('.quest-tile');
              const c = chip.getBoundingClientRect();
              const t = cell.getBoundingClientRect();
              return {
                width: Math.round(c.width),
                text: chip.innerText.trim(),
                inside: c.left >= t.left - 1 && c.right <= t.right + 1
              };
            })()
          });
        })()
      `)
    );
  };

  /*
   * The positive control, and it is the one that matters: with nothing read
   * off the wire the same quest is drawn as untouched and every node is a
   * control. Without it, "the realm's count is showing" would pass just as
   * well for a card that had stopped drawing nodes at all.
   */
  const beforeAbil = await findQuest('GoodQuest');
  check(
    beforeAbil.open && beforeAbil.done === 0 && beforeAbil.buttons === beforeAbil.nodes,
    'before any listing the quest is unstarted and every node is a control',
    JSON.stringify(beforeAbil)
  );

  await evaluate(`(window.mudengine.input('${SESSION}', 'abil\\r'), true)`);
  const afterAbil = await readUntil(
    () => findQuest('GoodQuest'),
    (afterAbil) => afterAbil.done > 0
  );
  check(
    afterAbil.done > 0,
    'an `abil` listing moves the quest book to where the realm says the character is',
    JSON.stringify(afterAbil)
  );
  /*
   * And the nodes stop being controls. A click would write a preference the
   * next listing overrules, which is a control bound to nowhere -- worse than
   * none. The head says where the number came from instead, because the
   * realm's count and a note the player left themselves are different kinds
   * of claim about the same quest.
   */
  check(
    afterAbil.buttons === 0 && afterAbil.nodes === afterAbil.steps,
    'and the nodes become the realm’s own figures rather than controls',
    JSON.stringify(afterAbil)
  );
  check(
    copyRx('cards.quests.progress.realm').test(afterAbil.head),
    'and the track says the count is the realm’s, not the player’s',
    JSON.stringify(afterAbil.head)
  );
  /*
   * On the row too, so *which chains am I part-way through* is answered
   * without opening thirty-nine tracks -- and **drawn**, not merely present.
   * The name column clips with an ellipsis and the chip sits at the end of the
   * line, so this asserts it has a width and that it is inside its own cell.
   */
  check(
    afterAbil.chips !== null &&
      afterAbil.chips.width > 0 &&
      afterAbil.chips.inside &&
      /^\d+\/\d+$/.test(afterAbil.chips.text),
    'and the row carries the figure, drawn inside its own column',
    JSON.stringify(afterAbil.chips)
  );

  /*
   * ------------------------------- a step you kill for, and its reward's name
   *
   * Reported live 2026-09-15 against the Phoenix chain, which is why the check
   * names it: its second step's flag is handed over by the **dread mystic's
   * death spell**, and until the traversal rooted at `Monsters.DeathSpell` the
   * book drew that step as a rank and a `yellowed note` with nothing about
   * where either came from. And `yellowed note` is an item -- with a weight, a
   * price and a row number -- that this one card printed as plain text.
   *
   * Driven end to end because both halves cross a boundary the unit tests
   * cannot: the first is the conversion reaching the card through IPC, and the
   * second is a click opening the panel the name belongs to.
   */
  await findQuest('PhoenixQuest');
  const phoenix = JSON.parse(
    await evaluate(`
      (() => {
        const track = document.querySelector('.quest-card .quest-track');
        if (!track) return JSON.stringify({ error: 'no track' });
        const kill = track.querySelector('.quest-kill');
        const gives = [...track.querySelectorAll('.quest-give button.lookup')];
        return JSON.stringify({
          killSaid: kill?.innerText.replace(/\\s+/g, ' ').trim() ?? null,
          killIsControl: !!kill?.querySelector('button.lookup'),
          // The place beside it, which is what makes the fight somewhere you
          // can be sent rather than a name with no map reference.
          killWhere: kill?.closest('.quest-step')?.querySelector('.quest-where')?.innerText.trim() ?? null,
          rewards: gives.map((b) => b.innerText.trim())
        });
      })()
    `)
  );
  check(
    /dread mystic/i.test(String(phoenix.killSaid)) && phoenix.killIsControl,
    'a step a monster’s death hands over says what to kill, and names it as a control',
    JSON.stringify(phoenix)
  );
  check(
    Array.isArray(phoenix.rewards) && phoenix.rewards.some((name) => /yellowed note/i.test(name)),
    'and what it gives you is a name you can open, not text',
    JSON.stringify(phoenix.rewards)
  );
  /*
   * And the click actually reaches the realm. The control existing and the
   * panel opening on it are different claims, and it is the second one the
   * report was about.
   */
  await evaluate(`
    (() => {
      const give = [...document.querySelectorAll('.quest-give button.lookup')]
        .find((b) => /yellowed note/i.test(b.innerText));
      if (!give) return false;
      give.click();
      return true;
    })()
  `);
  await shown('.reference-popover');
  const gaveDetail = await evaluate(
    `document.querySelector('.reference-popover')?.innerText ?? ''`
  );
  check(
    /yellowed note/i.test(String(gaveDetail)),
    'and clicking it opens the realm’s answer about that item',
    String(gaveDetail).replace(/\s+/g, ' ').slice(0, 120)
  );
  // Escape, which is this panel's own way out: it has no close control, it
  // never takes the caret, and the caret lives in the terminal.
  for (const type of ['keyDown', 'keyUp']) {
    await cdp('Input.dispatchKeyEvent', {
      type,
      key: 'Escape',
      code: 'Escape',
      windowsVirtualKeyCode: 27
    });
  }
  await gone('.reference-popover');

  /*
   * ------------------------------------ the source line of a quest item
   *
   * Reported 2026-09-15 (todo 02): the book said *golden egg -- kill
   * necromancer in Amethyst Cave*, and the monster and the room in that line
   * are an entity and a place, both plain text on the card sending the player
   * to them. And the step's own demands sit **above** the counter's arrow
   * rather than below it, which is the realm's own order (`checkability`
   * before `giveability`). What the way into the cave wants is the navigation
   * engine's plan, drawn when the step is planned.
   */
  const wayIn = JSON.parse(
    await evaluate(`
      (() => {
        const track = document.querySelector('.quest-card .quest-track');
        if (!track) return JSON.stringify({ error: 'no track' });
        const egg = [...track.querySelectorAll('.quest-items > li')]
          .find((li) => /golden egg/i.test(li.innerText));
        if (!egg) return JSON.stringify({ error: 'no golden egg row' });
        const step = egg.closest('.quest-step');
        // Where this item's own row sits among the step's parts.
        const order = [...step.querySelector('.quest-what').children];
        const items = order.findIndex((el) => el.contains(egg));
        const flag = order.findIndex((el) => el.querySelector('.quest-flag'));
        return JSON.stringify({
          // The two controls in the source line, which were text.
          killer: [...egg.querySelectorAll('button.lookup')].map((b) => b.innerText.trim()),
          where: [...egg.querySelectorAll('button.quest-where')].map((b) => b.innerText.trim()),
          itemsAt: items,
          flagAt: flag
        });
      })()
    `)
  );
  check(
    Array.isArray(wayIn.killer) && wayIn.killer.some((name) => /necromancer/i.test(name)),
    'and the monster it is taken off is a control, not text',
    JSON.stringify(wayIn.killer)
  );
  check(
    Array.isArray(wayIn.where) && wayIn.where.some((name) => /amethyst cave/i.test(name)),
    'and the room it is in is a walk, not text',
    JSON.stringify(wayIn.where)
  );
  check(
    wayIn.itemsAt >= 0 && wayIn.flagAt >= 0 && wayIn.itemsAt < wayIn.flagAt,
    'and what the step demands is drawn before what it moves the counter to',
    JSON.stringify({ itemsAt: wayIn.itemsAt, flagAt: wayIn.flagAt })
  );

  /*
   * ------------------------------------------- what is already in the pack
   *
   * The one thing a quest book cannot answer from the realm alone, driven end
   * to end because every link in it is a boundary: the `i` listing above, the
   * name-to-row join the tracker makes, `Inventory.rows` over IPC, and the
   * row's own tick. The pack holds `cave roots` and none of the other three
   * sundries the components step asks for, so the check has its own control —
   * a card that ticked everything or nothing would fail one half of it.
   */
  const ticks = JSON.parse(
    await evaluate(`
      (() => {
        const rows = [...document.querySelectorAll('.quest-card .quest-items li')];
        return JSON.stringify({
          rows: rows.length,
          held: rows
            .filter((li) => li.dataset.held === 'true')
            .map((li) => li.innerText.replace(/\\s+/g, ' ').trim()),
          missing: rows.filter((li) => li.dataset.held === 'false').length,
          unanswered: rows.filter((li) => li.dataset.held === undefined).length
        });
      })()
    `)
  );
  check(
    ticks.held.some((name) => /cave roots/i.test(String(name))) &&
      ticks.missing > 0 &&
      ticks.unanswered === 0,
    'the quest book ticks what the pack already holds, and only that',
    JSON.stringify(ticks)
  );

  /*
   * And the picture of it, with the ticked row scrolled to: the assertion
   * above is about the DOM, and a tick that is drawn in the wrong column or
   * under the fold passes it either way.
   */
  await evaluate(`
    (() => {
      const row = document.querySelector('.quest-card .quest-items li[data-held="true"]');
      if (row) row.scrollIntoView({ block: 'center' });
      return !!row;
    })()
  `);
  await painted();
  await capture('smoke-quest-items.png', 'a step’s items, ticked against the pack');

  /*
   * ------------------------------------------- assert: the plan to a step
   *
   * Plan it on a step draws the steps still to do to reach it — what each
   * gathers and how, where it happens, whether the way exists — in the track's
   * place, and the way back is a control. Read as rows under a head rather
   * than as a figure: the fake host places its character, so the plan is
   * priced here, and a fixture that stopped placing it would answer unpriced
   * — both are honest answers and neither is the check.
   */
  const askedPlan = JSON.parse(
    await evaluate(`
      (() => {
        const control = document.querySelector(
          '.quest-card .quest-step:not([data-state="done"]) .quest-plan-btn'
        );
        if (!control) return JSON.stringify({ error: 'no plan control' });
        control.click();
        return JSON.stringify({ clicked: true });
      })()
    `)
  );
  check(
    askedPlan.clicked === true,
    'a step still to do offers to plan the way to it',
    JSON.stringify(askedPlan)
  );
  await shown('.quest-card .quest-plan-head');
  const planned = JSON.parse(
    await readUntil(
      () =>
        evaluate(`
          (() => JSON.stringify({
            rows: document.querySelectorAll('.quest-card .quest-plan > li').length,
            loading: !!document.querySelector('.quest-card .quest-plan-loading'),
            head: document.querySelector('.quest-card .quest-plan-head')?.innerText.replace(/\\s+/g, ' ').trim() ?? ''
          }))()
        `),
      (answer) => !JSON.parse(answer).loading
    )
  );
  check(
    planned.rows > 0 && planned.head.length > 0,
    'and the plan is steps under a head that says where it starts',
    JSON.stringify(planned)
  );
  // And a picture of it, for the reason the book's own exists: the assertion
  // is about the DOM, and a plan drawn as rooms would pass it either way.
  await painted();
  await capture('smoke-quest-plan.png', 'the plan to a quest step, as steps');
  await evaluate(`document.querySelector('.quest-card .quest-plan-back')?.click() ?? null`);
  await gone('.quest-card .quest-plan-head');
  await shown('.quest-card .quest-steps');

  await evaluate(`
    (() => {
      const el = document.querySelector('.quest-card .table-find input');
      if (!el) return false;
      const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set;
      set.call(el, '');
      el.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()
  `);
  // The book unnarrowed, so the picture below is of the book and not of one row.
  await readUntil(
    () => evaluate(`document.querySelectorAll('.quest-card .quest-tile').length`),
    (rows) => Number(rows) > 1
  );

  // Opened again, so the picture below shows the track and not just the table.
  await evaluate(`document.querySelector('.quest-card .quest-tile-name')?.click() ?? null`);
  await shown('.quest-card .quest-track');

  /*
   * Into view before the picture. The rail scrolls, and a card brought out at
   * the foot of it is in the DOM and off the bottom of the screenshot -- which
   * is a picture that proves nothing while every assertion above it passes.
   */
  await evaluate(`
    (() => {
      const card = document.querySelector('.quest-card');
      if (card) card.scrollIntoView({ block: 'center' });
      // And the table from its top: the ticked row was scrolled into the
      // middle of it a moment ago, and a picture of the book that starts
      // under its first shelf's head is a picture of an unexplained order.
      const table = document.querySelector('.quest-card .table-scroller');
      if (table) table.scrollTop = 0;
      return !!card;
    })()
  `);
  await painted();
  await capture('smoke-quests.png', 'the realm’s quest book');

  /*
   * And put it back where it was found.
   *
   * This card ships put away, and a check that leaves it on the rail changes
   * what every check after it is looking at -- which is exactly what happened
   * the first time this ran: the reference panel's own assertion and the card
   * drag below it both failed, for a card neither of them had heard of.
   */
  await evaluate(`document.querySelector('.quest-card [data-action="close"]')?.click() ?? null`);
  await waitFor(async () => !(await evaluate(`!!document.querySelector('.quest-card')`)));
  check(
    !(await evaluate(`!!document.querySelector('.quest-card')`)),
    'and the book goes back where it was found'
  );
  const card = await evaluate(
    `document.querySelector('.navigation-card')?.innerText.replace(/\\s+/g, ' ') ?? ''`
  );
  const cardFace = await evaluate(`document.querySelector('.navigation-card')?.dataset.face ?? ''`);
  // The card is the lap's and says nothing about the leg it is walking: the
  // route is the mechanism, and reporting the mechanism is reporting the
  // client's own footwork.
  check(
    cardFace === 'loop' && /Smoke loop/.test(String(card)),
    'and the card reports the lap rather than the leg under it',
    card
  );
  /*
   * One stop, through the one channel there is. `move:stop` does not need to
   * be told which of a route and a lap it is stopping -- that is the whole
   * reason it replaced `loop:stop` and `walk:stop`.
   */
  await evaluate(`(window.mudengine.stopMoving('${SESSION}'), true)`);
  /*
   * Stopping turns stop into play: a stop keeps the lap's place, so play is
   * what picks it back up.
   */
  const controls = await readUntil(
    () =>
      evaluate(
        `[...document.querySelectorAll('.navigation-card > header .card-heading-action')].map((b) => b.dataset.action).join(',')`
      ),
    (controls) => !/stop/.test(String(controls)) && /play/.test(String(controls))
  );
  check(
    !/stop/.test(String(controls)) && /play/.test(String(controls)),
    'and stopping the lap leaves the play that picks it back up',
    String(controls)
  );
  /*
   * And the card is still the lap's, with the lap named as what play would
   * move: a stop keeps what it stopped, which is what makes it a pause that
   * may or may not be permanent.
   */
  const afterStop = await evaluate(`
    (() => {
      const card = document.querySelector('.navigation-card');
      if (!card) return 'no card';
      const picker = card.querySelector('.loop-card-picker');
      return JSON.stringify({
        face: card.dataset.face ?? '',
        crumbs: [...card.querySelectorAll('.crumb')].map((c) => c.innerText.trim()),
        chosen: picker ? picker.querySelector('.select-label')?.textContent.trim() ?? '' : 'no picker'
      });
    })()
  `);
  const stoppedLap = String(afterStop).startsWith('{') ? JSON.parse(afterStop) : null;
  check(
    stoppedLap !== null &&
      stoppedLap.face === 'loop' &&
      copyRx('cards.navigation.resumeLoopOption').test(stoppedLap.chosen),
    'with the stopped lap named as the thing play would resume',
    String(afterStop)
  );

  /*
   * And the map keeps the leg it was walking until the next route or lap is
   * planned (the user, 2026-12-07: a stopped way is walked the rest by hand),
   * while the lap's stop rings go with the lap.
   */
  const trailGone = await evaluate(`
    (() => {
      const plan = document.querySelector('.map-card .map-plan');
      if (plan === null) return null;
      return {
        rooms: plan.querySelectorAll('.map-room').length,
        legs: plan.querySelectorAll('.map-trail line').length,
        onRoute: plan.querySelectorAll('.map-onroute').length,
        stops: plan.querySelectorAll('.map-stop').length
      };
    })()
  `);
  check(
    trailGone !== null && trailGone.rooms > 0 && trailGone.onRoute > 0 && trailGone.stops === 0,
    "and the map keeps the stopped leg's line, without the lap's stops",
    JSON.stringify(trailGone)
  );

  /*
   * The palette follows the loop set while the client is running.
   *
   * Both halves separately, because they can pass for different reasons: an
   * *added* loop that never appears and a *removed* one that lingers are the
   * two faces of one stale `useMemo`, and a check that only added would go on
   * passing while every deleted loop stayed on the list for ever.
   *
   * A **character's own** loop rather than a global one, deliberately -- it is
   * the scope that was actually broken twice over. `setExtras` returns without
   * emitting when the servers and the global loops are unchanged, so a profile
   * loop never bumped `loadedAt` and the fetch was never re-asked; and even once
   * asked, the command list was built by a memo that did not depend on it.
   */
  {
    const added = path.join(PROFILES_DIR, 'smoke', 'loops', 'added-loop.yaml');
    const offered = async (name) => {
      await press('k', 'KeyK', 75, 2);
      await paletteReady();
      await type('.palette input', 'loop');
      /*
       * The palette settled on the query. *Loop: Smoke loop* is in it whatever
       * this call is asking about, so it is the positive control for a reading
       * of `false` — without it, a listing the filter has not reached yet says
       * *not offered* about every loop there is.
       */
      await waitFor(async () =>
        evaluate(`!!document.querySelector('.palette li[data-command="loop:Smoke loop"]')`)
      );
      const seen = await evaluate(`
        !!document.querySelector(${JSON.stringify(`.palette li[data-command="loop:${name}"]`)})
      `);
      await press('Escape', 'Escape', 27);
      await gone('.palette');
      return seen;
    };

    fs.writeFileSync(
      added,
      [
        'name: Added loop',
        'stops:',
        // Two, because one stop is a place to stand rather than a loop and
        // `asLoops` drops it -- which is what this fixture got wrong first.
        "  - 'Newhaven, Weapons Shop 1/2141'",
        "  - 'Newhaven, Armour Shop 1/2142'",
        ''
      ].join('\n'),
      'utf8'
    );
    // The loop store's directory watch, then the profile store's resolve:
    // two hops rather than one.
    await waitFor(async () => await offered('Added loop'));
    check(await offered('Added loop'), 'a loop added while the client runs reaches the palette');

    fs.rmSync(added, { force: true });
    await waitFor(async () => !(await offered('Added loop')));
    check(
      !(await offered('Added loop')),
      'and a loop removed while it runs leaves it, rather than lingering stale'
    );
    check(await offered('Smoke loop'), 'without taking the character’s other loops with it');
  }

  /*
   * The fight, back on — the same volley the opener sent, so the Combat card,
   * the retreat window and the party checks below read the state they were
   * written against.
   */
  await hostSays(() => {
    for (const socket of liveSockets) socket.write(fightVolley());
  }, /The giant rat bites you/);

  /*
   * The Loops modal: where a loop is *found*, as against the card that drives
   * the one running.
   *
   * Driven from the chord rather than from the palette, because the chord is
   * the half nothing else covers -- a binding that stops reaching the window
   * fails silently and looks exactly like a modal that was never built. Every
   * assertion is separate: the groups being collapsed, a search opening the
   * one that matches, and Escape handing the caret back are three different
   * ways for this to be broken and one check would pass on two of them.
   */
  {
    const modal = () => evaluate(`!!document.querySelector('.loops-modal')`);

    // Ctrl+L, which is what a player presses. Free in the client's own table
    // and claimed by nothing on this realm.
    await press('l', 'KeyL', 76, 2);
    await waitFor(async () => await modal());
    check(await modal(), 'Ctrl+L opens the Loops modal from the game');

    /*
     * Collapsed. Fifty-seven areas with four hundred loops under them is a
     * wall; the headings are the map, and a modal that opened expanded would
     * be the wall again.
     */
    const headings = await evaluate(
      `document.querySelectorAll('.loops-modal .palette-group-label').length`
    );
    check(headings > 0, 'with the areas drawn as headings', String(headings));
    check(
      (await evaluate(
        `document.querySelectorAll(
           '.loops-modal .palette-group-label[data-section="area"]'
         ).length`
      )) > 0,
      'and the areas among them',
      String(headings)
    );

    /*
     * The one section this run can prove, and it is a positive control for
     * every other: `Smoke loop` was started further up, so `Last walked` is
     * above the areas and **open**, holding exactly that row.
     *
     * The other two sections cannot be asserted here — they turn on the
     * character standing in a room some shipped loop names, which the fake
     * host does not put it in. Asserting only their absence would be the
     * negative-without-a-control shape this file already warns about, so the
     * start/waypoint ranking is proved in `lib/__tests__/loops.test.ts`, where
     * the room can be stated outright.
     */
    const sections = await evaluate(`
      [...document.querySelectorAll('.loops-modal .palette-group-label')]
        .map((li) => li.getAttribute('data-section'))
    `);
    check(
      Array.isArray(sections) && sections[0] === 'recent',
      'with the loop this character last walked above every area',
      JSON.stringify(sections?.slice(0, 4))
    );
    const opened = await evaluate(`
      [...document.querySelectorAll('.loops-modal li[role="option"]')]
        .map((row) => row.innerText.replace(/\\s+/g, ' '))
    `);
    check(
      Array.isArray(opened) && opened.length > 0 && opened.every((row) => /Smoke loop/.test(row)),
      'open, and holding only it — the areas below stay shut, so the shelf is a map not a wall',
      JSON.stringify(opened)
    );

    /* The shelf as it opens: the recent loop, then fifty-seven shut headings.
       Captured because this is the state somebody meets first. */
    await capture('smoke-loops-collapsed.png', 'the Loops modal as it opens');

    /* Typing opens exactly what it finds: a collapsed group hiding a match
       would be a search that lies. */
    await type('.loops-modal input', 'smoke');
    const found = await readUntil(
      () =>
        evaluate(`
      [...document.querySelectorAll('.loops-modal li[role="option"]')]
        .map((row) => row.innerText.replace(/\\s+/g, ' '))
    `),
      (found) => Array.isArray(found) && found.some((row) => /Smoke loop/.test(row))
    );
    check(
      Array.isArray(found) && found.some((row) => /Smoke loop/.test(row)),
      'and a search opens the group holding what it matched',
      JSON.stringify(found)
    );
    /* The character already walks this one, and the row says so. */
    check(
      await evaluate(`!!document.querySelector('.loops-modal li[role="option"] .chip')`),
      'and marks a loop the character already walks'
    );

    /* A pick starts the loop and saves nothing; the modal has no place to keep
       it (user, 2026-12-07). Where a loop is kept is chosen when it is saved
       from the loop builder. */
    check(
      await evaluate(
        `!!document.querySelector('.loops-modal') && !document.querySelector('.loops-modal .chip.toggle')`
      ),
      'the modal offers nowhere to keep a chosen loop'
    );

    /*
     * Captured, for the reason the pack's own screenshot exists: every
     * assertion above passed the whole time the inventory looked like a form,
     * because nothing about the words changes when the geometry is wrong.
     */
    await capture('smoke-loops.png', 'the Loops modal');

    /*
     * Choosing the character's own hand-written loop actually walks it.
     *
     * This is the case that was broken: `loop:list` reports such a loop as a
     * name and a stop *count*, and the first version invented `{ room: '' }`
     * stops so every row could carry a whole loop. `asLoops` drops an empty
     * room, so it parsed to nothing and main refused the player's own valid
     * loop as one "the client cannot file" — a false claim about their data,
     * and a loop that did not walk. A held row is chosen by name now.
     *
     * Asserted through the console rather than the wire: the loop's first step
     * is a route the fake host never answers, and this check is about the
     * refusal *not* happening.
     */
    await press('Enter', 'Enter', 13);
    /*
     * Off the loop, the pick opens the route panel on the stop the lap joins,
     * and its press starts the loop; standing on a stop, the lap starts at
     * once. Either is waited for, then the panel's own press is used.
     */
    const joinPress = `document.querySelector('.route-panel button.primary[data-joins]')`;
    await waitFor(async () =>
      evaluate(
        `!!${joinPress} || ${lapGoing}.test(document.querySelector('.navigation-card')?.innerText ?? '')`
      )
    );
    if (await evaluate(`!!${joinPress}`)) {
      check(
        (await evaluate(`${joinPress}.dataset.joins`)) === 'Smoke loop',
        'a loop picked off its stops shows the way to it first, with a press that starts it'
      );
      // The panel takes the caret a frame after it opens; Enter before then is the game's.
      await waitFor(async () => evaluate(`!!document.activeElement?.closest('.route-panel')`));
      await press('Enter', 'Enter', 13);
    }
    /*
     * The card naming the loop *running*, which is the reading every check
     * below is of. The name alone was already there: the lap stopped earlier
     * in this run left `Smoke loop … Ended — you asked it to` on the card, so
     * a wait for the name passed before the new start landed and read the
     * old state (2026-09-18). A refusal still times out and fails both.
     */
    await waitFor(async () =>
      evaluate(
        `(() => { const text = document.querySelector('.navigation-card')?.innerText ?? ''; return /Smoke loop/.test(text) && ${lapGoing}.test(text); })()`
      )
    );
    /*
     * The Navigation card is the positive control, and the stronger one: it names
     * the loop the runner is actually holding, so it says the loop *started*
     * rather than merely that no refusal was printed. A check that only
     * asserted the absence of the refusal would pass just as well if the row
     * had done nothing at all.
     */
    const afterChoice = await evaluate(
      `document.querySelector('.navigation-card')?.innerText.replace(/\\s+/g, ' ') ?? ''`
    );
    check(
      /Smoke loop/.test(String(afterChoice)),
      'choosing the character’s own loop starts it rather than refusing it as unfilable',
      String(afterChoice)
    );
    check(
      lapGoing.test(String(afterChoice)),
      'and the card reports it as a loop that is actually running',
      String(afterChoice)
    );
    await evaluate(`(window.mudengine.stopMoving('${SESSION}'), true)`);
    // Stopped, as the card reports it: the three words are the lap's own state.
    await waitFor(async () =>
      evaluate(`!${lapGoing}.test(document.querySelector('.navigation-card')?.innerText ?? '')`)
    );
    /*
     * Answer the step the loop's first leg already sent.
     *
     * Stopping cannot un-send the command in flight -- the protocol has no
     * cancel, which is the whole reason the queue exists -- so the tracker is
     * left holding an unanswered move, and the *next* room block to arrive
     * would be matched against a direction sent here. That is how this check
     * broke the Combat card's fixture twenty checks later. `There is no exit
     * in that direction!` consumes a move without moving anybody, which is the
     * same settling the route and loop checks above already do.
     */
    await hostSays(
      () =>
        liveSockets[0]?.write(
          Buffer.from(
            '\x1b[0;31mThere is no exit in that direction!\x1b[0m\r\n' +
              '\x1b[1;32m[HP=98/MA=50]:\x1b[0m ',
            'latin1'
          )
        ),
      /no exit in that direction/,
      { prompt: true }
    );

    /* Re-opened for the checks below, which are about the surface rather than
       about what choosing a row does. */
    await press('l', 'KeyL', 76, 2);
    await waitFor(modal);

    /* Escape belongs to whatever holds the caret, and it hands it back to the
       game in one press rather than two. */
    await press('Escape', 'Escape', 27);
    await waitFor(async () => !(await modal()));
    check(!(await modal()), 'Escape puts the modal away');
    check(
      await evaluate(
        `!!document.activeElement?.closest('.terminal-cell') ||
         document.activeElement === document.body`
      ),
      'and hands the keyboard back to the game'
    );
  }
  // Settle the move the step left in flight, exactly as the route check does.
  await hostSays(
    () =>
      liveSockets[0]?.write(
        Buffer.from(
          '\x1b[0;31mThere is no exit in that direction!\x1b[0m\r\n' +
            '\x1b[1;32m[HP=98/MA=50]:\x1b[0m ',
          'latin1'
        )
      ),
    /no exit in that direction/,
    { prompt: true }
  );
}

// ------------------------------------------- assert: the optional rail cards
//
// The rail ships as festus keeps it (todo 19): Map, Vitals, Combat, Combat
// Stats, Navigation and Talk, the party floating, the rest put away and
// brought back from the palette or the rail head. What belongs on a rail is
// one player's business, so the choice is remembered per character. The
// cards the checks below read that ship put away are put on the rail here.
{
  // By the card's id and the key its title is under; the words typed are
  // the palette's own, so the row is found by `data-command` alone.
  const openCard = async (id, titleKey) => {
    const label = copy('palette.layout.showCardLabel', { cardName: copy(titleKey) });
    await cdp('Input.dispatchKeyEvent', {
      type: 'keyDown',
      key: 'k',
      code: 'KeyK',
      windowsVirtualKeyCode: 75,
      modifiers: 2
    });
    await cdp('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key: 'k',
      code: 'KeyK',
      windowsVirtualKeyCode: 75,
      modifiers: 2
    });
    await paletteReady();
    /*
     * Typed, not browsed. The palette opens to collapsed groups showing only
     * what internal.yaml pins, and the card toggles are deliberately not
     * pinned -- typing is how a person reaches them, so it is how the
     * harness does.
     */
    await evaluate(`
      (() => {
        const el = document.querySelector('.palette input');
        if (!el) return false;
        const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set;
        set.call(el, ${JSON.stringify(label)});
        el.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
      })()
    `);
    // The row listed, waited for — and the click left outside the wait, which a
    // probe that clicks fires once per poll instead of once.
    await waitFor(async () =>
      evaluate(`
        document.querySelector('.palette li[data-command=${JSON.stringify(`card:${id}`)}]') !== null
      `)
    );
    const found = await evaluate(`
      (() => {
        const row = document.querySelector('.palette li[data-command=${JSON.stringify(`card:${id}`)}]');
        if (row) row.click();
        return !!row;
      })()
    `);
    /*
     * A missed row must not leave the palette open.
     *
     * Ctrl+K *toggles*, so an `openCard` that finds nothing leaves it up — and
     * the next call's Ctrl+K closes it again, finds nothing either, and every
     * `openCard` after that is inverted. One wrong label read as eleven
     * failures, none of them where the fault was. Closing here means a missed
     * row costs exactly the check it was for.
     */
    if (!found) {
      await cdp('Input.dispatchKeyEvent', {
        type: 'keyDown',
        key: 'Escape',
        code: 'Escape',
        windowsVirtualKeyCode: 27
      });
      await cdp('Input.dispatchKeyEvent', {
        type: 'keyUp',
        key: 'Escape',
        code: 'Escape',
        windowsVirtualKeyCode: 27
      });
    }
    // Either way the palette is gone: chosen, it ran and closed; not chosen,
    // Escape put it away. A palette left standing starves the next gesture.
    await gone('.palette');
    return found;
  };

  check(
    await evaluate(`!!document.querySelector('.rail .conversation-card')`),
    'Talk is on the rail as shipped'
  );
  const shippedRail = JSON.parse(
    await evaluate(`JSON.stringify(
      [...document.querySelectorAll('.rail [data-rail-card]')].map((cell) => cell.dataset.railCard)
    )`)
  );
  check(
    ['map', 'vitals', 'combat', 'stats'].every((id) => shippedRail.includes(id)) &&
      ['self', 'room', 'notifications', 'realm', 'players', 'reference'].every(
        (id) => !shippedRail.includes(id)
      ),
    "and the rest of festus's rail with it, the other cards put away",
    JSON.stringify(shippedRail)
  );
  for (const [id, titleKey] of [
    ['room', 'cards.room.title'],
    ['self', 'cards.self.title'],
    ['notifications', 'cards.alerts.title'],
    ['realm', 'cards.realm.title'],
    ['players', 'cards.players.title']
  ]) {
    check(await openCard(id, titleKey), `the palette puts the put-away ${id} card on the rail`);
  }

  const said = (
    await evaluate(
      `document.querySelector('.conversation-log')?.innerText.replace(/\\s+/g, ' ') ?? ''`
    )
  ).trim();
  check(
    /anyone selling a rope/.test(said),
    'the conversation feed holds what was said, off the block stream',
    said.slice(0, 90)
  );
  check(/meet me at the docks/.test(said), 'across every channel, not just one', said.slice(0, 90));

  /*
   * The channels are the heading's **toggles** (todo 06), not its faces. A
   * face means exactly one is showing, so watching gossip *and* the gang meant
   * watching everything and *these two and not the rest* could not be said at
   * all. On is drawn and off is not, and there is no All over them (user,
   * 2026-11-03): no toggle is ever disabled by another.
   */
  const toggle = (word) => `
    (() => {
      const crumb = document.querySelector('.conversation-card .crumbs .crumb[data-filter="${word}"]');
      if (!crumb || crumb.disabled) return false;
      crumb.click();
      return true;
    })()
  `;
  const feed = () => evaluate(`document.querySelector('.conversation-log')?.innerText ?? ''`);
  check(
    (await evaluate(
      `document.querySelector('.conversation-card .crumbs')?.getAttribute('role')`
    )) === 'group',
    'the channel row is a group of toggles, not a tablist'
  );
  // The gossip toggle is the positive control: the row is drawn, so a missing
  // All and an enabled row are read off a row that is there.
  const row = JSON.parse(
    await evaluate(`JSON.stringify(
      [...document.querySelectorAll('.conversation-card .crumbs .crumb')].map((crumb) => ({
        id: crumb.dataset.filter,
        on: crumb.getAttribute('aria-pressed'),
        disabled: crumb.disabled
      }))
    )`)
  );
  check(
    row.some((crumb) => crumb.id === 'gossip' && crumb.on === 'true') &&
      !row.some((crumb) => crumb.id === 'talk'),
    'every channel that has spoken is on, and there is no All toggle',
    JSON.stringify(row)
  );
  check(
    row.length > 0 && row.every((crumb) => crumb.disabled === false),
    'with Mentions off, no toggle is disabled',
    JSON.stringify(row)
  );
  check(await evaluate(toggle('telepath')), 'a channel that has spoken earns a toggle');
  const muted = await readUntil(
    feed,
    (text) => !/meet me at the docks/.test(text) && /anyone selling a rope/.test(text)
  );
  check(
    !/meet me at the docks/.test(muted) && /anyone selling a rope/.test(muted),
    'turning one off takes that channel alone off the feed, and gossip stays',
    muted.slice(0, 120)
  );
  /*
   * Who arrived and who went, on a toggle of their own. These three are
   * `presence` blocks and stay that way -- the roster is maintained off the
   * same sentences -- so the card carries them by asking its own question
   * (`isTalkBlock`) rather than by re-domaining a fact to suit one reader.
   */
  check(await evaluate(toggle('realm')), 'the comings and goings earned a toggle too');
  const withoutRealm = await readUntil(
    feed,
    (text) => !/just entered/.test(text) && /anyone selling a rope/.test(text)
  );
  check(
    !/just entered/.test(withoutRealm) &&
      !/meet me at the docks/.test(withoutRealm) &&
      /anyone selling a rope/.test(withoutRealm),
    'and two off at once is two off, which a face could never say',
    withoutRealm.slice(0, 160)
  );
  // Left as the rest of this run expects to find it, and proved on the way.
  check(await evaluate(toggle('telepath')), 'telepath goes back on');
  check(await evaluate(toggle('realm')), 'and so does realm');
  const restored = await readUntil(
    feed,
    (text) => /just entered/.test(text) && /meet me at the docks/.test(text)
  );
  check(
    /just entered/.test(restored) && /meet me at the docks/.test(restored),
    'turning them back on draws both again'
  );

  // The find row is put away until the search glyph in the action column
  // asks for it — the row it used to hold now shows conversation.
  check(
    !(await evaluate(`!!document.querySelector('.conversation-card .table-find')`)),
    'the find row is put away until asked for'
  );
  await evaluate(`document.querySelector('.conversation-card [data-action="find"]')?.click()`);
  await waitFor(
    async () => await evaluate(`!!document.querySelector('.conversation-card .table-find')`)
  );
  check(
    await evaluate(`!!document.querySelector('.conversation-card .table-find')`),
    'and the search glyph brings it out'
  );
  await evaluate(`document.querySelector('.conversation-card [data-action="find"]')?.click()`);
  await gone('.conversation-card .table-find');

  /*
   * Saying something back.
   *
   * The realm's own vocabulary, sent verbatim down the path a keystroke takes:
   * so the tracker sees the command, a walk stands down, the capture records it
   * and a password would be redacted. A second route to the socket would be a
   * second copy of all of that.
   */
  check(
    await evaluate(`!!document.querySelector('.conversation-say input')`),
    'the Talk card has somewhere to reply from'
  );

  // The filters and the reply box must not scroll away with the backlog: they
  // are reached for exactly when a feed is too busy to read.
  check(
    (await evaluate(`
      (() => {
        const body = document.querySelector('.conversation-card .body');
        const log = document.querySelector('.conversation-log');
        if (!body || !log) return 'missing';
        return getComputedStyle(body).overflowY === 'hidden' &&
          getComputedStyle(log).overflowY === 'auto'
          ? 'log'
          : getComputedStyle(body).overflowY + '/' + getComputedStyle(log).overflowY;
      })()
    `)) === 'log',
    'and it is the backlog that scrolls, not the card'
  );

  /*
   * Following the newest line, and letting go of it while somebody reads back.
   *
   * The two halves of one rule. A feed that yanks itself back down mid-sentence
   * answers the question somebody asked of the backlog by taking it away; a
   * feed that stops following for good leaves the card frozen on a conversation
   * from five minutes ago, which is the failure it exists to prevent. So the
   * hold is a hold and it expires, `view.talkFollowResumeMs` after the last
   * scroll.
   *
   * Only the real window can answer either: both are the box's own scroll
   * geometry against content the browser laid out, and neither figure exists
   * anywhere a unit test can reach.
   */
  {
    const geometry = `
      (() => {
        const log = document.querySelector('.conversation-log');
        if (!log) return null;
        return {
          top: Math.round(log.scrollTop),
          client: log.clientHeight,
          // One pixel of slack, as the card itself allows: these are
          // fractional on a display whose device pixel ratio is not whole.
          edge: log.scrollHeight - log.scrollTop - log.clientHeight <= 1,
          over: log.scrollHeight > log.clientHeight + 1,
          height: log.scrollHeight
        };
      })()
    `;

    // A backlog longer than the box, or there is no scrolling to hold and
    // every assertion below would pass by saying nothing.
    await evaluate(`(window.mudengine.input('${SESSION}', 'gos burst\\r'), true)`);
    await waitFor(async () => (await evaluate(geometry))?.over === true, 200);
    const filled = await evaluate(geometry);
    check(filled?.over === true, 'the conversation feed outgrows its box', JSON.stringify(filled));
    check(filled?.edge === true, 'and follows the newest line as it arrives');

    /*
     * And a box made shorter while it follows goes on following: the box's
     * size is not the reader (`mudengine-ui`, *The feed follows the newest
     * line*). Shortened with the card's own corner grip, as a player does it;
     * the shrink is observed before the edge is read, and the line before the
     * edge is asserted again.
     */
    const talkGrip = JSON.parse(
      await evaluate(`
        (() => {
          const el = document.querySelector('.rail-cell:has(> .conversation-card) > .resize-frame > .resize-handle[data-edge="se"]');
          if (!el) return 'null';
          const b = el.getBoundingClientRect();
          return JSON.stringify({ x: Math.round(b.left + b.width / 2), y: Math.round(b.top + b.height / 2) });
        })()
      `)
    );
    check(talkGrip !== null, 'the Talk card has a corner grip to shorten it by');
    if (talkGrip !== null) {
      const press = { x: talkGrip.x, y: talkGrip.y, button: 'left', pointerType: 'mouse' };
      await cdp('Input.dispatchMouseEvent', {
        ...press,
        type: 'mousePressed',
        buttons: 1,
        clickCount: 1
      });
      for (let step = 1; step <= 6; step += 1) {
        await cdp('Input.dispatchMouseEvent', {
          ...press,
          type: 'mouseMoved',
          y: talkGrip.y - step * 10,
          buttons: 1
        });
        await sleep(25);
      }
      await cdp('Input.dispatchMouseEvent', {
        ...press,
        type: 'mouseReleased',
        y: talkGrip.y - 60,
        buttons: 0,
        clickCount: 1
      });
      const shorter = await readUntil(
        () => evaluate(geometry),
        (now) => now !== null && now.client < (filled?.client ?? 0) - 20
      );
      check(
        shorter !== null && shorter.client < (filled?.client ?? 0) - 20,
        'dragging the grip up makes the Talk feed shorter',
        `${filled?.client} -> ${shorter?.client}`
      );
      const kept = await readUntil(
        () => evaluate(geometry),
        (now) => now?.edge === true
      );
      check(
        kept?.edge === true,
        'and stays on the newest line without waiting for one',
        JSON.stringify(kept)
      );
      const before = await evaluate(geometry);
      await evaluate(`(window.mudengine.input('${SESSION}', 'gos burst\\r'), true)`);
      const grown = await readUntil(
        () => evaluate(geometry),
        (now) => now !== null && now.height > (before?.height ?? 0)
      );
      check(
        grown?.height > (before?.height ?? 0) && grown?.edge === true,
        'and a feed made shorter goes on following what is said next',
        JSON.stringify({ before, grown })
      );
      // Back at its own height, so the hold checks below read the box they expect.
      const moved =
        JSON.parse(
          await evaluate(`
          (() => {
            const el = document.querySelector('.rail-cell:has(> .conversation-card) > .resize-frame > .resize-handle[data-edge="se"]');
            if (!el) return 'null';
            const b = el.getBoundingClientRect();
            return JSON.stringify({ x: Math.round(b.left + b.width / 2), y: Math.round(b.top + b.height / 2) });
          })()
        `)
        ) ?? talkGrip;
      for (const clickCount of [1, 2]) {
        for (const type of ['mousePressed', 'mouseReleased']) {
          await cdp('Input.dispatchMouseEvent', {
            ...press,
            x: moved.x,
            y: moved.y,
            type,
            buttons: type === 'mousePressed' ? 1 : 0,
            clickCount
          });
        }
      }
      const restored = await readUntil(
        () => evaluate(geometry),
        (now) => now !== null && Math.abs(now.client - (filled?.client ?? 0)) <= 2
      );
      check(
        restored !== null &&
          restored !== undefined &&
          Math.abs(restored.client - (filled?.client ?? 0)) <= 2 &&
          restored.edge === true,
        'and a double-click on its grip puts it back, still on the newest line',
        `${shorter?.client} -> ${restored?.client} (was ${filled?.client})`
      );
    }

    /*
     * Scrolled up, then somebody says something. The trigger is *observed* --
     * the feed grew -- before the absence is asserted, so this is never a sleep
     * hoping nothing happened.
     *
     * A real wheel rather than assigning `scrollTop` (`wheelAt`): a scripted
     * write moves the box on the main thread and queues its event behind
     * nothing, which is the one ordering the card is *not* at risk from.
     */
    await wheelAt('.conversation-log', -240, 12);
    await waitFor(async () => (await evaluate(geometry))?.edge === false);
    const held = await evaluate(geometry);
    await evaluate(`(window.mudengine.input('${SESSION}', 'gos onemore\\r'), true)`);
    await waitFor(async () => (await evaluate(geometry))?.height > (held?.height ?? 0), 200);
    const after = await evaluate(geometry);
    check(
      after?.height > (held?.height ?? 0) && after?.top === held?.top,
      'a line arriving while somebody reads back does not move the feed under them',
      JSON.stringify({ held, after })
    );

    /*
     * And while it is held, the way back is a button (todo 10).
     *
     * The console's own affordance in the card: a reader holding the box still
     * should never have to find the bottom of a scrollbar to catch up, and the
     * hold is forty-five seconds long now. Drawn only once something has been
     * said behind their back, which is what the line above just did.
     */
    check(
      await shown('.talk-jump'),
      'and a line said behind the reader offers the way back to the newest'
    );
    await evaluate(`(document.querySelector('.talk-jump')?.click(), true)`);
    await waitFor(async () => (await evaluate(geometry))?.edge === true, 60);
    check(
      (await evaluate(geometry))?.edge === true &&
        !(await evaluate(`!!document.querySelector('.talk-jump')`)),
      'and pressing it lands on the newest line and takes the offer away'
    );

    /*
     * And the hold expires on its own, `view.talkFollowResumeMs` after the
     * last scroll.
     *
     * The shipped figure, waited out rather than shortened in the home's
     * `internal.yaml` for the run: a delay small enough to be quick is a delay
     * the probes above have to beat, and this check would then fail on a
     * loaded machine rather than on the behaviour. That figure is forty-five
     * seconds now (todo 10), so this is the slowest single check in the file
     * and deliberately so — the failure it covers is a card that never follows
     * again, which is invisible until somebody has been reading one for a
     * minute. Waited for, not slept through.
     */
    await wheelAt('.conversation-log', -240, 12);
    await waitFor(async () => (await evaluate(geometry))?.edge === false);
    await waitFor(async () => (await evaluate(geometry))?.edge === true, 1200, 50);
    check(
      (await evaluate(geometry))?.edge === true,
      'and the feed goes back to following once the reader has stopped scrolling'
    );
  }

  /*
   * What the box sends, which is what was typed (todo 03).
   *
   * This is the console's own line in a smaller box: nothing is added to it, so
   * `l` looks and a line that gossips says `gos` — which is the line the player
   * already knows how to write, and the one a client putting a word in front of
   * it would have them typing around.
   */
  const composerThere = await shown('.conversation-say input');
  check(
    composerThere && !(await evaluate(`!!document.querySelector(${JSON.stringify(TALK_PICKER)})`)),
    'the Talk box carries no channel until somebody asks for one'
  );

  {
    const before = Buffer.concat(received).length;
    await evaluate(`
      (() => {
        const input = document.querySelector('.conversation-say input');
        if (!input) return false;
        input.focus();
        const set = Object.getOwnPropertyDescriptor(
          window.HTMLInputElement.prototype, 'value'
        ).set;
        set.call(input, 'anyone selling a rope');
        input.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
      })()
    `);
    await valued('.conversation-say input', 'anyone selling a rope');
    await cdp('Input.dispatchKeyEvent', {
      type: 'rawKeyDown',
      key: 'Enter',
      code: 'Enter',
      windowsVirtualKeyCode: 13
    });
    await cdp('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key: 'Enter',
      code: 'Enter',
      windowsVirtualKeyCode: 13
    });
    const sent = await sentSince(before, (sent) => sent.includes('anyone selling a rope'));
    check(
      sent.includes('anyone selling a rope') && !sent.includes('gos anyone'),
      'and a line goes out as typed, with nothing in front of it',
      JSON.stringify(sent.slice(0, 60))
    );
  }

  {
    /* The other half of it: a command typed here is a command. */
    const before = Buffer.concat(received).length;
    await evaluate(`
      (() => {
        const input = document.querySelector('.conversation-say input');
        input.focus();
        const set = Object.getOwnPropertyDescriptor(
          window.HTMLInputElement.prototype, 'value'
        ).set;
        set.call(input, 'l');
        input.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
      })()
    `);
    await valued('.conversation-say input', 'l');
    await cdp('Input.dispatchKeyEvent', {
      type: 'rawKeyDown',
      key: 'Enter',
      code: 'Enter',
      windowsVirtualKeyCode: 13
    });
    await cdp('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key: 'Enter',
      code: 'Enter',
      windowsVirtualKeyCode: 13
    });
    const sent = await sentSince(before, (sent) => /(^|\r|\n)l\r/.test(sent));
    check(
      /(^|\r|\n)l\r/.test(sent) && !sent.includes('gos'),
      'so `l` looks in the room rather than being said to the realm',
      JSON.stringify(sent.slice(0, 40))
    );
  }

  {
    /*
     * And a semicolon makes one line several commands, a count in front of one
     * repeats it (todo 04). Paced by the prompt in main, and this host answers
     * few commands with one, so the wait is the queue reclaiming its credit.
     */
    const before = Buffer.concat(received).length;
    await evaluate(`
      (() => {
        const input = document.querySelector('.conversation-say input');
        input.focus();
        const set = Object.getOwnPropertyDescriptor(
          window.HTMLInputElement.prototype, 'value'
        ).set;
        set.call(input, 'smile;2wave');
        input.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
      })()
    `);
    await valued('.conversation-say input', 'smile;2wave');
    await cdp('Input.dispatchKeyEvent', {
      type: 'rawKeyDown',
      key: 'Enter',
      code: 'Enter',
      windowsVirtualKeyCode: 13
    });
    await cdp('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key: 'Enter',
      code: 'Enter',
      windowsVirtualKeyCode: 13
    });
    const waves = (sent) => (sent.match(/(^|\r|\n)wave\r/g) ?? []).length;
    const sent = await readUntil(
      async () => Buffer.concat(received).subarray(before).toString('latin1'),
      (sent) => waves(sent) === 2,
      200
    );
    check(
      /(^|\r|\n)smile\r/.test(sent) && waves(sent) === 2 && !sent.includes(';'),
      'a semicolon sends each command in turn, and 2wave waves twice',
      JSON.stringify(sent.slice(0, 60))
    );
  }

  /*
   * And the channel is where the option for it is: the card's own gear.
   *
   * Found by the setting it writes rather than by its place in the panel or
   * its words — a control that has to be counted to is a control nobody can
   * name, and the label is the dictionary's to reword.
   */
  await evaluate(
    `(document.querySelector('.conversation-card .card-action[data-action="settings"]')?.click(), true)`
  );
  await shown('.card-settings');
  const askedForChannels = await evaluate(`
    (() => {
      const panel = document.querySelector('.card-settings');
      if (!panel) return 'no panel';
      const box = panel.querySelector('.card-settings-check[data-setting="talkChannels"]');
      if (!box) return 'no option';
      const input = box.querySelector('input[type="checkbox"]');
      if (input.checked) return 'already on';
      input.click();
      return 'turned on';
    })()
  `);
  check(
    askedForChannels === 'turned on',
    'the channel is an option in the card gear, and it ships off',
    JSON.stringify(askedForChannels)
  );
  // The gear toggles: the click-away listens for `pointerdown`, which `.click()`
  // does not raise.
  await evaluate(
    `(document.querySelector('.conversation-card .card-action[data-action="settings"]')?.click(), true)`
  );
  const pickerCame = await shown(TALK_PICKER);
  check(pickerCame, 'and turning it on brings the picker out');
  /*
   * And the panel is shut behind it. Asserted rather than assumed: a popup left
   * standing is a portal over the workspace, and every gesture after this one
   * would be pressing on it instead of on the card it named.
   */
  check(await gone('.card-settings'), 'and the gear closes the panel it opened');

  /*
   * The channel, and the two things it has to do.
   *
   * The composer sends verbatim — the realm's vocabulary is the vocabulary —
   * which is right and is also why every line had to start with `gos`. Nobody
   * types `gos` forty times. So the box can carry a channel, and a line that
   * *does* start with one switches to it, so the next line goes there without
   * being told again.
   */
  check(
    (await dropdown.chosen(TALK_PICKER)) === 'gos',
    'the Talk card is pointed at a channel, and it is the one everybody is in'
  );

  /*
   * And the list it opens is painted from the theme, not by the browser.
   *
   * A native select's popup was the browser's: a dark client drew a white
   * dropdown once, because Chromium fell back to its own light menu chrome.
   * The list is the client's own surface now, in the document while it is
   * open, so its fill is read there: it has one, and it is the light or dark
   * the theme's appearance calls for. The fill is read through a canvas,
   * since a glass surface computes to a colour with an alpha.
   *
   * The run is on `light`. The dark half cannot be asserted from here without
   * driving the theme, and doing that mid-run disturbs the palette state every
   * later check reads.
   */
  await evaluate(`(document.querySelector(${JSON.stringify(TALK_PICKER)})?.click(), true)`);
  await shown('.select-menu [role="option"]');
  const optionPaint = await evaluate(`
    (() => {
      const list = document.querySelector('.select-menu');
      if (!list) return null;
      const root = document.documentElement;
      const pixel = document.createElement('canvas').getContext('2d');
      pixel.canvas.width = pixel.canvas.height = 1;
      pixel.fillStyle = getComputedStyle(list).backgroundColor;
      pixel.fillRect(0, 0, 1, 1);
      return {
        background: getComputedStyle(list).backgroundColor,
        rgba: [...pixel.getImageData(0, 0, 1, 1).data],
        colorScheme: getComputedStyle(root).colorScheme,
        appearance: root.dataset.appearance
      };
    })()
  `);
  // Closed by its own key, which hands the caret to the message box.
  await evaluate(`
    (document.activeElement?.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    ), true)
  `);
  await gone('.select-menu');

  /* The list's fill as the canvas drew it; no alpha is a list with no surface of its own. */
  const rowRgb = (optionPaint?.rgba?.[3] ?? 0) > 0 ? optionPaint.rgba : null;
  const rowLuminance = rowRgb
    ? luminanceOf(
        '#' + [0, 1, 2].map((i) => Number(rowRgb[i]).toString(16).padStart(2, '0')).join('')
      )
    : NaN;

  check(
    Boolean(rowRgb),
    "the channel list has a surface of its own, so the popup is the theme's and not the browser's",
    JSON.stringify(optionPaint)
  );

  check(
    optionPaint?.appearance === 'light' ? rowLuminance > 0.5 : rowLuminance < 0.5,
    'and it is the surface this appearance calls for, not whichever one happens to be white',
    JSON.stringify({ ...optionPaint, rowLuminance })
  );

  check(
    optionPaint?.colorScheme === optionPaint?.appearance,
    'and the engine has been told which way to paint the popup it draws itself',
    JSON.stringify(optionPaint)
  );

  const plainSay = Buffer.concat(received).length;
  await evaluate(`
    (() => {
      const input = document.querySelector('.conversation-say input');
      if (!input) return false;
      input.focus();
      const set = Object.getOwnPropertyDescriptor(
        window.HTMLInputElement.prototype, 'value'
      ).set;
      set.call(input, 'anyone selling a rope');
      input.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()
  `);
  await valued('.conversation-say input', 'anyone selling a rope');
  await cdp('Input.dispatchKeyEvent', {
    type: 'rawKeyDown',
    key: 'Enter',
    code: 'Enter',
    windowsVirtualKeyCode: 13
  });
  await cdp('Input.dispatchKeyEvent', {
    type: 'keyUp',
    key: 'Enter',
    code: 'Enter',
    windowsVirtualKeyCode: 13
  });
  await sentSince(plainSay, (sent) => sent.includes('gos anyone selling'));
  check(
    Buffer.concat(received).subarray(plainSay).toString('latin1').includes('gos anyone selling'),
    'a line with no channel goes out on the one showing',
    JSON.stringify(Buffer.concat(received).subarray(plainSay).toString('latin1').slice(0, 60))
  );

  const switchSay = Buffer.concat(received).length;
  await evaluate(`
    (() => {
      const input = document.querySelector('.conversation-say input');
      input.focus();
      const set = Object.getOwnPropertyDescriptor(
        window.HTMLInputElement.prototype, 'value'
      ).set;
      set.call(input, 'auc halberd');
      input.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()
  `);
  await valued('.conversation-say input', 'auc halberd');
  await cdp('Input.dispatchKeyEvent', {
    type: 'rawKeyDown',
    key: 'Enter',
    code: 'Enter',
    windowsVirtualKeyCode: 13
  });
  await cdp('Input.dispatchKeyEvent', {
    type: 'keyUp',
    key: 'Enter',
    code: 'Enter',
    windowsVirtualKeyCode: 13
  });
  const switched = await sentSince(switchSay, (switched) => switched.includes('auc halberd'));
  check(
    switched.includes('auc halberd') && !switched.includes('gos auc'),
    'a line that names a channel goes as typed, not wrapped in the other one',
    JSON.stringify(switched.slice(0, 60))
  );
  check(
    (await dropdown.chosen(TALK_PICKER)) === 'auc',
    'and the picker moves, so the next line goes there without being told again'
  );

  /*
   * The four channels the realm names with punctuation instead of a word.
   *
   * None of them is in `Commands.cs`, so all four fell through the composer's
   * prefixing and went out as the literal text `gos .hi` — the sigil gossiped
   * to the realm rather than anything said to the room. Two are ordinary picker
   * entries; the two that address somebody are reached by typing the address,
   * and the picker then holds it so the reply needs no retyping.
   */
  for (const [typed, expected, showing] of [
    ['.hi there', '.hi there', '.'],
    ['"hi there', '"hi there', '"'],
    ['/soul hi there', '/soul hi there', '/soul']
  ]) {
    const before = Buffer.concat(received).length;
    await evaluate(`
      (() => {
        const input = document.querySelector('.conversation-say input');
        input.focus();
        const set = Object.getOwnPropertyDescriptor(
          window.HTMLInputElement.prototype, 'value'
        ).set;
        set.call(input, ${JSON.stringify(typed)});
        input.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
      })()
    `);
    await valued('.conversation-say input', typed);
    await cdp('Input.dispatchKeyEvent', {
      type: 'rawKeyDown',
      key: 'Enter',
      code: 'Enter',
      windowsVirtualKeyCode: 13
    });
    await cdp('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key: 'Enter',
      code: 'Enter',
      windowsVirtualKeyCode: 13
    });
    const sent = await sentSince(before, (sent) => sent.includes(expected));
    check(
      sent.includes(expected) && !sent.includes(`gos ${expected}`),
      `\`${typed}\` goes out as itself, not wrapped in the channel showing`,
      JSON.stringify(sent.slice(0, 60))
    );
    check(
      (await dropdown.chosen(TALK_PICKER)) === showing,
      'and the picker follows it, like a channel word'
    );
  }

  /*
   * Up and Down walk what has been said, and Down past the newest empties the
   * box (todo 05).
   *
   * The three lines just sent are the history, newest first, so this is a
   * positive control with known contents rather than an assertion about an
   * empty list. Down four times from the oldest walks back out through all
   * three and then clears, which is the half a player uses to abandon a recall
   * without sending anything.
   */
  {
    /**
     * A key, and the box it left behind.
     *
     * `want` is what the recall should have put there, waited for. Without one
     * the wait is for the value to change at all and it is deliberately short:
     * the walk below ends on an Up that *should* change nothing, and a wait for
     * a change that never comes is the reading being asserted. The walk that
     * got there — every Up before it moved the box — is its own control.
     */
    const arrow = async (key, want) => {
      const code = key === 'ArrowUp' ? 38 : 40;
      const box = () =>
        evaluate(`document.querySelector('.conversation-say input')?.value ?? null`);
      const was = await box();
      await cdp('Input.dispatchKeyEvent', {
        type: 'rawKeyDown',
        key,
        code: key,
        windowsVirtualKeyCode: code
      });
      await cdp('Input.dispatchKeyEvent', {
        type: 'keyUp',
        key,
        code: key,
        windowsVirtualKeyCode: code
      });
      return want === undefined
        ? readUntil(box, (now) => now !== was, 8, 25)
        : readUntil(box, (now) => now === want);
    };
    await evaluate(`document.querySelector('.conversation-say input')?.focus() ?? null`);
    check(
      (await arrow('ArrowUp', '/soul hi there')) === '/soul hi there',
      'Up recalls the last line said'
    );
    check((await arrow('ArrowUp', '"hi there')) === '"hi there', 'and Up again the one before it');
    check((await arrow('ArrowUp', '.hi there')) === '.hi there', 'and again the one before that');
    check((await arrow('ArrowDown', '"hi there')) === '"hi there', 'Down walks forward again');
    check(
      (await arrow('ArrowDown', '/soul hi there')) === '/soul hi there',
      'and again, towards the newest'
    );
    check((await arrow('ArrowDown', '')) === '', 'and Down past the newest clears the box');

    /*
     * And Up stops at the oldest rather than wrapping round to the newest.
     * Walked rather than counted: earlier checks in this run have said things
     * from this box too, so how deep the history is here is not this
     * assertion's business — that it has a bottom, and that the bottom is a
     * line and not an empty box, is.
     */
    let last = null;
    let stopped = false;
    for (let step = 0; step < 45; step += 1) {
      const now = await arrow('ArrowUp');
      if (now === last) {
        stopped = true;
        break;
      }
      last = now;
    }
    check(
      stopped && typeof last === 'string' && last.length > 0,
      'and Up at the oldest line stays there rather than wrapping',
      JSON.stringify(last)
    );

    // Escape puts the box back and the caret in the game, as it does anywhere.
    await cdp('Input.dispatchKeyEvent', {
      type: 'keyDown',
      key: 'Escape',
      code: 'Escape',
      windowsVirtualKeyCode: 27
    });
    await cdp('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key: 'Escape',
      code: 'Escape',
      windowsVirtualKeyCode: 27
    });
    // The caret back in the game, which is what Escape is being asserted to do
    // anywhere: the box emptying is the other half and is read below.
    await waitFor(async () => evaluate(`!!document.activeElement?.closest('.terminal-cell')`));
  }

  /*
   * The picker has to open. As a native select carrying `keepFocus` it could
   * be read and never changed, since that prevented the mousedown that raised
   * its popup. It is the client's dropdown now, so the assertion is the
   * effect: pressed, it draws its list with the channels in it.
   */
  check(
    ((await dropdown.listed(TALK_PICKER)) ?? []).some((row) => row.value === 'gos'),
    'a press on the channel picker is not swallowed, so the dropdown can drop down'
  );
  /*
   * The box scrolled out of the rail's view first, so a focus that scrolls has
   * somewhere to scroll to: at 1920x1080 the box is already in view, and the
   * check below passed with the scrolling focus put back (todo 19,
   * 2026-10-10).
   */
  const railFound = await evaluate(`document.querySelector('.rail')?.scrollTop ?? 0`);
  const boxHidden = await evaluate(`
    (() => {
      const rail = document.querySelector('.rail');
      const box = document.querySelector('.conversation-say input');
      if (!rail || !box) return false;
      const seen = rail.getBoundingClientRect();
      const at = box.getBoundingClientRect();
      const below = rail.scrollTop + (at.bottom - seen.top) + 40;
      const above = rail.scrollTop - (seen.bottom + 40 - at.top);
      rail.scrollTop = below <= rail.scrollHeight - rail.clientHeight ? below : Math.max(0, above);
      const now = box.getBoundingClientRect();
      return now.bottom <= seen.top || now.top >= seen.bottom;
    })()
  `);
  await painted();
  // Back to gossip, so the rest of this run sees the card as it was found.
  const railBefore = await evaluate(`document.querySelector('.rail')?.scrollTop ?? null`);
  await dropdown.choose(TALK_PICKER, 'gos');
  await chosenBecomes(TALK_PICKER, 'gos');
  /*
   * Picking a channel hands the caret to the box beside it without scrolling
   * the rail. The rail's scroll arrived a frame later and closed any popup
   * opened from a card in it, such as the settings panel opened next. Only a
   * rail that can scroll tests this.
   */
  await painted();
  const railAfter = await evaluate(`document.querySelector('.rail')?.scrollTop ?? null`);
  const railScrolls = await evaluate(
    `(() => { const rail = document.querySelector('.rail'); return !!rail && rail.scrollHeight > rail.clientHeight; })()`
  );
  check(
    boxHidden && railScrolls && railBefore !== null && railAfter === railBefore,
    'and picking a channel hands the caret over without scrolling the rail',
    `${railBefore} -> ${railAfter}, rail ${railScrolls ? 'scrolls' : 'cannot scroll'}, box ${boxHidden ? 'out of view' : 'in view'}`
  );
  await evaluate(
    `(() => { const rail = document.querySelector('.rail'); if (rail) rail.scrollTop = ${railFound}; })()`
  );
  await painted();

  /*
   * And the option goes back off, which is also the assertion that it is an
   * option: the picker is drawn from it and goes with it, rather than being
   * chrome that happens to be there.
   */
  await evaluate(
    `(document.querySelector('.conversation-card .card-action[data-action="settings"]')?.click(), true)`
  );
  await shown('.card-settings');
  await evaluate(`
    (() => {
      const panel = document.querySelector('.card-settings');
      const box = panel?.querySelector('.card-settings-check[data-setting="talkChannels"]');
      box?.querySelector('input[type="checkbox"]')?.click();
      return true;
    })()
  `);
  await evaluate(
    `(document.querySelector('.conversation-card .card-action[data-action="settings"]')?.click(), true)`
  );
  check(await gone(TALK_PICKER), 'and turning the option off takes the picker with it');
  check(await gone('.card-settings'), 'and the panel is shut behind it again');

  /*
   * A link somebody gossiped, followable.
   *
   * Split into runs of text and anchors rather than set as HTML: this text is
   * written by other players on a MUD, and `dangerouslySetInnerHTML` over it is
   * exactly the hole its name warns about. And only `http`/`https` — every
   * other scheme a URL can carry is a thing to hand the operating system only
   * when the person who typed it is the person running the client.
   */
  {
    const links = await evaluate(`
      JSON.stringify(
        [...document.querySelectorAll('.conversation-log a')].map((a) => a.getAttribute('href'))
      )
    `);
    check(
      /example\.test\/newhaven/.test(links),
      'a web address in what somebody said is followable',
      links
    );
    check(!/file:/.test(links), 'and a scheme that is not the web is left as text', links);
  }

  const beforeSay = Buffer.concat(received).length;
  await evaluate(`
    (() => {
      const input = document.querySelector('.conversation-say input');
      if (!input) return false;
      input.focus();
      const set = Object.getOwnPropertyDescriptor(
        window.HTMLInputElement.prototype, 'value'
      ).set;
      set.call(input, 'gos hello there');
      input.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()
  `);
  await waitFor(async () => (await focusPath()) === 'say');
  check((await focusPath()) === 'say', 'typing in it takes the caret, as a typed surface must');

  await cdp('Input.dispatchKeyEvent', {
    type: 'rawKeyDown',
    key: 'Enter',
    code: 'Enter',
    windowsVirtualKeyCode: 13
  });
  await cdp('Input.dispatchKeyEvent', {
    type: 'keyUp',
    key: 'Enter',
    code: 'Enter',
    windowsVirtualKeyCode: 13
  });

  const onWire = await sentSince(beforeSay, (onWire) => onWire.includes('gos hello there'));
  check(
    onWire.includes('gos hello there'),
    'what was typed reached the server',
    JSON.stringify(onWire)
  );
  check(/gos hello there\r/.test(onWire), 'and was committed with a CR, like a typed line');
  check(
    (await evaluate(`document.querySelector('.conversation-say input').value`)) === '',
    'the box clears, ready for the next line'
  );
  /*
   * Enter deliberately does *not* hand the caret back: a conversation is more
   * than one line, and a reply box that ejects you after every send is one you
   * have to re-enter to answer.
   */
  check((await focusPath()) === 'say', 'and keeps the caret, because a conversation continues');

  // Escape is the way out, and it is the same key that leaves every other
  // surface. A held caret is a swallowed keystroke, and that can cost a
  // character.
  await cdp('Input.dispatchKeyEvent', {
    type: 'rawKeyDown',
    key: 'Escape',
    code: 'Escape',
    windowsVirtualKeyCode: 27
  });
  await cdp('Input.dispatchKeyEvent', {
    type: 'keyUp',
    key: 'Escape',
    code: 'Escape',
    windowsVirtualKeyCode: 27
  });
  await waitFor(async () => (await focusPath()) !== 'say');
  check((await focusPath()) !== 'say', 'Escape gives the keyboard back to the game');

  await capture('smoke-talk.png', 'the Talk card, with somewhere to reply from');

  /*
   * The realm answers what a shop stocks, and what a spell costs, without
   * spending a command on either. Both come out of the shipped realm file —
   * a shop is a property of a *room*, and the realm database records which shop
   * each room holds, which is why `list` never has to be typed.
   */
  {
    /*
     * The shop is **on the room**, not a question the window asks.
     *
     * `shopHere` was an IPC channel until 2026-09-02, and this check called it
     * directly. The whole point of the entity work is that a card no longer
     * can: the tracker attaches the realm's shop the moment the room resolves,
     * so what proves it now is walking into one and reading the pushed state —
     * which is a stronger check than the old one, because it exercises the
     * path the card actually uses rather than a channel only this file called.
     *
     * The room walked into is read out of the shipped realm below; these two
     * are the standing claims about the index itself.
     */

    /*
     * The shop is a *face of the Room card*, not a card of its own.
     *
     * It was a card, and it appeared and disappeared from the rail as the
     * character walked in and out of shops -- which is the churn a fixed card
     * exists to prevent, applied to the rail itself. So the assertion is that
     * standing in one grows a second face on the Room card, that the face is
     * named for what the realm says the place *is*, and that copying the card
     * while it is shown puts the stock on the clipboard rather than the room:
     * a card with faces must never copy one of them while displaying another.
     *
     * The room is read out of the shipped realm data rather than written down
     * here -- a name and an exit list typed into this file would be a second
     * copy of the world, going stale the first time `build:world` ran.
     */
    const shopRoom = await evaluate(`
      (async () => {
        const map = await window.mudengine.localMap('${SESSION}', 1, 2141, { window: { minX: -1, maxX: 1, minY: -1, maxY: 1 }, held: null });
        const cell = map.cells.find((entry) => entry.id === '1/2141');
        if (!cell) return null;
        return {
          name: cell.name,
          exits: cell.exits,
          place: cell.place ?? null,
          // cell.place is the map's own word for what the realm records here,
          // and it is what says a shop is worth walking into. The shop's name
          // and its stock now arrive on the room itself, and are read off the
          // pushed state once the character is standing in it.
          // (No backticks in here: this comment is inside a template literal.)
          shop: cell.place !== null && cell.place !== undefined
        };
      })()
    `);
    check(
      shopRoom !== null && shopRoom.shop && shopRoom.exits.length > 0,
      'the shipped realm has a shop room to stand in',
      JSON.stringify(shopRoom)
    );
    if (shopRoom?.shop) {
      const WORD = {
        n: 'north',
        s: 'south',
        e: 'east',
        w: 'west',
        ne: 'northeast',
        nw: 'northwest',
        se: 'southeast',
        sw: 'southwest',
        u: 'up',
        d: 'down'
      };
      /*
       * A room in the order the game sends one, and *whole*: name, description,
       * items, occupants, exits. Restoring it after this check means sending
       * all of it -- a block missing the item and occupant lines does not leave
       * the previous room's behind, it clears them, and every later assertion
       * about what is on the floor at Newhaven would fail on a room this check
       * walked out of.
       */
      const enter = (name, exits, extra = '') =>
        Buffer.from(
          `\x1b[1;36m${name}\x1b[0m\r\n` +
            '    A shopfront, with a counter.\r\n' +
            extra +
            `\x1b[0;32mObvious exits: ${exits.map((d) => WORD[d] ?? d).join(', ')}\x1b[0m\r\n` +
            '\x1b[1;32m[HP=98/MA=50]:\x1b[0m ',
          'latin1'
        );
      await hostSays(
        () => liveSockets[0]?.write(enter(shopRoom.name, shopRoom.exits)),
        shopRoom.name,
        {
          prompt: true
        }
      );

      /*
       * Named for the kind, which is what made `WorldShop.kind` a fact with a
       * consumer: it was computed by `shopKind()` and read by nothing. A temple
       * reads TEMPLE and a bank BANK rather than all six reading SHOP.
       */
      const kinds = ['temple', 'tavern', 'bank', 'trainer', 'inn'];
      const wanted = copy(
        `cards.room.faces.${kinds.includes(shopRoom.place) ? shopRoom.place : 'shop'}`
      );
      /*
       * Polled for the face, not read once. A finished prompt is framed the
       * moment it arrives (2026-09-11), so the flushed line `hostSays` waits
       * for lands in the same tick as the room's pushes, and the card draws
       * them on its next coalesced flush (`chromeFlushMs`). Read before that,
       * the crumbs were the previous room's; the face is the effect under
       * test and is what this waits for.
       */
      const facesNow = async () =>
        JSON.parse(
          await evaluate(`
            JSON.stringify(
              [...document.querySelectorAll('.room-card .crumb')].map((c) => c.innerText.trim())
            )
          `)
        );
      const faces = await readUntil(facesNow, (list) =>
        list.some((face) => face.toLowerCase() === wanted.toLowerCase())
      );
      /*
       * **The shop arrived with the room.**
       *
       * This is the assertion the four deleted IPC channels were replaced by:
       * standing in a shop, the pushed `CharacterState` already carries the
       * realm's whole shop — its name and every line of its stock — because
       * `RoomTracker.attachRealm` joined it the moment the room resolved.
       * Nothing was asked for, and the card that draws it makes no round trip.
       */
      const roomShop = await evaluate(`
        (async () => {
          const here = await window.mudengine.getCharacter('${SESSION}');
          const shop = here?.room?.shop ?? null;
          return shop === null
            ? null
            : { name: shop.name ?? null, lines: shop.items?.length ?? 0,
                firstItem: shop.items?.[0]?.name ?? null,
                allNamed: (shop.items ?? []).every((i) => typeof i.name === 'string' && i.name) };
        })()
      `);
      check(
        roomShop !== null && roomShop.lines > 0,
        'the room the character is standing in carries the realm’s shop, with no command sent',
        JSON.stringify(roomShop)
      );
      check(
        roomShop?.allNamed === true,
        'and every line of its stock is named rather than numbered',
        JSON.stringify(roomShop)
      );
      check(
        faces.some((face) => face.toLowerCase() === wanted.toLowerCase()),
        `standing in a shop grows a ${wanted} face on the Room card`,
        JSON.stringify({ faces, place: shopRoom.place })
      );
      check(
        isCopy(faces[0], 'cards.room.title'),
        'and the Room face stays first, wearing the card’s own title',
        JSON.stringify(faces)
      );
      check(
        !(await evaluate(`!!document.querySelector('.shop-card')`)),
        'without a Shop card appearing beside it on the rail'
      );

      // Switch to the shop face and copy: the clipboard must follow the eye.
      await evaluate(`
        (() => {
          const face = document.querySelector('.room-card .crumb[data-tab="shop"]');
          if (face) face.click();
          return !!face;
        })()
      `);
      // The face *on screen* is what Copy copies, so the crumb going active is
      // the control for the clipboard reading below.
      await waitFor(async () =>
        evaluate(`
          document.querySelector('.room-card .crumb[data-tab="shop"]')?.dataset.active === 'true'
        `)
      );
      await evaluate(`
        (() => {
          const copy = document.querySelector('.room-card .card-side button[data-action="copy"]');
          if (copy) copy.click();
          return !!copy;
        })()
      `);
      const clip = await readUntil(
        () => evaluate(`window.mudengine.pasteText()`),
        (clip) =>
          typeof clip === 'string' &&
          roomShop?.firstItem != null &&
          clip.includes(roomShop.firstItem)
      );
      check(
        typeof clip === 'string' &&
          roomShop?.firstItem != null &&
          clip.includes(roomShop.firstItem),
        'and copying it takes the stock rather than the room it is in',
        JSON.stringify({ clip: String(clip).slice(0, 120), wanted: roomShop?.firstItem })
      );

      /*
       * The words a room answers, from the realm's own script table
       * (`Rooms.CMD` -> `TBInfo.Action`, see `src/main/world/roomScript.ts`).
       *
       * 1,077 rooms of the shipped realm carry one and some of the phrases move
       * you somewhere **no exit records** — which is the whole reason they are
       * drawn. Read out of the realm data rather than typed here, like the shop
       * room above: a phrase written into this file would be a second copy of
       * the world, stale the first time `build:world` ran.
       */
      const scripted = await evaluate(`
        (async () => {
          const map = await window.mudengine.localMap('${SESSION}', 3, 613, { window: { minX: -1, maxX: 1, minY: -1, maxY: 1 }, held: null });
          const cell = map.cells.find((entry) => entry.id === '3/613');
          if (!cell) return null;
          /*
           * The name has to be *unique in the realm*, or the client cannot
           * resolve the room a bare block names and the face never appears —
           * which is what the first attempt at this check hit: 31 rooms are
           * called Mossy Tunnel. The room arrives here with no move behind it,
           * so a unique name is the only signal the resolver has.
           */
          // Rooms of that name only: the search also answers MegaMUD's names (todo 144),
          // and 'Wastelands Vortex (Pillaged Museum)' is another room.
          const found = await window.mudengine.searchRooms('${SESSION}', cell.name);
          const same = found.filter((room) => room.name === cell.name);
          if (same.length !== 1) return { ambiguous: same.length, name: cell.name };
          // The realm's own script, off the room record. answersHere was an
          // IPC channel until 2026-09-02 and is now a field on the room the
          // tracker publishes. This is the *fixture*: what the face must show
          // is read back off the pushed state once the character is in it.
          // (No backticks in here: this comment is inside a template literal.)
          const answers = same[0]?.commands ?? [];
          if (answers.length === 0) return { name: cell.name, exits: cell.exits, say: null };
          return { name: cell.name, exits: cell.exits, say: answers[0].say[0], to: answers[0].to };
        })()
      `);
      check(
        scripted !== null && !!scripted.say && !!scripted.to,
        'the shipped realm has a room that answers a typed word',
        JSON.stringify(scripted)
      );
      if (scripted?.say) {
        await hostSays(
          () => liveSockets[0]?.write(enter(scripted.name, scripted.exits)),
          scripted.name,
          { prompt: true }
        );
        /*
         * And it arrived with the room, like the shop: the words a room
         * answers are on the pushed state rather than a question the card asks.
         */
        const onState = await evaluate(`
          (async () => {
            const here = await window.mudengine.getCharacter('${SESSION}');
            return (here?.room?.commands ?? []).length;
          })()
        `);
        check(
          typeof onState === 'number' && onState > 0,
          'and the room the character stands in carries them, with nothing asked for',
          String(onState)
        );
        /*
         * **On the face that is already on screen** (todo 11). A phrase behind
         * a crumb is a command nobody can find, and the room this was reported
         * from prints `Obvious exits: None` with one way out — `touch gem` —
         * so the card drew a dead end. Asserted before the crumb is clicked,
         * which is the whole point of it.
         */
        const onRoomFace = await readUntil(
          () =>
            evaluate(`
              (() => {
                // The face on screen is whichever crumb was last pressed -- the
                // shop's, a few checks above -- so the room's own face is asked
                // for first. That it has to be is the point: this row is on the
                // face somebody is looking at, not behind a crumb.
                const room = document.querySelector('.room-card .crumb[data-tab="room"]');
                if (room && room.getAttribute('aria-selected') !== 'true') room.click();
                const row = document.querySelector('.room-card .room-answers');
                if (!row) return '';
                const press = row.querySelector('button');
                return press ? press.innerText.trim() : 'no button';
              })()
            `),
          (found) => found.length > 0
        );
        check(
          onRoomFace === scripted.say,
          'and the phrase is a control on the room face itself, not only behind a crumb',
          JSON.stringify({ onRoomFace, want: scripted.say })
        );
        // Polled for the face, for the reason the shop face above is.
        const answerFace = await readUntil(
          () =>
            evaluate(`
              (() => {
                const face = document.querySelector('.room-card .crumb[data-tab="answers"]');
                if (!face) return null;
                face.click();
                return true;
              })()
            `),
          (found) => found === true
        );
        check(answerFace === true, 'and standing in it grows an Answers face on the Room card');
        const said = await readUntil(
          () =>
            evaluate(
              `document.querySelector('.room-card .answers')?.innerText?.replace(/\\s+/g, ' ') ?? ''`
            ),
          (said) => said.includes(scripted.say) && said.includes(scripted.to)
        );
        check(
          said.includes(scripted.say) && said.includes(scripted.to),
          'stating the phrase and where it leads',
          JSON.stringify({ said: said.slice(0, 160), want: scripted })
        );
        await capture('smoke-room-answers.png', 'the words a room answers');

        /*
         * **A teleport is a vortex on the Map card, and a press plans the way
         * to where it lands** (todo 147; user, 2026-10-15: you can't look
         * through a portal). The landing room is read off the realm data the
         * card draws from, like the phrase above. The vortex appearing is the
         * positive control for the press.
         */
        const portal = await evaluate(`
          (async () => {
            const map = await window.mudengine.localMap('${SESSION}', 3, 613, { window: { minX: -1, maxX: 1, minY: -1, maxY: 1 }, held: null });
            const cell = map.cells.find((entry) => entry.id === '3/613');
            const way = (cell?.away ?? []).find((entry) => entry.kind === 'teleport');
            return way === undefined ? null : { to: way.to, name: way.name };
          })()
        `);
        check(
          portal !== null && !!portal.name,
          'the room that answers a word has a teleport the map can draw',
          JSON.stringify(portal)
        );
        if (portal?.name) {
          const vortex = '.map-card .map-away[data-kind="teleport"][data-room="3/613"]';
          const drawn = await readUntil(
            () =>
              evaluate(`
                (() => {
                  const ways = document.querySelectorAll(${JSON.stringify(vortex)});
                  return { vortices: ways.length };
                })()
              `),
            (state) => state.vortices > 0,
            200
          );
          check(
            drawn?.vortices > 0,
            'standing in it, the Map card draws the teleport as a vortex beside the room',
            JSON.stringify(drawn)
          );
          // The key is a chip over the picture's corner (the shipped layout,
          // 2026-10-21); pressed, it lists every mark in a popup, and pressed
          // again it closes, so the vortex pressed below is not under it.
          const keyed = await readUntil(
            () =>
              evaluate(`
                (() => {
                  const chip = document.querySelector('.map-card .map-legend .map-key');
                  if (chip && !document.querySelector('.map-key-panel')) chip.click();
                  return {
                    chip: !!chip,
                    keyed: !!document.querySelector('.map-key-panel [data-kind="teleport"]')
                  };
                })()
              `),
            (state) => state.keyed,
            40
          );
          check(keyed?.keyed === true, 'and the legend keys the vortex', JSON.stringify(keyed));
          await evaluate(`document.querySelector('.map-card .map-legend .map-key')?.click()`);
          const closed = await readUntil(
            () => evaluate(`!document.querySelector('.map-key-panel')`),
            (gone) => gone === true,
            40
          );
          check(closed === true, 'and pressing the chip again closes the key');
          // No panel before the press, so the head polled below is the press's.
          const noPanel = !(await evaluate(`!!document.querySelector('.route-panel')`));
          check(noPanel, 'with no route panel open before the press');
          if (drawn?.vortices > 0 && noPanel) {
            await evaluate(`
              (() => {
                const way = document.querySelector(${JSON.stringify(vortex)});
                way.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
                return true;
              })()
            `);
            const head = await readUntil(
              () =>
                evaluate(
                  `document.querySelector('.route-panel .route-head strong')?.innerText.trim() ?? null`
                ),
              (text) => typeof text === 'string' && text.includes(portal.name),
              200
            );
            check(
              typeof head === 'string' && head.includes(portal.name),
              'and pressing it opens the route panel on the room it lands in',
              JSON.stringify({ head, want: portal })
            );
            check(await closeRoutePanel(), 'and the route panel closes again');
          }
        }
      }

      /*
       * And the words the things *standing* in the room answer (todo 01).
       *
       * **The rank is what makes this one chip rather than a menu.** This
       * host's own `abil` answer states `GoodQuest(126) 4`, and the realm's
       * GoodQuest is eleven steps asked of six different people — so the
       * client must offer the word rank four opens and none of the three
       * behind it. The rank comes from the fixture above, the words come out
       * of the realm's own book, and neither is typed into this check.
       *
       * That is the whole of *if and only if the requirements are met*: a
       * client that drew every word a monster answers would put three dead
       * asks in front of the player, and one that gated on a listing it had
       * not read would draw nothing at all.
       */
      const askable = await evaluate(`
        (async () => {
          const book = await window.mudengine.questBook('${SESSION}');
          const quest = book.find((entry) => entry.id === 126);
          if (!quest) return null;
          const asked = (step) => step.who && step.say && step.say.length > 0;
          const open = quest.steps.find((step) => step.from === 4 && asked(step));
          if (!open) return null;
          // The ranks already behind this character, which must not be offered.
          const behind = quest.steps
            .filter((step) => asked(step) && step.to !== undefined && step.to <= 4)
            .map((step) => step.say[0]);
          return { who: open.who, say: open.say[0], behind };
        })()
      `);
      check(
        askable !== null && !!askable.who && !!askable.say && askable.behind.length > 0,
        'the shipped realm has a monster that answers a word, with earlier ranks behind it',
        JSON.stringify(askable)
      );
      if (askable) {
        await hostSays(
          () =>
            liveSockets[0]?.write(
              enter(
                'Newhaven, Village Entrance',
                ['n', 's'],
                // Magenta, which is what `room-also-here` expects: the rule
                // states `expectColour: [35]`, and an uncoloured line is not
                // the sentence the server sends.
                `\x1b[0;35mAlso here: ${askable.who}.\x1b[0m\r\n`
              )
            ),
          new RegExp(`Also here: ${escapeRegExp(askable.who)}`),
          { prompt: true }
        );
        /*
         * Polled, and on the room face, for the reasons the row above is. The
         * chip carries the realm's own verb and argument order, which is what
         * goes in the console: `ask <who> <word>`.
         */
        const offered = await readUntil(
          () =>
            evaluate(`
              (() => {
                const room = document.querySelector('.room-card .crumb[data-tab="room"]');
                if (room && room.getAttribute('aria-selected') !== 'true') room.click();
                const row = document.querySelector('.room-card .room-asks');
                if (!row) return '';
                return [...row.querySelectorAll('button')].map((b) => b.innerText.trim()).join(' | ');
              })()
            `),
          (found) => found.length > 0
        );
        check(
          offered === askLine(askable.who, askable.say),
          'and a monster standing in the room offers what it can be asked, as a control',
          JSON.stringify({ offered, want: askLine(askable.who, askable.say) })
        );
        check(
          askable.behind.every((word) => !offered.includes(word)),
          'and only the word this rank is for, not the ones already behind it',
          JSON.stringify({ offered, behind: askable.behind })
        );
        await capture('smoke-room-asks.png', 'what the things standing here answer');
      }

      /*
       * Put the character back where every later check expects it -- the whole
       * room, not only its name. The first attempt sent name and exits alone,
       * which restored the heading and left the floor and the occupants empty,
       * and three unrelated checks failed several thousand lines later.
       */
      await hostSays(
        () =>
          liveSockets[0]?.write(
            enter(
              'Newhaven, Village Entrance',
              ['n', 's'],
              '\x1b[0;36mYou notice newbie manual, grey robes here.\x1b[0m\r\n' +
                '\x1b[0;35mAlso here: Nathaniel.\x1b[0m\r\n'
            )
          ),
        /Also here: Nathaniel/,
        { prompt: true }
      );
      /*
       * The walk out of the room let go of the fight fought in it: a monster
       * that did not follow is left behind, and the orc rogue listed here
       * again starts from its own health (todo 20261018-1314-02). So the fight
       * the Combat card checks read is started again in the room it is back in.
       */
      await hostSays(() => liveSockets[0]?.write(fightVolley()), /The giant rat bites you/);
    }

    const looked = await evaluate(`window.mudengine.lookup('${SESSION}', 'heal')`);
    check(
      Array.isArray(looked?.spells) &&
        looked.spells.length > 0 &&
        looked.spells.every((spell) => spell.name),
      'and the reference lookup answers out of the same file',
      JSON.stringify(looked?.spells?.slice(0, 3).map((spell) => spell.name))
    );
  }

  // Reference ships put away with festus's layout, so it is asked for here.
  check(
    await openCard('reference', 'cards.reference.title'),
    'the palette offers the Reference card'
  );
  check(await evaluate(`!!document.querySelector('.reference-card')`), 'and puts it on the rail');
  await evaluate(`
    (() => {
      const field = document.querySelector('.reference-card input');
      if (!field) return false;
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
      setter.call(field, 'heal');
      field.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()
  `);
  await waitFor(
    async () =>
      await evaluate(`document.querySelectorAll('.reference-card .reference li').length > 0`)
  );
  check(
    await evaluate(`document.querySelectorAll('.reference-card .reference li').length > 0`),
    'and narrows to what was typed',
    await evaluate(`document.querySelector('.reference-card')?.innerText?.slice(0, 120) ?? ''`)
  );
  // Choosing a match shows the realm's whole answer, not another list.
  await evaluate(`
    (() => {
      const row = document.querySelector('.reference-card .reference li');
      if (row) row.click();
      return true;
    })()
  `);
  await waitFor(
    async () => await evaluate(`!!document.querySelector('.reference-card .reference-detail')`)
  );
  check(
    await evaluate(`!!document.querySelector('.reference-card .reference-detail')`),
    'and choosing a match shows the detail',
    await evaluate(
      `document.querySelector('.reference-card .reference-detail')?.innerText?.slice(0, 120) ?? ''`
    )
  );
  /*
   * What an item *does* — realm format 12, `Items.Abil-n` / `AbilVal-n`.
   *
   * The realm's whole effect system, unread by this client until 2026-08-31.
   * `chainmail hauberk` states `Stealth -5, Dodge -6` in the shipped realm,
   * which is the sentence that decides whether a thief wears it — and it is
   * a *negative* on purpose: a check against a `+` bonus would pass while the
   * sign was being thrown away.
   */
  const detail = async (typed) => {
    await evaluate(`
      (() => {
        const field = document.querySelector('.reference-card input');
        if (!field) return false;
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
        setter.call(field, ${JSON.stringify(typed)});
        field.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
      })()
    `);
    /*
     * The row this query produced, and then the answer to *that* row — both
     * named, because the list and the detail from the query before are still on
     * screen and satisfy *a row is there* and *an answer is there* perfectly.
     * Five of these run in a row, and four of them read the one before.
     */
    const names = new RegExp(escapeRegExp(typed), 'i');
    await readUntil(
      () => evaluate(`document.querySelector('.reference-card .reference li')?.innerText ?? ''`),
      (row) => names.test(row)
    );
    await evaluate(`
      (() => {
        const row = document.querySelector('.reference-card .reference li');
        if (row) row.click();
        return true;
      })()
    `);
    await readUntil(
      () =>
        evaluate(`document.querySelector('.reference-card .reference-detail')?.innerText ?? ''`),
      (detail) => names.test(detail)
    );
    return await evaluate(
      `document.querySelector('.reference-card .reference-detail')?.innerText?.replace(/\\s+/g, ' ') ?? ''`
    );
  };

  /** Turns the item detail inside `scope` to one of its faces, and returns its text. */
  const itemFace = async (scope, which) => {
    await shown(`${scope} .item-faces [data-tab="${which}"]`);
    await evaluate(`document.querySelector('${scope} .item-faces [data-tab="${which}"]').click()`);
    await shown(`${scope} .readout[data-face="${which}"]`);
    return await evaluate(
      `document.querySelector('${scope} .reference-detail')?.innerText?.replace(/\\s+/g, ' ') ?? ''`
    );
  };

  /*
   * An item for a slot something is worn in, set beside what is worn there
   * (user, 2026-11-27): the padded vest the pack lists on the torso gets a card
   * of its own with every stat against the chainmail hauberk, Stealth
   * included, which the hauberk carries as an effect rather than a column.
   */
  {
    await detail('chainmail hauberk');
    await waitFor(
      async () =>
        await evaluate(
          `!!document.querySelector('.reference-card .reference-beside .beside-card table')`
        )
    );
    const worn = await evaluate(`
      (() => {
        const card = document.querySelector('.reference-card .reference-beside .beside-card');
        if (!card) return null;
        return {
          head: card.querySelector('h3')?.innerText.trim() ?? '',
          text: card.innerText.replace(/\\s+/g, ' ')
        };
      })()
    `);
    check(
      worn?.head === 'padded vest',
      'an item for a worn slot opens a card for the piece worn there',
      JSON.stringify(worn)
    );
    check(
      copyRx('cards.slotPeek.columnAc').test(worn?.text ?? '') && /stealth/i.test(worn?.text ?? ''),
      'and the card sets every stat beside the item, effects as well as armour',
      worn?.text?.slice(0, 200) ?? ''
    );
    await evaluate(
      `document.querySelector('.reference-card .reference-beside')?.scrollIntoView({ block: 'end' })`
    );
    await capture('smoke-beside-card.png', 'the worn piece beside an item on the Reference card');

    // And from the palette, the slide-out: the same piece, as a card beside it.
    await evaluate(`(document.querySelector('.status-rail .kbd-hint').click(), true)`);
    await paletteReady();
    await evaluate(`
      (() => {
        const el = document.querySelector('.palette input');
        if (!el) return false;
        const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set;
        set.call(el, 'chainmail hauberk');
        el.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
      })()
    `);
    await waitFor(async () =>
      evaluate(`document.querySelector('.palette li[data-command="lookup:item:0"]') !== null`)
    );
    await evaluate(
      `(document.querySelector('.palette li[data-command="lookup:item:0"]')?.click(), true)`
    );
    await waitFor(
      async () =>
        await evaluate(
          `!!document.querySelector('.reference-beside:not(.inline) .beside-card table')`
        )
    );
    const placed = await evaluate(`
      (() => {
        const panel = document.querySelector('.reference-popover')?.getBoundingClientRect();
        const beside = document.querySelector('.reference-beside:not(.inline)')?.getBoundingClientRect();
        if (!panel || !beside) return null;
        return { panel: [panel.left, panel.right], beside: [beside.left, beside.right] };
      })()
    `);
    check(
      placed !== null &&
        (placed.beside[0] >= placed.panel[1] || placed.beside[1] <= placed.panel[0]),
      'the slide-out draws the worn piece as a card beside itself',
      JSON.stringify(placed)
    );
    await capture('smoke-beside-panel.png', 'the worn-piece card beside the slide-out');
    for (const type of ['keyDown', 'keyUp']) {
      await cdp('Input.dispatchKeyEvent', {
        type,
        key: 'Escape',
        code: 'Escape',
        windowsVirtualKeyCode: 27
      });
    }
    await gone('.reference-popover');
  }

  /*
   * A shop that sells an item is a **place**, not a word (todo 02).
   *
   * `Sold by: General Store, Newhaven General Store, …` was the client printing
   * an entity as its string representation: the realm knows which room each of
   * those is in, and the only thing anybody wants to do with the answer is go
   * there. Driven end to end here because the join runs in main, crosses on the
   * lookup, and only pays off if the click actually opens the route panel —
   * three seams a unit test covers one of.
   *
   * `torch` is the reported case and the shipped realm places all six of its
   * shops in exactly one room each.
   */
  {
    await detail('torch');
    check(
      await evaluate(`!!document.querySelector('.reference-card .item-strip .chip')`),
      'an item leads with a strip of facts'
    );
    const torch = await itemFace('.reference-card', 'get');
    check(
      copyRx('cards.reference.item.soldByLabel').test(torch),
      'and its Get face names the shops that sell it',
      torch.slice(0, 200)
    );

    const shops = await evaluate(`
      (() => {
        const labels = [...document.querySelectorAll('.reference-card .reference-detail dt')];
        const label = labels.find((dt) => ${copyRx('cards.reference.item.soldByLabel')}.test(dt.innerText));
        const row = label && label.nextElementSibling;
        if (!row) return -1;
        return row.querySelectorAll('button.lookup').length;
      })()
    `);
    check(shops > 0, 'and every shop it can place is a control, not a word', String(shops));

    const opened = await evaluate(`
      (() => {
        const labels = [...document.querySelectorAll('.reference-card .reference-detail dt')];
        const label = labels.find((dt) => ${copyRx('cards.reference.item.soldByLabel')}.test(dt.innerText));
        const button = label && label.nextElementSibling &&
          label.nextElementSibling.querySelector('button.lookup');
        if (!button) return false;
        button.click();
        return true;
      })()
    `);
    check(opened, 'and it can be pressed');
    await waitFor(async () => await evaluate(`!!document.querySelector('.route-panel')`));
    check(
      await evaluate(`!!document.querySelector('.route-panel')`),
      'and pressing one opens the routing dialog on that room, where the walk is chosen'
    );
    /*
     * The head is *resolved*, which is the half a bare pair loses: the panel
     * states the realm's facts about the destination, and a shop that opened it
     * with a blank head would look like the realm had never heard of the place.
     */
    check(
      ((await evaluate(`document.querySelector('.route-panel')?.innerText ?? ''`)) || '').trim()
        .length > 0,
      'with the destination named rather than a blank head'
    );
    // Put it away: everything after this reads the card behind it.
    await cdp('Input.dispatchKeyEvent', {
      type: 'keyDown',
      key: 'Escape',
      code: 'Escape',
      windowsVirtualKeyCode: 27
    });
    await cdp('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key: 'Escape',
      code: 'Escape',
      windowsVirtualKeyCode: 27
    });
    await waitFor(async () => !(await evaluate(`!!document.querySelector('.route-panel')`)));
    check(
      !(await evaluate(`!!document.querySelector('.route-panel')`)),
      'and Escape puts the routing dialog away again'
    );
  }

  const hauberk = await detail('chainmail hauberk');
  check(
    copyRx('cards.reference.item.effectsLabel').test(hauberk) &&
      /Stealth/.test(hauberk) &&
      /-5/.test(hauberk),
    'an item states what it does, sign and all',
    hauberk.slice(0, 160)
  );

  /*
   * And what a monster takes and is worth. `giant rat` in the shipped realm is
   * `ac=5 dr=5 mr=30 xp=5 rgn=1 fol=100` — the last of which is the one with a
   * safety consequence, because an automatic retreat cannot escape something that
   * always follows.
   */
  const rat = await detail('giant rat');
  check(
    copyRx('cards.reference.mob.defenceLabel').test(rat) &&
      copyRx('cards.reference.mob.followsLabel').test(rat) &&
      /100%/.test(rat),
    'a monster states its defence and whether it follows you out',
    rat.slice(0, 220)
  );
  check(
    // Both are tiles since 2026-12-01; the experience tile wears the race card's label.
    copyRx('cards.reference.mob.regenLabel').test(rat) &&
      copyRx('cards.reference.race.expLabel').test(rat),
    'and its regeneration and experience value',
    rat.slice(0, 220)
  );

  /*
   * And **where to find one**, which is the same join as the shop's, made from
   * the monster's side and driven end to end for the same reason: it is built
   * in main, crosses on the lookup, and only pays off if the click opens the
   * route panel.
   *
   * `wounded messenger` is the reported case — `Rooms.NPC` on 1/527, Temple
   * Healer, the row MMUD Explorer prints under *Spawns via* — and the realm
   * places it in exactly one room, which is what makes the name a control
   * rather than a disclosure.
   */
  {
    const messenger = await detail('wounded messenger');
    check(
      copyRx('cards.reference.mob.livesLabel').test(messenger) && /Temple Healer/.test(messenger),
      'a monster names the room the realm puts it in',
      messenger.slice(0, 260)
    );

    const opened = await evaluate(`
      (() => {
        const labels = [...document.querySelectorAll('.reference-card .reference-detail dt')];
        const label = labels.find((dt) => ${copyRx('cards.reference.mob.livesLabel')}.test(dt.innerText));
        const button = label && label.nextElementSibling &&
          label.nextElementSibling.querySelector('button.lookup');
        if (!button) return false;
        button.click();
        return true;
      })()
    `);
    check(opened, 'and the room is a control, not a word');
    const panel = await readUntil(
      () => evaluate(`document.querySelector('.route-panel')?.innerText ?? ''`),
      (panel) => /Temple Healer/.test(panel)
    );
    check(
      /Temple Healer/.test(panel),
      'and pressing it opens the routing dialog on that room, where the walk is chosen',
      panel.slice(0, 200)
    );
    await cdp('Input.dispatchKeyEvent', {
      type: 'keyDown',
      key: 'Escape',
      code: 'Escape',
      windowsVirtualKeyCode: 27
    });
    await cdp('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key: 'Escape',
      code: 'Escape',
      windowsVirtualKeyCode: 27
    });
    await gone('.reference-popover');
  }

  /*
   * A monster the realm scatters is a **choice**, never a button that walks to
   * whichever of 168 rooms the file listed first. The name opens into the
   * addresses under it, and a positive control counts them: a group that failed
   * to open would satisfy "no button that guesses" perfectly.
   */
  {
    const scattered = await detail('giant rat');
    check(
      copyRx('cards.reference.mob.spawnsLabel').test(scattered),
      'a monster the realm scatters names the places it spawns in',
      scattered.slice(0, 260)
    );
    const before = await evaluate(
      `document.querySelectorAll('.reference-card .spawn-rooms button.lookup').length`
    );
    check(before === 0, 'with its rooms folded away until asked for', String(before));
    const opened = await evaluate(`
      (() => {
        const labels = [...document.querySelectorAll('.reference-card .reference-detail dt')];
        const label = labels.find((dt) => ${copyRx('cards.reference.mob.spawnsLabel')}.test(dt.innerText));
        const button = label && label.nextElementSibling &&
          label.nextElementSibling.querySelector('button.lookup[aria-expanded]');
        if (!button) return false;
        button.click();
        return true;
      })()
    `);
    check(opened, 'and a group of several rooms opens rather than walking to one of them');
    const after = await readUntil(
      () =>
        evaluate(`document.querySelectorAll('.reference-card .spawn-rooms button.lookup').length`),
      (after) => after > 0
    );
    check(after > 0, 'and each room under it is its own control', String(after));
  }

  await capture('smoke-reference-detail.png', 'the realm’s whole answer about a monster');

  // Put it away again: a check that leaves a card on the rail changes what
  // every later assertion about the rail sees.
  await evaluate(`
    (() => {
      const close = document.querySelector('.reference-card .card-close');
      if (close) close.click();
      return true;
    })()
  `);
  // The reference card going is the effect to wait on. `openCard` is an
  // *action* and must never be a probe: called twice, the second call finds the
  // card already open and answers no.
  await gone('.reference-card');

  check(await openCard('inventory', 'cards.inventory.title'), 'Inventory is offered too');
  check(
    await evaluate(`!!document.querySelector('.inventory-card')`),
    'and appears when asked for'
  );

  /*
   * What is carried stays true between `i` commands, from what the server
   * volunteers — the same reasoning as the realm roster and the room's
   * occupants, and free for the same reason.
   */
  check(
    /healing potion/i.test(
      await evaluate(`document.querySelector('.inventory-card')?.innerText ?? ''`)
    ),
    'and something picked up since the last listing is in it',
    await evaluate(`document.querySelector('.inventory-card')?.innerText?.slice(0, 200) ?? ''`)
  );

  /*
   * The coins are counted per denomination, not collapsed into one number.
   *
   * They were matched by the tracker's own regex and then dropped, on the
   * reasoning that the listing's `Wealth:` line already said it — one number
   * where the listing gives five. The total stays beside them, because it is
   * the *server's* arithmetic: `Wealth:` is a normalised total in copper, which
   * this fixture's 2 199 807 is exactly.
   */
  {
    const purse = await evaluate(
      `document.querySelector('.inventory-card .purse')?.innerText.replace(/\\s+/g, ' ') ?? ''`
    );
    check(/\b2\b/.test(purse) && /\b353\b/.test(purse), 'the purse counts each coin', purse);
    check(/2,199,807/.test(purse), 'and says what the realm makes of them, separated', purse);
    /*
     * One tier for the whole row: `48 plat, 18 g` is two vocabularies, and the
     * row is one sentence. Which tier is *measured* — no pixel constant may
     * exist in this path — so the assertion is that whichever was picked was
     * picked for every denomination at once.
     */
    const names = purse.match(/\d+ ([a-z]+)/g)?.map((part) => part.split(' ')[1]) ?? [];
    const tiers = new Set(
      names.map((name) =>
        name.length === 1
          ? 'short'
          : ['runic', 'platinum', 'gold', 'silver', 'copper'].includes(name)
            ? 'full'
            : 'medium'
      )
    );
    check(
      names.length >= 4 && tiers.size === 1,
      'in one vocabulary, at whichever length fits',
      JSON.stringify({ names, tiers: [...tiers] })
    );
    // Zero is never drawn: the fixture has all five, so nothing here should be
    // a `0`, and a denomination the listing did not name would not appear.
    check(!/\b0 /.test(purse), 'and never draws a denomination it has none of', purse);
    // Printed rather than screenshotted: the card is one row on a scrolling
    // rail, and a shot named for it caught whatever the rail was showing.
    log(`purse: ${purse}`);
  }

  /*
   * The server wrapped that listing mid-item, which is what it does to any
   * inventory long enough. Everything after the fold used to be dropped in
   * silence, and the card showed a character wearing half its kit.
   */
  {
    const carried = await evaluate(`document.querySelector('.inventory-card')?.innerText ?? ''`);
    const missing = ['padded helm', 'padded gloves', 'padded pants', 'quarterstaff'].filter(
      (item) => !carried.includes(item)
    );
    check(missing.length === 0, 'a wrapped inventory is read whole', missing.join(', '));
    /*
     * The fold ate a space: gluing the halves without one produces an item
     * nobody carries, and `padded gloves(Hands)` is exactly what that looks
     * like. The name and the slot are separate elements on the card, so this
     * asserts the pair rather than one string — the fold is proven by `Hands`
     * having landed against the gloves at all.
     */
    const gloves = await evaluate(`
      (() => {
        const row = [...document.querySelectorAll('.carried tbody tr')].find(
          (li) => li.querySelector('.what')?.innerText.trim() === 'padded gloves'
        );
        if (!row) return 'no such row';
        return \`\${row.dataset.equipped}|\${row.querySelector('.slot')?.innerText.trim() ?? ''}\`;
      })()
    `);
    check(
      gloves === 'true|Hands',
      'and the item the fold ran through is one item, worn where the listing said',
      gloves
    );
  }

  /*
   * A name clicked on a card opens the realm's answer *beside* the name, not
   * on the rail: a slide-out that is read and put away. The quarterstaff is
   * a weapon, so the detail leads with a weapon's own numbers — that is what
   * "each kind of item gets its own card" means in practice.
   */
  {
    const opened = await evaluate(`
      (() => {
        const row = [...document.querySelectorAll('.carried tbody tr')].find(
          (li) => li.querySelector('.what')?.innerText.trim() === 'quarterstaff'
        );
        const name = row?.querySelector('button.lookup');
        if (!name) return false;
        name.click();
        return true;
      })()
    `);
    check(opened, 'a carried item is a name that can be clicked');
    await shown('.reference-popover');
    // The whole panel, not only its detail: the name and the realm's word for
    // what kind of thing it is are the panel's *heading* now, beside the pin
    // and the close glyph, so the detail alone no longer says `weapon`.
    const detail = await evaluate(`document.querySelector('.reference-popover')?.innerText ?? ''`);
    check(
      detail.length > 0,
      'and clicking it opens the answer beside the name',
      detail.slice(0, 80)
    );
    check(
      copyRx('cards.reference.item.weapon.damageLabel').test(detail) && /weapon/i.test(detail),
      'which leads with what a weapon is: its damage',
      detail.slice(0, 120)
    );
    check(
      await evaluate(`!!document.querySelector('.reference-popover .reference-detail')`),
      'drawn by the same component the Reference card uses'
    );
    /*
     * The weapon hand holds nothing the pack names, so the card beside the
     * panel says so.
     */
    await waitFor(
      async () => await evaluate(`!!document.querySelector('.reference-beside:not(.inline)')`)
    );
    const besidePanel = await evaluate(`
      (() => {
        const panel = document.querySelector('.reference-popover')?.getBoundingClientRect();
        const beside = document.querySelector('.reference-beside:not(.inline)')?.getBoundingClientRect();
        if (!panel || !beside) return null;
        return { panel: [panel.left, panel.right], beside: [beside.left, beside.right], inline: !!document.querySelector('.reference-popover .reference-beside') };
      })()
    `);
    check(
      besidePanel !== null &&
        !besidePanel.inline &&
        (besidePanel.beside[0] >= besidePanel.panel[1] ||
          besidePanel.beside[1] <= besidePanel.panel[0]),
      'with nothing in the weapon hand, the card beside the slide-out says so',
      JSON.stringify(besidePanel)
    );
    /*
     * A panel that grows after it was placed stays inside the window (user,
     * 2026-12-02): a picture or a late row made an item's panel taller and
     * its foot went under the window's edge. A filler stands in for the
     * growth, tall enough that the panel only fits once it has moved up.
     */
    const grew = await evaluate(`
      (() => {
        const panel = document.querySelector('.reference-popover');
        if (!panel) return null;
        const before = panel.offsetHeight;
        const filler = document.createElement('div');
        filler.setAttribute('data-smoke-filler', '');
        filler.style.flex = '0 0 auto';
        filler.style.height = Math.max(0, window.innerHeight - 40 - before) + 'px';
        panel.style.maxHeight = 'none';
        panel.append(filler);
        const top = panel.getBoundingClientRect().top;
        const after = panel.offsetHeight;
        // Whether the foot went past the window, which is what the panel must undo.
        return { before, after, top, past: top + after > window.innerHeight };
      })()
    `);
    const inside = await waitFor(async () =>
      evaluate(`
        (() => {
          const box = document.querySelector('.reference-popover')?.getBoundingClientRect();
          return !!box && box.top >= 0 && box.bottom <= window.innerHeight;
        })()
      `)
    );
    check(
      grew !== null && grew.after > grew.before && grew.past && inside,
      'a slide-out that grows after it opened moves to stay inside the window',
      JSON.stringify(grew)
    );
    await evaluate(`
      (() => {
        const panel = document.querySelector('.reference-popover');
        panel?.querySelector('[data-smoke-filler]')?.remove();
        if (panel) panel.style.maxHeight = '';
        return true;
      })()
    `);
    /*
     * The panel's three switches (user, 2026-11-09): Auto-collect and Auto-buy
     * together draw the figures and the shop, each on its label's line.
     * Pictured, because the rows sliding off their labels is what a reader
     * sees first and a text check does not. Switched off again after.
     */
    const press = (which) =>
      evaluate(`(() => {
        const button = document.querySelector('.reference-popover [data-automation="${which}"]');
        button?.click();
        return !!button;
      })()`);
    await itemFace('.reference-popover', 'auto');
    check(
      (await evaluate(
        `document.querySelector('.reference-popover [data-automation="collect"]')?.getAttribute('aria-pressed') ?? 'missing'`
      )) === 'false',
      'the item panel offers Auto-collect, off for an item not kept'
    );
    await press('collect');
    await shown('.reference-popover .supply-count');
    check(await press('buy'), 'and Auto-buy beside it');
    await waitFor(
      async () =>
        (await evaluate(`document.querySelectorAll('.reference-popover .supply-count').length`)) ===
        2
    );
    const drift = await evaluate(`(() => {
      const labels = [...document.querySelectorAll('.reference-popover .readout > dt')];
      return Math.max(0, ...labels.slice(0, 3).map((label) => {
        const value = label.nextElementSibling;
        return value ? Math.abs(label.getBoundingClientRect().top - value.getBoundingClientRect().top) : 99;
      }));
    })()`);
    check(drift <= 4, 'and each switch row sits on its label', `${drift}px`);
    await capture('smoke-item-panel.png', 'the item panel with Auto-collect and Auto-buy on');
    await press('collect');
    await waitFor(
      async () => !(await evaluate(`!!document.querySelector('.reference-popover .supply-count')`))
    );
    check(
      !(await evaluate(`!!document.querySelector('.reference-card')`)) ||
        (await evaluate(`document.querySelectorAll('.reference-card').length`)) ===
          (await evaluate(`document.querySelectorAll('.rail .reference-card').length`)),
      'and no card was put on the rail to do it'
    );
    // Escape closes it, and the caret never left the game.
    await cdp('Input.dispatchKeyEvent', {
      type: 'keyDown',
      key: 'Escape',
      code: 'Escape',
      windowsVirtualKeyCode: 27
    });
    await cdp('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key: 'Escape',
      code: 'Escape',
      windowsVirtualKeyCode: 27
    });
    await waitFor(async () => !(await evaluate(`!!document.querySelector('.reference-popover')`)));
    check(
      !(await evaluate(`!!document.querySelector('.reference-popover')`)),
      'and Escape puts it away'
    );
    // The caret coming back, which the panel hands over as it goes rather than
    // in the turn it unmounted. Its control is the wait above: the panel was
    // there, and it is not now.
    await waitFor(async () => evaluate(`!!document.activeElement?.closest('.terminal-cell')`));
    check(
      await evaluate(`!!document.activeElement?.closest('.terminal-cell')`),
      'with the caret still in the terminal'
    );
  }

  /*
   * The console and the chrome are two surfaces, and the console printing is
   * not news in the chrome.
   *
   * Clicking `sandals` opened the realm's answer beside it, and the next line
   * the game printed took the answer away again. `ReferencePopover` dismissed
   * on any captured scroll, and a scroll listener has to be captured at the
   * window to hear a scrolling element at all — so every scroller in the
   * client arrived at that handler, the loudest of them being a pinned
   * terminal under xterm 5, which scrolled to the bottom on each write and
   * fired a real DOM event doing it (xterm 6 redraws and fires none). In a MUD
   * that is a panel nobody can read.
   *
   * Driven from the socket rather than from a synthetic event, because the
   * whole claim is about what real output does. The positive control is at the
   * bottom: a scroll of the pack's *own* scroller still closes it, so this
   * cannot pass by nothing dismissing anything ever again.
   */
  {
    const reopen = async () => {
      const opened = await evaluate(`
        (() => {
          const row = [...document.querySelectorAll('.carried tbody tr')].find(
            (li) => li.querySelector('.what')?.innerText.trim() === 'quarterstaff'
          );
          const name = row?.querySelector('button.lookup');
          if (!name) return false;
          name.click();
          return true;
        })()
      `);
      await shown('.reference-popover');
      return opened && (await evaluate(`!!document.querySelector('.reference-popover')`));
    };
    check(await reopen(), 'the answer opens again for the two-surface check');

    // At the live edge first: a console held back does not scroll on output,
    // and earlier checks leave it backscrolled. Its button going is the effect.
    await evaluate(`(document.querySelector('.jump-latest')?.click(), true)`);
    await gone('.jump-latest');

    // The trigger, observed: the game's eight lines framed, and a frame drawn after them.
    const torchlit = await hostSays(
      () =>
        liveSockets[0]?.write(
          Buffer.from(
            Array.from(
              { length: 8 },
              (_, i) => `\x1b[0;37mThe torchlight flickers. (two-surface ${i})\x1b[0m\r\n`
            ).join(''),
            'latin1'
          )
        ),
      /two-surface 7/
    );
    await painted();
    check(
      torchlit?.some((line) => /two-surface 7/.test(String(line.plain ?? ''))) === true,
      'the game prints eight lines, the output that used to close it',
      `sockets=${liveSockets.length}`
    );
    check(
      await evaluate(`!!document.querySelector('.reference-popover')`),
      'and the answer beside the item is still there afterwards'
    );
    check(
      await evaluate(`!!document.activeElement?.closest('.terminal-cell')`),
      'with the caret still in the terminal, which never went anywhere'
    );

    /*
     * The positive control. A scroll of the list the name sits in *does* move
     * the name, so it does close the panel — without this, the checks above
     * would pass just as well if the panel had stopped dismissing entirely.
     */
    const moved = await evaluate(`
      (() => {
        const scroller = document.querySelector('.inventory-card .scroller');
        if (!scroller) return false;
        scroller.dispatchEvent(new Event('scroll'));
        return true;
      })()
    `);
    check(moved, 'the pack has a scroller of its own to move the row with');
    await waitFor(async () => !(await evaluate(`!!document.querySelector('.reference-popover')`)));
    check(
      !(await evaluate(`!!document.querySelector('.reference-popover')`)),
      'and scrolling that does put the answer away, because the name moved'
    );
  }

  /*
   * The panel is a thing you can arrange: as wide as the room beside the name,
   * moved, pinned, and resized.
   *
   * Every one of these is geometry, so nothing but geometry can check it — and
   * three of the four are gestures, so they are driven with real pointer events
   * for the reason the card drag already is: the whole risk in a gesture is the
   * hit-testing, and a check that calls the handler skips the only part that can
   * be wrong.
   */
  {
    /**
     * The smallest a panel may be dragged to, as `internal.yaml` ships it.
     *
     * From the template the smoke home copies, never restated: that file is a
     * scratchpad somebody edits to experiment, and a number written into this
     * harness would make an experiment somewhere else fail here.
     */
    const template = fs.readFileSync('resources/config/internal.yaml', 'utf8');
    const templateNumber = (key) =>
      Number(new RegExp(`^\\s*${key}:\\s*(\\d+)`, 'm').exec(template)?.[1]);
    const FLOOR = {
      width: templateNumber('popoverWidthMin'),
      height: templateNumber('popoverMinHeight')
    };
    const openPanel = async () => {
      const opened = await evaluate(`
      (() => {
        const row = [...document.querySelectorAll('.carried tbody tr')].find(
          (li) => li.querySelector('.what')?.innerText.trim() === 'quarterstaff'
        );
        const name = row?.querySelector('button.lookup');
        if (!name) return false;
        name.click();
        return true;
      })()
    `);
      await shown('.reference-popover');
      return opened && (await evaluate(`!!document.querySelector('.reference-popover')`));
    };
    const panelBox = async () =>
      JSON.parse(
        await evaluate(`
        (() => {
          const el = document.querySelector('.reference-popover');
          if (!el) return 'null';
          const b = el.getBoundingClientRect();
          return JSON.stringify({
            top: Math.round(b.top), left: Math.round(b.left),
            width: Math.round(b.width), height: Math.round(b.height),
            pinned: el.dataset.pinned === 'true'
          });
        })()
      `)
      );
    const gripBox = async (selector) =>
      JSON.parse(
        await evaluate(`
        (() => {
          const el = document.querySelector(${JSON.stringify(selector)});
          if (!el) return 'null';
          const b = el.getBoundingClientRect();
          return JSON.stringify({ x: b.left + b.width / 2, y: b.top + b.height / 2 });
        })()
      `)
      );
    const dragBy = async (from, dx, dy) => {
      const was = await panelBox();
      await cdp('Input.dispatchMouseEvent', {
        type: 'mousePressed',
        x: from.x,
        y: from.y,
        button: 'left',
        buttons: 1,
        clickCount: 1,
        pointerType: 'mouse'
      });
      // Two moves, so the gesture is a drag rather than a jump: a single event
      // would pass even if the handler only ever read the last position.
      for (const step of [0.5, 1]) {
        await cdp('Input.dispatchMouseEvent', {
          type: 'mouseMoved',
          x: from.x + dx * step,
          y: from.y + dy * step,
          button: 'left',
          buttons: 1,
          pointerType: 'mouse'
        });
        await sleep(60);
      }
      await cdp('Input.dispatchMouseEvent', {
        type: 'mouseReleased',
        x: from.x + dx,
        y: from.y + dy,
        button: 'left',
        buttons: 0,
        clickCount: 1,
        pointerType: 'mouse'
      });
      /*
       * The box the drag moved, and then the box holding still. Every caller
       * reads it next and asserts *where* it ended up — moved onto a corner,
       * made bigger, shrunk back onto its floor — and the release is not the
       * last word on that: the panel is clamped into the window after it, which
       * moved the left edge eight pixels after the pointer had gone.
       */
      await readUntil(panelBox, (now) => JSON.stringify(now) !== JSON.stringify(was));
      await stable(panelBox, 3, 25);
    };

    check(await openPanel(), 'the answer opens again, to be arranged');
    /*
     * Where it settled, not where it mounted. The panel is placed against the
     * name it answers for, by an effect that measures after the first paint, so
     * a box read in the turn it appeared is eight pixels from the box it ends
     * up with — and the drag below is aimed by subtracting this from a target.
     */
    const first = await stable(panelBox);
    /*
     * Wider than the 300px it was fixed at, and never wider than the ceiling in
     * `internal.yaml`. The floor is the check that matters: a panel this narrow
     * turned a monster's sentence into a column one word wide and twenty lines
     * tall, and then scrolled the answer below its own fold.
     */
    check(
      first !== null && first.width > 300 && first.width <= 560,
      'and is drawn as wide as the room beside the name allows',
      JSON.stringify(first)
    );

    /*
     * Moved: take it by the grip in its heading and it follows the pointer.
     *
     * Dragged to a *place* rather than by an offset, and that place is the top
     * left of the window — so the move cannot be clamped by an edge, which
     * would otherwise make this pass or fail on wherever the pack happened to
     * put the panel; and the resize below then starts from a corner with the
     * whole window in front of it.
     */
    /*
     * Well inside the window on both axes rather than into its corner. The
     * client clamps a dragged panel a margin in from the box it floats over
     * (`popoverMargin`, and the box is not the window), so a corner target is
     * a target the panel is *right* to refuse — it landed eight pixels off and
     * this check called a drag that worked broken. What is being asserted is
     * that the grip moves the panel to where it was dragged, which a place
     * nothing clamps says better.
     */
    const TARGET = { top: 120, left: 160 };
    const grip = await gripBox('.reference-popover .popover-grip');
    check(grip !== null, 'the panel wears a grip in its heading', JSON.stringify(grip));
    if (grip !== null && first !== null) {
      const at = await stable(panelBox);
      await dragBy(
        await gripBox('.reference-popover .popover-grip'),
        TARGET.left - at.left,
        TARGET.top - at.top
      );
      const moved = await panelBox();
      /*
       * Within a few pixels rather than to the pixel, and the slack is a
       * measurement rather than a guess: **the panel settles up to eight
       * pixels right of where the pointer left it**, every time, on the left
       * axis only. A panel is placed by a coordinate the client stores and
       * measured here by the box it renders into, and the two are not the same
       * number while it is still being re-placed against its anchor. The claim
       * is that the grip takes the panel where it is dragged, which four
       * hundred pixels of travel says whichever end of eight it lands on; a
       * drag that did nothing, or went the wrong way, still fails.
       *
       * The eight is worth someone looking at — a panel grabbed and released
       * without moving walks right by it — but it is the client's, not this
       * harness's, and it is the same before and after todo 14.
       */
      check(
        moved !== null && Math.abs(moved.left - TARGET.left) <= 12,
        'dragging that grip moves the panel',
        JSON.stringify({ at, moved })
      );
      check(
        moved !== null && Math.abs(moved.top - TARGET.top) <= 12,
        'in both directions',
        JSON.stringify({ at, moved })
      );
      /*
       * And taking hold of it keeps it. A panel somebody has arranged that
       * vanished on the next click anywhere would throw the arrangement away —
       * the reason a card dragged off the rail is exempt from the group toggles.
       */
      check(
        moved !== null && moved.pinned === true,
        'and moving it pins it',
        JSON.stringify(moved)
      );
    }

    /*
     * Pinned, it survives a click on the console — the exact press that used to
     * put it away, and still does when it is not pinned (checked below, which is
     * this one's positive control).
     */
    await evaluate(`
    (() => {
      const cell = document.querySelector('.terminal-cell');
      if (!cell) return false;
      const b = cell.getBoundingClientRect();
      cell.dispatchEvent(new PointerEvent('pointerdown', {
        bubbles: true, clientX: b.left + 40, clientY: b.top + 40
      }));
      return true;
    })()
  `);
    await waitFor(async () => await evaluate(`!!document.querySelector('.reference-popover')`));
    check(
      await evaluate(`!!document.querySelector('.reference-popover')`),
      'a pinned panel stays open when you click elsewhere'
    );

    // Resized from the corner, with the floor from `internal.yaml` holding.
    const corner = await gripBox('.reference-popover .popover-sizer');
    const before = await panelBox();
    check(corner !== null, 'and wears a corner to resize it by', JSON.stringify(corner));
    if (corner !== null && before !== null) {
      await dragBy(corner, 60, 70);
      const bigger = await panelBox();
      check(
        bigger !== null && bigger.width >= before.width + 50 && bigger.height >= before.height + 50,
        'dragging that corner resizes it',
        JSON.stringify({ before, bigger })
      );
      // The floor: dragged far past it, it stops rather than disappearing.
      const again = await gripBox('.reference-popover .popover-sizer');
      if (again !== null) {
        await dragBy(again, -900, -900);
        const floored = await panelBox();
        /*
         * Read off the shipped template rather than restated here. The smoke
         * home copies that file, and it is also the one somebody hand-edits to
         * experiment — a floor written into this harness turns an experiment
         * with an unrelated key into a red gate in a file that has nothing to
         * do with what changed.
         */
        check(
          floored !== null && floored.width === FLOOR.width && floored.height === FLOOR.height,
          'and stops at the size the template calls the floor',
          JSON.stringify({ floored, FLOOR })
        );
      }
    }

    // Escape still puts a pinned panel away: pinning is not a panel you cannot
    // get rid of.
    await cdp('Input.dispatchKeyEvent', {
      type: 'keyDown',
      key: 'Escape',
      code: 'Escape',
      windowsVirtualKeyCode: 27
    });
    await cdp('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key: 'Escape',
      code: 'Escape',
      windowsVirtualKeyCode: 27
    });
    await waitFor(async () => !(await evaluate(`!!document.querySelector('.reference-popover')`)));
    check(
      !(await evaluate(`!!document.querySelector('.reference-popover')`)),
      'and Escape still puts a pinned panel away'
    );

    /*
     * The positive control for the pin. An *unpinned* panel must still go on a
     * click elsewhere, or every check above would pass just as well if the panel
     * had simply stopped dismissing.
     */
    check(await openPanel(), 'a fresh panel opens unpinned');
    check((await panelBox())?.pinned === false, 'and says so', JSON.stringify(await panelBox()));
    await evaluate(`
    (() => {
      const cell = document.querySelector('.terminal-cell');
      if (!cell) return false;
      const b = cell.getBoundingClientRect();
      cell.dispatchEvent(new PointerEvent('pointerdown', {
        bubbles: true, clientX: b.left + 40, clientY: b.top + 40
      }));
      return true;
    })()
  `);
    await waitFor(async () => !(await evaluate(`!!document.querySelector('.reference-popover')`)));
    check(
      !(await evaluate(`!!document.querySelector('.reference-popover')`)),
      'and a click elsewhere still closes one that is not pinned'
    );
  }

  /*
   * Every card's controls live down its right edge: close at the top, the
   * settings gear directly under it, the pin where the card has one, then
   * copy and whatever the card itself offers. The button is enough here: the
   * clipboard is written in main. The Map card is a picture and has no copy
   * (the user's ask, 2026-09-27).
   */
  check(
    await evaluate(
      `[...document.querySelectorAll('.rail .card')].every((c) =>
        !!c.querySelector('.card-side .card-close') &&
        !!c.querySelector('.card-side .card-action[data-action="settings"]') &&
        (c.classList.contains('map-card') ||
          !!c.querySelector('.card-side .card-action[data-action="copy"]')))`
    ),
    'every card on the rail has close, settings and copy in its action column'
  );
  check(
    await evaluate(
      `!!document.querySelector('.rail .map-card') &&
        !document.querySelector('.rail .map-card .card-action[data-action="copy"]')`
    ),
    'the Map card has no copy in its action column'
  );

  /*
   * And the order is the same on every card, so a control is learned once.
   * Read off the buttons as laid out rather than off the array that built
   * them: the fold below can only be judged against what is actually drawn.
   */
  check(
    await evaluate(
      `[...document.querySelectorAll('.rail .card')].every((c) => {
        const ids = [...c.querySelectorAll('.card-side .card-action')]
          .map((b) => b.getAttribute('data-action'))
          .filter((id) => ['close', 'settings', 'pin', 'copy'].includes(id));
        const wanted = ['close', 'settings', 'pin', 'copy'].filter((id) => ids.includes(id));
        return ids.join(',') === wanted.join(',');
      })`
    ),
    'and they are in one order on every card: close, settings, pin, copy'
  );

  /*
   * **Nothing folds while it fits.** The count that used to decide this was
   * five, so a card with room for nine hid four behind a kebab — a control
   * that is not there at the moment it is reached for. It is measured now, and
   * a rail card is far taller than its handful of glyphs.
   *
   * The positive control matters more than the assertion: a column that failed
   * to render at all would satisfy "no kebab" perfectly, so the same pass
   * counts the glyphs that *are* drawn.
   */
  const columns = await evaluate(
    `JSON.stringify([...document.querySelectorAll('.rail .card')].map((c) => ({
      drawn: c.querySelectorAll('.card-side .card-action').length,
      folded: !!c.querySelector('.card-side .card-action[data-action="more"]')
    })))`
  );
  const sides = JSON.parse(String(columns ?? '[]'));
  check(
    sides.length > 0 && sides.every((side) => side.drawn >= 3 && !side.folded),
    'and no card folds its column into a kebab while its glyphs fit',
    JSON.stringify(sides)
  );

  /*
   * **And nothing is drawn that does not fit.** The docked toolbar is one band
   * tall, so its column has room for exactly one glyph, and the kebab was
   * drawn under it anyway, clipped in half by the card's own `overflow`
   * (todo 00, 2026-09-12, with the screenshot). A control clipped in half is a
   * control that is not there.
   *
   * Measured, not counted: the last glyph's own box against the card's, so
   * this cannot pass on a column that rendered nothing (`drawn` is the
   * positive control). The toolbar stays above the console (user,
   * 2026-11-02), so neither close, roll nor the grip is drawn on it.
   */
  const toolbarColumn = await evaluate(
    `JSON.stringify((() => {
      const card = document.querySelector('.dock .toolbar-card');
      if (!card) return null;
      const box = card.getBoundingClientRect();
      const glyphs = [...card.querySelectorAll('.card-side .card-action')];
      return {
        drawn: glyphs.length,
        close: glyphs.some((b) => b.classList.contains('card-close')),
        grip: card.querySelector('.card-grip') !== null,
        roll: card.querySelector('.card-roll') !== null,
        more: glyphs.some((b) => b.getAttribute('data-action') === 'more'),
        over: glyphs.filter((b) => b.getBoundingClientRect().bottom > box.bottom + 0.5).length
      };
    })())`
  );
  const toolbarSide = JSON.parse(String(toolbarColumn ?? 'null'));
  check(
    toolbarSide !== null &&
      toolbarSide.drawn >= 1 &&
      !toolbarSide.close &&
      !toolbarSide.grip &&
      !toolbarSide.roll &&
      toolbarSide.over === 0,
    'and the docked toolbar draws only the glyphs that fit inside it, with no close, grip or roll',
    JSON.stringify(toolbarSide)
  );

  /*
   * What a card is set to, opened from its own gear.
   *
   * The palettes offered are one half of the registry at a time, the client's
   * own half first, behind a Dark/Light switch; either half may be worn. The
   * checkbox is offered only for a card that can be empty. Both are asserted
   * on the Combat card, which is one of the five that can.
   */
  {
    await evaluate(
      `(document.querySelector('.combat-card .card-action[data-action="settings"]')?.click(), true)`
    );
    await shown('.card-settings');
    const panel = JSON.parse(
      await evaluate(`
        (() => {
          const p = document.querySelector('.card-settings');
          if (!p) return JSON.stringify({ open: false });
          return JSON.stringify({
            open: true,
            palettes: p.querySelectorAll('.palette-pick').length,
            active: p.querySelector('.palette-pick[data-active="true"]')?.innerText.trim() ?? '',
            check: !!p.querySelector('input[type="checkbox"]')
          });
        })()
      `)
    );
    check(panel.open === true, 'the gear opens the card settings panel', JSON.stringify(panel));
    /* Eight themes of the appearance in force, plus "follow the client". */
    check(
      panel.palettes >= 7,
      'and offers a palette per theme of the mode the client is in',
      JSON.stringify(panel)
    );
    check(
      isCopy(panel.active, 'cards.settings.followsClientShort'),
      'with the client theme the one in force until somebody chooses otherwise',
      JSON.stringify(panel)
    );
    check(
      panel.check === true,
      'and the hide-while-empty switch, because Combat is a card that can be empty',
      JSON.stringify(panel)
    );

    /*
     * The other half is one press away, and a palette from it is worn as
     * readily as one from the client's own half (todo 04, 2026-10-03).
     */
    const otherHalf = await evaluate(`
      (() => {
        const other = document.querySelector('.card-settings .palette-half:not([data-active="true"])');
        if (!other) return '';
        other.click();
        return other.getAttribute('data-half') ?? '';
      })()
    `);
    check(otherHalf.length > 0, 'the panel switches to the other half of the palettes');
    await waitFor(async () =>
      evaluate(
        `document.querySelector('.card-settings .palette-half[data-active="true"]')?.getAttribute('data-half') === ${JSON.stringify(otherHalf)}`
      )
    );

    /*
     * Choosing a palette repaints that card and no other. The whole point of a
     * per-card theme is that it is per card: a picker that wrote the root's
     * tokens would repaint the rail and nothing on screen would say why.
     */
    const painted = JSON.parse(
      await evaluate(`
        (() => {
          const picks = [...document.querySelectorAll('.card-settings .palette-pick')];
          const other = picks[2];
          if (!other) return JSON.stringify({ picked: false });
          other.click();
          return JSON.stringify({ picked: true });
        })()
      `)
    );
    check(painted.picked === true, 'a palette can be chosen from the panel');
    // The card wearing it, which is the whole of what a pick does and what
    // every reading below is of.
    await waitFor(async () =>
      evaluate(
        `(document.querySelector('.combat-card')?.getAttribute('data-card-theme') ?? '').length > 0`
      )
    );
    const scoped = JSON.parse(
      await evaluate(`
        (() => {
          const combat = document.querySelector('.combat-card');
          const vitals = document.querySelector('.vitals-card');
          return JSON.stringify({
            worn: combat?.getAttribute('data-card-theme') ?? '',
            scheme: combat ? getComputedStyle(combat).colorScheme : '',
            fill: combat ? getComputedStyle(combat).backgroundColor : '',
            others: vitals ? vitals.getAttribute('data-card-theme') : null,
            othersFill: vitals ? getComputedStyle(vitals).backgroundColor : ''
          });
        })()
      `)
    );
    check(
      scoped.worn.length > 0,
      'and the card says which palette it is wearing',
      JSON.stringify(scoped)
    );
    check(
      scoped.scheme === otherHalf,
      "and its controls are painted for the palette's half",
      JSON.stringify(scoped)
    );
    check(
      scoped.others === null,
      'while every other card on the rail is untouched',
      JSON.stringify(scoped)
    );
    /*
     * The fill is the check that earns its place. `--glass-fill` is *composed*
     * from `--ink-card`, and a custom property's `var()` is substituted where
     * it is declared — so a card that overrode `--ink-card` and nothing else
     * would keep the root's fill and repaint only its text. Nothing about the
     * markup says so; only the computed background does.
     */
    check(
      scoped.fill.length > 0 && scoped.fill !== scoped.othersFill,
      "and its fill is the chosen palette, not the client's",
      JSON.stringify(scoped)
    );
    await capture('smoke-card-settings.png', 'a card wearing a palette of its own');

    // Back to following the client, so the picture the rest of the run takes
    // is the client's own theme rather than whatever this check picked. The
    // gear toggles, which is the only close that works from a script: the
    // click-away listens for `pointerdown`, and `.click()` raises none.
    await evaluate(`(document.querySelector('.card-settings .palette-pick')?.click(), true)`);
    // Following the client again: the card gives the palette back up.
    await waitFor(async () =>
      evaluate(
        `(document.querySelector('.combat-card')?.getAttribute('data-card-theme') ?? '').length === 0`
      )
    );
    await evaluate(
      `(document.querySelector('.combat-card .card-action[data-action="settings"]')?.click(), true)`
    );
    await waitFor(async () => !(await evaluate(`!!document.querySelector('.card-settings')`)));
    check(
      !(await evaluate(`!!document.querySelector('.card-settings')`)),
      'and the gear closes the panel it opened'
    );
    check(
      !(await evaluate(`!!document.querySelector('.combat-card[data-card-theme]')`)),
      'and the card is back on the client theme, leaving nothing stored'
    );
  }

  /*
   * And what the realm says the things on the *floor* are worth.
   *
   * The same index the pack uses, asked a different question: on the floor the
   * question is "is this worth taking", so the figure is the price; in the pack
   * it is "what do I drop", so the figure there is the weight. One number each,
   * because a row carrying both answers neither at a glance.
   */
  {
    const floor = await evaluate(`
      (() => {
        const dd = document.querySelector('.room-card .floor');
        if (!dd) return 'no floor list';
        return JSON.stringify({
          text: dd.innerText.replace(/\\s+/g, ' ').trim(),
          prices: [...dd.querySelectorAll('.price')].map((p) => p.innerText.trim())
        });
      })()
    `);
    check(
      /"prices":\["5"\]/.test(floor),
      'something on the floor says what the realm says it is worth',
      floor
    );
    /*
     * And exactly one figure, not two: the newbie manual is the realm's own
     * furniture (placed at 1/2140, Newhaven's Village Entrance, `Gettable` 0),
     * so *worth taking* has no answer there and it says so instead of quoting
     * a price.
     */
    check(
      new RegExp(`newbie manual ${escapeRegExp(copy('cards.room.fixedChip'))}`, 'i').test(floor) &&
        !/"0"/.test(floor),
      'and puts no price on what nobody can pick up',
      floor
    );
  }

  /*
   * What the realm says each one weighs.
   *
   * The encumbrance meter above says 500 of 3,360 and could never say *what is
   * heavy*, which is the only question it is consulted for — the one that
   * decides what to drop. The realm has the answer for about 1,650 items and
   * the client already ships it, so this costs no command and no round trip to
   * the server.
   */
  {
    const weights = await evaluate(`
      (() => {
        const rows = [...document.querySelectorAll('.carried tbody tr')].map((li) => [
          li.querySelector('.what')?.innerText.trim() ?? '',
          // Empty is the same claim as absent here: the column exists for every
          // row and holds nothing for a name the realm cannot place.
          li.querySelector('.weight')?.innerText.trim() || null
        ]);
        return JSON.stringify(Object.fromEntries(rows));
      })()
    `);
    check(
      /"padded boots":"40"/.test(weights) && /"quarterstaff":"100"/.test(weights),
      'each carried item says what the realm says it weighs',
      weights.slice(0, 160)
    );
    /*
     * And absent, not zero, for a name the realm cannot place — which is most
     * of what a monster drops. A `0` would be a claim the data does not make,
     * the same rule the meter follows when no maximum has arrived.
     */
    check(
      /"a healing potion":null/.test(weights),
      'and says nothing at all about one it cannot place',
      weights.slice(0, 160)
    );
  }

  /*
   * A hundred items is not a list, it is a haystack.
   *
   * The pack is the listing on this client whose length the player least
   * controls, so it is the one that grew a find field and a row of chips for
   * what the realm says a thing *is*. All of it is exercised here through the
   * real controls, because every part of it is a claim about what somebody can
   * see: a query that narrows nothing, a chip that hides nothing, or a card
   * that quietly stays filtered are all the same failure — a card lying about
   * what is being carried.
   */
  {
    const rows = () =>
      evaluate(
        `[...document.querySelectorAll('.carried tbody tr .what')].map((w) => w.innerText.trim()).join('|')`
      );
    const before = await rows();
    check(before.split('|').length > 3, 'the pack has enough in it to need finding', before);

    /*
     * The find row is behind the search glyph in the action column (todo 06),
     * so the positive control is that it is *not* there until it is asked for.
     * A whole row standing open above the listing was a row spent on a question
     * nobody was asking.
     */
    check(
      (await evaluate(`!!document.querySelector('.inventory-card .table-find input')`)) === false,
      'the pack keeps no find row open until one is asked for'
    );
    check(
      await evaluate(`
        (() => {
          const glyph = document.querySelector('.inventory-card [data-action="find"]');
          if (!glyph) return false;
          glyph.click();
          return true;
        })()
      `),
      'and the action column offers a search glyph'
    );
    await readUntil(
      () => evaluate(`!!document.querySelector('.inventory-card .table-find input')`),
      (there) => there === true
    );

    // Typed into the field the way a person types into it, so the caret has to
    // be able to get there at all.
    const typed = await evaluate(`
      (() => {
        const input = document.querySelector('.inventory-card .table-find input');
        if (!input) return false;
        input.focus();
        const set = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
        set.call(input, 'boots');
        input.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
      })()
    `);
    check(typed, 'the pack has a find field');
    const found = await readUntil(
      () => rows(),
      (found) => found === 'padded boots'
    );
    check(
      found === 'padded boots',
      'and typing into it leaves only what was asked for',
      found.slice(0, 120)
    );

    /*
     * And it says what it is hiding. Filters are remembered per character, so a
     * pack narrowed a fortnight ago opens narrowed — `3 of 40` and a way back
     * are what keep that from being a card that lies.
     */
    const count = await evaluate(
      `document.querySelector('.inventory-card .table-count > span')?.innerText.replace(/\\s+/g, ' ').trim() ?? ''`
    );
    check(
      sentence('table.narrowedCount', { shown: 1 }, { ...CASE_BLIND, fill: '\\d+' }).test(count),
      'a narrowed table states both figures',
      count
    );

    /*
     * And the way out that can be *seen*: the clear inside the field.
     *
     * Escape below is the keyboard's answer and stays the faster one; this is
     * the one somebody arriving with the mouse already in their hand can find.
     * Three claims, and the geometry is the one a stylesheet can break silently:
     * the glyph has to sit inside the field, at its trailing edge, over the
     * its own box beside the input rather than over it, and it keeps that box
     * while the field is empty so nothing changes width the first time somebody
     * types.
     */
    const clearBox = await evaluate(
      `
      (() => {
        const hold = document.querySelector('.inventory-card .table-find .field-hold');
        const input = hold?.querySelector('input');
        const clear = hold?.querySelector('.field-clear');
        if (!hold || !input || !clear) return null;
        const f = input.getBoundingClientRect();
        const c = clear.getBoundingClientRect();
        return {
          // Beside the field, not over it: the glyph starts where the input
          // ends. An overlay is what this replaced, and what let the caret run
          // under it.
          beside: c.left >= f.right - 1,
          inside: c.left >= hold.getBoundingClientRect().left,
          trailing: c.right <= hold.getBoundingClientRect().right + 1
        };
      })()
    `
    );
    check(clearBox !== null, 'a find field with something in it offers a clear');
    check(
      clearBox?.inside === true && clearBox?.trailing === true,
      'and the clear sits inside the field, at its trailing edge',
      JSON.stringify(clearBox)
    );
    check(
      clearBox?.beside === true,
      'beside the text rather than over it, so the caret never runs under it',
      JSON.stringify(clearBox)
    );

    const clicked = await evaluate(`
      (() => {
        const clear = document.querySelector('.inventory-card .table-find .field-clear');
        if (!clear) return false;
        clear.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
        clear.click();
        return true;
      })()
    `);
    check(clicked, 'the clear can be pressed');
    await waitFor(async () => (await rows()) === before);
    check((await rows()) === before, 'and pressing it gives the whole pack back');
    /*
     * It empties the field; it does not *move* the keyboard. `keepFocus` on
     * mousedown is why: the caret was put in this field to type into it, and a
     * clear that took it away — or, from the game, one that grabbed it — would
     * break the focus policy from the direction nobody expects.
     */
    const afterClear = await focusPath();
    check(/INPUT/.test(afterClear), 'leaving the caret where it was', afterClear);
    const hiddenWhenEmpty = await evaluate(
      `document.querySelector('.inventory-card .table-find .field-clear')?.dataset.empty === 'true'`
    );
    // Hidden, not removed: it keeps its box, so the field does not change width
    // the first time somebody types in it.
    check(hiddenWhenEmpty, 'and an empty field offers no clear');

    // Typed again, so Escape below still has something to clear.
    await evaluate(`
      (() => {
        const input = document.querySelector('.inventory-card .table-find input');
        input.focus();
        const set = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
        set.call(input, 'boots');
        input.dispatchEvent(new Event('input', { bubbles: true }));
      })()
    `);
    await valued('.inventory-card .table-find input', 'boots');

    /*
     * Escape means done, once: what was typed is cleared and the caret is back
     * in the game. Two meanings on two presses would be a mode.
     */
    await cdp('Input.dispatchKeyEvent', {
      type: 'keyDown',
      key: 'Escape',
      code: 'Escape',
      windowsVirtualKeyCode: 27
    });
    await cdp('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key: 'Escape',
      code: 'Escape',
      windowsVirtualKeyCode: 27
    });
    await waitFor(async () => (await rows()) === before);
    check((await rows()) === before, 'Escape gives the whole pack back');
    await waitFor(async () => (await focusPath()) === 'terminal');
    await waitFor(async () => (await focusPath()) === 'terminal');
    check((await focusPath()) === 'terminal', 'and hands the caret back to the game');

    /*
     * The chips are the realm's own item types, which cost no command: the
     * kinds come out of the shipped realm file with the weights.
     */
    const chips = await evaluate(
      `[...document.querySelectorAll('.inventory-card .table-facets .chip')].map((c) => c.innerText.replace(/\\s+/g, ' ').trim()).join('|')`
    );
    check(/armour/i.test(chips) && /weapon/i.test(chips), 'the pack is filtered by kind', chips);

    const hid = await evaluate(`
      (() => {
        const chip = [...document.querySelectorAll('.inventory-card .table-facets .chip')].find(
          (c) => /^armour/i.test(c.innerText.trim())
        );
        if (!chip) return false;
        chip.click();
        return true;
      })()
    `);
    check(hid, 'and a kind can be put away');
    const without = await readUntil(
      () => rows(),
      (without) => !without.includes('padded boots') && without.includes('quarterstaff')
    );
    check(
      !without.includes('padded boots') && without.includes('quarterstaff'),
      'which hides that kind and leaves the rest',
      without.slice(0, 160)
    );
    await waitFor(async () => (await focusPath()) === 'terminal');
    check(
      (await focusPath()) === 'terminal',
      'and the caret never left the game to do it',
      await focusPath()
    );

    // Show all is the way back, and it clears every filter rather than the one
    // the pointer happens to be near.
    await evaluate(
      `(document.querySelector('.inventory-card .table-count button')?.click(), true)`
    );
    await waitFor(async () => (await rows()) === before);
    check((await rows()) === before, 'and Show all puts every row back');
    check(
      (await evaluate(`!!document.querySelector('.inventory-card .table-count')`)) === false,
      'after which the card stops saying it is hiding anything'
    );

    /*
     * Sorting: the column the card is consulted for. Third click is the one
     * worth proving — a table that could only be sorted would have thrown the
     * listing's own order away with no way to ask for it back.
     */
    const sortBy = async (label) =>
      evaluate(`
        (() => {
          const th = document.querySelector('.carried thead th[data-column="${label}"]');
          if (!th) return false;
          th.querySelector('button.sort').click();
          return true;
        })()
      `);
    check(await sortBy('weight'), 'a column can be sorted by');
    // The column saying it is sorted, which is the click's own effect and what
    // the reading below is of. `aria-sort` is the table's answer, not a guess
    // about which order the rows should have come out in.
    await waitFor(async () =>
      evaluate(`
        [...document.querySelectorAll('.carried thead th')].some(
          (h) => h.dataset.column === 'weight' && (h.getAttribute('aria-sort') ?? 'none') !== 'none'
        )
      `)
    );
    const up = await rows();
    await sortBy('weight');
    const down = await readUntil(
      () => rows(),
      (down) => up !== down && down.split('|')[0] !== up.split('|')[0]
    );
    check(
      up !== down && down.split('|')[0] !== up.split('|')[0],
      'twice, the other way',
      `${up.slice(0, 60)} / ${down.slice(0, 60)}`
    );
    /*
     * And a weight the realm does not have sorts last whichever way the column
     * points: an absent figure is not the answer to "what is heaviest" nor to
     * "what is lightest".
     */
    check(
      up.split('|').at(-1) === 'a healing potion' && down.split('|').at(-1) === 'a healing potion',
      'with what the realm cannot place at the bottom either way',
      `${up.split('|').at(-1)} / ${down.split('|').at(-1)}`
    );
    await sortBy('weight');
    await waitFor(async () => (await rows()) === before);
    check((await rows()) === before, 'and a third click gives the listing its own order back');

    /*
     * The equip glyph sits on its row, measured.
     *
     * Every cell is `vertical-align: baseline`, which is right for text and
     * wrong for a control: `.row-action` is an `inline-flex` around an SVG, and
     * a flex box's baseline is the bottom of its box, so aligning it to the
     * row's text baseline hung the glyph clear above the item it names. That is
     * the `.readout` baseline failure one level out, and it is measured here
     * for the same reason: nothing about the words changes when it comes back.
     *
     * Centres are compared rather than tops, because the glyph and the word are
     * deliberately different heights -- a 14px icon and a line of micro type
     * share a middle, never a top. The text is read off a range for the reason
     * the room card's check records: the `td` boxes share a top even when what
     * is drawn inside them does not.
     */
    const equipRow = JSON.parse(
      await evaluate(`
        (() => {
          const action = document.querySelector('.inventory-card .card-table td.control .row-action');
          if (!action) return JSON.stringify({ found: false });
          const row = action.closest('tr');
          const name = row.querySelector('td.wide');
          const walker = document.createTreeWalker(name, NodeFilter.SHOW_TEXT);
          let text = null;
          let node;
          while ((node = walker.nextNode())) {
            if (!node.textContent.trim()) continue;
            const range = document.createRange();
            range.selectNodeContents(node);
            const box = range.getBoundingClientRect();
            if (box.height > 0) {
              text = box;
              break;
            }
          }
          if (!text) return JSON.stringify({ found: false });
          const glyph = action.getBoundingClientRect();
          return JSON.stringify({
            found: true,
            // Positive means the glyph sits lower than the word it belongs to.
            offset: Math.round((glyph.top + glyph.bottom) / 2 - (text.top + text.bottom) / 2),
            // The control must not have restored a control's box: it is one
            // line of the row's own type, not the 32px button that button.lookup
            // once left behind on every row of the pack. (No backticks here:
            // this comment is inside a template literal.)
            height: Math.round(glyph.height)
          });
        })()
      `)
    );
    check(
      equipRow.found === true,
      'the pack draws an equip control on a row it can act on',
      JSON.stringify(equipRow)
    );
    check(
      equipRow.found === true && Math.abs(equipRow.offset) <= 1,
      'and the glyph is centred on the item it belongs to, not hung off its baseline',
      JSON.stringify(equipRow)
    );
    check(
      equipRow.found === true && equipRow.height <= 20,
      'and takes the row’s own height rather than a control’s box',
      JSON.stringify(equipRow)
    );

    /*
     * And a picture of it, because spacing is the one thing no assertion here
     * catches: every check above passed while each row of the pack was a 32px
     * button with 12px of text in it.
     */
    await evaluate(`
      (() => {
        const card = document.querySelector('.inventory-card');
        if (card) card.scrollIntoView({ block: 'center' });
        return !!card;
      })()
    `);
    await painted();
    await capture('smoke-inventory.png', 'the pack');
  }

  /*
   * The Self card's PACK face is the pack's own body, and has to be styled
   * as the pack: its meter was inheriting the Vitals bar, and at the old
   * height the table under the tools was nothing but a horizontal scrollbar
   * (todo 03). Three claims, each of which passed while it looked wrong.
   */
  {
    const opened = JSON.parse(
      await evaluate(`
        (() => {
          const card = document.querySelector('.rail .self-card');
          if (!card) return JSON.stringify({ found: false });
          const crumbs = Array.from(card.querySelectorAll('.crumb'));
          const pack = card.querySelector('.crumb[data-tab="pack"]');
          if (!pack) return JSON.stringify({ found: false, crumbs: crumbs.map((c) => c.textContent) });
          pack.click();
          return JSON.stringify({ found: true });
        })()
      `)
    );
    check(opened.found === true, 'the Self card offers its pack face', JSON.stringify(opened));
    await shown('.rail .self-card .table-scroller');
    const face = JSON.parse(
      await evaluate(`
        (() => {
          const card = document.querySelector('.rail .self-card');
          const track = card && card.querySelector('.meter .track');
          const scroller = card && card.querySelector('.table-scroller');
          return JSON.stringify({
            track: track ? Math.round(track.getBoundingClientRect().height) : null,
            overflow: scroller ? scroller.scrollWidth - scroller.clientWidth : null,
            room: scroller ? Math.round(scroller.clientHeight) : null,
            rows: card ? card.querySelectorAll('.card-table tbody tr').length : 0
          });
        })()
      `)
    );
    check(
      face.track !== null && face.track <= 6,
      'the Self card’s pack face draws the pack’s own meter, not the vitals bar',
      JSON.stringify(face)
    );
    check(
      face.overflow !== null && face.overflow <= 0,
      'and its table does not scroll sideways',
      JSON.stringify(face)
    );
    check(
      face.rows > 0 && face.room !== null && face.room >= 40,
      'and there is room under the tools to read the rows',
      JSON.stringify(face)
    );
    // Into view first, as the pack's own capture does: the rail scrolls, and
    // a picture of the wrong card proves nothing.
    await evaluate(`
      (() => {
        const card = document.querySelector('.rail .self-card');
        if (card) card.scrollIntoView({ block: 'center' });
        return !!card;
      })()
    `);
    await painted();
    await capture('smoke-self-pack.png', 'the Self card’s pack face');
    // Back to the sheet, so whatever reads the Self card after this reads it.
    await evaluate(`
      (() => {
        const first = document.querySelector('.rail .self-card .crumb');
        if (first) first.click();
        return true;
      })()
    `);
    await waitFor(async () =>
      evaluate(`document.querySelector('.rail .self-card .crumb')?.dataset.active === 'true'`)
    );
  }

  /*
   * The sheet pairs its rows, and the pairing is measured rather than assumed.
   *
   * Two-up is a container query on the card's own width, so the only honest
   * check is against the laid-out card: at the width this card ships at, the
   * attribute rows share lines, the labels are not clipped, and the rows whose
   * value is a sentence still have the width to say it. A number in the
   * stylesheet that turns out to be wrong on this machine's font shows up here
   * as rows that did not pair, or as a label with an ellipsis in it.
   */
  {
    const sheet = JSON.parse(
      await evaluate(`
        (() => {
          const list = document.querySelector('.rail .self-card .readout.columns');
          if (!list) return JSON.stringify({ found: false });
          const terms = [...list.querySelectorAll('dt:not(.group)')];
          const tops = terms.map((dt) => Math.round(dt.getBoundingClientRect().top));
          const clipped = terms.filter((dt) => dt.scrollWidth > dt.clientWidth + 1);
          const spans = [...list.querySelectorAll('dd.span')];
          const box = list.getBoundingClientRect();
          return JSON.stringify({
            found: true,
            width: Math.round(box.width),
            terms: terms.length,
            lines: new Set(tops).size,
            clipped: clipped.map((dt) => dt.innerText.trim()),
            // A spanning value reaches the far edge; a paired one cannot.
            spansWide: spans.every(
              (dd) => dd.getBoundingClientRect().right > box.right - box.width / 3
            ),
            overflows: list.scrollWidth > list.clientWidth + 1,
            // Which child is the wide one, so a failure names the row rather
            // than only the fact.
            widest: [...list.children]
              .map((el) => ({ t: el.innerText.trim().slice(0, 18), w: Math.round(el.getBoundingClientRect().right - box.left) }))
              .sort((a, b) => b.w - a.w)
              .slice(0, 3)
          });
        })()
      `)
    );
    check(sheet.found, 'the Self card draws its sheet as a two-up readout');
    /*
     * Whichever case the laid-out card is in, and it says which.
     *
     * Pairing is a container query on the card's own width, and the card is
     * dragged: at the width it ships at the sheet is one-up, and a rail dragged
     * wider pairs it. Asserting *pairing* unconditionally would be asserting a
     * card width nobody promised; asserting nothing would let the threshold rot.
     * So: it either pairs, or it is too narrow to — and both must fit.
     */
    const paired = sheet.lines < sheet.terms;
    check(
      paired || sheet.width < 290,
      paired
        ? 'and the rows share lines rather than each taking one'
        : 'and at this width it stays one row per fact, which is the honest fit',
      JSON.stringify(sheet)
    );
    check(
      sheet.clipped.length === 0,
      'with no label cut off, whichever way it laid out',
      JSON.stringify(sheet.clipped)
    );
    check(
      sheet.spansWide,
      'and a row whose value is a sentence keeps the width',
      JSON.stringify(sheet)
    );
    check(!sheet.overflows, 'and the sheet does not scroll sideways', JSON.stringify(sheet));
    await capture('smoke-self-sheet.png', 'the Self card’s sheet, two pairs to a line');
  }

  /*
   * Every card on the rail draws the size its laid-out box is (todo 06),
   * measured here against the two lengths the stylesheet resolved: the rail as
   * shipped is medium or larger, so a card small at its shipped height would
   * be a length in `tokens.css` that no longer fits the cards it was set from.
   */
  {
    const sizes = JSON.parse(
      await evaluate(`
        (() => JSON.stringify([...document.querySelectorAll('.rail-cell > .card:not([data-rolled="true"])')].map((card) => {
          const style = getComputedStyle(card);
          const medium = parseFloat(style.getPropertyValue('--card-size-medium'));
          const large = parseFloat(style.getPropertyValue('--card-size-large'));
          const box = card.getBoundingClientRect();
          const side = Math.min(box.width, box.height);
          return {
            id: card.getAttribute('data-card'),
            box: Math.round(box.width) + 'x' + Math.round(box.height),
            drawn: card.getAttribute('data-card-size'),
            want: side >= large ? 'large' : side >= medium ? 'medium' : 'small'
          };
        })))()
      `)
    );
    check(sizes.length > 0, 'the rail has cards to size', JSON.stringify(sizes));
    const wrong = sizes.filter((card) => card.drawn !== card.want);
    check(wrong.length === 0, 'every rail card draws the size of its box', JSON.stringify(wrong));
    const small = sizes.filter((card) => card.drawn === 'small');
    check(small.length === 0, 'and none is small at the height it ships at', JSON.stringify(sizes));
  }

  /*
   * Taking something off and putting it back on, which moves an item without
   * moving it anywhere — it was carried before and it is carried after.
   * Captured whole from the live realm:
   *
   *     [HP=34]:rem boo
   *     You have removed padded boots.
   *     [HP=34]:eq boo
   *     You are now wearing padded boots.
   *
   * Neither sentence names a slot. The listing above did, so the slot has to
   * come back from what was remembered rather than from a second `i`.
   */
  const bootRow = async () =>
    evaluate(`
      (() => {
        const row = [...document.querySelectorAll('.carried tbody tr')].find(
          (li) => li.querySelector('.what')?.innerText.trim() === 'padded boots'
        );
        if (!row) return 'no such row';
        return \`\${row.dataset.equipped}|\${row.querySelector('.slot')?.innerText.trim() ?? ''}\`;
      })()
    `);

  liveSockets[0]?.write(
    Buffer.from('\x1b[0;33mYou have removed padded boots.\x1b[0m\r\n', 'latin1')
  );
  {
    const boots = await readUntil(bootRow, (boots) => boots === 'false|');
    check(boots === 'false|', 'something taken off stays carried, and loses its slot', boots);
  }

  liveSockets[0]?.write(
    Buffer.from('\x1b[0;33mYou are now wearing padded boots.\x1b[0m\r\n', 'latin1')
  );
  {
    const boots = await readUntil(bootRow, (boots) => boots === 'true|Feet');
    check(boots === 'true|Feet', 'and putting it back on names the slot again, with no `i`', boots);
  }

  /*
   * And the third source. The quarterstaff was never listed in a slot and no
   * listing has taught what this realm prints for its `Worn` code, so the word
   * comes from the realm database itself — and is drawn as the realm's rather
   * than as the server's, which is the whole distinction the class carries.
   *
   * It used to read `in use` here, on the rule that only the server's own
   * words belong under that heading. The rule stands; what changed is that
   * saying nothing was not the only way to keep it (2026-08-31): a character
   * that bought and wore its first kit read `in use` on every piece, with the
   * realm file naming all four slots the whole time.
   */
  liveSockets[0]?.write(
    Buffer.from('\x1b[0;33mYou are now holding quarterstaff.\x1b[0m\r\n', 'latin1')
  );
  {
    const staffRow = () =>
      evaluate(`
      (() => {
        const row = [...document.querySelectorAll('.carried tbody tr')].find(
          (li) => li.querySelector('.what')?.innerText.trim() === 'quarterstaff'
        );
        if (!row) return 'no such row';
        const slot = row.querySelector('.slot');
        const how = slot?.classList.contains('inferred') ? 'realm' : 'listed';
        return \`\${row.dataset.equipped}|\${slot?.innerText.trim() ?? ''}|\${how}\`;
      })()
    `);
    const staff = await readUntil(staffRow, (staff) => staff === 'true|Weapon Hand|realm');
    check(
      staff === 'true|Weapon Hand|realm',
      'a slot no listing has named comes from the realm file, and says so',
      staff
    );
  }

  /*
   * The realm's own row number, on the row. The number MegaMUD printed and
   * the number the realm editor is indexed by, which this client has held
   * since the data was indexed and drew nowhere (todo 04).
   *
   * The expected figure is **asked of the realm** rather than typed here, for
   * the reason the shop room above is: a number in this file would be a second
   * copy of the world, stale the first time `build:world` ran. And it is
   * measured inside its own cell, like the quest row's chip -- the name column
   * clips with an ellipsis, so a figure that is in the DOM can still be drawn
   * entirely outside the column it belongs to.
   */
  {
    const expected = await evaluate(`
      (async () => {
        const found = await window.mudengine.lookup('${SESSION}', 'quarterstaff');
        const row = (found.items ?? []).find((item) => item.name === 'quarterstaff');
        return row === undefined ? '' : String(row.id);
      })()
    `);
    const drawn = await evaluate(`
      (() => {
        const row = [...document.querySelectorAll('.carried tbody tr')].find(
          (tr) => tr.querySelector('.what')?.innerText.trim() === 'quarterstaff'
        );
        const figure = row && row.querySelector('.entity-id');
        if (!figure) return JSON.stringify({ text: null });
        const cell = figure.closest('td');
        const f = figure.getBoundingClientRect();
        const c = cell.getBoundingClientRect();
        const scroller = row.closest('.table-scroller');
        return JSON.stringify({
          text: figure.innerText.trim(),
          width: Math.round(f.width),
          inside: f.left >= c.left - 1 && f.right <= c.right + 1,
          /*
           * The column it is drawn in is a fifth one on a 320px rail card,
           * and a table here never scrolls sideways -- the name column yields
           * with an ellipsis instead. This is the assertion that keeps that
           * true, and it is the reason the check is here rather than in a
           * unit test.
           */
          overflow: scroller ? scroller.scrollWidth - scroller.clientWidth : null
        });
      })()
    `);
    const figure = JSON.parse(String(drawn));
    check(
      String(expected).length > 0 &&
        figure.text === `#${expected}` &&
        figure.width > 0 &&
        figure.inside,
      'the pack draws the realm’s own number for a thing, inside its own column',
      JSON.stringify({ expected: String(expected), ...figure })
    );
    check(
      figure.overflow !== null && figure.overflow <= 0,
      'and the column it added does not make the pack scroll sideways',
      JSON.stringify(figure)
    );
  }

  /*
   * And putting one down takes it off the card, without an `i`.
   *
   * The listing annotates anything worn or wielded with the slot it is in and
   * the sentence reporting it put down does not, so every drop of something
   * equipped compared `quarterstaff (weapon hand)` against `quarterstaff`,
   * matched nothing, and left it on the card until the next listing — which is
   * the command the maintained list exists to make unnecessary.
   */
  liveSockets[0]?.write(Buffer.from('\x1b[0;33mYou dropped quarterstaff.\x1b[0m\r\n', 'latin1'));
  {
    // Its positive control is the check above: the quarterstaff was on the card
    // a moment ago, wearing the slot the realm file named for it.
    const carried = await readUntil(
      () => evaluate(`document.querySelector('.inventory-card')?.innerText ?? ''`),
      (carried) => !carried.includes('quarterstaff')
    );
    check(
      !carried.includes('quarterstaff'),
      'something put down leaves the card at once, without asking again',
      carried.slice(0, 200)
    );
    check(
      carried.includes('padded helm'),
      'and the rest of the kit stays where it was',
      carried.slice(0, 200)
    );
  }

  /*
   * A shop trip, captured from the live realm where a starter shop sells and
   * buys back for nothing. Both directions move the item without an `i`:
   *
   *     [HP=34]:bu quar
   *     You just bought quarterstaff for 0 copper farthings.
   *     [HP=34]:sell qua
   *     You sold quarterstaff for 0 copper farthings.
   */
  liveSockets[0]?.write(
    Buffer.from(
      '\x1b[0;33mYou just bought iron ration for 5 copper farthings.\x1b[0m\r\n',
      'latin1'
    )
  );
  await waitFor(async () =>
    (await evaluate(`document.querySelector('.inventory-card')?.innerText ?? ''`)).includes(
      'iron ration'
    )
  );
  check(
    (await evaluate(`document.querySelector('.inventory-card')?.innerText ?? ''`)).includes(
      'iron ration'
    ),
    'something bought is carried at once',
    (await evaluate(`document.querySelector('.inventory-card')?.innerText ?? ''`)).slice(0, 160)
  );

  liveSockets[0]?.write(
    Buffer.from('\x1b[0;33mYou sold iron ration for 2 copper farthings.\x1b[0m\r\n', 'latin1')
  );
  {
    // Its positive control is the check above: it was carried a moment ago.
    const carried = await readUntil(
      () => evaluate(`document.querySelector('.inventory-card')?.innerText ?? ''`),
      (carried) => !carried.includes('iron ration')
    );
    check(!carried.includes('iron ration'), 'and something sold is not', carried.slice(0, 160));
    // The shop has it, not the floor: that is the difference from a drop, and
    // getting it wrong shows an item in the room nobody there can pick up.
    const room = await evaluate(`document.querySelector('.room-card')?.innerText ?? ''`);
    check(!room.includes('iron ration'), 'nor left lying in the room', room.slice(0, 160));
  }

  // And can be put away again, which is what makes the rail a choice.
  await evaluate(`
    (() => {
      const card = document.querySelector('.inventory-card .card-close');
      if (card) card.click();
      return !!card;
    })()
  `);
  await waitFor(async () => !(await evaluate(`!!document.querySelector('.inventory-card')`)));
  check(
    !(await evaluate(`!!document.querySelector('.inventory-card')`)),
    'and closing it puts it away'
  );

  // Every card closes, not only the optional ones, and the way back is a
  // control at the top of the rail rather than only the palette.
  check(
    (await evaluate(
      `[...document.querySelectorAll('.rail .card')].every((c) => !!c.querySelector('.card-close'))`
    )) === true,
    'every card on the rail can be put away'
  );
  check(
    await evaluate(`!!document.querySelector('.card-picker')`),
    'and the rail offers the put-away ones back at its top'
  );
  /*
   * The put-away cards are one control and a list behind it (todo 02), not a
   * chip each: a rail ships with six cards away and every close adds one, so
   * the band grew into three rows of buttons above the instrument. The head
   * chip therefore has to be opened before a card can be picked out of it.
   */
  const openPicker = async () =>
    await evaluate(`
      (() => {
        const chip = document.querySelector('.card-picker [data-card-picker]');
        if (!chip) return false;
        chip.click();
        return true;
      })()
    `);
  check(await openPicker(), 'the put-away cards are behind one control at the head of the rail');
  await waitFor(async () => await evaluate(`!!document.querySelector('.picker-menu')`));
  check(
    await evaluate(`!!document.querySelector('.picker-menu')`),
    'and pressing it opens the list of them'
  );
  await evaluate(`
    (() => {
      const row = document.querySelector('.picker-menu .entry[data-card-chip="inventory"]');
      if (row) row.click();
      return !!row;
    })()
  `);
  await waitFor(async () => await evaluate(`!!document.querySelector('.inventory-card')`));
  check(await evaluate(`!!document.querySelector('.inventory-card')`), 'clicking one puts it back');
  check(
    !(await evaluate(`!!document.querySelector('.picker-menu')`)),
    'and the list closes behind it'
  );

  /*
   * And the other control on the row: a card brought out over the console
   * rather than onto the rail. Floating one had no affordance at all before —
   * it was reachable only by knowing the chip could be dragged there.
   */
  {
    check(await openPicker(), 'the list opens again');
    const floated = await readUntil(
      () =>
        evaluate(`
      (() => {
        const glyph = document.querySelector('.picker-menu [data-card-float-chip="reference"]');
        if (!glyph) return false;
        glyph.click();
        return true;
      })()
    `),
      (floated) => floated
    );
    check(floated, 'every row offers a way to open the card over the console');
    await waitFor(
      async () =>
        await evaluate(
          `!!document.querySelector('.float-layer [data-card-float="reference"] .reference-card')`
        )
    );
    check(
      await evaluate(
        `!!document.querySelector('.float-layer [data-card-float="reference"] .reference-card')`
      ),
      'and pressing it floats the card instead of docking it'
    );

    /*
     * A card is drawn large over the window and put back (user, 2026-12-06):
     * four fifths of the window each way, over everything else, and back in
     * the box it left. A rail card is put back with Escape, the floated one
     * with its close, which must not put the card away.
     */
    const enlargedBox = (card) =>
      evaluate(`(() => {
        const card = document.querySelector(${JSON.stringify(card)});
        if (!card) return null;
        const box = card.getBoundingClientRect();
        const top = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
        return {
          x: box.x, y: box.y, w: box.width, h: box.height,
          enlarged: card.dataset.cardEnlarged === 'true',
          onTop: card.contains(top),
          dimmed: document.elementFromPoint(4, 4)?.classList.contains('card-scrim') === true,
          view: { w: window.innerWidth, h: window.innerHeight }
        };
      })()`);
    const fourFifths = (box) =>
      box !== null &&
      Math.abs(box.w - box.view.w * 0.8) <= 1 &&
      Math.abs(box.h - box.view.h * 0.8) <= 1 &&
      Math.abs(box.x - box.view.w * 0.1) <= 1 &&
      Math.abs(box.y - box.view.h * 0.1) <= 1;
    const sameBox = (one, two) =>
      one !== null &&
      two !== null &&
      one.x === two.x &&
      one.y === two.y &&
      one.w === two.w &&
      one.h === two.h;
    const railCard = await evaluate(`(() => {
      // The map where it is on the rail, since it is the card the ask named.
      const cards = [...document.querySelectorAll('.rail-cell > .card[data-card]')].filter((each) =>
        each.querySelector('.card-action[data-action="enlarge"]')
      );
      const card = cards.find((each) => each.dataset.card === 'map') ?? cards[0];
      return card ? '.rail-cell > .card[data-card="' + card.dataset.card + '"]' : null;
    })()`);
    check(railCard !== null, 'a card on the rail has a button that draws it large');
    if (railCard !== null) {
      const before = await enlargedBox(railCard);
      await evaluate(
        `document.querySelector(${JSON.stringify(railCard)}).querySelector('.card-action[data-action="enlarge"]').click()`
      );
      const large = await readUntil(
        () => enlargedBox(railCard),
        (box) => box !== null && box.enlarged && fourFifths(box)
      );
      check(
        fourFifths(large),
        'an enlarged rail card takes four fifths of the window',
        JSON.stringify(large)
      );
      check(
        large?.onTop === true && large.dimmed,
        'it is drawn over everything else, with the window dimmed around it',
        JSON.stringify(large)
      );
      // A picture of it: what the card draws at that size is nothing a check here reads.
      await capture('smoke-enlarged.png', 'the enlarged card');
      await cdp('Input.dispatchKeyEvent', {
        type: 'keyDown',
        key: 'Escape',
        code: 'Escape',
        windowsVirtualKeyCode: 27
      });
      await cdp('Input.dispatchKeyEvent', {
        type: 'keyUp',
        key: 'Escape',
        code: 'Escape',
        windowsVirtualKeyCode: 27
      });
      const back = await readUntil(
        () => enlargedBox(railCard),
        (box) => box !== null && !box.enlarged && sameBox(box, before)
      );
      check(
        back !== null && !back.enlarged && sameBox(back, before) && !back.dimmed,
        'Escape puts it back in the box it left',
        JSON.stringify({ before, back })
      );
    }
    const floatCard = '[data-card-float="reference"] > .card';
    const floatBefore = await enlargedBox(floatCard);
    await evaluate(
      `document.querySelector('${floatCard} .card-action[data-action="enlarge"]')?.click()`
    );
    const floatLarge = await readUntil(
      () => enlargedBox(floatCard),
      (box) => box !== null && box.enlarged && fourFifths(box)
    );
    check(
      fourFifths(floatLarge) && floatLarge.onTop && floatLarge.dimmed,
      'a card over the console is enlarged the same way',
      JSON.stringify(floatLarge)
    );
    await evaluate(`document.querySelector('${floatCard} .card-close')?.click()`);
    const floatBack = await readUntil(
      () => enlargedBox(floatCard),
      (box) => box !== null && !box.enlarged && sameBox(box, floatBefore)
    );
    check(
      floatBack !== null && !floatBack.enlarged && sameBox(floatBack, floatBefore),
      'its close puts it back where it floated and does not put it away',
      JSON.stringify({ floatBefore, floatBack })
    );

    /*
     * A card stands in a window of its own (user, 2026-12-06), so it can be
     * left on another monitor. The window is a blank one the client draws
     * into, so what is checked is in that window's document: the card fills
     * it and is styled, its settings panel opens there and not in the
     * client's window, and the same button brings it back to where it
     * floated.
     */
    const floatCorner = () =>
      evaluate(`(() => {
        const box = document.querySelector('[data-card-float="reference"]')?.getBoundingClientRect();
        return box ? { x: box.x, y: box.y } : null;
      })()`);
    const floatedAt = await floatCorner();
    await evaluate(
      `document.querySelector('[data-card-float="reference"] .card-action[data-action="window"]')?.click()`
    );
    const outsideOf = `(() => {
      const key = Object.keys(localStorage).find(
        (each) =>
          each.startsWith('mudengine.layout.') &&
          (JSON.parse(localStorage.getItem(each)).floats ?? []).some(
            (float) => float.id === 'reference' && float.outside
          )
      );
      return key ? key.slice('mudengine.layout.'.length) : null;
    })()`;
    const owner = await readUntil(
      () => evaluate(outsideOf),
      (found) => found !== null
    );
    check(owner !== null, 'a card has a button that sends it to a window of its own', owner);
    // By name: asking for a window that is open hands back that window.
    const inWindow = (body) =>
      evaluate(`(() => {
        const view = window.open('', ${JSON.stringify(cardWindowName(owner ?? '', 'reference'))});
        const card = view?.document.querySelector('.card-window > .reference-card') ?? null;
        return (${body})(view, card);
      })()`);
    await waitFor(() => inWindow(`(view, card) => card !== null`));
    check(
      await inWindow(
        `(view, card) =>
          card !== null &&
          view !== window &&
          Math.round(card.getBoundingClientRect().width) === view.innerWidth &&
          Math.round(card.getBoundingClientRect().height) === view.innerHeight &&
          view.getComputedStyle(card).display === 'flex'`
      ),
      'the card is drawn in that window, fills it and wears the client styles'
    );
    check(
      !(await evaluate(`!!document.querySelector('[data-card-float="reference"]')`)),
      'and is no longer drawn over the console'
    );
    await inWindow(
      `(view, card) => card?.querySelector('.card-action[data-action="settings"]')?.click()`
    );
    await waitFor(() => inWindow(`(view) => !!view.document.querySelector('.card-settings')`));
    check(
      (await inWindow(`(view) => !!view.document.querySelector('.card-settings')`)) &&
        !(await evaluate(`!!document.querySelector('.card-settings')`)),
      'its settings panel opens in the window the card is in'
    );
    await inWindow(
      `(view, card) => card?.querySelector('.card-action[data-action="settings"]')?.click()`
    );
    await inWindow(
      `(view, card) => card?.querySelector('.card-action[data-action="window"]')?.click()`
    );
    await waitFor(() => evaluate(`!!document.querySelector('[data-card-float="reference"]')`));
    const backAt = await floatCorner();
    check(
      floatedAt !== null &&
        backAt !== null &&
        Math.abs(floatedAt.x - backAt.x) < 2 &&
        Math.abs(floatedAt.y - backAt.y) < 2,
      'the same button brings it back to where it floated',
      JSON.stringify({ floatedAt, backAt })
    );
    check((await evaluate(outsideOf)) === null, 'and the arrangement no longer has it outside');

    /*
     * And dragged out by its heading: the pointer goes on reporting past the
     * window's edge while its button is held, and a card let go there opens
     * in a window of its own, then comes back to where it was picked up.
     */
    const grip = await evaluate(`(() => {
      const box = document
        .querySelector('[data-card-float="reference"] header[data-grab]')
        ?.getBoundingClientRect();
      return box
        ? { x: box.x + box.width / 2, y: box.y + box.height / 2, edge: window.innerWidth }
        : null;
    })()`);
    const mouse = (type, x, y, buttons) =>
      cdp('Input.dispatchMouseEvent', {
        type,
        x,
        y,
        button: 'left',
        buttons,
        clickCount: 1,
        pointerType: 'mouse'
      });
    if (grip !== null) {
      await mouse('mousePressed', grip.x, grip.y, 1);
      await mouse('mouseMoved', grip.x + 40, grip.y, 1);
      await mouse('mouseMoved', grip.edge + 60, grip.y, 1);
      await mouse('mouseReleased', grip.edge + 60, grip.y, 0);
    }
    const draggedOut = await readUntil(
      () => evaluate(outsideOf),
      (found) => found !== null
    );
    check(
      grip !== null && draggedOut !== null,
      'a card dragged past the edge of the window and let go opens in a window of its own'
    );
    await waitFor(() => inWindow(`(view, card) => card !== null`));
    await inWindow(
      `(view, card) => card?.querySelector('.card-action[data-action="window"]')?.click()`
    );
    await waitFor(() => evaluate(`!!document.querySelector('[data-card-float="reference"]')`));
    const droppedBackAt = await floatCorner();
    check(
      floatedAt !== null &&
        droppedBackAt !== null &&
        Math.abs(floatedAt.x - droppedBackAt.x) < 2 &&
        Math.abs(floatedAt.y - droppedBackAt.y) < 2,
      'and brought back, it floats where it was picked up',
      JSON.stringify({ floatedAt, droppedBackAt })
    );

    // Put it back away, so the rail below here is the one every other check
    // was written against.
    await evaluate(`
      (() => {
        const close = document.querySelector('[data-card-float="reference"] .card-close');
        if (close) close.click();
        return !!close;
      })()
    `);
    await gone('[data-card-float="reference"]');
  }
  /*
   * And two cards over the console line up with each other (todo 02).
   *
   * The whole feature is geometry nobody can see until it happens, so this
   * drives the real gesture: two floats, one dragged until its top edge meets
   * the other's bottom edge, the indicator read *before* the release, and the
   * boxes read after it. The assertion that matters is the resize — a card
   * snapped below another takes its width — because a snap that only moved
   * the card would look right and be half the feature.
   */
  {
    const floatOne = async (id) => {
      await openPicker();
      await waitFor(async () => await evaluate(`!!document.querySelector('.picker-menu')`));
      await evaluate(`
        (() => {
          const glyph = document.querySelector('.picker-menu [data-card-float-chip=${JSON.stringify(id)}]');
          if (glyph) glyph.click();
          return !!glyph;
        })()
      `);
      await waitFor(
        async () =>
          await evaluate(`!!document.querySelector('[data-card-float=${JSON.stringify(id)}]')`)
      );
      return await evaluate(`!!document.querySelector('[data-card-float=${JSON.stringify(id)}]')`);
    };
    /*
     * A box, or nothing. Nothing rather than a throw: one missing selector
     * used to end the whole run at this line, taking eleven hundred unrelated
     * checks with it, and a check that fails says more than a stack does.
     */
    const boxOf = async (selector) =>
      JSON.parse(
        await evaluate(`
        (() => {
          const el = document.querySelector(${JSON.stringify(selector)});
          if (!el) return 'null';
          const b = el.getBoundingClientRect();
          return JSON.stringify({ x: b.left, y: b.top, w: b.width, h: b.height, bottom: b.bottom });
        })()
      `)
      );
    const NOWHERE = { x: 0, y: 0, w: 0, h: 0, bottom: 0 };
    const press = async (x, y) =>
      await cdp('Input.dispatchMouseEvent', {
        type: 'mousePressed',
        x,
        y,
        button: 'left',
        buttons: 1,
        clickCount: 1,
        pointerType: 'mouse'
      });
    const moveTo = async (x, y) => {
      await cdp('Input.dispatchMouseEvent', {
        type: 'mouseMoved',
        x,
        y,
        button: 'left',
        buttons: 1,
        pointerType: 'mouse'
      });
      await sleep(60);
    };
    const release = async (x, y) =>
      await cdp('Input.dispatchMouseEvent', {
        type: 'mouseReleased',
        x,
        y,
        button: 'left',
        buttons: 0,
        clickCount: 1,
        pointerType: 'mouse'
      });

    /*
     * Whichever two the picker is actually offering, and which actually draw:
     * a card with nothing to say yet renders nothing at all, and naming two by
     * hand made this check a statement about the Talk card's contents rather
     * than about snapping.
     */
    await openPicker();
    await waitFor(async () => await evaluate(`!!document.querySelector('.picker-menu')`));
    const offered = JSON.parse(
      await evaluate(`
      JSON.stringify(
        [...document.querySelectorAll('.picker-menu [data-card-float-chip]')]
          .map((chip) => chip.dataset.cardFloatChip)
      )
    `)
    );
    const floated = [];
    /*
     * Never the loop builder: it floats at the size made for drawing a loop
     * (`lift`'s `size`), most of the workspace, so a card dragged clear below
     * it meets the window's edge first. It became one of the two once the
     * Game Map card (2026-12-09) put away ahead of it moved the list along.
     */
    for (const id of offered.filter((one) => one !== 'builder')) {
      if (floated.length === 2) break;
      if (await floatOne(id)) floated.push(id);
    }
    check(
      floated.length === 2,
      'two cards can stand over the console at once',
      JSON.stringify({ offered, floated })
    );
    const [anchorId, movingId] = [floated[0] ?? 'none', floated[1] ?? 'none'];

    /*
     * Both are lifted into the middle of the workspace, one exactly over the
     * other, so the second is taken out from under the first before anything
     * is aimed at either.
     */
    const held = (await boxOf(`[data-card-float="${movingId}"] header[data-grab]`)) ?? NOWHERE;
    check(held.w > 0, 'and each offers its heading as the handle it is dragged by');
    const start = { x: held.x + held.w / 2, y: held.y + held.h / 2 };
    /*
     * Past the other's bottom edge by more than the snap reach, measured: a
     * fixed 260px landed inside that reach once the window was sized for a
     * 1920x1080 screen, and the card snapped onto the edge instead of
     * clearing it.
     */
    const lifted = (await boxOf(`[data-card-float="${anchorId}"]`)) ?? NOWHERE;
    const liftedOwn = (await boxOf(`[data-card-float="${movingId}"]`)) ?? NOWHERE;
    check(lifted.h > 0 && liftedOwn.h > 0, 'and both cards are drawn before one is moved');
    const clear = lifted.bottom - liftedOwn.y + 2 * SNAP_DISTANCE;
    await press(start.x, start.y);
    await moveTo(start.x, start.y + clear / 2);
    await moveTo(start.x, start.y + clear);
    await release(start.x, start.y + clear);
    await sleep(150);

    const anchorBox = (await boxOf(`[data-card-float="${anchorId}"]`)) ?? NOWHERE;
    const moved = (await boxOf(`[data-card-float="${movingId}"]`)) ?? NOWHERE;
    check(
      moved.y > anchorBox.bottom,
      'a card over the console is dragged clear of the one it was lifted onto',
      JSON.stringify({ anchorId, movingId, anchorBox, moved })
    );

    // Now back up, until its top edge is on the other's bottom edge.
    const grip = (await boxOf(`[data-card-float="${movingId}"] header[data-grab]`)) ?? NOWHERE;
    const from = { x: grip.x + grip.w / 2, y: grip.y + grip.h / 2 };
    const dy = anchorBox.bottom - moved.y;
    await press(from.x, from.y);
    await moveTo(from.x, from.y + dy / 2);
    await moveTo(from.x, from.y + dy);
    const indicator = await boxOf('.snap-indicator');
    check(
      indicator !== null,
      'holding one card at the edge of another shows where releasing would put it'
    );
    check(
      (await evaluate(
        `(document.querySelector('.snap-indicator')?.dataset.snapTo ?? '') + ':' +
         (document.querySelector('.snap-indicator')?.dataset.side ?? '')`
      )) === `${anchorId}:bottom`,
      'and says which card it is lining up with, and which of its edges'
    );
    check(
      indicator !== null && Math.abs(indicator.w - anchorBox.w) <= 2,
      'and the indicator is the size the card will take, not a bar on the seam'
    );
    await release(from.x, from.y + dy);
    await sleep(200);

    const snapped = (await boxOf(`[data-card-float="${movingId}"]`)) ?? NOWHERE;
    check(
      Math.abs(snapped.y - anchorBox.bottom) <= 2,
      'releasing it there snaps the card flush against that edge'
    );
    check(
      Math.abs(snapped.x - anchorBox.x) <= 2,
      'aligned with the edge it was snapped to, not left where the hand was'
    );
    check(
      Math.abs(snapped.w - anchorBox.w) <= 2,
      'and takes that card\u2019s width, which is what snapping below one means'
    );
    check(
      Math.abs(snapped.h - moved.h) <= 2,
      'and keeps its own height, which the side it was snapped to says nothing about'
    );

    for (const id of [movingId, anchorId]) {
      await evaluate(`
        (() => {
          const close = document.querySelector('[data-card-float=${JSON.stringify(id)}] .card-close');
          if (close) close.click();
          return !!close;
        })()
      `);
      await gone(`[data-card-float="${id}"]`);
    }
  }

  // Leave the rail as it was found.
  await evaluate(`
    (() => {
      const card = document.querySelector('.inventory-card .card-close');
      if (card) card.click();
      return true;
    })()
  `);
  await gone('.inventory-card');
}

// -------------------------------------- assert: a card rolls up to its heading
//
// todo 00: "only show its header with its name and relevant information".
//
// Geometry, not words, because nothing about the text changes when this
// regresses: a card that went on drawing its body at full height while the
// toggle reported itself rolled would satisfy every check written on labels.
// The positive control is the roll *down* at the end -- a card that failed to
// draw its body at all would pass "the body is gone" perfectly.
{
  check(
    (await evaluate(
      `[...document.querySelectorAll('.rail .card')].every((c) => !!c.querySelector('[data-action=\"roll\"]'))`
    )) === true,
    'every card on the rail carries the roll toggle in its heading'
  );

  const roomShape = async () =>
    JSON.parse(
      await evaluate(`
        (() => {
          const card = document.querySelector('.room-card');
          if (!card) return 'null';
          const body = card.querySelector('.body');
          const head = card.querySelector('header h2');
          return JSON.stringify({
            height: Math.round(card.getBoundingClientRect().height),
            body: body ? Math.round(body.getBoundingClientRect().height) : -1,
            heading: head ? head.innerText.replace(/\\s+/g, ' ').trim() : '',
            rolled: card.getAttribute('data-rolled') === 'true',
            // The one control that must never fold: a rolled card whose close
            // had gone behind a kebab drawn off its own bottom edge would be a
            // card nobody could put away.
            close: !!card.querySelector('.card-close')
          });
        })()
      `)
    );

  const whole = await roomShape();
  check(
    whole !== null && whole.body > 0 && whole.rolled === false,
    'the Room card is drawn whole to begin with',
    JSON.stringify(whole)
  );
  const pressRoll = async () =>
    await evaluate(`
      (() => {
        const roll = document.querySelector('.room-card [data-action=\"roll\"]');
        if (!roll) return false;
        roll.click();
        return true;
      })()
    `);
  check(await pressRoll(), 'and the toggle in its heading can be pressed');
  const rolled = await readUntil(roomShape, (rolled) => rolled !== null && rolled.rolled === true);
  if (rolled !== null && whole !== null) {
    check(rolled.rolled === true, 'the card says it is rolled', JSON.stringify(rolled));
    check(rolled.body <= 0, 'and its body is no longer drawn', JSON.stringify(rolled));
    check(
      rolled.height < whole.height,
      'and the card itself is shorter than it was',
      `${rolled.height} < ${whole.height}`
    );
    // "its name and relevant information": the heading is the whole point of
    // rolling a card up rather than putting it away.
    check(
      rolled.heading.length > 0 && rolled.heading === whole.heading,
      'while its name stays on screen',
      `${JSON.stringify(rolled.heading)} vs ${JSON.stringify(whole.heading)}`
    );
    check(rolled.close, 'and it can still be put away', JSON.stringify(rolled));
  }

  /*
   * Scrolled into view before the shutter, because a capture named for a thing
   * it does not show is worse than none: the first run of this put the rolled
   * card below the fold and the picture showed three ordinary cards. The
   * assertions above are geometric and passed either way -- which is the exact
   * shape the pack's own `looked like a form` capture exists to catch.
   *
   * **And scrolled back**, which the first attempt at this did not do: the rail
   * is a scroller and every drag below here measures the cards in it, so a
   * harness that leaves it halfway down changes what those drags are aimed at.
   * It cost three failures and a crash a hundred checks later, which is the
   * "leave the rail as it was found" rule this file already keeps twice.
   */
  const railTop = Number(
    await evaluate(`
      (() => {
        const rail = document.querySelector('.rail');
        const card = document.querySelector('.room-card');
        const was = rail ? rail.scrollTop : 0;
        if (card) card.scrollIntoView({ block: 'center' });
        return String(was);
      })()
    `)
  );
  await painted();
  await capture('smoke-card-rolled.png', 'the Room card rolled up to its heading');
  await evaluate(`
    (() => {
      const rail = document.querySelector('.rail');
      if (rail) rail.scrollTop = ${Number.isFinite(railTop) ? railTop : 0};
      return true;
    })()
  `);
  // The card being rolled is the state this presses out of, and `pressRoll` is
  // an **action**: a probe that pressed it would toggle it twice and leave it
  // exactly where it started.
  await waitFor(async () => (await roomShape())?.rolled === true);

  check(await pressRoll(), 'the toggle presses back the other way');
  const again = await readUntil(
    () => roomShape(),
    (again) => again !== null && again.rolled === false && again.body > 0
  );
  if (again !== null && whole !== null) {
    check(
      again.rolled === false && again.body > 0 && again.height === whole.height,
      'and the whole card comes back at the height it had',
      JSON.stringify(again)
    );
  }
}

// ------------------------- assert: a card with its own scroll region rolls too
//
// todo 00, 2026-09-06: the check above rolls the **Room** card, whose shown
// face is a readout, so its body carries no `.paned` -- and `.card >
// .body.paned` is the rule that beat `display: none` on source order at equal
// specificity. Every paned card on the rail therefore went on drawing a sliver
// of its body under the heading (the Reference card, in the report's
// screenshot) while this file reported the feature working.
//
// Found by *kind*, not by name: which cards ship on the rail is a layout
// decision that has already moved twice, and a check pinned to `.reference-card`
// would go quiet the day Reference moved to `DEFAULT_AWAY` rather than failing.
{
  const panedId = await evaluate(`
    (() => {
      const body = document.querySelector('.rail .card > .body.paned');
      const card = body ? body.closest('.card') : null;
      return card ? card.getAttribute('data-card') || '' : '';
    })()
  `);
  check(panedId.length > 0, 'the rail has a card that keeps its own scroll region', panedId);

  if (panedId.length > 0) {
    const sel = `.rail .card[data-card=${JSON.stringify(panedId)}]`;
    const shape = async () =>
      JSON.parse(
        await evaluate(`
          (() => {
            const card = document.querySelector(${JSON.stringify(sel)});
            if (!card) return 'null';
            const body = card.querySelector('.body');
            return JSON.stringify({
              body: body ? Math.round(body.getBoundingClientRect().height) : -1,
              paned: body ? body.classList.contains('paned') : false,
              rolled: card.getAttribute('data-rolled') === 'true'
            });
          })()
        `)
      );
    const press = async () =>
      await evaluate(`
        (() => {
          const roll = document.querySelector(${JSON.stringify(`${sel} [data-action="roll"]`)});
          if (!roll) return false;
          roll.click();
          return true;
        })()
      `);

    // The positive control: it is paned, and it is drawn, before anything is
    // pressed. Without it "the body is gone" passes for a card that never drew
    // one -- the same trap the Room card's own roll check records.
    const open = await shape();
    check(
      open !== null && open.paned === true && open.body > 0 && open.rolled === false,
      'and it is drawn whole, with its own scroller, to begin with',
      JSON.stringify(open)
    );

    check(await press(), 'its heading toggle can be pressed');
    const shut = await readUntil(
      () => shape(),
      (shut) => shut !== null && shut.rolled === true && shut.body <= 0
    );
    check(
      shut !== null && shut.rolled === true && shut.body <= 0,
      'and a paned body is not drawn either -- no sliver under the heading',
      JSON.stringify(shut)
    );

    // Left as it was found: every drag below here measures the cards in the
    // rail, and a card left rolled changes what those drags are aimed at.
    check(await press(), 'and it rolls back down');
    const back = await readUntil(
      () => shape(),
      (back) => back !== null && back.rolled === false && back.body > 0
    );
    check(
      back !== null && back.rolled === false && back.body > 0,
      'with its body back',
      JSON.stringify(back)
    );
  }
}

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
const boxOf = async (selector) =>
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
const drag = async (from, to, until = null) => {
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

/**
 * The gap the client opens where a drop would land — `drag`'s wait, named.
 *
 * The drop target is drawn before it is committed (`useCardDrag`: "releasing
 * never does something the player was not already looking at"), so the gap in
 * a lane *is* the statement that releasing now lands there. Waiting on it is
 * what the docked strips need: they mount mid-gesture, and a lane that was not
 * there when the last move measured cannot be dropped into.
 */
const gapIn = (selector) => async () =>
  evaluate(`!!document.querySelector(${JSON.stringify(`${selector} > .rail-slot`)})`);

/**
 * And the other drop: no lane has opened a gap, so releasing floats the card.
 *
 * The ghost is the positive control. *No gap anywhere* is true before the
 * gesture starts as well as during it, so on its own it would be a wait that
 * returns instantly and proves nothing; the ghost is only drawn once the drag
 * is live and the card is not already a float.
 */
const willFloat = async () =>
  evaluate(`!!document.querySelector('.drag-ghost') && !document.querySelector('.rail-slot')`);

/*
 * The toolbar, which is the one card whose shipped home is a *strip*.
 *
 * Checked here rather than left to the unit tests because the failure this
 * guards against is not one a unit test can see: the tab rail shipped complete
 * and tested and then did not appear, because the layout the client actually
 * loaded put it somewhere else. A card nobody can find is a card that was
 * never built, and this one ships in a lane nothing else uses.
 *
 * The press is the other half. Every button sets one boolean through the
 * profile store, which pushes the change before it writes the character's own
 * YAML, with the fallback poll an hour away; its failure mode (the button
 * springs back) looks exactly like a broken control.
 */
{
  const toolbar = await evaluate(`
    (() => {
      const card = document.querySelector('.dock-above [data-card="toolbar"]');
      if (!card) return JSON.stringify({ found: false });
      const box = card.getBoundingClientRect();
      return JSON.stringify({
        found: true,
        height: Math.round(box.height),
        keys: card.querySelectorAll('.toolbar-key:not(.toolbar-more)').length,
        picker: !!card.querySelector('.toolbar-more')
      });
    })()
  `);
  const bar = JSON.parse(toolbar);
  check(bar.found === true, 'the toolbar ships docked above the console', toolbar);
  // One icon high, whatever the strip has been dragged to: a toolbar with
  // empty space under it is not a taller toolbar.
  check(bar.height > 0 && bar.height < 80, 'and is one row high, not a card', toolbar);
  check(bar.keys > 0 && bar.picker === true, 'with buttons on it and a way to pick more', toolbar);

  /*
   * Press one and watch it stay pressed.
   *
   * **Retaliate When Attacked**, by name and never "whichever one is lit":
   * the dial is a toggle on this row too, and a check that pressed the first
   * lit button would disconnect the character every run. It is also the right
   * switch to test with — on by default within auto-combat, so the press turns something
   * *off*, which cannot be confused with a control that does nothing because
   * the value already was what it asked for.
   *
   * Found by the switch's id, never its words: those are the dictionary's
   * (`toolbar.retaliate`) to reword.
   */
  const KEY = '.dock-above [data-card="toolbar"] .toolbar-key[data-button="retaliate"]';
  const litBefore = await evaluate(`
    (() => {
      const key = document.querySelector(${JSON.stringify(KEY)});
      return key ? String(key.getAttribute('aria-pressed')) : 'gone';
    })()
  `);
  check(litBefore === 'true', 'a switch the character has on is drawn lit', litBefore);
  await evaluate(`(document.querySelector(${JSON.stringify(KEY)}).click(), true)`);
  /*
   * The press goes through `SettingsEditor` to the profile store, which owns
   * the value and the file: the one source of truth for whether this
   * character fights on its own, pushed back to the button with no poll.
   */
  const litAfter = await readUntil(
    () =>
      evaluate(`
    (() => {
      const key = document.querySelector(${JSON.stringify(KEY)});
      return key ? String(key.getAttribute('aria-pressed')) : 'gone';
    })()
  `),
    (litAfter) => litAfter === 'false'
  );
  check(litAfter === 'false', 'and pressing it turns it off and it stays off', litAfter);
  // Put it back, so nothing below this point inherits a character that has
  // stopped hitting back.
  await evaluate(`(document.querySelector(${JSON.stringify(KEY)}).click(), true)`);
  /*
   * Back on, and the button says so rather than a second and a half saying it
   * for us: the profile store's change is what lights it, which is exactly
   * what the picture below is of.
   */
  await readUntil(
    () =>
      evaluate(`
        (() => {
          const key = document.querySelector(${JSON.stringify(KEY)});
          return key ? String(key.getAttribute('aria-pressed')) : 'gone';
        })()
      `),
    (lit) => lit === 'true'
  );
  await painted();
  await capture('smoke-toolbar.png', 'the toolbar docked above the console');
}

/*
 * The three bands across the top of the window are one band.
 *
 * The rail head (the gear and *New character*), the toolbar strip over the
 * console, and the chips offering the put-away cards back. They are three
 * separate components in three grid areas, so nothing but geometry can say
 * whether they agree -- and they did not: the head was its content's height,
 * the chips were a chip's, and the toolbar was a control plus a full card's
 * padding either side, half again as tall as either.
 *
 * The *height* is the claim that holds whichever edge the tab rail takes.
 * Whether the three also start on the same line depends on that edge -- with
 * the rail across the top it is a row of its own, above the other two -- so
 * the shared-line check belongs with the placement checks further down, which
 * drive the rail onto a side. Read off the real boxes, with a positive control
 * first: all three must be *found* and non-empty, or a band that failed to
 * render would satisfy "the heights agree" perfectly.
 */
const bandBoxes = async () =>
  JSON.parse(
    await evaluate(`
      (() => {
        const box = (selector) => {
          const el = document.querySelector(selector);
          if (!el) return null;
          const b = el.getBoundingClientRect();
          return { top: Math.round(b.top), bottom: Math.round(b.bottom),
                   height: Math.round(b.height) };
        };
        return JSON.stringify({
          head: box('.tab-rail .rail-head'),
          toolbar: box('.dock-above [data-card="toolbar"]'),
          chips: box('.card-picker .chip')
        });
      })()
    `)
  );

/** One device pixel of tolerance for sub-pixel layout; more is a drift. */
const agree = (rows, pick) => Math.max(...rows.map(pick)) - Math.min(...rows.map(pick)) <= 1;

{
  const bands = await bandBoxes();
  const rows = [bands.head, bands.toolbar, bands.chips];
  const drawn = rows.every((row) => row !== null && row.height > 0);
  check(
    drawn,
    'the rail head, the toolbar and the put-away chips are all drawn',
    JSON.stringify(bands)
  );
  if (drawn) {
    check(
      agree(rows, (r) => r.height),
      'and are all one band tall',
      JSON.stringify(bands)
    );
  }
}

/*
 * The tab rail takes either side, and the card rail takes the other.
 *
 * `ui.tabs: right` is not a rotation of the rail -- it mirrors the whole
 * workspace, and the two halves of that are easy to get separately wrong. The
 * grid areas can swap while the *handles* do not, which is what happens when a
 * splitter's grid area is keyed on which way it grows its pane rather than on
 * which pane it belongs to: both rails land on the right sides and each is
 * resized by the other's handle.
 *
 * Driven through the palette because that is the surface a person reaches for,
 * and it is one command in all three states. The rail is put back across the
 * top at the end, which is what the options file for this run asks for and what
 * every check below here was written against.
 */
{
  const side = () => evaluate(`document.querySelector('.workspace')?.dataset.tabs ?? ''`);
  /** Opens the palette, types `query` and presses the row `id`. */
  const pressCommand = async (query, id) => {
    await evaluate(`(document.querySelector('.status-rail .kbd-hint').click(), true)`);
    await paletteReady();
    await evaluate(`
      (() => {
        const el = document.querySelector('.palette input');
        if (!el) return false;
        const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set;
        set.call(el, ${JSON.stringify(query)});
        el.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
      })()
    `);
    // The row listed; the click below is a gesture and stays outside the wait.
    const row = `.palette li[data-command="${id}"]`;
    await waitFor(async () => evaluate(`!!document.querySelector('${row}')`));
    return evaluate(`
      (() => {
        const row = document.querySelector('${row}');
        if (!row) return false;
        row.click();
        return true;
      })()
    `);
  };
  const cycleTabs = async () => {
    const was = await side();
    const clicked = await pressCommand('tabs', 'tabside');
    /*
     * The side changes at once; the grid then *animates* its column tracks and
     * the console re-fits, which goes out over NAWS. So: wait for the thing
     * that changed, then for the boxes to stop moving. Measuring during the
     * transition reads a rail half way across the window.
     */
    await readUntil(side, (now) => now !== was);
    await stable(layout);
    return String(clicked) === 'true';
  };

  /** Where each pane and each handle actually is, in one read. */
  const layout = async () =>
    JSON.parse(
      await evaluate(`
        (() => {
          const box = (selector) => {
            const el = document.querySelector(selector);
            if (!el) return null;
            const b = el.getBoundingClientRect();
            return { left: Math.round(b.left), right: Math.round(b.right),
                     width: Math.round(b.width) };
          };
          return JSON.stringify({
            side: document.querySelector('.tab-rail')?.dataset.side ?? null,
            railSide: document.querySelector('.workspace')?.dataset.railSide ?? null,
            tabs: box('.workspace > .tab-rail'),
            rail: box('.workspace > .rail'),
            tabSplit: box('.splitter[data-pane="tabs"]'),
            railSplit: box('.splitter[data-pane="rail"]'),
            console: box('.terminal-stack')
          });
        })()
      `)
    );

  const placed = (l) =>
    l.tabs !== null &&
    l.rail !== null &&
    l.console !== null &&
    l.tabs.width > 0 &&
    l.rail.width > 0;

  // top -> right. The cards keep their own side (`ui.cards`, right): the tab
  // rail takes the window's edge and the cards sit between it and the console,
  // each rail's own handle in its own gap.
  check(await cycleTabs(), 'the palette offers one command for where the tabs go');
  const mirrored = await layout();
  check(
    mirrored.side === 'right' && mirrored.railSide === 'right',
    'and it puts the tabs on the right with the cards staying on the right',
    JSON.stringify(mirrored)
  );
  check(placed(mirrored), 'both rails are drawn and have width', JSON.stringify(mirrored));
  if (placed(mirrored)) {
    check(
      mirrored.rail.left >= mirrored.console.right && mirrored.tabs.left >= mirrored.rail.right,
      'the console stays left, then the cards, then the tabs at the edge',
      JSON.stringify(mirrored)
    );
    /*
     * The half a swapped grid area alone would not catch. Each handle has to
     * be in the gap beside its own pane, or dragging it resizes nothing it is
     * next to (todo 09).
     */
    check(
      mirrored.tabSplit !== null &&
        mirrored.tabSplit.left >= mirrored.rail.right &&
        mirrored.tabSplit.right <= mirrored.tabs.left &&
        mirrored.railSplit !== null &&
        mirrored.railSplit.left >= mirrored.console.right &&
        mirrored.railSplit.right <= mirrored.rail.left,
      'and each handle sits in the gap beside its own pane',
      JSON.stringify(mirrored)
    );
  }

  // right -> left. The shipped arrangement, and the one the three top bands
  // can be measured against: across the top the head is a row of its own.
  check(await cycleTabs(), 'pressing it again brings the tabs back to the left');
  const sided = await layout();
  check(
    sided.side === 'left' && sided.railSide === 'right',
    'with the cards back on the right',
    JSON.stringify(sided)
  );
  if (placed(sided)) {
    check(
      sided.tabs.right <= sided.console.left && sided.rail.left >= sided.console.right,
      'the console sits between them the other way round',
      JSON.stringify(sided)
    );
  }

  // The cards on their own: with the tabs left, the cards go left too and sit
  // between the tabs and the console. Pressed again, they come back.
  const swapCards = async () => {
    const was = (await layout()).railSide;
    const clicked = await pressCommand('cards', 'cardside');
    await readUntil(
      async () => (await layout()).railSide,
      (now) => now !== was
    );
    await stable(layout);
    return String(clicked) === 'true';
  };
  check(await swapCards(), 'the palette moves the cards to the other side on their own');
  const sameSide = await layout();
  check(
    sameSide.side === 'left' && sameSide.railSide === 'left',
    'and the tabs stay where they were',
    JSON.stringify(sameSide)
  );
  if (placed(sameSide)) {
    check(
      sameSide.tabSplit !== null &&
        sameSide.railSplit !== null &&
        sameSide.tabs.right <= sameSide.tabSplit.left &&
        sameSide.tabSplit.right <= sameSide.rail.left &&
        sameSide.rail.right <= sameSide.railSplit.left &&
        sameSide.railSplit.right <= sameSide.console.left,
      'the tabs take the edge, then the cards, then the console, each handle in its own gap',
      JSON.stringify(sameSide)
    );
  }
  check(await swapCards(), 'pressing it again puts the cards back on the right');
  {
    // Measured with the rail at its top, where its head is drawn.
    await evaluate(`(document.querySelector('.rail').scrollTop = 0, true)`);
    const beside = await bandBoxes();
    const three = [beside.head, beside.toolbar, beside.chips];
    const all = three.every((row) => row !== null && row.height > 0);
    check(
      all,
      'the head, the toolbar and the chips are all drawn beside each other',
      JSON.stringify(beside)
    );
    if (all) {
      check(
        agree(three, (r) => r.top),
        'and the three bands start on one line',
        JSON.stringify(beside)
      );
      check(
        agree(three, (r) => r.bottom),
        'and end on it',
        JSON.stringify(beside)
      );
    }
  }
  await capture('smoke-tabs-left.png', 'the tab rail down the left, cards on the right');

  /*
   * Auto-hide (`ui.tabsAutoHide`): the rail is clipped to a column at the
   * window's edge holding the mark and each tab's circle, opens over the
   * console when the pointer is on the column and closes when it leaves, and
   * the console never moves while it does. Open or closed is read by what the
   * pointer would hit just past the column, since the clip is the hit area.
   */
  {
    const hiding = () => evaluate(`document.querySelector('.workspace')?.dataset.tabsHide ?? ''`);
    const shown = () =>
      evaluate(`(() => {
        const rail = document.querySelector('.workspace > .tab-rail');
        const tab = rail?.querySelector('.tab');
        const stack = document.querySelector('.terminal-stack');
        if (!tab || !stack) return 'none';
        const t = tab.getBoundingClientRect();
        const hit = document.elementFromPoint(
          stack.getBoundingClientRect().left + 30,
          t.top + t.height / 2
        );
        return rail.contains(hit) ? 'visible' : 'hidden';
      })()`);
    const circles = async () =>
      JSON.parse(
        String(
          await evaluate(`JSON.stringify((() => {
            const box = (el) => {
              const b = el.getBoundingClientRect();
              return { left: b.left, top: b.top, width: b.width, height: b.height,
                       x: b.left + b.width / 2, y: b.top + b.height / 2 };
            };
            const mark = document.querySelector('.tab-rail .rail-head > .app-mark');
            return {
              mark: mark ? box(mark) : null,
              tabs: [...document.querySelectorAll('.tab-rail .tab')].map((tab) => {
                const circle = tab.querySelector(':scope > .char-badge');
                return { tab: box(tab), circle: circle ? box(circle) : null };
              })
            };
          })())`)
        )
      );
    const pointAt = (x, y) =>
      cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, pointerType: 'mouse' });
    check(
      String(await pressCommand('hide', 'tabsautohide')) === 'true',
      'the palette offers auto-hide for the tabs down a side'
    );
    check((await readUntil(hiding, (now) => now === 'true')) === 'true', 'and it turns on');
    const tucked = await stable(layout);
    check(
      (await readUntil(shown, (now) => now === 'hidden')) === 'hidden' &&
        tucked.console.left < (sided.console?.left ?? 0),
      'the tabs close to a column of circles and the console takes their track',
      JSON.stringify(tucked)
    );
    const closed = await circles();
    const inColumn = (b) => b !== null && b.left >= tucked.tabs.left && b.x < tucked.console.left;
    check(
      closed.tabs.length > 0 && closed.tabs.every((entry) => inColumn(entry.circle)),
      'and the column holds the circle of every tab',
      JSON.stringify({ closed, console: tucked.console })
    );
    check(
      inColumn(closed.mark) &&
        closed.mark.top + closed.mark.height <= closed.tabs[0].circle.top &&
        Math.abs(closed.mark.width - closed.tabs[0].circle.width) <= 1,
      'with the mark above them, the size of a circle',
      JSON.stringify(closed)
    );
    // The column is the tab track's width at the rail's left edge.
    const columnMiddle =
      tucked.tabs.left +
      Number.parseFloat(
        String(
          await evaluate(
            `getComputedStyle(document.querySelector('.workspace')).gridTemplateColumns`
          )
        )
      ) /
        2;
    check(
      [closed.mark, ...closed.tabs.map((entry) => entry.circle)].every(
        (b) => b !== null && Math.abs(b.x - columnMiddle) <= 1
      ),
      'and the mark and every circle on one line down the middle of the column',
      JSON.stringify({ columnMiddle, closed })
    );
    check(
      closed.tabs.every(
        (entry) =>
          entry.circle !== null &&
          Math.abs(entry.circle.y - (entry.tab.top + entry.tab.height / 2)) <= 1 &&
          Math.abs(entry.tab.height - closed.tabs[0].tab.height) <= 1
      ),
      'each circle centred on its tab, and every tab one height, so they step evenly',
      JSON.stringify(closed.tabs)
    );
    /*
     * A BBS group (`.tab-group`): the box the open rail draws would be cut in
     * half by the clip, so the column draws a capsule on the circles instead.
     * It changes in step with the clip's close, which waits
     * `--delay-tabs-hide`, so this waits for it before reading the drawing.
     * A pseudo-element has no rect: the capsule's box is the group's rect
     * plus its computed `left` (its centre, `translate: -50%`) and `width`.
     */
    // A `color-mix` at 0% computes as `color(srgb 0 0 0 / 0)`, not `rgba(...)`.
    const unseen = (colour) => /^rgba\(.*,\s*0\)$|\/\s*0\)$/.test(colour);
    const groupDrawing = () =>
      evaluate(`JSON.stringify((() => {
        const group = document.querySelector('.tab-rail .tab-group');
        if (!group) return null;
        const own = getComputedStyle(group);
        const capsule = getComputedStyle(group, '::before');
        const box = group.getBoundingClientRect();
        const scroller = group.closest('.tabs').getBoundingClientRect();
        const circle = group.querySelector('.tab > .char-badge').getBoundingClientRect();
        const mid = box.left + Number.parseFloat(capsule.left);
        const width = Number.parseFloat(capsule.width);
        return {
          open: getComputedStyle(group.closest('.tab-rail')).getPropertyValue('--rail-open').trim(),
          background: own.backgroundColor,
          capsule: Number(capsule.opacity),
          left: mid - width / 2,
          right: mid + width / 2,
          mid,
          circle: circle.left + circle.width / 2,
          scroller: { left: scroller.left, right: scroller.right }
        };
      })())`).then((text) => JSON.parse(String(text)));
    const capsule = await readUntil(groupDrawing, (now) => now !== null && now.open === '0');
    check(
      capsule !== null &&
        capsule.open === '0' &&
        capsule.capsule === 1 &&
        unseen(capsule.background) &&
        capsule.left >= capsule.scroller.left - 0.5 &&
        capsule.right <= tucked.console.left + 0.5 &&
        capsule.right - capsule.left > closed.tabs[0].circle.width &&
        Math.abs(capsule.mid - capsule.circle) <= 1,
      'and a BBS group is a capsule on the circles, inside the column, with no box behind it',
      JSON.stringify(capsule)
    );
    await capture('smoke-tabs-hidden.png', 'the tab rail hidden down to its column of circles');
    const middle = Math.round(
      Number(
        await evaluate(`document.querySelector('.terminal-stack').getBoundingClientRect().top`)
      ) + 100
    );
    const columnX = Math.round(closed.tabs[0].circle.x);
    await pointAt(columnX, middle);
    const out = await readUntil(shown, (now) => now === 'visible');
    const over = await stable(layout);
    check(out === 'visible', 'the pointer on the column brings the tabs out', String(out));
    check(
      over.tabs !== null && over.tabs.right > tucked.console.left + 100,
      'over the console',
      JSON.stringify(over)
    );
    const opened = await circles();
    check(
      opened.tabs.every(
        (entry, i) =>
          entry.circle !== null &&
          entry.circle.y > entry.tab.top &&
          entry.circle.y < entry.tab.top + entry.tab.height &&
          Math.abs(entry.circle.x - closed.tabs[i].circle.x) <= 1 &&
          Math.abs(entry.circle.y - closed.tabs[i].circle.y) <= 1
      ),
      'and each circle stays where it was, level with its own tab',
      JSON.stringify({ closed: closed.tabs, opened: opened.tabs })
    );
    const boxed = await readUntil(groupDrawing, (now) => now !== null && now.open === '1');
    check(
      boxed !== null && boxed.open === '1' && boxed.capsule === 0 && !unseen(boxed.background),
      'and opened, the BBS group is its box again, with no capsule',
      JSON.stringify(boxed)
    );
    check(
      over.console.left === tucked.console.left && over.console.width === tucked.console.width,
      'and the console keeps its place and width',
      JSON.stringify({ tucked: tucked.console, over: over.console })
    );
    // Past the flyout's far edge: it lies over the console's left half.
    await pointAt(tucked.console.left + tucked.console.width - 10, middle);
    check(
      over.tabs.left + over.tabs.width < tucked.console.left + tucked.console.width - 10,
      'and leaves the far side of the console uncovered',
      JSON.stringify({ tabs: over.tabs, console: tucked.console })
    );
    check(
      (await readUntil(shown, (now) => now === 'hidden')) === 'hidden',
      'the pointer leaving puts them away again'
    );

    /*
     * A circle is a handle (the user, 2026-11-18): the grip is outside the
     * column, so the circle is what is dragged there. A press that does not
     * travel is still the click that shows a character.
     */
    {
      const railIds = () =>
        evaluate(
          `[...document.querySelectorAll('.tab-rail .tab[data-session]')].map((tab) => tab.dataset.session).join('|')`
        );
      const showing = () =>
        evaluate(
          `document.querySelector('.tab-rail .tab[data-active="true"]')?.dataset.session ?? ''`
        );
      const [upper, lower] = closed.tabs;
      const above = { x: upper.circle.x, y: upper.tab.top + 2 };
      const before = String(await railIds());
      const shownBefore = String(await showing());
      const [head, next, ...rest] = before.split('|');
      const swapped = [next, head, ...rest].join('|');
      await drag(lower.circle, above, gapIn('.tab-rail .tabs'));
      const after = await readUntil(railIds, (now) => now === swapped);
      check(
        after === swapped,
        'a circle dragged up the hidden column moves its character up the rail',
        JSON.stringify({ before, after })
      );
      check(
        String(await showing()) === shownBefore,
        'and the release shows no other character',
        String(await showing())
      );
      await drag(lower.circle, above, gapIn('.tab-rail .tabs'));
      check(
        (await readUntil(railIds, (now) => now === before)) === before,
        'and dragged again it goes back',
        String(await railIds())
      );
      const other = shownBefore === head ? next : head;
      const circleOf = (id) => (id === head ? upper.circle : lower.circle);
      // Dropped back on its own tab: the release lands on the tab, and the
      // click that follows it must not show the character. The click is
      // counted ahead of the client's own listener, and waited for.
      await evaluate(
        `window.__circleClicks = 0; window.addEventListener('click', () => { window.__circleClicks += 1; }, { capture: true, once: true }); 1`
      );
      let lifted = false;
      await drag(
        circleOf(other),
        { x: circleOf(other).x, y: circleOf(other).y + 10 },
        async () =>
          (lifted ||= Boolean(await evaluate(`!!document.querySelector('.tab[data-dragging]')`)))
      );
      const clicked = await readUntil(
        () => evaluate(`window.__circleClicks`),
        (count) => count === 1
      );
      check(
        lifted && clicked === 1,
        'a circle dragged and dropped on its own tab is followed by a click',
        JSON.stringify({ lifted, clicked })
      );
      check(
        String(await showing()) === shownBefore && String(await railIds()) === before,
        'which moves nothing and shows no other character',
        JSON.stringify({ showing: await showing(), order: await railIds() })
      );
      await drag(circleOf(other), circleOf(other));
      check(
        (await readUntil(showing, (now) => now === other)) === other,
        'a press on a circle that does not travel shows that character',
        String(await showing())
      );
      await drag(circleOf(shownBefore), circleOf(shownBefore));
      check(
        (await readUntil(showing, (now) => now === shownBefore)) === shownBefore,
        'and a press on the first one shows it again',
        String(await showing())
      );
      await pointAt(tucked.console.left + tucked.console.width - 10, middle);
      await readUntil(shown, (now) => now === 'hidden');
    }
    check(
      String(await pressCommand('hide', 'tabsautohide')) === 'true' &&
        (await readUntil(hiding, (now) => now === '')) === '',
      'and the palette turns auto-hide off'
    );
    await stable(layout);
  }

  // left -> top, which is what the options file for this run asks for and what
  // everything below was written against.
  check(await cycleTabs(), 'and again puts them back across the top');
  const restored = await layout();
  check(
    restored.side === 'top',
    'the rail is back where the options file put it',
    JSON.stringify(restored)
  );
}

{
  const railOrder = async () =>
    JSON.parse(
      await evaluate(
        `JSON.stringify([...document.querySelectorAll('.rail [data-card]')].map((c) => c.dataset.card))`
      )
    );

  /*
   * The rail is a grid of square cells (todo 09): every card stands on whole
   * cells, where it was put, and no two share one. Read off the laid-out
   * boxes against the grid's own corner, so what is asserted is what is on
   * screen, not what the layout says it drew.
   */
  const grid = async () =>
    JSON.parse(
      await evaluate(`
        (() => {
          const grid = document.querySelector('.rail-grid');
          if (!grid) return 'null';
          const style = getComputedStyle(grid);
          const cell = parseFloat(style.getPropertyValue('--grid-cell'));
          const g = grid.getBoundingClientRect();
          const rail = grid.parentElement;
          const cards = [...grid.querySelectorAll(':scope > .rail-cell')].map((c) => {
            const b = c.getBoundingClientRect();
            return {
              id: c.dataset.railCard,
              size: c.querySelector(':scope > .card')?.dataset.cardSize ?? null,
              x: (b.left - g.left) / cell,
              y: (b.top - g.top) / cell,
              w: b.width / cell,
              h: b.height / cell
            };
          });
          return JSON.stringify({
            cell,
            left: g.left,
            top: g.top,
            columns: Math.floor(grid.clientWidth / cell),
            // What the rail drew against: behind \`columns\` until its observer has run.
            drawnFor: Number(grid.style.getPropertyValue('--rail-columns')),
            scroll: rail.scrollTop,
            sideways: rail.scrollWidth - rail.clientWidth,
            cards
          });
        })()
      `)
    );
  const cellsOf = (shape, id) => shape?.cards.find((card) => card.id === id) ?? null;
  const onCells = (cards) =>
    cards.every((c) => [c.x, c.y, c.w, c.h].every((n) => Math.abs(n - Math.round(n)) < 0.02));
  const apart = (cards) =>
    cards.every((a, i) =>
      cards.every(
        (b, j) =>
          i === j ||
          a.x + a.w <= b.x + 0.02 ||
          b.x + b.w <= a.x + 0.02 ||
          a.y + a.h <= b.y + 0.02 ||
          b.y + b.h <= a.y + 0.02
      )
    );
  /** This character's stored arrangement, never the per-client widths beside it. */
  const storedLayout = async () =>
    JSON.parse(
      await evaluate(`
        (() => {
          const key = Object.keys(window.localStorage).find(
            (k) => k.startsWith('mudengine.layout.') && k !== 'mudengine.layout.widths'
          );
          return key ? window.localStorage.getItem(key) : 'null';
        })()
      `)
    );
  /** A press and release on a grip, twice: the double-click that resets it. */
  const doubleClick = async (at) => {
    for (const clickCount of [1, 2]) {
      for (const type of ['mousePressed', 'mouseReleased']) {
        await cdp('Input.dispatchMouseEvent', {
          type,
          x: Math.round(at.x),
          y: Math.round(at.y),
          button: 'left',
          buttons: type === 'mousePressed' ? 1 : 0,
          clickCount,
          pointerType: 'mouse'
        });
      }
    }
  };

  /*
   * Back to the top of the rail first: the Talk card's reply box scrolled it
   * to the bottom a moment ago, and a pointer cannot reach a card above the
   * viewport. A player scrolls back up; so does this.
   *
   * And a window wide enough for the rail to stand its two columns: the
   * smoke window stacks it, where side by side cannot be shown. Taller, for
   * the cards' corners clear of the status rail; no taller than about this,
   * where the emulated view outgrows the window and a press lands off the
   * mark. Put back at the end of this block.
   */
  await evaluate(`(document.querySelector('.rail').scrollTop = 0, true)`);
  const tall = Math.max(await evaluate(`window.innerHeight`), 1900);
  await cdp('Emulation.setDeviceMetricsOverride', {
    width: 1800,
    height: tall,
    deviceScaleFactor: 1,
    mobile: false
  });
  const settled = (now) => now !== null && now.drawnFor === now.columns;
  const laid = await readUntil(grid, (now) => settled(now) && now.columns >= 51);
  check(
    laid !== null && laid.cards.length >= 3,
    'the rail has cards to arrange',
    JSON.stringify(laid)
  );
  check(
    onCells(laid?.cards ?? []),
    'every card on the rail stands on whole grid cells',
    JSON.stringify(laid)
  );
  check(apart(laid?.cards ?? []), 'and no two share a cell', JSON.stringify(laid));
  check((laid?.sideways ?? 1) <= 0, 'and the rail never scrolls sideways', JSON.stringify(laid));

  const before = await railOrder();
  /*
   * The first two cards, in reading order, that stand side by side sharing
   * rows: the grip and the handles below are tried on them. The rail stands
   * in two columns (todo 06), so which two depends on what is on it.
   */
  const [first, second] = (() => {
    const cards = before.map((id) => cellsOf(laid, id)).filter(Boolean);
    for (const a of cards) {
      const b = cards.find(
        (c) => Math.abs(a.x + a.w - c.x) < 0.02 && a.y < c.y + c.h && c.y < a.y + a.h
      );
      if (b) return [a.id, b.id];
    }
    return before;
  })();
  check(
    first !== second &&
      cellsOf(laid, second)?.x === cellsOf(laid, first)?.x + cellsOf(laid, first)?.w,
    'with room for two, cards stand side by side',
    JSON.stringify({ first, second, laid })
  );
  // The lowest card but the pair: the one dragged, at the rail's foot.
  const third = [...(laid?.cards ?? [])]
    .filter((c) => c.id !== first && c.id !== second)
    .sort((a, b) => b.y + b.h - (a.y + a.h))[0]?.id;
  const firstCells = cellsOf(laid, first);

  /*
   * A card dragged across the grid lands in the cells it was dropped on.
   * Held rather than released at first: mid-drag the grid draws the landing
   * box at the card's own size and the ghost is the card's own shape (todo
   * 03), and both exist only while the pointer is down.
   */
  {
    /*
     * At the rail's foot, where two columns in proportion leave free cells
     * (todo 06): the first cells in view, top row first, that the lowest card
     * can stand in other than its own, clear of the rail's edges, where a
     * held card scrolls it.
     */
    await evaluate(
      `(() => { const r = document.querySelector('.rail'); r.scrollTop = r.scrollHeight; return true; })()`
    );
    const shape = await stable(grid);
    const rail = await boxOf('.rail');
    const card = await boxOf(`.rail [data-card="${third}"]`);
    const grip = await boxOf(`.rail [data-card="${third}"] .card-grip`);
    const thirdCells = cellsOf(shape, third);
    const others = shape.cards.filter((c) => c.id !== third);
    const top = Math.ceil((rail.top - shape.top) / shape.cell) + 2;
    const last = Math.floor((rail.bottom - shape.top) / shape.cell) - 3;
    let want = null;
    for (let y = Math.max(0, top); thirdCells && !want && y <= last; y += 1) {
      for (let x = 0; !want && x + thirdCells.w <= shape.columns + 0.02; x += 1) {
        const box = { x, y, w: thirdCells.w, h: thirdCells.h };
        const own = Math.abs(x - thirdCells.x) < 0.02 && Math.abs(y - thirdCells.y) < 0.02;
        if (!own && apart([...others, box])) want = { x, y };
      }
    }
    check(
      want !== null,
      'there are free cells in view to drop a card on',
      JSON.stringify({ third, top, last, shape })
    );
    want ??= { x: thirdCells?.x ?? 0, y: thirdCells?.y ?? 0 };
    // Held where it was grabbed, at most a cell under its top: `gridTarget`'s hold.
    const to = {
      x: shape.left + want.x * shape.cell + (grip.x - card.left),
      y: shape.top + want.y * shape.cell + Math.min(grip.y - card.top, shape.cell)
    };
    await cdp('Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x: Math.round(grip.x),
      y: Math.round(grip.y),
      button: 'left',
      buttons: 1,
      clickCount: 1,
      pointerType: 'mouse'
    });
    for (let step = 1; step <= 6; step += 1) {
      await cdp('Input.dispatchMouseEvent', {
        type: 'mouseMoved',
        x: Math.round(grip.x + ((to.x - grip.x) * step) / 6),
        y: Math.round(grip.y + ((to.y - grip.y) * step) / 6),
        button: 'left',
        buttons: 1,
        pointerType: 'mouse'
      });
      await sleep(25);
    }
    await shown('.rail-grid > .rail-slot');
    await shown('.drag-ghost');
    const held = JSON.parse(
      await evaluate(`
        (() => {
          const slot = document.querySelector('.rail-grid > .rail-slot');
          const ghost = document.querySelector('.drag-ghost');
          const box = (el) => el.getBoundingClientRect();
          const grid = document.querySelector('.rail-grid');
          const cell = parseFloat(getComputedStyle(grid).getPropertyValue('--grid-cell'));
          return JSON.stringify({
            slot: slot ? { w: Math.round(box(slot).width), h: Math.round(box(slot).height) } : null,
            at: slot
              ? {
                  x: (box(slot).left - box(grid).left) / cell,
                  y: (box(slot).top - box(grid).top) / cell,
                  columns: grid.style.getPropertyValue('--rail-columns')
                }
              : null,
            ghost: ghost ? { w: Math.round(box(ghost).width), h: Math.round(box(ghost).height) } : null
          });
        })()
      `)
    );
    check(
      held.slot !== null &&
        Math.abs(held.slot.w - card.width) <= 2 &&
        Math.abs(held.slot.h - card.height) <= 2,
      'mid-drag, the grid draws the landing box at the dragged card’s own size',
      JSON.stringify({ held, card: { w: Math.round(card.width), h: Math.round(card.height) } })
    );
    check(
      held.ghost !== null &&
        Math.abs(held.ghost.w - card.width) <= 2 &&
        Math.abs(held.ghost.h - card.height) <= 2,
      'and the ghost following the pointer is the card’s own shape',
      JSON.stringify({ held, card: { w: Math.round(card.width), h: Math.round(card.height) } })
    );
    await cdp('Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x: Math.round(to.x),
      y: Math.round(to.y),
      button: 'left',
      buttons: 0,
      clickCount: 1,
      pointerType: 'mouse'
    });
    await gone('.rail-grid > .rail-slot');
    check(
      !(await evaluate(`!!document.querySelector('.rail-grid > .rail-slot, .drag-ghost')`)),
      'and both go with the drop'
    );
    const moved = await readUntil(
      grid,
      (now) => cellsOf(now, third)?.x === want.x && cellsOf(now, third)?.y === want.y
    );
    check(
      cellsOf(moved, third)?.x === want.x && cellsOf(moved, third)?.y === want.y,
      'a card dragged across the grid lands in the cells it was dropped on',
      JSON.stringify({
        want,
        held: held.at,
        got: cellsOf(moved, third),
        before: shape,
        after: moved
      })
    );
    const spots = (await storedLayout())?.spots ?? {};
    check(
      spots[third]?.x === want.x && spots[third]?.y === want.y,
      'and where it stands is remembered for this character, in cells',
      JSON.stringify(spots[third])
    );
  }

  await evaluate(`(document.querySelector('.rail').scrollTop = 0, true)`);

  /*
   * The corner grip moves whole cells: three in and two up shrinks the card
   * by exactly that, and the size is kept in cells. Dragged back out past the
   * card beside it, it stops at that card. A double-click puts it back at
   * its shipped size.
   */
  {
    const grip = await boxOf(
      `.rail [data-rail-card="${first}"] > .resize-frame > .resize-handle[data-edge="se"]`
    );
    const cell = laid.cell;
    const beside = cellsOf(await grid(), second);
    await drag(grip, { x: grip.x - 3 * cell, y: grip.y - 2 * cell });
    const shrunk = await readUntil(grid, (now) => cellsOf(now, first)?.w === firstCells.w - 3);
    const shrunkCells = cellsOf(shrunk, first);
    check(
      shrunkCells?.w === firstCells.w - 3 && shrunkCells?.h === firstCells.h - 2,
      'dragging a rail card’s corner grip resizes it by whole grid cells',
      JSON.stringify({ before: firstCells, after: shrunkCells })
    );
    const sizes = (await storedLayout())?.sizes ?? {};
    check(
      sizes[first]?.w === shrunkCells?.w && sizes[first]?.h === shrunkCells?.h,
      'and the size is remembered in cells, not pixels',
      JSON.stringify(sizes[first])
    );
    const again = await boxOf(
      `.rail [data-rail-card="${first}"] > .resize-frame > .resize-handle[data-edge="se"]`
    );
    await drag(again, { x: again.x + 8 * cell, y: again.y });
    const blocked = await readUntil(grid, (now) => cellsOf(now, first)?.w === firstCells.w);
    check(
      beside?.x === firstCells.x + firstCells.w &&
        cellsOf(blocked, first)?.w === firstCells.w &&
        apart(blocked?.cards ?? []),
      'and grown towards the card beside it, it stops at that card',
      JSON.stringify({ first: cellsOf(blocked, first), second: cellsOf(blocked, second) })
    );
    await doubleClick(
      await boxOf(
        `.rail [data-rail-card="${first}"] > .resize-frame > .resize-handle[data-edge="se"]`
      )
    );
    const reset = await readUntil(grid, (now) => cellsOf(now, first)?.h === firstCells.h);
    check(
      cellsOf(reset, first)?.w === firstCells.w && cellsOf(reset, first)?.h === firstCells.h,
      'and a double-click on the grip puts the card back at its shipped size',
      JSON.stringify(cellsOf(reset, first))
    );
  }

  /*
   * A card resizes from every corner and side (todo 01). Its top-left corner
   * moves its spot as well as its size and keeps its far sides where they
   * were; its left side, dragged into the card beside it, stops at that card;
   * its top side, dragged up, moves the spot back up. No two cards share a
   * cell at any point.
   */
  {
    const handle = (id, edge) =>
      boxOf(`.rail [data-rail-card="${id}"] > .resize-frame > .resize-handle[data-edge="${edge}"]`);
    const cell = laid.cell;
    const start = cellsOf(await grid(), second);
    const besideFirst = cellsOf(await grid(), first);
    const nw = await handle(second, 'nw');
    await drag(nw, { x: nw.x + 2 * cell, y: nw.y + 2 * cell });
    const cornered = await readUntil(grid, (now) => cellsOf(now, second)?.x === start.x + 2);
    const corner = cellsOf(cornered, second);
    check(
      corner?.x === start.x + 2 &&
        corner?.y === start.y + 2 &&
        corner?.x + corner?.w === start.x + start.w &&
        corner?.y + corner?.h === start.y + start.h &&
        apart(cornered?.cards ?? []),
      'dragging a rail card’s top-left corner moves its spot and keeps its far sides',
      JSON.stringify({ start, now: corner })
    );
    const stored = await storedLayout();
    check(
      stored?.spots?.[second]?.x === corner?.x &&
        stored?.spots?.[second]?.y === corner?.y &&
        stored?.sizes?.[second]?.w === corner?.w,
      'and the new spot and size are remembered in cells',
      JSON.stringify({ spot: stored?.spots?.[second], size: stored?.sizes?.[second] })
    );
    const w = await handle(second, 'w');
    await drag(w, { x: w.x - 6 * cell, y: w.y });
    const edged = await readUntil(
      grid,
      (now) => cellsOf(now, second)?.x === besideFirst.x + besideFirst.w
    );
    const side = cellsOf(edged, second);
    check(
      side?.x === besideFirst.x + besideFirst.w &&
        side?.x + side?.w === start.x + start.w &&
        side?.y === corner?.y &&
        apart(edged?.cards ?? []),
      'and its left side, dragged into the card beside it, stops at that card',
      JSON.stringify({ first: besideFirst, second: side })
    );
    const n = await handle(second, 'n');
    await drag(n, { x: n.x, y: n.y - 2 * cell });
    const topped = await readUntil(grid, (now) => cellsOf(now, second)?.y === start.y);
    const top = cellsOf(topped, second);
    check(
      top?.y === start.y &&
        top?.h === start.h &&
        top?.x === side?.x &&
        top?.w === side?.w &&
        apart(topped?.cards ?? []),
      'and its top side, dragged up, moves the spot up and the width stays',
      JSON.stringify({ start, now: top })
    );
  }

  /* Dropped on another card, a card goes to the nearest free cells, never over it. */
  {
    await evaluate(`(document.querySelector('.rail').scrollTop = 0, true)`);
    const shape = await stable(grid);
    const target = cellsOf(shape, first);
    const card = await boxOf(`.rail [data-card="${second}"]`);
    const grip = await boxOf(`.rail [data-card="${second}"] .card-grip`);
    const to = {
      x: shape.left + target.x * shape.cell + (grip.x - card.left),
      y: shape.top + target.y * shape.cell + (grip.y - card.top)
    };
    await drag(grip, to, async () =>
      evaluate(`!!document.querySelector('.rail-grid > .rail-slot')`)
    );
    const after = await readUntil(
      grid,
      (now) =>
        now !== null &&
        JSON.stringify(cellsOf(now, second)) !== JSON.stringify(cellsOf(shape, second))
    );
    check(
      apart(after?.cards ?? []) &&
        onCells(after?.cards ?? []) &&
        JSON.stringify(cellsOf(after, first)) === JSON.stringify(target),
      'a card dropped on another goes to the nearest free cells, and the other stays put',
      JSON.stringify({ first: cellsOf(after, first), second: cellsOf(after, second) })
    );
  }

  /*
   * The grid runs on below the cards: a drag held at the rail's foot scrolls
   * it, and the lowest card can be put lower than any card stood before.
   */
  {
    await evaluate(
      `(() => { const r = document.querySelector('.rail'); r.scrollTop = r.scrollHeight; return true; })()`
    );
    const shape = await stable(grid);
    const lowest = [...shape.cards].sort((a, b) => b.y + b.h - (a.y + a.h))[0];
    const bottom = lowest.y + lowest.h;
    const rail = await boxOf('.rail');
    const grip = await boxOf(`.rail [data-card="${lowest.id}"] .card-grip`);
    let scrolled = shape.scroll;
    await drag(grip, { x: grip.x, y: rail.bottom - 4 }, async () => {
      const now = await grid();
      scrolled = Math.max(scrolled, now.scroll);
      const slot = JSON.parse(
        await evaluate(`
          (() => {
            const slot = document.querySelector('.rail-grid > .rail-slot');
            const grid = document.querySelector('.rail-grid');
            if (!slot || !grid) return 'null';
            const cell = parseFloat(getComputedStyle(grid).getPropertyValue('--grid-cell'));
            return JSON.stringify((slot.getBoundingClientRect().bottom - grid.getBoundingClientRect().top) / cell);
          })()
        `)
      );
      return slot !== null && slot > bottom + 2;
    });
    const lower = await readUntil(grid, (now) => {
      const card = cellsOf(now, lowest.id);
      return card !== null && card.y + card.h > bottom;
    });
    const card = cellsOf(lower, lowest.id);
    check(
      scrolled > shape.scroll && card !== null && card.y + card.h > bottom,
      'held at the rail’s foot, a drag scrolls the grid on, and a card can be put lower than any stood',
      JSON.stringify({ bottom, got: card, scrolled, from: shape.scroll })
    );
    check(
      apart(lower?.cards ?? []),
      'still with no two cards sharing a cell',
      JSON.stringify(lower)
    );
  }

  /*
   * Auto layout (todo 01): every card sized to what it draws and packed from
   * the top, in view where they fit and stepped down a size before any is
   * left to scroll; the arrangement it replaced comes back on its undo.
   */
  {
    await evaluate(`(document.querySelector('.rail').scrollTop = 0, true)`);
    /** The rail cards whose box runs past the bottom of the rail as it is on screen. */
    const pastView = async () =>
      JSON.parse(
        await evaluate(`
          (() => {
            const rail = document.querySelector('.rail');
            const bottom = rail.getBoundingClientRect().top + rail.clientTop + rail.clientHeight;
            return JSON.stringify(
              [...rail.querySelectorAll('.rail-grid > .rail-cell > .card')]
                .filter((card) => card.getBoundingClientRect().bottom > bottom + 0.5)
                .map((card) => ({
                  id: card.dataset.card,
                  size: card.dataset.cardSize ?? null,
                  rolled: card.dataset.rolled === 'true'
                }))
            );
          })()
        `)
      );
    const keyed = (shape) =>
      JSON.stringify(
        [...(shape?.cards ?? [])]
          .map(({ id, x, y, w, h }) => [
            id,
            Math.round(x),
            Math.round(y),
            Math.round(w),
            Math.round(h)
          ])
          .sort()
      );
    const beforeAuto = await stable(grid);
    // Auto layout and its undo are in the Layout panel, which closes after each.
    const inPanel = (action) =>
      evaluate(`(() => {
        if (!document.querySelector('.layout-panel')) {
          document.querySelector('.card-rail-head [data-action="layout-panel"]').click();
        }
        return true;
      })()`).then(() => shown(`.layout-panel [data-action="${action}"]`));
    const click = (action) =>
      evaluate(`(document.querySelector('.layout-panel [data-action="${action}"]').click(), true)`);
    await inPanel('auto-layout');
    await click('auto-layout');
    const auto = await stable(grid, 6, 80);
    await evaluate(`(document.querySelector('.rail').scrollTop = 0, true)`);
    const past = await pastView();
    const undoShown = await inPanel('undo-auto-layout');
    // The panel is all new geometry, which no assertion here reads.
    await painted();
    await capture('smoke-layout-panel.png', 'the Layout panel');
    check(
      undoShown && onCells(auto?.cards ?? []) && apart(auto?.cards ?? []),
      'auto layout stands every card on whole cells, no two sharing one, and offers its undo',
      JSON.stringify(auto)
    );
    check(
      // Any card not rolled can step down to small, so only a small or a
      // rolled card is ever left past the fold.
      past.every((card) => card.size === 'small' || card.rolled),
      'and keeps every card in view, or steps a card down to small before leaving it to scroll',
      JSON.stringify({ past, auto })
    );
    await click('undo-auto-layout');
    const undone = await readUntil(grid, (now) => keyed(now) === keyed(beforeAuto));
    // Opened again, the panel offers auto layout and no undo.
    await inPanel('auto-layout');
    const undoGone = await gone('.layout-panel [data-action="undo-auto-layout"]');
    await evaluate(
      `(document.querySelector('.card-rail-head [data-action="layout-panel"]').click(), true)`
    );
    check(
      keyed(undone) === keyed(beforeAuto) && undoGone,
      'and its undo puts the rail back as it was',
      JSON.stringify({ before: beforeAuto, undone })
    );
  }

  /*
   * A narrower rail draws every card narrower where it stood (todo 06): the
   * window made twenty cells narrower leaves each card on the rows it had,
   * the cards that met still meeting, none of them wider. Twenty cells keeps
   * the rail over the width under which it stacks.
   */
  {
    await evaluate(`(document.querySelector('.rail').scrollTop = 0, true)`);
    const wide = await stable(grid);
    await cdp('Emulation.setDeviceMetricsOverride', {
      width: 1800 - 20 * wide.cell,
      height: tall,
      deviceScaleFactor: 1,
      mobile: false
    });
    const narrower = await readUntil(
      grid,
      (now) => settled(now) && now.columns <= wide.columns - 15
    );
    const moved = (narrower?.cards ?? []).filter((card) => {
      const was = cellsOf(wide, card.id);
      return was === null || Math.round(card.y) !== Math.round(was.y) || card.w > was.w + 0.02;
    });
    check(
      narrower !== null && moved.length === 0 && apart(narrower.cards) && onCells(narrower.cards),
      'a rail made narrower draws every card narrower on the rows it had, still apart',
      JSON.stringify({ moved, wide, narrower })
    );
    // Side by side and sharing rows: the right edge of one is the left of the other.
    const met = (cards, a, b) => {
      const one = cellsOf(cards, a);
      const two = cellsOf(cards, b);
      return (
        one !== null &&
        two !== null &&
        Math.abs(one.x + one.w - two.x) < 0.02 &&
        one.y < two.y + two.h &&
        two.y < one.y + one.h
      );
    };
    const pairs = wide.cards.flatMap((a) =>
      wide.cards.filter((b) => met(wide, a.id, b.id)).map((b) => [a.id, b.id])
    );
    const parted = pairs.filter(([a, b]) => !met(narrower, a, b));
    check(
      pairs.length > 0 && parted.length === 0,
      'and the cards that stood side by side still meet',
      JSON.stringify({ pairs, parted })
    );
  }

  await evaluate(`(document.querySelector('.rail').scrollTop = 0, true)`);
  await cdp('Emulation.clearDeviceMetricsOverride', {});
  const narrowed = await readUntil(
    grid,
    (now) =>
      settled(now) &&
      now.columns < laid.columns &&
      now.cards.every((c) => c.x + c.w <= now.columns) &&
      apart(now.cards)
  );
  check(
    apart(narrowed?.cards ?? []) &&
      (narrowed?.cards ?? []).every((c) => c.x + c.w <= narrowed.columns),
    'and on a narrower rail every card comes inside it, still apart',
    JSON.stringify(narrowed)
  );

  // Now off the rail entirely, onto the console.
  const lifting = await railOrder();
  // Party ships floating, so the float checked is the lifted card's own.
  const liftedFloat = `.float-layer [data-card-float="${lifting[0]}"]`;
  const handle = await boxOf(`.rail [data-card="${lifting[0]}"] .card-grip`);
  const console_ = await boxOf('.terminal-layers');
  await drag(handle, { x: console_.x, y: console_.y }, willFloat);

  check(
    await evaluate(`!!document.querySelector('${liftedFloat}')`),
    'a card dragged onto the console floats there'
  );
  check((await railOrder()).includes(lifting[0]) === false, 'and leaves the rail');

  /*
   * The console is eighty columns until the player drags its edge, and the
   * edge moves whole columns, up to a hundred and twenty (todo 09). Read from
   * the status rail's own `cols×rows` readout, which is the terminal's
   * measurement, once the track has settled.
   */
  {
    // The grid readout alone: the status rail's whole text runs the figure
    // beside it into this one (`41` then `80×43` read as `4180`).
    const columns = async () => {
      const text = await evaluate(
        `[...document.querySelectorAll('.status-rail .metric b')].map((b) => b.textContent).join(' ')`
      );
      const m = /(\d+)×(\d+)/.exec(String(text));
      return m ? Number(m[1]) : null;
    };
    const storedColumns = async () =>
      JSON.parse(await evaluate(`window.localStorage.getItem('mudengine.layout.widths') ?? 'null'`))
        ?.columns ?? null;
    const cols = await readUntil(columns, (cols) => cols === 80);
    check(
      cols === 80,
      'the console is eighty columns wide until the player says otherwise',
      `${cols}`
    );
    check(
      await evaluate(`!!document.querySelector('.splitter[data-pane="rail"]')`),
      'and its edge beside the card rail is a handle'
    );

    // Room for the console to grow into: the smoke window leaves the card
    // rail its one column and nothing for the console to take.
    const tall = await evaluate(`window.innerHeight`);
    await cdp('Emulation.setDeviceMetricsOverride', {
      width: 1800,
      height: tall,
      deviceScaleFactor: 1,
      mobile: false
    });
    await stable(async () => evaluate(`document.querySelector('.rail')?.clientWidth ?? 0`));
    const cell = await evaluate(`
      (() => {
        const screen = document.querySelector('.terminal-layer[data-focused="true"] .xterm-screen');
        return screen ? screen.getBoundingClientRect().width / ${cols} : 0;
      })()
    `);
    const edge = await boxOf('.splitter[data-pane="rail"]');
    const grows =
      (await evaluate(`document.querySelector('.workspace')?.dataset.railSide`)) === 'left'
        ? -1
        : 1;
    await drag(edge, { x: edge.x + grows * 10.4 * cell, y: edge.y });
    const ninety = await readUntil(columns, (now) => now === 90);
    check(ninety === 90, 'dragging the edge ten columns out holds ninety', `${ninety}`);
    check(
      (await storedColumns()) === 90,
      'and the width is remembered in columns, not pixels',
      JSON.stringify(await storedColumns())
    );
    const further = await boxOf('.splitter[data-pane="rail"]');
    await drag(further, { x: further.x + grows * 60 * cell, y: further.y });
    const most = await readUntil(columns, (now) => now === 120);
    check(most === 120, 'and never more than a hundred and twenty', `${most}`);
    await doubleClick(await boxOf('.splitter[data-pane="rail"]'));
    const back = await readUntil(columns, (now) => now === 80);
    check(back === 80, 'a double-click on the edge puts it back at eighty', `${back}`);
    await cdp('Emulation.clearDeviceMetricsOverride', {});
    await readUntil(columns, (now) => now === 80);
  }

  /*
   * Two alphas, from one slider.
   *
   * The console has to show through the card -- that is the only reason to put
   * one there -- and the numbers on top of it have to stay legible. So the fill
   * runs 25-100% and the text 60-100%, the text stays ahead of the fill wherever
   * the game shows through at all, and a card *dropped* over the console starts
   * at 90% rather than at the top. A single `opacity` on the card would fade
   * both by exactly as much.
   */
  const readAlphas = async () =>
    JSON.parse(
      await evaluate(`
      (() => {
        const card = document.querySelector('${liftedFloat} > .card');
        if (!card) return JSON.stringify({ error: 'no float' });
        const read = (colour) => {
          const tail = colour.slice(0, colour.lastIndexOf(')'));
          const cut = Math.max(tail.lastIndexOf('/'), tail.lastIndexOf(','));
          return cut === -1 ? 1 : Number(tail.slice(cut + 1).trim());
        };
        return JSON.stringify({
          card: Number(getComputedStyle(card).opacity),
          fill: read(getComputedStyle(card).backgroundColor),
          text: Number(getComputedStyle(card.querySelector('.body')).opacity),
          blur: getComputedStyle(card).backdropFilter,
          slider: Number(card.querySelector('.card-alpha')?.value ?? -1)
        });
      })()
    `)
    );
  await cardArrived(`${liftedFloat} > .card`);
  const alphas = await readAlphas();
  check(
    alphas.card === 1,
    'a floating card carries no blanket opacity of its own',
    JSON.stringify(alphas)
  );
  check(
    alphas.fill < 1,
    'the console shows through a card dropped over it',
    JSON.stringify(alphas)
  );
  check(
    alphas.text > alphas.fill,
    'and the readout on top of it stays well ahead of the fill',
    JSON.stringify(alphas)
  );
  /*
   * And the end of the slider is somewhere the player can get to (todo 04).
   * It shipped capped at 90% fill, which is a reason to *start* a float
   * see-through, not a reason to refuse the last of the travel: whether this
   * card on this monitor is worth the console behind it is the player's call,
   * and the slider is where they make it.
   */
  check(
    alphas.slider < 100,
    'and the slider it ships at has travel left in it',
    `${alphas.slider}`
  );
  // Through the prototype's own setter, or React's value tracker sees no
  // change and the `onChange` never fires -- the idiom every other field in
  // this harness is driven with.
  const dragAlphaTo = (value) =>
    evaluate(`
    (() => {
      const el = document.querySelector('${liftedFloat} > .card .card-alpha');
      if (!el) return false;
      const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set;
      set.call(el, '${value}');
      el.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()
  `);
  await dragAlphaTo(100);
  await waitFor(async () => (await readAlphas()).fill === 1);
  const solid = await readAlphas();
  check(
    solid.fill === 1,
    'dragged to the top, a floating card can be made fully opaque',
    JSON.stringify(solid)
  );
  // Back where it was, so every check below measures the card the rest of this
  // run set up rather than the one this check made.
  await dragAlphaTo(alphas.slider);
  await waitFor(async () => (await readAlphas()).fill < 1);
  /*
   * The glass language blurs what is behind a surface, and behind this one is
   * the game. An 18px blur turns the console into an unreadable smear, which
   * defeats the only reason to float a card over it.
   */
  check(
    !/blur/.test(alphas.blur ?? ''),
    'and nothing behind it is blurred, because what is behind it is the game',
    JSON.stringify(alphas)
  );

  // A standing mark that says the card can be moved -- drawn always, not only
  // on hover: an affordance you have to find by hovering is one most people
  // never find.
  check(
    (await evaluate(
      `[...document.querySelectorAll('.rail .card > header')].every((h) => !!h.querySelector('.card-grip'))`
    )) === true,
    'every draggable card wears the same grab handle'
  );
  check(
    (await evaluate(
      `Number(getComputedStyle(document.querySelector('.rail .card-grip')).opacity) > 0`
    )) === true,
    'and it is visible without hovering'
  );

  // Geometry is stored as fractions of the workspace, never pixels: users run
  // display scaling and drag windows between monitors.
  const floats = await evaluate(`
    (() => {
      const key = Object.keys(window.localStorage).find((k) => k.startsWith('mudengine.layout.'));
      const layout = key ? JSON.parse(window.localStorage.getItem(key)) : { floats: [] };
      return JSON.stringify(layout.floats ?? []);
    })()
  `);
  const kept = JSON.parse(floats).find((float) => float.id === lifting[0]);
  check(
    kept !== undefined && kept.x <= 1 && kept.y <= 1 && kept.w <= 1,
    'and its place is remembered as a fraction of the workspace, not in pixels',
    floats
  );

  // The layer must not swallow clicks meant for the game.
  check(
    (await evaluate(`getComputedStyle(document.querySelector('.float-layer')).pointerEvents`)) ===
      'none',
    'the float layer itself is inert, so the console still takes the pointer'
  );

  // Worth looking at, not only asserting: this is the one change whose whole
  // point is what it looks like over a console full of text.
  await capture('smoke-float.png', 'a card floating over the console');

  /*
   * And the third placement: docked *to* the console rather than over it.
   *
   * The one a floating card cannot give, because it does not cover the game.
   * Horizontal, because rows are cheap and columns are not.
   */
  {
    const consoleBox = await boxOf('.terminal-layers');
    /*
     * The float's own grip, waited for rather than assumed: floating a card is
     * a layout change and the grip is measured, so reading its box in the same
     * turn as the float that produced it measures nothing. This is what the
     * fixed sleep above it used to cover, badly — it was too short on a loaded
     * machine and the drag then had no source (`{"from":null}`).
     */
    await waitFor(async () =>
      evaluate(`!!document.querySelector('${liftedFloat} > .card .card-grip')`)
    );
    /*
     * A float dragged onto the rail and let go there stays a float (user,
     * 2026-12-08). While it is held there the drag is seen running, which is
     * the control for the landing box and empty strips not being drawn.
     */
    await evaluate(`(document.querySelector('.workspace > .rail').scrollTop = 0, true)`);
    const floatGrip = await boxOf(`${liftedFloat} > .card .card-grip`);
    const gridAt = await boxOf('.rail-grid');
    let heldOverRail = null;
    await drag(floatGrip, { x: gridAt.x, y: gridAt.top + 6 }, async () => {
      heldOverRail = await evaluate(`({
        dragging: !!document.querySelector('.workspace[data-dragging]'),
        landing: !!document.querySelector('.rail-slot'),
        strips: document.querySelectorAll('.dock[data-empty]').length
      })`);
      return heldOverRail.dragging;
    });
    check(
      heldOverRail?.dragging === true && !heldOverRail.landing && heldOverRail.strips === 0,
      'a float held over the rail shows no landing box and opens no empty strip',
      JSON.stringify(heldOverRail)
    );
    await waitFor(async () => evaluate(`!document.querySelector('.workspace[data-dragging]')`));
    check(
      (await evaluate(`!!document.querySelector('${liftedFloat}')`)) &&
        !(await railOrder()).includes(lifting[0]),
      'and let go over the rail, it is still floating'
    );
    /*
     * So the strip is reached from the rail: the float's Dock button puts it
     * there first.
     */
    await evaluate(
      `document.querySelector('${liftedFloat} .card-action[data-action="dock"]')?.click()`
    );
    const railGrip = `.rail [data-card="${lifting[0]}"] .card-grip`;
    await shown(railGrip);
    const grip = await boxOf(railGrip);
    /*
     * The bottom edge of the console: the strip appears there mid-drag, which
     * is what gives the drop somewhere to land — and it appears *because* of
     * this drag, so the gesture has to wait for what it caused before letting
     * go. Held on a fixed schedule it landed on the console instead, and all
     * four checks below failed together: every `npm run gate` of 2026-09-11
     * and one standalone run in five before that.
     */
    await drag(grip, { x: consoleBox.x, y: consoleBox.bottom - 2 }, gapIn('.dock-below'));
    /*
     * The drop's own effect, polled rather than read in the turn the drag
     * ended in: docking moves the card into the strip, which is a layout
     * change, and the read above used to land before the commit. `readUntil`
     * hands back the last reading either way, so the check still reports what
     * was actually there rather than a timeout.
     */
    const docked = await readUntil(
      async () =>
        evaluate(`
          JSON.stringify([...document.querySelectorAll('.dock-below [data-card]')]
            .map((c) => c.dataset.card))
        `),
      (reading) => JSON.parse(reading).length === 1
    );
    check(
      JSON.parse(docked).length === 1,
      'a card dragged to the foot of the console docks below it',
      docked
    );
    check(!(await evaluate(`!!document.querySelector('${liftedFloat}')`)), 'and stops floating');
    /* Docking is an explicit request to keep it in view, so it is exempt from
       the group toggle it is no longer part of. */
    check(
      (await evaluate(`
        (() => {
          const card = document.querySelector('.dock-below .card');
          if (!card) return 'missing';
          const box = card.getBoundingClientRect();
          return box.height > 0 && box.width > 0 ? 'shown' : 'hidden';
        })()
      `)) === 'shown',
      'and is on screen'
    );
    await capture('smoke-dock.png', 'a card docked below the console');

    // Back over the console, so the float assertions below still have a float
    // to work with -- and so the strip is seen to disappear behind it.
    await shown('.dock-below .card-grip');
    const dockedGrip = await boxOf('.dock-below .card-grip');
    await drag(dockedGrip, { x: consoleBox.x, y: consoleBox.y }, willFloat);
    /* The float coming back is the positive control for the strip going. */
    const floating = await shown(liftedFloat);
    check(
      !(await evaluate(`!!document.querySelector('.dock-below')`)),
      'and the strip disappears once nothing is in it'
    );
    check(floating, 'and the card is floating again');
  }

  // And back. A card that can only be lifted off is a card someone loses. A
  // float is not dragged onto the rail (user, 2026-12-08); its Dock button
  // puts it there.
  await shown(`${liftedFloat} .card-action[data-action="dock"]`);
  await evaluate(
    `document.querySelector('${liftedFloat} .card-action[data-action="dock"]')?.click()`
  );
  check(
    await readUntil(
      async () => (await railOrder()).includes(lifting[0]),
      (found) => found
    ),
    'and its Dock button puts it back on the rail'
  );
  check(!(await evaluate(`!!document.querySelector('${liftedFloat}')`)), 'and it no longer floats');
}

// ------------------------------------------ assert: settings without a text editor
//
// A host and a port describe a *character*, not the client, which is why they
// moved into profiles/*.yaml -- fine for somebody who edits YAML and not fine
// as the only way in. This drives the way in, and then reads the file it wrote:
// the whole point is a real file on disk, so a check that only asserts on the
// form has proven nothing.
{
  const openSettings = async () => {
    await cdp('Input.dispatchKeyEvent', {
      type: 'rawKeyDown',
      key: ',',
      code: 'Comma',
      windowsVirtualKeyCode: 188,
      modifiers: 2
    });
    await cdp('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key: ',',
      code: 'Comma',
      windowsVirtualKeyCode: 188,
      modifiers: 2
    });
    await shown('.settings');
    // And the caret, which the form takes in an effect after it mounts: read in
    // the turn the screen appeared, the terminal still has it.
    await waitFor(async () => (await focusPath()).startsWith('INPUT'));
  };
  /**
   * Types into the field *named* `field` (`FormField`'s `data-field`), rather
   * than into whichever input happens to come first.
   *
   * A form grows fields, and every one of them shifts every position-based
   * selector below it -- silently, into a different field that also accepts
   * text; and a label is the dictionary's to reword. The name is neither.
   */
  const typeField = async (field, value) =>
    evaluate(`
      (() => {
        const input = document.querySelector(
          '.settings-form label[data-field=${JSON.stringify(field)}] input'
        );
        if (!input) return false;
        const set = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
        set.call(input, ${JSON.stringify(value)});
        input.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
      })()
    `);

  const type = async (selector, value) => {
    await evaluate(`
      (() => {
        const el = document.querySelector(${JSON.stringify(selector)});
        if (!el) return false;
        const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set;
        set.call(el, ${JSON.stringify(value)});
        el.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
      })()
    `);
    await valued(selector, value);
  };
  /**
   * Clicks a crumb and waits for it to say it is the one on screen.
   *
   * A click is a request; the page under it is re-rendered from whichever
   * section answers, and every one of these is followed by a read of that
   * page. `data-active` is the screen's own answer about which it drew.
   */
  const showCrumb = async (selector, text) => {
    const clicked = await clickText(selector, text);
    await activeText(selector, text);
    return clicked;
  };

  /**
   * Picks a character or a realm out of the rail's picker, and waits for the
   * screen to be showing it. Same reason as `showCrumb`: the form under it is
   * redrawn from whoever was chosen, and every one of these is followed by a
   * read of it.
   *
   * Two presses now rather than one: the picker is a dropdown (todo 02), so it
   * is opened, the row is pressed, and the *closed* control is then read for
   * the name -- which is the assertion that matters, since that is where
   * somebody looks to see whose settings are on screen.
   */
  const pickInList = async (text) => {
    // Opened only if it is not open already: pressing the closed control is a
    // toggle, so a picker somebody left open would be shut by this instead.
    await evaluate(`
      (() => {
        if (!document.querySelector('.settings-nav-choices')) {
          document.querySelector('.settings-nav-chosen')?.click();
        }
        return true;
      })()
    `);
    await waitFor(async () => evaluate(`!!document.querySelector('.settings-nav-choices button')`));
    const clicked = await clickText('.settings-nav-choices button', text);
    await waitFor(async () =>
      evaluate(`
        (document.querySelector('.settings-nav-chosen')?.innerText ?? '')
          .trim().toLowerCase().includes(${JSON.stringify(text.toLowerCase())})
      `)
    );
    return clicked;
  };

  /** Presses a section in the rail by its id, never its words. */
  const clickSection = async (id) =>
    evaluate(`
      (() => {
        const found = document.querySelector('.settings-nav-section[data-section=${JSON.stringify(id)}]');
        if (found) found.click();
        return !!found;
      })()
    `);
  /** The same, then waits for the rail to mark it the one on screen. */
  const showSection = async (id) => {
    const clicked = await clickSection(id);
    await waitFor(async () =>
      evaluate(
        `document.querySelector('.settings-nav-section[data-section=${JSON.stringify(id)}]')?.dataset.active === 'true'`
      )
    );
    return clicked;
  };
  /** A fieldset's row in the rail, by the `data-fieldset` it scrolls to. */
  const clickFieldset = async (id) =>
    evaluate(`
      (() => {
        const found = document.querySelector('.settings-nav-fieldset[data-fieldset=${JSON.stringify(id)}]');
        if (found) found.click();
        return !!found;
      })()
    `);

  /**
   * The picker's own *new* row, by its class rather than its words: chosen, the
   * closed control names nobody, so it carries no realm hint under the name.
   */
  const pickNew = async () => {
    await evaluate(`
      (() => {
        if (!document.querySelector('.settings-nav-choices')) {
          document.querySelector('.settings-nav-chosen')?.click();
        }
        return true;
      })()
    `);
    await shown('.settings-nav-choices .settings-add');
    const clicked = await evaluate(`
      (() => {
        const add = document.querySelector('.settings-nav-choices .settings-add');
        if (add) add.click();
        return !!add;
      })()
    `);
    await waitFor(async () =>
      evaluate(
        `!document.querySelector('.settings-nav-choices') && !document.querySelector('.settings-nav-chosen .hint')`
      )
    );
    return clicked;
  };

  /** Waits for the control naming `text` to be the one marked active. */
  const activeText = async (selector, text) =>
    waitFor(async () =>
      evaluate(`
        [...document.querySelectorAll(${JSON.stringify(selector)})].some(
          (el) =>
            el.dataset.active === 'true' &&
            el.innerText.trim().toLowerCase().includes(${JSON.stringify(text.toLowerCase())})
        )
      `)
    );

  /** The new-character form, drawn and blank — which is what makes it new. */
  const blankForm = async () =>
    waitFor(async () =>
      evaluate(`
        (() => {
          const input = document.querySelector('.settings-form label[data-field="id"] input');
          return !!input && input.value === '';
        })()
      `)
    );

  const clickText = async (selector, text) =>
    evaluate(`
      (() => {
        const found = [...document.querySelectorAll(${JSON.stringify(selector)})]
          .find((el) => el.innerText.trim().toLowerCase().includes(${JSON.stringify(text.toLowerCase())}));
        if (found) found.click();
        return !!found;
      })()
    `);

  /*
   * Findable, which is not the same as present.
   *
   * It was present all along -- twenty-sixth in the palette, called "Characters
   * and servers…" -- and could not be found, because the palette matched on
   * labels and no label contained the word somebody would type. A command
   * nobody can find is a command that does not exist.
   */
  {
    await cdp('Input.dispatchKeyEvent', {
      type: 'rawKeyDown',
      key: 'k',
      code: 'KeyK',
      windowsVirtualKeyCode: 75,
      modifiers: 2
    });
    await cdp('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key: 'k',
      code: 'KeyK',
      windowsVirtualKeyCode: 75,
      modifiers: 2
    });
    await paletteReady();

    /*
     * Browsing now opens to collapsed groups, so "first in the list" is a
     * claim about the *search*: the screen you go to in order to create a
     * character must be the first thing its own name finds.
     */
    await evaluate(`
      (() => {
        const el = document.querySelector('.palette input');
        if (!el) return false;
        const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set;
        set.call(el, 'settings');
        el.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
      })()
    `);
    const first = await readUntil(
      () => evaluate(`document.querySelector('.palette li[role="option"]')?.dataset.command ?? ''`),
      (first) => first === 'settings'
    );
    check(first === 'settings', 'settings is the first match for its own name', first);

    for (const word of ['settings', 'config', 'password', 'add', 'character', 'server']) {
      await evaluate(`
        (() => {
          const input = document.querySelector('.palette input');
          const set = Object.getOwnPropertyDescriptor(
            window.HTMLInputElement.prototype, 'value'
          ).set;
          set.call(input, ${JSON.stringify(word)});
          input.dispatchEvent(new Event('input', { bubbles: true }));
          return true;
        })()
      `);
      const found = await readUntil(
        () =>
          evaluate(`
        !!document.querySelector('.palette li[data-command="settings"]')
      `),
        (found) => found === true
      );
      check(found === true, `searching "${word}" finds it`);
    }

    await cdp('Input.dispatchKeyEvent', {
      type: 'rawKeyDown',
      key: 'Escape',
      code: 'Escape',
      windowsVirtualKeyCode: 27
    });
    await cdp('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key: 'Escape',
      code: 'Escape',
      windowsVirtualKeyCode: 27
    });
    await gone('.palette');
  }

  await openSettings();
  check(await evaluate(`!!document.querySelector('.settings')`), 'settings opens on its shortcut');
  // It opens on a character rather than an empty pane, so there is something
  // to read and somewhere for the caret to be.
  check(
    (await focusPath()).startsWith('INPUT'),
    'and takes the caret, as a form must',
    await focusPath()
  );

  // The characters already on disk are listed, including the one that cannot
  // load -- the screen is where somebody can do something about that.
  await evaluate(`document.querySelector('.settings-nav-chosen')?.click(), true`);
  await waitFor(async () => evaluate(`!!document.querySelector('.settings-nav-choices')`));
  const listed = JSON.parse(
    await evaluate(
      `JSON.stringify([...document.querySelectorAll('.settings-nav-choices .settings-name')].map((n) => n.innerText.trim()))`
    )
  );
  // Shut again, or the next press on the closed control would only toggle it.
  await evaluate(`document.querySelector('.settings-nav-chosen')?.click(), true`);
  await waitFor(async () => evaluate(`!document.querySelector('.settings-nav-choices')`));
  check(
    listed.includes('Smoke Character'),
    'it lists the characters on disk',
    JSON.stringify(listed)
  );

  // Make one.
  check(await pickNew(), 'it offers a new character');
  await blankForm();
  /*
   * Named by their labels, not by position. `label:nth-of-type(2)` was the
   * display name until "Copy From" appeared above it, and the run that found
   * that had typed a name into the file-name field and refused the save --
   * which reads as the form being broken rather than as the harness being
   * brittle.
   */
  await typeField('id', 'freshly');
  await typeField('name', 'Freshly Made');
  await evaluate(`
    (() => {
      const user = document.querySelector('.settings-form label[data-field="username"] input');
      const pass = document.querySelector('.settings-form label[data-field="password"] input');
      const set = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
      if (user) { set.call(user, 'someone'); user.dispatchEvent(new Event('input', {bubbles:true})); }
      if (pass) { set.call(pass, 'smoke-password'); pass.dispatchEvent(new Event('input', {bubbles:true})); }
      return !!user && !!pass;
    })()
  `);
  /*
   * And pick the realm, rather than taking whichever one the form defaulted to.
   *
   * The form's default is the realm the client ships as its default
   * (`DEFAULT_REALM_NAME`), which is a value somebody may change; this run
   * writes a realm of its own into the home and the check below is about how
   * the file *refers* to a realm, not about which one. Reading the default was
   * how those two got confused -- the check passed for as long as the shipped
   * default happened to be absent from this home.
   */
  const realmChoice = await dropdown.choose(REALM_PICKER, 'Smoke Realm');
  // The form holding it, which is what Save reads: the control says the value
  // once React has been round.
  const picked =
    realmChoice === 'chosen' ? await chosenBecomes(REALM_PICKER, 'Smoke Realm') : realmChoice;
  check(picked === 'Smoke Realm', 'the realm can be chosen on the character form', picked);
  await evaluate(`document.querySelector('.settings-actions .primary').click(), true`);
  const problem = await readUntil(
    () => evaluate(`document.querySelector('.settings-problem')?.innerText ?? ''`),
    (problem) => problem === ''
  );
  check(problem === '', 'saving a new character is accepted', problem);

  // The point of the whole thing: a real file, that the client can load.
  const written = path.join(PROFILES_DIR, 'freshly', 'profile.yaml');
  check(fs.existsSync(written), 'and a character file appears on disk');
  const yaml = fs.existsSync(written) ? fs.readFileSync(written, 'utf8') : '';
  check(
    /server:\s*Smoke Realm/.test(yaml),
    'referring to the saved server by name, not by address',
    yaml
  );
  check(/username:\s*someone/.test(yaml), 'with the account it was given');

  /*
   * The password is written to the character's own gitignored file and nowhere
   * else -- not into the shared options file, which somebody may well paste
   * into a bug report.
   */
  check(/smoke-password/.test(yaml), 'the password is in the character file');
  check(
    !fs.readFileSync(CONFIG, 'utf8').includes('smoke-password'),
    'and not in the shared options file'
  );

  // And it is never handed back to the window that wrote it: a password in a
  // renderer can reach a devtools snapshot, a crash report or a screenshot.
  const snapshot = await evaluate(`
    window.mudengine.settingsSnapshot().then((s) => JSON.stringify(s))
  `);
  check(
    typeof snapshot === 'string' && !snapshot.includes('smoke-password'),
    'and never travels back to the window',
    typeof snapshot === 'string' ? snapshot.slice(0, 200) : String(snapshot)
  );

  /*
   * Starting a new character from one that already works.
   *
   * The second character on a realm otherwise means retyping a server, a login
   * script, four combat verbs and every threshold. What it must *not* carry is
   * the identity -- two characters under one name is not what anybody means --
   * or the password, which the screen was never told.
   */
  check(await pickNew(), 'a new character to copy into');
  await blankForm();
  {
    // Import From MegaMUD is in the footer with the other imports (the user,
    // 2026-12-06), outlined as the heading's is, and no longer heads the form.
    const megamud = await evaluate(`(() => {
      const button = document.querySelector('.settings-foot .settings-compare[data-compare="megamud"]');
      if (!button) return null;
      return {
        text: button.innerText.trim(),
        outlined: getComputedStyle(button).borderTopWidth !== '0px',
        inForm: document.querySelectorAll('.settings-form [data-field="megamud"]').length
      };
    })()`);
    check(
      megamud !== null &&
        copyWhole('megamud.import').test(megamud.text) &&
        megamud.outlined &&
        megamud.inForm === 0,
      'a new character’s footer has Import From MegaMUD, outlined, and the form has none',
      JSON.stringify(megamud)
    );
  }
  {
    const sources = await dropdown.listed(COPY_PICKER);
    const source = (sources ?? []).find((row) => /smoke character/i.test(row.label));
    const copied =
      sources === null
        ? 'no copy-from control'
        : source === undefined
          ? 'nothing to copy from'
          : await dropdown.choose(COPY_PICKER, source.value);
    check(copied === 'chosen', 'a new character can be started from an existing one', copied);
    // The fields the copy filled in, which the reading below is of. The host is
    // the one carried across that nothing else on this form would have set.
    await waitFor(async () =>
      evaluate(`
        (document.querySelector('.settings-form label[data-field="host"] input')?.value ?? '')
          .length > 0
      `)
    );

    const carried = JSON.parse(
      await evaluate(`
        (() => {
          const field = (name) =>
            document.querySelector('.settings-form label[data-field="' + name + '"]');
          return JSON.stringify({
            id: field('id')?.querySelector('input')?.value ?? '(none)',
            server: document.querySelector(${JSON.stringify(REALM_PICKER)})?.dataset.value ?? '(none)',
            password: field('password')?.querySelector('input')?.value ?? '(none)',
            select: document.querySelector(${JSON.stringify(COPY_PICKER)})?.dataset.value ?? '(none)'
          });
        })()
      `)
    );
    check(carried.server === 'Smoke Realm', 'and takes where it plays with it', carried.server);
    check(carried.id === '', 'but not its name, which is what makes it a different character');
    check(carried.password === '', 'and not its password, which the screen was never told');
    // A dropdown that snapped back to "start empty" the moment it was used would
    // read as one that had not worked.
    check(carried.select !== '', 'and the control keeps saying what it did');
  }

  // A character with nowhere to play is refused where somebody can still fix it,
  // rather than written and then reported and skipped on the next read.
  check(await pickNew(), 'a second new character');
  await blankForm();
  await typeField('id', 'nowhere');
  // Addressed by the field's own name rather than taken as the first dropdown in
  // the form: "Copy From" sits above it once there is a character to copy.
  await dropdown.choose(REALM_PICKER, '');
  await chosenBecomes(REALM_PICKER, '');
  await evaluate(`document.querySelector('.settings-actions .primary').click(), true`);
  await waitFor(
    async () =>
      (await evaluate(`document.querySelector('.settings-problem')?.innerText ?? ''`)).length > 0
  );
  check(
    (await evaluate(`document.querySelector('.settings-problem')?.innerText ?? ''`)).length > 0,
    'a character with nowhere to play is refused, with a reason',
    await evaluate(`JSON.stringify({
      foot: document.querySelector('.settings-foot')?.innerText ?? '',
      id: document.querySelector('.settings-form input')?.value ?? '',
      select: document.querySelector('.settings-form button.select')?.dataset.value ?? '(none)',
      host: document.querySelector('.settings-form label[data-field="host"] input')?.value ??
        '(no host field)'
    })`)
  );
  check(
    !fs.existsSync(path.join(PROFILES_DIR, 'nowhere', 'profile.yaml')),
    'and nothing is written for it'
  );

  /*
   * The panic button, and the warning that has to travel with it.
   *
   * Every MegaMUD-era client offers "disconnect at low health", and on this
   * server family it is one of the more reliable ways to die. A screen that
   * offers it without saying so is worse than one that does not offer it.
   */
  check(await pickInList('smoke character'), 'a character to look at');
  /*
   * Running away and hanging up are in the **Health** section -- MegaMUD's own
   * tab name, which is the vocabulary somebody configuring a MajorMUD client
   * already has (docs/terminology.md §2.2). Reading either fieldset means
   * opening it first; it is not the one long scroll every field used to share.
   */
  /*
   * The Spells section first, because it carries a switch added on 2026-09-06
   * and a setting nobody can reach is one that was never built.
   *
   * Asserted on the field's `name`, which `FormField` requires precisely so a
   * row can be addressed by something other than the words on it: a check
   * keyed on the label would fail the next time the copy is improved, which is
   * not what it is trying to catch.
   */
  check(await clickSection('spells'), 'its Spells section is reachable');
  await waitFor(
    async () =>
      (await evaluate(
        // `data-field` is the identity `FormField` puts in the DOM for exactly
        // this: a row that can be addressed by something other than its words.
        `!!document.querySelector('.settings-form [data-field="invoke-items"] input')`
      )) === true
  );
  check(
    (await evaluate(
      // `data-field` is the identity `FormField` puts in the DOM for exactly
      // this: a row that can be addressed by something other than its words.
      `!!document.querySelector('.settings-form [data-field="invoke-items"] input')`
    )) === true,
    'and blessing from an item can be switched on there'
  );

  check(await showSection('health'), 'its Health section is reachable');

  /*
   * A fieldset in the rail is an address, and pressing one moves the *form*.
   *
   * Two defects, one gesture. `scrollToFieldset` queried a bare
   * `[data-fieldset]`, but the rail's own buttons carry that attribute too and
   * come first in the document -- so the query returned the button just
   * pressed, and the smooth scroll ran on the rail while the form stayed where
   * it was. And a press only ever scrolled: a fieldset belonging to another
   * section did not switch to it, and its fields are not in the DOM at all
   * until it is shown.
   *
   * Asserted on `scrollTop` of the two scrollers rather than on anything
   * visible, because "did the right element move" is the whole question. The
   * positive control is the scroll down: if the form could not be scrolled in
   * the first place, a later `scrollTop` of 0 would prove nothing at all.
   */
  {
    const formTop = async () =>
      evaluate(`document.querySelector('.settings-form')?.scrollTop ?? -1`);
    const railTop = async () =>
      evaluate(`document.querySelector('.settings-nav')?.scrollTop ?? -1`);

    /*
     * The positive control, and the reason it is a *short* form.
     *
     * At the smoke's own 1600x900 the whole of Health fits with 140px to
     * spare, so every fieldset in it is on screen already and a jump that did
     * nothing whatever would satisfy any assertion about where the fieldset
     * ended up. Capping the form's height makes the target genuinely
     * off-screen, which is the only state in which "it was brought into view"
     * is a claim about the jump rather than about the window.
     */
    await evaluate(`
      (() => {
        const form = document.querySelector('.settings-form');
        if (form) {
          form.style.maxHeight = '240px';
          form.scrollTop = 0;
        }
        return true;
      })()
    `);
    const hidden = await evaluate(`
      (() => {
        const form = document.querySelector('.settings-form');
        const target = form?.querySelector('fieldset[data-fieldset="health-potions"]');
        if (!form || !target) return false;
        return target.getBoundingClientRect().top >= form.getBoundingClientRect().bottom;
      })()
    `);
    check(hidden === true, 'the potion fieldset starts off the foot of the form');

    const railBefore = await railTop();
    check(await clickFieldset('health-potions'), 'its potion fieldset is a rail row');
    /*
     * What "in view" means, measured on the geometry rather than on
     * `scrollTop`: the fieldset ends up inside the form's own box.
     *
     * Not "flush with the top", which `block: 'start'` promises only where
     * there is room below to put it there. This one is the last fieldset in
     * Health, so the scroller runs out first and leaves it part-way down --
     * asserting 0 here measured the length of the section, not the jump.
     *
     * `scrollIntoView` is smooth, so this settles over several frames -- waited
     * for, never slept on.
     */
    const seen = async () =>
      evaluate(`
        (() => {
          const form = document.querySelector('.settings-form');
          const target = form?.querySelector('fieldset[data-fieldset="health-potions"]');
          if (!form || !target) return null;
          const box = form.getBoundingClientRect();
          const at = target.getBoundingClientRect();
          return JSON.stringify({
            top: Math.round(at.top - box.top),
            within: at.top >= box.top - 4 && at.top < box.bottom
          });
        })()
      `);
    await waitFor(async () => {
      const state = await seen();
      return state !== null && JSON.parse(state).within === true;
    });
    const state = JSON.parse((await seen()) ?? '{"within":false,"top":null}');
    check(state.within === true, `and the fieldset is brought into view (${state.top}px down)`);
    /*
     * And the form is what moved to do it. This is the half that fails against
     * the old `[data-fieldset]` query: the rail's own button matched first, so
     * the smooth scroll ran on the rail and the form never moved -- with the
     * fieldset left wherever it happened to be, which at a tall enough window
     * is already on screen. Hence both halves.
     */
    check((await formTop()) > 0, `which took scrolling the form to get to (${await formTop()}px)`);
    check((await railTop()) === railBefore, 'and the rail itself did not scroll instead');

    // The cap was this check's own instrument, not a state the screen ships in.
    await evaluate(`
      (() => {
        const form = document.querySelector('.settings-form');
        if (form) form.style.maxHeight = '';
        return true;
      })()
    `);
  }

  /*
   * Find a setting (todo 04): a field's own label typed into the rail's find
   * field narrows the form to it across sections, and Escape puts it back.
   * The query is read off the screen, never written here.
   */
  {
    const wanted = await evaluate(`
      document.querySelector(
        '.settings-form fieldset[data-fieldset="health-recover"] .settings-field > span'
      )?.firstChild?.textContent?.trim() ?? ''
    `);
    check(wanted.length > 0, `a Recover field has a label to look for (${wanted})`);
    const sectionsBefore = await evaluate(
      `document.querySelectorAll('.settings-nav-section').length`
    );
    await evaluate(`
      (() => {
        const input = document.querySelector('.settings-nav .table-find input');
        if (!input) return false;
        input.focus();
        const set = Object.getOwnPropertyDescriptor(
          window.HTMLInputElement.prototype, 'value'
        ).set;
        set.call(input, ${JSON.stringify(wanted)});
        input.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
      })()
    `);
    const found = await waitFor(async () =>
      evaluate(`
        !!document.querySelector(
          '.settings-form fieldset[data-fieldset="health-recover"] .settings-field[data-search="hit"]'
        )
      `)
    );
    check(found, 'the field it names is marked');
    const narrowed = JSON.parse(
      await evaluate(`
        JSON.stringify({
          rows: [...document.querySelectorAll('.settings-nav-section')].map((b) => b.dataset.section),
          heading: !!document.querySelector('.settings-section-heading[data-section="health"]'),
          hidden: document.querySelectorAll('.settings-section[data-search="miss"]').length,
          recover: document.querySelector('fieldset[data-fieldset="health-recover"]')?.offsetParent !== null
        })
      `)
    );
    check(
      narrowed.rows.includes('health') && narrowed.rows.length < sectionsBefore,
      `the rail lists the sections that answer it (${narrowed.rows.join(', ')} of ${sectionsBefore})`
    );
    check(narrowed.heading && narrowed.recover, 'and the form draws Health under its heading');
    check(narrowed.hidden > 0, `and leaves out the sections that do not (${narrowed.hidden})`);

    await cdp('Input.dispatchKeyEvent', {
      type: 'rawKeyDown',
      key: 'Escape',
      code: 'Escape',
      windowsVirtualKeyCode: 27
    });
    await cdp('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key: 'Escape',
      code: 'Escape',
      windowsVirtualKeyCode: 27
    });
    const cleared = await waitFor(async () =>
      evaluate(`
        document.querySelector('.settings-nav .table-find input')?.value === '' &&
          !document.querySelector('.settings-form [data-search]') &&
          !document.querySelector('.settings-section-heading')
      `)
    );
    check(cleared, 'Escape clears the find field and puts every field back');
    check(
      (await evaluate(`!!document.querySelector('.settings-body')`)) &&
        (await evaluate(
          `document.querySelector('.settings-nav-section[data-section="health"]')?.dataset.active === 'true'`
        )),
      'and leaves settings open on the section it was on'
    );
  }

  /*
   * One label column for the whole page, measured rather than eyeballed.
   *
   * This section is where the defect showed: three fieldsets of percentages,
   * one under the other, each drawing its fields a different width. They were
   * wrapping flex lines, and a wrapping flex container distributes each *line*
   * on its own -- so Auto-Retreat's lone threshold took half a row, Auto-Hangup's took
   * the whole of it, and Recover's fourth field wrapped to an x that nothing
   * above it shared. Every one of those is invisible to a DOM assertion about
   * *text*, which is why this one is about geometry.
   *
   * The form, every fieldset in it and every Advanced body are grids of uniform
   * columns now -- not only the `.settings-inline` groups, which is the whole
   * point of the change: a field written straight into a fieldset used to take
   * the entire row, and Spells' Attack Spell fieldset read that way while the
   * Healing fieldset under it was in columns. So every field-grid container on
   * the page is measured rather than the wrapped groups alone, and the check is
   * that every field starts at one of a small set of column positions and that
   * fields sharing a column share a width. Sub-pixel rounding is real -- a 1fr
   * track divided three ways does not land on whole pixels -- so positions are
   * compared to the nearest pixel.
   *
   * A checkbox row and a `wide` field are excluded because both say out loud
   * that they take the row: a checkbox's label is a sentence, and `wide` is
   * what a monster list or a path states about its own value.
   */
  const columns = JSON.parse(
    await evaluate(`
      JSON.stringify(
        [...document.querySelectorAll(
          '.settings-form, .settings-menus, .settings-inline, .settings-advanced-body'
        )].map((group) => {
          const rows = [...group.querySelectorAll(
            ':scope > .settings-field:not(.settings-check):not(.settings-field-wide):not(.settings-field-pair)'
          )];
          // \s in a template literal is s, so the class is read off classList
          // rather than split out of a string with a regex that is not one.
          const container = [
            'settings-form', 'settings-menus', 'settings-inline', 'settings-advanced-body'
          ].find((name) => group.classList.contains(name));
          return rows.map((row) => {
            const box = row.getBoundingClientRect();
            const control = row.querySelector('input, button.select');
            const span = row.querySelector(':scope > span');
            const mark = row.querySelector('.hint-mark');
            return {
              label: span?.innerText.trim() ?? '',
              // Whether this field opens its container, which is what makes it
              // able to say anything about the *first* column -- see the
              // group-of-one check below.
              first: row === group.firstElementChild,
              left: Math.round(box.left),
              width: Math.round(box.width),
              top: Math.round(box.top),
              spanH: span === null ? null : Math.round(span.getBoundingClientRect().height),
              lines: span === null ? 0 : span.getClientRects().length,
              markH: mark === null ? null : Math.round(mark.getBoundingClientRect().height),
              // Where the thing somebody types into actually starts.
              control: control === null ? null : Math.round(control.getBoundingClientRect().top),
              // Which kind of container laid it out -- see the loose-field check.
              container
            };
          });
        }).filter((group) => group.length > 0)
      )
    `)
  );
  const fields = columns.flat();
  check(fields.length > 0, 'the Health page draws its fields in columns', String(fields.length));
  const widths = [...new Set(fields.map((f) => f.width))];
  check(
    widths.length === 1,
    'every grouped field is one column wide, whatever group it is in',
    JSON.stringify(widths)
  );
  /*
   * And a group of one is not a group of one stretched: `auto-fill` keeps the
   * empty tracks precisely so Auto-Hangup's single threshold is the same width as
   * Recover's four. `auto-fit` would collapse them and put the defect back,
   * which is a one-word change nothing else here would catch.
   */
  const lefts = [...new Set(fields.map((f) => f.left))].sort((a, b) => a - b);
  check(
    fields.every((f) => f.left === lefts[0] || lefts.includes(f.left)),
    'and starts at a shared column position, not at one its own group invented',
    JSON.stringify(lefts)
  );
  /*
   * And the group has to *open* with that field for its position to say
   * anything: a group may now begin with a switch -- Auto-Retreat and its
   * threshold are one row -- and a checkbox is two columns wide, so the field
   * after it correctly starts in the third. Without this the check would read
   * a deliberate layout as the collapse it exists to catch.
   */
  const single = columns.find((group) => group.length === 1 && group[0].first);
  check(
    single === undefined || single[0].left === lefts[0],
    'a group holding one field starts in the first column rather than filling the row',
    JSON.stringify(single ?? [])
  );
  /*
   * And a field written straight into a fieldset is one of those columns too --
   * which is the defect this page was reported for. Auto-Potion's verb and
   * Auto-Retreat's strategy are plain fields in a fieldset with no group around
   * them, so if `.settings-menus` ever stops being a grid they go back to full
   * width. Without this the whole measurement above would still pass, because
   * every remaining `.settings-inline` group would be as uniform as ever.
   */
  // Since the settings cleanup (2026-11-30) every Health field sits in a
  // `.settings-inline` row, so the page may have no loose field to measure.
  // The defect is `.settings-menus` ceasing to be a grid, so that is read
  // directly, and any loose field still drawn has to be one column.
  const loose = fields.filter((f) => f.container === 'settings-menus');
  const menuDisplays = JSON.parse(
    await evaluate(`
      JSON.stringify([...document.querySelectorAll('fieldset.settings-menus')]
        .filter((set) => set.offsetParent !== null)
        .map((set) => getComputedStyle(set).display))
    `)
  );
  check(
    menuDisplays.length > 0 &&
      menuDisplays.every((display) => display === 'grid') &&
      loose.every((f) => f.width === widths[0]),
    'and a field written straight into a fieldset is a column, not a whole row',
    JSON.stringify({ menuDisplays, loose: loose.map((f) => f.label) })
  );
  /*
   * And the controls on one row start at one y.
   *
   * A field is a label above a control, so anything that makes one label taller
   * than its neighbour's pushes only that field's control down -- and a hint
   * mark is exactly that: an icon in a line of small caps. Auto-Retreat's pair had
   * one hinted field and one plain one, and the two inputs sat on different
   * lines because of it. Grouped by the row the fields landed on, since a group
   * of four wraps on a narrow dialog and row two is not row one.
   */
  const misaligned = columns
    .flatMap((group) => {
      const byRow = new Map();
      for (const field of group) {
        if (field.control === null) continue;
        byRow.set(field.top, [...(byRow.get(field.top) ?? []), field]);
      }
      return [...byRow.values()];
    })
    .filter((row) => new Set(row.map((f) => f.control)).size > 1);
  check(
    misaligned.length === 0,
    'and the controls on one row start at one y, hint mark above them or not',
    JSON.stringify(misaligned)
  );

  /*
   * Every percentage on this page says what it is worth and where the line is.
   *
   * Two claims, and the second is the one a stylesheet can break silently. The
   * figure is an overlay in the input's own grid cell (`.field-figure`), so
   * "right-aligned, inside the field, clear of the text" is geometry rather than
   * markup; the bar is a background on the input, so what can be asserted is
   * that it is *there* and that its fill and its band are the ones the value
   * implies. A field at 0 draws neither: 0 means never.
   */
  const percents = JSON.parse(
    await evaluate(`
      JSON.stringify([...document.querySelectorAll('.settings-form .settings-field')]
        .map((field) => {
          const input = field.querySelector('input');
          const figure = field.querySelector('.field-figure');
          if (!input || !/^[0-9]*$/.test(input.value)) return null;
          const box = input.getBoundingClientRect();
          const mark = figure ? figure.getBoundingClientRect() : null;
          return {
            label: field.querySelector('span')?.innerText.trim() ?? '',
            value: input.value,
            bar: input.classList.contains('has-bar'),
            fill: input.style.getPropertyValue('--bar-fill'),
            level: input.getAttribute('data-level'),
            figure: figure ? figure.innerText.trim() : null,
            inside: mark ? mark.right <= box.right + 1 && mark.left > box.left : null,
            trailing: mark ? box.right - mark.right < box.width / 2 : null
          };
        })
        .filter((entry) => entry !== null && entry.bar))
    `)
  );
  check(percents.length > 0, 'the health page has percentage fields with a bar');
  check(
    percents.every((entry) => entry.fill === `${entry.value}%`),
    'and each bar is filled to the figure in its own field',
    JSON.stringify(percents.slice(0, 4))
  );
  check(
    percents.every((entry) => ['ok', 'caution', 'critical'].includes(entry.level)),
    'in one of the three bands the vitals card uses',
    JSON.stringify(percents.map((entry) => entry.level))
  );
  const withFigure = percents.filter((entry) => entry.figure);
  check(
    withFigure.length > 0 && withFigure.every((entry) => /^\d+\/\d+$/.test(entry.figure)),
    'and says what the percentage is worth, as x/y',
    JSON.stringify(withFigure.map((entry) => entry.figure))
  );
  check(
    withFigure.every((entry) => entry.inside && entry.trailing),
    'right-aligned inside the field it belongs to',
    JSON.stringify(withFigure.slice(0, 3))
  );

  /* The page the misalignment was reported from, so the geometry above has a
     picture beside it. */
  await capture('smoke-settings-health.png', 'the Health page, whose fields share a column');

  const warning = await evaluate(`
    document.querySelector('.settings-form fieldset[data-fieldset="health-hangup"] .settings-warn')
      ?.innerText ?? ''
  `);
  /*
   * One sentence, in the open. The rule this screen now follows is that an
   * explanation goes behind a hint mark -- and a *warning* about something that
   * can cost a character does not, because a warning nobody sees until
   * afterwards is not a warning. So the assertion is that the warning is drawn
   * in the open, whole, beside the setting -- its words are the dictionary's.
   */
  check(
    copyRx('settings.health.hangUpWarning').test(warning),
    'the hangup setting says what it costs',
    warning.slice(0, 160)
  );

  /* And that escape is on the same screen, above it: the safe option is the
     one somebody should meet first. Read by each fieldset's id. */
  const escapes = JSON.parse(
    await evaluate(`
      JSON.stringify([...document.querySelectorAll('.settings-form fieldset[data-fieldset]')]
        .map((f) => f.dataset.fieldset))
    `)
  );
  check(
    escapes.includes('health-retreat') && escapes.includes('health-hangup'),
    'and names the escape that actually works',
    JSON.stringify(escapes)
  );
  check(
    escapes.includes('health-retreat'),
    'and running away is offered too',
    JSON.stringify(escapes)
  );
  check(
    escapes.indexOf('health-retreat') < escapes.indexOf('health-hangup'),
    'and it comes first, because it is the one that works'
  );
  /*
   * And resting is above both, which is the ordering the whole section is for:
   * the thing a character does about a number *before* it becomes a decision
   * about whether to still be in the room. `automation.health`, MegaMUD's
   * "Rest if below".
   */
  check(
    escapes.includes('health-recover') &&
      escapes.indexOf('health-recover') < escapes.indexOf('health-retreat'),
    'with recovering above both, because it comes first in a fight going wrong',
    JSON.stringify(escapes)
  );

  /*
   * The Movement section, and the layout half of this screen that a DOM
   * assertion about words cannot see.
   *
   * It was reported as a picture: six switches and two counts, each on a line
   * of its own, running off the bottom of the dialog with two thirds of the
   * width empty beside every one of them. A checkbox row took the whole row
   * because its label is a sentence rather than a caption -- true, and not a
   * reason to spend 900px on twenty characters. So a check is two columns now,
   * and this is the measurement of that, because nothing about it changes a
   * single string on the screen.
   *
   * Three things are asserted, and each is a way the change could be wrong:
   * that two switches actually share a line (otherwise nothing happened), that
   * every switch is the same width (the uniform-column rule the fields already
   * follow), and that no field grid overflows -- an item spanning two columns
   * in a grid that has one creates an implicit third and pushes the row out of
   * the dialog, which is the failure the media-query floor exists to prevent.
   */
  check(await showSection('movement'), 'its Movement section is reachable');
  const switches = JSON.parse(
    await evaluate(`
      JSON.stringify([...document.querySelectorAll('.settings-form .settings-check')].map((el) => {
        const box = el.getBoundingClientRect();
        return {
          label: el.innerText.trim(),
          left: Math.round(box.left),
          top: Math.round(box.top),
          width: Math.round(box.width)
        };
      }))
    `)
  );
  check(switches.length >= 4, 'the Movement section draws its switches', String(switches.length));
  const shared = switches.filter((one) =>
    switches.some((other) => other !== one && other.top === one.top)
  );
  check(
    shared.length >= 2,
    'and two switches share a line rather than taking one each',
    JSON.stringify(shared.map((s) => s.label))
  );
  const switchWidths = [...new Set(switches.map((s) => s.width))];
  check(
    switchWidths.length === 1,
    'and every switch is the same width, whichever group it is in',
    JSON.stringify(switchWidths)
  );
  /*
   * The overflow floor, asked of the laid-out element rather than computed from
   * the window: a grid whose item spans more columns than it has does not
   * report an error, it just gets wider than its box.
   */
  const spilling = JSON.parse(
    await evaluate(`
      JSON.stringify([...document.querySelectorAll(
        '.settings-form, .settings-menus, .settings-inline, .settings-advanced-body'
      )].filter((el) => el.scrollWidth > el.clientWidth + 1)
        .map((el) => el.className + ':' + el.scrollWidth + '>' + el.clientWidth))
    `)
  );
  check(spilling.length === 0, 'and no field grid is wider than its box', JSON.stringify(spilling));

  /*
   * And the count a switch discloses lands beside it, not under whichever
   * switch happened to wrap above it. "Bashes per door" beneath "Auto-Pick
   * Locks" is a number attached to the wrong setting, which is the thing that
   * makes this a grouping change and not only a shorter one.
   */
  /*
   * The switch answers, whichever way it starts.
   *
   * It used to have to start **off** — the check clicked it on and failed if it
   * was already checked — which stopped being true on 2026-09-07 when opening
   * a door on a planned way became the default (todo 06). What is being
   * asserted here is the *control*, not the shipped answer, so it presses and
   * reads back the other value; what ships is asserted in `config.test.ts`.
   */
  const doorSwitch = `
    (() => {
      const box = document.querySelector('.settings-check[data-field="open-doors"]');
      const input = box?.querySelector('input');
      if (!input) return 'missing';
      return String(input.checked);
    })()
  `;
  const doorsWere = await evaluate(doorSwitch);
  check(doorsWere !== 'missing', 'opening doors on the way is a switch on this page', doorsWere);
  await evaluate(`
    (() => {
      const box = document.querySelector('.settings-check[data-field="open-doors"]');
      box?.querySelector('input')?.click();
      return true;
    })()
  `);
  const doorsNow = await readUntil(
    () => evaluate(doorSwitch),
    (doorsNow) => doorsNow !== doorsWere
  );
  check(
    doorsNow !== doorsWere,
    'and it can be pressed the other way',
    `${doorsWere} -> ${doorsNow}`
  );
  /*
   * And left **on**, because the count below is disclosed by this switch: the
   * geometry check that follows is about a row that exists only while it is.
   */
  if (doorsNow !== 'true') {
    await evaluate(`
      (() => {
        const box = document.querySelector('.settings-check[data-field="open-doors"]');
        box?.querySelector('input')?.click();
        return true;
      })()
    `);
  }
  await waitFor(async () => evaluate(`!!document.querySelector('[data-field="open-tries"]')`));
  const paired = JSON.parse(
    await evaluate(`
      (() => {
        const box = document.querySelector('.settings-check[data-field="open-doors"]');
        const tries = document.querySelector('[data-field="open-tries"]');
        if (!box || !tries) return JSON.stringify({ found: false });
        const a = box.getBoundingClientRect();
        const b = tries.getBoundingClientRect();
        return JSON.stringify({
          found: true,
          beside: Math.round(b.left) > Math.round(a.left),
          // The count is a label above its control, so it is taller than the
          // switch: what makes them one row is that the switch sits inside the
          // count's vertical span, not that the two tops agree.
          sameRow: a.top >= b.top - 1 && a.bottom <= b.bottom + 1,
          check: [Math.round(a.left), Math.round(a.top), Math.round(a.bottom)],
          count: [Math.round(b.left), Math.round(b.top), Math.round(b.bottom)]
        });
      })()
    `)
  );
  check(
    paired.found && paired.beside && paired.sameRow,
    'and the count it discloses is on the same row, to its right',
    JSON.stringify(paired)
  );

  await capture('smoke-settings-movement.png', 'switches in columns, each with its own count');

  /*
   * The Remotes section: whether this character answers another player's `@`
   * commands, and which ones.
   *
   * It exists because the engine shipped without it and the setting was
   * reachable only by finding `automation.remotes` in the options file -- the
   * same failure as a command nobody can find. So what is asserted is
   * *reachability*: the tab is there, the warning is in the open beside the
   * hangup one, and ticking the box reaches this character's own file rather
   * than only the options file everybody inherits.
   */
  check(await showSection('remotes'), 'its Remotes section is reachable');
  const answering = await evaluate(`
    document.querySelector('.settings-form fieldset[data-fieldset="remotes"] .settings-warn')
      ?.innerText ?? ''
  `);
  /*
   * In the open, not behind a hint mark, for the reason the hangup warning is:
   * what this switch turns on is a channel by which somebody else's typing
   * moves this character, and a warning read afterwards is not a warning.
   */
  /*
   * It used to assert the warning said *everyone* is answered, which was true
   * until the gate was built: the switch now says "be reachable" and the lists
   * say by whom and for what, and a warning still claiming the old behaviour
   * would be the screen describing a client that no longer exists.
   */
  check(
    copyRx('settings.remotes.channelWarning').test(answering),
    'the remotes setting says in the open that the switch alone answers nobody',
    answering.slice(0, 200)
  );

  // The switch ships on (2026-10-07), so it is turned off and then on again,
  // each time read back from the file: the form saves itself.
  const clickAnswering = (checked) =>
    evaluate(`
      (() => {
        const box = document.querySelector('.settings-check[data-field="remotes-enabled"]');
        const input = box?.querySelector('input');
        if (!input || input.checked !== ${checked}) return false;
        input.click();
        return true;
      })()
    `);
  const answeringInFile = async (value) => {
    const shape = new RegExp(`remotes:\\s*\\n\\s*enabled: ${value}`);
    const text = await readUntil(
      () =>
        (async () => {
          const file = path.join(PROFILES_DIR, 'smoke', 'profile.yaml');
          if (!fs.existsSync(file)) return '(no profile file)';
          return fs.readFileSync(file, 'utf8');
        })(),
      (text) => shape.test(text)
    );
    return [
      shape.test(text),
      (text.match(/remotes:[\s\S]{0,40}/)?.[0] ?? '(no remotes block)').replace(/\n/g, ' | ')
    ];
  };
  check(await clickAnswering(true), 'answering ships on and can be switched off');
  const [offInFile, offDetail] = await answeringInFile(false);
  check(offInFile, 'and off reaches this character’s own file', offDetail);
  check(await clickAnswering(false), 'answering can be switched on again');
  const [onInFile, onDetail] = await answeringInFile(true);
  check(onInFile, 'and it reaches this character’s own file, not only the options file', onDetail);

  /*
   * And the grid that arrived with the per-command gate: fifty-seven rows, of
   * which only the ones this client can answer are settable. What is asserted
   * is that *Allow all* reaches the file -- the button exists because granting
   * twenty remotes one click at a time is a control nobody uses, and a bulk
   * action that silently wrote nothing would be indistinguishable from one that
   * worked.
   */
  await waitFor(
    async () =>
      await evaluate(`
      (() => {
        const list = document.querySelector('.remote-list[data-mode="gang"]');
        if (!list) return false;
        const rows = list.querySelectorAll('.remote-rows > li').length;
        return rows > 40;
      })()
    `)
  );
  check(
    await evaluate(`
      (() => {
        const list = document.querySelector('.remote-list[data-mode="gang"]');
        if (!list) return false;
        const rows = list.querySelectorAll('.remote-rows > li').length;
        return rows > 40;
      })()
    `),
    'the gang grid lists the whole @ vocabulary, not only the answerable part'
  );
  // Read off the rows rather than the warning's words: `@relog` and `@panic!`
  // can be granted, and each row says it waits on Allow @relog and @panic!
  // (todo 118).
  check(
    await evaluate(`
      [...document.querySelectorAll('.remote-list[data-mode="gang"] .remote-rows > li')]
        .filter((li) => ['@relog', '@panic!'].includes(li.querySelector('.remote-name')?.innerText))
        .map((li) => li.dataset.settable + ':' + (li.querySelector('.quiet-note') !== null))
        .join(',') === 'true:true,true:true'
    `),
    'and grants what waits on its own switch only with that said on the row'
  );
  check(
    await evaluate(`
      (() => {
        const list = document.querySelector('.remote-list[data-mode="gang"]');
        const button = list?.querySelector('.remote-list-bulk button[data-bulk="allow"]');
        if (!button) return false;
        button.click();
        return true;
      })()
    `),
    'and “Allow all” is one click'
  );
  const grantedInFile = await fileBecomes(
    path.join(PROFILES_DIR, 'smoke', 'profile.yaml'),
    (text) => /gang:[\s\S]{0,400}- health/.test(text)
  );
  check(
    /gang:[\s\S]{0,400}- health/.test(grantedInFile),
    'which reaches the file as a written-out list rather than a wildcard',
    (grantedInFile.match(/gang:[\s\S]{0,80}/)?.[0] ?? '(no gang list)').replace(/\n/g, ' | ')
  );

  /*
   * Auto-combat's settings. Whether it runs is the toolbar's switch, held by
   * the session, so the section has no checkbox for it and draws every field
   * whatever the switch says (todo 20261102-1830-01).
   */
  check(await clickSection('combat'), 'its Combat section is reachable');
  // Drawn first, so the checkbox's absence is read off a section that is there.
  await waitFor(async () =>
    evaluate(`!!document.querySelector('.settings-form fieldset[data-fieldset="combat-attacks"]')`)
  );
  check(
    await evaluate(`!document.querySelector('.settings-check[data-field="combat"]')`),
    'the Combat section has no auto-combat checkbox'
  );
  const verbs = JSON.parse(
    await evaluate(`
      JSON.stringify([...document.querySelectorAll('.settings-form fieldset[data-fieldset]')]
        .map((f) => f.dataset.fieldset))
    `)
  );
  check(
    verbs.includes('combat-attacks'),
    'and it offers what to swing with',
    JSON.stringify(verbs)
  );
  check(verbs.includes('combat-monsters'), 'and what the realm’s own columns refuse');

  /*
   * And the monster list beside it (todo 01, 104). Three assertions, because
   * the thing that could go wrong is not the drawing: the list is merged
   * across global, realm and character, so the form must show this character's
   * OWN rows -- seeding it from the merged list and saving would write the
   * realm's and the global file's rows into this character's file, pinning
   * down rules it was only inheriting.
   */
  check(
    verbs.includes('combat-mob-rules'),
    'and one row per monster for how to treat it',
    JSON.stringify(verbs)
  );
  const ranking = await evaluate(`
    (() => {
      const box = document.querySelector('.settings-form fieldset[data-fieldset="combat-mob-rules"]');
      if (!box) return 'no monster rules fieldset';
      const add = box.querySelector('button.add-step');
      if (!add) return 'no add button';
      const before = box.querySelectorAll('.mob-rule-line').length;
      add.click();
      return JSON.stringify({ before, bands: null });
    })()
  `);
  check(/"before":0/.test(ranking), 'the list starts empty on this character', ranking);
  /** The first monster rule's treatment dropdown. */
  const MOB_PICKER =
    '.settings-form fieldset[data-fieldset="combat-mob-rules"] .mob-rule-line button.select';
  const rowCount = await readUntil(
    () =>
      evaluate(
        `document.querySelectorAll('.settings-form fieldset[data-fieldset="combat-mob-rules"] .mob-rule-line').length`
      ),
    (rows) => rows === 1
  );
  const ranked =
    rowCount === 0
      ? 'no row'
      : JSON.stringify({
          rows: rowCount,
          bands: ((await dropdown.listed(MOB_PICKER)) ?? []).map((row) => row.value)
        });
  check(
    /"rows":1/.test(ranked) && /"never".*"first".*"high".*"default".*"low".*"last"/.test(ranked),
    'and a row offers never-attack ahead of the five bands, in the order they are attacked',
    ranked
  );
  /*
   * A banded row draws how it is fought on a second line under the monster
   * (todo 816). `.settings-steps li` is a flex row, so without the column rule
   * the two lines sat side by side and the name field was squeezed to nothing
   * (2026-10-22, a gravedigger row with no gravedigger on it). Measured, since
   * the DOM was right the whole time.
   */
  await dropdown.choose(MOB_PICKER, 'last');
  const banded = await readUntil(
    () =>
      evaluate(`
    (() => {
      const box = document.querySelector('.settings-form fieldset[data-fieldset="combat-mob-rules"]');
      const li = box?.querySelector('.settings-mob-rules li');
      const line = li?.querySelector('.mob-rule-line');
      const detail = li?.querySelector('.mob-rule-detail');
      const name = line?.querySelector('input[role="combobox"]');
      const select = line?.querySelector('button.select');
      if (!line || !detail || !name || !select) return JSON.stringify({ detail: !!detail });
      const l = line.getBoundingClientRect();
      const d = detail.getBoundingClientRect();
      return JSON.stringify({
        detail: true,
        nameWidth: Math.round(name.getBoundingClientRect().width),
        selectWidth: Math.round(select.getBoundingClientRect().width),
        lineWidth: Math.round(l.width),
        liWidth: Math.round(li.getBoundingClientRect().width),
        detailBelow: d.top >= l.bottom - 1
      });
    })()
  `),
    (read) => /"detail":true/.test(read)
  );
  const bandedRow = (() => {
    try {
      return JSON.parse(banded);
    } catch {
      return {};
    }
  })();
  check(
    bandedRow.detail === true &&
      bandedRow.detailBelow === true &&
      bandedRow.lineWidth === bandedRow.liWidth,
    'and a banded row draws how it is fought on a line of its own, under the monster',
    banded
  );
  // The name takes the row's leftover (`minmax(0, 1fr)`), the dropdown only its
  // own words; squeezed, the name was 0 wide beside a full dropdown.
  check(
    bandedRow.nameWidth >= bandedRow.selectWidth,
    'and the monster name field is at least as wide as the treatment beside it',
    banded
  );
  // Taken back off: this run does not save, and a later assertion reads the
  // same form.
  await evaluate(`
    (() => {
      const box = document.querySelector('.settings-form fieldset[data-fieldset="combat-mob-rules"]');
      const remove = box?.querySelector(${JSON.stringify(
        `.mob-rule-line button[aria-label=${JSON.stringify(copy('settings.combat.mobRuleRemoveAria', { number: 1 }))}]`
      )});
      if (remove) remove.click();
      return true;
    })()
  `);
  /*
   * The rewrite editor (user, 2026-11-09): a record's fields are rows of their
   * own in the sidebar, a brace offers the tags that answer to what follows
   * it, Tab takes one and Escape closes the list before the editor, and a
   * line has room past its last character instead of ending under the
   * scrollbar.
   */
  check(await showSection('rewrites'), 'its Rewrites section is reachable');
  {
    const editPack = await evaluate(`
      (() => {
        const row = [...document.querySelectorAll('.rewrite-list li')].find(
          (li) => li.querySelector('.hint')?.textContent.trim() === ${JSON.stringify(copy('settings.rewrites.entities.inventory'))}
        );
        const edit = row?.querySelector('button');
        edit?.click();
        return !!edit;
      })()
    `);
    check(editPack, 'the inventory design can be opened');
    await shown('.rewrite-editor .rewrite-template');
    check(
      await evaluate(
        `[...document.querySelectorAll('.rewrite-sidebar .rewrite-record .rewrite-field-row code')].some((code) => code.textContent === '{item.action.autoDrop}')`
      ),
      'and the item actions are rows in its sidebar'
    );
    const original = await evaluate(
      `document.querySelector('.rewrite-editor .rewrite-template').value`
    );
    await evaluate(`
      (() => {
        const area = document.querySelector('.rewrite-editor .rewrite-template');
        area.focus();
        area.setSelectionRange(area.value.length, area.value.length);
        return true;
      })()
    `);
    await cdp('Input.insertText', { text: '\n{item.action.au' });
    await shown('.rewrite-editor .tag-options');
    const offered = await evaluate(
      `[...document.querySelectorAll('.rewrite-editor .tag-options li code')].map((code) => code.textContent).join(' ')`
    );
    check(
      offered.startsWith('{item.action.autoDrop}'),
      'typing a brace offers the tags that answer to it',
      offered.slice(0, 120)
    );
    await cdp('Input.dispatchKeyEvent', {
      type: 'rawKeyDown',
      key: 'Tab',
      code: 'Tab',
      windowsVirtualKeyCode: 9
    });
    await cdp('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key: 'Tab',
      code: 'Tab',
      windowsVirtualKeyCode: 9
    });
    await waitFor(async () =>
      (
        await evaluate(`document.querySelector('.rewrite-editor .rewrite-template').value`)
      ).endsWith('{item.action.autoDrop}')
    );
    check(
      (
        await evaluate(`document.querySelector('.rewrite-editor .rewrite-template').value`)
      ).endsWith('\n{item.action.autoDrop}'),
      'and Tab puts the whole tag in place of what was typed'
    );
    await cdp('Input.insertText', { text: ' {bri' });
    await shown('.rewrite-editor .tag-options');
    await cdp('Input.dispatchKeyEvent', {
      type: 'rawKeyDown',
      key: 'Escape',
      code: 'Escape',
      windowsVirtualKeyCode: 27
    });
    await cdp('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key: 'Escape',
      code: 'Escape',
      windowsVirtualKeyCode: 27
    });
    await waitFor(
      async () => !(await evaluate(`!!document.querySelector('.rewrite-editor .tag-options')`))
    );
    check(
      !(await evaluate(`!!document.querySelector('.rewrite-editor .tag-options')`)) &&
        (await evaluate(`!!document.querySelector('.rewrite-editor')`)),
      'and Escape closes the list and leaves the editor open'
    );
    /*
     * The room past the longest line: the frame scrolls as far as the line's
     * width plus the textarea's right padding, which a textarea scrolling
     * itself leaves out.
     */
    const room = JSON.parse(
      await evaluate(`
        (() => {
          const area = document.querySelector('.rewrite-editor .rewrite-template');
          if (!area) return JSON.stringify({ past: -1, padding: 0, missing: true });
          const frame = area.parentElement;
          const style = getComputedStyle(area);
          const context = document.createElement('canvas').getContext('2d');
          context.font = style.font;
          const longest = Math.max(...area.value.split('\\n').map((line) => context.measureText(line).width));
          const end = longest + parseFloat(style.paddingLeft);
          return JSON.stringify({ past: Math.round(frame.scrollWidth - end), padding: parseFloat(style.paddingRight) });
        })()
      `)
    );
    check(
      room.past >= room.padding - 2,
      'and a long line has room past its last character',
      JSON.stringify(room)
    );
    await capture('smoke-rewrite-editor.png', 'the rewrite editor with a tag completed');
    await evaluate(`
      (() => {
        const area = document.querySelector('.rewrite-editor .rewrite-template');
        if (!area) return false;
        const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
        set.call(area, ${JSON.stringify(original)});
        area.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
      })()
    `);
    await evaluate(`document.querySelector('.rewrite-editor-done')?.click() ?? true`);
    await waitFor(async () => !(await evaluate(`!!document.querySelector('.rewrite-editor')`)));
  }

  /*
   * The loops a character walks, in the Hunting section.
   *
   * The client ships 420 of MegaMUD's own in resources/loops/megamud.yaml, and
   * until this existed the only way to use one was to open that file, find a
   * loop among four hundred, and paste it into a character by hand. That is
   * the same failure as a command nobody can find: the feature was there and
   * was reachable only by somebody who already knew it was.
   *
   * So what is asserted here is the whole gesture -- the shelf opens, it is
   * full, a search narrows it, a click puts a loop on this character and
   * another takes it off -- because every one of those is a step where a
   * feature stops being reachable.
   */
  check(await showSection('hunting'), 'its Hunting section is reachable');
  {
    const legends = JSON.parse(
      await evaluate(
        `JSON.stringify([...document.querySelectorAll('.settings-form fieldset[data-fieldset]')].map((f) => f.dataset.fieldset))`
      )
    );
    check(
      legends.includes('loops'),
      'the Hunting section offers this character’s loops',
      JSON.stringify(legends)
    );

    /* The character's own list first: it states one in its profile, and a form
       that did not show it would write over it on the next save. */
    const listed = () =>
      evaluate(
        `JSON.stringify([...document.querySelectorAll('.settings-loops .loop-name')].map((n) => n.innerText.trim()))`
      ).then(JSON.parse);
    const already = await listed();
    check(
      already.some((name) => /smoke loop/i.test(name)),
      'and shows the loop this character already walks',
      JSON.stringify(already)
    );

    check(
      await evaluate(`
        (() => {
          const add = document.querySelector('fieldset[data-fieldset="loops"] button.add-step');
          if (add) add.click();
          return !!add;
        })()
      `),
      'the shelf can be opened'
    );
    // The catalogue crosses IPC on the first open; four hundred loops out of
    // a file, so it is not instant.
    const shelved = await readUntil(
      () => evaluate(`document.querySelectorAll('.loop-options li').length`),
      (shelved) => shelved > 400
    );
    check(shelved > 400, 'and it is full of the loops the client ships', `${shelved} on the shelf`);

    // Narrowing it: a row is found by its area, the name whoever recorded it
    // gave it, or any room it walks through, so a word finds a run of them.
    await type('.loop-search input', 'sewer');
    const narrowed = await readUntil(
      () => evaluate(`document.querySelectorAll('.loop-options li').length`),
      (narrowed) => narrowed > 0 && narrowed < shelved
    );
    check(narrowed > 0 && narrowed < shelved, 'and typing narrows it', `${narrowed} match "sewer"`);

    const firstMatch = await evaluate(
      `document.querySelector('.loop-options .loop-name')?.innerText.trim() ?? ''`
    );
    await evaluate(`document.querySelector('.loop-options button').click(), true`);
    const chosen = await readUntil(
      () => listed(),
      (chosen) => chosen.includes(firstMatch) && chosen.length === already.length + 1
    );
    check(
      chosen.includes(firstMatch) && chosen.length === already.length + 1,
      'clicking one puts it on this character, beside what it already walks',
      `${firstMatch} -> ${JSON.stringify(chosen)}`
    );
    /* A shelf row that is already on this character says so, in the same place
       and the same way for every row -- otherwise "is this one on?" is a
       question you answer by scrolling somewhere else. */
    check(
      await evaluate(`document.querySelector('.loop-options button')?.dataset.taken === 'true'`),
      'and the shelf row says it is taken'
    );

    // The same gesture takes it off, which is why a row toggles rather than
    // adds: choosing one already on cannot quietly add a second under one name.
    await evaluate(`document.querySelector('.loop-options button').click(), true`);
    await waitFor(async () => JSON.stringify(await listed()) === JSON.stringify(already));
    check(
      JSON.stringify(await listed()) === JSON.stringify(already),
      'and clicking it again takes it back off, leaving the rest alone'
    );

    // Put it on again and take it off from the character's own list this time
    // -- the two removals are different controls and both have to work.
    await evaluate(`document.querySelector('.loop-options button').click(), true`);
    await waitFor(async () => (await listed()).length === already.length + 1);
    check((await listed()).length === already.length + 1, 'a loop goes back on');
    await evaluate(
      `[...document.querySelectorAll('.settings-loops li button')].at(-1).click(), true`
    );
    await waitFor(async () => JSON.stringify(await listed()) === JSON.stringify(already));
    check(
      JSON.stringify(await listed()) === JSON.stringify(already),
      'and the × on its own row takes it off too, and only it',
      JSON.stringify(await listed())
    );

    check(
      await evaluate(`
        (() => {
          const done = document.querySelector('.loop-picker-head > button');
          if (done) done.click();
          return !!done;
        })()
      `),
      'the shelf puts itself away'
    );
    await waitFor(async () => await evaluate(`!document.querySelector('.loop-picker')`));
    check(await evaluate(`!document.querySelector('.loop-picker')`), 'and it is gone');
  }

  // The realm database, which is what makes a character on a derivative able to
  // route at all -- back in Profile, where "Realm data" lives.
  check(await showSection('profile'), 'back to Character');
  /*
   * The menus on the way in, as a list rather than four named fields.
   *
   * MajorMUD, GreaterMUD, Paradigm and Shift all have different menu systems,
   * and MajorMUD behind WorldGroup can put any amount of custom ANSI and any
   * number of menus in between -- so `selection`, `realm`, `character` and
   * `enterRealm` were one realm's layout written into the client's vocabulary.
   *
   * On the *realm*, because that is what it belongs to: every character on one
   * realm meets the same menus, and a script stored per character is the same
   * answer written out four times with four places to drift.
   */
  {
    check(
      await showCrumb('.settings-head .crumb', copy('settings.crumbs.realms')),
      'the Realms page is reachable'
    );

    const legends = JSON.parse(
      await evaluate(
        `JSON.stringify([...document.querySelectorAll('.settings-form fieldset[data-fieldset]')].map((f) => f.dataset.fieldset))`
      )
    );
    check(
      legends.includes('realm-login'),
      'a realm says how to get through its menus',
      JSON.stringify(legends)
    );

    const rowsNow = () => evaluate(`document.querySelectorAll('.settings-steps li').length`);
    const before = await rowsNow();

    // The `+`: as many rows as a realm asks for.
    check(
      await evaluate(`
        (() => {
          const add = document.querySelector('fieldset[data-fieldset="realm-login"] button.add-step');
          if (!add) return false;
          add.click();
          return true;
        })()
      `),
      'and offers a + to add another'
    );
    const after = await readUntil(
      () => rowsNow(),
      (after) => after === before + 1
    );
    check(after === before + 1, 'which adds a row', `${before} -> ${after}`);

    // Two fields per row -- when this arrives, send that -- and one box for a
    // pager, which is answered every time it arrives rather than once
    // (`LoginStep.repeat`). Enter is always sent, so a blank answer is a bare
    // Enter.
    check(
      await evaluate(`
        (() => {
          const row = document.querySelector('.settings-steps li:not(.settings-login-head)');
          if (!row) return false;
          const fields = row.querySelectorAll('input:not([type=checkbox])').length;
          const boxes = row.querySelectorAll('input[type=checkbox]').length;
          return fields === 2 && boxes === 1;
        })()
      `),
      'each row is a prompt, the answer to it, and whether it is answered every time'
    );

    // And taken away again, so this leaves the form as it found it.
    check(
      await evaluate(`
        (() => {
          const rows = [...document.querySelectorAll('.settings-steps li')];
          const last = rows[rows.length - 1];
          const remove = last?.querySelector('button');
          if (!remove) return false;
          remove.click();
          return true;
        })()
      `),
      'and a row can be removed'
    );
    await waitFor(async () => (await rowsNow()) === before);
    check((await rowsNow()) === before, 'leaving the script as it was');

    /*
     * The loops that belong to the *place*.
     *
     * A loop names rooms in a realm, so it is a fact about where you are
     * playing rather than about who is walking it -- and one recorded here is
     * walked by every character that plays there without any of them stating
     * anything.
     */
    const serverLegends = JSON.parse(
      await evaluate(
        `JSON.stringify([...document.querySelectorAll('.settings-form fieldset[data-fieldset]')].map((f) => f.dataset.fieldset))`
      )
    );
    check(
      serverLegends.includes('loops'),
      'and offers the loops every character playing there walks',
      JSON.stringify(serverLegends)
    );

    /*
     * And the map every character playing here walks.
     *
     * On the realm rather than on the character: two characters on one realm
     * cannot be walking two different maps, and stated per character it was the
     * same answer written out once each with as many places to drift -- a third
     * character added later silently got the shipped world instead. It was on
     * the character's own page until 2026-08-30, which is where this check used
     * to be.
     */
    check(
      await evaluate(`!!document.querySelector('.settings-file input')`),
      'a realm can be pointed at its own world database'
    );

    check(
      await showCrumb('.settings-head .crumb', copy('settings.crumbs.characters')),
      'back to the characters'
    );
  }

  // The page arriving is the positive control: without it, "no world database
  // field" is equally true of a page that has not been drawn yet.
  await waitFor(async () => evaluate(`!!document.querySelector('.settings-nav')`));
  check(
    !(await evaluate(`!!document.querySelector('.settings-file input')`)),
    'and a character no longer states one of its own'
  );

  /*
   * Alerts, which is a section for a config block that had none.
   *
   * `ui.alerts` was added and the form did not expose it, which is the exact
   * trap the template rule exists for: a setting nobody can see is a setting
   * nobody uses, and it is how automatic login shipped, was verified, and still
   * appeared completely broken.
   */
  /*
   * The one sentence, and that it is *reachable*.
   *
   * The screen used to explain itself in prose beside every field — all true,
   * and four sentences between somebody and the number they came to change.
   * The explanation moved behind a mark; a mark nobody can open is worse than
   * the prose was, so what is asserted is that clicking one shows a sentence
   * and that the field it belongs to points at it.
   */
  // Click, *then* read, on two calls: reading in the same expression as the
  // click reads the DOM React has not re-rendered yet. Second time this has
  // been the difference between a check and a check that asserts the opposite.
  await evaluate(`
    (() => {
      const mark = document.querySelector('.settings-form .hint-button');
      if (mark) mark.click();
      return !!mark;
    })()
  `);
  const hinted = await readUntil(
    () =>
      evaluate(`
    (() => {
      const bubble = document.querySelector('.settings-form .hint-bubble:not([hidden])');
      if (!bubble) return 'nothing opened';
      const described =
        document.querySelector('.settings-form [aria-describedby="' + bubble.id + '"]');
      return JSON.stringify({ text: bubble.innerText.trim().slice(0, 40), tied: !!described });
    })()
  `),
    (hinted) => /"tied":true/.test(hinted) && /"text":"[^"]{10,}/.test(hinted)
  );
  check(
    /"tied":true/.test(hinted) && /"text":"[^"]{10,}/.test(hinted),
    'a hint opens one sentence, tied to the field it explains',
    hinted
  );
  check(
    Number(await evaluate(`document.querySelectorAll('.settings-form em.hint').length`)) === 0,
    'and no field explains itself in prose beside the value any more'
  );

  check(await clickSection('alerts'), 'its Alerts section is reachable');
  /*
   * The player's own rows, which are the only place alerts are configured
   * (todo 02). It asserted a severity floor and eleven mute checkboxes until
   * then; every question those answered is a row, and the two surfaces were a
   * second way of asking one question.
   *
   * The shipped rows are what a fresh client draws, so the count is the
   * positive control: a list that failed to render would satisfy "no floor"
   * perfectly.
   */
  const alerting = await readUntil(
    () =>
      evaluate(`
    (() => {
      const box = document.querySelector('.settings-form fieldset[data-fieldset="alerts-rules"]');
      if (!box) return 'no alert rules fieldset';
      const rows = [...box.querySelectorAll('.settings-alerts > li')];
      return JSON.stringify({
        rows: rows.length,
        on: rows.map((row) => row.querySelector('button.select')?.dataset.value ?? null),
        floor: !!document.querySelector('.settings-form [name="alert-min"]'),
        muted: [...document.querySelectorAll('.settings-form [name^="mute-"]')].length
      });
    })()
  `),
    (alerting) => /"rows":[1-9]/.test(alerting) && /"floor":false/.test(alerting)
  );
  check(
    /"rows":[1-9]/.test(alerting) &&
      /"floor":false/.test(alerting) &&
      /"muted":0/.test(alerting) &&
      /"health"/.test(alerting),
    'and offers the player\u2019s own alert rows, with no floor and no mute list beside them',
    alerting
  );

  /*
   * The rows line up (todo 03), and every heading stands over the control it
   * names (2026-09-13).
   *
   * They were flex lines whose controls came and went per row, so no two rows
   * put the same control in the same place. They are one grid now -- the list
   * owns the tracks and the heading and the rows are `subgrid` -- so the
   * assertions are the two a shared track makes true and two copies of a
   * template do not: every row's control starts at the same x as every other
   * row's, and the heading over each column starts there too.
   *
   * The heading was its own copy of `grid-template-columns` until then, which
   * agreed with the rows only by arithmetic; this is what catches it drifting.
   */
  const aligned = await evaluate(`
    (() => {
      const rows = [...document.querySelectorAll('.settings-alerts > li:not(.alert-heading)')];
      if (rows.length < 2) return 'fewer than two rows';
      const head = (column) =>
        document.querySelector('.settings-alerts .alert-heading [data-column="' + column + '"]');
      if (!head('event') || !head('level')) return 'no heading row';
      const left = (el) => Math.round(el.getBoundingClientRect().left);
      const columnOf = (row, name) => {
        const el = row.querySelector('[name$="-' + name + '"]');
        return el ? left(el) : null;
      };
      const events = rows.map((row) => columnOf(row, 'on')).filter((x) => x !== null);
      const levels = rows.map((row) => columnOf(row, 'level')).filter((x) => x !== null);
      const same = (xs) => xs.length > 1 && new Set(xs).size === 1;
      /*
       * A heading is over its column when it shares the left edge of the
       * control beneath it -- within a pixel, because a dropdown's border box
       * and a span's are not the same box.
       */
      const near = (a, b) => a !== null && b !== null && Math.abs(a - b) <= 2;
      const over = {
        event: near(left(head('event')), events[0] ?? null),
        level: near(left(head('level')), levels[0] ?? null)
      };
      return JSON.stringify({
        events,
        levels,
        lined: same(events) && same(levels),
        over,
        headed: over.event && over.level
      });
    })()
  `);
  check(
    /"lined":true/.test(aligned),
    'and every row puts its controls in the same columns',
    aligned
  );
  check(
    /"headed":true/.test(aligned),
    'and every column heading stands over the control it names',
    aligned
  );

  /*
   * The switch is a bare switch under its heading, not a labelled field in the
   * row.
   *
   * A column heading is where a table says what a cell is; a label beside each
   * switch is the same word drawn once per row. The label survives as an
   * `aria-label` for a reader who cannot see the column, so this asserts both
   * halves.
   */
  const switched = await evaluate(`
    (() => {
      const box = document.querySelector('.settings-alerts [name$="-0-enabled"]');
      if (!box) return 'no enabled switch';
      const head = document.querySelector('.settings-alerts .alert-heading [data-column="enabled"]');
      return JSON.stringify({
        labelled: !box.closest('label'),
        named: (box.getAttribute('aria-label') ?? '').length > 0,
        head: head?.innerText.trim().toLowerCase() ?? null
      });
    })()
  `);
  check(
    /"labelled":true/.test(switched) &&
      /"named":true/.test(switched) &&
      isCopy(JSON.parse(switched).head, 'settings.alerts.columnEnabled'),
    'and the switch is bare under its own heading, named for a screen reader',
    switched
  );

  /*
   * A row is reordered by the grip that leads it (2026-11-19), dragged or
   * moved with the arrow keys while it has focus.
   *
   * Order decides -- the first enabled row claiming a notice wins. The key is
   * the half a harness can press: the first row goes down a place and the
   * focus goes with it, then comes back, so the shipped order is what stays.
   * Two rows naming the same event would swap unseen, so that they differ is
   * asserted first.
   */
  const firstTwoEvents = () =>
    evaluate(`
      JSON.stringify([...document.querySelectorAll('.settings-alerts [name$="-on"]')]
        .slice(0, 2).map((picker) => picker.dataset.value))
    `);
  const pressOnGrip = (index, key) =>
    evaluate(`
      (() => {
        const grip = document.querySelectorAll('.settings-alerts [data-reorder-grip]')[${index}];
        if (!grip) return false;
        grip.focus();
        grip.dispatchEvent(new KeyboardEvent('keydown', { key: '${key}', bubbles: true }));
        return true;
      })()
    `);
  const shippedOrder = JSON.parse(await firstTwoEvents());
  check(
    shippedOrder.length === 2 && shippedOrder[0] !== shippedOrder[1],
    'the first two alert rows name different events',
    JSON.stringify(shippedOrder)
  );
  const swappedOrder = JSON.stringify([shippedOrder[1], shippedOrder[0]]);
  check(await pressOnGrip(0, 'ArrowDown'), 'and the first row leads with a grip');
  check(
    (await readUntil(firstTwoEvents, (order) => order === swappedOrder)) === swappedOrder,
    'and the down arrow on its grip moves the row down a place',
    swappedOrder
  );
  check(
    await evaluate(
      `document.activeElement === document.querySelectorAll('.settings-alerts [data-reorder-grip]')[1]`
    ),
    'and the focus goes with the row',
    await evaluate(
      `(() => { const at = document.activeElement; return at === null ? 'nothing' : at.tagName.toLowerCase() + '.' + at.className + ' ' + (at.getAttribute('aria-label') ?? at.getAttribute('name') ?? ''); })()`
    )
  );
  check(await pressOnGrip(1, 'ArrowUp'), 'and the row still leads with a grip in its new place');
  check(
    (await readUntil(firstTwoEvents, (order) => order === JSON.stringify(shippedOrder))) ===
      JSON.stringify(shippedOrder),
    'and the up arrow moves it back'
  );

  /*
   * What a row does when it fires is chips on the row, and the two that
   * qualify a notification are drawn only on a row that notifies.
   */
  const chips = await evaluate(`
    (() => {
      const rows = [...document.querySelectorAll('.settings-alerts > li:not(.alert-heading)')];
      const stray = rows.filter((row) => {
        const notify = row.querySelector('[name$="-notify"]');
        const qualifier = row.querySelector('[name$="-while-focused"]');
        return !notify || notify.checked !== !!qualifier;
      }).length;
      return JSON.stringify({
        rows: rows.length,
        chipped: rows.every((row) => !!row.querySelector('.toggle-chip [name$="-alert"]')),
        stray
      });
    })()
  `);
  check(
    /"rows":[1-9]/.test(chips) && /"chipped":true/.test(chips) && /"stray":0\b/.test(chips),
    'and each row says what it does in chips, the notification\u2019s two only where it notifies',
    chips
  );

  /* The picker offers happenings, not the buckets the client sorts them into. */
  const events = await dropdown.listed('.settings-alerts [name$="-on"]');
  const offered =
    events === null
      ? 'no event picker'
      : JSON.stringify({
          groups: new Set(events.map((row) => row.group)).size,
          options: events.map((row) => row.label).slice(0, 60)
        });
  check(
    // More than one group, however many digits that is: `[2-9]` read "11" as a
    // single digit and failed on a picker that was right.
    /"groups":(?:[2-9]|\d{2,})/.test(offered) &&
      copyRx('settings.alerts.event.died').test(offered) &&
      copyRx('settings.alerts.event.attacked').test(offered),
    'and names events in plain English, grouped',
    offered
  );

  await capture('smoke-settings-alerts.png', 'the Alerts rows, lined up in their columns');
  check(await showSection('profile'), 'and back to Character');

  /*
   * The client's own settings, and the defaults a new realm or character
   * starts from -- two pages over one file.
   *
   * They exist because every setting in the options file used to be reachable
   * only by finding the file and reading the comments in it, and they are two
   * rather than one because "make the console bigger" and "stop every new
   * character resting at 60%" are not the same question. Driven end to end
   * rather than unit-tested alone: what matters is that a number typed here
   * reaches the YAML on disk, which is the path a form can quietly not have.
   */
  {
    check(
      await showCrumb('.settings-head .crumb', copy('settings.crumbs.mudEngine')),
      'the MudEngine page is reachable'
    );

    const sections = JSON.parse(
      await evaluate(
        `JSON.stringify([...document.querySelectorAll('.settings-nav-section')].map((c) => c.dataset.section))`
      )
    );
    /*
     * Only what the client itself is: nothing here belongs to a realm or to a
     * character, which is the whole reason the page was split in two.
     *
     * There is no Accounts section: every character carries its own username
     * and password inline, on its own page -- there is no shared credential
     * store for a MudEngine-level page to hold.
     */
    check(
      sections.includes('appearance') &&
        sections.includes('records') &&
        !sections.some((id) => ['accounts', 'combat', 'realm', 'profile'].includes(id)),
      'and holds the client itself, and nothing about a realm or a character',
      JSON.stringify(sections)
    );

    /*
     * The settings most people should never have to see, behind one press.
     * `cp437` is the example that made the case: the right answer for every
     * realm this client speaks to, and impossible to choose well without
     * already knowing what it is.
     */
    check(
      await evaluate(`!!document.querySelector('.settings-advanced')`),
      'an Advanced disclosure holds what has a right answer already'
    );
    check(
      await evaluate(`!document.querySelector('.settings-advanced-body')`),
      'and it is closed until it is asked for'
    );
    check(
      (await evaluate(`document.querySelector('.settings-advanced-toggle').click(), true`)) &&
        (await shown('.settings-advanced-body')),
      'and opens on a press'
    );

    // A number that reaches the file. The console font size, because it is on
    // the first section and its effect is visible in the client afterwards.
    await evaluate(`
      (() => {
        const input = document.querySelector('.settings-form label[data-field="global-font-size"] input');
        if (!input) return false;
        const set = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
        set.call(input, '17');
        input.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
      })()
    `);
    /*
     * No click: the Save button is gone, and what replaced it is the point.
     * A change is written on its own after the debounce -- the one thing on
     * this screen that could be forgotten, and forgetting it was silent.
     */
    const written = await fileBecomes(CONFIG, (text) => /size: 17/.test(text));
    check(
      /size: 17/.test(written),
      'a change made here saves itself into the options file, with no Save button'
    );
    /*
     * Read until it has stopped saying `Saving…`: the file is written before
     * the form is told the write finished, so the assertion on the words has
     * to wait for the words rather than for the file.
     */
    const says = await readUntil(
      () =>
        evaluate(
          `JSON.stringify({ state: document.querySelector('.settings-saving')?.dataset.state ?? '', text: document.querySelector('.settings-saving')?.innerText ?? '' })`
        ).then(JSON.parse),
      (now) => now.state === 'saved'
    );
    check(
      says.state === 'saved' && copyRx('settings.formActions.saved').test(says.text),
      'and the form says so, since there is no click to tie it to',
      JSON.stringify(says)
    );
    // The user's own file, patched rather than replaced: the comments in it are
    // the documentation, and there is only one of these.
    // Patched, never replaced: this file is the annotated template somebody
    // has been editing since first run, and there is only one of these.
    check(
      /scrollback: 12345/.test(written) && /host: 127\.0\.0\.1/.test(written),
      'and the rest of the file is left as it was'
    );

    /*
     * The client's own mark, and the switch that hides it.
     *
     * Two halves, and the second is the one that has ever been the bug: a
     * setting written into the file that nothing reads is a checkbox somebody
     * ticks and then waits to see work. So the mark is checked in the DOM
     * *and* the file is checked for the key, and then it is turned back on —
     * the screen is a sibling of the workspace rather than a replacement for
     * it, so the card rail stays mounted while this runs.
     */
    check(
      await evaluate(`!!document.querySelector('.tab-rail .app-mark')`),
      'the client draws its own mark at the head of the character tabs by default'
    );
    const markSwitch = `
      (() => {
        const box = document.querySelector(
          '.settings-form label[data-field="global-show-logo"] input[type="checkbox"]'
        );
        if (!box) return false;
        box.click();
        return true;
      })()
    `;
    check(await evaluate(markSwitch), 'and the Appearance section offers a switch for it');
    const hidden = await fileBecomes(CONFIG, (text) => /showLogo: false/.test(text));
    check(/showLogo: false/.test(hidden), 'turning it off reaches the options file');
    /*
     * Two effects, and the file is the faster of them: the write lands on the
     * debounce and the rail redraws on the config being read back, so waiting
     * on the file alone reads the rail one push early. The mark going is its
     * own wait — which is the whole point of this half of the check, since a
     * setting written into a file that nothing reads is the failure it exists
     * to catch.
     */
    await gone('.tab-rail .app-mark');
    check(
      !(await evaluate(`!!document.querySelector('.tab-rail .app-mark')`)),
      'and the mark actually goes'
    );
    // Back on, so the screenshots below and the rest of the run see the client
    // as it ships.
    check(await evaluate(markSwitch), 'and the switch turns it back on');
    await waitFor(async () => await evaluate(`!!document.querySelector('.tab-rail .app-mark')`));
    check(
      await evaluate(`!!document.querySelector('.tab-rail .app-mark')`),
      'and the mark comes back'
    );

    /*
     * The other half of the same file: what a new realm and a new character
     * start from.
     *
     * Its own page because it answers a different question, and the check is
     * that it says so -- a page of starting values that does not tell you they
     * are starting values reads as a second, contradictory set of live
     * settings.
     */
    check(
      await showCrumb('.settings-head .crumb', copy('settings.crumbs.global')),
      'the Global page is reachable'
    );

    const defaults = JSON.parse(
      await evaluate(
        `JSON.stringify([...document.querySelectorAll('.settings-nav-section')].map((c) => c.dataset.section))`
      )
    );
    /*
     * `Character` is deliberately absent: the world database was the only
     * thing on it, and a map is a fact about a realm rather than about a
     * character, so the section went with the field (2026-08-30). A heading
     * with nothing under it is a control that does nothing.
     */
    check(
      defaults.includes('realm') && !defaults.includes('profile') && defaults.includes('combat'),
      'and offers what a new realm and a new character start with',
      JSON.stringify(defaults)
    );
    check(
      copyRx('settings.global.startingValuesNote').test(
        await evaluate(`document.querySelector('.settings-form .settings-note')?.innerText ?? ''`)
      ),
      'and says outright that they are starting values, copied when you make one'
    );

    // Worth looking at while it is open: this page and the character form are
    // the two halves of the same vocabulary, and a screenshot of each is how a
    // wording that drifted between them gets noticed.
    await capture('smoke-defaults.png', 'the Global page');

    // Compare Recommended Settings is about one character, so the Global page has none;
    // the check on the Characters page below is the positive control that the selector finds the button.
    check(
      (await evaluate(`document.querySelectorAll('.settings-head .settings-compare').length`)) ===
        0,
      'the Global page’s heading has no Compare Recommended Settings'
    );

    check(
      await showCrumb('.settings-head .crumb', copy('settings.crumbs.characters')),
      'back to the characters again'
    );
    const compare = await evaluate(`(() => {
      const button = document.querySelector('.settings-head .settings-compare[data-compare="recommended"]');
      const close = document.querySelector('.settings-head > button.quiet');
      const crumbs = document.querySelector('.settings-head h2');
      if (!button || !close || !crumbs) return null;
      const box = (el) => el.getBoundingClientRect();
      return {
        text: button.innerText.trim(),
        afterCrumbs: box(button).left >= box(crumbs).right,
        beforeClose: box(button).right <= box(close).left,
        outlined: getComputedStyle(button).borderTopWidth !== '0px',
        inActions: document.querySelectorAll('.settings-actions .settings-compare').length
      };
    })()`);
    check(
      compare !== null &&
        copyWhole('saneDefaults.compare').test(compare.text) &&
        compare.afterCrumbs &&
        compare.beforeClose &&
        compare.outlined &&
        compare.inActions === 0,
      'a character’s heading has Compare Recommended Settings, outlined, between the pages and the close glyph',
      JSON.stringify(compare)
    );
    const megamud = await evaluate(`(() => {
      const button = document.querySelector('.settings-head .settings-compare[data-compare="megamud"]');
      const close = document.querySelector('.settings-head > button.quiet');
      if (!button || !close) return null;
      return {
        text: button.innerText.trim(),
        beforeClose: button.getBoundingClientRect().right <= close.getBoundingClientRect().left
      };
    })()`);
    check(
      megamud !== null && copyWhole('megamud.import').test(megamud.text) && megamud.beforeClose,
      'and Import From MegaMUD beside it',
      JSON.stringify(megamud)
    );

    /*
     * The dialog is drawn like the settings page (the user, 2026-11-30): a
     * rail of the page's sections and each change as its field, in the words
     * the page uses. Those words are read off the form behind it, so this is
     * the one place that shows a field the dialog could not place.
     */
    await evaluate(
      `document.querySelector('.settings-head .settings-compare[data-compare="recommended"]').click(), true`
    );
    const drawn = await waitFor(() =>
      evaluate(`(() => {
        const dialog = document.querySelector('.sane-compare-dialog');
        if (!dialog) return null;
        const fields = [...dialog.querySelectorAll('.sane-compare-field')];
        // Drawn once the form behind has been read: a first paint has every change on the last page.
        if (dialog.querySelector('.settings-warn') === null && dialog.querySelectorAll('fieldset').length === 0)
          return null;
        return {
          warn: dialog.querySelector('.settings-warn')?.innerText ?? null,
          title: dialog.querySelector('h2')?.innerText ?? '',
          pages: [...dialog.querySelectorAll('.sane-compare-page .settings-nav-section')].map((b) => b.innerText.replace(/\\s+/g, ' ').trim()),
          legends: [...dialog.querySelectorAll('fieldset > legend')].map((l) => l.innerText.trim()),
          labels: fields.map((f) => f.querySelector('span')?.innerText.trim() ?? ''),
          values: fields.map((f) => f.querySelector('.sane-compare-value')?.innerText.trim() ?? ''),
          behind: document.querySelectorAll('form.settings-form .settings-section-heading').length,
          width: Math.round(dialog.getBoundingClientRect().width),
          overflows: dialog.scrollWidth > dialog.clientWidth,
          // Above the settings panel it was opened from.
          onTop: (() => {
            const box = dialog.getBoundingClientRect();
            const at = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
            return at !== null && dialog.contains(at);
          })()
        };
      })()`)
    );
    await capture(
      'smoke-compare.png',
      'Compare Recommended Settings, drawn like the settings page'
    );
    check(
      drawn !== null &&
        drawn.warn === null &&
        drawn.pages.length > 1 &&
        drawn.legends.length > 0 &&
        drawn.labels.length > 0 &&
        // A label that is a path is a setting the form behind did not draw a field for.
        drawn.labels.every((label) => !/^[a-z]+(\.[a-zA-Z]+)+$/.test(label)) &&
        // A label is the field's few words, never the hint beside them.
        drawn.labels.every((label) => label.length > 0 && label.length <= 40) &&
        // A share reads as the percent the page types, never as the file's fraction.
        drawn.values.every((value) => value.length > 0 && !/\b0\.\d+\b/.test(value)) &&
        drawn.behind > 1 &&
        drawn.onTop &&
        !drawn.overflows,
      'it opens on a rail of the page’s sections, each change a field in the page’s words and figures',
      JSON.stringify(drawn)
    );
    await evaluate(`(() => {
      const cancel = [...document.querySelectorAll('.sane-compare-dialog .reset-actions button')].find((b) => b.className === 'quiet');
      cancel?.click();
      return true;
    })()`);
    check(
      await waitFor(() =>
        evaluate(
          `document.querySelector('.sane-compare-dialog') === null && document.querySelectorAll('form.settings-form .settings-section-heading').length === 0`
        )
      ),
      'and Cancel closes it and gives the form behind back its one section'
    );
  }

  // Worth looking at while it is open, rather than after it has closed.
  await capture('smoke-settings.png', 'the settings screen');

  /*
   * Editing a character must not lose its password.
   *
   * The screen is never told what the password is, so a blank field means "I
   * did not touch this" — and getting that wrong would silently lock a
   * character out of its account, with a login that stops working as the only
   * sign. Driven through the real form rather than the editor, because the
   * risk is the form deciding to send a blank.
   */
  {
    const freshly = path.join(PROFILES_DIR, 'freshly', 'profile.yaml');
    const before = fs.existsSync(freshly) ? fs.readFileSync(freshly, 'utf8') : '';
    check(/smoke-password/.test(before), 'the character made earlier still has its password');

    check(await pickInList('freshly made'), 'reopening it');
    // Change only the colour. Nothing else -- no Save.
    await evaluate(`
      (() => {
        const swatch = [...document.querySelectorAll('.accent-swatch')]
          .find((s) => s.dataset.accent === 'violet');
        if (swatch) swatch.click();
        return !!swatch;
      })()
    `);
    // Again with no click: editing an existing character saves itself.
    const after = await fileBecomes(freshly, (text) => /accent: violet/.test(text));
    check(/accent: violet/.test(after), 'the change saved itself', after.slice(0, 160));
    check(
      /smoke-password/.test(after),
      'and the password it was never shown is still there',
      after.replace(/password:.*/g, 'password: <redacted>')
    );

    /*
     * The way back, now that there is no way to *not* save.
     *
     * Saving on its own takes away the one thing on this screen that could be
     * forgotten, and takes away with it the "close without saving" that used to
     * be how a mistake was undone. So the way back has to be a control -- and
     * it has to reach the file, or it would put the form back and leave the
     * disk holding the mistake.
     */
    const button = (action) => `
      document.querySelector('.settings-actions button[data-action="${action}"]')
    `;
    check(
      await evaluate(`!${button('undo')}.disabled`),
      'there is a way back from a change that has already saved itself'
    );
    await evaluate(`(${button('undo')}.click(), true)`);
    const undone = await fileBecomes(freshly, (text) => /accent: cyan/.test(text));
    check(
      /accent: cyan/.test(undone),
      'undo puts the form back, and the file with it',
      undone.slice(0, 160)
    );

    check(await evaluate(`!${button('redo')}.disabled`), 'and redo is offered afterwards');
    await evaluate(`(${button('redo')}.click(), true)`);
    check(
      /accent: violet/.test(await fileBecomes(freshly, (text) => /accent: violet/.test(text))),
      'which puts it forward again'
    );

    // And the chord, which is what anybody actually presses. It stands down
    // inside a text field, where it is the field's own undo -- so this is
    // pressed with the caret nowhere in particular.
    await evaluate(`document.querySelector('.settings-nav-section').focus(), true`);
    await cdp('Input.dispatchKeyEvent', {
      type: 'rawKeyDown',
      key: 'z',
      code: 'KeyZ',
      windowsVirtualKeyCode: 90,
      modifiers: 2
    });
    await cdp('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key: 'z',
      code: 'KeyZ',
      windowsVirtualKeyCode: 90,
      modifiers: 2
    });
    check(
      /accent: cyan/.test(await fileBecomes(freshly, (text) => /accent: cyan/.test(text))),
      'and Ctrl/Cmd Z does the same, which is what anybody actually presses'
    );
  }

  /*
   * The screen is a panel over the workspace, not a modal over a scrim (todo
   * 04): the point of it is that a setting can be changed and *watched*, and
   * what a setting does happens in the console behind it — sometimes while a
   * character is standing somewhere being hit. So the layer has to let a
   * pointer through to the terminal, and the screen has to still be there
   * afterwards, because the two ways out are its own glyph and its own Escape.
   */
  {
    // It ships unplaced -- the stylesheet's own size, centred -- because a
    // fraction cannot state a form's width on a laptop and on a large display
    // at once. A drag is what gives it a box.
    check(
      (await evaluate(`document.querySelector('.settings')?.getAttribute('data-placed')`)) ===
        'false',
      'the panel ships as the dialog always looked, with no box of its own'
    );
    const grip = await evaluate(`
      (() => {
        const g = document.querySelector('.settings-grip');
        if (!g) return null;
        const r = g.getBoundingClientRect();
        return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
      })()
    `);
    check(grip !== null, 'the panel has a corner to resize from');
    // Up and to the left: the corner alone moves, so the panel shrinks away
    // from the bottom right and uncovers the console under it.
    await cdp('Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x: grip.x,
      y: grip.y,
      button: 'left',
      clickCount: 1
    });
    for (const step of [0.25, 0.5, 0.75, 1]) {
      await cdp('Input.dispatchMouseEvent', {
        type: 'mouseMoved',
        x: Math.round(grip.x - 400 * step),
        y: Math.round(grip.y - 300 * step),
        button: 'left',
        buttons: 1
      });
    }
    await cdp('Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x: grip.x - 400,
      y: grip.y - 300,
      button: 'left'
    });
    /*
     * Where the reader put it, and remembered as fractions of the workspace so
     * a box from another display can always be dragged back.
     */
    const geometry = await waitFor(async () =>
      evaluate(`
        (() => {
          const el = document.querySelector('.settings');
          if (!el || el.getAttribute('data-placed') !== 'true') return null;
          const r = el.getBoundingClientRect();
          return { width: el.style.width, height: el.style.height, w: Math.round(r.width),
                   right: Math.round(r.right), bottom: Math.round(r.bottom) };
        })()
      `)
    );
    check(
      /%$/.test(geometry?.width ?? '') && /%$/.test(geometry?.height ?? ''),
      'the corner resizes it, in fractions of the workspace and never pixels',
      JSON.stringify(geometry)
    );

    // A point on the console that the panel is no longer over.
    const box = await evaluate(`
      (() => {
        const t = document.querySelector('.terminal-cell');
        const p = document.querySelector('.settings');
        if (!t || !p) return null;
        const r = t.getBoundingClientRect();
        const s = p.getBoundingClientRect();
        const y = Math.round(Math.min(r.bottom - 8, (s.bottom + r.bottom) / 2));
        const x = Math.round(r.left + Math.min(40, r.width / 4));
        return y > s.bottom && y < r.bottom ? { x, y } : null;
      })()
    `);
    check(box !== null, 'shrinking it uncovers the console behind it');
    for (const type of ['mousePressed', 'mouseReleased']) {
      await cdp('Input.dispatchMouseEvent', {
        type,
        x: box.x,
        y: box.y,
        button: 'left',
        clickCount: 1
      });
    }
    await waitFor(async () => (await focusPath()) === 'terminal');
    check(
      (await focusPath()) === 'terminal',
      'a click behind the settings panel reaches the console',
      await focusPath()
    );
    check(
      await evaluate(`!!document.querySelector('.settings')`),
      'and does not dismiss it — only its glyph and its own Escape do'
    );
    // The caret is in the terminal now, and Escape there belongs to the
    // server — so the way back into the panel is a press on the panel.
    await evaluate(`(document.querySelector('.settings-head .crumb')?.focus(), true)`);
  }

  // Escape hands the keyboard back to the game: this dialog holds the caret
  // while a character is standing somewhere.
  await cdp('Input.dispatchKeyEvent', {
    type: 'rawKeyDown',
    key: 'Escape',
    code: 'Escape',
    windowsVirtualKeyCode: 27
  });
  await cdp('Input.dispatchKeyEvent', {
    type: 'keyUp',
    key: 'Escape',
    code: 'Escape',
    windowsVirtualKeyCode: 27
  });
  await waitFor(async () => !(await evaluate(`!!document.querySelector('.settings')`)));
  check(!(await evaluate(`!!document.querySelector('.settings')`)), 'Escape closes settings');
  await waitFor(async () => (await focusPath()) === 'terminal');
  await waitFor(async () => (await focusPath()) === 'terminal');
  check((await focusPath()) === 'terminal', 'and the keyboard goes back to the game');
}

// --------------------------------------- assert: the way in is beside the way out
//
// The settings screen was reachable by a chord and by a palette entry, and the
// first person to look for it found neither. The rail is where somebody already
// is when they want to add or edit a character -- their characters are in it --
// so the two ways in live there: a `+` at the head, and a menu per tab.
{
  check(
    await evaluate(`!!document.querySelector('.tab-rail .new-character')`),
    'the rail carries a button for making a character'
  );

  /*
   * At the *head*, not trailing the last tab as a browser's does. A trailing
   * button moves every time a character is added or removed, and this rail
   * scrolls -- the trailing position is the one that scrolls out of sight.
   */
  check(
    await evaluate(`
      (() => {
        const rail = document.querySelector('.tab-rail');
        const plus = rail?.querySelector('.new-character');
        const tab = rail?.querySelector('.tab');
        if (!plus || !tab) return false;
        const a = plus.getBoundingClientRect();
        const b = tab.getBoundingClientRect();
        // Stacked either way down a side; only the top rail runs across.
        return rail.dataset.side === 'top' ? a.left < b.left : a.top < b.top;
      })()
    `),
    'ahead of the first tab, where it does not move as characters come and go'
  );

  // The kebab is gone: its two entries are a button each now. The pencil is
  // always drawn, like the card grips — an affordance you have to find by
  // hovering is one most people never find, and it is the way to a
  // character's own settings.
  check(
    await evaluate(`
      [...document.querySelectorAll('.tab-rail .tab')].every((tab) => {
        const edit = tab.querySelector('.tab-controls .edit');
        return !!edit && Number(getComputedStyle(edit).opacity) > 0;
      })
    `),
    'every tab wears its edit pencil without being hovered'
  );

  // Close is the destructive half, so it hides until the pointer is in the tab.
  check(
    await evaluate(`
      [...document.querySelectorAll('.tab-rail .tab')].every((tab) => {
        const close = tab.querySelector('.tab-controls .close');
        return !!close && Number(getComputedStyle(close).opacity) === 0;
      })
    `),
    'and hides its close button until the tab is pointed at'
  );

  /*
   * The controls line up *between* tabs: dial, bar, pencil, close is one row,
   * so the row sits at the same offset inside every tab. Measured from each
   * tab's own right edge, because that is the invariant in both orientations
   * — on the top rail a tab's width flexes with its name, and on the left
   * rail the tabs are equal-width blocks; either way the distance from the
   * tab's edge to its dial must not differ between tabs, which is exactly
   * what four absolutely-positioned `right:` offsets could quietly break.
   */
  check(
    await evaluate(`
      (() => {
        const offsets = [...document.querySelectorAll('.tab-rail .tab')].map((tab) => {
          const dial = tab.querySelector('.tab-controls .dial');
          if (!dial) return null;
          return Math.round(tab.getBoundingClientRect().right - dial.getBoundingClientRect().left);
        });
        return offsets.length > 1 && offsets.every((x) => x !== null && x === offsets[0]);
      })()
    `),
    'and the controls row sits at one offset inside every tab'
  );

  /*
   * The realm is the row's right edge, and the status sits inside it.
   *
   * Measured rather than read off the markup, for the reason the controls row
   * above is: nothing about the *words* changes when this breaks, so only
   * geometry catches it coming back. The realm is an address — the same word on
   * every tab of the same realm, which makes a column the eye runs down and
   * finds nothing in — and the status is what changes, so it belongs beside
   * that column rather than on it.
   */
  const tabEdge = await evaluate(`
      (() => {
        const tabs = [...document.querySelectorAll('.tab-rail .tab')];
        const measured = tabs
          .map((tab) => {
            const who = tab.querySelector('.who');
            const on = tab.querySelector('.who .on');
            const name = tab.querySelector('.who .name');
            if (!who || !on || !name) return null;
            const mark = tab.querySelector('.who .mark');
            return {
              // How far the realm's right edge is from the row's. Small and
              // equal across tabs is what "right-aligned" means here.
              inset: Math.round(who.getBoundingClientRect().right - on.getBoundingClientRect().right),
              // The realm starts after the name ends, and after the status
              // where there is one.
              afterName: on.getBoundingClientRect().left >= name.getBoundingClientRect().right,
              afterMark: mark === null
                ? true
                : on.getBoundingClientRect().left >= mark.getBoundingClientRect().right
            };
          })
          .filter((entry) => entry !== null);
        if (measured.length === 0) return 'no tab states a realm';
        if (!measured.every((m) => m.afterName)) return 'the realm is not past the name';
        if (!measured.every((m) => m.afterMark)) return 'the status is not inside the realm';
        if (!measured.every((m) => m.inset <= 2)) {
          return 'the realm is not on the edge: ' + JSON.stringify(measured.map((m) => m.inset));
        }
        return 'ok';
      })()
    `);
  check(
    tabEdge === 'ok',
    "the realm sits on each tab's right edge with the status inside it",
    String(tabEdge)
  );

  /*
   * Dial and hang up, from the tab that says who it is.
   *
   * Until this existed the only way back into the realm was a palette command
   * naming *the character on screen*, and the rail exists because three of four
   * characters are not on screen.
   */
  check(
    await evaluate(`
      [...document.querySelectorAll('.tab-rail .tab')].every((tab) => {
        const dial = tab.querySelector('.dial');
        return !!dial && !!dial.querySelector('svg') && Number(getComputedStyle(dial).opacity) > 0;
      })
    `),
    'every tab wears a dial button, drawn without being hovered'
  );

  // It states the *action*, not the state: the phase is already on the tab in
  // words and in colour, and a button repeating it offers no way to act.
  check(
    await evaluate(`
      (() => {
        const tab = [...document.querySelectorAll('.tab-rail .tab')]
          .find((t) => t.dataset.phase === 'connected');
        const label = tab?.querySelector('.dial')?.getAttribute('aria-label') ?? '';
        return ${copyRx('tabs.tab.dialDisconnectAria')}.test(label);
      })()
    `),
    'and offers to disconnect the character that is in the realm'
  );

  /*
   * The one control in the rail that carries its colour at rest. Everything
   * else on a tab reports a *condition* and is tonal; this is an action, and
   * the two actions are not interchangeable — one puts a character into the
   * realm and the other takes it out. It went in as a quiet grey glyph and was
   * missed, which for the way back into the realm is the whole feature lost.
   */
  check(
    await evaluate(`
      (() => {
        const tab = [...document.querySelectorAll('.tab-rail .tab')]
          .find((t) => t.dataset.phase === 'connected');
        const dial = tab?.querySelector('.dial');
        if (!dial) return null;
        const style = getComputedStyle(dial);
        return JSON.stringify({
          colour: style.color,
          danger: getComputedStyle(document.documentElement).getPropertyValue('--danger').trim(),
          opacity: Number(style.opacity)
        });
      })()
    `).then((raw) => {
      if (raw === null) return false;
      const { colour, opacity } = JSON.parse(raw);
      // Red, and drawn at full strength rather than the pencil's half.
      const [r, g, b] = (colour.match(/\d+/g) ?? []).map(Number);
      return opacity === 1 && r > g + 40 && r > b + 40;
    }),
    'the stop button is red and drawn at full strength'
  );

  /*
   * The point of the whole thing: this character's own settings, not the
   * screen's idea of where it was left. The *second* character's pencil, so
   * "edit this one" is proven rather than "edit whichever the screen happened
   * to open on".
   */
  check(
    await evaluate(`
      (() => {
        const tab = [...document.querySelectorAll('.tab-rail .tab')]
          .find((t) => t.querySelector('.name')?.innerText === 'Second Character');
        const edit = tab?.querySelector('.edit');
        if (!edit) return false;
        edit.click();
        return true;
      })()
    `),
    'the pencil is clicked on its own tab'
  );
  await waitFor(async () => await evaluate(`!!document.querySelector('.settings')`));
  check(await evaluate(`!!document.querySelector('.settings')`), 'and opens the settings screen');
  check(
    (await evaluate(
      `document.querySelector('.settings-nav-chosen .settings-name')?.innerText?.trim()`
    )) === 'Second Character',
    'on the character whose pencil it came from'
  );

  await cdp('Input.dispatchKeyEvent', {
    type: 'rawKeyDown',
    key: 'Escape',
    code: 'Escape',
    windowsVirtualKeyCode: 27
  });
  await cdp('Input.dispatchKeyEvent', {
    type: 'keyUp',
    key: 'Escape',
    code: 'Escape',
    windowsVirtualKeyCode: 27
  });
  await gone('.settings');

  // And the `+` opens an empty one rather than whichever character was last
  // edited -- which is the one thing it exists to do.
  // The gear sits left of it now, and shares the class, so this names the one
  // that makes a character rather than taking whichever comes first.
  await evaluate(
    `(document.querySelector('.tab-rail .new-character:not(.rail-settings)').click(), true)`
  );
  // Blank by what the form draws, not by the picker's words: a character being
  // made is the only one with an empty file-name field, and names no realm.
  const onBlank = `(
    !!document.querySelector('.settings-nav-chosen') &&
    !document.querySelector('.settings-nav-chosen .hint') &&
    document.querySelector('.settings-form label[data-field="id"] input')?.value === ''
  )`;
  await waitFor(async () => await evaluate(onBlank));
  check(await evaluate(onBlank), 'the + opens settings on a blank character');
  check(
    (await evaluate(`document.querySelector('.settings-form input')?.value`)) === '',
    'with nothing carried over from the character edited a moment ago'
  );

  await cdp('Input.dispatchKeyEvent', {
    type: 'rawKeyDown',
    key: 'Escape',
    code: 'Escape',
    windowsVirtualKeyCode: 27
  });
  await cdp('Input.dispatchKeyEvent', {
    type: 'keyUp',
    key: 'Escape',
    code: 'Escape',
    windowsVirtualKeyCode: 27
  });
  await waitFor(async () => (await focusPath()) === 'terminal');
  await waitFor(async () => (await focusPath()) === 'terminal');
  check((await focusPath()) === 'terminal', 'and closing it returns to the game');
}

// ------------------------------------------------------ assert: the party
//
// The party roster is the only place another character's health is visible, and
// it costs one command rather than a second connection. For a client whose
// whole point is running several characters that makes it the most valuable
// listing on this server -- and it went unread until a probe with two accounts
// went looking for it.
{
  check(await evaluate(`!!document.querySelector('.party-card')`), 'the Party card appears');

  const members = JSON.parse(
    await evaluate(`
      JSON.stringify([...document.querySelectorAll('.party-list li')].map((li) => ({
        name: li.querySelector('.party-name')?.innerText.trim() ?? '',
        leader: li.querySelector('.party-name')?.dataset.leader ?? '',
        klass: li.querySelector('.party-class')?.innerText.trim() ?? '',
        health: li.querySelector('.party-meter.hp')?.innerText.trim() ?? '',
        healthSaid: li.querySelector('.party-meter.hp')?.getAttribute('aria-label') ?? '',
        level: li.querySelector('.party-meter.hp')?.dataset.level ?? '',
        mana: li.querySelector('.party-meter.mana')?.innerText.trim() ?? '',
        activity: li.querySelector('.party-activity')?.innerText.trim() ?? '',
        // The rank is the heading the row is under, not a word at the end of
        // it: the card is arranged by formation now, so the group is where the
        // fact lives.
        rank: li.closest('.party-rank-group')?.dataset.rank ?? '',
        rankHead: li.closest('.party-rank-group')?.querySelector('.party-rank-head')?.innerText.trim() ?? '',
        first: li === li.closest('.party-list')?.firstElementChild
      })))
    `)
  );
  /* A resting member used to take the whole party with it: its row matched
     nothing, two members became one, and one member is not a party. */
  check(members.length === 3, 'and lists everyone in it', JSON.stringify(members));
  check(
    members.some(
      (m) =>
        m.name.startsWith('Soul') &&
        copyRx('cards.party.ofMax', { current: '1,774', max: '4,434' }).test(m.health)
    ),
    'with the one fact a second connection would otherwise be needed for',
    JSON.stringify(members)
  );
  check(
    members.some(
      (m) =>
        m.klass === 'Paladin' && m.rank === 'back' && isCopy(m.rankHead, 'cards.party.groups.back')
    ),
    'and their class and where they stand, under a heading naming the rank',
    JSON.stringify(members)
  );
  /* Mana is the other half of "can they still act", and the roster is the only
     place it is visible either. */
  check(
    members.some(
      (m) =>
        m.name.startsWith('Soul') &&
        copyRx('cards.party.ofMax', { current: '320', max: '516' }).test(m.mana)
    ),
    'and the mana a caster has left',
    JSON.stringify(members)
  );
  /* A member sitting down is one that will not answer a heal or a step. */
  check(
    members.some((m) => m.name.startsWith('Soul') && /resting/i.test(m.activity)),
    'and says who is resting, in words',
    JSON.stringify(members)
  );
  /*
   * The figures are Soul's `@health` answer, 1774/4434: the listing states 40%
   * and the pair agrees with it, so the card draws the pair. Localised, so
   * `4,434` and not `4434`.
   */
  check(
    members.some(
      (m) =>
        m.name.startsWith('Soul') &&
        !/%/.test(m.health) &&
        copyRx('cards.party.ofMax', { current: '1,774', max: '4,434' }).test(m.health)
    ),
    'and, once that member answered @health, the figure over the maximum',
    JSON.stringify(members.map((m) => m.health))
  );
  // Party ships floating; its row is measured on the rail, so it is docked,
  // by its Dock button, since a dragged float stays a float (2026-12-08).
  await evaluate(`(document.querySelector('.workspace > .rail').scrollTop = 0, true)`);
  await shown('[data-card-float="party"] .card-action[data-action="dock"]');
  await evaluate(
    `document.querySelector('[data-card-float="party"] .card-action[data-action="dock"]')?.click()`
  );
  check(
    await shown('.rail .party-card'),
    'the Party card, floating as shipped, docks onto the rail by its Dock button'
  );
  // A number, not a box: a missing rail reads as NaN and fails the checks by
  // name rather than throwing out of the harness.
  const railWidth = async () =>
    Number(
      await evaluate(
        `document.querySelector('.workspace > .rail')?.getBoundingClientRect().width ?? NaN`
      )
    );
  /** Soul's row on the Party card: the member with the widest health pill. */
  const SOUL_ROW = `[...document.querySelectorAll('.party-list li')]
    .find((el) => (el.querySelector('.party-name')?.innerText ?? '').startsWith('Soul'))`;
  /** The boxes whose widths the floor and wide checks hold: the rail, and the Party card's query container. */
  const RAIL = '.workspace > .rail';
  const PARTY_SCROLLER = '.party-card .scroller';
  /**
   * Runs `measure` with the width of `selector` in its hands (`setWidth`
   * takes a CSS length, `''` gives it back), then gives the box its own
   * width back and checks the box went back, whatever the measurement threw.
   */
  const holdingWidth = async (selector, label, measure) => {
    const widthOf = async () =>
      Number(
        await evaluate(
          `document.querySelector(${JSON.stringify(selector)})?.getBoundingClientRect().width ?? NaN`
        )
      );
    const before = await widthOf();
    const setWidth = (width) =>
      evaluate(`(() => {
        const box = document.querySelector(${JSON.stringify(selector)});
        box.style.width = ${JSON.stringify(width)};
        box.style.maxWidth = ${JSON.stringify(width === '' ? '' : 'none')};
        return true;
      })()`);
    try {
      return await measure(setWidth);
    } finally {
      await setWidth('');
      const after = await readUntil(widthOf, (after) => Math.abs(after - before) < 2);
      check(
        Math.abs(after - before) < 2,
        `and its width is put back after ${label}`,
        `${before} -> ${after}`
      );
    }
  };

  /*
   * Measured at the rail's floor, where the row is narrowest: the meter with
   * the longer value must still sit inside its row, and the value must not be
   * cut -- a `4,434` clipped to `4,4` is a wrong maximum stated confidently.
   * The card's CSS shortens with an ellipsis rather than clipping, so the
   * assertion is that at the floor nothing needs shortening at all.
   */
  await holdingWidth(RAIL, 'the floor', async (setWidth) => {
    /*
     * The narrowest a card on the rail can be is one column,
     * `--rail-column-min`: the rail is held to that for the measurement, and
     * every card on it stretches to it.
     */
    const least = Number(
      await evaluate(
        `parseFloat(getComputedStyle(document.querySelector('${RAIL}')).getPropertyValue('--rail-column-min'))`
      )
    );
    await setWidth(`${least}px`);
    const floor = await readUntil(railWidth, (floor) => floor <= least + 2);
    check(floor <= least + 2, 'the rail is one column wide for the measurement', `${floor}`);
    const fit = JSON.parse(
      await evaluate(`
        (() => {
          const li = ${SOUL_ROW};
          const meters = li?.querySelector('.party-meters');
          const meter = li?.querySelector('.party-meter.hp');
          const value = li?.querySelector('.party-meter.hp .party-meter-value');
          if (!meters || !meter || !value) return 'null';
          return JSON.stringify({
            rowWidth: meters.clientWidth,
            meterWidth: meter.scrollWidth,
            meterRight: meter.getBoundingClientRect().right,
            rowRight: meters.getBoundingClientRect().right,
            valueShown: value.clientWidth,
            valueNeeds: value.scrollWidth,
            text: value.innerText
          });
        })()
      `)
    );
    check(fit !== null, 'and Soul has a health meter to measure', String(fit));
    check(
      fit !== null && fit.meterWidth <= fit.rowWidth && fit.meterRight <= fit.rowRight + 0.5,
      'the meter sits inside its row at the floor',
      JSON.stringify(fit)
    );
    check(
      fit !== null && fit.valueNeeds <= fit.valueShown,
      'and the maximum is shown whole, not shortened',
      JSON.stringify(fit)
    );
  });
  /*
   * On a wide card each member is one line (todo 20261104-2009-01): the rank,
   * name, class and both meters side by side, the maximum still whole. At
   * the narrowest card that draws one line, the narrowest whole one-line row
   * is measured from the cells' own widths: the widest rank, name and class,
   * both meters at their least, and the widest fight cell's pills and Follow.
   * A breakpoint below that fails here.
   */
  /*
   * A member's fight, so the wide card is measured with a real pill and
   * Follow: Brakkle fighting `dark goblin archer`, the monster in the user's
   * screenshot of 2026-11-04. The pill is fresh for `fightingFreshMs`, longer
   * than this block.
   */
  liveSockets[0]?.write(
    Buffer.from('\x1b[0;31mBrakkle slashes dark goblin archer for 12 damage!\x1b[0m\r\n', 'latin1')
  );
  const pillShown = await readUntil(
    () => evaluate(`!!document.querySelector('.party-card .party-fighting')`),
    (shown) => shown === true
  );
  check(pillShown, 'a member seen fighting has a fight pill on the Party card');
  await holdingWidth(PARTY_SCROLLER, 'the wide card', async () => {
    /*
     * The smoke finds the breakpoint by searching the card's scroller, the
     * query's container, for the narrowest width at which Soul's meters are
     * cells of the row (`display: contents`, the one-line layout), in the
     * page so each step is one frame. The scroller is sized itself because a
     * wide rail adds columns rather than widening a docked card.
     */
    const flip = JSON.parse(
      await evaluate(`
        (async () => {
          const scroller = document.querySelector('${PARTY_SCROLLER}');
          if (!scroller) return 'null';
          scroller.style.maxWidth = 'none';
          const frame = () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
          const oneLine = async (width) => {
            scroller.style.width = width + 'px';
            await frame();
            const meters = (${SOUL_ROW})?.querySelector('.party-meters');
            return meters !== undefined && meters !== null && getComputedStyle(meters).display === 'contents';
          };
          let low = Math.ceil(scroller.clientWidth);
          let high = 2000;
          if (await oneLine(low)) return JSON.stringify({ found: false, why: 'one line already at ' + low });
          if (!(await oneLine(high))) return JSON.stringify({ found: false, why: 'never one line by ' + high });
          while (high - low > 1) {
            const mid = Math.floor((low + high) / 2);
            if (await oneLine(mid)) high = mid;
            else low = mid;
          }
          await oneLine(high);
          const style = getComputedStyle(scroller);
          const content =
            scroller.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
          return JSON.stringify({ found: true, card: scroller.clientWidth, content, boxSizing: style.boxSizing });
        })()
      `)
    );
    check(
      flip !== null && flip.found,
      'the Party card turns to one line per member when it is widened',
      JSON.stringify(flip)
    );
    const breakpoint = flip?.found ? flip.card : NaN;
    const line = JSON.parse(
      await evaluate(`
        (() => {
          const li = ${SOUL_ROW};
          const name = li?.querySelector('.party-name');
          const meter = li?.querySelector('.party-meter.hp');
          const value = li?.querySelector('.party-meter.hp .party-meter-value');
          const head = li?.closest('.party-rank-group')?.querySelector('.party-rank-head');
          const roster = document.querySelector('.party-roster');
          if (!li || !name || !meter || !value || !head || !roster) return 'null';
          const box = (el) => el.getBoundingClientRect();
          const mid = (el) => (box(el).top + box(el).bottom) / 2;
          const widest = (selector) =>
            Math.max(0, ...[...roster.querySelectorAll(selector)].map((el) => el.scrollWidth));
          const rosterStyle = getComputedStyle(roster);
          const gap = parseFloat(rosterStyle.columnGap) || 0;
          const least = (name) => parseFloat(rosterStyle.getPropertyValue(name));
          // The real pill and Follow on Brakkle's row (fed above): each whole, with the cell's gap.
          const usualPill = () => {
            const row = [...roster.querySelectorAll('.party-list li')].find((el) =>
              (el.querySelector('.party-name')?.innerText ?? '').startsWith('Brakkle')
            );
            const pill = row?.querySelector('.party-fighting');
            const follow = row?.querySelector('.party-follow');
            if (!pill || !follow) return NaN;
            const text = pill.querySelector('.lookup, span');
            const cellGap = parseFloat(getComputedStyle(pill.parentElement).columnGap) || 0;
            // The pill as drawn, less its shortened text, plus the text whole.
            return Math.ceil(
              pill.offsetWidth - text.clientWidth + text.scrollWidth + follow.offsetWidth + cellGap
            );
          };
          // A fight cell's need: its pills whole and Follow, with the cell's own gaps.
          const fight = Math.max(0, ...[...roster.querySelectorAll('.party-fight')].map((cell) => {
            const kids = [...cell.children];
            const cellGap = parseFloat(getComputedStyle(cell).columnGap) || 0;
            return kids.reduce((sum, kid) => sum + kid.scrollWidth, 0) + cellGap * Math.max(0, kids.length - 1);
          }));
          const pad = document.querySelector('${PARTY_SCROLLER}').clientWidth - roster.clientWidth;
          return JSON.stringify({
            nameMid: mid(name),
            meterMid: mid(meter),
            headMid: mid(head),
            meterLeft: box(meter).left,
            nameRight: box(name).right,
            headRight: box(head).right,
            nameLeft: box(name).left,
            valueShown: value.clientWidth,
            valueNeeds: value.scrollWidth,
            fightRoom: Math.min(...[...roster.querySelectorAll('.party-fight')].map((cell) => cell.clientWidth)),
            pill: usualPill(),
            least: Math.ceil(
              widest('.party-rank-head') + widest('.party-name') + widest('.party-class') +
                least('--party-hp-min') +
                least('--party-mana-min') +
                fight + 5 * gap + pad
            )
          });
        })()
      `)
    );
    check(line !== null, 'and Soul has a row to measure on the wide card', String(line));
    check(
      line !== null &&
        Math.abs(line.nameMid - line.meterMid) < 4 &&
        Math.abs(line.nameMid - line.headMid) < 4 &&
        line.meterLeft > line.nameRight &&
        line.headRight <= line.nameLeft,
      'a wide card puts the rank, the name and the health meter on one line',
      JSON.stringify(line)
    );
    check(
      line !== null && line.valueNeeds <= line.valueShown,
      'and the maximum is shown whole on one line',
      JSON.stringify(line)
    );
    check(
      line !== null && line.least <= breakpoint,
      'and the breakpoint is no narrower than the narrowest whole one-line row',
      JSON.stringify({ ...line, flip })
    );
    check(
      line !== null && line.pill <= line.fightRoom,
      'and every fight cell has room for a usual pill and Follow',
      JSON.stringify(line)
    );
  });
  /*
   * Whoever this character follows is drawn first, however the listing came --
   * and *within its own group*, because the card is arranged by formation: a
   * back-rank leader is at the head of the Back group, not lifted out of the
   * formation the card exists to show.
   */
  check(
    members.some((m) => m.name.startsWith('Soul') && m.leader === 'true' && m.first === true),
    'and puts the head of the party at the top of its rank',
    JSON.stringify(members)
  );

  /* §6: the level is a word as well as a hue, on the card somebody decides
     whether to heal off. */
  check(
    members.some(
      (m) =>
        m.level === 'caution' &&
        new RegExp(`\\s${escapeRegExp(copy('cards.vitals.level.caution'))}\\b`, 'i').test(
          m.healthSaid
        )
    ),
    'and says in words that somebody is hurt',
    JSON.stringify(members)
  );

  // The badge reports the number somebody acts on, not the number of members.
  check(
    copyRxAny('cards.party.badge.together', 'cards.party.badge.hurt').test(
      await evaluate(`document.querySelector('.party-card .badge')?.innerText ?? ''`)
    ),
    'and the badge reports something actionable'
  );

  /*
   * The reason the roster matters at all: three of four characters are
   * unattended, and the one being watched is not usually the one that is dying.
   */
  const partyAlerts = JSON.parse(
    await evaluate(`
      JSON.stringify([...document.querySelectorAll('.alert-list tbody tr')].map((li) => ({
        level: li.dataset.level,
        channel: li.querySelector('.alert-channel')?.innerText ?? '',
        text: li.querySelector('.alert-text')?.innerText ?? ''
      })).filter((a) => a.channel === 'party'))
    `)
  );
  check(
    partyAlerts.some((alert) => /Soul/.test(alert.text)),
    'and somebody in the party getting hurt is worth interrupting for',
    JSON.stringify(partyAlerts)
  );
}

// ------------------------------------------------ assert: what fight this is
//
// `inCombat` was a boolean, which answers "am I fighting" and nothing else. The
// two things anybody wants under pressure are what am I hitting and what is
// hitting me, and those differ the moment a second monster joins in.
{
  check(await evaluate(`!!document.querySelector('.combat-card')`), 'the Combat card appears');

  const fight = JSON.parse(
    await evaluate(`
      (() => {
        const card = document.querySelector('.combat-card');
        if (!card) return JSON.stringify({});
        const rows = [...card.querySelectorAll('dt')].map((dt) => [
          dt.innerText.trim(),
          dt.nextElementSibling?.innerText.trim() ?? ''
        ]);
        const meter = card.querySelector('.target-meter');
        return JSON.stringify({
          rows: Object.fromEntries(rows),
          badge: card.querySelector('.badge')?.innerText ?? '',
          target: card.querySelector('.combat-name .name')?.innerText.trim() ?? '',
          provenance: card.querySelector('.combat-name .hint')?.innerText.trim() ?? '',
          meter: meter?.querySelector('.meter-label')?.innerText.replace(/\\s+/g, ' ').trim() ?? '',
          state: meter?.querySelector('.meter-state')?.innerText.trim() ?? '',
          level: meter?.dataset.level ?? '',
          // The split line's own geometry, which is the only thing that proves
          // the damage overlay was actually laid over the depleted part of the
          // track rather than merely rendered somewhere.
          line: card.querySelector('.damage-line')?.getAttribute('style') ?? '',
          mine: card.querySelector('.damage-key.mine')?.innerText.trim() ?? '',
          others: card.querySelector('.damage-key.others')?.innerText.trim() ?? ''
        });
      })()
    `)
  );
  check(/orc rogue/.test(fight.target ?? ''), 'and names what is being hit', JSON.stringify(fight));

  /*
   * The bar, drawn against the *shipped world data*.
   *
   * The server never states a monster's health — not in a status line, not on a
   * hit, not on a death — so this number can only have come from the monster
   * index in `resources/world/paradigm.jsonl.gz`. An orc rogue has 30 there and the
   * fixture hits it for 12, so `18/30` is the whole path in one assertion:
   * world file read, index loaded, name matched through the article, damage
   * subtracted, and the result rendered in a built app. A packaged build that
   * cannot find its resources fails here rather than at somebody's first fight.
   */
  check(
    /18\/30/.test(fight.meter ?? ''),
    'and draws its health against what the world data says it has',
    JSON.stringify(fight)
  );
  check(
    copyRxAny('cards.combat.provenance.worldData', 'cards.combat.provenance.worldDataRange').test(
      fight.provenance ?? ''
    ),
    'and says where that number came from rather than implying it',
    JSON.stringify(fight)
  );
  /*
   * 18/30 is 60%, which falls in the realm's own `heavily wounded` band — the
   * amber threshold is drawn from that boundary rather than from one picked to
   * look right. The label carries the same `low` the Vitals meters use, because
   * one scale read under pressure beats two.
   */
  check(
    fight.level === 'caution' && isCopy(fight.state, 'cards.vitals.level.caution'),
    'and states the condition in a word as well as a hue',
    JSON.stringify(fight)
  );
  /*
   * The damage overlay starts where the fill ends. Nobody else has hit the orc
   * rogue in this fixture, so there is no second share and no marker between
   * them — a circle at the end of a bar marks nothing.
   */
  check(
    /left:\s*60%/.test(fight.line ?? ''),
    'and lays the damage line over exactly the ground the fill gave up',
    JSON.stringify(fight)
  );
  check(
    copyRx('cards.combat.damage.mine', { damage: 12 }).test(fight.mine ?? '') &&
      fight.others === '',
    'and counts this character’s damage, with no legend for a colour nobody used',
    JSON.stringify(fight)
  );

  /*
   * A picture of the card itself, scrolled to the top of the rail where it
   * lives. The bar is the one part of this feature whose correctness is partly
   * a matter of looking at it — the fill, the damage line over it and the
   * marker between the two shares all have to line up — and a JSON assertion
   * about a percentage cannot say whether they do.
   */
  await evaluate(`(document.querySelector('.rail').scrollTop = 0, true)`);
  await painted();
  await capture('smoke-combat.png', 'the Combat card');
  /* Being fought by two things is a different fact from fighting one, and it is
     the one that decides whether to keep swinging. */
  // The row by its heading's words as the dictionary has them, whatever they are.
  const onYouRow =
    Object.entries(fight.rows ?? {}).find(([head]) =>
      isCopy(head, 'cards.combat.readout.onYou')
    )?.[1] ?? '';
  check(
    /orc rogue/.test(onYouRow) && /giant rat/.test(onYouRow),
    'and everything that is hitting back',
    JSON.stringify(fight)
  );
  check(
    copyRx('cards.combat.badge.onYou', { count: 2 }).test(fight.badge ?? ''),
    'and the badge reports the number that decides something',
    JSON.stringify(fight)
  );

  /*
   * One condition on the Vitals badge, most urgent first. Combat outranks
   * everything, which is why sneaking is checked after the fight ends below.
   */
  check(
    copyRx('cards.vitals.badge.combat').test(
      await evaluate(`document.querySelector('.vitals-card .badge')?.innerText ?? ''`)
    ),
    'and Vitals says combat, which outranks everything else it could say'
  );

  /*
   * A picture of the rail with everything on it, scrolled to the bottom.
   *
   * The top of the rail is already in `smoke-screenshot.png`; the cards added
   * since all live below the fold, and a screenshot that never shows them is a
   * screenshot that cannot catch them looking wrong.
   */
  await evaluate(`
    (() => {
      const rail = document.querySelector('.rail');
      if (rail) rail.scrollTop = rail.scrollHeight;
      return !!rail;
    })()
  `);
  await painted();
  await capture('smoke-rail.png', 'the rest of the rail');
  await evaluate(`(document.querySelector('.rail').scrollTop = 0, true)`);
}

// -------------------------------------------- assert: running away, for real
//
// A safety feature that sends a command on its own, driven through the whole
// client rather than only in a unit test: the failure nobody would notice is it
// quietly not firing.
//
// **After the Combat card's section**, and the order is the point: a confirmed
// move leaves the fight's participants behind (`CharacterTracker` clears
// `attackers` and `target` on one), so a character that has run away has
// nothing left for a Combat card to name. This sat before it, which was
// harmless only while the escape sent a word that moved nobody.
//
// **This check used to be `/\bflee\b/` and it passed for four phases.** It was
// asserting that a word reached the server, which it did; what it could not see
// was that the server had no such command and answered `Your command had no
// effect.` every time. A harness that watches for a token rather than for an
// effect grades the client on its intentions. So what is asserted now is that
// the escape sent one of the exits **this room printed** -- the fixture's
// `Obvious exits: north, south` -- because a direction is the only thing that
// can actually move a character out of a fight.
{
  /*
   * Driven here rather than left to the fixture's standing health, and then
   * answered -- which is what a server does and this host used not to.
   *
   * The character is put under `belowHealth` for the length of this section and
   * put back afterwards, so the escape is one bounded episode instead of a move
   * every three seconds for the rest of the run. The move is answered with the
   * room again: this one-room host's honest reply, and
   * `Trail.rememberTheWayBack` writes nothing down for a move whose
   * two ends are the same room.
   */
  /*
   * On a lap, because only a character the client is taking somewhere runs
   * (todo 03, 2026-09-23): standing still, it stays and says so. The fight
   * from the Combat section is still on, and a lap waits a fight out, so the
   * lap starts without a step and the escape is the only move this section
   * sends. The Navigation card naming it running is the positive control.
   *
   * And out of the party first: the fixture has followed Soul since the
   * roster at the top, and a follower leaves running to its leader
   * (2026-09-29).
   */
  await hostSays(
    () =>
      liveSockets[0]?.write(
        Buffer.from('\x1b[0;36mYou are no longer following Soul.\x1b[0m\r\n', 'latin1')
      ),
    /You are no longer following Soul/
  );
  const lapStarted = await evaluate(`window.mudengine.startLoop('${SESSION}', 'Smoke loop')`);
  await waitFor(async () =>
    evaluate(
      `(() => { const text = document.querySelector('.navigation-card')?.innerText ?? ''; return /Smoke loop/.test(text) && ${lapGoing}.test(text); })()`
    )
  );
  check(
    lapStarted === null,
    'a lap is running for the escape to run on',
    JSON.stringify(lapStarted)
  );
  const chunksBefore = received.length;
  const bytesBefore = Buffer.concat(received).length;
  liveSockets[0]?.write(Buffer.from('\x1b[1;32m[HP=20/MA=50]:\x1b[0m\x1b[79D\x1b[K', 'latin1'));
  // The client acting on it: *something* goes out. Which command it was is the
  // check's business, and a wait for the right one would decide the answer.
  await sentSince(bytesBefore, (sent) => sent.length > 0);
  const escaped = Buffer.concat(received.slice(chunksBefore)).toString('latin1');

  /*
   * The room the move landed in -- **a different one**, which is the only
   * honest answer and the only one the client will accept.
   *
   * Reprinting the room the character is standing in was tried first and the
   * tracker refused it, correctly: a reprint of the current room is not the
   * answer to a move, and the server sends those unasked. The step stayed
   * outstanding and the *next* room block -- Hidden Hollow, four sections
   * later -- was read as its arrival, which filed `1/2140 n -> Hidden Hollow`
   * into the permanent discovery record in place of `climb cliff`. So the
   * fixture moves the character north into 1/2141, which the shipped realm
   * agrees is there, and then puts it back.
   */
  await hostSays(
    () =>
      liveSockets[0]?.write(
        Buffer.from(
          '\x1b[1;36mNewhaven, Weapons Shop\x1b[0m\r\n' +
            '    Racks of blades along one wall.\r\n' +
            '\x1b[0;32mObvious exits: \x1b[1;33msouth\x1b[0m\r\n' +
            '\x1b[1;32m[HP=20/MA=50]:\x1b[0m\x1b[79D\x1b[K',
          'latin1'
        )
      ),
    /Newhaven, Weapons Shop/,
    { prompt: true }
  );
  // And back where every section after this one expects it, with the health
  // above the threshold again so the escape is this one bounded episode.
  await hostSays(
    () =>
      liveSockets[0]?.write(
        Buffer.from(
          '\x1b[1;36mNewhaven, Village Entrance\x1b[0m\r\n' +
            '    A dusty path leads away from the gates.\r\n' +
            '\x1b[0;35mAlso here: Nathaniel.\x1b[0m\r\n' +
            '\x1b[0;32mObvious exits: \x1b[1;33mnorth\x1b[0;32m, \x1b[1;33msouth\x1b[0m\r\n' +
            '\x1b[1;32m[HP=98/MA=50]:\x1b[0m\x1b[79D\x1b[K',
          'latin1'
        )
      ),
    /Also here: Nathaniel/,
    { prompt: true }
  );
  // The lap was only somewhere for the escape to run from: stopped before it
  // plans a leg, as every other section leaves the character.
  await evaluate(`(window.mudengine.stopMoving('${SESSION}'), true)`);
  await waitFor(async () =>
    evaluate(`!${lapGoing}.test(document.querySelector('.navigation-card')?.innerText ?? '')`)
  );

  /*
   * And it is answerable. "Why did the bot run?" has to be readable from the
   * trace -- a command in the sent log says *what* was sent and this says why.
   */
  const decisions = JSON.parse(
    await evaluate(`
      (() => {
        const card = document.querySelector('.automation-card');
        if (!card) return '[]';
        const headings = [...card.querySelectorAll('.trace-heading')];
        const safety = headings.find((h) => ${copyRx('cards.automation.headings.safety')}.test(h.innerText));
        if (!safety) return '[]';
        return JSON.stringify([...safety.nextElementSibling.querySelectorAll('.row')].map((r) => ({
          action: r.querySelector('.trace-command')?.innerText ?? '',
          why: r.querySelector('.trace-reason')?.innerText ?? ''
        })));
      })()
    `)
  );
  // Which stage is empty, when the rows are: the card, its headings, or the
  // safety section itself. `[]` alone cannot say.
  const traceShape = await evaluate(`
    (() => {
      const card = document.querySelector('.automation-card');
      if (!card) return 'no automation card';
      const headings = [...card.querySelectorAll('.trace-heading')].map((h) => h.innerText.trim());
      return 'headings: ' + JSON.stringify(headings);
    })()
  `);
  check(
    decisions.some((entry) => /retreat/i.test(entry.action)),
    'and the trace says it was the client that decided to',
    `${JSON.stringify(decisions)} — ${traceShape}`
  );
  check(
    decisions.some((entry) => copyShape('session.safety.whyHealth', '\\d+%').test(entry.why)),
    'and why it decided to',
    `${JSON.stringify(decisions)} — ${traceShape}`
  );
  /*
   * And which way out, and how it knew. The reason reads
   * `health at 24% — n (printed)`: the direction it sent and the rung of
   * `Travel.wayOut` that answered. Both halves matter -- the direction
   * is the thing that moves the character, and the rung is what lets somebody
   * reading the console tell *retracing the way we came* from *taking the only
   * exit listed*.
   */
  const chosen = decisions.find((entry) => /retreat/i.test(entry.action))?.why ?? '';
  const wayOut = /—\s*([nsewud]|ne|nw|se|sw)\s*\((retrace|doubles-back|known|printed)\)/.exec(
    chosen
  );
  check(
    wayOut !== null,
    'and the trace names the exit it took and how it knew that exit',
    `${JSON.stringify(chosen)} — ${traceShape}`
  );
  if (wayOut !== null) {
    /*
     * The fixture's room prints `Obvious exits: north, south` and nothing else,
     * so any other direction is the client inventing one.
     */
    check(
      wayOut[1] === 'n' || wayOut[1] === 's',
      'and it is one of the two exits this room actually printed',
      wayOut[0]
    );
    /*
     * And the byte left the client, in the window the health was down. This is
     * the half the old `/\bflee\b/` check was standing in for: a decision
     * recorded and never sent is the same evening for the character as no
     * decision at all.
     */
    check(
      new RegExp(`(^|\r|\n)${wayOut[1]}\r\n`).test(escaped),
      'and the server got it, as a move rather than as a word',
      `${wayOut[1]} — ${JSON.stringify(escaped.slice(0, 120))}`
    );
  }
}

// ------------------------------- assert: what the fighting added up to
//
// The Combat Stats card, on the rail as shipped, now that this run has a
// real fight behind it — damage dealt, damage taken and a kill.
//
// Two things are asserted and only one of them is about words. **The second
// figure on a row is a column of its own**: `Damage dealt  133 avg 10.2` used
// to be one cell with the average appended inside it, so every average and
// share started at whatever x the figure before it happened to end at. A grid
// can only align what it is given as separate cells, and nothing about the text
// changes when that regresses — which is why this is geometry.
{
  check(
    await evaluate(`!!document.querySelector('.rail .stats-card')`),
    'the Combat Stats card is on the rail as shipped'
  );

  const readout = JSON.parse(
    await evaluate(`
      (() => {
        const list = document.querySelector('.stats-card .readout');
        if (!list) return JSON.stringify([]);
        return JSON.stringify([...list.children].map((cell) => {
          const box = cell.getBoundingClientRect();
          return {
            tag: cell.tagName,
            second: cell.classList.contains('second'),
            text: cell.innerText.trim(),
            left: Math.round(box.left),
            top: Math.round(box.top)
          };
        }));
      })()
    `)
  );
  check(readout.length > 0, 'and states the figures as a readout', String(readout.length));

  /*
   * One label column, one figure column, one second-figure column — and every
   * cell of a kind starting at one x. Three sets rather than one, because the
   * whole complaint was that the third *had* no column of its own.
   */
  const statsX = (kind) => [
    ...new Set(readout.filter((cell) => kind(cell)).map((cell) => cell.left))
  ];
  const labelX = statsX((c) => c.tag === 'DT');
  const valueX = statsX((c) => c.tag === 'DD' && !c.second);
  const secondX = statsX((c) => c.tag === 'DD' && c.second);
  check(labelX.length === 1, 'every label starts at one x', JSON.stringify(labelX));
  check(valueX.length === 1, 'and every figure starts at one x', JSON.stringify(valueX));
  check(
    secondX.length <= 1,
    'and every second figure starts at one x of its own',
    JSON.stringify(secondX)
  );
  /*
   * And it is a *third* column rather than more of the second: an average that
   * still began where its figure ended would satisfy the check above by
   * accident on a card whose figures happened to be the same width.
   */
  check(
    secondX.length === 0 || (valueX[0] !== undefined && secondX[0] > valueX[0]),
    'and after the figure it qualifies rather than inside it',
    JSON.stringify({ valueX, secondX })
  );
  /*
   * `dt { grid-column: 1 }` is what keeps a row with no second figure from
   * letting the next label auto-place into the empty third cell. Without it the
   * readout zig-zags, and the way that shows is two labels sharing a row.
   */
  const labelsPerRow = new Map();
  for (const cell of readout) {
    if (cell.tag !== 'DT') continue;
    labelsPerRow.set(cell.top, (labelsPerRow.get(cell.top) ?? 0) + 1);
  }
  check(
    [...labelsPerRow.values()].every((count) => count === 1),
    'and one label to a row, whether or not the row above carried two figures',
    JSON.stringify([...labelsPerRow.entries()])
  );

  /*
   * Every rate is a **figure**, not a dash.
   *
   * The regression this exists for (todo 01): the rates were read off a
   * rolling window of readings taken at most once a minute, and a reading
   * arriving inside that minute replaced the last one — so with one mark in
   * the array the anchor advanced with every block and the gap never reached
   * a minute. During a fight, where something is counted every few seconds,
   * `Exp. rate`, `Kill rate` and `Income rate` therefore read `—` for ever.
   * Every geometry check above passed for the whole time that was true, which
   * is why this one reads a row's *value*.
   *
   * Keyed on the row's own id rather than on an English label, and the
   * positive control is built in: with no scope the readout is replaced by an
   * empty state and these cells do not exist at all, so a missing cell fails
   * rather than passing as "no dash".
   */
  const rates = JSON.parse(
    await evaluate(`
      JSON.stringify(['exp-rate', 'kill-rate'].map((key) => {
        const cell = document.querySelector('.stats-card .readout dd[data-row="' + key + '"]');
        return [key, cell ? cell.innerText.trim() : null];
      }))
    `)
  );
  check(
    rates.length === 2 && rates.every(([, text]) => typeof text === 'string' && text !== '\u2014'),
    'every rate on the card is a figure once the scope has measured any time',
    JSON.stringify(rates)
  );

  /*
   * A row is drawn once the thing it counts has happened. This character has
   * dealt damage and taken it, and has cast nothing and backstabbed nothing —
   * so the accuracy table holds the kinds that happened and none of the rest.
   */
  const kinds = JSON.parse(
    await evaluate(`
      JSON.stringify(
        [...document.querySelectorAll('.stats-card .card-table tbody tr td:first-child')]
          .map((cell) => cell.innerText.trim())
      )
    `)
  );
  check(
    kinds.length > 0,
    'the accuracy table lists what has actually landed',
    JSON.stringify(kinds)
  );
  check(
    !kinds.includes(copy('cards.stats.kind.backstab')) &&
      !kinds.includes(copy('cards.stats.kind.cast')),
    'and draws no row for a kind this character has never used',
    JSON.stringify(kinds)
  );

  await evaluate(`
    (() => {
      const card = document.querySelector('.stats-card');
      if (card) card.scrollIntoView({ block: 'center' });
      return !!card;
    })()
  `);
  await painted();
  await capture('smoke-stats.png', 'the Combat Stats card, whose figures share three columns');
  await evaluate(`(document.querySelector('.rail').scrollTop = 0, true)`);
}

// ------------------------------------------------ assert: the loop builder
//
// A loop drawn by clicking rooms on the map, planned by the same router a walk
// uses and saved as the fewest waypoints whose routes reproduce it. Opened
// here from the Map card's own action column — one of its three ways in, the
// palette and the toolbar being the others — and asserted on what the picture
// and the list say after each click, and then on the file the save writes.
//
// The second room is chosen from the realm data rather than "any room but
// here": the map joins rooms by exit, and a neighbour behind a door the
// character cannot force would plan a blocked leg and fail the client for
// being right about the door.

/*
 * Where the character is, and a neighbour joined to it by a plain exit —
 * off the same realm data the map is drawn from, through the preload.
 */
const joinedRooms = async () =>
  JSON.parse(
    await evaluate(`
      (async () => {
        const character = await window.mudengine.getCharacter('${SESSION}');
        const here = character.room;
        if (here.map === null || here.number === null) return JSON.stringify(null);
        const map = await window.mudengine.localMap('${SESSION}', here.map, here.number, { window: { minX: -2, maxX: 2, minY: -2, maxY: 2 }, held: null });
        const centre = map.cells.find((cell) => cell.id === map.centre);
        if (!centre) return JSON.stringify(null);
        const step = { n: [0, -1], s: [0, 1], e: [1, 0], w: [-1, 0], ne: [1, -1], nw: [-1, -1], se: [1, 1], sw: [-1, 1] };
        for (const direction of centre.exits) {
          const move = step[direction];
          if (!move) continue;
          if (centre.blocked && centre.blocked[direction]) continue;
          const next = map.cells.find(
            (cell) => cell.gx === centre.gx + move[0] && cell.gy === centre.gy + move[1]
          );
          if (next) return JSON.stringify({ here: centre.id, next: next.id });
        }
        return JSON.stringify(null);
      })()
    `)
  );

/** Clicks the first element `selector` names; false where there is none. */
const clickOn = (selector) =>
  evaluate(`
    (() => {
      const button = document.querySelector(${JSON.stringify(selector)});
      if (!button) return false;
      button.click();
      return true;
    })()
  `);

// ─── The Map card finds a room without a start ───────────────────────────────
//
// One field (user, 2026-12-06): a room's number typed and picked moves the map
// to it and plans nothing; the route is a press on the room found, from the
// character's room, and Center on my room lets all of it go.
{
  const finder = () =>
    evaluate(`
      (() => {
        const card = document.querySelector('.map-card');
        if (!card) return null;
        const found = card.querySelector('.map-found');
        return {
          fields: card.querySelectorAll('.map-finder-fields input').length,
          rows: card.querySelectorAll('.room-field-matches li button').length,
          reads: card.querySelector('.room-field-reads')?.innerText.trim() ?? null,
          found: found ? found.getAttribute('data-room') : null,
          fromHere: card.querySelector('.map-found [data-route="here"]')?.getAttribute('aria-pressed') ?? null,
          pager: card.querySelectorAll('.map-legs').length,
          notes: card.querySelectorAll('.map-finder-note').length
        };
      })()
    `);
  const press = (selector) => clickOn(`.map-card ${selector}`);
  const rooms = await joinedRooms();
  check(rooms !== null, 'the Map card has a neighbouring room to find', JSON.stringify(rooms));
  if (rooms !== null) {
    check(await press('[data-action="find"]'), 'the Map card has a find glyph');
    let state = await readUntil(finder, (state) => state !== null && state.fields === 1);
    check(
      state !== null && state.fields === 1,
      'which opens one field, with no start to fill in',
      JSON.stringify(state)
    );
    await evaluate(`
      (() => {
        const input = document.querySelector('.map-card .map-finder-fields input');
        input.focus();
        const set = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
        set.call(input, ${JSON.stringify(rooms.next)});
        input.dispatchEvent(new Event('input', { bubbles: true }));
      })()
    `);
    state = await readUntil(finder, (state) => state !== null && state.rows === 1);
    check(
      state !== null &&
        state.rows === 1 &&
        state.reads !== null &&
        state.reads.includes(rooms.next),
      'a map and room number typed in it is that room alone, and the field says it read a number',
      JSON.stringify(state)
    );
    await capture('smoke-map-find.png', 'the Map card finding a room by its number');
    await press('.room-field-matches li button');
    state = await readUntil(finder, (state) => state !== null && state.found === rooms.next);
    check(
      state !== null && state.found === rooms.next && state.fields === 0 && state.notes === 0,
      'picking it puts the room found in the field’s place, and nothing is being planned',
      JSON.stringify(state)
    );
    const held = await waitFor(() => evaluate(`!!document.querySelector('.map-card .map-held')`));
    check(held, 'and the map is held on it, said by the badge');
    // The hold above is the control: the pick was taken, and no plan came with it.
    state = await finder();
    check(
      state !== null && state.pager === 0 && state.notes === 0 && state.fromHere === 'false',
      'with no route planned, since none was asked for',
      JSON.stringify(state)
    );
    await capture('smoke-map-found.png', 'the room found, with its route presses');
    check(
      await press('.map-found [data-route="here"]'),
      'the room found offers a route from my room'
    );
    state = await readUntil(finder, (state) => state !== null && state.pager === 1);
    check(
      state !== null && state.pager === 1 && state.fromHere === 'true',
      'and that press plans the route and pages it',
      JSON.stringify(state)
    );
    await press('[data-action="find"]');
    state = await readUntil(
      finder,
      (state) => state !== null && state.fields === 1 && state.found === null
    );
    check(
      state !== null && state.fields === 1 && state.found === null && state.pager === 0,
      'the find glyph pressed once more lets the room go and opens the field again',
      JSON.stringify(state)
    );
    check(await press('[data-action="locate"]'), 'Center on my room is in the action column');
    state = await readUntil(finder, (state) => state !== null && state.fields === 0);
    check(
      state !== null && state.found === null && state.pager === 0 && state.fields === 0,
      'and it folds the field, with no room found and no route left',
      JSON.stringify(state)
    );
  }
}

{
  const builder = () =>
    evaluate(`
      (() => {
        const card = document.querySelector('.loop-builder-card');
        if (!card) return null;
        const plan = card.querySelector('.map-plan');
        const save = card.querySelector('.builder-foot .primary');
        return {
          floating: !!card.closest('.float'),
          // The legend comes with the window, so a map drawn without one is a
          // picture with a private vocabulary. (No backticks: template literal.)
          legend: card.querySelectorAll('.map-box > .map-legend').length,
          rooms: plan ? plan.querySelectorAll('.map-room').length : 0,
          start: plan ? plan.querySelectorAll('.map-start').length : 0,
          picks: plan ? plan.querySelectorAll('.map-pick').length : 0,
          legs: plan ? plan.querySelectorAll('.map-trail line').length : 0,
          waypoints: card.querySelectorAll('.builder-waypoints > li').length,
          save: save ? save.innerText.trim() : null,
          saveEnabled: !!save && !save.disabled,
          status: card.querySelector('.builder-status')?.innerText.trim() ?? null
        };
      })()
    `);
  const clickRoom = (id) =>
    evaluate(`
      (() => {
        const room = document.querySelector(
          '.loop-builder-card .map-room[data-room=' + ${JSON.stringify(JSON.stringify(id))} + ']'
        );
        if (!room) return false;
        room.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
        return true;
      })()
    `);
  // By the dictionary key its title is under: the words are the dictionary's.
  const tool = (key) =>
    evaluate(`
      (() => {
        const button = [...document.querySelectorAll('.loop-builder-card .builder-tools button')]
          .find((b) => b.getAttribute('title') === ${JSON.stringify(copy(key))});
        if (!button || button.disabled) return false;
        button.click();
        return true;
      })()
    `);

  const opened = await evaluate(`
    (() => {
      const action = document.querySelector('.map-card [data-action="build"]');
      if (!action) return false;
      action.click();
      return true;
    })()
  `);
  check(opened, 'the Map card offers to build a loop from its action column');
  // The map drawn in it, not merely the card mounted: the float appears first
  // and the realm around the character arrives with the next push, and the
  // second check below is of that.
  let state = await readUntil(
    builder,
    (state) => state !== null && state.floating && state.rooms > 0
  );
  check(
    state !== null && state.floating,
    'and the builder comes out as a float over the console',
    JSON.stringify(state)
  );
  check(
    state !== null && state.rooms > 0 && state.start === 0 && state.waypoints === 0,
    'drawn around the character with nothing picked',
    JSON.stringify(state)
  );
  check(
    state !== null && state.legend === 1,
    'with the legend the window brings, keyed for the builder’s own marks',
    JSON.stringify(state)
  );
  check(
    state !== null && state.save !== null && !state.saveEnabled,
    'and nothing to save yet',
    JSON.stringify(state)
  );

  /*
   * And the picture in it is the picture everywhere else: a pointer at rest on
   * a room opens the realm's answer about that room.
   *
   * The report that produced the parity pass (2026-09-14). The builder's map
   * was the one map in the client that stayed mute under the pointer, and a
   * lair is the whole reason a room is worth putting in a lap. A real mouse
   * move, not a synthetic event: the dwell hangs off the pointer entering the
   * room, and React synthesises `onPointerEnter` from `pointerover`.
   *
   * The **same** panel the Map card opens, button and all: what the builder
   * decides is what a click means, and nothing else. It was shipped with no
   * button for a day and that was two panels wearing one name -- asserted here
   * so the next surface to draw a map cannot quietly grow a third.
   */
  // The card can still be arriving, so the room is measured once it has come
  // to rest.
  check(await cardArrived('.loop-builder-card'), 'the builder’s card comes to rest');
  const restOn = JSON.parse(
    await evaluate(`
      JSON.stringify((() => {
        const view = document.querySelector('.loop-builder-card .map-view');
        if (view === null) return null;
        const box = view.getBoundingClientRect();
        // A room the window is actually showing: the SVG clips at its box but
        // the rooms outside it still have boxes, and a pointer sent to one of
        // those would be a pointer sent nowhere.
        const room = [...document.querySelectorAll('.loop-builder-card .map-room')].find((node) => {
          const at = node.getBoundingClientRect();
          return at.left >= box.left && at.right <= box.right &&
                 at.top >= box.top && at.bottom <= box.bottom;
        });
        if (room === undefined) return null;
        const at = room.getBoundingClientRect();
        return {
          id: room.getAttribute('data-room'),
          x: at.left + at.width / 2,
          y: at.top + at.height / 2
        };
      })())
    `)
  );
  check(
    restOn !== null,
    'the builder’s map draws a room the window is showing',
    JSON.stringify(restOn)
  );
  await cdp('Input.dispatchMouseEvent', {
    type: 'mouseMoved',
    x: restOn.x,
    y: restOn.y,
    buttons: 0,
    pointerType: 'mouse'
  });
  await peekAnswered();
  const builderPeek = JSON.parse(
    await evaluate(`
      JSON.stringify((() => {
        const panel = document.querySelector('.room-peek');
        if (panel === null) return null;
        return {
          badge: panel.querySelector('.popover-head h2')?.innerText ?? '',
          heading: panel.querySelector('.peek-name')?.innerText ?? '',
          exits: panel.querySelectorAll('[data-peek="exits"]').length,
          actions: panel.querySelectorAll('.peek-actions button').length,
          walk: panel.querySelector('.peek-actions button.primary')?.innerText ?? ''
        };
      })())
    `)
  );
  check(
    builderPeek !== null &&
      copyWhole('cards.roomPeek.where', { room: restOn.id }).test(builderPeek.badge.trim()),
    'a pointer resting on a room of the builder’s map opens the realm’s answer about it',
    JSON.stringify(builderPeek)
  );
  check(
    builderPeek !== null && builderPeek.heading.length > 0 && builderPeek.exits === 1,
    'and states its name and the ways out of it, as it does on the Map card',
    JSON.stringify(builderPeek)
  );
  check(
    builderPeek !== null &&
      builderPeek.actions === 3 &&
      copyRx('cards.roomPeek.walkToButton').test(builderPeek.walk),
    'and carries the same one action the Map card’s panel carries',
    JSON.stringify(builderPeek)
  );
  /*
   * And nothing else opens on the same rest. The room's `<title>` said *Route
   * to {name}* -- a browser tooltip making a claim no click on any map makes
   * now, drawn over the panel that answers the same question properly.
   */
  check(
    (await evaluate(`document.querySelectorAll('.loop-builder-card .map-room > title').length`)) ===
      0,
    'and no second, smaller answer opens over it',
    'a room still carries a <title>'
  );
  // Off the room again, so nothing below reads a panel this check left
  // standing. Hovered, not settled, so the linger is what puts it away.
  await cdp('Input.dispatchMouseEvent', {
    type: 'mouseMoved',
    x: 4,
    y: 4,
    buttons: 0,
    pointerType: 'mouse'
  });
  await waitFor(async () => !(await evaluate(`!!document.querySelector('.room-peek')`)));
  check(
    !(await evaluate(`!!document.querySelector('.room-peek')`)),
    'and it goes when the pointer leaves, because nothing settled it'
  );

  const rooms = await joinedRooms();
  check(
    rooms !== null,
    'the character stands somewhere with a plainly joined neighbour to route to',
    JSON.stringify(rooms)
  );

  // The first click is the start.
  check(await clickRoom(rooms.here), 'the room the character stands in can be clicked');
  state = await readUntil(
    builder,
    (state) => state !== null && state.start === 1 && state.waypoints === 1
  );
  check(
    state !== null && state.start === 1 && state.waypoints === 1,
    'the first room clicked is the start, ringed, and the list names it',
    JSON.stringify(state)
  );
  check(state !== null && !state.saveEnabled, 'and a start alone saves nothing');

  // The next click routes there: the way is drawn and both rooms are listed.
  check(await clickRoom(rooms.next), 'a neighbouring room can be clicked');
  state = await readUntil(
    builder,
    (state) =>
      state !== null &&
      state.start === 1 &&
      state.picks >= 1 &&
      state.legs > 0 &&
      state.waypoints === 2
  );
  check(
    state !== null &&
      state.start === 1 &&
      state.picks >= 1 &&
      state.legs > 0 &&
      state.waypoints === 2,
    'the next room is routed to: a pick ring, the way drawn along the corridor, two waypoints',
    JSON.stringify(state)
  );
  check(
    state !== null && state.save === copy('cards.builder.saveRoute') && state.saveEnabled,
    'a way with two ends saves as a route',
    JSON.stringify(state)
  );

  // Undo takes the pick back; redo brings it back.
  check(await tool('cards.builder.undo'), 'undo is offered once there is something to undo');
  state = await readUntil(
    builder,
    (state) => state !== null && state.waypoints === 1 && state.picks === 0
  );
  check(
    state !== null && state.waypoints === 1 && state.picks === 0,
    'undo takes the last pick back',
    JSON.stringify(state)
  );
  check(await tool('cards.builder.redo'), 'and redo is offered after it');
  state = await readUntil(builder, (state) => state !== null && state.waypoints === 2);
  check(
    state !== null && state.waypoints === 2,
    'redo brings the pick back',
    JSON.stringify(state)
  );

  // Start over keeps the start and nothing else, as a step undo can take back.
  check(
    await tool('cards.builder.startOver'),
    'start over is offered once there is a way to take back'
  );
  state = await readUntil(
    builder,
    (state) => state !== null && state.waypoints === 1 && state.start === 1 && state.picks === 0
  );
  check(
    state !== null && state.waypoints === 1 && state.start === 1 && state.picks === 0,
    'start over leaves the start room picked and nothing else',
    JSON.stringify(state)
  );
  check(await tool('cards.builder.undo'), 'and it is one step of history');
  state = await readUntil(builder, (state) => state !== null && state.waypoints === 2);
  check(state !== null && state.waypoints === 2, 'undo puts the way back', JSON.stringify(state));

  // Clicking the start again closes the loop.
  check(await clickRoom(rooms.here), 'the start is still on the picture and can be clicked again');
  state = await readUntil(
    builder,
    (state) => state !== null && state.save === copy('cards.builder.saveLoop') && state.saveEnabled
  );
  check(
    state !== null && state.save === copy('cards.builder.saveLoop') && state.saveEnabled,
    'clicking the start again closes the loop, and the save says so',
    JSON.stringify(state)
  );

  // Save it to the character, under a name typed into the field.
  const NAME = 'Smoke builder loop';
  await evaluate(`
    (() => {
      const el = document.querySelector('.loop-builder-card .builder-foot input');
      if (!el) return false;
      const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set;
      set.call(el, ${JSON.stringify(NAME)});
      el.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()
  `);
  await valued('.loop-builder-card .builder-foot input', NAME);
  await evaluate(
    `(document.querySelector('.loop-builder-card .builder-foot .primary').click(), true)`
  );
  state = await readUntil(
    builder,
    (state) =>
      state !== null && state.status !== null && copyRx('cards.builder.saved').test(state.status)
  );
  check(
    state !== null && state.status !== null && copyRx('cards.builder.saved').test(state.status),
    'saving says so on the card',
    JSON.stringify(state)
  );
  const built = path.join(PROFILES_DIR, 'smoke', 'loops', 'smoke-builder-loop.yaml');
  check(fs.existsSync(built), 'and the loop is on disk in the character’s own directory', built);
  const builtBody = fs.existsSync(built) ? fs.readFileSync(built, 'utf8') : '';
  check(
    builtBody.includes(NAME) && (builtBody.match(/\d+\/\d+/g) ?? []).length >= 2,
    'naming every stop with its coordinates behind it',
    builtBody
  );
  const listed = await evaluate(
    `window.mudengine.listLoops('${SESSION}').then((loops) => JSON.stringify(loops.map((l) => l.name)))`
  );
  check(
    JSON.parse(listed).includes(NAME),
    'and the character’s own loop list has it without a restart',
    listed
  );
  await capture('smoke-builder.png', 'the loop builder, a two-room loop drawn and saved');

  // Put the card away, and the file with it, so nothing later sits under a
  // float or counts a loop this section wrote.
  await evaluate(
    `(document.querySelector('.loop-builder-card [data-action="close"]')?.click(), true)`
  );
  await waitFor(async () => !(await evaluate(`!!document.querySelector('.loop-builder-card')`)));
  check(
    !(await evaluate(`!!document.querySelector('.loop-builder-card')`)),
    'the builder closes from its own action column'
  );
  fs.rmSync(built, { force: true });
  // The client having noticed the file go, rather than a guess at how long its
  // watcher takes: the next section counts what a character has, and a loop
  // this one wrote and deleted would be counted in it.
  await readUntil(
    () => evaluate(`window.mudengine.listLoops('${SESSION}')`),
    (loops) => Array.isArray(loops) && !loops.some((loop) => loop?.name === NAME)
  );
}

// -------------------------------------- assert: who else is in the realm
//
// The `who` listing was parsed three phases ago and nothing ever showed it —
// and what it kept was only the names, which is the wrong half. On a PvP realm
// the fact that matters about somebody is what the realm thinks of them, and
// the listing states it.
//
// Nothing here asks the server for anything: a listing seeds the roster and the
// arrival broadcasts maintain it, both of which the fixture sends unprompted.
{
  check(await evaluate(`!!document.querySelector('.realm-card')`), 'the Realm card is on the rail');

  const roster = JSON.parse(
    await evaluate(`
      JSON.stringify([...document.querySelectorAll('.realm-list tbody tr')].map((li) => ({
        align: li.querySelector('.realm-align')?.innerText ?? '',
        name: li.querySelector('.realm-name')?.innerText ?? '',
        hostile: li.dataset.hostile === 'true',
        unknown: li.dataset.unknown === 'true'
      })))
    `)
  );
  check(roster.length >= 2, 'it lists who the realm said is here', JSON.stringify(roster));
  check(
    roster.some((entry) => entry.name === 'Grimjaw' && entry.hostile),
    'and marks the one the realm calls an Outlaw',
    JSON.stringify(roster)
  );

  /*
   * Worst first: the card is read at a glance and usually only the top of it,
   * so whoever the realm thinks least of belongs where the eye lands.
   */
  check(roster[0]?.name === 'Grimjaw', 'worst first, because that is what is read');

  /* §6, and this is the card where it matters most: a decision about whether to
     keep walking gets made off it. */
  check(
    roster.every((entry) => entry.align.trim().length > 0),
    'every standing is a word, not only a colour'
  );

  /*
   * Absent is not Neutral. Somebody who walked in since the last listing is a
   * name and nothing else, and the reassuring guess is the dangerous one.
   */
  check(
    roster.some((entry) => entry.unknown && copyRx('cards.realm.facet.unknown').test(entry.align)),
    'somebody who only walked in is shown as unknown, not assumed harmless',
    JSON.stringify(roster)
  );

  // And the hostile one is what the badge reports, because that is the number
  // somebody acts on.
  check(
    copyRx('cards.realm.badge.hostile').test(
      await evaluate(`document.querySelector('.realm-card .badge')?.innerText ?? ''`)
    ),
    'the badge reports the actionable number rather than a total'
  );

  /*
   * A name on the Realm card is a control. That is the half no unit test can
   * assert: the click handler, the layout rule that brings the detail out and
   * the subject reaching the card it opens are three separate pieces, and any
   * one of them failing leaves a name that looks clickable and does nothing.
   */
  check(
    await evaluate(`
      [...document.querySelectorAll('.realm-card button.realm-name')]
        .some((b) => b.innerText.trim() === 'Grimjaw')
    `),
    'a name on the Realm card is a control, not a label'
  );

  /*
   * And **this character's own row is not**, which is the case that would
   * otherwise ship broken: a `who` listing includes the person reading it, the
   * registry deliberately files everybody *except* self, so a clickable self
   * row is a control that opens a card saying "click a name". The row itself
   * stays -- the listing is what the server said, and dropping a line from it
   * would be the client editing the roster.
   */
  check(
    await evaluate(`
      (() => {
        const names = [...document.querySelectorAll('.realm-card .realm-name')];
        const me = names.find((n) => n.innerText.trim() === 'Rayzor');
        return !!me && me.tagName !== 'BUTTON';
      })()
    `),
    "and this character's own row in it is not, because there is nothing to open"
  );

  /*
   * The Players card: what this client has accumulated about the other people
   * in the realm, kept after they walk out.
   *
   * Driven here rather than unit-tested alone because the half that fails
   * silently is *reachability*: a card absent from the rail, a face nobody can
   * open and a permission button that writes nothing all pass every unit test
   * in the project. The registry itself is covered in
   * `src/main/parse/__tests__/players.test.ts`.
   */
  check(
    await evaluate(`!!document.querySelector('.players-card')`),
    'the Players card is on the rail'
  );

  /*
   * And no Player flyout is open, because nobody has been clicked. It is about
   * somebody, and until there is a somebody there is nothing to slide out —
   * this is the positive control for the click below, which would otherwise
   * pass against a panel that had been there the whole time.
   */
  check(
    !(await evaluate(`!!document.querySelector('.player-flyout')`)),
    'and no Player flyout is open, because nobody has been chosen yet'
  );

  const known = JSON.parse(
    await evaluate(`
      JSON.stringify([...document.querySelectorAll('.player-list tbody tr')].map((li) => ({
        name: li.querySelector('.player-name')?.innerText ?? '',
        where: li.querySelector('.player-where')?.innerText ?? '',
        seen: li.querySelector('.player-seen')?.innerText ?? ''
      })))
    `)
  );
  check(known.length >= 2, 'it keeps what it has seen of the other players', JSON.stringify(known));

  /*
   * And the palette carries no row per person (todo 04). This is the half that
   * has to be checked with a roster loaded: the commands were built from it,
   * so with nobody known the list looks correct however it is written. Asked
   * by *name*, because the group they sat in collapses and an empty filter
   * would pass whatever the answer.
   */
  await evaluate(`(window.dispatchEvent(new KeyboardEvent('keydown', {
    key: 'k', ctrlKey: true, bubbles: true
  })), true)`);
  await paletteReady();
  await evaluate(`
    (() => {
      const el = document.querySelector('.palette input');
      if (!el) return false;
      const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set;
      set.call(el, 'Rayth');
      el.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()
  `);
  const perPerson = await evaluate(
    // A command of the client's own carries a pin; a row the search found for
    // the name does not. One naming this person would be a command per person.
    `JSON.stringify([...document.querySelectorAll('.palette li[data-command]')]
       .filter((li) => li.querySelector('.palette-pin') && li.innerText.includes('Rayth'))
       .map((li) => li.dataset.command))`
  );
  check(
    perPerson === '[]',
    'and the palette has no command per person: who to ask is an argument, not a command',
    perPerson
  );
  /*
   * Put away with a real key. The palette's Escape is its field's own
   * `onKeyDown`, and a `KeyboardEvent` dispatched on `window` never reaches a
   * field: the palette stays open, its scrim takes the Realm-card press below,
   * and every flyout check after it fails with the fault here.
   */
  for (const type of ['keyDown', 'keyUp']) {
    await cdp('Input.dispatchKeyEvent', {
      type,
      key: 'Escape',
      code: 'Escape',
      windowsVirtualKeyCode: 27
    });
  }
  check(await gone('.palette'), 'and Escape puts the palette away before anything else is pressed');

  /*
   * Somebody who only ever *spoke* is in it. That is the whole point of the
   * registry over the roster: `Rayth telepaths:` reaches across the realm, and
   * before this card nothing recorded that the name existed at all.
   */
  check(
    known.some((entry) => entry.name === 'Rayth'),
    'including somebody known only from a telepath',
    JSON.stringify(known)
  );

  /*
   * **No monsters.** This is the check that earns its place: `combat.attackers`
   * holds whatever is swinging, so trusting it filled the card with `orc rogue`
   * and `giant rat` as people while every unit test still passed — they all fed
   * names that happened to be players. Only the picture showed it.
   */
  check(
    !known.some((entry) => /\b(orc|rat|rogue|kobold|slime)\b/i.test(entry.name)),
    'and files no monsters as people',
    JSON.stringify(known.map((entry) => entry.name))
  );

  /* A sighting with no room attached says so rather than showing a blank or a
     zero, which would read as a room this client had placed them in. */
  check(
    known.some((entry) => copyRx('players.sighting.noRoom').test(entry.where)),
    'and says where it has not seen somebody, rather than leaving it blank',
    JSON.stringify(known)
  );

  // Every row states when, because a sighting is a moment and not a position.
  check(
    known.every((entry) => entry.seen.trim().length > 0),
    'every row says when it last saw them'
  );

  /* A picture of the listing on its own, before anything is opened from it. */
  await evaluate(`
    (() => {
      const card = document.querySelector('.players-card');
      if (card) card.scrollIntoView({ block: 'center' });
      return !!card;
    })()
  `);
  await painted();
  await capture('smoke-players.png', 'the Players card');

  /*
   * Clicking a name slides the Player flyout out on that person.
   *
   * `Rayth` on purpose: somebody known only from a telepath, so this also
   * proves the detail is drawn from the registry rather than from the roster —
   * a panel fed by `character.online` would find nobody by that name at all.
   */
  /*
   * Scrolled to first, as a player would: a row below the card's own scroll
   * opened a panel level with a row nobody could see, low enough to cover the
   * Realm card's names that the next checks press (2026-10-31). Settled before
   * the click, since a scroll of the list that holds the row closes the panel.
   */
  await evaluate(`
    (() => {
      const name = [...document.querySelectorAll('.players-card .player-name')]
        .find((b) => b.innerText.trim() === 'Rayth');
      name?.scrollIntoView({ block: 'nearest' });
      return !!name;
    })()
  `);
  await painted();
  await painted();
  const chose = await evaluate(`
    (() => {
      const name = [...document.querySelectorAll('.players-card .player-name')]
        .find((b) => b.innerText.trim() === 'Rayth');
      if (!name) return false;
      name.click();
      return true;
    })()
  `);
  check(chose, 'clicking a name on the Players card is one gesture');
  await waitFor(async () => await evaluate(`!!document.querySelector('.player-flyout')`));

  check(
    await evaluate(`!!document.querySelector('.player-flyout')`),
    'and the Player flyout slides out on its own'
  );

  /*
   * Beside the card it was opened from, lined up with the row: the flyout is
   * *of the card*, so it must not cover the listing it came from, and it must
   * not land on a side of the screen the client picked. Measured, because
   * nothing about the words changes when the geometry is wrong.
   */
  check(
    await evaluate(`
      (() => {
        const panel = document.querySelector('.player-flyout')?.getBoundingClientRect();
        const card = document.querySelector('.players-card')?.getBoundingClientRect();
        const row = [...document.querySelectorAll('.players-card .player-name')]
          .find((b) => b.innerText.trim() === 'Rayth')?.closest('tr')?.getBoundingClientRect();
        if (!panel || !card || !row) return false;
        const beside = panel.left >= card.right || panel.right <= card.left;
        return beside && Math.abs(panel.top - row.top) < 24;
      })()
    `),
    'and it opens beside the card, level with the row that was clicked'
  );

  const chosen = await evaluate(
    `document.querySelector('.player-flyout')?.innerText.replace(/\\s+/g, ' ') ?? ''`
  );
  check(/Rayth/.test(chosen), 'and it is about the person who was clicked', chosen.slice(0, 240));

  /* The listing says which row the flyout is about, or nothing on screen
     connects the two. */
  check(
    await evaluate(`
      (() => {
        const row = document.querySelector('.players-card tr[data-selected]');
        return row ? row.innerText.includes('Rayth') : false;
      })()
    `),
    'and the row it came from says so'
  );

  /*
   * The same gesture from the *other* listing. Two cards open one flyout, and a
   * handler wired to only one of them is a name that looks clickable and does
   * nothing. The second click replaces the first panel rather than stacking.
   */
  /*
   * A **real** press, not `element.click()`: a synthetic click dispatches no
   * `pointerdown`, and `pointerdown` is exactly the event the open flyout's
   * click-away listens to. The claim under test is that pressing another name
   * replaces the panel rather than dismissing it on the press and re-opening
   * it on the click, and only a pointer sequence exercises that.
   */
  const grimjaw = JSON.parse(
    await evaluate(`
      (() => {
        const name = [...document.querySelectorAll('.realm-card button.realm-name')]
          .find((b) => b.innerText.trim() === 'Grimjaw');
        if (!name) return 'null';
        const r = name.getBoundingClientRect();
        return JSON.stringify({ who: name.innerText.trim(), x: r.left + r.width / 2, y: r.top + r.height / 2 });
      })()
    `)
  );
  const fromRealm = grimjaw?.who ?? null;
  check(fromRealm === 'Grimjaw', 'a name on the Realm card is there to press', String(fromRealm));
  /*
   * The press lands on the name, not on something drawn over it. A real
   * pointer goes to whatever is on top, so a dialog left open above the card
   * takes the press and every check below fails far from the cause; this one
   * names what is in the way. Which dialog owns a scrim is said too: the
   * palette, the route panel and the loops modal all draw the same one.
   */
  const hitTest = JSON.parse(
    await evaluate(`
      (() => {
        const name = [...document.querySelectorAll('.realm-card button.realm-name')]
          .find((b) => b.innerText.trim() === 'Grimjaw');
        const r = name ? name.getBoundingClientRect() : null;
        const at = r ? document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) : null;
        return JSON.stringify({
          onName: !!(name && at && name.contains(at)),
          hit: at ? (at.className || at.tagName) : null,
          // Which card the thing in the way belongs to, and what it says.
          card: at?.closest('[data-card]')?.getAttribute('data-card') ?? null,
          text: at ? (at.textContent ?? '').trim().slice(0, 60) : null,
          nameBox: r ? [r.left, r.top, r.right, r.bottom].map(Math.round) : null,
          panelBox: (() => {
            const p = document.querySelector('.player-flyout')?.getBoundingClientRect();
            return p ? [p.left, p.top, p.right, p.bottom].map(Math.round) : null;
          })(),
          cards: [...document.querySelectorAll('.rail-cell > .card')]
            .filter((c) => ['realm', 'players'].includes(c.dataset.card))
            .map((c) => { const b = c.getBoundingClientRect(); return [c.dataset.card, ...[b.left, b.top, b.right, b.bottom].map(Math.round)]; }),
          scrim: [...document.querySelectorAll('.palette-scrim')]
            .map((el) => el.firstElementChild?.className ?? '?')
            .join(',')
        });
      })()
    `)
  );
  check(hitTest.onName, 'and nothing is drawn over it', JSON.stringify(hitTest));
  await evaluate(`window.__flyoutGone = false; new MutationObserver(() => {
    if (!document.querySelector('.player-flyout')) window.__flyoutGone = true;
  }).observe(document.body, { childList: true }); true`);
  for (const type of ['mousePressed', 'mouseReleased']) {
    await cdp('Input.dispatchMouseEvent', {
      type,
      x: grimjaw.x,
      y: grimjaw.y,
      button: 'left',
      clickCount: 1
    });
  }
  await waitFor(async () => !(await evaluate(`window.__flyoutGone`)));
  check(
    !(await evaluate(`window.__flyoutGone`)),
    'and pressing it replaces the open flyout without ever taking it down'
  );
  check(
    (await evaluate(`document.querySelectorAll('.player-flyout').length`)) === 1,
    'and there is still exactly one flyout — the second click replaced the first'
  );
  const fromRealmText = await evaluate(
    `document.querySelector('.player-flyout')?.innerText.replace(/\\s+/g, ' ') ?? ''`
  );
  check(
    fromRealmText.includes(fromRealm),
    'and the flyout follows it to that person',
    `${fromRealm} :: ${fromRealmText.slice(0, 200)}`
  );

  /*
   * The three questions live here, beside the person they are about -- and the
   * palette does not carry one per person any more (todo 04). Both halves are
   * checked, because removing the flood without keeping the capability
   * reachable is the failure this project calls a command nobody can find.
   */
  const asks = await evaluate(
    `JSON.stringify([...document.querySelectorAll('.player-flyout .player-asks button')]
       .map((b) => b.innerText.trim()))`
  );
  check(
    ['cards.player.ask.health', 'cards.player.ask.where', 'cards.player.ask.comeback'].every(
      (key) => JSON.parse(asks).some((label) => isCopy(label, key))
    ),
    'the flyout is where a player is asked for their health, where they are, and to come back',
    asks
  );

  /*
   * The faces. `ACCESS` is the one with teeth -- it writes to the character's
   * own file -- so it has to be reachable by clicking, which is the half no
   * unit test can assert.
   */
  const faces = await evaluate(
    `JSON.stringify([...document.querySelectorAll('.player-flyout .crumb')].map((c) => c.dataset.tab))`
  );
  check(
    JSON.parse(faces).includes('player') && JSON.parse(faces).includes('access'),
    'the flyout offers its own face and an Access face',
    faces
  );

  const openedAccess = await evaluate(`
    (() => {
      const access = document.querySelector('.player-flyout .crumb[data-tab="access"]');
      if (!access) return false;
      access.click();
      return true;
    })()
  `);
  check(openedAccess, 'the Access face opens');
  await waitFor(async () =>
    evaluate(`
      document.querySelector('.player-flyout .crumb[data-tab="access"]')?.dataset.active === 'true'
    `)
  );

  const access = await evaluate(
    `document.querySelector('.player-flyout')?.innerText.replace(/\\s+/g, ' ') ?? ''`
  );
  /*
   * With `remotes.enabled` off the face says so rather than showing a gate
   * that cannot matter; with it on, as this run leaves it, it says what this
   * person is granted. The two states need different actions from the reader:
   * "off entirely" and "on, and this person has been granted nothing".
   */
  // The value beside the `answering` heading, as the whole of its text.
  const answering = JSON.parse(
    await evaluate(`
      JSON.stringify([...document.querySelectorAll('.player-flyout dt')]
        .map((dt) => [dt.innerText.trim(), dt.nextElementSibling?.innerText.trim() ?? '']))
    `)
  ).find(([term]) => isCopy(term, 'cards.player.access.answering'))?.[1];
  check(
    [
      copyWhole('cards.player.access.off'),
      copyWhole('cards.player.access.nothingAllowed'),
      sentence('cards.player.access.allowedValue', {}, { ...CASE_BLIND, fill: '\\d+' })
    ].some((shape) => shape.test(answering ?? '')),
    'and states whether this person is currently getting through',
    `${answering} :: ${access.slice(0, 240)}`
  );

  /* Whose access it is. The heading says `Player` and the name is on the
     other face, so a gate stated without one is a decision about nobody. */
  check(
    access.includes(fromRealm),
    'and names the person it is a gate for',
    `${fromRealm} :: ${access.slice(0, 200)}`
  );

  /*
   * Per command, not per person. Two chips a row -- Allow and Deny, with
   * neither pressed meaning *unset*, which is what nearly every pair is and
   * what falls through to the gang.
   */
  const stances = await evaluate(
    `JSON.stringify([...document.querySelectorAll('.remote-stance button')]
       .slice(0, 2).map((b) => b.dataset.stance))`
  );
  check(
    JSON.parse(stances).includes('allow') && JSON.parse(stances).includes('deny'),
    'and offers allow and deny per @ command rather than one decision per person',
    stances
  );

  /*
   * The permission reaches the character's own file. That is the assertion
   * worth the most here: a button that looks right and writes nothing is a
   * permission somebody sets, trusts, and does not have.
   */
  const denied = await evaluate(`
    (() => {
      const row = [...document.querySelectorAll('.remote-rows > li')]
        .find((li) => li.querySelector('.remote-name')?.innerText === '@health');
      const button = row?.querySelector('.remote-stance button[data-stance="deny"]');
      if (!button) return false;
      button.click();
      return true;
    })()
  `);
  check(denied, 'denying one @ command is one click');

  /*
   * Wait for the write to come *back* — the chip lights only once the file
   * has reloaded and the profiles have republished — rather than sleeping and
   * hoping. A fixed wait followed by "the panel is still there" passes just as
   * well when the write never happened; the lit chip is the positive control
   * that the round trip the panel has to survive actually ran.
   */
  let lit = false;
  for (let i = 0; i < 40 && !lit; i += 1) {
    lit = await evaluate(`
      (() => {
        const on = document.querySelector('.remote-stance button[data-on="true"]');
        return !!on && on.dataset.stance === 'deny';
      })()
    `);
    if (!lit) await sleep(100);
  }
  check(lit, 'and the deny comes back from the file as the lit chip');

  /*
   * And the panel is still there. This is the assertion that lets a flyout do
   * the Access face's job at all: the click wrote to the options file, the
   * file reloaded, the profiles republished and every card redrew — and a
   * slide-out that went away on any of that would be a gate that closes the
   * moment it is used.
   */
  check(
    await evaluate(`!!document.querySelector('.player-flyout')`),
    'and the flyout stays open through the write it caused'
  );

  const profileFile = path.join(PROFILES_DIR, SESSION, 'profile.yaml');
  const profileText = fs.existsSync(profileFile) ? fs.readFileSync(profileFile, 'utf8') : '';
  check(
    /deny:\s*\n\s*- health/.test(profileText),
    "and it reached this character's own file, not only the screen",
    (profileText.match(/players:[\s\S]{0,160}/)?.[0] ?? profileText.slice(0, 200)).replace(
      /\n/g,
      ' | '
    )
  );

  /* A picture of it, for the same reason the pack has one: spacing is the thing
     no assertion here catches. */
  await capture('smoke-player.png', 'the Player flyout');

  /*
   * Escape puts it away, and the caret is still the game's. A slide-out that
   * could only be closed by clicking elsewhere would be one more thing between
   * the player and the console.
   */
  await cdp('Input.dispatchKeyEvent', {
    type: 'keyDown',
    key: 'Escape',
    code: 'Escape',
    windowsVirtualKeyCode: 27
  });
  await cdp('Input.dispatchKeyEvent', {
    type: 'keyUp',
    key: 'Escape',
    code: 'Escape',
    windowsVirtualKeyCode: 27
  });
  await waitFor(async () => !(await evaluate(`!!document.querySelector('.player-flyout')`)));
  check(
    !(await evaluate(`!!document.querySelector('.player-flyout')`)),
    'and Escape puts the flyout away'
  );

  // The arrival and the standing are two moments, and they reach the Alerts
  // card at two different volumes.
  const alerts = JSON.parse(
    await evaluate(`
      JSON.stringify([...document.querySelectorAll('.alert-list tbody tr')].map((li) => ({
        level: li.dataset.level,
        text: li.querySelector('.alert-text')?.innerText ?? ''
      })))
    `)
  );
  check(
    alerts.some((a) => a.level === 'critical' && /Grimjaw/.test(a.text)),
    'somebody hostile in the realm is worth interrupting for',
    JSON.stringify(alerts.filter((a) => /Grimjaw|Soul/.test(a.text)))
  );
}

// ------------------------------- assert: a card on the rail is a fixed box
//
// Every card here has content whose size the player does not control: a room
// with four items and three people is taller than an empty one, Carrying grows
// with loot, Talk grows as people speak, Alerts grow as things go wrong. A card
// that grows moves every control below it -- and **Stop Movement** is the one
// control reached for *while* the thing moving it is running.
//
// So the check is not "the rail is stable in this fixture"; it is that no card
// derives its height from its contents at all.
{
  const heights = async () =>
    JSON.parse(
      await evaluate(`
        JSON.stringify([...document.querySelectorAll('.rail-cell > .card')].map((c) => ({
          card: c.dataset.card ?? c.className,
          h: Math.round(c.getBoundingClientRect().height),
          // Either the body scrolls, or the card keeps its own scroll region
          // with something pinned around it -- Talk's filters and reply box,
          // Alerts' filters. Both are "the contents move, the card does not".
          scrolls: (() => {
            const body = c.querySelector('.body');
            if (!body) return 'none';
            if (getComputedStyle(body).overflowY === 'auto') return 'body';
            const inner = c.querySelector('.scroller');
            return inner && getComputedStyle(inner).overflowY === 'auto' ? 'scroller' : 'no';
          })()
        })))
      `)
    );

  const before = await heights();
  check(before.length > 0, 'the rail has cards to measure');
  check(
    before.every((c) => c.scrolls === 'body' || c.scrolls === 'scroller'),
    'every card on the rail scrolls its contents rather than growing',
    JSON.stringify(before)
  );

  /*
   * Force the content well past the box: if height came from content at all,
   * this is where it would show. The Alerts card takes anything appended to it.
   */
  await evaluate(`
    (() => {
      const body = document.querySelector('.alert-card .body');
      if (!body) return false;
      const filler = document.createElement('div');
      filler.id = 'smoke-filler';
      filler.style.height = '2000px';
      body.appendChild(filler);
      return true;
    })()
  `);
  // The filler in the box, which is what the heights below are measured against:
  // the claim is that a card does not grow with its contents, so the contents
  // have to be there before it can be made.
  await shown('#smoke-filler');
  const after = await heights();
  const grew = before
    .map((card, index) => ({ card: card.card, before: card.h, after: after[index]?.h ?? 0 }))
    .filter((row) => Math.abs(row.after - row.before) > 1);
  check(
    grew.length === 0,
    'and 2000px of content does not change a single card height',
    JSON.stringify(grew)
  );

  // Which is the whole point: the control below stays where the pointer left it.
  await evaluate(`document.getElementById('smoke-filler')?.remove(), true`);
  await gone('#smoke-filler');
}

// --------------------------------------------- assert: what is worth knowing
//
// The terminal carries every line and that is exactly the problem: the one that
// mattered is three screens up behind a combat burst, and the moment you need
// it is the moment you cannot go looking. The Alerts card is the same facts,
// ranked, and it is proven against lines the real classifier produced -- not
// against a fixture written to match the card.
{
  check(
    await evaluate(`!!document.querySelector('.alert-card')`),
    'the Alerts card is on the rail'
  );

  const rows = await evaluate(`
    JSON.stringify([...document.querySelectorAll('.alert-list tbody tr')].map((li) => ({
      level: li.dataset.level,
      text: li.querySelector('.alert-text')?.innerText ?? ''
    })))
  `);
  const alerts = JSON.parse(rows);
  check(
    alerts.some((a) => a.level === 'warning' && /no exit in that direction/i.test(a.text)),
    'a command that did not run is ranked a warning',
    rows
  );
  check(
    alerts.some((a) => a.level === 'info' && copyRx('cards.alerts.realm.entered').test(a.text)),
    'and somebody arriving is the record, not an emergency'
  );

  /*
   * The default is silence. A feed carrying every block is the terminal again,
   * which is the thing this card exists because of.
   */
  check(
    !alerts.some((a) => /gossips|telepaths/i.test(a.text)),
    'conversation stays on the Talk card rather than being alerted twice'
  );

  /* §6: nothing states a condition by colour alone. */
  check(
    (await evaluate(
      `[...document.querySelectorAll('.alert-list .alert-level')].every((l) => l.innerText.trim().length > 0)`
    )) === true,
    'every alert says its level in words as well as in hue'
  );

  // Filtering, so someone who does not want the record does not get it.
  await evaluate(`
    (() => {
      const chip = document.querySelector('.alert-card .chip.toggle[data-facet="info"]');
      if (chip) chip.click();
      return !!chip;
    })()
  `);
  await waitFor(
    async () =>
      !(await evaluate(
        `[...document.querySelectorAll('.alert-list tbody tr')].some((li) => li.dataset.level === 'info')`
      ))
  );
  check(
    !(await evaluate(
      `[...document.querySelectorAll('.alert-list tbody tr')].some((li) => li.dataset.level === 'info')`
    )),
    'muting a level drops it out of the feed'
  );
  /*
   * And it is remembered, per character, like the rail's arrangement. Having to
   * mute the same thing on every launch is the client asking again after being
   * told.
   */
  check(
    (
      await evaluate(`
      (() => {
        const key = Object.keys(window.localStorage).find((k) => k.startsWith('mudengine.alerts-muted.'));
        return key ? window.localStorage.getItem(key) : '';
      })()
    `)
    ).includes('info'),
    'and the choice is remembered for this character'
  );
  check(
    await evaluate(
      `[...document.querySelectorAll('.alert-list tbody tr')].some((li) => li.dataset.level === 'warning')`
    ),
    'and leaves the others alone'
  );
}

// -------------------------------- assert: the rail keeps its space when offline
//
// Measured here while the character is in the realm; the offline half of the
// check runs after the disconnect at the end of the run, because taking a
// character out of the realm mid-suite would break every assertion after it.
const consoleSize = async () =>
  JSON.parse(
    await evaluate(`JSON.stringify({
      width: Math.round(document.querySelector('.terminal-layers').getBoundingClientRect().width),
      cols: Number(document.querySelector('.terminal-layer[data-focused="true"] .xterm')?.dataset.cols)
    })`)
  );
const railWidthInGame = await consoleSize();
check(
  await evaluate(`!!document.querySelector('.rail')`),
  'the rail is on screen while the character is in the realm'
);

// ------------------------------- assert: chrome never takes the caret from the game
//
// The terminal is where focus lives. A surface that takes no typed input must
// not move it — a card is *read*, and switching it to its second face is a
// mouse action after which the next thing typed still has to reach the game.
{
  await evaluate(`(document.querySelector('.terminal-cell textarea')?.focus(), true)`);
  const before = await waitFor(async () => (await focusPath()) === 'terminal' && 'terminal');
  // Whichever face is not on screen: the one the click moves to.
  const otherFace = await evaluate(
    `document.querySelector('.room-card .crumb[data-tab][data-active="false"]')?.dataset.tab ?? ''`
  );
  await evaluate(`
    (() => {
      const tab = document.querySelector('.room-card .crumb[data-tab=${JSON.stringify(otherFace)}]');
      if (!tab) return false;
      // A real click, mousedown first: that is the event that moves focus, and
      // the one the guard refuses.
      tab.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
      tab.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
      tab.click();
      return true;
    })()
  `);
  /*
   * The positive control, without which this proves nothing: the claim is that
   * the caret *stayed* in the terminal, which is true before the click too. So
   * the wait is on the face having actually changed — the click landing — and
   * focus is read once it has.
   */
  await waitFor(async () =>
    evaluate(
      `document.querySelector('.room-card .crumb[data-tab=${JSON.stringify(otherFace)}]')?.dataset.active === 'true'`
    )
  );
  check(
    before === 'terminal' && (await focusPath()) === 'terminal',
    'switching a card face leaves the caret in the terminal',
    `${before} -> ${await focusPath()}`
  );

  // Put the card back on its first face: later checks read what it shows, and
  // a test that quietly leaves the UI somewhere else is a test that breaks the
  // next one for a reason nobody can see.
  await evaluate(`
    (() => {
      const tab = document.querySelector('.room-card .crumb[data-tab="room"]');
      if (tab) tab.click();
      return true;
    })()
  `);
  await waitFor(async () =>
    evaluate(`
      document.querySelector('.room-card .crumb[data-tab="room"]')?.dataset.active === 'true'
    `)
  );
}

// --------------------------------- assert: every filtered list navigates alike
//
// The palette and the room search are the same interaction — type to narrow,
// arrow to choose, Enter to take it — and they were not, because each
// hand-rolled its own key handling. They share `useListNavigation` now, so this
// drives the one that used to be missing it.
{
  const press = async (key, code, vk) => {
    await cdp('Input.dispatchKeyEvent', {
      type: 'rawKeyDown',
      key,
      code,
      windowsVirtualKeyCode: vk
    });
    await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk });
  };

  await cdp('Input.dispatchKeyEvent', {
    type: 'keyDown',
    key: 'g',
    code: 'KeyG',
    windowsVirtualKeyCode: 71,
    modifiers: 2
  });
  await cdp('Input.dispatchKeyEvent', {
    type: 'keyUp',
    key: 'g',
    code: 'KeyG',
    windowsVirtualKeyCode: 71,
    modifiers: 2
  });
  await waitFor(async () => await evaluate(`!!document.querySelector('.route-panel')`));
  check(await evaluate(`!!document.querySelector('.route-panel')`), 'the route panel opens');

  // Type into it the way React listens for.
  await evaluate(`
    (() => {
      const el = document.querySelector('.route-panel input');
      const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set;
      set.call(el, 'Newhaven');
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.focus();
      return true;
    })()
  `);
  const matched = await readUntil(
    () => evaluate(`document.querySelectorAll('.route-matches li[data-active]').length`),
    (matched) => matched > 1
  );
  check(matched > 1, 'the room search finds rooms to choose between', `${matched} matches`);

  const firstActive = await evaluate(
    `[...document.querySelectorAll('.route-matches li[data-active]')].findIndex((li) => li.dataset.active === 'true')`
  );
  await press('ArrowDown', 'ArrowDown', 40);
  const afterDown = await readUntil(
    () =>
      evaluate(
        `[...document.querySelectorAll('.route-matches li[data-active]')].findIndex((li) => li.dataset.active === 'true')`
      ),
    (afterDown) => firstActive === 0 && afterDown === 1
  );
  check(
    firstActive === 0 && afterDown === 1,
    'the down arrow moves the highlight in the room search',
    `${firstActive} -> ${afterDown}`
  );

  await press('ArrowUp', 'ArrowUp', 38);
  await waitFor(
    async () =>
      (await evaluate(
        `[...document.querySelectorAll('.route-matches li[data-active]')].findIndex((li) => li.dataset.active === 'true')`
      )) === 0
  );
  check(
    (await evaluate(
      `[...document.querySelectorAll('.route-matches li[data-active]')].findIndex((li) => li.dataset.active === 'true')`
    )) === 0,
    'and the up arrow moves it back'
  );

  // Typing still types: the arrows are a layer over the field, not a mode.
  await evaluate(`
    (() => {
      const el = document.querySelector('.route-panel input');
      const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set;
      set.call(el, 'Newhaven, D');
      el.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()
  `);
  await waitFor(
    async () =>
      (await evaluate(`document.querySelector('.route-panel input').value`)) === 'Newhaven, D'
  );
  check(
    (await evaluate(`document.querySelector('.route-panel input').value`)) === 'Newhaven, D',
    'and the field keeps taking typed input'
  );

  await press('Enter', 'Enter', 13);
  await waitFor(
    async () => await evaluate(`!!document.querySelector('.route-panel .route-result')`)
  );
  check(
    await evaluate(`!!document.querySelector('.route-panel .route-result')`),
    'Enter takes the highlighted room, not merely the first'
  );

  await press('Escape', 'Escape', 27);
  await waitFor(async () => !(await evaluate(`!!document.querySelector('.route-panel')`)));
  check(!(await evaluate(`!!document.querySelector('.route-panel')`)), 'and Escape closes it');
  await waitFor(async () => (await focusPath()) === 'terminal');
  check(
    (await focusPath()) === 'terminal',
    'handing the caret back to the terminal',
    await focusPath()
  );

  /*
   * The palette reaches the same index.
   *
   * It used to search one flat list of the client's own commands, so the one
   * thing somebody types a place name into a search box wanting -- to go there
   * -- was the one thing it could not answer. Driven here rather than in the
   * palette section above because that one runs before a realm is loaded, and
   * a room search with no world answers nothing at all.
   *
   * Asserted as a row, not as a walk: what walking a planned route does is
   * already covered a few hundred lines up, and a smoke run that sends a
   * character somewhere on its way past has to put it back.
   */
  await cdp('Input.dispatchKeyEvent', {
    type: 'keyDown',
    key: 'k',
    code: 'KeyK',
    windowsVirtualKeyCode: 75,
    modifiers: 2
  });
  await cdp('Input.dispatchKeyEvent', {
    type: 'keyUp',
    key: 'k',
    code: 'KeyK',
    windowsVirtualKeyCode: 75,
    modifiers: 2
  });
  await paletteReady();
  await evaluate(`
    (() => {
      const el = document.querySelector('.palette input');
      if (!el) return false;
      const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set;
      set.call(el, '1 2141');
      el.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()
  `);
  const gotoRow = await readUntil(
    () =>
      evaluate(`
    [...document.querySelectorAll('.palette li[data-command^="goto:"]')]
      .map((li) => li.dataset.command)
      .join(' | ')
  `),
    (gotoRow) => gotoRow.split(' | ').includes('goto:1/2141')
  );
  check(
    gotoRow.split(' | ').includes('goto:1/2141'),
    'a room reference typed into the palette offers a row that walks there',
    JSON.stringify(gotoRow)
  );
  // And a name, which is the other half of the ask: `1 297` or `Bank of god`.
  await evaluate(`
    (() => {
      const el = document.querySelector('.palette input');
      const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set;
      set.call(el, 'Newhaven, Weapons');
      el.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()
  `);
  const byName = await readUntil(
    () =>
      evaluate(`
    [...document.querySelectorAll('.palette li[data-command^="goto:"]')]
      .map((li) => li.innerText.replace(/\\s+/g, ' ').trim())
      .join(' | ')
  `),
    (byName) => /Newhaven, Weapons Shop/.test(byName)
  );
  check(
    /Newhaven, Weapons Shop/.test(byName),
    'and a partial room name does too',
    byName.slice(0, 120)
  );
  await press('Escape', 'Escape', 27);
  await waitFor(async () => !(await evaluate(`!!document.querySelector('.palette')`)));
  check(
    !(await evaluate(`!!document.querySelector('.palette')`)),
    'and Escape puts the palette away for the checks that follow'
  );
}

const roomCard = (await evaluate(`document.querySelector('.room-card')?.innerText ?? ''`)).replace(
  /\s+/g,
  ' '
);
check(
  /Newhaven, Village Entrance/.test(roomCard),
  'room card shows the room',
  roomCard.slice(0, 90)
);
// The exits are a compass of short codes (`n`, `s`), as the world database
// writes them; the compass names each way in words as its label (role img).
const roomExits = await evaluate(
  `document.querySelector('.room-card .compass[role="img"]')?.getAttribute('aria-label') ?? ''`
);
check(
  /north/i.test(roomExits) && /south/i.test(roomExits),
  'room card shows exits',
  `${roomExits} :: ${roomCard.slice(0, 90)}`
);
check(/Nathaniel/.test(roomCard), 'room card shows occupants', roomCard.slice(0, 90));

/*
 * One label column per card, measured -- and the reason it has to be measured.
 *
 * `.readout` is `grid-template-columns: auto minmax(0, 1fr)`, and CSS sizes an
 * `auto` track from *one grid container's own children*. Every `<dl>` is its
 * own container, so while the Room card drew `Here` and `Items` in two of them
 * each sized its label column against its own longest label and the two value
 * columns began at different x inside one card. Nothing about the text changes
 * when that happens, so only geometry can catch it coming back.
 *
 * The baselines are read off text ranges rather than off the boxes: `dt` and
 * `dd` are stretched to the row, so their *boxes* share a top whatever the type
 * inside them is doing. A value carrying a chip -- an occupant with `hostile`
 * or an alignment cost after it -- has a taller line box than its label, and
 * where the two sit inside those boxes is the thing a reader actually sees.
 */
{
  const layout = JSON.parse(
    await evaluate(`
      (() => {
        const card = document.querySelector('.room-card');
        const lists = [...card.querySelectorAll('.readout')];
        // The first line of text in an element, wherever it is nested.
        const textTop = (el) => {
          const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
          let node;
          while ((node = walker.nextNode())) {
            if (!node.textContent.trim()) continue;
            const range = document.createRange();
            range.selectNodeContents(node);
            const box = range.getBoundingClientRect();
            if (box.height > 0) return { top: box.top, bottom: box.bottom };
          }
          return null;
        };
        const rows = lists.flatMap((list) => {
          const terms = [...list.querySelectorAll(':scope > dt')];
          return terms.map((dt) => {
            const dd = dt.nextElementSibling;
            const label = textTop(dt);
            const value = textTop(dd);
            return {
              term: dt.innerText.trim(),
              ddLeft: Math.round(dd.getBoundingClientRect().left),
              // Positive means the value sits lower than its own label.
              drop: label && value ? Math.round(value.top - label.top) : null
            };
          });
        });
        return JSON.stringify({ lists: lists.length, rows });
      })()
    `)
  );
  // At most one: the occupants are their own list now (2026-10-31), so a room
  // with nothing banked, cast, hidden or lying about draws no readout at all.
  check(
    layout.lists <= 1,
    'the room card states its rows in one grid, so one label column serves them all',
    String(layout.lists)
  );
  const dds = [...new Set(layout.rows.map((r) => r.ddLeft))];
  check(
    dds.length <= 1,
    'and every value starts at the same x, whichever row it is on',
    JSON.stringify(layout.rows)
  );
  /*
   * The occupants row was the one reported, and the claim under test is that
   * only the `dt` column was ever at fault -- that the run of names is not
   * itself sitting low. A row whose value carries a chip is exactly where that
   * would show, so it is asserted rather than assumed.
   */
  check(
    layout.rows.every((r) => r.drop === null || Math.abs(r.drop) <= 1),
    'and sits on its label’s own line, chips in the value or not',
    JSON.stringify(layout.rows)
  );
}

// ------------------------------- assert: right-click to copy, on the cards
//
// The console has had this since copy and paste went in and the cards had
// nothing — which is backwards: what a player wants to send somebody is a room
// name, a route, a party member's health or an alert, and every one of those is
// on a card. Reading it off the screen and typing it back in is the thing a
// client exists to avoid.
//
// On `BentoCard`, so it is every card at once rather than the ones somebody
// remembered.
{
  const openOn = (selector) =>
    evaluate(`
      (() => {
        const el = document.querySelector(${JSON.stringify(selector)});
        if (!el) return false;
        const r = el.getBoundingClientRect();
        el.dispatchEvent(new MouseEvent('contextmenu', {
          bubbles: true,
          cancelable: true,
          clientX: Math.round(r.left + Math.min(20, r.width / 2)),
          clientY: Math.round(r.top + Math.min(10, r.height / 2))
        }));
        return true;
      })()
    `);

  const labels = async () =>
    JSON.parse(
      await evaluate(
        `JSON.stringify([...document.querySelectorAll('.popup-menu .entry')].map((b) => b.innerText.trim()))`
      )
    );

  check(await openOn('.room-card .body'), 'right-clicking a card opens a menu');
  await shown('.popup-menu .entry');
  const entries = await labels();
  // Nothing is selected, so "Copy" is absent rather than greyed: unlike the
  // console's menu there are other entries here that do work, and a dead row
  // would only be in the way.
  check(
    entries.some((e) => isCopy(e, 'cards.copyMenu.copyLine')) &&
      entries.some((e) => isCopy(e, 'cards.copyMenu.copyCard')),
    'offering the line under the pointer and the whole card',
    JSON.stringify(entries)
  );
  check(
    !entries.some((e) => isCopy(e, 'cards.copyMenu.copy')),
    'and not offering a Copy that would copy nothing',
    JSON.stringify(entries)
  );
  check(
    entries.every((e) => e.length > 0),
    'every entry says what it does'
  );

  const before = await evaluate(`window.mudengine.pasteText()`);
  await evaluate(`
    (() => {
      const entry = [...document.querySelectorAll('.popup-menu .entry')]
        .find((b) => ${copyWhole('cards.copyMenu.copyCard')}.test(b.innerText.trim()));
      if (entry) entry.click();
      return !!entry;
    })()
  `);
  const after = await readUntil(
    () => evaluate(`window.mudengine.pasteText()`),
    (after) =>
      typeof after === 'string' && /Newhaven, Village Entrance/.test(after) && after !== before
  );
  check(
    typeof after === 'string' && /Newhaven, Village Entrance/.test(after) && after !== before,
    'and Copy card puts what the card says on the clipboard',
    JSON.stringify(String(after).slice(0, 80))
  );
  await waitFor(async () => (await focusPath()) === 'terminal');
  check(
    (await focusPath()) === 'terminal',
    'leaving the caret in the game, like every other menu',
    await focusPath()
  );
}
// ------------------------- assert: what the realm data does not have, written down
//
// The shipped world is a snapshot of one build of one server. A derivative adds
// rooms, an operator rewires a corridor, and a way through that nobody wrote
// down turns out to work — and the client cannot be told, only shown. So it
// watches: the character walks somewhere the data said was not there, and the
// fact is written down against that character.
//
// Everything it *refuses* to record is the point, and that is unit-tested
// against the tracker. What this proves is the wiring: a discovery made in main
// reaches a window, appears on the card, and is said out loud once.
{
  /*
   * Click, *then* read — on two calls, not one.
   *
   * Clicking a card face and reading `innerText` in the same expression reads
   * the face that was showing before the click: React has not re-rendered yet.
   * That made this assert against the Room face while its own failure message
   * printed the Found face, which is a diagnostic saying the opposite of the
   * check beside it.
   */
  const found = async () => {
    /*
     * Whether there was a face to click at all, because this is called for both
     * answers: before the room has a discovery behind it there is no Found
     * crumb, and *that* is the reading the first check is of. Where there is
     * one, the wait is on it going active — a face clicked and read in the same
     * turn is the face that was there before.
     */
    const clicked = await evaluate(`
      (() => {
        const crumb = document.querySelector('.room-card .crumb[data-tab="learned"]');
        if (!crumb) return false;
        crumb.click();
        return true;
      })()
    `);
    if (clicked) {
      await waitFor(async () =>
        evaluate(`
          document.querySelector('.room-card .crumb[data-tab="learned"]')?.dataset.active === 'true'
        `)
      );
    }
    return evaluate(`document.querySelector('.room-card')?.innerText ?? ''`);
  };

  /*
   * No Found face until this room has something found behind it: a face that
   * would say "nothing found here" on every room is a control that almost
   * never does anything, and the heading changing shape as the character
   * walks is what says a room has something the map is missing.
   */
  check(
    !(await evaluate(`!!document.querySelector('.room-card .crumb[data-tab="learned"]')`)),
    'the Room card offers no Found face while nothing has been found here'
  );

  /*
   * A command this client does not model as movement, which nonetheless moves
   * the character — and into a room the shipped realm has never heard of. Both
   * halves matter: the command is unguessable, and the room is unroutable.
   */
  /*
   * `climb cliff`, not `jump cliff`: `jump` **is** in the server's command
   * table, as `Jumpkick`, so typing it aims a kick at something called cliff
   * rather than going anywhere. A text exit is by definition a word the table
   * does not have — `Commands.cs` has no `Go` and no `Enter` either, because
   * those phrasings are room data. See `shared/commands.ts`.
   */
  const climbed = Buffer.concat(received).length;
  await evaluate(`(window.mudengine.input('${SESSION}', 'climb cliff\\r'), true)`);
  // The command out of the door before the room that answers it: a room block
  // arriving first is not the answer to a move, and the tracker says so.
  await sentSince(climbed, (sent) => sent.includes('climb cliff'));
  await hostSays(
    () =>
      liveSockets[0]?.write(
        Buffer.from(
          '\x1b[1;36mHidden Hollow\x1b[0m\r\n' +
            '    A cleft in the rock nobody mapped.\r\n' +
            '\x1b[0;32mObvious exits: \x1b[1;33msouth\x1b[0m\r\n' +
            '\x1b[1;32m[HP=98/MA=50]:\x1b[0m ',
          'latin1'
        )
      ),
    /Hidden Hollow/,
    { prompt: true }
  );

  /*
   * Walk back *before* reading the card, which is not merely tidying up.
   *
   * The card lists what was found **from the room the character is standing
   * in** — a client that made somebody scroll a hundred observations to find
   * the two about this room would have buried the two. Hidden Hollow is by
   * construction a room the realm data has never heard of, so while standing in
   * it there is no room id to file anything against and the card correctly says
   * "Nothing found here. 1 more found elsewhere."
   *
   * The discovery is about the *edge*: it leads from Newhaven, Village
   * Entrance, and that is where it is listed.
   */
  await hostSays(
    () =>
      liveSockets[0]?.write(
        Buffer.from(
          '\x1b[1;36mNewhaven, Village Entrance\x1b[0m\r\n' +
            '    A dusty path leads away from the gates.\r\n' +
            '\x1b[0;35mAlso here: Nathaniel.\x1b[0m\r\n' +
            '\x1b[0;32mObvious exits: \x1b[1;33mnorth\x1b[0;32m, \x1b[1;33msouth\x1b[0m\r\n' +
            '\x1b[1;32m[HP=98/MA=50]:\x1b[0m ',
          'latin1'
        )
      ),
    /A dusty path leads away/,
    { prompt: true }
  );

  const learned = (await readUntil(found, (learned) => /climb cliff/.test(learned))).replace(
    /\s+/g,
    ' '
  );
  check(/climb cliff/.test(learned), 'the way in is written down verbatim', learned.slice(0, 200));
  check(/Hidden Hollow/.test(learned), 'beside where it led', learned.slice(0, 200));
  // A word as well as a hue: a missing edge and a missing room are different
  // facts, and only the second is unroutable.
  check(
    copyRx('cards.room.found.newRoomChip').test(learned),
    'and says which kind of gap it is',
    learned.slice(0, 200)
  );

  // And put the card back on its first face, for the same reason.
  await evaluate(`
    (() => {
      const crumb = document.querySelector('.room-card .crumb[data-tab="room"]');
      if (crumb) crumb.click();
      return true;
    })()
  `);
  await waitFor(async () =>
    evaluate(`
      document.querySelector('.room-card .crumb[data-tab="room"]')?.dataset.active === 'true'
    `)
  );
}

await ensureDiagnostics();

// The HUD must not depend on the diagnostics rail. It was originally rendered
// only inside it, so it never appeared unless you already knew to open a panel
// named after something else.
await evaluate(
  `(window.dispatchEvent(new KeyboardEvent('keydown', { key: 'd', ctrlKey: true, shiftKey: true, bubbles: true })), true)`
);
await waitFor(async () => !(await evaluate(`!!document.querySelector('.link-card')`)));
check(
  !(await evaluate(`!!document.querySelector('.link-card')`)),
  'the diagnostics cards close with the rail toggle'
);
check(
  await evaluate(`!!document.querySelector('.vitals-card')`),
  'the HUD stays visible with diagnostics closed'
);
// Restore for the checks below.
await evaluate(
  `(window.dispatchEvent(new KeyboardEvent('keydown', { key: 'd', ctrlKey: true, shiftKey: true, bubbles: true })), true)`
);
await shown('.link-card');

// Removing the dropdown must not remove the information: the session card is
// where the encoding in force is reported now.
const session = (
  await evaluate(`document.querySelector('.session-card')?.innerText ?? ''`)
).replace(/\s+/g, ' ');
check(/cp437/.test(session), 'session card reports the encoding in force', session);

// The Stream card is the window onto framing; without it a broken tokenizer is
// invisible until phase 3's parser starts producing nonsense.
const streamCard = (
  await evaluate(`document.querySelector('.stream-card')?.innerText ?? ''`)
).replace(/\s+/g, ' ');
check(
  /HP=98\/MA=50/.test(streamCard),
  'stream card shows the framed stream, newest last',
  streamCard.slice(-120)
);

/*
 * And the *live* feed, distinctly from the catch-up. Everything asserted above
 * was framed before the rail was opened, so it can be satisfied by the
 * `getLines` re-ask alone — which means a window whose `Send.diagnostics`
 * never reached main would show history and then silently freeze, and every
 * check above would still pass. A line the fixture sends only *after* the rail
 * is open can arrive by exactly one path: main marking this window interested
 * and routing `Push.line` to it.
 */
clientSocket.write(Buffer.from('\x1b[0;37mstream-live-marker\x1b[0m\r\n', 'latin1'));
await waitFor(async () =>
  /stream-live-marker/.test(
    await evaluate(`document.querySelector('.stream-card')?.innerText ?? ''`)
  )
);
check(
  /stream-live-marker/.test(
    await evaluate(`document.querySelector('.stream-card')?.innerText ?? ''`)
  ),
  'a line framed after the rail opened reaches the stream card by push'
);
check(
  /TERMINAL-TYPE/.test(options) && /NAWS/.test(options),
  'TERMINAL-TYPE and NAWS enabled locally',
  options
);

const resolvedDensity = await evaluate(`document.documentElement.dataset.density`);
const viewport = await evaluate(
  `window.innerWidth + 'x' + window.innerHeight + ' dpr' + window.devicePixelRatio`
);
check(
  resolvedDensity === 'comfortable' || resolvedDensity === 'compact',
  'density resolved from the real window size',
  `${resolvedDensity} @ ${viewport}`
);
log('     viewport', viewport, '-> density', resolvedDensity);

/*
 * The negotiation log lives behind the Link card's second tab now. Traffic used
 * to be a card of its own saying the same thing at greater length; it is the
 * working for what Link states, and a live negotiation log is something almost
 * nobody needs to look at, so it should not cost a cell in the rail.
 */
const tabbed = await evaluate(`
  (() => {
    const tab = document.querySelector('.link-card .crumb[data-tab="traffic"]');
    if (tab) tab.click();
    return !!tab;
  })()
`);
check(tabbed, 'the Link card carries its negotiation log on a tab');
// The log arriving is the control: "no Traffic card" is true of a window that
// has not finished switching faces, too.
await waitFor(async () => evaluate(`!!document.querySelector('.telnet-log')`));
check(
  !(await evaluate(`!!document.querySelector('.traffic-card')`)),
  'and Traffic no longer costs a card of its own'
);

const telnetLog = await evaluate(`document.querySelector('.telnet-log')?.innerText ?? ''`);
check(/\bGA\b/.test(telnetLog), 'GA prompt marker observed in the Telnet log');

// The Room card's working is one tooltip, not a face: the `How` face was
// removed once the room resolved reliably, and a face nobody opens costs a pill
// on every room. What survives is the badge saying how the room was resolved.
check(
  !(await evaluate(`!!document.querySelector('.room-card .crumb[data-tab="how"]')`)),
  'the Room card no longer offers a How face'
);
const why = await evaluate(
  `document.querySelector('.room-card header .chip')?.getAttribute('title') ?? ''`
);
check(
  typeof why === 'string' &&
    copyShape(
      'cards.room.badge.resolvedByTooltip',
      '(coordinates|movement|unique-name|exit-signature)'
    ).test(why),
  'and its badge still says which evidence answered',
  why
);

// ------------------------------------- assert: copy and paste out of the console
//
// The console is the one surface in this client somebody reads *while* it is
// being written to, so a selection has to survive the writing. It does that by
// being the same thing as a backscroll -- the pin the jump-to-latest button
// already reports on -- rather than a second kind of stillness that would have
// to be kept in step with it.
//
// Driven through the real clipboard, in main, because that is the part a unit
// test cannot reach: `clipboardIntent` decides what a chord means and is tested
// on its own, and everything after the decision is IPC.
{
  const LAYER = '.terminal-layer[data-shown="true"]';

  const menuEntries = async () =>
    JSON.parse(
      await evaluate(`
        JSON.stringify([...document.querySelectorAll('.popup-menu .entry')]
          .map((b) => ({ label: b.innerText.trim(), disabled: b.disabled })))
      `)
    );

  // A synthetic event, dispatched where a right-click would land: what is under
  // test is the menu, and CDP's own button-2 press would additionally exercise
  // Chromium's context-menu synthesis, which is not ours to prove.
  const rightClick = () =>
    evaluate(`
      (() => {
        const cell = document.querySelector('${LAYER} .terminal-cell');
        if (!cell) return false;
        const r = cell.getBoundingClientRect();
        cell.dispatchEvent(new MouseEvent('contextmenu', {
          bubbles: true,
          cancelable: true,
          clientX: Math.round(r.left + r.width / 2),
          clientY: Math.round(r.top + r.height / 2)
        }));
        return true;
      })()
    `);

  // A real key, so this also proves the menu keeps its own Escape: `useHotkeys`
  // listens in capture and stops propagation, and a menu that did not claim the
  // key would be dismissed by whatever the window does with it instead -- or
  // not at all.
  const dismissMenu = async () => {
    for (const type of ['rawKeyDown', 'keyUp']) {
      await cdp('Input.dispatchKeyEvent', {
        type,
        key: 'Escape',
        code: 'Escape',
        windowsVirtualKeyCode: 27
      });
    }
  };

  // By the dictionary key of its label, matched whole.
  const clickEntry = (key) =>
    evaluate(`
      (() => {
        const entry = [...document.querySelectorAll('.popup-menu .entry')]
          .find((b) => ${copyWhole(key)}.test(b.innerText.trim()));
        if (!entry || entry.disabled) return false;
        entry.click();
        return true;
      })()
    `);

  // Start from the live edge, so the pin this section is about is proven to
  // have been taken rather than found already off.
  await evaluate(`(document.querySelector('.jump-latest')?.click(), true)`);
  await waitFor(async () => !(await evaluate(`!!document.querySelector('.jump-latest')`)));
  check(
    !(await evaluate(`!!document.querySelector('.jump-latest')`)),
    'the console is following the game before anything is selected'
  );

  check(await rightClick(), 'right-clicking the console opens a menu');
  const cold = await readUntil(
    () => menuEntries(),
    (cold) =>
      cold.length >= 2 &&
      isCopy(cold[0]?.label, 'terminal.contextMenu.copy') &&
      isCopy(cold[1]?.label, 'terminal.contextMenu.paste')
  );
  // Copy and Paste lead; the recent walks and loops (todo 28) follow them.
  check(
    cold.length >= 2 &&
      isCopy(cold[0]?.label, 'terminal.contextMenu.copy') &&
      isCopy(cold[1]?.label, 'terminal.contextMenu.paste'),
    'offering Copy and Paste',
    JSON.stringify(cold)
  );
  // Greyed rather than absent: a menu whose entries come and go is one nobody
  // can learn the shape of, and this answers "why did nothing happen" first.
  check(cold[0]?.disabled === true, 'with Copy greyed out while nothing is selected');
  check(cold[1]?.disabled === false, 'and Paste offered regardless');

  await dismissMenu();
  await waitFor(async () => !(await evaluate(`!!document.querySelector('.popup-menu')`)));
  check(!(await evaluate(`!!document.querySelector('.popup-menu')`)), 'Escape closes it');
  await waitFor(async () => (await focusPath()) === 'terminal');
  await waitFor(async () => (await focusPath()) === 'terminal');
  check((await focusPath()) === 'terminal', 'and hands the keyboard back to the game');

  /*
   * A real drag across the grid. The press is what starts the hold -- xterm
   * does not announce a selection until the mouse comes up, and a gesture that
   * scrolled away under the hand would never finish.
   */
  const dragged = await evaluate(`
    (() => {
      const screenEl = document.querySelector('${LAYER} .xterm-screen');
      if (!screenEl) return 'no screen element';
      const r = screenEl.getBoundingClientRect();
      if (r.width < 10 || r.height < 10) return 'screen has no size: ' + JSON.stringify(r);
      const send = (target, type, x, y, buttons) =>
        target.dispatchEvent(new MouseEvent(type, {
          bubbles: true, cancelable: true, view: window, detail: 1, button: 0, buttons,
          clientX: Math.round(x), clientY: Math.round(y)
        }));
      /*
       * A press, several moves and a release. One move is not a drag as far as
       * xterm's selection service is concerned: it extends the selection on
       * each mousemove, and a single jump to the far corner has been seen to
       * land outside the rows it has cells for.
       */
      const x0 = r.left + 4;
      const y0 = r.top + 4;
      const x1 = r.left + Math.min(r.width - 8, 240);
      const y1 = r.top + Math.min(r.height - 8, 80);
      send(screenEl, 'mousedown', x0, y0, 1);
      for (let step = 1; step <= 6; step += 1) {
        send(document, 'mousemove', x0 + ((x1 - x0) * step) / 6, y0 + ((y1 - y0) * step) / 6, 1);
      }
      send(document, 'mouseup', x1, y1, 0);
      return 'dragged';
    })()
  `);
  // The selection the gesture made, which the menu below is read against.
  await waitFor(async () =>
    evaluate(
      `((window.__mudengineSelection ?? (window.getSelection()?.toString() ?? '')).length > 0)`
    )
  );
  const grabbed = await evaluate(
    `(window.__mudengineSelection ?? (window.getSelection()?.toString() ?? '')).slice(0, 60)`
  );

  await rightClick();
  await shown('.popup-menu .entry');
  const hot = await menuEntries();
  const selected = hot[0]?.disabled === false;
  check(
    selected,
    'dragging across the console selects text, and Copy lights up',
    `${dragged}; selection ${JSON.stringify(grabbed)}; menu ` + JSON.stringify(hot)
  );
  await dismissMenu();
  await gone('.popup-menu');

  /*
   * The point of the hold, proved before anything lets go of it: the game goes
   * on talking and the reader keeps what they were reading.
   */
  liveSockets[0]?.write(
    Buffer.from('\r\nthe realm keeps talking while you read\r\n'.repeat(6), 'latin1')
  );
  await waitFor(async () => await evaluate(`!!document.querySelector('.jump-latest')`));
  check(
    await evaluate(`!!document.querySelector('.jump-latest')`),
    'a selection holds the console still, exactly as backscrolling does'
  );

  /*
   * And copying is the *end* of the gesture. It used to leave the selection in
   * place, which left the console frozen where the reader had stopped it —
   * somebody who had just taken a copy went on playing into a view that had
   * quietly stopped following the game.
   */
  await rightClick();
  // The menu being up is the effect; `clickEntry` is an action and must not be
  // a probe, or the row is pressed twice. Spelled out rather than through
  // `shown()`, which a `const shown` in this block shadows.
  await waitFor(async () => evaluate(`!!document.querySelector('.popup-menu')`));
  check(await clickEntry('terminal.contextMenu.copy'), 'Copy is clickable');
  const copied = await readUntil(
    () => evaluate(`window.mudengine.pasteText()`),
    (copied) => typeof copied === 'string' && copied.trim().length > 0
  );
  check(
    typeof copied === 'string' && copied.trim().length > 0,
    'and what was selected reached the system clipboard',
    JSON.stringify(String(copied).slice(0, 40))
  );
  check(
    !(await evaluate(`!!document.querySelector('.jump-latest')`)),
    'copying releases the hold and returns to the live edge'
  );
  await rightClick();
  const released = await readUntil(
    () => menuEntries(),
    (released) => released[0]?.disabled === true
  );
  check(
    released[0]?.disabled === true,
    'and drops the selection that was holding it -- otherwise it would freeze again on the next line',
    JSON.stringify(released)
  );
  await dismissMenu();
  await gone('.popup-menu');

  /*
   * Paste, down the path a keystroke takes. Nothing here reaches the socket on
   * its own: `Terminal.paste` raises the run as ordinary input, so it arrives
   * at the server having passed everything a typed command passes.
   */
  const pasted = `smoke-paste-${Date.now()}`;
  await evaluate(`window.mudengine.copyText(${JSON.stringify(pasted)})`);
  const beforePaste = Buffer.concat(received).length;
  await rightClick();
  await waitFor(async () => evaluate(`!!document.querySelector('.popup-menu')`));
  check(await clickEntry('terminal.contextMenu.paste'), 'Paste is clickable');
  await waitFor(async () => (await focusPath()) === 'terminal');
  check((await focusPath()) === 'terminal', 'leaving the caret in the game afterwards');
  /*
   * At the statline a pasted run joins the line the console keeps until Enter
   * (`terminal.lineOnEnter`), so the Enter is the player's and the line
   * arrives whole behind it.
   */
  await cdp('Input.dispatchKeyEvent', {
    type: 'rawKeyDown',
    key: 'Enter',
    code: 'Enter',
    windowsVirtualKeyCode: 13
  });
  await cdp('Input.dispatchKeyEvent', {
    type: 'keyUp',
    key: 'Enter',
    code: 'Enter',
    windowsVirtualKeyCode: 13
  });
  const pastedLine = await sentSince(beforePaste, (sent) => sent.includes(`${pasted}\r`));
  check(
    pastedLine.includes(`${pasted}\r`),
    'and the clipboard reaches the server as a line at Enter',
    JSON.stringify(pastedLine.slice(0, 60))
  );
}

// ------------------------------------------------------ assert: server side

const beforeLook = Buffer.concat(received).length;
await evaluate(`(window.mudengine.input('${SESSION}', 'look\\r'), true)`);
await sentSince(beforeLook, (sent) => sent.includes('look\r\n'));

const inbound = Buffer.concat(received);
check(
  inbound.includes(Buffer.from('look\r\n', 'latin1')),
  'command reached the server as CR LF',
  JSON.stringify(inbound.toString('latin1').slice(-40))
);
check(inbound.includes(Buffer.from('ANSI', 'latin1')), 'TERMINAL-TYPE answered with ANSI');

const nawsAt = inbound.indexOf(Buffer.from([IAC, SB, OPT_NAWS]));
check(nawsAt !== -1, 'NAWS window size reported');
if (nawsAt !== -1) {
  const cols = (inbound[nawsAt + 3] << 8) | inbound[nawsAt + 4];
  const rows = (inbound[nawsAt + 5] << 8) | inbound[nawsAt + 6];
  check(cols > 0 && rows > 0, 'NAWS carries a plausible geometry', `${cols}x${rows}`);
}

await capture('smoke-screenshot.png', 'workspace');

// ---------------------------------------------------- assert: command palette

// A real input event rather than a synthetic one, so this exercises the same
// capture-phase path a keystroke takes while the terminal holds focus.
await cdp('Input.dispatchKeyEvent', {
  type: 'keyDown',
  modifiers: 2,
  key: 'k',
  code: 'KeyK',
  windowsVirtualKeyCode: 75
});
await cdp('Input.dispatchKeyEvent', {
  type: 'keyUp',
  modifiers: 2,
  key: 'k',
  code: 'KeyK',
  windowsVirtualKeyCode: 75
});
const paletteOpen = await readUntil(
  () => evaluate(`!!document.querySelector('.palette')`),
  (paletteOpen) => paletteOpen
);
check(paletteOpen, 'command palette opens on Ctrl+K');
if (paletteOpen) {
  const items = await evaluate(`document.querySelectorAll('.palette li').length`);
  check(items >= 4, 'palette lists its commands', `${items} items`);
  const iconless = await evaluate(`
    JSON.stringify([...document.querySelectorAll('.palette li[role=option]')]
      .filter((row) => !row.querySelector('svg.icon'))
      .map((row) => row.innerText.trim())
      .slice(0, 5))
  `);
  check(iconless === '[]', 'every command in the palette carries an icon', iconless);
  await capture('smoke-palette.png', 'palette');
}

// --------------------------------------------------- assert: the Game Map card
//
// The game view's map on a card, for the classic view (Ray, 2026-12-09): the
// same canvas, drawn at the card's size, with its zoom and none of the game
// view's other pieces. Put away by default, so it is brought out of the
// palette and put back after.
{
  // The palette checks above leave it open, and the game view's below type into it.
  const paletteWasOpen = await evaluate(`!!document.querySelector('.palette input')`);
  if (!paletteWasOpen)
    await evaluate(`(document.querySelector('.status-rail .kbd-hint').click(), true)`);
  await paletteReady();
  await evaluate(`
    (() => {
      const el = document.querySelector('.palette input');
      if (!el) return false;
      const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set;
      set.call(el, ${JSON.stringify(copy('cards.gameMap.title'))});
      el.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()
  `);
  await waitFor(async () =>
    evaluate(`document.querySelector('.palette li[data-command="card:gameMap"]') !== null`)
  );
  await evaluate(`document.querySelector('.palette li[data-command="card:gameMap"]')?.click()`);
  await gone('.palette');
  const mapBox = () =>
    evaluate(`(() => {
      const card = document.querySelector('.game-map-card');
      const frame = card?.querySelector('.game-map-frame');
      const canvas = frame?.querySelector('.gv-world');
      return JSON.stringify({
        card: !!card,
        frame: frame ? frame.clientWidth + 'x' + frame.clientHeight : null,
        canvas: canvas ? canvas.clientWidth + 'x' + canvas.clientHeight : null,
        backing: canvas ? canvas.width : 0,
        zoom: !!card?.querySelector('.gv-zoom'),
        others: !!card?.querySelector('.gv-player, .gv-commands, .gv-legend, .gv-autos, .gv-talk-feed')
      });
    })()`);
  const drawn = JSON.parse(
    await readUntil(mapBox, (box) => {
      const read = JSON.parse(box);
      return read.canvas !== null && read.canvas === read.frame && read.backing > 0;
    })
  );
  check(
    drawn.card && drawn.canvas !== null && drawn.canvas === drawn.frame && drawn.backing > 0,
    'the palette brings out the Game Map card, its map drawn at the card’s size',
    JSON.stringify(drawn)
  );
  check(
    drawn.zoom && !drawn.others,
    'with the map’s zoom and none of the game view’s other pieces',
    JSON.stringify(drawn)
  );
  await evaluate(`
    (() => {
      const card = document.querySelector('.game-map-card');
      if (card) card.scrollIntoView({ block: 'center' });
      return !!card;
    })()
  `);
  await painted();
  await capture('smoke-game-map-card.png', 'the Game Map card in the classic view');
  // Put back, so no check after this one meets a card it has not heard of.
  await evaluate(`document.querySelector('.game-map-card [data-action="close"]')?.click() ?? null`);
  await waitFor(async () => !(await evaluate(`!!document.querySelector('.game-map-card')`)));
  check(
    !(await evaluate(`!!document.querySelector('.game-map-card')`)),
    'and the card goes back where it was found'
  );
  if (paletteWasOpen) {
    await evaluate(`(document.querySelector('.status-rail .kbd-hint').click(), true)`);
    await paletteReady();
  }
}

// ------------------------------------------------------- assert: the game view
//
// One interface or the other, switched from the palette and nowhere else
// (todo 140, user 2026-10-14). The chords keep working over it: Ctrl+L opens
// the Loops modal, Ctrl+K the palette that switches back. The console is
// never remounted, and its thumbnail keeps the docked size over NAWS.
{
  const key = async (key, code, vk, modifiers = 0) => {
    for (const type of ['rawKeyDown', 'keyUp'])
      await cdp('Input.dispatchKeyEvent', {
        type,
        key,
        code,
        windowsVirtualKeyCode: vk,
        modifiers
      });
  };
  const pick = async (label) => {
    await paletteReady();
    await evaluate(`
      (() => {
        const el = document.querySelector('.palette input');
        const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set;
        set.call(el, ${JSON.stringify(label)});
        el.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
      })()
    `);
    await waitFor(
      async () =>
        (await evaluate(
          `document.querySelector('.palette li[data-active="true"]')?.dataset.command ?? ''`
        )) === 'game-view'
    );
    await key('Enter', 'Enter', 13);
  };
  const view = () => evaluate(`document.querySelector('.app')?.dataset.view ?? 'classic'`);
  const consoleCols = () =>
    evaluate(
      `Number(document.querySelector('.terminal-layer[data-shown="true"] .xterm')?.dataset.cols ?? 0)`
    );
  const mounted = await evaluate(
    `document.querySelector('.terminal-layer[data-shown="true"] .xterm-screen') !== null`
  );
  await evaluate(
    `(window.__gameViewScreen = document.querySelector('.terminal-layer[data-shown="true"] .xterm-screen'), true)`
  );

  await pick(copy('palette.view.gameViewLabel'));
  check((await readUntil(view, (v) => v === 'game')) === 'game', 'the palette shows the game view');
  // The tutorial opens the first time the view comes up in a window, and holds the caret.
  check(
    await readUntil(
      () => evaluate(`document.activeElement?.closest('.gvt-dialog') !== null`),
      (on) => on
    ),
    'the tutorial opens by itself, holding the caret'
  );
  await key('Escape', 'Escape', 27);
  check(
    await readUntil(
      () => evaluate(`document.querySelector('.gvt-dialog') === null`),
      (gone) => gone
    ),
    'and Esc closes it'
  );
  check(
    await readUntil(
      () => evaluate(`document.activeElement?.classList.contains('gv-root') === true`),
      (on) => on
    ),
    'and its command layer takes the caret'
  );
  check(
    mounted &&
      (await evaluate(
        `window.__gameViewScreen === document.querySelector('.terminal-layer[data-shown="true"] .xterm-screen')`
      )),
    'the console is the same element, not remounted'
  );
  check(
    await evaluate(`getComputedStyle(document.querySelector('.status-rail')).display === 'none'`),
    'the classic chrome is not drawn beside it'
  );
  check(
    (await readUntil(consoleCols, (cols) => cols >= 80)) >= 80,
    'the shut console still reports at least 80 columns',
    String(await consoleCols())
  );
  await capture('smoke-game-view.png', 'game view');

  await key('l', 'KeyL', 76, 2);
  const loops = () => evaluate(`!!document.querySelector('.loops-modal')`);
  check(await readUntil(loops, (open) => open), 'Ctrl+L opens the Loops modal over the game view');
  await key('Escape', 'Escape', 27);
  await readUntil(loops, (open) => !open);
  check(!(await loops()), 'and Escape puts it away');

  await key('k', 'KeyK', 75, 2);
  await pick(copy('palette.view.classicViewLabel'));
  check(
    (await readUntil(view, (v) => v === 'classic')) === 'classic',
    'the palette switches back to the classic view'
  );
  check(
    await evaluate(`getComputedStyle(document.querySelector('.status-rail')).display !== 'none'`),
    'with its chrome drawn again'
  );

  // The button at the upper right of either view is the same switch (todo 04): `clickOn`.
  // The two switches' boxes, as whole pixels: one box means no pointer move after a press.
  const switchBox = async (selector) => {
    const b = await boxOf(selector);
    return b === null ? null : [b.left, b.top, b.width, b.height].map(Math.round).join(',');
  };
  const classicSwitchBox = await switchBox('.card-rail-head [data-action="switch-view"]');
  check(
    await clickOn('.card-rail-head [data-action="switch-view"]'),
    'the card rail head has the view switch'
  );
  check(
    (await readUntil(view, (v) => v === 'game')) === 'game',
    'and pressing it shows the game view'
  );
  check(
    await readUntil(
      () => evaluate(`document.activeElement?.classList.contains('gv-root') === true`),
      (on) => on
    ),
    'with the caret on its command layer'
  );
  check(
    await evaluate(
      `window.__gameViewScreen === document.querySelector('.terminal-layer[data-shown="true"] .xterm-screen')`
    ),
    'and the console still the same element'
  );

  // `i` is the pack and `c` the character panel; Enter, not `i`, opens the
  // console (todo 20261018-2032-01). The pack is seen first, so the console
  // opening after Enter is Enter's doing.
  const panel = () => evaluate(`document.querySelector('.gv-root')?.dataset.panel ?? ''`);
  const consoleState = () => evaluate(`document.querySelector('.app')?.dataset.console ?? ''`);
  await key('i', 'KeyI', 73);
  check(
    (await readUntil(panel, (p) => p === 'pack')) === 'pack' &&
      (await evaluate(`!!document.querySelector('.gv-pack')`)),
    '`i` opens the pack in the game view'
  );
  check((await consoleState()) === 'shut', 'and leaves the console shut');
  // The picture index is its own chunk, loaded on the first panel: shoot once it is drawn.
  await readUntil(
    () =>
      evaluate(
        `(() => { const all = [...document.querySelectorAll('.gv-pack img')]; return all.length > 0 && all.every((img) => img.complete); })()`
      ),
    (drawn) => drawn
  );
  await capture('smoke-game-pack.png', 'game view pack');
  await key('c', 'KeyC', 67);
  check(
    (await readUntil(panel, (p) => p === 'character')) === 'character' &&
      (await evaluate(`document.querySelectorAll('.gv-character .gv-slot').length >= 19`)),
    '`c` swaps it for the character panel, with a square per worn slot'
  );
  await capture('smoke-game-character.png', 'game view character panel');
  await key('Escape', 'Escape', 27);
  check((await readUntil(panel, (p) => p === '')) === '', 'Escape closes the panel');
  await key('Enter', 'Enter', 13);
  check((await readUntil(consoleState, (s) => s === 'open')) === 'open', 'Enter opens the console');
  // Esc shuts only a console holding the caret, which lands a frame or more after `open` under load.
  await waitFor(async () => evaluate(`!!document.activeElement?.closest('.terminal-cell')`));
  await key('Escape', 'Escape', 27);
  check(
    (await readUntil(consoleState, (s) => s === 'shut')) === 'shut',
    'and Escape shuts it again'
  );

  /*
   * The HUD's pieces and the console move (user, 2026-12-08): a piece is
   * dragged by any part that is not a control, comes back on a double click,
   * and one let go past the window's edge opens in a window of its own. The
   * console moves within the window and never leaves it.
   */
  const gameMouse = (type, x, y, buttons) =>
    cdp('Input.dispatchMouseEvent', {
      type,
      x,
      y,
      button: 'left',
      buttons,
      clickCount: 1,
      pointerType: 'mouse'
    });
  const dragBy = async (from, dx, dy) => {
    await gameMouse('mousePressed', from.x, from.y, 1);
    await gameMouse('mouseMoved', from.x + dx / 2, from.y + dy / 2, 1);
    await gameMouse('mouseMoved', from.x + dx, from.y + dy, 1);
    await gameMouse('mouseReleased', from.x + dx, from.y + dy, 0);
  };
  const middleOf = (selector) =>
    evaluate(`(() => {
      const box = document.querySelector(${JSON.stringify(selector)})?.getBoundingClientRect();
      return box ? { x: box.x + box.width / 2, y: box.y + box.height / 2, edge: window.innerWidth } : null;
    })()`);
  const hudPlace = (piece) =>
    evaluate(
      `JSON.parse(localStorage.getItem('mudengine.gameView.hud') ?? '{}')[${JSON.stringify(piece)}] ?? null`
    );
  const legendAt = await middleOf('.gv-legend span');
  if (legendAt !== null) await dragBy(legendAt, 120, 80);
  const legendMoved = await readUntil(
    () => hudPlace('legend'),
    (place) => place !== null
  );
  const legendNow = await middleOf('.gv-legend span');
  check(
    legendAt !== null &&
      legendMoved?.shift.dx === 120 &&
      legendMoved?.shift.dy === 80 &&
      Math.abs(legendNow.x - legendAt.x - 120) < 2 &&
      Math.abs(legendNow.y - legendAt.y - 80) < 2,
    'a piece of the HUD dragged by its glass moves with the pointer and keeps its place',
    JSON.stringify({ legendAt, legendNow, legendMoved })
  );
  await evaluate(
    `document.querySelector('.gv-legend span')?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`
  );
  check(
    (await readUntil(
      () => hudPlace('legend'),
      (place) => place === null
    )) === null,
    'and a double click puts it back in its place'
  );

  await key('i', 'KeyI', 73);
  await readUntil(panel, (p) => p === 'pack');
  const packAt = await middleOf('.gv-pack h3');
  if (packAt !== null) await dragBy(packAt, packAt.edge + 60 - packAt.x, 0);
  const inPackWindow = (body) =>
    evaluate(`(() => {
      const win = window.open('', ${JSON.stringify(gamePieceWindowName('pack'))});
      const pack = win?.document.querySelector('.game-piece-window .gv-piece-alone .gv-pack') ?? null;
      return (${body})(win, pack);
    })()`);
  await waitFor(() => inPackWindow(`(win, pack) => pack !== null`));
  check(
    packAt !== null &&
      (await inPackWindow(`(win, pack) => pack !== null && win !== window`)) &&
      !(await evaluate(`!!document.querySelector('.gv-pack')`)) &&
      (await hudPlace('pack'))?.outside !== null,
    'the pack let go past the edge of the window opens in a window of its own'
  );
  await inPackWindow(`(win) => win?.close()`);
  check(
    (await readUntil(panel, (p) => p === '')) === '' &&
      (await readUntil(
        () => hudPlace('pack'),
        (place) => place === null
      )) === null,
    'and closing that window closes the pack and brings it back into the view'
  );

  const consoleLeftTop = () =>
    evaluate(`(() => {
      const box = document.querySelector('.terminal-stack')?.getBoundingClientRect();
      return box ? { x: Math.round(box.x), y: Math.round(box.y) } : null;
    })()`);
  const thumbWas = await consoleLeftTop();
  const gripAt = await middleOf('.gv-console-grip');
  if (gripAt !== null) await dragBy(gripAt, -300, -200);
  const thumbMoved = await readUntil(consoleLeftTop, (box) => box?.x !== thumbWas?.x);
  check(
    thumbWas !== null &&
      thumbMoved !== null &&
      thumbMoved.x === thumbWas.x - 300 &&
      thumbMoved.y === thumbWas.y - 200 &&
      (await consoleState()) === 'shut',
    'the shut console dragged by its thumbnail moves and stays shut',
    JSON.stringify({ thumbWas, thumbMoved })
  );
  const gripMoved = await middleOf('.gv-console-grip');
  if (gripMoved !== null) await dragBy(gripMoved, 300, 200);
  check(
    (await readUntil(consoleLeftTop, (box) => box?.x === thumbWas?.x))?.y === thumbWas?.y,
    'and dragged back, it stands where it did'
  );

  const gameSwitchBox = await switchBox('.gv-switches [data-action="switch-view"]');
  check(
    classicSwitchBox !== null && gameSwitchBox === classicSwitchBox,
    `the view switch has one box in both views (classic ${classicSwitchBox}, game ${gameSwitchBox})`
  );

  /*
   * The game view in a window of its own beside the classic view (user,
   * 2026-12-08), so the two stand side by side or on two monitors. The window
   * is a blank one the client draws into, so the map is checked in that
   * window's document: drawn at that window's size, with the client window
   * gone back to the classic view.
   */
  const stored = () => evaluate(`localStorage.getItem('mudengine.view')`);
  check(
    await clickOn('.gv-switches [data-action="window"]'),
    'the player bar has a button that sends the game view to a window of its own'
  );
  check(
    (await readUntil(stored, (v) => v === 'window')) === 'window' &&
      (await readUntil(view, (v) => v === 'classic')) === 'classic',
    'and pressing it leaves the classic view in the client window'
  );
  // By name: asking for a window that is open hands back that window.
  const inGameWindow = (body) =>
    evaluate(`(() => {
      const win = window.open('', ${JSON.stringify(GAME_WINDOW_NAME)});
      const canvas = win?.document.querySelector('.game-window .gv-root .gv-world') ?? null;
      return (${body})(win, canvas);
    })()`);
  await waitFor(() => inGameWindow(`(win, canvas) => canvas !== null && canvas.clientWidth > 0`));
  check(
    await inGameWindow(
      `(win, canvas) =>
        canvas !== null &&
        win !== window &&
        canvas.clientWidth === win.innerWidth &&
        canvas.width > 0 &&
        !win.document.querySelector('.gv-console-bar') &&
        !document.querySelector('.gv-root')`
    ),
    'the map is drawn in that window at its size, with no console bar, and not in the client window'
  );
  await inGameWindow(
    `(win) => win?.document.querySelector('.gv-switches [data-action="window"]')?.click()`
  );
  check(
    (await readUntil(view, (v) => v === 'game')) === 'game',
    'the same button brings the game view back into the client window'
  );
  check(
    await clickOn('.gv-switches [data-action="switch-view"]'),
    'the player bar has the view switch'
  );
  check(
    (await readUntil(view, (v) => v === 'classic')) === 'classic',
    'and pressing it shows the classic view'
  );
  // As this run found the window: the palette open, for the checks after this.
  await key('k', 'KeyK', 75, 2);
  await paletteReady();
}

// ------------------------------------------------------------------ screenshot

async function capture(file, label) {
  const shot = await cdp('Page.captureScreenshot', { format: 'png' });
  if (!shot.result?.data) return fail(`screenshot capture failed (${label})`);
  const out = path.resolve('out', file);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, Buffer.from(shot.result.data, 'base64'));
  pass(`${label} screenshot -> ${path.relative(process.cwd(), out)}`);
}

// ------------------------------------------------------- assert: session log

// The log is what you reach for after the backscroll is gone, so it has to be
// greppable: ANSI stripped, one session per file. The capture sits beside it
// now that `logging.capture` defaults on — one of each per connection, and a
// third file of either kind would mean a reconnect leaked into this session.
const allFiles = fs.existsSync(LOG_DIR) ? fs.readdirSync(LOG_DIR) : [];
const logFiles = allFiles.filter(
  (name) => name.endsWith('.log') && !name.endsWith('.activity.log')
);
const activityFiles = allFiles.filter((name) => name.endsWith('.activity.log'));
const captureFiles = allFiles.filter((name) => name.endsWith('.mudcap.jsonl'));
check(logFiles.length === 1, 'one log file per connection', JSON.stringify(allFiles));
check(captureFiles.length === 1, 'one capture file per connection', JSON.stringify(allFiles));
check(
  activityFiles.length <= 1,
  'at most one activity file per connection',
  JSON.stringify(allFiles)
);
if (logFiles[0]) {
  const body = fs.readFileSync(path.join(LOG_DIR, logFiles[0]), 'utf8');
  check(/Obvious exits: north, south/.test(body), 'the session log captured server output');
  /*
   * The client asked `rm` on its own behalf and the console was spared the
   * answer -- but the log is a record of what happened, not of what was
   * painted, and the answer happened. The backscroll is what the console was
   * fed, so it is the one place the withheld line must be absent from.
   */
  /*
   * The Room card's action asks through the arbiter in the realm's own word
   * (`Invoke.locate`, todo 811) — `rm` here, the realm stating none — so the
   * fake host must receive a second `rm`, and the console must be spared its
   * answer exactly as before.
   */
  const rmBefore = (
    Buffer.concat(received)
      .toString('latin1')
      .match(/rm\r\n/g) ?? []
  ).length;
  const asked = await evaluate(`
    (() => {
      const button = document.querySelector('.room-card .card-action[data-action="locate"]');
      if (!button) return false;
      button.click();
      return true;
    })()
  `);
  check(asked, 'the Room card offers to ask where you are, quietly');
  await readUntil(
    async () =>
      (
        Buffer.concat(received)
          .toString('latin1')
          .match(/rm\r\n/g) ?? []
      ).length,
    (now) => now > rmBefore
  );
  const rmAfter = (
    Buffer.concat(received)
      .toString('latin1')
      .match(/rm\r\n/g) ?? []
  ).length;
  check(
    rmAfter === rmBefore + 1,
    'and pressing it sends one rm to the realm',
    `${rmBefore} -> ${rmAfter}`
  );
  const answer = 'Location: 1,2140';
  check(body.includes(answer), 'the log still holds the answer to a quiet command');
  // The whole record: an attach sends only a few screens of it (todo 120).
  const fed = await evaluate(
    `window.mudengine.backscrollPage('${SESSION}', 1000000).then((page) => page.text)`
  );
  const leak = typeof fed === 'string' ? fed.indexOf(answer) : -1;
  check(
    typeof fed === 'string' && fed.length > 0 && leak < 0,
    'and the console was never shown it',
    leak < 0
      ? String(fed)
      : `${JSON.stringify(fed.slice(Math.max(0, leak - 300), leak + 60))} (${rmAfter} rm sent)`
  );
  // The echo follows the prompt's repaint marker, not a newline, or lands
  // after the colon of a prompt painted before it went out, so the test is
  // for `rm` however its row was started.
  check(
    typeof fed === 'string' && !/(?:\n|\[K|\]:(?:\x1b\[[0-9;]*m)*\s?)rm\r\n/.test(fed),
    'nor the echo of the command that asked'
  );
  check(
    typeof fed === 'string' &&
      /Obvious exits: north, south/.test(fed.replace(/\u001b\[[0-9;]*[A-Za-z]/g, '')),
    'while everything else reached it'
  );
  check(!/\u001b\[/.test(body), 'the session log is stripped of ANSI, so it greps');
  check(/^--- session 127\.0\.0\.1:/.test(body), 'the log names the server it recorded');
}

// ------------------------------------------------------- assert: debug window
//
// What the client is doing, in place of the console — and the file somebody
// sends when they cannot say what went wrong in words.
//
// Driven end to end because two of the three claims cannot be made anywhere
// else. The **geometry** one is the design: the debug view *overlays* the
// console rather than replacing it, precisely so the terminal is neither
// unmounted (which would rebuild its scrollback and parser state) nor resized
// (which goes out over NAWS and re-wraps a scrollback nobody asked to
// re-wrap) — and only a real window can say whether that held. The **report**
// one is a file main writes, from a ring only main has.
{
  /*
   * A password this run types at a real prompt, and the mask the client is
   * required to write down instead of it. The mask's width is fixed on purpose
   * (`Publisher.reportable`), so the length is not recorded either.
   */
  const SECRET = 'hunter2-not-in-any-file';
  const MASK = '\u2022'.repeat(8);
  const geometry = async () =>
    await evaluate(`document.querySelector('.status-rail .metric b')?.innerText ?? ''`);
  const before = await geometry();

  await evaluate(`(document.querySelector('.status-rail .kbd-hint').click(), true)`);
  await paletteReady();
  await evaluate(`
    (() => {
      const el = document.querySelector('.palette input');
      if (!el) return false;
      const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set;
      set.call(el, 'debug');
      el.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()
  `);
  const opened = await readUntil(
    () =>
      evaluate(`
    (() => {
      const row = document.querySelector('.palette li[data-command="debug"]');
      if (!row) return false;
      row.click();
      return true;
    })()
  `),
    (opened) => String(opened) === 'true'
  );
  check(String(opened) === 'true', 'the palette offers the debug window');
  await waitFor(async () => await evaluate(`!!document.querySelector('.debug-view')`));
  check(await evaluate(`!!document.querySelector('.debug-view')`), 'and it opens');

  /*
   * The whole reason it is an overlay. A console that resized would report a
   * different geometry here, and that geometry is what NAWS carries.
   */
  check(
    (await geometry()) === before && before.length > 0,
    'the console keeps its geometry, so nothing went out over NAWS',
    `${before} -> ${await geometry()}`
  );
  check(
    await evaluate(`!!document.querySelector('.terminal-layers .xterm')`),
    'and the terminal is still mounted underneath, with its scrollback'
  );

  /*
   * The pipeline, not merely "some rows". Each of these is a different stage
   * and a different producer, so a feed wired to one of them and not the
   * others would pass a count and fail here — and `repaint` is the framing
   * marker this server family uses instead of a newline, which is the single
   * most load-bearing thing this window exists to show.
   */
  const kinds = JSON.parse(
    await evaluate(`
      (() => {
        const rows = [...document.querySelectorAll('.debug-row')];
        return JSON.stringify({
          rows: rows.length,
          kinds: [...new Set(rows.map((r) => r.dataset.kind))].sort(),
          repaint: rows.some((r) => (r.querySelector('.tag')?.innerText ?? '') === 'repaint'),
          escapes: rows.some((r) => (r.querySelector('.what')?.innerText ?? '').includes('\u241b'))
        });
      })()
    `)
  );
  check(kinds.rows > 0, 'and it is already full of what happened', JSON.stringify(kinds));
  for (const kind of ['in', 'line', 'block']) {
    check(
      kinds.kinds.includes(kind),
      `with the ${kind} stage of the pipeline in it`,
      JSON.stringify(kinds)
    );
  }
  check(kinds.repaint, 'including the status-line repaint that framing turns on');
  check(kinds.escapes, 'and the escape sequences, made visible rather than swallowed');

  // Muting a stage says how much is hidden, and offers the way back — the
  // narrowed-table rule, which matters more here than on a card.
  const muted = await evaluate(`
    (() => {
      const chip = document.querySelector('.debug-kind[data-kind="in"]');
      if (!chip) return false;
      chip.click();
      return true;
    })()
  `);
  check(String(muted) === 'true', 'a stage can be muted');
  await waitFor(
    async () => await evaluate(`!document.querySelector('.debug-row[data-kind="in"]')`)
  );
  check(
    await evaluate(`!document.querySelector('.debug-row[data-kind="in"]')`),
    'and the rows it hid are gone'
  );
  check(
    await evaluate(`!!document.querySelector('.debug-status .quiet')`),
    'and the view says it is narrowed, and how to undo it'
  );
  await evaluate(`(document.querySelector('.debug-status .quiet').click(), true)`);
  await waitFor(
    async () => await evaluate(`!!document.querySelector('.debug-row[data-kind="in"]')`)
  );
  check(
    await evaluate(`!!document.querySelector('.debug-row[data-kind="in"]')`),
    'and showing everything brings them back'
  );

  /*
   * Arm the credential check before saving.
   *
   * The report is a file whose whole purpose is being sent to somebody else, so
   * *no password in it* is the claim it lives or dies on — and a claim about a
   * string that was never sent is no claim at all. The fake host prints the
   * realm's own prompt (`patterns.ts`: `Please enter your password:`), which is
   * what arms `Publisher.awaitingPassword`, and the answer goes down the
   * path a keystroke takes so it passes through `reportable` exactly as a
   * player's would.
   */
  await hostSays(
    () => liveSockets[0]?.write(Buffer.from('\r\nPlease enter your password:', 'latin1')),
    /Please enter your password/,
    { prompt: true }
  );
  const beforeSecret = Buffer.concat(received).length;
  await evaluate(
    `window.mudengine.input(${JSON.stringify(SESSION)}, ${JSON.stringify(`${SECRET}\r`)}), true`
  );
  // The answer on the wire, which is what makes the claim below a claim: a
  // password never sent is a password no report could have written down.
  await sentSince(beforeSecret, (sent) => sent.includes(SECRET));

  // The bug report itself.
  const wrote = await evaluate(`
    (() => {
      // The head's one action that is not its close.
      const button = document.querySelector('.debug-head .card-action:not(.card-close)');
      if (!button) return false;
      button.click();
      return true;
    })()
  `);
  check(String(wrote) === 'true', 'the view offers to save the trace as a bug report');
  const reports = await waitFor(async () => {
    const found = fs.existsSync(LOG_DIR)
      ? fs.readdirSync(LOG_DIR).filter((name) => name.startsWith('debug-') && name.endsWith('.txt'))
      : [];
    return found.length === 1 ? found : null;
  }).then((found) => found ?? []);
  check(
    reports.length === 1,
    'and one report appears beside the session log',
    JSON.stringify(reports)
  );
  if (reports[0]) {
    const report = fs.readFileSync(path.join(LOG_DIR, reports[0]), 'utf8');
    check(
      copyRx('app.debug.reportTitle').test(report) && /platform +linux|darwin|win32/.test(report),
      'naming the build and the platform it came from',
      report.slice(0, 200)
    );
    /*
     * The name the *realm* gave, not the profile's filename. That is
     * `labelOf`'s documented rule — a display name is a filename until the stat
     * sheet arrives, and "Smoke Character" identifies nobody to whoever reads
     * the report. The fixture's sheet says `Rayzor`.
     */
    check(
      /character +Rayzor/.test(report),
      'and the character as the realm named it, not as the file did',
      report.slice(0, 200)
    );
    /*
     * And the version is this client's, not Electron's. `app.getVersion()`
     * answers with Electron's in development, so the first report ever written
     * said `version 33.4.11` beside `Electron 33.4.11` — a build stamp naming
     * the wrong program is worse than none.
     */
    check(
      new RegExp(`version {4}${pkg.version.replace(/\./g, '\\.')}`).test(report),
      'and the version of the client rather than of Electron',
      report.slice(0, 200)
    );
    check(
      report.split('\n').length > 20,
      'with the trace in it',
      `${report.split('\n').length} lines`
    );
    /*
     * The claim the whole feature rests on, **with the control that makes it
     * mean something**.
     *
     * A bare `!report.includes(secret)` is a negative assertion that passes
     * just as well when the secret was never a candidate — and it was not:
     * nothing on this socket had asked for a password, so the check would have
     * gone on passing with the redaction removed entirely. So the run *makes*
     * it a candidate first: the fake host prints the realm's own password
     * prompt (the wording `patterns.ts` matches, which is what arms
     * `awaitingPassword`), a password is typed down the path a keystroke
     * takes, and the report is then asked for both halves — the mask is in it,
     * and the password is not.
     */
    check(
      report.includes(MASK),
      'the password typed at the prompt is in the report as a mask',
      report.slice(report.indexOf('out ') - 40, report.indexOf('out ') + 80)
    );
    check(
      !report.includes(SECRET) && !report.includes('smoke-password'),
      'and the password itself is nowhere in it, which is the point of writing it here'
    );
    check(
      report.includes('Passwords are never recorded.'),
      'and it says so, to whoever is about to attach it'
    );
    // The notice, waited for: the file lands on disk before the view is told
    // about it, and the read above is what found the file.
    await shown('.debug-saved');
    check(
      await evaluate(`!!document.querySelector('.debug-saved')`),
      'and the view says where it went'
    );
  }

  // While it is open, which is the only time this picture exists.
  await capture('smoke-debug.png', 'the debug window over the console');

  // Put it away: everything below this point is about the console.
  await evaluate(`(document.querySelector('.debug-view .card-close').click(), true)`);
  await waitFor(async () => !(await evaluate(`!!document.querySelector('.debug-view')`)));
  check(
    !(await evaluate(`!!document.querySelector('.debug-view')`)),
    'closing it brings the console back'
  );
  check(
    (await geometry()) === before,
    'with the geometry it never lost',
    `${before} -> ${await geometry()}`
  );
}

// ------------------------------------------------- assert: the copy of the backscroll
//
// Todo 120: the live console holds a short scroll up; past its top, a copy of
// main's record opens and the live console runs on underneath. Jump to latest
// closes it. A burst past `consolePageLines` (what the live console keeps)
// makes sure there is more than it holds. That the copy opens on the reader's line is `readBack.test.ts`'s: a
// WebGL console has no text in the page to read.
{
  const LAYER = '.terminal-layer[data-shown="true"]';
  const burst = Array.from({ length: 10_400 }, (_, i) => `history line ${i}\r\n`).join('');
  liveSockets[0]?.write(Buffer.from(burst, 'latin1'));
  await waitFor(async () =>
    evaluate(
      `window.mudengine.backscrollPage('${SESSION}', 3).then((p) => /history line 10399/.test(p.text))`
    )
  );
  // Up to the top of what the live console holds, by its scrollbar: xterm 6.1
  // moves about three lines a wheel notch whatever the delta (measured
  // 2026-11-09: 200 notches left it on line 9,412 of 10,000). One notch leaves
  // the live edge and shows the bar; the thumb is then dragged past its track.
  const SLIDER = `${LAYER} > .terminal-cell .xterm-scrollbar.xterm-vertical > .xterm-slider`;
  await wheelAt(`${LAYER} > .terminal-cell .xterm-screen`, -240);
  // This console's own bar, shown by the notch: a hidden bar lets the press through.
  await shown(`${LAYER} > .terminal-cell .xterm-scrollbar.xterm-vertical.xterm-visible`);
  const thumb = await boxOf(SLIDER);
  // y=1 is the window's first pixel row, above the top of any console's track.
  await drag(thumb, thumb && { x: thumb.x, y: 1 });
  await waitFor(async () =>
    evaluate(`!!document.querySelector('${LAYER} > .read-back[data-shown="true"]')`)
  );
  check(
    await evaluate(`!!document.querySelector('${LAYER} > .read-back[data-shown="true"]')`),
    'past the top of the live console, the copy of the backscroll opens',
    await evaluate(`
      (() => {
        const r = document.querySelector('${LAYER} > .terminal-cell .xterm-screen')?.getBoundingClientRect();
        const under = r && document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return JSON.stringify({
          under: under ? under.className : null,
          jump: !!document.querySelector('${LAYER} > .terminal-cell > .jump-latest'),
          atThumb: document.elementFromPoint(${thumb?.x ?? 0}, ${thumb?.y ?? 0})?.className ?? null,
          readBack: !!document.querySelector('${LAYER} > .read-back'),
          thumb: ${JSON.stringify(thumb)}
        });
      })()
    `)
  );
  await evaluate(`(document.querySelector('${LAYER} > .read-back .jump-latest')?.click(), true)`);
  await waitFor(async () => !(await evaluate(`!!document.querySelector('${LAYER} > .read-back')`)));
  check(
    !(await evaluate(`!!document.querySelector('${LAYER} > .read-back')`)) &&
      !(await evaluate(`!!document.querySelector('${LAYER} .jump-latest')`)),
    'and Jump to latest closes it, back on the live edge'
  );
}

// ------------------------------------------------------------------ disconnect

await cdp('Input.dispatchKeyEvent', {
  type: 'keyDown',
  key: 'Escape',
  code: 'Escape',
  windowsVirtualKeyCode: 27
});
await cdp('Input.dispatchKeyEvent', {
  type: 'keyUp',
  key: 'Escape',
  code: 'Escape',
  windowsVirtualKeyCode: 27
});
await waitFor(async () => !(await evaluate(`!!document.querySelector('.palette')`)));
check(!(await evaluate(`!!document.querySelector('.palette')`)), 'palette dismisses on Escape');
await waitFor(async () => (await focusPath()) === 'terminal');
check(
  (await focusPath()) === 'terminal',
  'focus returns to the terminal after Escape',
  await focusPath()
);

// Escape also dismisses the rail, which never held focus. That key is bound at
// the window only while something is open, because a bare Escape has to keep
// reaching the game the rest of the time.
if (!(await evaluate(`!!document.querySelector('.link-card')`))) {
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
  await shown('.link-card');
}
check(
  await evaluate(`!!document.querySelector('.link-card')`),
  'diagnostics open from the rail shortcut'
);
await waitFor(async () => (await focusPath()) === 'terminal');
check(
  (await focusPath()) === 'terminal',
  'opening the rail leaves focus in the terminal',
  await focusPath()
);

await cdp('Input.dispatchKeyEvent', {
  type: 'keyDown',
  key: 'Escape',
  code: 'Escape',
  windowsVirtualKeyCode: 27
});
await cdp('Input.dispatchKeyEvent', {
  type: 'keyUp',
  key: 'Escape',
  code: 'Escape',
  windowsVirtualKeyCode: 27
});
await waitFor(async () => !(await evaluate(`!!document.querySelector('.link-card')`)));
check(
  !(await evaluate(`!!document.querySelector('.link-card')`)),
  'Escape dismisses the diagnostics'
);
await waitFor(async () => (await focusPath()) === 'terminal');
check((await focusPath()) === 'terminal', 'the terminal still holds focus', await focusPath());

// Scrolling away from the live edge offers the jump affordance; using it has to
// land focus back in the terminal rather than leaving it on the button.
// A real wheel (`wheelAt` says why).
await wheelAt('.xterm-screen', -240, 12);
const jumpShown = await readUntil(
  () => evaluate(`!!document.querySelector('.jump-latest')`),
  (jumpShown) => jumpShown
);
check(jumpShown, 'scrolling up offers the jump-to-latest affordance');
if (jumpShown) {
  await evaluate(`(document.querySelector('.jump-latest').click(), true)`);
  await waitFor(async () => (await focusPath()) === 'terminal');
  await waitFor(async () => (await focusPath()) === 'terminal');
  check(
    (await focusPath()) === 'terminal',
    'jump to latest returns focus to the terminal',
    await focusPath()
  );
}

// --------------------------------------------- assert: two characters, no leaks
//
// Cross-talk -- one character's bytes, state or keystrokes reaching another's
// surface -- is the defining bug of a multi-session client, and the one least
// likely to be noticed by playing: it looks like a glitch until the day it
// looks like the wrong character casting.
{
  // Let anything already in flight land, so what follows measures the click
  // rather than whatever the previous check set going — read off the wire going
  // quiet rather than guessed at.
  await stable(async () => Buffer.concat(received).length);
  const beforeSwitch = Buffer.concat(received).length;

  await evaluate(`(document.querySelectorAll('.tab-rail .tab')[1].click(), true)`);
  await waitFor(
    async () =>
      (await evaluate(
        `document.querySelector('.tab-rail .tab[data-active="true"] .name')?.innerText`
      )) === 'Second Character'
  );

  check(
    (await evaluate(
      `document.querySelector('.tab-rail .tab[data-active="true"] .name')?.innerText`
    )) === 'Second Character',
    'clicking a tab shows that character'
  );
  await waitFor(async () => (await focusPath()) === 'terminal');
  check(
    (await focusPath()) === 'terminal',
    'switching characters puts the caret in the terminal it switched to',
    await focusPath()
  );
  // Switching is a change of view, never a command. A bare Enter to "refresh"
  // would be a full room description that re-triggers everything listening for
  // one -- and the player did not type it.
  const sentOnSwitch = Buffer.concat(received).subarray(beforeSwitch);
  check(
    sentOnSwitch.length === 0,
    'switching characters sends nothing on the wire',
    `${sentOnSwitch.length} bytes: ${[...sentOnSwitch].map((b) => b.toString(16)).join(' ')}`
  );

  // Connect the second character. The status rail acts on the character being
  // shown, so this is the same gesture as before, aimed at a different one --
  // and it needs no address, because that character's file has its own.
  await evaluate(`(document.querySelector('.status-rail .phase').click(), true)`);

  let both = false;
  for (let i = 0; i < 60; i += 1) {
    if (perSocket.length === 2) {
      both = true;
      break;
    }
    await sleep(250);
  }
  check(both, 'the second character opens its own connection', `${perSocket.length} sockets`);

  // The stream card is the only place a character's framed output is readable
  // from the DOM -- xterm draws to a canvas -- so the rail has to be open. An
  // earlier check dismisses it with Escape.
  if (!(await evaluate(`!!document.querySelector('.stream-card')`))) {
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
    await shown('.stream-card');
  }

  /** The framed stream for whichever character is being shown. */
  const streamText = () => evaluate(`document.querySelector('.stream-card')?.innerText ?? ''`);

  // The second character's own marker, waited for: it is framed when that
  // connection's fixture gets there, which is a round trip after the click.
  const second = await readUntil(streamText, (second) =>
    second.includes('marker-for-connection-1')
  );
  check(
    second.includes('marker-for-connection-1') && !second.includes('marker-for-connection-0'),
    "the shown character's stream is its own",
    second.includes('marker-for-connection-0') ? 'leaked connection 0' : 'ok'
  );

  // A keystroke reaches one socket. This is the runtime half of the addressed
  // contract: the type system makes an unaddressed send impossible to write,
  // and this proves the address is the right one.
  const beforeTyping = perSocket.map((chunks) => Buffer.concat(chunks).length);
  await evaluate(`(window.mudengine.input('smoke2', 'wave\\r'), true)`);
  // The keystroke on a socket, whichever one: which socket got it is the
  // check's business, and waiting for the right one would decide the answer.
  await readUntil(
    async () => perSocket.map((chunks) => Buffer.concat(chunks).toString('latin1')),
    (got) => got.some((sent) => sent.includes('wave\r\n'))
  );
  const firstGot = Buffer.concat(perSocket[0]).toString('latin1');
  const secondGot = Buffer.concat(perSocket[1]).toString('latin1');
  check(secondGot.includes('wave\r\n'), 'a keystroke reaches the character it was aimed at');
  check(
    !firstGot.slice(beforeTyping[0]).includes('wave'),
    'and reaches no other character',
    firstGot.slice(beforeTyping[0]).replace(/[^\x20-\x7e]/g, '.')
  );

  /*
   * The multibox instrument: an alert on a character nobody is looking at.
   *
   * The point of running four characters is that three of them are unattended,
   * and the point of the tab rail is that it reports on the ones whose terminal
   * is not on screen. Vitals and walk state already reached it; alerts did not,
   * so a hostile arriving in an unattended character's room raised nothing
   * anybody would ever see.
   *
   * Sent to *both* characters, so the assertion is about attendance rather than
   * about which socket got which bytes: the one being looked at must not raise
   * a mark, and the one that is not must.
   */
  {
    const hostile =
      '\x1b[0;36m         Current Adventurers\x1b[0m\r\n' +
      '\x1b[0;36m         ===================\x1b[0m\r\n' +
      '\x1b[0;31m         Villain  Cutthroat   -  Assassin\x1b[0m\r\n' +
      '\x1b[1;32m[HP=98/MA=50]:\x1b[0m ';
    for (const socket of liveSockets) socket.write(Buffer.from(hostile, 'latin1'));
    // A mark on the tab that is not being looked at, which is the whole claim:
    // the one on screen must raise none and the other must.
    await waitFor(async () =>
      evaluate(`
        [...document.querySelectorAll('.tab')].some(
          (t) => t.dataset.active !== 'true' && ${alertMark}.test(t.querySelector('.mark')?.innerText ?? '')
        )
      `)
    );

    const tabs = JSON.parse(
      await evaluate(`
        JSON.stringify([...document.querySelectorAll('.tab')].map((t) => ({
          active: t.dataset.active === 'true',
          mark: t.querySelector('.mark')?.innerText ?? '',
          level: t.querySelector('.mark')?.dataset.level ?? '',
          detail: t.querySelector('.mark')?.title ?? ''
        })))
      `)
    );
    const quiet = tabs.find((tab) => !tab.active);
    const watched = tabs.find((tab) => tab.active);

    check(
      alertMark.test(quiet?.mark ?? ''),
      'an alert on an unattended character reaches its tab',
      JSON.stringify(tabs)
    );
    check(quiet?.level === 'critical', 'and says how loud it is', JSON.stringify(quiet));
    /* The count says how much; the tooltip says what, without the tab growing
       to hold a sentence. */
    check(
      /Cutthroat/.test(quiet?.detail ?? ''),
      'and names what happened, without growing to fit it',
      JSON.stringify(quiet)
    );
    /* Seen is seen: the character being looked at raises nothing, because
       whatever happened is already on its Alerts card. */
    check(
      !alertMark.test(watched?.mark ?? ''),
      'and the character being watched raises nothing',
      JSON.stringify(watched)
    );

    /*
     * And once the fight is over, the condition underneath it.
     *
     * A character that thinks it is sneaking and is not walks into the next
     * lair in plain sight, so this is on screen and not only in a guard. Sent
     * here rather than in the opening volley because combat outranks it on the
     * badge, and the fight has to end before anything else can be said.
     */
    for (const socket of liveSockets) {
      socket.write(Buffer.from('\x1b[0;36m*Combat Off*\r\nSneaking...\r\n', 'latin1'));
    }
    await waitFor(async () =>
      copyRx('cards.vitals.badge.sneaking').test(
        await evaluate(`document.querySelector('.vitals-card .badge')?.innerText ?? ''`)
      )
    );
    check(
      copyRx('cards.vitals.badge.sneaking').test(
        await evaluate(`document.querySelector('.vitals-card .badge')?.innerText ?? ''`)
      ),
      'and once the fight is over, Vitals says the character is moving unseen',
      await evaluate(`document.querySelector('.vitals-card .badge')?.innerText ?? ''`)
    );

    // Looking at it is what "seen" means.
    await evaluate(`
      (() => {
        const tab = [...document.querySelectorAll('.tab')].find((t) => t.dataset.active !== 'true');
        if (tab) tab.click();
        return !!tab;
      })()
    `);
    await waitFor(
      async () =>
        !alertMark.test(
          await evaluate(
            `document.querySelector('.tab[data-active="true"] .mark')?.innerText ?? ''`
          )
        )
    );
    check(
      !alertMark.test(
        await evaluate(`document.querySelector('.tab[data-active="true"] .mark')?.innerText ?? ''`)
      ),
      'and clears once somebody looks at it'
    );
  }

  /*
   * The other orientation, from the palette. Not one control at two angles:
   * `left` spends horizontal space, which is the expensive axis, and buys room
   * for health in numbers and the room the character is in.
   */
  await evaluate(`(window.dispatchEvent(new KeyboardEvent('keydown', {
    key: 'k', ctrlKey: true, bubbles: true
  })), true)`);
  await paletteReady();
  await evaluate(`
    (() => {
      const el = document.querySelector('.palette input');
      if (!el) return false;
      const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set;
      set.call(el, 'tabs');
      el.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()
  `);
  await waitFor(async () =>
    evaluate(`!!document.querySelector('.palette li[data-command="tabside"]')`)
  );

  /*
   * Cycled to, not pressed once. There are three placements — `left`, `top`
   * and `right` — and one command that moves between them, so the row's label
   * names wherever the *next* press goes. A check that clicked `Tabs on the
   * left` and expected to arrive there was really asserting how many
   * placements exist, and it broke the day a third one did.
   */
  for (let attempt = 0; attempt < 3; attempt += 1) {
    if ((await evaluate(`document.querySelector('.tab-rail')?.dataset.side`)) === 'left') break;
    await evaluate(`
      (() => {
        const row = document.querySelector('.palette li[data-command="tabside"]');
        if (row) row.click();
        return !!row;
      })()
    `);
    // The side the press moved it to, and then the grid holding still: the
    // column tracks animate, and the next press is aimed at a laid-out rail.
    await gone('.palette');
    await stable(async () => evaluate(`document.querySelector('.tab-rail')?.dataset.side ?? ''`));
    // Each press closes the palette, so the next one has to open it again.
    await evaluate(`(window.dispatchEvent(new KeyboardEvent('keydown', {
      key: 'k', ctrlKey: true, bubbles: true
    })), true)`);
    await paletteReady();
    await evaluate(`
      (() => {
        const el = document.querySelector('.palette input');
        if (!el) return false;
        const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set;
        set.call(el, 'tabs');
        el.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
      })()
    `);
    await waitFor(async () =>
      evaluate(`!!document.querySelector('.palette li[data-command="tabside"]')`)
    );
  }
  check(
    (await evaluate(`document.querySelector('.tab-rail')?.dataset.side`)) === 'left',
    'the rail moves to the other edge from the palette'
  );
  check(
    await evaluate(`!!document.querySelector('.tab-rail .tab .figures')`),
    'the vertical rail shows health in numbers, which the compact one cannot'
  );
  // The vertical rail plus an open diagnostics rail can push the console below
  // the width the game formats to. The client must say so rather than correct
  // it -- and rather than let a sheared map be the first anyone hears of it.
  const cols = await evaluate(`
    (document.querySelector('.status-rail .metric b')?.innerText ?? '').split('\u00d7')[0]
  `);
  const narrow = await evaluate(
    `!!document.querySelector('.status-rail .metric[data-narrow="true"] .narrow')`
  );
  check(
    Number(cols) >= 80 ? !narrow : narrow,
    'a console below 80 columns is reported as narrow, and one at or above is not',
    `${cols} columns, ${narrow ? 'flagged' : 'not flagged'}`
  );

  // Everything still has to fit: a rail on the left must not push the console
  // past the bottom of the window.
  const leftBox = await evaluate(`
    (() => {
      const q = (sel) => {
        const el = document.querySelector(sel);
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { top: Math.round(r.top), bottom: Math.round(r.bottom), h: Math.round(r.height) };
      };
      return {
        win: window.innerHeight,
        app: q('.app'),
        work: q('.workspace'),
        stack: q('.terminal-stack'),
        layers: q('.terminal-layers'),
        cell: q('.terminal-cell'),
        rail: q('.status-rail')
      };
    })()
  `);
  log('     left layout', JSON.stringify(leftBox));
  check(
    leftBox.rail && leftBox.rail.bottom <= leftBox.win + 1,
    'the status rail is still on screen with the rail on the left',
    `rail bottom ${leftBox.rail?.bottom} vs window ${leftBox.win}`
  );
  check(
    leftBox.cell && leftBox.cell.bottom <= leftBox.rail.top,
    'the console ends above the status rail rather than under it',
    `console bottom ${leftBox.cell?.bottom} vs rail top ${leftBox.rail?.top}`
  );

  /*
   * And at a window tall enough to change the row count. The reported clipping
   * was height-dependent, so a check that only ever runs at one height would
   * have kept passing while the console lost its bottom line.
   */
  await cdp('Emulation.setDeviceMetricsOverride', {
    width: 1600,
    height: 1400,
    deviceScaleFactor: 1,
    mobile: false
  });
  // The console re-fitted, measured from its own `cols×rows` readout rather
  // than waited out: a resize re-flows the grid and re-measures the terminal,
  // and the boxes below are of that.
  await stable(async () =>
    evaluate(`document.querySelector('.status-rail .metric b')?.innerText ?? ''`)
  );
  const fitBox = await evaluate(`
    (() => {
      const mount = document.querySelector('.terminal-mount');
      const screen = document.querySelector('.xterm-screen');
      if (!mount || !screen) return null;
      const cs = getComputedStyle(mount);
      return {
        win: window.innerHeight,
        content: Math.round(mount.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom)),
        screen: Math.round(screen.getBoundingClientRect().height),
        railBottom: Math.round(document.querySelector('.status-rail').getBoundingClientRect().bottom)
      };
    })()
  `);
  log('     tall layout', JSON.stringify(fitBox));
  check(
    fitBox && fitBox.screen <= fitBox.content,
    'every terminal row fits inside the console rather than being clipped',
    `${fitBox?.screen}px of rendered rows in ${fitBox?.content}px of room`
  );
  check(
    fitBox && fitBox.railBottom <= fitBox.win + 1,
    'the status rail stays on screen at a tall window',
    `rail bottom ${fitBox?.railBottom} vs window ${fitBox?.win}`
  );
  await cdp('Emulation.clearDeviceMetricsOverride', {});
  await stable(async () =>
    evaluate(`document.querySelector('.status-rail .metric b')?.innerText ?? ''`)
  );
  await painted();

  await capture('smoke-tabs-left.png', 'vertical tab rail');
  // Back to top, so the rest of the run sees the shape the options file asked
  // for.
  await evaluate(`(window.dispatchEvent(new KeyboardEvent('keydown', {
    key: 'k', ctrlKey: true, bubbles: true
  })), true)`);
  await paletteReady();
  await evaluate(`
    (() => {
      const el = document.querySelector('.palette input');
      if (!el) return false;
      const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set;
      set.call(el, 'tabs');
      el.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()
  `);
  await waitFor(async () =>
    evaluate(`!!document.querySelector('.palette li[data-command="tabside"]')`)
  );

  await evaluate(`
    (() => {
      const row = document.querySelector('.palette li[data-command="tabside"]');
      if (row) row.click();
      return !!row;
    })()
  `);
  await readUntil(
    () => evaluate(`document.querySelector('.tab-rail')?.dataset.side ?? ''`),
    (side) => side === 'top'
  );

  /*
   * Split, so both characters are on screen at once. Stacked first, because
   * rows are cheap: the smoke window is 1100px wide and two 80-column consoles
   * do not fit beside each other in it -- which is the case the gate exists for.
   */
  // Typed by the dictionary's words for `key`; chosen by the row's command id,
  // or the first whose id starts with it when it ends in a colon.
  const split = async (key, command) => {
    const label = copyStem(key);
    const pick = command.endsWith(':')
      ? `li[data-command^=${JSON.stringify(command)}]`
      : `li[data-command=${JSON.stringify(command)}]`;
    await evaluate(`(window.dispatchEvent(new KeyboardEvent('keydown', {
      key: 'k', ctrlKey: true, bubbles: true
    })), true)`);
    await paletteReady();
    // Typed, not browsed: the palette opens to collapsed pinned groups.
    await evaluate(`
      (() => {
        const el = document.querySelector('.palette input');
        if (!el) return false;
        const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set;
        set.call(el, ${JSON.stringify(label)});
        el.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
      })()
    `);
    await shown(`.palette ${pick}`);
    return evaluate(`
      (() => {
        const row = document.querySelector(${JSON.stringify(`.palette ${pick}`)});
        if (row) row.click();
        return !!row;
      })()
    `);
  };

  await split('palette.layout.splitLabel', 'pane:');
  const panes = await readUntil(
    () =>
      evaluate(`
    (() => {
      const box = document.querySelector('.terminal-layers');
      const shown = [...document.querySelectorAll('.terminal-layer[data-shown="true"]')];
      return {
        flow: box.dataset.flow,
        shown: shown.length,
        focused: document.querySelectorAll('.terminal-layer[data-focused="true"][data-shown="true"]').length,
        widths: shown.map((el) => Math.round(el.getBoundingClientRect().width)),
        tops: shown.map((el) => Math.round(el.getBoundingClientRect().top))
      };
    })()
  `),
    (panes) => panes.shown === 2
  );
  check(
    panes.shown === 2,
    'splitting puts two characters on screen at once',
    JSON.stringify(panes)
  );
  check(
    panes.flow === 'rows' && panes.tops[0] !== panes.tops[1],
    'stacked, because rows are cheap and columns are not',
    JSON.stringify(panes)
  );
  check(panes.focused === 1, 'and exactly one pane has the keyboard', `${panes.focused} focused`);
  // Both panes are the full width, so neither has been narrowed below the floor.
  check(
    panes.widths[0] === panes.widths[1] && panes.widths[0] >= 400,
    'stacked panes keep the full width of the slate',
    JSON.stringify(panes.widths)
  );

  /*
   * Now ask for side by side in a window that cannot afford it. The client must
   * refuse and say why: the server never negotiates NAWS, so there is no third
   * remedy where it reformats to a narrower console.
   */
  await split('palette.layout.panesSideBySideLabel', 'paneflow');
  // The client's answer, either way: it splits, or it refuses and says why.
  // Which one is the check's business, so the wait is on it having answered.
  await stable(async () =>
    evaluate(`document.querySelector('.terminal-layers')?.dataset.flow ?? ''`)
  );
  const sideBySide = await evaluate(`
    (() => {
      const box = document.querySelector('.terminal-layers');
      const cols = (document.querySelector('.status-rail .metric b')?.innerText ?? '').split('\u00d7')[0];
      return { flow: box.dataset.flow, cols: Number(cols) };
    })()
  `);
  log('     side-by-side', JSON.stringify(sideBySide));
  check(
    sideBySide.flow !== 'columns' || sideBySide.cols >= 80,
    'a side-by-side split either fits 80 columns or does not happen',
    JSON.stringify(sideBySide)
  );

  /*
   * And at a window that can afford it. A gate that always refuses is
   * indistinguishable from a feature that does not work, so the interesting
   * assertion is not that narrow is refused but that wide is allowed.
   */
  await cdp('Emulation.setDeviceMetricsOverride', {
    width: 2400,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false
  });
  await stable(async () =>
    evaluate(`document.querySelector('.status-rail .metric b')?.innerText ?? ''`)
  );
  /*
   * Every grid size the status rail shows from here until the split has
   * settled, so a console fitted narrower on the way there is seen, however
   * briefly. Reading once after the split was the flaky check (todo 09): the
   * track used to be corrected only after the panes had fitted at half the
   * width, so a read could land on that fit (`38` columns) or after it.
   */
  await evaluate(`
    (() => {
      const readout = () => document.querySelector('.status-rail .metric b')?.textContent ?? '';
      window.__gridReadouts = [readout()];
      window.__gridWatch?.disconnect();
      window.__gridWatch = new MutationObserver(() => window.__gridReadouts.push(readout()));
      window.__gridWatch.observe(document.querySelector('.status-rail'), {
        subtree: true,
        childList: true,
        characterData: true
      });
      return true;
    })()
  `);
  await split('palette.layout.panesSideBySideLabel', 'paneflow');
  const wideNow = () =>
    evaluate(`
      (() => {
        const box = document.querySelector('.terminal-layers');
        const cols = (document.querySelector('.status-rail .metric b')?.innerText ?? '').split('\u00d7')[0];
        const narrow = !!document.querySelector('.status-rail .metric[data-narrow="true"]');
        const lefts = [...document.querySelectorAll('.terminal-layer[data-shown="true"]')].map((el) =>
          Math.round(el.getBoundingClientRect().left)
        );
        return { flow: box.dataset.flow, cols: Number(cols), narrow, across: new Set(lefts).size };
      })()
    `);
  await readUntil(wideNow, (now) => now.flow === 'columns' && now.across === 2);
  await stable(async () => JSON.stringify(await wideNow()));
  const wide = await wideNow();
  const readouts = await evaluate(`
    (() => {
      window.__gridWatch?.disconnect();
      return window.__gridReadouts.map((text) => Number(text.split('\u00d7')[0]));
    })()
  `);
  log('     wide side-by-side', JSON.stringify({ ...wide, readouts }));
  check(
    wide.flow === 'columns' && wide.across === 2,
    'a window wide enough gets its side-by-side split',
    JSON.stringify(wide)
  );
  check(
    wide.cols >= 80 && !wide.narrow,
    'and each console still has the columns the game formats to',
    JSON.stringify(wide)
  );
  check(
    readouts.length > 0 && readouts.every((cols) => cols >= 80),
    'and no console was fitted narrower on the way there',
    JSON.stringify(readouts)
  );
  await capture('smoke-panes.png', 'side-by-side panes');
  await cdp('Emulation.clearDeviceMetricsOverride', {});
  await stable(async () =>
    evaluate(`document.querySelector('.status-rail .metric b')?.innerText ?? ''`)
  );

  // Back to stacked and one pane for the rest of the run.
  await split('palette.layout.panesStackedLabel', 'paneflow');
  await readUntil(
    () => evaluate(`document.querySelector('.terminal-layers')?.dataset.flow ?? ''`),
    (flow) => flow === 'rows'
  );
  await split('palette.layout.unsplitLabel', 'unsplit');
  await waitFor(
    async () =>
      (await evaluate(`document.querySelectorAll('.terminal-layer[data-shown="true"]').length`)) ===
      1
  );
  check(
    (await evaluate(`document.querySelectorAll('.terminal-layer[data-shown="true"]').length`)) ===
      1,
    'closing a pane leaves the other showing'
  );

  /*
   * Back to the first, and its own stream is still its own.
   *
   * Said **now** rather than read off the marker this connection opened with.
   * The card keeps `ui.lineLogLimit` lines and this character has framed the
   * whole run since then — the fixture's own comment already calls that marker
   * marginal — so what is asserted is *whose* stream is on screen, in a line
   * said to this character a moment ago rather than in one whose survival
   * depends on how much the run happened to say.
   */
  const again = 'marker-for-connection-0-again';
  liveSockets[0]?.write(Buffer.from(`\x1b[0;37m${again}\x1b[0m\r\n`, 'latin1'));
  await evaluate(`(document.querySelectorAll('.tab-rail .tab')[0].click(), true)`);
  const first = await readUntil(
    () => streamText(),
    (first) => first.includes(again) && !first.includes('marker-for-connection-1')
  );
  check(
    first.includes(again) && !first.includes('marker-for-connection-1'),
    'switching back shows the first character, and only it',
    first.includes('marker-for-connection-1') ? 'leaked connection 1' : 'ok'
  );
}

// ------------------------------------------- assert: a character in its own window
//
// docs/profiles.md §7.4: a popped-out character is a second window loading the
// same renderer, with its own tab rail. **The session does not move** — it is
// in main and it never moves, so this is a `detach` from one window and an
// `attach` to another. Nothing here may touch a socket.
//
// The gesture is a command rather than a drag: Electron has no built-in for
// dragging a tab between windows, and doing it properly means a hand-rolled
// drag session, a drop protocol and a fallback for the drag that ends over
// nothing. This is the whole capability minus the gesture.
{
  /** Every renderer window the app currently has, as CDP page targets. */
  const pages = async () => {
    const list = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json();
    return list.filter((entry) => entry.type === 'page' && entry.webSocketDebuggerUrl);
  };

  /** Asks one question of another window, over its own CDP connection. */
  const askWindow = async (page, expression) => {
    const socket = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((res, rej) => {
      socket.onopen = res;
      socket.onerror = rej;
    });
    const answer = await new Promise((resolve) => {
      socket.onmessage = (event) => {
        const message = JSON.parse(event.data);
        if (message.id === 1) resolve(message.result?.result?.value);
      };
      socket.send(
        JSON.stringify({
          id: 1,
          method: 'Runtime.evaluate',
          params: { expression, awaitPromise: true, returnByValue: true }
        })
      );
    });
    socket.close();
    return answer;
  };

  const socketsBefore = liveSockets.length;
  /*
   * Keyed on the session id, not the displayed name: the realm names characters
   * and one account's alts often differ only by slot, so two tabs can read the
   * same and comparing text would pass by accident.
   */
  const tabsBefore = JSON.parse(
    await evaluate(
      `JSON.stringify([...document.querySelectorAll('.tab')].map((t) => t.dataset.session))`
    )
  );
  check(
    tabsBefore.length >= 2,
    'two characters to move between windows',
    JSON.stringify(tabsBefore)
  );

  await cdp('Input.dispatchKeyEvent', {
    type: 'rawKeyDown',
    key: 'k',
    code: 'KeyK',
    windowsVirtualKeyCode: 75,
    modifiers: 2
  });
  await cdp('Input.dispatchKeyEvent', {
    type: 'keyUp',
    key: 'k',
    code: 'KeyK',
    windowsVirtualKeyCode: 75,
    modifiers: 2
  });
  await paletteReady();
  await evaluate(`
    (() => {
      const el = document.querySelector('.palette input');
      if (!el) return false;
      const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set;
      set.call(el, ${JSON.stringify(copyStem('palette.character.popoutLabel'))});
      el.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()
  `);
  const popped = await readUntil(
    () =>
      evaluate(`
    (() => {
      const row = document.querySelector('.palette li[data-command="popout"]');
      if (row) row.click();
      return row ? row.innerText : '';
    })()
  `),
    (popped) => popped !== ''
  );
  check(popped !== '', 'the palette offers a window of its own', popped);
  const after = await readUntil(
    () => pages(),
    (after) => after.length === 2
  );
  check(after.length === 2, 'a second window opens', `${after.length} windows`);

  /*
   * The whole point, and the thing that would be worst to get wrong: no socket
   * was closed and none was opened. A pop-out that reconnected would look
   * identical on screen and cost somebody their place in the realm.
   */
  check(
    liveSockets.length === socketsBefore,
    'and no character was disconnected or redialled',
    `${socketsBefore} -> ${liveSockets.length}`
  );

  /*
   * Told apart by CDP target id, not by how many tabs each has: with two
   * characters both windows hold one, so counting would classify them at
   * random and pass by accident.
   */
  const tabsIn = async (page) =>
    JSON.parse(
      (await askWindow(
        page,
        `JSON.stringify([...document.querySelectorAll('.tab')].map((t) => t.dataset.session))`
      )) ?? '[]'
    );
  const fresh = after.find((page) => page.id !== target.id);
  const original = after.find((page) => page.id === target.id);

  // A brand-new window has a renderer to boot before it has a rail.
  let popOutTabs = [];
  for (let i = 0; i < 20; i += 1) {
    popOutTabs = fresh ? await tabsIn(fresh) : [];
    if (popOutTabs.length > 0) break;
    await sleep(400);
  }
  const mainTabs = original ? await tabsIn(original) : [];

  check(popOutTabs.length === 1, 'the new window holds one character', JSON.stringify(popOutTabs));
  /* Two tabs for one character in two windows is two places to type at it, and
     typing has to reach exactly one session. */
  check(
    popOutTabs.length === 1 && !mainTabs.includes(popOutTabs[0]),
    'and it is gone from the window it came from',
    JSON.stringify({ popOutTabs, mainTabs })
  );
  check(
    mainTabs.length === tabsBefore.length - 1,
    'and the window it came from keeps the rest',
    JSON.stringify({ tabsBefore, mainTabs })
  );

  // And back, which is what makes popping out something somebody will risk.
  await cdp('Input.dispatchKeyEvent', {
    type: 'rawKeyDown',
    key: 'k',
    code: 'KeyK',
    windowsVirtualKeyCode: 75,
    modifiers: 2
  });
  await cdp('Input.dispatchKeyEvent', {
    type: 'keyUp',
    key: 'k',
    code: 'KeyK',
    windowsVirtualKeyCode: 75,
    modifiers: 2
  });
  await paletteReady();
  // Typed, not browsed: the palette opens to collapsed pinned groups.
  await evaluate(`
    (() => {
      const el = document.querySelector('.palette input');
      if (!el) return false;
      const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set;
      set.call(el, ${JSON.stringify(copyStem('palette.character.gatherLabel'))});
      el.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()
  `);
  await waitFor(async () =>
    evaluate(`
      !!document.querySelector('.palette li[data-command="gather"]')
    `)
  );
  await evaluate(`
    (() => {
      const row = document.querySelector('.palette li[data-command="gather"]');
      if (row) row.click();
      return !!row;
    })()
  `);
  await waitFor(async () => (await pages()).length === 1);

  check((await pages()).length === 1, 'moving them back closes the empty window');
  /*
   * The tabs, waited for rather than read the moment the window goes.
   *
   * Two different answers: the window closing is main's, and the tab rail is a
   * push to this window behind it. The wait above is on the first and the
   * check below is on the second, so a machine with a build and the realm
   * tests behind it lands them in that order and this read the rail one push
   * old -- green on its own, red under the gate, which is the shape a flake
   * always has here. Waited on the figure actually being asserted, which is
   * the rule the rest of this harness runs on.
   */
  const homeTabs = async () =>
    JSON.parse(
      await evaluate(
        `JSON.stringify([...document.querySelectorAll('.tab')].map((t) => t.dataset.session))`
      )
    );
  await waitFor(async () => (await homeTabs()).length === tabsBefore.length);
  const home = await homeTabs();
  check(
    home.length === tabsBefore.length,
    'and every character has a tab again',
    JSON.stringify({ tabsBefore, home })
  );
  check(
    liveSockets.length === socketsBefore,
    'still without touching a socket',
    `${socketsBefore} -> ${liveSockets.length}`
  );
}

// ------------------------------------- assert: a remount does not lose the session
//
// Sessions belong to the app, not to a window (docs/profiles.md §4), and main
// owns the retained output and replays it on attach (§6). A renderer that
// remounts must therefore come back to a live, populated client rather than a
// blank one that has quietly dropped its connection.
//
// Nothing else in this run reaches that path: the smoke session connects after
// the first mount, so its backscroll is empty when the terminal first attaches.
// Reloading is the only way to attach to a session that has already spoken.
//
// The stream card is the observable that matters. It renders from renderer
// state, and after a reload that state can only have come from the attach
// snapshot — so a populated card is proof the snapshot arrived, and an empty
// one is exactly the regression where `line` is routed to attached windows but
// nothing replays it.
{
  const railWasOpen = await evaluate(`!!document.querySelector('.stream-card')`);
  await cdp('Page.reload', {});
  for (let i = 0; i < 60; i += 1) {
    if (await evaluate(`!!document.querySelector('.status-rail')`)) break;
    await sleep(250);
  }
  await waitFor(
    async () => await evaluate(`!!document.querySelector('.status-rail .dot.connected')`)
  );

  check(
    await evaluate(`!!document.querySelector('.status-rail .dot.connected')`),
    'the session survives a renderer remount'
  );

  // Open the rail if an earlier check left it closed: the stream card is the
  // whole point of reloading, so it has to be on screen to be read.
  if (!(await evaluate(`!!document.querySelector('.stream-card')`))) {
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
    await shown('.stream-card');
  }

  /*
   * Rows, not innerText. Every card carries its own heading, so the card's text
   * is non-empty even when it has framed nothing — an earlier version of this
   * check asserted on that and passed with the replay deliberately disabled.
   * The fixture also stops talking 400 ms after connect, so any row present
   * here was framed before the reload and can only have come from the snapshot.
   */
  const rows = await evaluate(`document.querySelectorAll('.stream-card .row').length`);
  check(
    rows > 0,
    'the framed stream is replayed into a freshly mounted window',
    `${rows} rows, rail was ${railWasOpen ? 'open' : 'closed'}`
  );
}

/*
 * ------------------------------------------------------------ auto-reconnect
 *
 * A socket the **far end** kills, and the character coming back on its own.
 *
 * The one seam nothing else covers: `SessionHost.test.ts` supplies its own
 * `autoReconnect`, so the join between the profile file and the feature —
 * `autoReconnect: (id) => profileFor(id)?.autoReconnect ?? false` in
 * `index.ts` — is exercised by nothing, and the fixture never dropped a socket.
 * That is the shape this project already has two write-ups of: complete,
 * tested, and reached by nobody.
 *
 * `smoke.yaml` states no `autoReconnect`, so this also proves the default: a
 * profile written before the setting existed reads as **on**.
 */
{
  const before = liveSockets.length;
  check(before > 0, 'the fake host is holding a socket to drop', String(before));

  // Destroyed rather than ended: an unclean close from the far end is what a
  // dropped link looks like, and it is the only kind that is ever redialled.
  liveSockets[0]?.destroy();

  // The first rung is immediate, so this is one round trip rather than a wait.
  let back = false;
  for (let waited = 0; waited < 12_000 && !back; waited += 200) {
    await sleep(200);
    back = liveSockets.length >= before;
  }
  check(back, 'a dropped character is dialled back without being asked', `${liveSockets.length}`);
  await waitFor(
    async () => await evaluate(`!!document.querySelector('.status-rail .dot.connected')`)
  );
  check(
    await evaluate(`!!document.querySelector('.status-rail .dot.connected')`),
    'and is connected again',
    await evaluate(`document.querySelector('.status-rail .dot')?.className ?? 'no dot'`)
  );
}
/*
 * Hung up with the panic key (todo 04) rather than through the bridge, so the
 * run also shows the window's default menu does not take `Ctrl Q` as Quit.
 */
for (const type of ['keyDown', 'keyUp']) {
  await cdp('Input.dispatchKeyEvent', {
    type,
    key: 'q',
    code: 'KeyQ',
    windowsVirtualKeyCode: 81,
    modifiers: 2
  });
}
const closed = await readUntil(
  () =>
    evaluate(`
  !!document.querySelector('.status-rail .dot.closed') ||
  !!document.querySelector('.status-rail .dot.closing')
`),
  (closed) => closed
);
check(closed, 'Ctrl Q hangs up and returns the session to a closed state');

/*
 * The rail used to disappear entirely whenever a character was not in the realm.
 * With two characters on screen that reads as damage rather than as offline --
 * one has an instrument beside it and the other has a blank column, and nothing
 * says which. It also moved the console's width, which re-wraps a scrollback
 * nobody asked to re-wrap.
 */
check(
  await evaluate(`!!document.querySelector('.rail')`),
  'the rail keeps its space when the character leaves the realm'
);
/*
 * The toolbar stays too (todo 02), and is the one with controls to keep.
 *
 * It carries the dial that puts the character back, and switches that write
 * the character's own file whether or not anything is connected. What it must
 * not do is go on offering commands: the transport, the step back and the dressing
 * all want a room to send from, so they are greyed rather than taken away.
 */
/*
 * Waited for rather than assumed: `disconnect` above settles for `closing` as
 * well as `closed`, and the dial is refused while one is in flight — so a dial
 * read a push early reads as greyed for the right reason at the wrong moment.
 */
await waitFor(async () => await evaluate(`!!document.querySelector('.status-rail .dot.closed')`));
const offlineToolbar = await evaluate(`
  (() => {
    const card = document.querySelector('[data-card="toolbar"]');
    if (!card) return JSON.stringify({ found: false });
    const key = (id) => card.querySelector('.toolbar-key[data-button="' + id + '"]');
    const dial = key('connect');
    const back = key('move:back');
    const move = key('move:toggle');
    return JSON.stringify({
      found: true,
      keys: card.querySelectorAll('.toolbar-key:not(.toolbar-more)').length,
      dial: dial === null ? null : dial.disabled,
      back: back === null ? null : back.disabled,
      move: move === null ? null : move.disabled
    });
  })()
`);
const offBar = JSON.parse(String(offlineToolbar ?? 'null'));
check(
  offBar?.found === true && offBar.keys > 0,
  'the toolbar stays on screen when the character leaves the realm',
  offlineToolbar
);
check(offBar?.dial === false, 'with the dial still pressable', offlineToolbar);
check(
  offBar?.back === true && offBar?.move === true,
  'and everything that would send a command greyed',
  offlineToolbar
);

/*
 * Columns, not pixels: the console's track holds its columns plus up to a
 * cell of slack, and the slack depends on which layout last measured it. The
 * tabs' trip down the left side moved it 835, 828, 830px at 80 columns
 * throughout (2026-10-27), and nothing re-wrapped.
 */
const railWidthOffline = await consoleSize();
check(
  railWidthOffline.cols > 0 && railWidthOffline.cols === railWidthInGame.cols,
  'and the console keeps its width, so the scrollback is not re-wrapped',
  `${railWidthInGame.cols} cols (${railWidthInGame.width}px) -> ${railWidthOffline.cols} cols (${railWidthOffline.width}px)`
);

/*
 * And every fight is written down.
 *
 * Nothing reads these yet, which is the point of collecting them: every
 * question worth asking about how a character fights needs a record that
 * predates the question. What is asserted is that a fight in this run reached
 * the record, and that the record carries the *conditions* as well as the
 * measurement — a damage figure with no level, class or gear beside it cannot
 * be compared with anything.
 */
{
  // A fresh home, so the record's first segment (`session/fightSegments.ts`).
  const file = path.join(HOME, 'fights', SESSION, '0001.jsonl.gz');
  let written = [];
  try {
    written = zlib
      .gunzipSync(fs.readFileSync(file), { finishFlush: zlib.constants.Z_SYNC_FLUSH })
      .toString('utf8')
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  } catch (error) {
    written = [];
    check(false, 'the fight this run had is written down', `${file}: ${String(error)}`);
  }
  if (written.length > 0) {
    check(true, 'the fight this run had is written down');
    const fight = written[0];
    check(
      fight.mob === 'orc rogue' && fight.mine === 12,
      'with what it cost',
      JSON.stringify(fight).slice(0, 120)
    );
    check(
      fight.className === 'Warrior' && fight.level === 4 && fight.hpMax === 400,
      'and the character that fought it',
      JSON.stringify(fight).slice(0, 200)
    );
    check(
      Array.isArray(fight.gear) && fight.gear.some((worn) => worn.slot === 'Feet'),
      'and what it had on, which is half of why the number means anything',
      JSON.stringify(fight.gear)
    );
  }
}

// ---------------------------------------------------------------- card desktop

/*
 * The card desktop (user, 2026-12-08): the console as a card on the rail's
 * grid. The terminal is drawn over the card's body without leaving the
 * element it was mounted in, it is never made smaller than 80 columns by 25
 * rows, and turned off the classic layout is back as it was.
 */
{
  const terminalAt = `(() => {
    const w = document.querySelector('.workspace');
    const box = (r) => r && [r.left, r.top, r.width, r.height].map(Math.round);
    const term = document.querySelector('.terminal-layer[data-shown="true"][data-focused="true"] .xterm');
    return JSON.stringify({
      desktop: w?.dataset.desktop === 'true',
      placed: w?.dataset.consolePlaced === 'true',
      slot: box(document.querySelector('[data-console-slot]')?.getBoundingClientRect()),
      stack: box(document.querySelector('.workspace > .terminal-stack')?.getBoundingClientRect()),
      cols: Number(term?.dataset.cols),
      rows: Number(term?.dataset.rows)
    });
  })()`;
  const focusedTerm = `document.querySelector('.terminal-layer[data-shown="true"][data-focused="true"] .xterm')`;
  const read = async () => JSON.parse(await evaluate(terminalAt));
  const classic = await read();
  // The switch is the Layout panel's console tile not pressed now; the panel closes after it.
  const otherKind = '.layout-panel [data-action="card-desktop"]:not([aria-pressed="true"])';
  const switchKind = async () => {
    await evaluate(
      `(document.querySelector('.card-rail-head [data-action="layout-panel"]').click(), true)`
    );
    await shown(otherKind);
    await evaluate(`(document.querySelector('${otherKind}').click(), true)`);
  };
  await evaluate(`(window.__desktopTerm = ${focusedTerm}, 'kept')`);
  await switchKind();
  const on = await readUntil(read, (s) => s.desktop && s.placed && s.cols >= 80);
  check(
    on?.desktop && on.placed,
    'the card desktop draws the console as a card on the rail',
    JSON.stringify(on)
  );
  check(
    on !== undefined && JSON.stringify(on.slot) === JSON.stringify(on.stack),
    'and the terminal exactly over the card’s body',
    JSON.stringify(on)
  );
  check(
    on?.cols >= 80 && on?.rows >= 25,
    'at no fewer than 80 columns and 25 rows',
    JSON.stringify(on)
  );
  check(
    (await evaluate(`String(window.__desktopTerm === ${focusedTerm})`)) === 'true',
    'and the terminal is still the element it was mounted in'
  );
  const corner = JSON.parse(
    await evaluate(`(() => {
      const r = document.querySelector('.rail-cell[data-rail-card="console"] .resize-handle[data-edge="se"]')?.getBoundingClientRect();
      return JSON.stringify(r ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null);
    })()`)
  );
  await drag(corner, corner && { x: corner.x - 900, y: corner.y - 700 });
  const small = await readUntil(
    read,
    (s) => on !== undefined && s.slot?.[2] < on.slot[2] && s.cols <= 82
  );
  check(
    small?.cols >= 80 && small?.rows >= 25 && small?.cols <= 82 && small?.rows <= 27,
    'its corner drawn in stops at 80 columns by 25 rows',
    JSON.stringify(small)
  );
  await switchKind();
  const back = await readUntil(read, (s) => !s.desktop && !s.placed && s.cols === classic.cols);
  check(
    back !== undefined && !back.desktop && back.cols === classic.cols,
    'and turned off, the console is back in its own track as it was',
    JSON.stringify({ classic, back })
  );
}

// -------------------------------------------------------------------- shutdown

/*
 * Ending the app is a check, not just cleanup.
 *
 * This harness used to SIGKILL its way out, which is why a client that could
 * not finish quitting shipped: the app was never asked to end, so nothing ever
 * observed that it did not. What is asserted is the teardown itself: the line
 * the app prints on its way out, which is the same one a hung shutdown stops
 * before.
 *
 * The signal is what can be asserted on here rather than the window's own
 * close: quitting with somebody in the realm raises a modal confirmation, and
 * a headless run has nobody to answer it. The signal path skips the question
 * deliberately and runs the same teardown.
 */
if (!keepOpen) {
  /*
   * Ask first, let go of the debugger second.
   *
   * Closing the CDP socket and *then* signalling was the order for a while and
   * the signal was never acted on — the process stayed alive, which is not what
   * a lost stdout write looks like. The app is being asked to end either way;
   * this way it is asked while everything about it is still in the state the
   * run left it in, which is also the more faithful thing to assert about.
   */
  /*
   * Is main even answering?
   *
   * The two ways this check can fail look identical from outside and have
   * nothing in common: a signal handler that ran and lost its output, and a
   * main thread that never serviced the watcher. One IPC round trip separates
   * them — `listSessions` is answered *in main*, so a reply means the loop is
   * turning and a hang means it is not.
   */
  let responsive = 'no answer';
  try {
    const answered = await Promise.race([
      evaluate(`window.mudengine.listSessions().then(() => 'answered')`),
      new Promise((resolve) => setTimeout(() => resolve('hung'), 2000))
    ]);
    responsive = String(answered);
  } catch (error) {
    responsive = `threw: ${String(error)}`;
  }

  askAppToQuit();
  let ended = false;
  for (let i = 0; i < 120 && !ended; i += 1) {
    ended = /shutdown: disconnecting/.test(appOut);
    if (!ended) await sleep(50);
  }
  /*
   * Alive or not, because "it did not print the line" has two very different
   * causes and the diagnostic has to tell them apart: a signal that was ignored
   * leaves the process running, and a teardown whose output was lost leaves it
   * gone.
   */
  let alive = 'gone';
  try {
    process.kill(Number(signalledPid), 0);
    alive = 'still running';
  } catch {
    /* gone, which is what is expected */
  }
  ws.close();
  check(
    ended,
    'the app tears its sessions down on a signal instead of being killed',
    // Which process was asked, and the tail of what it said: "it did not print
    // the line" is not a diagnosis, and this is the check that runs when
    // nobody is watching.
    `main was ${responsive}; signalled ${signalledPid} (${alive}); out: ` +
      appOut.split('\n').slice(-2).join(' | ').slice(0, 120) +
      `; err: ` +
      appErr.split('\n').filter(Boolean).slice(-4).join(' | ').slice(0, 200)
  );
}

// ---------------------------------------------------------------------- finish

if (failures > 0) console.log(`\n${failures} check(s) failed.`);
const verdict = judgeFailures(failedNames, {
  file: 'scripts/smoke-baseline.json',
  accept: process.argv.includes('--accept'),
  command: 'npm run smoke -- --accept'
});

if (!keepOpen) {
  clientSocket?.destroy();
  server.close();
  setTimeout(() => {
    // Whatever ignored the polite request goes now; the `exit` handler above
    // catches anything this misses.
    killApp('SIGKILL');
    process.exit(verdict);
  }, 400);
}

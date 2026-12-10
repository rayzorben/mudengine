/**
 * Desktop smoke, console: realm data written down, copy and paste, the palette, the Game Map card and the game view.
 * Run in order by `scripts/smoke.mjs`, after the areas before it.
 */
import { copyOf as copy, isCopy } from '../../src/main/app/copyMatch.ts';
import { GAME_WINDOW_NAME, gamePieceWindowName } from '../../src/shared/cardWindow.ts';
import {
  IAC,
  OPT_NAWS,
  SB,
  SESSION,
  boxOf,
  capture,
  cdp,
  check,
  clickOn,
  clientSocket,
  copyRx,
  copyShape,
  copyWhole,
  ensureDiagnostics,
  evaluate,
  focusPath,
  gone,
  hostSays,
  liveSockets,
  log,
  painted,
  paletteReady,
  readUntil,
  received,
  sentSince,
  shown,
  waitFor
} from './harness.mjs';
import { options } from './renderer.mjs';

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
  // The whole condition is waited on: a window just opened is still settling to
  // its size, and the canvas follows it a frame behind.
  check(
    await waitFor(() =>
      inGameWindow(
        `(win, canvas) =>
          canvas !== null &&
          win !== window &&
          canvas.clientWidth === win.innerWidth &&
          canvas.width > 0 &&
          !win.document.querySelector('.gv-console-bar') &&
          !document.querySelector('.gv-root')`
      )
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

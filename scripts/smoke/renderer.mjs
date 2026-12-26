/**
 * Desktop smoke, renderer: the console, the map, and the tab that says who it is.
 * Run in order by `scripts/smoke.mjs`, after the areas before it.
 */
import { copyOf as copy, isCopy } from '../../src/main/app/copyMatch.ts';
import {
  DEFAULT_PROBE,
  SHOWN_CELL,
  SMOKE_FONT_SIZE,
  capture,
  cdp,
  check,
  closeRoutePanel,
  copyRx,
  copyShape,
  copyWhole,
  ensureDiagnostics,
  evaluate,
  fail,
  focusPath,
  gone,
  hostSays,
  liveSockets,
  painted,
  paletteReady,
  peekAnswered,
  readUntil,
  shown,
  sleep,
  waitFor
} from './harness.mjs';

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
 * The pinned commands and the sections. The palette opens on Pinned, which
 * `internal.yaml` only starts: the pin on any row adds or removes a command,
 * per client, without rewriting the file. All of which is worth nothing if the
 * click does not survive the palette being closed, so that is what this drives.
 */
const readPinned = async () =>
  await evaluate(`
    (() => ({
      page: document.querySelector('.palette-sections [aria-current="true"]')?.dataset.section ?? '',
      sections: [...document.querySelectorAll('.palette-sections [data-section]')]
        .map((button) => button.dataset.section),
      commands: [...document.querySelectorAll('.palette li[data-command]')]
        .map((li) => li.dataset.command)
    }))()
  `);
const showSection = (section) =>
  evaluate(
    `(document.querySelector('.palette-sections [data-section="${section}"]')?.click(), true)`
  );

const atRest = await readPinned();
check(atRest.page === 'pinned', 'the palette opens on the pinned commands', atRest.page);
check(atRest.commands.includes('route'), 'which internal.yaml starts', atRest.commands);

/*
 * Every section has something in it, and a run of commands differing only in a
 * name (a tab side, a console palette) is one row that opens its choices.
 */
const empty = [];
for (const section of atRest.sections) {
  await showSection(section);
  const there = await readUntil(
    () => readPinned(),
    (now) => now.page === section
  );
  if (there.commands.length === 0) empty.push(section);
}
check(
  atRest.sections.length === 9 && empty.length === 0,
  'every section down the left lists commands',
  { sections: atRest.sections, empty }
);
await showSection('look');
await shown('.palette li[data-command="list:console"]');
await capture('smoke-palette-section.png', 'a palette section');
await evaluate(
  `(document.querySelector('.palette li[data-command="list:console"]').click(), true)`
);
await shown('.palette li[data-command="console:theme"]');
check(
  await evaluate(
    `document.querySelector('.palette li[data-command="console:theme"]')?.dataset.current === 'true'`
  ),
  'a list opens on its choices, with the one in force marked'
);
await showSection('pinned');
await shown('.palette li[data-command="route"]');

// The words somebody has, not the client's: the bug report is not under D for debug.
await evaluate(`
  (() => {
    const el = document.querySelector('.palette input');
    const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set;
    set.call(el, 'bug');
    el.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()
`);
const bug = await readUntil(
  () => readPinned(),
  (now) => now.commands[0] === 'debug:save'
);
check(bug.commands[0] === 'debug:save', 'typing "bug" lists the bug report first', bug.commands);
await capture('smoke-palette-search.png', 'a palette search');
await evaluate(`(document.querySelector('.palette .field-clear')?.click(), true)`);
await shown('.palette-sections');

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
 * click as well as after. So the wait is on the unpinning, the row gone from
 * the pinned ones, and the palette is asserted once that has actually happened.
 */
await waitFor(async () => !(await readPinned()).commands.includes('route'));
check(
  await evaluate(`!!document.querySelector('.palette')`),
  'unpinning a row does not run the command underneath it'
);
const unpinned = await readPinned();
check(
  !unpinned.commands.includes('route'),
  'an unpinned command leaves the pinned ones',
  unpinned.commands
);

// Closed and opened again: the pins are kept.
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
 * The palette being back is the positive control. "The row is not pinned"
 * is equally true of a palette that has not reopened, which is exactly the
 * state this used to sleep through.
 */
await shown('.palette');
const reopened = await readUntil(
  () => readPinned(),
  (reopened) => !reopened.commands.includes('route')
);
check(
  !reopened.commands.includes('route'),
  'and the client remembers it was unpinned',
  reopened.commands
);

// Typing still finds it, and the pin puts it back from wherever it was found.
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
// The row saying it is pinned, which is what the pinned ones below are read for.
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
  () => readPinned(),
  (repinned) => repinned.commands.includes('route')
);
check(repinned.commands.includes('route'), 'and pinning it again puts it back', repinned.commands);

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
let focusAfter = '';
for (let i = 0; i < 20; i += 1) {
  focusAfter = await focusPath();
  if (focusAfter === 'terminal') break;
  await sleep(100);
}
check(
  focusAfter === 'terminal',
  'focus returns to the terminal when the palette closes',
  focusAfter
);

// The rail takes no typed input, so opening it must not move focus at all.
await waitFor(async () => (await focusPath()) === 'terminal');
check(
  (await focusPath()) === 'terminal',
  'toggling the rail leaves focus in the terminal',
  await focusPath()
);

check(await ensureDiagnostics(), 'diagnostics cards can be shown for the readouts below');
// `?? ''` rather than a bare read: a missing element should fail one check, not
// abort the whole run with an uncaught error.
export const options = (
  await evaluate(`document.querySelector('.link-card')?.innerText ?? ''`)
).replace(/\s+/g, ' ');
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

// The opening painted to its bank row, the last but one, which the checks below look for.
await shown(`${SHOWN_CELL} .terminal-mark[data-mark="bank"]`);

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
 * Another player's gear swap is one row (`terminal.gearSwaps`): the lines the
 * host prints for its pieces are drawn as one, whose pieces open beside it.
 */
{
  const prompt = '\x1b[79D\x1b[K\x1b[1;32m[HP=98/MA=50]:\x1b[0m ';
  const over = (line) => `\x1b[0m\x1b[79D\x1b[K${line}\r\n${prompt}`;
  const pieces = [
    // An item the realm knows first, long enough that its name is under the pieces.
    ['binding of infinite malice', 'belt of the crimson flame'],
    ['shadowy ankh', 'sparkling pendant'],
    ['bloodlust drape', 'faded shawl']
  ];
  const lines = pieces.flatMap(([off, on]) => [`Zimmer removes ${off}!`, `Zimmer wears ${on}!`]);
  await hostSays(
    () =>
      liveSockets[0]?.write(
        Buffer.from(
          lines.map((line) => over(`\x1b[0;33m${line}`)).join('') +
            over('Zimmer kneels to meditate.'),
          'latin1'
        )
      ),
    /^Zimmer kneels to meditate\.$/,
    { prompt: true }
  );
  const swapRow = () =>
    evaluate(`
      JSON.stringify([...document.querySelectorAll('${SHOWN_CELL} .terminal-gear-swap')].map((row) => ({
        text: row.textContent,
        pieces: row.querySelector('button')?.textContent ?? ''
      })))
    `);
  const said =
    copy('terminal.gearSwap.resting.before', { player: 'Zimmer' }) +
    copy('terminal.gearSwap.pieces.many', { count: pieces.length }) +
    copy('terminal.gearSwap.resting.after');
  const rows = await readUntil(swapRow, (read) => JSON.parse(read)[0]?.text === said);
  check(
    JSON.parse(rows).length === 1 && JSON.parse(rows)[0].text === said,
    "another player's gear swap is one row that says what the set is for",
    rows
  );
  // Its words sit inside the row, which clips what does not.
  const fits = await evaluate(`
    (() => {
      const row = document.querySelector('${SHOWN_CELL} .terminal-gear-swap');
      const box = row.getBoundingClientRect();
      const words = row.querySelector('button').getBoundingClientRect();
      return JSON.stringify({ row: [box.top, box.bottom], words: [words.top, words.bottom] });
    })()
  `);
  const { row, words } = JSON.parse(fits);
  check(
    words[0] >= row[0] - 1 && words[1] <= row[1] + 1,
    'and its words are inside the row they are written on',
    fits
  );
  await capture('smoke-gear-swap.png', "another player's gear swap on one row");
  // The mouse itself: xterm listens for it under the row, and a `click()` never reaches it.
  // Moved onto it first, over two frames, which is when xterm looks for a link there.
  const [x, y] = await evaluate(`
    (() => {
      const box = document
        .querySelector('${SHOWN_CELL} .terminal-gear-swap button')
        .getBoundingClientRect();
      return [(box.left + box.right) / 2, (box.top + box.bottom) / 2];
    })()
  `);
  const mouse = { x, y, button: 'left', clickCount: 1 };
  await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x - 2, y });
  await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  await painted();
  await cdp('Input.dispatchMouseEvent', { type: 'mousePressed', ...mouse });
  await cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', ...mouse });
  await shown('.gear-swap-pieces');
  check(
    (await evaluate(`document.querySelectorAll('.reference-popover').length`)) === 0,
    'and a click on its pieces opens nothing printed under the row'
  );
  const listed = await evaluate(`document.querySelector('.gear-swap-pieces').textContent`);
  check(
    pieces.flat().every((piece) => listed.includes(piece)),
    'and its pieces open beside it, what came off and what went on',
    listed
  );
  await capture('smoke-gear-swap-pieces.png', 'the pieces of the gear swap');
  await evaluate(
    `(document.querySelector('.popover:has(.gear-swap-pieces) .card-close').click(), true)`
  );
  await gone('.gear-swap-pieces');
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

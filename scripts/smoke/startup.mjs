/**
 * Desktop smoke, startup: the profiles, the layout, the tab rail, focus, the options file and the theme, then the first connection.
 * Run in order by `scripts/smoke.mjs`, after the areas before it.
 */
import { copyOf as copy } from '../../src/main/app/copyMatch.ts';
import {
  PORT,
  SMOKE_FONT,
  capture,
  check,
  evaluate,
  focusPath,
  gone,
  luminanceOf,
  paletteReady,
  readUntil,
  shown,
  sleep,
  waitFor,
  writeConfig
} from './harness.mjs';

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

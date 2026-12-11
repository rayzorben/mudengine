/**
 * Desktop smoke, wire: line framing, the search, and what the parser feeds the HUD.
 * Run in order by `scripts/smoke.mjs`, after the areas before it.
 */
import { copyOf as copy, isCopy, sentence } from '../../src/main/app/copyMatch.ts';
import {
  CASE_BLIND,
  SESSION,
  SHOWN_LAYER,
  cdp,
  check,
  evaluate,
  focusPath,
  gone,
  jumpToLatest,
  paletteReady,
  readUntil,
  shown,
  sleep,
  waitFor
} from './harness.mjs';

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

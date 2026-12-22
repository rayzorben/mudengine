/**
 * Desktop smoke, windows: disconnecting, two characters, a character in its own window, a remount and the card desktop.
 * Run in order by `scripts/smoke.mjs`, after the areas before it.
 */
import fs from 'node:fs';
import zlib from 'node:zlib';
import path from 'node:path';
import {
  CDP_PORT,
  HOME,
  SESSION,
  alertMark,
  capture,
  cdp,
  check,
  consoleSize,
  copyRx,
  copyStem,
  drag,
  evaluate,
  focusPath,
  gone,
  liveSockets,
  log,
  painted,
  paletteReady,
  perSocket,
  readUntil,
  received,
  shown,
  sleep,
  stable,
  target,
  waitFor,
  wheelAt
} from './harness.mjs';
import { railWidthInGame } from './realm.mjs';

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
        // The character's own tabs: an away tab names a character in another window.
        `JSON.stringify([...document.querySelectorAll('.tab[data-session]')].map((t) => t.dataset.session))`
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

  /*
   * The tab keys (2026-12-21): the main window lists the character as away,
   * its back key brings it home, and the window key on a tab sends it out
   * again. Read off the main window, which is where the keys are.
   */
  const listed = async (selector, field) =>
    JSON.parse(
      await evaluate(
        `JSON.stringify([...document.querySelectorAll('${selector}')].map((t) => t.dataset.${field}))`
      )
    );
  const awayTabs = () => listed('[data-away-tab]', 'awayTab');
  const press = (selector) =>
    evaluate(`(() => {
      const key = document.querySelector('${selector}');
      if (key) key.click();
      return !!key;
    })()`);
  const away = await readUntil(awayTabs, (ids) => ids.length === 1);
  check(
    away.length === 1 && away[0] === popOutTabs[0],
    'the main window lists it as in a window of its own',
    JSON.stringify({ away, popOutTabs })
  );
  await press('[data-away-tab] [data-place-key="back"]');
  await waitFor(async () => (await pages()).length === 1);
  check((await pages()).length === 1, "the away tab's back key closes its window");
  const backHome = await readUntil(
    () => listed('.tab[data-session]', 'session'),
    (tabs) => tabs.length === tabsBefore.length
  );
  check(
    backHome.length === tabsBefore.length && (await awayTabs()).length === 0,
    'and the character has its tab in the main window again',
    JSON.stringify({ tabsBefore, backHome })
  );
  await press('.tab[data-session] [data-place-key="ownWindow"]');
  await waitFor(async () => (await pages()).length === 2);
  check((await pages()).length === 2, "a tab's window key opens a window of its own");
  check(
    liveSockets.length === socketsBefore,
    'and the keys touched no socket',
    `${socketsBefore} -> ${liveSockets.length}`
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
  const homeTabs = () => listed('.tab[data-session]', 'session');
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

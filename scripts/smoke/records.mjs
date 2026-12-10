/**
 * Desktop smoke, records: the screenshot, the session log, the debug window and the backscroll copy.
 * Run in order by `scripts/smoke.mjs`, after the areas before it.
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  LOG_DIR,
  SESSION,
  boxOf,
  capture,
  check,
  copyRx,
  drag,
  evaluate,
  hostSays,
  liveSockets,
  paletteReady,
  pkg,
  readUntil,
  received,
  sentSince,
  shown,
  waitFor,
  wheelAt
} from './harness.mjs';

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

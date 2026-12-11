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
import { judgeFailures } from './lib/smoke-baseline.mjs';
import {
  appErr,
  appOut,
  askAppToQuit,
  check,
  clientSocket,
  evaluate,
  failedNames,
  failures,
  keepOpen,
  killApp,
  server,
  signalledPid,
  sleep,
  ws
} from './smoke/harness.mjs';

/*
 * One app, one fake host, one run: each area reads the state the ones before
 * it left (the session, the cards, the rail), so they run in this order and
 * never alone. Imported one at a time, since two modules with a top-level
 * await may otherwise run side by side.
 */
const AREAS = [
  'startup',
  'wire',
  'renderer',
  'route',
  'railCards',
  'rail',
  'settings',
  'play',
  'realm',
  'console',
  'records',
  'windows'
];
for (const area of AREAS) {
  console.log(`\n-- ${area}`);
  await import(`./smoke/${area}.mjs`);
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

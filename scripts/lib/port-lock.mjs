/**
 * One harness per debugging port on this machine, whichever checkout it runs
 * from. A second run on the same port attaches to the first one's Electron and
 * both read a home neither of them wiped, so a second run waits here until
 * the first exits. `mudengine-verify` › `parts/harnesses.md` › *One harness
 * per debugging port on the machine*.
 *
 * The lock is a pid file in the system temp directory (`pid-lock.mjs`).
 */
import os from 'node:os';
import path from 'node:path';

import { releaseLock, takeLock } from './pid-lock.mjs';

const POLL_MS = 2000;

/**
 * Holds `port` for this process until it exits, waiting while a live process
 * holds it. `label` names the harness in what it prints.
 */
export async function holdPort(port, label) {
  const file = path.join(os.tmpdir(), `mudengine-harness-${port}.lock`);
  let said = false;
  for (let lock = takeLock(file); !lock.held; lock = takeLock(file)) {
    if (!said) {
      console.log(`${label}: waiting for pid ${lock.owner}, which holds port ${port}`);
      said = true;
    }
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
  // A run killed by a signal leaves the file behind, and the pid test in
  // `takeLock` takes it; the harnesses' own signal handlers end in `exit` and
  // remove it.
  process.on('exit', () => releaseLock(file));
}

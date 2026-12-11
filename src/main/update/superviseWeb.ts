/**
 * `supervise` given a real machine: the client as a child of this process
 * with its terminal, `/health` asked where the web host listens, and the two
 * signals that end a client passed on. The image's start file calls this
 * (`main/boot.ts`); `docker stop` reaches the client through it.
 */
import { spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';

import { homeRoot, platformUserData } from '../app/home';
import { HEALTH_OK, healthUrl } from '../host/web/port';
import { SHELL } from '../../shared/update';
import { supervise, type Child } from './supervise';
import { INSTALLED_ENV, SHELL_ENV, updateLayout } from '../app/updateLayout';

/**
 * How long one ask of `/health` may go unanswered: it answers from memory.
 * Here and not in `internal.yaml`, with `supervise.ts`'s two: the start file
 * runs before the home's settings are read (2026-12-01).
 */
const HEALTH_TIMEOUT_MS = 2_000;

/** Runs the web host under the start file. `installedMain` is the installed `out/main/index.js`. */
export function superviseWeb(installedMain: string): Promise<number> {
  const env = process.env;
  const home = homeRoot(env, platformUserData(process.platform, env, os.homedir(), 'mudengine'));
  const url = healthUrl(env);
  const childEnv = {
    ...env,
    [SHELL_ENV]: String(SHELL),
    // `out/main/index.js` is two folders below the installed directory.
    [INSTALLED_ENV]: path.resolve(path.dirname(installedMain), '..', '..')
  };

  return supervise({
    layout: updateLayout(home.root),
    shell: SHELL,
    installedMain,
    start: (entry): Child => {
      /*
       * In a process group of its own. Ctrl-C in a terminal goes to the whole
       * foreground group, so the client would get it once from the terminal
       * and once passed on from here, and its second signal is the one that
       * leaves without waiting for the teardown to be said.
       */
      const child = spawn(process.execPath, [entry], {
        stdio: 'inherit',
        env: childEnv,
        detached: true
      });
      return {
        exited: new Promise((resolve) => {
          child.once('exit', (code) => resolve(code));
          // Could not be started at all: the same as leaving at once with a failure.
          child.once('error', (error) => {
            console.error(`update: ${entry} could not be started.`, error);
            resolve(1);
          });
        }),
        kill: (signal) => void child.kill(signal)
      };
    },
    healthy:
      url === null
        ? null
        : () =>
            fetch(url, { signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS) })
              // The client's own word: another program on the port answers something else.
              .then(async (response) => response.ok && (await response.text()).trim() === HEALTH_OK)
              // Not listening yet.
              .catch(() => false),
    wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    onSignal: (handler) => {
      for (const signal of ['SIGINT', 'SIGTERM'] as const) {
        process.on(signal, () => handler(signal));
      }
    },
    log: (text) => console.warn(`update: ${text}.`)
  });
}

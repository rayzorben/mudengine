/**
 * The start file, what `package.json` names: it picks the build to run and
 * imports it. The installed program's own build is `./index`; a downloaded
 * one is under the home (`update/startChoice.ts`). Nothing of the client is
 * imported before the choice. An installed desktop program chooses, and so
 * does the image's web host, which runs its build as a child so it can be
 * started again (`update/supervise.ts`). A checkout runs its own build.
 *
 * Nothing here waits on Electron's `ready`: a top-level await of it never
 * resolves, measured 2026-12-01.
 */
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { homeRoot } from './app/home';
import { chooseStart, giveUpOn } from './update/startChoice';
import { BUILD_MAIN, SELF_UPDATE_ENV, SHELL_ENV, updateLayout } from './update/updateLayout';
import { SHELL } from '../shared/update';
import { errorMessage } from '../shared/values';

const web = (process.env['MUDENGINE_WEB'] ?? '').trim() === '1';
const app =
  !web && typeof process.versions['electron'] === 'string' ? (await import('electron')).app : null;

if (web && (process.env[SELF_UPDATE_ENV] ?? '').trim() === '1') {
  // The image's web host: its build is a child process, so it can be started again on another.
  const { superviseWeb } = await import('./update/superviseWeb');
  const here = path.dirname(fileURLToPath(import.meta.url));
  process.exit(await superviseWeb(path.join(here, 'index.js')));
} else if (app === null || !app.isPackaged) {
  await import('./index');
} else {
  process.env[SHELL_ENV] = String(SHELL);
  const layout = updateLayout(homeRoot(process.env, app.getPath('userData')).root);
  const choice = chooseStart(layout, { shell: SHELL, host: 'electron' });
  if (choice.why !== null) console.warn(`update: ${choice.why}; starting the installed build.`);
  if (choice.dir === null) {
    await import('./index');
  } else {
    try {
      await import(pathToFileURL(path.join(choice.dir, BUILD_MAIN)).href);
    } catch (error) {
      /*
       * Part of the build may have run, so the installed one cannot be
       * imported over it. The build is recorded as failed and the program
       * starts again, which reads that and runs its own.
       */
      console.error(`update: the build in ${choice.dir} did not load.`, error);
      giveUpOn(layout, path.basename(choice.dir), `it did not load (${errorMessage(error)})`);
      app.relaunch();
      app.exit(1);
    }
  }
}

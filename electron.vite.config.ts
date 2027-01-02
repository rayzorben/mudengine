import { resolve } from 'node:path';
import { defineConfig, externalizeDepsPlugin } from 'electron-vite';
import react from '@vitejs/plugin-react';

import { artSecret as readArtSecret } from './scripts/lib/art-key.mjs';
import { buildStamp } from './scripts/lib/build-stamp.mjs';
import { bundleSizePlugin } from './scripts/lib/bundle-size.mjs';
import { picturesListPlugin } from './scripts/lib/pictures-list.mjs';
import { ssh2Plugin } from './scripts/lib/ssh2-module.mjs';
import { PICTURE_FOLDERS, PICTURES_FILE } from './src/shared/update';
import { yamlPlugin } from './scripts/lib/yaml-module.mjs';

const shared = resolve('src/shared');

/** Which commit main and the window were built from (`src/shared/build.ts`). */
const stamp = { __BUILD_STAMP__: JSON.stringify(buildStamp(resolve('.'))) };

/**
 * The art server's registration secret, main only, from the environment the
 * build runs in or the machine's secret file (`scripts/lib/art-key.mjs`,
 * `main/art/buildSecret.ts`). Never in the repository, and never in the
 * window's bundle.
 */
const artSecret = { __ART_BUILD_SECRET__: JSON.stringify(readArtSecret() ?? '') };

/**
 * Bundled rather than externalised.
 *
 * Electron's ESM loader cannot pre-parse an external dependency of either
 * shape from the built main chunk. `yaml` fails with a TypeError inside
 * `cjsPreparseModuleExports` before any of our code runs; `mdb-reader` is
 * `"type": "module"` and died with *"require() of ES Module … not
 * supported"* the moment anybody chose an Access realm — which read as the
 * client refusing their database, and left them on the shipped realm.
 *
 * Both are pure JavaScript with no native component, so inlining them costs a
 * few kilobytes and removes the runtime resolution entirely.
 *
 * `iconv-lite` is bundled for another reason: a downloaded build runs from the
 * home (`src/main/boot.ts`), where no `node_modules` is beside it, so main may
 * import nothing by name but Node and Electron (`buildLayout.test.ts`).
 * `ssh2` is too, through `ssh2Plugin`.
 */
const BUNDLED = ['yaml', 'mdb-reader', 'iconv-lite', 'ssh2'];

/**
 * Comments do not ship.
 *
 * The main and preload chunks are not minified by default, so every comment in
 * `src/` went into `app.asar` verbatim — and in this repository the comments
 * are the documentation: the evidence for a pattern is the *capture*, pasted in
 * beside it. Which meant a released build carried live `who` and party
 * listings naming this developer's characters and other real players, and the
 * hostname of a private server, in a file handed to strangers. Found by
 * grepping the built `app.asar` for a character name on 2026-09-02.
 *
 * **`build.minify` is the lever, not the `esbuild` block.** Two settings were
 * tried and measured before this one: `legalComments: 'none'` governs only
 * licence banners, and `esbuild.minifyWhitespace` is ignored — Vite's `esbuild`
 * options configure the per-module *transform*, and minification is a separate
 * step it does not reach. Both built clean and both still shipped every one of
 * those listings, which is why the measurement is written down here: the way to
 * check this is to grep the built `out/main/index.js`, not to read the config.
 *
 * **`minifyIdentifiers` and `minifySyntax` stay off, and that is not a
 * preference — it is what the smoke harness measured.** Letting esbuild rename
 * identifiers in the window broke the client: 8 checks failed and the run hung,
 * against 663 of 663 passing on the same tree with minification off (2026-09-02,
 * two runs in worktrees differing in this file alone). The tab showed the name
 * the *server* gave rather than the one the profile gives, the diagnostics cards
 * came up visible, the theme was not remembered and the terminal's search found
 * nothing. Renaming is not safe here and the reason has not been chased down;
 * whitespace alone is, and whitespace alone is what removes a comment.
 *
 * Keeping the names has a second payment: a stack trace out of a packaged build
 * still says `CommandQueue` and `resolveProfile` rather than `t` and `e`. This
 * client's console output is how it explains itself (`notice()` writes to
 * stdout for exactly that reason).
 *
 * What is saved anyway is real: main 1,619 kB → 954 kB, the window's script
 * 2,012 kB → 1,381 kB and its stylesheet 217 kB → 81 kB. About 1.4 MB of prose
 * was in every install.
 *
 * Licence notices ride with the distribution rather than inside the
 * executable: the two dependencies actually bundled are `yaml` (ISC) and
 * `mdb-reader` (MIT), and the repository ships its own LICENCE.
 *
 * It is a *build* setting rather than an instruction to write fewer comments.
 * The alternative was editing ninety comments to launder the evidence out of
 * them, which would cost the thing that makes them worth having.
 */
const stripComments = {
  esbuild: {
    minifyIdentifiers: false,
    minifySyntax: false,
    legalComments: 'none',
    // A case clause the switch already has is dead code tsc does not report.
    logOverride: { 'duplicate-case': 'error' }
  }
} as const;

/**
 * Each build's limit on its JavaScript, in kB as the build prints sizes,
 * checked by `bundleSizePlugin` (Vite's own check skips main and preload).
 *
 * Main and the window get about half again what they measure (main 2,965 kB,
 * `index.js` being 2,400 kB of it, and the window 2,391 kB on 2026-10-16, todo
 * 150; the window again at 3,621 kB on 2026-12-06, when the exit compass map
 * took it past 3,600 by two months' ordinary growth; main again at 4,402 kB on
 * 2026-12-09), so ordinary growth is
 * quiet and a dependency bundled by accident, or
 * the comment stripping above coming undone, puts the build over its limit. Preload is the
 * security boundary and measures 15 kB, so 100 kB means something is wrong
 * there. Desktop reads the window off the disk and web mode serves it
 * `immutable`, so splitting heavy screens off the first frame is not worth
 * its cost yet. The breakdown is in `mudengine-verify` › *Each build has a
 * size limit*.
 */
const CHUNK_LIMIT_KB = { main: 6600, preload: 100, renderer: 5400 } as const;

export default defineConfig({
  main: {
    ...stripComments,
    define: { ...stamp, ...artSecret },
    plugins: [
      externalizeDepsPlugin({ exclude: BUNDLED }),
      ssh2Plugin(),
      yamlPlugin(),
      bundleSizePlugin('main', CHUNK_LIMIT_KB.main)
    ],
    resolve: { alias: { '@shared': shared, '@main': resolve('src/main') } },
    build: {
      minify: 'esbuild',
      rollupOptions: {
        input: {
          // What `package.json` names: it picks the build to run (`src/main/boot.ts`).
          boot: resolve('src/main/boot.ts'),
          index: resolve('src/main/index.ts'),
          // A worker thread's own entry, beside `index.js` (`app/simulatorPool.ts`).
          simulatorWorker: resolve('src/main/app/simulatorWorker.ts'),
          // The art server's registration proof of work (`art/proofOfWork.ts`).
          artWorker: resolve('src/main/art/artWorker.ts'),
          // The route worker: the lap index's legs (`world/LapPlanner.ts`).
          lapWorker: resolve('src/main/world/lapWorker.ts'),
          // The hunting planner's workers: lairs priced and gear searched (`world/huntPool.ts`).
          huntWorker: resolve('src/main/world/huntWorker.ts')
        }
      }
    }
  },
  preload: {
    ...stripComments,
    plugins: [externalizeDepsPlugin(), bundleSizePlugin('preload', CHUNK_LIMIT_KB.preload)],
    resolve: { alias: { '@shared': shared } },
    build: {
      minify: 'esbuild',
      rollupOptions: { input: { index: resolve('src/preload/index.ts') } }
    }
  },
  renderer: {
    ...stripComments,
    define: stamp,
    root: resolve('src/renderer'),
    plugins: [
      react(),
      yamlPlugin(),
      bundleSizePlugin('renderer', CHUNK_LIMIT_KB.renderer),
      picturesListPlugin(resolve('src/renderer/public'), PICTURE_FOLDERS, PICTURES_FILE)
    ],
    resolve: { alias: { '@shared': shared, '@renderer': resolve('src/renderer/src') } },
    build: {
      minify: 'esbuild',
      rollupOptions: { input: { index: resolve('src/renderer/index.html') } }
    }
  }
});

/**
 * Where the client keeps downloaded builds, under the home: `updates/`. One
 * statement of it for the start file, which reads it before anything else
 * runs, and the updater, which writes it.
 */
import path from 'node:path';

import { LOCK_FILE } from '../app/homeLock';

export interface UpdateLayout {
  dir: string;
  /** `{ commit }`: the build the next start runs. Absent: the installed program's own. */
  current: string;
  /** `{ commit, pid }`: a downloaded build is starting and has not drawn a window yet. */
  starting: string;
  /** `{ commit }`: the build whose last start did not finish. */
  failed: string;
  /** The channel's last answer, kept so a restart offers a build without asking again. */
  state: string;
  log: string;
  builds: string;
  /** Pictures a build wants that the installed program lacks, each named by its hash. */
  pictures: string;
  build(commit: string): string;
  /** The home's own lock (`app/homeLock.ts`): the pid of the client running on it. */
  homeLock: string;
}

/** A line of `update.log`: when, then what. One form for the start file and the updater. */
export function updateLogLine(text: string, at: Date = new Date()): string {
  return `${at.toISOString()} ${text}\n`;
}

/** A build's own entry, from its directory. */
export const BUILD_MAIN = path.join('out', 'main', 'index.js');
/** Where a build keeps its renderer, from its directory. */
export const BUILD_RENDERER = path.join('out', 'renderer');
/** The manifest a build came with, written last: a directory holding it is whole. */
export const BUILD_FACTS = 'build.json';
/** `MUDENGINE_SHELL`: the start file's `SHELL`, said to the build it starts. */
export const SHELL_ENV = 'MUDENGINE_SHELL';
/**
 * `MUDENGINE_SELF_UPDATE=1`: the web host updates itself, which only an
 * installed one is asked to do. The image sets it; a checkout served with
 * `npm run web` does not.
 */
export const SELF_UPDATE_ENV = 'MUDENGINE_SELF_UPDATE';
/** `MUDENGINE_INSTALLED`: the installed web host's own directory, said to the build it starts. */
export const INSTALLED_ENV = 'MUDENGINE_INSTALLED';
/**
 * What the web host leaves with to be started again. The start file is its
 * parent there and starts the chosen build on this code alone, so a restart
 * works under any restart policy, and under none. 75 is `EX_TEMPFAIL`.
 */
export const RESTART_EXIT = 75;

export function updateLayout(homeRoot: string): UpdateLayout {
  const dir = path.join(homeRoot, 'updates');
  const builds = path.join(dir, 'builds');
  return {
    dir,
    current: path.join(dir, 'current.json'),
    starting: path.join(dir, 'starting.json'),
    failed: path.join(dir, 'failed.json'),
    state: path.join(dir, 'state.json'),
    log: path.join(dir, 'update.log'),
    builds,
    pictures: path.join(dir, 'pictures'),
    build: (commit) => path.join(builds, commit),
    homeLock: path.join(homeRoot, LOCK_FILE)
  };
}

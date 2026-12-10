/**
 * Which build a start runs: the one `current.json` names, when it is whole,
 * runs on this installed program and did not fail its last start. Otherwise
 * the installed program's own. Decided by the start file (`main/boot.ts`)
 * before any of the client is loaded.
 */
import fs from 'node:fs';
import path from 'node:path';

import { isAlive } from '../app/alive';
import { readPid } from '../app/homeLock';
import { asUpdateManifest, type UpdateHost, type UpdateManifest } from '../../shared/update';
import { forget, readCommit, readStarting, writeCommit, writeStarting } from './pointers';
import { BUILD_FACTS, BUILD_MAIN, updateLogLine, type UpdateLayout } from '../app/updateLayout';

export interface StartChoice {
  /** The downloaded build's directory, or null for the installed program's own. */
  dir: string | null;
  /** Why a named build is not the one starting, or null. */
  why: string | null;
}

export interface StartDeps {
  pid: number;
  alive(pid: number): boolean;
}

/** The installed program a start file belongs to. */
export interface InstalledProgram {
  /** Its `SHELL`. */
  shell: number;
  host: UpdateHost;
}

/** The manifest the build in a directory came with, or null when it is not a whole build. */
function factsOf(dir: string): UpdateManifest | null {
  try {
    const facts = asUpdateManifest(
      JSON.parse(fs.readFileSync(path.join(dir, BUILD_FACTS), 'utf8'))
    );
    return fs.existsSync(path.join(dir, BUILD_MAIN)) ? facts : null;
  } catch {
    // No facts file: the download never finished, or the directory was removed.
    return null;
  }
}

/** Why the installed program cannot start a build, or null when it can. */
function unfit(
  commit: string,
  facts: UpdateManifest | null,
  program: InstalledProgram
): string | null {
  if (facts === null) return `build ${commit} is not whole on disk`;
  if (facts.shell > program.shell) return `build ${commit} needs a newer installed program`;
  // A home the desktop also used may hold a build from before the web host ran one.
  if (!facts.hosts.includes(program.host)) return `build ${commit} does not run on ${program.host}`;
  return null;
}

/**
 * Into `update.log`, written here and now: the start file runs before
 * anything that could record it, and a build set aside at a start is the
 * "why" behind what the window says later.
 */
export function noteStart(layout: UpdateLayout, text: string): void {
  fs.mkdirSync(layout.dir, { recursive: true });
  fs.appendFileSync(layout.log, updateLogLine(text));
}

export function chooseStart(
  layout: UpdateLayout,
  program: InstalledProgram,
  deps: StartDeps = { pid: process.pid, alive: isAlive }
): StartChoice {
  const commit = readCommit(layout.current);
  if (commit === null) return { dir: null, why: null };
  const another = (pid: number | null): boolean =>
    pid !== null && pid !== deps.pid && deps.alive(pid);

  const starting = readStarting(layout.starting);
  if (starting !== null && starting.commit === commit) {
    /*
     * A second launch while the first is still coming up reads the first's
     * mark. It starts the same build and is turned away at the instance lock;
     * judging the build failed here would take it from a client that is fine.
     */
    if (another(starting.pid)) return { dir: layout.build(commit), why: null };
    // The last start of it never drew a window, so it is not started again.
    giveUpOn(layout, commit, 'it did not finish starting last time');
    return { dir: null, why: `build ${commit} did not finish starting last time` };
  }

  const dir = layout.build(commit);
  const why = unfit(commit, factsOf(dir), program);
  if (why !== null) {
    noteStart(layout, `${why}; the installed build starts and the choice is dropped`);
    forget(layout.current);
    return { dir: null, why };
  }
  /*
   * A client already holds the home, so this launch will be turned away. It
   * leaves no mark: nothing would take it off again, and the next real start
   * would read it as a build that failed (a second launch after choosing an
   * update, with the first client still running, is the ordinary case).
   */
  if (another(readPid(layout.homeLock))) return { dir, why: null };
  writeStarting(layout.starting, { commit, pid: deps.pid });
  return { dir, why: null };
}

/** A build that did not start: recorded as failed, so the next start is the installed program's. */
export function giveUpOn(layout: UpdateLayout, commit: string, why: string): void {
  noteStart(layout, `build ${commit} is set aside: ${why}; the installed build starts`);
  writeCommit(layout.failed, commit);
  forget(layout.current);
  forget(layout.starting);
}

/**
 * The web host started by its start file, as a child process, so it can be
 * started again on another build: a process cannot import a second build over
 * the first. The start file stays, picks the build (`startChoice.ts`), starts
 * it, and starts the next when the child leaves with `RESTART_EXIT`. It also
 * judges a downloaded build itself: one that stops before `/health` answers is
 * set aside there and then, and the installed build is started in its place.
 */
import path from 'node:path';

import { readPid, releaseLock } from '../app/homeLock';
import { forget, readStarting } from './pointers';
import { chooseStart, giveUpOn, noteStart } from './startChoice';
import { BUILD_MAIN, RESTART_EXIT, type UpdateLayout } from '../app/updateLayout';

/** A started client, as much of it as the start file needs. */
export interface Child {
  /** Resolves once with the code it left with, or null when a signal ended it. */
  exited: Promise<number | null>;
  kill(signal: NodeJS.Signals): void;
}

export interface SuperviseDeps {
  layout: UpdateLayout;
  shell: number;
  /** The installed build's own entry. */
  installedMain: string;
  start(entry: string): Child;
  /** One ask of `/health`, or null where the port is not known (`MUDENGINE_PORT=0`). */
  healthy: (() => Promise<boolean>) | null;
  wait(ms: number): Promise<void>;
  /** Called with a handler for the signals that end the client; they are passed to the child. */
  onSignal(handler: (signal: NodeJS.Signals) => void): void;
  log(text: string): void;
}

/**
 * How often `/health` is asked while a downloaded build comes up. This and
 * the next are the start file's own and not in `internal.yaml`: it runs
 * before the home's settings are read, as `src/shared/` keeps its own
 * (2026-12-01).
 */
const HEALTH_EVERY_MS = 1_000;
/**
 * How many asks before the start file stops judging. The image's own health
 * check allows a start 20 seconds; two minutes covers a first start that
 * converts a world database. Past it the mark stays for a tab to take off.
 */
const HEALTH_ASKS = 120;

/** Runs the client until it leaves for good, and answers the code to leave with. */
export async function supervise(deps: SuperviseDeps): Promise<number> {
  const { layout } = deps;
  let child: Child | null = null;
  let stopping = false;
  deps.onSignal((signal) => {
    stopping = true;
    child?.kill(signal);
  });
  forgetOwnLock(deps);

  for (;;) {
    const choice = chooseStart(layout, { shell: deps.shell, host: 'web' });
    if (choice.why !== null) deps.log(`${choice.why}; starting the installed build`);
    const commit = choice.dir === null ? null : path.basename(choice.dir);
    child = deps.start(
      choice.dir === null ? deps.installedMain : path.join(choice.dir, BUILD_MAIN)
    );

    const gone = { yes: false };
    const exited = child.exited.then((code) => {
      gone.yes = true;
      return code;
    });
    // The installed build is not judged: there is nothing to go back to.
    let cameUp = commit === null;
    for (
      let asks = 0;
      !cameUp && !gone.yes && deps.healthy !== null && asks < HEALTH_ASKS;
      asks += 1
    ) {
      await Promise.race([exited, deps.wait(HEALTH_EVERY_MS)]);
      if (!gone.yes && (await deps.healthy())) cameUp = true;
    }
    if (cameUp) takeOffMark(layout);
    else if (!gone.yes && deps.healthy !== null) {
      noteStart(
        layout,
        `build ${commit} has not answered in ${(HEALTH_ASKS * HEALTH_EVERY_MS) / 1000}s and is no longer watched; a tab that draws takes its mark off`
      );
    }
    const code = await exited;
    /*
     * Whether it started: it answered here, or its mark is gone, which a tab
     * drawing takes off (`Updater.started`). No mark at all is a launch that
     * was going to be turned away, and that is not the build's failure either.
     */
    const started = cameUp || readStarting(layout.starting)?.commit !== commit;

    if (stopping) {
      // Stopped from outside while it was coming up, which is not a build that failed.
      takeOffMark(layout);
      return code ?? 0;
    }
    if (commit !== null && !started) {
      giveUpOn(layout, commit, `it stopped before it answered (exit ${code ?? 'by a signal'})`);
      deps.log(`build ${commit} stopped before it answered; starting the installed build`);
      continue;
    }
    if (code === RESTART_EXIT) {
      noteStart(layout, 'the client asked to be started again');
      continue;
    }
    return code ?? 1;
  }
}

/**
 * A home lock that names the start file's own pid is removed before the first
 * start. The start file holds no home, so the lock is one a client left under
 * this pid: in a container, an image whose client was pid 1 and was killed.
 * The child reads that pid as a running client and is turned away at every
 * start (the OCI instance, 2026-12-01). Only images built before that day
 * leave one; remove this once none is deployed.
 */
function forgetOwnLock({ layout, log }: SuperviseDeps): void {
  if (readPid(layout.homeLock) !== process.pid) return;
  const text = `the home lock named this start file (pid ${process.pid}), which holds no home, and was removed`;
  noteStart(layout, text);
  log(text);
  releaseLock(layout.homeLock, process.pid);
}

/** The start file's own mark comes off once it knows how the start went. */
function takeOffMark(layout: UpdateLayout): void {
  if (readStarting(layout.starting)?.pid === process.pid) forget(layout.starting);
}

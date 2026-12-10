import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { UpdateHost } from '../../../shared/update';
import { forget, readCommit, readStarting, writeCommit } from '../pointers';
import { supervise, type Child } from '../supervise';
import { BUILD_MAIN, RESTART_EXIT, updateLayout, type UpdateLayout } from '../../app/updateLayout';
import { buildOnDisk } from './buildOnDisk';

const A = 'a'.repeat(40);
const INSTALLED = path.join('/opt', 'mudengine', 'out', 'main', 'index.js');

/** One run of the client, as the test scripts it. */
interface Run {
  /** Whether `/health` answers while this run is up. */
  healthy: boolean;
  /** The code it leaves with by itself. A signal sent to it makes it leave with 0. */
  code: number;
  /**
   * When it leaves by itself: as soon as it starts, once `/health` has answered
   * for it, after so many of the start file's waits, or only when signalled.
   */
  leaves: 'atOnce' | 'onceHealthy' | 'onSignal' | { afterWaits: number };
}

describe('the web host under its start file', () => {
  let layout: UpdateLayout;
  let started: string[];
  let logged: string[];
  let signal: (signal: NodeJS.Signals) => void;

  /** Runs `supervise` over scripted runs of the client and answers what it left with. */
  function run(runs: Run[], healthAsked = true): Promise<number> {
    let current: { run: Run; leave(code: number): void; waits: number } | null = null;
    return supervise({
      layout,
      shell: 1,
      installedMain: INSTALLED,
      start: (entry): Child => {
        started.push(entry);
        const scripted = runs.shift();
        if (scripted === undefined) throw new Error(`a run nobody scripted: ${entry}`);
        let leave: (code: number) => void = () => undefined;
        const exited = new Promise<number | null>((resolve) => {
          leave = resolve;
        });
        current = { run: scripted, leave, waits: 0 };
        if (scripted.leaves === 'atOnce') leave(scripted.code);
        return { exited, kill: () => leave(0) };
      },
      healthy: healthAsked
        ? () => {
            const now = current;
            if (now === null) return Promise.resolve(false);
            // Queued before the answer is read, so it leaves just after it is seen up.
            if (now.run.healthy && now.run.leaves === 'onceHealthy') {
              queueMicrotask(() => now.leave(now.run.code));
            }
            return Promise.resolve(now.run.healthy);
          }
        : null,
      wait: () => {
        const now = current;
        if (now !== null && typeof now.run.leaves === 'object') {
          now.waits += 1;
          if (now.waits >= now.run.leaves.afterWaits) now.leave(now.run.code);
        }
        return Promise.resolve();
      },
      onSignal: (handler) => {
        signal = handler;
      },
      log: (text) => logged.push(text)
    });
  }

  /** A whole build on disk, chosen for the next start. */
  function choose(commit: string, hosts: UpdateHost[] = ['electron', 'web']): void {
    buildOnDisk(layout, commit, { hosts });
    writeCommit(layout.current, commit);
  }

  beforeEach(() => {
    layout = updateLayout(fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-supervise-')));
    started = [];
    logged = [];
  });
  afterEach(() => {
    fs.rmSync(path.dirname(layout.dir), { recursive: true, force: true });
  });

  it('runs the installed build and leaves with its code', async () => {
    expect(await run([{ healthy: true, code: 3, leaves: 'atOnce' }])).toBe(3);
    expect(started).toEqual([INSTALLED]);
  });

  it('removes a home lock that names the start file before the first start', async () => {
    fs.writeFileSync(layout.homeLock, `${process.pid}\n`);
    expect(await run([{ healthy: true, code: 0, leaves: 'atOnce' }])).toBe(0);
    expect(started).toEqual([INSTALLED]);
    expect(fs.existsSync(layout.homeLock)).toBe(false);
    expect(logged.join('\n')).toContain('home lock named this start file');
    expect(fs.readFileSync(layout.log, 'utf8')).toContain('home lock named this start file');
  });

  it("leaves another process's home lock where it is", async () => {
    fs.writeFileSync(layout.homeLock, `${process.pid + 1}\n`);
    expect(await run([{ healthy: true, code: 0, leaves: 'atOnce' }])).toBe(0);
    // The client was started, so the start file had its chance at the lock.
    expect(started).toEqual([INSTALLED]);
    expect(fs.readFileSync(layout.homeLock, 'utf8')).toBe(`${process.pid + 1}\n`);
  });

  it('starts the chosen build when the client asks to be started again', async () => {
    const leaving = run([
      // The installed build runs, an update is chosen, and Restart Now is pressed.
      { healthy: true, code: RESTART_EXIT, leaves: 'atOnce' },
      { healthy: true, code: 0, leaves: 'onceHealthy' }
    ]);
    choose(A);
    expect(await leaving).toBe(0);
    expect(started).toEqual([INSTALLED, path.join(layout.build(A), BUILD_MAIN)]);
    // It answered `/health`, so its mark came off and it is still the chosen build.
    expect(readStarting(layout.starting)).toBeNull();
    expect(readCommit(layout.current)).toBe(A);
    expect(readCommit(layout.failed)).toBeNull();
    expect(fs.readFileSync(layout.log, 'utf8')).toContain('asked to be started again');
  });

  it('sets aside a build that stops before it answers, and starts the installed one', async () => {
    choose(A);
    const code = await run([
      { healthy: false, code: 1, leaves: { afterWaits: 2 } },
      { healthy: true, code: 0, leaves: 'atOnce' }
    ]);
    expect(code).toBe(0);
    expect(started).toEqual([path.join(layout.build(A), BUILD_MAIN), INSTALLED]);
    expect(readCommit(layout.failed)).toBe(A);
    expect(readCommit(layout.current)).toBeNull();
    expect(logged.join('\n')).toContain('stopped before it answered');
  });

  it('does not judge a build it is told to stop while it comes up', async () => {
    choose(A);
    const leaving = run([{ healthy: false, code: 0, leaves: 'onSignal' }]);
    // `docker stop` before the build has answered: passed on, and it leaves cleanly.
    signal('SIGTERM');
    expect(await leaving).toBe(0);
    expect(started).toHaveLength(1);
    expect(readCommit(layout.failed)).toBeNull();
    expect(readCommit(layout.current)).toBe(A);
    expect(readStarting(layout.starting)).toBeNull();
  });

  it('sets aside a build that stops with its mark still on, where the port cannot be asked', async () => {
    choose(A);
    const code = await run(
      [
        { healthy: false, code: 1, leaves: 'atOnce' },
        { healthy: false, code: 0, leaves: 'atOnce' }
      ],
      false
    );
    expect(code).toBe(0);
    expect(started).toEqual([path.join(layout.build(A), BUILD_MAIN), INSTALLED]);
    expect(readCommit(layout.failed)).toBe(A);
  });

  it('does not set aside a build whose mark a tab took off, however it leaves later', async () => {
    choose(A);
    // `/health` never answers here (a bind this machine cannot ask), and a tab draws.
    const leaving = run([{ healthy: false, code: 1, leaves: { afterWaits: 3 } }]);
    forget(layout.starting);
    expect(await leaving).toBe(1);
    expect(started).toHaveLength(1);
    expect(readCommit(layout.failed)).toBeNull();
    expect(readCommit(layout.current)).toBe(A);
  });

  it('sets aside a build that asks to be started again before it ever answered', async () => {
    choose(A);
    const code = await run([
      { healthy: false, code: RESTART_EXIT, leaves: 'atOnce' },
      { healthy: true, code: 0, leaves: 'atOnce' }
    ]);
    // Not started round and round: the installed build takes its place.
    expect(code).toBe(0);
    expect(started).toEqual([path.join(layout.build(A), BUILD_MAIN), INSTALLED]);
    expect(readCommit(layout.failed)).toBe(A);
  });

  it('does not start a build that runs on the desktop only', async () => {
    choose(A, ['electron']);
    expect(await run([{ healthy: true, code: 0, leaves: 'atOnce' }])).toBe(0);
    expect(started).toEqual([INSTALLED]);
    expect(readCommit(layout.current)).toBeNull();
    expect(logged.join('\n')).toContain('does not run on web');
  });
});

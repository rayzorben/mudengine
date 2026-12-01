import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { readCommit, readStarting, writeCommit, writeStarting } from '../pointers';
import { chooseStart, giveUpOn } from '../startChoice';
import { BUILD_FACTS, BUILD_MAIN, updateLayout, type UpdateLayout } from '../updateLayout';

const A = 'a'.repeat(40);
const ME = 100;
const OTHER = 200;

describe('which build a start runs', () => {
  let layout: UpdateLayout;
  const alive = new Set<number>();
  const deps = { pid: ME, alive: (pid: number) => alive.has(pid) };

  /** A whole build on disk, asking for at least this `SHELL`. */
  function build(commit: string, shell = 1): void {
    const dir = layout.build(commit);
    fs.mkdirSync(path.dirname(path.join(dir, BUILD_MAIN)), { recursive: true });
    fs.writeFileSync(path.join(dir, BUILD_MAIN), '');
    fs.writeFileSync(
      path.join(dir, BUILD_FACTS),
      JSON.stringify({
        format: 1,
        channel: 'commit',
        commit,
        version: '0.12.0',
        builtAt: '2026-12-01T22:00:00.000Z',
        shell,
        tag: 'commit',
        size: 1,
        sha256: 'f'.repeat(64),
        notes: []
      })
    );
  }

  beforeEach(() => {
    layout = updateLayout(fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-start-')));
    alive.clear();
  });
  afterEach(() => {
    fs.rmSync(path.dirname(layout.dir), { recursive: true, force: true });
  });

  it('is the installed one when nothing was chosen', () => {
    build(A);
    expect(chooseStart(layout, 1, deps)).toEqual({ dir: null, why: null });
    expect(fs.existsSync(layout.starting)).toBe(false);
  });

  it('is the chosen one, marked as starting until a window draws', () => {
    build(A);
    writeCommit(layout.current, A);
    expect(chooseStart(layout, 1, deps)).toEqual({ dir: layout.build(A), why: null });
    expect(readStarting(layout.starting)).toEqual({ commit: A, pid: ME });
  });

  it('goes back to the installed one when the chosen build never finished starting', () => {
    build(A);
    writeCommit(layout.current, A);
    // The start that wrote this is gone and its mark is still here.
    writeStarting(layout.starting, { commit: A, pid: OTHER });
    const choice = chooseStart(layout, 1, deps);
    expect(choice.dir).toBeNull();
    expect(choice.why).toContain('did not finish starting');
    expect(readCommit(layout.failed)).toBe(A);
    expect(readCommit(layout.current)).toBeNull();
    // And it stays there: the next start has nothing chosen.
    expect(chooseStart(layout, 1, deps)).toEqual({ dir: null, why: null });
  });

  it('starts the same build beside a launch that is still coming up, and judges nothing', () => {
    build(A);
    writeCommit(layout.current, A);
    writeStarting(layout.starting, { commit: A, pid: OTHER });
    alive.add(OTHER);
    expect(chooseStart(layout, 1, deps)).toEqual({ dir: layout.build(A), why: null });
    expect(readStarting(layout.starting)).toEqual({ commit: A, pid: OTHER });
    expect(readCommit(layout.failed)).toBeNull();
  });

  it('is the installed one when the chosen build is not whole or needs a newer program', () => {
    writeCommit(layout.current, A);
    expect(chooseStart(layout, 1, deps).why).toContain('not whole');
    expect(readCommit(layout.current)).toBeNull();

    build(A, 2);
    writeCommit(layout.current, A);
    expect(chooseStart(layout, 1, deps).why).toContain('newer installed program');
    expect(readCommit(layout.current)).toBeNull();
    // Positive control: the same build starts on a program that is new enough.
    writeCommit(layout.current, A);
    expect(chooseStart(layout, 2, deps).dir).toBe(layout.build(A));
  });

  it('reads a pointer that does not parse as nothing chosen', () => {
    build(A);
    fs.mkdirSync(layout.dir, { recursive: true });
    fs.writeFileSync(layout.current, '{"commit":"../../etc"}');
    expect(chooseStart(layout, 1, deps)).toEqual({ dir: null, why: null });
    fs.writeFileSync(layout.current, 'not json');
    expect(chooseStart(layout, 1, deps)).toEqual({ dir: null, why: null });
  });

  it('records a build whose import threw, so the next start is the installed one', () => {
    build(A);
    writeCommit(layout.current, A);
    chooseStart(layout, 1, deps);
    giveUpOn(layout, A, 'it did not load (SyntaxError)');
    expect(readCommit(layout.failed)).toBe(A);
    expect(chooseStart(layout, 1, deps)).toEqual({ dir: null, why: null });
    expect(fs.readFileSync(layout.log, 'utf8')).toContain(
      `build ${A} is set aside: it did not load`
    );
  });

  it('leaves no mark when a client already holds the home, so the next start is not misread', () => {
    build(A);
    writeCommit(layout.current, A);
    // The client that is running, with the update chosen for its next start.
    fs.writeFileSync(layout.homeLock, `${OTHER}\n`);
    alive.add(OTHER);
    // A second launch: it starts the chosen build and will be turned away at the lock.
    expect(chooseStart(layout, 1, deps)).toEqual({ dir: layout.build(A), why: null });
    expect(fs.existsSync(layout.starting)).toBe(false);

    // The first client quits; the real start runs the build and is not judged failed.
    alive.clear();
    fs.rmSync(layout.homeLock);
    expect(chooseStart(layout, 1, deps)).toEqual({ dir: layout.build(A), why: null });
    expect(readStarting(layout.starting)).toEqual({ commit: A, pid: ME });
    expect(readCommit(layout.failed)).toBeNull();
  });

  it('writes down why a chosen build was not started', () => {
    writeCommit(layout.current, A);
    chooseStart(layout, 1, deps);
    expect(fs.readFileSync(layout.log, 'utf8')).toMatch(
      new RegExp(`^\\S+ build ${A} is not whole on disk; the installed build starts`)
    );
  });
});

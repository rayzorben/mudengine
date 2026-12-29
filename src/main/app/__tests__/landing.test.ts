import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

// The landing train is a script. Plain JavaScript with no declaration, read
// for what it exports.
// @ts-expect-error -- scripts/ is untyped by design; see scripts/lib/register.mjs
import { runTrain } from '../../../../scripts/lib/landing.mjs';
import {
  landingPaths,
  queueBranch,
  readQueue,
  verdictOf
  // @ts-expect-error -- scripts/ is untyped by design; see scripts/lib/register.mjs
} from '../../../../scripts/lib/landing-queue.mjs';

interface Verdict {
  verdict: 'landed' | 'rejected';
  reason?: string;
  main?: string;
  log?: string;
}

let root: string;
let repo: string;
let clock = 0;

function git(cwd: string, ...argv: string[]): string {
  const r = spawnSync('git', argv, { cwd, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${argv.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}
/** The train's files, in this test's own folder rather than the machine's. */
const paths = () => landingPaths(repo, path.join(root, 'machine'));
const write = (dir: string, file: string, text: string): void =>
  fs.writeFileSync(path.join(dir, file), text);

/** A branch off main's first commit with one commit that writes `files`. */
function branch(name: string, files: Record<string, string>): string {
  const dir = path.join(root, `wt-${name}`);
  git(repo, 'worktree', 'add', '--quiet', '-b', name, dir, 'start');
  for (const [file, text] of Object.entries(files)) write(dir, file, text);
  git(dir, 'add', '.');
  git(dir, 'commit', '--quiet', '-m', name);
  const sha = git(dir, 'rev-parse', 'HEAD');
  clock += 1;
  queueBranch(paths(), { branch: name, sha, at: `2026-12-25T00:00:0${clock}Z` });
  return sha;
}

interface Train {
  gated: string[][];
  readied: number;
  run: () => Promise<void>;
}

/**
 * A train whose gate fails a tree holding `broken.txt` and keeps what each run
 * saw. `whileGating` is called inside each gate with its number, from 1.
 */
function train(whileGating: (run: number) => void = () => undefined): Train {
  const gated: string[][] = [];
  const t: Train = {
    gated,
    readied: 0,
    run: () =>
      runTrain({
        repo,
        paths: paths(),
        prepare: () => {
          t.readied += 1;
        },
        gate: (dir: string) => {
          gated.push(fs.readdirSync(dir).filter((f) => f.endsWith('.txt')));
          whileGating(gated.length);
          return Promise.resolve({
            ok: !fs.existsSync(path.join(dir, 'broken.txt')),
            log: 'the log'
          });
        },
        push: () => ({ pushed: null }),
        now: () => '2026-12-25T00:01:00Z'
      })
  };
  return t;
}
const verdict = (name: string, sha: string): Verdict | null =>
  verdictOf(paths(), name, sha) as Verdict | null;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'landing-'));
  repo = path.join(root, 'repo');
  clock = 0;
  fs.mkdirSync(repo);
  git(repo, 'init', '--quiet', '-b', 'main');
  git(repo, 'config', 'user.email', 'train@example.invalid');
  git(repo, 'config', 'user.name', 'Train');
  write(repo, 'shared.txt', 'one\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '--quiet', '-m', 'start');
  git(repo, 'tag', 'start');
});
afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

describe('where the train keeps its files', () => {
  it('is one place for every checkout of a clone, and never inside it', () => {
    const dir = path.join(root, 'wt-other');
    git(repo, 'worktree', 'add', '--quiet', '-b', 'other', dir, 'start');
    // The machine's own default: a synced clone must not carry a pid to another machine.
    const from = landingPaths(repo);
    expect(landingPaths(dir)).toEqual(from);
    for (const place of Object.values<string>(from))
      expect(path.relative(repo, place).startsWith('..')).toBe(true);
  });
});

describe('the landing train', () => {
  it('lands every queued branch behind one gate', async () => {
    const a = branch('a', { 'a.txt': 'a\n' });
    const b = branch('b', { 'b.txt': 'b\n' });
    const c = branch('c', { 'c.txt': 'c\n' });
    const t = train();
    await t.run();

    expect(t.gated).toHaveLength(1);
    expect(fs.readdirSync(repo).filter((f) => f.endsWith('.txt'))).toEqual([
      'a.txt',
      'b.txt',
      'c.txt',
      'shared.txt'
    ]);
    const tip = git(repo, 'rev-parse', 'main');
    for (const [name, sha] of [
      ['a', a],
      ['b', b],
      ['c', c]
    ] as const)
      expect(verdict(name, sha)).toMatchObject({ verdict: 'landed', main: tip });
    // Replayed in turn, so main stays one line of commits.
    expect(git(repo, 'log', '--format=%s', 'main')).toBe('c\nb\na\nstart');
    expect(readQueue(paths())).toEqual([]);
  });

  it('lands the good branches and names the one that fails the gate', async () => {
    const a = branch('a', { 'a.txt': 'a\n' });
    const bad = branch('bad', { 'broken.txt': 'x\n' });
    const c = branch('c', { 'c.txt': 'c\n' });
    const t = train();
    await t.run();

    expect(verdict('a', a)?.verdict).toBe('landed');
    expect(verdict('c', c)?.verdict).toBe('landed');
    expect(verdict('bad', bad)).toMatchObject({
      verdict: 'rejected',
      reason: 'the gate failed',
      log: 'the log'
    });
    expect(git(repo, 'log', '--format=%s', 'main')).toBe('c\na\nstart');
    expect(fs.existsSync(path.join(repo, 'broken.txt'))).toBe(false);
  });

  it('leaves out a branch that conflicts and lands the rest', async () => {
    const first = branch('first', { 'shared.txt': 'first\n' });
    const second = branch('second', { 'shared.txt': 'second\n' });
    const other = branch('other', { 'other.txt': 'o\n' });
    const t = train();
    await t.run();

    expect(verdict('first', first)?.verdict).toBe('landed');
    expect(verdict('other', other)?.verdict).toBe('landed');
    const rejected = verdict('second', second);
    expect(rejected?.verdict).toBe('rejected');
    expect(rejected?.reason).toContain('shared.txt');
    expect(fs.readFileSync(path.join(repo, 'shared.txt'), 'utf8')).toBe('first\n');
    // The conflict is found while assembling, before anything is gated.
    expect(t.gated).toHaveLength(1);
  });

  it('keeps uncommitted work in the main checkout, and holds main under a file both edit', async () => {
    write(repo, 'mine.txt', 'not committed\n');
    const a = branch('a', { 'a.txt': 'a\n' });
    await train().run();
    expect(verdict('a', a)?.verdict).toBe('landed');
    expect(fs.readFileSync(path.join(repo, 'mine.txt'), 'utf8')).toBe('not committed\n');

    const before = git(repo, 'rev-parse', 'main');
    write(repo, 'shared.txt', 'someone is editing this\n');
    const b = branch('b', { 'shared.txt': 'b\n' });
    await train().run();
    const held = verdict('b', b);
    expect(held?.verdict).toBe('rejected');
    expect(held?.reason).toContain('uncommitted edits to shared.txt');
    expect(git(repo, 'rev-parse', 'main')).toBe(before);
    expect(fs.readFileSync(path.join(repo, 'shared.txt'), 'utf8')).toBe(
      'someone is editing this\n'
    );
  });

  it('holds main under an uncommitted edit to a file the change renames', async () => {
    write(repo, 'shared.txt', 'someone is editing this\n');
    const dir = path.join(root, 'wt-mover');
    git(repo, 'worktree', 'add', '--quiet', '-b', 'mover', dir, 'start');
    git(dir, 'mv', 'shared.txt', 'renamed.txt');
    git(dir, 'commit', '--quiet', '-m', 'mover');
    const sha = git(dir, 'rev-parse', 'HEAD');
    queueBranch(paths(), { branch: 'mover', sha, at: '2026-12-25T00:00:01Z' });
    await train().run();

    expect(verdict('mover', sha)?.reason).toContain('uncommitted edits to shared.txt');
    expect(fs.readFileSync(path.join(repo, 'shared.txt'), 'utf8')).toBe(
      'someone is editing this\n'
    );
  });

  it('gates again on the new main when main moved while the gate ran', async () => {
    const a = branch('a', { 'a.txt': 'a\n' });
    const t = train((run) => {
      if (run > 1) return;
      write(repo, 'direct.txt', 'd\n');
      git(repo, 'add', 'direct.txt');
      git(repo, 'commit', '--quiet', '-m', 'direct');
    });
    await t.run();

    expect(t.gated).toHaveLength(2);
    expect(verdict('a', a)?.verdict).toBe('landed');
    expect(git(repo, 'log', '--format=%s', 'main')).toBe('a\ndirect\nstart');
  });

  it('lands a branch queued again at a new commit while its old one was gated', async () => {
    const first = branch('a', { 'a.txt': 'a\n' });
    let second = '';
    const t = train((run) => {
      if (run > 1) return;
      const dir = path.join(root, 'wt-a');
      write(dir, 'more.txt', 'm\n');
      git(dir, 'add', '.');
      git(dir, 'commit', '--quiet', '-m', 'more');
      second = git(dir, 'rev-parse', 'HEAD');
      queueBranch(paths(), { branch: 'a', sha: second, at: '2026-12-25T00:00:09Z' });
    });
    await t.run();

    // The verdict is the new commit's; the old one's waiter is told it was queued again.
    expect(verdict('a', first)).toBeNull();
    expect(verdict('a', second)?.verdict).toBe('landed');
    expect(git(repo, 'log', '--format=%s', 'main')).toBe('more\na\nstart');
  });

  it('runs a failed gate once more before turning anything down', async () => {
    const a = branch('a', { 'a.txt': 'a\n' });
    const flake = path.join(paths().trainDir, 'broken.txt');
    const t = train((run) => {
      if (run === 1) fs.writeFileSync(flake, 'x\n');
      else fs.rmSync(flake, { force: true });
    });
    await t.run();

    expect(t.gated).toHaveLength(2);
    expect(verdict('a', a)?.verdict).toBe('landed');
  });

  it('turns down a batch its own fault stopped, so the next train is not stopped by it', async () => {
    const a = branch('a', { 'a.txt': 'a\n' });
    await train(() => {
      throw new Error('no such file');
    }).run();

    expect(verdict('a', a)).toMatchObject({
      verdict: 'rejected',
      reason: 'the train failed: no such file'
    });
    expect(readQueue(paths())).toEqual([]);
  });

  it('readies its checkout before every gate, and makes it again when it is gone', async () => {
    branch('a', { 'a.txt': 'a\n' });
    const t = train();
    await t.run();
    fs.rmSync(paths().trainDir, { recursive: true, force: true });
    const b = branch('b', { 'b.txt': 'b\n' });
    await t.run();

    expect(verdict('b', b)?.verdict).toBe('landed');
    expect(t.readied).toBe(2);
  });
});

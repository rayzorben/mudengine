/**
 * `npm run land`: queue this checkout's branch for the landing train and wait
 * for its verdict (`scripts/lib/landing.mjs`). The train is its own process,
 * started here when none is running, so it outlives the session that started
 * it and a wait that is cut short loses nothing: run it again to go on waiting.
 *
 *   npm run land               queue the current branch; exit 0 once it is on main
 *   npm run land -- --again    queue a branch the train turned down, at the same commit
 *   npm run land -- --status   print the queue and the last verdicts
 *
 * Exit 1 is a branch that did not land, 3 one that landed and was not pushed.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';

import { git, mustGit, worktrees } from './lib/git.mjs';
import { TARGET, runTrain } from './lib/landing.mjs';
import {
  isQueued,
  landingPaths,
  pruneLogs,
  queueBranch,
  readQueue,
  readVerdicts,
  verdictOf
} from './lib/landing-queue.mjs';
import { liveOwner, releaseLock, takeLock } from './lib/pid-lock.mjs';

const POLL_MS = 2000;
/** What the train's checkout takes from the main checkout: git carries neither. */
const SHARED = ['node_modules', 'captures'];
const LOG_TAIL = 60;

const here = process.cwd();
const now = () => new Date().toISOString();
const paths = landingPaths(here);
const primary = worktrees(here)[0].dir;
const flag = (name) => process.argv.includes(name);

if (flag('--status')) {
  const owner = liveOwner(paths.lock);
  console.log(owner === null ? 'no train is running' : `a train is running as pid ${owner}`);
  for (const e of readQueue(paths)) console.log(`  queued    ${e.branch} ${e.sha.slice(0, 9)}`);
  for (const v of readVerdicts(paths).slice(0, 10))
    console.log(`  ${v.verdict.padEnd(9)} ${v.branch} ${v.sha.slice(0, 9)} ${v.reason ?? ''}`);
  process.exit(0);
}

// ------------------------------------------------------------------ the train

if (flag('--train')) {
  // Two sessions that both found no train each start one; the second ends here.
  if (!takeLock(paths.lock).held) process.exit(0);
  process.on('exit', () => releaseLock(paths.lock));
  let gating = null;
  for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP'])
    process.on(signal, () => {
      // The gate and what it started must not run on under a checkout the
      // next train resets, so its whole process group is ended.
      if (gating?.pid !== undefined) {
        try {
          process.kill(-gating.pid, 'SIGTERM');
        } catch {
          /* already gone */
        }
      }
      process.exit(1);
    });

  /*
   * Outside the clone: its `.git` is in Dropbox, and a second working tree in
   * there would be synced file by file on every train.
   */
  const trainDir = path.join(
    os.homedir(),
    '.cache',
    'mudengine-landing',
    crypto.createHash('sha1').update(paths.root).digest('hex').slice(0, 10)
  );

  const prepare = (dir) => {
    for (const name of SHARED) {
      const from = path.join(primary, name);
      const to = path.join(dir, name);
      if (fs.existsSync(from) && !fs.existsSync(to)) fs.symlinkSync(from, to);
    }
  };

  const gate = (dir) => {
    // The train's checkout runs on the main checkout's `node_modules`, so a
    // change to what is installed cannot be gated here.
    const lock = (root) => {
      const file = path.join(root, 'package-lock.json');
      return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
    };
    if (lock(dir) !== lock(primary))
      return Promise.resolve({
        ok: false,
        log: `package-lock.json differs from ${primary}'s, whose node_modules the train runs on. Install there, gate and commit this change in that checkout.`
      });
    fs.mkdirSync(paths.logs, { recursive: true });
    const file = path.join(paths.logs, `${now().replace(/[:.]/g, '-')}.log`);
    const out = fs.openSync(file, 'w');
    /*
     * Without the corpus replay: its baseline is `captures/baseline.json`, an
     * untracked file each checkout keeps for itself, so the reading a branch
     * accepted never reaches this checkout. The replay stays a check of the
     * change, in the session's `verify`.
     */
    return new Promise((resolve) => {
      gating = spawn(process.execPath, ['scripts/gate.mjs', '--without=corpus'], {
        cwd: dir,
        detached: true,
        stdio: ['ignore', out, out]
      });
      const end = (ok, note = '') => {
        gating = null;
        fs.closeSync(out);
        const tail = fs.readFileSync(file, 'utf8').split('\n').slice(-LOG_TAIL).join('\n');
        resolve({ ok, log: `${note}${tail}\n  … ${file}` });
      };
      gating.on('error', (e) => end(false, `the gate did not start: ${e.message}\n`));
      gating.on('exit', (code) => end(code === 0));
    });
  };

  /*
   * `origin` first. Where its ssh key is refused and `gh` is signed in
   * (orohost), the same repository is pushed over https with gh's credential.
   */
  const push = () => {
    const origin = git(primary, 'remote', 'get-url', 'origin');
    if (!origin.ok) return { pushed: null, why: 'no origin remote' };
    const direct = git(primary, 'push', 'origin', TARGET);
    if (direct.ok) return { pushed: true };
    const hub = /^git@github\.com:(.+?)(?:\.git)?$/.exec(origin.out);
    if (!hub) return { pushed: false, why: direct.err };
    const https = git(
      primary,
      '-c',
      'credential.helper=!gh auth git-credential',
      'push',
      `https://github.com/${hub[1]}.git`,
      TARGET
    );
    return https.ok ? { pushed: true } : { pushed: false, why: https.err };
  };

  pruneLogs(paths, Date.now());
  await runTrain({ repo: primary, paths, trainDir, prepare, gate, push, now });
  process.exit(0);
}

// ------------------------------------------------------------ queue and wait

const branch = mustGit(here, 'rev-parse', '--abbrev-ref', 'HEAD');
if (branch === 'HEAD' || branch === TARGET) {
  console.error(`land: this checkout is on ${branch}; a change lands from its own branch`);
  process.exit(2);
}
const dirty = mustGit(here, 'status', '--porcelain');
if (dirty !== '') {
  console.error(`land: commit or remove these first, the train lands commits:\n${dirty}`);
  process.exit(2);
}
const sha = mustGit(here, 'rev-parse', 'HEAD');

function report(verdict) {
  if (verdict.verdict === 'landed') {
    console.log(`land: ${branch} is on ${TARGET} at ${verdict.main.slice(0, 9)}`);
    if (verdict.pushed !== false) process.exit(0);
    console.log(`land: ${TARGET} was not pushed; push it by hand. ${verdict.pushWhy}`);
    process.exit(3);
  }
  console.log(`land: ${branch} did not land: ${verdict.reason}`);
  if (verdict.log) console.log(`\n${verdict.log}`);
  process.exit(1);
}

// A wait that was cut short is picked up where it was, without gating again.
const known = verdictOf(paths, branch, sha);
if (known && !(known.verdict === 'rejected' && flag('--again'))) {
  if (known.verdict === 'rejected')
    console.log('land: the train already answered for this commit; --again queues it once more');
  report(known);
}
if (!isQueued(paths, branch, sha)) {
  queueBranch(paths, { branch, sha, at: now() });
  console.log(`land: ${branch} ${sha.slice(0, 9)} is queued`);
}

function startTrain() {
  fs.mkdirSync(paths.root, { recursive: true });
  const out = fs.openSync(path.join(paths.root, 'train.out'), 'a');
  // In its own process group and from the main checkout, so neither the end of
  // this session nor the removal of this worktree takes the train with it. The
  // train is main's own once main has one: a branch that changes the train
  // is landed by the version already gated.
  const landed = path.join(primary, 'scripts/land.mjs');
  const script = fs.existsSync(landed) ? landed : fileURLToPath(import.meta.url);
  spawn(process.execPath, [script, '--train'], {
    cwd: primary,
    detached: true,
    stdio: ['ignore', out, out]
  }).unref();
  fs.closeSync(out);
}

/** What the train has recorded since this wait began, printed as it arrives. */
let shown = fs.existsSync(paths.record) ? fs.statSync(paths.record).size : 0;
function showProgress() {
  if (!fs.existsSync(paths.record)) return;
  const text = fs.readFileSync(paths.record, 'utf8');
  if (text.length > shown) process.stdout.write(text.slice(shown));
  shown = text.length;
}

const MAX_STARTS = 5;
let starts = 0;
for (;;) {
  showProgress();
  const verdict = verdictOf(paths, branch, sha);
  if (verdict) report(verdict);
  if (!isQueued(paths, branch, sha)) {
    // The verdict is written before the entry leaves the queue, so one that
    // arrived between the two reads above is there now.
    const late = verdictOf(paths, branch, sha);
    if (late) report(late);
    console.error(
      `land: ${branch} left the queue with no verdict for ${sha.slice(0, 9)}; it was queued again at another commit`
    );
    process.exit(2);
  }
  if (liveOwner(paths.lock) === null) {
    // A train that ends at once each time has a fault of its own to show.
    if (starts === MAX_STARTS) {
      console.error(`land: the train will not stay up; see ${path.join(paths.root, 'train.out')}`);
      process.exit(2);
    }
    starts += 1;
    startTrain();
  }
  await new Promise((resolve) => setTimeout(resolve, POLL_MS));
}

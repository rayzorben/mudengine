/**
 * The landing train's files: the queue of branches waiting to land and the
 * verdict on each, under `<git common dir>/land` so every worktree of the
 * clone reads the same ones. `landing.mjs` is the train that works through
 * them.
 */
import fs from 'node:fs';
import path from 'node:path';

import { mustGit } from './git.mjs';

/** A log of a gate the train ran is removed this long after it was written. */
const KEEP_LOGS_MS = 30 * 24 * 60 * 60 * 1000;

/** Where the train keeps its files for the clone `dir` is a checkout of. */
export function landingPaths(dir) {
  const root = path.join(path.resolve(dir, mustGit(dir, 'rev-parse', '--git-common-dir')), 'land');
  return {
    root,
    queue: path.join(root, 'queue'),
    done: path.join(root, 'done'),
    logs: path.join(root, 'logs'),
    lock: path.join(root, 'train.lock'),
    record: path.join(root, 'train.log')
  };
}

const entryFile = (dir, branch) => path.join(dir, `${encodeURIComponent(branch)}.json`);
function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw new Error(`reading ${file}: ${error.message}`, { cause: error });
  }
}
/** Written whole and renamed over, so a reader never sees half a file. */
function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const draft = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(draft, JSON.stringify(value, null, 1));
  fs.renameSync(draft, file);
}
const readAll = (dir) =>
  fs.existsSync(dir)
    ? fs
        .readdirSync(dir)
        .filter((name) => name.endsWith('.json'))
        .map((name) => readJson(path.join(dir, name)))
        .filter(Boolean)
    : [];

/** Queues `branch` at `sha`. Queueing it again replaces the entry and drops its last verdict. */
export function queueBranch(paths, { branch, sha, at }) {
  fs.rmSync(entryFile(paths.done, branch), { force: true });
  writeJson(entryFile(paths.queue, branch), { branch, sha, at });
}

/** The queue, oldest first. */
export function readQueue(paths) {
  return readAll(paths.queue).sort(
    (a, b) => a.at.localeCompare(b.at) || a.branch.localeCompare(b.branch)
  );
}

/** Whether `branch` is waiting in the queue at `sha`. */
export function isQueued(paths, branch, sha) {
  return readJson(entryFile(paths.queue, branch))?.sha === sha;
}

/** The train's answer for `branch` at `sha`, or null while it has none. */
export function verdictOf(paths, branch, sha) {
  const verdict = readJson(entryFile(paths.done, branch));
  return verdict?.sha === sha ? verdict : null;
}

/** Every verdict the train has given and no later queueing has dropped, newest first. */
export function readVerdicts(paths) {
  return readAll(paths.done).sort((a, b) => b.at.localeCompare(a.at));
}

/**
 * Records the train's answer for a queued entry. Only the entry that was
 * judged leaves the queue: the same branch queued again at another commit
 * while this one was gated stays for the next train.
 */
export function settleEntry(paths, entry, verdict, at) {
  writeJson(entryFile(paths.done, entry.branch), { ...entry, ...verdict, at });
  if (isQueued(paths, entry.branch, entry.sha))
    fs.rmSync(entryFile(paths.queue, entry.branch), { force: true });
}

/** One line in the train's own record of what it did. */
export function recordLine(paths, at, text) {
  fs.mkdirSync(paths.root, { recursive: true });
  fs.appendFileSync(paths.record, `${at} ${text}\n`);
}

/** Removes the gate logs older than `KEEP_LOGS_MS` at `nowMs`. */
export function pruneLogs(paths, nowMs) {
  if (!fs.existsSync(paths.logs)) return;
  for (const name of fs.readdirSync(paths.logs)) {
    const file = path.join(paths.logs, name);
    if (nowMs - fs.statSync(file).mtimeMs > KEEP_LOGS_MS) fs.rmSync(file, { force: true });
  }
}

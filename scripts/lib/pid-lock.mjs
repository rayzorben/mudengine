/**
 * A lock that is a file holding its owner's pid. A pid that is no longer
 * running, or a file that names none, was left behind by a kill, so it is
 * taken. The harnesses hold one per debugging port (`port-lock.mjs`) and the
 * landing train holds one per clone (`landing.mjs`).
 */
import fs from 'node:fs';

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM: running, under another user.
    return error.code === 'EPERM';
  }
}

const running = (pid) => pid !== null && alive(pid);

/** The pid a lock file names, or null when there is no file or no pid in it. */
export function ownerOf(file) {
  try {
    const pid = Number.parseInt(fs.readFileSync(file, 'utf8'), 10);
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw new Error(`reading the lock ${file}: ${error.message}`, { cause: error });
  }
}

/** The pid of the running process that holds the lock, or null when none does. */
export function liveOwner(file) {
  const owner = ownerOf(file);
  return running(owner) ? owner : null;
}

/**
 * Creates the lock holding this pid, or false when one exists. The pid is
 * written first and linked into place, so no reader ever sees the file empty.
 */
function claim(file) {
  const draft = `${file}.${process.pid}`;
  fs.writeFileSync(draft, String(process.pid));
  try {
    fs.linkSync(draft, file);
    return true;
  } catch (error) {
    if (error.code === 'EEXIST') return false;
    throw new Error(`taking the lock ${file}: ${error.message}`, { cause: error });
  } finally {
    fs.rmSync(draft, { force: true });
  }
}

/**
 * Removes a lock whose owner `dead` has exited. Renamed aside first, so of two
 * runs clearing it only one gets the file; and a file that turns out to hold
 * another pid, a run that took the lock in between, is put back.
 */
function clearStale(file, dead) {
  const aside = `${file}.stale.${process.pid}`;
  try {
    fs.renameSync(file, aside);
  } catch (error) {
    if (error.code === 'ENOENT') return;
    throw new Error(`clearing the lock ${file}: ${error.message}`, { cause: error });
  }
  if (ownerOf(aside) !== dead) {
    try {
      fs.linkSync(aside, file);
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
  }
  fs.rmSync(aside, { force: true });
}

/**
 * Takes the lock for this process, or answers the pid of the live process that
 * holds it. A lock left behind by a process that has exited is taken.
 */
export function takeLock(file) {
  for (;;) {
    if (claim(file)) return { held: true };
    // Read once: a second read could name a process that took the lock in between.
    const owner = ownerOf(file);
    if (running(owner)) return { held: false, owner };
    clearStale(file, owner);
  }
}

/** Gives the lock back, when this process is the one holding it. */
export function releaseLock(file) {
  if (ownerOf(file) === process.pid) fs.rmSync(file, { force: true });
}

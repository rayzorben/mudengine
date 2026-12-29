/**
 * The landing train: every queued branch is replayed onto main together, the
 * result is gated once, and main moves to it. A session queues its branch with
 * `npm run land` and never runs the gate itself, so eight changes cost one
 * gate where each used to cost its own and one more per rebase.
 * `mudengine-verify` › *Changes land by train*.
 *
 * The queue and the verdicts are `landing-queue.mjs`; moving main is
 * `move-branch.mjs`. The gate, the push and the train's own checkout are
 * handed in: `scripts/land.mjs` wires the real ones.
 */
import fs from 'node:fs';

import { git, lines, mustGit } from './git.mjs';
import { isQueued, readQueue, recordLine, settleEntry } from './landing-queue.mjs';
import { moveBranch } from './move-branch.mjs';

/** The branch the train lands on. */
export const TARGET = 'main';
/** How often a batch is assembled again because main moved while it was gated. */
const MOVED_RETRIES = 3;

/**
 * Runs trains until the queue is empty. The caller holds the train's lock.
 *
 * `repo` is any checkout of the clone, `paths.trainDir` the checkout the train
 * assembles and gates in (made here when absent; `prepare` is given it before
 * every batch). `gate(trainDir)` answers `{ ok, log }`; `push()` answers
 * `{ pushed, why }`.
 */
export async function runTrain({ repo, paths, prepare, gate, push, now }) {
  const { trainDir } = paths;
  const record = (text) => {
    recordLine(paths, now(), text);
    console.log(`train: ${text}`);
  };
  const tipOfTarget = () => mustGit(repo, 'rev-parse', `refs/heads/${TARGET}`);
  const settle = (entry, verdict) => {
    settleEntry(paths, entry, verdict, now());
    record(`${entry.branch} ${verdict.verdict}${verdict.reason ? `: ${verdict.reason}` : ''}`);
  };

  function resetTrain(to) {
    if (!fs.existsSync(trainDir)) {
      // A checkout whose directory was deleted is still on git's list.
      mustGit(repo, 'worktree', 'prune');
      mustGit(repo, 'worktree', 'add', '--detach', trainDir, to);
    }
    // A train that was killed can have left a rebase half done, or stopped
    // before `prepare` ran.
    git(trainDir, 'rebase', '--abort');
    mustGit(trainDir, 'checkout', '--quiet', '--detach', '--force', to);
    mustGit(trainDir, 'clean', '--quiet', '-fd');
    prepare(trainDir);
  }

  /** Replays each entry onto `base` in turn; an entry that conflicts is settled and left out. */
  function assemble(base, entries) {
    resetTrain(base);
    let tip = base;
    const taken = [];
    for (const entry of entries) {
      const replay = git(trainDir, 'rebase', '--quiet', tip, entry.sha);
      if (replay.ok) {
        tip = mustGit(trainDir, 'rev-parse', 'HEAD');
        taken.push(entry);
        continue;
      }
      const files = lines(git(trainDir, 'diff', '--name-only', '--diff-filter=U').out);
      resetTrain(tip);
      settle(entry, {
        verdict: 'rejected',
        reason:
          files.length > 0
            ? `conflicts with ${TARGET} or a change landing beside it in ${files.join(', ')}`
            : `could not be replayed onto ${TARGET}: ${replay.err}`
      });
    }
    return { tip, taken };
  }

  async function land(entries, tries = MOVED_RETRIES) {
    const base = tipOfTarget();
    const { tip, taken } = assemble(base, entries);
    if (taken.length === 0) return;
    const landed = async (main) => {
      // Also when nothing was added: a train killed after it moved main and
      // before it pushed leaves the push to the next one.
      const sent = await push();
      for (const entry of taken)
        settle(entry, { verdict: 'landed', main, pushed: sent.pushed, pushWhy: sent.why });
    };
    if (tip === base) return landed(base);
    record(`gating ${taken.map((e) => e.branch).join(', ')} on ${base.slice(0, 9)}`);
    let result = await gate(trainDir);
    if (!result.ok) {
      /*
       * Once more before anything is turned down: a test that waits on a
       * clock can fail on a busy machine and pass on the next run, and a
       * failure that is not the batch's would halve it for nothing. The
       * ledger keeps the steps that passed, so only the failed ones run. What
       * failed the first time is recorded, so the check can be mended.
       */
      const first = result;
      result = await gate(trainDir);
      if (result.ok)
        record(`the gate failed once and passed when run again; the first run:\n${first.log}`);
    }
    if (!result.ok) {
      if (taken.length === 1) {
        settle(taken[0], { verdict: 'rejected', reason: 'the gate failed', log: result.log });
        return;
      }
      // Which of them broke it is not known, so each half is gated on its own.
      const half = Math.ceil(taken.length / 2);
      record(`the gate failed for ${taken.length} together; gating them in halves`);
      await land(taken.slice(0, half));
      await land(taken.slice(half));
      return;
    }
    const move = moveBranch(repo, TARGET, base, tip);
    if (move.moved) return landed(tip);
    if (move.again && tries > 0) {
      record(`${TARGET} moved while the gate ran; assembling again`);
      await land(taken, tries - 1);
      return;
    }
    const reason = move.reason ?? `${TARGET} kept moving while the gate ran`;
    for (const entry of taken)
      settle(entry, { verdict: 'rejected', reason: `the gate passed and ${reason}` });
  }

  for (let queued = readQueue(paths); queued.length > 0; queued = readQueue(paths)) {
    try {
      await land(queued);
    } catch (error) {
      // Left queued, the same batch would stop every later train the same way.
      for (const entry of queued)
        if (isQueued(paths, entry.branch, entry.sha))
          settle(entry, { verdict: 'rejected', reason: `the train failed: ${error.message}` });
    }
  }
}

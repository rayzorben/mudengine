/**
 * Moving a branch forward to a commit without losing anyone's uncommitted
 * work: the landing train's last step (`landing.mjs`). The branch moves in the
 * checkout that has it checked out, when one does, so that checkout's files
 * follow it.
 */
import fs from 'node:fs';
import path from 'node:path';

import { git, lines, mustGit, worktrees } from './git.mjs';

/**
 * Moves `branch` from `base` to `tip`, a descendant of it. Answers
 * `{ moved: true }`, `{ moved: false, again: true }` when the branch is no
 * longer at `base`, or `{ moved: false, reason }` when it is left where it is.
 */
export function moveBranch(repo, branch, base, tip) {
  const ref = `refs/heads/${branch}`;
  const at = () => mustGit(repo, 'rev-parse', ref);
  if (at() !== base) return { moved: false, again: true };
  const dir = worktrees(repo).find((w) => w.branch === branch)?.dir;
  if (dir === undefined) {
    mustGit(repo, 'update-ref', ref, tip, base);
    return { moved: true };
  }
  /*
   * Uncommitted work in that checkout is someone's. A file of theirs this
   * move also changes would be merged under them, so the branch stays put.
   * `--no-renames`: a rename is listed under both its names, and an edit to
   * the old one is an edit to a file this move deletes.
   */
  const theirs = new Set([
    ...lines(mustGit(dir, 'diff', '--no-renames', '--name-only', 'HEAD')),
    ...lines(mustGit(dir, 'ls-files', '--others', '--exclude-standard'))
  ]);
  const both = lines(mustGit(repo, 'diff', '--no-renames', '--name-only', base, tip)).filter((f) =>
    theirs.has(f)
  );
  if (both.length > 0)
    return {
      moved: false,
      reason: `${dir} has uncommitted edits to ${both.join(', ')}, which this change also edits`
    };
  // Git replaces an ignored file with a tracked one of the same name without asking.
  const added = lines(
    mustGit(repo, 'diff', '--no-renames', '--name-only', '--diff-filter=A', base, tip)
  ).filter((f) => fs.existsSync(path.join(dir, f)));
  if (added.length > 0)
    return {
      moved: false,
      reason: `${dir} has its own untracked ${added.join(', ')}, which this change adds`
    };
  /*
   * No autostash: a fast-forward leaves files it does not change alone, and
   * the two checks above are every file it does change. A stash taken and put
   * back around it has left this clone's edits stranded in `MERGE_AUTOSTASH`
   * (2026-11-30).
   */
  const merge = git(dir, '-c', 'merge.autoStash=false', 'merge', '--quiet', '--ff-only', tip);
  if (merge.ok) return { moved: true };
  if (at() !== base) return { moved: false, again: true };
  return { moved: false, reason: `${branch} would not fast-forward in ${dir}: ${merge.err}` };
}

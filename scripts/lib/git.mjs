/** Running git for the scripts that move branches (`landing.mjs`, `land.mjs`). */
import { spawnSync } from 'node:child_process';

/** Runs git in `cwd` and answers whether it passed, with what it printed. */
export function git(cwd, ...argv) {
  const r = spawnSync('git', argv, { cwd, encoding: 'utf8' });
  return { ok: r.status === 0, out: (r.stdout ?? '').trim(), err: (r.stderr ?? '').trim() };
}

/** Runs git in `cwd` and answers its output; a failure throws with what git said. */
export function mustGit(cwd, ...argv) {
  const r = git(cwd, ...argv);
  if (!r.ok) throw new Error(`git ${argv.join(' ')} failed in ${cwd}: ${r.err || r.out}`);
  return r.out;
}

export const lines = (text) => text.split('\n').filter(Boolean);

/** Every checkout of the clone, the main one first, with the branch each is on (null when detached). */
export function worktrees(repo) {
  const found = [];
  for (const line of lines(mustGit(repo, 'worktree', 'list', '--porcelain'))) {
    if (line.startsWith('worktree '))
      found.push({ dir: line.slice('worktree '.length), branch: null });
    else if (line.startsWith('branch refs/heads/'))
      found[found.length - 1].branch = line.slice('branch refs/heads/'.length);
  }
  return found;
}

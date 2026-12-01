/**
 * A release's notes: where the file is, how long it may be, and the
 * CHANGELOG entries one is written from. `CHANGELOG.md` is kept on the
 * machine and not in the repository, so the notes are a tracked file of their
 * own, `release-notes/<version>.md`, and the release channel's `update.json`
 * carries its text to every client.
 */
import path from 'node:path';

/** About a page. A file over this is the gathered entries not yet shortened. */
export const RELEASE_NOTES_MOST_WORDS = 800;

export function releaseNotesFile(root, version) {
  return path.join(root, 'release-notes', `${version}.md`);
}

export function wordCount(text) {
  return text.split(/\s+/).filter((word) => word.length > 0).length;
}

/**
 * The CHANGELOG's entries dated `since` or later, newest first as the file
 * has them. An entry is `## <title>: <YYYY-MM-DD>` and the paragraphs under it.
 */
export function entriesSince(changelog, since) {
  const entries = [];
  let current = null;
  for (const line of changelog.split(/\r?\n/)) {
    const heading = /^## (.+): (\d{4}-\d{2}-\d{2})\s*$/.exec(line);
    if (heading !== null) {
      current = { title: heading[1], date: heading[2], lines: [] };
      entries.push(current);
    } else if (line.startsWith('# ')) {
      current = null;
    } else if (current !== null) {
      current.lines.push(line);
    }
  }
  return entries
    .filter((entry) => entry.date >= since)
    .map(({ title, date, lines }) => ({ title, date, body: lines.join('\n').trim() }));
}

/** The entries as a notes file: each title a `## ` paragraph over its own. */
export function notesText(entries) {
  return entries.map((entry) => `## ${entry.title}\n\n${entry.body}\n`).join('\n');
}

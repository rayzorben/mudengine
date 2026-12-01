/**
 * A release's notes, gathered from the CHANGELOG and checked before a tag.
 *
 *   npm run release:notes                  gather for package.json's version
 *   npm run release:notes -- 0.13.0        gather for that version
 *   npm run release:notes -- --check       what the release workflow asks
 *
 * Gathering writes `release-notes/<version>.md` from every CHANGELOG entry
 * dated on or after the last `v*` tag's day, and never over a file that is
 * there. That is the raw material: 58 commits went into v0.12.0. Shorten it to
 * about a page of plain prose before tagging; a paragraph opening `## ` is a
 * heading in the window. `--check` fails when the file is missing, empty or
 * over the limit, so the gathered entries cannot ship as they are.
 *
 * The file is what the release channel's `update.json` carries
 * (`scripts/build-update.mjs`) and what the release page opens with.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import {
  entriesSince,
  notesText,
  RELEASE_NOTES_MOST_WORDS,
  releaseNotesFile,
  wordCount
} from './lib/release-notes.mjs';

const root = process.cwd();
const args = process.argv.slice(2);
const check = args.includes('--check');
const version =
  args.find((arg) => /^\d+\.\d+\.\d+$/.test(arg)) ??
  JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')).version;
const file = releaseNotesFile(root, version);

function fail(message) {
  console.error(`release:notes: ${message}`);
  process.exit(1);
}

if (check) {
  if (!existsSync(file)) {
    fail(`${file} is not there. Gather it with: npm run release:notes -- ${version}`);
  }
  const words = wordCount(readFileSync(file, 'utf8'));
  if (words === 0) fail(`${file} is empty`);
  if (words > RELEASE_NOTES_MOST_WORDS) {
    fail(`${file} is ${words} words; shorten it to ${RELEASE_NOTES_MOST_WORDS} or fewer`);
  }
  console.log(`release:notes: ${file}, ${words} words`);
  process.exit(0);
}

if (existsSync(file)) fail(`${file} is already there; it is not written over`);

const git = (...rest) => execFileSync('git', ['-C', root, ...rest], { encoding: 'utf8' }).trim();
let tag;
try {
  tag = git('describe', '--tags', '--abbrev=0', '--match', 'v*');
} catch (error) {
  fail(`no v* tag to gather since: ${error.message}`);
}
const since = git('log', '-1', '--format=%cs', tag);

let changelog;
try {
  changelog = readFileSync(path.join(root, 'CHANGELOG.md'), 'utf8');
} catch (error) {
  fail(`CHANGELOG.md could not be read here: ${error.message}`);
}
const entries = entriesSince(changelog, since);
if (entries.length === 0) fail(`CHANGELOG.md has no entry dated ${since} or later (${tag})`);

const text = notesText(entries);
mkdirSync(path.dirname(file), { recursive: true });
writeFileSync(file, text);
console.log(
  `release:notes: ${entries.length} entries since ${tag} (${since}), ${wordCount(text)} words, in ${file}.\n` +
    `Shorten it to ${RELEASE_NOTES_MOST_WORDS} words or fewer before tagging v${version}.`
);

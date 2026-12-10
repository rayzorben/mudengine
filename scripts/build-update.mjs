/**
 * Packs the built client as an update build and signs its manifest.
 *
 *   npm run build && npm run build:update -- --channel commit
 *   npm run build:update -- --channel release --out update
 *
 * Writes two files into `--out` (default `update/`): the build,
 * `mudengine-build-<commit>.tar.gz`, and `update.json`. The build is `out/`
 * without the room and item pictures, and `resources/` as the package takes
 * them: about 7 MB, the same bytes for Windows, macOS and Linux. The client
 * downloads it into its home and starts it instead of the installed build
 * (`src/main/boot.ts`, `src/main/update/`).
 *
 * `update.json` is signed with `UPDATE_SIGNING_KEY` (a PEM, Ed25519), or the
 * file `signingKeyFile()` names on a machine that keeps it. The client refuses
 * any other signature, so this checks its own against the public key in
 * `src/shared/update.ts` before writing anything.
 *
 * The notes are the `New:` and `Fixed:` lines of the last 100 commits on the
 * commit channel (`notesOfCommit`), and
 * `release-notes/<version>.md` on the release channel (`npm run
 * release:notes`). A release with no notes file is refused.
 *
 * CI runs this: `ci.yml` after the checks on a push to main, `release.yml`
 * on a tag.
 */
import { execFileSync } from 'node:child_process';
import { createHash, createPrivateKey, sign } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { gzipSync } from 'node:zlib';

import { readSignedManifest } from '../src/main/update/verify.ts';
import { packTar } from '../src/main/update/tar.ts';
import {
  asUpdateManifest,
  buildAssetName,
  BUILD_PACKAGE,
  COMMIT_CHANNEL_TAG,
  isCommit,
  MANIFEST_ASSET,
  notesOfCommit,
  notesOfText,
  PICTURE_FOLDERS,
  SHELL,
  UPDATE_CHANNELS,
  UPDATE_HOSTS,
  UPDATE_PUBLIC_KEY
} from '../src/shared/update.ts';
import { releaseNotesFile } from './lib/release-notes.mjs';

/** How many commit messages the commit channel carries. A client further behind is shown them all. */
const COMMITS_LISTED = 100;

const root = process.cwd();
const args = process.argv.slice(2);
const option = (name) => {
  const at = args.indexOf(name);
  return at === -1 ? null : (args[at + 1] ?? null);
};

function fail(message) {
  console.error(`build:update: ${message}`);
  process.exit(1);
}

const channel = UPDATE_CHANNELS.find((each) => each === option('--channel'));
if (channel === undefined) fail(`--channel is one of ${UPDATE_CHANNELS.join(', ')}`);
const outDir = path.resolve(option('--out') ?? 'update');

const git = (...rest) =>
  execFileSync('git', ['-C', root, ...rest], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });

/** Where a machine keeps the signing key: `UPDATE_SIGNING_KEY_FILE`, or beside the art secret. */
function signingKeyFile(env = process.env) {
  const named = env['UPDATE_SIGNING_KEY_FILE']?.trim();
  if (named) return named;
  const config = env['XDG_CONFIG_HOME']?.trim() || path.join(homedir(), '.config');
  return path.join(config, 'mudengine-build', 'update-signing-key.pem');
}

function signingKey() {
  const given = (process.env['UPDATE_SIGNING_KEY'] ?? '').trim();
  if (given.length > 0) return given;
  try {
    return readFileSync(signingKeyFile(), 'utf8');
  } catch (error) {
    return fail(
      `no signing key: set UPDATE_SIGNING_KEY or put it at ${signingKeyFile()} (${error.message})`
    );
  }
}

/** electron-builder's file patterns, as far as `package.json` uses them: `**`, `*` and a leading `!`. */
function globToRegExp(glob) {
  const escaped = glob
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    // `**/` is any number of folders, none included, so `**/*` takes a file at the top.
    .replace(/\*\*\//g, '\u0001')
    .replace(/\*\*/g, '\u0000')
    .replace(/\*/g, '[^/]*')
    .replace(/\u0001/g, '(?:.*/)?')
    .replace(/\u0000/g, '.*');
  return new RegExp(`^${escaped}$`);
}

/** Whether the package takes a file of `resources/`, by the same filter the installer is built with. */
function resourceFilter(pkg) {
  const filter = pkg.build.extraResources.find((each) => each.from === 'resources')?.filter;
  if (!Array.isArray(filter)) fail('package.json no longer filters resources/ for the package');
  const rules = filter.map((glob) => ({
    keep: !glob.startsWith('!'),
    pattern: globToRegExp(glob.replace(/^!/, ''))
  }));
  // The last rule that matches decides, as in electron-builder.
  return (at) => rules.reduce((kept, rule) => (rule.pattern.test(at) ? rule.keep : kept), false);
}

/** Every file under a directory, relative to it, forward slashes, sorted. */
function filesUnder(dir) {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(dir, path.join(entry.parentPath, entry.name)))
    .map((at) => at.split(path.sep).join('/'))
    .sort();
}

function buildEntries(pkg) {
  /*
   * Main is ES modules in `.js` files, which Node reads as such only under a
   * `package.json` saying so. The installed program has the project's own;
   * a build in the home had none, and its first start ended at "Cannot use
   * import statement outside a module" (measured 2026-12-01).
   */
  const entries = [
    { path: BUILD_PACKAGE, bytes: Buffer.from(`${JSON.stringify({ type: pkg.type })}\n`) }
  ];
  for (const half of ['main', 'preload', 'renderer']) {
    const dir = path.join(root, 'out', half);
    for (const at of filesUnder(dir)) {
      // The pictures stay with the installed program; `pictures.json` lists them.
      if (half === 'renderer' && PICTURE_FOLDERS.some((folder) => at.startsWith(`${folder}/`))) {
        continue;
      }
      entries.push({ path: `out/${half}/${at}`, bytes: readFileSync(path.join(dir, at)) });
    }
  }
  const taken = resourceFilter(pkg);
  const resources = path.join(root, 'resources');
  for (const at of filesUnder(resources)) {
    if (taken(at)) {
      entries.push({ path: `resources/${at}`, bytes: readFileSync(path.join(resources, at)) });
    }
  }
  return entries;
}

function commitNotes() {
  const log = git('log', `-n${COMMITS_LISTED}`, '--format=%H%x1f%s%x1f%b%x1e');
  return log
    .split('\x1e')
    .map((record) => record.replace(/^\s+/, '').split('\x1f'))
    .filter((fields) => fields.length === 3)
    .flatMap(([commit, subject, body]) => notesOfCommit(commit, subject, body));
}

function releaseNotes(version) {
  const file = releaseNotesFile(root, version);
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    return fail(`${file} is not there. Write it with: npm run release:notes -- ${version}`);
  }
  const notes = notesOfText(text, `mudengine ${version}`);
  if (notes.length === 0) fail(`${file} has no paragraphs`);
  return notes;
}

const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
const commit = (process.env['GITHUB_SHA'] ?? '').trim() || git('rev-parse', 'HEAD').trim();
if (!isCommit(commit)) fail(`${commit} is not a commit`);

const entries = buildEntries(pkg);
if (!entries.some((entry) => entry.path === 'out/main/index.js')) {
  fail('out/main/index.js is not there. Run npm run build first.');
}
const build = gzipSync(packTar(entries), { level: 9 });

const manifest = asUpdateManifest({
  format: 1,
  channel,
  commit,
  version: pkg.version,
  builtAt: new Date().toISOString(),
  shell: SHELL,
  hosts: [...UPDATE_HOSTS],
  tag: channel === 'commit' ? COMMIT_CHANNEL_TAG : `v${pkg.version}`,
  size: build.length,
  sha256: createHash('sha256').update(build).digest('hex'),
  notes: channel === 'commit' ? commitNotes() : releaseNotes(pkg.version)
});
if (manifest === null) fail('the manifest this would write is not one the client reads');

const signed = JSON.stringify(manifest);
const signature = sign(null, Buffer.from(signed, 'utf8'), createPrivateKey(signingKey()));
const text = `${JSON.stringify({ signed, signature: signature.toString('base64') })}\n`;
if (readSignedManifest(text, UPDATE_PUBLIC_KEY) === null) {
  fail('the signing key is not the one clients hold the public half of (src/shared/update.ts)');
}

mkdirSync(outDir, { recursive: true });
writeFileSync(path.join(outDir, buildAssetName(commit)), build);
writeFileSync(path.join(outDir, MANIFEST_ASSET), text);
console.log(
  `build:update: ${channel} channel, ${pkg.version} at ${commit.slice(0, 8)}: ` +
    `${entries.length} files, ${(build.length / 1e6).toFixed(1)} MB, ${manifest.notes.length} notes, in ${outDir}`
);

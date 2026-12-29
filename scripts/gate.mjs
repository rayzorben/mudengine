/**
 * The gate (`mudengine-verify` § The gate is chosen by path).
 *
 *   npm run verify     per todo: the test files within two imports of the diff
 *   gate.mjs --landing the landing train's: the same tests, formatting and the build
 *   npm run gate       before a release, whole suites and the smokes
 *   npm run gate:all   everything, ignoring the ledger
 *
 * A step runs when no step has passed at the hash of the files it reads. The
 * ledger of passed hashes is one file for the clone and every worktree of it
 * (`<git common dir>/gate/state.json`), so nothing is checked twice over the
 * same bytes in any checkout; `--since <ref>` moves the report, never what
 * runs. Output goes to `.gate/logs/`; `--verbose` streams it, `--only=<step>`
 * runs one, `--without=<step>` leaves one out.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';

import { SIZE_LIMIT_FAILS } from './lib/bundle-size.mjs';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
process.chdir(ROOT);

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const value = (name) => {
  const i = args.indexOf(name);
  return i === -1 ? null : (args[i + 1] ?? null);
};
const LANDING = flag('--landing');
/** The tests near the diff rather than the whole suites; no smoke. */
const NARROW = flag('--narrow') || LANDING;
const ALL = flag('--all');
const DRY = flag('--dry-run');
const VERBOSE = flag('--verbose');
/** A flag that takes step names, as `--only a,b` or `--only=a,b`. */
const given = (name) => args.some((a) => a === name || a.startsWith(`${name}=`));
const stepsOf = (name) =>
  (value(name) ?? args.find((a) => a.startsWith(`${name}=`))?.slice(name.length + 1) ?? '')
    .split(',')
    .filter(Boolean);
const ONLY_GIVEN = given('--only');
const ONLY = stepsOf('--only');
const WITHOUT_GIVEN = given('--without');
const WITHOUT = stepsOf('--without');
const SINCE = value('--since') ?? 'HEAD';

// ------------------------------------------------------------ what changed

const git = (...argv) => {
  const r = spawnSync('git', argv, { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${argv.join(' ')} failed: ${r.stderr.trim()}`);
  return r.stdout.split('\n').filter(Boolean);
};
const changed = new Set([
  ...git('diff', '--name-only', SINCE),
  ...git('ls-files', '--others', '--exclude-standard')
]);
const isTest = (file) => file.includes('/__tests__/');

// ------------------------------------------------------- the module graph

/*
 * A test runs when a changed file is in its import closure, or is a file on
 * disk that something in that closure names (`resources/`, `locales/`,
 * `captures/`, `mdb/`, `src/`, `scripts/` — the guards read source as text
 * rather than importing it, so `src/main/client.ts` in a string is a claim on
 * that file and `src` is a claim on the tree; `scripts` is the probes'
 * two-argument guard's). The same closure decides the realm tests and the
 * corpus replay. Nothing here is a guessed directory mapping.
 */
const ALIASES = [
  ['@shared/', 'src/shared/'],
  ['@main/', 'src/main/'],
  ['@renderer/', 'src/renderer/src/']
];
const SPECIFIER =
  /\bfrom\s*['"]([^'"]+)['"]|\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)|^\s*import\s*['"]([^'"]+)['"]/gm;
const DISK = /['"]((?:resources|locales|captures|mdb|src|scripts)(?:\/[^'"]*)?)['"]/g;
const toPosix = (p) => p.split(path.sep).join('/');
const isFile = (p) => fs.existsSync(p) && fs.statSync(p).isFile();

function resolveSpecifier(spec, from) {
  let base;
  if (spec.startsWith('.')) base = path.join(path.dirname(from), spec);
  else {
    const alias = ALIASES.find(([prefix]) => spec.startsWith(prefix));
    if (!alias) return null;
    base = alias[1] + spec.slice(alias[0].length);
  }
  for (const candidate of [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    path.join(base, 'index.ts'),
    path.join(base, 'index.tsx')
  ]) {
    if (isFile(candidate)) return toPosix(path.normalize(candidate));
  }
  return null;
}

const edges = new Map();
function edgesOf(file) {
  const known = edges.get(file);
  if (known) return known;
  const text = fs.readFileSync(file, 'utf8');
  const imports = [];
  for (const m of text.matchAll(SPECIFIER)) {
    const target = resolveSpecifier(m[1] ?? m[2] ?? m[3], file);
    if (target) imports.push(target);
  }
  const reads = [...text.matchAll(DISK)].map((m) => m[1]);
  const e = { imports, reads };
  edges.set(file, e);
  return e;
}

/**
 * Every module an entry reaches, itself included, and every disk path the
 * entries and their test helpers name. A disk path named deeper in the
 * closure is not a claim: `i18n.ts` naming `locales/` would wake the realm
 * tests for a copy change.
 */
function reach(entries, depth = Infinity) {
  const modules = new Set();
  const reads = new Set();
  // Breadth first, so a module is met at its shortest distance from an entry.
  let level = [...entries];
  for (let d = 0; level.length > 0 && d <= depth; d++) {
    const next = [];
    for (const file of level) {
      if (modules.has(file)) continue;
      modules.add(file);
      const e = edgesOf(file);
      // A bare 'mdb' in a source module is a word; in a test it is a fixture root.
      if (isTest(file)) for (const r of e.reads) reads.add(r);
      else if (entries.includes(file)) for (const r of e.reads) if (r.includes('/')) reads.add(r);
      next.push(...e.imports);
    }
    level = next;
  }
  return { modules, reads };
}

const under = (file, prefix) =>
  file === prefix ||
  (file.startsWith(prefix) && (prefix.endsWith('/') || file[prefix.length] === '/'));

const walk = (dir, out = []) => {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(p, out);
    else out.push(toPosix(p));
  }
  return out;
};
const SRC = walk('src');
const UNIT_TESTS = SRC.filter(
  (f) => f.endsWith('.test.ts') && !f.endsWith('.realm.test.ts')
).sort();
const REALM_TESTS = SRC.filter((f) => f.endsWith('.realm.test.ts')).sort();

// ---------------------------------------------------------- what runs when

/*
 * The two smokes drive the whole app, so their closure is everything; these
 * are the paths whose change the real UI alone can catch (wiring, focus, a
 * measured box), which is `CLAUDE.md`'s smoke-by-path rule plus the renderer
 * itself. World, automation, the parser and pure shared modules are unit
 * tested and never wake a smoke.
 */
const SMOKE_PATHS = [
  'src/renderer/',
  'src/preload/',
  'src/main/index.ts',
  'src/main/windows/',
  'src/main/session/',
  'src/main/config/',
  'src/main/net/',
  'src/main/app/',
  'src/main/handlers/',
  'src/main/host/Host.ts',
  'src/main/host/ElectronHost.ts',
  'src/main/host/chosenFile.ts',
  // The hunting planner's worker, its own build entry, and the pool that loads it.
  'src/main/world/huntWorker.ts',
  'src/main/world/huntPool.ts',
  'src/shared/ipc.ts',
  'src/shared/types.ts',
  'src/shared/config.ts',
  'src/shared/internal.ts',
  'src/shared/themes.ts',
  'src/shared/notifications.ts',
  'src/shared/map.ts',
  'src/shared/drafts.ts',
  'src/shared/i18n.ts',
  'src/shared/regex.ts',
  'src/shared/profiles.ts',
  'src/shared/files.ts',
  'locales/',
  'resources/config/',
  'resources/servers/',
  // MegaMUD's monster table, beneath every character's list (todo 817).
  'resources/megamud/',
  'electron.vite.config.ts',
  'package.json',
  'package-lock.json',
  'scripts/smoke.mjs',
  'scripts/smoke/',
  'scripts/smoke-baseline.json'
];
const WEB_SMOKE_PATHS = [
  'src/main/host/',
  'src/main/client.ts',
  'src/main/index.ts',
  'src/preload/',
  'src/shared/ipc.ts',
  'src/shared/internal.ts',
  'src/renderer/src/lib/webBridge.ts',
  'src/renderer/src/lib/pickers.ts',
  // The copy the harness types for, and what finds it (`copyMatch.ts`).
  'locales/',
  'src/main/app/i18n.ts',
  'src/main/app/copyMatch.ts',
  'src/shared/i18n.ts',
  'src/shared/regex.ts',
  'scripts/web.mjs',
  'scripts/web-smoke.mjs',
  'scripts/web-smoke-baseline.json',
  'scripts/lib/browser.mjs',
  'electron.vite.config.ts',
  'package.json',
  'package-lock.json'
];
const CORPUS_ENTRIES = [
  'src/main/parse/Classifier.ts',
  'src/main/parse/patterns.ts',
  'src/main/world/WorldGraph.ts',
  // The fourth of `analyse-corpus.mjs`'s dynamic imports, and the one the
  // other three do not reach: the shipped sentence tables it classifies with.
  'src/main/world/ShippedSentences.ts'
];
const CORPUS_PATHS = ['captures/', 'resources/world/', 'scripts/analyse-corpus.mjs'];
/*
 * `buildRealm.ts` and the built worlds belong here as much as the archives do:
 * `RealmLibrary.worlds.realm.test.ts` is the assertion that the shipped files are at
 * `REALM_FORMAT` and were built from the archives in `mdb/`, and a format bump
 * touches the converter and the output without touching either path that used
 * to wake it. `buildRealm.ts` is claimed by typecheck, so it was not even
 * printed as unclaimed; `resources/world/` woke the corpus and not this.
 */
const REALM_PATHS = [
  'mdb/',
  'scripts/build-world.mjs',
  'src/main/world/buildRealm.ts',
  'resources/world/'
];

for (const p of [
  ...SMOKE_PATHS,
  ...WEB_SMOKE_PATHS,
  ...CORPUS_ENTRIES,
  ...CORPUS_PATHS,
  ...REALM_PATHS
]) {
  if (!fs.existsSync(p) && p !== 'captures/' && p !== 'mdb/')
    console.error(`gate: ${p} is named here and does not exist`);
}

// ------------------------------------------------------------- the ledger

/*
 * Which checks are already green, and at what inputs.
 *
 * A check's input set is the closure above plus the disk paths it reads; its
 * fingerprint is a hash of every one of those files' contents and of the
 * command itself. It runs when that differs from the fingerprint recorded the
 * last time it passed, and is skipped when it does not — so three changes in
 * a row under `src/main/world/` never wake a smoke and the fourth, under
 * `src/renderer/`, does. Contents and not mtimes: a branch switch rewrites
 * every mtime without changing a byte, and 11 MB of inputs hash in ~50ms.
 * `--all` ignores the ledger; a failing check records nothing.
 *
 * `passed` is every fingerprint a step has passed at and decides what runs.
 * It is keyed by the fingerprint alone and kept in the git common directory,
 * so a new worktree starts with everything its clone has already checked, two
 * checkouts with different bytes never overwrite each other's greens, and a
 * rebase onto a commit that was gated elsewhere re-runs only the steps whose
 * inputs the rebase changed (measured 2026-11-30: a fresh worktree ran all 702
 * test files on its first `verify`, and a rebase re-ran a 158s smoke).
 * `checks` and `digests` only word the report.
 */
const STATE = path.join(path.resolve(git('rev-parse', '--git-common-dir')[0]), 'gate/state.json');
const LOGS = '.gate/logs';
/** A fingerprint that passed this long ago is dropped at the next write, and runs once more. */
const KEEP_PASSED_MS = 30 * 24 * 60 * 60 * 1000;
const emptyLedger = () => ({ version: 2, passed: {}, checks: {}, digests: {} });
function readLedger() {
  try {
    const saved = JSON.parse(fs.readFileSync(STATE, 'utf8'));
    if (saved?.version === 2 && saved.passed) return { ...emptyLedger(), ...saved };
  } catch (e) {
    // Absent is the ordinary first run. Present and unreadable is a truncated
    // write, and a silent full `verify` looks exactly like a real one, so it
    // is said out loud.
    if (fs.existsSync(STATE))
      console.error(`gate: ${STATE} unreadable (${e.message}); everything runs`);
  }
  return emptyLedger();
}
let ledger = readLedger();
const passedAt = (hash) => ledger.passed[hash];
/*
 * What each file hashed to when a step last passed over it: the label saying
 * *which* input woke a step, which `git diff` cannot answer because a file
 * changed and checked an hour ago is still in it. A label, never a decision.
 * `format` keeps its own copy — narrowing a command to a subset has to know
 * that step passed over them, not that some step did.
 */
const seen = { ...ledger.digests };
function remember(entries, inputs) {
  // Another checkout may have passed steps since this run read the ledger:
  // its greens are taken up before this run's are added to them.
  const { checks, digests } = ledger;
  ledger = readLedger();
  Object.assign(ledger.checks, checks, entries);
  Object.assign(ledger.digests, digests);
  for (const file of new Set(inputs)) ledger.digests[file] = digestOf(file);
  for (const { hash, at } of Object.values(entries)) ledger.passed[hash] = at;
  const oldest = Date.now() - KEEP_PASSED_MS;
  for (const [hash, at] of Object.entries(ledger.passed))
    if (Date.parse(at) < oldest) delete ledger.passed[hash];
  fs.mkdirSync(path.dirname(STATE), { recursive: true });
  // Written whole and renamed over: a run killed mid-write leaves the last
  // good ledger rather than the half that would discard every green in it.
  // The name is this process's own, so two runs never write one temp file.
  const tmp = `${STATE}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(ledger, null, 1));
  fs.renameSync(tmp, STATE);
}

const digests = new Map();
function digestOf(file) {
  let d = digests.get(file);
  if (d === undefined) {
    try {
      d = crypto.createHash('sha1').update(fs.readFileSync(file)).digest('hex');
    } catch {
      // A named input that is not there is a state of its own, and a stable
      // one: `captures/` absent hashes the same on every run.
      d = 'absent';
    }
    digests.set(file, d);
  }
  return d;
}
function fingerprint(files, salt) {
  const h = crypto.createHash('sha256').update(`${salt}\n`);
  for (const f of [...new Set(files)].sort()) h.update(`${f} ${digestOf(f)}\n`);
  return h.digest('hex').slice(0, 16);
}

/** Directories in an input list stand for the files under them. */
function expand(paths) {
  const out = [];
  for (const p of paths) {
    if (!fs.existsSync(p)) continue;
    if (fs.statSync(p).isDirectory()) walk(p, out);
    else out.push(toPosix(p));
  }
  return out;
}

const CONFIGS = [
  'package.json',
  'package-lock.json',
  'electron.vite.config.ts',
  'tsconfig.json',
  'tsconfig.node.json',
  'tsconfig.web.json',
  'tsconfig.gateway.json',
  'vitest.config.ts',
  'vitest.realm.config.ts',
  // What a `.yaml` import becomes, in the build and in every test run.
  'scripts/lib/yaml-module.mjs',
  'scripts/lib/vitest-workers.mjs',
  '.prettierrc',
  '.prettierrc.json',
  '.prettierrc.yaml',
  'prettier.config.js'
].filter(isFile);
const TS_FILES = SRC.filter((f) => /\.tsx?$/.test(f));
const FORMATTABLE = SRC.filter((f) => /\.(ts|tsx|css)$/.test(f));
/** A closure's modules, the files it reads off disk, and what every run reads. */
const inputsOf = (entries, prefixes = []) => {
  const { modules, reads } = reach(entries);
  return [...modules, ...expand([...reads, ...prefixes]), ...CONFIGS];
};

// ---------------------------------------------------------- what runs when

const NODE = process.execPath;
const REGISTER = ['--import', './scripts/lib/register.mjs'];
const npx = process.platform === 'win32' ? 'npx.cmd' : 'npx';
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const now = () => new Date().toISOString();
const named = (list) =>
  list.length === 0 ? [] : [list[0] + (list.length > 1 ? ` (+${list.length - 1})` : '')];

const claimed = new Set();
/** A step the ledger decides: its fingerprint against the one it passed at. */
function gated(name, key, cmd, inputs) {
  const set = new Set(inputs);
  for (const c of changed) if (set.has(c)) claimed.add(c);
  const hash = fingerprint(inputs, cmd.join(' '));
  const was = ledger.checks[key];
  const green = !ALL && passedAt(hash) !== undefined;
  const stale = [...set].filter((f) => seen[f] !== digestOf(f)).sort();
  const woke = named(stale)[0] ?? named([...changed].filter((c) => set.has(c)))[0];
  return {
    name,
    cmd,
    inputs,
    run: !green,
    because: ALL ? 'everything' : (woke ?? (was ? 'inputs changed' : 'never run')),
    since: passedAt(hash),
    record: () => ({ [key]: { hash, at: now() } })
  };
}

/*
 * Every unit test file is its own ledger entry, so the inner loop shrinks as
 * it goes: the change that woke two test files stops waking them the moment
 * they pass, where `git diff HEAD` would keep waking them for the rest of the
 * session. `gate` still runs the whole suite as one check — the per-file
 * entries it writes on the way through are what make the next `verify` free.
 *
 * A test file's entry is over what it reaches within `NEAR` imports: itself,
 * what it imports, and what those import. The whole closure is the gate's
 * `unit tests` step: CI's on every push to main, and run here before a release.
 * Measured 2026-11-30 over 715 test files: an edit to `src/shared/internal.ts` is in the whole closure of 630
 * and within two imports of 151; `src/shared/types.ts`, 614 and 246;
 * `LoginLearner.ts`, 10 and 9. The whole closure made every `verify` after a
 * shared-module edit the full suite.
 */
const NEAR = 2;
const nearInputsOf = (t) => {
  const { modules, reads } = reach([t], NEAR);
  return [...modules, ...expand([...reads]), ...CONFIGS];
};
const testKey = (t) => `unit:${t}`;
const testHash = new Map();
for (const t of UNIT_TESTS) testHash.set(t, fingerprint(nearInputsOf(t), 'vitest run'));
const testEntries = (files) =>
  Object.fromEntries(files.map((t) => [testKey(t), { hash: testHash.get(t), at: now() }]));
const staleTests = UNIT_TESTS.filter((t) => ALL || passedAt(testHash.get(t)) === undefined);

const typecheck = () =>
  gated('typecheck', 'typecheck', [npm, 'run', 'typecheck'], [...TS_FILES, ...CONFIGS]);
const corpus = () =>
  gated(
    'corpus',
    'corpus',
    [NODE, ...REGISTER, 'scripts/analyse-corpus.mjs'],
    inputsOf(CORPUS_ENTRIES, [...CORPUS_PATHS, 'scripts/lib'])
  );

function formatting() {
  /*
   * Narrowing is sound only for the files this step's own map covers: the
   * fingerprint also holds `.prettierrc` and the lockfile, so a config bump
   * or a deletion moves it while no source file moved. `prettier --check`
   * with no file argument exits 0 having read nothing, which would stamp the
   * tree green against a config nothing was checked under — so an empty
   * narrowing is the whole tree, not an empty command.
   */
  /*
   * The per-file digests say a file was formatted, under the config they were
   * recorded with. The ledger is shared, so another checkout's record may be
   * under another `.prettierrc` or lockfile: it narrows this run only when it
   * was made under the config this checkout has.
   */
  const formatConfig = fingerprint(CONFIGS, 'prettier config');
  const formatted =
    ledger.checks.format?.config === formatConfig ? ledger.checks.format : undefined;
  const staleFormat = FORMATTABLE.filter((f) => formatted?.files?.[f] !== digestOf(f));
  const targets =
    ALL || !formatted || staleFormat.length === 0 ? ['src/**/*.{ts,tsx,css}'] : staleFormat;
  const format = gated(
    'format',
    'format',
    [npx, 'prettier', '--check'],
    [...FORMATTABLE, ...CONFIGS]
  );
  format.cmd = [npx, 'prettier', '--check', ...targets];
  const formatRecord = format.record;
  format.record = () => ({
    format: {
      ...formatRecord().format,
      config: formatConfig,
      files: Object.fromEntries(FORMATTABLE.map((f) => [f, digestOf(f)]))
    }
  });
  return format;
}

// A test file is typechecked and formatted but never bundled: the build's
// entries reach the app, not `__tests__`.
const build = () =>
  gated(
    'build',
    'build',
    [npx, 'electron-vite', 'build'],
    [
      ...SRC.filter((c) => !isTest(c)),
      ...expand(['locales', 'resources/config', 'resources/servers']),
      'scripts/lib/bundle-size.mjs',
      ...CONFIGS
    ]
  );

const plan = [];
if (NARROW) {
  plan.push(typecheck());
  plan.push({
    name: 'unit tests',
    cmd: [npx, 'vitest', 'run', ...staleTests],
    run: staleTests.length > 0,
    because: ALL ? 'everything' : (named(staleTests)[0] ?? 'never run'),
    skipped: `all ${UNIT_TESTS.length} green`,
    inputs: staleTests.flatMap(nearInputsOf),
    record: () => testEntries(staleTests)
  });
  /*
   * A landing runs no corpus replay: its baseline is `captures/baseline.json`,
   * an untracked file each checkout keeps for itself, so the reading a branch
   * accepted never reaches the train's checkout. The whole suites are CI's, on
   * the push that follows, and the smokes are run before a release: over 72
   * landing gates the whole unit suite turned down no wrong behaviour, and the
   * desktop smoke set the time of each (measured 2026-12-29).
   */
  if (LANDING) plan.push(formatting(), build());
  else plan.push(corpus());
} else {
  plan.push(typecheck());
  plan.push(formatting());

  const unit = gated('unit tests', 'unit', [npx, 'vitest', 'run'], inputsOf(UNIT_TESTS));
  const unitRecord = unit.record;
  unit.record = () => ({ ...unitRecord(), ...testEntries(UNIT_TESTS) });
  plan.push(unit);

  plan.push(
    gated(
      'realm tests',
      'realm',
      [npx, 'vitest', 'run', '--config', 'vitest.realm.config.ts'],
      inputsOf(REALM_TESTS, REALM_PATHS)
    )
  );
  plan.push(build());
  plan.push(corpus());
  // Both smokes drive the build in `out/`, so they start once it has passed.
  plan.push({
    ...gated(
      'smoke',
      'smoke',
      [NODE, ...REGISTER, 'scripts/smoke.mjs'],
      [...expand([...SMOKE_PATHS, 'scripts/lib']).filter((c) => !isTest(c)), ...CONFIGS]
    ),
    after: 'build'
  });
  plan.push({
    ...gated(
      'web smoke',
      'web-smoke',
      [NODE, ...REGISTER, 'scripts/web-smoke.mjs'],
      [...expand([...WEB_SMOKE_PATHS, 'scripts/lib']).filter((c) => !isTest(c)), ...CONFIGS]
    ),
    after: 'build'
  });
}
/*
 * What a check would read is a claim on a changed file whether or not this
 * mode runs that check: `verify` does not run the smokes, and a changed
 * `locales/` file is still covered by the gate that will.
 */
const COVERED = [...SMOKE_PATHS, ...WEB_SMOKE_PATHS, ...REALM_PATHS, ...CORPUS_PATHS];
for (const c of changed)
  if (isTest(c) || /\.(ts|tsx)$/.test(c) || COVERED.some((p) => under(c, p))) claimed.add(c);
/** Stands down the steps a flag's names do (`--without`) or do not (`--only`) cover. */
function standDown(flagName, named, whenNamed, skipped) {
  const names = plan.map((s) => s.name);
  const unknown = named.filter((o) => !names.some((n) => n.startsWith(o)));
  if (named.length === 0 || unknown.length > 0) {
    console.error(
      `gate: ${flagName} ${named.length === 0 ? 'needs a step name' : `names no step: ${unknown.join(', ')}`}. This run has: ${names.join(', ')}`
    );
    process.exit(2);
  }
  for (const s of plan)
    if (named.some((o) => s.name.startsWith(o)) === whenNamed) {
      s.run = false;
      s.skipped = skipped;
    }
}
if (ONLY_GIVEN) standDown('--only', ONLY, false, 'not named by --only');
if (WITHOUT_GIVEN) standDown('--without', WITHOUT, true, 'left out by --without');
const unclaimed = [...changed].filter((c) => !claimed.has(c));

// ------------------------------------------------------------ say it, do it

const mode = LANDING ? 'landing gate' : NARROW ? 'verify' : 'gate';
const clock = (at) => (at ? new Date(at).toTimeString().slice(0, 5) : 'never');
console.log(
  `${mode} ${ALL ? 'of everything' : `against ${SINCE}`}: ${changed.size} file${changed.size === 1 ? '' : 's'} changed\n`
);
for (const s of plan) {
  console.log(
    `  ${s.run ? 'run ' : 'skip'}  ${s.name.padEnd(12)} ${
      s.run ? s.because : (s.skipped ?? `green since ${clock(s.since)}`)
    }`
  );
}
if (NARROW && staleTests.length > 0) {
  console.log(
    `\n  ${staleTests.length} of ${UNIT_TESTS.length} unit test files are within ${NEAR} imports of a change since they last passed:`
  );
  for (const t of staleTests.slice(0, 12)) console.log(`    ${t}`);
  if (staleTests.length > 12) console.log(`    … ${staleTests.length - 12} more`);
}
if (unclaimed.length > 0 && !ALL) {
  console.log(
    `\n  no check claims: ${unclaimed.slice(0, 8).join(', ')}${unclaimed.length > 8 ? ` (+${unclaimed.length - 8})` : ''}`
  );
}
console.log('');
if (DRY) process.exit(0);
if (!plan.some((s) => s.run)) {
  console.log(
    ONLY_GIVEN
      ? `${mode}: nothing to run — ${ONLY.join(', ')} is green at these inputs.`
      : `${mode}: nothing to run — every check is green at these inputs. gate:all ignores the ledger.`
  );
  process.exit(0);
}

const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
// A build over its size limit warns when run by hand and fails here.
env[SIZE_LIMIT_FAILS] = '1';
fs.mkdirSync(LOGS, { recursive: true });
const took = [];
const failed = [];
const started = Date.now();
const seconds = (ms) => `${(ms / 1000).toFixed(1)}s`;

/** One step in a child process; resolves with how it ended, never rejects. */
function runStep(s) {
  const log = path.join(LOGS, `${s.name.replace(/\s+/g, '-')}.log`);
  if (VERBOSE) process.stdout.write(`── ${s.name}\n\n`);
  const t0 = Date.now();
  // A green run is one line; a failing one is its own tail and a path. The
  // output of a passing smoke is the largest thing this script can print.
  const fd = VERBOSE ? null : fs.openSync(log, 'w');
  return new Promise((resolve) => {
    let ended = false;
    const end = (status, signal) => {
      if (ended) return;
      ended = true;
      if (fd !== null) fs.closeSync(fd);
      resolve({ s, log, status, signal, ms: Date.now() - t0 });
    };
    const child = spawn(s.cmd[0], s.cmd.slice(1), {
      stdio: VERBOSE ? 'inherit' : ['ignore', fd, fd],
      env
    });
    child.on('error', (e) => end(null, e.message));
    child.on('exit', end);
  });
}

function report({ s, log, status, signal, ms }) {
  took.push(`${s.name} ${seconds(ms)}`);
  if (status === 0) {
    remember(s.record(), s.inputs ?? []);
    console.log(`── ${s.name} ${seconds(ms)}`);
    return;
  }
  failed.push({ name: s.name, code: status ?? signal });
  console.log(`── ${s.name} failed (exit ${status ?? signal}) after ${seconds(ms)}`);
  if (!VERBOSE) {
    const tail = fs.readFileSync(log, 'utf8').split('\n').slice(-40).join('\n');
    console.log(`\n${tail}\n  … ${log}\n`);
  }
}

/*
 * Steps run side by side, each in its own process, and a step with `after`
 * starts once that step has passed (the smokes drive the build in `out/`). The
 * run was each step in turn: 300s, of which the smoke was 193s and the realm
 * tests 62s (2026-12-15), and the smoke spends most of its time waiting on the
 * app rather than on a core. A failing step is printed when it fails and the
 * others run on, so their greens are recorded and the next run skips them.
 * `--verbose` streams, so it runs one step at a time.
 */
const limit = VERBOSE ? 1 : Infinity;
const waiting = plan.filter((s) => s.run);
const ran = new Map();
const running = new Set();
await new Promise((done) => {
  const pump = () => {
    for (const s of [...waiting]) {
      if (running.size >= limit) break;
      const first = s.after ? plan.find((p) => p.name === s.after && p.run) : undefined;
      if (first && !ran.has(first.name)) continue;
      waiting.splice(waiting.indexOf(s), 1);
      if (first && ran.get(first.name) !== 0) {
        ran.set(s.name, null);
        console.log(`── ${s.name} not run: ${first.name} did not pass`);
        failed.push({ name: s.name, code: 1 });
        continue;
      }
      running.add(s);
      void runStep(s).then((r) => {
        running.delete(s);
        ran.set(s.name, r.status);
        report(r);
        pump();
      });
    }
    if (waiting.length === 0 && running.size === 0) done();
  };
  pump();
});

if (failed.length > 0) {
  console.log(
    `\n${mode}: ${failed.map((f) => `${f.name} (exit ${f.code})`).join(', ')} failed after ${seconds(Date.now() - started)}`
  );
  console.log(`  ${took.join(' · ')}`);
  process.exit(typeof failed[0].code === 'number' && failed[0].code !== 0 ? failed[0].code : 1);
}
console.log(`\n${mode}: clean in ${seconds(Date.now() - started)}`);
if (took.length > 0) console.log(`  ${took.join(' · ')}`);

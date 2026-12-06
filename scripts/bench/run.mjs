/**
 * What main's per-line and startup work costs, measured.
 *
 *   npm run bench [-- --world <realm.jsonl.gz>] [--capture <session.mudcap.jsonl>]
 *                 [--chunks <n>] [--only micro|replay] [--json <file>]
 *
 * `micro` times single pieces against a realm (`micro.mjs`); `replay` reads a
 * recorded session through a whole session (`replay.mjs`) and needs a
 * capture, which the client writes with `logging.capture` on. Run it before
 * and after a change, on a quiet machine, and compare the two tables; `--json`
 * writes the rows for that. Through `tsx`, whose wrapping adds about a fifth
 * to every figure, so the two runs compare and neither is the built client's.
 */
import fs from 'node:fs';
import path from 'node:path';

import { flag, table } from './lib/measure.mjs';

const args = process.argv.slice(2);
const shipped = ['paradigm.jsonl.gz', 'majormud.jsonl.gz']
  .map((name) => path.resolve('resources/world', name))
  .find((file) => fs.existsSync(file));
const worldFile = path.resolve(flag(args, 'world', shipped ?? ''));
if (!fs.existsSync(worldFile) || fs.statSync(worldFile).isDirectory()) {
  console.error('no realm data: run `npm run build:world`, or name a file with --world');
  process.exit(1);
}
const only = flag(args, 'only', null);
const captureFile = flag(args, 'capture', null);
const rows = [];

if (only === null || only === 'micro') {
  const { microBenches } = await import('./micro.mjs');
  rows.push(...(await microBenches({ worldFile, capturesDirectory: path.resolve('captures') })));
}
if (only === null || only === 'replay') {
  if (captureFile === null) {
    console.log('replay: skipped, no --capture <session.mudcap.jsonl> given');
  } else {
    const { replayBench } = await import('./replay.mjs');
    const limit = Number(flag(args, 'chunks', 600)) || 600;
    rows.push(...(await replayBench({ worldFile, captureFile: path.resolve(captureFile), limit })));
  }
}

console.log(`\nrealm: ${worldFile}`);
console.log(table(rows));
const json = flag(args, 'json', null);
if (json !== null) fs.writeFileSync(path.resolve(json), `${JSON.stringify(rows, null, 2)}\n`);
// The session's workers and timers are put down; nothing else is owed a wait.
process.exit(0);

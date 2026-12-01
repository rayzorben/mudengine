/**
 * The three small files that say which build starts: `current.json`,
 * `starting.json` and `failed.json` (`updateLayout.ts`). Read and written
 * whole and synchronously, because the start file reads them before anything
 * else runs. A file that does not parse reads as absent.
 */
import fs from 'node:fs';
import path from 'node:path';

import { writeWholeSync } from '../app/writeWhole';
import { isCommit } from '../../shared/update';
import { isRecord } from '../../shared/values';

function readJson(file: string): unknown {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    // Absent, unreadable or cut short: nothing is named.
    return null;
  }
}

/** The commit a pointer file names, or null. */
export function readCommit(file: string): string | null {
  const raw = readJson(file);
  return isRecord(raw) && isCommit(raw['commit']) ? raw['commit'] : null;
}

export function writeCommit(file: string, commit: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  writeWholeSync(file, `${JSON.stringify({ commit })}\n`);
}

export interface Starting {
  commit: string;
  pid: number;
}

export function readStarting(file: string): Starting | null {
  const raw = readJson(file);
  if (!isRecord(raw) || !isCommit(raw['commit'])) return null;
  const pid = raw['pid'];
  return typeof pid === 'number' && Number.isInteger(pid) ? { commit: raw['commit'], pid } : null;
}

export function writeStarting(file: string, starting: Starting): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  writeWholeSync(file, `${JSON.stringify(starting)}\n`);
}

/** Removes a pointer. Absent already is the same answer. */
export function forget(file: string): void {
  fs.rmSync(file, { force: true });
}

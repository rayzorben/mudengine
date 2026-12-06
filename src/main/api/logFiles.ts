/**
 * The files in the log folder, for the control API: listed by name, and read
 * whole or narrowed to the lines holding some text and to the last few.
 *
 * A name is chosen before any file is asked about, because a folder of session
 * records has held 75,000 files (`mudengine-verify` › *Searching a log
 * directory*) and a `stat` of each would be the whole request.
 */
import { createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Transform, type TransformCallback } from 'node:stream';
import { StringDecoder } from 'node:string_decoder';

import { resolveWithin } from '../app/browse';
import { tuning } from '../app/tuning';
import { ACTIVITY_SUFFIX, CAPTURE_SUFFIX, isSessionRecord, LOG_SUFFIX } from '../session/filename';

export type LogKind = 'session' | 'activity' | 'capture' | 'other';

export interface LogFile {
  /** Relative to the log folder, `/` between a folder and a file. */
  name: string;
  kind: LogKind;
  /** Whose session record it is, as the file name spells it; null for any other file. */
  character: string | null;
  bytes: number;
  /** Last written, ISO 8601. */
  modified: string;
}

/** Which files a listing keeps; a field left null keeps all. */
export interface LogChoice {
  character: string | null;
  kind: LogKind | null;
  /** Session records whose names sort at or after this, so `2026-12-05` is that day onward. */
  since: string | null;
}

/** `stamp`'s length and the `_` after it (`session/filename.ts`). */
const STAMP_LENGTH = 'YYYY-MM-DD_HH-MM-SS_'.length;

const KIND_BY_SUFFIX: ReadonlyArray<readonly [string, LogKind]> = [
  // The activity record's suffix ends in the session log's, so it is tried first.
  [ACTIVITY_SUFFIX, 'activity'],
  [CAPTURE_SUFFIX, 'capture'],
  [LOG_SUFFIX, 'session']
];

/** What a file is and whose, from its name alone. */
export function describeLogName(name: string): Pick<LogFile, 'kind' | 'character'> {
  const base = path.posix.basename(name);
  if (!isSessionRecord(base)) return { kind: 'other', character: null };
  const [suffix, kind] = KIND_BY_SUFFIX.find(([end]) => base.endsWith(end))!;
  return { kind, character: base.slice(STAMP_LENGTH, -suffix.length) };
}

function chosen(name: string, choice: LogChoice): boolean {
  const { kind, character } = describeLogName(name);
  if (choice.kind !== null && kind !== choice.kind) return false;
  if (choice.character !== null && character?.toLowerCase() !== choice.character.toLowerCase())
    return false;
  // Only a session record's name starts with when it was opened.
  return choice.since === null || (kind !== 'other' && path.posix.basename(name) >= choice.since);
}

async function namesIn(directory: string): Promise<string[]> {
  const top = await fs.readdir(directory, { withFileTypes: true });
  const names = top.filter((entry) => entry.isFile()).map((entry) => entry.name);
  // One folder down: `stalls/`, and `cited/` where a cited capture is kept.
  for (const folder of top.filter((entry) => entry.isDirectory())) {
    const inside = await fs.readdir(path.join(directory, folder.name), { withFileTypes: true });
    for (const entry of inside) if (entry.isFile()) names.push(`${folder.name}/${entry.name}`);
  }
  return names;
}

/** The chosen files, newest name last. A folder that is not there holds none. */
export async function listLogs(directory: string, choice: LogChoice): Promise<LogFile[]> {
  let names: string[];
  try {
    names = await namesIn(directory);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  const kept = names.filter((name) => chosen(name, choice)).sort();
  const files: LogFile[] = [];
  const atOnce = tuning().api.logStatsAtOnce;
  for (let at = 0; at < kept.length; at += atOnce) {
    const batch = kept.slice(at, at + atOnce).map(async (name) => {
      try {
        const stat = await fs.stat(path.join(directory, name));
        const modified = stat.mtime.toISOString();
        return { name, ...describeLogName(name), bytes: stat.size, modified };
      } catch (error) {
        // Swept between the listing and the question: it is not there to list.
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
        throw error;
      }
    });
    for (const file of await Promise.all(batch)) if (file !== null) files.push(file);
  }
  return files;
}

/** A named file's real path and size, or null where it is not a file under the log folder. */
export async function findLog(
  directory: string,
  name: string
): Promise<{ file: string; bytes: number } | null> {
  const resolved = await resolveWithin(directory, name);
  if (resolved.kind !== 'within') return null;
  const stat = await fs.stat(resolved.real);
  return stat.isFile() ? { file: resolved.real, bytes: stat.size } : null;
}

/** Which lines of a file are sent; both null is the whole file. */
export interface LineChoice {
  /** Only lines holding this text, whatever its case. */
  contains: string | null;
  /** Only the last this many of them. */
  tail: number | null;
}

/** Keeps the chosen lines of the text passing through, each ending in a newline. */
export class ChosenLines extends Transform {
  private rest = '';
  private readonly needle: string | null;
  // A character cut by a chunk's end is held until the rest of it arrives.
  private readonly decoder = new StringDecoder('utf8');
  /** The last `tail` lines kept, as a ring written at `next`. */
  private readonly last: string[] = [];
  private next = 0;

  constructor(private readonly choice: LineChoice) {
    super();
    this.needle = choice.contains?.toLowerCase() ?? null;
  }

  private keep(line: string): void {
    if (this.needle !== null && !line.toLowerCase().includes(this.needle)) return;
    const { tail } = this.choice;
    if (tail === null) {
      this.push(`${line}\n`);
      return;
    }
    if (tail === 0) return;
    this.last[this.next] = line;
    this.next = (this.next + 1) % tail;
  }

  private keepText(text: string): void {
    const lines = (this.rest + text).split('\n');
    this.rest = lines.pop() ?? '';
    for (const line of lines) this.keep(line);
  }

  override _transform(chunk: Buffer, _encoding: string, done: TransformCallback): void {
    this.keepText(this.decoder.write(chunk));
    done();
  }

  override _flush(done: TransformCallback): void {
    this.keepText(this.decoder.end());
    if (this.rest.length > 0) this.keep(this.rest);
    // Oldest first: a ring that has filled starts at `next`.
    const from = this.last.length === this.choice.tail ? this.next : 0;
    for (let i = 0; i < this.last.length; i++) {
      this.push(`${this.last[(from + i) % this.last.length]!}\n`);
    }
    done();
  }
}

/** The file's text as asked for: the whole of it, or its chosen lines. */
export function readLog(file: string, choice: LineChoice): NodeJS.ReadableStream {
  const whole = createReadStream(file);
  if (choice.contains === null && choice.tail === null) return whole;
  const lines = new ChosenLines(choice);
  whole.on('error', (error) => lines.destroy(error));
  return whole.pipe(lines);
}

/**
 * Pictures the art server drew, on disk (todo 20261019-0931-01): each under
 * the hash it was asked by (a portrait's facts, a room's description), the
 * newest `kept`, one store per kind; and per character the hash of its last
 * portrait, so a restart shows it at once and asks nothing while the facts
 * stay the same. A living portrait's idle loops (todo 20261209-1200-01) are
 * kept the same way, as MP4.
 */
import fs from 'node:fs';
import path from 'node:path';

import { errorMessage, isRecord } from '../../shared/values';
import { writeWhole } from '../app/writeWhole';

/** Bytes the art server drew, and their type. */
export interface Drawn<T extends string> {
  bytes: Uint8Array;
  type: T;
}

export type Picture = Drawn<'image/webp' | 'image/png'>;
/** An idle loop. */
export type Loop = Drawn<'video/mp4'>;

const PICTURES: Record<Picture['type'], string> = { 'image/webp': '.webp', 'image/png': '.png' };
const LOOPS: Record<Loop['type'], string> = { 'video/mp4': '.mp4' };

/** The picture or loop as a window loads it. */
export function dataUrlOf(drawn: Drawn<string>): string {
  return `data:${drawn.type};base64,${Buffer.from(drawn.bytes).toString('base64')}`;
}
/** A portrait's facts hash, as each drawing of it is kept under. */
export const HASH = /^[0-9a-f]{32}$/;

/** Drawings of one kind on disk, each under its hash, the newest `kept`. */
export class DrawnCache<T extends string> {
  constructor(
    private readonly dir: string,
    private readonly kept: () => number,
    private readonly extensions: Record<T, string>
  ) {}

  async get(hash: string): Promise<Drawn<T> | null> {
    for (const [type, extension] of Object.entries(this.extensions) as [T, string][]) {
      try {
        const bytes = await fs.promises.readFile(path.join(this.dir, hash + extension));
        return { bytes: new Uint8Array(bytes), type };
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
          throw new Error(`a kept picture could not be read: ${errorMessage(error)}`);
        }
      }
    }
    return null;
  }

  /** The hash of every drawing kept. */
  async hashes(): Promise<Set<string>> {
    let names: string[];
    try {
      names = await fs.promises.readdir(this.dir);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return new Set();
      throw new Error(`the kept pictures could not be listed: ${errorMessage(error)}`);
    }
    const extensions: string[] = Object.values(this.extensions);
    return new Set(
      names.flatMap((name) => {
        const extension = extensions.find((one) => name.endsWith(one));
        return extension === undefined ? [] : [name.slice(0, -extension.length)];
      })
    );
  }

  async put(hash: string, drawn: Drawn<T>): Promise<void> {
    await writeWhole(path.join(this.dir, hash + this.extensions[drawn.type]), drawn.bytes);
    await this.trim();
  }

  /** The oldest past the count go, by when each was written. */
  private async trim(): Promise<void> {
    const extensions: string[] = Object.values(this.extensions);
    const names = (await fs.promises.readdir(this.dir)).filter((name) =>
      extensions.some((extension) => name.endsWith(extension))
    );
    const excess = names.length - this.kept();
    if (excess <= 0) return;
    const dated = await Promise.all(
      names.map(async (name) => ({
        name,
        at: (await fs.promises.stat(path.join(this.dir, name))).mtimeMs
      }))
    );
    dated.sort((a, b) => a.at - b.at);
    await Promise.all(
      dated
        .slice(0, excess)
        .map(({ name }) => fs.promises.rm(path.join(this.dir, name), { force: true }))
    );
  }
}

export class PictureCache extends DrawnCache<Picture['type']> {
  constructor(dir: string, kept: () => number) {
    super(dir, kept, PICTURES);
  }
}

export class LoopCache extends DrawnCache<Loop['type']> {
  constructor(dir: string, kept: () => number) {
    super(dir, kept, LOOPS);
  }
}

/**
 * One character's last portrait and when it last had the server draw one, `{ "hash": …,
 * "askedAt": … }` in its record, so the hour between drawings holds across a restart.
 */
export interface PortraitRecord {
  hash: string | null;
  askedAt: number | null;
}

export const NO_PORTRAIT_RECORD: PortraitRecord = { hash: null, askedAt: null };

export interface LastPortrait {
  read(): Promise<PortraitRecord>;
  write(record: PortraitRecord): Promise<void>;
}

export function lastPortraitAt(file: string): LastPortrait {
  return {
    async read() {
      try {
        const json: unknown = JSON.parse(await fs.promises.readFile(file, 'utf8'));
        if (!isRecord(json)) return NO_PORTRAIT_RECORD;
        const { hash, askedAt } = json;
        return {
          hash: typeof hash === 'string' && HASH.test(hash) ? hash : null,
          askedAt: typeof askedAt === 'number' && Number.isFinite(askedAt) ? askedAt : null
        };
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return NO_PORTRAIT_RECORD;
        // A record that does not parse names no portrait; the next one drawn rewrites it.
        if (error instanceof SyntaxError) return NO_PORTRAIT_RECORD;
        throw new Error(`${file} could not be read: ${errorMessage(error)}`);
      }
    },
    async write(record) {
      await writeWhole(file, JSON.stringify(record));
    }
  };
}

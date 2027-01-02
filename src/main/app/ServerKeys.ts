/**
 * The key each SSH server showed on its first connection, in
 * `server-keys.json` under the home, so a server answering in its place with
 * another key is refused before a password is sent to it. A file that does not
 * read throws: no record of a key is not the same as a server never met.
 */
import fs from 'node:fs';

import { errorMessage, isRecord } from '../../shared/values';
import { writeWhole } from './writeWhole';

export type ServerKeyAnswer = 'known' | 'new' | 'changed';

export class ServerKeys {
  /** One read and write at a time: two characters meet a new server together at launch. */
  private turn: Promise<unknown> = Promise.resolve();

  constructor(private readonly file: string) {}

  /** Whether `fingerprint` is the key kept for the server; a server never met has it kept. */
  check(host: string, port: number, fingerprint: string): Promise<ServerKeyAnswer> {
    return this.inTurn(async () => {
      const kept = await this.read();
      const at = addressOf(host, port);
      const known = kept.get(at);
      if (known !== undefined) return known === fingerprint ? 'known' : 'changed';
      await this.write(kept.set(at, fingerprint));
      return 'new';
    });
  }

  /** Forgets a server's key, so the next connection keeps whatever it shows. False where none was kept. */
  forget(host: string, port: number): Promise<boolean> {
    return this.inTurn(async () => {
      const kept = await this.read();
      if (!kept.delete(addressOf(host, port))) return false;
      await this.write(kept);
      return true;
    });
  }

  private inTurn<T>(work: () => Promise<T>): Promise<T> {
    const mine = this.turn.then(work);
    // The caller has the failure; the next in line still gets its turn.
    this.turn = mine.catch(() => undefined);
    return mine;
  }

  private async read(): Promise<Map<string, string>> {
    try {
      const value: unknown = JSON.parse(await fs.promises.readFile(this.file, 'utf8'));
      if (!isRecord(value)) throw new Error('not a list of servers');
      return new Map(
        Object.entries(value).filter(
          (entry): entry is [string, string] => typeof entry[1] === 'string'
        )
      );
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return new Map();
      throw new Error(`${this.file} could not be read: ${errorMessage(error)}`);
    }
  }

  private write(kept: ReadonlyMap<string, string>): Promise<void> {
    return writeWhole(this.file, `${JSON.stringify(Object.fromEntries(kept), null, 2)}\n`);
  }
}

function addressOf(host: string, port: number): string {
  return `${host.trim().toLowerCase()}:${port}`;
}

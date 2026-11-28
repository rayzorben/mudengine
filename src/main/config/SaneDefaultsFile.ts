import fs from 'node:fs';
import { parse } from 'yaml';

import { DEFAULT_CONFIG } from '../../shared/config';
import { asSaneDefaults, type SaneNode } from '../../shared/saneDefaults';
import { errorMessage } from '../../shared/values';

/**
 * The shipped tree of sane defaults (`resources/config/sane-defaults.yaml`),
 * read once and kept. A file that is missing, will not parse or has a fault
 * gives nobody anything and says why once: half a tree would write half a
 * character's settings.
 */
export class SaneDefaultsFile {
  private loaded: { nodes: readonly SaneNode[] | null } | null = null;

  constructor(
    private readonly file: string,
    private readonly say: (message: string) => void
  ) {}

  /** The tree's nodes, or null where the file gave none. */
  nodes(): readonly SaneNode[] | null {
    this.loaded ??= { nodes: this.load() };
    return this.loaded.nodes;
  }

  private load(): readonly SaneNode[] | null {
    let read;
    try {
      read = asSaneDefaults(
        parse(fs.readFileSync(this.file, 'utf8')) as unknown,
        DEFAULT_CONFIG.automation
      );
    } catch (error) {
      this.say(`sane defaults: ${this.file} could not be read: ${errorMessage(error)}`);
      return null;
    }
    if (read.ok) return read.nodes;
    this.say(`sane defaults: ${this.file} is not used: ${read.faults.join('; ')}`);
    return null;
  }
}

/** A whole downloaded build in a home, as the updater leaves one: its entry and the manifest it came with. */
import fs from 'node:fs';
import path from 'node:path';

import type { UpdateManifest } from '../../../shared/update';
import { BUILD_FACTS, BUILD_MAIN, type UpdateLayout } from '../../app/updateLayout';

export function buildOnDisk(
  layout: UpdateLayout,
  commit: string,
  over: Partial<Pick<UpdateManifest, 'shell' | 'hosts'>> = {}
): void {
  const dir = layout.build(commit);
  const facts: UpdateManifest = {
    format: 1,
    channel: 'commit',
    commit,
    version: '0.14.0',
    builtAt: '2026-12-01T22:00:00.000Z',
    shell: 1,
    hosts: ['electron', 'web'],
    tag: 'commit',
    size: 1,
    sha256: 'f'.repeat(64),
    notes: [],
    ...over
  };
  fs.mkdirSync(path.dirname(path.join(dir, BUILD_MAIN)), { recursive: true });
  fs.writeFileSync(path.join(dir, BUILD_MAIN), '');
  fs.writeFileSync(path.join(dir, BUILD_FACTS), JSON.stringify(facts));
}

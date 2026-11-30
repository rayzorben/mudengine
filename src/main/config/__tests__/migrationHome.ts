import { afterEach, beforeEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { migrateHome, type MigrationOptions } from '../Migration';
import { homeAt, type Home } from '../../app/home';

/**
 * What every `Migration.*.test.ts` shares: the home under test, the legacy
 * options file and the two helpers that migrate it. The files are numbered in
 * the order their migrations were written; a new one goes in the last.
 */
/** The home a test migrates: a fresh one each, with what the migration said about it. */
export const at: { dir: string; old: string; home: Home; said: string[] } = {
  dir: '',
  old: '',
  home: homeAt(''),
  said: []
};

export const OPTIONS = `# The user's own notes, which they wrote.
connection:
  host: orohost
  port: 2427

servers:
  # Added by the server itself on 2026-08-27.
  - name: GreaterMUD (local)
    host: orohost
    port: 2427
    encoding: cp437
  - name: Bearfather
    host: bbs.bearfather.net
    port: 23

automation:
  # The sewers: the lairs a level 6 can reach.
  loops:
    - name: Sewer loop
      stops:
        - 'Sewer Tunnel 1/606'
        - 'Sewer Tunnel 1/604'
`;

export function migrate(withTemplate = false, worlds?: MigrationOptions['worlds']): void {
  at.said = [];
  migrateHome({
    worlds,
    home: at.home,
    legacyOptions: [path.join(at.old, 'user.yaml')],
    // Off by default so the sparse-overlay cases below are read as themselves;
    // the two that are about the template ask for it by name.
    template: withTemplate ? path.resolve('resources/config/default.yaml') : undefined,
    internalTemplate: withTemplate ? path.resolve('resources/config/internal.yaml') : undefined,
    profileTemplate: withTemplate
      ? path.resolve('resources/config/profile.default.yaml')
      : undefined,
    note: (m) => at.said.push(m)
  });
}

/** A character's file with the given text, as `home` lays it out. */
export function profile(id: string, text: string): string {
  const scope = at.home.profile(id);
  fs.mkdirSync(scope.dir, { recursive: true });
  fs.writeFileSync(scope.file, text, 'utf8');
  return scope.file;
}

/** Gives each test of the calling file a home of its own to migrate. */
export function useMigrationHome(): void {
  beforeEach(() => {
    at.dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-home-'));
    at.home = homeAt(path.join(at.dir, 'home'));
    at.old = path.join(at.dir, 'old');
    fs.mkdirSync(at.old, { recursive: true });
  });

  afterEach(() => {
    fs.rmSync(at.dir, { recursive: true, force: true });
  });
}

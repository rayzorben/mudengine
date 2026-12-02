import fs from 'node:fs';
import { describe, expect, it } from 'vitest';

import {
  asPictures,
  asUpdateManifest,
  buildUrl,
  isPicturePath,
  manifestUrl,
  notesOfCommit,
  notesOfText,
  notesSince,
  pictureFileName,
  sameCommit,
  SHELL,
  SHELL_ELECTRON_MAJOR,
  UPDATE_CHANNELS,
  type UpdateManifest
} from '../update';
import { DEFAULT_UPDATES, normalizeUpdates } from '../updateConfig';

const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const C = 'c'.repeat(40);

const manifest: UpdateManifest = {
  format: 1,
  channel: 'commit',
  commit: A,
  version: '0.12.0',
  builtAt: '2026-12-01T22:00:00.000Z',
  shell: 1,
  hosts: ['electron', 'web'],
  tag: 'commit',
  size: 7_000_000,
  sha256: 'f'.repeat(64),
  notes: [
    {
      commit: A,
      title: 'Open the quest book wide',
      paragraphs: ['It opened too narrow.'],
      kind: null
    }
  ]
};

describe('update.json', () => {
  it('reads a manifest a build writes', () => {
    expect(asUpdateManifest(JSON.parse(JSON.stringify(manifest)))).toEqual(manifest);
  });

  it('refuses one with any field a build would not write', () => {
    const wrong: Array<Partial<Record<keyof UpdateManifest, unknown>>> = [
      { format: 2 },
      { channel: 'nightly' },
      { commit: 'a61876f5' },
      { version: '0.12' },
      { builtAt: 'yesterday' },
      { shell: 0 },
      { hosts: 'web' },
      { hosts: [] },
      { tag: '../../other/repo' },
      { size: -1 },
      { sha256: 'abc' },
      { notes: [{ commit: null, title: '', paragraphs: [] }] },
      { notes: [{ commit: 'short', title: 'x', paragraphs: [] }] },
      { notes: 'none' }
    ];
    for (const change of wrong) {
      expect(asUpdateManifest({ ...manifest, ...change }), JSON.stringify(change)).toBeNull();
    }
    expect(asUpdateManifest(null)).toBeNull();
  });

  it('reads a manifest from before builds named their hosts as the desktop only', () => {
    // v0.14.0's own manifest has no `hosts`, and its build cannot run under the web host.
    const { hosts: _named, ...before } = manifest;
    expect(asUpdateManifest(before)?.hosts).toEqual(['electron']);
  });

  it('is asked for at one fixed address per channel, and its build by tag and commit', () => {
    expect(UPDATE_CHANNELS.map(manifestUrl)).toEqual([
      'https://github.com/rayzorben/mudengine/releases/latest/download/update.json',
      'https://github.com/rayzorben/mudengine/releases/download/commit/update.json'
    ]);
    expect(buildUrl(manifest)).toBe(
      `https://github.com/rayzorben/mudengine/releases/download/commit/mudengine-build-${A}.tar.gz`
    );
  });
});

describe('what changed', () => {
  const notes = [A, B, C].map((commit) => ({ commit, title: commit, paragraphs: [], kind: null }));

  it('is the notes above the commit that is running', () => {
    expect(notesSince(notes, B.slice(0, 8)).map((note) => note.commit)).toEqual([A]);
    expect(notesSince(notes, A.slice(0, 8))).toEqual([]);
  });

  it('is every note where the running commit is not listed or not known', () => {
    expect(notesSince(notes, 'd'.repeat(8))).toHaveLength(3);
    expect(notesSince(notes, null)).toHaveLength(3);
    expect(sameCommit(null, A)).toBe(false);
    expect(sameCommit('', A)).toBe(false);
  });

  it("reads a commit's New and Fixed lines and leaves the rest of its body out", () => {
    const notes = notesOfCommit(
      A,
      'Ask for the keys a quest hunt wants',
      [
        'The plan read a hunt only',
        'with what the pack held.',
        '',
        'New: A quest hunt lists each key it wants,',
        'and where to get it.',
        'Fixed: A hunt no longer starts without its key.',
        'Co-Authored-By: Claude <noreply@anthropic.com>',
        'and this line follows a trailer, so it is nobody’s.',
        ''
      ].join('\n')
    );
    expect(notes).toEqual([
      {
        commit: A,
        title: 'A quest hunt lists each key it wants, and where to get it.',
        paragraphs: [],
        kind: 'new'
      },
      {
        commit: A,
        title: 'A hunt no longer starts without its key.',
        paragraphs: [],
        kind: 'fixed'
      }
    ]);
  });

  it('lists a commit with no such line by its subject', () => {
    const body = 'The plan read a hunt only\nwith what the pack held.\n\nRefs: 12\n';
    expect(notesOfCommit(A, ' Ask for the keys a quest hunt wants ', body)).toEqual([
      { commit: A, title: 'Ask for the keys a quest hunt wants', paragraphs: [], kind: 'changed' }
    ]);
    expect(notesOfCommit(A, 'mudengine', '')).toHaveLength(1);
  });

  it('reads a note kind it has no name for as none, and keeps the note', () => {
    const later = { ...manifest, notes: [{ ...manifest.notes[0], kind: 'removed' }] };
    expect(asUpdateManifest(JSON.parse(JSON.stringify(later)))?.notes).toEqual(manifest.notes);
    const named = { ...manifest, notes: [{ ...manifest.notes[0], kind: 'fixed' }] };
    expect(asUpdateManifest(JSON.parse(JSON.stringify(named)))?.notes[0]?.kind).toBe('fixed');
  });

  it("reads a release's notes file as titled paragraphs", () => {
    const text =
      'Opening line\nwrapped.\n\n## Quests\n\nOne.\n\nTwo.\n\n## Empty\n\n## Map\n\nThree.\n';
    expect(notesOfText(text, 'mudengine 0.13.0')).toEqual([
      {
        commit: null,
        title: 'mudengine 0.13.0',
        paragraphs: ['Opening line wrapped.'],
        kind: null
      },
      { commit: null, title: 'Quests', paragraphs: ['One.', 'Two.'], kind: null },
      { commit: null, title: 'Map', paragraphs: ['Three.'], kind: null }
    ]);
    expect(notesOfText('\n\n', 'x')).toEqual([]);
  });
});

describe("a build's pictures", () => {
  it('are named only under the two picture folders', () => {
    expect(isPicturePath('room-art/000544d49261bfd3.webp')).toBe(true);
    expect(isPicturePath('item-art/portraits/dwarf-witchunter.webp')).toBe(true);
    for (const path of [
      'assets/index.js',
      'room-art/../index.html',
      'room-art/',
      '/room-art/a.webp'
    ]) {
      expect(isPicturePath(path), path).toBe(false);
    }
    expect(asPictures({ 'room-art/a.webp': 'f'.repeat(64) })).not.toBeNull();
    expect(asPictures({ 'index.html': 'f'.repeat(64) })).toBeNull();
    expect(asPictures({ 'room-art/a.webp': 'nope' })).toBeNull();
    expect(pictureFileName('item-art/portraits/a.webp', 'f'.repeat(64))).toBe(
      `${'f'.repeat(64)}.webp`
    );
  });
});

describe('the installed program a build runs on', () => {
  it('is restated whenever Electron goes up a major version', () => {
    const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8')) as {
      devDependencies: Record<string, string>;
    };
    const major = Number.parseInt(pkg.devDependencies['electron']!.replace(/^\D+/, ''), 10);
    /*
     * A build is JavaScript run by the Electron that was installed. When this
     * fails, raise `SHELL` and set `SHELL_ELECTRON_MAJOR` to the new major, so
     * a client on the older Electron is told to install rather than handed a
     * build written against the newer one.
     */
    expect(major).toBe(SHELL_ELECTRON_MAJOR);
    expect(SHELL).toBeGreaterThanOrEqual(1);
  });
});

describe('updates: in the options file', () => {
  it('follows the release channel and waits to be chosen unless told otherwise', () => {
    expect(normalizeUpdates(undefined)).toEqual(DEFAULT_UPDATES);
    expect(DEFAULT_UPDATES).toEqual({ channel: 'release', always: false });
    expect(normalizeUpdates({ channel: 'commit', always: true })).toEqual({
      channel: 'commit',
      always: true
    });
    expect(normalizeUpdates({ channel: 'nightly', always: 'yes' })).toEqual(DEFAULT_UPDATES);
  });
});

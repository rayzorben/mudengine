import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseDocument } from 'yaml';

import { DEFAULT_INTERNAL } from '../../../shared/internal';
import { PROFILE_FILE } from '../../app/home';
import { setTuning } from '../../app/tuning';
import { ProfileStore } from '../ProfileStore';
import { parseOwnedAt } from '../YamlFile';

// The real parser, counted: a text kept is one it is not handed again.
vi.mock('yaml', async (original) => {
  const real = await original<typeof import('yaml')>();
  return { ...real, parseDocument: vi.fn(real.parseDocument) };
});

const parses = (): number => vi.mocked(parseDocument).mock.calls.length;
/** Every text the parser was handed since `from` calls. */
const parsedSince = (from: number): string[] =>
  vi
    .mocked(parseDocument)
    .mock.calls.slice(from)
    .map(([text]) => text);

afterEach(() => setTuning(DEFAULT_INTERNAL.tuning));

describe('parseOwnedAt', () => {
  it('parses a file’s text once however often its value is read', () => {
    const text = 'name: Thorn\nautomation:\n  enabled: true\n';
    const before = parses();
    expect(parseOwnedAt('/once/thorn.yaml', text)).toEqual({
      name: 'Thorn',
      automation: { enabled: true }
    });
    expect(parseOwnedAt('/once/thorn.yaml', text)).toEqual({
      name: 'Thorn',
      automation: { enabled: true }
    });
    expect(parses() - before).toBe(1);
    // Another file with the same text is its own parse.
    expect(parseOwnedAt('/once/mara.yaml', text)).toMatchObject({ name: 'Thorn' });
    expect(parses() - before).toBe(2);
  });

  it('hands each reader a value of its own, the first included', () => {
    const text = 'rows:\n  - 1\n  - 2\nsafety:\n  retreat: 40\n';
    const first = parseOwnedAt('/own/thorn.yaml', text) as {
      rows: number[];
      safety: { retreat: number };
    };
    first.rows.push(3);
    first.safety.retreat = 0;
    expect(parseOwnedAt('/own/thorn.yaml', text)).toEqual({
      rows: [1, 2],
      safety: { retreat: 40 }
    });
  });

  /* Kept by text, every save of the options file left its last text and value behind, 400 KB a save. */
  it('keeps one text for a file, so the text before a save is parsed again if it comes back', () => {
    const was = 'accent: cyan\n';
    const now = 'accent: violet\n';
    const before = parses();
    parseOwnedAt('/one/thorn.yaml', was);
    expect(parseOwnedAt('/one/thorn.yaml', now)).toEqual({ accent: 'violet' });
    // Positive control: the new text is kept.
    parseOwnedAt('/one/thorn.yaml', now);
    expect(parses() - before).toBe(2);
    expect(parseOwnedAt('/one/thorn.yaml', was)).toEqual({ accent: 'cyan' });
    expect(parses() - before).toBe(3);
  });

  it('refuses a text with a fault each time, and keeps nothing of the text before it', () => {
    const good = 'password: kept\n';
    // A tag nobody defined is a warning, which is refused as an error is.
    const bad = 'password: !hunter2\n';
    parseOwnedAt('/fault/thorn.yaml', good);
    const before = parses();
    expect(() => parseOwnedAt('/fault/thorn.yaml', bad)).toThrow();
    expect(() => parseOwnedAt('/fault/thorn.yaml', bad)).toThrow();
    expect(parses() - before).toBe(2);
    // The good text is read again, having been dropped at the fault.
    expect(parseOwnedAt('/fault/thorn.yaml', good)).toEqual({ password: 'kept' });
    expect(parses() - before).toBe(3);
  });

  it('answers an empty file as it did, null', () => {
    expect(parseOwnedAt('/empty/thorn.yaml', '')).toBeNull();
    expect(parseOwnedAt('/empty/thorn.yaml', '')).toBeNull();
  });

  it('drops every file at the count in force when it is asked, and answers the same after', () => {
    setTuning({
      ...DEFAULT_INTERNAL.tuning,
      files: { ...DEFAULT_INTERNAL.tuning.files, parsedKept: 1 }
    });
    const before = parses();
    parseOwnedAt('/count/a.yaml', 'a: 1\n');
    // The second file reaches the count, so the first is parsed again.
    parseOwnedAt('/count/b.yaml', 'b: 2\n');
    expect(parseOwnedAt('/count/a.yaml', 'a: 1\n')).toEqual({ a: 1 });
    expect(parses() - before).toBe(3);
  });
});

/*
 * A save of one character held main about 300 ms on the hosted client, and
 * the settings screen's read after it as long again (2026-12-15): each parsed
 * all nine characters' files, eight of them unchanged.
 */
describe('a save of one character', () => {
  let dir: string;
  let store: ProfileStore | null = null;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mudengine-parsed-'));
  });

  afterEach(() => {
    store?.dispose();
    store = null;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('parses that character’s file and no other', () => {
    const base = { servers: [{ name: 'local', host: 'gmud-tgs', port: 2427, encoding: 'cp437' }] };
    for (const id of ['mara', 'thorn', 'yang']) {
      fs.mkdirSync(path.join(dir, id), { recursive: true });
      fs.writeFileSync(path.join(dir, id, PROFILE_FILE), `name: ${id}\nserver: local\n`);
    }
    store = new ProfileStore({ directory: dir, base: () => base });
    expect(store.profiles.map((profile) => profile.id)).toEqual(['mara', 'thorn', 'yang']);

    const before = parses();
    const result = store.files.edit(path.join(dir, 'thorn', PROFILE_FILE), {
      mutate: (document) => document.setIn(['name'], 'Thorn, saved')
    });
    expect(result.ok).toBe(true);
    // Positive control: the edit was applied, every character resolved again, and Thorn's text was parsed.
    expect(store.profiles.find((profile) => profile.id === 'thorn')?.name).toBe('Thorn, saved');
    expect(store.profiles).toHaveLength(3);
    const texts = parsedSince(before);
    expect(texts.some((text) => text.includes('Thorn, saved'))).toBe(true);
    expect(texts.filter((text) => /name: (mara|yang)\n/.test(text))).toEqual([]);
  });
});

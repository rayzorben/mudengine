/**
 * The dictionary and its readers are a closed union, and the halves move
 * together — the same claim `ipc-wiring.test.ts` makes for channels and
 * `guard-fields.test.ts` makes for guard fields, made here for words.
 *
 * Two failures this exists to catch, both of which type-check clean:
 * a `t('…')` call naming a key `locales/ui.en.yaml` does not have (the screen
 * would show the raw key), and a key in the YAML that nothing reads (copy
 * that looks maintained and is dead). Both directions are walked from the
 * sources themselves, so neither list can drift from the code it describes.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { asUiDict, flattenDict, type UiDict } from '../i18n';
import { makeShortener } from '../shortCopy';
import { sourceFiles } from './sources';

const ROOT = fileURLToPath(new URL('../../..', import.meta.url));

/**
 * A `t(<not a plain literal>)` call is allowed only where a row here claims
 * it, with the prefix it draws from — the keys under that prefix then count
 * as read. An exemption is a claim with a date on it; when the call site
 * goes, the row goes.
 */
const DYNAMIC_CALLS: readonly { file: string; prefix: string | null; reason: string }[] = [
  {
    file: 'src/shared/rewrites.ts',
    prefix: 'rewrites.labels',
    reason:
      'A column is named after the figure that fills it (2026-09-10, todo 99): the figures are ' +
      'the closed catalogue in ENTITY_SPECS, and rewrites.test.ts asserts every one has a label.'
  },
  {
    file: 'src/shared/rewrites.ts',
    prefix: 'rewrites.coins',
    reason:
      'One name per denomination, keyed by DENOMINATIONS (2026-09-10, todo 99); ' +
      'rewrites.test.ts asserts all five are named.'
  },
  {
    file: 'src/renderer/src/components/RewriteEditor.tsx',
    prefix: 'rewrites.rows',
    reason:
      "The heading over each list's own figures is the list's own name (2026-09-14, todo 14): " +
      'the lists are the closed catalogue in ENTITY_SPECS, and rewrites.test.ts asserts every ' +
      'one is named and has a singular to address its rows by.'
  },
  {
    file: 'src/main/app/copyMatch.ts',
    prefix: null,
    reason:
      'The copy a test or harness names by key, rendered to match it (2026-09-25): the keys ' +
      "are its callers', none of which ships, so it claims none as read; it throws on a key " +
      'the dictionary lacks, which is the check this guard would otherwise make.'
  },
  {
    file: 'src/main/app/i18n.ts',
    prefix: null,
    reason:
      '`isSaidBy` reads the template of a key its caller names, to recognise a sentence main ' +
      "said (2026-09-25): the keys are its callers', each also rendered by a literal t() " +
      'where the sentence is said, so it claims none; a missing key recognises nothing.'
  },
  {
    file: 'src/renderer/src/components/RewriteEditor.tsx',
    prefix: 'rewrites.fields',
    reason:
      "The designer's sidebar describes each figure by its own name (2026-09-10, todo 99, the " +
      'list): the figures are the closed catalogue in ENTITY_SPECS, and rewrites.test.ts ' +
      'asserts every one is described.'
  }
];

/** Light comment stripping, so a key quoted in a doc comment is not "usage". */
function stripComments(code: string): string {
  return code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/[^\n]*/g, '$1');
}

interface Usage {
  literal: Map<string, string[]>; // key -> files using it
  dynamic: { file: string; at: string }[];
}

function scanUsage(): Usage {
  const literal = new Map<string, string[]>();
  const dynamic: Usage['dynamic'] = [];
  for (const path of sourceFiles(join(ROOT, 'src'))) {
    const raw = readFileSync(path, 'utf8');
    if (!/from\s+'[^']*\/i18n'/.test(raw)) continue;
    const code = stripComments(raw);
    const file = path.slice(ROOT.length).replaceAll('\\', '/');
    for (const match of code.matchAll(/\bt\(/g)) {
      const rest = code.slice((match.index ?? 0) + match[0].length);
      const literalCall = /^\s*'([^'\n]*)'\s*[,)]/.exec(rest);
      if (literalCall !== null) {
        const key = literalCall[1] ?? '';
        literal.set(key, [...(literal.get(key) ?? []), file]);
      } else {
        dynamic.push({ file, at: rest.slice(0, 40).replace(/\s+/g, ' ') });
      }
    }
  }
  return { literal, dynamic };
}

function dictionary(): UiDict {
  const raw = readFileSync(join(ROOT, 'locales', 'ui.en.yaml'), 'utf8');
  const dict = asUiDict(parse(raw));
  expect(dict, 'locales/ui.en.yaml must parse to a dictionary of strings').not.toBeNull();
  return dict ?? {};
}

/*
 * The dictionary parses at all — checked before anything reads it.
 *
 * `dictionary()` below runs at describe-time, so a YAML fault takes the
 * whole file down with the parser's own message and no hint about the cause.
 * The cause is nearly always the same one: a value written unquoted over
 * several lines that contains a colon, which YAML reads as a nested key. Four
 * strings hit it while todos 18-21 were being written.
 */
describe('the UI dictionary', () => {
  it('parses, and a value carrying a colon is quoted', () => {
    const raw = readFileSync(join(ROOT, 'locales', 'ui.en.yaml'), 'utf8');
    expect(
      () => parse(raw),
      'locales/ui.en.yaml did not parse. A multi-line value containing a colon must be quoted: ' +
        'YAML reads `Off by default: a character` as a nested key.'
    ).not.toThrow();
  });
});

describe('the UI dictionary and its readers agree', () => {
  const flat = flattenDict(dictionary());
  /** The short versions of whole messages, read by `shortCopy.ts` and held to their own rule below. */
  const isShort = (key: string): boolean => key.startsWith('shorts.');
  const keys = new Set([...flat.keys()].filter((key) => !isShort(key)));
  const usage = scanUsage();

  /* Found from the message's own words, with its figures: nothing left over, nothing another message answers to. */
  it('every short version is found from the whole message it is filed under', () => {
    const shortOf = makeShortener(dictionary());
    const wrong = [...flat.keys()].filter(isShort).filter((path) => {
      const key = path.split('.').slice(2).join('.');
      const whole = flat.get(key)?.trim();
      if (whole === undefined) return true;
      const said = shortOf(whole.replace(/\{(\w+)\}/g, '<$1>'));
      const text = (flat.get(path) ?? '').replace(/\{(\w+)\}/g, '<$1>');
      return said.text !== text || said.look !== path.split('.')[1];
    });
    expect(wrong, 'shorts in locales/ui.en.yaml that no message finds').toEqual([]);
  });

  it('every key the code asks for is in the dictionary', () => {
    const missing = [...usage.literal.entries()]
      .filter(([key]) => !keys.has(key))
      .map(([key, files]) => `${key} (${files.join(', ')})`);
    expect(missing, 'keys used in code but absent from locales/ui.en.yaml').toEqual([]);
  });

  it('every key in the dictionary is read by something', () => {
    const dead = [...keys].filter(
      (key) =>
        !usage.literal.has(key) &&
        !DYNAMIC_CALLS.some((d) => d.prefix !== null && key.startsWith(`${d.prefix}.`))
    );
    expect(dead, 'keys in locales/ui.en.yaml that nothing reads').toEqual([]);
  });

  it('a dynamic t() call appears only where a DYNAMIC_CALLS row claims it', () => {
    const unclaimed = usage.dynamic
      .filter((d) => !DYNAMIC_CALLS.some((row) => d.file.includes(row.file)))
      .map((d) => `${d.file}: t(${d.at}…`);
    expect(unclaimed, 'dynamic t() calls with no DYNAMIC_CALLS exemption').toEqual([]);
  });

  it('every exemption still names a real call site', () => {
    const stale = DYNAMIC_CALLS.filter(
      (row) => !usage.dynamic.some((d) => d.file.includes(row.file))
    ).map((row) => row.file);
    expect(stale, 'DYNAMIC_CALLS rows whose call site is gone').toEqual([]);
  });
});

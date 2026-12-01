import fs from 'node:fs';
import { builtinModules } from 'node:module';
import { describe, expect, it } from 'vitest';

import { importsOf } from '../../../shared/__tests__/imports';
import { repoPath, sourceFiles } from '../../../shared/__tests__/sources';

/**
 * A downloaded build runs from the home, where no `node_modules` is beside
 * it. So main and the preload may import by name only what the installed
 * program always has, Node and Electron, and every package they use is
 * bundled into the build (`BUNDLED`, `electron.vite.config.ts`). The
 * renderer is bundled whole by Vite and is not read here.
 */
describe('a build that runs from the home', () => {
  const config = fs.readFileSync('electron.vite.config.ts', 'utf8');
  const bundled = new Set(
    [.../const BUNDLED = \[([^\]]*)\]/.exec(config)![1]!.matchAll(/'([^']+)'/g)].map(
      (match) => match[1]!
    )
  );
  const builtin = new Set(builtinModules);
  const always = (spec: string): boolean =>
    spec === 'electron' || spec.startsWith('node:') || builtin.has(spec);
  const packageOf = (spec: string): string =>
    spec.startsWith('@') ? spec.split('/').slice(0, 2).join('/') : spec.split('/')[0]!;

  const named = ['src/main', 'src/shared']
    .flatMap(sourceFiles)
    .map(repoPath)
    .flatMap((file) => importsOf(file))
    .filter((each) => !each.typeOnly && !each.target.startsWith('src/'))
    .filter((each) => !/\.(yaml|json)$/.test(each.target) && !each.target.startsWith('.'));

  it('finds the packages main imports, so the next check reads something', () => {
    expect(named.some((each) => each.target === 'iconv-lite')).toBe(true);
    expect(bundled.has('yaml')).toBe(true);
  });

  it('bundles every package main imports by name', () => {
    const loose = named
      .filter((each) => !always(each.target) && !bundled.has(packageOf(each.target)))
      .map((each) => `${each.from} imports ${each.target}`);
    expect(loose, 'add the package to BUNDLED in electron.vite.config.ts').toEqual([]);
  });

  it('imports nothing but Electron from the preload', () => {
    const loose = sourceFiles('src/preload')
      .map(repoPath)
      .flatMap((file) => importsOf(file))
      .filter((each) => !each.typeOnly && !each.target.startsWith('src/'))
      .filter((each) => !always(each.target))
      .map((each) => `${each.from} imports ${each.target}`);
    expect(loose).toEqual([]);
  });
});

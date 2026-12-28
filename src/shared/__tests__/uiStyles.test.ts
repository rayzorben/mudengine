import fs from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { DEFAULT_CONFIG, normalizeConfig } from '../config';
import { DEFAULT_UI_STYLE, UI_STYLES } from '../uiStyles';

const LOOKS = path.resolve('src/renderer/src/styles/looks');
const sheets = fs.readdirSync(LOOKS).filter((file) => file.endsWith('.css'));
const read = (file: string): string =>
  fs.readFileSync(path.join(LOOKS, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

/** The selectors of a sheet's outermost rules, those inside an `@media` included. */
function outerSelectors(css: string): string[] {
  const found: string[] = [];
  const open: string[] = [];
  let text = '';
  for (const char of css) {
    if (char === '{') {
      const selector = text.trim();
      if (open.every((outer) => outer.startsWith('@media'))) found.push(selector);
      open.push(selector);
      text = '';
    } else if (char === '}') {
      open.pop();
      text = '';
    } else if (char === ';') text = '';
    else text += char;
  }
  return found.filter((selector) => !selector.startsWith('@'));
}

describe('the styles the window can wear', () => {
  it('keeps the client’s own look unless one is chosen, and for a word it does not know', () => {
    expect(DEFAULT_CONFIG.ui.style).toBe('glass');
    expect(normalizeConfig({ ui: { style: 'neon' } }).ui.style).toBe('glass');
    expect(normalizeConfig({ ui: { style: '16-bit' } }).ui.style).toBe('16-bit');
  });

  it('gives every style but the default a stylesheet that is loaded', () => {
    const index = read('index.css');
    for (const style of UI_STYLES.filter((each) => each !== DEFAULT_UI_STYLE)) {
      expect(sheets).toContain(`${style}.css`);
      expect(index).toContain(`./${style}.css`);
    }
  });

  // The default sets no `data-style`, so a rule scoped to the attribute cannot reach it.
  it('scopes every rule to a chosen style, so none reaches the default look', () => {
    const selectors = sheets.flatMap((file) => outerSelectors(read(file)));
    expect(selectors.length).toBeGreaterThan(20);
    expect(
      selectors.filter(
        (selector) => !/^html[^ ]*\[\s*data-style/.test(selector.replace(/\s+/g, ''))
      )
    ).toEqual([]);
  });

  // A token that reads one the style sets from it is a loop, and the browser draws its default serif.
  it('draws Text Mode in the console’s font, through no token the style sets', () => {
    const face = /--face-text-mode:([^;]+);/.exec(
      fs.readFileSync(path.join(LOOKS, '../tokens.css'), 'utf8')
    )?.[1];
    expect(face?.match(/var\(--[\w-]+/g)).toEqual(['var(--font-terminal']);
    expect(read('text-mode.css')).not.toContain('--font-terminal:');
  });

  it('states no literal color outside tokens.css', () => {
    for (const file of sheets) {
      expect(read(file).match(/#[0-9a-f]{3,8}\b|\brgba?\(/gi) ?? [], file).toEqual([]);
    }
  });
});

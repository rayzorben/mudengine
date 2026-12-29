/**
 * A map mark's animation ends, or is drawn in steps, for the reason at
 * `.map-corpse-pulse` in `index.css`.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const css = readFileSync(join(process.cwd(), 'src/renderer/src/styles/index.css'), 'utf8');

/** The `animation` a rule gives the mark `selector` names, wherever it is first set. */
const animationOf = (selector: string): string => {
  const at = css.indexOf(`${selector} {\n  animation:`);
  if (at === -1) throw new Error(`${selector} sets no animation`);
  return css.slice(css.indexOf('animation:', at), css.indexOf(';', at));
};

describe('the motion of the marks on the map', () => {
  it.each(['.map-sonar', ".map-away[data-kind='teleport'] .map-away-glyph", '.map-boss-beat'])(
    '%s comes to rest',
    (selector) => {
      expect(animationOf(selector)).not.toContain('infinite');
    }
  );

  it('pulses the gravestone for as long as it stands, in steps', () => {
    expect(animationOf('.map-corpse-pulse')).toMatch(/steps\(.*infinite/);
  });
});

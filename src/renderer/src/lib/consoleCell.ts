/**
 * Has xterm measure its cell again. It measures when the font options change
 * and after a resize, and has no call for it; a face that loads after the
 * first measure leaves the fallback's cell in place until one of those. So the
 * family is set away and back, which measures twice and ends on the face now
 * loaded, and the glyphs already drawn from the fallback are dropped. See
 * `mudengine-ui` › *The grid is refitted when its cell moves*.
 */
import type { Terminal } from '@xterm/xterm';

/**
 * Two families, so one of them is never the console's: the option only acts
 * on a change.
 */
const OTHER_FAMILY = 'monospace';
const OTHER_FAMILY_FOR_THAT_ONE = 'serif';

export function remeasureCell(term: Pick<Terminal, 'options' | 'clearTextureAtlas'>): void {
  const family = term.options.fontFamily;
  if (family === undefined) return;
  term.options.fontFamily = family === OTHER_FAMILY ? OTHER_FAMILY_FOR_THAT_ONE : OTHER_FAMILY;
  term.options.fontFamily = family;
  term.clearTextureAtlas();
}

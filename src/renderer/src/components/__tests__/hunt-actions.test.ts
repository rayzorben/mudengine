import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * What can be done with the selected spot, drawn at every height.
 *
 * *Walk there*, *Loop it* and *Create loop* once sat at the bottom of an
 * opened spot's detail, which is as long as the lair's room list, and a short
 * card clipped them away (todo 01, 2026-09-14, reported as *"i want these
 * buttons to always show on a resize"*). The spot's detail is now a slide-out
 * (`HuntSpotPanel`), and the rule is the same there: a panel dragged short
 * still shows its buttons.
 *
 * Two halves hold it and they are in two files, which is the shape
 * `pressed-chips.test.ts` guards: the **row is a sibling of the scrolling
 * detail** and never inside it, and the **stylesheet makes it shrink for
 * nothing**. Either half alone puts the buttons back under the clip, so both
 * are read out of the sources.
 */
const root = path.resolve(__dirname, '..', '..', '..', '..', '..');
const read = (file: string): string => fs.readFileSync(path.join(root, file), 'utf8');

describe("the selected spot's buttons", () => {
  const panel = read('src/renderer/src/components/HuntSpotPanel.tsx');
  const actions = read('src/renderer/src/components/HuntSpotActions.tsx');
  const detail = read('src/renderer/src/components/HuntSpotDetail.tsx');

  /*
   * The positive control for the assertions below: the row exists, under the
   * class the stylesheet's rule is for, and the panel draws it. A renamed
   * class would otherwise leave every check here passing on nothing.
   */
  it('is a row of its own, drawn by the panel after the detail', () => {
    expect(actions).toContain('<div className="loop-controls hunt-actions">');
    const scroller = panel.indexOf('<div className="popover-body scroller hunt-detail">');
    const row = panel.indexOf('<HuntSpotActions');
    expect(scroller).toBeGreaterThan(-1);
    expect(row).toBeGreaterThan(scroller);
    // The scroller closes before the row is drawn, so the row is its sibling.
    expect(panel.slice(scroller, row)).toContain('</div>');
  });

  it('is never inside the detail, which would scroll it away', () => {
    expect(detail).toContain('function HuntSpotDetail(');
    expect(detail).not.toContain('hunt-actions');
    expect(detail).not.toContain('HuntSpotActions');
  });

  it('shrinks for nothing, whatever height the panel is at', () => {
    const css = read('src/renderer/src/styles/index.css');
    const rule = css.slice(css.indexOf('.hunt-actions {'));
    expect(rule.slice(0, rule.indexOf('}'))).toContain('flex: 0 0 auto');
  });
});

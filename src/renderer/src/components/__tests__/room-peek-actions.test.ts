import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * The room quick view's Walk, Run and Plan route, drawn at every height.
 *
 * They sat at the tail of the panel's scrolling body, so a room with many ways
 * out (Great Pyramid: five exits, four with an obstacle chip) pushed them past
 * the panel's clip (Ray, 2026-12-19). The same two halves as
 * `hunt-actions.test.ts`: the row is a sibling of `.popover-body`, and the
 * stylesheet makes it shrink for nothing.
 */
const root = path.resolve(__dirname, '..', '..', '..', '..', '..');
const read = (file: string): string => fs.readFileSync(path.join(root, file), 'utf8');

describe("the room quick view's buttons", () => {
  const view = read('src/renderer/src/components/RoomQuickView.tsx');

  /*
   * The positive control: the body and the row both exist under the classes
   * the checks read, so a rename cannot leave them passing on nothing.
   */
  it('is a row of its own, drawn after the scrolling body closes', () => {
    const body = view.indexOf('<div className="popover-body">');
    const row = view.indexOf('<div className="peek-actions">');
    expect(body).toBeGreaterThan(-1);
    expect(row).toBeGreaterThan(body);
    // The body's facts end and the body closes before the row opens, with
    // nothing but a comment between the close and the row's condition.
    const between = view.slice(body, row);
    expect(between).toContain('<RoomFacts');
    expect(between.slice(between.indexOf('<RoomFacts'))).toMatch(
      /<\/div>\s*(\{\/\*[\s\S]*?\*\/\}\s*)?\{asked\.act !== null && \(\s*$/
    );
  });

  it('shrinks for nothing, whatever height the panel is at', () => {
    const css = read('src/renderer/src/styles/index.css');
    const rule = css.slice(css.indexOf('.room-peek .peek-actions {'));
    expect(rule.slice(0, rule.indexOf('}'))).toContain('flex: 0 0 auto');
  });
});

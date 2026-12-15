import { describe, expect, it } from 'vitest';

import type { SessionId } from '@shared/ipc';
import { shownBy } from '../showing';

/** What main was told, in order. */
function told(): { showing(session: SessionId, on: boolean): void; said: string[] } {
  const said: string[] = [];
  return { said, showing: (session, on) => said.push(`${session} ${on ? 'on' : 'off'}`) };
}

describe('the characters a window has on screen', () => {
  it('says only the character that came or went as a view’s list moves', () => {
    const api = told();
    const panes = shownBy(api);
    panes.show(['thorn-panes']);
    panes.show(['thorn-panes', 'mara-panes']);
    // Thorn stayed on screen through the split: nothing was said of it again.
    expect(api.said).toEqual(['thorn-panes on', 'mara-panes on']);
    panes.show(['mara-panes']);
    expect(api.said).toEqual(['thorn-panes on', 'mara-panes on', 'thorn-panes off']);
    panes.show([]);
    expect(api.said.at(-1)).toBe('mara-panes off');
  });

  it('keeps a character on screen while any view shows it', () => {
    const api = told();
    const panes = shownBy(api);
    const pinned = shownBy(api);
    panes.show(['thorn-both']);
    pinned.show(['thorn-both']);
    panes.show([]);
    // Positive control: the pane's going was counted, and the pinned card still shows thorn.
    expect(api.said).toEqual(['thorn-both on']);
    pinned.show([]);
    expect(api.said).toEqual(['thorn-both on', 'thorn-both off']);
  });

  it('says a list given twice once', () => {
    const api = told();
    const panes = shownBy(api);
    panes.show(['thorn-twice']);
    panes.show(['thorn-twice']);
    expect(api.said).toEqual(['thorn-twice on']);
    panes.show([]);
    panes.show([]);
    expect(api.said).toEqual(['thorn-twice on', 'thorn-twice off']);
  });
});

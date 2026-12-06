import { createElement } from 'react';
import { afterEach, describe, expect, it } from 'vitest';

import ClosedCharacters from '../ClosedCharacters';
import { mount } from '../../hooks/__tests__/mount';
import type { ProfileSummary, SessionId } from '@shared/ipc';

/*
 * 2026-12-06: a new player closed their one tab and nothing on screen named a
 * character. With no tab open the rail lists each one as a button that opens it.
 */
const probe = mount();
afterEach(() => probe.unmount());

const profile = (id: string, loaded: boolean): ProfileSummary =>
  ({ id, name: id.toUpperCase(), accent: 'teal', loaded }) as ProfileSummary;

function draw(profiles: ProfileSummary[]): SessionId[] {
  const opened: SessionId[] = [];
  probe.render(
    createElement(ClosedCharacters, {
      profiles,
      onOpen: (id: SessionId) => {
        opened.push(id);
        return Promise.resolve();
      }
    })
  );
  return opened;
}

const buttons = () => probe.root().findAll((node) => node.props['data-closed'] !== undefined);

describe('the characters with no tab, on a rail with no tab open', () => {
  it('lists each one whose tab is closed, by name', () => {
    draw([profile('thorn', false), profile('briar', false)]);
    expect(buttons().map((node) => node.props['data-closed'])).toEqual(['thorn', 'briar']);
  });

  it('opens the one pressed', () => {
    const opened = draw([profile('thorn', false), profile('briar', false)]);
    (buttons()[1]!.props['onClick'] as () => void)();
    expect(opened).toEqual(['briar']);
  });

  it('draws nothing with no character on disk', () => {
    draw([]);
    expect(buttons()).toEqual([]);
  });
});

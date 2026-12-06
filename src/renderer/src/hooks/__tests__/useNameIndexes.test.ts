import { createElement } from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it } from 'vitest';

import type { SessionId } from '@shared/ipc';
import type { WorldNames } from '@shared/world';

import type { NameIndex } from '../../lib/names';
import type { OnRealm } from '../../lib/realmNames';
import { useNameIndexes } from '../useNameIndexes';
import { EMPTY_VIEW, type SessionView } from '../useSessionViews';
import { mount } from './mount';

/*
 * A new window asked for `world:names` 35 times for seven characters, about
 * 122 KB an answer (`logs/web.log`, 2026-12-06): the effect asked again, on
 * every roster push and every answer, for each character not answered yet.
 */

const NAMES: WorldNames = {
  items: ['rusty key'],
  mobs: ['giant rat'],
  spells: [],
  races: [],
  classes: [],
  rooms: ['Silver Street']
};

/** A bridge whose answers the test gives, in whatever order it likes. */
function asked(): {
  api: { names(session: SessionId): Promise<WorldNames> };
  sessions: SessionId[];
  answer(at: number, names?: WorldNames): Promise<void>;
  refuse(at: number): Promise<void>;
} {
  const sessions: SessionId[] = [];
  const settle: Array<{ give(names: WorldNames): void; fail(error: Error): void }> = [];
  return {
    api: {
      names: (session) => {
        sessions.push(session);
        return new Promise<WorldNames>((give, fail) => settle.push({ give, fail }));
      }
    },
    sessions,
    answer: (at, names = { ...NAMES }) => act(async () => settle[at]!.give(names)),
    refuse: (at) => act(async () => settle[at]!.fail(new Error('the link dropped')))
  };
}

const roster = (ids: readonly string[], server: (id: string) => string): OnRealm[] =>
  ids.map((id) => ({ id, server: server(id), remote: null }));

const viewsOf = (
  ids: readonly string[],
  attached: readonly string[]
): Record<SessionId, SessionView> =>
  Object.fromEntries(ids.map((id) => [id, { ...EMPTY_VIEW, attached: attached.includes(id) }]));

let indexes: Record<SessionId, NameIndex> = {};
interface ProbeProps {
  api: { names(session: SessionId): Promise<WorldNames> };
  sessions: OnRealm[];
  views: Record<SessionId, SessionView>;
}
function Probe({ api, sessions, views }: ProbeProps): null {
  indexes = useNameIndexes(api, sessions, views);
  return null;
}

const probe = mount();
afterEach(() => {
  probe.unmount();
  indexes = {};
});

const SEVEN = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];

describe('useNameIndexes', () => {
  it('asks once for seven characters on one realm, however the roster and the views move', async () => {
    const bridge = asked();
    const render = (attached: readonly string[]): void =>
      probe.render(
        createElement(Probe, {
          api: bridge.api,
          // A new roster and new views every time, as each push is.
          sessions: roster(SEVEN, () => 'Realm'),
          views: viewsOf(SEVEN, attached)
        })
      );
    render([]);
    // Nothing has attached, so nothing is asked ahead of the shown console's attach.
    expect(bridge.sessions).toEqual([]);
    render(['g']);
    expect(bridge.sessions).toEqual(['g']);
    for (let at = 0; at < SEVEN.length; at += 1) render(SEVEN.slice(0, at + 1));
    render(SEVEN);
    expect(bridge.sessions).toEqual(['g']);
    await bridge.answer(0);
    render(SEVEN);
    expect(bridge.sessions).toEqual(['g']);
    // Every character on the realm has an index of its own, on the one list.
    expect(Object.keys(indexes).sort()).toEqual(SEVEN);
    expect(new Set(Object.values(indexes)).size).toBe(SEVEN.length);
    expect(indexes['a']!.find('a giant rat')).toHaveLength(1);
  });

  it('asks at most once per character on seven realms, however the answers interleave', async () => {
    const bridge = asked();
    const render = (): void =>
      probe.render(
        createElement(Probe, {
          api: bridge.api,
          sessions: roster(SEVEN, (id) => `Realm ${id}`),
          views: viewsOf(SEVEN, SEVEN)
        })
      );
    render();
    expect(bridge.sessions).toEqual(SEVEN);
    // Answered out of order, the roster pushed again between each.
    for (const at of [3, 0, 6, 1, 5, 2, 4]) {
      await bridge.answer(at);
      render();
    }
    expect(bridge.sessions).toEqual(SEVEN);
    expect(Object.keys(indexes).sort()).toEqual(SEVEN);
  });

  it('keeps each index, and the record of them, while nothing they are built on changes', async () => {
    const bridge = asked();
    const render = (): void =>
      probe.render(
        createElement(Probe, {
          api: bridge.api,
          sessions: roster(['a', 'b'], () => 'Realm'),
          views: viewsOf(['a', 'b'], ['a', 'b'])
        })
      );
    render();
    await bridge.answer(0);
    const first = indexes;
    expect(Object.keys(first)).toEqual(['a', 'b']);
    render();
    expect(indexes).toBe(first);
  });

  it('asks again for a realm whose ask was refused when the roster moves, not on a status line', async () => {
    const bridge = asked();
    const render = (sessions: OnRealm[]): void =>
      probe.render(
        createElement(Probe, { api: bridge.api, sessions, views: viewsOf(['a'], ['a']) })
      );
    const held = roster(['a'], () => 'Realm');
    render(held);
    await bridge.refuse(0);
    // The views move on every status line; the roster has not.
    render(held);
    render(held);
    expect(bridge.sessions).toEqual(['a']);
    render(roster(['a'], () => 'Realm'));
    expect(bridge.sessions).toEqual(['a', 'a']);
    await bridge.answer(1);
    expect(Object.keys(indexes)).toEqual(['a']);
  });
});

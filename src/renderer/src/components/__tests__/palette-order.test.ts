import { createElement } from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import CommandPalette, { type Command, type Found } from '../CommandPalette';
import { mount } from '../../hooks/__tests__/mount';
import { tuning } from '../../lib/tuning';

/*
 * The order the palette lists a typed query in, which is what Enter runs. A
 * row that walks the character must never slide under a highlight already put
 * on a command.
 */
const probe = mount();
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('window', {
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    requestAnimationFrame: () => 0,
    cancelAnimationFrame: () => undefined
  });
});
afterEach(() => {
  probe.unmount();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const noop = (): void => undefined;
const command = (id: string, label: string, group: Command['group']): Command => ({
  id,
  icon: 'search',
  label,
  group,
  run: noop
});

const COMMANDS = [
  command('debug', 'Show the debug window', 'navigate'),
  command('bug', 'Save a bug report', 'view'),
  command('focus', 'Put the cursor back in the console', 'view')
];
const ROOMS: Found[] = [
  {
    key: 'rooms',
    label: 'Go to',
    items: [{ id: 'goto:1/1', icon: 'route', label: 'Black Forest', transient: true, run: noop }]
  }
];

function open(): void {
  probe.render(
    createElement(CommandPalette, {
      open: true,
      commands: COMMANDS,
      pinned: new Set<string>(),
      onTogglePin: noop,
      onClose: noop,
      find: () => Promise.resolve(ROOMS)
    })
  );
}

const type = (query: string): void => {
  const input = probe.root().find((node) => node.type === 'input');
  act(() => input.props.onChange({ target: { value: query } }));
};
const answer = (): Promise<void> =>
  act(async () => {
    vi.advanceTimersByTime(tuning().roomSearchDebounceMs);
    await Promise.resolve();
  });
const rows = (): string[] =>
  probe
    .root()
    .findAll((node) => node.type === 'li' && node.props['data-command'] !== undefined)
    .map((node) => String(node.props['data-command']));

describe('the order a typed query is listed in', () => {
  it('puts the section holding the best match first, and rooms after commands', async () => {
    open();
    type('bug');
    expect(rows()).toEqual(['bug', 'debug']);
    await answer();
    expect(rows()).toEqual(['bug', 'debug', 'goto:1/1']);
  });

  it('lists a guess under the rooms, once they are in', async () => {
    open();
    type('black');
    expect(rows()).toEqual([]);
    await answer();
    expect(rows()).toEqual(['goto:1/1', 'focus']);
  });
});

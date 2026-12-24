import { createElement } from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import CommandPalette from '../CommandPalette';
import { mount } from '../../hooks/__tests__/mount';
import type { Command, Found } from '../../lib/paletteCommand';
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
const command = (id: string, label: string, section: Command['section']): Command => ({
  id,
  icon: 'search',
  label,
  section,
  run: noop
});

const COMMANDS = [
  command('debug', 'Show the debug window', 'go'),
  command('bug', 'Save a bug report', 'help'),
  command('focus', 'Put the cursor back in the console', 'help')
];
const ROOMS: Found[] = [
  {
    key: 'rooms',
    label: 'Go to',
    items: [{ id: 'goto:1/1', icon: 'route', label: 'Black Forest', run: noop }]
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
  it('puts the best match first, whatever its section, and rooms after commands', async () => {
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

describe("the last query's rooms, listed while the next is asked", () => {
  it('are not chosen until the search answers', async () => {
    const walked = vi.fn();
    const rooms: Found[] = [
      { ...ROOMS[0]!, items: ROOMS[0]!.items.map((room) => ({ ...room, run: walked })) }
    ];
    probe.render(
      createElement(CommandPalette, {
        open: true,
        commands: COMMANDS,
        pinned: new Set<string>(),
        onTogglePin: noop,
        onClose: noop,
        find: () => Promise.resolve(rooms)
      })
    );
    const enter = (): void => {
      const input = probe.root().find((node) => node.type === 'input');
      act(() => input.props.onKeyDown({ key: 'Enter', preventDefault: noop }));
    };
    type('zzz');
    await answer();
    type('zzzz');
    expect(rows()).toEqual(['goto:1/1']);
    enter();
    expect(walked).not.toHaveBeenCalled();
    await answer();
    enter();
    expect(walked).toHaveBeenCalledOnce();
  });
});

describe('the sections and the lists', () => {
  const ran = vi.fn();
  const loops: Command[] = ['Cave bears', 'Orc camp'].map((name) => ({
    ...command(`loop:${name}`, `Loop: ${name}`, 'loops'),
    choice: { list: 'loops', name },
    run: () => ran(name)
  }));
  const onClose = vi.fn();
  const show = (pinned: string[] = []): void =>
    probe.render(
      createElement(CommandPalette, {
        open: true,
        commands: [...COMMANDS, ...loops],
        pinned: new Set(pinned),
        onTogglePin: noop,
        onClose
      })
    );
  const press = (key: string, more: object = {}): void => {
    const input = probe.root().find((node) => node.type === 'input');
    act(() => input.props.onKeyDown({ key, preventDefault: noop, ...more }));
  };
  beforeEach(() => {
    ran.mockClear();
    onClose.mockClear();
  });

  it('opens on the pinned commands, or on the first section with none pinned', () => {
    show(['bug']);
    expect(rows()).toEqual(['bug']);
    probe.unmount();
    show();
    expect(rows()).toEqual(['debug']);
  });

  it('moves between the sections by key, and shows a list as one row that opens', () => {
    show();
    press('Tab');
    expect(rows()).toEqual(['list:loops']);
    press('ArrowLeft');
    expect(rows()).toEqual(['debug']);
    press('ArrowRight');
    press('Enter');
    expect(rows()).toEqual(['loop:Cave bears', 'loop:Orc camp']);
    expect(onClose).not.toHaveBeenCalled();
    press('ArrowDown');
    press('Enter');
    expect(ran).toHaveBeenCalledWith('Orc camp');
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('goes back out of a list on Escape, and only then closes', () => {
    show();
    press('Tab');
    press('Enter');
    press('Escape');
    expect(rows()).toEqual(['list:loops']);
    expect(onClose).not.toHaveBeenCalled();
    press('Escape');
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('leaves the side arrows to the field while something is typed', () => {
    show();
    type('bug');
    press('ArrowRight');
    expect(rows()).toEqual(['bug', 'debug']);
  });
});

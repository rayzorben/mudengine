import { createElement } from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { mount } from '../../hooks/__tests__/mount';
import PhoneLink from '../phone/PhoneLink';
import { IDLE_CONNECTION, type ConnectionPhase } from '@shared/types';

/*
 * The phone had no way to connect a character after a hangup (Ray,
 * 2026-12-24): the bar that says so has the toolbar's own dial on it.
 */

const probe = mount();
afterEach(() => probe.unmount());

function drawn(phase: ConnectionPhase, retrying: boolean, detail: string | null = null) {
  const connect = vi.fn();
  const disconnect = vi.fn();
  probe.render(
    createElement(PhoneLink, {
      entry: { state: { ...IDLE_CONNECTION, phase, detail }, retrying },
      toolbar: { connect, disconnect }
    })
  );
  const button = (act: string) =>
    probe.root().findAll((node) => node.type === 'button' && node.props['data-act'] === act)[0];
  return { button, connect, disconnect };
}

describe("the phone's connection bar", () => {
  it('connects a character the realm hung up on, and says why it ended', () => {
    const { button, connect, disconnect } = drawn('closed', false, 'the far end closed');
    expect(probe.root().findByType('small').children).toEqual(['the far end closed']);
    expect(button('stop')).toBeUndefined();
    act(() => button('connect')?.props.onClick());
    expect(connect).toHaveBeenCalledTimes(1);
    expect(disconnect).not.toHaveBeenCalled();
  });

  it('dials now or stops while a redial is waiting', () => {
    const { button, connect, disconnect } = drawn('closed', true);
    act(() => button('connect')?.props.onClick());
    expect(connect).toHaveBeenCalledTimes(1);
    act(() => button('stop')?.props.onClick());
    expect(disconnect).toHaveBeenCalledTimes(1);
  });

  it('waits for a close under way, and is gone once connected', () => {
    expect(drawn('closing', false).button('connect')?.props.disabled).toBe(true);
    drawn('connected', false);
    expect(probe.root().findAllByType('section')).toEqual([]);
  });
});

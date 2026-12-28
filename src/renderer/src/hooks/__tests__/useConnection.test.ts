import { createElement } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { useConnection, type ConnectionInputs } from '../useConnection';
import { mount } from './mount';

/* What `Ctrl Enter` does for the shown character, connected and not. */

function Probe(inputs: ConnectionInputs): null {
  useConnection(inputs);
  return null;
}

function pressCtrl(key: string): void {
  window.dispatchEvent(
    Object.assign(new Event('keydown', { cancelable: true }), {
      key,
      code: '',
      ctrlKey: true,
      metaKey: false,
      altKey: false,
      shiftKey: false
    })
  );
}

const probe = mount();

beforeEach(() => vi.stubGlobal('window', new EventTarget()));
afterEach(() => {
  probe.unmount();
  vi.unstubAllGlobals();
});

function render(connected: boolean) {
  const api = {
    connect: vi.fn<ConnectionInputs['api']['connect']>(),
    disconnect: vi.fn<ConnectionInputs['api']['disconnect']>()
  };
  probe.render(
    createElement(Probe, {
      api,
      session: 'yin',
      shown: { current: 'yin' },
      views: {},
      patchView: vi.fn(),
      connected,
      reset: vi.fn()
    })
  );
  return api;
}

it('never hangs up on Ctrl Enter', () => {
  const api = render(true);
  pressCtrl('Enter');
  expect(api.disconnect).not.toHaveBeenCalled();
  expect(api.connect).not.toHaveBeenCalled();
  // The keys are live: Ctrl Q still hangs up.
  pressCtrl('q');
  expect(api.disconnect.mock.calls).toEqual([['yin']]);
});

it('connects on Ctrl Enter when not connected', () => {
  const api = render(false);
  pressCtrl('Enter');
  expect(api.connect.mock.calls).toEqual([['yin', undefined]]);
  expect(api.disconnect).not.toHaveBeenCalled();
});

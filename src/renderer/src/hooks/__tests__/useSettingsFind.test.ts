import { createElement, type RefObject } from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it } from 'vitest';

import { useSettingsFind, type SettingsFind } from '../useSettingsFind';
import { mount } from './mount';

/** No form is drawn: these cases are about the words held, not the marks on a form. */
const body = { current: null } as unknown as RefObject<HTMLElement>;

let find: SettingsFind;

function Probe({ open }: { open: boolean }): null {
  find = useSettingsFind(body, null, open);
  return null;
}

describe('useSettingsFind', () => {
  const view = mount();
  const probe = (open: boolean): void => view.render(createElement(Probe, { open }));
  const type = (words: string): void => {
    act(() => find.setQuery(words));
  };

  afterEach(() => view.unmount());

  it('keeps the words typed while the screen stays open', () => {
    probe(true);
    type('cash');
    probe(true);
    expect(find.query).toBe('cash');
    expect(find.searching).toBe(true);
  });

  it('drops the words when the screen closes, so the next character opens whole', () => {
    probe(true);
    type('cash');
    // Positive control: the words were held, so closing had something to drop.
    expect(find.query).toBe('cash');
    probe(false);
    expect(find.query).toBe('');
    probe(true);
    expect(find.query).toBe('');
    expect(find.searching).toBe(false);
  });
});

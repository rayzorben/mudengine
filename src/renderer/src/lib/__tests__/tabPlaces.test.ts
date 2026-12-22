import { describe, expect, it } from 'vitest';

import { awayFrom, placeOf } from '../tabPlaces';
import type { ProfileSummary, SessionSummary } from '@shared/ipc';

const profile = (id: string, ownWindow: boolean): ProfileSummary =>
  ({ id, name: id, accent: 'teal', loaded: true, ownWindow }) as ProfileSummary;
const tab = (id: string): SessionSummary => ({ id, name: id, remote: null }) as SessionSummary;

const profiles = [profile('rayzor', false), profile('yang', true), profile('cretin', false)];

describe('placeOf', () => {
  it('says a character in a window of its own before anything about panes', () => {
    expect(placeOf('yang', ['yang', 'rayzor'], profiles)).toBe('ownWindow');
  });

  it('says beside only while more than one console shows', () => {
    expect(placeOf('cretin', ['rayzor', 'cretin'], profiles)).toBe('beside');
    expect(placeOf('rayzor', ['rayzor'], profiles)).toBe('tab');
    expect(placeOf('cretin', ['rayzor'], profiles)).toBe('tab');
  });
});

describe('awayFrom', () => {
  it('lists the characters in their own window on the main window', () => {
    expect(awayFrom([tab('rayzor'), tab('cretin')], profiles).map((p) => p.id)).toEqual(['yang']);
  });

  it('lists nothing in a window that holds only characters in their own window', () => {
    const two = [...profiles, profile('festus', true)];
    expect(awayFrom([tab('yang')], two)).toEqual([]);
  });
});

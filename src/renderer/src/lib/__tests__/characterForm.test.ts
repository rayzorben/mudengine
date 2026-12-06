import { describe, expect, it } from 'vitest';

import { edited, emptyForm, megamudPatch } from '../characterForm';

const blank = emptyForm([], null);

/*
 * 2026-12-06: a new player typed a Name, pressed Create and was told the File
 * Name was missing. The File Name follows the Name until somebody types one.
 */
describe("a new character's File Name", () => {
  it('follows the Name as it is typed', () => {
    const one = edited(blank, { name: 'Th' }, true);
    expect(one.id).toBe('th');
    expect(edited(one, { name: 'Thorn the Bold' }, true).id).toBe('thorn-the-bold');
  });

  it('stays as typed once somebody types one', () => {
    const typed = edited(edited(blank, { name: 'Thorn' }, true), { id: 'alt2' }, true);
    expect(edited(typed, { name: 'Thorn the Bold' }, true).id).toBe('alt2');
  });

  it('follows the name a MegaMUD file brings', () => {
    const picked = megamudPatch(blank, { file: '/mega/thorn.ini', name: 'Thorn' });
    expect(edited(blank, picked, true)).toMatchObject({ id: 'thorn', name: 'Thorn' });
  });

  it('is left alone by an edit to anything else', () => {
    const named = edited(blank, { name: 'Thorn' }, true);
    expect(edited(named, { username: 'thorn@home' }, true).id).toBe('thorn');
  });

  // A character that exists is its file: renaming its tab never moves it.
  it('never moves on a character that exists', () => {
    const existing = { ...blank, id: 'thorn', name: 'Thorn' };
    expect(edited(existing, { name: 'Briar' }, false)).toMatchObject({
      id: 'thorn',
      name: 'Briar'
    });
  });
});

import { describe, expect, it } from 'vitest';

import { KeptMoving } from '../KeptMoving';
import { t } from '../../app/i18n';
import { EMPTY_CHARACTER, type CharacterState } from '../../../shared/character';

const room = (keepMoving: boolean): Pick<CharacterState, 'room'> => {
  const base = structuredClone(EMPTY_CHARACTER).room;
  return { room: keepMoving ? { ...base, keepMoving: true } : base };
};

/* The user, 2026-12-11: the Great Pyramid's first floor is on a timer. */
describe('the rooms kept moving through', () => {
  it('are said once coming in and once going out', () => {
    const notices: string[] = [];
    const kept = new KeptMoving((message) => notices.push(message));
    kept.note(room(false));
    expect(notices).toEqual([]);
    kept.note(room(true));
    kept.note(room(true));
    expect(notices).toEqual([t('session.keptMoving.entered')]);
    kept.note(room(false));
    kept.note(room(false));
    expect(notices).toEqual([t('session.keptMoving.entered'), t('session.keptMoving.left')]);
  });
});

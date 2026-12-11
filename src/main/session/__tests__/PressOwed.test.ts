import { describe, expect, it } from 'vitest';

import { t } from '../../app/i18n';
import { tuning } from '../../app/tuning';
import { PressOwed } from '../PressOwed';
import type { WalkStart } from '../../../shared/movement';
import type { Route } from '../../../shared/world';

const WAY = {
  steps: [
    { from: '1/2', to: '1/3', name: 'Hall', command: 'n' },
    { from: '1/3', to: '1/9', name: 'Bone Room', command: 'n' }
  ],
  cost: 2,
  blocked: false
} as unknown as Route;

function owed(answer: WalkStart = { started: true }) {
  const at = { inFlight: true, now: 1_000, answer };
  const walked: Array<{ route: Route; run: boolean }> = [];
  const said: string[] = [];
  const press = new PressOwed(
    {
      moveInFlight: () => at.inFlight,
      walk: (route, run) => {
        walked.push({ route, run });
        return at.answer;
      },
      notice: (message) => said.push(message)
    },
    () => at.now
  );
  return { at, walked, said, press };
}

describe('a route asked for while a move is unanswered', () => {
  it('is kept, said, and not walked while the move is unanswered', () => {
    const { walked, said, press } = owed();
    press.keep(WAY, true);
    press.settle();
    expect(walked).toEqual([]);
    expect(said).toEqual([t('session.walk.pressKept', { destination: 'Bone Room' })]);
  });

  it('is asked again once, with its run, when the move is answered', () => {
    const { at, walked, press } = owed();
    press.keep(WAY, true);
    at.inFlight = false;
    press.settle();
    press.settle();
    expect(walked).toEqual([{ route: WAY, run: true }]);
  });

  it('says why a route refused where the move ended is not walked', () => {
    const { at, said, press } = owed({ refused: 'No route to there.' });
    press.keep(WAY, false);
    at.inFlight = false;
    press.settle();
    expect(said.at(-1)).toBe(
      t('session.walk.notResumed', { destination: 'Bone Room', reason: 'No route to there.' })
    );
  });

  it('names what the way from there needs that the asked route did not', () => {
    const { at, said, press } = owed({ replanned: { route: WAY, demands: ['serpent key'] } });
    press.keep(WAY, false);
    at.inFlight = false;
    press.settle();
    expect(said.at(-1)).toContain('serpent key');
  });

  it('is given up, said, when the move is still unanswered past the window', () => {
    const { at, walked, said, press } = owed();
    press.keep(WAY, false);
    at.now += tuning().walk.errandHandoverMs;
    press.settle();
    expect(said.at(-1)).toContain(t('automation.walk.refusalMoveInFlight'));
    // Given up for good: the answer arriving later walks nothing.
    at.inFlight = false;
    press.settle();
    expect(walked).toEqual([]);
  });

  it('walks nothing once let go, and says why once', () => {
    const { at, walked, said, press } = owed();
    press.keep(WAY, false);
    press.letGo('you asked it to');
    press.letGo('you asked it to');
    expect(said.slice(1)).toEqual([
      t('session.walk.notResumed', { destination: 'Bone Room', reason: 'you asked it to' })
    ]);
    at.inFlight = false;
    press.settle();
    expect(walked).toEqual([]);
  });

  it('lets a kept press go, said, for the next one', () => {
    const { at, walked, said, press } = owed();
    const other = { ...WAY, steps: WAY.steps.slice(0, 1) } as Route;
    press.keep(WAY, false);
    press.keep(other, false);
    expect(said[1]).toBe(
      t('session.walk.notResumed', {
        destination: 'Bone Room',
        reason: t('session.walk.pressReplaced')
      })
    );
    at.inFlight = false;
    press.settle();
    expect(walked).toEqual([{ route: other, run: false }]);
  });
});

import { describe, expect, it } from 'vitest';

import { t } from '../../../app/i18n';
import { monstersHere, type CharacterState, type RoomOccupant } from '../../../../shared/character';
import { classifyOccupant } from '../../../../shared/mobs';
import type { Intent } from '../../CommandQueue';
import { LEVER_PULL } from '../ports';
import { StepRecall } from '../StepRecall';
import { at, CONFIG, moves, ROUTE, useRigs } from './walking';

const walkerOn = useRigs();

const elemental = classifyOccupant('stone elemental', {
  players: new Set<string>(),
  mob: () => ({ disposition: 'hostile', uncertain: false, costly: 'never' })
});

/** Standing in 1/2 on its second arrival, with `occupants`. */
function inSecond(occupants: RoomOccupant[]): CharacterState {
  return at(1, 2, { room: { ...at(1, 2).room, occupants, arrival: 2 } });
}

/** A walker on a queue behind a socket read that is open until `through` is called. */
function walkingInARead(): ReturnType<typeof walkerOn> & { through(): void } {
  const waiting = new Set<() => void>();
  let reading = false;
  const rig = walkerOn({ holdAt: monstersHere }, CONFIG, undefined, (then) => {
    if (reading) waiting.add(then);
    return reading;
  });
  rig.walker.start(ROUTE, at(1, 1));
  reading = true;
  return {
    ...rig,
    through: () => {
      reading = false;
      const owed = [...waiting];
      waiting.clear();
      for (const then of owed) then();
    }
  };
}

/*
 * Yang's Redstone Tunnel, 2026-12-07: the room, then `A stone elemental
 * stomps in from the northeast.` in the same read, and the step had gone
 * between the two lines.
 */
describe('a monster coming in before the step went', () => {
  it('takes the step back and stands for the monster', () => {
    const walk = walkingInARead();
    walk.walker.onCharacter(inSecond([]));
    expect(moves(walk.sent)).toEqual(['e']);
    walk.walker.onCharacter(inSecond([elemental]));
    walk.through();

    expect(moves(walk.sent)).toEqual(['e']);
    expect(walk.notices).toContain(t('automation.walk.stepTakenBack'));
    expect(walk.kindOf(t('automation.walk.stepTakenBack'))).toBe('walk-step-taken-back');
  });

  it('sends the step at the end of the read when nobody came in', () => {
    const walk = walkingInARead();
    walk.walker.onCharacter(inSecond([]));
    walk.walker.onCharacter(inSecond([]));
    expect(moves(walk.sent)).toEqual(['e']);
    walk.through();

    expect(moves(walk.sent)).toEqual(['e', 'e']);
    expect(walk.notices).not.toContain(t('automation.walk.stepTakenBack'));
  });

  it('leaves a queued lever pull alone, since it moves nobody', () => {
    const queued: Intent[] = [{ command: 'pull lever', priority: 'movement' }];
    const recall = new StepRecall({ queued: (match) => queued.some(match) });
    recall.noteRoom(inSecond([]));
    recall.noteRoom(inSecond([elemental]));
    expect(recall.cameIn()).toBe(true);

    queued[0] = { ...queued[0]!, coalesceKey: `${LEVER_PULL}1/2` };
    recall.noteRoom(inSecond([]));
    recall.noteRoom(inSecond([elemental]));
    expect(recall.cameIn()).toBe(false);
  });

  it('does not take back a step that has gone', () => {
    const walk = walkingInARead();
    walk.walker.onCharacter(inSecond([]));
    walk.through();
    expect(moves(walk.sent)).toEqual(['e', 'e']);
    walk.walker.onCharacter(inSecond([elemental]));

    expect(walk.notices).not.toContain(t('automation.walk.stepTakenBack'));
  });
});

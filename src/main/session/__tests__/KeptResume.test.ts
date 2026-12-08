import { describe, expect, it } from 'vitest';

import { t } from '../../app/i18n';
import { KeptResume, deadlySteps, keptWords } from '../KeptResume';
import type { RoomId, Route, WorldRoom } from '../../../shared/world';

const KEPT = {
  steps: [
    { from: '1/2', to: '1/3', name: 'Hall', command: 'n' },
    { from: '1/3', to: '1/9', name: 'Bone Room', command: 'n' }
  ],
  cost: 12,
  blocked: false,
  keysAhead: true,
  keysWeighed: true,
  unlocks: { steps: [], cost: 1, blocked: false },
  stopsBefore: '1/10'
} as unknown as Route;

function kept(route: Route | null = KEPT) {
  const at = { key: 'reach', here: '1/2' as RoomId | null, route, deadly: 1 };
  const resume = new KeptResume({
    walker: {
      get keptRoute() {
        return at.route;
      }
    },
    reachKey: () => at.key,
    here: () => at.here,
    deadly: () => at.deadly
  });
  return { at, resume };
}

describe('the way a stop kept, for Play', () => {
  it('is the kept steps from the room stood in, the key question spent', () => {
    const { resume } = kept();
    resume.stopped();
    const answer = resume.way('1/9');
    const way = answer.kind === 'kept' ? answer.route : null;
    expect(way?.steps).toEqual(KEPT.steps);
    expect(way?.stopsBefore).toBe('1/10');
    expect(way?.keysAhead).toBeUndefined();
    expect(way?.keysWeighed).toBeUndefined();
    expect(way?.unlocks).toBeUndefined();
  });

  it('is none before a person’s stop, and none once another walk has ended', () => {
    const { resume } = kept();
    expect(resume.way('1/9')).toEqual({ kind: 'plan', why: 'none' });
    resume.stopped();
    expect(resume.way('1/9').kind).toBe('kept');
    resume.forget();
    expect(resume.way('1/9')).toEqual({ kind: 'plan', why: 'none' });
  });

  it('is none where the stop kept nothing, or it goes somewhere else', () => {
    const none = kept(null);
    none.resume.stopped();
    expect(none.resume.way('1/9')).toEqual({ kind: 'plan', why: 'none' });
    const { resume } = kept();
    resume.stopped();
    expect(resume.way('1/4')).toEqual({ kind: 'plan', why: 'elsewhere' });
  });

  it('is none once the character is off it or unplaced', () => {
    const { at, resume } = kept();
    resume.stopped();
    at.here = '1/7';
    expect(resume.way('1/9')).toEqual({ kind: 'plan', why: 'left' });
    at.here = null;
    expect(resume.way('1/9')).toEqual({ kind: 'plan', why: 'left' });
    at.here = '1/2';
    expect(resume.way('1/9').kind).toBe('kept');
  });

  it('is none once what decides a way has moved since the stop', () => {
    const { at, resume } = kept();
    resume.stopped();
    at.key = 'a door re-locked';
    expect(resume.way('1/9')).toEqual({ kind: 'plan', why: 'moved' });
  });

  it('is none once more of its steps are deadly than at the stop, and kept with as many or fewer', () => {
    const { at, resume } = kept();
    resume.stopped();
    at.deadly = 2;
    expect(resume.way('1/9')).toEqual({ kind: 'plan', why: 'deadlier' });
    at.deadly = 1;
    expect(resume.way('1/9').kind).toBe('kept');
    at.deadly = 0;
    expect(resume.way('1/9').kind).toBe('kept');
  });

  it('says which way Play walks, and why one was planned', () => {
    expect(keptWords({ kind: 'kept', route: KEPT })).toBe(t('session.move.keptWay'));
    expect(keptWords({ kind: 'plan', why: 'moved' })).toBe(t('session.move.planMoved'));
    expect(keptWords({ kind: 'plan', why: 'none' })).toBe(t('session.move.planNoneKept'));
  });
});

describe('the deadly steps of a way', () => {
  const rooms = new Map<RoomId, WorldRoom>(
    (['1/3', '1/9'] as const).map((id) => [id, { name: id } as unknown as WorldRoom])
  );
  const roomAt = (id: RoomId): WorldRoom | undefined => rooms.get(id);

  it('counts the rooms run past at the deadly share or over, and none it cannot read', () => {
    const deaths: Record<string, number | null> = { '1/3': 0.5, '1/9': 0.49 };
    const traveller = { runDeath: (room: WorldRoom) => deaths[room.name] ?? null };
    expect(deadlySteps(KEPT, traveller, roomAt, 0.5)).toBe(1);
    deaths['1/9'] = 0.9;
    expect(deadlySteps(KEPT, traveller, roomAt, 0.5)).toBe(2);
    deaths['1/3'] = null;
    expect(deadlySteps(KEPT, traveller, roomAt, 0.5)).toBe(1);
    // No pricer, or a room the realm does not hold: nothing counted.
    expect(deadlySteps(KEPT, {}, roomAt, 0.5)).toBe(0);
    expect(deadlySteps(KEPT, traveller, () => undefined, 0.5)).toBe(0);
  });
});

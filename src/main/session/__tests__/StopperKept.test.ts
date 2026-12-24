import { describe, expect, it, vi } from 'vitest';

import { t } from '../../app/i18n';
import { StopperKept } from '../StopperKept';
import { EMPTY_CHARACTER, type CharacterState } from '../../../shared/character';
import type { RouteStep } from '../../../shared/world';

/*
 * Cretin, 2026-12-24: the log raft was dropped ten minutes before the Bridge,
 * and the walk planned with it jumped into the Silver River all the same.
 */
const RIVER = { spell: 753, name: 'river damage', items: [{ id: 690, name: 'log raft' }] };
const landing = { spell: 923, name: 'bridge jump', map: 1, low: 2590, high: 2594 };
const step = (from: string, to: string, over: Partial<RouteStep> = {}): RouteStep => ({
  from,
  to,
  direction: 'n',
  command: 'n',
  name: to,
  requirement: null,
  dark: false,
  ...over
});
const WAY = [
  step('1/177', '1/178'),
  step('1/178', '3/797', { command: 'jump west', scatter: { landing, rooms: 5, moves: 40 } })
];
const DRY = [step('1/177', '1/176')];

const carrying = (rows: number[]): CharacterState => ({
  ...EMPTY_CHARACTER,
  inventory: { ...EMPTY_CHARACTER.inventory, listedAt: 1, rows }
});

function rig(hurts: string | null = null) {
  const stoppersAlong = vi.fn((rooms: readonly string[]) =>
    rooms.includes('1/2592') ? [RIVER] : []
  );
  const kept = new StopperKept({
    hazards: { stoppersAlong, hurtsHere: () => hurts },
    spellOf: (room) => (room.startsWith('1/259') ? 753 : undefined)
  });
  return { kept, stoppersAlong };
}
const GONE = {
  kind: 'stop',
  why: t('automation.wards.stopperGone', { spell: 'river damage', items: 'log raft' })
};

describe('what stops a room’s spell on the way', () => {
  it('ends the walk once it leaves the pack, and not before', () => {
    const { kept, stoppersAlong } = rig();
    const with_ = carrying([690]);
    expect(kept.ahead(WAY, with_)).toBeNull();
    // Read when the pack changes, not each step.
    expect(kept.ahead(WAY.slice(1), with_)).toBeNull();
    expect(stoppersAlong).toHaveBeenCalledTimes(1);
    expect(kept.ahead(WAY.slice(1), carrying([]))).toEqual(GONE);
  });

  it('leaves a way planned without one to the plan, and a way with no such room alone', () => {
    const { kept } = rig();
    expect(kept.ahead(WAY, carrying([]))).toBeNull();
    expect(kept.ahead(DRY, carrying([690]))).toBeNull();
    expect(kept.ahead(DRY, carrying([]))).toBeNull();
  });

  it('walks on where the item was used for its ward, which outlives it', () => {
    const { kept, stoppersAlong } = rig();
    stoppersAlong.mockReturnValue([
      { ...RIVER, items: [], ownItems: [{ id: 283, name: 'waterskin' }] }
    ] as never);
    expect(kept.ahead(WAY, carrying([283]))).toBeNull();
    expect(kept.ahead(WAY, carrying([]))).toBeNull();
  });

  it('walks on where the character already stands in a room that hurts', () => {
    const { kept } = rig('river damage');
    expect(kept.ahead(WAY, carrying([690]))).toBeNull();
    expect(kept.ahead(WAY, carrying([]))).toBeNull();
  });
});

import { describe, expect, it } from 'vitest';

import { t } from '../../app/i18n';
import type { Wanted } from '../../automation/ItemErrand';
import { findingRoom, lapFetch, retryHeld, type RetryFacts } from '../lapRetry';
import type { Route } from '../../../shared/world';

const raft = { id: 690, name: 'log raft' };
const way: Route = {
  steps: [],
  cost: 0,
  blocked: false,
  hazards: [{ id: 753, spell: 'silver river', needs: [raft] }] as unknown as Route['hazards']
};
const refused: Route = { steps: [], cost: 0, blocked: true, unlocks: way };
const bought: Wanted = {
  ...raft,
  from: { step: { kind: 'buy', item: raft, room: '1/1811' }, moves: 0 }
};

/* Todo 20261105-1440-02: what a stopped lap's next try fetches on its own. */
describe('what the leg to a stopped lap wants fetched', () => {
  it('is the refused leg’s offered way and its items, each where the plan buys it', () => {
    expect(lapFetch(refused, () => [bought])).toEqual({ kind: 'fetch', way, wanted: [bought] });
  });

  it('is nothing for a leg that is walkable, has no way, or offers none', () => {
    const never = (): Wanted[] => {
      throw new Error('no plan is asked where nothing is wanted');
    };
    expect(lapFetch(way, never)).toEqual({ kind: 'nothing' });
    expect(lapFetch('no way there', never)).toEqual({ kind: 'nothing' });
    expect(lapFetch({ steps: [], cost: 0, blocked: true }, never)).toEqual({ kind: 'nothing' });
  });

  it('refuses an item the plan kills for, and one it names no source for', () => {
    const killed: Wanted = {
      ...raft,
      from: {
        step: {
          kind: 'kill',
          item: raft,
          monster: 'river pirate',
          room: '1/9',
          roomName: 'Cove',
          odds: { kind: 'win', survives: null }
        },
        moves: 3
      }
    };
    expect(lapFetch(refused, () => [killed])).toEqual({
      kind: 'refused',
      why: t('automation.loopRetry.needsFight', { item: 'log raft' })
    });
    expect(lapFetch(refused, () => [raft])).toEqual({
      kind: 'refused',
      why: t('automation.loopRetry.noPlannedSource', { item: 'log raft' })
    });
  });
});

/* White Marble Corridor, 2026-12-22: steps told no room from the next, and a town is a room it knows. */
describe('finding the room for a stopped lap’s try', () => {
  const rig = (goes: boolean) => {
    const calls: string[] = [];
    const notices: string[] = [];
    const teleport = {
      unanswered: false,
      whenLost: () => {
        calls.push('teleport');
        teleport.unanswered = goes;
        return goes;
      }
    };
    const placing = {
      find: (fresh: boolean) => {
        calls.push(fresh ? 'steps' : 'step');
        return 'going' as const;
      }
    };
    const notice = (message: string): void => void notices.push(message);
    return { calls, notices, teleport, find: findingRoom(() => ({ placing, teleport, notice })) };
  };

  it('walks for the first two tries, then teleports once and waits for the answer', () => {
    const { calls, notices, teleport, find } = rig(true);
    expect(find(1, true)).toBe('going');
    find(1, false);
    find(2, true);
    expect(calls).toEqual(['steps', 'step', 'steps']);
    expect(find(3, true)).toBe('going');
    expect(find(3, false)).toBe('going');
    expect(calls.slice(3)).toEqual(['teleport']);
    expect(notices.at(-1)).toBe(t('automation.loopRetry.findingByTeleport'));
    // Answered, and the room still not known: the try found nothing.
    teleport.unanswered = false;
    expect(find(3, false)).toBe('spent');
  });

  it('walks on every try where no teleport may go', () => {
    const { calls, find } = rig(false);
    expect(find(3, true)).toBe('going');
    find(3, false);
    expect(calls).toEqual(['teleport', 'steps', 'step']);
  });
});

describe('what holds a stopped lap’s next try', () => {
  const free: RetryFacts = {
    inRealm: true,
    automationOn: true,
    fighting: false,
    moving: false,
    running: false,
    onTrip: false,
    partyHolds: false
  };

  it('is nothing for a character standing in the realm with automation on', () => {
    expect(retryHeld(free)).toBeNull();
  });

  it('names each thing that holds it, the first that does', () => {
    expect(retryHeld({ ...free, inRealm: false, fighting: true })).toBe(
      t('automation.loopRetry.heldOutOfRealm')
    );
    expect(retryHeld({ ...free, automationOn: false })).toBe(
      t('automation.loopRetry.heldSwitchedOff')
    );
    expect(retryHeld({ ...free, fighting: true, moving: true })).toBe(
      t('automation.loopRetry.heldFight')
    );
    expect(retryHeld({ ...free, running: true })).toBe(t('automation.loopRetry.heldRunning'));
    expect(retryHeld({ ...free, moving: true })).toBe(t('automation.loopRetry.heldMoving'));
    expect(retryHeld({ ...free, onTrip: true })).toBe(t('automation.loopRetry.heldTrip'));
    expect(retryHeld({ ...free, partyHolds: true })).toBe(t('automation.loopRetry.heldParty'));
  });
});

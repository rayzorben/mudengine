import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Intent } from '../CommandQueue';
import { RaftDrop, type CarriedRaft, type RaftKept, type WayAhead } from '../RaftDrop';
import { t } from '../../app/i18n';
import { tuning } from '../../app/tuning';
import { blockOf } from '../../../shared/__tests__/blocks';
import { PERFECT_STEALTH_ABILITY } from '../../../shared/abilities';
import { PRIORITY } from '../../../shared/automation';
import { EMPTY_CHARACTER, type CharacterState } from '../../../shared/character';
import type { SupplyItem } from '../../../shared/packConfig';
import type { RouteStep } from '../../../shared/world';

const RIVER = '3/797';
const LAND = '3/596';
const RAFT = { id: 690, name: 'log raft' };
const step = (to: string): RouteStep => ({ to }) as RouteStep;
const STANDING: WayAhead = { key: 'walk:', steps: [], lap: null, onLap: false, supplies: [] };
const LAP: WayAhead = {
  ...STANDING,
  key: 'lap:1',
  lap: () => ({ joins: LAND, rooms: [LAND, LAND] }),
  onLap: true
};

/** A character sneaking on its own with one raft, both switches on, on dry land. */
function rig() {
  const sent: Intent[] = [];
  const notices: string[] = [];
  const on = {
    copies: 1,
    here: LAND as string | null,
    ahead: STANDING as WayAhead | null,
    judged: null as RaftKept | null,
    quest: null as string | null,
    sneak: true,
    enabled: true,
    raftToSneak: true,
    raftBeforeLoop: true,
    supplies: [] as SupplyItem[],
    loot: [] as string[],
    free: true,
    moving: false,
    /** Whether the queue sends what it is offered, or holds it. */
    sends: true,
    state: { ...structuredClone(EMPTY_CHARACTER), phase: 'in-game' } as CharacterState
  };
  const judge = vi.fn(() => Promise.resolve(on.judged));
  const cancel = vi.fn(() => 0);
  const drop = new RaftDrop({
    queue: {
      offer: (intent) => {
        sent.push(intent);
        if (on.sends) intent.onSent?.();
        return 'queued';
      },
      cancel
    },
    reads: {
      rafts: (): CarriedRaft[] => (on.copies === 0 ? [] : [{ ...RAFT, copies: on.copies }]),
      protects: (_raft, rooms) => rooms.includes(RIVER),
      onTheWay: (_raft, steps) => steps.some(({ to }) => to === RIVER),
      judge
    },
    quests: { wantedBy: () => on.quest },
    state: () => on.state,
    settings: () => ({
      enabled: on.enabled,
      drop: { raftToSneak: on.raftToSneak, raftBeforeLoop: on.raftBeforeLoop },
      sneak: on.sneak,
      supplies: on.supplies,
      loot: on.loot
    }),
    here: () => on.here,
    free: () => on.free,
    moving: () => on.moving,
    ahead: () => (on.free ? on.ahead : null),
    notice: (message) => void notices.push(message)
  });
  /** A state read, and what it judged settled. */
  const tick = async (): Promise<void> => {
    drop.onCharacter(on.state);
    await vi.advanceTimersByTimeAsync(0);
  };
  const crossed = async (): Promise<void> => {
    on.here = RIVER;
    await tick();
    on.here = LAND;
  };
  return {
    on,
    drop,
    judge,
    cancel,
    sent,
    notices,
    tick,
    crossed,
    commands: () => sent.map((s) => s.command)
  };
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe('a raft dropped to sneak', () => {
  it('goes once it has been through the water and nothing ahead needs it', async () => {
    const r = rig();
    await r.tick();
    // Bought and not used yet: it is for a way to come.
    expect(r.sent).toEqual([]);
    await r.crossed();
    expect(r.sent).toEqual([]);
    await r.tick();
    expect(r.commands()).toEqual(['drop log raft']);
    expect(r.notices).toEqual([t('automation.drop.raftToSneak', { item: 'log raft' })]);
    // Asked once, whatever the server says.
    await r.tick();
    expect(r.sent).toHaveLength(1);
  });

  it('waits until the water on the way is behind it', async () => {
    const r = rig();
    await r.crossed();
    r.on.ahead = { ...STANDING, key: 'walk:1', steps: [step(RIVER), step(LAND)] };
    await r.tick();
    expect(r.judge).not.toHaveBeenCalled();
    r.on.ahead = { ...r.on.ahead, steps: [step(LAND)] };
    await r.tick();
    expect(r.commands()).toEqual(['drop log raft']);
  });

  it('stays with no way back to a shop, said once, and is judged again after a while', async () => {
    const r = rig();
    r.on.judged = 'noWayBack';
    await r.crossed();
    await r.tick();
    // Walked on by hand: a judgement a room would hold the client for each step.
    r.on.here = '3/597';
    await r.tick();
    expect(r.judge).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(tuning().drop.raftAgainMs);
    r.on.here = '3/598';
    await r.tick();
    expect(r.judge).toHaveBeenCalledTimes(2);
    expect(r.sent).toEqual([]);
    expect(r.notices).toEqual([t('automation.drop.raftKeptNoWayBack', { item: 'log raft' })]);
  });

  it('stays for a quest, the supplies list and the auto-get list', async () => {
    for (const keep of [
      { quest: 'Raft Quest' },
      { supplies: [{ name: 'log raft', min: 1, max: 1 }] },
      { loot: ['log raft'] }
    ]) {
      const r = rig();
      Object.assign(r.on, keep);
      await r.crossed();
      await r.tick();
      expect(r.sent).toEqual([]);
      expect(r.notices).toHaveLength(1);
    }
  });

  it('stays while nothing tries to sneak, and goes once a typed sn is refused', async () => {
    const r = rig();
    r.on.sneak = false;
    await r.crossed();
    await r.tick();
    expect(r.judge).not.toHaveBeenCalled();
    r.drop.onBlock(blockOf('user-sneak-failed', '', {}, 0));
    await r.tick();
    expect(r.commands()).toEqual(['drop log raft']);
  });

  it('stays with the switch off, automation off, a leader ahead, a fight or PerfectStealth', async () => {
    const perfect = { sums: { [PERFECT_STEALTH_ABILITY]: 1 }, complete: true };
    const base = rig().on.state;
    for (const over of [
      { raftToSneak: false },
      { enabled: false },
      { free: false },
      { state: { ...base, inCombat: true } },
      { state: { ...base, abilities: perfect } }
    ]) {
      const r = rig();
      await r.crossed();
      Object.assign(r.on, over);
      await r.tick();
      expect(r.judge).not.toHaveBeenCalled();
    }
  });

  it('goes on a lap that needs none, carried through no water since the client started', async () => {
    const r = rig();
    r.on.ahead = LAP;
    await r.tick();
    expect(r.commands()).toEqual(['drop log raft']);
  });

  it('is asked about again as the drop goes out', async () => {
    const r = rig();
    await r.crossed();
    await r.tick();
    const { stillWanted } = r.sent[0]!;
    expect(stillWanted?.()).toBe(true);
    r.on.here = RIVER;
    expect(stillWanted?.()).toBe(false);
    r.on.here = LAND;
    // A route through the river chosen, or a leader joined, while it was queued.
    r.on.ahead = { ...STANDING, key: 'walk:9', steps: [step(RIVER)] };
    expect(stillWanted?.()).toBe(false);
    r.on.ahead = STANDING;
    r.on.free = false;
    expect(stillWanted?.()).toBe(false);
    r.on.free = true;
    r.on.copies = 0;
    expect(stillWanted?.()).toBe(false);
  });
});

describe('a drop on a walk that keeps moving', () => {
  it('goes from the next room, ahead of the step, when a step went out while it was judged', async () => {
    const r = rig();
    r.on.ahead = LAP;
    r.drop.onCharacter(r.on.state);
    r.on.here = null;
    await vi.advanceTimersByTimeAsync(0);
    expect(r.judge).toHaveBeenCalledTimes(1);
    expect(r.sent).toEqual([]);
    expect(r.notices).toEqual([]);
    r.on.here = '3/597';
    await r.tick();
    expect(r.commands()).toEqual(['drop log raft']);
    expect(PRIORITY[r.sent[0]!.priority]).toBeGreaterThan(PRIORITY.movement);
    expect(r.judge).toHaveBeenCalledTimes(1);
  });

  it('is offered until it is sent, and said only then', async () => {
    const r = rig();
    Object.assign(r.on, { ahead: LAP, sends: false });
    await r.tick();
    expect(r.sent).toHaveLength(1);
    expect(r.notices).toEqual([]);
    r.on.sends = true;
    await r.tick();
    expect(r.sent).toHaveLength(2);
    expect(r.notices).toEqual([t('automation.drop.raftToSneak', { item: 'log raft' })]);
    await r.tick();
    expect(r.sent).toHaveLength(2);
    // The server threw it away: offered again.
    r.sent[1]!.onFumbled?.();
    await r.tick();
    expect(r.sent).toHaveLength(3);
  });
});

describe('a raft dropped as a loop starts', () => {
  const start = { ...LAP, onLap: false };

  it('goes before the loop does, every copy, one at a time', async () => {
    const r = rig();
    r.on.copies = 2;
    const go = vi.fn();
    expect(r.drop.beforeLap('crypt', start, go)).toBe(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(r.commands()).toEqual(['drop log raft']);
    r.on.copies = 1;
    await r.tick();
    expect(r.commands()).toHaveLength(2);
    expect(go).not.toHaveBeenCalled();
    r.on.copies = 0;
    await r.tick();
    expect(go).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(tuning().drop.raftWaitMs);
    expect(go).toHaveBeenCalledTimes(1);
  });

  it('stays where the loop needs it, and the loop starts', async () => {
    const r = rig();
    r.on.judged = 'lap';
    const go = vi.fn();
    r.drop.beforeLap('crypt', start, go);
    await vi.advanceTimersByTimeAsync(0);
    expect(go).toHaveBeenCalledTimes(1);
    expect(r.sent).toEqual([]);
    expect(r.notices).toEqual([
      t('automation.drop.raftChecking', { loopName: 'crypt' }),
      t('automation.drop.raftKeptLap', { item: 'log raft' })
    ]);
  });

  it('holds no start for a follower or a trip, and owes the raft to nothing', async () => {
    const r = rig();
    Object.assign(r.on, { sneak: false, free: false });
    expect(r.drop.beforeLap('crypt', start, vi.fn())).toBe(false);
    expect(r.notices).toEqual([t('automation.drop.raftNotFree', { item: 'log raft' })]);
    Object.assign(r.on, { free: true, ahead: LAP });
    await r.tick();
    expect(r.sent).toEqual([]);
  });

  it('drops nothing once the character was moved while it was judged', async () => {
    const r = rig();
    const go = vi.fn();
    r.drop.beforeLap('crypt', start, go);
    r.on.here = '3/597';
    await vi.advanceTimersByTimeAsync(0);
    expect(r.sent).toEqual([]);
    expect(go).toHaveBeenCalledTimes(1);
  });

  it('holds no start with the switch off or no raft carried', () => {
    const r = rig();
    r.on.raftBeforeLoop = false;
    expect(r.drop.beforeLap('crypt', start, vi.fn())).toBe(false);
    r.on.raftBeforeLoop = true;
    r.on.copies = 0;
    expect(r.drop.beforeLap('crypt', start, vi.fn())).toBe(false);
  });

  it('starts the loop at once in a fight, and drops the raft after it', async () => {
    const r = rig();
    Object.assign(r.on, { sneak: false, ahead: { ...LAP, onLap: false } });
    const calm = r.on.state;
    r.on.state = { ...calm, inCombat: true };
    expect(r.drop.beforeLap('crypt', start, vi.fn())).toBe(false);
    await r.tick();
    expect(r.sent).toEqual([]);
    r.on.state = calm;
    await r.tick();
    expect(r.commands()).toEqual(['drop log raft']);
  });

  it('owes the raft to that loop alone: a Stop or a walk ends the debt', async () => {
    for (const end of ['stop', 'walk'] as const) {
      const r = rig();
      Object.assign(r.on, { sneak: false, ahead: LAP });
      const calm = r.on.state;
      r.on.state = { ...calm, inCombat: true };
      r.drop.beforeLap('crypt', start, vi.fn());
      r.on.state = calm;
      if (end === 'stop') r.drop.letGo('you stopped it');
      else r.on.ahead = { ...STANDING, key: 'walk:9', steps: [step(LAND)] };
      await r.tick();
      r.on.ahead = STANDING;
      await r.tick();
      expect(r.judge).not.toHaveBeenCalled();
    }
  });

  it('starts the loop when the drop is not answered in time, said', async () => {
    const r = rig();
    const go = vi.fn();
    r.drop.beforeLap('crypt', start, go);
    await vi.advanceTimersByTimeAsync(tuning().drop.raftWaitMs - 1);
    expect(go).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(go).toHaveBeenCalledTimes(1);
    expect(r.notices).toContain(t('automation.drop.raftOverdue'));
  });

  it('starts nothing once stopped', async () => {
    const r = rig();
    const go = vi.fn();
    r.drop.beforeLap('crypt', start, go);
    await vi.advanceTimersByTimeAsync(0);
    // The control: the drop went, so the start was waiting on it.
    expect(r.sent).toHaveLength(1);
    expect(r.drop.holding).toBe(true);
    // Queued still, it is not sent once something else walks the character.
    expect(r.sent[0]!.stillWanted?.()).toBe(true);
    r.on.moving = true;
    expect(r.sent[0]!.stillWanted?.()).toBe(false);
    r.cancel.mockClear();
    r.drop.letGo('you stopped it');
    expect(r.drop.holding).toBe(false);
    // The drop still queued is taken back with it.
    expect(r.cancel).toHaveBeenCalledTimes(1);
    expect(r.notices).toContain(
      t('automation.drop.raftLoopOff', { loopName: 'crypt', reason: 'you stopped it' })
    );
    r.on.copies = 0;
    await r.tick();
    await vi.advanceTimersByTimeAsync(tuning().drop.raftWaitMs);
    expect(go).not.toHaveBeenCalled();
  });
});

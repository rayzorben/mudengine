/**
 * A boss loop waiting in a boss's room steps out next door and back in
 * (`BossKnock`): the server brings a room's own monster back only when a
 * player walks in (the user, 2026-12-28, Soul at the gemstone juggernaut).
 */
import { describe, expect, it, vi } from 'vitest';
import { t } from '../../app/i18n';
import { BossKnock } from '../BossKnock';
import { LoopRunner, type LoopPlanner } from '../LoopRunner';
import type { CharacterState } from '../../../shared/character';
import type { Loop } from '../../../shared/loops';
import type { NextDoor } from '../../../shared/world';
import { noticeLog } from './noticeLog';
import { planner, state, useLoopRunnerHarness } from './LoopRunner.harness';

useLoopRunnerHarness();

const boss: Loop = {
  name: 'Ring and boss',
  arriveAfter: 120,
  stops: [{ room: 'Arena' }, { room: 'Throne', every: 10_800 }]
};
const rooms: Record<string, string> = { Arena: '1/10', Throne: '1/12', Tunnel: '1/13' };
const OUT: NextDoor = { id: '1/13', name: 'Tunnel', way: 's' };

const flush = async (): Promise<void> => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

const withMonster = (): CharacterState => {
  const base = state();
  return {
    ...base,
    room: {
      ...base.room,
      occupants: [
        {
          name: 'gemstone juggernaut',
          kind: 'mob',
          disposition: null,
          uncertain: false,
          costly: 'never',
          charmed: false,
          petrified: false,
          hidden: false,
          free: false
        }
      ]
    }
  };
};

/** Starts the loop and walks it into the Throne, the boss killed four hours ago. */
async function atTheThrone(stepOut: LoopPlanner['stepOut']) {
  const where = { here: rooms.Arena ?? null };
  const log = noticeLog();
  const { planner: p, walked } = planner({
    roomOf: (stop) => rooms[stop.name] ?? null,
    hereNow: () => where.here,
    killedAt: async () => new Map([[1, Date.now() - 4 * 3_600_000]]),
    ...(stepOut === undefined ? {} : { stepOut })
  });
  const runner = new LoopRunner(p, { notice: log.notice });
  runner.start(boss, state());
  await flush();
  runner.onWalkEnded(true, null, state());
  vi.advanceTimersByTime(2_100);
  expect(walked.at(-1)).toBe('Throne');
  where.here = rooms.Throne ?? null;
  runner.onWalkEnded(true, null, state());
  return { runner, walked, where, notices: log.notices };
}

describe('a boss loop waiting in a boss room', () => {
  it('steps out next door and straight back in, and goes on when the wait is over', async () => {
    const { runner, walked, where, notices } = await atTheThrone((room) =>
      room === rooms.Throne ? OUT : null
    );
    vi.advanceTimersByTime(10_000);
    expect(walked.at(-1)).toBe('Tunnel');
    expect(notices).toContain(t('automation.loops.knocking', { room: 'Throne', out: 'Tunnel' }));
    // Next door: back in at once, and arriving back is no new arrival at a stop.
    where.here = OUT.id;
    runner.onWalkEnded(true, null, state());
    expect(walked.at(-1)).toBe('Throne');
    where.here = rooms.Throne ?? null;
    runner.onWalkEnded(true, null, state());
    expect(walked.slice(-2)).toEqual(['Tunnel', 'Throne']);
    // Said once a visit.
    vi.advanceTimersByTime(10_000);
    expect(walked.at(-1)).toBe('Tunnel');
    where.here = OUT.id;
    runner.onWalkEnded(true, null, state());
    where.here = rooms.Throne ?? null;
    runner.onWalkEnded(true, null, state());
    expect(notices.filter((line) => line.includes('Tunnel'))).toHaveLength(1);
    // The minute's wait runs out, each step out walked back in: on to the ring.
    for (let i = 0; i < 6 && walked.at(-1) !== 'Arena'; i++) {
      vi.advanceTimersByTime(10_000);
      if (walked.at(-1) !== 'Tunnel') continue;
      where.here = OUT.id;
      runner.onWalkEnded(true, null, state());
      where.here = rooms.Throne ?? null;
      runner.onWalkEnded(true, null, state());
    }
    await flush();
    const after = walked.length;
    expect(walked.at(-1)).toBe('Arena');
    vi.advanceTimersByTime(30_000);
    expect(walked).toHaveLength(after);
  });

  it('stands and waits where no room next door is given', async () => {
    const { walked } = await atTheThrone(undefined);
    vi.advanceTimersByTime(30_000);
    expect(walked.at(-1)).toBe('Throne');
    expect(walked).not.toContain('Tunnel');
  });

  it('stops stepping out once a monster is in the room', async () => {
    const { runner, walked, where } = await atTheThrone((room) =>
      room === rooms.Throne ? OUT : null
    );
    vi.advanceTimersByTime(10_000);
    expect(walked.at(-1)).toBe('Tunnel');
    where.here = OUT.id;
    runner.onWalkEnded(true, null, state());
    where.here = rooms.Throne ?? null;
    runner.onWalkEnded(true, null, state());
    const knocked = walked.length;
    runner.onCharacter(withMonster());
    vi.advanceTimersByTime(30_000);
    expect(walked).toHaveLength(knocked);
  });
});

describe('BossKnock', () => {
  /** A port that walks wherever it is asked, and moves the character there. */
  const fake = (start: string) => {
    const port = {
      clock: 0,
      at: start,
      walks: [] as string[],
      notices: [] as string[],
      held: false
    };
    const knock = new BossKnock({
      now: () => port.clock,
      here: () => port.at,
      held: () => port.held,
      walkTo: (room) => {
        port.walks.push(room);
        return { kind: 'walking' };
      },
      notice: (message) => port.notices.push(message)
    });
    return { port, knock };
  };

  it('steps out only once the clock is up, then back in from next door', () => {
    const { port, knock } = fake('1/12');
    knock.begin('1/12', 'Throne', OUT, 100_000);
    port.clock = 90_000;
    knock.tick();
    expect(port.walks).toEqual([]);
    port.clock = 100_000;
    knock.tick();
    expect(port.walks).toEqual(['1/13']);
    expect(knock.walking).toBe(true);
    // Next door: the end of that walk is the walk back in.
    port.at = '1/13';
    expect(knock.ended(true, '', false)).toBe('knocking');
    expect(port.walks).toEqual(['1/13', '1/12']);
    port.at = '1/12';
    expect(knock.ended(true, '', false)).toBe('in');
    // Not out again until the interval has passed, and said once.
    port.clock = 102_000;
    knock.tick();
    expect(port.walks).toHaveLength(2);
    port.clock = 110_000;
    knock.tick();
    expect(port.walks.at(-1)).toBe('1/13');
    expect(port.notices).toHaveLength(1);
    knock.forget();
  });

  it('waits while held, and walks again after something else took the walker', () => {
    const { port, knock } = fake('1/12');
    knock.begin('1/12', 'Throne', OUT, 0);
    port.held = true;
    knock.tick();
    expect(port.walks).toEqual([]);
    port.held = false;
    knock.tick();
    expect(port.walks).toEqual(['1/13']);
    knock.interrupted();
    port.at = '1/13';
    knock.tick();
    expect(port.walks).toEqual(['1/13', '1/12']);
    knock.forget();
  });

  it('ends the knock in any other room, and says a room with nothing next door', () => {
    const { port, knock } = fake('9/9');
    knock.begin('1/12', 'Throne', OUT, 0);
    knock.tick();
    port.at = '1/12';
    knock.tick();
    expect(port.walks).toEqual([]);
    knock.begin('1/12', 'Throne', null, 0);
    expect(port.notices).toEqual([t('automation.loops.knockNone', { room: 'Throne' })]);
  });
});

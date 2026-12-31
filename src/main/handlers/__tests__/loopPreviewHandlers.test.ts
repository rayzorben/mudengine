import { describe, expect, it } from 'vitest';

import { EMPTY_CHARACTER } from '../../../shared/character';
import { Invoke } from '../../../shared/ipc';
import type { LoopJoin, LoopLap } from '../../../shared/movement';
import type { Route, WorldRoom } from '../../../shared/world';
import { handleLoopPreview, type LoopPreviewSession } from '../loopPreviewHandlers';

const leg = (from: string, to: string): Route =>
  ({ steps: [{ from, to, command: 'e', direction: 'e' }], cost: 1, blocked: false }) as Route;
const loop = (over: object = {}) => ({
  name: 'Ropers',
  stops: ['Cavern 1/2', 'Cavern 1/3', 'Cavern 1/4'],
  ...over
});

function session(over: Partial<LoopPreviewSession> = {}): LoopPreviewSession {
  return {
    character: { room: { ...EMPTY_CHARACTER.room, map: 1, number: 1 } },
    loopNamed: () => undefined,
    leg,
    loops: {
      joining: () => ({ stop: 0, standing: false }),
      stopRoom: (_loop, stop) => `1/${stop + 2}`,
      legKind: () => 'walk'
    },
    ...over
  };
}

function asked(manager: LoopPreviewSession | undefined) {
  const handlers = new Map<string, (...args: unknown[]) => unknown>();
  handleLoopPreview({
    transport: { handle: ((channel: string, on: never) => handlers.set(channel, on)) as never },
    placed: () => Promise.resolve(manager),
    room: (_id, room) => ({ map: 1, room: Number(room.split('/')[1]) }) as WorldRoom,
    // As the client answers one: the session's own lap leg, kept, quick or off this thread.
    lapLeg: (_id, from, to) => manager?.leg(from, to, { kind: 'lap' }) ?? 'no session'
  });
  return {
    join: (value: unknown) =>
      handlers.get(Invoke.loopJoin)!(0, 'festus', value) as Promise<LoopJoin>,
    lap: (value: unknown) =>
      handlers.get(Invoke.loopLap)!(0, 'festus', value) as Promise<LoopLap | null>
  };
}

describe('a loop shown before it starts', () => {
  it('answers the first stop and the leg there', async () => {
    const join = await asked(session()).join(loop());
    expect(join).toMatchObject({ joins: { room: 2 }, route: leg('1/1', '1/2') });
  });

  it('plans the whole lap, each stop at its step, round to the first', async () => {
    const lap = await asked(session()).lap(loop());
    expect(lap?.steps.map((step) => step.to)).toEqual(['1/3', '1/4', '1/2']);
    expect(lap?.stops).toEqual([
      { place: 1, at: 0 },
      { place: 2, at: 1 },
      { place: 3, at: 2 }
    ]);
    expect(lap?.broken).toBeNull();
  });

  it('plans there and back from the first stop to the last', async () => {
    const lap = await asked(session()).lap(loop({ bounce: true }));
    expect(lap?.steps.map((step) => step.to)).toEqual(['1/3', '1/4']);
    expect(lap?.bounce).toBe(true);
  });

  it('stops at a stop it cannot reach, and says which and why', async () => {
    const lap = await asked(
      session({ leg: (from, to) => (to === '1/4' ? 'The gate is shut.' : leg(from, to)) })
    ).lap(loop());
    expect(lap?.steps.map((step) => step.to)).toEqual(['1/3']);
    expect(lap?.broken).toEqual({ place: 3, reason: 'The gate is shut.' });
  });

  it('stops planning a lap once another is asked for', async () => {
    let plans = 0;
    const { lap } = asked(
      session({
        leg: (from, to) => {
          plans += 1;
          return leg(from, to);
        }
      })
    );
    const [older, newer] = await Promise.all([lap(loop()), lap(loop())]);
    expect(older).toBeNull();
    expect(newer?.steps).toHaveLength(3);
    expect(plans).toBe(3);
  });

  it('answers nothing for no session or a loop it cannot read', async () => {
    expect(await asked(undefined).lap(loop())).toBeNull();
    expect(await asked(session()).lap({ name: 4 })).toBeNull();
    expect(await asked(session()).join('No such loop')).toHaveProperty('refused');
  });
});

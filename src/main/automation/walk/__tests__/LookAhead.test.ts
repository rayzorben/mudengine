import { describe, expect, it, vi } from 'vitest';

import type { Walker } from '../../Walker';
import type { StepLook } from '../LookAhead';
import type { CharacterState, Room } from '../../../../shared/character';
import { DEFAULT_INTERNAL } from '../../../../shared/internal';
import {
  at,
  configWith,
  moves,
  ROUTE,
  routeOf,
  settle,
  stepOf,
  turn,
  useRigs,
  wire
} from './walking';

const rigOn = useRigs();
const PEEK_MS = DEFAULT_INTERNAL.tuning.rest.peekMs;

/** `state` with the look `direction` answered now by a room under `light`. */
const lookedInto = (
  state: CharacterState,
  direction: 'e' | 'n',
  light: Room['light'] = null
): CharacterState => ({
  ...state,
  peeked: { direction, room: { ...at(null, null).room, name: 'Next Door', light }, at: Date.now() }
});

/** The server's refusal of the look. */
const refuse = (walker: Walker, groups: Record<string, string> = {}): void =>
  walker.onBlock(wire('peek-failed', groups));

/** A walker whose state is the test's to move, looking ahead with `look`. */
const looking = (look: StepLook, route = ROUTE, config = configWith({})) => {
  let now = at(1, 1);
  const seen: Array<Room | null> = [];
  const made = rigOn({ stateNow: () => now }, config);
  made.walker.start(route, now, {
    lookAhead: (step, room) => {
      seen.push(room);
      return look(step, room);
    }
  });
  settle();
  const push = (state: CharacterState): void => {
    now = state;
    made.walker.onCharacter(state);
    settle();
  };
  return { ...made, seen, push, state: () => now };
};

describe('looking into the room ahead', () => {
  it('looks before each step, and steps once the room is read', () => {
    const { sent, push, state, seen } = looking(() => null);
    expect(moves(sent)).toEqual(['l e']);
    push(lookedInto(state(), 'e'));
    expect(moves(sent)).toEqual(['l e', 'e']);
    // The answer to the first look is not the second's.
    push({ ...at(1, 2), peeked: state().peeked });
    expect(moves(sent)).toEqual(['l e', 'e', 'l e']);
    expect(seen).toHaveLength(1);
  });

  it('ends the walk short of a room the asker will not enter', () => {
    const { sent, push, state, ends } = looking(() => 'the gravedigger is there');
    push(lookedInto(state(), 'e'));
    expect(moves(sent)).toEqual(['l e']);
    expect(ends).toEqual([[false, 'the gravedigger is there']]);
  });

  it('hands a dark room, a refused look and one never answered over as unseen', () => {
    const dark = looking(() => 'unseen');
    dark.push(lookedInto(dark.state(), 'e', 'very dark'));
    expect(dark.seen).toEqual([null]);

    const refused = looking(() => 'unseen');
    refuse(refused.walker, { direction: 'east' });
    expect(refused.seen).toEqual([null]);

    const silent = looking(() => 'unseen');
    expect(moves(silent.sent)).toEqual(['l e']);
    vi.advanceTimersByTime(PEEK_MS);
    turn();
    expect(silent.seen).toEqual([null]);
    expect(silent.ends).toHaveLength(1);
  });

  it('reads a way no direction names as unseen, after the walk has started', () => {
    const portal = routeOf(stepOf(1, 2, 'e', { direction: 'portal', command: 'go path' }));
    const { sent, seen, ends } = looking(() => 'unseen', portal);
    expect(seen).toEqual([null]);
    expect(moves(sent)).toEqual([]);
    expect(ends).toEqual([[false, 'unseen']]);
  });

  it('opens a shut door, then looks again before going through it', () => {
    const door = routeOf(stepOf(1, 2, 'e'));
    const config = configWith({ movement: { openDoors: true } });
    const { walker, sent, seen } = looking(() => null, door, config);
    refuse(walker, { barrier: 'door' });
    vi.advanceTimersByTime(200);
    expect(seen).toEqual([]);
    expect(moves(sent)).toEqual(['l e', 'e']);
    walker.onBlock(wire('direction-failed', { barrier: 'door' }));
    vi.advanceTimersByTime(200);
    expect(moves(sent)).toEqual(['l e', 'e', 'open e']);
    walker.onBlock(wire('door-changed', { barrier: 'door', state: 'open' }));
    vi.advanceTimersByTime(200);
    expect(moves(sent)).toEqual(['l e', 'e', 'open e', 'l e']);
  });

  it('walks at a hidden exit not found yet, so it is searched for', () => {
    const requirement = { kind: 'hidden', raw: 'Hidden/Searchable', searchable: true } as const;
    const { walker, sent, seen } = looking(
      () => 'unseen',
      routeOf(stepOf(1, 2, 'e', { requirement }))
    );
    refuse(walker, { direction: 'east' });
    vi.advanceTimersByTime(200);
    expect(seen).toEqual([]);
    expect(moves(sent)).toEqual(['l e', 'e']);
  });

  /* The two asked again behind each other would never step. */
  it('sneaks once after the look, and steps whether or not the sn is answered', () => {
    const sneaking = configWith({ movement: { sneak: true } });
    const heard = looking(() => null, ROUTE, sneaking);
    heard.push(lookedInto(heard.state(), 'e'));
    expect(moves(heard.sent)).toEqual(['l e', 'sn']);
    heard.walker.onBlock(wire('user-sneak-initiate'));
    settle();
    expect(moves(heard.sent)).toEqual(['l e', 'sn', 'e']);

    const silent = looking(() => null, ROUTE, sneaking);
    silent.push(lookedInto(silent.state(), 'e'));
    vi.advanceTimersByTime(DEFAULT_INTERNAL.tuning.walk.sneakAnswerMs);
    turn();
    settle();
    expect(moves(silent.sent)).toEqual(['l e', 'sn', 'e']);
  });
});

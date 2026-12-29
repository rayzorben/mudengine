/**
 * The step after a trap, and the party ahead of one (`TrapReads`,
 * `TrapMembers`). From Yang's and Rayzor's logs of 2026-12-28 on Omniverse:
 * two steps with a 200-damage trap each, 3/651 to 3/656 to 3/657.
 */
import { describe, expect, it, vi } from 'vitest';

import { t } from '../../../app/i18n';
import { partyMember, type CharacterState, type PartyMember } from '../../../../shared/character';
import { DEFAULT_INTERNAL } from '../../../../shared/internal';
import { classifyOccupant } from '../../../../shared/mobs';
import type { RouteStep } from '../../../../shared/world';
import { at, configWith, hurt, moves, routeOf, stepOf, useRigs, wire, type Rig } from './walking';

const { followSettleMs, holdMs, trapReadMs } = DEFAULT_INTERNAL.tuning.walk;
const walkerOn = useRigs();

const CONFIG = configWith({ health: { restBelow: 0, restBeforeTraps: 0.45 } });
const TRAP: Partial<RouteStep> = {
  requirement: { kind: 'trap', raw: 'Trap, 200 damage', damage: 200 }
};
const TUNNEL = routeOf(
  stepOf(651, 656, 'w', { ...TRAP, name: 'Darkened Tunnel' }),
  stepOf(656, 657, 'w', { ...TRAP, name: 'Ancient Ruin, Intersection' })
);

const rayzor = (health: number, over: Partial<PartyMember> = {}): PartyMember =>
  partyMember('Rayzor', {
    health,
    vitals: { hp: Math.round(health * 200), hpMax: 200, mana: null, manaMax: null },
    ...over
  });

/** Yang in `room` at `hp` of 336, leading `members`, who all stand in the room. */
function yang(room: number, hp: number, ...members: PartyMember[]): CharacterState {
  const who = classifyOccupant('Rayzor', { players: new Set(['rayzor']), mob: () => undefined });
  const state = hurt(at(1, room, { name: 'Yang' }), hp, 336);
  return {
    ...state,
    room: { ...state.room, occupants: members.length > 0 ? [who] : [] },
    party: { ...state.party, following: null, members }
  };
}

/** A walk through the tunnel, reading `now.state` when it asks. */
function walking(state: CharacterState): Rig & { now: { state: CharacterState } } {
  const now = { state };
  return { ...walkerOn({ stateNow: () => now.state }, CONFIG), now };
}

/** The room block of the landing, with the health from before the trap still read. */
function land(walk: ReturnType<typeof walking>, stale: CharacterState): void {
  walk.now.state = stale;
  walk.walker.onCharacter(stale);
}

/** The prompt, and the state it leaves. */
function prompt(walk: ReturnType<typeof walking>, state: CharacterState): void {
  walk.walker.onBlock(wire('status-line'));
  walk.now.state = state;
  walk.walker.onCharacter(state);
}

describe('the step after a trap', () => {
  it('waits for the health the trap left, and rests before the second one', () => {
    const walk = walking(yang(651, 336));
    walk.walker.start(TUNNEL, walk.now.state);
    expect(moves(walk.sent)).toEqual(['w']);
    land(walk, yang(656, 336));
    expect(moves(walk.sent)).toEqual(['w']);
    prompt(walk, yang(656, 213));
    vi.advanceTimersByTime(followSettleMs + holdMs);
    expect(moves(walk.sent)).toEqual(['w']);
    expect(walk.walker.progress.hold).toBe('trap');
    expect(walk.walker.restingFor).toBe(336);
  });

  it('walks on once the prompt says the trap took nothing that matters', () => {
    const walk = walking(yang(651, 336));
    walk.walker.start(TUNNEL, walk.now.state);
    land(walk, yang(656, 336));
    prompt(walk, yang(656, 336));
    vi.advanceTimersByTime(followSettleMs);
    expect(moves(walk.sent)).toEqual(['w', 'w']);
  });

  it('asks for the party list and reads it before the next step', () => {
    const walk = walking(yang(651, 336, rayzor(1)));
    walk.walker.start(TUNNEL, walk.now.state);
    land(walk, yang(656, 336, rayzor(1)));
    prompt(walk, yang(656, 336, rayzor(1)));
    vi.advanceTimersByTime(followSettleMs);
    expect(moves(walk.sent)).toEqual(['w', 'party']);
    // The rows are read by the prompt behind them.
    walk.walker.onBlock(wire('party-roster'));
    vi.advanceTimersByTime(followSettleMs);
    expect(moves(walk.sent)).toEqual(['w', 'party']);
    prompt(walk, yang(656, 336, rayzor(0.55)));
    vi.advanceTimersByTime(followSettleMs);
    expect(moves(walk.sent)).toEqual(['w', 'party']);
    expect(walk.walker.progress.hold).toBe('trap');
    expect(walk.notices).toContain(
      t('automation.walk.trapPartyHolding', {
        who: 'Rayzor (110/200)',
        stepName: 'Ancient Ruin, Intersection',
        damage: 200
      })
    );
    walk.now.state = yang(656, 336, rayzor(1));
    vi.advanceTimersByTime(holdMs);
    expect(moves(walk.sent)).toEqual(['w', 'party', 'w']);
  });

  it('asks for the party list where a fight met the landing, and an old landing is not called unread', () => {
    const rest = routeOf(TUNNEL.steps[1]!);
    const now = { state: yang(651, 336, rayzor(1)) };
    const walk = walkerOn(
      {
        stateNow: () => now.state,
        replan: () => rest,
        combatOn: () => true,
        willFight: () => true
      },
      CONFIG
    );
    walk.walker.start(TUNNEL, now.state);
    now.state = { ...yang(656, 336, rayzor(1)), inCombat: true };
    walk.walker.onCharacter(now.state);
    expect(walk.walker.progress.hold).toBe('fight');
    vi.advanceTimersByTime(trapReadMs * 2);
    now.state = yang(656, 336, rayzor(1));
    walk.walker.onCharacter(now.state);
    vi.advanceTimersByTime(followSettleMs);
    expect(moves(walk.sent)).toEqual(['w', 'party']);
    expect(walk.notices).not.toContain(t('automation.walk.trapUnread'));
  });

  it('walks on by the figures it has when no answer comes, and says so', () => {
    const walk = walking(yang(651, 336));
    walk.walker.start(TUNNEL, walk.now.state);
    land(walk, yang(656, 336));
    vi.advanceTimersByTime(trapReadMs - followSettleMs);
    expect(moves(walk.sent)).toEqual(['w']);
    vi.advanceTimersByTime(followSettleMs * 2);
    expect(moves(walk.sent)).toEqual(['w', 'w']);
    expect(walk.notices).toContain(t('automation.walk.trapUnread'));
  });
});

describe('a trap ahead of a party', () => {
  it('waits for a member it could kill, past the party wait, then walks on', () => {
    const walk = walking(yang(651, 336, rayzor(0.94)));
    walk.walker.start(TUNNEL, walk.now.state);
    expect(walk.walker.progress.hold).toBe('trap');
    // Nothing for this character to rest to: its own bar is full.
    expect(walk.walker.restingFor).toBeNull();
    // What `ParWhileWaiting` asks the party list on.
    expect(walk.walker.waitsOnMember).toBe(true);
    vi.advanceTimersByTime(CONFIG.party.waitMinutes * 60_000 + holdMs);
    expect(moves(walk.sent)).toEqual([]);
    walk.now.state = yang(651, 336, rayzor(1));
    vi.advanceTimersByTime(holdMs);
    expect(moves(walk.sent)).toEqual(['w']);
    expect(walk.walker.waitsOnMember).toBe(false);
    const ended = { who: 'Rayzor', stepName: 'Darkened Tunnel' };
    expect(walk.notices).toContain(t('automation.walk.trapPartyResumed', ended));
  });

  it('gives a walk started again there its whole wait', () => {
    const big = rayzor(0.5, { vitals: { hp: 250, hpMax: 500, mana: null, manaMax: null } });
    const walk = walking(yang(651, 336, big));
    walk.walker.start(TUNNEL, walk.now.state);
    walk.walker.stop('stopped');
    vi.advanceTimersByTime(CONFIG.party.waitMinutes * 60_000 * 2);
    walk.walker.start(TUNNEL, walk.now.state);
    expect(walk.walker.progress.hold).toBe('trap');
    expect(moves(walk.sent)).toEqual([]);
  });

  it('holds nobody on a walk out of a fight', () => {
    const state = { ...yang(651, 336, rayzor(0.5)), inCombat: true };
    const walk = walking(state);
    walk.walker.start(TUNNEL, state, { resumeAfterFight: false });
    expect(moves(walk.sent)).toEqual(['w']);
  });

  it('gives up after the party wait on a member the trap would only hurt', () => {
    const big = rayzor(0.5, { vitals: { hp: 250, hpMax: 500, mana: null, manaMax: null } });
    const walk = walking(yang(651, 336, big));
    walk.walker.start(TUNNEL, walk.now.state);
    vi.advanceTimersByTime(CONFIG.party.waitMinutes * 60_000 - holdMs);
    expect(moves(walk.sent)).not.toContain('w');
    vi.advanceTimersByTime(holdMs * 2);
    expect(moves(walk.sent)).toContain('w');
    const ended = { who: 'Rayzor (250/500)', stepName: 'Darkened Tunnel', damage: 200, minutes: 2 };
    expect(walk.notices).toContain(t('automation.walk.trapPartyGaveUp', ended));
    expect(walk.notices).not.toContain(t('automation.walk.trapResumed', ended));
  });

  it('waits for nobody whose maximum is unread, nor while following', () => {
    const unread = walking(yang(651, 336, rayzor(0.2, { vitals: null })));
    unread.walker.start(TUNNEL, unread.now.state);
    expect(moves(unread.sent)).toEqual(['w']);
    const state = yang(651, 336, rayzor(0.2));
    const following = walking({ ...state, party: { ...state.party, following: 'Hog' } });
    following.walker.start(TUNNEL, following.now.state);
    expect(moves(following.sent)).toEqual(['w']);
  });
});

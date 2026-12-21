import { describe, expect, it, vi } from 'vitest';

import { t } from '../../../app/i18n';
import type { Route } from '../../../../shared/world';
import { at, moves, routeOf, stepOf, useRigs, wire } from './walking';

/*
 * A loop's way that starts with `sys go sil`, walked out of a fight nothing
 * will fight. Stock MajorMUD answers `You may not be in autocombat when you
 * do that.` while the attack is on (Soul, OCI, 2026-12-21 04:01:58 UTC).
 * Each test is red under the mutation named beside it.
 */

const walkerOn = useRigs();

const SYS_GO: Route = routeOf(
  stepOf(1, 2, 'e', {
    direction: 'portal',
    command: 'sys go sil',
    name: 'Temple, Halls of the Dead'
  })
);

const fighting = at(1, 1, { inCombat: true });

describe('a teleport step and the attack', () => {
  // Mutant: `before` returning at once, so the step goes with the attack on.
  it('sends break ahead of the teleport while the attack is on', () => {
    const { walker, sent, kindOf } = walkerOn({ stateNow: () => fighting });
    expect(walker.start(SYS_GO, fighting)).toBeNull();
    vi.advanceTimersByTime(50);
    expect(moves(sent)).toEqual(['break', 'sys go sil']);
    expect(kindOf(t('automation.walk.teleportBreak', { command: 'sys go sil' }))).toBe(
      'walk-teleport-break'
    );
  });

  // Mutant: `fightIsRunning` dropped from `before`, so every teleport is broken first.
  it('sends the teleport alone out of a fight', () => {
    const { walker, sent } = walkerOn({ stateNow: () => at(1, 1) });
    walker.start(SYS_GO, at(1, 1));
    vi.advanceTimersByTime(50);
    expect(moves(sent)).toEqual(['sys go sil']);
  });

  // Mutant: the `teleports` test dropped, so an exit out of a fight is broken first.
  it('sends no break ahead of an exit out of a fight', () => {
    const { walker, sent } = walkerOn({ stateNow: () => fighting });
    walker.start(routeOf(stepOf(1, 2, 'e')), fighting);
    vi.advanceTimersByTime(50);
    expect(moves(sent)).toEqual(['e']);
  });

  // Mutant: `refused` returning at once, so the walk waits out the step's deadline.
  it('answers the refusal with break and the teleport again, once a step', () => {
    const { walker, sent, notices } = walkerOn({ stateNow: () => at(1, 1) });
    walker.start(SYS_GO, at(1, 1));
    vi.advanceTimersByTime(50);
    expect(moves(sent)).toEqual(['sys go sil']);

    walker.onBlock(wire('autocombat-refused'), 'sys go sil');
    vi.advanceTimersByTime(50);
    expect(moves(sent)).toEqual(['sys go sil', 'break', 'sys go sil']);
    expect(notices).toContain(t('automation.walk.teleportBreakRefused', { command: 'sys go sil' }));

    // A second refusal of the same step is said and left to the step's deadline.
    walker.onBlock(wire('autocombat-refused'), 'sys go sil');
    vi.advanceTimersByTime(50);
    expect(moves(sent)).toEqual(['sys go sil', 'break', 'sys go sil']);
    expect(notices).toContain(t('automation.walk.teleportBreakAgain', { command: 'sys go sil' }));
    expect(walker.walking).toBe(true);
  });

  // Mutant: `echo.since.answers` dropped, so another command's refusal spends the step's retry.
  it('leaves a refusal that answers another command echoed after the step', () => {
    const { walker, sent, notices } = walkerOn({ stateNow: () => at(1, 1) });
    walker.start(SYS_GO, at(1, 1));
    vi.advanceTimersByTime(50);
    // The realm echoes the step, then a cast the player typed behind it.
    walker.onBlock(wire('status-line'), 'sys go sil');
    walker.onBlock({ ...wire('status-line'), text: 'c mana storm' }, 'c mana storm');
    walker.onBlock(wire('autocombat-refused'), 'c mana storm');
    vi.advanceTimersByTime(50);
    expect(moves(sent)).toEqual(['sys go sil']);
    expect(notices).not.toContain(
      t('automation.walk.teleportBreakRefused', { command: 'sys go sil' })
    );
    // Positive control: the step's own refusal is still answered.
    walker.onBlock(wire('autocombat-refused'), 'sys go sil');
    vi.advanceTimersByTime(50);
    expect(moves(sent)).toEqual(['sys go sil', 'break', 'sys go sil']);
  });
});

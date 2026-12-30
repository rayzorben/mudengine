import { describe, expect, it, vi } from 'vitest';

import { t } from '../../../app/i18n';
import { blockOf } from '../../../../shared/__tests__/blocks';
import type { Direction, Route, RoomId } from '../../../../shared/world';
import type { RereadState } from '../../RoomReread';
import { at, CONFIG, configWith, hurt, moves, routeOf, settle, stepOf, useRigs } from './walking';

/*
 * `There is no exit in that direction!` read against the room printed after it
 * (the user, 2026-12-30). Jeroboam stood in the Halls of the Dead with the
 * client reading Graveyard 1/830, and `s`, `n` and `e` were each written down
 * as exits the game refuses (`2026-12-30_09-16-05_jeroboam.mudcap.jsonl`,
 * t=62271 to 62746).
 */

const walkerOn = useRigs();

const SOUTH: Route = routeOf(stepOf(1, 2, 's'), stepOf(2, 3, 's'));
const ONWARD: Route = routeOf(stepOf(9, 3, 'u'));

const refusal = () =>
  blockOf('direction-failed', 'There is no exit in that direction!', {}, Date.now());

function refusedStep(pending = 1, route: Route = SOUTH) {
  let look: RereadState = 'waiting';
  let owed = 0;
  const blamed: Array<[RoomId, Direction | 'portal']> = [];
  const made = walkerOn({
    refusalLook: () => look,
    pendingMoves: () => owed,
    refused: (from, direction) => blamed.push([from, direction]),
    replan: () => ONWARD,
    willFight: () => true
  });
  made.walker.start(route, at(1, 1));
  settle();
  expect(moves(made.sent)).toEqual(['s']);
  owed = pending;
  made.walker.onBlock(refusal());
  owed = 0;
  return { ...made, blamed, answer: (state: RereadState) => (look = state) };
}

describe('a refused direction', () => {
  it('blames nothing until the room is printed, then blames the exit of the same room', () => {
    const { walker, blamed, answer } = refusedStep();
    walker.onCharacter(at(1, 1));
    vi.advanceTimersByTime(3_000);
    expect(blamed).toEqual([]);
    expect(walker.progress.status).toBe('walking');

    answer('answered');
    walker.onCharacter(at(1, 1));
    expect(blamed).toEqual([['1/1', 's']]);
    expect(walker.progress.reason).toBe(t('automation.walk.reasonRefused', { command: 's' }));
  });

  it('plans on from another room, and blames nothing', () => {
    const { walker, sent, notices, blamed, answer } = refusedStep();
    answer('answered');
    walker.onCharacter(at(1, 9));
    expect(notices).toContain(
      t('automation.walk.refusedElsewhere', { command: 's', roomName: '1/9' })
    );
    settle();
    expect(blamed).toEqual([]);
    expect(walker.progress.status).toBe('walking');
    expect(moves(sent)).toEqual(['s', 'u']);
  });

  it('stops and blames nothing where no room comes', () => {
    const { walker, blamed, answer } = refusedStep();
    answer('lapsed');
    walker.onCharacter(at(1, 1));
    expect(blamed).toEqual([]);
    expect(walker.progress.status).toBe('stopped');
  });

  it('plans again, blaming nothing, where another move may be the one refused', () => {
    const { walker, blamed, answer } = refusedStep(2);
    expect(walker.progress.status).toBe('walking');
    answer('answered');
    walker.onCharacter(at(1, 1));
    expect(blamed).toEqual([]);
    expect(walker.progress.status).toBe('walking');
  });
});

describe('what comes in during the wait for the room', () => {
  const HIDDEN: Route = routeOf(
    stepOf(1, 2, 's', { requirement: { raw: '', kind: 'hidden', searchable: true } })
  );

  it('leaves a fight to its hold, and sends nothing into it', () => {
    const { walker, sent, answer } = refusedStep(1, HIDDEN);
    walker.onCharacter(at(1, 1, { inCombat: true }));
    answer('answered');
    walker.onCharacter(at(1, 1, { inCombat: true }));
    vi.advanceTimersByTime(3_000);
    expect(walker.progress.hold).toBe('fight');
    expect(moves(sent)).toEqual(['s']);

    walker.onCharacter(at(1, 1));
    vi.advanceTimersByTime(3_000);
    expect(walker.progress.status).toBe('walking');
    expect(moves(sent)).toEqual(['s', 's']);
    // The refusal before the fight is not read against the step sent after it.
    walker.onCharacter(at(1, 1));
    vi.advanceTimersByTime(1_000);
    expect(moves(sent)).toEqual(['s', 's']);
  });

  it('leaves the refusal behind when the fight is followed by a rest', () => {
    let look: RereadState = 'waiting';
    let owed = 0;
    const { health } = CONFIG;
    const { walker, sent } = walkerOn(
      { refusalLook: () => look, pendingMoves: () => owed, willFight: () => true },
      configWith({ health: { ...health, restBelow: 0.5, restTo: 0.9 } })
    );
    walker.start(HIDDEN, at(1, 1));
    settle();
    owed = 1;
    walker.onBlock(refusal());
    owed = 0;
    walker.onCharacter(at(1, 1, { inCombat: true }));
    look = 'answered';
    walker.onCharacter(hurt(at(1, 1), 20));
    vi.advanceTimersByTime(3_000);
    walker.onCharacter(hurt(at(1, 1), 21));
    vi.advanceTimersByTime(3_000);
    expect(walker.progress.hold).toBe('health');
    expect(moves(sent)).toEqual(['s']);
  });

  it('keeps the wait after an escape', () => {
    const { walker, sent, answer } = refusedStep();
    walker.noteEscaped();
    answer('answered');
    walker.onCharacter(at(1, 9));
    vi.advanceTimersByTime(500);
    expect(walker.progress.hold).toBe('fight');
    expect(moves(sent)).toEqual(['s']);
  });

  it('searches for a hidden exit though no room came', () => {
    const { walker, sent, answer } = refusedStep(1, HIDDEN);
    answer('lapsed');
    walker.onCharacter(at(1, 1));
    settle();
    expect(walker.progress.status).toBe('walking');
    expect(moves(sent)).toEqual(['s', 'search s']);
  });
});

describe('a step queued when another move goes out', () => {
  // t=51909 to 52093: `sys go sil` went out ahead of the lap's queued `s`.
  it('is not sent behind it, and the walk plans from where that move lands', () => {
    let owed = 0;
    let now = at(1, 1);
    const { walker, queue, sent, kinds } = walkerOn({
      pendingMoves: () => owed,
      stateNow: () => now,
      replan: () => ONWARD
    });
    queue.noteTyping(true); // The step waits, whatever holds it.
    walker.start(SOUTH, now);
    owed = 1;
    queue.noteTyping(false);
    vi.advanceTimersByTime(3_000);
    expect(moves(sent)).toEqual([]);
    expect(kinds).toContain('walk-step-overtaken');
    expect(walker.progress.status).toBe('walking');

    owed = 0;
    now = at(1, 9);
    walker.onCharacter(now);
    vi.advanceTimersByTime(3_000);
    expect(moves(sent)).toEqual(['u']);
  });

  // Main held past the pacing gap: the walk's own offer sends the other move first.
  it('is asked again where it was dropped inside its own offer', () => {
    let owed = 0;
    const now = at(1, 1);
    const { walker, queue, sent } = walkerOn(
      { pendingMoves: () => owed, stateNow: () => now },
      { ...CONFIG, pacing: { ...CONFIG.pacing, minGapMs: 350 } }
    );
    queue.enqueue({ command: 'l', priority: 'user' });
    queue.enqueue({ command: 'sys go sil', priority: 'user', onSent: () => (owed = 1) });
    vi.setSystemTime(Date.now() + 400);
    walker.start(SOUTH, now);
    expect(sent).toEqual(['l', 'sys go sil']);
    owed = 0;
    vi.advanceTimersByTime(3_000);
    expect(moves(sent)).toEqual(['l', 'sys go sil', 's']);
  });

  it('is sent once that move is refused', () => {
    let owed = 0;
    const now = at(1, 1);
    const { walker, queue, sent } = walkerOn({ pendingMoves: () => owed, stateNow: () => now });
    queue.noteTyping(true);
    walker.start(SOUTH, now);
    owed = 1;
    queue.noteTyping(false);
    vi.advanceTimersByTime(2_000);
    owed = 0;
    vi.advanceTimersByTime(3_000);
    expect(moves(sent)).toEqual(['s']);
  });
});

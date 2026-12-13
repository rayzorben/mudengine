/**
 * Helpers for the Walker tests.
 */
import { afterEach, beforeEach } from 'vitest';
import { CommandQueue } from '../CommandQueue';
import { Walker } from '../Walker';
import type { WalkerEvents } from '../walk/ports';
import { CONFIG as config, useRigs, type Rig } from '../walk/__tests__/walking';
import { type CharacterState } from '../../../shared/character';
import type { Block } from '../../../shared/blocks';
import { DEFAULT_INTERNAL } from '../../../shared/internal';

export const TUNING = DEFAULT_INTERNAL.tuning;

/**
 * The walk's nudge, as it appears in `sent`: one bare Enter to make the server
 * say something after a command has gone unanswered for `walk.nudgeAfterMs`.
 *
 * Spelled out in the assertions rather than filtered away, because "one per
 * command sent" is a claim, and a test that tolerated any number of them would
 * be blind to a runaway exactly where a door ladder sends the most commands.
 */
export const NUDGE = '';

export const block = (type: string, groups: Record<string, string> = {}): Block =>
  ({
    type,
    domain: 'movement',
    raw: '',
    plain: '',
    groups,
    confidence: 1,
    at: 0
  }) as unknown as Block;

export let sent: string[];
export let notices: string[];
export let queue: CommandQueue;
export let walker: Walker;
export let kindOf: Rig['kindOf'];
export let decisionOf: Rig['decisionOf'];

/*
 * The shared rig, read through this file's own variables: a test swaps
 * `sent` for a fresh array and `walker` for one built its own way, so the
 * queue sends into whichever `sent` is current and the `walker` standing at
 * the end is disposed with the rig's.
 */
export const walkerOn = useRigs();

/* A walker with sneak on, reading the world through `now` when given, and any other events. */
export const sneaking = (now?: () => CharacterState, events: WalkerEvents = {}): Walker =>
  new Walker({ ...config, movement: { ...config.movement, sneak: true } }, queue, {
    notice: (m) => notices.push(m),
    ...(now === undefined ? {} : { stateNow: now }),
    ...events
  });

/** The hooks every Walker test file runs under. */
export function useWalkerHarness(): void {
  beforeEach(() => {
    ({ sent, notices, queue, walker, kindOf, decisionOf } = walkerOn({}, config, (command) =>
      sent.push(command)
    ));
  });
  afterEach(() => walker.dispose());
}

/** Replaces `walker` for the rest of a test; a test file cannot assign an import. */
export function setWalker(value: typeof walker): void {
  walker = value;
}

/** Replaces `sent` for the rest of a test; a test file cannot assign an import. */
export function setSent(value: typeof sent): void {
  sent = value;
}

import { beforeEach, describe, expect, it } from 'vitest';

import { SELF_LOOK_KEY, SelfLook } from '../SelfLook';
import { DEFAULT_INTERNAL } from '../../../shared/internal';
import type { Intent, Offered } from '../CommandQueue';
import { EMPTY_CHARACTER, type CharacterState } from '../../../shared/character';

/* Todo 20261019-0931-01: `l <name>` once on the way in, for the portrait. */
describe('looking at yourself on the way in', () => {
  let offered: Intent[];
  let notices: string[];
  let on: boolean;
  let answer: Offered;
  let look: SelfLook;
  let now: number;

  const IN: CharacterState = { ...structuredClone(EMPTY_CHARACTER), phase: 'in-game' };
  const NAMED: CharacterState = { ...IN, name: 'Probe' };

  beforeEach(() => {
    offered = [];
    notices = [];
    on = true;
    answer = 'queued';
    now = 1_000;
    look = new SelfLook(
      {
        offer: (intent) => {
          offered.push(intent);
          return answer;
        }
      },
      () => on,
      (message) => notices.push(message),
      () => now
    );
  });

  it('waits for the name, then asks once in the probe band', () => {
    look.onCharacter(IN);
    expect(offered).toEqual([]);
    look.onCharacter(NAMED);
    look.onCharacter(NAMED);
    expect(offered.map((intent) => [intent.command, intent.priority, intent.coalesceKey])).toEqual([
      ['l Probe', 'probe', SELF_LOOK_KEY]
    ]);
  });

  it('asks again on the next entry, not on the same one', () => {
    look.onCharacter(NAMED);
    look.left();
    look.onCharacter(NAMED);
    expect(offered).toHaveLength(2);
  });

  it('asks again when a look goes unanswered, then says it gave up', () => {
    const { unreadRetryMs, unreadRetries } = DEFAULT_INTERNAL.tuning.queue;
    look.onCharacter(NAMED);
    offered[0]!.onSent?.();
    now += unreadRetryMs - 1;
    look.onCharacter(NAMED);
    expect(offered).toHaveLength(1);
    now += 1;
    for (let i = 0; i < unreadRetries + 3; i++) {
      const before = offered.length;
      look.onCharacter(NAMED);
      if (offered.length > before) offered.at(-1)!.onSent?.();
      now += unreadRetryMs;
    }
    expect(offered).toHaveLength(1 + unreadRetries);
    expect(notices).toHaveLength(1);
  });

  it('spends no try on a look still waiting in the queue', () => {
    const { unreadRetryMs, unreadRetries } = DEFAULT_INTERNAL.tuning.queue;
    look.onCharacter(NAMED);
    answer = 'joined';
    for (let i = 0; i < unreadRetries + 3; i++) {
      now += unreadRetryMs;
      look.onCharacter(NAMED);
    }
    expect(offered).toHaveLength(unreadRetries + 4);
    expect(notices).toEqual([]);
  });

  it('counts a look the queue sends again after a fumble once', () => {
    const { unreadRetryMs, unreadRetries } = DEFAULT_INTERNAL.tuning.queue;
    for (let i = 0; i < unreadRetries + 3; i++) {
      const before = offered.length;
      look.onCharacter(NAMED);
      if (offered.length > before) {
        const asked = offered.at(-1)!;
        asked.onSent?.();
        asked.onFumbled?.();
        asked.onSent?.();
      }
      now += unreadRetryMs;
    }
    expect(offered).toHaveLength(1 + unreadRetries);
    // The first says what it is for, the rest that the last one had no answer.
    expect(new Set(offered.map(({ reason }) => reason)).size).toBe(2);
  });

  it('asks nothing once the appearance is read', () => {
    look.onCharacter({ ...NAMED, appearance: { gender: 'male', hair: null, eyes: 'black' } });
    expect(offered).toEqual([]);
  });

  it('says once that portraits are off, and asks nothing', () => {
    on = false;
    look.onCharacter(NAMED);
    look.left();
    look.onCharacter(NAMED);
    expect(offered).toEqual([]);
    expect(notices).toHaveLength(1);
  });

  it('asks again when the queue took nothing', () => {
    answer = 'offline';
    look.onCharacter(NAMED);
    answer = 'queued';
    look.onCharacter(NAMED);
    expect(offered).toHaveLength(2);
  });
});

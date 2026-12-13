import { describe, expect, it } from 'vitest';
import { SneakGiveUp } from '../SneakGiveUp';
import { t } from '../../app/i18n';
import { tuning } from '../../app/tuning';
import type { BlockType } from '../../../shared/blocks';
import { EMPTY_CHARACTER, type CharacterState } from '../../../shared/character';
import { PERFECT_STEALTH_ABILITY, STEALTH_ABILITY } from '../../../shared/abilities';
import type { StealthRow } from '../../../shared/stealthLoss';
import { blockOf } from '../../../shared/__tests__/blocks';

// The realm's rows, as both shipped realms have them.
const ROWS: Record<number, StealthRow> = {
  690: { name: 'log raft', abilities: [[STEALTH_ABILITY, -125]] },
  14: { name: 'chainmail hauberk', abilities: [[STEALTH_ABILITY, -5]] },
  2040: { name: 'wooden ladder', abilities: [[STEALTH_ABILITY, -50]] }
};

/** A character whose pack was listed holding these rows. */
function carrying(rows: number[], over: Partial<CharacterState> = {}): CharacterState {
  const base = structuredClone(EMPTY_CHARACTER);
  return { ...base, inventory: { ...base.inventory, rows, listedAt: 1 }, ...over };
}

function harness(start: CharacterState) {
  let state = start;
  const notices: string[] = [];
  const giveUp = new SneakGiveUp(
    { item: (id) => ROWS[id] },
    {
      get current() {
        return state;
      }
    },
    (message) => void notices.push(message)
  );
  const answer = (type: BlockType): void => giveUp.onBlock(blockOf(type, '', {}, 0));
  const refuse = (times: number): void => {
    for (let i = 0; i < times; i += 1) answer('user-sneak-failed');
  };
  return {
    giveUp,
    notices,
    answer,
    refuse,
    set: (next: CharacterState) => (state = next),
    now: () => state
  };
}

describe('SneakGiveUp', () => {
  const tries = tuning().stealth.giveUpTries;
  const said = t('automation.stealth.giveUp', { item: 'log raft', stealth: -125, tries });

  it('gives up on the third refusal in a row with a log raft in the pack, said once', () => {
    const h = harness(carrying([14, 690]));
    h.refuse(tries - 1);
    // Positive control: one try short, still sneaking.
    expect(h.giveUp.gaveUp(h.now())).toBe(false);
    h.refuse(1);
    expect(h.giveUp.gaveUp(h.now())).toBe(true);
    h.refuse(2);
    expect(h.notices).toEqual([said]);
  });

  it('never gives up without a heavy loss in the pack', () => {
    const h = harness(carrying([14]));
    h.refuse(tries * 3);
    expect(h.giveUp.gaveUp(h.now())).toBe(false);
    expect(h.notices).toEqual([]);
  });

  it('never gives up with PerfectStealth', () => {
    const abilities = { sums: { [PERFECT_STEALTH_ABILITY]: 0 }, complete: true, at: 1 };
    const h = harness(carrying([690], { abilities }));
    h.refuse(tries * 3);
    expect(h.giveUp.gaveUp(h.now())).toBe(false);
  });

  it('starts the count again on an attempt the game may have taken', () => {
    const h = harness(carrying([690]));
    h.refuse(tries - 1);
    h.answer('user-sneak-initiate');
    h.refuse(tries - 1);
    expect(h.giveUp.gaveUp(h.now())).toBe(false);
    h.refuse(1);
    expect(h.giveUp.gaveUp(h.now())).toBe(true);
  });

  it('sneaks again once the raft leaves the pack, and the raft carried again gets its tries', () => {
    const h = harness(carrying([690]));
    h.refuse(tries);
    expect(h.giveUp.gaveUp(h.now())).toBe(true);
    h.set(carrying([14]));
    expect(h.giveUp.gaveUp(h.now())).toBe(false);
    expect(h.giveUp.gaveUp(h.now())).toBe(false);
    // Said once, when it lifts.
    expect(h.notices).toEqual([said, t('automation.stealth.giveUpEnded', { item: 'log raft' })]);
    h.set(carrying([690]));
    expect(h.giveUp.gaveUp(h.now())).toBe(false);
    h.refuse(tries);
    expect(h.giveUp.gaveUp(h.now())).toBe(true);
  });

  it('forgets the count at a new connection', () => {
    const h = harness(carrying([690]));
    h.refuse(tries);
    h.giveUp.reset();
    expect(h.giveUp.gaveUp(h.now())).toBe(false);
  });
});

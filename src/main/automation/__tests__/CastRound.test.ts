import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AutoHeal } from '../AutoHeal';
import { Blessings } from '../Blessings';
import { CastRound } from '../CastRound';
import { CommandQueue } from '../CommandQueue';
import { Cures } from '../Cures';
import { t } from '../../app/i18n';
import { tuning } from '../../app/tuning';
import type { SafetyDecision } from '../../../shared/automation';
import type { Block } from '../../../shared/blocks';
import { EMPTY_CHARACTER, NO_AFFLICTIONS, type CharacterState } from '../../../shared/character';
import { DEFAULT_CONFIG, type AutomationConfig, type SpellsConfig } from '../../../shared/config';
import { blockOf } from '../../../shared/__tests__/blocks';

const automation: AutomationConfig = {
  ...DEFAULT_CONFIG.automation,
  pacing: { window: 8, minGapMs: 0, ackTimeoutMs: 1000 }
};
const spells: SpellsConfig = {
  ...DEFAULT_CONFIG.automation.spells,
  heal: 'minor healing',
  healBelow: 0.5,
  minMana: 0,
  cures: { ...DEFAULT_CONFIG.automation.spells.cures, poison: 'cure poison' },
  blessings: [
    {
      spell: 'protection',
      target: 'self',
      minMana: 0,
      prioritizeOverHeal: false,
      inCombat: true,
      whileResting: false
    }
  ]
};

function state(over: Partial<CharacterState> = {}): CharacterState {
  const base = structuredClone(EMPTY_CHARACTER);
  return {
    ...base,
    phase: 'in-game',
    name: 'Vaelor',
    vitals: { ...base.vitals, hp: 40, hpMax: 100, mana: 50, manaMax: 50 },
    ...over
  };
}

const block = (type: Block['type']): Block =>
  ({ type, seq: 1, at: Date.now(), domain: 'combat', groups: {} }) as unknown as Block;

/** One round of a fight going by: a quiet longer than the gap, then the round's blows. */
function nextRound(gate: CastRound): void {
  vi.advanceTimersByTime(tuning().hunting.roundSeconds * 1000 - 200);
  gate.onBlock(block('mob-hits'));
  gate.onBlock(block('user-misses'));
}

let sent: string[];
let decisions: SafetyDecision[];
let queue: CommandQueue;
let gate: CastRound;
beforeEach(() => {
  vi.useFakeTimers();
  sent = [];
  decisions = [];
  queue = new CommandQueue(automation, { send: (command) => sent.push(command) });
  gate = new CastRound({ decided: (decision) => decisions.push(decision) });
});
afterEach(() => {
  queue.dispose();
  vi.useRealTimers();
});

const heal = (): AutoHeal =>
  new AutoHeal(spells, true, queue, undefined, undefined, {}, undefined, gate);
const bless = (): Blessings =>
  new Blessings(spells, true, queue, { onTheGround: () => false, castGate: gate });
const cures = (): Cures => new Cures(spells, true, queue, undefined, undefined, {}, gate);

describe('one heal, blessing or cure a round', () => {
  it('sends the heal and holds a blessing due in the same round until the next', () => {
    const healer = heal();
    const blesser = bless();
    const fighting = state({ inCombat: true });
    gate.onBlock(block('mob-hits'));

    healer.onCharacter(fighting);
    blesser.onCharacter(fighting);
    expect(sent).toEqual(['minor healing']);

    // A late blow of the same round's burst opens nothing.
    vi.advanceTimersByTime(1000);
    gate.onBlock(block('user-hits'));
    blesser.onCharacter(fighting);
    expect(sent).toEqual(['minor healing']);

    nextRound(gate);
    blesser.onCharacter(fighting);
    expect(sent).toEqual(['minor healing', 'protection']);
  });

  it('holds the second cast out of a fight too, until a round has passed', () => {
    const healer = heal();
    const blesser = bless();
    const idle = state();

    healer.onCharacter(idle);
    blesser.onCharacter(idle);
    // The positive control: the first cast went, so the gate was asked.
    expect(sent).toEqual(['minor healing']);

    vi.advanceTimersByTime(tuning().hunting.roundSeconds * 1000 - 100);
    blesser.onCharacter(idle);
    expect(sent).toEqual(['minor healing']);

    vi.advanceTimersByTime(tuning().spells.castSlackMs + 100);
    blesser.onCharacter(idle);
    expect(sent).toEqual(['minor healing', 'protection']);
  });

  it('takes a refusal as the round spent, and says once why a cast waits', () => {
    const healer = heal();
    gate.onBlock(block('mob-hits'));
    gate.onBlock(block('spell-refused'));

    healer.onCharacter(state({ inCombat: true }));
    healer.onCharacter(state({ inCombat: true }));
    expect(sent).toEqual([]);
    expect(decisions).toHaveLength(1);
    expect(decisions[0]).toMatchObject({ action: 'cast', because: 'minor healing', acted: false });

    nextRound(gate);
    healer.onCharacter(state({ inCombat: true }));
    expect(sent).toEqual(['minor healing']);
  });

  it('keeps a cure held at the send due, rather than waiting out its retry', () => {
    const healer = heal();
    const curer = cures();
    const poisoned = state({
      inCombat: true,
      afflictions: { ...NO_AFFLICTIONS, poisoned: 'yes' }
    });
    gate.onBlock(block('mob-hits'));

    healer.onCharacter(poisoned);
    curer.onCharacter(poisoned);
    expect(sent).toEqual(['minor healing']);

    nextRound(gate);
    curer.onCharacter(poisoned);
    expect(sent).toEqual(['minor healing', 'cure poison']);
  });

  /*
   * Rayzor, 2026-11-16: a round comes as one chunk with the prompt repainted
   * after every blow, and the heal went out on the first of them, sized for
   * 11 hp missing in a round that took 55. No caster sends from the middle
   * of a chunk, the cure included, or it would take the round the heal is
   * waiting for; on the last line the heal is asked first and goes.
   */
  it('casts nothing from the middle of a chunk, and the heal first on its last line', () => {
    let reading = true;
    gate = new CastRound(
      { decided: (decision) => decisions.push(decision) },
      undefined,
      undefined,
      { over: () => !reading }
    );
    const healer = heal();
    const curer = cures();
    const poisoned = state({ afflictions: { ...NO_AFFLICTIONS, poisoned: 'yes' } });

    healer.onCharacter(poisoned);
    curer.onCharacter(poisoned);
    expect(sent).toEqual([]);
    // The wait is not a held cast, and nothing is left queued to go out stale.
    expect(decisions).toEqual([]);
    expect(queue.snapshot.pending).toEqual([]);

    reading = false;
    healer.onCharacter(poisoned);
    curer.onCharacter(poisoned);
    expect(sent).toEqual(['minor healing']);
  });

  /*
   * Todo 58: a stun is a confusion (`Confusion` 71, `ConfuseMsg` 56, `You are
   * stunned!`), and `ActionFigure.CheckConfusion` throws the command away at
   * the top of `Player.HandleCommand`, before `InitiateSpell` spends the
   * magic energy. The round is still the character's, so the put-back cast
   * goes out rather than waiting on a round nobody spent.
   */
  it('gives the round back when the server threw the cast away unread', () => {
    const healer = heal();
    gate.onBlock(block('mob-hits'));
    healer.onCharacter(state({ inCombat: true }));
    expect(sent).toEqual(['minor healing']);

    expect(queue.resendLast('minor healing')).toBe(true);
    vi.advanceTimersByTime(tuning().queue.fumbleRetryMs + 100);
    expect(sent).toEqual(['minor healing', 'minor healing']);
    // And that send spent the round again.
    expect(gate.mayCast('protection')).toBe(false);
  });

  it('gives nothing back for a cast the server read and refused', () => {
    gate.onBlock(block('mob-hits'));
    gate.noteCast('protection', () => {});
    gate.onBlock(block('spell-refused'));
    gate.noteFumbled();
    expect(gate.mayCast('protection')).toBe(false);
  });

  /*
   * Rayzor, 2026-12-11: `gdhe` went 2.2 s after `armr`, the game answered
   * `You have already cast a spell this round!`, and the heal's cooldown ran
   * through the next round, where `cure Brakkle` took the cast at 61% health.
   */
  it('casts a heal the game refused when the next round opens, ahead of a cure', () => {
    const healer = heal();
    const curer = cures();
    const poisoned = state({
      inCombat: true,
      afflictions: { ...NO_AFFLICTIONS, poisoned: 'yes' }
    });
    gate.onBlock(block('mob-hits'));
    healer.onCharacter(poisoned);
    expect(sent).toEqual(['minor healing']);
    gate.onBlock(block('spell-refused'));
    expect(decisions.at(-1)).toMatchObject({
      action: 'cast',
      because: 'minor healing',
      acted: false,
      refused: t('automation.castRound.refused')
    });

    // The round is still spent: nothing goes before the next one opens.
    healer.onCharacter(poisoned);
    expect(sent).toEqual(['minor healing']);

    nextRound(gate);
    healer.onCharacter(poisoned);
    curer.onCharacter(poisoned);
    expect(sent).toEqual(['minor healing', 'minor healing']);
  });

  it('gives a cast’s clocks back once, and not for a refusal after the round turned', () => {
    const refund = vi.fn();
    gate.onBlock(block('mob-hits'));
    gate.noteCast('protection', refund);
    gate.onBlock(block('spell-refused'));
    gate.onBlock(block('spell-refused'));
    expect(refund).toHaveBeenCalledOnce();

    const landed = vi.fn();
    gate.noteCast('protection', landed);
    nextRound(gate);
    gate.onBlock(block('spell-refused'));
    expect(landed).not.toHaveBeenCalled();
  });

  it('opens again on reset', () => {
    gate.noteCast('protection', () => {});
    expect(gate.mayCast('protection')).toBe(false);
    gate.reset();
    expect(gate.mayCast('protection')).toBe(true);
  });
});

/*
 * Soul on themajorbbs, 2026-12-28 02:47:22-02:49:13: afraid under a beholder's
 * eyestalk, every `mahe` answered `You are too afraid!` with the mana untouched,
 * one each round for 105 s, until `The effects of fear wear off!`.
 */
describe('a cast refused for fear', () => {
  it('gives the round and the clocks back, and holds casts until a spell wears off', () => {
    const refund = vi.fn();
    gate.onBlock(block('mob-hits'));
    gate.noteCast('major healing', refund);
    gate.onBlock(block('afraid-refused'));
    expect(refund).toHaveBeenCalledOnce();
    // The run waits on no heal that cannot go.
    expect(gate.unspent()).toBe(false);

    // Held across rounds, said once.
    expect(gate.mayCast('major healing')).toBe(false);
    nextRound(gate);
    expect(gate.mayCast('major healing')).toBe(false);
    expect(
      decisions.filter(
        (d) =>
          d.refused ===
          t('automation.castRound.afraid', { seconds: tuning().spells.fearProbeMs / 1000 })
      )
    ).toHaveLength(1);

    gate.onBlock(block('user-buff-expired'));
    expect(decisions.at(-1)).toMatchObject({
      acted: true,
      because: t('automation.castRound.afraidOverWoreOff')
    });
    expect(gate.mayCast('major healing')).toBe(true);
    // And the refused cast did not spend the round.
    expect(gate.unspent()).toBe(true);
  });

  it('lets one cast through after the probe time with no wear-off line', () => {
    gate.onBlock(block('mob-hits'));
    gate.noteCast('major healing', () => {});
    gate.onBlock(block('afraid-refused'));
    // The positive control: the hold is up.
    expect(gate.mayCast('major healing')).toBe(false);
    vi.advanceTimersByTime(tuning().spells.fearProbeMs + 100);
    expect(gate.mayCast('major healing')).toBe(true);
    expect(decisions.at(-1)?.because).toBe(t('automation.castRound.afraidOverProbe'));
  });

  it('holds nothing for a refusal with no cast waiting for its answer', () => {
    gate.onBlock(block('mob-hits'));
    gate.onBlock(block('afraid-refused'));
    expect(gate.mayCast('major healing')).toBe(true);
  });
});

/* orohost runs at 5 (`GameSpeed`): a round a second, and a heal was held five of them because the beat read the fight as one round. */
/* What a run for health reads before it goes (`HealFirst`, 2026-12-15). */
describe('the round as the run reads it', () => {
  it('says the cast is unspent mid-chunk, then waiting for its answer once sent', () => {
    const mid = new CastRound({}, undefined, undefined, { over: () => false });
    expect(mid.unspent()).toBe(true);
    expect(mid.mayCast('minor healing')).toBe(false);

    const healer = heal();
    gate.onBlock(block('mob-hits'));
    expect(gate.answering).toBe(false);
    healer.onCharacter(state({ inCombat: true }));
    vi.advanceTimersByTime(500);
    expect(sent).toEqual(['minor healing']);
    expect(gate.answering).toBe(true);
    expect(gate.unspent()).toBe(false);
    const answer = {
      ...block('spell-cast'),
      groups: { caster: 'You', spell: 'minor healing' }
    } as unknown as Block;
    gate.onBlock(answer);
    expect(gate.answering).toBe(false);
  });
});

describe('a cast a round, on a realm that runs faster', () => {
  it('opens the next cast on the next round, a second on', () => {
    let at = 1_000_000;
    const round = new CastRound(
      {},
      () => at,
      () => 5
    );
    const hit = (): void => round.onBlock(blockOf('mob-hits', '', {}, at));
    hit();
    round.noteCast('protection', () => {});
    expect(round.mayCast('protection')).toBe(false);
    at += 1000;
    hit();
    expect(round.mayCast('protection')).toBe(true);
  });

  it('holds it the server’s round and its slack where no blow opens the next', () => {
    let at = 1_000_000;
    const round = new CastRound(
      {},
      () => at,
      () => 5
    );
    round.noteCast('protection', () => {});
    at += 1000;
    expect(round.mayCast('protection')).toBe(false);
    at += tuning().spells.castSlackMs;
    expect(round.mayCast('protection')).toBe(true);
  });
});

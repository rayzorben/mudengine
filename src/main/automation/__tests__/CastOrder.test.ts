import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AutoHeal } from '../AutoHeal';
import { Blessings } from '../Blessings';
import { CastOrder } from '../CastOrder';
import { CastRound } from '../CastRound';
import { CommandQueue } from '../CommandQueue';
import { Cures } from '../Cures';
import { PartyCures } from '../PartyCures';
import { normalizeCastOrder, splitCures, type CastRow } from '../../../shared/castOrder';
import { EMPTY_CHARACTER, NO_AFFLICTIONS, type CharacterState } from '../../../shared/character';
import { DEFAULT_CONFIG, type AutomationConfig, type SpellsConfig } from '../../../shared/config';

const automation: AutomationConfig = {
  ...DEFAULT_CONFIG.automation,
  pacing: { window: 8, minGapMs: 0, ackTimeoutMs: 1000 }
};
const base: SpellsConfig = {
  ...DEFAULT_CONFIG.automation.spells,
  heal: 'minor healing',
  healPartyWith: 'major healing',
  healBelow: 0.95,
  healParty: true,
  minMana: 0,
  healMinMana: 0,
  cures: { blindness: 'cure blindness', poison: 'cure poison', disease: '', freedom: '' },
  blessings: [
    { spell: 'protection', target: 'self', minMana: 0, inCombat: true, whileResting: false }
  ]
};
const protectedBy = [{ spell: 'protection', by: null, appliedAt: 0 }];

/** Out of a fight unless said, poisoned, with the blessing up. */
function state(hp: number, hpMax: number, over: Partial<CharacterState> = {}): CharacterState {
  const empty = structuredClone(EMPTY_CHARACTER);
  return {
    ...empty,
    phase: 'in-game',
    name: 'Vaelor',
    vitals: { ...empty.vitals, hp, hpMax, mana: 50, manaMax: 50 },
    afflictions: { ...NO_AFFLICTIONS, poisoned: 'yes' },
    buffs: protectedBy.map((buff) => ({ ...buff, appliedAt: Date.now() })),
    ...over
  };
}

let sent: string[];
let said: string[];
let queue: CommandQueue;
beforeEach(() => {
  vi.useFakeTimers();
  sent = [];
  said = [];
  queue = new CommandQueue(automation, { send: (command) => sent.push(command) });
});
afterEach(() => {
  queue.dispose();
  vi.useRealTimers();
});

/** The round's one cast, as the session wires it: what goes for this character. */
function first(
  character: CharacterState,
  badRound: number | null = null,
  over: Partial<SpellsConfig> = {}
): string | undefined {
  const spells = { ...base, ...over };
  const gate = new CastRound();
  const party = new PartyCures(spells, true, {
    queue,
    realmSpell: () => null,
    gate,
    realm: () => null,
    settings: () => automation
  });
  const order = new CastOrder(spells, {
    heal: new AutoHeal(spells, true, queue, undefined, undefined, {}, undefined, gate),
    cures: new Cures(spells, true, queue, undefined, undefined, {}, gate, party),
    blessings: new Blessings(spells, true, queue, { onTheGround: () => false, castGate: gate }),
    badRound: () => badRound,
    notice: (message) => said.push(message)
  });
  sent = [];
  order.onCharacter(character);
  expect(sent.length).toBeLessThanOrEqual(1);
  return sent[0];
}

describe('what goes first', () => {
  /* Ray's three cases, 2027-01-01. */
  it('blesses a big character that is scratched, and cures a small one that is poisoned', () => {
    const scratched = state(900, 1000, { afflictions: NO_AFFLICTIONS, buffs: [] });
    expect(first(scratched)).toBe('protection');
    expect(first(state(80, 90), 11)).toBe('cure poison');
  });

  it('heals before the cure where two bad rounds here would kill, and says the line once', () => {
    expect(first(state(50, 90), 29)).toBe('minor healing');
    expect(said).toEqual([expect.stringContaining('under 58 hp')]);
    // The same health against weaker monsters is no emergency.
    expect(first(state(50, 90), 11)).toBe('cure poison');
  });

  it('uses the percent where no bad round is known, and with the rounds at 0', () => {
    expect(first(state(30, 90))).toBe('minor healing');
    expect(first(state(50, 90))).toBe('cure poison');
    expect(first(state(30, 90), 1, { emergencyRounds: 0 })).toBe('minor healing');
    expect(first(state(30, 90), 1)).toBe('cure poison');
  });

  it('starts no heal above the ordinary line, however bad the round', () => {
    expect(first(state(88, 90), 80)).toBe('cure poison');
  });

  it('heals a party member under the percent before this character’s own cure', () => {
    const party = (health: number): CharacterState =>
      state(90, 90, {
        party: {
          ...EMPTY_CHARACTER.party,
          following: 'Soul',
          members: [
            {
              name: 'Soul',
              health,
              mana: null,
              rank: 'front',
              invited: false,
              vitals: null,
              afflictions: NO_AFFLICTIONS
            }
          ] as unknown as CharacterState['party']['members']
        }
      });
    expect(first(party(0.3))).toBe('major healing Soul');
    expect(first(party(0.6))).toBe('cure poison');
  });

  it('follows the stated order, a cure on a row of its own included', () => {
    const order = (...castOrder: CastRow[]): Partial<SpellsConfig> => ({ castOrder });
    const both = { ...NO_AFFLICTIONS, poisoned: 'yes', blind: 'yes' } as const;
    expect(first(state(80, 90), 1, order('heal', 'cures', 'blessings'))).toBe('minor healing');
    expect(first(state(80, 90, { buffs: [] }), 1, order('blessings', 'cures', 'heal'))).toBe(
      'protection'
    );
    const split = order('poison', 'heal', 'cures', 'blessings');
    expect(first(state(80, 90, { afflictions: both }), 1, split)).toBe('cure poison');
    expect(first(state(80, 90, { afflictions: { ...both, poisoned: 'no' } }), 1, split)).toBe(
      'minor healing'
    );
  });
});

describe('what waits', () => {
  const spells: SpellsConfig = { ...base, cures: { ...base.cures, poison: 'cure poison' } };

  /* A heal on a member is not cast again for `healCooldownMs`; the line is still crossed. */
  it('says a member’s emergency once while their heal cools down', () => {
    const order = new CastOrder(spells, {
      heal: new AutoHeal(spells, true, queue),
      cures: new Cures(spells, true, queue),
      blessings: new Blessings(spells, true, queue, { onTheGround: () => false }),
      badRound: () => null,
      notice: (message) => said.push(message)
    });
    const low = state(90, 90, {
      afflictions: NO_AFFLICTIONS,
      party: {
        ...EMPTY_CHARACTER.party,
        following: 'Soul',
        members: [
          {
            name: 'Soul',
            health: 0.3,
            mana: null,
            invited: false,
            vitals: null,
            afflictions: NO_AFFLICTIONS
          }
        ] as unknown as CharacterState['party']['members']
      }
    });
    for (let second = 0; second < 20; second++) {
      order.onCharacter(low);
      vi.advanceTimersByTime(1000);
    }
    expect(sent.length).toBeGreaterThan(1);
    expect(said).toHaveLength(1);
  });

  it('sends the emergency heal before a cure already waiting for the window', () => {
    queue.dispose();
    queue = new CommandQueue(
      { ...automation, pacing: { window: 1, minGapMs: 0, ackTimeoutMs: 60_000 } },
      { send: (command) => sent.push(command) }
    );
    const gate = new CastRound();
    const order = new CastOrder(spells, {
      heal: new AutoHeal(spells, true, queue, undefined, undefined, {}, undefined, gate),
      cures: new Cures(spells, true, queue, undefined, undefined, {}, gate),
      blessings: new Blessings(spells, true, queue, { onTheGround: () => false, castGate: gate }),
      badRound: () => null
    });
    queue.enqueue({
      command: 'kill rat',
      priority: 'combat',
      coalesceKey: 'attack',
      reason: 'x',
      expiresAt: Date.now() + 60_000
    });
    order.onCharacter(state(60, 90));
    // The positive control: the cure is what waits.
    expect(queue.snapshot.pending.map((each) => each.command)).toContain('cure poison');
    order.onCharacter(state(20, 90));
    queue.notePrompt();
    expect(sent).toEqual(['kill rat', 'minor healing']);
  });
});

describe('the order as a file states it', () => {
  it('keeps every cast in it once', () => {
    expect(normalizeCastOrder(undefined)).toEqual(['cures', 'blessings', 'heal']);
    expect(normalizeCastOrder(['heal', 'heal', 'cure'])).toEqual(['cures', 'blessings', 'heal']);
    expect(normalizeCastOrder(['blessings', 'cures'])).toEqual(['blessings', 'cures', 'heal']);
    const split = splitCures(['heal', 'cures', 'blessings']);
    expect(normalizeCastOrder(split)).toEqual(split);
    expect(normalizeCastOrder(['cures', ...split])).toEqual(split);
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CommandQueue } from '../CommandQueue';
import { EquipmentManager } from '../EquipmentManager';
import { Recovery } from '../Recovery';
import { MEDITATE_ABILITY } from '../../../shared/abilities';
import {
  EMPTY_CHARACTER,
  NO_FIGHT_SIGNS,
  type CarriedItem,
  type CharacterState
} from '../../../shared/character';
import { DEFAULT_CONFIG, type AutomationConfig } from '../../../shared/config';
import { wireItem } from '../../../shared/entities';
import { UNKNOWN_WEARER, type GearSet } from '../../../shared/gear';
import { DEFAULT_GEAR_WEIGHTS } from '../../../shared/gearWeighing';

/*
 * The rest and the sets it wears, answered by a server that does what
 * Paradigm did: Cretin on OCI, 2026-12-24 UTC 04:19:35 and 04:53:17, where the
 * rainbow stone's 25 mana had the two sets change places until he moved.
 */

/** Slot, and what the item adds to maximum health and mana. */
const ITEMS: Record<string, { slot: string; hp: number; mana: number }> = {
  'crimson earrings': { slot: 'Ears', hp: 0, mana: 0 },
  'diamond earrings': { slot: 'Ears', hp: 0, mana: 0 },
  'Crest of Arlysia': { slot: 'Neck', hp: 0, mana: 0 },
  'rainbow stone': { slot: 'Neck', hp: 0, mana: 25 },
  'sparkling pendant': { slot: 'Neck', hp: 0, mana: 0 },
  'sash of the mage': { slot: 'Waist', hp: 0, mana: 20 },
  'trollskin belt': { slot: 'Waist', hp: 10, mana: 0 }
};
const OWN = ['crimson earrings', 'Crest of Arlysia', 'sash of the mage'];
const SETS: GearSet[] = [
  { name: 'HP', when: 'resting-hp', mob: '', wear: ['trollskin belt', 'sparkling pendant'] },
  {
    name: 'Mana',
    when: 'resting-mana',
    mob: '',
    wear: ['diamond earrings', 'sash of the mage', 'rainbow stone']
  },
  { name: 'Default', when: 'default', mob: '', wear: OWN }
];
const BASE = { hp: 356, mana: 415 };

const automation: AutomationConfig = {
  ...DEFAULT_CONFIG.automation,
  enabled: true,
  pacing: { window: 8, minGapMs: 0, ackTimeoutMs: 1000 },
  health: {
    ...DEFAULT_CONFIG.automation.health,
    restBelow: 0.65,
    restTo: 0.9,
    restBelowMana: 0.4,
    restToMana: 0.77,
    useMeditate: true
  },
  gear: { ...DEFAULT_CONFIG.automation.gear, enabled: true, sets: SETS }
};

let sent: string[];
let queue: CommandQueue;
let state: CharacterState;
let recovery: Recovery;
let gear: EquipmentManager;

const wornNow = (): string[] =>
  state.inventory.items.filter((item) => item.equipped).map((item) => item.name);

/** One line: the state changes, then the session's order, gear before the rest. */
function line(over: Partial<CharacterState['vitals']>, items = state.inventory.items): void {
  state = {
    ...state,
    vitals: { ...state.vitals, ...over },
    inventory: { ...state.inventory, items }
  };
  gear.onCharacter(state, false);
  recovery.onCharacter(state);
}

/** The server's answer to one command: the message, then the statline. */
function answer(command: string): void {
  queue.notePrompt();
  const { hp, hpMax, mana, manaMax } = state.vitals;
  if (command === 'rest') return line({ resting: true, meditating: false });
  if (command === 'med') return line({ meditating: mana! < manaMax!, resting: false });
  const name = command.replace(/^wear /, '');
  const slot = ITEMS[name]!.slot;
  line(
    {},
    state.inventory.items.map((item): CarriedItem => {
      if (item.name === name) return { ...item, equipped: true, slot };
      return item.equipped && item.slot === slot
        ? { ...wireItem(item.name), equipped: false }
        : item;
    })
  );
  const add = (key: 'hp' | 'mana'): number =>
    BASE[key] + wornNow().reduce((sum, each) => sum + ITEMS[each]![key], 0);
  // Health moves with its maximum; mana stays, short of a lower maximum.
  line({
    hpMax: add('hp'),
    hp: Math.min(add('hp'), hp! + add('hp') - hpMax!),
    manaMax: add('mana'),
    mana: Math.min(add('mana'), mana!),
    resting: false
  });
}

/** Answers what is sent, with a rest tick every 20 commands or when the wire is quiet. */
function play(ticks: number): void {
  let answered = 0;
  for (let turn = 0; turn < ticks; turn += 1) {
    for (let step = 0; step < 20; step += 1) {
      vi.advanceTimersByTime(20);
      const command = sent[answered];
      if (command === undefined) break;
      answered += 1;
      answer(command);
    }
    vi.advanceTimersByTime(5_000);
    const { hp, hpMax, mana, manaMax, resting, meditating } = state.vitals;
    const full = Math.min(manaMax!, mana! + (meditating ? 25 : 0));
    line({
      hp: Math.min(hpMax!, hp! + (resting ? 5 : 0)),
      mana: full,
      meditating: meditating && full < manaMax!
    });
  }
}

beforeEach(() => {
  vi.useFakeTimers();
  sent = [];
  queue = new CommandQueue(automation, { send: (command) => void sent.push(command) });
  recovery = new Recovery(automation, queue, { idle: () => true });
  gear = new EquipmentManager(automation.gear, true, queue, {
    slotOf: (name) => ITEMS[name]?.slot ?? null,
    handsOf: () => 1,
    opensWithBackstab: () => false,
    blessSwap: () => ({ yieldHand: () => null }),
    exposureAt: () => ({ hits: {}, from: {}, roomSpell: null }),
    foes: () => [],
    passageStoppers: () => [],
    goingOn: () => [],
    weighing: () => ({ weights: DEFAULT_GEAR_WEIGHTS, casts: true, sneaks: false }),
    placeItem: () => null,
    restFor: (now) => recovery.dressFor(now),
    wearer: () => UNKNOWN_WEARER,
    refusesBackstabWith: () => false,
    signs: NO_FIGHT_SIGNS
  });
  const base = structuredClone(EMPTY_CHARACTER);
  state = {
    ...base,
    phase: 'in-game',
    abilities: { sums: { [MEDITATE_ABILITY]: 1 }, complete: true, at: 1 },
    vitals: { ...base.vitals, hp: 356, hpMax: 356, mana: 435, manaMax: 435 },
    inventory: {
      ...base.inventory,
      listedAt: 1_000,
      items: Object.keys(ITEMS).map((name) => ({
        ...wireItem(name),
        ...(OWN.includes(name) ? { equipped: true, slot: ITEMS[name]!.slot } : {})
      }))
    }
  };
});

afterEach(() => {
  queue.dispose();
  vi.useRealTimers();
});

const wears = (): number => sent.filter((command) => command.startsWith('wear ')).length;

describe('the sets worn for a rest', () => {
  it('go on once and come off once for a little mana spent', () => {
    line({ mana: 431 });
    play(20);
    expect(sent).toContain('med');
    expect(wears()).toBe(4);
    expect(state.vitals).toMatchObject({ mana: 435, manaMax: 435 });
    expect(wornNow().sort()).toEqual([...OWN].sort());
  });

  // 04:19:35: 431/435 filled as `wear diamond earrings` went, and over 1,800 `wear`s followed.
  it('come off again where mana filled while the set was going on', () => {
    line({ mana: 431, meditating: true });
    line({ mana: 435, meditating: false });
    play(20);
    // Positive control: the set was going on when the mana filled.
    expect(sent).toContain('wear rainbow stone');
    expect(wears()).toBeLessThanOrEqual(6);
    expect(wornNow().sort()).toEqual([...OWN].sort());
  });

  // 04:53:20: the same with one point of health short, all three sets in turn.
  it('settle in the health set where one point of health is short', () => {
    line({ hp: 351, mana: 406 });
    line({ hp: 355, mana: 435 });
    play(20);
    expect(sent).toContain('rest');
    expect(wears()).toBeLessThanOrEqual(8);
    expect(state.vitals).toMatchObject({ hp: 366, hpMax: 366, resting: true });
  });
});

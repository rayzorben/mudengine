import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { LightGiver } from '../LightGiver';
import { CommandQueue } from '../CommandQueue';
import { t } from '../../app/i18n';
import { DEFAULT_CONFIG, type AutomationConfig } from '../../../shared/config';
import { EMPTY_CHARACTER, partyMember, type CharacterState } from '../../../shared/character';
import { domainOf, type Block, type BlockType } from '../../../shared/blocks';
import { wireItem, type ItemEntity } from '../../../shared/entities';
import { tuning } from '../../app/tuning';

const config: AutomationConfig = {
  ...DEFAULT_CONFIG.automation,
  enabled: true,
  pacing: { window: 8, minGapMs: 0, ackTimeoutMs: 1000 }
};

/** Stock MajorMUD's and GreaterMUD's illuminate: text block 4012, `giveitem 1085`. */
const ILLUMINATE = {
  kind: 'item',
  spell: 'illuminate',
  short: 'illu',
  mana: 4,
  item: 'light ball',
  reach: 100
} as const;

const light = (name: string, reach: number, over: Partial<ItemEntity> = {}): ItemEntity => ({
  ...wireItem(name),
  kind: 'light',
  abilities: [[54, reach]],
  ...over
});
const torch = (over: Partial<ItemEntity> = {}): ItemEntity => light('torch', 100, over);
const lamp = (over: Partial<ItemEntity> = {}): ItemEntity => light('brass lamp', 150, over);

/** Vaelor, with Soul joined, and a pack an `i` has listed. */
function character(items: ItemEntity[], over: Partial<CharacterState> = {}): CharacterState {
  const base = structuredClone(EMPTY_CHARACTER);
  return {
    ...base,
    phase: 'in-game',
    name: 'Vaelor',
    party: {
      ...base.party,
      members: [partyMember('Vaelor'), partyMember('Soul'), partyMember('Rand')]
    },
    inventory: { ...base.inventory, items, listedAt: 1 },
    ...over
  };
}

const mage = (items: ItemEntity[] = [], mana: number | null = 20): CharacterState => {
  const state = character(items);
  return {
    ...state,
    vitals: { ...state.vitals, mana },
    spellbook: [{ name: 'illuminate', short: 'illu', level: 2, cost: 4 }]
  };
};

let seq = 0;
function block(type: BlockType, groups: Record<string, string> = {}): Block {
  seq += 1;
  return {
    seq,
    at: seq,
    type,
    domain: domainOf(type),
    groups,
    text: '',
    terminator: 'newline',
    confidence: 0.8
  };
}

let sent: string[];
let notices: string[];
let giver: LightGiver;

beforeEach(() => {
  vi.useFakeTimers();
  sent = [];
  notices = [];
  const queue = new CommandQueue(config, { send: (command) => sent.push(command) });
  giver = new LightGiver(queue, {
    notice: (message) => notices.push(message),
    castLights: () => [ILLUMINATE]
  });
});

afterEach(() => {
  vi.useRealTimers();
});

/** Lets the queue drain: it paces on the prompt, and nothing here is a prompt. */
function drain(): void {
  vi.advanceTimersByTime(1_000);
}

describe('@light from a party member, with lights carried', () => {
  it('gives the weakest light and keeps the better one', () => {
    giver.asked('Soul', character([lamp(), torch()]));
    drain();
    expect(sent).toEqual(['give torch to Soul']);
    expect(notices).toEqual([t('automation.remotes.lightGiving', { from: 'Soul', item: 'torch' })]);
  });

  it('gives one of a counted stack', () => {
    giver.asked('Soul', character([torch({ count: 3 })]));
    drain();
    expect(sent).toEqual(['give torch to Soul']);
  });

  it('keeps the last light, and says so', () => {
    giver.asked('Soul', character([torch()]));
    drain();
    expect(sent).toEqual([]);
    expect(notices).toEqual([
      t('automation.remotes.lightLastOne', { from: 'Soul', items: 'torch' })
    ]);
    // Positive control: a second one is given.
    giver.asked('Soul', character([torch(), torch()]));
    drain();
    expect(sent).toEqual(['give torch to Soul']);
  });

  it('does not count a burned-out light as the one kept', () => {
    giver.asked('Soul', character([lamp(), torch({ charges: 0 })]));
    drain();
    expect(sent).toEqual([]);
    expect(notices).toEqual([
      t('automation.remotes.lightLastOne', { from: 'Soul', items: 'brass lamp, torch' })
    ]);
  });

  it('takes the weakest light out of the readied slot before giving it', () => {
    giver.asked('Soul', character([torch({ equipped: true }), lamp()]));
    drain();
    expect(sent).toEqual(['remove torch', 'give torch to Soul']);
  });

  it('gives nothing with no light carried, or a pack nobody has listed', () => {
    giver.asked('Soul', character([]));
    const unlisted = character([torch(), torch()]);
    giver.asked('Soul', { ...unlisted, inventory: { ...unlisted.inventory, listedAt: null } });
    drain();
    expect(sent).toEqual([]);
    expect(notices).toEqual([
      t('automation.remotes.lightNothingCarried', { from: 'Soul' }),
      t('automation.remotes.lightUnlisted', { from: 'Soul' })
    ]);
  });

  it('gives nothing to somebody who is not in the party', () => {
    giver.asked('Rend', character([lamp(), torch()]));
    drain();
    expect(sent).toEqual([]);
    expect(notices).toEqual([t('automation.remotes.lightNotMember', { from: 'Rend' })]);
  });
});

describe('@light from a party member, with a light spell known', () => {
  it('casts the spell and gives what it makes, over a spare torch', () => {
    giver.asked('Soul', mage([torch(), torch()]));
    drain();
    expect(sent).toEqual(['illu', 'give light ball to Soul']);
    expect(notices).toEqual([
      t('automation.remotes.lightCasting', {
        from: 'Soul',
        spell: 'illuminate',
        item: 'light ball'
      })
    ]);
  });

  it('gives the light ball before the walk takes its next step', () => {
    // Rayzor's walk sent `e` between `illu` and the give, and the give missed Yang (MajorBBS, 2026-12-23).
    const narrow = new CommandQueue(
      { ...config, pacing: { ...config.pacing, window: 1 } },
      { send: (command) => sent.push(command) }
    );
    const leader = new LightGiver(narrow, { castLights: () => [ILLUMINATE] });
    leader.asked('Soul', mage());
    narrow.enqueue({ command: 'e', priority: 'movement', reason: 'step' });
    drain();
    expect(sent).toEqual(['illu']);
    narrow.notePrompt();
    drain();
    narrow.notePrompt();
    drain();
    expect(sent).toEqual(['illu', 'give light ball to Soul', 'e']);
  });

  it('gives a light ball already carried unlit without casting', () => {
    giver.asked('Soul', mage([light('light ball', 100)]));
    drain();
    expect(sent).toEqual(['give light ball to Soul']);
  });

  it('falls back to a spare light when mana is short of the spell', () => {
    giver.asked('Soul', mage([lamp(), torch()], 2));
    drain();
    expect(sent).toEqual(['give torch to Soul']);
    expect(notices[0]).toBe(
      t('automation.remotes.lightCastMana', { from: 'Soul', spell: 'illuminate', mana: 4 })
    );
  });

  it('casts again after a failed cast, and gives up after the tries allowed', () => {
    const state = mage();
    const { expiresMs, giveCastTries } = tuning().light;
    giver.asked('Soul', state);
    drain();
    for (let tried = 1; tried < giveCastTries; tried += 1) {
      giver.onBlock(block('spell-failed', { spell: 'illuminate' }));
      // Not before the round is over.
      giver.onCharacter(state);
      drain();
      expect(sent.filter((command) => command === 'illu')).toHaveLength(tried);
      vi.advanceTimersByTime(expiresMs);
      giver.onCharacter(state);
      drain();
      expect(sent.filter((command) => command === 'illu')).toHaveLength(tried + 1);
    }
    giver.onBlock(block('spell-failed', { spell: 'illuminate' }));
    vi.advanceTimersByTime(expiresMs);
    giver.onCharacter(state);
    drain();
    expect(sent.filter((command) => command === 'illu')).toHaveLength(giveCastTries);
    expect(notices.at(-1)).toBe(
      t('automation.remotes.lightCastGaveUp', {
        from: 'Soul',
        spell: 'illuminate',
        count: giveCastTries
      })
    );
  });

  it('does not take another spell failing as its own', () => {
    const state = mage();
    giver.asked('Soul', state);
    drain();
    giver.onBlock(block('spell-failed', { spell: 'magic missile' }));
    vi.advanceTimersByTime(tuning().light.expiresMs);
    giver.onCharacter(state);
    drain();
    expect(sent).toEqual(['illu', 'give light ball to Soul']);
  });

  it('casts once for a member who asks twice while the cast is out', () => {
    giver.asked('Soul', mage());
    giver.asked('Soul', mage());
    drain();
    expect(sent).toEqual(['illu', 'give light ball to Soul']);
    expect(notices.at(-1)).toBe(
      t('automation.remotes.lightAlreadyCasting', {
        from: 'Soul',
        spell: 'illuminate',
        other: 'Soul'
      })
    );
  });

  it('keeps another member’s ask until the cast under way is over, then casts for them', () => {
    const state = mage();
    giver.asked('Soul', state);
    giver.asked('Rand', state);
    drain();
    expect(sent).toEqual(['illu', 'give light ball to Soul']);
    expect(notices.at(-1)).toBe(
      t('automation.remotes.lightWaiting', { from: 'Rand', spell: 'illuminate', other: 'Soul' })
    );
    // Still inside the cast's round: nothing for Rand yet.
    giver.onCharacter(state);
    drain();
    expect(sent).toHaveLength(2);
    vi.advanceTimersByTime(tuning().light.expiresMs);
    giver.onCharacter(state);
    drain();
    expect(sent).toEqual(['illu', 'give light ball to Soul', 'illu', 'give light ball to Rand']);
  });

  it('keeps its one light ball when mana is short of casting another', () => {
    giver.asked('Soul', mage([light('light ball', 100)], 2));
    drain();
    expect(sent).toEqual([]);
    expect(notices.at(-1)).toBe(
      t('automation.remotes.lightLastOne', { from: 'Soul', items: 'light ball' })
    );
  });

  /* Starlight lights only its caster, so a cast of it hands a member nothing. */
  it('does not cast a spell that lights only its caster, and gives a spare light', () => {
    const queue = new CommandQueue(config, { send: (command) => sent.push(command) });
    const druids = new LightGiver(queue, {
      notice: (message) => notices.push(message),
      castLights: () => [{ kind: 'self', spell: 'starlight', short: 'star', mana: 4, reach: 175 }]
    });
    const druid: CharacterState = {
      ...mage([lamp(), torch()]),
      spellbook: [{ name: 'starlight', short: 'star', level: 1, cost: 4 }]
    };
    druids.asked('Soul', druid);
    drain();
    expect(sent).toEqual(['give torch to Soul']);
  });
});

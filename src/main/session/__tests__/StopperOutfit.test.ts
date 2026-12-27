import { beforeEach, describe, expect, it } from 'vitest';

import {
  StopperOutfit,
  stopperWant,
  type OutfitWant,
  type StopperOutfitParts
} from '../StopperOutfit';
import { t } from '../../app/i18n';
import type { StopperAnswer } from '../../automation/PartyStoppers';
import type { SafetyDecision } from '../../../shared/automation';
import type { Block } from '../../../shared/blocks';
import {
  EMPTY_CHARACTER,
  partyMember,
  type CharacterState,
  type PartyMember
} from '../../../shared/character';
import { chargedInCopper } from '../../../shared/coins';
import { wireItem } from '../../../shared/entities';
import { DEFAULT_INTERNAL } from '../../../shared/internal';
import { coinWords } from '../../../shared/world';

const RIVER = stopperWant({
  spell: 753,
  name: 'river damage',
  items: [{ id: 690, name: 'log raft' }]
});
const LAUNCH = {
  room: '1/1814',
  at: { map: 1, room: 1814 },
  shop: 'Boat Launch',
  item: { id: 690, name: 'log raft' }
};
const RAFT_COPPER = 300;
const START = 10_000;

const member = (name: string): PartyMember => partyMember(name, { health: 1 });

/** Rayzor leading Brakkle, at the pier with some copper, the pack listed. */
function leading(
  over: {
    rafts?: number;
    wealth?: number | null;
    here?: string[];
    following?: string | null;
  } = {}
): CharacterState {
  const base = structuredClone(EMPTY_CHARACTER);
  const rafts = over.rafts ?? 0;
  return {
    ...base,
    phase: 'in-game',
    name: 'Rayzor',
    room: {
      ...base.room,
      map: 1,
      number: 1813,
      occupants: (over.here ?? ['Brakkle']).map((name) => ({
        name,
        kind: 'player' as const,
        disposition: null,
        uncertain: false,
        costly: 'never' as const,
        charmed: false,
        petrified: false,
        hidden: false,
        free: false
      }))
    },
    inventory: {
      ...base.inventory,
      listedAt: 1,
      rows: rafts > 0 ? [690] : [],
      items: Array.from({ length: rafts }, () => wireItem('log raft')),
      wealth: over.wealth === undefined ? 1000 : over.wealth
    },
    party: {
      ...base.party,
      following: over.following ?? null,
      members: [member('Rayzor'), member('Brakkle')]
    }
  };
}

let answers: Map<string, StopperAnswer>;
let asking: string[];
let purses: Map<string, number | null>;
let sent: string[];
let notices: string[];
let decisions: SafetyDecision[];
let fetched: Array<{ name: string; min: number; max: number; shop: string }>;
let askedFor: Array<{ name: string; copies: number }>;
let fetching: boolean;
let retried: number;
let now: number;
let forgotten: string[];
let given: string[];
/** The rooms asked for again, and whether each goes out at once. */
let looked: Array<{ who: string; stillWanted: () => boolean; onSent: () => void }>;
let looksHeld: boolean;
/** The members on another client where only a ward stops the spell. */
let unasked: string[];
let outfit: StopperOutfit;
let parts: StopperOutfitParts;

beforeEach(() => {
  answers = new Map();
  asking = [];
  purses = new Map();
  sent = [];
  notices = [];
  decisions = [];
  fetched = [];
  askedFor = [];
  fetching = false;
  retried = 0;
  now = START;
  forgotten = [];
  given = [];
  looked = [];
  looksHeld = false;
  unasked = [];
  parts = {
    stoppers: {
      settle: (_question, members) => ({
        asking: asking.filter((who) => members.includes(who)),
        answers: new Map([...answers].filter(([who]) => members.includes(who))),
        unasked: unasked.filter((who) => members.includes(who))
      }),
      // A dropped {no} is asked again, as `PartyStoppers.settle` does for one it no longer holds.
      askAgainWhoLacked: (question) => {
        for (const [who, answer] of [...answers]) {
          if (answer.kind !== 'lacks') continue;
          answers.delete(who);
          asking.push(who);
        }
      },
      askWealth: (who) => {
        sent.push(`${who} @wealth`);
        return true;
      },
      purseOf: (who) => purses.get(who),
      forget: (who) => void forgotten.push(who),
      // A copy handed over is carried from then on, as `PartyStoppers.settle` answers it.
      gave: (who, item) => {
        given.push(`${who} ${item}`);
        answers.set(who, { kind: 'has', item });
      },
      // Past the deadline everyone still asked has lapsed, as `PartyStoppers.sweep` does.
      sweep: (at) => {
        if (at - START <= DEFAULT_INTERNAL.tuning.remotes.stopperReplyMs) return;
        for (const who of asking) answers.set(who, { kind: 'silent' });
        asking = [];
      }
    },
    counterFor: () => LAUNCH,
    priceAt: () => RAFT_COPPER,
    fetch: (row) => {
      fetched.push({ name: row.name, min: row.min, max: row.max, shop: row.shop });
      fetching = true;
      return null;
    },
    askFor: ({ item }, copies) => {
      askedFor.push({ name: item.name, copies });
      fetching = true;
      return null;
    },
    fetching: () => fetching,
    give: (item, who) => {
      sent.push(`give ${item} to ${who}`);
      return true;
    },
    look: (who, stillWanted, onSent) => {
      looked.push({ who, stillWanted, onSent });
      if (!looksHeld) onSent();
    },
    tellDo: (who, command) => {
      sent.push(`${who} @do ${command}`);
      return true;
    },
    walkTo: (room) => {
      sent.push(`walk ${room}`);
      return null;
    },
    walking: () => false,
    notice: (message) => notices.push(message),
    decided: (decision) => decisions.push(decision)
  };
  outfit = new StopperOutfit(parts, () => now);
});

const retry = (): void => void (retried += 1);
const gave = (who: string): Block =>
  ({ type: 'user-gives', groups: { item: 'log raft', target: who } }) as unknown as Block;
/** A walk over `way` asked for, then each of `who` answering `{no}` while it is held. */
const walkWithNo = (
  state: CharacterState,
  {
    self = false,
    who = ['Brakkle'],
    way = RIVER,
    wards = false
  }: { self?: boolean; who?: string[]; way?: OutfitWant; wards?: boolean } = {}
): void => {
  asking = [...asking, ...who];
  expect(outfit.consider([way], state, self, retry).kind).toBe('held');
  for (const each of who) answers.set(each, { kind: 'lacks', wards });
  asking = asking.filter((each) => !who.includes(each));
  outfit.onCharacter(state);
};

describe('outfitting the party against the river', () => {
  it('walks at once where the way wants nothing, or everyone carries one', () => {
    expect(outfit.consider([], leading(), false, retry)).toEqual({ kind: 'go' });
    answers.set('Brakkle', { kind: 'has', item: 690 });
    expect(outfit.consider([RIVER], leading(), false, retry)).toEqual({ kind: 'go' });
    expect(outfit.busy).toBe(false);
    expect(retried).toBe(0);
  });

  it('holds while a member is asked, and walks on once they stay silent past the deadline', () => {
    asking = ['Brakkle'];
    const held = outfit.consider([RIVER], leading(), false, retry);
    expect(held).toEqual({
      kind: 'held',
      said: t('automation.stoppers.asking', {
        who: 'Brakkle',
        spell: 'river damage',
        items: 'log raft'
      })
    });
    expect(outfit.busy).toBe(true);
    outfit.onCharacter(leading());
    expect(notices).toHaveLength(1);
    // No status line comes: the clock alone lapses the question.
    outfit.onClock(leading());
    expect(outfit.busy).toBe(true);
    now += DEFAULT_INTERNAL.tuning.remotes.stopperReplyMs + 1;
    outfit.onClock(leading());
    expect(outfit.busy).toBe(false);
    expect(notices).toContain(
      t('automation.stoppers.walkingOnSilent', {
        who: 'Brakkle',
        spell: 'river damage',
        items: 'log raft'
      })
    );
    expect(decisions).toEqual([]);
    expect(retried).toBe(1);
  });

  it('walks on with a silent member while buying for one who said no', () => {
    answers.set('Brakkle', { kind: 'silent' });
    const party = leading({ rafts: 1 });
    const both = {
      ...party,
      party: { ...party.party, members: [...party.party.members, member('Soul')] }
    };
    walkWithNo(both, { who: ['Soul'] });
    expect(fetched).toEqual([{ name: 'log raft', min: 2, max: 2, shop: 'Boat Launch' }]);
  });

  it('buys a raft for a member who lacks one, hands it over here, and walks on without asking again', () => {
    const price = chargedInCopper(RAFT_COPPER, EMPTY_CHARACTER.progress.charm);
    walkWithNo(leading({ rafts: 1 }));
    expect(notices.at(-1)).toBe(
      t('automation.stoppers.buying', {
        count: 1,
        item: 'log raft',
        shop: 'Boat Launch',
        price: coinWords(price),
        who: 'Brakkle'
      })
    );
    expect(fetched).toEqual([{ name: 'log raft', min: 2, max: 2, shop: 'Boat Launch' }]);
    // The errand runs; nothing is handed over yet.
    outfit.onCharacter(leading({ rafts: 1 }));
    expect(sent).toEqual([]);
    fetching = false;
    outfit.onCharacter(leading({ rafts: 2 }));
    expect(sent).toEqual(['give log raft to Brakkle']);
    // Coins given in the window hand over no raft.
    outfit.onBlock({
      type: 'user-gives',
      groups: { count: '20', coin: 'gold', target: 'Brakkle' }
    } as unknown as Block);
    expect(given).toEqual([]);
    outfit.onBlock(gave('Brakkle'));
    expect(given).toEqual([`Brakkle ${LAUNCH.item.id}`]);
    expect(forgotten).toEqual([]);
    outfit.onCharacter(leading({ rafts: 1 }));
    expect(sent).toEqual(['give log raft to Brakkle']);
    expect(retried).toBe(1);
    expect(outfit.busy).toBe(false);
    expect(notices.at(-1)).toBe(t('automation.stoppers.settled'));
  });

  it("buys this character's own copy too for a lap, and refuses where the purse is short", () => {
    walkWithNo(leading(), { self: true });
    expect(fetched).toEqual([{ name: 'log raft', min: 2, max: 2, shop: 'Boat Launch' }]);
    outfit.abandon('test');
    fetched = [];
    const short = leading({ wealth: 10 });
    const why = t('automation.stoppers.refusalPurse', {
      item: 'log raft',
      price: coinWords(2 * chargedInCopper(RAFT_COPPER, EMPTY_CHARACTER.progress.charm))
    });
    walkWithNo(short, { self: true });
    expect(fetched).toEqual([]);
    expect(decisions.at(-1)?.refused).toBe(why);
    expect(outfit.busy).toBe(false);
  });

  it('waits for a member who is not here, and gives up naming them', () => {
    walkWithNo(leading({ rafts: 1 }));
    fetching = false;
    outfit.onCharacter(leading({ rafts: 2, here: [] }));
    expect(sent).toEqual([]);
    now += DEFAULT_INTERNAL.tuning.remotes.replyMs + 1;
    outfit.onCharacter(leading({ rafts: 2, here: [] }));
    expect(decisions.at(-1)?.refused).toBe(
      t('automation.stoppers.refusalNotHere', { who: 'Brakkle', item: 'log raft' })
    );
    expect(outfit.busy).toBe(false);
  });

  // Rayzor and Soul at the Pier, OCI, 2026-12-27 19:58:49: Soul came in behind, announced by nothing.
  it('prints the room again for a member not listed, and hands the raft over once it lists them', () => {
    walkWithNo(leading({ rafts: 1 }));
    fetching = false;
    const alone = leading({ rafts: 2, here: [] });
    outfit.onCharacter(alone);
    expect(looked.map((look) => look.who)).toEqual(['Brakkle']);
    expect(looked[0]!.stillWanted()).toBe(true);
    outfit.onCharacter(alone);
    expect(looked).toHaveLength(1);
    // Nothing prints: the clock looks again.
    now += DEFAULT_INTERNAL.tuning.remotes.memberLookMs;
    outfit.onClock(alone);
    expect(looked).toHaveLength(2);
    outfit.onCharacter(leading({ rafts: 2 }));
    expect(sent).toEqual(['give log raft to Brakkle']);
    // Found: a look still queued is not sent.
    expect(looked[1]!.stillWanted()).toBe(false);
    outfit.onBlock(gave('Brakkle'));
    outfit.onCharacter(leading({ rafts: 1 }));
    expect(retried).toBe(1);
  });

  it('counts the time to the next look from when the last one went out', () => {
    const lookMs = DEFAULT_INTERNAL.tuning.remotes.memberLookMs;
    walkWithNo(leading({ rafts: 1 }));
    fetching = false;
    looksHeld = true;
    const alone = leading({ rafts: 2, here: [] });
    outfit.onCharacter(alone);
    now += lookMs - 1;
    looked.at(-1)!.onSent();
    const before = looked.length;
    now += lookMs - 1;
    outfit.onClock(alone);
    expect(looked).toHaveLength(before);
    now += 1;
    outfit.onClock(alone);
    expect(looked).toHaveLength(before + 1);
  });

  it('drops a give still queued once the hand-over is given up', () => {
    let wanted = (): boolean => false;
    parts.give = (_item, _who, stillWanted) => {
      wanted = stillWanted;
      return stillWanted();
    };
    walkWithNo(leading({ rafts: 1 }));
    fetching = false;
    outfit.onCharacter(leading({ rafts: 2 }));
    expect(wanted()).toBe(true);
    now += DEFAULT_INTERNAL.tuning.remotes.replyMs + 1;
    outfit.onClock(leading({ rafts: 2 }));
    expect(outfit.busy).toBe(false);
    expect(wanted()).toBe(false);
  });

  it('hands the raft over when the listing that shows the member comes after the wait', () => {
    walkWithNo(leading({ rafts: 1 }));
    fetching = false;
    outfit.onCharacter(leading({ rafts: 2, here: [] }));
    now += DEFAULT_INTERNAL.tuning.remotes.replyMs + 1;
    outfit.onCharacter(leading({ rafts: 2 }));
    expect(sent).toEqual(['give log raft to Brakkle']);
    expect(decisions).toEqual([]);
  });

  it('gives up on a member who never comes with nothing printing', () => {
    walkWithNo(leading({ rafts: 1 }));
    fetching = false;
    const alone = leading({ rafts: 2, here: [] });
    outfit.onCharacter(alone);
    now += DEFAULT_INTERNAL.tuning.remotes.replyMs + 1;
    outfit.onClock(alone);
    expect(decisions.at(-1)?.refused).toBe(
      t('automation.stoppers.refusalNotHere', { who: 'Brakkle', item: 'log raft' })
    );
    expect(outfit.busy).toBe(false);
  });

  it('looks for a member at the counter who is to buy their own', () => {
    const poor = leading({ rafts: 1, wealth: 10, here: [] });
    walkWithNo(poor);
    purses.set('Brakkle', 10_000);
    outfit.onCharacter(poor);
    expect(looked).toEqual([]);
    outfit.onCharacter({ ...poor, room: { ...poor.room, number: 1814 } });
    expect(looked.map((look) => look.who)).toEqual(['Brakkle']);
  });

  it('has a member buy their own where this character cannot pay, at the counter, by @do', () => {
    const price = chargedInCopper(RAFT_COPPER, EMPTY_CHARACTER.progress.charm);
    const poor = leading({ rafts: 1, wealth: 10 });
    walkWithNo(poor);
    expect(notices.at(-1)).toBe(
      t('automation.stoppers.askingWealth', {
        who: 'Brakkle',
        item: 'log raft',
        price: coinWords(price)
      })
    );
    expect(sent).toEqual(['Brakkle @wealth']);
    outfit.onCharacter(poor);
    purses.set('Brakkle', price);
    outfit.onCharacter(poor);
    expect(sent).toEqual(['Brakkle @wealth', 'walk 1/1814']);
    // At the counter with them: told to buy, then asked again after the buy's window.
    const atCounter = { ...poor, room: { ...poor.room, number: 1814 } };
    outfit.onCharacter(atCounter);
    expect(sent.at(-1)).toBe('Brakkle @do buy log raft');
    now += DEFAULT_INTERNAL.tuning.supplies.buyTimeoutMs + 1;
    outfit.onCharacter(atCounter);
    expect(forgotten).toEqual(['Brakkle']);
    answers.set('Brakkle', { kind: 'has', item: 690 });
    outfit.onCharacter(atCounter);
    expect(retried).toBe(1);
  });

  it('refuses naming a member whose purse is short, or who never said', () => {
    const poor = leading({ rafts: 1, wealth: 10 });
    walkWithNo(poor);
    purses.set('Brakkle', 5);
    outfit.onCharacter(poor);
    expect(decisions.at(-1)?.refused).toBe(
      t('automation.stoppers.refusalMemberPurse', {
        who: `Brakkle (${coinWords(5)})`,
        item: 'log raft',
        price: coinWords(chargedInCopper(RAFT_COPPER, EMPTY_CHARACTER.progress.charm))
      })
    );
    walkWithNo(poor);
    purses.set('Brakkle', null);
    outfit.onCharacter(poor);
    expect(decisions.at(-1)?.refused).toBe(
      t('automation.stoppers.refusalWealthSilent', { who: 'Brakkle', item: 'log raft' })
    );
  });

  // Issue 27: Drizzt picked a raft up off the river after saying no, and every walk bought him another.
  it('asks again at the next walk a member who said no at the last', () => {
    walkWithNo(leading({ rafts: 1 }));
    outfit.abandon('test');
    expect(outfit.consider([RIVER], leading(), false, retry)).toEqual({
      kind: 'held',
      said: t('automation.stoppers.asking', {
        who: 'Brakkle',
        spell: 'river damage',
        items: 'log raft'
      })
    });
    answers.set('Brakkle', { kind: 'has', item: 690 });
    asking = [];
    outfit.onCharacter(leading());
    expect(fetched).toHaveLength(1);
    expect(retried).toBe(1);
  });

  it('asks nobody while following, and refuses while another outfitting runs', () => {
    asking = ['Brakkle'];
    expect(outfit.consider([RIVER], leading({ following: 'Brakkle' }), false, retry)).toEqual({
      kind: 'go'
    });
    expect(outfit.consider([RIVER], leading(), false, retry).kind).toBe('held');
    expect(outfit.consider([RIVER], leading(), false, retry)).toEqual({
      kind: 'refused',
      why: t('automation.stoppers.busy')
    });
  });
});

/*
 * Soul, 2026-11-30: two waterskins bought for the saracen fortress, then
 * "nothing within reach sells sunstone wristband, which stop desert spell".
 * The skin is this character's own stopper, since its own `Wards` uses it,
 * and a member's who runs this client (Soul leading Rayzor and Yang,
 * 2026-12-15: "nothing within reach sells sunstone wristband" at the General
 * Store, all three carrying waterskins); a MegaMUD member's never.
 */
describe('a spell this character wards off its own pack', () => {
  const DESERT = stopperWant({
    spell: 683,
    name: 'desert spell',
    items: [{ id: 1180, name: 'sunstone wristband' }],
    ownItems: [{ id: 283, name: 'waterskin' }]
  });
  const STORE = { ...LAUNCH, shop: 'Village Store', item: { id: 283, name: 'waterskin' } };
  const alone = (rows: number[]): CharacterState => {
    const state = leading({ here: [] });
    return {
      ...state,
      inventory: { ...state.inventory, rows },
      party: { ...state.party, members: [member('Rayzor')] }
    };
  };
  let wanted: number[][];
  beforeEach(() => {
    wanted = [];
    parts.counterFor = (items) => {
      wanted.push([...items]);
      return items.includes(283) ? STORE : null;
    };
    outfit = new StopperOutfit(parts, () => now);
  });

  it('walks with a waterskin carried', () => {
    expect(outfit.consider([DESERT], alone([283]), true, retry)).toEqual({ kind: 'go' });
  });

  it('buys a waterskin where none is carried, the wristband being sold nowhere', () => {
    expect(outfit.consider([DESERT], alone([]), true, retry).kind).toBe('held');
    expect(wanted).toEqual([[1180, 283]]);
    expect(fetched).toEqual([{ name: 'waterskin', min: 1, max: 1, shop: 'Village Store' }]);
  });

  const skinned = (): CharacterState => ({
    ...leading(),
    inventory: { ...leading().inventory, rows: [283] }
  });

  it('wants the wristband alone for a member no waterskin helps, and refuses where nobody sells one', () => {
    // A MegaMUD member's last `@have`, or `{no wards}` from this client with Use Wards off.
    walkWithNo(skinned(), { self: true, way: DESERT });
    expect(decisions).toHaveLength(1);
    expect(outfit.busy).toBe(false);
    expect(wanted).toEqual([[1180]]);
  });

  it('walks with a member of this client who carries a waterskin', () => {
    answers.set('Brakkle', { kind: 'has', item: 283 });
    expect(outfit.consider([DESERT], skinned(), true, retry)).toEqual({ kind: 'go' });
  });

  it('buys a waterskin for a member of this client who has none and uses wards', () => {
    walkWithNo(skinned(), { self: true, way: DESERT, wards: true });
    expect(wanted).toEqual([[1180, 283]]);
    expect(fetched).toEqual([{ name: 'waterskin', min: 1, max: 1, shop: 'Village Store' }]);
  });

  it('names a member on another client only a ward would help, and walks on', () => {
    const WARD = stopperWant({
      spell: 683,
      name: 'desert spell',
      items: [],
      ownItems: [{ id: 283, name: 'waterskin' }]
    });
    unasked = ['Brakkle'];
    expect(outfit.consider([WARD], skinned(), true, retry)).toEqual({ kind: 'go' });
    expect(notices).toEqual([
      t('automation.stoppers.walkingOnUnasked', {
        who: 'Brakkle',
        spell: 'desert spell',
        items: 'waterskin'
      })
    ]);
  });
});

/*
 * A spell the realm states no figure for, or whose items no shop sells: the member is bought for like any,
 * and going short never refuses the walk (Rayzor and Brakkle, 2026-12-27).
 */
describe('a want no refusal could settle', () => {
  const HEAT = stopperWant({
    spell: 683,
    name: 'desert spell',
    items: [],
    ownItems: [{ id: 283, name: 'waterskin' }],
    optional: true
  });
  const STORE = { ...LAUNCH, shop: 'Village Store', item: { id: 283, name: 'waterskin' } };
  const skinned = (over: Parameters<typeof leading>[0] = {}): CharacterState => {
    const state = leading(over);
    return { ...state, inventory: { ...state.inventory, rows: [283] } };
  };
  /** The walk asked for again, as `Travel` does, kept with what it was told. */
  let again: string[];
  const walkAgain = (): void => {
    again.push(outfit.consider([HEAT], skinned(), true, walkAgain).kind);
  };
  beforeEach(() => {
    again = [];
  });

  /* The desert with its figure: the wristband is sold nowhere, and a waterskin helps no MegaMUD member. */
  it('walks on with a member no waterskin helps, named, and buys for the one it does', () => {
    const DESERT = { ...HEAT, items: [{ id: 1180, name: 'sunstone wristband' }] };
    parts.counterFor = (items) => (items.includes(283) ? STORE : null);
    const state = skinned();
    state.party.members = [member('Rayzor'), member('Brakkle'), member('Yang')];
    asking = ['Brakkle', 'Yang'];
    expect(outfit.consider([DESERT], state, true, retry).kind).toBe('held');
    asking = [];
    answers.set('Brakkle', { kind: 'lacks', wards: false });
    answers.set('Yang', { kind: 'lacks', wards: true });
    outfit.onCharacter(state);
    expect(notices).toContain(
      t('automation.stoppers.walkingOnUnsold', {
        who: 'Brakkle',
        spell: 'desert spell',
        items: 'sunstone wristband'
      })
    );
    expect(fetched).toHaveLength(1);
    expect(decisions).toEqual([]);
  });

  it('walks on with only such members, and does not ask them again for that walk', () => {
    expect(outfit.consider([HEAT], skinned(), true, walkAgain).kind).toBe('go');
    asking = ['Brakkle'];
    expect(outfit.consider([HEAT], skinned(), true, walkAgain).kind).toBe('held');
    asking = [];
    answers.set('Brakkle', { kind: 'lacks', wards: false });
    outfit.onCharacter(skinned());
    expect(again).toEqual(['go']);
    expect(fetched).toEqual([]);
  });

  it('buys one for a member who lacks it', () => {
    parts.counterFor = () => STORE;
    walkWithNo(skinned(), { self: true, way: HEAT, wards: true });
    expect(fetched).toEqual([{ name: 'waterskin', min: 1, max: 1, shop: 'Village Store' }]);
  });

  it('walks on, said, where no shop in reach sells one, and does not ask again for that walk', () => {
    parts.counterFor = () => null;
    asking = ['Brakkle'];
    expect(outfit.consider([HEAT], skinned(), true, walkAgain).kind).toBe('held');
    asking = [];
    answers.set('Brakkle', { kind: 'lacks', wards: true });
    outfit.onCharacter(skinned());
    expect(again).toEqual(['go']);
    expect(outfit.busy).toBe(false);
    expect(decisions).toEqual([]);
    const why = t('automation.stoppers.refusalNoCounter', {
      items: 'waterskin',
      spell: 'desert spell'
    });
    expect(notices).toContain(t('automation.stoppers.walkingWithout', { why }));
    expect(notices).not.toContain(t('automation.stoppers.settled'));
    // The next walk asks afresh.
    expect(outfit.consider([HEAT], skinned(), true, walkAgain).kind).toBe('held');
  });
});

/* The gnome alchemist hands a potion of levitation over for 100 gold; no shop sells one (Rayzor, 2026-12-27). */
describe('an item a person hands over', () => {
  const POTION: OutfitWant = {
    key: 'item:992',
    name: 'the exit into Waterfall, Dirt Path',
    items: [{ id: 992, name: 'potion of levitation' }]
  };
  const HUT = {
    room: '6/645',
    at: { map: 6, room: 645 },
    shop: "Alchemist's Hut",
    item: { id: 992, name: 'potion of levitation' },
    asked: { say: 'ask gnome alchemist potion', price: 10_000 }
  };
  beforeEach(() => {
    parts.counterFor = () => HUT;
    parts.priceAt = () => null;
  });

  it('is asked for, a copy beside the one carried, at the price the person takes', () => {
    const state = leading({ wealth: 10_000 });
    state.inventory.items = [wireItem('potion of levitation')];
    walkWithNo(state, { way: POTION });
    expect(askedFor).toEqual([{ name: 'potion of levitation', copies: 2 }]);
    expect(fetched).toEqual([]);
  });

  /* A hand-over that failed leaves the copy in the pack, and a lap asks again by itself. */
  it('hands over the spare a failed hand-over left, and asks for no other', () => {
    const state = leading({ wealth: 10_000 });
    state.inventory.items = [wireItem('potion of levitation'), wireItem('potion of levitation')];
    walkWithNo(state, { way: POTION });
    expect(askedFor).toEqual([]);
    expect(sent).toEqual(['give potion of levitation to Brakkle']);
  });

  it('is refused where the purse is short, whatever the bank holds, since nothing draws it', () => {
    const state = { ...leading({ wealth: 9_999 }), banks: [{ copper: 1_000_000 }] };
    walkWithNo(state as unknown as CharacterState, { way: POTION });
    expect(askedFor).toEqual([]);
    expect(sent).toEqual([]);
    expect(decisions.at(-1)?.refused).toBe(
      t('automation.stoppers.refusalPurseAsked', {
        item: 'potion of levitation',
        price: coinWords(10_000)
      })
    );
  });
});

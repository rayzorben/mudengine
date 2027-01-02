import { beforeEach, describe, expect, it } from 'vitest';

import { keyWant, PartyKeys, type PartyKeysParts } from '../PartyKeys';
import { t } from '../../app/i18n';
import type { StopperAnswer } from '../../automation/PartyStoppers';
import { EMPTY_CHARACTER, partyMember, type CharacterState } from '../../../shared/character';
import { DEFAULT_INTERNAL } from '../../../shared/internal';
import type { RouteStep } from '../../../shared/world';
import { keysAlong, type WayKey } from '../../world/navigation/partyKeys';

/*
 * The user, 2026-12-10: Festus bought his own climbing harness and led Brackle
 * and Squirrelsp to an exit that dropped both. The members are asked first, and
 * one is got for whoever has none (Ray, 2027-01-01: Yang led Rayzor to the Iron Mine
 * and stood at Khazarad until Ray bought the mine pass by hand). Where that
 * fails the player chooses.
 */

const HARNESS: WayKey = {
  item: { id: 77, name: 'climbing harness' },
  exits: [{ from: '14/100', direction: 'd', into: 'Cliff Face' }]
};
const START = 10_000;

/** Festus leading Brackle and Squirrelsp, or following somebody. */
function leading(members = ['Brackle', 'Squirrelsp'], following: string | null = null) {
  const base = structuredClone(EMPTY_CHARACTER);
  const state: CharacterState = {
    ...base,
    phase: 'in-game',
    name: 'Festus',
    party: {
      ...base.party,
      following,
      members: ['Festus', ...members].map((name) => partyMember(name, { health: 1 }))
    }
  };
  return state;
}

let answers: Map<string, StopperAnswer>;
let asking: string[];
let dropped: string[];
let notices: string[];
let retried: number;
let now: number;
/** Each getting: the want, and whether the {no} had just been said. */
let got: Array<[string, boolean]>;
let failed: () => void;
let round: string[];
let outfit: 'go' | 'held' | 'refused';
let outfitted: (() => void) | null;
let keys: PartyKeys;

beforeEach(() => {
  answers = new Map();
  asking = [];
  dropped = [];
  notices = [];
  retried = 0;
  now = START;
  const parts: PartyKeysParts = {
    stoppers: {
      settle: (_question, members) => ({
        asking: asking.filter((who) => members.includes(who)),
        answers: new Map([...answers].filter(([who]) => members.includes(who))),
        unasked: []
      }),
      // A dropped {no} is asked again, as `PartyStoppers.settle` does for one it no longer holds.
      askAgainWhoLacked: (question) => {
        for (const [who, answer] of [...answers]) {
          if (answer.kind !== 'lacks') continue;
          dropped.push(`${who} ${question}`);
          answers.delete(who);
          asking.push(who);
        }
      },
      sweep: (at) => {
        if (at - START <= DEFAULT_INTERNAL.tuning.remotes.stopperReplyMs) return;
        for (const who of asking) answers.set(who, { kind: 'silent' });
        asking = [];
      }
    },
    // As `StopperOutfit.consider`: `outfit` is its answer, and the callbacks kept for when it is done.
    getFor: (want, _state, again, ask) => {
      got.push([want.key, ask.answered]);
      outfitted = again;
      failed = ask.failed;
      if (outfit === 'refused') ask.failed();
      return outfit;
    },
    goRound: (exits) => round.push(...exits.map((exit) => `${exit.from} ${exit.direction}`)) > 0,
    notice: (message) => notices.push(message)
  };
  got = [];
  round = [];
  outfit = 'held';
  outfitted = null;
  keys = new PartyKeys(parts, () => now);
});

const retry = (): void => void (retried += 1);
const has = (who: string): void => {
  answers.set(who, { kind: 'has', item: 77 });
  asking = asking.filter((each) => each !== who);
};
const lacks = (who: string): void => {
  answers.set(who, { kind: 'lacks', wards: false });
  asking = asking.filter((each) => each !== who);
};
/** A walk asked for, Squirrelsp carrying one, Brackle answering no, and none to be got for them. */
const brackleSaysNo = (anotherWay: boolean): void => {
  outfit = 'refused';
  asking = ['Brackle'];
  has('Squirrelsp');
  keys.consider([HARNESS], leading(), anotherWay, retry);
  lacks('Brackle');
  keys.onCharacter(leading());
};

describe('an item an exit asks of everyone who walks through it', () => {
  it('walks at once with no such exit, nobody led, or everyone carrying one', () => {
    expect(keys.consider([], leading(), true, retry)).toEqual({ kind: 'go' });
    expect(keys.consider([HARNESS], leading([]), true, retry)).toEqual({ kind: 'go' });
    expect(keys.consider([HARNESS], leading(['Brackle'], 'Rayzor'), true, retry)).toEqual({
      kind: 'go'
    });
    has('Brackle');
    has('Squirrelsp');
    expect(keys.consider([HARNESS], leading(), true, retry)).toEqual({ kind: 'go' });
    expect(keys.holding).toBe(false);
    expect(retried).toBe(0);
    expect(notices).toEqual([]);
  });

  it('holds while the members are asked, and asks for the walk again once all carry one', () => {
    asking = ['Brackle', 'Squirrelsp'];
    const held = keys.consider([HARNESS], leading(), true, retry);
    expect(held).toEqual({
      kind: 'held',
      said: t('automation.partyKeys.asking', {
        who: 'Brackle, Squirrelsp',
        item: 'climbing harness',
        into: 'Cliff Face'
      })
    });
    has('Brackle');
    keys.onCharacter(leading());
    expect(keys.holding).toBe(true);
    expect(retried).toBe(0);
    has('Squirrelsp');
    keys.onCharacter(leading());
    expect(keys.holding).toBe(false);
    expect(retried).toBe(1);
    // Asked once, however many states came meanwhile.
    expect(notices).toHaveLength(1);
    expect(keys.shortfall).toBeNull();
  });

  it('gets one for a member who has none without asking them or the player, and walks', () => {
    asking = ['Brackle'];
    has('Squirrelsp');
    keys.consider([HARNESS], leading(), true, retry);
    lacks('Brackle');
    keys.onCharacter(leading());
    expect(got).toEqual([[keyWant(HARNESS).key, true]]);
    expect(keys.shortfall).toBeNull();
    expect(retried).toBe(0);
    outfitted?.();
    expect(retried).toBe(1);
  });

  it('stops for the player where the getting fails part-way', () => {
    asking = ['Brackle', 'Squirrelsp'];
    keys.consider([HARNESS], leading(), true, retry);
    has('Brackle');
    lacks('Squirrelsp');
    keys.onCharacter(leading());
    expect(keys.shortfall).toBeNull();
    failed();
    expect(keys.shortfall).toEqual({
      who: ['Squirrelsp'],
      item: 'climbing harness',
      into: 'Cliff Face',
      anotherWay: true
    });
    // The same object until it is answered: the walk push compares it by identity.
    expect(keys.shortfall).toBe(keys.shortfall);
    expect(notices.at(-1)).toBe(
      t('automation.partyKeys.choose', { who: 'Squirrelsp', item: 'climbing harness' })
    );
    expect(retried).toBe(0);
    expect(round).toEqual([]);
  });

  it('walks round every exit asking for it when the player chooses another way', () => {
    brackleSaysNo(true);
    keys.answer('another-way', leading());
    expect(round).toEqual(['14/100 d']);
    expect(retried).toBe(1);
    expect(keys.holding).toBe(false);
    expect(got).toHaveLength(1);
    // Answered: a second press finds nothing waiting, and says so.
    keys.answer('another-way', leading());
    expect(notices.at(-1)).toBe(t('automation.partyKeys.nothingWaits'));
    expect(retried).toBe(1);
  });

  it('tries again when the player chooses to get it, asking the member first, and walks once done', () => {
    brackleSaysNo(true);
    outfit = 'held';
    keys.answer('get', leading());
    expect(got.at(-1)).toEqual([keyWant(HARNESS).key, false]);
    expect(keys.holding).toBe(false);
    expect(retried).toBe(0);
    outfitted?.();
    expect(retried).toBe(1);
    expect(round).toEqual([]);
  });

  it('asks for the walk again at once where the outfit finds everyone carrying one', () => {
    brackleSaysNo(true);
    outfit = 'go';
    keys.answer('get', leading());
    expect(retried).toBe(1);
  });

  it('says a lap has only the one answer, and keeps the choice standing', () => {
    brackleSaysNo(false);
    expect(keys.holding).toBe(true);
    expect(keys.shortfall?.anotherWay).toBe(false);
    const words = { who: 'Brackle', item: 'climbing harness', into: 'Cliff Face' };
    expect(notices.at(-1)).toBe(t('automation.partyKeys.chooseLap', words));
    keys.answer('another-way', leading());
    expect(notices.at(-1)).toBe(t('automation.partyKeys.noOtherWay', words));
    expect(keys.shortfall).not.toBeNull();
    expect(round).toEqual([]);
    expect(retried).toBe(0);
  });

  it('walks on with a member silent past the deadline, said once', () => {
    asking = ['Brackle'];
    has('Squirrelsp');
    keys.consider([HARNESS], leading(), true, retry);
    keys.onClock(leading());
    expect(keys.holding).toBe(true);
    now += DEFAULT_INTERNAL.tuning.remotes.stopperReplyMs + 1;
    keys.onClock(leading());
    expect(keys.holding).toBe(false);
    expect(retried).toBe(1);
    expect(notices).toContain(
      t('automation.partyKeys.walkingOnSilent', {
        who: 'Brackle',
        item: 'climbing harness',
        into: 'Cliff Face'
      })
    );
    expect(got).toEqual([]);
  });

  it('asks a member who said no again at the next walk, and nobody else', () => {
    brackleSaysNo(true);
    expect(keys.shortfall).not.toBeNull();
    expect(dropped).toEqual([]);
    keys.letGo();
    // Brackle may have got one since: the next walk asks, and waits for the answer.
    expect(keys.consider([HARNESS], leading(), true, retry).kind).toBe('held');
    expect(dropped).toEqual([`Brackle ${keyWant(HARNESS).key}`]);
    expect(keys.shortfall).toBeNull();
    has('Brackle');
    keys.onCharacter(leading());
    expect(retried).toBe(1);
    expect(keys.consider([HARNESS], leading(), true, retry)).toEqual({ kind: 'go' });
    expect(dropped).toHaveLength(1);
  });

  it('lets go of a stopped walk and of a character out of the realm', () => {
    brackleSaysNo(true);
    keys.letGo();
    expect(keys.shortfall).toBeNull();
    keys.consider([HARNESS], leading(), true, retry);
    keys.onCharacter({ ...leading(), phase: 'unknown' });
    expect(keys.holding).toBe(false);
    expect(retried).toBe(0);
  });
});

describe('the items a way asks of everyone', () => {
  const step = (from: string, over: Partial<RouteStep>): RouteStep =>
    ({
      from,
      to: `${from}+`,
      direction: 'n',
      name: `past ${from}`,
      requirement: null,
      ...over
    }) as RouteStep;
  const item = (keyId: number, ticket = false): RouteStep['requirement'] =>
    ({ kind: 'item', raw: `Item: ${keyId}`, keyId, ...(ticket ? { ticket } : {}) }) as never;
  const names = (id: number): string | undefined =>
    ({ 77: 'climbing harness', 191: 'rope and grapple' })[id];

  it('is each `Item:` exit, folded per item, and never a locked door or an unnamed item', () => {
    const steps = [
      step('1/1', {}),
      step('1/2', { requirement: item(77), direction: 'd', name: 'Cliff Face' }),
      step('1/3', { requirement: { kind: 'key', raw: 'Key: 5', keyId: 5 } as never }),
      step('1/4', { requirement: item(77), direction: 'u', name: 'Cliff Top' }),
      step('1/5', { requirement: item(191) }),
      step('1/6', { requirement: item(4000) })
    ];
    expect(keysAlong(steps, names)).toEqual([
      {
        item: { id: 77, name: 'climbing harness' },
        exits: [
          { from: '1/2', direction: 'd', into: 'Cliff Face' },
          { from: '1/4', direction: 'u', into: 'Cliff Top' }
        ]
      },
      {
        item: { id: 191, name: 'rope and grapple' },
        exits: [{ from: '1/5', direction: 'n', into: 'past 1/5' }]
      }
    ]);
  });

  it('asks nothing for a ticket exit GreaterMUD loads plain', () => {
    const steps = [step('1/2', { requirement: item(77, true) })];
    expect(keysAlong(steps, names, { family: 'greatermud' })).toEqual([]);
    expect(keysAlong(steps, names, { family: 'majormud' })).toHaveLength(1);
  });
});

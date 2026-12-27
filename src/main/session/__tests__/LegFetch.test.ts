import { beforeEach, describe, expect, it } from 'vitest';

import { t } from '../../app/i18n';
import type { LapCollect } from '../../automation/LoopRetry';
import { DEFAULT_INTERNAL } from '../../../shared/internal';
import type { ItemAsk, Route, WorldItem } from '../../../shared/world';
import { askedCounter } from '../askedCounter';
import { LegFetch } from '../LegFetch';
import type { OutfitVerdict } from '../StopperOutfit';

/* Rayzor's necromancer (2026-12-27): a potion and a raft for each trip, fetched while the lap waits. */
const CAVE = '9/1431';
const refused: Route = { steps: [], cost: 0, blocked: true };
const way: Route = { steps: [], cost: 1, blocked: false };

let collect: LapCollect;
let party: OutfitVerdict;
let collecting: boolean;
let calls: string[];
let fetch: LegFetch;

beforeEach(() => {
  collect = { kind: 'collecting', items: 'potion of levitation' };
  party = { kind: 'go' };
  collecting = true;
  calls = [];
  fetch = new LegFetch({
    collect: () => {
      calls.push('collect');
      return collect;
    },
    outfitParty: (_leg, _to, afresh) => {
      calls.push(afresh ? 'party afresh' : 'party');
      return party;
    },
    collecting: () => collecting,
    hold: () => calls.push('hold'),
    release: () => calls.push('release'),
    notice: () => {}
  });
});

describe('what a leg to a stop with a clock waits for', () => {
  it('holds the lap for its own items, gives it back when the trip ends, then asks for the party', () => {
    expect(fetch.needs(refused, CAVE)).toEqual({ kind: 'held' });
    expect(fetch.busy).toBe(true);
    fetch.onCharacter();
    expect(calls).toEqual(['collect', 'hold']);
    collecting = false;
    fetch.onCharacter();
    fetch.onCharacter();
    expect(calls).toEqual(['collect', 'hold', 'release']);

    collecting = true;
    party = { kind: 'held', said: 'asking Soul' };
    expect(fetch.needs(way, CAVE)).toEqual({ kind: 'held' });
    collecting = false;
    fetch.onCharacter();
    party = { kind: 'go' };
    expect(fetch.needs(way, CAVE)).toEqual({ kind: 'go' });
    expect(fetch.busy).toBe(false);
  });

  /* `Supplies` takes the lap and is refused inside the same call: a purse too short for the raft. */
  it('gives the lap back where a trip took it and was refused at its start', () => {
    collect = { kind: 'refused', why: 'the purse is short' };
    expect(fetch.needs(refused, CAVE).kind).toBe('refused');
    expect(fetch.busy).toBe(false);
    expect(calls).toEqual(['collect', 'release']);
  });

  it('asks the party afresh once a leg, not each time a fight on the way plans it again', () => {
    fetch.needs(way, CAVE);
    fetch.needs(way, CAVE);
    fetch.needs(way, '16/115');
    fetch.needs(way, CAVE);
    expect(calls.filter((call) => call !== 'release')).toEqual([
      'party afresh',
      'party',
      'party afresh',
      'party afresh'
    ]);
  });

  it('takes the lap again when it asks during the trip, and starts no second trip', () => {
    fetch.needs(refused, CAVE);
    expect(fetch.needs(refused, CAVE)).toEqual({ kind: 'held' });
    expect(calls).toEqual(['collect', 'hold', 'hold']);
  });

  it('says why where nothing can be fetched, and leaves a leg wanting nothing to the lap', () => {
    collect = { kind: 'refused', why: 'nowhere to get it' };
    expect(fetch.needs(refused, CAVE)).toEqual({ kind: 'refused', why: 'nowhere to get it' });
    collect = { kind: 'nothing' };
    expect(fetch.needs(refused, CAVE)).toEqual({ kind: 'go' });
    party = { kind: 'refused', why: 'Soul has none' };
    expect(fetch.needs(way, CAVE)).toEqual({ kind: 'refused', why: 'Soul has none' });
    expect(calls).not.toContain('hold');
  });

  it('gives the leg up once its trips are spent, and starts over at its next turn', () => {
    const tries = DEFAULT_INTERNAL.tuning.loop.legFetchTries;
    const trip = (): ReturnType<LegFetch['needs']> => {
      collecting = true;
      const answer = fetch.needs(refused, CAVE);
      collecting = false;
      fetch.onCharacter();
      return answer;
    };
    for (let made = 0; made < tries; made += 1) expect(trip()).toEqual({ kind: 'held' });
    expect(trip()).toEqual({
      kind: 'refused',
      why: t('automation.loops.fetchesSpent', { tries })
    });
    expect(trip()).toEqual({ kind: 'held' });
  });
});

describe('a person as the counter for an item no shop sells', () => {
  const ask: ItemAsk = {
    room: '6/645',
    roomName: "Alchemist's Hut",
    say: 'ask gnome alchemist potion',
    steps: 19
  };
  const from = { kind: 'asked' as const, who: 'gnome alchemist', room: '6/645', price: 10_000 };
  const counter = (given: NonNullable<WorldItem['from']>[number], asks = [ask]) =>
    askedCounter([992], {
      item: () => ({ id: 992, name: 'potion of levitation', from: [given] }),
      asks: () => asks
    });

  it('is the room it is asked for in, at the copper the script takes', () => {
    expect(counter(from)).toEqual({
      room: '6/645',
      at: { map: 6, room: 645 },
      shop: "Alchemist's Hut",
      item: { id: 992, name: 'potion of levitation' },
      asked: { say: 'ask gnome alchemist potion', price: 10_000 }
    });
  });

  it('is none for a summons or a handover that takes an item', () => {
    expect(counter({ ...from, takes: [570] })).toBeNull();
    expect(counter(from, [{ ...ask, summons: 'statue' }])).toBeNull();
  });
});

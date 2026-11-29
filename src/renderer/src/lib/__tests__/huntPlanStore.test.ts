import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  character,
  data,
  KOBOLDS,
  lap,
  OOZE,
  paced,
  savedCharacter,
  self,
  unpaced
} from './fixtures/hunt';
import { HuntPlanStore, type HuntApi } from '../huntPlanStore';
import { SELF_ID } from '../huntRated';
import { lairKey } from '../huntRows';
import { tuning } from '../tuning';
import {
  wireOf,
  type HuntEvaluateAsk,
  type HuntSearchAllAsk,
  type HuntSearchProgress
} from '@shared/huntPlan';
import type { HuntRealm } from '@shared/huntRealm';
import { asHuntSaved, NO_HUNT_SAVED, type HuntSaved } from '@shared/huntSaved';
import type { Addressed } from '@shared/ipc';

const SESSION = 'festus';
const D = data();

/** Main, answering at once with what the test last put in `realm`. */
function main(start: Partial<HuntRealm> = {}) {
  const realm: { now: HuntRealm } = {
    now: {
      data: D,
      planning: false,
      unreached: [],
      loopsShut: [],
      self: self(),
      saved: NO_HUNT_SAVED,
      ...start
    }
  };
  const evaluated: HuntEvaluateAsk[] = [];
  const saves: HuntSaved[] = [];
  const pools: HuntSearchAllAsk[] = [];
  let progress: ((message: Addressed<HuntSearchProgress>) => void) | null = null;
  let finish: ((found: null) => void) | null = null;
  const api: HuntApi = {
    // As a bridge does: each answer is a fresh copy.
    huntRealm: vi.fn(() => Promise.resolve(structuredClone(realm.now))),
    huntEvaluate: (_session, ask) => {
      evaluated.push(ask);
      // A level 9 character gets a third of what a level 20 one does.
      const exp = ask.members[0].char.level >= 20 ? 3000 : 1000;
      // Priced over the loops main holds now, as its answers are.
      const loops = (realm.now.data?.loops ?? []).map((loop) => lap(loop, exp * 2));
      return Promise.resolve(wireOf([paced(D, KOBOLDS, exp), unpaced(D, OOZE)], loops));
    },
    huntSwaps: () => Promise.resolve({ baseScore: 3000, slots: [] }),
    huntSearch: () => Promise.resolve(null),
    huntScore: (_session, ask) =>
      Promise.resolve(ask.gears.map(() => ({ exp: 3000, reason: '' as const, at: null }))),
    huntSearchAll: (_session, ask) => {
      pools.push(ask);
      if (ask.pool.length === 0) {
        // Main runs only the newest search of a pool: the one before answers null.
        finish?.(null);
        return Promise.resolve([]);
      }
      return new Promise((resolve) => {
        finish = resolve;
      });
    },
    huntSave: (_session, saved) => {
      saves.push(saved);
      return Promise.resolve(asHuntSaved(saved) !== null);
    },
    onHuntSearch: (handler) => {
      progress = handler;
      return () => {
        progress = null;
      };
    }
  };
  return {
    api,
    realm,
    evaluated,
    saves,
    pools,
    say: (payload: HuntSearchProgress, session = SESSION) => progress?.({ session, payload }),
    listening: () => progress !== null
  };
}

/** Runs the timers due in `ms` and every promise they start. */
const pass = async (ms = 10): Promise<void> => {
  await vi.advanceTimersByTimeAsync(ms);
};

describe("the hunting planner's store", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('asks main once a card is on screen, and prices the character on the tab', async () => {
    const realm = main();
    const store = new HuntPlanStore(realm.api, SESSION);
    expect(store.getView().state.realm).toBeNull();
    const unwatch = store.watch();
    await pass();
    const view = store.getView();
    expect(view.rated).toMatchObject({ self: true, name: 'Festus' });
    expect(realm.evaluated).toHaveLength(1);
    expect(view.list?.rows.map((row) => row.exp)).toEqual([6000]);
    expect(view.state.pricing).toBe(false);
    unwatch();
    store.dispose();
  });

  it('lists lairs while the loops are planned, and asks again until they arrive', async () => {
    const realm = main({ data: { ...D, loops: [] }, planning: true });
    const store = new HuntPlanStore(realm.api, SESSION);
    store.watch();
    await pass();
    expect(store.getView().kind).toBe('lairs');
    expect(store.getView().list?.rows.map((row) => row.key)).toEqual([lairKey(KOBOLDS.g)]);
    realm.realm.now = { ...realm.realm.now, data: D, planning: false };
    await pass(tuning().huntReaskMs);
    expect(realm.api.huntRealm).toHaveBeenCalledTimes(2);
    expect(store.getView().kind).toBe('loops');
    // Planned: nothing asks a third time.
    await pass(tuning().huntReaskMs * 3);
    expect(realm.api.huntRealm).toHaveBeenCalledTimes(2);
    store.dispose();
  });

  it('holds the data it has while main says the same again', async () => {
    const realm = main();
    const store = new HuntPlanStore(realm.api, SESSION);
    store.watch();
    store.noteSelf('Festus', 'level 20');
    await pass();
    const before = store.getView();
    store.noteSelf('Festus', 'level 21');
    await pass(tuning().huntReaskMs);
    expect(realm.api.huntRealm).toHaveBeenCalledTimes(2);
    expect(store.getView().data).toBe(before.data);
    expect(store.getView().list).toBe(before.list);
    expect(realm.evaluated).toHaveLength(1);
    store.dispose();
  });

  it('shows no figure for a character whose sheet has not been read', async () => {
    const realm = main({ self: null });
    const store = new HuntPlanStore(realm.api, SESSION);
    store.watch();
    store.noteSelf('Festus', '');
    await pass();
    const view = store.getView();
    expect(view.rated).toMatchObject({ name: 'Festus', char: null });
    expect(view.list).toBeNull();
    expect(realm.evaluated).toEqual([]);
    store.dispose();
  });

  it('rates a saved character instead, and the tab character again', async () => {
    const realm = main({ saved: { ...NO_HUNT_SAVED, savedAt: 5, chars: [savedCharacter()] } });
    const store = new HuntPlanStore(realm.api, SESSION);
    store.watch();
    await pass();
    store.rate('c1');
    await pass();
    expect(store.getView()).toMatchObject({ other: true, rated: { name: 'Cretin' } });
    expect(store.getView().list?.rows.map((row) => row.exp)).toEqual([2000]);
    store.rate(SELF_ID);
    await pass();
    expect(store.getView().other).toBe(false);
    // Priced before, so main is not asked again.
    expect(realm.evaluated).toHaveLength(2);
    store.dispose();
  });

  it('prices and saves an edit once it has rested, not on each keystroke', async () => {
    const realm = main({ saved: { ...NO_HUNT_SAVED, savedAt: 5, chars: [savedCharacter()] } });
    const store = new HuntPlanStore(realm.api, SESSION);
    store.watch();
    await pass();
    store.rate('c1');
    await pass();
    const priced = realm.evaluated.length;
    for (const level of [1, 12, 20]) {
      store.editRated((record) => ({ ...record, char: { ...record.char, level } }));
    }
    expect(realm.evaluated).toHaveLength(priced);
    expect(realm.saves).toEqual([]);
    expect(store.getView().state.pricing).toBe(true);
    await pass(2000);
    expect(realm.evaluated).toHaveLength(priced + 1);
    expect(realm.evaluated.at(-1)?.members[0].char.level).toBe(20);
    expect(realm.saves).toHaveLength(1);
    expect(realm.saves[0]?.chars[0]?.char.level).toBe(20);
    expect(store.getView().list?.rows.map((row) => row.exp)).toEqual([6000]);
    store.dispose();
  });

  it('lists the single monsters once one is chosen, and the lairs again for a lair', async () => {
    const realm = main({ data: { ...D, lairs: [KOBOLDS, { ...OOZE, via: 'resident' }] } });
    const store = new HuntPlanStore(realm.api, SESSION);
    store.watch();
    await pass();
    store.choose({ lair: OOZE.g });
    expect(store.getView().kind).toBe('singles');
    expect(store.getView().selected?.key).toBe(lairKey(OOZE.g));
    store.choose({ lair: KOBOLDS.g });
    expect(store.getView().kind).toBe('lairs');
    store.dispose();
  });

  it('keeps the single monsters listed while the loops are still planned', async () => {
    const lairs = [KOBOLDS, { ...OOZE, via: 'resident' as const }];
    const realm = main({
      data: { ...D, lairs, loops: [] },
      planning: true,
      saved: { ...NO_HUNT_SAVED, savedAt: 5, kind: 'singles' }
    });
    const store = new HuntPlanStore(realm.api, SESSION);
    store.watch();
    await pass();
    expect(store.getView().kind).toBe('singles');
    store.dispose();
  });

  it('keeps a spot chosen for the tab character under a saved character of its name', async () => {
    const realm = main();
    const store = new HuntPlanStore(realm.api, SESSION);
    store.watch();
    await pass();
    store.choose({ lair: KOBOLDS.g });
    expect(store.getView().kind).toBe('lairs');
    expect(store.getView().selected?.key).toBe(lairKey(KOBOLDS.g));
    await pass(2000);
    expect(realm.saves.at(-1)?.chars).toMatchObject([{ name: 'Festus', lair: KOBOLDS.g }]);
    // Still the character on the tab, priced as before.
    expect(store.getView().rated.self).toBe(true);
    expect(realm.evaluated).toHaveLength(1);
    store.dispose();
  });

  it('adds a blank character that is rated for nothing until it is pasted', async () => {
    const realm = main();
    const store = new HuntPlanStore(realm.api, SESSION);
    store.watch();
    await pass();
    const id = store.addCharacter();
    expect(id).not.toBeNull();
    await pass(2000);
    expect(store.getView()).toMatchObject({ other: true, rated: { guessed: true }, list: null });
    expect(realm.evaluated).toHaveLength(1);
    const read = store.paste('Name: Soul\nLevel: 20\nClass: Warrior\nRace: Human   Exp: 1\n');
    expect(read?.found.map((one) => one.kind)).toContain('level');
    await pass(2000);
    expect(store.getView().rated).toMatchObject({ name: 'Soul', guessed: false });
    expect(realm.evaluated).toHaveLength(2);
    // The tab character has no paste: its sheet is the game's.
    store.rate(SELF_ID);
    expect(store.paste('Level: 3')).toBeNull();
    store.dispose();
  });

  it('never edits what the game says is worn: a swap is kept as a set of its own', async () => {
    const realm = main();
    const store = new HuntPlanStore(realm.api, SESSION);
    store.watch();
    await pass();
    store.wear('head', 11);
    const { rated } = store.getView();
    expect(rated.sets[0]?.gear).toEqual({ head: 10 });
    expect(rated.sets[rated.active]?.gear).toEqual({ head: 11 });
    expect(rated.active).toBe(1);
    // The copy is the character's own, so a change to it is made in place.
    store.wear('head', 0);
    expect(store.getView().rated.sets).toHaveLength(2);
    store.dispose();
  });

  it('says how far the search of every lair has got, and stops it by asking for an empty pool', async () => {
    const realm = main();
    const store = new HuntPlanStore(realm.api, SESSION);
    store.watch();
    await pass();
    void store.searchBest();
    await pass();
    // The lair that pays leads; the one that does not is still worth a search for gear that makes it pay.
    expect(realm.pools[0]?.pool).toEqual([KOBOLDS.g, OOZE.g]);
    expect(store.getView().state.search).toMatchObject({ state: 'running', done: 0, of: 2 });
    // Another character's search is not this card's.
    realm.say({ done: 9, of: 9, lair: OOZE.g }, 'soul');
    expect(store.getView().state.search).toMatchObject({ done: 0 });
    realm.say({ done: 1, of: 2, lair: KOBOLDS.g });
    expect(store.getView().state.search).toMatchObject({ done: 1, lair: KOBOLDS.g });
    store.stopSearch();
    await pass();
    expect(realm.pools[1]?.pool).toEqual([]);
    expect(store.getView().state.search).toEqual({ state: 'stopped' });
    expect(realm.listening()).toBe(false);
    store.dispose();
  });

  it('stops a search when another character is rated, so its finds go to nobody', async () => {
    const realm = main({ saved: { ...NO_HUNT_SAVED, savedAt: 5, chars: [savedCharacter()] } });
    const store = new HuntPlanStore(realm.api, SESSION);
    store.watch();
    await pass();
    void store.searchBest();
    await pass();
    // The positive control: the search was under way.
    expect(store.getView().state.search.state).toBe('running');
    store.rate('c1');
    await pass();
    expect(realm.pools.at(-1)?.pool).toEqual([]);
    realm.say({ done: 1, of: 2, lair: KOBOLDS.g });
    expect(store.getView().state.search).toEqual({ state: 'idle' });
    expect(store.getView().rated.sets).toHaveLength(1);
    store.dispose();
  });

  it('asks main again for each change of the tab character, no sooner than the re-ask time', async () => {
    const realm = main();
    const store = new HuntPlanStore(realm.api, SESSION);
    store.watch();
    store.noteSelf('Festus', 'level 20');
    await pass();
    store.noteSelf('Festus', 'level 21');
    await vi.advanceTimersByTimeAsync(tuning().huntReaskMs - 10);
    store.noteSelf('Festus', 'level 22');
    await pass(tuning().huntReaskMs * 2);
    expect(vi.mocked(realm.api.huntRealm).mock.calls.length).toBeGreaterThanOrEqual(3);
    store.dispose();
  });

  it('writes what is unsaved when the last reader goes', async () => {
    const realm = main();
    const store = new HuntPlanStore(realm.api, SESSION);
    store.watch();
    await pass();
    store.setFilter({ hideUnsafe: false });
    expect(realm.saves).toEqual([]);
    store.dispose();
    expect(realm.saves.at(-1)?.filter.hideUnsafe).toBe(false);
  });

  it('keeps the tab character sheet out of the document main validates', async () => {
    const realm = main();
    const store = new HuntPlanStore(realm.api, SESSION);
    store.watch();
    await pass();
    store.editRated((record) => ({
      ...record,
      char: { ...record.char, ...character({ restFrom: 60 }) }
    }));
    await pass(2000);
    expect(asHuntSaved(realm.saves.at(-1))).not.toBeNull();
    expect(store.getView().state.saveRefused).toBe(false);
    store.dispose();
  });
});

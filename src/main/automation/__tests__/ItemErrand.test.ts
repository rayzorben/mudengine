import { beforeEach, describe, expect, it } from 'vitest';

import { ItemErrand, type ItemPlanner, type ItemSources } from '../ItemErrand';
import { tuning } from '../../app/tuning';
import { t } from '../../app/i18n';
import { notesOf } from '../../app/copyMatch';
import { EMPTY_CHARACTER, type CharacterState } from '../../../shared/character';
import type { SafetyDecision } from '../../../shared/automation';
import { type SupplyItem } from '../../../shared/packConfig';
import type { Loop } from '../../../shared/loops';
import type { BuyingPlace, DropPlace, Route } from '../../../shared/world';
import type { FetchStep, PlannedFetch } from '../../../shared/navigation';

const KEY = { id: 4211, name: 'black star key' };

const OWED: Route = {
  steps: [{ from: '1/1', to: '1/2' }] as unknown as Route['steps'],
  cost: 1,
  blocked: false
} as Route;

/** In the realm, carrying nothing. */
function ready(over: Partial<CharacterState> = {}): CharacterState {
  const base = structuredClone(EMPTY_CHARACTER);
  return { ...base, phase: 'in-game', ...over };
}

/** In the realm with the key — or whatever else is named — in the pack. */
function carrying(...names: string[]): CharacterState {
  const base = ready();
  const held = names.length === 0 ? ['black star key'] : names;
  return {
    ...base,
    inventory: {
      ...base.inventory,
      items: held.map((name) => ({ name }))
    } as CharacterState['inventory']
  };
}

const ROPE = { id: 191, name: 'rope and grapple' };
const TALISMAN = { id: 570, name: 'amber talisman' };

let notices: string[];
let decisions: SafetyDecision[];
let sources: ItemSources;
let bought: SupplyItem[];
let loops: Loop[];
let walked: Route[];
let taking: string[];
let buying: boolean;
let stoppedBuying: string[];
let looping: boolean;
let partyHolds: boolean;
let keptNames: string[];
let walkedTo: string[];
let walkingNow: boolean;
let said: string[];
let sentHooks: Array<() => void>;
let listed: number;
let takenBack: number;
let stillQueued: boolean;
let laps: number;
/** The monsters at whose death the item is asked for. */
let atDeathOf: string[];
/** The session's auto-combat switch, as `SessionSwitches` holds it. */
let combat: boolean;

function errand(over: Partial<ItemPlanner> = {}, now?: () => number): ItemErrand {
  const planner: ItemPlanner = {
    here: () => '1/1',
    sourcesOf: () => sources,
    sourcesFrom: () => sources,
    buy: (row) => {
      bought.push(row);
      buying = true;
      return null;
    },
    buying: () => buying,
    stopBuying: (reason) => {
      buying = false;
      stoppedBuying.push(reason);
    },
    stepOut: () => null,
    roamed: () => [],
    laps: () => laps,
    runLoop: (loop) => {
      loops.push(loop);
      looping = true;
      return null;
    },
    looping: () => looping,
    partyHolds: () => partyHolds,
    stopLoop: () => {
      looping = false;
    },
    switches: {
      on: () => combat,
      set: (_name, on) => {
        combat = on;
      }
    },
    fightFor: () => {},
    stopFighting: () => {},
    alsoTake: (name, from) => {
      taking.push(name);
      if (from !== undefined) atDeathOf.push(from);
    },
    stopTaking: (name) => {
      taking = taking.filter((entry) => entry !== name);
    },
    walk: (route) => {
      walked.push(route);
      return null;
    },
    kept: (name) => keptNames.includes(name),
    walkTo: (room) => {
      walkedTo.push(room);
      return null;
    },
    walking: () => walkingNow,
    say: (command, onSent) => {
      said.push(command);
      sentHooks.push(onSent);
      return true;
    },
    saying: () => stillQueued,
    listPack: (onSent) => {
      listed += 1;
      sentHooks.push(onSent);
      return true;
    },
    takeBack: () => {
      takenBack += 1;
    },
    ...over
  };
  return new ItemErrand(
    planner,
    {
      notice: (message) => notices.push(message),
      decided: (decision) => decisions.push(decision)
    },
    now
  );
}

beforeEach(() => {
  atDeathOf = [];
  notices = [];
  decisions = [];
  bought = [];
  stoppedBuying = [];
  loops = [];
  walked = [];
  taking = [];
  buying = false;
  looping = false;
  partyHolds = false;
  keptNames = [];
  walkedTo = [];
  walkingNow = false;
  said = [];
  sentHooks = [];
  listed = 0;
  takenBack = 0;
  stillQueued = true;
  laps = 0;
  combat = true;
  sources = { shops: [], ...dropped([]) };
});

/** Lairs as `WorldGraph.droppingPlaces` hands them over: each dropper named beside them. */
function dropped(lairs: DropPlace[]): Pick<ItemSources, 'droppers' | 'lairs' | 'asks'> {
  const mobs = [...new Set(lairs.map((lair) => lair.mob))];
  return {
    droppers: mobs.map((mob) => ({ mob, placed: lairs.filter((lair) => lair.mob === mob).length })),
    lairs,
    asks: []
  };
}

/**
 * One counter, as `WorldGraph.buyingPlaces` hands it over: a room, not a name.
 * `detour` is what stopping there adds to the journey, in plain steps.
 */
function counter(over: Partial<BuyingPlace> = {}): BuyingPlace {
  return {
    map: 1,
    room: 42,
    roomName: 'Locksmith Row',
    shop: 'Locksmith',
    markup: 100,
    detour: 6,
    moves: 12,
    ...over
  };
}

describe('collecting what a route needs', () => {
  /* The commonest case for a key: it was collected on an earlier trip. */
  it('walks straight off when the pack already holds it', () => {
    const auto = errand();
    expect(auto.collect([KEY], OWED, carrying())).toBeNull();
    expect(walked).toEqual([OWED]);
    expect(bought).toHaveLength(0);
    expect(loops).toHaveLength(0);
  });

  /*
   * Bought before found where both are known: a counter is a fixed price and a
   * walk, and a drop is a fight and a chance. The row is a session row with a
   * floor of one and is written nowhere.
   */
  it('buys it where the realm names a shop', () => {
    sources = { shops: [counter()], ...dropped([]) };
    const auto = errand();
    expect(auto.collect([KEY], OWED, ready())).toBeNull();
    /*
     * **Addressed by room.** `at` is what `shopRoom` resolves without asking
     * anything further; a bare `shop` name sends it back through `shopPlace`,
     * which refuses a name standing in several rooms.
     */
    expect(bought).toEqual([
      {
        name: 'black star key',
        min: 1,
        max: 1,
        shop: 'Locksmith',
        at: { map: 1, room: 42 },
        buy: true,
        doneOnFound: false
      }
    ]);
    expect(walked).toHaveLength(0);

    // The pack holds it: the route the player asked for is walked.
    auto.onCharacter(carrying());
    expect(walked).toEqual([OWED]);
    expect(decisions.at(-1)).toMatchObject({ action: 'collect', acted: true });
  });

  /*
   * Issue 29: a fetch's legs go around what the way goes around, and the first
   * leg is planned as the item is started on, before anything is under way.
   */
  it('names the way owed as each leg is planned, asked for or bought, first item and next', () => {
    const owed: Array<Route | null> = [];
    const auto: ItemErrand = errand({
      walkTo: () => {
        owed.push(auto.owed);
        return null;
      },
      buy: () => {
        owed.push(auto.owed);
        return null;
      }
    });
    const ask = {
      room: '8/459',
      roomName: "Commander's Office",
      say: 'ask commander orb',
      steps: 9
    };
    sources = { shops: [], ...dropped([]), asks: [ask] };
    expect(auto.owed).toBeNull();
    expect(auto.collect([KEY, ROPE], OWED, ready())).toBeNull();
    expect(owed).toEqual([OWED]);
    expect(auto.owed).toBe(OWED);
    sources = { shops: [counter()], ...dropped([]) };
    auto.onCharacter(carrying());
    expect(owed).toEqual([OWED, OWED]);
    auto.onCharacter(carrying(KEY.name, ROPE.name));
    expect(walked).toEqual([OWED]);
    expect(auto.owed).toBeNull();
  });

  it('owes no way once the first leg is refused', () => {
    sources = { shops: [counter()], ...dropped([]) };
    const auto = errand({ buy: () => 'no way there' });
    expect(auto.collect([KEY], OWED, ready())).not.toBeNull();
    expect(auto.owed).toBeNull();
  });

  /* *Acquire item*: the same fetch with no way owed, and a pack that holds it is said. */
  it('acquires one item and walks nowhere after', () => {
    sources = { shops: [counter()], ...dropped([]) };
    const auto = errand();
    expect(auto.acquire(KEY, ready())).toBeNull();
    expect(bought).toHaveLength(1);
    auto.onCharacter(carrying());
    expect(walked).toHaveLength(0);
    expect(auto.running).toBe(false);
  });

  it('says so when asked to acquire what the pack already holds', () => {
    const auto = errand();
    expect(auto.acquire(KEY, carrying())).toBe(
      t('automation.collect.refusalAlreadyCarried', { item: KEY.name })
    );
    expect(bought).toHaveLength(0);
  });

  /* *Run it* rides through the errand to the walk it ends in (todo 06). */
  it('carries a run through to the walk it ends in', () => {
    const runs: boolean[] = [];
    sources = { shops: [counter()], ...dropped([]) };
    const auto = errand({
      walk: (route, run) => {
        walked.push(route);
        runs.push(run);
        return null;
      }
    });
    expect(auto.collect([KEY], OWED, carrying(), true)).toBeNull();
    expect(runs).toEqual([true]);
    expect(auto.collect([KEY], OWED, ready(), true)).toBeNull();
    auto.onCharacter(carrying());
    expect(walked).toEqual([OWED, OWED]);
    expect(runs).toEqual([true, true]);
  });

  /*
   * Found: a loop over the rooms the realm says its droppers live in, with the
   * name added to what the character picks up for as long as the errand runs.
   */
  it('hunts for it where only a monster drops it', () => {
    sources = {
      shops: [],
      ...dropped([
        { id: '1/816', name: 'Graveyard', mob: 'fierce zombie', steps: 4 },
        { id: '1/833', name: 'Crypt', mob: 'fierce zombie', steps: 6 }
      ])
    };
    const auto = errand();
    expect(auto.collect([KEY], OWED, ready())).toBeNull();
    expect(loops).toHaveLength(1);
    expect(loops[0]!.stops).toEqual([{ room: 'Graveyard 1/816' }, { room: 'Crypt 1/833' }]);
    // Picked up while the errand runs, and only while it runs.
    expect(taking).toEqual(['black star key']);

    auto.onCharacter(carrying());
    expect(taking).toEqual([]);
    expect(looping).toBe(false);
    expect(walked).toEqual([OWED]);
  });

  /*
   * A lair is a fight: with auto-combat off the fetch turns it on for the
   * kill (Ray, 2026-12-20, the stone hand from the saracen commander), and
   * Walk it walks the way with it on.
   */
  describe('auto-combat off', () => {
    const ZOMBIES = [{ id: '1/816', name: 'Graveyard', mob: 'fierce zombie', steps: 4 }];
    const onFor = t('automation.collect.combatOnFor', { mob: 'fierce zombie', item: KEY.name });

    beforeEach(() => {
      combat = false;
      sources = { shops: [], ...dropped(ZOMBIES) };
    });

    it('turns it on to hunt, and leaves it on for Walk it', () => {
      const auto = errand();
      expect(auto.collect([KEY], OWED, ready(), false, true)).toBeNull();
      expect(combat).toBe(true);
      expect(notices).toContain(onFor);
      expect(loops).toHaveLength(1);
      auto.onCharacter(carrying());
      expect(walked).toEqual([OWED]);
      expect(combat).toBe(true);
      expect(notices).toContain(t('automation.collect.combatKeptForWalk'));
    });

    it('turns it off again before Run it walks the way', () => {
      let atWalk: boolean | null = null;
      const auto = errand({
        walk: (route) => {
          atWalk = combat;
          walked.push(route);
          return null;
        }
      });
      expect(auto.collect([KEY], OWED, ready(), true)).toBeNull();
      expect(combat).toBe(true);
      auto.onCharacter(carrying());
      expect(atWalk).toBe(false);
      expect(notices).toContain(t('automation.collect.combatOffAfter'));
    });

    it('turns it off again before a way no Walk it pressed (a trainer trip)', () => {
      const auto = errand();
      expect(auto.collect([KEY], OWED, ready())).toBeNull();
      auto.onCharacter(carrying());
      expect(walked).toEqual([OWED]);
      expect(combat).toBe(false);
      expect(notices).not.toContain(t('automation.collect.combatKeptForWalk'));
    });

    it('keeps it on for Walk it only once the way is walked, and gives it back when it never is', () => {
      let refuse = 'a move is on the wire';
      let clock = 0;
      const auto = errand(
        {
          walk: (route) => {
            if (refuse !== '') return refuse;
            walked.push(route);
            return null;
          }
        },
        () => clock
      );
      expect(auto.collect([KEY], OWED, ready(), false, true)).toBeNull();
      auto.onCharacter(carrying());
      expect(combat).toBe(true);
      expect(notices).not.toContain(t('automation.collect.combatKeptForWalk'));
      clock = tuning().walk.errandHandoverMs;
      auto.onCharacter(carrying());
      expect(auto.running).toBe(false);
      expect(combat).toBe(false);
      refuse = '';
      expect(walked).toEqual([]);
    });

    it('turns it off again after a fetch with nothing owed', () => {
      const auto = errand();
      expect(auto.acquire(KEY, ready())).toBeNull();
      auto.onCharacter(carrying());
      expect(combat).toBe(false);
    });

    it('turns it off again when the hunt is refused', () => {
      const why = 'no loop';
      expect(errand({ runLoop: () => why }).collect([KEY], OWED, ready())).toBe(why);
      expect(combat).toBe(false);
      expect(notices).toEqual([onFor, why, t('automation.collect.combatOffAfter')]);
    });

    it("leaves the player's own Off during the hunt as it is", () => {
      const auto = errand();
      expect(auto.collect([KEY], OWED, ready(), false, true)).toBeNull();
      combat = false;
      auto.onCharacter(carrying());
      expect(combat).toBe(false);
      expect(notices).not.toContain(t('automation.collect.combatKeptForWalk'));
    });
  });

  /*
   * A key the player's own list names is kept; a thing bought for one door is
   * not, and which happened is said.
   */
  it('says whether what it collected stays in the pack', () => {
    sources = { shops: [counter()], ...dropped([]) };
    keptNames = ['black star key'];
    const auto = errand();
    auto.collect([KEY], OWED, ready());
    auto.onCharacter(carrying());
    expect(notices).toContain(t('automation.collect.gotAndKept', { item: 'black star key' }));
  });

  /* A light for a long dark way is a count, and says what it is for (todo 11). */
  it('buys as many as are wanted, and walks once the pack holds them all', () => {
    sources = { shops: [counter()], ...dropped([]) };
    const auto = errand();
    const torch = { id: 175, name: 'torch', count: 2, dark: true };
    expect(auto.collect([torch], OWED, carrying('torch'))).toBeNull();
    expect(bought).toMatchObject([{ name: 'torch', min: 2, max: 2 }]);
    auto.onCharacter(carrying('torch'));
    expect(walked).toHaveLength(0);
    auto.onCharacter(carrying('torch', 'torch'));
    expect(walked).toEqual([OWED]);
    expect(notices).toContain(t('automation.collect.gotForTheDark', { item: 'torch' }));
    expect(decisions.at(-1)?.because).toBe(t('automation.collect.becauseDark', { item: 'torch' }));
  });

  it('is under way while the lap it hunts on starts', () => {
    sources = {
      shops: [],
      ...dropped([{ id: '1/816', name: 'Graveyard', mob: 'zombie', steps: 4 }])
    };
    let runningAtStart: boolean | null = null;
    const auto: ItemErrand = errand({
      runLoop: () => {
        runningAtStart = auto.running;
        return null;
      }
    });
    auto.collect([KEY], OWED, ready());
    expect(runningAtStart).toBe(true);
  });

  it('refuses out loud where the realm names no source', () => {
    const auto = errand();
    const refused = auto.collect([KEY], OWED, ready());
    expect(refused).not.toBeNull();
    expect(walked).toHaveLength(0);
    expect(decisions.at(-1)).toMatchObject({ action: 'collect', acted: false });
  });

  /*
   * The reported case (2026-09-21): the Dao Lord run stopped at its second
   * step with *the realm names nowhere this comes from*, said of a head the
   * saracen raider drops in sixteen rooms 88 moves away. `droppingPlaces` now
   * answers realm-wide; where it still has no ring to send the character to,
   * the refusal says which of the three that is, and a sentence about
   * placement names only the droppers the realm places.
   */
  it('names the dropper when the realm places it nowhere this character can reach', () => {
    sources = {
      shops: [],
      asks: [],
      droppers: [{ mob: 'saracen raider', placed: 16 }],
      lairs: []
    };
    const refused = errand().collect([KEY], OWED, ready());
    expect(refused).toBe(
      t('automation.collect.refusalDropperUnreachable', { mobs: 'saracen raider' })
    );
    expect(loops).toHaveLength(0);
    expect(taking).toEqual([]);
    expect(decisions.at(-1)).toMatchObject({ action: 'collect', acted: false });
  });

  it('says a dropper the realm only summons is not somewhere to go', () => {
    sources = {
      shops: [],
      asks: [],
      droppers: [{ mob: 'dao lord', placed: 0 }],
      lairs: []
    };
    const refused = errand().collect([KEY], OWED, ready());
    expect(refused).toBe(
      t('automation.collect.refusalNoWayToGet', {
        item: KEY.name,
        why: t('automation.collect.refusalDropperUnplaced', { mobs: 'dao lord' })
      })
    );
    expect(loops).toHaveLength(0);
  });

  it('leaves a summoned dropper out of a sentence about where the placed one is', () => {
    sources = {
      shops: [],
      asks: [],
      droppers: [
        { mob: 'ghost of the tomb', placed: 0 },
        { mob: 'saracen raider', placed: 16 }
      ],
      lairs: []
    };
    const refused = errand().collect([KEY], OWED, ready());
    expect(refused).toBe(
      t('automation.collect.refusalDropperUnreachable', { mobs: 'saracen raider' })
    );
    expect(refused).not.toContain('ghost of the tomb');
  });

  it('refuses before setting off where a later item drops only from a monster the realm summons', () => {
    const auto = errand({
      sourcesOf: (item) =>
        item.id === KEY.id
          ? { shops: [counter()], ...dropped([]) }
          : { shops: [], ...dropped([]), droppers: [{ mob: 'dao lord', placed: 0 }] }
    });
    const why = t('automation.collect.refusalDropperUnplaced', { mobs: 'dao lord' });
    expect(auto.collect([KEY, ROPE], OWED, ready())).toBe(
      t('automation.collect.refusalNoWayToGet', { item: ROPE.name, why })
    );
    expect(bought).toHaveLength(0);
  });

  /* The Large Chamber guardian drops the stone key behind the bone key's door. */
  it('sets off for the first item where the second drops from a monster it opens the way to', () => {
    const auto = errand({
      sourcesOf: (item) =>
        item.id === KEY.id
          ? { shops: [counter()], ...dropped([]) }
          : { shops: [], ...dropped([]), droppers: [{ mob: 'ogre', placed: 1 }] }
    });
    expect(auto.collect([KEY, ROPE], OWED, ready())).toBeNull();
    expect(bought).toHaveLength(1);
  });

  it('fetches a planned item where the plan gets it, without judging its sources again', () => {
    const step: FetchStep = {
      kind: 'kill',
      item: KEY,
      monster: 'troll',
      room: '1/2678',
      roomName: 'A Muddy Cave',
      odds: { kind: 'win', survives: null }
    };
    const planned: PlannedFetch = { step, moves: 39 };
    const asked: PlannedFetch[] = [];
    const auto = errand({
      sourcesOf: () => ({
        shops: [],
        ...dropped([]),
        droppers: [{ mob: 'ogre', placed: 1 }]
      }),
      sourcesFrom: (from) => {
        asked.push(from);
        return {
          shops: [],
          ...dropped([{ id: '1/2678', name: 'Troll Den', mob: 'troll', steps: 39 }])
        };
      }
    });
    expect(auto.collect([{ ...KEY, from: planned }], OWED, ready())).toBeNull();
    expect(asked[0]).toBe(planned);
    expect(loops).toHaveLength(1);
    const where = { item: KEY.name, mob: 'troll', room: 'Troll Den', steps: 39 };
    expect(notices).toContain(t('automation.collect.hunting', where));
  });

  /* The plan chose the dropper on its odds, so combat fights it whatever they are, and only while this runs. */
  it('has combat fight a planned dropper while the hunt runs, and lets go when it ends', () => {
    const step: FetchStep = {
      kind: 'kill',
      item: KEY,
      monster: 'troll',
      room: '1/2678',
      roomName: 'Troll Den',
      odds: { kind: 'lose', survives: 0.4 }
    };
    const fought: string[] = [];
    const auto = errand({
      sourcesFrom: () => ({
        shops: [],
        ...dropped([{ id: '1/2678', name: 'Troll Den', mob: 'troll', steps: 3 }])
      }),
      fightFor: (mob) => void fought.push(mob),
      stopFighting: (mob) => {
        fought.splice(fought.indexOf(mob), 1);
      }
    });
    expect(auto.collect([{ ...KEY, from: { step, moves: 3 } }], OWED, ready())).toBeNull();
    expect(fought).toEqual(['troll']);
    auto.abandon('test');
    expect(fought).toEqual([]);
  });

  it("leaves an unplanned dropper to combat's own rule", () => {
    sources = {
      shops: [],
      ...dropped([{ id: '1/816', name: 'Graveyard', mob: 'zombie', steps: 4 }])
    };
    const fought: string[] = [];
    const auto = errand({ fightFor: (mob) => void fought.push(mob) });
    expect(auto.collect([KEY], OWED, ready())).toBeNull();
    expect(loops).toHaveLength(1);
    expect(fought).toEqual([]);
  });

  it('refuses before setting off where the room a plan went to is gone', () => {
    const step: FetchStep = { kind: 'buy', item: ROPE, room: '1/42' };
    sources = { shops: [counter()], ...dropped([]) };
    const auto = errand({ sourcesFrom: () => null });
    const refused = auto.collect([KEY, { ...ROPE, from: { step, moves: 3 } }], OWED, ready());
    const why = t('automation.collect.plannedSourceGone');
    expect(refused).toBe(t('automation.collect.refusalNoWayToGet', { item: ROPE.name, why }));
    expect(bought).toHaveLength(0);
  });

  it('says it is waiting for a spawn when the one lair in reach is the room it stands in', () => {
    const where = { item: KEY.name, mob: 'zombie', room: 'Graveyard' };
    sources = {
      shops: [],
      ...dropped([{ id: '1/816', name: 'Graveyard', mob: 'zombie', steps: 0 }])
    };
    errand().collect([KEY], OWED, ready());
    expect(notices).toContain(t('automation.collect.campingHere', where));
  });

  /* Zero and one are facts, not figures: three literal sentences. */
  it('says where the hunt starts without printing 0 or 1 as a count of steps', () => {
    const where = { item: KEY.name, mob: 'zombie', room: 'Graveyard' };
    for (const [steps, said] of [
      [0, t('automation.collect.huntingHere', where)],
      [1, t('automation.collect.huntingNextDoor', where)],
      [4, t('automation.collect.hunting', { ...where, steps: 4 })]
    ] as const) {
      notices = [];
      sources = {
        shops: [],
        ...dropped([
          { id: '1/816', name: 'Graveyard', mob: 'zombie', steps },
          { id: '1/817', name: 'Crypt', mob: 'zombie', steps: steps + 5 }
        ])
      };
      errand().collect([KEY], OWED, ready());
      expect(notices).toContain(said);
    }
  });

  /*
   * Rayzor, 2026-11-02 (`2026-11-02_18-34-49_rayzor.mudcap.jsonl`): Brakkle's
   * `@wait` stopped the glass key hunt's lap at 03:21:34, the errand read the
   * stop as the end, and when the yeti dropped the key at 03:25 nothing was
   * owed after it. The party's stop walks the lap on by itself.
   */
  it('keeps hunting through a stop the party made, and gives up on any other', () => {
    sources = {
      shops: [],
      ...dropped([{ id: '1/816', name: 'Graveyard', mob: 'zombie', steps: 4 }])
    };
    const auto = errand();
    auto.collect([KEY], OWED, ready());

    looping = false;
    partyHolds = true;
    auto.onCharacter(ready());
    expect(auto.running).toBe(true);
    expect(notesOf(notices, 'automation.collect.refusalLapStopped')).toEqual([]);

    // The party walks the lap on, and the key drops: the way is walked.
    partyHolds = false;
    looping = true;
    auto.onCharacter(carrying());
    expect(walked).toEqual([OWED]);

    // A stop the party did not make still ends a hunt.
    const other = errand();
    other.collect([KEY], OWED, ready());
    looping = false;
    other.onCharacter(ready());
    expect(other.running).toBe(false);
    expect(notesOf(notices, 'automation.collect.refusalLapStopped')).toHaveLength(1);
  });

  /*
   * And the same night's other half: the `get glass key` and the stop to wait
   * for Brakkle's rest came in one line. Walking then walks on without him.
   */
  it('walks the way once the party is ready when the item comes during its wait', () => {
    sources = {
      shops: [],
      ...dropped([{ id: '1/816', name: 'Graveyard', mob: 'zombie', steps: 4 }])
    };
    let clock = 0;
    const auto = errand({}, () => clock);
    auto.collect([KEY], OWED, ready());

    partyHolds = true;
    auto.onCharacter(carrying());
    expect(walked).toHaveLength(0);
    expect(notices).toContain(t('automation.collect.waitingForParty', { item: 'black star key' }));

    // A wait longer than the handover window spends none of it.
    clock += tuning().walk.errandHandoverMs * 4;
    auto.onCharacter(carrying());
    expect(walked).toHaveLength(0);
    expect(notesOf(notices, 'automation.collect.refusalRouteRefused')).toEqual([]);

    partyHolds = false;
    auto.onCharacter(carrying());
    expect(walked).toEqual([OWED]);
    expect(auto.running).toBe(false);
  });

  /* Stopping the lap's walk there would stop the walk back for a member (Yang, 2027-01-02). */
  it('ends a hunt the party stopped only once the wait is over, when the item came during it', () => {
    sources = {
      shops: [],
      ...dropped([{ id: '1/816', name: 'Graveyard', mob: 'zombie', steps: 4 }])
    };
    const auto = errand();
    auto.collect([KEY], OWED, ready());
    looping = false;
    partyHolds = true;
    auto.onCharacter(carrying());
    auto.onCharacter(carrying());
    expect(walked).toEqual([]);
    expect(notesOf(notices, 'automation.collect.gotWhileWaiting')).toHaveLength(1);

    looping = true;
    partyHolds = false;
    auto.onCharacter(carrying());
    expect(looping).toBe(false);
    expect(walked).toEqual([OWED]);
  });

  /* The shopping errand gave up: the route is not walked, and it says so. */
  it('does not walk the route when the errand ends without the item', () => {
    sources = { shops: [counter()], ...dropped([]) };
    const auto = errand();
    auto.collect([KEY], OWED, ready());
    buying = false;
    auto.onCharacter(ready());
    expect(walked).toHaveLength(0);
    expect(decisions.at(-1)).toMatchObject({ acted: false });
  });

  /*
   * The reported failure, from the wire
   * (`logs/2026-09-14_16-00-21_festus.mudcap.jsonl`): the lap's own next step
   * went out two milliseconds after the `get` and eighty before the server
   * confirmed it, so at the moment the pack held the key there was a move
   * outstanding and `Walker.start` refused to plan across it. One attempt
   * meant the key was collected and the way it was collected for never walked.
   */
  it('keeps offering the way while a move of its own is still unanswered', () => {
    sources = {
      shops: [],
      ...dropped([{ id: '1/816', name: 'Graveyard', mob: 'zombie', steps: 4 }])
    };
    let inFlight = true;
    const auto = errand({
      walk: (route) => {
        if (inFlight) return 'a move has not been answered yet';
        walked.push(route);
        return null;
      }
    });
    auto.collect([KEY], OWED, ready());

    // The pack holds it, and the walker cannot plan across the step in flight.
    auto.onCharacter(carrying());
    expect(walked).toHaveLength(0);
    // Said as collected all the same, because it was.
    expect(decisions.at(-1)).toMatchObject({ action: 'collect', acted: true });
    // And not reported as a failure, because it has not failed yet.
    expect(notesOf(notices, 'automation.collect.refusalRouteRefused')).toEqual([]);

    // The room for that move lands: the way is planned again and walked.
    inFlight = false;
    auto.onCharacter(carrying());
    expect(walked).toEqual([OWED]);
  });

  /* And a refusal that never clears is said out loud once the window is up. */
  it('says why it gave up when the way goes on refusing', () => {
    sources = {
      shops: [],
      ...dropped([{ id: '1/816', name: 'Graveyard', mob: 'zombie', steps: 4 }])
    };
    let clock = 0;
    const auto = errand({ walk: () => 'there is no way there' }, () => clock);
    auto.collect([KEY], OWED, ready());

    auto.onCharacter(carrying());
    expect(notices.some((line) => line.includes('there is no way there'))).toBe(false);

    // Past the window the refusal is a real one, and it is named.
    clock += tuning().walk.errandHandoverMs + 1;
    auto.onCharacter(carrying());
    expect(walked).toHaveLength(0);
    expect(notices.some((line) => line.includes('there is no way there'))).toBe(true);
    // As the one refusal, by the matcher the still-waiting case is checked with.
    expect(notesOf(notices, 'automation.collect.refusalRouteRefused')).toEqual([
      t('automation.collect.refusalRouteRefused', { why: 'there is no way there' })
    ]);
  });

  /* And what it was taking is given back when the errand is abandoned. */
  /*
   * A `search` on the road to the counter listed the item (reported
   * 2026-10-20): it is taken, the shop trip ends, and the way is walked.
   */
  it('takes it off the floor on the way, and ends the shop trip once the pack holds it', () => {
    sources = { shops: [counter()], ...dropped([]) };
    const auto = errand();
    expect(auto.collect([KEY], OWED, ready())).toBeNull();
    expect(taking).toEqual(['black star key']);
    auto.onCharacter(carrying());
    expect(stoppedBuying).toEqual([
      t('automation.collect.stoppedGotIt', { item: 'black star key' })
    ]);
    expect(taking).toEqual([]);
    expect(walked).toEqual([OWED]);
  });

  it('leaves a shop trip that bought it to say so itself', () => {
    sources = { shops: [counter()], ...dropped([]) };
    const auto = errand();
    expect(auto.collect([KEY], OWED, ready())).toBeNull();
    // The `buy` is what put it in the pack: the trip has already finished.
    buying = false;
    auto.onCharacter(carrying());
    expect(stoppedBuying).toEqual([]);
    expect(walked).toEqual([OWED]);
  });

  it('stops taking the item when the shop trip ends without it', () => {
    sources = { shops: [counter()], ...dropped([]) };
    const auto = errand();
    expect(auto.collect([KEY], OWED, ready())).toBeNull();
    expect(taking).toEqual(['black star key']);
    buying = false;
    auto.onCharacter(ready());
    expect(taking).toEqual([]);
    expect(notices.at(-1)).toBe(
      t('automation.collect.refusalNotBought', { item: 'black star key' })
    );
    expect(walked).toHaveLength(0);
  });

  it('stops taking the item when it gives up', () => {
    sources = {
      shops: [],
      ...dropped([{ id: '1/816', name: 'Graveyard', mob: 'zombie', steps: 4 }])
    };
    const auto = errand();
    auto.collect([KEY], OWED, ready());
    expect(taking).toEqual(['black star key']);
    auto.abandon('the character died');
    expect(taking).toEqual([]);
    expect(walked).toHaveLength(0);
  });
});

/*
 * The user, 2026-12-12: the floating key in 12/2005 is the room's resident and
 * drops the golden lion key, which can be gone before it is picked up. The
 * player steps back a room, walks in again and kills it again, sometimes
 * several times.
 */
describe("hunting a room resident's drop", () => {
  const LION = { id: 1175, name: 'golden lion key' };
  // The real room next door: it shares the camp's name, so the move is said too.
  const OUT = { id: '12/2032', name: 'Great Pyramid', way: 'e' };
  const words = { item: LION.name, mob: 'floating key', room: 'Great Pyramid' };
  let here: string;
  const resident = (): ItemErrand => {
    sources = {
      shops: [],
      ...dropped([{ id: '12/2005', name: 'Great Pyramid', mob: 'floating key', steps: 0 }])
    };
    return errand({
      here: () => here,
      stepOut: (room, mob) => (room === '12/2005' && mob === 'floating key' ? OUT : null)
    });
  };
  beforeEach(() => {
    here = '12/2005';
  });

  it('steps out to the room next door and back in, and says so', () => {
    resident().collect([LION], OWED, ready());
    expect(atDeathOf).toEqual(['floating key']);
    expect(loops[0]!.stops).toEqual([
      { room: 'Great Pyramid 12/2005' },
      { room: 'Great Pyramid 12/2032' }
    ]);
    expect(notices).toContain(
      t('automation.collect.steppingOut', { ...words, out: OUT.name, way: 'e' })
    );
    expect(notesOf(notices, 'automation.collect.campingHere')).toEqual([]);
  });

  it('counts each walk back in without the key as a failed pass, and walks on once it has it', () => {
    const auto = resident();
    auto.collect([LION], OWED, ready());
    auto.onCharacter(ready());
    expect(notesOf(notices, 'automation.collect.steppingBackIn')).toEqual([]);

    laps = 1;
    auto.onCharacter(ready());
    auto.onCharacter(ready());
    expect(notesOf(notices, 'automation.collect.steppingBackIn')).toEqual([
      t('automation.collect.steppingBackIn', {
        ...words,
        tries: 1,
        most: tuning().walk.stepOutTries
      })
    ]);

    auto.onCharacter(carrying(LION.name));
    expect(looping).toBe(false);
    expect(walked).toEqual([OWED]);
  });

  /* The reviewer's case: the lap joins at the step-out room, and its first walk in wraps the list. */
  it('counts nothing before the camp is first reached, when it starts next door', () => {
    here = '12/2032';
    const auto = resident();
    auto.collect([LION], OWED, ready());
    auto.onCharacter(ready());
    laps = 1;
    here = '12/2005';
    auto.onCharacter(ready());
    expect(notesOf(notices, 'automation.collect.steppingBackIn')).toEqual([]);

    laps = 2;
    auto.onCharacter(ready());
    expect(notesOf(notices, 'automation.collect.steppingBackIn')).toHaveLength(1);
  });

  it('gives up out loud once the passes are spent', () => {
    const auto = resident();
    auto.collect([LION], OWED, ready());
    auto.onCharacter(ready());
    const most = tuning().walk.stepOutTries;
    for (laps = 1; laps <= most; laps += 1) auto.onCharacter(ready());
    expect(auto.running).toBe(true);
    expect(notesOf(notices, 'automation.collect.steppingBackIn')).toHaveLength(most);

    laps = most + 1;
    auto.onCharacter(ready());
    expect(auto.running).toBe(false);
    expect(looping).toBe(false);
    expect(taking).toEqual([]);
    expect(walked).toEqual([]);
    expect(notices).toContain(t('automation.collect.refusalTriesSpent', { ...words, tries: most }));
    expect(notesOf(notices, 'automation.collect.refusalLapStopped')).toEqual([]);
  });

  it('starts the passes over at each copy it gets, where several are wanted', () => {
    const auto = resident();
    auto.collect([{ ...LION, count: 2 }], null, ready());
    auto.onCharacter(ready());
    const most = tuning().walk.stepOutTries;
    for (laps = 1; laps <= most; laps += 1) auto.onCharacter(ready());
    laps = most + 1;
    auto.onCharacter(carrying(LION.name));
    expect(auto.running).toBe(true);
    laps = most + 2;
    auto.onCharacter(carrying(LION.name));
    expect(notices).toContain(t('automation.collect.steppingBackIn', { ...words, tries: 1, most }));
  });

  /*
   * Soul and Yang, 2026-12-28 and 29: the werewolf stood two and three moves
   * from Dark Chamber while the lap stepped in and out of it.
   */
  it('goes round the rooms near its own for a resident that can walk off', () => {
    here = '7/19';
    sources = {
      shops: [],
      ...dropped([{ id: '7/19', name: 'Dark Chamber', mob: 'werewolf', steps: 9 }])
    };
    const auto = errand({
      here: () => here,
      stepOut: () => ({ id: '7/17', name: 'Dark Tunnel', way: 'w' }),
      roamed: () => [
        { id: '7/17', name: 'Dark Tunnel' },
        { id: '7/15', name: 'Dark Tunnel, Fork' }
      ]
    });
    auto.collect([KEY], OWED, ready());
    expect(loops[0]!.stops).toEqual([
      { room: 'Dark Chamber 7/19' },
      { room: 'Dark Tunnel 7/17' },
      { room: 'Dark Tunnel, Fork 7/15' }
    ]);
    const where = { item: KEY.name, mob: 'werewolf', room: 'Dark Chamber' };
    expect(notices).toContain(t('automation.collect.lookingAround', { ...where, rooms: 2 }));

    auto.onCharacter(ready());
    const most = tuning().walk.stepOutTries;
    laps = 1;
    auto.onCharacter(ready());
    expect(notices).toContain(t('automation.collect.lookingAgain', { ...where, tries: 1, most }));
    for (laps = 2; laps <= most + 1; laps += 1) auto.onCharacter(ready());
    expect(auto.running).toBe(false);
    expect(notices).toContain(t('automation.collect.refusalNotAround', { ...where, tries: most }));
  });

  it('camps as before where the room has no resident to walk back in on', () => {
    sources = {
      shops: [],
      ...dropped([{ id: '1/816', name: 'Graveyard', mob: 'zombie', steps: 0 }])
    };
    errand({ stepOut: () => null }).collect([KEY], OWED, ready());
    expect(loops[0]!.stops).toEqual([{ room: 'Graveyard 1/816' }]);
  });
});

/*
 * A way that wants several things (todo 804): three keyed doors, and the
 * errand fetched the first key and walked into the second door. Every one is
 * fetched, in turn, before the way is walked.
 */
describe('collecting everything a route needs', () => {
  it('fetches each missing item in turn, then walks', () => {
    sources = { shops: [counter()], ...dropped([]) };
    const auto = errand();
    expect(auto.collect([KEY, ROPE, TALISMAN], OWED, ready())).toBeNull();
    expect(bought.map((row) => row.name)).toEqual(['black star key']);

    buying = false;
    auto.onCharacter(carrying('black star key'));
    expect(bought.map((row) => row.name)).toEqual(['black star key', 'rope and grapple']);
    expect(walked).toHaveLength(0);

    buying = false;
    auto.onCharacter(carrying('black star key', 'rope and grapple'));
    expect(bought.map((row) => row.name)).toEqual([
      'black star key',
      'rope and grapple',
      'amber talisman'
    ]);
    expect(walked).toHaveLength(0);

    auto.onCharacter(carrying('black star key', 'rope and grapple', 'amber talisman'));
    expect(walked).toEqual([OWED]);
  });

  it('skips what the pack already holds, and fetches nothing twice', () => {
    sources = { shops: [counter()], ...dropped([]) };
    const auto = errand();
    auto.collect([KEY, ROPE, ROPE], OWED, carrying('black star key'));
    expect(bought.map((row) => row.name)).toEqual(['rope and grapple']);
    auto.onCharacter(carrying('black star key', 'rope and grapple'));
    expect(walked).toEqual([OWED]);
  });

  it('does not fetch a later item the first errand picked up on the way', () => {
    sources = { shops: [counter()], ...dropped([]) };
    const auto = errand();
    auto.collect([KEY, ROPE], OWED, ready());
    auto.onCharacter(carrying('black star key', 'rope and grapple'));
    expect(bought.map((row) => row.name)).toEqual(['black star key']);
    expect(walked).toEqual([OWED]);
  });

  it('names everything it is going for, once, up front', () => {
    sources = { shops: [counter()], ...dropped([]) };
    errand().collect([KEY, ROPE, TALISMAN], OWED, ready());
    expect(notices[0]).toContain('rope and grapple');
    expect(notices[0]).toContain('amber talisman');
  });

  it('does not walk when a later item cannot be had', () => {
    let calls = 0;
    const auto = errand({
      sourcesOf: () =>
        calls++ === 0 ? { shops: [counter()], ...dropped([]) } : { shops: [], ...dropped([]) }
    });
    auto.collect([KEY, ROPE], OWED, ready());
    buying = false;
    auto.onCharacter(carrying('black star key'));
    expect(walked).toHaveLength(0);
    expect(auto.running).toBe(false);
    expect(decisions.at(-1)).toMatchObject({ action: 'collect', acted: false });
  });
});

/*
 * An item had by saying something (todo 806): the moldy key is the sleazy
 * shopkeeper's for `ask sleazy shopkeeper orb`, and the gate key drops from
 * the obsidian statue `touch statue` summons. A handover prints nothing that
 * names the item, so the pack is read from a listing asked after the phrase.
 */
describe('collecting what saying something gets', () => {
  const MOLDY = { id: 820, name: 'moldy key' };
  const SHOPKEEPER = {
    room: '8/486',
    roomName: 'Musty Store',
    say: 'ask sleazy shopkeeper orb',
    steps: 5
  };
  let at: string;
  const asking = (over: Partial<ItemPlanner> = {}, now?: () => number) =>
    errand({ here: () => at, ...over }, now);

  beforeEach(() => {
    at = '1/1';
  });

  it('walks there, says it, and walks the way once the listing after it shows the item', () => {
    sources = { shops: [], ...dropped([]), asks: [SHOPKEEPER] };
    const auto = asking();
    expect(auto.collect([MOLDY], OWED, ready())).toBeNull();
    expect(walkedTo).toEqual(['8/486']);
    expect(notices.at(-1)).toContain('ask sleazy shopkeeper orb');

    // Still walking: nothing is said on the way.
    walkingNow = true;
    auto.onCharacter(ready());
    expect(said).toEqual([]);

    walkingNow = false;
    at = '8/486';
    auto.onCharacter(ready());
    expect(said).toEqual(['ask sleazy shopkeeper orb']);
    sentHooks.shift()!();

    // The listing is asked for after the phrase, and only its answer counts.
    auto.onCharacter(ready());
    expect(listed).toBe(1);
    sentHooks.shift()!();
    auto.noteListing('i');
    auto.onCharacter(ready());
    expect(decisions).toHaveLength(0);

    auto.noteListing('inventory');
    auto.onCharacter(carrying('moldy key'));
    expect(walked).toEqual([OWED]);
  });

  /*
   * Soul's runed key dropped with a dark mage still swinging, and the walk to
   * the Room Of Change was refused once and the trip ended (MajorBBS, 2027-01-01).
   */
  it('waits out the fight the item before it came in, then goes', () => {
    let clock = 0;
    const why = t('automation.walk.refusalInCombat');
    let fighting = true;
    const walk = (room: string): string | null => {
      if (fighting) return why;
      walkedTo.push(room);
      return null;
    };
    const lair = { id: '7/1258', name: 'Bedroom', mob: 'wizard', steps: 1 } as const;
    const auto = asking(
      {
        sourcesOf: (item) =>
          item.id === KEY.id
            ? { shops: [], ...dropped([lair]) }
            : { shops: [], ...dropped([]), asks: [SHOPKEEPER] },
        walkTo: walk
      },
      () => clock
    );
    expect(auto.collect([KEY, MOLDY], OWED, ready())).toBeNull();
    const held = carrying('black star key');
    const inFight = { ...held, inCombat: true };
    auto.onCharacter(inFight);
    expect(auto.running).toBe(true);
    expect(notices.at(-1)).toContain(why);
    // The fight spends none of the window.
    clock += tuning().walk.errandHandoverMs * 3;
    auto.onCharacter(inFight);
    expect(walkedTo).toEqual([]);

    fighting = false;
    auto.onCharacter(held);
    expect(walkedTo).toEqual(['8/486']);
    expect(decisions.some((decision) => decision.acted === false)).toBe(false);
  });

  it('says why once a walk refused for anything else stays refused', () => {
    let clock = 0;
    sources = { shops: [], ...dropped([]), asks: [SHOPKEEPER] };
    const ORB = { id: 821, name: 'orb' };
    let way: string | null = null;
    const auto = asking({ walkTo: () => way }, () => clock);
    auto.collect([MOLDY, ORB], OWED, ready());
    way = 'no way there';
    auto.onCharacter(carrying('moldy key'));
    expect(auto.running).toBe(true);
    clock += tuning().walk.errandHandoverMs;
    auto.tick(carrying('moldy key'));
    expect(auto.running).toBe(false);
    expect(notices.at(-1)).toBe('no way there');
  });

  /* The gnome alchemist gives one potion a phrase; a party of two wants two (Rayzor, 2026-12-27). */
  it('says it again for each copy wanted, and stops at the count', () => {
    sources = { shops: [], ...dropped([]), asks: [{ ...SHOPKEEPER, steps: 0 }] };
    at = '8/486';
    const auto = asking();
    expect(auto.collect([{ ...MOLDY, count: 2 }], null, ready())).toBeNull();
    const phrase = (before: CharacterState, after: CharacterState): void => {
      auto.onCharacter(before);
      sentHooks.shift()!();
      auto.onCharacter(before);
      sentHooks.shift()!();
      auto.noteListing('inventory');
      auto.onCharacter(after);
    };
    phrase(ready(), carrying('moldy key'));
    expect(said).toHaveLength(1);
    expect(auto.running).toBe(true);
    phrase(carrying('moldy key'), carrying('moldy key', 'moldy key'));
    expect(said).toHaveLength(2);
    expect(auto.running).toBe(false);
    expect(decisions.map((each) => each.acted)).toEqual([true]);
  });

  /*
   * A script may `adddelay` before its `giveitem` (`mine ore`: `adddelay 10`
   * then `giveitem 1162`, Textblocks 2622), so the listing asked straight after
   * the phrase can come back before the item does (todo 814).
   */
  it('asks again while it waits, and a later listing of its own finds the item', () => {
    sources = { shops: [], ...dropped([]), asks: [SHOPKEEPER] };
    at = '8/486';
    let clock = 0;
    const auto = asking({}, () => clock);
    auto.collect([MOLDY], OWED, ready());
    auto.onCharacter(ready());
    sentHooks.shift()!();
    auto.onCharacter(ready());
    sentHooks.shift()!();
    auto.noteListing('inventory');
    auto.onCharacter(ready());
    // The first listing lacked it: still waiting, and not asked again at once.
    expect(auto.running).toBe(true);
    expect(decisions).toHaveLength(0);
    expect(listed).toBe(1);
    clock += tuning().quests.replyMs - 1;
    auto.onCharacter(ready());
    expect(listed).toBe(1);
    // The positive control: a beat later it is asked again.
    clock += 2;
    auto.onCharacter(ready());
    expect(listed).toBe(2);
    sentHooks.shift()!();
    // Somebody else's `i` does not settle it; its own does.
    auto.noteListing('i');
    auto.onCharacter(ready());
    expect(auto.running).toBe(true);
    auto.noteListing('inventory');
    auto.onCharacter(carrying('moldy key'));
    expect(walked).toEqual([OWED]);
  });

  /*
   * Paradigm's Commander Markus *hands you the box (which you hide in a safe
   * place)* (`2026-09-07_21-49-00_festus.log`): a handover can be a quest flag
   * the pack never lists, so the wait ends, and says so.
   */
  it('gives up once the wait is spent, and says a handover may not be an item', () => {
    sources = { shops: [], ...dropped([]), asks: [SHOPKEEPER] };
    at = '8/486';
    let clock = 0;
    const auto = asking({}, () => clock);
    auto.collect([MOLDY], OWED, ready());
    auto.onCharacter(ready());
    sentHooks.shift()!();
    const answer = (): void => {
      auto.onCharacter(ready());
      while (sentHooks.length > 0) sentHooks.shift()!();
      auto.noteListing('inventory');
      auto.onCharacter(ready());
    };
    answer();
    // The first listing lacked it and the window is not spent: still waiting.
    expect(auto.running).toBe(true);
    expect(listed).toBe(1);
    /*
     * Todo 765: bounded by how late a script's `giveitem` can land
     * (`walk.handoverDelayMs`), not by the summons' minutes: the next ask
     * already comes after the longest `adddelay`, and was once fifteen asks.
     */
    expect(tuning().quests.replyMs).toBeGreaterThanOrEqual(tuning().walk.handoverDelayMs);
    clock += tuning().quests.replyMs;
    answer();
    expect(listed).toBe(2);
    expect(walked).toHaveLength(0);
    expect(auto.running).toBe(false);
    expect(decisions.at(-1)).toMatchObject({ action: 'collect', acted: false });
    expect(notices.at(-1)).toBe(
      t('automation.collect.refusalHandoverUnlisted', {
        item: MOLDY.name,
        say: SHOPKEEPER.say,
        seconds: Math.round(tuning().quests.replyMs / 1000)
      })
    );
  });

  // A quiet wire sends no state, so the session's clock drives the asking.
  it('asks again off the clock when nothing arrives', () => {
    sources = { shops: [], ...dropped([]), asks: [SHOPKEEPER] };
    at = '8/486';
    let clock = 0;
    const auto = asking({}, () => clock);
    auto.collect([MOLDY], OWED, ready());
    // Not said yet: the clock does not say it for the walk.
    auto.tick(ready());
    expect(said).toEqual([]);
    auto.onCharacter(ready());
    sentHooks.shift()!();
    auto.tick(ready());
    expect(listed).toBe(1);
    sentHooks.shift()!();
    auto.noteListing('inventory');
    auto.tick(ready());
    clock += tuning().quests.replyMs;
    auto.tick(ready());
    expect(listed).toBe(2);
  });

  it('waits on a summons for its loot, and gives up on the clock', () => {
    sources = {
      shops: [],
      ...dropped([]),
      asks: [
        {
          room: '8/461',
          roomName: 'Black Steel Gate',
          say: 'touch statue',
          summons: 'obsidian statue',
          steps: 0
        }
      ]
    };
    at = '8/461';
    let clock = 0;
    const auto = asking({}, () => clock);
    auto.collect([{ id: 806, name: 'gate key' }], OWED, ready());
    // The statue's loot is picked up while the errand runs.
    expect(taking).toEqual(['gate key']);
    auto.onCharacter(ready());
    expect(said).toEqual(['touch statue']);
    sentHooks.shift()!();
    clock += tuning().walk.errandAskMs - 1;
    auto.onCharacter(ready());
    expect(auto.running).toBe(true);
    clock += 2;
    auto.onCharacter(ready());
    expect(auto.running).toBe(false);
    expect(taking).toEqual([]);
    expect(walked).toHaveLength(0);
  });

  it('refuses where the walk there ended somewhere else', () => {
    sources = { shops: [], ...dropped([]), asks: [SHOPKEEPER] };
    const auto = asking();
    auto.collect([MOLDY], OWED, ready());
    auto.onCharacter(ready());
    expect(said).toEqual([]);
    expect(notices.at(-1)).toBe(
      t('automation.collect.refusalNotReached', { room: SHOPKEEPER.roomName })
    );
    expect(auto.running).toBe(false);
  });

  it('buys before it asks, and asks before it hunts', () => {
    sources = {
      shops: [counter()],
      ...dropped([{ id: '1/816', name: 'Graveyard', mob: 'zombie', steps: 4 }]),
      asks: [SHOPKEEPER]
    };
    errand().collect([MOLDY], OWED, ready());
    expect(bought).toHaveLength(1);
    expect(walkedTo).toEqual([]);
    sources = {
      shops: [],
      ...dropped([{ id: '1/816', name: 'Graveyard', mob: 'zombie', steps: 4 }]),
      asks: [SHOPKEEPER]
    };
    errand().collect([MOLDY], OWED, ready());
    expect(walkedTo).toEqual(['8/486']);
    expect(loops).toHaveLength(0);
  });

  it('names what summons a dropper the realm only summons', () => {
    sources = {
      shops: [],
      ...dropped([
        {
          id: '8/300',
          name: 'Slave Pens',
          mob: 'dying slaver leader',
          steps: 9,
          via: 'slaver leader'
        }
      ])
    };
    errand().collect([{ id: 815, name: 'amber talisman' }], OWED, ready());
    expect(notices.at(-1)).toBe(
      t('automation.collect.hunting', {
        item: 'amber talisman',
        mob: t('automation.collect.summonedBy', {
          mob: 'dying slaver leader',
          summoner: 'slaver leader'
        }),
        room: 'Slave Pens',
        steps: 9
      })
    );
  });

  it('ends, and says so, when the phrase never goes out', () => {
    sources = { shops: [], ...dropped([]), asks: [SHOPKEEPER] };
    at = '8/486';
    const auto = asking();
    auto.collect([MOLDY], OWED, ready());
    auto.onCharacter(ready());
    expect(said).toEqual(['ask sleazy shopkeeper orb']);
    // Queued and waiting: nothing to say yet.
    auto.onCharacter(ready());
    expect(auto.running).toBe(true);
    // A held screen cleared the queue, or the phrase lapsed.
    stillQueued = false;
    auto.onCharacter(ready());
    expect(auto.running).toBe(false);
    expect(notices.at(-1)).toBe(t('automation.collect.refusalUnsent', { say: SHOPKEEPER.say }));
    expect(walked).toHaveLength(0);
  });

  it('gives up on a queue that will not take the phrase, on the errand clock', () => {
    sources = { shops: [], ...dropped([]), asks: [SHOPKEEPER] };
    at = '8/486';
    let clock = 0;
    const auto = asking({ say: () => false }, () => clock);
    auto.collect([MOLDY], OWED, ready());
    auto.onCharacter(ready());
    expect(auto.running).toBe(true);
    clock += tuning().walk.errandAskMs;
    auto.onCharacter(ready());
    expect(auto.running).toBe(false);
    expect(notices.at(-1)).toBe(t('automation.collect.refusalUnsent', { say: SHOPKEEPER.say }));
  });
});

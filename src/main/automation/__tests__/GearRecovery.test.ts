import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DecisionKind } from '../../../shared/decisionSettings';

import { GearRecovery, type RecoveryPlanner } from '../GearRecovery';
import { CommandQueue } from '../CommandQueue';
import { DEFAULT_CONFIG, type AutomationConfig, type MovementConfig } from '../../../shared/config';
import { EMPTY_CHARACTER, type CharacterState } from '../../../shared/character';
import type { SafetyDecision } from '../../../shared/automation';
import type { Route } from '../../../shared/world';
import { wireItem } from '../../../shared/entities';
import { t } from '../../app/i18n';
import { tuning } from '../../app/tuning';

const automation: AutomationConfig = {
  ...DEFAULT_CONFIG.automation,
  pacing: { window: 8, minGapMs: 0, ackTimeoutMs: 1000 }
};

const movement = (over: Partial<MovementConfig> = {}): MovementConfig => ({
  ...DEFAULT_CONFIG.automation.movement,
  recoverGear: true,
  ...over
});

const DIED_AT = 1_000_000;
const LOADOUT = [
  { slot: 'Weapon Hand', item: 'ice crystal falchion', at: 1, locked: null },
  { slot: 'Back', item: 'crimson cloak', at: 1, locked: null },
  { slot: 'Finger', item: 'white gold ring', at: 1, locked: null }
];

/** In the temple after the death, the pack read since, wearing nothing but a ring. */
function stripped(over: Partial<CharacterState> = {}): CharacterState {
  const base = structuredClone(EMPTY_CHARACTER);
  return {
    ...base,
    phase: 'in-game',
    room: { ...base.room, map: 1, number: 100, name: 'Temple, Halls of the Dead' },
    loadout: LOADOUT,
    lastDeath: { map: 8, number: 915, name: 'Ancient Stronghold, Stable', at: DIED_AT },
    inventory: {
      ...base.inventory,
      listedAt: DIED_AT + 5000,
      items: [{ ...wireItem('white gold ring'), equipped: true, slot: 'Finger' }]
    },
    progress: { ...base.progress, armourClass: 0 },
    ...over
  };
}

/** Standing where it died, the kit on the floor. */
function atTheStable(over: Partial<CharacterState> = {}): CharacterState {
  const base = stripped();
  return {
    ...base,
    room: {
      ...base.room,
      map: 8,
      number: 915,
      name: 'Ancient Stronghold, Stable',
      items: [wireItem('ice crystal falchion'), wireItem('crimson cloak')],
      cash: { runic: 0, platinum: 0, gold: 39, silver: 72, copper: 4, totalCopper: 0 }
    },
    ...over
  };
}

const ROUTE: Route = {
  steps: [{ from: '1/100', to: '8/915' }] as unknown as Route['steps'],
  cost: 1,
  blocked: false
} as Route;

let sent: string[];
/** The decision each sent command was offered as, in send order. */
let kinds: Array<DecisionKind | undefined>;
let notices: string[];
let decisions: SafetyDecision[];
let queue: CommandQueue;
let here: string | null;
let walked: Route[];

const planner = (over: Partial<RecoveryPlanner> = {}): RecoveryPlanner => ({
  here: () => here,
  pace: () => 'walking',
  routeTo: () => ROUTE,
  walk: (route) => {
    walked.push(route);
    return null;
  },
  moveInFlight: () => false,
  walking: () => false,
  busy: () => false,
  ...over
});

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(DIED_AT + 1000);
  sent = [];
  kinds = [];
  notices = [];
  decisions = [];
  walked = [];
  here = '1/100';
  queue = new CommandQueue(automation, {
    send: (command, intent) => {
      sent.push(command);
      kinds.push(intent.decision);
    }
  });
});

afterEach(() => {
  queue.dispose();
  vi.useRealTimers();
});

const make = (
  config = movement(),
  over: Partial<RecoveryPlanner> = {},
  enabled = true
): GearRecovery =>
  new GearRecovery(config, enabled, queue, planner(over), {
    notice: (m) => notices.push(m),
    decided: (d) => decisions.push(d)
  });
const drain = (): void => void vi.advanceTimersByTime(500);

describe('noticing the strip', () => {
  it('walks back to where the character died once the pack read since says the kit is gone', () => {
    make().onCharacter(stripped());
    expect(walked).toHaveLength(1);
    expect(notices[0]).toBe(
      t('automation.gearRecovery.going', {
        count: 2,
        room: 'Ancient Stronghold, Stable',
        steps: ROUTE.steps.length
      })
    );
  });

  /* `Armour Class:  -1/1` (OCI): what is left on can take it under zero. */
  it('walks back for a character whose armour class is under zero', () => {
    const s = stripped();
    make().onCharacter({ ...s, progress: { ...s.progress, armourClass: -1 } });
    expect(walked).toHaveLength(1);
  });

  it('waits for a pack listing taken after the death, and for the sheet', () => {
    const auto = make();
    const s = stripped();
    auto.onCharacter({ ...s, inventory: { ...s.inventory, listedAt: DIED_AT - 1 } });
    auto.onCharacter({ ...s, progress: { ...s.progress, armourClass: null } });
    expect(walked).toEqual([]);
  });

  /* 2026-10-06: an extension walked the character to a shop from the temple, and the gear was never gone back for. */
  it('holds other trips from the death until it decides', () => {
    const auto = make();
    const s = stripped();
    const unread = { ...s, progress: { ...s.progress, armourClass: null } };
    // The line that brings the death holds before this module has read it.
    expect(auto.deciding(unread)).toBe(true);
    auto.onCharacter(unread);
    expect(auto.deciding(unread)).toBe(true);
    expect(auto.busy).toBe(false);
    auto.onCharacter(s);
    expect(walked).toHaveLength(1);
    expect(auto.busy).toBe(true);
    const dressed = { ...s, progress: { ...s.progress, armourClass: 9 } };
    const decided = make();
    decided.onCharacter(dressed);
    expect(decided.deciding(dressed)).toBe(false);
  });

  it('refuses out loud when the inventory or the stats do not come back in time', () => {
    const auto = make();
    const s = stripped();
    const unread = { ...s, progress: { ...s.progress, armourClass: null } };
    auto.onCharacter(unread);
    vi.advanceTimersByTime(tuning().gearRecovery.decideMs);
    auto.onCharacter(unread);
    expect(auto.deciding(unread)).toBe(false);
    expect(decisions.map((d) => d.refused)).toEqual([t('automation.gearRecovery.refusalUnread')]);
    auto.onCharacter(s);
    expect(walked).toEqual([]);
  });

  /* `lastDeath` survives the socket: a reconnect after a death is when the gear is fetched. */
  it('times the window from when it first sees the death, so a reconnect long after still fetches', () => {
    vi.setSystemTime(DIED_AT + 10 * tuning().gearRecovery.decideMs);
    const auto = make();
    auto.reset();
    const s = stripped();
    auto.onCharacter({
      ...s,
      inventory: { ...s.inventory, listedAt: null },
      progress: { ...s.progress, armourClass: null }
    });
    expect(decisions).toEqual([]);
    expect(auto.deciding(s)).toBe(true);
    auto.onCharacter(s);
    expect(walked).toHaveLength(1);
  });

  it('ends a trip under way when it is switched off, and says so', () => {
    const auto = make();
    auto.onCharacter(stripped());
    expect(auto.busy).toBe(true);
    auto.configure({ ...movement(), recoverGear: false }, true);
    expect(auto.busy).toBe(false);
    expect(notices.at(-1)).toBe(
      t('automation.gearRecovery.refused', {
        refused: t('automation.gearRecovery.refusalSwitchedOff')
      })
    );
  });

  it('holds nothing while switched off', () => {
    const auto = make(movement({ recoverGear: false }));
    auto.onCharacter(stripped());
    expect(auto.deciding(stripped())).toBe(false);
  });

  /* Either signal alone has an innocent reading. */
  it('does nothing for a character still wearing armour, or whose kit is in the pack', () => {
    const s = stripped();
    make().onCharacter({ ...s, progress: { ...s.progress, armourClass: 9 } });
    make().onCharacter({
      ...s,
      inventory: {
        ...s.inventory,
        items: LOADOUT.map((worn) => ({ ...wireItem(worn.item), equipped: false }))
      }
    });
    expect(walked).toEqual([]);
    expect(notices).toEqual([]);
  });

  it('is off by default, and one death is one attempt', () => {
    make(movement({ recoverGear: false })).onCharacter(stripped());
    expect(walked).toEqual([]);
    const auto = make();
    auto.onCharacter(stripped());
    auto.onCharacter(stripped());
    expect(walked).toHaveLength(1);
  });

  it('refuses out loud when there is no route back, and when the death was unplaced', () => {
    make(movement(), { routeTo: () => 'no way' }).onCharacter(stripped());
    make().onCharacter(
      stripped({ lastDeath: { map: null, number: null, name: null, at: DIED_AT } })
    );
    expect(decisions.map((d) => d.acted)).toEqual([false, false]);
    expect(decisions[0]?.refused).toBe(
      t('automation.gearRecovery.refusalNoRoute', {
        room: 'Ancient Stronghold, Stable',
        why: 'no way'
      })
    );
    expect(decisions[1]?.refused).toBe(t('automation.gearRecovery.refusalUnplaced', { count: 2 }));
    expect(walked).toEqual([]);
  });

  it('yields to a move in flight, a walk, an escape', () => {
    make(movement(), { moveInFlight: () => true }).onCharacter(stripped());
    make(movement(), { walking: () => true }).onCharacter(stripped());
    make(movement(), { busy: () => true }).onCharacter(stripped());
    expect(walked).toEqual([]);
  });
});

describe('standing where it died', () => {
  it('takes the kit the floor lists and the coins, then dresses once the pack has them', () => {
    const auto = make();
    auto.onCharacter(stripped());
    here = '8/915';
    auto.onWalkEnded(true, null, atTheStable());
    drain();
    expect(sent).toEqual([
      'get ice crystal falchion',
      'get crimson cloak',
      'get gold',
      'get silver',
      'get copper'
    ]);
    expect(new Set(kinds)).toEqual(new Set(['gear-recovery-take']));
    // The ring was worn all along, so nothing of the kit is missing from the floor.
    expect(notices.at(-1)).toBe(
      t('automation.gearRecovery.taking', {
        count: 2,
        items: 'ice crystal falchion, crimson cloak'
      })
    );

    // The pack now holds them (maintained by `You took`), and the dressing follows.
    const dressed = atTheStable();
    auto.onCharacter({
      ...dressed,
      inventory: {
        ...dressed.inventory,
        items: [
          ...dressed.inventory.items,
          wireItem('ice crystal falchion'),
          wireItem('crimson cloak')
        ]
      }
    });
    drain();
    expect(sent.slice(5)).toEqual(['wear ice crystal falchion', 'wear crimson cloak']);
    expect(decisions.at(-1)).toMatchObject({ action: 'recover gear', acted: true });
  });

  it('dresses with what arrived once the pack has had its time, and says what did not', () => {
    const auto = make();
    auto.onCharacter(stripped());
    here = '8/915';
    auto.onWalkEnded(true, null, atTheStable());
    drain();
    const partly = atTheStable();
    const withOne = {
      ...partly,
      inventory: {
        ...partly.inventory,
        items: [...partly.inventory.items, wireItem('crimson cloak')]
      }
    };
    auto.onCharacter(withOne);
    expect(sent.some((c) => c.startsWith('wear'))).toBe(false);
    vi.advanceTimersByTime(9000);
    auto.onCharacter(withOne);
    drain();
    expect(sent.filter((c) => c.startsWith('wear'))).toEqual(['wear crimson cloak']);
    expect(notices.at(-1)).toBe(
      t('automation.gearRecovery.dressed', { worn: 1, notTaken: 1, missing: 1 })
    );
  });

  it('says which item stays off for a two-hander in hand', () => {
    const auto = make();
    auto.onCharacter(stripped());
    here = '8/915';
    const saved = { slot: 'Off-Hand', item: 'aegis shield', at: 0, locked: null };
    const there = atTheStable();
    auto.onWalkEnded(true, null, there);
    drain();
    auto.onCharacter({
      ...there,
      loadout: [...there.loadout, saved],
      inventory: {
        ...there.inventory,
        items: [
          ...there.inventory.items,
          wireItem('ice crystal falchion', { slot: 'Two handed', equipped: true }),
          wireItem('crimson cloak'),
          wireItem('aegis shield')
        ]
      }
    });
    drain();
    expect(sent.filter((c) => c.startsWith('wear'))).toEqual(['wear crimson cloak']);
    expect(notices).toContain(
      t('automation.gear.handsClash', { items: 'aegis shield', holds: 'ice crystal falchion' })
    );
  });

  it('refuses out loud when nothing of the kit is on the floor', () => {
    const auto = make();
    auto.onCharacter(stripped());
    here = '8/915';
    auto.onWalkEnded(true, null, atTheStable({ room: { ...atTheStable().room, items: [] } }));
    drain();
    expect(sent).toEqual([]);
    expect(decisions.at(-1)).toMatchObject({ action: 'recover gear', acted: false });
    expect(decisions.at(-1)?.refused).toBe(
      t('automation.gearRecovery.refusalNothingHere', {
        items: 'ice crystal falchion, crimson cloak'
      })
    );
  });

  it('refuses out loud when the walk back ended somewhere else', () => {
    const auto = make();
    auto.onCharacter(stripped());
    here = '1/101';
    auto.onWalkEnded(false, 'a fight', stripped());
    expect(decisions.at(-1)?.refused).toBe(
      t('automation.gearRecovery.refusalNotReached', {
        room: 'Ancient Stronghold, Stable',
        why: 'a fight'
      })
    );
    expect(sent).toEqual([]);
  });
});

/*
 * The bounds on trying again (todo 21).
 *
 * A recovery walks a freshly dead, stripped character back to the room that
 * killed it. Where that room is still dangerous the attempt is itself a way to
 * die, and without a bound the client makes the trip again, and again, each one
 * costing a life. Measured on a soak run: two deaths on one journey, fifty
 * minutes, zero laps.
 */
describe('the bounds on going back', () => {
  const withBounds = (over: Partial<MovementConfig>) => make(movement(over));

  const lives = (state: CharacterState, count: number | null): CharacterState => ({
    ...state,
    progress: { ...state.progress, lives: count }
  });

  it('refuses at the lives floor, naming both figures', () => {
    withBounds({ recoverGearFloor: 2 }).onCharacter(lives(stripped(), 2));
    expect(walked).toEqual([]);
    expect(notices).toContain(
      t('automation.gearRecovery.refused', {
        refused: t('automation.gearRecovery.refusalLives', { lives: 2, floor: 2 })
      })
    );
    expect(decisions.at(-1)?.acted).toBe(false);
  });

  it('goes with lives to spare', () => {
    withBounds({ recoverGearFloor: 2 }).onCharacter(lives(stripped(), 3));
    expect(walked).toHaveLength(1);
  });

  /* Unknown is not low — the rule every threshold in this client follows. */
  it('goes where the life count has not been read', () => {
    withBounds({ recoverGearFloor: 2 }).onCharacter(lives(stripped(), null));
    expect(walked).toHaveLength(1);
  });

  it('treats a floor of zero as no floor at all', () => {
    withBounds({ recoverGearFloor: 0 }).onCharacter(lives(stripped(), 1));
    expect(walked).toHaveLength(1);
  });

  /*
   * And the try count, for the case where lives are plentiful and the room is
   * simply lethal. Counted in a row: each failed journey, then the refusal.
   */
  it('stops after the stated number of journeys that did not reach the kit', () => {
    const recovery = withBounds({ recoverGearTries: 2, recoverGearFloor: 0 });
    for (let death = 1; death <= 3; death += 1) {
      const state = {
        ...stripped(),
        lastDeath: { map: 8, number: 915, name: 'Ancient Stronghold, Stable', at: DIED_AT + death }
      };
      recovery.onCharacter(state);
      recovery.onWalkEnded(false, 'stopped', state);
    }
    // Two journeys, then the third refused before walking.
    expect(walked).toHaveLength(2);
    expect(notices).toContain(
      t('automation.gearRecovery.refused', {
        refused: t('automation.gearRecovery.refusalTries', { tries: 2 })
      })
    );
  });

  /* A journey that reaches the pile clears the run. */
  it('forgets the failures once a recovery gets there', () => {
    const recovery = withBounds({ recoverGearTries: 2, recoverGearFloor: 0 });
    const first = {
      ...stripped(),
      lastDeath: { map: 8, number: 915, name: 'Ancient Stronghold, Stable', at: DIED_AT + 1 }
    };
    recovery.onCharacter(first);
    recovery.onWalkEnded(false, 'stopped', first);

    const second = {
      ...atTheStable(),
      lastDeath: { map: 8, number: 915, name: 'Ancient Stronghold, Stable', at: DIED_AT + 2 }
    };
    recovery.onCharacter(second);
    here = '8/915';
    recovery.onWalkEnded(true, null, second);

    // A third is attempted, because the run was broken by the one that worked.
    const third = {
      ...stripped(),
      lastDeath: { map: 8, number: 915, name: 'Ancient Stronghold, Stable', at: DIED_AT + 3 }
    };
    here = '1/100';
    recovery.onCharacter(third);
    expect(walked.length).toBeGreaterThan(1);
  });
});

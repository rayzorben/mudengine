import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { RestAway, type RestAwayPlanner } from '../RestAway';
import { CommandQueue } from '../CommandQueue';
import { t } from '../../app/i18n';
import { DEFAULT_CONFIG, type AutomationConfig, type HealthConfig } from '../../../shared/config';
import { EMPTY_CHARACTER, type CharacterState, type RoomOccupant } from '../../../shared/character';
import { classifyOccupant } from '../../../shared/mobs';
import type { SafetyDecision } from '../../../shared/automation';
import type { Direction } from '../../../shared/world';
import type { DecisionKind } from '../../../shared/decisionSettings';
import { DEFAULT_INTERNAL } from '../../../shared/internal';

const automation: AutomationConfig = {
  ...DEFAULT_CONFIG.automation,
  pacing: { window: 8, minGapMs: 0, ackTimeoutMs: 1000 }
};

const health = (over: Partial<HealthConfig> = {}): HealthConfig => ({
  ...DEFAULT_CONFIG.automation.health,
  restBelow: 0.35,
  restTo: 0.7,
  restNextDoor: true,
  ...over
});

const mob = (name: string): RoomOccupant =>
  classifyOccupant(name, {
    players: new Set<string>(),
    mob: () => ({ disposition: 'hostile', uncertain: false, costly: 'never' })
  });

/** Hurt, in the wererat lair, the fight over and the room empty. */
function hurtInTheLair(over: Partial<CharacterState> = {}): CharacterState {
  const base = structuredClone(EMPTY_CHARACTER);
  return {
    ...base,
    phase: 'in-game',
    room: { ...base.room, map: 8, number: 915, name: 'Ancient Stronghold, Stable', occupants: [] },
    vitals: { ...base.vitals, hp: 60, hpMax: 289 },
    ...over
  };
}

/** The neighbour, seen through a peek at `at`. */
function peeked(
  state: CharacterState,
  direction: Direction,
  occupants: RoomOccupant[],
  at: number
): CharacterState {
  const base = structuredClone(EMPTY_CHARACTER);
  return {
    ...state,
    peeked: {
      direction,
      room: { ...base.room, map: 8, number: 914, name: 'Ancient Stronghold, Yard', occupants },
      at
    }
  };
}

let sent: string[];
/** The setting each sent command and each notice files under, in order. */
let kinds: (DecisionKind | undefined)[];
let noticeKinds: (DecisionKind | undefined)[];
let notices: string[];
let decisions: SafetyDecision[];
let queue: CommandQueue;
let here: string | null;
let looping: boolean;

const planner = (over: Partial<RestAwayPlanner> = {}): RestAwayPlanner => ({
  here: () => here,
  lairClock: (room) => (room === '8/915' ? 30 : null),
  neighbours: (room) =>
    room === '8/915'
      ? [
          { direction: 'n', to: '8/914', name: 'Ancient Stronghold, Yard' },
          { direction: 'e', to: '8/916', name: 'Ancient Stronghold, Hall' }
        ]
      : [],
  roomHurts: () => null,
  moveInFlight: () => false,
  walk: () => null,
  looping: () => looping,
  busy: () => false,
  stayingReason: () => null,
  ...over
});

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_700_000_000_000);
  sent = [];
  kinds = [];
  noticeKinds = [];
  notices = [];
  decisions = [];
  here = '8/915';
  looping = false;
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

const make = (config = health(), over: Partial<RestAwayPlanner> = {}, enabled = true): RestAway =>
  new RestAway({ health: config, enabled, combat: { mobRules: [] } }, queue, planner(over), {
    notice: (m, kind) => {
      notices.push(m);
      noticeKinds.push(kind);
    },
    decided: (d) => decisions.push(d)
  });
const drain = (): void => void vi.advanceTimersByTime(500);

describe('resting in a lair with a short clock', () => {
  it('refuses the rest there, out loud with the clock, and looks next door first', () => {
    const auto = make();
    expect(auto.consider(hurtInTheLair(), true)).toBe('took-over');
    drain();
    expect(sent).toEqual(['l n']);
    expect(notices[0]).toBe(
      t('automation.restAway.refusingHere', { seconds: 30, name: 'Ancient Stronghold, Yard' })
    );
    expect(noticeKinds[0]).toBe('rest-away');
    expect(kinds).toEqual(['rest-away']);
  });

  it('steps into the peeked room only when nobody is standing in it, and rests there', () => {
    const auto = make();
    auto.consider(hurtInTheLair(), true);
    drain();
    auto.consider(peeked(hurtInTheLair(), 'n', [], Date.now()), true);
    drain();
    expect(sent).toEqual(['l n', 'n']);
    // Landed: the rest is now `Recovery`'s, in a room with no clock.
    here = '8/914';
    expect(auto.consider(peeked(hurtInTheLair(), 'n', [], Date.now()), true)).toBe('not-mine');
    expect(decisions.at(-1)).toMatchObject({ action: 'rest away', acted: true });
  });

  /*
   * 2026-10-01: a loop's leg sent `n` while this step was still on the wire,
   * and the walk read the room the step reached as its own: a location mismatch.
   */
  it('lets a walk that began during the look keep the character', () => {
    let walking = false;
    const auto = make(health(), { walk: () => (walking ? 'marching' : null) });
    auto.consider(hurtInTheLair(), true);
    drain();
    walking = true;
    expect(auto.consider(peeked(hurtInTheLair(), 'n', [], Date.now()), true)).toBe('took-over');
    drain();
    expect(sent).toEqual(['l n']);
  });

  /*
   * Festus on the Lorthan River, 2026-11-17: four monsters moved in between
   * the `l e` and its answer, the step went out anyway and they followed.
   */
  it('does not step out once monsters have moved in during the look', () => {
    const auto = make();
    auto.consider(hurtInTheLair(), true);
    drain();
    expect(sent).toEqual(['l n']);
    const crowded = hurtInTheLair();
    crowded.room.occupants = [mob('thin muck crab')];
    expect(auto.consider(peeked(crowded, 'n', [], Date.now()), true)).toBe('took-over');
    drain();
    expect(sent).toEqual(['l n']);
    expect(notices.at(-1)).toBe(t('automation.restAway.monstersCame'));
    // And the step does go once they are gone: the look is asked again.
    auto.consider(hurtInTheLair(), true);
    drain();
    expect(sent).toEqual(['l n', 'l n']);
  });

  it('does not look next door until what followed the last step has had time to walk in', () => {
    const auto = make();
    here = '8/914';
    auto.noteRoom(hurtInTheLair());
    expect(auto.followed).toBe(false);
    // Stepped into the lair: the arrival moves.
    here = '8/915';
    const arrived = hurtInTheLair();
    arrived.room.arrival += 1;
    auto.noteRoom(arrived);
    expect(auto.followed).toBe(true);
    expect(auto.consider(arrived, true)).toBe('took-over');
    drain();
    expect(sent).toEqual([]);
    vi.advanceTimersByTime(DEFAULT_INTERNAL.tuning.rest.followersMs);
    expect(auto.followed).toBe(false);
    expect(auto.consider(arrived, true)).toBe('took-over');
    drain();
    expect(sent).toEqual(['l n']);
  });

  /* The reviewer's case: somebody dragged the room full and hung up. */
  it('does not step into a room something is standing in, and tries the next neighbour', () => {
    const auto = make();
    auto.consider(hurtInTheLair(), true);
    drain();
    auto.consider(peeked(hurtInTheLair(), 'n', [mob('wererat'), mob('wererat')], Date.now()), true);
    expect(notices.at(-1)).toBe(
      t('automation.restAway.notSafe', {
        name: 'Ancient Stronghold, Yard',
        who: 'wererat, wererat'
      })
    );
    auto.consider(hurtInTheLair(), true);
    drain();
    expect(sent).toEqual(['l n', 'l e']);
  });

  it('does not step into a room too dark to see into', () => {
    const auto = make();
    auto.consider(hurtInTheLair(), true);
    drain();
    const dark = peeked(hurtInTheLair(), 'n', [], Date.now());
    dark.peeked!.room.light = 'very dark';
    auto.consider(dark, true);
    auto.consider(hurtInTheLair(), true);
    drain();
    expect(sent).toEqual(['l n', 'l e']);
  });

  /* rayzor, 2026-10-10: walked north into the lair and stepped on north to rest. */
  it('looks first into the room the character came from', () => {
    const auto = make();
    here = '8/916';
    auto.noteRoom(hurtInTheLair());
    here = '8/915';
    auto.noteRoom(hurtInTheLair());
    auto.consider(hurtInTheLair(), true);
    drain();
    expect(sent).toEqual(['l e']);
    expect(notices[0]).toBe(
      t('automation.restAway.refusingHere', { seconds: 30, name: 'Ancient Stronghold, Hall' })
    );
  });

  it('keeps the exits in order when the character came from no room next door', () => {
    const auto = make();
    here = '8/916';
    auto.noteRoom(hurtInTheLair());
    here = null;
    auto.noteRoom(hurtInTheLair());
    here = '8/915';
    auto.noteRoom(hurtInTheLair());
    auto.consider(hurtInTheLair(), true);
    drain();
    expect(sent).toEqual(['l n']);
  });

  it('rests here after all, once, when no neighbour is safe', () => {
    const auto = make(health(), { neighbours: () => [] });
    expect(auto.consider(hurtInTheLair(), true)).toBe('rest-here');
    expect(auto.consider(hurtInTheLair(), true)).toBe('rest-here');
    expect(notices).toHaveLength(1);
    expect(notices[0]).toBe(t('automation.restAway.noSafeRoom', { seconds: 30 }));
    expect(decisions[0]).toMatchObject({ action: 'rest away', acted: false });
    expect(sent).toEqual([]);
  });

  it('treats a look nothing answered as not proven safe', () => {
    const auto = make();
    auto.consider(hurtInTheLair(), true);
    drain();
    vi.advanceTimersByTime(5000);
    expect(auto.consider(hurtInTheLair(), true)).toBe('took-over');
    expect(notices.at(-1)).toBe(
      t('automation.restAway.peekUnanswered', { name: 'Ancient Stronghold, Yard' })
    );
    auto.consider(hurtInTheLair(), true);
    drain();
    expect(sent).toEqual(['l n', 'l e']);
  });

  it('steps back once rested, unless a lap has the character', () => {
    const auto = make();
    auto.consider(hurtInTheLair(), true);
    drain();
    auto.consider(peeked(hurtInTheLair(), 'n', [], Date.now()), true);
    drain();
    here = '8/914';
    auto.consider(hurtInTheLair(), true);
    // Rested to the ceiling: back through the door it came by.
    auto.consider(hurtInTheLair({ vitals: { ...hurtInTheLair().vitals, hp: 250 } }), false);
    drain();
    expect(sent).toEqual(['l n', 'n', 's']);
    expect(notices.at(-1)).toBe(t('automation.restAway.steppingBack', { direction: 's' }));
    expect(noticeKinds.at(-1)).toBe('rest-away-back');
    expect(kinds).toEqual(['rest-away', 'rest-away', 'rest-away-back']);
  });

  /*
   * Rayzor, 2027-01-01: a bladesman walked into the room rested in and swung
   * at Yang, which ended the rest, and Rayzor stepped back into the lair.
   */
  it('fights a monster that walks in here and finishes the rest before stepping back', () => {
    const auto = make();
    auto.consider(hurtInTheLair(), true);
    drain();
    auto.consider(peeked(hurtInTheLair(), 'n', [], Date.now()), true);
    drain();
    here = '8/914';
    auto.consider(hurtInTheLair(), true);
    const joined = hurtInTheLair();
    joined.room.occupants = [mob('thin nanati bladesman')];
    auto.consider(joined, false);
    auto.consider(joined, false);
    drain();
    expect(sent).toEqual(['l n', 'n']);
    expect(
      notices.filter((n) => n === t('automation.restAway.backFight', { direction: 's' }))
    ).toHaveLength(1);
    // The fight over, the rest is finished, then the step back goes.
    auto.consider(hurtInTheLair(), true);
    auto.consider(hurtInTheLair({ vitals: { ...hurtInTheLair().vitals, hp: 250 } }), false);
    drain();
    expect(sent).toEqual(['l n', 'n', 's']);
  });

  /*
   * Yang, 2026-12-14: rested in Lagoon, Reef, was moved to the Temple by
   * `sys go sil` during the rest, and stepped `sw` there once rested.
   */
  it('does not step back from a room it was moved to during the rest', () => {
    const auto = make();
    auto.consider(hurtInTheLair(), true);
    drain();
    auto.consider(peeked(hurtInTheLair(), 'n', [], Date.now()), true);
    drain();
    here = '8/914';
    auto.consider(hurtInTheLair(), true);
    here = '1/2189';
    auto.consider(hurtInTheLair({ vitals: { ...hurtInTheLair().vitals, hp: 250 } }), false);
    drain();
    // The step-back test above is the positive control: from 8/914 it sends `s`.
    expect(sent).toEqual(['l n', 'n']);
    expect(notices.at(-1)).toBe(t('automation.restAway.backMoved', { direction: 's' }));
    expect(noticeKinds.at(-1)).toBe('rest-away-back-dropped');
  });

  it('does not step back from a room it cannot place, and says the room is unknown', () => {
    const auto = make();
    auto.consider(hurtInTheLair(), true);
    drain();
    auto.consider(peeked(hurtInTheLair(), 'n', [], Date.now()), true);
    drain();
    here = '8/914';
    auto.consider(hurtInTheLair(), true);
    here = null;
    auto.consider(hurtInTheLair({ vitals: { ...hurtInTheLair().vitals, hp: 250 } }), false);
    drain();
    expect(sent).toEqual(['l n', 'n']);
    expect(notices.at(-1)).toBe(t('automation.restAway.backUnknown', { direction: 's' }));
  });

  it('leaves the way on to a walk held for the rest', () => {
    const auto = make(health(), { walk: () => 'held' });
    auto.consider(hurtInTheLair(), true);
    drain();
    auto.consider(peeked(hurtInTheLair(), 'n', [], Date.now()), true);
    drain();
    here = '8/914';
    auto.consider(hurtInTheLair(), true);
    auto.consider(hurtInTheLair({ vitals: { ...hurtInTheLair().vitals, hp: 250 } }), false);
    drain();
    expect(sent).toEqual(['l n', 'n']);
    expect(notices.at(-1)).toBe(t('automation.restAway.backWalk', { direction: 's' }));
  });

  it('leaves the walk to a lap that is running', () => {
    looping = true;
    const auto = make();
    auto.consider(hurtInTheLair(), true);
    drain();
    auto.consider(peeked(hurtInTheLair(), 'n', [], Date.now()), true);
    drain();
    here = '8/914';
    auto.consider(hurtInTheLair(), true);
    auto.consider(hurtInTheLair({ vitals: { ...hurtInTheLair().vitals, hp: 250 } }), false);
    drain();
    expect(sent).toEqual(['l n', 'n']);
  });
});

/*
 * The user, 2026-10-03: festus joined Headcase's party with automation off,
 * turned it on, and stepped ne out of the lair to rest, which left the party.
 * Stepping out is moving: never for a follower, never while nothing takes the
 * character anywhere.
 */
describe('a character the client is taking nowhere', () => {
  it('rests in the lair, says why once, and looks into nothing', () => {
    const why = t('session.safety.escapeFollowingReason', { leader: 'Headcase' });
    const auto = make(undefined, { stayingReason: () => why });
    expect(auto.consider(hurtInTheLair(), true)).toBe('rest-here');
    expect(auto.consider(hurtInTheLair(), true)).toBe('rest-here');
    drain();
    expect(sent).toEqual([]);
    expect(notices).toEqual([t('automation.restAway.staying', { seconds: 30, why })]);
  });

  it('does not step back into the lair once nothing takes it anywhere', () => {
    let staying: string | null = null;
    const auto = make(undefined, { stayingReason: () => staying });
    auto.consider(hurtInTheLair(), true);
    drain();
    auto.consider(peeked(hurtInTheLair(), 'n', [], Date.now()), true);
    drain();
    here = '8/914';
    auto.consider(hurtInTheLair(), true);
    expect(sent).toEqual(['l n', 'n']);
    // Rested, as the step-back test is; the positive control there sends `s`.
    staying = t('session.safety.escapeStayingReason');
    auto.consider(hurtInTheLair({ vitals: { ...hurtInTheLair().vitals, hp: 250 } }), false);
    drain();
    expect(sent).toEqual(['l n', 'n']);
  });
});

describe('everywhere else', () => {
  it('is not its business in a room with no lair, a long clock, or with the switch off', () => {
    expect(make(health(), { lairClock: () => null }).consider(hurtInTheLair(), true)).toBe(
      'not-mine'
    );
    expect(make(health(), { lairClock: () => 3600 }).consider(hurtInTheLair(), true)).toBe(
      'not-mine'
    );
    expect(make(health({ restNextDoor: false })).consider(hurtInTheLair(), true)).toBe('not-mine');
    expect(make().consider(hurtInTheLair(), false)).toBe('not-mine');
    expect(sent).toEqual([]);
  });

  // Lair Refills Within (todo 118): the hour-long clock above, under an hour's setting.
  it('steps out of a lair whose clock is within the setting', () => {
    const hourly = make(health({ restNextDoorMinutes: 60 }), { lairClock: () => 3600 });
    expect(hourly.consider(hurtInTheLair(), true)).not.toBe('not-mine');
  });

  it('looks next door from a lair past a neighbour whose spell hurts', () => {
    const lair = make(health(), {
      roomHurts: (room) => (room === '8/914' ? 'river damage' : null)
    });
    expect(lair.consider(hurtInTheLair(), true)).toBe('took-over');
    drain();
    expect(sent).toEqual(['l e']);
    expect(notices[0]).toBe(
      t('automation.restAway.refusingHere', { seconds: 30, name: 'Ancient Stronghold, Hall' })
    );
  });

  /* Todo 20261103-0140-01: such a room is left at any health, by `LeaveHarm`. */
  it('leaves a room whose spell hurts, lair or not, to LeaveHarm', () => {
    const hurting = { roomHurts: (room: string) => (room === '8/915' ? 'river damage' : null) };
    expect(make(health(), hurting).consider(hurtInTheLair(), true)).toBe('not-mine');
    expect(
      make(health(), { ...hurting, lairClock: () => null }).consider(hurtInTheLair(), true)
    ).toBe('not-mine');
    drain();
    expect(sent).toEqual([]);
    expect(notices).toEqual([]);
    expect(decisions).toEqual([]);
  });

  it('waits out a move in flight, a marching walk and an escape rather than stepping', () => {
    for (const over of [
      { moveInFlight: () => true },
      { walk: () => 'marching' as const },
      { busy: () => true }
    ]) {
      expect(make(health(), over).consider(hurtInTheLair(), true)).toBe('took-over');
    }
    expect(sent).toEqual([]);
  });
});

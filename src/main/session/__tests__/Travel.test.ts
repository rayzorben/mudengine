import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { t } from '../../app/i18n';
import { tuning } from '../../app/tuning';
import { planner as loopPlanner } from '../../automation/__tests__/LoopRunner.harness';
import { LoopRunner } from '../../automation/LoopRunner';
import type { StopperAnswer } from '../../automation/PartyStoppers';
import { followStop, personStop, stoppedByPerson } from '../../automation/personStop';
import { SessionSwitches } from '../../automation/SessionSwitches';
import { runStarted } from '../../automation/walk/startWords';
import { Travel, type TravelParts, type TravelSession } from '../Travel';
import type { RouteReadPlanned } from '../../world/LapPlanner';
import type { RouteReadAsk } from '../../world/routeRead';
import { percentText, type SafetyDecision } from '../../../shared/automation';
import type { Block } from '../../../shared/blocks';
import type { DecisionKind } from '../../../shared/decisionSettings';
import {
  EMPTY_CHARACTER,
  NO_FIGHT_SIGNS,
  partyMember,
  type CharacterState,
  type RoomOccupant
} from '../../../shared/character';
import { DEFAULT_CONFIG, type AutomationConfig } from '../../../shared/config';
import { wireItem } from '../../../shared/entities';
import { DEFAULT_INTERNAL } from '../../../shared/internal';
import { NO_LOOP } from '../../../shared/loops';
import { NOT_MOVING, type Movement } from '../../../shared/movement';
import { classifyOccupant } from '../../../shared/mobs';
import type { FledEntry } from '../../../shared/fled';
import type { AfterRun } from '../../../shared/safety';
import { IDLE_WALK } from '../../../shared/walk';
import { agreedTo, portalPhrasesOf, portalsToAsk, portalsUnagreed } from '../../../shared/portals';
import { roomAddress, type Route, type RoomId } from '../../../shared/world';

const ooze: RoomOccupant = classifyOccupant('black ooze', {
  players: new Set<string>(),
  mob: () => ({ disposition: 'hostile', uncertain: false, costly: 'never' })
});

/** The Silver River's spell, stopped by a log raft. */
const RIVER_DAMAGE = { spell: 753, name: 'river damage', items: [{ id: 690, name: 'log raft' }] };

/** Standing in a room with two ways out and the monster in it, out of any fight. */
function beside(): CharacterState {
  const base = structuredClone(EMPTY_CHARACTER);
  return {
    ...base,
    phase: 'in-game',
    name: 'Vaelor',
    vitals: { ...base.vitals, hp: 100, hpMax: 100 },
    room: {
      ...base.room,
      name: 'Rat Cellar',
      occupants: [ooze],
      exits: ['n', 's'].map((direction) => ({
        direction,
        note: null,
        targetMap: null,
        targetRoom: null,
        targetName: null,
        requirement: null
      }))
    }
  };
}

const config: AutomationConfig = {
  ...DEFAULT_CONFIG.automation,
  enabled: true,
  combat: {
    ...DEFAULT_CONFIG.automation.combat,
    mobRules: [{ mob: 'black ooze', treat: 'escape' }]
  },
  safety: {
    ...DEFAULT_CONFIG.automation.safety,
    retreat: { ...DEFAULT_CONFIG.automation.safety.retreat, enabled: true }
  }
};

/** Travel over whole-port doubles; `walk` says whether a walk is stepping or held. */
function travel(
  state: CharacterState,
  walk: 'stepping' | 'held' | 'none',
  going = true,
  master = { on: true, writes: true },
  overrides: Partial<TravelSession> & {
    settings?: AutomationConfig;
    combatOn?: boolean;
    world?: TravelParts['world'];
    /** The room's spell that hurts the character, by room (`RoomHazards.roomHurts`). */
    hurts?: (room: string) => string | null;
    heal?: TravelParts['heal'];
    castRound?: TravelParts['castRound'];
    /** The route worker (`LegWorker`); absent, every leg is planned on this thread. */
    legWorker?: TravelParts['raft']['worker'];
  } = {}
) {
  const sent: string[] = [];
  const kinds: Array<DecisionKind | undefined> = [];
  const switched: boolean[] = [];
  const notices: string[] = [];
  const decisions: SafetyDecision[] = [];
  const parts: TravelParts = {
    tracker: {
      current: state,
      pendingMoves: 0,
      trail: [],
      wayBackFrom: () => null,
      retraced: vi.fn(),
      players: {}
    },
    world: overrides.world,
    errands: {
      // As `Errands.planFromHere` from a room the tracker has not placed.
      planFromHere: vi.fn<TravelParts['errands']['planFromHere']>(() =>
        t('session.loop.unknownRoom')
      ),
      // As `Errands.legWithin` for a plan inside its time.
      legWithin: vi.fn<TravelParts['errands']['legWithin']>((_ms, to, options, kind) =>
        parts.errands.planFromHere(to, options, kind)
      ),
      planTo: vi.fn(() => null),
      routeBetween: vi.fn(() => t('session.loop.noRealmData')),
      travellerNow: vi.fn<TravelParts['errands']['travellerNow']>(() => ({})),
      // As `Errands.reachKey` while nothing that decides a way moves.
      reachKey: vi.fn(() => 'reach'),
      lapTraveller: vi.fn<TravelParts['errands']['lapTraveller']>(() => ({})),
      findStop: vi.fn(() => 'unplaced'),
      shun: vi.fn(),
      boughtTo: vi.fn(() => null),
      priceAt: vi.fn(() => null),
      legsThrough: vi.fn(() => null),
      // As `Errands.lapLegWithin` with no realm loaded; a planned leg is its route.
      lapLegWithin: vi.fn<TravelParts['errands']['lapLegWithin']>(() => null),
      lapLegPlanned: vi.fn<TravelParts['errands']['lapLegPlanned']>(
        (_owed, answer) => answer.route
      ),
      // As `Errands.legForState` and `stopRoom` with no realm loaded.
      legForState: vi.fn(() => null),
      stopRoom: vi.fn(() => null),
      // A way that charges nothing, or within the share (`Errands.fareOf`).
      fareOf: vi.fn(() => null),
      cashFrom: vi.fn(() => []),
      nearestRoom: vi.fn(() => null),
      // As `Errands.spellsHold` with no realm loaded: it cannot say.
      spellsHold: vi.fn<TravelParts['errands']['spellsHold']>(() => null),
      // As `Errands.portalsOf` on a realm with no `sys go` towns.
      portalsOf: (steps) => portalPhrasesOf(steps, new Set()),
      // As `Errands.portalsUnagreed`, by these settings.
      portalsUnagreed: (way) => portalsUnagreed(way, settings.movement, new Set(), undefined),
      // As `Errands.asked`, by these settings.
      asked: (way) => ({
        ...way,
        portalsToAsk: portalsToAsk(way.steps, settings.movement, new Set(), undefined)
      }),
      // As `Errands.nearestAhead` with no realm to sweep: only the room stood in is reached.
      nearestAhead: vi.fn<TravelParts['errands']['nearestAhead']>((ahead) => {
        const here = roomAddress(state.room);
        const at = here === null ? undefined : ahead.get(here);
        return here === null || at === undefined ? null : { room: here, at };
      }),
      // As `Errands.refusedWays` before the realm refused anything.
      refusedWays: () => new Set(),
      itemSources: () => ({ shops: [], asks: [], droppers: [], lairs: [] })
    },
    roomHazards: {
      stoppersAlong: vi.fn(() => []),
      partyStoppersAlong: vi.fn(() => []),
      counterFor: vi.fn(() => null),
      roomHurts: (room) => overrides.hurts?.(room) ?? null,
      hurtsHere: (here) => {
        const { map, number } = here.room;
        return map === null || number === null
          ? null
          : (overrides.hurts?.(`${map}/${number}`) ?? null);
      }
    },
    queue: {
      enqueue: (intent) => {
        sent.push(intent.command);
        kinds.push(intent.decision);
        return true;
      },
      offer: (intent) => {
        sent.push(intent.command);
        kinds.push(intent.decision);
        return 'queued';
      },
      cancel: vi.fn(() => 0)
    },
    walker: {
      // As `Walker.start`: null once the walk has started, otherwise the refusal.
      start: vi.fn<TravelParts['walker']['start']>(() => null),
      stop: vi.fn(),
      forgetWay: vi.fn(),
      walking: walk !== 'none',
      remaining: [],
      holding: walk === 'held' ? 'fight' : null,
      waitsOnMember: false,
      progress: IDLE_WALK,
      journey: null,
      unfinished: null,
      keptRoute: null,
      noteEscaped: vi.fn(),
      restate: vi.fn()
    },
    loops: {
      progress: NO_LOOP,
      // As `LoopRunner.start`: null once the loop has started, otherwise the refusal.
      start: vi.fn<TravelParts['loops']['start']>(() => null),
      // As `LoopRunner.reserveRun`: the next run number.
      reserveRun: (() => {
        let runs = 0;
        return () => (runs += 1);
      })(),
      stop: vi.fn(),
      // As `LoopRunner.resume` with no loop stopped.
      resume: vi.fn<TravelParts['loops']['resume']>(() => t('automation.loops.refusalNotStopped')),
      restate: vi.fn(),
      release: vi.fn(),
      noteErrand: vi.fn(),
      noteErrandOver: vi.fn(),
      noteEscaped: vi.fn(),
      notePvpWindow: vi.fn(),
      noteOnline: vi.fn(),
      carried: false,
      heading: null,
      headingKind: null,
      avoided: new Set(),
      strayedFrom: null,
      place: null,
      lapRun: 0,
      runsThrough: () => false,
      // As `LoopRunner.joining` for a character on none of the stops.
      joining: () => ({ stop: 0, standing: false })
    },
    combat: { willFight: true, alsoFight: vi.fn(), stopFighting: vi.fn() },
    supplies: {
      current: null,
      considerBeforeWalk: vi.fn<TravelParts['supplies']['considerBeforeWalk']>(() => null),
      replaced: vi.fn(),
      abandon: vi.fn(),
      fetch: vi.fn<TravelParts['supplies']['fetch']>(() => null)
    },
    remotes: {
      leftBehind: vi.fn(),
      listedAway: () => false,
      outForGood: vi.fn(),
      takeBack: vi.fn(),
      removed: () => false,
      hungUp: () => false,
      partyOf: vi.fn<TravelParts['remotes']['partyOf']>(() => true),
      letGo: vi.fn(),
      whereUnsettled: () => false,
      whereLocated: () => null,
      regrouping: () => false,
      releaseRegroup: vi.fn(),
      stopRegroup: vi.fn(),
      huntStarted: vi.fn(),
      stoppers: {
        settle: vi.fn<TravelParts['remotes']['stoppers']['settle']>(() => ({
          asking: [],
          answers: new Map(),
          unasked: []
        })),
        askWealth: vi.fn<TravelParts['remotes']['stoppers']['askWealth']>(() => true),
        purseOf: vi.fn<TravelParts['remotes']['stoppers']['purseOf']>(() => undefined),
        forget: vi.fn(),
        gave: vi.fn(),
        askAgainWhoLacked: vi.fn(),
        used: vi.fn(),
        sweep: vi.fn()
      },
      ask: vi.fn(() => true),
      away: []
    },
    trainLevel: { busy: false, abandon: vi.fn() },
    outgrown: { busy: false, abandon: vi.fn() },
    recoverGear: { busy: false, deciding: () => false },
    hostTrips: { busy: false, stoppable: false, abandon: vi.fn(), stop: vi.fn(), giveUp: vi.fn() },
    areaSearch: { busy: false, abandon: vi.fn(), stop: vi.fn() },
    hunt: { noteStopped: vi.fn(), noteLapStopped: vi.fn() },
    itemErrand: {
      running: false,
      byLap: false,
      collect: vi.fn<TravelParts['itemErrand']['collect']>(() => null),
      acquire: vi.fn<TravelParts['itemErrand']['acquire']>(() => null),
      abandon: vi.fn()
    },
    questRunner: { running: false, abandon: vi.fn() },
    light: { beforeLap: vi.fn(), settle: vi.fn() },
    signs: NO_FIGHT_SIGNS,
    // No heal due unless a test says so (`HealFirst`).
    heal: overrides.heal ?? { selfHealDue: () => false, selfHealSentSince: () => false },
    castRound: overrides.castRound ?? { unspent: () => true, answering: false },
    raft: {
      quests: { wantedBy: () => null },
      ...(overrides.legWorker === undefined ? {} : { worker: overrides.legWorker })
    }
  };
  const settings = overrides.settings ?? config;
  // The session's auto-combat switch, on unless said, and every flip of it.
  const flips: boolean[] = [];
  const switches = new SessionSwitches({
    notice: (message) => void notices.push(message),
    changed: () => void flips.push(switches.on('combat'))
  });
  if (overrides.combatOn === false) switches.set('combat', false);
  flips.length = 0;
  const combat = { flips, switches };
  // And Auto-Rest's (todo 148).
  const rest = { on: settings.health.autoRest, flips: [] as boolean[] };
  const session: TravelSession = {
    config: () => ({
      ...settings,
      enabled: master.on,
      health: { ...settings.health, autoRest: rest.on }
    }),
    movement:
      overrides.movement ??
      (() =>
        going
          ? { kind: 'route', moving: true, resumable: false, onTrack: true }
          : { ...NOT_MOVING }),
    loopNamed: () => undefined,
    dropTyped: vi.fn(),
    notice: (message) => void notices.push(message),
    decided: (decision) => void decisions.push(decision),
    hangUpAfterRun: overrides.hangUpAfterRun ?? (() => null),
    teleport: () => ({ insteadOfRun: () => false, consider: () => {} }),
    askHangUp: overrides.askHangUp ?? (() => {}),
    stepToBePlaced: overrides.stepToBePlaced ?? (() => undefined),
    findRoom: overrides.findRoom ?? (() => 'spent'),
    fled: overrides.fled ?? (() => []),
    keepFled: overrides.keepFled ?? (() => {}),
    sink: {},
    driven: overrides.driven ?? (() => false),
    moveOnly: overrides.moveOnly ?? (() => false),
    switches,
    switchAutomation: (name, on) => {
      if (name === 'autoRest') {
        rest.flips.push(on);
        if (master.writes) rest.on = on;
        return master.writes;
      }
      switched.push(on);
      if (master.writes) master.on = on;
      return master.writes;
    }
  };
  return {
    travel: new Travel(parts, session),
    parts,
    sent,
    kinds,
    notices,
    decisions,
    switched,
    combat,
    rest
  };
}

/*
 * Todo 818: out of a fight, a walk still stepping leaves the room by its own
 * next step, so the escape a row asks for is for a character standing there.
 */
describe('escaping a monster its row names, out of a fight', () => {
  it('runs while the walk is held here', () => {
    const state = beside();
    const { travel: moving, sent } = travel(state, 'held');
    moving.considerEscape(state);
    expect(sent).toEqual(['n']);
  });

  it('leaves it to a walk still stepping out of the room', () => {
    const state = beside();
    const { travel: moving, sent, notices } = travel(state, 'stepping');
    moving.considerEscape(state);
    expect(sent).toEqual([]);
    expect(notices).toEqual([]);
  });

  /* 2026-10-02: scripted, standing in a fight at login before its first step, and killed. */
  it('runs where an extension is scripting the character, standing still between steps', () => {
    const state = beside();
    const { travel: scripted, sent } = travel(state, 'none', false, undefined, {
      driven: () => true
    });
    scripted.considerEscape(state);
    expect(sent).toEqual(['n']);
  });

  /* 2026-10-06, on review: a death the gear recovery has not decided on holds trips and goes nowhere itself. */
  it('stays while the gear recovery decides, which holds every other trip', () => {
    const state = beside();
    const { travel: deciding, parts, sent } = travel(state, 'none', false);
    parts.recoverGear.deciding = () => true;
    deciding.considerEscape(state);
    expect(sent).toEqual([]);
    expect(deciding.holdsTrips()).toBe(true);
    expect(deciding.errandUnderWay()).toBe(false);
  });

  /*
   * Nothing is taking the character anywhere, so it stays — and out of a fight
   * the sentence does not claim it is standing and fighting (818, on review).
   */
  it('stays where nothing is taking it, without claiming a fight', () => {
    const state = beside();
    const { travel: idle, sent, notices } = travel(state, 'none', false);
    idle.considerEscape(state);
    expect(sent).toEqual([]);
    expect(notices).toEqual([
      t('session.safety.escapeStaying', {
        why: t('session.safety.whyDreaded', { mob: 'black ooze' }),
        then: t('session.safety.escapeNotOpening')
      })
    ]);
  });
});

/*
 * Soul's first death: two thugs took 28 to 10 in a round; it ran one room, the
 * thug followed and took it to 6, and the cooldown held the second run until
 * the next blow had killed it. The run is the player's rule, the share of
 * health (2026-10-02, the user: a fight is tried, never given up on what the
 * simulator predicts).
 */
describe('running from a fight', () => {
  const plain: AutomationConfig = { ...config, combat: { ...config.combat, mobRules: [] } };
  const hit = (hp: number, name: string, number: number): CharacterState => {
    const state = beside();
    return {
      ...state,
      inCombat: true,
      vitals: { ...state.vitals, hp, hpMax: 34 },
      room: { ...state.room, name, map: 1, number },
      combat: { ...state.combat, attackers: ['black ooze'] }
    };
  };

  it('runs below the share of health set, and not above it', () => {
    const healthy = hit(20, 'Dank Room', 1);
    const kept: FledEntry[][] = [];
    const {
      travel: moving,
      sent,
      kinds,
      parts
    } = travel(healthy, 'none', true, undefined, {
      settings: plain,
      keepFled: (entries) => void kept.push([...entries])
    });
    moving.considerEscape(healthy);
    expect(sent).toEqual([]);
    const hurt = hit(8, 'Dank Room', 1);
    (parts.tracker as { current: CharacterState }).current = hurt;
    moving.considerEscape(hurt);
    expect(sent).toEqual(['n']);
    expect(kinds).toEqual(['run-away']);
    expect(kept.map((list) => list.map((entry) => entry.name))).toEqual([['black ooze']]);
  });

  /* Todo 73: and the room it ran out of is kept out of a trip's route for a while (todo 19). */
  it('marks the room it ran out of for a trip to go round', () => {
    const state = hit(8, 'Dank Room', 1);
    const { travel: moving, parts } = travel(state, 'none', true, undefined, {
      settings: plain
    });
    moving.considerEscape(state);
    expect(parts.errands.shun).toHaveBeenCalledWith('1/1');
  });

  it('runs again at once from a monster that follows, though nothing walks any more', () => {
    const first = hit(10, 'Dank Room', 1);
    let going = true;
    const {
      travel: moving,
      sent,
      parts
    } = travel(first, 'none', true, undefined, {
      settings: plain,
      movement: () =>
        going ? { kind: 'route', moving: true, resumable: false, onTrack: true } : { ...NOT_MOVING }
    });
    moving.considerEscape(first);
    expect(sent).toEqual(['n']);
    // Landed next door, the walk the fight stopped is gone, and the thug follows.
    const next = hit(6, 'Sewer Tunnel', 2);
    going = false;
    (parts.tracker as { current: CharacterState }).current = next;
    moving.settleEscape({ type: 'room' } as never, first.room);
    moving.considerEscape(next);
    expect(sent).toEqual(['n', 'n']);
  });

  /*
   * Rayzor, 2026-12-15 (the user): a round took him from 273 to 90 of 293, the
   * run went from the middle of the chunk and the godheal chosen never did.
   * One heal goes first, and the run decides on the health it leaves.
   */
  describe('with a heal due', () => {
    const round = { open: true, answering: false, healedAt: null as number | null };
    const castRound = {
      unspent: () => round.open,
      get answering() {
        return round.answering;
      }
    };
    // Due until it goes; its cooldown then holds it back, as `AutoHeal.selfHealDue` does.
    const heal = {
      selfHealDue: () => round.healedAt === null,
      selfHealSentSince: (at: number) => round.healedAt !== null && round.healedAt >= at
    };
    /** A cast leaves and waits for its answer; `heals` says whether it is this character's heal. */
    const cast = (heals = true): void => {
      round.open = false;
      round.answering = true;
      if (heals) round.healedAt = Date.now();
    };
    const line = percentText(plain.safety.retreat.belowHealth);
    const build = (state: CharacterState) =>
      travel(state, 'none', true, undefined, { settings: plain, heal, castRound });
    beforeEach(() => {
      round.open = true;
      round.answering = false;
      round.healedAt = null;
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it('heals first, then runs when the heal left health under the line', () => {
      const low = hit(8, 'Dank Room', 1);
      const { travel: moving, sent, notices, decisions } = build(low);
      moving.considerEscape(low);
      expect(sent).toEqual([]);
      expect(moving.healingFirst()).toBe(true);
      const why = t('session.safety.whyHealth', { percent: '24%' });
      expect(notices).toEqual([t('session.safety.healFirst', { why, percent: line })]);
      expect(decisions.map((d) => d.acted)).toEqual([false]);
      // The heal went and waits for its answer.
      cast();
      moving.considerEscape(low);
      expect(sent).toEqual([]);
      // Answered, and health is still under the line.
      round.answering = false;
      moving.considerEscape(low);
      expect(sent).toEqual(['n']);
      expect(moving.healingFirst()).toBe(false);
    });

    it('stays in the fight when the heal lifts health over the line', () => {
      const low = hit(8, 'Dank Room', 1);
      const { travel: moving, sent, parts } = build(low);
      moving.considerEscape(low);
      cast();
      moving.considerEscape(low);
      round.answering = false;
      const healed = hit(30, 'Dank Room', 1);
      (parts.tracker as { current: CharacterState }).current = healed;
      moving.considerEscape(healed);
      expect(sent).toEqual([]);
      expect(moving.healingFirst()).toBe(false);
    });

    it('runs at once when the round has no cast left', () => {
      round.open = false;
      const low = hit(8, 'Dank Room', 1);
      const { travel: moving, sent, notices } = build(low);
      moving.considerEscape(low);
      expect(sent).toEqual(['n']);
      expect(notices).not.toContain(
        t('session.safety.healFirst', {
          why: t('session.safety.whyHealth', { percent: '24%' }),
          percent: line
        })
      );
    });

    it('runs once the heal has had its time, answered or not', () => {
      vi.useFakeTimers();
      const low = hit(8, 'Dank Room', 1);
      const { travel: moving, sent, notices } = build(low);
      moving.considerEscape(low);
      cast();
      vi.advanceTimersByTime(tuning().session.healFirstMs - 1);
      moving.considerEscape(low);
      expect(sent).toEqual([]);
      // No line comes: the hold's own clock asks the run again, and says why it went.
      vi.advanceTimersByTime(1);
      expect(sent).toEqual(['n']);
      const why = t('session.safety.whyHealth', { percent: '24%' });
      const seconds = tuning().session.healFirstMs / 1000;
      expect(notices).toContain(t('session.safety.healFirstLapsed', { why, seconds }));
    });

    it('asks the hang-up again when the heal runs out of time after a caught run', () => {
      vi.useFakeTimers();
      const low = hit(8, 'Dank Room', 1);
      const asked: CharacterState[] = [];
      const { travel: moving, sent } = travel(low, 'none', true, undefined, {
        settings: plain,
        heal,
        castRound,
        hangUpAfterRun: () => 'caught',
        askHangUp: (state) => void asked.push(state)
      });
      moving.considerEscape(low);
      expect(moving.healingFirst()).toBe(true);
      cast();
      vi.advanceTimersByTime(tuning().session.healFirstMs - 1);
      expect(asked).toEqual([]);
      // No line comes: the clock asks the run, which a caught run leaves, then the hang-up.
      vi.advanceTimersByTime(1);
      expect(sent).toEqual([]);
      expect(asked).toEqual([low]);
    });

    it('lets the run go on another cast taking the round, never on its answer as the heal', () => {
      const low = hit(8, 'Dank Room', 1);
      const { travel: moving, sent } = build(low);
      moving.considerEscape(low);
      // A blessing took the round: no heal can go now, so the run goes.
      cast(false);
      moving.considerEscape(low);
      expect(sent).toEqual(['n']);
    });

    it('heals first again in the room a monster followed it into', () => {
      const first = hit(8, 'Dank Room', 1);
      round.open = false;
      const { travel: moving, sent, parts } = build(first);
      moving.considerEscape(first);
      expect(sent).toEqual(['n']);
      // Landed next door, the monster followed, and a new round has its cast.
      round.open = true;
      const next = hit(8, 'Sewer Tunnel', 2);
      (parts.tracker as { current: CharacterState }).current = next;
      moving.settleEscape({ type: 'room' } as never, first.room);
      moving.considerEscape(next);
      expect(sent).toEqual(['n']);
      expect(moving.healingFirst()).toBe(true);
    });
  });

  it('waits out the cooldown in a room nothing followed it into', () => {
    const first = hit(10, 'Dank Room', 1);
    const {
      travel: moving,
      sent,
      parts
    } = travel(first, 'none', true, undefined, {
      settings: plain
    });
    moving.considerEscape(first);
    const empty = { ...hit(6, 'Weapons Shop', 2), combat: { ...first.combat, attackers: [] } };
    (parts.tracker as { current: CharacterState }).current = empty;
    moving.settleEscape({ type: 'room' } as never, first.room);
    moving.considerEscape(empty);
    expect(sent).toEqual(['n']);
  });

  /*
   * Festus, 2026-12-24: the Lord of the Hunt walked in behind the run in the
   * second he landed, the fight's `*Combat Off*` had come, and with the
   * hang-up off nothing ran until its blow four seconds later. The walk he
   * was on ended with the fight. The control is the test above: the same
   * landing with nobody behind it, and the cooldown holds.
   */
  it('runs again at once from a monster that walks in behind it, before it swings', () => {
    const first = { ...hit(10, 'Dank Room', 1), inCombat: true };
    let going = true;
    const {
      travel: moving,
      sent,
      parts
    } = travel(first, 'none', true, undefined, {
      settings: plain,
      movement: (): Movement => ({ ...NOT_MOVING, moving: going })
    });
    moving.considerEscape(first);
    expect(sent).toEqual(['n']);
    going = false;
    const here = hit(6, 'Weapons Shop', 2);
    const empty = {
      ...here,
      inCombat: false,
      combat: { ...here.combat, attackers: [] },
      room: { ...here.room, occupants: [] }
    };
    (parts.tracker as { current: CharacterState }).current = empty;
    moving.settleEscape({ type: 'room' } as never, first.room);
    moving.considerEscape(empty);
    expect(sent).toEqual(['n']);
    // One that never starts a fight is no reason to run.
    const healer = classifyOccupant('town healer', {
      players: new Set<string>(),
      mob: () => ({ disposition: 'passive', uncertain: false, costly: 'never' })
    });
    moving.considerEscape({ ...empty, room: { ...empty.room, occupants: [healer] } });
    expect(sent).toEqual(['n']);
    moving.considerEscape({ ...empty, room: { ...empty.room, occupants: [ooze] } });
    expect(sent).toEqual(['n', 'n']);
  });

  /*
   * Festus, 2026-12-24: at 151 health the run took the way back, through the
   * Marsh Road's 400-damage trap. A trap that leaves the character standing is
   * run through like any exit (the user, 2026-12-24: "sometimes you have to go
   * somewhere and come back the same way").
   */
  describe('with a trap on the way back', () => {
    const trapped = (damage: number, both = false) =>
      ({
        byId: (id: string) =>
          id === '1/1'
            ? {
                map: 1,
                room: 1,
                name: 'Dank Room',
                exits: [
                  { direction: 'n', map: 1, room: 2, requirement: { kind: 'trap', damage } },
                  {
                    direction: 's',
                    map: 1,
                    room: 3,
                    requirement: both ? { kind: 'trap', damage } : null
                  }
                ]
              }
            : undefined
      }) as unknown as TravelParts['world'];
    const run = (damage: number, settings = plain, both = false) => {
      const low = hit(10, 'Dank Room', 1);
      const built = travel(low, 'none', true, undefined, {
        settings,
        world: trapped(damage, both)
      });
      (built.parts.tracker as { wayBackFrom: unknown }).wayBackFrom = () => ({
        from: '1/2',
        to: '1/1',
        direction: 's'
      });
      built.travel.considerEscape(low);
      return built;
    };

    it('goes back through one that leaves health standing', () => {
      expect(run(9).sent).toEqual(['n']);
    });

    it('takes another way out where the trap takes all there is', () => {
      expect(run(10).sent).toEqual(['s']);
    });

    it('stays and says the trap where it is the only way, and runs once healing covers it', () => {
      const { travel: moving, sent, notices, decisions, parts } = run(20, plain, true);
      expect(sent).toEqual([]);
      expect(notices.at(-1)).toContain('the trap there takes 20 health of your 10');
      expect(decisions.at(-1)?.refused).toBe(
        t('session.safety.escapeTrappedReason', { direction: 'n', damage: 20, hp: 10 })
      );
      const max = parts.tracker.current.vitals.hpMax ?? 0;
      const healed = hit(21, 'Dank Room', 1);
      const scaled = { ...healed, vitals: { ...healed.vitals, hpMax: Math.max(max, 100) } };
      vi.useFakeTimers({ now: Date.now() + 60_000 });
      moving.considerEscape(scaled);
      vi.useRealTimers();
      expect(sent).toEqual(['n']);
    });

    it('weighs no trap with Rest Before Traps off', () => {
      const off = { ...plain, health: { ...plain.health, restBeforeTraps: 0 } };
      expect(run(400, off).sent).toEqual(['n']);
    });
  });

  /* The control is *runs again at once from a monster that follows*: the same swing, and it runs. */
  it('does not run again where the hang-up says the run was caught', () => {
    const first = hit(10, 'Dank Room', 1);
    let afterRun: AfterRun | null = null;
    const {
      travel: moving,
      sent,
      parts
    } = travel(first, 'none', true, undefined, {
      settings: plain,
      hangUpAfterRun: () => afterRun
    });
    moving.considerEscape(first);
    expect(sent).toEqual(['n']);
    const next = hit(6, 'Sewer Tunnel', 2);
    (parts.tracker as { current: CharacterState }).current = next;
    moving.settleEscape({ type: 'room' } as never, first.room);
    afterRun = 'caught';
    moving.considerEscape(next);
    expect(sent).toEqual(['n']);
  });

  /*
   * yang, 2026-11-18: `ne` under a mermex hunter's threads was answered `You
   * can't seem to move anywhere!`, the run stayed unanswered for its whole
   * patience and the teleport waited behind it until yang dropped.
   */
  it('takes a hold’s sentence as the run refused, so the teleport is not kept waiting', () => {
    const state = hit(8, 'Dank Room', 1);
    const {
      travel: moving,
      sent,
      parts
    } = travel(state, 'none', true, undefined, {
      settings: plain
    });
    moving.considerEscape(state);
    expect(sent).toEqual(['n']);
    expect(moving.escapeUnanswered).toBe(true);
    // A line that is no answer leaves it waiting: the positive control.
    moving.settleEscape({ type: 'mob-hits', text: '', groups: {} } as never, state.room);
    expect(moving.escapeUnanswered).toBe(true);
    moving.settleEscape(
      { type: 'user-held', text: "You can't seem to move anywhere!", groups: {} } as never,
      state.room
    );
    expect(moving.escapeUnanswered).toBe(false);
    expect(sent).toEqual(['n']);
    expect(parts.errands.spellsHold).not.toHaveBeenCalled();
  });

  it('takes the realm’s sentence for a spell that holds the same way, and no other onset', () => {
    const state = hit(8, 'Dank Room', 1);
    const { travel: moving, parts } = travel(state, 'none', true, undefined, {
      settings: plain
    });
    moving.considerEscape(state);
    const onset = { type: 'spell-onset', text: 'You are entangled!', groups: { spells: 'web' } };
    vi.mocked(parts.errands.spellsHold).mockReturnValue(false);
    moving.settleEscape(onset as never, state.room);
    expect(moving.escapeUnanswered).toBe(true);
    vi.mocked(parts.errands.spellsHold).mockReturnValue(true);
    moving.settleEscape(onset as never, state.room);
    expect(moving.escapeUnanswered).toBe(false);
  });

  it('takes an onset the realm cannot judge as a hold', () => {
    const state = hit(8, 'Dank Room', 1);
    const { travel: moving } = travel(state, 'none', true, undefined, { settings: plain });
    moving.considerEscape(state);
    expect(moving.escapeUnanswered).toBe(true);
    moving.settleEscape(
      { type: 'spell-onset', text: 'You are entangled!', groups: { spells: 'web' } } as never,
      state.room
    );
    expect(moving.escapeUnanswered).toBe(false);
  });
});

/*
 * Todo 20261103-0140-01: Vaelor's walk stopped in the Silver River. A room that
 * hurts every tick is no place to stay because nothing is taking him anywhere.
 */
describe('running from a fight in a room that hurts', () => {
  const plain: AutomationConfig = { ...config, combat: { ...config.combat, mobRules: [] } };
  const river = (): CharacterState => {
    const state = beside();
    return {
      ...state,
      inCombat: true,
      vitals: { ...state.vitals, hp: 25, hpMax: 100 },
      room: { ...state.room, name: 'The Silver River', map: 1, number: 2605 },
      combat: { ...state.combat, attackers: ['thin dragonfish'] }
    };
  };

  it('runs though nothing is taking it anywhere', () => {
    const state = river();
    const { travel: stopped, sent } = travel(state, 'none', false, undefined, {
      settings: plain,
      hurts: (room) => (room === '1/2605' ? 'river damage' : null)
    });
    stopped.considerEscape(state);
    expect(sent).toEqual(['n']);
    expect(stopped.stayingReason(state)).toBeNull();
  });

  it('stays where the room does not hurt and nothing is taking it anywhere', () => {
    const state = river();
    const { travel: stopped, sent } = travel(state, 'none', false, undefined, { settings: plain });
    stopped.considerEscape(state);
    expect(sent).toEqual([]);
  });
});

/*
 * Soul afraid under the beholder, 2026-12-28: every attack and heal refused, and
 * nothing taking him anywhere. Afraid under blows runs at the run health (the user).
 */
describe('running from a fight while afraid', () => {
  const plain: AutomationConfig = { ...config, combat: { ...config.combat, mobRules: [] } };
  const afraid = (fear: 'yes' | 'no'): CharacterState => {
    const state = beside();
    return {
      ...state,
      inCombat: true,
      vitals: { ...state.vitals, hp: 25, hpMax: 100 },
      afflictions: { ...state.afflictions, afraid: fear },
      combat: { ...state.combat, attackers: ['beholder'] }
    };
  };

  it('runs though nothing is taking it anywhere', () => {
    const state = afraid('yes');
    const { travel: stopped, sent } = travel(state, 'none', false, undefined, { settings: plain });
    stopped.considerEscape(state);
    expect(sent).toEqual(['n']);
  });

  // The positive control: the same fight unafraid stays where the player left it.
  it('stays when not afraid and nothing is taking it anywhere', () => {
    const state = afraid('no');
    const { travel: stopped, sent } = travel(state, 'none', false, undefined, { settings: plain });
    stopped.considerEscape(state);
    expect(sent).toEqual([]);
  });
});

/* A follower leaves running away to the leader, even with a lap of its own running. */
describe('running away while following', () => {
  it('stays with the party and says so once', () => {
    const base = beside();
    const state: CharacterState = {
      ...base,
      inCombat: true,
      vitals: { ...base.vitals, hp: 5 },
      party: { ...base.party, following: 'Brackle' }
    };
    const { travel: follower, sent, notices, decisions } = travel(state, 'held');
    follower.considerEscape(state);
    follower.considerEscape(state);
    expect(sent).toEqual([]);
    expect(notices).toEqual([
      t('session.safety.escapeFollowing', {
        why: t('session.safety.whyHealth', { percent: '5%' }),
        leader: 'Brackle',
        then: t('session.safety.escapeStanding')
      })
    ]);
    expect(decisions.map((decision) => decision.acted)).toEqual([false]);
  });

  it('runs once nobody is being followed', () => {
    const base = beside();
    const state: CharacterState = { ...base, inCombat: true, vitals: { ...base.vitals, hp: 5 } };
    const { travel: alone, sent } = travel(state, 'held');
    alone.considerEscape(state);
    expect(sent).toEqual(['n']);
  });
});

/*
 * Todo 03: a character hung up hurt, the player turned automation off to log
 * back in, then sent it to a room to run there. The press turns it back on.
 */
describe('a route asked for with automation off', () => {
  const route: Route = { steps: [], cost: 0, blocked: false };
  const items = [{ id: 1, name: 'rope' }];

  it('turns automation on, says so, and walks', () => {
    const master = { on: false, writes: true };
    const { travel: moving, parts, notices, switched } = travel(beside(), 'none', false, master);
    vi.mocked(parts.itemErrand.collect).mockImplementation(() => {
      // Positive control: the walk is asked for after the switch is read back.
      expect(master.on).toBe(true);
      return null;
    });
    expect(moving.collectThenWalk(items, route)).toBeNull();
    expect(switched).toEqual([true]);
    expect(notices).toEqual([t('session.walk.automationOn')]);
  });

  it('puts the switch back when the walk is refused anyway', () => {
    const master = { on: false, writes: true };
    const { travel: moving, parts, notices, switched } = travel(beside(), 'none', false, master);
    vi.mocked(parts.itemErrand.collect).mockReturnValue('no way there');
    expect(moving.collectThenWalk(items, route)).toBe('no way there');
    expect(switched).toEqual([true, false]);
    expect(master.on).toBe(false);
    expect(notices).toEqual([]);
  });

  it('refuses out loud when the file will not take the write', () => {
    const master = { on: false, writes: false };
    const { travel: moving, parts, switched } = travel(beside(), 'none', false, master);
    expect(moving.collectThenWalk(items, route)).toBe(t('session.walk.automationNotOn'));
    expect(switched).toEqual([true]);
    expect(parts.itemErrand.collect).not.toHaveBeenCalled();
  });

  it('touches nothing when automation is already on', () => {
    const { travel: moving, parts, notices, switched } = travel(beside(), 'none', false);
    vi.mocked(parts.itemErrand.collect).mockReturnValue(null);
    expect(moving.collectThenWalk(items, route)).toBeNull();
    expect(switched).toEqual([]);
    expect(notices).toEqual([]);
  });

  it('acquires one item with automation switched on, owing no route', () => {
    const {
      travel: moving,
      parts,
      switched
    } = travel(beside(), 'none', false, {
      on: false,
      writes: true
    });
    expect(moving.acquireItem(items[0]!)).toBeNull();
    expect(switched).toEqual([true]);
    expect(parts.itemErrand.acquire).toHaveBeenCalledWith(items[0], expect.anything());
    expect(parts.itemErrand.collect).not.toHaveBeenCalled();
  });
});

/* A key the panel says to fetch is fetched where the navigation engine plans it. */
describe('collecting before a walk', () => {
  it("fetches a key the plan gets from the plan's source, and the rest as asked", () => {
    const { travel: moving, parts } = travel(beside(), 'none', true);
    const step = {
      kind: 'kill',
      item: { id: 1, name: 'rope' },
      monster: 'troll',
      room: '1/9',
      roomName: 'Cave',
      odds: { kind: 'win', survives: null }
    } as const;
    const route: Route = {
      steps: [
        {
          from: '1/1',
          to: '1/5',
          direction: 'n',
          command: 'n',
          name: 'Gate',
          requirement: null,
          dark: false
        }
      ],
      cost: 1,
      blocked: false
    };
    vi.mocked(parts.errands.planTo).mockReturnValue({
      kind: 'plan',
      steps: [{ kind: 'walk', route }, step],
      cost: 1
    });
    vi.mocked(parts.itemErrand.collect).mockReturnValue(null);
    const items = [
      { id: 1, name: 'rope' },
      { id: 2, name: 'torch' }
    ];
    expect(moving.collectThenWalk(items, route)).toBeNull();
    expect(parts.errands.planTo).toHaveBeenCalledWith('1/5', undefined);
    expect(vi.mocked(parts.itemErrand.collect).mock.calls[0]?.[0]).toEqual([
      { id: 1, name: 'rope', from: { step, moves: 1 } },
      { id: 2, name: 'torch' }
    ]);
    // A way around the vortex has its fetches planned around it too (issue 29).
    const portalsShut = { kind: 'vortex' as const };
    expect(moving.collectThenWalk(items, { ...route, portalsShut })).toBeNull();
    expect(parts.errands.planTo).toHaveBeenLastCalledWith('1/5', portalsShut);
  });

  /*
   * 2026-11-06: Rayzor pressed collect-then-walk for his own raft and led
   * Brakkle, who had none, into the Silver River. The members are asked
   * first, then the errand fetches the leader's own once they answer.
   */
  it('asks the party about a way spell before fetching, and fetches once it is settled', () => {
    const base = beside();
    const state: CharacterState = {
      ...base,
      party: { ...base.party, members: [partyMember('Brakkle', { health: 1 })] }
    };
    const { travel: moving, parts, notices } = travel(state, 'none', true);
    vi.mocked(parts.roomHazards.partyStoppersAlong).mockReturnValue([RIVER_DAMAGE]);
    vi.mocked(parts.remotes.stoppers.settle).mockReturnValue({
      asking: ['Brakkle'],
      answers: new Map(),
      unasked: []
    });
    const route: Route = {
      steps: [
        {
          from: '1/1813',
          to: '1/1815',
          direction: 'n',
          command: 'n',
          name: 'The Silver River',
          requirement: null,
          dark: false
        }
      ],
      cost: 1,
      blocked: false
    };
    const items = [{ id: 690, name: 'log raft' }];
    expect(moving.collectThenWalk(items, route)).toBeNull();
    expect(parts.roomHazards.partyStoppersAlong).toHaveBeenCalledWith(['1/1815'], []);
    expect(notices).toContain(
      t('automation.stoppers.asking', {
        who: 'Brakkle',
        spell: 'river damage',
        items: 'log raft'
      })
    );
    expect(parts.itemErrand.collect).not.toHaveBeenCalled();
    // Brakkle answers that he carries one: the leader's own is fetched.
    vi.mocked(parts.remotes.stoppers.settle).mockReturnValue({
      asking: [],
      answers: new Map([['Brakkle', { kind: 'has', item: 690 } as const]]),
      unasked: []
    });
    moving.beforeWalkTick(state);
    expect(parts.itemErrand.collect).toHaveBeenCalledTimes(1);
  });
});

/*
 * A lap plans a boss leg again once each trip ends. A member who goes short of
 * the desert's skin was asked at every one until the leg was given up (review,
 * 2026-12-27); a raft is still asked for each time.
 */
describe('the party on a leg to a stop with a clock', () => {
  it('asks about a want nobody is refused for on the first asking alone', () => {
    const base = beside();
    const state: CharacterState = {
      ...base,
      party: { ...base.party, members: [partyMember('Brakkle', { health: 1 })] }
    };
    const { travel: moving, parts } = travel(state, 'none', true);
    vi.mocked(parts.remotes.stoppers.settle).mockReturnValue({
      asking: [],
      answers: new Map([['Brakkle', { kind: 'has', item: 690 } as const]]),
      unasked: []
    });
    const HEAT = {
      spell: 683,
      name: 'desert spell',
      items: [{ id: 1180, name: 'sunstone wristband' }],
      optional: true as const
    };
    vi.mocked(parts.roomHazards.partyStoppersAlong).mockReturnValue([HEAT, RIVER_DAMAGE]);
    const asked = (afresh: boolean): string[] => {
      vi.mocked(parts.remotes.stoppers.settle).mockClear();
      const leg: Route = { steps: [], cost: 1, blocked: false };
      expect(moving['outfitForLeg'](leg, '1/5', afresh)).toEqual({ kind: 'go' });
      return vi.mocked(parts.remotes.stoppers.settle).mock.calls.map(([want]) => want.name);
    };
    expect(asked(true)).toEqual(['desert spell', 'river damage']);
    expect(asked(false)).toEqual(['river damage']);
  });
});

describe('fetching again what a try took', () => {
  const shovel = { id: 1415, name: 'shovel' } as const;
  const world = {
    byId: () => undefined,
    item: () => ({ ...shovel })
  } as unknown as TravelParts['world'];
  /** One step into 1/9: `d` behind a door, or `dig grave` wanting the shovel. */
  const way = (dig: boolean): Route => ({
    steps: [
      {
        from: '1/1',
        to: '1/9',
        direction: dig ? 'portal' : 'd',
        command: dig ? 'dig grave' : 'd',
        name: 'Musty Grottos, Portal',
        requirement: dig
          ? {
              kind: 'text',
              raw: 'dig grave',
              gates: [{ kind: 'carry', item: 1415, name: 'shovel' }]
            }
          : null,
        dark: false
      }
    ],
    cost: 1,
    blocked: false
  });

  // Mutant: the plan from here never read, so the shovel is hunted for a way that no longer wants it.
  it('walks on where the way from here no longer wants it, and fetches it where it does', () => {
    const { travel: moving, parts } = travel(beside(), 'none', true, undefined, { world });
    vi.mocked(parts.itemErrand.collect).mockReturnValue(null);
    vi.mocked(parts.errands.planFromHere).mockReturnValue(way(false));
    expect(moving.fetchAgain([1415], '1/9', 'walk')).toBe(false);
    expect(parts.itemErrand.collect).not.toHaveBeenCalled();
    // Positive control: the way from here is still the dig, so the shovel is fetched.
    vi.mocked(parts.errands.planFromHere).mockReturnValue(way(true));
    expect(moving.fetchAgain([1415], '1/9', 'walk')).toBe(true);
    expect(vi.mocked(parts.itemErrand.collect).mock.calls[0]?.[0]).toEqual([shovel]);
  });
});

/*
 * Run it (todo 06): auto-combat off for the way there, and back on when the
 * run arrives (the user, 2026-10-03). Nothing else writes the switch.
 */
describe('a route run with auto-combat off', () => {
  const ROUTE = {
    steps: [{ from: '1/1', to: '1/2' }],
    cost: 1,
    blocked: false
  } as unknown as Route;
  function running(combatOn: boolean) {
    const made = travel(beside(), 'stepping', false, { on: true, writes: true }, { combatOn });
    // As the walker does: every accepted start says so through `destination`.
    made.parts.walker.start = vi.fn(() => {
      made.travel.walkStarted();
      return null;
    });
    made.parts.supplies.considerBeforeWalk = () => null;
    return made;
  }

  it('turns it off at the start and back on at the arrival', () => {
    const { travel: moving, combat, notices, parts } = running(true);
    expect(moving.walkRoute(ROUTE, true)).toBeNull();
    expect(combat.flips).toEqual([false]);
    // One line, said here once the switch answered; the walker started quiet.
    expect(notices).toContain(runStarted(ROUTE, true));
    // And its steps are timed to the rounds (todo 00).
    expect(parts.walker.start).toHaveBeenCalledWith(ROUTE, expect.anything(), {
      offRounds: true,
      startSaid: false
    });
    moving.walkEnded(true);
    expect(combat.flips).toEqual([false, true]);
    expect(notices).toContain(t('automation.combat.onAfterRun'));
  });

  /* A walk nobody asked for, not the walk home, replaces the run without ending it. */
  it('leaves it off when another walk replaced the run and arrives', () => {
    const { travel: moving, combat } = running(true);
    moving.walkRoute(ROUTE, true);
    expect(combat.flips).toEqual([false]);
    moving.walkStarted();
    moving.walkEnded(true);
    expect(combat.flips).toEqual([false]);
  });

  /* Todo 145, the user's answer of 2026-10-15: the walk home gives back the run it replaced. */
  describe('when the walk home after an escape replaced the run', () => {
    const haven: AutomationConfig = {
      ...config,
      safety: {
        ...config.safety,
        retreat: { ...config.safety.retreat, strategy: 'safe-haven', safeHavenRoom: 'Hall 1/1' }
      }
    };

    function walkingHome() {
      const state = beside();
      const made = travel(state, 'held', true, { on: true, writes: true }, { settings: haven });
      made.parts.walker.start = vi.fn(() => {
        made.travel.walkStarted();
        return null;
      });
      made.parts.supplies.considerBeforeWalk = () => null;
      vi.mocked(made.parts.errands.findStop).mockReturnValue({ map: 1, room: 1 } as never);
      vi.mocked(made.parts.errands.routeBetween).mockReturnValue(ROUTE);
      made.travel.walkRoute(ROUTE, true);
      made.travel.considerEscape(state);
      made.travel.walkHomeIfDue({ ...state, room: { ...state.room, map: 2, number: 5 } });
      // Positive control: the run turned it off and the walk home is under way.
      expect(made.combat.flips).toEqual([false]);
      expect(made.parts.walker.start).toHaveBeenLastCalledWith(
        ROUTE,
        expect.anything(),
        expect.objectContaining({ asked: false })
      );
      expect(made.travel.walkIsAsked).toBe(false);
      return made;
    }

    it('turns it back on when the walk home arrives', () => {
      const { travel: moving, combat, notices } = walkingHome();
      moving.walkEnded(true);
      expect(combat.flips).toEqual([false, true]);
      expect(notices).toContain(t('automation.combat.onAfterRun'));
    });

    it('turns it back on when the walk home stops short out of a fight', () => {
      const { travel: moving, combat, notices } = walkingHome();
      moving.walkEnded(false);
      expect(moving.retreatArmed).toBe(false);
      expect(combat.flips).toEqual([false, true]);
      expect(notices).toContain(t('automation.combat.onAfterRunEnded'));
    });

    it('turns it back on when the player stops the walk home', () => {
      const { travel: moving, combat, parts, notices } = walkingHome();
      // As the walker does: the stop says the walk ended.
      parts.walker.stop = vi.fn(() => moving.walkEnded(false));
      moving.stopMoving();
      expect(parts.walker.stop).toHaveBeenCalled();
      expect(combat.flips).toEqual([false, true]);
      expect(notices).toContain(t('automation.combat.onAfterRunEnded'));
    });

    it('turns it back on when a death ends the walk home', () => {
      const { travel: moving, combat } = walkingHome();
      moving.stopGoingAnywhere();
      expect(combat.flips).toEqual([false, true]);
    });

    it('leaves it off while a fight cut the walk home short and arms it again', () => {
      const { travel: moving, combat, parts } = walkingHome();
      Object.assign(parts.tracker, { current: { ...parts.tracker.current, inCombat: true } });
      moving.walkEnded(false);
      expect(moving.retreatArmed).toBe(true);
      expect(combat.flips).toEqual([false]);
    });
  });

  /* A room the way must empty is fought on any odds while the asked walk runs (2026-10-03). */
  it('fights the rooms the asked route must empty, and lets them go when it ends', () => {
    const { travel: moving, parts } = running(false);
    const clearing: Route = {
      ...ROUTE,
      fights: [
        { monsters: ['hydra'], roomName: 'Pit', item: null, odds: { kind: 'lose', survives: 0.2 } },
        { monsters: ['troll'], roomName: 'Cave', item: 'iron key', odds: { kind: 'unread' } }
      ]
    };
    expect(moving.walkRoute(clearing)).toBeNull();
    expect(parts.combat.alsoFight).toHaveBeenCalledWith('hydra');
    expect(parts.combat.alsoFight).not.toHaveBeenCalledWith('troll');
    moving.walkEnded(true);
    expect(parts.combat.stopFighting).toHaveBeenCalledWith('hydra');
  });

  /* Todo 145: a run stopped on a spent token left Festus unable to hit back. */
  it('turns it back on when the run stops short', () => {
    const { travel: moving, combat, notices } = running(true);
    moving.walkRoute(ROUTE, true);
    expect(combat.flips).toEqual([false]);
    moving.walkEnded(false);
    expect(combat.flips).toEqual([false, true]);
    expect(notices).toContain(t('automation.combat.onAfterRunEnded'));
  });

  it('leaves it off when a run that never turned it off stops short', () => {
    const { travel: moving, combat, notices } = running(false);
    // Positive control: the run started, and found it already off.
    expect(moving.walkRoute(ROUTE, true)).toBeNull();
    expect(moving.walkIsAsked).toBe(true);
    expect(notices).toContain(runStarted(ROUTE, false));
    expect(notices).not.toContain(runStarted(ROUTE, true));
    moving.walkEnded(false);
    expect(combat.flips).toEqual([]);
  });

  /* Any asked route arrives with it on, walked as well as run (the user, 2026-10-08). */
  it('turns it on when a route walked rather than run arrives', () => {
    const { travel: moving, combat, notices } = running(false);
    expect(moving.walkRoute(ROUTE)).toBeNull();
    expect(moving.walkIsAsked).toBe(true);
    moving.walkEnded(true);
    expect(combat.flips).toEqual([true]);
    expect(notices).toContain(t('automation.combat.onAfterRun'));
  });

  it('leaves it off when a walked route stops short', () => {
    const { travel: moving, combat } = running(false);
    // Positive control: the walk started and is the player's.
    expect(moving.walkRoute(ROUTE)).toBeNull();
    expect(moving.walkIsAsked).toBe(true);
    moving.walkEnded(false);
    expect(combat.flips).toEqual([]);
  });

  it('leaves it off when an errand leg arrives', () => {
    const { travel: moving, combat } = running(false);
    moving.walkStarted();
    expect(moving.walkIsAsked).toBe(false);
    moving.walkEnded(true);
    expect(combat.flips).toEqual([]);
  });

  /* 2026-10-08: a run ended short on one launch and the next fought nothing for eight hours. */
  it('owes it back only while the run that turned it off is under way', () => {
    const { travel: moving, combat } = running(true);
    expect(moving.combatOffForRunNow).toBe(false);
    moving.walkRoute(ROUTE, true);
    expect(moving.combatOffForRunNow).toBe(true);
    // Stopped short, it is given back now, so nothing is owed at a relaunch.
    moving.walkEnded(false);
    expect(combat.switches.on('combat')).toBe(true);
    expect(moving.combatOffForRunNow).toBe(false);
  });

  it('owes nothing once the switch is on, whoever turned it on', () => {
    const { travel: moving, combat } = running(true);
    moving.walkRoute(ROUTE, true);
    expect(moving.combatOffForRunNow).toBe(true);
    // The player turns it on from the toolbar, past `Travel`.
    combat.switches.set('combat', true);
    expect(moving.combatOffForRunNow).toBe(false);
  });

  it('gives it back at the next launch, and says why', () => {
    const { travel: moving, combat, notices } = running(false);
    moving.combatBackAfterLaunch();
    expect(combat.flips).toEqual([true]);
    expect(notices).toContain(t('automation.combat.onAfterLaunch'));
    expect(moving.combatOffForRunNow).toBe(false);
  });

  it('turns it on at the lap and says so', () => {
    const { travel: moving, combat, notices } = running(false);
    moving.combatOnForLap();
    expect(combat.flips).toEqual([true]);
    expect(notices).toContain(t('automation.combat.onForLap'));
  });
});

/*
 * Ray, 2026-12-29: a raft the loop does without is dropped before it starts,
 * so the start waits on the server's answer. Nothing else may be lost to it.
 */
describe('a loop whose start waits for a raft to be dropped', () => {
  const LOOP = { name: 'crypt', stops: [{ room: 'Crypt 1/3' }] };
  const RIVER = { id: 753, name: 'silver river', hazard: { damage: 15, avoidedBy: [690] } };
  const world = {
    item: (id: number) => (id === 690 ? { name: 'log raft', abilities: [[27, -125]] } : undefined),
    byId: () => undefined,
    spellById: () => RIVER,
    everyRoom: () => [{ spell: RIVER.id }],
    // The shop is the room stood in, so the way back is no steps at all.
    itemSources: () => [{ kind: 'buy', room: '1/3' }]
  } as unknown as NonNullable<TravelParts['world']>;

  const ROUTE = {
    steps: [{ from: '1/3', to: '1/2' }],
    cost: 1,
    blocked: false
  } as unknown as Route;

  async function held(over: { following?: string; lapRunning?: boolean } = {}) {
    const base = beside();
    const state: CharacterState = {
      ...base,
      room: { ...base.room, map: 1, number: 3, occupants: [] },
      party: { ...base.party, following: over.following ?? null },
      inventory: {
        ...base.inventory,
        listedAt: 1,
        rows: [690],
        items: [{ name: 'log raft', equipped: false }] as CharacterState['inventory']['items']
      }
    };
    const settings = {
      ...config,
      drop: { ...config.drop, raftBeforeLoop: true }
    };
    const movement = { now: NOT_MOVING };
    const rig = travel(state, 'none', false, undefined, {
      settings,
      world,
      movement: () => movement.now
    });
    Object.assign(rig.parts.errands, { stopRoom: () => '1/3', legsThrough: () => [] });
    if (over.lapRunning === true) {
      Object.assign(rig.parts.loops, { progress: { ...NO_LOOP, status: 'running' } });
    }
    const cancel = vi.spyOn(rig.travel.retry, 'cancel');
    const answer = rig.travel.startAskedLoop(LOOP);
    if (over.following === undefined) {
      await vi.waitFor(() => expect(rig.sent).toEqual(['drop log raft']));
    }
    /** The server's answer: the raft has left the pack. */
    const dropped = async (): Promise<void> => {
      const without = { ...state, inventory: { ...state.inventory, rows: [], items: [] } };
      Object.assign(rig.parts.tracker, { current: without });
      rig.travel.beforeWalkTick(without);
      await new Promise((done) => setTimeout(done, 0));
    };
    return { ...rig, answer, cancel, dropped, movement };
  }

  it('starts once the raft has gone, and keeps Stop until then', async () => {
    const h = await held();
    expect(h.answer).toEqual({ started: true });
    expect(h.travel.picksUp).toBe(true);
    expect(h.parts.loops.start).not.toHaveBeenCalled();
    await h.dropped();
    expect(h.parts.loops.start).toHaveBeenCalledTimes(1);
    expect(h.travel.picksUp).toBe(false);
  });

  it('stops the lap already running, which would walk on meanwhile', async () => {
    const h = await held({ lapRunning: true });
    expect(h.parts.loops.stop).toHaveBeenCalledWith(t('session.loop.stoppedForLoop'));
  });

  it('ends an older lap’s next try, and gives way to a lap played again', async () => {
    const h = await held();
    expect(h.cancel).toHaveBeenCalledWith(t('session.loop.stoppedForLoop'));
    Object.assign(h.parts.loops, {
      progress: { ...NO_LOOP, status: 'stopped', name: 'sewer' },
      resume: () => null
    });
    h.movement.now = { ...NOT_MOVING, kind: 'loop', resumable: true };
    expect(h.travel.startMoving(null, null)).toEqual({ started: true });
    await h.dropped();
    expect(h.parts.loops.start).not.toHaveBeenCalled();
  });

  it('leaves the character with whatever set off meanwhile', async () => {
    const h = await held();
    h.movement.now = { kind: 'route', moving: true, resumable: false, onTrack: true };
    await h.dropped();
    expect(h.parts.loops.start).not.toHaveBeenCalled();
    expect(h.notices).toContain(t('automation.drop.raftLoopPassed', { loopName: 'crypt' }));
  });

  it('is not started after a Stop, a route or a death, and says why', async () => {
    for (const end of [
      (moving: Travel) => moving.stopMoving(),
      (moving: Travel) => void moving.walkRoute(ROUTE, false),
      (moving: Travel) => moving.stopGoingAnywhere()
    ]) {
      const h = await held();
      // The control: the start was waiting.
      expect(h.travel.picksUp).toBe(true);
      end(h.travel);
      await h.dropped();
      expect(h.parts.loops.start).not.toHaveBeenCalled();
      expect(h.notices.some((line) => line.startsWith('crypt was not started'))).toBe(true);
    }
  });

  it('drops nothing for a follower, whose leader’s way may want it', async () => {
    const h = await held({ following: 'Rayzor' });
    expect(h.parts.loops.start).toHaveBeenCalledTimes(1);
    expect(h.sent).toEqual([]);
    expect(h.notices).toContain(t('automation.drop.raftNotFree', { item: 'log raft' }));
  });
});

/*
 * Soul, 2026-12-28 01:26: starting a 16-stop boss loop planned every leg on the
 * thread that reads eleven characters' sockets and held them 5.0 s. A leg that
 * takes long goes to the route worker and the start waits for it.
 */
describe('a loop whose way round takes long to plan', () => {
  const LOOP = { name: 'crypt', stops: [{ room: 'Crypt 1/5' }, { room: 'Vault 1/7' }] };
  const way = (from: string, to: string): Route =>
    ({ steps: [{ from, to }], cost: 1, blocked: false }) as unknown as Route;

  function slow() {
    const base = beside();
    const state: CharacterState = { ...base, room: { ...base.room, map: 1, number: 3 } };
    const answers: Array<(planned: RouteReadPlanned) => void> = [];
    const plan = vi.fn(
      () => new Promise<RouteReadPlanned>((resolve) => void answers.push(resolve))
    );
    const movement = { now: NOT_MOVING };
    const rig = travel(state, 'none', false, undefined, {
      legWorker: { plan, record: vi.fn() },
      movement: () => movement.now
    });
    Object.assign(rig.parts.errands, {
      findStop: (stop: { name: string }) => ({ map: 1, room: stop.name === 'Crypt' ? 5 : 7 }),
      // The way out to the first stop takes long; the leg between the stops is quick.
      lapLegWithin: (from: string, to: string) =>
        from === '1/3' ? { ask: { from, to } as RouteReadAsk, key: 'as it stands' } : way(from, to)
    });
    const answer = rig.travel.startAskedLoop(LOOP);
    /** The route worker's answer for the leg it was handed. */
    const planned = async (): Promise<void> => {
      answers.shift()!({ answer: { route: way('1/3', '1/5'), owed: [] }, on: 'worker' });
      await vi.waitFor(() => expect(rig.travel.picksUp).toBe(false));
    };
    return { ...rig, answer, plan, planned, movement };
  }

  it('is handed to the route worker, and the loop starts once it is planned', async () => {
    const h = slow();
    expect(h.answer).toEqual({ started: true });
    expect(h.plan).toHaveBeenCalledTimes(1);
    expect(h.notices).toContain(t('session.loop.planning', { loopName: 'crypt' }));
    // Stop is kept meanwhile, and nothing walks.
    expect(h.travel.picksUp).toBe(true);
    expect(h.parts.loops.start).not.toHaveBeenCalled();
    await h.planned();
    expect(h.parts.loops.start).toHaveBeenCalledTimes(1);
  });

  it('is not started after a Stop, a route or a death, and says why', async () => {
    for (const end of [
      (moving: Travel) => moving.stopMoving(),
      (moving: Travel) => void moving.walkRoute(way('1/3', '1/2'), false),
      (moving: Travel) => moving.stopGoingAnywhere()
    ]) {
      const h = slow();
      // The control: the leg was out, and the start was waiting on it.
      expect(h.plan).toHaveBeenCalledTimes(1);
      expect(h.travel.picksUp).toBe(true);
      end(h.travel);
      await h.planned();
      await new Promise((done) => setTimeout(done, 0));
      expect(h.parts.loops.start).not.toHaveBeenCalled();
      expect(h.notices.some((line) => line.includes('so it was not started'))).toBe(true);
    }
  });

  it('leaves the character with whatever set off meanwhile', async () => {
    const h = slow();
    h.movement.now = { kind: 'route', moving: true, resumable: false, onTrack: true };
    await h.planned();
    expect(h.parts.loops.start).not.toHaveBeenCalled();
    expect(h.notices).toContain(t('session.loop.planPassed', { loopName: 'crypt' }));
  });

  it('is given up, said, where the route worker never answers', () => {
    vi.useFakeTimers();
    try {
      const h = slow();
      expect(h.travel.picksUp).toBe(true);
      vi.advanceTimersByTime(tuning().world.lapPlanWaitMs);
      expect(h.travel.picksUp).toBe(false);
      expect(h.parts.loops.start).not.toHaveBeenCalled();
      expect(h.notices).toContain(
        t('session.loop.planOverdue', {
          loopName: 'crypt',
          seconds: tuning().world.lapPlanWaitMs / 1000
        })
      );
    } finally {
      vi.useRealTimers();
    }
  });
});

/* Todo 11: a light the dark rooms want is bought before the lap; a route buys none (2026-11-13). */
describe('a light bought before the dark', () => {
  it('asks for a lap once it has started, and not for one refused', () => {
    const state = beside();
    const { travel: looping, parts } = travel(state, 'none', false);
    const loop = { name: 'crypt', stops: [{ room: 'Crypt 1/3' }] };
    // As `LoopRunner.start` refuses an in-game character: its first leg failed (`fail`).
    parts.loops.start = () => t('automation.loops.reasonStopMissing');
    looping.startLoop(loop);
    expect(parts.light.beforeLap).not.toHaveBeenCalled();
    parts.loops.start = () => null;
    expect(looping.startLoop(loop)).toEqual({ started: true });
    expect(parts.light.beforeLap).toHaveBeenCalledWith(loop, state);
  });
});

/* 2026-12-31: Loop pressed twice, the second time on the way to the shop. */
it('lets a loop started over a shopping trip go shopping again', () => {
  const { travel: looping, parts } = travel(beside(), 'none', false);
  const supplies = parts.supplies as { current: unknown };
  let trips = 0;
  const runner: LoopRunner = new LoopRunner(loopPlanner().planner, {
    shopsFirst: () => {
      trips += 1;
      supplies.current = { item: 'brass lamp' };
      runner.noteErrand();
      return true;
    }
  });
  parts.supplies.replaced = () => void (supplies.current = null);
  Object.defineProperty(parts.loops, 'progress', { get: () => runner.progress });
  Object.assign(parts.loops, {
    start: runner.start.bind(runner),
    stop: runner.stop.bind(runner)
  });
  const loop = { name: 'crypt', stops: [{ room: 'Crypt 1/3' }] };
  looping.startLoop(loop);
  expect(trips).toBe(1);
  looping.startLoop(loop);
  expect(trips).toBe(2);
});

/*
 * Todo 15: a stop during the trip to the shop before a route. The trip ends on
 * the walk's ending and lets go synchronously, which walked the character on
 * to the route's destination: the stop started a walk.
 */
describe('a stop on the way to the shop before a route', () => {
  const route = {
    steps: [{ from: '1/1', to: '1/2', command: 'n', name: 'Town Gates' }],
    blocked: false
  } as unknown as Route;

  it('stays put, and says the route it was owed is not walked on to', () => {
    const { travel: going, parts, notices } = travel(beside(), 'stepping');
    vi.mocked(parts.supplies.considerBeforeWalk).mockReturnValue({
      item: { name: 'torch' },
      shopName: 'General Store'
    } as unknown as ReturnType<typeof parts.supplies.considerBeforeWalk>);
    expect(going.walkRoute(route)).toBeNull();
    // The trip's own ending, as `Supplies.finish` releases it.
    vi.mocked(parts.walker.stop).mockImplementation(() => going.walkOnAfterErrand());

    going.stopMoving('Brackle');

    expect(parts.errands.planFromHere).not.toHaveBeenCalled();
    expect(parts.walker.start).not.toHaveBeenCalled();
    expect(notices).toContain(
      t('session.walk.notResumed', { destination: 'Town Gates', reason: personStop('Brackle') })
    );
  });
});

/*
 * Issue 27, Entreri on Silvermere, 2026-12-23 03:09 UTC: the supply errand
 * buying Cadderly's raft let go after the last `buy`, the route walked on,
 * and `give log raft to Cadderly` reached the next room before Cadderly did,
 * where the server read it as a say.
 */
describe('a route held while the party is handed rafts', () => {
  const route: Route = {
    steps: [
      {
        from: '1/1813',
        to: '1/1814',
        direction: 'n',
        command: 'n',
        name: 'Pier, Boat Launch',
        requirement: null,
        dark: false
      }
    ],
    cost: 1,
    blocked: false
  };
  /** Entreri at the pier leading Cadderly, who stands beside him, carrying `rafts`. */
  const atPier = (rafts: number): CharacterState => {
    const base = beside();
    return {
      ...base,
      room: {
        ...base.room,
        map: 1,
        number: 1813,
        occupants: [
          classifyOccupant('Cadderly', { players: new Set(['cadderly']), mob: () => undefined })
        ]
      },
      inventory: {
        ...base.inventory,
        listedAt: 1,
        items: Array.from({ length: rafts }, () => wireItem('log raft')),
        wealth: 100_000
      },
      party: { ...base.party, members: [partyMember('Cadderly', { health: 1 })] }
    };
  };
  const cadderly = (answer: StopperAnswer) => ({
    asking: [],
    answers: new Map([['Cadderly', answer]]),
    unasked: []
  });
  /** The route over the river asked for, Cadderly having said no: the outfit holds it, buying. */
  const heldForCadderly = () => {
    const made = travel(atPier(0), 'none');
    const { parts } = made;
    vi.mocked(parts.roomHazards.partyStoppersAlong).mockReturnValue([RIVER_DAMAGE]);
    vi.mocked(parts.remotes.stoppers.settle).mockReturnValue(
      cadderly({ kind: 'lacks', wards: false })
    );
    vi.mocked(parts.roomHazards.counterFor).mockReturnValue({
      room: '1/1813',
      at: { map: 1, room: 1813 },
      shop: 'Boat Launch',
      item: { id: 690, name: 'log raft' }
    });
    vi.mocked(parts.errands.priceAt).mockReturnValue(1500);
    vi.mocked(parts.errands.planFromHere).mockReturnValue(route);
    expect(made.travel.walkRoute(route)).toBeNull();
    expect(parts.supplies.fetch).toHaveBeenCalledTimes(1);
    expect(parts.walker.start).not.toHaveBeenCalled();
    return made;
  };

  it('walks on once the raft is handed over, after the errand buying it lets go', () => {
    const { travel: going, parts, sent } = heldForCadderly();
    const tracker = parts.tracker as { current: CharacterState };
    // The errand bought the raft and lets go, as `Supplies.finish` releases it.
    tracker.current = atPier(1);
    going.walkOnAfterErrand();
    expect(parts.walker.start).not.toHaveBeenCalled();

    going.beforeWalkTick(tracker.current);
    expect(sent).toEqual(['give log raft to Cadderly']);
    expect(parts.walker.start).not.toHaveBeenCalled();

    going.beforeWalkBlock({
      type: 'user-gives',
      groups: { item: 'log raft', target: 'Cadderly' }
    } as unknown as Block);
    vi.mocked(parts.remotes.stoppers.settle).mockReturnValue(cadderly({ kind: 'has', item: 690 }));
    tracker.current = atPier(0);
    going.beforeWalkTick(tracker.current);
    expect(parts.walker.start).toHaveBeenCalledTimes(1);
  });

  it('owes the route no longer once the hand-over is refused', () => {
    const { travel: going, parts } = heldForCadderly();
    // The errand let go with nothing bought: the outfit refuses the walk.
    going.walkOnAfterErrand();
    going.beforeWalkTick(atPier(0));
    expect(going.owesRoute).toBe(false);
    going.walkOnAfterErrand();
    expect(parts.walker.start).not.toHaveBeenCalled();
  });

  it('gives the buying up for a route asked for meanwhile, and walks that one', () => {
    const { travel: going, parts, notices } = heldForCadderly();
    vi.mocked(parts.roomHazards.partyStoppersAlong).mockReturnValue([]);
    // As `Walker.start`: walking once started.
    vi.mocked(parts.walker.start).mockImplementation(() => {
      (parts.walker as { walking: boolean }).walking = true;
      return null;
    });
    expect(going.walkRoute(route)).toBeNull();
    expect(notices).toContain(
      t('automation.stoppers.abandoned', { reason: t('session.loop.stoppedForRoute') })
    );
    expect(parts.walker.start).toHaveBeenCalledTimes(1);
  });
});

/*
 * Todo 28: only a walk the player named a room for is a recent destination.
 * `startingAskedWalk` is read inside `Walker.start`, where `destination` fires.
 */
describe('which walks are recent destinations', () => {
  const ROUTE = {
    steps: [{ from: '1/1', to: '1/2' }],
    cost: 1,
    blocked: false
  } as unknown as Route;

  function watching() {
    const made = travel(
      beside(),
      'stepping',
      false,
      { on: true, writes: true },
      { settings: config }
    );
    const asked: boolean[] = [];
    made.parts.walker.start = vi.fn(() => {
      asked.push(made.travel.startingAskedWalk);
      made.travel.walkStarted();
      return null;
    });
    made.parts.supplies.considerBeforeWalk = () => null;
    return { ...made, asked };
  }

  it('counts the route the player asked for', () => {
    const { travel: moving, asked } = watching();
    expect(moving.walkRoute(ROUTE)).toBeNull();
    expect(asked).toEqual([true]);
    expect(moving.startingAskedWalk).toBe(false);
  });

  it("leaves out an errand's leg", () => {
    const { travel: moving, parts, asked } = watching();
    vi.mocked(parts.errands.planFromHere).mockReturnValue(ROUTE);
    expect(moving.walkLegTo('1/2')).toBeNull();
    // Positive control: the leg did start.
    expect(parts.walker.start).toHaveBeenCalledTimes(1);
    expect(asked).toEqual([false]);
  });
});

/*
 * Auto-Rest turned off (todo 148) is put back on at the start of a walk or a
 * loop, on arriving and on connecting (the user, 2026-10-15), as auto-combat is.
 */
describe('auto-rest put back on', () => {
  const ROUTE = {
    steps: [{ from: '1/1', to: '1/2' }],
    cost: 1,
    blocked: false
  } as unknown as Route;
  const restOff = { ...config, health: { ...config.health, autoRest: false } };

  function made(settings: AutomationConfig, writes = true) {
    const it = travel(beside(), 'stepping', false, { on: true, writes }, { settings });
    it.parts.walker.start = vi.fn(() => {
      it.travel.walkStarted();
      return null;
    });
    it.parts.supplies.considerBeforeWalk = () => null;
    return it;
  }

  it('turns it on before a walk the player asked for, and says so', () => {
    const { travel: moving, rest, notices, parts } = made(restOff);
    parts.walker.start = vi.fn(() => {
      // The first room is judged with it on.
      expect(rest.on).toBe(true);
      moving.walkStarted();
      return null;
    });
    expect(moving.walkForPlayer(ROUTE)).toBeNull();
    expect(rest.flips).toEqual([true]);
    expect(notices).toContain(t('automation.autoRest.onForWalk'));
  });

  it('leaves it off when the walk is refused anyway', () => {
    const { travel: moving, rest, notices, parts } = made(restOff);
    parts.walker.start = vi.fn(() => 'no way');
    expect(moving.walkForPlayer(ROUTE)).toBe('no way');
    expect(rest.flips).toEqual([true, false]);
    expect(rest.on).toBe(false);
    expect(notices).not.toContain(t('automation.autoRest.onForWalk'));
  });

  it('writes nothing where it is already on', () => {
    const { travel: moving, rest, parts } = made(config);
    parts.loops.start = () => null;
    expect(moving.walkForPlayer(ROUTE)).toBeNull();
    moving.walkEnded(true);
    moving.reset();
    expect(moving.startLoop({ name: 'crypt', stops: [{ room: 'Crypt 1/3' }] })).toEqual({
      started: true
    });
    expect(rest.flips).toEqual([]);
  });

  it('turns it on at the start of a loop', () => {
    const { travel: looping, rest, notices, parts } = made(restOff);
    parts.loops.start = () => null;
    expect(looping.startLoop({ name: 'crypt', stops: [{ room: 'Crypt 1/3' }] })).toEqual({
      started: true
    });
    expect(rest.on).toBe(true);
    expect(notices).toContain(t('automation.autoRest.onForLoop'));
  });

  it('turns it on when the asked walk arrives, turned off on the way', () => {
    const { travel: moving, rest, notices } = made(config);
    expect(moving.walkForPlayer(ROUTE)).toBeNull();
    // The player turns it off from the toolbar mid-walk.
    rest.on = false;
    moving.walkEnded(true);
    expect(rest.flips).toEqual([true]);
    expect(notices).toContain(t('automation.autoRest.onArrived'));
  });

  it('leaves it off when the walk stops short', () => {
    const { travel: moving, rest } = made(config);
    expect(moving.walkForPlayer(ROUTE)).toBeNull();
    rest.on = false;
    moving.walkEnded(false);
    expect(rest.flips).toEqual([]);
  });

  it('turns it on at a connection', () => {
    const { travel: moving, rest, notices } = made(restOff);
    moving.reset();
    expect(rest.on).toBe(true);
    expect(notices).toContain(t('automation.autoRest.onConnected'));
  });

  it('says so when the file will not take it', () => {
    const { travel: moving, notices } = made(restOff, false);
    moving.reset();
    expect(notices).toContain(t('automation.autoRest.onConnectedRefused'));
  });
});

/*
 * Todo 02: a player's walk round a door whose key a shop sells buys the key
 * on the way, through the item errand, where `movement.buyKeys` allows it.
 */
describe('a walk that buys its key on the way', () => {
  const ROUND = {
    steps: [
      { from: '1/1', to: '1/2' },
      { from: '1/2', to: '1/3' },
      { from: '1/3', to: '1/9' }
    ],
    cost: 30,
    blocked: false,
    keysAhead: true
  } as unknown as Route;
  const THROUGH = {
    steps: [{ from: '1/1', to: '1/9' }],
    cost: 2,
    blocked: false
  } as unknown as Route;
  const pass = { id: 942, name: 'mine pass' };
  const buy = { kind: 'buy' as const, item: pass, room: '1/1' };

  function walking(settings: AutomationConfig) {
    const state = beside();
    const listed = { ...state, inventory: { ...state.inventory, listedAt: 1, rows: [] } };
    const made = travel(listed, 'none', false, { on: true, writes: true }, { settings });
    made.parts.supplies.considerBeforeWalk = () => null;
    made.parts.walker.start = vi.fn(() => null);
    vi.mocked(made.parts.errands.boughtTo).mockReturnValue({
      way: THROUGH,
      plan: { kind: 'plan', steps: [buy, { kind: 'walk', route: THROUGH }], cost: 2 }
    });
    vi.mocked(made.parts.errands.priceAt).mockReturnValue(100);
    vi.mocked(made.parts.itemErrand.collect).mockReturnValue(null);
    return made;
  }

  it('collects the key and walks the way through', () => {
    const { travel: moving, parts } = walking(config);
    expect(moving.walkRoute(ROUND)).toBeNull();
    expect(parts.errands.boughtTo).toHaveBeenCalledWith(ROUND);
    expect(vi.mocked(parts.itemErrand.collect).mock.calls[0]?.[0]).toEqual([
      { ...pass, from: { step: buy, moves: 0 } }
    ]);
    expect(vi.mocked(parts.itemErrand.collect).mock.calls[0]?.[1]).toBe(THROUGH);
    expect(parts.walker.start).not.toHaveBeenCalled();
  });

  it('walks the way round with the setting off', () => {
    const off: AutomationConfig = {
      ...config,
      movement: { ...config.movement, buyKeys: false }
    };
    const { travel: moving, parts } = walking(off);
    moving.walkRoute(ROUND);
    expect(parts.itemErrand.collect).not.toHaveBeenCalled();
    expect(parts.walker.start).toHaveBeenCalledWith(ROUND, expect.anything(), {
      offRounds: false,
      startSaid: true
    });
  });
});

/*
 * The user, 2026-12-10: Festus bought his own climbing harness for an exit
 * that then dropped Brackle and Squirrelsp, who had none. The party is asked
 * before anything is bought, and one is got for a member without; where none
 * can be got the choice is the player's.
 */
describe('a walk through an exit that asks its item of everyone', () => {
  const ROUND = {
    steps: [
      { from: '1/1', to: '1/2', direction: 'n', name: 'Path', requirement: null },
      { from: '1/2', to: '1/9', direction: 'e', name: 'Ledge', requirement: null }
    ],
    cost: 30,
    blocked: false,
    keysAhead: true
  } as unknown as Route;
  const harnessed = { kind: 'item', raw: 'Item: 77', keyId: 77 };
  const THROUGH = {
    steps: [{ from: '1/1', to: '1/9', direction: 'd', name: 'Ledge', requirement: harnessed }],
    cost: 2,
    blocked: false
  } as unknown as Route;
  const harness = { id: 77, name: 'climbing harness' };
  const buy = { kind: 'buy' as const, item: harness, room: '1/1' };
  const words = { who: 'Brackle', item: 'climbing harness', into: 'Ledge' };

  /** Festus leading Brackle, the pack listed, the harness sold on the way; Brackle answers `answer`. */
  function leading(answer: 'has' | 'lacks', settings: AutomationConfig = config) {
    const state = beside();
    const led: CharacterState = {
      ...state,
      inventory: { ...state.inventory, listedAt: 1, rows: [] },
      party: {
        ...state.party,
        following: null,
        members: [partyMember('Vaelor', { health: 1 }), partyMember('Brackle', { health: 1 })]
      }
    };
    const world = {
      byId: () => undefined,
      item: (id: number) => (id === 77 ? harness : undefined),
      spellById: () => undefined
    } as unknown as NonNullable<TravelParts['world']>;
    const made = travel(led, 'none', false, { on: true, writes: true }, { world, settings });
    made.parts.walker.start = vi.fn(() => null);
    vi.mocked(made.parts.errands.boughtTo).mockReturnValue({
      way: THROUGH,
      plan: { kind: 'plan', steps: [buy, { kind: 'walk', route: THROUGH }], cost: 2 }
    });
    vi.mocked(made.parts.errands.priceAt).mockReturnValue(100);
    vi.mocked(made.parts.errands.planFromHere).mockReturnValue(ROUND);
    vi.mocked(made.parts.remotes.stoppers.settle).mockImplementation((_question, members) => ({
      asking: [],
      answers: new Map(
        members.map((who): [string, StopperAnswer] => [
          who,
          answer === 'has' ? { kind: 'has', item: 77 } : { kind: answer, wards: false }
        ])
      ),
      unasked: []
    }));
    return made;
  }

  it('buys the key and walks through where the member carries one', () => {
    const { travel: moving, parts } = leading('has');
    expect(moving.walkRoute(ROUND)).toBeNull();
    expect(vi.mocked(parts.itemErrand.collect).mock.calls[0]?.[1]).toBe(THROUGH);
    expect(moving.walkOwed.partyShort).toBeNull();
  });

  /* Yang led Rayzor to the Iron Mine and stood at Khazarad, the pass 18 steps off (Ray, 2027-01-01). */
  const buyingOne = () => {
    const made = leading('lacks');
    const { travel: moving, parts } = made;
    vi.mocked(parts.roomHazards.counterFor).mockReturnValue({
      room: '1/5',
      at: { map: 1, room: 5 },
      shop: 'Guild',
      item: harness
    } as never);
    parts.tracker.current.inventory.wealth = 1000;
    moving.walkRoute(ROUND);
    return made;
  };

  it('sets off to buy one for a member who has none, with nobody pressing anything', () => {
    const { travel: moving, parts } = buyingOne();
    expect(parts.supplies.fetch).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'climbing harness', min: 1, max: 1, shop: 'Guild' }),
      expect.anything()
    );
    // Asked once before the walk; the answer just given stands.
    expect(parts.remotes.stoppers.askAgainWhoLacked).toHaveBeenCalledTimes(1);
    expect(moving.walkOwed).toMatchObject({ pickUpOwed: true, partyShort: null });
    // Control for Stop below: the trip over with none bought, the choice comes.
    moving.beforeWalkTick(parts.tracker.current);
    expect(moving.walkOwed.partyShort).toMatchObject({ who: ['Brackle'] });
  });

  it('gives the buying up on Stop, and brings no walk or choice back after', () => {
    const { travel: moving, parts } = buyingOne();
    moving.stopMoving();
    moving.beforeWalkTick(parts.tracker.current);
    expect(moving.walkOwed).toMatchObject({ pickUpOwed: false, partyShort: null });
  });

  it('goes to get one where a member has none, and walks nowhere where none is sold', () => {
    const { travel: moving, parts, notices } = leading('lacks');
    expect(moving.walkRoute(ROUND)).toBeNull();
    expect(parts.itemErrand.collect).not.toHaveBeenCalled();
    expect(parts.walker.start).not.toHaveBeenCalled();
    // No counter within reach in this rig.
    expect(parts.roomHazards.counterFor).toHaveBeenCalledWith([77]);
    expect(notices).toContain(t('automation.partyKeys.choose', words));
    // The card is told, and the transport keeps Stop while the player chooses.
    expect(moving.walkOwed).toMatchObject({
      pickUpOwed: true,
      partyShort: { who: ['Brackle'], item: 'climbing harness', into: 'Ledge', anotherWay: true }
    });
  });

  it('walks round the exit on the way planned again when the player chooses another way', () => {
    const { travel: moving, parts, notices } = leading('lacks');
    moving.walkRoute(ROUND);
    moving.answerPartyShort('another-way');
    expect(notices).toContain(t('automation.partyKeys.goingRound', words));
    expect(vi.mocked(parts.errands.planFromHere).mock.calls.at(-1)).toEqual([
      '1/9',
      {},
      'walk',
      [{ from: '1/1', direction: 'd' }]
    ]);
    // The bought way is still offered, and is not taken: it goes through the exit.
    expect(parts.itemErrand.collect).not.toHaveBeenCalled();
    expect(parts.walker.start).toHaveBeenCalledWith(ROUND, expect.anything(), {
      offRounds: false,
      startSaid: true
    });
    expect(moving.walkOwed.partyShort).toBeNull();
  });

  it('tries again when the player chooses to get it, and leaves the choice where it still cannot', () => {
    const { travel: moving, parts, notices } = leading('lacks');
    moving.walkRoute(ROUND);
    vi.mocked(parts.roomHazards.counterFor).mockClear();
    moving.answerPartyShort('get');
    expect(notices).toContain(t('automation.partyKeys.getting', words));
    expect(parts.roomHazards.counterFor).toHaveBeenCalledWith([77]);
    // The route is owed still, so Walk Another Way has one to walk.
    expect(moving.walkOwed).toMatchObject({
      pickUpOwed: true,
      partyShort: { who: ['Brackle'], anotherWay: true }
    });
    expect(parts.walker.start).not.toHaveBeenCalled();
  });

  it('lets the choice go on Stop, and says so where nothing waits on an answer', () => {
    const { travel: moving, parts, notices } = leading('lacks');
    moving.walkRoute(ROUND);
    moving.stopMoving();
    expect(moving.walkOwed).toMatchObject({ pickUpOwed: false, partyShort: null });
    moving.answerPartyShort('another-way');
    expect(notices.at(-1)).toBe(t('automation.partyKeys.nothingWaits'));
    expect(parts.walker.start).not.toHaveBeenCalled();
  });

  /* The leader's own harness in the pack and no key to buy: the walk itself is what asks. */
  it('asks where the pressed way is the one through the exit, with nothing to buy', () => {
    const off: AutomationConfig = {
      ...config,
      movement: { ...config.movement, buyKeys: false }
    };
    const { travel: moving, parts } = leading('lacks', off);
    expect(moving.walkRoute(THROUGH)).toBeNull();
    expect(parts.walker.start).not.toHaveBeenCalled();
    expect(moving.walkOwed.partyShort).toMatchObject({ who: ['Brackle'] });
    const carried = leading('has', off);
    carried.travel.walkRoute(THROUGH);
    expect(carried.parts.walker.start).toHaveBeenCalledWith(THROUGH, expect.anything(), {
      offRounds: false,
      startSaid: true
    });
  });

  it('keeps the route owed when a trip ends while the player is choosing', () => {
    const { travel: moving, parts } = leading('lacks');
    moving.walkRoute(ROUND);
    moving.walkOnAfterErrand();
    expect(parts.walker.start).not.toHaveBeenCalled();
    expect(moving.walkOwed).toMatchObject({
      pickUpOwed: true,
      partyShort: { who: ['Brackle'] }
    });
  });
});

/* Todo 02: a walk held while the inventory is checked, and what ends it. */
describe('a walk held for the inventory', () => {
  const DOOR = {
    steps: [
      {
        from: '1/1',
        to: '1/9',
        name: 'Mine',
        requirement: { kind: 'item', raw: 'Item: 942', keyId: 942 }
      }
    ],
    cost: 2,
    blocked: false
  } as unknown as Route;

  function holding() {
    const state = beside();
    const unlisted = { ...state, inventory: { ...state.inventory, listedAt: null, rows: [] } };
    const made = travel(unlisted, 'none', false);
    made.parts.supplies.considerBeforeWalk = () => null;
    made.parts.walker.start = vi.fn(() => null);
    const listed = (rows: number[]): CharacterState => ({
      ...state,
      inventory: { ...state.inventory, listedAt: 1, rows }
    });
    return { ...made, listed };
  }

  it('asks for the inventory, then walks the pressed way when it holds the key', () => {
    const { travel: moving, parts, sent, listed } = holding();
    expect(moving.walkRoute(DOOR)).toBeNull();
    expect(sent).toEqual(['i']);
    expect(parts.walker.start).not.toHaveBeenCalled();
    moving.walkOnceListed(listed([942]));
    expect(parts.walker.start).toHaveBeenCalledWith(DOOR, expect.anything(), {
      offRounds: false,
      startSaid: true
    });
  });

  /*
   * A hunt the party's wait holds outlives the lap's stop, so the player's
   * Stop ends it; left running, the party's `@ok` would walk the owed way.
   */
  it('ends a collecting errand when the player presses Stop', () => {
    const { travel: moving, parts } = holding();
    moving.stopMoving();
    expect(parts.itemErrand.abandon).toHaveBeenCalledWith(personStop(null));
  });

  it('ends the wait for the party behind a portal when the player presses Stop', () => {
    const { travel: moving, parts } = holding();
    moving.stopMoving();
    expect(parts.remotes.stopRegroup).toHaveBeenCalledWith(personStop(null));
  });

  it('walks nowhere once the player has pressed Stop, and says so', () => {
    const { travel: moving, parts, notices, listed } = holding();
    moving.walkRoute(DOOR);
    moving.stopMoving();
    expect(notices).toContain(
      t('session.walk.notResumed', { destination: 'Mine', reason: personStop(null) })
    );
    moving.walkOnceListed(listed([942]));
    expect(parts.walker.start).not.toHaveBeenCalled();
  });

  /*
   * Cretin, 2026-11-22: joined Festus while its loop rested, and the loop
   * walked it east out of the party once it had mended.
   */
  describe('starting to follow a leader', () => {
    const joined = (groups: Record<string, string>, text: string): Block =>
      ({ type: 'party-joined', text, groups }) as unknown as Block;
    const lapping = () => {
      const made = holding();
      Object.assign(made.parts.loops, { progress: { ...NO_LOOP, status: 'running' } });
      return made;
    };

    it('stops the lap, the walk and every trip, giving the leader as the reason', () => {
      const { travel: moving, parts, notices } = lapping();
      moving.walkRoute(DOOR);
      const reason = followStop('Festus');

      moving.beforeWalkBlock(joined({ leader: 'Festus' }, 'You are now following Festus.'));

      expect(parts.loops.stop).toHaveBeenCalledWith(reason);
      expect(parts.walker.stop).toHaveBeenCalledWith(reason);
      expect(parts.hostTrips.giveUp).toHaveBeenCalledWith(reason);
      expect(parts.itemErrand.abandon).toHaveBeenCalledWith(reason);
      expect(parts.hunt.noteStopped).toHaveBeenCalled();
      expect(notices).toContain(t('session.walk.notResumed', { destination: 'Mine', reason }));
      // An errand ends on it as on a pressed Stop, and plans no leg from the leader's side.
      expect(stoppedByPerson(reason)).toBe(true);
    });

    it('stops nothing when somebody starts to follow this character', () => {
      const { travel: moving, parts } = lapping();
      moving.beforeWalkBlock(joined({ player: 'Brakkle' }, 'Brakkle started to follow you.'));
      expect(parts.loops.stop).not.toHaveBeenCalled();
      expect(parts.walker.stop).not.toHaveBeenCalled();
      // The same block read as this character's own join does stop it.
      moving.beforeWalkBlock(joined({ leader: 'Brakkle' }, 'You are now following Brakkle.'));
      expect(parts.loops.stop).toHaveBeenCalledWith(followStop('Brakkle'));
    });
  });

  it('walks nowhere after a death, and says so', () => {
    const { travel: moving, parts, notices, listed } = holding();
    moving.walkRoute(DOOR);
    moving.stopGoingAnywhere();
    expect(notices).toContain(t('session.walk.keys.dropped', { destination: 'Mine' }));
    moving.walkOnceListed(listed([942]));
    expect(parts.walker.start).not.toHaveBeenCalled();
  });
});

/*
 * Todo 20261023-1950-01: Festus walked a goto, Killa said `@wait (can't
 * move)`, and the next room block stepped on, since only a lap was stopped.
 */
describe('a party wait during a route', () => {
  it('stops a route somebody asked for', () => {
    const { travel: moving, parts } = travel(EMPTY_CHARACTER, 'stepping');
    moving.watchParty(EMPTY_CHARACTER);
    expect(parts.walker.stop).not.toHaveBeenCalled();
    moving.pace('Killa', false, false);
    expect(parts.walker.stop).toHaveBeenCalledWith(
      t('session.loop.pausedForRemote', { who: 'Killa' })
    );
  });

  /* The user, 2026-11-07: Stop stays through the wait, and a Stop then is the end of it. */
  describe('what the wait owes', () => {
    /** A route the wait stopped, as the session then reads it: stopped, and resumable. */
    function waited() {
      let stopped = false;
      const movement = (): Movement =>
        stopped
          ? { kind: 'route', moving: false, resumable: true, onTrack: false }
          : { kind: 'route', moving: true, resumable: false, onTrack: true };
      const made = travel(EMPTY_CHARACTER, 'stepping', true, undefined, { movement });
      made.travel.pace('Killa', false, false);
      stopped = true;
      const resumed = vi.spyOn(made.travel, 'startMoving');
      return { ...made, resumed };
    }

    it('walks the route on when the member is ready and nobody pressed Stop', () => {
      const { travel: moving, resumed } = waited();
      expect(moving.picksUp).toBe(true);
      moving.pace('Killa', true, false);
      expect(resumed).toHaveBeenCalledWith(null, null, 'party');
    });

    it('owes nothing once the player presses Stop, and the ready walks nothing on', () => {
      const { travel: moving, resumed } = waited();
      moving.stopMoving();
      expect(moving.picksUp).toBe(false);
      moving.pace('Killa', true, false);
      expect(resumed).not.toHaveBeenCalled();
    });
  });

  it('leaves a walk nobody asked for to the errand walking it', () => {
    const { travel: moving, parts } = travel(EMPTY_CHARACTER, 'stepping');
    (parts.walker as { progress: unknown }).progress = { ...IDLE_WALK, asked: false };
    moving.pace('Killa', false, false);
    expect(parts.walker.stop).not.toHaveBeenCalled();
  });

  /* Rayzor, 2026-11-07: his shop trip walked on from a webbed Brakkle, and the realm dropped him. */
  it("holds a trip's walk where it stands until the member is ready", () => {
    const { travel: moving, parts, notices } = travel(EMPTY_CHARACTER, 'stepping');
    (parts.walker as { progress: unknown }).progress = { ...IDLE_WALK, asked: false };
    (parts.supplies as { current: unknown }).current = { item: 'brass lamp' };
    expect(moving.holdsWalkForParty()).toBe(false);
    moving.pace('Brakkle', false, false);
    expect(moving.holdsWalkForParty()).toBe(true);
    expect(parts.walker.stop).not.toHaveBeenCalled();
    expect(parts.loops.stop).not.toHaveBeenCalled();
    expect(parts.supplies.abandon).not.toHaveBeenCalled();
    moving.pace('Brakkle', true, false);
    expect(moving.holdsWalkForParty()).toBe(false);
    expect(notices.at(-1)).toBe(t('session.loop.tripGoesOn'));
  });

  it('gives a trip up, saying why, to walk back for a member it left behind', () => {
    const { travel: moving, parts } = travel(EMPTY_CHARACTER, 'none', false);
    (parts.supplies as { current: unknown }).current = { item: 'brass lamp' };
    const back = { steps: [{ to: '1/1', name: 'Gate' }], blocked: false } as unknown as Route;
    (parts.tracker as { trail: unknown }).trail = [{ from: '1/1', direction: 'n', to: '1/2' }];
    vi.mocked(parts.errands.planFromHere).mockReturnValue(back);
    moving.walkBackFor('Brakkle');
    const why = t('session.comeBack.tripGivenUp', { who: 'Brakkle' });
    expect(parts.supplies.abandon).toHaveBeenCalledWith(why);
    // Only what is under way: the supply trip was, the host trips were not.
    expect(parts.hostTrips.giveUp).not.toHaveBeenCalled();
    expect(parts.walker.start).toHaveBeenCalledWith(back, EMPTY_CHARACTER, { asked: false });
  });

  /** A trip under way, its walk stepping, and Brakkle asking the party to wait. */
  function heldTrip() {
    const made = travel(EMPTY_CHARACTER, 'stepping');
    (made.parts.walker as { progress: unknown }).progress = { ...IDLE_WALK, asked: false };
    (made.parts.supplies as { current: unknown }).current = { item: 'brass lamp' };
    made.travel.pace('Brakkle', false, false);
    expect(made.travel.holdsWalkForParty()).toBe(true);
    return made;
  }

  /* The incident's breaking step: the trip's walk moving was read as the player walking on. */
  it("keeps waiting while the held trip's walk is still the walker's", () => {
    const { travel: moving, notices } = heldTrip();
    moving.watchParty(EMPTY_CHARACTER);
    expect(moving.holdsWalkForParty()).toBe(true);
    // Still the wait's to end: the member's word is what lets the trip go.
    moving.pace('Brakkle', true, false);
    expect(notices.at(-1)).toBe(t('session.loop.tripGoesOn'));
  });

  it('lets Walk On Without the Party release a held trip', () => {
    const { travel: moving, parts } = heldTrip();
    moving.walkOnWithoutParty();
    expect(parts.remotes.releaseRegroup).toHaveBeenCalled();
    expect(moving.holdsWalkForParty()).toBe(false);
  });

  it('never holds a route the player asked for, which the wait stops instead', () => {
    const { travel: moving, parts } = travel(EMPTY_CHARACTER, 'stepping');
    (parts.supplies as { current: unknown }).current = { item: 'brass lamp' };
    moving.pace('Brakkle', false, false);
    expect(parts.walker.stop).toHaveBeenCalled();
    expect(moving.holdsWalkForParty()).toBe(false);
  });

  it('lets a walk back go through a trip the wait was holding', () => {
    const { travel: moving, parts } = heldTrip();
    const back = { steps: [{ to: '1/1', name: 'Gate' }], blocked: false } as unknown as Route;
    (parts.tracker as { trail: unknown }).trail = [{ from: '1/1', direction: 'n', to: '1/2' }];
    vi.mocked(parts.errands.planFromHere).mockReturnValue(back);
    moving.walkBackFor('Brakkle');
    expect(parts.supplies.abandon).toHaveBeenCalled();
    expect(moving.holdsWalkForParty()).toBe(false);
  });

  /*
   * Rayzor, MajorBBS, 2027-01-02 05:34:37 UTC: collecting a key by a lap, the
   * realm left Yang standing two rooms back. The lap's walk was held where it
   * stood, and the walk back waited for that walk to end until Rayzor stopped it.
   */
  it('stops the lap an item is hunted by, walks back, and keeps the hunt', () => {
    const at = (number: number): CharacterState => ({
      ...EMPTY_CHARACTER,
      phase: 'in-game',
      room: { ...EMPTY_CHARACTER.room, map: 1, number }
    });
    const { travel: moving, parts } = travel(at(520), 'stepping');
    (parts.walker as { progress: unknown }).progress = { ...IDLE_WALK, asked: false };
    (parts.itemErrand as { running: boolean; byLap: boolean }).running = true;
    (parts.itemErrand as { running: boolean; byLap: boolean }).byLap = true;
    (parts.loops as { progress: unknown }).progress = { ...NO_LOOP, status: 'running' };
    vi.mocked(parts.walker.stop).mockImplementation(() => {
      (parts.walker as { walking: boolean }).walking = false;
    });
    vi.mocked(parts.loops.stop).mockImplementation(() => {
      (parts.loops as { progress: unknown }).progress = { ...NO_LOOP, status: 'stopped' };
    });
    (parts.remotes as { away: readonly string[] }).away = ['Yang'];
    (parts.tracker as { players: unknown }).players = {
      yang: { name: 'Yang', lastRoom: '1/2189' }
    };
    const back = { steps: [{ to: '1/527' }, { to: '1/2189' }], blocked: false } as unknown as Route;
    vi.mocked(parts.errands.planFromHere).mockReturnValue(back);
    moving.watchParty(at(520));
    expect(parts.loops.stop).toHaveBeenCalled();
    expect(parts.walker.start).toHaveBeenCalledWith(back, expect.anything(), { asked: false });
    expect(parts.itemErrand.abandon).not.toHaveBeenCalled();
  });

  it('waits for the gear lost at a death before walking back, and says so', () => {
    const { travel: moving, parts, notices } = travel(EMPTY_CHARACTER, 'none', false);
    (parts.recoverGear as { busy: boolean }).busy = true;
    (parts.tracker as { trail: unknown }).trail = [{ from: '1/1', direction: 'n', to: '1/2' }];
    moving.walkBackFor('Brakkle');
    expect(parts.walker.start).not.toHaveBeenCalled();
    expect(notices).toContain(
      t('session.comeBack.notNow', { who: 'Brakkle', reason: t('session.comeBack.gearFirst') })
    );
  });

  // A leg back is nobody's asked route, so the lap it stopped is still what play picks up.
  it('walks a member’s @comeback as legs nobody asked for', () => {
    const { travel: moving, parts, notices } = travel(EMPTY_CHARACTER, 'none', false);
    const back: Route = {
      steps: [{ to: '1/1', name: 'Gate' }],
      blocked: false
    } as unknown as Route;
    (parts.tracker as { trail: unknown }).trail = [{ from: '1/1', direction: 'n', to: '1/2' }];
    vi.mocked(parts.errands.planFromHere).mockReturnValue(back);
    moving.walkBackFor('Killa');
    expect(parts.walker.start).toHaveBeenCalledWith(back, EMPTY_CHARACTER, { asked: false });
    // The walker started the leg, so the only notice is the start line.
    expect(notices).toEqual([t('session.comeBack.started', { who: 'Killa', rooms: 1 })]);
  });

  it('runs the walk back, but fights where the way on needs the room empty', () => {
    const here = {
      ...EMPTY_CHARACTER,
      room: { ...EMPTY_CHARACTER.room, map: 1, number: 2 }
    } as CharacterState;
    const { travel: moving, parts } = travel(here, 'none', false);
    const step = { from: '1/2', to: '1/1', name: 'Gate' };
    const walker = parts.walker as unknown as { remaining: unknown[] };
    vi.mocked(parts.errands.planFromHere).mockReturnValue({
      steps: [step],
      blocked: false
    } as unknown as Route);
    expect(moving.movesOnly(here)).toBe(false);
    moving.walkBackTo('Killa', '1/1' as RoomId, vi.fn());
    walker.remaining = [step];
    expect(moving.movesOnly(here)).toBe(true);
    walker.remaining = [{ ...step, requirement: { gates: [{ kind: 'empty-room' }] } }];
    expect(moving.movesOnly(here)).toBe(false);
  });

  /* OmniverseBBS, 2026-12-18: Soul, allowed everything and in no party with Rayzor, said @comeback. */
  it('walks back for nobody outside the party, said', () => {
    const { travel: moving, parts, notices } = travel(EMPTY_CHARACTER, 'none', false);
    const back = { steps: [{ to: '1/1', name: 'Gate' }], blocked: false } as unknown as Route;
    (parts.tracker as { trail: unknown }).trail = [{ from: '1/1', direction: 'n', to: '1/2' }];
    vi.mocked(parts.errands.planFromHere).mockReturnValue(back);
    vi.mocked(parts.remotes.partyOf).mockReturnValue(false);
    moving.walkBackFor('Soul');
    moving.walkBackTo('Soul', '1/1' as RoomId, vi.fn());
    expect(parts.walker.start).not.toHaveBeenCalled();
    expect(parts.remotes.leftBehind).not.toHaveBeenCalled();
    expect(notices).toEqual([
      t('session.comeBack.notInParty', { who: 'Soul' }),
      t('session.comeBack.notInParty', { who: 'Soul' })
    ]);
  });
});

/* Todo 20261024-0804-01: a fare the purse is short for is drawn at a bank before the walk. */
describe('a fare the purse cannot pay', () => {
  const PASSAGE = {
    steps: [
      {
        from: '14/759',
        to: '14/715',
        requirement: { kind: 'command', gates: [{ kind: 'copper', copper: 2_000_000 }] }
      }
    ],
    cost: 1,
    blocked: false
  } as unknown as Route;
  const BANK_LEG = { steps: [{ from: '1/1', to: '1/2170' }], cost: 4, blocked: false };
  const fare = { copper: 2_000_000, ceiling: 3_000_000, wealth: 30_000_000, share: 10 };

  function short(purse: number) {
    const made = travel(beside(), 'stepping', false);
    made.parts.walker.start = vi.fn(() => null);
    made.parts.supplies.considerBeforeWalk = () => null;
    vi.mocked(made.parts.errands.fareOf).mockReturnValue({ ...fare, purse });
    vi.mocked(made.parts.errands.cashFrom).mockReturnValue([
      {
        shop: 8,
        name: 'Bank of Godfrey',
        map: 1,
        room: 2170,
        roomName: 'Bank Lobby',
        copper: 3_000_000,
        detour: 4,
        moves: 4
      }
    ]);
    vi.mocked(made.parts.errands.planFromHere).mockReturnValue(BANK_LEG as unknown as Route);
    return made;
  }

  it('walks to the bank for the shortfall instead of the way', () => {
    const { travel: moving, parts } = short(1_500_000);
    expect(moving.walkRoute(PASSAGE)).toBeNull();
    expect(parts.errands.cashFrom).toHaveBeenCalledWith(500_000, '14/759');
    expect(parts.walker.start).toHaveBeenCalledWith(BANK_LEG, expect.anything(), expect.anything());
    expect(parts.walker.start).not.toHaveBeenCalledWith(
      PASSAGE,
      expect.anything(),
      expect.anything()
    );
    expect(moving.errandUnderWay()).toBe(true);
  });

  it('walks the way where the purse pays it', () => {
    // The positive control: the same way, the purse holding the fare.
    const { travel: moving, parts } = short(2_000_000);
    vi.mocked(parts.errands.fareOf).mockReturnValue(null);
    expect(moving.walkRoute(PASSAGE)).toBeNull();
    expect(parts.errands.cashFrom).not.toHaveBeenCalled();
    expect(parts.walker.start).toHaveBeenCalledWith(PASSAGE, expect.anything(), expect.anything());
  });
});

/*
 * Todo 20261105-1440-02: Soul's loop stopped in the temple for want of a log
 * raft and stood four hours. The retry collects what the way to the stop needs
 * as the route panel's collect-then-walk does, then walks the lap on.
 */
describe('a lap that stopped on failed legs', () => {
  const WAIT = DEFAULT_INTERNAL.tuning.loop.retryAfterMs;
  const WHY = 'could not reach Lagoon, Reef from 1/2189';
  const raft = { id: 690, name: 'log raft' };
  const reef: Route = {
    steps: [
      {
        from: '1/2189',
        to: '16/585',
        direction: 'n',
        command: 'n',
        name: 'Lagoon, Reef',
        requirement: null,
        dark: false
      }
    ],
    cost: 1,
    blocked: false
  };
  /** The leg as the plan refuses it: walked once a raft is carried (`Route.unlocks`). */
  const refused: Route = {
    steps: [],
    cost: 0,
    blocked: true,
    reason: 'the way crosses silver river',
    unlocks: {
      ...reef,
      hazards: [{ id: 753, spell: 'silver river', needs: [raft] }] as unknown as Route['hazards']
    }
  };

  /** Placed in the temple with nothing in the room, the lap stopped and a try owed. */
  function stopped() {
    const base = beside();
    const state: CharacterState = {
      ...base,
      room: { ...base.room, map: 1, number: 2189, occupants: [] }
    };
    const made = travel(state, 'none', false);
    Object.assign(made.parts.loops, {
      progress: { ...NO_LOOP, status: 'stopped', name: 'Ocean', stop: 1, stops: 2 },
      heading: '16/585',
      headingKind: 'walk'
    });
    vi.mocked(made.parts.loops.resume).mockReturnValue(null);
    made.travel.noteLap(made.parts.loops.progress);
    made.travel.retry.gaveUp(WHY);
    return { ...made, state };
  }

  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('buys what the way needs through the item errand, then walks the lap on', () => {
    const { travel: moving, parts, notices, state } = stopped();
    const buy = { kind: 'buy', item: raft, room: '1/1811' } as const;
    vi.mocked(parts.errands.planFromHere).mockReturnValue(refused);
    vi.mocked(parts.errands.planTo).mockReturnValue({
      kind: 'plan',
      steps: [buy, { kind: 'walk', route: reef }],
      cost: 1
    });
    vi.mocked(parts.itemErrand.collect).mockImplementation(() => {
      Object.assign(parts.itemErrand, { running: true });
      return null;
    });
    // The transport keeps Stop while the try is owed.
    expect(moving.picksUp).toBe(true);
    vi.advanceTimersByTime(WAIT);
    expect(parts.errands.planFromHere).toHaveBeenCalledWith('16/585', {}, 'walk');
    expect(parts.itemErrand.collect).toHaveBeenCalledWith(
      [{ ...raft, from: { step: buy, moves: 0 } }],
      null,
      state
    );
    expect(notices).toContain(t('automation.loopRetry.collecting', { items: 'log raft' }));
    // Positive control: the trip has the character, so the lap is not walked on yet.
    moving.beforeWalkTick(state);
    expect(parts.loops.resume).not.toHaveBeenCalled();
    Object.assign(parts.itemErrand, { running: false });
    moving.beforeWalkTick(state);
    expect(parts.loops.resume).toHaveBeenCalledWith(state, 'retry');
    expect(moving.picksUp).toBe(false);
  });

  /* The refusal kept for the lap's own leg is found only under the rooms it goes round. */
  it('asks for the leg as the lap does, and tries on where it takes long to plan, saying so', () => {
    const { parts, notices, state } = stopped();
    const avoided = new Set(['16/590']);
    Object.assign(parts.loops, { avoided });
    vi.mocked(parts.errands.legWithin).mockReturnValue(null);
    vi.advanceTimersByTime(WAIT);
    const ms = tuning().world.routeReadMainMs;
    expect(parts.errands.legWithin).toHaveBeenCalledWith(ms, '16/585', { avoided }, 'walk');
    expect(parts.errands.planFromHere).not.toHaveBeenCalled();
    expect(notices).toContain(t('automation.loopRetry.planningLong'));
    expect(parts.loops.resume).toHaveBeenCalledWith(state, 'retry');
  });

  it('leaves an item got by a fight to the player, says so, and tries the lap anyway', () => {
    const { parts, notices, state } = stopped();
    vi.mocked(parts.errands.planFromHere).mockReturnValue(refused);
    vi.mocked(parts.errands.planTo).mockReturnValue({
      kind: 'plan',
      steps: [
        {
          kind: 'kill',
          item: raft,
          monster: 'river pirate',
          room: '1/9',
          roomName: 'Cove',
          odds: { kind: 'win', survives: null }
        }
      ],
      cost: 1
    });
    vi.advanceTimersByTime(WAIT);
    expect(notices).toContain(
      t('automation.loopRetry.notCollected', {
        why: t('automation.loopRetry.needsFight', { item: 'log raft' })
      })
    );
    expect(parts.itemErrand.collect).not.toHaveBeenCalled();
    expect(parts.loops.resume).toHaveBeenCalledWith(state, 'retry');
  });

  it('walks the lap on with nothing collected where the leg wants nothing', () => {
    const { parts, state } = stopped();
    vi.advanceTimersByTime(WAIT);
    expect(parts.itemErrand.collect).not.toHaveBeenCalled();
    expect(parts.loops.resume).toHaveBeenCalledWith(state, 'retry');
  });

  /* A run or a teleport can land during the wait; nobody is there to answer a question. */
  it('says how much further off the lap is before walking it back', () => {
    const { parts, notices, state } = stopped();
    const far = DEFAULT_CONFIG.automation.walk.resumeAskSteps + 10;
    const step = reef.steps[0]!;
    vi.mocked(parts.errands.planFromHere).mockReturnValue({
      ...reef,
      steps: Array.from({ length: far }, () => step)
    });
    vi.advanceTimersByTime(WAIT);
    expect(notices).toContain(
      t('movement.wanderedFromLoop', { loopName: 'Ocean', stepCount: far })
    );
    expect(parts.loops.resume).toHaveBeenCalledWith(state, 'retry');
  });

  /* `LoopRunner.resume` hands back the skipped stop's reason while the lap walks to the next. */
  it('reads a leg refused with legs to spare as the lap walking on', () => {
    const { travel: moving, parts, notices } = stopped();
    vi.mocked(parts.loops.resume).mockImplementation(() => {
      Object.assign(parts.loops, { progress: { ...parts.loops.progress, status: 'running' } });
      return 'no way there';
    });
    vi.advanceTimersByTime(WAIT);
    // Positive control: the try went, and its answer was a reason.
    expect(parts.loops.resume).toHaveBeenCalledTimes(1);
    expect(moving.picksUp).toBe(false);
    expect(notices).not.toContain(t('automation.loopRetry.notResumed', { why: 'no way there' }));
    vi.advanceTimersByTime(WAIT * 2);
    expect(parts.loops.resume).toHaveBeenCalledTimes(1);
  });

  it('is not tried after the player’s Stop, which says so', () => {
    const { travel: moving, parts, notices } = stopped();
    moving.stopMoving();
    expect(notices).toContain(t('automation.loopRetry.cancelled', { why: personStop(null) }));
    expect(moving.picksUp).toBe(false);
    vi.advanceTimersByTime(WAIT * 2);
    expect(parts.loops.resume).not.toHaveBeenCalled();
  });

  it('is not tried after the player sends the character somewhere else', () => {
    const { travel: moving, parts, notices } = stopped();
    expect(moving.acquireItem({ id: 1, name: 'rope' })).toBeNull();
    expect(notices).toContain(
      t('automation.loopRetry.cancelled', { why: t('automation.loopRetry.sentElsewhere') })
    );
    vi.advanceTimersByTime(WAIT * 2);
    expect(parts.loops.resume).not.toHaveBeenCalled();
  });

  it('waits while the master switch is off, and goes once it is back on', () => {
    const master = { on: true, writes: true };
    const base = beside();
    const state: CharacterState = {
      ...base,
      room: { ...base.room, map: 1, number: 2189, occupants: [] }
    };
    const { travel: moving, parts, notices } = travel(state, 'none', false, master);
    Object.assign(parts.loops, { progress: { ...NO_LOOP, status: 'stopped', name: 'Ocean' } });
    vi.mocked(parts.loops.resume).mockReturnValue(null);
    moving.noteLap(parts.loops.progress);
    moving.retry.gaveUp(WHY);
    master.on = false;
    vi.advanceTimersByTime(WAIT);
    expect(parts.loops.resume).not.toHaveBeenCalled();
    // The try that is due and does not go is on the record, with why.
    expect(notices).toContain(
      t('automation.loopRetry.held', { why: t('automation.loopRetry.heldSwitchedOff') })
    );
    master.on = true;
    moving.beforeWalkTick(state);
    expect(parts.loops.resume).toHaveBeenCalledWith(state, 'retry');
  });
});

/*
 * Rayzor's necromancer (2026-12-27): a boss leg refused for want of a potion a
 * person hands over. The trip's first walk stops a running lap, which nothing
 * would start again.
 */
describe('a running lap waiting for what its boss leg needs', () => {
  const POTION = { id: 992, name: 'potion of levitation' };
  const HUT = '6/645';
  const CAVE = '9/1431';
  const way = {
    steps: [
      {
        from: '1/1',
        to: HUT,
        direction: 'n',
        command: 'n',
        name: 'Hut',
        requirement: null,
        dark: false
      }
    ],
    cost: 1,
    blocked: false
  } as unknown as Route;
  const refused = {
    steps: [],
    cost: 0,
    blocked: true,
    unlocks: {
      ...way,
      needs: [POTION],
      steps: [{ ...way.steps[0], requirement: { kind: 'item', raw: '', keyId: POTION.id } }]
    }
  } as unknown as Route;

  /** A running lap, the errand double walking as `ItemErrand` does for an item asked for. */
  const looping = () => {
    const state = beside();
    const made = travel({ ...state, room: { ...state.room, map: 1, number: 1 } }, 'none', false);
    const { parts } = made;
    (parts.loops as { progress: unknown }).progress = { ...NO_LOOP, status: 'running' };
    vi.mocked(parts.errands.planFromHere).mockReturnValue(way);
    vi.mocked(parts.errands.planTo).mockReturnValue({
      kind: 'plan',
      steps: [{ kind: 'ask', item: POTION, room: HUT, say: 'ask gnome alchemist potion' }]
    } as never);
    vi.mocked(parts.itemErrand.collect).mockImplementation(() => {
      (parts.itemErrand as { running: boolean }).running = true;
      return made.travel.walkLegTo(HUT);
    });
    return made;
  };

  it('holds the lap and never stops it, and gives it back when the errand ends', () => {
    const { travel: moving, parts } = looping();
    expect(moving.legFetch.needs(refused, CAVE)).toEqual({ kind: 'held' });
    expect(parts.walker.start).toHaveBeenCalledTimes(1);
    expect(parts.loops.stop).not.toHaveBeenCalled();
    expect(parts.loops.noteErrand).toHaveBeenCalledTimes(1);

    // A shop trip begun meanwhile keeps it held.
    (parts.itemErrand as { running: boolean }).running = false;
    (parts.supplies as { current: unknown }).current = {};
    moving.beforeWalkTick(parts.tracker.current);
    expect(parts.loops.noteErrandOver).not.toHaveBeenCalled();
    (parts.supplies as { current: unknown }).current = null;
    moving.beforeWalkTick(parts.tracker.current);
    expect(parts.loops.noteErrandOver).toHaveBeenCalledTimes(1);
  });

  it('still stops a lap the trip is not for', () => {
    const { travel: moving, parts } = looping();
    expect(moving.walkLegTo(HUT)).toBeNull();
    expect(parts.loops.stop).toHaveBeenCalledTimes(1);
  });
});

/*
 * Festus, 2026-12-08: each Play on a stopped route took 3.2 to 3.5 s on the
 * hosted client, the route planned again and its keyed doors weighed again.
 */
describe('Play after a Stop walks the steps the stop kept', () => {
  const KEPT = {
    steps: [
      { from: '1/2', to: '1/3', name: 'Hall', command: 'n' },
      { from: '1/3', to: '1/9', name: 'Bone Room', command: 'n' }
    ],
    cost: 60215,
    blocked: false,
    keysAhead: true
  } as unknown as Route;

  /** A route of the player's two steps short of 1/9, the character in `room` of map 1. */
  function stoppable(room = 2) {
    const base = beside();
    const state = { ...base, room: { ...base.room, map: 1, number: room } };
    let stopped = false;
    const movement = (): Movement =>
      stopped
        ? { kind: 'route', moving: false, resumable: true, onTrack: false }
        : { kind: 'route', moving: true, resumable: false, onTrack: true };
    const made = travel(state, 'stepping', true, undefined, { movement });
    const walker = made.parts.walker as {
      -readonly [K in keyof TravelParts['walker']]: TravelParts['walker'][K];
    };
    walker.progress = { ...IDLE_WALK, status: 'walking', asked: true };
    // As `Walker.stop`: stopped, the steps owed kept, and the ending said before it returns.
    walker.stop = vi.fn(() => {
      if (!walker.walking) return;
      stopped = true;
      walker.walking = false;
      walker.progress = { ...IDLE_WALK, status: 'stopped', asked: true };
      walker.unfinished = { to: '1/9', name: 'Bone Room', left: 2, from: '1/2' };
      walker.keptRoute = KEPT;
      made.travel.walkEnded(false);
    });
    // As `Walker.start`: walking again.
    walker.start = vi.fn<TravelParts['walker']['start']>(() => {
      walker.walking = true;
      return null;
    });
    return { ...made, walker };
  }

  it('starts them with no plan and no key question', () => {
    const { travel: moving, parts, walker } = stoppable();
    moving.stopMoving();
    expect(moving.startMoving(null, null)).toEqual({ started: true });
    expect(parts.errands.planFromHere).not.toHaveBeenCalled();
    expect(parts.errands.boughtTo).not.toHaveBeenCalled();
    const walked = vi.mocked(walker.start).mock.calls[0]?.[0];
    expect(walked?.steps).toEqual(KEPT.steps);
    expect(walked?.keysAhead).toBeUndefined();
  });

  it('plans from here once what decides a way has moved', () => {
    const { travel: moving, parts } = stoppable();
    moving.stopMoving();
    vi.mocked(parts.errands.reachKey).mockReturnValue('a key spent');
    moving.startMoving(null, null);
    expect(parts.errands.planFromHere).toHaveBeenCalledWith('1/9', {}, 'walk', []);
  });

  it('plans from here where the character has left them', () => {
    const { travel: moving, parts } = stoppable(7);
    moving.stopMoving();
    moving.startMoving(null, null);
    expect(parts.errands.planFromHere).toHaveBeenCalled();
  });

  it('plans from here after a walk that ended on its own', () => {
    const { travel: moving, parts, walker } = stoppable();
    // The walker stopped it, a door shut: no person's Stop came through.
    walker.stop('a door');
    moving.startMoving(null, null);
    expect(parts.errands.planFromHere).toHaveBeenCalled();
  });

  /*
   * Rayzor on OCI, 2026-12-08: Brakkle's `@wait (HP's too low)` stopped the
   * walk to Bank of Godfrey and his `@ok` a second later was refused as 60
   * steps away. The way planned after the fight was priced longer than the
   * steps the route still owed, and Rayzor had not moved.
   */
  describe("a member's @ok", () => {
    /** A way to 1/9 of `length` steps, as a plan priced after the fight. */
    function wayOf(length: number): Route {
      const steps = Array.from({ length }, (_, i) => ({
        from: `1/${100 + i}`,
        to: i === length - 1 ? '1/9' : `1/${101 + i}`,
        name: 'Bone Room',
        command: 'n'
      }));
      return { steps, cost: length, blocked: false } as unknown as Route;
    }

    it('walks the route on from the room it stopped in, however its way is priced now', () => {
      const { travel: moving, parts, walker } = stoppable();
      vi.mocked(parts.errands.planFromHere).mockReturnValue(wayOf(62));
      moving.pace('Brakkle', false, false);
      expect(walker.stop).toHaveBeenCalled();
      moving.pace('Brakkle', true, false);
      expect(walker.start).toHaveBeenCalled();
      expect(walker.restate).not.toHaveBeenCalled();
    });

    it('measures from the stop room, priced now, once the character has left it', () => {
      const { travel: moving, parts, walker } = stoppable(7);
      vi.mocked(parts.errands.planFromHere).mockReturnValue(wayOf(62));
      // From the stop's room, priced now, the way is 60 steps longer than the 2 it owed.
      vi.mocked(parts.errands.routeBetween).mockReturnValue(wayOf(60));
      moving.pace('Brakkle', false, false);
      moving.pace('Brakkle', true, false);
      expect(parts.errands.routeBetween).toHaveBeenCalledWith('1/2', '1/9', 'walk');
      expect(walker.start).toHaveBeenCalled();
    });

    it('leaves a route that is now farther off stopped, saying why in its reason', () => {
      const { travel: moving, parts, walker, notices } = stoppable(7);
      vi.mocked(parts.errands.planFromHere).mockReturnValue(wayOf(62));
      vi.mocked(parts.errands.routeBetween).mockReturnValue(wayOf(2));
      moving.pace('Brakkle', false, false);
      moving.pace('Brakkle', true, false);
      const why = t('session.move.tooFarForRemote', {
        who: 'Brakkle',
        name: 'Bone Room',
        stepCount: 60
      });
      expect(walker.start).not.toHaveBeenCalled();
      expect(walker.restate).toHaveBeenCalledWith(why);
      expect(notices).toContain(why);
    });

    it('says so where the way from the stop room cannot be priced, and measures by what was owed', () => {
      const { travel: moving, parts, walker, notices } = stoppable(7);
      vi.mocked(parts.errands.planFromHere).mockReturnValue(wayOf(62));
      moving.pace('Brakkle', false, false);
      moving.pace('Brakkle', true, false);
      expect(notices).toContain(t('session.move.wanderFromLeft', { name: 'Bone Room' }));
      expect(walker.start).not.toHaveBeenCalled();
    });
  });
});

/*
 * A walk planned again reads the way and the most direct way, which is the
 * route panel's first read. The ways beside them were planned too and read by
 * nobody: 441 ms inside a socket read on the hosted client (2026-12-14).
 */
describe('a walk planned again from where the character stands', () => {
  const FIRST = { alternatives: true, first: true };
  const pressed = {
    steps: [
      { from: '1/1', to: '1/2', command: 'n', name: 'Town Gates' },
      { from: '1/2', to: '1/3', command: 'n', name: 'Square' }
    ],
    cost: 2,
    blocked: false
  } as unknown as Route;
  const redrawn = {
    steps: [{ from: '1/5', to: '1/3', command: 's', name: 'Square' }],
    cost: 1,
    blocked: false
  } as unknown as Route;
  /** Standing three rooms from where the pressed route was drawn, alone. */
  const moved = (): CharacterState => {
    const state = beside();
    return { ...state, room: { ...state.room, map: 1, number: 5, occupants: [] } };
  };

  it('asks for the first read to walk on after collecting, with no route chosen', () => {
    // The walker double answers that a walk is stepping once started, as `startAsked` asks.
    const { travel: moving, parts } = travel(moved(), 'stepping');
    vi.mocked(parts.errands.planFromHere).mockReturnValue(redrawn);
    expect(moving.walkAfterCollecting(pressed, false)).toBeNull();
    expect(vi.mocked(parts.errands.planFromHere).mock.calls).toEqual([['1/3', FIRST, 'walk']]);
    expect(parts.walker.start).toHaveBeenCalledWith(redrawn, expect.anything(), expect.anything());
  });
});

/*
 * Issue 26: Drizzt chose the way round the vortex, and after a lever, and
 * again after a raft picked up on the way, the rest of the walk was planned
 * afresh and went to the vortex. A replan joins the route the player chose.
 */
describe('a replan of the route the player chose', () => {
  const step = (from: string, to: string, command: string, direction = 'portal') => ({
    from,
    to,
    command,
    direction,
    name: to,
    requirement: null
  });
  const route = (steps: ReturnType<typeof step>[]): Route =>
    ({ steps, cost: steps.length, blocked: false }) as unknown as Route;
  // The way round: 7/1 east to 7/2, south to 7/8, south to 7/9.
  const round = route([
    step('7/1', '7/2', 'e', 'e'),
    step('7/2', '7/8', 's', 's'),
    step('7/8', '7/9', 's', 's')
  ]);
  // The way from the shop at 7/5 back to the route at 7/2.
  const back = route([step('7/5', '7/2', 'w', 'w')]);
  // The vortex, shorter from the shop.
  const byVortex = route([step('7/5', '3/1', 'go vortex'), step('3/1', '7/9', 's', 's')]);

  /** Standing in `room`, the pack listed with `rows`, `round` chosen there and walked. */
  function walking(room: number, rows: number[] = []) {
    const state = beside();
    state.room = { ...state.room, map: 7, number: 1, occupants: [] };
    state.inventory = { ...state.inventory, listedAt: 1, rows };
    const made = travel(state, 'stepping', false);
    made.parts.walker.start = vi.fn(() => {
      made.travel.walkStarted();
      return null;
    });
    expect(made.travel.walkChosen(round)).toBeNull();
    state.room = { ...state.room, number: room };
    made.travel.owedFirst(state);
    vi.mocked(made.parts.errands.planFromHere).mockImplementation((to) =>
      to === '7/2' ? back : byVortex
    );
    vi.mocked(made.parts.errands.nearestAhead).mockImplementation((ahead) =>
      ahead.has(`7/${room}`)
        ? { room: `7/${room}`, at: ahead.get(`7/${room}`)! }
        : { room: '7/2', at: 1 }
    );
    return { ...made, state };
  }

  const stepsOf = (planned: Route | string): string[] =>
    typeof planned === 'string' ? [planned] : planned.steps.map((one) => `${one.from}>${one.to}`);

  it('joins the chosen route at its nearest room, never the vortex, and says so', () => {
    const { travel: moving, notices } = walking(5);
    expect(stepsOf(moving.replan('7/9', 'walk'))).toEqual(['7/5>7/2', '7/2>7/8', '7/8>7/9']);
    expect(notices).toContain(t('session.walk.chosenRejoined', { room: '7/2', steps: 1 }));
  });

  it('walks back to a way around the vortex round the vortex (issue 29)', () => {
    const portalsShut = { kind: 'vortex' as const };
    const { travel: moving, parts, state } = walking(1);
    expect(moving.walkChosen({ ...round, portalsShut })).toBeNull();
    state.room = { ...state.room, number: 5 };
    vi.mocked(parts.errands.nearestAhead).mockReturnValue({ room: '7/2', at: 1 });
    const on = moving.replan('7/9', 'walk');
    expect(stepsOf(on)).toEqual(['7/5>7/2', '7/2>7/8', '7/8>7/9']);
    expect(vi.mocked(parts.errands.nearestAhead).mock.lastCall?.[1]).toEqual(portalsShut);
    expect(vi.mocked(parts.errands.planFromHere).mock.lastCall?.slice(0, 2)).toEqual([
      '7/2',
      { portalsShut }
    ]);
    // And what is walked still says so, for the next replan.
    expect(typeof on === 'string' ? on : on.portalsShut).toEqual(portalsShut);
  });

  it('walks on from a room of the route a fight carried it to, asking nothing', () => {
    const { travel: moving, parts } = walking(8);
    expect(stepsOf(moving.replan('7/9', 'walk'))).toEqual(['7/8>7/9']);
    expect(parts.errands.planFromHere).not.toHaveBeenCalled();
  });

  it('walks on after the raft from the route chosen on the card (the reported walk)', () => {
    const { travel: moving, parts } = walking(5);
    expect(moving.walkAfterCollecting(round, false)).toBeNull();
    expect(vi.mocked(parts.walker.start).mock.lastCall?.[0].steps.map((one) => one.to)).toEqual([
      '7/2',
      '7/8',
      '7/9'
    ]);
  });

  it("leaves a lap's leg and a turn off to a lever to the planner", () => {
    const { travel: moving } = walking(5);
    expect(moving.replan('7/9', 'lap')).toBe(byVortex);
    expect(moving.replan('7/4', 'walk')).toBe(byVortex);
  });

  it('stops, saying why, where the realm refused a step of the chosen route', () => {
    const { travel: moving, parts } = walking(5);
    parts.errands.refusedWays = () => new Set(['7/8|s']);
    expect(moving.replan('7/9', 'walk')).toBe(
      t('session.walk.chosenNoWay', {
        reason: t('session.walk.chosenRefused', { command: 's', room: '7/9' })
      })
    );
  });

  it('keeps trying a chance step of the chosen route rather than going another way', () => {
    const { travel: moving } = walking(8);
    expect(moving.replan('7/9', 'walk', { from: '7/8', direction: 's' })).toBe(
      t('session.walk.chosenNoWay', {
        reason: t('session.walk.chosenLeftOut', { command: 's', room: '7/9' })
      })
    );
  });

  it('takes a shorter route that an item new since the choice opens, and says so', () => {
    const { travel: moving, notices, state, parts } = walking(5);
    const keyed = route([step('7/5', '7/9', 'e', 'e')]);
    keyed.steps[0]!.requirement = { kind: 'key', raw: 'Key', keyId: 99 } as never;
    vi.mocked(parts.errands.planFromHere).mockImplementation((to) => (to === '7/2' ? back : keyed));
    state.inventory = { ...state.inventory, rows: [99] };
    expect(moving.replan('7/9', 'walk')).toBe(keyed);
    expect(notices).toContain(
      t('session.walk.chosenShortcut', { item: '99', destination: '7/9', steps: 1, was: 3 })
    );
  });

  it('keeps the chosen route where the new item is one that route already needed', () => {
    const state = beside();
    const made = travel(state, 'stepping', false);
    const keyedRound = route([step('7/1', '7/2', 'e', 'e'), step('7/2', '7/9', 'e', 'e')]);
    keyedRound.steps[1]!.requirement = { kind: 'key', raw: 'Key', keyId: 99 } as never;
    state.room = { ...state.room, map: 7, number: 1, occupants: [] };
    state.inventory = { ...state.inventory, listedAt: 1, rows: [] };
    expect(made.travel.walkChosen(keyedRound)).toBeNull();
    state.room = { ...state.room, number: 2 };
    state.inventory = { ...state.inventory, rows: [99] };
    vi.mocked(made.parts.errands.planFromHere).mockReturnValue(byVortex);
    expect(stepsOf(made.travel.replan('7/9', 'walk'))).toEqual(['7/2>7/9']);
  });

  /** The first step walked on after collecting for `round`: the chosen route's join, or a plan afresh. */
  const walkedOn = (made: ReturnType<typeof walking>): string | undefined => {
    expect(made.travel.walkAfterCollecting(round, false)).toBeNull();
    const first = vi.mocked(made.parts.walker.start).mock.lastCall?.[0].steps[0];
    return first === undefined ? undefined : `${first.from}>${first.to}`;
  };

  it('keeps the chosen route when another press is refused', () => {
    const made = walking(5);
    vi.mocked(made.parts.walker.start).mockReturnValueOnce('refused');
    expect(made.travel.walkChosen(byVortex)).toBe('refused');
    expect(walkedOn(made)).toBe('7/5>7/2');
  });

  it('keeps the chosen route across a Stop, for Play', () => {
    const made = walking(5);
    made.travel.stopMoving();
    expect(walkedOn(made)).toBe('7/5>7/2');
  });

  it('forgets the chosen route at the arrival and at a death', () => {
    const arrived = walking(5);
    arrived.travel.walkEnded(true);
    expect(walkedOn(arrived)).toBe('7/5>3/1');
    const died = walking(5);
    died.travel.stopGoingAnywhere();
    expect(walkedOn(died)).toBe('7/5>3/1');
  });

  it('refuses a press on a route the router refused, from a room since left, with its reason', () => {
    const { travel: moving, parts } = walking(5);
    const walled = { ...round, blocked: true, reason: 'a wall' } as Route;
    expect(moving.walkPlan(walled)).toEqual({ refused: 'a wall' });
    expect(parts.walker.start).toHaveBeenCalledTimes(1);
  });

  it('hands the panel the plan again where the way joined goes through a portal not agreed to', () => {
    const { travel: moving, parts } = walking(5);
    // From the shop, the way back onto the pressed route is by the vortex (issue 29).
    vi.mocked(parts.errands.planFromHere).mockImplementation(() =>
      route([step('7/5', '7/2', 'go vortex')])
    );
    const pressed = route([step('7/1', '7/2', 'e', 'e'), step('7/2', '7/9', 's', 's')]);
    const before = vi.mocked(parts.walker.start).mock.calls.length;
    const answer = moving.walkPlan(pressed);
    expect(answer).toMatchObject({
      replanned: { demands: [t('session.walk.portalOne', { say: 'go vortex', step: 1 })] }
    });
    expect(parts.walker.start).toHaveBeenCalledTimes(before);
  });

  it('joins a press made from a room since left at the pressed route', () => {
    const { travel: moving, parts } = walking(5);
    const pressed = route([step('7/1', '7/2', 'e', 'e'), step('7/2', '7/9', 's', 's')]);
    expect(moving.walkPlan(pressed)).toEqual({ started: true });
    expect(vi.mocked(parts.walker.start).mock.lastCall?.[0].steps.map((one) => one.to)).toEqual([
      '7/2',
      '7/9'
    ]);
  });
});

/**
 * Issue 29: a player kept walking into the vortex without seeing it. A press,
 * a click that walks in one go and a remote's `@goto` walk no way through a
 * room portal the character asks about unless the press agreed to it.
 */
describe('a way through a portal the character asks about', () => {
  const step = (from: string, to: string, command: string, direction = 'portal') => ({
    from,
    to,
    command,
    direction,
    name: to,
    requirement: null
  });
  const byVortex = {
    steps: [step('7/5', '3/1', 'go vortex'), step('3/1', '3/2', 's', 's')],
    cost: 2,
    blocked: false
  } as unknown as Route;
  const refusal = t('session.walk.portalAsk', {
    destination: '3/2',
    portalList: t('session.walk.portalOne', { say: 'go vortex', step: 1 })
  });

  function standing(settings: AutomationConfig = config) {
    const state = beside();
    state.room = { ...state.room, map: 7, number: 5, occupants: [] };
    state.inventory = { ...state.inventory, listedAt: 1, rows: [] };
    const made = travel(state, 'stepping', false, { on: true, writes: true }, { settings });
    made.parts.supplies.considerBeforeWalk = () => null;
    made.parts.walker.start = vi.fn(() => {
      made.travel.walkStarted();
      return null;
    });
    return made;
  }

  it('refuses a press it did not agree to, saying the portal, and walks nothing', () => {
    const { travel: moving, parts, notices } = standing();
    expect(moving.walkPlan(byVortex)).toEqual({ refused: refusal });
    expect(notices).toContain(refusal);
    expect(parts.walker.start).not.toHaveBeenCalled();
  });

  it('walks the same way once the press agreed to its portal', () => {
    const { travel: moving, parts } = standing();
    const portals = portalsUnagreed(byVortex, config.movement, new Set(), undefined);
    expect(moving.walkPlan(agreedTo(byVortex, portals))).toEqual({ started: true });
    expect(parts.walker.start).toHaveBeenCalledTimes(1);
  });

  it('walks it unasked through a vortex used and remembered', () => {
    const pass = { room: '7/5', say: 'go vortex', lands: '3/1' };
    const passed = { ...config, movement: { ...config.movement, portalsWithoutAsking: [pass] } };
    expect(standing(passed).travel.walkPlan(byVortex)).toEqual({ started: true });
  });

  it("refuses a remote's @goto through it, and walks a macro's", () => {
    const remote = standing();
    expect(remote.travel.walkChosen(byVortex, false, 'remote')).toBe(
      t('session.walk.portalAskRemote', {
        destination: '3/2',
        portalList: t('session.walk.portalOne', { say: 'go vortex', step: 1 })
      })
    );
    expect(remote.parts.walker.start).not.toHaveBeenCalled();
    const macro = standing();
    expect(macro.travel.walkChosen(byVortex)).toBeNull();
    expect(macro.parts.walker.start).toHaveBeenCalledTimes(1);
  });

  it('refuses a collect-then-walk it did not agree to', () => {
    const { travel: moving } = standing();
    expect(moving.collectThenWalk([{ id: 1, name: 'key' }], byVortex)).toBe(refusal);
  });
});

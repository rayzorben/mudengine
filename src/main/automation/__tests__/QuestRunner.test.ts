import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { QuestRunner, type QuestRunPlanner } from '../QuestRunner';
import { CommandQueue } from '../CommandQueue';
import { MemberCounters } from '../MemberCounters';
import { PartyStoppers } from '../PartyStoppers';
import { tuning } from '../../app/tuning';
import { t } from '../../app/i18n';
import { personStop } from '../personStop';
import { ANY, composes } from '../../app/copyMatch';
import { DEFAULT_CONFIG, type AutomationConfig } from '../../../shared/config';
import { EMPTY_CHARACTER, partyMember, type CharacterState } from '../../../shared/character';
import { parseRemoteReply } from '../../../shared/remotes';
import type { SafetyDecision } from '../../../shared/automation';
import type {
  PlanItem,
  PlanStep,
  Quest,
  QuestPlan,
  QuestRunProgress,
  QuestWatched
} from '../../../shared/quests';
import type { Route } from '../../../shared/world';
import { noticeLog, type NoticeLog } from './noticeLog';
import { recordOffers, type Offered } from './offered';

const automation: AutomationConfig = {
  ...DEFAULT_CONFIG.automation,
  enabled: true,
  // Wide enough that a dozen tries of one roll are never held for a prompt.
  pacing: { window: 64, minGapMs: 0, ackTimeoutMs: 1000 }
};

/*
 * One chain of two steps: ask the sage for `hello` at 1/2 (rank 0 → 1), then
 * carry a torch to the smith at 1/3 and say `forge` (rank 1 → 2). The second
 * step rolls, as the red book does, so it is the one asked again.
 */
const QUEST: Quest = {
  id: 134,
  name: 'TestQuest',
  steps: [
    {
      block: 10,
      who: 'Sage',
      room: '1/2',
      say: ['hello'],
      needs: [],
      takes: [],
      gives: [],
      from: 0,
      to: 1
    },
    {
      block: 11,
      who: 'Smith',
      room: '1/3',
      say: ['forge'],
      needs: [
        { kind: 'carry', item: 55, name: 'torch' },
        { kind: 'roll', stat: 'intellect', value: 30 }
      ],
      takes: [{ id: 55, name: 'torch' }],
      gives: [],
      from: 1,
      to: 2
    }
  ]
};

const STEP_ONE: PlanStep = {
  block: 10,
  to: 1,
  act: { verb: 'ask', who: 'Sage', say: 'hello' },
  items: [],
  at: { room: '1/2', place: 'Middle Road' },
  reachable: true,
  moves: 1,
  snags: []
};

const STEP_TWO: PlanStep = {
  block: 11,
  to: 2,
  act: { verb: 'ask', who: 'Smith', say: 'forge' },
  items: [
    {
      id: 55,
      name: 'torch',
      held: false,
      hand: true,
      source: {
        how: 'buy',
        shops: ['General Store'],
        at: { room: '1/4', place: 'General Store' },
        detour: 2
      }
    }
  ],
  at: { room: '1/3', place: 'Forge' },
  reachable: true,
  moves: 1,
  snags: []
};

const plan = (...steps: PlanStep[]): QuestPlan => ({
  block: steps.at(-1)?.block ?? 10,
  to: steps.at(-1)?.to ?? null,
  from: '1/1',
  fromRank: null,
  stated: false,
  steps,
  reachable: true,
  moves: steps.length
});

const ROUTE: Route = {
  steps: [{ from: '1/1', to: '1/2' }] as unknown as Route['steps'],
  cost: 1,
  blocked: false
} as Route;

/** In the realm, placed, with a listed pack holding what `items` names. */
function inRealm(items: string[] = [], over: Partial<CharacterState> = {}): CharacterState {
  const base = structuredClone(EMPTY_CHARACTER);
  return {
    ...base,
    phase: 'in-game',
    room: {
      ...base.room,
      map: 1,
      number: 1,
      name: 'Shore',
      occupants: []
    },
    inventory: {
      ...base.inventory,
      listedAt: 1,
      rows: [],
      items: items.map((name) => ({ name })) as CharacterState['inventory']['items']
    },
    ...over
  };
}

/** The same character with `who` standing in the room. */
function withHere(state: CharacterState, room: string, who: string[] = []): CharacterState {
  const [map, number] = room.split('/').map(Number);
  return {
    ...state,
    room: {
      ...state.room,
      map: map!,
      number: number!,
      occupants: who.map((name) => ({
        name,
        kind: 'mob' as const
      })) as CharacterState['room']['occupants']
    }
  };
}

/** An `abil` listing naming the counter at `rank`, read at `at`. */
function listed(state: CharacterState, rank: number, at: number): CharacterState {
  return { ...state, abilities: { sums: { 134: rank }, complete: true, at } };
}

let sent: string[];
let notices: string[];
let log: NoticeLog;
let offers: Offered;
let decisions: SafetyDecision[];
let published: QuestRunProgress[];
let queue: CommandQueue;
let here: string | null;
let walked: Route[];
let bought: string[];
let buying: boolean;
let restock: PlanItem | null;
let fighting: string[];
let said: string[];
let watched: QuestWatched;
let warding: boolean[];
let combat: boolean;
let clock: number;
/** Every telepath to a party member, as `/<who> @<word> <argument>`. */
let telepaths: string[];
let stoppers: PartyStoppers;
let counters: MemberCounters;
/** Whether the members run another client, whose counters nobody can read. */
let otherClient: boolean;

const planner = (over: Partial<QuestRunPlanner> = {}): QuestRunPlanner => ({
  here: () => here,
  pace: () => 'walking',
  printsCounters: () => true,
  routeTo: () => ROUTE,
  walk: (route) => {
    walked.push(route);
    return null;
  },
  stopWalking: () => {},
  moveInFlight: () => false,
  walking: () => false,
  busy: () => false,
  looping: () => false,
  hold: () => {},
  release: () => {},
  buy: (row) => {
    bought.push(row.name);
    buying = true;
    return null;
  },
  buying: () => buying,
  restock: () => restock,
  hunt: () => null,
  hunting: () => false,
  abandonErrands: () => {},
  fightFor: (mob) => void fighting.push(mob),
  stopFighting: () => {},
  switches: {
    on: () => combat,
    set: (_name, on) => {
      combat = on;
    }
  },
  warding: (on) => void warding.push(on),
  said: (command) => void said.push(command),
  watched: () => watched,
  partyRemotes: () => ({
    stoppers,
    counters,
    ask: (who, name, _state, argument) => {
      telepaths.push(`/${who} @${name} ${argument ?? ''}`);
      return true;
    }
  }),
  ...over
});

/** The same character leading `members`, all joined. */
function leading(state: CharacterState, members: string[], following: string | null = null) {
  return {
    ...state,
    name: 'Vaelor',
    party: {
      ...state.party,
      following,
      members: ['Vaelor', ...members].map((name) => partyMember(name, { health: 1 }))
    }
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  restock = null;
  sent = [];
  log = noticeLog();
  notices = log.notices;
  decisions = [];
  published = [];
  walked = [];
  bought = [];
  buying = false;
  fighting = [];
  said = [];
  watched = {};
  warding = [];
  combat = true;
  telepaths = [];
  here = '1/1';
  // The runner's clock and the queue's `Date.now()` have to agree, or every
  // intent the runner stamps with an expiry is dropped as already stale.
  clock = Date.now();
  queue = new CommandQueue(automation, { send: (command) => sent.push(command) });
  offers = recordOffers(queue);
  otherClient = true;
  counters = new MemberCounters(
    () => otherClient,
    () => clock
  );
  stoppers = new PartyStoppers(
    {
      ask: (who, name, argument) => {
        telepaths.push(`/${who} @${name} ${argument ?? ''}`);
        return true;
      },
      runsThisClient: () => false
    },
    () => clock
  );
});

afterEach(() => {
  queue.dispose();
  vi.useRealTimers();
});

const make = (
  over: Partial<QuestRunPlanner> = {},
  enabled = true,
  on = true,
  rollTries = DEFAULT_CONFIG.automation.quests.rollTries
): QuestRunner =>
  new QuestRunner(
    { ...DEFAULT_CONFIG.automation.quests, enabled: on, rollTries },
    enabled,
    queue,
    planner(over),
    {
      notice: log.notice,
      decided: (decision) => decisions.push(decision),
      progress: (progress) => published.push(progress)
    },
    () => clock
  );

const drain = (): void => void vi.advanceTimersByTime(500);

/** A reason as the held notice says it: the notice closes the sentence itself. */
const unclosed = (why: string): string => why.replace(/\.$/, '');
/** The notice a setback says, built from the same copy the runner reads. */
const heldUp = (why: string, tries = 1): string =>
  t('automation.quests.heldUp', {
    why: unclosed(why),
    tries,
    max: tuning().quests.setbacks,
    seconds: Math.round(tuning().quests.retryMs / 1000)
  });
const refusedWith = (why: string): string => t('automation.quests.refused', { why });

describe('running a quest plan', () => {
  it('refuses while the switch is off, and names it', () => {
    const runner = make({}, true, false);
    const refused = runner.start(plan(STEP_ONE), QUEST, inRealm());
    expect(refused).toBe(t('automation.quests.refusalSwitchedOff'));
    expect(runner.running).toBe(false);
    expect(decisions.at(-1)?.acted).toBe(false);
  });

  it('walks to the step, asks, reads the counter back, and finishes', () => {
    const runner = make();
    expect(runner.start(plan(STEP_ONE), QUEST, inRealm())).toBeNull();
    // Not at the sage yet: a leg is walked first.
    expect(walked).toHaveLength(1);
    expect(runner.progress.phase).toBe('walking');

    here = '1/2';
    const atSage = withHere(inRealm(), '1/2', ['Sage']);
    runner.onWalkEnded(true, null, atSage);
    drain();
    // The ask goes out with the room's own spelling, and the book is told.
    expect(sent).toContain('ask Sage hello');
    expect(offers.decisionOf('ask Sage hello')).toBe('quest-run');
    expect(log.kinds.length).toBeGreaterThan(0);
    expect(log.kinds.every((kind) => kind === 'quest-run')).toBe(true);
    expect(said).toEqual(['ask Sage hello']);
    expect(runner.progress.phase).toBe('confirming');
    // Then the counter is asked for, once.
    runner.onCharacter(atSage);
    drain();
    expect(sent.filter((command) => command === 'abil')).toHaveLength(1);

    // A listing older than the act settles nothing; a newer one at the rank does.
    runner.onCharacter(listed(atSage, 1, clock - 10));
    expect(runner.running).toBe(true);
    clock += 100;
    runner.onCharacter(listed(atSage, 1, clock));
    expect(runner.running).toBe(false);
    expect(runner.progress.status).toBe('done');
    expect(published.at(-1)?.steps).toEqual([
      {
        block: 10,
        state: 'done',
        words: t('cards.quests.step.ask', { who: 'Sage', word: 'hello' })
      }
    ]);
  });

  /*
   * The reported night (2026-09-22, `logs/2026-09-21_23-47-38_festus.mudcap.jsonl`
   * t=2818844): a rest-next-door step-back was still unanswered when the run
   * asked for its next leg, `Walker.start` refused for that one moment, and
   * the whole quest ended on it. Festus then stood in a corridor until
   * morning. A refusal about *this instant* holds the run, never ends it.
   */
  it('holds the run when the walker refuses for a move in flight, and tries again', () => {
    let refusal: string | null = 'a move is already on the way';
    const runner = make({
      walk: (route) => {
        if (refusal !== null) return refusal;
        walked.push(route);
        return null;
      }
    });
    expect(runner.start(plan(STEP_ONE), QUEST, inRealm())).toBeNull();
    expect(runner.running).toBe(true);
    expect(runner.progress.phase).toBe('held');
    expect(notices.at(-1)).toBe(
      heldUp(
        t('automation.quests.refusalNoRoute', {
          room: STEP_ONE.at!.place!,
          why: 'a move is already on the way'
        })
      )
    );
    expect(walked).toHaveLength(0);

    // Not a moment sooner than the clock says.
    clock += tuning().quests.retryMs - 1;
    runner.onCharacter(inRealm());
    expect(walked).toHaveLength(0);

    refusal = null;
    clock += 2;
    runner.onCharacter(inRealm());
    expect(walked).toHaveLength(1);
    expect(runner.progress.phase).toBe('walking');
  });

  it('gives up only after the setbacks run out, and says how many', () => {
    const runner = make({ walk: () => 'a move is already on the way' });
    expect(runner.start(plan(STEP_ONE), QUEST, inRealm())).toBeNull();
    for (let tries = 0; tries < tuning().quests.setbacks + 1; tries += 1) {
      clock += tuning().quests.retryMs + 1;
      runner.onCharacter(inRealm());
    }
    expect(runner.running).toBe(false);
    expect(runner.progress.status).toBe('stopped');
    expect(runner.progress.reason).toBe(
      refusedWith(
        t('automation.quests.refusalGaveUp', {
          why: t('automation.quests.refusalNoRoute', {
            room: STEP_ONE.at!.place!,
            why: 'a move is already on the way'
          }),
          tries: tuning().quests.setbacks
        })
      )
    );
  });

  /*
   * `maxLegs` is there for a way that will not work. A corridor of saracens
   * is a way that is *busy*, and six interruptions in one used to end a
   * quest that was getting there fine.
   */
  it('does not spend the leg budget on a fight', () => {
    const runner = make();
    expect(runner.start(plan(STEP_ONE), QUEST, inRealm())).toBeNull();
    const fighting = {
      ...inRealm(),
      inCombat: true
    } as CharacterState;
    for (let round = 0; round < tuning().quests.maxLegs + 4; round += 1) {
      runner.onWalkEnded(false, null, fighting);
      expect(runner.progress.phase).toBe('walking');
      clock += 1000;
      runner.onCharacter(inRealm());
    }
    expect(runner.running).toBe(true);
    expect(walked.length).toBeGreaterThan(tuning().quests.maxLegs);
  });

  /*
   * The other half of the same night: `Supplies` considers the stock list
   * only while a lap runs, so a quest run never filled it and Festus reached
   * the saracens with no torch. The run asks per step, and the planner says
   * whether this leg is where it is worth the detour.
   */
  it('fills the stock list on the leg the planner names, and is done at its floor', () => {
    restock = {
      id: 55,
      name: 'torch',
      held: false,
      hand: false,
      count: 6,
      stock: 3,
      source: { how: 'buy', shops: ['General Store'], at: { room: '1/4' }, detour: 0 }
    };
    const runner = make();
    expect(runner.start(plan(STEP_ONE), QUEST, inRealm())).toBeNull();
    expect(bought).toEqual(['torch']);
    expect(notices).toContain(t('automation.quests.stockingUp', { item: 'torch', nth: 1 }));
    expect(walked).toHaveLength(0);

    // The counter had four of them, not six. The floor is what mattered.
    buying = false;
    runner.onCharacter(inRealm(['torch', 'torch', 'torch', 'torch']));
    expect(runner.running).toBe(true);
    expect(walked).toHaveLength(1);
    // And it is asked once for the step, not once per status line.
    runner.onCharacter(inRealm(['torch', 'torch', 'torch', 'torch']));
    expect(bought).toEqual(['torch']);
  });

  /*
   * Review, 2026-09-22: `Walker.stop` raises `ended` synchronously, so a
   * stall that stopped the walker while the phase was still `walking` was
   * read back as a leg to plan again — a second walk under a run that had
   * just announced it was held. The phase moves first.
   */
  it('does not start a second leg when it stops a stalled walk', () => {
    let walking = false;
    const runner = make({
      walk: (route) => {
        walked.push(route);
        walking = true;
        return null;
      },
      walking: () => walking,
      stopWalking: () => {
        walking = false;
        // The walker reports its ending inside the call, as it really does.
        runner.onWalkEnded(false, 'the walk stopped', inRealm());
      }
    });
    expect(runner.start(plan(STEP_ONE), QUEST, inRealm())).toBeNull();
    expect(walked).toHaveLength(1);
    clock += tuning().quests.waitForMs + 1;
    runner.onCharacter(inRealm());
    expect(runner.progress.phase).toBe('held');
    expect(walked).toHaveLength(1);
  });

  it('times the leg from the last room reached, not from its start', () => {
    let walking = false;
    const runner = make({
      walk: (route) => {
        walked.push(route);
        walking = true;
        return null;
      },
      walking: () => walking
    });
    expect(runner.start(plan(STEP_ONE), QUEST, inRealm())).toBeNull();
    // Nine minutes of walking, a room at a time: never stalled.
    for (let room = 2; room < 20; room += 1) {
      clock += tuning().quests.waitForMs / 2;
      here = `1/${room}`;
      runner.onCharacter(inRealm());
      expect(runner.progress.phase).toBe('walking');
    }
    // Standing in one room past the bound is.
    clock += tuning().quests.waitForMs + 1;
    runner.onCharacter(inRealm());
    expect(runner.progress.phase).toBe('held');
  });

  it('hears the player stop the walk while a shopping errand has the character', () => {
    restock = {
      id: 55,
      name: 'torch',
      held: false,
      hand: false,
      count: 6,
      stock: 3,
      source: { how: 'buy', shops: ['General Store'], at: { room: '1/4' }, detour: 0 }
    };
    const runner = make();
    expect(runner.start(plan(STEP_ONE), QUEST, inRealm())).toBeNull();
    expect(bought).toEqual(['torch']);
    runner.onWalkEnded(false, t('session.walk.stoppedByPlayer'), inRealm());
    expect(runner.running).toBe(false);
    expect(runner.progress.reason).toBe(
      t('automation.quests.abandoned', { why: t('automation.quests.whyStopped') })
    );
  });

  /* Todo 15: another player's `@stop` ends it the same way, named. */
  it('hears another player stop the walk too', () => {
    const runner = make();
    expect(runner.start(plan(STEP_ONE), QUEST, inRealm())).toBeNull();
    runner.onWalkEnded(false, personStop('Brackle'), inRealm());
    expect(runner.running).toBe(false);
    expect(runner.progress.reason).toBe(
      t('automation.quests.abandoned', { why: personStop('Brackle') })
    );
  });

  /*
   * A top-up is the one row the quest does not want. A counter with nothing
   * on the shelf used to cost the run its whole setback budget and then the
   * quest itself.
   */
  it('carries on when the counter cannot fill a stock row', () => {
    restock = {
      id: 55,
      name: 'torch',
      held: false,
      hand: false,
      count: 6,
      stock: 3,
      source: { how: 'buy', shops: ['General Store'], at: { room: '1/4' }, detour: 0 }
    };
    const runner = make();
    expect(runner.start(plan(STEP_ONE), QUEST, inRealm())).toBeNull();
    buying = false;
    restock = null;
    runner.onCharacter(inRealm());
    expect(runner.running).toBe(true);
    expect(notices).toContain(t('automation.quests.stockUnfilled', { item: 'torch' }));
    expect(walked).toHaveLength(1);
  });

  it('stands the monster it cannot fight down instead of waiting on it for ever', () => {
    const runner = make();
    here = '1/2';
    const atOrc = withHere(inRealm(), '1/2', ['Sage']);
    expect(
      runner.start(
        plan({ ...STEP_ONE, act: { verb: 'kill', mob: 'orc' } } as PlanStep),
        { ...QUEST, steps: [{ ...QUEST.steps[0]!, who: undefined, kill: 'orc' }] } as Quest,
        atOrc
      )
    ).toBeNull();
    const present = withHere(inRealm(), '1/2', ['orc']);
    runner.onCharacter(present);
    expect(runner.progress.phase).toBe('acting');
    clock += tuning().quests.waitForMs + 1;
    runner.onCharacter(present);
    expect(runner.progress.phase).toBe('held');
    expect(notices.at(-1)).toBe(
      heldUp(t('automation.quests.refusalMobNotFought', { mob: 'orc', nth: 1 }))
    );
  });

  /*
   * A kill step with auto-combat off turns it on for the fight and off again
   * once the monster is dead (Ray, 2026-12-23).
   */
  describe('a kill step with auto-combat off', () => {
    const KILL = { ...STEP_ONE, act: { verb: 'kill', mob: 'orc' } } as PlanStep;
    const KILL_QUEST = {
      ...QUEST,
      steps: [{ ...QUEST.steps[0]!, who: undefined, kill: 'orc' }, ...QUEST.steps.slice(1)]
    } as Quest;
    const onFor = t('automation.quests.combatOnFor', { mob: 'orc' });
    const offAfter = t('automation.quests.combatOffAfter');
    const atOrc = (): CharacterState => withHere(inRealm(), '1/2', ['orc']);
    const orcDead = (): void => {
      watched = { [QUEST.id]: { to: QUEST.steps[0]!.to! } } as unknown as QuestWatched;
    };

    beforeEach(() => {
      combat = false;
    });

    /** A run standing at the orc with the switch turned on for it. */
    function fightingTheOrc(): QuestRunner {
      here = '1/2';
      const runner = make();
      expect(runner.start(plan(KILL), KILL_QUEST, atOrc())).toBeNull();
      expect(combat).toBe(true);
      expect(fighting).toEqual(['orc']);
      expect(notices).toContain(onFor);
      return runner;
    }

    it('is left off on the way there', () => {
      here = '1/1';
      const runner = make();
      expect(runner.start(plan(KILL), KILL_QUEST, inRealm())).toBeNull();
      expect(walked).toHaveLength(1);
      expect(combat).toBe(false);
    });

    it('turns it on for the fight and off once the monster is dead', () => {
      const runner = fightingTheOrc();
      runner.onCharacter(atOrc());
      expect(combat).toBe(true);
      orcDead();
      runner.onCharacter(withHere(inRealm(), '1/2', []));
      expect(combat).toBe(false);
      expect(notices.filter((said) => said === offAfter)).toHaveLength(1);
      expect(runner.progress.phase).toBe('confirming');
    });

    it('keeps it on while others still attack, for a bounded time', () => {
      const runner = fightingTheOrc();
      orcDead();
      const swarmed = { ...withHere(inRealm(), '1/2', ['rat']), inCombat: true };
      runner.onCharacter(swarmed);
      runner.onCharacter(swarmed);
      expect(runner.progress.phase).toBe('confirming');
      expect(combat).toBe(true);
      clock += tuning().quests.waitForMs + 1;
      runner.onCharacter(swarmed);
      expect(combat).toBe(false);
    });

    it('is off again for the walk back to a monster it was moved away from', () => {
      const runner = fightingTheOrc();
      here = '1/1';
      clock += tuning().quests.waitForMs + 1;
      runner.onCharacter(inRealm());
      expect(runner.progress.phase).toBe('held');
      clock += tuning().quests.retryMs + 1;
      runner.onCharacter(inRealm());
      expect(walked).toHaveLength(1);
      expect(combat).toBe(false);
    });

    it('is off again when the run is stopped', () => {
      fightingTheOrc().stop('enough');
      expect(combat).toBe(false);
      expect(notices).toContain(offAfter);
    });

    it('is left to the dial on a reset', () => {
      fightingTheOrc().reset();
      expect(combat).toBe(true);
      expect(notices).not.toContain(offAfter);
    });

    it("stops the run on the player's own Off, and leaves it off", () => {
      const runner = fightingTheOrc();
      combat = false;
      runner.onCharacter(atOrc());
      expect(runner.running).toBe(false);
      expect(combat).toBe(false);
      expect(decisions.at(-1)?.refused).toBe(
        t('automation.quests.refusalCombatOff', { mob: 'orc' })
      );
    });

    it("stops on the player's Off in a fight that began with it on", () => {
      combat = true;
      here = '1/2';
      const runner = make();
      expect(runner.start(plan(KILL), KILL_QUEST, atOrc())).toBeNull();
      expect(fighting).toEqual(['orc']);
      combat = false;
      runner.onCharacter(atOrc());
      expect(runner.running).toBe(false);
      expect(combat).toBe(false);
      expect(notices).not.toContain(onFor);
    });

    it("stops on the player's Off pressed while the run is held up", () => {
      const runner = fightingTheOrc();
      here = '1/1';
      clock += tuning().quests.waitForMs + 1;
      runner.onCharacter(inRealm());
      expect(runner.progress.phase).toBe('held');
      combat = false;
      clock += tuning().quests.retryMs + 1;
      runner.onCharacter(inRealm());
      expect(runner.running).toBe(false);
      expect(walked).toEqual([]);
      expect(combat).toBe(false);
    });

    it('waits for a hunt to give back its own auto-combat before turning it on', () => {
      combat = true;
      here = '1/2';
      let hunting = true;
      const runner = make({ hunting: () => hunting });
      expect(runner.start(plan(KILL), KILL_QUEST, atOrc())).toBeNull();
      expect(fighting).toEqual([]);
      hunting = false;
      combat = false;
      runner.onCharacter(atOrc());
      expect(runner.running).toBe(true);
      expect(combat).toBe(true);
      expect(fighting).toEqual(['orc']);
    });

    it('is never touched where the player has it on', () => {
      combat = true;
      here = '1/2';
      const runner = make();
      expect(runner.start(plan(KILL), KILL_QUEST, atOrc())).toBeNull();
      orcDead();
      runner.onCharacter(withHere(inRealm(), '1/2', []));
      expect(runner.progress.phase).toBe('confirming');
      expect(combat).toBe(true);
      expect(notices).not.toContain(onFor);
    });
  });

  /*
   * Yang's saracen head (2026-12-10): the errand's refusal is a sentence of
   * its own, and the held notice closed it with a second full stop.
   */
  it('holds a hunt the errand refuses, and closes the sentence once', () => {
    const why = t('automation.collect.refusalNoSource');
    const runner = make({ hunt: () => why });
    const head: PlanStep = {
      ...STEP_ONE,
      items: [
        { id: 77, name: 'head', held: false, hand: true, source: { how: 'kill', mob: 'orc' } }
      ]
    };
    expect(runner.start(plan(head), QUEST, inRealm())).toBeNull();
    expect(runner.progress.phase).toBe('held');
    expect(why.endsWith('.')).toBe(true);
    expect(notices.at(-1)).toBe(
      heldUp(t('automation.quests.refusalNotHunted', { item: 'head', why }))
    );
    expect(notices.at(-1)).not.toContain('..');
  });

  /*
   * The reported run (2026-09-21): the plan bought a waterskin against the
   * desert and `useWards` was off in the profile, so nothing would have
   * drunk it. A plan that bought a ward lends the switch for the run, and
   * every ending gives it back; a plan that bought none lends nothing.
   */
  it('lends the wards for a run whose plan bought one, and gives them back', () => {
    const skin: PlanStep = {
      ...STEP_TWO,
      items: [
        {
          id: 283,
          name: 'waterskin',
          held: false,
          hand: false,
          source: { how: 'buy', shops: ['General Store'], at: { room: '1/4' }, detour: 0 },
          count: 2,
          stops: 'desert spell'
        }
      ]
    };
    const runner = make();
    expect(runner.start(plan(skin), QUEST, inRealm())).toBeNull();
    expect(warding).toEqual([true]);
    runner.stop('enough');
    expect(warding).toEqual([true, false]);

    warding = [];
    const plain = make();
    plain.start(plan(STEP_ONE), QUEST, inRealm());
    plain.stop('enough');
    expect(warding).toEqual([false]);
  });

  it('stops out loud when the counter did not move on a step that does not roll', () => {
    const runner = make();
    here = '1/2';
    const atSage = withHere(inRealm(), '1/2', ['Sage']);
    runner.start(plan(STEP_ONE), QUEST, atSage);
    drain();
    expect(sent).toContain('ask Sage hello');
    clock += 100;
    runner.onCharacter(listed(atSage, 0, clock));
    expect(runner.running).toBe(false);
    expect(runner.progress.status).toBe('stopped');
    const unmoved = t('automation.quests.refusalCounterUnmoved', { nth: 1, rank: 0, to: 1 });
    expect(runner.progress.reason).toBe(refusedWith(unmoved));
    expect(decisions.at(-1)?.refused).toBe(unmoved);
  });

  /*
   * The Dao Lord's books (2026-10-04, `logs/2026-10-04_20-37-18_festus.mudcap.jsonl`
   * t=291782): the blue book (rank 5 to 6) and the red one (6 to 7) are one
   * block. Found by block alone, the red book's row read as rank 6, a run at
   * rank 6 skipped it, and the waterskin bought on its leg went with it.
   */
  it('tells two steps of one block apart by the rank they reach', () => {
    const books: Quest = {
      ...QUEST,
      steps: [QUEST.steps[0]!, { ...QUEST.steps[1]!, block: 10, needs: [], takes: [] }]
    };
    const red: PlanStep = { ...STEP_TWO, block: 10, items: [] };
    const runner = make();
    runner.start(plan(red), books, listed(inRealm(), 1, clock));
    expect(runner.running).toBe(true);
    expect(walked).toHaveLength(1);
    expect(runner.progress.steps.map((step) => step.state)).toEqual(['now']);
  });

  // At the shipped count and at the setting's own: `quests.rollTries` is the bound.
  it.each([DEFAULT_CONFIG.automation.quests.rollTries, 2])(
    'buys what the step wants first, then asks again while the roll fails, %i tries at most',
    (tries) => {
      const runner = make({}, true, true, tries);
      here = '1/3';
      const atSmith = withHere(
        inRealm([], { abilities: { sums: { 134: 1 }, complete: true, at: 1 } }),
        '1/3',
        ['Smith']
      );
      runner.start(plan(STEP_TWO), QUEST, atSmith);
      // The torch is bought through the shopping errand before anything is said.
      expect(bought).toEqual(['torch']);
      expect(runner.progress.phase).toBe('fetching');
      expect(sent).not.toContain('ask Smith forge');

      // The pack holds it: the act goes out.
      buying = false;
      const holding = withHere(
        inRealm(['torch'], { abilities: { sums: { 134: 1 }, complete: true, at: 1 } }),
        '1/3',
        ['Smith']
      );
      runner.onCharacter(holding);
      drain();
      expect(sent.filter((command) => command === 'ask Smith forge')).toHaveLength(1);

      // The roll fails: each newer listing at the old rank asks again, up to the bound.
      for (let attempt = 1; attempt < tries; attempt += 1) {
        clock += 100;
        runner.onCharacter(listed(holding, 1, clock));
        drain();
        expect(runner.running).toBe(true);
        expect(sent.filter((command) => command === 'ask Smith forge')).toHaveLength(attempt + 1);
        expect(runner.progress.tries).toBe(attempt);
      }
      clock += 100;
      runner.onCharacter(listed(holding, 1, clock));
      expect(runner.running).toBe(false);
      expect(runner.progress.reason).toBe(
        refusedWith(t('automation.quests.refusalRollFailed', { nth: 1, tries }))
      );
    }
  );

  it('asks a script for an item the plan says is handed over, and reads the pack for it', () => {
    const step: PlanStep = {
      ...STEP_ONE,
      items: [
        {
          id: 77,
          name: 'heavy box',
          held: false,
          hand: true,
          source: { how: 'ask', who: 'Tolgard', say: 'favour', at: { room: '1/2', place: 'Hall' } }
        }
      ]
    };
    const runner = make();
    here = '1/2';
    const hall = withHere(inRealm(), '1/2', ['Master Trader Tolgard', 'Sage']);
    runner.start(plan(step), QUEST, hall);
    drain();
    // The handover first, spelled as the room lists him, and nothing else yet.
    expect(sent).toEqual(['ask Master Trader Tolgard favour']);
    expect(runner.progress.phase).toBe('fetching');
    expect(runner.progress.detail).toBe(
      t('automation.quests.detailFetching', { item: 'heavy box' })
    );
    // The script's `giveitem` names nothing on the wire, so the pack is asked
    // for once the ask has gone out — nothing is concluded from silence.
    runner.onCharacter(hall);
    drain();
    expect(sent).toEqual(['ask Master Trader Tolgard favour', 'inventory']);
    // The listing answering it holds the box: on to the act.
    runner.noteListing('inventory');
    runner.onCharacter(withHere(inRealm(['heavy box']), '1/2', ['Master Trader Tolgard', 'Sage']));
    drain();
    expect(sent).toContain('ask Sage hello');
  });

  /*
   * Festus, 2026-09-23: Tolgard said *gives it to you*, the reply window ran
   * out with no listing asked for, and the run said the pack did not gain the
   * box and asked again. The next `i` showed it. Neither the window nor an
   * older listing is the answer; a listing asked for after the ask is.
   */
  it('never says the pack did not gain a handover without listing it first', () => {
    const step: PlanStep = {
      ...STEP_ONE,
      items: [
        {
          id: 77,
          name: 'heavy box',
          held: false,
          hand: true,
          source: { how: 'ask', who: 'Tolgard', say: 'favour', at: { room: '1/2', place: 'Hall' } }
        }
      ]
    };
    const runner = make();
    here = '1/2';
    const hall = withHere(inRealm(), '1/2', ['Master Trader Tolgard', 'Sage']);
    runner.start(plan(step), QUEST, hall);
    drain();
    runner.onCharacter(hall);
    drain();
    expect(sent.filter((command) => command === 'inventory')).toHaveLength(1);
    // The window passes with the listing unanswered: asked again, not concluded.
    clock += tuning().quests.replyMs + 1;
    runner.onCharacter(hall);
    drain();
    expect(sent.filter((command) => command === 'inventory')).toHaveLength(2);
    expect(runner.progress.phase).toBe('fetching');
    // No setback over this handover, whatever the item or the count.
    const handoverSetback = composes('automation.quests.heldUp', {
      why: unclosed(t('automation.quests.refusalHandoverUnanswered', { item: ANY }))
    });
    expect(notices.filter(handoverSetback)).toEqual([]);
    // Somebody else's `i`, sent before the ask and answered after the run's
    // own went out, lists the pack as it was: not the answer.
    runner.noteListing('i');
    runner.onCharacter(hall);
    expect(runner.progress.phase).toBe('fetching');
    // The run's own listing, without the box: now it is a setback.
    runner.noteListing('inventory');
    runner.onCharacter(hall);
    expect(runner.progress.phase).toBe('held');
    // The same matcher finds it once it is said (the positive control).
    expect(notices.filter(handoverSetback)).toEqual([
      heldUp(t('automation.quests.refusalHandoverUnanswered', { item: 'heavy box' }))
    ]);
  });

  it('is put down by the player, walk and errands with it', () => {
    let stoppedWith: string | null = null;
    const runner = make({ stopWalking: (reason) => void (stoppedWith = reason) });
    runner.start(plan(STEP_ONE), QUEST, inRealm());
    expect(runner.running).toBe(true);
    runner.stop('you asked it to');
    expect(stoppedWith).toBe('you asked it to');
    expect(runner.running).toBe(false);
    expect(runner.progress.status).toBe('stopped');
    expect(notices.at(-1)).toBe(t('automation.quests.abandoned', { why: 'you asked it to' }));
  });

  it('names the run and each step for the banner, in the words the plan rows use', () => {
    const runner = make();
    const kill: PlanStep = { ...STEP_TWO, block: 12, act: { verb: 'kill', mob: 'orc' }, items: [] };
    const untraced: PlanStep = { ...STEP_TWO, block: 13, act: null, items: [] };
    expect(runner.start(plan(STEP_ONE, kill, untraced), QUEST, inRealm())).toBeNull();
    const progress = runner.progress;
    expect(progress.name).toBe('TestQuest');
    // The rank the plan was asked for, off the plan itself: a block holds
    // several steps, so the block alone does not say which rank.
    expect(progress.block).toBe(13);
    expect(progress.to).toBe(2);
    expect(progress.steps.map((step) => step.words)).toEqual([
      t('cards.quests.step.ask', { who: 'Sage', word: 'hello' }),
      t('cards.quests.step.kill', { who: 'orc' }),
      '#13'
    ]);
    expect(progress.steps.map((step) => step.state)).toEqual(['now', 'left', 'left']);
    // And a plan asked for a quest step names the rank it reaches.
    runner.stop('enough');
    const second = make();
    expect(second.start(plan(STEP_ONE), QUEST, inRealm())).toBeNull();
    expect(second.progress.to).toBe(1);
  });

  /*
   * Rayzor on Paradigm (2026-12-23, OCI `2026-12-23_02-15-04_rayzor.log`
   * 04:02:09): Martok's forge step moved GoodQuest to 12 and handed over a
   * gleaming dagger, printing nothing that names it; the run read `abil` only,
   * and the rank 13 step refused for a dagger the pack held.
   */
  it('lists the pack beside the counter after a step that hands over an item', () => {
    const giving: Quest = {
      ...QUEST,
      steps: [{ ...QUEST.steps[0]!, gives: [{ kind: 'item', id: 88, name: 'blue sword' }] }]
    };
    const runner = make();
    here = '1/2';
    const atSage = withHere(inRealm(), '1/2', ['Sage']);
    runner.start(plan(STEP_ONE), giving, atSage);
    drain();
    runner.onCharacter(atSage);
    drain();
    expect(sent).toEqual(['ask Sage hello', 'abil']);
    // The counter at the rank asks for the pack and waits for that listing.
    clock += 100;
    runner.onCharacter(listed(atSage, 1, clock));
    drain();
    expect(sent).toEqual(['ask Sage hello', 'abil', 'inventory']);
    expect(runner.running).toBe(true);
    runner.noteListing('inventory');
    runner.onCharacter(listed(withHere(inRealm(['blue sword']), '1/2', ['Sage']), 1, clock));
    expect(runner.running).toBe(false);
    expect(runner.progress.status).toBe('done');
  });

  it('finishes on the counter when the pack listing goes unanswered, and says so', () => {
    const giving: Quest = {
      ...QUEST,
      steps: [{ ...QUEST.steps[0]!, gives: [{ kind: 'item', id: 88, name: 'blue sword' }] }]
    };
    const runner = make();
    here = '1/2';
    const atSage = withHere(inRealm(), '1/2', ['Sage']);
    runner.start(plan(STEP_ONE), giving, atSage);
    drain();
    runner.onCharacter(atSage);
    drain();
    for (let ask = 0; ask <= tuning().quests.listingAsks; ask += 1) {
      clock += tuning().quests.replyMs + 1;
      runner.onCharacter(listed(atSage, 1, clock));
      drain();
    }
    expect(sent.filter((command) => command === 'inventory')).toHaveLength(
      tuning().quests.listingAsks
    );
    expect(runner.progress.status).toBe('done');
    expect(notices).toContain(t('automation.quests.stepPackUnread', { nth: 1 }));
  });

  it('reads a step without a counter off a pack listed after the act', () => {
    const giving: Quest = {
      ...QUEST,
      steps: [{ ...QUEST.steps[0]!, gives: [{ kind: 'item', id: 88, name: 'blue sword' }] }]
    };
    const runner = make({ printsCounters: () => false });
    here = '1/2';
    const atSage = withHere(inRealm(), '1/2', ['Sage']);
    runner.start(plan(STEP_ONE), giving, atSage);
    drain();
    runner.onCharacter(atSage);
    drain();
    expect(sent).toEqual(['ask Sage hello', 'inventory']);
    // Silence past the reply window is not an unmoved pack.
    clock += tuning().quests.replyMs + 1;
    runner.onCharacter(atSage);
    expect(runner.running).toBe(true);
    runner.noteListing('inventory');
    runner.onCharacter(withHere(inRealm(['blue sword']), '1/2', ['Sage']));
    expect(runner.running).toBe(false);
    expect(runner.progress.status).toBe('done');
  });

  /*
   * The reviewer's case: the player's half-typed line holds the ask in the
   * queue, and the queue pushes its deadline back for as long. A lapse the run
   * read off its own clock set back at `expiresMs`, and the queue then sent
   * the ask anyway to a run no longer watching for it.
   */
  it('reads a handover lapse off the queue, never its own clock, and takes the ask back', () => {
    const step: PlanStep = {
      ...STEP_ONE,
      items: [
        {
          id: 77,
          name: 'heavy box',
          held: false,
          hand: true,
          source: { how: 'ask', who: 'Tolgard', say: 'favour', at: { room: '1/2', place: 'Hall' } }
        }
      ]
    };
    const runner = make();
    here = '1/2';
    const hall = withHere(inRealm(), '1/2', ['Master Trader Tolgard', 'Sage']);
    queue.noteTyping(true);
    runner.start(plan(step), QUEST, hall);
    drain();
    expect(sent).toEqual([]);
    clock += tuning().quests.expiresMs + 1;
    runner.onCharacter(hall);
    expect(runner.progress.phase).toBe('fetching');
    // The line committed: the ask goes out, once, and the pack is read after it.
    queue.noteTyping(false);
    drain();
    runner.onCharacter(hall);
    drain();
    expect(sent).toEqual(['ask Master Trader Tolgard favour', 'inventory']);

    // And a lapse the queue did make is one: dropped there, set back here.
    runner.stop('again');
    sent.length = 0;
    const second = make();
    queue.noteTyping(true);
    second.start(plan(step), QUEST, hall);
    queue.cancel(() => true);
    second.onCharacter(hall);
    expect(second.progress.phase).toBe('held');
    expect(notices.at(-1)).toBe(
      heldUp(t('automation.quests.refusalHandoverUnsent', { item: 'heavy box' }))
    );
    queue.noteTyping(false);
    drain();
    expect(sent).toEqual([]);
  });

  it('takes back a queued act when the run is set back', () => {
    const runner = make({ printsCounters: () => false });
    here = '1/2';
    const giving: Quest = {
      ...QUEST,
      steps: [{ ...QUEST.steps[0]!, gives: [{ kind: 'item', id: 88, name: 'blue sword' }] }]
    };
    queue.noteTyping(true);
    runner.start(plan(STEP_ONE), giving, withHere(inRealm(), '1/2', ['Sage']));
    runner.stop('enough');
    queue.noteTyping(false);
    drain();
    expect(sent).toEqual([]);
  });

  /*
   * A step with an `adddelay` waits the delay before reading the pack, and the
   * wait for the listing is bounded from the first ask — measured from the
   * wire, a delay of a minute spent the whole bound before anything was asked.
   */
  it('asks for the pack after a long script delay rather than giving up unasked', () => {
    const giving: Quest = {
      ...QUEST,
      steps: [
        {
          ...QUEST.steps[0]!,
          delaySeconds: 60,
          gives: [{ kind: 'item', id: 88, name: 'blue sword' }]
        }
      ]
    };
    const runner = make({ printsCounters: () => false });
    here = '1/2';
    const atSage = withHere(inRealm(), '1/2', ['Sage']);
    runner.start(plan(STEP_ONE), giving, atSage);
    drain();
    expect(sent).toEqual(['ask Sage hello']);
    clock += 60_000 + 1;
    runner.onCharacter(atSage);
    drain();
    expect(sent).toEqual(['ask Sage hello', 'inventory']);
    expect(runner.progress.phase).not.toBe('held');
    runner.noteListing('inventory');
    runner.onCharacter(withHere(inRealm(['blue sword']), '1/2', ['Sage']));
    expect(runner.progress.status).toBe('done');
  });

  it('refuses a step the realm prints no counter for and that leaves no evidence', () => {
    const runner = make({ printsCounters: () => false });
    here = '1/2';
    const atSage = withHere(inRealm(), '1/2', ['Sage']);
    runner.start(plan(STEP_ONE), QUEST, atSage);
    drain();
    expect(sent).toContain('ask Sage hello');
    // Nothing watched, nothing in the pack to move: after the reply window it is said.
    clock += tuning().quests.replyMs + 1;
    runner.onCharacter(atSage);
    expect(runner.running).toBe(false);
    expect(runner.progress.reason).toBe(
      refusedWith(t('automation.quests.refusalUnwatched', { nth: 1 }))
    );
  });
});

describe('taking party members along on a quest run', () => {
  const members = ['Soul', 'Brakkle'];
  /** At the sage, leading both members. */
  const atSage = (): CharacterState => leading(withHere(inRealm(), '1/2', ['Sage']), members);
  /** At the smith with the torch, at rank 1, leading both members. */
  const atSmith = (): CharacterState =>
    leading(
      withHere(
        inRealm(['torch'], { abilities: { sums: { 134: 1 }, complete: true, at: 1 } }),
        '1/3',
        ['Smith']
      ),
      members
    );

  it('says each ask to the whole party with .@party when every member comes along', () => {
    const runner = make();
    expect(runner.start(plan(STEP_ONE), QUEST, atSage(), members)).toBeNull();
    expect(runner.progress.party).toEqual(members);
    here = '1/2';
    runner.onWalkEnded(true, null, atSage());
    drain();
    expect(sent).toEqual(['ask Sage hello', '.@party ask Sage hello']);
    expect(offers.decisionOf('.@party ask Sage hello')).toBe('quest-run');
    expect(telepaths).toEqual([]);
  });

  it('tells each picked member with @do when only some of the party comes along', () => {
    const runner = make();
    runner.start(plan(STEP_ONE), QUEST, atSage(), ['Soul']);
    here = '1/2';
    runner.onWalkEnded(true, null, atSage());
    drain();
    expect(sent).toEqual(['ask Sage hello']);
    expect(telepaths).toEqual(['/Soul @do ask Sage hello']);
  });

  it('asks each member for what the step takes, and leaves out one who lacks it', () => {
    const runner = make();
    here = '1/3';
    runner.start(plan(STEP_TWO), QUEST, atSmith(), members);
    drain();
    // Nobody acts until both have answered.
    expect(telepaths).toEqual(['/Soul @have torch', '/Brakkle @have torch']);
    expect(sent).not.toContain('ask Smith forge');

    stoppers.heard('Soul', parseRemoteReply('{yes: 1}')!);
    runner.onCharacter(atSmith());
    drain();
    expect(sent).not.toContain('ask Smith forge');

    stoppers.heard('Brakkle', parseRemoteReply('{no}')!);
    runner.onCharacter(atSmith());
    drain();
    expect(sent).toEqual(['ask Smith forge']);
    expect(telepaths.at(-1)).toBe('/Soul @do ask Smith forge');
    expect(notices).toContain(
      t('automation.quests.party.lacks', { who: 'Brakkle', item: 'torch' })
    );
  });

  /* Rayzor and Brakkle, OCI, 2026-12-27 22:42: one saracen head hunted, Brakkle left out for want of one. */
  describe('an item every member needs', () => {
    const TORCH = STEP_TWO.items[0]!;
    const party = (item: Partial<PlanItem>): QuestPlan =>
      plan({ ...STEP_TWO, items: [{ ...TORCH, copies: 3, ...item }] });
    const HUNTED: Partial<PlanItem> = {
      source: { how: 'kill', mob: 'saracen raider', at: { room: '1/4' } }
    };
    const carrying = (count: number, room = '1/3', who = ['Smith']): CharacterState =>
      leading(
        withHere(
          inRealm(Array<string>(count).fill('torch'), {
            abilities: { sums: { 134: 1 }, complete: true, at: 1 }
          }),
          room,
          who
        ),
        members
      );
    const answer = (who: string, words: string): void =>
      void stoppers.heard(who, parseRemoteReply(words)!);
    const gave = (who: string): string =>
      t('automation.quests.party.handed', { who, item: 'torch' });

    it('is hunted for each member who lacks one, then handed over at the asker', () => {
      const hunts: Array<number | undefined> = [];
      let hunting = false;
      const runner = make({
        hunt: (item) => {
          hunts.push(item.count);
          hunting = true;
          return null;
        },
        hunting: () => hunting
      });
      here = '1/3';
      runner.start(party(HUNTED), QUEST, carrying(0), members);
      expect(hunts).toEqual([undefined]);
      expect(telepaths).toEqual([]);

      // The leader's own is in the pack: the members are asked, and the errand ends.
      runner.onCharacter(carrying(1));
      hunting = false;
      expect(telepaths).toEqual(['/Soul @have torch', '/Brakkle @have torch']);
      answer('Soul', '{yes: 1}');
      answer('Brakkle', '{no}');
      runner.onCharacter(carrying(1));
      expect(hunts).toEqual([undefined, 2]);
      expect(notices).toContain(
        t('automation.quests.party.getting', { who: 'Brakkle', item: 'torch' })
      );

      hunting = false;
      runner.onCharacter(carrying(2));
      answer('Soul', '{yes: 1}');
      answer('Brakkle', '{no}');
      runner.onCharacter(carrying(2));
      drain();
      expect(sent).toEqual(['give torch to Brakkle']);

      // Nobody acts until it left the pack.
      runner.onCharacter(carrying(2));
      drain();
      expect(sent).toEqual(['give torch to Brakkle']);
      runner.onCharacter(carrying(1));
      expect(notices).toContain(gave('Brakkle'));
      runner.onCharacter(carrying(1));
      drain();
      expect(sent).toEqual(['give torch to Brakkle', 'ask Smith forge', '.@party ask Smith forge']);
    });

    it('is given again where the pack did not change, then the member is left out, said', () => {
      const runner = make();
      here = '1/3';
      runner.start(party({ source: { how: 'carried' } }), QUEST, carrying(3), members);
      const settle = (): void => {
        answer('Soul', '{yes: 1}');
        answer('Brakkle', '{no}');
        runner.onCharacter(carrying(3));
        drain();
      };
      settle();
      settle();
      const tries = tuning().quests.listingAsks;
      for (let i = 1; i <= tries; i += 1) {
        expect(sent.filter((line) => line === 'give torch to Brakkle')).toHaveLength(i);
        clock += tuning().quests.replyMs;
        vi.setSystemTime(clock);
        runner.onCharacter(carrying(3));
        drain();
      }
      expect(notices).toContain(
        t('automation.quests.party.notTaken', { who: 'Brakkle', item: 'torch' })
      );
      expect(notices).toContain(
        t('automation.quests.party.lacks', { who: 'Brakkle', item: 'torch' })
      );
      expect(sent.at(-1)).toBe('ask Smith forge');
      expect(telepaths.at(-1)).toBe('/Soul @do ask Smith forge');
    });

    it('goes on without the copies once the setbacks are spent', () => {
      const runner = make({ hunt: () => 'no way there' });
      here = '1/3';
      runner.start(party(HUNTED), QUEST, carrying(1), members);
      answer('Soul', '{yes: 1}');
      answer('Brakkle', '{no}');
      const notGot = t('automation.quests.party.notGot', { who: 'Brakkle', item: 'torch' });
      for (let i = 0; i < tuning().quests.setbacks; i += 1) {
        runner.onCharacter(carrying(1));
        expect(notices).not.toContain(notGot);
        clock += tuning().quests.retryMs;
      }
      runner.onCharacter(carrying(1));
      expect(notices).toContain(notGot);
      expect(runner.running).toBe(true);
    });

    it('is asked for by the members themselves where a script hands it over', () => {
      const runner = make();
      here = '1/4';
      const source = { how: 'ask', who: 'Keeper', say: 'torch', at: { room: '1/4' } } as const;
      const atKeeper = carrying(1, '1/4', ['Keeper']);
      runner.start(party({ source }), QUEST, atKeeper, members);
      answer('Soul', '{no}');
      answer('Brakkle', '{no}');
      runner.onCharacter(atKeeper);
      drain();
      expect(sent).toEqual(['.@party ask Keeper torch']);

      // The leader stands there through the script's delay, then has them list their packs.
      const wait = (ms: number): void => {
        clock += ms;
        vi.setSystemTime(clock);
        runner.onCharacter(atKeeper);
        drain();
      };
      runner.onCharacter(atKeeper);
      expect(walked).toEqual([]);
      wait(tuning().walk.handoverDelayMs);
      expect(sent.slice(1)).toEqual(['.@party i']);
      expect(walked).toEqual([]);
      wait(tuning().quests.replyMs);
      expect(walked).toHaveLength(1);

      // Asked again at the smith: the script gave Brakkle none, and he is left out, said.
      telepaths = [];
      here = '1/3';
      runner.onWalkEnded(true, null, carrying(1));
      expect(telepaths).toEqual(['/Soul @have torch', '/Brakkle @have torch']);
      answer('Soul', '{yes: 1}');
      answer('Brakkle', '{no}');
      runner.onCharacter(carrying(1));
      drain();
      expect(sent.at(-1)).toBe('ask Smith forge');
      expect(telepaths.at(-1)).toBe('/Soul @do ask Smith forge');
      expect(notices).toContain(
        t('automation.quests.party.lacks', { who: 'Brakkle', item: 'torch' })
      );
    });

    it('is handed over before the way in to a kill, whose death is what checks it', () => {
      const runner = make();
      const kill = { ...STEP_TWO, act: { verb: 'kill', mob: 'Enigma Lord' } } as const;
      const torch: PlanItem = { ...TORCH, copies: 2, source: { how: 'carried' } };
      here = '1/4';
      const both = carrying(2, '1/4', []);
      runner.start(plan({ ...kill, items: [torch] }), QUEST, both, members);
      for (let i = 0; i < 2; i += 1) {
        answer('Soul', '{yes: 1}');
        answer('Brakkle', '{no}');
        runner.onCharacter(both);
      }
      drain();
      expect(sent).toEqual(['give torch to Brakkle']);
      expect(walked).toEqual([]);
      runner.onCharacter(carrying(1, '1/4', []));
      runner.onCharacter(carrying(1, '1/4', []));
      expect(walked).toHaveLength(1);
    });

    it('goes on without the copies where the pack no longer goes round and has no source', () => {
      const runner = make();
      here = '1/3';
      runner.start(party({ source: { how: 'carried' } }), QUEST, carrying(1), members);
      answer('Soul', '{yes: 1}');
      answer('Brakkle', '{no}');
      runner.onCharacter(carrying(1));
      expect(runner.running).toBe(true);
      expect(notices).toContain(
        t('automation.quests.party.notGot', { who: 'Brakkle', item: 'torch' })
      );
    });

    it('is not got twice for a member still holding the one a step only checked', () => {
      const quest: Quest = {
        ...QUEST,
        steps: [
          { ...QUEST.steps[1]!, block: 12, takes: [], needs: [QUEST.steps[1]!.needs[0]!], to: 2 },
          { ...QUEST.steps[1]!, block: 13, needs: [], from: 2, to: 3 }
        ]
      };
      const torch: PlanItem = { ...TORCH, copies: 2, source: { how: 'carried' } };
      const rows = [
        { ...STEP_TWO, block: 12, to: 2, items: [torch] },
        { ...STEP_TWO, block: 13, to: 3, items: [torch] }
      ];
      const runner = make();
      here = '1/3';
      const pack = (count: number): CharacterState => leading(carrying(count), ['Brakkle']);
      runner.start(plan(...rows), quest, pack(2), ['Brakkle']);
      answer('Brakkle', '{no}');
      runner.onCharacter(pack(2));
      answer('Brakkle', '{no}');
      runner.onCharacter(pack(2));
      drain();
      runner.onCharacter(pack(1));
      runner.onCharacter(pack(1));
      drain();
      expect(sent.slice(0, 2)).toEqual(['give torch to Brakkle', 'ask Smith forge']);

      telepaths = [];
      sent.length = 0;
      clock += 1;
      runner.onCharacter(listed(pack(1), 2, clock));
      drain();
      expect(sent).toEqual(['ask Smith forge', '.@party ask Smith forge']);
      expect(telepaths).toEqual([]);
    });
  });

  /*
   * Soul at Chancellor Annora (Omniverse, 2026-12-27 22:48:46): the leader's `sys go` went ahead of
   * the line telling her the step, and the run went on three ranks without her. Brakkle at Meia
   * (Paradigm, 23:14:09): no heavy box, and the leader handed in his own.
   */
  describe('whose counters say whether each step was done', () => {
    beforeEach(() => {
      otherClient = false;
    });
    const says = (who: string, words: string): void => {
      const reply = parseRemoteReply(words)!;
      if (!counters.heard(who, reply)) stoppers.heard(who, reply);
    };
    const at = (who: string, rank: number): string =>
      t('automation.quests.party.memberAt', { who, rank });
    const counter = (who: string, rank: number): void =>
      says(who, `{TestQuest(134) - ${rank} (ask Sage hello) -> ${rank + 1} (ask Smith forge)}`);
    const pass = (runner: QuestRunner, state: CharacterState, ms = 0): void => {
      clock += ms;
      vi.setSystemTime(clock);
      runner.onCharacter(state);
      drain();
    };
    /** Both members at `rank`, asked and answered, with the leader standing at the sage. */
    const begun = (rank = 0): QuestRunner => {
      const runner = make();
      here = '1/2';
      runner.start(plan(STEP_ONE, { ...STEP_TWO, items: [] }), QUEST, atSage(), members);
      drain();
      expect(sent).toEqual(['.@abil 134']);
      for (const who of members) counter(who, rank);
      pass(runner, atSage(), 1);
      return runner;
    };
    /** The leader's own counter read at 1 after the ask. */
    const leaderDone = (runner: QuestRunner): CharacterState => {
      const done = listed(atSage(), 1, clock + 1);
      pass(runner, done, 1);
      return done;
    };

    it('goes on once every member answered the step with a counter that has it', () => {
      const runner = begun();
      expect(sent.slice(1)).toEqual(['ask Sage hello', '.@party ask Sage hello']);
      const done = leaderDone(runner);
      says('Soul', '{ok: abil 134 0 -> 1}');
      pass(runner, done, 1);
      expect(walked).toEqual([]);
      expect(runner.progress.phase).toBe('confirming');
      says('Brakkle', '{ok: abil 134 0 -> 1}');
      pass(runner, done, 1);
      expect(walked).toHaveLength(1);
      expect(notices).toContain(
        t('automation.quests.party.settled', {
          who: 'Soul, Brakkle',
          quest: 'TestQuest',
          rank: 1
        })
      );
    });

    it('asks with .@abil where the step was answered with a bare {ok}, then by telepath', () => {
      const runner = begun();
      const done = leaderDone(runner);
      says('Soul', '{ok}');
      pass(runner, done, tuning().remotes.stopperReplyMs);
      expect(sent.at(-1)).toBe('.@abil 134');
      counter('Soul', 1);
      expect(telepaths).toEqual([]);
      pass(runner, done, tuning().quests.replyMs + 1000);
      expect(telepaths).toEqual(['/Brakkle @abil 134']);
      counter('Brakkle', 1);
      pass(runner, done, 1);
      expect(walked).toHaveLength(1);
    });

    it('tells a member whose counter did not move again, then stops before the next step', () => {
      const runner = begun();
      const done = leaderDone(runner);
      says('Brakkle', '{ok: abil 134 0 -> 1}');
      const asks = tuning().quests.listingAsks;
      for (let i = 1; i <= asks; i += 1) {
        expect(telepaths).toHaveLength(i - 1);
        expect(runner.running).toBe(true);
        clock += 1;
        counter('Soul', 0);
        // The same answer read twice is one answer.
        pass(runner, done);
        if (i < asks) pass(runner, done);
      }
      expect(new Set(telepaths)).toEqual(new Set(['/Soul @do ask Sage hello']));
      expect(runner.running).toBe(false);
      expect(walked).toEqual([]);
      const why = t('automation.quests.party.unmoved', {
        who: at('Soul', 0),
        quest: 'TestQuest',
        nth: 1,
        to: 1
      });
      expect(notices).toContain(refusedWith(why));
      expect(decisions.at(-1)).toMatchObject({ acted: false, refused: why });
    });

    it('stops for a member who never answers', () => {
      const runner = make();
      here = '1/2';
      runner.start(plan(STEP_ONE), QUEST, atSage(), members);
      drain();
      counter('Soul', 0);
      for (let i = 0; i < tuning().quests.listingAsks; i += 1) {
        expect(runner.running).toBe(true);
        pass(runner, atSage(), tuning().quests.replyMs + 1000);
      }
      expect(runner.running).toBe(false);
      expect(sent).not.toContain('ask Sage hello');
      expect(notices).toContain(
        refusedWith(t('automation.quests.party.abilSilent', { who: 'Brakkle', id: 134 }))
      );
    });

    it('says a member went silent after the step, though they answered before it', () => {
      const runner = begun();
      const done = leaderDone(runner);
      says('Soul', '{ok: abil 134 0 -> 1}');
      for (let i = 0; i <= tuning().quests.listingAsks; i += 1) {
        expect(runner.running).toBe(true);
        pass(runner, done, tuning().quests.replyMs + 1000);
      }
      expect(runner.running).toBe(false);
      expect(walked).toEqual([]);
      expect(notices).toContain(
        refusedWith(t('automation.quests.party.abilSilent', { who: 'Brakkle', id: 134 }))
      );
    });

    it('stops before the leader hands anything over where a member lacks the item', () => {
      const runner = make();
      here = '1/3';
      runner.start(plan(STEP_TWO), QUEST, atSmith(), members);
      drain();
      for (const who of members) counter(who, 1);
      pass(runner, atSmith(), 1);
      says('Soul', '{yes: 1}');
      says('Brakkle', '{no}');
      pass(runner, atSmith(), 1);
      expect(runner.running).toBe(false);
      expect(sent).toEqual(['.@abil 134']);
      const without = t('automation.quests.party.without', { who: 'Brakkle', item: 'torch' });
      expect(notices).toContain(refusedWith(without));
    });

    it('stops for a member whose counter is short of the rank the step starts at', () => {
      const runner = make();
      here = '1/3';
      runner.start(plan(STEP_TWO), QUEST, atSmith(), members);
      drain();
      counter('Soul', 1);
      counter('Brakkle', 0);
      pass(runner, atSmith(), 1);
      expect(runner.running).toBe(false);
      expect(telepaths).toEqual([]);
      const words = { who: at('Brakkle', 0), quest: 'TestQuest', nth: 1, low: 1 };
      expect(notices).toContain(refusedWith(t('automation.quests.party.behind', words)));
    });

    it('asks no item of a member who has the step already, and does not tell them it', () => {
      const runner = make();
      here = '1/3';
      runner.start(plan(STEP_TWO), QUEST, atSmith(), members);
      drain();
      counter('Soul', 1);
      counter('Brakkle', 2);
      pass(runner, atSmith(), 1);
      expect(telepaths).toEqual(['/Soul @have torch']);
      says('Soul', '{yes: 1}');
      pass(runner, atSmith(), 1);
      expect(telepaths.at(-1)).toBe('/Soul @do ask Smith forge');
    });

    it('reads the members for a rank the leader already has, and tells them no earlier line', () => {
      const runner = begun();
      // Both ranks at once: the leader's second step is behind them before it is begun.
      const done = listed(atSage(), 2, clock + 1);
      pass(runner, done, 1);
      for (const who of members) counter(who, 1);
      pass(runner, done, 1);
      expect(runner.running).toBe(true);
      const before = sent.length;
      pass(runner, done, tuning().remotes.stopperReplyMs + 1);
      expect(sent.slice(before)).toEqual(['.@abil 134']);
      clock += 1;
      counter('Soul', 2);
      counter('Brakkle', 1);
      pass(runner, done, 1);
      expect(runner.running).toBe(false);
      expect(walked).toEqual([]);
      const words = { who: at('Brakkle', 1), quest: 'TestQuest', nth: 2, to: 2 };
      expect(notices).toContain(refusedWith(t('automation.quests.party.unmoved', words)));
    });

    it('takes a question the queue refused for no silence', () => {
      const runner = make();
      here = '1/2';
      queue.hold('a stat screen');
      runner.start(plan(STEP_ONE), QUEST, atSage(), members);
      for (let i = 0; i <= tuning().quests.listingAsks; i += 1) {
        pass(runner, atSage(), tuning().quests.replyMs + 1000);
      }
      expect(sent).toEqual([]);
      expect(runner.running).toBe(true);
      queue.release();
      pass(runner, atSage(), 1);
      expect(sent).toEqual(['.@abil 134']);
    });

    it('says a counter came without a figure, where the realm states none', () => {
      const runner = make();
      here = '1/2';
      runner.start(plan(STEP_ONE), QUEST, atSage(), members);
      drain();
      for (const who of members) says(who, '{TestQuest(134) - unknown}');
      for (let i = 0; i < tuning().quests.listingAsks; i += 1) {
        pass(runner, atSage(), tuning().quests.replyMs + 1000);
      }
      expect(notices).toContain(
        refusedWith(t('automation.quests.party.abilUnstated', { who: 'Soul, Brakkle', id: 134 }))
      );
    });

    it('checks nobody on a realm that prints no counter, and says so', () => {
      const runner = make({ printsCounters: () => false });
      here = '1/2';
      runner.start(plan(STEP_ONE), QUEST, atSage(), members);
      drain();
      expect(sent).toEqual(['ask Sage hello', '.@party ask Sage hello']);
      expect(notices).toContain(t('automation.quests.party.noCounters'));
    });
  });

  it('refuses to take members along while this character follows a leader', () => {
    const runner = make();
    const following = leading(atSage(), members, 'Rand');
    expect(runner.start(plan(STEP_ONE), QUEST, following, ['Soul'])).toBe(
      t('automation.quests.party.refusalFollowing')
    );
    expect(runner.running).toBe(false);
  });

  it('refuses a list of members that held something other than names, on the record', () => {
    const runner = make();
    const why = t('automation.quests.party.refusalNames');
    expect(runner.start(plan(STEP_ONE), QUEST, atSage(), null)).toBe(why);
    expect(decisions.at(-1)).toMatchObject({ acted: false, refused: why });
  });

  it('drops a member who left the party from the run, and says so once', () => {
    const runner = make();
    runner.start(plan(STEP_ONE), QUEST, atSage(), members);
    here = '1/2';
    runner.onWalkEnded(true, null, leading(withHere(inRealm(), '1/2', ['Sage']), ['Soul']));
    drain();
    expect(runner.progress.party).toEqual(['Soul']);
    expect(sent).toEqual(['ask Sage hello', '.@party ask Sage hello']);
    const left = t('automation.quests.party.notInParty', { who: 'Brakkle' });
    expect(notices.filter((notice) => notice === left)).toHaveLength(1);
  });
});

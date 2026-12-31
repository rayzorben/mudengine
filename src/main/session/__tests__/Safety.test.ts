import { afterEach, describe, expect, it, vi } from 'vitest';

import { t } from '../../app/i18n';
import { Safety, type SafetyParts } from '../Safety';
import { HangUpWatch, PVP_WINDOW_MS, type HangUpAssessment } from '../../automation/HangUp';
import type { SafetyDecision } from '../../../shared/automation';
import type { DecisionKind } from '../../../shared/decisionSettings';
import { EMPTY_CHARACTER, type CharacterState, type RoomOccupant } from '../../../shared/character';
import { DEFAULT_CONFIG, type AutomationConfig } from '../../../shared/config';
import { classifyOccupant } from '../../../shared/mobs';
import type { MobRule } from '../../../shared/mobRules';
import type { Survival } from '../../../shared/survival';
import type { ConnectionEnd, ConnectionState } from '../../../shared/types';

const LINK: ConnectionState = {
  phase: 'connected',
  target: null,
  connectedAt: 1000,
  detail: null,
  endedBy: null,
  negotiated: {
    localEnabled: [],
    remoteEnabled: [],
    binary: false,
    suppressGoAhead: false,
    remoteEcho: false
  }
};

const stalker: RoomOccupant = classifyOccupant('stalker', {
  players: new Set<string>(),
  mob: () => ({ disposition: 'hostile', uncertain: false, costly: 'never' })
});

/** An ordinary monster: no row names it. */
const orc: RoomOccupant = classifyOccupant('orc', {
  players: new Set<string>(),
  mob: () => ({ disposition: 'hostile', uncertain: false, costly: 'never' })
});

/** A character at full health in a room holding `occupants`. */
function standing(occupants: RoomOccupant[]): CharacterState {
  const base = structuredClone(EMPTY_CHARACTER);
  return {
    ...base,
    phase: 'in-game',
    name: 'Vaelor',
    vitals: { ...base.vitals, hp: 100, hpMax: 100 },
    room: { ...base.room, name: 'A Road', occupants }
  };
}

function automation(
  hangUp: Partial<AutomationConfig['safety']['hangUp']>,
  mobRules: MobRule[]
): AutomationConfig {
  const d = DEFAULT_CONFIG.automation;
  return {
    ...d,
    enabled: true,
    combat: { ...d.combat, mobRules },
    safety: { ...d.safety, hangUp: { ...d.safety.hangUp, ...hangUp } }
  };
}

function build(
  config: AutomationConfig,
  state: CharacterState,
  assessment: HangUpAssessment = { clean: true, reasons: [], clearInMs: null },
  danger: { fight?: Survival | null; percent?: number | null } = {},
  run: { unanswered: boolean; landings?: number; healing?: boolean; teleport?: boolean } = {
    unanswered: false
  },
  attendance: { away: boolean } = { away: true },
  recoverGear: SafetyParts['recoverGear'] = { busy: false, deciding: () => false },
  hurts: string | null = null
) {
  const notices: string[] = [];
  const kinds: Array<DecisionKind | undefined> = [];
  const decisions: SafetyDecision[] = [];
  const hungUp: ConnectionEnd[] = [];
  const stoodDown: string[] = [];
  const ran: { attacker: string; windowEnds: number }[] = [];
  const watch = new HangUpWatch();
  const parts: SafetyParts = {
    tracker: { current: state },
    hangUp: {
      assess: () => assessment,
      threatened: () => !assessment.clean,
      monsterNear: (here, now) => watch.monsterNear(here, now)
    },
    realmMenu: {
      penalty:
        danger.percent === undefined || danger.percent === null
          ? null
          : { realm: 'Paradigm', percent: danger.percent },
      noteCommand: () => null,
      options: [],
      awaitingChoice: false
    },
    queue: { enqueue: () => true },
    travel: {
      runFromPlayer: (_state, attacker, windowEnds) => void ran.push({ attacker, windowEnds }),
      hangingUp: (why) => void stoodDown.push(why),
      get escapeUnanswered() {
        return run.unanswered;
      },
      get landings() {
        return run.landings ?? 0;
      },
      healingFirst: () => run.healing ?? false
    },
    client: { connected: true },
    publisher: { state: LINK, noteSafety: (decision) => void decisions.push(decision) },
    grounded: { down: false },
    attendance,
    recoverGear,
    roomHazards: { hurtsHere: () => hurts }
  };
  const safety = new Safety(parts, {
    config: () => config,
    disconnect: (by) => void hungUp.push(by),
    teleportDue: () => run.teleport ?? false,
    notice: (message, decision) => {
      notices.push(message);
      kinds.push(decision);
    }
  });
  return { safety, notices, kinds, decisions, hungUp, stoodDown, ran };
}

/*
 * Todo 818: a monster whose row says `hangup` — MegaMUD's *Hangup* — is a
 * reason to hang up of its own, under the same switch and the realm's same
 * penalty. The fork disconnected with the switch off.
 */
describe('hanging up on a monster its row names', () => {
  const rows: MobRule[] = [{ mob: 'stalker', treat: 'hangup' }];

  it('does nothing with the switch off, and says so once', () => {
    const state = standing([stalker]);
    const { safety, notices, kinds, decisions, hungUp } = build(
      automation({ enabled: false }, rows),
      state
    );
    safety.considerHangingUp(state);
    safety.considerHangingUp(state);
    expect(hungUp).toEqual([]);
    const why = t('session.safety.whyStalker', { mob: 'stalker' });
    const reason = t('session.safety.hangUpOffReason');
    expect(notices).toEqual([t('session.safety.hangUpSwitchedOff', { why, reason })]);
    expect(kinds).toEqual(['hang-up']);
    expect(decisions).toEqual([
      expect.objectContaining({ action: 'hang up', acted: false, refused: reason })
    ]);
  });

  it('hangs up with the switch on, where the realm charges nothing (the control)', () => {
    const state = standing([stalker]);
    const { safety, decisions, hungUp } = build(
      automation({ enabled: true, penalties: false }, rows),
      state
    );
    safety.considerHangingUp(state);
    expect(hungUp).toEqual(['client']);
    expect(decisions.at(-1)).toMatchObject({
      action: 'hang up',
      acted: true,
      because: t('session.safety.whyStalker', { mob: 'stalker' })
    });
  });

  it('keeps to the realm’s penalty: refused while the hang-up would be charged', () => {
    const state = standing([stalker]);
    const { safety, hungUp, decisions } = build(
      automation({ enabled: true, penalties: true }, rows),
      state,
      { clean: false, reasons: ['stalker attacks on sight'], clearInMs: null }
    );
    safety.considerHangingUp(state);
    expect(hungUp).toEqual([]);
    expect(decisions.at(-1)).toMatchObject({ acted: false, refused: 'stalker attacks on sight' });
  });

  it('does nothing where no row names what is here', () => {
    const state = standing([stalker]);
    const { safety, notices, hungUp } = build(
      automation({ enabled: true, penalties: false }, []),
      state
    );
    safety.considerHangingUp(state);
    expect(hungUp).toEqual([]);
    expect(notices).toEqual([]);
  });
  /** A player the row names, found hiding by a search (todo 87). */
  const nusse: RoomOccupant = {
    ...classifyOccupant('Nusse', { players: new Set(['nusse']), mob: () => undefined }),
    hidden: true
  };
  const marked: MobRule[] = [{ mob: 'Nusse', treat: 'hangup' }];

  it('hangs up on a player the row names, in the player’s own words', () => {
    const state = standing([nusse]);
    const { safety, decisions, hungUp } = build(
      automation({ enabled: true, penalties: false }, marked),
      state
    );
    safety.considerHangingUp(state);
    expect(hungUp).toEqual(['client']);
    expect(decisions.at(-1)).toMatchObject({
      acted: true,
      because: t('session.safety.whyMarkedPlayer', { player: 'Nusse' })
    });
  });

  it('says a protected room holds it, once, and does not hang up', () => {
    const base = standing([nusse]);
    const state = {
      ...base,
      realm: 'paradigm' as const,
      room: { ...base.room, safe: true as const }
    };
    const { safety, notices, decisions, hungUp } = build(
      automation({ enabled: true, penalties: false }, marked),
      state
    );
    safety.considerHangingUp(state);
    safety.considerHangingUp(state);
    expect(hungUp).toEqual([]);
    const why = t('session.safety.whyMarkedPlayer', { player: 'Nusse' });
    expect(notices).toEqual([t('session.safety.hangUpSafeRoom', { why })]);
    expect(decisions).toEqual([
      expect.objectContaining({ acted: false, refused: t('session.safety.safeRoomReason') })
    ]);
  });

  /* The mark is read from GreaterMUD's source; MajorMUD, or a realm not yet heard from, is unknown. */
  it('still hangs up in a marked room where the realm is MajorMUD or unsaid', () => {
    for (const realm of ['majormud', null] as const) {
      const base = standing([nusse]);
      const state = { ...base, realm, room: { ...base.room, safe: true as const } };
      const { safety, hungUp } = build(
        automation({ enabled: true, penalties: false }, marked),
        state
      );
      safety.considerHangingUp(state);
      expect(hungUp, String(realm)).toEqual(['client']);
    }
  });
});

/*
 * festus, 2026-10-03: `nw` and the hang-up went in one millisecond at 27%,
 * the line dropped before the step, and he logged back in at 74 hp beside
 * the zombie he had run from.
 */
describe('hanging up with a run on the wire', () => {
  const hurt = (): CharacterState => {
    const state = standing([orc]);
    return { ...state, vitals: { ...state.vitals, hp: 27 } };
  };
  const config = automation({ enabled: true, penalties: false, belowHealth: 0.35 }, []);
  afterEach(() => {
    vi.useRealTimers();
  });

  it('waits for the run, says so, then hangs up when the run did not land', () => {
    const run = { unanswered: true };
    const state = hurt();
    const { safety, notices, hungUp } = build(config, state, undefined, {}, run);
    safety.considerHangingUp(state);
    safety.considerHangingUp(state);
    expect(hungUp).toEqual([]);
    const why = t('session.safety.whyHealth', { percent: '27%' });
    expect(notices).toEqual([t('session.safety.hangUpAfterRun', { why })]);
    run.unanswered = false;
    safety.considerHangingUp(state);
    expect(hungUp).toEqual(['client']);
  });

  /* A run that ended with health back above the line leaves no wait behind for the next one. */
  it('waits again for a later run after health came back between them', () => {
    vi.useFakeTimers();
    const run = { unanswered: true };
    const low = hurt();
    const { safety, notices, hungUp } = build(config, low, undefined, {}, run);
    safety.considerHangingUp(low);
    run.unanswered = false;
    safety.considerHangingUp(standing([orc]));
    vi.advanceTimersByTime(10 * config.safety.hangUp.afterRunSeconds * 1000);
    run.unanswered = true;
    safety.considerHangingUp(low);
    expect(hungUp).toEqual([]);
    expect(notices).toHaveLength(2);
  });

  it('hangs up anyway once the run has had its time', () => {
    vi.useFakeTimers();
    const state = hurt();
    const { safety, hungUp } = build(config, state, undefined, {}, { unanswered: true });
    safety.considerHangingUp(state);
    expect(hungUp).toEqual([]);
    vi.advanceTimersByTime(config.safety.hangUp.afterRunSeconds * 1000);
    safety.considerHangingUp(state);
    expect(hungUp).toEqual(['client']);
  });

  /*
   * Rayzor, 2026-12-15: the round left 31%, and the hang-up went at 32% with
   * mana for six heals. The heal the run waits on comes first for both.
   */
  it('waits for the heal before the run, says so once, then hangs up on what it left', () => {
    const run = { unanswered: false, healing: true };
    const state = hurt();
    const { safety, notices, hungUp } = build(config, state, undefined, {}, run);
    safety.considerHangingUp(state);
    safety.considerHangingUp(state);
    expect(hungUp).toEqual([]);
    const why = t('session.safety.whyHealth', { percent: '27%' });
    expect(notices).toEqual([t('session.safety.hangUpAfterHeal', { why })]);
    run.healing = false;
    safety.considerHangingUp(state);
    expect(hungUp).toEqual(['client']);
  });

  /*
   * Rayzor on MajorBBS, 2026-12-28 07:01:56: a sunbolt left 30 of 178, and
   * `.@panic!`, `break` and `sys go sil` went out in the second the hang-up
   * closed the socket. None reached the game, and he was offline for 8 h 20 min.
   */
  it('waits for the teleport, says so once, and does not hang up where it lands', () => {
    const run = { unanswered: false, teleport: true };
    const state = hurt();
    const { safety, notices, decisions, hungUp } = build(config, state, undefined, {}, run);
    safety.considerHangingUp(state);
    safety.considerHangingUp(state);
    expect(hungUp).toEqual([]);
    const why = t('session.safety.whyHealth', { percent: '27%' });
    const seconds = config.safety.hangUp.afterRunSeconds;
    const refused = t('session.safety.hangUpAfterTeleport', { why, seconds });
    expect(notices).toEqual([refused]);
    expect(decisions).toEqual([
      expect.objectContaining({ action: 'hang up', acted: false, refused })
    ]);
    // Landed in town: no monster is there, so low health alone hangs nothing up.
    run.teleport = false;
    const town = { ...state, room: { ...state.room, name: 'Town Square', occupants: [] } };
    safety.considerHangingUp(town);
    expect(hungUp).toEqual([]);
  });

  it('hangs up once the teleport is refused, or has had its time unanswered', () => {
    vi.useFakeTimers();
    const run = { unanswered: false, teleport: true };
    const state = hurt();
    const refused = build(config, state, undefined, {}, run);
    refused.safety.considerHangingUp(state);
    expect(refused.hungUp).toEqual([]);
    run.teleport = false;
    refused.safety.considerHangingUp(state);
    expect(refused.hungUp).toEqual(['client']);

    run.teleport = true;
    const silent = build(config, state, undefined, {}, run);
    silent.safety.considerHangingUp(state);
    vi.advanceTimersByTime(config.safety.hangUp.afterRunSeconds * 1000);
    silent.safety.considerHangingUp(state);
    expect(silent.hungUp).toEqual(['client']);
  });
});

/*
 * Todo 21, festus 2026-10-03 (t=9693846): one round took him from 187 to 94
 * of 319 (29%), under the run line (40%) and the hang-up line (35%) at once.
 * The run goes first; the hang-up decides on where it lands.
 */
describe('one decision for a health drop: the run, then the hang-up', () => {
  const config = automation({ enabled: true, penalties: false, belowHealth: 0.35 }, []);
  const at = (hp: number, attackers: string[] = [], occupants = [orc]): CharacterState => {
    const state = standing(occupants);
    return {
      ...state,
      vitals: { ...state.vitals, hp, hpMax: 319 },
      combat: { ...state.combat, attackers }
    };
  };
  /* Where the run landed: no monster in the room, the fight's flag not yet off. */
  const landed = (hp: number, attackers: string[] = []): CharacterState => ({
    ...at(hp, attackers, []),
    inCombat: true
  });
  const ran = () => {
    const run = { unanswered: true, landings: 0 };
    const built = build(config, at(94), undefined, {}, run);
    built.safety.considerHangingUp(at(94));
    run.unanswered = false;
    run.landings = 1;
    return { ...built, run };
  };
  const why = t('session.safety.whyHealth', { percent: '29%' });

  it('does not hang up where the run got out and nothing attacks', () => {
    const { safety, notices, decisions, hungUp } = ran();
    safety.considerHangingUp(landed(94));
    safety.considerHangingUp(landed(96));
    expect(hungUp).toEqual([]);
    const refused = t('session.safety.runGotOut');
    expect(notices).toEqual([
      t('session.safety.hangUpAfterRun', { why }),
      t('session.safety.hangUpNotBut', { why, refused })
    ]);
    expect(decisions.at(-1)).toMatchObject({ action: 'hang up', acted: false, refused });
  });

  it('hangs up where the run landed once it is attacked there', () => {
    const { safety, notices, hungUp } = ran();
    safety.considerHangingUp(landed(94));
    expect(safety.afterRun(landed(94, ['big stitched zombie']))).toBe('caught');
    safety.considerHangingUp(landed(94, ['big stitched zombie']));
    expect(hungUp).toEqual(['client']);
    expect(notices).toContain(t('session.safety.hangUpRunCaught', { why }));
  });

  it('hangs up where the run landed once health falls again', () => {
    const { safety, hungUp } = ran();
    safety.considerHangingUp(landed(94));
    safety.considerHangingUp(landed(80));
    expect(hungUp).toEqual(['client']);
  });

  /* The control for `afterRun`: nothing caught it, so a second run is left to its own rules. */
  it('lets a second run go while nothing has caught the first', () => {
    const { safety } = ran();
    safety.considerHangingUp(landed(94));
    expect(safety.afterRun(landed(94))).toBeNull();
  });

  /*
   * Rayzor, 2026-11-12: landed at 24% beside an angry salamander and was told
   * nothing attacked there. A monster standing in the room when the run lands
   * is the run caught.
   */
  it('hangs up where a monster stood in the room the run landed in', () => {
    const { safety, notices, hungUp } = ran();
    expect(hungUp).toEqual([]);
    safety.considerHangingUp(at(94));
    expect(hungUp).toEqual(['client']);
    expect(notices).toContain(t('session.safety.hangUpRunCaught', { why }));
  });

  /* And it stays caught on a later line, where the hang-up could not go on the landing's. */
  it('holds a second run back from a monster that stood where the run landed', () => {
    const attendance = { away: true };
    const run = { unanswered: true, landings: 0 };
    const { safety, hungUp } = build(config, at(94), undefined, {}, run, attendance);
    safety.considerHangingUp(at(94));
    run.unanswered = false;
    run.landings = 1;
    attendance.away = false;
    safety.considerHangingUp(at(94));
    expect(hungUp).toEqual([]);
    attendance.away = true;
    expect(safety.afterRun(at(94))).toBe('caught');
  });

  /*
   * Rayzor, 2026-11-16, and Cretin, 2026-11-27: the room printed clear, the
   * monster walked in behind the run, and the client hung up in the same
   * second it said the run got out. Followed is run from again first.
   */
  describe('a monster that walks in behind the run', () => {
    const followedIn = () => {
      const built = ran();
      built.safety.considerHangingUp(landed(94));
      return built;
    };

    it('lets the next run go at once, and waits on it', () => {
      const { safety, notices, decisions, hungUp, run } = followedIn();
      expect(safety.afterRun(at(94))).toBe('followed');
      run.unanswered = true;
      safety.considerHangingUp(at(94));
      const refused = t('session.safety.hangUpAfterFollowed', { why });
      expect(notices.at(-1)).toBe(refused);
      expect(decisions.at(-1)).toMatchObject({ action: 'hang up', acted: false, refused });
      run.unanswered = false;
      run.landings = 2;
      safety.considerHangingUp(landed(94));
      expect(notices.at(-1)).toBe(
        t('session.safety.hangUpNotBut', { why, refused: t('session.safety.runGotOut') })
      );
      expect(hungUp).toEqual([]);
    });

    /* The control for the wait above: the same arrival with no run on the wire. */
    it('hangs up where no second run goes', () => {
      const { safety, notices, hungUp } = followedIn();
      safety.considerHangingUp(at(94));
      expect(notices).toContain(t('session.safety.hangUpRunCaught', { why }));
      expect(hungUp).toEqual(['client']);
    });

    it('hangs up where the second run lands with health lost on the way', () => {
      const { safety, hungUp, run } = followedIn();
      run.unanswered = true;
      safety.considerHangingUp(at(94));
      run.unanswered = false;
      run.landings = 2;
      // The control is the first test here: the same landing at 94 does not hang up.
      safety.considerHangingUp(landed(80));
      expect(hungUp).toEqual(['client']);
    });

    it('holds the next run back once the monster swings', () => {
      const { safety } = followedIn();
      expect(safety.afterRun(at(94, ['orc']))).toBe('caught');
    });
  });

  /* The control is the test above: the same orc, with a row that says it is a friend. */
  it('does not count a monster its row calls a friend as the run caught', () => {
    const friendly = automation({ enabled: true, penalties: false, belowHealth: 0.35 }, [
      { mob: 'orc', treat: 'friend' }
    ]);
    const run = { unanswered: true, landings: 0 };
    const { safety, notices, hungUp } = build(friendly, at(94), undefined, {}, run);
    safety.considerHangingUp(at(94));
    run.unanswered = false;
    run.landings = 1;
    expect(safety.afterRun(at(94))).toBeNull();
    safety.considerHangingUp(at(94));
    expect(hungUp).toEqual([]);
    const refused = t('session.safety.runGotOut');
    expect(notices).toContain(t('session.safety.hangUpNotBut', { why, refused }));
  });

  it('forgets the run once health is back over the line', () => {
    const { safety, hungUp } = ran();
    safety.considerHangingUp(landed(94));
    safety.considerHangingUp(landed(200));
    safety.considerHangingUp(at(100));
    expect(hungUp).toEqual(['client']);
  });

  /* A charged realm with a monster on the character: the hang-up would refuse, so the run goes. */
  it('does not take over where the hang-up would be refused', () => {
    const run = { unanswered: true, landings: 0 };
    const refusedHere = { clean: false, reasons: ['in combat'], clearInMs: null };
    const charged = automation({ enabled: true, penalties: true, belowHealth: 0.35 }, []);
    const { safety, notices, hungUp } = build(charged, at(94), refusedHere, {}, run);
    safety.considerHangingUp(at(94));
    run.unanswered = false;
    run.landings = 1;
    safety.considerHangingUp(landed(94));
    expect(safety.afterRun(landed(94, ['big stitched zombie']))).toBeNull();
    safety.considerHangingUp(landed(94, ['big stitched zombie']));
    expect(hungUp).toEqual([]);
    expect(notices.slice(-2)).toEqual([
      t('session.safety.hangUpRunCaught', { why }),
      t('session.safety.hangUpRefused', { why, reasons: 'in combat' })
    ]);
  });
});

/*
 * Todo 01: low health is a reason to hang up only beside a monster or in a
 * fight. Reconnecting hurt into an empty room does not hang up.
 */
describe('hanging up for health only where something could hit you', () => {
  const config = automation({ enabled: true, penalties: false, belowHealth: 0.35 }, []);
  const low = (occupants: RoomOccupant[]): CharacterState => {
    const state = standing(occupants);
    return { ...state, vitals: { ...state.vitals, hp: 20 } };
  };
  const why = t('session.safety.whyHealth', { percent: '20%' });

  it('does not hang up in an empty room, and says so once', () => {
    const { safety, notices, decisions, hungUp } = build(config, low([]));
    safety.considerHangingUp(low([]));
    safety.considerHangingUp(low([]));
    expect(hungUp).toEqual([]);
    const refused = t('session.safety.hangUpNoMonster');
    expect(notices).toEqual([t('session.safety.hangUpNotBut', { why, refused })]);
    expect(decisions).toEqual([
      expect.objectContaining({ action: 'hang up', acted: false, refused })
    ]);
  });

  /* Todo 20261103-0140-01: Vaelor went from 63 to -4 in the Silver River with nothing in it. */
  it('hangs up in an empty room whose spell hurts', () => {
    const away = { away: true };
    const gear: SafetyParts['recoverGear'] = { busy: false, deciding: () => false };
    const unanswered = { unanswered: false };
    const { safety, hungUp } = build(
      config,
      low([]),
      undefined,
      {},
      unanswered,
      away,
      gear,
      'river damage'
    );
    safety.considerHangingUp(low([]));
    expect(hungUp).toEqual(['client']);
  });

  /*
   * Rayzor on MajorBBS, 2026-12-27 18:45:29: poisoned and alone in the temple,
   * 37 to 25 to 13 to -4 at a tick every 30 seconds, and the hang-up at 14%
   * was refused because no monster was there. He died three minutes later.
   */
  it('hangs up in an empty room once two more poison ticks would take what is left', () => {
    const poisoned = (hp: number): CharacterState => {
      const state = low([]);
      return {
        ...state,
        vitals: { ...state.vitals, hp, hpMax: 180 },
        afflictions: { ...state.afflictions, poisoned: 'yes' }
      };
    };
    const { safety, notices, hungUp } = build(config, poisoned(37));
    safety.considerHangingUp(poisoned(37));
    safety.considerHangingUp(poisoned(25));
    // The control: under the line with more than two ticks left stays, and says why.
    expect(hungUp).toEqual([]);
    expect(notices).toHaveLength(1);
    safety.considerHangingUp(poisoned(13));
    expect(hungUp).toEqual(['client']);
    expect(notices.at(-1)).toContain(t('session.safety.whyHealthSick', { percent: '7%' }));
  });

  it('hangs up once a monster walks in', () => {
    const { safety, hungUp } = build(config, low([]));
    safety.considerHangingUp(low([]));
    expect(hungUp).toEqual([]);
    safety.considerHangingUp(low([orc]));
    expect(hungUp).toEqual(['client']);
  });

  it('counts a name it cannot place as a monster', () => {
    const stranger = classifyOccupant('Gorgo', {
      players: new Set<string>(),
      mob: () => undefined
    });
    expect(stranger.kind).toBe('unknown');
    const { safety, hungUp } = build(config, low([stranger]));
    safety.considerHangingUp(low([stranger]));
    expect(hungUp).toEqual(['client']);
  });

  it('says again when the room first seen since connecting is empty', () => {
    const unseen = low([]);
    unseen.room = { ...unseen.room, resolvedBy: 'remembered' };
    const { safety, notices, hungUp } = build(config, unseen);
    safety.considerHangingUp(unseen);
    safety.considerHangingUp(low([]));
    safety.considerHangingUp(low([]));
    expect(hungUp).toEqual([]);
    expect(notices).toEqual([
      t('session.safety.hangUpNotBut', { why, refused: t('session.safety.hangUpRoomUnseen') }),
      t('session.safety.hangUpNotBut', { why, refused: t('session.safety.hangUpNoMonster') })
    ]);
  });

  it('hangs up in a fight the room listing does not show', () => {
    const state = low([]);
    const fighting = { ...state, combat: { ...state.combat, attackers: ['thug'] } };
    const { safety, hungUp } = build(config, fighting);
    safety.considerHangingUp(fighting);
    expect(hungUp).toEqual(['client']);
  });
});

/*
 * Todo 79: MegaMUD's HangupNotAfk off and HangupIfNaked. Low health waits
 * while somebody is at the keyboard; naked after a death with nobody there,
 * somewhere a hang-up would be charged for, hangs up under its own switch.
 */
describe('hanging up by whether anybody is at the keyboard', () => {
  const hurtBy = (occupants: RoomOccupant[]): CharacterState => {
    const state = standing(occupants);
    return { ...state, vitals: { ...state.vitals, hp: 20 } };
  };
  const config = automation({ enabled: true, penalties: false, belowHealth: 0.35 }, []);
  const unclean: HangUpAssessment = {
    clean: false,
    reasons: ['orc attacks on sight'],
    clearInMs: null
  };

  it('holds low health while the player is at the keyboard, says so once, and goes once away', () => {
    const attendance = { away: false };
    const state = hurtBy([orc]);
    const { safety, notices, hungUp } = build(config, state, undefined, {}, undefined, attendance);
    safety.considerHangingUp(state);
    safety.considerHangingUp(state);
    expect(hungUp).toEqual([]);
    const why = t('session.safety.whyHealth', { percent: '20%' });
    const refused = t('session.safety.hangUpAttended');
    expect(notices).toEqual([t('session.safety.hangUpNotBut', { why, refused })]);
    attendance.away = true;
    safety.considerHangingUp(state);
    expect(hungUp).toEqual(['client']);
  });

  const naked = (listedAt: number | null, occupants: RoomOccupant[] = [orc]): CharacterState => {
    const state = standing(occupants);
    return {
      ...state,
      // A death at 1000 holds the helm's slot (todo 82).
      loadout: [{ slot: 'Head', item: 'padded helm', at: 1, locked: { at: 1000, from: null } }],
      inventory: { ...state.inventory, listedAt, items: [] }
    };
  };
  const off = automation({ enabled: false, penalties: false }, []);

  it('hangs up naked after a death with nobody here, beside a danger, Auto-Hangup off', () => {
    const state = naked(2000);
    const { safety, decisions, hungUp, kinds } = build(off, state, unclean);
    safety.considerHangingUp(state);
    expect(hungUp).toEqual(['client']);
    expect(kinds.at(-1)).toBe('hang-up-naked');
    expect(decisions.at(-1)).toMatchObject({
      acted: true,
      because: t('session.safety.whyNaked')
    });
  });

  // Its own switch (todo 118): on above, off here, with the same state and room.
  it('does not hang up naked with Hang Up Naked off', () => {
    const state = naked(2000);
    const { safety, hungUp } = build(
      automation({ enabled: false, penalties: false, whenNaked: false }, []),
      state,
      unclean
    );
    safety.considerHangingUp(state);
    expect(hungUp).toEqual([]);
  });

  it('keeps the margin the setting asks above a stated charge', () => {
    const whole = naked(2000);
    const wide = automation({ enabled: false, penalties: false, nakedMargin: 0.9 }, []);
    const { safety, hungUp } = build(wide, whole, unclean, { percent: 20 });
    safety.considerHangingUp(whole);
    expect(hungUp).toEqual([]);
  });

  it('does not hang up naked while the player is at the keyboard', () => {
    const state = naked(2000);
    const { safety, hungUp } = build(off, state, unclean, {}, undefined, { away: false });
    safety.considerHangingUp(state);
    expect(hungUp).toEqual([]);
  });

  it('does not call an unread pack naked, nor hang up where nothing is a danger', () => {
    const unread = naked(500);
    const first = build(off, unread, unclean);
    first.safety.considerHangingUp(unread);
    expect(first.hungUp).toEqual([]);
    const empty = naked(2000, []);
    const second = build(off, empty);
    second.safety.considerHangingUp(empty);
    expect(second.hungUp).toEqual([]);
  });

  it('is refused like any hang-up where the realm charges for it', () => {
    const state = naked(2000);
    const { safety, hungUp, decisions } = build(
      automation({ enabled: false, penalties: true }, []),
      state,
      unclean
    );
    safety.considerHangingUp(state);
    expect(hungUp).toEqual([]);
    expect(decisions.at(-1)).toMatchObject({ acted: false, refused: 'orc attacks on sight' });
  });

  it('pays a charge the realm menu stated while health covers it, and refuses it once it does not', () => {
    const charged = automation({ enabled: false, penalties: false }, []);
    const whole = naked(2000);
    const paid = build(charged, whole, unclean, { percent: 20 });
    paid.safety.considerHangingUp(whole);
    expect(paid.hungUp).toEqual(['client']);
    expect(paid.decisions.at(-1)).toMatchObject({ acted: true });
    const low = { ...whole, vitals: { ...whole.vitals, hp: 25 } };
    const refused = build(charged, low, unclean, { percent: 20 });
    refused.safety.considerHangingUp(low);
    expect(refused.hungUp).toEqual([]);
    expect(refused.decisions.at(-1)).toMatchObject({ acted: false });
  });

  it('leaves the walk back for the kit to finish', () => {
    const state = naked(2000);
    for (const recoverGear of [
      { busy: true, deciding: () => false },
      { busy: false, deciding: () => true }
    ]) {
      const { safety, hungUp } = build(
        off,
        state,
        unclean,
        {},
        undefined,
        { away: true },
        recoverGear
      );
      safety.considerHangingUp(state);
      expect(hungUp).toEqual([]);
    }
  });
});

/*
 * Todo 78: a run from a player holds the lap until the attack no longer
 * counts, and MegaMUD's Flee Then Hangup hangs up only once it does.
 */
describe('reacting to a player', () => {
  afterEach(() => vi.useRealTimers());

  const reacting = (action: AutomationConfig['safety']['pvp']['action']): AutomationConfig => {
    const config = automation({ enabled: false }, []);
    return { ...config, safety: { ...config.safety, pvp: { notifyGang: false, action } } };
  };

  it('asks the run with the end of the window, and moves it on with a later blow', () => {
    const state = standing([]);
    const { safety, ran, hungUp } = build(reacting('retreat'), state);
    safety.onPvpBlow('Rayzor', 10_000, true);
    safety.onPvpBlow('Rayzor', 40_000, true);
    expect(ran).toEqual([
      { attacker: 'Rayzor', windowEnds: 10_000 + PVP_WINDOW_MS },
      { attacker: 'Rayzor', windowEnds: 40_000 + PVP_WINDOW_MS }
    ]);
    // `retreat` alone never hangs up.
    vi.useFakeTimers({ now: 40_000 + PVP_WINDOW_MS });
    safety.considerHangingUp(state);
    expect(hungUp).toEqual([]);
  });

  it('runs, then hangs up once the latest blow stops counting, Auto-Hangup off', () => {
    vi.useFakeTimers({ now: 10_000 });
    const state = standing([]);
    const { safety, ran, hungUp, notices, decisions } = build(
      reacting('retreat-then-hangup'),
      state
    );
    safety.onPvpBlow('Rayzor', 10_000, true);
    vi.setSystemTime(40_000);
    safety.onPvpBlow('Rayzor', 40_000, true);
    expect(ran).toHaveLength(2);
    expect(notices).toEqual([
      t('session.safety.pvpHangUpLater', { attacker: 'Rayzor', minutes: PVP_WINDOW_MS / 60_000 })
    ]);
    // Past the first blow's window, inside the second's.
    vi.setSystemTime(10_000 + PVP_WINDOW_MS + 1000);
    safety.considerHangingUp(state);
    expect(hungUp).toEqual([]);
    vi.setSystemTime(40_000 + PVP_WINDOW_MS);
    safety.considerHangingUp(state);
    expect(hungUp).toEqual(['client']);
    expect(decisions.at(-1)).toMatchObject({
      action: 'hang up',
      acted: true,
      because: t('session.safety.whyPvpOver', { attacker: 'Rayzor' })
    });
  });

  /*
   * The switch holds the alert and the run, and what it held is written down
   * like any other refusal; the blow itself is the fight record's. One record
   * per attacker per window, as the gang is told once.
   */
  it('records the alert as refused with automation off, once per window', () => {
    const state = standing([]);
    const config = { ...reacting('retreat'), enabled: false };
    const { safety, ran, decisions, notices } = build(config, state);
    safety.onPvpBlow('Rayzor', 10_000, true);
    safety.onPvpBlow('Rayzor', 20_000, true);
    expect(ran).toEqual([]);
    expect(notices).toEqual([]);
    expect(decisions).toEqual([
      {
        at: 10_000,
        action: 'pvp-alert',
        because: t('session.safety.whyPvp', { attacker: 'Rayzor' }),
        acted: false,
        refused: t('session.safety.refusalSwitchedOff')
      }
    ]);
    // Positive control: with the switch on the same blow runs, and the gang is
    // told at once; the refusal's clock is not the alert's.
    config.enabled = true;
    config.safety.pvp = { notifyGang: true, action: 'retreat' };
    safety.onPvpBlow('Rayzor', 30_000, true);
    expect(ran).toHaveLength(1);
    expect(decisions.at(-1)).toMatchObject({ action: 'pvp-alert', acted: true });
  });

  /* Todo 20261103-0930-01: unknown is the unsafe answer, so the timer starts and is said. */
  it('says and records an attacker the who list does not name, once per window', () => {
    vi.useFakeTimers({ now: 10_000 });
    const state = standing([]);
    const { safety, ran, notices, decisions } = build(reacting('retreat'), state);
    // Positive control: a listed player runs and says nothing about the list.
    safety.onPvpBlow('Rayzor', 10_000, true);
    expect(ran).toHaveLength(1);
    expect(decisions).toEqual([]);
    safety.onPvpBlow('Gorgo', 20_000, false);
    safety.onPvpBlow('Gorgo', 30_000, false);
    expect(ran).toHaveLength(3);
    const minutes = PVP_WINDOW_MS / 60_000;
    expect(notices).toEqual([t('session.safety.pvpUnlisted', { attacker: 'Gorgo', minutes })]);
    expect(decisions).toEqual([
      {
        at: 20_000,
        action: 'pvp timer',
        because: t('session.safety.whyPvpUnlisted', { attacker: 'Gorgo' }),
        acted: true
      }
    ]);
  });

  it('records no refusal where the settings would have done nothing anyway', () => {
    const state = standing([]);
    const config = { ...reacting('none'), enabled: false };
    const { safety, decisions } = build(config, state);
    safety.onPvpBlow('Rayzor', 10_000, true);
    expect(decisions).toEqual([]);
  });

  it('does not hang up once the setting is changed back', () => {
    vi.useFakeTimers({ now: 10_000 });
    const state = standing([]);
    const config = reacting('retreat-then-hangup');
    const { safety, hungUp } = build(config, state);
    safety.onPvpBlow('Rayzor', 10_000, true);
    config.safety.pvp = { notifyGang: false, action: 'retreat' };
    vi.setSystemTime(10_000 + PVP_WINDOW_MS);
    safety.considerHangingUp(state);
    expect(hungUp).toEqual([]);
  });

  it('is refused like any hang-up while the realm would still charge for it', () => {
    vi.useFakeTimers({ now: 10_000 });
    const state = standing([orc]);
    const config = reacting('retreat-then-hangup');
    const { safety, hungUp, decisions } = build(
      {
        ...config,
        safety: { ...config.safety, hangUp: { ...config.safety.hangUp, penalties: true } }
      },
      state,
      { clean: false, reasons: ['orc attacks on sight'], clearInMs: null }
    );
    safety.onPvpBlow('Rayzor', 10_000, true);
    vi.setSystemTime(10_000 + PVP_WINDOW_MS);
    safety.considerHangingUp(state);
    expect(hungUp).toEqual([]);
    expect(decisions.at(-1)).toMatchObject({ acted: false, refused: 'orc attacks on sight' });
  });
});

/* Todo 118: another player's @hangup, granted and let through, is the same hang-up. */
describe('hanging up on a remote', () => {
  const why = t('automation.remotes.whyRemote', { from: 'Sirkilla', raw: 'hangup' });

  const hangingUp = t('session.safety.hangingUpUnchargedSetting', { why });

  /* Rayzor was off for 3 hours and Cretin for 65 minutes: nothing dials after a hangup the client chose. */
  it('hangs up where the realm charges nothing, and says the character stays off', () => {
    const state = standing([]);
    const { safety, notices, hungUp, stoodDown } = build(
      automation({ penalties: false }, []),
      state
    );
    expect(safety.hangUpAsked(why)).toBe(true);
    expect(hungUp).toEqual(['client']);
    expect(notices).toEqual([t('session.safety.hangUpStaysOff', { notice: hangingUp })]);
    // 2026-12-05, Cretin: the loop and the walk end with it, and the record keeps it past a relaunch.
    expect(stoodDown).toEqual([why]);
  });

  /* `@relog` dials back (`remoteHangUps`), so it is not told the character stays off. */
  it('does not say the character stays off where the caller dials back', () => {
    const state = standing([]);
    const { safety, notices, hungUp, stoodDown } = build(
      automation({ penalties: false }, []),
      state
    );
    expect(safety.hangUpAsked(why, true)).toBe(true);
    expect(hungUp).toEqual(['client']);
    expect(notices).toEqual([hangingUp]);
    expect(stoodDown).toEqual([]);
  });

  it('is refused while the hang-up would be charged, as the client’s own is', () => {
    const state = standing([orc]);
    const { safety, hungUp, decisions } = build(automation({ penalties: true }, []), state, {
      clean: false,
      reasons: ['orc attacks on sight'],
      clearInMs: null
    });
    expect(safety.hangUpAsked(why)).toBe(false);
    expect(hungUp).toEqual([]);
    expect(decisions.at(-1)).toMatchObject({ acted: false, refused: 'orc attacks on sight' });
  });
});

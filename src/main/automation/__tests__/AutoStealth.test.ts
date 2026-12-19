import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { notesOf } from '../../app/copyMatch';

import { AutoStealth, type StealthEvents } from '../AutoStealth';
import { CommandQueue } from '../CommandQueue';
import type { DecisionKind } from '../../../shared/decisionSettings';
import { DEFAULT_CONFIG, type AutomationConfig, type CombatConfig } from '../../../shared/config';
import { EMPTY_CHARACTER, type CharacterState, type RoomOccupant } from '../../../shared/character';
import { classifyOccupant } from '../../../shared/mobs';

const automation: AutomationConfig = {
  ...DEFAULT_CONFIG.automation,
  pacing: { window: 8, minGapMs: 0, ackTimeoutMs: 1000 }
};

/** A backstabber with the switch on, unless told otherwise. */
const combat = (over: Partial<CombatConfig> = {}): CombatConfig => ({
  ...DEFAULT_CONFIG.automation.combat,
  opener: 'bs',
  hideForOpener: true,
  ...over
});

const mob = (name: string): RoomOccupant =>
  classifyOccupant(name, {
    players: new Set<string>(),
    mob: () => ({ disposition: 'hostile', uncertain: false, costly: 'never' })
  });

/** Standing seen in an empty, placed room, nothing swinging. */
function seen(over: Partial<CharacterState> = {}): CharacterState {
  const base = structuredClone(EMPTY_CHARACTER);
  return {
    ...base,
    phase: 'in-game',
    stealth: 'seen',
    room: { ...base.room, map: 7, number: 1241, name: 'Small Room', occupants: [] },
    ...over
  };
}

let sent: string[];
/** The decision each sent command carries (todo 119). */
let kinds: Array<DecisionKind | undefined>;
let notices: string[];
let queue: CommandQueue;

beforeEach(() => {
  vi.useFakeTimers();
  sent = [];
  notices = [];
  kinds = [];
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
  config = combat(),
  events: Partial<StealthEvents> = {},
  enabled = true,
  sneak = false
): AutoStealth =>
  new AutoStealth({ combat: config, movement: { sneak } }, enabled, queue, {
    notice: (m) => notices.push(m),
    combatOn: () => true,
    ...events
  });
const drain = (): void => void vi.advanceTimersByTime(500);

describe('standing still in an empty room', () => {
  it('hides a seen backstabber', () => {
    make().onCharacter(seen());
    drain();
    expect(sent).toEqual(['hide']);
    expect(kinds).toEqual(['hide-sneak']);
  });

  it('hides the moment a fight ends, inside the floor of an ask made before it', () => {
    const auto = make();
    auto.onCharacter(seen());
    drain();
    // The ask the floor is counted from.
    expect(sent).toEqual(['hide']);
    sent.length = 0;
    const state = seen();
    auto.onCharacter({ ...state, combat: { ...state.combat, attackers: ['mutant'] } });
    vi.advanceTimersByTime(1000);
    auto.onCharacter(seen());
    drain();
    expect(sent).toEqual(['hide']);
  });

  /* The server's own precondition: `Room.Mobs.Count == 0`. */
  it('does nothing with a monster in the room', () => {
    make().onCharacter(seen({ room: { ...seen().room, occupants: [mob('mutant')] } }));
    drain();
    expect(sent).toEqual([]);
  });

  it('does nothing while something is swinging', () => {
    const state = seen();
    make().onCharacter({ ...state, combat: { ...state.combat, attackers: ['mutant'] } });
    drain();
    expect(sent).toEqual([]);
  });

  /*
   * `hide` clears `Resting` (`HideCommand.cs:20`), so standing a hurt
   * character up to hide it is the wrong trade — unless the class carries
   * `ShadowHome`, below.
   */
  it('does nothing while resting', () => {
    const state = seen();
    make().onCharacter({ ...state, vitals: { ...state.vitals, resting: true } });
    drain();
    expect(sent).toEqual([]);
  });

  /*
   * With `ShadowHome` the two do not undo each other in either direction
   * (`HideCommand.cs:20`, `SneakCommand.cs:28`, `RestCommand.cs:31`), so the
   * character stays seated *and* gains the shadows — which is the whole of the
   * hide-rest-backstab loop the ability exists for (todo 17).
   */
  it('hides a resting character whose class rests in the shadows', () => {
    const state = seen();
    make(combat(), { restsHidden: () => true }).onCharacter({
      ...state,
      vitals: { ...state.vitals, resting: true }
    });
    drain();
    expect(sent).toEqual(['hide']);
  });

  it('does nothing once the answer is unknown or sneaking', () => {
    const auto = make();
    auto.onCharacter(seen({ stealth: 'unknown' }));
    auto.onCharacter(seen({ stealth: 'sneaking' }));
    drain();
    expect(sent).toEqual([]);
  });

  /* The sheet's figure is the roll for both commands (todo 104). */
  it('does nothing for a sheet that says Stealth 0, and says so once', () => {
    const stealth = make();
    const base = seen();
    const noSkill = { ...base, progress: { ...base.progress, stealthSkill: 0 } };
    stealth.onCharacter(noSkill);
    stealth.onCharacter(noSkill);
    drain();
    expect(sent).toEqual([]);
    expect(notesOf(notices, 'automation.stealth.noSkill')).toHaveLength(1);
  });

  it('does nothing across a move in flight, an escape, or a refused opener', () => {
    make(combat(), { moveInFlight: () => true }).onCharacter(seen());
    make(combat(), { escaping: () => true }).onCharacter(seen());
    make(combat(), { openerRefused: () => true }).onCharacter(seen());
    drain();
    expect(sent).toEqual([]);
  });

  it('is off by default, and only for a bs opener', () => {
    make(combat({ hideForOpener: false })).onCharacter(seen());
    make(combat({ opener: 'ju' })).onCharacter(seen());
    make(combat({ opener: '' })).onCharacter(seen());
    make(combat(), {}, false).onCharacter(seen());
    drain();
    expect(sent).toEqual([]);
  });

  /* The session's auto-combat switch governs the opener. */
  it('stands down with auto-combat off, unless a lap has the character', () => {
    const off = { combatOn: () => false };
    make(combat(), off).onCharacter(seen());
    drain();
    expect(sent).toEqual([]);
    make(combat(), { ...off, moving: () => true }).onCharacter(seen());
    drain();
    expect(sent).toEqual(['sn']);
  });

  /* A failed roll says `seen` again; the retry is floored, not once a prompt. */
  it('asks again at the stated rate, not once per status line', () => {
    const auto = make();
    auto.onCharacter(seen());
    vi.advanceTimersByTime(1000);
    auto.onCharacter(seen());
    drain();
    expect(sent).toEqual(['hide']);
    vi.advanceTimersByTime(4000);
    auto.onCharacter(seen());
    drain();
    expect(sent).toEqual(['hide', 'hide']);
  });
});

describe('while a lap or a route has the character', () => {
  it('sneaks instead', () => {
    make(combat(), { moving: () => true }).onCharacter(seen());
    drain();
    expect(sent).toEqual(['sn']);
  });

  /*
   * Cretin, 2026-12-19: hordelings that had bitten it followed it room after
   * room, printed after each room block, and every `sn` sent on the block was
   * refused. The arrival after a room where something swung is left alone for
   * `walk.followSettleMs`; the room where nothing swung is the control.
   */
  const arrival = (n: number, stealth: CharacterState['stealth'] = 'seen'): CharacterState =>
    seen({ stealth, room: { ...seen().room, arrival: n } });

  it('sends no sn on arriving with monsters following, and sneaks once the window passes', () => {
    const stealth = make(combat(), {
      moving: () => true,
      signs: { monsterSwung: (_now, state) => state.room.arrival === 1 }
    });
    stealth.onCharacter(arrival(1, 'unknown'));
    stealth.onCharacter(arrival(2));
    drain();
    expect(sent).toEqual([]);
    expect(notesOf(notices, 'automation.stealth.monstersFollowing')).toHaveLength(1);
    stealth.onCharacter(arrival(2));
    drain();
    expect(sent).toEqual(['sn']);
  });

  it('sneaks at once on arriving from a room where nothing swung', () => {
    const stealth = make(combat(), { moving: () => true, signs: { monsterSwung: () => false } });
    stealth.onCharacter(arrival(1, 'unknown'));
    stealth.onCharacter(arrival(2));
    drain();
    expect(sent).toEqual(['sn']);
  });
});

describe('the Stealth ceiling', () => {
  it('is said once, to a backstabber past 100, whatever the switch says', () => {
    const auto = make(combat({ hideForOpener: false }));
    const state = seen({ progress: { ...seen().progress, stealthSkill: 123 } });
    auto.onCharacter(state);
    auto.onCharacter(state);
    expect(notices).toHaveLength(1);
    expect(notices[0]).toContain('123');
  });

  it('is not said at or under 100, nor to a class with no backstab', () => {
    make().onCharacter(seen({ progress: { ...seen().progress, stealthSkill: 100 } }));
    make(combat({ opener: 'ju' })).onCharacter(
      seen({ progress: { ...seen().progress, stealthSkill: 140 } })
    );
    expect(notices).toEqual([]);
  });
});

// Auto-Sneak on Move asks whoever moves next, a leader included (the user, 2026-11-02).
describe('Auto-Sneak on Move', () => {
  const sneaker = (events: Partial<StealthEvents> = {}, enabled = true): AutoStealth =>
    make(
      combat({ opener: 'a', hideForOpener: false }),
      { combatOn: () => false, ...events },
      enabled,
      true
    );

  it('sneaks a seen character standing in an empty room, opener or not', () => {
    sneaker().onCharacter(seen());
    drain();
    expect(sent).toEqual(['sn']);
  });

  it('asks nothing of a character already sneaking or not known to be seen', () => {
    const stealth = sneaker();
    stealth.onCharacter(seen({ stealth: 'sneaking' }));
    stealth.onCharacter(seen({ stealth: 'unknown' }));
    drain();
    expect(sent).toEqual([]);
  });

  it('asks nothing with a monster in the room', () => {
    sneaker().onCharacter(seen({ room: { ...seen().room, occupants: [mob('orc')] } }));
    drain();
    expect(sent).toEqual([]);
  });

  it('asks nothing of a meditating character', () => {
    const base = seen();
    sneaker().onCharacter({ ...base, vitals: { ...base.vitals, meditating: true } });
    drain();
    expect(sent).toEqual([]);
  });

  it('asks nothing with automation switched off', () => {
    sneaker({}, false).onCharacter(seen());
    drain();
    expect(sent).toEqual([]);
  });

  it('says once that a character with no Stealth is not sneaked', () => {
    const stealth = sneaker();
    const base = seen();
    const none = { ...base, progress: { ...base.progress, stealthSkill: 0 } };
    stealth.onCharacter(none);
    stealth.onCharacter(none);
    drain();
    expect(sent).toEqual([]);
    expect(notesOf(notices, 'automation.stealth.noSkillMove')).toHaveLength(1);
    expect(notices).toHaveLength(1);
  });

  // The user, 2026-12-12: a log raft in the pack, give up after 3 tries (`SneakGiveUp`).
  it('asks nothing once sneaking is given up, and hides a backstabber still', () => {
    const base = seen();
    sneaker({ sneakGivenUp: () => true }).onCharacter(base);
    drain();
    expect(sent).toEqual([]);
    make(combat(), { sneakGivenUp: () => true }, true, true).onCharacter(base);
    drain();
    // Positive control: the same state still asks for the shadows standing alone.
    expect(sent).toEqual(['hide']);
  });

  it('hides a backstabber standing on its own, the better roll', () => {
    make(combat(), {}, true, true).onCharacter(seen());
    drain();
    expect(sent).toEqual(['hide']);
  });

  it('sneaks a backstabber following a leader, whose step can come at any moment', () => {
    const base = seen();
    make(combat(), {}, true, true).onCharacter({
      ...base,
      party: { ...base.party, following: 'Brakkle' }
    });
    drain();
    expect(sent).toEqual(['sn']);
  });

  /* Cretin following Festus a room a second sneaked every fourth or fifth room (2026-11-27). */
  it('asks again in each room a leader walks a follower into, and once per floor in one room', () => {
    const stealth = sneaker();
    const base = seen();
    const following = { ...base, party: { ...base.party, following: 'Festus' } };
    const arrived = (arrival: number): CharacterState => ({
      ...following,
      room: { ...following.room, arrival }
    });
    stealth.onCharacter(arrived(1));
    drain();
    expect(sent).toEqual(['sn']);
    stealth.onCharacter(arrived(1));
    drain();
    expect(sent).toEqual(['sn']);
    stealth.onCharacter(arrived(2));
    drain();
    stealth.onCharacter(arrived(3));
    drain();
    expect(sent).toEqual(['sn', 'sn', 'sn']);
  });

  it('keeps the floor on the hide for an opener in a new room', () => {
    const stealth = make(combat(), {}, true, true);
    stealth.onCharacter(seen());
    drain();
    expect(sent).toEqual(['hide']);
    stealth.onCharacter(seen({ room: { ...seen().room, arrival: 1 } }));
    drain();
    expect(sent).toEqual(['hide']);
  });
});

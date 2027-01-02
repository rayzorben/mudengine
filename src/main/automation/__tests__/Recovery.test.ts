import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CommandQueue } from '../CommandQueue';
import { FollowersWait } from '../FollowersWait';
import { fightIsHere, Recovery, type RecoverySettings } from '../Recovery';
import { fightSigns, HangUpWatch, MOB_ENGAGED_MS } from '../HangUp';
import { t } from '../../app/i18n';
import { tuning } from '../../app/tuning';
import { DEFAULT_CONFIG, type AutomationConfig, type HealthConfig } from '../../../shared/config';
import {
  EMPTY_CHARACTER,
  partyMember,
  type CharacterState,
  type FightSigns
} from '../../../shared/character';
import type { MobRule } from '../../../shared/mobRules';
import { DEFAULT_INTERNAL } from '../../../shared/internal';
import { MEDITATE_ABILITY } from '../../../shared/abilities';
import type { DecisionKind } from '../../../shared/decisionSettings';
import { wireItem } from '../../../shared/entities';

const automation: AutomationConfig = {
  ...DEFAULT_CONFIG.automation,
  pacing: { window: 8, minGapMs: 0, ackTimeoutMs: 1000 }
};

const health = (over: Partial<HealthConfig> = {}): HealthConfig => ({
  ...DEFAULT_CONFIG.automation.health,
  ...over
});

function state(
  over: Partial<CharacterState['vitals']> & Partial<CharacterState> = {}
): CharacterState {
  const base = structuredClone(EMPTY_CHARACTER);
  const { hp, hpMax, mana, manaMax, resting, meditating, ...rest } = over as Record<string, never> &
    Partial<CharacterState>;
  return {
    ...base,
    phase: 'in-game',
    ...rest,
    vitals: {
      ...base.vitals,
      ...(hp === undefined ? {} : { hp }),
      ...(hpMax === undefined ? {} : { hpMax }),
      ...(mana === undefined ? {} : { mana }),
      ...(manaMax === undefined ? {} : { manaMax }),
      ...(resting === undefined ? {} : { resting }),
      ...(meditating === undefined ? {} : { meditating })
    }
  };
}

/**
 * A fight with somebody in it.
 *
 * Spelled out rather than defaulted, because the whole of `fightIsHere` turns
 * on the difference between a combat flag with participants behind it and one
 * without: a test that got them for free could not tell the two apart.
 */
function fighting(over: Partial<CharacterState['combat']> = {}): CharacterState['combat'] {
  return { ...structuredClone(EMPTY_CHARACTER.combat), ...over };
}

/**
 * A room with one monster standing in it, of a kind `countThreats` is blind to.
 *
 * The disposition matters and is the point. `countThreats`, the guard *below*
 * `fightIsHere`, counts only `attacksOnSight === true`, so a `hostile` monster
 * makes these cases pass whether `fightIsHere` works or not — which is how two
 * of them passed against the broken predicate when they were first written.
 * `passive` and `null` (the realm cannot place it, or the alignment-dependent
 * answer with no `who` read yet) are the two the threat count is silent about,
 * so they isolate the thing under test.
 */
function withMob(name: string, disposition: 'passive' | null = null): CharacterState['room'] {
  const room = structuredClone(EMPTY_CHARACTER.room);
  room.occupants = [
    {
      name,
      kind: 'mob',
      disposition,
      uncertain: false,
      costly: 'never',
      charmed: false,
      petrified: false,
      hidden: false,
      free: false
    }
  ];
  return room;
}

let sent: string[];
/** The setting each sent command's decision files under, in send order. */
let kinds: (DecisionKind | undefined)[];
let queue: CommandQueue;

beforeEach(() => {
  vi.useFakeTimers();
  sent = [];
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

/** What a reload hands `Recovery`, around the block under test. */
const settings = (
  health: HealthConfig,
  enabled = true,
  party = DEFAULT_CONFIG.automation.party,
  mobRules: MobRule[] = []
): RecoverySettings => ({ health, enabled, party, combat: { mobRules } });

const make = (config: HealthConfig, enabled = true): Recovery =>
  new Recovery(settings(config, enabled), queue);

/** Runs the queue's pacing forward so whatever was proposed reaches `sent`. */
const drain = (): void => void vi.advanceTimersByTime(500);

describe('sitting down', () => {
  /* A monster row's wait (the gravedigger): rested up to it, and no further. */
  it('rests to the mana a monster here waits for, and stands at it', () => {
    const waiting = { name: 'gravedigger', wait: { health: 0, mana: 0.5 } };
    let wait: typeof waiting | null = waiting;
    const auto = new Recovery(settings(health({ useMeditate: false })), queue, {
      waitingOn: () => wait
    });
    auto.onCharacter(state({ mana: 11, manaMax: 100 }));
    drain();
    expect(sent).toEqual(['rest']);
    // Control: nothing waiting, the same mana sits nobody down.
    sent.length = 0;
    wait = null;
    vi.advanceTimersByTime(tuning().rest.askedMs);
    auto.onCharacter(state({ mana: 11, manaMax: 100 }));
    drain();
    expect(sent).toEqual([]);
    expect(auto.wouldRest(state({ mana: 11, manaMax: 100 }))).toBe(false);
    wait = waiting;
    expect(auto.wouldRest(state({ mana: 49, manaMax: 100 }))).toBe(true);
    expect(auto.wouldRest(state({ mana: 50, manaMax: 100 }))).toBe(false);
  });

  it('never rests in a room whose spell hurts, said once per room, and rests once it stops', () => {
    const said: string[] = [];
    let hurts: string | null = 'river damage';
    const auto = new Recovery(settings(health({ restBelow: 0.5 })), queue, {
      notice: (message) => void said.push(message),
      roomHurts: () => hurts
    });
    const river = state({ hp: 20, hpMax: 100 });
    auto.onCharacter(river);
    auto.onCharacter(river);
    drain();
    expect(sent).toEqual([]);
    expect(said).toEqual([t('automation.recovery.restHurts', { spell: 'river damage' })]);
    // The raft in the pack: the positive control.
    hurts = null;
    auto.onCharacter(river);
    drain();
    expect(sent).toEqual(['rest']);
  });

  it('rests below the threshold it was given', () => {
    make(health({ restBelow: 0.5 })).onCharacter(state({ hp: 20, hpMax: 100 }));
    drain();
    expect(sent).toEqual(['rest']);
    expect(kinds).toEqual(['rest-health']);
  });

  it('does nothing above it', () => {
    make(health({ restBelow: 0.5 })).onCharacter(state({ hp: 80, hpMax: 100 }));
    drain();
    expect(sent).toEqual([]);
  });

  /*
   * Stated rather than inherited from the shipped default, which is 0.35 since
   * the loop's health hold folded into this pair (2026-09-02). The claim being
   * made is about the threshold, not about what the client happens to ship
   * with -- a test that reads "off" out of the defaults asserts the default and
   * calls it the behaviour.
   */
  it('does nothing at all when the threshold is off', () => {
    make(health({ restBelow: 0, restTo: 0 })).onCharacter(state({ hp: 1, hpMax: 100 }));
    drain();
    expect(sent).toEqual([]);
  });

  /*
   * Unknown is not low. A maximum that has not arrived yet must never start
   * anything — the same rule that stops a meter painting red and a character
   * running from a fight it was winning.
   */
  it('does not rest on a health figure with no maximum behind it', () => {
    make(health({ restBelow: 0.5 })).onCharacter(state({ hp: 3 }));
    drain();
    expect(sent).toEqual([]);
  });

  /*
   * Being attacked breaks a rest, so one sent during a fight is a command spent
   * to be told so — out of the same budget the fight is being fought with.
   *
   * The test is what is *swinging*, so both halves are asserted: what this
   * character is attacking, and what is attacking it.
   */
  it('never rests while it is attacking something', () => {
    make(health({ restBelow: 0.5 })).onCharacter(
      state({ hp: 10, hpMax: 100, inCombat: true, combat: fighting({ target: 'cave worm' }) })
    );
    drain();
    expect(sent).toEqual([]);
  });

  it('never rests while something is attacking it', () => {
    make(health({ restBelow: 0.5 })).onCharacter(
      state({ hp: 10, hpMax: 100, inCombat: true, combat: fighting({ attackers: ['cave worm'] }) })
    );
    drain();
    expect(sent).toEqual([]);
  });

  /*
   * Something swinging at a character that was never formally engaged. The
   * guard this replaced read the combat flag alone and let this through.
   */
  it('never rests while something is swinging with no combat flag up', () => {
    make(health({ restBelow: 0.5 })).onCharacter(
      state({ hp: 10, hpMax: 100, inCombat: false, combat: fighting({ attackers: ['cave worm'] }) })
    );
    drain();
    expect(sent).toEqual([]);
  });

  /*
   * The reported delay, and the whole reason `fightIsHere` exists.
   *
   * After an escape the server leaves the combat flag up for a median 3,493ms
   * (44 retreats, measured) while the character stands a room away with
   * nothing swinging at it — and `CharacterTracker` has already cleared the
   * fight's participants on the confirmed move. Resting there is accepted by
   * the server, measured on a hand-typed `rest` in that very window
   * (`logs/2026-09-02_09-58-25_festus.mudcap.jsonl` t=94683), so waiting the
   * flag out spent three and a half seconds of a hurt character's time for
   * nothing.
   */
  it('rests with the combat flag still up once the fight is behind it', () => {
    make(health({ restBelow: 0.5 })).onCharacter(state({ hp: 10, hpMax: 100, inCombat: true }));
    drain();
    expect(sent).toEqual(['rest']);
  });

  /*
   * The three ways a real fight has the flag up and *nothing recorded behind
   * it*, all found by review before this shipped. Reading an empty pair as
   * "the fight is over" would have rested in the middle of every one.
   *
   * What tells them apart from an escape is the room: the thing being fought is
   * standing in it. So each of these asserts silence with an occupant present,
   * against the case above, which is the same flag with an empty room — and
   * each occupant is one `countThreats` cannot see, or the guard below would
   * be what refused and these would pass with the predicate broken.
   */
  it('never rests on the opening round of a fight a spell started', () => {
    // `Cast` is not in ATTACK_COMMANDS, so no target is bound and no blow has
    // landed yet: the flag is the only thing that has been said. This realm's
    // mystics open every fight this way.
    make(health({ restBelow: 0.5 })).onCharacter(
      state({ hp: 10, hpMax: 100, inCombat: true, room: withMob('cave worm') })
    );
    drain();
    expect(sent).toEqual([]);
  });

  it('never rests after a kill in a room that held two', () => {
    // `died` drops the dead name from both fields, and no `*Combat Off*` comes
    // while the survivor is still engaged.
    make(health({ restBelow: 0.5 })).onCharacter(
      state({ hp: 10, hpMax: 100, inCombat: true, room: withMob('big thug') })
    );
    drain();
    expect(sent).toEqual([]);
  });

  it('never rests in a fight it started with something that would not have attacked', () => {
    make(health({ restBelow: 0.5 })).onCharacter(
      state({ hp: 10, hpMax: 100, inCombat: true, room: withMob('giant rat', 'passive') })
    );
    drain();
    expect(sent).toEqual([]);
  });

  /* The status line says `(Resting)`, so nothing needs asking again. */
  it('does not ask twice while the status line says it is already resting', () => {
    make(health({ restBelow: 0.5 })).onCharacter(state({ hp: 10, hpMax: 100, resting: true }));
    drain();
    expect(sent).toEqual([]);
  });

  it('does nothing before the character is in the realm', () => {
    make(health({ restBelow: 0.5 })).onCharacter(
      state({ hp: 10, hpMax: 100, phase: 'authenticating' })
    );
    drain();
    expect(sent).toEqual([]);
  });

  it('does nothing while automation as a whole is off', () => {
    make(health({ restBelow: 0.5 }), false).onCharacter(state({ hp: 10, hpMax: 100 }));
    drain();
    expect(sent).toEqual([]);
  });
});

/*
 * A poisoned character cannot rest at all on GreaterMUD's engine.
 *
 * `RestCommand.cs:28` tests `GetAbility(Poison)` before anything else and
 * answers `You are poisoned!` instead of sitting the character down, so every
 * `rest` proposed there is a command spent to be told the same thing — and
 * nothing refused, so `askedUntil` expired and it asked again, for ever
 * (todo 17).
 */
describe('resting while poisoned', () => {
  const poisoned = (): Partial<CharacterState> => ({
    afflictions: {
      blind: 'no',
      poisoned: 'yes',
      diseased: 'no',
      held: 'no',
      confused: 'no',
      afraid: 'no'
    }
  });

  const onGreaterMud = (config: HealthConfig, said: string[] = []): Recovery =>
    new Recovery(settings(config), queue, {
      notice: (message) => void said.push(message),
      poisonRefusesRest: () => true
    });

  it('does not spend a command on a rest the realm will refuse', () => {
    onGreaterMud(health({ restBelow: 0.5 })).onCharacter(
      state({ hp: 20, hpMax: 100, ...poisoned() })
    );
    drain();
    expect(sent).toEqual([]);
  });

  it('says so once, naming the cure, and not again on every status line', () => {
    const said: string[] = [];
    const recovery = onGreaterMud(health({ restBelow: 0.5 }), said);
    for (let i = 0; i < 4; i += 1) {
      recovery.onCharacter(state({ hp: 20 - i, hpMax: 100, ...poisoned() }));
      drain();
    }
    expect(said.filter((line) => line === t('automation.recovery.restPoisoned'))).toHaveLength(1);
  });

  /*
   * The poison's wear-off line is the only thing that clears the flag. One
   * missed would stop every rest until a reconnect, so a poison that takes no
   * health for `rest.poisonQuietMs` is asked about with one `rest`.
   */
  it('tries one rest, and says so, once the poison has taken no health for a while', () => {
    const said: string[] = [];
    const recovery = onGreaterMud(health({ restBelow: 0.5 }), said);
    const quiet = tuning().rest.poisonQuietMs;
    const check = t('automation.recovery.restPoisonCheck', { seconds: quiet / 1000 });
    recovery.onCharacter(state({ hp: 30, hpMax: 100, ...poisoned() }));
    // A tick of the poison late in the wait starts the wait again.
    vi.advanceTimersByTime(quiet - 1000);
    recovery.onCharacter(state({ hp: 20, hpMax: 100, ...poisoned() }));
    vi.advanceTimersByTime(quiet - 1000);
    recovery.onCharacter(state({ hp: 20, hpMax: 100, ...poisoned() }));
    drain();
    expect(sent).toEqual([]);
    vi.advanceTimersByTime(1000);
    recovery.onCharacter(state({ hp: 20, hpMax: 100, ...poisoned() }));
    drain();
    expect(sent).toEqual(['rest']);
    expect(said.filter((line) => line === check)).toHaveLength(1);
    // Refused, so still poisoned: no second rest until the same time has gone by again.
    vi.advanceTimersByTime(tuning().rest.askedMs);
    recovery.onCharacter(state({ hp: 20, hpMax: 100, ...poisoned() }));
    drain();
    expect(sent).toEqual(['rest']);
  });

  /* The positive control: the same character, once the poison is stated gone. */
  it('rests the moment the poison is no longer stated', () => {
    const recovery = onGreaterMud(health({ restBelow: 0.5 }));
    recovery.onCharacter(state({ hp: 20, hpMax: 100, ...poisoned() }));
    drain();
    expect(sent).toEqual([]);
    recovery.onCharacter(
      state({
        hp: 20,
        hpMax: 100,
        afflictions: {
          blind: 'no',
          poisoned: 'no',
          diseased: 'no',
          held: 'no',
          confused: 'no',
          afraid: 'no'
        }
      })
    );
    drain();
    expect(sent).toEqual(['rest']);
  });

  /*
   * And it says it again for a second poisoning: it is a fact about the
   * character's situation, not a lesson about the realm.
   */
  it('says it again after the poison has come and gone and come back', () => {
    const said: string[] = [];
    const recovery = onGreaterMud(health({ restBelow: 0.5 }), said);
    recovery.onCharacter(state({ hp: 20, hpMax: 100, ...poisoned() }));
    drain();
    /*
     * Cured and back to full, so nothing is proposed in between — a rest
     * proposed here would arm `askedUntil` and the next line would return
     * before the poison check ran, which is not the sequence under test.
     */
    recovery.onCharacter(
      state({
        hp: 100,
        hpMax: 100,
        afflictions: {
          blind: 'no',
          poisoned: 'no',
          diseased: 'no',
          held: 'no',
          confused: 'no',
          afraid: 'no'
        }
      })
    );
    drain();
    recovery.onCharacter(state({ hp: 20, hpMax: 100, ...poisoned() }));
    drain();
    expect(said.filter((line) => line === t('automation.recovery.restPoisoned'))).toHaveLength(2);
  });

  /*
   * Unknown is not poisoned, and another engine does not have the rule. Both
   * rest: the worst case is the one command a broken rest already costs, and
   * refusing on either would be the client inventing a refusal.
   */
  it('rests where the condition is unstated, and on another engine', () => {
    onGreaterMud(health({ restBelow: 0.5 })).onCharacter(state({ hp: 20, hpMax: 100 }));
    drain();
    expect(sent).toEqual(['rest']);
    sent.length = 0;

    new Recovery(settings(health({ restBelow: 0.5 })), queue, {
      poisonRefusesRest: () => false
    }).onCharacter(state({ hp: 20, hpMax: 100, ...poisoned() }));
    drain();
    expect(sent).toEqual(['rest']);
  });
});

describe('a character that is already resting', () => {
  /*
   * The regression this whole describe exists for (2026-08-27,
   * `logs/2026-08-27_21-24-03_main.mudcap.jsonl`). A `restUntil` threshold sent
   * `l` on reaching it, believing a look would stand the character up. It does
   * not, so the flag stayed set, so the same status line was answered the same
   * way 431 times in fourteen seconds.
   *
   * Full health and resting is precisely the state that produced it, and the
   * only right answer is silence: resting blocks nothing, and the first step of
   * a walk or the first swing of a fight ends it without a command being spent.
   */
  it('sends nothing at full health', () => {
    make(health({ restBelow: 0.5 })).onCharacter(state({ hp: 100, hpMax: 100, resting: true }));
    drain();
    expect(sent).toEqual([]);
  });

  it('sends nothing when hurt, rather than a second rest', () => {
    make(health({ restBelow: 0.5 })).onCharacter(state({ hp: 20, hpMax: 100, resting: true }));
    drain();
    expect(sent).toEqual([]);
  });

  /*
   * The status line carries no maximum on this realm, so an unknown one is the
   * ordinary case rather than the exotic one — and it was what made the loop
   * fire even for a character below its threshold. Unknown must not start
   * anything here either.
   */
  it('sends nothing when no maximum ever arrived', () => {
    make(health({ restBelow: 0.5 })).onCharacter(state({ hp: 12, resting: true }));
    drain();
    expect(sent).toEqual([]);
  });

  /* The same, however many status lines arrive: there is no state to escalate. */
  it('stays silent across a burst of status lines', () => {
    const recovery = make(health({ restBelow: 0.5 }));
    for (let i = 0; i < 20; i += 1) {
      recovery.onCharacter(state({ hp: 101, hpMax: 101, resting: true }));
      drain();
    }
    expect(sent).toEqual([]);
  });

  it('sends nothing while meditating either', () => {
    make(health({ useMeditate: true, restBelowMana: 0.5 })).onCharacter(
      state({ mana: 100, manaMax: 100, meditating: true })
    );
    drain();
    expect(sent).toEqual([]);
  });
});

describe('having asked, before the flag has arrived', () => {
  /*
   * The burst this exists for (2026-09-02,
   * `logs/2026-09-02_09-08-19_festus.mudcap.jsonl`). Eight probe answers were
   * outstanding at login, so eight status lines came back before the first
   * `rest` was answered — and `(Resting)` is the *server's* answer, so on every
   * one of them the state still said "not resting" and the threshold still said
   * "sit down". Eight `You are now resting.` inside 80ms, seven of them spent
   * from the same budget a fight is fought with.
   *
   * The state guard is right and simply had nothing to say yet; what it needed
   * behind it is a memory of having asked.
   */
  it('asks once across a burst of status lines that predate the answer', () => {
    const recovery = make(health({ restBelow: 0.5 }));
    // Ten milliseconds apart, as the capture has them: all eight answers landed
    // inside 80ms, which is well inside the window a `rest` is trusted in.
    for (let i = 0; i < 8; i += 1) {
      recovery.onCharacter(state({ hp: 30, hpMax: 80 }));
      vi.advanceTimersByTime(10);
    }
    drain();
    expect(sent).toEqual(['rest']);
  });

  /*
   * Bounded, not permanent: a `rest` the server swallowed leaves the flag down
   * for ever, and a memory with no deadline behind it would leave the character
   * standing for ever with it. `rest.askedMs` is the window.
   */
  it('asks again once the window has lapsed with no flag', () => {
    const recovery = make(health({ restBelow: 0.5 }));
    recovery.onCharacter(state({ hp: 30, hpMax: 80 }));
    drain();
    vi.advanceTimersByTime(4000);
    recovery.onCharacter(state({ hp: 30, hpMax: 80 }));
    drain();
    expect(sent).toEqual(['rest', 'rest']);
  });

  /*
   * And released by the postcondition rather than by the clock: a rest confirmed
   * and then broken on the next line is re-proposed on that line, not after the
   * remainder of a timer that has already been answered.
   */
  it('is released the moment the flag arrives, so a break is answered at once', () => {
    const recovery = make(health({ restBelow: 0.5 }));
    recovery.onCharacter(state({ hp: 30, hpMax: 80 }));
    drain();
    recovery.onCharacter(state({ hp: 32, hpMax: 80, resting: true }));
    drain();
    recovery.onCharacter(state({ hp: 32, hpMax: 80 }));
    drain();
    expect(sent).toEqual(['rest', 'rest']);
  });

  /*
   * And the window read from outside, which is what holds a walk still (todo
   * 14). The two tests above assert it through what this module *sends*; the
   * walker and the lap read the window itself, and the safety argument for
   * making them wait on it is that it is bounded and self-clearing. Asserted
   * here rather than stubbed at the consumers, whose fixtures hand in a boolean
   * and so prove nothing about the thing they are waiting on (found in review).
   */
  it('is open from the moment the rest goes out, for outside readers', () => {
    const recovery = make(health({ restBelow: 0.5 }));
    expect(recovery.restInFlight).toBe(false);
    recovery.onCharacter(state({ hp: 30, hpMax: 80 }));
    drain();
    expect(recovery.restInFlight).toBe(true);
  });

  /*
   * A rest the queue refused (the stat screen open, the link down, a word the
   * realm does not have) is not on its way, so nothing holds a walk for it,
   * and the next line asks again.
   */
  it('stays closed for a rest the queue refused, and asks again', () => {
    const recovery = make(health({ restBelow: 0.5 }));
    queue.hold('the stat screen');
    recovery.onCharacter(state({ hp: 30, hpMax: 80 }));
    expect(recovery.restInFlight).toBe(false);
    queue.release();
    recovery.onCharacter(state({ hp: 30, hpMax: 80 }));
    drain();
    expect(sent).toEqual(['rest']);
    expect(recovery.restInFlight).toBe(true);
  });

  it('and closes on its own deadline, so nothing waiting on it can deadlock', () => {
    const recovery = make(health({ restBelow: 0.5 }));
    recovery.onCharacter(state({ hp: 30, hpMax: 80 }));
    drain();
    expect(recovery.restInFlight).toBe(true);
    // `tuning.rest.askedMs` is three seconds; a little past it is closed.
    vi.advanceTimersByTime(4000);
    expect(recovery.restInFlight).toBe(false);
  });

  it('and closes the instant the flag arrives, without waiting the deadline out', () => {
    const recovery = make(health({ restBelow: 0.5 }));
    recovery.onCharacter(state({ hp: 30, hpMax: 80 }));
    drain();
    expect(recovery.restInFlight).toBe(true);
    recovery.onCharacter(state({ hp: 32, hpMax: 80, resting: true }));
    expect(recovery.restInFlight).toBe(false);
  });
});

describe('the resting ceiling', () => {
  /*
   * `restBelow` describes how a rest *begins*; the server keeps a character
   * sitting long past it for free, so the first thing to break one above the
   * floor left the character standing for the whole recovery. Casting is one of
   * those things (2026-09-02: `c swan` answered a `(Resting)` prompt and the
   * flag was gone from every prompt after it), and standing regenerates six
   * times slower. `restTo` is what makes it rest, heal, rest, heal.
   */
  it('sits back down above the floor once a rest has been broken', () => {
    const recovery = make(health({ restBelow: 0.5, restTo: 0.9 }));
    // Sat down under the floor, and the flag confirms it.
    recovery.onCharacter(state({ hp: 30, hpMax: 80, resting: true }));
    drain();
    // A cast breaks it at 60% — above `restBelow`, below `restTo`.
    recovery.onCharacter(state({ hp: 48, hpMax: 80 }));
    drain();
    expect(sent).toEqual(['rest']);
  });

  /*
   * A line in the middle of a chunk sends no `rest`: the heal waits for the
   * chunk's last line, and a rest sent ahead of it is one the cast stands
   * back up. The figure is still seen, so the stretch it starts carries to
   * the last line, above the floor.
   */
  it('sends no rest from the middle of a chunk, and keeps the stretch its figure started', () => {
    let reading = true;
    // The regeneration spell's hook: its retry clock starts when it is asked, so it waits too.
    const spellAsked: number[] = [];
    const recovery = new Recovery(settings(health({ restBelow: 0.5, restTo: 0.9 })), queue, {
      chunk: { over: () => !reading },
      beforeRest: (asked) => spellAsked.push(asked.vitals.hp ?? -1)
    });
    recovery.onCharacter(state({ hp: 30, hpMax: 80 }));
    drain();
    expect(sent).toEqual([]);
    expect(spellAsked).toEqual([]);

    reading = false;
    recovery.onCharacter(state({ hp: 48, hpMax: 80 }));
    drain();
    expect(sent).toEqual(['rest']);
    expect(spellAsked).toEqual([48]);
  });

  /* Idle, the ceiling is full health: Soul stood at 77% after a cast above `restTo`. */
  it('rests on to full health when nothing else moves the character', () => {
    let idle = false;
    const recovery = new Recovery(settings(health({ restBelow: 0.5, restTo: 0.75 })), queue, {
      idle: () => idle
    });
    recovery.onCharacter(state({ hp: 30, hpMax: 100, resting: true }));
    drain();
    // Above restTo and walking: the stretch ends as before.
    recovery.onCharacter(state({ hp: 80, hpMax: 100, resting: true }));
    drain();
    expect(sent).toEqual([]);
    idle = true;
    recovery.onCharacter(state({ hp: 30, hpMax: 100, resting: true }));
    recovery.onCharacter(state({ hp: 80, hpMax: 100 }));
    drain();
    expect(sent).toEqual(['rest']);
    // Full: nothing to ask.
    recovery.onCharacter(state({ hp: 100, hpMax: 100 }));
    drain();
    expect(sent).toEqual(['rest']);
  });

  /* And stops at the ceiling rather than at the next thing to break a rest. */
  it('stops asking at the ceiling', () => {
    const recovery = make(health({ restBelow: 0.5, restTo: 0.9 }));
    recovery.onCharacter(state({ hp: 30, hpMax: 80, resting: true }));
    drain();
    recovery.onCharacter(state({ hp: 76, hpMax: 80 }));
    drain();
    expect(sent).toEqual([]);
  });

  /*
   * Off is off: 0 is the single sit-down at the floor, which is what this
   * module did before the pair existed.
   */
  it('does nothing above the floor when the ceiling is 0', () => {
    const recovery = make(health({ restBelow: 0.5, restTo: 0 }));
    recovery.onCharacter(state({ hp: 30, hpMax: 80, resting: true }));
    drain();
    recovery.onCharacter(state({ hp: 48, hpMax: 80 }));
    drain();
    expect(sent).toEqual([]);
  });

  /*
   * Armed by the wire, not by the proposal: a rest the *player* typed is one
   * they want the benefit of, and the ceiling carries it on the same way.
   */
  it('carries on a rest the client never proposed', () => {
    const recovery = make(health({ restBelow: 0, restTo: 0.9 }));
    recovery.onCharacter(state({ hp: 48, hpMax: 80, resting: true }));
    drain();
    recovery.onCharacter(state({ hp: 54, hpMax: 80 }));
    drain();
    expect(sent).toEqual(['rest']);
  });

  /*
   * Unknown is not low, for continuing a stretch of resting as well as for
   * starting one — and the stretch is *ended* rather than left open on a figure
   * nothing has restated.
   */
  it('does not carry on without a maximum, and does not resume when one returns', () => {
    const recovery = make(health({ restBelow: 0.5, restTo: 0.9 }));
    recovery.onCharacter(state({ hp: 30, hpMax: 80, resting: true }));
    drain();
    recovery.onCharacter(state({ hp: 48 }));
    drain();
    expect(sent).toEqual([]);
    recovery.onCharacter(state({ hp: 48, hpMax: 80 }));
    drain();
    expect(sent).toEqual([]);
  });

  /* A new session rests nobody on the strength of the last one. */
  it('forgets the stretch on reset', () => {
    const recovery = make(health({ restBelow: 0.5, restTo: 0.9 }));
    recovery.onCharacter(state({ hp: 30, hpMax: 80, resting: true }));
    drain();
    recovery.reset();
    recovery.onCharacter(state({ hp: 48, hpMax: 80 }));
    drain();
    expect(sent).toEqual([]);
  });
});

describe('meditating', () => {
  it('meditates on low mana', () => {
    make(health({ useMeditate: true, restBelowMana: 0.5 })).onCharacter(
      state({ mana: 10, manaMax: 100 })
    );
    drain();
    expect(sent).toEqual(['med']);
    expect(kinds).toEqual(['med-mana']);
  });

  /* Todo 50: on by default, and an `abil` list is what says the character has it. */
  it('meditates by default while nothing has said whether the character has Meditate', () => {
    make(health({ restBelowMana: 0.5 })).onCharacter(state({ mana: 10, manaMax: 100 }));
    drain();
    expect(sent).toEqual(['med']);
  });

  it('rests for mana when a complete abil list has no Meditate', () => {
    make(health({ useMeditate: true, restBelowMana: 0.5 })).onCharacter(
      state({ mana: 10, manaMax: 100, abilities: { sums: { 31: 0 }, complete: true, at: 1 } })
    );
    drain();
    expect(sent).toEqual(['rest']);
  });

  it('meditates when the abil list shows Meditate', () => {
    make(health({ useMeditate: true, restBelowMana: 0.5 })).onCharacter(
      state({
        mana: 10,
        manaMax: 100,
        abilities: { sums: { [MEDITATE_ABILITY]: 1 }, complete: true, at: 1 }
      })
    );
    drain();
    expect(sent).toEqual(['med']);
  });

  it('never meditates with the switch off, whatever the listing says', () => {
    make(health({ useMeditate: false, restBelowMana: 0.5 })).onCharacter(
      state({
        mana: 10,
        manaMax: 100,
        abilities: { sums: { [MEDITATE_ABILITY]: 1 }, complete: true, at: 1 }
      })
    );
    drain();
    expect(sent).toEqual(['rest']);
  });

  /*
   * A warrior's status line carries no `MA=` at all, and `med` for one is
   * answered `Your command had no effect.` — in the room, once per status line,
   * for as long as the setting was on.
   */
  it('never meditates for a class with no mana', () => {
    make(health({ useMeditate: true, restBelowMana: 0.5 })).onCharacter(
      state({ hp: 30, hpMax: 30 })
    );
    drain();
    expect(sent).toEqual([]);
  });

  /* Health first unless the player says otherwise: the one that decides whether the character is alive. */
  it('rests rather than meditating when both are low', () => {
    make(health({ useMeditate: true, restBelow: 0.5, restBelowMana: 0.5 })).onCharacter(
      state({ hp: 10, hpMax: 100, mana: 10, manaMax: 100 })
    );
    drain();
    expect(sent).toEqual(['rest']);
  });

  /* The user, 2026-10-03: Meditate Before Resting puts mana first. */
  it('meditates first when both are low and meditating comes first', () => {
    make(
      health({ useMeditate: true, restBelow: 0.5, restBelowMana: 0.5, meditateFirst: true })
    ).onCharacter(state({ hp: 10, hpMax: 100, mana: 10, manaMax: 100 }));
    drain();
    expect(sent).toEqual(['med']);
  });

  it('switches from resting to meditating once health is back, without standing up', () => {
    const recovery = make(
      health({ useMeditate: true, restBelow: 0.5, restTo: 0.9, restBelowMana: 0.5 })
    );
    recovery.onCharacter(state({ hp: 50, hpMax: 100, mana: 10, manaMax: 100, resting: true }));
    drain();
    // Positive control: still short of restTo, the rest goes on.
    expect(sent).toEqual([]);
    recovery.onCharacter(state({ hp: 95, hpMax: 100, mana: 10, manaMax: 100, resting: true }));
    drain();
    expect(sent).toEqual(['med']);
  });

  it('sends the switch once, not on every line while it is unanswered', () => {
    const recovery = make(
      health({ useMeditate: true, restBelow: 0.5, restTo: 0.9, restBelowMana: 0.5 })
    );
    const back = state({ hp: 95, hpMax: 100, mana: 10, manaMax: 100, resting: true });
    recovery.onCharacter(back);
    recovery.onCharacter(back);
    recovery.onCharacter(back);
    drain();
    expect(sent).toEqual(['med']);
  });

  it('does not switch with something in the room that attacks on sight', () => {
    const recovery = make(
      health({ useMeditate: true, restBelow: 0.5, restTo: 0.9, restBelowMana: 0.5 })
    );
    const back = state({ hp: 95, hpMax: 100, mana: 10, manaMax: 100, resting: true });
    const threat = {
      name: 'giant rat',
      kind: 'mob' as const,
      disposition: 'hostile' as const,
      uncertain: false,
      costly: 'never' as const,
      charmed: false,
      petrified: false,
      hidden: false,
      free: false
    };
    recovery.onCharacter({ ...back, room: { ...back.room, occupants: [threat] } });
    drain();
    expect(sent).toEqual([]);
    // Positive control: the rat gone, the switch goes.
    recovery.onCharacter(back);
    drain();
    expect(sent).toEqual(['med']);
  });

  it('switches from meditating to resting once mana is back', () => {
    const recovery = make(
      health({
        useMeditate: true,
        restBelow: 0.5,
        restBelowMana: 0.5,
        restToMana: 0.9,
        meditateFirst: true
      })
    );
    recovery.onCharacter(state({ hp: 10, hpMax: 100, mana: 89, manaMax: 100, meditating: true }));
    drain();
    expect(sent).toEqual([]);
    // At restToMana, short of full (the user, 2026-12-24).
    recovery.onCharacter(state({ hp: 10, hpMax: 100, mana: 90, manaMax: 100, meditating: true }));
    drain();
    expect(sent).toEqual(['rest']);
  });

  /* Cretin, 2026-12-24: 140/406 and 250/270 with Rest To Mana at 77%, and a typed `rest` went back to `med`. */
  it('rests at once, and stays resting, with mana over its line and short of full', () => {
    const cretin = health({
      useMeditate: true,
      restBelow: 0.65,
      restTo: 0.9,
      restBelowMana: 0.4,
      restToMana: 0.77,
      meditateFirst: true
    });
    const vitals = { hp: 140, hpMax: 406, manaMax: 270 };
    make(cretin).onCharacter(state({ ...vitals, mana: 250 }));
    drain();
    expect(sent).toEqual(['rest']);
    sent.length = 0;
    const down = make(cretin);
    down.onCharacter(state({ ...vitals, mana: 250, resting: true }));
    drain();
    expect(sent).toEqual([]);
    // Positive control: under the line, the rest goes over to `med`.
    down.onCharacter(state({ ...vitals, mana: 200, resting: true }));
    drain();
    expect(sent).toEqual(['med']);
  });

  /*
   * The user, 2026-12-11: Meditate Before Resting asks neither Use Meditate
   * nor the mana pair. The mana meditated back is what heal spells are cast from.
   */
  it('meditates before a rest for health with Use Meditate off and no mana line set', () => {
    make(health({ useMeditate: false, restBelow: 0.5, meditateFirst: true })).onCharacter(
      state({ hp: 10, hpMax: 100, mana: 90, manaMax: 100 })
    );
    drain();
    expect(sent).toEqual(['med']);
  });

  it('rests at once with mana full, and never meditates with health above its line', () => {
    const recovery = make(health({ useMeditate: false, restBelow: 0.5, meditateFirst: true }));
    recovery.onCharacter(state({ hp: 90, hpMax: 100, mana: 10, manaMax: 100 }));
    drain();
    expect(sent).toEqual([]);
    // Positive control: health under its line and mana full, the rest goes.
    recovery.onCharacter(state({ hp: 10, hpMax: 100, mana: 100, manaMax: 100 }));
    drain();
    expect(sent).toEqual(['rest']);
  });

  // Soul, OCI, 2027-01-02 17:57:37 UTC: 416/700 and 7/115, meditating in the default gear.
  it('dresses a rest for health as mana first until mana is at its line', () => {
    const soul = make(
      health({ restBelow: 0.75, restTo: 0.85, restToMana: 0.5, meditateFirst: true })
    );
    const at = (mana: number, meditating: boolean): string | null =>
      soul.dressFor(state({ hp: 416, hpMax: 700, mana, manaMax: 115, meditating }));
    expect(at(7, true)).toBe('mana-first');
    // A heal cast broke the meditation: still the same rest.
    expect(at(9, false)).toBe('mana-first');
    expect(at(58, true)).toBe('hp');
  });

  it('dresses for mana wherever the med is for mana, and for none it would not send', () => {
    const lines = health({ restBelow: 0.5, restBelowMana: 0.4, useMeditate: true });
    const low = { hpMax: 100, mana: 10, manaMax: 100 };
    expect(make(lines).dressFor(state({ hp: 100, ...low }))).toBe('mana');
    // Poisoned, the game refuses the rest for health, and `med` is what goes.
    const sick = state({ hp: 10, ...low });
    sick.afflictions = { ...sick.afflictions, poisoned: 'yes' };
    const poisoned = new Recovery(settings(lines), queue, { poisonRefusesRest: () => true });
    expect(poisoned.dressFor(sick)).toBe('mana');
    poisoned.onCharacter(sick);
    drain();
    expect(sent).toEqual(['med']);
    // A room whose own spell hurts is not meditated in.
    const river = new Recovery(settings(lines), queue, { roomHurts: () => 'river' });
    expect(river.dressFor(state({ hp: 100, ...low }))).toBeNull();
  });

  it('switches a rest for health over to meditating while mana is short of full', () => {
    const recovery = make(health({ useMeditate: false, restBelow: 0.5, meditateFirst: true }));
    recovery.onCharacter(state({ hp: 10, hpMax: 100, mana: 90, manaMax: 100, resting: true }));
    drain();
    expect(sent).toEqual(['med']);
  });

  it('rests where mana is unknown or the abil list has no Meditate', () => {
    make(health({ restBelow: 0.5, meditateFirst: true })).onCharacter(
      state({ hp: 10, hpMax: 100 })
    );
    drain();
    expect(sent).toEqual(['rest']);
    sent.length = 0;
    make(health({ restBelow: 0.5, meditateFirst: true })).onCharacter(
      state({
        hp: 10,
        hpMax: 100,
        mana: 10,
        manaMax: 100,
        abilities: { sums: { 31: 0 }, complete: true, at: 1 }
      })
    );
    drain();
    expect(sent).toEqual(['rest']);
  });

  it('meditating with health still low and resting first switches to the rest at once', () => {
    make(health({ useMeditate: true, restBelow: 0.5, restBelowMana: 0.5 })).onCharacter(
      state({ hp: 10, hpMax: 100, mana: 10, manaMax: 100, meditating: true })
    );
    drain();
    expect(sent).toEqual(['rest']);
  });
});

describe('with a threat in the room', () => {
  it('does not sit down while something that attacks on sight is here', () => {
    const auto = make(health({ restBelow: 0.5 }));
    const threat = {
      name: 'giant rat',
      kind: 'mob' as const,
      disposition: 'hostile' as const,
      uncertain: false,
      costly: 'never' as const,
      charmed: false,
      petrified: false,
      hidden: false,
      free: false
    };
    const hurt = state({ hp: 10, hpMax: 100 });
    auto.onCharacter({ ...hurt, room: { ...hurt.room, occupants: [threat] } });
    drain();
    expect(sent).toEqual([]);
    auto.onCharacter(hurt);
    drain();
    expect(sent).toEqual(['rest']);
  });
});

/*
 * Festus on the Lorthan River, 2026-11-17 (Paradigm): `rest` on the prompt of
 * an empty room, a thin muck crab and two water pixies in behind it, and the
 * rest broken by the first blow.
 */
describe('monsters that follow the character in', () => {
  const crab = {
    name: 'thin muck crab',
    kind: 'mob' as const,
    disposition: 'hostile' as const,
    uncertain: false,
    costly: 'never' as const,
    charmed: false,
    petrified: false,
    hidden: false,
    free: false
  };
  const hurt = (arrival: number, occupants: (typeof crab)[] = []): CharacterState => {
    const s = state({ hp: 10, hpMax: 100 });
    return { ...s, room: { ...s.room, arrival, occupants } };
  };

  it('drops a rest at the send when a monster moved in while it waited its turn', () => {
    // A gap between sends, so the rest waits behind the command ahead of it.
    const paced = new CommandQueue(
      { ...automation, pacing: { ...automation.pacing, minGapMs: 200 } },
      { send: (command) => sent.push(command) }
    );
    const refusals: (string | undefined)[] = [];
    try {
      const auto = new Recovery(settings(health({ restBelow: 0.5 })), paced, {
        decided: (decision) => refusals.push(decision.refused)
      });
      paced.enqueue({ command: 'st', priority: 'probe' });
      auto.onCharacter(hurt(0));
      expect(auto.restInFlight).toBe(true);
      expect(sent).toEqual(['st']);
      auto.onCharacter(hurt(0, [crab]));
      drain();
      expect(sent).toEqual(['st']);
      // Nothing is on its way any more: no walk or lap holds for it, and it is recorded.
      expect(auto.restInFlight).toBe(false);
      expect(refusals).toEqual([t('automation.recovery.refusalMovedIn')]);
      // Control: the same wait with nobody moving in, and the rest goes out.
      paced.enqueue({ command: 'st', priority: 'probe' });
      auto.onCharacter(hurt(0));
      expect(sent).toEqual(['st', 'st']);
      drain();
      expect(sent).toEqual(['st', 'st', 'rest']);
    } finally {
      paced.dispose();
    }
  });

  /* In a lair `RestAway` takes the line over and `Recovery` is not shown the arrival. */
  it('asks the state as it stands at the send, not the last line it was shown', () => {
    const paced = new CommandQueue(
      { ...automation, pacing: { ...automation.pacing, minGapMs: 200 } },
      { send: (command) => sent.push(command) }
    );
    try {
      let now = hurt(0);
      const auto = new Recovery(settings(health({ restBelow: 0.5 })), paced, {
        stateNow: () => now
      });
      paced.enqueue({ command: 'st', priority: 'probe' });
      auto.onCharacter(now);
      now = hurt(0, [crab]);
      drain();
      expect(sent).toEqual(['st']);
      // The drop closes the window itself, with no line shown to `Recovery`.
      expect(auto.restInFlight).toBe(false);
      // Control: the room as it was shown, and the rest goes out.
      now = hurt(0);
      paced.enqueue({ command: 'st', priority: 'probe' });
      auto.onCharacter(now);
      drain();
      expect(sent).toEqual(['st', 'st', 'rest']);
    } finally {
      paced.dispose();
    }
  });

  it('waits after a step for what follows before sitting down', () => {
    let followed = true;
    const auto = new Recovery(settings(health({ restBelow: 0.5 })), queue, {
      followed: () => followed
    });
    // Stepped into an empty room, hurt: nothing yet, and nothing claimed.
    auto.onCharacter(hurt(1));
    drain();
    expect(sent).toEqual([]);
    expect(auto.restInFlight).toBe(false);
    // Nobody followed inside the wait: the rest goes.
    followed = false;
    auto.onCharacter(hurt(1));
    drain();
    expect(sent).toEqual(['rest']);
  });
});

describe('the wait for what follows a step', () => {
  const at = (arrival: number): CharacterState => {
    const s = state();
    return { ...s, room: { ...s.room, arrival } };
  };

  it('runs from the line the room arrived on, for the measured time', () => {
    const wait = new FollowersWait();
    wait.note(at(3), 1000);
    wait.note(at(4), 2000);
    expect(wait.awaited(2000)).toBe(true);
    // A reprint of the same room does not start it again.
    wait.note(at(4), 3000);
    expect(wait.awaited(2000 + tuning().rest.followersMs - 1)).toBe(true);
    expect(wait.awaited(2000 + tuning().rest.followersMs)).toBe(false);
  });

  it('does not wait in the first room seen, which nothing was stepped into', () => {
    const wait = new FollowersWait();
    wait.note(at(7), 1000);
    expect(wait.awaited(1000)).toBe(false);
    // Control: the next room is waited in, and a reset forgets it.
    wait.note(at(8), 1000);
    expect(wait.awaited(1000)).toBe(true);
    wait.reset();
    expect(wait.awaited(1000)).toBe(false);
  });
});

/* Sitting down because the leader has: out of combat, and `med` only with mana. */
describe('resting with the leader', () => {
  const member = (name: string, activity: { state: 'resting' } | { state: 'meditating' } | null) =>
    partyMember(name, { activity, health: 1 });
  const together = (activity: { state: 'resting' } | { state: 'meditating' } | null) => ({
    following: 'Soul',
    members: [member('Vaelor', null), member('Soul', activity)],
    engaged: {},
    threatened: {}
  });
  const withLeader = (): Recovery =>
    new Recovery(
      settings({ ...DEFAULT_CONFIG.automation.health, useMeditate: false }, true, {
        ...DEFAULT_CONFIG.automation.party,
        assistLeader: false,
        defendParty: false,
        restWithLeader: true,
        askForHealBelow: 0
      }),
      queue
    );

  it('rests when the leader rests', () => {
    withLeader().onCharacter(state({ hp: 100, hpMax: 100, party: together({ state: 'resting' }) }));
    drain();
    expect(sent).toEqual(['rest']);
    expect(kinds).toEqual(['rest-with-leader']);
  });

  it('goes down with a meditating leader only as a class with mana, resting where it does not meditate', () => {
    withLeader().onCharacter(
      state({
        hp: 100,
        hpMax: 100,
        mana: null,
        manaMax: null,
        party: together({ state: 'meditating' })
      })
    );
    drain();
    expect(sent).toEqual([]);
    withLeader().onCharacter(
      state({
        hp: 100,
        hpMax: 100,
        mana: 50,
        manaMax: 50,
        party: together({ state: 'meditating' })
      })
    );
    drain();
    expect(sent).toEqual(['rest']);
  });

  it('does nothing while the leader is up, in a fight, or when not asked', () => {
    withLeader().onCharacter(state({ hp: 100, hpMax: 100, party: together(null) }));
    withLeader().onCharacter(
      state({
        hp: 100,
        hpMax: 100,
        inCombat: true,
        // A fight with something in it: the flag on its own is the *stale* one
        // an escape leaves behind, and sitting down in that is the point of
        // `fightIsHere`.
        combat: fighting({ target: 'cave worm' }),
        party: together({ state: 'resting' })
      })
    );
    new Recovery(settings({ ...DEFAULT_CONFIG.automation.health }), queue).onCharacter(
      state({ hp: 100, hpMax: 100, party: together({ state: 'resting' }) })
    );
    drain();
    expect(sent).toEqual([]);
  });
});

/*
 * Captured 2026-09-04 on the sanctioned realm: a mystic's `med` answered
 * `Your command had no effect.` on every status line for as long as its Kai
 * was under `restBelowMana` — one refused command every three seconds, all
 * evening. `askedUntil` bounds a rest the server swallowed; this is the
 * server *answering*, and the answer is read.
 */
describe('a verb the realm refuses', () => {
  const low = (): CharacterState => state({ hp: 334, hpMax: 334, mana: 0, manaMax: 30 });

  /* And mana is rested for with `rest` from then on (the user, 2026-10-03). */
  it('stops proposing med once the realm says it had no effect, says so once, and rests instead', () => {
    const notices: [string, DecisionKind | undefined][] = [];
    const recovery = new Recovery(
      settings(health({ useMeditate: true, restBelowMana: 0.3 })),
      queue,
      {
        notice: (message, decision) => notices.push([message, decision])
      }
    );
    recovery.onCharacter(low());
    drain();
    expect(sent).toEqual(['med']);

    recovery.noteNoEffect('med');
    recovery.noteNoEffect('med');
    for (let i = 0; i < 5; i += 1) {
      vi.advanceTimersByTime(4000);
      recovery.onCharacter(low());
    }
    drain();
    expect(sent.filter((command) => command === 'med')).toEqual(['med']);
    expect(sent).toContain('rest');
    expect(notices).toEqual([[t('automation.recovery.verbRefused', { verb: 'med' }), 'med-mana']]);
  });

  it("is not moved by a refusal of somebody else's command", () => {
    const recovery = make(health({ useMeditate: true, restBelowMana: 0.3 }));
    recovery.noteNoEffect('flee');
    recovery.noteNoEffect(null);
    recovery.onCharacter(low());
    drain();
    expect(sent).toEqual(['med']);
  });

  /*
   * `captures/009:141`: `hid` echoed at the prompt, `bs k` typed ahead and
   * echoed on a bare line, and `Your command had no effect.` for the second.
   * A refusal of `med` that arrives with no `med` outstanding — before one
   * was proposed, or after the answer's deadline — is somebody else's.
   */
  it('honours a refusal only while its own ask is outstanding', () => {
    const recovery = make(health({ useMeditate: true, restBelowMana: 0.3 }));
    recovery.noteNoEffect('med');
    recovery.onCharacter(low());
    drain();
    expect(sent).toEqual(['med']);
    vi.advanceTimersByTime(DEFAULT_INTERNAL.tuning.rest.askedMs + 1);
    recovery.noteNoEffect('med');
    recovery.onCharacter(low());
    drain();
    expect(sent).toEqual(['med', 'med']);
  });

  it('asks again on a new connection', () => {
    const recovery = make(health({ useMeditate: true, restBelowMana: 0.3 }));
    recovery.onCharacter(low());
    drain();
    recovery.noteNoEffect('med');
    vi.advanceTimersByTime(4000);
    recovery.onCharacter(low());
    drain();
    expect(sent).toEqual(['med', 'rest']);
    recovery.reset();
    recovery.onCharacter(low());
    drain();
    expect(sent).toEqual(['med', 'rest', 'med']);
  });
});

/*
 * A walk standing still before a trap names the health it wants
 * (`Walker.restingFor`), and that figure is above `restBelow` by construction
 * — so the module that owns resting is told it, and rests to it.
 */
describe('a figure a walk is waiting for', () => {
  it('rests to it above the floor', () => {
    const recovery = make(health({ restBelow: 0.35 }));
    recovery.needAtLeast(111);
    recovery.onCharacter(state({ hp: 100, hpMax: 165 }));
    drain();
    expect(sent).toEqual(['rest']);
  });

  it('and not once it is reached, nor once the walk lets go', () => {
    const recovery = make(health({ restBelow: 0.35 }));
    recovery.needAtLeast(111);
    recovery.onCharacter(state({ hp: 111, hpMax: 165 }));
    drain();
    expect(sent).toEqual([]);
    recovery.needAtLeast(null);
    recovery.onCharacter(state({ hp: 100, hpMax: 165 }));
    drain();
    expect(sent).toEqual([]);
  });

  it('is forgotten on reset', () => {
    const recovery = make(health({ restBelow: 0.35 }));
    recovery.needAtLeast(111);
    recovery.reset();
    recovery.onCharacter(state({ hp: 100, hpMax: 165 }));
    drain();
    expect(sent).toEqual([]);
  });
});

/*
 * Todo 818: MegaMUD's *Not Hostile* is for resting in the room before the
 * fight, and a `friend` will not attack at all. A row saying so is believed
 * over the realm's `hostile`; the control is the same room with no row.
 */
describe('resting beside what a row says does not attack first', () => {
  const thug = (): CharacterState['room'] => {
    const room = withMob('thug');
    room.occupants = room.occupants.map((who) => ({ ...who, disposition: 'hostile' as const }));
    return room;
  };
  const hurt = () => state({ hp: 20, hpMax: 100, room: thug() });

  it('does not rest beside a monster the realm says attacks on sight', () => {
    new Recovery(settings(health({ restBelow: 0.5 })), queue).onCharacter(hurt());
    drain();
    expect(sent).toEqual([]);
  });

  it('rests beside it when its row says it does not attack first', () => {
    const rows: MobRule[] = [{ mob: 'thug', treat: 'default', notHostile: true }];
    new Recovery(
      settings(health({ restBelow: 0.5 }), true, DEFAULT_CONFIG.automation.party, rows),
      queue
    ).onCharacter(hurt());
    drain();
    expect(sent).toEqual(['rest']);
  });

  it('rests beside a friend, and a reload brings the row in', () => {
    const recovery = new Recovery(settings(health({ restBelow: 0.5 })), queue);
    recovery.configure(
      settings(health({ restBelow: 0.5 }), true, DEFAULT_CONFIG.automation.party, [
        { mob: 'thug', treat: 'friend' }
      ])
    );
    recovery.onCharacter(hurt());
    drain();
    expect(sent).toEqual(['rest']);
  });
});

/*
 * Todo 825: `restToMana` carries a stretch of meditating as `restTo` carries a
 * rest, and a stretch of either begins when the figure is seen under its
 * floor, not only when the character is seen sitting.
 */
describe('meditating to a line, and resting to one from the floor', () => {
  const full = { hp: 100, hpMax: 100 };

  it('meditates under the floor, and again after a break, until the line', () => {
    const recovery = make(
      health({ useMeditate: true, restBelow: 0, restBelowMana: 0.3, restToMana: 0.8 })
    );
    recovery.onCharacter(state({ ...full, mana: 20, manaMax: 100 }));
    drain();
    expect(sent).toEqual(['med']);
    recovery.onCharacter(state({ ...full, mana: 40, manaMax: 100, meditating: true }));
    // A cast breaks it at 50%: above the floor, under the line.
    recovery.onCharacter(state({ ...full, mana: 50, manaMax: 100 }));
    drain();
    expect(sent).toEqual(['med', 'med']);
    vi.advanceTimersByTime(DEFAULT_INTERNAL.tuning.rest.askedMs);
    recovery.onCharacter(state({ ...full, mana: 80, manaMax: 100 }));
    drain();
    expect(sent).toEqual(['med', 'med']);
  });

  it('carries on to the line from the floor, never having been seen meditating', () => {
    const recovery = make(
      health({ useMeditate: true, restBelow: 0, restBelowMana: 0.3, restToMana: 0.8 })
    );
    recovery.onCharacter(state({ ...full, mana: 20, manaMax: 100 }));
    drain();
    vi.advanceTimersByTime(DEFAULT_INTERNAL.tuning.rest.askedMs);
    recovery.onCharacter(state({ ...full, mana: 50, manaMax: 100 }));
    drain();
    expect(sent).toEqual(['med', 'med']);
  });

  it('never meditates on a mana figure with no maximum', () => {
    const settings = health({
      useMeditate: true,
      restBelow: 0,
      restBelowMana: 0.3,
      restToMana: 0.8
    });
    make(settings).onCharacter(state({ ...full, mana: 20, manaMax: null }));
    drain();
    expect(sent).toEqual([]);
    // The positive control: the same figure with its maximum is meditated on.
    make(settings).onCharacter(state({ ...full, mana: 20, manaMax: 100 }));
    drain();
    expect(sent).toEqual(['med']);
  });

  it('rests to the line after a fight took health under the floor, with no rest seen', () => {
    const recovery = make(health({ restBelow: 0.5, restTo: 0.9 }));
    recovery.onCharacter(
      state({ hp: 30, hpMax: 100, inCombat: true, combat: fighting({ target: 'cave worm' }) })
    );
    drain();
    expect(sent).toEqual([]);
    // Healed in the fight to 60%: above the floor, under the line.
    recovery.onCharacter(state({ hp: 60, hpMax: 100 }));
    drain();
    expect(sent).toEqual(['rest']);
  });
});

/*
 * The user, 2026-10-03: the mana pair is resting for mana. Without Use
 * Meditate it rests, which is how a class without the Meditate ability gets
 * its mana back.
 */
describe('resting for mana without meditate', () => {
  it('rests for mana below its line', () => {
    make(health({ useMeditate: false, restBelowMana: 0.5 })).onCharacter(
      state({ mana: 10, manaMax: 100 })
    );
    drain();
    expect(sent).toEqual(['rest']);
  });

  it('keeps resting until mana reaches its line, with health already full', () => {
    const recovery = make(health({ useMeditate: false, restBelowMana: 0.5, restToMana: 0.9 }));
    recovery.onCharacter(state({ hp: 100, hpMax: 100, mana: 10, manaMax: 100 }));
    recovery.onCharacter(state({ hp: 100, hpMax: 100, mana: 60, manaMax: 100, resting: true }));
    drain();
    expect(sent).toEqual(['rest']);
    // Broken short of the line, the rest goes out again.
    vi.advanceTimersByTime(4000);
    recovery.onCharacter(state({ hp: 100, hpMax: 100, mana: 60, manaMax: 100 }));
    drain();
    expect(sent).toEqual(['rest', 'rest']);
  });

  /* A rest adds no mana (`CalcRestTick`), so a `med` the player typed is left alone. */
  it('never swaps a med the player typed for a rest for mana', () => {
    const recovery = make(health({ restBelow: 0.5, restBelowMana: 0.5 }));
    recovery.onCharacter(state({ hp: 100, hpMax: 100, mana: 10, manaMax: 100, meditating: true }));
    drain();
    expect(sent).toEqual([]);
    // Positive control: health short as well, the rest it wants goes out.
    recovery.onCharacter(state({ hp: 10, hpMax: 100, mana: 10, manaMax: 100, meditating: true }));
    drain();
    expect(sent).toEqual(['rest']);
  });

  it('is what wouldRest answers, so a lair is stepped out of for mana as for health', () => {
    const recovery = make(health({ useMeditate: false, restBelowMana: 0.5 }));
    expect(recovery.wouldRest(state({ mana: 10, manaMax: 100 }))).toBe(true);
    const meditating = make(health({ restBelowMana: 0.5, useMeditate: true }));
    expect(meditating.wouldRest(state({ mana: 10, manaMax: 100 }))).toBe(false);
  });
});

/* The user, 2026-10-10: leading, rest while a member is under this character's own rest level. */
describe('resting for a member under Manage Party Health', () => {
  const leading = (soul: number): Partial<CharacterState> => ({
    name: 'Vaelor',
    party: {
      ...EMPTY_CHARACTER.party,
      following: null,
      members: ['Vaelor', 'Soul'].map((name) =>
        partyMember(name, { health: name === 'Soul' ? soul : 1 })
      )
    },
    room: {
      ...EMPTY_CHARACTER.room,
      occupants: [{ name: 'Soul', kind: 'player' } as CharacterState['room']['occupants'][number]]
    }
  });
  const leader = (manageParty: boolean): Recovery =>
    new Recovery(
      settings({ ...DEFAULT_CONFIG.automation.health, restBelow: 0.5, restTo: 0.9 }, true, {
        ...DEFAULT_CONFIG.automation.party,
        manageParty
      }),
      queue
    );

  it('sits down beside a member under the rest level, only when managing', () => {
    leader(false).onCharacter(state({ hp: 100, hpMax: 100, ...leading(0.3) }));
    drain();
    expect(sent).toEqual([]);
    const managing = leader(true);
    managing.onCharacter(state({ hp: 100, hpMax: 100, ...leading(0.6) }));
    drain();
    expect(sent).toEqual([]);
    managing.onCharacter(state({ hp: 100, hpMax: 100, ...leading(0.3) }));
    drain();
    expect(sent).toEqual(['rest']);
  });
});

/*
 * Todo 131, Rayzor 2026-10-12: a heal's `*Combat Off*` clears the flag, the
 * attackers and the target together while the gravedigger goes on swinging,
 * and `rest` went out after every heal.
 */
describe('no rest while a monster here is still swinging', () => {
  const watch = (): HangUpWatch => new HangUpWatch();
  const blow = (on: HangUpWatch): void =>
    on.observe(
      {
        seq: 1,
        at: Date.now(),
        type: 'mob-hits',
        domain: 'combat',
        groups: { attacker: 'big gravedigger' },
        text: '',
        terminator: 'newline',
        confidence: 1
      },
      // As the tracker leaves it: a vouched attacker is in the room (`blowOnMe`).
      { ...EMPTY_CHARACTER, room: withMob('big gravedigger') }
    );
  const signsOf = (on: HangUpWatch): FightSigns => fightSigns(on, () => false);
  const low = { hp: 20, hpMax: 100 };
  const resting = (on: HangUpWatch): Recovery =>
    new Recovery(settings(health({ restBelow: 0.5 })), queue, { signs: signsOf(on) });
  // What the heal's Off leaves: the flag down, nobody fighting, the monster still here.
  const afterTheOff = (): CharacterState =>
    state({ ...low, inCombat: false, combat: fighting(), room: withMob('big gravedigger') });

  it('sends no rest after the Off while the blow is recent', () => {
    const struck = watch();
    blow(struck);
    const recovery = resting(struck);
    recovery.onCharacter(
      state({
        ...low,
        inCombat: true,
        combat: fighting({ attackers: ['big gravedigger'] }),
        room: withMob('big gravedigger')
      })
    );
    const off = afterTheOff();
    // The Off has been applied: the state alone shows no fight.
    expect(off.inCombat).toBe(false);
    expect(fightIsHere(off)).toBe(false);
    recovery.onCharacter(off);
    drain();
    expect(sent).toEqual([]);
  });

  it('rests on the same state with no blow, or once the blow is old (the controls)', () => {
    resting(watch()).onCharacter(afterTheOff());
    drain();
    expect(sent).toEqual(['rest']);
    sent = [];
    const struck = watch();
    blow(struck);
    vi.advanceTimersByTime(MOB_ENGAGED_MS);
    resting(struck).onCharacter(afterTheOff());
    drain();
    expect(sent).toEqual(['rest']);
  });

  it('rests where the run got out: the blow is recent but nothing is here', () => {
    const struck = watch();
    blow(struck);
    resting(struck).onCharacter(state({ ...low }));
    drain();
    expect(sent).toEqual(['rest']);
  });

  /*
   * Yang on OCI, 2026-11-27: the slime beast that swung is dead and a kobold
   * slave that never swings is still listed. `rest` went out 12s late 224
   * times in one capture.
   */
  it('rests after the kill beside a monster that never swung', () => {
    const struck = watch();
    blow(struck);
    const beside = (name: string): CharacterState =>
      state({ ...low, inCombat: false, combat: fighting(), room: withMob(name) });
    // Positive control: the monster that swung, still listed, holds the rest.
    const held = resting(struck);
    held.onCharacter(beside('big gravedigger'));
    drain();
    expect(sent).toEqual([]);
    resting(struck).onCharacter(beside('kobold slave'));
    drain();
    expect(sent).toEqual(['rest']);
  });
});

/*
 * Standing still, the figure further from full is rested for (the user,
 * 2026-12-15): Festus stood at the Vaulted Chamber altar at 694/756 and
 * 23/150, above restBelow 0.75 with mana resting off, and sent nothing.
 */
describe('standing still, the bigger gap is rested for', () => {
  const meditator = { sums: { [MEDITATE_ABILITY]: 1 }, complete: true, at: 1 };
  const festus = health({ restBelow: 0.75, restTo: 0.8, useMeditate: true, meditateFirst: true });
  const idleMake = (config: HealthConfig, idle: () => boolean = () => true): Recovery =>
    new Recovery(settings(config), queue, { idle });

  it('meditates where mana is further from full', () => {
    idleMake(festus).onCharacter(
      state({ hp: 694, hpMax: 756, mana: 23, manaMax: 150, abilities: meditator })
    );
    drain();
    expect(sent).toEqual(['med']);
    expect(kinds).toEqual(['rest-idle']);
  });

  it('rests where health is further from full', () => {
    idleMake(festus).onCharacter(
      state({ hp: 600, hpMax: 756, mana: 140, manaMax: 150, abilities: meditator })
    );
    drain();
    expect(sent).toEqual(['rest']);
  });

  it('sends nothing while a walk or loop has the character', () => {
    const recovery = idleMake(festus, () => false);
    recovery.onCharacter(
      state({ hp: 694, hpMax: 756, mana: 23, manaMax: 150, abilities: meditator })
    );
    drain();
    expect(sent).toEqual([]);
    // Positive control: the same line once nothing has the character.
    idleMake(festus).onCharacter(
      state({ hp: 694, hpMax: 756, mana: 23, manaMax: 150, abilities: meditator })
    );
    drain();
    expect(sent).toEqual(['med']);
  });

  it('keeps meditating until mana is full, then rests for health', () => {
    const recovery = idleMake(festus);
    // Health's gap is now the bigger one, but mana is not full: no swap.
    recovery.onCharacter(
      state({
        hp: 600,
        hpMax: 756,
        mana: 140,
        manaMax: 150,
        meditating: true,
        abilities: meditator
      })
    );
    drain();
    expect(sent).toEqual([]);
    recovery.onCharacter(
      state({
        hp: 600,
        hpMax: 756,
        mana: 150,
        manaMax: 150,
        meditating: true,
        abilities: meditator
      })
    );
    drain();
    expect(sent).toEqual(['rest']);
  });

  it('keeps resting until health is full, then meditates', () => {
    const recovery = idleMake(festus);
    recovery.onCharacter(
      state({ hp: 700, hpMax: 756, mana: 20, manaMax: 150, resting: true, abilities: meditator })
    );
    drain();
    expect(sent).toEqual([]);
    recovery.onCharacter(
      state({ hp: 756, hpMax: 756, mana: 20, manaMax: 150, resting: true, abilities: meditator })
    );
    drain();
    expect(sent).toEqual(['med']);
  });

  it('rests for mana without the meditate switches, and not at all with every rest off', () => {
    const plain = health({ restBelow: 0.5, restTo: 0.8, restBelowMana: 0.2, useMeditate: false });
    idleMake(plain).onCharacter(state({ hp: 100, hpMax: 100, mana: 50, manaMax: 100 }));
    drain();
    expect(sent).toEqual(['rest']);
    sent.length = 0;
    idleMake(health({ restBelow: 0, restBelowMana: 0, useMeditate: false })).onCharacter(
      state({ hp: 50, hpMax: 100, mana: 50, manaMax: 100, abilities: meditator })
    );
    drain();
    expect(sent).toEqual([]);
  });

  it('keeps a med the player typed with the meditate switches off', () => {
    const plain = health({ restBelow: 0.5, restTo: 0.8, restBelowMana: 0.2, useMeditate: false });
    const recovery = idleMake(plain);
    recovery.onCharacter(
      state({ hp: 100, hpMax: 100, mana: 50, manaMax: 100, meditating: true, abilities: meditator })
    );
    drain();
    expect(sent).toEqual([]);
    // Positive control: standing, the same figures rest for mana.
    recovery.onCharacter(state({ hp: 100, hpMax: 100, mana: 50, manaMax: 100 }));
    drain();
    expect(sent).toEqual(['rest']);
  });

  it('says once that the poison refuses the idle rest', () => {
    const said: string[] = [];
    const recovery = new Recovery(
      settings(health({ restBelow: 0.75, useMeditate: false })),
      queue,
      { idle: () => true, notice: (m) => void said.push(m), poisonRefusesRest: () => true }
    );
    const sick = {
      blind: 'no',
      poisoned: 'yes',
      diseased: 'no',
      held: 'no',
      confused: 'no',
      afraid: 'no'
    } as const;
    recovery.onCharacter(state({ hp: 90, hpMax: 100, afflictions: sick }));
    recovery.onCharacter(state({ hp: 91, hpMax: 100, afflictions: sick }));
    drain();
    expect(sent).toEqual([]);
    expect(said).toEqual([t('automation.recovery.restPoisoned')]);
  });

  it('sits nobody down on unknown figures', () => {
    idleMake(festus).onCharacter(state({ hp: 694, hpMax: null, mana: 23, manaMax: null }));
    drain();
    expect(sent).toEqual([]);
    // Positive control: the maxima arrive.
    idleMake(festus).onCharacter(
      state({ hp: 694, hpMax: 756, mana: 23, manaMax: 150, abilities: meditator })
    );
    drain();
    expect(sent).toEqual(['med']);
  });

  /*
   * Cretin on OCI, 2026-12-24 UTC: the mana set raised 435/435 to 435/460, and
   * taking it off made it 435/435 again: over 1,800 `wear`s in 45 s.
   */
  describe('with a set that raises a maximum', () => {
    const cretin = health({ restBelow: 0.65, restBelowMana: 0.4, useMeditate: true });
    const wearing = (...names: string[]): CharacterState['inventory'] => ({
      ...structuredClone(EMPTY_CHARACTER.inventory),
      listedAt: 1_000,
      items: names.map((name) => ({ ...wireItem(name), equipped: true }))
    });
    const own = wearing('Crest of Arlysia');
    const forMana = wearing('rainbow stone');
    const at = (
      inventory: CharacterState['inventory'],
      vitals: Partial<CharacterState['vitals']>
    ): CharacterState =>
      state({ hp: 356, hpMax: 356, abilities: meditator, inventory, ...vitals } as never);

    it('is not short of the mana the set added', () => {
      const recovery = idleMake(cretin);
      expect(recovery.restFor(at(own, { mana: 435, manaMax: 435 }))).toBeNull();
      // The `wear` line comes first, then the statline with the new maximum.
      expect(recovery.restFor(at(forMana, { mana: 435, manaMax: 435 }))).toBeNull();
      expect(recovery.restFor(at(forMana, { mana: 435, manaMax: 460 }))).toBeNull();
      expect(recovery.restFor(at(own, { mana: 435, manaMax: 435 }))).toBeNull();
    });

    it('counts the first change of gear after a login', () => {
      const recovery = idleMake(cretin);
      // The statline is read before the first `i`, so nothing is known to be worn.
      const unlisted = { ...own, items: [], listedAt: null };
      expect(recovery.restFor(at(unlisted, { mana: 435, manaMax: 435 }))).toBeNull();
      expect(recovery.restFor(at(own, { mana: 435, manaMax: 435 }))).toBeNull();
      expect(recovery.restFor(at(forMana, { mana: 435, manaMax: 460 }))).toBeNull();
    });

    it('still meditates back what was spent, in either set', () => {
      const recovery = idleMake(cretin);
      expect(recovery.restFor(at(own, { mana: 431, manaMax: 435 }))).toBe('mana');
      expect(recovery.restFor(at(forMana, { mana: 431, manaMax: 460 }))).toBe('mana');
      expect(recovery.restFor(at(forMana, { mana: 456, manaMax: 460 }))).toBeNull();
      expect(recovery.restFor(at(forMana, { mana: 420, manaMax: 460 }))).toBe('mana');
      expect(recovery.restFor(at(own, { mana: 420, manaMax: 435 }))).toBe('mana');
    });

    it('meditates for a maximum that rose with the same gear on', () => {
      const recovery = idleMake(cretin);
      expect(recovery.restFor(at(own, { mana: 423, manaMax: 423 }))).toBeNull();
      expect(recovery.restFor(at(own, { mana: 423, manaMax: 429 }))).toBe('mana');
    });

    it('keeps the health a set does not fill to be rested for', () => {
      const recovery = idleMake(cretin);
      const forHealth = wearing('trollskin belt');
      expect(recovery.restFor(at(own, { hp: 347, mana: 435, manaMax: 435 }))).toBe('hp');
      // Health rises with its maximum, and the mana this set takes off comes back empty.
      const on = { hp: 357, hpMax: 366, mana: 415, manaMax: 415 };
      expect(recovery.restFor(at(forHealth, on))).toBe('hp');
      expect(recovery.restFor(at(forHealth, { ...on, hp: 366 }))).toBeNull();
      expect(recovery.restFor(at(own, { mana: 415, manaMax: 435 }))).toBeNull();
    });

    it('rests for what a fight took while the set came off', () => {
      // Nothing is read during the fight, so its damage and the fall come in one step.
      const recovery = idleMake(cretin);
      const forHealth = wearing('trollskin belt');
      const full = { mana: 435, manaMax: 435 };
      expect(recovery.restFor(at(forHealth, { hp: 366, hpMax: 366, ...full }))).toBeNull();
      expect(recovery.restFor(at(own, { hp: 260, ...full }))).toBe('hp');
      const drained = idleMake(cretin);
      expect(drained.restFor(at(own, full))).toBeNull();
      expect(drained.restFor(at(forMana, { mana: 435, manaMax: 460 }))).toBeNull();
      expect(drained.restFor(at(own, { mana: 200, manaMax: 435 }))).toBe('mana');
    });

    it('keeps the verb it asked for while the set goes on', () => {
      const recovery = idleMake(cretin);
      const before = at(own, { hp: 347, mana: 425, manaMax: 435 });
      expect(recovery.restFor(before)).toBe('hp');
      recovery.onCharacter(before);
      drain();
      expect(sent).toEqual(['rest']);
      // Health's gap is now the smaller share, and the `rest` has no answer yet.
      const during = at(own, { hp: 349, mana: 425, manaMax: 435 });
      expect(recovery.restFor(during)).toBe('hp');
      // Positive control: with nothing asked, the same figures meditate.
      expect(idleMake(cretin).restFor(during)).toBe('mana');
    });
  });

  it('leaves a character under a floor to the floor rules', () => {
    // Under restBelow with Meditate Before Resting: `med-before-rest`, not the idle ask.
    idleMake(festus).onCharacter(
      state({ hp: 500, hpMax: 756, mana: 140, manaMax: 150, abilities: meditator })
    );
    drain();
    expect(kinds).toEqual(['med-before-rest']);
  });
});

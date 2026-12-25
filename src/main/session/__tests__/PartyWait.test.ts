import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PartyHoldReport } from '../PartyHoldReport';
import { PartyWait } from '../PartyWait';
import { t } from '../../app/i18n';
import { EMPTY_CHARACTER, partyMember, type CharacterState } from '../../../shared/character';
import { DEFAULT_CONFIG } from '../../../shared/config';
import type { Block, BlockType } from '../../../shared/blocks';
import type { PartyHold } from '../../../shared/partyHold';

const ASKED = (who: string): string => `pause:${t('session.loop.pausedForRemote', { who })}`;
const HURT = (who: string): string => `pause:${t('session.loop.pausedForHealth', { who })}`;
const STOP = t('session.walk.stoppedByPlayer');
const STILL = (who: string): string => `party-wait:${t('session.loop.partyStillWaits', { who })}`;

/** A member's party line as the leader reads it; `removed` marks the leader's uninvite. */
const partyLine = (type: BlockType, player: string, removed = false): Block => ({
  seq: 1,
  at: 0,
  type,
  domain: 'presence',
  groups: removed ? { player, removed: 'has been removed' } : { player },
  text: '',
  terminator: 'newline',
  confidence: 1
});

/* Todo 831: why a leader's lap waits for its party, and for how long. */
describe('a leader waiting for its party', () => {
  let moves: string[];
  let running: boolean;
  let minutes: number;
  let routeAsked: boolean;
  let released: number;
  let releasedFor: string | null;
  let wait: PartyWait;
  let holds: PartyHold[];
  let gone: Set<string>;
  let report: PartyHoldReport;
  beforeEach(() => {
    vi.useFakeTimers();
    moves = [];
    running = true;
    minutes = 2;
    routeAsked = false;
    released = 0;
    releasedFor = null;
    holds = [];
    gone = new Set();
    report = new PartyHoldReport((hold) => holds.push(hold));
    wait = new PartyWait({
      pauseMoving: (why) => {
        if (!running) return false;
        running = false;
        moves.push(`pause:${why}`);
        return true;
      },
      stopped: () => !running,
      resume: (who) => {
        running = true;
        moves.push(`resume:${who}`);
      },
      release: (why) => {
        released += 1;
        releasedFor = why;
      },
      notice: (message, decision) => moves.push(`${decision}:${message}`),
      walkingAsked: () => routeAsked,
      letGo: (who) => moves.push(`letGo:${who.join(',')}`),
      waitMinutes: () => minutes,
      leftBehind: (who) => moves.push(`leftBehind:${who}`),
      report: (facts) => report.update(facts),
      removed: (who) => gone.has(who.toLowerCase()),
      hungUp: () => true
    });
  });
  afterEach(() => vi.useRealTimers());

  it('stops the lap once and walks on when the last reason is gone', () => {
    wait.pace('Soul', false, 'asked');
    wait.pace('Yang', false, 'hurt');
    wait.pace('Brakkle', false, 'asked');
    // A second member's word is said; their health is not, and neither stops anything again.
    const brakkle = `party-wait:${t('session.loop.pausedForRemote', { who: 'Brakkle' })}`;
    expect(moves).toEqual([ASKED('Soul'), brakkle]);
    wait.pace('Soul', true, 'asked');
    wait.pace('Brakkle', true, 'asked');
    // Each word of ready that leaves the lap stopped says who it still waits for.
    const said = [ASKED('Soul'), brakkle, STILL('Yang, Brakkle'), STILL('Yang')];
    expect(moves).toEqual(said);
    wait.pace('Yang', true, 'hurt');
    expect(moves).toEqual([...said, 'resume:Yang']);
  });

  it("keeps a member's @ok from ending a wait its health still asks for", () => {
    wait.pace('Soul', false, 'hurt');
    wait.pace('Soul', true, 'asked');
    expect(moves).toEqual([HURT('Soul')]);
    expect(wait.holding).toBe(true);
  });

  /*
   * Festus, 2026-11-21: Cretin died, dropped out of the party and sent `@wait
   * (HP's too low)` with nothing moving, and never sent `@ok`. A day later
   * Grogu's `@ok` left the route stopped, twice, behind that wait.
   */
  it('keeps no word that stopped nothing, so a later @ok walks on', () => {
    running = false;
    wait.pace('Cretin', false, 'asked');
    expect(wait.waitsFor('Cretin', 'asked')).toBe(false);
    running = true;
    wait.pace('Grogu', false, 'asked');
    wait.pace('Grogu', true, 'asked');
    expect(moves).toEqual([ASKED('Grogu'), 'resume:Grogu']);
  });

  it("drops a member's word with the stop the player ended, so a later @ok walks on", () => {
    wait.pace('Cretin', false, 'asked');
    wait.stopByPerson(STOP);
    // The lap the wait stopped is the player's stop now, kept stopped past a relaunch.
    expect(released).toBe(1);
    expect(releasedFor).toBe(STOP);
    wait.stopByPerson(STOP);
    expect(released).toBe(1);
    expect(wait.waitsFor('Cretin', 'asked')).toBe(false);
    running = true;
    wait.pace('Grogu', false, 'asked');
    wait.pace('Grogu', true, 'asked');
    expect(moves).toEqual([ASKED('Cretin'), ASKED('Grogu'), 'resume:Grogu']);
  });

  it("drops a member's word when the player walks on with Play", () => {
    wait.pace('Cretin', false, 'asked');
    const went = wait.beforePlay();
    running = true;
    went();
    expect(wait.waitsFor('Cretin', 'asked')).toBe(false);
    wait.pace('Grogu', false, 'asked');
    wait.pace('Grogu', true, 'asked');
    expect(moves).toEqual([ASKED('Cretin'), ASKED('Grogu'), 'resume:Grogu']);
  });

  it('gives the wait up after its limit, and says for whom', () => {
    wait.pace('Soul', false, 'asked');
    vi.advanceTimersByTime(2 * 60_000 - 1);
    expect(moves).toEqual([ASKED('Soul')]);
    vi.advanceTimersByTime(1);
    expect(moves).toEqual([
      ASKED('Soul'),
      `party-wait:${t('session.loop.partyWaitGaveUp', { minutes: 2, who: 'Soul' })}`,
      'resume:Soul'
    ]);
    expect(wait.holding).toBe(false);
  });

  it('waits for ever at 0, stops nothing with no lap running, and forgets on close', () => {
    minutes = 0;
    wait.pace('Soul', false, 'asked');
    vi.advanceTimersByTime(60 * 60_000);
    expect(moves).toEqual([ASKED('Soul')]);
    wait.forget();
    expect(wait.holding).toBe(false);
    running = false;
    moves = [];
    wait.pace('Yang', false, 'asked');
    expect(moves).toEqual([]);
    expect(wait.holding).toBe(false);
  });

  /* The user, 2026-10-26: Brakkle's `@wait (can't move)` landed after the leader's `sw` went. */
  it('walks back for a member who asked to wait and dropped out behind the step', () => {
    const left = (who: string) => partyLine('party-left', who);
    wait.onBlock(left('Brakkle'));
    wait.pace('Brakkle', false, 'asked');
    wait.onBlock(left('Soul'));
    // The leader's own uninvite is not a member left behind.
    wait.onBlock(partyLine('party-left', 'Brakkle', true));
    expect(moves).toEqual([ASKED('Brakkle')]);
    wait.onBlock(left('Brakkle'));
    expect(moves).toEqual([ASKED('Brakkle'), 'leftBehind:Brakkle']);
  });

  it('walks back for a member whose @wait lands after the drop', () => {
    wait.leftParty('Brakkle');
    expect(moves).toEqual([]);
    wait.pace('Brakkle', false, 'asked');
    wait.leftParty('Brakkle');
    expect(moves).toEqual([ASKED('Brakkle'), 'leftBehind:Brakkle']);
  });

  it('holds for a member invited back until they join and say @ok', () => {
    const joined = (who: string) => partyLine('party-joined', who);
    wait.pace('Brakkle', false, 'asked');
    wait.pace('Brakkle', false, 'invited');
    wait.pace('Brakkle', true, 'asked');
    // Somebody else joining ends nothing.
    wait.onBlock(joined('Soul'));
    expect(wait.holding).toBe(true);
    wait.onBlock(joined('Brakkle'));
    expect(moves).toEqual([
      ASKED('Brakkle'),
      `party-wait:${t('session.loop.pausedForJoin', { who: 'Brakkle' })}`,
      STILL('Brakkle'),
      'resume:Brakkle'
    ]);
  });

  describe('for a member under Wait For Party Members', () => {
    const member = (name: string, health: number | null) => partyMember(name, { health });
    const leading = (soul: number | null, here = ['Vaelor', 'Soul']): CharacterState => {
      const base = structuredClone(EMPTY_CHARACTER);
      return {
        ...base,
        name: 'Vaelor',
        party: {
          ...base.party,
          following: null,
          members: [member('Vaelor', 1), member('Soul', soul)]
        },
        room: { ...base.room, occupants: here.map((name) => ({ name, kind: 'player' }) as never) }
      };
    };

    it('stops the lap while a member here is under the line, and walks on when it is over', () => {
      wait.onCharacter(leading(0.3), 0.5, null, []);
      wait.onCharacter(leading(0.2), 0.5, null, []);
      expect(moves).toEqual([HURT('Soul')]);
      wait.onCharacter(leading(0.8), 0.5, null, []);
      expect(moves).toEqual([HURT('Soul'), 'resume:Soul']);
    });

    /* Ray, 2026-12-25: the Party card's remove button takes a member out of every wait at once. */
    it('walks on once the only member waited for is removed, and does not stop for them again', () => {
      wait.onCharacter(leading(0.3), 0.5, null, []);
      wait.pace('Soul', false, 'asked');
      gone.add('soul');
      wait.forgo('soul', null);
      expect(moves.at(-1)).toBe('resume:soul');
      expect(wait.holding).toBe(false);
      // The `uninvite` is not answered yet, so they are still on the party list and still hurt.
      wait.onCharacter(leading(0.3), 0.5, null, []);
      expect(wait.holding).toBe(false);
      // Taken back, they are waited for as anybody is.
      gone.clear();
      wait.onCharacter(leading(0.3), 0.5, null, []);
      expect(wait.holding).toBe(true);
    });

    it('stays stopped for the others when one of them is removed', () => {
      wait.pace('Yang', false, 'asked');
      wait.pace('Soul', false, 'asked');
      wait.forgo('Soul', null);
      expect(wait.holding).toBe(true);
      expect(holds.at(-1)?.waiting.map(({ who }) => who)).toEqual(['Yang']);
    });

    it('publishes whom it waits for, why, since when and where the bar’s wait ends', () => {
      const began = Date.now();
      wait.onCharacter(leading(0.3), 0.5, null, []);
      vi.advanceTimersByTime(5_000);
      wait.pace('Yang', false, 'asked', undefined, 'mana');
      expect(holds.at(-1)).toEqual({
        stoppedAt: began,
        limit: { at: began, ms: 120_000 },
        waiting: [
          {
            who: 'Soul',
            why: 'hurt',
            said: null,
            hungUp: false,
            at: began,
            until: { hp: 0.5, mana: null }
          },
          {
            who: 'Yang',
            why: 'asked',
            said: 'mana',
            hungUp: false,
            at: began + 5_000,
            until: { hp: null, mana: null }
          }
        ],
        away: [],
        removed: []
      });
      const said = holds.length;
      wait.onCharacter(leading(0.3), 0.5, null, []);
      expect(holds).toHaveLength(said);
      wait.pace('Yang', true, 'asked');
      wait.onCharacter(leading(0.9), 0.5, null, []);
      expect(holds.at(-1)).toMatchObject({ stoppedAt: null, limit: null, waiting: [] });
    });

    it('publishes a member away while nothing is stopped for them', () => {
      running = false;
      wait.onCharacter(leading(1), 0, null, ['Zooper']);
      expect(holds.at(-1)).toMatchObject({ stoppedAt: null, waiting: [], away: ['Zooper'] });
    });

    it('lets a member who walked out go, and waits for nobody at 0', () => {
      wait.onCharacter(leading(0.3), 0.5, null, []);
      wait.onCharacter(leading(0.3, ['Vaelor']), 0.5, null, []);
      expect(moves).toEqual([HURT('Soul'), 'resume:Soul']);
      moves = [];
      wait.onCharacter(leading(0.1), 0, null, []);
      expect(moves).toEqual([]);
    });

    it('stops a lap started while a member is still hurt', () => {
      running = false;
      wait.onCharacter(leading(0.3), 0.5, null, []);
      expect(moves).toEqual([]);
      running = true;
      wait.onCharacter(leading(0.3), 0.5, null, []);
      expect(moves).toEqual([HURT('Soul')]);
    });

    /* The user, 2026-12-11: the Great Pyramid's first floor is on a timer. */
    it('stops for no hurt member in a room kept moving through, and ends a wait brought in', () => {
      const kept = (soul: number): CharacterState => {
        const state = leading(soul);
        return { ...state, room: { ...state.room, keepMoving: true } };
      };
      wait.onCharacter(leading(0.3), 0.5, null, []);
      expect(moves).toEqual([HURT('Soul')]);
      wait.onCharacter(kept(0.3), 0.5, null, []);
      expect(moves).toEqual([HURT('Soul'), 'resume:Soul']);
      wait.onCharacter(kept(0.2), 0.5, null, []);
      expect(moves).toHaveLength(2);
    });

    it('walks on for good when the player resumes the lap by hand, until the member recovers', () => {
      wait.onCharacter(leading(0.3), 0.5, null, []);
      running = true;
      wait.noteLap({ status: 'running' } as never);
      wait.onCharacter(leading(0.3), 0.5, null, []);
      expect(moves).toEqual([HURT('Soul')]);
      wait.onCharacter(leading(0.8), 0.5, null, []);
      wait.onCharacter(leading(0.3), 0.5, null, []);
      expect(moves).toEqual([HURT('Soul'), HURT('Soul')]);
    });

    it('does not stop again for a member a wait gave up on, until it recovers', () => {
      wait.onCharacter(leading(0.3), 0.5, null, []);
      vi.advanceTimersByTime(2 * 60_000);
      wait.onCharacter(leading(0.3), 0.5, null, []);
      expect(moves.filter((move) => move.startsWith('pause:'))).toHaveLength(1);
      wait.onCharacter(leading(0.8), 0.5, null, []);
      wait.onCharacter(leading(0.3), 0.5, null, []);
      expect(moves.filter((move) => move.startsWith('pause:'))).toHaveLength(2);
    });

    /* The user, 2026-10-10: leading, members are held to this character's own rest settings. */
    it('under Manage Party Health, waits from the rest level up to the rest-up level', () => {
      const managed = {
        health: { ...DEFAULT_CONFIG.automation.health, restBelow: 0.5, restTo: 0.9 },
        marginWhenUncapped: 0.1
      };
      const LOW = `pause:${t('session.loop.pausedForRest', { who: 'Soul' })}`;
      wait.onCharacter(leading(0.6), 0, managed, []);
      expect(moves).toEqual([]);
      wait.onCharacter(leading(0.4), 0, managed, []);
      expect(moves).toEqual([LOW]);
      // Over the rest level is not enough: the lap waits for the rest-up level.
      wait.onCharacter(leading(0.7), 0, managed, []);
      expect(wait.holding).toBe(true);
      wait.onCharacter(leading(0.9), 0, managed, []);
      expect(moves).toEqual([LOW, 'resume:Soul']);
      // Off, the same member stops nothing.
      wait.onCharacter(leading(0.4), 0, null, []);
      expect(moves).toEqual([LOW, 'resume:Soul']);
    });

    /* 2026-12-01, Rayzor and Yang: the party list is asked for while a bar holds the lap (`ParWhileWaiting`). */
    it('says the stop is for a bar only while a bar holds a lap or route', () => {
      const managed = {
        health: { ...DEFAULT_CONFIG.automation.health, restBelow: 0.5, restTo: 0.9 },
        marginWhenUncapped: 0.1
      };
      expect(wait.holdingForABar).toBe(false);
      // A member's word stops the lap, and is not a bar.
      wait.pace('Soul', false, 'asked');
      expect(wait.holding).toBe(true);
      expect(wait.holdingForABar).toBe(false);
      wait.onCharacter(leading(0.4), 0, managed, []);
      expect(wait.holdingForABar).toBe(true);
      // Wait No Longer Than walks on: nothing is stopped, so nothing is asked for.
      vi.advanceTimersByTime(minutes * 60_000);
      wait.onCharacter(leading(0.4), 0, managed, []);
      expect(wait.holding).toBe(false);
      expect(wait.holdingForABar).toBe(false);
      wait.onCharacter(leading(0.9), 0, managed, []);
      // Standing still, a bar under the line stops nothing.
      running = false;
      wait.onCharacter(leading(0.3), 0.5, null, []);
      expect(wait.holdingForABar).toBe(false);
      // The same bar with a lap under way: the positive control.
      running = true;
      wait.onCharacter(leading(0.3), 0.5, null, []);
      expect(wait.holdingForABar).toBe(true);
    });

    /* Rayzor, 2026-12-01: Yang arrived a moment after each step and the lap stopped in every room. */
    it('keeps a member given up on while they are a room behind, until their bar is over the line', () => {
      wait.onCharacter(leading(0.3), 0.5, null, []);
      vi.advanceTimersByTime(minutes * 60_000);
      const walkedOn = [...moves];
      expect(walkedOn.at(-1)).toBe('resume:Soul');
      // The leader's step lands first: Soul is a room behind for one state, then walks in.
      wait.onCharacter(leading(0.3, ['Vaelor']), 0.5, null, []);
      wait.onCharacter(leading(0.3), 0.5, null, []);
      expect(moves).toEqual(walkedOn);
      // Over the line and under it again: a new reason to wait, the positive control.
      wait.onCharacter(leading(0.8), 0.5, null, []);
      wait.onCharacter(leading(0.3), 0.5, null, []);
      expect(moves).toEqual([...walkedOn, HURT('Soul')]);
    });

    /* 2026-10-28, the user: Brakkle hung up, the lap walked on, and Rayzor died alone. */
    it('waits for a member who hung up past Wait No Longer Than, until they are back', () => {
      const AWAY = `pause:${t('session.loop.pausedForRejoin', { who: 'Soul' })}`;
      wait.onCharacter(leading(1, ['Vaelor']), 0, null, ['Soul']);
      wait.pace('Yang', false, 'asked');
      expect(moves).toEqual([
        AWAY,
        `party-wait:${t('session.loop.pausedForRemote', { who: 'Yang' })}`
      ]);
      // The give-up clock lets go of Yang's word, and not of the member who hung up.
      vi.advanceTimersByTime(2 * 60_000);
      wait.onCharacter(leading(1, ['Vaelor']), 0, null, ['Soul']);
      expect(moves.slice(2)).toEqual([
        `party-wait:${t('session.loop.partyWaitGaveUpStillAway', { minutes: 2, who: 'Yang', away: 'Soul' })}`
      ]);
      expect(wait.holding).toBe(true);
      wait.onCharacter(leading(1), 0, null, []);
      expect(moves.slice(3)).toEqual(['resume:Soul']);
    });

    /* Rayzor, 2026-11-04: Brakkle, held, asked to wait and was left behind; the lap stood 24 hours. */
    it('walks on past Wait No Longer Than from a member who asked to wait and was left behind', () => {
      wait.pace('Brakkle', false, 'asked');
      wait.onCharacter(leading(1, ['Vaelor']), 0, null, ['Brakkle']);
      expect(wait.holding).toBe(true);
      vi.advanceTimersByTime(2 * 60_000);
      expect(moves.slice(2)).toEqual([
        `party-wait:${t('session.loop.partyWaitGaveUp', { minutes: 2, who: 'Brakkle' })}`,
        'resume:Brakkle'
      ]);
      // Still owed by `PartyRejoin`, but not stopped for again.
      wait.onCharacter(leading(1, ['Vaelor']), 0, null, ['Brakkle']);
      expect(wait.holding).toBe(false);
      expect(moves).toHaveLength(4);
    });

    it('says who is held here while the stop waits on them, and not those away', () => {
      const here = leading(1, ['Vaelor', 'Brakkle']);
      expect(wait.waitedForHere(here)).toEqual([]);
      wait.pace('Brakkle', false, 'asked');
      wait.onCharacter(here, 0, null, ['Soul']);
      expect(wait.waitedForHere(here)).toEqual(['Brakkle']);
      wait.pace('Brakkle', true, 'asked');
      expect(wait.waitedForHere(here)).toEqual([]);
      // A member only hurt can follow a step, so it is not one to stay for.
      wait.pace('Brakkle', false, 'hurt');
      expect(wait.waitedForHere(here)).toEqual([]);
    });

    /* Rayzor, 2026-10-29: something walked the lap on at 3am with Brakkle owed. */
    it('stops again a lap anything but Play walks on while a member who hung up is away', () => {
      const AWAY = `pause:${t('session.loop.pausedForRejoin', { who: 'Soul' })}`;
      wait.onCharacter(leading(1, ['Vaelor']), 0, null, ['Soul']);
      running = true;
      wait.onCharacter(leading(1, ['Vaelor']), 0, null, ['Soul']);
      expect(moves).toEqual([AWAY, AWAY]);
      // Play is the player choosing to go: not stopped again while Soul is still away.
      const went = wait.beforePlay();
      running = true;
      went();
      wait.onCharacter(leading(1, ['Vaelor']), 0, null, ['Soul']);
      expect(moves).toEqual([AWAY, AWAY]);
    });

    it('still stops for a member hurt under a stop the player made, after Play', () => {
      running = false;
      wait.onCharacter(leading(0.3), 0.5, null, []);
      expect(moves).toEqual([]);
      const went = wait.beforePlay();
      running = true;
      went();
      wait.onCharacter(leading(0.3), 0.5, null, []);
      expect(moves).toEqual([HURT('Soul')]);
    });

    it('lets a route the player walks go, while a member who hung up is away', () => {
      const AWAY = `pause:${t('session.loop.pausedForRejoin', { who: 'Soul' })}`;
      wait.onCharacter(leading(1, ['Vaelor']), 0, null, ['Soul']);
      routeAsked = true;
      running = true;
      wait.onCharacter(leading(1, ['Vaelor']), 0, null, ['Soul']);
      wait.onCharacter(leading(1, ['Vaelor']), 0, null, ['Soul']);
      expect(moves).toEqual([AWAY]);
    });

    /* The user, 2026-11-10: Rayzor stopped, ran 7 steps by hand, and the run was stopped and walked back for Brakkle. */
    it("lets a member away go at the player's Stop, and leaves a route walked after alone", () => {
      const AWAY = `pause:${t('session.loop.pausedForRejoin', { who: 'Soul' })}`;
      const LET_GO = `party-wait:${t('session.loop.partyWaitLetGo', { who: 'Soul' })}`;
      wait.onCharacter(leading(1, ['Vaelor']), 0, null, ['Soul']);
      expect(wait.holding).toBe(true);
      wait.stopByPerson(STOP);
      expect(wait.holding).toBe(false);
      expect(released).toBe(1);
      routeAsked = true;
      running = true;
      wait.onCharacter(leading(1, ['Vaelor']), 0, null, ['Soul']);
      expect(running).toBe(true);
      expect(moves).toEqual([AWAY, LET_GO, 'letGo:Soul']);
      // Back and away again while the route walks: that is a new wait.
      wait.onCharacter(leading(1, ['Vaelor', 'Soul']), 0, null, []);
      wait.onCharacter(leading(1, ['Vaelor']), 0, null, ['Soul']);
      expect(moves).toEqual([AWAY, LET_GO, 'letGo:Soul', AWAY]);
    });

    it('leaves the lap stopped for good when the player walks a route of their own over the wait', () => {
      wait.onCharacter(leading(1, ['Vaelor']), 0, null, ['Soul']);
      routeAsked = true;
      running = true;
      wait.onCharacter(leading(1, ['Vaelor']), 0, null, ['Soul']);
      expect(released).toBe(1);
      expect(wait.holding).toBe(false);
    });

    it('lets a member already away go when the player walks a route with nothing stopped', () => {
      const LET_GO = `party-wait:${t('session.loop.partyWaitLetGo', { who: 'Soul' })}`;
      running = false;
      wait.onCharacter(leading(1, ['Vaelor']), 0, null, ['Soul']);
      expect(moves).toEqual([]);
      routeAsked = true;
      running = true;
      wait.onCharacter(leading(1, ['Vaelor']), 0, null, ['Soul']);
      wait.onCharacter(leading(1, ['Vaelor']), 0, null, ['Soul']);
      expect(running).toBe(true);
      expect(moves).toEqual([LET_GO, 'letGo:Soul']);
    });

    it('still stops a route the player walks when a member hangs up on the way', () => {
      const AWAY = `pause:${t('session.loop.pausedForRejoin', { who: 'Soul' })}`;
      routeAsked = true;
      wait.onCharacter(leading(1, ['Vaelor']), 0, null, ['Soul']);
      expect(moves).toEqual([AWAY]);
    });

    it("still gives up a member's @wait that comes after a long wait for one who hung up", () => {
      wait.onCharacter(leading(1, ['Vaelor']), 0, null, ['Soul']);
      vi.advanceTimersByTime(10 * 60_000);
      wait.onCharacter(leading(1, ['Vaelor']), 0, null, ['Soul']);
      expect(wait.holding).toBe(true);
      wait.pace('Soul', false, 'asked');
      wait.onCharacter(leading(1), 0, null, []);
      // Back in the party, still asking to wait: Wait No Longer Than bounds that.
      expect(wait.holding).toBe(true);
      vi.advanceTimersByTime(2 * 60_000);
      expect(moves.at(-1)).toBe('resume:Soul');
      expect(wait.holding).toBe(false);
    });
  });
});

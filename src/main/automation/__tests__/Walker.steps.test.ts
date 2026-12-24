/**
 * Walker: starting, stepping, stopping, progress and what goes ahead of a step.
 * Helpers and hooks: `Walker.harness.ts`.
 */
import { describe, expect, it, vi } from 'vitest';
import { CommandQueue } from '../CommandQueue';
import { t } from '../../app/i18n';
import { tuning } from '../../app/tuning';
import { Walker } from '../Walker';
import type { PassageAhead } from '../walk/ports';
import type { WalkerProgress } from '../../../shared/walk';
import {
  CONFIG as config,
  TURNS,
  ROUTE,
  at,
  hurt,
  moves,
  routeOf,
  stepOf,
  turn
} from '../walk/__tests__/walking';
import { EMPTY_CHARACTER, type CharacterState } from '../../../shared/character';
import type { Route } from '../../../shared/world';
import {
  NUDGE,
  TUNING,
  block,
  decisionOf,
  kindOf,
  notices,
  queue,
  sent,
  setWalker,
  useWalkerHarness,
  walker
} from './Walker.harness';

useWalkerHarness();

describe('refusing to start', () => {
  /* The room on the books is the one the character is leaving, so this route's
     first step is the move already on the wire. See `start`. */
  it('will not plan across a move the server has not answered', () => {
    const walk = new Walker(config, queue, {
      notice: (m) => notices.push(m),
      pendingMoves: () => 1
    });
    const reason = walk.start(ROUTE, at(1, 1));

    expect(reason).toBe(t('automation.walk.refusalMoveInFlight'));
    expect(sent).toEqual([]);
    walk.dispose();
  });

  /* Captured live 2026-09-01: a loop started in a room with two monsters
     swinging sent its opening step mid-round, and the character walked out of
     the fight it was in. The quarry hold cannot catch this — engagement
     answers "already fighting" while a target is live — so the walk itself
     refuses to begin until the fight is over. Opt-in since 2026-09-03: it is
     what *automation* deciding to leave a room gets, and a loop asks for it by
     name. */
  it('will not start an unasked-for walk out of a fight in progress', () => {
    const reason = walker.start(ROUTE, at(1, 1, { inCombat: true }), { whileFighting: false });
    expect(reason).toBe(t('automation.walk.refusalInCombat'));
    expect(sent).toEqual([]);
  });

  /*
   * Captured 2026-09-04 (`logs/2026-09-04_00-05-40_festus.mudcap.jsonl`,
   * t=452664): a kill in a room holding two monsters. `*Combat Off*` arrived
   * with the survivor still in `attackers` — it bit again on the very next
   * line — and a loop's leg was planned on that line. The server's flag was
   * down and the refusal read only the flag, so the leg started, and the
   * character walked out of the fight 1.5 seconds later. Anything swinging is
   * a fight, which is the definition every other gate in the walker uses.
   */
  it('will not start a loop leg while something is still swinging after *Combat Off*', () => {
    const swinging = at(1, 1, {
      combat: { ...structuredClone(EMPTY_CHARACTER.combat), attackers: ['big carrion beast'] }
    });
    const reason = walker.start(ROUTE, swinging, { whileFighting: false });
    expect(reason).toBe(t('automation.walk.refusalInCombat'));
    expect(sent).toEqual([]);
  });

  /*
   * And the other half of the same capture: the first step was *held* for a
   * quarry, the quarry engaged during the hold, and the re-ask released the
   * step because engagement answers "already fighting" with *no quarry*. A
   * fight that starts under a hold is answered as a fight — here, for a
   * loop's leg, by ending the leg — and never by walking out of it, however
   * many beats the hold's budget has left.
   */
  it('does not release a held first step into a fight that started during the hold', async () => {
    let fighting = false;
    const walk = new Walker(config, queue, {
      notice: (m) => notices.push(m),
      holdAt: () => true,
      stateNow: () =>
        at(1, 1, {
          inCombat: fighting,
          combat: {
            ...structuredClone(EMPTY_CHARACTER.combat),
            ...(fighting ? { target: 'big carrion beast' } : {})
          }
        })
    });
    expect(
      walk.start(ROUTE, at(1, 1), { whileFighting: false, resumeAfterFight: false })
    ).toBeNull();
    expect(sent).toEqual([]);
    // The quarry engages while the first beat is still running.
    fighting = true;
    await vi.advanceTimersByTimeAsync((TUNING.walk.maxHolds + 1) * TUNING.walk.holdMs);
    expect(moves(sent)).toEqual([]);
    expect(walk.walking).toBe(false);
    walk.dispose();
  });

  /* The same situation on a route somebody asked for: it stands still for the fight and keeps the journey. */
  it('holds a route whose first step was waiting on the quarry that then engaged', async () => {
    let fighting = false;
    const walk = new Walker(config, queue, {
      notice: (m) => notices.push(m),
      // A quarry is a monster auto-combat will fight, so it fights this one.
      willFight: () => true,
      holdAt: () => true,
      stateNow: () =>
        at(1, 1, {
          inCombat: fighting,
          combat: {
            ...structuredClone(EMPTY_CHARACTER.combat),
            ...(fighting ? { target: 'big carrion beast' } : {})
          }
        })
    });
    expect(walk.start(ROUTE, at(1, 1))).toBeNull();
    fighting = true;
    await vi.advanceTimersByTimeAsync((TUNING.walk.maxHolds + 1) * TUNING.walk.holdMs);
    expect(moves(sent)).toEqual([]);
    expect(walk.walking).toBe(true);
    expect(walk.progress.hold).toBe('fight');
    walk.dispose();
  });

  /*
   * And the same route asked for by a person walks. Reported as *"when I
   * navigate, just navigate — I am the controller, I told you so"*: the route
   * panel already says the character is in combat, the person read it and
   * pressed the button, and on this realm walking out of a room is the only
   * way to break a fight at all — the client's own retreat does exactly this
   * unasked.
   *
   * **On this configuration, which is the stock one** (2026-09-06): `config`
   * is `DEFAULT_CONFIG.automation`, where `combat` and `safety.retreat` are
   * both off, so nothing this client runs would end the fight and the step
   * genuinely *is* the escape. That was always the argument; it was simply
   * never asked as a question. See `leavingAFight` in `start`.
   */
  it('walks a route the player asked for straight out of a fight nothing will end', async () => {
    expect(walker.start(ROUTE, at(1, 1, { inCombat: true }))).toBeNull();
    await vi.advanceTimersByTimeAsync(50);
    expect(sent).toEqual(['e']);
  });

  /* Todo 129: walking with auto-combat on, running with it off, as the switch stands. */
  it('walks with auto-combat on and runs with it off, and the word follows the switch', () => {
    let on = true;
    const seen: WalkerProgress[] = [];
    const walk = new Walker(config, queue, {
      notice: (m) => notices.push(m),
      progress: (p) => void seen.push(p),
      combatOn: () => on
    });
    walk.start(ROUTE, at(1, 1));
    expect(notices).toEqual([
      t('automation.walk.started.many', { stepCount: 2, destination: 'Third Room' })
    ]);
    expect(walk.progress.pace).toBe('walking');
    on = false;
    walk.configure(config);
    expect(seen.at(-1)?.pace).toBe('running');
    on = true;
    walk.configure(config);
    expect(seen.at(-1)?.pace).toBe('walking');
    walk.dispose();
  });

  /*
   * And the character that *will* finish it holds instead — reported
   * 2026-09-06 as *"the automation when walking just decided to not finish
   * attacking even though auto combat is on; auto combat should always clear
   * the room before moving on"*, and measured
   * (`logs/2026-09-06_11-19-43_festus.mudcap.jsonl`): `aa big skeleton` at
   * t=7634, `*Combat Engaged*` at t=7703, and the route's opening `n` on the
   * wire at t=7916 — over a monster auto-combat had just re-engaged, on a
   * profile with auto-combat, `retaliate` and `whileWalking` all on.
   *
   * The pair is the point: same route, same live fight, same button, and the
   * player's own configuration is the only thing that differs.
   */
  it('holds a route the player asked for when auto-combat will clear the room', async () => {
    const walk = new Walker(config, queue, {
      notice: (m) => notices.push(m),
      combatOn: () => true
    });

    expect(walk.start(ROUTE, at(1, 1, { inCombat: true }))).toBeNull();
    await vi.advanceTimersByTimeAsync(50);

    expect(walk.progress.hold).toBe('fight');
    expect(walk.walking).toBe(true);
    expect(sent).toEqual([]);
    walk.dispose();
  });

  /*
   * And it is a hold rather than a stall: the room clears and the journey goes
   * on. Without this the fix would be the 2026-09-03 refusal wearing the
   * hold's face, which is the failure that decision was made against.
   */
  it('steps off once the fight it held for is over', async () => {
    const walk = new Walker(config, queue, {
      notice: (m) => notices.push(m),
      combatOn: () => true
    });

    walk.start(ROUTE, at(1, 1, { inCombat: true }));
    await vi.advanceTimersByTimeAsync(50);
    expect(sent).toEqual([]);

    // The skeleton dies; the character is still standing where it fought.
    walk.onCharacter(at(1, 1));
    await vi.advanceTimersByTimeAsync(50);

    expect(walk.progress.hold).toBeNull();
    expect(moves(sent)).toEqual(['e']);
    walk.dispose();
  });

  /*
   * And the escape is not caught by it. A `safe-haven` retreat passes
   * `resumeAfterFight: false` and leaves `whileFighting` at the player's
   * default, so reading `canEndAFight` alone would have had it answer the
   * fight by *stopping* — the walk planned to run from a fight refusing to
   * take its first step out of it. A walk that will not wait a fight out is
   * always leaving one.
   */
  it('still leaves for a walk that does not wait fights out', async () => {
    const walk = new Walker(config, queue, {
      notice: (m) => notices.push(m),
      combatOn: () => true
    });

    expect(
      walk.start(ROUTE, at(1, 1, { inCombat: true }), {
        holdWhenHurt: false,
        resumeAfterFight: false,
        resumeAfterLoss: false
      })
    ).toBeNull();
    await vi.advanceTimersByTimeAsync(50);

    expect(walk.progress.hold).toBeNull();
    expect(sent).toEqual(['e']);
    walk.dispose();
  });

  /*
   * And it does not merely refuse later instead. The refusal would otherwise
   * have become a *hold* on the very next status line — the same standing
   * still, now silent, which is worse than what it replaced.
   */
  it('does not hold for the fight it was asked to leave', async () => {
    walker.start(ROUTE, at(1, 1, { inCombat: true }));
    await vi.advanceTimersByTimeAsync(50);
    walker.onCharacter(at(1, 1, { inCombat: true }));
    expect(walker.progress.hold).toBeNull();
    expect(walker.walking).toBe(true);
  });

  /*
   * A fight that starts *later* is one nobody asked about, and holds as usual
   * — which is the behaviour a separate report asked for: a route abandoned
   * two steps into twenty-one, in a sewer, for the ordinary reason a sewer
   * exists. The exemption is cleared the first moment nothing is fighting,
   * which needs no clock: `inCombat` outlives an escape by a measured median
   * of 3,493ms, and that window is exactly the one the walk must not stop in.
   */
  it('holds for a fight that starts after it left the first one', async () => {
    // Nothing fights the first fight, so the walk leaves it; the later one is
    // fought, so the walk waits it out.
    let fights = false;
    const walk = new Walker(config, queue, { willFight: () => fights });
    walk.start(ROUTE, at(1, 1, { inCombat: true }));
    await vi.advanceTimersByTimeAsync(50);
    // Out of the first fight, still in the room it started from.
    walk.onCharacter(at(1, 1));
    fights = true;
    walk.onCharacter(at(1, 1, { inCombat: true }));
    expect(walk.progress.hold).toBe('fight');
    expect(walk.walking).toBe(true);
    walk.dispose();
  });

  /*
   * And it ends at the step, not only at the fight clearing — which is the
   * bound the comment claims and the one "cleared when nothing is fighting"
   * does not deliver: a 100%-follower monster, or a corridor of back-to-back
   * engagements, never lets `inCombat` read false at all, so a *different*
   * fight several steps on would inherit the exemption and be marched
   * through. A confirmed step is the fact that says the character left the
   * room the fight was in.
   */
  it('ends the exemption at the first confirmed step, with the fight still running', async () => {
    let fights = false;
    const walk = new Walker(config, queue, { willFight: () => fights });
    walk.start(ROUTE, at(1, 1, { inCombat: true }));
    await vi.advanceTimersByTimeAsync(50);
    // The step lands — in the next room, with the follower still swinging,
    // and something fighting it now.
    fights = true;
    walk.onCharacter(at(1, 2, { inCombat: true }));
    expect(walk.progress.hold).toBe('fight');
    expect(walk.walking).toBe(true);
    expect(moves(sent)).toEqual(['e']);
    walk.dispose();
  });

  it('will not walk a blocked route', () => {
    const reason = walker.start({ ...ROUTE, blocked: true, reason: 'no key' }, at(1, 1));
    expect(reason).toBe('no key');
    expect(sent).toEqual([]);
  });

  it('will not walk from a room it cannot identify', () => {
    // Starting from an unknown room makes the first step a guess about which
    // exit is being taken, and every step after it inherits that guess.
    expect(walker.start(ROUTE, at(null, null))).toBe(t('automation.walk.refusalUnknownStart'));
    expect(sent).toEqual([]);
  });

  it('will not walk a route that starts somewhere else', () => {
    expect(walker.start(ROUTE, at(7, 7))).toBe(t('automation.walk.refusalStaleRoute'));
    expect(sent).toEqual([]);
  });

  it('says so rather than walking when automation is off', () => {
    const off = new Walker({ ...config, enabled: false }, queue, {});
    expect(off.start(ROUTE, at(1, 1))).toBe(t('automation.walk.refusalDisabled'));
    expect(sent).toEqual([]);
  });

  it('treats an empty route as already there', () => {
    expect(walker.start({ ...ROUTE, steps: [] }, at(1, 1))).toBe(t('automation.walk.alreadyThere'));
  });
});

describe('starting from a rest', () => {
  /**
   * A resting character, as the status line reports one.
   */
  const resting = (over: Partial<CharacterState['vitals']> = {}): CharacterState => {
    const state = at(1, 1);
    return { ...state, vitals: { ...state.vitals, resting: true, ...over } };
  };

  /*
   * This used to send `l` first, to stand the character up. A look does not
   * break a rest (2026-08-27, docs/game-behaviour.md) and moving does — so the
   * first step was always going to end the rest by itself, and the look was a
   * command spent on nothing.
   */
  it('walks a resting character without spending a command on standing it up', async () => {
    expect(walker.start(ROUTE, resting())).toBeNull();
    await vi.advanceTimersByTimeAsync(50);
    expect(sent[0]).toBe('e');
  });

  it('walks a meditating one the same way', async () => {
    expect(walker.start(ROUTE, resting({ resting: false, meditating: true }))).toBeNull();
    await vi.advanceTimersByTimeAsync(50);
    expect(sent[0]).toBe('e');
  });

  /* Nothing is done about the rest, so nothing is announced about it. */
  it('says nothing about standing up', () => {
    walker.start(ROUTE, resting());
    expect(notices).toEqual([
      t('automation.walk.startedRunning.many', { stepCount: 2, destination: 'Third Room' })
    ]);
  });

  it('does not send a look when the character is already on its feet', async () => {
    // `l` is not free: it is a command out of the same budget the walk is
    // spent from, and one sent to stand up somebody already standing buys
    // nothing at all.
    expect(walker.start(ROUTE, at(1, 1))).toBeNull();
    await vi.advanceTimersByTimeAsync(50);
    expect(sent).toEqual(['e']);
  });

  /*
   * Standing up rather than refusing, and the reason is that refusing protects
   * nothing: the first step ends the rest whatever this does. What it would
   * buy is somebody having to type `stand` themselves after asking to walk.
   */
  it('walks rather than refusing', () => {
    expect(walker.start(ROUTE, resting())).toBeNull();
  });
});

describe('one step at a time', () => {
  it('sends only the first step, not the whole route', () => {
    // The queue would happily pace all of them, but a sent command cannot be
    // recalled: forty movement commands on the wire are forty decisions that
    // can no longer be revised, and each one is sent whether or not the last
    // one worked.
    expect(walker.start(ROUTE, at(1, 1))).toBeNull();
    vi.advanceTimersByTime(2000);
    expect(moves(sent)).toEqual(['e']);
  });

  /*
   * 2026-10-01: a rest stepped next door while a lap's walk stood held, and
   * the walk's next step went out behind it; the walk read the room the rest
   * reached as its own, a location mismatch.
   */
  it('holds its next step while another mover’s step is unanswered', () => {
    let pending = 0;
    const walk = new Walker(config, queue, {
      pendingMoves: () => pending,
      stateNow: () => at(1, 2)
    });
    walk.start(ROUTE, at(1, 1));
    expect(sent).toEqual(['e']);
    pending = 1;
    walk.onCharacter(at(1, 2));
    vi.advanceTimersByTime(50);
    expect(sent).toEqual(['e']);
    pending = 0;
    vi.advanceTimersByTime(tuning().walk.holdMs + 50);
    expect(sent).toEqual(['e', 'e']);
    walk.dispose();
  });

  /*
   * 2026-10-01 (festus): the rest step went nw out of a lair while the lap
   * stood held there; once it landed, the lap sent its lair step `e` from the
   * rest room. The walk is planned again from where the rest put it.
   */
  it('plans again from where another mover’s step landed', () => {
    let pending = 0;
    let now = at(1, 2);
    const replanned: string[] = [];
    const walk = new Walker(config, queue, {
      pendingMoves: () => pending,
      stateNow: () => now,
      replan: (to) => {
        replanned.push(to);
        return {
          cost: 1,
          blocked: false,
          steps: [{ ...ROUTE.steps[1]!, from: '1/9', command: 'se', direction: 'se' }]
        };
      }
    });
    walk.start(ROUTE, at(1, 1));
    pending = 1;
    walk.onCharacter(at(1, 2));
    vi.advanceTimersByTime(50);
    expect(sent).toEqual(['e']);
    pending = 0;
    now = at(1, 9);
    vi.advanceTimersByTime(tuning().walk.holdMs + 50);
    expect(replanned).toEqual(['1/3']);
    expect(sent).toEqual(['e', 'se']);
    walk.dispose();
  });

  it('sends its own step when another mover’s step left the character where it was', () => {
    let pending = 0;
    const replanned: string[] = [];
    const walk = new Walker(config, queue, {
      pendingMoves: () => pending,
      stateNow: () => at(1, 2),
      replan: (to) => {
        replanned.push(to);
        return 'no route';
      }
    });
    walk.start(ROUTE, at(1, 1));
    pending = 1;
    walk.onCharacter(at(1, 2));
    vi.advanceTimersByTime(50);
    pending = 0;
    vi.advanceTimersByTime(tuning().walk.holdMs + 50);
    expect(replanned).toEqual([]);
    expect(sent).toEqual(['e', 'e']);
    walk.dispose();
  });

  it('waits on a landing it cannot place, then stops rather than send a stale step', () => {
    let pending = 0;
    let now = at(1, 2);
    const ends: Array<string | null> = [];
    const walk = new Walker(config, queue, {
      pendingMoves: () => pending,
      stateNow: () => now,
      ended: (_arrived, reason) => ends.push(reason)
    });
    walk.start(ROUTE, at(1, 1));
    pending = 1;
    walk.onCharacter(at(1, 2));
    vi.advanceTimersByTime(50);
    pending = 0;
    now = at(null, null);
    vi.advanceTimersByTime(tuning().walk.holdMs + 50);
    expect(sent).toEqual(['e']);
    expect(walk.walking).toBe(true);
    vi.advanceTimersByTime(config.walk.stepTimeoutMs + tuning().walk.holdMs);
    expect(sent).toEqual(['e']);
    expect(walk.walking).toBe(false);
    expect(ends).toContain(t('automation.walk.reasonLostAfterOtherStep'));
    walk.dispose();
  });

  it('sends the next step only once the room confirms the last one', () => {
    walker.start(ROUTE, at(1, 1));
    expect(sent).toEqual(['e']);

    walker.onCharacter(at(1, 2));
    expect(sent).toEqual(['e', 'e']);
    expect(walker.progress.done).toBe(1);
  });

  it('projects the arrival from the average step since the walk began, holds included', () => {
    // The clock is set for this case alone, so the tests after it keep the real one.
    vi.setSystemTime(10_000);
    try {
      walker.start(ROUTE, at(1, 1));
      expect(walker.progress.arrivalAt).toBeNull();
      // The first step took 2 s, so the one left is projected at the same.
      vi.setSystemTime(12_000);
      walker.onCharacter(at(1, 2));
      expect(walker.progress.arrivalAt).toBe(14_000);
      vi.setSystemTime(13_000);
      walker.onCharacter(at(1, 3));
      expect(walker.progress.status).toBe('arrived');
      expect(walker.progress.arrivalAt).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  /**
   * The rooms still to travel, which is what the map draws the route with.
   *
   * Confirmed steps come off the front, so what is published is always the
   * way ahead — the request was for the route with the rooms already walked
   * removed, and the walker is the only thing that knows which those are.
   */
  it('publishes the rooms still to travel, opening with the one it is standing in', () => {
    walker.start(ROUTE, at(1, 1));
    expect(walker.progress.path).toEqual(['1/1', '1/2', '1/3']);

    // A step confirmed takes the room behind it off, and moves the anchor on.
    walker.onCharacter(at(1, 2));
    expect(walker.progress.path).toEqual(['1/2', '1/3']);
  });

  it('publishes no path once the walk has arrived', () => {
    walker.start(ROUTE, at(1, 1));
    walker.onCharacter(at(1, 2));
    walker.onCharacter(at(1, 3));
    expect(walker.progress.status).toBe('arrived');
    expect(walker.progress.path).toEqual([]);
    expect(walker.progress.ahead).toEqual([]);
  });

  /* The user, 2026-12-07: a stopped way stays drawn until a new one is planned. */
  it("keeps a stopped walk's way until the next walk is planned", () => {
    walker.start(ROUTE, at(1, 1));
    walker.stop('told to');
    expect(walker.progress.path).toEqual(['1/1', '1/2', '1/3']);
    expect(walker.progress.ahead.map((step) => step.command)).toEqual(['e', 'e']);

    // A reconnect is no new plan.
    walker.reset();
    expect(walker.progress.path).toEqual(['1/1', '1/2', '1/3']);

    walker.start(routeOf(ROUTE.steps[0]!), at(1, 1));
    walker.stop('told to');
    expect(walker.progress.path).toEqual(['1/1', '1/2']);
    // And a lap planned without a leg to walk yet.
    walker.forgetWay();
    expect(walker.progress.path).toEqual([]);
    expect(walker.progress.ahead).toEqual([]);
  });

  it('hands Play the stopped route with only the steps still owed', () => {
    expect(walker.keptRoute).toBeNull();
    walker.start(ROUTE, at(1, 1));
    expect(walker.keptRoute).toBeNull();
    walker.onCharacter(at(1, 2));
    walker.stop('told to');
    expect(walker.keptRoute).toEqual({ ...ROUTE, steps: ROUTE.steps.slice(1) });

    // Nothing is owed once a lap is planned, or once a reconnect has dropped the route.
    walker.reset();
    expect(walker.keptRoute).toBeNull();
  });

  it('says where a stopped route stood, and its reason again only while stopped', () => {
    walker.start(ROUTE, at(1, 1));
    walker.restate('Brakkle is ready, but it is far');
    expect(walker.progress.reason).toBeNull();
    walker.onCharacter(at(1, 2));
    walker.stop('Brakkle asked the party to wait');
    expect(walker.unfinished).toEqual({ to: '1/3', name: 'Third Room', left: 1, from: '1/2' });
    walker.restate('Brakkle is ready, but it is far');
    expect(walker.progress.reason).toBe('Brakkle is ready, but it is far');
  });

  it('takes rooms off a stopped way as the character walks it by hand', () => {
    walker.start(ROUTE, at(1, 1));
    walker.stop('told to');

    // Off the way, nothing comes off.
    walker.onCharacter(at(1, 9));
    expect(walker.progress.path).toEqual(['1/1', '1/2', '1/3']);

    walker.onCharacter(at(1, 2));
    expect(walker.progress.path).toEqual(['1/2', '1/3']);
    expect(walker.progress.ahead).toEqual([
      { command: 'e', name: 'Third Room', room: { map: 1, room: 3 } }
    ]);

    walker.onCharacter(at(1, 3));
    expect(walker.progress.path).toEqual([]);
  });

  it('reports arrival once every step is confirmed', () => {
    walker.start(ROUTE, at(1, 1));
    walker.onCharacter(at(1, 2));
    walker.onCharacter(at(1, 3));

    expect(walker.progress.status).toBe('arrived');
    expect(walker.progress.done).toBe(2);
    expect(notices.at(-1)).toBe(t('automation.walk.arrived', { stepName: 'Third Room' }));
  });

  /*
   * A loop narrates its own legs, so the walker does not narrate them again.
   *
   * The positive control is the assertion above it and the one below: the
   * *same* route walked loudly says both lines, so "nothing was printed" here
   * cannot pass because the walk failed to happen. `ended` is asserted too,
   * because quiet is about the console and never about the fact — the loop
   * reads that callback and would stall for ever if silence reached it.
   */
  it('says nothing about a walk something else is narrating', () => {
    const ended: boolean[] = [];
    const quiet = new Walker(config, queue, {
      notice: (m) => notices.push(m),
      ended: (arrived) => ended.push(arrived)
    });

    expect(quiet.start(ROUTE, at(1, 1), { quiet: true })).toBeNull();
    quiet.onCharacter(at(1, 2));
    quiet.onCharacter(at(1, 3));

    expect(quiet.progress.status).toBe('arrived');
    expect(quiet.progress.done).toBe(2);
    expect(ended).toEqual([true]);
    expect(notices).toEqual([]);
  });

  it('stops a quiet walk without saying so, and still reports it ended', () => {
    const ended: (string | null)[] = [];
    const quiet = new Walker(config, queue, {
      notice: (m) => notices.push(m),
      ended: (_arrived, reason) => ended.push(reason)
    });

    quiet.start(ROUTE, at(1, 1), { quiet: true });
    quiet.stop('a shut door');

    expect(ended).toEqual(['a shut door']);
    expect(notices).toEqual([]);
    // And the next walk is loud again: silence belongs to the walk that asked
    // for it, not to the walker.
    quiet.start(ROUTE, at(1, 1));
    expect(notices.at(-1)).toBe(
      t('automation.walk.startedRunning.many', { stepCount: 2, destination: 'Third Room' })
    );
  });

  it('ignores state changes that are not a room change', () => {
    walker.start(ROUTE, at(1, 1));
    // The status line ticks constantly; none of those are a step.
    walker.onCharacter(at(1, 1));
    walker.onCharacter(at(1, 1));
    expect(sent).toEqual(['e']);
    expect(walker.progress.status).toBe('walking');
  });
});

describe('stopping', () => {
  it('stops when the room is not the one the route predicted', () => {
    walker.start(ROUTE, at(1, 1));
    walker.onCharacter(
      at(9, 9, { room: { ...EMPTY_CHARACTER.room, map: 9, number: 9, name: 'Elsewhere' } })
    );

    expect(walker.progress.status).toBe('stopped');
    expect(walker.progress.reason).toBe(
      t('automation.walk.reasonWrongRoom', { roomName: 'Elsewhere' })
    );
    expect(sent).toEqual(['e']);
  });

  it('stops when the game refuses the direction', () => {
    // `direction-failed` is the game saying so outright. A retry will not help:
    // a shut door is shut until something opens it.
    walker.start(ROUTE, at(1, 1));
    walker.onBlock(block('direction-failed'));

    expect(walker.progress.status).toBe('stopped');
    expect(walker.progress.reason).toBe(t('automation.walk.reasonRefused', { command: 'e' }));
  });

  /*
   * A walk that ends on a fight is one somebody else decides what to do about
   * — a loop's leg, or a retreat. Both say so at the call site, and both go on
   * reading `ended`.
   */
  it('stops a walk that does not resume, out loud, in words that stay true', () => {
    /*
     * The reason outlives the fight by minutes: `you are in combat` is false
     * the moment `*Combat Off*` arrives, which is what *"the route says you
     * are in combat but the combat card says not in combat"* was reading.
     */
    walker.start(ROUTE, at(1, 1), { resumeAfterFight: false });
    walker.onCharacter(at(1, 1, { inCombat: true }));

    expect(walker.progress.status).toBe('stopped');
    expect(walker.progress.reason).toBe(t('automation.walk.reasonCombat'));
    const stopped = t('automation.walk.stopped', { reason: t('automation.walk.reasonCombat') });
    expect(notices).toContain(stopped);
    expect(kindOf(stopped)).toBe('walk-fight-hold');
  });

  /* A loop narrates its own legs, so this one stays silent — the fact still
     reaches `ended`, which is what the loop reads. */
  it("says nothing when it is a loop's own leg", () => {
    const ended: Array<string | null> = [];
    setWalker(
      new Walker(config, queue, {
        notice: (m) => notices.push(m),
        ended: (_arrived, reason) => ended.push(reason)
      })
    );
    walker.start(ROUTE, at(1, 1), { quiet: true, resumeAfterFight: false });
    walker.onCharacter(at(1, 1, { inCombat: true }));

    expect(notices).toEqual([]);
    expect(ended).toEqual([t('automation.walk.reasonCombat')]);
  });

  /* The map keeps a leg's line through the fight that stopped it, and after, until the next is planned. */
  it("keeps a leg's rooms on the map through the fight that stopped it", () => {
    walker.start(ROUTE, at(1, 1), { asked: false, resumeAfterFight: false });
    const owed = walker.progress.path;
    walker.onCharacter(at(1, 1, { inCombat: true }));

    expect(walker.progress.status).toBe('stopped');
    expect(owed.length).toBeGreaterThan(0);
    expect(walker.progress.path).toEqual(owed);

    walker.onCharacter(at(1, 1));
    expect(walker.progress.path).toEqual(owed);
  });

  it("keeps a player's own route on the map when a fight ends it", () => {
    walker.start(ROUTE, at(1, 1), { resumeAfterFight: false });
    walker.onCharacter(at(1, 1, { inCombat: true }));

    expect(walker.progress.status).toBe('stopped');
    expect(walker.progress.path).toEqual(['1/1', '1/2', '1/3']);
  });

  /*
   * A death is a teleport with no destination in it, so the route is over —
   * and it is over for a *reason*. Without the sentence the walk still stopped,
   * two lines later, on the temple not being the room the route predicted:
   * "you ended up somewhere the route did not expect (Temple, Halls of the
   * Dead)", which describes the symptom rather than the death. And in between
   * those two lines everything the walk would do — re-asking a held step,
   * sending the next move — goes out from a character standing somewhere it
   * did not choose to be.
   */
  it('stops on the death sentence, not two lines later on the temple', () => {
    walker.start(ROUTE, at(1, 1));
    walker.onBlock(block('user-dies'));

    expect(walker.progress.status).toBe('stopped');
    expect(walker.progress.reason).toBe(t('automation.walk.reasonDied'));
  });

  it('stops when the player moves the character themselves', () => {
    walker.start(ROUTE, at(1, 1));
    walker.notePlayerMoved();

    expect(walker.progress.status).toBe('stopped');
    /* Asserted against the dictionary rather than the words, because the words
       are the user's to change: this test failed the day the copy was reworded,
       which is a rewording breaking a test that was never about the wording. */
    expect(walker.progress.reason).toBe(t('automation.walk.reasonPlayerTookOver'));
  });

  it('stops when the location becomes ambiguous', () => {
    // "Never guess a location": a walk that continues from a guess is a
    // pathfinder sending commands into the dark.
    walker.start(ROUTE, at(1, 1));
    walker.onCharacter(at(null, null, { room: { ...EMPTY_CHARACTER.room, ambiguous: 4 } }));

    expect(walker.progress.status).toBe('stopped');
    expect(walker.progress.reason).toBe(t('automation.walk.reasonAmbiguous'));
  });

  it('asks for a prompt before giving up on a step that produces nothing', () => {
    /*
     * Without a deadline the walk sits in `walking` for ever, reporting
     * progress it is not making. With only a deadline it gives up on a silence
     * it never asked the server to break: an empty line is answered with a
     * status line and a reprint of the room, which is the very fact the walk is
     * waiting for, and it costs one command.
     */
    walker.start(ROUTE, at(1, 1));
    expect(moves(sent)).toEqual(['e']);

    vi.advanceTimersByTime(1000);
    turn();
    expect(sent).toEqual(['e', '']);
    // The nudge is not the walk ending: the whole patience runs behind it.
    expect(walker.progress.status).toBe('walking');

    vi.advanceTimersByTime(5000);
    turn();
    expect(walker.progress.status).toBe('stopped');
    const reason = t('automation.walk.reasonTimeout', { command: 'e' });
    expect(walker.progress.reason).toBe(reason);
    expect(kindOf(t('automation.walk.stopped', { reason }))).toBe('walk-timeout-stop');
    expect(decisionOf('')).toBe('walk-nudge');
    // And exactly one nudge. A second would be the client answering its own
    // silence with more of it.
    expect(sent.filter((command) => command.length === 0)).toEqual(['']);
  });

  /*
   * Todo 764: a character that drops with a step on the wire is refused every
   * step (`MoveCommand`) and handed no state, so the walk's own clock nudged
   * and then stopped as *nothing came back*, which blames the server for a
   * silence the ground explains. The test above is the positive control: the
   * rig answers standing, and that walk nudges.
   */
  it('neither nudges nor blames the server when the character drops mid-step', () => {
    let down = false;
    setWalker(
      new Walker(config, queue, {
        notice: (m) => notices.push(m),
        onTheGround: () => down
      })
    );
    walker.start(ROUTE, at(1, 1));
    expect(moves(sent)).toEqual(['e']);
    down = true;
    vi.advanceTimersByTime(6000 + TURNS);
    expect(sent).toEqual(['e']);
    expect(walker.progress.status).toBe('stopped');
    expect(walker.progress.reason).toBe(t('automation.walk.reasonGrounded', { command: 'e' }));
  });

  // A construction that does not say the character is standing is not read as standing.
  it('sends no nudge on a character nobody said is standing', () => {
    setWalker(new Walker(config, queue, { notice: (m) => notices.push(m) }));
    walker.start(ROUTE, at(1, 1));
    vi.advanceTimersByTime(6000 + TURNS);
    expect(sent).toEqual(['e']);
    expect(walker.progress.reason).toBe(t('automation.walk.reasonTimeout', { command: 'e' }));
  });

  it('drops the nudge when the answer arrives before it goes out', () => {
    /*
     * An arriving room consumes the expectation queue, so a reprint landing
     * behind the *next* step would be read as that step's arrival. Recallable
     * only while it is still queued, which is why it is dropped the moment the
     * step confirms rather than reasoned about afterwards.
     */
    const narrow = new CommandQueue(
      { ...config, pacing: { ...config.pacing, window: 1 } },
      { send: (command) => sent.push(command) }
    );
    const w = new Walker(config, narrow, {});
    w.start(ROUTE, at(1, 1));
    expect(sent).toEqual(['e']);

    // The window is shut, so the nudge is decided and queued but not sent.
    vi.advanceTimersByTime(1000);
    expect(sent).toEqual(['e']);

    w.onCharacter(at(1, 2));
    narrow.notePrompt();
    // Short of the second step's own nudge, which is a different decision.
    vi.advanceTimersByTime(500);

    // The second step, and no reprint behind it to be mistaken for its answer.
    expect(sent).toEqual(['e', 'e']);
    w.dispose();
    narrow.dispose();
  });

  it('blames the client, not the server, for a step it never sent', () => {
    /*
     * `nothing came back after se` for a step the capture holds no trace of
     * (`logs/2026-09-02_13-29-52_festus.mudcap.jsonl`) sends whoever reads it
     * to the wrong end of the wire. The time an intent spends in the queue is
     * the client's own, and a walk that gives up there has to say so.
     */
    const shut = new CommandQueue(
      { ...config, pacing: { ...config.pacing, window: 0 } },
      { send: (command) => sent.push(command) }
    );
    const w = new Walker(config, shut, {});
    w.start(ROUTE, at(1, 1));
    expect(sent).toEqual([]);

    vi.advanceTimersByTime(5000 + TURNS);
    expect(w.progress.status).toBe('stopped');
    expect(w.progress.reason).toBe(t('automation.walk.reasonNotSent', { command: 'e' }));
    w.dispose();
    shut.dispose();
  });

  it('waits, rather than giving up, while the player holds the floor', () => {
    /*
     * This is the shape the reported capture actually had: the step sat in the
     * queue while the player typed. The queue already credits held time back
     * to every expiry it is holding, and a walk's patience is an expiry clock
     * in everything but name — being charged for the player's own typing is
     * the same mistake in a smaller place. Bounded by the queue's own
     * abandoned-line ceiling, past which the hold lapses and the step goes.
     */
    const held = new CommandQueue(config, { send: (command) => sent.push(command) });
    const w = new Walker(config, held, {});
    held.noteTyping(true);
    w.start(ROUTE, at(1, 1));
    expect(sent).toEqual([]);

    // Well past the step deadline, and the walk is still walking.
    vi.advanceTimersByTime(15_000);
    expect(w.progress.status).toBe('walking');
    expect(sent).toEqual([]);

    // Enter: the floor comes back, and so does the step.
    held.noteTyping(false);
    expect(sent).toEqual(['e']);
    expect(w.progress.status).toBe('walking');
    w.dispose();
    held.dispose();
  });

  /* The review's case: a re-plan from another mover's room drops the old plan's step still queued. */
  it('sends only the new plan step when another mover moved it while its step was queued', () => {
    const held = new CommandQueue(config, { send: (command) => sent.push(command) });
    const w = new Walker(config, held, { replan: () => ROUTE });
    held.noteTyping(true);
    w.start(ROUTE, at(1, 1));
    vi.advanceTimersByTime(50);
    expect(held.queued((intent) => intent.command === 'e')).toBe(true);
    w.onCharacter(
      at(9, 9, { room: { ...EMPTY_CHARACTER.room, map: 9, number: 9, name: 'Elsewhere' } })
    );
    vi.advanceTimersByTime(1000);
    held.noteTyping(false);
    vi.advanceTimersByTime(1000);
    expect(sent).toEqual(['e']);
    expect(w.progress.status).toBe('walking');
    w.dispose();
    held.dispose();
  });

  /* Rayzor, OCI 2026-12-09: a leg's `e` queued when a second leg was started over it, and both went. */
  it('drops the superseded walk step still queued when a new walk starts', () => {
    const held = new CommandQueue(config, { send: (command) => sent.push(command) });
    const w = new Walker(config, held, {});
    held.noteTyping(true);
    w.start(ROUTE, at(1, 1));
    expect(held.queued((intent) => intent.command === 'e')).toBe(true);
    w.start(ROUTE, at(1, 1));
    held.noteTyping(false);
    // Whatever the queue holds back for a prompt's credit goes too.
    held.notePrompt();
    held.notePrompt();
    vi.advanceTimersByTime(1000);
    expect(sent).toEqual(['e']);
    expect(w.progress.status).toBe('walking');
    w.dispose();
    held.dispose();
  });

  /*
   * Cretin, 2026-12-07, walking to the Village Store: `sw` landed in 12/1282
   * with a sandworm already biting, so the fight held the step unanswered.
   * The fight over, the route was planned again from 1282, and the rest step
   * `s` out of the lair then stopped it as a location mismatch.
   */
  it('plans on from a rest step taken after a fight that met the step', () => {
    let now = at(1, 1);
    let pending = 0;
    const plannedFrom: Array<number | null> = [];
    const w = new Walker(config, queue, {
      notice: (m) => notices.push(m),
      pendingMoves: () => pending,
      stateNow: () => now,
      willFight: () => true,
      replan: () => {
        plannedFrom.push(now.room.number);
        return routeOf(stepOf(now.room.number ?? 0, 3, 'n', { name: 'Third Room' }));
      }
    });
    w.start(ROUTE, now);
    expect(sent).toEqual(['e']);

    now = at(1, 2, {
      inCombat: true,
      combat: { ...structuredClone(EMPTY_CHARACTER.combat), target: 'large sandworm' }
    });
    w.onCharacter(now);
    expect(w.progress.hold).toBe('fight');
    vi.advanceTimersByTime(25_000);

    // The fight over: planned again from 1/2, then held there to rest.
    now = hurt(at(1, 2), 30);
    w.onCharacter(now);
    vi.advanceTimersByTime(100);
    w.onCharacter(now);
    expect(w.progress.hold).toBe('health');

    pending = 1;
    w.onCharacter(now);
    vi.advanceTimersByTime(2000);
    pending = 0;
    now = hurt(
      at(1, 9, { room: { ...EMPTY_CHARACTER.room, map: 1, number: 9, name: 'Next Door' } }),
      30
    );
    w.onCharacter(now);

    expect(w.progress.status).toBe('walking');
    expect(plannedFrom).toEqual([2, 9]);
    expect(sent).toEqual(['e']);
    w.dispose();
  });

  it('walks on when an abandoned line lapses, rather than racing the queue', () => {
    /*
     * The queue writes a line off after `queue.abandonedLineMs` and sends. The
     * send wait used to sample `suppressed` when its own timer expired, so at
     * that moment the two were a coin toss — the walk could be stopped as
     * never sent by the very tick that released it. A tally of the beats the
     * queue was free has no such moment.
     */
    const held = new CommandQueue(config, { send: (command) => sent.push(command) });
    const w = new Walker(config, held, { onTheGround: () => false });
    held.noteTyping(true);
    w.start(ROUTE, at(1, 1));

    // Past the abandoned-line ceiling, which nothing here touches again: the
    // step goes out, and the wait becomes the ordinary wait on the server —
    // nudge and all.
    vi.advanceTimersByTime(21_000);
    turn();
    expect(sent).toEqual(['e', NUDGE]);
    expect(w.progress.status).toBe('walking');
    w.dispose();
    held.dispose();
  });

  it('does not give up on a step the server is holding behind the player’s line', () => {
    /*
     * The step is on the wire, then the player starts a gossip. The server
     * backlogs its answer behind the half-typed line (`TGSSocket.Send`) and
     * flushes it on Enter, so neither the nudge nor the give-up is due until
     * the line closes, and both windows start again from then.
     */
    const held = new CommandQueue(config, { send: (command) => sent.push(command) });
    const w = new Walker(config, held, { onTheGround: () => false });
    w.start(ROUTE, at(1, 1));
    expect(sent).toEqual(['e']);
    held.noteTyping(true);

    // Past the nudge and the whole patience, with the line still open.
    vi.advanceTimersByTime(10_000);
    held.noteTyping(true);
    vi.advanceTimersByTime(5_000);
    expect(sent).toEqual(['e']);
    expect(w.progress.status).toBe('walking');

    // Positive control: Enter, then the same silence nudges and gives up.
    held.noteTyping(false);
    vi.advanceTimersByTime(2_000);
    expect(sent).toEqual(['e', NUDGE]);
    expect(w.progress.status).toBe('walking');
    vi.advanceTimersByTime(5_000);
    expect(w.progress.status).toBe('stopped');
    expect(w.progress.reason).toBe(t('automation.walk.reasonTimeout', { command: 'e' }));
    w.dispose();
    held.dispose();
  });

  /*
   * How long "unanswered" is, which is a fact about the realm and used to be a
   * constant.
   *
   * `walk.nudgeAfterMs` was the whole deadline at a flat second, on the
   * reasoning that a move that landed is answered in well under one.
   * Paradigm's movement round is a measured 1,239ms
   * (`logs/2026-09-02_21-04-28_festus.mudcap.jsonl`, 22 uninterrupted town
   * steps; p25 1,228, p90 1,250), so every ordinary step was late, the
   * fallback fired on all of them, and the bare Enter it sends is answered
   * with a full reprint of the room — the console showed each room twice for
   * the whole lap and each step cost a second command.
   */
  describe('on a realm slower than the margin', () => {
    /** Longer than `nudgeAfterMs`, as Paradigm is. */
    const ANSWER_MS = 1_240;

    /** Confirms the outstanding step `ANSWER_MS` after it went out. */
    const answer = (map: number, number: number): void => {
      vi.advanceTimersByTime(ANSWER_MS);
      walker.onCharacter(at(map, number));
    };

    it('nudges once, and then not again once it knows what a move costs here', () => {
      walker.start(ROUTE, at(1, 1));

      // The first step has nothing to be measured against, so it keeps the
      // old behaviour: the margin is the whole deadline and the Enter goes.
      answer(1, 2);
      expect(sent).toEqual(['e', NUDGE, 'e']);

      // The second is given the slowest answer this realm has given plus the
      // margin, which 1,240ms is comfortably inside.
      answer(1, 3);
      expect(sent).toEqual(['e', NUDGE, 'e']);
      expect(walker.progress.status).toBe('arrived');
    });

    /* The measurement is the realm's, not the route's: a second walk starts
       knowing what the first one learned, or every route would pay the
       spurious Enter again at its top. */
    it('carries what it measured into the next walk', () => {
      walker.start(ROUTE, at(1, 1));
      answer(1, 2);
      answer(1, 3);
      sent.length = 0;

      walker.start(ROUTE, at(1, 1));
      answer(1, 2);
      expect(sent).toEqual(['e', 'e']);
    });

    /* A new connection may be a different server, so the measurement goes
       with it rather than being asserted about the next one. */
    it('forgets it on a new connection', () => {
      walker.start(ROUTE, at(1, 1));
      answer(1, 2);
      answer(1, 3);
      walker.reset();
      sent.length = 0;

      walker.start(ROUTE, at(1, 1));
      answer(1, 2);
      expect(sent).toEqual(['e', NUDGE, 'e']);
    });

    /* Measured patience is still patience for an answer, not for silence: a
       step the server never answers is nudged, however fast the realm is. */
    it('still nudges a step that goes unanswered', () => {
      walker.start(ROUTE, at(1, 1));
      answer(1, 2);
      sent.length = 0;

      // Past the slowest answer plus the margin, with nothing coming back.
      vi.advanceTimersByTime(ANSWER_MS + TUNING.walk.nudgeAfterMs + 1);
      expect(sent).toEqual([NUDGE]);
    });
  });

  it('nudges a stalled portal step as it nudges any other', () => {
    /*
     * The reprint the Enter asks for cannot spend the coordinates the script
     * stated any more: a block naming the room being left, while the portal's
     * destination is named otherwise, is the step not having landed yet, and
     * the promise waits for the real arrival (todo 808; the tracker's own
     * tests, `a scripted teleport the walker hinted`).
     */
    const PORTAL: Route = {
      ...ROUTE,
      steps: [{ ...ROUTE.steps[0]!, direction: 'portal', command: 'go crimson portal' }]
    };
    walker.start(PORTAL, at(1, 1));
    expect(sent).toEqual(['go crimson portal']);

    vi.advanceTimersByTime(TUNING.walk.nudgeAfterMs + 1);
    expect(sent).toEqual(['go crimson portal', NUDGE]);
    expect(walker.progress.status).toBe('walking');
  });

  /*
   * Except from a room nothing can be seen in: a dark reprint names nothing,
   * so the Enter's answer would still be taken as the landing (todo 808,
   * review). Said, and the step is left to its own deadline.
   */
  it('does not nudge a portal step left from a pitch-black room, and says so', () => {
    const dark = at(1, 1, {
      room: { ...EMPTY_CHARACTER.room, map: 1, number: 1, light: 'pitch black' }
    });
    setWalker(
      new Walker(config, queue, {
        notice: (m) => notices.push(m),
        stateNow: () => dark
      })
    );
    const PORTAL: Route = {
      ...ROUTE,
      steps: [{ ...ROUTE.steps[0]!, direction: 'portal', command: 'go crimson portal' }]
    };
    walker.start(PORTAL, dark);
    expect(sent).toEqual(['go crimson portal']);

    vi.advanceTimersByTime(TUNING.walk.nudgeAfterMs + 1);
    expect(sent).toEqual(['go crimson portal']);
    expect(notices).toContain(t('automation.walk.noNudgeUnseen', { command: 'go crimson portal' }));
    expect(walker.progress.status).toBe('walking');
  });

  it('says so when the arbiter refuses the step outright', () => {
    // `automation.enabled` going off under a running walk: the queue drops
    // every non-user intent, and arming a deadline against that is how a walk
    // waited eight seconds for a command the client itself had refused.
    const off = new CommandQueue({ ...config, enabled: false }, { send: (c) => sent.push(c) });
    const w = new Walker(config, off, {});
    w.start(ROUTE, at(1, 1));

    expect(sent).toEqual([]);
    expect(w.progress.status).toBe('stopped');
    expect(w.progress.reason).toBe(t('automation.walk.reasonNotQueued', { command: 'e' }));
    w.dispose();
    off.dispose();
  });

  it('cancels a queued step that has not reached the wire', () => {
    // Anything not yet sent is still revisable; that is the point of the queue.
    const narrow = new CommandQueue(
      { ...config, pacing: { ...config.pacing, window: 1 } },
      { send: (command) => sent.push(command) }
    );
    const w = new Walker(config, narrow, {});
    w.start(ROUTE, at(1, 1));
    // Confirm step one so step two is enqueued, but hold the window shut so it
    // cannot be sent.
    w.onCharacter(at(1, 2));
    expect(sent).toEqual(['e']);

    w.stop('testing');
    narrow.notePrompt();
    vi.advanceTimersByTime(2000);

    expect(sent).toEqual(['e']);
    w.dispose();
    narrow.dispose();
  });

  it('does nothing when stopped twice', () => {
    walker.start(ROUTE, at(1, 1));
    walker.stop('first');
    walker.stop('second');
    expect(walker.progress.reason).toBe('first');
  });

  it('is inert after a stop', () => {
    walker.start(ROUTE, at(1, 1));
    walker.stop('testing');
    walker.onCharacter(at(1, 2));
    expect(sent).toEqual(['e']);
  });
});

describe('progress', () => {
  it('reports the step in flight while walking, and nothing once stopped', () => {
    walker.start(ROUTE, at(1, 1));
    expect(walker.progress).toMatchObject({
      status: 'walking',
      done: 0,
      total: 2,
      destination: 'Third Room',
      destinationRoom: { map: 1, room: 3 },
      // The room each name stands for, so the card can open it: a room the
      // character is not in is a control, not text.
      step: { command: 'e', name: 'Second Room', to: { map: 1, room: 2 } },
      // Each room still to come, named and placed, so the card can open it (todo 1523).
      ahead: [
        { command: 'e', name: 'Second Room', room: { map: 1, room: 2 } },
        { command: 'e', name: 'Third Room', room: { map: 1, room: 3 } }
      ]
    });

    walker.stop('testing');
    expect(walker.progress.step).toBeNull();
  });

  it('forgets everything on a new connection', () => {
    walker.start(ROUTE, at(1, 1));
    walker.reset();
    expect(walker.progress.status).toBe('idle');
    expect(walker.progress.total).toBe(0);
  });
});

/**
 * A route stands still while the character is too hurt to be travelling.
 *
 * Reported with a transcript in which the character was **already sitting** —
 * `[HP=33/KAI=0]: (Resting)` — when `Walking 29 steps to Bank of Godfrey`
 * stood it up and marched it at 33 HP through five dark rooms it had no light
 * for. A loop already refused to do that; a route the player asked for did
 * not, and `restBelow`/`restTo` are one pair meaning *the character does not
 * travel below this*.
 */
/*
 * A `rest` this client asked for, and the step that used to undo it.
 *
 * Moving breaks a rest. `rest`, `sn` and a direction were decided in the same
 * tick, from the same state, and went out one millisecond apart: the character
 * sat down and stood straight back up, seven times out of seven, and the
 * experience rate went to zero (todo 14). The two guards on *deciding* to rest
 * are still right — at the moment they run, nothing is moving the character.
 * This is the claim made after: once `rest` is out, no walk starts until the
 * server has answered.
 */
describe('a rest whose answer has not come back', () => {
  const walkerWaiting = (): { walk: Walker; land: () => void } => {
    let resting = true;
    const walk = new Walker(config, queue, {
      notice: (m) => notices.push(m),
      stateNow: () => at(1, 1),
      restInFlight: () => resting
    });
    return {
      walk,
      land: () => {
        resting = false;
      }
    };
  };

  it('holds the step rather than breaking the rest', async () => {
    const { walk } = walkerWaiting();
    expect(walk.start(ROUTE, at(1, 1))).toBeNull();
    await vi.advanceTimersByTimeAsync(50);
    expect(sent).toEqual([]);
    expect(walk.progress.hold).toBe('resting');
    // A hold, not a refusal: the walk is still on.
    expect(walk.progress.status).toBe('walking');
    walk.dispose();
  });

  it('says why it paused, because a route that stops looks like a broken client', () => {
    const { walk } = walkerWaiting();
    walk.start(ROUTE, at(1, 1));
    expect(notices).toContain(t('automation.walk.restHolding'));
    walk.dispose();
  });

  /*
   * The positive control, and the half that proves it cannot deadlock: the
   * window closes on its own -- `(Resting)` arrives, or `tuning.rest.askedMs`
   * expires -- and the step goes out with nothing having nudged the walk. The
   * absence above would pass just as well on a walker that never sends at all.
   */
  it('steps once the window has closed, with nothing to nudge it', async () => {
    const { walk, land } = walkerWaiting();
    walk.start(ROUTE, at(1, 1));
    await vi.advanceTimersByTimeAsync(50);
    expect(sent).toEqual([]);
    land();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(sent).toEqual(['e']);
    expect(walk.progress.hold).toBeNull();
    walk.dispose();
  });

  /*
   * Rayzor, 2026-10-23: held beside the gravedigger, the rest step took him
   * next door out of the lair, and the walk stepped straight back in at 21/111.
   * The wait goes with the walk: it rests next door, then walks back in.
   */
  it('keeps the wait next door, and walks back to the monster once it is met', async () => {
    const waiting = { name: 'gravedigger', wait: { health: 0, mana: 0.5 } };
    const manaAt = (x: number, y: number, mana: number): CharacterState => {
      const room = at(x, y);
      return { ...room, vitals: { ...room.vitals, hp: 100, hpMax: 100, mana, manaMax: 100 } };
    };
    let pending = 0;
    let now = manaAt(1, 1, 40);
    const planned: string[] = [];
    const walk = new Walker(config, queue, {
      notice: (m) => notices.push(m),
      pendingMoves: () => pending,
      stateNow: () => now,
      waitingOn: (state) => (state.room.number === 1 ? waiting : null),
      replan: (to) => {
        planned.push(`to ${to}`);
        return to === '1/1'
          ? {
              cost: 1,
              blocked: false,
              steps: [{ ...ROUTE.steps[0]!, from: '1/9', to: '1/1', command: 's', direction: 's' }]
            }
          : { cost: 1, blocked: false, steps: [] };
      },
      routeBetween: (from, to) => {
        planned.push(`${from} to ${to}`);
        return ROUTE;
      }
    });
    walk.start(ROUTE, now, { holdWhenHurt: false });
    await vi.advanceTimersByTimeAsync(50);
    expect(walk.progress.hold).toBe('waiting');
    // The rest step goes next door; the walk keeps the wait there.
    pending = 1;
    walk.onCharacter(now);
    pending = 0;
    now = manaAt(1, 9, 40);
    await vi.advanceTimersByTimeAsync(tuning().walk.holdMs * 3);
    expect(sent).toEqual([]);
    expect(walk.waitingFor).toEqual(waiting);
    // A room not placed is not the monster's room: the wait stands.
    now = { ...at(null, null), vitals: now.vitals };
    await vi.advanceTimersByTimeAsync(tuning().walk.holdMs * 2);
    expect(sent).toEqual([]);
    expect(walk.waitingFor).toEqual(waiting);
    // Met next door: the way back in first, then the rest of the route.
    now = manaAt(1, 9, 50);
    await vi.advanceTimersByTimeAsync(tuning().walk.holdMs + 50);
    expect(planned).toContain('to 1/1');
    expect(planned).toContain(`1/1 to ${ROUTE.steps.at(-1)!.to}`);
    expect(sent).toEqual(['s']);
    expect(notices).toContain(t('automation.walk.waitBack', { target: 'gravedigger' }));
    walk.dispose();
  });

  it('never holds a walk beside a waiting monster while the maximum is unread', async () => {
    const base = at(1, 1);
    const current: CharacterState = {
      ...base,
      vitals: { ...base.vitals, hp: 100, hpMax: 100, mana: 40, manaMax: null }
    };
    const walk = new Walker(config, queue, {
      stateNow: () => current,
      waitingOn: () => ({ name: 'gravedigger', wait: { health: 0, mana: 0.5 } })
    });
    expect(walk.start(ROUTE, current, { holdWhenHurt: false })).toBeNull();
    await vi.advanceTimersByTimeAsync(50);
    expect(sent).toEqual(['e']);
    // Nor is it kept to hold the walk once past the monster.
    expect(walk.waitingFor).toBeNull();
    walk.dispose();
  });

  /* Nothing claimed where nobody is counting: the behaviour before this. */
  it('does not hold at all where the session answers nothing', async () => {
    const walk = new Walker(config, queue, { stateNow: () => at(1, 1) });
    walk.start(ROUTE, at(1, 1));
    await vi.advanceTimersByTimeAsync(50);
    expect(sent).toEqual(['e']);
    walk.dispose();
  });
});

/*
 * Yang's run with auto-combat off (OmniverseBBS, 2026-12-16): the step went
 * out ahead of the teleport on every line, and the teleport waits for a move
 * on the wire, so it never went.
 */
describe('a teleport that is due', () => {
  it('holds the step until it is no longer due', async () => {
    let due = true;
    const walk = new Walker(config, queue, {
      notice: (m) => notices.push(m),
      stateNow: () => at(1, 1),
      teleportDue: () => due
    });
    walk.start(ROUTE, at(1, 1));
    await vi.advanceTimersByTimeAsync(TUNING.walk.holdMs * 2);
    expect(sent).toEqual([]);
    expect(walk.progress.status).toBe('walking');
    // Recorded once for the stretch, not once a beat.
    const holding = t('automation.walk.teleportHolding');
    expect(notices.filter((said) => said === holding)).toHaveLength(1);
    // The positive control: no longer due, the step goes on the next beat.
    due = false;
    await vi.advanceTimersByTimeAsync(TUNING.walk.holdMs * 2);
    expect(moves(sent)).toEqual(['e']);
    walk.dispose();
  });

  it('records the hold again on the next walk', async () => {
    const walk = new Walker(config, queue, {
      notice: (m) => notices.push(m),
      stateNow: () => at(1, 1),
      teleportDue: () => true
    });
    const holding = t('automation.walk.teleportHolding');
    walk.start(ROUTE, at(1, 1));
    await vi.advanceTimersByTimeAsync(TUNING.walk.holdMs * 2);
    expect(notices.filter((said) => said === holding)).toHaveLength(1);
    walk.stop('you asked it to');
    walk.start(ROUTE, at(1, 1));
    await vi.advanceTimersByTimeAsync(TUNING.walk.holdMs * 2);
    expect(notices.filter((said) => said === holding)).toHaveLength(2);
    walk.dispose();
  });
});

/* Cretin drowned on the way to the Ice Jewel Cave, 2026-12-24: the fish-helm is seen on before the step in. */
describe('a timed passage ahead', () => {
  const walkerAt = (ahead: () => PassageAhead): Walker =>
    new Walker(config, queue, {
      notice: (m) => notices.push(m),
      stateNow: () => at(1, 1),
      passageAhead: ahead
    });

  it('holds the step in until its stopper is worn, said once', async () => {
    let ahead: PassageAhead = { kind: 'wait', why: 'waiting on the helm' };
    const walk = walkerAt(() => ahead);
    walk.start(ROUTE, at(1, 1));
    await vi.advanceTimersByTimeAsync(TUNING.walk.holdMs * 3);
    expect(moves(sent)).toEqual([]);
    expect(notices.filter((said) => said === 'waiting on the helm')).toHaveLength(1);
    // The positive control: worn, the step goes on the next beat.
    ahead = { kind: 'go' };
    await vi.advanceTimersByTimeAsync(TUNING.walk.holdMs * 2);
    expect(moves(sent)).toEqual(['e']);
    walk.dispose();
  });

  it('ends the walk outside it where none will be', () => {
    const walk = walkerAt(() => ({ kind: 'stop', why: 'no helm' }));
    walk.start(ROUTE, at(1, 1));
    expect(moves(sent)).toEqual([]);
    expect(walk.progress.status).not.toBe('walking');
    expect(notices.some((said) => said.includes('no helm'))).toBe(true);
    walk.dispose();
  });
});

/*
 * The room read again after a kill, and the step that used to beat it (todo
 * 814). Items drop without a word, so the loot reads the floor off a reprint;
 * a step sent first puts the `get` that reprint earns in the next room.
 */
describe('a floor read whose answer has not come back', () => {
  const walkerReading = (): { walk: Walker; land: () => void } => {
    let reading = true;
    const walk = new Walker(config, queue, {
      notice: (m) => notices.push(m),
      stateNow: () => at(1, 1),
      floorInFlight: () => reading
    });
    return {
      walk,
      land: () => {
        reading = false;
      }
    };
  };

  it('holds the step until the floor has been read', async () => {
    const { walk } = walkerReading();
    expect(walk.start(ROUTE, at(1, 1))).toBeNull();
    await vi.advanceTimersByTimeAsync(50);
    expect(sent).toEqual([]);
    expect(walk.progress.status).toBe('walking');
    walk.dispose();
  });

  // The positive control: the window closing lets the step go with nothing to nudge it.
  it('steps once the read has landed', async () => {
    const { walk, land } = walkerReading();
    walk.start(ROUTE, at(1, 1));
    await vi.advanceTimersByTimeAsync(50);
    expect(sent).toEqual([]);
    land();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(sent).toEqual(['e']);
    walk.dispose();
  });

  /*
   * Todo 765: the hold was re-asked only on its `walk.holdMs` beat, so a read
   * answered in a tenth of a second still cost up to a second and a half per
   * kill. The first block after it closes brings the beat forward.
   */
  it('steps on the read closing, not on the next beat', async () => {
    const { walk, land } = walkerReading();
    walk.start(ROUTE, at(1, 1));
    await vi.advanceTimersByTimeAsync(50);
    // A block while the read is still out wakes nothing.
    walk.onBlock(block('room-items'));
    await vi.advanceTimersByTimeAsync(1);
    expect(sent).toEqual([]);
    land();
    walk.onBlock(block('status-line'));
    await vi.advanceTimersByTimeAsync(1);
    expect(sent).toEqual(['e']);
    // And once: the beat it replaced does not send the step a second time.
    await vi.advanceTimersByTimeAsync(TUNING.walk.holdMs * 2);
    expect(moves(sent)).toEqual(['e']);
    walk.dispose();
  });
});

/*
 * The user's log, 2026-11-26: `search` and `e` went out in the same second, so
 * the `get spade` its listing earned ran in the next room. The search is
 * offered from `beforeStep`, and the step waits for its answer.
 */
describe('a search sent ahead of a step', () => {
  it('holds the step until the search is answered', async () => {
    let searching = false;
    let searched = false;
    const walk = new Walker(config, queue, {
      stateNow: () => at(1, 1),
      // Once, as `AutoSearch` searches a room once.
      beforeStep: () => {
        if (searched) return;
        searched = searching = true;
        queue.enqueue({ command: 'search', priority: 'movement', reason: 'search' });
      },
      floorInFlight: () => searching
    });
    walk.start(ROUTE, at(1, 1));
    await vi.advanceTimersByTimeAsync(50);
    expect(sent).toEqual(['search']);
    searching = false;
    walk.onBlock(block('status-line'));
    await vi.advanceTimersByTimeAsync(TUNING.walk.holdMs * 2);
    expect(sent).toEqual(['search', 'e']);
    walk.dispose();
  });
});

describe('what goes ahead of a step', () => {
  /* Since 2026-09-03 the walker tells whoever is listening about the room a
     step is about to enter, *before* the step is queued, so a torch lit for
     it reaches the wire first. */
  it('is told the destination’s level before the step is queued', () => {
    const seen: Array<{ ahead: { name: string; light: number | undefined }; sentSoFar: number }> =
      [];
    const walk = new Walker(config, queue, {
      notice: (m) => notices.push(m),
      stateNow: () => at(1, 1),
      beforeStep: (ahead) => seen.push({ ahead, sentSoFar: sent.length })
    });
    const dark: Route = {
      ...ROUTE,
      steps: [{ ...ROUTE.steps[0]!, dark: true, light: -175 }, ROUTE.steps[1]!]
    };
    expect(walk.start(dark, at(1, 1))).toBeNull();
    expect(seen).toEqual([{ ahead: { name: 'Second Room', light: -175 }, sentSoFar: 0 }]);
    expect(moves(sent)).toEqual(['e']);
    walk.dispose();
  });

  it('is not asked again for a retry behind a door', () => {
    const seen: string[] = [];
    const walk = new Walker(
      { ...config, movement: { ...config.movement, openDoors: true, openTries: 1 } },
      queue,
      {
        notice: (m) => notices.push(m),
        stateNow: () => at(1, 1),
        beforeStep: (ahead) => seen.push(ahead.name)
      }
    );
    walk.start(ROUTE, at(1, 1));
    walk.onBlock(block('direction-failed', { barrier: 'door' }));
    vi.advanceTimersByTime(50);
    expect(seen).toEqual(['Second Room']);
    walk.dispose();
  });
});

describe('what a walk still owes across a lost connection', () => {
  it('a plain route owes its destination while it is being walked', () => {
    expect(walker.journey).toBeNull();
    expect(walker.start(ROUTE, at(1, 1))).toBeNull();
    expect(walker.journey).toEqual({ to: '1/3', name: 'Third Room' });
  });

  /* A stopped route is a plan the client is no longer following; picking it
     back up would walk a journey the player had already watched end. */
  it('owes nothing once the walk has ended', () => {
    walker.start(ROUTE, at(1, 1));
    walker.stop(t('session.walk.stoppedConnectionClosed'));
    expect(walker.journey).toBeNull();
  });

  /* A loop's leg, an errand's walk and a retreat's walk home are each planned
     again by what asked for them. Offered back as well, the pick-up would walk
     one on top of the loop's own leg. */
  it('a walk whose owner plans it again is not offered back', () => {
    expect(walker.start(ROUTE, at(1, 1), { resumeAfterLoss: false })).toBeNull();
    expect(walker.journey).toBeNull();
  });
});

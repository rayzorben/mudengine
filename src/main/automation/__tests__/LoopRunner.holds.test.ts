/**
 * LoopRunner: losing its place or the connection, and holding for hurt, mana, escapes and conditions.
 * Helpers and hooks: `LoopRunner.harness.ts`.
 */
import { describe, expect, it, vi } from 'vitest';
import { t } from '../../app/i18n';
import { LoopRunner } from '../LoopRunner';
import { EMPTY_CHARACTER, type CharacterState } from '../../../shared/character';
import { DEFAULT_CONFIG } from '../../../shared/config';
import { DEFAULT_INTERNAL } from '../../../shared/internal';
import { noticeLog } from './noticeLog';
import { loop, planner, reachNext, route, state, useLoopRunnerHarness } from './LoopRunner.harness';

useLoopRunnerHarness();

describe('losing its place', () => {
  it('asks where it is and tries again, rather than dying of a missing fact', () => {
    let located = 0;
    let lost = true;
    const { planner: p, walked } = planner({
      routeTo: (stop) => (lost ? t('session.loop.unknownRoom') : route(stop.name))
    });
    const runner = new LoopRunner(p, { locate: () => (located += 1) });
    runner.start(loop, state());
    expect(located).toBe(1);
    expect(walked).toEqual([]);
    expect(runner.progress.status).toBe('running');
    // The rm answered and the room resolved; the retry plans and walks.
    lost = false;
    vi.advanceTimersByTime(2_600);
    expect(walked).toEqual(['Arena']);
  });

  /*
   * Todo 759, `logs/2026-09-16_09-47-24_festus.mudcap.jsonl` t=13378496: a
   * move answered 56s late landed unplaced, followed by eight status lines in
   * one read. The ask armed `waiting`, every status line is a state change,
   * so each re-planned from the same unplaced room and asked again: five
   * `rm`s in 3ms, exactly `maxLocates`, before the first could be answered.
   */
  it('asks once and waits for the answer, however many lines arrive before it', () => {
    let located = 0;
    let at: string | null = null;
    const { planner: p, walked } = planner({
      routeTo: (stop) => (at === null ? t('session.loop.unknownRoom') : route(stop.name)),
      hereNow: () => at
    });
    const runner = new LoopRunner(p, { locate: () => (located += 1) });
    runner.start(loop, state());
    expect(located).toBe(1);
    for (let line = 0; line < 7; line += 1) runner.onCharacter(state());
    expect(located).toBe(1);
    expect(walked).toEqual([]);
    // Positive control: the answer places the character, and that line plans
    // the leg at once rather than waiting out the backstop.
    at = '1/1';
    runner.onCharacter(state());
    expect(walked).toEqual(['Arena']);
    // And the backstop is put down with the ask, or it plans the leg twice.
    vi.advanceTimersByTime(2_600);
    expect(walked).toEqual(['Arena']);
    expect(located).toBe(1);
  });

  /*
   * Todo 762: a lap started where the client cannot place the character runs
   * and asks, so the press reports it started. It used to hand back *I cannot
   * tell which room you are in* as a refusal over a lap that went on retrying.
   */
  it('reports a lap started unplaced as started, since it runs and asks', () => {
    let located = 0;
    const { planner: p } = planner({ routeTo: () => t('session.loop.unknownRoom') });
    const runner = new LoopRunner(p, { locate: () => (located += 1) });
    expect(runner.start(loop, state())).toBeNull();
    expect(located).toBe(1);
    expect(runner.progress.status).toBe('running');
    // And a resume from an unplaced room says the same thing.
    runner.stop('paused');
    expect(runner.resume(state(), 'player')).toBeNull();
    expect(located).toBe(2);
    expect(runner.progress.status).toBe('running');
  });

  /*
   * Todo 764: each ask is a wait of `locateWaitMs` for a room block to place
   * the character. On a realm with no locate word the ask is a step
   * (`PlacingStep`, 2026-11-11, tested there); here the ask is a stub. One
   * wait per ask, the whole budget, then the lap stops and says why. The
   * test above is the control: a room placing it mid-wait plans at once.
   */
  it('waits locateWaitMs per ask where the realm has no word, then stops out loud', () => {
    const { locateWaitMs: wait, maxLocates } = DEFAULT_INTERNAL.tuning.loop;
    let asks = 0;
    const { planner: p, walked } = planner({
      routeTo: () => t('session.loop.unknownRoom'),
      hereNow: () => null
    });
    const runner = new LoopRunner(p, { locate: () => void (asks += 1) });
    expect(runner.start(loop, state())).toBeNull();
    for (let ask = 1; ask <= maxLocates; ask += 1) {
      expect(asks).toBe(ask);
      vi.advanceTimersByTime(wait - 1);
      expect(asks).toBe(ask);
      expect(runner.progress.status).toBe('running');
      vi.advanceTimersByTime(1);
    }
    expect(asks).toBe(maxLocates);
    expect(walked).toEqual([]);
    expect(runner.progress.status).toBe('stopped');
    expect(runner.progress.reason).toContain(t('session.loop.unknownRoom'));
  });

  it('gives up after enough unanswered asks', () => {
    let located = 0;
    const { planner: p } = planner({
      routeTo: () => t('session.loop.unknownRoom')
    });
    const runner = new LoopRunner(p, { locate: () => (located += 1) });
    runner.start(loop, state());
    for (let i = 0; i < 12; i += 1) vi.advanceTimersByTime(2_600);
    expect(located).toBe(5);
    expect(runner.progress.status).toBe('stopped');
  });
});

/*
 * A character lying mortally wounded is handed no state, so nothing reaches
 * `onCharacter` to hold the lap, and its own clocks went on: the dwell lapsed
 * and walked a step the server refuses (`MoveCommand`) (todo 760).
 */
describe('on the ground', () => {
  it('lets the dwell lapse without leaving, and walks on once up', () => {
    let down = false;
    const { planner: p, walked } = planner({ onTheGround: () => down });
    const runner = new LoopRunner(p, {});
    runner.start(loop, state());
    runner.onWalkEnded(true, null, state());
    expect(walked).toEqual(['Arena']);
    down = true;
    vi.advanceTimersByTime(120_000);
    expect(walked).toEqual(['Arena']);
    expect(runner.progress.stop).toBe(1);
    // Positive control: up, and the next line takes the lap to the next stop.
    down = false;
    runner.onCharacter(state());
    expect(walked).toEqual(['Arena', 'Road']);
  });

  it('plans nothing on the locate retry either', () => {
    let down = false;
    let at: string | null = null;
    const { planner: p, walked } = planner({
      routeTo: (stop) => (at === null ? t('session.loop.unknownRoom') : route(stop.name)),
      hereNow: () => at,
      onTheGround: () => down
    });
    const runner = new LoopRunner(p, { locate: () => undefined });
    runner.start(loop, state());
    down = true;
    at = '1/1';
    vi.advanceTimersByTime(2_600);
    expect(walked).toEqual([]);
    down = false;
    runner.onCharacter(state());
    expect(walked).toEqual(['Arena']);
  });
});

describe('losing its place mid-walk', () => {
  it('asks where it is instead of counting a failure against the stop', () => {
    let located = 0;
    const { planner: p, walked } = planner();
    const runner = new LoopRunner(p, { locate: () => (located += 1) });
    runner.start(loop, state());
    expect(walked).toEqual(['Arena']);
    // The walk died of a lost location — the stop itself was never at fault.
    runner.onWalkEnded(false, t('automation.walk.reasonAmbiguous'), state());
    expect(located).toBe(1);
    expect(runner.progress.status).toBe('running');
    // The rm answered; the same stop is planned again.
    vi.advanceTimersByTime(2_600);
    expect(walked).toEqual(['Arena', 'Arena']);
  });

  /*
   * Todo 767: a step nothing answered is probed (`Claims`' stale probe, 3s),
   * `Location:` places the character by the realm's own coordinates, and the
   * walk still ends *nothing came back* at its 8s deadline. The ask here read
   * the walker's sentence, never the room, so a second `rm` went out to repeat
   * coordinates the realm had just stated. Planned again from them instead.
   */
  it('asks nothing when the realm has already stated the room', () => {
    const room = (resolvedBy: 'coordinates' | 'movement'): CharacterState =>
      state({
        room: { ...structuredClone(EMPTY_CHARACTER).room, map: 1, number: 1, resolvedBy }
      });
    const lost = t('automation.walk.reasonTimeout', { command: 'n' });
    let located = 0;
    const { planner: p, walked } = planner();
    const runner = new LoopRunner(p, { locate: () => (located += 1) });
    runner.start(loop, state());
    runner.onWalkEnded(false, lost, room('coordinates'));
    expect(located).toBe(0);
    expect(walked).toEqual(['Arena', 'Arena']);
    expect(runner.progress.status).toBe('running');
    // The positive control: a room only inferred, and the same ending asks.
    runner.onWalkEnded(false, lost, room('movement'));
    expect(located).toBe(1);
    expect(walked).toEqual(['Arena', 'Arena']);
  });

  /*
   * Stated before the step, and the step's probe not yet answered: the room is
   * still `coordinates`, but the claim is owed, so the lap waits it out rather
   * than planning from the room the step may have left (review, todo 767).
   */
  it('waits out a step still owed even where the room was stated before it', () => {
    let owed = true;
    let located = 0;
    const { planner: p, walked } = planner({ moveInFlight: () => owed });
    const runner = new LoopRunner(p, { locate: () => (located += 1) });
    owed = false;
    runner.start(loop, state());
    owed = true;
    const stated = state({
      room: {
        ...structuredClone(EMPTY_CHARACTER).room,
        map: 1,
        number: 1,
        resolvedBy: 'coordinates'
      }
    });
    runner.onWalkEnded(false, t('automation.walk.reasonTimeout', { command: 'n' }), stated);
    vi.advanceTimersByTime(DEFAULT_INTERNAL.tuning.loop.locateWaitMs * 3);
    expect(walked).toEqual(['Arena']);
    expect(located).toBe(0);
    // The claim settles, and the next beat plans from where it left the character.
    owed = false;
    vi.advanceTimersByTime(DEFAULT_INTERNAL.tuning.loop.locateWaitMs);
    expect(walked).toEqual(['Arena', 'Arena']);
    expect(located).toBe(0);
  });
});

/*
 * Running away is a hold, not an ending.
 *
 * The lap must not walk on at once — the room it ran out of is one room away,
 * and an escape's `e` answered by the loop's `w` two seconds later
 * is the measured death spiral (`logs/2026-09-02_09-58-25_festus...`). But it
 * must walk on eventually: a lap ends when the player stops it, when the
 * character dies, or when its stops fail wholesale, and automation working is
 * none of the three.
 */
describe('holding after an escape', () => {
  const at = (hp: number): CharacterState =>
    state({ vitals: { ...structuredClone(EMPTY_CHARACTER).vitals, hp, hpMax: 100 } });

  it('stands still for the settle and then walks the lap on', () => {
    const { planner: p, walked } = planner();
    const runner = new LoopRunner(p, {});
    runner.start(loop, at(100));
    runner.onWalkEnded(true, null, at(100));
    runner.noteEscaped();
    expect(runner.progress).toMatchObject({ status: 'running', hold: 'retreated', stop: 1 });
    expect(runner.progress.need).toEqual({ why: 'settle' });
    // The dwell lapsing is not the hold lifting.
    vi.advanceTimersByTime(5_000);
    runner.onCharacter(at(100));
    expect(walked).toEqual(['Arena']);
    // Past the settle, and healthy: the lap picks up where it left off.
    vi.advanceTimersByTime(4_000);
    runner.onCharacter(at(100));
    expect(runner.progress.hold).toBeNull();
    expect(walked).toEqual(['Arena', 'Road']);
  });

  /* A player's attack is over when the server stops counting it (todo 78):
     the lap waits out the window, and a later blow moves its end on. */
  it('waits out the PvP window after a run from a player', () => {
    const { planner: p, walked } = planner();
    const runner = new LoopRunner(p, {});
    runner.start(loop, at(100));
    runner.onWalkEnded(true, null, at(100));
    runner.noteEscaped(Date.now() + 60_000);
    vi.advanceTimersByTime(30_000);
    // A second blow inside the window: its end moves on by its own figure.
    runner.notePvpWindow(Date.now() + 60_000);
    vi.advanceTimersByTime(45_000);
    runner.onCharacter(at(100));
    // Past the settle and the first window, still inside the second.
    expect(runner.progress.hold).toBe('retreated');
    expect(runner.progress.need).toEqual({ why: 'player' });
    expect(walked).toEqual(['Arena']);
    vi.advanceTimersByTime(16_000);
    runner.onCharacter(at(100));
    expect(runner.progress.hold).toBeNull();
    expect(walked).toEqual(['Arena', 'Road']);
  });

  /* Run away *and* hurt is the ordinary case, and the health ceiling outlives
     the settle: walking on at 40% is walking back into what the escape was for. */
  it('waits for the health as well as the clock', () => {
    const { planner: p, walked } = planner();
    const runner = new LoopRunner(p, {});
    runner.start(loop, at(100));
    runner.onWalkEnded(true, null, at(40));
    runner.noteEscaped();
    vi.advanceTimersByTime(30_000);
    runner.onCharacter(at(40));
    expect(walked).toEqual(['Arena']);
    runner.onCharacter(at(80));
    expect(walked).toEqual(['Arena', 'Road']);
  });

  /*
   * Rayzor, 2026-11-12: the run went under 35% mana at full health, the lap
   * walked on at health alone, and the first cast of the next fight ran
   * again, six times in a minute. With `restToMana` over the floor the lap
   * waits for it; under it, for the floor and the margin.
   */
  it('waits for mana after a run for mana', () => {
    const { planner: p, walked } = planner();
    const notices: string[] = [];
    const runner = new LoopRunner(p, { notice: (m) => notices.push(m) });
    const drained = (mana: number): CharacterState =>
      state({ vitals: { ...EMPTY_CHARACTER.vitals, hp: 100, hpMax: 100, mana, manaMax: 100 } });
    runner.configure({ ...DEFAULT_CONFIG.automation.health, restBelowMana: 0, restToMana: 0.55 });
    runner.start(loop, drained(100));
    runner.onWalkEnded(true, null, drained(30));
    runner.noteEscaped(0, 0.35);
    vi.advanceTimersByTime(30_000);
    runner.onCharacter(drained(40));
    runner.onCharacter(drained(50));
    expect(runner.progress.hold).toBe('retreated');
    expect(runner.progress.need).toEqual({ why: 'mana', to: 0.55 });
    expect(walked).toEqual(['Arena']);
    const said = t('automation.loops.heldForManaAfterEscape', { percent: '40%', target: '55%' });
    expect(notices.filter((m) => m === said)).toHaveLength(1);
    runner.onCharacter(drained(55));
    expect(walked).toEqual(['Arena', 'Road']);
  });

  /*
   * `fleeGoto.resume`: a teleport lands with no mana floor in the run, and the
   * lap waits for mana to the rest limit all the same, then walks on.
   */
  it('waits for mana to the rest limit after a teleport when asked to', () => {
    const { planner: p, walked } = planner();
    const runner = new LoopRunner(p, {});
    const drained = (mana: number): CharacterState =>
      state({ vitals: { ...EMPTY_CHARACTER.vitals, hp: 100, hpMax: 100, mana, manaMax: 100 } });
    runner.configure({ ...DEFAULT_CONFIG.automation.health, restBelowMana: 0.2, restToMana: 0.8 });
    runner.start(loop, drained(100));
    runner.onWalkEnded(true, null, drained(10));
    runner.noteEscaped(0, 0, true);
    vi.advanceTimersByTime(30_000);
    runner.onCharacter(drained(50));
    expect(runner.progress.hold).toBe('retreated');
    expect(walked).toEqual(['Arena']);
    runner.onCharacter(drained(80));
    expect(walked).toEqual(['Arena', 'Road']);
  });

  /* The control: where nothing runs for mana, the same mana walks on at health alone. */
  it('does not wait for mana where nothing runs for mana', () => {
    const { planner: p, walked } = planner();
    const runner = new LoopRunner(p, {});
    const drained = state({
      vitals: { ...EMPTY_CHARACTER.vitals, hp: 100, hpMax: 100, mana: 30, manaMax: 100 }
    });
    runner.start(loop, drained);
    runner.onWalkEnded(true, null, drained);
    runner.noteEscaped();
    vi.advanceTimersByTime(30_000);
    runner.onCharacter(drained);
    expect(walked).toEqual(['Arena', 'Road']);
  });

  /* A `safe-haven` escape walks the character home while the loop is held. That
     walk is not the lap's: it is neither an arrival at the stop nor the stop
     failing, and nothing of the loop's own may be planned across it. */
  it('leaves the retreat walk alone, and does not plan across it', () => {
    let retreating = true;
    const { planner: p, walked } = planner({ walking: () => retreating });
    const runner = new LoopRunner(p, {});
    runner.start(loop, at(100));
    runner.onWalkEnded(true, null, at(100));
    runner.noteEscaped();
    // The retreat arrives somewhere the lap never chose.
    runner.onWalkEnded(true, null, at(100));
    expect(runner.progress).toMatchObject({ hold: 'retreated', stop: 1, laps: 0 });
    vi.advanceTimersByTime(30_000);
    runner.onCharacter(at(100));
    expect(walked).toEqual(['Arena']);
    retreating = false;
    runner.onCharacter(at(100));
    expect(walked).toEqual(['Arena', 'Road']);
  });

  /* The player asking for the lap back outranks the beat it is taking — and
     `resume` plans afresh for the stop it is pointed at, as it always has. */
  it('lets go when the player resumes a stopped loop', () => {
    const { planner: p, walked } = planner();
    const runner = new LoopRunner(p, {});
    runner.start(loop, at(100));
    runner.onWalkEnded(true, null, at(100));
    runner.noteEscaped();
    runner.stop('asked');
    expect(runner.resume(at(100), 'player')).toBeNull();
    expect(runner.progress.hold).toBeNull();
    expect(walked).toEqual(['Arena', 'Arena']);
  });
});

describe('holding while hurt', () => {
  const hurt = (hp: number): CharacterState =>
    state({ vitals: { ...structuredClone(EMPTY_CHARACTER).vitals, hp, hpMax: 100 } });

  it('stands still under the floor and resumes only once mended', () => {
    const { planner: p, walked } = planner();
    const runner = new LoopRunner(p, {});
    runner.start(loop, hurt(100));
    runner.onWalkEnded(true, null, hurt(30));
    runner.onCharacter(hurt(30));
    vi.advanceTimersByTime(10_000);
    // The dwell lapsed but the character is at 30%: nothing moves.
    expect(walked).toEqual(['Arena']);
    // Half-mended is not mended; hysteresis holds.
    runner.onCharacter(hurt(50));
    vi.advanceTimersByTime(5_000);
    expect(walked).toEqual(['Arena']);
    runner.onCharacter(hurt(75));
    expect(walked).toEqual(['Arena', 'Road']);
  });

  /*
   * Rayzor, OCI 2026-12-09: health fell under the floor mid-leg and came back
   * on the line a step landed; a second leg was planned over the one still
   * walking, and each step went twice.
   */
  /* The user, 2026-12-11: the Great Pyramid's first floor is on a timer. */
  it('holds no lap for health in a room kept moving through, and lets a held one go', () => {
    const { planner: p } = planner({ walking: () => true });
    const runner = new LoopRunner(p, {});
    const kept = (hp: number): CharacterState => {
      const state = hurt(hp);
      return { ...state, room: { ...state.room, keepMoving: true } };
    };
    runner.start(loop, hurt(100));
    runner.onCharacter(hurt(30));
    expect(runner.progress.hold).toBe('health');
    runner.onCharacter(kept(30));
    expect(runner.progress.hold).toBeNull();
  });

  it('plans no second leg over the one still walking when a hold taken mid-leg lets go', () => {
    let walking = true;
    const { planner: p, walked } = planner({ walking: () => walking });
    const runner = new LoopRunner(p, {});
    runner.start(loop, hurt(100));
    expect(walked).toEqual(['Arena']);
    runner.onCharacter(hurt(30));
    expect(runner.progress.hold).toBe('health');
    runner.onCharacter(hurt(90));
    expect(runner.progress.hold).toBeNull();
    expect(walked).toEqual(['Arena']);
    // The leg arrives, and the lap goes on from there as it always did.
    walking = false;
    runner.onWalkEnded(true, null, hurt(90));
    vi.advanceTimersByTime(2_100);
    expect(walked).toEqual(['Arena', 'Road']);
  });

  /*
   * festus, 2026-10-03 (todo 20): a heal's `*Combat Off*` left three monsters
   * in the room with no fight on the books, and the hold said it was resting.
   * Nothing rests beside a monster; an occupant nobody placed counts as one.
   */
  it('does not say it is resting with something else in the room', () => {
    const { planner: p } = planner();
    const notices: string[] = [];
    const runner = new LoopRunner(p, { notice: (m) => notices.push(m) });
    runner.start(loop, hurt(100));
    runner.onWalkEnded(true, null, hurt(30));
    const beside = hurt(30);
    runner.onCharacter({
      ...beside,
      room: {
        ...beside.room,
        occupants: [
          {
            name: 'big stitched zombie',
            kind: 'unknown',
            disposition: null,
            uncertain: true,
            costly: 'never',
            charmed: false,
            petrified: false,
            hidden: false,
            free: false
          }
        ]
      }
    });
    expect(notices.at(-1)).toBe(t('automation.loops.tooHurtBeside'));
    expect(notices).not.toContain(t('automation.loops.tooHurt'));
  });

  it('says it is resting in a room with nothing else in it (the control)', () => {
    const { planner: p } = planner();
    const { notices, kinds, notice } = noticeLog();
    const runner = new LoopRunner(p, { notice });
    runner.start(loop, hurt(100));
    runner.onWalkEnded(true, null, hurt(30));
    runner.onCharacter(hurt(30));
    expect(notices.at(-1)).toBe(t('automation.loops.tooHurt'));
    expect(kinds.at(-1)).toBe('loop-vitals-hold');
  });

  /*
   * The floors are the character's, not the client's: a caster pausing at 60%
   * and walking on at 90% is the configuration this exists for, and the pair
   * still behaves as a pair.
   */
  it('holds and resumes at the floors it was configured with', () => {
    const { planner: p, walked } = planner();
    const runner = new LoopRunner(p, {});
    runner.configure({
      ...DEFAULT_CONFIG.automation.health,
      restBelow: 0.6,
      restTo: 0.9
    });
    runner.start(loop, hurt(100));
    runner.onWalkEnded(true, null, hurt(55));
    runner.onCharacter(hurt(55));
    vi.advanceTimersByTime(10_000);
    // 55% would have marched under the old fixed 35%; this character pauses.
    expect(walked).toEqual(['Arena']);
    runner.onCharacter(hurt(75));
    vi.advanceTimersByTime(5_000);
    // 75% would have resumed at the old fixed 70%; this character waits for 90.
    expect(walked).toEqual(['Arena']);
    runner.onCharacter(hurt(90));
    expect(walked).toEqual(['Arena', 'Road']);
  });

  /*
   * Cretin, 2026-12-24: the lap held for health 52 s in the Silver River, no
   * rest taken since the room hurts, 225 to 116. The control is the test above.
   */
  it('walks on hurt out of a room that takes health, and holds in the next', () => {
    const { planner: p, walked } = planner();
    const { notice, notices } = noticeLog();
    let hurts: string | null = 'river damage';
    const runner = new LoopRunner(p, { notice, roomHurts: () => hurts });
    runner.configure({ ...DEFAULT_CONFIG.automation.health, restBelow: 0.6, restTo: 0.9 });
    runner.start(loop, hurt(100));
    runner.onWalkEnded(true, null, hurt(55));
    runner.onCharacter(hurt(55));
    vi.advanceTimersByTime(10_000);
    expect(walked).toEqual(['Arena', 'Road']);
    const said = t('automation.walk.notRestingHurts', { spell: 'river damage' });
    expect(notices.filter((line) => line === said)).toHaveLength(1);
    hurts = null;
    runner.onWalkEnded(true, null, hurt(50));
    runner.onCharacter(hurt(50));
    vi.advanceTimersByTime(10_000);
    expect(walked).toEqual(['Arena', 'Road']);
    expect(notices.at(-1)).toBe(t('automation.loops.tooHurt'));
  });

  it('waits a beat for a leg planned off the thread, and walks it when it is there', () => {
    let ready = false;
    const { planner: p, walked } = planner({
      routeTo: (stop) => (ready ? route(stop.name) : { planning: true, steps: Promise.resolve(1) })
    });
    const runner = new LoopRunner(p, {});
    expect(runner.start(loop, hurt(100))).toBeNull();
    vi.advanceTimersByTime(5_000);
    expect(walked).toEqual([]);
    expect(runner.progress.status).toBe('running');
    ready = true;
    vi.advanceTimersByTime(5_000);
    expect(walked).toEqual(['Arena']);
  });

  /*
   * `restTo: 0` means the single sit-down to `Recovery`, and it is what
   * `statedTheRestCeiling` has written into every existing file that states a
   * health block -- so for a lap it is the *common* case rather than a corner
   * of one. Read literally it is a zero-width band: resume at exactly the
   * health it paused at, and the next hit puts it straight back. So an
   * uncapped rest resumes a margin above the floor.
   */
  it('resumes a margin above the floor when no ceiling is set', () => {
    const { planner: p, walked } = planner();
    const runner = new LoopRunner(p, {});
    runner.configure({ ...DEFAULT_CONFIG.automation.health, restBelow: 0.6, restTo: 0 });
    runner.start(loop, hurt(100));
    runner.onWalkEnded(true, null, hurt(55));
    runner.onCharacter(hurt(55));
    vi.advanceTimersByTime(10_000);
    expect(walked).toEqual(['Arena']);
    /*
     * The floor itself is *not* enough. This is the regression: touching 60
     * would have resumed the march at the very figure it paused at, and the
     * next blow would have paused it again.
     */
    runner.onCharacter(hurt(60));
    vi.advanceTimersByTime(5_000);
    expect(walked).toEqual(['Arena']);
    runner.onCharacter(hurt(65));
    vi.advanceTimersByTime(5_000);
    expect(walked).toEqual(['Arena']);
    // 0.6 + the 0.1 margin.
    runner.onCharacter(hurt(70));
    expect(walked).toEqual(['Arena', 'Road']);
  });

  /* A floor high enough that the margin would overshoot must still let the lap
     go again, or a character configured to rest at 95% never walks. */
  it('never asks for more than full health', () => {
    const { planner: p, walked } = planner();
    const runner = new LoopRunner(p, {});
    runner.configure({ ...DEFAULT_CONFIG.automation.health, restBelow: 0.95, restTo: 0 });
    runner.start(loop, hurt(100));
    runner.onWalkEnded(true, null, hurt(50));
    runner.onCharacter(hurt(50));
    vi.advanceTimersByTime(10_000);
    expect(walked).toEqual(['Arena']);
    runner.onCharacter(hurt(100));
    expect(walked).toEqual(['Arena', 'Road']);
  });

  /* Todo 148: Auto-Rest off walks the lap on hurt; the test above is the positive control. */
  it('never pauses with Auto-Rest off', () => {
    const { planner: p, walked } = planner();
    const runner = new LoopRunner(p, {});
    runner.configure({ ...DEFAULT_CONFIG.automation.health, restBelow: 0.6, autoRest: false });
    runner.start(loop, hurt(100));
    runner.onWalkEnded(true, null, hurt(55));
    runner.onCharacter(hurt(55));
    vi.advanceTimersByTime(2_100);
    expect(walked).toEqual(['Arena', 'Road']);
  });

  it('never pauses when told 0', () => {
    const { planner: p, walked } = planner();
    const runner = new LoopRunner(p, {});
    runner.configure({ ...DEFAULT_CONFIG.automation.health, restBelow: 0, restTo: 0 });
    runner.start(loop, hurt(100));
    runner.onWalkEnded(true, null, hurt(5));
    runner.onCharacter(hurt(5));
    vi.advanceTimersByTime(2_100);
    expect(walked).toEqual(['Arena', 'Road']);
  });

  it('an unknown maximum holds nothing', () => {
    const { planner: p, walked } = planner();
    const runner = new LoopRunner(p, {});
    runner.start(loop, state());
    reachNext(runner);
    expect(walked).toEqual(['Arena', 'Road']);
  });
});

/*
 * `*Combat Off*` arrives before the room the last step reached, which is
 * exactly when a loop wants to plan the next leg. Measured 2026-08-30: it
 * planned from the room the character had left, sent that room's exit a second
 * time, and the refusal earned by the duplicate was booked against the step
 * behind it — two false edges and a dead loop in ninety seconds.
 */
describe('a move still on the wire', () => {
  it('waits rather than planning from the room being left', () => {
    let inFlight = true;
    const { planner: p, walked } = planner({ moveInFlight: () => inFlight });
    const runner = new LoopRunner(p, {});
    runner.start(loop, state());

    expect(walked).toEqual([]);
    expect(runner.progress.status).toBe('running');

    // The room lands, which is a state change, and the leg is planned from it.
    inFlight = false;
    runner.onCharacter(state());
    expect(walked).toEqual(['Arena']);
  });

  it('does not count the wait as a failure against the stop', () => {
    let inFlight = true;
    const { planner: p, walked } = planner({ moveInFlight: () => inFlight });
    const runner = new LoopRunner(p, {});
    runner.start(loop, state());
    // Three waits — `MAX_FAILURES` — and the loop is still running, because
    // waiting for a fact that is arriving is not a stop that could not be
    // reached.
    for (let tick = 0; tick < 3; tick += 1) runner.onCharacter(state());
    expect(runner.progress.status).toBe('running');

    inFlight = false;
    runner.onCharacter(state());
    expect(walked).toEqual(['Arena']);
  });

  /*
   * Todo 764: the move's own claim asks (`Claims`' stale probe), and the
   * backstop asking as well sent a second `rm` for one silence. The lap waits
   * the claim out, however long, and plans once it is settled.
   */
  it('leaves a move nothing answers to its own probe, and plans once it is settled', () => {
    let inFlight = true;
    const located: number[] = [];
    const { planner: p, walked } = planner({ moveInFlight: () => inFlight });
    const runner = new LoopRunner(p, { locate: () => located.push(1) });
    runner.start(loop, state());

    vi.advanceTimersByTime(30_000);
    expect(located).toHaveLength(0);
    expect(walked).toEqual([]);
    expect(runner.progress.status).toBe('running');
    // Positive control: the claim written off on a quiet wire, and the next
    // backstop plans the leg with no line to wake it.
    inFlight = false;
    vi.advanceTimersByTime(2_600);
    expect(walked).toEqual(['Arena']);
  });
});

/*
 * The character stands wherever the socket went, with whatever was in the
 * room; a router rebooting is none of the three things that end a lap. Before
 * this the leg the socket ended was booked as a failed stop and the next dial
 * reset the loop to nothing, so a character dialled back in stood in a lair
 * all night with the lap gone from the card.
 */
describe('losing the connection', () => {
  it('holds the lap, books nothing against the stop, and walks on from here when the character is back', () => {
    const { planner: p, walked } = planner();
    const notices: string[] = [];
    const runner = new LoopRunner(p, { notice: (m) => notices.push(m) });
    runner.start(loop, state());
    expect(walked).toEqual(['Arena']);

    runner.noteOffline();
    expect(runner.progress).toMatchObject({ status: 'running', hold: 'offline', stop: 1 });
    expect(runner.carried).toBe(true);
    expect(notices).toContain(t('automation.loops.heldOffline'));
    // The walker is stopped after the hold is taken: the leg the socket ended
    // is not a failed stop, so the lap is still pointed at Arena.
    runner.onWalkEnded(
      false,
      t('session.walk.stoppedConnectionClosed'),
      state({ phase: 'unknown' })
    );
    expect(runner.progress).toMatchObject({ status: 'running', stop: 1, hold: 'offline' });
    // Neither the closed socket nor the next connection's login screens are
    // the character leaving the realm.
    runner.onCharacter(state({ phase: 'unknown' }));
    expect(runner.progress.status).toBe('running');
    expect(walked).toEqual(['Arena']);

    runner.noteOnline();
    expect(runner.carried).toBe(false);
    runner.onCharacter(state());
    expect(walked).toEqual(['Arena', 'Arena']);
    expect(runner.progress).toMatchObject({ status: 'running', hold: null, stop: 1 });
    expect(notices).toContain(t('automation.loops.walkingOnAfterReconnect'));
  });

  it('a dwell the loss interrupted goes on to the next stop when the character is back', () => {
    const { planner: p, walked } = planner();
    const runner = new LoopRunner(p, {});
    runner.start(loop, state());
    runner.onWalkEnded(true, null, state());
    runner.noteOffline();
    // The dwell lapses while offline, and nothing is planned into a closed socket.
    vi.advanceTimersByTime(5_000);
    expect(walked).toEqual(['Arena']);
    runner.noteOnline();
    runner.onCharacter(state());
    // The stop was reached before the loss, so the lap goes on to Road rather
    // than walking back into the one it was standing in.
    expect(walked).toEqual(['Arena', 'Road']);
  });

  /* `noteOffline` puts the dwell's timer down, and an empty lair at night
     changes nothing for minutes — so the timer has to come back with the
     character, for whatever is left of the dwell. */
  it('gives an interrupted dwell its timer back for what is left of it', () => {
    const { planner: p, walked } = planner();
    const runner = new LoopRunner(p, {});
    runner.start(loop, state());
    runner.onWalkEnded(true, null, state());
    runner.noteOffline();
    vi.advanceTimersByTime(500);
    runner.noteOnline();
    runner.onCharacter(state());
    // 1.5s of the 2s dwell remain, and the stream says nothing more.
    expect(walked).toEqual(['Arena']);
    vi.advanceTimersByTime(1_600);
    expect(walked).toEqual(['Arena', 'Road']);
  });

  it('a stopped lap keeps its place across it, and resumes by hand from here', () => {
    const { planner: p, walked } = planner();
    const runner = new LoopRunner(p, {});
    runner.start(loop, state());
    runner.stop('asked');
    runner.noteOffline();
    expect(runner.carried).toBe(true);
    // A stopped loop is not waiting for anything, so it reports no hold.
    expect(runner.progress).toMatchObject({ status: 'stopped', hold: null });
    expect(runner.resume(state({ phase: 'unknown' }), 'player')).toBe(
      t('automation.loops.refusalNotInRealm')
    );
    runner.noteOnline();
    expect(runner.carried).toBe(false);
    expect(runner.progress.status).toBe('stopped');
    expect(runner.resume(state(), 'player')).toBeNull();
    expect(walked).toEqual(['Arena', 'Arena']);
  });

  /* Back in the realm but not yet placed: the card offers Resume, and a leg
     planned from an unknown room would spend the locate budget on a question
     the entry probe has already asked. */
  it('resumed before the character is placed, it waits to be', () => {
    const { planner: p, walked } = planner();
    const runner = new LoopRunner(p, {});
    runner.start(loop, state());
    runner.stop('asked');
    runner.noteOffline();
    expect(runner.resume(state(), 'player')).toBeNull();
    expect(runner.progress).toMatchObject({ status: 'running', hold: 'offline' });
    expect(walked).toEqual(['Arena']);
    runner.noteOnline();
    runner.onCharacter(state());
    expect(walked).toEqual(['Arena', 'Arena']);
  });

  /* `Supplies.abandon` releases the loop after the socket has gone; the loop
     must not announce walking on from a shop it never reached. */
  it('lets an errand the loss ended go, silently', () => {
    const { planner: p } = planner();
    const notices: string[] = [];
    const runner = new LoopRunner(p, { notice: (m) => notices.push(m) });
    runner.start(loop, state());
    runner.noteErrand();
    expect(runner.progress.hold).toBe('errand');
    runner.noteOffline();
    expect(runner.progress.hold).toBe('offline');
    runner.noteErrandOver();
    expect(notices).not.toContain(t('automation.loops.walkingOnAfterErrand'));
    expect(runner.progress.hold).toBe('offline');
  });

  /* Before the loss the player's route had superseded the leg and the lap sat
     dormant under it; the pick-up hands the route back to the walker first,
     and waking the lap here would plan a leg straight over it. */
  it('stays dormant under a route that has the character, and wakes when it ends', () => {
    let walking = false;
    const { planner: p, walked } = planner({ walking: () => walking });
    const runner = new LoopRunner(p, {});
    runner.start(loop, state());
    expect(walked).toEqual(['Arena']);
    runner.noteOffline();
    walking = true;
    runner.noteOnline();
    runner.onCharacter(state());
    expect(walked).toEqual(['Arena']);
    expect(runner.progress).toMatchObject({ status: 'running', hold: null });
    // The route arrives; the lap books it as before and goes on from there.
    walking = false;
    reachNext(runner);
    expect(walked).toEqual(['Arena', 'Road']);
  });

  it('does not claim to walk on while the health floor still holds it', () => {
    const { planner: p, walked } = planner();
    const notices: string[] = [];
    const runner = new LoopRunner(p, { notice: (m) => notices.push(m) });
    runner.configure({ ...DEFAULT_CONFIG.automation.health, restBelow: 0.5, restTo: 0.8 });
    runner.start(loop, state());
    const hurt = state({ vitals: { ...EMPTY_CHARACTER.vitals, hp: 20, hpMax: 100 } });
    runner.onCharacter(hurt);
    expect(runner.progress.hold).toBe('health');
    runner.noteOffline();
    runner.noteOnline();
    runner.onCharacter(hurt);
    expect(notices).not.toContain(t('automation.loops.walkingOnAfterReconnect'));
    expect(runner.progress.hold).toBe('health');
    expect(walked).toEqual(['Arena']);
    // Mended is the line that says it walks on, as it always was.
    runner.onCharacter(state({ vitals: { ...EMPTY_CHARACTER.vitals, hp: 90, hpMax: 100 } }));
    expect(notices).toContain(t('automation.loops.mended'));
    expect(walked).toEqual(['Arena', 'Arena']);
  });

  /* The beat's clock is a pre-outage timestamp, so it would let go on the
     first line back with a second, contradictory line about the retreat. */
  it('ends the beat after an escape with the socket', () => {
    const { planner: p, walked } = planner();
    const notices: string[] = [];
    const runner = new LoopRunner(p, { notice: (m) => notices.push(m) });
    runner.start(loop, state());
    runner.noteEscaped();
    expect(runner.progress.hold).toBe('retreated');
    runner.noteOffline();
    runner.noteOnline();
    runner.onCharacter(state());
    expect(notices).not.toContain(t('automation.loops.walkingOnAfterEscape'));
    expect(walked).toEqual(['Arena', 'Arena']);
  });

  it('is put down by the player, offline or not', () => {
    const { planner: p } = planner();
    const runner = new LoopRunner(p, {});
    runner.start(loop, state());
    runner.noteOffline();
    runner.stop(t('session.walk.stoppedByPlayer'));
    expect(runner.carried).toBe(false);
    expect(runner.progress.status).toBe('stopped');
  });

  it('is nothing to a loop that is not running', () => {
    const { planner: p } = planner();
    const runner = new LoopRunner(p, {});
    runner.noteOffline();
    expect(runner.carried).toBe(false);
    expect(runner.progress.status).toBe('idle');
  });

  /*
   * The party's wait lives in the process and walks on when the party is
   * back. Rayzor's lap, stopped for Yang at a reconnect, was carried stopped
   * through a restart and stood six hours after Yang had rejoined.
   */
  it('carries a lap the party stopped as running, to a relaunch and over a lost link', () => {
    const { planner: p, walked } = planner();
    const runner = new LoopRunner(p, {});
    runner.start(loop, state());
    runner.stop('Waiting for Yang to rejoin the party', 'party-wait');
    expect(runner.place).toMatchObject({ running: true, reason: null });

    const next = new LoopRunner(planner().planner, {});
    next.carry(runner.place!);
    expect(next.progress).toMatchObject({ status: 'running', hold: 'offline' });

    runner.noteOffline();
    expect(runner.progress).toMatchObject({ status: 'running', hold: 'offline' });
    runner.noteOnline();
    runner.onCharacter(state());
    expect(walked).toEqual(['Arena', 'Arena']);
  });

  it('keeps a lap stopped once the party’s wait lets go of it without walking on', () => {
    const { planner: p } = planner();
    const runner = new LoopRunner(p, {});
    runner.start(loop, state());
    runner.stop('Waiting for Yang to rejoin the party', 'party-wait');
    runner.release();
    expect(runner.place).toMatchObject({
      running: false,
      reason: 'Waiting for Yang to rejoin the party'
    });
    runner.noteOffline();
    expect(runner.progress.status).toBe('stopped');
  });

  it('gives the player’s Stop as the reason when it lands over the party’s wait', () => {
    const { planner: p } = planner();
    const runner = new LoopRunner(p, {});
    runner.start(loop, state());
    runner.stop('Waiting for Yang to rejoin the party', 'party-wait');
    runner.release('you asked it to');
    expect(runner.place).toMatchObject({ running: false, reason: 'you asked it to' });
    // Released already: a later reason is not this stop's.
    runner.release('you asked for a route');
    expect(runner.progress.reason).toBe('you asked it to');
  });

  it('gives a move by hand as the reason when it lands over the party’s wait', () => {
    const { planner: p } = planner();
    const runner = new LoopRunner(p, {});
    runner.start(loop, state());
    runner.stop('Waiting for Yang to rejoin the party', 'party-wait');
    runner.notePlayerMoved();
    expect(runner.place).toMatchObject({
      running: false,
      reason: t('automation.walk.reasonPlayerTookOver')
    });
  });

  it('keeps a lap stopped when another stop lands over the party’s', () => {
    const { planner: p } = planner();
    const runner = new LoopRunner(p, {});
    runner.start(loop, state());
    runner.stop('Waiting for Yang to rejoin the party', 'party-wait');
    runner.stop(t('session.loop.stoppedLeftRealm'));
    expect(runner.place).toMatchObject({ running: false });
  });

  it('keeps a lap stopped when a death restates the party’s stop', () => {
    const { planner: p } = planner();
    const runner = new LoopRunner(p, {});
    runner.start(loop, state());
    runner.stop('Waiting for Yang to rejoin the party', 'party-wait');
    runner.restate(t('session.loop.stoppedDied'));
    expect(runner.place).toMatchObject({ running: false, reason: t('session.loop.stoppedDied') });
  });
});

/*
 * Conditions as waits between legs — the loop's half of the gate the walker
 * holds within a leg, reading the one predicate (`afflictionHolding`). The chip
 * and the tab say which condition, because a lap standing still blind that
 * read `running` would be the card saying the opposite of what is happening.
 */
describe('waiting out a condition between legs', () => {
  it('holds the lap while blind, says which, and lets go when sight returns', () => {
    const { planner: p, walked } = planner();
    const notices: string[] = [];
    const runner = new LoopRunner(p, { notice: (m) => notices.push(m) });
    runner.configure(DEFAULT_CONFIG.automation.health, DEFAULT_CONFIG.automation.movement);
    runner.start(loop, state());
    const legs = walked.length;
    runner.onCharacter(state({ afflictions: { ...EMPTY_CHARACTER.afflictions, blind: 'yes' } }));
    expect(runner.progress).toMatchObject({ status: 'running', hold: 'blind' });
    expect(notices).toContain(t('automation.loops.afflicted'));
    vi.advanceTimersByTime(5_000);
    expect(walked.length).toBe(legs);
    runner.onCharacter(state());
    expect(runner.progress.hold).toBeNull();
    expect(notices).toContain(t('automation.loops.afflictionOver'));
  });

  /* The pools are not read while the condition lasts, so a figure kept from
     before it would be reported long after the health was back. */
  it('says the condition over the health it was already waiting for', () => {
    const { planner: p } = planner();
    const runner = new LoopRunner(p, {});
    runner.configure({ ...DEFAULT_CONFIG.automation.health, restBelow: 0.5, restTo: 0.9 });
    const low = { ...EMPTY_CHARACTER.vitals, hp: 20, hpMax: 100 };
    runner.start(loop, state());
    runner.onCharacter(state({ vitals: low }));
    expect(runner.progress).toMatchObject({ hold: 'health', need: { why: 'health', to: 0.9 } });
    const afflictions = { ...EMPTY_CHARACTER.afflictions, poisoned: 'yes' as const };
    runner.onCharacter(state({ vitals: low, afflictions }));
    expect(runner.progress).toMatchObject({ hold: 'poisoned', need: null });
  });

  /*
   * The lap's half of `tuning.walk.heldFallbackMs`, and why it needs one of
   * its own: the walker's probe is the step it re-sends, and a lap held
   * *between* legs is walking nothing to probe with. So the release here is a
   * release into the next leg — silent, because the condition has not passed
   * and the leg is how the lap finds out.
   */
  it('plans the next leg again once a hold nothing ends has stood long enough', () => {
    let clock = 1_000_000;
    const { planner: p, walked } = planner();
    const notices: string[] = [];
    const runner = new LoopRunner(p, { notice: (m) => notices.push(m) }, () => clock);
    runner.configure(DEFAULT_CONFIG.automation.health, DEFAULT_CONFIG.automation.movement);
    runner.start(loop, state());
    const legs = walked.length;
    const held = state({ afflictions: { ...EMPTY_CHARACTER.afflictions, held: 'yes' } });
    runner.onCharacter(held);
    expect(runner.progress.hold).toBe('held');
    runner.onCharacter(held);
    expect(walked.length).toBe(legs);

    clock += DEFAULT_INTERNAL.tuning.walk.heldFallbackMs;
    runner.onCharacter(held);
    expect(runner.progress.hold).toBeNull();
    expect(walked.length).toBeGreaterThan(legs);
    expect(notices).not.toContain(t('automation.loops.afflictionOver'));
  });

  /*
   * And the same bound for poison and blindness (todo 23).
   *
   * The argument never turned on which condition it was: a stated affliction
   * whose *ending* the client cannot read holds the lap for ever. Measured —
   * a poisoned character stood at full health in a cave for two and a half
   * minutes, because the poison's wear-off was being read as a spell buff
   * ending. The pattern is fixed; this is what makes the next unread ending a
   * pause rather than a deadlock.
   */
  it.each(['poisoned', 'blind', 'confused'] as const)(
    'plans the next leg again once a %s hold has stood long enough',
    (condition) => {
      let clock = 1_000_000;
      const { planner: p, walked } = planner();
      const runner = new LoopRunner(p, {}, () => clock);
      runner.configure(DEFAULT_CONFIG.automation.health, DEFAULT_CONFIG.automation.movement);
      runner.start(loop, state());
      const legs = walked.length;
      const stuck = state({
        afflictions: { ...EMPTY_CHARACTER.afflictions, [condition]: 'yes' }
      });
      runner.onCharacter(stuck);
      expect(runner.progress.hold).toBe(condition);
      runner.onCharacter(stuck);
      expect(walked.length).toBe(legs);

      clock += DEFAULT_INTERNAL.tuning.walk.heldFallbackMs;
      runner.onCharacter(stuck);
      expect(runner.progress.hold).toBeNull();
      expect(walked.length).toBeGreaterThan(legs);
    }
  );

  /* Confusion, MegaMUD's `IgnoreConfusion` (todo 809): the same wait, said the same way. */
  it('holds the lap while confused, says so, and lets go when it clears', () => {
    const { planner: p, walked } = planner();
    const notices: string[] = [];
    const runner = new LoopRunner(p, { notice: (m) => notices.push(m) });
    runner.configure(DEFAULT_CONFIG.automation.health, DEFAULT_CONFIG.automation.movement);
    runner.start(loop, state());
    const legs = walked.length;
    runner.onCharacter(state({ afflictions: { ...EMPTY_CHARACTER.afflictions, confused: 'yes' } }));
    expect(runner.progress).toMatchObject({ status: 'running', hold: 'confused' });
    expect(notices).toContain(t('automation.loops.afflicted'));
    vi.advanceTimersByTime(5_000);
    expect(walked.length).toBe(legs);
    runner.onCharacter(state({ afflictions: { ...EMPTY_CHARACTER.afflictions, confused: 'no' } }));
    expect(runner.progress.hold).toBeNull();
    expect(notices).toContain(t('automation.loops.afflictionOver'));
  });

  it('walks on confused when the movement block says so', () => {
    const { planner: p } = planner();
    const runner = new LoopRunner(p, {});
    runner.configure(DEFAULT_CONFIG.automation.health, {
      ...DEFAULT_CONFIG.automation.movement,
      walkWhileConfused: true
    });
    runner.start(loop, state());
    runner.onCharacter(state({ afflictions: { ...EMPTY_CHARACTER.afflictions, confused: 'yes' } }));
    expect(runner.progress.hold).toBeNull();
  });

  it('walks on blind when the movement block says so', () => {
    const { planner: p } = planner();
    const runner = new LoopRunner(p, {});
    runner.configure(DEFAULT_CONFIG.automation.health, {
      ...DEFAULT_CONFIG.automation.movement,
      walkWhileBlind: true
    });
    runner.start(loop, state());
    runner.onCharacter(state({ afflictions: { ...EMPTY_CHARACTER.afflictions, blind: 'yes' } }));
    expect(runner.progress.hold).toBeNull();
  });
});

/*
 * Measured live 2026-09-13 (Vaelor, 74 HP, `restBelow: 0.6`, the Sewer circuit):
 * a fight ended at 27 HP, `Recovery` asked for a rest, *You are now resting*
 * came back, and 157 ms later the lap sent the next step. Twice in one run.
 * This pins that the runner itself holds a granted rest under the floor. It
 * did: the culprit was a session whose runner was never `configure`d and so
 * held at the default 0.35 while `Recovery` rested at the profile's 0.6
 * (todo 106) — the runner is the one module built without its config.
 */
describe('a rest that landed, and the lap that stepped into it', () => {
  const hurt = (over: Partial<CharacterState> = {}): CharacterState =>
    state({
      vitals: { ...structuredClone(EMPTY_CHARACTER).vitals, hp: 27, hpMax: 74 },
      ...over
    });

  it('does not step out of a granted rest while under the floor', () => {
    let resting = false;
    const { planner: p, walked } = planner({ restInFlight: () => resting });
    const runner = new LoopRunner(p, {});
    runner.configure({ ...DEFAULT_CONFIG.automation.health, restBelow: 0.6, restTo: 0 });
    // Started mid-fight at full health: held for the fight.
    expect(runner.start(loop, state({ inCombat: true }))).toBeNull();
    expect(walked).toEqual([]);
    // The fight ends at 27/74 with the rest already asked for.
    resting = true;
    runner.onCharacter(hurt());
    expect(walked).toEqual([]);
    // `(Resting)` arrives: the ask window closes and the health is still 36%.
    resting = false;
    runner.onCharacter(hurt({ vitals: { ...hurt().vitals, resting: true } }));
    vi.advanceTimersByTime(5_000);
    expect(walked).toEqual([]);
    expect(runner.progress.hold).toBe('health');
    // Mended: the leg goes out — the positive control.
    runner.onCharacter(state({ vitals: { ...hurt().vitals, hp: 70, resting: false } }));
    expect(walked).toEqual(['Arena']);
  });
});

/* Todo 825: a lap waits for mana as it waits for health, from `restBelowMana` to `restToMana`. */
describe('holding for mana', () => {
  const vitals = (mana: number, manaMax: number | null) =>
    state({ vitals: { ...EMPTY_CHARACTER.vitals, hp: 100, hpMax: 100, mana, manaMax } });

  it('waits under the floor and walks on at the line', () => {
    const { planner: p, walked } = planner();
    const notices: string[] = [];
    const runner = new LoopRunner(p, { notice: (m) => notices.push(m) });
    runner.configure({ ...DEFAULT_CONFIG.automation.health, restBelowMana: 0.3, restToMana: 0.8 });
    runner.start(loop, state());
    expect(walked).toEqual(['Arena']);
    runner.onCharacter(vitals(20, 100));
    expect(runner.progress.hold).toBe('mana');
    // Over the floor and under the line: still waiting.
    runner.onCharacter(vitals(50, 100));
    expect(runner.progress.hold).toBe('mana');
    expect(walked).toEqual(['Arena']);
    runner.onCharacter(vitals(80, 100));
    expect(notices).toContain(t('automation.loops.manaBack'));
    expect(runner.progress.hold).toBeNull();
    expect(walked).toEqual(['Arena', 'Arena']);
  });

  /* Cretin, OCI 2026-12-19 02:33:22: a gear swap put mana under the floor mid-leg, and the leg walked on. */
  it('ends the leg under way when the hold starts, and walks it again at the line', () => {
    const stood: string[] = [];
    // As the walker does: its stop says `ended` before it returns.
    const { planner: p, walked } = planner({
      standStill: (reason) => {
        stood.push(reason);
        runner.onWalkEnded(false, reason, vitals(169, 440));
      }
    });
    const notices: string[] = [];
    const runner = new LoopRunner(p, { notice: (m) => notices.push(m) });
    runner.configure({ ...DEFAULT_CONFIG.automation.health, restBelowMana: 0.4, restToMana: 0.8 });
    runner.start(loop, vitals(169, 415));
    // The control: over the floor, the leg goes and nothing stands it still.
    expect(walked).toEqual(['Arena']);
    expect(stood).toEqual([]);
    // The swap raises the maximum; the same 169 is under the floor now.
    runner.onCharacter(vitals(169, 440));
    expect(notices).toContain(t('automation.loops.tooDrained'));
    expect(stood).toEqual([t('automation.loops.reasonDrained')]);
    // The leg ending short is a wait, not a stop given up on.
    expect(runner.progress).toMatchObject({ status: 'running', hold: 'mana' });
    expect(walked).toEqual(['Arena']);
    runner.onCharacter(vitals(360, 440));
    expect(walked).toEqual(['Arena', 'Arena']);
    expect(stood).toHaveLength(1);
  });

  it('never stands still a trip an errand took the walker for', () => {
    const { planner: p, stood } = planner();
    const runner = new LoopRunner(p, {});
    runner.configure({ ...DEFAULT_CONFIG.automation.health, restBelowMana: 0.4, restToMana: 0.8 });
    runner.start(loop, vitals(300, 400));
    runner.noteErrand();
    runner.onCharacter(vitals(100, 400));
    expect(runner.progress.hold).toBe('mana');
    expect(stood).toEqual([]);
  });

  it('lets the dwell lapse without leaving while drained', () => {
    const { planner: p, walked } = planner();
    const runner = new LoopRunner(p, {});
    runner.configure({ ...DEFAULT_CONFIG.automation.health, restBelowMana: 0.3, restToMana: 0.8 });
    runner.start(loop, vitals(100, 100));
    runner.onWalkEnded(true, null, vitals(20, 100));
    runner.onCharacter(vitals(20, 100));
    expect(runner.progress.hold).toBe('mana');
    vi.advanceTimersByTime(10_000);
    // The dwell lapsed, and the lap is still waiting for mana.
    expect(walked).toEqual(['Arena']);
    runner.onCharacter(vitals(80, 100));
    expect(walked).toEqual(['Arena', 'Road']);
  });

  it('never waits on a mana figure with no maximum', () => {
    const { planner: p } = planner();
    const runner = new LoopRunner(p, {});
    runner.configure({ ...DEFAULT_CONFIG.automation.health, restBelowMana: 0.3, restToMana: 0.8 });
    runner.start(loop, state());
    // The positive control: the same figure with its maximum holds.
    runner.onCharacter(vitals(20, 100));
    expect(runner.progress.hold).toBe('mana');
    runner.onCharacter(vitals(20, null));
    expect(runner.progress.hold).toBeNull();
  });
});

/* 2026-10-09: festus pressed Loop resting at 165/320 under `restBelow` 0.85, and the first leg went. */
describe('starting or playing hurt', () => {
  const hp = (value: number) =>
    state({ vitals: { ...EMPTY_CHARACTER.vitals, hp: value, hpMax: 100 } });

  it('rests before the first leg of a lap started under the floor', () => {
    const { planner: p, walked } = planner();
    const runner = new LoopRunner(p, {});
    runner.configure({ ...DEFAULT_CONFIG.automation.health, restBelow: 0.85, restTo: 0.85 });
    expect(runner.start(loop, hp(50))).toBeNull();
    expect(runner.progress).toMatchObject({ status: 'running', hold: 'health' });
    expect(walked).toEqual([]);
    runner.onCharacter(hp(90));
    expect(walked).toEqual(['Arena']);
  });

  it('rests before walking on when played under the floor', () => {
    const { planner: p, walked } = planner();
    const runner = new LoopRunner(p, {});
    runner.configure({ ...DEFAULT_CONFIG.automation.health, restBelow: 0.85, restTo: 0.85 });
    runner.start(loop, hp(100));
    expect(walked).toEqual(['Arena']);
    runner.stop(t('session.walk.stoppedByPlayer'));
    expect(runner.resume(hp(50), 'player')).toBeNull();
    expect(runner.progress.hold).toBe('health');
    expect(walked).toEqual(['Arena']);
    runner.onCharacter(hp(90));
    expect(walked).toEqual(['Arena', 'Arena']);
  });

  it('still wants auto-combat when started hurt in a fight', () => {
    const { planner: p, walked } = planner();
    let wanted = 0;
    const runner = new LoopRunner(p, { wantsCombat: () => (wanted += 1) });
    runner.configure({ ...DEFAULT_CONFIG.automation.health, restBelow: 0.85, restTo: 0.85 });
    runner.start(
      loop,
      state({ inCombat: true, vitals: { ...EMPTY_CHARACTER.vitals, hp: 50, hpMax: 100 } })
    );
    expect(wanted).toBe(1);
    expect(walked).toEqual([]);
  });
});

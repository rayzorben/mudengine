/*
 * Whether the fight around the lap holds it, and the notice given when it does
 * not. `LoopRunner` composes this and keeps the lap; a stay's clock, which
 * lets the lap out of a fight, is `LoopStay`'s. The reasoning is in
 * `mudengine-automation` › `parts/loops.md`, *A heal's Combat Off does not end
 * the fight a lap waits for*.
 */
import {
  fightIsRunning,
  fightSigned,
  NO_FIGHT_SIGNS,
  type CharacterState,
  type FightSigns
} from '../../shared/character';
import type { NoticeSink } from '../../shared/decisionSettings';
import { t } from '../app/i18n';
import { MOB_ENGAGED_MS } from './HangUp';

export interface LoopFightEvents {
  notice?: NoticeSink;
  /**
   * Whether auto-combat will fight what is swinging here (`AutoCombat.wouldFight`).
   * Unanswered counts as yes, so the lap waits as it always has.
   */
  willFight?(): boolean;
  /** `AutoCombat.quarry` and a monster's recent blow, for `fightSigned`. Omitted, none. */
  readonly signs?: FightSigns;
}

export class LoopFight {
  /** The state showed a fight that held the lap, and nothing since has ended it. */
  private held = false;
  /** Bounds a hold only the signs keep; null while the state shows the fight. */
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** The last state asked about, handed back when the signs run out. */
  private last: CharacterState | null = null;
  /** The lap has said it walks out of the fight running now. */
  private walkingOut = false;

  constructor(
    private readonly events: LoopFightEvents,
    private readonly now: () => number,
    /** The signs held the lap as long as they may: it decides again, on the last state asked about. */
    private readonly lapsed: (state: CharacterState) => void
  ) {}

  /**
   * Whether the lap waits for the fight around it. Only a fight auto-combat
   * will fight ends by itself; with combat switched off, or stood down, a
   * lap that waits stands in the blows for good (2026-11-26, Cretin on
   * Darkwood Forest, Main Road: five orcs swinging, combat off, the lap
   * idle). Walking out of the room is what ends it there, as for `Walker`.
   *
   * A heal prints `*Combat Off*` and the attack behind it is not answered yet,
   * so a fight that held the lap holds it on its signs for `MOB_ENGAGED_MS`
   * (2026-12-28, Soul walked out on the huge obsidian golem).
   */
  holds(state: CharacterState): boolean {
    this.last = state;
    if (this.events.willFight?.() === false) return this.over();
    if (fightIsRunning(state)) {
      this.clearTimer();
      this.held = true;
      return true;
    }
    const signs = this.events.signs ?? NO_FIGHT_SIGNS;
    if (!this.held || !fightSigned(state, signs, this.now())) return this.over();
    this.timer ??= this.arm();
    return true;
  }

  /**
   * Says once per fight that the lap walks out of it, and why: nothing fights
   * it. `passing` is asked only then: a room the lap runs through was said by
   * `LapPassing`, and auto-combat stands down there because of the run.
   */
  noteWalkingOut(state: CharacterState, passing: () => boolean): void {
    const fighting = fightIsRunning(state);
    if (fighting && !this.walkingOut) {
      if (passing()) return;
      this.events.notice?.(t('automation.loops.walkingOutOfFight'));
    }
    this.walkingOut = fighting;
  }

  /** The lap stopped, or the connection is gone: no fight is waited for. */
  forget(): void {
    this.over();
    this.last = null;
    this.walkingOut = false;
  }

  private over(): false {
    this.clearTimer();
    this.held = false;
    return false;
  }

  /**
   * An owned timer, because a character's state is republished only when it
   * changes. It ends the hold itself: asked of the clock again, a timer that
   * fired a millisecond early would hold the lap with nothing left to wake it.
   */
  private arm(): ReturnType<typeof setTimeout> {
    const timer = setTimeout(() => {
      this.over();
      if (this.last === null) return;
      this.events.notice?.(t('automation.loops.fightNotResumed'));
      this.lapsed(this.last);
    }, MOB_ENGAGED_MS);
    timer.unref?.();
    return timer;
  }

  private clearTimer(): void {
    if (this.timer === null) return;
    clearTimeout(this.timer);
    this.timer = null;
  }
}

/*
 * How a running lap passes a room by without stopping: a room the loop walks
 * straight through (`Loop.passThrough`), or one on a leg whose every monster
 * pays under the loop's line (`Loop.passBelow`, `payingUnder`). Either is the
 * session's move-only state there. Said once each time the lap goes into one.
 * `LoopRunner` composes this. The reasoning is in `mudengine-automation` ›
 * `parts/loops.md`, *A boss loop leaves its ring to arrive after the clock*.
 */
import type { CharacterState } from '../../shared/character';
import type { NoticeSink } from '../../shared/decisionSettings';
import type { Loop } from '../../shared/loops';
import { payingUnder, type FightFigures } from '../../shared/runPast';
import { roomAddress } from '../../shared/world';
import { t } from '../app/i18n';
import type { StopOptions } from './StopOptions';

/** What a room is worth fighting in, for `Loop.passBelow`. */
export interface PassingFigures {
  /** Each monster here that could be fought, with its pay and rounds (`AutoCombat.fightFigures`). */
  figures(state: CharacterState): readonly FightFigures[];
  /** The realm's round, seconds, at its speed. */
  roundSeconds(): number;
}

export type Passing =
  { kind: 'through' } | { kind: 'cheap'; monsters: readonly { name: string; perHour: number }[] };

export class LapPassing {
  /** The last state answered, since the session asks several times a line. */
  private memo: {
    state: CharacterState;
    loop: Loop;
    onLeg: boolean;
    answer: Passing | null;
  } | null = null;
  /** The room last said as passed, so each is said once a visit. */
  private said: string | null = null;

  constructor(private readonly figures?: PassingFigures) {}

  /**
   * How the lap passes the room in `state` by, or null where it stops for what
   * is there. `onLeg`: the lap is walking a leg and this is not its stop.
   */
  of(
    state: CharacterState,
    loop: Loop,
    options: Pick<StopOptions, 'passesThrough'>,
    onLeg: boolean
  ): Passing | null {
    const memo = this.memo;
    if (memo?.state === state && memo.loop === loop && memo.onLeg === onLeg) return memo.answer;
    const answer = this.decide(state, loop, options, onLeg);
    this.memo = { state, loop, onLeg, answer };
    return answer;
  }

  /** Says the lap going into a room it passes by, once a visit; `passing` is `of`'s answer. */
  say(state: CharacterState, passing: Passing | null, notice: NoticeSink | undefined): void {
    const here = roomAddress(state.room);
    const key = passing === null || here === null ? null : `${here}|${passing.kind}`;
    if (key !== null && key !== this.said && passing !== null) {
      notice?.(this.words(state.room.name ?? here ?? '', passing));
    }
    this.said = key;
  }

  /** A new run, or the lap stopped. */
  reset(): void {
    this.memo = null;
    this.said = null;
  }

  private decide(
    state: CharacterState,
    loop: Loop,
    options: Pick<StopOptions, 'passesThrough'>,
    onLeg: boolean
  ): Passing | null {
    if (options.passesThrough(roomAddress(state.room))) return { kind: 'through' };
    const line = loop.passBelow;
    if (!onLeg || line === undefined || this.figures === undefined) return null;
    const cheap = payingUnder(this.figures.figures(state), line, this.figures.roundSeconds());
    return cheap === null ? null : { kind: 'cheap', monsters: cheap };
  }

  private words(room: string, passing: Passing): string {
    switch (passing.kind) {
      case 'through':
        return t('automation.loops.passingThrough', { room });
      case 'cheap':
        return t('automation.loops.passingCheap', {
          monsters: passing.monsters
            .map(({ name, perHour }) =>
              t('automation.loops.passingCheapOne', { name, perHour: Math.round(perHour) })
            )
            .join(', ')
        });
      default: {
        const never: never = passing;
        return never;
      }
    }
  }
}

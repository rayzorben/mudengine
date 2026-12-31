/*
 * How a running lap passes a room by without stopping: any room of a leg the
 * loop runs (`Loop.runToBosses`) or the player's run to the loop, a room the loop walks straight through
 * (`Loop.passThrough`), or one on a leg whose every monster pays under the
 * loop's line (`Loop.passBelow`, `payingUnder`). Each is the session's
 * move-only state there. Said once each time the lap goes into one. A room
 * the leg leaves by a command that needs it empty is not passed
 * (`clearsRoom`), which is said once a visit too.
 * `LoopRunner` composes this. The reasoning is in `mudengine-automation` ›
 * `parts/loops.md`, *A boss loop leaves its ring to arrive after the clock*.
 */
import type { CharacterState } from '../../shared/character';
import type { NoticeSink } from '../../shared/decisionSettings';
import type { Loop } from '../../shared/loops';
import { payingUnder, type FightFigures, type PaidUnder } from '../../shared/runPast';
import { roomAddress } from '../../shared/world';
import { t } from '../app/i18n';
import type { StopOptions } from './StopOptions';

/** What a room is worth fighting in, for `Loop.passBelow`. */
export interface PassingFigures {
  /** Each monster here that could be fought, with its pay and rounds (`AutoCombat.fightFigures`). */
  figures(state: CharacterState): readonly FightFigures[];
  /** The realm's round, seconds, at its speed. */
  roundSeconds(): number;
  /**
   * Whether the leg's next step leaves the room in `state` by a command the
   * realm runs only with no monster in it (`wantsEmptyRoom`): the monsters
   * are fought, whatever they pay, or the lap stands there for ever. Soul
   * walked past two dark assassins in the Dark Chamber and stood in front of
   * the throne room's portal from 19:45 to 02:28 (2026-12-20).
   */
  clearsRoom?(state: CharacterState): boolean;
}

export type Passing =
  | { kind: 'run'; stop: string }
  | { kind: 'run-in'; loop: string }
  | { kind: 'through' }
  | { kind: 'cheap'; monsters: readonly PaidUnder[] };

/**
 * Where the lap stands against its leg: off one, or on one, where `runs` names
 * the stop the loop runs the leg to, null where it is walked, and `runsIn` is
 * the player's run to the loop, not reached yet.
 */
export type LegPlace = { onLeg: false } | { onLeg: true; runs: string | null; runsIn: boolean };

export class LapPassing {
  /** The last state answered, since the session asks several times a line. */
  private memo: {
    state: CharacterState;
    loop: Loop;
    leg: LegPlace;
    answer: Passing | null;
    /** Whether the answer is null because the way on needs the room empty. */
    clears: boolean;
  } | null = null;
  /** The room last said as passed, so each is said once a visit. */
  private said: string | null = null;

  constructor(private readonly figures?: PassingFigures) {}

  /**
   * How the lap passes the room in `state` by, or null where it stops for what
   * is there. `leg`: whether the lap is walking a leg and this is not its stop.
   */
  of(
    state: CharacterState,
    loop: Loop,
    options: Pick<StopOptions, 'passesThrough'>,
    leg: LegPlace
  ): Passing | null {
    const memo = this.memo;
    if (memo?.state === state && memo.loop === loop && sameLeg(memo.leg, leg)) return memo.answer;
    const clears = leg.onLeg && this.figures?.clearsRoom?.(state) === true;
    const answer = clears ? null : this.decide(state, loop, options, leg);
    this.memo = { state, loop, leg, answer, clears };
    return answer;
  }

  /** Says the lap going into a room it passes by, once a visit; `passing` is `of`'s answer. */
  say(state: CharacterState, passing: Passing | null, notice: NoticeSink | undefined): void {
    const here = roomAddress(state.room);
    // A run is said once each leg, a room lost on the way included.
    const clears = passing === null && this.memo?.state === state && this.memo.clears;
    const key =
      passing?.kind === 'run'
        ? `run|${passing.stop}`
        : passing?.kind === 'run-in'
          ? passing.kind
          : here === null || (passing === null && !clears)
            ? null
            : `${here}|${passing?.kind ?? 'clears'}`;
    if (key !== null && key !== this.said) {
      const room = state.room.name ?? here ?? '';
      notice?.(
        passing === null
          ? t('automation.loops.clearingForWayOn', { room })
          : this.words(room, passing)
      );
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
    leg: LegPlace
  ): Passing | null {
    if (leg.onLeg && leg.runsIn) return { kind: 'run-in', loop: loop.name };
    if (leg.onLeg && leg.runs !== null) return { kind: 'run', stop: leg.runs };
    if (options.passesThrough(roomAddress(state.room))) return { kind: 'through' };
    const line = loop.passBelow;
    if (!leg.onLeg || line === undefined || this.figures === undefined) return null;
    const cheap = payingUnder(this.figures.figures(state), line, this.figures.roundSeconds());
    return cheap === null ? null : { kind: 'cheap', monsters: cheap };
  }

  private words(room: string, passing: Passing): string {
    switch (passing.kind) {
      case 'run':
        return t('automation.loops.runningLeg', { stop: passing.stop });
      case 'run-in':
        return t('automation.loops.runningIn', { loopName: passing.loop });
      case 'through':
        return t('automation.loops.passingThrough', { room });
      case 'cheap':
        return t('automation.loops.passingCheap', {
          monsters: passing.monsters
            .map(({ name, perHour, atMost }) => {
              const figures = { name, perHour: Math.round(perHour) };
              return atMost
                ? t('automation.loops.passingCheapAtMost', figures)
                : t('automation.loops.passingCheapOne', figures);
            })
            .join(', ')
        });
      default: {
        const never: never = passing;
        return never;
      }
    }
  }
}

function sameLeg(a: LegPlace, b: LegPlace): boolean {
  if (!a.onLeg || !b.onLeg) return a.onLeg === b.onLeg;
  return a.runs === b.runs && a.runsIn === b.runsIn;
}

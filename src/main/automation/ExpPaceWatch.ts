/**
 * The character's exp against its usual pace, read once a minute (`expPace`),
 * because a character standing in a room earning nothing sends nothing that
 * would read it otherwise. Judged only once nobody has been at the keyboard,
 * with a loop meant to be earning, for the whole window: a character played by
 * hand, parked with no loop, or taken off its loop by a person is not behind,
 * and neither is one whose loop just started again (Soul, 2026-12-25). The
 * trace carries it to the tab's exp/hr pill and the `exp-slow` alert; the
 * activity log records each change (`SessionDebug`).
 */
import { tuning } from '../app/tuning';
import { takenOffTheLap } from './personStop';
import {
  expPace,
  paceBehind,
  paceShortfall,
  UNKNOWN_PACE,
  type ExpPace
} from '../../shared/expPace';
import type { CharacterState } from '../../shared/character';
import type { LoopProgress } from '../../shared/loops';
import type { SessionModule } from './Module';

/**
 * What the tab draws of a pace: its kind, and the shortfall to the thousand while
 * the red pill shows it. Republished only when this moves, so a judged
 * character is not a whole automation snapshot a minute.
 */
function shown(pace: ExpPace): string {
  return paceBehind(pace) ? `${pace.kind}:${Math.round(paceShortfall(pace) / 1000)}` : pace.kind;
}

export class ExpPaceWatch implements SessionModule {
  private pace: ExpPace = UNKNOWN_PACE;
  /** When judging was last wanted without a break, or null while it is not. */
  private watchedSince: number | null = null;
  private readonly timer: ReturnType<typeof setInterval>;

  constructor(
    private readonly tracker: { readonly current: Pick<CharacterState, 'tally'> },
    /** Nobody has pressed a key for `automation.afk.afterMinutes` (`Attendance`). */
    private readonly attendance: { readonly away: boolean },
    /** A loop running, or stopped by anything but a person, is meant to be earning. */
    private readonly loops: { readonly progress: Pick<LoopProgress, 'status' | 'reason'> },
    private readonly changed: () => void,
    private readonly now: () => number = () => Date.now()
  ) {
    this.timer = setInterval(() => this.read(), tuning().pace.stepMs);
    this.timer.unref?.();
  }

  get current(): ExpPace {
    return this.pace;
  }

  private get wanted(): boolean {
    const { status, reason } = this.loops.progress;
    return (
      this.attendance.away && status !== 'idle' && !(status === 'stopped' && takenOffTheLap(reason))
    );
  }

  /** Reads the pace again, and says so when it is a judgement or stopped being one. */
  read(): void {
    const was = this.pace;
    const now = this.now();
    this.watchedSince = this.wanted ? (this.watchedSince ?? now) : null;
    const { windowMs, dayHours, usualHours, slowShare, quietMs, historyBins } = tuning().pace;
    const tune = { windowMs, dayHours, usualHours, slowShare, quietMs, historyBins };
    this.pace = expPace(this.tracker.current.tally, now, this.watchedSince, tune, was);
    if (shown(this.pace) !== shown(was)) this.changed();
  }

  reset(): void {
    const was = this.pace;
    this.watchedSince = null;
    this.pace = UNKNOWN_PACE;
    if (was.kind !== 'unknown') this.changed();
  }

  dispose(): void {
    clearInterval(this.timer);
  }
}

/**
 * The character's exp against its usual pace, read once a minute (`expPace`),
 * because a character standing in a room earning nothing sends nothing that
 * would read it otherwise. Judged only while nobody is at the keyboard and a
 * loop is set up: a character played by hand, or parked with no loop, is not
 * behind. The trace carries it to the tab's exp/hr pill and the `exp-slow`
 * alert; the activity log records each change (`SessionDebug`).
 */
import { tuning } from '../app/tuning';
import { expPace, paceBehind, UNKNOWN_PACE, type ExpPace } from '../../shared/expPace';
import type { CharacterState } from '../../shared/character';
import type { LoopProgress } from '../../shared/loops';
import type { SessionModule } from './Module';

/**
 * What the tab draws of a pace: its kind, and the rate to the thousand while
 * the red pill shows it. Republished only when this moves, so a judged
 * character is not a whole automation snapshot a minute.
 */
function shown(pace: ExpPace): string {
  return paceBehind(pace) ? `${pace.kind}:${Math.round(pace.rate / 1000)}` : pace.kind;
}

export class ExpPaceWatch implements SessionModule {
  private pace: ExpPace = UNKNOWN_PACE;
  private readonly timer: ReturnType<typeof setInterval>;

  constructor(
    private readonly tracker: { readonly current: Pick<CharacterState, 'tally'> },
    /** Nobody has pressed a key for `automation.afk.afterMinutes` (`Attendance`). */
    private readonly attendance: { readonly away: boolean },
    /** A loop running or stopped means the character is meant to be earning. */
    private readonly loops: { readonly progress: Pick<LoopProgress, 'status'> },
    private readonly changed: () => void,
    private readonly now: () => number = () => Date.now()
  ) {
    this.timer = setInterval(() => this.read(), tuning().pace.stepMs);
    this.timer.unref?.();
  }

  get current(): ExpPace {
    return this.pace;
  }

  /** Reads the pace again, and says so when it is a judgement or stopped being one. */
  read(): void {
    const was = this.pace;
    const watched = this.attendance.away && this.loops.progress.status !== 'idle';
    const { windowMs, dayHours, slowShare, quietMs, historyBins } = tuning().pace;
    const tune = { windowMs, dayHours, slowShare, quietMs, historyBins };
    this.pace = expPace(this.tracker.current.tally, this.now(), watched, tune, was);
    if (shown(this.pace) !== shown(was)) this.changed();
  }

  reset(): void {
    const was = this.pace;
    this.pace = UNKNOWN_PACE;
    if (was.kind !== 'unknown') this.changed();
  }

  dispose(): void {
    clearInterval(this.timer);
  }
}

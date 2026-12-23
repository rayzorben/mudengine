/**
 * The walk as the window is told it: the walker's progress with the one fact
 * the walker cannot know: whether the client owes a pick-up of what it
 * stopped (`WalkProgress.pickUpOwed`, `Travel.picksUp`), whether a step
 * back left a route behind (`routeBehind`), and the host's estimate of the
 * time left (`estimate`, `ArrivalReads`). The first two move
 * without the walk moving (a party wait taking hold after the lap's stop is
 * published), so it is read again once the stop's own handling is done, in a
 * microtask, and after every line. See `mudengine-automation` ›
 * `parts/loops.md` › *The transport stays on Stop while the client owes a
 * pick-up*.
 */
import type { ArrivalEstimate } from '../../shared/arrival';
import type { WalkerProgress, WalkOwed, WalkProgress } from '../../shared/walk';
import type { SessionSink } from './SessionSink';

export class WalkPush {
  private told: WalkOwed = { pickUpOwed: false, routeBehind: false, partyShort: null };
  private settling = false;
  private estimate: (walk: WalkerProgress & WalkOwed) => ArrivalEstimate | null = () => null;

  constructor(
    private readonly walker: () => WalkerProgress,
    private readonly owed: () => WalkOwed,
    private readonly sink: Pick<SessionSink, 'walk'>
  ) {}

  /**
   * Not a plain read: the estimate is made from the walk here, which may end
   * its state or ask the worker. Read twice for one walk it answers the same.
   */
  get progress(): WalkProgress {
    const walk = { ...this.walker(), ...this.owed() };
    return { ...walk, estimate: this.estimate(walk) };
  }

  /**
   * Where the walk's estimate is made from the walk being pushed
   * (`ArrivalReads.estimateFor`), so a push carries the estimate for its own
   * step; one, set at composition, a second replaces it.
   */
  estimateFrom(estimate: (walk: WalkerProgress & WalkOwed) => ArrivalEstimate | null): void {
    this.estimate = estimate;
  }

  /** The estimate moved without the walk moving: pushed now. */
  estimated(): void {
    this.push();
  }

  /** The walk moved: pushed now, and read again once whatever moved it has finished. */
  walked(): void {
    this.push();
    this.settleSoon();
  }

  /** Something that may change the owed fact ran (the lap published): read again after it. */
  settleSoon(): void {
    if (this.settling) return;
    this.settling = true;
    queueMicrotask(() => {
      this.settling = false;
      this.settle();
    });
  }

  /** Pushed again only when what the session owes changed since the last push. */
  settle(): void {
    const owed = this.owed();
    if (
      owed.pickUpOwed !== this.told.pickUpOwed ||
      owed.routeBehind !== this.told.routeBehind ||
      owed.partyShort !== this.told.partyShort
    ) {
      this.push();
    }
  }

  private push(): void {
    const progress = this.progress;
    const { pickUpOwed, routeBehind, partyShort } = progress;
    this.told = { pickUpOwed, routeBehind, partyShort };
    this.sink.walk?.(progress);
  }
}

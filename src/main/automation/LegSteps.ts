/**
 * How many steps each leg of the running loop takes, as walked.
 *
 * The Loop card prices a leg in rounds from its steps (`shared/loadCost.ts`),
 * and the lap's legs are planned one at a time as they are walked, so nothing
 * holds the counts ahead of time. Counted off `Room.arrival` between one stop
 * being left and the next, and kept as the least seen: a rest next door or a
 * run adds steps to one lap and not to the leg.
 */
export class LegSteps {
  /** The least steps seen for each leg, keyed by the stops it joins. */
  private readonly least = new Map<string, number>();
  /** The stop last left and the arrival it was left on. */
  private from: { stop: number; arrival: number } | null = null;
  /** `Room.arrival` as this run last read it; null until it has, so nothing is counted from an old one. */
  private arrival: number | null = null;

  /** A new loop, or a place in it nothing was counted to. */
  reset(): void {
    this.least.clear();
    this.stopped();
  }

  /** The run's statline: where the character is now. */
  seen(arrival: number): void {
    this.arrival = arrival;
  }

  /** The loop is leaving `stop` for the next. */
  leaving(stop: number): void {
    const from = this.from;
    const arrival = this.arrival;
    this.from = arrival === null ? null : { stop, arrival };
    if (from === null || arrival === null || from.stop === stop) return;
    const steps = arrival - from.arrival;
    if (steps < 1) return;
    const leg = `${from.stop}>${stop}`;
    this.least.set(leg, Math.min(steps, this.least.get(leg) ?? steps));
  }

  /** The stop being walked to was given up on: the next count starts from a stop stood on. */
  lost(): void {
    this.from = null;
  }

  /** The run stopped: the character may walk anywhere before it is played again. */
  stopped(): void {
    this.from = null;
    this.arrival = null;
  }

  /** The legs counted so far, in no order. */
  get steps(): number[] {
    return [...this.least.values()];
  }
}

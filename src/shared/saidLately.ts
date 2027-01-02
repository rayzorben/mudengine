/** Which messages were said lately, by their shape, so one said again comes back closed (`Pill.opens`). */
export class SaidLately {
  private readonly saidAt = new Map<string, number>();

  /** @param lastsMs How long a message counts as said lately (`tuning.pills.repeatMs`). */
  constructor(private readonly lastsMs: () => number) {}

  /** Notes `shape` as said at `at`; whether it was also said within the time before. */
  again(shape: string, at: number): boolean {
    for (const [each, said] of this.saidAt)
      if (at - said >= this.lastsMs()) this.saidAt.delete(each);
    const again = this.saidAt.has(shape);
    this.saidAt.set(shape, at);
    return again;
  }
}

/**
 * The last plan of the gear sets, and which of its commands still wait in the
 * queue. A `wear` a later plan leaves out is dropped at its send: Cretin's hat
 * went out over the fish-helm a line after the sets were told to leave it on
 * (OCI, 2026-12-25). See `mudengine-automation` › `parts/gear.md`.
 */
export class PlannedGear {
  private plan: readonly string[] = [];
  /** Each command still waiting in the queue, and when it expires there. */
  private readonly waiting = new Map<string, number>();

  /** Takes the new plan. Answers the commands still waiting that it leaves out. */
  replan(plan: readonly string[], now: number): string[] {
    this.plan = plan;
    const dropped: string[] = [];
    for (const [command, expiresAt] of [...this.waiting]) {
      if (plan.includes(command)) continue;
      this.waiting.delete(command);
      if (now < expiresAt) dropped.push(command);
    }
    return dropped;
  }

  wants(command: string): boolean {
    return this.plan.includes(command);
  }

  queued(command: string, expiresAt: number): void {
    this.waiting.set(command, expiresAt);
  }

  /** Asked for again while it waits: the queue gave it the later expiry (`joined`). */
  extended(command: string, expiresAt: number): void {
    if (this.waiting.has(command)) this.waiting.set(command, expiresAt);
  }

  sent(command: string): void {
    this.waiting.delete(command);
  }

  clear(): void {
    this.plan = [];
    this.waiting.clear();
  }
}

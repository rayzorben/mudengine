/**
 * The art server's limits as this install met them: a 429 at one of its
 * drawings holds every new ask there, for every character, until the time the
 * server named or `tuning.art.limitedMs`. Brackle walked a loop with the
 * hour's new room pictures spent (2026-12-09), and each new room asked the
 * server again, said the refusal again and sent another `l`.
 */
export interface ArtHold {
  until: number;
  /** The server's own words for the limit. */
  reason: string;
}

export class ArtHolds<K extends string> {
  private readonly held = new Map<K, ArtHold>();

  constructor(private readonly now: () => number) {}

  /** The hold on this kind of drawing, or null once it has run out. */
  of(kind: K): ArtHold | null {
    const hold = this.held.get(kind);
    if (hold === undefined) return null;
    if (hold.until > this.now()) return hold;
    this.held.delete(kind);
    return null;
  }

  hold(kind: K, hold: ArtHold): void {
    this.held.set(kind, hold);
  }
}

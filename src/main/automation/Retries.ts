/**
 * Failed attempts at one thing, and how many more it is given.
 *
 * An action can be done right and still not get what it was for: the
 * floating key killed and its golden lion key gone before it is picked up
 * (the user, 2026-12-12). The attempt failed, the action is tried again, and
 * after `most` failures it is given up. The caller says what the attempt was,
 * what counts as its failure and what trying again means; this keeps the count.
 */
export class Retries {
  private count = 0;

  /** `most` is how many failed attempts are tried again; the one after it gives up. */
  constructor(readonly most: number) {}

  /** How many attempts have failed so far. */
  get failed(): number {
    return this.count;
  }

  /** One more attempt failed: `again` while it is tried again, `spent` once it is not. */
  fail(): 'again' | 'spent' {
    this.count += 1;
    return this.count <= this.most ? 'again' : 'spent';
  }
}

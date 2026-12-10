/**
 * The client's own update as one character's party sees it (Ray,
 * 2026-12-09). With Always Update on, a character following a leader holds a
 * downloaded build until that leader sends `@update`; meanwhile it tells the
 * leader `@update-available`. The port sits here, below the remotes that use
 * it and the updater that answers it. `mudengine-automation` › parts/remotes.md.
 */

/** Why `@update` did not start the waiting build. */
export type PartyUpdateRefusal =
  | { why: 'not-updating' }
  | { why: 'always-off' }
  | { why: 'nothing-waiting' }
  /** Other characters on this client follow these leaders, whose word they wait for. */
  | { why: 'other-leaders'; leaders: readonly string[] };

export interface PartyUpdate {
  /** The leader this character follows now, or null: a follower holds the build. */
  following(leader: string | null): void;
  /** The build held for a leader's `@update`, its version and short commit, or null. */
  waiting(): string | null;
  /** The leader `from` said `@update`: restart on the held build, or why not. */
  updateNow(from: string): PartyUpdateRefusal | null;
}

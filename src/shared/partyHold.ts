/**
 * Whom a leader's stopped party waits for, and why, as the Party card draws
 * it (Ray, 2026-12-25). `PartyWait` in main owns the wait and publishes this
 * on every change. See `mudengine-automation` › parts/remotes.md.
 */
import type { PartyMember } from './character';
import type { SaidWaitReason } from './remotes';

/**
 * Why the party waits for a member: it said `@wait`, its health is under
 * `party.waitBelow` (`hurt`), it is under this character's own rest floors
 * (`low`, `manageParty`), it was invited back and has not joined
 * (`invited`), or it hung up and no party list has printed it back (`away`).
 * Kept apart so a member's `@ok` does not end a wait its health or its
 * joining still asks for.
 */
export type PaceReason = 'asked' | 'hurt' | 'low' | 'invited' | 'away';

/** One reason the party waits for one member. */
export interface PartyWaiting {
  readonly who: string;
  readonly why: PaceReason;
  /** What their `@wait` said in its bracket, or null when no word of theirs is known. */
  readonly said: SaidWaitReason | null;
  /** Away, whether their hangup was read here; otherwise they were left behind, or it is not known. */
  readonly hungUp: boolean;
  /** When this wait began. */
  readonly at: number;
  /** The share of each pool that ends it, for a wait on a bar. */
  readonly until: { readonly hp: number | null; readonly mana: number | null };
}

/** A member the player just took out of the party, while that can still be taken back (`PartyRemoval`). */
export interface PartyRemoved {
  readonly who: string;
  /** Taken out of the party, or only no longer waited for: a hangup had taken them out already. */
  readonly how: 'uninvited' | 'forgotten';
  /** Where they stood on the party list, so the row stays where it was. */
  readonly rank: PartyMember['rank'];
  readonly invited: boolean;
  readonly index: number;
}

export interface PartyHold {
  /** When the party stopped, or null while it is not stopped for anybody. */
  readonly stoppedAt: number | null;
  /** The clock that gives the wait up (`party.waitMinutes`), while one runs. */
  readonly limit: { readonly at: number; readonly ms: number } | null;
  /** Empty while the party is not stopped. */
  readonly waiting: readonly PartyWaiting[];
  /** Members a hangup or a step took out who are still invited back, stopped for or not. */
  readonly away: readonly string[];
  readonly removed: readonly PartyRemoved[];
}

export const NO_PARTY_HOLD: PartyHold = {
  stoppedAt: null,
  limit: null,
  waiting: [],
  away: [],
  removed: []
};

/** The reason shown for a member waited on for several: the one that takes longest to mend first. */
const SHOWN_FIRST: readonly PaceReason[] = ['away', 'asked', 'hurt', 'low', 'invited'];

/** The one wait drawn for each member, by lower-cased name. */
export function waitByMember(hold: PartyHold): ReadonlyMap<string, PartyWaiting> {
  const shown = new Map<string, PartyWaiting>();
  for (const why of SHOWN_FIRST) {
    for (const wait of hold.waiting) {
      const key = wait.who.toLowerCase();
      if (wait.why === why && !shown.has(key)) shown.set(key, wait);
    }
  }
  return shown;
}

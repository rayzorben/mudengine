/**
 * Whether monsters that were after the character in the room it left are
 * about to be printed walking in behind it, so `sn` and `hide` now are
 * refused (the user, 2026-12-19: "dont try to sneak when mobs follow"). The
 * server prints a follower after the room block (`Exits.cs:165`): Cretin's
 * run sent `sn` 2 ms after the room and got `You may not sneak right now!`.
 * For `walk.followSettleMs` after arriving from a room where a fight ran or a
 * monster still there had swung lately, the room is taken to be about to hold
 * them; after that the listing is the room. See `mudengine-automation` ›
 * `parts/walking.md` › *No sneak while monsters follow*.
 */
import { fightIsRunning, type CharacterState } from '../../shared/character';
import type { NoticeSink } from '../../shared/decisionSettings';
import { t } from '../app/i18n';
import { tuning } from '../app/tuning';

interface Visit {
  arrival: number;
  /** When this arrival was first seen. */
  at: number;
  /** Whether a fight ran here or a monster here had swung lately, at the last state seen. */
  after: boolean;
  /** Whether the room before this one ended that way. */
  followed: boolean;
}

export class MonstersFollowing {
  private visit: Visit | null = null;
  /** The arrival the skip was recorded for, so it is recorded once a room. */
  private saidFor: number | null = null;

  constructor(
    /** A monster still in `state`'s room hit or swung at this character lately (`FightSigns.monsterSwung`). */
    private readonly swung: (state: CharacterState, now: number) => boolean,
    private readonly notice?: NoticeSink
  ) {}

  /** A new connection: no room behind. */
  reset(): void {
    this.visit = null;
    this.saidFor = null;
  }

  /** Every state, so the room being left is read as it stood when the character left it. */
  note(state: CharacterState, now: number): void {
    const arrival = state.room.arrival;
    const before = this.visit;
    const after = fightIsRunning(state) || this.swung(state, now);
    this.visit =
      before?.arrival === arrival
        ? { ...before, after }
        : { arrival, at: now, after, followed: before?.after === true };
  }

  /** Whether an `sn` now would be refused for the monsters following in; recorded once a room. */
  expected(state: CharacterState, now: number): boolean {
    this.note(state, now);
    const visit = this.visit;
    if (visit === null || !visit.followed) return false;
    // Ends as the walk's settle does, so a step after it reads the listing.
    if (now - visit.at >= tuning().walk.followSettleMs) return false;
    if (this.saidFor !== visit.arrival) {
      this.saidFor = visit.arrival;
      this.notice?.(t('automation.stealth.monstersFollowing'), 'sneak-followed');
    }
    return true;
  }
}

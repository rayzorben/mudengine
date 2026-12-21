/**
 * The fight's look at the room, and the wait for its answer after deaths the
 * room could not name (`mob-dies` with `mobs`). While that answer is owed,
 * the list may hold monsters that are dead, so neither the round's command
 * nor a fresh fight goes on it. Cretin's `spir` went out on `*Combat Off*`
 * into a room the bare Enter then showed empty (OCI, 2026-12-16 04:52:30).
 * The wait ends on a room display's exits line, on the look being dropped or
 * refused, or at the round command's expiry. A kill's `*Combat Off*` makes a
 * look due that nothing waits for (`lookDue`). `AutoCombat` sends the look.
 * `mudengine-automation` › parts/combat.md.
 */
import { tuning } from '../app/tuning';
import type { Block } from '../../shared/blocks';
import type { RoomOccupant } from '../../shared/character';

export class DeathLook {
  /** The listing the last look went out over, by identity: its answer replaces it. */
  private lookedAt: readonly RoomOccupant[] | null = null;
  /** When the wait for the answer to a look after unnamed deaths lapses; 0 for none. */
  private owedUntil = 0;
  /** The look is on the wire, so the next room display is its answer. */
  private onTheWire = false;
  /** Something died in this character's fight since its last `*Combat Off*`. */
  private killed = false;
  /** That fight's Off has come, and the look after it waits for the next decision. */
  private due = false;

  /** Whether a look after unnamed deaths is wanted over `occupants`: one a listing. */
  wanted(occupants: readonly RoomOccupant[]): boolean {
    return occupants !== this.lookedAt;
  }

  /** A death or an experience line in this character's fight. */
  killHeard(): void {
    this.killed = true;
  }

  /** The fight's `*Combat Off*`: a kill before it makes a look due. */
  killEnded(): void {
    this.due = this.due || this.killed;
    this.killed = false;
  }

  /** Whether a look is due after a kill's Off. Once per Off. */
  lookDue(): boolean {
    const due = this.due;
    this.due = false;
    return due;
  }

  /** A look after unnamed deaths is on its way; until its answer the list is in doubt. */
  asked(): void {
    this.owedUntil = Date.now() + tuning().combat.roundCommandExpiryMs;
    this.onTheWire = false;
  }

  /** A look went out over `occupants`, for deaths or on the round count. */
  sent(occupants: readonly RoomOccupant[] | null): void {
    this.lookedAt = occupants;
    this.onTheWire = true;
  }

  /** The look will not go: dropped at its send or refused by the queue. */
  dropped(): void {
    this.owedUntil = 0;
  }

  /** A room display closes on its exits line, which answers the look once it has gone. True where it answered one owed. */
  heard(block: Block): boolean {
    if (block.type !== 'room-exits' || !this.onTheWire || !this.owed) return false;
    this.owedUntil = 0;
    return true;
  }

  /** Whether the room's answer is still owed. */
  get owed(): boolean {
    return Date.now() < this.owedUntil;
  }

  /** A new connection. */
  reset(): void {
    this.lookedAt = null;
    this.owedUntil = 0;
    this.onTheWire = false;
    this.killed = false;
    this.due = false;
  }
}

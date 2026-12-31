/**
 * The rooms a character has entered, with when, for the trail behind it on
 * the Map card (`shared/walked.ts`). Kept in main so a reload, another window
 * or a tab switch does not lose it, for as long as the card's field can ask
 * for; it does not outlive the client. Told every state the session
 * publishes and counts an arrival once, however often the room is printed.
 */
import type { CharacterState } from '../../shared/character';
import { WALKED_MINUTES, type WalkedStep } from '../../shared/walked';
import { roomAddress, type RoomId } from '../../shared/world';

const KEPT_MS = WALKED_MINUTES.max * 60_000;

export class WalkedRooms {
  private readonly steps: WalkedStep[] = [];
  private last: { room: RoomId; name: string | null; arrival: number } | null = null;
  /** From the clock, so a restarted client counts on past what a window still holds. */
  private next = Date.now();

  seen({ room }: Pick<CharacterState, 'room'>, now: number): void {
    const at = roomAddress(room);
    // An unknown room says nothing; the next one known is told against the last.
    if (at === null) return;
    const last = this.last;
    this.last = { room: at, name: room.name, arrival: room.arrival };
    if (last?.room === at) return;
    const moves = last === null ? null : room.arrival - last.arrival;
    const newest = this.steps.at(-1);
    if (moves === 0 && last?.name === room.name && newest !== undefined) {
      // The same room placed again: the one first taken for it was wrong. A character
      // carried off (a drag, a flight) is no counted arrival either, and its room's name differs.
      this.steps[this.steps.length - 1] = { ...newest, room: at };
      return;
    }
    // Only one move on is the corridor between the two known; past an unknown room it is not.
    const from = moves === 0 || moves === 1 ? (last?.room ?? null) : null;
    this.steps.push({ n: this.next, at: now, room: at, from });
    this.next += 1;
    const gone = this.steps.findIndex((step) => now - step.at <= KEPT_MS);
    if (gone > 0) this.steps.splice(0, gone);
  }

  /** The steps from the one numbered `from` on, which is the newest a window holds and may since be corrected. */
  since(from: number): WalkedStep[] {
    let index = this.steps.length;
    while (index > 0 && this.steps[index - 1]!.n >= from) index -= 1;
    return this.steps.slice(index);
  }
}

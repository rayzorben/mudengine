/**
 * Where a character has been, for the trail the Map card draws behind it
 * (Ray, 2026-12-31): the rooms it entered (`WalkedRooms`, main) and how
 * bright each is. Out of a loop a room dims by how long ago it was left, gone
 * at the card's minutes. In a loop it dims by steps, gone one lap back: a lap
 * is minutes long, so by the clock the whole loop stayed lit.
 * `mudengine-ui` › `parts/map.md` › *The trail behind the character*.
 */
import { pairKey } from './map';
import type { RoomId } from './world';

/** One room entered. */
export interface WalkedStep {
  /** Its place in the order walked, growing over a restart too. */
  n: number;
  /** When, epoch ms on main's clock. */
  at: number;
  room: RoomId;
  /** The room it was entered from; null where that was not known. */
  from: RoomId | null;
}

/** What `Invoke.walkedRooms` answers. */
export interface WalkedRoomsAnswer {
  steps: WalkedStep[];
  /** Main's clock at the answer: a window on another machine keeps its own. */
  now: number;
  /** Steps in a lap of the loop being walked; null with none, or while it is still planned. */
  lap: number | null;
}

/** How long a room stays on the trail unless the card says otherwise, and the bounds of the field. */
export const DEFAULT_WALKED_MINUTES = 30;
export const WALKED_MINUTES = { min: 1, max: 240 } as const;

/** Minutes out of `localStorage` or a field: whole and inside the bounds, or null. */
export function asWalkedMinutes(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  return Math.min(WALKED_MINUTES.max, Math.max(WALKED_MINUTES.min, Math.round(value)));
}

/** How bright each room and corridor (`pairKey`) is, over 0 to 1; one that is gone is left out. */
export interface WalkedLight {
  rooms: ReadonlyMap<RoomId, number>;
  ways: ReadonlyMap<string, number>;
}

/** What the trail dims by: the steps of a lap, or the clock. */
export type WalkedFade = { lap: number } | { now: number; windowMs: number };

/**
 * The trail's light. The room stood in is 1. In a lap of 5 steps the last 5
 * rooms are 1, 3/4, 1/2, 1/4 and gone. A room or corridor passed twice has
 * the light of the last time.
 */
export function walkedLight(steps: readonly WalkedStep[], fade: WalkedFade): WalkedLight {
  const rooms = new Map<RoomId, number>();
  const ways = new Map<string, number>();
  const brighten = <K>(lights: Map<K, number>, key: K, light: number): void => {
    if (light > (lights.get(key) ?? 0)) lights.set(key, Math.min(1, light));
  };
  const byClock = (at: number): number =>
    'lap' in fade ? 0 : 1 - Math.max(0, fade.now - at) / fade.windowMs;
  for (let back = 0; back < steps.length; back += 1) {
    const index = steps.length - 1 - back;
    const step = steps[index]!;
    // By the clock a room dims from when it was left, and its corridor from when it was walked.
    const left = steps[index + 1]?.at;
    const byLap = 'lap' in fade ? 1 - back / Math.max(1, fade.lap - 1) : null;
    const room = byLap ?? (left === undefined ? 1 : byClock(left));
    if (room <= 0) break;
    brighten(rooms, step.room, room);
    if (step.from !== null) {
      brighten(ways, pairKey(step.from, step.room), byLap ?? byClock(step.at));
    }
  }
  return { rooms, ways };
}

/** The steps held with an answer laid over them: the answer's first step replaces the one held. */
export function withWalked(
  held: readonly WalkedStep[],
  answer: readonly WalkedStep[],
  oldest: number
): readonly WalkedStep[] {
  const first = answer[0];
  if (first === undefined) return held;
  return [...held.filter((step) => step.n < first.n && step.at >= oldest), ...answer];
}

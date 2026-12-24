/**
 * The exits of a room whose trap would kill a character running through it now
 * (Festus, 2026-12-24: 151 health, run back through the Marsh Road's 400-damage
 * trap). A trapped exit is still a way out, the way back included: only one
 * that takes all the health there is waits until a heal covers it. Under Rest
 * Before Traps (`health.restBeforeTraps`): at 0 the player has said no trap is
 * waited for. `mudengine-automation` › `parts/safety.md`.
 */
import { trapOn, type Direction, type WorldRoom } from '../../shared/world';

export interface DeadlyTrap {
  readonly direction: Direction;
  readonly damage: number;
}

export function deadlyTraps(
  room: Pick<WorldRoom, 'exits'> | undefined,
  hp: number | null,
  restBeforeTraps: number
): DeadlyTrap[] {
  if (room === undefined || hp === null || restBeforeTraps <= 0) return [];
  return room.exits.flatMap(({ direction, requirement }) => {
    const damage = trapOn({ requirement })?.damage ?? null;
    return damage === null || damage < hp ? [] : [{ direction, damage }];
  });
}

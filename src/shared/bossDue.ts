/**
 * A boss this character killed, close to the end of its regen time: the fact
 * main's boss clock pushes (`BossWatch`, `Push.bossDue`), and the alert read
 * off it. The warning falls `tuning.bossClock.warnShare` of the way through
 * `Monsters.RegenTime` counted from the last kill (`warnAt`), so a 17-hour
 * boss warns about ten minutes before it is back.
 */
import { clockText } from './clockText';
import type { UiLookup } from './i18n';
import type { Notice } from './notifications';
import type { RoomId } from './world';

export interface BossWarning {
  /** The boss's name, as the realm's monster table has it. */
  name: string;
  /**
   * Every room the realm places it in. More than one is a name the realm
   * places twice; which of them it comes back in is not known.
   */
  rooms: RoomId[];
  /** The last kill on this character's record, ms since the epoch. */
  killed: number;
  /** When it is due back: the kill plus its regen time. */
  due: number;
  /** When the warning was raised. */
  at: number;
}

/** Whether two warnings are about the same kill of the same boss. */
function sameKill(a: BossWarning, b: BossWarning): boolean {
  return a.name === b.name && a.killed === b.killed;
}

/**
 * One notice per new warning. The same warning pushed again (a window
 * attaching, a relay) raises nothing. `about` is the boss's name, so a row's
 * quiet time and the desktop gap rest per boss, and two bosses due together
 * both speak.
 */
export function bossNotices(
  before: BossWarning | null,
  after: BossWarning | null,
  t: UiLookup
): Notice[] {
  if (after === null || (before !== null && sameKill(before, after))) return [];
  return [
    {
      id: `boss${after.at}${after.name}`,
      at: after.at,
      severity: 'warning',
      channel: 'realm',
      event: 'boss-due',
      about: after.name,
      text: t('cards.alerts.boss.due', {
        name: after.name,
        clock: clockText(Math.max(0, after.due - after.at) / 1000)
      })
    }
  ];
}

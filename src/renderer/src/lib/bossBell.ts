/**
 * The bell on a boss's regen time: whether a `boss-due` alert row is on, and
 * how long before the boss is back it rings (`tuning.view.bossWarnShare` of
 * its regen time, the share main's `BossWatch` warns at). Only a monster with
 * a clock of its own has one.
 */
import { tuning } from './tuning';
import { rowAsks, type AlertRule } from '@shared/notifications';
import { warnLeadMs } from '@shared/respawn';

export interface BossBell {
  /** An enabled alert row claims `boss-due`. */
  on: boolean;
  /** How long before the boss is back the warning comes, in seconds. */
  earlySeconds: number;
}

export function bossBell(rules: readonly AlertRule[], hours: number | null): BossBell | null {
  if (hours === null || hours <= 0) return null;
  return {
    on: rowAsks(rules, 'boss-due'),
    earlySeconds: warnLeadMs(hours, tuning().bossWarnShare) / 1000
  };
}

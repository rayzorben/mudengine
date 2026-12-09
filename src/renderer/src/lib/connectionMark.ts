/**
 * The mark a character's tab wears for its connection, on this install's
 * own tabs and on a controlled character's row alike.
 */
import { t } from './i18n';
import type { ConnectionPhase } from '@shared/types';

export interface ConnectionMark {
  readonly level: 'critical' | 'warn';
  readonly label: string;
}

export function connectionMark(phase: ConnectionPhase): ConnectionMark | null {
  if (phase === 'error') return { level: 'critical', label: t('tabs.tab.markError') };
  // Only after it had been up: a character nobody has connected yet is idle, not in trouble.
  if (phase === 'closed') return { level: 'warn', label: t('tabs.tab.markOffline') };
  return null;
}

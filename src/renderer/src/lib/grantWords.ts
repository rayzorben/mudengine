/**
 * One player's permissions in a line, as Import From MegaMUD's window shows
 * them: `@health @where, Invite When Seen, denied @do`.
 */
import { t } from './i18n';
import type { RemoteGrant } from '@shared/remotes';

const spoken = (names: readonly string[]): string => names.map((name) => `@${name}`).join(' ');

/** The line, or null for a player with no permissions yet. */
export function grantWords(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  const grant = value as RemoteGrant;
  const parts = [
    ...(grant.allowAll ? [t('remotes.allowAll')] : []),
    ...(grant.allow.length > 0 ? [spoken(grant.allow)] : []),
    ...(grant.autoInvite ? [t('settings.remotes.autoInviteLabel')] : []),
    ...(grant.deny.length > 0 ? [t('megamud.denied', { remotes: spoken(grant.deny) })] : [])
  ];
  return parts.length > 0 ? parts.join(', ') : null;
}

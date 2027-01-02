/**
 * What a dial that failed says: the whole reason, and a pill that stays until
 * a later dial connects or the player gives the connection up. A realm that is
 * down is dialled every few seconds, and each try printed the same line.
 */
import { t } from '../app/i18n';
import { DialUnanswered } from '../net/TelnetClient';
import type { NoticeSink } from '../../shared/decisionSettings';
import type { ConnectionPhase } from '../../shared/types';
import { errorMessage } from '../../shared/values';

export function sayDialFailed(
  notice: NoticeSink,
  error: unknown,
  phase: () => ConnectionPhase
): void {
  notice(t('session.connection.failed', { detail: errorMessage(error) }), undefined, {
    topic: 'link',
    look: 'trouble',
    text: error instanceof DialUnanswered ? t('pills.linkUnanswered') : t('pills.linkFailed'),
    end: () => (phase() === 'error' || phase() === 'connecting' ? 'up' : 'over')
  });
}

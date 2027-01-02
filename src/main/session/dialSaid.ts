/** What the console says as a dial goes out, as it connects and where it fails. */
import { t } from '../app/i18n';
import { DialUnanswered } from '../net/TelnetClient';
import type { NoticeSink } from '../../shared/decisionSettings';
import { dialledAddress, type ConnectionPhase, type ConnectionTarget } from '../../shared/types';
import { errorMessage } from '../../shared/values';

export function sayDialling(notice: NoticeSink, target: ConnectionTarget): void {
  const said = { address: dialledAddress(target), encoding: target.encoding };
  notice(
    target.sshPort === undefined
      ? t('session.connection.connecting', said)
      : t('session.connection.connectingSsh', said)
  );
}

export function sayConnected(notice: NoticeSink, target: ConnectionTarget): void {
  notice(t('session.connection.connected', { address: dialledAddress(target) }));
}

/**
 * The whole reason, and a pill that stays until a later dial connects or the
 * player gives the connection up. A realm that is down is dialled every few
 * seconds, and each try printed the same line.
 */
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

/**
 * The bar over the tab bar while the character is not connected, on every
 * page: what the connection is doing, why it ended, and Connect; Stop too
 * while a dial or a redial is under way. The presses are the toolbar's own
 * dial, so both do the same thing.
 */
import type { SessionSummary } from '@shared/ipc';
import { t } from '../../lib/i18n';
import { phoneLink, type PhoneLinkState } from '../../lib/phone';
import type { ToolbarSubject } from '../../lib/toolbar';
import Icon from '../Icon';

export interface PhoneLinkProps {
  /** The shown character's row of the roster, which alone knows a redial is waiting. */
  entry: Pick<SessionSummary, 'state' | 'retrying'>;
  toolbar: Pick<ToolbarSubject, 'connect' | 'disconnect'>;
}

const HEADING: Record<PhoneLinkState, string> = {
  down: t('phone.link.down'),
  retrying: t('phone.link.retrying'),
  connecting: t('phone.link.connecting'),
  closing: t('phone.link.closing')
};

function PhoneLink({ entry, toolbar }: PhoneLinkProps) {
  const link = phoneLink(entry.state.phase, entry.retrying);
  if (link === null) return null;
  const { detail } = entry.state;
  return (
    <section aria-label={t('phone.link.aria')} className="phone-link" data-link={link}>
      <Icon name="unplug" size={20} />
      <span className="phone-link-text" role="status">
        <b>{HEADING[link]}</b>
        {detail !== null && <small>{detail}</small>}
      </span>
      {(link === 'retrying' || link === 'connecting') && (
        <button data-act="stop" onClick={toolbar.disconnect} type="button">
          {t('phone.stop')}
        </button>
      )}
      {/* Pressable through a dial with no answer, which a press makes again (todo 22). */}
      <button
        className="phone-link-dial"
        data-act="connect"
        disabled={link === 'closing'}
        onClick={toolbar.connect}
        type="button"
      >
        {link === 'down' || link === 'closing' ? t('phone.link.connect') : t('phone.link.now')}
      </button>
    </section>
  );
}

// Not memoised: the toolbar subject is rebuilt with the view, as `PhoneControl`'s is.
export default PhoneLink;

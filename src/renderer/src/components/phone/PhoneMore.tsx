/**
 * What More opens: the pages the tab bar has no room for, and the character
 * switcher. A choice closes the sheet.
 */
import { memo } from 'react';

import { t } from '../../lib/i18n';

export interface PhoneMoreProps {
  openPack(): void;
  pickCharacter(): void;
  onClose(): void;
}

function PhoneMore({ openPack, pickCharacter, onClose }: PhoneMoreProps) {
  const then = (act: () => void) => () => {
    onClose();
    act();
  };
  return (
    <div className="phone-sheet-scrim" onClick={onClose} role="presentation">
      <ul
        aria-label={t('phone.more.aria')}
        className="phone-sheet phone-glass"
        onClick={(event) => event.stopPropagation()}
      >
        <li>
          <button onClick={then(openPack)} type="button">
            <span aria-hidden="true">🎒</span>
            <span>
              <b>{t('phone.tab.pack')}</b>
            </span>
          </button>
        </li>
        <li>
          <button onClick={then(pickCharacter)} type="button">
            <span aria-hidden="true">⇄</span>
            <span>
              <b>{t('phone.pick')}</b>
            </span>
          </button>
        </li>
      </ul>
    </div>
  );
}

export default memo(PhoneMore);

import { memo } from 'react';

import Icon from '../Icon';
import { keepFocus } from '../../lib/focus';
import { t } from '../../lib/i18n';

export interface GameWindowSwitchProps {
  /** Whether the game view is in its own window; the button offers the other place. */
  windowed: boolean;
  onToggle(): void;
}

/**
 * The game view's own-window button on the player bar, beside the view
 * switch (user, 2026-12-08): out to a window of its own with the classic view
 * left in the client window, or back in. The glyph says which way the press
 * goes, as a card's own-window button does.
 */
function GameWindowSwitch({ windowed, onToggle }: GameWindowSwitchProps) {
  const label = windowed ? t('game.backInside') : t('game.ownWindow');
  return (
    <button
      aria-label={label}
      className="gv-chip gv-window-switch"
      data-action="window"
      onClick={onToggle}
      onMouseDown={keepFocus}
      title={label}
      type="button"
    >
      <Icon name={windowed ? 'popin' : 'popout'} />
    </button>
  );
}

export default memo(GameWindowSwitch);

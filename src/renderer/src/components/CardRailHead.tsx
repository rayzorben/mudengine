import type { PointerEvent } from 'react';

import CardPicker from './CardPicker';
import Icon from './Icon';
import LayoutMenu from './LayoutMenu';
import ViewSwitch from './ViewSwitch';
import type { DeskSwitch } from '../hooks/useDeskLayout';
import { useExtensions } from '../hooks/useExtensions';
import type { RailLayoutsApi } from '../lib/cardLayouts';
import { isConsoleCard, type CardId } from '../lib/cards';
import { keepFocus } from '../lib/focus';
import { t } from '../lib/i18n';

export interface CardRailHeadProps {
  /** Cards currently put away; the chip is drawn only while there are some. */
  away: CardId[];
  onAdd(id: CardId): void;
  onFloat(id: CardId): void;
  onGrab?(id: CardId, event: PointerEvent<HTMLElement>): void;
  dragging?: boolean;
  /** Auto layout and its undo, and the saved card layouts. */
  layouts: RailLayoutsApi;
  /** Into the game view (todo 04). */
  onGameView(): void;
  /** Whether the console is a card on this window's grid (the card desktop), and the switch. */
  desktop: Pick<DeskSwitch, 'kind' | 'toggle'>;
}

/**
 * The row at the head of the card rail: the put-away chip, auto layout and
 * its undo, the saved card layouts, and the switch into the game view. The client's mark leads the
 * character tabs (`AppMark`).
 */
export default function CardRailHead({
  away: put,
  layouts: { auto: autoLayout, named, files },
  onGameView,
  desktop: { kind, toggle: onDesktop },
  ...picker
}: CardRailHeadProps) {
  // The extension card is offered only where an extension draws one, and the
  // console's card only on the desktop, where it is never put away.
  const installed = useExtensions().length > 0;
  const away = put.filter((id) => (installed || id !== 'extension') && !isConsoleCard(id));
  return (
    <div className="card-rail-head">
      <CardPicker cards={away} {...picker} />
      <button
        className="chip"
        data-action="auto-layout"
        onClick={autoLayout.run}
        // The rail takes no typed input, so it never takes the caret.
        onMouseDown={keepFocus}
        title={t('cards.autoLayout.tooltip')}
        type="button"
      >
        <Icon name="layout" />
        <span>{t('cards.autoLayout.label')}</span>
      </button>
      {autoLayout.canUndo && (
        <button
          aria-label={t('cards.autoLayout.undo')}
          className="chip"
          data-action="undo-auto-layout"
          onClick={autoLayout.undo}
          onMouseDown={keepFocus}
          title={t('cards.autoLayout.undoTooltip')}
          type="button"
        >
          <Icon name="undo" />
        </button>
      )}
      <LayoutMenu files={files} named={named} />
      <button
        aria-pressed={kind === 'desktop'}
        className="chip"
        data-action="card-desktop"
        onClick={onDesktop}
        onMouseDown={keepFocus}
        title={kind === 'desktop' ? t('cards.desktop.offTooltip') : t('cards.desktop.onTooltip')}
        type="button"
      >
        <Icon name="terminal" />
        <span>{t('cards.desktop.label')}</span>
      </button>
      <ViewSwitch className="chip" game={false} onToggle={onGameView} />
    </div>
  );
}

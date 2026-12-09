import type { PointerEvent } from 'react';

import CardPicker from './CardPicker';
import LayoutPanel, { type LayoutPanelProps } from './LayoutPanel';
import ViewSwitch from './ViewSwitch';
import { useExtensions } from '../hooks/useExtensions';
import { isConsoleCard, type CardId } from '../lib/cards';

export interface CardRailHeadProps extends LayoutPanelProps {
  /** Cards currently put away; the chip is drawn only while there are some. */
  away: CardId[];
  onAdd(id: CardId): void;
  onFloat(id: CardId): void;
  onGrab?(id: CardId, event: PointerEvent<HTMLElement>): void;
  dragging?: boolean;
  /** Into the game view (todo 04). */
  onGameView(): void;
}

/**
 * The row at the head of the card rail: the put-away chip, the Layout panel
 * and the switch into the game view. The client's mark leads the character
 * tabs (`AppMark`).
 */
export default function CardRailHead({
  away: put,
  onGameView,
  layouts,
  desktop,
  placement,
  panes,
  sessions,
  ...picker
}: CardRailHeadProps) {
  // The extension card is offered only where an extension draws one, and the
  // console's card only on the desktop, where it is never put away.
  const installed = useExtensions().length > 0;
  const away = put.filter((id) => (installed || id !== 'extension') && !isConsoleCard(id));
  return (
    <div className="card-rail-head">
      <CardPicker cards={away} {...picker} />
      <LayoutPanel
        desktop={desktop}
        layouts={layouts}
        panes={panes}
        placement={placement}
        sessions={sessions}
      />
      <ViewSwitch className="chip" game={false} onToggle={onGameView} />
    </div>
  );
}

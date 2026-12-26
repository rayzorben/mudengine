/**
 * What another player took off and put on, beside the console row that says
 * they changed gear (`consoleMarks`, `gearRow`). Each name opens the realm's
 * answer about it, as every printed name does.
 */
import { Fragment } from 'react';

import type { GearSwap } from '@shared/gearSwaps';
import EntityName, { type Inspect } from './EntityName';
import PopoverHead, { PopoverSizer } from './PopoverHead';
import { portalAt } from './portalAt';
import { usePopoverFrame } from '../hooks/usePopoverFrame';
import { t } from '../lib/i18n';
import type { PopoverAnchor } from '../lib/popover';

interface GearSwapPopoverProps {
  gear: GearSwap;
  anchor: PopoverAnchor;
  onDismiss(): void;
  onInspect?(name: string, at: PopoverAnchor): void;
}

export default function GearSwapPopover({
  gear,
  anchor,
  onDismiss,
  onInspect
}: GearSwapPopoverProps) {
  const frame = usePopoverFrame({ anchor, measure: [gear], onDismiss, whenAnchorGone: 'hold' });
  const title = t('terminal.gearSwap.label', { player: gear.player });
  const inspect: Inspect | null = onInspect ? (name, at) => onInspect(name, at) : null;
  const piece = (name: string | null, className: string) =>
    name === null ? (
      <span className={className} />
    ) : (
      <EntityName className={className} inspect={inspect} name={name} />
    );
  return portalAt(
    <div aria-label={title} className="surface popover" role="dialog" {...frame.props}>
      <PopoverHead
        onClose={onDismiss}
        onGrab={frame.onGrab}
        onPin={frame.togglePin}
        pinned={frame.pinned}
      >
        {title}
      </PopoverHead>
      <div className="popover-body gear-swap-pieces">
        <h3>{t('terminal.gearSwap.off')}</h3>
        <h3>{t('terminal.gearSwap.on')}</h3>
        {gear.pieces.map(({ off, on }, at) => (
          // A swap's pieces never move, so the place is the key: two rings can share a name.
          <Fragment key={at}>
            {piece(off, 'off')}
            {piece(on, 'on')}
          </Fragment>
        ))}
      </div>
      <PopoverSizer onReset={frame.onSizeReset} onSize={frame.onSize} />
    </div>,
    anchor
  );
}

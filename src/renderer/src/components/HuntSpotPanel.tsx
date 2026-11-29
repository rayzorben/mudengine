import { useCallback, useEffect } from 'react';
import { createPortal } from 'react-dom';

import type { Inspect } from './EntityName';
import HuntSpotActions from './HuntSpotActions';
import HuntSpotDetail from './HuntSpotDetail';
import PopoverHead, { PopoverSizer } from './PopoverHead';
import { useHuntPlan } from '../hooks/useHuntPlan';
import { usePopoverFrame } from '../hooks/usePopoverFrame';
import type { HuntAsked } from '../lib/huntPanels';
import type { HuntApi } from '../lib/huntPlanStore';
import { spotTitle, type SpotRow } from '../lib/huntRows';
import { UNKNOWN } from '@shared/template';
import { t } from '../lib/i18n';

/** What the open spot is: a loop, a lair, a monster a room keeps, or a room seen refilling. */
function kindWord(row: SpotRow): string {
  if (row.kind === 'loop') return t('cards.hunting.detail.loop');
  switch (row.lair.via) {
    case undefined:
      return t('cards.hunting.detail.lair');
    case 'resident':
      return t('cards.hunting.detail.single');
    case 'seen':
      return t('cards.hunting.detail.seen');
    default: {
      const unhandled: never = row.lair.via;
      return String(unhandled);
    }
  }
}

export interface HuntSpotPanelProps {
  asked: HuntAsked;
  api: HuntApi;
  /** An item's or a monster's name clicked: the realm's answer about it, which replaces this panel. */
  inspect?: Inspect;
  onDismiss(): void;
  returnFocus(): void;
}

/**
 * The selected spot, beside the Hunting card: its detail scrolls, and what
 * can be done with it stays under the detail at every height. It reads the
 * same planner the card does, so choosing another row, or a lair of the loop
 * shown, changes what is here without closing it.
 */
export default function HuntSpotPanel({
  asked,
  api,
  inspect,
  onDismiss,
  returnFocus
}: HuntSpotPanelProps) {
  const { store, view } = useHuntPlan(api, asked.session);
  const { selected: row, data, sheet, state } = view;
  // Asked again whenever every check was dropped: the full gear search and the swaps are this panel's.
  useEffect(() => {
    if (row !== null) store.openSpot(row);
  }, [store, row, state.checksEpoch]);
  const escape = useCallback(() => {
    onDismiss();
    returnFocus();
  }, [onDismiss, returnFocus]);
  const frame = usePopoverFrame({
    anchor: asked.anchor,
    measure: [row?.key ?? null, row === null ? null : state.checks.get(row.key), state.swaps],
    onDismiss,
    onEscape: escape
  });
  const name = row === null ? '' : spotTitle(row);
  return createPortal(
    <div
      aria-label={t('cards.hunting.detail.ariaLabel', { name })}
      className="surface popover hunt-spot-panel"
      data-spot={row?.key}
      role="dialog"
      {...frame.props}
    >
      <PopoverHead
        badge={row === null ? null : <span className="badge">{kindWord(row)}</span>}
        onClose={onDismiss}
        onGrab={frame.onGrab}
        onPin={frame.togglePin}
        pinned={frame.pinned}
      >
        {name}
      </PopoverHead>
      <div className="popover-body scroller hunt-detail">
        {row === null || data === null || sheet === null ? (
          <div className="empty">{t('cards.hunting.detail.none')}</div>
        ) : (
          <HuntSpotDetail
            data={data}
            inspect={inspect}
            row={row}
            sheet={sheet}
            store={store}
            view={view}
          />
        )}
      </div>
      {row !== null && (
        <HuntSpotActions
          acts={asked.acts}
          loops={view.list?.loops ?? []}
          other={view.other}
          row={row}
          self={state.realm?.self?.name ?? state.selfName ?? UNKNOWN}
        />
      )}
      <PopoverSizer onReset={frame.onSizeReset} onSize={frame.onSize} />
    </div>,
    document.body
  );
}

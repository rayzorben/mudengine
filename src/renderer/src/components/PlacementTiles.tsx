import LayoutTile, { type Closing, type LayoutPicture } from './LayoutTile';
import type { RailSide } from './TabRail';
import type { DeskSwitch } from '../hooks/useDeskLayout';
import type { TabPlacement } from '../hooks/useTabPlacement';
import { keepFocus } from '../lib/focus';
import { t } from '../lib/i18n';
import type { CardsSide } from '@shared/config';

export interface PlacementTilesProps {
  placement: TabPlacement;
  desktop: Pick<DeskSwitch, 'kind' | 'toggle'>;
  act: Closing;
}

const TAB_SIDES: readonly { side: RailSide; picture: LayoutPicture }[] = [
  { side: 'top', picture: 'tabsTop' },
  { side: 'left', picture: 'tabsLeft' },
  { side: 'right', picture: 'tabsRight' }
];

const CARD_SIDES: readonly { side: CardsSide; picture: LayoutPicture }[] = [
  { side: 'left', picture: 'cardsLeft' },
  { side: 'right', picture: 'cardsRight' }
];

/** The word for a side, shared by the tabs and the cards. */
function sideLabel(side: RailSide): string {
  switch (side) {
    case 'top':
      return t('cards.layout.top');
    case 'left':
      return t('cards.layout.left');
    case 'right':
      return t('cards.layout.right');
    default: {
      const never: never = side;
      return never;
    }
  }
}

/**
 * The Layout panel's second row: which edge the character tabs take and
 * whether they hide, which side the cards take, and whether the console is
 * a column of its own or a card on the grid (the card desktop).
 */
export default function PlacementTiles({
  placement: { tabSide, setTabSide, railSide, setRailSide, tabsAutoHide, setTabsAutoHide },
  desktop: { kind, toggle },
  act
}: PlacementTilesProps) {
  return (
    <div className="layout-pair">
      <section className="layout-section" data-section="tabs">
        <h3>{t('cards.layout.tabs')}</h3>
        <div className="layout-tiles" data-count={3}>
          {TAB_SIDES.map(({ side, picture }) => (
            <LayoutTile
              action="tabs-side"
              key={side}
              label={sideLabel(side)}
              onPick={act(() => setTabSide(side))}
              picture={picture}
              state={tabSide === side ? 'on' : 'off'}
              title={t('cards.layout.tabsTooltip', { side: sideLabel(side) })}
            />
          ))}
        </div>
        {tabSide !== 'top' && (
          <label className="layout-switch" onMouseDown={keepFocus}>
            <input
              checked={tabsAutoHide === 'on'}
              data-action="tabs-auto-hide"
              onChange={(event) => setTabsAutoHide(event.currentTarget.checked ? 'on' : 'off')}
              type="checkbox"
            />
            <span>{t('cards.layout.hideTabs')}</span>
          </label>
        )}
      </section>

      <section className="layout-section" data-section="cards">
        <h3>{t('cards.layout.cards')}</h3>
        <div className="layout-tiles" data-count={4}>
          {CARD_SIDES.map(({ side, picture }) => (
            <LayoutTile
              action="cards-side"
              key={side}
              label={sideLabel(side)}
              onPick={act(() => setRailSide(side))}
              picture={picture}
              state={railSide === side ? 'on' : 'off'}
              title={t('cards.layout.cardsTooltip', { side: sideLabel(side) })}
            />
          ))}
          <LayoutTile
            action="card-desktop"
            label={t('cards.layout.consoleColumn')}
            onPick={act(() => {
              if (kind === 'desktop') toggle();
            })}
            picture="consoleColumn"
            state={kind === 'desktop' ? 'off' : 'on'}
            title={t('cards.desktop.offTooltip')}
          />
          <LayoutTile
            action="card-desktop"
            label={t('cards.layout.consoleCard')}
            onPick={act(() => {
              if (kind !== 'desktop') toggle();
            })}
            picture="consoleCard"
            state={kind === 'desktop' ? 'on' : 'off'}
            title={t('cards.desktop.onTooltip')}
          />
        </div>
      </section>
    </div>
  );
}

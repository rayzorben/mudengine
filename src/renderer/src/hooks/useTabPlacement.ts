import { CARDS_SIDES, type CardsSide } from '@shared/config';
import type { RailSide } from '../components/TabRail';
import type { Switch } from '../lib/switch';
import { useOverridablePreference, useOverridableSwitch } from './usePreference';

export interface TabPlacement {
  /** Which edge the character tabs take (`ui.tabs`). */
  tabSide: RailSide;
  setTabSide(side: RailSide): void;
  /** Which side of the console the card rail takes (`ui.cards`). */
  railSide: CardsSide;
  setRailSide(side: CardsSide): void;
  /** Whether a side tab rail is put away behind its strip of circles (`ui.tabsAutoHide`). */
  tabsAutoHide: Switch;
  setTabsAutoHide(next: Switch): void;
  /** Hidden down its edge behind the strip; across the top, or with no tabs, it stays. */
  tabsHide: boolean;
}

const isRailSide = (value: unknown): value is RailSide =>
  value === 'top' || value === 'left' || value === 'right';

const isCardsSide = (value: unknown): value is CardsSide =>
  CARDS_SIDES.some((side) => side === value);

/**
 * Where the tab rail and the card rail sit, and whether the tab rail hides.
 *
 * Same precedence as density and theme: remembered, overridden by the file.
 */
export function useTabPlacement(
  configured: {
    tabs: RailSide;
    tabsAutoHide: boolean;
    cards: CardsSide;
  },
  hasTabs: boolean
): TabPlacement {
  const [tabSide, setTabSide] = useOverridablePreference(
    'mudengine.tabs',
    configured.tabs,
    isRailSide
  );
  const [tabsAutoHide, setTabsAutoHide] = useOverridableSwitch(
    'mudengine.tabsAutoHide',
    configured.tabsAutoHide
  );
  /*
   * Its own attribute on the workspace rather than read off `data-tabs`,
   * because the cards take a side of their own: with the tabs across the top
   * `data-tabs` says nothing about where the cards are.
   */
  const [railSide, setRailSide] = useOverridablePreference(
    'mudengine.cards',
    configured.cards,
    isCardsSide
  );
  const tabsHide = hasTabs && tabSide !== 'top' && tabsAutoHide === 'on';
  return { tabSide, setTabSide, railSide, setRailSide, tabsAutoHide, setTabsAutoHide, tabsHide };
}

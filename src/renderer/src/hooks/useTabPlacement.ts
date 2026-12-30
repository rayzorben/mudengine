import { useMemo } from 'react';

import { CARDS_SIDES, type CardsSide } from '@shared/config';
import type { SessionId } from '@shared/ipc';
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
  /** Whether a side tab rail is put away behind its strip of pictures (`ui.tabsAutoHide`). */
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
  hasTabs: boolean,
  session: SessionId
): TabPlacement {
  const [tabSide, keepTabSide] = useOverridablePreference(
    'mudengine.tabs',
    configured.tabs,
    isRailSide
  );
  const [tabsAutoHide, keepTabsAutoHide] = useOverridableSwitch(
    'mudengine.tabsAutoHide',
    configured.tabsAutoHide
  );
  /*
   * Its own attribute on the workspace rather than read off `data-tabs`,
   * because the cards take a side of their own: with the tabs across the top
   * `data-tabs` says nothing about where the cards are.
   */
  const [railSide, keepRailSide] = useOverridablePreference(
    'mudengine.cards',
    configured.cards,
    isCardsSide
  );
  // Each change goes in the shown character's activity log before it is kept.
  const { setTabSide, setTabsAutoHide, setRailSide } = useMemo(() => {
    const recorded =
      <T extends string>(field: string, keep: (value: T) => void) =>
      (value: T): void => {
        window.mudengine.cardSettings(session, 'placement', `${field}=${value}`);
        keep(value);
      };
    return {
      setTabSide: recorded<RailSide>('tabs', keepTabSide),
      setTabsAutoHide: recorded<Switch>('tabsAutoHide', keepTabsAutoHide),
      setRailSide: recorded<CardsSide>('cards', keepRailSide)
    };
  }, [session, keepTabSide, keepTabsAutoHide, keepRailSide]);
  const tabsHide = hasTabs && tabSide !== 'top' && tabsAutoHide === 'on';
  return { tabSide, setTabSide, railSide, setRailSide, tabsAutoHide, setTabsAutoHide, tabsHide };
}

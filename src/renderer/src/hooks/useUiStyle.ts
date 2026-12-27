import { useLayoutEffect } from 'react';

import { useOverridablePreference } from './usePreference';
import type { UiStylePick } from '../lib/uiStyle';
import { DEFAULT_UI_STYLE, isUiStyle, type UiStyle } from '@shared/uiStyles';

const STORAGE_KEY = 'mudengine.ui-style';

/**
 * The style the window wears (`ui.style`), as `data-style` on the root element,
 * which every rule in `styles/looks/` is scoped to. The default writes no
 * attribute, so none of those rules reaches it.
 *
 * @param configured `ui.style` in the options file. A pick from the palette or
 *   the theme picker outranks it until the file changes, as a theme's does.
 * @param plain The game view or the phone view is shown. Both have a look of
 *   their own, so the style stands down there.
 */
export function useUiStyle(configured: UiStyle, plain: boolean): UiStylePick {
  const [uiStyle, chooseUiStyle] = useOverridablePreference(STORAGE_KEY, configured, isUiStyle);
  const worn = plain ? DEFAULT_UI_STYLE : uiStyle;

  // Before paint, or a switch shows one frame of the new view in the old style.
  useLayoutEffect(() => {
    const root = document.documentElement;
    if (worn === DEFAULT_UI_STYLE) delete root.dataset['style'];
    else root.dataset['style'] = worn;
  }, [worn]);

  return { uiStyle, chooseUiStyle };
}

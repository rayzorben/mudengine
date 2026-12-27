/** The style picked for the window, beneath the hook as `UseTheme` is (`lib/theme.ts`). */
import type { UiStyle } from '@shared/uiStyles';

export interface UiStylePick {
  uiStyle: UiStyle;
  chooseUiStyle(style: UiStyle): void;
}

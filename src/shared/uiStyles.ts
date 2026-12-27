/**
 * The styles the classic view can wear (`ui.style`, Ray, 2026-12-27): the
 * shape, type and drawing of its cards, tabs, bars and buttons. The colours
 * stay the theme's, so every style wears every theme.
 *
 * `glass` is the client's own look and the default. It has no stylesheet of
 * its own; each other style is one file in `styles/looks/`.
 */
export const UI_STYLES = [
  'glass',
  'text-mode',
  'codex',
  'flight-deck',
  'forged',
  'cathedral',
  '16-bit'
] as const;
export type UiStyle = (typeof UI_STYLES)[number];

export const DEFAULT_UI_STYLE: UiStyle = 'glass';

/** Each style's own name, which stays in code as a theme's does. */
export const UI_STYLE_LABEL: Record<UiStyle, string> = {
  glass: 'Glass',
  'text-mode': 'Text Mode',
  codex: 'Codex',
  'flight-deck': 'Flight Deck',
  forged: 'Forged',
  cathedral: 'Cathedral',
  '16-bit': '16-Bit'
};

export function isUiStyle(value: unknown): value is UiStyle {
  return (UI_STYLES as readonly unknown[]).includes(value);
}

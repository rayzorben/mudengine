import { keepFocus } from '../lib/focus';

/**
 * The window each Layout panel choice makes, drawn small. A closed list:
 * `styles/index.css` lays out each one's parts under its `data-picture`.
 */
export type LayoutPicture =
  | 'one'
  | 'columns'
  | 'rows'
  | 'window'
  | 'tabsTop'
  | 'tabsLeft'
  | 'tabsRight'
  | 'cardsLeft'
  | 'cardsRight'
  | 'consoleColumn'
  | 'consoleCard';

/** What each picture is made of, in the order the stylesheet places them. */
type Part = 'console' | 'tabs' | 'cards' | 'window';

const PARTS: Record<LayoutPicture, readonly Part[]> = {
  one: ['console'],
  columns: ['console', 'console'],
  rows: ['console', 'console'],
  window: ['window', 'window'],
  tabsTop: ['tabs', 'console'],
  tabsLeft: ['tabs', 'console'],
  tabsRight: ['console', 'tabs'],
  cardsLeft: ['cards', 'console'],
  cardsRight: ['console', 'cards'],
  consoleColumn: ['console', 'cards'],
  consoleCard: ['cards', 'console', 'cards', 'cards']
};

/**
 * A choice made in the Layout panel, wrapped so the panel closes after it:
 * most choices move the chip the panel hangs off. Built once by `LayoutPanel`.
 */
export type Closing = (work: () => void) => () => void;

/** How a tile stands: the window is like this now, can be made so, or cannot be. */
export type TileState = 'on' | 'off' | 'blocked';

export interface LayoutTileProps {
  picture: LayoutPicture;
  label: string;
  /** A second line: what the choice gives, or why it cannot be had. */
  sub?: string;
  state: TileState;
  title: string;
  /** The `data-action` a check or smoke finds it by. */
  action: string;
  onPick(): void;
}

/** One choice in the Layout panel: a picture of the window it makes, its name and what it gives. */
export default function LayoutTile({
  picture,
  label,
  sub,
  state,
  title,
  action,
  onPick
}: LayoutTileProps) {
  return (
    <button
      aria-pressed={state === 'on'}
      className="layout-tile"
      data-action={action}
      data-state={state}
      disabled={state === 'blocked'}
      onClick={onPick}
      // The rail takes no typed input, so it never takes the caret.
      onMouseDown={keepFocus}
      title={title}
      type="button"
    >
      <span aria-hidden="true" className="layout-picture" data-picture={picture}>
        {PARTS[picture].map((part, index) => (
          <i data-part={part} key={index} />
        ))}
      </span>
      <span className="layout-tile-label">{label}</span>
      {sub !== undefined && <span className="layout-tile-sub">{sub}</span>}
    </button>
  );
}

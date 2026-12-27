/**
 * What the command palette is made of: a command, the section it is filed in,
 * the lists that gather commands differing only in what they name, and the
 * rows a typed query finds in the realm. The commands are `lib/palette.ts`,
 * the rows drawn from them `lib/paletteRows.ts`.
 * See `mudengine-ui` › `parts/input.md`, *A command nobody can find*.
 */
import type { IconName } from '../components/Icon';
import type { StepsAway } from '@shared/stepsAway';

/** The palette's sections, in the order they stand down its left side. */
export const PALETTE_SECTIONS = [
  'go',
  'loops',
  'gear',
  'characters',
  'look',
  'cards',
  'settings',
  'help'
] as const;
export type PaletteSection = (typeof PALETTE_SECTIONS)[number];

/** A run of commands that are one thing with a different name filled in: one row, opened to pick. */
export type PaletteList =
  | 'loops'
  | 'characters'
  | 'closed'
  | 'realms'
  | 'console'
  | 'density'
  | 'styles'
  | 'cards'
  | 'emptyCards'
  | 'layouts'
  | 'tabs'
  | 'panes';

/** A row the palette runs, whatever it came from. */
export interface PaletteItem {
  id: string;
  label: string;
  icon: IconName;
  /** Shown right-aligned: the shortcut, or the current value. */
  hint?: string;
  /** How many steps away the room a found row walks to is, drawn after the hint. */
  steps?: StepsAway;
  /**
   * True if running this parks the caret somewhere other than the terminal.
   * Without it the automatic return would undo the command's own focus move.
   */
  movesFocus?: boolean;
  run(): void;
}

export interface Command extends PaletteItem {
  section: PaletteSection;
  /** What it does, in one line under the label. */
  detail?: string;
  /** Other words somebody might type looking for this. Never shown. */
  keywords?: string[];
  /** The list this is one choice of, and what it is called inside it. */
  choice?: { list: PaletteList; name: string; current?: boolean };
  /** Found by typing and not listed in its section: a key or another row does it better. */
  searchOnly?: boolean;
}

/** Rows the query reached past the commands, under their own heading. */
export interface Found {
  key: string;
  label: string;
  items: PaletteItem[];
}

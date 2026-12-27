/**
 * The rows the command palette draws: a section's, the pinned ones, one
 * list's choices, or what a typed line finds. Pure, over the commands of
 * `lib/palette.ts`.
 */
import type { IconName } from '../components/Icon';
import { t } from './i18n';
import type { Command, Found, PaletteItem, PaletteList, PaletteSection } from './paletteCommand';
import { matchCommands } from './paletteMatch';

/** What is on the right of the sections: one of them, or the pinned commands. */
export type PalettePage = PaletteSection | 'pinned';

export const PAGES: Readonly<Record<PalettePage, { icon: IconName; label: string }>> = {
  pinned: { icon: 'pin', label: t('palette.sections.pinned') },
  go: { icon: 'route', label: t('palette.sections.go') },
  loops: { icon: 'loop', label: t('palette.sections.loops') },
  gear: { icon: 'coins', label: t('palette.sections.gear') },
  characters: { icon: 'users', label: t('palette.sections.characters') },
  look: { icon: 'theme', label: t('palette.sections.look') },
  cards: { icon: 'layout', label: t('palette.sections.cards') },
  settings: { icon: 'settings', label: t('palette.sections.settings') },
  help: { icon: 'help', label: t('palette.sections.help') }
};

interface ListRow {
  icon: IconName;
  label: string;
  detail: string;
  keywords: string[];
}

export const LISTS: Readonly<Record<PaletteList, ListRow>> = {
  loops: {
    icon: 'loop',
    label: t('palette.lists.loops.label'),
    detail: t('palette.lists.loops.detail'),
    keywords: ['start', 'grind', 'walk']
  },
  characters: {
    icon: 'user',
    label: t('palette.lists.characters.label'),
    detail: t('palette.lists.characters.detail'),
    keywords: ['switch', 'change', 'tab']
  },
  closed: {
    icon: 'login',
    label: t('palette.lists.closed.label'),
    detail: t('palette.lists.closed.detail'),
    keywords: ['load']
  },
  realms: {
    icon: 'server',
    label: t('palette.lists.realms.label'),
    detail: t('palette.lists.realms.detail'),
    keywords: ['server', 'bbs', 'dial']
  },
  console: {
    icon: 'terminal',
    label: t('palette.lists.console.label'),
    detail: t('palette.lists.console.detail'),
    keywords: ['ansi', 'colour', 'palette', 'terminal']
  },
  density: {
    icon: 'density',
    label: t('palette.lists.density.label'),
    detail: t('palette.lists.density.detail'),
    keywords: ['density', 'size']
  },
  styles: {
    icon: 'theme',
    label: t('palette.lists.styles.label'),
    detail: t('palette.lists.styles.detail'),
    keywords: ['look', 'skin', 'appearance', 'theme']
  },
  cards: {
    icon: 'plus',
    label: t('palette.lists.cards.label'),
    detail: t('palette.lists.cards.detail'),
    keywords: ['add', 'bring', 'back']
  },
  emptyCards: {
    icon: 'layout',
    label: t('palette.lists.emptyCards.label'),
    detail: t('palette.lists.emptyCards.detail'),
    keywords: ['autohide']
  },
  layouts: {
    icon: 'layout',
    label: t('palette.lists.layouts.label'),
    detail: t('palette.lists.layouts.detail'),
    keywords: ['rail']
  },
  tabs: {
    icon: 'columns',
    label: t('palette.lists.tabs.label'),
    detail: t('palette.lists.tabs.detail'),
    keywords: ['side', 'edge', 'move']
  },
  panes: {
    icon: 'split',
    label: t('palette.lists.panes.label'),
    detail: t('palette.lists.panes.detail'),
    keywords: ['split', 'pane', 'both']
  }
};

/** A row that opens a list, with the choice in force or how many there are. */
export interface OpensList extends ListRow {
  id: string;
  opens: PaletteList;
  section: PaletteSection;
  value: string;
}

export type PaletteRow = Command | OpensList | PaletteItem;

export const opensList = (row: PaletteRow): row is OpensList => 'opens' in row;
/** A command, which has a section and a pin; a found row has neither. */
export const isCommand = (row: PaletteRow): row is Command => 'section' in row && 'run' in row;
export const rowId = (row: PaletteRow): string => row.id;

/** The commands with each list's row put where its first choice stands. */
function withLists(commands: readonly Command[]): (Command | OpensList)[] {
  const choices = new Map<PaletteList, Command[]>();
  for (const command of commands) {
    if (command.choice === undefined) continue;
    const { list } = command.choice;
    choices.set(list, [...(choices.get(list) ?? []), command]);
  }
  const rows: (Command | OpensList)[] = [];
  for (const [list, members] of choices) {
    const current = members.find((command) => command.choice?.current === true);
    // A list whose one choice is already in force has nothing to pick.
    if (current !== undefined && members.length === 1) choices.delete(list);
  }
  const placed = new Set<PaletteList>();
  for (const command of commands) {
    const list = command.choice?.list;
    const members = list === undefined ? undefined : choices.get(list);
    if (list !== undefined && members !== undefined && !placed.has(list)) {
      placed.add(list);
      const current = members.find((member) => member.choice?.current === true);
      rows.push({
        ...LISTS[list],
        id: `list:${list}`,
        opens: list,
        section: command.section,
        value: current?.choice?.name ?? String(members.length)
      });
    }
    rows.push(command);
  }
  return rows;
}

/** One page: a section's rows with each list closed to one, or the pinned commands. */
export function pageRows(
  commands: readonly Command[],
  page: PalettePage,
  pinned: ReadonlySet<string>
): PaletteRow[] {
  if (page === 'pinned') return commands.filter((command) => pinned.has(command.id));
  return withLists(commands).filter(
    (row) =>
      row.section === page &&
      (opensList(row) || (row.choice === undefined && row.searchOnly !== true))
  );
}

/** A list's choices, each called by its own name rather than its full label. */
export function listRows(commands: readonly Command[], list: PaletteList): Command[] {
  return commands.flatMap((command) =>
    command.choice?.list === list ? [{ ...command, label: command.choice.name }] : []
  );
}

/** Rows under one heading; null for the commands, which have none. */
export interface PaletteBlock {
  key: string;
  label: string | null;
  rows: PaletteRow[];
}

/**
 * What a typed line finds, the best match first. The commands lead, since
 * somebody typing `route` means the command. A guess at a mistyped one goes
 * under the rooms: `black` names rooms, and `back` is one letter off. It waits
 * until they are in (`settled`), so none lands above a highlight already moved.
 */
export function foundRows(
  commands: readonly Command[],
  pinned: ReadonlySet<string>,
  query: string,
  found: readonly Found[],
  settled: boolean
): PaletteBlock[] {
  const rows = withLists(commands);
  // The pinned first, so of two commands that match alike the pinned one leads.
  const { matched, guessed } = matchCommands(
    [...rows.filter((row) => pinned.has(row.id)), ...rows.filter((row) => !pinned.has(row.id))],
    query
  );
  const own: PaletteBlock[] =
    matched.length === 0
      ? []
      : [
          {
            key: guessed ? 'guessed' : 'commands',
            label: guessed ? t('palette.groups.guessed') : null,
            rows: matched
          }
        ];
  const realm = found.map(({ key, label, items }) => ({
    key: `found:${key}`,
    label,
    rows: items
  }));
  if (!guessed) return [...own, ...realm];
  return settled ? [...realm, ...own] : realm;
}

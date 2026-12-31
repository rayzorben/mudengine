/**
 * The player's line filters (`filters:` in the options file): a line the realm
 * prints that the client leaves out of the console and does not read. Each
 * filter is one pattern for the line, and an optional one for the line
 * directly above it, which goes with it when it is there. The patterns are
 * regular expressions tested against the line's plain text.
 *
 * The shipped filter takes out the WorldLink notice, which a MajorBBS board
 * prints to everybody and no command turns off. See `mudengine-session` ›
 * `parts/terminal.md` › *A filtered line is left out before anything reads it*.
 */
import type { UiLookup } from './i18n';
import { partialPattern } from './partialPattern';
import { refusedEntryName } from './roomNicknames';
import { rowFaults } from './statedRows';
import { isRecord } from './values';

/** One entry of `filters:`, a line the realm prints that is left out of the console and not read. */
export interface LineFilter {
  name: string;
  enabled: boolean;
  /** The line that is left out. */
  line: string;
  /** The line directly above it, left out with it; null where the filter is one line. */
  above: string | null;
}

/**
 * The WorldLink notice, from the OCI captures of 2026-12-11 (1,423 notices in
 * six sessions): `***` on a row of its own, then
 * `<address> (<board>) just connected to WorldLink!` or
 * `... just disconnected from WorldLink!`, the address and the board blank on
 * some. On 36 of them the stars were printed on the prompt's row
 * (`[HP=424/494,MA=84/84]:***`), which is why the second line is the filter
 * and the stars only go with it.
 */
export const DEFAULT_FILTERS: readonly LineFilter[] = [
  {
    name: 'WorldLink',
    enabled: true,
    line: '^\\S* \\(.*\\) just (connected to|disconnected from) WorldLink!$',
    above: '^\\*\\*\\*$'
  }
];

/** Why an entry of `filters:` is not loaded. */
export type FilterFault = 'line' | 'above';

/** An entry left out: its place in the list from 0, its name as written, and why. */
export interface FilterRefusal {
  at: number;
  name: string;
  fault: FilterFault;
}

/** Why an entry is not loaded, in words. */
export function filterFaultText(fault: FilterFault, t: UiLookup): string {
  switch (fault) {
    case 'line':
      return t('app.config.filterRefusal.line');
    case 'above':
      return t('app.config.filterRefusal.above');
    default: {
      const never: never = fault;
      return never;
    }
  }
}

/** A filter's pattern, compiled; null where it is blank or is not a regular expression. */
function compiled(pattern: string): RegExp | null {
  if (pattern.length === 0) return null;
  try {
    return new RegExp(pattern);
  } catch {
    // The caller reports it as a refused entry, by the filter's name.
    return null;
  }
}

/** Whether a stated value is a pattern a filter can use. */
const isPattern = (value: unknown): value is string =>
  typeof value === 'string' && compiled(value) !== null;

/**
 * The entries of a parsed `filters:` list that are whole, in order. An entry
 * whose pattern is missing, blank or does not compile is left out, since a
 * blank pattern matches every line. `refused` hears each entry left out.
 */
export function asLineFilters(
  value: unknown,
  refused: (refusal: FilterRefusal) => void = () => undefined
): LineFilter[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry: unknown, at): LineFilter[] => {
    const row = isRecord(entry) ? entry : {};
    const { line, above } = row;
    // A filter with no name goes by its place in the list, as a notice has to call it something.
    const name = refusedEntryName({ at, code: typeof row['name'] === 'string' ? row['name'] : '' });
    const refuse = (fault: FilterFault): LineFilter[] => {
      refused({ at, name, fault });
      return [];
    };
    if (!isPattern(line)) return refuse('line');
    if (above === undefined || above === null) {
      return [{ name, enabled: row['enabled'] !== false, line, above: null }];
    }
    if (!isPattern(above)) return refuse('above');
    return [{ name, enabled: row['enabled'] !== false, line, above }];
  });
}

/**
 * The `filters:` block as it loads. A stated list is the list, empty included;
 * a file that states none has the shipped one.
 */
export function lineFiltersOf(value: unknown): LineFilter[] {
  return value === undefined
    ? DEFAULT_FILTERS.map((filter) => ({ ...filter }))
    : asLineFilters(value);
}

/**
 * One entry of `filters:` as the file states it, before anything is refused,
 * so the settings page shows a refused entry with its reason and keeps it at
 * the next save. A blank `above` is none.
 */
export interface StatedFilter {
  name: string;
  enabled: boolean;
  line: string;
  above: string;
}

const text = (value: unknown): string => (typeof value === 'string' ? value : '');

/** Every entry as written, from a file or a form; anything that is not a map is none. */
export function statedFilters(value: unknown): StatedFilter[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry: unknown): StatedFilter[] =>
    isRecord(entry)
      ? [
          {
            name: text(entry['name']),
            enabled: entry['enabled'] !== false,
            line: text(entry['line']),
            above: text(entry['above'])
          }
        ]
      : []
  );
}

const typed = (row: StatedFilter): boolean =>
  [row.name, row.line, row.above].some((field) => field.trim().length > 0);

/** The rows as the file holds them; a row with nothing typed in it is not written. */
export function writtenFilters(rows: readonly StatedFilter[]): Array<Record<string, unknown>> {
  return rows.filter(typed).map((row) => ({
    name: row.name.trim(),
    enabled: row.enabled,
    line: row.line,
    ...(row.above.length > 0 ? { above: row.above } : {})
  }));
}

/** Why each row is not loaded, by its place among `rows`, as the client reads the file. */
export function filterFaults(rows: readonly StatedFilter[]): Map<number, FilterFault> {
  return rowFaults(rows, typed, (typedRows, refused) =>
    asLineFilters(writtenFilters(typedRows), ({ at, fault }) => refused(at, fault))
  );
}

/** A filter that is on, ready to test lines. */
export interface ActiveFilter {
  name: string;
  line: RegExp;
  above: RegExp | null;
  /** What the start of its line, or of the one above, looks like, where `partialPattern` can say. */
  starts: readonly RegExp[];
}

/** The filters that are on, compiled. */
export function activeFilters(filters: readonly LineFilter[]): ActiveFilter[] {
  return filters.flatMap((filter): ActiveFilter[] => {
    const line = filter.enabled ? compiled(filter.line) : null;
    if (line === null) return [];
    const above = filter.above === null ? null : compiled(filter.above);
    const starts = [line, above].flatMap((whole) =>
      whole === null ? [] : (partialPattern(whole.source) ?? [])
    );
    return [{ name: filter.name, line, above, starts }];
  });
}

/**
 * What the filters say of a line's plain text.
 *
 * - `drop`: the line of the filter named `by`. It is left out, and so is the
 *   line held above it when `withAbove` says so.
 * - `hold`: the line a filter names as the one above. It waits for the next
 *   line, which decides it.
 * - `pass`: neither.
 */
export type FilterAnswer =
  { kind: 'drop'; by: string; withAbove: boolean } | { kind: 'hold' } | { kind: 'pass' };

/** Whether a line that has arrived as far as `plain` could still be one a filter names. */
export function mayBeFiltered(filters: readonly ActiveFilter[], plain: string): boolean {
  return filters.some((filter) => filter.starts.some((start) => start.test(plain)));
}

/** The answer for `plain`, given the plain text of the line held above it, if one is. */
export function filterAnswer(
  filters: readonly ActiveFilter[],
  plain: string,
  held: string | null
): FilterAnswer {
  const matching = filters.filter((filter) => filter.line.test(plain));
  const first = matching[0];
  if (first !== undefined) {
    const paired =
      held === null ? undefined : matching.find((filter) => filter.above?.test(held) === true);
    return { kind: 'drop', by: (paired ?? first).name, withAbove: paired !== undefined };
  }
  return filters.some((filter) => filter.above?.test(plain) === true)
    ? { kind: 'hold' }
    : { kind: 'pass' };
}

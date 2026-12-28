/**
 * Where each setting sits on the character's settings page, read off the page
 * as drawn: its section, the fieldset's legend, the field's own label and the
 * kind of control. Compare Recommended Settings shows a setting in those
 * words, and no table of labels has to keep in step with the form
 * (`mudengine-settings` › *Find a setting*: the words live only in the JSX).
 */
import type { SaneChange } from '@shared/saneDefaults';
import { grantedPlayer } from '@shared/megamudRemotes';
import { percentOf } from './form';
import { listedChoices } from './select';

/** How the page draws a setting's control. */
export type SaneFace = 'switch' | 'choice' | 'list' | 'figure' | 'grant';

/** One field of the form, as it names its setting. */
export interface SeenField {
  /** As the field names it: `automation.health.restBelow`. */
  setting: string;
  section: { id: string; label: string };
  /** The fieldset's legend; blank for a field outside any. */
  group: string;
  label: string;
  face: SaneFace;
  /** What a figure's box holds as drawn: the value now, as the page types it. Blank for the other faces. */
  typed: string;
  /** A dropdown's values and the words it shows for them. */
  options: ReadonlyArray<readonly [value: string, words: string]>;
}

/** A change, with the field that edits it; `field` is null where the page draws none. */
export interface PlacedChange extends SaneChange {
  field: SeenField | null;
}

export interface SaneGroup {
  legend: string;
  changes: PlacedChange[];
}

/** One section of the page and the changes on it, in the order the page draws them. */
export interface SanePage {
  /** The section's id, which its hue follows; blank for the page of settings with no field. */
  id: string;
  label: string;
  groups: SaneGroup[];
}

const PREFIX = 'automation.';

/** The setting the page's player grids edit, whichever player a change is about. */
const PLAYERS_SETTING = `${PREFIX}remotes.players`;

/** A change's path as a field names its setting. */
export const settingOf = (path: string): string =>
  grantedPlayer(path) === null ? `${PREFIX}${path}` : PLAYERS_SETTING;

/** A label's own words: the text its first span holds itself, so the hint beside it is left out. */
function wordsOf(field: Element): string {
  const words = field.querySelector(':scope > span');
  if (words === null) return '';
  return Array.from(words.childNodes)
    .filter((node) => node.nodeType === Node.TEXT_NODE)
    .map((node) => node.textContent ?? '')
    .join('')
    .trim();
}

/** Every field of the form that names a setting, in the order drawn. The one read of the DOM here. */
export function seenFields(form: Element): SeenField[] {
  return Array.from(form.querySelectorAll<HTMLElement>('[data-setting]')).map((field) => {
    const section = field.closest<HTMLElement>('.settings-section');
    // A dropdown's list is not in the document while it is shut, so its control states its choices.
    const select = field.querySelector('button.select');
    return {
      setting: field.dataset['setting'] ?? '',
      section: { id: section?.dataset['section'] ?? '', label: section?.dataset['label'] ?? '' },
      group: field.closest('fieldset')?.querySelector(':scope > legend')?.textContent?.trim() ?? '',
      label: wordsOf(field),
      face:
        select !== null
          ? 'choice'
          : field.querySelector('input.switch') !== null
            ? 'switch'
            : field.querySelector('.chip-row') !== null
              ? 'list'
              : 'figure',
      typed:
        select === null
          ? (field.querySelector<HTMLInputElement>('input:not(.switch)')?.value ?? '')
          : '',
      options: listedChoices(select)
    };
  });
}

/**
 * The changes as the page groups them: section, then fieldset, each in the
 * order the page draws it. A change no field edits goes on a last page of its
 * own, named `other`, under its path. Every player's permissions go where the
 * page edits them, under `playersLegend`, each named by the player.
 */
export function pagesOf(
  fields: readonly SeenField[],
  changes: readonly SaneChange[],
  other: string,
  playersLegend: string
): SanePage[] {
  const pages: SanePage[] = [];
  const place = (id: string, label: string, legend: string, change: PlacedChange): void => {
    let page = pages.find((p) => p.id === id);
    if (page === undefined) pages.push((page = { id, label, groups: [] }));
    let group = page.groups.find((g) => g.legend === legend);
    if (group === undefined) page.groups.push((group = { legend, changes: [] }));
    group.changes.push(change);
  };
  const placed = new Set<string>();
  for (const field of fields) {
    if (field.setting === PLAYERS_SETTING && field.label !== '') {
      const { id, label } = field.section;
      for (const change of changes) {
        const player = grantedPlayer(change.path);
        if (player === null || placed.has(change.path)) continue;
        placed.add(change.path);
        place(id, label, playersLegend, {
          ...change,
          field: { ...field, label: player, face: 'grant' }
        });
      }
      continue;
    }
    const change = changes.find((c) => settingOf(c.path) === field.setting);
    // A setting two fields name is shown where the page draws it first.
    if (change === undefined || field.label === '' || placed.has(change.path)) continue;
    placed.add(change.path);
    place(field.section.id, field.section.label, field.group, { ...change, field });
  }
  for (const change of changes)
    if (!placed.has(change.path)) place('', other, '', { ...change, field: null });
  return pages;
}

/** Every change on a page. */
export const changesOn = (page: SanePage): PlacedChange[] => page.groups.flatMap((g) => g.changes);

/**
 * Whether the page types this setting as a percent. The page's own box says:
 * it holds the value now, so a share of 0.35 drawn as `35` is typed as a
 * percent and one drawn as `0.35` is not. A value now of 0 is drawn `0` either
 * way, and only then is the label's `%` what is left to go on.
 */
export function isPercent(change: Pick<PlacedChange, 'field' | 'now'>): boolean {
  const { field, now } = change;
  if (field === null || field.face !== 'figure') return false;
  if (typeof now === 'number' && String(percentOf(now)) !== String(now)) {
    if (field.typed === String(percentOf(now))) return true;
    if (field.typed === String(now)) return false;
  }
  return field.label.includes('%');
}

/**
 * A value in the page's words: a select's option, a share as the percent the
 * page types, a list's members. A switch's value and a blank are the caller's
 * to word (`null`), since those are copy.
 */
export function valueWords(
  change: Pick<PlacedChange, 'field' | 'now'>,
  value: unknown
): string | null {
  const { field } = change;
  if (typeof value === 'boolean' || value === '' || value === undefined || value === null)
    return null;
  if (Array.isArray(value)) return value.length > 0 ? value.join(', ') : null;
  if (field?.face === 'choice') {
    const option = field.options.find(([v]) => v === String(value));
    if (option !== undefined) return option[1];
  }
  if (typeof value === 'number' && isPercent(change)) return `${percentOf(value)}%`;
  return String(value);
}

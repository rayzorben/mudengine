/**
 * Every tag a rewrite template may name, for the editor's completion, and the
 * addressing rules the editor's sidebar draws its rows by. Read off the
 * catalogue (`ENTITY_SPECS`) so what completes, what the sidebar lists and
 * what the console resolves cannot drift apart. `mudengine-ui` › *The
 * console*.
 */
import {
  CHARACTER_FIELDS,
  ENTITY_SPECS,
  ROW_FIELDS,
  type FieldSpec,
  type RewriteEntity
} from '@shared/rewrites';
import {
  ANSI_COLOURS,
  COLOUR_PLACES,
  STYLE_CLOSERS,
  STYLE_TAGS,
  TABLE_OPTIONS,
  type ColourPlace
} from '@shared/template';

/** A field's tag: `{weight}`, or `{me.hp}` under a record. */
export const tagOf = (prefix: string, key: string): string => `{${prefix}${key}}`;

/** What a list's row is addressed by: the name its `{for}` binds, `item.`. */
export const rowPrefix = (list: FieldSpec): string => `${list.row ?? ''}.`;

/** What a record's own fields are addressed by: the record under its prefix, `item.action.`. */
export const recordPrefix = (prefix: string, record: FieldSpec): string =>
  `${prefix}${record.key}.`;

/** The `{for}` that opens a list, with the row named. */
export const repeatTag = (list: FieldSpec, prefix = ''): string =>
  `{for ${list.row ?? ''} in ${prefix}${list.key}}`;

/** Where the character's own figures sit: at the top, or under `me.`. */
export const selfPrefix = (entity: RewriteEntity): string =>
  ENTITY_SPECS[entity].self === 'top' ? '' : 'me.';

/** A colour's tag for where it goes: the text, the ground behind it or the line under it. */
export const colourTag = (colour: string, place: ColourPlace): string =>
  `{${COLOUR_PLACES[place]}${colour}}`;

/** The places a colour may go, in the order the sidebar offers them. */
export const COLOUR_PLACE_NAMES = Object.keys(COLOUR_PLACES) as ColourPlace[];

/** A style's tag, `{bold}`, and the tag that ends it, `{/bold}`. */
export const styleTag = (style: string): string => `{${style}}`;
export const closerTag = (style: string): string => `{/${style}}`;

/**
 * The control tags as typed, each spelled once for the sidebar's buttons and
 * the completion; open where what follows is the player's: a test after
 * `{if `, a pattern after `{group `.
 */
export const CONTROL = {
  if: '{if ',
  elseIf: '{else if ',
  else: '{else}',
  endIf: '{/if}',
  for: '{for ',
  endFor: '{/for}',
  group: '{group ',
  table: '{table}',
  tableHeader: `{table ${TABLE_OPTIONS.header}}`,
  tableLined: `{table ${TABLE_OPTIONS.header} ${TABLE_OPTIONS.border} ${TABLE_OPTIONS.cells}}`,
  endTable: '{/table}'
} as const;

/** A field's tags: itself, or a record's own fields in its place, since a record draws nothing alone. */
function fieldTags(field: FieldSpec, prefix: string): string[] {
  if (field.kind !== 'record') return [tagOf(prefix, field.key)];
  return (field.fields ?? []).flatMap((inner) => fieldTags(inner, recordPrefix(prefix, field)));
}

/** The lists a template for `entity` may repeat, each with its row's name. */
const listsOf = (entity: RewriteEntity): FieldSpec[] =>
  ENTITY_SPECS[entity].fields.filter((field) => field.kind === 'list' && field.row !== undefined);

/** Every figure a template for `entity` may name, each once: what draws a value, no markup. */
export function figureTags(entity: RewriteEntity): string[] {
  const spec = ENTITY_SPECS[entity];
  const lists = listsOf(entity);
  const tags = [
    ...spec.fields.flatMap((field) => fieldTags(field, '')),
    ...lists.flatMap((list) =>
      (list.fields ?? []).flatMap((inner) => fieldTags(inner, rowPrefix(list)))
    ),
    /*
     * `{for items}` binds a row's figures bare, so `{learned}` is offered
     * beside `{item.learned}`; without it, typing `{learned` found nothing
     * and the tag stayed open, drawn as typed.
     */
    ...lists.flatMap((list) => (list.fields ?? []).flatMap((inner) => fieldTags(inner, ''))),
    ...CHARACTER_FIELDS.flatMap((field) => fieldTags(field, selfPrefix(entity))),
    ...(lists.length > 0 ? ROW_FIELDS.flatMap((field) => fieldTags(field, '')) : [])
  ];
  return [...new Set(tags)];
}

/** Every tag a template for `entity` may name, each once: the loops, the figures, then the markup. */
export function templateTags(entity: RewriteEntity): string[] {
  const tags = [
    ...listsOf(entity).map((list) => repeatTag(list)),
    ...figureTags(entity),
    ...ANSI_COLOURS.flatMap((colour) =>
      COLOUR_PLACE_NAMES.map((place) => colourTag(colour, place))
    ),
    ...STYLE_TAGS.map(styleTag),
    ...STYLE_CLOSERS.map(closerTag),
    ...Object.values(CONTROL)
  ];
  return [...new Set(tags)];
}

/**
 * The tag being typed at `caret`: the open brace before it on the same line,
 * and what follows the brace, or null where the caret is not inside one.
 */
export function tagAt(text: string, caret: number): { from: number; typed: string } | null {
  const lineStart = text.lastIndexOf('\n', caret - 1) + 1;
  const from = text.lastIndexOf('{', caret - 1);
  if (from < lineStart) return null;
  const typed = text.slice(from, caret);
  return typed.includes('}') ? null : { from, typed };
}

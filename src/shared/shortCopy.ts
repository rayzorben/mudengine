/**
 * The short version of a message the client says, for the closed message pill.
 *
 * The dictionary's `shorts:` files one under the key of the whole message, in
 * the group that gives the pill its colour. The message arrives as text, from
 * main, the window or another build, so the copy that rendered it is found
 * from its words (`valuesFrom`) and not handed along by everyone who says one.
 * See `mudengine-ui` › *Every message the client says is a pill*.
 */
import { fillTemplate, flattenDict, templateParts, valuesFrom, type UiDict } from './i18n';
import { PILL_LOOKS, type PillLook } from './pills';

export interface ShortCopy {
  /** The dictionary key of the whole message, or null where none renders it. */
  key: string | null;
  look: PillLook;
  text: string;
}

interface Row {
  readonly key: string;
  readonly whole: string;
  readonly short: string;
  readonly look: PillLook;
}

/** A message of this many characters is its own short version, without its stop. */
const SHORT_ALREADY = 45;

/** The first sentence, or what stands before its first colon, without its stop. */
function firstClause(line: string): string {
  const whole = line.replace(/[.…]$/, '');
  if (whole.length <= SHORT_ALREADY) return whole;
  return (/^.*?(?=[.:;!?…]+(?:\s|$))/.exec(line)?.[0] ?? whole).trim() || whole;
}

/** How many letters of its own a template has: the most particular one is asked first. */
const literalLength = (template: string): number =>
  templateParts(template).reduce((sum, part, at) => (at % 2 === 0 ? sum + part.length : sum), 0);

const isLook = (value: string): value is PillLook =>
  (PILL_LOOKS as readonly string[]).includes(value);

/** Each `shorts.<look>.<key>` beside the message filed under `<key>`. */
function rowsOf(dict: UiDict): Row[] {
  const flat = flattenDict(dict);
  const rows: Row[] = [];
  for (const [path, short] of flat) {
    const [section, look = '', ...rest] = path.split('.');
    const key = rest.join('.');
    const whole = flat.get(key);
    if (section === 'shorts' && isLook(look) && whole !== undefined)
      rows.push({ key, whole: whole.trim(), short, look });
  }
  return rows.sort((a, b) => literalLength(b.whole) - literalLength(a.whole));
}

/** Turns a whole message into its short version. One the dictionary has none for is cut at its first stop. */
export function makeShortener(dict: UiDict): (message: string) => ShortCopy {
  const rows = rowsOf(dict);
  const known = (line: string): ShortCopy | null => {
    for (const { key, whole, short, look } of rows) {
      const values = valuesFrom(whole, line);
      if (values === null) continue;
      // A reason is often a message of its own, with a short version too.
      const filled = Object.entries(values).map(([name, value]) => {
        const said = known(value)?.text ?? value;
        return [name, said.replace(/\.$/, '')] as const;
      });
      return { key, look, text: fillTemplate(short, Object.fromEntries(filled)) };
    }
    return null;
  };
  return (message) => {
    const line = message.split('\n', 1)[0]?.trim() ?? '';
    return known(line) ?? { key: null, look: 'note', text: firstClause(line) };
  };
}

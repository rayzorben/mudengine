/**
 * Whether text still arriving could become a match for a regular expression.
 *
 * JavaScript has no partial matching, so the pattern is rewritten: every
 * piece of it, `X`, becomes `(?:X|$)`, which also accepts the text ending
 * there. What cannot be rewritten exactly (a lookaround, a backreference)
 * accepts anything, so the answer may be yes for text that ends up not
 * matching and is never no for text that does. A pattern is read with no
 * flags, as the filters compile it.
 */

const QUANTIFIER = /(?:[*+?]|\{\d+(?:,\d*)?\})\??/y;
const ESCAPE = /\\(?:x[\dA-Fa-f]{2}|u[\dA-Fa-f]{4}|c[A-Za-z]|[^c])/y;
const BACKREFERENCE = /\\(?:\d+|k<[^>]*>)/y;
/** A class: `[]` and `[^]` close at once, as they do without the `v` flag. */
const CLASS = /\[(?:\\[^]|[^\]\\])*\]/y;
const LOOKAROUND = /\(\?<?[=!]/y;
const GROUP = /\((?:\?(?:<[^>]*>|[a-z-]*:))?/y;

/**
 * `pattern` rewritten to match any text that one of its matches could begin
 * with, or null where a repeated group holds a repeat or a choice: rewritten,
 * `(\w+\s?)+ has logged` took 55 s on 40 characters (2026-12-31), as the fixed
 * text that let the engine give up early is no longer required.
 */
export function partialPattern(pattern: string): RegExp | null {
  let at = 0;
  /** Repeats and choices read so far, to tell whether a group held one. */
  let branches = 0;
  let explodes = false;

  const take = (sticky: RegExp): string | null => {
    sticky.lastIndex = at;
    const found = sticky.exec(pattern)?.[0] ?? null;
    if (found !== null) at += found.length;
    return found;
  };

  const orEnd = (piece: string): string => `(?:${piece}|$)`;

  /** The alternatives up to the closing bracket of the group being read, or the end. */
  const alternatives = (): string => {
    let out = '';
    while (at < pattern.length && pattern[at] !== ')') out += piece();
    at += 1;
    return out;
  };

  const piece = (): string => {
    const char = pattern[at]!;
    if (char === '|' || char === '^' || char === '$') {
      at += 1;
      if (char === '|') branches += 1;
      return char;
    }
    const before = branches;
    const read = atom();
    const quantifier = take(QUANTIFIER);
    if (quantifier === null) return read;
    // `?` is one pass at most, so what the group holds is not multiplied.
    if (branches > before && !quantifier.startsWith('?')) explodes = true;
    branches += 1;
    return read + quantifier;
  };

  const atom = (): string => {
    if (take(LOOKAROUND) !== null) {
      alternatives();
      return '(?:)';
    }
    const group = take(GROUP);
    if (group !== null) return orEnd(`${group}${alternatives()})`);
    if (take(BACKREFERENCE) !== null) return '(?:[^]*)';
    const simple = take(CLASS) ?? take(ESCAPE);
    if (simple !== null) return orEnd(simple);
    at += 1;
    const char = pattern[at - 1]!;
    // A `\c` with no letter after it is a backslash, then a c.
    return orEnd(char === '\\' ? '\\\\' : char);
  };

  const rewritten = alternatives();
  return explodes ? null : new RegExp(rewritten);
}

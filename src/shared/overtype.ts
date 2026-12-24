/**
 * What is left on a row once its backspaces are replayed, as a terminal does:
 * a backspace moves the cursor back one, and the next letter is written over
 * what stands there. A cursor rather than "delete the letter before", because
 * a trailing backspace erases nothing: `(C)ontinue?\b` keeps its question mark.
 *
 * Over letters of any shape, so a coloured letter keeps its colour. Shared by
 * the parser's plain text and the phone's terminal.
 */
export function overtype<T>(typed: readonly T[], charOf: (letter: T) => string): T[] {
  const row: T[] = [];
  let at = 0;
  for (const letter of typed) {
    if (charOf(letter) === '\b') {
      if (at > 0) at -= 1;
      continue;
    }
    row[at] = letter;
    at += 1;
  }
  return row;
}

/**
 * The editing keys xterm sends as escape sequences, read for the line kept at
 * the statline (`lib/typedLine.ts`). xterm sends `ESC [ A` or, in the
 * application cursor mode a realm can ask for, `ESC O A`; a Ctrl or Alt held
 * adds a `1;5` or `1;3`; Home, End and Delete also come as `ESC [ n ~`.
 */

/** What an editing key asks of the kept line. */
export type LineEdit =
  'older' | 'newer' | 'left' | 'right' | 'wordLeft' | 'wordRight' | 'home' | 'end' | 'delete';

// `ESC [ A`, `ESC O A`, `ESC [ 1 ; 5 C`.
const CURSOR = /^\x1b(?:\[(?:1;(\d+))?|O)([ABCDFH])$/;
// `ESC [ 3 ~`, `ESC [ 1 ; 5 ~`.
const TILDE = /^\x1b\[(\d+)(?:;\d+)?~$/;
/** xterm's modifier codes that hold Alt or Ctrl, Shift aside: a word at a time. */
const WORD_MODIFIERS: ReadonlySet<string> = new Set(['3', '4', '5', '6', '7', '8']);

/** The edit `data` asks for, or null for a key that is not one (a function key, an Alt chord). */
export function lineEdit(data: string): LineEdit | null {
  // Option with Left or Right on a Mac, as readline reads them.
  if (data === '\x1bb') return 'wordLeft';
  if (data === '\x1bf') return 'wordRight';
  const cursor = CURSOR.exec(data);
  if (cursor !== null) {
    const word = cursor[1] !== undefined && WORD_MODIFIERS.has(cursor[1]);
    switch (cursor[2]) {
      case 'A':
        return 'older';
      case 'B':
        return 'newer';
      case 'C':
        return word ? 'wordRight' : 'right';
      case 'D':
        return word ? 'wordLeft' : 'left';
      case 'H':
        return 'home';
      case 'F':
        return 'end';
      default:
        return null;
    }
  }
  switch (TILDE.exec(data)?.[1]) {
    case '1':
    case '7':
      return 'home';
    case '4':
    case '8':
      return 'end';
    case '3':
      return 'delete';
    default:
      return null;
  }
}

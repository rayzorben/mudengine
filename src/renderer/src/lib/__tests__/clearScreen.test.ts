import { describe, expect, it } from 'vitest';
import { Terminal } from '@xterm/xterm';

/*
 * Paradigm clears the screen for its logo on entry, and a relog lost the whole
 * screen before it (Ray, 2026-12-15). The console sets `scrollOnEraseInDisplay`
 * (`TerminalView`) and main homes the cursor after the clear
 * (`stream-quirks.ts`). This pins what xterm does with that option on a console
 * taller than 40 rows, and drives a real xterm that is never attached to the
 * page.
 */
const ROWS = 60;

const parsed = (term: Terminal, bytes: string): Promise<void> =>
  new Promise((done) => term.write(bytes, done));

const text = (term: Terminal): string[] => {
  const buffer = term.buffer.active;
  return Array.from({ length: buffer.length }, (_, y) =>
    (buffer.getLine(y)?.translateToString(true) ?? '').trimEnd()
  );
};

describe('a clear screen on the console', () => {
  it('keeps every row that was on screen in the backscroll, and draws the new screen at the top', async () => {
    const term = new Terminal({
      cols: 80,
      rows: ROWS,
      scrollback: 1000,
      allowProposedApi: true,
      scrollOnEraseInDisplay: true
    });
    const before = Array.from({ length: ROWS + 20 }, (_, i) => `line ${i}`);
    await parsed(term, `${before.join('\r\n')}\r\n[HP=272/293]:`);
    await parsed(term, '\x1b[2J\x1b[Hlogo');

    const lines = text(term);
    const logo = lines.lastIndexOf('logo');
    expect(lines.slice(0, logo)).toEqual([...before, '[HP=272/293]:']);
    expect(logo).toBe(term.buffer.active.baseY);
    term.dispose();
  });
});

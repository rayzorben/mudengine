import { describe, expect, it, vi } from 'vitest';
import { Terminal } from '@xterm/xterm';

import { consoleWriter, noticeSequence } from '../console';
import { typedLineDraw, typedLineSurface } from '../typedLineDraw';
import { STAMP_OSC, stampOf } from '@shared/stamps';

/*
 * A real xterm behind the real console writer, bracketed as
 * `TerminalView.write` and its notices bracket them. The statline and the
 * repaint before each line are the realm's own bytes (`localEcho.test.ts`).
 */
const STATLINE = '\x1b[0;36m[HP=36/MA=8]:\x1b[0m';
const REPAINT = '\x1b[79D\x1b[K';
/** Longer than any test here takes to hand its echo over; xterm parses on real timers. */
const GIVE_UP_MS = 1500;
/** Short enough to wait out, for the one test with no echo. */
const SOON_MS = 20;

function consoleOf(cols = 40, rows = 6, giveUpMs = GIVE_UP_MS) {
  const term = new Terminal({ cols, rows, scrollback: 100, allowProposedApi: true });
  const writer = consoleWriter(term);
  const typed = typedLineDraw(
    () => typedLineSurface(term),
    writer.settled,
    () => giveUpMs
  );
  const drained = (): Promise<void> => new Promise((done) => writer.settled(done));
  return {
    term,
    typed,
    drained,
    /** One chunk from the realm. */
    chunk: (text: string, prompt = false): void => {
      const typing = typed.lift();
      writer.write(text);
      typed.printed(text, prompt);
      if (typing) typed.settle();
    },
    notice: (message: string): void => {
      const typing = typed.lift();
      writer.settled(() => term.write(noticeSequence(message, term.buffer.active.cursorX === 0)));
      typed.moved();
      if (typing) typed.settle();
    },
    /** Every line held, scrollback included, without the empty ones at the end. */
    lines: async (): Promise<string[]> => {
      await drained();
      const buffer = term.buffer.active;
      const all = Array.from(
        { length: buffer.length },
        (_, y) => buffer.getLine(y)?.translateToString(true) ?? ''
      );
      while (all.length > 0 && all.at(-1) === '') all.pop();
      return all;
    },
    cursor: async (): Promise<{ x: number; y: number }> => {
      await drained();
      const buffer = term.buffer.active;
      return { x: buffer.cursorX, y: buffer.baseY + buffer.cursorY };
    }
  };
}

/** A console the realm left at a statline. */
function atStatline(cols = 40, rows = 6, giveUpMs = GIVE_UP_MS) {
  const made = consoleOf(cols, rows, giveUpMs);
  made.chunk(`Newhaven, Arena\r\n${STATLINE}`, true);
  return made;
}

describe('the kept line on the last row', () => {
  it('is drawn after the statline and redrawn as it is edited', async () => {
    const { typed, lines } = atStatline();
    typed.show('.thi', false, 4);
    expect((await lines()).at(-1)).toBe('[HP=36/MA=8]:.thi');
    typed.show('.th', false, 3);
    expect((await lines()).at(-1)).toBe('[HP=36/MA=8]:.th');
    typed.show('', false, 0);
    expect((await lines()).at(-1)).toBe('[HP=36/MA=8]:');
  });

  it("comes off before the realm's bytes and goes back after its next statline", async () => {
    const { typed, chunk, lines } = atStatline();
    typed.show('.song', false, 5);
    chunk(`${REPAINT}Clean moves to attack lashworm.\r\n${STATLINE}`, true);
    expect(await lines()).toEqual([
      'Newhaven, Arena',
      'Clean moves to attack lashworm.',
      '[HP=36/MA=8]:.song'
    ]);
  });

  it("leaves the realm's echo of another command where the realm put it", async () => {
    const { typed, chunk, lines } = atStatline();
    typed.show('.song', false, 5);
    chunk(`a lashworm\r\n*Combat Engaged*\r\n${STATLINE}`, true);
    expect(await lines()).toEqual([
      'Newhaven, Arena',
      '[HP=36/MA=8]:a lashworm',
      '*Combat Engaged*',
      '[HP=36/MA=8]:.song'
    ]);
  });

  it('is taken off whole when it wrapped and scrolled the screen', async () => {
    const { typed, chunk, lines, cursor } = atStatline(20, 6);
    chunk(`${REPAINT}one\r\ntwo\r\n${STATLINE}`, true);
    const before = await cursor();
    const long = '.this is the song that does not end, yes it goes';
    typed.show(long, false, long.length);
    const wrapped = await lines();
    expect(wrapped.slice(-4).join('')).toBe(`[HP=36/MA=8]:${long}`);
    chunk(`${REPAINT}The lashworm falls dead.\r\n${STATLINE}`, true);
    const after = await lines();
    expect(after).toEqual([
      'Newhaven, Arena',
      'one',
      'two',
      'The lashworm falls d',
      'ead.',
      `[HP=36/MA=8]:${long.slice(0, 7)}`,
      long.slice(7, 27),
      long.slice(27, 47),
      long.slice(47)
    ]);
    // The positive control for the scroll: the statline's row moved up under the wrap.
    expect((await cursor()).y).toBeGreaterThan(before.y);
    typed.show('', false, 0);
    expect((await lines()).at(-1)).toBe('[HP=36/MA=8]:');
  });

  it('leaves the cursor at the caret, and takes the line off whole from there', async () => {
    const { typed, chunk, lines, cursor } = atStatline();
    const statline = await cursor();
    typed.show('.song', false, 2);
    expect(await cursor()).toEqual({ x: '[HP=36/MA=8]:.s'.length, y: statline.y });
    chunk(`${REPAINT}Clean moves to attack lashworm.\r\n${STATLINE}`, true);
    expect((await lines()).slice(-2)).toEqual([
      'Clean moves to attack lashworm.',
      '[HP=36/MA=8]:.song'
    ]);
    expect((await cursor()).x).toBe('[HP=36/MA=8]:.s'.length);
  });

  it('puts the caret on the row it wrapped to, and back on the first', async () => {
    const { typed, lines, cursor } = atStatline(20, 6);
    const statline = await cursor();
    // 13 columns of statline: the line's 8th character is the second row's first cell.
    const long = 'abcdefghijklmnopqrstuvwxyz';
    typed.show(long, false, 9);
    expect((await lines()).slice(-2)).toEqual([`[HP=36/MA=8]:${long.slice(0, 7)}`, long.slice(7)]);
    expect(await cursor()).toEqual({ x: 2, y: statline.y + 1 });
    typed.show(long, false, 3);
    expect(await cursor()).toEqual({ x: 16, y: statline.y });
  });

  it('draws the last statline again under text that does not end on one', async () => {
    const { typed, chunk, lines } = atStatline();
    typed.show('.song', false, 5);
    chunk(`${REPAINT}Phileo moves to attack lashworm.\r\n`);
    expect(await lines()).toEqual([
      'Newhaven, Arena',
      'Phileo moves to attack lashworm.',
      '[HP=36/MA=8]:.song'
    ]);
    // And takes it off again, so the realm's next line starts its own row.
    chunk(`Tarnil moves to attack lashworm.\r\n${STATLINE}`, true);
    expect(await lines()).toEqual([
      'Newhaven, Arena',
      'Phileo moves to attack lashworm.',
      'Tarnil moves to attack lashworm.',
      '[HP=36/MA=8]:.song'
    ]);
  });

  it('is not drawn into a line the realm is still printing', async () => {
    const { typed, chunk, lines } = atStatline();
    typed.show('.song', false, 5);
    chunk(`${REPAINT}The lashworm surges at `);
    expect((await lines()).at(-1)?.trimEnd()).toBe('The lashworm surges at');
    chunk(`Clean!\r\n${STATLINE}`, true);
    expect((await lines()).slice(-2)).toEqual([
      'The lashworm surges at Clean!',
      '[HP=36/MA=8]:.song'
    ]);
  });

  it('is not drawn onto a screen the realm drew under the cursor, which its erase would clear', async () => {
    const { typed, chunk, lines } = atStatline();
    typed.show('.song', false, 5);
    // A menu drawn with cursor moves, the cursor left on its first row.
    const menu = '\x1b[2J\x1b[1;1HName:\x1b[3;1HSTR 50\x1b[4;1HSAVE\x1b[1;1H';
    chunk(menu);
    expect(await lines()).toEqual(['Name:', '', 'STR 50', 'SAVE']);
    // The positive control: the next chunk's lift runs, and the menu is still there.
    chunk('\x1b[1;7H');
    expect(await lines()).toEqual(['Name:', '', 'STR 50', 'SAVE']);
  });

  it('moves under a notice, with the statline drawn again', async () => {
    const { typed, notice, lines } = atStatline();
    typed.show('.song', false, 5);
    notice('Resting: HP is low');
    const held = await lines();
    expect(held[1]).toBe('[HP=36/MA=8]:');
    expect(held.at(-1)).toBe('[HP=36/MA=8]:.song');
    expect(held.some((line) => line.includes('Resting: HP is low'))).toBe(true);
  });

  it('carries no line id or time from the statline it draws again', async () => {
    const { typed, chunk, term, drained } = consoleOf();
    const seen: string[] = [];
    term.parser.registerOscHandler(STAMP_OSC, (payload) => (seen.push(payload), true));
    chunk(`${stampOf(1_000)}Newhaven, Arena\r\n${stampOf(2_000)}${STATLINE}`, true);
    await drained();
    const stamped = seen.length;
    // The positive control: the stamps reached the parser once.
    expect(stamped).toBeGreaterThan(0);
    typed.show('.song', false, 5);
    chunk('Phileo moves to attack lashworm.\r\n');
    await drained();
    expect(seen).toHaveLength(stamped);
  });
});

describe('a line sent at Enter', () => {
  it("stays drawn until the realm's echo paints over it", async () => {
    const { typed, chunk, lines } = atStatline();
    typed.show('.song', false, 5);
    typed.show('', true, 0);
    expect((await lines()).at(-1)).toBe('[HP=36/MA=8]:.song');
    chunk(`.song\r\nYou say "song"\r\n${STATLINE}`, true);
    expect(await lines()).toEqual([
      'Newhaven, Arena',
      '[HP=36/MA=8]:.song',
      'You say "song"',
      '[HP=36/MA=8]:'
    ]);
  });

  it('keeps the next line off the screen until the echo, then draws it', async () => {
    const { typed, chunk, lines } = atStatline();
    typed.show('n', false, 1);
    typed.show('', true, 0);
    typed.show('e', false, 1);
    expect((await lines()).at(-1)).toBe('[HP=36/MA=8]:n');
    chunk(`n\r\nNewhaven, Gate\r\n${STATLINE}`, true);
    expect((await lines()).slice(-2)).toEqual(['Newhaven, Gate', '[HP=36/MA=8]:e']);
  });

  it('is taken off when no echo comes, and the line kept since is drawn', async () => {
    const { typed, lines } = atStatline(40, 6, SOON_MS);
    typed.show('n', false, 1);
    typed.show('', true, 0);
    typed.show('e', false, 1);
    // The positive control: the sent line is still what is drawn.
    expect((await lines()).at(-1)).toBe('[HP=36/MA=8]:n');
    await vi.waitFor(async () => expect((await lines()).at(-1)).toBe('[HP=36/MA=8]:e'));
  });
});

describe('a console written again', () => {
  it('forgets what was drawn and draws the kept line after the next statline', async () => {
    const { typed, chunk, term, lines } = atStatline();
    typed.show('.song', false, 5);
    await lines();
    term.reset();
    typed.forget();
    chunk(`Newhaven, Arena\r\n${STATLINE}`, true);
    expect(await lines()).toEqual(['Newhaven, Arena', '[HP=36/MA=8]:.song']);
  });
});

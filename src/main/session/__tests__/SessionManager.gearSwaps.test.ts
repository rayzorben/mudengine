import { describe, expect, it } from 'vitest';

import { MarkBook } from '../MarkBook';
import { stripAnsi } from '../../net/LineTokenizer';
import { unstamped } from '../../../shared/stamps';
import type { TerminalMark } from '../../../shared/types';
import { build, client, collect, port, until, useSessionServer } from './sessionHarness';

useSessionServer();

/*
 * The hookup only: that the lines a swap leaves out reach the tracker and the
 * line stream, and not the console. What a swap is said to be is settled in
 * `GearSwaps.test.ts`.
 */
describe("another player's gear swap on the wire", () => {
  // The shape of the OCI capture `2026-12-26_15-29-46_festus`, t=4836: each line over the prompt's row.
  const PROMPT = '\x1b[79D\x1b[K\x1b[0;36m[HP=\x1b[1;36m739\x1b[0m/803,MA=129/146 ]:\x1b[0m';
  const OVER = '\x1b[0m\x1b[79D\x1b[K';
  const said = (line: string): string => `${OVER}${OVER}\x1b[0;33m${line}\r\n${PROMPT}`;

  const playing = async (on: boolean) => {
    const painted: string[] = [];
    const drawn = new Map<string, TerminalMark | null>();
    const { sink, lines } = collect();
    const marks = new MarkBook({
      lines: 100,
      changed: (changes) => changes.forEach(({ id, mark }) => drawn.set(id, mark))
    });
    const manager = build(
      {
        ...sink,
        data: (chunk) => {
          painted.push(chunk.text);
          for (const { id, mark } of marks.painted(chunk.lines?.map((line) => line.id) ?? []))
            drawn.set(id, mark);
        }
      },
      { marks, gearSwaps: { on: () => on, setsOf: () => [] } }
    );
    await manager.connect({ host: '127.0.0.1', port, encoding: 'cp437' });
    const socket = await client();
    socket.write(PROMPT);
    socket.write(said('Cretin removes diamond earrings!') + said('Cretin wears crimson earrings!'));
    socket.write(said('Cretin removes rainbow stone!') + said('Cretin wears Crest of Arlysia!'));
    socket.write(said('Cretin moves to attack cockatrice.'));
    await until(() => lines.some((line) => line.plain.startsWith('Cretin moves to attack')));
    return {
      shown: stripAnsi(unstamped(painted.join(''))),
      read: lines.map((line) => line.plain),
      gear: [...drawn.values()].flatMap((mark) => (mark?.gear ? [mark.gear] : []))
    };
  };

  it('paints one row for the swap and still reads every line', async () => {
    const { shown, read, gear } = await playing(true);
    expect(shown.match(/Cretin (?:removes|wears)/g)).toEqual(['Cretin removes']);
    // The prompt is on its own row, not glued under a line that was left out.
    expect(shown).toContain('Cretin moves to attack cockatrice.');
    expect(read).toContain('Cretin wears Crest of Arlysia!');
    expect(gear).toEqual([
      {
        player: 'Cretin',
        set: { kind: 'purpose', purpose: 'fighting' },
        pieces: [
          { off: 'diamond earrings', on: 'crimson earrings' },
          { off: 'rainbow stone', on: 'Crest of Arlysia' }
        ]
      }
    ]);
  });

  it('paints every line while it is off', async () => {
    const { shown, gear } = await playing(false);
    expect(shown.match(/Cretin (?:removes|wears)/g)).toHaveLength(4);
    expect(gear).toEqual([]);
  });
});

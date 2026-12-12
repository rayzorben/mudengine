import { describe, expect, it } from 'vitest';

import { ChunkRead } from '../ChunkRead';
import { LineTokenizer } from '../../net/LineTokenizer';
import { PROMPT_REPAINT } from '../../net/stream-quirks';

/** A read over a real tokenizer, with every call it makes written down in order. */
function reading(onLine: (chunk: ChunkRead, plain: string) => void = () => {}): {
  chunk: ChunkRead;
  calls: string[];
} {
  const calls: string[] = [];
  const tokenizer = new LineTokenizer();
  const chunk: ChunkRead = new ChunkRead(
    {
      tokenizer,
      feed: { partial: (tail) => calls.push(`partial ${tail}`) },
      paint: { afterChunk: () => calls.push('paint') }
    },
    {
      arrived: () => calls.push('arrived'),
      publish: (framed) => {
        const plain = framed.text.replace(PROMPT_REPAINT, '').trimEnd();
        calls.push(`line ${plain}`);
        onLine(chunk, plain);
      },
      settle: () => calls.push('settle')
    }
  );
  return { chunk, calls };
}

describe('reading one chunk off the socket', () => {
  it('publishes every framed line, then hands over the tail and paints', () => {
    const { chunk, calls } = reading();
    chunk.read(`[HP=40]:${PROMPT_REPAINT}The rat bites you!\r\n[HP=30]:`, 0);
    expect(calls).toEqual([
      'arrived',
      'line [HP=40]:',
      'line The rat bites you!',
      'partial [HP=30]:',
      'paint'
    ]);
  });

  it('is not over while its lines are published, and is once it has been read', () => {
    const answers: boolean[] = [];
    const { chunk } = reading((read) => answers.push(read.over()));
    expect(chunk.over()).toBe(true);
    chunk.read('one\r\ntwo\r\n', 0);
    expect(answers).toEqual([false, false]);
    expect(chunk.over()).toBe(true);
  });

  it('settles once after the paint when a line was refused, and not when none asked', () => {
    const asking = reading((read) => read.over());
    asking.chunk.read('one\r\ntwo\r\n', 0);
    expect(asking.calls.slice(-2)).toEqual(['paint', 'settle']);

    const silent = reading();
    silent.chunk.read('one\r\ntwo\r\n', 0);
    expect(silent.calls).not.toContain('settle');
  });

  it('settles once for the chunk that refused, and owes nothing to the next', () => {
    const { chunk, calls } = reading((read) => read.over());
    chunk.read('one\r\n', 0);
    chunk.read('', 0);
    expect(calls.filter((call) => call === 'settle')).toHaveLength(1);
  });

  it('keeps what waits for the end of the chunk, once each, and runs it after the settle', () => {
    const answers: boolean[] = [];
    const { chunk, calls } = reading((read) => {
      read.over();
      const then = (): number => calls.push('drain');
      answers.push(read.afterRead(then), read.afterRead(then));
    });
    chunk.read('one\r\n', 0);
    expect(answers).toEqual([true, true]);
    expect(calls.slice(-3)).toEqual(['paint', 'settle', 'drain']);
    expect(chunk.afterRead(() => calls.push('now'))).toBe(false);
    expect(calls.at(-1)).toBe('drain');
  });

  it('runs what waits for the end of a chunk whose line threw', () => {
    const calls: string[] = [];
    const { chunk } = reading((read) => {
      read.afterRead(() => calls.push('drain'));
      throw new Error('a line that broke');
    });
    expect(() => chunk.read('one\r\n', 0)).toThrow('a line that broke');
    expect(calls).toEqual(['drain']);
  });

  /*
   * Cretin on OCI, 2026-12-12 06:00:54 UTC: the room's appraisal ran on each
   * of ten arrival lines, ahead of the attack the last line sent.
   */
  it('keeps what waits for the sends until the tail is acted on and the queue has drained', () => {
    const calls: string[] = [];
    const appraise = (): number => calls.push('appraise');
    const drain = (): number => calls.push('drain');
    const answers: boolean[] = [];
    const tokenizer = new LineTokenizer();
    const chunk: ChunkRead = new ChunkRead(
      {
        tokenizer,
        feed: { partial: () => undefined },
        // The tail's prompt is acted on in here, with the lines read: still inside the read.
        paint: { afterChunk: () => answers.push(chunk.afterSends(appraise)) }
      },
      {
        arrived: () => undefined,
        publish: () => {
          chunk.afterRead(drain);
          answers.push(chunk.afterSends(appraise));
        },
        settle: () => undefined
      }
    );
    chunk.read('one\r\ntwo\r\n[HP=30]:', 0);
    expect(answers).toEqual([true, true, true]);
    expect(calls).toEqual(['drain', 'appraise']);
    // Outside a read nothing is kept: the caller does its work at once.
    expect(chunk.afterSends(appraise)).toBe(false);
    expect(calls).toEqual(['drain', 'appraise']);
  });

  it('runs what waits for the sends of a chunk whose line threw', () => {
    const calls: string[] = [];
    const { chunk } = reading((read) => {
      read.afterSends(() => calls.push('appraise'));
      throw new Error('a line that broke');
    });
    expect(() => chunk.read('one\r\n', 0)).toThrow('a line that broke');
    expect(calls).toEqual(['appraise']);
    expect(chunk.afterSends(() => undefined)).toBe(false);
  });

  it('is read through again after a line that threw', () => {
    const { chunk } = reading(() => {
      throw new Error('a line that broke');
    });
    expect(() => chunk.read('one\r\n', 0)).toThrow('a line that broke');
    expect(chunk.over()).toBe(true);
  });
});

import { describe, expect, it } from 'vitest';

import {
  afterStamp,
  clearOf,
  lastStamp,
  lineIdAt,
  lineIdOf,
  lineIdsIn,
  stampAt,
  stampChunk,
  stampOf,
  unstamped
} from '../stamps';

describe('a status line carries the time it reached the console', () => {
  it('writes each row time in at its offset, and each marked line its id', () => {
    const chunk = stampChunk({
      seq: 1,
      at: 1791418218773,
      text: 'Shop\r\n[HP=1]:',
      lines: [{ offset: 0, id: 'k1.1' }],
      times: [
        { offset: 0, put: 'clear' },
        { offset: 6, put: 'time' }
      ]
    });
    const stamp = stampOf(1791418218773);
    expect(chunk.text).toBe(`${lineIdOf('k1.1')}${clearOf()}Shop\r\n${stamp}[HP=1]:`);
    expect('times' in chunk).toBe(false);
    expect('lines' in chunk).toBe(false);
  });

  it('leaves a chunk that times no row as it is', () => {
    expect(stampChunk({ seq: 1, at: 7, text: 'Town Square\r\n' }).text).toBe('Town Square\r\n');
    expect(afterStamp(`${stampOf(7)}[HP=1]:`)).toBe(stampOf(7).length);
    expect(afterStamp('[HP=1]:')).toBe(0);
  });

  it('is taken out whole for a reader that measures the text', () => {
    expect(unstamped(`${stampOf(5)}\x1b[79D\x1b[K[HP=30]:${stampOf(6)}`)).toBe(
      '\x1b[79D\x1b[K[HP=30]:'
    );
    expect(unstamped('\x1b]0;title\x07')).toBe('\x1b]0;title\x07');
    expect(unstamped(`a${clearOf()}b`)).toBe('ab');
    expect(lastStamp(`${stampOf(5)}x${clearOf()}y`)).toBe(clearOf());
    expect(lastStamp('x')).toBe('');
  });

  it('reads back the time, and nothing else', () => {
    expect(stampAt('1791418218773')).toEqual({ at: 1791418218773 });
    expect(stampAt('-')).toBe('clear');
    expect(stampAt('')).toBeNull();
    expect(stampAt('12;7')).toBeNull();
  });

  it("reads the time off an older page's stamp and ignores the kind after it", () => {
    const old = `\x1b]7717;9;found-gear-wear\x07`;
    expect(stampAt('9;found-gear-wear')).toEqual({ at: 9 });
    expect(unstamped(`${old}[HP=1]:wear shield`)).toBe('[HP=1]:wear shield');
    expect(afterStamp(`${old}[HP=1]:`)).toBe(old.length);
  });
});

describe('a marked line carries its id (todo 143)', () => {
  it('round-trips the id, and is taken out for a reader that measures the text', () => {
    const text = `Town\r\n${lineIdOf('k1.a')}Bank of Godfrey\r\n${lineIdOf('k1.b')}Sewer Grate\r\n`;
    expect(lineIdsIn(text)).toEqual(['k1.a', 'k1.b']);
    expect(lineIdsIn('Town\r\n')).toEqual([]);
    expect(unstamped(`${stampOf(5)}${text}`)).toBe('Town\r\nBank of Godfrey\r\nSewer Grate\r\n');
  });

  it('reads back only an id this client writes', () => {
    expect(lineIdAt('k1.a')).toBe('k1.a');
    expect(lineIdAt('k1')).toBeNull();
    expect(lineIdAt('K1.a')).toBeNull();
    expect(lineIdAt('')).toBeNull();
  });
});

import { describe, expect, it } from 'vitest';

import { TypedLine } from '../typedLine';

const STATLINE = '\x1b[0;36m[HP=36/MA=8]:\x1b[0m';

/** A line at a statline, with every byte it has sent. */
function atStatline(limit = 250) {
  const line = new TypedLine(limit);
  line.arrived(`Obvious exits: north\r\n${STATLINE}`, true);
  let sent = '';
  return {
    line,
    type: (data: string) => {
      const typed = line.typed(data);
      sent += typed.send;
      return typed;
    },
    sent: () => sent
  };
}

describe('a line typed at the statline', () => {
  it('is kept until Enter and then sent whole', () => {
    const { line, type, sent } = atStatline();
    for (const key of '.hello') type(key);
    expect(sent()).toBe('');
    expect(line.line).toBe('.hello');
    expect(type('\r')).toEqual({ send: '.hello\r', entered: true });
    expect(line.line).toBe('');
  });

  it('is edited by an erase and cleared by Escape, with nothing sent', () => {
    const { line, type, sent } = atStatline();
    type('look');
    type('\x7f');
    expect(line.line).toBe('loo');
    type('\x1b');
    expect(line.line).toBe('');
    expect(sent()).toBe('');
  });

  it('stays kept while the realm prints, a line that does not end on a statline included', () => {
    const { line, type, sent } = atStatline();
    type('go');
    line.arrived('The lashworm surges at Clean', false);
    type('s');
    expect(line.line).toBe('gos');
    expect(sent()).toBe('');
  });

  it('drops an arrow while a line is kept, and a key past the limit', () => {
    const { line, type, sent } = atStatline(3);
    type('abcd');
    type('\x1b[A');
    expect(line.line).toBe('abc');
    expect(sent()).toBe('');
  });

  it('sends a pasted run a line at a time', () => {
    const { line, type } = atStatline();
    expect(type('n\re\rsea')).toEqual({ send: 'n\re\r', entered: true });
    expect(line.line).toBe('sea');
    // A CR LF is one Enter, not a line and then an empty one.
    expect(type('\r\nw\r\n')).toEqual({ send: 'sea\rw\r', entered: true });
  });

  /* Ray, 2026-12-20: `gb ` at the statline and a pasted table went out as one gangpath and bare lines. */
  it('sends a run pasted onto a channel a line each on that channel', () => {
    const { line, type } = atStatline();
    for (const key of 'gb ') type(key);
    const table = 'Target\tCurrent XP Gap\r#3 Vile\t2,550,000,000\r#1 Phrixas\t9,787,000,000';
    expect(type(table)).toEqual({
      send: 'gb Target Current XP Gap\rgb #3 Vile 2,550,000,000\rgb #1 Phrixas 9,787,000,000\r',
      entered: true
    });
    expect(line.line).toBe('');
  });

  it('caps each line pasted onto a channel as a typed line is capped', () => {
    const { type } = atStatline(8);
    for (const key of '- ') type(key);
    expect(type('abcdefghij\rklmnopqrst\r').send).toBe('- abcdef\r-klmnopq\r');
  });
});

describe('a key with no line kept', () => {
  it('is sent as typed when it is an Enter, an erase, an arrow or a control key', () => {
    const { line, type, sent } = atStatline();
    for (const key of ['\r', '\x7f', '\x1b[A', '\x1b', '\x03']) type(key);
    expect(sent()).toBe('\r\x7f\x1b[A\x1b\x03');
    expect(line.line).toBe('');
  });

  it('is sent as typed at a prompt that is not a statline', () => {
    const line = new TypedLine(250);
    line.arrived('Enter your password: ', false);
    expect(line.typed('s')).toEqual({ send: 's', entered: false });
    expect(line.line).toBe('');
  });

  it('starts a line at a line start only while the last prompt was a statline', () => {
    const { line, type, sent } = atStatline();
    line.arrived('Phileo moves to attack lashworm.\r\n', false);
    type('a');
    expect(line.line).toBe('a');
    type('\r');

    // A menu's prompt, then its text: no statline says the game is reading.
    line.arrived('(N)onstop, (Q)uit, or (C)ontinue?', false);
    line.arrived('\r\nGoodbye.\r\n', false);
    type('b');
    expect(sent()).toBe('a\rb');
  });

  it('is sent as typed after the console is written again, until a statline', () => {
    const { line, type, sent } = atStatline();
    line.reset();
    type('x');
    expect(sent()).toBe('x');
    line.arrived(STATLINE, true);
    type('y');
    expect(line.line).toBe('y');
  });

  it('is not moved off the statline by a chunk of colour alone', () => {
    const { line, type } = atStatline();
    line.arrived('\x1b[0m', false);
    type('z');
    expect(line.line).toBe('z');
  });
});

describe('turning the setting off', () => {
  it('hands back the kept line for the caller to send', () => {
    const { line, type } = atStatline();
    type('gos');
    expect(line.release()).toBe('gos');
    expect(line.line).toBe('');
  });
});

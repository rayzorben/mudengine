import { describe, expect, it } from 'vitest';

import { TypedLine } from '../typedLine';

const STATLINE = '\x1b[0;36m[HP=36/MA=8]:\x1b[0m';

/** A line at a statline, with every byte it has sent. */
function atStatline(limit = 250) {
  const line = new TypedLine(limit, 100);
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

  it('drops a function key while a line is kept, and a key past the limit', () => {
    const { line, type, sent } = atStatline(3);
    type('abcd');
    type('\x1bOP');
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
  it('is sent as typed when it is an Enter, an erase, a function key or a control key', () => {
    const { line, type, sent } = atStatline();
    for (const key of ['\r', '\x7f', '\x1bOP', '\x1b', '\x03']) type(key);
    expect(sent()).toBe('\r\x7f\x1bOP\x1b\x03');
    expect(line.line).toBe('');
  });

  it('is an arrow kept from the realm at the statline, and sent at a menu', () => {
    const { line, type, sent } = atStatline();
    for (const key of ['\x1b[A', '\x1b[B', '\x1b[D', '\x1b[C']) type(key);
    expect(sent()).toBe('');
    line.arrived('(N)onstop, (Q)uit, or (C)ontinue?', false);
    type('\x1b[A');
    expect(sent()).toBe('\x1b[A');
  });

  it('is sent as typed at a prompt that is not a statline', () => {
    const line = new TypedLine(250, 100);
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

/* Ray, 2026-12-21: Up recalled on Paradigm (the realm's own, automation's commands included) and not on MajorMUD. */
describe('Up and Down at the statline', () => {
  const UP = '\x1b[A';
  const DOWN = '\x1b[B';

  it("recall the player's own lines, newest first, on any realm", () => {
    const { line, type, sent } = atStatline();
    type('look\r');
    type('cast mmis\r');
    type(UP);
    expect(line.line).toBe('cast mmis');
    expect(line.caret).toBe(9);
    type(UP);
    expect(line.line).toBe('look');
    // Up stops at the oldest line.
    type(UP);
    expect(line.line).toBe('look');
    type(DOWN);
    expect(line.line).toBe('cast mmis');
    // Down past the newest empties the line.
    type(DOWN);
    expect(line.line).toBe('');
    expect(sent()).toBe('look\rcast mmis\r');
  });

  it('remember only lines entered here, once when entered twice running', () => {
    const { line, type } = atStatline();
    type('y\r');
    type('y\r');
    type('n\r');
    type(UP);
    type(UP);
    expect(line.line).toBe('y');
    type(UP);
    expect(line.line).toBe('y');
  });

  it('send a recalled line as edited, and leave the history on a typed key', () => {
    const { line, type, sent } = atStatline();
    type('cast mmis\r');
    type(UP);
    type('\x7f\x7f\x7f\x7fbolt');
    expect(line.line).toBe('cast bolt');
    // Typing left the history: the line is the player's own again, and Down has nothing newer.
    type(DOWN);
    expect(line.line).toBe('cast bolt');
    expect(type('\r').send).toBe('cast bolt\r');
    expect(sent()).toBe('cast mmis\rcast bolt\r');
  });

  it('keep at most the limit', () => {
    const line = new TypedLine(250, 2);
    line.arrived(STATLINE, true);
    for (const said of ['a\r', 'b\r', 'c\r']) line.typed(said);
    for (const key of [UP, UP, UP]) line.typed(key);
    expect(line.line).toBe('b');
  });
});

describe('the caret in a kept line', () => {
  it('moves with Left and Right, and a key goes in where it is', () => {
    const { line, type } = atStatline();
    type('cat mmis');
    for (let left = 0; left < 6; left += 1) type('\x1b[D');
    expect(line.caret).toBe(2);
    type('s');
    expect(line.line).toBe('cast mmis');
    expect(line.caret).toBe(3);
    type('\x1b[C');
    expect(line.caret).toBe(4);
  });

  it('goes to either end with Home and End, in every form xterm sends them', () => {
    const { line, type } = atStatline();
    type('look');
    for (const home of ['\x1b[H', '\x1bOH', '\x1b[1~', '\x1b[7~']) {
      type('\x1b[F');
      type(home);
      expect(line.caret).toBe(0);
    }
    for (const end of ['\x1b[F', '\x1bOF', '\x1b[4~', '\x1b[8~']) {
      type('\x1b[H');
      type(end);
      expect(line.caret).toBe(4);
    }
  });

  it('moves a word at a time with Ctrl or Alt held', () => {
    const { line, type } = atStatline();
    type('gos  hello there');
    type('\x1b[1;5D');
    expect(line.caret).toBe('gos  hello '.length);
    type('\x1b[1;5D');
    expect(line.caret).toBe('gos  '.length);
    type('\x1b[1;3D');
    expect(line.caret).toBe(0);
    type('\x1b[1;5C');
    expect(line.caret).toBe('gos'.length);
    type('\x1b[1;5C');
    expect(line.caret).toBe('gos  hello'.length);
    // Option with an arrow on a Mac.
    type('\x1bb');
    expect(line.caret).toBe('gos  '.length);
    type('\x1bf');
    expect(line.caret).toBe('gos  hello'.length);
  });

  it('erases before itself with Backspace and after itself with Delete', () => {
    const { line, type } = atStatline();
    type('look');
    type('\x1b[D');
    type('\x1b[D');
    type('\x7f');
    expect(line.line).toBe('lok');
    expect(line.caret).toBe(1);
    type('\x1b[3~');
    expect(line.line).toBe('lk');
    type('\x1b[H');
    type('\x7f');
    expect(line.line).toBe('lk');
  });

  it('does not move past either end', () => {
    const { line, type } = atStatline();
    type('n');
    type('\x1b[C');
    expect(line.caret).toBe(1);
    type('\x1b[D');
    type('\x1b[D');
    expect(line.caret).toBe(0);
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

describe('Tab in a line typed at the statline', () => {
  const offers = (before: string) =>
    before.startsWith('g ') ? { start: 2, options: ['warhammer', 'silver warhammer'] } : null;
  const tabbing = () => {
    const line = new TypedLine(250, 100, offers);
    line.arrived(`Obvious exits: north\r\n${STATLINE}`, true);
    return line;
  };

  it('puts in the first offer, then the next and the one before', () => {
    const line = tabbing();
    line.typed('g war');
    expect(line.typed('\t')).toEqual({ send: '', entered: false });
    expect(line.line).toBe('g warhammer');
    expect(line.caret).toBe(11);
    line.typed('\t');
    expect(line.line).toBe('g silver warhammer');
    line.typed('\t');
    expect(line.line).toBe('g warhammer');
    line.typed('\x1b[Z');
    expect(line.line).toBe('g silver warhammer');
  });

  it('starts again from what is typed after any other key', () => {
    const line = tabbing();
    line.typed('g war\t');
    line.typed('\x7f\x7f\x7f\x7f\x7f\x7f\x7f\x7f\x7f');
    expect(line.line).toBe('g ');
    line.typed('\t');
    expect(line.line).toBe('g warhammer');
  });

  it('keeps what follows the caret', () => {
    const line = tabbing();
    line.typed('g w x');
    for (const key of ['\x1b[D', '\x1b[D', '\x1b[D', '\x1b[C']) line.typed(key);
    line.typed('\t');
    expect(line.line).toBe('g warhammer x');
    expect(line.caret).toBe(11);
  });

  it('leaves a line with no offer alone, and sends Tab on with no line kept', () => {
    const line = tabbing();
    expect(line.typed('\t')).toEqual({ send: '\t', entered: false });
    line.typed('look\t');
    expect(line.line).toBe('look');
  });
});

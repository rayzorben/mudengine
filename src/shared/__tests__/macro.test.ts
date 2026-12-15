import { describe, expect, it } from 'vitest';

import { enteredCommands, macroLines, parseMacro } from '../macro';

describe('a talk-box line of several commands', () => {
  it('splits on semicolons, spacing and empty pieces ignored', () => {
    expect(parseMacro('spit;spit')).toEqual([
      { command: 'spit', times: 1 },
      { command: 'spit', times: 1 }
    ]);
    expect(parseMacro(' s ; recover corpse;;n; ')).toEqual([
      { command: 's', times: 1 },
      { command: 'recover corpse', times: 1 },
      { command: 'n', times: 1 }
    ]);
  });

  /* The todo's own line. */
  it('reads a count in front of a command, and commas between counted ones', () => {
    const steps = parseMacro('s;recover corpse;n;dive pool;2d,6s,3u');
    expect(steps).toEqual([
      { command: 's', times: 1 },
      { command: 'recover corpse', times: 1 },
      { command: 'n', times: 1 },
      { command: 'dive pool', times: 1 },
      { command: 'd', times: 2 },
      { command: 's', times: 6 },
      { command: 'u', times: 3 }
    ]);
    expect(steps!.reduce((sum, step) => sum + step.times, 0)).toBe(15);
    expect(parseMacro('2ne')).toEqual([{ command: 'ne', times: 2 }]);
    expect(parseMacro('1d')).toEqual([{ command: 'd', times: 1 }]);
  });

  it('leaves one command with no directive in it to be sent as typed', () => {
    expect(parseMacro('look')).toBeNull();
    expect(parseMacro('buy 2 torch')).toBeNull();
    expect(parseMacro('say hi, all')).toBeNull();
    // A menu answer is a number and nothing else.
    expect(parseMacro('2')).toBeNull();
  });

  it('keeps a comma that is not between counted commands', () => {
    expect(parseMacro('say hi, all;n')).toEqual([
      { command: 'say hi, all', times: 1 },
      { command: 'n', times: 1 }
    ]);
    expect(parseMacro('2d,s;n')).toEqual([
      { command: '2d,s', times: 1 },
      { command: 'n', times: 1 }
    ]);
  });

  it('does not read a zero or an unsafe count as a repeat', () => {
    expect(parseMacro('0d;n')?.[0]).toEqual({ command: '0d', times: 1 });
    expect(parseMacro('99999999999999999999s;n')?.[0]).toEqual({
      command: '99999999999999999999s',
      times: 1
    });
  });

  /* Reviewer's find: `;D` split off a gossip is `D`, which walks down. */
  it('keeps a wink in the text, on any line and on speech', () => {
    expect(parseMacro('gos lol ;D')).toBeNull();
    expect(parseMacro('.see you;)')).toBeNull();
    expect(parseMacro('gos gg ;-( bye')).toBeNull();
    expect(parseMacro('get torch ;)')).toBeNull();
    // Off a channel a letter after `;` is a command: `d` walks down.
    expect(parseMacro('n;d')).toEqual([
      { command: 'n', times: 1 },
      { command: 'd', times: 1 }
    ]);
  });

  // User, 2026-10-17: a line that opens on a channel splits like any other.
  it('splits a line that opens on a channel into speech and commands', () => {
    expect(parseMacro('.@do enter arch;enter arch;invite brak;/brak @do join rayz;par')).toEqual([
      { command: '.@do enter arch', times: 1 },
      { command: 'enter arch', times: 1 },
      { command: 'invite brak', times: 1 },
      { command: '/brak @do join rayz', times: 1 },
      { command: 'par', times: 1 }
    ]);
    expect(parseMacro('gos lol ;D;2n')).toEqual([
      { command: 'gos lol ;D', times: 1 },
      { command: 'n', times: 2 }
    ]);
    // A lowercase `d` after an announcement is a move.
    expect(parseMacro('.going down;d')).toHaveLength(2);
    // A word that only begins like a channel is a command like any other.
    expect(parseMacro('gossipers;n')).toHaveLength(2);
  });

  it('has nothing to send for a line of separators', () => {
    expect(parseMacro(';;')).toBeNull();
    expect(parseMacro('^M^M')).toBeNull();
  });

  /* Ray, 2026-12-14: MegaMUD's Enter written into a line. */
  it('splits on ^M as on ;, a trailing one included', () => {
    expect(parseMacro('enter portal^Mspit^M2a lich;n^M')).toEqual([
      { command: 'enter portal', times: 1 },
      { command: 'spit', times: 1 },
      { command: 'a lich', times: 2 },
      { command: 'n', times: 1 }
    ]);
    expect(parseMacro('spit^M')).toEqual([{ command: 'spit', times: 1 }]);
  });

  it('leaves the ^M in a piece that opens on a channel, for the reader to cut', () => {
    expect(parseMacro('/myrd @do enter portal^Mspit^Ma lich^M')).toBeNull();
    expect(parseMacro('n^M/myrd @do enter portal^Mspit;s')).toEqual([
      { command: 'n', times: 1 },
      { command: '/myrd @do enter portal^Mspit', times: 1 },
      { command: 's', times: 1 }
    ]);
  });
});

describe('the commands an @do asks for', () => {
  it('cuts at ^M, drops empty ones, and keeps a passed-on telepath whole', () => {
    expect(enteredCommands('enter portal^Mspit^Ma lich^M')).toEqual([
      'enter portal',
      'spit',
      'a lich'
    ]);
    expect(enteredCommands('say hi;)')).toEqual(['say hi;)']);
    expect(enteredCommands('n^M/brak @do e^Mw')).toEqual(['n', '/brak @do e^Mw']);
    expect(enteredCommands(' ^M ')).toEqual([]);
  });
});

// Todo 134: a macro's own text, a list's entries one a line.
describe('a macro’s lines', () => {
  it('reads a list one command an entry, never split on ;', () => {
    expect(macroLines('gos gg ;)\n\n 2s ')).toEqual([
      { command: 'gos gg ;)', times: 1 },
      { command: 's', times: 2 }
    ]);
    // Positive control: one line is split as the Talk box splits it.
    expect(macroLines('n;s')).toHaveLength(2);
    // An entry is still cut at MegaMUD's Enter.
    expect(macroLines('n^Ms\ngos gg ;)')).toEqual([
      { command: 'n', times: 1 },
      { command: 's', times: 1 },
      { command: 'gos gg ;)', times: 1 }
    ]);
    expect(macroLines('look')).toEqual([{ command: 'look', times: 1 }]);
    expect(macroLines('  ')).toEqual([]);
  });
});

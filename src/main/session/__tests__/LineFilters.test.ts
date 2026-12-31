import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { notesOf } from '../../app/copyMatch';
import { ChunkRead } from '../ChunkRead';
import { LineFilters } from '../LineFilters';
import { Paint } from '../Paint';
import { TerminalFeed } from '../TerminalFeed';
import { LineTokenizer, plainText, type FramedLine } from '../../net/LineTokenizer';
import { PROMPT_REPAINT } from '../../net/stream-quirks';
import { STATUS_LINE } from '../../parse/patterns';
import { DEFAULT_FILTERS, type LineFilter } from '../../../shared/filters';
import { DEFAULT_INTERNAL } from '../../../shared/internal';

const HOLD_MS = DEFAULT_INTERNAL.tuning.session.filterHoldMs;

// The bytes of the OCI capture `2026-12-11_19-06-22_soulrange`, t=17120 to 17541.
const PROMPT = '\x1b[0;36m[HP=\x1b[1;31m10\x1b[0;36m/MA=\x1b[1;36m2\x1b[0;36m]:';
const STARS = '\x1b[0;1;33m***\r\n';
const NOTICE =
  '\x1b[37mtnf-bbs.net \x1b[33m(\x1b[37mThe Noise Forest BBS\x1b[33m) \x1b[36mjust disconnected from WorldLink!\r\n';

/** The filters in front of a real tokenizer, feed and paint, composed as the session composes them. */
function reading(filters: readonly LineFilter[] = DEFAULT_FILTERS) {
  const read: string[] = [];
  const painted: string[] = [];
  const recorded: string[] = [];
  const decisions = new Set<string | undefined>();
  const tokenizer = new LineTokenizer();
  const feed: TerminalFeed = new TerminalFeed(
    {
      isQuiet: (word) => word === 'rm',
      isStatus: (plain) => STATUS_LINE.test(plain),
      now: () => Date.now()
    },
    (released) => paint.released(released)
  );
  const publish = (framed: FramedLine): void => {
    const plain = plainText(framed);
    read.push(plain);
    feed.line(framed.text, framed.terminator, plain, null);
  };
  const paint: Paint = new Paint(
    { tokenizer, feed, quietMs: 150 },
    {
      publish: (framed, at) => filter.line(framed, at),
      data: (chunk) => painted.push(chunk.text)
    }
  );
  const parts = { tokenizer, feed, paint };
  const filter: LineFilters = new LineFilters(parts, publish, (message, decision) => {
    recorded.push(message);
    decisions.add(decision);
  });
  filter.configure(filters);
  const chunk = new ChunkRead(
    { ...parts, feed: filter },
    {
      arrived: () => feed.arrived(),
      publish: (framed, at) => filter.line(framed, at),
      settle: () => {}
    }
  );
  return {
    filter,
    feed,
    read,
    recorded,
    decisions,
    write: (text: string) => chunk.read(text, 0),
    shown: () => painted.join('')
  };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('the WorldLink notice', () => {
  it('is neither painted nor read, and the prompt after it is drawn over the one before', () => {
    const session = reading();
    session.write(PROMPT);
    session.write(`${STARS}${NOTICE}${PROMPT_REPAINT}${PROMPT}`);
    session.write('\r\nYou hear movement to the north.\r\n');
    // Positive control: the line after the notice was read and painted.
    expect(session.read).toContain('You hear movement to the north.');
    expect(session.read).not.toContain('***');
    expect(session.read.join('\n')).not.toContain('WorldLink');
    expect(session.shown()).toBe(
      `${PROMPT}${PROMPT_REPAINT}${PROMPT}\r\nYou hear movement to the north.\r\n`
    );
  });

  it('is left out when it comes in pieces, the stars first and the notice cut in two', () => {
    const session = reading();
    session.write(PROMPT);
    session.write(`${STARS}${NOTICE.slice(0, 30)}`);
    // The tail waits with the held stars: painted, it would come out ahead of them.
    expect(session.shown()).toBe(PROMPT);
    session.write(`${NOTICE.slice(30)}${PROMPT_REPAINT}${PROMPT}`);
    expect(session.shown()).toBe(`${PROMPT}${PROMPT_REPAINT}${PROMPT}`);
    expect(session.read.join('\n')).not.toContain('WorldLink');
  });

  it('is left out when the stars were printed on the prompt row, which stays', () => {
    const session = reading();
    const glued = '\x1b[0;36m[HP=424/494,MA=84/84]:\x1b[0;1;33m***\r\n';
    session.write(`${glued}${NOTICE}${PROMPT_REPAINT}${PROMPT}`);
    expect(session.read[0]).toBe('[HP=424/494,MA=84/84]:***');
    expect(session.read.join('\n')).not.toContain('WorldLink');
    expect(session.shown()).toBe(`${glued}${PROMPT_REPAINT}${PROMPT}`);
  });
});

describe('what the activity log is told', () => {
  it('names the filter for each line left out, and says a held line that was shown', () => {
    const session = reading();
    session.write(`${STARS}${NOTICE}`);
    expect(notesOf(session.recorded, 'notices.session.filters.leftOut')).toHaveLength(2);
    expect([...session.decisions]).toEqual(['line-filtered']);
    expect(session.recorded.join('\n')).toContain('WorldLink');
    session.write(STARS);
    vi.advanceTimersByTime(HOLD_MS);
    expect(notesOf(session.recorded, 'notices.session.filters.heldShown')).toHaveLength(1);
  });
});

describe('a line held for the one under it', () => {
  it('is not the answer to a quiet command sent while it was held', () => {
    const session = reading();
    session.write(STARS);
    session.feed.sent('rm', 'automation');
    session.write('The sysop says hello.\r\n');
    // Positive control: the line that came after the command is its answer, and is withheld.
    expect(session.shown()).not.toContain('The sysop says hello.');
    expect(session.shown()).toBe(STARS);
  });

  it('is published in order, as it came, when the next line is something else', () => {
    const session = reading();
    session.write(`${STARS}The sysop says hello.\r\n`);
    expect(session.read).toEqual(['***', 'The sysop says hello.']);
    expect(session.shown()).toBe(`${STARS}The sysop says hello.\r\n`);
  });

  it('is published with the tail behind it once the hold runs out', () => {
    const session = reading();
    session.write(`${STARS}half a li`);
    expect(session.shown()).toBe('');
    vi.advanceTimersByTime(HOLD_MS - 1);
    expect(session.read).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(session.read).toEqual(['***']);
    expect(session.shown()).toBe(`${STARS}half a li`);
    session.write('ne\r\n');
    expect(session.shown()).toBe(`${STARS}half a line\r\n`);
  });

  it('holds the stars over stars one at a time', () => {
    const session = reading();
    session.write(`${STARS}${STARS}${NOTICE}after\r\n`);
    expect(session.read).toEqual(['***', 'after']);
    expect(session.shown()).toBe(`${STARS}after\r\n`);
  });

  it('is let go at a new connection', () => {
    const session = reading();
    session.write(STARS);
    session.filter.reset();
    vi.advanceTimersByTime(HOLD_MS);
    // Positive control: a line after the reset is read, and the held one never is.
    session.write('after\r\n');
    expect(session.read).toEqual(['after']);
  });
});

describe('the player’s own list', () => {
  it('filters nothing when it is empty or its filter is off', () => {
    for (const filters of [[], [{ ...DEFAULT_FILTERS[0]!, enabled: false }]]) {
      const session = reading(filters);
      session.write(`${STARS}${NOTICE}`);
      expect(session.shown()).toBe(`${STARS}${NOTICE}`);
      expect(session.read).toHaveLength(2);
    }
  });

  // The bytes and the cut of the OCI capture `2026-12-31_15-25-17_yang`, t=2241155.
  const LOGON: LineFilter = {
    name: 'Logon',
    enabled: true,
    line: '^>> .+ has just logged (on|off), \\d+ users? on-line',
    above: null
  };
  const BELL = '\x07\x1b[0m\r\n';
  const HEAD = '\x1b[1;35m>> \x1b[37mGrom \x1b[35mhas just logged off, \x1b[33m35 ';
  const REST = '\x1b[35musers on-line.\r\n';

  it('leaves out a line the realm sends in two packets, wherever it is cut', () => {
    const whole = `${HEAD}${REST}`;
    for (let cut = 1; cut < whole.length; cut += 1) {
      // An escape cut in two is kept back before the tokenizer (`stream-quirks.ts`).
      if (/\x1b(?:\[[\d;]*)?$/.test(whole.slice(0, cut))) continue;
      const session = reading([LOGON]);
      session.write(PROMPT);
      session.write(`${BELL}${whole.slice(0, cut)}`);
      session.write(`${whole.slice(cut)}after\r\n`);
      expect(session.shown(), `cut at ${cut}`).toBe(`${PROMPT}${BELL}after\r\n`);
      expect(session.read.at(-1)).toBe('after');
    }
  });

  it('takes the empty prompt row with it when the line above is blank', () => {
    const session = reading([{ ...LOGON, above: '^$' }]);
    session.write(PROMPT);
    session.write(`${BELL}${HEAD}`);
    session.write(`${REST}${PROMPT_REPAINT}${PROMPT}`);
    expect(session.shown()).toBe(`${PROMPT}${PROMPT_REPAINT}${PROMPT}`);
  });

  it('paints a cut line at once when no filter could take it, and a prompt or an echo always', () => {
    const session = reading([LOGON, ...DEFAULT_FILTERS]);
    session.write('The sky ');
    expect(session.shown()).toBe('The sky ');
    session.write('darkens.\r\nEnter your name:');
    expect(session.shown()).toBe('The sky darkens.\r\nEnter your name:');
    session.write(`\r\n${PROMPT}`);
    const before = session.shown();
    session.write('>');
    expect(session.shown()).toBe(`${before}>`);
  });

  it('paints a line that began like a filtered one once the realm goes quiet', () => {
    const session = reading([LOGON]);
    session.write('>> Grom');
    expect(session.shown()).toBe('');
    vi.advanceTimersByTime(DEFAULT_INTERNAL.tuning.session.sentenceHoldMs);
    expect(session.shown()).toBe('>> Grom');
  });

  it('paints a line that keeps growing once it has waited long enough', () => {
    const session = reading();
    session.write('Loading');
    // Positive control: one word could be the start of the notice, so it waits.
    expect(session.shown()).toBe('');
    vi.advanceTimersByTime(500);
    session.write('.');
    vi.advanceTimersByTime(500);
    session.write('.');
    expect(session.shown()).toBe('Loading..');
  });

  it('paints what is typed after a prompt that is still on the console', () => {
    const session = reading([{ ...LOGON, line: 'has just logged' }]);
    session.write('Enter your name:');
    session.write('g');
    expect(session.shown()).toBe('Enter your name:g');
  });

  it('keeps a quiet command open past a prompt that began before it was sent', () => {
    const session = reading();
    session.write('\x1b[0;36m');
    session.feed.sent('rm', 'automation');
    session.write('[HP=10/MA=2]:');
    session.write('\r\nLocation: 1,2\r\n');
    // Positive control: the line was read, as the answer it is.
    expect(session.read).toContain('Location: 1,2');
    expect(session.shown()).not.toContain('Location');
  });

  it('finishes a line whose head was already painted, and still does not read it', () => {
    const session = reading([
      { name: 'sky', enabled: true, line: '^The sky darkens\\.$', above: null }
    ]);
    session.write(PROMPT);
    session.write('The sky ');
    session.write('darkens.\r\nafter\r\n');
    expect(session.shown()).toBe(`${PROMPT}The sky darkens.\r\nafter\r\n`);
    expect(session.read.at(-1)).toBe('after');
    expect(session.read.join('\n')).not.toContain('darkens');
  });

  it('is taken up by a line already held when it changes', () => {
    const session = reading();
    session.write(STARS);
    session.filter.configure([]);
    session.write(NOTICE);
    expect(session.read).toHaveLength(2);
    expect(session.shown()).toBe(`${STARS}${NOTICE}`);
  });
});

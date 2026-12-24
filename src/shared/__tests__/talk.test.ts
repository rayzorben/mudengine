import { describe, expect, it } from 'vitest';

import { domainOf, type Block, type BlockType } from '../blocks';
import {
  addressedTo,
  channelPrefix,
  compose,
  DEFAULT_TALK_LAYOUT,
  DEFAULT_TALK_STAMP,
  formatTalkStamp,
  isTalkLayout,
  isTalkStamp,
  prefixOf,
  splitOntoChannel,
  talkChannel,
  talkOf,
  TALK_CHANNELS,
  TALK_LAYOUTS,
  TALK_PRESENCE_TYPES,
  TALK_STAMPS
} from '../talk';

const gossip = TALK_CHANNELS[0]!;
const broadcast = talkChannel('br');

describe('what a typed line means on a channel', () => {
  it('prefixes the channel showing', () => {
    expect(compose('anyone selling a rope?', gossip)).toEqual({
      command: 'gos anyone selling a rope?',
      channel: gossip
    });
  });

  /*
   * The behaviour the whole thing is for: type a channel word and it switches,
   * and the line goes as typed — so the *next* line goes there too without
   * being told again.
   */
  it('switches when the line starts with a channel, and sends it unchanged', () => {
    expect(compose('br yo', gossip)).toEqual({ command: 'br yo', channel: broadcast });
    expect(compose('auc halberd', gossip)?.channel.word).toBe('auc');
    expect(compose('gb on my way', gossip)?.channel.word).toBe('gb');
  });

  /*
   * The spellings come from the server's own table rather than a list written
   * beside this, so every abbreviation it accepts is accepted here for the same
   * reason — including the ones no rule would produce: `Broadgang` answers to
   * both `bg` and `gb`, which share no prefix.
   */
  it('knows every spelling the realm knows', () => {
    for (const typed of ['gossip', 'goss', 'gossi']) {
      expect(compose(`${typed} hi`, broadcast)?.channel.word).toBe('gos');
    }
    for (const typed of ['bg', 'gb', 'broadgang']) {
      expect(compose(`${typed} hi`, gossip)?.channel.word).toBe('gb');
    }
  });

  /*
   * And a command that is *not* a channel is prefixed like anything else. This
   * box is the Talk card's, not a second command line — the terminal is the
   * command line, and a box that sometimes typed into the game and sometimes
   * into a channel would be one nobody could predict.
   */
  it('does not treat every command as a channel', () => {
    expect(compose('who is around', gossip)?.command).toBe('gos who is around');
    expect(compose('l', gossip)?.command).toBe('gos l');
  });

  it('sends nothing for an empty line', () => {
    expect(compose('   ', gossip)).toBeNull();
    expect(compose('', gossip)).toBeNull();
  });

  it('trims, so a stray space does not go out as part of the message', () => {
    expect(compose('  hi  ', gossip)?.command).toBe('gos hi');
  });
});

describe('the channel a stored preference names', () => {
  it('takes one it recognises', () => {
    expect(talkChannel('auc').label).toBe('auction');
  });

  /* A value from an older build must not leave the picker sending nothing. */
  it('falls back to gossip for anything else', () => {
    expect(talkChannel('telepath')).toBe(gossip);
    expect(talkChannel(null)).toBe(gossip);
    expect(talkChannel(undefined)).toBe(gossip);
  });

  /*
   * There is still **no `say` command and no `yell` command** in `Commands.cs`,
   * and `You say "..."` is also what the server does with a command it does not
   * recognise — so an entry spelled `say` would be a button for broadcasting
   * typos to the room. The realm names both channels with a sigil instead, and
   * the sigils are captured (2026-08-27), not inferred.
   */
  it('names the room channels by their sigils, never by a word', () => {
    expect(TALK_CHANNELS.some((channel) => ['say', 'yell'].includes(channel.word))).toBe(false);
    expect(talkChannel('.').label).toBe('say');
    expect(talkChannel('"').label).toBe('yell');
  });
});

describe('what goes in front of the message', () => {
  /*
   * A space in the wrong one of the two is silent: `. hi` says something with
   * a leading space, and `gosHi` is not a command at all.
   */
  it('spaces a word and does not space a sigil', () => {
    expect(prefixOf(talkChannel('gos'))).toBe('gos ');
    expect(prefixOf(talkChannel('.'))).toBe('.');
    expect(prefixOf(talkChannel('"'))).toBe('"');
    expect(prefixOf(addressedTo('/', 'Soul'))).toBe('/Soul ');
  });
});

/*
 * The four the realm gives punctuation rather than a word. None of them is in
 * `Commands.cs`, so every one used to fall through to the prefixing below and
 * go out as the literal text `gos .hi` — gossiping the sigil to the realm
 * instead of saying anything to the room. Captured 2026-08-27.
 */
describe('the channels the realm names with a sigil', () => {
  it('says to the room, and moves the picker there', () => {
    const said = compose('.hi', gossip);
    expect(said).toEqual({ command: '.hi', channel: talkChannel('.') });
  });

  it('yells to the rooms around it', () => {
    expect(compose('"hi', gossip)).toEqual({ command: '"hi', channel: talkChannel('"') });
  });

  /* The sigil takes the message immediately: a space would go out as part of it. */
  it('keeps no space between the sigil and what is said', () => {
    expect(compose('. hi there', gossip)?.command).toBe('.hi there');
    expect(compose('"  hi there', gossip)?.command).toBe('"hi there');
  });

  it('stays on the channel it was pointed at', () => {
    expect(compose('hi', talkChannel('.'))?.command).toBe('.hi');
    expect(compose('hi', talkChannel('"'))?.command).toBe('"hi');
  });

  it('sends nothing for a bare sigil', () => {
    expect(compose('.', gossip)).toBeNull();
    expect(compose('"   ', gossip)).toBeNull();
  });
});

describe('the channels that address one person', () => {
  it('telepaths, and holds the address so a reply needs no retyping', () => {
    const said = compose('/soul hi', gossip);
    expect(said?.command).toBe('/soul hi');
    expect(said?.channel).toEqual(addressedTo('/', 'soul'));
    expect(compose('are you there', said!.channel)?.command).toBe('/soul are you there');
  });

  it('directs a say at one person in the room', () => {
    const said = compose('>Soul hi', gossip);
    expect(said?.command).toBe('>Soul hi');
    expect(said?.channel.word).toBe('>Soul');
  });

  /*
   * The server resolves and capitalises the name in its own receipt. Guessing
   * the capitalisation here would be guessing at somebody's name.
   */
  it('keeps the name as it was typed', () => {
    expect(compose('/soul hi', gossip)?.channel.label).toBe('/soul');
  });

  /*
   * `/Soul` names somebody to talk to and says nothing to them. The picker
   * moves; nothing goes out, because the server's answer to that is a scolding
   * that costs a command.
   */
  it('points the picker at somebody without sending anything', () => {
    const said = compose('/Soul', gossip);
    expect(said?.command).toBeNull();
    expect(said?.channel.word).toBe('/Soul');
  });

  /* A sigil addressing nobody is not an address, and is prefixed like any text. */
  it('does not treat a bare sigil as an address', () => {
    expect(compose('/ 25', gossip)?.command).toBe('gos / 25');
    expect(compose('>', gossip)?.command).toBe('gos >');
  });

  /* Naming a channel still switches away, from an address like from anywhere. */
  it('leaves the address when a channel word is typed', () => {
    expect(compose('gos hello all', addressedTo('/', 'Soul'))).toEqual({
      command: 'gos hello all',
      channel: gossip
    });
  });
});

describe('actions and joining', () => {
  it('sends an action verbatim, on no channel, and only the realm’s own list', () => {
    expect(compose('dance', talkChannel('gos'))?.command).toBe('dance');
    expect(compose('spit Rend', talkChannel('gos'))?.command).toBe('spit Rend');
    expect(compose('dance', talkChannel('gos'))?.channel.word).toBe('gos');
    expect(compose('who is around', talkChannel('gos'))?.command).toBe('gos who is around');
  });

  it('follows a join onto the broadcast channel', () => {
    const said = compose('join 1234', talkChannel('gos'));
    expect(said?.command).toBe('join 1234');
    expect(said?.channel.word).toBe('br');
  });

  it('still prefixes ordinary words, which are not commands', () => {
    expect(compose('hello there', talkChannel('gos'))?.command).toBe('gos hello there');
  });
});

describe('the dash shortcut', () => {
  it('broadcasts a line beginning with a dash, with or without a space', () => {
    expect(compose('-hi', talkChannel('gos'))).toEqual({
      command: 'br hi',
      channel: talkChannel('br')
    });
    expect(compose('- hi there', talkChannel('gos'))?.command).toBe('br hi there');
    expect(compose('-', talkChannel('gos'))).toBeNull();
  });
});

/*
 * Local time and written out by hand rather than handed to `Intl`: the formats
 * are a closed union this client chose, and `Intl`'s output varies by ICU
 * build, which would make the card's appearance depend on which Electron was
 * packaged. The moments below are built with the local constructor for the
 * same reason the formatter reads local fields -- a conversation happened at
 * the time the person reading it was sitting there.
 */
describe('the time beside a line', () => {
  const evening = new Date(2026, 7, 20, 19, 35, 2).getTime();
  const morning = new Date(2026, 7, 20, 7, 5, 9).getTime();

  it('writes the shape the request asked for', () => {
    expect(formatTalkStamp(evening, 'date-time-12')).toBe('8/20/2026 7:35PM');
  });

  it('writes each of the other four', () => {
    expect(formatTalkStamp(evening, 'date-time-24')).toBe('2026-08-20 19:35');
    expect(formatTalkStamp(evening, 'time-12')).toBe('7:35PM');
    expect(formatTalkStamp(evening, 'time-24')).toBe('19:35');
    expect(formatTalkStamp(evening, 'time-24-seconds')).toBe('19:35:02');
  });

  it('pads the 24-hour clock and does not pad the 12-hour one', () => {
    expect(formatTalkStamp(morning, 'time-24')).toBe('07:05');
    expect(formatTalkStamp(morning, 'time-12')).toBe('7:05AM');
  });

  /* The one case a bare modulo gets wrong, in both directions. */
  it('calls midnight and noon twelve, never zero', () => {
    expect(formatTalkStamp(new Date(2026, 0, 1, 0, 4).getTime(), 'time-12')).toBe('12:04AM');
    expect(formatTalkStamp(new Date(2026, 0, 1, 12, 4).getTime(), 'time-12')).toBe('12:04PM');
  });

  /*
   * The two halves of a closed union move together: every format the type
   * declares is one the formatter answers, or a stored choice would render as
   * nothing at all.
   */
  it('answers for every format the union declares', () => {
    for (const format of TALK_STAMPS) {
      expect(formatTalkStamp(evening, format).length).toBeGreaterThan(0);
    }
    expect(TALK_STAMPS).toContain(DEFAULT_TALK_STAMP);
  });

  it('refuses a value that is not one of them, so a stale store falls back', () => {
    expect(isTalkStamp('date-time-12')).toBe(true);
    expect(isTalkStamp('rfc2822')).toBe(false);
    expect(isTalkStamp(null)).toBe(false);
  });
});

describe('how a line is arranged', () => {
  it('ships condensed and aligned, as festus has it', () => {
    expect(DEFAULT_TALK_LAYOUT).toBe('condensed-aligned');
    expect(TALK_LAYOUTS).toContain(DEFAULT_TALK_LAYOUT);
  });

  it('refuses a layout this build cannot draw', () => {
    expect(isTalkLayout('condensed-aligned')).toBe(true);
    expect(isTalkLayout('columns')).toBe(false);
    expect(isTalkLayout(7)).toBe(false);
  });
});

describe('what the Talk card carries', () => {
  const read = (type: BlockType, groups: Record<string, string> = {}): Block => ({
    seq: 1,
    at: 1,
    type,
    domain: domainOf(type),
    groups,
    text: '',
    terminator: 'newline',
    confidence: 0.8
  });

  it('takes everything said, whatever channel it was said on', () => {
    for (const type of ['conversation-gossip', 'conversation-telepath'] as const) {
      const block = read(type);
      expect(talkOf(block), type).toBe(block);
    }
  });

  // Brackle, 2026-12-24: `lol` typed bare was heard by Festus and missing from Brackle's own card.
  it('takes a line the server had no command for as the say it was', () => {
    const block = read('command-not-understood', { message: 'lol' });
    expect(talkOf(block)).toEqual({
      ...block,
      type: 'conversation-local',
      domain: 'conversation'
    });
    expect(block.type).toBe('command-not-understood');
  });

  /*
   * The three stay `presence`, because the roster is maintained off them. The
   * card's membership is a second question about the same fact, which is why
   * it is asked by a predicate rather than by moving them.
   */
  it("takes the realm's comings and goings without re-domaining them", () => {
    for (const type of TALK_PRESENCE_TYPES) {
      const block = read(type);
      expect(block.domain, type).toBe('presence');
      expect(talkOf(block), type).toBe(block);
    }
  });

  it('leaves the rest of the stream alone', () => {
    for (const type of ['player-arrives-room', 'mob-hits', 'room-name', 'command-ignored'] as const)
      expect(talkOf(read(type)), type).toBeNull();
  });
});

/*
 * A multi-line paste, onto the channel the player has already named (todo 03).
 *
 * The realm's input line cannot know a paste happened: `-` plus three pasted
 * lines reached it as `-a`, then `b`, then `c` -- one broadcast and two bare
 * commands said out loud in the room. The half-line already on the wire is the
 * only thing that knows a channel was named.
 */
describe('the channel a half-typed line has already named', () => {
  it('reads a sigil, with or without a space after it', () => {
    expect(channelPrefix('-')).toBe('-');
    expect(channelPrefix('- ')).toBe('-');
    expect(channelPrefix('.')).toBe('.');
    expect(channelPrefix('"')).toBe('"');
    expect(channelPrefix("'")).toBe("'");
  });

  it('reads a command channel, and requires the space after it', () => {
    expect(channelPrefix('gos ')).toBe('gos ');
    expect(channelPrefix('br hello')).toBe('br ');
    expect(channelPrefix('gb ')).toBe('gb ');
    expect(channelPrefix('auc ')).toBe('auc ');
    // Still being typed: `gossipers` is not a channel, and claiming `gos`
    // here would break a pasted word into lines of `gos `.
    expect(channelPrefix('gos')).toBeNull();
  });

  it('keeps the name in an addressed channel, and refuses a bare sigil', () => {
    expect(channelPrefix('>Soul ')).toBe('>Soul ');
    expect(channelPrefix('/Soul hi')).toBe('/Soul ');
    // Addresses nobody; the paste is left exactly as it was.
    expect(channelPrefix('>')).toBeNull();
    expect(channelPrefix('/')).toBeNull();
  });

  /*
   * A sigil claims the line whatever follows it, which is the server's own
   * reading: `CommManager.CheckCommandForComm` runs before the command table,
   * so `.get all` is already said out loud rather than picking anything up.
   * Agreeing with it here is not a guess (raised in review).
   */
  it('claims a sigil line whatever follows it, as the server does', () => {
    expect(channelPrefix('.get all')).toBe('.');
    expect(channelPrefix('-who')).toBe('-');
  });

  it('says nothing about an ordinary command', () => {
    expect(channelPrefix('get all ')).toBeNull();
    expect(channelPrefix('')).toBeNull();
    expect(channelPrefix('who ')).toBeNull();
  });
});

describe('a pasted run split onto that channel', () => {
  it('puts every line on the channel, each terminated', () => {
    expect(splitOntoChannel('-', 'a\nb\nc')).toBe('a\r-b\r-c\r');
  });

  /* The prefix is already on the wire, so the first line carries none. */
  it('leaves the first line to finish the one already begun', () => {
    expect(splitOntoChannel('gos ', 'hello\nthere')).toBe('hello\rgos there\r');
  });

  it('keeps the name an addressed channel needs', () => {
    expect(splitOntoChannel('>Soul ', 'one\ntwo')).toBe('one\r>Soul two\r');
  });

  /*
   * A paragraph break would otherwise buy `You have to broadcast something!`
   * per blank line, out of the same budget walking and fighting spend from.
   */
  it('drops the blank lines rather than broadcasting nothing', () => {
    expect(splitOntoChannel('-', 'a\n\n\nb')).toBe('a\r-b\r');
  });

  it('normalises whichever line ending the clipboard carried', () => {
    expect(splitOntoChannel('-', 'a\r\nb')).toBe('a\r-b\r');
    expect(splitOntoChannel('-', 'a\rb')).toBe('a\r-b\r');
  });

  it('turns the tabs between a copied table cells into one space', () => {
    expect(splitOntoChannel('gb ', 'a\tb\nc\t\td')).toBe('a b\rgb c d\r');
  });

  /* Every ordinary keystroke, and every paste that needs nothing done to it. */
  it('answers null where there is nothing to change', () => {
    expect(splitOntoChannel('-', 'a')).toBeNull();
    expect(splitOntoChannel('-', 'a\r')).toBeNull();
    expect(splitOntoChannel('get all ', 'a\nb')).toBeNull();
    expect(splitOntoChannel('', 'a\nb')).toBeNull();
    // Nothing but blank lines after the first: the paste stands as it was.
    expect(splitOntoChannel('-', 'a\n\n')).toBeNull();
  });
});

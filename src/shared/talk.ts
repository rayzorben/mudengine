/**
 * Which channel a line of chat goes out on.
 *
 * The Talk card's composer sends **verbatim** — the realm's own vocabulary is
 * the vocabulary, and a client that rewrote it would be a second thing to keep
 * in step with a command table it does not own. That is right and it is also
 * the whole ergonomic problem: every line has to start with `gos`, and a
 * conversation is not one line. Nobody types `gos` forty times.
 *
 * So the composer *can* carry a channel — `CardSettings.talkChannels`, in the
 * card's own gear and **off**. Turned on, this decides what a typed line means
 * next to it:
 *
 * - **Type a channel word and it switches**, and the line goes as typed.
 *   `br yo` broadcasts, and the picker moves to broadcast, so the next line
 *   goes there too without being told again. That is the behaviour asked for:
 *   *"it will continue to send to that channel until and unless they change the
 *   dropdown or type `auc`, `gos`, `br`, `gb`."*
 * - **Type anything else and it is prefixed** with the channel showing.
 *
 * The words are not a list written here. They come from the server's own
 * command table (`./commands.ts`, extracted from `Commands.cs`), so `gossi`,
 * `broadca` and `gb` are recognised for the same reason the server recognises
 * them, and a derivative that accepts different spellings is answered by
 * changing the table rather than this.
 *
 * ## Not every channel is a command word
 *
 * Four of them are punctuation, and none of them is in `Commands.cs` at all —
 * which is why this module used to prefix all four with `gos` and gossip the
 * sigil. Captured live 2026-08-27:
 *
 * ```
 * [HP=101/KAI=5]:.hi
 * You say "hi"
 * [HP=101/KAI=5]:"hi
 * You yell "hi"
 * [HP=101/KAI=5]:>soul hi
 * [HP=101/KAI=5]:--- Message Directed to Soul ---
 * [HP=101/KAI=5]:/soul hi
 * --- Telepath Sent to Soul ---
 * ```
 *
 * `.` and `"` take the message immediately, with no space, and address nobody:
 * they are ordinary picker entries. `/` and `>` take **a name first**, so they
 * are a prefix *plus somebody to pick* — which is why they are not in the
 * picker's fixed list and are reached by typing the address instead. Once
 * typed, the picker holds `/Soul` and the next line goes there without the
 * address being retyped, which is the same bargain `br` already makes.
 *
 * Dependency-free, and pure: the composer is a renderer surface and the
 * decision is where the tests are.
 */
import type { Block, BlockType } from './blocks';
import { commandOf, type CommandName } from './commands';
import { twoDigits } from './values';

/** What every channel has: what the realm knows it by, and a name to read. */
interface Named {
  /** What the realm addresses it by, and what a stored choice names. */
  word: string;
  /** What the picker calls it. */
  label: string;
}

/** A channel the realm gives a command word. The message follows a space. */
export interface TalkCommandChannel extends Named {
  kind: 'command';
  /** The `CommandName` any accepted spelling of it resolves to. */
  command: CommandName;
}

/**
 * A channel the realm gives a sigil. The message follows it immediately.
 *
 * `.hi` and `"hi`, not `. hi` — captured, and the space would go out as part
 * of what is said.
 */
export interface TalkSigilChannel extends Named {
  kind: 'sigil';
}

/**
 * A channel addressed to one person: the sigil, their name, then the message.
 *
 * Built from what was typed rather than listed, because the name is the half
 * that cannot be shipped. The name is kept in the spelling it was typed in —
 * the server resolves and capitalises it in its own receipt, and a client that
 * guessed the capitalisation would be guessing at somebody's name.
 */
export interface TalkAddressedChannel extends Named {
  kind: 'addressed';
}

/** A channel the composer can be pointed at. */
export type TalkChannel = TalkCommandChannel | TalkSigilChannel | TalkAddressedChannel;

/**
 * The channels a line can simply be prefixed onto.
 *
 * `say` and `yell` are here under their sigils, which are the only names the
 * realm has for them: there is **no `say` command and no `yell` command** in
 * `Commands.cs`, and `You say "..."` is also what the server does with a
 * command it does not recognise. The sigil is not a guess at one — it is what
 * the wire answered on 2026-08-27.
 *
 * Telepath and direct are deliberately absent: they address somebody, so an
 * entry for either would need a second picker beside it, which is a control
 * that does not fit the row. They are reached by typing the address, and the
 * picker holds the one that was typed for as long as the conversation lasts.
 */
export const TALK_CHANNELS: readonly TalkChannel[] = [
  { kind: 'command', word: 'gos', label: 'gossip', command: 'Gossip' },
  { kind: 'command', word: 'br', label: 'broadcast', command: 'Broadcast' },
  { kind: 'command', word: 'gb', label: 'gang', command: 'Broadgang' },
  { kind: 'command', word: 'auc', label: 'auction', command: 'Auction' },
  { kind: 'sigil', word: '.', label: 'say' },
  { kind: 'sigil', word: '"', label: 'yell' }
];

/**
 * The realm's emotes, exactly as `actions` lists them on the test realm
 * (captured 2026-08-26). An action typed into the Talk box is sent as itself.
 */
export const ACTIONS: ReadonlySet<string> = new Set(
  'bearhug bleed blink blush bow burp cackle caress cheer chuckle clap comfort cough cuff curtsy dance egrin elaugh embrace flex frown gasp giggle girn glare greet grin groan growl grumble handshake highfive howl hug hum jump kiss laugh moan nod nudge pinch pout shake shrug sigh slap smack smile smirk smooch sneeze snicker sniff sob spit squeeze tease tickle wave whimper whistle wink yawn'.split(
    ' '
  )
);

/** The channel a stored preference names, or gossip. */
export function talkChannel(word: string | null | undefined): TalkChannel {
  return TALK_CHANNELS.find((channel) => channel.word === word) ?? TALK_CHANNELS[0]!;
}

/** The channel that speaks to one person: `/Soul`, `>Soul`. */
export function addressedTo(sigil: string, name: string): TalkAddressedChannel {
  return { kind: 'addressed', word: `${sigil}${name}`, label: `${sigil}${name}` };
}

/**
 * What goes in front of a message on a channel.
 *
 * A sigil takes the message immediately; everything else takes a space. This
 * is the one place that difference is spelled, because a space put in the
 * wrong one of the two is silent — `. hi` says something with a leading space
 * and `gosHi` is not a command.
 */
export function prefixOf(channel: TalkChannel): string {
  return channel.kind === 'sigil' ? channel.word : `${channel.word} `;
}

export interface Said {
  /**
   * What to send, verbatim, or `null` where only the picker moves.
   *
   * `/Soul` on its own is somebody to talk *to* and nothing to say to them.
   * Sending it earns `You have to telepath something!` and spends from the
   * command budget walking and fighting spend from; moving the picker is what
   * was actually asked for.
   */
  command: string | null;
  /** The channel the composer should be showing afterwards. */
  channel: TalkChannel;
}

/**
 * What a typed line means on a given channel, or `null` for nothing at all.
 *
 * A line whose first word is a channel switches to it and is sent unchanged —
 * including the word, because the server needs it. Everything else is prefixed.
 *
 * Reached only where the card is carrying a channel: with none, the composer
 * sends the line itself and asks nothing.
 */
export function compose(typed: string, showing: TalkChannel): Said | null {
  const line = typed.trim();
  if (line.length === 0) return null;

  /*
   * `-hi` and `- hi` broadcast: the one-character shortcut for the channel a
   * person reaches for most, and the picker follows it.
   */
  const dashed = /^-\s*(.*)$/.exec(line);
  if (dashed) {
    const rest = (dashed[1] ?? '').trim();
    return rest.length > 0 ? { command: `br ${rest}`, channel: talkChannel('br') } : null;
  }

  /*
   * The room and the rooms around it. Ahead of the command table because a
   * sigil is not a word and `commandOf` would never claim it — but also ahead
   * of the prefixing below, which is what used to gossip `.hi` as the literal
   * text `gos .hi`.
   */
  const spoken = /^([."])\s*(.*)$/.exec(line);
  if (spoken) {
    const channel = talkChannel(spoken[1]!);
    const rest = spoken[2]!.trim();
    return rest.length > 0 ? { command: `${channel.word}${rest}`, channel } : null;
  }

  /*
   * `/Soul hi` telepaths and `>Soul hi` says it to one person in the room. The
   * name is required — a bare `/` addresses nobody and is prefixed like any
   * other text — and a name with nothing after it points the picker without
   * sending anything.
   */
  const address = /^([/>])\s*([A-Za-z][\w'-]*)\s*(.*)$/.exec(line);
  if (address) {
    const channel = addressedTo(address[1]!, address[2]!);
    const rest = address[3]!.trim();
    return { command: rest.length > 0 ? `${channel.word} ${rest}` : null, channel };
  }

  const named = commandOf(line);
  const switched = TALK_CHANNELS.find(
    (channel) => channel.kind === 'command' && channel.command === named
  );
  if (switched) return { command: line, channel: switched };

  /*
   * `join 1234` is the realm's way onto a broadcast channel; once joined, the
   * next line belongs there, so the picker follows it.
   */
  if (named === 'Join' && /^\S+\s+\d+$/.test(line)) {
    return { command: line, channel: talkChannel('br') };
  }
  /*
   * An action — `dance`, `spit Rend` — is not a message and goes out verbatim,
   * on no channel: prefixed with `gos` it would be *said* rather than done.
   * Only the realm's own list qualifies (`ACTIONS`, captured from `actions`),
   * never any command: `who is around` typed into the Talk box is a question
   * for the channel, not a `who`.
   */
  const first = line.split(/\s+/)[0]?.toLowerCase() ?? '';
  if (ACTIONS.has(first)) return { command: line, channel: showing };

  return { command: `${prefixOf(showing)}${line}`, channel: showing };
}

/* ------------------------------------------------- what the card carries */

/**
 * The realm's own comings and goings, which the Talk card carries beside what
 * was said.
 *
 * They are `presence`, not `conversation`, and they stay that way: the roster
 * is maintained off these three and re-domaining them to get them into the
 * card would move a fact to suit one reader. So the card's membership is its
 * own question, asked here — one predicate both the live feed and the log on
 * disk read, because a line the card shows and the log does not is a backlog
 * that disagrees with the session that produced it.
 */
export const TALK_PRESENCE_TYPES: readonly BlockType[] = [
  'player-enters',
  'player-exits',
  'player-disconnects'
];

/**
 * What a talk line says: the words bound into this character's own receipt
 * (`sent`, `Classifier.bindReceipt`), or what somebody else said, or `null`
 * for a line with neither (a presence line, an unbound receipt).
 */
export function saidOf(block: Pick<Block, 'groups'>): string | null {
  return block.groups['sent'] ?? block.groups['message'] ?? null;
}

/**
 * The block as the Talk card and its log carry it, or `null` for one they do not.
 *
 * The server says a line it has no command for out loud, so a bare `lol` is
 * answered `You say "lol"` and read as `command-not-understood`: the tracker
 * and the vocabulary need to know the command did nothing. The room heard it,
 * so the card carries it as the say it was. Brackle's own lines were missing
 * from their card while Festus's card had them (2026-12-24).
 */
export function talkOf(block: Block): Block | null {
  if (block.type === 'command-not-understood')
    return { ...block, type: 'conversation-local', domain: 'conversation' };
  return block.domain === 'conversation' || TALK_PRESENCE_TYPES.includes(block.type) ? block : null;
}

/* ------------------------------------------------------ how a line is drawn */

/**
 * How the Talk card writes the time beside a line.
 *
 * **The time is always recorded**, whatever this says: `Block.at` is stamped by
 * the classifier and `TalkLog` writes the whole block, so the conversation log
 * on disk carries it for every line whether or not the card draws it. This is
 * only about the card, which is why it is a card setting rather than an option
 * in the character's own file.
 *
 * A closed union with a formatter beside it, in the shape this codebase keeps
 * them: the settings popup offers exactly these and the card renders exactly
 * these, so a stored value the formatter cannot read is impossible rather than
 * merely unlikely.
 *
 * The dropdown shows each option **as itself** — the current time formatted
 * that way — rather than a translated name for it. A row reading
 * `8/20/2026 7:35PM` says everything a label could and is right in every
 * language, and it is the same reasoning that keeps a theme's own name out of
 * the dictionary.
 */
export const TALK_STAMPS = [
  'date-time-12',
  'date-time-24',
  'time-12',
  'time-24',
  'time-24-seconds'
] as const;

export type TalkStamp = (typeof TALK_STAMPS)[number];

/** The shipped answer: the shape the request asked for, `8/20/2026 7:35PM`. */
export const DEFAULT_TALK_STAMP: TalkStamp = 'date-time-12';

/** Whether a value out of a store is a format this build can draw. */
export function isTalkStamp(value: unknown): value is TalkStamp {
  return typeof value === 'string' && (TALK_STAMPS as readonly string[]).includes(value);
}

/**
 * One moment, in the format asked for. Local time, and pure.
 *
 * Written out rather than handed to `Intl.DateTimeFormat`, for two reasons.
 * The formats are a **closed union this client chose** — a player picking
 * `19:35` wants that on every machine, not whatever their locale's short time
 * happens to be — and `Intl`'s output varies by ICU build, which would make
 * the card's appearance depend on which Electron was packaged. The one thing
 * that stays the machine's is the *zone*: a conversation happened at the time
 * the person reading it was sitting there.
 */
export function formatTalkStamp(at: number, format: TalkStamp): string {
  const when = new Date(at);
  const date24 = `${when.getFullYear()}-${twoDigits(when.getMonth() + 1)}-${twoDigits(when.getDate())}`;
  const date12 = `${when.getMonth() + 1}/${when.getDate()}/${when.getFullYear()}`;
  const hours = when.getHours();
  const minutes = twoDigits(when.getMinutes());
  // 12-hour clock: midnight and noon are 12, never 0, which is the one case a
  // modulo alone gets wrong.
  const hour12 = hours % 12 === 0 ? 12 : hours % 12;
  const suffix = hours < 12 ? 'AM' : 'PM';
  const clock12 = `${hour12}:${minutes}${suffix}`;
  const clock24 = `${twoDigits(hours)}:${minutes}`;

  switch (format) {
    case 'date-time-12':
      return `${date12} ${clock12}`;
    case 'date-time-24':
      return `${date24} ${clock24}`;
    case 'time-12':
      return clock12;
    case 'time-24':
      return clock24;
    case 'time-24-seconds':
      return `${clock24}:${twoDigits(when.getSeconds())}`;
  }
}

/**
 * How a line's parts are arranged.
 *
 * - `original` — the realm's own sentence, as it was printed. The console
 *   carries the same words, so the card and the game agree; it is the default
 *   because it is the one shape that invents nothing.
 * - `condensed` — channel, speaker, message, in that order and no more.
 * - `condensed-aligned` — the same three, in columns that line up down the
 *   card. The colour coding is untouched: the columns are a layout, not a
 *   second vocabulary.
 *
 * The alignment is done by the browser, each line a table row — no
 * padding to a character count and no measured pixel constant, which the card
 * could not hold anyway (it is resizable, floatable, and the chrome font is
 * whatever the options file says).
 */
export const TALK_LAYOUTS = ['original', 'condensed', 'condensed-aligned'] as const;

export type TalkLayout = (typeof TALK_LAYOUTS)[number];

/** What a line looks like until somebody says otherwise: festus's (user, 2026-10-06). */
export const DEFAULT_TALK_LAYOUT: TalkLayout = 'condensed-aligned';

/** Whether a value out of a store is a layout this build can draw. */
export function isTalkLayout(value: unknown): value is TalkLayout {
  return typeof value === 'string' && (TALK_LAYOUTS as readonly string[]).includes(value);
}

/**
 * The channel prefix a partly-typed line has already established, or `null`.
 *
 * A player types `-` (or `gos `, `.`, `>Soul `) and pastes several lines
 * (todo 03, 2026-09-12). The realm's input line has no idea a paste happened:
 * it reads the whole run as `-a`, then `b`, then `c` — three lines, one of
 * which broadcasts and two of which are bare commands that say themselves out
 * loud in the room. What was asked for is `-a`, `-b`, `-c`, and the only thing
 * that knows a channel was named is the half-line already on the wire.
 *
 * **Not `compose`.** That one answers *what does this whole line mean on the
 * channel the picker shows* and prefixes anything unrecognised; this answers
 * *has the player already named a channel, and what do I repeat* — so an
 * ordinary command being pasted into (`get all` + a paste) has to come back
 * `null` rather than being prefixed with the composer's last choice. A line
 * that names no channel is a line where the paste is left exactly as it was.
 *
 * Returned verbatim, including its trailing space where the form has one:
 * `gos ` and `-` differ there and the difference is what reaches the realm.
 */
export function channelPrefix(typed: string): string | null {
  /*
   * A sigil is the whole prefix and takes its message immediately: `-a`, `.a`.
   * The realm's own set, minus the two that address somebody, who is named
   * below. Anything after it is the message and is not part of the prefix.
   *
   * **No space requirement, unlike the command words below**, and that is not
   * an oversight: `CommManager.CheckCommandForComm` runs *before* the command
   * table (`src/shared/commands.ts`, `COMM_PREFIXES`), so `.get all` is already
   * said out loud in the room rather than picking anything up. A line that
   * begins with a sigil is speech on this engine whatever follows it, so
   * treating it as speech here is agreeing with the server rather than guessing
   * at it.
   */
  const sigil = /^([-'."])\s*/.exec(typed);
  if (sigil) return sigil[1]!;

  /*
   * `/Soul ` and `>Soul `: the name is part of the address, so it is repeated
   * with it. A bare `/` addresses nobody and is not a channel yet — it falls
   * through to `null`, which leaves the paste alone rather than sending
   * several lines to nobody.
   */
  const address = /^([/>])\s*([A-Za-z][\w'-]*)\s+/.exec(typed);
  if (address) return `${address[1]}${address[2]} `;

  /*
   * `gos `, `br `, `gb `, `auc ` — a command channel, and the space after it
   * is required: `gos` with nothing after it is a word the player may still be
   * typing (`gossip`), and claiming it would break a pasted `gossipers` into
   * lines of `gos `.
   */
  const word = /^(\S+)\s+/.exec(typed);
  if (word) {
    const named = commandOf(word[1]!);
    const channel = TALK_CHANNELS.find(
      (entry) => entry.kind === 'command' && entry.command === named
    );
    if (channel) return `${word[1]} `;
  }

  return null;
}

/**
 * A pasted run split so every line goes out on the channel already named.
 *
 * `typed` is what is on the realm's input line *before* this run — the client's
 * shadow of it — and `run` is what was pasted. The answer is what to send in
 * its place, or `null` where nothing needs changing: one line, no channel
 * named, or a run carrying no line break at all.
 *
 * **Blank lines are dropped rather than prefixed.** `-` on its own earns
 * *You have to broadcast something!* and spends from the same budget walking
 * and fighting spend from; a message with a paragraph break in it would have
 * bought one of those per break.
 *
 * Pure, and tested as itself: what this decides reaches the realm as several
 * lines of somebody's actual conversation, and getting it wrong says the wrong
 * thing to a channel rather than failing quietly.
 */
export function splitOntoChannel(typed: string, run: string): string | null {
  /*
   * The brackets a bracketed paste would arrive in, taken off first. Nothing
   * here asks for bracketed paste and no realm has offered it, but `xterm`'s
   * own `paste` adds them when a server does — and they would otherwise be
   * carried into the first line and sent as text.
   */
  const text = run.replace(/\x1b\[20[01]~/g, '');
  if (!/[\r\n]/.test(text.trimEnd())) return null;
  const prefix = channelPrefix(typed);
  if (prefix === null) return null;

  /*
   * A tab between a copied table's cells becomes one space: neither the
   * statline nor the realm's line editor keeps a tab, so
   * `Target\tCurrent XP Gap` went out as `TargetCurrent XP Gap`.
   */
  const lines = text.replace(/\t+/g, ' ').split(/\r\n|\r|\n/);
  // The first line finishes the line the player has already started, so it
  // carries no prefix of its own -- the prefix is already on the wire.
  const [first = '', ...rest] = lines;
  const kept = rest.map((line) => line.trim()).filter((line) => line.length > 0);
  if (kept.length === 0) return null;

  /*
   * Every line is terminated, the first one included: the player pressing
   * Enter after a paste is what used to send the last line, and a run that
   * sent all but the last would leave it sitting on the input line with the
   * others already gone.
   */
  return [first, ...kept.map((line) => `${prefix}${line}`)].map((line) => `${line}\r`).join('');
}

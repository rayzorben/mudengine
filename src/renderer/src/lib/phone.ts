/**
 * The phone shell's vocabulary: when it replaces the desktop layout, which
 * pages it has, the commands its chips send, and how a line the server
 * coloured is cut, folded and read for a chrome element to wear.
 */

import type { AutomationSwitch } from '@shared/automationSwitches';
import type { BlockType } from '@shared/blocks';
import type { Vitals } from '@shared/character';
import { overtype } from '@shared/overtype';
import { parseRemoteReply, sheetFields } from '@shared/remotes';
import { dialWaits, type ConnectionPhase, type LineTerminator } from '@shared/types';
import { t } from './i18n';

/** A small touch screen. A desktop window dragged narrow is not one, so a pointer is part of the question. */
export const PHONE_QUERY = '(max-width: 640px) and (pointer: coarse)';

/** `?phone=1` forces the shell on a desktop browser, `?phone=0` keeps the desktop layout on a phone. */
export function phoneWanted(search: string, matches: boolean): boolean {
  const asked = new URLSearchParams(search).get('phone');
  return asked === '1' ? true : asked === '0' ? false : matches;
}

/**
 * The shell's pages. A phone is mostly for watching a character the automation
 * plays (user, 2026-12-05), so the tab bar holds the four pages that is about
 * and the control sheet in its middle opens the Pack.
 */
export const PHONE_PAGES = ['watch', 'chat', 'go', 'loops', 'pack'] as const;
export type PhonePage = (typeof PHONE_PAGES)[number];

/** The pages on the tab bar, in its order; the control button sits between Chat and Go. */
export const PHONE_NAV = ['watch', 'chat', 'go', 'loops'] as const satisfies readonly PhonePage[];

/** The control sheet's groups of switches, in its order: the closed list beside its type. */
export const SWITCH_GROUPS = [
  'fighting',
  'safety',
  'resting',
  'moving',
  'loot',
  'party',
  'other'
] as const;
export type SwitchGroup = (typeof SWITCH_GROUPS)[number];

/**
 * The group each switch is listed under on the control sheet. Auto has a row
 * of its own above them. A switch added to `AUTOMATION_SWITCHES` with no group
 * here does not compile.
 */
export const SWITCH_GROUP: Record<Exclude<AutomationSwitch, 'automation'>, SwitchGroup> = {
  combat: 'fighting',
  retaliate: 'fighting',
  retreat: 'safety',
  fleeGoto: 'safety',
  hangUp: 'safety',
  autoRest: 'resting',
  autoBless: 'resting',
  invokeItems: 'resting',
  healParty: 'resting',
  sneak: 'moving',
  provideLight: 'moving',
  openDoors: 'moving',
  pickLocks: 'moving',
  bashDoors: 'moving',
  runBetweenRounds: 'moving',
  search: 'moving',
  loot: 'loot',
  drop: 'loot',
  autoDeposit: 'loot',
  supplies: 'loot',
  gear: 'loot',
  assistLeader: 'party',
  defendParty: 'party',
  attackLast: 'party',
  restWithLeader: 'party',
  remotes: 'other',
  gangpath: 'other',
  lookAtPlayers: 'other',
  quests: 'other'
};

/** The group a switch is listed under, or null for Auto, which has its own row. */
export function groupOf(name: AutomationSwitch): SwitchGroup | null {
  return name === 'automation' ? null : SWITCH_GROUP[name];
}

/** A Safety switch that is off wears the warning tone: the character runs, teleports or hangs up less. */
export function warnsOff(name: AutomationSwitch, on: boolean): boolean {
  return !on && groupOf(name) === 'safety';
}

/** What Watch shows under the character: what happened, or the server's own text. */
export const WATCH_FACES = ['story', 'terminal'] as const;
export type WatchFace = (typeof WATCH_FACES)[number];

/**
 * The keys the typing sheet offers once its switch is on: the realm's own
 * words, so they stay in code. Off by default, since the automation moves and
 * fights (user, 2026-12-05).
 */
export const PHONE_CHIPS: readonly string[] = ['n', 'e', 's', 'w', 'u', 'd', 'look', 'rest', 'a'];

/** Chat's filters, the closed list beside its type; `all` is every line said. */
export const CHAT_FILTERS = [
  'all',
  'telepath',
  'gossip',
  'broadcast',
  'gang',
  'auction',
  'room'
] as const;
export type ChatFilter = (typeof CHAT_FILTERS)[number];

const FILTER_TYPES: Record<Exclude<ChatFilter, 'all'>, readonly BlockType[]> = {
  telepath: ['conversation-telepath', 'conversation-page'],
  gossip: ['conversation-gossip'],
  broadcast: ['conversation-broadcast'],
  gang: ['conversation-gangpath'],
  auction: ['conversation-auction'],
  room: ['conversation-local', 'conversation-directed', 'conversation-yell', 'conversation-action']
};

/** Whether a line said on a channel shows under a filter. */
export function inFilter(type: BlockType, filter: ChatFilter): boolean {
  return filter === 'all' || FILTER_TYPES[filter].includes(type);
}

/** The filter a line said shows under besides `all`, its channel's name on the page. */
export function filterOf(type: BlockType): ChatFilter {
  return CHAT_FILTERS.find((one) => one !== 'all' && FILTER_TYPES[one].includes(type)) ?? 'all';
}

/** What the character is doing, as the banner says it; the first that holds wins. */
export const PHONE_ACTIVITIES = ['fighting', 'resting', 'walking', 'looping', 'idle'] as const;
export type PhoneActivity = (typeof PHONE_ACTIVITIES)[number];

export function activityOf(facts: {
  engaged: boolean;
  resting: boolean;
  walking: boolean;
  looping: boolean;
}): PhoneActivity {
  if (facts.engaged) return 'fighting';
  if (facts.resting) return 'resting';
  if (facts.walking) return 'walking';
  if (facts.looping) return 'looping';
  return 'idle';
}

/** What the phone says of a connection that is not up. */
export type PhoneLinkState = 'down' | 'retrying' | 'connecting' | 'closing';

/**
 * The connection as the phone's bar says it, or null while it is up. The wait
 * between redials is the phase `closed`, so `retrying` (`SessionSummary`) is
 * what tells it from nobody dialling.
 */
export function phoneLink(phase: ConnectionPhase, retrying: boolean): PhoneLinkState | null {
  if (phase === 'connected') return null;
  if (dialWaits(phase)) return 'closing';
  if (retrying) return 'retrying';
  return phase === 'connecting' ? 'connecting' : 'down';
}

/**
 * A line, or a run of status lines folded into one row: the last of them, how
 * many there were, and the line written after it on the same row, if any.
 */
export type FoldedLine<T> =
  { kind: 'line'; line: T } | { kind: 'fold'; first: T; last: T; count: number; after: T | null };

/**
 * The lines with each run of status lines folded into one row showing the last
 * of them. The server repaints the prompt in place on every tick, so a run is
 * one row in the game too (Ray's screenshots, 2026-12-05).
 *
 * A prompt left waiting is framed by the idle flush, and what follows it (the
 * echo of a typed command) is written on the same row, as in the game. The
 * repaint marker alone (`ESC[79D ESC[K`, plain empty) erases the row
 * it is on, so it is dropped; blank lines inside a run go into it.
 */
export function foldStatlines<T extends { plain: string; terminator: LineTerminator }>(
  lines: readonly T[],
  isStatline: (plain: string) => boolean
): FoldedLine<T>[] {
  const out: FoldedLine<T>[] = [];
  let waiting = false;
  for (const line of lines) {
    const last = out[out.length - 1];
    const blank = line.plain.trim() === '';
    const continues = waiting;
    waiting = false;
    if (isStatline(line.plain)) {
      if (last?.kind === 'fold' && last.after === null)
        out[out.length - 1] = { ...last, last: line, count: last.count + 1 };
      else out.push({ kind: 'fold', first: line, last: line, count: 1, after: null });
      waiting = line.terminator === 'flush';
    } else if (blank && line.terminator === 'repaint') continue;
    else if (last?.kind === 'fold' && continues && !blank)
      out[out.length - 1] = { ...last, after: line };
    else if (last?.kind === 'fold' && last.after === null && blank) continue;
    else out.push({ kind: 'line', line });
  }
  return out;
}

/**
 * The `{STR=160,…,LVL=59}` a party member's client telepaths back for
 * `@stats`, read by the parser the party frames read it with, as key and
 * figure; null for any other line.
 */
export function statPairs(message: string): Array<readonly [string, number]> | null {
  const reply = parseRemoteReply(message);
  return reply?.kind === 'stats' ? sheetFields(reply.sheet) : null;
}

/** How much of a pool is left, 0 to 1, or null while either figure is unknown (never 0). */
export function fraction(value: number | null, max: number | null): number | null {
  if (value === null || max === null || max <= 0) return null;
  return Math.min(1, Math.max(0, value / max));
}

/**
 * Whether the character has a second pool to show. Unknown mana is still a
 * pool (a caster before its first statline); only a class the statline and
 * stat sheet have said nothing of mana for has none.
 */
export function hasPool(vitals: Pick<Vitals, 'mana' | 'manaMax' | 'manaType'>): boolean {
  return vitals.mana !== null || vitals.manaMax !== null || vitals.manaType !== null;
}

/** The name of the character's second pool, as its statline prints it. */
export function poolLabel(manaType: Vitals['manaType']): string {
  return manaType === 'KAI' ? t('phone.vitals.kai') : t('phone.vitals.mana');
}

/** A tone a run wears, from the SGR colour the server chose. */
export type RunTone = 'red' | 'green' | 'yellow' | 'blue' | 'magenta' | 'cyan' | 'white' | null;

export interface Run {
  text: string;
  tone: RunTone;
  bold: boolean;
}

/** Black (30) is drawn as white: the console is black, and black text on it cannot be read. */
const TONES: readonly RunTone[] = [
  'white',
  'red',
  'green',
  'yellow',
  'blue',
  'magenta',
  'cyan',
  'white'
];
const ESCAPE = /\x1b\[([0-9;]*)m/g;

/**
 * A line cut at each colour change. Only the sixteen colours and bold are
 * kept: a MUD sends nothing else, and a code this does not know leaves the
 * run as it was rather than guessing. Other escape sequences are dropped.
 * Backspaces are replayed, since MajorMUD hides a random letter in each exit
 * word behind one (`sN\bouth`).
 */
export function runsOf(line: string): Run[] {
  const runs: Run[] = [];
  let tone: RunTone = null;
  let bold = false;
  let from = 0;
  const push = (to: number) => {
    const text = line.slice(from, to).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
    if (text.length > 0) runs.push({ text, tone, bold });
  };
  for (const match of line.matchAll(ESCAPE)) {
    push(match.index);
    from = match.index + match[0].length;
    for (const code of (match[1] ?? '').split(';').map((part) => Number(part || 0))) {
      if (code === 0) {
        tone = null;
        bold = false;
      } else if (code === 1) bold = true;
      else if (code === 22) bold = false;
      else if (code === 39) tone = null;
      else if (code >= 30 && code <= 37) tone = TONES[code - 30] ?? null;
      else if (code >= 90 && code <= 97) {
        tone = TONES[code - 90] ?? null;
        bold = true;
      }
    }
  }
  push(line.length);
  return line.includes('\b') ? overtyped(runs) : runs;
}

/** The runs with their backspaces replayed: what is written over takes the new letter's colour. */
function overtyped(runs: readonly Run[]): Run[] {
  const letters = runs.flatMap((run) => run.text.split('').map((text) => ({ ...run, text })));
  const out: Run[] = [];
  for (const letter of overtype(letters, (one) => one.text)) {
    const last = out[out.length - 1];
    if (last?.tone === letter.tone && last.bold === letter.bold) last.text += letter.text;
    else out.push({ ...letter });
  }
  return out;
}

/**
 * Under this share of the resting height, with a field focused, the bottom of the
 * window is covered. Gboard in portrait is about a third of a phone's height, so a
 * keyboard leaves about 0.66; the browser's own bars take a few percent.
 */
const KEYBOARD_SHARE = 0.8;

/** Whether a touch keyboard is up: a field has focus and the visible height has shrunk. */
export function keyboardUp(visible: number, resting: number, fieldFocused: boolean): boolean {
  return fieldFocused && visible < resting * KEYBOARD_SHARE;
}

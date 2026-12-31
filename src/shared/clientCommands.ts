/**
 * Lines the client runs itself instead of sending (todo 83), matched on the
 * whole line in any case. GreaterMUD has no `all` for these verbs: `get` and
 * `equip` read it as an item's name (`GetCommand.cs`, `EquipCommand.cs`), and
 * MajorMUD takes no count before a name, so nothing the server does is
 * shadowed. `sell all` takes an item's name after its words. Pure, so the
 * Talk box's line and the terminal's are read by the same rules. Closed: a
 * new one is a member here and a case in `session/clientCommands.ts`. A macro
 * step is one of these (`macroSteps.ts`); `alias` takes words after it and is
 * `aliasCommand.ts`.
 */

import { DEATH_PILE_WORD } from './returnCommand';

export type ClientCommand = 'get-all' | 'get-deathpile' | 'equip-all' | 'sell-all';

/** The words each is typed as. Beside the type, so the two change together. */
export const CLIENT_COMMANDS: Readonly<Record<ClientCommand, string>> = {
  'get-all': 'get all',
  'get-deathpile': `get ${DEATH_PILE_WORD}`,
  'equip-all': 'equip all',
  'sell-all': 'sell all'
};

/** The ones typed with an item's name after their words. */
export const NAMED_CLIENT_COMMANDS: ReadonlySet<ClientCommand> = new Set(['sell-all']);

const BY_WORDS = new Map(
  (Object.entries(CLIENT_COMMANDS) as Array<[ClientCommand, string]>).map(([name, words]) => [
    words,
    name
  ])
);

/** A line lower-cased, its spaces single. */
function spoken(line: string): string {
  return line.trim().toLowerCase().replace(/\s+/g, ' ');
}

/** The client command a line is, or null where it goes to the server. */
export function clientCommandOf(line: string): ClientCommand | null {
  const said = spoken(line);
  const whole = BY_WORDS.get(said);
  if (whole !== undefined) return NAMED_CLIENT_COMMANDS.has(whole) ? null : whole;
  for (const name of NAMED_CLIENT_COMMANDS) {
    if (said.startsWith(`${CLIENT_COMMANDS[name]} `)) return name;
  }
  return null;
}

/** The item's name a line typed after a named command's words, as typed, or '' where none. */
export function clientCommandItem(command: ClientCommand, line: string): string {
  if (!NAMED_CLIENT_COMMANDS.has(command)) return '';
  const words = CLIENT_COMMANDS[command].split(' ').length;
  return line.trim().split(/\s+/).slice(words).join(' ');
}

/**
 * The mark that sends a line to the server as typed, without it: a backslash
 * then `get all` is the server's own `get all`, and before `a {mob}` it sends
 * the braces.
 */
export const AS_TYPED = '\\';

/** The line to send as typed, the mark taken off, or null where it carries none. */
export function asTyped(line: string): string | null {
  const start = line.trimStart();
  return start.startsWith(AS_TYPED) ? start.slice(AS_TYPED.length) : null;
}

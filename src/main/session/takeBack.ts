/**
 * A line typed in the terminal that the client reads itself (todo 83), one
 * that opens on an alias (todo 74), `alias` (todo 134), or one something is
 * sent ahead of (a ward, Auto-Sneak on Move's `sn`). Typed key by key,
 * the server already holds `get all` at Enter; GreaterMUD's line editor takes
 * back one character per `\b` and echoes the erase (`TGS.Server/TGSModule.cs`),
 * so the line is erased there instead of committed, and handed to
 * `MacroRunner`. MajorMUD's editor is unmeasured. A line kept at the statline
 * (`terminal.lineOnEnter`) arrives whole with its Enter and is never on the wire.
 */
import { aliasCommandOf } from '../../shared/aliasCommand';
import { expandAlias, type Aliases } from '../../shared/aliases';
import { asTyped } from '../../shared/clientCommands';
import { runsItself } from '../../shared/macroSteps';
import { returnCommandOf } from '../../shared/returnCommand';

export interface TakenBack {
  /** What erases the line the server holds. */
  erase: string;
  /** The line, for `MacroRunner`. */
  line: string;
}

/**
 * Whether a line the server already holds, typed in the terminal, is taken
 * back at Enter and read by main: one command main runs itself, a line that
 * opens on one of the player's aliases, the `alias` or `return` command, or one marked
 * `AS_TYPED` whose mark has to come off. A `;` line typed there goes out as
 * typed, as it always has.
 */
export function caughtInTerminal(line: string, aliases: Aliases): boolean {
  const bare = asTyped(line) ?? line;
  if (runsItself(bare) || expandAlias(bare, aliases) !== null) return true;
  return aliasCommandOf(bare) !== null || returnCommandOf(bare) !== null;
}

/** A chunk that ends one line: any printable text, then one Enter. */
const LINE_AT_ENTER = /^([^\x00-\x1f\x7f]*)(?:\r\n?|\n)$/;

/**
 * What to send instead of `chunk` when it ends the line `outbound` (the
 * shadow of the server's line) begins, or null where it goes as is. `erase`
 * is `''` when none of the line is on the wire.
 * `owes` is a line something is sent ahead of (`MacroRunner.wants`): a move
 * into a room that wants a ward used, or one Auto-Sneak on Move asks `sn` for.
 * The line is taken back so that can go first.
 */
export function takeBackAtEnter(
  outbound: string,
  chunk: string,
  aliases: Aliases,
  owes: (line: string) => boolean = () => false
): TakenBack | null {
  const rest = LINE_AT_ENTER.exec(chunk)?.[1];
  if (rest === undefined) return null;
  const line = `${outbound}${rest}`.trim();
  if (!caughtInTerminal(line, aliases) && !owes(line)) return null;
  return { erase: '\b'.repeat(outbound.length), line };
}

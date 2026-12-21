/**
 * The typed `sell all <item>`'s work: one `sell` per unworn copy of the item
 * the pack holds, each handed to the caller's way of sending it. One command
 * each because MajorMUD takes no count before a name (the user, 2026-12-21).
 * The pack listing is the authority, so a pack nobody has listed sells
 * nothing. The typed name is the whole name or the starts of its words
 * (`sell all etch war`); where those fit two kinds, nothing is sold and both
 * are named. Beside `takeFloor`, its `get all` twin.
 */
import type { CharacterState } from '../../shared/character';
import { bareName, sameItem } from '../../shared/items';
import { nameWords } from '../../shared/nameMatch';

export type Sold =
  /** `count` sells of `name` went to `send`. */
  | { kind: 'sold'; name: string; count: number }
  /** Nobody has listed the pack, so nothing says what it holds. */
  | { kind: 'unlisted' }
  /** No unworn item in the pack is called that. */
  | { kind: 'none' }
  /** The words fit more than one kind of item; nothing was sent. */
  | { kind: 'several'; names: readonly string[] };

/** Whether every typed word starts a word of `name`. */
function startsWords(typed: readonly string[], name: string): boolean {
  const words = nameWords(name);
  return typed.every((each) => words.some((word) => word.startsWith(each)));
}

export function sellCarried(
  state: CharacterState,
  typed: string,
  send: (command: string) => void
): Sold {
  if (state.inventory.listedAt === null) return { kind: 'unlisted' };
  const unworn = state.inventory.items.filter((item) => !item.equipped);
  const whole = unworn.filter((item) => sameItem(item.name, typed));
  const words = nameWords(typed);
  const fits =
    whole.length > 0 || words.length === 0
      ? whole
      : unworn.filter((item) => startsWords(words, item.name));
  const names = [...new Set(fits.map((item) => bareName(item.name)))];
  if (names.length === 0) return { kind: 'none' };
  if (names.length > 1) return { kind: 'several', names };
  const name = fits[0]!.name;
  for (let i = 0; i < fits.length; i += 1) send(`sell ${name}`);
  return { kind: 'sold', name, count: fits.length };
}

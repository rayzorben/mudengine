/**
 * `drop 2 golden vial` on MajorMUD, sent as two `drop golden vial`: that
 * server takes a count for coins alone (`refusesItemCount`), and reads one at
 * a counter as the name (`You don't have 11 legg to sell!`, Soul, 2026-12-22;
 * `buy` is taken to be the same, no log shows it). Coins keep their count,
 * since a bare `get gold` takes the whole pile. A coin's word (`get 2 plat`)
 * is an item's only where that many of one item are here and none of the coin
 * is known to be; the item's whole name is then sent, so a bare `drop plat`
 * never goes out. `give 50 black diamond to yang` was answered `Syntax: GIVE
 * {amount} {currency} TO {someone}` (Rayzor, 2026-12-31). Beside `sellCarried`.
 */
import { DENOMINATIONS, type CharacterState } from '../../shared/character';
import type { CoinReader } from '../../shared/coins';
import { argumentOf, commandOf, type CommandName } from '../../shared/commands';
import { bareName } from '../../shared/items';
import { nameWords, startsWords } from '../../shared/nameMatch';
import { refusesItemCount, type ServerFamily } from '../../shared/realm';

/** What the realm says about counts: its server, and its words for the coins. */
export interface CountingRealm extends ServerFamily {
  readonly coins: Pick<CoinReader, 'plural'>;
}

type CountedVerb = Extract<CommandName, 'Get' | 'Drop' | 'Give' | 'Sell' | 'Buy'>;

function isCounted(name: CommandName | null): name is CountedVerb {
  return name === 'Get' || name === 'Drop' || name === 'Give' || name === 'Sell' || name === 'Buy';
}

export interface Repeated {
  /** The command for one, as typed without its count. */
  command: string;
  count: number;
}

/** What a coin's word may also name: the item called that here, or null to leave the count to the server. */
function itemNotCoin(
  verb: CountedVerb,
  typed: string,
  count: number,
  realm: CountingRealm,
  state: CharacterState
): string | null {
  // A counter deals in items, never in coins.
  if (verb === 'Sell' || verb === 'Buy') return typed;
  const words = nameWords(typed);
  const coins = DENOMINATIONS.filter((coin) => startsWords(words, realm.coins.plural(coin)));
  if (coins.length === 0) return typed;
  const { room, inventory } = state;
  const piles = verb === 'Get' ? [room.cash, room.hiddenCash] : [inventory.coins];
  if (piles.some((pile) => coins.some((coin) => (pile?.[coin] ?? 0) > 0))) return null;
  // A pile nobody has counted may still hold the coin, and a listing without
  // coins leaves it uncounted too, so the items have to answer the whole count.
  const here = verb === 'Get' ? room.items : inventory.items.filter((item) => !item.equipped);
  const fits = here.filter((item) => startsWords(words, item.name));
  const names = new Set(fits.map((item) => bareName(item.name)));
  const copies = fits.reduce((sum, item) => sum + (item.count ?? 1), 0);
  return names.size === 1 && copies >= count ? fits[0]!.name : null;
}

/**
 * What was typed after the count, as the thing and the words after its name:
 * ` to Yang` for a give, nothing for the rest. A give naming nobody is null,
 * since its last word may be the player.
 */
function thingAndRest(verb: CountedVerb, typed: string): { thing: string; rest: string } | null {
  if (verb !== 'Give') return { thing: typed, rest: '' };
  const given = /^(.*\S)(\s+to\s+\S.*)$/i.exec(typed);
  return given === null ? null : { thing: given[1]!, rest: given[2]! };
}

/** The command a counted line repeats and how often, or null where the line goes as it is. */
export function repeatCounted(
  line: string,
  realm: CountingRealm,
  state: CharacterState
): Repeated | null {
  if (!refusesItemCount(realm.family)) return null;
  const verb = commandOf(line);
  const counted = /^(\d+)\s+(\S.*)$/.exec(argumentOf(line));
  if (!isCounted(verb) || counted === null) return null;
  const count = Number(counted[1]);
  if (count === 0) return null;
  const asked = thingAndRest(verb, counted[2]!);
  if (asked === null) return null;
  const item = itemNotCoin(verb, asked.thing, count, realm, state);
  if (item === null) return null;
  return { command: `${line.trim().split(/\s+/)[0]!} ${item}${asked.rest}`, count };
}

/** Lines run for somebody else (`@do`), each count as its commands; null where counts bring them past `limit`. */
export function countedCommands(
  lines: readonly string[],
  realm: CountingRealm,
  state: CharacterState,
  limit: number
): string[] | null {
  const commands: string[] = [];
  let counted = false;
  for (const line of lines) {
    const repeated = repeatCounted(line, realm, state);
    if (repeated === null) {
      commands.push(line);
      continue;
    }
    counted = true;
    // Asked before the copies are made: the count is whatever the other player typed.
    if (commands.length + repeated.count > limit) return null;
    for (let i = 0; i < repeated.count; i += 1) commands.push(repeated.command);
  }
  return counted && commands.length > limit ? null : commands;
}

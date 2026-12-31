/**
 * What Tab offers for the word being typed at the statline, read from the
 * command it is typed after (`lib/typedLine.ts` cycles through the offers).
 *
 * The command word is looked up in the realm's own table (`COMMAND_WORDS`), so
 * `g`, `ge` and `get` all complete from the floor, and a word the table does
 * not have completes nothing. `get 2 warh` offers what lies on the floor two
 * or more deep first; `sell warh` offers the pack. Names go in whole, as the
 * listing spelled them, which every realm takes. Pure: the names come from
 * `completionWorld`, built off the character main last reported.
 */
import { COMMAND_WORDS, type CommandName } from '@shared/commands';
import { DENOMINATIONS, type CharacterState } from '@shared/character';

/** A name Tab can offer, and how many of it there are where it is. */
export interface Offer {
  readonly name: string;
  readonly count: number;
}

/** The names each command completes from, for one character as last reported. */
export interface CompletionWorld {
  /** The items on the floor, and the coins. */
  readonly floor: readonly Offer[];
  /** What is carried and not worn, the coins after. */
  readonly pack: readonly Offer[];
  /** What is worn, wielded or lit. */
  readonly worn: readonly Offer[];
  /** The coins carried, by the realm's word for them. */
  readonly coins: readonly Offer[];
  /** What the counter listed, in a shop. */
  readonly shop: readonly Offer[];
  /** The monsters in the room, then anyone else in it. */
  readonly foes: readonly Offer[];
  /** The players in the room. */
  readonly players: readonly Offer[];
  /** Players anywhere: the party, then who was last listed online. */
  readonly people: readonly Offer[];
  /** The spellbook's casting words. */
  readonly spells: readonly Offer[];
}

/** Where in the line the word starts that Tab replaces, and what can replace it, best first. */
export interface Completion {
  readonly start: number;
  readonly options: readonly string[];
}

export const NO_WORLD: CompletionWorld = {
  floor: [],
  pack: [],
  worn: [],
  coins: [],
  shop: [],
  foes: [],
  players: [],
  people: [],
  spells: []
};

type Source = (world: CompletionWorld) => readonly Offer[];

const carried: Source = (w) => [...w.pack, ...w.worn];
const items: Record<string, Source> = {
  Get: (w) => w.floor,
  // The realm drops and sells a spare before the one worn (`lost`).
  Drop: carried,
  Sell: carried,
  Stash: carried,
  Appraise: carried,
  Use: carried,
  Read: carried,
  Drink: carried,
  Light: carried,
  Buy: (w) => w.shop,
  Equip: (w) => w.pack,
  Remove: (w) => w.worn,
  Deposit: (w) => w.coins,
  Withdraw: () => DENOMINATIONS.map((name) => ({ name, count: Infinity })),
  Look: (w) => [...w.foes, ...w.floor, ...carried(w)],
  Attack: (w) => w.foes,
  BackStab: (w) => w.foes,
  Bash: (w) => w.foes,
  Jumpkick: (w) => w.foes,
  Kick: (w) => w.foes,
  Punch: (w) => w.foes,
  Smash: (w) => w.foes,
  Rob: (w) => w.players,
  Drag: (w) => w.players,
  Aid: (w) => w.players,
  Invite: (w) => [...w.players, ...w.people],
  Uninvite: (w) => w.people,
  Follow: (w) => [...w.players, ...w.people],
  Join: (w) => [...w.players, ...w.people],
  Forgive: (w) => w.people,
  Ignore: (w) => w.people,
  Promote: (w) => w.people,
  Demote: (w) => w.people
} satisfies Partial<Record<CommandName, Source>>;

/** The commands that take a count before the thing: `get 2 warhammer`, `drop 50 gold`. */
const COUNTED: ReadonlySet<string> = new Set([
  'Get',
  'Drop',
  'Give',
  'Deposit',
  'Withdraw',
  'Buy',
  'Sell'
]);

/** What Tab offers for `before`, the line up to the caret; null where it offers nothing. */
export function completion(before: string, world: CompletionWorld): Completion | null {
  // A telepath: `/name message`.
  if (before.startsWith('/')) {
    return /\s/.test(before) ? null : offered(1, before.slice(1), world.people, null);
  }
  const head = /^(\S+)\s+/.exec(before);
  if (head === null) return null;
  const command = COMMAND_WORDS[(head[1] ?? '').toLowerCase()];
  if (command === undefined) return null;
  let at = head[0].length;
  let count: number | null = null;
  if (COUNTED.has(command)) {
    const number = /^(\d+)\s+/.exec(before.slice(at));
    if (number !== null) {
      count = Number(number[1]);
      at += number[0].length;
    }
  }
  const rest = before.slice(at);
  if (command === 'Cast') {
    // `c mihe goblin`: the spell's word, then who it is cast at.
    const spell = /^\S+\s+/.exec(rest);
    if (spell === null) return offered(at, rest, world.spells, null);
    return offered(
      at + spell[0].length,
      rest.slice(spell[0].length),
      [...world.foes, ...world.people],
      null
    );
  }
  if (command === 'Give') {
    // `give 2 warhammer to Bob`
    const to = /^(.*\S)\s+to\s+/i.exec(rest);
    if (to !== null)
      return offered(at + to[0].length, rest.slice(to[0].length), world.players, null);
    return offered(at, rest, [...world.pack, ...world.coins, ...world.worn], count);
  }
  const source: Source | undefined = (items as Record<string, Source>)[command];
  return source === undefined ? null : offered(at, rest, source(world), count);
}

/**
 * The names `typed` could be the start of. A name whose start it is comes
 * before one with a later word it starts (`warh` › `silver warhammer`), and
 * with a count, one there are that many of before one there are fewer of.
 */
function offered(
  start: number,
  typed: string,
  offers: readonly Offer[],
  count: number | null
): Completion | null {
  const want = typed.toLowerCase();
  const seen = new Set<string>();
  const ranked: Array<{ name: string; rank: number }> = [];
  for (const offer of offers) {
    const name = offer.name.trim();
    const key = name.toLowerCase();
    if (name === '' || seen.has(key)) continue;
    seen.add(key);
    const at = matchAt(key, want);
    if (at < 0) continue;
    const short = count !== null && totalOf(offers, key) < count;
    ranked.push({ name, rank: (short ? 2 : 0) + (at === 0 ? 0 : 1) });
  }
  if (ranked.length === 0) return null;
  // `sort` is stable, so names of one rank keep the room's or the pack's order.
  ranked.sort((a, b) => a.rank - b.rank);
  return { start, options: ranked.map((entry) => entry.name) };
}

/** Where `want` starts a word of `name`, or -1. */
function matchAt(name: string, want: string): number {
  if (name.startsWith(want)) return 0;
  for (let at = name.indexOf(' '); at >= 0; at = name.indexOf(' ', at + 1)) {
    if (name.startsWith(want, at + 1)) return at + 1;
  }
  return -1;
}

/** How many of a name there are among the offers: the pack keeps one row per thing. */
function totalOf(offers: readonly Offer[], key: string): number {
  let total = 0;
  for (const offer of offers) if (offer.name.trim().toLowerCase() === key) total += offer.count;
  return total;
}

/** What Tab can offer this character, from the state main last pushed. */
export function completionWorld(character: CharacterState | null | undefined): CompletionWorld {
  if (character === null || character === undefined) return NO_WORLD;
  const { room, inventory } = character;
  const coins: Offer[] = [];
  for (const name of DENOMINATIONS) {
    const held = inventory.coins[name];
    if (held !== null && held > 0) coins.push({ name, count: held });
  }
  const floor: Offer[] = room.items.map((item) => ({ name: item.name, count: item.count ?? 1 }));
  if (room.cash !== null) {
    for (const name of DENOMINATIONS) {
      if (room.cash[name] > 0) floor.push({ name, count: room.cash[name] });
    }
  }
  const one = (name: string): Offer => ({ name, count: 1 });
  const each = (item: { name: string; count?: number }): Offer => ({
    name: item.name,
    count: item.count ?? 1
  });
  const occupants = room.occupants;
  return {
    floor,
    pack: [...inventory.items.filter((item) => !item.equipped).map(each), ...coins],
    worn: inventory.items.filter((item) => item.equipped).map(each),
    coins,
    shop: (character.shopListing?.items ?? []).map((item) => ({
      name: item.name,
      count: item.quantity ?? Infinity
    })),
    foes: [
      ...occupants.filter((o) => o.kind === 'mob').map((o) => one(o.name)),
      ...occupants.filter((o) => o.kind !== 'mob').map((o) => one(o.name))
    ],
    players: occupants.filter((o) => o.kind === 'player').map((o) => one(o.name)),
    people: [
      ...character.party.members.map((m) => one(m.name)),
      // A telepath takes the first name; the listing may print a surname after it.
      ...character.online.map((p) => one(p.name.split(/\s+/)[0] ?? p.name))
    ].filter((p) => p.name !== character.name),
    spells: (character.spellbook ?? []).map((s) => one(s.short ?? s.name))
  };
}

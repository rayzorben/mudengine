/**
 * The realm's answer to a lookup, as the rows every surface lists: what each
 * one is, the word in its chip, its key and its realm number. One reading for
 * the Reference card, its popover and the palette's *In the realm* rows.
 *
 * Out of `ReferenceDetail` (todo 733), so `lib/paletteFind.ts` reads it
 * without importing a component. See `mudengine-ui` › `parts/tables.md`.
 */
import { damageRangeText } from './figures';
import { t } from './i18n';
import type { ReferredTable } from '@shared/abilities';
import { DENOMINATIONS } from '@shared/character';
import { STOCK_COIN, stockPlural, type CoinMaxima } from '@shared/coins';
import type { Numbered } from '@shared/entities';
import type { FightSummary } from '@shared/fights';
import type { EquipBlock } from '@shared/gear';
import { ITEM_KIND_WORD } from '@shared/items';
import type { MobLoreEntry } from '@shared/lore';
import type { ItemRarity } from '@shared/rarity';
import type { RowPeace } from '@shared/mobRules';
import type { Verdict } from '@shared/verdict';
import type { ItemSeen, ItemWorn } from '@shared/itemSeen';
import type { WornBeside } from '@shared/wornBeside';
import type {
  MobPlaces,
  WorldClass,
  WorldItem,
  WorldLookup,
  WorldMob,
  WorldRace,
  WorldSpell
} from '@shared/world';

/** One thing the realm answered with, whatever kind of thing it is. */
export type ReferenceEntry =
  | {
      kind: 'mob';
      name: string;
      mob: WorldMob;
      learned: MobLoreEntry | null;
      fights: FightSummary | null;
      /** The rows of the spells the answer's monsters fight with, by id. */
      spells: Readonly<Record<number, WorldSpell>>;
      /** *Can I fight this?* — against the character as it stands; null when the realm cannot weigh it. */
      verdict: Verdict | null;
      /** Where the realm puts it; null where it puts it nowhere. See `MobPlaces`. */
      places: MobPlaces | null;
      /** The character's row saying it does not attack first; null where none does. */
      peace: RowPeace | null;
    }
  /** `rarity` is null where the lookup carried none; `seen` is newest first. */
  | {
      kind: 'item';
      name: string;
      item: WorldItem;
      rarity: ItemRarity | null;
      seen: readonly ItemSeen[];
      /** Who wore it at the last look at them, newest first. */
      worn: readonly ItemWorn[];
      /** Beside what the character wears in the slot; null where it cannot wear it. */
      beside: WornBeside | null;
      /** What stops the character using it; null where nothing known does. */
      blocked: EquipBlock | null;
    }
  | { kind: 'spell'; name: string; spell: WorldSpell }
  | { kind: 'race'; name: string; race: WorldRace }
  | { kind: 'class'; name: string; className: WorldClass };

export function flattenLookup(found: WorldLookup): ReferenceEntry[] {
  return [
    ...found.mobs.map((mob): ReferenceEntry => ({
      kind: 'mob',
      name: mob.name,
      mob,
      learned: found.learned?.[mob.name] ?? null,
      fights: found.fights?.[mob.name] ?? null,
      spells: found.fightSpells ?? NO_SPELLS,
      verdict: found.verdicts?.[mob.name] ?? null,
      places: found.mobPlaces?.[mob.name] ?? null,
      peace: found.rowPeace?.[mob.name] ?? null
    })),
    ...found.items.map((item): ReferenceEntry => ({
      kind: 'item',
      name: item.name,
      item,
      rarity: found.rarity?.[item.id] ?? null,
      seen: found.seen?.[item.id] ?? [],
      worn: found.worn?.[item.id] ?? [],
      beside: found.beside?.[item.id] ?? null,
      blocked: found.blocked?.[item.id] ?? null
    })),
    ...found.spells.map((spell): ReferenceEntry => ({ kind: 'spell', name: spell.name, spell })),
    ...found.races.map((race): ReferenceEntry => ({ kind: 'race', name: race.name, race })),
    ...found.classes.map((entry): ReferenceEntry => ({
      kind: 'class',
      name: entry.name,
      className: entry
    }))
  ];
}

/**
 * The one row a clicked name opens. The exact name when the realm has it,
 * otherwise the first match, because a clicked name is one specific thing and
 * a list to choose from would be the panel asking a question it was just told
 * the answer to. Where the name was printed as a row of a known table, that
 * table's row comes first: the spell `golden vial` and the item that casts it
 * share the name, and an item's `CastsSp` names the spell.
 */
export function chosenEntry(
  entries: readonly ReferenceEntry[],
  name: string,
  table?: ReferredTable
): ReferenceEntry | null {
  const asked = name.toLowerCase();
  const exact = entries.filter((found) => found.name.toLowerCase() === asked);
  return exact.find((found) => found.kind === table) ?? exact[0] ?? entries[0] ?? null;
}

/** How many uses an item has, as every surface words it (`-1` is for ever). */
export function usesText(uses: number): string {
  if (uses === -1) return t('cards.reference.item.usesUnlimited');
  if (uses === 1) return t('cards.reference.item.usesOnce');
  return t('cards.reference.item.usesMany', { count: uses });
}

/**
 * The word in the chip beside a name: what kind of thing this is.
 *
 * An item says which *kind* of item when the realm knows — armour, weapon,
 * scroll — because "item" beside a broadsword is a label that says nothing.
 */
export function entryWord(entry: ReferenceEntry): string {
  if (entry.kind === 'mob') return t('cards.reference.kind.monster');
  if (entry.kind === 'spell') return t('cards.reference.kind.spell');
  if (entry.kind === 'race') return t('cards.reference.kind.race');
  if (entry.kind === 'class') return t('cards.reference.kind.class');
  return entry.item.kind === undefined
    ? t('cards.reference.kind.item')
    : ITEM_KIND_WORD[entry.item.kind];
}

/**
 * What identifies one row of the matches list.
 *
 * The realm names two spells `maelstrom` and two `magic armour` — its own rows
 * disagree about the level and one lookup returns both — so kind and name is
 * not a unique key. React handed a duplicate key loses the ability to delete
 * the older of the pair: the row stays in the document after the answer that
 * held it has gone. Typing `ma` and then narrowing to `magic miss` left those
 * two dead rows sitting above the two-row answer, with the highlight correctly
 * on a live row and the pointer over a corpse — which reads as the selection
 * being off by two.
 *
 * The position in the answer is what this list is addressed by everywhere else
 * — the highlight is an index, and hovering points at one — so it is what a row
 * is keyed by too, and a realm that repeats a name cannot break it.
 */
export function entryKey(entry: ReferenceEntry, index: number): string {
  return `${index}:${entry.kind}:${entry.name}`;
}

/**
 * The realm row a match is, whichever kind of thing it is.
 *
 * Four of the five kinds are looked up *as rows* and answer with their own
 * number: two spells named `maelstrom` come back as two entries, and four
 * `void sphere` rows as four. A monster is the exception — the fold is by
 * name, so it answers with `ids` and with the `row` a room settled it to.
 */
export function entryNumber(entry: ReferenceEntry): Numbered {
  switch (entry.kind) {
    case 'mob':
      return entry.mob;
    case 'item':
      return entry.item;
    case 'spell':
      return entry.spell;
    case 'race':
      return entry.race;
    case 'class':
      return entry.className;
  }
}

const NO_SPELLS: Readonly<Record<number, WorldSpell>> = {};

/**
 * The most of each coin a monster is made with, highest coin first, in the
 * stock server's names; null where it carries none or the realm states none.
 */
export function cashText(coins: CoinMaxima | undefined): string | null {
  if (coins === undefined) return null;
  const held = DENOMINATIONS.filter((coin) => coins[coin] > 0).map(
    (coin) =>
      `${coins[coin].toLocaleString()} ${coins[coin] === 1 ? STOCK_COIN[coin] : stockPlural(coin)}`
  );
  return held.length === 0 ? null : t('cards.reference.mob.cashFigure', { coins: held.join(', ') });
}

/**
 * Whether this spell states its magnitude in columns of its own.
 *
 * The test the `magnitudeElsewhere` reading turns on, and it is asked of the
 * data rather than of a list of ability ids: a spell carrying a power, a cap or
 * a growth has said how much somewhere, so a zero in an `Abil-n` row is the
 * realm declining to repeat it. A spell with none of the three has said only
 * the zero, and the zero is drawn.
 */
export function statesOwnMagnitude(spell: WorldSpell): boolean {
  return (
    spell.power !== undefined ||
    spell.cap !== undefined ||
    spell.minGrowth !== undefined ||
    spell.maxGrowth !== undefined
  );
}

/** The monster's health figure, honest about a range the rows disagree on. */
export function mobHealth(mob: WorldMob): string {
  return mob.span
    ? t('cards.reference.mob.healthRange', { low: mob.span[0], high: mob.span[1] })
    : t('cards.reference.mob.healthSingle', { hp: mob.hp });
}

/** The one figure a list row carries: the one that says how big it is. */
export function entryFigure(entry: ReferenceEntry): string | null {
  if (entry.kind === 'mob') return mobHealth(entry.mob);
  if (entry.kind === 'spell')
    return entry.spell.level === undefined
      ? null
      : t('cards.reference.spell.levelFigure', { level: entry.spell.level });
  /*
   * A race's figure is its strength ceiling and a class's is how well it
   * fights: the one number somebody scanning a list of either is comparing
   * them by. Null where the realm does not state it, never a zero.
   */
  if (entry.kind === 'race')
    return entry.race.str === undefined
      ? null
      : t('cards.reference.race.strFigure', { high: entry.race.str[1] });
  if (entry.kind === 'class')
    return entry.className.combat === undefined
      ? null
      : t('cards.reference.class.combatFigure', { combat: entry.className.combat });
  const { item } = entry;
  if (item.weapon) return damageRangeText(item.weapon);
  if (item.armour?.ac !== undefined)
    return t('cards.reference.item.armour.acFigure', { ac: item.armour.ac });
  return item.price === undefined ? null : String(item.price);
}

/** A monster's armour and damage resist, `—` for the one the realm leaves out; null where it states neither. */
export function mobDefence(mob: Pick<WorldMob, 'armour' | 'damageResist'>): string | null {
  if (mob.armour === undefined && mob.damageResist === undefined) return null;
  return t('cards.reference.mob.defenceFigure', {
    ac: mob.armour ?? '—',
    dr: mob.damageResist ?? '—'
  });
}

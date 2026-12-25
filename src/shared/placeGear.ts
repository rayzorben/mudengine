/**
 * What a place hits with, by element, and which carried armour resists it
 * (todo 69). Pure: the room spell and the monsters standing in the room in,
 * slot → item out.
 *
 * `Spell.CheckResistance` takes a cold, fire, stone, lightning or water
 * cast's damage down by the target's resistance to that element, in percent,
 * for every damage spell whoever casts it: a monster's spell attack, its
 * between-round cast and a room's own spell (`ApplyRoomCastSpell`, every
 * `RoomSpellTickTime` = 6 s). Census: `todo/69-element-census.txt`.
 * A carried item that negates the room's own harmful spell is worn there
 * too, whatever the trade: Misty Bog's swamp poison is poison, which no
 * resistance takes anything off, and swamp boots negate it (the user,
 * 2026-12-18, for the giant two-headed troll).
 * See `mudengine-automation` › *The room's own armour is a layer of the kit*.
 */
import { HAZARD_ABILITY, HURTS } from './abilities';
import type { PlaceSource } from './gear';
import { gearFiguresOf, gearTrade, type GearWeighing, type TradePart } from './gearWeighing';
import { ROUND_SECONDS, spellSlots, woundOf } from './menace';
import { RESIST_ABILITY, type SpellElement } from './spellDamage';
import type { MobProfile, WorldSpell } from './world';

/** The elements a resistance takes damage off; normal and poison have none to wear. */
export type ResistElement = Exclude<SpellElement, 'normal' | 'poison'>;

export const RESIST_ELEMENTS = Object.keys(RESIST_ABILITY) as readonly ResistElement[];

/** Hit points a round the place deals in each element, where it deals any. */
export type Exposure = Partial<Record<ResistElement, number>>;

/** What a place deals by element, and who deals each element. */
export interface PlaceExposure {
  hits: Exposure;
  from: Partial<Record<ResistElement, readonly PlaceSource[]>>;
  /** The room's own spell where it hurts, which a worn item may negate; null where it has none. */
  roomSpell: { id: number; name: string } | null;
}

/** A monster standing in the room, as the place reads it: its name and its realm rows. */
export interface PlaceMonster {
  name: string;
  profiles?: readonly MobProfile[];
}

/**
 * `RoomSpellTickTime` (`TimedEvents/TimedEventManager.cs:24`), in seconds.
 * Every `TimedEvent` is shortened by the same `GameSpeed.Multiplier`, so its
 * ratio to `ROUND_SECONDS` holds at any realm speed.
 */
export const ROOM_SPELL_TICK_SECONDS = 6;

/** Damage the server takes a resistance off (`DamageNoMR`, `DamageWithMR`). */
function damages(spell: WorldSpell): boolean {
  return (spell.abilities ?? []).some(
    ([ability]) => ability === HAZARD_ABILITY.damage || ability === HAZARD_ABILITY.damageWithMr
  );
}

function resistible(spell: WorldSpell | null): spell is WorldSpell & { element: ResistElement } {
  return (
    spell !== null &&
    spell.element !== undefined &&
    spell.element in RESIST_ABILITY &&
    damages(spell)
  );
}

/**
 * One cast's mean damage, as `menace` prices it. Magic resistance is left
 * unread: the most a cast can do is the unsafe case.
 */
function meanWound(spell: WorldSpell, level: number): number {
  const wound = woundOf(spell, level, { magicRes: null });
  return wound === null ? 0 : (wound.low + wound.high) / 2;
}

function add(into: PlaceExposure, element: ResistElement, hp: number, by: PlaceSource): void {
  if (hp <= 0) return;
  into.hits[element] = (into.hits[element] ?? 0) + hp;
  into.from[element] = [...(into.from[element] ?? []), by];
}

/**
 * One monster row's elemental damage a round, through `spellSlots` as the
 * menace counts it. Every blow is taken to land: the character's defence is
 * not read here, and more damage is the unsafe case.
 */
function profileExposure(
  profile: MobProfile,
  spellById: (id: number) => WorldSpell | null
): Exposure {
  const out: Exposure = {};
  for (const slot of spellSlots(profile, () => 1)) {
    const spell = spellById(slot.spell);
    if (!resistible(spell)) continue;
    const hp = slot.perRound * meanWound(spell, slot.level);
    if (hp > 0) out[spell.element] = (out[spell.element] ?? 0) + hp;
  }
  return out;
}

/**
 * What a room deals by element: its own spell, and the worst of each row of
 * each monster standing in it. The worst rather than an average, because a
 * row the client cannot tell apart from its namesakes is the unsafe case. A
 * monster the lair could spawn counts nothing until it is in the room: the
 * swap is one `wear`, and dressing for an empty lair gave up a priest's
 * fifty mana for a spirit assassin that was not there (2026-12-09).
 */
export function exposureAt(
  roomSpell: WorldSpell | null,
  monsters: readonly PlaceMonster[],
  spellById: (id: number) => WorldSpell | null
): PlaceExposure {
  const hurts = roomSpell !== null && (roomSpell.abilities ?? []).some(([id]) => HURTS.has(id));
  const out: PlaceExposure = {
    hits: {},
    from: {},
    roomSpell: hurts ? { id: roomSpell.id, name: roomSpell.name } : null
  };
  if (resistible(roomSpell))
    add(
      out,
      roomSpell.element,
      (meanWound(roomSpell, 0) * ROUND_SECONDS) / ROOM_SPELL_TICK_SECONDS,
      { kind: 'room', spell: roomSpell.name }
    );
  for (const mob of monsters) {
    const rows = (mob.profiles ?? []).map((profile) => profileExposure(profile, spellById));
    for (const element of RESIST_ELEMENTS) {
      const worst = Math.max(0, ...rows.map((row) => row[element] ?? 0));
      add(out, element, worst, { kind: 'mob', name: mob.name });
    }
  }
  return out;
}

/**
 * Who deals the elements the chosen items resist, each once, in the order
 * they were added: what the notice names.
 */
export function sourcesResisted(
  exposure: PlaceExposure,
  chosen: ReadonlyArray<Pick<PlaceItem, 'abilities'>>
): PlaceSource[] {
  const out: PlaceSource[] = [];
  for (const element of RESIST_ELEMENTS) {
    if (!chosen.some((item) => resistanceTo(item, element) > 0)) continue;
    for (const source of exposure.from[element] ?? []) {
      if (!out.some((seen) => samePlaceSource(seen, source))) out.push(source);
    }
  }
  return out;
}

function samePlaceSource(a: PlaceSource, b: PlaceSource): boolean {
  return a.kind === 'room'
    ? b.kind === 'room' && a.spell === b.spell
    : b.kind === 'mob' && a.name === b.name;
}

/** A piece of armour as the choice reads it. */
export interface PlaceItem {
  name: string;
  /** The kit's slot key (`kitFor`), lowercased. */
  slot: string;
  equipped: boolean;
  /** The realm's `[id, value]` pairs; absent is unknown, and an unknown item is never chosen. */
  abilities: ReadonlyArray<readonly [number, number]> | undefined;
  /**
   * `Items.ArmourClass` and `DamageResist`, or null where the realm states no
   * armour row for the item. Absent figures on an armour row are the realm's
   * zero (`Catalogue`), so this is `{ ac: 0, dr: 0 }` and not null for them.
   */
  armour: { ac: number; dr: number } | null;
  /** Spell ids a worn copy takes off its wearer (`WorldItem.negates`). */
  negates: readonly number[];
  /** The realm's row refuses this character (`equipBlock`): a level short, another class. */
  unwearable?: true;
}

/** An item's resistance to one element, in per cent, its rows summed. */
function resistanceTo(item: Pick<PlaceItem, 'abilities'>, element: ResistElement): number {
  return (item.abilities ?? [])
    .filter(([ability]) => ability === RESIST_ABILITY[element])
    .reduce((sum, [, value]) => sum + value, 0);
}

/** Hit points a round an item saves at a place: each element's damage times its resistance. */
export function savedBy(item: Pick<PlaceItem, 'abilities'>, exposure: Exposure): number {
  let saved = 0;
  for (const element of RESIST_ELEMENTS) {
    const hp = exposure[element];
    if (hp === undefined) continue;
    saved += (hp * Math.min(100, resistanceTo(item, element))) / 100;
  }
  return saved;
}

/** `PlaceItem` as `gearFiguresOf` reads an item: its armour row, where it has one. */
function figuresOf(item: PlaceItem): ReturnType<typeof gearFiguresOf> {
  return gearFiguresOf({
    ...(item.armour === null ? {} : { armour: item.armour }),
    ...(item.abilities === undefined ? {} : { abilities: item.abilities })
  });
}

/** A carried item that would have saved enough, left in the pack, and what wearing it would give up. */
export interface PlaceRefused {
  item: PlaceItem;
  worn: string;
  /** Armour class and the abilities the gear weights count, lost; null while the class is unread. */
  lost: readonly TradePart[] | null;
}

/** The armour to wear, slot → item, and the slots kept as they are though an item would have saved enough. */
export interface PlaceChoice {
  wear: Map<string, string>;
  refused: PlaceRefused[];
}

/**
 * For each slot, the carried item that saves the most at this place over what
 * is worn there, by at least `minSaved` hit points a round, and gives up
 * nothing the worn item gives: armour class and every ability the gear
 * weights count for this character (`gearTrade`, the floor gear's own test).
 * The head of Goru-Nezar's fifty mana came off a priest for a sapphire
 * emblem's cold resistance (2026-12-09). While the class is unread a worn
 * item is never swapped, as the floor gear swaps no armour then: mana would
 * count nothing. A slot whose worn item or candidate states no armour row is
 * left alone: trading known armour for an unknown is the unsafe guess.
 *
 * With two rings on, the item has to pass against both: which one comes off
 * is the kit's to say (`kitFor`, `roomFor`). Weighed against one while the
 * other came off, a ring went on and was refused again on the next line.
 */
export function placeChoice(
  exposure: Exposure,
  items: readonly PlaceItem[],
  minSaved: number,
  weighing: GearWeighing
): PlaceChoice {
  const out: PlaceChoice = { wear: new Map(), refused: [] };
  if (RESIST_ELEMENTS.every((element) => exposure[element] === undefined)) return out;
  const worn = items.filter((item) => item.equipped);
  const best = new Map<string, { item: PlaceItem; saved: number }>();
  const refused = new Map<string, PlaceRefused & { saved: number }>();
  for (const item of items) {
    if (item.equipped || item.abilities === undefined || item.armour === null) continue;
    const saved = savedBy(item, exposure);
    if (saved <= 0) continue;
    const there = worn.filter((each) => each.slot === item.slot);
    if (there.some((each) => each.armour === null)) continue;
    const gain = saved - Math.max(0, ...there.map((each) => savedBy(each, exposure)));
    if (gain < minSaved) continue;
    const trades = there.map((each) => ({
      worn: each.name,
      lost:
        weighing.casts === null ? null : gearTrade(figuresOf(item), figuresOf(each), weighing).lost
    }));
    const costly = trades.find(({ lost }) => lost === null || lost.length > 0);
    if (costly !== undefined) {
      const held = refused.get(item.slot);
      if (held === undefined || saved > held.saved) {
        refused.set(item.slot, { item, ...costly, saved });
      }
      continue;
    }
    const held = best.get(item.slot);
    if (held === undefined || saved > held.saved) best.set(item.slot, { item, saved });
  }
  for (const [slot, { item }] of best) out.wear.set(slot, item.name);
  for (const [slot, { item, worn: on, lost }] of refused) {
    if (!out.wear.has(slot)) out.refused.push({ item, worn: on, lost });
  }
  return out;
}

/**
 * The carried item to wear for the room's own spell, slot → item, where no
 * worn item negates it and a carried one does; none otherwise. The gear trade
 * is not asked: a negated spell does nothing at all, where a resistance takes
 * a share off. `items` is the pack as it is worn now, so whichever of two such
 * items is on is the one that stays.
 */
export function negatingChoice(
  roomSpell: PlaceExposure['roomSpell'],
  items: readonly PlaceItem[]
): Map<string, string> {
  const out = new Map<string, string>();
  if (roomSpell === null) return out;
  const negating = items.filter((item) => item.negates.includes(roomSpell.id));
  if (negating.some((item) => item.equipped)) return out;
  const pick = negating[0];
  if (pick !== undefined) out.set(pick.slot, pick.name);
  return out;
}

/**
 * The armour the room the character stands in calls for, by its own spell
 * and the monsters fought in it (`PlaceFoes`), and putting back what it replaced once
 * the character is somewhere that calls for none (todo 69). Composed into
 * `EquipmentManager`, whose kit it is laid into (`kitFor`'s `place`): below
 * any set the player wrote for the situation. The choice is `placeChoice`'s
 * and pure.
 *
 * A carried item that negates the room's own spell goes on there as well,
 * ahead of a resistance in the same slot (`negatingChoice`), and no set takes
 * it off there, whoever put it on (`PlaceLayer.held`).
 *
 * Room-spell areas are contiguous (98% of their rooms have every exit into
 * the same element, `todo/69-element-census.txt`), so dressing room by room
 * swaps at the edge of one and not in the middle.
 */
import { t } from '../app/i18n';
import type { CharacterState, RoomOccupant } from '../../shared/character';
import {
  NO_PLACE,
  type GearSituation,
  type PlaceKept,
  type PlaceLayer,
  type PlaceSource
} from '../../shared/gear';
import { tradeWords, type GearWeighing } from '../../shared/gearWeighing';
import { placesOf, sameItem } from '../../shared/items';
import {
  negatingChoice,
  placeChoice,
  sourcesResisted,
  type PlaceExposure,
  type PlaceItem,
  type PlaceMonster
} from '../../shared/placeGear';
import { roomAddress, type RoomId } from '../../shared/world';
import { PlaceFoes } from './PlaceFoes';

export interface PlaceGearSources {
  /** What the room and the monsters in it deal by element, or null where the realm cannot place the room. */
  exposureAt(room: RoomId, monsters: readonly PlaceMonster[]): PlaceExposure | null;
  /** The monsters here auto-combat would open on, and those that attack first (`AutoCombat.foes`). */
  foes(state: CharacterState): readonly RoomOccupant[];
  /** What a swap may not give up: the gear weights as they count for this character. */
  weighing(): GearWeighing;
  /** A carried item as the choice reads it, or null where the realm has no slot for it. */
  placeItem(item: CharacterState['inventory']['items'][number]): PlaceItem | null;
  /**
   * A trip is carrying items that are not the character's (the ganghouse
   * sort): none is worn for the room. Festus's sort picked up a sapphire
   * studded main-gauche and it went on over his golden chalice (2026-12-06).
   */
  carrying?(): boolean;
  /**
   * The items that, worn, stop the timed passage this room is under or has a
   * way into (`passageAt`); none where there is no passage.
   */
  passageStoppers(room: RoomId): readonly string[];
  /** The passage stoppers whose `wear` is out and unanswered (`StopperWear.goingOn`). */
  goingOn(): readonly string[];
}

export class PlaceGear {
  /** Slot → the item worn there before this module put the place's armour on. */
  private readonly replaced = new Map<string, string>();
  /** Slot → what this module last asked to wear there. */
  private wore = new Map<string, string>();
  /**
   * Slot → what this module put on there for a place, and whether the pack
   * has shown it worn since: kept after the place is left, so a `wear` still
   * on the wire is not taken for the player's own. Soul left the Misty Bog a
   * second before `You are now wearing swamp boots.` came back; the starsteel
   * plate boots were read as already back on and never owed again
   * (2026-12-20). `before` is what the slot held at the choice: of two rings,
   * the one missing once the item is on is the one it replaced.
   */
  private readonly dressed = new Map<
    string,
    { item: string; seen: boolean; before: readonly string[] }
  >();
  /** The pack as last read, kept while the listing is the same object and the level the same: `onCharacter` runs per line. */
  private read: {
    pack: CharacterState['inventory']['items'];
    level: number | null;
    items: PlaceItem[];
  } | null = null;
  /** The last room's exposure: realm data, asked once a room and company rather than once a line. */
  private exposed: { key: string; exposure: PlaceExposure | null } | null = null;
  /** Slot → what is worn there against the passage or the room's spell, as last read in a placed room (`held`). */
  private holding: ReadonlyMap<string, string> = new Map();
  /** The room's spell `holding` stops, as last read in a placed room; null for a passage's. */
  private holdingAgainst: string | null = null;
  /** Slot → what was worn there before the character came to a passage or put such an item on: what goes back after it. */
  private outside: ReadonlyMap<string, readonly string[]> = new Map();
  /** What was last worn in each slot of `wornIn`, a slot a swap is half through kept as it was (`filled`). */
  private lastWorn: ReadonlyMap<string, readonly string[]> = new Map();
  private wornIn: RoomId | null = null;
  /** The inventory listing `lastWorn` was read since: a new one says what is worn, with no swap half through. */
  private wornListed: number | null = null;
  private readonly foes: PlaceFoes;

  /** `refuses`: the server would not put this item on this session (`WearRefused`). */
  constructor(
    private readonly sources: PlaceGearSources,
    private readonly refuses: (item: string) => boolean = () => false
  ) {
    this.foes = new PlaceFoes((state) => sources.foes(state));
  }

  reset(): void {
    this.replaced.clear();
    this.wore = new Map();
    this.dressed.clear();
    this.exposed = null;
    this.read = null;
    this.holding = new Map();
    this.holdingAgainst = null;
    this.outside = new Map();
    this.lastWorn = new Map();
    this.wornIn = null;
    this.wornListed = null;
    this.foes.reset();
  }

  /** What this module last asked to wear, for the server's refusal of it. */
  get asked(): readonly string[] {
    return [...this.wore.values()];
  }

  /** The server would not put this on, so it replaced nothing and nothing is owed for it. */
  notWorn(item: string): void {
    for (const [slot, put] of [...this.dressed]) {
      if (!sameItem(put.item, item)) continue;
      this.dressed.delete(slot);
      this.replaced.delete(slot);
    }
  }

  /**
   * What is on for a place until what it replaced is back on: never the
   * character's own, and the first to come off a full hand or wrist.
   */
  get lent(): readonly string[] {
    return [...this.dressed.values()].map((put) => put.item);
  }

  /**
   * What is worn against the timed passage here or a step ahead (`StopperWear`
   * puts it on before the step in) or against this room's own spell, slot →
   * item: no set takes it off until the character is out. What it replaced is
   * the place's to put back. Cretin's resting set had his sparkling pendant
   * over the phoenix feather in the lava tubes, and he rested in the magma
   * heat (2026-12-24).
   */
  private held(state: CharacterState, exposure: PlaceExposure | null): ReadonlyMap<string, string> {
    const here = roomAddress(state.room);
    // An unplaced room says nothing about either, so what is held stays held.
    if (here === null || exposure === null) return this.holding;
    const stoppers = this.sources.passageStoppers(here);
    const spell = exposure.roomSpell;
    const worn = this.itemsOf(state).filter((item) => item.equipped);
    this.holding = new Map(
      worn
        .filter(
          (item) =>
            stoppers.some((name) => sameItem(item.name, name)) ||
            (spell !== null && item.negates.includes(spell.id))
        )
        .map((item) => [item.slot, item.name])
    );
    if (this.holding.size === 0) {
      const names = wornBySlot(worn);
      // Where one is called for, a slot just emptied is a swap half read.
      this.outside = stoppers.length > 0 || spell !== null ? filled(names, this.outside) : names;
    }
    for (const [slot, item] of this.holding) this.owe(slot, item, worn);
    return this.holding;
  }

  /** Records what a held item replaced: of two rings, the one no longer worn. */
  private owe(slot: string, item: string, worn: readonly PlaceItem[]): void {
    const before = this.outside.get(slot) ?? [];
    if (before.some((name) => sameItem(name, item))) return;
    // Which ring came off is known only now; a one-place slot's is known at the choice.
    if (this.replaced.has(slot) && placesOf(slot) === 1) return;
    const was = before.find((name) => !worn.some((each) => sameItem(each.name, name)));
    if (was === undefined) return;
    this.replaced.set(slot, was);
    this.dressed.set(slot, { item, seen: true, before });
  }

  private itemsOf(state: CharacterState): PlaceItem[] {
    const pack = state.inventory.items;
    const level = state.progress.level;
    if (this.read?.pack !== pack || this.read.level !== level) {
      const items = pack.flatMap((item) => {
        const read = this.sources.placeItem(item);
        return read === null ? [] : [read];
      });
      this.read = { pack, level, items };
    }
    return this.read.items;
  }

  /** What this room and the monsters fought in it deal, or null where the room is not placed. */
  private exposureOf(state: CharacterState, target: string | null): PlaceExposure | null {
    const foes = this.foes.here(state, target);
    const room = roomAddress(state.room);
    if (room === null) return null;
    const monsters = monstersAmong(foes);
    const key = [room, ...monsters.map((mob) => mob.name)].join('\n');
    if (this.exposed?.key !== key) {
      this.exposed = { key, exposure: this.sources.exposureAt(room, monsters) };
    }
    return this.exposed.exposure;
  }

  /** Marks what this module put on as worn once the pack shows it, and of two rings, which one it replaced. */
  private seeDressed(items: readonly PlaceItem[]): void {
    for (const [slot, put] of this.dressed) {
      const worn = items.filter((item) => item.equipped && item.slot === slot);
      if (put.seen || !worn.some((item) => sameItem(item.name, put.item))) continue;
      put.seen = true;
      const was = put.before.find((name) => !worn.some((item) => sameItem(item.name, name)));
      if (placesOf(slot) > 1 && was !== undefined) this.replaced.set(slot, was);
    }
  }

  /**
   * Forget a replaced item the pack no longer holds (sold, dropped, lost in a
   * death), and adopt what someone else put in a dressed slot: better gear off
   * the floor (todo 77) or the player's own `wear` is what goes back there. An item
   * a set other than the default names (`lentBySets`) is on for a rest or a fight, and of two
   * rings the other finger's is no replacement: neither is adopted.
   */
  private followChanges(items: readonly PlaceItem[], lentBySets: readonly string[]): void {
    for (const [slot, was] of [...this.replaced]) {
      const worn = items.find((item) => item.equipped && item.slot === slot);
      const ours = this.wore.get(slot) ?? this.dressed.get(slot)?.item;
      if (
        worn !== undefined &&
        placesOf(slot) === 1 &&
        !lentBySets.some((name) => sameItem(name, worn.name)) &&
        !sameItem(worn.name, was) &&
        (ours === undefined || !sameItem(worn.name, ours))
      ) {
        this.replaced.set(slot, worn.name);
      } else if (!items.some((item) => sameItem(item.name, was))) {
        this.replaced.delete(slot);
        this.dressed.delete(slot);
      }
    }
  }

  /**
   * The pack with a slot a swap is half through read as it was before:
   * `You have removed` is a line ahead of `You are now wearing`, and a choice
   * made between the two weighed the item against an empty slot, where it
   * gives up nothing. Cretin's phoenix feather was asked for at each removal
   * of his Crest of Arlysia and refused once the Crest was back on, several
   * times a second (2026-12-25). A new room or inventory listing starts afresh,
   * so a slot the player emptied is bare from then on.
   */
  private settled(state: CharacterState, items: readonly PlaceItem[]): readonly PlaceItem[] {
    const here = roomAddress(state.room);
    const now = wornBySlot(items.filter((item) => item.equipped));
    const { listedAt } = state.inventory;
    if ((here !== null && here !== this.wornIn) || listedAt !== this.wornListed) {
      this.wornIn = here ?? this.wornIn;
      this.wornListed = listedAt;
      this.lastWorn = now;
      return items;
    }
    const last = (this.lastWorn = filled(now, this.lastWorn));
    return items.map((item) => {
      const was = last.get(item.slot);
      if (item.equipped || was === undefined || was === now.get(item.slot)) return item;
      return was.some((name) => sameItem(name, item.name)) ? { ...item, equipped: true } : item;
    });
  }

  /**
   * The layer for the kit now. Nothing is put back while a fight is running:
   * a swap back mid-fight is a round spent on the wrong side of the edge.
   * `minSaved` is the hit points a round a swap has to save
   * (`automation.gear.resistMinSaved`), `lentBySets` what the sets other than the default name.
   */
  layer(
    state: CharacterState,
    fight: Pick<GearSituation, 'fighting' | 'target'>,
    minSaved: number,
    lentBySets: readonly string[]
  ): PlaceLayer {
    const exposure = this.exposureOf(state, fight.target);
    const worn = this.held(state, exposure);
    const items = this.itemsOf(state);
    this.seeDressed(items);
    this.followChanges(items, lentBySets);
    // One the character cannot wear, or the server refused, is no choice: the next one is.
    const usable = items.filter(
      (item) => item.equipped || (item.unwearable !== true && !this.refuses(item.name))
    );
    // Chosen against what was on before this module dressed the slot, so the
    // place's armour, once worn, is chosen again rather than swapped back.
    const baseline = this.settled(state, usable).map((item) => {
      const was = this.replaced.get(item.slot);
      if (was === undefined) return item;
      // The ring on the other finger is still worn; only this module's own is not.
      const other =
        placesOf(item.slot) > 1 &&
        item.equipped &&
        !sameItem(item.name, this.dressed.get(item.slot)?.item ?? '');
      return { ...item, equipped: other || sameItem(item.name, was) };
    });
    const choice =
      exposure === null
        ? { wear: new Map<string, string>(), refused: [] }
        : placeChoice(exposure.hits, baseline, minSaved, this.sources.weighing());
    const negating =
      exposure === null ? new Map<string, string>() : negatingChoice(exposure.roomSpell, usable);
    // Held from the choice on: an unplaced room before the `wear` lands keeps it too.
    const held = (this.holding = new Map([...worn, ...negating]));
    const heldAgainst = this.stops(held, exposure);
    // A resistance is no choice in a slot that is held.
    const wear = new Map([...[...choice.wear].filter(([slot]) => !held.has(slot)), ...negating]);
    const chosen = items.filter((item) =>
      [...wear.values()].some((name) => sameItem(item.name, name))
    );
    const resisted = exposure === null ? [] : sourcesResisted(exposure, chosen);
    const negated = negating.size > 0 ? (exposure?.roomSpell ?? null) : null;
    const against =
      negated === null ||
      resisted.some((source) => source.kind === 'room' && source.spell === negated.name)
        ? resisted
        : [...resisted, { kind: 'room' as const, spell: negated.name }];
    const kept: PlaceKept[] =
      exposure === null
        ? []
        : choice.refused
            .filter(({ item }) => !held.has(item.slot))
            .map(({ item, worn: on, lost }) => ({
              item: item.name,
              worn: on,
              lost,
              against: sourcesResisted(exposure, [item])
            }));
    for (const [slot] of wear) {
      if (this.replaced.has(slot)) continue;
      const was = baseline.find((item) => item.equipped && item.slot === slot);
      if (was !== undefined) this.replaced.set(slot, was.name);
    }
    this.wore = wear;
    for (const [slot, name] of wear) {
      if (this.replaced.has(slot) && !sameItem(this.dressed.get(slot)?.item ?? '', name)) {
        const before = baseline
          .filter((item) => item.equipped && item.slot === slot)
          .map((item) => item.name);
        this.dressed.set(slot, { item: name, seen: false, before });
      }
    }
    // An unplaced room or a running fight keeps what is on: neither undresses.
    if (exposure === null || fight.fighting)
      return { wear, putBack: new Map(), against, kept, held, heldAgainst };
    return { wear, putBack: this.owedBack(items, wear), against, kept, held, heldAgainst };
  }

  /** The layer with the room's armour switched off: what is held stays on, and what it replaced goes back after it. */
  putBackOnly(
    state: CharacterState,
    fight: Pick<GearSituation, 'fighting' | 'target'>,
    lentBySets: readonly string[]
  ): PlaceLayer {
    const exposure = this.exposureOf(state, fight.target);
    const held = this.held(state, exposure);
    const heldAgainst = this.stops(held, exposure);
    const items = this.itemsOf(state);
    this.followChanges(items, lentBySets);
    if (fight.fighting || roomAddress(state.room) === null)
      return { ...NO_PLACE, held, heldAgainst };
    return { ...NO_PLACE, held, heldAgainst, putBack: this.owedBack(items, NO_PLACE.wear) };
  }

  /**
   * The room's own spell, where something held stops it; null where only a
   * passage's is held. An unplaced room keeps the last placed one's answer.
   */
  private stops(held: ReadonlyMap<string, string>, exposure: PlaceExposure | null): string | null {
    if (exposure === null) return this.holdingAgainst;
    const spell = exposure.roomSpell;
    if (spell === null) return (this.holdingAgainst = null);
    const names = [...held.values()];
    const stopped = (this.read?.items ?? []).some(
      (item) => item.negates.includes(spell.id) && names.some((name) => sameItem(name, item.name))
    );
    return (this.holdingAgainst = stopped ? spell.name : null);
  }

  /** Slot → what this module replaced there and nothing here calls for now, less what is back on. */
  private owedBack(
    items: readonly PlaceItem[],
    wear: ReadonlyMap<string, string>
  ): ReadonlyMap<string, string> {
    const putBack = new Map<string, string>();
    for (const [slot, name] of this.replaced) {
      if (wear.has(slot) || this.holding.has(slot)) continue;
      const back = items.find((item) => sameItem(item.name, name) && item.equipped);
      if (back === undefined) putBack.set(slot, name);
      // Back on, and nothing of this module's still on its way to the slot.
      else if (this.dressed.get(slot)?.seen !== false) {
        this.replaced.delete(slot);
        this.dressed.delete(slot);
      }
    }
    return putBack;
  }
}

/** A set's item left in the pack because its slot is held. */
export interface PlaceWithheld {
  item: string;
  held: string;
}

/** What of a set's `wear` the held slots keep off. */
export function withheldBy(
  layer: PlaceLayer,
  wear: readonly string[],
  kit: ReadonlyMap<string, string>,
  slotOf: (item: string) => string | null
): PlaceWithheld[] {
  return wear.flatMap((item) => {
    const held = layer.held?.get(slotOf(item)?.toLowerCase() ?? '');
    const on = [...kit.values()].some((name) => sameItem(name, item));
    return held === undefined || on ? [] : [{ item, held }];
  });
}

/** Why a set's item stayed off, as the notice says it. */
export function placeWithheldWords(
  { item, held }: PlaceWithheld,
  set: string,
  against: string | null
): string {
  return against === null
    ? t('automation.gear.placeHeldPassage', { held, item, set })
    : t('automation.gear.placeHeld', {
        held,
        item,
        set,
        against: placeSourcesWords([{ kind: 'room', spell: against }])
      });
}

/** Why a resisting item stayed in the pack, as the notice says it. */
export function placeKeptWords(kept: PlaceKept): string {
  const against = placeSourcesWords(kept.against);
  return kept.lost === null
    ? t('automation.gear.placeKeptUnread', { item: kept.item, worn: kept.worn, against })
    : t('automation.gear.placeKept', {
        item: kept.item,
        worn: kept.worn,
        against,
        lost: tradeWords(kept.lost)
      });
}

/** Who deals the damage, as a notice names them. */
export function placeSourcesWords(sources: readonly PlaceSource[]): string {
  return sources.map(placeSourceWords).join(', ');
}

/** A source as the notice names it: the monster's name, or the room's spell. */
function placeSourceWords(source: PlaceSource): string {
  switch (source.kind) {
    case 'room':
      return t('automation.gear.placeRoomSpell', { spell: source.spell });
    case 'mob':
      return source.name;
    default: {
      const never: never = source;
      return never;
    }
  }
}

/** The names worn in each slot. */
function wornBySlot(worn: readonly PlaceItem[]): Map<string, readonly string[]> {
  const names = new Map<string, readonly string[]>();
  for (const { slot, name } of worn) names.set(slot, [...(names.get(slot) ?? []), name]);
  return names;
}

/** `now`, with each slot holding fewer than `before` read as it was then: a swap half read. */
function filled(
  now: ReadonlyMap<string, readonly string[]>,
  before: ReadonlyMap<string, readonly string[]>
): Map<string, readonly string[]> {
  const names = new Map(now);
  for (const [slot, was] of before) {
    if ((now.get(slot)?.length ?? 0) < was.length) names.set(slot, was);
  }
  return names;
}

/** These monsters as the realm names them; one it cannot name counts nothing. */
function monstersAmong(foes: readonly RoomOccupant[]): PlaceMonster[] {
  return foes.flatMap((who) =>
    who.kind === 'mob' && who.mob !== undefined
      ? [
          {
            name: who.name,
            ...(who.mob.profiles === undefined ? {} : { profiles: who.mob.profiles })
          }
        ]
      : []
  );
}

/**
 * The armour the room the character stands in calls for, by its own spell
 * and the monsters standing in it, and putting back what it replaced once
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
import type { CharacterState } from '../../shared/character';
import { NO_PLACE, type PlaceKept, type PlaceLayer, type PlaceSource } from '../../shared/gear';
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

export interface PlaceGearSources {
  /** What the room and the monsters in it deal by element, or null where the realm cannot place the room. */
  exposureAt(room: RoomId, monsters: readonly PlaceMonster[]): PlaceExposure | null;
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
   * (2026-12-20).
   */
  private readonly dressed = new Map<string, { item: string; seen: boolean }>();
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

  /** `refuses`: the server would not put this item on this session (`WearRefused`). */
  constructor(
    private readonly sources: PlaceGearSources,
    private readonly refuses: (item: string) => boolean = () => false
  ) {}

  reset(): void {
    this.replaced.clear();
    this.wore = new Map();
    this.dressed.clear();
    this.exposed = null;
    this.read = null;
    this.holding = new Map();
    this.holdingAgainst = null;
    this.outside = new Map();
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
  private held(state: CharacterState): ReadonlyMap<string, string> {
    const here = roomAddress(state.room);
    const exposure = here === null ? null : this.exposureAt(here, state);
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
      const names = new Map<string, readonly string[]>();
      for (const { slot, name } of worn) names.set(slot, [...(names.get(slot) ?? []), name]);
      // Where one is called for, a slot just emptied is a swap half read:
      // `You have removed` is a line ahead of `You are now wearing`.
      if (stoppers.length > 0 || spell !== null) {
        for (const [slot, was] of this.outside) {
          if ((names.get(slot)?.length ?? 0) < was.length) names.set(slot, was);
        }
      }
      this.outside = names;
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
    this.dressed.set(slot, { item, seen: true });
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

  private exposureAt(room: RoomId, state: CharacterState): PlaceExposure | null {
    const monsters = monstersIn(state);
    const key = [room, ...monsters.map((mob) => mob.name)].join('\n');
    if (this.exposed?.key !== key) {
      this.exposed = { key, exposure: this.sources.exposureAt(room, monsters) };
    }
    return this.exposed.exposure;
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
   * The layer for the kit now. Nothing is put back while a fight is running:
   * a swap back mid-fight is a round spent on the wrong side of the edge.
   * `minSaved` is the hit points a round a swap has to save
   * (`automation.gear.resistMinSaved`), `lentBySets` what the sets other than the default name.
   */
  layer(
    state: CharacterState,
    fighting: boolean,
    minSaved: number,
    lentBySets: readonly string[]
  ): PlaceLayer {
    const here = roomAddress(state.room);
    const exposure = here === null ? null : this.exposureAt(here, state);
    const worn = this.held(state);
    const items = this.itemsOf(state);
    for (const [slot, put] of this.dressed) {
      if (
        items.some((item) => item.equipped && item.slot === slot && sameItem(item.name, put.item))
      ) {
        put.seen = true;
      }
    }
    this.followChanges(items, lentBySets);
    // One the character cannot wear, or the server refused, is no choice: the next one is.
    const usable = items.filter(
      (item) => item.equipped || (item.unwearable !== true && !this.refuses(item.name))
    );
    // Chosen against what was on before this module dressed the slot, so the
    // place's armour, once worn, is chosen again rather than swapped back.
    const baseline = usable.map((item) => {
      const was = this.replaced.get(item.slot);
      return was === undefined ? item : { ...item, equipped: sameItem(item.name, was) };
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
      const was = items.find((item) => item.equipped && item.slot === slot);
      if (was !== undefined) this.replaced.set(slot, was.name);
    }
    this.wore = wear;
    for (const [slot, name] of wear) {
      if (this.replaced.has(slot) && !sameItem(this.dressed.get(slot)?.item ?? '', name)) {
        this.dressed.set(slot, { item: name, seen: false });
      }
    }
    // An unplaced room or a running fight keeps what is on: neither undresses.
    if (exposure === null || fighting)
      return { wear, putBack: new Map(), against, kept, held, heldAgainst };
    return { wear, putBack: this.owedBack(items, wear), against, kept, held, heldAgainst };
  }

  /** The layer with the room's armour switched off: what is held stays on, and what it replaced goes back after it. */
  putBackOnly(state: CharacterState, fighting: boolean, lentBySets: readonly string[]): PlaceLayer {
    const here = roomAddress(state.room);
    const held = this.held(state);
    const heldAgainst = this.stops(held, here === null ? null : this.exposureAt(here, state));
    const items = this.itemsOf(state);
    this.followChanges(items, lentBySets);
    if (fighting || here === null) return { ...NO_PLACE, held, heldAgainst };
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

/** The monsters standing in the room as the realm names them; one it cannot name counts nothing. */
function monstersIn(state: CharacterState): PlaceMonster[] {
  return state.room.occupants.flatMap((who) =>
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

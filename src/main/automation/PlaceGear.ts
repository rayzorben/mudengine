/**
 * The armour the room the character stands in calls for, by its own spell
 * and the monsters standing in it, and putting back what it replaced once
 * the character is somewhere that calls for none (todo 69). Composed into
 * `EquipmentManager`, whose kit it is laid into (`kitFor`'s `place`): below
 * any set the player wrote for the situation. The choice is `placeChoice`'s
 * and pure.
 *
 * A carried item that negates the room's own spell goes on there as well,
 * ahead of a resistance in the same slot (`negatingChoice`).
 *
 * Room-spell areas are contiguous (98% of their rooms have every exit into
 * the same element, `todo/69-element-census.txt`), so dressing room by room
 * swaps at the edge of one and not in the middle.
 */
import { t } from '../app/i18n';
import type { CharacterState } from '../../shared/character';
import { NO_PLACE, type PlaceKept, type PlaceLayer, type PlaceSource } from '../../shared/gear';
import { tradeWords, type GearWeighing } from '../../shared/gearWeighing';
import { sameItem } from '../../shared/items';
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
  /** The pack as last read, kept while the listing is the same object: `onCharacter` runs per line. */
  private read: { pack: CharacterState['inventory']['items']; items: PlaceItem[] } | null = null;
  /** The last room's exposure: realm data, asked once a room and company rather than once a line. */
  private exposed: { key: string; exposure: PlaceExposure | null } | null = null;
  /** Slot → the passage's stopper worn there, as last read in a placed room (`held`). */
  private holding: ReadonlyMap<string, string> = new Map();
  /** Slot → what was worn there before the character came to a passage: what goes back after it. */
  private outside: ReadonlyMap<string, string> = new Map();

  constructor(private readonly sources: PlaceGearSources) {}

  reset(): void {
    this.replaced.clear();
    this.wore = new Map();
    this.dressed.clear();
    this.exposed = null;
    this.read = null;
    this.holding = new Map();
    this.outside = new Map();
  }

  /**
   * What is worn against the timed passage here or a step ahead, slot → item:
   * `StopperWear` puts it on before the step in, and no set takes it off until
   * the character is out. What it replaced is the place's to put back.
   */
  held(state: CharacterState): ReadonlyMap<string, string> {
    const here = roomAddress(state.room);
    // An unplaced room says nothing about the passage, so what is held stays held.
    if (here === null) return this.holding;
    const stoppers = this.sources.passageStoppers(here);
    const worn = this.itemsOf(state.inventory.items).filter((item) => item.equipped);
    if (stoppers.length === 0) {
      this.holding = new Map();
      this.outside = new Map(worn.map((item) => [item.slot, item.name]));
      return this.holding;
    }
    this.holding = new Map(
      worn
        .filter((item) => stoppers.some((name) => sameItem(item.name, name)))
        .map((item) => [item.slot, item.name])
    );
    for (const [slot, item] of this.holding) {
      const was = this.outside.get(slot);
      if (was === undefined || sameItem(was, item) || this.replaced.has(slot)) continue;
      this.replaced.set(slot, was);
      this.dressed.set(slot, { item, seen: true });
    }
    return this.holding;
  }

  private itemsOf(pack: CharacterState['inventory']['items']): PlaceItem[] {
    if (this.read?.pack !== pack) {
      const items = pack.flatMap((item) => {
        const read = this.sources.placeItem(item);
        return read === null ? [] : [read];
      });
      this.read = { pack, items };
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
   * the floor (todo 77) or the player's own `wear` is what goes back there.
   */
  private followChanges(items: readonly PlaceItem[]): void {
    for (const [slot, was] of [...this.replaced]) {
      const worn = items.find((item) => item.equipped && item.slot === slot);
      const ours = this.wore.get(slot) ?? this.dressed.get(slot)?.item;
      if (
        worn !== undefined &&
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
   * (`automation.gear.resistMinSaved`).
   */
  layer(state: CharacterState, fighting: boolean, minSaved: number): PlaceLayer {
    const here = roomAddress(state.room);
    const exposure = here === null ? null : this.exposureAt(here, state);
    const items = this.itemsOf(state.inventory.items);
    for (const [slot, put] of this.dressed) {
      if (
        items.some((item) => item.equipped && item.slot === slot && sameItem(item.name, put.item))
      ) {
        put.seen = true;
      }
    }
    this.followChanges(items);
    // Chosen against what was on before this module dressed the slot, so the
    // place's armour, once worn, is chosen again rather than swapped back.
    const baseline = items.map((item) => {
      const was = this.replaced.get(item.slot);
      return was === undefined ? item : { ...item, equipped: sameItem(item.name, was) };
    });
    const choice =
      exposure === null
        ? { wear: new Map<string, string>(), refused: [] }
        : placeChoice(exposure.hits, baseline, minSaved, this.sources.weighing());
    const negating =
      exposure === null ? new Map<string, string>() : negatingChoice(exposure.roomSpell, baseline);
    const wear = new Map([...choice.wear, ...negating]);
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
        : choice.refused.map(({ item, worn, lost }) => ({
            item: item.name,
            worn,
            lost,
            against: sourcesResisted(exposure, [item])
          }));
    for (const [slot] of wear) {
      if (this.replaced.has(slot)) continue;
      const worn = items.find((item) => item.equipped && item.slot === slot);
      if (worn !== undefined) this.replaced.set(slot, worn.name);
    }
    this.wore = wear;
    for (const [slot, name] of wear) {
      if (this.replaced.has(slot) && !sameItem(this.dressed.get(slot)?.item ?? '', name)) {
        this.dressed.set(slot, { item: name, seen: false });
      }
    }
    // An unplaced room or a running fight keeps what is on: neither undresses.
    if (exposure === null || fighting) return { wear, putBack: new Map(), against, kept };
    return { wear, putBack: this.owedBack(items, wear), against, kept };
  }

  /** The layer with the room's armour switched off: what a passage's stopper replaced, put back after it. */
  putBackOnly(state: CharacterState, fighting: boolean): PlaceLayer {
    const items = this.itemsOf(state.inventory.items);
    this.followChanges(items);
    if (fighting || roomAddress(state.room) === null) return NO_PLACE;
    return { ...NO_PLACE, putBack: this.owedBack(items, NO_PLACE.wear) };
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

/**
 * A room's own spell read against this character as it stands (todo
 * 20261021-1200-01): what a way's rooms want carried against their spells
 * (`stoppersAlong`), whether the room stood in hurts (`roomHurts`, read by
 * `Recovery` and `RestAway`), which room an area search walls for its spell
 * (`stopperFor`) and where a stopper is sold (`counterFor`). The pure
 * reading is `world/navigation/stoppers.ts`; this joins it to the pack, the
 * wards stated up and the level, and to the damage seen on the wire
 * (`RoomDamageSeen`). `mudengine-world` › `parts/routing.md`.
 */
import { t } from '../app/i18n';
import { tuning } from '../app/tuning';
import type { CharacterTracker } from '../parse/CharacterTracker';
import { passagesThrough, wearableStoppers } from '../world/navigation/passages';
import {
  crossedBriefly,
  hurtsUnstopped,
  stopperHeld,
  stoppersAlong,
  type RoomSpell,
  type StopperRealm,
  type WayStopper
} from '../world/navigation/stoppers';
import { healthShare } from '../world/healthShare';
import { healthOf } from '../world/walkPrices';
import type { WorldGraph } from '../world/WorldGraph';
import type { Block } from '../../shared/blocks';
import type { GateFacts } from '../../shared/gates';
import {
  buffNames,
  ledMembers,
  monstersListed,
  packRows,
  type CharacterState,
  type FightSigns
} from '../../shared/character';
import { hurtsEachTick } from '../../shared/spellcraft';
import {
  roomAddress,
  roomId,
  wardsUpCarrying,
  type RoomId,
  type SpellHazard
} from '../../shared/world';
import type { Errands } from './Errands';
import type { SessionModule } from '../automation/Module';
import { RoomDamageSeen } from './RoomDamageSeen';
import type { HangUpWatch } from '../automation/HangUp';

/** A counter selling one of a spell's stoppers, nearest from here, or a person handing one over. */
export interface StopperCounter {
  room: RoomId;
  /** The same room as the realm addresses it, for a supply row. */
  at: { map: number; room: number };
  shop: string;
  item: { id: number; name: string };
  /** Asked for with `say` rather than bought: `price` is the copper the script takes a copy, which charm does not move. */
  asked?: { say: string; price: number };
}

export interface RoomHazardsParts {
  world:
    | Pick<
        WorldGraph,
        | 'byId'
        | 'hazardOf'
        | 'itemsCasting'
        | 'spellById'
        | 'spellNamed'
        | 'item'
        | 'spellOver'
        | 'stockingPlaces'
        | 'itemSources'
      >
    | undefined;
  tracker: Pick<CharacterTracker, 'current'>;
  errands: Pick<
    Errands,
    | 'travellerNow'
    | 'gateFactsNow'
    | 'packContents'
    | 'spellsUp'
    | 'roomHazard'
    | 'wardNow'
    | 'wardsUsed'
    | 'wearer'
  >;
  /** A monster's blow the state does not show as a fight yet, for `RoomDamageSeen`. */
  signs: FightSigns;
  /** A monster's damage line lately, wherever it is now, for `RoomDamageSeen`. */
  hangUp: Pick<HangUpWatch, 'monsterHit'>;
}

export class RoomHazards implements SessionModule {
  private readonly seen: RoomDamageSeen;
  private readonly stopperRealm: StopperRealm = {
    roomSpell: (room) => this.roomSpell(room),
    itemName: (item) => this.parts.world?.item(item)?.name,
    itemsCasting: (spell) => this.castingWards(spell),
    sold: (item) =>
      this.parts.world?.itemSources(item).some((source) => source.kind === 'buy') === true
  };

  constructor(
    private readonly parts: RoomHazardsParts,
    now: () => number = () => Date.now()
  ) {
    this.seen = new RoomDamageSeen(
      parts.signs,
      parts.hangUp,
      (state) => this.spellTakesHealth(state),
      now
    );
  }

  /**
   * A spell up on the character that takes health every tick (`hurtsEachTick`),
   * under any name its sentence could mean: its ticks are not the room's.
   */
  private spellTakesHealth(state: CharacterState): boolean {
    const world = this.parts.world;
    if (world === undefined) return false;
    return state.buffs.some((buff) =>
      buffNames(buff).some((name) => hurtsEachTick(world.spellNamed(name)))
    );
  }

  /** Every status line, for the damage the world database does not list. */
  note(state: CharacterState): void {
    this.seen.note(state);
  }

  /** Every block, for the health the character paid for its own command. */
  observe(block: Block): void {
    this.seen.observe(block);
  }

  reset(): void {
    this.seen.forget();
  }

  /**
   * The room spells along a way that hurt and an item stops, whatever the pack
   * holds (`stoppersAlong`), less those crossed briefly (`longEnough`), and
   * the timed passages it outlasts: every member walks under those too. `lap`
   * is the stops of a lap (`passagesThrough`).
   */
  stoppersAlong(rooms: readonly RoomId[], lap: readonly RoomId[] = []): WayStopper[] {
    const found = this.longEnough(stoppersAlong(rooms, this.stopperRealm), rooms, lap);
    return [...found, ...this.passagesAlong(rooms, lap)];
  }

  /**
   * What a party walking these rooms is asked about: `stoppersAlong`, and
   * with anybody led the spells the realm states no figure for that a
   * counter sells the stopper of (`unfigured`), the ward items named
   * whatever this character's own Use Wards: a member's client uses its own.
   */
  partyStoppersAlong(rooms: readonly RoomId[], lap: readonly RoomId[] = []): WayStopper[] {
    if (ledMembers(this.parts.tracker.current).length === 0) return this.stoppersAlong(rooms, lap);
    const realm: StopperRealm = {
      ...this.stopperRealm,
      itemsCasting: (spell) => this.parts.world?.itemsCasting(spell) ?? []
    };
    const found = this.longEnough(
      stoppersAlong(rooms, realm, true),
      rooms,
      lap,
      this.leastHealth(lap)
    );
    return [...found, ...this.passagesAlong(rooms, lap)];
  }

  /**
   * `found` less the spells these rooms cross too briefly to fetch anything
   * against (`crossedBriefly`), as the plan leaves them out: on the health
   * held, or a lap's on the maximum (`Traveller.fullHealth`).
   */
  private longEnough(
    found: readonly WayStopper[],
    rooms: readonly RoomId[],
    lap: readonly RoomId[],
    health = this.healthFor(lap)
  ): WayStopper[] {
    const stays = [...rooms.slice(-1), ...lap];
    const spellOf = (room: RoomId): number | undefined => this.parts.world?.byId(room)?.spell;
    return found.filter(({ spell }) => {
      const first = rooms.find((room) => spellOf(room) === spell);
      const cast = first === undefined ? null : this.roomSpell(first);
      return cast === null || !crossedBriefly(cast, rooms, stays, spellOf, healthShare(health));
    });
  }

  /** This character's own health for `longEnough`; null unread. */
  private healthFor(lap: readonly RoomId[]): number | null {
    const { vitals } = this.parts.tracker.current;
    return lap.length > 0 ? vitals.hpMax : healthOf(vitals, false);
  }

  /**
   * The least health among this character and those it leads. A member whose
   * client never answered `@health` has no figure, and this character's stands
   * in: a party with a MegaMUD in it would buy a raft for one room of river.
   */
  private leastHealth(lap: readonly RoomId[]): number | null {
    const own = this.healthFor(lap);
    const state = this.parts.tracker.current;
    const led = new Set(ledMembers(state));
    const theirs = state.party.members.flatMap(({ name, vitals }) =>
      vitals === null || !led.has(name) ? [] : [lap.length > 0 ? vitals.hpMax : vitals.hp]
    );
    return own === null ? null : Math.min(own, ...theirs);
  }

  /**
   * The timed passages these rooms outlast from where the character stands,
   * each with its stoppers. Walking alone, the ones this character can wear;
   * a member may wear what the leader cannot, and `PassageGate` keeps the
   * leader out where none of its own will go on.
   */
  private passagesAlong(rooms: readonly RoomId[], lap: readonly RoomId[]): WayStopper[] {
    const { world, tracker, errands } = this.parts;
    if (world === undefined) return [];
    const from = roomAddress(tracker.current.room);
    const alone = ledMembers(tracker.current).length === 0;
    const over = passagesThrough(from, rooms, (room) => world.spellOver(room), lap);
    return over.flatMap((passage) => {
      if (!passage.outlasts || passage.stoppers === undefined) return [];
      const own = wearableStoppers(passage, (id) => world.item(id), errands.wearer());
      const items = alone && own.length > 0 ? own : passage.stoppers;
      return [{ spell: passage.spell, name: passage.name, items: [...items] }];
    });
  }

  /** The items whose use casts a ward, where `Wards` uses one before the step in; else none. */
  private castingWards(spell: number): readonly { id: number }[] {
    const { world, errands } = this.parts;
    return errands.wardsUsed() ? (world?.itemsCasting(spell) ?? []) : [];
  }

  /**
   * The room's spell that hurts this character as it stands, named, or
   * null: the realm states a figure a tick and nothing carried or stated up
   * stops it (`hurtsUnstopped`), or the server took health there as such a
   * room does (`RoomDamageSeen`). No rest is taken in such a room, and a
   * character is not left in one (`LeaveHarm`).
   */
  roomHurts(room: RoomId, state: CharacterState = this.parts.tracker.current): string | null {
    const { errands } = this.parts;
    const spell = this.roomSpell(room, state, true);
    const pack = packRows(state.inventory);
    // A ward the pack casts is kept up while standing here (`Wards.onCharacter`).
    const up = (hazard: SpellHazard): readonly number[] =>
      wardsUpCarrying(
        hazard,
        pack ?? undefined,
        errands.spellsUp(state),
        errands.wardsUsed(),
        (ward) => this.parts.world?.itemsCasting(ward) ?? []
      );
    const stated = spell !== null && hurtsUnstopped(spell.hazard, pack, up(spell.hazard));
    if (stated) return spell.name;
    return this.seen.hurts(room) ? t('session.harm.unlisted') : null;
  }

  /** `roomHurts` for the room the character stands in; null unplaced. */
  hurtsHere(state: CharacterState): string | null {
    const here = roomAddress(state.room);
    return here === null ? null : this.roomHurts(here, state);
  }

  /**
   * The room's spell an item stops that the pack lacks, where a pass costs
   * at least `tuning.world.otherWayShare` of the bar as it stands (the
   * share the router prunes a way round at): the area search walls it.
   */
  stopperFor(room: RoomId): WayStopper | null {
    const { tracker, world, errands } = this.parts;
    const state = tracker.current;
    const found = world?.byId(room);
    const stopper = this.stoppersAlong([room])[0];
    if (found === undefined || stopper === undefined) return null;
    if (stopperHeld(stopper, packRows(state.inventory))) return null;
    const share = errands.roomHazard(
      found,
      state,
      errands.packContents(state).keys,
      errands.spellsUp(state),
      errands.wardNow(state),
      this.who(room, state)
    );
    return share !== null && share >= tuning().world.otherWayShare ? stopper : null;
  }

  /**
   * The nearest counter selling any of these items from where the character
   * stands, priced on the character as it stands (`stockingPlaces`), or null.
   */
  counterFor(items: readonly number[]): StopperCounter | null {
    const { tracker, world, errands } = this.parts;
    const state = tracker.current;
    const here = roomAddress(state.room);
    if (world === undefined || here === null) return null;
    const place = world.stockingPlaces(items, here, null, errands.travellerNow(state))[0];
    const item = place === undefined ? undefined : world.item(place.item);
    if (place === undefined || item === undefined) return null;
    return {
      room: roomId(place.map, place.room),
      at: { map: place.map, room: place.room },
      shop: place.shop,
      item: { id: item.id, name: item.name }
    };
  }

  /**
   * The room's own spell as `stoppersAlong` reads it, narrowed to this
   * character's level, and gone where `warded` and the worn gear negates it
   * (`Errands.wardNow`). `stoppersAlong` reads it unwarded: a party member
   * may lack what the leader wears.
   */
  private roomSpell(
    room: RoomId,
    state: CharacterState = this.parts.tracker.current,
    warded = false
  ): RoomSpell | null {
    const world = this.parts.world;
    const found = world?.byId(room);
    if (world === undefined || found === undefined || found.spell === undefined) return null;
    // Only the character as it stands is judged on who it is: a way's stoppers are asked for a party.
    const ward = warded ? this.parts.errands.wardNow(state) : undefined;
    const who = warded ? this.who(room, state) : { level: state.progress.level };
    const hazard = world.hazardOf(found, who, ward);
    const spell = world.spellById(found.spell);
    return hazard === null || spell === null ? null : { id: spell.id, name: spell.name, hazard };
  }

  /**
   * This character's gate facts in this room, with whether `Also here:` lists
   * a monster where it stands: Pastor Lander at the Arlysian Temple's altar
   * fails its `nomonsters` (`TextBlockPart.cs:838`).
   */
  private who(room: RoomId, state: CharacterState): GateFacts {
    const facts = this.parts.errands.gateFactsNow(state);
    if (roomAddress(state.room) !== room) return facts;
    return { ...facts, monstersHere: monstersListed(state.room) };
  }
}

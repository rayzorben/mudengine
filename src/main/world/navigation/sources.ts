/**
 * Every way the realm gives an item, one table: a counter that sells it, a
 * word that hands it over, a monster that drops it (where the realm puts it,
 * where its group wanders in, where its summoner is, where a room's words
 * call it up) and a monster whose death hands it over. Each is a room to go
 * to and what to do there; what it costs this character and whether they can
 * win the fight is the planner's.
 */
import { judge, type Gate, type GateFacts } from '../../../shared/gates';
import type { PlannedItem, PlanRefusal } from '../../../shared/navigation';
import {
  asRoomReference,
  commandMoves,
  roomId,
  type ItemAsk,
  type ItemHandover,
  type RoomId,
  type WorldMob,
  type WorldRoom
} from '../../../shared/world';

/** What the table reads of the realm, composed by `WorldGraph`. */
export interface SourceRealm {
  everyRoom(): Iterable<WorldRoom>;
  hasRoom(id: RoomId): boolean;
  roomName(id: RoomId): string | undefined;
  /** The rooms whose counter sells the item (`sells`). */
  sellingRooms(item: number): readonly WorldRoom[];
  /** The script handovers of the item (`WorldItem.from`). */
  handovers(item: number): readonly ItemHandover[];
  /** What each quest step handing the item over there asks first (`handoverSteps.ts`). */
  handoverSteps(item: number, handover: ItemHandover): ReadonlyArray<readonly Gate[]>;
  /** The monsters whose drop list names the item. */
  droppers(item: number): readonly WorldMob[];
  summonersOf(mob: WorldMob): readonly WorldMob[];
  spawnRoomsOf(mob: WorldMob): ReadonlyArray<{ room: WorldRoom }>;
  /** The rooms with no lair the monster's group may put it in (`WorldRoom.wanderers`). */
  wanderRoomsOf(mob: WorldMob): readonly WorldRoom[];
}

export type ItemSource =
  | { kind: 'buy'; room: RoomId }
  /**
   * Say `say` in the room: `ask <who> <word>`, or a room's own phrase.
   * `gates` is what the quest step behind the words asks of whoever says
   * them: Orfeo Talespinner answers `dao` with the sunstone wristband only
   * at rank 11 of the Dao Lord quest. An item the script asks for first is
   * a `carry` gate among them, and `takes` the ones it does not give back:
   * the sleazy shopkeeper takes the opal brooch for the glowing key.
   */
  | {
      kind: 'ask';
      room: RoomId;
      say: string;
      gates?: readonly Gate[];
      takes?: readonly number[];
    }
  /**
   * Kill `monster` in the room for it. `summon` is what brings it there first:
   * a room's words, or the death of the monster that summons it. `certain`
   * marks a death that always hands the item over; a drop may not come.
   * `wander` marks a room the realm does not place it in: its group may put
   * it there as a player walks in, one of the group's rows at a time.
   */
  | {
      kind: 'kill';
      monster: string;
      room: RoomId;
      summon?: { say: string } | { by: string };
      certain?: true;
      wander?: true;
    };

/** What to say at a source: an ask's words, or the words that summon its dropper. */
export function spokenFor(source: ItemSource): string | null {
  switch (source.kind) {
    case 'buy':
      return null;
    case 'ask':
      return source.say;
    case 'kill':
      return source.summon !== undefined && 'say' in source.summon ? source.summon.say : null;
    default: {
      const never: never = source;
      return never;
    }
  }
}

/**
 * The items a source wants carried that this character is not known to
 * hold, where nothing else keeps it shut; null where something else does.
 * None is a source that gives the item now: every gate of the script behind
 * an ask passes, a roll aside. A rank nobody has read keeps it shut, since
 * the words said short of the step get nothing, and so does a price or a
 * room to empty. An item is the one gate a plan can meet first, by fetching
 * it, and a pack nobody has read is taken to lack it.
 */
export function wantedFirst(source: ItemSource, facts: GateFacts): number[] | null {
  if (source.kind !== 'ask') return [];
  const wanted = new Set<number>();
  for (const gate of source.gates ?? []) {
    const verdict = judge(gate, facts);
    if (verdict === 'pass') continue;
    if (typeof verdict === 'object' && verdict.needs.kind === 'luck') continue;
    if (gate.kind !== 'carry') return null;
    // A key whose listed name is shared is tried, as at a door: `skull key` is two items in MajorMUD.
    if (facts.maybeKeys?.includes(gate.item) === true) continue;
    wanted.add(gate.item);
  }
  return [...wanted];
}

/** Every item an ask wants carried when its words are said, each once. */
export function carriedFor(source: Extract<ItemSource, { kind: 'ask' }>): number[] {
  return [
    ...new Set((source.gates ?? []).flatMap((gate) => (gate.kind === 'carry' ? [gate.item] : [])))
  ];
}

/** Whether a source gives the item to this character now (`wantedFirst`). */
export function handsOver(source: ItemSource, facts: GateFacts): boolean {
  return wantedFirst(source, facts)?.length === 0;
}

/** The realm's name for an item, for a reader. */
export interface ItemNames {
  itemName(item: number): string | undefined;
}

/** An item by its row, named for a reader. */
export function namedItem(names: ItemNames, id: number): PlannedItem {
  return { id, name: names.itemName(id) ?? `#${id}` };
}

/** Why words give an item to this character not at all: the plan's two refusals for it. */
export type AskRefusal = Extract<PlanRefusal, { kind: 'unearned' | 'wants' }>;

/**
 * Why a source gives `item` to this character not at all now, or null where
 * it gives it: the items it wants first (`wantedFirst`), else a quest step
 * the character is not known to be at.
 */
export function shutBy(
  source: ItemSource,
  facts: GateFacts,
  item: PlannedItem,
  names: ItemNames
): AskRefusal | null {
  const lacking = wantedFirst(source, facts);
  if (lacking === null) return { kind: 'unearned', item };
  if (lacking.length === 0) return null;
  return { kind: 'wants', item, wants: lacking.map((id) => namedItem(names, id)) };
}

/**
 * Why the words that give an item give this character none now; null where
 * some do, or no words give it. The first that only wants items is said,
 * since that is the one something can be done about.
 */
export function asksShut(
  sources: readonly ItemSource[],
  facts: GateFacts,
  item: PlannedItem,
  names: ItemNames
): AskRefusal | null {
  const refusals = sources
    .filter((source) => source.kind === 'ask')
    .map((source) => shutBy(source, facts, item, names));
  const first = refusals[0];
  if (first === undefined || first === null || refusals.includes(null)) return null;
  return refusals.find((refusal) => refusal?.kind === 'wants') ?? first;
}

/** What a script handover asks, wherever it is: a death, words to an NPC, or a phrase. */
export type Handover =
  | { kind: 'kill'; monster: string }
  | { kind: 'ask'; who: string; word?: string }
  | { kind: 'said'; word: string };

/** A script handover as what it asks, or null where it states too little to act on. */
export function handoverSource(handover: ItemHandover): Handover | null {
  const word = handover.say?.[0];
  switch (handover.kind) {
    case 'killed':
      return handover.who === undefined ? null : { kind: 'kill', monster: handover.who };
    case 'asked':
      if (handover.who === undefined) return null;
      return word === undefined
        ? { kind: 'ask', who: handover.who }
        : { kind: 'ask', who: handover.who, word };
    case 'said':
      return word === undefined ? null : { kind: 'said', word };
    default: {
      const never: never = handover.kind;
      return never;
    }
  }
}

export class ItemSources {
  /** Monster row → the rooms whose words summon it and ask nothing else. */
  private scripts: Map<number, Array<{ room: RoomId; say: string }>> | null = null;

  constructor(private readonly realm: SourceRealm) {}

  /** Every way to get the item, each once. */
  of(item: number): ItemSource[] {
    const found: ItemSource[] = [];
    const seen = new Set<string>();
    const add = (source: ItemSource): void => {
      const key = JSON.stringify(source);
      if (seen.has(key) || !this.realm.hasRoom(source.room)) return;
      seen.add(key);
      found.push(source);
    };
    for (const room of this.realm.sellingRooms(item)) {
      add({ kind: 'buy', room: roomId(room.map, room.room) });
    }
    for (const handover of this.realm.handovers(item)) {
      const at = handover.room === undefined ? null : asRoomReference(handover.room);
      const asks = handoverSource(handover);
      if (at === null || asks === null) continue;
      const room = roomId(at.map, at.room);
      switch (asks.kind) {
        case 'kill':
          add({ kind: 'kill', monster: asks.monster, room, certain: true });
          break;
        case 'said':
          for (const say of this.gated(item, handover, asks.word)) add({ ...say, room });
          break;
        case 'ask':
          if (asks.word === undefined) break;
          for (const say of this.gated(item, handover, `ask ${asks.who} ${asks.word}`)) {
            add({ ...say, room });
          }
          break;
        default: {
          const never: never = asks;
          return never;
        }
      }
    }
    for (const mob of this.realm.droppers(item)) {
      const placed = new Set<RoomId>();
      for (const { room } of this.realm.spawnRoomsOf(mob)) {
        placed.add(roomId(room.map, room.room));
        add({ kind: 'kill', monster: mob.name, room: roomId(room.map, room.room) });
      }
      for (const room of this.realm.wanderRoomsOf(mob)) {
        const id = roomId(room.map, room.room);
        // A resident's room is the stronger claim, as a lair's is.
        if (!placed.has(id)) add({ kind: 'kill', monster: mob.name, room: id, wander: true });
      }
      // A dropper only ever summoned is where its summoner is (todo 806).
      for (const by of this.realm.summonersOf(mob)) {
        for (const { room } of this.realm.spawnRoomsOf(by)) {
          add({
            kind: 'kill',
            monster: mob.name,
            room: roomId(room.map, room.room),
            summon: { by: by.name }
          });
        }
      }
      for (const id of mob.ids ?? []) {
        for (const script of this.summonScripts().get(id) ?? []) {
          add({ kind: 'kill', monster: mob.name, room: script.room, summon: { say: script.say } });
        }
      }
    }
    return found;
  }

  /**
   * Every place saying something gets this item for this character, unpriced
   * (`handsOver`).
   *
   * A summoning script counts only where summoning is all it asks: most also
   * want an item in the pack or on the floor, or a price (`checkitem`,
   * `roomitem`, `price`). Saying the phrase without them does nothing, so
   * such a script is left out.
   */
  asks(item: number, facts: GateFacts): Array<Omit<ItemAsk, 'steps'>> {
    return this.of(item).flatMap((source) => {
      const say = spokenFor(source);
      const roomName = this.realm.roomName(source.room);
      if (say === null || roomName === undefined || !handsOver(source, facts)) return [];
      const summons = source.kind === 'kill' ? { summons: source.monster } : {};
      return [{ room: source.room, roomName, say, ...summons }];
    });
  }

  /**
   * A handover's words as an ask, once for each quest step that hands it
   * over, with that step's gates and the items the handover's own line asks
   * for (`ItemHandover.takes`, `checks`), each item once.
   */
  private gated(
    item: number,
    handover: ItemHandover,
    say: string
  ): Array<Omit<Extract<ItemSource, { kind: 'ask' }>, 'room'>> {
    const takes = handover.takes ?? [];
    const carried = [...takes, ...(handover.checks ?? [])].map(
      (each): Extract<Gate, { kind: 'carry' }> => ({ kind: 'carry', item: each })
    );
    const taken = takes.length === 0 ? {} : { takes };
    const steps = this.realm.handoverSteps(item, handover);
    return (steps.length === 0 ? [[]] : steps).map((step) => {
      const gates = [
        ...step,
        ...carried.filter(
          (gate) => !step.some((asked) => asked.kind === 'carry' && asked.item === gate.item)
        )
      ];
      return { kind: 'ask', say, ...(gates.length === 0 ? {} : { gates }), ...taken };
    });
  }

  /**
   * A room command that summons a monster, asks nothing of whoever says it
   * and moves nobody: most summoning scripts also want an item or a price,
   * and saying the phrase without them does nothing.
   */
  private summonScripts(): Map<number, Array<{ room: RoomId; say: string }>> {
    if (this.scripts !== null) return this.scripts;
    const index = new Map<number, Array<{ room: RoomId; say: string }>>();
    for (const known of this.realm.everyRoom()) {
      const room = roomId(known.map, known.room);
      for (const command of known.commands ?? []) {
        const say = command.say[0];
        if (say === undefined || command.gates !== undefined || commandMoves(command)) continue;
        for (const id of command.summons ?? []) {
          const held = index.get(id);
          if (held === undefined) index.set(id, [{ room, say }]);
          else held.push({ room, say });
        }
      }
    }
    this.scripts = index;
    return index;
  }
}

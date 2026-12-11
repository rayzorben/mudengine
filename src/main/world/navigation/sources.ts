/**
 * Every way the realm gives an item, one table: a counter that sells it, a
 * word that hands it over, a monster that drops it (where the realm puts it,
 * where its group wanders in, where its summoner is, where a room's words
 * call it up) and a monster whose death hands it over. Each is a room to go
 * to and what to do there; what it costs this character and whether they can
 * win the fight is the planner's.
 */
import { judge, type Gate, type GateFacts } from '../../../shared/gates';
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
   * at rank 11 of the Dao Lord quest.
   */
  | { kind: 'ask'; room: RoomId; say: string; gates?: readonly Gate[] }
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
 * Whether a source gives the item to this character now: every gate of the
 * quest step behind an ask passes, a roll aside. A rank or a pack nobody has
 * read keeps it shut, since the words said short of the step get nothing.
 * So does anything the step wants that is not there yet (an item it takes,
 * its price, a room to empty): the errand that says the words brings none.
 */
export function handsOver(source: ItemSource, facts: GateFacts): boolean {
  if (source.kind !== 'ask') return true;
  return (source.gates ?? []).every((gate) => {
    const verdict = judge(gate, facts);
    return verdict === 'pass' || (typeof verdict === 'object' && verdict.needs.kind === 'luck');
  });
}

/** Whether words give an item only at a quest step this character is not known to be at. */
export function unearned(sources: readonly ItemSource[], facts: GateFacts): boolean {
  const asked = sources.filter((source) => source.kind === 'ask');
  return asked.length > 0 && !asked.some((source) => handsOver(source, facts));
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

  /** A handover's words as an ask, once for each quest step that hands it over, with that step's gates. */
  private gated(
    item: number,
    handover: ItemHandover,
    say: string
  ): Array<{ kind: 'ask'; say: string; gates?: readonly Gate[] }> {
    const steps = this.realm.handoverSteps(item, handover);
    if (steps.length === 0) return [{ kind: 'ask', say }];
    return steps.map((gates) =>
      gates.length === 0 ? { kind: 'ask', say } : { kind: 'ask', say, gates }
    );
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

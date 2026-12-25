/**
 * What the room ahead wants ready before the move into it (the user,
 * 2026-12-01: "before we move into the room with the spell not after"): the
 * ward a carried item casts (`Wards`) and a carried item that stops its spell
 * worn (`StopperWear`). Three movers ask: the walk's step, a line the player
 * sends that moves (Talk box, key, or the terminal's line taken back at
 * Enter), and a follower, whom the leader's step moves with no command of its
 * own, so it readies for any room within `walk.wardFollowSteps`, once a room
 * it is moved into. A direction sent while moves are unanswered leaves a room
 * not known yet, and readies for any room those moves and it could reach.
 * See `mudengine-automation` › *A room's ward is kept up off the pack*.
 */
import { tuning } from '../app/tuning';
import type { CommandQueue } from '../automation/CommandQueue';
import type { SessionModule } from '../automation/Module';
import { StopperWear } from '../automation/StopperWear';
import type { PassageAhead } from '../automation/walk/ports';
import { Wards, type WardSources } from '../automation/Wards';
import { wearableStoppers } from '../world/navigation/passages';
import type { WorldGraph } from '../world/WorldGraph';
import type { Priority } from '../../shared/automation';
import { fightIsRunning, type CharacterState } from '../../shared/character';
import type { HealthConfig } from '../../shared/config';
import type { NoticeSink } from '../../shared/decisionSettings';
import type { Wearer } from '../../shared/gear';
import { wayTyped } from '../../shared/typedWay';
import {
  asSpokenDirection,
  commandRooms,
  roomAddress,
  type Corridor,
  type RoomId,
  type RouteStep
} from '../../shared/world';
import { PassageGate } from './PassageGate';
import type { RoomHazards } from './RoomHazards';
import { StopperKept } from './StopperKept';

export interface RoomAheadParts {
  health: HealthConfig;
  enabled: boolean;
  queue: CommandQueue;
  notice: NoticeSink;
  /** What `Wards` reads of the realm and the character, less the two the world answers. */
  errands: Pick<WardSources, 'hazardAt' | 'spellsUp'> & {
    gearSlotOf(name: string): string | null;
    /** Who this character is to the equip check (`Errands.wearer`). */
    wearer(): Wearer;
    /** Every room the character can walk to within `steps` moves (`Errands.reachNow`). */
    reachNow(from: RoomId, steps: number): ReadonlyMap<RoomId, number>;
  };
  world():
    | Pick<WorldGraph, 'byId' | 'beyond' | 'itemsCasting' | 'spellById' | 'item' | 'spellOver'>
    | undefined;
  hazards: Pick<RoomHazards, 'stoppersAlong' | 'hurtsHere'>;
  realmSpeed(): number;
  /** The moves sent and still unanswered: with any, the room stood in is not the one a line leaves. */
  pendingMoves(): number;
  /** The rooms of the running lap's stops; none without one (`LoopRunner.lapStops`). */
  lapStops(): readonly RoomId[];
}

export class RoomAhead implements SessionModule {
  readonly wards: Wards;
  private readonly wear: StopperWear;
  private readonly gate: PassageGate;
  private readonly kept: StopperKept;
  /** The rooms within `steps` that cast a spell, nearest first, for the room stood in. */
  private near: { from: RoomId; steps: number; rooms: RoomId[] } | null = null;
  /** The room a follower was last readied in, so one standing still is readied once. */
  private followedInto: RoomId | null = null;

  constructor(private readonly parts: RoomAheadParts) {
    const { errands, world, queue, notice } = parts;
    this.wards = new Wards(
      parts.health,
      parts.enabled,
      queue,
      {
        hazardAt: (room) => errands.hazardAt(room),
        itemsCasting: (spell) => world()?.itemsCasting(spell) ?? [],
        spellById: (id) => world()?.spellById(id) ?? null,
        spellsUp: (state) => errands.spellsUp(state),
        realmSpeed: parts.realmSpeed
      },
      { notice }
    );
    this.wear = new StopperWear(
      queue,
      {
        hazardAt: (room) => errands.hazardAt(room),
        item: (id) => world()?.item(id),
        slotOf: (name) => errands.gearSlotOf(name),
        using: () => this.wards.using(),
        passage: (room) => this.passageOver(room)
      },
      notice
    );
    this.gate = new PassageGate({
      queue,
      wear: this.wear,
      spellOver: (room) => world()?.spellOver(room) ?? null,
      wearable: (room) => (this.passageOver(room)?.stoppers ?? []).map(({ name }) => name),
      lapStops: () => parts.lapStops()
    });
    this.kept = new StopperKept({
      hazards: parts.hazards,
      spellOf: (room) => world()?.byId(room)?.spell
    });
  }

  reset(): void {
    this.wear.reset();
    this.gate.reset();
    this.kept.reset();
    this.near = null;
    this.followedInto = null;
  }

  /** A death strips every effect and puts what was worn in the pack. */
  died(): void {
    this.wards.died();
    this.wear.died();
  }

  /** A move is about to go into `to`: what the room wants goes first, in `band`. Whether anything was queued. */
  step(to: RoomId, state: CharacterState, band: Priority = 'movement'): boolean {
    const worn = this.wear.beforeStep(to, state, band);
    return this.wards.beforeStep(to, state, band) || worn;
  }

  /** What is being put on against a timed passage, its `wear` still unanswered (`StopperWear.goingOn`). */
  goingOn(): readonly string[] {
    return this.wear.goingOn();
  }

  /** The timed passage a room is under, with only the stoppers this character can wear. */
  private passageOver(room: RoomId): Corridor | null {
    const world = this.parts.world();
    const over = world?.spellOver(room) ?? null;
    if (world === undefined || over === null) return null;
    const wearer = this.parts.errands.wearer();
    return { ...over, stoppers: wearableStoppers(over, (id) => world.item(id), wearer) };
  }

  /**
   * Whether the walk may go on, `steps` being what is left of it: what stops a
   * room's spell further on still carried (`StopperKept`), and its next step
   * into a timed passage (`PassageGate`).
   */
  passage(steps: readonly RouteStep[], state: CharacterState): PassageAhead {
    return this.kept.ahead(steps, state) ?? this.gate.ahead(steps, state);
  }

  /** Whether a line the player is sending moves into a room that wants something first. */
  lineOwes(line: string, state: CharacterState): boolean {
    return this.beyond(line, state).some(
      (room) => this.wear.owed(room, state) || this.wards.owed(room, state)
    );
  }

  /** The player's line is about to be queued: what its room wants goes ahead of it, in their band. */
  beforeLine(line: string, state: CharacterState): void {
    for (const room of this.beyond(line, state)) this.step(room, state, 'user');
  }

  /**
   * The ward of the room stood in, used again when it lapses; and for a
   * follower, the rooms a leader's next steps could reach. A follower is
   * readied once a room it is moved into: where the leader goes next is not
   * known, so one standing beside the desert spends one use and no more.
   */
  onCharacter(state: CharacterState): void {
    const here = roomAddress(state.room);
    this.wards.onCharacter(state, here);
    this.wear.seen(state.inventory.items);
    if (here === null || fightIsRunning(state)) return;
    // A move nothing went ahead of (typed over a macro, a pack unlisted then): the stopper on arrival.
    this.wear.beforeStep(here, state, 'probe');
    if (state.party.following === null || here === this.followedInto) return;
    // An unlisted pack or the switch off readies nothing, so the room is asked about again.
    if (state.inventory.listedAt === null || !this.wards.using()) return;
    this.followedInto = here;
    for (const room of this.nearTo(here, tuning().walk.wardFollowSteps)) {
      if (this.step(room, state, 'probe')) return;
    }
  }

  /**
   * Every room the line can put the character in. With moves unanswered the
   * room it leaves is not known, so a direction, or a line that is a way out
   * of a room those moves could reach, answers every room with a spell that
   * they and one more could reach.
   */
  private beyond(line: string, state: CharacterState): readonly RoomId[] {
    const world = this.parts.world();
    const here = roomAddress(state.room);
    if (world === undefined || here === null) return [];
    const pending = this.parts.pendingMoves();
    if (pending > 0) {
      const moves =
        asSpokenDirection(line) !== null ||
        [...this.parts.errands.reachNow(here, pending).keys()].some((at) => {
          const left = world.byId(at);
          return left !== undefined && wayTyped(left, line) !== null;
        });
      return moves ? this.nearTo(here, pending + 1) : [];
    }
    const room = world.byId(here);
    const way = room === undefined ? null : wayTyped(room, line);
    if (way === null) return [];
    return 'exit' in way ? [world.beyond(way.exit)] : commandRooms(way.command);
  }

  private nearTo(here: RoomId, steps: number): readonly RoomId[] {
    if (this.near?.from === here && this.near.steps === steps) return this.near.rooms;
    const rooms = [...this.parts.errands.reachNow(here, steps)]
      .filter(([room]) => room !== here && this.parts.errands.hazardAt(room) !== null)
      .sort(([, a], [, b]) => a - b)
      .map(([room]) => room);
    this.near = { from: here, steps, rooms };
    return rooms;
  }
}

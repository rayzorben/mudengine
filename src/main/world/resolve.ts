/**
 * Works out *which* room the player is standing in.
 *
 * The hard problem of this phase, and the reason `Room.coffee` is called the
 * deepest domain logic in the workspace. Room names are not unique — the realm
 * has fourteen rooms called something beginning "Newhaven", and dozens of
 * "Mossy Tunnel" — so the name alone identifies nothing. The game never tells
 * you your coordinates unless you ask for a profile.
 *
 * The disambiguation ladder, ported from `Room.coffee`:
 *
 *   1. Unique name — done.
 *   2. The exact set of obvious exits. A ten-direction signature is a strong
 *      discriminator and is free: the client already parsed it.
 *   3. Where you came from. If the previous room is known and you walked a
 *      direction, the destination is whatever that exit points at.
 *
 * Step 3 is both the most reliable and the cheapest, so it is tried *first*
 * here rather than last: once you know where you were, you know where you are,
 * and the name and exits become a check rather than a search.
 *
 * And a rung between the two (2026-08-30): where you came from **without** a
 * direction. Something moved the character that this client did not send — a
 * retreat, a drag, a follow — and one step is still one step, so the answer is
 * among the ten rooms around the last known one. Measured over every
 * (previous, destination) pair in the shipped realm, that turns 3.07%
 * resolvable into 70.43%. It is the answer to *why did the client have to
 * ask*: it was searching 55,806 rooms for something that had to be next door.
 */
import type { Direction, RoomId, WorldRoom } from '../../shared/world';
import { commandRooms, landingRooms, roomId, roomNameKey } from '../../shared/world';
import { placingRooms, type Presence } from './presence';
import type { WorldGraph } from './WorldGraph';

/** The three lookups resolution makes: a name, an address, a placed room. */
export type ResolveGraph = Pick<WorldGraph, 'byId' | 'get' | 'findByName'>;

export interface ResolveInput {
  /** Room name as parsed from the stream. */
  name: string;
  /** Directions on the `Obvious exits:` line. */
  exits: Direction[];
  /** Where we believed we were before this room arrived. */
  previous?: RoomId | null;
  /** The direction just walked, if any. */
  moved?: Direction | null;
  /**
   * The rooms a draw could have put the character in — a scatter exit's
   * landing (`Requirement.landing`), handed over by the walker.
   *
   * **It replaces the ladder rather than joining it**, because after a draw
   * every rung above is not merely weak but actively wrong: the exit the
   * character walked through names a room the realm never sent them to, and
   * `movement` checks that room's *name* — which in the Warped Asylum is the
   * name of all seventy-two of them. Measured on the shipped realm: stepping
   * west out of the Asylum Ward, `movement` resolves 9/1183 with 0.98
   * confidence twenty-three times out of twenty-four, and every plan drawn
   * from there is directions from a room the character is not in.
   */
  among?: readonly RoomId[];
  /**
   * The rooms the block before this one could be, when it placed none. Read
   * only with no `previous`: a placed room answers better than a set.
   */
  chain?: ChainInput;
  /**
   * The monsters and fixtures the block showed that stay where the realm puts
   * them (`presenceOf`). Asked last, of rooms the rest of the ladder left
   * tied.
   */
  present?: Presence;
}

/**
 * Where an unplaced character could have been standing, carried from one room
 * block to the next (`parse/roomChain.ts`).
 *
 * Only the rooms a candidate's exit leads to can be the next room, so each
 * block rules candidates out. The measured shares are in `mudengine-wire` ›
 * `parts/room.md` › *An unplaced room is narrowed by the rooms after it*.
 */
export interface ChainInput {
  rooms: readonly RoomId[];
  /**
   * Where the cast exits the last step may have walked put the character
   * (`Resolution.drawn`). Such an exit prints two room blocks and the second
   * arrives with no move queued, so it is looked for here.
   */
  drawn: readonly RoomId[];
  /** Nothing moved and the block prints what the last one printed: a reprint. */
  stayed: boolean;
}

/** What the name line knows: everything but the printed exits. */
export type NameInput = Omit<ResolveInput, 'exits'>;

/** The rooms a block can still be, and the rung that left them. */
export interface Narrowed {
  method: 'scattered' | 'movement' | 'neighbour' | 'chain' | 'name';
  rooms: WorldRoom[];
}

export type ResolveMethod =
  | 'coordinates'
  | 'movement'
  | 'neighbour'
  | 'chain'
  | 'unique-name'
  | 'exit-signature'
  | 'dead-reckoning'
  | 'scattered'
  | 'also-here'
  | 'none';

/**
 * A room the server refused to describe, and the direction that reached it.
 *
 * Deliberately a **separate input type** rather than making `ResolveInput.name`
 * optional. The ladder below treats the name as a check on every rung, and an
 * optional name would silently loosen all of them — a parse miss on a lit
 * room's name would start resolving like a dark one, which is the class of
 * quiet weakening this codebase has been bitten by. Nameless is a different
 * question with a different answer, so it gets its own door.
 */
export interface DeadReckonInput {
  /** Where we believed we were before the room that never described itself. */
  previous: RoomId;
  /** The direction just walked. Without one there is nothing to reckon from. */
  moved: Direction;
  /**
   * Why the room went undescribed, because it changes what can corroborate the
   * answer.
   *
   * `dark` is the room's own doing and the realm data has an opinion about it,
   * so the destination being recorded dark is a second witness and the refusal
   * below is worth making. `blind` is the character's, and the realm has
   * nothing to say about it: a blinded character is told `You are blind.`
   * whatever the light, so there is no agreement to check and the answer rests
   * on the previous room and the edge alone. Same inference, less evidence —
   * which is what `confidence` is for rather than a reason to refuse.
   */
  unseen?: 'dark' | 'blind';
}

export interface Resolution {
  room: WorldRoom | null;
  method: ResolveMethod;
  /** Every room still consistent with the evidence. */
  candidates: WorldRoom[];
  /**
   * 0–1. Movement from a known room is near-certain; an exit signature that
   * still leaves several candidates is a guess and says so.
   */
  confidence: number;
  /**
   * A chain's step that may have walked a cast exit: the rooms its spell can
   * land in. The block read is then the room the exit table names, which the
   * character only passes through, so `room` is null and the next block is
   * looked for among these.
   */
  drawn?: readonly RoomId[];
}

const NONE: Resolution = { room: null, method: 'none', candidates: [], confidence: 0 };

/**
 * Whether the printed exits fit a room: every printed exit is one the server
 * can print, and every exit it always prints was printed. `Room.GetObviousExits`
 * lists an exit when `IsVisible`: a `TextExit` never is, a `HiddenExit` only
 * while open (`curStep == 0`), every other kind always. An equality over all
 * the realm's exits never placed 3/740, printed `n, se`, whose `d` is
 * `Text: go vortex` (todo 139). `cannotBe` (`parse/room.ts`) is the looser
 * one-sided test a move guard asks.
 */
export function fitsExits(printed: readonly Direction[], room: WorldRoom): boolean {
  const said = new Set<string>(printed);
  const can = new Set<string>(room.exits.filter(printable).map((exit) => exit.direction));
  return (
    printed.every((direction) => can.has(direction)) &&
    alwaysPrinted(room).every((direction) => said.has(direction))
  );
}

/** The exits a room always prints: every one but a text exit and a hidden one (`fitsExits`). */
export function alwaysPrinted(room: WorldRoom): Direction[] {
  return room.exits
    .filter((exit) => printable(exit) && exit.requirement?.kind !== 'hidden')
    .map((exit) => exit.direction);
}

const printable = (exit: WorldRoom['exits'][number]): boolean => exit.requirement?.kind !== 'text';

/**
 * The rooms a room block can be, from what is known before `Obvious exits:`:
 * the name, where the character was, and the claim the block answers. The
 * front of {@link resolveRoom}, and the whole answer the name line gets, so
 * the console's buttons and the room the tracker places read one ladder.
 */
export function narrowByName(graph: ResolveGraph, input: NameInput): Narrowed {
  const wanted = roomNameKey(input.name);
  const named = (): Narrowed => ({ method: 'name', rooms: graph.findByName(input.name) });

  /*
   * A draw, so the answer is inside the draw and nowhere else.
   *
   * Name first and then the printed exits, which is the ordinary ladder with
   * the realm narrowed to the rooms the spell can produce — and a refusal
   * where two of them are still consistent, because the whole point of the
   * narrowing is that a confident answer here is worth a plan and a wrong one
   * costs the walk. What follows a refusal is the client asking, which is what
   * `rm` is for: after a draw there is nothing else that can say.
   */
  if (input.among !== undefined) {
    const drawn = input.among
      .map((id) => graph.byId(id))
      .filter(
        (room): room is WorldRoom => room !== undefined && room.name.trim().toLowerCase() === wanted
      );
    if (drawn.length > 0) return { method: 'scattered', rooms: drawn };
    /*
     * The server put the character somewhere the spell's own range does not
     * cover. That is the realm data and the realm disagreeing, and neither the
     * draw nor the room walked out of is evidence any more — so the global
     * ladder below answers it from the name alone, with `previous` dropped.
     */
    return named();
  }

  /*
   * Movement from a known room. Cheapest and strongest: the realm data already
   * says where that exit leads, so there is nothing to search.
   *
   * The name is still verified. A mismatch means the belief about the previous
   * room was wrong, and continuing to trust it would compound the error room
   * after room — better to fall through and re-derive from scratch.
   */
  if (input.previous && input.moved) {
    const from = graph.byId(input.previous);
    const exit = from ? exitToward(from, input.moved) : undefined;
    /*
     * **The exit table's own room, including for an exit whose cast moves
     * you.** Such an exit answers with two room blocks and this rung reads
     * the *first*, which is the room the table names — the character really
     * does pass through it (`CastExit.TryMoveThroughExit` describes it
     * before it casts). Where the spell then puts them is the second block,
     * and it is resolved against the landing the claim carries
     * (`ResolveInput.among`), never against an exit.
     */
    const destination = exit ? graph.get(exit.map, exit.room) : undefined;
    if (destination && destination.name.trim().toLowerCase() === wanted) {
      return { method: 'movement', rooms: [destination] };
    }
  }

  /*
   * Something moved the character and it was not this client.
   *
   * A retreat, a drag, a follow the server did not announce in a shape this
   * client reads: the room that arrived is not the one being stood in, and no
   * queued direction explains it. What is knowable anyway is that the
   * character went **one step**, so the answer is somewhere in the ten rooms
   * around the last known one rather than anywhere in the realm.
   *
   * That is the whole difference between a client that recovers by itself and
   * one that has to ask. Measured against the shipped realm over all 190,443
   * (previous, destination) pairs: a name alone identifies the room 3.07% of
   * the time, a name inside the neighbourhood 11.44%, and a name with the
   * printed exit list 70.43%. The global ladder below was answering the first
   * of those three.
   *
   * Refused rather than guessed when the neighbourhood still holds several,
   * and left to the global ladder when it holds none — a recall or a
   * teleport is a step nobody took, and the realm is the right place to look
   * for the answer to that.
   */
  if (input.previous && !input.moved) {
    const near = neighbours(graph, input.previous, input.name);
    if (near.length > 0) return { method: 'neighbour', rooms: near };
  }

  /*
   * No room to step from, but a set of rooms the last block could be. The
   * rooms this block can be are the ones that set reaches, and none of them
   * carrying the printed name means the realm and the server disagree about
   * the way walked, so the realm answers from the name alone.
   */
  if (!input.previous && input.chain) {
    const reached = chainReach(graph, input.chain, input.moved ?? null).filter(
      (room) => roomNameKey(room.name) === wanted
    );
    if (reached.length > 0) return { method: 'chain', rooms: reached };
  }

  return named();
}

/**
 * The rooms a chain's set reaches: through the direction walked, itself on a
 * reprint, and one step any way (or a cast exit's landing) when something
 * moved the character that no queued direction explains. A text exit is not
 * walked by a direction. A cast exit whose spell runs a script can put the
 * character anywhere, so a set holding one reaches nothing and the chain ends.
 */
function chainReach(graph: ResolveGraph, chain: ChainInput, moved: Direction | null): WorldRoom[] {
  const found = new Map<RoomId, WorldRoom>();
  const reach = (room: WorldRoom | undefined): void => {
    if (room) found.set(roomId(room.map, room.room), room);
  };
  for (const id of chain.rooms) {
    const room = graph.byId(id);
    if (!room) continue;
    if (moved) {
      const exit = walkedExit(room, moved);
      if (exit?.requirement?.spellEffect === 'script') return [];
      if (exit) reach(graph.get(exit.map, exit.room));
    } else if (chain.stayed) {
      reach(room);
    } else {
      for (const near of around(graph, room)) reach(near);
    }
  }
  if (!moved && !chain.stayed) for (const id of chain.drawn) reach(graph.byId(id));
  return [...found.values()];
}

/** The exit `room` has towards `moved`. */
function exitToward(room: WorldRoom, moved: Direction): WorldRoom['exits'][number] | undefined {
  return room.exits.find((exit) => exit.direction === moved);
}

/**
 * The exit a typed direction walks out of a chain's room. Never a text exit:
 * a placed room claims one by its direction when its words are typed
 * (`directionOfTypedExit`), and an unplaced room claims none, so a chain's
 * direction is one the player or the route typed.
 */
export function walkedExit(
  room: WorldRoom,
  moved: Direction
): WorldRoom['exits'][number] | undefined {
  const exit = exitToward(room, moved);
  return exit?.requirement?.kind === 'text' ? undefined : exit;
}

/** Where the cast exits leading `moved` out of `from` into one of `into` land. */
function drawnThrough(
  graph: ResolveGraph,
  from: readonly RoomId[],
  moved: Direction,
  into: readonly WorldRoom[]
): RoomId[] {
  const reached = new Set<RoomId>(into.map((room) => roomId(room.map, room.room)));
  const drawn = new Set<RoomId>();
  for (const id of from) {
    const room = graph.byId(id);
    const exit = room ? walkedExit(room, moved) : undefined;
    const landing = exit?.requirement?.landing;
    if (!exit || !landing || !reached.has(roomId(exit.map, exit.room))) continue;
    for (const landed of landingRooms(landing)) drawn.add(landed);
  }
  return [...drawn];
}

export function resolveRoom(graph: ResolveGraph, input: ResolveInput): Resolution {
  const narrowed = narrowByName(graph, input);
  const { method } = narrowed;
  let { rooms } = narrowed;
  const printed = (room: WorldRoom): boolean => fitsExits(input.exits, room);
  /*
   * Rooms still tied after the name and the exits, settled by who is in them
   * where that leaves one: in Paradigm's nine Padded Cells with a north exit,
   * only 9/1259 is the old man's.
   */
  const tied = (left: WorldRoom[], rung: ResolveMethod): Resolution => {
    const here = input.present ? placingRooms(left, input.present) : left;
    if (here.length === 1 && left.length > 1) {
      return { room: here[0]!, method: 'also-here', candidates: here, confidence: 0.85 };
    }
    return { room: null, method: rung, candidates: here, confidence: 1 / here.length };
  };

  switch (method) {
    case 'scattered': {
      if (rooms.length === 1) {
        /*
         * A landing that names **one** room is an address, not an inference: the
         * realm's own spell table says where the character was put, and the name
         * agreeing is a check rather than the evidence. That is the standing a
         * `sys go`'s coordinates have, and it matters because certainty stops
         * the ladder re-deriving the room on the next look. Several rooms
         * narrowed to one by name is inference, and says so.
         */
        const exact = input.among?.length === 1;
        return { room: rooms[0]!, method, candidates: rooms, confidence: exact ? 1 : 0.95 };
      }
      const bySignature = rooms.filter(printed);
      if (bySignature.length === 1) {
        return { room: bySignature[0]!, method, candidates: bySignature, confidence: 0.9 };
      }
      return tied(bySignature.length > 1 ? bySignature : rooms, method);
    }
    case 'movement':
      return { room: rooms[0]!, method, candidates: rooms, confidence: 0.98 };
    case 'neighbour': {
      if (rooms.length === 1)
        return { room: rooms[0]!, method, candidates: rooms, confidence: 0.9 };
      const bySignature = rooms.filter(printed);
      if (bySignature.length === 1) {
        return { room: bySignature[0]!, method, candidates: bySignature, confidence: 0.85 };
      }
      return tied(bySignature.length > 1 ? bySignature : rooms, method);
    }
    case 'chain': {
      /*
       * The printed exits are asked of every room, a single one included: a
       * chain rests on each block before it, so a room the exits do not fit
       * ends it. The name ladder below then starts again from the realm.
       */
      const bySignature = rooms.filter(printed);
      if (bySignature.length === 0) {
        rooms = graph.findByName(input.name);
        break;
      }
      const drawn =
        input.chain && input.moved
          ? drawnThrough(graph, input.chain.rooms, input.moved, bySignature)
          : [];
      if (bySignature.length === 1 && drawn.length === 0) {
        return { room: bySignature[0]!, method, candidates: bySignature, confidence: 0.85 };
      }
      // A cast exit may have put the character in a room outside the set.
      if (drawn.length === 0) return tied(bySignature, method);
      return {
        room: null,
        method,
        candidates: bySignature,
        confidence: 1 / (bySignature.length + drawn.length),
        ...(drawn.length > 0 ? { drawn } : {})
      };
    }
    case 'name':
      break;
    default: {
      const unreachable: never = method;
      return unreachable;
    }
  }

  if (rooms.length === 0) return { ...NONE, candidates: [] };
  if (rooms.length === 1) {
    return { room: rooms[0]!, method: 'unique-name', candidates: rooms, confidence: 0.9 };
  }

  /*
   * Several rooms share the name, so match on the exit signature, with the
   * realm's hidden exits optional (`fitsExits`).
   */
  const bySignature = rooms.filter(printed);
  if (bySignature.length === 1) {
    return {
      room: bySignature[0]!,
      method: 'exit-signature',
      candidates: bySignature,
      confidence: 0.85
    };
  }
  if (bySignature.length > 1) {
    // Still ambiguous. Report the narrowed set rather than picking one: a
    // confidently wrong location sends the pathfinder somewhere else entirely.
    return tied(bySignature, 'exit-signature');
  }
  return { room: null, method: 'none', candidates: rooms, confidence: 0 };
}

/**
 * The rooms one step from `from` that carry `name`, the previous room included.
 *
 * Itself as well as its neighbours, because the thing that moved the character
 * may have moved it back, and a room that is genuinely where it already was is
 * the answer rather than a case to fall through on. A room command that moves
 * (`go vortex` in 3/784 to 3/740) is a step as an exit is, typed by hand or by
 * the walk. De-duplicated: two exits of one room can lead to the same place.
 */
function neighbours(graph: ResolveGraph, from: RoomId, name: string): WorldRoom[] {
  const origin = graph.byId(from);
  if (!origin) return [];

  const wanted = roomNameKey(name);
  return around(graph, origin).filter((room) => roomNameKey(room.name) === wanted);
}

/** `origin` and every room one exit or one room command from it, each once. */
function around(graph: ResolveGraph, origin: WorldRoom): WorldRoom[] {
  const seen = new Set<RoomId>();
  const found: WorldRoom[] = [];
  const consider = (room: WorldRoom | undefined): void => {
    if (!room) return;
    const id = roomId(room.map, room.room);
    if (seen.has(id)) return;
    seen.add(id);
    found.push(room);
  };

  consider(origin);
  for (const exit of origin.exits) consider(graph.get(exit.map, exit.room));
  for (const command of origin.commands ?? []) {
    for (const landing of commandRooms(command)) consider(graph.byId(landing));
  }
  return found;
}

/**
 * Where a character landed when the room would not say — a room too dark to
 * describe, or a character too blind to read one.
 *
 * `The room is pitch black - you can't see anything` is the whole room block:
 * no name, no description, no exits. Every rung of {@link resolveRoom} needs a
 * name, so the strongest method the client has is unavailable in the one case
 * it is the *only* method that could work.
 *
 * And a printed name would not save it either: **98% of the realm's dark rooms
 * share their name with another room** (29,164 of 29,894). Measured live in the
 * sewer, holding a full room block with name *and* exits, the ladder still
 * returned nothing, because five rooms are called `Sewer Tunnel`. Dead
 * reckoning from the previous room and the direction is the only answer that
 * exists.
 *
 * The evidence is not a guess, and it is checked rather than assumed:
 *
 * - a previous room the client actually identified,
 * - a direction it actually walked,
 * - an edge the realm data states runs that way, and
 * - and, for a *dark* room, a destination the realm data **also records as
 *   dark**, agreeing with what the server printed.
 *
 * That last one is the refusal. If the realm says the destination is lit, the
 * character is somewhere it did not expect and saying so is the whole point —
 * this returns nothing rather than placing it, with the room it expected kept
 * as the candidate so a reader can see what was ruled out. It does not apply
 * to a blinded character: see `DeadReckonInput.unseen`.
 *
 * Confidence is deliberately below the 0.98 a name-verified move earns: the
 * inference is sound but nothing corroborated the arrival except agreement
 * about the dark, and `confidence` exists to carry exactly that difference.
 */
export function resolveByDeadReckoning(graph: ResolveGraph, input: DeadReckonInput): Resolution {
  const from = graph.byId(input.previous);
  const exit = from ? exitToward(from, input.moved) : undefined;
  if (!exit) return { ...NONE, candidates: [] };

  const destination = graph.get(exit.map, exit.room);
  if (!destination) return { ...NONE, candidates: [] };

  // A blinded character is told the same sentence in a torchlit hall as in a
  // cavern, so there is nothing here for the realm data to agree or disagree
  // with and the refusal below would only throw the one answer available away.
  if (input.unseen === 'blind') {
    return {
      room: destination,
      method: 'dead-reckoning',
      candidates: [destination],
      confidence: 0.6
    };
  }

  // Absent is not dark: `buildRealm` writes the level only when the realm
  // recorded a non-zero one, so no value means an ordinarily lit room.
  const dark = destination.light !== undefined && destination.light < 0;
  if (!dark) {
    return { room: null, method: 'none', candidates: [destination], confidence: 0 };
  }

  return {
    room: destination,
    method: 'dead-reckoning',
    candidates: [destination],
    confidence: 0.75
  };
}

/**
 * Resolution from an explicit `Location: map,room` in a profile.
 *
 * The only source that is not inference. Kept separate so a caller can prefer
 * it over anything this module derives.
 */
export function resolveFromCoordinates(graph: ResolveGraph, map: number, room: number): Resolution {
  const found = graph.get(map, room);
  if (!found) return { ...NONE, candidates: [] };
  return { room: found, method: 'coordinates', candidates: [found], confidence: 1 };
}

export { roomId };

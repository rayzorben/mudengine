import type { RoomId } from '../../shared/world';
import type { LairPass } from '../../shared/verdict';

/**
 * What one pass through each room's lair takes from one character — the hit
 * points and whether the wire settles that it happens (`LairPass`) —
 * remembered until the character changes.
 *
 * The router asks about every room it expands, and weighing a lair means
 * building its monsters' entities and running the combat arithmetic against
 * the sheet — cheap once, expensive fifty-seven thousand times a route. The
 * answer depends on the character as they stand (level, armour, standing, the
 * weapon in hand, the class row, the server's family), so the memo is keyed on
 * a *fitness* string built from exactly those figures: when any of them moves
 * — a level gained, a helm put on — the whole table is dropped and the lairs
 * are weighed afresh as the router reaches them. Health is deliberately not
 * among them: the damage is what is remembered, and the share of the health
 * the character has now is taken at every call. Nothing is written to disk;
 * the figures are derived and the sheet is re-read every session anyway.
 *
 * A lair the realm states is kept by its text (2026-12-15). Its pass reads
 * nothing of the room but that text, and many rooms state the same lair: one
 * route read weighed 6,190 rooms that were 782 lairs. The figures move about
 * every 79 seconds of play, so the table is dropped that often, and the first
 * read after each was three times the next (238 ms against 74 on orohost). A
 * room priced by who the wire saw come into it is its own answer and stays
 * kept by the room.
 *
 * Null is remembered too: a room with no lair, or one nothing can price, is
 * asked about as often as any other.
 */
export class LairCosts {
  private fitness = '';
  private readonly rooms = new Map<RoomId, LairPass | null>();
  /** By a stated lair's text: its pass, or `BY_ROOM` for a text whose pass is its room's own. */
  private readonly lairs = new Map<string, LairPass | null | typeof BY_ROOM>();

  constructor(private readonly weigh: (room: RoomId) => WeighedLair) {}

  /** The pass for one room, whose lair text is `lair`, under the character described by `fitness`. */
  at(fitness: string, room: RoomId, lair: string | undefined): LairPass | null {
    if (fitness !== this.fitness) {
      this.fitness = fitness;
      this.rooms.clear();
      this.lairs.clear();
    }
    const stated = lair === undefined ? undefined : this.lairs.get(lair);
    if (stated !== undefined && stated !== BY_ROOM) return stated;
    const held = this.rooms.get(room);
    if (held !== undefined) return held;
    const weighed = this.weigh(room);
    if (lair !== undefined) this.lairs.set(lair, weighed.statedLair ? weighed.pass : BY_ROOM);
    if (!weighed.statedLair || lair === undefined) this.rooms.set(room, weighed.pass);
    return weighed.pass;
  }

  /** How many answers are remembered under the current fitness: stated lairs, and rooms of their own. */
  get size(): number {
    return this.rooms.size + [...this.lairs.values()].filter((kept) => kept !== BY_ROOM).length;
  }
}

/** A text weighed and found to be no stated lair: each of its rooms is weighed for itself. */
const BY_ROOM = Symbol('by room');

/**
 * A room's pass, and whether it is its stated lair's: the same for every
 * room stating that lair, where one priced by who came in is that room's.
 */
export interface WeighedLair {
  pass: LairPass | null;
  statedLair: boolean;
}

/**
 * Whether what stops a room's spell on the way is still carried. A walk is
 * planned on the pack as it was: Cretin's log raft was dropped on Main Road,
 * and ten minutes later the walk jumped off the Bridge into the Silver River,
 * which took fifteen health every few seconds and had no way out without one
 * (2026-12-24). Read when the pack changes, not each step. A walk whose
 * stopper is gone ends where it stands, unless the character already stands in
 * a room that hurts, where only moving on helps. `mudengine-automation` ›
 * `parts/walking.md`.
 */
import { t } from '../app/i18n';
import type { PassageAhead } from '../automation/walk/ports';
import { packRows, type CharacterState } from '../../shared/character';
import type { RoomId, RouteStep } from '../../shared/world';
import { ownStoppers, roomsEntered, stopperHeld } from '../world/navigation/stoppers';
import type { RoomHazards } from './RoomHazards';

export interface StopperKeptParts {
  readonly hazards: Pick<RoomHazards, 'stoppersAlong' | 'hurtsHere'>;
  /** The room's own spell. */
  spellOf(room: RoomId): number | undefined;
}

export class StopperKept {
  /** The walk's destination, and the pack it was last read for. */
  private to: RoomId | null = null;
  private rows: readonly number[] | null = null;
  /** The spells on the way the pack stopped when last read. */
  private stopped: ReadonlySet<number> = new Set();

  constructor(private readonly parts: StopperKeptParts) {}

  reset(): void {
    this.to = null;
    this.rows = null;
    this.stopped = new Set();
  }

  /** `steps` is what is left of the walk: the stop where its stopper is gone, else null. */
  ahead(steps: readonly RouteStep[], state: CharacterState): PassageAhead | null {
    const { hazards, spellOf } = this.parts;
    const to = steps.at(-1)?.to;
    const pack = packRows(state.inventory);
    if (to === undefined || pack === null) return null;
    if (to !== this.to) this.reset();
    if (this.rows === pack) return null;
    this.to = to;
    this.rows = pack;
    const way = hazards.stoppersAlong(roomsEntered(steps, spellOf));
    const gone = way.find((spell) => this.stopped.has(spell.spell) && !stopperHeld(spell, pack));
    // By the item itself: a waterskin used up has cast its ward, which outlives it (`ownItems`).
    const held = way.filter(({ items }) => items.some(({ id }) => pack.includes(id)));
    this.stopped = new Set(held.map(({ spell }) => spell));
    if (gone === undefined || hazards.hurtsHere(state) !== null) return null;
    const items = ownStoppers(gone)
      .map(({ name }) => name)
      .join(', ');
    return { kind: 'stop', why: t('automation.wards.stopperGone', { spell: gone.name, items }) };
  }
}

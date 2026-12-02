/**
 * Wearing a carried item that stops the spell of the room ahead (the user,
 * 2026-12-01): the sunstone wristband against desert spell 2's sinkhole. A
 * death leaves it in the pack, and it goes on before the move into the room,
 * in the move's own band. The server's `failitem` passes on an item anywhere
 * in the inventory (`TextBlockPart.cs`), so wearing it is the user's rule;
 * the server passes it carried. Under `Wards`' switch
 * (`automation.health.useWards`).
 *
 * One `wear` an item: a refusal (a full slot, a level short) is not asked
 * again until a death, a reconnect or the pack showing it worn and taken off,
 * and that is said once.
 * See `mudengine-automation` › *A room's ward is kept up off the pack*.
 */
import type { CommandQueue } from './CommandQueue';
import { t } from '../app/i18n';
import { tuning } from '../app/tuning';
import type { Priority } from '../../shared/automation';
import type { CharacterState } from '../../shared/character';
import type { NoticeSink } from '../../shared/decisionSettings';
import { bareName } from '../../shared/items';
import {
  hazardFor,
  hazardStoppers,
  nameAnswersTo,
  type RoomId,
  type WorldItem
} from '../../shared/world';
import type { SessionModule } from './Module';
import type { WardSources } from './Wards';

export interface StopperWearSources extends Pick<WardSources, 'hazardAt'> {
  /** The realm's row for an item. */
  item(id: number): WorldItem | undefined;
  /** The slot the realm wears an item of this name in, or null for one that is not worn. */
  slotOf(name: string): string | null;
  /** Whether the realm's item rules are followed now (`Wards.using`). */
  using(): boolean;
}

/** A carried, unworn stopper for the room ahead; `askedAt` is when its one `wear` went out, if it has. */
interface Unworn {
  id: number;
  name: string;
  hazard: string;
  askedAt: number | undefined;
}

export class StopperWear implements SessionModule {
  /** When the one `wear` for each item went out, by realm row. */
  private readonly askedAt = new Map<number, number>();
  /** Items said to be left unworn after their one `wear`, once each. */
  private readonly saidLeft = new Set<number>();

  constructor(
    private readonly queue: CommandQueue,
    private readonly sources: StopperWearSources,
    private readonly notice: NoticeSink,
    private readonly now: () => number = () => Date.now()
  ) {}

  reset(): void {
    this.askedAt.clear();
    this.saidLeft.clear();
  }

  /** A death puts what was worn back in the pack, so each item is asked for again. */
  died(): void {
    this.reset();
  }

  /** Whether `beforeStep` into `to` would wear something now. Queues and says nothing. */
  owed(to: RoomId, state: CharacterState): boolean {
    const found = this.unworn(to, state);
    return found !== null && found.askedAt === undefined;
  }

  /** A move is about to go into `to`: what stops its spell goes on first. Whether a `wear` was queued. */
  beforeStep(to: RoomId, state: CharacterState, band: Priority = 'movement'): boolean {
    const found = this.unworn(to, state);
    if (found === null) return false;
    const { id, name, hazard, askedAt } = found;
    if (askedAt !== undefined) {
      // Said once the answer has had the retry floor to show in the pack.
      if (this.now() - askedAt < tuning().spells.blessRetryMs || this.saidLeft.has(id))
        return false;
      this.saidLeft.add(id);
      this.notice(t('automation.wards.wearNotAgain', { item: name, hazard }), 'ward-use');
      return false;
    }
    const queued = this.queue.enqueue({
      command: `wear ${name}`,
      priority: band,
      coalesceKey: `stopper-wear:${id}`,
      decision: 'ward-use',
      expiresAt: this.now() + tuning().spells.buffExpiresMs,
      reason: t('automation.wards.wearReason', { item: name, hazard }),
      // Counted at the send: one the queue dropped is asked for again.
      onSent: () => this.askedAt.set(id, this.now())
    });
    if (queued) this.notice(t('automation.wards.wearing', { item: name, hazard }), 'ward-use');
    return queued;
  }

  /** The first carried stopper of the room's spell that is worn in a slot and is not on, or null. */
  private unworn(room: RoomId, state: CharacterState): Unworn | null {
    if (!this.sources.using() || state.inventory.listedAt === null) return null;
    const found = this.sources.hazardAt(room);
    if (found === null) return null;
    const hazard = hazardFor(found.hazard, { level: state.progress.level });
    for (const id of hazardStoppers(hazard, 'fails')) {
      const row = this.sources.item(id);
      if (row === undefined) continue;
      const copies = state.inventory.items.filter((each) =>
        nameAnswersTo(bareName(each.name), bareName(row.name))
      );
      const carried = copies[0];
      if (carried === undefined || this.sources.slotOf(row.name) === null) continue;
      if (copies.some((each) => each.equipped)) {
        // On now: one taken off later is put on again.
        this.askedAt.delete(id);
        this.saidLeft.delete(id);
        continue;
      }
      const name = bareName(carried.name);
      return { id, name, hazard: found.spell.name, askedAt: this.askedAt.get(id) };
    }
    return null;
  }
}

/**
 * Wearing a carried item that stops the spell of the room ahead (the user,
 * 2026-12-01): the sunstone wristband against desert spell 2's sinkhole. A
 * death leaves it in the pack, and it goes on before the move into the room,
 * in the move's own band. The server's `failitem` passes on an item anywhere
 * in the inventory (`TextBlockPart.cs`), so wearing it is the user's rule;
 * the server passes it carried. Under `Wards`' switch
 * (`automation.health.useWards`). A timed passage's stopper goes on whatever
 * the switch says: the server asks for it worn (`Spell.cs:970`), and the walk
 * waits for it (`standing`).
 *
 * One `wear` an item: a refusal (a full slot, a level short) is not asked
 * again until a death, a reconnect, the pack showing it worn and taken off or
 * a walk stopped for it (`askAgain`), and that is said once.
 * See `mudengine-automation` › *A room's ward is kept up off the pack*.
 */
import type { CommandQueue } from './CommandQueue';
import { t } from '../app/i18n';
import { tuning } from '../app/tuning';
import type { Priority } from '../../shared/automation';
import type { CharacterState } from '../../shared/character';
import type { NoticeSink } from '../../shared/decisionSettings';
import { equip, equipOnePlan, type GearPlan } from '../../shared/gear';
import { bareName, sameItem } from '../../shared/items';
import {
  hazardFor,
  hazardStoppers,
  nameAnswersTo,
  type Corridor,
  type RoomId,
  type WorldItem
} from '../../shared/world';
import { stopperWorn } from '../world/navigation/passages';
import { clashNotices } from './gearNotices';
import type { SessionModule } from './Module';
import type { WardSources } from './Wards';

export interface StopperWearSources extends Pick<WardSources, 'hazardAt'> {
  /** The realm's row for an item. */
  item(id: number): WorldItem | undefined;
  /** The slot the realm wears an item of this name in, or null for one that is not worn. */
  slotOf(name: string): string | null;
  /** Whether the realm's item rules are followed now (`Wards.using`). */
  using(): boolean;
  /** The timed passage a room is under, with the stoppers this character can wear, or null. */
  passage(room: RoomId): Corridor | null;
}

/** One `wear` that went out: the item's name in the pack, when, and whether it was for a timed passage. */
interface Asked {
  name: string;
  at: number;
  passage: boolean;
}

/** A carried, unworn stopper for the room ahead; `askedAt` is when its one `wear` went out, if it has. */
interface Unworn {
  id: number;
  name: string;
  hazard: string;
  askedAt: number | undefined;
  /** Whether it is a timed passage's, which stops nothing carried. */
  passage?: true;
}

/**
 * Where a passage's stopper stands: worn (or the room is under none), its
 * `wear` asked or about to be, still off once that has had its time, not
 * carried, or a pack nobody has listed.
 */
export type StopperStanding =
  { kind: 'on' | 'none' | 'unlisted' } | { kind: 'coming' | 'left'; item: string };

/** What puts a stopper on as the hands are now: no weapon comes off for one. */
function wearing(name: string, state: CharacterState): Pick<GearPlan, 'commands' | 'clashes'> {
  return equipOnePlan(name, state.inventory.items, 'off-hand');
}

export class StopperWear implements SessionModule {
  /** The one `wear` that went out for each item, by realm row. */
  private readonly asked = new Map<number, Asked>();
  /** Items said to be left unworn after their one `wear`, once each. */
  private readonly saidLeft = new Set<number>();
  /** The lines said of an item kept off by the other hand's, once each. */
  private readonly saidClash = new Set<string>();

  constructor(
    private readonly queue: CommandQueue,
    private readonly sources: StopperWearSources,
    private readonly notice: NoticeSink,
    private readonly now: () => number = () => Date.now()
  ) {}

  reset(): void {
    this.asked.clear();
    this.saidLeft.clear();
    this.saidClash.clear();
  }

  /**
   * The passage stoppers whose `wear` is out and unanswered. The gear sets
   * read these as worn: `You have removed dented wizard's hat.` is a line
   * ahead of `You are now wearing gnomish fish-helm.`, and a set dressed
   * between the two put the hat back over Cretin's helm at the Icy Lake
   * (2026-12-25).
   */
  goingOn(): readonly string[] {
    return [...this.asked.values()]
      .filter((ask) => ask.passage && !this.waited(ask.at))
      .map((ask) => ask.name);
  }

  /** Ends the ask of each passage stopper the pack now shows worn. */
  seen(items: CharacterState['inventory']['items']): void {
    for (const [id, ask] of [...this.asked]) {
      if (ask.passage && items.some((item) => item.equipped && sameItem(item.name, ask.name))) {
        this.forget(id);
      }
    }
  }

  /** The walk stopped outside `room` with its stopper off: the next walk there asks for it again. */
  askAgain(room: RoomId): void {
    for (const { id } of this.sources.passage(room)?.stoppers ?? []) this.forget(id);
  }

  private forget(id: number): void {
    this.asked.delete(id);
    this.saidLeft.delete(id);
  }

  /** A death puts what was worn back in the pack, so each item is asked for again. */
  died(): void {
    this.reset();
  }

  /** Whether `beforeStep` into `to` would wear something now. Queues and says nothing. */
  owed(to: RoomId, state: CharacterState): boolean {
    const found = this.unworn(to, state);
    if (found === null || found.askedAt !== undefined) return false;
    return wearing(found.name, state).clashes.length === 0;
  }

  /** Where the stopper of the passage at `to` stands. */
  standing(to: RoomId, state: CharacterState): StopperStanding {
    const passage = this.sources.passage(to);
    if (passage === null || stopperWorn(passage, state.inventory.items)) return { kind: 'on' };
    if (state.inventory.listedAt === null) return { kind: 'unlisted' };
    const found = this.unworn(to, state);
    if (found?.passage !== true) return { kind: 'none' };
    const left = this.waited(found.askedAt) || wearing(found.name, state).clashes.length > 0;
    return { kind: left ? 'left' : 'coming', item: found.name };
  }

  /** Whether a `wear` asked then has had the retry floor to show in the pack. */
  private waited(askedAt: number | undefined): boolean {
    return askedAt !== undefined && this.now() - askedAt >= tuning().spells.blessRetryMs;
  }

  /** A move is about to go into `to`: what stops its spell goes on first. Whether a `wear` was queued. */
  beforeStep(to: RoomId, state: CharacterState, band: Priority = 'movement'): boolean {
    const found = this.unworn(to, state);
    if (found === null) return false;
    const { id, name, hazard, askedAt, passage } = found;
    if (askedAt !== undefined) {
      if (!this.waited(askedAt) || this.saidLeft.has(id)) return false;
      this.saidLeft.add(id);
      const said = { item: name, hazard };
      this.notice(
        passage === true
          ? t('automation.wards.wearNotAgainPassage', said)
          : t('automation.wards.wearNotAgain', said),
        'ward-use'
      );
      return false;
    }
    const expiresAt = this.now() + tuning().spells.buffExpiresMs;
    const reason = t('automation.wards.wearReason', { item: name, hazard });
    // Weighed at each step, so a stopper goes on once the hand is free.
    const { commands, clashes } = wearing(name, state);
    if (clashes.length > 0) {
      const fresh = clashNotices(clashes).filter((said) => !this.saidClash.has(said));
      for (const said of fresh) {
        this.saidClash.add(said);
        this.notice(said, 'ward-use');
      }
      return false;
    }
    for (const command of commands.filter((each) => each !== equip(name))) {
      const coalesceKey = `stopper-wear:${command}`;
      this.queue.enqueue({
        ...{ command, priority: band, coalesceKey, expiresAt, reason },
        decision: 'ward-use'
      });
    }
    const queued = this.queue.enqueue({
      command: equip(name),
      priority: band,
      coalesceKey: `stopper-wear:${id}`,
      decision: 'ward-use',
      expiresAt,
      reason,
      // Counted at the send: one the queue dropped is asked for again.
      onSent: () => this.asked.set(id, { name, at: this.now(), passage: passage === true })
    });
    if (queued) this.notice(t('automation.wards.wearing', { item: name, hazard }), 'ward-use');
    return queued;
  }

  /** The first carried stopper of the room's passage or spell that is worn in a slot and is not on, or null. */
  private unworn(room: RoomId, state: CharacterState): Unworn | null {
    if (state.inventory.listedAt === null) return null;
    const passage = this.sources.passage(room);
    if (passage !== null) {
      // Any one of them stops it, so none goes on beside one that is worn.
      const off = (passage.stoppers ?? []).map(({ id }) => this.offNow(id, passage.name, state));
      const first = off.find((each) => each !== null) ?? null;
      if (first !== null && !stopperWorn(passage, state.inventory.items))
        return { ...first, passage: true };
    }
    const found = this.sources.using() ? this.sources.hazardAt(room) : null;
    if (found === null) return null;
    const hazard = hazardFor(found.hazard, { level: state.progress.level });
    for (const id of hazardStoppers(hazard, 'fails')) {
      const off = this.offNow(id, found.spell.name, state);
      if (off !== null) return off;
    }
    return null;
  }

  /** This item where it is carried, worn in a slot and not on; null otherwise. */
  private offNow(id: number, hazard: string, state: CharacterState): Unworn | null {
    const row = this.sources.item(id);
    if (row === undefined) return null;
    const copies = state.inventory.items.filter((each) =>
      nameAnswersTo(bareName(each.name), bareName(row.name))
    );
    const carried = copies[0];
    if (carried === undefined || this.sources.slotOf(row.name) === null) return null;
    if (copies.some((each) => each.equipped)) {
      // On now: one taken off later is put on again.
      this.forget(id);
      return null;
    }
    return { id, name: bareName(carried.name), hazard, askedAt: this.asked.get(id)?.at };
  }
}

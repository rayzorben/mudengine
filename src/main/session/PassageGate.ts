/**
 * Whether the walk's next step may go into a timed passage: one the walk
 * outlasts waits until its stopper is seen worn and is not entered without
 * one. Cretin drowned on the way to the Ice Jewel Cave, 2026-12-24. The `wear`
 * itself is `StopperWear`'s, sent ahead of the step by `RoomAhead`.
 * `mudengine-automation` › *Under a timed spell the walk moves and does
 * nothing else*.
 */
import { t } from '../app/i18n';
import { tuning } from '../app/tuning';
import type { CommandQueue } from '../automation/CommandQueue';
import type { StopperWear } from '../automation/StopperWear';
import type { PassageAhead } from '../automation/walk/ports';
import { passagesThrough, type SpellOver } from '../world/navigation/passages';
import type { CharacterState } from '../../shared/character';
import { roomAddress, type RoomId, type RouteStep } from '../../shared/world';

export interface PassageGateParts {
  queue: Pick<CommandQueue, 'enqueue'>;
  wear: Pick<StopperWear, 'standing' | 'askAgain'>;
  spellOver: SpellOver;
  /** The names of the passage's stoppers this character can wear. */
  wearable(room: RoomId): readonly string[];
  /** The stops of the lap being walked, none without one: a lap goes round inside, however short its legs. */
  lapStops(): readonly RoomId[];
}

const GO: PassageAhead = { kind: 'go' };

export class PassageGate {
  /** When the inventory was first waited on at a passage, until a listing is read. */
  private unlistedSince: number | null = null;

  constructor(
    private readonly parts: PassageGateParts,
    private readonly now: () => number = () => Date.now()
  ) {}

  reset(): void {
    this.unlistedSince = null;
  }

  /** `steps` is what is left of the walk. Already inside, only moving on helps, so every step goes. */
  ahead(steps: readonly RouteStep[], state: CharacterState): PassageAhead {
    if (state.inventory.listedAt !== null) this.unlistedSince = null;
    const next = steps[0];
    if (next === undefined) return GO;
    const from = roomAddress(state.room) ?? next.from;
    if (this.parts.spellOver(from) !== null) return GO;
    const rooms = steps.map((step) => step.to);
    const { spellOver, lapStops } = this.parts;
    const entered = passagesThrough(from, rooms, spellOver, lapStops())[0];
    if (entered === undefined || entered.at !== 0) return GO;
    const standing = this.parts.wear.standing(next.to, state);
    const at = { room: next.name, spell: entered.name };
    // One walked out of in time is waited at only for a stopper already on its way. A lap's
    // later legs count a carried stopper as worn, so one that would not go on ends it here.
    const refused = standing.kind === 'left' && lapStops().length > 0;
    if (!entered.outlasts && standing.kind !== 'coming' && !refused) return GO;
    const said = { ...at, rooms: entered.walked };
    switch (standing.kind) {
      case 'on':
        return GO;
      case 'coming':
        return {
          kind: 'wait',
          why: t('automation.wards.passageWaiting', { ...at, item: standing.item })
        };
      case 'unlisted':
        return this.listFirst(said);
      case 'left':
        this.parts.wear.askAgain(next.to);
        return {
          kind: 'stop',
          why: t('automation.wards.passageNotWorn', { ...said, item: standing.item })
        };
      case 'none': {
        const items = this.parts.wearable(next.to).join(', ');
        const why =
          items.length === 0
            ? t('automation.wards.passageNothing', said)
            : t('automation.wards.passageNoneCarried', { ...said, items });
        return { kind: 'stop', why };
      }
      default: {
        const never: never = standing;
        return never;
      }
    }
  }

  /** Asks for the inventory once and waits for it, as long as any unread listing is waited on. */
  private listFirst(said: { room: string; spell: string; rooms: number }): PassageAhead {
    const now = this.now();
    const wait = tuning().queue.unreadRetryMs;
    if (this.unlistedSince === null) {
      this.unlistedSince = now;
      this.parts.queue.enqueue({
        command: 'i',
        priority: 'probe',
        coalesceKey: 'probe:i',
        decision: 'ward-use',
        expiresAt: now + wait,
        reason: t('automation.wards.passageListReason', said)
      });
    } else if (now - this.unlistedSince >= wait) {
      // The next walk to try it waits afresh.
      this.unlistedSince = null;
      return { kind: 'stop', why: t('automation.wards.passageUnlisted', said) };
    }
    return { kind: 'wait', why: t('automation.wards.passageListing', said) };
  }
}

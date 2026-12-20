/**
 * Leading at a locked door, one Enter for a member who may be standing here
 * unlisted, when they are the best hand in the party. A member who sneaks
 * behind the leader comes in after the leader's room is printed, and the
 * room says nothing when they do, so the ladder saw nobody who could pick and
 * bashed or waited: Rayzor and Brakkle on Paradigm, 2026-12-20, twice in a
 * minute until the player typed `@do pi`. Once per way, until the door is
 * behind the walk. `mudengine-automation` › parts/walking.md.
 */
import { t } from '../../app/i18n';
import type { RouteStep } from '../../../shared/world';
import type { DecisionKind } from '../../../shared/decisionSettings';
import { wayOf, type WalkerEvents } from './ports';

export class MemberLook {
  /** The way the room was printed again at, or null. */
  private lookedAt: string | null = null;

  constructor(
    private readonly events: Pick<WalkerEvents, 'notice'>,
    /** One Enter; true when the queue took it (a refusal is the queue's to record). */
    private readonly reprint: (reason: string, decision: DecisionKind) => boolean
  ) {}

  /** Sends the Enter for `who` at the step's way; true when it went, false once looked or refused. */
  ask(step: RouteStep, who: string): boolean {
    const way = wayOf(step);
    if (this.lookedAt === way) return false;
    if (!this.reprint(t('automation.walk.reasonMemberLook', { who }), 'door-stop')) return false;
    this.lookedAt = way;
    this.events.notice?.(t('automation.walk.memberLook', { who }), 'door-stop');
    return true;
  }

  /** The door is behind the walk, or a new connection: the next door is looked at afresh. */
  forget(): void {
    this.lookedAt = null;
  }
}

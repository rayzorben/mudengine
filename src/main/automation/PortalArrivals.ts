/**
 * Leading, the wait in front of a command that moves only whoever types it,
 * until the followers are in the room to hear `@party` and type it too. The
 * server moves a follower a moment after the leader: Rayzor reached Dhelvanen
 * with Yang one room behind, said `@party ask Dhelvanen ready` to an empty
 * room and went through alone (MajorBBS, 2027-01-02 08:21:54 UTC). Bounded by
 * `tuning.remotes.portalArrivalMs`; past it the walk goes on and
 * `PartyRegroup` waits on the far side.
 * `mudengine-automation` › parts/remotes.md.
 */
import { t } from '../app/i18n';
import { tuning } from '../app/tuning';
import { partyMembers, standingHere, type CharacterState } from '../../shared/character';
import { REREAD_ROOM } from '../../shared/commands';
import type { AutomationConfig } from '../../shared/config';
import type { RouteStep } from '../../shared/world';
import type { CommandQueue } from './CommandQueue';
import { PartyCompany } from './PartyCompany';
import { partyCrossing, type PartyRegroupEvents } from './PartyRegroup';

/** The wait in one room: the arrival it began on (`Room.arrival`), and when. */
interface Waiting {
  arrival: number;
  since: number;
  /** Said and let go: not waited for again in this room. */
  over: boolean;
}

export class PortalArrivals {
  private readonly company = new PartyCompany();
  private waiting: Waiting | null = null;

  constructor(
    private config: AutomationConfig,
    private readonly queue: Pick<CommandQueue, 'enqueue'>,
    private readonly events: Pick<PartyRegroupEvents, 'notice' | 'away'> = {},
    private readonly now: () => number = Date.now
  ) {}

  configure(config: AutomationConfig): void {
    this.config = config;
  }

  reset(): void {
    this.company.forget();
    this.waiting = null;
  }

  onCharacter(state: CharacterState): void {
    this.company.note(state);
  }

  /** Whether `next` waits for members who came this far and are not in the room yet. */
  waits(next: RouteStep | undefined, state: CharacterState): boolean {
    if (next === undefined || partyCrossing(next.direction, undefined) !== 'alone') return false;
    const { enabled, party } = this.config;
    if (!enabled || !party.relayPortals || state.party.following !== null) return false;
    const here = standingHere(state);
    const missing = this.company
      .seenWith(partyMembers(state), state)
      .filter((member) => !here.has(member.toLowerCase()) && this.events.away?.(member) !== true);
    if (missing.length === 0) return false;
    const members = missing.join(', ');
    const waiting = this.waitIn(state.room.arrival, next.command, members);
    if (waiting.over) return false;
    const { portalArrivalMs } = tuning().remotes;
    if (this.now() - waiting.since < portalArrivalMs) return true;
    waiting.over = true;
    const seconds = Math.round(portalArrivalMs / 1000);
    this.events.notice?.(
      t('automation.party.portalArrivalOver', { members, seconds, command: next.command }),
      'party-relay-portal'
    );
    return false;
  }

  /** The wait in this room, begun and said on the first ask. */
  private waitIn(arrival: number, command: string, members: string): Waiting {
    if (this.waiting?.arrival === arrival) return this.waiting;
    const waiting: Waiting = { arrival, since: this.now(), over: false };
    this.waiting = waiting;
    this.events.notice?.(
      t('automation.party.portalArrivalWait', { members, command }),
      'party-relay-portal'
    );
    // A sneaking follower's arrival never prints, and the room lists them.
    this.queue.enqueue({
      command: REREAD_ROOM,
      priority: 'probe',
      coalesceKey: 'party:portal:look',
      stillWanted: () => this.waiting === waiting && !waiting.over,
      reason: t('automation.party.reasonLookArrivals', { members }),
      decision: 'party-relay-portal'
    });
    return waiting;
  }
}

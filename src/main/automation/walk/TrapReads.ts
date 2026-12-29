/**
 * What a trap took is read before the next step. The trap's room is read a
 * moment before the prompt with the new health on it, so a step decided on
 * the room is decided on the health from before the trap (Yang, 2026-12-28:
 * 336 read, 213 left, and the second of two 200-damage traps walked into).
 * The step waits for the first prompt after the landing and, leading, for a
 * party list asked for after it, since a trap on a member prints no figure
 * here. Bounded by `tuning.walk.trapReadMs`. See `mudengine-automation` ›
 * parts/walking.md.
 */
import { isPrompt, type Block } from '../../../shared/blocks';
import { joinedMembers, type CharacterState } from '../../../shared/character';
import type { AutomationConfig } from '../../../shared/config';
import { keepsMoving } from '../../../shared/stillness';
import { t } from '../../app/i18n';
import { tuning } from '../../app/tuning';
import { taken, type CommandQueue } from '../CommandQueue';
import { partyListingIntent } from '../PartyListing';
import type { WalkerEvents } from './ports';

interface TrapLanding {
  readonly at: number;
  /** When a step first waited on this, which `trapReadMs` runs from: an arrival can stand for an hour. */
  waitedFrom: number | null;
  /** Whether a prompt has been read since. */
  own: boolean;
  /** The party list asked for since: `listing` from its header to the prompt behind its rows. */
  party: 'unasked' | 'asked' | 'listing' | 'read';
}

export class TrapReads {
  private landing: TrapLanding | null = null;

  constructor(
    private readonly queue: Pick<CommandQueue, 'offer'>,
    private readonly events: Pick<WalkerEvents, 'notice'>,
    private readonly now: () => number = () => Date.now()
  ) {}

  /** A step through a trap landed; `own` where prompts have been read since, as after a fight there. */
  passed(own = false): void {
    this.landing = { at: this.now(), waitedFrom: null, own, party: 'unasked' };
  }

  /** Every block, walking or not: a lap's next leg starts from the room this one landed in. */
  onBlock(block: Block): void {
    const landing = this.landing;
    if (landing === null) return;
    if (block.type === 'party-roster' || block.type === 'party-alone') {
      if (landing.party === 'asked') landing.party = 'listing';
    } else if (isPrompt(block.type)) {
      landing.own = true;
      if (landing.party === 'listing') landing.party = 'read';
    }
  }

  /** Whether the step out of the trap's room still waits for a reading. */
  owed(state: CharacterState, config: AutomationConfig): boolean {
    const landing = this.landing;
    if (landing === null) return false;
    if (landing.own && landing.party === 'unasked')
      landing.party = this.askParty(landing, state, config) ? 'asked' : 'read';
    if (landing.own && landing.party === 'read') {
      this.landing = null;
      return false;
    }
    landing.waitedFrom ??= this.now();
    if (this.now() - landing.waitedFrom < tuning().walk.trapReadMs) return true;
    this.landing = null;
    this.events.notice?.(t('automation.walk.trapUnread'), 'walk-trap-rest');
    return false;
  }

  reset(): void {
    this.landing = null;
  }

  /** `par`, when members came through the trap too; false where none goes. */
  private askParty(landing: TrapLanding, state: CharacterState, config: AutomationConfig): boolean {
    if (state.party.following !== null || joinedMembers(state).length === 0) return false;
    // Nothing waits for the party's bars at a share of 0, nor in a room on a timer.
    if (config.health.restBeforeTraps <= 0 || keepsMoving(state)) return false;
    return taken(
      this.queue.offer({
        ...partyListingIntent(config, 'walk-trap-rest', landing.at),
        reason: t('automation.walk.reasonParAfterTrap')
      })
    );
  }
}

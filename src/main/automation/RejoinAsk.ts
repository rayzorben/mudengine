/**
 * Following, back from this character's own hangup: the leader the record
 * carried (`PartyRejoin.owedLeader`) is asked to take it back on the first
 * room read after the dial, `@invite` when `Also here:` lists them and
 * `@comeback` when it does not (the user, 2026-11-13: Yang came back in the
 * Dragon Nest with Nito gone and stood until `/nito @comeback` was typed).
 * Once a connection, under the master switch alone, as the rejoin's `join` is
 * (`AutoJoin`); `Remotes.ask` upgrades `@comeback` for a leader on this client.
 * An `@invite` no invitation followed within `tuning.remotes.replyMs`, from a
 * leader who has since left the room, is followed by one `@comeback`
 * (2026-12-02: Rayzor walked out as Yang asked, and Yang stood there).
 * `mudengine-automation` › parts/remotes.md.
 */
import { t } from '../app/i18n';
import { tuning } from '../app/tuning';
import { standingHere, withAParty, type CharacterState } from '../../shared/character';
import type { AutomationConfig } from '../../shared/config';
import type { NoticeSink } from '../../shared/decisionSettings';
import { REJOIN, type PartyRejoin } from './PartyRejoin';

export interface RejoinAskEvents {
  notice?: NoticeSink;
  /** Telepath the leader; whether the queue took it. */
  ask(leader: string, name: 'invite' | 'comeback', state: CharacterState): boolean;
}

export class RejoinAsk {
  /** No room read since the dial: the first one decides whether the leader is asked. */
  private armed = true;
  /** When the leader was asked `@invite`, until they invite, leave the room unanswered, or `replyMs` passes with them here. */
  private invitedAt: number | null = null;

  constructor(
    private config: AutomationConfig,
    private readonly rejoin: Pick<PartyRejoin, 'owedLeader'>,
    private readonly events: RejoinAskEvents,
    private readonly now: () => number = Date.now
  ) {}

  configure(config: AutomationConfig): void {
    this.config = config;
  }

  reset(): void {
    this.armed = true;
    this.invitedAt = null;
  }

  onCharacter(state: CharacterState): void {
    this.followUp(state);
    // A remembered room has a name and no `Also here:` the server printed.
    if (!this.armed || state.room.name === null || state.room.resolvedBy === 'remembered') return;
    this.armed = false;
    const leader = this.rejoin.owedLeader;
    if (leader === null || withAParty(state)) return;
    if (!this.config.enabled) {
      this.events.notice?.(t('automation.party.askSwitchedOff', { leader }), REJOIN);
      return;
    }
    const here = standingHere(state).has(leader.toLowerCase());
    if (!this.events.ask(leader, here ? 'invite' : 'comeback', state)) return;
    if (here) this.invitedAt = this.now();
    const said = here
      ? t('automation.party.askInvite', { leader })
      : t('automation.party.askComeback', { leader });
    this.events.notice?.(said, REJOIN);
  }

  /** The `@invite` went unanswered for `replyMs`: one `@comeback` to a leader no longer in the room. */
  private followUp(state: CharacterState): void {
    if (this.invitedAt === null) return;
    const leader = this.rejoin.owedLeader;
    if (leader === null || withAParty(state)) {
      this.invitedAt = null;
      return;
    }
    if (this.now() - this.invitedAt < tuning().remotes.replyMs) return;
    this.invitedAt = null;
    if (standingHere(state).has(leader.toLowerCase())) return;
    if (!this.config.enabled) {
      this.events.notice?.(t('automation.party.askSwitchedOff', { leader }), REJOIN);
      return;
    }
    if (!this.events.ask(leader, 'comeback', state)) return;
    this.events.notice?.(t('automation.party.askComebackLater', { leader }), REJOIN);
  }
}

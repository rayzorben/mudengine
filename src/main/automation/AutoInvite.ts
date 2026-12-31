/**
 * Inviting a named player when they are in the room with this character: they
 * walked in, or this character walked in on them (todo 851, fatavatar
 * `7896db7`). The per-player `autoInvite` in `automation.remotes.players`,
 * and a member a hangup or a quit took out of the party (`PartyRejoin.owesInvite`).
 * A marked player is looked at on the state they first appear in; an owed
 * member on every state while they stand here out of the party. Never
 * somebody already in the party or invited, never while this character is
 * following, and the same name not again within
 * `tuning.remotes.inviteSeenAgainMs`. The `@join` behind is `InviteFollowUp`'s.
 * `mudengine-automation` › parts/remotes.md.
 */
import { t } from '../app/i18n';
import { tuning } from '../app/tuning';
import type { CharacterState } from '../../shared/character';
import type { AutomationConfig } from '../../shared/config';
import type { DecisionKind, NoticeSink } from '../../shared/decisionSettings';
import { grantFor } from '../../shared/remotes';
import type { CommandQueue } from './CommandQueue';
import { inviteIntent } from './PartyRegroup';
import { REJOIN, type PartyRejoin } from './PartyRejoin';

const INVITE: DecisionKind = 'party-autoinvite';

/** Why a player standing here is not invited. */
type Refusal = 'removed' | 'following' | 'waiting';

export interface AutoInviteEvents {
  notice?: NoticeSink;
  /** Whether they were taken out of the party for good (`RemovedMembers`). */
  removed?: (who: string) => boolean;
}

export class AutoInvite {
  /** The players in the room at the last state, lower-cased: a name not in it is an arrival. */
  private here = new Set<string>();
  /** When each name, lower-cased, was last sent `invite`. */
  private readonly invitedAt = new Map<string, number>();
  /** Why each name in the room, lower-cased, was last refused an invite, so it is said once. */
  private readonly refused = new Map<string, Refusal>();

  constructor(
    private config: AutomationConfig,
    private readonly queue: CommandQueue,
    private readonly rejoin: Pick<PartyRejoin, 'owesInvite' | 'listedAway'>,
    private readonly events: AutoInviteEvents = {}
  ) {}

  configure(config: AutomationConfig): void {
    this.config = config;
  }

  reset(): void {
    this.here = new Set();
    this.invitedAt.clear();
    this.refused.clear();
  }

  onCharacter(state: CharacterState): void {
    const players = state.room.occupants.filter((who) => who.kind === 'player');
    const before = this.here;
    this.here = new Set(players.map((who) => who.name.toLowerCase()));
    for (const key of this.refused.keys()) if (!this.here.has(key)) this.refused.delete(key);
    if (!this.config.enabled) return;
    for (const { name } of players) {
      const key = name.toLowerCase();
      const arrived = !before.has(key);
      const owed = this.rejoin.owesInvite(name);
      /*
       * An owed member is looked at again on every state. A teleport prints
       * no leave line, so the room can list them while the party state still
       * does; the party list that clears it changes nobody in the room
       * (Rayzor and Yang, MajorBBS, 2026-12-28 03:48: 19 min uninvited).
       */
      if (!arrived && !owed) continue;
      if (!owed && !grantFor(this.config.remotes, key).autoInvite) continue;
      // Joined, or the listing already prints them `[Invited]`; not one the realm left behind and still lists.
      const listed = state.party.members.some((member) => member.name.toLowerCase() === key);
      if (listed && !this.rejoin.listedAway(name)) {
        this.refused.delete(key);
        continue;
      }
      if (this.events.removed?.(name) === true) {
        this.refuse(key, 'removed', 'party-removal-refused', () =>
          t('automation.remotes.autoInviteRemoved', { who: name })
        );
        continue;
      }
      this.invite(name, key, state, owed ? REJOIN : INVITE);
    }
  }

  /**
   * Says why `key` is not invited, once per stay in the room and reason. An
   * owed member is looked at on every state, and each of those is the same
   * refusal until they leave, join or the reason changes.
   */
  private refuse(key: string, why: Refusal, decision: DecisionKind, text: () => string): void {
    if (this.refused.get(key) === why) return;
    this.refused.set(key, why);
    this.events.notice?.(text(), decision);
  }

  private invite(name: string, key: string, state: CharacterState, decision: DecisionKind): void {
    const leader = state.party.following;
    if (leader !== null) {
      this.refuse(key, 'following', decision, () =>
        t('automation.remotes.autoInviteFollowing', { who: name, leader })
      );
      return;
    }
    const now = Date.now();
    const last = this.invitedAt.get(key);
    const again = tuning().remotes.inviteSeenAgainMs;
    if (last !== undefined && now - last < again) {
      this.refuse(key, 'waiting', decision, () =>
        t('automation.remotes.autoInviteWaiting', {
          who: name,
          seconds: Math.ceil((again - (now - last)) / 1000)
        })
      );
      return;
    }
    const reason =
      decision === REJOIN
        ? t('automation.party.reasonReinvite', { member: name })
        : t('automation.remotes.reasonAutoInvite', { who: name });
    this.queue.enqueue({
      ...inviteIntent(name, reason, decision),
      // Counted when it goes: one the queue dropped spends no wait.
      onSent: () => {
        this.invitedAt.set(key, now);
      }
    });
  }
}

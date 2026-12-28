/**
 * Joining a party when its leader invites this character, without waiting for
 * the `@join` that follows (captures/112: the invitation, `Swampfox telepaths:
 * @join`, `join Swampfox`). `automation.remotes.autoJoin`, todo 07.
 *
 * Gated as `@join` is (`judgeRemote`), so it lets in nobody `@join` would
 * refuse; never while already in a party. A party of unanswered invitations is
 * disbanded first (`send`), and `asked` is `@join` itself. Every refusal is
 * said. The `@join` usually arrives in the same read, after this `join` went
 * and before its answer, so no second `join` goes. The leader a hangup took this
 * character away from (`PartyRejoin.owesJoin`) is joined with Auto-Join off,
 * refused only by a deny by name. Both go with the master switch off, as
 * `@join` does (`heardSwitchedOff`, Ray, 2026-12-09): a member with automation
 * off stays in the party. `mudengine-automation` › remotes.
 */
import { isPrompt, type Block } from '../../shared/blocks';
import {
  invitedMembers,
  joinedMember,
  joinedMembers,
  withAParty,
  type CharacterState
} from '../../shared/character';
import type { AutomationConfig } from '../../shared/config';
import type { DecisionKind, NoticeSink } from '../../shared/decisionSettings';
import { followingReply, judgeRemote, leadingReply } from '../../shared/remotes';
import { t } from '../app/i18n';
import type { CommandQueue, Intent } from './CommandQueue';
import { partyListingIntent } from './PartyListing';
import { REJOIN, type PartyRejoin } from './PartyRejoin';
import { evidenceAbout, unresolvedClauseOf } from './RemoteEvidence';

export interface AutoJoinEvents {
  notice?: NoticeSink;
}

/** `join <leader>`, one per leader however it was asked for: an invitation and a `@join` are one join. */
function joinIntent(leader: string, reason: string, decision: DecisionKind): Intent {
  return {
    command: `join ${leader}`,
    priority: 'user',
    coalesceKey: joinKey(leader),
    reason,
    decision
  };
}

const JOIN: DecisionKind = 'party-autojoin';

/** Whom this character invited, when nobody has joined and it follows nobody. */
function onlyInvited(state: CharacterState): string[] {
  return withAParty(state) ? [] : invitedMembers(state);
}

function joinKey(leader: string): string {
  return `remote:join:${leader.toLowerCase()}`;
}

export class AutoJoin {
  /** The leader a `join` went to, lower-cased, until the next prompt, which follows its answer. */
  private sentTo: string | null = null;
  /** A `join` still queued behind its disband, until it goes or somebody joins this character first. */
  private behindDisband: { leader: string; decision: DecisionKind | undefined } | null = null;

  constructor(
    private config: AutomationConfig,
    private readonly queue: CommandQueue,
    private readonly rejoin: Pick<PartyRejoin, 'owesJoin'>,
    private readonly events: AutoJoinEvents = {}
  ) {}

  configure(config: AutomationConfig): void {
    this.config = config;
  }

  /**
   * Whether a `join` to `leader` is already on its way: waiting in the queue,
   * or sent and not yet answered. The queue is asked rather than remembered,
   * so a `join` the queue dropped (a hold, a disconnect) is not waited on.
   */
  private joining(leader: string): boolean {
    const key = joinKey(leader);
    return this.sentTo === key || this.queue.queued((intent) => intent.coalesceKey === key);
  }

  reset(): void {
    this.sentTo = null;
    this.behindDisband = null;
  }

  /**
   * `@join` from `from`, allowed: the `join` sent, or what to answer them when
   * it cannot go. Following somebody else, `{following <leader>}` and nothing
   * more unless `from` is in the party too, as MegaMUD 2.1 does (its handler
   * at 0x4af6b7). Leading members who joined, the realm would refuse the
   * `join`, and a `@join` is no reason to break their party up. The listing is
   * asked for with either, in case the party held here is out of date.
   */
  asked(from: string, state: CharacterState, decision: DecisionKind): string | null {
    // The invitation's own `join` is queued or still unanswered.
    if (this.joining(from)) return null;
    const { following } = state.party;
    const led = following === null ? joinedMembers(state).length : 0;
    const elsewhere =
      following !== null &&
      following.toLowerCase() !== from.toLowerCase() &&
      joinedMember(state, from) === undefined;
    if (elsewhere || led > 0) {
      this.events.notice?.(
        elsewhere
          ? t('automation.remotes.joinFollowing', { from, leader: following })
          : t('automation.remotes.joinLeading', { from }),
        decision
      );
      // At `user`: `@join` is heard with the master switch off, and so is what it asks.
      this.queue.enqueue({ ...partyListingIntent(this.config, decision), priority: 'user' });
      return elsewhere ? followingReply(following) : leadingReply(led);
    }
    this.send(
      joinIntent(from, t('automation.remotes.reasonJoin', { from }), decision),
      from,
      state
    );
    return null;
  }

  /**
   * `join`, behind a `disband party` when this character's party is nothing
   * but invitations nobody has answered: the realm refuses the `join` with
   * `You must disband your own party first!` (Bob, Paradigm, 2026-12-28: ten
   * times in 47 s, until the player typed it). Neither goes once somebody has
   * joined while they waited (`joinedMeanwhile`).
   */
  private send(join: Intent, leader: string, state: CharacterState): void {
    const invited = onlyInvited(state);
    if (invited.length === 0) {
      this.queue.enqueue(join);
      return;
    }
    this.behindDisband = { leader, decision: join.decision };
    // One disband serves whoever asked while it waited, and the first `join` behind it.
    const stillWanted = (): boolean => this.behindDisband !== null;
    this.queue.enqueue({
      command: 'disband party',
      priority: 'user',
      coalesceKey: 'remote:join:disband-own',
      reason: t('automation.remotes.reasonJoinDisband', { from: leader }),
      ...(join.decision === undefined ? {} : { decision: join.decision }),
      stillWanted,
      onSent: () =>
        this.events.notice?.(
          t('automation.remotes.joinDisbands', { from: leader, members: invited.join(', ') }),
          join.decision
        )
    });
    this.queue.enqueue({
      ...join,
      stillWanted,
      onSent: () => {
        this.behindDisband = null;
        join.onSent?.();
      }
    });
  }

  /** Somebody joined this character while its disband waited in the queue: the party is kept, said. */
  private joinedMeanwhile(state: CharacterState): void {
    const waiting = this.behindDisband;
    if (waiting === null || joinedMembers(state).length === 0) return;
    if (this.joining(waiting.leader))
      this.events.notice?.(
        t('automation.remotes.joinLeading', { from: waiting.leader }),
        waiting.decision
      );
    this.behindDisband = null;
  }

  onBlock(block: Block, state: CharacterState): void {
    this.joinedMeanwhile(state);
    if (isPrompt(block.type)) this.sentTo = null;
    if (block.type !== 'party-invited') return;
    const { remotes } = this.config;
    // `leader` is somebody inviting this character; `player` is this character inviting somebody.
    const leader = block.groups['leader'];
    if (leader === undefined || this.joining(leader)) return;
    const rejoining = this.rejoin.owesJoin(leader);
    if (!rejoining && (!remotes.enabled || !remotes.autoJoin)) return;
    const decision = rejoining ? REJOIN : JOIN;

    if (withAParty(state)) {
      this.events.notice?.(t('automation.remotes.autoJoinInParty', { from: leader }), decision);
      return;
    }
    const verdict = judgeRemote(leader, 'join', remotes, evidenceAbout(leader, state));
    // Rejoining is this character's own party: only a deny by name refuses it.
    if (!verdict.allowed && (!rejoining || verdict.because === 'denied')) {
      this.events.notice?.(
        verdict.because === 'denied'
          ? t('automation.remotes.autoJoinDenied', { from: leader })
          : t('automation.remotes.autoJoinNotGranted', {
              from: leader,
              unresolvedClause: unresolvedClauseOf(verdict)
            }),
        decision
      );
      return;
    }
    const key = joinKey(leader);
    const reason = rejoining
      ? t('automation.party.reasonRejoin', { leader })
      : t('automation.remotes.reasonAutoJoin', { from: leader });
    const onSent = (): void => {
      this.sentTo = key;
    };
    this.send({ ...joinIntent(leader, reason, decision), onSent }, leader, state);
  }
}

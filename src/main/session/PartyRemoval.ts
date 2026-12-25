/**
 * The Party card's remove button and its undo (Ray, 2026-12-25): one press
 * takes a member out of the party this character leads and forgets them, as
 * their own `@forget` does. `uninvite` goes out for a member or an invitation;
 * for one a hangup took out there is nobody to uninvite, so they are only
 * forgotten. Either way nothing waits for them, walks back for them or invites
 * them back. It can be taken back for `tuning.remotes.undoRemovalMs`. See
 * `mudengine-automation` › parts/remotes.md.
 */
import { t } from '../app/i18n';
import { tuning } from '../app/tuning';
import type { ComeBack } from './ComeBack';
import type { AimedHold } from './AimedHold';
import type { PartyHoldReport } from './PartyHoldReport';
import type { PartyWait } from './PartyWait';
import { taken, type CommandQueue, type Intent } from '../automation/CommandQueue';
import { inviteIntent, uninviteIntent } from '../automation/PartyRegroup';
import type { Remotes } from '../automation/Remotes';
import type { CharacterState } from '../../shared/character';
import type { DecisionKind, NoticeSink } from '../../shared/decisionSettings';
import type { PartyRemoved } from '../../shared/partyHold';

const REMOVAL: DecisionKind = 'party-removal';

export interface PartyRemovalParts {
  readonly state: () => CharacterState;
  readonly queue: Pick<CommandQueue, 'offer' | 'cancel'>;
  readonly remotes: Pick<Remotes, 'away' | 'outForGood' | 'takeBack'>;
  readonly wait: Pick<PartyWait, 'forgo' | 'pace'>;
  readonly comeBack: Pick<ComeBack, 'forgo'>;
  readonly aimedHold: Pick<AimedHold, 'said'>;
  readonly report: Pick<PartyHoldReport, 'removed'>;
  readonly notice: NoticeSink;
}

export class PartyRemoval {
  /** Who can still be taken back, by lower-cased name, each with the timer that ends that. */
  private readonly removed = new Map<string, { row: PartyRemoved; timer: NodeJS.Timeout }>();

  constructor(private readonly parts: PartyRemovalParts) {}

  /** Takes `who` out of the party and forgets them; why not, where it cannot. */
  remove(who: string): string | null {
    const state = this.parts.state();
    const leader = state.party.following;
    if (leader !== null) return this.refused(t('session.partyRemoval.notLeading', { who, leader }));
    const key = who.toLowerCase();
    const index = state.party.members.findIndex(({ name }) => name.toLowerCase() === key);
    const member = state.party.members[index];
    const name = member?.name ?? this.parts.remotes.away.find((gone) => gone.toLowerCase() === key);
    if (name === undefined || state.name?.toLowerCase() === key)
      return this.refused(t('session.partyRemoval.notInParty', { who }));
    if (member !== undefined) {
      // An undo's invite still waiting would go out behind this.
      this.unsend(inviteIntent(name, '', REMOVAL));
      const reason = t('session.partyRemoval.reasonRemove');
      if (!taken(this.parts.queue.offer(uninviteIntent(name, reason, REMOVAL))))
        return this.refused(t('session.partyRemoval.notSent', { who: name }));
    }
    const said =
      member === undefined
        ? t('session.partyRemoval.forgotten', { who: name })
        : t('session.partyRemoval.removed', { who: name });
    this.parts.notice(said, REMOVAL);
    this.keep(
      member === undefined
        ? {
            who: name,
            how: 'forgotten',
            rank: null,
            invited: false,
            index: state.party.members.length
          }
        : { who: name, how: 'uninvited', rank: member.rank, invited: member.invited, index }
    );
    this.parts.remotes.outForGood(name);
    this.parts.aimedHold.said(name);
    // The walk back first: the wait's end is what walks on, and it cannot while one is under way.
    this.parts.wait.forgo(name, this.parts.comeBack.forgo(name));
    return null;
  }

  /** Takes the last removal of `who` back: invited and waited for, or owed an invite as before. */
  undo(who: string): string | null {
    const state = this.parts.state();
    const key = who.toLowerCase();
    const row = this.removed.get(key)?.row;
    if (row === undefined || state.party.following !== null)
      return this.refused(t('session.partyRemoval.nothingToUndo', { who }));
    // An `uninvite` that never went leaves them in the party, with nobody to invite.
    const left = row.how === 'uninvited' && this.unsend(uninviteIntent(row.who, '', REMOVAL)) === 0;
    if (left) {
      const reason = t('session.partyRemoval.reasonUndo');
      if (!taken(this.parts.queue.offer(inviteIntent(row.who, reason, REMOVAL))))
        return this.refused(t('session.partyRemoval.notSent', { who: row.who }));
    }
    this.drop(key);
    this.parts.remotes.takeBack(row.who, row.how === 'forgotten');
    const { who: name } = row;
    const undone =
      row.how === 'forgotten'
        ? t('session.partyRemoval.waitingAgain', { who: name })
        : left
          ? t('session.partyRemoval.invitedBack', { who: name })
          : t('session.partyRemoval.kept', { who: name });
    this.parts.notice(undone, REMOVAL);
    if (left) this.parts.wait.pace(row.who, false, 'invited');
    return null;
  }

  /** Takes an intent of the same kind back off the queue; how many were still waiting. */
  private unsend({ coalesceKey }: Pick<Intent, 'coalesceKey'>): number {
    return this.parts.queue.cancel((intent) => intent.coalesceKey === coalesceKey);
  }

  /** The window says it; this is its record. */
  private refused(why: string): string {
    this.parts.notice(why, 'party-removal-refused');
    return why;
  }

  /** The connection ended: its party is not the next one's. */
  forget(): void {
    for (const { timer } of this.removed.values()) clearTimeout(timer);
    this.removed.clear();
    this.report();
  }

  private keep(row: PartyRemoved): void {
    const key = row.who.toLowerCase();
    clearTimeout(this.removed.get(key)?.timer);
    const timer = setTimeout(() => this.drop(key), tuning().remotes.undoRemovalMs);
    timer.unref?.();
    this.removed.set(key, { row, timer });
    this.report();
  }

  private drop(key: string): void {
    clearTimeout(this.removed.get(key)?.timer);
    this.removed.delete(key);
    this.report();
  }

  private report(): void {
    this.parts.report.removed([...this.removed.values()].map(({ row }) => row));
  }
}

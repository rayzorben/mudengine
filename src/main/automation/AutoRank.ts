/**
 * Standing in the rank `automation.party.rank` names, once after joining a
 * party (todo 863; fatavatar `42015d0`). The party list prints each member's
 * rank, so this character's own row says where it stands; `frontrank`,
 * `midrank` or `backrank` goes out when that row says another rank, and `none`
 * sends nothing. A row with no rank yet is unknown and sends nothing, and one
 * join gets one command, spent when the queue takes it. The answer is the
 * `You have moved to the … ranks of your group.` line, which moves the row.
 * A `backrank` the realm answers without that line is followed by `midrank`
 * (the user, 2026-12-11). `mudengine-automation` › parts/remotes.md.
 */
import { t } from '../app/i18n';
import { isPrompt, type Block } from '../../shared/blocks';
import { memberNamed, type CharacterState } from '../../shared/character';
import { echoes } from '../../shared/commands';
import type { AutomationConfig } from '../../shared/config';
import type { PartyRank, PartyRankChoice } from '../../shared/partyRank';
import type { DecisionKind, NoticeSink } from '../../shared/decisionSettings';
import { taken, type CommandQueue, type Intent } from './CommandQueue';
import { whyNotQueued } from './queueRefusals';

const RANK: DecisionKind = 'party-rank';

/** The rank whose refusal has a rank behind it, and the rank stood in instead. */
const FULL: PartyRank = 'back';
const INSTEAD: PartyRank = 'mid';

/**
 * How far the realm has got with a `backrank`: sent, its echo seen, then that
 * echo passed by a prompt. A prompt or an echo after that comes after its
 * answer, as `OwedAttacks` reads an attack's.
 */
type Heard = 'sent' | 'echoed' | 'passed';

export interface AutoRankEvents {
  notice?: NoticeSink;
}

/** The command that moves this character to `rank`: the server's own `frontrank`, `midrank`, `backrank`. */
export function rankCommand(rank: PartyRank): string {
  return `${rank}rank`;
}

export class AutoRank {
  /** A command for this party went out, or the party is already where it should be. */
  private settled = false;
  /** The refusal said for this party, so a queue that stays closed is said once. */
  private told: string | null = null;
  /** A `backrank` on the wire with no answer read yet. */
  private asked: Heard | null = null;
  /** The back rank did not take this character in this party, so the mid rank is the one wanted. */
  private fallen = false;

  constructor(
    private config: AutomationConfig,
    private readonly queue: Pick<CommandQueue, 'offer'>,
    private readonly events: AutoRankEvents = {}
  ) {}

  /** A rank chosen while in a party is stood in now, as a join's is. */
  configure(config: AutomationConfig): void {
    const changed = config.party.rank !== this.config.party.rank;
    this.config = config;
    if (changed) this.reset();
  }

  reset(): void {
    this.settled = false;
    this.told = null;
    this.asked = null;
    this.fallen = false;
  }

  /**
   * One block, with the command the realm was answering before it. The realm's
   * words for a rank that takes nobody are not captured, so the refusal is read
   * as the answer ending without the move: the echo of `backrank`, a prompt,
   * and then another prompt or echo, with no `You have moved` between.
   */
  onBlock(block: Pick<Block, 'type' | 'groups'>, answering: string | null): void {
    if (this.asked === null) return;
    // This character's own move names nobody; a member's names the member.
    if (block.type === 'party-rank-changed' && block.groups['player'] === undefined) {
      this.asked = null;
      return;
    }
    if (this.asked === 'sent') {
      if (!echoes(answering, rankCommand(FULL))) return;
      this.asked = 'echoed';
    }
    if (!isPrompt(block.type) && block.type !== 'command-echo') return;
    if (this.asked === 'echoed') {
      this.asked = 'passed';
      return;
    }
    this.asked = null;
    this.fallen = true;
    this.settled = false;
    this.events.notice?.(
      t('automation.party.rankNotTaken', {
        command: rankCommand(FULL),
        instead: rankCommand(INSTEAD)
      }),
      RANK
    );
  }

  onCharacter(state: CharacterState): void {
    const row = memberNamed(state, state.name);
    // No row, or an invitation still out: no party joined, so the next join starts afresh.
    if (row === undefined || row.invited) {
      this.reset();
      return;
    }
    const wanted = this.wanted();
    // Unknown is not different: the party list has not said where this character stands.
    if (this.settled || wanted === 'none' || row.rank === null) return;
    if (row.rank === wanted) {
      this.settled = true;
      return;
    }
    const intent: Intent = {
      command: rankCommand(wanted),
      priority: 'movement',
      coalesceKey: 'party:rank',
      reason: this.fallen
        ? t('automation.party.reasonRankInstead', { wanted })
        : t('automation.party.reasonRank', { listed: row.rank, wanted }),
      decision: RANK,
      // Only the back rank has a rank to stand in instead, so only its answer is read.
      ...(wanted === FULL ? { onSent: () => this.sent() } : {})
    };
    const offered = this.queue.offer(intent);
    if (taken(offered)) {
      this.settled = true;
      return;
    }
    // Not spent: a master switch turned on later still moves the rank.
    const why = whyNotQueued(offered);
    if (this.told === why) return;
    this.told = why;
    this.events.notice?.(t('automation.party.rankRefused', { wanted, why }), RANK);
  }

  /** A `backrank` went out: its answer is read from here (`onBlock`). */
  private sent(): void {
    this.asked = 'sent';
  }

  /** The rank to stand in: the one set, or the mid rank once the back rank took nobody. */
  private wanted(): PartyRankChoice {
    const set = this.config.party.rank;
    return this.fallen && set === FULL ? INSTEAD : set;
  }
}

/**
 * A boss's drops, collected. On a realm with lootboxes a boss kill puts each
 * player's share in a `lootbox for <Name>` in the room, and `collect lootbox
 * for <name>` empties one into the pack as `recover` empties a corpse (the
 * realm's handoff to client developers, section 4; the box and the collect on
 * the wire in OCI `logs/2026-12-28_03-25-28_yang3`, 05:23:45).
 *
 * This character's own box is collected as it appears, and so is one on the
 * floor of a room come back to: a box made after the character left, or by a
 * boss it fought from next door, is never announced to it. One `collect` at a
 * time, by the box's full name, and none with a move unanswered: with no box
 * of that name in the room the server takes the name for a password and tries
 * it on somebody else's box, and five wrong ones lock `collect` for 15 minutes.
 */
import type { CommandQueue } from './CommandQueue';
import type { SessionModule } from './Module';
import { t } from '../app/i18n';
import { tuning } from '../app/tuning';
import type { Block } from '../../shared/blocks';
import type { CharacterState } from '../../shared/character';
import type { AutomationConfig } from '../../shared/config';
import type { DecisionKind, NoticeSink } from '../../shared/decisionSettings';
import { collectCommand, isLootbox, ownLootboxes } from '../../shared/lootbox';
import { isOwnName } from '../../shared/players';

const COLLECT: DecisionKind = 'collect-lootbox';

export interface LootboxEvents {
  notice?: NoticeSink;
  /** Whether a move is unanswered (`CharacterTracker.pendingMoves`); absent reads as none. */
  moveInFlight?(): boolean;
}

export class Lootboxes implements SessionModule {
  private enabled: boolean;
  /** When and at which arrival a `collect` went out whose answer has not come. */
  private waiting: { at: number; arrival: number } | null = null;
  /** The arrival (`Room.arrival`) a box was left at, refused or part full: not asked again there. */
  private leftAt: number | null = null;

  constructor(
    automation: AutomationConfig,
    private readonly queue: CommandQueue,
    private readonly character: () => CharacterState,
    /** Whether this realm has lootboxes: its menu's word, or the realm's own setting. */
    private readonly here: () => boolean,
    private readonly events: LootboxEvents = {}
  ) {
    this.enabled = automation.enabled;
  }

  configure(automation: AutomationConfig): void {
    // Switched on beside a box that was only said: it is collected now.
    if (automation.enabled && !this.enabled) this.leftAt = null;
    this.enabled = automation.enabled;
  }

  reset(): void {
    this.waiting = null;
    this.leftAt = null;
  }

  onBlock(block: Block): void {
    const mine = (): boolean => isOwnName(this.character().name, block.groups['player'] ?? '');
    switch (block.type) {
      case 'lootbox-appears':
        // A box new here is worth asking for whatever an earlier one answered.
        if (!mine()) return;
        this.leftAt = null;
        this.collect(this.character());
        return;
      case 'status-line': {
        const state = this.character();
        if (ownLootboxes(state.room.items, state.name) > 0) this.collect(state);
        return;
      }
      case 'user-collects-lootbox':
        if (!mine()) return;
        this.waiting = null;
        if (block.groups['left'] === undefined) return;
        this.leave();
        this.events.notice?.(t('automation.lootbox.remains'), COLLECT);
        return;
      case 'lootbox-refused':
        // `An unseen force prevents ...` comes ahead of the collect's own ending
        // line, and `recover` prints it too: only a box asked for is left.
        if (this.waiting !== null) this.leave();
        return;
      case 'target-missing':
        if (isLootbox(block.groups['target'] ?? '')) this.leave();
        return;
      default:
        return;
    }
  }

  /** Nothing more is asked for in this room until the character comes to it again. */
  private leave(): void {
    this.waiting = null;
    this.leftAt = this.character().room.arrival;
  }

  /**
   * Whether an answer is still to come. One never does for a `collect` the
   * server threw away, so it is written off in another room, or after as long
   * as an unanswered move is, and said.
   */
  private answerOwed(arrival: number): boolean {
    if (this.waiting === null) return false;
    const late = Date.now() - this.waiting.at >= tuning().parse.staleMoveMs;
    if (this.waiting.arrival === arrival && !late) return true;
    this.waiting = null;
    if (late) this.events.notice?.(t('automation.lootbox.unanswered'), COLLECT);
    return false;
  }

  private collect({ name, mortallyWounded, room: { arrival } }: CharacterState): void {
    if (name === null || this.leftAt === arrival) return;
    // On the ground the server refuses it, one already sent included; asked again once up.
    if (mortallyWounded) {
      this.waiting = null;
      return;
    }
    if (!this.enabled || !this.here()) {
      this.leftAt = arrival;
      this.events.notice?.(
        this.enabled ? t('automation.lootbox.realmOff') : t('automation.lootbox.switchedOff'),
        COLLECT
      );
      return;
    }
    if (this.answerOwed(arrival)) return;
    this.queue.enqueue({
      command: collectCommand(name),
      // Above walking, so it lands in the room the box is in.
      priority: 'look',
      coalesceKey: 'lootbox',
      reason: t('automation.lootbox.reason'),
      decision: COLLECT,
      stillWanted: () =>
        this.character().room.arrival === arrival && this.events.moveInFlight?.() !== true,
      onSent: () => {
        this.waiting = { at: Date.now(), arrival };
      }
    });
  }
}

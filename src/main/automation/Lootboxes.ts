/**
 * A boss's drops, collected. On a realm with lootboxes a boss kill puts each
 * player's share in a `lootbox for <Name>` in the room, and `collect lootbox
 * for <name>` empties one into the pack as `recover` empties a corpse (the
 * realm's handoff to client developers, 2026-12-06, section 4; no capture
 * until the test realm opens, 2026-12-20).
 *
 * One `collect` goes out for each `A lootbox for <me> materializes on the
 * ground!`, by the box's full name. A box that keeps part of its load (`The
 * lootbox for <Name> remains.`) is said and left: the pack is full, and the
 * same command would earn the same line. A box met in a room later, from a
 * kill made elsewhere, is listed on the Room card and collected by hand.
 */
import type { CommandQueue } from './CommandQueue';
import type { SessionModule } from './Module';
import { t } from '../app/i18n';
import type { Block } from '../../shared/blocks';
import type { CharacterState } from '../../shared/character';
import type { AutomationConfig } from '../../shared/config';
import type { DecisionKind, NoticeSink } from '../../shared/decisionSettings';
import { collectCommand } from '../../shared/lootbox';
import { isOwnName } from '../../shared/players';

const COLLECT: DecisionKind = 'collect-lootbox';

export interface LootboxEvents {
  notice?: NoticeSink;
}

export class Lootboxes implements SessionModule {
  private enabled: boolean;
  /** Boxes asked for and not yet answered, so two boxes in one kill are two commands. */
  private asked = 0;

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
    this.enabled = automation.enabled;
  }

  reset(): void {
    this.asked = 0;
  }

  onBlock(block: Block): void {
    const mine = (): boolean => isOwnName(this.character().name, block.groups['player'] ?? '');
    switch (block.type) {
      case 'lootbox-appears':
        if (mine()) this.collect(block.groups['player'] ?? '');
        return;
      case 'user-collects-lootbox':
        this.asked = Math.max(0, this.asked - 1);
        if (block.groups['left'] !== undefined && mine()) {
          this.events.notice?.(t('automation.lootbox.remains'), COLLECT);
        }
        return;
      case 'lootbox-refused':
        this.asked = Math.max(0, this.asked - 1);
        return;
      default:
        return;
    }
  }

  /** `owner` is this character's name as the server printed it on the box. */
  private collect(owner: string): void {
    if (!this.enabled || !this.here()) {
      this.events.notice?.(
        this.enabled ? t('automation.lootbox.realmOff') : t('automation.lootbox.switchedOff'),
        COLLECT
      );
      return;
    }
    this.asked += 1;
    this.queue.enqueue({
      command: collectCommand(owner),
      priority: 'probe',
      coalesceKey: `lootbox:${this.asked}`,
      reason: t('automation.lootbox.reason'),
      decision: COLLECT
    });
  }
}

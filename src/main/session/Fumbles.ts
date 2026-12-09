/**
 * A command the server threw away before reading it (`command-fumbled`,
 * `command-ignored`) goes back on the queue, and a stun holds it until
 * `You are no longer stunned.` (2026-12-09): a stun throws away every
 * command, so a resend each second only printed `You are stunned!` again.
 * `mudengine-automation` › *One writer, paced by the prompt*.
 */
import { t } from '../app/i18n';
import type { Block } from '../../shared/blocks';
import { wornOffSpells } from '../../shared/spell-messages';
import type { CommandQueue } from '../automation/CommandQueue';

export interface FumblesPort {
  /** Whether a spell printing this fumble row stuns (`stuns`). */
  stunRow(row: number): boolean;
  /** Whether the realm's spell by this name stuns. */
  stunSpell(name: string): boolean;
  /** No room is coming for a command thrown away (`CharacterTracker.noteFumbled`). */
  noteFumbled(command: string | null): void;
  notice(message: string): void;
}

export class Fumbles {
  constructor(
    private readonly queue: Pick<CommandQueue, 'resendLast' | 'stunEnded'>,
    private readonly port: FumblesPort
  ) {}

  /**
   * Every block. `answering` is the command the status line echoed, the one
   * the fumble is about, since the sentence names nothing.
   */
  onBlock(block: Block, answering: string | null): void {
    if (block.type === 'user-buff-expired') {
      if (!wornOffSpells(block.groups).some((name) => this.port.stunSpell(name))) return;
      for (const command of this.queue.stunEnded()) {
        this.port.notice(t('automation.queue.stunEnded', { command }));
      }
      return;
    }
    if (block.type !== 'command-fumbled' && block.type !== 'command-ignored') return;
    /*
     * The server threw the command away before it looked at it: todo 02;
     * `command-ignored` is `GMUDInGameState.Process` at twenty queued (todo
     * 65). No room is coming for it, so the expectation it queued goes, as a
     * refused `go manhole`'s does, and the decision that produced it is still
     * the right one, so it goes back at the head. The resend is refused unless
     * the queue itself sent the command, a talk-box line's included.
     */
    this.port.noteFumbled(answering);
    /*
     * A row stuns when any spell printing it does. Paradigm's row 56 is also
     * `blasts`, a 50% confusion, which ends on the same `You are no longer
     * stunned.`, so under it the command waits for that line too.
     */
    const row = Number(block.groups['message']);
    const stunned =
      block.type === 'command-fumbled' && Number.isInteger(row) && this.port.stunRow(row);
    if (!this.queue.resendLast(answering, stunned)) return;
    const command = answering ?? '';
    this.port.notice(
      stunned
        ? t('automation.queue.fumbledStunned', { command })
        : t('automation.queue.fumbledResend', { command })
    );
  }
}

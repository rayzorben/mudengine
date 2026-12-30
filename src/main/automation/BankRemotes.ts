/**
 * `@deposit-all` and `@withdraw-all`: every coin carried put into the bank the
 * character stands in, or its whole balance drawn out. The deposit is the
 * console's Deposit All (`AutoDeposit`, `i` first), so the one bank chosen in
 * settings holds here too; the withdrawal is `Withdrawal` (`bank` first).
 * No capture shows MegaMUD's reply to either: `{ok}` is `@do`'s, sent once a
 * deposit is taken up or a withdrawal is paid, else `{no: why}`. See
 * `mudengine-automation` › `parts/remotes.md`.
 */
import { t } from '../app/i18n';
import { tuning } from '../app/tuning';
import type { Block } from '../../shared/blocks';
import type { CharacterState } from '../../shared/character';
import type { DecisionKind, NoticeSink } from '../../shared/decisionSettings';
import { noReply, OK_REPLY, type RemoteName } from '../../shared/remotes';
import { coinWords } from '../../shared/world';
import type { AutoDeposit } from './AutoDeposit';
import type { CommandQueue } from './CommandQueue';
import { Withdrawal, type Vault, type WithdrawalEnd } from './Withdrawal';

const BANK: DecisionKind = 'remote-bank';

export type BankRemote = Extract<RemoteName, 'deposit-all' | 'withdraw-all'>;

/** What the session answers and does for them. */
export interface BankRemoteEvents {
  notice?: NoticeSink;
  /** The bank in the room the character stands in, by the realm's shop rows; null anywhere else. */
  vaultHere?(state: CharacterState): Vault | null;
  deposit?: Pick<AutoDeposit, 'request'>;
}

/** Answers the sender on the channel they asked on. */
type Reply = (body: string) => void;

export class BankRemotes {
  private readonly withdrawal: Withdrawal;
  /** The `@withdraw-all` being carried out. */
  private drawing: { from: string; vault: Vault; reply: Reply } | null = null;

  constructor(
    private readonly queue: Pick<CommandQueue, 'enqueue' | 'cancel'>,
    private readonly events: BankRemoteEvents
  ) {
    this.withdrawal = new Withdrawal(queue, { ended: (end) => this.drew(end) });
  }

  /** `from` was granted `name`: do it at the bank here, or answer why not. */
  start(name: BankRemote, from: string, state: CharacterState, reply: Reply): void {
    const vault = this.events.vaultHere?.(state) ?? null;
    if (vault === null) {
      this.events.notice?.(t('automation.remotes.bankNotHere', { from, raw: name }), BANK);
      reply(noReply(t('automation.remotes.noNotAtBank')));
      return;
    }
    switch (name) {
      case 'deposit-all': {
        const taken = this.events.deposit?.request(0, 'probe', state, false, BANK) ?? false;
        // Refused, `AutoDeposit` has said why here.
        if (taken) this.events.notice?.(t('automation.remotes.ranDepositAll', { from }), BANK);
        reply(taken ? OK_REPLY : noReply(t('automation.remotes.noDeposit')));
        return;
      }
      case 'withdraw-all':
        this.withdraw(from, vault, reply);
        return;
      default: {
        const never: never = name;
        return never;
      }
    }
  }

  onBlock(block: Block): void {
    this.withdrawal.onBlock(block);
  }

  /** Out of the bank the draw ends: a `withdraw` typed anywhere else is said out loud. */
  onCharacter(state: CharacterState): void {
    const drawing = this.drawing;
    if (drawing === null) return;
    if (this.events.vaultHere?.(state)?.shop !== drawing.vault.shop) {
      this.withdrawal.cancel();
      this.refuse(
        t('automation.remotes.withdrawLeft', { from: drawing.from, bank: drawing.vault.name }),
        t('automation.remotes.noNotAtBank')
      );
      return;
    }
    this.withdrawal.onCharacter(state);
  }

  /** Puts the draw down without an answer. */
  reset(): void {
    this.withdrawal.cancel();
    this.drawing = null;
  }

  private withdraw(from: string, vault: Vault, reply: Reply): void {
    if (this.drawing !== null) {
      this.events.notice?.(t('automation.remotes.withdrawBusy', { from }), BANK);
      reply(noReply(t('automation.remotes.noWithdrawBusy')));
      return;
    }
    this.drawing = { from, vault, reply };
    this.events.notice?.(t('automation.remotes.ranWithdrawAll', { from, bank: vault.name }), BANK);
    const reason = t('automation.remotes.reasonWithdrawAll', { from });
    this.withdrawal.start({
      vault,
      need: 1,
      wanted: Number.MAX_SAFE_INTEGER,
      key: 'remote-withdraw',
      reasons: { balance: reason, withdraw: () => reason },
      answerMs: tuning().banking.fareVaultMs,
      expiresMs: tuning().banking.expiresMs,
      decision: BANK
    });
  }

  private drew(end: WithdrawalEnd): void {
    const drawing = this.drawing;
    if (drawing === null) return;
    const { from, vault, reply } = drawing;
    switch (end.kind) {
      case 'paid':
        this.drawing = null;
        this.events.notice?.(
          t('automation.remotes.withdrew', {
            from,
            bank: vault.name,
            amount: coinWords(end.amount)
          }),
          BANK
        );
        // The listing restates the weight carried, which the coins have just changed.
        this.queue.enqueue({
          command: 'i',
          priority: 'probe',
          coalesceKey: 'remote-withdraw:count',
          expiresAt: Date.now() + tuning().banking.expiresMs,
          reason: t('automation.remotes.reasonWithdrawAll', { from }),
          decision: BANK
        });
        reply(OK_REPLY);
        return;
      case 'short':
        this.refuse(
          t('automation.remotes.withdrawEmpty', { from, bank: vault.name }),
          t('automation.remotes.noBalance')
        );
        return;
      case 'silent':
        this.refuse(
          t('automation.remotes.withdrawSilent', { from, bank: vault.name }),
          t('automation.remotes.noBankAnswer')
        );
        return;
      default: {
        const never: never = end;
        return never;
      }
    }
  }

  /** Ends the draw: said here in full, and to the sender in a few words. */
  private refuse(notice: string, why: string): void {
    const drawing = this.drawing;
    this.drawing = null;
    this.events.notice?.(notice, BANK);
    drawing?.reply(noReply(why));
  }
}

/**
 * `@deposit-all` and `@withdraw-all` through `Remotes`, from the ask to the answer.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import type { Block } from '../../../shared/blocks';
import { DEFAULT_CONFIG } from '../../../shared/config';
import type { CharacterState } from '../../../shared/character';
import { AutoDeposit } from '../AutoDeposit';
import { Remotes } from '../Remotes';
import type { Vault } from '../Withdrawal';
import { config, drain, queue, said, sent, useRemotesHarness, who } from './Remotes.harness';

useRemotesHarness();

const GODFREY: Vault = { shop: 8, name: 'Bank of Godfrey' };

let here: Vault | null;
let remotes: Remotes;
let deposit: AutoDeposit;

beforeEach(() => {
  here = GODFREY;
  deposit = new AutoDeposit(
    DEFAULT_CONFIG.automation.banking,
    true,
    queue,
    () => here?.shop ?? null
  );
  remotes = new Remotes(config, queue, { vaultHere: () => here, deposit });
});

/** The state once `bank` has answered with `copper` on deposit. */
const holding = (copper: number): CharacterState =>
  who({ banks: [{ ...GODFREY, copper, at: Date.now() }] });

const ask = (name: string): void => {
  remotes.onBlock(said('conversation-telepath', 'Rand', name), who());
  // Shorter than the wait for the bank's answer.
  drain();
};

const paid = (amount: number): Block =>
  ({ type: 'user-withdraws', groups: { amount: String(amount) } }) as unknown as Block;

describe('@withdraw-all', () => {
  it('draws the balance the bank states, and answers {ok} once it is paid', () => {
    ask('@withdraw-all');
    expect(sent).toEqual(['bank']);
    remotes.onCharacter(holding(7984));
    drain();
    expect(sent).toEqual(['bank', 'withdraw 7984']);
    remotes.onBlock(paid(7984), who());
    drain();
    expect(sent.slice(2).sort()).toEqual(['/Rand {ok}', 'i']);
  });

  it('withdraws nothing from an empty bank, and says so to the sender', () => {
    ask('@withdraw-all');
    remotes.onCharacter(holding(0));
    drain();
    expect(sent).toEqual(['bank', '/Rand {no: nothing in this bank}']);
  });

  /* `withdraw` typed outside a bank is said out loud to the room. */
  it('sends no withdraw once the character has left the bank', () => {
    ask('@withdraw-all');
    here = null;
    remotes.onCharacter(holding(7984));
    drain();
    expect(sent).toEqual(['bank', '/Rand {no: not at a bank}']);
  });

  it('answers when the bank does not', () => {
    ask('@withdraw-all');
    drain();
    drain();
    expect(sent).toEqual(['bank', '/Rand {no: the bank did not answer}']);
  });
});

describe('@deposit-all', () => {
  it('deposits every coin the listing states', () => {
    ask('@deposit-all');
    expect([...sent].sort()).toEqual(['/Rand {ok}', 'i']);
    const base = who();
    deposit.onListing({ ...base, inventory: { ...base.inventory, wealth: 190_400 } });
    drain();
    expect(sent.slice(2)).toEqual(['deposit 190400', 'bank']);
  });

  it('sends nothing to the realm away from a bank', () => {
    here = null;
    ask('@deposit-all');
    expect(sent).toEqual(['/Rand {no: not at a bank}']);
  });
});

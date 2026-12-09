import { beforeEach, describe, expect, it } from 'vitest';

import { Fumbles } from '../Fumbles';
import { t } from '../../app/i18n';
import type { Block, BlockType } from '../../../shared/blocks';

const block = (type: BlockType, groups: Record<string, string>): Block => ({
  seq: 1,
  at: 0,
  type,
  domain: 'status',
  groups,
  text: '',
  terminator: 'newline',
  confidence: 1
});

/* Paradigm: row 56 `You are stunned!` is `stunned`'s fumble and its landing. */
const STUNNED = block('command-fumbled', { message: '56', role: '1' });
const FUMBLE = block('command-fumbled', {});
const WORN_OFF = block('user-buff-expired', { spells: 'stunned|blasts' });

/* Festus, 2026-12-09: `aa small fachan brute` resent four times into one stun. */
describe('a command the server threw away', () => {
  let resends: Array<[string | null, boolean]>;
  let released: string[];
  let notices: string[];
  let refused: Array<string | null>;
  let fumbles: Fumbles;
  beforeEach(() => {
    resends = [];
    released = [];
    notices = [];
    refused = [];
    fumbles = new Fumbles(
      {
        resendLast: (command, stunned = false) => {
          resends.push([command, stunned]);
          return command !== null;
        },
        stunEnded: () => released.splice(0)
      },
      {
        stunRow: (row) => row === 56,
        stunSpell: (name) => name === 'stunned',
        noteFumbled: (command) => refused.push(command),
        notice: (message) => notices.push(message)
      }
    );
  });

  it('puts a stunned command back to wait for the wear-off, and says so', () => {
    fumbles.onBlock(STUNNED, 'aa small fachan brute');
    expect(resends).toEqual([['aa small fachan brute', true]]);
    expect(refused).toEqual(['aa small fachan brute']);
    expect(notices).toEqual([
      t('automation.queue.fumbledStunned', { command: 'aa small fachan brute' })
    ]);
  });

  it('resends a plain fumble after the server’s second', () => {
    fumbles.onBlock(FUMBLE, 'e');
    expect(resends).toEqual([['e', false]]);
    expect(notices).toEqual([t('automation.queue.fumbledResend', { command: 'e' })]);
  });

  it('says nothing when the fumbled command was not the queue’s', () => {
    fumbles.onBlock(STUNNED, null);
    expect(refused).toEqual([null]);
    expect(notices).toEqual([]);
  });

  it('lets the held commands go at `You are no longer stunned.`', () => {
    released.push('aa small fachan brute');
    fumbles.onBlock(WORN_OFF, null);
    expect(notices).toEqual([
      t('automation.queue.stunEnded', { command: 'aa small fachan brute' })
    ]);
  });

  it('is silent at a wear-off with nothing held', () => {
    fumbles.onBlock(WORN_OFF, null);
    expect(notices).toEqual([]);
  });

  it('leaves the held commands alone when another spell wears off', () => {
    released.push('aa small fachan brute');
    fumbles.onBlock(block('user-buff-expired', { spells: 'bless' }), null);
    expect(released).toEqual(['aa small fachan brute']);
    expect(notices).toEqual([]);
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { TelepathResend } from '../TelepathResend';
import { t } from '../../app/i18n';
import { tuning } from '../../app/tuning';
import { domainOf, type Block, type BlockType } from '../../../shared/blocks';

let seq = 0;
function block(type: BlockType, groups: Record<string, string> = {}): Block {
  seq += 1;
  return {
    seq,
    at: seq,
    type,
    domain: domainOf(type),
    groups,
    text: '',
    terminator: 'newline',
    confidence: 0.8
  };
}

const refused = (sent: string): Block => block('telepath-refused', { player: 'Rayzor', sent });

let sent: string[];
let notices: string[];
let enabled: boolean;
let resend: TelepathResend;

beforeEach(() => {
  vi.useFakeTimers();
  sent = [];
  notices = [];
  enabled = true;
  resend = new TelepathResend(
    {
      enqueue: (intent) => {
        sent.push(intent.command);
        return true;
      }
    },
    { sendsAgain: () => enabled, notice: (message) => notices.push(message) }
  );
});

afterEach(() => {
  resend.dispose();
  vi.useRealTimers();
});

const wait = (): void => {
  vi.advanceTimersByTime(tuning().remotes.refusedAgainMs);
};

describe('a remote telepath the server refused', () => {
  it('goes again after the pause, said', () => {
    // Yang to Rayzor on MajorBBS, 2026-12-06: the @version answer refused.
    resend.onBlock(refused('{mudengine 0.14.1}'));
    expect(sent).toEqual([]);
    wait();
    expect(sent).toEqual(['/Rayzor {mudengine 0.14.1}']);
    expect(notices[0]).toContain('{mudengine 0.14.1}');
  });

  it('leaves a player’s own words alone', () => {
    resend.onBlock(refused('hi there'));
    wait();
    expect(sent).toEqual([]);
    expect(notices).toEqual([]);
  });

  it('gives up after the tries, said', () => {
    for (let i = 0; i <= tuning().remotes.refusedTries; i += 1) {
      resend.onBlock(refused('@version'));
      wait();
    }
    expect(sent).toHaveLength(tuning().remotes.refusedTries);
    expect(notices.at(-1)).toBe(
      t('automation.remotes.telepathRefusedGaveUp', {
        who: 'Rayzor',
        body: '@version',
        tries: tuning().remotes.refusedTries
      })
    );
  });

  it('starts counting again once a receipt confirms it', () => {
    resend.onBlock(refused('@version'));
    wait();
    resend.onBlock(block('conversation-telepath', { player: 'Rayzor', sent: '@version' }));
    for (let i = 0; i < tuning().remotes.refusedTries; i += 1) {
      resend.onBlock(refused('@version'));
      wait();
    }
    expect(sent).toHaveLength(1 + tuning().remotes.refusedTries);
  });

  it('is held, and said, with automation off', () => {
    resend.onBlock(refused('@health'));
    enabled = false;
    wait();
    expect(sent).toEqual([]);
    expect(notices.at(-1)).toBe(
      t('automation.remotes.telepathRefusedHeld', { who: 'Rayzor', body: '@health' })
    );
  });

  it('sends nothing after a reset', () => {
    resend.onBlock(refused('@health'));
    resend.reset();
    wait();
    expect(sent).toEqual([]);
  });
});

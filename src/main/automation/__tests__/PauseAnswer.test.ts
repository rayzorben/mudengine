import { beforeEach, describe, expect, it } from 'vitest';

import { PauseAnswer, PAUSE_KEY } from '../PauseAnswer';
import type { Intent } from '../CommandQueue';
import type { Block, BlockType } from '../../../shared/blocks';

const block = (type: BlockType, text: string): Block =>
  ({ type, text, raw: text, confidence: 1, terminator: 'flush' }) as unknown as Block;

const PAUSED = block('output-paused', 'Hit any key to continue...');

/* yangmajor, 2026-11-28: an @do held a minute and a half behind the BBS's pause. */
describe('pressing Enter for the BBS pause', () => {
  let offered: Intent[];
  let pause: PauseAnswer;

  beforeEach(() => {
    offered = [];
    pause = new PauseAnswer({
      offer: (intent) => {
        offered.push(intent);
        return 'queued';
      }
    });
  });

  it('offers a bare Enter ahead of everything, with automation off too', () => {
    pause.onBlock(PAUSED);
    expect(offered.map((intent) => [intent.command, intent.priority, intent.coalesceKey])).toEqual([
      ['', 'emergency', PAUSE_KEY]
    ]);
    expect(offered[0]!.keepsLink).toBe(true);
    expect(offered[0]!.stillWanted?.()).toBe(true);
  });

  it('drops the Enter once anything else arrives, since something else let the game go on', () => {
    pause.onBlock(PAUSED);
    const [enter] = offered;
    pause.onBlock(block('room-name', 'Oak Street'));
    expect(enter!.stillWanted?.()).toBe(false);
  });

  it('offers nothing for any other line', () => {
    pause.onBlock(block('unknown', 'Hit any key to continue..t'));
    expect(offered).toEqual([]);
  });

  it('forgets a pause on reset', () => {
    pause.onBlock(PAUSED);
    pause.reset();
    expect(offered[0]!.stillWanted?.()).toBe(false);
  });
});

import { describe, expect, it } from 'vitest';

import type { BlockType } from '../../../shared/blocks';
import { PortalAnswer, type PortalAnswered, type PortalOutcome } from '../portalAnswer';

type Line = readonly [BlockType, string];

const isGo = (command: string): boolean => command.startsWith('sys go');

/** What each block settled, in order, with the blocks that settled nothing left out. */
function heard(...lines: readonly Line[]): PortalAnswered[] {
  const answer = new PortalAnswer();
  return lines
    .map(([type, text]) => answer.heard({ type, text }, isGo))
    .filter((one) => one !== null);
}

const PROMPT: Line = ['status-line', '[HP=313/KAI=9]:'];
/** Text printed on the prompt: the prompt's own block, then its tail's. */
const onPrompt = (text: string, type: BlockType = 'command-echo'): Line[] => [
  ['status-line', `[HP=313/KAI=9]:${text}`],
  [type, text]
];
const alone = (command: string): Line => ['command-echo', command];
const go = (outcome: PortalOutcome): PortalAnswered[] => [{ command: 'sys go sil', outcome }];

const IN_AUTOCOMBAT = 'You may not be in autocombat when you do that.';
const NO_EFFECT = 'Your command had no effect.';

describe('when a portal’s command is answered', () => {
  it('is its bare prompt, echoed on the prompt or on a line of its own', () => {
    expect(heard(...onPrompt('sys go sil'), PROMPT)).toEqual(go('silent'));
    expect(heard(alone('sys go sil'), PROMPT)).toEqual(go('silent'));
  });

  /* OmniverseBBS, `2026-12-24_17-20-08_yang.mudcap.jsonl` t=8663982. */
  it('is the prompt the next command’s echo is printed on', () => {
    expect(heard(...onPrompt('sys go sil'), ...onPrompt('>Dimebag {ok}'))).toEqual(go('silent'));
  });

  /* MajorBBS, `2026-12-17_19-49-52_yangmajor.mudcap.jsonl` t=5493091 and t=21676584. */
  it('is the first prompt after a run of echoes, with the next command’s answer on it', () => {
    const run = [alone('sys go sil'), alone('>Rayzor {ok}')];
    expect(heard(...run, PROMPT)).toEqual(go('silent'));
    expect(heard(...run, ...onPrompt('--- Message Not Sent ---', 'directed-refused'))).toEqual(
      go('silent')
    );
  });

  it('is not the prompt of a command echoed before it', () => {
    const run = [alone('rest'), alone('sys go sil')];
    expect(heard(...run, PROMPT)).toEqual([]);
    expect(heard(...run, ['unknown', 'You are now resting.'], PROMPT, PROMPT)).toEqual(
      go('silent')
    );
  });

  it('is a refusal only a teleport gets, on its own line or on a prompt', () => {
    const refusal: Line = ['autocombat-refused', IN_AUTOCOMBAT];
    const glued = onPrompt(IN_AUTOCOMBAT, 'autocombat-refused');
    expect(heard(...onPrompt('sys go sil'), refusal, PROMPT)).toEqual(go('refused'));
    expect(heard(alone('sys go sil'), ...glued, PROMPT)).toEqual(go('refused'));
    expect(heard(alone('sys go sil'), alone('>Rayzor {ok}'), ...glued)).toEqual(go('refused'));
  });

  it('is not silent with any other sentence that may be a refusal', () => {
    const noEffect: Line = ['command-no-effect', NO_EFFECT];
    const glued = onPrompt(NO_EFFECT, 'command-no-effect');
    expect(heard(...onPrompt('sys go sil'), noEffect, PROMPT)).toEqual(go('spoken'));
    expect(heard(alone('sys go sil'), ...glued, PROMPT)).toEqual(go('spoken'));
    expect(heard(alone('sys go sil'), alone('>Rayzor {ok}'), ...glued)).toEqual(go('spoken'));
  });

  it('starts again at the second echo a busy MajorBBS prints as it runs the command', () => {
    expect(
      heard(alone('sys go sil'), ['unknown', 'You are resting.'], ['unknown', 'sys go sil'], PROMPT)
    ).toEqual(go('silent'));
  });

  it('is said once', () => {
    expect(heard(alone('sys go sil'), PROMPT, PROMPT, ...onPrompt('party'))).toHaveLength(1);
  });
});

import { describe, expect, it } from 'vitest';

import { Classifier } from '../../parse/Classifier';
import { answeringAfter } from '../../parse/echo';
import { line } from '../../parse/__tests__/Classifier.harness';
import { SmashWatch } from '../SmashWatch';

/** The lines through the classifier and the echo's reading, as the session hands them over. */
function watched(lines: readonly string[], keeps = true) {
  let kept = false;
  let told = 0;
  const classifier = new Classifier({
    present: () => ['pirate ghost'],
    mob: () => undefined
  });
  const watch = new SmashWatch(() => (told += 1));
  watch.useStore({ recallSmash: () => kept, rememberSmash: () => void (kept = keeps) });
  let answering: string | null = null;
  for (const text of lines) {
    const { block, tails } = classifier.classify(line(text));
    for (const one of [block, ...(tails ?? [])]) {
      watch.onBlock(one, answering);
      answering = answeringAfter(one, answering);
    }
  }
  return { knows: watch.knows({ abilities: null }), told };
}

const PROMPT = '[HP=676/MA=92]:';
const ENGAGED = '*Combat Engaged*';
const SLASH = 'You slash pirate ghost for 155 damage!';

describe('a smash seen to land', () => {
  // Soul on themajorbbs, 2026-12-29 04:36.
  const fight = [`${PROMPT}smash pirate ghost`, ENGAGED, `${PROMPT}${SLASH}`, '*Combat Off*'];

  it('is known from the fight a smash engaged and the blow after it, and said once', () => {
    expect(watched(fight)).toEqual({ knows: true, told: 1 });
    expect(watched([...fight, ...fight])).toEqual({ knows: true, told: 1 });
    // A record that cannot be written still holds for the session.
    expect(watched([...fight, ...fight], false)).toEqual({ knows: true, told: 1 });
  });

  it('is not taken from another attack, a spell, or a smash the game took for speech', () => {
    expect(watched([`${PROMPT}aa pirate ghost`, ENGAGED, PROMPT, SLASH]).knows).toBe(false);
    const spoken = [`${PROMPT}smash pirate ghost`, 'You say "smash pirate ghost"'];
    expect(watched([...spoken, `${PROMPT}a pirate ghost`, ENGAGED, PROMPT, SLASH]).knows).toBe(
      false
    );
    // The spell's engagement, read before the smash sent behind it is echoed.
    const spell = [`${PROMPT}mmis pirate ghost`, ENGAGED, ...spoken, PROMPT];
    expect(watched([...spell, SLASH]).knows).toBe(false);
  });
});

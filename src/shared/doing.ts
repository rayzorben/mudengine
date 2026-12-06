/**
 * What the character is doing, as one word: the reading the tab's mark and the
 * activity bar above the console both draw, so the two cannot disagree.
 *
 * Pure, and in `shared/` for `movementOf`'s reason. Trouble (a closed socket,
 * a vital in the red, an alert) is not here: each surface ranks that itself.
 */
import type { CharacterState } from './character';
import { loopIsResting, type LoopProgress } from './loops';
import {
  isAfflictionHold,
  waitingForParty,
  walkIsResting,
  type AfflictionHold,
  type WalkProgress
} from './walk';

export const DOING_KINDS = [
  'fighting',
  'partyFighting',
  'resting',
  'meditating',
  'recovering',
  'shopping',
  'offline',
  'blocked',
  'searching',
  'lighting',
  'regrouping',
  'passage',
  'roomSpell',
  'afflicted',
  'walking',
  'running',
  'looping',
  'stopped',
  'idle'
] as const;
export type DoingKind = (typeof DOING_KINDS)[number];

/** `afflicted` names the condition waited out; every other kind is the whole of it. */
export type Doing =
  { kind: 'afflicted'; hold: AfflictionHold } | { kind: Exclude<DoingKind, 'afflicted'> };

export type DoingCharacter = Pick<CharacterState, 'inCombat'> & {
  vitals: Pick<CharacterState['vitals'], 'resting' | 'meditating'>;
};

/**
 * The more specific answer wins: a fight outranks the rest it interrupted,
 * which outranks the walk that was holding for it, which outranks the loop
 * that planned it. A walk's or a lap's hold sits above `walking` and
 * `looping`, because either word for a character standing still says the
 * opposite of what is happening.
 *
 * `resting` and `meditating` are the server's own flags off the statline,
 * never a guess from a threshold. `recovering` is a lap or a route waiting for
 * health or mana with the character on its feet, the beat after running from
 * a fight included. `offline` is the lap a lost connection carries through the
 * login screens.
 */
export function doingOf(character: DoingCharacter, walk: WalkProgress, loop: LoopProgress): Doing {
  if (character.inCombat) return { kind: 'fighting' };
  if (character.vitals.resting) return { kind: 'resting' };
  if (character.vitals.meditating) return { kind: 'meditating' };

  const lap = loop.status === 'running' ? loop.hold : null;
  if (lap === 'retreated' || loopIsResting(lap)) return { kind: 'recovering' };
  if (lap === 'errand') return { kind: 'shopping' };
  if (lap === 'offline') return { kind: 'offline' };

  const hold = walk.status === 'walking' ? walk.hold : null;
  // A held walk is still `walking`; the fight's flag can be a round behind the blow.
  if (hold === 'fight') return { kind: 'fighting' };
  if (hold === 'partyFight') return { kind: 'partyFighting' };
  if (walkIsResting(hold)) return { kind: 'recovering' };
  if (hold === 'barrier') return { kind: 'blocked' };
  if (hold === 'searching') return { kind: 'searching' };
  if (hold === 'dark') return { kind: 'lighting' };
  if (waitingForParty(walk)) return { kind: 'regrouping' };
  if (hold === 'passage') return { kind: 'passage' };
  if (hold === 'roomSpell') return { kind: 'roomSpell' };

  const afflicted = isAfflictionHold(hold) ? hold : isAfflictionHold(lap) ? lap : null;
  if (afflicted !== null) return { kind: 'afflicted', hold: afflicted };

  if (walk.status === 'walking') return { kind: walk.pace === 'running' ? 'running' : 'walking' };
  if (loop.status === 'running') return { kind: 'looping' };
  if (walk.status === 'stopped' || loop.status === 'stopped') return { kind: 'stopped' };
  return { kind: 'idle' };
}

/**
 * What the character is doing, as one word: the reading the tab's mark and the
 * activity bar above the console both draw, so the two cannot disagree.
 *
 * Pure, and in `shared/` for `movementOf`'s reason. Trouble (a closed socket,
 * a vital in the red, an alert) is not here: each surface ranks that itself.
 */
import type { CharacterState } from './character';
import { loopIsResting, type LoopNeed, type LoopProgress } from './loops';
import type { PartyHold } from './partyHold';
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
  'regen',
  'unread',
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

/**
 * What a character held for its own sake waits for. `trap` is health before a
 * trap; `unstated` is a rest just asked for or a monster's row, whose hold does
 * not say which pool.
 */
export type Need = LoopNeed | { readonly why: 'health' | 'mana' | 'trap' | 'unstated' };

/** `afflicted` names the condition waited out and `recovering` what is short; every other kind is the whole of it. */
export type Doing =
  | { kind: 'afflicted'; hold: AfflictionHold }
  | { kind: 'recovering'; need: Need }
  | { kind: Exclude<DoingKind, 'afflicted' | 'recovering'> };

/** A run home walks the character while the lap is held: the walk is what is happening. */
export function runsHome(walk: WalkProgress, loop: LoopProgress): boolean {
  return loop.status === 'running' && loop.hold === 'retreated' && walk.status === 'walking';
}

/** The condition the lap or the walk waits out, or null. */
export function afflictionOf(walk: WalkProgress, loop: LoopProgress): AfflictionHold | null {
  const hold = walk.status === 'walking' ? walk.hold : null;
  if (isAfflictionHold(hold)) return hold;
  const lap = loop.status === 'running' ? loop.hold : null;
  return isAfflictionHold(lap) ? lap : null;
}

/** What the lap is held for on the character's own account, or null. */
function lapNeedOf(walk: WalkProgress, loop: LoopProgress): Need | null {
  const lap = loop.status === 'running' ? loop.hold : null;
  if (runsHome(walk, loop) || !(lap === 'retreated' || loopIsResting(lap))) return null;
  // `health` with no need is a Rest Up Here stop, which may be short of mana.
  return loop.need ?? { why: lap === 'mana' ? lap : 'unstated' };
}

/** What a walk is held for on the character's own account, or null. */
function walkNeedOf(walk: WalkProgress): Need | null {
  const hold = walk.status === 'walking' ? walk.hold : null;
  if (!walkIsResting(hold)) return null;
  return { why: hold === 'health' || hold === 'mana' || hold === 'trap' ? hold : 'unstated' };
}

/** What the lap, else the walk, is held for on the character's own account, or null. */
export function needOf(walk: WalkProgress, loop: LoopProgress): Need | null {
  return lapNeedOf(walk, loop) ?? walkNeedOf(walk);
}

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
 * a fight included, and `need` says which. `offline` is the lap a lost
 * connection carries through the login screens. A lap or a route the party's
 * wait stopped is `regrouping`, since it goes on by itself.
 */
export function doingOf(
  character: DoingCharacter,
  walk: WalkProgress,
  loop: LoopProgress,
  party: Pick<PartyHold, 'stoppedAt'>
): Doing {
  if (character.inCombat) return { kind: 'fighting' };
  if (character.vitals.resting) return { kind: 'resting' };
  if (character.vitals.meditating) return { kind: 'meditating' };

  const lap = loop.status === 'running' ? loop.hold : null;
  const lapNeed = lapNeedOf(walk, loop);
  if (lapNeed !== null) return { kind: 'recovering', need: lapNeed };
  if (lap === 'errand') return { kind: 'shopping' };
  if (lap === 'offline') return { kind: 'offline' };

  const hold = walk.status === 'walking' ? walk.hold : null;
  // A held walk is still `walking`; the fight's flag can be a round behind the blow.
  if (hold === 'fight' || lap === 'fight') return { kind: 'fighting' };
  if (hold === 'partyFight') return { kind: 'partyFighting' };
  const walkNeed = walkNeedOf(walk);
  if (walkNeed !== null) return { kind: 'recovering', need: walkNeed };
  if (hold === 'barrier') return { kind: 'blocked' };
  if (hold === 'searching') return { kind: 'searching' };
  if (hold === 'dark') return { kind: 'lighting' };
  if (waitingForParty(walk)) return { kind: 'regrouping' };
  if (hold === 'passage') return { kind: 'passage' };
  if (hold === 'roomSpell') return { kind: 'roomSpell' };

  const afflicted = afflictionOf(walk, loop);
  if (afflicted !== null) return { kind: 'afflicted', hold: afflicted };

  if (walk.status === 'walking') return { kind: walk.pace === 'running' ? 'running' : 'walking' };
  if (lap === 'unread') return { kind: 'unread' };
  if (loop.status === 'running') return { kind: loop.wait === null ? 'looping' : 'regen' };
  if (party.stoppedAt !== null) return { kind: 'regrouping' };
  if (walk.status === 'stopped' || loop.status === 'stopped') return { kind: 'stopped' };
  return { kind: 'idle' };
}

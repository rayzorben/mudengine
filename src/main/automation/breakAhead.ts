/**
 * Stock MajorMUD refuses a teleport while the character's attack is on and
 * answers `You may not be in autocombat when you do that.`; a step into the
 * next room does not end the attack. So `break` goes ahead of the teleport
 * while a fight is running, or once the realm has refused one for an attack
 * the client had not read. Both teleport senders ask here: the escape
 * (`FleeGoto`) and a walk's `sys go` step (`walk/TeleportBreak`).
 */
import type { Intent } from './CommandQueue';
import { fightIsRunning, type CharacterState } from '../../shared/character';
import { BREAK } from '../../shared/commands';

/** The `break` to queue ahead of a teleport, or null when none is needed; a refusal needs no state. */
export function breakAhead(
  state: CharacterState | undefined,
  refused: boolean,
  intent: Omit<Intent, 'command'>
): Intent | null {
  const fighting = state !== undefined && fightIsRunning(state);
  return refused || fighting ? { ...intent, command: BREAK } : null;
}

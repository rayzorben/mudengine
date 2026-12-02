/**
 * The way a monster's card reaches the monster rules: the character whose
 * lists they are and the two calls that read and write one monster's row.
 * Declared here so the card, the slide-outs and the card context share it.
 */
import type { IpcApi, SessionId } from '@shared/ipc';

export interface MonsterRuleDoor {
  /** The character whose own list, realm and options file the rows are read from. */
  session: SessionId;
  api: Pick<IpcApi, 'monsterRule' | 'setMonsterRule'>;
}

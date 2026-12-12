/**
 * The room on a timer the character stands in (`keepsMoving`: the Great
 * Pyramid's first floor, named by the realm data), said once
 * coming in and once going out. In between no rest is taken and nothing waits
 * for the party's health or mana; each site that would have reads
 * `keepsMoving` itself, and this is their one record in the activity log.
 */
import type { CharacterState } from '../../shared/character';
import type { NoticeSink } from '../../shared/decisionSettings';
import { keepsMoving } from '../../shared/stillness';
import { t } from '../app/i18n';

export class KeptMoving {
  /** Whether the last room was one, so coming in and going out are each said once. */
  private said = false;

  constructor(private readonly notice: NoticeSink) {}

  /** Says the change: into the rooms, or out of them. */
  note(state: Pick<CharacterState, 'room'>): void {
    const kept = keepsMoving(state);
    if (kept === this.said) return;
    this.said = kept;
    this.notice(kept ? t('session.keptMoving.entered') : t('session.keptMoving.left'));
  }
}

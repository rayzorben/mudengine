/**
 * The record of a kill or a fight's end the server printed no line for
 * (`parse/unpaidKill.ts`): which monster, and what the tracker read it from.
 * Said from the tracker rather than by `AutoCombat`, which is silent while it
 * is switched off and hears nothing of a monster another player killed.
 */
import { t } from '../app/i18n';
import type { DeathBook } from '../../shared/death-messages';
import type { UnsaidEnds } from '../parse/unpaidKill';

export const unsaidEnds = (deaths: DeathBook, notice: (message: string) => void): UnsaidEnds => ({
  deaths,
  told: (mob, end) =>
    notice(
      end.by === 'blow'
        ? t('session.safety.diedUnsaid', { mob, damage: end.damage, health: end.health })
        : t('session.safety.fightUnlisted', { mob })
    )
});

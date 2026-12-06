/**
 * The words on a found room's step count (`components/StepsAway.tsx`): the
 * count as drawn, and the sentence its tooltip and a screen reader say.
 * The rounding and the bands are `shared/stepsAway.ts`.
 */
import { t } from './i18n';
import { stepsShown, type MeasuredSteps } from '@shared/stepsAway';

export function stepsWords(steps: MeasuredSteps): { text: string; title: string } {
  if (steps === 'none') return { text: t('rooms.steps.none'), title: t('rooms.steps.noneTitle') };
  if (steps === 0) return { text: t('rooms.steps.here'), title: t('rooms.steps.hereTitle') };
  const { count, rounded } = stepsShown(steps);
  if (rounded) {
    return {
      text: t('rooms.steps.about', { count: String(count) }),
      title: t('rooms.steps.aboutTitle', { count: String(count) })
    };
  }
  return {
    text: String(count),
    title:
      count === 1
        ? t('rooms.steps.title.one', { count: String(count) })
        : t('rooms.steps.title.many', { count: String(count) })
  };
}

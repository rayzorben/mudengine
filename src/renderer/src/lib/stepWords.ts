/** How far a way is, in words: *1 step*, *134 steps*. */
import { t } from './i18n';

export const stepWords = (count: number): string =>
  count === 1
    ? t('cards.map.preview.steps.one', { count })
    : t('cards.map.preview.steps.many', { count });

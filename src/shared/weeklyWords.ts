/**
 * A weekly quest's step in the quest book's own words, for the run's banner
 * and the card's plan: `ask Skali godfrey`, `kill gravedigger`, `kill different
 * monsters`. The same locale keys `askWords` and `actWords` read.
 */
import type { UiLookup } from './i18n';
import type { WeeklyStep } from './weeklies';

export function weeklyStepWords(step: WeeklyStep, t: UiLookup): string {
  if (step.who === null) return step.task ?? t('cards.quests.step.killVerb');
  // The word is unread until the giver is greeted.
  if (step.about === null) return t('cards.weekly.greet', { who: step.who });
  return step.kind === 'claim'
    ? t('cards.weekly.claim', { who: step.who, word: step.about })
    : t('cards.quests.step.ask', { who: step.who, word: step.about });
}

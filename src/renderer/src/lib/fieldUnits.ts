import { t } from './i18n';

/**
 * The units a number field can draw inside itself, at its right edge
 * (`NumberField`'s `unit`). A label is at most four words and carries no unit
 * (`mudengine-settings` › *A settings control is a label, a value, and one
 * sentence*), so the unit is the field's.
 *
 * One literal `t()` each, as `mobRuleWords.ts` does, because
 * `i18n-coverage.test.ts` reads only the literal after `t(`. A new unit is a
 * row here and a key under `settings.units`.
 */
export const UNIT_WORD = {
  percent: () => t('settings.units.percent'),
  percentLonger: () => t('settings.units.percentLonger'),
  percentOfCash: () => t('settings.units.percentOfCash'),
  timesExpected: () => t('settings.units.timesExpected'),
  milliseconds: () => t('settings.units.milliseconds'),
  seconds: () => t('settings.units.seconds'),
  minutes: () => t('settings.units.minutes'),
  hours: () => t('settings.units.hours'),
  days: () => t('settings.units.days'),
  gold: () => t('settings.units.gold'),
  copper: () => t('settings.units.copper'),
  steps: () => t('settings.units.steps'),
  rooms: () => t('settings.units.rooms'),
  rounds: () => t('settings.units.rounds'),
  lives: () => t('settings.units.lives'),
  tries: () => t('settings.units.tries'),
  lines: () => t('settings.units.lines'),
  bytes: () => t('settings.units.bytes'),
  pixels: () => t('settings.units.pixels'),
  items: () => t('settings.units.items')
} as const satisfies Record<string, () => string>;

/** A unit a number field can show. */
export type FieldUnit = keyof typeof UNIT_WORD;

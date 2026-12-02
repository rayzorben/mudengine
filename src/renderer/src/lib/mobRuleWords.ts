/**
 * The monster list's words: each treatment's name and what it does, where a
 * broader row comes from, and each treatment as the dropdown lists it. One
 * table for the settings form, the Combat card's Treat as and the monster
 * card's Settings face, so a treatment reads the same on all three.
 */
import { t } from './i18n';
import type { SelectTone } from './select';
import type { IconName } from '../components/Icon';
import { isStance, MOB_PRIORITIES, type MobRuleSource, type MobTreatment } from '@shared/mobRules';

/** A treatment's name alone, as the realm's players know it from MegaMUD. */
export const TREATMENT_NAME: Record<MobTreatment, () => string> = {
  never: () => t('settings.combat.mobRuleTreat.never.name'),
  avoid: () => t('settings.combat.mobRuleTreat.avoid.name'),
  friend: () => t('settings.combat.mobRuleTreat.friend.name'),
  escape: () => t('settings.combat.mobRuleTreat.escape.name'),
  hangup: () => t('settings.combat.mobRuleTreat.hangup.name'),
  first: () => t('settings.combat.mobRuleTreat.first.name'),
  high: () => t('settings.combat.mobRuleTreat.high.name'),
  default: () => t('settings.combat.mobRuleTreat.default.name'),
  low: () => t('settings.combat.mobRuleTreat.low.name'),
  last: () => t('settings.combat.mobRuleTreat.last.name')
};

/** What a treatment does, in a few words. */
export const TREATMENT_HINT: Record<MobTreatment, () => string> = {
  never: () => t('settings.combat.mobRuleTreat.never.hint'),
  avoid: () => t('settings.combat.mobRuleTreat.avoid.hint'),
  friend: () => t('settings.combat.mobRuleTreat.friend.hint'),
  escape: () => t('settings.combat.mobRuleTreat.escape.hint'),
  hangup: () => t('settings.combat.mobRuleTreat.hangup.hint'),
  first: () => t('settings.combat.mobRuleTreat.first.hint'),
  high: () => t('settings.combat.mobRuleTreat.high.hint'),
  default: () => t('settings.combat.mobRuleTreat.default.hint'),
  low: () => t('settings.combat.mobRuleTreat.low.hint'),
  last: () => t('settings.combat.mobRuleTreat.last.hint')
};

/** A treatment as one phrase, name then what it does, for a menu row or a chip. */
export function treatmentWord(treat: MobTreatment): string {
  return t('settings.combat.mobRuleTreat.whole', {
    name: TREATMENT_NAME[treat](),
    hint: TREATMENT_HINT[treat]()
  });
}

/** A treatment's glyph where one stands for it: a stance's, and the sword every band shares. */
export const TREATMENT_ICON: Record<MobTreatment, IconName> = {
  never: 'shield',
  avoid: 'shield',
  friend: 'heart',
  escape: 'run',
  hangup: 'unplug',
  first: 'sword',
  high: 'sword',
  default: 'sword',
  low: 'sword',
  last: 'sword'
};

/**
 * What a treatment does to a fight, as its mark is tinted: leaving and never
 * attacking are the danger ink, waiting to be hit the caution, a friend the
 * safe one; the bands above the normal rules wear the accent and the rest are
 * plain.
 */
export const TREATMENT_TONE: Record<MobTreatment, SelectTone> = {
  never: 'bad',
  avoid: 'warn',
  friend: 'ok',
  escape: 'bad',
  hangup: 'bad',
  first: 'accent',
  high: 'accent',
  default: 'quiet',
  low: 'quiet',
  last: 'quiet'
};

/** How many of the order's bars a band lights: `first` all of them, `last` none. */
export function bandLevel(treat: MobTreatment): number | null {
  if (isStance(treat)) return null;
  return MOB_PRIORITIES.length - 1 - MOB_PRIORITIES.indexOf(treat);
}

/** The group a treatment is listed under in the dropdown. */
export function treatmentGroup(treat: MobTreatment): string {
  return isStance(treat)
    ? t('settings.combat.mobRuleTreat.stanceGroup')
    : t('settings.combat.mobRuleTreat.orderGroup');
}

export const SOURCE_WORD: Record<MobRuleSource, () => string> = {
  megamud: () => t('settings.combat.mobRuleFromMegamud'),
  global: () => t('settings.combat.mobRuleFromGlobal'),
  realm: () => t('settings.combat.mobRuleFromRealm')
};

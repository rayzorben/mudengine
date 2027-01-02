/**
 * What a banded monster rule may say about the fight, as the tiles and the
 * menu that adds one list them: each setting's name, what it does and its
 * glyph, and whether a row has it.
 */
import { t } from './i18n';
import type { IconName } from '../components/Icon';
import type { BandedRule } from '@shared/mobRules';

/** A banded row's own keys, past which monster it is and its band. */
export type MobRuleSetting = Exclude<keyof BandedRule, 'mob' | 'treat'>;
/** The ones that are on or not there. */
const MOB_RULE_FLAGS = [
  'noBackstab',
  'notHostile',
  'stopToKill'
] as const satisfies readonly MobRuleSetting[];
export type MobRuleFlag = (typeof MOB_RULE_FLAGS)[number];

export interface MobRuleSettingFace {
  name(): string;
  hint(): string;
  icon: IconName;
}

export const MOB_RULE_SETTING: Record<MobRuleSetting, MobRuleSettingFace> = {
  cast: {
    name: () => t('settings.combat.mobRuleSpell'),
    hint: () => t('settings.combat.mobRuleSpellHint'),
    icon: 'bolt'
  },
  waitHealth: {
    name: () => t('settings.combat.mobRuleWaitHealth'),
    hint: () => t('settings.combat.mobRuleWaitHealthHint'),
    icon: 'heart'
  },
  waitMana: {
    name: () => t('settings.combat.mobRuleWaitMana'),
    hint: () => t('settings.combat.mobRuleWaitManaHint'),
    icon: 'drop'
  },
  attack: {
    name: () => t('settings.combat.mobRuleAttack'),
    hint: () => t('settings.combat.mobRuleAttackHint'),
    icon: 'hammer'
  },
  wield: {
    name: () => t('settings.combat.mobRuleWield'),
    hint: () => t('settings.combat.mobRuleWieldHint'),
    icon: 'sword'
  },
  noBackstab: {
    name: () => t('settings.combat.mobRuleNoBackstab'),
    hint: () => t('settings.combat.mobRuleNoBackstabHint'),
    icon: 'daggerOff'
  },
  notHostile: {
    name: () => t('settings.combat.mobRuleNotHostile'),
    hint: () => t('settings.combat.mobRuleNotHostileHint'),
    icon: 'calm'
  },
  stopToKill: {
    name: () => t('settings.combat.mobRuleStopToKill'),
    hint: () => t('settings.combat.mobRuleStopToKillHint'),
    icon: 'crosshair'
  }
};

/** Every setting, in the order the tiles and the menu draw them. */
export const MOB_RULE_SETTINGS = Object.keys(MOB_RULE_SETTING) as readonly MobRuleSetting[];

/** Whether the row says anything about `setting`. */
export function hasSetting(row: BandedRule, setting: MobRuleSetting): boolean {
  return row[setting] !== undefined && row[setting] !== false;
}

/** The row with nothing said about `setting`. */
export function withoutSetting(row: BandedRule, setting: MobRuleSetting): BandedRule {
  const { [setting]: _, ...rest } = row;
  return rest;
}

export function isFlag(setting: MobRuleSetting): setting is MobRuleFlag {
  return (MOB_RULE_FLAGS as readonly MobRuleSetting[]).includes(setting);
}

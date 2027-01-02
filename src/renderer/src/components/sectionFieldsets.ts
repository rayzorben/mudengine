/**
 * The rail rows a section has on both the character page and Global, each in
 * the order its fieldsets are drawn. Each page's `SECTION_FIELDSETS` points at
 * these where the two pages draw the same fieldsets, and writes its own rows
 * where they differ (`characterNav.ts`, `GlobalSettings.tsx`).
 */
import type { NavFieldset } from './SettingsNav';

import { t } from '../lib/i18n';

/** Away From Keyboard, the last row of Talk on both pages, whose other rows differ. */
export const AFK_FIELDSET: NavFieldset = { id: 'talk-afk', label: t('settings.afk.legend') };

export const COMBAT_FIELDSETS: readonly NavFieldset[] = [
  { id: 'combat-attack', label: t('settings.combat.attackLegend') },
  { id: 'combat-attacks', label: t('settings.combat.attacksLegend') },
  { id: 'combat-monsters', label: t('settings.combat.monstersLegend') },
  { id: 'combat-mob-rules', label: t('settings.combat.mobRuleLegend') },
  { id: 'combat-odds', label: t('settings.combat.oddsLegend') }
];

export const HEALTH_FIELDSETS: readonly NavFieldset[] = [
  { id: 'health-recover', label: t('settings.health.recoverLegend') },
  { id: 'health-retreat', label: t('settings.health.retreatLegend') },
  { id: 'health-hangup', label: t('settings.health.hangUpLegend') },
  { id: 'health-pvp', label: t('settings.health.pvpLegend') },
  { id: 'health-potions', label: t('settings.health.potionRuleLegend') }
];

export const SPELLS_FIELDSETS: readonly NavFieldset[] = [
  { id: 'spells-round', label: t('settings.spells.legend') },
  { id: 'spells-drain', label: t('settings.spells.drainLegend') },
  { id: 'spells-order', label: t('settings.spells.castOrderLegend') },
  { id: 'spells-heal', label: t('settings.spells.healLegend') },
  { id: 'spells-cures', label: t('settings.spells.cureLegend') },
  { id: 'spells-blessings', label: t('settings.spells.blessingsLegend') },
  { id: 'spells-invoke', label: t('settings.spells.invokeLegend') }
];

export const PARTY_FIELDSETS: readonly NavFieldset[] = [
  { id: 'party-follow', label: t('settings.party.followLegend') },
  { id: 'party-lead', label: t('settings.party.leadLegend') },
  { id: 'party-fight', label: t('settings.party.fightLegend') },
  { id: 'party-par', label: t('settings.party.parLegend') },
  { id: 'party-split', label: t('settings.party.splitLegend') },
  { id: 'party-healing', label: t('settings.party.healLegend') },
  { id: 'party-remotes', label: t('settings.party.remotesLegend') }
];

export const MOVEMENT_FIELDSETS: readonly NavFieldset[] = [
  { id: 'movement-doors', label: t('settings.movement.doorsLegend') },
  { id: 'movement-search', label: t('settings.movement.searchLegend') },
  { id: 'movement-stealth', label: t('settings.movement.stealthLegend') },
  { id: 'movement-light', label: t('settings.movement.lightLegend') },
  { id: 'movement-afflictions', label: t('settings.movement.afflictionsLegend') },
  { id: 'movement-routing', label: t('settings.movement.routingLegend') }
];

export const LOOT_FIELDSETS: readonly NavFieldset[] = [
  { id: 'loot-auto', label: t('settings.movement.lootLegend') },
  { id: 'loot-drop', label: t('settings.movement.dropLegend') },
  { id: 'loot-outgrown', label: t('settings.movement.outgrownLegend') },
  { id: 'loot-bank', label: t('settings.movement.bankLegend') },
  { id: 'loot-supplies', label: t('settings.movement.suppliesLegend') },
  { id: 'loot-corpse', label: t('settings.movement.corpseLegend') }
];

export const HUNTING_FIELDSETS: readonly NavFieldset[] = [
  { id: 'hunting', label: t('settings.hunting.legend') },
  { id: 'loops', label: t('settings.loopSection.heading') }
];

export const GEAR_FIELDSETS: readonly NavFieldset[] = [
  { id: 'gear', label: t('settings.gear.legend') },
  { id: 'gear-better', label: t('settings.gear.betterLegend') },
  { id: 'gear-offround', label: t('settings.gear.offRoundLegend') }
];

export const TRAINING_FIELDSETS: readonly NavFieldset[] = [
  { id: 'train', label: t('settings.train.legend') }
];

export const QUESTS_FIELDSETS: readonly NavFieldset[] = [
  { id: 'quests', label: t('settings.quests.legend') }
];

export const REMOTES_FIELDSETS: readonly NavFieldset[] = [
  { id: 'remotes', label: t('settings.remotes.legend') }
];

export const ALERTS_FIELDSETS: readonly NavFieldset[] = [
  { id: 'alerts-rules', label: t('settings.alerts.ruleLegend') }
];

export const STATLINE_FIELDSETS: readonly NavFieldset[] = [
  { id: 'statline', label: t('settings.statline.legend') },
  { id: 'statline-asks', label: t('settings.asks.legend') }
];

export const REWRITES_FIELDSETS: readonly NavFieldset[] = [
  { id: 'rewrites-designs', label: t('settings.rewrites.listLegend') },
  { id: 'rewrites-colors', label: t('settings.rewrites.bandsLegend') }
];

/**
 * The character page's rail: each section's name and the fieldsets inside it,
 * in the order `CHARACTER_SECTIONS` lists them. Beside the form rather than in
 * it, since the rail and the search headings read it and the form only names.
 */
import type { NavFieldset, NavSection } from './SettingsNav';

import { isRemoteSessionId } from '@shared/peerRelay';
import { t } from '../lib/i18n';
import {
  AFK_FIELDSET,
  HEALTH_FIELDSETS,
  PARTY_FIELDSETS,
  MOVEMENT_FIELDSETS,
  LOOT_FIELDSETS,
  HUNTING_FIELDSETS,
  GEAR_FIELDSETS,
  TRAINING_FIELDSETS,
  QUESTS_FIELDSETS,
  REMOTES_FIELDSETS,
  ALERTS_FIELDSETS,
  STATLINE_FIELDSETS,
  REWRITES_FIELDSETS
} from './sectionFieldsets';
import { CHARACTER_SECTIONS, type CharacterSection } from '../lib/characterForm';

export const CHARACTER_SECTION_LABEL: Record<CharacterSection, string> = {
  profile: t('settings.sections.character'),
  login: t('settings.sections.login'),
  combat: t('settings.tabs.combat'),
  health: t('settings.tabs.health'),
  spells: t('settings.tabs.spells'),
  party: t('settings.tabs.party'),
  movement: t('settings.tabs.movement'),
  loot: t('settings.tabs.loot'),
  hunting: t('settings.tabs.hunting'),
  gear: t('settings.tabs.gear'),
  train: t('settings.tabs.train'),
  quests: t('settings.tabs.quests'),
  talk: t('settings.tabs.talk'),
  macros: t('settings.client.tabs.keys'),
  remotes: t('settings.tabs.remotes'),
  alerts: t('settings.tabs.alerts'),
  statline: t('settings.tabs.statline'),
  rewrites: t('settings.tabs.rewrites')
};

/**
 * The fieldsets inside each section, as the rail's jump targets (todo 02).
 *
 * Written down rather than read off the DOM: a fieldset drawn only when a
 * switch is on (Combat's three) would come and go from a list built by
 * counting, and the rail would then scroll to whichever fieldset happened to
 * be third today. Each `id` matches the `data-fieldset` on the fieldset
 * itself, which is the whole of the contract between the two.
 *
 * Every fieldset the form draws is listed, in the order drawn, so none is
 * reached only by scrolling. `profile` has no fieldsets at all: its fields sit
 * directly in the section.
 */
const SECTION_FIELDSETS: Record<CharacterSection, readonly NavFieldset[]> = {
  profile: [],
  login: [{ id: 'login', label: t('settings.realms.loginLegend') }],
  combat: [
    { id: 'combat-attack', label: t('settings.combat.attackLegend') },
    { id: 'combat-attacks', label: t('settings.combat.attacksLegend') },
    { id: 'combat-monsters', label: t('settings.combat.monstersLegend') },
    { id: 'combat-odds', label: t('settings.combat.oddsLegend') },
    { id: 'combat-mob-rules', label: t('settings.combat.mobRuleLegend') }
  ],
  health: HEALTH_FIELDSETS,
  spells: [
    { id: 'spells-round', label: t('settings.spells.legend') },
    { id: 'spells-drain', label: t('settings.spells.drainLegend') },
    { id: 'spells-heal', label: t('settings.spells.healLegend') },
    { id: 'spells-cures', label: t('settings.spells.cureLegend') },
    { id: 'spells-blessings', label: t('settings.spells.blessingsLegend') },
    { id: 'spells-invoke', label: t('settings.spells.invokeLegend') }
  ],
  party: PARTY_FIELDSETS,
  movement: MOVEMENT_FIELDSETS,
  loot: LOOT_FIELDSETS,
  hunting: HUNTING_FIELDSETS,
  gear: GEAR_FIELDSETS,
  train: TRAINING_FIELDSETS,
  quests: QUESTS_FIELDSETS,
  talk: [
    { id: 'talk', label: t('settings.talk.legend') },
    { id: 'talk-aliases', label: t('settings.aliases.legend') },
    AFK_FIELDSET
  ],
  macros: [{ id: 'keys', label: t('settings.keys.legend') }],
  remotes: REMOTES_FIELDSETS,
  alerts: ALERTS_FIELDSETS,
  statline: STATLINE_FIELDSETS,
  rewrites: REWRITES_FIELDSETS
};

/** The rail's rows for the character page, in the order the form draws them. */
export const CHARACTER_NAV: readonly NavSection[] = CHARACTER_SECTIONS.map((id) => ({
  id,
  label: CHARACTER_SECTION_LABEL[id],
  fieldsets: SECTION_FIELDSETS[id]
}));

/** Whether the character on the page is one another player shares, controlled from here. */
export const isShared = (id: string | null): boolean => id !== null && isRemoteSessionId(id);

const SHARED_NAV: readonly NavSection[] = CHARACTER_NAV.filter((section) => section.id !== 'login');

/** The rail's rows for `id`: a shared character has no login script of its own to edit. */
export const navFor = (id: string | null): readonly NavSection[] =>
  isShared(id) ? SHARED_NAV : CHARACTER_NAV;

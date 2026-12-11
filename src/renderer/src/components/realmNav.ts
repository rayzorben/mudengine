/**
 * The Realms page's rail: one section, the realm, and its fieldsets in the
 * order `ServerForm` draws them, read by `SettingsNav` as the character
 * page's `CHARACTER_NAV` is. Each `id` is the `data-fieldset` on the fieldset.
 */
import type { NavFieldset, NavSection } from './SettingsNav';

import { t } from '../lib/i18n';

/** The one section's id, which the rail holds as the section shown. */
export const REALM_SECTION = 'realm';

const SECTION_FIELDSETS: Record<typeof REALM_SECTION, readonly NavFieldset[]> = {
  realm: [
    { id: 'realm-connection', label: t('settings.global.realm.connectionLegend') },
    { id: 'realm-login', label: t('settings.realms.loginLegend') },
    { id: 'realm-locate-coins', label: t('settings.realms.locateCoinsLegend') },
    { id: 'loops', label: t('settings.loopSection.heading') },
    { id: 'realm-mob-rules', label: t('settings.combat.mobRuleLegend') },
    { id: 'realm-run-hangup', label: t('settings.realms.runHangUpLegend') },
    { id: 'realm-options', label: t('settings.realms.optionsLegend') }
  ]
};

/** The rail's rows for the Realms page. */
export const REALM_NAV: readonly NavSection[] = [
  { id: REALM_SECTION, label: t('settings.sections.realm'), fieldsets: SECTION_FIELDSETS.realm }
];

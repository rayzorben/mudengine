/**
 * The When to Attack fieldset, on the character page and Global: hitting back, Polite Attacks,
 * which monsters are attacked, the room counts that qualify it, and how often
 * the room is looked at to keep those counts (ui_cleanup 04). Out of
 * `CharacterForm` whole, as `AttacksFieldset` is.
 */
import type { EngagePolicy } from '@shared/config';
import { CheckField, NumberField, SelectField } from './FormField';
import { t } from '../lib/i18n';
import type { CombatAttackForm } from '../lib/characterForm';

type WhenToAttackForm = Pick<
  CombatAttackForm,
  | 'combatRetaliate'
  | 'combatPoliteAttacks'
  | 'combatEngage'
  | 'combatMaxMobs'
  | 'combatMinMobs'
  | 'combatRefresh'
>;

export interface WhenToAttackFieldsetProps {
  form: WhenToAttackForm;
  patch(change: Partial<WhenToAttackForm>): void;
  /** Prefixed to each field's name, so the two pages' fields stay apart. */
  namePrefix: string;
}

export default function WhenToAttackFieldset({
  form,
  patch,
  namePrefix
}: WhenToAttackFieldsetProps): React.JSX.Element {
  return (
    <fieldset className="settings-menus" data-fieldset="combat-attack">
      <legend>{t('settings.combat.attackLegend')}</legend>
      <CheckField
        checked={form.combatRetaliate}
        hint={t('settings.combat.hitBackHint')}
        label={t('settings.combat.hitBack')}
        name={`${namePrefix}retaliate`}
        setting="automation.combat.retaliate"
        onChange={(value) => patch({ combatRetaliate: value })}
      />
      <CheckField
        checked={form.combatPoliteAttacks}
        hint={t('settings.combat.politeAttacksHint')}
        label={t('settings.combat.politeAttacks')}
        name={`${namePrefix}polite-attacks`}
        setting="automation.combat.politeAttacks"
        onChange={(value) => patch({ combatPoliteAttacks: value })}
      />
      {/* Which monsters it opens fights on, and the room counts that qualify
          it, on one row: each number is meaningless without the choice. */}
      <div className="settings-inline">
        <SelectField
          hint={t('settings.combat.engageHint')}
          label={t('settings.combat.engageLabel')}
          name={`${namePrefix}engage`}
          setting="automation.combat.engage"
          wide="pair"
          onChange={(value) => patch({ combatEngage: value as EngagePolicy })}
          options={[
            { value: 'none', label: t('settings.combat.engageNone') },
            { value: 'hostile', label: t('settings.combat.engageHostile') },
            { value: 'likely', label: t('settings.combat.engageLikely') },
            { value: 'all', label: t('settings.combat.engageAll') }
          ]}
          value={form.combatEngage}
        />
        <NumberField
          hint={t('settings.combat.maxMobsHint')}
          label={t('settings.combat.maxMobsLabel')}
          name={`${namePrefix}max-mobs`}
          setting="automation.combat.maxMobs"
          onChange={(value) => patch({ combatMaxMobs: value })}
          value={form.combatMaxMobs}
        />
        <NumberField
          hint={t('settings.combat.minMobsHint')}
          label={t('settings.combat.minMobsLabel')}
          name={`${namePrefix}min-mobs`}
          setting="automation.combat.minMobs"
          onChange={(value) => patch({ combatMinMobs: value })}
          value={form.combatMinMobs}
        />
        <NumberField
          hint={t('settings.combat.refreshHint')}
          label={t('settings.combat.refreshLabel')}
          name={`${namePrefix}refresh`}
          unit="rounds"
          setting="automation.combat.refreshRounds"
          onChange={(value) => patch({ combatRefresh: value })}
          value={form.combatRefresh}
        />
      </div>
    </fieldset>
  );
}

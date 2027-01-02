/**
 * The How to Attack fieldset, on the character page and Global: the attack and opener with the
 * words chosen for this character, hiding between fights beside the opener
 * it serves, and Smash Weapon, wielded for a monster row that attacks with
 * smash and names no weapon. Out of `CharacterForm` whole (todo 118).
 */
import type { ChosenWords } from '@shared/attackChoice';
import FormField, { CheckField } from './FormField';
import FightWordFields from './FightWordFields';
import NameCombo from './NameCombo';
import { t } from '../lib/i18n';
import type { CombatAttackForm } from '../lib/characterForm';

type AttacksForm = Pick<
  CombatAttackForm,
  'combatAttack' | 'combatOpener' | 'combatHideForOpener' | 'combatSmashWeapon'
>;

export interface AttacksFieldsetProps {
  form: AttacksForm;
  patch(change: Partial<AttacksForm>): void;
  /**
   * The attack chosen for this character, for its placeholder, and the
   * inventory's weapons, which Smash Weapon offers; null on Global.
   */
  realm: { chosen: ChosenWords | null; weapons: readonly string[] } | null;
  /** Prefixed to each field's name, so the two pages' fields stay apart. */
  namePrefix: string;
}

export default function AttacksFieldset({
  form,
  patch,
  realm,
  namePrefix
}: AttacksFieldsetProps): React.JSX.Element {
  return (
    <fieldset className="settings-menus" data-fieldset="combat-attacks">
      <legend>{t('settings.combat.attacksLegend')}</legend>
      <div className="settings-inline">
        <FightWordFields
          attack={form.combatAttack}
          chosen={realm?.chosen ?? null}
          onAttack={(value) => patch({ combatAttack: value })}
          onOpener={(value) => patch({ combatOpener: value })}
          opener={form.combatOpener}
          prefix={namePrefix}
        />
        <CheckField
          checked={form.combatHideForOpener}
          hint={t('settings.combat.hideForOpenerHint')}
          label={t('settings.combat.hideForOpener')}
          name={`${namePrefix}hide-for-opener`}
          setting="automation.combat.hideForOpener"
          onChange={(value) => patch({ combatHideForOpener: value })}
        />
        <FormField
          hint={t('settings.combat.smashWeaponHint')}
          label={t('settings.combat.smashWeaponLabel')}
          name={`${namePrefix}smash-weapon`}
          setting="automation.combat.smashWeapon"
          wide="pair"
        >
          {({ describedBy }) => (
            <NameCombo
              ariaLabel={t('settings.combat.smashWeaponLabel')}
              describedBy={describedBy}
              name={`${namePrefix}smash-weapon`}
              onChange={(value) => patch({ combatSmashWeapon: value })}
              options={realm?.weapons ?? []}
              placeholder={t('settings.combat.smashWeaponPlaceholder')}
              value={form.combatSmashWeapon}
            />
          )}
        </FormField>
      </div>
    </fieldset>
  );
}

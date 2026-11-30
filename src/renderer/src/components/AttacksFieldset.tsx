/**
 * The How to Attack fieldset, on the character page and Global: the attack and opener with the
 * words chosen for this character, and hiding between fights beside the opener
 * it serves. Out of `CharacterForm` whole (todo 118).
 */
import type { ChosenWords } from '@shared/attackChoice';
import { CheckField } from './FormField';
import FightWordFields from './FightWordFields';
import { t } from '../lib/i18n';
import type { CombatAttackForm } from '../lib/characterForm';

type AttacksForm = Pick<CombatAttackForm, 'combatAttack' | 'combatOpener' | 'combatHideForOpener'>;

export interface AttacksFieldsetProps {
  form: AttacksForm;
  patch(change: Partial<AttacksForm>): void;
  /** The attack chosen for this character, for its placeholder; none on Global. */
  chosen: ChosenWords | null;
  /** Prefixed to each field's name, so the two pages' fields stay apart. */
  namePrefix: string;
}

export default function AttacksFieldset({
  form,
  patch,
  chosen,
  namePrefix
}: AttacksFieldsetProps): React.JSX.Element {
  return (
    <fieldset className="settings-menus" data-fieldset="combat-attacks">
      <legend>{t('settings.combat.attacksLegend')}</legend>
      <div className="settings-inline">
        <FightWordFields
          attack={form.combatAttack}
          chosen={chosen}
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
      </div>
    </fieldset>
  );
}

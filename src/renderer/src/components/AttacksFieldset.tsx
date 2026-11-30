/**
 * The character page's How to Attack fieldset: the attack and opener with the
 * words chosen for this character, and hiding between fights beside the opener
 * it serves. Out of `CharacterForm` whole (todo 118).
 */
import type { ChosenWords } from '@shared/attackChoice';
import { CheckField } from './FormField';
import FightWordFields from './FightWordFields';
import { t } from '../lib/i18n';
import type { CharacterFields } from '../lib/characterForm';

type AttacksForm = Pick<
  CharacterFields,
  'combatAttack' | 'combatOpener' | 'combatHideForOpener'
>;

export interface AttacksFieldsetProps {
  form: AttacksForm;
  patch(change: Partial<AttacksForm>): void;
  /** The attack chosen for this character, for its placeholder. */
  chosen: ChosenWords | null;
}

export default function AttacksFieldset({
  form,
  patch,
  chosen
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
          prefix=""
        />
        <CheckField
          checked={form.combatHideForOpener}
          hint={t('settings.combat.hideForOpenerHint')}
          label={t('settings.combat.hideForOpener')}
          name="hide-for-opener"
          setting="automation.combat.hideForOpener"
          onChange={(value) => patch({ combatHideForOpener: value })}
        />
      </div>
    </fieldset>
  );
}

import { chosenToInvoke, type InvokeChoice } from '@shared/invoke';
import type { CharacterRealm } from '../hooks/useCharacterRealm';
import type { AsksConfig } from '@shared/asks';
import BlessingChoiceNote from './BlessingChoiceNote';
import { CheckField } from './FormField';
import ItemUsesField from './ItemUsesField';
import { t } from '../lib/i18n';

export interface InvokeFieldsProps {
  /** `automation.spells.invokeItems`, the switch the toolbar also holds. */
  enabled: boolean;
  /** `automation.spells.invokeWith`, the items it may use. */
  chosen: readonly string[];
  /** What the inventory holds that can bless, and what Auto Choose Blessings last chose. */
  realm: Pick<CharacterRealm, 'invokeChoices' | 'blessingChoice'>;
  onEnabled(enabled: boolean): void;
  onChosen(chosen: string[]): void;
  /** `automation.asks`, for Look at Charged Items beside the switch. */
  asks: AsksConfig;
  onAsks(asks: AsksConfig): void;
}

/**
 * The items that bless when used, as the character page draws them: the
 * switch and Look at Charged Items beside it, then one tick per item the inventory holds that can bless (from
 * `invokeChoices`), and one per item ticked that the inventory no longer
 * holds, so it can be unticked; then what Auto Choose Blessings last chose,
 * which it uses in place of the ticks. A fragment, so each tick is a cell of
 * the fieldset's grid.
 */
export default function InvokeFields({
  enabled,
  chosen,
  realm,
  onEnabled,
  onChosen,
  asks,
  onAsks
}: InvokeFieldsProps): React.JSX.Element {
  const choices = realm.invokeChoices;
  const carried = choices ?? [];
  // Chosen and not among the choices. Before a listing nothing is known to be
  // carried or not, so those rows make no claim either way.
  const away = chosen.filter(
    (name) => !carried.some((choice) => chosenToInvoke([name], choice.item))
  );
  const tick = (item: string, on: boolean): void =>
    onChosen(on ? [...chosen, item] : chosen.filter((name) => !chosenToInvoke([name], item)));
  return (
    <>
      <p className="settings-note">
        {choices === null
          ? t('settings.spells.invokeUnlisted')
          : choices.length === 0
            ? t('settings.spells.invokeNone')
            : t('settings.spells.invokeNote')}
      </p>
      <CheckField
        checked={enabled}
        hint={t('settings.spells.invokeItemsHint')}
        label={t('settings.spells.invokeItemsLabel')}
        name="invoke-items"
        setting="automation.spells.invokeItems"
        onChange={onEnabled}
      />
      <ItemUsesField asks={asks} namePrefix="" onAsks={onAsks} />
      {enabled && chosen.length === 0 && (
        <p className="settings-warn">{t('settings.spells.invokeNoneChosen')}</p>
      )}
      {carried.map((choice) => (
        <CheckField
          checked={chosenToInvoke(chosen, choice.item)}
          hint={castsHint(choice)}
          key={choice.item}
          label={
            choice.mustBeEquipped && !choice.equipped
              ? t('settings.spells.invokeUnequipped', { item: choice.item })
              : choice.item
          }
          name={`invoke-with-${choice.item}`}
          setting="automation.spells.invokeWith"
          onChange={(on) => tick(choice.item, on)}
        />
      ))}
      {away.map((item) => (
        <CheckField
          checked
          hint={choices === null ? undefined : t('settings.spells.invokeNotCarried')}
          key={item}
          label={choices === null ? item : t('settings.spells.invokeAway', { item })}
          name={`invoke-with-${item}`}
          setting="automation.spells.invokeWith"
          onChange={(on) => tick(item, on)}
        />
      ))}
      <BlessingChoiceNote view={realm.blessingChoice} />
    </>
  );
}

/** What the item casts, its mana, whether it lands on the party, and a charged item's uses. */
function castsHint(choice: InvokeChoice): string {
  const uses = usesHint(choice.charges);
  const casts = castsOf(choice);
  return uses === null ? casts : `${casts} ${uses}`;
}

function usesHint(charges: InvokeChoice['charges']): string | null {
  if (charges === null) return null;
  const { left, of, daily } = charges;
  return left === null
    ? t('settings.spells.invokeUsesUnread', { of, daily })
    : t('settings.spells.invokeUses', { left, of, daily });
}

function castsOf(choice: InvokeChoice): string {
  const { spell, mana } = choice;
  if (choice.party)
    return mana === null
      ? t('settings.spells.invokeCastsPartyUnpriced', { spell })
      : t('settings.spells.invokeCastsParty', { spell, mana });
  return mana === null
    ? t('settings.spells.invokeCastsUnpriced', { spell })
    : t('settings.spells.invokeCasts', { spell, mana });
}

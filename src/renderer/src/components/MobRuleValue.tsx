/**
 * The fields of a monster rule's tile that hold a value: the spell with its
 * casts and mana floor, a wait, the attack word, the weapon. Each is blank
 * until stated, and a blank one is dropped from the row as the settings file
 * reads it (`fightingOf`).
 */
import { fieldHintId } from './FormField';
import Icon from './Icon';
import MobRulePart from './MobRulePart';
import NameCombo from './NameCombo';
import { SpellCombo } from './SpellPicker';
import { fractionOf, percentOf, shareOf } from '../lib/form';
import { t } from '../lib/i18n';
import {
  MOB_RULE_SETTING,
  withoutSetting,
  type MobRuleFlag,
  type MobRuleSetting
} from '../lib/mobRuleSettings';
import { ATTACK_WORDS } from '@shared/attackOptions';
import { MOB_CAST_MOST, type BandedRule } from '@shared/mobRules';
import { int } from '@shared/values';
import type { SpellOption } from '@shared/ipc';

export interface MobRuleValueProps {
  setting: Exclude<MobRuleSetting, MobRuleFlag>;
  row: BandedRule;
  /** The spells a row's own attack spell is picked from; empty offers none, and typing works. */
  attacks: readonly SpellOption[];
  /** The inventory's weapons, which Wield offers; empty offers none, and typing works. */
  weapons: readonly string[];
  /** Each control's name starts with this, which tells one row's from the next. */
  name: string;
  /** The row's place in its list, as a screen reader hears each control. */
  number: number;
  onChange(row: BandedRule): void;
}

export default function MobRuleValue(props: MobRuleValueProps): React.JSX.Element {
  const { setting, number, weapons } = props;
  switch (setting) {
    case 'cast':
      return <CastFields {...props} />;
    case 'waitHealth':
      return (
        <WaitField
          {...props}
          aria={t('settings.combat.mobRuleWaitHealthAria', { number })}
          setting={setting}
        />
      );
    case 'waitMana':
      return (
        <WaitField
          {...props}
          aria={t('settings.combat.mobRuleWaitManaAria', { number })}
          setting={setting}
        />
      );
    case 'attack':
      return (
        <WordField
          {...props}
          aria={t('settings.combat.mobRuleAttackAria', { number })}
          options={ATTACK_WORDS}
          placeholder={t('settings.combat.mobRuleAttackPlaceholder')}
          setting={setting}
        />
      );
    case 'wield':
      return (
        <WordField
          {...props}
          aria={t('settings.combat.mobRuleWieldAria', { number })}
          options={weapons}
          placeholder={t('settings.combat.mobRuleWieldPlaceholder')}
          setting={setting}
        />
      );
    default: {
      const unreachable: never = setting;
      return unreachable;
    }
  }
}

/** The spell, the most times it is cast, and the mana it is cast down to. */
function CastFields({
  row,
  attacks,
  name,
  number,
  onChange
}: MobRuleValueProps): React.JSX.Element {
  const cast = row.cast ?? { spell: '', times: 0 };
  const noSpell = cast.spell.trim().length === 0;
  const ids = {
    spell: fieldHintId(`${name}-spell`),
    times: fieldHintId(`${name}-times`),
    minMana: fieldHintId(`${name}-min-mana`)
  };
  return (
    <>
      <MobRulePart hint={MOB_RULE_SETTING.cast.hint()} hintId={ids.spell} part="spell">
        <Icon name={MOB_RULE_SETTING.cast.icon} size={15} />
        <SpellCombo
          ariaLabel={t('settings.combat.mobRuleSpellAria', { number })}
          describedBy={ids.spell}
          name={`${name}-spell`}
          onChange={(spell) => onChange({ ...row, cast: { ...cast, spell } })}
          placeholder={t('settings.combat.mobRuleSpellPlaceholder')}
          spells={attacks}
          value={cast.spell}
        />
      </MobRulePart>
      <MobRulePart hint={t('settings.combat.mobRuleTimesHint')} hintId={ids.times} part="times">
        <span aria-hidden="true" className="unit">
          ×
        </span>
        <input
          aria-describedby={ids.times}
          aria-label={t('settings.combat.mobRuleTimesAria', { number })}
          className="number"
          disabled={noSpell}
          inputMode="numeric"
          name={`${name}-times`}
          onChange={(event) =>
            onChange({
              ...row,
              cast: { ...cast, times: int(event.target.value, 0, 0, MOB_CAST_MOST) }
            })
          }
          placeholder="∞"
          value={cast.times === 0 ? '' : cast.times}
        />
      </MobRulePart>
      <MobRulePart
        hint={t('settings.combat.mobRuleMinManaHint')}
        hintId={ids.minMana}
        part="minMana"
      >
        <Icon name="drop" size={15} />
        <input
          aria-describedby={ids.minMana}
          aria-label={t('settings.combat.mobRuleMinManaAria', { number })}
          className="number"
          disabled={noSpell}
          inputMode="numeric"
          name={`${name}-min-mana`}
          onChange={(event) => {
            const minMana = shareOf(event.target.value);
            const { minMana: _, ...rest } = cast;
            onChange({ ...row, cast: minMana === undefined ? rest : { ...rest, minMana } });
          }}
          placeholder="–"
          value={cast.minMana === undefined ? '' : percentOf(cast.minMana)}
        />
        <span className="unit">%</span>
      </MobRulePart>
    </>
  );
}

/** A wait before the monster is attacked, as the whole percent a person types; 0 waits for nothing. */
function WaitField({
  setting,
  aria,
  name,
  row,
  onChange
}: Omit<MobRuleValueProps, 'setting'> & {
  setting: 'waitHealth' | 'waitMana';
  aria: string;
}): React.JSX.Element {
  const field = `${name}-${setting === 'waitHealth' ? 'wait-health' : 'wait-mana'}`;
  const share = row[setting];
  return (
    <MobRulePart hint={MOB_RULE_SETTING[setting].hint()} hintId={fieldHintId(field)} part={setting}>
      <Icon name={MOB_RULE_SETTING[setting].icon} size={15} />
      <input
        aria-describedby={fieldHintId(field)}
        aria-label={aria}
        className="number"
        inputMode="numeric"
        name={field}
        onChange={(event) => {
          const typed = fractionOf(event.target.value);
          const rest = withoutSetting(row, setting);
          onChange(typed > 0 ? { ...rest, [setting]: typed } : rest);
        }}
        placeholder="0"
        value={share === undefined ? '' : percentOf(share)}
      />
      <span className="unit">%</span>
    </MobRulePart>
  );
}

/** The attack word or the weapon, picked or typed; blank is the character's own. */
function WordField({
  setting,
  aria,
  name,
  options,
  placeholder,
  row,
  onChange
}: Omit<MobRuleValueProps, 'setting'> & {
  setting: 'attack' | 'wield';
  aria: string;
  options: readonly string[];
  placeholder: string;
}): React.JSX.Element {
  const field = `${name}-${setting}`;
  return (
    <MobRulePart hint={MOB_RULE_SETTING[setting].hint()} hintId={fieldHintId(field)} part={setting}>
      <Icon name={MOB_RULE_SETTING[setting].icon} size={15} />
      <NameCombo
        ariaLabel={aria}
        describedBy={fieldHintId(field)}
        name={field}
        onChange={(value) => {
          const rest = withoutSetting(row, setting);
          onChange(value.trim().length > 0 ? { ...rest, [setting]: value } : rest);
        }}
        options={options}
        placeholder={placeholder}
        value={row[setting] ?? ''}
      />
    </MobRulePart>
  );
}

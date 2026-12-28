/**
 * How a banded monster rule fights its monster (todo 816, 818): the spell
 * that opens on it, how many casts and down to what mana, the health and mana
 * waited for, the attack word and weapon, and the three switches. Drawn under
 * a row of the settings form's monster list and on the monster card's Settings
 * face, so one rule has one set of fields.
 */
import { fieldHintId } from './FormField';
import { Hint } from './Hint';
import NameCombo from './NameCombo';
import { SpellCombo } from './SpellPicker';
import ToggleChip from './ToggleChip';
import { fractionOf, percentOf, shareOf } from '../lib/form';
import { t } from '../lib/i18n';
import { ATTACK_WORDS } from '@shared/attackOptions';
import { MOB_CAST_MOST, type BandedRule } from '@shared/mobRules';
import { int } from '@shared/values';
import type { SpellOption } from '@shared/ipc';

export interface MobRuleFightingProps {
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

export default function MobRuleFighting({
  row,
  attacks,
  weapons,
  name,
  number,
  onChange
}: MobRuleFightingProps): React.JSX.Element {
  const cast = row.cast ?? { spell: '', times: 0 };
  const noSpell = cast.spell.trim().length === 0;
  return (
    <>
      <div className="mob-rule-detail">
        <SpellCombo
          ariaLabel={t('settings.combat.mobRuleSpellAria', { number })}
          name={`${name}-spell`}
          onChange={(spell) => onChange({ ...row, cast: { ...cast, spell } })}
          placeholder={t('settings.combat.mobRuleSpellPlaceholder')}
          spells={attacks}
          value={cast.spell}
        />
        <label>
          <span>{t('settings.combat.mobRuleTimes')}</span>
          <input
            aria-describedby={fieldHintId(`${name}-times`)}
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
            value={cast.times}
          />
          <Hint id={fieldHintId(`${name}-times`)}>{t('settings.combat.mobRuleTimesHint')}</Hint>
        </label>
        <label>
          <span>{t('settings.combat.mobRuleMinMana')}</span>
          <input
            aria-describedby={fieldHintId(`${name}-min-mana`)}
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
            value={cast.minMana === undefined ? '' : percentOf(cast.minMana)}
          />
          <Hint id={fieldHintId(`${name}-min-mana`)}>
            {t('settings.combat.mobRuleMinManaHint')}
          </Hint>
        </label>
        <WaitField
          aria={t('settings.combat.mobRuleWaitHealthAria', { number })}
          field="waitHealth"
          label={t('settings.combat.mobRuleWaitHealth')}
          name={`${name}-wait-health`}
          onChange={onChange}
          row={row}
        />
        <WaitField
          aria={t('settings.combat.mobRuleWaitManaAria', { number })}
          field="waitMana"
          label={t('settings.combat.mobRuleWaitMana')}
          name={`${name}-wait-mana`}
          onChange={onChange}
          row={row}
        />
        <ArmsField
          aria={t('settings.combat.mobRuleAttackAria', { number })}
          field="attack"
          hint={t('settings.combat.mobRuleAttackHint')}
          label={t('settings.combat.mobRuleAttack')}
          name={`${name}-attack`}
          onChange={onChange}
          options={ATTACK_WORDS}
          row={row}
        />
        <ArmsField
          aria={t('settings.combat.mobRuleWieldAria', { number })}
          field="wield"
          hint={t('settings.combat.mobRuleWieldHint')}
          label={t('settings.combat.mobRuleWield')}
          name={`${name}-wield`}
          onChange={onChange}
          options={weapons}
          row={row}
        />
      </div>
      <div className="mob-rule-chips">
        <ToggleChip
          checked={row.noBackstab === true}
          label={t('settings.combat.mobRuleNoBackstab')}
          name={`${name}-no-backstab`}
          onChange={(noBackstab) => onChange({ ...row, noBackstab })}
        />
        {/* A chip and the hint that follows it stay together when the line wraps. */}
        <span className="chip-with-hint">
          <ToggleChip
            checked={row.notHostile === true}
            describedBy={fieldHintId(`${name}-not-hostile`)}
            label={t('settings.combat.mobRuleNotHostile')}
            name={`${name}-not-hostile`}
            onChange={(notHostile) => onChange({ ...row, notHostile })}
          />
          <Hint id={fieldHintId(`${name}-not-hostile`)}>
            {t('settings.combat.mobRuleNotHostileHint')}
          </Hint>
        </span>
        <span className="chip-with-hint">
          <ToggleChip
            checked={row.stopToKill === true}
            describedBy={fieldHintId(`${name}-stop-to-kill`)}
            label={t('settings.combat.mobRuleStopToKill')}
            name={`${name}-stop-to-kill`}
            onChange={(stopToKill) => onChange({ ...row, stopToKill })}
          />
          <Hint id={fieldHintId(`${name}-stop-to-kill`)}>
            {t('settings.combat.mobRuleStopToKillHint')}
          </Hint>
        </span>
      </div>
    </>
  );
}

/**
 * A row's wait before its monster is opened on, as the whole percent a person
 * types (`waitHealth`, `waitMana`); 0 waits for nothing and drops the key.
 */
function WaitField({
  field,
  label,
  aria,
  name,
  row,
  onChange
}: {
  field: 'waitHealth' | 'waitMana';
  label: string;
  aria: string;
  name: string;
  row: BandedRule;
  onChange(row: BandedRule): void;
}): React.JSX.Element {
  return (
    <label data-field={field}>
      <span>{label}</span>
      <input
        aria-describedby={fieldHintId(name)}
        aria-label={aria}
        className="number"
        inputMode="numeric"
        name={name}
        onChange={(event) => {
          const share = fractionOf(event.target.value);
          const { [field]: _, ...rest } = row;
          onChange(share > 0 ? { ...rest, [field]: share } : rest);
        }}
        value={percentOf(row[field] ?? 0)}
      />
      <Hint id={fieldHintId(name)}>{t('settings.combat.mobRuleWaitHint')}</Hint>
    </label>
  );
}

/**
 * The row's attack word or weapon, picked or typed. Blank is the character's own and
 * drops the key, as the settings file reads it (`fightingOf`).
 */
function ArmsField({
  field,
  label,
  aria,
  hint,
  name,
  options,
  row,
  onChange
}: {
  field: 'attack' | 'wield';
  label: string;
  aria: string;
  hint: string;
  name: string;
  options: readonly string[];
  row: BandedRule;
  onChange(row: BandedRule): void;
}): React.JSX.Element {
  return (
    <label data-field={field}>
      <span>{label}</span>
      <NameCombo
        ariaLabel={aria}
        describedBy={fieldHintId(name)}
        name={name}
        options={options}
        onChange={(value) => {
          const { [field]: _, ...rest } = row;
          onChange(value.trim().length > 0 ? { ...rest, [field]: value } : rest);
        }}
        value={row[field] ?? ''}
      />
      <Hint id={fieldHintId(name)}>{hint}</Hint>
    </label>
  );
}

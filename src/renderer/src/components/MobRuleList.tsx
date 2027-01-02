import { useMemo } from 'react';

import AddButton from './AddButton';
import Icon from './Icon';
import InheritedMobRules from './InheritedMobRules';
import MobRuleFighting from './MobRuleFighting';
import NameCombo from './NameCombo';
import { usedFor } from './SpellPicker';
import TreatSelect from './TreatSelect';
import { t } from '../lib/i18n';
import { isBanded, treated, type MobRule, type MobRuleScope } from '@shared/mobRules';
import type { SpellOption } from '@shared/ipc';
import type { SettingPath } from '@shared/decisionSettings';

export interface MobRuleListProps {
  /** The setting the list edits whole, for Compare Recommended Settings. */
  setting?: SettingPath;
  rows: readonly MobRule[];
  /**
   * The monsters the realm names, as suggestions rather than options
   * (`WorldGraph.mobNames`), and the character's weapons, which a row's Wield
   * offers; none where the list is no one character's.
   *
   * Empty for a client with no realm loaded, and the field stays typable
   * either way — the same rule the potion picker follows. A derivative realm
   * names monsters the shipped data does not, and refusing to let somebody
   * write a rule for one would be the client overruling the player about their
   * own realm.
   */
  known: { monsters: readonly string[]; weapons: readonly string[] };
  /** The spells a row's own attack spell is picked from; empty offers none, and typing works. */
  spells: readonly SpellOption[];
  /** Distinguishes the two forms' controls for the harnesses and for labels. */
  namePrefix: string;
  /** Whose list this is, and the realm beneath a character's: the rows it inherits are drawn under it (todo 817). */
  inherits: { scope: MobRuleScope; realm: string };
  onChange(rows: MobRule[]): void;
}

/**
 * *Leave that one alone; fight this one first* — the monster list, row by row.
 *
 * MegaMUD's **Attack Priority List** and its *avoid* list, as one control: a
 * monster, and one answer to *how is this treated*. It was two — a flat
 * comma-separated `avoid` field beside a five-band ranking — which asked the
 * player to hold one monster's settings in two places that merged by different
 * rules, the ranking per monster and the refusal wholesale (todo 104).
 *
 * **A band replaces the weighing rather than ranking against it.** Where a
 * listed monster is in the room the realm's arithmetic is not consulted at
 * all — see `CombatConfig.mobRules`. That is said in the open above the list
 * rather than behind a hint, because it is the one thing about this control
 * somebody could otherwise get wrong for a whole evening.
 *
 * A monster no row names is in `default`, which is why the list is a place to
 * add one row rather than a ranking of the realm. Every refusal still applies
 * before any band: a band says which of the monsters worth attacking to
 * attack, never that one is worth attacking.
 *
 * A banded row may also say how its monster is fought (todo 816): the spell
 * that opens on it and how many times it is cast, and no backstab; and that
 * it does not attack first (todo 818), which the Room and Reference cards
 * show beside the realm's disposition. A stance (`never`, `friend`, `escape`,
 * `hangup`) carries none of that, so choosing one takes them off (`treated`).
 */
export default function MobRuleList({
  setting,
  rows,
  known,
  spells,
  namePrefix,
  inherits,
  onChange
}: MobRuleListProps): React.JSX.Element {
  // A row's spell stands in for the attack spell (`MobCast`), so it offers the same list.
  const attacks = useMemo(() => usedFor(spells, 'attacks'), [spells]);
  const replace = (index: number, row: MobRule) =>
    onChange(rows.map((entry, at) => (at === index ? row : entry)));

  /**
   * Whether an earlier row already names this monster.
   *
   * Unlike the potion rules, two rows for one monster are never deliberate: a
   * monster is treated exactly one way, so the second row is dead and the
   * normalizer drops it. Said here rather than silently discarded, because a
   * row that vanishes on the next load looks like the client losing an edit.
   */
  const duplicated = (index: number): boolean => {
    const row = rows[index]!;
    const name = row.mob.trim().toLowerCase();
    if (name.length === 0) return false;
    return rows.some((earlier, at) => at < index && earlier.mob.trim().toLowerCase() === name);
  };

  return (
    <div className="settings-list" data-setting={setting}>
      {rows.length > 0 && (
        <ul className="settings-steps settings-mob-rules">
          {rows.map((row, index) => (
            // By place, and by how many there are: a row added or removed moves the others to new
            // places, where a tile opened and still blank would be drawn for the wrong monster.
            <li key={`${rows.length}-${index}`}>
              <div className="mob-rule-line">
                <NameCombo
                  ariaLabel={t('settings.combat.mobRuleNameAria', { number: index + 1 })}
                  name={`${namePrefix}-${index}-mob`}
                  onChange={(value) => replace(index, { ...row, mob: value })}
                  options={known.monsters}
                  placeholder={t('settings.combat.mobRuleNamePlaceholder')}
                  value={row.mob}
                />
                <div className="mob-rule-flow">
                  <TreatSelect
                    ariaLabel={t('settings.combat.mobRuleTreatAria', { number: index + 1 })}
                    name={`${namePrefix}-${index}-treat`}
                    onChange={(treat) => replace(index, treated(row, treat))}
                    value={row.treat}
                  />
                  {isBanded(row) && (
                    <MobRuleFighting
                      attacks={attacks}
                      name={`${namePrefix}-${index}`}
                      number={index + 1}
                      onChange={(next) => replace(index, next)}
                      row={row}
                      weapons={known.weapons}
                    />
                  )}
                </div>
                <button
                  aria-label={t('settings.combat.mobRuleRemoveAria', { number: index + 1 })}
                  className="quiet mob-rule-remove"
                  onClick={() => onChange(rows.filter((_, at) => at !== index))}
                  title={t('settings.combat.mobRuleRemoveTitle')}
                  type="button"
                >
                  <Icon name="trash" />
                </button>
              </div>
              {duplicated(index) && (
                <p className="settings-warn blessing-duplicate">
                  {t('settings.combat.mobRuleDuplicate')}
                </p>
              )}
            </li>
          ))}
        </ul>
      )}
      <AddButton
        label={t('settings.combat.mobRuleAdd')}
        onClick={() => onChange([...rows, { mob: '', treat: 'never' }])}
      />
      <InheritedMobRules
        namePrefix={namePrefix}
        onOverride={(row) => onChange([...rows, row])}
        own={rows}
        realm={inherits.realm}
        scope={inherits.scope}
      />
    </div>
  );
}
